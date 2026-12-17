# Customer Support System

Status: `carehub_20270403_customer_support.sql` is applied to production. The live chat migration
`carehub_20270404_support_live_chat.sql` (§5a) is in the repository and is **not applied to production** yet; until
it is, the Help chat works but always reads "No agents online" and refreshes by polling. Permissions: [../security/Affiliate-and-Support-Permissions.md](../security/Affiliate-and-Support-Permissions.md).

## 1. Decision

CareHub already had `support_tickets` and `support_messages` (0 rows, admin-only, used by the admin console's Ops
inbox). They are **extended** into a customer-support domain instead of adding a second support system.
`internal_messages`, the staff-to-staff correspondence of a business, is **not** support and is not touched: a
customer can never see it, and support staff never see a business's internal messages.

## 2. Availability: what we promise

Customers can **submit** a request at any time. The request is saved immediately and gets a reference, whether or not
anyone is working. CareHub does **not** claim 24/7 human availability. "A support agent is online" appears only in
the Help chat and only while the database reports a real, available agent (§5a). The customer sees:

* "You can send a request at any time. It is saved straight away and you will get a reference number."
* the configured working hours (`support_settings.working_hours_text`) and response target
  (`response_target_hours`), only if an administrator has set them. Leave them empty rather than promise hours that
  are not staffed.

The acknowledgement after sending shows the reference and says the team will reply in the conversation, with an
e-mail and an in-app notification when they do.

## 3. Data model (`carehub_20270403`)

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

**Staff accounts and sign-in.** A support role belongs to a CareHub auth account; nobody signs up for one. A
platform admin adds a person in Team › "Add or change a support role" (e-mail, display name, role), which posts to
`POST /api/support-staff-invite`:

1. The handler checks the bearer token is a platform admin with a confirmed e-mail (`requirePlatformAdmin`).
2. When no account uses the address, it creates an **unconfirmed** auth user with no password
   (`signup_source: support_invite`).
3. It calls `support_invite_staff` (service role only), which re-checks that the actor is a platform admin, refuses
   their own address, and records the role with an `admin_audit_log` entry (`support.staff`).
4. When the account is not confirmed yet, it sends the CareHub-branded `support_setup` e-mail through `sendAuthEmail`
   (a recovery link, 5 an hour per address). The link opens `/reset-password?welcome=1&portal=support-desk`;
   choosing a password confirms the address and returns the person to `/support-desk`.

Already-confirmed users get the role at once and no e-mail. The role exists from step 3, but the person cannot sign
in, so cannot act, until they set a password. Deactivating someone puts their open conversations back in the
unassigned queue. `/support-desk` has its own sign-in and a "Forgot your password?" link
(`/forgot-password?portal=support-desk`); the portal is carried through the reset e-mail so the person returns to
the desk, not the business login. `portal` is checked against a fixed list (`src/lib/authPortal.js`); any other
value falls back to `/login`.

## 5a. Live chat: the floating Help button (`carehub_20270404`)

A **Help** button sits at the bottom right of every signed-in page of the business dashboard (except Help & Support
itself and the till, `/dashboard/pos`) and of the affiliate portal. It opens a chat panel on the **same
conversations**: nothing new is stored, and every rule in §3–§7 still applies.

* **Home:** the live status, "Start a new chat", the customer's open conversations ("New reply from support" when one
  waits on them) and, on the dashboard, "See all requests". The button shows a green dot when an agent is online and
  a badge counting conversations awaiting the customer's reply.
* **New chat:** category and message only. The first line of the message (up to 80 characters) becomes the subject
  (`chatSubject`); fewer than 3 characters gives "Live chat".
* **Thread:** messages update live; Enter sends, Shift+Enter adds a new line. Closed and resolved states as in §4.

**Who counts as online.** On the support desk, admins and agents (not supervisors) have an **Available for live chat**
switch, on by default and remembered per browser. While it is on and the desk is open in a **visible** tab, the
browser calls `support_heartbeat(true)` every 45 s. `support_public_info().agent_online` is true while at least one
heartbeat is under 90 s old **and** that person still holds an active admin/agent role (or is a platform admin).
Switching off, closing or hiding the tab, or losing the connection takes the agent offline within 90 s; switching off
or leaving the desk calls `support_heartbeat(false)` at once. Customers get yes/no only, never who or how many.

| State | The customer sees |
|---|---|
| Agent online | "A support agent is online. Send a message and they will see it straight away." |
| Nobody online | "No agents online right now. Leave a message. We usually reply within *N* working hours (*hours*), and we will let you know by email." |

**Live updates.** `support_tickets` and `support_messages` join the `supabase_realtime` publication. Realtime applies
each subscriber's SELECT policy, so a customer receives events only for their own conversations and never for
internal notes. The apps also use an event only as a **signal**: `useLiveConversation` re-reads the conversation
through `support_conversation()` (debounced 250 ms). It polls every 10 s while the live connection is down and every
60 s while it is up, and re-reads once after a reconnect. The desk inbox re-reads on any ticket event and every
60 s. The launcher refreshes its status every 2 minutes while closed and every 30 s while open.

**Accessibility.** The button's label includes the online state and the number of conversations awaiting a reply. The
panel is a non-modal `role="dialog"`: it takes focus when it opens, Escape closes it, and focus then returns to the
button. Messages sit in a `role="log"` with `aria-live="polite"`. The panel is 380 px wide, and full screen on
phones (≤ 640 px) with safe-area insets.

**Before the migration is applied:** a missing `support_heartbeat` hides the availability switch, a missing
`agent_online` reads as offline, and an unpublished table means polling only.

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
UI = `apps/carehub/src/modules/support/__tests__/CustomerSupport.test.jsx`, `SupportLauncher.test.jsx`,
`supportHooks.test.jsx`, `services/support.test.js`, `repositories/index.test.js`.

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

Live chat (`carehub_20270404`):

| Requirement | Test |
|---|---|
| Only admins and agents can mark themselves available | DB "only support admins and agents can take live chats" |
| Online only with a fresh heartbeat from a current role holder | DB "switching off, or a missed heartbeat…", "a stale row for someone who lost the role…" |
| Customers learn yes/no only | DB "…without revealing who" |
| Presence is not directly readable or writable | DB "presence is reachable only through the functions" |
| Online/offline copy never overclaims; older database reads as offline | UI SupportLauncher, services |
| Live replies, polling fallback, catch-up after reconnect | UI supportHooks, SupportLauncher |
| Heartbeat only while available and visible; off on leave | UI supportHooks |
| Keyboard, focus and Escape; error, empty and loading states | UI SupportLauncher |
