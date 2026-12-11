# Pharmacy Clinical Care

Status: phase **A1 released 2026-12-11** (this document). The database part,
`supabase/migrations/carehub_20270307_pharmacy_clinical_care.sql`, was applied with the owner's go-ahead (version
20261211194205) and probed live, rolled back, with every check as expected
(`scripts/db-tests/pharmacy-clinical-care-live-rollback-probe.sql`); then the app was pushed to `main`, which deploys
it. That order matters: the app's Clinical Care screens call functions the migration creates, and the Consultations
lists filter on its `status` column, so the app must never reach production before the migration.

Request: Platform Development Update, Part A (CareHub: Pharmacy Clinical Care Upgrade), items 1 to 10.
Related: [Hospital-Patient-and-Encounter-Foundation.md](Hospital-Patient-and-Encounter-Foundation.md) (the hospital's
own patient model, which this follows where it fits), [POS-Drafts-and-Held-Sale-Reliability.md](POS-Drafts-and-Held-Sale-Reliability.md)
(why every navigation remounts the page), CODE_AUDIT A106 (who may read clinical data at a pharmacy).

## 1. What was wrong (verified)

| Problem | Cause |
|---|---|
| Consultation information lost on leaving the form, switching page or losing the connection | The pharmacy form lived in React state inside a modal. Nothing reached the database until the final Save, and every navigation remounts the page (App.jsx keys `<Routes>` on `location.key`). |
| A completed consultation could be changed or deleted afterwards, unrecorded | `consultation_forms` had one `FOR ALL` policy for every member and no trigger; anon and authenticated held every privilege, TRUNCATE included. |
| No patient clinical profile, no Patient ID | Allergies and history were re-typed on every consultation and kept nowhere else. |
| Pharmacy consultation sat beside skincare under "Consultations" | One module for every vertical; no patient-centred view. |
| A blank signature pad saved a white image | The canvas is painted white, so `toDataURL()` was never empty. |
| Five unused helpers in `services/supabase.js` read and patched `consultation_forms` without the business scope | Left over from before the repository; nothing imported them. Removed (they would have mixed drafts into history or patched signed records). |

## 2. Part A, phased

Part A is large and its later items depend on the patient record and the draft model, so it is delivered in phases.
Each phase ships with its migration, tests and documentation, and leaves the module usable.

| Phase | Items | Content |
|---|---|---|
| **A1 (this)** | 1, 2, 3, 4 | Clinical Care module with its eight sections; Patient Records (search by name, phone, Patient ID; one permanent clinical profile; chronological history); the upgraded consultation form; automatic saving and draft recovery in the database; signing; addenda and corrections; Clinical Reports register with print/PDF. |
| A2 | 5, 6 | Vital Signs Monitoring (readings over time from consultations and stand-alone readings, trends and graphs, out-of-range flags); Follow-ups and Appointments (from the follow-up a consultation sets; upcoming, overdue, missed, completed; reminders). |
| A3 | 7 | Treatment programmes with per-session records: attending staff full name mandatory, flexible durations, statuses Scheduled / Completed / Missed / Delayed / Withheld / Cancelled, history never overwritten. |
| A4 | 8, 9 | Medication Management (history, start/stop/modify with reasons, reconciliation, ADRs linked to Pharmacovigilance, drug-related problems, interventions); Chronic Disease Management (care plans, targets, reviews). |
| A5 | 10 | Clinical reports by period, condition and service, with export; joins Part D's Save / Print / Share chooser and print preview. |

Until a section is built its tab says what it will hold and where the same information is recorded today
(`modules/clinical-care/sections.js`), never an empty page.

## 3. What A1 does

### Clinical Care (one module, eight sections)

- The main menu shows **Clinical Care** at pharmacies. It is the existing `consultation` module (`lib/permissions.js`,
  `labelByType: { pharmacy: 'Clinical Care' }`), so every role and custom role that had Consultations has Clinical
  Care; no permission was widened or renamed. Other verticals keep **Consultations** unchanged.
- Sections are tabs under `/dashboard/consultation/<section>`: `patients`, `new`, `vitals`, `follow-ups`,
  `treatments`, `medications`, `chronic`, `reports`. WAI-ARIA tabs: arrow keys, Home and End; the tab strip scrolls
  sideways on a phone. `/dashboard/consultation?client=<id>` (Clients → New Consultation) opens a new consultation for
  that client.

### Patient Records

- Search by name, phone number or Patient ID (`PT-00012`, `pt12` and `12` all find PT-00012). Merged duplicates are
  never offered. Search terms are cleaned of PostgREST filter characters.
- **One identity per patient:** the patient is the business's client; the database already refuses a second client
  with the same phone number (`clients_phone_unique_per_business`). Adding a new patient shows people already
  registered under a similar name or the same phone first ("Already registered? Use the existing record").
- **Patient ID and clinical profile** (`pharmacy_patient_profiles`, one row per client, primary key `client_id`):
  assigned when the first consultation is signed, when the profile is first saved, or with **Assign Patient ID**.
  Not on merely opening a record: a profile keeps the client from being deleted (`delete_clients` reason `clinical`),
  which an accidental view should not cause.
- The record shows demographics, **allergies first** (red when recorded, green for "no known allergies", amber when
  not recorded yet), the clinical profile (blood group, conditions, surgical history, notes; edited through
  `update_pharmacy_patient_profile`, audited by field name only), and every consultation newest first. The
  pharmacist's own drafts for the patient appear marked **Your draft** and open in the editor.

### The consultation form

Types (several may be chosen; the sections follow the choice): Acute symptoms / minor ailment, OTC product request,
Medication therapy review, Chronic disease review, Other pharmacy service. The stored keys of older consultations are
kept (`new_symptom_otc` remains the acute key), so old records read and print unchanged.

Sections: type and date; patient information (with sex, height and BMI); presenting complaint and red flags; current
medications (indication, start date, adherence) and medication-related problems; interactions; chronic disease review
(conditions, control, readings, adherence, lifestyle, plan); medical and surgical history; allergies (or no known
allergies); pregnancy and breastfeeding (not asked when the patient is recorded male); vital signs (with respiratory
rate and SpO2); assessment and plan (recommendation, products recommended or dispensed, treatment or procedure
provided, counselling, referral to whom and why, follow-up date and plan); charges and dispensing; consent with the
patient's signature; pharmacist with licence number and signature. A new consultation is filled from the patient's
record and profile; nothing typed is overwritten.

### Automatic saving and draft recovery (item 4)

The form saves itself. There is no Save button to forget; **Save now** only sends what is pending at once.

| Layer | What it does |
|---|---|
| Database draft (the record) | `save_consultation_draft` creates the draft with an id chosen by the app the moment the patient is chosen, so a retried or replayed save never creates a second draft. Each save carries the revision the screen last saw. |
| Device copy (the safety net) | `services/deviceBackup.js`: written on every change, before the save is attempted; removed once the database holds the same content. Scoped `business:staff|owner`, seven-day expiry, every storage access guarded. |
| Autosave hook | `useConsultationAutosave.js`: saves after typing pauses (1.2 s), one save at a time with the latest content; offline → retried every 15 s and the moment the browser is back online; tab hidden (phones) and leaving the screen send what is pending; closing or reloading with unsaved changes asks the browser to confirm. |

Statuses shown at all times (`SaveStatus`, announced politely to screen readers): Draft, Unsaved changes, Saving…,
Saved (with the time), Offline: kept on this device, Not saved (with the reason and Try again), Changed elsewhere,
Completed.

Returning: New Consultation reopens the draft that was open ("Picked up where you left off"). Opening a draft compares
the database draft with the device copy (`reconcileDraft`):

- nothing newer on the device → the database draft;
- a device copy made on the current revision → the device copy, saved at once ("Changes kept on this device were restored");
- a device copy made on an older revision (the draft was saved from another tab or device meanwhile) → **Changed
  elsewhere**: the pharmacist's version stays on screen and on the device, nothing is saved, and they choose
  **Load the saved version** or **Keep my version** (an explicit overwrite);
- a draft created offline and never saved → the device copy, saved when the connection returns.

**Your drafts** lists the pharmacist's drafts from the database (any device) and those only on this device, with
Resume and Discard (confirmed). Drafts are private to their author; nobody else can see, change or discard them.
A deliberate sign-out removes the device copies, and asks first if one holds changes that never reached the database;
a forced sign-out (expired session) keeps them, as it keeps unsent field reports.

### Completing and signing

**Complete and sign** first says what is missing (type, pharmacist name, licence number, patient consent; the database
checks the same, `CONSULT_INCOMPLETE`), then asks for confirmation. On confirm: the latest content is saved; if the
consultation is charged, **one sale** is recorded through the POS sale path, fail-loud (never queued offline), with
`dispense_ref = 'CONSULT-' + consultation id`, so a retry finds the same sale instead of charging twice; the sale is
written onto the draft before signing, and from then on its products and charge are locked on the form; then
`sign_consultation_form(id, revision, sale)` signs exactly the revision on screen, stamps the signer from the account,
creates or updates the patient's profile (never erasing a recorded allergy) and writes one audit entry. The pharmacist
lands on the patient's record with the signed consultation open.

A signed consultation cannot be changed or deleted by anyone through the API. What was missed or wrong is added as an
**addendum** or a **correction** (a correction needs a reason), stored append-only with the author and time, shown and
printed after the record.

### Clinical Reports (first part)

Every completed consultation of the business: search by patient name, filter by consultation type
(`data->type_of_consultation->selected` contains it) and date, totals, and the detail with Print / PDF. The print-out
now carries the Patient ID, the new fields, who signed and when, and the addenda after the signed record.

## 4. Data model (carehub_20270307)

The migration header is the reference (policies, guard rules, error codes, rollback, probe). In short:
`consultation_forms` gains `status` ('draft' | 'signed'), `revision`, author and signer columns; the 8 existing rows
became signed. A plain insert with no status (the skincare form) is still a completed form, signer stamped by the
database, so that workflow is unchanged. New: `pharmacy_patient_profiles`, `consultation_form_amendments`,
`save_consultation_draft`, `sign_consultation_form`, `amend_consultation_form`, `ensure_pharmacy_patient_profile`,
`update_pharmacy_patient_profile`; `delete_clients` keeps a client with a clinical profile (`clinical`).

## 5. Security

- **Narrows access only.** Before: any member could rewrite or delete any consultation, unrecorded. After: signed
  records are fixed; drafts are private to their author; author and signer are stamped from the signed-in account,
  never taken from the request; anon has nothing on the new and changed tables; TRUNCATE, REFERENCES and TRIGGER
  revoked from authenticated on `consultation_forms`.
- **Who reads clinical data is unchanged:** every member of the business, as before. A pharmacy has no clinical role
  model in the database (the hospital has `hospital_my_access`). CODE_AUDIT A106 records this with a proposal; this
  phase does not widen it.
- **Device copies hold patient data.** Scoped per person, seven-day expiry, removed on deliberate sign-out. A forced
  sign-out keeps them so unsaved work survives an expired session; another person signing in on the device never
  sees them (different scope).
- **Print window:** signatures are now written into the print-out only when they are PNG or JPEG data URLs (they are
  stored in the record's data, which its author can write), and the business logo URL is escaped. The print window
  shares the app's origin, so an injected attribute there would run with the user's session.
- **Money:** the dispense sale is never queued offline and has a deterministic reference (one sale per consultation).
- **Audit:** signing, amending and profile changes each write `audit_log` (profile changes by field name only, as the
  audit trail is readable more widely than clinical values should be).

## 6. Files

| Area | Files |
|---|---|
| Module | `modules/clinical-care/ClinicalCare.jsx`, `sections.js`, `PatientRecords.jsx`, `NewConsultation.jsx`, `useConsultationAutosave.js` |
| Components | `components/ConsultationEditor.jsx`, `ConsultationDetailModal.jsx`, `PatientSearch.jsx`, `SaveStatus.jsx`, `RouteNotice.jsx` |
| Services (pure) | `services/consultationForm.js` (form model, signing rules, errors), `services/autosave.js` (statuses, error classes, reconciliation), `services/deviceBackup.js` |
| Repositories | `modules/clinical-care/repositories` (patients and profiles), `modules/consultation/repositories` (drafts, signing, amendments; history reads signed records only) |
| Shared with Consultations | `consultation/PharmacyForm.jsx` (controlled form), `ConsultationRegister.jsx` (list), `ConsultationDetailParts.jsx` (detail), `consultationPrint.js`, `SignaturePad.jsx` (controlled value) |
| Wiring | `lib/permissions.js` (label, active state), `pages/dashboard/BusinessDashboard.jsx` (routes), `App.jsx` (sign-out), `clients/components/ClientDeleteModal.jsx` (`clinical` reason) |

Messages that must survive a navigation (completed, discarded, picked up) travel in the router's state
(`RouteNotice`), because the dashboard remounts on every navigation and a toast raised just before it would be lost.

## 7. Tests

| Suite | What it pins |
|---|---|
| `apps/carefind/src/test/clinical-care/pharmacyClinicalCare.db.test.js` (32, PGlite, live table shapes) | legacy rows signed; signed rows fixed; skincare insert stamped; drafts private, revisions, conflict, replay, keep-mine, discard, 2 MB cap; signing requirements, revision, stamps, foreign sale; profile numbering, baseline merge, allergy never erased; amendments append-only; `delete_clients` keeps `clinical`; idempotent re-run. Ten mutations of the migration, all caught. |
| `clinical-care/__tests__/services.test.js` (23) | form model, prefill, sections, BMI, signing rules, charge lines, payload round trip, error messages, statuses, error classes, reconciliation, device copies (scope, TTL, sign-out, full storage) |
| `clinical-care/__tests__/useConsultationAutosave.test.jsx` (10) | first save on choosing the patient, debounce, one save at a time, offline retry and online event, conflict and keep-mine, refused save, unmount, beforeunload, hidden tab, completed. Mutation-checked (always-overwrite, no unmount flush, no hidden-tab flush). |
| `clinical-care/__tests__/ClinicalCare.test.jsx` (16) | tabs and keyboard, deep link, typing saves and Close, reopen and restore, Back does not bounce into the open draft, conflict and Load the saved version, missing fields, signing, one sale reused on retry, discard, drafts list, Patient ID search, allergies, history, addendum, correction reason, Assign Patient ID, profile validation. Mutation-checked (random dispense ref, no save before signing, no missing-field check, no Back check). |
| `clinical-care/__tests__/patientRepository.test.js` (7), consultation repository (+service filter), print (+5), permissions (+2) | search and Patient ID, writes through functions only; type filter; new print fields, signer, addenda, signature and logo hardening; Clinical Care label and active state |
| `scripts/db-tests/pharmacy-clinical-care-live-rollback-probe.sql` (live, rolled back; run 2026-12-11) | 28 checks on the live database as two members of the QA test pharmacy and as anon: revisions, replay, conflict, draft privacy, signing requirements and stale revision, Patient ID and profile merge, signed row unchangeable by author and owner, amendments, the deployed app's plain insert, `delete_clients` keeping the patient, anon refused. Results are in the script's header; nothing was kept. |

Full CareHub suite on the released commit: 456 files, 4,725 tests, all passing (before this work: 452 files, 4,658).

### Manual test plan (after the migration is applied, on the QA test pharmacy)

1. Menu shows Clinical Care; a skincare business still shows Consultations.
2. New Consultation → search a patient → type a few fields → the status goes Unsaved changes → Saved. Reload the page:
   the same draft reopens with everything typed. Switch to Patient Records and back: it reopens.
3. Turn the network off (devtools), keep typing: Offline: kept on this device. Close the tab, reopen, network still
   off: the draft opens from the device. Network on: Saved.
4. Open the same draft in two tabs; type in one, then in the other: Changed elsewhere; try both choices.
5. Complete with consent off: the missing items are listed. Complete properly with a fee product: one sale appears in
   POS Recent; the patient record shows the signed consultation and a Patient ID; print shows the signer.
6. Add an addendum and a correction (reason required); print shows them after the record.
7. As another staff member: the first pharmacist's draft is not listed; the signed consultation is visible, not editable.
8. Phone width: tabs scroll, the editor's action bar wraps, the record's details stack.

## 8. Rollback

Roll the app back first (its screens need the functions), then follow the migration header's ROLLBACK section.
Drafts are unfinished clinical work: decide with the pharmacies before dropping them.
