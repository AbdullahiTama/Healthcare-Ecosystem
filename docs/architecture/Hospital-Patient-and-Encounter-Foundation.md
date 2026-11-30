# Hospital Model: Patient and Encounter Foundation

**Status:** implemented and tested; **not yet applied**. The release order is:
1. apply `carehub_20270212_hospital_patient_record`;
2. run a rolled-back live probe as the real hospital roles;
3. deploy the app (push to `main`).

The migration is additive: new columns have defaults for existing rows, and function signatures are unchanged. The
deployed app keeps working between steps 1 and 3.

**Builds on:**
- [Hospital-Phase-1-Foundation.md](Hospital-Phase-1-Foundation.md): boundary, units, roles, audit.
- [Hospital-Phase-2-Encounter.md](Hospital-Phase-2-Encounter.md): `encounters`, attending clinician, back-to-doctor.
- [Hospital-Phase-3-Clinical-Record.md](Hospital-Phase-3-Clinical-Record.md): signed consultations, addenda.

**Out of scope here:** laboratory, radiology, inpatient, chronic care, analytics, and nursing or doctor workflows.
Inpatient exists only as an encounter type in the data model; the screens do not offer it yet.

## 1. Patient identity

The patient is the **client** (one per business, since Phase 0). Nothing here copies biodata, next of kin, insurance or
demographics: the visit's copy of the patient's details is still kept by the database from the client (Phase 0), and
`register_hospital_visit` still writes only to the client.

| Part | How it works |
|---|---|
| **Exact match** | The same phone digits. One business cannot hold two clients with the same phone (database constraint), so Reception is sent to the existing record. |
| **Possible duplicates** | `hospital_find_possible_duplicates(business, name, dob, phone, exclude)` uses deterministic rules, each reported as a reason: same phone; same name (any word order, punctuation ignored) **and** date of birth; same name **and** the same last 7 phone digits; same date of birth **and** the same last 7 phone digits. A shared first name alone never matches. Answers only the hospital's clinical staff. |
| **Reception** | Before registering a **new** patient, Reception is shown the possible matches and either opens one ("Use this record") or confirms "It is a different person". An exact match cannot be registered as new. |
| **Controlled resolution** | `hospital_resolve_duplicate(business, keep, other, decision, reason)`. The decision is either `distinct` (reception or the Owner; the pair is no longer suggested) or `merged` (the Owner only). Each decision is recorded in `patient_identity_reviews` with who, when and why, once per pair, and in the audit trail. |
| **Merge safety** | A merge is refused when the other record is referenced by any table outside the hospital record (found from the foreign keys to `clients`, so a table added later is covered: sales, debts, appointments, forms, links…) or has an open visit. Its visits, allergies and documents move to the kept record; the other client is marked `merged_into_client_id` and is no longer searchable or registrable. The moved visit ids are kept on the review, for a manual reversal. |
| **Nothing automatic** | No code path merges without the Owner's explicit decision and reason. A visit's patient cannot be changed through the API (Phase 2 guard), and not even by the database owner outside the merge function (`patients_from_client` allows it only inside `hospital_resolve_duplicate`). `merged_into_client_id` cannot be set through the API. |

## 2. The encounter

| Field | Meaning |
|---|---|
| `encounter_type` | `outpatient`, `emergency`, `specialist`, `follow_up`; `inpatient` is reserved for the inpatient module and refused at registration |
| `responsible_service` | Kept by the database from the type: `emergency`, `inpatient`, else `outpatient` |
| `source` | `walk_in`, `appointment`, `referral` (needs `referral_source`), `follow_up`, `transfer_in` |
| `previous_encounter_id` | Required for a follow-up; must be the same patient's visit at the same hospital (checked by trigger on every path) |
| Already there | patient (`client_id`), facility (`business_id`), department (`unit_id`, `department`), status, start (`created_at`), end (`closed_at`), attending (`attending_staff_id`, `assigned_doctor`) |

Existing visits read as outpatient walk-ins.

**Journey.** The movement workflow is unchanged (reception → triage → doctor → lab/imaging → pharmacy, closing on
discharge, referral or transfer). Routing is added beside it:
- `route_hospital_encounter(visit, unit, attending, reason)` moves an **open** visit to another department or
  clinician (reception, triage, a doctor or the Owner, within the unit scope);
- each move is kept in `encounter_routes` (from, to, who, why, when) and noted in the visit's thread;
- the visit's status (where it is in the movement workflow) does not change.

## 3. The longitudinal record

All of it is normalized rows linked to the encounter (`patient_id`) and the patient (`client_id`). No record is a
document-shaped JSON blob.

| Record | Table | Written by | Read by |
|---|---|---|---|
| Allergies and adverse reactions | `patient_allergies`: substance, reaction, severity (mild/moderate/severe), criticality (low/high/unable to assess), status (active/inactive/entered in error, with reason), recorder, role, time, visit | triage, doctor (`record_patient_allergy`, `set_patient_allergy_status`); never deleted | triage, doctor, pharmacy, lab, imaging (not reception) |
| Clinical documents | `clinical_documents`: clinical, nursing, progress, procedure or referral note; author, role, created, updated; draft → signed (signer, time) | triage, doctor (`save_clinical_document`) | triage, doctor, in unit scope; drafts only to their author |
| Amendments | `clinical_document_amendments`: addendum, or correction with a required reason; author, role, time | triage, doctor (`amend_clinical_document`), only on signed documents | as documents |
| Diagnoses, consultation | `consultations` (Phase 0–3, signed) | doctor | doctor |
| Observations | `triage` | triage | triage, doctor |
| Orders and results | `lab_requests`/`lab_results`, `imaging_requests` | doctor / lab / imaging | as before |
| Medicines | `prescriptions` (and dispensing) | doctor / pharmacy | doctor, pharmacy |
| Admission, referral, discharge | consultation disposition and the visit's closing | doctor | doctor (referral destination also to others in the timeline) |
| Follow-up | `follow_ups`, `previous_encounter_id` | doctor, reception | doctor, reception |
| Routing | `encounter_routes` | via the function | clinical modules |

**Signed means fixed.** Once a document is signed, `clinical_documents_signed_guard` refuses any change to its content
or authorship from anyone, the database owner included. The one exception is the merge re-pointing `client_id`. The
guard also refuses deletes. Corrections are new rows; the original text is shown exactly as signed, followed by its
amendments in order. Each signature and amendment writes a `sign` event to the hospital audit trail.

## 4. Timeline

`hospital_patient_timeline(client)` returns one row per event, with a time, a kind, the encounter, a title, a detail,
an author and the record id. The kinds are:
- `encounter`, `routing`, `observation`, `consultation`;
- `note`, `procedure`, `amendment`;
- `order`, `result`, `prescription`, `dispense`;
- `admission`, `discharge`, `referral`, `follow_up`, `allergy`.

Each kind is included only for the modules that may read its records (for example reception sees visits and routing,
the pharmacy sees prescriptions and allergies, triage sees observations). The unit scope applies. Each call writes a
`view` event to the audit trail.

Also new: `hospital_patient_encounters(client)` (the visits with routes) and `hospital_patient_documents(client)`.

## 5. App

| File | What |
|---|---|
| `modules/hospital/PatientRecord.jsx` | **Patient Records** screen, at `/dashboard/patient-records` |
| `modules/hospital/services/record.js` | Pure rules: encounter checks, timeline, visits, documents, allergies, duplicates, which sections each role sees |
| `modules/hospital/repositories/index.js` | The new functions |
| `pages/dashboard/hospital/Reception.jsx` | Kind of visit, how the patient arrived, referral source, the earlier visit for a follow-up; the possible-duplicate warning before a new registration |
| `lib/permissions.js` | `patient-records`: shown at hospitals to anyone the database gives a clinical module (`hospital_my_access`); not role-granted |

**The Patient Records screen:**
1. **Search** by name, phone or registration number.
2. **Confirm identity** (name, date of birth, gender, phone, last visit). Nothing of the record loads before this step.
3. **Clinical context panel:** the patient, the open visit (type, status, department, attending) and active allergies
   (highlighted). If the allergies fail to load, it says to check before prescribing.
4. **Tabs, each shown only to roles that may read it:**
   - Timeline, with a filter by kind;
   - Visits: list and detail with routing history, plus a route form for an open visit;
   - Documents: new, draft, sign, addendum, correction with a reason;
   - Allergies: record, or change status with a reason;
   - Possible duplicates: different people (reception), or merge (Owner only, with a warning).

Every part has loading, error-with-retry and empty states. The tabs follow the ARIA tab pattern with arrow-key moves,
controls are at least 44 px, statuses are text (never colour alone), and the layout wraps at phone width.

## 6. Tests

| What | Where | Count |
|---|---|---|
| Matching (exact, possible, not a shared first name, nothing to other tenants or anon), registration reuses the identity; resolution (distinct with reason, audited, not suggested again; merge Owner-only, moves visits, marks the record, refused when used outside the hospital or with an open visit; API cannot set the mark or move a visit, not even the owner role outside the merge); encounter type, source, referral, follow-up; routing (reason, history, thread, status unchanged; refused when closed, for the pharmacy, another tenant, outside the unit); allergies; documents (**acceptance flow**: draft, sign, edit refused for the author, for the API and for the database owner, correction needs a reason, original intact, amendments traceable with author and role, audited); **unauthorized document access** (reception, pharmacy, lab, another tenant, a branch, anon; outside the unit scope); timeline kinds and role filtering; **cross-tenant and cross-facility patient access** (timeline, encounters, search) | `apps/carefind/src/test/hospital/hospitalPatientRecord.db.test.js` (PGlite, real roles) | 22 |
| Earlier hospital DB suites, unchanged | `apps/carefind/src/test/hospital/*.db.test.js` | 90 |
| Screen: search → confirm → record; role tabs; sign then amend; new document; routing and refusal; load failure and empty; duplicate review | `modules/hospital/PatientRecord.test.jsx` | 8 |
| Rules and requests | `modules/hospital/services/record.test.js`, `repositories/record.test.js` | 12 |
| Reception: duplicate warning and confirmation, exact match uses the existing record, kind of visit and referral | `pages/dashboard/hospital/__tests__/hospitalScreens.test.jsx` | +3 |
| Navigation | `lib/__tests__/permissions.hospital.test.js` | +1 |

**Results:**
- CareHub: 4131 tests passed; lint 0 errors (340 warnings, as before); build OK.
- CareFind: 3612 passed, 72 skipped (as before).

**Manual test plan (after the deploy):**
1. **Reception:** register "Ada Obi" with a new phone number that ends like her existing one. The warning lists her
   record. Choose "Use this record". Register as an emergency referral with "Referred by" filled.
2. **Patient Records (as the Nurse):** find Ada and confirm her identity. Record a penicillin allergy; the context
   panel shows it in red.
3. **As the Doctor:** write a progress note and sign it. "Edit draft" is gone. Add a correction without a reason:
   refused. Add it with a reason: the original text is unchanged above it.
4. **Timeline:** as the Doctor, it shows the visit, vital signs, the note, the correction and the allergy. As the
   Receptionist, only the visit and routing. As the Pharmacist, no notes.
5. **Routing:** as the Receptionist, route the open visit to Cardiology with a reason. The Visits tab shows the route;
   the queue status is unchanged.
6. **Duplicates (Owner):** on the Possible duplicates tab, mark one pair as different people. It is no longer
   suggested.

## 7. Security implications

- **No access widens.** Every read is limited to the hospital's clinical staff (`hospital_can`) within the unit scope,
  each record kind to the modules that already read it. Reception gets no clinical content: no documents, no
  allergies, and no consultation detail in the timeline.
- **The new tables** have row-level security, no anon privileges, no client writes, and no deletes; all writes go
  through checked functions that take the author from the session.
- **Merging** is Owner-only, needs a reason, is refused when unsafe, and is recorded and audited.
- **Search** requires two characters and is limited to 50 rows.
- **The duplicate check** returns names and phones of the same hospital's patients to its clinical staff, who can
  already search clients.

## 8. Remaining

- **Merge reversal.** There is no automatic reversal yet; the moved visit ids are kept for a manual one.
- **Inpatient.** The encounter type exists; admission, ward and discharge workflow come with the inpatient module.
- **Consultation diagnoses** are still text on the consultation. Coded diagnoses and a problem list come with the
  catalogues.
- **Triage allergy text.** Triage's free-text allergy field is not converted into `patient_allergies` rows; staff
  record allergies on the record.
