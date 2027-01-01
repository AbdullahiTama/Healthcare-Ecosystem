# Bulk SMS implementation progress

Updated 2026-12-27. **Development only.** Migrations `carehub_20270423` to `20270426` were applied to production on 2026-12-24 with sending, recharges and the provider off; the live objects were compared with a build from these files and are identical. `carehub_20270427` was applied the same day; its function and settings were read back and match the file. No provider, sandbox or live message
has been used, no credit bought and no price published.

| Phase | State | Evidence |
|---|---|---|
| 0 Customer data | Done | Live schema read (metadata and counts only); [architecture](BULK_SMS_ARCHITECTURE.md) |
| 1 Provider research | Done; provider pages opened 2026-12-24 | [comparison](SMS_PROVIDER_COMPARISON.md) |
| 2 Module and dashboard | Done | `bulkSms.test.jsx`; viewed at 1280 and 390 px with sample data |
| 3 Recipients and import | Done | `smsFoundation.db`, `smsServices`, `bulkSms` |
| 4 Consent and opt-out | Done; legal review outstanding | [compliance](BULK_SMS_COMPLIANCE.md) |
| 5 Composer | Done | `smsServices`, `bulkSms` |
| 6 Wallet | Done | `smsCampaign.db`, `smsConcurrency.pg` (real PostgreSQL) |
| 7 Paystack recharge | Done with a fake Paystack; no Paystack test payment made | `smsEndToEnd.db` |
| 8 Provider adapter | Sendozi, corrected against its published API; **fixtures only, never run against its sandbox** | `smsProvider.test.js` |
| 9 Queue and scheduling | Done | `smsCampaign.db`, `smsConcurrency.pg`, `smsEndToEnd.db` |
| 10 Delivery reports | Done, fixtures only | same |
| 11 Sender IDs | Done; approval is manual, outside CareHub | `smsFoundation.db` |
| 12 History, reports, export | Done | `smsCampaign.db`, `bulkSms` |
| 13 Super Admin | Done | `smsCampaign.db`, `bulkSms` |
| 14 Automated reminders | Design only, as asked | [architecture](BULK_SMS_ARCHITECTURE.md) |
| 15 Tests | See below | |
| 16 Documents | Done | this folder |

## Added 2026-12-27

| Part | State | Evidence |
|---|---|---|
| Permission wording versions and permission records | Done; `carehub_20270440` applied 2026-12-27 | `smsConsent.db`, `bulkSms` |
| Monitoring, alerts and alert e-mail | Done; `carehub_20270441` applied 2026-12-27; no alert e-mail has been delivered yet, because there has been no alert | `smsMonitoring.db`, `bulkSms`, `carehubTemplates` |
| Clock, router, worker, webhook as one path | Tested with stand-ins for pg_net, the Vault and Sendozi's servers | `smsWorkerRoute.db` |
| Recharge: paid, failed, pending, wrong amount or currency, bad reference, forged or repeated webhook, database failure, recovery sweep | Tested with a stand-in for Paystack's servers | `smsRecharge.db` |
| Paying from the business wallet | Done; `carehub_20270446` applied and switched on for the pilot business 2026-12-27; a rolled-back trial passed in production, no real purchase yet | `smsWalletPay.db`, `smsConcurrency.pg` (racing purchases and withdrawals), `bulkSms` |
| Automatic access and the shorter workflow | Done; `carehub_20270463` applied 2027-01-01 with sending off | `smsAccess.db`, `bulkSms`, `smsServices` |

Corrected on the way:
- An older screen could wipe the saved permission wording by saving other settings. A missing value now changes nothing.
- An unusable answer to a status lookup was ignored. It is now logged and counted.
- The admin panel never showed a provider's last failure (wrong field name).
- Going live offered the old approval reference again. It must now be typed each time.
- SMS Settings said the wording was kept with each permission (only its number was), and that a number on Do Not Disturb is never charged (the first message is).

Compared with production on 2026-12-27: all 78 SMS functions there are identical to the files (before this change).

**In production, 2026-12-27.** All 26 functions of the two migrations match the files. The older permission was left as it was, marked
"not kept". The checks ran by themselves at 15:10 and 15:15 UTC (0.1 s) with no alert, and the clock records each tick. In a trial that was rolled back,
a made-up critical alert was accepted by the live e-mail rules for both platform administrators, an administrator could open the alerts, and a
call without a session was refused. The worker has not reported yet: it is only called when there is something to send.

## Test results

Run 2026-12-27, with everything above.

| Suite | Result |
|---|---|
| SMS database suites (`apps/carefind/src/test/sms`, 8 files, concurrency on real PostgreSQL 16) | 136 passed |
| All of CareHub | 6,244 passed |
| All of CareFind | 6,721 passed, 78 skipped (they need a real PostgreSQL or live settings; the SMS ones are run above) |
| shared-email; shared-payments | 549 passed; 663 passed |
| Lint and undefined names, both apps; builds | No errors (427 and 285 older warnings); both builds pass |
| Screens at 1280 and 390 px with sample data | No sideways scrolling, no script error |

**Blocked, not done:** Sendozi sandbox (no key here), Paystack test payment (no key here), any real phone. Fixtures prove CareHub's side only.

### Earlier results

Run 2026-12-24, after the adapter was corrected.

| Suite | Result |
|---|---|
| SMS database, end-to-end and concurrency (`apps/carefind/src/test/sms`, 4 files, concurrency on real PostgreSQL 16) | 67 passed |
| SMS services, screens and provider adapter (CareHub) | 86 passed |
| All of CareHub | 6,041 passed |
| All of CareFind | 6,585 passed, 76 skipped (they need a real PostgreSQL or live settings; the SMS ones are run above) |
| shared-payments (unchanged since, not run again) | 663 passed |
| CareHub lint, undefined names, build | No errors; no warning in SMS files; no key name in the built site |

**Not tested:** any real provider, sandbox or phone; a Paystack test payment; the module on a deployed site. On the live database only the structure, the switches and the customer lists (counts only) were checked.

Found by testing and fixed: a deadlock between delivery reports and claims (now a fixed lock order); a campaign name and message
length allowed by the form but not by the database.

## First sandbox trial (2026-12-26)
Set up in production for Health Plus Pharmacy, a test account: Sendozi in test mode, N10 a part (test only), shared sender "CareHub"
(test only, expires 2027-01-02), N100 test credit. No message had been sent when this was written. The trial showed that a campaign could
not be opened on the deployed site; corrected the same day (CODE_AUDIT A167). After the correction: CareHub 6,112 tests passed, build clean.

## Known gaps

- Provider formats are unproven until a sandbox test. An unrecognised answer is held as "Being checked", never counted as sent.
- The signed permission form itself is never stored, only the wording and where the form is kept.
- If the Supabase project is down, no alert can be made or sent.
- The composer's figures are estimates. The review step is exact.
