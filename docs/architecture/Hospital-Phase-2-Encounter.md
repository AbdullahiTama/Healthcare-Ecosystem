# Hospital Model Phase 2: the Encounter

**Status:** **applied to production 2026-11-29** in the release order:
1. `carehub_20270209_hospital_encounters` as version 20261129201231, then a rolled-back live probe as the real hospital roles;
2. the app deployed (commit `1ce1104`);
3. `carehub_20270210_drop_patients_view` as version 20261129201509.

Evidence is in the migration headers.

**Owner decisions (2026-11-29):**
- Phase 2 is the encounter, before orders and results.
- Rename `patients` to `encounters` (audit Q11).
- After lab or imaging results, the visit goes back to the doctor's queue (audit Q16).

**Builds on:** [Hospital-Phase-1-Foundation.md](Hospital-Phase-1-Foundation.md),
[Hospital-Model-Audit-2026-11-29.md](Hospital-Model-Audit-2026-11-29.md) §G (the encounter decision), §M (dependency graph).

## 1. What changes

| Change | Detail |
|---|---|
| **`patients` → `encounters`** | One row = one visit of a client. The patient is the client (Phase 0). Policies, foreign keys, triggers and indexes follow the table. The 12 database functions that name the table are re-created from their committed definitions, with only the name changed (generated, not retyped). |
| Child tables keep `patient_id` | On triage, consultations, prescriptions, lab requests and results, imaging requests, messages and follow-ups, the column `patient_id` refers to the **encounter**. Renaming it would break the deployed app during the release. It is a later clean-up, recorded in §7. |
| **Attending clinician** | `encounters.attending_staff_id`: active staff of the same hospital, checked by the database, which keeps their name in `assigned_doctor`. Reception chooses from `hospital_clinicians(business)`: staff whose role grants the Doctor module. It keeps the free-text field when the hospital has none listed. |
| **Back to the doctor** (Q16) | When an encounter's last lab or imaging order is completed and it is `at_lab`, it returns to `at_doctor`, and the thread says "All results are in…". This is a trigger on the order tables, so it covers every path. Encounters already stuck are moved once by the migration. Closes A53 for results. |
| **Results on the doctor's chart** | `hospital_encounter_summary` also returns, **to a doctor only**, the encounter's lab requests with their results and its imaging requests with their reports. Links are returned only when https. The Doctor screen shows a Results card. |
| **Closing the loop** | The doctor reviews the results and completes another consultation (Discharge, Admit, Refer…). The encounter closes, and the patient can be registered again. Tested end to end. |
| **Times** | `created_at` on the nine clinical tables and `prescriptions.dispensed_at` become `timestamptz`. Live values are UTC. Closes audit D8. |
| **`follow_ups`** | Found during this work: a live clinical table (empty, unused by the app, in no migration). It still had pre-Phase-0 protections: any member of any business could use it, anon held every privilege, and deletes cascaded from the visit. It is now version-controlled and under the clinical controls: the doctor writes, reception reads, the unit scope applies, there are no deletes, anon has nothing, the visit FK is `NO ACTION`, and the consistency and audit triggers apply. |
| **Compatibility view** | `patients` becomes a read-only view over `encounters` (`security_invoker`, so the caller's row-level security applies), for the deployed app between the migration and the deploy. `carehub_20270210` drops it. |

## 2. Database (`carehub_20270209_hospital_encounters.sql`)

- **New function:** `hospital_clinicians(business)`, executable by authenticated, answering only to callers with a clinical module there.
- **New trigger function:** `hospital_results_back_to_doctor()`, AFTER UPDATE OF status on lab and imaging requests.
- **Re-created with the new table name:**
  - `hospital_visit_in_scope`, `hospital_row_matches_patient`, `hospital_audit_row`, `hospital_guard_direct_write`;
  - `patients_unit_and_closure` (now also validates the attending clinician);
  - `clients_refresh_patients`, `delete_clients`;
  - `register_hospital_visit` (takes `attending_staff_id`), `complete_hospital_consultation`, `dispense_prescription`;
  - `record_hospital_triage`, `record_hospital_audit_event`;
  - `hospital_encounter_summary` (adds results for doctors).
- **Unchanged signatures:** parameter names such as `p_patient_id` stay, so the deployed app's calls keep working.
- **Function names kept:** `patients_from_client`, `patients_unit_and_closure`, `clients_refresh_patients` and `hospital_row_matches_patient` keep their names (renaming functions brings no safety).
- **Clinical audit history:** `clinical_audit_log` rows written before the rename say `table_name = 'patients'`; new ones say `encounters`.

## 3. App

| File | Change |
|---|---|
| `src/services/supabase.js` | `getPatients` → `getEncounters`, reading `encounters` |
| `modules/hospital/repositories/index.js` | Lab and imaging lists embed the encounter (`patient:encounters(…)`); `clinicians()` |
| `modules/hospital/services/index.js` | `clinicianOptions`, `chartResults` (https-only links) |
| `Reception.jsx` | Attending Doctor list (free text when none) |
| `Doctor.jsx` | Results card (lab lines, summary, imaging report, https link, pending count) |
| `Triage.jsx` | Reads encounters |
| `Lab.jsx`, `Imaging.jsx` | The confirmation says the patient returns to the doctor when all tests are in |

## 4. Tests

| What | Where | Count |
|---|---|---|
| Rename and view (RLS through the view, read-only, anon refused), timestamptz, guards follow the table, client refresh, `delete_clients`, attending clinician (list, validation, name kept), back to the doctor (only after the last order; not for admitted), results for the doctor only, close and re-register, backfill, `follow_ups`, view dropped | `apps/carefind/src/test/hospital/hospitalEncounter.db.test.js` | 11 |
| Earlier hospital suites, unchanged | `apps/carefind/src/test/hospital/*.db.test.js` | 73 |
| Attending-doctor list and fallback; Results card with https-only links | `apps/carehub/src/pages/dashboard/hospital/__tests__/hospitalScreens.test.jsx` | +3 |
| `clinicianOptions`, `chartResults`; `clinicians()` request | `modules/hospital/services/phase2.test.js`, `repositories/phase1.test.js` | +4 |

A defect caught by these tests before anything was applied: the generated rename also renamed
`public.patients_unit_and_closure` (prefix match). It created an unattached copy, so the attending clinician's name
was never kept. Fixed, and the name check is now pinned by the attending-clinician test.

**Manual test plan (after the deploy):**

1. **Reception:** the Attending Doctor list shows the hospital's doctors. Register a patient with one; the list shows
   their name.
2. **Order and complete:** the doctor sends the patient to the lab and imaging. Complete the lab only: the patient
   stays at the lab. Complete the imaging: the patient is back in the doctor's queue, and the thread says the
   results are in.
3. **Review and close:** open the patient. The Results card shows the lab results and the report (a link only if
   https). Complete a consultation with Discharge, then register the same patient again: accepted.
4. **Role check:** as the Nurse, the chart shows vitals and no results.

## 5. Security implications

No access widens:
- `hospital_clinicians` returns the names of doctors to the hospital's own clinical staff.
- The compatibility view grants SELECT only, runs with the caller's rights and inherits the encounter policies.
- Results reach only doctors (as the table policies already say).
- `follow_ups` narrows from every member, plus anon grants, to doctor and reception.

## 6. Release steps

1. **Pre-check** (in the migration header):
   - the session time zone is UTC;
   - exactly the 12 listed functions name `patients`;
   - no view depends on the clinical `created_at` columns.
2. **Apply `carehub_20270209`.** The deployed app keeps working: it reads `patients` (now the view) and embeds
   `patient:patients(…)`, and its function calls are unchanged.
3. **Probe live (rolled back).** As the real hospital roles:
   - register with a doctor;
   - complete orders, and check the encounter returns to the doctor;
   - check the doctor's chart shows the results.
4. **Deploy the app** (push to `main`).
5. **Apply `carehub_20270210`** (drops the view).

**Rollback:** in the migration header. Rename back, re-run the earlier function definitions, drop the new trigger
and function.

## 7. Remaining

- **Rename `patient_id` → `encounter_id` on the child tables.** It needs compatibility for the deployed app on seven
  tables, so it is left for a later clean-up.
- **The visit's copy of the patient's details.** The database still keeps it, for search. Dropping it needs a search
  function over clients and encounters.
- **Admitted encounters still have no exit.** That comes with the inpatient module.
- **No doctor acknowledgement of results yet.** Review, acknowledgement and critical results are the orders-and-results
  phase.
- ~~No encounter type yet.~~ Done in [Hospital-Patient-and-Encounter-Foundation.md](Hospital-Patient-and-Encounter-Foundation.md)
  (outpatient, emergency, specialist, follow-up; inpatient reserved for its module).
