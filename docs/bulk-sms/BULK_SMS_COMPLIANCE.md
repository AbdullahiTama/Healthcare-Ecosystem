# Bulk SMS compliance notes

**Legal review is required before any live campaign. CareHub is not legally certified, and this is not legal advice.** The rules below
were read in search extracts (2026-12-24); the source documents were not opened from this environment.

| Rule | What the module does | Still to confirm |
|---|---|---|
| **NDPA 2023**, consent and the right to object (s.36) | Permission is recorded per purpose with who, when, how and where it is kept, append-only. An opt-out stops messages at once, including campaigns already queued. | Each business's lawful basis; CareHub's role as processor and its agreements |
| **GAID 2025** (in force 19 Sep 2025): consent for direct marketing and sensitive data | Marketing and health messages need recorded consent. A phone number, a purchase or an import is never treated as consent. | Article numbers and wording against the official text |
| **NCC Do Not Disturb** (2442) | Marketing goes only on the promotional route. A DND refusal is shown as skipped and not charged. | Provider's written DND handling per network |
| Marketing hours | 08:00 to 20:00 business time, set by CareHub | Vendors quote these hours; **no published NCC rule was found** |
| Sender ID registration | Sending needs an approved name for the route. Requests are decided by a CareHub admin after the provider confirms. | Documents each network needs |

## Opting out

- Each marketing message ends with a link, or a phone number the business chooses.
- Replies are **not** received. A message that asks people to reply STOP is refused.
- The link shows a masked number, changes nothing until a button is pressed, and can only stop messages.
- Importing a number again does not undo an opt-out. Allowing it again needs a written reason and fresh permission.
- **2442 is the network's own register.** CareHub cannot look up whether a number is on it.

## Health information

- No segment is built from diagnoses, medicines, prescriptions or tests.
- Refill reminders use a date typed by staff and a fixed text that names no medicine or condition, need health consent and their own switch.
- The composer warns against including medicines, conditions or results. **Free text cannot be fully policed**: a business can still type
  something it should not. Cover this in its terms.
- Message text is hidden from people who may only view, is left out of exports and is never logged.

## Marketing disguised as service messages

Purpose decides both route and segment; "service" allows only people chosen one by one. Text that reads like an offer is refused outside
marketing. The word check cannot catch everything, so review campaigns during the pilot.

## Before launch

Lawyer's review of this page, terms for businesses, a privacy notice covering SMS and the provider, a data protection impact assessment for health
reminders, an agreement with the provider, and retention periods for recipients, consent and opt-outs (**none is set: records are kept**).
