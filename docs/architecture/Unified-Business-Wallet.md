# One Business Wallet for every CareHub service

Status (2027-01-02): built and tested. **Migration `carehub_20270465` was applied to production on 2027-01-02. The switch-over has not been run, so every business still uses the old wallets.** The trial report that day: ready, no blockers, three wallets. One would have N5,100 to spend (N100 SMS credit, N5,000 unspent top-up); nothing else moves.
Until both happen the app behaves as before. No real payment or SMS has been made through the new path.

Part A is the audit. It was read from the code and, read-only, from the production database. Part B is the design. Part C is the rollout.

## Part A. Audit

### 1. The wallet before this change

| Part | Where |
|---|---|
| Balance | `business_wallets(business_id, held_balance, available_balance)`, whole kobo, never negative |
| Ledger | `business_wallet_transactions(type, amount, reference, status, ...)`, unique references per type |
| Money in | bookings (`booking_credit`), shop sales (`shop_credit`, later `shop_release`), owner top-ups (`topup`) |
| Money out | withdrawals, customer refunds, SMS credit (`sms_credit`) |
| Payments | `payment_intents` row first, then Paystack, then `settle_payment_intent()`, the only way to credit. Amount, currency and provider must match exactly, otherwise `needs_refund` |
| Checks | `reconcile_business_wallets()` in the nightly run |

**Does it already do everything needed? No.** Most of it is *customers' money already earned*, which the owner may withdraw. It had no held amount
for work on its way, no category, description or actor, no common way to charge for a service, and top-ups were mixed with earnings.

### 2. SMS payments before this change

`sms_wallets(available_kobo, reserved_kobo)` with its own append-only ledger `sms_wallet_transactions` and purchases `sms_wallet_recharges`. Credit came
from Paystack (`sms_wallet_recharge`), from the business wallet (`sms_pay_from_business_wallet`, owner and PIN), or an administrator. One function,
`_sms_wallet_post()`, wrote every entry: reserve, charge, release, refund. Because of that one function, the campaign engine did not need rewriting.

### 3. Payment gateway

Paystack only, server side (`packages/shared-payments`). One signed webhook (in CareFind) serves both apps; the return page calls the same
settlement. Repeats answer `already_settled`. A nightly sweep settles payments whose browser closed. Keys are server environment variables.

### 4. SMS provider

Sendozi through an adapter (`api/_lib/sms/adapters.js`). The key is on the server, and a second server switch (`SMS_LIVE_SENDING`) must also be on. Background
worker with leases, idempotency keys where the provider documents them, and a person's decision where a timeout leaves the result unknown.
Delivery reports arrive by signed webhook, with lookups for missing ones.

### 5. What exists already and was kept

Automatic SMS access for approved businesses, no routine approval, recipient choice, segment counting, cost recalculated on the server,
reserve then settle, per-recipient status and campaign history were all built (`carehub_20270423` to `20270464`). They are unchanged.

### 6. Duplicates found

| Duplicate | Now |
|---|---|
| Two prepaid balances (`sms_wallets`, top-ups in `business_wallets`) | one: `business_wallets.spendable_balance` |
| Two ledgers | one; the old SMS ledger stays as read-only history |
| Two Paystack purchases (`business_wallet_topup`, `sms_wallet_recharge`) | one: `business_wallet_topup` |
| Two "pay from business wallet" functions for SMS and plans | one charge function |
| Two administrator adjustments | one: `business_wallet_admin_adjust` |

Advertising and premium features: CareHub charges for neither today. The categories and the charge function are ready; no prices were invented.

### 7. Risks

| Risk | Answer |
|---|---|
| The same money counted twice | every SMS purchase from the business wallet must have its matching debit, or the switch-over refuses to run |
| Money with no record (two wallets in production hold N5,000 each that no entry explains) | left where it is, reported, never made spendable |
| Customers' money becoming spendable | separate columns; only the owner can move earnings, with the PIN |
| Gift or test credit leaving as cash | prepaid money cannot be withdrawn |
| A campaign on its way | its held money moves as held |
| A payment started before and paid after | settles into the new balance |
| Code released before the database | the app asks `financial_config`, which already exists (see audit A179) |

Production on 2027-01-02: one SMS wallet, a test account with N88 available and N12 held; three business wallets. No business had bought SMS credit successfully.

## Part B. Design

### 8. The model

`business_wallets` holds two kinds of money in one row:

| Column | Meaning | Leaves by |
|---|---|---|
| `spendable_balance` | **Available**: prepaid, for any CareHub service | charges |
| `reserved_balance` | **Reserved**: held for work on its way | charge or release |
| `available_balance` | **Earnings**: customers' payments | withdrawal, customer refund, or moved by the owner |
| `held_balance` | earnings not released yet | release |

Every entry in `business_wallet_transactions` carries its effect on the prepaid columns, a category (`funding`, `sms`, `subscription`, `advertising`, `premium`,
`other_service`, `transfer`, `adjustment`, `migration`), a description, the campaign or item it was for, the actor and the balance after.

| Function | For |
|---|---|
| `_bw_post` | the only writer of prepaid money; triggers refuse any other |
| `charge_business_wallet(business, service, amount, reference, description)` | any paid service |
| `refund_business_wallet_charge(service, charge reference, amount, ...)` | a service giving back its own charge, never more than it took |
| `pay_plan_from_business_wallet` | the plan: charge and renewal together |
| `business_wallet_move_earnings` | earnings to wallet money: owner, PIN, daily limit, one way |
| `business_wallet_overview`, `business_wallet_history` | the Wallet page |
| `business_wallet_admin_*` | overview, adjustment, suspension, limits; each change needs a reason and is recorded for good |

**Adding a paid service.** Look the price up on the server, then call `charge_business_wallet` with the service role and a reference that is the same if the request
is repeated. Check `ok`; the reasons are `insufficient`, `suspended`, `business_not_active`, `not_open`. Never send the price from the browser.

### Security

* A browser can read its own wallet and nothing else. It has no write right on the tables, and no money function can be called from it.
* Viewing needs the owner, a role with the Wallet page, or a platform administrator. Each function checks.
* Charges lock the wallet row, so two at once cannot spend the same money. A repeated reference returns the first result.
* Entries on prepaid money cannot be changed or deleted, by anyone.
* The switch-over can be run only by the database owner.

### 9. Files

Database: `supabase/migrations/carehub_20270465_unified_business_wallet.sql`. API: `api/_handlers/business-wallet.js` (new), `initiate-wallet-topup.js`,
`verify-wallet-topup.js`, `_lib/walletState.js` (new). Screens: `src/modules/wallet/`, `src/modules/bulk-sms/`, `src/modules/settings/`, the admin console.
Shared: `packages/shared-payments/src/effects.js` (balance in the top-up e-mail).

### 10. Migration

`carehub_20270465` only adds. The money moves in `business_wallet_cutover()`, per business: SMS available and held move across; top-ups not yet spent or
withdrawn become prepaid (withdrawals are taken to have used earnings first); the rest stays. Totals are compared before and after in the same transaction,
and any difference undoes everything. The report stays in `business_wallet_migrations`.

## Part C. Rollout

1. Back up. Apply `carehub_20270465`. Nothing changes for anyone.
2. `select business_wallet_cutover(true);` and read the report. `blockers` must be empty.
3. In a quiet hour: `select business_wallet_cutover(false);`
4. Check `select * from sms_wallet_mismatches();` (empty) and `select * from reconcile_business_wallets();` (only what was there before).
5. One real top-up of N100 and one real SMS, watched to the end.

**Undo.** `select business_wallet_cutover_undo('reason');` works until the first new entry. After that, suspend spending and correct forward. Keep `sms_wallets` and
`sms_wallet_transactions`: they are the history.

**Before step 3, the owner decides:**

* Top-ups become money for CareHub services and can no longer be withdrawn. Until now they could.
* Paystack must stop adding its fee to the customer ("pass fees to customer"). With it on, every payment arrives larger than asked and is held for refund.
* One such payment (N111.68) still has to be refunded.

## Limits

* A card payment reversed by the bank after it was credited is not taken back automatically. An administrator corrects it with an adjustment.
* Only the owner can add money. The old switch *Buy SMS credit* let staff buy credit; it has no effect after the switch-over.
* Plans do not renew by themselves from the wallet; the owner presses the button.
* The gateway's keys and the plan prices are changed in the server settings and the code, not on the admin page.

## Tests

`apps/carefind/src/test/wallet/` (rules, every starting position, real concurrency) and every Bulk SMS database suite a second time on the one wallet
(`apps/carefind/src/test/sms/*.unified.*`). App: `api/__tests__/businessWallet.test.js`, `src/modules/wallet/`, `src/modules/bulk-sms/__tests__/`.
