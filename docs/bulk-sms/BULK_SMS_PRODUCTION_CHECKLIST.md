# Bulk SMS production checklist

Status 2026-12-24: **Development only.** Tick an item only with evidence.

**Owner decisions**
- [ ] Provider chosen from the [comparison](SMS_PROVIDER_COMPARISON.md); its questions answered in writing
- [ ] Selling prices and recharge packages approved
- [ ] Paid live test approved, with a spending limit
- [ ] Refund rule for undelivered messages approved

**Legal**
- [ ] [Compliance notes](BULK_SMS_COMPLIANCE.md) reviewed by a Nigerian lawyer; official texts opened
- [ ] Business terms, privacy notice, provider agreement, retention periods

**Sandbox**
- [x] Four migrations applied (2026-12-24)
- [ ] `sms_tick()` returns `requested` when work is waiting
- [ ] Adapter checked against the provider's current API: request, response, message id, error codes. **It was written from extracts**
- [ ] Sandbox campaign: accepted, delivered, failed and timeout cases; signed webhook accepted, forged one refused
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
