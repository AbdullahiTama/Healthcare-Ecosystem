# Hospital Model: Implementation-Readiness Audit (second pass)

**Status:** audit and planning only. Nothing in the application or database was changed. Written 2026-11-29
against `main` at `6d66358`. **Update 2026-11-29:** Phase 1 (foundation) implements the Phase 0.5 hardening and the
facility-structure part of Phase 1. It addresses N3–N9, N11, N12, N14 and N18; its migration is not yet applied. See
[Hospital-Phase-1-Foundation.md](Hospital-Phase-1-Foundation.md). N1 and N2 remain open (Q16).

**Builds on:** [Hospital-Model-Current-State-and-Gap-Analysis.md](Hospital-Model-Current-State-and-Gap-Analysis.md)
(first audit, 2026-11-16, defects D1–D8) and [Hospital-Phase-0.md](Hospital-Phase-0.md) (applied 2026-11-17,
closed CODE_AUDIT A34–A38). This document re-verifies both against the current code and adds new findings
**N1–N19**. Where the first audit is still accurate it is referenced, not repeated.

**Specification:** *CareFind Hub Hospital Model: Hospital Management and Clinical Information System Upgrade &
Implementation Specification*. It is **not in the repository**: the first audit records it as supplied by the
owner on 2026-11-16. § numbers below are that document's, as recorded in the first audit. Anything this audit cannot
tie to the specification text is marked as such. No clinical protocol, threshold or regulatory requirement is
proposed here; where one is needed, it is listed in §Q.

### How this audit was verified

| Method | Result |
|---|---|
| Read in full | the six hospital screens; `modules/hospital` (repository and services); the hospital helpers in `services/supabase.js`; `lib/permissions.js`; `BusinessDashboard.jsx` routing; the three hospital migrations (`carehub_20270123/24/25`); the tenancy helpers (`current_business_ids`, `is_business_owner`); appointments, consultation-forms, locations and shared-clients code and migrations |
| CareHub tests (`apps/carehub`, `vitest run`) | **3,988 / 3,989 pass.** 1 failure: `Purchases.test.jsx` › USB barcode scanner. It passes 3/3 when run alone, so it is a timing-sensitive test under full-suite load. Not hospital-related. |
| Hospital DB tests (`apps/carefind`, PGlite: `test/hospital`, `test/clients`, `test/security`) | **58 / 58 pass** |
| **Temporary DB probe** (PGlite, the Phase 0 fixture and migrations exactly as applied) | 9 probes written, run and then deleted (not committed). **All nine suspected defects confirmed** (P1–P9, cited below). |
| Lint | `npm run lint`: 0 errors, 353 warnings (39 in hospital files: unused imports, and 5 empty `catch {}` blocks; see N8). `lint:undef`: clean. |
| Production build | `npm run build`: succeeds, 1,111 modules. |
| Runtime | The built app boots, but with no Supabase credentials in this container it stops at the env guard (`VITE_SUPABASE_URL … must be set`). Signed-in flows were **not** exercised: I did not connect a test session to production. **Not verified at runtime**: live data counts since 2026-11-17, UI behaviour on devices, accessibility with assistive technology. |
| Live database | **Not queried** in this pass. Live facts are quoted from the 2026-11-16/17 audit and migration headers, with that date. |

---

## A. Executive summary

1. **Phase 0 is in place and holds.** The boundary, role-scoped RLS, a single patient identity (`clients`), atomic
   registration, consultation and dispensing, and an append-only clinical audit table are all in the migrations,
   tested on PGlite and applied (2026-11-17). The 58 DB tests pass today.
2. **The Hospital Model is still a routing prototype, not a clinical record.** A `patients` row is one *visit* of a
   client: an encounter in all but name. It carries a single status string, eight free-text vitals, two free-text
   diagnoses and order rows with no catalogue, no review step and no report.
3. **The clinical loop does not close (new, Broken).**
   - Results never reach the doctor: `Doctor.jsx` declares `labResults` and never loads it (N2).
   - A visit sent to the lab or imaging stays `at_lab` forever, and **that client can then never be registered
     again** ("already has an open visit", probe P4) (N1).
   - `admitted` has the same effect: there is no screen that discharges an admitted patient.
4. **Four new security and clinical-safety findings that Phase 0 did not catch** (all confirmed on the applied schema):
   - The fulfilling department can rewrite the order:
     - a pharmacist can change the prescribed medicines (P1);
     - the lab can change the tests ordered (P5);
     - imaging can change the scan type (P7).
   - Any clinical role can set any visit status and change the registration number or payment status (P2, P6, P9).
   - **The diagnosis leaks to every clinical role** through `patient_messages`: a Receptionist who cannot read
     consultations reads "Diagnosis: HIV stage 2" (P3).
   - **Stored XSS:** a `javascript:` URL saved as an imaging report link is rendered as a clickable `href` under React 18 (P7).
5. **The architecture can carry the specification**, with three structural additions and one rename decision:
   - *Rename decision:* evolve `patients` (already a visit with `client_id NOT NULL`) into the **encounter**.
   - *Addition 1:* make **facility structure** data: departments, service points, wards and beds. Today they are
     hard-coded lists and free text, and branches are separate `businesses` rows.
   - *Addition 2:* a generic **order / result / review** model with catalogues.
   - *Addition 3:* a **clinical-document framework**: sign, addenda, read-audit through functions.
   - The RLS-plus-SECURITY-DEFINER pattern, PGlite testing and the append-only audit table are the right
     foundations and should be reused.
6. **Platform blockers outside the hospital code:**
   - The every-minute scheduler has never run (CODE_AUDIT **A49**).
   - Vercel Hobby allows only daily crons.
   - So reminders, critical-result escalation and task escalation have no reliable sub-daily execution today.
   - **One email, one staff record, anywhere** (`staff_email_lower_key`): a clinician cannot work at two
     facilities, or at two branches of one hospital.
7. **Recommended order (derived from the code, §M–N):**
   1. **Phase 0.5, harden and close the loop:** small, server-side, mostly migrations.
   2. Facility structure and roles.
   3. The encounter.
   4. The clinical-document framework and patient-level record.
   5. Catalogues and terminology.
   6. Orders, results and review.
   7. Pharmacy to stock.
   8. Notifications and tasks (after A49).
   9. Documents and report templates.
   10. Appointments, then inpatient, then the rest.

---

## B. Current architecture

| Layer | What it is | Where |
|---|---|---|
| Frontend | Vite + React 18 SPA, react-router 7, TanStack Query in places; inline-style design system (`components/ui`, `packages/design-system`) | `apps/carehub/src` |
| Module convention | `modules/<x>/{components,services,repositories}`; repositories take an injected `request` transport (`sbFetch`) | e.g. `modules/hospital` |
| Data access | Direct PostgREST from the browser (`services/supabase.js` `sbFetch`), with the user's JWT; RPC for sensitive writes | `services/supabase.js:15` |
| Backend | **Supabase Postgres is the backend**: RLS on every table, SECURITY DEFINER functions for validated writes, guard triggers. Vercel serverless (`api/router.js` → `api/_handlers/*`) only for payments, staff invitations, registration, email and 2 daily crons | `supabase/migrations`, `apps/carehub/api` |
| Tenant | `businesses` row = tenant = facility. Branches = child `businesses` rows (`parent_business_id`). `current_business_ids()`: owner sees own tree; staff see exactly one business | `carehub_20261219_staff_offboarding_and_scope.sql:69` |
| Business model | `businesses.business_type` (`hospital`, `clinic`, `laboratory`, `pharmacy`, …). Platform-only after registration (Phase 0 trigger `businesses_guard_business_type`) | `carehub_20270124` |
| Authorization | UI: `lib/permissions.js` (module registry by type, role presets, custom `roles.permissions.nav`), route `guard()` in `BusinessDashboard.jsx:149`. DB: RLS helpers; for clinical tables `hospital_clinical_modules()` / `hospital_can()` mirror the JS registry in SQL | `lib/permissions.js`, `carehub_20270124` |
| Subscriptions | `lib/planLimits.js`, `lib/planStatus.js` mirrored by DB `plan_state()`. Hospital requires the growth plan at registration | `lib/planLimits.js:56` |
| Storage | Supabase Storage; `sbUpload`, `sbSignUrl` (signed URLs for private buckets) exist | `services/supabase.js:62–96` |
| Notifications | `notifications` table + `shared-notifications`; email outbox (`shared-email`, Resend) drained by daily cron; pg_cron minute job failing (A49) | `api/_handlers/cron-*`, CODE_AUDIT A49 |
| Offline | None for clinical. An IndexedDB outbox exists for field activity (`modules/live-activity/outbox/outboxStore.js`): a reusable pattern | |
| Audit | `admin_audit_log`, `audit_log` (append-only), `export_logs`, **`clinical_audit_log`** (append-only, insert/update on 8 clinical tables, no UI, no read audit) | `carehub_20270124` |
| Tests | Vitest per app; components with react-dom/act; repositories with recording transports; **DB behaviour on PGlite** in `apps/carefind/src/test/**` | |
| Deploy / CI | Vercel via GitHub (push to `main` = production for CareHub); CI: lint, undef-lint, audit gate, tests, build | `.github/workflows` |

## C. Current Hospital Model architecture

```
            clients (patient identity, per business; shared with POS, debts, appointments, consultation_forms)
               │ 1
               │ n   (client_id NOT NULL; demographics copied onto the visit by trigger patients_from_client)
            patients  = ONE VISIT  (reg_no, department text, assigned_doctor text, pay_status, status)
     ┌─────────┼────────────┬───────────────┬────────────────┬─────────────────┐
   triage  consultations  prescriptions  lab_requests ── lab_results   imaging_requests   patient_messages
  (text     (free-text    (medicines     (tests jsonb)  (results jsonb) (report text,      (free text,
   vitals)   dx, 1/visit)   jsonb)                                         report_url)       all roles read)
```

- **Screens:** `pages/dashboard/hospital/{Reception,Triage,Doctor,RxInbox,Lab,Imaging}.jsx`, lazy-routed
  (`BusinessDashboard.jsx:63–68`). The screens live in `pages/`; their data access is in `modules/hospital/` (Phase 0).
- **Writes:**
  - **Atomic (RPC):** `register_hospital_visit`, `complete_hospital_consultation`, `dispense_prescription`.
  - **Direct PostgREST, multi-request:** Triage (`addTriage` + `updatePatient`), Lab (`addLabResult` +
    `updateLabRequest` + `addPatientMessage`), Imaging (`updateImagingRequest` + `addPatientMessage`), and staff notes.
- **Status machine:** the status lives in the database column but is driven by the screens.
  `at_triage → at_doctor → {at_lab | at_pharmacy | admitted | referred | transferred | discharged}`.
  Only `dispense_prescription` moves `at_lab/at_pharmacy → discharged`, and only when nothing is pending.
  **Nothing moves a visit out of `at_lab` once the lab or imaging work is done, or out of `admitted`** (N1).
- **Boundary:** enforced in the DB by `hospital_clinical_modules()`: the modules exist only for `hospital`, and `lab`
  also for `laboratory`. Navigation enforces the same in the UI. Clinics do **not** get the hospital modules; they use
  `consultation_forms`.

## D. Existing functionality inventory

### Existing (works as built)

| Capability | Evidence |
|---|---|
| Hospital boundary enforced server-side; `business_type` platform-only | `carehub_20270124`; `hospitalAccess.db.test.js` |
| Role-scoped read/insert per department; no client DELETE/TRUNCATE; anon has nothing | `carehub_20270124` policies |
| One patient identity (`clients`), returning-patient search, open-visit guard | `register_hospital_visit`; `Reception.jsx` |
| Atomic consultation with prescription, lab and imaging requests | `complete_hospital_consultation` |
| Dispense records who and when, and does not discharge while other orders are pending | `dispense_prescription` |
| Append-only clinical write audit (actor, previous values) | `clinical_audit_log` |
| Clinical history protected from cascading deletes | FKs `NO ACTION` |
| Loading, empty and error states on all six screens | screens |

### Partial

| Capability | Gap |
|---|---|
| Registration | Departments and insurers hard-coded (`Reception.jsx:31`, `:176`); doctor is free text; `reg_no` not unique (P9); "Total Today" counts every loaded row |
| Triage | 8 free-text vitals, no units, ranges or scale; nurse name typed by hand; two non-atomic writes |
| Consultation | No ROS, plan or follow-up; free-text diagnoses; one consultation per visit; no signing or addenda |
| Prescribing / dispensing | Lines have no strength, form or quantity; dispensing has no partial or unavailable outcome; **no stock deduction** |
| Lab | Hard-coded `COMMON_TESTS` (`Lab.jsx:13`); results free text; no specimen, validation, release, ranges or flags |
| Imaging | Free-text report; pasted URL; no modality catalogue, verification, upload or prior studies |
| Staff / roles | Presets for Receptionist, Nurse, Doctor and Lab Technician only; no department, licence, roster |
| Referral | Destination and reason text on the consultation; no lifecycle |
| Patient thread | `patient_messages`: system and staff notes, but readable by every clinical role (N5) |

### Broken (confirmed)

| ID | What | Evidence |
|---|---|---|
| **N1** | A visit sent to the lab or imaging only (or whose orders finish after dispensing) stays `at_lab` forever, and the client **cannot be registered again**. `admitted` blocks re-registration the same way, with no exit. | Probe P4; `register_hospital_visit` open-status list; no lab or imaging status update |
| **N2** | Results never reach the doctor: `labResults` state never loaded (`Doctor.jsx:23`); the Doctor screen reads no `lab_results` or imaging report, only the thread summary | `Doctor.jsx` |
| **N7** | Lab submit = 3 requests, Imaging = 2, Triage = 2, none atomic. A failure part-way leaves a saved result with a pending request; re-submitting duplicates results (no uniqueness, P8) or triage rows | `Lab.jsx:70–110`, `Imaging.jsx:44–65`, `Triage.jsx:39–48`; probe P8 |

### Missing

Encounters as a first-class model; facility structure (departments, service points, wards, beds); hospital
appointments; queues per service point; patient-level allergies, problems and medications; structured vitals; triage
scale; nursing assessments and care plans; MAR; test and imaging catalogues; specimens; result validation, release and
critical results; result review and acknowledgement; report templates and PDF; signing and addenda; read audit; tasks
and handover; staff messaging beyond the per-visit thread; admission, wards, beds and discharge summary; procedures
and consent; referral lifecycle; chronic and preventive registers; hospital analytics; staff licences and rosters;
terminology (ICD/SNOMED/LOINC); FHIR; DICOM/PACS; consent and communication preferences; retention rules.

### Duplicated

| What | Where | Note |
|---|---|---|
| Consultation models | `consultations` (hospital, per visit) vs `consultation_forms` (pharmacy, skincare, clinic, per client, jsonb `data`, signature pad) | Clinics document in `consultation_forms` while hospitals use `consultations`; decide whether clinics join (Q4) |
| Role presets | JS `ROLES` (`permissions.js:12`) and SQL `hospital_clinical_modules()` | Already drifted: the SQL knows `Pharmacist` → rx_inbox, but `ROLE_LIST` for hospitals (`permissions.js:582`) never offers Pharmacist (N12) |
| Demographics | `clients` and the trigger-maintained copy on `patients` | Intentional bridge (Phase 0); `prescriptions.patient_name` is a third copy that is **not** refreshed (N17) |
| Messaging | `patient_messages`, the business `Messages` module, `notifications` | Three channels, none task-capable |
| Status labels | `VISIT_STATUS_LABEL` (services) and `StatusBadge` | Minor |
| Catalogue lists | departments (Reception), insurers (Reception), `COMMON_TESTS` (Lab), `SCAN_TYPES` / `BODY_PARTS` (Imaging), free-text tests (Doctor) | No shared source of truth |

### Unsafe (confirmed unless stated)

| ID | Severity | Finding | Evidence |
|---|---|---|---|
| **N3** | High | **Orders are mutable by the department that fulfils them.** UPDATE policies are row-level only: a pharmacist can rewrite `prescriptions.medicines`, the lab `lab_requests.tests`, imaging `imaging_requests.scan_type`. Audited, but allowed. | P1, P5, P7; `carehub_20270124` "dispense", "work", "report" policies |
| **N4** | High | **Visit state is not server-enforced.** Any clinical role can UPDATE any column of `patients`: status to any value (a lab technician discharges; a nurse reopens a discharged visit), `reg_no` (duplicate allowed), `pay_status`, `department`. Triage's search lets "Start Triage" run on any patient, including discharged, and then sets `at_doctor`. | P2, P6, P9; policy "patients: move along"; `Triage.jsx:44` |
| **N5** | High (privacy) | **Diagnosis and results leak through `patient_messages`.** Every clinical role reads the thread. `complete_hospital_consultation` writes "Diagnosis: …"; Lab writes the result summary; Imaging the first 100 characters of the report. A Receptionist has no access to `consultations` but reads the diagnosis here. | P3; `carehub_20270125` message insert; `Lab.jsx:96`; `Imaging.jsx:58` |
| **N6** | Medium | **Stored XSS.** `imaging_requests.report_url` accepts any string; `Imaging.jsx:141` renders `<a href={report_url}>`. React 18 renders `javascript:` URLs (dev warning only). The session lives in the browser, so a click by the Owner is a takeover. | P7 (stored); React `^18.2.0` |
| **N8** | Medium (clinical) | **Failed loads are silent where it matters.** `Doctor.jsx:68` `catch (e) {}`: if the triage fetch fails, the doctor sees no vitals and **no allergy banner**, with no error. The same in Lab (`:66`, `:127`) and Imaging (`:40`, `:83`) for the thread and messages. | lint `no-empty` |
| N13 | Question | Clinical access beyond the hospital's own staff: (a) the owner of a **parent** business reads branch hospitals' clinical records (`is_business_owner` walks the ancestry); (b) platform admins read all clinical data, and reads are not audited | `is_business_owner`, policies `… OR is_platform_admin()` |
| N18 | Medium | **Demographics of patients are open to every staff role.** At a hospital, `clients` ("Patients") follows business membership: a Cashier reads and edits name, phone, next of kin and insurance, and the edit rewrites every visit's copy (pinned by an existing test). | `hospitalIdentityWorkflow.db.test.js` "A Cashier can edit clients" |

### Unclear

- **Live state since 2026-11-17:** whether any hospital has started real use (row counts, the 5 staff, the 3 test
  clients at pharmacies). Re-read live before any migration.
- **Specification §4.1–4.3** are empty in the PDF (first audit §2). What must be preserved is still inferred.
- **Whether clinical access should follow subscription state.** `hospital_clinical_modules()` ignores `plan_state()`;
  an expired hospital keeps API access to clinical data. Whether the UI blocks it is enforced elsewhere. This may be
  correct (continuity of care), but it is undecided (Q12).
- **`laboratory` businesses** share the `lab` module and tables. Any change to `lab_requests` changes stand-alone
  laboratories too, but they have no doctor to create requests, so how a laboratory gets work today is unclear.
  No code path inserts a `lab_request` outside `complete_hospital_consultation`.

### Other findings (Low)

- **N9:** the Doctor screen's "Doctor Name" input (`Doctor.jsx:135`) is ignored (the server takes the name from the
  session), so it is a dead field. The Triage "Nurse Name" is typed by hand and stored as `nurse_name`.
- **N10:** `getPatients` has no limit or paging. PostgREST caps at 1,000 rows, so queues truncate silently at scale.
  `lib/pagedQuery` exists.
- **N11:** the `getPatients` search does not strip `,()` the way `searchClients` does. A comma in a name breaks the
  `or=()` filter. Not cross-tenant (RLS).
- **N12:** hospitals are never offered the Pharmacist role, and there is no Radiographer preset; Rx Inbox and Imaging
  need the Owner or a custom role.
- **N14:** `clinical_audit_log` has no screen, so the Owner cannot see it.
- **N15:** no realtime. Rx Inbox polls every 30 s; the other queues refresh only by hand.
- **N16:** clinical timestamps are `timestamp without time zone` (D8, unchanged).
- **N17:** `prescriptions.patient_name` goes stale after a client rename.
- **N19:** dispensing does not touch stock (known, deferred to Phase 2).

---

## E. Gap matrix

Status: **E** Existing · **P** Partial · **M** Missing · **B** Broken · **U** Unsafe · **D** Duplicated.
"Approach" is a recommendation for review, not a decision. Phase numbers refer to §N.

### E.1 Boundary, identity, access

| Requirement | Current implementation | Files / objects | Status | Depends on | Risks | Recommended approach |
|---|---|---|---|---|---|---|
| Hospital Model boundary | DB: `hospital_clinical_modules` by `business_type`; UI: registry + `guard()` | `carehub_20270124`; `permissions.js:321–327`; `BusinessDashboard.jsx:149` | **E** | — | New hospital tables forget the check | Every new clinical table's policies call `hospital_can()`; add a PGlite test per table that a pharmacy and a clinic see nothing |
| Business model change control | Platform-only trigger + `admin_audit_log` | `businesses_guard_business_type` | **E** | — | — | Keep |
| Patient registration | `register_hospital_visit` RPC; client search | `Reception.jsx`; `modules/hospital/*` | **P** | facility (departments) | Duplicate `reg_no` (N4/P9) | Unique `(business_id, reg_no)`; departments from data; doctor from staff list |
| Patient identity | `clients` per business; phone-digit uniqueness | `clients`; `carehub_20270125` | **P/U** | — | Cashier edits identity (N18); no merge; matching by phone only | Patient-identity fields (DOB, sex, NOK, insurance) editable only by reception/owner at hospitals (guard trigger); hospital MRN on the client (not the visit); duplicate review and merge with audit (model: `Inventory-Duplicate-Merge.md`) |
| Cross-branch identity | `global_client_id` / `client_visits` (migration header says "NOT YET APPLIED"; ledger state unclear) | `carehub_20260810_shared_clients.sql` | **Unclear** | Q13 | Cross-facility disclosure | Decide before any cross-branch clinical view |
| Permissions (role/context) | Module-level per role, DB-enforced; no department, branch, care-relationship scope; no column scope | `hospital_clinical_modules` | **P/U** | facility, encounter | N3, N4, N5 | Writes only through functions that check role **and** state; revoke table UPDATE from `authenticated` on clinical tables; later add department/service-point scope |
| Audit | Write audit (append-only); no read audit; no UI | `clinical_audit_log` | **P** | read functions | Reads of sensitive records invisible | Clinical reads through SECURITY DEFINER read functions that log; Owner audit screen; exports via `record_export_audit` |
| Security | RLS everywhere; SECURITY DEFINER pattern; stored XSS (N6) | | **U** | — | N6 | Scheme allow-list (https only) in DB CHECK and UI; files via a private bucket + `sbSignUrl` |
| Privacy | Platform admin read; parent-owner read; thread leak (N5); no consent, retention | | **U** | Q9, Q13 | NDPA | Minimum-necessary thread (no clinical content, or role-scoped by `message_type`); legal sign-off (Q9) |
| Clinical safety | Allergy banner depends on a silent fetch (N8); results not shown (N2); orders mutable (N3) | | **U** | — | Harm | Phase 0.5 |

### E.2 Patient journey

| Requirement | Current implementation | Files / objects | Status | Depends on | Risks | Recommended approach |
|---|---|---|---|---|---|---|
| Appointments | Exists for retail/clinic on `clients`; hospitals excluded (`RETAIL_TYPES`) | `modules/appointments/*`; `permissions.js:285,302` | **M** (hospital) | encounter, facility | Payments flow (CareFind booking) attached | Enable for hospital after encounters; check-in creates the encounter; reuse the repository |
| Reception / check-in / queues | Registration opens the visit at triage; per-screen status lists | `Reception.jsx`; `getPatients` | **P** | facility | N10 truncation | Queue = encounters by service point and state, paged |
| Encounters | `patients` row is a visit (de facto encounter) | `patients` | **P** | — | Rename touches all screens and functions | §G: evolve `patients` → `encounters` while data is ~11 rows |
| Nursing / triage | Text vitals; 2 requests; nurse name typed | `Triage.jsx` | **P/B** (atomicity) | encounter, Q7 | Partial saves (N7) | `record_triage` RPC; observations table with typed value + unit; scale only after clinical sign-off |
| Doctor consultation | Atomic save; free text; no results view | `Doctor.jsx`; `complete_hospital_consultation` | **P/B** (N2) | encounter, documents | Results unseen | Show the visit's orders and results; sign; addenda |
| Pharmacy | Inbox; atomic dispense; no stock; orders mutable | `RxInbox.jsx`; `dispense_prescription` | **P/U** | stock ledger, product link | Wrong medicine dispensed | Prescriptions immutable by pharmacy; dispense lines with quantity → stock ledger movement; partial / unavailable outcomes |
| Laboratory | Requests and results; 3 requests; free text; no review | `Lab.jsx` | **P/B/U** | catalogue, order model | Duplicates, no release | `complete_lab_request` RPC (result + status + thread, unique per request); catalogue; validate/release; corrections as amended results |
| Radiology | Request; free-text report; pasted URL | `Imaging.jsx` | **P/U** | storage, order model | XSS | Upload to private bucket; structured report; verify |
| Clinical reports | None (forms module has `consultationPrint.js`) | `modules/consultation/consultationPrint.js` | **M** | documents, storage | Unissued or mutable reports | Rendered, stored, versioned PDFs |
| Patient communication | Email outbox exists (no SMS adapter seen); nothing for hospitals | `packages/shared-email`, `shared-notifications` | **M** | A49, consent Q9 | Sensitive content by SMS/email | Reminders without clinical content; delivery tracking |
| Staff communication | `patient_messages` thread | | **P/U** | — | N5 | Keep the thread for non-clinical coordination; clinical content stays in records |
| Tasks | None | | **M** | encounter, notifications | — | `clinical_tasks` (owner, due, state, escalation) |
| Handover | None | | **M** | tasks, wards | — | After tasks and inpatient |
| Admission | Disposition `Admit` → `admitted` status; free-text ward | `complete_hospital_consultation` | **M/B** (no exit, N1) | facility (wards, beds), encounter types | Stuck visits | Admission creates an inpatient encounter; until then, a controlled discharge action |
| Inpatient / wards / beds | None | | **M** | facility | — | Beds as facility data; bed state machine |
| Discharge | Implicit via dispense or a `discharged` disposition | | **P** | Q7 | No summary | Explicit discharge action; summary content needs clinical sign-off |
| Procedures | None | | **M** | documents, consent | — | Later phase |
| Referrals | Text on the consultation | `consultations.referral_*` | **P** | documents | No outcome tracked | Referral record with status and outcome |
| Chronic disease | None | | **M** | coding, encounters | — | Registers after coding |
| Preventive care | None | | **M** | coding, Q7 | — | Later phase |

### E.3 Platform and non-functional

| Requirement | Current implementation | Files / objects | Status | Depends on | Risks | Recommended approach |
|---|---|---|---|---|---|---|
| Analytics | None for hospital; platform reports | `modules/reports` | **M** | encounters, orders | Wrong metrics | Documented metric definitions; views over encounters; exports via `record_export_audit` |
| Staff administration | Invitations; presets; one business per email | `modules/staff`; `staff_email_lower_key` | **P** | Q14 | Multi-facility clinicians impossible | Staff ↔ facility membership table if multi-site is required; licence number and expiry |
| Configuration | Hard-coded lists in screens | screens | **M** | governance | — | Facility config tables; versioned with approver |
| Terminology | Free text | | **M** | Q8 (licensing) | — | ICD-10 table first (owner to confirm); local terms; LOINC and SNOMED after licensing |
| Mobile / responsive | Mostly `auto-fit` grids; Triage vitals grid fixed `1fr 1fr`; Doctor summary `1fr 1fr 1fr` and vitals `repeat(4,1fr)` | `Triage.jsx`, `Doctor.jsx` | **P** | — | Cramped on phones | Collapse grids on narrow screens; test at 360 px |
| Low bandwidth | Full-row selects (`select=*`), no paging, 30 s polling | `getPatients`, `getPrescriptions` | **P** | — | Slow on 3G | Column lists, paging, conditional refresh |
| Offline | None for clinical; IndexedDB outbox exists for field activity | `live-activity/outbox` | **M** | Q15 | Conflicting clinical writes | Decide scope first; the specification warns against assuming offline |
| Integrations | Paystack, Resend, Google Maps; nothing clinical | `api/_handlers` | **M** | — | — | — |
| FHIR | None | | **M** | encounter, orders shape | Costly remodel later | Shape tables to map to Patient, Encounter, Observation, Condition, MedicationRequest, ServiceRequest, DiagnosticReport; exchange later |
| DICOM / PACS / RIS | None (pasted URL) | | **M** | storage, imaging orders | — | Plan only; store a study reference, not images, at first |
| Notifications / background jobs | Outbox + daily crons; minute scheduler failing | A49; `vercel.json` crons | **P/B** | Owner: A49, hosting | Escalations never fire | Fix A49 first; idempotent job table with retries |
| Document generation | Print for consultation forms only | `consultationPrint.js` | **M** | storage, templates | — | Server-side render with the stored artifact |
| Backup / recovery | Supabase platform backups; no restore test; NO ACTION FKs protect history | | **P** | Q9 (retention) | — | Documented restore drill; retention rules |
| Testing | Hospital: 21 unit + 58 DB tests. **No component test mounts any of the six hospital screens** | `modules/hospital/**/*.test.js`; `apps/carefind/src/test/hospital` | **P** | — | UI regressions | §J |

---

## F. Security / authorization assessment

**What holds (verified):**
- tenant isolation through `current_business_ids()`;
- business-type boundary in every clinical policy;
- per-department read and insert;
- no client DELETE or TRUNCATE;
- anon locked out;
- `business_type` frozen;
- history protected by `NO ACTION` FKs;
- an append-only write audit;
- SECURITY DEFINER functions that take the actor from the session, not the browser.

**What does not (each confirmed on the applied schema):**

1. **State is a column, not a transition (N4).** `patients` UPDATE is open to every clinical role, for every column.
   The fix is structural: revoke `UPDATE` on `patients` from `authenticated` and move every status change into
   functions that check role **and** current state. Today these are register, triage done, consultation, lab done,
   imaging done, dispense, discharge.
2. **Orders are not immutable (N3).** Fulfilment must be its own write (status, result, who and when), not an
   update of the order row. Either use column-restricting guard triggers (the pattern of
   `sales_guard_direct_update`), or revoke UPDATE and use functions. The second is preferred for consistency with
   point 1.
3. **Minimum necessary (N5, N18).** The thread is a side channel around the role policies. Clinical content must not
   be written into a table every role can read.
4. **Untrusted URLs (N6).** Validate the scheme in the database (CHECK `report_url ~ '^https://'`) and the UI. Move
   to uploaded files with signed URLs.
5. **Read audit missing.** The specification asks for view audit (§10, per the first audit); Postgres cannot audit
   reads on tables. Clinical reads must go through functions that log, or through views with a logging function.
   This is a Phase 1 design item.
6. **Two copies of the role matrix (JS and SQL).** Any new role or module must change both; a test should assert
   they agree (the `permissions.js` presets vs `hospital_clinical_modules` presets).
7. **Wider readers (N13).** Parent-business owners and platform admins read clinical data. These need an explicit
   decision and, for platform admins, read audit or break-glass.

## G. Data-model assessment

| Model | Today | Problems | Missing relationships |
|---|---|---|---|
| Patient | `clients` (per business): name, phone, DOB (text), gender, address, email, NOK, insurance | DOB as text; no MRN; editable by any role at a hospital; phone is the only match key | allergies, problems, medications, identifiers (NIN/HMO no.), consent |
| Visit / encounter | `patients` (per visit): `client_id`, reg_no, department text, assigned_doctor text, pay_status, status; demographics copy | Named "patients"; free-text department and doctor; non-unique reg_no; tz-less timestamps | facility/service point, encounter type (OPD/ED/IP), attending staff id, start/end times |
| User / staff | `staff` (one business per email), role text, `roles` (custom, nav jsonb) | Single facility; no department or licence | staff ↔ department / service point; licence |
| Facility | `businesses` (tenant); branches = child rows; `locations` UI over that tree | Departments, rooms, wards and beds not modelled | facility → department → service point → (ward → bed) |
| Department | Text on `patients.department`; hard-coded list | — | table |
| Appointment | `appointments` (client_id, branch, payments) | Not enabled for hospitals | appointment → encounter on check-in |
| Clinical records | `triage` (text vitals), `consultations` (one per visit, enforced by status), `patient_messages` | Not signed; no addenda; text vitals | author staff id; signed_at; amends_id |
| Orders | `prescriptions` (jsonb lines), `lab_requests` (jsonb tests), `imaging_requests` (one row per scan) | Three shapes; jsonb lines cannot carry per-line status (partial dispensing, per-test result); free text, no catalogue; mutable | `service_request` per line → catalogue item; per-line status |
| Results | `lab_results` (jsonb per request, insert-only, duplicates allowed); imaging report columns on the request | No per-test value, unit, range or flag; no release; no correction model; no review | result → order line; reviewed_by/at |
| Prescriptions | `medicines` jsonb lines; `id` = product id when picked from inventory | No quantity or strength; no link to stock movement | line → product → stock ledger movement |
| Documents / reports | None (`report_url` text) | — | document (encounter, type, version, storage path, issued_by, template version) |
| Audit | `clinical_audit_log` (write), `audit_log`, `admin_audit_log` | No read events; no UI | — |

**The encounter decision (recommended for owner approval, Q11).** `patients` is already exactly an encounter: one
row per visit, `client_id NOT NULL`, and every clinical row hangs off it. Two options:

- **(a) Rename** `patients` → `encounters` and `patient_id` → `encounter_id` on the 7 child tables, while live data is
  about 11 rows. Use one migration plus an app deploy, in the Phase 0 order: migration with a compatibility view,
  then deploy, then drop the view.
- **(b) Keep the names** and document that `patients` means visit.

(a) removes a lasting source of confusion (and lets "patient" mean the client everywhere) at its lowest cost today.
(b) costs nothing now and confuses every later phase. Recommend **(a)**.

## H. API assessment

- There is no bespoke API layer for clinical work: PostgREST plus RPC under RLS. That is consistent with the rest of
  CareHub and acceptable, **provided every state change is an RPC** (§F.1–2).
- RPCs today: `register_hospital_visit`, `complete_hospital_consultation`, `dispense_prescription`. Well formed:
  role check, state check, actor from the session, one transaction, and staff-readable errors matched by
  `hospitalErrorMessage`.
- Direct table writes still used by screens: `addTriage`, `updatePatient`, `addLabResult`, `updateLabRequest`,
  `updateImagingRequest`, `addPatientMessage` (`services/supabase.js:470–484`). These are the source of N4, N7 and N3.
- Reads: `select=*` everywhere, no paging (N10), unescaped `or=()` in `getPatients` (N11).
- No serverless endpoint is needed for Phases 0.5–2. PDF rendering (Phase 4) and an SMS provider (Phase 5) will need
  `api/_handlers` entries. Each app is limited to a single router function (Vercel Hobby).

## I. UI / UX assessment

- **States:** loading, error and empty are present on all screens. But the detail views fail silently (N8), and the
  Reception stat cards are computed from the filtered list (the "Total Today" label is wrong).
- **Misleading controls:** the "Doctor Name" input is ignored (N9). Triage "Start Triage" is offered on discharged
  patients in search results (N4). The Lab result-entry form offers free text where `COMMON_TESTS` defines types.
- **Responsive:** Reception collapses (Phase 0). Triage vitals (`1fr 1fr`) and the Doctor summary
  (`1fr 1fr 1fr`, vitals `repeat(4,1fr)`) do not.
- **Accessibility:** not audited with assistive technology. From code:
  - Reception's finder has a `label` and an `aria-live` region;
  - other inputs use the shared `Inp` component (label support not verified here);
  - the allergy banner is colour plus text plus icon (good);
  - status badges rely on text.
- **Design system:** the screens use `components/ui` and `theme` consistently. Inline styles are the house pattern.
- **Workspaces:** each role sees one queue screen; there is no patient-summary or chart view (needed once encounters exist).

## J. Testing assessment

| Area | Coverage | Gap |
|---|---|---|
| Hospital DB (PGlite) | 58 tests across baseline, access, identity and workflow; they load the live helper definitions | No test for status transitions by the wrong role (N4), order mutation (N3), thread content (N5), URL scheme (N6), lab-only visit closure (N1). The probe in this audit is the template for those regression tests. |
| Hospital unit | 21 (repository requests, services) | — |
| Hospital components | **None** mount Reception, Triage, Doctor, RxInbox, Lab or Imaging | Add react-dom/act tests per screen, as for Clients and Staff |
| Role matrix | `permissions.test.js` (UI registry) | No test that the JS presets equal the SQL presets (N12 drift) |
| E2E / runtime | None for hospital; runtime needs live credentials | A seeded staging Supabase branch would allow Playwright flows (owner decision, cost) |
| Suite health | 3,988 / 3,989; one load-sensitive Purchases test | Record it in CODE_AUDIT |

## K. Technical debt (hospital-relevant)

1. Screens in `pages/dashboard/hospital/`, not `modules/hospital/components/`. Move when they are next rewritten, not before.
2. Direct writes in `services/supabase.js` (six helpers) to be replaced by RPCs.
3. Hard-coded clinical lists in four screens.
4. Demographics copy on `patients` (remove with the encounter rename).
5. Two role matrices.
6. 39 lint warnings in hospital files; 5 empty catches.
7. Timestamps without time zone on the 8 tables.
8. `prescriptions.lab_tests` / `.imaging` text columns: written by nothing today.
9. `consultations.status` default `'open'` while the RPC writes `'completed'`; no other status is used.

## L. Critical blockers

| # | Blocker | Blocks | Owner |
|---|---|---|---|
| L1 | N1 stuck visits block re-registration | Any real hospital use | Engineering (Phase 0.5) |
| L2 | N3, N4, N5, N6 | Any real hospital use (safety, privacy) | Engineering (Phase 0.5) |
| L3 | Post-results workflow undefined (where does a visit go after results?) | Fix for N1 / N2 | **Clinical lead (Q16)** |
| L4 | Encounter naming decision | Phase 2 onward | Owner (Q11) |
| L5 | Minute scheduler never ran (A49); daily-only crons | Reminders, critical results, task escalation | Owner (Vault secrets; hosting) |
| L6 | One email, one business | Multi-site clinicians, branch departments | Owner (Q14) |
| L7 | Specification §4 empty; billing scope; clinics in or out | Scope of Phases 2–5 | Owner (Q1, Q4, Q6) |
| L8 | Terminology licensing, triage scale, critical thresholds, retention | Phases 3, 5 and 7 content | Clinical / legal (Q7–Q9) |

## M. Dependency graph (derived from the repository)

```
[0.5 Harden & close loop] ──────────────────────────────────────────────┐
   status-transition RPCs · immutable orders · thread without clinical    │ (unblocks real use; no schema redesign)
   content · URL check · visible results · error states                   │
        │                                                                 ▼
[1 Facility structure & roles] ── departments, service points, wards, beds as data; staff↔unit; presets in sync
        │
        ▼
[2 Encounter] (evolve patients) ── type, unit, attending staff, start/end, tz timestamps
        │                                   │
        ▼                                   ▼
[3 Clinical-document framework]      [4 Patient-level record on clients]
   author id, sign, addenda,            allergies, problems, active meds,
   read functions + read audit          identity guard, MRN, merge
        │                                   │
        └──────────────┬────────────────────┘
                       ▼
[5 Catalogues & terminology] ── lab tests, imaging procedures, ICD-10 (after Q8), medication = products
                       │
                       ▼
[6 Orders · results · review] ── per-line orders, results with units/ranges/flags, release, doctor review/ack
        │                    │                         │
        ▼                    ▼                         ▼
[7 Pharmacy → stock]   [8 Notifications & tasks]   [9 Documents & templates]
 dispense lines →       needs A49 + job table;       private bucket, rendered PDFs,
 stock ledger           critical results need Q7     versions; DICOM reference
        │                    │                         │
        └─────────┬──────────┴───────────┬─────────────┘
                  ▼                      ▼
        [10 Appointments for hospital]  [11 Admission · wards · beds · MAR · discharge summary]
                  │                      │
                  └──────────┬───────────┘
                             ▼
     [12 Referrals · procedures/consent] → [13 Chronic & preventive] → [14 Analytics] → [15 FHIR exchange · PACS]
```

Notes on why this order differs from a naive "module by module" sequence:

- **Facility structure comes before encounters.** An encounter needs a service point and department to queue
  against, and today those are free text.
- **The document framework precedes orders.** Orders, results and reports all need signing, authorship and read
  audit. Building orders first would mean retrofitting them.
- **The patient-level record (allergies) is independent of orders and needed by both doctor and pharmacy safety
  checks.** It can run in parallel with step 3.
- **Notifications are gated by an operational fix (A49), not by code.**

## N. Recommended implementation sequence

| Phase | Scope | Exit criteria |
|---|---|---|
| **0.5 Harden and close the loop** | (1) revoke UPDATE on clinical tables from `authenticated`; add RPCs `record_triage`, `complete_lab_request`, `complete_imaging_request`, `discharge_visit` (role + state checks, atomic, unique result per request); (2) prescriptions, tests and scans immutable after creation; (3) `patient_messages` carries no diagnosis or result content (or reads scoped by `message_type`); (4) `report_url` https-only (CHECK + UI); (5) Doctor screen shows the visit's lab results and imaging reports, with explicit error states (N2, N8); (6) the visit leaves `at_lab` when its orders are done, **per the clinical lead's answer to Q16**; an `admitted` visit can be discharged; (7) remove the dead Doctor Name field; Triage search cannot reopen closed visits; `reg_no` unique; (8) regression tests from probes P1–P9 | Probes P1–P9 inverted and passing; manual plan in Phase-0 style |
| **1 Facility structure and roles** | departments, service points, wards, beds tables (per business; branches stay `businesses`); staff ↔ unit; Pharmacist and Radiographer for hospitals; JS↔SQL preset parity test; Reception departments from data | No hard-coded department list |
| **2 Encounter** | rename (Q11); encounter type; unit; attending staff id; timestamptz | All screens and RPCs on `encounters` |
| **3 Clinical documents** | author staff id, signed_at, addenda; read RPCs logging to an access log; Owner audit screen | Signed notes immutable; reads audited |
| **4 Patient-level record** | allergies, problems, active medications on the client; identity-field guard (N18); MRN; duplicate review and merge | Allergy shown from patient level, never from a silent fetch |
| **5 Catalogues** | lab test, imaging procedure, diagnosis code tables; medications from `products` | No free-text test or scan names |
| **6 Orders / results / review** | per-line orders; results with units, ranges and flags; release; doctor acknowledgement; results queue | Every result reviewed or listed as unreviewed |
| **7 Pharmacy to stock** | dispense lines with quantity → stock ledger; partial and unavailable outcomes | Stock reconciles with dispensing |
| **8 Notifications and tasks** | after A49: job table with retries; tasks, work queues; critical-result escalation (after Q7) | Escalation fires and retries |
| **9 Documents** | private bucket, rendered PDFs, template versions with approver; imaging uploads | Reprint returns the stored copy |
| **10 Appointments** | enable for hospitals; check-in creates an encounter | — |
| **11 Inpatient** | admission, bed state, MAR, discharge summary (content after Q7) | — |
| **12–15** | referrals and procedures; chronic and preventive; analytics; FHIR and PACS | Per specification §15 |

Each phase starts with its own brief (purpose, workflow, data, behaviour, configuration, UI, integration, acceptance)
and an owner review, as the first audit recommended. Each migration follows the house rules: header,
PGlite tests, rehearsal, owner approval, live probe.

## O. Migration risks

- **Ordering against the deployed app.** RPC-only writes (0.5) and the rename (2) break the screens live at the moment
  of migration. Use the Phase 0 order: compatible migration → deploy → tightening migration.
- **Live data has not been re-read since 2026-11-17.** If a hospital has started using the system, backfills (encounter
  rename, per-line orders from jsonb) carry real records. Re-read counts first.
- **The `clients` table is shared with POS, debts, appointments and consultation forms.** Identity guards (N18) must
  apply only to hospital businesses, or retail Cashiers lose the ability to edit customers.
- **`laboratory` businesses share `lab_requests` and `lab_results`.** Order and result redesign changes them too.
- **Migration-ledger drift (CODE_AUDIT A3).** Status headers must be checked against the live ledger. The
  shared-clients migration's "NOT YET APPLIED" header is one to verify.
- **The 3 test clients at pharmacies** with hospital visits block their deletion and will travel through every backfill.
- **Rollback of `NO ACTION` → any later FK change must keep history protected.**

## P. Regression risks

| Change | What could regress | Guard |
|---|---|---|
| `permissions.js` presets and ROLE_LIST | Staff invite options, navigation for every business type | `permissions.test.js` + the new parity test |
| `clients` guards | POS customer edits, client import and bulk edit, debts | Clients test suite (8 files) + PGlite `test/clients` |
| `delete_clients` (re-created in each migration that adds a reason) | Bulk delete for all businesses | `test/clients` |
| Revoking UPDATE on `patients` | The old-screen insert path and `clients_refresh_patients` (runs as definer: OK) | `hospitalIdentityWorkflow.db.test.js` |
| Stock deduction on dispense | Stock ledger invariants, POS stock limits | `test/stock-*`, Stock-Ledger tests |
| `services/supabase.js` helper removal | Any other importer of the six helpers | grep before removal; lint:undef |
| Encounter rename | All six screens, three RPCs, audit trigger table list, `delete_clients` reason | Full hospital DB + unit suites |

## Q. Questions requiring human / clinical approval

Carried over from the first audit (still open): **Q1** specification §4.1–4.3 content · **Q2** (decided:
`clients`) · **Q3** meaning of "patient wallet" (excluded) · **Q4** do clinics join the Hospital Model; does
`laboratory` keep the lab bench · **Q5** appointments for hospitals now or later · **Q6** hospital billing and
insurance claims in scope · **Q7** triage scale, critical-result thresholds, care-plan and discharge-summary content
(clinical lead) · **Q8** ICD-10 vs ICD-11; SNOMED CT licensing · **Q9** NDPA lawful basis, consent, retention (legal)
· **Q10** sub-daily scheduling (A49, hosting cost).

New:

| # | Question | Who | Blocks |
|---|---|---|---|
| Q11 | Rename `patients` → `encounters` now (recommended) or keep the name | Owner | Phase 2 |
| Q12 | Should clinical access stop, become read-only or continue when a hospital's subscription lapses? | Owner (with clinical/legal) | Phase 0.5/1 |
| Q13 | May a parent-business owner read branch hospitals' clinical records? May platform staff read clinical data, and under what audit (break-glass)? | Owner, privacy | Phase 0.5/3 |
| Q14 | Must a clinician work at more than one facility or branch? (`staff_email_lower_key` forbids it today) | Owner | Phase 1 |
| Q15 | Offline scope for clinical work, if any | Owner, clinical | Phase 1 design |
| Q16 | After lab or imaging results, does the visit return to the doctor's queue, go to a "results to review" list, or close? Who may close a visit? | **Clinical lead** | Phase 0.5 (N1, N2) |
| Q17 | Who may see the diagnosis: Reception? Pharmacy (for dispensing safety)? Lab and imaging (clinical info)? | Clinical lead, privacy | Phase 0.5 (N5) |
| Q18 | How is a released lab result corrected (amended result with reason; who may)? | Clinical lead | Phase 6 |
| Q19 | Remove the 3 test clients and visits at pharmacies? | Owner | Data hygiene |

## R. Files likely to be modified, per phase

| Phase | Files |
|---|---|
| 0.5 | new `supabase/migrations/carehub_2027xxxx_hospital_transitions.sql` (+ a later tightening migration); `apps/carefind/src/test/hospital/hospitalFixture.js`, new `hospitalTransitions.db.test.js`; `apps/carehub/src/modules/hospital/repositories/index.js` (+ test); `modules/hospital/services/index.js` (+ test: new staff messages); `pages/dashboard/hospital/{Triage,Doctor,Lab,Imaging,RxInbox,Reception}.jsx`; `services/supabase.js` (remove `addTriage`, `updatePatient`, `addLabResult`, `updateLabRequest`, `updateImagingRequest`; keep reads); `docs/architecture/Hospital-Phase-0.5.md`; `planning/CODE_AUDIT.md` |
| 1 | migration `…_hospital_facility_structure.sql`; `lib/permissions.js` (ROLE_LIST hospital, presets); SQL `hospital_clinical_modules` (same migration); `lib/permissions.test.js` + parity test; `modules/staff/*` (unit assignment); `Reception.jsx` (departments); new `modules/hospital/` facility settings UI or a Settings tab (`modules/settings/*`) |
| 2 | migration `…_hospital_encounters.sql` (rename, compatibility view, re-create the 3 RPCs and both triggers' table lists, `delete_clients`); all six screens; repository and services; `services/supabase.js` `getPatients/getTriage/getPrescriptions/getPatientMessages`; all `test/hospital/*` |
| 3 | migration `…_clinical_documents.sql` (signing, addenda, `clinical_access_log`, read RPCs); `Doctor.jsx`, `Triage.jsx`; new Owner audit view under `modules/hospital/` or `modules/audit/` |
| 4 | migration `…_patient_clinical_record.sql` (allergies, problems, identity guard, MRN); `modules/clients/*` (hospital-only fields and guard behaviour); Reception, Triage, Doctor, RxInbox |
| 5 | migration `…_clinical_catalogues.sql`; Lab, Imaging, Doctor (pickers); settings UI for catalogues |
| 6 | migration `…_orders_results.sql` (per-line orders, results, review); Doctor (results panel, acknowledge), Lab, Imaging; repository |
| 7 | migration `…_dispense_stock.sql` (via existing stock-ledger functions); RxInbox; `docs/architecture/Stock-Ledger.md` |
| 8 | migration for job and task tables; `apps/carehub/api/_handlers/cron-handler.js`; `packages/shared-notifications`; `packages/shared-email` templates |
| 9 | storage bucket migration (private, policies); `services/supabase.js` `sbUpload/sbSignUrl` callers; new `api/_handlers` PDF renderer; Imaging, Lab |
| 10 | `lib/permissions.js` (appointments gate); `modules/appointments/*`; encounter check-in RPC |
| 11+ | new modules under `modules/hospital/` (inpatient, referrals, registers, analytics) and migrations |

## S. Proposed sequence of implementation prompts

Each prompt is one reviewable change: a migration with PGlite tests and an app change. Each stops before applying to
production, for owner approval. Prompts 2 and 4 need answers to the listed questions first.

1. **Phase 0.5a: server-side transitions and immutable orders.** "Add `record_triage`, `complete_lab_request`,
   `complete_imaging_request` RPCs (role + state checks, atomic, one result per request, actor from session); make
   prescriptions, lab tests and imaging scan fields immutable to fulfilling roles; https-only `report_url`; unique
   `(business_id, reg_no)`. Turn audit probes P1, P2, P5–P9 into failing-then-passing PGlite tests. Do not yet revoke
   table UPDATE (the deployed screens still use it)."
2. **Phase 0.5b: close the loop** (needs Q16, Q17). "Implement the approved post-results transition and a
   `discharge_visit` RPC for admitted/referred/transferred visits; strip clinical content from `patient_messages` per
   Q17; switch Triage, Lab, Imaging to the new RPCs; show lab results and imaging reports on the Doctor screen; replace
   the empty catches with error states; remove the dead Doctor Name field; stop Triage search reopening closed visits;
   component tests for the six screens."
3. **Phase 0.5c: tighten.** "After 0.5b is deployed: revoke UPDATE on the clinical tables from `authenticated`;
   remove the obsolete `services/supabase.js` write helpers; JS↔SQL role-preset parity test; Phase-0.5 architecture
   note and CODE_AUDIT entries."
4. **Phase 1: facility structure and roles** (needs Q14). "Departments, service points, wards and beds as per-business
   data; staff ↔ unit; Pharmacist and Radiographer presets for hospitals in both matrices; Reception reads departments
   from data."
5. **Phase 2: encounter** (needs Q11). "Rename `patients` → `encounters` (compatibility view, re-created RPCs and
   triggers), add type, unit, attending staff, timestamptz; move all screens."
6. **Phase 3: clinical documents and read audit.** "Author id, signing, addenda; clinical read RPCs writing a
   `clinical_access_log`; Owner audit screen" (needs Q13 for platform/parent access).
7. **Phase 4: patient-level record.** "Allergies, problems, active medications on the client; hospital-only identity
   guard; MRN; duplicate review and merge."
8. **Phase 5: catalogues** (needs Q8). "Lab test, imaging procedure and diagnosis-code catalogues; pickers in Doctor,
   Lab, Imaging."
9. **Phase 6: orders, results, review** (needs Q18). "Per-line orders; structured results; release; doctor
   acknowledgement queue."
10. **Phase 7: pharmacy to stock.** "Dispense lines through the stock ledger; partial and unavailable outcomes."
11. **Phase 8: notifications and tasks** (after A49, Q7, Q10). "Job table with retries; clinical tasks and work
    queues; critical-result escalation."
12. **Phase 9: documents.** "Private clinical bucket; rendered, versioned PDFs; imaging uploads."
13. **Phases 10–15**, one prompt each: hospital appointments; inpatient; referrals and procedures; chronic and
    preventive; analytics; FHIR and PACS.
