# Bulk SMS implementation progress

Updated 2026-12-24. **Development only.** Migrations `carehub_20270423` to `20270426` were applied to production on 2026-12-24 with sending, recharges and the provider off; the live objects were compared with a build from these files and are identical. `carehub_20270427` was applied the same day; its function and settings were read back and match the file. No provider, sandbox or live message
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

## Test results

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
- No alerts are sent; administrators must look at the Overview.
- CareHub stores the version number of the permission wording, not a copy of the signed form.
- The composer's figures are estimates. The review step is exact.
