# Hospital Model: Prescription and Hospital Pharmacy

**Status:** **applied to production 2026-11-30**, in the release order:
1. `carehub_20270214_hospital_pharmacy` applied (versions 20261130110751, 20261130111026, 20261130111232 and
   20261130111345);
2. a rolled-back live probe as the real hospital roles passed (prescribe, query and answer, verify, full and partial
   supply from stock, unavailable, completion, permissions, integrity, isolation);
3. the app deployed (push to `main`, commit `ec5a987`; Vercel succeeded).

Evidence is in the migration header.

**Tightening step, not yet applied:** `carehub_20270215_hospital_pharmacy_retire_one_step` withdraws the one-step
`dispense_prescription` from signed-in users (see §7). It is safe to apply now that the deployed app no longer calls it.

The app deployed before this release kept working between steps 1 and 3:
- `complete_hospital_consultation` keeps its signature. A medicine list without quantities (the earlier form) is
  accepted, with the quantity unknown.
- `dispense_prescription` (the earlier Rx Inbox button) still dispensed in one step. It recorded each remaining item
  as dispensed without stock, as before, and said so on the event. `carehub_20270215` withdraws it.

**Builds on:**
- [Hospital-Nursing-and-Consultation.md](Hospital-Nursing-and-Consultation.md) (consultation, clinical context);
- [Hospital-Patient-and-Encounter-Foundation.md](Hospital-Patient-and-Encounter-Foundation.md) (patient, encounter,
  timeline);
- [Stock-Ledger.md](Stock-Ledger.md) (the single stock-writing function).

## 1. Workflow

1. **Doctor:** prescribes in the consultation (`complete_hospital_consultation`), or later on an open visit
   (`issue_prescription`, which can also replace a prescription the pharmacy queried). The prescription is signed
   with the doctor's name, role and time.
2. **Pharmacy queue:** `hospital_pharmacy_queue` lists prescriptions to review, to dispense, waiting for the
   prescriber, and those recently closed. Each row shows outstanding items and whether the patient has allergies.
3. **Pharmacist review** (`review_prescription`):
   - **verify**: the prescription is ready to dispense;
   - **ask the prescriber**: requires a question, and the doctor sees it under "Pharmacy queries";
   - **reject**: requires a reason.

   The doctor answers (the prescription goes back for review), cancels it with a reason, or writes a replacement
   (`respond_prescription_review`, `issue_prescription`).
4. **Dispensing** (`dispense_prescription_items`, verified prescriptions only):
   - each item is supplied in full or in part, from stock;
   - or it is recorded **unavailable** with a reason.
5. **Completion:** when every item is supplied or recorded unavailable, the prescription is dispensed. The visit is
   then discharged if nothing else is open (the earlier rule).
6. **Medication record:** `hospital_patient_medications` (Patient Records › Medicines) and the patient timeline.

**Statuses:** `pending → verified → partially_dispensed → dispensed`. The other statuses are
`clarification_requested`, `rejected` and `cancelled`. A dispensed or cancelled prescription cannot be reopened.

## 2. Three medication events, kept apart

| Event | Table | Written by | Never changes |
|---|---|---|---|
| **Prescribing** | `prescriptions` (signature, setting, status) and `prescription_items` (one row per medicine) | `hospital_write_prescription`, through the consultation or `issue_prescription` | Items and prescriber: always. Prescription: only status, reviewed by/at, dispensed by/at and closed_at move. |
| **Pharmacist review** | `prescription_reviews` (verified, clarification requested or answered, rejected, cancelled; note, who, role, when) | the review functions | always |
| **Dispensing** | `dispensing_events` (dispensed with quantity, product, batch and stock movement; or unavailable with reason; who, role, when) | `dispense_prescription_items` | always |
| **Administration** | `medication_administrations` (given, held, refused, omitted, not available; against the item) | **nobody yet**: created for the inpatient module | always |

A prescription's status is the pharmacy's progress on it. It is never used to record whether a dose was given.

## 3. Prescription data

`prescription_items` holds, per medicine:
- the medicine name, generic name, strength and dosage form;
- the dose, route, frequency and duration;
- the quantity to supply, and instructions;
- `product_id`: the hospital's own product, by id; no product record is copied.

The prescription holds:
- the prescriber (user, staff and role) and `signed_at`;
- the encounter (`patient_id`) and the consultation;
- the setting: **ward** for an admitted patient or a consultation that admits, else **take_home**;
- the prescription it replaces.

**Required fields:** the doctor's form requires the dose, frequency and quantity on every line, and the database
requires them whenever quantities are sent. Earlier prescriptions were given items from their medicines list, with
the quantity unknown.

## 4. Inventory integration

- **The catalogue:** the doctor searches the hospital's own `products` (as before). The line keeps the product's id,
  and the pharmacist may name another product of the hospital that was actually supplied.
- **The stock ledger:** each dispensed quantity goes through `apply_stock_change`, the single stock-writing function,
  with:
  - movement type `dispense` (added to `stock_movements_type_check`);
  - source `hospital_dispense`, the prescription as source id and the dispensing event as source line;
  - key `dispense:<event id>`.
- **Its own rules apply:** never below zero (the pharmacist dispenses what is on hand, then records the rest
  unavailable or supplies it later), and a batch-tracked product needs its batch.
- **The boundary:** the dispensing event links to its stock movement, and the movement names the prescription. The
  pharmacy never writes `products.stock` itself, and the stock screens are unchanged.
- **Medicines not in stock:** a medicine with no product (typed free) can still be supplied. The event then records
  no stock movement, and the screen says so.
- **No invented rules:** no substitution, interaction or dose rules are applied. The pharmacist's review is the
  judgement, and it is recorded.

## 5. Traceability

`hospital_prescription_detail(prescription)` returns the full trace:
- the patient (client) and the encounter (visit number, status, type);
- the consultation and the prescriber (name, role, signed time), and whether this prescription replaces or was
  replaced by another;
- each item, with what was dispensed and what is still to supply;
- every review, and every dispensing event with its stock movement (before and after quantities).

Viewing it is audited. The hospital audit trail records:
- `sign`: prescribing;
- `approve`: reviews;
- `release`: dispensing;
- `edit`: the doctor's answer or cancellation;
- `view`: opening the detail.

The patient timeline shows each review and each dispensing event.

## 6. App

| Screen | What |
|---|---|
| Rx Inbox → `modules/hospital/pharmacy/PharmacyWorkspace.jsx` | **Queue views:** To review, To dispense, Waiting for the prescriber, Recently closed. **Prescription view:** the patient and allergies (alert), the prescriber's notes, and each medicine with its supply status and stock on hand. **Review:** verify, ask, or reject (text required). **Dispensing:** quantity per medicine, the batch for a tracked product, or "cannot be supplied" with a reason. **Record:** every event, with its stock movement. |
| Doctor › each medicine line | Strength, dosage form, dose*, frequency*, duration, route, quantity to supply*, instructions |
| Doctor › Pharmacy queries (`PharmacyQueries.jsx`) | Shown when the pharmacy is waiting on a doctor: answer, cancel (reason), or write a replacement starting from the original lines |
| Patient Records › Medicines | The medication record (doctors and the pharmacy) |
| Shared `Card` | Now passes `aria-*`, `data-*` and `id` attributes (CODE_AUDIT A58) |

**States and accessibility:** every part has loading, error-with-retry and empty states. The ARIA tabs work with
arrow keys, controls are at least 44 px, and the allergy banner is an alert.

## 7. Security

| Who | Can | Cannot |
|---|---|---|
| Doctor | Prescribe, answer, cancel, replace; read prescriptions, the trace and the medication record | Review or dispense |
| Pharmacist (Rx Inbox) | Read the queue and trace; review; dispense | Prescribe, answer for the prescriber, change a prescription or item |
| Nurse, reception, lab | Nothing here (administration will be the nurse's in the inpatient module) | |
| Anyone, the database owner included | | Change what was prescribed or by whom, an item, a review or a dispensing event; reopen a closed prescription; delete any of them |

Direct INSERT and UPDATE on `prescriptions` are withdrawn, and the new tables have no client writes. Until
`carehub_20270215` is applied, a pharmacy member can still call the earlier one-step `dispense_prescription` directly,
skipping review and stock; that migration withdraws it from signed-in users (a rollback of the app needs one `GRANT`). The new tables
are read only by the doctor and pharmacy modules (medication administration also by triage), within the unit scope.
Another hospital, a branch and anon see nothing.

The stock ledger keeps its own boundary (`SECURITY INVOKER`, products RLS). A direct `apply_stock_change` call by a
member is a stock edit, as it already was; it is not a dispensing event.

## 8. Tests

| What | Where | Count |
|---|---|---|
| Full trace (queue; dispensing before verification refused; partial supply limited by stock; unavailable needs a reason; completion; ledger rows with source, key and actor; the trace function; audit events); batch-tracked product and another hospital's product; medication record, timeline, ward setting; clarification (only a doctor answers); rejection, replacement and cancellation; discharge on cancellation; prescriber and pharmacist permissions; structured lines; integrity (even the database owner); a closed prescription stays closed; no administration writes; the one-step dispense withdrawn (pharmacist, owner, doctor refused); tenant and facility isolation | `apps/carefind/src/test/hospital/hospitalPharmacy.db.test.js` (PGlite, real roles, the live stock ledger, whose `apply_stock_change` matches production by md5) | 11 |
| Earlier hospital DB suites, unchanged | `apps/carefind/src/test/hospital/*.db.test.js` | 127 |
| Pharmacy workspace: views, review, dispensing rules, batch, refusal, record, load failure | `modules/hospital/pharmacy/PharmacyWorkspace.test.jsx` | 6 |
| Doctor: structured lines (quantity required, product by id only); answering the pharmacy | `pages/dashboard/hospital/__tests__/hospitalScreens.test.jsx` | +2 |
| Rules, requests, the Medicines tab, `Card` | `services/pharmacy.test.js`, `repositories/pharmacy.test.js`, `PatientRecord.test.jsx`, `components/ui/__tests__/card.passthrough.test.jsx` | 6 + 1 + 1 + 1 |

**Results:**
- CareHub: 4172 tests passed; lint 0 errors (333 warnings, down from 339); build OK.
- CareFind: 3638 passed, 72 skipped (as before); lint 0 errors (345 warnings, as before).

A defect caught before release: dispensing events written in one call shared the same time, so their order in the
trace was undefined. They now use `clock_timestamp()`, and the trace orders by time, then line.

**Manual test plan (after the deploy):**
1. **Doctor:** consult a patient. Prescribe two stocked medicines (one more than in stock) and one typed medicine.
   Send to Pharmacy without a quantity (refused), then with quantities.
2. **Pharmacy:** the prescription is under To review, with the allergy banner. Ask the prescriber a question.
3. **Doctor:** the Pharmacy queries panel shows it. Answer.
4. **Pharmacy:** verify, then dispense:
   - the first medicine in full;
   - the second up to the stock on hand;
   - the rest of the second and the typed medicine as unavailable, with reasons.

   Inventory shows the stock reduced, and Stock History shows `dispense` movements.
5. **Record:** the prescription is dispensed and its record lists each event with "stock N → M". Patient Records ›
   Medicines and the timeline show it.

## 9. Remaining

- **Medication administration:** the table exists. The charting functions (who administers, schedules, held or
  refused doses) come with the inpatient module.
- **Returns to stock:** returning dispensed medicine is not built. It would be a `sale_reversal`-style movement with
  its own event.
- **Retire the one-step dispense:** written as `carehub_20270215_hospital_pharmacy_retire_one_step` (not yet
  applied).
- **Formulary and clinical decision support** (interactions, dose ranges) need approved hospital content and are not
  built.
