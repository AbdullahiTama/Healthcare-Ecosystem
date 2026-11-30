# Hospital Model: Nursing/Triage and Doctor Consultation

**Status:** implemented and tested; **not yet applied**. The release order is:
1. apply `carehub_20270213_hospital_nursing_consultation`;
2. run a rolled-back live probe as the real hospital roles;
3. deploy the app (push to `main`).

The deployed app keeps working between steps 1 and 3:
- it saves triage through `record_hospital_triage` (kept);
- it completes consultations through `complete_hospital_consultation`, whose signature is unchanged. A management
  plan is required only when the form sends one, and the presenting complaint falls back to triage's.

**Builds on:** [Hospital-Patient-and-Encounter-Foundation.md](Hospital-Patient-and-Encounter-Foundation.md),
[Hospital-Phase-3-Clinical-Record.md](Hospital-Phase-3-Clinical-Record.md), [Hospital-Phase-1-Foundation.md](Hospital-Phase-1-Foundation.md)
(versioned configuration).

**Next:** Pharmacy, which this work was finished and tested before starting.

## 1. Workflow

The movement statuses are unchanged; every step is a database function that writes all-or-nothing.

1. **Reception:** `register_hospital_visit` opens the visit (`at_triage`). The kind of visit and how the patient
   arrived are recorded.
2. **Nursing/Triage:** the visit appears in `hospital_nursing_queue`. A nurse takes it (`assign_triage_nurse`).
   `record_triage_assessment` records the initial assessment and moves the visit to `at_doctor`.
3. **Doctor:** the visit appears in `hospital_doctor_queue`. `complete_hospital_consultation` signs the consultation,
   books the follow-up, and sends the requests.
4. **Department service:** the lab, imaging and pharmacy work as before. When the results are in, the visit returns to
   the doctor (Phase 2), who completes it again (for example with a prescription). The pharmacy dispenses, and the
   visit closes.

While a visit is open, nurses reassess and keep the care plan, and they escalate to the doctor when needed.

## 2. Nursing/Triage

| Requirement | Where |
|---|---|
| Presenting concern (required for the initial assessment), relevant history | `triage.chief_complaint`, `triage.relevant_history` |
| Vital signs | `triage.bp`, `pulse`, `temperature`, `rr`, `spo2`, `weight`, `height`, `blood_sugar`. At least one of the first five, or one observation, is required. |
| Pain assessment | `pain_score` (whole number 0–10), `pain_location`, `pain_character` |
| Facility-approved observations | `triage_observations`, one row each, checked against the hospital's active `form/nursing_observations` (number or text, limits) |
| Assessment time | `assessed_at`: between arrival and now; defaults to now |
| Responsible staff | `nurse_staff_id`, `nurse_name`, from the session |
| Acuity/priority, configurable triage scale | `priority_code`, `priority_label`, `priority_rank`, and `scale_version_id` (the version used). The level must be on the active `form/triage_scale`. |
| Reassessment | The same function records it while the visit is under care (`at_doctor`, `at_lab`, `at_pharmacy`, `admitted`); `assessment_kind = 'reassessment'`. `reassess_due_at` is the assessment time plus the nurse's interval, or the level's interval. |
| Escalation | `clinical_escalations` (urgent/emergency, reason). Raised with an assessment or on its own (`raise_clinical_escalation`). Only a doctor acknowledges it, and resolves it with what was done (`respond_clinical_escalation`). |
| Nursing notes | `clinical_documents` with `note_type = 'nursing_note'` (foundation): signed, then amended only by addendum or correction |
| Care plans | §3 |

**No clinical protocol is supplied.** Until the hospital activates its own triage scale, three neutral levels
(Immediate, Urgent, Standard) are offered, with no criteria and no reassessment times. The nursing workspace says
the scale is not configured.

## 3. Care plans

`care_plan_items` holds, for each item:
- the identified need, the goal, the intervention, the rationale and the frequency;
- the responsible nurse or doctor (checked to be one of the hospital's);
- the review date (today or later), and the status (active, completed or discontinued);
- the author and their role.

`care_plan_events` records what happened, each with its author, role and time:
- **done**;
- **delayed** or **omitted** (a reason is required);
- **evaluation** (its text is required);
- **completed**, or **discontinued** (a reason is required). These two close the item.

An item's content never changes; a changed plan is a new item. Events never change.

`hospital_care_plan(visit)` reads the plan. The queue shows the reviews that are due.

## 4. Nursing workspace (`modules/hospital/nursing/NursingWorkspace.jsx`, route `/dashboard/triage`)

- **Queue views:** Waiting for triage, Reassessment due, Escalated, All under care. Each row shows:
  - the patient and an Emergency label;
  - the priority, the triage status and the assigned nurse;
  - when reassessment is due (or by how long it is overdue);
  - any escalation, and any care plan reviews due.

  Waiting emergencies come first, then rank (1 = most urgent), then arrival. Staff can **Take** a patient.
- **Patient:**
  - a header with active allergies;
  - tabs: Triage assessment / Reassess, Assessments (with addendum and correction), Escalation, Nursing notes,
    Care plan.
- **States:** every part has loading, error-with-retry and empty states.
- **Accessibility:** ARIA tabs with arrow keys, a radio group for the priority, controls of at least 44 px, and
  labels on every field.

## 5. Doctor consultation (`pages/dashboard/hospital/Doctor.jsx`)

| Requirement | Where |
|---|---|
| Presenting complaint (required; starts from triage's) | `consultations.presenting_complaint` |
| History of presenting illness, review of systems, examination, assessment | `hpi`, `review_of_systems`, `examination`, `assessment` |
| Diagnosis | `primary_diagnosis` (required) and `secondary_diagnosis` (text, as before; coded diagnoses come with the catalogues) |
| Management plan (required) | `management_plan` |
| Follow-up | `follow_ups` row (date today or later, clinic, reason, `booked`), linked by `consultations.follow_up_id`. It was not saved before (CODE_AUDIT A56). |
| Progress notes | `clinical_documents` with `note_type = 'progress_note'`, signed (a card on the doctor's screen) |
| Referrals | disposition "Refer to Specialist" with a destination (now required) and reason |
| Prescriptions, investigation requests | as before (`prescriptions`, `lab_requests`, `imaging_requests`) |
| Specialty templates | §6 |

**Queue.** `hospital_doctor_queue` lists escalated visits first, then rank, then arrival. Each row shows the
presenting concern, the priority and any escalation.

**Clinical context** (`DoctorContext.jsx`, built by `clinicalContext()`) shows only what bears on the consultation:
- open escalations, which the doctor can acknowledge or resolve there;
- active allergies, plus any allergy text noted at triage before this release;
- current medicines: those not yet dispensed, and those dispensed in this visit;
- the latest observations, each with its previous value where it changed;
- active care plan items.

Results and earlier visits stay as they were (Phase 2 and Phase 3). The screen does not list every past assessment;
Patient Records holds the full history.

## 6. Specialty templates and the clinical forms configuration

The forms use the existing versioned configuration (`hospital_config_versions`, Phase 1): a version goes from draft
to approved to active, an approved version never changes, and every change is audited. Only the Owner or a hospital
administrator can change it (`hospital_can_configure`). It is set up in **Hospital Setup › Clinical forms**
(`ClinicalFormsSetup.jsx`).

| Key | Shape (checked at approval by `hospital_config_shape_check`) |
|---|---|
| `form/triage_scale` | 1–10 levels. Each level has a code, a label, a unique rank (1 = most urgent) and an optional reassessment interval of 5–1440 minutes. |
| `form/nursing_observations` | Up to 40 items. Each item has a code, a label, an optional unit, a kind (number or text) and optional numeric limits. |
| `template/consultation.<specialty_name>` | A name and a specialty, then 1–30 sections. Each section has a key, a label, an optional hint and a required flag. |

- **Drafts** may be incomplete while they are written. The shape is checked when a version is approved.
- **Templates for doctors:** `hospital_clinical_forms(business)` gives doctors the active templates. A consultation
  made with a template records the template version it used. Its sections are saved in `consultation_sections`
  (label and position kept), and required sections are enforced.
- **No content is supplied:** the levels, observations, sections and hints are the hospital's own.

## 7. Clinical signing

These records never change once recorded, by any path, including the database owner:
- triage assessments and their observations;
- consultations and their template sections;
- care plan events;
- escalations, except for the status moving from open to acknowledged to resolved;
- care plan items, except for being closed.

Corrections are new rows, each with its author, role, time and (for a correction) its reason:
- `triage_amendments`, through `amend_triage_assessment`;
- `consultation_addenda` (Phase 3);
- `clinical_document_amendments` (foundation).

Direct INSERT on `triage` and `consultations` is withdrawn, so they are written only by the functions. Signatures and
amendments write `sign` events to the hospital audit trail.

## 8. Authorization

| Who | Can | Cannot |
|---|---|---|
| Nurse (Triage module) | Assess, reassess, take or assign a patient, escalate, nursing notes, care plans, amend assessments; read the visit's chart (no medicines, no history) | Complete a consultation; respond to an escalation; read consultations or their sections; see templates; configure |
| Doctor (Doctor module) | Consult, use templates, respond to escalations, progress notes, care plans, amend assessments; read the full context | Record triage assessments, take patients or raise escalations as triage; configure forms (`hospital_can_configure` is false) |
| Reception, pharmacy, lab, imaging | Their own modules | The nursing queue, clinical forms, care plans or escalations |
| Another hospital, a branch, anon | Nothing here | |

The unit scope (Phase 1) applies to every new read and write.

## 9. Tests

| What | Where | Count |
|---|---|---|
| The normal workflow end to end (registration → triage → doctor → lab → back to the doctor → pharmacy → discharged); the fallback for the deployed form; registration and the earlier triage function (regression); emergency and priority ordering, with the escalated first; reassessment (status kept, overdue shown, time window, closed visit); escalation (only doctors respond, a resolution is required, it never changes); incomplete forms (triage ×9, consultation ×6, care plan ×6); signed records and amendments (the database owner included); configuration (drafts incomplete, shape at approval, who may configure, scale, observations and templates in use, required sections, sections never change); authorization (17 checks); cross-facility (12 checks); the doctor's clinical context | `apps/carefind/src/test/hospital/hospitalNursingConsultation.db.test.js` (PGlite, real roles) | 15 |
| Earlier hospital DB suites, unchanged | `apps/carefind/src/test/hospital/*.db.test.js` | 112 |
| Nursing workspace: queue views and Take; incomplete then complete triage with the scale, pain, observations and escalation; reassessment and a refusal; correction needs a reason; escalation; care plan; unconfigured scale and load failure | `modules/hospital/nursing/NursingWorkspace.test.jsx` | 7 |
| Doctor: context (allergies, medicines, trend, escalation acknowledged); incomplete then complete structured consultation with template and follow-up; progress note; earlier tests updated to the doctor queue | `pages/dashboard/hospital/__tests__/hospitalScreens.test.jsx` | +3 |
| Clinical forms setup: set up, edit (codes, no flags saved), bad shape, approve, activate, new template | `modules/hospital/ClinicalFormsSetup.test.jsx` | 4 |
| Rules and requests | `services/nursing.test.js`, `repositories/nursing.test.js` | 11 |

**Results:**
- CareHub: 4155 tests passed; lint 0 errors (339 warnings, one fewer than before); build OK.
- CareFind: 3627 passed, 72 skipped (as before).

**Manual test plan (after the deploy):**
1. **Hospital Setup › Clinical forms (as the Owner or a hospital administrator):**
   - set up a triage scale of two levels, one with a 15-minute reassessment, then approve and activate it;
   - add an observation, a number between 3 and 15;
   - create, approve and activate a template with one required section.
2. **Reception:** register an emergency and a walk-in.
3. **Triage (as the Nurse):** the emergency is first. Take it and record a triage with:
   - no presenting concern (refused);
   - then complete: a pain score, the observation, the 15-minute level, and an escalation.
4. **Doctor:** the escalated patient is first. The context shows the allergies, the observations and the escalation.
   Acknowledge the escalation. Choose the template and send without the required section (refused). Complete it with
   a follow-up date and a lab test.
5. **Lab, then Doctor:** complete the lab. The patient is back with the doctor, who prescribes; the pharmacy
   dispenses.
6. **Triage:** after 15 minutes the patient is under "Reassessment due". Reassess them and add a care plan item.
   Record it as delayed, which asks for a reason.
7. **Patient Records:** the timeline shows the assessments, the escalation, the care plan item and the consultation.

## 10. Security implications

- **No widening of reads.** Each new table is read only by the triage and doctor modules, within the unit scope.
  Consultation sections and medicines are for doctors only.
- **Writes narrow.** Triage and consultations can only be written through their functions. Every clinical row is
  immutable after it is recorded.
- **Configuration** stays with `hospital_can_configure`, and its shape is checked before a version can be approved.
- **The audit trail** records signatures and amendments without clinical content.

## 11. Remaining

- **Retire the old triage path:** `record_hospital_triage` and the guard's direct `at_triage → at_doctor` exception
  can go once the deployed app no longer uses them (this release stops using them).
- **Coded diagnoses** and a problem list come with the catalogues and terminology.
- **Clinical rules** (early warning scores, triage criteria, observation alerts) are deliberately not built. They need
  the hospital's approved protocols, which would arrive as further configuration keys.
- **Inpatient nursing** (ward rounds, medication administration charts) comes with the inpatient module.
