# Bulk SMS production checklist

Status 2026-12-27: **Development only. Not ready for a pilot.** Tick an item only with evidence.

Read again on 2027-01-01: Sendozi is now **live**, recharges and wallet payments are on, still one pilot business; prices were marked test only (₦12 a part set later that day, approved by the owner), and the shared sender was a test entry, approved the same day on the owner's word that Sendozi confirmed it.

Checked in production on 2026-12-27 (read only): sending is switched on, recharges off (switched on for the pilot business later that day at the owner's request, before a Paystack test payment), pilot only, one pilot business; Sendozi in **test mode**;
2 draft campaigns; no batch, message, delivery report or recharge has ever existed. The setup of 2026-12-26 was test configuration: its price
and shared sender ID are marked test only and approve nothing below.

**To clear up with the owner:** the audit shows Sendozi was set to *live* for 11 minutes on 2026-12-26 (12:14 to 12:26 UTC) with the approval
reference "12345". Nothing was sent. That is not a real approval reference. `SMS_LIVE_SENDING` could not be read from here: confirm it is not set.

**Owner decisions**
- [ ] Provider chosen from the [comparison](SMS_PROVIDER_COMPARISON.md); its questions answered in writing
- [ ] Selling prices and recharge packages approved
- [ ] Paid live test approved, with a spending limit
- [ ] Refund rule for undelivered messages approved

**Legal**
- [ ] [Compliance notes](BULK_SMS_COMPLIANCE.md) reviewed by a Nigerian lawyer (GAID 2025 and the NCC page were opened; the NDPA 2023 was not)
- [ ] Business terms, privacy notice, provider agreement, retention periods

**Sandbox**
- [x] Four migrations applied (2026-12-24)
- [x] `carehub_20270427_sms_provider_facts` applied (2026-12-24)
- [ ] Sendozi account with its business check (KYC) approved: no key, even a test key, can be made before that
- [x] The clock runs in production: 1,150 of 1,427 ticks succeeded in 24 hours, 276 were skipped by "job startup timeout" (2026-12-27). It has only ever had nothing to do
- [x] The worker address and secret are in the Vault (2026-12-26: one call answered 200). That the secret still equals `CRON_SECRET` was not compared
- [ ] `sms_tick()` returns `requested` in production when work is waiting (proved only in tests: `smsWorkerRoute.db`)
- [x] `carehub_20270440` and `carehub_20270441` applied after the code was deployed (2026-12-27); the checks run every five minutes
- [ ] *Check now* pressed in the admin console; an alert e-mail received in an administrator's inbox
- [x] Adapter checked against the provider's published API: request, response, message id, error codes (2026-12-24). Not yet against its sandbox
- [ ] Sandbox campaign accepted; the same key twice gives one message; Sendozi's webhook test accepted, a forged one refused. **Its sandbox never reports delivered or failed**, so those are first proved in the paid live test
- [x] `carehub_20270446` applied and switched on for the pilot business (2026-12-27; a trial purchase, repeat, stranger, non-pilot and over-balance attempt behaved as intended and were rolled back)
- [ ] One small payment from the business wallet seen on both sides with its e-mail received
- [ ] Paystack test payment credited once by return and webhook (**blocked here: no test key**; the code paths pass with a stand-in for Paystack's servers, `smsRecharge.db`)

**Live pilot (up to 3 businesses)**
- [ ] Sender IDs approved per network and route
- [ ] Live key, `SMS_LIVE_SENDING=on`, approval reference recorded
- [ ] Messages received on real MTN, Airtel, Glo and 9mobile phones; a DND number; a long and a Unicode message; parts match the bill
- [ ] Opt-out link opened on a real phone and respected
- [ ] One month reconciled with no wallet mismatch

**General release**
- [ ] Alerts on the worker, unanswered messages, payments and mismatches working in production (running since 2026-12-27; no real alert or e-mail yet)
- [ ] An uptime check outside Supabase
- [ ] Health messages reviewed; retention periods set
- [x] `carehub_20270463` applied 2027-01-01 with sending off; it replaces the pilot list
- [ ] Support staff trained with [operations](BULK_SMS_OPERATIONS.md)
- [x] Sending turned on 2027-01-01 at the owner's request, before the legal review and the server's `SMS_LIVE_SENDING` were confirmed ([open items](BULK_SMS_SIMPLIFICATION.md))
