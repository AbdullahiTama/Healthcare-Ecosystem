# ADR: facility reports reach the selected manufacturer / importer

Last updated: 2026-12-28. Migration: `supabase/migrations/carehub_20270130_adr_facility_company_routing.sql`.
Related: [ADR-Routing-Foundation.md](ADR-Routing-Foundation.md), [ADR-PV-Tracker.md](ADR-PV-Tracker.md),
[audits/carefind-carehub-pv-routing-audit.md](../audits/carefind-carehub-pv-routing-audit.md).

## Problem (reported 2026-11-19)

Healthcare facilities could not select the manufacturer or importer responsible for the medicine when submitting an
adverse drug reaction report, so their reports never reached the company.

## Root cause (verified against the code and the live database, 2026-11-19)

The CareHub ADR form already had a company picker for each suspect product (`CompanySelector`), and the database
accepted a facility's selection (`create_adr_product_route`: a rolled-back probe as a facility owner created a pending
route). Two things still stopped facilities:

1. **Nothing after the selection handled facility reports.** Every later step was limited to `report_source = 'public'`:
   automatic routing at submission (`trg_adr_auto_route`, `adr_auto_route_report`), the reviewer queue
   (`list_adr_route_review_queue`) and the reviewer alert (`adr_notify_reviewers_on_submit`). A facility's selection
   stayed `pending` for ever and no company or reviewer ever saw it. Live: 12 of 14 public routes routed; 0 routes on
   50 facility reports.
2. **The picker looked empty.** After choosing "Select the company", nothing was listed until a name was typed and
   **Search** pressed (Enter did nothing). With only a handful of registered Manufacturer / Importer companies, a
   partial or different spelling found nothing, so it looked as though there was nobody to choose.

There was also a latent hazard: on a facility draft, choosing a different company **added** a second selection rather
than replacing the first (the replace rule was public-only). Once routing works, that would send the case to both.

## Change

Database (`carehub_20270130`, four function bodies plus one trigger condition; each body is otherwise byte-identical
to the live one, proven by hashing the live body with only the intended replacement applied):

- Facility reports (`business_facility`, `health_facility`) follow the same routing as public reports, at the same
  moment (draft to submitted, validation gate passed). A registered, still-eligible company the facility selected
  receives the case in its PV Tracker at once and is alerted. Typed names, "I don't know", a company that is no longer
  eligible, or a held route go to the platform reviewer queue, and reviewers are alerted. Reports whose source is
  `unknown` are still never routed automatically.
- On any draft, a new selection for a product **replaces** its pending one (audited: `routing_created` with
  `replaced_selection_kind`). Verified, routed, held or reviewed routes are never replaced; submitted reports are unchanged.

App (`CompanySelector.jsx`, `AdrReportPage.jsx`):

- Choosing "Select the company" lists the registered Manufacturer / Importer companies at once, starting from the
  **Manufacturer** typed on the product, and the list follows typing (250 ms pause) or Enter. Only the newest search
  result is shown. States: loading, none registered, no match, search unavailable (with the typed-name fallback).
- The picker says where the report goes and that the reporter's name and contact details are hidden from the company.
- Product chips read "will be sent when you submit", "awaiting review" (submitted, pending) or "sent to the company".
  Editing a product shows its current company by name.

## Security

- **Extends the owner's 2026-10-22 auto-routing decision** (`carehub_20261206`, public reporters) to facilities: a
  registered company picked by the facility receives the case at submission without a human check. The company sees
  what it sees for public cases (`adr_pv_case_view`): reporter name, facility name, phone, e-mail and licence masked;
  patient clinical data visible. Nothing verifies that the product belongs to the selected company; a wrong selection
  is a disclosure to that company.
- Mitigations: only active Manufacturer / Importer or Wholesale businesses are selectable; eligibility is re-checked
  at routing; a draft's selection can be changed (a replacement, so no stale second company); every routing is audited
  (`routing_routed`, `auto: true`). Facility reporters are signed-in registered businesses.
- No grants change. API roles still cannot write routing state (guard trigger from 20261113 / 20261114).

## Status

Applied 2026-11-19 with the owner's approval (version `20261119085426`; the owner chose auto-routing for facilities
over reviewer approval), live bodies verified against this repository, and probed live as a real pharmacy owner in a
rolled-back block: company list shown, a changed choice replaced the first, the submitted report was routed to the
final choice only, that company was alerted and saw the case with the reporter's details masked. Production unchanged
afterwards. The app was deployed after the migration.

## Deployment order

Apply the migration, probe it, then deploy the app: the picker's new wording promises delivery at submission, which is
only true once the migration is live. The app works with either database (a selection is saved either way).

## Tests

- `apps/carefind/src/test/adr/facilityCompanyRouting.db.test.js` (15, PGlite replaying the real ADR migrations): the
  defect reproduced on the old schema; routed at submission and masked for the company; health-facility source;
  replacement on change and "I don't know"; reviewer queue, suggestions and alert for typed / unknown; reviewer
  redirect; ineligible company left for review; refusals (non-company business, outsider); write guard; submitted
  selection never replaced; unknown source not routed; public flow unchanged; grants. 7 fail without the migration.
- `apps/carehub/src/modules/adr/CompanySelector.behaviour.test.jsx` (9; 8 fail on the old picker) and the updated
  `CompanySelector.test.jsx`.

## Manual check

CareHub ▸ Reports ▸ ADR ▸ new report ▸ Suspect products ▸ Add product ▸ type a manufacturer ▸ "Select the company":
the registered companies are listed, the closest first ▸ pick one ▸ Save product: the chip reads "(will be sent when
you submit)" ▸ change it to another company and save: one chip, the new company ▸ complete and submit: the chip reads
"(sent to the company)" ▸ sign in as that company: the case is in PV Tracker with the reporter's details hidden.

## Delivery status and companies entered by hand (`carehub_20270422`, applied 2026-12-26)

Owner brief 2026-12-19, "Pharmacovigilance ADR company selection and routing". Plan decision 11. Applied 2026-12-26
with the owner's approval (version 20261226200326). Of the 14 routes then on record, 12 read *delivered* (each has a
sent alert in the log) and 2 *not applicable* (company unknown); no routed case was without an alert.

* **Delivered means an alert was written.** `get_adr_route_delivery(report)` returns each route's delivery state from
  `adr_notification_log`. It is answered to people who may open the report and to reviewers, as counts and a time:
  no recipients and no error text.

  | State | Meaning |
  |---|---|
  | `delivered` | At least one alert to the company was written. |
  | `alert_failed` | Every attempt failed. Not delivered. |
  | `unconfirmed` | Routed with no attempt recorded. |
  | `awaiting_verification` | A company entered by hand. |
  | `awaiting_submission` / `awaiting_review` | Not routed yet. |
  | `not_applicable` | "I don't know". |

  The form's chips read "(delivered to the company)" only for `delivered`. Without the migration, a routed chip
  reads "(in the company's tracker)": the route proves that, not delivery.
* **Company not listed? Enter company manually.** This replaces "I can't find the company" in CareHub and on the
  public CareFind form.
  * The typed name is kept exactly as typed, and the report says "awaiting recipient verification".
  * An optional **contact e-mail** (`adr_route_candidate_contacts`, written by `set_adr_route_candidate_contact`) is
    read by platform reviewers only, to confirm the company. Nothing is ever sent to it.
  * The case history records that a contact was given, never the address. The same address again records nothing.
  * The contact is dropped when the selection changes.
  * An empty field never erases a contact: the contact is not read back, so a resumed draft shows the field empty.
* **Reviewers.**
  * The routing queue lists **routed cases not confirmed as delivered** (`list_adr_route_delivery_issues`), with the
    company, the failed attempts and the last error, and a Retry button.
  * A retry alerts each person at most once and is recorded in the case history (`routing_notification_retried`).
    Its toast says what happened: delivered, failed again, or nothing new to send.
  * After a reviewer routes a case, "the company has been notified" appears only when someone was alerted.
  * A typed company's card shows the contact, if one was given.
* **Not a regulatory submission.** The picker says notifying the company is not a submission to NAFDAC or any
  regulator.
* **Tests.**
  * `apps/carefind/src/test/adr/routeDelivery.db.test.js` (9, PGlite on the real ADR migrations): B1–B8, including a
    failed alert never shown as delivered, retry without duplicates, contact privacy and validation, access and
    grants.
  * CareHub: `CompanySelector*.test.jsx`, `RouteReviewQueue.delivery.test.jsx`, `companySelection.test.js` and the
    repository suite.
  * CareFind: `SafetyReport.test.jsx` and `repository.test.js`.

## When the company registers later (`carehub_20270447`, applied 2026-12-28)

Owner brief 2026-12-28, "Pharmacovigilance, Company Identification and Report Routing". The field "Company Responsible
for Marketing the Product", the registry search, manual entry, routing at submission and the reviewer's match already
existed. Three gaps were closed:

* **An untouched answer is saved (app).** "I don't know" was preselected on the product form but saved only if the
  reporter touched the field, so such a report had no route and never reached a reviewer. The answer on screen is now
  saved, and an unfinished one (no company picked, empty name) keeps the form open. Suspect-product fields unchanged.
* **Reviewers are told when the company registers (database).** When a business becomes an active Manufacturer /
  Importer or Wholesale business, `trg_adr_company_registered` alerts platform reviewers if submitted reports are
  waiting that name it. A sign-up still awaiting approval triggers nothing.
* **Names are compared by their distinctive part (database).** "Emzor Pharmaceutical Industries Ltd" now suggests
  "Emzor Pharma". The queue shows "Pending identification" and any possible match before Review is opened.

**Nothing is routed by name.** A reviewer confirms every match (reason required, audited), because a wrong match shows
patient data to the wrong company. The report, its submission date and the typed name (`reporter_candidate_name`) are
never changed, and only the assigned company can read the case.

**Known limits.** The alert reads names, so a company registering under an unrelated name raises none (an approved alias
helps). Renaming an approved business, or approving an alias, raises no alert, but the queue suggestion updates. Reports
submitted before 2026-12-28 with no saved answer have no route; there were none in production on that date.

**Tests.** `apps/carefind/src/test/adr/companyRegistrationMatch.db.test.js` (12, PGlite on the real ADR migrations);
CareHub `AdrReportPage.company.test.jsx`, `RouteReviewQueue.test.jsx`, `routeReview.test.js`.

**Deployment.** Database and app are independent; either order works. `carehub_20270447` was
applied 2026-12-28 (version 20261228140005; bodies, grants and trigger verified read-only; the alert itself was not fired
live). `carehub_20270448` (two-letter names such as "JJ") was applied the same day (version 20261228143640).

**Manual check.** Submit a report with a typed company ▸ Admin ▸ PV Routing shows it as pending identification ▸ register
and approve that company ▸ the reviewer gets an alert that opens the report ▸ Review ▸ Match and route to a registered company ▸
the case is in that company's PV Tracker with its original submission date.

## Company names and alerts per product (`carehub_20270449`, applied 2026-12-28)

Verification pass, 2026-12-28. Routing, matching, access and masking were confirmed as built. These gaps were closed:

* **A failed company save no longer risks a second product (app).** The product row and its company are saved in two
  steps. If the company fails, the form stays open on the saved product with the choice kept, says "The product is saved,
  but its company is not", and the retry updates that product. A second click while saving does nothing. A draft product
  with no saved answer says so in the list.
* **A saved company that could not be read is never overwritten (app).** If the selections failed to load, saving an
  untouched product replaced its company with the preselected "I don't know". Now only a changed answer is saved then.
* **Names are read by report (database and app).** The form looked saved ids up in the first 50 companies.
  `get_adr_route_company_names(report)` returns the names for that report's routes only, to people who may open the
  report and to reviewers. Until it is applied, the app uses the old list.
* **Each routed product is alerted (database).** Alerts were once per person per report, so a second product of the same
  report and company was never alerted and stayed "delivery not confirmed", which Retry could not clear. Alerts are now
  once per person per route, judged by the alert log. Text and recipients are unchanged.
* **Choosing a company (app).** The business type is shown to the reporter and on the reviewer's suggestions; a cut-short
  list says so; the reviewer's action reads "Match and route to a registered company".

**History is by identifier.** A route keeps the business id, the reporter's own pick and any typed name. No name snapshot is
stored, so a renamed company shows its current name. The id cannot be lost: the foreign key blocks deleting the business.

**Deployment.** Applied 2026-12-28 with the owner's approval (version 20261228153604); bodies and grants verified read-only, no alert
sent and no row changed. The functions were not exercised live.

**Tests.** `apps/carefind/src/test/adr/companyNamesAndRouteAlerts.db.test.js` (PGlite on the real ADR migrations; includes
that a reviewer's match changes no column of the report, its products or reactions); CareHub `AdrReportPage.company.test.jsx`,
`CompanySelector.behaviour.test.jsx`, `RouteReviewQueue.delivery.test.jsx`, `repositories/index.test.js`.

**Manual check.** Draft ▸ Add product ▸ choose a company ▸ go offline after the product is saved, or block
`create_adr_product_route` ▸ Save product: the form stays open ▸ allow it again ▸ Save product: one product, one company chip.

## Not done here

- A reviewer "re-route" for a case already routed to the wrong company (`review_adr_product_route` acts on pending
  routes only); recorded in the 20261206 header as a follow-up.
- Registration of Manufacturer / Importer companies (owner decision D2 in ADR-Routing-Foundation.md): the picker can
  only list companies registered on CareHub (6 Manufacturer / Importer and 1 Wholesale on 2026-11-19).
