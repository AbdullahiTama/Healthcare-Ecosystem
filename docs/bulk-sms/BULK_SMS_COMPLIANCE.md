# Bulk SMS compliance notes

**Legal review is required before any live campaign. CareHub is not legally certified, and this is not legal advice.** The GAID 2025
text and the NCC's Do Not Disturb page were opened on 2026-12-24. The NDPA 2023 itself was read only in search extracts.

| Rule | What the module does | Still to confirm |
|---|---|---|
| **NDPA 2023**, consent and the right to object (s.36) | Permission is recorded per purpose with who, when, how and where it is kept, append-only. An opt-out stops messages at once, including campaigns already queued. | Each business's lawful basis; CareHub's role as processor and its agreements |
| **GAID 2025, Article 18(1)**: consent is required "for any direct marketing activity" and "for the processing of sensitive personal data" | Marketing and health messages need recorded consent. A phone number, a purchase or an import is never treated as consent. | How the businesses' existing records count as consent |
| **GAID 2025, Article 17(6), (7), (9)**: keep a record of consent; withdrawing must be as easy as giving it; refusing must not harm the person; a clear choice to accept or decline | Append-only consent record that keeps the exact wording version in use when it was recorded (since `carehub_20270440`, applied 2026-12-27); opt-out by link in one step; services do not depend on consent | The wording each business uses to ask |
| GAID 2025, Article 18(1)(d): consent for processing a child's data | **Nothing: CareHub does not check age** | Whether children's numbers are held, and whose consent is needed |
| **NCC Do Not Disturb**: people text STOP to 2442 to block marketing, or choose categories (4 is Health) | Marketing goes only on the promotional route. A number the provider skips is not charged. **The first message that meets a block is charged by Sendozi, and so by CareHub.** | How a health business's messages are categorised |
| Marketing hours | 08:30 to 19:30 Lagos time, matching Sendozi | **No published NCC rule on hours was found** |
| Sender ID registration | Sending needs an approved name for the route. Requests are decided by a CareHub admin after the provider confirms. | Documents each network needs |

## Opting out

- Each marketing message ends with a link, or a phone number the business chooses.
- Replies are **not** received. A message that asks people to reply STOP is refused.
- The link shows a masked number, changes nothing until a button is pressed, and can only stop messages.
- Importing a number again does not undo an opt-out. Allowing it again needs a written reason and fresh permission.
- **2442 is the network's own register.** CareHub cannot look up whether a number is on it.

## What a permission record proves

It shows who recorded it, when, how it was given, where the evidence is kept, and the words the business had saved **when it was recorded**. It
does not prove those were the words the customer saw: a form signed earlier may differ, so the screen says so and the original must be kept.
Records made before the wording update hold a version number only and are shown as "not kept". Whether this is enough evidence is a question
for the lawyer.

## Health information

- No segment is built from diagnoses, medicines, prescriptions or tests.
- Refill reminders use a date typed by staff and a fixed text that names no medicine or condition, need health consent and their own switch.
- The composer warns against including medicines, conditions or results. **Free text cannot be fully policed**: a business can still type
  something it should not. Cover this in its terms.
- Message text is hidden from people who may only view, is left out of exports and is never logged.

## Marketing disguised as service messages

Purpose decides both route and segment; "service" allows only people chosen one by one. Text that reads like an offer is refused outside
marketing. The word check cannot catch everything, so a few kinds of campaign are held for a person (see [BULK_SMS_SIMPLIFICATION](BULK_SMS_SIMPLIFICATION.md)).

## Before launch

Lawyer's review of this page, terms for businesses, a privacy notice covering SMS and the provider, a data protection impact assessment for health
reminders, an agreement with the provider, and retention periods for recipients, consent and opt-outs (**none is set: records are kept**).
