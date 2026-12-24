# SMS provider comparison (Nigeria)

**Checked:** 2026-12-24, by opening each provider's public pages (listed at the end). No account was made, no provider was contacted, and
**no sandbox or live request was made.** Confirm prices in writing before money is spent. No provider has been activated.

Labels: **P** published on a page that was opened. **?** not found. Nothing here is *confirmed by the provider*, *negotiated*,
*sandbox tested* or *tested on Nigerian networks*.

This replaces an earlier version written from search extracts. What changed: Mesaj no longer publishes a price (₦5.90 is gone); BulkSMS
Nigeria has a sandbox; Sendozi's safe retry covers marketing too; Sendozi's charging rules and hours are now known.

## Comparison

| | Sendozi | BulkSMS Nigeria | Mesaj | MTN direct |
|---|---|---|---|---|
| Price per SMS part | ₦7.00, both routes (P) | ₦6.49 before VAT, all networks (P) | **Not published**: contact sales | Not published |
| VAT | "Shown at top-up and on invoices where it applies" (P); amount ? | 7.5% added when funding the wallet (P) | ? | ? |
| Set-up fee / minimum | None, no monthly minimum (P); minimum top-up ? | None (P); manual bank transfer from ₦5,000 (P) | ? | ? |
| Credit | Does not expire; refundable when the account is closed (P) | Does not expire; refunds "generally not provided" (P) | ? | ? |
| Routes | `transactional`, `promotional` (P) | `direct-refund`, corporate/OTP for transactional only, international (P) | `category` on each message (P) | Login needed |
| Do Not Disturb | Networks block marketing. A number that returned a block is skipped, not charged, for 90 days (P) | **Contradictory:** the price page says DND delivery is included; the guide needs the dearer corporate route (P) | ? | ? |
| Sender IDs | Per network and per route; no promised time; usually CAC papers (P) | Needed for the corporate route, with business registration (P) | Offered (P); details ? | ? |
| Delivery reports | Webhook and lookup (P) | `callback_url` and lookup (P) | Webhook and lookup (P) | ? |
| Webhook security | HMAC-SHA256 with a timestamp (P) | **Not signed**; they suggest a secret in the address (P) | Signed (P); format not read | ? |
| Safe retry (idempotency) | `Idempotency-Key`, both routes, 24 hours (P) | None found | `Idempotency-Key` (P) | ? |
| Sandbox | `sk_test_` keys; nothing sent or charged. **Business check (KYC) must be approved before any key** (P) | `/api/sandbox/v2`, same token as live (P) | On request (P) | ? |
| Parts | 160/153 and 70/67; at most 7 parts, 1,000 characters (P) | 160 and 70 (P) | ? | ? |
| Failed messages | Refused before the network: free. Accepted then undelivered: **charged** (P) | DND block on the standard route: not charged (P); others ? | ? | ? |
| Limits | 300 requests a minute; 1,000,000 recipients a request; transactional 600 a minute, 50,000 a day (P) | Sandbox 120 requests a minute (P); live ? | ? | ? |
| Marketing hours | 08:30 to 19:30 WAT (P) | ? | ? | ? |
| Service level | None on standard plans (P). Support Mon to Fri 9 to 6 (P) | ? | ? | ? |

## What a message costs CareHub (naira, published prices)

BulkSMS Nigeria includes its 7.5% VAT (₦6.97675). Sendozi's price page does not say that ₦7.00 includes VAT, so **plan on the higher
figure**. Mesaj and MTN publish no price.

| | Sendozi, no VAT added | Sendozi, 7.5% VAT added | BulkSMS Nigeria |
|---|---:|---:|---:|
| 1 part (up to 160 GSM-7 characters) | 7.00 | 7.53 | 6.98 |
| 2 parts (161 to 306 characters) | 14.00 | 15.05 | 13.95 |
| Unicode, up to 70 characters | 7.00 | 7.53 | 6.98 |
| Promotional, 1 part | 7.00 | 7.53 | 6.98 |
| Transactional, 1 part | 7.00 | 7.53 | Corporate route: dearer, price not published |
| Campaign to 100 | 700 | 753 | 698 |
| Campaign to 1,000 | 7,000 | 7,525 | 6,977 |
| Campaign to 10,000 | 70,000 | 75,250 | 69,768 |

CareHub adds an opt-out line of about 35 to 45 characters to marketing messages, so many will use two parts.

## Margin scenarios (illustration only: not proposed prices)

Selling price per part **including** 7.5% VAT, Sendozi cost, CareHub not recovering input VAT. Tax treatment needs an accountant.

| Selling price | Net of VAT | Margin if cost is 7.00 | Margin if cost is 7.525 |
|---:|---:|---:|---:|
| ₦9.00 | 8.37 | 1.37 (16%) | 0.85 (10%) |
| ₦10.00 | 9.30 | 2.30 (25%) | 1.78 (19%) |
| ₦12.00 | 11.16 | 4.16 (37%) | 3.64 (33%) |

Sendozi charges for undelivered messages, so refunding those to businesses would come straight out of this margin. CareHub refunds only
what Sendozi says it did not charge.

## Recommendation

**Sendozi, for a sandbox test first.** The pages now opened support this more firmly than the extracts did. It is the only one that
publishes a price together with safe retries on both routes, signed reports, a sandbox and exact charging rules. Those decide whether
customers get duplicates and whether a report can be trusted. BulkSMS Nigeria is about ₦0.02 to ₦0.55 a part cheaper but does not sign its
reports and documents no safe retry.

**Second choice: Mesaj**, which now documents signed reports, safe retries and a sandbox, if its quote is good. MTN direct publishes too little.

**Weak points of Sendozi:** no service level, no weekend support, no certifications, and no licence statement found on the pages opened.

**This is a recommendation, not a selection.** The owner decides.

## Questions to put to Sendozi in writing

1. Is 7.5% VAT added to ₦7.00? What is the minimum top-up?
2. May CareHub register sender IDs for the businesses that use it, and what papers does each network need? (Nothing published on this.)
3. Which NCC licence or licensed aggregator carries the messages?
4. Does the balance return for a message with `DELIVERY_UNCONFIRMED`, `expired` or `RECIPIENT_DND`? The documents say only the first is not charged.
5. A data processing agreement: where data is stored, for how long. Incident notices, and support at weekends.
6. Delivery rates per network.

## Sources (all opened 2026-12-24)

- Sendozi: sendozi.com/docs/ (quickstart, authentication, sandbox, sms-api, transactional-sms, messages-and-batches, webhooks, idempotency,
  errors, rate-limits, account-and-sender-ids), and its pricing, FAQ, terms, security, DND, sender ID and price guide pages
- BulkSMS Nigeria: www.bulksmsnigeria.com (pricing, API, DND guide). Mesaj: mesaj.cloud (/pricing leads to a sales form; /developers; /products)
- MTN: developers.mtn.com/products/sms-v3-api (specification needs a login)
