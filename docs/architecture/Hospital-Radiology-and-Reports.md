# Hospital Model: Radiology and Clinical Report Generation

**Status:** applied to production 2026-11-30 (versions 20261130233132 … 20261130234623, parts 1–9), verified by function hashes and a rolled-back live probe of template four-eyes approval, the second-person verification, issue on release, the V1/V2 immutability sequence (report A unchanged after V2, B on V2, the reprint of A identical to V1), direct-update refusal and cross-business access; see the migration header for the evidence. Migration `carehub_20270217_hospital_radiology_reports`.
Release order:
1. apply the migration;
2. run a rolled-back live probe as the real hospital roles;
3. deploy the app (push to `main`).

The radiology lifecycle uses a new column and keeps the old order status in step with it, so the deployed app keeps
listing scans while the migration is live and the new app is not. Reports submitted from the old screen move to
*Verification*; its "Release" button verifies and releases.

**Builds on:**
- [Hospital-Orders-and-Results.md](Hospital-Orders-and-Results.md): the imaging catalogue, orders, reports,
  acknowledgement.
- [Hospital-Laboratory.md](Hospital-Laboratory.md): lab release.
- [Hospital-Phase-1-Foundation.md](Hospital-Phase-1-Foundation.md): configuration versions and audit.

**Owner decisions (2026-11-30):**
- **PDF:** made in the browser from the stored document. The database renders each issued report once and keeps
  that HTML as the record. No PDF file is stored.
- **Template approval:** must come from a different person than any author of the template (four-eyes).
- **Radiology verification:** configurable. By default the verifier is a different imaging member from the reporter.
- **Issuing:** automatic on release, when an active template exists. Released results without one can be issued
  later from the report screen.

## 1. Radiology requests

An imaging request is one examination. The row is `imaging_requests`, extended with these fields:

| Field | Column |
|---|---|
| Patient, encounter | `patient_id` (the encounter), the encounter's `client_id` |
| Requesting clinician | `requested_by` (name), `requested_by_id`, `requested_by_staff_id`, `requesting_department` |
| Modality, body region, indication | `modality`, `body_part`, `clinical_info` (shown as *Indication*) |
| Priority | `priority`: `routine` or `urgent` (*stat* is saved as urgent, as for lab orders) |
| Scheduling | `scheduled_for`, `scheduled_location`, `schedule_note`, `scheduled_by_name` |
| Preparation | the catalogue version's `preparation` (frozen with the order), plus the scheduling note |
| Status | `exam_status` (§2) |
| Integration | `accession_no` (unique per hospital), `study_instance_uid`, `viewer_url` (§10) |

## 2. Examination workflow

`exam_status` takes these values:
- `requested`, then `scheduled`, `performed`, `draft`, `verification`, `released`;
- `cancelled`, from any state before `released`.

The earlier `status` column is kept and derived by a trigger, never written directly:

| `exam_status` | `status` |
|---|---|
| requested, scheduled, performed, draft | `pending` |
| verification | `reported` |
| released | `completed` |
| cancelled | `cancelled` |

Visit routing, visit closing and the doctor's views read `status` exactly as before.

**Configuration** lives in `workflow / imaging_lifecycle` (shape checked at approval). If a hospital sets nothing:

| Setting | Default | Effect |
|---|---|---|
| `require_scheduling` | false | when on, an exam must be scheduled before it is performed |
| `verifier_must_differ` | **true** | when on, the verifier must not be the reporter |
| `verifier_roles` | [] (any imaging member) | names the roles that may verify |

The earlier `workflow / results_release` setting is no longer read; `imaging_lifecycle` replaces it.

| Step | Function | Who |
|---|---|---|
| Schedule or reschedule | `schedule_imaging(request, for, location, note)` | imaging |
| Performed | `perform_imaging(request, performed_at)` | imaging; refused before scheduling when it is required |
| Draft (save, change) | `save_imaging_draft(request, technique, findings, impression, reason)` | imaging; only once performed |
| Submit for verification | `submit_imaging_report(request)` | imaging. Writes an immutable report entry |
| Return to draft | `return_imaging_report(request, reason)` | a verifier |
| Verify, which releases | `verify_imaging_report(request, note)` | a verifier (the rules above). Issues the report document |
| Cannot be done | `cancel_imaging(request, reason)` | doctor or imaging, before release |

Every status change, plus notes on scheduling, returns and verification, is written to `imaging_exam_events`
(append-only, by trigger and by the functions).

**Compatibility with the earlier functions:**
- `report_imaging` (the deployed screen) saves the draft and submits it in one call.
- `release_imaging` is `verify_imaging_report` with no note.
- `complete_imaging_request`, the one-step report and release, is withdrawn from signed-in users. It bypassed
  verification, and no current screen calls it.

**Amendment after release:**
1. Imaging saves a new draft with a reason. The doctor keeps seeing the released report until the new one is
   released.
2. The draft is submitted and verified again.
3. The release raises `result_version`, and a new report document is issued. The earlier document stays unchanged.

## 3. The radiology report

Report entries are the existing `imaging_reports` rows: one per submission, never changed. Each holds the technique,
findings, impression and amendment reason, and who submitted it, in what role and when. The request records the
rest:

| Report part | Where |
|---|---|
| Examination details | name, modality, body region, indication, accession, `performed_at`, `performed_by_name` |
| Reporting professional | the entry's `entered_by_name` and `entered_role`; on the request, `reported_by_*` and `reported_at` |
| Verifier | `verified_by_id`, `verified_by_name`, `verified_at`, `verified_entry_no` |
| Release | `released_at`, `released_by_name`, `released_entry_no`, `result_version` |

Drafts live in `imaging_report_drafts`: one editable row per exam, readable only by imaging. Submitting copies the
draft into a new entry and removes the draft.

## 4. Clinical report templates

A template is a configuration version: `hospital_config_versions` with `config_type = 'report_layout'`.

**Scope:**

| Scope | How |
|---|---|
| Hospital or branch | `business_id` (each branch is its own business) |
| Report type | key `report.<type>`. Types: `laboratory`, `radiology` |
| Department | key `report.<type>.unit.<unit id>` |
| Version | the version row; only one is active per key |

**Resolution at issue time** (first active match wins):
1. the encounter's unit, then each parent unit up to the department;
2. the business's general template;
3. the parent hospital's general template, for a branch.

The template version used is stored on the issued report.

**Definition** (checked at submission and again at approval by `hospital_config_shape_problem`; the app shows the
same checks):

```json
{
  "report_type": "radiology",
  "title": "Radiology report",
  "page": { "size": "A4", "orientation": "portrait",
            "margins_mm": { "top": 18, "right": 15, "bottom": 18, "left": 15 }, "numbering": true },
  "letterhead": { "name": "", "lines": ["12 Hospital Road, Ikeja", "0801 000 0000"],
                  "logo": "data:image/png;base64,…", "logo_position": "left", "accent": "#0f766e" },
  "header": "Confidential: patient information",
  "footer": "This report was issued electronically.",
  "blocks": [
    { "type": "fields", "title": "Patient", "columns": 2,
      "fields": [{ "field": "patient.full_name", "label": "Name" }, { "field": "patient.patient_id" }] },
    { "type": "text", "field": "report.findings" },
    { "type": "text", "field": "report.impression" },
    { "type": "static", "text": "…" },
    { "type": "signatures", "fields": [{ "field": "report.signature" }, { "field": "report.released_at" }] }
  ]
}
```

| Part | Allowed values |
|---|---|
| Page size, orientation | A4, A5, Letter or Legal; portrait or landscape |
| Margins | 5–40 mm each |
| Page numbering | "Page n of m" |
| Letterhead | name (empty means the hospital's name at issue), up to 4 lines, optional logo, accent colour |
| Logo | a PNG or JPEG data URI of at most 200,000 characters; no SVG and no remote images |
| Header, footer | text, repeated on every printed page |
| Blocks | 1–30 of: `fields` (1–3 columns), `text` (long text), `results_table` (laboratory only; 2–8 columns), `static` (fixed text), `signatures` |

**Required content.** A template that omits patient identification or the result cannot be approved. Every template
must include:
- the patient's name, and the patient ID or the visit number;
- `report.released_at` in a signatures block;
- for radiology, the findings and impression as text blocks, and `report.verified_by` in a signatures block;
- for laboratory, a results table with the test and value columns, and `report.validated_by` in a signatures block.

**Multi-page printing:**
- Tables repeat their header row on each page, and a row is never split across pages.
- Long text flows across pages.
- Page numbers and the repeated header and footer use print CSS. Page numbers use `@page` margin boxes, which current
  Chromium-based browsers support; other browsers print without them.

## 5. Field mapping

Administrators map a template's slots (each with a label) to **approved fields**. They cannot map to a table, a
column or an expression.
- **Fields:** `hospital_report_fields(type)` is the fixed registry of approved fields: key, label and kind (`value`,
  `text`, `column`). A new field is a migration, reviewed like any other code. Templates that name a field outside
  the registry are refused.
- **Values:** at issue time one trusted builder (`hospital_report_snapshot`) reads the result, the order, the patient
  and the facility. It produces the registry's values as text, plus the table rows for lab results.
- **Escaping:** the renderer only places those values and HTML-escapes every one, labels and static text included.
  Admin-entered text and patient data can never become markup.

| Kind | Fields |
|---|---|
| Common | `facility.name/address/phone`; `patient.full_name/patient_id/sex/date_of_birth/age/phone`; `encounter.reg_no/type/department/date`; `order.requested_by/requested_at/priority/department`; `report.number/issued_at/version/status/released_by/released_at/signature` |
| Radiology | `exam.name/modality/body_region/accession_no/scheduled_for/performed_at/performed_by`; `report.reported_by/reported_at/verified_by/verified_at/amendment_reason`; text: `exam.indication`, `exam.preparation`, `report.technique/findings/impression` |
| Laboratory | `request.tests`, `specimen.types/accession_nos/collected_at/received_at`, `report.performed_by/validated_by/validated_at`; text: `order.notes`, `report.comments`; columns: `result.test/component/value/unit/range/flag/comment` |

- `patient.patient_id` is `P-` plus the first eight characters of the patient record's id. The hospital has no MRN
  yet (Hospital-Model-Audit, Phase 4). The visit number (`encounter.reg_no`) is always available.
- `report.signature` reads "Electronically verified by *name* (*role*) on *time*" for radiology, and "Validated by"
  for laboratory. There are no signature images.

## 6. Template approval workflow

Configuration versions gain a review step. A report template goes **Draft → In review → Approved → Active**:

| Action | From → to | Who |
|---|---|---|
| create, edit (`hospital_config_create_draft`, `hospital_config_update_draft`) | draft | Owner or Hospital Administrator. The editor is added to the version's authors |
| upload (`upload_report_template`) | a new draft from an imported definition | same; audited as *upload* |
| submit | draft → in review (the shape is checked here) | same |
| return, with a note | in review → draft | same |
| approve | in review → approved | same, but **not an author** of the version (four-eyes) |
| activate | approved → active; the previous active version is retired | Owner or Hospital Administrator |
| retire | approved or active → retired | same |

- The definition is frozen from *in review* onward (guard trigger).
- Other configuration types keep draft → approved, with no four-eyes rule, so the clinical forms setup is unchanged.
- `hospital_config_transition` gains an optional note, used when returning a draft.

### Default templates (carehub_20270218)

Owner decision 2026-12-01: every hospital gets CareHub's default laboratory and radiology templates, **waiting in
review**, never active.

- **Who gets one:** each hospital, for each type (`report.laboratory`, `report.radiology`) that has no version at all.
  The version is 1, in review.
- **Definition:** the designer's starting layout, `defaultTemplate(type)` in `services/reportTemplates.js`. A test in
  `reportTemplates.test.js` checks that the migration holds exactly that layout.
- **Authorship:** CareHub wrote it, so no member of the hospital is an author. `created_by` and `submitted_by` are
  null, `authors` is empty, and both names read "CareHub (default)".
- **Approval:** the four-eyes rule is unchanged. It is satisfied because the content is CareHub's, reviewed in this
  repository. So the Owner, or any Hospital Administrator, may approve it after previewing it, and then activate it.
  No second administrator is needed for the default. Any edit goes through a new draft, and then four-eyes applies in
  full.
- **Audit:** one *submit* event per version, with no actor and `seeded: true`.
- **Checks and repeats:** the insert passes the shape check trigger, so an invalid default would fail the migration.
  Running the seed again adds nothing. Other business types get nothing.
- **Until a version is activated:** released results issue no document, as before.
- **Rollback before approval:** delete the in-review rows named "CareHub (default)".
- **Production:** applied 2026-12-01 as version 20261201001012. All four hospitals now have both defaults in review,
  and a live probe has been run; see the migration header. To use one: Hospital Setup › Report templates, preview,
  **Approve**, then **Activate**.

## 7. Issued reports (immutable)

`issued_reports` rows are never updated or deleted (immutability trigger; no client write grants). Each row keeps:

| Part | Columns |
|---|---|
| What was reported | `report_type`, `subject_type` (`lab_request` or `imaging_request`), `subject_id`, `subject_version`, `issue_key` |
| Template | `template_version_id`, `template_key`, `template_version`, and a copy of the definition (`template_definition`) |
| Clinical data | `data_snapshot`: every registry value and row used |
| Output | `rendered_html`; `content_hash` (SHA-256 of the HTML); `renderer_version` |
| People and times | `author_name`, `verifier_name`, `released_at`, `issued_at`, `issued_by_name`, `report_no` |
| History | `supersedes_id`, the earlier document for the same subject (amendments, later lab lines) |

**Issuing** (`hospital_issue_report`, internal):
1. Build the snapshot. Radiology uses the released entry; laboratory uses every released line of the request with
   its released entry.
2. Compute the issue key: the result version for radiology; the released lines and their versions for laboratory.
   If a document already exists for that subject and key, return it.
3. Resolve the template (§4). If there is none, do nothing.
4. Render, hash and insert the row; audit *generate*.

When issuing runs:
- **Automatically**, inside the release functions (`verify_imaging_report`, and lab release through
  `hospital_after_lab_release`). Release never fails because of a document: an issuing error is caught, audited as
  a failed *generate*, and the result is still released.
- **By hand**, through `issue_clinical_report(type, id)` (imaging or laboratory staff), for results released before
  a template existed.

**Reprint.** Viewing and printing return `rendered_html` exactly as stored. The template, the renderer and the data
are never consulted again, so a later template, or even a later renderer, cannot change a historical report.

## 8. Preview, validation, authorization, PDF, print, retrieval

| Need | How |
|---|---|
| Preview | `preview_report_template(version_id)` renders a version with clearly labelled **sample data**, never patient data. Hospital Administrators may have no clinical access. Nothing is stored |
| Validation | `hospital_config_shape_problem` at submission and approval; the app mirrors it for instant feedback |
| Authorization | Issued reports are read through `hospital_issued_report` and listed through `hospital_issued_reports`: laboratory reports by lab staff or doctors, radiology reports by imaging staff or doctors, within the visit scope. No table grants |
| Print, PDF | The app shows the stored HTML in a sandboxed iframe (no scripts; content security policy `default-src 'none'; img-src data:; style-src 'unsafe-inline'`) and calls print. "Save as PDF" is the browser's print destination. Page size, margins, repeated header and footer and page numbers come from the stored CSS |
| Reprint | `record_report_print(report_id)` returns the stored HTML and records *print* (first) or *reprint* (later) |

## 9. Audit

These go to `hospital_audit_events`. Its event list gains `upload`, `submit`, `return`, `activate`, `generate`,
`verify` and `reprint`.

| Action | Event, subject |
|---|---|
| Template upload | `upload`, `config_version` |
| Template edit | `config_change` (op `edit_draft`), `config_version` |
| Submit, return | `submit`, `return`, `config_version` |
| Approval | `approve`, `config_version` |
| Activation | `activate`, `config_version`. This applies to every configuration type; it was `config_change` op `activate` before |
| Report generation | `generate`, `issued_report` (detail `failed: true` with the error code when issuing failed) |
| Verification | `verify`, `imaging_report` |
| Release | `release`, `imaging_report` or `lab_request` |
| View, print, reprint | `view`, `print`, `reprint`, `issued_report` |

Scheduling, performance, draft saves and returns are in `imaging_exam_events`.

## 10. DICOM / PACS / RIS readiness (not a PACS)

| Interface | What |
|---|---|
| Accession number | `imaging_requests.accession_no`, `RAD-YYMMDD-XXXXXX`, unique per hospital, made at order time (DICOM Accession Number, at most 16 characters) |
| Study link | `attach_imaging_study(request, study_instance_uid, viewer_url)`, called by imaging staff or the service role. The UID must be digits and dots, at most 64 characters; the viewer URL must be https. The doctor's view shows the viewer link |
| Modality worklist and RIS outbox | `imaging_integration_events`: `order_created`, `scheduled`, `performed`, `cancelled`, `report_released`, `study_attached`. The payload holds ids and codes only (accession, modality, catalogue key, priority, schedule), no names. It is filled only when the hospital activates `workflow / imaging_integration` `{ "enabled": true }` |
| Consumer | `imaging_integration_claim(limit)` and `imaging_integration_ack(ids, note)`, service role only. A future integration service turns events into HL7 ORM/ORU or DICOM MWL entries |
| App | `services/imagingIntegration.js`: DICOM modality codes, UID and URL checks, the viewer link. No network calls |

## 11. Security

- Every write is a `SECURITY DEFINER` function that checks `hospital_can` and `hospital_visit_in_scope`. New tables
  have RLS on and SELECT-only (or no) grants.
- **Drafts:** imaging only.
- **Report entries:** doctors read released entries only (unchanged).
- **Templates:** members see active versions; configurers see all.
- **Issued reports:** only through the functions.
- **Integration events:** service role only.
- **Cross-facility:** every function reads the subject's business and checks the caller there. Branch staff never see
  the parent's reports; template fallback to the parent applies to layout only.
- **Field mapping:** registry keys only, and the renderer escapes every value (§5).
- **Logo:** PNG or JPEG data URI only, so no remote fetch and no SVG script.
- **Preview** uses sample data only.

## 12. The app

| Where | What |
|---|---|
| Imaging / Radiology (`results/ImagingWorkspace.jsx`) | Worklist by step: to schedule or perform, to report, to verify, recently released (urgent and amendments marked). Per examination: progress, indication, preparation, booking, performed, images link; book, performed now, write / continue / amend the report, submit, verify (or the reason it is not offered), return for changes, cannot be done, link images; the documents (view, print, issue); the trail; the thread |
| Report documents (`results/ReportDocuments.jsx`) | The list and the viewer: the stored HTML in a sandboxed frame (no scripts), the fingerprint, superseded notice, Print / Save as PDF (the print is recorded first) |
| Hospital Setup › Report templates (`ReportTemplatesSetup.jsx`) | Per report type and scope (hospital or department): start from the standard layout or upload a file; the designer (title, page size, orientation, margins, page numbers, letterhead, logo, accent, header, footer, blocks of approved fields with move, add, remove); check and preview with sample data; save, submit, approve or return with a note (an author is told someone else approves), activate, new version, download |
| Hospital Setup › Clinical forms | The radiology workflow and imaging integration settings (the earlier "Release of imaging reports" setting is gone). The tab now loads the catalogue and workflow versions it shows (CODE_AUDIT A61) |
| Doctor (`results/ResultsReview.jsx`), Patient record › Results, Lab request | Examination status, the released report (kept while an amendment is prepared), the images link, and the report documents of the visit, the patient or the request (the laboratory can issue one) |
| Audit trail | The new events in words (uploaded, submitted for review, returned, activated, generated, verified, reprinted; a failed generation says the result was still released) |

`hospital_report_templates(business)` (configurers) lists the template versions with `mine`, whether the signed-in
member wrote, changed or submitted the version, so the screen can explain four-eyes before the database refuses.

## 13. Tests

| What | Where | Count |
|---|---|---|
| **Immutability (mandatory):** template V1 issues report A; V2 is activated; A is byte-identical (HTML, hash, snapshot, template version and definition), even after the patient's record changes, and cannot be updated or deleted; report B uses V2 (and the new name); reprinting A returns V1's output exactly, also after the renderer itself is replaced. An amendment supersedes A with a new document; A stays as issued | `apps/carefind/src/test/hospital/hospitalReports.db.test.js` | 16 |
| Template workflow: only configurers write; review required; neither author nor co-author approves; return needs a note; the definition is frozen in review; activation by configurers only; `mine`; upload; other configuration types unchanged; shape refusals (unknown or injected field, wrong block kind, raw HTML block, missing findings, impression, name, verifier or release time, SVG or remote logo, CSS in the colour, margins, page size, report type, results table, unknown key or department); escaping of patient data, findings, header and footer; preview with sample data only; department template; lab report on release (partial, then final superseding it), manual issue only by the laboratory and only with a template; a failing renderer never blocks a release; access (table closed, other hospital, other department) and view audit | same | |
| Radiology lifecycle: the order (priority, requesting clinician, department, accession, legacy row backfilled, guarded transitions); booking and rebooking, performed, draft, submit, verification by a second member, the doctor seeing nothing before release, visit routing, trail and audit; required scheduling, verifier roles, second-person rule off, workflow shape; return and amendment; cancel; the earlier screens' calls and the withdrawn one-step report; another hospital and other roles; study link and integration outbox (off by default, ids only, service role only) | `apps/carefind/src/test/hospital/hospitalRadiology.db.test.js` | 8 |
| Services: lifecycle, worklist views, actions offered and why not, inputs; template keys, standard layout, blocks, logo, groups, uploads | `services/radiology.test.js`, `services/reportTemplates.test.js` | 12 |
| Repositories: every new call; the Clinical forms query (A61); the transition note only when given | `repositories/radiology.test.js` | 3 |
| Screens: radiology workspace (views, booking, performed, report rules, second-person rule shown, return, verify, amendment reason, documents in a sandbox, print recorded, issue, study link); report templates (standard layout per department, upload checks, editing and preview, problems shown, four-eyes, return note, activation, load failure); radiology workflow setup | `results/ImagingWorkspace.test.jsx`, `ReportTemplatesSetup.test.jsx`, `ClinicalFormsSetup.test.jsx` | 16 |
| Default templates (carehub_20270218): seeded in review for each hospital and missing type only; another business type gets none; system authorship and audit; idempotent; the owner approves and activates, a radiographer cannot; a verified scan then issues a document from the default | `apps/carefind/src/test/hospital/hospitalReportDefaults.db.test.js` | 5 |
| **End to end:** template created, submitted, approved by a second administrator and activated in the Report templates screen; a scan ordered; performed, reported and submitted in the Radiology workspace (no verification for the reporter); verified by a second radiographer, issuing the document, viewed and printed; a second template version activated; the document reprinted byte for byte; the doctor sees report and document; audit trails | `results/radiology.e2e.test.jsx` (shared harness `results/e2eHarness.js`, also used by `laboratory.e2e.test.jsx`, now on the full migration chain) | 1 |

Suites at commit: hospital database tests 13 files / 189 tests; CareHub 4233; CareFind 3690 passed, 72 skipped;
lint 0 errors; build OK.

**Manual check after deploy:**
1. As the Owner, Hospital Setup › Report templates › New template (radiology). Edit the draft, add the logo, then check
   and preview it. Submit it; the Owner is told another administrator must approve.
2. As a Hospital Administrator, approve it. As the Owner, activate it.
3. Order a scan as a doctor. As a radiographer, book it, record it performed, write and submit the report;
   verification is not offered to them.
4. As a second radiographer, verify. The document appears. View it, then Print / Save as PDF; the audit trail shows
   *generated*, *viewed*, *printed*.
5. Activate a second template version and reprint the first document: it is unchanged.

**Release:** drift-check the re-created functions (header list) against production by normalized hash, apply in
parts, verify every function hash, run a rolled-back probe as the real roles, then push.

## 14. Remaining

- A hospital MRN (patient ID is derived for now).
- Signature images.
- Stored PDF files (owner chose browser PDF).
- A full PACS or viewer.
- An integration consumer service.
- Report types beyond laboratory and radiology. Adding one means registry entries, a snapshot builder and the
  release hook, in a migration.
