# Hospital Model Phase 3: the Clinical Record

**Status:** **applied to production 2026-11-29**. `carehub_20270211_hospital_clinical_record` was applied first and
probed live as the real hospital roles (rolled back), then the app was deployed. Evidence is in the migration header.

**Builds on:** [Hospital-Phase-2-Encounter.md](Hospital-Phase-2-Encounter.md). In the dependency plan
([Hospital-Model-Audit-2026-11-29.md](Hospital-Model-Audit-2026-11-29.md) §M) this is step 3, the clinical-document
framework, before the patient-level record (allergies), catalogues and orders.

## 1. What changes

| Change | Detail |
|---|---|
| **Signed consultations** | `consultations.signed_by_id`, `signed_by_name`, `signed_at`, set by `complete_hospital_consultation` from the session. Existing consultations take `signed_at = created_at` and the doctor's name. Consultations stay insert-only (no UPDATE policy since Phase 0). |
| **Addenda** | `consultation_addenda`: a signed note on a consultation (1–4000 characters). Written only through `add_consultation_addendum`, by a doctor of the hospital with the visit in scope; the author comes from the session. Never changed or deleted: no UPDATE or DELETE privilege, plus a guard trigger. Doctors read them. They carry the consistency and clinical audit triggers, and each one writes a `sign` event to the hospital audit trail. |
| **Longitudinal record** | `hospital_encounter_summary` returns `history` to doctors: every encounter of the same client at this hospital, within the doctor's unit scope, newest first, each with its signed consultations and their addenda. The Doctor screen shows "Patient record: earlier visits", with an "Add addendum" form on each consultation. |
| **Views of orders audited** | Opening a lab request, a scan or a prescription calls `record_hospital_audit_event(visit, 'view', { record })`. The doctor's chart was already audited inside the database. These app-recorded views are best-effort: a direct API read is not caught. |
| **Clinical change trail** | `hospital_clinical_changes(business, limit)` lists `clinical_audit_log` entries (which kind of record, created or changed, by whom, when, which columns), never values. It is for the Owner and platform admins only, and is shown in Hospital Setup › Audit trail. |

## 2. Security implications

No access widens:
- History reaches only doctors of the same hospital, within their unit scope.
- Addenda follow the consultation read policy.
- The change trail returns column names to those who could already read `clinical_audit_log`.
- The extra `record` detail is limited to a short code.

## 3. Tests

| What | Where |
|---|---|
| Signing (new and backfilled); addenda (doctor only, immutable, no direct insert, audited); history (doctor only, same hospital, signed consultations and addenda); view events (detail limited); clinical change trail (Owner only, column names) | `apps/carefind/src/test/hospital/hospitalClinicalRecord.db.test.js` (6) |
| `chartHistory`; `addAddendum`, `recordView`, `clinicalChanges` requests | `modules/hospital/services/phase3.test.js`, `repositories/phase1.test.js` |
| Doctor's Patient record card and signing an addendum; Audit tab change trail | `pages/dashboard/hospital/__tests__/hospitalScreens.test.jsx`, `modules/hospital/HospitalSetup.test.jsx` |

**Manual test plan:**

1. **Earlier visits:** for a returning patient, the Doctor screen lists their earlier visits, each consultation with
   who signed it and when.
2. **Addendum:** add one to an earlier consultation. It appears with your name, and there is no way to edit it.
3. **View audit:** open a lab request, a scan and a prescription. As the Owner, the Audit trail lists the views.
4. **Change trail:** as the Owner, "Clinical record changes" lists the visit and consultation changes, with no values.

## 4. Release

1. Apply the migration.
2. Run a rolled-back live probe as the real roles.
3. Push to deploy.

Rollback is in the migration header: re-run the three function definitions of carehub_20270209 and drop the two new
functions. The addenda and the signed columns are kept as clinical evidence.

## 5. Remaining

- **Read audit for direct reads:** it would need every clinical read moved behind functions.
- **Addenda on triage and on results:** they come with result validation and release (orders and results phase).
- **Access for parent-business owners and platform admins** is unchanged (audit Q13).
