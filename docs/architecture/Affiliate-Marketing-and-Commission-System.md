# Affiliate Marketing and Commission System

Status: `carehub_20270401` is live (checked 2026-12-23: its functions are identical in production, rate 30%, 3 affiliates).
`carehub_20270417` (signed terms, section 11) was applied on 2026-12-23 (version 20261223162445) after the CareHub deploy. `carehub_20270418` (change e-mails, section 12) was applied the same day (version 20261223164408).

Related: [Referral-Attribution-and-Payment-Settlement.md](Referral-Attribution-and-Payment-Settlement.md),
[Customer-Support-System.md](Customer-Support-System.md),
[../security/Affiliate-and-Support-Permissions.md](../security/Affiliate-and-Support-Permissions.md),
[Commission-Engine.md](Commission-Engine.md) (the legacy referral-agent engine, unchanged).

## 1. Architecture decision (ADR)

### Context (read from the repository and the live database, 2026-12-16)

* CareHub already runs a **territory referral-agent programme**: `agents` (2 live rows), `commissions` (0 rows),
  `commission_review_flags`, `payouts`, `agent_support_logs`. Its commission engine
  (`carefind_20261007_commission_engine`) pays **40% of the first plan payment and 5% of every later one**, reads its
  rates from `financial_config`, and is called inside `renew_business_plan`. Its invariants are enforced by the
  database: one commission per payment, one first-payment bonus per business, `amount = round(base × rate, 2)`,
  `rate` equal to the configured global rate (`reconcile_commissions` reports `wrong_rate` otherwise), statuses
  `accrued → payable → paid | void`, nobody but the engine writes.
* Every plan payment, whatever the door, is written by one function: `renew_business_plan(business, months, naira,
  reference)`. The Paystack redirect (`verify-plan-payment`), the shared Paystack webhook, the wallet settlement and
  "check payment" all reach it through `settle_payment_intent`; it locks the business row, writes `plan_payments`
  (unique `reference`) and extends `plan_expires_at` in one transaction.
* Referral attribution today is a `BEFORE INSERT` trigger on `businesses` (`apply_referring_agent`) that resolves
  `referral_code_used` to an **active agent** and sets `referring_agent_id`; a client can never set the id.
* There was no manual (bank-transfer) payment path and no refund path for plan payments.

### Decision

1. **Separate programme identity and accounting; shared payment convergence point.** Affiliates get their own tables
   (`affiliates`, `affiliate_referral_codes`, `affiliate_clicks`, `affiliate_referrals`, `affiliate_commissions`,
   `affiliate_payouts`, `affiliate_rate_history`, `affiliate_events`, `affiliate_programme_settings`). The legacy
   `commissions` table cannot hold affiliate entries without weakening its invariants: it enforces a global rate per
   type (per-affiliate overrides would be reported as `wrong_rate`), a first/residual type split that the affiliate
   programme does not have, and a status set without `rejected`/`reversed`. Mixing the two would also make
   `reconcile_commissions` and the agent dashboard report affiliate money. What is shared is the low-level
   infrastructure: `renew_business_plan` (the single authoritative payment writer), `plan_payments`,
   `payment_intents`/`settle_payment_intent`, `is_platform_admin()`, `is_business_owner()`, the e-mail catalog
   (`enqueue_business_email_event`), `staff_notifications`, `admin_audit_log` and `financial_no_truncate()`.
2. **One business, at most one programme.** The legacy trigger still runs first at registration. Affiliate
   attribution is created only when the business has no `referring_agent_id`, and a trigger refuses an affiliate
   attribution for a business that has one. Legacy agent codes and affiliate codes cannot collide: affiliate codes are
   generated with an `AF` prefix and checked against `agents.referral_code`. A typed code that matches an agent is
   always the agent's (unchanged behaviour); it is never reinterpreted as an affiliate code.
3. **Commission is written by the database, inside the payment transaction.** `renew_business_plan` now calls
   `_record_affiliate_commission(payment_id)` right after the legacy `_record_referral_commission(payment_id)`. Online
   (Paystack redirect, webhook, wallet) and manual bank-transfer payments all reach `renew_business_plan`, so there is
   exactly one commission formula and one idempotency guard (a unique index on the source payment).
4. **Manual bank transfers become real plan payments.** A platform administrator confirms the amount actually
   received through `POST /api/manual-plan-payments`; the handler looks up the list price server-side and calls
   `confirm_manual_plan_payment`, which calls `renew_business_plan` with reference `MANUAL-<id>`. Activation
   (plan expiry), the receipt and the commission follow from that one call.
5. **Attribution is server-verifiable.** A referral link visit is recorded by `POST /api/affiliate-referrals`; the
   server stores a click and sets an HttpOnly first-party cookie holding a random token (only its SHA-256 is stored).
   At registration the server reads that cookie and the database binds the business to the affiliate once, for good.
6. **Customer support extends the existing `support_tickets` / `support_messages` tables** (live, 0 rows, admin-only)
   instead of adding a second support system. Internal staff correspondence (`internal_messages`) is not touched.

### Consequences

* Legacy agent behaviour, rates, statuses, dashboards and reconciliation are unchanged. `renew_business_plan` keeps
  its signature, result and grants.
* A defect in `_record_affiliate_commission` rolls back the renewal, exactly like the legacy engine (atomic by
  design, retried by the settlement engine). It returns a reason instead of raising for every data-dependent case
  (no attribution, ineligible method, expired window, deactivated affiliate) and is covered by PGlite tests.
* `reconcile_affiliate_commissions()` reports eligible payments without a commission so a gap is visible.

## 2. Affiliate lifecycle

| Status | Meaning | Who moves it |
|---|---|---|
| `pending` | Applied, waiting for review | the applicant (`affiliate_apply`) |
| `active` | Approved: has a referral code. New clicks and registrations attribute once the agreement is signed (section 11) | platform admin (`admin_affiliate_review` approve, or `admin_affiliate_set_status`) |
| `suspended` | Temporarily stopped: links stop attributing; commissions for payments made meanwhile are recorded as `pending` with reason `affiliate_suspended` for an admin decision | platform admin |
| `deactivated` | Ended: no new attribution, no new commission (recorded as an event `commission_skipped`); history kept | platform admin |
| `rejected` | Application refused; the applicant may apply again, which reopens it as `pending` | platform admin |

Applicants sign up with a normal CareHub/CareFind account (Supabase Auth, confirmed e-mail) on `/affiliate`, then
submit the application. A platform administrator cannot be an affiliate (separation of duties), and no one can
approve, activate or change the rate of their own affiliate record.

Captured: full name, e-mail (the account's), phone, country, promotional channels (allow-list), up to 10 profile URLs
(http/https only), audience description, payout method and payout details (verified by an administrator before the
first payout; changing them clears the verification).

## 3. Referral codes and links

* Format `AF` + 8 characters from a 31-character alphabet without look-alikes (≈ 8.5 × 10¹¹ codes), from
  `gen_random_uuid()` bytes. Unique case-insensitively, and never equal to a legacy agent code.
* One active code per affiliate. `admin_affiliate_regenerate_code` retires the old code (kept, with its clicks and
  referrals) and issues a new one; a retired code no longer attributes new visits.
* The link is `<CareHub app URL>/register?ref=<CODE>`, built from `VITE_CAREHUB_APP_URL` (falling back to the page's
  own origin), never a hard-coded preview domain.

## 4. Configuration (`affiliate_programme_settings`, one row)

| Setting | Initial value | Notes |
|---|---|---|
| `default_rate_percent` | **30.00** | 0–100; changes are written to `affiliate_rate_history` |
| `attribution_window_days` | 30 | click → registration |
| `attribution_model` | `first_click` | `first_click` or `last_click` (section 5 of the attribution document) |
| `commission_duration_months` | 12 | registration → last commissionable payment; 0 = no limit |
| `eligible_payment_methods` | `{paystack, wallet, manual}` | which plan-payment methods earn commission |
| `min_payout_amount` | 5,000.00 | a payout below this is refused |
| `payout_schedule` | `monthly` | informational (`weekly`, `biweekly`, `monthly`, `manual`) |
| `require_dual_payout_approval` | false | when true, a payout must be approved by a different administrator than its creator |
| `suspicious_clicks_per_hour` | 30 | clicks from one hashed IP for one affiliate per hour above this are flagged |

Only plan payments (subscriptions and renewals) are commissionable. Wallet top-ups, appointment payments, shop orders
and CareCoin movements never reach `renew_business_plan` and are never commissionable.

## 5. Commission ledger (`affiliate_commissions`)

Each row: affiliate, referral, business, entry type (`commission` or `clawback`), source plan payment, payment
reference, payment method, eligible base amount (the naira actually recorded on the plan payment), **rate snapshot**,
amount, status, payout, timestamps and actors.

* `amount = round(base_amount × rate_percent / 100, 2)` in `numeric`, enforced by a CHECK. ₦100,000 at 30% → ₦30,000.
* Idempotency: unique `(source_payment_id)` for commissions, unique `reverses_commission_id` for clawbacks;
  `renew_business_plan` itself returns `already_processed` for a replayed reference before any commission logic.
* Identity and money columns are immutable (trigger). No role, `service_role` included, may insert, update or delete
  directly; only the definer functions write. No truncate.
* Status machine: commission `pending → approved | rejected | reversed`, `approved → paid | reversed`; clawback
  `approved → paid | rejected`. `paid` is reached only when a payout is marked paid.
* A later rate change never touches existing rows (the snapshot is the rate).

### Refunds and reversals

`admin_reverse_plan_payment(payment_id, reason, refund_reference)` marks the plan payment `reversed` and:

| Affiliate commission was | Result |
|---|---|
| `pending` or `approved` (not in a paid payout) | status `reversed`; removed from an unpaid payout, whose total is recomputed (cancelled if it falls to zero) |
| `paid` | stays `paid`; a `clawback` entry of the negative amount (`approved`) is created and is deducted from the next payout |
| `rejected` / none | nothing |

Legacy agent commissions: `accrued`/`payable` → `void` (an allowed legacy transition); `paid` → a
`commission_review_flags` row `payment_reversed_after_payout`. Plan expiry is not changed by a reversal; administrators
adjust it with the existing subscription tools if the access should end.

## 6. Payouts (`affiliate_payouts`)

1. `admin_affiliate_create_payout(affiliate, entry_ids?)` gathers the affiliate's `approved` entries that are in no
   payout (commissions and clawbacks), refuses a total below the configured minimum or ≤ 0, and refuses if the
   attribution behind any entry is flagged.
2. `admin_affiliate_approve_payout` (a second administrator when dual approval is on).
3. `admin_affiliate_mark_payout_paid(payout, method, reference, paid_on)` — the reference is required and unique; the
   entries become `paid` in the same transaction. A payout can be paid once.
   The date sent may not be after today **in Lagos** (`carehub_20270462`; before it the UTC day was used).
4. `admin_affiliate_cancel_payout` before payment releases the entries.

Opening a screen or creating a payout never pays anything; only step 3 records money as paid.

## 7. Dashboards

* **Affiliate** (`/affiliate`): referral link and code with copy/share, applicable rate (and whether it is an
  override), clicks, registrations, businesses referred, conversions, eligible payment count and value, earned,
  pending, approved and paid commission, outstanding clawbacks; referral history (business name, type, state,
  registration date, attribution status, conversion), commission history, payout history, payout details, and
  Support. Read-only for financial data.
* **Administrator** (Admin console → Affiliates): applications and affiliates with search and status filter; detail
  with profile, codes, rate history, referrals with fraud flags, commissions, payouts and the audit trail; approve,
  reject, suspend, deactivate, regenerate code, set or clear the individual rate, verify payout details; programme
  settings with rate history; commission review (status/affiliate/date/reference filters, approve/reject in bulk);
  payouts; reconciliation. Admin console → Manual payments (`Money` permission): bank-transfer notices, confirmation
  and payment reversals. Business owners report a transfer from Settings › Plan.

## 8. Joining the programme

CareHub sends no Supabase built-in e-mails and does no client-side sign-up, so an affiliate account is created on the
server: `/affiliate` › "Join" posts an e-mail address to `POST /api/affiliate-signup`. The handler creates an
**unconfirmed** auth user with no password (`signup_source: affiliate`) and sends the CareHub-branded
`affiliate_setup` e-mail (a recovery link) through `sendAuthEmail`. The link lands on
`/reset-password?welcome=1&portal=affiliate`; choosing a password confirms the address and returns the person to
`/affiliate`, where they fill in the application. The endpoint answers `{ ok: true }` for new, existing and failed
addresses alike (padded to `AUTH_EMAIL_MIN_RESPONSE_MS`) and is rate limited per hashed IP (5 per 10 minutes) and per
address (3 e-mails an hour). Applying requires a confirmed e-mail; approval is a platform-admin decision.

Returning affiliates sign in on `/affiliate` with that e-mail and password. "Forgot your password?" goes to
`/forgot-password?portal=affiliate`; the reset e-mail returns them to `/reset-password?portal=affiliate` and then to
`/affiliate`, not the business login. The signed-in portal is their dashboard: referral link and code, clicks,
sign-ups and earnings, referrals, commissions, payouts, payout details and support.

**Where people find it.** The affiliate programme is CareHub's only public recruitment route (2026-12-17):
"Affiliates" in the homepage's top menu (desktop and phone) and "Affiliate programme" in the footer link to
`/affiliate`; the old public agent application page was removed and `/apply-agent` redirects to `/affiliate`; the
agent sign-in page sends newcomers to the affiliate programme; the registration banner for a `?ref=` code says
"Invited by a CareHub affiliate". Tests: landing "promotes the affiliate programme, not the referral-agent programme",
`pages/agent/__tests__/AgentLogin.test.jsx`.

Kept on purpose, for the people and records already in the territory referral-agent programme: the agent sign-in
(`/agent/login`) and dashboard for existing agents, the admin console's agent tools (Team · Agents, agent
applications, earnings and payouts), the agent approval/rejection e-mails sent from those tools, and every `agent_*`
table. Legacy agent `?ref=` codes still attribute through `apply_referring_agent()`.

**Inviting earlier agent applicants (2026-12-17).** Agent applications that were never reviewed (10 at the time) are
closed by inviting the applicant to the affiliate programme. In Admin › Applications, a pending agent application
offers "Invite to the affiliate programme", and a banner offers "Invite all N to affiliates" after a confirmation that
lists every recipient. Each invitation (`pages/admin/applications/affiliateInvite.js`):

1. Queues the `agent_affiliate_invite` e-mail through `/api/email/send` (platform admin only). The payload is the
   applicant's name only. The e-mail links to `/affiliate`, explains that territory agents are no longer recruited, and
   promises no approval, rate or earnings: the applicant still signs up and is reviewed like any affiliate.
2. Only then sets the application's status to `invited_to_affiliate`, with `reviewed_at` and a review note.

If the e-mail cannot be queued, the application is left pending. The server gives this event a fixed idempotency key
per address (`agent_affiliate_invite:<address>`, unique on `email_outbox (app, idempotency_key)`), so a double click, a
second admin or a re-run after a failed status update never mails anyone twice. The bulk run goes one applicant at a
time, shows progress and names anyone it could not invite. The admin dashboard's pending count already excludes the
new status. `carehub_20270407` (applied to production 2026-12-17) closes the table's anonymous INSERT policy, so
nobody can add rows (and so email addresses) to that list any more: only "agent_applications admin manage" remains,
the 14 existing rows are unchanged, and an anonymous insert probe is refused.

The same change fixed a gap in `/api/email/send`: the browser helpers send no subject, so agent e-mails were queued
with an empty subject line. The handler now uses the CareHub subject for the template (`CAREHUB_SUBJECTS`).

## 9. Tests

* `apps/carefind/src/test/affiliate/affiliateProgramme.db.test.js`: programme, attribution, settlement, manual
  payments, payouts and reversals on PGlite with the real migrations (fixture: `affiliate/fixture.js`).
* `apps/carehub/api/__tests__/affiliateReferrals.test.js` (click tracking, cookie, registration attribution, sign-up)
  and `manualPlanPayments.test.js` (admin confirmation endpoint).
* `apps/carehub/src/modules/affiliate/**` (`services/affiliate.test.js`, `services/referralCapture.test.js`,
  `repositories/index.test.js`) and `src/modules/settings/BankTransferNotice.test.js`.
* `packages/shared-email/src/__tests__/authEmail.test.js` and `carehubTemplates.test.js` (`affiliate_setup`,
  `agent_affiliate_invite`).
* Inviting agent applicants: `apps/carehub/src/pages/admin/applications/__tests__/affiliateInvite.test.js` and
  `ApplicationsPanel.test.jsx` ("inviting to the affiliate programme"), `apps/carehub/api/__tests__/email-send.test.js`
  (subject fallback, one invitation per address), `src/lib/__tests__/email.test.js`, and
  `apps/carefind/src/test/affiliate/closeAgentApplications.db.test.js` (carehub_20270407).

The mandatory list is mapped to test names in
[Referral-Attribution-and-Payment-Settlement.md](Referral-Attribution-and-Payment-Settlement.md) §8.

## 10. Configuration and deployment

Environment (server): `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (existing), `CAREHUB_APP_URL` (the public origin
used in e-mail links; required by `affiliate-signup` and `support-staff-invite`), `AFFILIATE_HASH_SALT` (recommended: a random secret for visitor
hashes; falls back to the service key), `AUTH_EMAIL_MIN_RESPONSE_MS` (optional, default 1500).
Environment (client): `VITE_CAREHUB_APP_URL` (optional; the origin shown in referral links, defaults to the current
origin, never a preview domain when set).

Apply in this order, then deploy CareHub:

1. `carehub_20270401_affiliate_programme.sql`
2. `carehub_20270402_manual_plan_payments_and_reversals.sql`
3. `carehub_20270403_customer_support.sql`

The CareHub app degrades gracefully before the migrations exist (the new screens show an error state with retry; the
registration handler logs and continues when the attribution function is missing). After applying, re-read
`pg_proc.proacl` for the new functions (each migration also asserts its grants) and grant the new `Affiliates`
platform permission to the admin roles that should see the panel (roles without explicit permissions see everything).

## 11. Terms and Conditions and the signed agreement (`carehub_20270417`)

### Decision

* **The rate is never typed into the terms.** The text holds `{{commission_rate}}`; the database writes in the
  affiliate's own applicable rate (individual rate, else the programme default) whenever the terms are shown. A rate
  change in Settings therefore shows at once on the dashboard and in the terms, and applies to later payments.
* **Terms are versions, agreements are snapshots, both append-only.** `affiliate_terms_versions` holds each published
  text. `affiliate_agreements` holds one row per signature: the exact text as signed, terms version, commission rate,
  programme figures (eligible period, referral window, payment cycle, minimum payout), full name, e-mail, signature
  (typed name or drawn PNG), date and time, and a SHA-256 fingerprint of what was shown.
* **Only what was on screen can be signed.** The browser returns the fingerprint; if the rate, figures or terms changed
  meanwhile, nothing is stored and the affiliate is shown the current agreement.
* **Signing activates participation, and nothing else depends on it.** Commission recording never checks a signature,
  so money already being earned is not put at risk.

### Behaviour

| Situation | What happens |
|---|---|
| Pending applicant | Sees the rate and the terms; cannot sign yet |
| Approved, never signed | Rate, terms and signature form instead of the dashboard. The code is not shown; visits and registrations with it are not counted |
| Signed | Dashboard and link open; the signed copy opens for Save PDF, Share or Print, and stays under **Agreement** |
| Approved before this migration | Link keeps working (`agreement_grandfathered`); a notice asks them to sign |
| New version, signature required | A notice asks for a new signature; the link keeps working |
| New version, no signature required | A notice says what changed |
| Rate changed after signing | A notice gives the old and new rate; signing again at the new rate is offered, not required |

An open dashboard refreshes when the affiliate returns to the page. Rate and terms changes are also e-mailed (section 12).

### Administration

Admin console › Affiliates › **Terms & Conditions**: edit and preview the text, publish a new version with a summary and
the choice to require a signature, and see how many affiliates still have to sign. An affiliate's page lists their signed
agreements under "Agreements, codes & history". Publishing is recorded in `admin_audit_log`.

### Functions

`affiliate_sign_agreement`, `affiliate_agreement_document` (signer or platform admin), `admin_affiliate_terms`,
`admin_affiliate_publish_terms`, `admin_affiliate_agreements`. `affiliate_my_dashboard` gains `agreement`;
`affiliate_track_click` and `affiliate_attribute_registration` gain the signed-agreement condition.

### Test plan

`apps/carefind/src/test/affiliate/affiliateAgreements.db.test.js` (database), `src/modules/affiliate/services/agreement.test.js`
and `src/modules/affiliate/__tests__/agreementFlow.test.jsx` (screens).

### Deployment

Deploy CareHub first: without the migration the portal works as before. Then apply `carehub_20270417`. In the other order,
newly approved affiliates would have no way to sign until the app is deployed.

## 12. E-mails on rate and terms changes (`carehub_20270418`)

| E-mail | Sent when | To | Contents |
|---|---|---|---|
| `affiliate_rate_changed` | The default or an individual rate changes | Active affiliates whose own rate changed | Old rate, new rate, date. Never the administrator's reason |
| `affiliate_terms_updated` | A terms version is published | Every active affiliate | Version, the published summary, and whether they have to sign |

Insert triggers on `affiliate_rate_history` and `affiliate_terms_versions` queue the e-mails in `email_outbox` through
`enqueue_business_email_event`. One change queues at most one e-mail per affiliate. Pending, rejected, suspended and deactivated
accounts are not e-mailed. A queueing failure never blocks the change: it is recorded in `affiliate_events` as
`notification_failed`. To pause either e-mail, set `enabled = false` on its `email_event_catalog` row.

Deploy CareHub (which holds the templates) before applying the migration.

Tests: `apps/carefind/src/test/affiliate/affiliateChangeEmails.db.test.js` and
`packages/shared-email/src/__tests__/carehubTemplates.test.js`.
