# Pharmacy Clinical Care

Status: phase **A1 released 2026-12-11**; phase **A2 released 2026-12-12** (§9: migration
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
| Dates, times and reasons, linked to consultation, condition or treatment plan | Follow-up columns. The treatment-plan link is added with A3's programmes table, which does not exist yet. |
| Upcoming, overdue, missed, completed | The views (plus Cancelled) |
| Attendance, clinical findings, progress, outcomes | Record outcome |
| Further appointments; short- and long-term | Next follow-up in the same step; quick intervals; chain; Term filter |
