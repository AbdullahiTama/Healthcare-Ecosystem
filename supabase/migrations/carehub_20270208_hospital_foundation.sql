-- ============================================================================
-- Hospital Model Phase 1: foundation. Facility structure and service activation,
-- staff unit assignments, unit-scoped clinical access, server-enforced visit
-- transitions and immutable orders, versioned configuration, and a clinical
-- audit event trail (docs/architecture/Hospital-Phase-1-Foundation.md)
--
-- STATUS: APPLIED 2026-11-29 with owner approval, in three ordered parts
--   (versions 20261129185125 part1, 20261129190212 part2, 20261129190446
--   part3; the precedent is carehub_20270131). Sent with whole-line comments
--   and indentation removed, statements unchanged. Each new table had RLS on and
--   API grants revoked in the part that created it, so none was ever exposed.
--   Part 3 also carried the closed_at fix (patients_unit_and_closure kept a
--   closed visit's empty closed_at, so part 1's backfill set nothing) and
--   re-ran the backfill: 3 closed visits stamped.
--   Pre-checks: no duplicate reg_no; no non-https report_url; the five
--   replaced function bodies equal the repository's (comments and whitespace
--   ignored), adr_tracker_recipients byte-equal.
--   No in-transaction rehearsal: the full text could not be sent in one call.
--   Instead, after applying, two rolled-back probes ran as the real QA
--   hospital roles, a pharmacy owner and anon.
--   - Access: Owner had all six modules and could configure; Receptionist,
--     Nurse, Doctor, Lab Technician and Pharmacist had exactly their one
--     module; the pharmacy had nothing.
--   - Flows: the owner added a unit; record_hospital_triage moved the visit
--     to at_doctor; the doctor's chart returned the visit, patient, triage and
--     messages; reception registered a visit.
--   - Refused: lab rewriting tests, lab discharging a patient, pharmacist
--     rewriting a prescription, a pharmacy adding a unit, anon reading units.
--     Reception reads 0 consultations.
--   - Audit: 2 audit events written. No probe rows remain.
--   Security advisor: no new error; the new SECURITY DEFINER functions are
--   executable by authenticated only (each checks its caller), none by anon.
--
-- PRE-CHECK (run live before applying; must return no rows):
--   select business_id, reg_no, count(*) from patients group by 1, 2 having count(*) > 1;
--   A duplicate registration number would stop the unique index in step 8.
--   select md5(prosrc) from pg_proc where proname = 'adr_tracker_recipients';
--   must equal the md5 of the body in carehub_20261114_adr_route_review (the
--   only definition in the repository); step 11 re-creates it from that body.
--
-- PROBLEM (Hospital-Model-Audit-2026-11-29.md, confirmed on PGlite)
-- -------
-- * N3: the department that fulfils an order can rewrite it (a pharmacist the
--   medicines, the lab the tests, imaging the scan type): UPDATE policies are
--   row-level only.
-- * N4: any clinical role can set any visit status or change the registration
--   number and payment status; registration numbers are not unique.
-- * N5: the consultation, lab and imaging writers put the diagnosis, result
--   summary and report text into patient_messages, which every clinical role
--   reads (a Receptionist cannot read consultations but reads the diagnosis).
-- * N6: imaging_requests.report_url accepts any string (a javascript: URL is
--   rendered as a link).
-- * N7: Triage (2 requests), Lab (3) and Imaging (2) are not atomic; a lab
--   result can be saved twice for one request.
-- * N18: at a hospital any member (a Cashier) can edit a patient's identity.
-- * No facility structure: departments are a hard-coded list and free text, so
--   there is no department or unit context, and every hospital has every
--   clinical service switched on.
-- * No configuration versioning; no audit of views, prints, exports,
--   disclosures, permission or configuration changes.
--
-- FIX
-- ---
--  1. Facility configuration, per hospital business (a facility is a
--     businesses row; a branch is a child businesses row, as everywhere else):
--       hospital_units: departments, units, rooms, wards, beds, service points,
--         as one hierarchy (parent_id). Never deleted: deactivated.
--       hospital_services: which clinical services the facility provides. Only
--         services that have a module today: outpatient (Reception, Triage,
--         Doctor), pharmacy (Rx Inbox), laboratory (Lab), radiology (Imaging).
--         No row = enabled, so existing hospitals keep every screen.
--       hospital_facility_settings: restrict_to_assigned_units (default off).
--       hospital_staff_assignments: staff -> unit, with is_lead (department
--         lead). A specialist is a Doctor assigned to a specialty department.
--  2. hospital_clinical_modules() now also requires the module's service to be
--     enabled, and knows the Radiographer preset (imaging). New helpers:
--     hospital_role_nav (internal), hospital_member, hospital_can_configure
--     (Owner, the Hospital Administrator preset, or a custom role with
--     'hospital-setup' ticked), hospital_service_enabled,
--     hospital_visit_in_scope, hospital_my_access (what the caller may do, for
--     the app's navigation).
--  3. Unit scope: patients gain unit_id (the department or service point of
--     the visit) and closed_at. When a facility turns on
--     restrict_to_assigned_units, clinical staff see and act on a visit only
--     when it has no unit, or its unit (or a parent of it) is one they are
--     assigned to. The Owner sees every visit. Off by default: nothing changes
--     until a facility chooses it. Every clinical policy and function applies it.
--  4. Direct writes by signed-in users (hospital_guard_direct_write):
--       patients: insert only at reception or triage; update only triage
--         moving a visit from at_triage to at_doctor (the deployed Triage
--         screen); everything else through the functions.
--       prescriptions: no direct update (dispense_prescription only).
--       lab_requests: only status pending -> completed.
--       imaging_requests: only the report fields, while pending.
--       lab_results: one per request, only while the request is pending.
--     report_url must be https (CHECK, NOT VALID: existing rows are kept).
--     (business_id, reg_no) unique.
--  5. Atomic functions for the rest of the flow: record_hospital_triage,
--     complete_lab_request, complete_imaging_request. register_hospital_visit,
--     complete_hospital_consultation and dispense_prescription are re-created
--     with the unit scope (register also takes a unit). The thread messages no
--     longer carry the diagnosis, results or report text: they say that work
--     is ready, and the record itself stays behind its role policy.
--  6. hospital_encounter_summary(visit): the visit, the patient's details read
--     from the client (the one patient record), the latest triage and the
--     thread, in one read that is written to the audit trail as a view.
--  7. clients at a hospital: name, phone, date of birth, gender, address, next
--     of kin and insurance can be changed directly only by the Owner or
--     reception (clients_guard_hospital_identity). Other business types are
--     untouched.
--  8. hospital_config_versions: forms, workflows, templates, terminology,
--     permissions and report layouts as versioned definitions (draft ->
--     approved -> active -> retired; one active version per key; approved
--     definitions cannot change). Written only through hospital_config_*
--     functions.
--  9. hospital_audit_events (append-only): view, create, edit, sign, approve,
--     release, export, print, disclose, permission_change, config_change. It
--     records who, what and which record; never clinical content (detail is
--     limited to a few keys). Written by triggers on the configuration tables,
--     on staff role and status changes and roles at hospitals, by the
--     functions above, and by record_hospital_audit_event for what the app
--     knows about (print, export, disclose). clinical_audit_log (Phase 0) keeps
--     recording every insert and update of clinical rows.
--
-- 10. adr_tracker_recipients (ADR, carehub_20261114) lists by name the preset
--     roles that cannot open the PV Tracker, mirroring permissions.js. The two
--     new presets (Radiographer, Hospital Administrator) are added to that list,
--     body otherwise unchanged, so a company staff member titled with one of
--     those names is treated the same by the menu and by tracker notifications.
--
-- WHAT DOES NOT CHANGE
-- * Every existing record is kept; nothing is dropped or deleted. The visit's
--   copy of the patient's details (patients_from_client) stays as a database-
--   maintained projection used for search; the app reads the patient's details
--   from the client. Removing it waits for the encounter naming decision
--   (audit Q11).
-- * Business types other than hospital (and laboratory for the lab module):
--   no new access, and the new tables refuse them.
--
-- WHO IS AFFECTED
-- * Hospital staff keep their screens. A direct API write outside the flows
--   above is refused (none of the screens makes one after the app deploy; the
--   deployed Triage screen's one direct update stays allowed).
-- * At a hospital, a Cashier, Manager, Nurse, Doctor or Lab Technician can no
--   longer edit a patient's identity on the Patients screen (Owner and
--   Receptionist can).
-- * Pharmacies, clinics, laboratories and every other type: no change, except
--   that a staff role change or a roles change at a hospital is now audited.
--
-- SECURITY IMPLICATIONS
-- Narrows access only, except: the Radiographer preset gains imaging (as a
-- custom role of that name already could), and the Hospital Administrator
-- preset or a 'hospital-setup' role may configure units, services, settings,
-- assignments and configuration versions (no clinical data). New SECURITY
-- DEFINER functions are executable by authenticated and each checks the caller
-- (the Phase 0 pattern); internal helpers are not executable by clients.
-- Platform admins: read-only on everything new.
--
-- ROLLBACK
-- Re-run carehub_20270124 (policies, hospital_clinical_modules) and
-- carehub_20270125 (register_hospital_visit, complete_hospital_consultation,
-- dispense_prescription); DROP TRIGGER hospital_guard_direct_write ON patients,
-- prescriptions, lab_requests, imaging_requests, lab_results; DROP TRIGGER
-- clients_guard_hospital_identity ON clients; DROP TRIGGER hospital_staff_audit
-- ON staff and hospital_roles_audit ON roles; DROP the new functions; ALTER
-- TABLE imaging_requests DROP CONSTRAINT imaging_requests_report_url_https;
-- DROP INDEX patients_business_reg_no_key. Keep the new tables and columns
-- (they hold configuration and evidence); they are unused after the rollback.
-- ============================================================================


-- ── 1. Facility configuration ─────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.hospital_units (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  parent_id   uuid REFERENCES public.hospital_units(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('department', 'unit', 'room', 'ward', 'bed', 'service_point')),
  name        text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 120),
  code        text CHECK (code IS NULL OR length(code) <= 30),
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid DEFAULT auth.uid(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hospital_units_business_idx ON public.hospital_units (business_id);
CREATE INDEX IF NOT EXISTS hospital_units_parent_idx ON public.hospital_units (parent_id);
CREATE UNIQUE INDEX IF NOT EXISTS hospital_units_sibling_name_key ON public.hospital_units
  (business_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), kind, lower(btrim(name)));

CREATE TABLE IF NOT EXISTS public.hospital_services (
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  service     text NOT NULL CHECK (service IN ('outpatient', 'pharmacy', 'laboratory', 'radiology')),
  enabled     boolean NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid DEFAULT auth.uid(),
  PRIMARY KEY (business_id, service)
);

CREATE TABLE IF NOT EXISTS public.hospital_facility_settings (
  business_id                uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  restrict_to_assigned_units boolean NOT NULL DEFAULT false,
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  updated_by                 uuid DEFAULT auth.uid()
);

CREATE TABLE IF NOT EXISTS public.hospital_staff_assignments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  staff_id    uuid NOT NULL REFERENCES public.staff(id) ON DELETE CASCADE,
  unit_id     uuid NOT NULL REFERENCES public.hospital_units(id) ON DELETE CASCADE,
  is_lead     boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid DEFAULT auth.uid(),
  CONSTRAINT hospital_staff_assignments_once UNIQUE (staff_id, unit_id)
);
CREATE INDEX IF NOT EXISTS hospital_staff_assignments_business_idx ON public.hospital_staff_assignments (business_id);
CREATE INDEX IF NOT EXISTS hospital_staff_assignments_unit_idx ON public.hospital_staff_assignments (unit_id);

-- ── 2. Access helpers ─────────────────────────────────────────────────────────

-- The caller's role nav at a business: a custom role's nav (a roles row named as the staff member's role takes
-- precedence over a preset, as getPerms), else the hospital entries of the preset (lib/permissions.js ROLES).
-- Internal: called only by the SECURITY DEFINER helpers below.
CREATE OR REPLACE FUNCTION public.hospital_role_nav(p_business_id uuid)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_role  text;
  v_perms jsonb;
BEGIN
  SELECT s.role INTO v_role
    FROM public.staff s
   WHERE s.business_id = p_business_id AND s.status = 'active'
     AND lower(s.email) = lower(btrim(auth.email()))
   LIMIT 1;
  IF v_role IS NULL THEN
    RETURN '{}'::text[];
  END IF;
  SELECT r.permissions INTO v_perms FROM public.roles r WHERE r.business_id = p_business_id AND r.name = v_role LIMIT 1;
  IF FOUND THEN
    RETURN CASE WHEN jsonb_typeof(v_perms -> 'nav') = 'array'
                THEN ARRAY(SELECT jsonb_array_elements_text(v_perms -> 'nav'))
                ELSE '{}'::text[] END;
  END IF;
  RETURN CASE v_role
    WHEN 'Receptionist'           THEN ARRAY['reception']
    WHEN 'Nurse'                  THEN ARRAY['triage']
    WHEN 'Doctor'                 THEN ARRAY['doctor']
    WHEN 'Lab Technician'         THEN ARRAY['lab']
    WHEN 'Pharmacist'             THEN ARRAY['rx_inbox']
    WHEN 'Radiographer'           THEN ARRAY['imaging']
    WHEN 'Hospital Administrator' THEN ARRAY['hospital-setup']
    ELSE '{}'::text[]
  END;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_role_nav(uuid) FROM PUBLIC, anon, authenticated;

-- Signed in, an active member (or owner) of this business, and the business is a hospital.
CREATE OR REPLACE FUNCTION public.hospital_member(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT auth.uid() IS NOT NULL AND p_business_id IS NOT NULL
     AND p_business_id IN (SELECT public.current_business_ids())
     AND EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id AND b.business_type = 'hospital')
$$;
REVOKE ALL ON FUNCTION public.hospital_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_member(uuid) TO authenticated, service_role;

-- May configure the facility (units, services, settings, assignments, configuration versions): the Owner, the
-- Hospital Administrator preset, or a custom role with 'hospital-setup' ticked. Grants no clinical data.
CREATE OR REPLACE FUNCTION public.hospital_can_configure(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT public.hospital_member(p_business_id)
     AND (coalesce(public.is_business_owner(p_business_id), false)
          OR 'hospital-setup' = ANY (public.hospital_role_nav(p_business_id)))
$$;
REVOKE ALL ON FUNCTION public.hospital_can_configure(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_can_configure(uuid) TO authenticated, service_role;

-- The caller's own active staff row at a business, if any (for "my assignments").
CREATE OR REPLACE FUNCTION public.hospital_my_staff_id(p_business_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT s.id FROM public.staff s
   WHERE auth.uid() IS NOT NULL AND s.business_id = p_business_id AND s.status = 'active'
     AND lower(s.email) = lower(btrim(auth.email()))
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.hospital_my_staff_id(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_my_staff_id(uuid) TO authenticated, service_role;

-- A service with no row is enabled: hospitals that never configured services keep every screen.
CREATE OR REPLACE FUNCTION public.hospital_service_enabled(p_business_id uuid, p_service text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT coalesce((SELECT s.enabled FROM public.hospital_services s WHERE s.business_id = p_business_id AND s.service = p_service), true)
$$;
REVOKE ALL ON FUNCTION public.hospital_service_enabled(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_service_enabled(uuid, text) TO authenticated, service_role;

-- Same contract as carehub_20270124 (the clinical modules of the caller for that business), now also requiring the
-- module's service to be enabled at a hospital, and through hospital_role_nav (adds the Radiographer preset).
CREATE OR REPLACE FUNCTION public.hospital_clinical_modules(p_business_id uuid)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_type    text;
  v_allowed text[];
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL
     OR p_business_id NOT IN (SELECT public.current_business_ids()) THEN
    RETURN '{}'::text[];
  END IF;
  SELECT b.business_type INTO v_type FROM public.businesses b WHERE b.id = p_business_id;
  IF v_type = 'hospital' THEN
    v_allowed := ARRAY(
      SELECT m FROM unnest(ARRAY['reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging']) WITH ORDINALITY AS t(m, n)
       WHERE public.hospital_service_enabled(p_business_id, CASE
               WHEN m IN ('reception', 'triage', 'doctor') THEN 'outpatient'
               WHEN m = 'rx_inbox' THEN 'pharmacy'
               WHEN m = 'lab' THEN 'laboratory'
               ELSE 'radiology' END)
       ORDER BY n);
  ELSIF v_type = 'laboratory' THEN
    v_allowed := ARRAY['lab'];
  ELSE
    RETURN '{}'::text[];
  END IF;
  IF cardinality(v_allowed) = 0 THEN
    RETURN '{}'::text[];
  END IF;
  IF public.is_business_owner(p_business_id) THEN
    RETURN v_allowed;
  END IF;
  RETURN ARRAY(SELECT m FROM unnest(v_allowed) m WHERE m = ANY (public.hospital_role_nav(p_business_id)));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_clinical_modules(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_clinical_modules(uuid) TO authenticated, service_role;

-- What the app's navigation asks for: the caller's clinical modules and whether they may configure the facility.
CREATE OR REPLACE FUNCTION public.hospital_my_access(p_business_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object(
    'modules', to_jsonb(coalesce(public.hospital_clinical_modules(p_business_id), '{}'::text[])),
    'can_configure', coalesce(public.hospital_can_configure(p_business_id), false))
$$;
REVOKE ALL ON FUNCTION public.hospital_my_access(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_my_access(uuid) TO authenticated, service_role;

-- ── 3. Visit unit and unit scope ──────────────────────────────────────────────

ALTER TABLE public.patients ADD COLUMN IF NOT EXISTS unit_id uuid;
ALTER TABLE public.patients ADD COLUMN IF NOT EXISTS closed_at timestamptz;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'patients_unit_id_fkey') THEN
    ALTER TABLE public.patients ADD CONSTRAINT patients_unit_id_fkey FOREIGN KEY (unit_id) REFERENCES public.hospital_units(id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_patients_unit_id_fk ON public.patients USING btree (unit_id);

-- Is this visit within the caller's unit scope? True unless the facility restricts clinical staff to their assigned
-- units, the visit has a unit, the caller is not the Owner, and no unit the caller is assigned to is the visit's unit
-- or one of its parents. Answers only about scope: the module checks (hospital_can) still apply.
CREATE OR REPLACE FUNCTION public.hospital_visit_in_scope(p_patient_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_business uuid;
  v_unit     uuid;
BEGIN
  SELECT p.business_id, p.unit_id INTO v_business, v_unit FROM public.patients p WHERE p.id = p_patient_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF NOT coalesce((SELECT f.restrict_to_assigned_units FROM public.hospital_facility_settings f WHERE f.business_id = v_business), false) THEN
    RETURN true;
  END IF;
  IF v_unit IS NULL OR coalesce(public.is_business_owner(v_business), false) THEN
    RETURN true;
  END IF;
  RETURN EXISTS (
    WITH RECURSIVE up AS (
      SELECT u.id, u.parent_id, 0 AS depth FROM public.hospital_units u WHERE u.id = v_unit
      UNION ALL
      SELECT u.id, u.parent_id, up.depth + 1 FROM public.hospital_units u JOIN up ON u.id = up.parent_id WHERE up.depth < 10
    )
    SELECT 1
      FROM public.hospital_staff_assignments a
      JOIN public.staff s ON s.id = a.staff_id
     WHERE a.business_id = v_business AND a.unit_id IN (SELECT id FROM up)
       AND s.status = 'active' AND lower(s.email) = lower(btrim(auth.email())));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_visit_in_scope(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_visit_in_scope(uuid) TO authenticated, service_role;

-- The Phase 0 policies, each now also within the unit scope. Inserts of a new visit (reception) have no scope yet.
DROP POLICY IF EXISTS "patients: read" ON public.patients;
CREATE POLICY "patients: read" ON public.patients FOR SELECT
  USING ((public.hospital_can(business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging') AND public.hospital_visit_in_scope(id))
         OR public.is_platform_admin());
DROP POLICY IF EXISTS "patients: move along" ON public.patients;
CREATE POLICY "patients: move along" ON public.patients FOR UPDATE
  USING (public.hospital_can(business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging') AND public.hospital_visit_in_scope(id))
  WITH CHECK (public.hospital_can(business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging'));

DROP POLICY IF EXISTS "triage: read" ON public.triage;
CREATE POLICY "triage: read" ON public.triage FOR SELECT
  USING ((public.hospital_can(business_id, 'triage', 'doctor') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "triage: record" ON public.triage;
CREATE POLICY "triage: record" ON public.triage FOR INSERT
  WITH CHECK (public.hospital_can(business_id, 'triage') AND public.hospital_visit_in_scope(patient_id));

DROP POLICY IF EXISTS "consultations: read" ON public.consultations;
CREATE POLICY "consultations: read" ON public.consultations FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "consultations: record" ON public.consultations;
CREATE POLICY "consultations: record" ON public.consultations FOR INSERT
  WITH CHECK (public.hospital_can(business_id, 'doctor') AND public.hospital_visit_in_scope(patient_id));

DROP POLICY IF EXISTS "prescriptions: read" ON public.prescriptions;
CREATE POLICY "prescriptions: read" ON public.prescriptions FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'rx_inbox') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "prescriptions: prescribe" ON public.prescriptions;
CREATE POLICY "prescriptions: prescribe" ON public.prescriptions FOR INSERT
  WITH CHECK (public.hospital_can(business_id, 'doctor') AND public.hospital_visit_in_scope(patient_id));
DROP POLICY IF EXISTS "prescriptions: dispense" ON public.prescriptions;
CREATE POLICY "prescriptions: dispense" ON public.prescriptions FOR UPDATE
  USING (public.hospital_can(business_id, 'rx_inbox') AND public.hospital_visit_in_scope(patient_id))
  WITH CHECK (public.hospital_can(business_id, 'rx_inbox'));

DROP POLICY IF EXISTS "lab_requests: read" ON public.lab_requests;
CREATE POLICY "lab_requests: read" ON public.lab_requests FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'lab') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "lab_requests: request" ON public.lab_requests;
CREATE POLICY "lab_requests: request" ON public.lab_requests FOR INSERT
  WITH CHECK (public.hospital_can(business_id, 'doctor') AND public.hospital_visit_in_scope(patient_id));
DROP POLICY IF EXISTS "lab_requests: work" ON public.lab_requests;
CREATE POLICY "lab_requests: work" ON public.lab_requests FOR UPDATE
  USING (public.hospital_can(business_id, 'lab') AND public.hospital_visit_in_scope(patient_id))
  WITH CHECK (public.hospital_can(business_id, 'lab'));

DROP POLICY IF EXISTS "lab_results: read" ON public.lab_results;
CREATE POLICY "lab_results: read" ON public.lab_results FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'lab') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "lab_results: record" ON public.lab_results;
CREATE POLICY "lab_results: record" ON public.lab_results FOR INSERT
  WITH CHECK (public.hospital_can(business_id, 'lab') AND public.hospital_visit_in_scope(patient_id));

DROP POLICY IF EXISTS "imaging_requests: read" ON public.imaging_requests;
CREATE POLICY "imaging_requests: read" ON public.imaging_requests FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'imaging') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "imaging_requests: request" ON public.imaging_requests;
CREATE POLICY "imaging_requests: request" ON public.imaging_requests FOR INSERT
  WITH CHECK (public.hospital_can(business_id, 'doctor') AND public.hospital_visit_in_scope(patient_id));
DROP POLICY IF EXISTS "imaging_requests: report" ON public.imaging_requests;
CREATE POLICY "imaging_requests: report" ON public.imaging_requests FOR UPDATE
  USING (public.hospital_can(business_id, 'imaging') AND public.hospital_visit_in_scope(patient_id))
  WITH CHECK (public.hospital_can(business_id, 'imaging'));

DROP POLICY IF EXISTS "patient_messages: read" ON public.patient_messages;
CREATE POLICY "patient_messages: read" ON public.patient_messages FOR SELECT
  USING ((public.hospital_can(business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging') AND public.hospital_visit_in_scope(patient_id))
         OR public.is_platform_admin());
DROP POLICY IF EXISTS "patient_messages: post" ON public.patient_messages;
CREATE POLICY "patient_messages: post" ON public.patient_messages FOR INSERT
  WITH CHECK (public.hospital_can(business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging') AND public.hospital_visit_in_scope(patient_id));

-- ── 4. Validation triggers for the configuration and the visit's unit ─────────

CREATE OR REPLACE FUNCTION public.hospital_units_validate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_parent public.hospital_units%ROWTYPE;
  v_cur    uuid;
  v_depth  int := 0;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.business_id IS DISTINCT FROM OLD.business_id OR NEW.kind IS DISTINCT FROM OLD.kind THEN
      RAISE EXCEPTION 'A unit cannot be moved to another facility or change its kind; add a new one instead.' USING ERRCODE = '42501';
    END IF;
    NEW.created_at := OLD.created_at;
    NEW.created_by := OLD.created_by;
  ELSE
    NEW.created_at := now();
    NEW.created_by := auth.uid();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = NEW.business_id AND b.business_type = 'hospital') THEN
    RAISE EXCEPTION 'Departments, wards and beds can only be set up for a hospital.' USING ERRCODE = '42501';
  END IF;
  NEW.name := btrim(NEW.name);
  NEW.code := nullif(btrim(coalesce(NEW.code, '')), '');
  NEW.updated_at := now();
  IF NEW.parent_id IS NULL THEN
    IF NEW.kind = 'bed' THEN
      RAISE EXCEPTION 'A bed must be placed in a ward or a room.' USING ERRCODE = '22023';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO v_parent FROM public.hospital_units WHERE id = NEW.parent_id;
  IF NOT FOUND OR v_parent.business_id IS DISTINCT FROM NEW.business_id THEN
    RAISE EXCEPTION 'That parent unit is not part of this facility.' USING ERRCODE = '42501';
  END IF;
  IF v_parent.kind = 'bed' THEN
    RAISE EXCEPTION 'Nothing can be placed inside a bed.' USING ERRCODE = '22023';
  END IF;
  IF NEW.kind = 'bed' AND v_parent.kind NOT IN ('ward', 'room') THEN
    RAISE EXCEPTION 'A bed must be placed in a ward or a room.' USING ERRCODE = '22023';
  END IF;
  -- No cycles, and a bounded depth.
  v_cur := NEW.parent_id;
  WHILE v_cur IS NOT NULL LOOP
    IF TG_OP = 'UPDATE' AND v_cur = NEW.id THEN
      RAISE EXCEPTION 'A unit cannot be placed inside itself.' USING ERRCODE = '22023';
    END IF;
    v_depth := v_depth + 1;
    IF v_depth > 8 THEN
      RAISE EXCEPTION 'Units can be nested at most 8 levels deep.' USING ERRCODE = '22023';
    END IF;
    SELECT parent_id INTO v_cur FROM public.hospital_units WHERE id = v_cur;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_units_validate() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_units_validate ON public.hospital_units;
CREATE TRIGGER hospital_units_validate BEFORE INSERT OR UPDATE ON public.hospital_units
  FOR EACH ROW EXECUTE FUNCTION public.hospital_units_validate();

-- Services, settings and assignments: hospital businesses only; an assignment links a member of this facility to one
-- of its departments, units, wards or service points, and cannot be moved afterwards (only is_lead changes).
CREATE OR REPLACE FUNCTION public.hospital_config_row_validate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_kind text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = NEW.business_id AND b.business_type = 'hospital') THEN
    RAISE EXCEPTION 'This setting exists only for a hospital.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.business_id IS DISTINCT FROM OLD.business_id THEN
    RAISE EXCEPTION 'A setting cannot be moved to another facility.' USING ERRCODE = '42501';
  END IF;
  IF TG_TABLE_NAME = 'hospital_staff_assignments' THEN
    IF TG_OP = 'UPDATE' AND (NEW.staff_id IS DISTINCT FROM OLD.staff_id OR NEW.unit_id IS DISTINCT FROM OLD.unit_id) THEN
      RAISE EXCEPTION 'An assignment cannot be moved; remove it and add a new one.' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.staff s WHERE s.id = NEW.staff_id AND s.business_id = NEW.business_id) THEN
      RAISE EXCEPTION 'That person is not a member of this facility''s staff.' USING ERRCODE = '42501';
    END IF;
    SELECT u.kind INTO v_kind FROM public.hospital_units u WHERE u.id = NEW.unit_id AND u.business_id = NEW.business_id;
    IF v_kind IS NULL THEN
      RAISE EXCEPTION 'That unit is not part of this facility.' USING ERRCODE = '42501';
    END IF;
    IF v_kind NOT IN ('department', 'unit', 'ward', 'service_point') THEN
      RAISE EXCEPTION 'Staff are assigned to a department, unit, ward or service point, not to a room or bed.' USING ERRCODE = '22023';
    END IF;
    IF TG_OP = 'INSERT' THEN
      NEW.created_at := now();
      NEW.created_by := auth.uid();
    ELSE
      NEW.created_at := OLD.created_at;
      NEW.created_by := OLD.created_by;
    END IF;
  ELSE
    NEW.updated_at := now();
    NEW.updated_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_row_validate() FROM PUBLIC, anon, authenticated;
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hospital_services', 'hospital_facility_settings', 'hospital_staff_assignments'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_config_row_validate ON public.%I', t);
    EXECUTE format('CREATE TRIGGER hospital_config_row_validate BEFORE INSERT OR UPDATE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION public.hospital_config_row_validate()', t);
  END LOOP;
END $$;

-- The visit's unit: one of this facility's active departments, units, wards or service points. closed_at records
-- when the visit left the open states (the open states of register_hospital_visit).
CREATE OR REPLACE FUNCTION public.patients_unit_and_closure()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NEW.unit_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.unit_id IS DISTINCT FROM OLD.unit_id) THEN
    IF NOT EXISTS (SELECT 1 FROM public.hospital_units u
                    WHERE u.id = NEW.unit_id AND u.business_id = NEW.business_id AND u.active
                      AND u.kind IN ('department', 'unit', 'ward', 'service_point')) THEN
      RAISE EXCEPTION 'Choose an active department or service point of this hospital.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF NEW.status IN ('at_reception', 'at_triage', 'at_doctor', 'at_lab', 'at_pharmacy', 'admitted') THEN
    NEW.closed_at := NULL;
  ELSIF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.closed_at := coalesce(NEW.closed_at, now());
  ELSE
    -- Status unchanged: keep the closing time, or take one the database sets on a closed visit that has none (the
    -- backfill below). Clients cannot reach this: direct visit updates are refused (hospital_guard_direct_write).
    NEW.closed_at := coalesce(OLD.closed_at, NEW.closed_at);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.patients_unit_and_closure() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS patients_unit_and_closure ON public.patients;
CREATE TRIGGER patients_unit_and_closure BEFORE INSERT OR UPDATE ON public.patients
  FOR EACH ROW EXECUTE FUNCTION public.patients_unit_and_closure();
UPDATE public.patients SET closed_at = coalesce(closed_at, created_at::timestamptz)
 WHERE closed_at IS NULL AND status NOT IN ('at_reception', 'at_triage', 'at_doctor', 'at_lab', 'at_pharmacy', 'admitted');

-- ── 5. Direct writes by signed-in users ───────────────────────────────────────
-- current_user is 'authenticated' for a PostgREST request and the function owner inside SECURITY DEFINER functions,
-- so the functions of this migration and Phase 0 pass untouched (the pattern of sales_guard_direct_update). The name
-- sorts before hospital_row_matches_patient and patients_from_client, so it sees the row as the client sent it.

CREATE OR REPLACE FUNCTION public.hospital_guard_direct_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_new jsonb := to_jsonb(NEW);
  v_old jsonb;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    v_old := to_jsonb(OLD);
  END IF;

  IF TG_TABLE_NAME = 'patients' THEN
    IF TG_OP = 'INSERT' THEN
      IF coalesce(NEW.status, 'at_reception') NOT IN ('at_reception', 'at_triage') THEN
        RAISE EXCEPTION 'A new visit opens at reception or triage.' USING ERRCODE = '42501';
      END IF;
      RETURN NEW;
    END IF;
    -- The one direct update the deployed Triage screen makes. Everything else goes through the functions.
    IF (v_new - 'status') = (v_old - 'status') AND OLD.status = 'at_triage' AND NEW.status = 'at_doctor'
       AND public.hospital_can(NEW.business_id, 'triage') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'A visit moves along only through Reception, Triage, the Doctor, the Lab, Imaging and the Pharmacy.' USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'prescriptions' THEN
    RAISE EXCEPTION 'A prescription cannot be changed; it is dispensed in Rx Inbox.' USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'lab_requests' THEN
    IF (v_new - 'status') = (v_old - 'status') AND OLD.status = 'pending' AND NEW.status = 'completed' THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'The tests a doctor requested cannot be changed; the lab can only complete the request.' USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'imaging_requests' THEN
    IF (v_new - ARRAY['report', 'report_url', 'performed_by', 'status']) = (v_old - ARRAY['report', 'report_url', 'performed_by', 'status'])
       AND OLD.status = 'pending' AND NEW.status IN ('pending', 'completed') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'The scan a doctor requested cannot be changed, and a completed report is final.' USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'lab_results' THEN
    IF EXISTS (SELECT 1 FROM public.lab_results r WHERE r.lab_request_id = NEW.lab_request_id)
       OR NOT EXISTS (SELECT 1 FROM public.lab_requests l WHERE l.id = NEW.lab_request_id AND l.status = 'pending') THEN
      RAISE EXCEPTION 'This lab request already has its results.' USING ERRCODE = '23505';
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_guard_direct_write() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_guard_direct_write ON public.patients;
CREATE TRIGGER hospital_guard_direct_write BEFORE INSERT OR UPDATE ON public.patients
  FOR EACH ROW EXECUTE FUNCTION public.hospital_guard_direct_write();
DROP TRIGGER IF EXISTS hospital_guard_direct_write ON public.prescriptions;
CREATE TRIGGER hospital_guard_direct_write BEFORE UPDATE ON public.prescriptions
  FOR EACH ROW EXECUTE FUNCTION public.hospital_guard_direct_write();
DROP TRIGGER IF EXISTS hospital_guard_direct_write ON public.lab_requests;
CREATE TRIGGER hospital_guard_direct_write BEFORE UPDATE ON public.lab_requests
  FOR EACH ROW EXECUTE FUNCTION public.hospital_guard_direct_write();
DROP TRIGGER IF EXISTS hospital_guard_direct_write ON public.imaging_requests;
CREATE TRIGGER hospital_guard_direct_write BEFORE UPDATE ON public.imaging_requests
  FOR EACH ROW EXECUTE FUNCTION public.hospital_guard_direct_write();
DROP TRIGGER IF EXISTS hospital_guard_direct_write ON public.lab_results;
CREATE TRIGGER hospital_guard_direct_write BEFORE INSERT ON public.lab_results
  FOR EACH ROW EXECUTE FUNCTION public.hospital_guard_direct_write();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'imaging_requests_report_url_https') THEN
    ALTER TABLE public.imaging_requests ADD CONSTRAINT imaging_requests_report_url_https
      CHECK (report_url IS NULL OR report_url = '' OR report_url ~* '^https://[^[:space:]]+$') NOT VALID;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS patients_business_reg_no_key ON public.patients (business_id, reg_no);

-- ── 6. Patient identity at a hospital ─────────────────────────────────────────
-- clients stays the one patient record (Phase 0). At a hospital, the identity columns change directly only for the
-- Owner and reception; Phase 0's functions run as their owner and pass. Inserts (a Cashier adding a customer at the
-- POS) and every other business type are untouched.

-- Answers for the caller only. SECURITY DEFINER because is_business_owner is not executable by API roles (CODE_AUDIT
-- A27: an invoker trigger calling it refused every write).
CREATE OR REPLACE FUNCTION public.hospital_may_edit_identity(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT NOT public.hospital_member(p_business_id)
      OR coalesce(public.is_business_owner(p_business_id), false)
      OR public.hospital_can(p_business_id, 'reception')
$$;
REVOKE ALL ON FUNCTION public.hospital_may_edit_identity(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_may_edit_identity(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.clients_guard_hospital_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF (NEW.full_name, NEW.phone, NEW.date_of_birth, NEW.gender, NEW.address, NEW.next_of_kin_name, NEW.next_of_kin_phone, NEW.insurance)
     IS NOT DISTINCT FROM
     (OLD.full_name, OLD.phone, OLD.date_of_birth, OLD.gender, OLD.address, OLD.next_of_kin_name, OLD.next_of_kin_phone, OLD.insurance) THEN
    RETURN NEW;
  END IF;
  IF public.hospital_may_edit_identity(NEW.business_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'At a hospital, only reception or the owner can change a patient''s details.' USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION public.clients_guard_hospital_identity() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS clients_guard_hospital_identity ON public.clients;
CREATE TRIGGER clients_guard_hospital_identity BEFORE UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.clients_guard_hospital_identity();

-- ── 7. Audit events ───────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.hospital_audit_events (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_id       uuid NOT NULL,
  event             text NOT NULL CHECK (event IN ('view', 'create', 'edit', 'sign', 'approve', 'release', 'export', 'print',
                                                   'disclose', 'permission_change', 'config_change')),
  subject_type      text NOT NULL CHECK (subject_type ~ '^[a-z_]{1,40}$'),
  subject_id        text CHECK (subject_id IS NULL OR length(subject_id) <= 80),
  patient_client_id uuid,
  actor_id          uuid,
  actor_name        text,
  detail            jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  at                timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hospital_audit_events_business_idx ON public.hospital_audit_events (business_id, at DESC);
CREATE INDEX IF NOT EXISTS hospital_audit_events_patient_idx ON public.hospital_audit_events (patient_client_id, at DESC);

CREATE OR REPLACE FUNCTION public.hospital_audit_events_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RAISE EXCEPTION 'The hospital audit trail cannot be changed or deleted.' USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_audit_events_append_only() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_audit_events_append_only ON public.hospital_audit_events;
CREATE TRIGGER hospital_audit_events_append_only BEFORE UPDATE OR DELETE ON public.hospital_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.hospital_audit_events_append_only();
DROP TRIGGER IF EXISTS hospital_audit_events_no_truncate ON public.hospital_audit_events;
CREATE TRIGGER hospital_audit_events_no_truncate BEFORE TRUNCATE ON public.hospital_audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.hospital_audit_events_append_only();

-- The one writer. Internal: the functions and triggers of this migration call it; clients use
-- record_hospital_audit_event. The actor comes from the session.
CREATE OR REPLACE FUNCTION public.hospital_audit(p_business_id uuid, p_event text, p_subject_type text, p_subject_id text,
                                                 p_client_id uuid, p_detail jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_actor text;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    SELECT a.staff_name INTO v_actor FROM public.pos_actor(p_business_id) a LIMIT 1;
  END IF;
  INSERT INTO public.hospital_audit_events (business_id, event, subject_type, subject_id, patient_client_id, actor_id, actor_name, detail)
  VALUES (p_business_id, p_event, p_subject_type, p_subject_id, p_client_id, auth.uid(), v_actor, coalesce(p_detail, '{}'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_audit(uuid, text, text, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;

-- What the app records itself: a print, an export or a disclosure of a visit's records. The caller must have a
-- clinical module at the visit's hospital and the visit in scope. detail keeps only format and recipient_kind
-- (short codes, never names or clinical content).
CREATE OR REPLACE FUNCTION public.record_hospital_audit_event(p_patient_id uuid, p_event text, p_detail jsonb DEFAULT '{}'::jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p        public.patients%ROWTYPE;
  v_detail jsonb := '{}'::jsonb;
  k        text;
BEGIN
  IF p_event NOT IN ('print', 'export', 'disclose') THEN
    RAISE EXCEPTION 'Only a print, an export or a disclosure can be recorded this way.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO p FROM public.patients WHERE id = p_patient_id;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging')
     OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'You do not have access to this visit.' USING ERRCODE = '42501';
  END IF;
  FOREACH k IN ARRAY ARRAY['format', 'recipient_kind'] LOOP
    IF jsonb_typeof(p_detail -> k) = 'string' AND (p_detail ->> k) ~ '^[a-z_]{1,30}$' THEN
      v_detail := v_detail || jsonb_build_object(k, p_detail ->> k);
    END IF;
  END LOOP;
  PERFORM public.hospital_audit(p.business_id, p_event, 'encounter', p.id::text, p.client_id, v_detail);
END;
$$;
REVOKE ALL ON FUNCTION public.record_hospital_audit_event(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_hospital_audit_event(uuid, text, jsonb) TO authenticated, service_role;

-- Configuration changes: which row, which operation, which columns changed (names, not values).
CREATE OR REPLACE FUNCTION public.hospital_config_audit_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_row     jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  v_changed jsonb := '[]'::jsonb;
  v_event   text := CASE WHEN TG_TABLE_NAME = 'hospital_staff_assignments' THEN 'permission_change' ELSE 'config_change' END;
  v_subject text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT coalesce(jsonb_agg(o.key ORDER BY o.key), '[]'::jsonb) INTO v_changed
      FROM jsonb_each(to_jsonb(OLD)) o
     WHERE o.value IS DISTINCT FROM (to_jsonb(NEW) -> o.key) AND o.key NOT IN ('updated_at', 'updated_by');
    IF jsonb_array_length(v_changed) = 0 THEN
      RETURN NULL;
    END IF;
  END IF;
  v_subject := coalesce(v_row ->> 'id', v_row ->> 'service', v_row ->> 'business_id');
  PERFORM public.hospital_audit((v_row ->> 'business_id')::uuid, v_event, TG_TABLE_NAME, v_subject, NULL,
    jsonb_build_object('op', lower(TG_OP), 'changed', v_changed));
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_audit_row() FROM PUBLIC, anon, authenticated;
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hospital_units', 'hospital_services', 'hospital_facility_settings', 'hospital_staff_assignments'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_config_audit_row ON public.%I', t);
    EXECUTE format('CREATE TRIGGER hospital_config_audit_row AFTER INSERT OR UPDATE OR DELETE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION public.hospital_config_audit_row()', t);
  END LOOP;
END $$;

-- Permission changes on the shared staff and roles tables, recorded only for hospitals. Any other business type
-- returns at the first check.
CREATE OR REPLACE FUNCTION public.hospital_staff_roles_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_row jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  v_biz uuid := (v_row ->> 'business_id')::uuid;
BEGIN
  IF v_biz IS NULL OR NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = v_biz AND b.business_type = 'hospital') THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'staff' THEN
    IF TG_OP = 'UPDATE' AND NEW.role IS NOT DISTINCT FROM OLD.role AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
      RETURN NULL;
    END IF;
    PERFORM public.hospital_audit(v_biz, 'permission_change', 'staff', v_row ->> 'id', NULL, jsonb_build_object(
      'op', lower(TG_OP),
      'role', v_row ->> 'role',
      'previous_role', CASE WHEN TG_OP = 'UPDATE' THEN OLD.role END,
      'status', v_row ->> 'status',
      'previous_status', CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END));
  ELSE
    IF TG_OP = 'UPDATE' AND NEW.permissions IS NOT DISTINCT FROM OLD.permissions AND NEW.name IS NOT DISTINCT FROM OLD.name THEN
      RETURN NULL;
    END IF;
    PERFORM public.hospital_audit(v_biz, 'permission_change', 'role', v_row ->> 'id', NULL, jsonb_build_object(
      'op', lower(TG_OP), 'role', v_row ->> 'name',
      'nav', CASE WHEN jsonb_typeof(v_row -> 'permissions' -> 'nav') = 'array' THEN v_row -> 'permissions' -> 'nav' END));
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_staff_roles_audit() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_staff_audit ON public.staff;
CREATE TRIGGER hospital_staff_audit AFTER INSERT OR UPDATE OR DELETE ON public.staff
  FOR EACH ROW EXECUTE FUNCTION public.hospital_staff_roles_audit();
DROP TRIGGER IF EXISTS hospital_roles_audit ON public.roles;
CREATE TRIGGER hospital_roles_audit AFTER INSERT OR UPDATE OR DELETE ON public.roles
  FOR EACH ROW EXECUTE FUNCTION public.hospital_staff_roles_audit();

-- ── 8. Versioned configuration ────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.hospital_config_versions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  config_type      text NOT NULL CHECK (config_type IN ('form', 'workflow', 'template', 'terminology', 'permissions', 'report_layout')),
  config_key       text NOT NULL CHECK (config_key ~ '^[a-z0-9][a-z0-9_.-]{0,79}$'),
  version          integer NOT NULL CHECK (version > 0),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'active', 'retired')),
  definition       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(definition) = 'object'),
  change_note      text NOT NULL DEFAULT '' CHECK (length(change_note) <= 1000),
  created_by       uuid,
  created_by_name  text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  approved_by      uuid,
  approved_by_name text,
  approved_at      timestamptz,
  activated_at     timestamptz,
  retired_at       timestamptz,
  CONSTRAINT hospital_config_versions_once UNIQUE (business_id, config_type, config_key, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS hospital_config_versions_one_active ON public.hospital_config_versions (business_id, config_type, config_key)
  WHERE status = 'active';

-- Only a draft's definition and note can change; an approved, active or retired version is kept as approved.
CREATE OR REPLACE FUNCTION public.hospital_config_versions_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = NEW.business_id AND b.business_type = 'hospital') THEN
    RAISE EXCEPTION 'Configuration versions exist only for a hospital.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.business_id, NEW.config_type, NEW.config_key, NEW.version, NEW.created_by, NEW.created_at)
       IS DISTINCT FROM (OLD.business_id, OLD.config_type, OLD.config_key, OLD.version, OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION 'A configuration version cannot be renamed or renumbered.' USING ERRCODE = '42501';
    END IF;
    IF OLD.status <> 'draft' AND (NEW.definition IS DISTINCT FROM OLD.definition OR NEW.change_note IS DISTINCT FROM OLD.change_note) THEN
      RAISE EXCEPTION 'An approved configuration cannot be edited; create a new version.' USING ERRCODE = '42501';
    END IF;
    IF NOT ((OLD.status = NEW.status)
            OR (OLD.status = 'draft' AND NEW.status = 'approved')
            OR (OLD.status = 'approved' AND NEW.status IN ('active', 'retired'))
            OR (OLD.status = 'active' AND NEW.status = 'retired')) THEN
      RAISE EXCEPTION 'A configuration version cannot go from % to %.', OLD.status, NEW.status USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_versions_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_config_versions_guard ON public.hospital_config_versions;
CREATE TRIGGER hospital_config_versions_guard BEFORE INSERT OR UPDATE ON public.hospital_config_versions
  FOR EACH ROW EXECUTE FUNCTION public.hospital_config_versions_guard();

CREATE OR REPLACE FUNCTION public.hospital_config_create_draft(p_business_id uuid, p_config_type text, p_config_key text,
                                                               p_definition jsonb, p_change_note text DEFAULT '')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_version int;
  v_id      uuid;
  v_name    text;
BEGIN
  IF NOT public.hospital_can_configure(p_business_id) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can change this hospital''s configuration.' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext(p_business_id::text || '/' || coalesce(p_config_type, '') || '/' || coalesce(p_config_key, '')));
  SELECT coalesce(max(version), 0) + 1 INTO v_version FROM public.hospital_config_versions
   WHERE business_id = p_business_id AND config_type = p_config_type AND config_key = p_config_key;
  SELECT a.staff_name INTO v_name FROM public.pos_actor(p_business_id) a LIMIT 1;
  INSERT INTO public.hospital_config_versions (business_id, config_type, config_key, version, definition, change_note, created_by, created_by_name)
  VALUES (p_business_id, p_config_type, p_config_key, v_version, coalesce(p_definition, '{}'::jsonb), coalesce(p_change_note, ''), auth.uid(), v_name)
  RETURNING id INTO v_id;
  PERFORM public.hospital_audit(p_business_id, 'config_change', 'config_version', v_id::text, NULL,
    jsonb_build_object('op', 'draft', 'config_type', p_config_type, 'config_key', p_config_key, 'version', v_version));
  RETURN jsonb_build_object('id', v_id, 'version', v_version, 'status', 'draft');
END;
$$;

CREATE OR REPLACE FUNCTION public.hospital_config_update_draft(p_version_id uuid, p_definition jsonb, p_change_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v public.hospital_config_versions%ROWTYPE;
BEGIN
  SELECT * INTO v FROM public.hospital_config_versions WHERE id = p_version_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can_configure(v.business_id) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can change this hospital''s configuration.' USING ERRCODE = '42501';
  END IF;
  IF v.status <> 'draft' THEN
    RAISE EXCEPTION 'An approved configuration cannot be edited; create a new version.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.hospital_config_versions
     SET definition = coalesce(p_definition, definition), change_note = coalesce(p_change_note, change_note)
   WHERE id = v.id;
  PERFORM public.hospital_audit(v.business_id, 'config_change', 'config_version', v.id::text, NULL,
    jsonb_build_object('op', 'edit_draft', 'config_type', v.config_type, 'config_key', v.config_key, 'version', v.version));
END;
$$;

-- p_action: approve (draft -> approved), activate (approved -> active; the active version of the key is retired), or
-- retire (approved or active -> retired). Who approved and when is kept on the version.
CREATE OR REPLACE FUNCTION public.hospital_config_transition(p_version_id uuid, p_action text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v      public.hospital_config_versions%ROWTYPE;
  v_name text;
BEGIN
  SELECT * INTO v FROM public.hospital_config_versions WHERE id = p_version_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can_configure(v.business_id) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can change this hospital''s configuration.' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext(v.business_id::text || '/' || v.config_type || '/' || v.config_key));
  IF p_action = 'approve' AND v.status = 'draft' THEN
    SELECT a.staff_name INTO v_name FROM public.pos_actor(v.business_id) a LIMIT 1;
    UPDATE public.hospital_config_versions SET status = 'approved', approved_by = auth.uid(), approved_by_name = v_name, approved_at = now()
     WHERE id = v.id;
    PERFORM public.hospital_audit(v.business_id, 'approve', 'config_version', v.id::text, NULL,
      jsonb_build_object('config_type', v.config_type, 'config_key', v.config_key, 'version', v.version));
  ELSIF p_action = 'activate' AND v.status = 'approved' THEN
    UPDATE public.hospital_config_versions SET status = 'retired', retired_at = now()
     WHERE business_id = v.business_id AND config_type = v.config_type AND config_key = v.config_key AND status = 'active';
    UPDATE public.hospital_config_versions SET status = 'active', activated_at = now() WHERE id = v.id;
    PERFORM public.hospital_audit(v.business_id, 'config_change', 'config_version', v.id::text, NULL,
      jsonb_build_object('op', 'activate', 'config_type', v.config_type, 'config_key', v.config_key, 'version', v.version));
  ELSIF p_action = 'retire' AND v.status IN ('approved', 'active') THEN
    UPDATE public.hospital_config_versions SET status = 'retired', retired_at = now() WHERE id = v.id;
    PERFORM public.hospital_audit(v.business_id, 'config_change', 'config_version', v.id::text, NULL,
      jsonb_build_object('op', 'retire', 'config_type', v.config_type, 'config_key', v.config_key, 'version', v.version));
  ELSE
    RAISE EXCEPTION 'A % version cannot be given the action "%".', v.status, coalesce(p_action, '') USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('id', v.id, 'status', (SELECT status FROM public.hospital_config_versions WHERE id = v.id));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_create_draft(uuid, text, text, jsonb, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.hospital_config_update_draft(uuid, jsonb, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.hospital_config_transition(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_config_create_draft(uuid, text, text, jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hospital_config_update_draft(uuid, jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hospital_config_transition(uuid, text) TO authenticated, service_role;

-- ── 9. Policies and grants for the new tables ─────────────────────────────────

ALTER TABLE public.hospital_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hospital_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hospital_facility_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hospital_staff_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hospital_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hospital_config_versions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "hospital_units: read" ON public.hospital_units;
CREATE POLICY "hospital_units: read" ON public.hospital_units FOR SELECT
  USING (public.hospital_member(business_id) OR public.is_platform_admin());
DROP POLICY IF EXISTS "hospital_units: add" ON public.hospital_units;
CREATE POLICY "hospital_units: add" ON public.hospital_units FOR INSERT WITH CHECK (public.hospital_can_configure(business_id));
DROP POLICY IF EXISTS "hospital_units: change" ON public.hospital_units;
CREATE POLICY "hospital_units: change" ON public.hospital_units FOR UPDATE
  USING (public.hospital_can_configure(business_id)) WITH CHECK (public.hospital_can_configure(business_id));

DROP POLICY IF EXISTS "hospital_services: read" ON public.hospital_services;
CREATE POLICY "hospital_services: read" ON public.hospital_services FOR SELECT
  USING (public.hospital_member(business_id) OR public.is_platform_admin());
DROP POLICY IF EXISTS "hospital_services: add" ON public.hospital_services;
CREATE POLICY "hospital_services: add" ON public.hospital_services FOR INSERT WITH CHECK (public.hospital_can_configure(business_id));
DROP POLICY IF EXISTS "hospital_services: change" ON public.hospital_services;
CREATE POLICY "hospital_services: change" ON public.hospital_services FOR UPDATE
  USING (public.hospital_can_configure(business_id)) WITH CHECK (public.hospital_can_configure(business_id));

DROP POLICY IF EXISTS "hospital_facility_settings: read" ON public.hospital_facility_settings;
CREATE POLICY "hospital_facility_settings: read" ON public.hospital_facility_settings FOR SELECT
  USING (public.hospital_member(business_id) OR public.is_platform_admin());
DROP POLICY IF EXISTS "hospital_facility_settings: add" ON public.hospital_facility_settings;
CREATE POLICY "hospital_facility_settings: add" ON public.hospital_facility_settings FOR INSERT WITH CHECK (public.hospital_can_configure(business_id));
DROP POLICY IF EXISTS "hospital_facility_settings: change" ON public.hospital_facility_settings;
CREATE POLICY "hospital_facility_settings: change" ON public.hospital_facility_settings FOR UPDATE
  USING (public.hospital_can_configure(business_id)) WITH CHECK (public.hospital_can_configure(business_id));

-- Assignments: the configurers see and change all of them; a staff member sees their own.
DROP POLICY IF EXISTS "hospital_staff_assignments: read" ON public.hospital_staff_assignments;
CREATE POLICY "hospital_staff_assignments: read" ON public.hospital_staff_assignments FOR SELECT
  USING (public.hospital_can_configure(business_id) OR public.is_platform_admin()
         OR (public.hospital_member(business_id) AND staff_id = public.hospital_my_staff_id(business_id)));
DROP POLICY IF EXISTS "hospital_staff_assignments: add" ON public.hospital_staff_assignments;
CREATE POLICY "hospital_staff_assignments: add" ON public.hospital_staff_assignments FOR INSERT WITH CHECK (public.hospital_can_configure(business_id));
DROP POLICY IF EXISTS "hospital_staff_assignments: change" ON public.hospital_staff_assignments;
CREATE POLICY "hospital_staff_assignments: change" ON public.hospital_staff_assignments FOR UPDATE
  USING (public.hospital_can_configure(business_id)) WITH CHECK (public.hospital_can_configure(business_id));
DROP POLICY IF EXISTS "hospital_staff_assignments: remove" ON public.hospital_staff_assignments;
CREATE POLICY "hospital_staff_assignments: remove" ON public.hospital_staff_assignments FOR DELETE USING (public.hospital_can_configure(business_id));

DROP POLICY IF EXISTS "hospital_audit_events: read" ON public.hospital_audit_events;
CREATE POLICY "hospital_audit_events: read" ON public.hospital_audit_events FOR SELECT
  USING (public.hospital_can_configure(business_id) OR public.is_platform_admin());

-- Members read the active version of each configuration; the configurers read every version.
DROP POLICY IF EXISTS "hospital_config_versions: read" ON public.hospital_config_versions;
CREATE POLICY "hospital_config_versions: read" ON public.hospital_config_versions FOR SELECT
  USING (public.hospital_can_configure(business_id) OR (status = 'active' AND public.hospital_member(business_id)) OR public.is_platform_admin());

REVOKE ALL ON public.hospital_units, public.hospital_services, public.hospital_facility_settings, public.hospital_staff_assignments,
  public.hospital_audit_events, public.hospital_config_versions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.hospital_units, public.hospital_services, public.hospital_facility_settings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.hospital_staff_assignments TO authenticated;
GRANT SELECT ON public.hospital_audit_events, public.hospital_config_versions TO authenticated;
GRANT ALL ON public.hospital_units, public.hospital_services, public.hospital_facility_settings, public.hospital_staff_assignments,
  public.hospital_config_versions TO service_role;
GRANT SELECT, INSERT ON public.hospital_audit_events TO service_role;

-- ── 10. The clinical functions ────────────────────────────────────────────────
-- register_hospital_visit, complete_hospital_consultation and dispense_prescription keep their signatures and
-- behaviour (carehub_20270125) and add: the unit scope, the visit's unit at registration, a registration number that
-- must be unique, and thread messages without clinical content.

CREATE OR REPLACE FUNCTION public.register_hospital_visit(p_business_id uuid, p_client_id uuid, p_client jsonb, p_visit jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_client  jsonb := coalesce(p_client, '{}'::jsonb);
  v_visit   jsonb := coalesce(p_visit, '{}'::jsonb);
  v_id      uuid := p_client_id;
  v_open    text;
  v_reg     text;
  v_patient uuid;
  v_unit    uuid;
  v_dept    text;
  k         text;
BEGIN
  IF NOT public.hospital_can(p_business_id, 'reception') THEN
    RAISE EXCEPTION 'Only reception can register a patient.' USING ERRCODE = '42501';
  END IF;
  IF v_client ? 'full_name' AND nullif(btrim(v_client ->> 'full_name'), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the patient''s full name.' USING ERRCODE = '22023';
  END IF;
  IF v_client ? 'phone' AND regexp_replace(coalesce(v_client ->> 'phone', ''), '[^0-9]', '', 'g') !~ '^[0-9]{7,15}$' THEN
    RAISE EXCEPTION 'Enter a phone number of 7 to 15 digits.' USING ERRCODE = '22023';
  END IF;
  v_dept := nullif(btrim(coalesce(v_visit ->> 'department', '')), '');
  IF nullif(btrim(coalesce(v_visit ->> 'unit_id', '')), '') IS NOT NULL THEN
    BEGIN
      v_unit := (v_visit ->> 'unit_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Choose an active department or service point of this hospital.' USING ERRCODE = '22023';
    END;
    SELECT u.name INTO v_dept FROM public.hospital_units u
     WHERE u.id = v_unit AND u.business_id = p_business_id AND u.active AND u.kind IN ('department', 'unit', 'ward', 'service_point');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Choose an active department or service point of this hospital.' USING ERRCODE = '22023';
    END IF;
  END IF;
  BEGIN
    IF v_id IS NULL THEN
      IF nullif(btrim(coalesce(v_client ->> 'full_name', '')), '') IS NULL OR nullif(btrim(coalesce(v_client ->> 'phone', '')), '') IS NULL THEN
        RAISE EXCEPTION 'Enter the patient''s full name and phone number.' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.clients (business_id, full_name, phone, date_of_birth, gender, address, email, next_of_kin_name, next_of_kin_phone, insurance)
      VALUES (p_business_id, btrim(v_client ->> 'full_name'), btrim(v_client ->> 'phone'),
              nullif(btrim(coalesce(v_client ->> 'date_of_birth', '')), ''), nullif(btrim(coalesce(v_client ->> 'gender', '')), ''),
              nullif(btrim(coalesce(v_client ->> 'address', '')), ''), nullif(btrim(coalesce(v_client ->> 'email', '')), ''),
              nullif(btrim(coalesce(v_client ->> 'next_of_kin_name', '')), ''), nullif(btrim(coalesce(v_client ->> 'next_of_kin_phone', '')), ''),
              nullif(btrim(coalesce(v_client ->> 'insurance', '')), ''))
      RETURNING id INTO v_id;
    ELSE
      PERFORM 1 FROM public.clients c WHERE c.id = v_id AND c.business_id = p_business_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'That client is not a client of this business.' USING ERRCODE = '42501';
      END IF;
      FOREACH k IN ARRAY ARRAY['full_name', 'phone', 'date_of_birth', 'gender', 'address', 'email', 'next_of_kin_name', 'next_of_kin_phone', 'insurance'] LOOP
        IF v_client ? k THEN
          EXECUTE format('UPDATE public.clients SET %I = $1 WHERE id = $2', k)
            USING CASE WHEN k IN ('full_name', 'phone') THEN btrim(v_client ->> k) ELSE nullif(btrim(coalesce(v_client ->> k, '')), '') END, v_id;
        END IF;
      END LOOP;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Another patient of this business already has that phone number. Search for them and register the visit on their record.'
      USING ERRCODE = '23505';
  END;
  SELECT p.status INTO v_open FROM public.patients p
   WHERE p.client_id = v_id AND p.status IN ('at_reception', 'at_triage', 'at_doctor', 'at_lab', 'at_pharmacy', 'admitted')
   LIMIT 1;
  IF v_open IS NOT NULL THEN
    RAISE EXCEPTION 'This patient already has an open visit (%). Find them in the queue instead of registering again.', replace(v_open, '_', ' ')
      USING ERRCODE = '23505';
  END IF;
  v_reg := nullif(btrim(coalesce(v_visit ->> 'reg_no', '')), '');
  IF v_reg IS NULL THEN
    v_reg := 'REG-' || to_char(now(), 'YYMMDD') || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 5));
  END IF;
  BEGIN
    INSERT INTO public.patients (business_id, client_id, reg_no, full_name, department, unit_id, assigned_doctor, pay_status, status)
    VALUES (p_business_id, v_id, v_reg, '', v_dept, v_unit,
            nullif(btrim(coalesce(v_visit ->> 'assigned_doctor', '')), ''), coalesce(nullif(btrim(v_visit ->> 'pay_status'), ''), 'Pending'), 'at_triage')
    RETURNING id INTO v_patient;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'That registration number is already in use. Clear it to have one made, or enter another.' USING ERRCODE = '23505';
  END;
  RETURN jsonb_build_object('patient_id', v_patient, 'client_id', v_id, 'reg_no', v_reg, 'status', 'at_triage', 'unit_id', v_unit);
END;
$$;
REVOKE ALL ON FUNCTION public.register_hospital_visit(uuid, uuid, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_hospital_visit(uuid, uuid, jsonb, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.complete_hospital_consultation(
  p_patient_id uuid, p_consultation jsonb, p_medicines jsonb, p_lab jsonb, p_imaging jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p             public.patients%ROWTYPE;
  v_c           jsonb := coalesce(p_consultation, '{}'::jsonb);
  v_meds        jsonb := CASE WHEN jsonb_typeof(p_medicines) = 'array' THEN p_medicines ELSE '[]'::jsonb END;
  v_lab         jsonb := coalesce(p_lab, '{}'::jsonb);
  v_tests       jsonb;
  v_imaging     jsonb := CASE WHEN jsonb_typeof(p_imaging) = 'array' THEN p_imaging ELSE '[]'::jsonb END;
  v_disposition text := coalesce(nullif(btrim(v_c ->> 'disposition'), ''), 'Discharge');
  v_dx          text := nullif(btrim(coalesce(v_c ->> 'primary_diagnosis', '')), '');
  v_doctor      text;
  v_consult     uuid;
  v_rx          uuid;
  v_labreq      uuid;
  v_img_ids     uuid[] := '{}';
  v_img         jsonb;
  v_one         uuid;
  v_sent        text[] := '{}';
  v_status      text;
BEGIN
  SELECT * INTO p FROM public.patients WHERE id = p_patient_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'doctor') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'Only a doctor of this hospital can complete a consultation for this patient.' USING ERRCODE = '42501';
  END IF;
  IF p.status IS DISTINCT FROM 'at_doctor' THEN
    RAISE EXCEPTION 'This patient is not waiting for the doctor (%). Their consultation may already have been saved.', replace(coalesce(p.status, 'no status'), '_', ' ')
      USING ERRCODE = '22023';
  END IF;
  IF v_dx IS NULL THEN
    RAISE EXCEPTION 'Enter at least a primary diagnosis.' USING ERRCODE = '22023';
  END IF;
  IF v_disposition NOT IN ('Discharge', 'Admit', 'Refer to Specialist', 'Emergency Transfer') THEN
    RAISE EXCEPTION 'Unknown disposition: %', v_disposition USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_doctor FROM public.pos_actor(p.business_id) a LIMIT 1;
  v_doctor := coalesce(v_doctor, 'Doctor');
  INSERT INTO public.consultations (patient_id, business_id, hpi, examination, primary_diagnosis, secondary_diagnosis, clinical_notes,
                                    disposition, referral_dest, referral_reason, ward, counselling, doctor_name, performed_by, status)
  VALUES (p.id, p.business_id, coalesce(v_c ->> 'hpi', ''), coalesce(v_c ->> 'examination', ''), v_dx, coalesce(v_c ->> 'secondary_diagnosis', ''),
          coalesce(v_c ->> 'clinical_notes', ''), v_disposition, coalesce(v_c ->> 'referral_dest', ''), coalesce(v_c ->> 'referral_reason', ''),
          coalesce(v_c ->> 'ward', ''), coalesce(v_c ->> 'counselling', ''), v_doctor, v_doctor, 'completed')
  RETURNING id INTO v_consult;
  IF jsonb_array_length(v_meds) > 0 THEN
    INSERT INTO public.prescriptions (patient_id, consultation_id, business_id, patient_name, doctor_name, medicines, notes, status)
    VALUES (p.id, v_consult, p.business_id, p.full_name, v_doctor, v_meds, coalesce(v_c ->> 'prescription_notes', ''), 'pending')
    RETURNING id INTO v_rx;
    v_sent := array_append(v_sent, 'pharmacy');
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('name', n)), '[]'::jsonb) INTO v_tests
    FROM (
      SELECT btrim(CASE WHEN jsonb_typeof(t) = 'object' THEN t ->> 'name' ELSE t #>> '{}' END) n
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_lab -> 'tests') = 'array' THEN v_lab -> 'tests' ELSE '[]'::jsonb END) t
    ) x
   WHERE n IS NOT NULL AND n <> '';
  IF jsonb_array_length(v_tests) > 0 THEN
    INSERT INTO public.lab_requests (patient_id, business_id, consultation_id, requested_by, requested_by_id, tests, priority, notes, status)
    VALUES (p.id, p.business_id, v_consult, v_doctor, auth.uid(), v_tests,
            CASE WHEN v_lab ->> 'priority' = 'urgent' THEN 'urgent' ELSE 'routine' END, coalesce(v_lab ->> 'notes', ''), 'pending')
    RETURNING id INTO v_labreq;
    v_sent := array_append(v_sent, 'lab');
  END IF;
  FOR v_img IN SELECT x FROM jsonb_array_elements(v_imaging) x LOOP
    IF nullif(btrim(coalesce(v_img ->> 'scan_type', '')), '') IS NOT NULL THEN
      INSERT INTO public.imaging_requests (patient_id, business_id, consultation_id, requested_by, scan_type, body_part, clinical_info, status)
      VALUES (p.id, p.business_id, v_consult, v_doctor, btrim(v_img ->> 'scan_type'), coalesce(v_img ->> 'body_part', ''),
              coalesce(nullif(btrim(coalesce(v_img ->> 'clinical_info', '')), ''), v_dx), 'pending')
      RETURNING id INTO v_one;
      v_img_ids := array_append(v_img_ids, v_one);
    END IF;
  END LOOP;
  IF cardinality(v_img_ids) > 0 THEN
    v_sent := array_append(v_sent, 'imaging');
  END IF;
  v_status := CASE
    WHEN v_disposition = 'Admit' THEN 'admitted'
    WHEN v_disposition = 'Refer to Specialist' THEN 'referred'
    WHEN v_disposition = 'Emergency Transfer' THEN 'transferred'
    WHEN 'lab' = ANY (v_sent) OR 'imaging' = ANY (v_sent) THEN 'at_lab'
    WHEN 'pharmacy' = ANY (v_sent) THEN 'at_pharmacy'
    ELSE 'discharged'
  END;
  UPDATE public.patients SET status = v_status WHERE id = p.id;
  -- Every clinical role reads the thread: it says where the patient went, never the diagnosis (audit N5).
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (p.id, p.business_id, v_doctor, 'Doctor', 'Consultation',
          'Consultation complete.' || CASE WHEN cardinality(v_sent) > 0 THEN ' Sent to: ' || array_to_string(v_sent, ', ') || '.' ELSE '' END,
          'consultation');
  RETURN jsonb_build_object('consultation_id', v_consult, 'prescription_id', v_rx, 'lab_request_id', v_labreq,
                            'imaging_request_ids', to_jsonb(v_img_ids), 'sent', to_jsonb(v_sent), 'status', v_status);
END;
$$;
REVOKE ALL ON FUNCTION public.complete_hospital_consultation(uuid, jsonb, jsonb, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_hospital_consultation(uuid, jsonb, jsonb, jsonb, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.dispense_prescription(p_prescription_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  rx          public.prescriptions%ROWTYPE;
  v_by        text;
  v_status    text;
  v_pending   boolean;
  v_discharge boolean := false;
BEGIN
  SELECT * INTO rx FROM public.prescriptions WHERE id = p_prescription_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(rx.business_id, 'rx_inbox') OR NOT public.hospital_visit_in_scope(rx.patient_id) THEN
    RAISE EXCEPTION 'Only the pharmacy of this hospital can dispense this prescription.' USING ERRCODE = '42501';
  END IF;
  IF rx.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'This prescription has already been dispensed.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(rx.business_id) a LIMIT 1;
  UPDATE public.prescriptions SET status = 'dispensed', dispensed_by = coalesce(v_by, ''), dispensed_at = now() WHERE id = rx.id;
  SELECT status INTO v_status FROM public.patients WHERE id = rx.patient_id FOR UPDATE;
  SELECT EXISTS (SELECT 1 FROM public.lab_requests x WHERE x.patient_id = rx.patient_id AND x.status IS DISTINCT FROM 'completed')
      OR EXISTS (SELECT 1 FROM public.imaging_requests x WHERE x.patient_id = rx.patient_id AND x.status IS DISTINCT FROM 'completed')
      OR EXISTS (SELECT 1 FROM public.prescriptions x WHERE x.patient_id = rx.patient_id AND x.id <> rx.id AND x.status = 'pending')
    INTO v_pending;
  IF v_status IN ('at_pharmacy', 'at_lab') AND NOT v_pending THEN
    UPDATE public.patients SET status = 'discharged' WHERE id = rx.patient_id;
    v_discharge := true;
  END IF;
  RETURN jsonb_build_object('prescription_id', rx.id, 'dispensed_by', coalesce(v_by, ''), 'discharged', v_discharge,
                            'patient_status', CASE WHEN v_discharge THEN 'discharged' ELSE v_status END);
END;
$$;
REVOKE ALL ON FUNCTION public.dispense_prescription(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispense_prescription(uuid) TO authenticated, service_role;

-- Triage: the vitals and the move to the doctor together. The nurse's name comes from the session.
CREATE OR REPLACE FUNCTION public.record_hospital_triage(p_patient_id uuid, p_vitals jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p      public.patients%ROWTYPE;
  v      jsonb := CASE WHEN jsonb_typeof(p_vitals) = 'object' THEN p_vitals ELSE '{}'::jsonb END;
  v_by   text;
  v_id   uuid;
  f      text := '';
BEGIN
  SELECT * INTO p FROM public.patients WHERE id = p_patient_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'triage') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'Only triage at this hospital can record vitals for this patient.' USING ERRCODE = '42501';
  END IF;
  IF p.status IS DISTINCT FROM 'at_triage' THEN
    RAISE EXCEPTION 'This patient is not waiting for triage (%).', replace(coalesce(p.status, 'no status'), '_', ' ') USING ERRCODE = '22023';
  END IF;
  SELECT k INTO f FROM jsonb_each_text(v) AS e(k, val)
   WHERE k IN ('weight', 'height', 'bp', 'pulse', 'temperature', 'rr', 'spo2', 'blood_sugar', 'chief_complaint', 'allergies')
     AND length(val) > CASE WHEN k IN ('chief_complaint', 'allergies') THEN 2000 ELSE 40 END
   LIMIT 1;
  IF f IS NOT NULL AND f <> '' THEN
    RAISE EXCEPTION 'Enter a shorter value for %.', replace(f, '_', ' ') USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(p.business_id) a LIMIT 1;
  INSERT INTO public.triage (patient_id, business_id, weight, height, bp, pulse, temperature, rr, spo2, blood_sugar,
                             chief_complaint, allergies, nurse_name, performed_by, status)
  VALUES (p.id, p.business_id, coalesce(v ->> 'weight', ''), coalesce(v ->> 'height', ''), coalesce(v ->> 'bp', ''),
          coalesce(v ->> 'pulse', ''), coalesce(v ->> 'temperature', ''), coalesce(v ->> 'rr', ''), coalesce(v ->> 'spo2', ''),
          coalesce(v ->> 'blood_sugar', ''), coalesce(v ->> 'chief_complaint', ''), coalesce(v ->> 'allergies', ''),
          coalesce(v_by, ''), coalesce(v_by, ''), 'done')
  RETURNING id INTO v_id;
  UPDATE public.patients SET status = 'at_doctor' WHERE id = p.id;
  RETURN jsonb_build_object('triage_id', v_id, 'status', 'at_doctor');
END;
$$;
REVOKE ALL ON FUNCTION public.record_hospital_triage(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_hospital_triage(uuid, jsonb) TO authenticated, service_role;

-- The lab's results, the request completed and a thread note, together; one result per request.
CREATE OR REPLACE FUNCTION public.complete_lab_request(p_request_id uuid, p_results jsonb, p_summary text DEFAULT '')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r      public.lab_requests%ROWTYPE;
  v_by   text;
  v_id   uuid;
BEGIN
  SELECT * INTO r FROM public.lab_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'lab') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only the laboratory of this hospital can record these results.' USING ERRCODE = '42501';
  END IF;
  IF r.status IS DISTINCT FROM 'pending' OR EXISTS (SELECT 1 FROM public.lab_results x WHERE x.lab_request_id = r.id) THEN
    RAISE EXCEPTION 'This lab request already has its results.' USING ERRCODE = '23505';
  END IF;
  IF jsonb_typeof(p_results) IS DISTINCT FROM 'array' OR jsonb_array_length(p_results) = 0 THEN
    RAISE EXCEPTION 'Enter the results of the tests requested.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  INSERT INTO public.lab_results (lab_request_id, patient_id, business_id, performed_by, performed_by_id, results, summary, status)
  VALUES (r.id, r.patient_id, r.business_id, coalesce(v_by, ''), auth.uid(), p_results, coalesce(p_summary, ''), 'completed')
  RETURNING id INTO v_id;
  UPDATE public.lab_requests SET status = 'completed' WHERE id = r.id;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (r.patient_id, r.business_id, coalesce(v_by, ''), 'Lab Technician', 'Laboratory', 'Lab results are ready for the doctor.', 'lab_result');
  RETURN jsonb_build_object('lab_result_id', v_id, 'lab_request_id', r.id, 'status', 'completed');
END;
$$;
REVOKE ALL ON FUNCTION public.complete_lab_request(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_lab_request(uuid, jsonb, text) TO authenticated, service_role;

-- Imaging: the report (and an https link, if any), the request completed and a thread note, together.
CREATE OR REPLACE FUNCTION public.complete_imaging_request(p_request_id uuid, p_report text, p_report_url text DEFAULT '')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r     public.imaging_requests%ROWTYPE;
  v_by  text;
  v_url text := btrim(coalesce(p_report_url, ''));
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can report this scan.' USING ERRCODE = '42501';
  END IF;
  IF r.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'This scan has already been reported.' USING ERRCODE = '23505';
  END IF;
  IF nullif(btrim(coalesce(p_report, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the imaging report.' USING ERRCODE = '22023';
  END IF;
  IF v_url <> '' AND v_url !~* '^https://[^[:space:]]+$' THEN
    RAISE EXCEPTION 'Enter a link that starts with https://, or leave it empty.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  UPDATE public.imaging_requests SET report = btrim(p_report), report_url = v_url, performed_by = coalesce(v_by, ''), status = 'completed'
   WHERE id = r.id;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (r.patient_id, r.business_id, coalesce(v_by, ''), 'Radiographer', 'Imaging', 'Imaging report is ready for the doctor.', 'imaging_result');
  RETURN jsonb_build_object('imaging_request_id', r.id, 'status', 'completed');
END;
$$;
REVOKE ALL ON FUNCTION public.complete_imaging_request(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_imaging_request(uuid, text, text) TO authenticated, service_role;

-- The doctor's (or nurse's) view of a visit: the visit, the patient's details from the client (the one patient
-- record), the latest triage and the thread. Written to the audit trail as a view.
CREATE OR REPLACE FUNCTION public.hospital_encounter_summary(p_patient_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p   public.patients%ROWTYPE;
  c   public.clients%ROWTYPE;
  v_t jsonb;
  v_m jsonb;
BEGIN
  SELECT * INTO p FROM public.patients WHERE id = p_patient_id;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'triage', 'doctor') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'You do not have access to this visit.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO c FROM public.clients WHERE id = p.client_id;
  SELECT to_jsonb(t) - 'business_id' INTO v_t FROM public.triage t WHERE t.patient_id = p.id ORDER BY t.created_at DESC LIMIT 1;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'sender_name', m.sender_name, 'sender_role', m.sender_role,
                                               'department', m.department, 'message', m.message, 'message_type', m.message_type,
                                               'created_at', m.created_at) ORDER BY m.created_at), '[]'::jsonb)
    INTO v_m FROM public.patient_messages m WHERE m.patient_id = p.id;
  PERFORM public.hospital_audit(p.business_id, 'view', 'encounter', p.id::text, p.client_id, '{}'::jsonb);
  RETURN jsonb_build_object(
    'visit', jsonb_build_object('id', p.id, 'reg_no', p.reg_no, 'status', p.status, 'department', p.department, 'unit_id', p.unit_id,
                                'assigned_doctor', p.assigned_doctor, 'pay_status', p.pay_status, 'created_at', p.created_at, 'closed_at', p.closed_at),
    'patient', jsonb_build_object('client_id', c.id, 'full_name', c.full_name, 'phone', c.phone, 'date_of_birth', c.date_of_birth,
                                  'gender', c.gender, 'address', c.address, 'next_of_kin_name', c.next_of_kin_name,
                                  'next_of_kin_phone', c.next_of_kin_phone, 'insurance', c.insurance),
    'triage', v_t,
    'messages', v_m);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_encounter_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_encounter_summary(uuid) TO authenticated, service_role;

-- ── 11. ADR tracker recipients follow the new presets ─────────────────────────
-- Re-created from carehub_20261114_adr_route_review (the only definition in the repository; see PRE-CHECK) with
-- 'Radiographer' and 'Hospital Administrator' added to the presets without pv-tracker. apps/carehub
-- src/modules/adr/routeReview.test.js reads the latest definition and fails if it drifts from permissions.js.
CREATE OR REPLACE FUNCTION public.adr_tracker_recipients(p_business_id uuid)
RETURNS TABLE(staff_id uuid, is_owner boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NULL::uuid, true
    FROM businesses b WHERE b.id = p_business_id
  UNION ALL
  SELECT s.id, false
    FROM staff s
   WHERE s.business_id = p_business_id
     AND s.status = 'active'
     AND CASE
           WHEN EXISTS (SELECT 1 FROM roles ro
                         WHERE ro.business_id = s.business_id AND ro.name = s.role)
             THEN EXISTS (SELECT 1 FROM roles ro
                           WHERE ro.business_id = s.business_id AND ro.name = s.role
                             AND (CASE WHEN jsonb_typeof(ro.permissions -> 'nav') = 'array'
                                       THEN (ro.permissions -> 'nav') ? 'pv-tracker'
                                       ELSE true END))
           WHEN s.role = ANY (ARRAY['Pharmacist','Therapist','Receptionist','Cashier','Nurse','Doctor','Lab Technician','Radiographer','Hospital Administrator'])
             THEN false
           ELSE true
         END
$$;
