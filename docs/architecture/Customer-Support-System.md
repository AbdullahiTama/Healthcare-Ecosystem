# Customer Support System

Status: `carehub_20270403_customer_support.sql` and the live chat migration `carehub_20270404_support_live_chat.sql`
(§5a) are both applied to production. The visitor chat and instant-signal migration `carehub_20270405_support_guest_chat.sql`
(§5b) is applied too (2026-12-17; function bodies, grants, triggers and catalog row verified against the file). The routing and
files migration `carehub_20270406_support_routing_files.sql` (§5c) is applied too (2026-12-17; bucket private with
its limits, storage policies, RLS, triggers, grants and the conversation shape verified; auto-assign on, 5 chats per agent). (The "NOT APPLIED" line in a migration's header dates from when it was
written; migrations are never edited afterwards.) Permissions: [../security/Affiliate-and-Support-Permissions.md](../security/Affiliate-and-Support-Permissions.md).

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

## 5b. Chat bubble on every page, visitor chat and the agent console (`carehub_20270405`)

**Where the bubble appears.** `SupportChatMount` (rendered once in `App.jsx`) chooses the launcher from the path and
the signed-in identity (`chatModeFor`):

| Page | Launcher |
|---|---|
| Public pages (`/`, `/login`, `/register`, signed-out `/agent/*`) | Round chat bubble, **visitor** mode |
| Signed-in business user outside the dashboard | Bubble, customer mode |
| `/dashboard/*`, `/affiliate/*` | The page's own launcher (§5a); hidden on Help & Support and the till |
| `/admin` (platform admin), `/support-desk` | **Agent console** bubble |
| Receipts | None |

**Visitor (guest) chat.** Someone who is not signed in gives a name, e-mail, category and message. `POST
/api/support-guest` (`action: start`) creates a 32-byte random token, stores only its SHA-256 through the
service-role function `support_guest_start`, and returns the token once. The browser keeps it in `localStorage`
(`carehub.support.guestChats`, at most 10 chats), so the conversation continues on the same device and browser.
The visitor never signs in and never sees another conversation: every read or reply presents the token, and an
unknown token answers 404. Guest conversations show as **Website visitor** on the desk and follow §4 exactly; a
closed conversation is final. Staff replies e-mail `support_guest_reply` to the address typed (reference and
subject only, "open CareHub on the same device"); no "received" e-mail is sent, so the form cannot be used to
send mail to strangers.

**Instant signals.** Every conversation has an unguessable `live_key`. After a visible message (never an internal
note) or a status/assignee change, a trigger calls `realtime.send` on the public broadcast topic
`support-live:<live_key>` with `{ changed: true }` only. Browsers on that topic re-read through the normal
functions, so the signal carries no content. The same channel carries **typing** (`{ role, typing }`, sent at
most every 2 s, shown for 5 s) and **presence** (`customer` / `support`), so each side sees "is in the chat now" and
"is typing…". A failure of `realtime.send` raises a warning and never rolls back the message.

**Speed.** `useLiveConversation` re-reads 100 ms after a signal, polls every 4 s while the other side is present,
every 30 s while the live channel is up and every 10 s while it is down. Messages are sent **optimistically**: they
show at once as "Sending…", then become "Not sent · Retry · Discard" on failure (`useOptimisticSend`). Enter sends,
Shift+Enter adds a line; agents have five quick replies.

**Agent console** (`AgentLauncher`). A navy bubble for support admins, agents and supervisors: the live queue (open
chats, waiting ones first, longest wait first, "Waiting 3m"), an Available/Away switch (the same heartbeat as §5a,
kept in step across tabs), a chime and optional desktop notifications for new waiting chats, and the count in the
tab title. Agents take unassigned chats, reply and resolve inside the bubble; supervisors read only. Alerts fire only
for chats that become waiting after the page has loaded.

**Customer alerts.** The bubble shows an unread badge and a "New reply from CareHub Support" pop-up with a chime when
support replies while it is closed (`carehub.support.seen` records what was read). `?support=open` opens the panel,
which is the link the guest e-mail uses.

**Before the migration is applied:** the visitor form fails with a generic error (the functions are missing), public
pages read "No agents online" (anon cannot call `support_public_info`), and conversations have no `live_key`, so
typing, presence and instant signals are off and polling applies (§5a).

## 5c. Routing, "connecting you to an agent" and files (`carehub_20270406`)

Humans only for now. The design keeps routing in the database so that a different kind of agent can be added later
behind the same assignment, without changing the customer side.

**Routing.** `support_settings.auto_assign` (default on) and `chats_per_agent` (default 5, 1–50). `_support_route()`
runs from statement triggers whenever a ticket is created or its status or assignee changes, and whenever presence
changes (an agent goes available or away). Under an advisory lock it:

1. hands back to the queue every chat that routing gave an agent who is no longer online **and has not replied yet**
   (a chat an agent has answered, or one assigned by hand, stays with them);
2. gives the waiting chats (unassigned, `open` or `awaiting_support`), oldest first, to the online agent with the
   fewest open chats (active in the last 12 h) who is below the limit.

Each assignment or hand-back is logged as an `assigned` event (`{from, to, auto}`), and a trigger stamps
`assigned_at`/`auto_assigned`. Routing is best effort: if it fails, the triggering write still succeeds and the
chat stays in the queue for an agent to take. Support admins switch it on or off and set the limit in **Support
desk → Team & settings → Live chat routing** (`admin_support_set_routing`, logged as `routing_updated`), where
everyone on the team also sees who is available, their open chats and how many customers are waiting
(`support_routing_info`).

**What the customer sees** (from `_support_conversation_json`: `ticket.agent {name, online, since}`,
`ticket.queue_position`, `ticket.agent_online`, top-level `agent_events`):

| State | Banner (role=status, announced) |
|---|---|
| Waiting, someone online | "Connecting you to an agent…" + "You're number N in the queue" / "You are next" |
| Still waiting after 2 minutes (this browser's clock) | "Our agents are busy right now" + queue place + "stay here, or leave: we will email you" |
| Waiting, nobody online | "No agents are online right now" + the published reply target and hours |
| Agent has the chat, online | "You're chatting with Ada" (green dot); a chime when they join; "Ada joined the chat" in the conversation |
| Agent has the chat, not online | "Ada is away right now. They will reply here…, and we will email you." |
| Resolved, closed, or a database without 20270406 | no banner |

Support replies now carry the agent's display name (`support_staff.display_name`, else "CareHub Support"), and the
typing line uses it. The agent console tags chats "Assigned to you" and alerts (chime, desktop notification) when one
is routed to the agent.

**Files.** Pictures (JPEG, PNG, WebP, GIF) and PDFs, up to 10 MB each and 5 per message, from the customer, a
visitor or staff (including internal notes). A message may be files only.

* Choosing: paperclip (phones offer the camera), drag and drop onto the composer, or paste a screenshot. Chips show a
  preview, name and size, with Remove.
* Before upload the browser re-draws JPEG/PNG/WebP photos (longer side ≤ 2560 px), which removes EXIF metadata such
  as GPS location; GIFs and PDFs are sent as they are.
* Storage: private bucket `support-files`, path `<ticket id>/<random uuid>.<ext>`, bucket-level type and size limits.
  Signed-in people upload with their own session; the INSERT policy (`_support_can_upload`) requires the path to be
  inside a conversation they may write to that is not closed, and at most 40 uploads per person per hour. Visitors
  get a one-time signed upload URL from `/api/support-guest` (`upload` action → `support_guest_file_slot`, 20 per
  conversation per hour) and the browser PUTs the file straight to storage.
* Attaching: the reply functions take `p_files [{path, name}]` and check every file: in this conversation's
  folder, present in the bucket, uploaded by the caller (visitors: by the server), stored type matches the
  extension, size within limits, not already attached. All or nothing.
* Reading: the SELECT policy (`_support_can_read_file`) admits whoever may read the message (customers never see
  internal-note files). Links are signed for 5 minutes; visitors get them via the API's `file` action.
* Shown as thumbnails (click opens full size in a new tab, `rel="noopener noreferrer"`) and PDF chips.

**Not done yet:** uploads that are never attached (the person closed the tab before sending) stay in the bucket
until a clean-up job is added; files are not virus-scanned (types are limited to pictures and PDFs, served from the
storage domain as downloads/images, never rendered as HTML).

**Deploy order:** apply the migration first. The code keeps the old call shapes when no files are sent, so replies
work on either side, but the paperclip would fail against a database without the bucket and functions.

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

Visitors: per hashed IP 5 new chats per hour, per e-mail 5 per hour, 200 visitor chats per 10 minutes across the
platform, 30 replies per conversation per hour (database); per serverless instance 5 starts per 10 minutes, 120 reads
and 20 replies per minute per hashed IP (API); a honeypot field; strict token shape. The IP is stored only as an HMAC
(`visitorHash`), never in clear.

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
| 10 | Support response | DB "internal notes are hidden from the customer; replies show the agent's display name (carehub_20270406)" |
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

Visitor chat and instant signals (`carehub_20270405`; UI files `AgentLauncher.test.jsx`, `supportChatMount.test.js`,
`repositories/guest.test.js`; API `api/__tests__/supportGuest.test.js`):

| Requirement | Test |
|---|---|
| Guest functions are service-role only; anon reads public info | DB "only the server can start a guest chat…", "visitors see the public live status without signing in" |
| Input validation and rate limits | DB "validates the visitor and the message", "limits new guest chats per connection and per address"; API "a filled honeypot stores nothing", "rejects other methods and actions, and rate limits…" |
| A token opens only its own conversation | DB "the token opens only its own conversation…"; API "reads and replies only with a well-formed token, sent as a hash" |
| No e-mail to the typed address on start; reply e-mail without content | DB "starts a guest chat…", "agents see visitors in the inbox…" |
| Signal on visible messages and status changes, never on internal notes | DB "agents see visitors in the inbox…"; every conversation has a key: "signed-in conversations also carry a live key…" |
| Closed is final for visitors | DB "the guest replies; closed chats are final; message limits apply" |
| Bubble on every page in the right mode | UI supportChatMount |
| Optimistic send, retry, typing and presence | UI SupportLauncher, supportHooks |
| Agent queue order, alerts only for new waiting chats, take/reply/resolve, supervisor read-only | UI AgentLauncher |
| No pop-up for replies that were waiting at page load | UI SupportLauncher regression test |

Routing, connection state and files (`carehub_20270406`; DB block "routing, connection state and attachments";
UI `SupportLauncher.test.jsx` "connecting to an agent, and files", `AgentLauncher.test.jsx`, `services/support.test.js`,
`repositories/*.test.js`; API `supportGuest.test.js`):

| Requirement | Test |
|---|---|
| Queue position while waiting | DB "waiting chats have a place in the queue…"; UI "says it is connecting, with the place in the queue…" |
| An agent coming online takes the oldest chat; fewest open chats first; the customer sees the name and a joined line | DB routing tests; UI same test |
| Capacity per agent, freed slots refill | DB capacity test |
| An agent going away hands back unanswered routed chats only | DB hand-back test |
| Routing settings: support admins only, 1–50 | DB settings test; repository test |
| Honest states: busy after a wait, nobody online, agent away, nothing for finished chats | services "connection to an agent"; UI "is honest when nobody is online…" |
| Private bucket, type and size limits | DB bucket test |
| Upload only into a conversation you may write to; rate limit | DB upload policy test |
| Attach checks owner, type, size, folder, duplicates, count; all or nothing | DB attach validation test |
| Customers never read internal-note files | DB read visibility test |
| Visitors: upload slots and file links via the API only | DB visitor files test; API upload/file tests; guest repository tests |
| Old two-argument replies still work | DB legacy test; UI tests assert unchanged call shapes |
| Composer: type check, preview, remove, files-only message; thumbnails via signed links | UI "attaches a PDF…", "opens a visitor's pictures…"; services "file checks" |
| Agent: "Assigned to you", alert on routing, can attach | UI AgentLauncher "a chat routed to me…" |
