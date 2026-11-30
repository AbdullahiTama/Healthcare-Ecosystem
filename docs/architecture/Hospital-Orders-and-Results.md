# Hospital Model: Catalogues, Orders, Results and Review

**Status:** **applied 2026-11-30** as part of `carehub_20270216` (seven parts, versions 20261130155844 … 20261130161014), probed live as the real hospital roles; see [Hospital-Laboratory.md](Hospital-Laboratory.md) §Live evidence. Release order:
1. apply `carehub_20270216_hospital_orders_results` (compatible with the deployed app);
2. run a rolled-back live probe as the real hospital roles;
3. deploy the app (push to `main`);
4. later, a tightening migration retires the earlier one-step result functions for hospitals (§8).

**Owner decisions (2026-11-30):**
- Lab and imaging together.
- Each hospital enters and approves its own catalogue. No clinical values (units, reference ranges, critical limits)
  are shipped with the software.
- Diagnoses stay free text this phase (a code set is its own decision: licence and content).
- Stand-alone `laboratory` businesses keep their current Lab bench unchanged.

**Laboratory module:** the lab lifecycle (acceptance, specimens, processing, validation before release, critical
alerts, the patient record) is in [Hospital-Laboratory.md](Hospital-Laboratory.md); it supersedes §1 steps 3–4 and the
lab rows of §2 below, which describe this document's first version.

**Builds on:**
- [Hospital-Phase-1-Foundation.md](Hospital-Phase-1-Foundation.md): versioned configuration (draft → approved →
  active), `hospital_can`, unit scope, audit events;
- [Hospital-Phase-2-Encounter.md](Hospital-Phase-2-Encounter.md): the visit returns to the doctor when its orders are
  done (audit Q16);
- [Hospital-Nursing-and-Consultation.md](Hospital-Nursing-and-Consultation.md): the consultation that places orders.

## 1. Workflow

1. **Catalogue (Hospital Setup › Clinical forms):** the owner or a hospital administrator adds lab tests and imaging
   procedures. Each entry is versioned configuration (`terminology`, keys `lab_test.<code>` and `imaging.<code>`): a
   draft, then approved, then activated. An approved version never changes; a change is a new version.
2. **Ordering (Doctor):** in the consultation. `place_orders` orders on an open visit (for the inpatient module; the
   Doctor screen orders through the consultation, so a visit never leaves the doctor's queue mid-consultation). Each
   lab test is one order line (`lab_order_items`) under the visit's lab request; each scan is one `imaging_requests`
   row. A line names the
   catalogue version it was ordered from. A test not in the catalogue can still be ordered by name; it is marked
   "not in the catalogue" and is resulted as free text.
3. **Lab bench:** per line, the scientist enters a value for each component of the test (`record_lab_results`). The
   database works out the flag from the catalogue version on the order (§3). Before release, a re-entry replaces the
   working values with a reason; after release it is an amended result (reason required) that must be released again.
4. **Release (validation):** `release_lab_results` by a lab member. If the hospital turns on two-person release
   (`workflow` › `results_release`), the person who releases cannot be the person who entered the values.
5. **Imaging:** the report (technique, findings, impression, optional https link) is entered
   (`report_imaging`, status `reported`), then released (`release_imaging`, status `completed`), with the same
   two-person setting. An amendment after release needs a reason and is released again.
6. **Cancellation:** a doctor, or the department that cannot do it, cancels a line or scan before release, with a
   reason.
7. **Back to the doctor:** when every lab line and scan of the visit is released or cancelled, the visit returns to
   the doctor's queue (the Phase 2 rule; cancelled now counts as done).
8. **Review:** the doctor sees results to review (`hospital_results_inbox`), critical first, and the visit's results
   (`hospital_visit_results`). Every released result is acknowledged by a doctor (`acknowledge_results`). A critical
   result needs a note of the action taken. An amended result needs acknowledging again.

## 2. Statuses (separate per object)

| Object | Statuses |
|---|---|
| Lab line (`lab_order_items`) | `ordered → resulted → released`; `cancelled`. An amendment moves `released → resulted` until released again. |
| Lab request (header) | `pending` until every line is released or cancelled, then `completed` (or `cancelled` if every line was) |
| Imaging request | `pending → reported → completed` (released); `cancelled`. An amendment moves `completed → reported`. |
| Review | not a status: an acknowledgement row per result version |

## 3. Catalogue content and flags

**Lab test** (`lab_test.<code>`): name, specimen (optional), and 1–40 components. Each component has a code, a label
and a kind:
- **numeric:** a unit, and up to 10 ranges. Each range applies to a sex (any, male or female) and optionally an age
  band in years, and gives any of low, high, critical low and critical high.
- **choice:** 1–20 allowed answers, each optionally marked abnormal or critical.
- **text:** free text, no flag.

**Imaging procedure** (`imaging.<code>`): name, modality, body part (optional), preparation instructions (optional).

**Flags (computed by the database, never typed):**
- The range used is the first in the list that matches the patient's sex and age. A range for a sex does not match
  a patient whose sex is not recorded, and an age band does not match a patient without a date of birth.
- Below critical low → `critical_low`; above critical high → `critical_high`; below low → `low`; above high → `high`;
  otherwise `normal`. A value equal to a limit is inside it.
- No matching range, or no limits: no flag ("no reference range").
- Choice: the answer's own mark (`abnormal`, `critical`), otherwise `normal`.

The software supplies no ranges, limits or answers. The flag is only as good as the hospital's approved catalogue,
and the screens say which range was applied.

## 4. Data

| Table | What | Changes |
|---|---|---|
| `lab_order_items` | one per ordered test: catalogue key and version (or none), name, status, who resulted, released and cancelled, critical, result version | status fields only, through the functions |
| `lab_result_values` | one per component per entry: value, unit, the range applied, flag, entry number, what it supersedes, reason | never |
| `imaging_requests` (+ columns) | catalogue key and version, modality, reported and released by/at, cancellation, result version | as above |
| `imaging_reports` | technique, findings, impression, link, entry number, what it supersedes, reason | never |
| `result_acknowledgements` | lab line or scan, result version, note, doctor, time | never |

Direct INSERT and UPDATE on `lab_requests`, `lab_results` and `imaging_requests` are withdrawn from signed-in users;
every write is a function. The new tables have no client writes.

## 5. Security

| Who | Can | Cannot |
|---|---|---|
| Doctor | order, cancel an order, read results, acknowledge | enter, release or amend results |
| Lab (Lab Technician) | read the lab worklist and catalogue; enter, release, amend, cancel lab lines | order; see imaging; acknowledge |
| Imaging (Radiographer) | the same for imaging | the same for lab |
| Owner / hospital administrator | the catalogue and the release setting | — (clinical modules as their role gives) |
| Nurse, reception, pharmacy | nothing here | |
| Anyone, the database owner included | | change a recorded value, report or acknowledgement; delete any of them |

Reads are within the unit scope. Another hospital, a branch and anon see nothing. Stand-alone laboratories are
unchanged.

## 6. App

| Screen | What |
|---|---|
| Hospital Setup › Clinical forms | Lab tests (components, units, ranges, answers), imaging procedures, the release setting |
| Doctor › Send to the lab / imaging (`results/OrderPicker.jsx`) | Search the catalogue; a test not found is ordered by name (marked); scans from the catalogue or "Other" |
| Doctor › Results to review (`results/ResultsReview.jsx`) | Above the queue: released results not yet acknowledged, by patient, critical first |
| Doctor › the visit's results | Each line with its values, the range applied and the flag; reports; acknowledge (the action taken is required for a critical result); cancel an order not yet released |
| Lab (`results/LabWorkspace.jsx`) | Hospitals: worklist (enter, release, done); per component with the range and the flag shown before saving; release selected; change or amend with a reason; cannot be done |
| Lab, stand-alone laboratory (`results/LaboratoryBench.jsx`) | The earlier bench, unchanged (moved from `pages/dashboard/hospital/Lab.jsx`) |
| Imaging (`results/ImagingWorkspace.jsx`) | Worklist (report, release, done); technique, findings, impression, https link; release; change or amend with a reason; cannot be done |
| Both workspaces (`results/PatientThread.jsx`) | The visit's message thread, as before (notes only; results are never written there) |

**States and accessibility:** each part has loading, error-with-retry and empty states. Tabs work with arrow keys,
controls are at least 44 px, flags are text (not colour alone), and the flag preview is announced (`aria-live`).

## 7. Tests and evidence

| What | Where | Count |
|---|---|---|
| Catalogue (malformed tests refused at approval; only the owner or an administrator configures; who reads the catalogue); the whole loop (order from the catalogue and by name; flags computed, the female range applied; release; back to the doctor only when everything is done, with a message carrying no values; inbox critical first; critical needs a note; acknowledgement idempotent; audit trail); flags (limits inside; sex and age selection; no range, no flag; a later catalogue version does not change an ordered test); entry rules, corrections and amendments; two-person release (lab and imaging); place_orders and cancellation; permissions (each role its part; direct writes withdrawn); integrity (even the database owner); isolation (another hospital, a branch, anon); compatibility (backfilled lines; the one-step calls; names from the deployed form); a stand-alone laboratory unchanged; timeline | `apps/carefind/src/test/hospital/hospitalOrdersResults.db.test.js` (PGlite, real roles) | 16 |
| Earlier hospital DB suites, unchanged | `apps/carefind/src/test/hospital/*.db.test.js` | 138 |
| Flags, ranges, entry checks, catalogue checks, reading the database's answers, orders | `modules/hospital/services/results.test.js` | 13 |
| Repository requests | `modules/hospital/repositories/results.test.js` | 1 |
| Lab workspace; Imaging workspace | `modules/hospital/results/LabWorkspace.test.jsx`, `ImagingWorkspace.test.jsx` | 6 + 4 |
| Setup: new lab test, ranges refused out of order | `modules/hospital/ClinicalFormsSetup.test.jsx` | +2 |
| Doctor: results with flags and https links only, critical acknowledgement, inbox; ordering from the catalogue | `pages/dashboard/hospital/__tests__/hospitalScreens.test.jsx` | 3 (replacing 1) + 1 changed |
| The Lab page for a hospital and a laboratory | `pages/dashboard/hospital/__tests__/labRoute.test.jsx` | 1 |

**Results:**
- CareHub: 4198 tests passed; lint 0 errors (329 warnings, down from 333); build OK.
- CareFind: 3654 passed, 72 skipped (16 new, the rest as before); lint 0 errors (345 warnings, as before).

**Defects caught before release:**
- Two lab requests made in one transaction share `now()`, so "the latest request" was ambiguous in a test; the tests
  select the exact line.
- A role that cannot read a line gets "not found" rather than "only the laboratory"; both refuse, and the tests
  accept either.

**Manual test plan (after the deploy):**
1. **Hospital Setup › Clinical forms:** create a lab test with one numeric component (unit, a range with low, high and
   critical limits), a lab test with a choice component, and an imaging procedure. Approve and activate each. Try
   saving a range whose low is above its high (refused).
2. **Doctor:** consult a patient; tick Laboratory and Imaging; find the tests by name, add one test not in the
   catalogue, choose the scan; save.
3. **Lab:** open the patient; enter a value below the critical limit (the flag shows before saving); enter the choice
   and the free-text result; release. Turn on two-person release in setup and check that the same person cannot
   release.
4. **Imaging:** report (findings and impression), release.
5. **Doctor:** the patient is back in the queue; "Results to review" lists the critical result first; acknowledging
   it without a note is refused; acknowledge with the action taken.
6. **Lab:** amend a released result with a reason; release again; the Doctor sees it as amended and acknowledges it
   again.

## 8. Remaining

- **Tightening:** retire `complete_lab_request` and `complete_imaging_request` for hospitals once the deployed app
  no longer calls them (stand-alone laboratories keep `complete_lab_request`).
- **Specimen collection** (collected, rejected and recollected) is not built.
- **Critical-result escalation with retries** needs the notifications phase (audit A49, phase 8).
- **Diagnosis coding** is deferred (owner decision).
- **Imaging files:** a link only; uploads come with the documents phase.
