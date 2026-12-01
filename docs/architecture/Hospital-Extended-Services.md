# Hospital Model: Extended Hospital Services

**Status:** written 2026-12-01; **not applied**. Migration `supabase/migrations/carehub_20270220_hospital_extended_services.sql`.

**Builds on (all applied):**
- [Hospital-Phase-1-Foundation.md](Hospital-Phase-1-Foundation.md): units (department, unit, room, ward, bed, service point), services, unit scope, audit.
- [Hospital-Patient-and-Encounter-Foundation.md](Hospital-Patient-and-Encounter-Foundation.md): encounters, `inpatient` reserved as a type, signed documents.
- [Hospital-Nursing-and-Consultation.md](Hospital-Nursing-and-Consultation.md): reassessment while `admitted`, nursing notes, care plans.
- [Hospital-Pharmacy.md](Hospital-Pharmacy.md): structured prescriptions with a `ward` setting, dispensing events, the `medication_administrations` table with no writer yet.
- [Hospital-Continuity-and-Communication.md](Hospital-Continuity-and-Communication.md): appointments, tasks, handover, post-discharge messages.

## 1. Owner decisions (2026-12-01)

| Question | Decision |
|---|---|
| Who approves admissions and manages beds | **The existing roles.** A doctor requests; a doctor or the Owner approves (a nurse who leads the ward, by unit assignment, may also approve). Nurses and Reception allocate, move and release beds. No new role. |
| How an inpatient stay is recorded | **A new inpatient visit.** Approval opens an `inpatient` encounter linked to the earlier visit (`previous_encounter_id`); the earlier visit closes as `admitted_to_ward`. |
| Chronic-care examples | **Blank examples.** Hospital Setup offers "Start from example" (hypertension, diabetes): a *draft* register with a name and the items to track. Intervals, targets and schedules are empty until the clinical lead fills them in and approves. |

## 2. Configuration (spec §8)

| Level | How it is respected |
|---|---|
| Hospital / facility | Every row has `business_id`; every function checks that the caller is a member with the right module at that business, and that every unit, bed, staff member, encounter and prescription named belongs to it. |
| Branch | Branches are separate businesses (Phase 1). A branch's staff see nothing of the parent; the parent's owner sees the branch through the existing owner tree. |
| Department | The inpatient encounter's unit is its **ward**, so the existing unit scope (`hospital_visit_in_scope`) applies to every inpatient record; procedures, referrals and register enrolments carry a unit too. Internal referrals are answered by the destination unit's staff. |
| Service activation | Four new services in `hospital_services`: `inpatient`, `procedures`, `referrals`, `chronic_care`. **They are off until the hospital turns them on** in Hospital Setup (the original four stay on by default). Every function and every read policy checks the service. `hospital_my_access` now also returns `services`. |

## 3. Admission, wards and beds (spec §1, §2)

```
consultation (Admit) ─┐
doctor's request ─────┴─▶ hospital_admissions: requested ──decline──▶ declined (earlier visit back to the doctor)
                                   │ approve (ward chosen)            └─cancel──▶ cancelled
                                   ▼
               inpatient encounter (status admitted, unit = ward) ; earlier visit closes "admitted_to_ward"
                                   │ allocate bed ── transfer (ward or bed, documented) ── release
                                   ▼
               discharge (needs a signed discharge summary) ─▶ encounter discharged, bed released
```

| Part | Rule |
|---|---|
| Request | A doctor, on an open non-inpatient visit, with a reason and urgency (routine, urgent, emergency) and optionally a ward. A signed consultation with the **Admit** disposition creates the request itself (trigger), so the doctor's existing screen keeps working. One active admission per patient. |
| Approval | A doctor or the Owner, or a nurse who is lead of the chosen ward. Needs a ward (an active `ward` unit). Opens the inpatient encounter (registration number `IP-…`, attending clinician). |
| Decline | Needs a reason. A visit that the consultation had set to `admitted` returns to the doctor (`at_doctor`), with a note in the visit thread (no diagnosis), so it is never stranded open (audit N1 for admissions). |
| Beds | A bed is a `bed` unit under the ward (directly or through a room). Its state (`available`, `cleaning`, `out_of_service`) is kept in `hospital_bed_states`. **Double allocation is impossible:** one open allocation per bed and one per admission (partial unique indexes), and the functions lock the bed first. A bed that is occupied cannot be put out of service. |
| Transfer | Ward to ward or bed to bed, in one transaction: the old bed is released, the transfer is documented (reason, condition summary, outstanding actions; required when the ward changes) and the new bed allocated. The encounter's unit follows the ward, so the unit scope follows the patient. |
| Who | Allocate, transfer, bed state: Reception, Nurse (Triage module), Doctor, Owner. Reception sees the bed board and patient names, never clinical content. |

## 4. The inpatient record (spec §3)

| Part | Where |
|---|---|
| Daily reviews | Doctor's **progress notes** (signed `clinical_documents`). The ward list shows, per patient, whether a doctor signed one today. No new note type, no second editor. |
| Observations | The nursing reassessment (`record_triage_assessment`, already allowed while `admitted`), with the hospital's configured observation list. |
| Nursing notes, care plans | Unchanged (nursing module). |
| Handover | Care Coordination's structured handover (continuity), per ward. |
| Transfer documentation | `hospital_transfers` (above). |
| **Medication administration** | `hospital_record_administration`: a nurse or doctor charts a dose against a **ward** prescription item of the stay. |

**Prescribing, dispensing and administration stay separate:**
- **Prescribing** is still only the doctor's (`issue_prescription`, consultation).
- **Dispensing** is still only the pharmacy's (`dispense_prescription_items`).
- **Administration** is a new function:
  - It never changes a prescription or stock.
  - It is refused on a take-home prescription, and on one that is pending, awaiting clarification, rejected or cancelled.
  - A dose can be charted as **given** only once the pharmacy has supplied the medicine (partially or fully dispensed). Held, refused, omitted and not available need a reason.
  - A scheduled dose cannot be charted as given twice.
  - Entries are never changed; a wrong entry is marked *entered in error* with a reason (`medication_administration_voids`).
  - The pharmacist cannot chart, and the nurse can neither prescribe nor dispense.

## 5. Discharge (spec §4)

`hospital_discharge_summaries` (one per admission) with normalized lines:
- `hospital_discharge_items`: diagnoses (principal, secondary), procedures, referrals, follow-up;
- `hospital_discharge_medications`: the **medication reconciliation**.

| Step | Rule |
|---|---|
| Start | A doctor starts the draft; it is pre-filled from the stay: the consultations' diagnoses, completed procedures, referrals, follow-ups, and **every prescription item of the stay** (ward and take-home), each still to be decided. |
| Reconcile | Each medicine is *continue*, *change*, *stop* or *new*; change and stop need a reason. Medicines the patient brought from home can be added (`source = pre_admission`). |
| Sign | Refused unless there is a diagnosis, discharge instructions, a follow-up (an item or a plan), every medicine is decided, and **every prescription item of the stay is in the reconciliation** (checked again at signing). |
| After signing | The summary and its lines **cannot change, even for the database owner**; corrections are addenda (with a reason for a correction). |
| Discharge | Needs a signed summary and no procedure in progress ("incomplete discharge" is refused, with what is missing). Records the destination (home, another facility, against advice, deceased), releases the bed and closes the encounter (`discharged`), which also triggers the continuity post-discharge message. |

## 6. Procedures (spec §5)

`requested → scheduled → in_progress → completed`, or `cancelled` (with a reason). Each change is kept in `hospital_procedure_events`.

| Step | Rule |
|---|---|
| Request | A doctor; name (and optional code), indication, urgency, optional unit and the admission. |
| Schedule | A doctor or Reception; time, duration, room or unit, performer (a doctor). Refused if the performer or the room already has an overlapping procedure. Rescheduling needs a reason. |
| Pre-procedure assessment | A doctor or nurse; fit to proceed (yes/no) and a summary, plus the answers to the hospital's **own checklist** (`form/procedure_checklist`, configured and approved in Setup). No checklist is built in. |
| Consent | A doctor records who gave it (patient, guardian or representative), how (written or verbal), the risks discussed, and optionally a reference to the paper form; it can be withdrawn with a reason. |
| Start | A doctor. Needs the latest assessment to be "fit to proceed", and consent in force. If consent could not be obtained, the doctor must write why (recorded and audited as a consent exception); **the system does not decide when that is acceptable**. |
| Procedure note | Completing writes a **signed** `procedure_note` (the existing document, amended only by addendum or correction). |
| Post-procedure observations | A nurse or doctor; labelled values, once the procedure has started. |

No clinical protocol is built in: no checklist content, fasting rules, observation frequencies or consent rules.

## 7. Referrals (spec §6)

`sent → acknowledged → accepted | declined → completed` (with an outcome), or `cancelled`. Each change is kept in `hospital_referral_events`.

| Part | Rule |
|---|---|
| Create | A doctor: reason, clinical summary, urgency, and either a unit of this hospital (internal) or a named destination (external). A signed consultation with **Refer to Specialist** creates an external referral from its destination and reason. |
| Internal | The destination unit's doctors acknowledge, accept or decline (with a reason) and record the outcome; with unit restriction on, only staff assigned to that unit (or the Owner). |
| External | The referring side records what the other facility reports: acknowledgement, acceptance or decline, and outcome. |
| Cancel | The referring doctor or the Owner, with a reason, before an outcome. |

## 8. Chronic disease registers (spec §7)

A register is a configuration version (`template / register.<key>`), drafted, approved and activated like every other hospital configuration:
- **Measures**, **screenings** and **immunisations**: each has a code and a label; an interval in days is optional.
- **Education topics.**
- A **review interval**, which is optional.

The database checks only the shape. An item with no interval is never reported as a gap, except immunisations and education, which are due once.

| Part | Rule |
|---|---|
| Enrolment | A doctor or nurse enrols a patient in an active register (once at a time), optionally with a department; ending needs a reason. |
| Entries | Reviews, measures, screenings, immunisations, education: an item of the register, a value or note, the time, and optionally the visit. Never changed; *entered in error* with a reason. |
| Care gaps | Computed from the active definition and the entries: review overdue, measure or screening overdue, immunisation or education never recorded. Reception sees the gap (the item's label) without any values. |
| Recalls | "Create recalls" turns gaps into recall rows (idempotent). Reception books them (with a Care Coordination appointment) or closes them. A recall closes itself when the matching entry is recorded. |
| Examples | "Start from example" in Setup creates a draft (hypertension: blood pressure, weight; diabetes: HbA1c, fasting glucose, weight, foot check, eye check) with **no intervals and no targets**. |

## 9. Security

- Every new table has RLS on, no client write grant and no deletes. Only SECURITY DEFINER functions write; they take the author from the session, check the service, the module and the unit scope, and audit.
- **Reads:**
  - admissions, beds and transfers: Reception (no clinical fields), Nurse, Doctor;
  - discharge summaries, the medication chart, procedures and their clinical parts: Nurse, Doctor (the chart also the Pharmacist);
  - referrals: Doctor, and Reception for the status of external ones;
  - registers: Doctor and Nurse, and Reception for the care-gap and recall lists without values.
- The unit scope applies through the encounter's unit (the ward).
- Signed discharge summaries, procedure notes, administrations, entries and every event table are immutable (a trigger, even for the database owner).
- No function sends anything to a patient. The existing continuity post-discharge message (fixed wording) is the only patient contact.

## 10. Re-created functions (checked by hash before apply)

| Function | Change |
|---|---|
| `hospital_service_enabled` | New services default off. |
| `hospital_my_access` | Adds `services`. |
| `hospital_config_shape_problem` | Adds `form/procedure_checklist` and `template/register.*`. |

The `hospital_services`, `encounters.source` and audit-event check constraints are widened. Nothing else existing changes. The trigger on `consultations` is new: AFTER INSERT, and it does nothing while the services are off.

## 11. Tests

`apps/carefind/src/test/hospital/hospitalExtendedServices.db.test.js` (PGlite, the real migrations and roles):
- bed conflicts (same bed twice; two beds for one patient; an occupied bed out of service);
- transfer (documented; the scope follows the ward);
- discharge, incomplete discharge, and medication reconciliation (unreconciled, missing item, signed immutability);
- MAR rules (prescribing / dispensing / administration separation);
- referral lifecycle and procedure lifecycle;
- service activation;
- unauthorized access, and tenant and facility isolation.

The app's screens have their own tests.

## 12. Remaining

- **The patient timeline** still shows admission and referral from the consultation only; the new records are shown on their own screens.
- **Recall messages to patients** (a fixed-wording continuity purpose) are not built; recalls are worked by Reception.
- **Bed cleaning after discharge** is not automatic (no rule is invented); staff set the state.
- **Clinical content** still needs the clinical lead: the procedure checklist, register intervals and targets, and the consent-exception policy.
