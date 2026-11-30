# Hospital Model: Laboratory

**Status:** **applied 2026-11-30** (versions 20261130155844 … 20261130161014, seven parts) and probed live; see §Live evidence. It is part of `carehub_20270216_hospital_orders_results`,
which was extended into the laboratory module before any apply (one migration, each function defined once).
Release order:
1. apply `carehub_20270216`;
2. run a rolled-back live probe as the real hospital roles;
3. deploy the app (push to `main`).

**Builds on:** [Hospital-Orders-and-Results.md](Hospital-Orders-and-Results.md) (catalogue, orders, imaging, review),
the patient and encounter foundation, and the Phase 1 configuration and audit.

**Brief (2026-11-30):** laboratory order; a configurable lifecycle; specimens; structured results; validation before
release; a critical-result framework with thresholds only from the hospital's approved catalogue; patient-record
integration; security, a workspace and tests. The report-template designer is not built.

## 1. The laboratory order

| Field | Where |
|---|---|
| Investigation order | `lab_requests` (one per visit and order) with `lab_order_items` (one per test) |
| Requesting clinician | `requested_by` (name), `requested_by_id` (user), `requested_by_staff_id` (staff record) |
| Patient and encounter | `patient_id` (the encounter), the client through the encounter |
| Priority | `priority` (routine, urgent; the Doctor's "stat" is urgent) |
| Requested tests | `lab_order_items`: the catalogue key and version, or a name when the test is not in the catalogue |
| Department | `requesting_department` (the visit's department when ordered) |
| Timestamps | ordered (`created_at`), and on each line: accepted, processing, resulted, validated, released, reviewed, cancelled; on each specimen: collected, received, rejected |
| Status | the line's lifecycle status (§2); the request is pending until every line is released or cancelled |

## 2. Lifecycle

```
requested ─▶ accepted ─▶ collected (sample collected) ─▶ processing ─▶ completed ─▶ validated ─▶ released ─▶ reviewed
   (optional)                          (optional)                                  (or at validation)
cancelled: from any state before release, with a reason (doctor or laboratory)
```

The status codes are the stages of the brief and nothing more. The hospital chooses its optional steps in Hospital
Setup › Clinical forms › Laboratory workflow (`workflow / lab_lifecycle`, versioned and approved like all
configuration):

| Setting | Default (until set) | Effect |
|---|---|---|
| `require_acceptance` | off | the laboratory accepts a test before its specimen is collected |
| `require_specimen` | on | results are entered only from a received specimen |
| `processing_step` | off | a test is marked processing before results are entered |
| `release_on_validation` | off | validation releases at once (otherwise release is a separate step) |
| `validator_must_differ` | off | the person who entered the results cannot validate them |
| `validator_roles` | none (any laboratory member) | only staff with these roles validate |
| `critical_ack_minutes` | not set (no escalation) | time to acknowledge a critical result before it escalates |
| `escalate_to_roles` | none (every doctor) | who an escalation names |

**Entering results never releases them.** A test with results is `completed`; it reaches the clinician only after
validation and release. A change before release, and an amendment after it, needs a reason. An amendment is
validated and released again, and meanwhile the doctor keeps seeing the released result (marked "amendment in the
laboratory").

## 3. Specimens

`lab_specimens`: type (from the catalogue when every test names the same one, else entered), an accession number
(`S<yymmdd>-<6 hex>`), collected (when, by whom: the laboratory or a nurse; the time may be recorded afterwards, not in
the future), received (when, by whom: the laboratory), or rejected (when, by whom, the reason). A rejection frees its
tests for a new collection and tells the doctor which tests need a new sample. A specimen whose results were entered
cannot be rejected; those results are amended or cancelled instead. Nurses get the list of tests to collect
(`hospital_specimens_to_collect`), which never contains results.

## 4. Results

`lab_result_entries` (who, when, the reason for a change, an overall comment) and `lab_result_values` (one per component:
the value as a number or text, the unit, the reference range applied, the flag, a comment). Flags are computed by the
database from the catalogue version on the order and the patient's recorded sex and age (see the orders document §3).
Nothing is flagged without a range from the hospital's approved catalogue.

## 5. Validation and release

| Step | Who | Refused when |
|---|---|---|
| Validate (`validate_lab_results`) | a laboratory member whose role is allowed | not completed; the validator entered the results and the hospital requires a second person; the role is not in `validator_roles` |
| Release (`release_lab_results`) | a laboratory member | not validated |

Release makes the validated entry visible to the clinician. That visibility is enforced in three places: the
policies on `lab_result_entries` and `lab_result_values`, `hospital_visit_results`, and `hospital_patient_results`. The
laboratory always sees every entry. Imaging reports follow the same rule (`imaging_reports` policy,
`released_entry_no`).

## 6. Critical results

| Part | How |
|---|---|
| Flagging | a value below the critical low or above the critical high of the range applied, or a choice marked critical, in the hospital's approved catalogue |
| Clinician notification | on release, `critical_result_alerts` names the requesting clinician; the alert shows first in their "Critical results to acknowledge" and in the laboratory's panel; a message tells the visit's thread (never the value) |
| Contact | `record_critical_contact`: who was contacted and how (for example, a call) |
| Acknowledgement | the doctor's acknowledgement with the action taken closes the alert; the result becomes reviewed |
| Escalation | when the hospital sets `critical_ack_minutes`, an unacknowledged alert escalates (level + 1, a new due time, the roles named) whenever the laboratory or a doctor opens a worklist (`hospital_escalate_critical_alerts`) |
| Audit trail | `critical_result_events`: notified, viewed (the doctor opened the visit's results), contacted, escalated, acknowledged, superseded (an amended result released) |

**Limitation:** escalation runs when someone opens a worklist, not on a timer. Background jobs with retries (the
notifications phase, audit A49) will run the same function on a schedule. Escalation is to roles shown in the app;
no SMS or email is sent.

## 7. Patient record

- The visit: `hospital_visit_results` (the Doctor) shows each test's status, its specimen state and, once released,
  its values.
- The longitudinal record: Patient Records › Results (`hospital_patient_results`, doctors): released results across
  every visit at the hospital.
- The timeline: released lab results.
- The requesting clinician also sees the order's progress in the doctor's results panel, before any result is released.

## 8. Security

| Who | Can | Cannot |
|---|---|---|
| Laboratory | accept; collect, receive, reject specimens; process; enter, change, amend; validate (if allowed); release; record contact; read every entry | order; acknowledge; see imaging |
| Nurse (triage) | collect a specimen; see what to collect and the specimens | see lines, results, alerts or the order trail; receive, reject, enter, validate, release |
| Doctor | order; cancel before release; read statuses and released results; acknowledge; record contact | collect, receive, enter, validate, release; read unreleased values; the laboratory's request detail |
| Reception, pharmacy, imaging | nothing here | |
| Anyone, the database owner included | | change or delete an entry, a value, an event, a review; change a closed alert or a rejected specimen; withdraw a released result |

Direct writes are withdrawn; every change is a function that checks the role, the unit scope and the state. Another
hospital, a branch and anon see nothing.

**Audit:** the order trail (`lab_order_events`, every status change by trigger and every specimen event), the
critical-result trail, the hospital audit (`hospital_audit_events`: specimen created, request viewed, results entered,
validated, released, acknowledged, patient results viewed) and the row log (`clinical_audit_log`).

## 9. Workspace (Lab, hospitals)

| Part | What |
|---|---|
| Queues | Pending orders (accept, collect), Specimens (to receive), Processing (received; start processing or enter), Validation, Release, Done; counts and urgency |
| Patient context | name, number, sex and age (and whether ranges by sex or age apply), visit type and department, requesting clinician and department, time, the doctor's notes, the hospital's workflow, whether the user may validate |
| Specimens | accession, type, collected, received, rejected (reason required) |
| Result entry | per component, the range applied and the flag shown before saving, a comment per component and overall; changes and amendments with a reason |
| Validation and release | select tests, validate (optional note), release |
| Critical results | open alerts, overdue and escalated marked, the contact log |
| Order trail | every status and specimen event |

Doctor: "Critical results to acknowledge" and "Results to review" above the queue; the visit's results with statuses.
Hospital Setup: the laboratory workflow. Stand-alone laboratory businesses keep their earlier bench.

## 10. Tests

| Level | What | Where | Count |
|---|---|---|---|
| Integration (database) | the default lifecycle end to end, with what the doctor sees at each step; optional steps; validator roles; specimen rejection and recollection; amendments and visibility; critical alerts (contact, escalation, acknowledgement, no timer); the patient record; laboratory permissions; unauthorised viewing; result modification; audit logs | `apps/carefind/src/test/hospital/hospitalLaboratory.db.test.js` (PGlite, real roles) | 12 |
| Integration (database) | ordering, catalogue, flags, imaging, review (updated for the lifecycle) | `apps/carefind/src/test/hospital/hospitalOrdersResults.db.test.js` | 16 |
| Unit | lifecycle defaults and next steps, queues, alerts, specimens, comments, workflow checks | `modules/hospital/services/results.test.js` | 15 |
| Component | queues, critical panel, patient context, collection, receipt and rejection, entry with comments and flag, validation blocked for the enterer or a role, release, changes, cannot be done, load failure | `modules/hospital/results/LabWorkspace.test.jsx` | 10 |
| Component | Patient Records › Results; Hospital Setup › Laboratory workflow | `PatientRecord.test.jsx`, `ClinicalFormsSetup.test.jsx` | +1, changed |
| End to end | the real Lab workspace and doctor's results panel, through the real repository, on the migrated database as the real roles: order, collect, receive, enter a critical value, validate, release, see it only then, acknowledge with the action taken; the trail, alert events and audit | `modules/hospital/results/laboratory.e2e.test.jsx` | 1 |

**Results:**
- All 166 hospital DB tests pass (stable over repeated runs).
- CareHub: 4205 passed; lint 0 errors (329 warnings, as before); build OK.
- CareFind: 3666 passed, 72 skipped; lint 0 errors (345 warnings, as before).

**Defects caught before release:**
- A released result could be withdrawn by setting its released entry to nothing (a `<` comparison is not true for
  NULL). The guard now refuses any change of a released entry except forward.
- A nurse could not see the tests to collect, because lab lines are hidden from nurses (they carry the critical flag).
  The nurse now reads `hospital_specimens_to_collect`, which never contains results.

**Manual test plan (after the deploy):**
1. Hospital Setup › Clinical forms: a lab test with a numeric component and critical limits, specimen "Blood"; the
   Laboratory workflow with acceptance on, a second person to validate, and 15 minutes to acknowledge.
2. Doctor: order the test.
3. Lab › Pending orders: accept, collect (the type is Blood), then Specimens: receive. Reject a second specimen with a
   reason and check that the test returns to Pending orders.
4. Processing: enter a value below the critical limit (the flag shows); save. The doctor's results panel shows
   "Completed" and no value.
5. Validation: the same person cannot validate; a second member validates. Release.
6. Doctor: "Critical results to acknowledge" shows it; the visit shows the value; acknowledging without a note is
   refused; acknowledge with the action taken. Lab › Done shows it reviewed.
7. Leave a second critical result unacknowledged past 15 minutes, reopen the Lab: it shows escalated.

## Live evidence (2026-11-30)

Applied in seven parts (`carehub_20270216_hospital_orders_results_part1` … `part7`, versions 20261130155844 …
20261130161014) before the app was deployed.

- **Definitions:** all 50 functions in the migration matched the file (normalized md5, one overload each). RLS is on for all
  nine new tables. The backfill gave both live lab requests their order lines (4 lines) and the live imaging request
  its status.
- **Probe:** rolled back, with no rows left behind. It ran as the QA hospital's real roles on an `at_doctor` visit.
  The test catalogue entry's limits were arbitrary numbers, not clinical values.

| Step | Result |
|---|---|
| Owner activates the catalogue entry; doctor orders it | active; visit `at_lab`; line `requested` |
| Lab enters results before a specimen | refused |
| Nurse records results / reads the line / receives | refused (42501) / 0 rows / refused |
| Nurse collects from the collection list | specimen type `Blood`, taken from the catalogue |
| Lab receives, records a critical-low value | received; flag `critical_low` |
| Release before validation | refused |
| Doctor before release | status `completed`, 0 values (table and visit results); validation refused |
| Another business's owner | 0 lines, 0 values, empty worklist; detail refused |
| Lab validates, releases | released; critical alert on the lab's list |
| Doctor after release | value and flag visible; result in the inbox |
| Acknowledge without a note / with a note | refused / alert acknowledged, line `reviewed` |
| Doctor or database owner edits a value; database owner deletes the trail | refused |

- **Trail:** requested › collected › completed › validated › released › reviewed.
- **Alert:** notified, viewed, acknowledged.
- **Audit:** specimen create, result edit, approve, release, acknowledgement.

## 11. Remaining

- Escalation on a schedule, and SMS or email notification (notifications phase).
- Specimen labels and barcode printing; analyser interfaces.
- Report templates and printed or PDF lab reports (the documents phase).
- Reflex testing, panels ordered as groups, delta checks: not built (each needs approved clinical rules).
- Retire `complete_lab_request` for hospitals once the deployed app no longer calls it.
