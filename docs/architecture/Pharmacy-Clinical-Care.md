# Pharmacy Clinical Care

Status: phase **A1 released 2026-12-11**; phase **A2 released 2026-12-12**; phase **A3 released 2026-12-13**
(§10); the linking gaps of A3 and A4.2 closed 2026-12-18, app only (§14). A2 (§9: migration
`carehub_20270309_pharmacy_vitals_follow_ups` applied with the owner's go-ahead as version 20261212074012, probed live
and rolled back, then the app pushed). A1's database part,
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
| **A1 (released 2026-12-11)** | 1, 2, 3, 4 | Clinical Care module with its eight sections; Patient Records (search by name, phone, Patient ID; one permanent clinical profile; chronological history); the upgraded consultation form; automatic saving and draft recovery in the database; signing; addenda and corrections; Clinical Reports register with print/PDF. |
| **A2 (released 2026-12-12, §9)** | 5, 6 | Vital Signs Monitoring (readings over time from consultations, follow-ups and stand-alone monitoring visits; trends and graphs; out-of-range flags); Follow-ups and Appointments (from the follow-up a consultation sets or scheduled directly; upcoming, overdue, missed, completed; attendance, findings, progress, outcome; the next follow-up in the same step; reminders in the app). |
| **A3 (released 2026-12-13, §10)** | 7 | Treatment programmes with per-session records: attending staff full name mandatory, flexible durations, statuses Scheduled / Completed / Missed / Delayed / Withheld / Cancelled, history never overwritten. |
| A4 (§11; A4.1 and A4.2 released 2026-12-14) | 8, 9 | Medication Management (history, start/stop/modify with reasons, reconciliation, ADRs linked to Pharmacovigilance, drug-related problems, interventions); Chronic Disease Management (care plans, targets, reviews). |
| A5 (§12; A5.1 released 2026-12-14) | 10 | A5.1: the patient's clinical report (whole history, chosen parts or a period) and the shared preview with Print, Save PDF and Share (Part D). A5.2: clinical reports by period, condition and service, with export. |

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

## 9. Phase A2: Vital Signs Monitoring, Follow-ups and Appointments (items 5 and 6)

Status: **released 2026-12-12.** In this order, because the Vital Signs and Follow-ups screens call functions the
migration creates, and the consultation form sends vital-sign and follow-up fields that only the A2
`sign_consultation_form` checks and records:

1. A read-only pre-flight on the live database: the two functions the migration redefines were unchanged since it was
   written (md5 in its header), and none of its tables or functions existed.
2. `supabase/migrations/carehub_20270309_pharmacy_vitals_follow_ups.sql` applied with the owner's go-ahead, as
   version 20261212074012.
3. Verified: all 23 function bodies on the live database identical to the file (md5 of each body, compared with the
   same file applied in PGlite); execute rights, policies, triggers and row-level security as written. The backfill
   made the 2 follow-ups the signed consultations set (due 2026-12-05 and 2026-12-09, both now overdue) and 2
   consultation sessions (blood pressure 108/62, pulse and temperature; "First: Before Quantum: 193/109" left as
   text), with no Patient ID and no audit rows.
4. The rolled-back live probe (`scripts/db-tests/pharmacy-vitals-follow-ups-live-rollback-probe.sql`): 35 checks as
   the QA pharmacy's owner, an outsider and anon, every one as expected; afterwards nothing was kept.
5. The app pushed to `main`, which deploys it.

The plan was written here before implementation (2026-12-11). This section is now the record, corrected where the
build differs from the plan.

### What was found (read 2026-12-11)

| Finding | Consequence for A2 |
|---|---|
| Consultation vital signs are free text in `consultation_forms.data.vitals` (live: "108/62", "RBS: 84", "First: Before Quantum: 193/109"); weight and height in `client_info`. | Nothing can be trended or flagged. New readings must be numbers with units; old text is shown as written, never guessed. |
| The follow-up a consultation sets is only `data.assessment.followup_date` (two live: 2026-12-05 and 2026-12-09, both past). | Nobody is reminded; no attendance or outcome can be recorded. |
| The hospital has `follow_ups` and `triage_observations`, but both hang off `encounters` and are read through `hospital_can` (hospital roles). | Not usable for pharmacy patients (clients without encounters). A2 mirrors the hospital's split instead: a clinical follow-up plan of its own, separate from paid bookings. |
| `appointments` is the shared booking table (CareFind online bookings, fees, Paystack, wallet release, time slots). Its Confirm and Complete in CareHub fail in production: `confirm_appointment` writes `confirmed_at` and `complete_appointment_and_release` reads `amount`, neither column exists (carehub_20260828 was only partly applied); the app's fallback PATCH sends `confirmed_at` or `completed_at`, which do not exist either. Verified with a rolled-back probe on the QA pharmacy (42703 for both). | A2 does not build on that path. Recorded as CODE_AUDIT A108 for its own fix (it touches the wallet release). |
| Pharmacy clients can be merged only by the hospital duplicate flow; `delete_clients` keeps a client with consultations or a clinical profile. | New clinical rows reference the client. Recording readings or a follow-up assigns the Patient ID (as signing does), and `delete_clients` counts the new tables as `clinical`, so a patient with readings or follow-ups is never deleted. |

### What A2 does

**Vital Signs tab (item 5).** A patient who comes only to have a measurement checked is recorded here, without a
consultation.

- **Find the patient** by name, phone or Patient ID, or open one from **Recent monitoring visits** (the business's
  latest 20). With none yet, the screen says so and how to start.
- **The patient's page:** name, Patient ID, age and sex, then a tile for the latest value of each measure. A tile shows
  the value with its unit, its flag (an icon and a word, never colour alone), the change since the previous reading,
  and when it was taken. For a patient recorded as under 18 the page says adult ranges are not applied, and blood
  pressure, pulse, respiratory rate and BMI carry no flag.
- **Trends:** choosing a tile (a toggle button, `aria-pressed`) shows that measure as a line chart over 3 months,
  12 months or all of it.
  - Blood pressure is two lines, systolic and diastolic, with a legend.
  - Dashed reference lines mark the flag thresholds, each labelled with its number. Glucose lines follow the contexts
    in the series ("Fasting high 7" and "Random high 11.1" when both are present), so a line never disagrees with a flag.
  - There is a point on every reading, with a crosshair and tooltip on pointer and on keyboard: focus the chart, then
    use the arrow keys, Home and End; the reading is announced.
  - **Table view**, under the chart, lists every reading in the period: the accessible alternative to the chart.
- **All visits:** every session newest first, 20 at a time. Each shows its source (Reading, Consultation or
  Follow-up), who recorded it, and the notes; a consultation's session opens that consultation.
- **Entered in error?** marks one reading as entered in error. A reason is required (up to 500 characters). The
  reading stays in the history, struck through, with who marked it and when, and leaves the trends.
- **Record readings** (also reached from the patient record; `?record=1` opens the form):
  - Common measures come first: blood pressure, glucose with its unit and context, weight, height, pulse,
    temperature, respiratory rate and oxygen saturation. **More** adds waist, HbA1c, cholesterol and a named "other"
    measurement.
  - Date and time default to now; they may not be in the future (10 minutes of clock difference allowed) or before
    2000. Notes take up to 2,000 characters.
  - BMI is previewed from the weight and either the height typed or the latest recorded. It is always calculated,
    never typed.
  - An impossible value is named beside its field once the field is left, and every one at once on Save. Nothing is
    sent until they are corrected.
  - The session id is chosen when the form opens, so a retried save never records twice. The same id sent with
    other values is refused (`VITALS_CONFLICT`).
- **Measures and flags.** Ranges are plausible limits, not normal ranges. They are kept in two places, MEASURES in
  `services/vitals.js` and the migration's catalogue, and a database test compares the two at every boundary. Flags
  use adult reference ranges: ISH 2020 for blood pressure; WHO for glucose and BMI; common clinical ranges for pulse,
  temperature, respiratory rate and SpO2; the usual cut-offs for HbA1c, cholesterol and waist (by sex). They inform;
  they do not diagnose.

**Consultations.**

- The Vital signs section uses the same entry fields (`components/VitalsEntry.jsx`): systolic and diastolic as
  numbers, and glucose with its unit and context.
- An impossible value stops Complete before anything is charged; the database refuses the same values
  (`CONSULT_INVALID`).
- "Follow-up: yes" needs the date, which may not be before the consultation date.
- Signing records the vital signs as a session linked to the consultation, and creates the follow-up, in the same
  transaction. The confirmation says when the follow-up is due.
- Text typed in the old free-text fields stays in the consultation as written, and is shown and printed unchanged. A
  note beside the fields says so.

**Follow-ups tab (item 6).**

- **What is due:** the tab opens with "N due today · M overdue" and a button to show the overdue ones.
- **Views**, each with its count: Upcoming, Overdue, Missed, Completed and Cancelled (`?view=`). A Term filter offers
  all, short-term (due within 30 days of scheduling) or long-term. Closed follow-ups from the last 90 days are listed;
  a patient's record shows all of theirs.
- **Overdue is derived, never stored:** a follow-up is overdue when it is still scheduled and its due date is before
  today's business date (`todayDate()`, in the business time zone, not the device's). It is therefore current on every
  device.
- **Each follow-up shows** the patient and Patient ID; when it is due ("Today", "In 3 days", "2 days overdue", or the
  date once more than 60 days off or closed); the time, reason, condition and linked consultation; how many times it was moved; and
  the outcome once closed. A call link (`tel:`) and a Patient record button are beside it.
- **Schedule** from the tab, from the patient record, or as part of recording an outcome:
  - The patient (searched, unless already given).
  - A due date, from quick intervals (1 and 2 weeks; 1, 3, 6 and 12 months) or typed, up to five years ahead, and an
    optional time.
  - A reason, an optional condition, and optionally one of that patient's signed consultations to link.
- **Record outcome** is one call and one transaction: the outcome, the readings and the next follow-up are saved
  together or not at all.
  - **Attended:** the attendance time, clinical findings, progress (improved, stable, worse or resolved) and outcome.
    Findings or outcome is required. Optionally it includes the readings taken at the visit, recorded as a session
    with source Follow-up, and the next follow-up, linked to this one so long-term care forms a chain.
  - **Did not attend:** offered only from the due date, with an optional note.
- **After an outcome:** a missed follow-up can still be recorded as attended (the patient came late), or the next one
  scheduled. Attended and cancelled are final.
- **Reschedule** (while scheduled) needs a different date and counts the moves. **Cancel** needs a reason.
- **Reminders** are in the app in this phase. Messages to patients (SMS, email) need their consent and a sending
  service, and are not part of this phase. Paid bookings stay in Appointments; showing clinical follow-ups in the
  booking calendar waits for A108.

**Patient record.** Two cards sit before Clinical history:

- **Vital signs:** the latest value of each measure with its flag, plus Trends and history, and Record readings.
- **Follow-ups:** the scheduled ones with when each is due, an "Earlier follow-ups (N)" toggle, and Schedule a
  follow-up (for this patient, without searching).

### Data model (carehub_20270309)

The migration header is the reference: policies, guard rules, error codes, rollback and probe. In short:

- **Tables:**
  - `pharmacy_vital_sessions`: patient, measured at, who recorded, notes, source `reading` | `consultation` |
    `follow_up`, and the consultation or follow-up it came from.
  - `pharmacy_vital_readings`: measure, value, `value2` (the diastolic), unit, glucose context, label, and the
    entered-in-error columns.
  - `pharmacy_follow_ups`: due date and time, reason, condition, linked consultation, `previous_follow_up_id`, status,
    reschedule count, the outcome columns, and who scheduled and who closed it.
- **Functions:** `record_vital_signs`, `void_vital_reading`, `schedule_pharmacy_follow_up`,
  `reschedule_pharmacy_follow_up`, `record_pharmacy_follow_up_outcome` and `cancel_pharmacy_follow_up`.
  `sign_consultation_form` is redefined with the A2 additions marked, and `delete_clients` with one changed line.
- **Errors**, which the app turns into words:
  - `VITALS_INVALID` (passes the database's own explanation through), `VITALS_CONFLICT`, `VITALS_REASON`,
    `VITALS_VOIDED`, `VITALS_NOT_FOUND`.
  - `FOLLOWUP_INVALID`, `FOLLOWUP_CONFLICT`, `FOLLOWUP_CLOSED`, `FOLLOWUP_NOT_DUE`, `FOLLOWUP_REASON`, `FOLLOWUP_LINK`,
    `FOLLOWUP_NOT_FOUND`.
  - `CLINICAL_PATIENT` and `CLINICAL_AUTH`.
- **Dates in the database:**
  - A due date may be from yesterday to five years ahead.
  - "Did not attend" is refused while the due date is after the database's tomorrow.
  - The day of slack exists because the database runs in UTC and the business in Lagos time. The app applies the
    strict rule on the business date.
- **Backfill** (idempotent): the follow-ups the signed pharmacy consultations set, plus their vital signs where the
  whole field is an unambiguous number. Glucose text without a unit is left as text. The backfill assigns no Patient
  ID (A1's rule).

### Security

- **Adds, narrows nothing.** The three new tables are readable by members of the patient's business, as signed
  consultations are; anon has nothing; platform admins are not given read access (as with patient profiles).
- **Writes go only through SECURITY DEFINER functions.** These need a signed-in member of the patient's business,
  refuse merged-away patients, and treat another business's record as not found. Who recorded, closed or voided is
  stamped from the account, never from the request.
- **Clinical rows cannot be rewritten.** Guard triggers refuse UPDATE and DELETE of sessions, of readings (apart from
  marking one entered in error) and of closed follow-ups, for every role, the table owner and service_role included.
  The internal helpers are not executable by API roles.
- **Who reads and records is unchanged** (A106): every member of the business. Any member may mark a reading entered
  in error; it is stamped, audited and shown, never hidden.
- **Audit:** every write function adds an `audit_log` row (`vitals.recorded`, `vitals.voided`, `follow_up.scheduled`,
  `follow_up.rescheduled`, `follow_up.attended`, `follow_up.missed`, `follow_up.cancelled`). The rows carry ids,
  dates, statuses and measure names only, never values or clinical text, because the audit trail is readable more
  widely than clinical values should be. The probe checks this.
- **Nothing is kept on the device.** If a save fails, the form stays open with what was typed, and the error says why.
- **No new exposure:** the call link uses the phone number members already see in Clients. No secrets are involved.
- **Known limits.** `service_role` (the server key, never in the app) keeps Supabase's default privileges on the new
  tables, as on every table; the guard triggers stop its UPDATE and DELETE, but TRUNCATE does not fire row triggers.
  The Supabase security advisor lists the six write functions as executable by signed-in users: by design, since
  each checks membership itself; the internal helpers are not executable by API roles and are not listed.

### Files

| Area | Files |
|---|---|
| Sections | `modules/clinical-care/VitalSigns.jsx`, `FollowUps.jsx`; wired in `ClinicalCare.jsx`, `sections.js`, `PatientRecords.jsx` |
| Components | `components/VitalsEntry.jsx` (entry fields, `FlagBadge`), `TrendChart.jsx`, `RecordVitalsModal.jsx`, `FollowUpItem.jsx` (item, view badge, the follow-up dialogs), `FollowUpForms.jsx` (schedule, outcome, reschedule, cancel), `PatientClinicalCards.jsx`; `ConsultationEditor.jsx` (checks before signing, follow-up message) |
| Services (pure) | `services/vitals.js` (catalogue, validation, flags, series, reference lines, units), `services/followUps.js` (dates, views, terms, labels, form rules, errors), `services/consultationForm.js` (`signingProblem`, follow-up date) |
| Repositories | `repositories/clinicalRecords.js` (vital signs and follow-ups; writes through the functions only) |
| Shared with Consultations | `consultation/PharmacyForm.jsx` (Vital signs section, required follow-up date), `ConsultationDetailParts.jsx` and `consultationPrint.js` (vitals text, old and new) |
| Database | `supabase/migrations/carehub_20270309_pharmacy_vitals_follow_ups.sql`, `scripts/db-tests/pharmacy-vitals-follow-ups-live-rollback-probe.sql` |

### Tests

| Suite | What it pins |
|---|---|
| `apps/carefind/src/test/clinical-care/pharmacyVitalsFollowUps.db.test.js` (22, PGlite, on top of carehub_20270307) | The catalogue at every boundary against `services/vitals.js`; recording, stamps, Patient ID, replay and conflict, times. Readings fixed for every role; void with reason, once. Follow-up schedule, reschedule, outcome with readings and next (atomic), missed only when due, closed final, links within the patient. Signing with vitals and follow-up, old text untouched. Backfill idempotent; `delete_clients`; RLS and anon. Audit without clinical text. Fifteen mutations of the migration, all caught. |
| `pharmacyClinicalCare.db.test.js` (32, unchanged) | Now shares its fixture with A2 (`clinicalCareHarness.js`). Still passes on top of A2's `sign_consultation_form`. |
| `clinical-care/__tests__/vitals.test.js` (42) | Catalogue, numbers, each reading, entry form, consultation vitals, flags at their boundaries (children, sex, glucose context, units), series and BMI, change since the previous reading, reference lines, times typed on the device, error words |
| `clinical-care/__tests__/followUps.test.js` (15) | Calendar days, intervals (month ends), views and terms, grouping and due today, due labels, form rules, error words, call links |
| `clinical-care/__tests__/clinicalRecordsRepository.test.js` (7) | Reads scoped to the business, pages, and writes only through the functions with the ids the form chose |
| `clinical-care/__tests__/services.test.js` (26, +3) | `signingProblem` mirrors `CONSULT_INVALID`, the follow-up date before the visit, old free text never checked |
| `clinical-care/__tests__/ClinicalCare.test.jsx` (30, +14) | Record readings (latest, flag, trend); refusals before sending; entered in error; chart read by keyboard; recent visits. Consultation BP entry and the follow-up message; signing blocked by an impossible vital or an early follow-up date, with nothing charged. Due today and overdue; outcome with readings and next; missed rules; reschedule and cancel; schedule by search with a linked consultation; load error and retry; patient record cards. Mutation-checked: no check before signing, no check in Record readings, "did not attend" always offered, errors never revealed on Save, a dead ArrowLeft. Each was caught. |
| `scripts/db-tests/pharmacy-vitals-follow-ups-live-rollback-probe.sql` (35 checks; live, rolled back; run 2026-12-12) | As the QA pharmacy's owner, an outsider and anon: recording, replay and conflict, impossible values and times, readings unchangeable, void with reason and once, Patient ID, schedule, replay, conflict, not-yet-due, reschedule, attended with readings and next, closed final, signing refused for an impossible vital and a missing follow-up date then signed with both recorded, `delete_clients` keeping the patient, audit without clinical text, outsider and anon refused. Every check as expected (also run first on PGlite with both migrations); nothing was kept. Results are in the script's header. |

Full CareHub suite on the A2 commit: 459 files, 4,806 tests, all passing (before A2: 456 files, 4,725). The build
passes. Lint adds no warnings. The screens were checked in a browser at 1,100 px and 390 px with fake data, with no
console errors.

### Manual test plan (after the migration is applied, on the QA test pharmacy)

1. Clinical Care → Vital Signs: with no visits, the empty state shows. Search a patient → Record readings → enter BP
   160/100, pulse 76, weight 80 and height 175 → BMI 26.1 previews → Save. The tiles show BP with "High", BMI with
   its band; the patient now has a Patient ID.
2. Enter pulse 760: the error shows beside Pulse on leaving the field; Save sends nothing.
3. Record a second visit a week earlier (change the date) → the BP chart shows two points; arrow keys move the
   tooltip; 3 months / 12 months / All change the period; Table view lists both.
4. Mark one reading Entered in error (reason required): it is struck through in All visits and leaves the chart.
5. New Consultation for the same patient: type BP 128/84 in the vital signs, Follow-up yes with no date → Complete
   lists the date as missing; a date before the visit is refused; a valid date → signs, and the message says when the
   follow-up is due. Vital Signs shows the consultation's session; it opens the consultation.
6. Follow-ups: the new follow-up is under Upcoming. Reschedule it (count 1). Record outcome → Attended with findings,
   a pulse reading and "In 1 month" next → Completed holds it; Upcoming holds the next; Vital Signs shows a Follow-up
   session.
7. A follow-up due in the future offers only Attended; once due, Did not attend; a missed one offers Record as
   attended. Cancel needs a reason.
8. Patient record: the Vital signs and Follow-ups cards show the same; Record readings opens the form on the Vital
   Signs tab for that patient.
9. Phone width: tiles and the chart fit, dialogs scroll, buttons wrap.

### Rollback

Roll the app back first: its screens call the functions, and its consultation form sends fields only A2 signing
checks. Then follow the migration header's ROLLBACK, which restores `sign_consultation_form` and `delete_clients` from
carehub_20270307 and drops the functions. Keep the three tables: they hold clinical records.

### Review of the build against the request

| Requirement (item 5) | Where |
|---|---|
| Dedicated section for monitoring visits without a consultation | Vital Signs tab, stand-alone sessions (source Reading) |
| BP, glucose, weight, height, BMI, pulse, temperature, respiratory rate, SpO2, other | Catalogue above; BMI calculated |
| Patient, measurement and value, date and time, attending staff, optional notes | Session and reading columns; staff stamped from the account |
| Previous readings, trends and graphs over time | Tiles, line chart, table view, All visits |
| Linked to the central clinical record | Client id, Patient ID assigned, consultation and follow-up links, patient record card |
| Saved in the database, not the browser | Every reading is written by `record_vital_signs` before the form closes |

| Requirement (item 6) | Where |
|---|---|
| Dates, times and reasons, linked to consultation, condition or treatment plan | Follow-up columns. The treatment-plan link came with A3: `programme_id`, one of the patient's programmes (§10). |
| Upcoming, overdue, missed, completed | The views (plus Cancelled) |
| Attendance, clinical findings, progress, outcomes | Record outcome |
| Further appointments; short- and long-term | Next follow-up in the same step; quick intervals; chain; Term filter |

## 10. Phase A3: Treatment and Procedures, repeated sessions (item 7)

Status: **released 2026-12-13.** In this order, because the app's Treatments screens call functions the migration
creates and the follow-up lists read its `programme_id` column:

1. A read-only pre-flight on the live database: the four functions the migration redefines (`delete_clients`,
   `guard_pharmacy_follow_up`, `pharmacy_follow_up_insert`, `record_pharmacy_follow_up_outcome`) were unchanged since
   A2, and none of the new objects existed.
2. `carehub_20270310_pharmacy_treatment_programmes` applied with the owner's go-ahead (version 20261213201550). All 20
   function bodies were identical to PGlite's (md5 of prosrc); execute rights, RLS, policies, triggers and the new
   column were as written.
3. The live rolled-back probe (`scripts/db-tests/pharmacy-treatments-live-rollback-probe.sql`): 32 checks, every
   one as expected, nothing kept.
4. The app pushed.

The plan below was written before the build and is kept as built; the differences are noted where they arose.

### What was found (read 2026-12-13)

| Finding | Consequence for A3 |
|---|---|
| Nothing records a course of treatment. A treatment given is a line of text in a consultation's Assessment and plan. | A programme and its sessions are new records of their own, linked to the patient, and optionally to the consultation that started them. |
| The hospital records procedures (`hospital_procedures` and its events, observations and consents), but they hang off encounters and are read through hospital roles, as A2 found for follow-ups. | Not usable for pharmacy patients. A3 follows A2's pattern instead: tables readable by members, written only through functions. |
| Staff are rows of `staff` (`full_name`, `role`, `status`), which every member of the business can read; the owner is `businesses.owner_name`. The signed-in person reaches Clinical Care as `staffId` and `staffName` (null for the owner). | The attending staff member is chosen from the business's active staff and its owner. The database takes the name from that row, never from the request. The person recording is stamped separately. |
| A2 promised the follow-up's link to a treatment plan with A3 (item 6). | `pharmacy_follow_ups` gains `programme_id`; scheduling a follow-up can name one of the patient's active programmes. |

### What A3 does

**Treatment and Procedures tab** (`/dashboard/consultation/treatments`). It opens on **Due today**: the sessions
planned for today or earlier and not yet recorded, across patients, longest waiting first, each with Record session.
Then **Active** and **Completed and discontinued** (the last 180 days; the patient's record holds all of them).
`?programme=<id>` opens a programme's page.

**Starting a programme (A).** Patient (searched, or fixed when started from their record); treatment or procedure;
medication, prescribed dose and route; the schedule; start date; duration; instructions; prescribed by (free text: it
may be a doctor outside the pharmacy); condition; and optionally one of the patient's completed consultations. Before
saving, the form shows how many sessions there will be, the first three and the last.

**Schedule (B), nothing hard-coded.**

- *Every N days*: Daily, Alternate days and Weekly as quick choices, or any number of days from 1 to 365, at up to six
  times a day (twice daily is two times). Or *arranged one session at a time*: only the first is planned, each later
  one when it is known (with an optional usual time).
- Duration: a number of sessions (1 to 1,000); an end date (every-N-days only; the sessions it allows are counted, at
  most 1,000); or **ongoing**, with no end.
- A finite every-N-days programme has every session planned when it is created. An ongoing one always has its next
  session planned: when it is recorded, the next is planned (after the last one, or from today if the last is long past).
- One schedule function in the database (`pharmacy_treatment_slots`) plans the sessions; `services/treatments.js`
  `planSlots` is the same rule for the preview, and the database test compares the two on nine schedules.

**Sessions (C).** Every attendance is its own record, linked to the programme and the patient. Recording closes a
planned session, once:

- **Completed** needs the tick "I confirm this treatment or procedure was actually performed on the patient" (the
  database refuses Completed without it), the date and time performed, the treatment or procedure performed, and **the
  staff member who attended**, chosen from the business's active staff and its owner. It defaults to the person signed
  in and can be changed for each session; the database stores the full name from the staff row (or the owner's name)
  as it was then. The designation defaults to their role and can be edited. Medication, prescribed dose and dose given,
  route and site start from the programme. Optional, behind one switch: instructions given to the patient,
  observations, patient response and progress, clinical notes and the staff signature (drawn, PNG). An adverse
  reaction needs its description.
- **Missed** and **Withheld** need the reason and are offered only from the planned date; either can plan a make-up
  session. Withheld can record who decided. **Delayed** needs the reason and the new date, and plans that session
  (shown as Rescheduled, linked to the one it replaces). **Cancelled** needs the reason.
- A recorded session never changes. Something to add or correct is a **note** beside it: an addendum, or a correction
  with its reason, shown with the author and time.

**The programme page (D).** Prescribed, completed, remaining, missed, delayed and withheld as figures, a progress bar,
the treatment, dose, route, schedule, duration, start, expected end, next session, prescriber, condition, who started
it, and (once closed) the outcome or the reason it was discontinued. It warns when planned sessions are overdue, and
when fewer sessions are planned than remain (after a missed one without a make-up), with **Plan a session**. Then
every session in order, with its status (in words and an icon), who attended, what was done, notes and actions; then
the programme history.

**Managing a programme (E).** Every change needs the revision the screen showed (another person's change in between is
refused, never overwritten), a reason, and is kept in the programme history with what it was and what it became.

- **Modify**: name, type, medication, dose, route, instructions, prescriber, condition and, for every-N-days
  programmes, how often and the times, from a chosen date. A new schedule cancels the sessions still planned ("Replaced
  by a programme change") and plans what remains on it; recorded sessions are untouched. The kind of schedule (every N
  days, or one at a time) is fixed; the total is changed by Extend. *(Differs from the plan, which had Modify change
  the total too: one place for it is clearer.)*
- **Extend**: more sessions, a later end date, or ongoing.
- **Discontinue** (reason) and **Record completion** (outcome) close the programme; sessions still planned are
  cancelled with "Programme discontinued" or "Programme completed", and the form says how many first. *(The plan said
  completion would need them cancelled deliberately; the form states it instead, as one step.)* A closed programme
  cannot be reopened.

**Follow-ups (item 6).** Scheduling a follow-up offers the patient's active programmes; the follow-up shows "part of
the programme …", and the next follow-up scheduled with an outcome stays in it. The programme page lists its
follow-ups (added 2026-12-18, §14).

**Patient record.** A Treatments and procedures card: the patient's programmes, active first, each opened in place with
the full programme page; start one for the patient without searching.

### Data model (carehub_20270310)

| Table | Holds |
|---|---|
| `pharmacy_treatment_programmes` | Patient, business, kind, title, medication, dose, route, schedule (`interval` or `manual`), interval days, times, schedule anchor, start date, total sessions (null: ongoing), expected end date (kept from the planned sessions), instructions, prescriber, condition, consultation, status, revision, outcome, closed and created by and when |
| `pharmacy_treatment_sessions` | Programme, patient, sequence, origin (`plan`, `added`, `replacement`, `ongoing`, `change`), the session it replaces, planned date and time, status, confirmation, performed at, treatment performed, medication, prescribed and given dose, route, site, attending staff id or owner, attending name and designation, signature, instructions given, observations, response, notes, adverse reaction, reason, recorded by and when |
| `pharmacy_treatment_programme_changes` | Every change: action, revision, before, after, reason, author |
| `pharmacy_treatment_session_notes` | Addenda and corrections (with reason) on recorded sessions |
| `pharmacy_follow_ups.programme_id` | The programme a follow-up is part of |

Check constraints carry the rules the screens show (Completed only with the confirmation, the time, the treatment and
exactly one attending person; a reason for the other closed statuses; the signature a PNG or JPEG; lengths).

Functions: `create_treatment_programme`, `record_treatment_session`, `schedule_treatment_session`,
`change_treatment_programme`, `add_treatment_session_note`; internal helpers not executable by API roles. Every write
takes an id chosen when the form opens, so a retried save is answered as it stands rather than repeated.

### Security

- **Adds, narrows nothing.** The four tables are readable by members of the patient's business; anon has nothing;
  they are read-only to the API.
- **Writes go only through SECURITY DEFINER functions**, which need a signed-in member of the patient's business,
  refuse merged-away patients, treat another business's records as not found, and stamp who started, recorded,
  changed or noted from the account. The attending staff member's name comes from the staff row (or the business's
  owner name), so a request cannot record someone else's name; staff of another business, or inactive ones, are refused.
- **History cannot be rewritten.** Guard triggers refuse, for every role: deleting programmes or sessions; changing a
  recorded session; changing a closed programme; changing a programme except as the next revision; and changing or
  deleting changes and notes.
- **Who reads and records is unchanged** (A106): every member of the business. "Authorised staff" in the request is
  that A106 decision, which will cover these tables with the others.
- **Audit:** `treatment.created`, `.modified`, `.extended`, `.discontinued`, `.completed`, `.session_completed`
  (and the other statuses), `.session_scheduled`, `.session_note`, with ids, dates, statuses and counts only, never
  clinical text. The probe checks this.
- **Known limits** as A2: `service_role` keeps Supabase's default privileges (guards stop UPDATE and DELETE, not
  TRUNCATE); the advisor will list the five write functions as executable by signed-in users, by design.

### Files

| Area | Files |
|---|---|
| Section | `modules/clinical-care/Treatments.jsx`; wired in `ClinicalCare.jsx`, `sections.js` (ready), `PatientRecords.jsx` |
| Components | `components/TreatmentForms.jsx` (start, record session, plan a session, modify, extend, discontinue, complete, note; `TreatmentModals`), `components/TreatmentParts.jsx` (badges, figures, list item, programme page), `PatientClinicalCards.jsx` (`TreatmentsCard`), `FollowUpForms.jsx` and `FollowUpItem.jsx` (programme link) |
| Service (pure) | `services/treatments.js` (schedule, labels, figures, queue, form rules, details sent, errors) |
| Repository | `repositories/clinicalRecords.js` (`createTreatmentRepository`; the follow-up select embeds the programme) |
| Database | `supabase/migrations/carehub_20270310_pharmacy_treatment_programmes.sql`, `scripts/db-tests/pharmacy-treatments-live-rollback-probe.sql` |

### Tests

| Suite | What it pins |
|---|---|
| `apps/carefind/src/test/clinical-care/pharmacyTreatments.db.test.js` (21, PGlite, on A1 and A2) | The schedule equals `planSlots`; every kind of schedule and duration; refusals; members only; replay and conflict; direct writes refused and guards for every role; Completed only confirmed, with a real attending staff member named from the row; replay; missed, delayed, withheld, cancelled with reasons and make-ups; ongoing keeps its next; planning within the prescribed total; modify (history keeps only what changed; stale refused), a new schedule cancelling only planned sessions; extend three ways; discontinue and complete; notes; follow-up programme link; `delete_clients`; merged patients. Eight mutations of the migration, all caught. A1's 32 and A2's 22 tests also pass on top of A3. |
| `clinical-care/__tests__/treatments.test.js` (19) | Schedule, counts to an end date, labels, figures, queue, due labels, sorting, form rules for each form, the details sent (attending as an id, never a name), error words |
| `clinical-care/__tests__/clinicalRecordsRepository.test.js` (9, +2) | Reads scoped and paged; writes only through the functions with the ids the form chose |
| `clinical-care/__tests__/ClinicalCare.test.jsx` (36, +6) | Start with the preview; record a due session (default and changed attending, confirmation required); missed with make-up, no missed for a future session, delay needs a date; correction note; discontinue; load error and retry; patient record card, programme opened in place, follow-up in a programme. Six UI mutations (no confirmation check, no default attending, missed always offered, programme link dropped, make-up id dropped, wrong revision sent), each caught. |
| `scripts/db-tests/pharmacy-treatments-live-rollback-probe.sql` (32 checks; live, rolled back) | Run on PGlite with all three migrations: every check as expected and nothing kept. To be run live after the migration is applied. |

### Manual test plan (after the migration is applied, on the QA test pharmacy)

1. Treatment and Procedures: the empty states show. Start a programme: search a patient, "Ceftriaxone injection",
   1 g IM, Daily at 09:00, 5 sessions → the preview reads 5 sessions with the first three and the last → Start. The
   programme page shows 5 prescribed, 0 completed, 5 remaining and five planned sessions.
2. Due today lists today's session. Record session: the attending staff member is you; choose another; Record as
   completed without the tick → refused; tick → saved; the session shows who attended, the dose and the time.
3. Tomorrow's session offers no Missed. Delay it without a date → refused; with a date → a Rescheduled session appears.
4. Modify: Alternate days from tomorrow → planned sessions cancelled as "Replaced by a programme change", the
   remaining planned on the new days; the completed session unchanged; the history shows the change.
5. Extend by 2 → 7 prescribed. Add a correction to the completed session (reason required).
6. Start an ongoing weekly programme → one session planned; record it → the next is planned.
7. Schedule a follow-up for the patient, part of the programme → the follow-up shows the programme.
8. Discontinue with a reason → planned sessions cancelled, recorded kept; no actions remain.
9. Patient record: the Treatments card lists both, active first; Open programme shows the page in place.
10. Phone width: the forms scroll, figures wrap, buttons wrap.

### Rollback

Roll the app back first (its screens call the functions, and the follow-up lists embed the programme). Then follow the
migration header's ROLLBACK, which restores `pharmacy_follow_up_insert`, `guard_pharmacy_follow_up`,
`record_pharmacy_follow_up_outcome` and `delete_clients` from carehub_20270309 and drops the functions. Keep the four
tables and the column: they hold clinical records.

### Review of the build against the request

| Requirement (item 7) | Where |
|---|---|
| A. Programme: patient, treatment or procedure, medication and dose, route and frequency, start and expected end, total sessions or duration, instructions | Start a programme; programme columns; frequency is the schedule |
| B. Any duration or number of sessions; daily, alternate-day, weekly, other; ongoing | Every 1 to 365 days at up to six times, or one at a time; sessions, end date or ongoing |
| C. A separate record per attendance, linked to programme and patient's record | One session row each, with programme and client ids; the patient record's card |
| C. Treatment performed; medication, prescribed and actual dose; route, site, exact date and time | Record session |
| C. Attending staff full name mandatory; designation | Required for Completed; name from the staff row; designation from the role, editable |
| C. Optional signature, daily instructions, observations, response and progress, notes | Optional section of Record session |
| C. Adverse reactions; reasons for missed, delayed, withheld | Adverse reaction with details; reason required |
| C. Attending staff not necessarily the prescriber or creator; may differ by day | Chosen per session; stored apart from creator, prescriber and recorder |
| D. Instructions, start and expected end, prescribed, completed, remaining, missed, delayed, withheld, next, status | Programme page |
| D. Scheduled, Completed, Missed, Delayed, Withheld, Cancelled; Completed only after confirmation | Session statuses; confirmation required by the database |
| E. Review, modify, extend, discontinue, record completion | Programme actions |
| E. Preserve previous sessions and changes; never overwrite | Recorded sessions fixed; changes and notes appended; replaced plans cancelled with the reason, never deleted |
| Item 6: follow-ups linked to a treatment plan | `programme_id` on follow-ups |
| Section 15: saved in the database | Every save is a database function call before the form closes |

## 11. Phase A4: Medication Management and Chronic Disease Management (items 9 and 8)

Status: **A4.1 released 2026-12-14** (carehub_20270311 applied as version 20261214021455 and probed live; see
"A4.1 as built"). **A4.2 released 2026-12-14** (carehub_20270312 applied as version 20261214100037 and probed live; see
"A4.2 as built"). Delivered in two steps, each with its own migration, tests, probe and release,
because the chronic care plan links to the medication list and its reviews record interventions the same way:

- **A4.1 Medication Management** (item 9), `carehub_20270311_pharmacy_medications`.
- **A4.2 Chronic Disease Management** (item 8), `carehub_20270312_pharmacy_chronic_care`.

### What was found (read 2026-12-13)

| Finding | Consequence for A4 |
|---|---|
| Current medications live only inside each consultation (`data.med_review.rows`: drug, dose, frequency, prescriber, indication, start date, adherence) with its issues and interactions. 1 of the 8 signed consultations has rows. | No list of what a patient takes now, and no record of when or why a medicine was stopped or changed. A4.1 adds the list; a consultation's rows can be added to it in one step (linked to that consultation), never silently. |
| Pharmacovigilance (ADR) reports (`adr_reports`) belong to the business and identify the patient only as free text (`patient_identifier`); there is no client link, and a report is created from the ADR module. | A4.1 records the reaction in the patient's clinical record and **links** it to the business's ADR report by choice (report number), never copies or edits the report. The Pharmacovigilance module is unchanged. |
| The hospital has medication administration, discharge medicines and care plans (`care_plan_items`), all keyed by the hospital `patient_id` and read through hospital roles, as A2 found for follow-ups. | Not usable for pharmacy patients; A4 follows A2 and A3: tables readable by members, written only through functions. |
| The profile's `medical_conditions` (a list of names, set from the consultation's medical history) is the only chronic record; 1 profile has some. A consultation's chronic review (control, readings, adherence, lifestyle, plan) is free text. | A4.2 adds one record per diagnosed condition with its care plan, targets and reviews; the profile list is shown beside it and the condition is added to it when recorded, so the two do not disagree. |
| Blood pressure and glucose are already numeric vital signs (A2) with trends and flags. | A4.2 reuses them: the condition page charts them against the condition's own targets; a review can record readings, which become vital signs like any other. |

### A4.1: Medication Management (item 9)

**Medication tab** (`/dashboard/consultation/medications`): find a patient (or arrive from their record), then their
medication page; and a business-wide list of **open drug-related problems and interventions** awaiting an outcome.

**Medication list.** Each medicine the patient takes or took is one record: drug name, strength, dose, frequency,
route, duration, prescriber, indication, start date, source (reported by the patient, dispensed here, prescription,
hospital discharge, from a consultation), and optional links to one of the patient's signed consultations and
treatment programmes. Shown as **Current** and **Previous** (stopped), each with its history.

- **Start**: a new record (start date required; it may be in the past).
- **Modify**: dose, frequency, route, strength, duration, prescriber or indication, with the date it took effect and
  the reason (both required). The change is kept with what it was and what it became; the record shows the current
  values.
- **Stop**: the date and the reason (required). A stopped medicine moves to Previous; it is never deleted.
- Every change needs the revision the screen showed (someone else's change in between is refused, as in A3).
- **From a consultation**: the medication rows of the patient's signed consultations that are not yet on the list are
  offered; adding one makes a record linked to that consultation (each row once).

**Clinical medication records** (append-only, each with who and when, linked to the patient and optionally to one of
their medicines, a consultation or a treatment programme):

| Kind | Holds |
|---|---|
| Medication reconciliation | Sources checked (patient, prescription, hospital discharge, other pharmacy, carer), each current medicine marked confirmed or a discrepancy with a note, the outcome. Changes found are made with Modify or Stop (the screen offers them). |
| Adherence assessment | Rating (Always / Sometimes Misses / Often Misses, as the consultation uses), barriers, the medicine(s), plan. |
| Adverse drug reaction | Suspected medicine (from the list, current or previous, or named), reaction, onset date, severity (mild, moderate, severe, life-threatening), action taken (none, dose reduced, stopped, treated, other), outcome (recovered, recovering, not recovered, unknown, fatal), and optionally the linked ADR report. Shown first, in red, on the patient's medication page (also on the patient record). |
| Drug-related problem | Category (indication, effectiveness, safety, adherence, interaction, other), description, medicine(s), recommendation. Open until its outcome is recorded (resolved, partly resolved, not resolved, not accepted), once. |
| Potential interaction | The medicines, the interaction, its severity, the management. |
| Pharmacist intervention | What was done (counselling, dose change advised, stop advised, new medicine advised, referral, contacted the prescriber, other), to whom (patient, carer, prescriber, other), the description; open until the outcome is recorded (accepted, declined, no response), once. |
| Therapy review | The medicines reviewed, findings, recommendations, next review date. |

A recorded entry never changes except that an open problem or intervention gets its outcome once; a later correction
or addendum is a note beside it (as for treatment sessions).

**Patient record.** A Medications card holding the full medication page in place (adverse reactions first, then
medicines from consultations not yet on the list, current, previous, and the records), with every action.

### A4.1 as built

**Data model (carehub_20270311).** `pharmacy_medications` (one row per medicine; `status` active | stopped;
`revision`; a consultation row is unique per consultation), `pharmacy_medication_changes` (started, modified with
`before` and `after` of only what changed, stopped; one per revision), `pharmacy_medication_entries` (`kind`, `summary`,
`details` validated per kind, `medication_ids`, links, `status` recorded | open | closed with the outcome),
`pharmacy_medication_entry_notes` (addendum | correction with the reason). Functions: `start_medication`,
`change_medication` (modify | stop), `record_medication_entry`, `close_medication_entry`, `add_medication_entry_note`.
Each takes an id the form chose when it opened: a retry after a lost reply is answered as saved (`replayed`), while
the same id with any other detail is refused (`MEDICATION_CONFLICT`). A start's replay is compared with its 'started'
history entry, so it is still recognised after a later Modify. Dates: a start or change from the medicine's start up
to today (one day of grace for time zones); a next review from today on.

**Found while testing, and fixed before release.** The live-probe dry run showed that the first version answered a
start with the same id but a different dose as a replay (it compared only the name and start date), and the record
function compared only the summary. Both now compare every detail; PGlite tests and four mutations pin it. The screen
tests found that `Date.parse` accepts 30 February; the form's date check now round-trips the date.

**Files**

| Area | Files |
|---|---|
| Section | `modules/clinical-care/Medications.jsx` (tab: patient search, problems and interventions waiting for an outcome, `?patient=` page); wired in `ClinicalCare.jsx`, `sections.js` (ready), `PatientRecords.jsx` (Medications card) |
| Components | `components/PatientMedications.jsx` (the patient's page, shared by the tab and the record), `components/MedicationForms.jsx` (add, modify, stop, record of each kind, outcome, note) |
| Service (pure) | `services/medications.js` (options, form rules, details sent, lines, error words) |
| Repository | `repositories/clinicalRecords.js` (`createMedicationRepository`) |
| Database | `supabase/migrations/carehub_20270311_pharmacy_medications.sql`, `scripts/db-tests/pharmacy-medications-live-rollback-probe.sql` |

**Tests**

| Suite | What it pins |
|---|---|
| `apps/carefind/src/test/clinical-care/pharmacyMedications.db.test.js` (14, PGlite, on A1 to A3) | Start and its refusals; members only; replay and conflict on any detail (and a late replay after a change); the consultation row once, only from a signed consultation of the patient; modify (history keeps only what changed; stale refused; nothing changed refused); stop is final; guards for every role; records of every kind with their validation and links (other patients' medicines, consultations, programmes and other businesses' ADR reports refused); replay and conflict for records; the outcome once; notes; RLS; `delete_clients` keeps the patient; merged patients. Fourteen mutations of the migration, all caught. A1 to A3's tests also pass with the harness change (an `adr_reports` table). |
| `clinical-care/__tests__/medications.test.js` (13) | Lines, current and previous order, form rules (dates, limits, each kind's needs), the details sent, consultation rows offered once, change text, open records and reactions order, error words |
| `clinical-care/__tests__/clinicalRecordsRepository.test.js` (11, +2) | Reads scoped and paged; writes only through the functions with the ids the form chose |
| `clinical-care/__tests__/ClinicalCare.test.jsx` (46, +10) | Add (validation, a lost connection keeps the form and retries with the same id), a consultation's medicine added once and linked, modify with stale refused and the history, stop to Previous with no further actions, reconciliation with discrepancies, adverse reaction with a Pharmacovigilance link shown first, a problem's outcome once and a correction, the tab's waiting list, load errors (medicines and patient) and retry, a merged patient not found, the patient record. Twelve UI mutations (wrong revision, stop date dropped, reason not required, discrepancy note not required, Stop offered for a stopped medicine, outcome offered twice, a new id on retry, merged patient shown, correction reason not required, no reload after saving, signed check dropped in the service, patient retry not reloading), each caught. |
| `scripts/db-tests/pharmacy-medications-live-rollback-probe.sql` (28 checks; live, rolled back) | Dry-run on PGlite with all four migrations, then run live on 2026-12-14 right after applying: every check as expected and nothing kept. |

**Release (2026-12-14).** Pre-flight (read-only): A1 to A3 applied, none of the new objects present, `adr_reports`
keyed by `report_id`. Applied as version 20261214021455. Verified: the 13 functions' md5 identical to PGlite; execute
for authenticated on the five public functions only, none for anon; RLS, one SELECT policy and SELECT-only grants on
each of the four tables, nothing for anon; the four guard triggers. Live probe: 28 of 28 as expected, nothing kept
(0 probe patients, medicines, records, notes, programmes and medication audit rows). Security advisors: only the known
`authenticated_security_definer_function_executable` WARN names the new functions (they are the intended write path).

Full CareHub suite: 461 files, 4,858 tests pass (was 460 and 4,833); the build and lint pass.

**Manual test plan (after the migration is applied, on the QA test pharmacy)**

1. Medication Management: "Nothing waiting" shows. Search a patient and open their medicines: the empty states show.
2. Add a medicine: no name and a future date → both refused; Amlodipine 5 mg once daily, started last month,
   Prescription → it is under Current medicines.
3. Modify: change nothing → refused; strength 10 mg with a reason → the line reads 10 mg, "changed 1 time"; History
   shows Started and "Strength: 5 mg → 10 mg (reason)".
4. With the page open in two tabs, modify in one, then in the other → "changed by someone else"; reload works.
5. Stop with a reason → it moves to Previous with the reason; no Modify or Stop remain.
6. For a patient with a signed consultation with medication rows: "In consultations, not on the list" offers each row;
   Add to the list prefills it; once added it is no longer offered.
7. Record a reconciliation (sources required; a discrepancy needs its note), an adherence assessment, an adverse
   reaction (it shows first in red; link a Pharmacovigilance report when the business has one), an interaction (two
   medicines, or one and a named one), a therapy review.
8. Record a drug-related problem → Open; it appears on the tab's waiting list; record its outcome there → closed with
   the outcome; no second outcome is offered. Add a correction (reason required).
9. Patient record: the Medications card shows the same page with every action.
10. Phone width: the lists wrap, the forms scroll, the buttons wrap.

**Rollback.** Roll the app back first (its screens call the functions). Then follow the migration header's ROLLBACK
(drop the five functions and the helpers). Keep the four tables: they hold clinical records.

**Review of the build against the request**

| Requirement (item 9) | Where |
|---|---|
| Current and previous medicines | Current and Previous medicines on the patient's page |
| Drug name, strength, dose, frequency, route, duration, prescriber, indication, start date | Add a medicine; the medicine's columns |
| Changes, discontinuations and the reasons; history never overwritten | Modify and Stop, each with the date and reason; the changes table, never updated or deleted |
| Medication reconciliation | Reconciliation record: sources and each current medicine confirmed or a discrepancy |
| Adherence | Adherence assessment record (the consultation's ratings) |
| Adverse drug reactions | Adverse reaction record, linked by choice to a Pharmacovigilance report, shown first |
| Drug-related problems, interactions, interventions and their outcomes | Problem, interaction and intervention records; outcomes once; the tab's waiting list |
| Therapy reviews | Therapy review record with the next review date |
| Linked to the patient's record, consultations and treatment plans | The patient record's card; consultation, programme and consultation-row links |
| Section 15: saved in the database | Every save is a database function call before the form closes |

### A4.2: Chronic Disease Management (item 8)

**Chronic tab** (`/dashboard/consultation/chronic`): **Reviews due** (conditions whose next review is today or
earlier, across patients), then the business's patients with active chronic conditions; a condition's page.

**Condition record.** One per diagnosed condition of the patient: condition (hypertension, diabetes, asthma,
cardiovascular disease, sickle cell disease, epilepsy, thyroid disorder, chronic kidney disease, other named), diagnosed
date and by whom, baseline (readings and notes at enrolment), status (active, in remission, resolved), and the **care
and monitoring plan**: targets (blood pressure systolic and diastolic, fasting and random glucose, HbA1c, peak flow,
weight, other written targets), what is monitored and how often, the review interval and the next review date, and
the patient's agreed goals. Plan changes need a reason and are kept with before and after (as for programmes).

**Reviews.** A review records: date; readings (blood pressure, glucose, weight and the rest, saved as vital signs
linked to the review); control (well, partly, poorly controlled); adherence; symptoms; lifestyle; education and
counselling given; pharmacist interventions (made in A4.1's form, linked to the condition); referral (to whom, why);
outcome; and the next review date (defaulting to the plan's interval). Appended, never changed; notes beside it.

**Longitudinal view.** The condition page shows blood pressure and glucose over time against the condition's targets
(A2's charts and table view), the reviews in order, the medicines whose indication is this condition (A4.1), its
interventions and referrals, its follow-ups and treatment programmes.

**Patient record.** A Chronic conditions card with each condition's control at the last review and the next review.

### A4.2 as built

**Data model (carehub_20270312).** `pharmacy_chronic_conditions` (one row per condition of a patient: `condition`
hypertension | diabetes | asthma | heart_disease | sickle_cell | epilepsy | thyroid | kidney | other, with
`condition_label` (the name, required for other); diagnosed date and by whom; baseline notes and `baseline_session_id`
(the readings at enrolment, a vital signs session); `status` active | in_remission | resolved; the plan: `targets`
(validated: blood pressure systolic and diastolic as a pair, fasting and random glucose, HbA1c, weight, peak flow, a
written other), `monitoring`, `review_interval_days` 7 to 365, `next_review_date`, `goals`; the last review's date and
control; `revision`). One open (not resolved) record per patient, condition and name.
`pharmacy_chronic_condition_changes` (created with the whole first plan, plan_changed and status_changed with `before`
and `after` of only what changed and the reason; one per revision), `pharmacy_chronic_reviews` (date, readings as a
vital signs session, control well | partly | poorly | not_assessed, adherence, symptoms, lifestyle, education and
counselling, interventions with links to the patient's medication records, referral to whom and why (both or
neither), outcome, next review), `pharmacy_chronic_review_notes` (addendum | correction with the reason).

Functions: `record_chronic_condition`, `change_chronic_condition` (plan | status), `record_chronic_review`,
`add_chronic_review_note`. As in A4.1 each takes the id the form chose, answers a lost-reply retry as saved
(`replayed`) and refuses the same id with any other detail (`CHRONIC_CONFLICT`), the readings included: a replay's
readings are compared with the session first saved through A2's own replay check. Readings go through A2's
`pharmacy_vitals_insert` unchanged (source `reading`), so they are vital signs like any other, with their flags and
trends. Recording a condition adds the consultation's name for it (High Blood Pressure, Diabetes, ...) to the profile's
medical conditions when missing. A review moves the condition's next review, last review date and control (without a
revision, so an open plan edit is not made stale by it), unless it is back-dated before the latest review. A resolved
condition takes no reviews or plan changes until made active again (then its next review is from today at the
earliest). Every write audits ids, statuses and dates only.

**Screens.** The Chronic Disease Management tab is ready: patient search, and **Reviews due** (open conditions whose
next review is overdue or within two weeks, overdue first; Open goes to the condition). A patient's chronic care page
(shared by the tab and a new Chronic care card in the patient record) lists the conditions (active, in remission, then
resolved), each with its control at the last review, when the next review is (overdue in red), its targets and the
latest readings of its measures against them ("Above target"). Details show the plan, the baseline, the trends (A2's
chart, now with the condition's targets as dotted lines), the reviews with their notes, and the history of the plan.
Forms: add a condition (readings taken now, asking the condition's own measures; peak flow named for asthma), change
the plan, change the status, record a review (readings, control, adherence, symptoms, lifestyle, education,
interventions with linked medication records, referral, outcome, next review defaulting to the interval), add a note.
Every section of Clinical Care is now built, so the "planned section" placeholder was removed.

**Not in this step (from the plan above).** The condition page did not list the medicines whose indication is the
condition, or its follow-ups and programmes; added 2026-12-18 (§14). The tab's starting list is the reviews due rather
than every patient with a condition.

**Files**

| Area | Files |
|---|---|
| Section | `modules/clinical-care/Chronic.jsx` (tab: search, reviews due, `?patient=` page with `&condition=`); wired in `ClinicalCare.jsx`, `sections.js`, `PatientRecords.jsx` (Chronic care card, refreshes the profile after a condition is added) |
| Components | `components/PatientChronic.jsx` (the patient's page), `components/ChronicForms.jsx` (condition, plan, status, review, note), `components/TrendChart.jsx` (`targets` prop) |
| Service (pure) | `services/chronic.js` (conditions and their measures, targets and their checks, form rules, details sent, change text, due state, trends, error words) |
| Repository | `repositories/clinicalRecords.js` (`createChronicRepository`) |
| Database | `supabase/migrations/carehub_20270312_pharmacy_chronic_care.sql`, `scripts/db-tests/pharmacy-chronic-care-live-rollback-probe.sql` |

**Tests**

| Suite | What it pins |
|---|---|
| `apps/carefind/src/test/clinical-care/pharmacyChronicCare.db.test.js` (18, PGlite, on A1 to A4.1) | Recording with baseline readings as vital signs, the profile name once, audit without text; every validation of the condition and plan; other conditions by name; replay and conflict on any detail (readings included, normalised); open duplicates; members only and merged patients; plan changes keeping only what changed, stale, nothing changed, unknown keys; status, resolved refusals, reactivation (duplicate refused, next review from today); reviews moving the condition, back-dated ones not; review validation and links (other patients' medication records refused); review replay and conflict; notes; RLS; guards for every role; `delete_clients` keeps the patient. Twenty-two mutations of the migration (stale, reason, duplicate, resolved plan and review, back-dated review, link, replay snapshot, readings on replay for both, review replay, same-revision guard, fixed columns, the blood pressure pair, whole numbers, the profile name, reactivation, next review range, referral, nothing changed, note membership, merged patients), all caught. |
| `clinical-care/__tests__/chronic.test.js` (20) | Names, targets (ranges, the pair, words, chart lines in mg/dL too, within or above), form rules for condition, plan, status and review, details sent, change text, due state, ordering, trends, error words |
| `clinical-care/__tests__/clinicalRecordsRepository.test.js` (13, +2) | Reads scoped and paged; writes only through the functions with the ids the form chose |
| `clinical-care/__tests__/ClinicalCare.test.jsx` (53, +7; the planned-section check removed with the placeholder) | Add a condition (validation, a lost connection retried with the same ids, readings saved, latest against target, a duplicate refused), a review with readings, adherence, counselling, a linked record and a referral (and a note), a plan change with stale refused and the history, resolving, the reviews-due list and opening a condition from it, load errors and retry (conditions, readings, reviews due), the patient record card refreshing the profile. Twelve UI mutations (Record review offered when resolved, a new id on retry, a wrong revision, the due window, the profile not refreshed, referral reason not required, the blood pressure pair, targets not drawn, the condition not opened from the list, readings not reloaded after a review, the duplicate check, resolved listed as open), each caught. |
| `scripts/db-tests/pharmacy-chronic-care-live-rollback-probe.sql` (27 checks; live, rolled back) | Dry-run on PGlite with all five migrations, then run live on 2026-12-14 right after applying: 27 of 27 as expected and nothing kept. |

**Release (2026-12-14).** Pre-flight (read-only): A1 to A4.1 applied, none of the new objects present, every
dependency in place. Applied as version 20261214100037. Verified: the 11 functions' md5 identical to PGlite; execute
for authenticated on the four public functions only, none for anon; RLS, one SELECT policy and SELECT-only grants on
each of the four tables, nothing for anon; the four guard triggers. Live probe: 27 of 27 as expected, nothing kept
(0 probe patients, conditions, reviews and chronic audit rows). Security advisors: only the known
`authenticated_security_definer_function_executable` WARN names the new functions (they are the intended write path).

Full CareHub suite: 462 files, 4,887 tests pass (was 461 and 4,858); the build and lint pass.

**Manual test plan (on the QA test pharmacy)**

1. Chronic Disease Management: "No reviews due" shows. Search a patient: "No chronic conditions" shows.
2. Add a condition: none chosen → refused. Hypertension, readings 162/98, a systolic target alone → refused; 140/90,
   every 3 months → the card shows the targets and "162/98 mmHg · Above target"; the profile lists High Blood Pressure;
   Vital Signs shows the reading.
3. Add Hypertension again → "already on the patient's list".
4. Record a review: no control → refused; partly controlled, adherence, readings 148/92, education, a referral without
   its reason → refused, then with it → the card shows Partly controlled and the next review moves.
5. Details: the blood pressure chart shows the dotted target lines; the review shows its readings, link and referral;
   add a correction (reason required).
6. Change the plan (every 2 weeks, with a reason) → History shows "Review: every 3 months → every 2 weeks (reason)".
   With the page open in two tabs, change in one then the other → "changed by someone else".
7. Resolve it → it moves to Resolved with no Record review or Change plan; make it active again → reviews are offered.
8. A condition whose next review has passed is on the tab's Reviews due list, in red; Open goes to it.
9. Patient record: the Chronic care card shows the same page with every action.
10. Phone width: the lists, chips and buttons wrap, the forms scroll.

**Rollback.** Roll the app back first. Then follow the migration header's ROLLBACK (drop the four functions and the
helpers). Keep the four tables (clinical records) and the profile names added (they are true).

**Review of the build against the request**

| Requirement (item 8) | Where |
|---|---|
| A dedicated long-term care section for hypertension, diabetes, asthma, cardiovascular and other chronic conditions | The Chronic Disease Management tab; nine condition kinds, other by name |
| Diagnosed conditions and baseline, with individual care and monitoring plans | Add a condition: diagnosis, baseline notes and readings; targets, monitoring, interval, next review, goals |
| Medication history and changes | Reviews link the patient's medication records; the medicines and their changes are on the same record (A4.1) |
| Routine monitoring and review schedules | The interval and next review, moved by each review; the Reviews due list |
| Blood pressure and glucose tracking | Readings at enrolment and reviews saved as vital signs; trends against the condition's targets |
| Medication adherence assessment | Adherence at each review (and A4.1's adherence records, linkable) |
| Education and counselling, interventions, referrals, clinical outcomes | The review's fields |
| Track progress longitudinally | Reviews in order, control at each, trends, the plan's history |
| Linked to the same patient profile | Every record carries the patient; the profile's conditions list gains the name; the patient record's Chronic care card |
| Section 15: saved in the database | Every save is a database function call before the form closes |

### Security (both steps)

As A1 to A3: tables readable by members of the patient's business only (RLS through `current_business_ids()`), only
SELECT granted to `authenticated`; every write through a `security definer` function that checks the caller is a member
of the patient's business, stamps who and when from the session (never from the request), and writes an audit row
without clinical text. Guard triggers refuse updates and deletes the functions do not make, for every role. A linked ADR
report must belong to the same business; the link stores its id only, so reading the report still follows the ADR
module's own rules. Nothing is opened to anon.

### Tests (both steps)

PGlite tests of each migration on top of A1 to A3 (members only, every validation, history kept, stale revisions
refused, guards, links to other patients refused, merged patients); mutation checks of the migration; service and
screen tests; a rolled-back live probe after applying; the full CareHub suite, build and lint.

## 12. Phase A5: Clinical Reports and PDF export (item 10, with Part D's Save, Print and Share)

Status: **A5.1 released 2026-12-14** (`carehub_20270313_pharmacy_clinical_reports` applied and probed live). A5.2 dropped by the owner 2026-12-14 (see below). Planned in two steps,
as A4 was:

- **A5.1 Patient clinical reports** (item 10): the patient's complete history, chosen sections or a date range, as a
  readable report shown in full on screen first, then **Print**, **Save PDF** or **Share** (Part D, item 13). The
  same preview and the same three actions replace the single consultation's print. The preview and the actions are
  one shared component, built so Part D (receipts, requisitions, demand documents, other reports; item 14) reuses it
  rather than starting again.
- **A5.2 Practice reports** (the "by period, condition and service" row of §2): counts and lists across the
  pharmacy's patients (consultations by type, conditions under review and their control, programmes and sessions,
  follow-up attendance) for a chosen period, exported the same way and to Excel. **Dropped 2026-12-14:** this was
  a planning addition, not in the Platform Development Update; the owner chose Part D next. Item 10 is delivered by A5.1.

### What was found (read 2026-12-14)

| Finding | Consequence for A5 |
|---|---|
| Clinical Reports lists signed consultations; each prints through `window.open` + `document.write` + `window.print()` (`consultation/consultationPrint.js`), which opens the print dialog straight away. CareHub has no PDF library: "PDF" means the browser's print dialog, so there is no file to save or attach. This is the problem Part D describes, and it holds across the app (requisitions, receipts, statements). | A real PDF is needed for Save and Share. **pdfmake** (MIT, 0.3.16) was chosen with the owner on 2026-12-14 over rendering HTML to images (unselectable text, large files, lines cut at page breaks) and over a hand-written PDF writer (limited fonts, no images). It is loaded only when a document is made, as its own chunk, so no page gets heavier. |
| Every record type already has a repository read for one patient (`listForPatient` for vital signs, follow-ups, programmes, medicines and chronic conditions; consultations and their amendments; the profile). | The report is assembled from those reads in the app: nothing new to read, nothing a member cannot already see (RLS unchanged, CODE_AUDIT A106 unchanged). |
| The pharmacy consultation's printed sections are written inline as HTML in `printPharmacyConsultation`. | They become one list of sections (data), drawn by the new preview, the PDF and the report, so a consultation reads the same everywhere and its field list exists once. |
| `audit_log`: `authenticated` holds SELECT only; rows are written by SECURITY DEFINER functions. Nothing records that a clinical record was copied out. | A small migration adds `log_clinical_report`; the report is not shown until its audit row is written. |
| About fifteen modules each have their own `createObjectURL` download helper. | The shared file actions (save, share, print) are written once here; moving the other modules onto them is Part D. |

### A5.1 plan

**Shared document layer** (`src/lib/documents/`, `src/components/documents/`):

- A document is data: a title, the business header (name, address, phone, logo), the subject line (patient, Patient
  ID), and blocks: headings, label and value rows, tables, paragraphs, notes, signatures (drawn images only, as the
  print checks today). Empty rows are dropped, never printed as blanks.
- Two renderers of the same document: HTML for the on-screen preview and for Print (escaped, no scripts in the
  preview), and a pdfmake definition for the PDF (page numbers, the business and patient on every page, generated
  date). Both are pure functions and tested as such; the PDF bytes are checked to be a PDF.
- **DocumentPreview**: the whole document on screen first, scrollable, on a phone too; at the bottom Print, Save PDF
  and Share, clearly labelled. Nothing prints or downloads until one is chosen.
  - Save PDF: the system "Save as" where the browser offers one (choose the folder), otherwise the normal download.
  - Share: the device's share sheet with the PDF itself attached (WhatsApp, email and others) where the browser can
    share files; elsewhere the button says sharing files is not available on this browser and to save the PDF and
    attach it. The PDF is made while the preview opens, so Share answers the tap at once (browsers refuse a share
    that comes long after the tap).
  - Print: the device's print dialog for the document.
  - Loading while the PDF is made, an error with retry if it cannot be, each action's outcome said in words.

**Patient clinical report** (`services/clinicalReport.js`, `components/ClinicalReportModal.jsx`):

- Chosen from the patient record ("Clinical report") and from the Clinical Reports tab (find the patient).
- Sections, all ticked by default: Patient summary (demographics, Patient ID, blood group, conditions, surgical
  history, allergies first), Consultations (signed only, each with its addenda and corrections), Vital signs (with
  readings entered in error marked so, never hidden), Follow-ups, Treatment programmes and their sessions, Medicines
  (current and previous with changes and reasons) and medication records (reconciliation, adherence, reactions,
  problems, interventions with their outcomes), Chronic conditions (plan, targets, reviews).
- Date range: the whole history by default, or from and to; records are kept when their own date falls in the range
  (the summary always describes the patient now).
- Each section in chronological order, oldest first, for handover; every record shows who recorded or signed it and
  when (staff authentication).
- Drafts are never in a report. A patient merged away is not found.
- Audit: `generated` (with the sections, range and number of records) before the preview shows; `saved`, `printed`
  or `shared` when chosen. If the first cannot be written, no report is shown.

**Migration** `carehub_20270313_pharmacy_clinical_reports`: `log_clinical_report(client, action, scope)` only (see
its header). No table, no change to who reads what.

**Not in A5.1:** practice reports (A5.2); moving receipts, requisitions and other documents onto the shared preview
(Part D, item 14).

### A5.1 as built

**Data model (carehub_20270313).** No table. `log_clinical_report(client, action, scope)` (SECURITY DEFINER,
`search_path public, pg_temp`): the caller must be a member of the patient's business
(`pharmacy_clinical_member_client`; a patient merged away is refused); `action` is generated, saved, printed or
shared; `scope` may hold only `kind` (patient | consultation), `sections` (known keys, stored once each in the
report's order), `from` and `to` (real dates, in order), `consultation_id` (a consultation report only, and then a
**signed** consultation of that patient and business, else `REPORT_NOT_FOUND`) and `records` (a whole number). Anything
else is `REPORT_INVALID`. It writes one `audit_log` row: `clinical_report.<action>`, target the patient, actor and
actor type from the account, metadata the scope only (never clinical text). Execute for `authenticated` and
`service_role`; none for `anon`. `audit_log` itself stays SELECT-only for `authenticated`.

**Shared document layer (Part D).** `lib/documents/model.js` (a document is data: title, business header, subject,
blocks: heading, record, fields, table, text, signatures; empty rows and blocks are dropped), `html.js` (the preview
and print page; everything escaped, no scripts, a logo only from an http(s) address), `pdf.js` (pdfmake, loaded only
when a document is made, as its own chunk: A4, the business and title on every page after the first, "Page x of y",
the generated date; the logo is embedded only when it is a PNG or JPEG under 2 MB, fetched within 4 seconds, else
left out), `fileActions.js` (Save: the system Save-as where offered, else a download; Share: the device's share sheet
with the PDF attached where the browser can share files; Print: a print window of the same HTML, with no access back
to CareHub). `components/documents/DocumentPreview.jsx`: the whole document in a sandboxed frame, then Print, Save
PDF and Share; the PDF is made as the preview opens ("Preparing the PDF…", an error with Try again; Print works
meanwhile); Share is disabled with the reason where the browser cannot share files; every outcome is said in words
in a live region. A failure to record a step is logged and never shown as the step failing (the file is already on
the device).

**Patient clinical report.** "Clinical report" on the patient record, and "Patient clinical report" (find the
patient) on the Clinical Reports tab, open `ClinicalReportModal`: the parts (all ticked; Select all and Clear) and the
period (the whole history, or records within dates). Nothing is read until the choice is valid. "Prepare report"
reads only the chosen parts (`loadReportData`; medicines are also read for chronic care), builds the document
(`buildClinicalReport`: each part oldest first, each record with who recorded or signed it, readings entered in error
marked with the reason and who, drafts never included, an empty part saying so), records `generated` with the scope
and record count, and only then shows the preview. Saving, printing and sharing are each recorded with the same
scope. The report names who prepared it: the member's own name, or the owner's (an owner has no staff record).

**The signed consultation.** "Print, save or share" (pharmacy records) records `generated` for that consultation,
then shows the same preview of `pharmacyConsultationDocument` (every section of the form, the signatures, the signer
and the addenda and corrections with their reasons). The old print page is built from the same document
(`printPharmacyConsultation` now renders it), so a consultation reads the same everywhere and its field list exists
once (`consultation/consultationDocument.js`). A record saved before patients existed (no patient) is shown without
an audit row, with a warning in the log. Skincare records print as before.

**Files**

| Area | Files |
|---|---|
| Shared (Part D) | `src/lib/documents/{model,html,pdf,fileActions}.js`, `src/components/documents/DocumentPreview.jsx`; `pdfmake` in `apps/carehub/package.json` |
| Consultation document | `modules/consultation/consultationDocument.js` (new), `consultationPrint.js` and `ConsultationDetailParts.jsx` (now use it) |
| Report | `modules/clinical-care/services/clinicalReport.js`, `components/ClinicalReportModal.jsx`; wired in `PatientRecords.jsx`, `ClinicalCare.jsx` (Reports tab, the preparer's name), `components/ConsultationDetailModal.jsx`, `sections.js` |
| Repository | `repositories/clinicalRecords.js` (`createClinicalReportRepository`) |
| Database | `supabase/migrations/carehub_20270313_pharmacy_clinical_reports.sql`, `scripts/db-tests/pharmacy-clinical-reports-live-rollback-probe.sql` |

**Tests**

| Suite | What it pins |
|---|---|
| `apps/carefind/src/test/clinical-care/pharmacyClinicalReports.db.test.js` (6, PGlite, on A1 to A4.2) | One audit row per step with the actor from the account and the scope only, sections once and in order; every member can log (A106 unchanged); unknown actions, keys, sections, kinds, dates and counts refused with nothing written; a consultation report needs a signed consultation of that patient; other businesses, merged patients, signed-out callers and anon refused. Eleven mutations of the migration, all caught. |
| `src/lib/documents/documents.test.js` (11) | Dropping empty content, file names, escaping and no scripts, the logo rule, the PDF definition, a real PDF (starts `%PDF-`), save, share and print outcomes |
| `src/components/documents/DocumentPreview.test.jsx` (7) | Nothing happens until chosen; each outcome in words and its audit step; the PDF error and retry; Share disabled with the reason; a failed audit step not shown as a failed action |
| `clinical-care/__tests__/clinicalReport.test.js` (13) | Choice rules, reading only the chosen parts, signed only, amendments in batches, a missing patient, each part's content and order, the period, entered-in-error readings, empty parts, record counts, file name, error words |
| `src/lib/__tests__/consultationPrint.test.js` (22, 2 updated) | The print page now built from the shared document (title, Patient ID) |
| `clinical-care/__tests__/ClinicalCare.test.jsx` (59, +6) | The report from the patient record (all parts, recorded first, then saved, printed and shared with the same scope; the preparer's name); chosen parts and dates (refused before anything is read when none or reversed; only those parts read; out-of-period records left out); no report when the audit fails, and Try again; a merged patient; the Reports tab, with the owner named; the consultation preview with Share unavailable. Eight UI mutations (no audit, audit not awaited, steps not recorded, the period ignored, validation skipped, every part read, the consultation not recorded, its steps not recorded), each caught. |
| `scripts/db-tests/pharmacy-clinical-reports-live-rollback-probe.sql` (21 checks; live, rolled back) | Dry-run on PGlite (audit_log SELECT-only for authenticated, as live): 21 of 21 as expected, nothing kept. Then run live on 2026-12-14 right after applying: 21 of 21 as expected, nothing kept. |

Full CareHub suite: 465 files, 4,924 tests pass (was 462 and 4,887).

**Release (2026-12-14).** Pre-flight (read-only): A1 to A4.2 applied, the function not present, its dependencies in
place, `audit_log` SELECT-only for `authenticated`. Applied as version 20261214103317. Verified: the function's md5
identical to PGlite; SECURITY DEFINER with `search_path public, pg_temp`; execute for `authenticated` and
`service_role`, none for `anon`; `audit_log` grants unchanged. Live probe: 21 of 21 as expected, nothing kept (0 probe
patients and consultations, 0 `clinical_report` audit rows). Security advisors: only the known
`authenticated_security_definer_function_executable` WARN names the function (it is the intended write path).

**Security.** No change to who reads what: a report holds only records the member can already read (RLS
unchanged; A106 stays the open decision). What is new is the trail: a report cannot be shown until its production is
recorded, and each copy that leaves CareHub (saved, printed, shared) is recorded with who and what scope. The preview
frame is sandboxed with no scripts and everything in it escaped; the print window has no access back to CareHub; the
logo is fetched only from an http(s) address and embedded only as a small PNG or JPEG. A saved or shared PDF is outside
CareHub's control once on the device: every page's footer marks it "Confidential clinical record", and the audit row
says who took it.

**Manual test plan (on the QA test pharmacy)**

1. Patient record → Clinical report: every part ticked, the whole history. Clear → Prepare → "Choose at least one
   part". Records within dates with the start after the end → refused.
2. Whole history → Prepare: the report shows the patient summary (allergies), consultations with addenda, readings,
   follow-ups, programmes, medicines and chronic conditions, each oldest first with who recorded it, and "Prepared by"
   your name (the owner's name when signed in as the owner).
3. Save PDF: on Chrome or Edge on a computer, the Save-as dialog (choose the folder); elsewhere the PDF downloads.
   Open it: A4 pages, page numbers, the business on each page.
4. Share on a phone: the share sheet with the PDF attached (WhatsApp, email). On a computer browser that cannot,
   Share is disabled with the reason.
5. Print: the print dialog with the same report.
6. Records within one month: records outside it are gone; empty parts say "Nothing recorded in this period."
7. Signed consultation → Print, save or share: the full record in the preview, the same three actions.
8. In the SQL editor, `audit_log` has `clinical_report.generated`, `.saved`, `.printed`, `.shared` rows for the patient
   with the scope and no clinical text.
9. Phone width: the choice form and the preview scroll; the three buttons wrap.

**Rollback.** Roll the app back first (its report screens call the function). Then follow the migration header's
ROLLBACK (drop the function). The audit rows stay: they record what was exported.

**Review of the build against the request**

| Requirement | Where |
|---|---|
| Item 10: clinical reports of the patient's history, with export | The patient clinical report: whole history, chosen parts or a period, as a PDF |
| Part D item 13: preview before printing; Print, Save PDF and Share chosen by the user | DocumentPreview; nothing prints or downloads before a choice |
| Save to a chosen location | The system Save-as where the browser offers it, else the normal download |
| Share the PDF itself (WhatsApp, email) | The device's share sheet with the file, where supported; said plainly where not |
| Item 14: the same across documents | One shared component; receipts, invoices, requisitions and the subscription receipt moved onto it in Part D step D1 ([Document-Handling.md](Document-Handling.md)) |
| Section 15: verified, saved in the database | Each report and each copy recorded through `log_clinical_report` before it is shown; tested on PGlite and to be probed live |
| A5.2: practice reports by period, condition and service | Dropped by the owner 2026-12-14 (a planning addition, not a requirement) |

## 13. Who reads clinical records at a pharmacy (CODE_AUDIT A106)

Status: **migration applied live 2026-12-15**, check passed (see "Live check" below). The CareHub app release is pending.

### What was wrong (read from the live catalog 2026-12-15)

Every member of a pharmacy, cashiers included, could read every patient's clinical record through the API and call the
clinical write functions. The Clinical Care screen is shown only to roles whose menu includes it, but the database
checked business membership only: 18 tables (16 `pharmacy_*` tables, `consultation_forms` and its amendments) and 14
functions. Staff role names are free text ("Four sisters cashier", "GM"), so the rule cannot come from the name.

### Owner decision (2026-12-15)

The database enforces what the Clinical Care menu already shows. At a pharmacy, clinical records are read and written by:

- the owner (`is_business_owner`: the business's email, the owner of a parent business, or a staff member with role
  `Owner`), and
- active staff whose role's menu includes Clinical Care (module id `consultation`), resolved as the app resolves roles
  (`lib/permissions.js` `getPerms`): role `Owner` always; a custom role (a `roles` row of that name) by its `nav`;
  otherwise the preset of that name (Manager, Pharmacist, Therapist and Doctor have it; Cashier, Receptionist and the
  default menu do not).

Other business types keep membership (skincare consultations are unchanged). Platform admin still reads signed
consultations and amendments. A pharmacy owner grants access by ticking Clinical Care on a role in Staff → Roles.

Live at decision time: 19 active pharmacy staff; 6 keep access (custom roles with Clinical Care, one preset Manager);
13 lose it, none of whom can open Clinical Care today.

### What carehub_20270317_pharmacy_clinical_access does

1. `pharmacy_clinical_access(business)`: the rule above, `false` rather than null, callable by signed-in users.
2. The read policies of the 16 `pharmacy_*` tables and `consultation_form_amendments`, and the four `consultation_forms`
   policies (read signed or own drafts, add, edit own draft, discard own draft), use it in place of membership.
3. The 14 functions that checked membership (`pharmacy_clinical_member_client`, the four `*_for_update` helpers, and
   `add_chronic_review_note`, `add_medication_entry_note`, `add_treatment_session_note`, `amend_consultation_form`,
   `close_medication_entry`, `record_treatment_session`, `sign_consultation_form`, `update_pharmacy_patient_profile`,
   `void_vital_reading`) have that one condition replaced in their live body, nothing else; grants unchanged. The
   migration stops if any of them no longer contains the condition, and leaves already-changed ones alone on a re-run.
   Every other clinical write function reaches the records through one of the five helpers.
4. `consultation_recommended_product_ids(client)`: the product ids recommended on the client's latest signed
   consultation, for any member, with no clinical text. The till uses it to tag a sale line `recommended`.

### App changes

- **POS:** tags recommended lines from `consultationRepository.getRecommendedProductIds` (the function above) instead
  of reading the latest consultation. Until the migration is live the call fails and lines are tagged `walk-in`, as
  any failure already did.
- **Clients:** at a pharmacy, a client's Consultations history tab and "New Consultation" are shown only to the owner
  and roles with Clinical Care, so a cashier sees no empty tab. Other business types unchanged.

### Security implications

- Narrows access only: no one gains access they did not have. The owner keeps everything.
- The rule lives in one function used by every policy and entry point, so the screen and the database cannot drift.
- Product ids recommended to a client remain visible to every member at the till. They are what is sold, not clinical
  notes, and the cashier sells them anyway; the consultation's text, profile and history are not.
- `delete_clients` (gated by "Delete" permission) still removes a client's clinical rows with the client, as before.
- `clinical_audit_log` stays owner and platform admin only.

### Tests

`apps/carefind/src/test/clinical-care/pharmacyClinicalAccess.db.test.js` (14), on the whole clinical chain
(20270307 to 20270313) with the live shapes:
- **Before the migration:** a cashier reads a row of every clinical table and records vital signs.
- **After the migration:**
  - who passes: the owner, a role with Clinical Care, a preset by name, a custom role overriding a preset, role
    Owner, inactive staff, another pharmacy, anon;
  - a cashier reads none of the 18 tables and every write entry point refuses them, with nothing written;
  - the pharmacist and owner read all 18 tables; the pharmacist still writes;
  - platform admin reads signed consultations;
  - a skincare business is unchanged;
  - the till's product ids are returned for any member, and for no other business or anon.
- **The migration itself:** it re-applies cleanly, and it stops, changing nothing, if a function lost its check.

Mutation gate: A1061 to A1063 and A1065 to A1068, all caught. A check that inactive staff are excluded is also in the
function, but it cannot change the result (membership already requires active staff), so it has no mutant.

CareHub:
- `Clients.clinicalAccess.test.jsx`: cashier, Clinical Care role, owner, skincare.
- The repository test for the product-id call.
- A POS test: a recommended line is tagged from the ids.

### Live check (2026-12-15)

Applied live 2026-12-15. Rolled-back check on the QA pharmacy, with a signed consultation that recommends one product.
The probe added staff and roles with triggers off inside the transaction, because the QA pharmacy's plan has expired.

| Caller | Clinical access | Sees the consultation | Recommended ids at the till | Adds a consultation | Amends a consultation | Edits a patient profile |
|---|---|---|---|---|---|---|
| Owner | yes | yes | `probe-prod-1` | yes | yes | yes |
| Pharmacist (preset) | yes | yes | `probe-prod-1` | yes | yes | yes |
| Custom role with Clinical Care | yes | yes | `probe-prod-1` | yes | — | — |
| Cashier (preset) | no | no | `probe-prod-1` | refused (42501) | "not found" | "patient not found" |
| Custom role without Clinical Care | no | no | `probe-prod-1` | refused (42501) | — | — |
| Inactive pharmacist | no | no | none | refused (23503) | — | — |
| Owner of another business | no | no | none | refused (23503) | "not found" | "patient not found" |
| Anonymous | function denied | — | function denied | — | — | — |

- **Two refusal codes:** a non-member is refused with 23503 by the existing `guard_consultation_form` trigger, which runs before the policy and cannot see the patient. A member without Clinical Care gets past that trigger and is refused with 42501 by the new policy.
- **The rewrite:** all 14 functions call `pharmacy_clinical_access` and none still checks plain membership. All 16 `pharmacy_*` tables carry the new read policy, and no clinical policy uses membership alone.
- **Owners of businesses with consultations** (three pharmacies and one skincare business) still see every signed consultation they saw before.
- **After the rollback:** 11 consultations, 35 staff and 25 roles, as before, with no probe rows.
- **Release:** the CareHub release with the Clients and POS changes can go out now. Until it does, the deployed till asks for the latest consultation directly, so it tags sales as walk-in for roles without Clinical Care.

### Rollback

Re-create the previous policies (membership) and re-apply the function bodies from carehub_20270307 to 20270313. The
app works with either: it reads what the database returns.

## 14. Linking: a programme's follow-ups, a condition's medicines, follow-ups and programmes (CODE_AUDIT A141)

Status: **built 2026-12-18, app only, no migration.** It closes the two gaps recorded in §10 and §11. It needs no
database change: it reads only tables and columns the screens already read.

### What was missing

- **Programme page (§10).** Follow-ups carry `programme_id`, and a follow-up showed which programme it belonged to.
  The programme's own page did not list them, so the pharmacist had to go to the patient record.
- **Condition page (§11).** The plan called for the medicines whose indication is the condition, its follow-ups and
  its treatment programmes. A4.2 shipped without them.

### What it does

**Programme page.** A **Follow-ups** section sits after the sessions: the patient's follow-ups whose `programme_id` is
this programme, overdue first, then upcoming, then closed newest first (`services/followUps.js` `orderFollowUps`).
Each has the same actions as everywhere else: record the outcome, reschedule, cancel, schedule the next. While the
programme is active, **Schedule a follow-up** opens the usual form already linked to the programme, with its condition
and its name as the reason, both editable (`ScheduleFollowUpModal` `preset`). The section is
`components/ProgrammeFollowUps.jsx`. The Treatments tab and the patient record both render it inside `ProgrammeView`
(its `children`). On the patient record, saving a follow-up there reloads the Follow-ups card and the chronic care
links (`refreshKey` and `linksKey`).

**Condition page.** A condition's details list, after its reviews:
- **Medicines**: current first, then stopped, with what each is for, and a link to the patient's Medications.
- **Follow-ups**: open first, with their status, when they are due, the reason, and the outcome.
- **Treatment programmes**: status, sessions done, the next session, and **Open**, which goes to the programme page.

**How records are found** (`services/chronic.js` `linkedRecords`). Medicines, follow-ups and programmes name their
condition in free text: a medicine's indication, a follow-up's condition or reason, a programme's condition or name.
They have no condition id. So they are matched by the words a pharmacist writes for the condition (`CONDITION_TERMS`:
for hypertension "hypertension", "high blood pressure", "HTN", "BP" and the like; a named other condition by its name).
Matching is on whole words, ignoring case and punctuation: "DM" matches "DM type 2", never "admitted". The detail of a
named condition ("Type 2") is not a term, because it would match unrelated records. Hard links count as well: the
medicines named in the medication records linked to the condition's reviews, and the follow-ups and medicines that
belong to a programme found for it. The page says how the records were found, so a record written without the
condition's name is expected to be missing. Adding a `condition_id` to these records would make the link exact; that
needs a migration and a choice in each form, and was not part of this change.

### States

Loading, error with **Try again**, and empty ("None has Hypertension as its indication."). A failure to load the
linked records leaves the condition usable: plan, reviews and actions still work. A failure to load the programme's
follow-ups leaves the programme usable the same way.

### Security

Nothing new is read. The programme page reads the patient's follow-ups (`pharmacy_follow_ups`), and the condition page
reads the patient's medicines, follow-ups and programmes, all through the existing repositories. These are the same
reads the patient record and the Medications, Follow-ups and Treatments tabs already make. They are under the same row
policies: `pharmacy_clinical_access` (§13), so only the owner and roles with Clinical Care see them. Saves go through
the existing follow-up functions.

### Files

| Area | Files |
|---|---|
| New | `components/ProgrammeFollowUps.jsx` |
| Changed | `Treatments.jsx`, `Chronic.jsx`, `PatientRecords.jsx`, `components/TreatmentParts.jsx` (`ProgrammeView` `children`), `components/PatientClinicalCards.jsx`, `components/PatientChronic.jsx`, `components/FollowUpForms.jsx` (`preset`), `components/FollowUpItem.jsx` |
| Services | `services/chronic.js` (`CONDITION_TERMS`, `conditionTerms`, `mentionsCondition`, `linkedRecords`), `services/followUps.js` (`orderFollowUps`) |

### Tests

- `chronic.test.js` (+3) covers:
  - terms for every condition, including a named other condition;
  - whole-word matching, including "DM" against "admitted", "bphx" and "gouty";
  - the linked lists in their screens' order, found by indication, by a review's medication record and through a
    programme.
- `followUps.test.js` (+1) covers `orderFollowUps`.
- `ClinicalCare.test.jsx` (+5) covers:
  - the programme page lists only its own follow-ups, open first, and schedules one already linked;
  - the programme page's follow-ups fail to load and come back on retry;
  - on the patient record, a follow-up scheduled from a programme appears in the Follow-ups card;
  - the condition page lists only its own medicines, follow-ups and programmes, and opens a programme;
  - the condition page's linked records fail to load, the condition stays usable, and retry works.

Mutation check: five mutants, each caught. They were: no programme filter; medicines not matched by indication; the
record not told about a save; the preset dropped; substring instead of whole-word matching.

CareHub after the change: 0 lint errors, with the same 418 warnings as `main`. The full suite passes: 527 files,
5,570 tests. The build succeeds.

### Manual test plan (QA test pharmacy)

1. Start a programme for a patient with condition "Hypertension". On its page, Follow-ups (0). Schedule a follow-up:
   the reason is the programme's name and the programme is chosen. Save. It appears under Follow-ups.
2. On the patient record, open the same programme and schedule another. The Follow-ups card below shows it without a
   reload.
3. Add a medicine with indication "High blood pressure", and another for "Diabetes". Record hypertension as a chronic
   condition and open its details. Amlodipine is listed and Metformin is not. The follow-ups and the programme are
   listed. **Open** goes to the programme page.
4. Record a review linking a medication record of a medicine with no indication. That medicine now appears under the
   condition's medicines.

