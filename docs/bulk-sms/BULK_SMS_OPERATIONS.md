# Bulk SMS operations

## Setting up (each step needs the owner's go-ahead)

1. Done 2026-12-24: `carehub_20270423`, `20270424`, `20270425`, `20270426` applied in order. Nothing can be sent: sending, recharges and the provider are off.
   Also `carehub_20270427` (Sendozi's hours, safe repeats for marketing, and which failures are refunded).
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
| One campaign | Pause or Cancel in Campaign History |
| The timer | `select cron.unschedule('sms-worker-tick')` |

## What to watch (Admin ▸ Bulk SMS ▸ Overview)

| Number | Meaning | Action |
|---|---|---|
| Batches waiting, with an old due time | The worker is not running | `select public.sms_tick()` says `off`, `idle`, `not_configured` or `requested`. Check Vault, `CRON_SECRET`, CareHub logs `[cron/sms-worker]` |
| Without an answer | The provider may have taken these | Look them up in the provider's records, then *Settle*. Never guess |
| Unmatched reports | Reports for messages CareHub does not know | A few are normal for minutes; growth means a wrong webhook address |
| Wallet mismatches | Balance differs from its ledger | **Must be 0.** Turn sending off and investigate `sms_wallet_mismatches()` |
| Payments to refund | Paid but not creditable | Refund in Paystack |

The database timer sometimes skips a minute ("job startup timeout" in `cron.job_run_details`); every timed job in this project has this.
A skipped minute only delays sending: the next run continues, and nothing is sent twice.

Errors: `provider_balance` top up the provider; `provider_refused_key` check the key; `rate_limited` lower messages a minute.

## Every month

Compare the provider's statement with Admin ▸ Finance (parts and cost) and Paystack with recharges.

**Finance terms.** *Charged*: businesses' charges less refunds, by acceptance date. *Net revenue*: less the VAT inside the price. *Expected provider
cost*: parts at the cost in force, provider VAT included. *Gross margin*: net revenue less provider cost. Paystack fees are passed on and are
not margin. *Owed to businesses*: unspent credit, a liability and not income. Bonus credit costs margin when it is spent.

## Undo

Code: revert the release; tables are unused without it. Database: switch sending off first. Do not drop wallet tables once anyone has recharged.
