# SMS provider comparison (Nigeria)

**Checked:** 2026-12-24. **How:** search-engine extracts of each provider's own pages. This environment's network policy blocks the
provider sites, so **no page was opened directly, no provider was contacted, and no sandbox or live request was made.** Every
figure below must be confirmed on the linked page and in writing before money is spent. No provider has been activated.

Labels: **P** published by the provider (seen in an extract). **?** not found or contradictory. Nothing here is *confirmed by the
provider*, *negotiated*, *sandbox tested* or *tested on Nigerian networks*.

## Comparison

| | Sendozi | BulkSMS Nigeria | Mesaj | MTN direct |
|---|---|---|---|---|
| Price per SMS part | ₦7.00, both routes (P) | ₦6.49 before VAT (P) | ₦5.90, charged only when delivery is confirmed (P) | Not published (?) |
| VAT | Not stated (?) | 7.5% added when funding the wallet (P) | Not stated (?) | ? |
| Set-up fee / minimum | None / no monthly minimum (P); minimum top-up ? | ? | No set-up fee (P) | Commercial agreement (?) |
| Coverage | Nigerian mobile numbers (P) | Nigerian networks, international route (P) | Nigerian networks (P) | MTN subscribers; other networks ? |
| Routes | `transactional`, `promotional` (P) | Default "direct refund", corporate/OTP, international (P) | `TRANSACTIONAL`, `PROMOTIONAL` (P) | ? |
| Do Not Disturb | Promotional route filtered for DND (P) | **Contradictory:** the pricing page says DND delivery is included; an older guide needs the corporate route at ₦6.50 to ₦8.00 | ? | ? |
| Sender IDs | Registered per route and per network (P); time and cost ? | Free registration (P, old page) | Per network, signed letter, 24 to 72 hours (P) | ? |
| Delivery reports | Signed webhook and lookup by message id (P) | `callback_url` and lookup (P) | Webhook claimed; payload ? | Query and subscription (P) |
| Webhook security | HMAC-SHA256 over timestamp and body, 5-minute window (P) | None found (?) | None found (?) | ? |
| Safe retry (idempotency) | `Idempotency-Key`, transactional only, 24 hours (P) | None found; `customer_reference` only (?) | None found (?) | ? |
| Sandbox | `sk_test_` keys: nothing sent or charged (P) | None found (?) | None found (?) | Developer portal sandbox (?) |
| Unicode and long messages | 160/153 and 70/67 (P) | Calculator published (P) | "Per 160 characters"; Unicode ? | ? |
| Failed messages | Refund rule not found (?) | Unreachable on the corporate route skipped without charge (P) | Not charged unless delivered (P) | ? |
| Limits | 300 sends a minute per workspace; transactional 600 a minute, 50,000 a day (P) | ? | ? | One recipient a request (P) |
| Bulk request | Up to 1,000,000 promotional recipients (P) | Several numbers in `to` (P) | Bulk endpoint; documentation inconsistent | No |
| Scheduling, support, service level | Scheduling not needed (CareHub's own queue); SLA ? | SLA ? | SLA ? | SLA ? |

## What a message costs CareHub (naira, published prices)

BulkSMS Nigeria includes its 7.5% VAT (₦6.97675). For Sendozi both cases are shown because its VAT treatment is unknown. Mesaj is per
*delivered* message, so its real cost is lower when messages fail; VAT is unknown. MTN has no published price.

| | Sendozi, VAT included | Sendozi, 7.5% VAT added | BulkSMS Nigeria | Mesaj |
|---|---:|---:|---:|---:|
| 1 part (up to 160 GSM-7 characters) | 7.00 | 7.53 | 6.98 | 5.90 |
| 2 parts (161 to 306 characters) | 14.00 | 15.05 | 13.95 | 11.80 |
| Unicode, up to 70 characters | 7.00 | 7.53 | 6.98 | 5.90 (unverified for Unicode) |
| Promotional, 1 part | 7.00 | 7.53 | 6.98 (DND delivery unverified) | 5.90 |
| Transactional, 1 part | 7.00 | 7.53 | 6.98, or up to 8.60 on the corporate route | 5.90 |
| Campaign to 100 | 700 | 753 | 698 | 590 |
| Campaign to 1,000 | 7,000 | 7,525 | 6,977 | 5,900 |
| Campaign to 10,000 | 70,000 | 75,250 | 69,768 | 59,000 |

CareHub adds an opt-out line of about 35 to 45 characters to marketing messages, so many will use two parts.

## Margin scenarios (illustration only: not proposed prices)

Selling price per part **including** 7.5% VAT, Sendozi cost, CareHub not recovering input VAT. Tax treatment needs an accountant.

| Selling price | Net of VAT | Margin if cost is 7.00 | Margin if cost is 7.525 |
|---:|---:|---:|---:|
| ₦9.00 | 8.37 | 1.37 (16%) | 0.85 (10%) |
| ₦10.00 | 9.30 | 2.30 (25%) | 1.78 (19%) |
| ₦12.00 | 11.16 | 4.16 (37%) | 3.64 (33%) |

Refunds for undelivered messages come out of this margin unless the provider also refunds them.

## Recommendation

**Sendozi, for a sandbox test first.** It is not the cheapest. It is the only one for which published material was found on all of: a sandbox,
idempotent retries (transactional route), signed delivery reports and separate marketing and service routes. Those decide whether
customers get duplicates and whether a delivery report can be trusted, which matters more than about ₦1 a part.

**Second choice: Mesaj**, if it supplies webhook security, retry rules and a test environment in writing: it charges only for
delivered messages. BulkSMS Nigeria needs its DND contradiction resolved. MTN direct reaches one network and suits a later stage.

**This is a recommendation, not a selection.** The owner decides.

## Questions to put to the provider in writing

1. API base URL, and current request and response formats for both routes, with a test key.
2. Is VAT included in ₦7.00? Minimum top-up, expiry of credit, volume discounts, invoices.
3. Are failed, undelivered or DND-refused messages charged or refunded, and when?
4. What happens to a promotional request that times out: how can we find out whether it was accepted?
5. Sender ID registration: cost, documents, time and approval per network. May CareHub register names for its businesses?
6. Delivery rates per network, and proof of NCC licensing or the aggregator's licence.
7. Service level, support hours, incident notices, data processing agreement, where data is stored, retention.

## Sources

- Sendozi: sendozi.com/resources/ (sms-delivery-reports-and-webhooks, otp-sms-nigeria, sms-character-limits-unicode,
  sms-consent-compliance-nigeria), sendozi.com/products/transactional-otp-sms,
  sendozi.com/blog/sms-api-in-nigeria-a-developers-complete-integration-guide, sendozi.com/support
- BulkSMS Nigeria: www.bulksmsnigeria.com/ (api, api/code-examples, pricing, resources/sms-pricing-calculator,
  resources/dnd-delivery-guide, resources/sender-id-guide)
- Mesaj: mesaj.cloud/ (pricing.html, docs.html, features.html, channels.html)
- MTN: developers.mtn.com/products/ (mtn-sms-api-v1, sms-ng-prod, mtn-sms-interface, sms-v3-api)
