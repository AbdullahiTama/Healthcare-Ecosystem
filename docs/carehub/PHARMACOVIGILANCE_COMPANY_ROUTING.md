# Pharmacovigilance: company routing

The routing itself was built earlier (`carehub_20261102`, `20261103`, `20261206`, `20270422`; see
[ADR-Routing-Foundation](../architecture/ADR-Routing-Foundation.md) and [ADR-Public-Reporting](../architecture/ADR-Public-Reporting.md)).
This release checked it against the brief and closed two gaps.

## How a report reaches a company

1. The reporter fills **Company Responsible for Marketing the Product**: search the registered manufacturers, importers and
   distributors, enter a name by hand, or say they do not know.
2. A registered choice stores the business id (`responsible_business_id`, and `reporter_selected_business_id` for what the
   reporter picked). No copy of the name is stored: screens show the company's current name, read by id. The database checks
   eligibility again, then routes the case to that company's PV Tracker.
3. A typed name is kept exactly as written and stays unmatched. Nothing creates a business or matches by similarity.
4. **Super Admin › Safety report routing** lists what could not be routed. The reviewer sees the typed name, any suggestions and,
   for each candidate, its name, alias, business type, city and state; then confirms, redirects or holds with a reason. Who,
   when and why are recorded. Repeating a decision changes nothing, so there are no duplicate cases.
5. A company that registers later is found by the same search, and the waiting report can then be routed to it.

## Added in this release

- The field label, in CareHub and CareFind.
- The candidate's business type in the reviewer's search and beside the chosen company. Picking a suggestion looks the
  company up, so its type is shown before anything is confirmed.

Suspect-product fields, submission date and the NAFDAC export are unchanged.

## Follow-ups and NAFDAC (2026-12-29)

- A follow-up is a new version of a case already routed. Products copied into it keep the first report's company and get no second route.
- Routing is not regulatory submission: a case sent to a company has not been reported to NAFDAC. See
  [NAFDAC_UMC_PHARMACOVIGILANCE_INTEGRATION.md](NAFDAC_UMC_PHARMACOVIGILANCE_INTEGRATION.md).

## Security

The PV Tracker reads a masked view limited by RLS to the routed company; exports use the same view. The queue's functions check
`is_platform_admin()` in the database.

## Outstanding

None. All migrations are applied, the last being `carehub_20270449` (company names by report, one alert per routed product;
2026-12-28, version 20261228153604).
