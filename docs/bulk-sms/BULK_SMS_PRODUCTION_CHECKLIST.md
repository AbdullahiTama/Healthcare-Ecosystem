# Bulk SMS production checklist

Status 2026-12-24: **Development only.** Tick an item only with evidence.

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
- [ ] `carehub_20270427_sms_provider_facts` applied (written, **not applied**)
- [ ] Sendozi account with its business check (KYC) approved: no key, even a test key, can be made before that
- [ ] `sms_tick()` returns `requested` when work is waiting
- [x] Adapter checked against the provider's published API: request, response, message id, error codes (2026-12-24). Not yet against its sandbox
- [ ] Sandbox campaign accepted; the same key twice gives one message; Sendozi's webhook test accepted, a forged one refused. **Its sandbox never reports delivered or failed**, so those are first proved in the paid live test
- [ ] Paystack test payment credited once by return and webhook

**Live pilot (up to 3 businesses)**
- [ ] Sender IDs approved per network and route
- [ ] Live key, `SMS_LIVE_SENDING=on`, approval reference recorded
- [ ] Messages received on real MTN, Airtel, Glo and 9mobile phones; a DND number; a long and a Unicode message; parts match the bill
- [ ] Opt-out link opened on a real phone and respected
- [ ] One month reconciled with no wallet mismatch

**General release**
- [ ] Alerts on the worker, unanswered messages and mismatches (today these are shown, not sent to anyone)
- [ ] Support staff trained with [operations](BULK_SMS_OPERATIONS.md); pilot-only switched off
