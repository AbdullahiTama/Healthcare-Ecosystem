# Hospital Model Phase 1: Foundation

**Status:** **applied to production on 2026-11-29** in three ordered parts (versions 20261129185125, 20261129190212,
20261129190446), and probed live as the real hospital roles (rolled back). The app was already deployed. Evidence is in
the migration header. One defect was found and fixed during the apply: the `closed_at` backfill. Its regression test
is in `hospitalFoundation.db.test.js`.

**Builds on:** [Hospital-Phase-0.md](Hospital-Phase-0.md) (applied 2026-11-17) and the second audit,
[Hospital-Model-Audit-2026-11-29.md](Hospital-Model-Audit-2026-11-29.md) (findings N1–N19). This phase is the audit's
"Phase 0.5" (server-side hardening) and the first part of its "Phase 1" (facility structure and roles), plus the
configuration-versioning and audit foundations. No later clinical module (encounter redesign, orders and results, inpatient,
reports) is built here.

## 1. Summary

| Objective | What was done | Where it is enforced |
|---|---|---|
| Hospital Model boundary | Every new table, function and policy requires a `hospital` business (`lab` also for `laboratory`, as before). The menu, the route guards and Hospital Setup follow the database's own answer (`hospital_my_access`). | Database (policies, validation triggers, function checks); frontend registry and route guards |
| Tenant, facility, branch isolation | All new rows are per business; parents, staff and units must belong to the same facility; nothing can be moved to another facility. Branches stay separate businesses: branch staff see nothing of the parent; the parent owner sees the branch (the existing owner tree). | Database |
| Department context and care relationship | Facilities can turn on **Limit clinical staff to their assigned units**: clinical staff then see and act on a visit only if it has no unit or its unit (or a parent) is one they are assigned to. Off by default. | Every clinical policy and function (`hospital_visit_in_scope`) |
| Roles | Presets added: **Radiographer** (Imaging), **Hospital Administrator** (Hospital Setup, no clinical data). Hospitals are now offered the **Pharmacist**. **Department lead** and **specialist** are unit assignments, not roles. Custom roles work as before and can be granted Hospital Setup. | Database (`hospital_role_nav`) and registry, kept equal by a test |
| Configuration foundation | Departments, units, rooms, wards, beds and service points (one hierarchy); enabled services; unit assignments; the unit-scope setting. Hospital Setup screen. | Database + Hospital Setup |
| Configuration versioning | `hospital_config_versions`: forms, workflows, templates, terminology, permissions, report layouts; draft → approved → active → retired; approved definitions frozen; one active version per key. Functions only; no screen yet (nothing consumes a configuration yet). | Database |
| Audit foundation | `hospital_audit_events` (append-only): views of the chart, configuration and permission changes, approvals, prints, exports, disclosures. No clinical content. Phase 0's `clinical_audit_log` keeps every clinical insert and update. Audit trail tab in Hospital Setup. | Database triggers and functions |
| Patient identity | Unchanged design: `clients` is the one patient record; a visit (`patients` row) refers to it. The visit now records its unit. At a hospital only reception or the owner can change a patient's details. The Doctor's chart reads the patient from the client record. | Database |
| Hardening from the audit | N3 (orders mutable by the fulfilling department), N4 (visit status and reg no writable by any role; reg no not unique), N5 (diagnosis and results in the shared thread), N6 (javascript: report links), N7 (non-atomic Triage, Lab, Imaging; duplicate lab results), N8 (silent chart failures), N9 (dead name fields), N11 (search filter escaping), N12 (no Pharmacist / Radiographer for hospitals), N14 (no audit screen), N18 (any member edits patient identity) | Database and screens |

**Not fixed here (need a clinical decision, audit Q16/Q17):** N1 (a visit sent only to the lab or imaging, or admitted,
never closes and blocks the next registration) and N2 (results are not shown on the Doctor screen; the thread now says
they are ready). Both depend on where a visit goes after results, which this phase does not invent.

## 2. Architecture

```
businesses (tenant = facility; branches are child rows)
 ├── hospital_services            which clinical services the facility provides (no row = on)
 ├── hospital_facility_settings   restrict_to_assigned_units
 ├── hospital_units               department / unit / service_point / ward / room / bed   (parent_id hierarchy)
 │     └── hospital_staff_assignments ── staff        (is_lead = department lead)
 ├── hospital_config_versions     form / workflow / template / terminology / permissions / report_layout
 └── hospital_audit_events        append-only

clients (the patient) 1 ── n patients (one visit: unit_id → hospital_units, closed_at) ── triage, consultations,
                                                                                         prescriptions, lab_*, imaging_requests,
                                                                                         patient_messages
```

Who may do what is answered by four database helpers, each SECURITY DEFINER and answering only for the caller:

| Helper | Answers |
|---|---|
| `hospital_member(business)` | signed in, a member or owner of the business, and the business is a hospital |
| `hospital_can_configure(business)` | the Owner, the Hospital Administrator preset, or a custom role with `hospital-setup` |
| `hospital_clinical_modules(business)` / `hospital_can(business, modules…)` | the clinical modules of the caller: business type, then **service enabled**, then Owner or role (`hospital_role_nav`) |
| `hospital_visit_in_scope(visit)` | the unit scope (always true unless the facility restricts it) |

`hospital_my_access(business)` returns `{ modules, can_configure }` for the app. `useHospitalAccess` reads it and
`BusinessDashboard` passes it to `getNavItems` as `context.hospitalAccess`. If the call fails (offline, or the
migration not yet applied), the role registry decides, as before; the database enforces access either way.

There is no hospital-specific API middleware: CareHub's API for clinical data *is* PostgREST under RLS plus SECURITY
DEFINER functions (no Vercel handler touches a hospital table). Authorization therefore lives in the database, the one
place every client (screen, script, direct API call) passes through.

## 3. Database changes (`supabase/migrations/carehub_20270208_hospital_foundation.sql`)

New tables: `hospital_units`, `hospital_services`, `hospital_facility_settings`, `hospital_staff_assignments`,
`hospital_config_versions`, `hospital_audit_events`.

New columns: `patients.unit_id` (FK to `hospital_units`, `NO ACTION`), `patients.closed_at` (set when the visit leaves the
open states; backfilled from `created_at` for closed visits).

New constraints and indexes: `patients (business_id, reg_no)` unique; `imaging_requests.report_url` https only (`NOT VALID`:
existing rows kept, new writes checked); unit names unique among siblings; one assignment per staff and unit; one active
configuration version per key.

Triggers:

| Trigger | On | Does |
|---|---|---|
| `hospital_guard_direct_write` | patients, prescriptions, lab_requests, imaging_requests, lab_results | Refuses direct API writes outside the flows: a visit opens at reception/triage and only Triage's `at_triage → at_doctor` update is allowed directly; prescriptions are never updated directly; lab requests only `pending → completed`; imaging requests only the report fields while pending; one lab result per pending request |
| `patients_unit_and_closure` | patients | The visit's unit must be an active department/unit/ward/service point of its hospital; maintains `closed_at` |
| `clients_guard_hospital_identity` | clients | At a hospital, only the Owner or reception change identity columns; other business types untouched |
| `hospital_units_validate`, `hospital_config_row_validate`, `hospital_config_versions_guard` | the new tables | Hospital only; same facility; no cycles; beds only in wards or rooms; no moving between facilities; status transitions of versions |
| `hospital_config_audit_row` | units, services, settings, assignments | `config_change` / `permission_change` events (column names, not values) |
| `hospital_staff_audit`, `hospital_roles_audit` | staff, roles | `permission_change` at hospitals only (role, previous role, status; a role's nav) |

Functions (all `authenticated`; each checks the caller): `hospital_my_access`, `record_hospital_triage`,
`complete_lab_request`, `complete_imaging_request`, `hospital_encounter_summary` (logs a `view`),
`record_hospital_audit_event` (print / export / disclose; detail limited to `format` and `recipient_kind`),
`hospital_config_create_draft`, `hospital_config_update_draft`, `hospital_config_transition`. Re-created with the unit scope
and unchanged signatures: `register_hospital_visit` (also takes `unit_id`; unique reg no), `complete_hospital_consultation`,
`dispense_prescription` (thread messages no longer contain the diagnosis). Re-created policies: all Phase 0 clinical
policies, each with `hospital_visit_in_scope`.

Outside the hospital tables: `adr_tracker_recipients` (ADR, carehub_20261114) is re-created with
'Radiographer' and 'Hospital Administrator' added to its list of presets that cannot open the PV Tracker. The body is
otherwise unchanged. That list mirrors `permissions.js`, and `routeReview.test.js` (now reading the latest definition)
fails if they drift. The pre-check compares the live body's md5 first.

Assumptions, recorded in the migration header:
- Services cover only what has a module today (outpatient, pharmacy, laboratory, radiology). Emergency, inpatient,
  theatre and others are added with their modules, not before, so no switch does nothing.
- A missing service row means "on", so existing hospitals keep every screen.
- The unit scope is off by default. The Owner always sees every visit. A visit without a unit is visible to all clinical
  staff of the hospital, so registration without a department keeps working.
- The visit's copy of the patient's details (Phase 0) stays as a database-maintained projection used by search. The app
  now reads the patient from the client. Dropping the copy waits for the encounter naming decision (audit Q11).

## 4. Frontend changes

| File | Change |
|---|---|
| `src/lib/permissions.js` | `hospital-setup` module (hospital only); presets Radiographer and Hospital Administrator; hospitals offered Pharmacist, Radiographer, Hospital Administrator; `getNavItems` honours `context.hospitalAccess`; `HOSPITAL_SCOPED` |
| `src/modules/hospital/useHospitalAccess.js` (new) | Reads `hospital_my_access` for hospitals and laboratories |
| `src/pages/dashboard/BusinessDashboard.jsx` | Passes the answer to the menu and guards; waits for it; `/dashboard/hospital-setup` route |
| `src/modules/hospital/HospitalSetup.jsx` (new) | Services, Departments & wards, Staff assignments, Audit trail; loading, error and empty states; keyboard tabs; wraps on phones |
| `src/modules/hospital/repositories/index.js`, `repositories/setup.js` (new) | The new functions and tables |
| `src/modules/hospital/services/index.js`, `services/setup.js` (new) | Access parsing, triage vitals, https links, department options, setup rules mirroring the database, audit text, new staff messages |
| `Reception.jsx` | Departments from Hospital Setup when configured (the visit records its unit), else the built-in list |
| `Triage.jsx` | One request (`record_hospital_triage`); nurse name from the session (typed field removed); triage only for patients waiting for it; grids collapse on phones |
| `Doctor.jsx` | Chart through `hospital_encounter_summary` (audited; patient from the client); a failed load is shown with a retry and a warning not to assume no allergies; the ignored Doctor Name field removed; grids collapse on phones |
| `Lab.jsx`, `Imaging.jsx` | One request each (`complete_lab_request`, `complete_imaging_request`); https-only links, rendered only when https; failed thread loads and sends are shown |
| `src/services/supabase.js` | Removed `updatePatient`, `getTriage`, `addTriage`, `updateLabRequest`, `addLabResult`, `updateImagingRequest` (no caller; the database refuses those writes); `getPatients` search escapes `,()*%` |
| `src/utils/modulePrefetch.js` | New module and roles |

## 5. Authorization changes (who gains or loses what)

| Who | Change |
|---|---|
| Hospital Owner | Gains Hospital Setup. Loses nothing |
| Hospital Administrator (new preset), or a custom role with Hospital Setup | Configures the facility and reads its audit trail. No clinical module, no patient data |
| Radiographer preset (new) | Imaging (a custom role of that name already could) |
| Pharmacist at a hospital | Now offered when adding staff (the database already mapped the role to Rx Inbox) |
| Clinical staff | Unchanged, except: no direct API writes outside the flows (§3); when the facility restricts units, only their units' visits |
| Hospital Cashier, Manager, Nurse, Doctor, Lab Technician | Can no longer edit a patient's identity on the Patients screen (Owner and Receptionist can) |
| Every role, any service switched off | Loses that service's screens and records |
| Other business types | No change. Staff role changes and roles at hospitals only are audited |
| Platform admins | Read-only on everything new |

## 6. Tests

| What | Where | Count |
|---|---|---|
| Boundary, tenant and IDOR, facility and branch, roles, service activation, unit scope, direct-write guards (audit P1–P9 inverted), the functions, patient identity, audit events, configuration versions | `apps/carefind/src/test/hospital/hospitalFoundation.db.test.js` (PGlite, the real migrations and live helper grants) | 35 |
| Phase 0 suites, unchanged and still passing | `apps/carefind/src/test/hospital/*.db.test.js` | 37 |
| Registry boundary, navigation follows the database, hospital roles, **JS presets = SQL presets** (parses the migration) | `apps/carehub/src/lib/__tests__/permissions.hospital.test.js` | 8 |
| Repository requests | `apps/carehub/src/modules/hospital/repositories/phase1.test.js` | 7 |
| Pure rules | `apps/carehub/src/modules/hospital/services/phase1.test.js` | 9 |
| Hospital Setup screen and `useHospitalAccess` | `apps/carehub/src/modules/hospital/HospitalSetup.test.jsx` | 9 |
| Reception registration regression, Triage, Doctor chart | `apps/carehub/src/pages/dashboard/hospital/__tests__/hospitalScreens.test.jsx` | 7 |

`permissions.test.js` was updated for the deliberate changes (role list, hospital roles, hospital nav count).

**Manual test plan (after the migration and deploy, on a test hospital):**

1. As the Owner, open Hospital Setup. Add a department, a ward inside it and a bed inside the ward. A bed at top level
   is refused. Deactivate the bed.
2. Register a patient choosing the new department. The visit shows it. Register another with a duplicate registration
   number: refused with the message.
3. Switch Laboratory off. The Lab Technician's menu loses Laboratory, and opening `/dashboard/lab` lands on their
   dashboard. Switch it back on.
4. Assign the Doctor to the department and turn on "Limit clinical staff to their assigned units". A second doctor, not
   assigned, no longer sees that patient; a patient without a department is still visible to both. Turn it off.
5. Triage a patient: no nurse-name field, and the triage row shows the nurse's name. Search a discharged patient in
   Triage: no Start Triage button.
6. Doctor: open the patient. The allergies show. Complete a consultation with a lab test. Signed in as the
   Receptionist, the thread says "Consultation complete. Sent to: lab." with no diagnosis.
7. Lab: submit results once. A second submission is refused. Imaging: a `javascript:` link is refused; an https link
   is accepted and shown.
8. As the Owner, the Audit trail lists the view, the setup changes and the assignment.
9. Invite a Hospital Administrator and a Radiographer. Check the server accepts these preset names (§9). The
   administrator sees Hospital Setup and no patients.
10. On a phone-width screen, use Hospital Setup, Triage and the Doctor chart.

## 7. Migration instructions

1. **Pre-check** (live, read-only):
   - `select business_id, reg_no, count(*) from patients group by 1, 2 having count(*) > 1;` must return nothing;
   - `select md5(prosrc) from pg_proc where proname = 'adr_tracker_recipients';` must match the body in carehub_20261114.
2. **Rehearse**: run the migration inside a transaction that ends with a raised error. Probe signed in as each real
   hospital role (Owner, Receptionist, Nurse, Doctor, Lab Technician, Pharmacist), a pharmacy owner and anon, as
   Phase 0 did:
   - each screen's write succeeds through its function;
   - the direct writes in §3 are refused;
   - `hospital_my_access` returns the expected modules.
3. **Apply** with owner approval. Record the version in the header's STATUS line.
4. **Probe again** live, rolled back.
5. **Deploy** the app (push to `main`). The new screens call the new functions, so the migration must be live first.
   The currently deployed screens keep working between steps 3 and 5. Every direct write they make stays allowed:
   - Triage's insert and `at_triage → at_doctor`;
   - Lab's one result per pending request, then `pending → completed`;
   - Imaging's report fields while pending;
   - thread notes.

   The only new refusal is an imaging link that is not https, which is intended.

**Rollback:** in the migration header. Re-running carehub_20270124/25 restores the previous policies and functions. The
new tables and columns are kept as evidence.

## 8. Remaining risks and decisions

| Risk / decision | Note |
|---|---|
| **Order of release** | Pushing the app before the migration breaks Triage, Lab and Imaging saves and the Doctor chart (functions missing). Apply first. |
| **Preset names at the server** | Staff invitations validate roles in a live-only function (`create_staff_invitation`; its source is not in the repository). If it refuses "Radiographer" or "Hospital Administrator", the owner can create custom roles of those names (the database honours custom roles). To verify at step 9 of the test plan. |
| N1, N2 (open visits that never close; results not shown to the doctor) | Need the clinical lead's answer on the post-results workflow (audit Q16) |
| Who reads the diagnosis | The thread no longer carries it. Whether pharmacy, lab or imaging should see it is audit Q17 |
| Parent-business owners and platform admins read clinical data | Unchanged. Views through `hospital_encounter_summary` are audited; direct table reads are not (Postgres has no read trigger). Audit Q13 |
| Clinical access when a subscription lapses | Not tied to plan state (audit Q12) |
| One email, one staff record | A clinician still cannot work at two facilities (audit Q14) |
| Encounter naming (`patients` → `encounters`) | Deferred (audit Q11). The visit's copy of patient details remains as a database-kept projection |
| Configuration versions have no consumer yet | The storage, governance and audit are in place. Each later phase that makes forms, workflows, templates or terminology configurable reads the active version |
| Four-eyes approval | Not required: the approver is recorded, but may be the author. An owner/clinical-governance decision |
| Scope cost | `hospital_visit_in_scope` runs per row in policies; fine at today's volumes (tens of visits). Revisit with an index-backed membership table if hospitals grow to many thousands of open visits |
