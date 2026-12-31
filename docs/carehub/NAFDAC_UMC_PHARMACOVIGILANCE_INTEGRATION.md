# NAFDAC and UMC pharmacovigilance integration

Status on 2026-12-29. **CareFindHub sends no report to NAFDAC, VigiFlow or any other authority.** It holds reports, routes them to the
responsible company, and takes the reporter to NAFDAC's own channels. No approval, agreement or access exists with NAFDAC or
the Uppsala Monitoring Centre (UMC), and no enquiry has been sent: templates are in section 16.

The official sites could not be opened from the development environment. What is said about them below comes from search results, marked
"to confirm", and must be read at the source before anyone relies on it.

**Added 2026-12-31**: NAFDAC's form fields, a submission register, the manual submission workflow and a locked worker. See [NAFDAC_EREPORTING.md](NAFDAC_EREPORTING.md).

## 1. Architecture

| Layer | Where |
|---|---|
| Report, products, reactions, routing, timeline | `adr_reports` and its child tables, `adr_product_company_routes`, `adr_report_events` (unchanged) |
| Shared rules: regulatory states and words, ICSR completeness, seriousness, version comparison, flags | `packages/shared-pharmacovigilance` (no data access) |
| Regulatory record | `carehub_20270451`: `adr_regulatory_submissions`, `adr_submission_events` |
| Case versions | `carehub_20270452`: `start_adr_follow_up`, `get_adr_case_history`, the lock on submitted content |
| Review: duplicates, decisions, terminology, case facts | `carehub_20270453` |
| CareHub screens | `apps/carehub/src/modules/adr/pv/`, used by the ADR report, PV Tracker, PV case and Admin › ADR reports |
| CareFind screens | `apps/carefind/src/modules/safety-report/` (`NafdacHandoff`, `TrackReportPage`) |

Three things stay separate and are never derived from each other: the **report status** (draft, submitted…), **company routing** (who
was sent the case) and the **regulatory status** (what is known about NAFDAC).

**Deployment.** The three migrations were applied to production on 2026-12-29, in order and after the app was live, with the owner's approval.
For any other database, deploy the app first, then apply 451, 452, 453 in that order. Without them the app
works as before: the NAFDAC links are shown and the page says the step is not recorded; the review queue says its update is missing; a follow-up
starts the old way. Once 452 is applied the older CareHub client can no longer create follow-ups by itself, so deploy the app first.

## 2. Company routing

Unchanged: see [PHARMACOVIGILANCE_COMPANY_ROUTING.md](PHARMACOVIGILANCE_COMPANY_ROUTING.md). A follow-up belongs to the case already routed: products
copied from the version before get no second route, and the company is alerted with the reference only.

## 3. NAFDAC handoff

1. The reporter completes and submits the report here. The completeness panel lists what is missing.
2. "Report this to NAFDAC" explains why it matters and that CareFindHub sends nothing. A summary can be printed or saved.
3. "Continue to NAFDAC Reporting" warns that they are leaving, then opens
   `https://vigiflow-eforms.who-umc.org/ng/adr` (until 2026-12-31 the older portal, primaryreporting.who-umc.org) in a new tab. No case data is in the address or passed on.
4. The opening is recorded as `handoff_opened`. The reporter may later say they submitted it, with an optional reference: `reporter_confirmed`,
   always shown as not verified.

| Status | Set by | Verified |
|---|---|---|
| `not_started` | no record | – |
| `handoff_opened`, `reporter_confirmed` | the reporting side, through functions | No |
| `follow_up_required` | a platform reviewer, with a reason; or a destination's response | No |
| `submitted`, `accepted`, `rejected` | `record_adr_regulatory_acknowledgement`, service role only, with evidence. After `carehub_20270460` also a platform administrator who records what they saw, and the worker | Yes |

No code calls the service-role function today, and it refuses while both integration flags are off. Users cannot write either table.

**Med Safety App.** Named, with a link to NAFDAC's guidance page. No app-store address is given: none was confirmed.

## 4. Industry e-Reporting

A marketing authorisation holder reports with the account NAFDAC gave it. CareFindHub has no part in that account. The PV case tells the company that
receiving a case here does not report it to NAFDAC on its behalf.

To confirm: UMC's industry guide describes E2B XML upload, an acknowledgement log that is the holder's receipt (kept 35 days), and that a
submitted report is corrected by a follow-up. NAFDAC's 2026 GVP Chapter 5 appears to set a 15-day limit for serious cases. **The deadline rules in `adr_deadline_rules`
were not changed**: the regulatory lead must confirm the text first, then add a new rule version.

## 5. VigiFlow and VigiMobile

**VigiFlow** is the national centre's system. CareFindHub does not log in to it, scrape it, hold credentials for it, or call it. Any transfer needs
NAFDAC to name a supported interface and authorise us.

**VigiMobile / eReporting** is configured by a national centre for its own use. To confirm: UMC states it cannot be combined with other systems. We offer no
form that presents itself as NAFDAC's.

Their flags guard one thing: the database refuses to record any acknowledgement (submitted, accepted, rejected) while both are off.

## 6. VigiAccess

`/api/medicine-safety` answers with a state and nothing else:

| State | Meaning |
|---|---|
| `disabled` | the flag is off (now) |
| `not_configured` | the flag is on, credentials are missing |
| `contract_unavailable` | credentials are present, but the connection is not built |

UMC says an API exists. We have no documentation, price or agreement, so no request is written and no field is guessed. "Medicine safety" links to
the public site and explains that the figures are reports, not incidence, and not proof of cause.

To go live: a signed agreement, the documentation, a provider in `api/_lib/vigiAccess.js` that implements it, a server-side cache
that respects its terms, tests against its sandbox, then both locks (flag and credentials).

## 7. ICSR completeness

One set of rules for both apps, versioned (`ICSR_RULE_VERSION`). It separates the four minimum elements (patient, reporter, reaction,
medicine), missing clinical information, missing product information and contradictions to check. The database gate at submission is unchanged. The screen rule
never makes a field mandatory because a standard lists it.

Seriousness is its own question: apart from severity, expectedness, causality and outcome. "Not sure" and unanswered read as **not established**, never as "no".

## 8. E2B(R3)

**The XML download is a preparation file. It is not valid E2B(R3), has not been validated, and is not approved by NAFDAC.** Downloading it changes no regulatory status.

Corrected in this release: male and female codes were the wrong way round; the reaction's end date was invented from its start; free text sat in MedDRA and route code
elements; "NAFDAC" was written as a receiver identifier nobody agreed; "not sure" was written as not serious; the initials were split into a first and last name; every sender
was declared a pharmaceutical company.

Still missing: the HL7 message structure, schema validation, NAFDAC's national profile, sender and receiver identifiers, MedDRA codes, coded dose,
form and route, per medicine and reaction assessments, structured tests. `e2bReadiness.js` lists each group of elements and reviewers see it on the case. Element numbers were
written from general knowledge and must be checked against ICH's package.

The version, destination, national profile, receiver, sender, code systems, schema and destination rules are separate settings (`E2B_PROFILE`). A validated export
needs the flag, a complete profile and a validator function. None exists, so the flag alone changes nothing.

## 9. MedDRA and WHODrug

Both are licensed. **No term, code or sample is in the repository.** With a licence, a platform administrator loads a release into `adr_terminology_releases` and
`adr_terminology_terms` (service role), and switches the flag on. Reviewers then code a reaction or product; the reporter's words are never replaced, each coding keeps its dictionary version, author and
date, and an earlier coding is kept. Without a licence everything works on the reporter's words.

Coding is limited to platform administrators until the licence says whether companies may see terms.

## 10. Review, duplicates and figures

- **Queues**: new, serious to review, awaiting review, reminders, potentially serious, incomplete, follow-up required, possible duplicates, unmatched
  companies (platform), not externally reported, rejected, verified. A company sees its routed cases only.
- **Duplicates** are suggested with reasons. A person confirms, dismisses or investigates, with a reason. Nothing is merged or deleted.
- **Reminders** show in the queue on their date. No e-mail or push is sent.
- **Figures** are counts of reports, and say so. A company sees "Fewer than 5" for small groups.

## 11. Data protection

To be confirmed by a data-protection adviser. This is a working view, not legal advice.

| Party | Likely role |
|---|---|
| CareFindHub | Controller of the reports made to it; processor for a facility's own records |
| Reporting facility | Controller of its patients' records |
| Marketing authorisation holder | Independent controller of cases routed to it, for its legal PV duties |
| NAFDAC | Independent controller, by law |
| UMC | Acts for national centres; its role towards us depends on an agreement |

- **Lawful basis.** The consent box covers contact for follow-up. It is **not** approval to send data to outside parties. Public health and legal
  obligation must be assessed under the Nigeria Data Protection Act 2023 before any transfer.
- **Agreements** needed first: data sharing with NAFDAC, terms with UMC, terms with companies that receive cases.
- **International transfer.** UMC is in Sweden. A transfer assessment is needed before any identifiable data goes there.
- **Minimisation.** Alerts carry the reference only. Addresses carry report ids or numbers, never patient data. The regulatory tables hold no patient field.
- **Retention.** Submitted reports, versions, submission events and decisions are append only. No retention period is set: the owner must choose one with NAFDAC's rules.
- **Access and correction.** A reporter corrects a submitted report by a follow-up version; the original is kept.
- **Evidence files.** CareHub photos and lab or discharge attachments are in the private bucket `adr-evidence` (`carehub_20270454`). The report keeps the
  file's name (`reports/<report id>/<file>`), and the app opens it with a link made for the signed-in user that expires after an hour. Who may open the
  report may open its files; a company only after the case is submitted. Files can be added only while the report can be edited. Files from before keep their
  old stored address, which the app turns into a signed link. A platform admin cannot open files added in CareFind (`adr-private`): only the reporter
  and a routed company can. Removing a photo from a draft removes it from the report; the stored file stays, readable by those who may open the report.

## 12. Access control

- Row security is on for every new table and no policy grants direct access: reads and writes go through functions that check the caller.
- A routed company reads submitted versions without the reporter's identity, references or reasons.
- Submitted content is fixed for every API role, administrators included. This also closes a way round the submission check that existed: setting the status directly.
- Tested in `apps/carefind/src/test/adr/` (`regulatorySubmissions`, `followUpVersions`, `pvReview`).

## 13. Approvals needed

**From NAFDAC**: which channel we may promote and in what words; whether an interface to its system exists; the E2B(R3) national profile and identifiers; whether companies
may use CareFindHub to prepare industry reports.

**From UMC**: VigiAccess API terms; whether any VigiFlow or VigiMobile interface is open to third parties; WHODrug licence (and MedDRA from the MSSO).

## 14. Testing and future production

Never test with real patients or against a live national system. In order: agreement → documentation → sandbox with invented cases → schema validation → receiver's
certification → one pilot company → production.

A future transmission would run on the server only: a queue, one submission version per attempt, a stable idempotency key, the destination's acknowledgement stored through
`record_adr_regulatory_acknowledgement`, retries for transport errors only, and a rejection answered by a person with a new version. The tables hold the version, references and response already;
the queue and a locked sender for the public form were added on 2026-12-31 ([NAFDAC_EREPORTING.md](NAFDAC_EREPORTING.md)).

## 15. Flags, rollback and incidents

Flags are in `feature_flags` and off unless exactly true.

| Flag | Now | Does |
|---|---|---|
| `nafdac_external_handoff_enabled` | on | shows and records the handoff |
| `meddra_terminology_enabled`, `whodrug_terminology_enabled` | off | need a loaded release as well |
| `vigiaccess_api_enabled` | off | needs credentials and a provider as well |
| `e2b_r3_validated_export_enabled` | off | needs a profile and a validator as well |
| `vigimobile_integration_enabled`, `vigiflow_integration_enabled` | off | no connection is built; while both are off, the database records no acknowledgement |

`nafdac_automated_submission_enabled` comes with `carehub_20270460`, off: nothing can be queued or claimed until it is on.

Server variables: `VIGIACCESS_API_BASE_URL`, `VIGIACCESS_API_KEY` (never `VITE_`).

**Rollback.** Switch `nafdac_external_handoff_enabled` off to hide the handoff; records stay. Each migration's header lists its rollback statements; undo 453, 452, 451 in that order. Do not drop the tables once they hold
records: they are part of the safety history.

**Incident.** If a wrong status or a disclosure is suspected: switch the flag off, keep the tables, read `adr_submission_events` and `adr_report_events` for who and when, tell the data-protection lead, and assess the
duty to notify. Correct by a new event, never by editing one.

## 16. Enquiry templates (not sent)

### To NAFDAC, Pharmacovigilance Directorate

> Subject: Technical enquiry: directing safety reports from CareFindHub to NAFDAC
>
> CareFindHub is a Nigerian health platform where the public, health facilities and companies record suspected adverse reactions. We direct
> reporters to your public e-Reporting form. We send you no data and do not claim that you received a report. We ask:
>
> 1. **Permission.** May we link to your e-Reporting form and the Med Safety App, and in what words? Which app-store links are official?
> 2. **Interface.** Is there a supported way for an authorised third party to submit reports or receive acknowledgements? May we have its documentation?
> 3. **VigiFlow.** Would you accept reports from us through VigiFlow, and by what route?
> 4. **VigiMobile.** Can its form be configured for, or embedded in, a partner platform?
> 5. **E2B(R3).** Is there a Nigerian profile, with identifiers, code lists and business rules?
> 6. **Testing.** Is there a sandbox and a certification process?
> 7. **Companies.** May a marketing authorisation holder prepare Industry e-Reporting files with our platform? Which time limits apply now?
> 8. **Data protection.** What agreement, security measures and lawful basis do you require?

### To the Uppsala Monitoring Centre

> Subject: Technical and commercial enquiry: VigiAccess API, interoperability and WHODrug
>
> CareFindHub is a Nigerian health platform that records suspected adverse reactions. We ask:
>
> 1. **VigiAccess API.** Documentation, permitted uses, required attribution, caching rules, rate limits and price for showing aggregated statistics to professionals.
> 2. **VigiFlow.** Is there an interface for a third party authorised by a national centre? What must the centre approve?
> 3. **VigiMobile / eReporting.** Can it be embedded in or configured for a partner platform?
> 4. **E2B(R3).** Which validation tools and test environments may we use?
> 5. **WHODrug.** Licence options and price for coding products, and whether terms may be shown to companies using our platform.
> 6. **Security and privacy.** Your requirements, data location and standard agreement.

## 17. Sources (to confirm at the source)

- NAFDAC, Pharmacovigilance FAQs: <https://nafdac.gov.ng/about-nafdac/nafdac-organisation/directorates/pharmacovigilance-pv-directorate/pharmacovigilance-faqs/>
- NAFDAC, Med Safety App: <https://nafdac.gov.ng/nafdac-launches-improved-med-safety-app-to-strengthen-reporting-of-substandard-and-falsified-medical-products-and-adverse-drug-reactions-in-nigeria/>
- NAFDAC, GVP Chapter 5 (2026): <https://nafdac.gov.ng/wp-content/uploads/Files/Resources/Guidelines/Pharmacovigilance/2026/NAFDAC-Good-Pharmacovigilance-Practice-GVP-Guideline-Chapter-5-Adverse-Reaction-Reporting.pdf>
- UMC, Industry eReporting quick guide: <https://who-umc.org/media/ufglin4w/quick-guide-to-vigiflow-industry-ereporting-1-0.pdf>
- UMC, Industry eReporting FAQ: <https://support.who-umc.org/vigiflow-ereporting-for-industry/frequently-asked-questions-about-vigiflow-ereporting-for-industry>
- UMC, Vigiverse FAQ: <https://who-umc.org/vigiverse/vigiverse-faq/>
