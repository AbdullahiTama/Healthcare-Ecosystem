# Affiliate and Support Permissions

Scope: migrations `carehub_20270401_affiliate_programme`, `carehub_20270402_manual_plan_payments_and_reversals` and
`carehub_20270403_customer_support`, the CareHub API handlers `affiliate-referrals`, `affiliate-signup`,
`manual-plan-payments` and the attribution step of `register-business`. None of the migrations is applied to
production yet.

## 1. Enforcement model

* **The database is the authority.** Every table is RLS-enabled. API roles (`anon`, `authenticated`, and
  `service_role` too) have `SELECT` only, through policies; **nobody writes these tables directly**. All writes go
  through `SECURITY DEFINER` functions with `search_path = public, pg_temp`. Each one checks the caller
  (`auth.uid()`, `is_platform_admin()`, `is_business_owner()`, `support_role()`), validates its input and writes
  the audit trail.
* **The UI only hides what the database already refuses.** Admin-console sections are gated by platform permissions
  (`Affiliates`, `Money`, `Ops`), but the functions re-check `is_platform_admin()` whatever the UI shows.
* **The browser never supplies money or attribution.** Referral codes, cookie tokens, amounts, rates and "paid" flags
  from a client are inputs to validate, not facts. The commission formula runs inside `renew_business_plan`.
* **The service-role key stays on the server.** It is used only by the three API handlers and
  `register-business`. No `VITE_*` variable carries it.
* Every migration ends with assertion blocks that fail the deployment if a grant is wider than intended
  (anon execute, table write privileges, the `renew_business_plan` grants).

## 2. Roles

| Actor | How identified | Can |
|---|---|---|
| Visitor (anon) | none | Visit a referral link (API only, rate limited); ask for an affiliate sign-up e-mail (API only, rate limited, no enumeration). No direct database access to any new table or function. |
| Affiliate applicant / affiliate | confirmed auth user with an `affiliates` row (`user_id`) | Apply (confirmed e-mail required; platform admins cannot join), edit own profile, set own payout details (verification resets), read **own** record, codes, referrals (through `affiliate_my_dashboard`, business names and states only), commissions, payouts and rate history. Cannot see clicks, other affiliates, settings or anyone's events. Cannot change status, rate, code or any money. |
| Business Owner | `is_business_owner(business_id)` | Report a bank transfer (a claim, never a payment); read own business's notices; read support conversations of their business. |
| Business staff / any signed-in user | `auth.uid()` | Open and read **their own** support conversations; reply while not closed. |
| Support agent | `support_staff.role = 'support_agent'`, active | Unassigned conversations and those assigned to them: read, reply, internal notes, take, set status. Losing the assignment removes access. |
| Support supervisor | `support_supervisor` | Read every conversation, notes and history, analytics. Change nothing. |
| Support admin | `support_admin`, or any platform admin | Everything in support, including assigning anyone, settings and categories. |
| Platform admin | `is_platform_admin()` | Affiliate review, status, rates, codes, payout-detail verification, referral review, commission approval/rejection, payouts, settings, reconciliation; manual payment review, confirmation (through the API) and reversals; grant support roles. **Never on their own affiliate record** (`_affiliate_for_admin` refuses). With dual payout approval on, cannot approve a payout they created. |
| Service role (API only) | server key | `affiliate_track_click`, `affiliate_attribute_registration`, `confirm_manual_plan_payment` and `support_invite_staff` (both re-check the acting user is a platform admin). Not `renew_business_plan`. |

Support roles grant **no** access to business, clinical, inventory or financial tables. Support functions return
only the requester's name, e-mail and business name. A support role on its own gives no affiliate rights, and
affiliate status gives no support rights.

## 3. Row-level security (SELECT policies)

| Table | Who reads |
|---|---|
| `affiliates`, `affiliate_referral_codes`, `affiliate_commissions`, `affiliate_payouts`, `affiliate_rate_history` | the affiliate whose row it is; platform admins |
| `affiliate_clicks`, `affiliate_referrals`, `affiliate_events`, `affiliate_programme_settings` | platform admins only (affiliates read referrals through their dashboard function, without the referred business's contact details) |
| `affiliate_agreements` | the affiliate who signed; platform admins. Append-only for everyone |
| `affiliate_terms_versions` | platform admins (affiliates read the current terms through `affiliate_my_dashboard`). Append-only |
| `manual_plan_payments` | the business Owner; platform admins |
| `plan_payment_reversals` | platform admins |
| `support_tickets` | the requester; the business Owner; support staff per §2 |
| `support_messages` | support staff per §2; the customer side only where `is_internal = false` |
| `support_events`, `support_staff` | support staff |
| `support_categories`, `support_settings` | signed-in users (public reference data, no personal data) |

The old Ops policy (`FOR ALL` to platform admins on `support_tickets` / `support_messages`) is dropped. The old
admin-console `SupportInbox` component, which wrote those tables directly, is no longer routed. It and the ticket
methods of `modules/ops/repositories` are superseded by `SupportDesk` and can be removed in a follow-up.

## 4. Function grants

* `authenticated` + `service_role`: the applicant/affiliate functions, admin functions (each checks
  `is_platform_admin()` itself), `submit_manual_payment_notice`, `reject_manual_payment_notice`,
  `admin_manual_payments`, `admin_reverse_plan_payment`, every `support_*` and `admin_support_*` function.
* `service_role` only: `affiliate_track_click`, `affiliate_attribute_registration`, `confirm_manual_plan_payment`,
  `support_invite_staff` (called by `POST /api/support-staff-invite` after `requirePlatformAdmin`; creates no
  confirmed account, so the role is unusable until the person sets a password from the `support_setup` e-mail).
  `admin_support_set_staff` still serves platform admins directly but accepts only confirmed accounts.
* Signed terms (`carehub_20270417`, applied 2026-12-23): `affiliate_sign_agreement` (the caller's own active record only),
  `affiliate_agreement_document` (signer or platform admin), `admin_affiliate_terms`, `admin_affiliate_publish_terms` and
  `admin_affiliate_agreements` (platform admins) go to `authenticated` + `service_role`.
* No API role: private helpers (`_record_affiliate_commission`, `_reverse_affiliate_commission`,
  `_affiliate_*`, `_support_*`, `_billing_root`) and `renew_business_plan` (unchanged since
  `carefind_20261010_central_settlement`; live ACL `{postgres=X/postgres}`).
* Live chat (`carehub_20270404`): `support_heartbeat(boolean)` goes to `authenticated` + `service_role` and refuses
  anyone without a support admin or agent role (42501). `support_public_info()` keeps its grants and only adds the
  `agent_online` yes/no. `support_presence` has RLS on and no grants, and `_support_agent_online()` has no API grant.
* Visitor chat (`carehub_20270405`): `support_guest_start`, `support_guest_conversation` and `support_guest_reply`
  go to `service_role` only and are called by `POST /api/support-guest`, which hashes the visitor's token before the
  call. `support_guest_access` has RLS on and no grants. `_support_live_signal`, `_support_guest_ticket`,
  `_support_conversation_json` and the signal trigger function have no API grant.
* Routing and files (`carehub_20270406`, applied 2026-12-17): `support_routing_info()` (staff),
  `admin_support_set_routing(boolean,int)` (support admins; checks itself) and the file-aware reply overloads
  `support_customer_reply(uuid,text,jsonb)` / `support_staff_reply(uuid,text,boolean,text,jsonb)` go to
  `authenticated` + `service_role`. `support_guest_reply(text,text,jsonb)`, `support_guest_file_slot` and
  `support_guest_file` go to `service_role` only (the visitor API). `_support_can_upload`, `_support_can_read_file`
  and `_support_file_type` are granted to `authenticated` only because the storage policies call them; they return
  a yes/no for the caller. `_support_route`, `_support_attach`, `_support_online_agents` have no API grant.
  `support_attachments`: SELECT for `authenticated` through RLS (`_support_can_read_file`), no writes.
  Storage bucket `support-files` is private; policies: INSERT `_support_can_upload(name)`; SELECT own uploads or
  `_support_can_read_file(name)`; no UPDATE or DELETE.
* `anon`: only `support_public_info()` (from `carehub_20270405`, so public pages can show the honest online/offline
  line). It returns hours, response target, categories and a yes/no; no identities or counts.

## 5. Specific threats and controls

| Threat | Control |
|---|---|
| Affiliate raises own rate or status | No write privileges; status/rate functions are admin-only and refuse the admin's own record; rate changes append to `affiliate_rate_history` (append-only). |
| Forged commission or edited amount | Commissions are inserted only by `_record_affiliate_commission` inside the payment transaction; amount/base/rate columns are immutable (trigger); unique per source payment. |
| Fake payment confirmation | Manual payments become real only via the API (verified session + platform admin) → service-role function that re-checks the actor. A customer notice activates nothing. |
| Amount manipulation | The list price is computed server-side from the business's plan; a different amount requires a written reason, stored with the confirming admin's identity. |
| Duplicate commission / payment | Unique `plan_payments.reference`; `already_processed` path; unique commission per source payment; idempotency key and unique bank reference for manual confirmations. |
| Duplicate payout | An entry belongs to at most one payout; a payout is paid once; a paid payout cannot be cancelled; dual approval optional. |
| Referral fraud | Self-referral refused; phone match, click bursts and registration bursts flag the referral; flagged commissions cannot be approved until cleared; legacy agents take precedence; tokens single-use and hashed. |
| Cookie theft / XSS reading attribution | `ch_aff` is HttpOnly, Secure, SameSite=Lax, Path=/api; only its SHA-256 is stored. |
| Account enumeration via affiliate sign-up | Same `{ ok: true }` answer for new, existing and failed addresses, padded to a minimum response time; rate limited per hashed IP and per address. |
| Cross-tenant support reads | RLS on tickets and messages, plus `_support_customer_can_view` / `_support_staff_can_view` in every function; internal notes filtered in both. |
| Support staff reaching business data | Support functions expose requester name, e-mail and business name only; no grants on business tables come with a support role. |
| Message content leaking into e-mail or analytics | E-mails carry reference, subject or category only; analytics return counts and durations. |
| Faking "agent online" | Presence is written only by `support_heartbeat` for admins and agents; it counts only while the role is still active and the heartbeat is under 90 s old; customers receive a boolean, not identities. |
| Realtime leaking other conversations or internal notes | Realtime delivers a change only if the subscriber's SELECT policy admits the row (customer: own conversations, no internal notes); the apps use events only as a signal and re-read through `support_conversation()`. |
| Guessing or stealing a visitor conversation | 256-bit random token held only by the visitor's browser; the database stores its SHA-256; every call presents it; unknown tokens give 404, the same as a missing conversation. |
| Visitor form used for spam or mail-bombing | No e-mail on start; reply e-mails go only after a staff member replies; database limits per hashed IP, per address and platform-wide; per-instance API limits; honeypot. |
| Public broadcast channel leaking content | Topic is `support-live:<live_key>` (random UUID, given only to people who can already read the conversation); payloads are `{changed:true}`, typing flags and presence roles only; data is always re-read through the access-checked functions. Anyone holding the key learns only that something changed. |
| Uploading malware or oversized files | Bucket allows only JPEG, PNG, WebP, GIF and PDF up to 10 MB; the attach step re-checks the stored type against the extension and the size; at most 5 per message, 40 uploads per person per hour, 20 per visitor conversation per hour. No HTML or SVG. Not virus-scanned (open item). |
| Reading someone else's files | Private bucket; paths are random UUIDs inside the ticket folder; reads need `_support_can_read_file` (same rule as reading the message; customers never get internal-note files); links are signed for 5 minutes. |
| Attaching another person's upload | `_support_attach` requires the object's owner to be the caller (visitors: no owner, i.e. uploaded through the server's signed slot), in this ticket's folder, and not already attached. |
| Photo metadata leaking location | The browser re-draws photos before upload, dropping EXIF (GPS, device serials). GIFs and PDFs are sent unchanged. |
| Agent identity exposure | Customers see an agent's display name (chosen by the admin) and whether they are online; never their e-mail or user id. |
| Strangers adding agent applications, then CareHub mailing them | `carehub_20270407` drops the `with check (true)` anonymous INSERT policy on `agent_applications` (the public form is gone); only platform admins (`is_platform_admin()`) can write. The bulk invitation shows every recipient before sending. |
| Affiliate invitation sent twice, or promising terms | `/api/email/send` is platform-admin only and gives `agent_affiliate_invite` a fixed idempotency key per address (unique on `email_outbox`). The payload is the name only, and the template promises no approval, rate or earnings. The status changes only after the e-mail is queued. |
| Affiliate change e-mails leaking internal notes or being triggered by a user (`carehub_20270418`) | Queued only by triggers on append-only tables that administrators alone can add to; the functions are not executable by any API role. The rate e-mail never contains the administrator's reason. At most one e-mail per change and affiliate. |
| Personal data minimisation | No fingerprinting; IP and user agent kept only as keyed hashes; referrer host only; landing path without query. |

## 6. Audit

* `affiliate_events` (append-only): every application, review, status, rate, code, payout-detail, attribution,
  commission, payout and reversal action with actor and metadata.
* `admin_audit_log`: every platform-admin affiliate, settings, payout, manual-payment and reversal action
  (before/after).
* `support_events` (append-only): creation, replies, notes, assignment, every status change, notification failures.
* Payout payments store method, reference, date and paying admin; confirmations store the confirming admin's id and
  e-mail, expected and confirmed amounts, and the override reason.
