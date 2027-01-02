# Bulk SMS operations

## Setting up (each step needs the owner's go-ahead)

1. Done 2026-12-24: `carehub_20270423`, `20270424`, `20270425`, `20270426` applied in order. Everything was off then; recharges were switched on for the pilot business on 2026-12-27.
   Also `carehub_20270427` (Sendozi's hours, safe repeats for marketing, and which failures are refunded).
   Done 2026-12-27: `carehub_20270440` (permission wording) and `carehub_20270441` (monitoring).
   Done 2026-12-27: `carehub_20270446` (paying from the business wallet), then switched on for the pilot business (audit entry 11).
   Done 2027-01-01: `carehub_20270463` (automatic access for every approved business), with sending switched off first (audit entry 13). Do the list in [BULK_SMS_SIMPLIFICATION](BULK_SMS_SIMPLIFICATION.md) before turning it on. From now on the pilot list only means "may use test mode", *Wallets* is called *Businesses*, and the switches are under *Switches and health*.
2. Deploy CareHub with `SMS_SENDOZI_API_KEY` (a `sk_test_` key), `SMS_SENDOZI_WEBHOOK_SECRET` and `CRON_SECRET`.
3. Done 2026-12-26 (one test call answered 200 with nothing to send): in Supabase Vault add `sms_worker_url` (`https://<carehub>/api/cron/sms-worker`) and `sms_worker_secret` (the value of `CRON_SECRET`).
   If `CRON_SECRET` changes, change `sms_worker_secret` and `email_outbox_cron_secret` too, and redeploy both projects.
4. Admin ▸ Bulk SMS: provider address and *Test mode*; a price; a shared sender ID; one pilot business; then *Sending on*.
5. In Sendozi's console (Developers, Webhooks) add `https://<carehub>/api/webhooks/sms/sendozi` for `message.delivered` and `message.failed`. The
   signing secret is shown once. After three failures in a row Sendozi pauses the address and holds events for 72 hours: resume it there.
6. Credit the pilot wallet with an adjustment. Test mode runs the whole flow and nothing reaches a phone, **but it uses SMS balance**.
   Sendozi's sandbox stops at *accepted*, so test campaigns stay at "awaiting report". That is expected.

Going live: [production checklist](BULK_SMS_PRODUCTION_CHECKLIST.md).

## Stopping

| To stop | Do |
|---|---|
| Everything | Admin ▸ Bulk SMS ▸ Switches ▸ Sending off. Unfinished campaigns wait or pause. |
| Real messages at the server | Remove `SMS_LIVE_SENDING` and redeploy |

*Switches and health* could not save in production before `carehub_20270464` (applied 2027-01-01, CODE_AUDIT A167).
Paystack purchases of SMS credit (*Recharges*) are paused since 2027-01-01 (audit entry 19): turn them on once Paystack no longer adds its fee to the customer.
After the switch-over to one Business Wallet both purchase switches have no effect; balances are adjusted and spending is paused in Admin ▸ Business wallets.
| One campaign | Pause or Cancel in Campaign History |
| Payments from the business wallet | Admin ▸ Bulk SMS ▸ Switches ▸ *Payments from the business wallet* off |
| The timer | `select cron.unschedule('sms-worker-tick')` |

## Alerts (Admin ▸ Bulk SMS ▸ Alerts)

Each alert says what to do. *Acknowledge* stops the daily reminder. *Close* is refused while the problem is still there. Both need a reason
and are audited.

| Alert | Raised when | Severity |
|---|---|---|
| The clock stopped | No tick for 15 minutes | Critical with work waiting, else warning |
| The worker is not set up | Vault address or secret missing with work waiting | Critical |
| The worker does not answer, refuses or returns errors | The last three requests failed | Critical |
| No heartbeat | Five answers of 200 in 15 minutes but no run recorded | Critical |
| Runs keep failing | Three runs in a row with errors | Warning |
| Campaigns are not being sent | A batch 15 minutes late outside a pause or the closed marketing hours | Warning, critical after an hour |
| A campaign is stuck | A batch's lease ended over 15 minutes ago | Critical |
| Reports overdue / stopped | Live only: no final report after 75 hours / nothing for 6 hours and most messages unreported | Warning |
| Reports refused / not recorded / unmatched | 5 in two hours / 3 in two hours / 5 older than an hour | Warning |
| Lookups failing | Three runs in a row | Warning |
| A campaign needs a decision | "Without an answer" | Warning |
| Wallet differs from its ledger | Any difference | **Critical** |
| Recharge problems | Refund needed; paid but not settled for 30 minutes; settled without credit; credit without payment | Critical |
| Business wallet payments | Money left the business wallet without SMS credit, or the other way round | Critical |
| Recharges left open; findings from the payment checks | Unresolved 6 hours after expiry; any open finding on an SMS recharge | Warning |
| A wallet operation failed | Any. Stays until a person closes it | Critical |
| Provider: key or balance | Any since the last success | Critical when live, else warning |
| Provider: rate limit, unavailable, other errors | 3, 3 and 5 tries in an hour | Warning |

## What to watch (Admin ▸ Bulk SMS ▸ Overview)

| Number | Meaning | Action |
|---|---|---|
| Batches waiting, with an old due time | The worker is not running | `select public.sms_tick()` says `off`, `idle`, `not_configured` or `requested`. Check Vault, `CRON_SECRET`, CareHub logs `[cron/sms-worker]` |
| Messages stay *Queued*, the worker answers 200 with `batches: 0` | `SMS_LIVE_SENDING` is not `on` on the server | Set it to `on` in Vercel (CareHub, Production) with the live `SMS_SENDOZI_API_KEY`, then redeploy |
| A Paystack purchase is *needs refund* with `amount_mismatch`, paid about 1.5% more than asked | Paystack adds its own fee to what the customer pays | In Paystack, turn off passing fees to customers; refund or settle the payment |
| Without an answer | The provider may have taken these | Look them up in the provider's records, then *Settle*. Never guess |
| Unmatched reports | Reports for messages CareHub does not know | A few are normal for minutes; growth means a wrong webhook address |
| Wallet mismatches | Balance differs from its ledger | **Must be 0.** Turn sending off and investigate `sms_wallet_mismatches()` |
| Payments to refund | Paid but not creditable | Refund in Paystack |

The database timer sometimes skips a minute ("job startup timeout" in `cron.job_run_details`); every timed job in this project has this.
A skipped minute only delays sending: the next run continues, and nothing is sent twice.

Errors: `provider_balance` top up the provider; `provider_refused_account` check the key and the account; `rate_limited` lower messages a minute.

## Every month

Compare the provider's statement with Admin ▸ Finance (parts and cost) and Paystack with recharges.

**Finance terms.** *Charged*: businesses' charges less refunds, by acceptance date. *Net revenue*: less the VAT inside the price. *Expected provider
cost*: parts at the cost in force, provider VAT included. *Gross margin*: net revenue less provider cost. Paystack fees are passed on and are
not margin. *Owed to businesses*: unspent credit, a liability and not income. Bonus credit costs margin when it is spent.

## Undo

Code: revert the release; tables are unused without it. Database: switch sending off first. Do not drop wallet tables once anyone has recharged.
