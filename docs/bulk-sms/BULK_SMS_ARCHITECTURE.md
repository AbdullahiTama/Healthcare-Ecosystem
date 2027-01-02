# Bulk SMS architecture

## Parts

| Part | Where |
|---|---|
| Permissions, contacts, consent, opt-outs, sender IDs, prices | `supabase/migrations/carehub_20270423_sms_foundation.sql` |
| Wallet, ledger, recharges, settlement | `carehub_20270424_sms_wallet.sql` |
| Campaigns, queue, delivery reports, history | `carehub_20270425_sms_campaign_engine.sql` |
| Platform administration | `carehub_20270426_sms_admin.sql` |
| Permission wording versions, permission records | `carehub_20270440_sms_consent_wordings.sql` (applied 2026-12-27) |
| Monitoring and alerts | `carehub_20270441_sms_monitoring.sql` (applied 2026-12-27) |
| Paying from the business wallet | `carehub_20270446_sms_wallet_pay.sql` (applied 2026-12-27) |
| Automatic access, holds, saved messages, usage | `carehub_20270463_sms_automatic_access.sql` (applied 2027-01-01); see [BULK_SMS_SIMPLIFICATION](BULK_SMS_SIMPLIFICATION.md) |
| Pricing, confirming, recharging, opt-out endpoint | `apps/carehub/api/_handlers/sms.js` (`POST /api/sms`) |
| Worker | `api/_handlers/cron-sms-worker.js`, `api/_lib/sms/worker.js` (`/api/cron/sms-worker`) |
| Delivery reports | `api/_handlers/webhooks-sms.js` (`POST /api/webhooks/sms/<provider>`) |
| Provider adapters | `api/_lib/sms/adapters.js`, `sendozi.js` (the contract is described there) |
| Business screens | `apps/carehub/src/modules/bulk-sms/` (`/dashboard/bulk-sms`) |
| Opt-out page | `OptOutPage.jsx` (`/o/<token>`) |
| Super Admin | `admin/SmsAdmin.jsx`, `admin/AlertsPanel.jsx` (Admin ▸ Bulk SMS, platform permission `Bulk-SMS`) |

## Where customers come from (Phase 0)

| Segment | Source of truth | Note |
|---|---|---|
| All customers, chosen people | `clients` (merged records left out) | |
| Groups | new `client_groups` | `clients` has no group field |
| Not visited recently | last `sales` or completed `appointments`, else the client's creation date | |
| Upcoming and missed appointments | `appointments` | dates are text; rows without a real date are ignored |
| Outstanding balance | `debts` that the customer owes | needs View finance |
| Refill due | new `client_refill_dates` | CareHub stored no refill date; only a date is kept, never a medicine |
| Imported | new `sms_contacts` | kept apart from `clients` |

**Gap:** no reliable marketing consent existed. Businesses must record permission before the first marketing campaign, so at first
most customers show "No permission recorded". This is intended.

## Sending

1. **Draft** (`sms_save_draft`). The browser chooses the id, so saving twice is one draft.
2. **Quote.** The server renders each person's text, counts its parts and prices it.
3. **Confirm.** The browser returns only the version, count and cost it was shown. The server does step 2 again and
   `sms_confirm_campaign` re-checks consent, sender, price and balance, then reserves the money and creates the queue in one transaction.
4. **Work.** `pg_cron` calls the worker each minute (the hosting plan's cron is daily). It claims a batch with a lease, marks it as
   *begun* before calling the provider, sends, and records results. Consent and opt-outs are checked again at the claim.
5. **Reports** arrive by webhook, or by asking.

**No duplicates.** A batch whose worker died *before* beginning is safe to repeat. *After* beginning, it is repeated only on a route
with provider idempotency (Sendozi documents it for both). Repeats stop after 23 hours, before
the provider forgets the key at 24. Otherwise its messages become "Being checked" and a person settles them. Money for them stays held.

**Accepted is not delivered.** They are separate states and are never added together.

**Lock order:** campaign, batch, recipient, wallet, provider health. Work over several campaigns takes the `sms_worker` advisory lock.

## Money

> After the switch-over to one Business Wallet (`carehub_20270465`, not run yet) the same reserve, charge, release and refund steps act on
> `business_wallets`, `sms_wallets` is closed history, and credit is no longer bought: the owner adds money to the one wallet. See
> [Unified-Business-Wallet.md](../architecture/Unified-Business-Wallet.md).

All amounts are whole kobo. `sms_wallets` holds *available* and *held*. `sms_wallet_transactions` is append-only with a unique
reference, and the balance changes only through `_sms_wallet_post`. Confirming reserves; provider acceptance charges; refusal releases.
A message accepted and later reported undelivered is refunded only when the provider does not charge for it
(`charges_undelivered`), or lists the reason as not charged (`uncharged_reasons`, from `carehub_20270427`). Prices are versioned; a confirmed campaign keeps its price.

Recharges use the shared payment engine with the purpose `sms_wallet_recharge`. The webhook and the return page both settle by
reference, once. Nothing touches the business wallet or subscription tables.

### Paying from the business wallet

The account owner can also buy credit with money already in the business wallet (`/api/sms` action `pay_wallet`, then
`sms_pay_from_business_wallet`). It is off until *Payments from the business wallet* is switched on, and follows the pilot list until
`carehub_20270463` (2027-01-01), then the approval of the business
(switched on for the pilot business on 2026-12-27).

- **One step.** The debit, the business wallet's ledger row (`sms_credit`), the recharge row and the SMS credit are written in one transaction
  under the business wallet's row lock, the lock withdrawals take. Either all of it happens or none.
- **Owner and PIN.** Only the login that owns the account, never staff, and only with the withdrawal PIN. Five wrong tries lock it for 15 minutes
  and warn the owner.
- **Once.** The screen keeps one request id per purchase, so a repeat after a lost answer returns the first result.
- **Only explained money.** Never held money, and never more than the wallet's own ledger explains. Two wallets hold ₦5,000 each that no record
  explains; the owner has yet to decide about it, and until then it cannot become credit.
- **Limits.** The recharge minimum and maximum, and a limit per business over 24 hours (₦100,000 unless changed in Switches).
- **One way.** SMS credit never goes back, so this is no way around the withdrawal checks.
- **Told and watched.** The owner is e-mailed. The monitor raises a critical alert if either side of a purchase is missing.
- There is no `payment_intents` row: no provider is involved, so nothing has to be verified with one.

## Permission wording

Saving new words adds a row to `sms_consent_wordings` (business, version, exact words, when, who, the version it replaced). The database, not
the caller, links each new permission to the version in use at that moment. Versions and permissions can only be added: updates, deletes and
truncation are refused, for the server too. Withdrawals need no wording. A permission recorded before versions existed says "not kept" and
stays unlinked: **old wording is never reconstructed**. Words that were in use when the update is applied are stored as "in use before",
with no author, because that is not known.

## Monitoring

`pg_cron` runs `sms_monitor_run()` every five minutes. It reads what the parts already record, plus a heartbeat from the worker, the clock's own
requests and answers (`sms_worker_requests`), and hourly counts of refused or unrecorded webhooks and failed wallet operations.

- One problem is one open row in `sms_alerts`, however often it is found. It closes by itself when the check no longer finds it.
- Critical: e-mailed to the platform administrators, then daily until acknowledged. Warning: once. Information: never. A problem that
  returns within an hour (critical) or six hours (warning) is not e-mailed again.
- E-mail uses the existing outbox (event `sms_ops_alert`), never Bulk SMS. It holds counts and advice, no names, numbers or message text.
- A check that cannot run is itself an alert, and closes nothing.
- The database runs the checks, so they work when CareHub does not. If `pg_cron` itself stops, the daily `reconcile-payments` cron runs them once.
  **Both the checks and the e-mail live in the same Supabase project: if that project is down, nobody is told.** An outside uptime check would cover this.

The thresholds are in [operations](BULK_SMS_OPERATIONS.md).

## Security

- Tables are closed to the browser. Functions check the business and the person's switch: `canViewSms`, `canSendSms`,
  `canManageSmsContacts`, `canManageSmsWallet`, `canExportSms`, `canSendHealthSms`. No role but Owner has them by default.
- A person with **Manage staff** can give these switches to a role. They let that person spend the SMS balance.
- `/api/sms` asks the database *as the signed-in user* before using the service role.
- Keys live only in server variables. The provider's address is limited to its own domain, so a changed setting cannot send the key
  elsewhere. A test key is refused in live mode and the reverse.
- Two locks before a real message: the provider is *live* in the database (needs an approval reference) and `SMS_LIVE_SENDING=on`.
- There is no fake provider in the application; the database refuses such a name. The fake lives in one test file.
- Exports neutralise spreadsheet formulas, leave message text out, and are audited.

## Limits

Up to 5,000 recipients in a campaign and 7 parts or 1,000 characters in a message (Sendozi's limit). Measured on local PostgreSQL 16 with 5,000 customers: list 0.3 s,
quote 0.6 s, confirm 0.9 s. At the configured 240 messages a minute, 5,000 messages take about 21 minutes.

## Automated reminders (design only, not built, not active)

A rule (`purpose`, segment, days before, time, template, sender, monthly spending limit) would create an ordinary campaign once a day
through the same quote and confirm path, so consent, prices, reservation and history stay the same. It would need: the owner's switch per
rule, a unique key of rule, person and event so nobody is reminded twice, a spending limit, automatic pause on low balance, and
the fixed wording for refills. Build it after a successful pilot.
