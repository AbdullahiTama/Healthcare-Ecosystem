# NAFDAC e-Reporting: preparing, submitting and following up ADR reports

Status on 2027-01-01. **No report is sent to NAFDAC automatically.** What works: a report holds the known fields of NAFDAC's form,
an administrator sees its answers in the order of the form, submits it by hand, and records the confirmation. The worker that would do this is built and
tested on a made-up form, and locked.

Migrations `carehub_20270459` and `carehub_20270460` were **applied to production on 2027-01-01** with the owner's approval. Automated submission stays switched off. Background, data protection and the other
channels: [NAFDAC_UMC_PHARMACOVIGILANCE_INTEGRATION.md](NAFDAC_UMC_PHARMACOVIGILANCE_INTEGRATION.md).

Form: `https://vigiflow-eforms.who-umc.org/ng/adr`. On 2026-12-31 it was opened to its terms page and no further. The definition it loads for itself was read there: its fields, options, required
fields and conditions are below as they stand in it. The terms were not accepted, no field was filled in and nothing was submitted.

## 1. Audit

| Area | Before | Now |
|---|---|---|
| Reports | One module in CareFind (public) and CareHub (facility), the same tables, fixed after submission, follow-up versions, a unique `ADR-YYYY-NNNNNN` number | Kept. The number is the internal reference, separate from NAFDAC's |
| NAFDAC | A link to another NAFDAC portal, and the reporter's own word that they reported | The link opens this form. Status, attempts, evidence and reference are kept |
| Data | Several of the form's answers had no column | Added (section 2) |
| Queue, worker, register | None | Added |
| Backend | Supabase functions and row security. No server of our own | The worker uses five functions only it may call |

## 2. Fields

**Correct** already; **changed** or **added** with `carehub_20270459`. An asterisk marks what the form requires.

| Form | CareFindHub | |
|---|---|---|
| Initials\*, sex\*, weight, date of birth | `patient_identifier`, `patient_gender`, `patient_weight_kg`, `patient_dob` | correct |
| Age\* and unit (Year, Month, Week, Day, Hour) | `patient_age`, `patient_age_unit` | added. A date of birth, or an age with its unit, is required. Older ages have no unit and are not assumed to be years |
| Pregnant, lactating | `patient_pregnant`, `patient_lactating` | added. The form shows them after Female, as boxes. Not answered stays apart from No here |
| Country where the reaction started | `reaction_country` (ISO code) | added. The form starts with a country already chosen, so an empty one stops an automated submission |
| What happened\* | `case_narrative_summary` | correct |
| Reaction, start\* | `reaction_description`, `onset_date` | correct |
| Reaction end, duration and unit | `end_date`, `duration_value`, `duration_unit` | added. The older wording stays in `duration` |
| Outcome | `outcome` | correct. Each of the six matches one of the form's |
| Serious, and why | the seriousness answers | changed on screen: Yes, No or Not sure, and the reasons only after Yes. No new column: the answer follows from the reasons |
| Other medically important condition, described | `seriousness_other_detail` | added |
| Medicine, producer, batch, dosage, dates, reason | product columns; the same added to the other medicines | changed |
| Probably causing the reaction | which list the medicine is in | correct. Only a suspected medicine is routed to a company |
| Route | `route` | changed: the form's twelve. "Topical" on an older report matches none for certain, and is left to a person |
| Action taken, for each medicine | `action_taken` (the six options) | added |
| Current and previous illnesses | `patient_medical_history`, `comorbidities` | correct |
| Additional comments | `additional_comments` | added, apart from the story |
| Profession\* | `reporter_qualification` | changed: the form's four. Nurse is sent as Other Health Professional; caregiver and lawyer as Consumer or other |
| Given name, family name | `reporter_given_name`, `reporter_family_name` | added. An older name in one piece is never split by a program |
| Facility, e-mail or telephone\*, e-mail receipt | reporter columns, `reporter_email_receipt` | receipt added. The form's script offers it; where it is asked has not been seen |

**The mapping** is `packages/shared-pharmacovigilance/src/nafdac/mapping.js`, versioned, without data access, used by the admin page and the worker alike. An answer
that is missing, invalid, or has no option known to mean the same is listed as an issue. One issue stops an automated submission.

## 3. Database

| Migration | Adds |
|---|---|
| `carehub_20270459_adr_nafdac_form_fields` | the columns above, the age rule, the new names hidden from companies. Also takes back write rights that signed-in users had on `adr_pv_case_view` by default |
| `carehub_20270460_adr_nafdac_submission_queue` | the queue states on `adr_regulatory_submissions`, `adr_submission_attempts`, the worker's and administrator's functions, the switch (off) |

No existing row is changed or deleted. Order: deploy the apps, then 459, then 460, with the owner's approval. Rollback is in each file's header. Until 460 is in, the admin screens do not call its functions: they first ask `get_pv_feature_flags`, which names the new switch once it is (the rule from the
outage of 2026-12-30, CODE_AUDIT A179). A worker started too early waits ten minutes between looks.

## 4. States

| Shown | Stored | Means |
|---|---|---|
| Received | `not_started`, or no record | with CareFindHub only |
| Pending, Processing | `pending`, `processing` | in the queue; a worker has it |
| Submitted Successfully | `submitted` | a confirmation was seen, and is on record |
| Acknowledged | `accepted` | NAFDAC answered |
| Failed | `failed` | not submitted; the tries are used up |
| Requires Attention | `requires_attention` | a person must decide; not submitted |
| Unconfirmed | `unconfirmed` | Submit was pressed and nothing confirmed it. NAFDAC may have it |

The database keeps these rules whatever the worker does: one open attempt per report; the press of Submit is recorded **before** it happens; after it, an attempt ends only as submitted with
evidence, unconfirmed, or refused by the form; an unconfirmed report is queued again only after a person wrote down their check with NAFDAC; a report the reporter
may have sent already needs a written reason.

## 5. For administrators

**Admin › ADR reports › NAFDAC submissions**: a card for each state, search, filters, sorting, pages, the CSV (recorded as an export, opens in Excel) and the checklist. The file and the register hold
medicines, reactions and states, and no patient or reporter detail.

**A report's page** shows its answers in the order of the form, what needs a decision, the timeline and the attempts. To report by hand:

1. Open the report and settle what is marked. Correct a submitted report with a follow-up version, never in place.
2. Open NAFDAC's form and enter the answers.
3. Submit there, then **Record a submission** with the confirmation you saw, NAFDAC's reference if there is one, and the date.
4. When NAFDAC answers, record the acknowledgement.
5. For an unconfirmed one, ask NAFDAC first. Then record it as submitted, or as not received, which allows another try.

**Figures** (PV review) count received against confirmed, by month, medicine, reaction, profession, seriousness and outcome. There are no public ADR figures, and none were added.

## 6. Worker

`services/nafdac-worker` (Node, Playwright). [Its README](../../services/nafdac-worker/README.md) covers settings, deployment, health checks, alerts and recovery.

Claim → read → map → open the form → fill in, reading each answer back → check → record "Submit" → press once → look for the confirmation → record the result.

| What happens | Result |
|---|---|
| Network, time-out, browser or site down, before Submit | tried again after 5, 15, 45… minutes, up to the limit, then Failed |
| An answer without a known place; a changed form; a CAPTCHA, sign-in or refusal; an answer the form rejects | Requires Attention |
| Anything unclear after Submit | Unconfirmed |

**Limits of this approach.** The form is a website, not an interface: it can change without notice, and its terms may forbid programs. If NAFDAC or UMC offers an
official interface, use that and keep the queue.

## 7. Outstanding checks

The list lives in `packages/shared-pharmacovigilance/src/nafdac/checklist.js` and is shown to administrators. **Eight are verified, four are open.** Mark one `verified` only in a reviewed change
that says who saw what, and when.

1. Verified: the country list. The 249 countries by the same codes, some spelled differently, and "European Union"
2. Verified: the routes. Twelve
3. Verified: the outcomes. Recovered/Resolved, Recovering/Resolving, Not Recovered/Not Resolved, Recovered with some lasting effects, Fatal, Unknown
4. Verified: duration units for a reaction. Year to Second
5. Verified: duration units for a medicine. Year to Minute
6. Verified: the required fields. Those with an asterisk in section 2
7. Verified: the conditions. Pregnant and Lactating after Female; the reasons after Serious; a description after Other medically important condition
8. Verified: no file can be attached
9. **Open**: what the form shows after a successful submission. Its texts include "Report successfully sent" and "Case number". "Report added to queue" means the report is still in the browser
10. **Open**: the format of the case number
11. **Open**: how and when NAFDAC acknowledges a report
12. **Open**: NAFDAC's written permission for automated submission, who may accept the form's terms for each report, and a review of the terms of use and the transfer of personal data

Also needed from the owner: a data-protection assessment (the form is run by UMC, in Sweden; the reporter's consent to be contacted is not consent to a transfer), a host for the worker, and
named people who answer "Requires Attention" and "Unconfirmed".

**Going live**: 12 in writing first. 9 to 11 with the first genuine report, entered by hand by authorised staff. Then the worker's part that depends on the page: it lies behind the terms, is a form in
steps, and has not been seen, so `formDefinition.js` is empty and `form.js` does not yet accept terms or move between steps. Then a review, and one genuine report through the worker with somebody watching. Never a made-up report on the live form.

## 8. Privacy and access

- The register, the queue and the results are for platform administrators, checked in the database. Reporters, facilities and companies see the state only.
- The worker's key lives on its host. No browser bundle has it.
- Logs, attempts and alerts hold field names and categories, never answers. A test submits a marked report and searches for the marks.
- The confirmation is kept as the words that matched, not the page. Submitted reports stay fixed.

## 9. Tests

| What | Where |
|---|---|
| Mapping, options, checklist | `packages/shared-pharmacovigilance/test` |
| Migrations, rights, claims, retries, duplicates (PGlite) | `apps/carefind/src/test/adr/nafdac*.db.test.js` |
| CareFind form | `apps/carefind/src/modules/safety-report` |
| CareHub form, register, report page | `apps/carehub/src/modules/adr`, `pv/submissions.test.jsx` |
| Worker, in a real browser on a made-up form | `services/nafdac-worker/test` |

By hand after the migrations: a baby's report in months; a reaction marked not serious; three medicines, one of them suspected; an old draft without an age unit; record a submission and its
acknowledgement; a facility and a company account must not see the register.

Not tested: filling in NAFDAC's live form, and any real submission.
