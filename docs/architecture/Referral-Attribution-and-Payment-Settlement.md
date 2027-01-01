# Referral Attribution and Payment Settlement

Status: implemented in the repository; migrations `carehub_20270401` and `carehub_20270402` are **not applied to
production**. Companion to [Affiliate-Marketing-and-Commission-System.md](Affiliate-Marketing-and-Commission-System.md)
(programme, ledger, payouts) and [../security/Affiliate-and-Support-Permissions.md](../security/Affiliate-and-Support-Permissions.md).

This document covers the two places where money and trust meet: **how a business becomes an affiliate's referral**,
and **how a confirmed payment becomes exactly one commission**.

## 1. Principles

* The browser reports; the server decides. A referral code in a URL, a cookie value, an amount or a "paid" flag sent
  by a client is never taken as fact. Attribution, rates, amounts and statuses are computed in the database.
* One payment writer. Every plan payment, online or manual, is written by `renew_business_plan`, and the commission
  step runs inside that same transaction.
* Never overwrite, never double count. An attribution is written once and is immutable; a payment reference is
  unique; a commission is unique per source payment; a payout can be paid once.
* Minimal data. No device fingerprinting. Visitor IP and user agent are stored only as keyed hashes
  (HMAC with a server secret), referrers only as a host name, landing pages only as a path without query string.

## 2. Referral link visit (click tracking)

```
Visitor opens https://<app>/register?ref=AF7K2Q9X  (any page accepts ?ref=)
  │
  ├─ App.jsx → captureReferralFromUrl()  (src/modules/affiliate/services/referralCapture.js)
  │     validates the shape (6–20 letters/digits), once per code per tab (sessionStorage),
  │     POST /api/affiliate-referrals { code, path, referrer }   — fire-and-forget, never blocks the page
  │
  └─ api/_handlers/affiliate-referrals.js
        rate limit 20/min per hashed IP · rejects malformed codes without a database call
        hashes IP + user agent with AFFILIATE_HASH_SALT (or the service key) · keeps referrer host and path only
        reads the existing `ch_aff` cookie (if any) and calls affiliate_track_click(code, existingToken, …)  [service role]
          └─ database: code must be active and its affiliate `active`; records an affiliate_clicks row;
             issues a 256-bit random token, stores only SHA-256(token), expiry = now + attribution_window_days;
             flags the click `suspicious` when one hashed visitor exceeds suspicious_clicks_per_hour
        sets  ch_aff=<token>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=<window>
        always answers { ok: true } (an unknown code is not revealed)
```

**Attribution model** (`affiliate_programme_settings.attribution_model`, default `first_click`):

* `first_click`: while a visitor holds a live, unconverted token, later clicks (even on another affiliate's link)
  are logged as `kept_existing` and do not replace it. The earliest valid visit inside the window wins.
* `last_click`: a click on a *different* affiliate's link issues a new token that replaces the cookie; repeated
  clicks on the same affiliate keep the existing token.

**Persistence across navigation.** The token lives in a first-party HttpOnly cookie scoped to `/api`, so it survives
page navigation, reloads and returning later inside the window, is never readable by page scripts, and is sent only
to CareHub's own API. Nothing is kept in `localStorage`.

## 3. Registration (binding a business to an affiliate)

`POST /api/register-business` creates the business exactly as before. Afterwards, and only if the request carried a
`ch_aff` cookie or a typed referral code, it calls `affiliate_attribute_registration(email, token, typedCode)`
(service role) and clears the cookie. A failure is logged and **never fails the registration**.

Precedence inside the database function (it never overwrites):

1. **Legacy referral agent.** The existing `apply_referring_agent` trigger has already resolved `referral_code_used`
   against active agents. If the business has a `referring_agent_id`, the result is `legacy_agent` and no affiliate
   attribution is written. A trigger also refuses an affiliate attribution for such a business. Legacy codes are
   never reinterpreted as affiliate codes; affiliate codes start with `AF` and are checked against agent codes.
2. **Already attributed** → `already_attributed` (the row is immutable; updates and deletes raise).
3. **Tracked link visit** (cookie token): must exist, be unexpired (`expired`), unconverted (`token_used`), and
   belong to an `active` affiliate (`affiliate_not_active`).
4. **Typed code** (`code_entry`) when there is no valid link visit: active code of an active affiliate.
5. **Self-referral** is refused (`self_referral`) when the business e-mail equals the affiliate's e-mail or the
   e-mail of the affiliate's sign-in account. It is logged as `attribution.self_referral_blocked`.
6. **Fraud signals** do not block the referral; they mark it `flagged` for review:
   `phone_matches_affiliate`, `suspicious_click_volume`, `registration_burst` (10+ referrals in 24 hours).

The attribution row stores the affiliate, code, click, source, `eligible_until` (registration +
`commission_duration_months`, or open-ended when 0), the flags and `review_status` (`clear` / `flagged` / `rejected`).
The click is marked converted, so a token attributes one business only.

**Delayed registration.** A visitor may register any time before the token expires (the window is set per click when
it is issued), so a later change of the window does not retroactively extend or shorten existing clicks.

## 4. Payment settlement → commission

```
Paystack redirect (verify-plan-payment) ─┐
Paystack webhook (shared)               ─┼─ settle_payment_intent ─┐
Wallet settlement / "check payment"     ─┘                         ├─ renew_business_plan(business, months, naira, reference)
Manual bank transfer (admin confirms)  ── confirm_manual_plan_payment ┘      │  locks the business, unique plan_payments.reference,
                                                                             │  extends plan_expires_at, writes the receipt
                                                                             ├─ _record_referral_commission(payment)   (legacy agents, unchanged)
                                                                             └─ _record_affiliate_commission(payment)  (new, one added line)
```

`_record_affiliate_commission`:

* needs a `success` payment with a positive amount and an affiliate attribution for the business;
* **skips** (and logs `commission.skipped` with the reason) when the attribution is `rejected`, the affiliate is
  `deactivated`/`rejected`/`pending`, the payment method is not in `eligible_payment_methods`, the payment is after
  `eligible_until`, or the rate is 0;
* otherwise inserts one `pending` commission with a **snapshot** of base amount, rate and method:
  `amount = round(base × rate / 100, 2)`, rate = the affiliate's override, else the programme default;
* holds it with a reason when the affiliate is `suspended` (`affiliate_suspended`) or the attribution is `flagged`
  (`attribution_flagged`); a held commission cannot be approved until the cause is cleared;
* is idempotent: a unique index on `(source_payment_id) where entry_type = 'commission'` plus `on conflict do nothing`.

**Duplicate deliveries.** A webhook and a redirect for the same Paystack reference, or a reloaded return page, reach
`renew_business_plan` with the same reference; the second call returns `already_processed = true` and writes neither a
payment nor a commission. A business referred by a legacy agent earns only the agent commission.

## 5. Manual bank transfers

1. The business Owner reports a transfer (Settings › Plan › "Tell us about the transfer") →
   `submit_manual_payment_notice` stores a `submitted` notice. **Nothing is activated** and no commission exists.
   The date may not be after today **in Lagos**, here and at confirmation (`carehub_20270461`; before it the UTC day was used,
   which refused today's date from 00:00 to 01:00).
2. A platform administrator checks the bank account, then confirms in Admin console › Manual payments. The browser
   sends `POST /api/manual-plan-payments` with the months, the **amount actually received**, the date, the bank
   reference and a fresh **idempotency key** (UUID per dialog).
3. The handler verifies the caller's session and platform-admin status, looks up the business's plan and computes the
   **list price server-side** (`listPriceFor`), then calls `confirm_manual_plan_payment` with the service role.
4. The function re-checks the actor is a platform admin, requires a written reason when the amount differs from the
   list price, refuses a bank reference that was already confirmed, ties the notice to the business, and calls
   `renew_business_plan(..., 'MANUAL-<id>')`. Plan activation, the receipt and the commission follow from that one
   call: **the same formula and guard as online payments**.
5. A retry with the same idempotency key returns the first result (`already_processed: true`); a new key with the
   same bank reference is refused. Rejecting a notice (`reject_manual_payment_notice`) records the reason.

## 6. Refunds and reversals

`admin_reverse_plan_payment(payment, reason, refundReference)` (platform admin) marks the plan payment `reversed`
(once; `plan_payment_reversals.payment_id` is unique) and then:

* affiliate commission **not yet paid**: status `reversed` (removed from an unpaid payout, which is re-totalled);
* affiliate commission **already paid**: a negative `clawback` entry referencing it, deducted from the next payout;
  the paid entry itself is never edited;
* legacy agent commission: an unpaid one is voided; a paid one gets a `commission_review_flags` row for follow-up.

Plan dates are not rolled back automatically; that is a business decision taken separately.

## 7. Reconciliation

`reconcile_affiliate_commissions()` (Admin console › Affiliates › Reconciliation) reports, without changing anything:

* `missing_commission`: an eligible payment of an attributed business with no commission and no logged skip;
* `wrong_base`: a commission whose base differs from its payment;
* `both_programmes`: a payment that earned both a legacy agent and an affiliate commission.

## 8. Test map (mandatory list → tests)

DB = `apps/carefind/src/test/affiliate/affiliateProgramme.db.test.js` (PGlite, the real migrations).
API = `apps/carehub/api/__tests__/affiliateReferrals.test.js` / `manualPlanPayments.test.js`.
UI = `apps/carehub/src/modules/affiliate/**.test.js`.

| # | Requirement | Test |
|---|---|---|
| 1 | Affiliate application | DB "applying creates a pending affiliate with no code", "validates the application"; API affiliate-signup tests |
| 2 | Affiliate approval | DB "only a platform administrator approves; approval issues a hard-to-guess AF code" |
| 3 | Referral-code generation | DB same as 2, "codes are unique across affiliates", "code regeneration" |
| 4 | Referral-link tracking | DB "a valid click issues a token; only its hash is stored"; API "records a click with hashed visitor data…" |
| 5 | Attribution persistence across navigation | API "passes the existing cookie so the first click is kept"; cookie flags test; UI referralCapture "once per tab" |
| 6 | Registration through referral link | DB "registration through the link attributes the business"; API register-business tests |
| 7 | Registration after a delay within the window | DB "a registration days after the click, still inside the window, attributes to the link" |
| 8 | Expired attribution | DB "an expired click does not attribute"; "a payment after the commission window earns nothing" |
| 9 | Invalid referral code | DB "an invalid or unknown code records nothing"; API "does not call the database for a malformed code" |
| 10 | Suspended affiliate referral | DB "a suspended affiliate cannot gain new referrals", "…keeps earning…, held as pending" |
| 11 | Self-referral rejection | DB "self-referral is refused"; "an administrator cannot act on their own affiliate record" |
| 12 | Duplicate registration protection | DB "an attribution is never overwritten and a token is single-use", "the attribution row is immutable" |
| 13 | Default commission rate | DB "an online payment creates one pending commission at the default 30%" |
| 14 | Individual override | DB "a per-affiliate override applies to later payments only" |
| 15 | Rate change history | same test (rate history row, append-only) |
| 16 | Historical rate preservation | same test (earlier commission keeps 30%); "a commission amount cannot be edited" |
| 17 | Online eligible payment | DB test 13; "an ineligible payment method earns nothing" |
| 18 | Webhook duplicate delivery | DB "a duplicate settlement (webhook + redirect) creates no second payment or commission" |
| 19 | Return-page reload | same test (same reference twice → `already_processed`) |
| 20 | Manual transfer confirmation | DB "confirming renews the plan through renew_business_plan and earns the same commission"; API confirm tests |
| 21 | Repeated manual confirmation | DB "a retried confirmation (same idempotency key)…", "the same bank reference cannot be confirmed twice"; API "returns the first result for a retried request" |
| 22 | Commission idempotency | DB tests 18 and 21 (unique per source payment) |
| 23 | Affiliate dashboard isolation | DB "an affiliate sees only their own record, codes and ledger" |
| 24 | Administrator access | DB "the admin list is admin-only", "only a platform administrator approves", "approves pending commissions (admin only)" |
| 25 | Commission approval/rejection | DB "approves pending commissions", "a flagged attribution … cannot be approved until cleared" |
| 26 | Payout creation | DB "creates a payout of the approved entries", "a payout below the minimum is refused" |
| 27 | Duplicate payout prevention | DB "an entry cannot be in two payouts", "marks the payout paid once; a second attempt or reused reference is refused" |
| 28 | Refund/reversal | DB "reversing an unpaid commission…", "reversing a paid commission creates an auditable clawback", "a clawback is deducted from the next payout" |
| 29 | Legacy agent compatibility | DB "a business referred by a legacy agent is never an affiliate referral", "a payment of a legacy-agent business creates only the agent commission", "reversing a legacy-agent payment voids the unpaid agent commission"; existing commission-engine suites unchanged |

Security tests: privilege escalation and self-assigned rates ("clients cannot write any affiliate table directly",
"attribution functions are service-role only", API "the client cannot choose the affiliate, rate or commission");
fake confirmations ("confirmation is service-role only and re-checks the actor", API non-admin rejection); amount
manipulation (API "confirms with the server-computed list price", DB "an amount different from the list price needs a
reason"); duplicate commissions and payouts (rows 21, 22, 27); cross-affiliate and cross-business access (row 23,
"owners see only their own notices").
