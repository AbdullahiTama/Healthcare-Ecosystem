# Customer Support System

Status: implemented in the repository; migration `carehub_20270327_customer_support.sql` is **not applied to
production**. Permissions: [../security/Affiliate-and-Support-Permissions.md](../security/Affiliate-and-Support-Permissions.md).

## 1. Decision

CareHub already had `support_tickets` and `support_messages` (0 rows, admin-only, used by the admin console's Ops
inbox). They are **extended** into a customer-support domain instead of adding a second support system.
`internal_messages`, the staff-to-staff correspondence of a business, is **not** support and is not touched: a
customer can never see it, and support staff never see a business's internal messages.

## 2. Availability: what we promise

Customers can **submit** a request at any time. The request is saved immediately and gets a reference, whether or not
anyone is working. CareHub does **not** claim 24/7 human availability, live chat or "agent online". The customer sees:

* "You can send a request at any time. It is saved straight away and you will get a reference number."
* the configured working hours (`support_settings.working_hours_text`) and response target
  (`response_target_hours`), only if an administrator has set them. Leave them empty rather than promise hours that
  are not staffed.

The acknowledgement after sending shows the reference and says the team will reply in the conversation, with an
e-mail and an in-app notification when they do.

## 3. Data model (`carehub_20270327`)

| Table | Purpose |
|---|---|
| `support_categories` | 8 seeded: registration & login, payments & transactions, subscription, technical, business registration & verification, navigation & usage, general enquiries & feedback, other complaints. Admins can add or deactivate. |
| `support_tickets` (extended) | `reference` `SUP-YYYY-NNNNNN` (sequence, unique), category, requester (`user_id`, kind, name, e-mail, optional `business_id`), `assignee_user_id`, status, `sla_due_at`, `first_response_at`, `resolved_at`, `closed_at`, `reopened_count`, `last_activity_at`. |
| `support_messages` (extended) | author user, `author_kind` (customer / support / system), `is_internal` (internal notes), body 1–5000 characters. Append-only. |
| `support_events` | Append-only status history and audit: created, replied, note, assigned, status changes (from → to, actor), notification failures. |
| `support_staff` | `support_admin`, `support_agent`, `support_supervisor`, active flag, display name, e-mail. Granted only by a platform admin, only to confirmed accounts. |
| `support_settings` | One row: working-hours text, response target, team mailbox for alerts. |

## 4. Lifecycle

```
open ──assign──► assigned ──► in_progress ──reply──► awaiting_customer ──customer replies──► awaiting_support
  ▲                                                       │                                      │
  └───────────────────── staff can set any open state ────┴──────────► resolved ──► closed ◄──────┘
resolved + customer reply ⇒ reopened (awaiting_support, reopened_count + 1)
closed is final for the customer (they start a new request quoting the reference); staff can reopen it.
```

Every change writes a `support_events` row with the actor, the previous and the new status.

## 5. Interfaces

**Customers** (business owners and staff, affiliates, any signed-in CareHub user):

* Business dashboard › **Help & Support** (`/dashboard/support`, sidebar link available to every role) →
  `CustomerSupport` with the business id. An Owner also sees the requests their staff opened for the business.
* Affiliate portal (`/affiliate`) › Support tab → the same component without a business.
* Features: list of own requests with status ("Waiting for your reply" highlighted), new request (category, summary,
  description; validation; never share passwords or card numbers), thread view (`?ticket=` in the URL, so a
  notification link opens it), reply, acknowledgement with reference; loading, empty and error states.

**Support staff**:

* Admin console › Ops (platform admins, the `Ops` permission) and `/support-desk` (support agents and supervisors
  who are not platform admins) → `SupportDesk`.
* Inbox views: all, unassigned, assigned to me, assigned, waiting for support, active, resolved, closed; filters by
  status and category; search by reference, subject, requester or business.
* Conversation: requester, business, category, timing; assign (admin: anyone; agent: "Take it" when unassigned);
  status change with note; reply or **internal note** (dashed, never shown to the customer) with the next status;
  full status history.
* Analytics (counts and durations only, never message content): created, open, unassigned, awaiting support,
  resolved, closed, reopened, average first response and resolution hours, past response target, by category,
  workload per agent, daily volume.
* Team & settings (support admins): grant/revoke roles (granting is platform-admin only), categories, working hours,
  response target, team mailbox.

## 6. Notifications

| Event | Who | Channel |
|---|---|---|
| Request created | customer | e-mail `support_request_received` (reference + subject only) |
| Request created / customer replied / assigned | assignee, else the team mailbox | e-mail `support_team_alert` (reference, category, event; link to `/support-desk`) |
| Staff reply (not an internal note) | customer | e-mail `support_reply`; in-app `staff_notifications` (kind `support`) for business users |
| Resolved / closed | customer | e-mail `support_resolved`; in-app as above |

E-mails carry **no message text** (the customer reads it in CareHub after signing in) and never claim someone is
online. Every notification runs in its own sub-transaction: a failure is recorded as a `notification_failed` event
and **never rolls back** the saved conversation or message. In-app kind `support` falls into the General tab
(`notificationCategories.categoryForKind`).

## 7. Abuse controls

10 new requests and 30 customer messages per user per hour; message length 1–5000; subjects 3–160; category from the active list only;
replies only by the requester (or their business Owner) and only while not closed.

## 8. Test map (mandatory list → tests)

DB = `apps/carefind/src/test/support/customerSupport.db.test.js` (PGlite, the real migration).
UI = `apps/carehub/src/modules/support/__tests__/CustomerSupport.test.jsx`, `services/support.test.js`,
`repositories/index.test.js`.

| # | Requirement | Test |
|---|---|---|
| 1 | Customer opens support | UI "opens with an empty state scoped to the business"; "shows an error with a retry" |
| 2 | Submits a new conversation | DB "creates a conversation with a reference…"; UI "validates, submits a new request…" |
| 3 | Reference | DB same, "references are unique and sequential" |
| 4 | Works with no agent online | DB "…persists the message with no agent online…" |
| 5 | Acknowledgement | DB same ("…and acknowledges"); UI acknowledgement with reference; honest availability note |
| 6 | Second message | DB "the customer reply moves it to awaiting support" |
| 7 | Support admin sees it | DB "agents see unassigned conversations; supervisors see all but cannot act" |
| 8 | Agent opens it | same |
| 9 | Assignment | DB "an agent takes an unassigned conversation; another agent then loses access" |
| 10 | Support response | DB "internal notes are hidden from the customer; replies show as CareHub Support" |
| 11 | Customer notification | same test (one in-app notification and one `support_reply` e-mail for the reply, none for the note) |
| 12 | Internal notes hidden | same test (functions and direct table reads) |
| 13 | Status changes | DB "status history records every change with its actor…" |
| 14 | Resolution | DB "…resolved then reopens on reply" |
| 15 | Reopening | same; "a closed conversation is final for the customer; staff can reopen it" |
| 16 | History retrieval | DB isolation tests list and reopen past conversations |
| 17 | Another customer's conversation | DB "opening another customer's conversation is refused" |
| 18 | Tenant isolation | DB "a customer sees only their own conversations; an owner also sees their staff conversations", "direct reads are limited…" |
| 19 | Role permissions | DB "only a platform admin grants support roles…", "settings are support-admin only…", "customers cannot use the support desk", supervisor read-only |
| 20 | Notification failure keeps history | DB "an outbox failure is logged and the conversation is still created" |
