-- ============================================================================
-- carehub_20270220_hospital_extended_services
-- Hospital Model: extended hospital services. Admission (request, approval,
-- the inpatient encounter, ward and bed allocation, transfer, discharge);
-- ward and bed management with no double allocation; the inpatient record
-- (medication administration, kept apart from prescribing and dispensing;
-- transfer documentation); discharge summaries with medication
-- reconciliation, fixed once signed; procedures (request, scheduling,
-- pre-procedure assessment, consent, note, post-procedure observations);
-- referrals with acknowledgement and outcome; configurable chronic disease
-- registers with entries, care gaps and recalls. Every part is behind its own
-- service (off until the hospital turns it on), the caller's modules and the
-- unit scope.
-- docs/architecture/Hospital-Extended-Services.md
--
-- STATUS: APPLIED 2026-12-01 in six parts (statements unchanged, comments
--   removed) as versions 20261201144048, 20261201144321, 20261201144614,
--   20261201144853, 20261201145029, 20261201145305
--   (carehub_20270220_hospital_extended_services_part1..part6), before the app
--   that uses it was deployed. After the apply: all 87 functions defined here
--   matched this file (normalized md5, one overload each); the one-off
--   hospital_ext_lock_table is gone; RLS on for all 20 new tables; no write
--   grant to authenticated or anon; the consultations trigger is in place.
--   A rolled-back live probe on the QA hospital as its real roles confirmed:
--   the owner switched the four services on (they were off); a nurse cannot
--   request an admission, a doctor can; reception cannot approve; the doctor
--   approved onto a ward and bed, opening an inpatient/admission visit while
--   the earlier visit closed as admitted_to_ward; an occupied bed cannot go
--   out of service; the nurse moved the patient to another bed; the lab
--   technician cannot see inpatients and another business cannot see the
--   admission; reception sees the patient's name but not the reason, and no
--   admission rows by direct read; discharge is refused without a signed
--   summary, the summary starts as a draft and signing is refused while
--   incomplete; a doctor requested a procedure, reception scheduled it without
--   seeing the indication, and starting it unassessed is refused; a referral
--   was sent and reception lists it; inpatient services cannot be turned off
--   while a patient is admitted. No probe rows remained.
-- Written 2026-12-01. Tested on PGlite
--   (apps/carefind/src/test/hospital/hospitalExtendedServices.db.test.js).
--   Drift check 2026-12-01: the 4 functions re-created here matched their
--   committed definitions in production (normalized md5); none of the new
--   tables, functions or the trigger existed; no hospital had a row for the
--   new services. One older visit is in status admitted (from before this
--   module); it is untouched.
--
-- OWNER DECISIONS (2026-12-01): the existing roles (a doctor requests; a
-- doctor, the Owner or the ward's lead nurse approves; nurses and reception
-- manage beds); approval opens a new inpatient encounter linked to the
-- earlier visit, which closes as admitted_to_ward; chronic-care examples are
-- blank drafts offered by the app (no intervals or targets).
--
-- Re-creates (checked by hash before apply): hospital_service_enabled (the new
-- services default off), hospital_my_access (adds services),
-- hospital_config_shape_problem (adds form/procedure_checklist and
-- template/register.*), hospital_job_generate (a visit closed as
-- admitted_to_ward gets no post-consultation message).
--
-- SECURITY
-- --------
-- Every new table has RLS on, no client write grant and no deletes;
-- SECURITY DEFINER functions write, check the service, the caller's modules
-- and the unit scope, take the author from the session, and audit. Signed
-- discharge summaries and their lines, administrations, entries, voids and
-- every event table cannot be changed, even by the database owner. Nothing
-- here contacts a patient.
--
-- ROLLBACK
-- --------
-- Drop the trigger consultations_extended_services and the new tables and
-- functions; restore the four re-created functions from carehub_20270208
-- (hospital_service_enabled), carehub_20270208 (hospital_my_access) and
-- carehub_20270219 (the other two); restore the previous check constraints of
-- hospital_services, encounters.source and hospital_audit_events.event.
-- Encounters opened here (inpatient) and visits closed as admitted_to_ward
-- stay valid rows.
-- ============================================================================

-- ── 1. Services, sources, audit events ──────────────────────────────────────

ALTER TABLE public.hospital_services DROP CONSTRAINT IF EXISTS hospital_services_service_check;
ALTER TABLE public.hospital_services ADD CONSTRAINT hospital_services_service_check
  CHECK (service IN ('outpatient', 'pharmacy', 'laboratory', 'radiology', 'inpatient', 'procedures', 'referrals', 'chronic_care'));

ALTER TABLE public.encounters DROP CONSTRAINT IF EXISTS encounters_source_check;
ALTER TABLE public.encounters ADD CONSTRAINT encounters_source_check
  CHECK (source IN ('walk_in', 'appointment', 'referral', 'follow_up', 'transfer_in', 'admission'));

ALTER TABLE public.hospital_audit_events DROP CONSTRAINT IF EXISTS hospital_audit_events_event_check;
ALTER TABLE public.hospital_audit_events ADD CONSTRAINT hospital_audit_events_event_check
  CHECK (event IN ('view', 'create', 'edit', 'sign', 'approve', 'release', 'export', 'print', 'disclose', 'permission_change', 'config_change',
                   'upload', 'submit', 'return', 'activate', 'generate', 'verify', 'reprint',
                   'book', 'reschedule', 'cancel', 'arrive', 'check_in', 'miss', 'consent', 'preference', 'send', 'retry',
                   'assign', 'start', 'complete', 'escalate', 'give', 'acknowledge',
                   'request', 'decline', 'admit', 'allocate', 'transfer', 'discharge', 'administer', 'void', 'schedule', 'assess',
                   'withdraw', 'refer', 'accept', 'outcome', 'enrol', 'record', 'recall', 'bed_state'));

-- Whether a hospital provides a service. No row: the original services are on, the extended ones off.
CREATE OR REPLACE FUNCTION public.hospital_service_enabled(p_business_id uuid, p_service text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT coalesce((SELECT s.enabled FROM public.hospital_services s WHERE s.business_id = p_business_id AND s.service = p_service),
                  p_service IN ('outpatient', 'pharmacy', 'laboratory', 'radiology'))
$$;
REVOKE ALL ON FUNCTION public.hospital_service_enabled(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_service_enabled(uuid, text) TO authenticated, service_role;

-- The caller may use an extended service: the hospital provides it and the caller has one of the modules.
CREATE OR REPLACE FUNCTION public.hospital_ext_can(p_business_id uuid, p_service text, VARIADIC p_modules text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT coalesce(public.hospital_service_enabled(p_business_id, p_service)
                  AND public.hospital_can(p_business_id, VARIADIC p_modules), false)
$$;
REVOKE ALL ON FUNCTION public.hospital_ext_can(uuid, text, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_ext_can(uuid, text, text[]) TO authenticated, service_role;

-- Same contract as carehub_20270208, plus the extended services the hospital provides (for a member only).
CREATE OR REPLACE FUNCTION public.hospital_my_access(p_business_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object(
    'modules', to_jsonb(coalesce(public.hospital_clinical_modules(p_business_id), '{}'::text[])),
    'can_configure', coalesce(public.hospital_can_configure(p_business_id), false),
    'services', to_jsonb(CASE WHEN coalesce(public.hospital_member(p_business_id), false)
                              THEN ARRAY(SELECT s FROM unnest(ARRAY['inpatient', 'procedures', 'referrals', 'chronic_care']) s
                                          WHERE public.hospital_service_enabled(p_business_id, s))
                              ELSE '{}'::text[] END))
$$;
REVOKE ALL ON FUNCTION public.hospital_my_access(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_my_access(uuid) TO authenticated, service_role;

-- Turn an extended service on or off (Hospital Setup). The original services keep their own screen.
CREATE OR REPLACE FUNCTION public.hospital_set_extended_service(p_business_id uuid, p_service text, p_enabled boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT public.hospital_can_configure(p_business_id) THEN
    RAISE EXCEPTION 'Only the Owner or a Hospital Administrator can turn services on or off.' USING ERRCODE = '42501';
  END IF;
  IF p_service NOT IN ('inpatient', 'procedures', 'referrals', 'chronic_care') OR p_enabled IS NULL THEN
    RAISE EXCEPTION 'Choose inpatient, procedures, referrals or chronic care, on or off.' USING ERRCODE = '22023';
  END IF;
  IF NOT p_enabled AND p_service = 'inpatient'
     AND EXISTS (SELECT 1 FROM public.hospital_admissions a WHERE a.business_id = p_business_id AND a.status IN ('requested', 'admitted')) THEN
    RAISE EXCEPTION 'Inpatient services cannot be turned off while patients are admitted or waiting for a decision.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.hospital_services (business_id, service, enabled, updated_at, updated_by)
  VALUES (p_business_id, p_service, p_enabled, now(), auth.uid())
  ON CONFLICT (business_id, service) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now(), updated_by = auth.uid();
  PERFORM public.hospital_audit(p_business_id, 'config_change', 'service', p_service, NULL, jsonb_build_object('enabled', p_enabled));
  RETURN public.hospital_my_access(p_business_id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_set_extended_service(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_set_extended_service(uuid, text, boolean) TO authenticated, service_role;

-- A short id check used by every function that reads one from a payload. Internal.
CREATE OR REPLACE FUNCTION public.hospital_uuid_or_null(p_text text)
RETURNS uuid
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT CASE WHEN p_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN p_text::uuid END
$$;
REVOKE ALL ON FUNCTION public.hospital_uuid_or_null(text) FROM PUBLIC, anon, authenticated;

-- Trimmed text, NULL when empty; refuses text over the limit with the field's name. Internal.
CREATE OR REPLACE FUNCTION public.hospital_text(p_value text, p_label text, p_max int, p_required boolean DEFAULT false)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v text := nullif(btrim(coalesce(p_value, '')), '');
BEGIN
  IF v IS NULL AND p_required THEN
    RAISE EXCEPTION '% is required.', p_label USING ERRCODE = '22023';
  END IF;
  IF length(v) > p_max THEN
    RAISE EXCEPTION '% is too long (up to % characters).', p_label, p_max USING ERRCODE = '22023';
  END IF;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_text(text, text, int, boolean) FROM PUBLIC, anon, authenticated;

-- The ward a unit belongs to (itself if it is a ward), within the business. Internal.
CREATE OR REPLACE FUNCTION public.hospital_unit_ward(p_unit_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  WITH RECURSIVE up AS (
    SELECT u.id, u.parent_id, u.kind, u.business_id, 0 AS depth FROM public.hospital_units u WHERE u.id = p_unit_id
    UNION ALL
    SELECT u.id, u.parent_id, u.kind, u.business_id, up.depth + 1 FROM public.hospital_units u JOIN up ON u.id = up.parent_id
     WHERE up.depth < 10 AND u.business_id = up.business_id
  )
  SELECT id FROM up WHERE kind = 'ward' ORDER BY depth LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.hospital_unit_ward(uuid) FROM PUBLIC, anon, authenticated;

-- Whether the caller is a lead of the unit (staff assignment with is_lead). Internal.
CREATE OR REPLACE FUNCTION public.hospital_i_lead_unit(p_business_id uuid, p_unit_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT EXISTS (SELECT 1 FROM public.hospital_staff_assignments a
                  WHERE a.business_id = p_business_id AND a.unit_id = p_unit_id AND a.is_lead
                    AND a.staff_id = public.hospital_my_staff_id(p_business_id))
$$;
REVOKE ALL ON FUNCTION public.hospital_i_lead_unit(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Whether the caller is in scope of a unit (as hospital_visit_in_scope, for a unit instead of a visit). Internal.
CREATE OR REPLACE FUNCTION public.hospital_unit_in_scope(p_business_id uuid, p_unit_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT p_unit_id IS NULL
      OR coalesce(public.is_business_owner(p_business_id), false)
      OR NOT coalesce((SELECT f.restrict_to_assigned_units FROM public.hospital_facility_settings f WHERE f.business_id = p_business_id), false)
      OR EXISTS (
           WITH RECURSIVE up AS (
             SELECT u.id, u.parent_id, 0 AS depth FROM public.hospital_units u WHERE u.id = p_unit_id AND u.business_id = p_business_id
             UNION ALL
             SELECT u.id, u.parent_id, up.depth + 1 FROM public.hospital_units u JOIN up ON u.id = up.parent_id WHERE up.depth < 10
           )
           SELECT 1 FROM public.hospital_staff_assignments a
            WHERE a.business_id = p_business_id AND a.unit_id IN (SELECT id FROM up)
              AND a.staff_id = public.hospital_my_staff_id(p_business_id))
$$;
REVOKE ALL ON FUNCTION public.hospital_unit_in_scope(uuid, uuid) FROM PUBLIC, anon;
-- Used by read policies (answers only for the caller).
GRANT EXECUTE ON FUNCTION public.hospital_unit_in_scope(uuid, uuid) TO authenticated, service_role;

-- The shared controls of a new table: RLS on, read only through policies, no client writes; append-only tables
-- cannot change, the others cannot be deleted. Used by this migration only, and dropped at its end.
CREATE OR REPLACE FUNCTION public.hospital_ext_lock_table(p_table text, p_append_only boolean)
RETURNS void
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', p_table);
  EXECUTE format('GRANT SELECT ON public.%I TO authenticated', p_table);
  EXECUTE format('GRANT SELECT ON public.%I TO service_role', p_table);
  IF p_append_only THEN
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_clinical_row_immutable ON public.%I', p_table);
    EXECUTE format('CREATE TRIGGER hospital_clinical_row_immutable BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_clinical_row_immutable()', p_table);
  ELSE
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_ext_no_delete ON public.%I', p_table);
    EXECUTE format('CREATE TRIGGER hospital_ext_no_delete BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_ext_no_delete()', p_table);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_ext_lock_table(text, boolean) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_ext_no_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RAISE EXCEPTION 'A % cannot be deleted.', replace(TG_TABLE_NAME, '_', ' ') USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_ext_no_delete() FROM PUBLIC, anon, authenticated;

-- ── 2. Re-created: configuration shapes, and the continuity job's follow-up messages ──

-- The shape of a chronic disease register (template / register.<key>). Only the shape: no interval or target is
-- required or assumed.
CREATE OR REPLACE FUNCTION public.hospital_register_shape_problem(p_def jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  k text;
  x jsonb;
  n int;
  v_all text[] := '{}';
BEGIN
  IF length(btrim(coalesce(p_def ->> 'name', ''))) NOT BETWEEN 1 AND 80 OR length(coalesce(p_def ->> 'description', '')) > 500 THEN
    RETURN 'A register has a name (up to 80 characters) and optionally a description.';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_def) o WHERE o NOT IN ('name', 'description', 'review_interval_days', 'measures', 'screenings', 'immunisations', 'education')) THEN
    RETURN 'A register has: name, description, review interval, measures, screenings, immunisations and education topics.';
  END IF;
  IF p_def ? 'review_interval_days' AND jsonb_typeof(p_def -> 'review_interval_days') <> 'null'
     AND (jsonb_typeof(p_def -> 'review_interval_days') <> 'number' OR (p_def ->> 'review_interval_days') !~ '^[0-9]{1,4}$'
          OR (p_def ->> 'review_interval_days')::int NOT BETWEEN 1 AND 3650) THEN
    RETURN 'The review interval is 1 to 3650 days, or not set.';
  END IF;
  FOREACH k IN ARRAY ARRAY['measures', 'screenings', 'immunisations', 'education'] LOOP
    IF p_def ? k AND jsonb_typeof(p_def -> k) <> 'null' THEN
      IF jsonb_typeof(p_def -> k) <> 'array' OR jsonb_array_length(p_def -> k) > 40 THEN
        RETURN format('A register has up to 40 %s.', replace(k, '_', ' '));
      END IF;
      FOR x IN SELECT * FROM jsonb_array_elements(p_def -> k) LOOP
        IF jsonb_typeof(x) <> 'object' OR coalesce(x ->> 'code', '') !~ '^[a-z0-9_]{1,30}$' OR length(btrim(coalesce(x ->> 'label', ''))) NOT BETWEEN 1 AND 80
           OR length(coalesce(x ->> 'unit', '')) > 20
           OR (k = 'education' AND x ? 'interval_days' AND jsonb_typeof(x -> 'interval_days') <> 'null')
           OR (x ? 'interval_days' AND jsonb_typeof(x -> 'interval_days') <> 'null'
               AND (jsonb_typeof(x -> 'interval_days') <> 'number' OR (x ->> 'interval_days') !~ '^[0-9]{1,4}$'
                    OR (x ->> 'interval_days')::int NOT BETWEEN 1 AND 3650)) THEN
          RETURN format('Each of the %s has a code (a-z, 0-9, _), a label, optionally a unit and (except education) an interval of 1 to 3650 days.', replace(k, '_', ' '));
        END IF;
        v_all := array_append(v_all, k || ':' || (x ->> 'code'));
      END LOOP;
      SELECT count(*) - count(DISTINCT e ->> 'code') INTO n FROM jsonb_array_elements(p_def -> k) e;
      IF n > 0 THEN
        RETURN format('Each of the %s needs its own code.', replace(k, '_', ' '));
      END IF;
    END IF;
  END LOOP;
  IF cardinality(v_all) = 0 AND NOT (p_def ? 'review_interval_days' AND jsonb_typeof(p_def -> 'review_interval_days') = 'number') THEN
    RETURN 'A register tracks at least one item or has a review interval.';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_register_shape_problem(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_register_shape_problem(jsonb) TO authenticated, service_role;

-- Configuration shapes: the definition of carehub_20270219, with form/procedure_checklist and template/register.*.

CREATE OR REPLACE FUNCTION public.hospital_config_shape_problem(p_type text, p_key text, p_def jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  x jsonb;
  y jsonb;
  n int;
BEGIN
  IF p_type = 'form' AND p_key = 'triage_scale' THEN
    IF jsonb_typeof(p_def -> 'levels') <> 'array' OR jsonb_array_length(p_def -> 'levels') NOT BETWEEN 1 AND 10 THEN
      RETURN 'A triage scale has 1 to 10 levels.';
    END IF;
    FOR x IN SELECT * FROM jsonb_array_elements(p_def -> 'levels') LOOP
      IF coalesce(x ->> 'code', '') !~ '^[a-z0-9_-]{1,20}$' OR length(btrim(coalesce(x ->> 'label', ''))) NOT BETWEEN 1 AND 60
         OR coalesce(x ->> 'rank', '') !~ '^[0-9]{1,2}$' OR (x ->> 'rank')::int NOT BETWEEN 1 AND 10
         OR (x ? 'reassess_minutes' AND jsonb_typeof(x -> 'reassess_minutes') <> 'null'
             AND (coalesce(x ->> 'reassess_minutes', '') !~ '^[0-9]{1,4}$' OR (x ->> 'reassess_minutes')::int NOT BETWEEN 5 AND 1440)) THEN
        RETURN 'Each triage level has a code (a-z, 0-9), a label, a rank from 1 (most urgent) to 10, and optionally a reassessment interval of 5 to 1440 minutes.';
      END IF;
    END LOOP;
    SELECT count(*) - count(DISTINCT e ->> 'code') + count(*) - count(DISTINCT e ->> 'rank') INTO n FROM jsonb_array_elements(p_def -> 'levels') e;
    IF n > 0 THEN
      RETURN 'Each triage level needs its own code and its own rank.';
    END IF;
  ELSIF p_type = 'form' AND p_key = 'nursing_observations' THEN
    IF jsonb_typeof(p_def -> 'items') <> 'array' OR jsonb_array_length(p_def -> 'items') > 40 THEN
      RETURN 'The observation list has up to 40 items.';
    END IF;
    FOR x IN SELECT * FROM jsonb_array_elements(p_def -> 'items') LOOP
      IF coalesce(x ->> 'code', '') !~ '^[a-z0-9_]{1,30}$' OR length(btrim(coalesce(x ->> 'label', ''))) NOT BETWEEN 1 AND 60
         OR coalesce(x ->> 'kind', '') NOT IN ('number', 'text') OR length(coalesce(x ->> 'unit', '')) > 20
         OR (x ? 'min' AND jsonb_typeof(x -> 'min') NOT IN ('number', 'null')) OR (x ? 'max' AND jsonb_typeof(x -> 'max') NOT IN ('number', 'null')) THEN
        RETURN 'Each observation has a code (a-z, 0-9, _), a label, a kind (number or text), and optionally a unit and numeric limits.';
      END IF;
    END LOOP;
    SELECT count(*) - count(DISTINCT e ->> 'code') INTO n FROM jsonb_array_elements(p_def -> 'items') e;
    IF n > 0 THEN
      RETURN 'Each observation needs its own code.';
    END IF;
  ELSIF p_type = 'template' AND p_key LIKE 'consultation.%' THEN
    IF length(btrim(coalesce(p_def ->> 'name', ''))) NOT BETWEEN 1 AND 80 OR length(btrim(coalesce(p_def ->> 'specialty', ''))) NOT BETWEEN 1 AND 80 THEN
      RETURN 'A consultation template has a name and a specialty.';
    END IF;
    IF jsonb_typeof(p_def -> 'sections') <> 'array' OR jsonb_array_length(p_def -> 'sections') NOT BETWEEN 1 AND 30 THEN
      RETURN 'A consultation template has 1 to 30 sections.';
    END IF;
    FOR x IN SELECT * FROM jsonb_array_elements(p_def -> 'sections') LOOP
      IF coalesce(x ->> 'key', '') !~ '^[a-z0-9_]{1,40}$' OR length(btrim(coalesce(x ->> 'label', ''))) NOT BETWEEN 1 AND 80
         OR length(coalesce(x ->> 'hint', '')) > 200 OR (x ? 'required' AND jsonb_typeof(x -> 'required') NOT IN ('boolean', 'null')) THEN
        RETURN 'Each template section has a key (a-z, 0-9, _), a label, and optionally a hint and whether it is required.';
      END IF;
    END LOOP;
    SELECT count(*) - count(DISTINCT e ->> 'key') INTO n FROM jsonb_array_elements(p_def -> 'sections') e;
    IF n > 0 THEN
      RETURN 'Each template section needs its own key.';
    END IF;
  ELSIF p_type = 'terminology' AND p_key LIKE 'lab_test.%' THEN
    IF length(btrim(coalesce(p_def ->> 'name', ''))) NOT BETWEEN 1 AND 120 OR length(coalesce(p_def ->> 'specimen', '')) > 60 THEN
      RETURN 'A lab test has a name (up to 120 characters) and optionally a specimen.';
    END IF;
    IF jsonb_typeof(p_def -> 'components') <> 'array' OR jsonb_array_length(p_def -> 'components') NOT BETWEEN 1 AND 40 THEN
      RETURN 'A lab test has 1 to 40 components (one for a single result).';
    END IF;
    FOR x IN SELECT * FROM jsonb_array_elements(p_def -> 'components') LOOP
      IF jsonb_typeof(x) <> 'object' OR coalesce(x ->> 'code', '') !~ '^[a-z0-9_]{1,30}$' OR length(btrim(coalesce(x ->> 'label', ''))) NOT BETWEEN 1 AND 80
         OR coalesce(x ->> 'kind', '') NOT IN ('numeric', 'choice', 'text') OR length(coalesce(x ->> 'unit', '')) > 20 THEN
        RETURN 'Each component has a code (a-z, 0-9, _), a label, a kind (numeric, choice or text), and optionally a unit.';
      END IF;
      IF x ->> 'kind' = 'numeric' AND x ? 'ranges' AND jsonb_typeof(x -> 'ranges') <> 'null' THEN
        IF jsonb_typeof(x -> 'ranges') <> 'array' OR jsonb_array_length(x -> 'ranges') > 10 THEN
          RETURN format('%s: up to 10 reference ranges.', x ->> 'label');
        END IF;
        FOR y IN SELECT * FROM jsonb_array_elements(x -> 'ranges') LOOP
          IF jsonb_typeof(y) <> 'object' OR coalesce(y ->> 'sex', 'any') NOT IN ('any', 'male', 'female')
             OR EXISTS (SELECT 1 FROM unnest(ARRAY['age_min', 'age_max', 'low', 'high', 'critical_low', 'critical_high']) k
                         WHERE y ? k AND jsonb_typeof(y -> k) NOT IN ('number', 'null'))
             OR (y ->> 'age_min')::numeric < 0 OR (y ->> 'age_max')::numeric > 150
             OR (y ->> 'age_min')::numeric >= (y ->> 'age_max')::numeric THEN
            RETURN format('%s: each range has a sex (any, male or female), optionally an age band in years (from, up to), and numeric limits.', x ->> 'label');
          END IF;
          IF (y ->> 'low')::numeric > (y ->> 'high')::numeric
             OR (y ->> 'critical_low')::numeric > (y ->> 'low')::numeric
             OR (y ->> 'critical_high')::numeric < (y ->> 'high')::numeric
             OR (y ->> 'critical_low')::numeric >= (y ->> 'critical_high')::numeric THEN
            RETURN format('%s: the limits must be in order (critical low, low, high, critical high).', x ->> 'label');
          END IF;
        END LOOP;
      ELSIF x ->> 'kind' = 'choice' THEN
        IF jsonb_typeof(x -> 'choices') <> 'array' OR jsonb_array_length(x -> 'choices') NOT BETWEEN 1 AND 20 THEN
          RETURN format('%s: a choice has 1 to 20 answers.', x ->> 'label');
        END IF;
        FOR y IN SELECT * FROM jsonb_array_elements(x -> 'choices') LOOP
          IF jsonb_typeof(y) <> 'object' OR length(btrim(coalesce(y ->> 'value', ''))) NOT BETWEEN 1 AND 40
             OR coalesce(y ->> 'flag', 'none') NOT IN ('none', 'abnormal', 'critical') THEN
            RETURN format('%s: each answer has a value and optionally a mark (abnormal or critical).', x ->> 'label');
          END IF;
        END LOOP;
        SELECT count(*) - count(DISTINCT lower(btrim(e ->> 'value'))) INTO n FROM jsonb_array_elements(x -> 'choices') e;
        IF n > 0 THEN
          RETURN format('%s: each answer must be different.', x ->> 'label');
        END IF;
      END IF;
    END LOOP;
    SELECT count(*) - count(DISTINCT e ->> 'code') INTO n FROM jsonb_array_elements(p_def -> 'components') e;
    IF n > 0 THEN
      RETURN 'Each component needs its own code.';
    END IF;
  ELSIF p_type = 'terminology' AND p_key LIKE 'imaging.%' THEN
    IF length(btrim(coalesce(p_def ->> 'name', ''))) NOT BETWEEN 1 AND 120 OR length(btrim(coalesce(p_def ->> 'modality', ''))) NOT BETWEEN 1 AND 40
       OR length(coalesce(p_def ->> 'body_part', '')) > 60 OR length(coalesce(p_def ->> 'preparation', '')) > 500 THEN
      RETURN 'An imaging procedure has a name and a modality, and optionally a body part and preparation instructions.';
    END IF;
  ELSIF p_type = 'workflow' AND p_key = 'results_release' THEN
    IF jsonb_typeof(p_def -> 'two_person_release') <> 'boolean' THEN
      RETURN 'Say whether results need a second person to release them.';
    END IF;
  ELSIF p_type = 'workflow' AND p_key = 'lab_lifecycle' THEN
    IF EXISTS (SELECT 1 FROM unnest(ARRAY['require_acceptance', 'require_specimen', 'processing_step', 'release_on_validation', 'validator_must_differ']) k
                WHERE p_def ? k AND jsonb_typeof(p_def -> k) <> 'boolean') THEN
      RETURN 'Each laboratory workflow step is on or off.';
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(ARRAY['validator_roles', 'escalate_to_roles']) k
                WHERE p_def ? k AND (jsonb_typeof(p_def -> k) <> 'array' OR jsonb_array_length(p_def -> k) > 20
                                     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_def -> k) r WHERE jsonb_typeof(r) <> 'string' OR length(btrim(r #>> '{}')) NOT BETWEEN 1 AND 60))) THEN
      RETURN 'Roles are listed by name (up to 20).';
    END IF;
    IF p_def ? 'critical_ack_minutes' AND jsonb_typeof(p_def -> 'critical_ack_minutes') <> 'null'
       AND (jsonb_typeof(p_def -> 'critical_ack_minutes') <> 'number' OR (p_def ->> 'critical_ack_minutes') !~ '^[0-9]{1,4}$'
            OR (p_def ->> 'critical_ack_minutes')::int NOT BETWEEN 5 AND 1440) THEN
      RETURN 'The time to acknowledge a critical result is 5 to 1440 minutes, or not set.';
    END IF;
  ELSIF p_type = 'workflow' AND p_key = 'imaging_lifecycle' THEN
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_def) k WHERE k NOT IN ('require_scheduling', 'verifier_must_differ', 'verifier_roles')) THEN
      RETURN 'The radiology workflow has: scheduling required, a second person to verify, and the roles that verify.';
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(ARRAY['require_scheduling', 'verifier_must_differ']) k WHERE p_def ? k AND jsonb_typeof(p_def -> k) <> 'boolean') THEN
      RETURN 'Each radiology workflow setting is on or off.';
    END IF;
    IF p_def ? 'verifier_roles' AND (jsonb_typeof(p_def -> 'verifier_roles') <> 'array' OR jsonb_array_length(p_def -> 'verifier_roles') > 20
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_def -> 'verifier_roles') r WHERE jsonb_typeof(r) <> 'string' OR length(btrim(r #>> '{}')) NOT BETWEEN 1 AND 60)) THEN
      RETURN 'Roles are listed by name (up to 20).';
    END IF;
  ELSIF p_type = 'workflow' AND p_key = 'imaging_integration' THEN
    IF jsonb_typeof(p_def -> 'enabled') <> 'boolean' OR length(coalesce(p_def ->> 'system', '')) > 60
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_def) k WHERE k NOT IN ('enabled', 'system')) THEN
      RETURN 'The imaging integration is on or off, with optionally the name of the system it feeds.';
    END IF;
  ELSIF p_type = 'workflow' AND p_key = 'continuity' THEN
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_def) k
                WHERE k NOT IN ('reminder_hours_before', 'missed_grace_minutes', 'missed_outreach', 'post_consultation_hours', 'post_discharge_hours',
                                'review_reminder_days_before', 'notify_on_booking', 'max_attempts', 'retry_minutes', 'task_escalate_after_minutes')) THEN
      RETURN 'The continuity settings are: reminder hours, missed-appointment grace and outreach, follow-up hours after a consultation and after discharge, review reminder days, booking notices, attempts, retry minutes and task escalation minutes.';
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(ARRAY['missed_outreach', 'notify_on_booking']) k WHERE p_def ? k AND jsonb_typeof(p_def -> k) <> 'boolean') THEN
      RETURN 'Missed-appointment outreach and booking notices are on or off.';
    END IF;
    IF EXISTS (SELECT 1 FROM (VALUES ('reminder_hours_before', 0, 168), ('missed_grace_minutes', 5, 1440), ('post_consultation_hours', 0, 720),
                                     ('post_discharge_hours', 0, 720), ('review_reminder_days_before', 0, 30), ('max_attempts', 1, 10),
                                     ('retry_minutes', 1, 1440), ('task_escalate_after_minutes', 5, 10080)) r(k, lo, hi)
                WHERE p_def ? r.k AND (jsonb_typeof(p_def -> r.k) <> 'number' OR (p_def ->> r.k) !~ '^[0-9]{1,5}$'
                                       OR (p_def ->> r.k)::int NOT BETWEEN r.lo AND r.hi)) THEN
      RETURN 'Each continuity setting is a whole number in its range: reminder 0-168 hours, grace 5-1440 minutes, follow-ups 0-720 hours, review 0-30 days, attempts 1-10, retry 1-1440 minutes, escalation 5-10080 minutes.';
    END IF;
  ELSIF p_type = 'form' AND p_key = 'procedure_checklist' THEN
    IF jsonb_typeof(p_def -> 'items') <> 'array' OR jsonb_array_length(p_def -> 'items') NOT BETWEEN 1 AND 40 THEN
      RETURN 'A procedure checklist has 1 to 40 items.';
    END IF;
    FOR x IN SELECT * FROM jsonb_array_elements(p_def -> 'items') LOOP
      IF jsonb_typeof(x) <> 'object' OR coalesce(x ->> 'code', '') !~ '^[a-z0-9_]{1,30}$' OR length(btrim(coalesce(x ->> 'label', ''))) NOT BETWEEN 1 AND 120
         OR coalesce(x ->> 'kind', '') NOT IN ('yes_no', 'text') OR (x ? 'required' AND jsonb_typeof(x -> 'required') NOT IN ('boolean', 'null')) THEN
        RETURN 'Each checklist item has a code (a-z, 0-9, _), a label, a kind (yes/no or text), and optionally whether it is required.';
      END IF;
    END LOOP;
    SELECT count(*) - count(DISTINCT e ->> 'code') INTO n FROM jsonb_array_elements(p_def -> 'items') e;
    IF n > 0 THEN
      RETURN 'Each checklist item needs its own code.';
    END IF;
  ELSIF p_type = 'template' AND p_key LIKE 'register.%' THEN
    RETURN public.hospital_register_shape_problem(p_def);
  ELSIF p_type = 'report_layout' THEN
    RETURN public.hospital_report_layout_problem(p_key, p_def);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_shape_problem(text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_config_shape_problem(text, text, jsonb) TO authenticated, service_role;


-- The continuity job's follow-up messages (definition of carehub_20270219): a visit closed as admitted_to_ward is
-- followed by the inpatient stay, not by a post-consultation message.
CREATE OR REPLACE FUNCTION public.hospital_job_generate(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r       record;
  v_rem   int := 0;
  v_rev   int := 0;
  v_pc    int := 0;
  v_pd    int := 0;
  v_errs  jsonb := '[]'::jsonb;
  v_today date := (now() AT TIME ZONE 'Africa/Lagos')::date;
BEGIN
  FOR r IN SELECT a.id, a.business_id, a.client_id, a.starts_at, a.encounter_id, a.follow_up_id, s.cfg
             FROM public.appointments a JOIN public.businesses b ON b.id = a.business_id AND b.business_type = 'hospital'
             CROSS JOIN LATERAL (SELECT public.hospital_continuity_settings(a.business_id) AS cfg) s
            WHERE a.status = 'confirmed' AND a.client_id IS NOT NULL AND a.starts_at > now() + interval '30 minutes'
              AND (p_business_id IS NULL OR a.business_id = p_business_id)
              AND (s.cfg ->> 'reminder_hours_before')::int > 0
              AND a.starts_at - make_interval(hours => (s.cfg ->> 'reminder_hours_before')::int) <= now()
              AND NOT EXISTS (SELECT 1 FROM public.hospital_communications m WHERE m.business_id = a.business_id
                                AND m.idempotency_key = 'appointment_reminder:' || a.id::text || ':' || extract(epoch FROM a.starts_at)::bigint::text)
            LIMIT 1000 LOOP
    BEGIN
      IF public.hospital_comm_schedule(r.business_id, r.client_id, 'appointment_reminder',
           'appointment_reminder:' || r.id::text || ':' || extract(epoch FROM r.starts_at)::bigint::text, now(), r.starts_at,
           r.encounter_id, r.id, r.follow_up_id) IS NOT NULL THEN
        v_rem := v_rem + 1;
      END IF;
    EXCEPTION WHEN others THEN
      v_errs := v_errs || jsonb_build_array(jsonb_build_object('step', 'reminder', 'id', r.id, 'error', left(SQLERRM, 200)));
    END;
  END LOOP;
  FOR r IN SELECT f.id, f.business_id, e.client_id, f.patient_id, f.follow_up_date::date AS due
             FROM public.follow_ups f JOIN public.encounters e ON e.id = f.patient_id
             JOIN public.businesses b ON b.id = f.business_id AND b.business_type = 'hospital'
             CROSS JOIN LATERAL (SELECT (public.hospital_continuity_settings(f.business_id) ->> 'review_reminder_days_before')::int AS days) s
            WHERE f.status = 'booked' AND f.follow_up_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND s.days > 0 AND e.client_id IS NOT NULL
              AND (p_business_id IS NULL OR f.business_id = p_business_id)
              AND f.follow_up_date::date >= v_today AND f.follow_up_date::date - s.days <= v_today
              AND NOT EXISTS (SELECT 1 FROM public.appointments a WHERE a.follow_up_id = f.id AND a.status IN ('pending', 'confirmed', 'arrived', 'checked_in', 'completed'))
              AND NOT EXISTS (SELECT 1 FROM public.hospital_communications m WHERE m.business_id = f.business_id AND m.idempotency_key = 'review_reminder:' || f.id::text)
            LIMIT 1000 LOOP
    BEGIN
      IF public.hospital_comm_schedule(r.business_id, r.client_id, 'review_reminder', 'review_reminder:' || r.id::text, now(),
           (r.due::timestamp + interval '9 hours') AT TIME ZONE 'Africa/Lagos', r.patient_id, NULL, r.id) IS NOT NULL THEN
        v_rev := v_rev + 1;
      END IF;
    EXCEPTION WHEN others THEN
      v_errs := v_errs || jsonb_build_array(jsonb_build_object('step', 'review', 'id', r.id, 'error', left(SQLERRM, 200)));
    END;
  END LOOP;
  FOR r IN SELECT e.id, e.business_id, e.client_id, e.closed_at,
                  (e.encounter_type = 'inpatient' OR e.responsible_service = 'inpatient') AS inpatient, s.cfg
             FROM public.encounters e JOIN public.businesses b ON b.id = e.business_id AND b.business_type = 'hospital'
             CROSS JOIN LATERAL (SELECT public.hospital_continuity_settings(e.business_id) AS cfg) s
            WHERE e.closed_at IS NOT NULL AND e.client_id IS NOT NULL
              AND e.status NOT IN ('at_reception', 'at_triage', 'at_doctor', 'at_lab', 'at_pharmacy', 'admitted', 'admitted_to_ward')
              AND (p_business_id IS NULL OR e.business_id = p_business_id)
              AND e.closed_at > now() - interval '7 days'
            LIMIT 2000 LOOP
    BEGIN
      IF r.inpatient AND (r.cfg ->> 'post_discharge_hours')::int > 0
         AND r.closed_at + make_interval(hours => (r.cfg ->> 'post_discharge_hours')::int) <= now()
         AND r.closed_at + make_interval(hours => (r.cfg ->> 'post_discharge_hours')::int) > now() - interval '2 days' THEN
        IF public.hospital_comm_schedule(r.business_id, r.client_id, 'post_discharge', 'post_discharge:' || r.id::text, now(), now(), r.id, NULL, NULL) IS NOT NULL THEN
          v_pd := v_pd + 1;
        END IF;
      ELSIF NOT r.inpatient AND (r.cfg ->> 'post_consultation_hours')::int > 0
         AND EXISTS (SELECT 1 FROM public.consultations c WHERE c.patient_id = r.id AND c.status = 'completed')
         AND r.closed_at + make_interval(hours => (r.cfg ->> 'post_consultation_hours')::int) <= now()
         AND r.closed_at + make_interval(hours => (r.cfg ->> 'post_consultation_hours')::int) > now() - interval '2 days' THEN
        IF public.hospital_comm_schedule(r.business_id, r.client_id, 'post_consultation', 'post_consultation:' || r.id::text, now(), now(), r.id, NULL, NULL) IS NOT NULL THEN
          v_pc := v_pc + 1;
        END IF;
      END IF;
    EXCEPTION WHEN others THEN
      v_errs := v_errs || jsonb_build_array(jsonb_build_object('step', 'follow_up_message', 'id', r.id, 'error', left(SQLERRM, 200)));
    END;
  END LOOP;
  RETURN jsonb_build_object('reminders', v_rem, 'review_reminders', v_rev, 'post_consultation', v_pc, 'post_discharge', v_pd, 'errors', v_errs);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_job_generate(uuid) FROM PUBLIC, anon, authenticated;

-- ── 3. Wards and beds ───────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.hospital_bed_states (
  bed_unit_id     uuid PRIMARY KEY REFERENCES public.hospital_units(id) ON DELETE CASCADE,
  business_id     uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  state           text NOT NULL CHECK (state IN ('available', 'cleaning', 'out_of_service')),
  note            text CHECK (note IS NULL OR length(note) <= 300),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid,
  updated_by_name text
);
CREATE INDEX IF NOT EXISTS hospital_bed_states_business_idx ON public.hospital_bed_states (business_id);

-- ── 4. Admissions, bed allocations, transfers ───────────────────────────────

CREATE TABLE IF NOT EXISTS public.hospital_admissions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id          uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  client_id            uuid NOT NULL REFERENCES public.clients(id),
  source_encounter_id  uuid NOT NULL REFERENCES public.encounters(id),
  encounter_id         uuid UNIQUE REFERENCES public.encounters(id),
  consultation_id      uuid REFERENCES public.consultations(id),
  status               text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'declined', 'cancelled', 'admitted', 'discharged')),
  urgency              text NOT NULL DEFAULT 'routine' CHECK (urgency IN ('routine', 'urgent', 'emergency')),
  reason               text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 1000),
  requested_ward_id    uuid REFERENCES public.hospital_units(id),
  requested_ward_note  text CHECK (requested_ward_note IS NULL OR length(requested_ward_note) <= 120),
  requested_by_id      uuid,
  requested_by_name    text NOT NULL,
  requested_role       text,
  requested_at         timestamptz NOT NULL DEFAULT now(),
  decided_by_id        uuid,
  decided_by_name      text,
  decided_role         text,
  decided_at           timestamptz,
  decision_note        text CHECK (decision_note IS NULL OR length(decision_note) <= 1000),
  ward_unit_id         uuid REFERENCES public.hospital_units(id),
  attending_staff_id   uuid REFERENCES public.staff(id) ON DELETE SET NULL,
  admitted_at          timestamptz,
  discharged_at        timestamptz,
  discharged_by_id     uuid,
  discharged_by_name   text,
  discharge_destination text CHECK (discharge_destination IS NULL OR discharge_destination IN ('home', 'other_facility', 'against_advice', 'deceased')),
  discharge_note       text CHECK (discharge_note IS NULL OR length(discharge_note) <= 1000),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hospital_admissions_admitted CHECK (status NOT IN ('admitted', 'discharged') OR (encounter_id IS NOT NULL AND ward_unit_id IS NOT NULL AND admitted_at IS NOT NULL)),
  CONSTRAINT hospital_admissions_discharged CHECK (status <> 'discharged' OR (discharged_at IS NOT NULL AND discharge_destination IS NOT NULL)),
  CONSTRAINT hospital_admissions_decided CHECK (status NOT IN ('declined', 'cancelled') OR (decided_at IS NOT NULL AND nullif(btrim(coalesce(decision_note, '')), '') IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS hospital_admissions_business_idx ON public.hospital_admissions (business_id, status);
CREATE INDEX IF NOT EXISTS hospital_admissions_client_idx ON public.hospital_admissions (client_id);
CREATE INDEX IF NOT EXISTS hospital_admissions_source_idx ON public.hospital_admissions (source_encounter_id);
CREATE UNIQUE INDEX IF NOT EXISTS hospital_admissions_one_active ON public.hospital_admissions (business_id, client_id)
  WHERE status IN ('requested', 'admitted');

CREATE TABLE IF NOT EXISTS public.hospital_bed_allocations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  admission_id      uuid NOT NULL REFERENCES public.hospital_admissions(id),
  patient_id        uuid NOT NULL REFERENCES public.encounters(id),
  bed_unit_id       uuid NOT NULL REFERENCES public.hospital_units(id),
  ward_unit_id      uuid NOT NULL REFERENCES public.hospital_units(id),
  allocated_at      timestamptz NOT NULL DEFAULT now(),
  allocated_by_id   uuid,
  allocated_by_name text NOT NULL,
  released_at       timestamptz,
  released_by_id    uuid,
  released_by_name  text,
  release_reason    text CHECK (release_reason IS NULL OR release_reason IN ('transfer', 'discharge', 'correction')),
  release_note      text CHECK (release_note IS NULL OR length(release_note) <= 500),
  CONSTRAINT hospital_bed_allocations_release CHECK ((released_at IS NULL) = (release_reason IS NULL))
);
-- No double allocation: one open allocation per bed, and one per admission.
CREATE UNIQUE INDEX IF NOT EXISTS hospital_bed_allocations_bed_open ON public.hospital_bed_allocations (bed_unit_id) WHERE released_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS hospital_bed_allocations_admission_open ON public.hospital_bed_allocations (admission_id) WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS hospital_bed_allocations_business_idx ON public.hospital_bed_allocations (business_id);

CREATE TABLE IF NOT EXISTS public.hospital_transfers (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  admission_id        uuid NOT NULL REFERENCES public.hospital_admissions(id),
  patient_id          uuid NOT NULL REFERENCES public.encounters(id),
  from_ward_id        uuid REFERENCES public.hospital_units(id),
  from_bed_id         uuid REFERENCES public.hospital_units(id),
  to_ward_id          uuid NOT NULL REFERENCES public.hospital_units(id),
  to_bed_id           uuid REFERENCES public.hospital_units(id),
  reason              text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 500),
  condition_summary   text CHECK (condition_summary IS NULL OR length(condition_summary) <= 2000),
  outstanding_actions text CHECK (outstanding_actions IS NULL OR length(outstanding_actions) <= 2000),
  transferred_by_id   uuid,
  transferred_by_name text NOT NULL,
  transferred_role    text,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hospital_transfers_admission_idx ON public.hospital_transfers (admission_id, created_at);

-- An allocation changes once, when it is released; nothing else of it ever changes.
CREATE OR REPLACE FUNCTION public.hospital_bed_allocations_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF OLD.released_at IS NOT NULL
     OR (to_jsonb(NEW) - ARRAY['released_at', 'released_by_id', 'released_by_name', 'release_reason', 'release_note'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['released_at', 'released_by_id', 'released_by_name', 'release_reason', 'release_note']) THEN
    RAISE EXCEPTION 'A bed allocation is only ever released, once.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_bed_allocations_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_bed_allocations_guard ON public.hospital_bed_allocations;
CREATE TRIGGER hospital_bed_allocations_guard BEFORE UPDATE ON public.hospital_bed_allocations
  FOR EACH ROW EXECUTE FUNCTION public.hospital_bed_allocations_guard();

-- An admission's patient, visits, request and decision never change once recorded.
CREATE OR REPLACE FUNCTION public.hospital_admissions_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NEW.business_id IS DISTINCT FROM OLD.business_id OR NEW.client_id IS DISTINCT FROM OLD.client_id
     OR NEW.source_encounter_id IS DISTINCT FROM OLD.source_encounter_id OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.requested_by_id IS DISTINCT FROM OLD.requested_by_id OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
     OR (OLD.encounter_id IS NOT NULL AND NEW.encounter_id IS DISTINCT FROM OLD.encounter_id)
     OR (OLD.decided_at IS NOT NULL AND (NEW.decided_at IS DISTINCT FROM OLD.decided_at OR NEW.decided_by_id IS DISTINCT FROM OLD.decided_by_id))
     OR OLD.status IN ('declined', 'cancelled', 'discharged')
     OR (OLD.status = 'admitted' AND NEW.status NOT IN ('admitted', 'discharged')) THEN
    RAISE EXCEPTION 'An admission''s request, decision and visits cannot be changed.' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_admissions_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_admissions_guard ON public.hospital_admissions;
CREATE TRIGGER hospital_admissions_guard BEFORE UPDATE ON public.hospital_admissions
  FOR EACH ROW EXECUTE FUNCTION public.hospital_admissions_guard();

-- A note in the visit's shared thread: where the patient went, never why (audit N5). Internal.
CREATE OR REPLACE FUNCTION public.hospital_ext_thread(p_encounter_id uuid, p_department text, p_message text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  SELECT e.id, e.business_id, coalesce((SELECT a.staff_name FROM public.pos_actor(e.business_id) a LIMIT 1), 'CareHub'),
         coalesce(nullif(public.hospital_my_role_label(e.business_id), ''), 'System'), p_department, p_message, 'movement'
    FROM public.encounters e WHERE e.id = p_encounter_id
$$;
REVOKE ALL ON FUNCTION public.hospital_ext_thread(uuid, text, text) FROM PUBLIC, anon, authenticated;

-- A unit's display name. Internal.
CREATE OR REPLACE FUNCTION public.hospital_unit_name(p_unit_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT u.name FROM public.hospital_units u WHERE u.id = p_unit_id
$$;
REVOKE ALL ON FUNCTION public.hospital_unit_name(uuid) FROM PUBLIC, anon, authenticated;

-- Whether the caller may see an admission at all (any of reception, nursing, doctor at an inpatient hospital, within
-- the scope of its current visit), and whether they may see its clinical content (nursing or doctor). Internal.
CREATE OR REPLACE FUNCTION public.hospital_admission_access(p_admission_id uuid, OUT can_see boolean, OUT clinical boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a public.hospital_admissions%ROWTYPE;
BEGIN
  can_see := false;
  clinical := false;
  SELECT * INTO a FROM public.hospital_admissions WHERE id = p_admission_id;
  IF NOT FOUND OR NOT public.hospital_ext_can(a.business_id, 'inpatient', 'reception', 'triage', 'doctor')
     OR NOT (public.hospital_visit_in_scope(coalesce(a.encounter_id, a.source_encounter_id))
             OR (a.status = 'requested' AND public.hospital_visit_in_scope(a.source_encounter_id))) THEN
    RETURN;
  END IF;
  can_see := true;
  clinical := public.hospital_can(a.business_id, 'triage', 'doctor');
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_admission_access(uuid) FROM PUBLIC, anon, authenticated;

-- An admission as the app shows it. Clinical fields (reason, notes) only when p_clinical. Internal.
CREATE OR REPLACE FUNCTION public.hospital_admission_json(p_admission_id uuid, p_clinical boolean)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RETURN (SELECT jsonb_build_object(
           'id', a.id, 'status', a.status, 'urgency', a.urgency, 'client_id', a.client_id,
           'patient_name', c.full_name, 'source_encounter_id', a.source_encounter_id, 'source_reg_no', se.reg_no,
           'encounter_id', a.encounter_id, 'reg_no', ie.reg_no,
           'requested_ward_id', a.requested_ward_id, 'requested_ward', public.hospital_unit_name(a.requested_ward_id),
           'requested_by_name', a.requested_by_name, 'requested_at', a.requested_at,
           'decided_by_name', a.decided_by_name, 'decided_at', a.decided_at,
           'ward_unit_id', a.ward_unit_id, 'ward', public.hospital_unit_name(a.ward_unit_id),
           'bed_unit_id', b.bed_unit_id, 'bed', public.hospital_unit_name(b.bed_unit_id), 'bed_since', b.allocated_at,
           'attending_staff_id', a.attending_staff_id,
           'attending_name', (SELECT coalesce(nullif(btrim(s.full_name), ''), s.email) FROM public.staff s WHERE s.id = a.attending_staff_id),
           'admitted_at', a.admitted_at, 'discharged_at', a.discharged_at, 'discharge_destination', a.discharge_destination,
           'days', CASE WHEN a.admitted_at IS NOT NULL THEN (coalesce(a.discharged_at, now())::date - a.admitted_at::date) END,
           'consultation_id', a.consultation_id)
         || CASE WHEN p_clinical THEN jsonb_build_object(
              'reason', a.reason, 'requested_ward_note', a.requested_ward_note, 'decision_note', a.decision_note,
              'discharge_note', a.discharge_note,
              'reviewed_today', EXISTS (SELECT 1 FROM public.clinical_documents d
                                         WHERE d.patient_id = a.encounter_id AND d.note_type = 'progress_note' AND d.status = 'signed'
                                           AND (d.signed_at AT TIME ZONE 'Africa/Lagos')::date = (now() AT TIME ZONE 'Africa/Lagos')::date),
              'summary_status', (SELECT s.status FROM public.hospital_discharge_summaries s WHERE s.admission_id = a.id),
              'open_procedures', (SELECT count(*) FROM public.hospital_procedures p
                                   WHERE p.patient_id IN (a.encounter_id, a.source_encounter_id) AND p.status IN ('requested', 'scheduled', 'in_progress')))
            ELSE '{}'::jsonb END
    FROM public.hospital_admissions a
    JOIN public.clients c ON c.id = a.client_id
    JOIN public.encounters se ON se.id = a.source_encounter_id
    LEFT JOIN public.encounters ie ON ie.id = a.encounter_id
    LEFT JOIN public.hospital_bed_allocations b ON b.admission_id = a.id AND b.released_at IS NULL
   WHERE a.id = p_admission_id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_admission_json(uuid, boolean) FROM PUBLIC, anon, authenticated;

-- Record an admission request. Internal: hospital_request_admission and the consultation trigger.
CREATE OR REPLACE FUNCTION public.hospital_admission_insert(p_encounter public.encounters, p_reason text, p_urgency text, p_ward uuid,
                                                            p_ward_note text, p_consultation_id uuid, p_by_name text, p_role text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.hospital_admissions (business_id, client_id, source_encounter_id, consultation_id, urgency, reason,
                                          requested_ward_id, requested_ward_note, requested_by_id, requested_by_name, requested_role)
  VALUES (p_encounter.business_id, p_encounter.client_id, p_encounter.id, p_consultation_id, p_urgency, p_reason,
          p_ward, p_ward_note, auth.uid(), coalesce(nullif(btrim(p_by_name), ''), 'Staff'), p_role)
  RETURNING id INTO v_id;
  PERFORM public.hospital_ext_thread(p_encounter.id, 'Inpatient', 'Admission requested.');
  PERFORM public.hospital_audit(p_encounter.business_id, 'request', 'admission', v_id::text, p_encounter.client_id,
                                jsonb_build_object('urgency', p_urgency, 'from_consultation', p_consultation_id IS NOT NULL));
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_admission_insert(public.encounters, text, text, uuid, text, uuid, text, text) FROM PUBLIC, anon, authenticated;

-- A doctor asks for a patient on an open visit to be admitted.
CREATE OR REPLACE FUNCTION public.hospital_request_admission(p_encounter_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  e       public.encounters%ROWTYPE;
  v_d     jsonb := coalesce(p_details, '{}'::jsonb);
  v_ward  uuid := public.hospital_uuid_or_null(v_d ->> 'requested_ward_id');
  v_urg   text := coalesce(nullif(btrim(v_d ->> 'urgency'), ''), 'routine');
  v_id    uuid;
  v_me    jsonb;
BEGIN
  SELECT * INTO e FROM public.encounters WHERE id = p_encounter_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_ext_can(e.business_id, 'inpatient', 'doctor') OR NOT public.hospital_visit_in_scope(e.id) THEN
    RAISE EXCEPTION 'Only a doctor of this hospital, with inpatient services on, can request an admission for this visit.' USING ERRCODE = '42501';
  END IF;
  IF e.closed_at IS NOT NULL OR e.encounter_type = 'inpatient' THEN
    RAISE EXCEPTION 'Admission is requested from an open outpatient or emergency visit.' USING ERRCODE = '22023';
  END IF;
  IF v_urg NOT IN ('routine', 'urgent', 'emergency') THEN
    RAISE EXCEPTION 'Urgency is routine, urgent or emergency.' USING ERRCODE = '22023';
  END IF;
  IF (v_d ->> 'requested_ward_id') IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.hospital_units u WHERE u.id = v_ward AND u.business_id = e.business_id AND u.kind = 'ward' AND u.active) THEN
    RAISE EXCEPTION 'Choose an active ward of this hospital.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.hospital_admissions a WHERE a.business_id = e.business_id AND a.client_id = e.client_id AND a.status IN ('requested', 'admitted')) THEN
    RAISE EXCEPTION 'This patient already has an admission requested or in progress.' USING ERRCODE = '23505';
  END IF;
  v_me := public.hospital_me(e.business_id);
  v_id := public.hospital_admission_insert(e, public.hospital_text(v_d ->> 'reason', 'The reason for admission', 1000, true), v_urg, v_ward,
                                           public.hospital_text(v_d ->> 'requested_ward_note', 'The ward note', 120), NULL,
                                           v_me ->> 'name', v_me ->> 'role');
  RETURN public.hospital_admission_json(v_id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_request_admission(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_request_admission(uuid, jsonb) TO authenticated, service_role;

-- Allocate a bed to an admitted patient. Internal: the bed is locked first, so two allocations of one bed cannot
-- both pass; the partial unique indexes are the last line.
CREATE OR REPLACE FUNCTION public.hospital_bed_allocate(p_admission public.hospital_admissions, p_bed_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_id    uuid;
  v_state text;
BEGIN
  PERFORM 1 FROM public.hospital_units u
   WHERE u.id = p_bed_id AND u.business_id = p_admission.business_id AND u.kind = 'bed' AND u.active
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Choose an active bed of this hospital.' USING ERRCODE = '22023';
  END IF;
  IF public.hospital_unit_ward(p_bed_id) IS DISTINCT FROM p_admission.ward_unit_id THEN
    RAISE EXCEPTION 'That bed is not on the patient''s ward; transfer the patient to move wards.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.hospital_bed_allocations b WHERE b.bed_unit_id = p_bed_id AND b.released_at IS NULL) THEN
    RAISE EXCEPTION 'That bed is already occupied.' USING ERRCODE = '23505';
  END IF;
  SELECT s.state INTO v_state FROM public.hospital_bed_states s WHERE s.bed_unit_id = p_bed_id;
  IF coalesce(v_state, 'available') <> 'available' THEN
    RAISE EXCEPTION 'That bed is not available (%).', replace(v_state, '_', ' ') USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.hospital_bed_allocations b WHERE b.admission_id = p_admission.id AND b.released_at IS NULL) THEN
    RAISE EXCEPTION 'The patient already has a bed; move them with a transfer.' USING ERRCODE = '23505';
  END IF;
  INSERT INTO public.hospital_bed_allocations (business_id, admission_id, patient_id, bed_unit_id, ward_unit_id, allocated_by_id, allocated_by_name)
  VALUES (p_admission.business_id, p_admission.id, p_admission.encounter_id, p_bed_id, p_admission.ward_unit_id, auth.uid(),
          coalesce(public.hospital_me(p_admission.business_id) ->> 'name', 'Staff'))
  RETURNING id INTO v_id;
  PERFORM public.hospital_audit(p_admission.business_id, 'allocate', 'bed', p_bed_id::text, p_admission.client_id,
                                jsonb_build_object('admission_id', p_admission.id));
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_bed_allocate(public.hospital_admissions, uuid) FROM PUBLIC, anon, authenticated;

-- Release a patient's current bed, if any. Internal.
CREATE OR REPLACE FUNCTION public.hospital_bed_release(p_admission public.hospital_admissions, p_reason text, p_note text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_bed uuid;
BEGIN
  UPDATE public.hospital_bed_allocations
     SET released_at = now(), released_by_id = auth.uid(), release_reason = p_reason, release_note = p_note,
         released_by_name = coalesce(public.hospital_me(p_admission.business_id) ->> 'name', 'Staff')
   WHERE admission_id = p_admission.id AND released_at IS NULL
  RETURNING bed_unit_id INTO v_bed;
  RETURN v_bed;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_bed_release(public.hospital_admissions, text, text) FROM PUBLIC, anon, authenticated;

-- Approve (opening the inpatient visit on a ward, optionally with a bed) or decline an admission request.
CREATE OR REPLACE FUNCTION public.hospital_decide_admission(p_admission_id uuid, p_decision text, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a       public.hospital_admissions%ROWTYPE;
  e       public.encounters%ROWTYPE;
  v_d     jsonb := coalesce(p_details, '{}'::jsonb);
  v_ward  uuid;
  v_att   uuid;
  v_note  text;
  v_me    jsonb;
  v_enc   uuid;
  v_wname text;
  v_ok    boolean;
BEGIN
  SELECT * INTO a FROM public.hospital_admissions WHERE id = p_admission_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_ext_can(a.business_id, 'inpatient', 'triage', 'doctor') THEN
    RAISE EXCEPTION 'Only a doctor, the Owner or the ward''s lead nurse can decide on this admission.' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('approve', 'decline') THEN
    RAISE EXCEPTION 'Approve or decline.' USING ERRCODE = '22023';
  END IF;
  v_ward := coalesce(public.hospital_uuid_or_null(v_d ->> 'ward_unit_id'), a.requested_ward_id);
  v_ok := (public.hospital_can(a.business_id, 'doctor') AND public.hospital_visit_in_scope(a.source_encounter_id))
          OR coalesce(public.is_business_owner(a.business_id), false)
          OR (public.hospital_can(a.business_id, 'triage') AND v_ward IS NOT NULL AND public.hospital_i_lead_unit(a.business_id, v_ward));
  IF NOT v_ok THEN
    RAISE EXCEPTION 'Only a doctor, the Owner or the ward''s lead nurse can decide on this admission.' USING ERRCODE = '42501';
  END IF;
  IF a.status <> 'requested' THEN
    RAISE EXCEPTION 'This admission has already been %.', a.status USING ERRCODE = '22023';
  END IF;
  SELECT * INTO e FROM public.encounters WHERE id = a.source_encounter_id FOR UPDATE;
  v_me := public.hospital_me(a.business_id);
  v_note := public.hospital_text(v_d ->> 'note', 'The note', 1000, p_decision = 'decline');

  IF p_decision = 'decline' THEN
    UPDATE public.hospital_admissions
       SET status = 'declined', decided_by_id = auth.uid(), decided_by_name = v_me ->> 'name', decided_role = v_me ->> 'role',
           decided_at = now(), decision_note = v_note
     WHERE id = a.id;
    IF e.status = 'admitted' AND e.closed_at IS NULL THEN
      UPDATE public.encounters SET status = 'at_doctor' WHERE id = e.id;
      PERFORM public.hospital_ext_thread(e.id, 'Inpatient', 'Admission not approved. The patient is back in the doctor''s queue.');
    ELSE
      PERFORM public.hospital_ext_thread(e.id, 'Inpatient', 'Admission not approved.');
    END IF;
    PERFORM public.hospital_audit(a.business_id, 'decline', 'admission', a.id::text, a.client_id, '{}'::jsonb);
    RETURN public.hospital_admission_json(a.id, true);
  END IF;

  IF v_ward IS NULL OR NOT EXISTS (SELECT 1 FROM public.hospital_units u WHERE u.id = v_ward AND u.business_id = a.business_id AND u.kind = 'ward' AND u.active) THEN
    RAISE EXCEPTION 'Choose an active ward of this hospital.' USING ERRCODE = '22023';
  END IF;
  IF e.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'The visit this admission was requested from has closed (%); request the admission again from an open visit.',
      replace(e.status, '_', ' ') USING ERRCODE = '22023';
  END IF;
  v_att := public.hospital_uuid_or_null(v_d ->> 'attending_staff_id');
  IF (v_d ->> 'attending_staff_id') IS NOT NULL AND (v_att IS NULL OR NOT public.hospital_staff_has_module(a.business_id, v_att, 'doctor')) THEN
    RAISE EXCEPTION 'Choose a doctor of this hospital as the attending clinician.' USING ERRCODE = '22023';
  END IF;
  v_att := coalesce(v_att, e.attending_staff_id,
                    CASE WHEN public.hospital_staff_has_module(a.business_id, public.hospital_my_staff_id(a.business_id), 'doctor')
                         THEN public.hospital_my_staff_id(a.business_id) END);
  v_wname := public.hospital_unit_name(v_ward);
  INSERT INTO public.encounters (business_id, client_id, reg_no, full_name, department, unit_id, attending_staff_id, encounter_type, source,
                                 previous_encounter_id, pay_status, status)
  VALUES (a.business_id, a.client_id, 'IP-' || to_char(now(), 'YYMMDD') || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 6)), '',
          v_wname, v_ward, v_att, 'inpatient', 'admission', e.id, e.pay_status, 'admitted')
  RETURNING id INTO v_enc;
  UPDATE public.encounters SET status = 'admitted_to_ward' WHERE id = e.id;
  UPDATE public.hospital_admissions
     SET status = 'admitted', encounter_id = v_enc, ward_unit_id = v_ward, attending_staff_id = v_att, admitted_at = now(),
         decided_by_id = auth.uid(), decided_by_name = v_me ->> 'name', decided_role = v_me ->> 'role', decided_at = now(), decision_note = v_note
   WHERE id = a.id
  RETURNING * INTO a;
  PERFORM public.hospital_ext_thread(e.id, 'Inpatient', 'Admitted to ' || v_wname || '.');
  PERFORM public.hospital_ext_thread(v_enc, 'Inpatient', 'Admitted to ' || v_wname || ' from visit ' || e.reg_no || '.');
  PERFORM public.hospital_audit(a.business_id, 'admit', 'admission', a.id::text, a.client_id, jsonb_build_object('ward', v_ward, 'encounter_id', v_enc));
  IF public.hospital_uuid_or_null(v_d ->> 'bed_unit_id') IS NOT NULL THEN
    PERFORM public.hospital_bed_allocate(a, (v_d ->> 'bed_unit_id')::uuid);
  END IF;
  RETURN public.hospital_admission_json(a.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_decide_admission(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_decide_admission(uuid, text, jsonb) TO authenticated, service_role;

-- Withdraw a request that has not been decided (a doctor, or the Owner).
CREATE OR REPLACE FUNCTION public.hospital_cancel_admission(p_admission_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a    public.hospital_admissions%ROWTYPE;
  v_me jsonb;
BEGIN
  SELECT * INTO a FROM public.hospital_admissions WHERE id = p_admission_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_ext_can(a.business_id, 'inpatient', 'doctor') OR NOT public.hospital_visit_in_scope(a.source_encounter_id) THEN
    RAISE EXCEPTION 'Only a doctor of this hospital can withdraw this admission request.' USING ERRCODE = '42501';
  END IF;
  IF a.status <> 'requested' THEN
    RAISE EXCEPTION 'Only a request that has not been decided can be withdrawn; this one is %.', a.status USING ERRCODE = '22023';
  END IF;
  v_me := public.hospital_me(a.business_id);
  UPDATE public.hospital_admissions
     SET status = 'cancelled', decided_by_id = auth.uid(), decided_by_name = v_me ->> 'name', decided_role = v_me ->> 'role', decided_at = now(),
         decision_note = public.hospital_text(p_reason, 'The reason', 1000, true)
   WHERE id = a.id;
  UPDATE public.encounters SET status = 'at_doctor' WHERE id = a.source_encounter_id AND status = 'admitted' AND closed_at IS NULL;
  PERFORM public.hospital_ext_thread(a.source_encounter_id, 'Inpatient', 'Admission request withdrawn.');
  PERFORM public.hospital_audit(a.business_id, 'cancel', 'admission', a.id::text, a.client_id, '{}'::jsonb);
  RETURN public.hospital_admission_json(a.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_cancel_admission(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_cancel_admission(uuid, text) TO authenticated, service_role;

-- The admission, locked, for a bed or transfer action by reception, nursing or a doctor in scope. Internal.
CREATE OR REPLACE FUNCTION public.hospital_admission_for_beds(p_admission_id uuid)
RETURNS public.hospital_admissions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a public.hospital_admissions%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.hospital_admissions WHERE id = p_admission_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_ext_can(a.business_id, 'inpatient', 'reception', 'triage', 'doctor')
     OR a.encounter_id IS NULL OR NOT public.hospital_visit_in_scope(a.encounter_id) THEN
    RAISE EXCEPTION 'Only reception, nursing or a doctor of this hospital can manage this patient''s bed.' USING ERRCODE = '42501';
  END IF;
  IF a.status <> 'admitted' THEN
    RAISE EXCEPTION 'The patient is not admitted (%).', a.status USING ERRCODE = '22023';
  END IF;
  RETURN a;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_admission_for_beds(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_allocate_bed(p_admission_id uuid, p_bed_unit_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a public.hospital_admissions%ROWTYPE := public.hospital_admission_for_beds(p_admission_id);
BEGIN
  PERFORM public.hospital_bed_allocate(a, p_bed_unit_id);
  PERFORM public.hospital_ext_thread(a.encounter_id, 'Inpatient', 'Bed ' || public.hospital_unit_name(p_bed_unit_id) || ' allocated.');
  RETURN public.hospital_admission_json(a.id, public.hospital_can(a.business_id, 'triage', 'doctor'));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_allocate_bed(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_allocate_bed(uuid, uuid) TO authenticated, service_role;

-- Take a patient out of a bed allocated in error (a move is a transfer; leaving is discharge).
CREATE OR REPLACE FUNCTION public.hospital_release_bed(p_admission_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a     public.hospital_admissions%ROWTYPE := public.hospital_admission_for_beds(p_admission_id);
  v_bed uuid;
BEGIN
  v_bed := public.hospital_bed_release(a, 'correction', public.hospital_text(p_reason, 'The reason', 500, true));
  IF v_bed IS NULL THEN
    RAISE EXCEPTION 'The patient has no bed to release.' USING ERRCODE = '22023';
  END IF;
  PERFORM public.hospital_audit(a.business_id, 'release', 'bed', v_bed::text, a.client_id, jsonb_build_object('admission_id', a.id, 'reason', 'correction'));
  RETURN public.hospital_admission_json(a.id, public.hospital_can(a.business_id, 'triage', 'doctor'));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_release_bed(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_release_bed(uuid, text) TO authenticated, service_role;

-- Move a patient to another ward or bed, documented, in one transaction.
CREATE OR REPLACE FUNCTION public.hospital_transfer_patient(p_admission_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a        public.hospital_admissions%ROWTYPE := public.hospital_admission_for_beds(p_admission_id);
  v_d      jsonb := coalesce(p_details, '{}'::jsonb);
  v_ward   uuid := coalesce(public.hospital_uuid_or_null(v_d ->> 'to_ward_unit_id'), a.ward_unit_id);
  v_bed    uuid := public.hospital_uuid_or_null(v_d ->> 'to_bed_unit_id');
  v_from   uuid;
  v_moved  boolean;
  v_reason text;
  v_cond   text;
  v_me     jsonb := public.hospital_me(a.business_id);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.hospital_units u WHERE u.id = v_ward AND u.business_id = a.business_id AND u.kind = 'ward' AND u.active) THEN
    RAISE EXCEPTION 'Choose an active ward of this hospital.' USING ERRCODE = '22023';
  END IF;
  IF (v_d ->> 'to_bed_unit_id') IS NOT NULL AND v_bed IS NULL THEN
    RAISE EXCEPTION 'Choose an active bed of this hospital.' USING ERRCODE = '22023';
  END IF;
  SELECT b.bed_unit_id INTO v_from FROM public.hospital_bed_allocations b WHERE b.admission_id = a.id AND b.released_at IS NULL;
  v_moved := v_ward IS DISTINCT FROM a.ward_unit_id;
  IF NOT v_moved AND (v_bed IS NULL OR v_bed = v_from) THEN
    RAISE EXCEPTION 'Choose another ward or another bed.' USING ERRCODE = '22023';
  END IF;
  v_reason := public.hospital_text(v_d ->> 'reason', 'The reason for the transfer', 500, true);
  v_cond := public.hospital_text(v_d ->> 'condition_summary', 'The patient''s condition at transfer', 2000, v_moved);
  PERFORM public.hospital_bed_release(a, 'transfer', NULL);
  INSERT INTO public.hospital_transfers (business_id, admission_id, patient_id, from_ward_id, from_bed_id, to_ward_id, to_bed_id, reason,
                                         condition_summary, outstanding_actions, transferred_by_id, transferred_by_name, transferred_role)
  VALUES (a.business_id, a.id, a.encounter_id, a.ward_unit_id, v_from, v_ward, v_bed, v_reason, v_cond,
          public.hospital_text(v_d ->> 'outstanding_actions', 'Outstanding actions', 2000), auth.uid(), coalesce(v_me ->> 'name', 'Staff'), v_me ->> 'role');
  IF v_moved THEN
    UPDATE public.encounters SET unit_id = v_ward, department = public.hospital_unit_name(v_ward) WHERE id = a.encounter_id;
    UPDATE public.hospital_admissions SET ward_unit_id = v_ward WHERE id = a.id RETURNING * INTO a;
    PERFORM public.hospital_ext_thread(a.encounter_id, 'Inpatient', 'Transferred to ' || public.hospital_unit_name(v_ward) || '.');
  END IF;
  IF v_bed IS NOT NULL THEN
    PERFORM public.hospital_bed_allocate(a, v_bed);
    IF NOT v_moved THEN
      PERFORM public.hospital_ext_thread(a.encounter_id, 'Inpatient', 'Moved to bed ' || public.hospital_unit_name(v_bed) || '.');
    END IF;
  END IF;
  PERFORM public.hospital_audit(a.business_id, 'transfer', 'admission', a.id::text, a.client_id,
                                jsonb_build_object('to_ward', v_ward, 'to_bed', v_bed, 'ward_changed', v_moved));
  RETURN public.hospital_admission_json(a.id, public.hospital_can(a.business_id, 'triage', 'doctor'));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_transfer_patient(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_transfer_patient(uuid, jsonb) TO authenticated, service_role;

-- A bed's state (available, cleaning, out of service). An occupied bed stays available.
CREATE OR REPLACE FUNCTION public.hospital_set_bed_state(p_bed_unit_id uuid, p_state text, p_note text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_biz uuid;
BEGIN
  SELECT u.business_id INTO v_biz FROM public.hospital_units u WHERE u.id = p_bed_unit_id AND u.kind = 'bed' FOR UPDATE;
  IF v_biz IS NULL OR NOT (public.hospital_ext_can(v_biz, 'inpatient', 'reception', 'triage', 'doctor')
                           OR (public.hospital_can_configure(v_biz) AND public.hospital_service_enabled(v_biz, 'inpatient')))
     OR NOT public.hospital_unit_in_scope(v_biz, p_bed_unit_id) THEN
    RAISE EXCEPTION 'Only reception, nursing, a doctor or a configurer of this hospital can change this bed.' USING ERRCODE = '42501';
  END IF;
  IF p_state NOT IN ('available', 'cleaning', 'out_of_service') THEN
    RAISE EXCEPTION 'A bed is available, being cleaned, or out of service.' USING ERRCODE = '22023';
  END IF;
  IF p_state <> 'available' AND EXISTS (SELECT 1 FROM public.hospital_bed_allocations b WHERE b.bed_unit_id = p_bed_unit_id AND b.released_at IS NULL) THEN
    RAISE EXCEPTION 'The bed is occupied; move the patient first.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.hospital_bed_states (bed_unit_id, business_id, state, note, updated_at, updated_by, updated_by_name)
  VALUES (p_bed_unit_id, v_biz, p_state, public.hospital_text(p_note, 'The note', 300, p_state = 'out_of_service'), now(), auth.uid(),
          public.hospital_me(v_biz) ->> 'name')
  ON CONFLICT (bed_unit_id) DO UPDATE SET state = EXCLUDED.state, note = EXCLUDED.note, updated_at = now(), updated_by = auth.uid(),
                                          updated_by_name = EXCLUDED.updated_by_name;
  PERFORM public.hospital_audit(v_biz, 'bed_state', 'bed', p_bed_unit_id::text, NULL, jsonb_build_object('state', p_state));
  RETURN jsonb_build_object('bed_unit_id', p_bed_unit_id, 'state', p_state);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_set_bed_state(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_set_bed_state(uuid, text, text) TO authenticated, service_role;

-- The bed board: each active ward with its beds, their state and occupancy. A bed's patient is named only when the
-- caller has the patient's visit in scope.
CREATE OR REPLACE FUNCTION public.hospital_bed_board(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT (public.hospital_ext_can(p_business_id, 'inpatient', 'reception', 'triage', 'doctor')
          OR (public.hospital_can_configure(p_business_id) AND public.hospital_service_enabled(p_business_id, 'inpatient'))) THEN
    RAISE EXCEPTION 'Only reception, nursing, a doctor or a configurer of this hospital, with inpatient services on, can see the beds.' USING ERRCODE = '42501';
  END IF;
  RETURN (
    WITH beds AS (
      SELECT b.id, b.name, b.code, public.hospital_unit_ward(b.id) AS ward_id,
             (SELECT r.name FROM public.hospital_units r WHERE r.id = b.parent_id AND r.kind = 'room') AS room,
             coalesce(s.state, 'available') AS state, s.note,
             al.admission_id, al.allocated_at, al.patient_id
        FROM public.hospital_units b
        LEFT JOIN public.hospital_bed_states s ON s.bed_unit_id = b.id
        LEFT JOIN public.hospital_bed_allocations al ON al.bed_unit_id = b.id AND al.released_at IS NULL
       WHERE b.business_id = p_business_id AND b.kind = 'bed' AND b.active
    ), shown AS (
      SELECT bd.*, CASE WHEN bd.patient_id IS NOT NULL AND public.hospital_visit_in_scope(bd.patient_id)
                        THEN (SELECT jsonb_build_object('admission_id', bd.admission_id, 'name', c.full_name, 'reg_no', e.reg_no, 'since', bd.allocated_at)
                                FROM public.encounters e JOIN public.clients c ON c.id = e.client_id WHERE e.id = bd.patient_id) END AS patient
        FROM beds bd
    )
    SELECT jsonb_build_object(
      'wards', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', w.id, 'name', w.name, 'code', w.code, 'in_scope', public.hospital_unit_in_scope(p_business_id, w.id),
                 'counts', jsonb_build_object(
                    'total', (SELECT count(*) FROM shown x WHERE x.ward_id = w.id),
                    'occupied', (SELECT count(*) FROM shown x WHERE x.ward_id = w.id AND x.admission_id IS NOT NULL),
                    'available', (SELECT count(*) FROM shown x WHERE x.ward_id = w.id AND x.admission_id IS NULL AND x.state = 'available'),
                    'cleaning', (SELECT count(*) FROM shown x WHERE x.ward_id = w.id AND x.state = 'cleaning'),
                    'out_of_service', (SELECT count(*) FROM shown x WHERE x.ward_id = w.id AND x.state = 'out_of_service')),
                 'beds', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'code', x.code, 'room', x.room, 'state', x.state,
                                                                       'note', x.note, 'occupied', x.admission_id IS NOT NULL, 'patient', x.patient)
                                                    ORDER BY x.room NULLS FIRST, x.name)
                                     FROM shown x WHERE x.ward_id = w.id), '[]'::jsonb))
               ORDER BY w.name)
          FROM public.hospital_units w WHERE w.business_id = p_business_id AND w.kind = 'ward' AND w.active), '[]'::jsonb),
      'beds_without_ward', (SELECT count(*) FROM beds WHERE ward_id IS NULL)));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_bed_board(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_bed_board(uuid) TO authenticated, service_role;

-- The inpatient list: requests waiting for a decision, and admitted patients (optionally one ward), in scope.
CREATE OR REPLACE FUNCTION public.hospital_inpatients(p_business_id uuid, p_ward_unit_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_clin boolean := public.hospital_can(p_business_id, 'triage', 'doctor');
BEGIN
  IF NOT public.hospital_ext_can(p_business_id, 'inpatient', 'reception', 'triage', 'doctor') THEN
    RAISE EXCEPTION 'Only reception, nursing or a doctor of this hospital, with inpatient services on, can see its inpatients.' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'requests', coalesce((SELECT jsonb_agg(public.hospital_admission_json(a.id, v_clin)
                                           ORDER BY CASE a.urgency WHEN 'emergency' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END, a.requested_at)
                            FROM public.hospital_admissions a
                           WHERE a.business_id = p_business_id AND a.status = 'requested'
                             AND (p_ward_unit_id IS NULL OR a.requested_ward_id = p_ward_unit_id OR a.requested_ward_id IS NULL)
                             AND public.hospital_visit_in_scope(a.source_encounter_id)), '[]'::jsonb),
    'admitted', coalesce((SELECT jsonb_agg(public.hospital_admission_json(a.id, v_clin) ORDER BY public.hospital_unit_name(a.ward_unit_id), a.admitted_at)
                            FROM public.hospital_admissions a
                           WHERE a.business_id = p_business_id AND a.status = 'admitted'
                             AND (p_ward_unit_id IS NULL OR a.ward_unit_id = p_ward_unit_id)
                             AND public.hospital_visit_in_scope(a.encounter_id)), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_inpatients(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_inpatients(uuid, uuid) TO authenticated, service_role;

-- One admission with its beds and transfers (transfer documentation for nursing and doctors only). Audited as a view.
CREATE OR REPLACE FUNCTION public.hospital_admission(p_admission_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a   public.hospital_admissions%ROWTYPE;
  acc record;
BEGIN
  acc := public.hospital_admission_access(p_admission_id);
  IF NOT coalesce(acc.can_see, false) THEN
    RAISE EXCEPTION 'You cannot see this admission.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO a FROM public.hospital_admissions WHERE id = p_admission_id;
  PERFORM public.hospital_audit(a.business_id, 'view', 'admission', a.id::text, a.client_id, '{}'::jsonb);
  RETURN public.hospital_admission_json(a.id, acc.clinical) || jsonb_build_object(
    'clinical', acc.clinical,
    'beds', coalesce((SELECT jsonb_agg(jsonb_build_object('bed', public.hospital_unit_name(b.bed_unit_id), 'ward', public.hospital_unit_name(b.ward_unit_id),
                                                          'allocated_at', b.allocated_at, 'allocated_by_name', b.allocated_by_name,
                                                          'released_at', b.released_at, 'release_reason', b.release_reason, 'released_by_name', b.released_by_name)
                                       ORDER BY b.allocated_at)
                        FROM public.hospital_bed_allocations b WHERE b.admission_id = a.id), '[]'::jsonb),
    'transfers', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'at', t.created_at, 'by', t.transferred_by_name, 'role', t.transferred_role,
                                                               'from_ward', public.hospital_unit_name(t.from_ward_id), 'from_bed', public.hospital_unit_name(t.from_bed_id),
                                                               'to_ward', public.hospital_unit_name(t.to_ward_id), 'to_bed', public.hospital_unit_name(t.to_bed_id))
                                            || CASE WHEN acc.clinical THEN jsonb_build_object('reason', t.reason, 'condition_summary', t.condition_summary,
                                                                                              'outstanding_actions', t.outstanding_actions) ELSE '{}'::jsonb END
                                            ORDER BY t.created_at)
                             FROM public.hospital_transfers t WHERE t.admission_id = a.id), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_admission(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_admission(uuid) TO authenticated, service_role;

-- ── 5. Medication administration (apart from prescribing and dispensing) ─────

CREATE TABLE IF NOT EXISTS public.medication_administration_voids (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  administration_id uuid NOT NULL UNIQUE REFERENCES public.medication_administrations(id),
  patient_id        uuid NOT NULL REFERENCES public.encounters(id),
  business_id       uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  reason            text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 500),
  voided_by_id      uuid,
  voided_by_name    text NOT NULL,
  voided_role       text,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS medication_administrations_scheduled_idx ON public.medication_administrations (item_id, scheduled_for);

-- The encounters of an admission's stay: the visit it was requested from and the inpatient visit. Internal.
CREATE OR REPLACE FUNCTION public.hospital_stay_encounters(p_admission_id uuid)
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT array_remove(ARRAY[a.source_encounter_id, a.encounter_id], NULL) FROM public.hospital_admissions a WHERE a.id = p_admission_id
$$;
REVOKE ALL ON FUNCTION public.hospital_stay_encounters(uuid) FROM PUBLIC, anon, authenticated;

-- The admission (current, admitted) a prescription's visit belongs to. Internal.
CREATE OR REPLACE FUNCTION public.hospital_admission_of_encounter(p_encounter_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT a.id FROM public.hospital_admissions a
   WHERE a.status IN ('admitted', 'discharged') AND (a.encounter_id = p_encounter_id OR a.source_encounter_id = p_encounter_id)
   ORDER BY (a.status = 'admitted') DESC, a.admitted_at DESC
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.hospital_admission_of_encounter(uuid) FROM PUBLIC, anon, authenticated;

-- Chart a dose of a ward prescription for an admitted patient. A nurse or doctor; never the pharmacy. The
-- prescription and stock are not touched.
CREATE OR REPLACE FUNCTION public.hospital_record_administration(p_item_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  it       public.prescription_items%ROWTYPE;
  rx       public.prescriptions%ROWTYPE;
  a        public.hospital_admissions%ROWTYPE;
  v_d      jsonb := coalesce(p_details, '{}'::jsonb);
  v_out    text := btrim(coalesce(v_d ->> 'outcome', ''));
  v_at     timestamptz;
  v_sched  timestamptz;
  v_me     jsonb;
  v_id     uuid;
BEGIN
  SELECT * INTO it FROM public.prescription_items WHERE id = p_item_id;
  IF FOUND THEN
    SELECT * INTO rx FROM public.prescriptions WHERE id = it.prescription_id FOR UPDATE;
  END IF;
  IF NOT FOUND OR NOT public.hospital_ext_can(rx.business_id, 'inpatient', 'triage', 'doctor') OR NOT public.hospital_visit_in_scope(rx.patient_id) THEN
    RAISE EXCEPTION 'Only nursing or a doctor of this hospital can chart this medicine.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO a FROM public.hospital_admissions WHERE id = public.hospital_admission_of_encounter(rx.patient_id);
  IF NOT FOUND OR a.status <> 'admitted' OR NOT public.hospital_visit_in_scope(a.encounter_id) THEN
    RAISE EXCEPTION 'Medicines are charted for an admitted patient.' USING ERRCODE = '22023';
  END IF;
  IF rx.setting <> 'ward' THEN
    RAISE EXCEPTION 'This is a take-home prescription; only ward prescriptions are charted.' USING ERRCODE = '22023';
  END IF;
  IF rx.status NOT IN ('verified', 'partially_dispensed', 'dispensed') THEN
    RAISE EXCEPTION 'This prescription is %; a dose is charted once the pharmacy has verified it.', replace(rx.status, '_', ' ') USING ERRCODE = '22023';
  END IF;
  IF v_out NOT IN ('given', 'held', 'refused', 'omitted', 'not_available') THEN
    RAISE EXCEPTION 'A dose is given, held, refused, omitted or not available.' USING ERRCODE = '22023';
  END IF;
  IF v_out = 'given' AND rx.status NOT IN ('partially_dispensed', 'dispensed') THEN
    RAISE EXCEPTION 'The pharmacy has not supplied this medicine yet; it cannot be charted as given.' USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_at := coalesce(nullif(v_d ->> 'administered_at', '')::timestamptz, now());
    v_sched := nullif(v_d ->> 'scheduled_for', '')::timestamptz;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'The times are not valid dates and times.' USING ERRCODE = '22023';
  END;
  IF v_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'A dose cannot be charted in the future.' USING ERRCODE = '22023';
  END IF;
  IF v_at < rx.created_at - interval '5 minutes' THEN
    RAISE EXCEPTION 'A dose cannot be charted before it was prescribed.' USING ERRCODE = '22023';
  END IF;
  IF v_out = 'given' AND v_sched IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.medication_administrations m
        WHERE m.item_id = it.id AND m.scheduled_for = v_sched AND m.outcome = 'given'
          AND NOT EXISTS (SELECT 1 FROM public.medication_administration_voids v WHERE v.administration_id = m.id)) THEN
    RAISE EXCEPTION 'This scheduled dose has already been charted as given.' USING ERRCODE = '23505';
  END IF;
  v_me := public.hospital_me(rx.business_id);
  INSERT INTO public.medication_administrations (item_id, prescription_id, patient_id, business_id, scheduled_for, administered_at, outcome,
                                                 dose_given, route, reason, recorded_by_id, recorded_by_name, recorded_role)
  VALUES (it.id, rx.id, rx.patient_id, rx.business_id, v_sched, CASE WHEN v_out = 'given' THEN v_at ELSE coalesce(nullif(v_d ->> 'administered_at', '')::timestamptz, now()) END,
          v_out, public.hospital_text(v_d ->> 'dose_given', 'The dose given', 100), public.hospital_text(v_d ->> 'route', 'The route', 60),
          public.hospital_text(v_d ->> 'reason', 'The reason', 500, v_out <> 'given'), auth.uid(), coalesce(v_me ->> 'name', 'Staff'), v_me ->> 'role')
  RETURNING id INTO v_id;
  PERFORM public.hospital_audit(rx.business_id, 'administer', 'medication_administration', v_id::text, a.client_id,
                                jsonb_build_object('outcome', v_out, 'item_id', it.id));
  RETURN jsonb_build_object('id', v_id, 'item_id', it.id, 'outcome', v_out, 'administered_at', v_at, 'scheduled_for', v_sched);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_record_administration(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_record_administration(uuid, jsonb) TO authenticated, service_role;

-- Mark a charted dose as entered in error (the entry stays; a reason is required).
CREATE OR REPLACE FUNCTION public.hospital_void_administration(p_administration_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  m    public.medication_administrations%ROWTYPE;
  v_me jsonb;
BEGIN
  SELECT * INTO m FROM public.medication_administrations WHERE id = p_administration_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_ext_can(m.business_id, 'inpatient', 'triage', 'doctor') OR NOT public.hospital_visit_in_scope(m.patient_id) THEN
    RAISE EXCEPTION 'Only nursing or a doctor of this hospital can correct this chart.' USING ERRCODE = '42501';
  END IF;
  IF m.recorded_by_id IS DISTINCT FROM auth.uid() AND NOT public.hospital_can(m.business_id, 'doctor')
     AND NOT coalesce(public.is_business_owner(m.business_id), false) THEN
    RAISE EXCEPTION 'Only the person who charted this dose, a doctor or the Owner can mark it entered in error.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.medication_administration_voids v WHERE v.administration_id = m.id) THEN
    RAISE EXCEPTION 'This entry is already marked entered in error.' USING ERRCODE = '23505';
  END IF;
  v_me := public.hospital_me(m.business_id);
  INSERT INTO public.medication_administration_voids (administration_id, patient_id, business_id, reason, voided_by_id, voided_by_name, voided_role)
  VALUES (m.id, m.patient_id, m.business_id, public.hospital_text(p_reason, 'The reason', 500, true), auth.uid(), coalesce(v_me ->> 'name', 'Staff'), v_me ->> 'role');
  PERFORM public.hospital_audit(m.business_id, 'void', 'medication_administration', m.id::text, NULL, '{}'::jsonb);
  RETURN jsonb_build_object('id', m.id, 'voided', true);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_void_administration(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_void_administration(uuid, text) TO authenticated, service_role;

-- The medication chart of a stay: each ward prescription item (what was prescribed, how much the pharmacy supplied)
-- with its charted doses. Nursing, doctors and the pharmacy read it.
CREATE OR REPLACE FUNCTION public.hospital_medication_chart(p_admission_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a     public.hospital_admissions%ROWTYPE;
  v_enc uuid[];
BEGIN
  SELECT * INTO a FROM public.hospital_admissions WHERE id = p_admission_id;
  IF NOT FOUND OR a.encounter_id IS NULL OR NOT public.hospital_ext_can(a.business_id, 'inpatient', 'triage', 'doctor', 'rx_inbox')
     OR NOT public.hospital_visit_in_scope(a.encounter_id) THEN
    RAISE EXCEPTION 'Only nursing, a doctor or the pharmacy of this hospital can see this medication chart.' USING ERRCODE = '42501';
  END IF;
  v_enc := public.hospital_stay_encounters(a.id);
  PERFORM public.hospital_audit(a.business_id, 'view', 'medication_chart', a.id::text, a.client_id, '{}'::jsonb);
  RETURN jsonb_build_object(
    'admission_id', a.id, 'status', a.status,
    'can_chart', a.status = 'admitted' AND public.hospital_can(a.business_id, 'triage', 'doctor'),
    'items', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'item_id', it.id, 'prescription_id', rx.id, 'prescription_status', rx.status, 'prescribed_at', rx.created_at,
               'prescriber', rx.doctor_name, 'medicine_name', it.medicine_name, 'generic_name', it.generic_name, 'strength', it.strength,
               'dosage_form', it.dosage_form, 'dose', it.dose, 'route', it.route, 'frequency', it.frequency, 'duration', it.duration,
               'instructions', it.instructions, 'quantity', it.quantity,
               'supplied', coalesce((SELECT sum(d.quantity) FROM public.dispensing_events d WHERE d.item_id = it.id AND d.kind = 'dispensed'), 0),
               'administrations', coalesce((
                  SELECT jsonb_agg(jsonb_build_object('id', m.id, 'outcome', m.outcome, 'administered_at', m.administered_at,
                                                      'scheduled_for', m.scheduled_for, 'dose_given', m.dose_given, 'route', m.route,
                                                      'reason', m.reason, 'by', m.recorded_by_name, 'role', m.recorded_role,
                                                      'voided', v.id IS NOT NULL, 'void_reason', v.reason, 'voided_by', v.voided_by_name)
                                   ORDER BY m.administered_at DESC, m.created_at DESC)
                    FROM public.medication_administrations m
                    LEFT JOIN public.medication_administration_voids v ON v.administration_id = m.id
                   WHERE m.item_id = it.id), '[]'::jsonb))
             ORDER BY rx.created_at, it.line_no)
        FROM public.prescriptions rx JOIN public.prescription_items it ON it.prescription_id = rx.id
       WHERE rx.patient_id = ANY (v_enc) AND rx.setting = 'ward'), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_medication_chart(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_medication_chart(uuid) TO authenticated, service_role;

-- ── 6. Discharge summary, medication reconciliation, discharge ──────────────

CREATE TABLE IF NOT EXISTS public.hospital_discharge_summaries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  admission_id     uuid NOT NULL UNIQUE REFERENCES public.hospital_admissions(id),
  patient_id       uuid NOT NULL REFERENCES public.encounters(id),
  client_id        uuid NOT NULL REFERENCES public.clients(id),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'signed')),
  hospital_course  text CHECK (hospital_course IS NULL OR length(hospital_course) <= 8000),
  instructions     text CHECK (instructions IS NULL OR length(instructions) <= 4000),
  follow_up_plan   text CHECK (follow_up_plan IS NULL OR length(follow_up_plan) <= 2000),
  author_id        uuid,
  author_name      text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by_name  text,
  signed_by_id     uuid,
  signed_by_name   text,
  signed_role      text,
  signed_at        timestamptz,
  CONSTRAINT hospital_discharge_summaries_signed CHECK (status <> 'signed' OR (signed_at IS NOT NULL AND signed_by_name IS NOT NULL AND instructions IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS public.hospital_discharge_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  summary_id  uuid NOT NULL REFERENCES public.hospital_discharge_summaries(id),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  patient_id  uuid NOT NULL REFERENCES public.encounters(id),
  kind        text NOT NULL CHECK (kind IN ('diagnosis', 'procedure', 'referral', 'follow_up')),
  role        text CHECK (role IS NULL OR role IN ('principal', 'secondary')),
  line_no     integer NOT NULL CHECK (line_no BETWEEN 1 AND 1000),
  description text NOT NULL CHECK (btrim(description) <> '' AND length(description) <= 500),
  detail      text CHECK (detail IS NULL OR length(detail) <= 1000),
  source_id   uuid,
  CONSTRAINT hospital_discharge_items_role CHECK ((kind = 'diagnosis') = (role IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS hospital_discharge_items_summary_idx ON public.hospital_discharge_items (summary_id, kind, line_no);

CREATE TABLE IF NOT EXISTS public.hospital_discharge_medications (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  summary_id           uuid NOT NULL REFERENCES public.hospital_discharge_summaries(id),
  business_id          uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  patient_id           uuid NOT NULL REFERENCES public.encounters(id),
  line_no              integer NOT NULL CHECK (line_no BETWEEN 1 AND 1000),
  prescription_item_id uuid REFERENCES public.prescription_items(id),
  source               text NOT NULL CHECK (source IN ('ward', 'take_home', 'pre_admission', 'new')),
  medicine_name        text NOT NULL CHECK (btrim(medicine_name) <> '' AND length(medicine_name) <= 200),
  dose                 text CHECK (dose IS NULL OR length(dose) <= 100),
  route                text CHECK (route IS NULL OR length(route) <= 60),
  frequency            text CHECK (frequency IS NULL OR length(frequency) <= 100),
  duration             text CHECK (duration IS NULL OR length(duration) <= 100),
  decision             text CHECK (decision IS NULL OR decision IN ('continue', 'change', 'stop', 'new')),
  reason               text CHECK (reason IS NULL OR length(reason) <= 500),
  instructions         text CHECK (instructions IS NULL OR length(instructions) <= 1000),
  CONSTRAINT hospital_discharge_medications_item CHECK ((source IN ('ward', 'take_home')) = (prescription_item_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS hospital_discharge_medications_summary_idx ON public.hospital_discharge_medications (summary_id, line_no);
CREATE UNIQUE INDEX IF NOT EXISTS hospital_discharge_medications_item_once ON public.hospital_discharge_medications (summary_id, prescription_item_id)
  WHERE prescription_item_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.hospital_discharge_addenda (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  summary_id  uuid NOT NULL REFERENCES public.hospital_discharge_summaries(id),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  patient_id  uuid NOT NULL REFERENCES public.encounters(id),
  kind        text NOT NULL CHECK (kind IN ('addendum', 'correction')),
  body        text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 4000),
  reason      text CHECK (reason IS NULL OR length(reason) <= 500),
  author_id   uuid,
  author_name text NOT NULL,
  author_role text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hospital_discharge_addenda_reason CHECK (kind = 'addendum' OR nullif(btrim(coalesce(reason, '')), '') IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS hospital_discharge_addenda_summary_idx ON public.hospital_discharge_addenda (summary_id, created_at);

-- A signed summary and its lines never change, for anyone (the database owner included); a summary is never deleted.
CREATE OR REPLACE FUNCTION public.hospital_discharge_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_sid uuid;
BEGIN
  IF TG_TABLE_NAME = 'hospital_discharge_summaries' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'A discharge summary cannot be deleted.' USING ERRCODE = '42501';
    END IF;
    IF OLD.status = 'signed' THEN
      RAISE EXCEPTION 'A signed discharge summary cannot be changed; add an addendum.' USING ERRCODE = '42501';
    END IF;
    IF NEW.admission_id IS DISTINCT FROM OLD.admission_id OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
       OR NEW.client_id IS DISTINCT FROM OLD.client_id OR NEW.business_id IS DISTINCT FROM OLD.business_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.author_id IS DISTINCT FROM OLD.author_id THEN
      RAISE EXCEPTION 'A discharge summary cannot be moved to another patient or stay.' USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  v_sid := CASE WHEN TG_OP = 'DELETE' THEN OLD.summary_id ELSE NEW.summary_id END;
  IF TG_OP = 'UPDATE' AND NEW.summary_id IS DISTINCT FROM OLD.summary_id THEN
    RAISE EXCEPTION 'A discharge summary line cannot be moved to another summary.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.hospital_discharge_summaries s WHERE s.id = v_sid AND s.status = 'signed') THEN
    RAISE EXCEPTION 'A signed discharge summary cannot be changed; add an addendum.' USING ERRCODE = '42501';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_discharge_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_discharge_guard ON public.hospital_discharge_summaries;
CREATE TRIGGER hospital_discharge_guard BEFORE UPDATE OR DELETE ON public.hospital_discharge_summaries
  FOR EACH ROW EXECUTE FUNCTION public.hospital_discharge_guard();
DROP TRIGGER IF EXISTS hospital_discharge_guard ON public.hospital_discharge_items;
CREATE TRIGGER hospital_discharge_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hospital_discharge_items
  FOR EACH ROW EXECUTE FUNCTION public.hospital_discharge_guard();
DROP TRIGGER IF EXISTS hospital_discharge_guard ON public.hospital_discharge_medications;
CREATE TRIGGER hospital_discharge_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hospital_discharge_medications
  FOR EACH ROW EXECUTE FUNCTION public.hospital_discharge_guard();

-- The admission, locked, for a doctor's discharge-summary action in scope. Internal.
CREATE OR REPLACE FUNCTION public.hospital_admission_for_doctor(p_admission_id uuid)
RETURNS public.hospital_admissions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a public.hospital_admissions%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.hospital_admissions WHERE id = p_admission_id FOR UPDATE;
  IF NOT FOUND OR a.encounter_id IS NULL OR NOT public.hospital_ext_can(a.business_id, 'inpatient', 'doctor')
     OR NOT public.hospital_visit_in_scope(a.encounter_id) THEN
    RAISE EXCEPTION 'Only a doctor of this hospital can write this patient''s discharge summary.' USING ERRCODE = '42501';
  END IF;
  RETURN a;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_admission_for_doctor(uuid) FROM PUBLIC, anon, authenticated;

-- The prescription items of a stay that must be reconciled (not rejected or cancelled). Internal.
CREATE OR REPLACE FUNCTION public.hospital_stay_items(p_admission_id uuid)
RETURNS TABLE (item_id uuid, setting text, medicine_name text, dose text, route text, frequency text, duration text, prescribed_at timestamptz, line_no int)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT it.id, rx.setting, it.medicine_name, it.dose, it.route, it.frequency, it.duration, rx.created_at, it.line_no
    FROM public.prescriptions rx JOIN public.prescription_items it ON it.prescription_id = rx.id
   WHERE rx.patient_id = ANY (public.hospital_stay_encounters(p_admission_id))
     AND rx.status NOT IN ('rejected', 'cancelled')
$$;
REVOKE ALL ON FUNCTION public.hospital_stay_items(uuid) FROM PUBLIC, anon, authenticated;

-- Start the discharge summary of a stay (once), pre-filled from the stay: diagnoses, completed procedures, referrals,
-- follow-ups, and every prescription item still to be reconciled.
CREATE OR REPLACE FUNCTION public.hospital_start_discharge_summary(p_admission_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a     public.hospital_admissions%ROWTYPE := public.hospital_admission_for_doctor(p_admission_id);
  v_enc uuid[] := public.hospital_stay_encounters(p_admission_id);
  v_sid uuid;
  v_me  jsonb := public.hospital_me(a.business_id);
BEGIN
  SELECT s.id INTO v_sid FROM public.hospital_discharge_summaries s WHERE s.admission_id = a.id;
  IF v_sid IS NOT NULL THEN
    RETURN public.hospital_discharge_summary(a.id);
  END IF;
  IF a.status <> 'admitted' THEN
    RAISE EXCEPTION 'The patient is not admitted (%).', a.status USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.hospital_discharge_summaries (business_id, admission_id, patient_id, client_id, author_id, author_name, updated_by_name)
  VALUES (a.business_id, a.id, a.encounter_id, a.client_id, auth.uid(), coalesce(v_me ->> 'name', 'Staff'), v_me ->> 'name')
  RETURNING id INTO v_sid;
  INSERT INTO public.hospital_discharge_items (summary_id, business_id, patient_id, kind, role, line_no, description, detail, source_id)
  SELECT v_sid, a.business_id, a.encounter_id, 'diagnosis', CASE WHEN n = 1 THEN 'principal' ELSE 'secondary' END, n, left(d, 500), NULL, cid
    FROM (SELECT d, cid, row_number() OVER (ORDER BY first_seen DESC, d)::int AS n
            FROM (SELECT DISTINCT ON (lower(x.d)) x.d, x.cid, x.at AS first_seen
                    FROM (SELECT btrim(c.primary_diagnosis) AS d, c.id AS cid, c.created_at + interval '1 second' AS at
                            FROM public.consultations c WHERE c.patient_id = ANY (v_enc)
                          UNION ALL
                          SELECT btrim(c.secondary_diagnosis), c.id, c.created_at
                            FROM public.consultations c WHERE c.patient_id = ANY (v_enc)) x
                   WHERE nullif(x.d, '') IS NOT NULL
                   ORDER BY lower(x.d), x.at DESC) y) z;
  INSERT INTO public.hospital_discharge_items (summary_id, business_id, patient_id, kind, line_no, description, detail, source_id)
  SELECT v_sid, a.business_id, a.encounter_id, 'procedure', row_number() OVER (ORDER BY p.completed_at)::int, p.name,
         'Completed ' || to_char(p.completed_at AT TIME ZONE 'Africa/Lagos', 'YYYY-MM-DD'), p.id
    FROM public.hospital_procedures p WHERE p.patient_id = ANY (v_enc) AND p.status = 'completed';
  INSERT INTO public.hospital_discharge_items (summary_id, business_id, patient_id, kind, line_no, description, detail, source_id)
  SELECT v_sid, a.business_id, a.encounter_id, 'referral', row_number() OVER (ORDER BY r.created_at)::int,
         left(coalesce(public.hospital_unit_name(r.destination_unit_id), r.destination_name, 'Referral'), 500), left(r.reason, 1000), r.id
    FROM public.hospital_referrals r WHERE r.patient_id = ANY (v_enc) AND r.status <> 'cancelled';
  INSERT INTO public.hospital_discharge_items (summary_id, business_id, patient_id, kind, line_no, description, detail, source_id)
  SELECT v_sid, a.business_id, a.encounter_id, 'follow_up', row_number() OVER (ORDER BY f.created_at)::int,
         left(concat_ws(' · ', nullif(btrim(f.clinic), ''), nullif(btrim(f.follow_up_date), '')), 500), left(nullif(btrim(f.reason), ''), 1000), f.id
    FROM public.follow_ups f WHERE f.patient_id = ANY (v_enc) AND nullif(concat_ws(' · ', nullif(btrim(f.clinic), ''), nullif(btrim(f.follow_up_date), '')), '') IS NOT NULL;
  INSERT INTO public.hospital_discharge_medications (summary_id, business_id, patient_id, line_no, prescription_item_id, source, medicine_name,
                                                     dose, route, frequency, duration)
  SELECT v_sid, a.business_id, a.encounter_id, row_number() OVER (ORDER BY s.prescribed_at, s.line_no)::int, s.item_id, s.setting, s.medicine_name,
         s.dose, s.route, s.frequency, s.duration
    FROM public.hospital_stay_items(a.id) s;
  PERFORM public.hospital_audit(a.business_id, 'create', 'discharge_summary', v_sid::text, a.client_id, '{}'::jsonb);
  RETURN public.hospital_discharge_summary(a.id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_start_discharge_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_start_discharge_summary(uuid) TO authenticated, service_role;

-- Save the draft: its text, and (when given) its lines, each list replaced as a whole.
CREATE OR REPLACE FUNCTION public.hospital_save_discharge_summary(p_summary_id uuid, p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  s      public.hospital_discharge_summaries%ROWTYPE;
  a      public.hospital_admissions%ROWTYPE;
  v_p    jsonb := coalesce(p_payload, '{}'::jsonb);
  x      jsonb;
  n      int := 0;
  v_kind text;
  v_src  text;
  v_item uuid;
  v_dec  text;
BEGIN
  SELECT * INTO s FROM public.hospital_discharge_summaries WHERE id = p_summary_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only a doctor of this hospital can write this patient''s discharge summary.' USING ERRCODE = '42501';
  END IF;
  a := public.hospital_admission_for_doctor(s.admission_id);
  IF s.status <> 'draft' THEN
    RAISE EXCEPTION 'A signed discharge summary cannot be changed; add an addendum.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.hospital_discharge_summaries
     SET hospital_course = CASE WHEN v_p ? 'hospital_course' THEN public.hospital_text(v_p ->> 'hospital_course', 'The course in hospital', 8000) ELSE hospital_course END,
         instructions = CASE WHEN v_p ? 'instructions' THEN public.hospital_text(v_p ->> 'instructions', 'The discharge instructions', 4000) ELSE instructions END,
         follow_up_plan = CASE WHEN v_p ? 'follow_up_plan' THEN public.hospital_text(v_p ->> 'follow_up_plan', 'The follow-up plan', 2000) ELSE follow_up_plan END,
         updated_by_name = public.hospital_me(s.business_id) ->> 'name'
   WHERE id = s.id;
  IF v_p ? 'items' THEN
    IF jsonb_typeof(v_p -> 'items') <> 'array' OR jsonb_array_length(v_p -> 'items') > 100 THEN
      RAISE EXCEPTION 'A summary has up to 100 diagnoses, procedures, referrals and follow-ups.' USING ERRCODE = '22023';
    END IF;
    DELETE FROM public.hospital_discharge_items WHERE summary_id = s.id;
    FOR x IN SELECT * FROM jsonb_array_elements(v_p -> 'items') LOOP
      n := n + 1;
      v_kind := x ->> 'kind';
      IF v_kind NOT IN ('diagnosis', 'procedure', 'referral', 'follow_up') THEN
        RAISE EXCEPTION 'Each line is a diagnosis, a procedure, a referral or a follow-up.' USING ERRCODE = '22023';
      END IF;
      IF v_kind = 'diagnosis' AND coalesce(x ->> 'role', '') NOT IN ('principal', 'secondary') THEN
        RAISE EXCEPTION 'A diagnosis is principal or secondary.' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.hospital_discharge_items (summary_id, business_id, patient_id, kind, role, line_no, description, detail, source_id)
      VALUES (s.id, s.business_id, s.patient_id, v_kind, CASE WHEN v_kind = 'diagnosis' THEN x ->> 'role' END, n,
              public.hospital_text(x ->> 'description', 'Each line''s description', 500, true), public.hospital_text(x ->> 'detail', 'A line''s detail', 1000),
              public.hospital_uuid_or_null(x ->> 'source_id'));
    END LOOP;
  END IF;
  IF v_p ? 'medications' THEN
    IF jsonb_typeof(v_p -> 'medications') <> 'array' OR jsonb_array_length(v_p -> 'medications') > 100 THEN
      RAISE EXCEPTION 'A summary reconciles up to 100 medicines.' USING ERRCODE = '22023';
    END IF;
    DELETE FROM public.hospital_discharge_medications WHERE summary_id = s.id;
    n := 0;
    FOR x IN SELECT * FROM jsonb_array_elements(v_p -> 'medications') LOOP
      n := n + 1;
      v_src := x ->> 'source';
      v_item := public.hospital_uuid_or_null(x ->> 'prescription_item_id');
      v_dec := nullif(btrim(coalesce(x ->> 'decision', '')), '');
      IF v_src NOT IN ('ward', 'take_home', 'pre_admission', 'new') THEN
        RAISE EXCEPTION 'Each medicine comes from the ward, a take-home prescription, before admission, or is new.' USING ERRCODE = '22023';
      END IF;
      IF v_dec IS NOT NULL AND v_dec NOT IN ('continue', 'change', 'stop', 'new') THEN
        RAISE EXCEPTION 'Each medicine is continued, changed, stopped or new.' USING ERRCODE = '22023';
      END IF;
      IF v_src IN ('ward', 'take_home') AND (v_item IS NULL OR NOT EXISTS (SELECT 1 FROM public.hospital_stay_items(a.id) i WHERE i.item_id = v_item AND i.setting = v_src)) THEN
        RAISE EXCEPTION 'A prescribed medicine must be one prescribed during this stay.' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.hospital_discharge_medications (summary_id, business_id, patient_id, line_no, prescription_item_id, source, medicine_name,
                                                         dose, route, frequency, duration, decision, reason, instructions)
      VALUES (s.id, s.business_id, s.patient_id, n, CASE WHEN v_src IN ('ward', 'take_home') THEN v_item END, v_src,
              public.hospital_text(x ->> 'medicine_name', 'Each medicine''s name', 200, true), public.hospital_text(x ->> 'dose', 'A dose', 100),
              public.hospital_text(x ->> 'route', 'A route', 60), public.hospital_text(x ->> 'frequency', 'A frequency', 100),
              public.hospital_text(x ->> 'duration', 'A duration', 100), v_dec, public.hospital_text(x ->> 'reason', 'A reason', 500),
              public.hospital_text(x ->> 'instructions', 'A medicine''s instructions', 1000));
    END LOOP;
  END IF;
  RETURN public.hospital_discharge_summary(a.id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_save_discharge_summary(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_save_discharge_summary(uuid, jsonb) TO authenticated, service_role;

-- What still stops a draft from being signed (empty when it is complete). Internal; also shown to the doctor.
CREATE OR REPLACE FUNCTION public.hospital_discharge_problems(p_summary_id uuid)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  s       public.hospital_discharge_summaries%ROWTYPE;
  v_out   text[] := '{}';
  v_names text;
BEGIN
  SELECT * INTO s FROM public.hospital_discharge_summaries WHERE id = p_summary_id;
  IF NOT EXISTS (SELECT 1 FROM public.hospital_discharge_items i WHERE i.summary_id = s.id AND i.kind = 'diagnosis') THEN
    v_out := array_append(v_out, 'Add at least one diagnosis.');
  ELSIF (SELECT count(*) FROM public.hospital_discharge_items i WHERE i.summary_id = s.id AND i.kind = 'diagnosis' AND i.role = 'principal') <> 1 THEN
    v_out := array_append(v_out, 'Mark exactly one diagnosis as principal.');
  END IF;
  IF s.instructions IS NULL THEN
    v_out := array_append(v_out, 'Write the discharge instructions.');
  END IF;
  IF s.follow_up_plan IS NULL AND NOT EXISTS (SELECT 1 FROM public.hospital_discharge_items i WHERE i.summary_id = s.id AND i.kind = 'follow_up') THEN
    v_out := array_append(v_out, 'Add the follow-up (a follow-up line or the plan, which may say none is needed).');
  END IF;
  SELECT string_agg(m.medicine_name, ', ' ORDER BY m.line_no) INTO v_names
    FROM public.hospital_discharge_medications m WHERE m.summary_id = s.id AND m.decision IS NULL;
  IF v_names IS NOT NULL THEN
    v_out := array_append(v_out, 'Decide each medicine (continue, change, stop or new): ' || v_names || '.');
  END IF;
  SELECT string_agg(m.medicine_name, ', ' ORDER BY m.line_no) INTO v_names
    FROM public.hospital_discharge_medications m
   WHERE m.summary_id = s.id AND m.decision IN ('change', 'stop') AND m.reason IS NULL;
  IF v_names IS NOT NULL THEN
    v_out := array_append(v_out, 'Give the reason for each change or stop: ' || v_names || '.');
  END IF;
  SELECT string_agg(i.medicine_name, ', ' ORDER BY i.prescribed_at, i.line_no) INTO v_names
    FROM public.hospital_stay_items(s.admission_id) i
   WHERE NOT EXISTS (SELECT 1 FROM public.hospital_discharge_medications m WHERE m.summary_id = s.id AND m.prescription_item_id = i.item_id);
  IF v_names IS NOT NULL THEN
    v_out := array_append(v_out, 'Reconcile every medicine prescribed during the stay; missing: ' || v_names || '.');
  END IF;
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_discharge_problems(uuid) FROM PUBLIC, anon, authenticated;

-- Sign the summary: refused while anything is missing; once signed it never changes.
CREATE OR REPLACE FUNCTION public.hospital_sign_discharge_summary(p_summary_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  s      public.hospital_discharge_summaries%ROWTYPE;
  a      public.hospital_admissions%ROWTYPE;
  v_prob text[];
  v_me   jsonb;
BEGIN
  SELECT * INTO s FROM public.hospital_discharge_summaries WHERE id = p_summary_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only a doctor of this hospital can sign this discharge summary.' USING ERRCODE = '42501';
  END IF;
  a := public.hospital_admission_for_doctor(s.admission_id);
  IF s.status <> 'draft' THEN
    RAISE EXCEPTION 'This discharge summary is already signed.' USING ERRCODE = '22023';
  END IF;
  v_prob := public.hospital_discharge_problems(s.id);
  IF cardinality(v_prob) > 0 THEN
    RAISE EXCEPTION 'The discharge summary is incomplete. %', array_to_string(v_prob, ' ') USING ERRCODE = '22023';
  END IF;
  v_me := public.hospital_me(s.business_id);
  UPDATE public.hospital_discharge_summaries
     SET status = 'signed', signed_by_id = auth.uid(), signed_by_name = coalesce(v_me ->> 'name', 'Staff'), signed_role = v_me ->> 'role', signed_at = now()
   WHERE id = s.id;
  PERFORM public.hospital_audit(s.business_id, 'sign', 'discharge_summary', s.id::text, s.client_id, '{}'::jsonb);
  RETURN public.hospital_discharge_summary(a.id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_sign_discharge_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_sign_discharge_summary(uuid) TO authenticated, service_role;

-- An addendum, or a correction with its reason, to a signed summary.
CREATE OR REPLACE FUNCTION public.hospital_add_discharge_addendum(p_summary_id uuid, p_kind text, p_body text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  s    public.hospital_discharge_summaries%ROWTYPE;
  a    public.hospital_admissions%ROWTYPE;
  v_me jsonb;
BEGIN
  SELECT * INTO s FROM public.hospital_discharge_summaries WHERE id = p_summary_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only a doctor of this hospital can add to this discharge summary.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO a FROM public.hospital_admissions WHERE id = s.admission_id;
  IF NOT public.hospital_ext_can(s.business_id, 'inpatient', 'doctor') OR NOT public.hospital_visit_in_scope(s.patient_id) THEN
    RAISE EXCEPTION 'Only a doctor of this hospital can add to this discharge summary.' USING ERRCODE = '42501';
  END IF;
  IF s.status <> 'signed' THEN
    RAISE EXCEPTION 'A draft is edited, not amended.' USING ERRCODE = '22023';
  END IF;
  IF p_kind NOT IN ('addendum', 'correction') THEN
    RAISE EXCEPTION 'Add an addendum or a correction.' USING ERRCODE = '22023';
  END IF;
  v_me := public.hospital_me(s.business_id);
  INSERT INTO public.hospital_discharge_addenda (summary_id, business_id, patient_id, kind, body, reason, author_id, author_name, author_role)
  VALUES (s.id, s.business_id, s.patient_id, p_kind, public.hospital_text(p_body, 'The text', 4000, true),
          public.hospital_text(p_reason, 'The reason for the correction', 500, p_kind = 'correction'), auth.uid(), coalesce(v_me ->> 'name', 'Staff'), v_me ->> 'role');
  PERFORM public.hospital_audit(s.business_id, 'sign', 'discharge_addendum', s.id::text, s.client_id, jsonb_build_object('kind', p_kind));
  RETURN public.hospital_discharge_summary(a.id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_add_discharge_addendum(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_add_discharge_addendum(uuid, text, text, text) TO authenticated, service_role;

-- A stay's discharge summary with its lines and addenda (nursing and doctors). NULL summary when not started.
CREATE OR REPLACE FUNCTION public.hospital_discharge_summary(p_admission_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a public.hospital_admissions%ROWTYPE;
  s public.hospital_discharge_summaries%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.hospital_admissions WHERE id = p_admission_id;
  IF NOT FOUND OR a.encounter_id IS NULL OR NOT public.hospital_ext_can(a.business_id, 'inpatient', 'triage', 'doctor')
     OR NOT public.hospital_visit_in_scope(a.encounter_id) THEN
    RAISE EXCEPTION 'Only nursing or a doctor of this hospital can see this discharge summary.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO s FROM public.hospital_discharge_summaries WHERE admission_id = a.id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('admission_id', a.id, 'summary', NULL, 'can_write', public.hospital_can(a.business_id, 'doctor'));
  END IF;
  PERFORM public.hospital_audit(a.business_id, 'view', 'discharge_summary', s.id::text, a.client_id, '{}'::jsonb);
  RETURN jsonb_build_object(
    'admission_id', a.id,
    'can_write', public.hospital_can(a.business_id, 'doctor'),
    'admission', public.hospital_admission_json(a.id, true),
    'summary', jsonb_build_object(
      'id', s.id, 'status', s.status, 'hospital_course', s.hospital_course, 'instructions', s.instructions, 'follow_up_plan', s.follow_up_plan,
      'author_name', s.author_name, 'created_at', s.created_at, 'updated_at', s.updated_at, 'updated_by_name', s.updated_by_name,
      'signed_by_name', s.signed_by_name, 'signed_role', s.signed_role, 'signed_at', s.signed_at,
      'problems', CASE WHEN s.status = 'draft' THEN to_jsonb(public.hospital_discharge_problems(s.id)) ELSE '[]'::jsonb END,
      'items', coalesce((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.kind, 'role', i.role, 'line_no', i.line_no,
                                                             'description', i.description, 'detail', i.detail, 'source_id', i.source_id)
                                          ORDER BY array_position(ARRAY['diagnosis', 'procedure', 'referral', 'follow_up'], i.kind), i.line_no)
                           FROM public.hospital_discharge_items i WHERE i.summary_id = s.id), '[]'::jsonb),
      'medications', coalesce((SELECT jsonb_agg(jsonb_build_object('id', m.id, 'line_no', m.line_no, 'prescription_item_id', m.prescription_item_id,
                                                                   'source', m.source, 'medicine_name', m.medicine_name, 'dose', m.dose, 'route', m.route,
                                                                   'frequency', m.frequency, 'duration', m.duration, 'decision', m.decision,
                                                                   'reason', m.reason, 'instructions', m.instructions)
                                                ORDER BY m.line_no)
                                 FROM public.hospital_discharge_medications m WHERE m.summary_id = s.id), '[]'::jsonb),
      'addenda', coalesce((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'body', d.body, 'reason', d.reason,
                                                               'author_name', d.author_name, 'author_role', d.author_role, 'created_at', d.created_at)
                                            ORDER BY d.created_at)
                             FROM public.hospital_discharge_addenda d WHERE d.summary_id = s.id), '[]'::jsonb)));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_discharge_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_discharge_summary(uuid) TO authenticated, service_role;

-- Discharge: needs a signed summary and no procedure in progress; releases the bed and closes the inpatient visit.
CREATE OR REPLACE FUNCTION public.hospital_discharge_patient(p_admission_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a      public.hospital_admissions%ROWTYPE;
  v_d    jsonb := coalesce(p_details, '{}'::jsonb);
  v_dest text := v_d ->> 'destination';
  v_me   jsonb;
BEGIN
  SELECT * INTO a FROM public.hospital_admissions WHERE id = p_admission_id FOR UPDATE;
  IF NOT FOUND OR a.encounter_id IS NULL OR NOT public.hospital_ext_can(a.business_id, 'inpatient', 'triage', 'doctor')
     OR NOT public.hospital_visit_in_scope(a.encounter_id) THEN
    RAISE EXCEPTION 'Only nursing or a doctor of this hospital can discharge this patient.' USING ERRCODE = '42501';
  END IF;
  IF a.status <> 'admitted' THEN
    RAISE EXCEPTION 'The patient is not admitted (%).', a.status USING ERRCODE = '22023';
  END IF;
  IF v_dest IS NULL OR v_dest NOT IN ('home', 'other_facility', 'against_advice', 'deceased') THEN
    RAISE EXCEPTION 'Say where the patient is going: home, another facility, against advice, or deceased.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.hospital_discharge_summaries s WHERE s.admission_id = a.id AND s.status = 'signed') THEN
    RAISE EXCEPTION 'The discharge is incomplete: a doctor must sign the discharge summary first.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.hospital_procedures p WHERE p.patient_id = ANY (public.hospital_stay_encounters(a.id)) AND p.status = 'in_progress') THEN
    RAISE EXCEPTION 'The discharge is incomplete: a procedure is still in progress.' USING ERRCODE = '22023';
  END IF;
  v_me := public.hospital_me(a.business_id);
  PERFORM public.hospital_bed_release(a, 'discharge', NULL);
  UPDATE public.hospital_admissions
     SET status = 'discharged', discharged_at = now(), discharged_by_id = auth.uid(), discharged_by_name = coalesce(v_me ->> 'name', 'Staff'),
         discharge_destination = v_dest, discharge_note = public.hospital_text(v_d ->> 'note', 'The note', 1000)
   WHERE id = a.id;
  UPDATE public.encounters SET status = 'discharged' WHERE id = a.encounter_id;
  PERFORM public.hospital_ext_thread(a.encounter_id, 'Inpatient', 'Discharged.');
  PERFORM public.hospital_audit(a.business_id, 'discharge', 'admission', a.id::text, a.client_id, jsonb_build_object('destination', v_dest));
  RETURN public.hospital_admission_json(a.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_discharge_patient(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_discharge_patient(uuid, jsonb) TO authenticated, service_role;

-- ── 7. Procedures ───────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.hospital_procedures (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id              uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  client_id                uuid NOT NULL REFERENCES public.clients(id),
  patient_id               uuid NOT NULL REFERENCES public.encounters(id),
  admission_id             uuid REFERENCES public.hospital_admissions(id),
  name                     text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  code                     text CHECK (code IS NULL OR length(code) <= 40),
  indication               text NOT NULL CHECK (btrim(indication) <> '' AND length(indication) <= 1000),
  urgency                  text NOT NULL DEFAULT 'routine' CHECK (urgency IN ('routine', 'urgent', 'emergency')),
  unit_id                  uuid REFERENCES public.hospital_units(id),
  status                   text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'scheduled', 'in_progress', 'completed', 'cancelled')),
  requested_by_id          uuid,
  requested_by_name        text NOT NULL,
  requested_role           text,
  requested_at             timestamptz NOT NULL DEFAULT now(),
  scheduled_start          timestamptz,
  duration_minutes         integer CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 5 AND 1440),
  performer_staff_id       uuid REFERENCES public.staff(id) ON DELETE SET NULL,
  scheduled_by_name        text,
  reschedule_count         integer NOT NULL DEFAULT 0,
  consent_exception_reason text CHECK (consent_exception_reason IS NULL OR length(consent_exception_reason) <= 1000),
  started_at               timestamptz,
  started_by_name          text,
  completed_at             timestamptz,
  completed_by_name        text,
  outcome                  text CHECK (outcome IS NULL OR length(outcome) <= 2000),
  note_document_id         uuid REFERENCES public.clinical_documents(id),
  cancelled_at             timestamptz,
  cancelled_by_name        text,
  cancel_reason            text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 500),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hospital_procedures_scheduled CHECK (status NOT IN ('scheduled', 'in_progress', 'completed') OR scheduled_start IS NOT NULL OR status <> 'scheduled'),
  CONSTRAINT hospital_procedures_completed CHECK (status <> 'completed' OR (completed_at IS NOT NULL AND note_document_id IS NOT NULL)),
  CONSTRAINT hospital_procedures_cancelled CHECK (status <> 'cancelled' OR nullif(btrim(coalesce(cancel_reason, '')), '') IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS hospital_procedures_business_idx ON public.hospital_procedures (business_id, status);
CREATE INDEX IF NOT EXISTS hospital_procedures_patient_idx ON public.hospital_procedures (patient_id);
CREATE INDEX IF NOT EXISTS hospital_procedures_schedule_idx ON public.hospital_procedures (business_id, scheduled_start) WHERE status = 'scheduled';

CREATE TABLE IF NOT EXISTS public.hospital_procedure_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  procedure_id uuid NOT NULL REFERENCES public.hospital_procedures(id),
  business_id  uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  patient_id   uuid NOT NULL REFERENCES public.encounters(id),
  event        text NOT NULL CHECK (event IN ('requested', 'scheduled', 'rescheduled', 'assessed', 'consented', 'consent_withdrawn', 'started',
                                              'completed', 'cancelled', 'observed')),
  from_status  text,
  to_status    text,
  note         text CHECK (note IS NULL OR length(note) <= 1000),
  by_id        uuid,
  by_name      text NOT NULL,
  by_role      text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hospital_procedure_events_procedure_idx ON public.hospital_procedure_events (procedure_id, created_at);

CREATE TABLE IF NOT EXISTS public.hospital_procedure_assessments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  procedure_id      uuid NOT NULL REFERENCES public.hospital_procedures(id),
  business_id       uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  patient_id        uuid NOT NULL REFERENCES public.encounters(id),
  fit_to_proceed    boolean NOT NULL,
  summary           text NOT NULL CHECK (btrim(summary) <> '' AND length(summary) <= 2000),
  answers           jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(answers) = 'object'),
  config_version_id uuid REFERENCES public.hospital_config_versions(id),
  assessed_by_id    uuid,
  assessed_by_name  text NOT NULL,
  assessed_role     text,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hospital_procedure_assessments_procedure_idx ON public.hospital_procedure_assessments (procedure_id, created_at);

CREATE TABLE IF NOT EXISTS public.hospital_procedure_consents (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  procedure_id      uuid NOT NULL REFERENCES public.hospital_procedures(id),
  business_id       uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  patient_id        uuid NOT NULL REFERENCES public.encounters(id),
  given_by          text NOT NULL CHECK (given_by IN ('patient', 'guardian', 'representative')),
  given_by_name     text CHECK (given_by_name IS NULL OR length(given_by_name) <= 120),
  relationship      text CHECK (relationship IS NULL OR length(relationship) <= 60),
  method            text NOT NULL CHECK (method IN ('written', 'verbal')),
  risks_discussed   text NOT NULL CHECK (btrim(risks_discussed) <> '' AND length(risks_discussed) <= 2000),
  document_ref      text CHECK (document_ref IS NULL OR length(document_ref) <= 120),
  obtained_by_id    uuid,
  obtained_by_name  text NOT NULL,
  obtained_role     text,
  obtained_at       timestamptz NOT NULL DEFAULT now(),
  withdrawn_at      timestamptz,
  withdrawn_reason  text CHECK (withdrawn_reason IS NULL OR length(withdrawn_reason) <= 500),
  withdrawn_by_name text,
  CONSTRAINT hospital_procedure_consents_by CHECK (given_by = 'patient' OR nullif(btrim(coalesce(given_by_name, '')), '') IS NOT NULL),
  CONSTRAINT hospital_procedure_consents_withdrawn CHECK ((withdrawn_at IS NULL) = (withdrawn_reason IS NULL))
);
CREATE INDEX IF NOT EXISTS hospital_procedure_consents_procedure_idx ON public.hospital_procedure_consents (procedure_id);

CREATE TABLE IF NOT EXISTS public.hospital_procedure_observations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  procedure_id uuid NOT NULL REFERENCES public.hospital_procedures(id),
  business_id  uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  patient_id   uuid NOT NULL REFERENCES public.encounters(id),
  observed_at  timestamptz NOT NULL,
  code         text NOT NULL CHECK (code ~ '^[a-z0-9_]{1,30}$'),
  label        text NOT NULL CHECK (btrim(label) <> '' AND length(label) <= 60),
  value        text NOT NULL CHECK (btrim(value) <> '' AND length(value) <= 40),
  unit         text CHECK (unit IS NULL OR length(unit) <= 20),
  note         text CHECK (note IS NULL OR length(note) <= 500),
  recorded_by_id   uuid,
  recorded_by_name text NOT NULL,
  recorded_role    text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hospital_procedure_observations_procedure_idx ON public.hospital_procedure_observations (procedure_id, observed_at);

-- A procedure's patient, request and outcome never change once recorded; a consent changes once, when withdrawn.
CREATE OR REPLACE FUNCTION public.hospital_procedures_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_TABLE_NAME = 'hospital_procedure_consents' THEN
    IF OLD.withdrawn_at IS NOT NULL
       OR (to_jsonb(NEW) - ARRAY['withdrawn_at', 'withdrawn_reason', 'withdrawn_by_name'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['withdrawn_at', 'withdrawn_reason', 'withdrawn_by_name']) THEN
      RAISE EXCEPTION 'A recorded consent is only ever withdrawn, once.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.business_id IS DISTINCT FROM OLD.business_id OR NEW.patient_id IS DISTINCT FROM OLD.patient_id OR NEW.client_id IS DISTINCT FROM OLD.client_id
     OR NEW.name IS DISTINCT FROM OLD.name OR NEW.indication IS DISTINCT FROM OLD.indication OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
     OR NEW.requested_by_id IS DISTINCT FROM OLD.requested_by_id OR OLD.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'A procedure''s request, and a completed or cancelled procedure, cannot be changed.' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_procedures_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_procedures_guard ON public.hospital_procedures;
CREATE TRIGGER hospital_procedures_guard BEFORE UPDATE ON public.hospital_procedures FOR EACH ROW EXECUTE FUNCTION public.hospital_procedures_guard();
DROP TRIGGER IF EXISTS hospital_procedures_guard ON public.hospital_procedure_consents;
CREATE TRIGGER hospital_procedures_guard BEFORE UPDATE ON public.hospital_procedure_consents FOR EACH ROW EXECUTE FUNCTION public.hospital_procedures_guard();

-- Record a step of a procedure in its trail. Internal.
CREATE OR REPLACE FUNCTION public.hospital_procedure_event(p_proc public.hospital_procedures, p_event text, p_from text, p_to text, p_note text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_me jsonb := public.hospital_me(p_proc.business_id);
BEGIN
  INSERT INTO public.hospital_procedure_events (procedure_id, business_id, patient_id, event, from_status, to_status, note, by_id, by_name, by_role)
  VALUES (p_proc.id, p_proc.business_id, p_proc.patient_id, p_event, p_from, p_to, left(p_note, 1000), auth.uid(), coalesce(v_me ->> 'name', 'Staff'), v_me ->> 'role');
  PERFORM public.hospital_audit(p_proc.business_id,
                                CASE p_event WHEN 'requested' THEN 'request' WHEN 'scheduled' THEN 'schedule' WHEN 'rescheduled' THEN 'reschedule'
                                             WHEN 'assessed' THEN 'assess' WHEN 'consented' THEN 'consent' WHEN 'consent_withdrawn' THEN 'withdraw'
                                             WHEN 'started' THEN 'start' WHEN 'completed' THEN 'complete' WHEN 'cancelled' THEN 'cancel' ELSE 'record' END,
                                'procedure', p_proc.id::text, p_proc.client_id, jsonb_build_object('to', p_to));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_procedure_event(public.hospital_procedures, text, text, text, text) FROM PUBLIC, anon, authenticated;

-- The procedure, locked, for a caller with one of the modules, procedures on, in the visit's scope. Internal.
CREATE OR REPLACE FUNCTION public.hospital_procedure_for(p_procedure_id uuid, p_modules text[], p_what text)
RETURNS public.hospital_procedures
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p public.hospital_procedures%ROWTYPE;
BEGIN
  SELECT * INTO p FROM public.hospital_procedures WHERE id = p_procedure_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_ext_can(p.business_id, 'procedures', VARIADIC p_modules) OR NOT public.hospital_visit_in_scope(p.patient_id) THEN
    RAISE EXCEPTION 'Only % of this hospital, with procedures on, can do this.', p_what USING ERRCODE = '42501';
  END IF;
  RETURN p;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_procedure_for(uuid, text[], text) FROM PUBLIC, anon, authenticated;

-- The hospital's active pre-procedure checklist, if it has approved one. Internal.
CREATE OR REPLACE FUNCTION public.hospital_procedure_checklist(p_business_id uuid)
RETURNS public.hospital_config_versions
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT * FROM public.hospital_active_config(p_business_id, 'form', 'procedure_checklist')
$$;
REVOKE ALL ON FUNCTION public.hospital_procedure_checklist(uuid) FROM PUBLIC, anon, authenticated;

-- A procedure as the app shows it; clinical parts (indication, assessments, consent, observations, outcome) only when
-- p_clinical. Internal.
CREATE OR REPLACE FUNCTION public.hospital_procedure_json(p_procedure_id uuid, p_clinical boolean)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RETURN (
    SELECT jsonb_build_object(
             'id', p.id, 'status', p.status, 'name', p.name, 'code', p.code, 'urgency', p.urgency,
             'client_id', p.client_id, 'patient_name', c.full_name, 'encounter_id', p.patient_id, 'reg_no', e.reg_no, 'admission_id', p.admission_id,
             'unit_id', p.unit_id, 'unit', public.hospital_unit_name(p.unit_id),
             'requested_by_name', p.requested_by_name, 'requested_at', p.requested_at,
             'scheduled_start', p.scheduled_start, 'duration_minutes', p.duration_minutes, 'reschedule_count', p.reschedule_count,
             'performer_staff_id', p.performer_staff_id,
             'performer_name', (SELECT coalesce(nullif(btrim(s.full_name), ''), s.email) FROM public.staff s WHERE s.id = p.performer_staff_id),
             'started_at', p.started_at, 'completed_at', p.completed_at, 'cancelled_at', p.cancelled_at, 'cancel_reason', p.cancel_reason,
             'events', coalesce((SELECT jsonb_agg(jsonb_build_object('event', v.event, 'to_status', v.to_status, 'by', v.by_name, 'role', v.by_role,
                                                                     'at', v.created_at, 'note', CASE WHEN p_clinical THEN v.note END)
                                                  ORDER BY v.created_at)
                                   FROM public.hospital_procedure_events v WHERE v.procedure_id = p.id), '[]'::jsonb))
           || CASE WHEN p_clinical THEN jsonb_build_object(
                'indication', p.indication, 'outcome', p.outcome, 'note_document_id', p.note_document_id,
                'consent_exception_reason', p.consent_exception_reason, 'started_by_name', p.started_by_name, 'completed_by_name', p.completed_by_name,
                'assessments', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'fit_to_proceed', x.fit_to_proceed, 'summary', x.summary,
                                                                             'answers', x.answers, 'by', x.assessed_by_name, 'role', x.assessed_role, 'at', x.created_at)
                                                          ORDER BY x.created_at DESC)
                                           FROM public.hospital_procedure_assessments x WHERE x.procedure_id = p.id), '[]'::jsonb),
                'consents', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'given_by', x.given_by, 'given_by_name', x.given_by_name,
                                                                          'relationship', x.relationship, 'method', x.method, 'risks_discussed', x.risks_discussed,
                                                                          'document_ref', x.document_ref, 'by', x.obtained_by_name, 'at', x.obtained_at,
                                                                          'withdrawn_at', x.withdrawn_at, 'withdrawn_reason', x.withdrawn_reason,
                                                                          'withdrawn_by_name', x.withdrawn_by_name)
                                                       ORDER BY x.obtained_at DESC)
                                        FROM public.hospital_procedure_consents x WHERE x.procedure_id = p.id), '[]'::jsonb),
                'observations', coalesce((SELECT jsonb_agg(jsonb_build_object('observed_at', x.observed_at, 'code', x.code, 'label', x.label, 'value', x.value,
                                                                              'unit', x.unit, 'note', x.note, 'by', x.recorded_by_name)
                                                           ORDER BY x.observed_at, x.label)
                                            FROM public.hospital_procedure_observations x WHERE x.procedure_id = p.id), '[]'::jsonb),
                'note', (SELECT jsonb_build_object('id', d.id, 'title', d.title, 'body', d.body, 'signed_by_name', d.signed_by_name, 'signed_at', d.signed_at)
                           FROM public.clinical_documents d WHERE d.id = p.note_document_id),
                'consent_in_force', EXISTS (SELECT 1 FROM public.hospital_procedure_consents x WHERE x.procedure_id = p.id AND x.withdrawn_at IS NULL),
                'fit_to_proceed', (SELECT x.fit_to_proceed FROM public.hospital_procedure_assessments x WHERE x.procedure_id = p.id ORDER BY x.created_at DESC LIMIT 1))
              ELSE '{}'::jsonb END
      FROM public.hospital_procedures p
      JOIN public.clients c ON c.id = p.client_id
      JOIN public.encounters e ON e.id = p.patient_id
     WHERE p.id = p_procedure_id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_procedure_json(uuid, boolean) FROM PUBLIC, anon, authenticated;

-- A doctor requests a procedure for an open visit.
CREATE OR REPLACE FUNCTION public.hospital_request_procedure(p_encounter_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  e      public.encounters%ROWTYPE;
  v_d    jsonb := coalesce(p_details, '{}'::jsonb);
  v_urg  text := coalesce(nullif(btrim(v_d ->> 'urgency'), ''), 'routine');
  v_unit uuid := public.hospital_uuid_or_null(v_d ->> 'unit_id');
  v_me   jsonb;
  p      public.hospital_procedures%ROWTYPE;
BEGIN
  SELECT * INTO e FROM public.encounters WHERE id = p_encounter_id;
  IF NOT FOUND OR NOT public.hospital_ext_can(e.business_id, 'procedures', 'doctor') OR NOT public.hospital_visit_in_scope(e.id) THEN
    RAISE EXCEPTION 'Only a doctor of this hospital, with procedures on, can request a procedure for this visit.' USING ERRCODE = '42501';
  END IF;
  IF e.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Procedures are requested for an open visit.' USING ERRCODE = '22023';
  END IF;
  IF v_urg NOT IN ('routine', 'urgent', 'emergency') THEN
    RAISE EXCEPTION 'Urgency is routine, urgent or emergency.' USING ERRCODE = '22023';
  END IF;
  IF (v_d ->> 'unit_id') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hospital_units u WHERE u.id = v_unit AND u.business_id = e.business_id AND u.active
                                                                                         AND u.kind IN ('department', 'unit', 'room', 'service_point', 'ward')) THEN
    RAISE EXCEPTION 'Choose an active department, unit, room or service point of this hospital.' USING ERRCODE = '22023';
  END IF;
  v_me := public.hospital_me(e.business_id);
  INSERT INTO public.hospital_procedures (business_id, client_id, patient_id, admission_id, name, code, indication, urgency, unit_id,
                                          requested_by_id, requested_by_name, requested_role)
  VALUES (e.business_id, e.client_id, e.id, public.hospital_admission_of_encounter(e.id),
          public.hospital_text(v_d ->> 'name', 'The procedure', 200, true), public.hospital_text(v_d ->> 'code', 'The code', 40),
          public.hospital_text(v_d ->> 'indication', 'The indication', 1000, true), v_urg, v_unit, auth.uid(), coalesce(v_me ->> 'name', 'Staff'), v_me ->> 'role')
  RETURNING * INTO p;
  PERFORM public.hospital_procedure_event(p, 'requested', NULL, 'requested', NULL);
  RETURN public.hospital_procedure_json(p.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_request_procedure(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_request_procedure(uuid, jsonb) TO authenticated, service_role;

-- Schedule or reschedule (with a reason): time, duration, room or unit, performer. No overlap for the performer or
-- the room.
CREATE OR REPLACE FUNCTION public.hospital_schedule_procedure(p_procedure_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p       public.hospital_procedures%ROWTYPE := public.hospital_procedure_for(p_procedure_id, ARRAY['doctor', 'reception'], 'reception or a doctor');
  v_d     jsonb := coalesce(p_details, '{}'::jsonb);
  v_start timestamptz;
  v_dur   int;
  v_unit  uuid := coalesce(public.hospital_uuid_or_null(v_d ->> 'unit_id'), p.unit_id);
  v_perf  uuid := public.hospital_uuid_or_null(v_d ->> 'performer_staff_id');
  v_old   text := p.status;
  v_re    boolean := p.status = 'scheduled';
BEGIN
  IF p.status NOT IN ('requested', 'scheduled') THEN
    RAISE EXCEPTION 'This procedure is %; it can no longer be scheduled.', replace(p.status, '_', ' ') USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_start := (v_d ->> 'starts_at')::timestamptz;
    v_dur := coalesce(nullif(v_d ->> 'duration_minutes', '')::int, 60);
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'Give a valid start time and duration.' USING ERRCODE = '22023';
  END;
  IF v_start IS NULL OR v_start < now() - interval '5 minutes' THEN
    RAISE EXCEPTION 'Choose a start time that is not in the past.' USING ERRCODE = '22023';
  END IF;
  IF v_dur NOT BETWEEN 5 AND 1440 THEN
    RAISE EXCEPTION 'The duration is 5 to 1440 minutes.' USING ERRCODE = '22023';
  END IF;
  IF v_perf IS NULL OR NOT public.hospital_staff_has_module(p.business_id, v_perf, 'doctor') THEN
    RAISE EXCEPTION 'Choose a doctor of this hospital to perform the procedure.' USING ERRCODE = '22023';
  END IF;
  IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hospital_units u WHERE u.id = v_unit AND u.business_id = p.business_id AND u.active) THEN
    RAISE EXCEPTION 'Choose an active room or unit of this hospital.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.hospital_procedures x
              WHERE x.business_id = p.business_id AND x.id <> p.id AND x.status IN ('scheduled', 'in_progress')
                AND (x.performer_staff_id = v_perf OR (v_unit IS NOT NULL AND x.unit_id = v_unit))
                AND tstzrange(x.scheduled_start, x.scheduled_start + make_interval(mins => coalesce(x.duration_minutes, 60)))
                    && tstzrange(v_start, v_start + make_interval(mins => v_dur))) THEN
    RAISE EXCEPTION 'The performer or the room already has a procedure at that time.' USING ERRCODE = '23505';
  END IF;
  UPDATE public.hospital_procedures
     SET status = 'scheduled', scheduled_start = v_start, duration_minutes = v_dur, unit_id = v_unit, performer_staff_id = v_perf,
         scheduled_by_name = public.hospital_me(p.business_id) ->> 'name', reschedule_count = reschedule_count + CASE WHEN v_re THEN 1 ELSE 0 END
   WHERE id = p.id
  RETURNING * INTO p;
  PERFORM public.hospital_procedure_event(p, CASE WHEN v_re THEN 'rescheduled' ELSE 'scheduled' END, v_old, 'scheduled',
                                          public.hospital_text(v_d ->> 'reason', 'The reason for moving it', 500, v_re));
  RETURN public.hospital_procedure_json(p.id, public.hospital_can(p.business_id, 'triage', 'doctor'));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_schedule_procedure(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_schedule_procedure(uuid, jsonb) TO authenticated, service_role;

-- Pre-procedure assessment: fit to proceed, a summary, and the answers to the hospital's own checklist (if it has one).
CREATE OR REPLACE FUNCTION public.hospital_assess_procedure(p_procedure_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p     public.hospital_procedures%ROWTYPE := public.hospital_procedure_for(p_procedure_id, ARRAY['doctor', 'triage'], 'nursing or a doctor');
  v_d   jsonb := coalesce(p_details, '{}'::jsonb);
  v_cfg public.hospital_config_versions;
  v_ans jsonb := CASE WHEN jsonb_typeof(v_d -> 'answers') = 'object' THEN v_d -> 'answers' ELSE '{}'::jsonb END;
  x     jsonb;
  v_me  jsonb;
BEGIN
  IF p.status NOT IN ('requested', 'scheduled') THEN
    RAISE EXCEPTION 'The assessment is recorded before the procedure starts.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(v_d -> 'fit_to_proceed') <> 'boolean' THEN
    RAISE EXCEPTION 'Say whether the patient is fit to proceed.' USING ERRCODE = '22023';
  END IF;
  v_cfg := public.hospital_procedure_checklist(p.business_id);
  IF v_cfg.id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_ans) k
                WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_cfg.definition -> 'items') i WHERE i ->> 'code' = k)) THEN
      RAISE EXCEPTION 'An answer is not an item of the hospital''s checklist.' USING ERRCODE = '22023';
    END IF;
    FOR x IN SELECT * FROM jsonb_array_elements(v_cfg.definition -> 'items') LOOP
      IF v_ans ? (x ->> 'code') AND jsonb_typeof(v_ans -> (x ->> 'code')) <> 'null' THEN
        IF (x ->> 'kind' = 'yes_no' AND jsonb_typeof(v_ans -> (x ->> 'code')) <> 'boolean')
           OR (x ->> 'kind' = 'text' AND (jsonb_typeof(v_ans -> (x ->> 'code')) <> 'string' OR length(v_ans ->> (x ->> 'code')) > 500)) THEN
          RAISE EXCEPTION '%: answer yes or no, or up to 500 characters of text.', x ->> 'label' USING ERRCODE = '22023';
        END IF;
      ELSIF coalesce((x ->> 'required')::boolean, false) THEN
        RAISE EXCEPTION 'Answer the checklist item "%".', x ->> 'label' USING ERRCODE = '22023';
      END IF;
    END LOOP;
  ELSIF v_ans <> '{}'::jsonb THEN
    RAISE EXCEPTION 'This hospital has no approved checklist; write the assessment in the summary.' USING ERRCODE = '22023';
  END IF;
  v_me := public.hospital_me(p.business_id);
  INSERT INTO public.hospital_procedure_assessments (procedure_id, business_id, patient_id, fit_to_proceed, summary, answers, config_version_id,
                                                     assessed_by_id, assessed_by_name, assessed_role)
  VALUES (p.id, p.business_id, p.patient_id, (v_d ->> 'fit_to_proceed')::boolean, public.hospital_text(v_d ->> 'summary', 'The assessment', 2000, true),
          v_ans, v_cfg.id, auth.uid(), coalesce(v_me ->> 'name', 'Staff'), v_me ->> 'role');
  PERFORM public.hospital_procedure_event(p, 'assessed', p.status, p.status,
                                          CASE WHEN (v_d ->> 'fit_to_proceed')::boolean THEN 'Fit to proceed' ELSE 'Not fit to proceed' END);
  RETURN public.hospital_procedure_json(p.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_assess_procedure(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_assess_procedure(uuid, jsonb) TO authenticated, service_role;

-- Consent, recorded by a doctor: who gave it, how, the risks discussed, and the paper form's reference if any.
CREATE OR REPLACE FUNCTION public.hospital_record_procedure_consent(p_procedure_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p    public.hospital_procedures%ROWTYPE := public.hospital_procedure_for(p_procedure_id, ARRAY['doctor'], 'a doctor');
  v_d  jsonb := coalesce(p_details, '{}'::jsonb);
  v_me jsonb;
BEGIN
  IF p.status NOT IN ('requested', 'scheduled') THEN
    RAISE EXCEPTION 'Consent is recorded before the procedure starts.' USING ERRCODE = '22023';
  END IF;
  IF coalesce(v_d ->> 'given_by', '') NOT IN ('patient', 'guardian', 'representative') THEN
    RAISE EXCEPTION 'Consent is given by the patient, a guardian or a representative.' USING ERRCODE = '22023';
  END IF;
  IF coalesce(v_d ->> 'method', '') NOT IN ('written', 'verbal') THEN
    RAISE EXCEPTION 'Consent is written or verbal.' USING ERRCODE = '22023';
  END IF;
  v_me := public.hospital_me(p.business_id);
  INSERT INTO public.hospital_procedure_consents (procedure_id, business_id, patient_id, given_by, given_by_name, relationship, method, risks_discussed,
                                                  document_ref, obtained_by_id, obtained_by_name, obtained_role)
  VALUES (p.id, p.business_id, p.patient_id, v_d ->> 'given_by',
          public.hospital_text(v_d ->> 'given_by_name', 'The name of who gave consent', 120, v_d ->> 'given_by' <> 'patient'),
          public.hospital_text(v_d ->> 'relationship', 'The relationship', 60), v_d ->> 'method',
          public.hospital_text(v_d ->> 'risks_discussed', 'The risks discussed', 2000, true), public.hospital_text(v_d ->> 'document_ref', 'The form reference', 120),
          auth.uid(), coalesce(v_me ->> 'name', 'Staff'), v_me ->> 'role');
  PERFORM public.hospital_procedure_event(p, 'consented', p.status, p.status, NULL);
  RETURN public.hospital_procedure_json(p.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_record_procedure_consent(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_record_procedure_consent(uuid, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_withdraw_procedure_consent(p_consent_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  k public.hospital_procedure_consents%ROWTYPE;
  p public.hospital_procedures%ROWTYPE;
BEGIN
  SELECT * INTO k FROM public.hospital_procedure_consents WHERE id = p_consent_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only nursing or a doctor of this hospital can record a withdrawal.' USING ERRCODE = '42501';
  END IF;
  p := public.hospital_procedure_for(k.procedure_id, ARRAY['doctor', 'triage'], 'nursing or a doctor');
  IF k.withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION 'This consent was already withdrawn.' USING ERRCODE = '22023';
  END IF;
  IF p.status NOT IN ('requested', 'scheduled') THEN
    RAISE EXCEPTION 'The procedure is %; consent is withdrawn before it starts.', replace(p.status, '_', ' ') USING ERRCODE = '22023';
  END IF;
  UPDATE public.hospital_procedure_consents
     SET withdrawn_at = now(), withdrawn_reason = public.hospital_text(p_reason, 'The reason', 500, true),
         withdrawn_by_name = coalesce(public.hospital_me(p.business_id) ->> 'name', 'Staff')
   WHERE id = k.id;
  PERFORM public.hospital_procedure_event(p, 'consent_withdrawn', p.status, p.status, NULL);
  RETURN public.hospital_procedure_json(p.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_withdraw_procedure_consent(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_withdraw_procedure_consent(uuid, text) TO authenticated, service_role;

-- Start: scheduled; the latest assessment says fit to proceed; consent in force, or the doctor writes why it could
-- not be obtained (recorded as a consent exception; the system does not judge it).
CREATE OR REPLACE FUNCTION public.hospital_start_procedure(p_procedure_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p     public.hospital_procedures%ROWTYPE := public.hospital_procedure_for(p_procedure_id, ARRAY['doctor'], 'a doctor');
  v_d   jsonb := coalesce(p_details, '{}'::jsonb);
  v_fit boolean;
  v_exc text := public.hospital_text(v_d ->> 'consent_exception_reason', 'Why consent could not be obtained', 1000);
BEGIN
  IF p.status <> 'scheduled' THEN
    RAISE EXCEPTION 'A procedure starts once it is scheduled; this one is %.', replace(p.status, '_', ' ') USING ERRCODE = '22023';
  END IF;
  SELECT x.fit_to_proceed INTO v_fit FROM public.hospital_procedure_assessments x WHERE x.procedure_id = p.id ORDER BY x.created_at DESC LIMIT 1;
  IF v_fit IS NULL THEN
    RAISE EXCEPTION 'Record the pre-procedure assessment first.' USING ERRCODE = '22023';
  END IF;
  IF NOT v_fit THEN
    RAISE EXCEPTION 'The latest assessment says the patient is not fit to proceed; record a new assessment first.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.hospital_procedure_consents k WHERE k.procedure_id = p.id AND k.withdrawn_at IS NULL) AND v_exc IS NULL THEN
    RAISE EXCEPTION 'Record the patient''s consent first, or write why it could not be obtained.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.hospital_procedures
     SET status = 'in_progress', started_at = now(), started_by_name = public.hospital_me(p.business_id) ->> 'name',
         consent_exception_reason = CASE WHEN EXISTS (SELECT 1 FROM public.hospital_procedure_consents k WHERE k.procedure_id = p.id AND k.withdrawn_at IS NULL)
                                         THEN NULL ELSE v_exc END
   WHERE id = p.id
  RETURNING * INTO p;
  PERFORM public.hospital_procedure_event(p, 'started', 'scheduled', 'in_progress',
                                          CASE WHEN p.consent_exception_reason IS NOT NULL THEN 'Started without recorded consent: ' || p.consent_exception_reason END);
  RETURN public.hospital_procedure_json(p.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_start_procedure(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_start_procedure(uuid, jsonb) TO authenticated, service_role;

-- Complete: writes the signed procedure note (a clinical document, amended only by addendum or correction).
CREATE OR REPLACE FUNCTION public.hospital_complete_procedure(p_procedure_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p     public.hospital_procedures%ROWTYPE := public.hospital_procedure_for(p_procedure_id, ARRAY['doctor'], 'a doctor');
  v_d   jsonb := coalesce(p_details, '{}'::jsonb);
  v_me  jsonb := public.hospital_me(p.business_id);
  v_doc uuid;
BEGIN
  IF p.status <> 'in_progress' THEN
    RAISE EXCEPTION 'Only a procedure in progress can be completed; this one is %.', replace(p.status, '_', ' ') USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.clinical_documents (business_id, client_id, patient_id, note_type, title, body, status, author_id, author_name, author_role,
                                         signed_by_id, signed_by_name, signed_at)
  VALUES (p.business_id, p.client_id, p.patient_id, 'procedure_note',
          coalesce(public.hospital_text(v_d ->> 'note_title', 'The note''s title', 200), left('Procedure note: ' || p.name, 200)),
          public.hospital_text(v_d ->> 'note_body', 'The procedure note', 20000, true), 'signed',
          auth.uid(), coalesce(v_me ->> 'name', 'Staff'), v_me ->> 'role', auth.uid(), coalesce(v_me ->> 'name', 'Staff'), now())
  RETURNING id INTO v_doc;
  UPDATE public.hospital_procedures
     SET status = 'completed', completed_at = now(), completed_by_name = v_me ->> 'name', note_document_id = v_doc,
         outcome = public.hospital_text(v_d ->> 'outcome', 'The outcome', 2000)
   WHERE id = p.id
  RETURNING * INTO p;
  PERFORM public.hospital_procedure_event(p, 'completed', 'in_progress', 'completed', NULL);
  PERFORM public.hospital_audit(p.business_id, 'sign', 'clinical_document', v_doc::text, p.client_id, jsonb_build_object('note_type', 'procedure_note'));
  RETURN public.hospital_procedure_json(p.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_complete_procedure(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_complete_procedure(uuid, jsonb) TO authenticated, service_role;

-- Cancel (a doctor at any point before completion, reception before it starts), with a reason.
CREATE OR REPLACE FUNCTION public.hospital_cancel_procedure(p_procedure_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p     public.hospital_procedures%ROWTYPE := public.hospital_procedure_for(p_procedure_id, ARRAY['doctor', 'reception'], 'reception or a doctor');
  v_old text := p.status;
BEGIN
  IF p.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'This procedure is already %.', p.status USING ERRCODE = '22023';
  END IF;
  IF p.status = 'in_progress' AND NOT public.hospital_can(p.business_id, 'doctor') THEN
    RAISE EXCEPTION 'Only a doctor can stop a procedure in progress.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.hospital_procedures
     SET status = 'cancelled', cancelled_at = now(), cancelled_by_name = public.hospital_me(p.business_id) ->> 'name',
         cancel_reason = public.hospital_text(p_reason, 'The reason', 500, true)
   WHERE id = p.id
  RETURNING * INTO p;
  PERFORM public.hospital_procedure_event(p, 'cancelled', v_old, 'cancelled', p.cancel_reason);
  RETURN public.hospital_procedure_json(p.id, public.hospital_can(p.business_id, 'triage', 'doctor'));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_cancel_procedure(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_cancel_procedure(uuid, text) TO authenticated, service_role;

-- Post-procedure observations (labelled values), once the procedure has started.
CREATE OR REPLACE FUNCTION public.hospital_record_procedure_observations(p_procedure_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p     public.hospital_procedures%ROWTYPE := public.hospital_procedure_for(p_procedure_id, ARRAY['doctor', 'triage'], 'nursing or a doctor');
  v_d   jsonb := coalesce(p_details, '{}'::jsonb);
  v_at  timestamptz;
  x     jsonb;
  v_me  jsonb := public.hospital_me(p.business_id);
  n     int := 0;
BEGIN
  IF p.status NOT IN ('in_progress', 'completed') THEN
    RAISE EXCEPTION 'Post-procedure observations are recorded once the procedure has started.' USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_at := coalesce(nullif(v_d ->> 'observed_at', '')::timestamptz, now());
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'The time is not a valid date and time.' USING ERRCODE = '22023';
  END;
  IF v_at > now() + interval '5 minutes' OR v_at < p.started_at - interval '5 minutes' THEN
    RAISE EXCEPTION 'Observations are recorded between the start of the procedure and now.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(v_d -> 'items') <> 'array' OR jsonb_array_length(v_d -> 'items') NOT BETWEEN 1 AND 40 THEN
    RAISE EXCEPTION 'Record 1 to 40 observations.' USING ERRCODE = '22023';
  END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(v_d -> 'items') LOOP
    IF coalesce(x ->> 'code', '') !~ '^[a-z0-9_]{1,30}$' THEN
      RAISE EXCEPTION 'Each observation has a code (a-z, 0-9, _).' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.hospital_procedure_observations (procedure_id, business_id, patient_id, observed_at, code, label, value, unit, note,
                                                        recorded_by_id, recorded_by_name, recorded_role)
    VALUES (p.id, p.business_id, p.patient_id, v_at, x ->> 'code', public.hospital_text(x ->> 'label', 'Each observation''s label', 60, true),
            public.hospital_text(x ->> 'value', 'Each observation''s value', 40, true), public.hospital_text(x ->> 'unit', 'A unit', 20),
            public.hospital_text(v_d ->> 'note', 'The note', 500), auth.uid(), coalesce(v_me ->> 'name', 'Staff'), v_me ->> 'role');
    n := n + 1;
  END LOOP;
  PERFORM public.hospital_procedure_event(p, 'observed', p.status, p.status, n || ' observations');
  RETURN public.hospital_procedure_json(p.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_record_procedure_observations(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_record_procedure_observations(uuid, jsonb) TO authenticated, service_role;

-- The procedures of a hospital (optionally by status or visit), in scope. Reception sees the schedule, not the clinical
-- parts.
CREATE OR REPLACE FUNCTION public.hospital_procedures_list(p_business_id uuid, p_filter jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_f      jsonb := coalesce(p_filter, '{}'::jsonb);
  v_clin   boolean := public.hospital_can(p_business_id, 'triage', 'doctor');
  v_status text := nullif(v_f ->> 'status', '');
  v_enc    uuid := public.hospital_uuid_or_null(v_f ->> 'encounter_id');
  v_adm    uuid := public.hospital_uuid_or_null(v_f ->> 'admission_id');
BEGIN
  IF NOT public.hospital_ext_can(p_business_id, 'procedures', 'reception', 'triage', 'doctor') THEN
    RAISE EXCEPTION 'Only reception, nursing or a doctor of this hospital, with procedures on, can see its procedures.' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(public.hospital_procedure_json(p.id, v_clin)
                     ORDER BY CASE p.status WHEN 'in_progress' THEN 0 WHEN 'scheduled' THEN 1 WHEN 'requested' THEN 2 ELSE 3 END,
                              p.scheduled_start NULLS LAST, p.requested_at DESC)
      FROM (SELECT x.* FROM public.hospital_procedures x
             WHERE x.business_id = p_business_id
               AND (v_status IS NULL OR x.status = v_status OR (v_status = 'open' AND x.status IN ('requested', 'scheduled', 'in_progress')))
               AND (v_enc IS NULL OR x.patient_id = v_enc)
               AND (v_adm IS NULL OR x.patient_id = ANY (public.hospital_stay_encounters(v_adm)))
               AND (v_status IS NOT NULL OR v_enc IS NOT NULL OR v_adm IS NOT NULL OR x.status IN ('requested', 'scheduled', 'in_progress')
                    OR x.updated_at > now() - interval '7 days')
               AND public.hospital_visit_in_scope(x.patient_id)
             ORDER BY x.requested_at DESC LIMIT 300) p), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_procedures_list(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_procedures_list(uuid, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_procedure(p_procedure_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p public.hospital_procedures%ROWTYPE;
BEGIN
  SELECT * INTO p FROM public.hospital_procedures WHERE id = p_procedure_id;
  IF NOT FOUND OR NOT public.hospital_ext_can(p.business_id, 'procedures', 'reception', 'triage', 'doctor') OR NOT public.hospital_visit_in_scope(p.patient_id) THEN
    RAISE EXCEPTION 'You cannot see this procedure.' USING ERRCODE = '42501';
  END IF;
  PERFORM public.hospital_audit(p.business_id, 'view', 'procedure', p.id::text, p.client_id, '{}'::jsonb);
  RETURN public.hospital_procedure_json(p.id, public.hospital_can(p.business_id, 'triage', 'doctor'))
         || jsonb_build_object('checklist', CASE WHEN public.hospital_can(p.business_id, 'triage', 'doctor')
                                                 THEN (SELECT to_jsonb(c) - 'definition' || jsonb_build_object('items', c.definition -> 'items')
                                                         FROM public.hospital_procedure_checklist(p.business_id) c WHERE c.id IS NOT NULL) END);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_procedure(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_procedure(uuid) TO authenticated, service_role;

-- ── 8. Referrals ────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.hospital_referrals (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  client_id           uuid NOT NULL REFERENCES public.clients(id),
  patient_id          uuid NOT NULL REFERENCES public.encounters(id),
  admission_id        uuid REFERENCES public.hospital_admissions(id),
  consultation_id     uuid REFERENCES public.consultations(id),
  destination_kind    text NOT NULL CHECK (destination_kind IN ('internal', 'external')),
  destination_unit_id uuid REFERENCES public.hospital_units(id),
  destination_name    text CHECK (destination_name IS NULL OR length(destination_name) <= 200),
  reason              text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 1000),
  clinical_summary    text CHECK (clinical_summary IS NULL OR length(clinical_summary) <= 4000),
  urgency             text NOT NULL DEFAULT 'routine' CHECK (urgency IN ('routine', 'urgent', 'emergency')),
  status              text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'acknowledged', 'accepted', 'declined', 'completed', 'cancelled')),
  created_by_id       uuid,
  created_by_name     text NOT NULL,
  created_role        text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  acknowledged_at     timestamptz,
  acknowledged_by_name text,
  acknowledgement_note text CHECK (acknowledgement_note IS NULL OR length(acknowledgement_note) <= 1000),
  responded_at        timestamptz,
  responded_by_name   text,
  response_note       text CHECK (response_note IS NULL OR length(response_note) <= 1000),
  outcome             text CHECK (outcome IS NULL OR length(outcome) <= 2000),
  outcome_at          timestamptz,
  outcome_by_name     text,
  cancelled_at        timestamptz,
  cancelled_by_name   text,
  cancel_reason       text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 500),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hospital_referrals_destination CHECK (
    (destination_kind = 'internal' AND destination_unit_id IS NOT NULL)
    OR (destination_kind = 'external' AND nullif(btrim(coalesce(destination_name, '')), '') IS NOT NULL)),
  CONSTRAINT hospital_referrals_declined CHECK (status <> 'declined' OR nullif(btrim(coalesce(response_note, '')), '') IS NOT NULL),
  CONSTRAINT hospital_referrals_completed CHECK (status <> 'completed' OR outcome IS NOT NULL),
  CONSTRAINT hospital_referrals_cancelled CHECK (status <> 'cancelled' OR cancel_reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS hospital_referrals_business_idx ON public.hospital_referrals (business_id, status);
CREATE INDEX IF NOT EXISTS hospital_referrals_patient_idx ON public.hospital_referrals (patient_id);
CREATE INDEX IF NOT EXISTS hospital_referrals_destination_idx ON public.hospital_referrals (destination_unit_id) WHERE destination_unit_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.hospital_referral_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referral_id uuid NOT NULL REFERENCES public.hospital_referrals(id),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  patient_id  uuid NOT NULL REFERENCES public.encounters(id),
  event       text NOT NULL CHECK (event IN ('sent', 'acknowledged', 'accepted', 'declined', 'completed', 'cancelled')),
  note        text CHECK (note IS NULL OR length(note) <= 2000),
  by_id       uuid,
  by_name     text NOT NULL,
  by_role     text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hospital_referral_events_referral_idx ON public.hospital_referral_events (referral_id, created_at);

-- A referral's patient, origin, destination and reason never change; a closed referral never changes.
CREATE OR REPLACE FUNCTION public.hospital_referrals_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NEW.business_id IS DISTINCT FROM OLD.business_id OR NEW.patient_id IS DISTINCT FROM OLD.patient_id OR NEW.client_id IS DISTINCT FROM OLD.client_id
     OR NEW.destination_kind IS DISTINCT FROM OLD.destination_kind OR NEW.destination_unit_id IS DISTINCT FROM OLD.destination_unit_id
     OR NEW.destination_name IS DISTINCT FROM OLD.destination_name OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.clinical_summary IS DISTINCT FROM OLD.clinical_summary OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id OR OLD.status IN ('declined', 'completed', 'cancelled') THEN
    RAISE EXCEPTION 'A referral''s patient, destination and reason, and a closed referral, cannot be changed.' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_referrals_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_referrals_guard ON public.hospital_referrals;
CREATE TRIGGER hospital_referrals_guard BEFORE UPDATE ON public.hospital_referrals FOR EACH ROW EXECUTE FUNCTION public.hospital_referrals_guard();

CREATE OR REPLACE FUNCTION public.hospital_referral_event(p_ref public.hospital_referrals, p_event text, p_note text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_me jsonb := public.hospital_me(p_ref.business_id);
BEGIN
  INSERT INTO public.hospital_referral_events (referral_id, business_id, patient_id, event, note, by_id, by_name, by_role)
  VALUES (p_ref.id, p_ref.business_id, p_ref.patient_id, p_event, left(p_note, 2000), auth.uid(), coalesce(v_me ->> 'name', 'CareHub'), v_me ->> 'role');
  PERFORM public.hospital_audit(p_ref.business_id,
                                CASE p_event WHEN 'sent' THEN 'refer' WHEN 'acknowledged' THEN 'acknowledge' WHEN 'accepted' THEN 'accept'
                                             WHEN 'declined' THEN 'decline' WHEN 'completed' THEN 'outcome' ELSE 'cancel' END,
                                'referral', p_ref.id::text, p_ref.client_id, jsonb_build_object('kind', p_ref.destination_kind));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_referral_event(public.hospital_referrals, text, text) FROM PUBLIC, anon, authenticated;

-- Who the caller is to a referral: the referring side (a doctor, or reception for an external referral, with the visit
-- in scope) or the receiving side (an internal referral's destination doctors, in scope of that unit). Internal.
CREATE OR REPLACE FUNCTION public.hospital_referral_sides(p_ref public.hospital_referrals, OUT referring boolean, OUT receiving boolean, OUT clinical boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  referring := public.hospital_ext_can(p_ref.business_id, 'referrals', 'doctor')
               AND public.hospital_visit_in_scope(p_ref.patient_id);
  IF NOT referring AND p_ref.destination_kind = 'external' THEN
    referring := public.hospital_ext_can(p_ref.business_id, 'referrals', 'reception') AND public.hospital_visit_in_scope(p_ref.patient_id);
  END IF;
  receiving := p_ref.destination_kind = 'internal' AND public.hospital_ext_can(p_ref.business_id, 'referrals', 'doctor')
               AND public.hospital_unit_in_scope(p_ref.business_id, p_ref.destination_unit_id);
  clinical := public.hospital_can(p_ref.business_id, 'doctor') AND (referring OR receiving);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_referral_sides(public.hospital_referrals) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_referral_json(p_referral_id uuid, p_clinical boolean)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RETURN (
    SELECT jsonb_build_object(
             'id', r.id, 'status', r.status, 'urgency', r.urgency, 'destination_kind', r.destination_kind,
             'destination_unit_id', r.destination_unit_id,
             'destination', coalesce(public.hospital_unit_name(r.destination_unit_id), r.destination_name),
             'client_id', r.client_id, 'patient_name', c.full_name, 'encounter_id', r.patient_id, 'reg_no', e.reg_no,
             'admission_id', r.admission_id, 'from_consultation', r.consultation_id IS NOT NULL,
             'created_by_name', r.created_by_name, 'created_at', r.created_at,
             'acknowledged_at', r.acknowledged_at, 'acknowledged_by_name', r.acknowledged_by_name,
             'responded_at', r.responded_at, 'responded_by_name', r.responded_by_name,
             'outcome_at', r.outcome_at, 'outcome_by_name', r.outcome_by_name,
             'cancelled_at', r.cancelled_at, 'cancelled_by_name', r.cancelled_by_name, 'cancel_reason', r.cancel_reason,
             'events', coalesce((SELECT jsonb_agg(jsonb_build_object('event', v.event, 'by', v.by_name, 'role', v.by_role, 'at', v.created_at,
                                                                     'note', CASE WHEN p_clinical THEN v.note END) ORDER BY v.created_at)
                                   FROM public.hospital_referral_events v WHERE v.referral_id = r.id), '[]'::jsonb))
           || CASE WHEN p_clinical THEN jsonb_build_object('reason', r.reason, 'clinical_summary', r.clinical_summary,
                                                           'acknowledgement_note', r.acknowledgement_note, 'response_note', r.response_note,
                                                           'outcome', r.outcome)
                   ELSE '{}'::jsonb END
      FROM public.hospital_referrals r
      JOIN public.clients c ON c.id = r.client_id
      JOIN public.encounters e ON e.id = r.patient_id
     WHERE r.id = p_referral_id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_referral_json(uuid, boolean) FROM PUBLIC, anon, authenticated;

-- A doctor refers a patient on an open visit, to a unit of this hospital or to a named destination elsewhere.
CREATE OR REPLACE FUNCTION public.hospital_create_referral(p_encounter_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  e      public.encounters%ROWTYPE;
  v_d    jsonb := coalesce(p_details, '{}'::jsonb);
  v_kind text := v_d ->> 'destination_kind';
  v_unit uuid := public.hospital_uuid_or_null(v_d ->> 'destination_unit_id');
  v_urg  text := coalesce(nullif(btrim(v_d ->> 'urgency'), ''), 'routine');
  v_me   jsonb;
  r      public.hospital_referrals%ROWTYPE;
BEGIN
  SELECT * INTO e FROM public.encounters WHERE id = p_encounter_id;
  IF NOT FOUND OR NOT public.hospital_ext_can(e.business_id, 'referrals', 'doctor') OR NOT public.hospital_visit_in_scope(e.id) THEN
    RAISE EXCEPTION 'Only a doctor of this hospital, with referrals on, can refer this patient.' USING ERRCODE = '42501';
  END IF;
  IF e.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'A referral is made from an open visit.' USING ERRCODE = '22023';
  END IF;
  IF coalesce(v_kind, '') NOT IN ('internal', 'external') THEN
    RAISE EXCEPTION 'Refer within this hospital or to another facility.' USING ERRCODE = '22023';
  END IF;
  IF v_kind = 'internal' AND (v_unit IS NULL OR NOT EXISTS (SELECT 1 FROM public.hospital_units u WHERE u.id = v_unit AND u.business_id = e.business_id
                                                             AND u.active AND u.kind IN ('department', 'unit', 'service_point', 'ward'))) THEN
    RAISE EXCEPTION 'Choose an active department or unit of this hospital.' USING ERRCODE = '22023';
  END IF;
  IF v_urg NOT IN ('routine', 'urgent', 'emergency') THEN
    RAISE EXCEPTION 'Urgency is routine, urgent or emergency.' USING ERRCODE = '22023';
  END IF;
  v_me := public.hospital_me(e.business_id);
  INSERT INTO public.hospital_referrals (business_id, client_id, patient_id, admission_id, destination_kind, destination_unit_id, destination_name,
                                         reason, clinical_summary, urgency, created_by_id, created_by_name, created_role)
  VALUES (e.business_id, e.client_id, e.id, public.hospital_admission_of_encounter(e.id), v_kind, CASE WHEN v_kind = 'internal' THEN v_unit END,
          public.hospital_text(v_d ->> 'destination_name', 'The destination', 200, v_kind = 'external'),
          public.hospital_text(v_d ->> 'reason', 'The reason for referral', 1000, true),
          public.hospital_text(v_d ->> 'clinical_summary', 'The clinical summary', 4000, true), v_urg,
          auth.uid(), coalesce(v_me ->> 'name', 'Staff'), v_me ->> 'role')
  RETURNING * INTO r;
  PERFORM public.hospital_referral_event(r, 'sent', NULL);
  PERFORM public.hospital_ext_thread(e.id, 'Referrals', 'Referred to ' || coalesce(public.hospital_unit_name(r.destination_unit_id), r.destination_name) || '.');
  RETURN public.hospital_referral_json(r.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_create_referral(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_create_referral(uuid, jsonb) TO authenticated, service_role;

-- One step of a referral: acknowledge, accept, decline (with a reason), complete (with the outcome) or cancel (with a
-- reason). Internal referrals are answered by the destination's doctors; for external ones the referring side
-- records what the other facility reports. Only the referring side cancels.
CREATE OR REPLACE FUNCTION public.hospital_referral_action(p_referral_id uuid, p_action text, p_note text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r     public.hospital_referrals%ROWTYPE;
  s     record;
  v_me  jsonb;
  v_who boolean;
  v_note text;
BEGIN
  SELECT * INTO r FROM public.hospital_referrals WHERE id = p_referral_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'You cannot act on this referral.' USING ERRCODE = '42501';
  END IF;
  s := public.hospital_referral_sides(r);
  IF p_action NOT IN ('acknowledge', 'accept', 'decline', 'complete', 'cancel') THEN
    RAISE EXCEPTION 'Acknowledge, accept, decline, complete or cancel.' USING ERRCODE = '22023';
  END IF;
  v_who := CASE WHEN p_action = 'cancel' THEN s.referring
                WHEN r.destination_kind = 'internal' THEN s.receiving
                ELSE s.referring END;
  IF NOT coalesce(v_who, false) THEN
    RAISE EXCEPTION '%', CASE WHEN p_action = 'cancel' THEN 'Only the referring side can cancel this referral.'
                              WHEN r.destination_kind = 'internal' THEN 'Only a doctor of the receiving unit can answer this referral.'
                              ELSE 'Only reception or a doctor of the referring side can record the other facility''s answer.' END
      USING ERRCODE = '42501';
  END IF;
  IF NOT (   (p_action = 'acknowledge' AND r.status = 'sent')
          OR (p_action IN ('accept', 'decline') AND r.status IN ('sent', 'acknowledged'))
          OR (p_action = 'complete' AND r.status = 'accepted')
          OR (p_action = 'cancel' AND r.status IN ('sent', 'acknowledged', 'accepted'))) THEN
    RAISE EXCEPTION 'This referral is %; it cannot be %.', r.status,
      CASE p_action WHEN 'acknowledge' THEN 'acknowledged' WHEN 'accept' THEN 'accepted' WHEN 'decline' THEN 'declined'
                    WHEN 'complete' THEN 'completed' ELSE 'cancelled' END USING ERRCODE = '22023';
  END IF;
  v_me := public.hospital_me(r.business_id);
  IF p_action = 'acknowledge' THEN
    v_note := public.hospital_text(p_note, 'The note', 1000);
    UPDATE public.hospital_referrals SET status = 'acknowledged', acknowledged_at = now(), acknowledged_by_name = v_me ->> 'name', acknowledgement_note = v_note
     WHERE id = r.id RETURNING * INTO r;
    PERFORM public.hospital_referral_event(r, 'acknowledged', v_note);
  ELSIF p_action IN ('accept', 'decline') THEN
    v_note := public.hospital_text(p_note, 'The reason', 1000, p_action = 'decline');
    UPDATE public.hospital_referrals
       SET status = CASE WHEN p_action = 'accept' THEN 'accepted' ELSE 'declined' END, responded_at = now(), responded_by_name = v_me ->> 'name',
           response_note = v_note, acknowledged_at = coalesce(acknowledged_at, now()), acknowledged_by_name = coalesce(acknowledged_by_name, v_me ->> 'name')
     WHERE id = r.id RETURNING * INTO r;
    PERFORM public.hospital_referral_event(r, CASE WHEN p_action = 'accept' THEN 'accepted' ELSE 'declined' END, v_note);
  ELSIF p_action = 'complete' THEN
    v_note := public.hospital_text(p_note, 'The outcome', 2000, true);
    UPDATE public.hospital_referrals SET status = 'completed', outcome = v_note, outcome_at = now(), outcome_by_name = v_me ->> 'name'
     WHERE id = r.id RETURNING * INTO r;
    PERFORM public.hospital_referral_event(r, 'completed', v_note);
  ELSE
    v_note := public.hospital_text(p_note, 'The reason', 500, true);
    UPDATE public.hospital_referrals SET status = 'cancelled', cancelled_at = now(), cancelled_by_name = v_me ->> 'name', cancel_reason = v_note
     WHERE id = r.id RETURNING * INTO r;
    PERFORM public.hospital_referral_event(r, 'cancelled', v_note);
  END IF;
  RETURN public.hospital_referral_json(r.id, s.clinical);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_referral_action(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_referral_action(uuid, text, text) TO authenticated, service_role;

-- Referrals the caller is part of: sent (referring side) and received (internal destination in scope).
CREATE OR REPLACE FUNCTION public.hospital_referrals_list(p_business_id uuid, p_filter jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_f      jsonb := coalesce(p_filter, '{}'::jsonb);
  v_box    text := coalesce(nullif(v_f ->> 'box', ''), 'all');
  v_status text := nullif(v_f ->> 'status', '');
  v_enc    uuid := public.hospital_uuid_or_null(v_f ->> 'encounter_id');
BEGIN
  IF NOT public.hospital_ext_can(p_business_id, 'referrals', 'reception', 'doctor') THEN
    RAISE EXCEPTION 'Only reception or a doctor of this hospital, with referrals on, can see its referrals.' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(public.hospital_referral_json(x.id, x.clinical) || jsonb_build_object('referring', x.referring, 'receiving', x.receiving)
                     ORDER BY CASE x.urgency WHEN 'emergency' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END, x.created_at DESC)
      FROM (SELECT r.id, r.urgency, r.created_at, (public.hospital_referral_sides(r)).*
              FROM public.hospital_referrals r
             WHERE r.business_id = p_business_id
               AND (v_status IS NULL OR r.status = v_status OR (v_status = 'open' AND r.status IN ('sent', 'acknowledged', 'accepted')))
               AND (v_enc IS NULL OR r.patient_id = v_enc)
             ORDER BY r.created_at DESC LIMIT 500) x
     WHERE (v_box = 'all' AND (x.referring OR x.receiving)) OR (v_box = 'outgoing' AND x.referring) OR (v_box = 'incoming' AND x.receiving)), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_referrals_list(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_referrals_list(uuid, jsonb) TO authenticated, service_role;

-- ── 9. A signed consultation that admits or refers starts the request (only where the service is on) ───────────

CREATE OR REPLACE FUNCTION public.consultations_extended_services()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  e      public.encounters%ROWTYPE;
  v_sum  text;
  v_dest text;
  v_id   uuid;
BEGIN
  SELECT * INTO e FROM public.encounters WHERE id = NEW.patient_id;
  IF NOT FOUND OR e.client_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = e.business_id AND b.business_type = 'hospital') THEN
    RETURN NULL;
  END IF;
  IF NEW.disposition = 'Admit' AND public.hospital_service_enabled(e.business_id, 'inpatient') AND e.encounter_type <> 'inpatient'
     AND NOT EXISTS (SELECT 1 FROM public.hospital_admissions a WHERE a.business_id = e.business_id AND a.client_id = e.client_id
                                                               AND a.status IN ('requested', 'admitted')) THEN
    PERFORM public.hospital_admission_insert(e,
      left(coalesce(nullif(btrim(NEW.assessment), ''), nullif(btrim(NEW.primary_diagnosis), ''), 'Admission requested at consultation'), 1000),
      'routine', NULL, left(nullif(btrim(NEW.ward), ''), 120), NEW.id, coalesce(NEW.signed_by_name, NEW.doctor_name), 'Doctor');
  ELSIF NEW.disposition = 'Refer to Specialist' AND public.hospital_service_enabled(e.business_id, 'referrals') THEN
    v_dest := left(nullif(btrim(NEW.referral_dest), ''), 200);
    IF v_dest IS NULL THEN
      RETURN NULL;
    END IF;
    v_sum := left(nullif(concat_ws(E'\n', nullif('Presenting complaint: ' || nullif(btrim(NEW.presenting_complaint), ''), ''),
                                          nullif('Assessment: ' || nullif(btrim(NEW.assessment), ''), ''),
                                          nullif('Plan: ' || nullif(btrim(NEW.management_plan), ''), '')), ''), 4000);
    INSERT INTO public.hospital_referrals (business_id, client_id, patient_id, admission_id, consultation_id, destination_kind, destination_name,
                                           reason, clinical_summary, urgency, created_by_id, created_by_name, created_role)
    VALUES (e.business_id, e.client_id, e.id, public.hospital_admission_of_encounter(e.id), NEW.id, 'external', v_dest,
            left(coalesce(nullif(btrim(NEW.referral_reason), ''), 'Referral from consultation'), 1000), v_sum, 'routine',
            auth.uid(), coalesce(NEW.signed_by_name, NEW.doctor_name, 'Doctor'), 'Doctor')
    RETURNING id INTO v_id;
    PERFORM public.hospital_referral_event(r, 'sent', NULL) FROM public.hospital_referrals r WHERE r.id = v_id;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.consultations_extended_services() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS consultations_extended_services ON public.consultations;
CREATE TRIGGER consultations_extended_services AFTER INSERT ON public.consultations
  FOR EACH ROW WHEN (NEW.signed_at IS NOT NULL AND NEW.disposition IN ('Admit', 'Refer to Specialist'))
  EXECUTE FUNCTION public.consultations_extended_services();

-- ── 10. Chronic disease registers, entries, care gaps, recalls ──────────────

CREATE TABLE IF NOT EXISTS public.hospital_register_enrolments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  client_id         uuid NOT NULL REFERENCES public.clients(id),
  register_key      text NOT NULL CHECK (register_key ~ '^register\.[a-z0-9][a-z0-9_.-]{0,70}$'),
  config_version_id uuid NOT NULL REFERENCES public.hospital_config_versions(id),
  unit_id           uuid REFERENCES public.hospital_units(id),
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  note              text CHECK (note IS NULL OR length(note) <= 500),
  enrolled_at       timestamptz NOT NULL DEFAULT now(),
  enrolled_by_id    uuid,
  enrolled_by_name  text NOT NULL,
  enrolled_role     text,
  ended_at          timestamptz,
  ended_by_name     text,
  end_reason        text CHECK (end_reason IS NULL OR length(end_reason) <= 500),
  CONSTRAINT hospital_register_enrolments_ended CHECK ((status = 'ended') = (ended_at IS NOT NULL AND end_reason IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS hospital_register_enrolments_one_active ON public.hospital_register_enrolments (business_id, client_id, register_key)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS hospital_register_enrolments_register_idx ON public.hospital_register_enrolments (business_id, register_key, status);
CREATE INDEX IF NOT EXISTS hospital_register_enrolments_client_idx ON public.hospital_register_enrolments (client_id);

CREATE TABLE IF NOT EXISTS public.hospital_register_entries (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enrolment_id      uuid NOT NULL REFERENCES public.hospital_register_enrolments(id),
  business_id       uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  client_id         uuid NOT NULL REFERENCES public.clients(id),
  encounter_id      uuid REFERENCES public.encounters(id),
  kind              text NOT NULL CHECK (kind IN ('review', 'measure', 'screening', 'immunisation', 'education')),
  item_code         text CHECK (item_code IS NULL OR item_code ~ '^[a-z0-9_]{1,30}$'),
  item_label        text CHECK (item_label IS NULL OR length(item_label) <= 80),
  value             text CHECK (value IS NULL OR length(value) <= 100),
  unit              text CHECK (unit IS NULL OR length(unit) <= 20),
  note              text CHECK (note IS NULL OR length(note) <= 1000),
  performed_at      timestamptz NOT NULL,
  config_version_id uuid REFERENCES public.hospital_config_versions(id),
  recorded_by_id    uuid,
  recorded_by_name  text NOT NULL,
  recorded_role     text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hospital_register_entries_item CHECK ((kind = 'review') = (item_code IS NULL)),
  CONSTRAINT hospital_register_entries_content CHECK (value IS NOT NULL OR note IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS hospital_register_entries_enrolment_idx ON public.hospital_register_entries (enrolment_id, kind, item_code, performed_at);

CREATE TABLE IF NOT EXISTS public.hospital_register_entry_voids (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id       uuid NOT NULL UNIQUE REFERENCES public.hospital_register_entries(id),
  business_id    uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  reason         text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 500),
  voided_by_id   uuid,
  voided_by_name text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.hospital_recalls (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  client_id       uuid NOT NULL REFERENCES public.clients(id),
  enrolment_id    uuid NOT NULL REFERENCES public.hospital_register_enrolments(id),
  kind            text NOT NULL CHECK (kind IN ('review', 'measure', 'screening', 'immunisation', 'education')),
  item_code       text NOT NULL DEFAULT '',
  item_label      text NOT NULL CHECK (length(item_label) <= 80),
  due_date        date NOT NULL,
  status          text NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'booked', 'done', 'cancelled')),
  appointment_id  uuid REFERENCES public.appointments(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by_name text NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz,
  closed_by_name  text,
  close_reason    text CHECK (close_reason IS NULL OR length(close_reason) <= 500),
  CONSTRAINT hospital_recalls_cancelled CHECK (status <> 'cancelled' OR close_reason IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS hospital_recalls_open_once ON public.hospital_recalls (enrolment_id, kind, item_code) WHERE status IN ('due', 'booked');
CREATE INDEX IF NOT EXISTS hospital_recalls_business_idx ON public.hospital_recalls (business_id, status, due_date);

-- A closed enrolment or recall never changes; an enrolment's patient and register never change.
CREATE OR REPLACE FUNCTION public.hospital_registers_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_TABLE_NAME = 'hospital_register_enrolments' THEN
    IF OLD.status = 'ended' OR NEW.client_id IS DISTINCT FROM OLD.client_id OR NEW.business_id IS DISTINCT FROM OLD.business_id
       OR NEW.register_key IS DISTINCT FROM OLD.register_key OR NEW.enrolled_at IS DISTINCT FROM OLD.enrolled_at THEN
      RAISE EXCEPTION 'An enrolment''s patient and register, and an ended enrolment, cannot be changed.' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF OLD.status IN ('done', 'cancelled') OR NEW.client_id IS DISTINCT FROM OLD.client_id OR NEW.enrolment_id IS DISTINCT FROM OLD.enrolment_id
       OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.item_code IS DISTINCT FROM OLD.item_code THEN
      RAISE EXCEPTION 'A recall''s patient and item, and a closed recall, cannot be changed.' USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_registers_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_registers_guard ON public.hospital_register_enrolments;
CREATE TRIGGER hospital_registers_guard BEFORE UPDATE ON public.hospital_register_enrolments FOR EACH ROW EXECUTE FUNCTION public.hospital_registers_guard();
DROP TRIGGER IF EXISTS hospital_registers_guard ON public.hospital_recalls;
CREATE TRIGGER hospital_registers_guard BEFORE UPDATE ON public.hospital_recalls FOR EACH ROW EXECUTE FUNCTION public.hospital_registers_guard();

-- The register's active definition. Internal.
CREATE OR REPLACE FUNCTION public.hospital_register_active(p_business_id uuid, p_register_key text)
RETURNS public.hospital_config_versions
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT * FROM public.hospital_active_config(p_business_id, 'template', p_register_key)
$$;
REVOKE ALL ON FUNCTION public.hospital_register_active(uuid, text) FROM PUBLIC, anon, authenticated;

-- The items of a register definition, flattened: kind, code, label, unit, interval. Reviews are one item with no
-- code. Internal.
CREATE OR REPLACE FUNCTION public.hospital_register_items(p_def jsonb)
RETURNS TABLE (kind text, item_code text, item_label text, unit text, interval_days int)
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT 'review', NULL::text, 'Review', NULL::text, CASE WHEN jsonb_typeof(p_def -> 'review_interval_days') = 'number' THEN (p_def ->> 'review_interval_days')::int END
   WHERE jsonb_typeof(p_def -> 'review_interval_days') = 'number'
  UNION ALL
  SELECT k.kind, x ->> 'code', x ->> 'label', nullif(x ->> 'unit', ''),
         CASE WHEN jsonb_typeof(x -> 'interval_days') = 'number' THEN (x ->> 'interval_days')::int END
    FROM (VALUES ('measure', 'measures'), ('screening', 'screenings'), ('immunisation', 'immunisations'), ('education', 'education')) k(kind, field)
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p_def -> k.field) = 'array' THEN p_def -> k.field ELSE '[]'::jsonb END) x
$$;
REVOKE ALL ON FUNCTION public.hospital_register_items(jsonb) FROM PUBLIC, anon, authenticated;

-- The care gaps of an active enrolment, from the register's active definition and the entries (voided ones ignored):
-- an item with an interval is due that many days after its last entry (or at enrolment if never recorded);
-- immunisations and education with no interval are due once. Items with no interval and no once-only rule are never
-- gaps. Internal.
CREATE OR REPLACE FUNCTION public.hospital_register_gaps_of(p_enrolment_id uuid)
RETURNS TABLE (kind text, item_code text, item_label text, last_at timestamptz, due_on date)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  en    public.hospital_register_enrolments%ROWTYPE;
  v_cfg public.hospital_config_versions;
  v_day date := (now() AT TIME ZONE 'Africa/Lagos')::date;
BEGIN
  SELECT * INTO en FROM public.hospital_register_enrolments WHERE id = p_enrolment_id;
  IF NOT FOUND OR en.status <> 'active' THEN
    RETURN;
  END IF;
  v_cfg := public.hospital_register_active(en.business_id, en.register_key);
  IF v_cfg.id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT i.kind, i.item_code, i.item_label, l.last_at,
           CASE WHEN i.interval_days IS NOT NULL THEN coalesce((l.last_at AT TIME ZONE 'Africa/Lagos')::date, (en.enrolled_at AT TIME ZONE 'Africa/Lagos')::date)
                                                     + CASE WHEN l.last_at IS NULL THEN 0 ELSE i.interval_days END
                ELSE (en.enrolled_at AT TIME ZONE 'Africa/Lagos')::date END
      FROM public.hospital_register_items(v_cfg.definition) i
      CROSS JOIN LATERAL (
        SELECT max(x.performed_at) AS last_at FROM public.hospital_register_entries x
         WHERE x.enrolment_id = en.id AND x.kind = i.kind AND x.item_code IS NOT DISTINCT FROM i.item_code
           AND NOT EXISTS (SELECT 1 FROM public.hospital_register_entry_voids v WHERE v.entry_id = x.id)) l
     WHERE (i.interval_days IS NOT NULL
            AND coalesce((l.last_at AT TIME ZONE 'Africa/Lagos')::date + i.interval_days, (en.enrolled_at AT TIME ZONE 'Africa/Lagos')::date) <= v_day)
        OR (i.interval_days IS NULL AND i.kind IN ('immunisation', 'education') AND l.last_at IS NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_register_gaps_of(uuid) FROM PUBLIC, anon, authenticated;

-- The hospital's active registers (key, name, version and definition), for reception, nursing and doctors.
CREATE OR REPLACE FUNCTION public.hospital_registers(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT public.hospital_ext_can(p_business_id, 'chronic_care', 'reception', 'triage', 'doctor') THEN
    RAISE EXCEPTION 'Only reception, nursing or a doctor of this hospital, with chronic care on, can see its registers.' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('key', v.config_key, 'name', v.definition ->> 'name', 'description', v.definition ->> 'description',
                                        'version', v.version, 'version_id', v.id, 'definition', v.definition,
                                        'active_enrolments', (SELECT count(*) FROM public.hospital_register_enrolments e
                                                               WHERE e.business_id = p_business_id AND e.register_key = v.config_key AND e.status = 'active'))
                     ORDER BY v.definition ->> 'name')
      FROM public.hospital_config_versions v
     WHERE v.business_id = p_business_id AND v.config_type = 'template' AND v.config_key LIKE 'register.%' AND v.status = 'active'), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_registers(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_registers(uuid) TO authenticated, service_role;

-- The enrolment, locked, for nursing or a doctor in scope of its department. Internal.
CREATE OR REPLACE FUNCTION public.hospital_enrolment_for(p_enrolment_id uuid)
RETURNS public.hospital_register_enrolments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  en public.hospital_register_enrolments%ROWTYPE;
BEGIN
  SELECT * INTO en FROM public.hospital_register_enrolments WHERE id = p_enrolment_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_ext_can(en.business_id, 'chronic_care', 'triage', 'doctor') OR NOT public.hospital_unit_in_scope(en.business_id, en.unit_id) THEN
    RAISE EXCEPTION 'Only nursing or a doctor of this hospital, with chronic care on, can change this register entry.' USING ERRCODE = '42501';
  END IF;
  RETURN en;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_enrolment_for(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_register_enrol(p_business_id uuid, p_client_id uuid, p_register_key text, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_d    jsonb := coalesce(p_details, '{}'::jsonb);
  v_unit uuid := public.hospital_uuid_or_null(v_d ->> 'unit_id');
  v_cfg  public.hospital_config_versions;
  v_me   jsonb;
  v_id   uuid;
BEGIN
  IF NOT public.hospital_ext_can(p_business_id, 'chronic_care', 'triage', 'doctor') THEN
    RAISE EXCEPTION 'Only nursing or a doctor of this hospital, with chronic care on, can enrol patients.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = p_client_id AND c.business_id = p_business_id AND c.merged_into_client_id IS NULL) THEN
    RAISE EXCEPTION 'That patient is not a patient of this hospital.' USING ERRCODE = '42501';
  END IF;
  v_cfg := public.hospital_register_active(p_business_id, p_register_key);
  IF p_register_key NOT LIKE 'register.%' OR v_cfg.id IS NULL THEN
    RAISE EXCEPTION 'Choose an active register of this hospital.' USING ERRCODE = '22023';
  END IF;
  IF (v_d ->> 'unit_id') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hospital_units u WHERE u.id = v_unit AND u.business_id = p_business_id AND u.active
                                                                                         AND u.kind IN ('department', 'unit', 'service_point')) THEN
    RAISE EXCEPTION 'Choose an active department or unit of this hospital.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.hospital_unit_in_scope(p_business_id, v_unit) THEN
    RAISE EXCEPTION 'That department is outside your assigned units.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.hospital_register_enrolments e WHERE e.business_id = p_business_id AND e.client_id = p_client_id
                                                                   AND e.register_key = p_register_key AND e.status = 'active') THEN
    RAISE EXCEPTION 'The patient is already on this register.' USING ERRCODE = '23505';
  END IF;
  v_me := public.hospital_me(p_business_id);
  INSERT INTO public.hospital_register_enrolments (business_id, client_id, register_key, config_version_id, unit_id, note, enrolled_by_id, enrolled_by_name, enrolled_role)
  VALUES (p_business_id, p_client_id, p_register_key, v_cfg.id, v_unit, public.hospital_text(v_d ->> 'note', 'The note', 500),
          auth.uid(), coalesce(v_me ->> 'name', 'Staff'), v_me ->> 'role')
  RETURNING id INTO v_id;
  PERFORM public.hospital_audit(p_business_id, 'enrol', 'register', p_register_key, p_client_id, jsonb_build_object('enrolment_id', v_id));
  RETURN public.hospital_register_patient(p_business_id, p_client_id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_register_enrol(uuid, uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_register_enrol(uuid, uuid, text, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_register_end(p_enrolment_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  en public.hospital_register_enrolments%ROWTYPE := public.hospital_enrolment_for(p_enrolment_id);
  v_me jsonb := public.hospital_me(en.business_id);
BEGIN
  IF en.status <> 'active' THEN
    RAISE EXCEPTION 'This enrolment has already ended.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.hospital_register_enrolments
     SET status = 'ended', ended_at = now(), ended_by_name = coalesce(v_me ->> 'name', 'Staff'), end_reason = public.hospital_text(p_reason, 'The reason', 500, true)
   WHERE id = en.id;
  UPDATE public.hospital_recalls SET status = 'cancelled', closed_at = now(), closed_by_name = coalesce(v_me ->> 'name', 'Staff'),
                                     close_reason = 'Enrolment ended'
   WHERE enrolment_id = en.id AND status IN ('due', 'booked');
  PERFORM public.hospital_audit(en.business_id, 'edit', 'register', en.register_key, en.client_id, jsonb_build_object('enrolment_id', en.id, 'ended', true));
  RETURN public.hospital_register_patient(en.business_id, en.client_id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_register_end(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_register_end(uuid, text) TO authenticated, service_role;

-- Record a review, measure, screening, immunisation or education entry: an item of the register's active definition.
-- Closes the matching open recall.
CREATE OR REPLACE FUNCTION public.hospital_register_record(p_enrolment_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  en     public.hospital_register_enrolments%ROWTYPE := public.hospital_enrolment_for(p_enrolment_id);
  v_d    jsonb := coalesce(p_details, '{}'::jsonb);
  v_kind text := v_d ->> 'kind';
  v_code text := nullif(btrim(coalesce(v_d ->> 'item_code', '')), '');
  v_cfg  public.hospital_config_versions;
  v_item record;
  v_at   timestamptz;
  v_enc  uuid := public.hospital_uuid_or_null(v_d ->> 'encounter_id');
  v_me   jsonb := public.hospital_me(en.business_id);
  v_val  text;
  v_note text;
  v_id   uuid;
BEGIN
  IF en.status <> 'active' THEN
    RAISE EXCEPTION 'This enrolment has ended.' USING ERRCODE = '22023';
  END IF;
  IF coalesce(v_kind, '') NOT IN ('review', 'measure', 'screening', 'immunisation', 'education') THEN
    RAISE EXCEPTION 'Record a review, a measure, a screening, an immunisation or education.' USING ERRCODE = '22023';
  END IF;
  v_cfg := public.hospital_register_active(en.business_id, en.register_key);
  IF v_cfg.id IS NULL THEN
    RAISE EXCEPTION 'This register is no longer active.' USING ERRCODE = '22023';
  END IF;
  IF v_kind = 'review' THEN
    v_code := NULL;
  ELSE
    SELECT * INTO v_item FROM public.hospital_register_items(v_cfg.definition) i WHERE i.kind = v_kind AND i.item_code = v_code;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That is not an item of this register.' USING ERRCODE = '22023';
    END IF;
  END IF;
  BEGIN
    v_at := coalesce(nullif(v_d ->> 'performed_at', '')::timestamptz, now());
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'The time is not a valid date and time.' USING ERRCODE = '22023';
  END;
  IF v_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'An entry cannot be in the future.' USING ERRCODE = '22023';
  END IF;
  IF (v_d ->> 'encounter_id') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.encounters e WHERE e.id = v_enc AND e.client_id = en.client_id
                                                                                         AND e.business_id = en.business_id) THEN
    RAISE EXCEPTION 'That visit is not this patient''s.' USING ERRCODE = '22023';
  END IF;
  v_val := public.hospital_text(v_d ->> 'value', 'The value', 100, v_kind = 'measure');
  v_note := public.hospital_text(v_d ->> 'note', 'The note', 1000, v_kind = 'review');
  IF v_val IS NULL AND v_note IS NULL THEN
    RAISE EXCEPTION 'Record a value or a note.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.hospital_register_entries (enrolment_id, business_id, client_id, encounter_id, kind, item_code, item_label, value, unit, note,
                                                performed_at, config_version_id, recorded_by_id, recorded_by_name, recorded_role)
  VALUES (en.id, en.business_id, en.client_id, v_enc, v_kind, v_code, CASE WHEN v_kind = 'review' THEN 'Review' ELSE v_item.item_label END, v_val,
          coalesce(public.hospital_text(v_d ->> 'unit', 'The unit', 20), CASE WHEN v_kind <> 'review' THEN v_item.unit END), v_note, v_at, v_cfg.id,
          auth.uid(), coalesce(v_me ->> 'name', 'Staff'), v_me ->> 'role')
  RETURNING id INTO v_id;
  UPDATE public.hospital_recalls SET status = 'done', closed_at = now(), closed_by_name = coalesce(v_me ->> 'name', 'Staff')
   WHERE enrolment_id = en.id AND kind = v_kind AND item_code = coalesce(v_code, '') AND status IN ('due', 'booked');
  PERFORM public.hospital_audit(en.business_id, 'record', 'register_entry', v_id::text, en.client_id, jsonb_build_object('kind', v_kind));
  RETURN public.hospital_register_patient(en.business_id, en.client_id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_register_record(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_register_record(uuid, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_register_void_entry(p_entry_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  x  public.hospital_register_entries%ROWTYPE;
  en public.hospital_register_enrolments%ROWTYPE;
BEGIN
  SELECT * INTO x FROM public.hospital_register_entries WHERE id = p_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only nursing or a doctor of this hospital, with chronic care on, can change this register entry.' USING ERRCODE = '42501';
  END IF;
  en := public.hospital_enrolment_for(x.enrolment_id);
  IF EXISTS (SELECT 1 FROM public.hospital_register_entry_voids v WHERE v.entry_id = x.id) THEN
    RAISE EXCEPTION 'This entry is already marked entered in error.' USING ERRCODE = '23505';
  END IF;
  INSERT INTO public.hospital_register_entry_voids (entry_id, business_id, reason, voided_by_id, voided_by_name)
  VALUES (x.id, x.business_id, public.hospital_text(p_reason, 'The reason', 500, true), auth.uid(), coalesce(public.hospital_me(x.business_id) ->> 'name', 'Staff'));
  PERFORM public.hospital_audit(x.business_id, 'void', 'register_entry', x.id::text, x.client_id, '{}'::jsonb);
  RETURN public.hospital_register_patient(en.business_id, en.client_id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_register_void_entry(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_register_void_entry(uuid, text) TO authenticated, service_role;

-- A patient's registers (nursing and doctors): enrolments in scope, with entries, care gaps and open recalls.
CREATE OR REPLACE FUNCTION public.hospital_register_patient(p_business_id uuid, p_client_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT public.hospital_ext_can(p_business_id, 'chronic_care', 'triage', 'doctor')
     OR NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = p_client_id AND c.business_id = p_business_id) THEN
    RAISE EXCEPTION 'Only nursing or a doctor of this hospital, with chronic care on, can see this patient''s registers.' USING ERRCODE = '42501';
  END IF;
  PERFORM public.hospital_audit(p_business_id, 'view', 'register', p_client_id::text, p_client_id, '{}'::jsonb);
  RETURN jsonb_build_object(
    'client_id', p_client_id,
    'enrolments', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', en.id, 'register_key', en.register_key,
               'register_name', coalesce((public.hospital_register_active(en.business_id, en.register_key)).definition ->> 'name',
                                         (SELECT v.definition ->> 'name' FROM public.hospital_config_versions v WHERE v.id = en.config_version_id)),
               'status', en.status, 'unit_id', en.unit_id, 'unit', public.hospital_unit_name(en.unit_id), 'note', en.note,
               'enrolled_at', en.enrolled_at, 'enrolled_by_name', en.enrolled_by_name, 'ended_at', en.ended_at, 'end_reason', en.end_reason,
               'definition', (public.hospital_register_active(en.business_id, en.register_key)).definition,
               'entries', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'item_code', x.item_code, 'item_label', x.item_label,
                                                                        'value', x.value, 'unit', x.unit, 'note', x.note, 'performed_at', x.performed_at,
                                                                        'by', x.recorded_by_name, 'role', x.recorded_role, 'encounter_id', x.encounter_id,
                                                                        'voided', v.id IS NOT NULL, 'void_reason', v.reason)
                                                     ORDER BY x.performed_at DESC, x.created_at DESC)
                                      FROM public.hospital_register_entries x LEFT JOIN public.hospital_register_entry_voids v ON v.entry_id = x.id
                                     WHERE x.enrolment_id = en.id), '[]'::jsonb),
               'gaps', coalesce((SELECT jsonb_agg(jsonb_build_object('kind', g.kind, 'item_code', g.item_code, 'item_label', g.item_label,
                                                                     'last_at', g.last_at, 'due_on', g.due_on) ORDER BY g.due_on, g.item_label)
                                   FROM public.hospital_register_gaps_of(en.id) g), '[]'::jsonb),
               'recalls', coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'item_label', r.item_label, 'due_date', r.due_date,
                                                                        'status', r.status, 'appointment_id', r.appointment_id) ORDER BY r.due_date)
                                      FROM public.hospital_recalls r WHERE r.enrolment_id = en.id AND r.status IN ('due', 'booked')), '[]'::jsonb))
             ORDER BY (en.status = 'active') DESC, en.enrolled_at DESC)
        FROM public.hospital_register_enrolments en
       WHERE en.business_id = p_business_id AND en.client_id = p_client_id AND public.hospital_unit_in_scope(en.business_id, en.unit_id)), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_register_patient(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_register_patient(uuid, uuid) TO authenticated, service_role;

-- The care-gap list of a register (or all registers): patient, register, the item and when it was due. No values.
CREATE OR REPLACE FUNCTION public.hospital_register_gaps(p_business_id uuid, p_register_key text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT public.hospital_ext_can(p_business_id, 'chronic_care', 'reception', 'triage', 'doctor') THEN
    RAISE EXCEPTION 'Only reception, nursing or a doctor of this hospital, with chronic care on, can see care gaps.' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('enrolment_id', en.id, 'client_id', en.client_id, 'patient_name', c.full_name, 'phone', c.phone,
                                        'register_key', en.register_key,
                                        'register_name', (public.hospital_register_active(en.business_id, en.register_key)).definition ->> 'name',
                                        'kind', g.kind, 'item_code', g.item_code, 'item_label', g.item_label, 'last_at', g.last_at, 'due_on', g.due_on,
                                        'recall', (SELECT jsonb_build_object('id', r.id, 'status', r.status) FROM public.hospital_recalls r
                                                    WHERE r.enrolment_id = en.id AND r.kind = g.kind AND r.item_code = coalesce(g.item_code, '')
                                                      AND r.status IN ('due', 'booked')))
                     ORDER BY g.due_on, c.full_name)
      FROM public.hospital_register_enrolments en
      JOIN public.clients c ON c.id = en.client_id
      CROSS JOIN LATERAL public.hospital_register_gaps_of(en.id) g
     WHERE en.business_id = p_business_id AND en.status = 'active'
       AND (p_register_key IS NULL OR en.register_key = p_register_key)
       AND public.hospital_unit_in_scope(en.business_id, en.unit_id)), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_register_gaps(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_register_gaps(uuid, text) TO authenticated, service_role;

-- Turn the current care gaps into recalls (once per open gap).
CREATE OR REPLACE FUNCTION public.hospital_create_recalls(p_business_id uuid, p_register_key text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_n  int;
  v_by text;
BEGIN
  IF NOT public.hospital_ext_can(p_business_id, 'chronic_care', 'reception', 'triage', 'doctor') THEN
    RAISE EXCEPTION 'Only reception, nursing or a doctor of this hospital, with chronic care on, can create recalls.' USING ERRCODE = '42501';
  END IF;
  v_by := coalesce(public.hospital_me(p_business_id) ->> 'name', 'Staff');
  INSERT INTO public.hospital_recalls (business_id, client_id, enrolment_id, kind, item_code, item_label, due_date, created_by_name)
  SELECT en.business_id, en.client_id, en.id, g.kind, coalesce(g.item_code, ''), left(g.item_label, 80), g.due_on, v_by
    FROM public.hospital_register_enrolments en
    CROSS JOIN LATERAL public.hospital_register_gaps_of(en.id) g
   WHERE en.business_id = p_business_id AND en.status = 'active'
     AND (p_register_key IS NULL OR en.register_key = p_register_key)
     AND public.hospital_unit_in_scope(en.business_id, en.unit_id)
  ON CONFLICT (enrolment_id, kind, item_code) WHERE status IN ('due', 'booked') DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM public.hospital_audit(p_business_id, 'recall', 'register', coalesce(p_register_key, 'all'), NULL, jsonb_build_object('created', v_n));
  RETURN jsonb_build_object('created', v_n);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_create_recalls(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_create_recalls(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_recalls_list(p_business_id uuid, p_status text DEFAULT 'open')
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT public.hospital_ext_can(p_business_id, 'chronic_care', 'reception', 'triage', 'doctor') THEN
    RAISE EXCEPTION 'Only reception, nursing or a doctor of this hospital, with chronic care on, can see recalls.' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', r.id, 'client_id', r.client_id, 'patient_name', c.full_name, 'phone', c.phone,
                                        'register_key', en.register_key,
                                        'register_name', (public.hospital_register_active(en.business_id, en.register_key)).definition ->> 'name',
                                        'kind', r.kind, 'item_label', r.item_label, 'due_date', r.due_date, 'status', r.status,
                                        'appointment_id', r.appointment_id, 'created_at', r.created_at, 'created_by_name', r.created_by_name,
                                        'closed_at', r.closed_at, 'closed_by_name', r.closed_by_name, 'close_reason', r.close_reason)
                     ORDER BY r.due_date, c.full_name)
      FROM public.hospital_recalls r
      JOIN public.hospital_register_enrolments en ON en.id = r.enrolment_id
      JOIN public.clients c ON c.id = r.client_id
     WHERE r.business_id = p_business_id
       AND (coalesce(p_status, 'open') = 'all' OR r.status = p_status OR (coalesce(p_status, 'open') = 'open' AND r.status IN ('due', 'booked')))
       AND public.hospital_unit_in_scope(en.business_id, en.unit_id)), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_recalls_list(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_recalls_list(uuid, text) TO authenticated, service_role;

-- Work a recall: booked (with the patient's hospital appointment), done, or cancelled with a reason.
CREATE OR REPLACE FUNCTION public.hospital_recall_action(p_recall_id uuid, p_action text, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r     public.hospital_recalls%ROWTYPE;
  en    public.hospital_register_enrolments%ROWTYPE;
  v_d   jsonb := coalesce(p_details, '{}'::jsonb);
  v_apt uuid := public.hospital_uuid_or_null(v_d ->> 'appointment_id');
  v_by  text;
BEGIN
  SELECT * INTO r FROM public.hospital_recalls WHERE id = p_recall_id FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO en FROM public.hospital_register_enrolments WHERE id = r.enrolment_id;
  END IF;
  IF NOT FOUND OR NOT public.hospital_ext_can(r.business_id, 'chronic_care', 'reception', 'triage', 'doctor')
     OR NOT public.hospital_unit_in_scope(en.business_id, en.unit_id) THEN
    RAISE EXCEPTION 'Only reception, nursing or a doctor of this hospital, with chronic care on, can work this recall.' USING ERRCODE = '42501';
  END IF;
  IF r.status NOT IN ('due', 'booked') THEN
    RAISE EXCEPTION 'This recall is already %.', r.status USING ERRCODE = '22023';
  END IF;
  v_by := coalesce(public.hospital_me(r.business_id) ->> 'name', 'Staff');
  IF p_action = 'book' THEN
    IF v_apt IS NULL OR NOT EXISTS (SELECT 1 FROM public.appointments a WHERE a.id = v_apt AND a.business_id = r.business_id AND a.client_id = r.client_id
                                                                      AND a.status IN ('pending', 'confirmed', 'arrived', 'checked_in')) THEN
      RAISE EXCEPTION 'Choose an upcoming appointment of this patient at this hospital.' USING ERRCODE = '22023';
    END IF;
    UPDATE public.hospital_recalls SET status = 'booked', appointment_id = v_apt WHERE id = r.id;
  ELSIF p_action = 'done' THEN
    UPDATE public.hospital_recalls SET status = 'done', closed_at = now(), closed_by_name = v_by,
                                       close_reason = public.hospital_text(v_d ->> 'note', 'The note', 500) WHERE id = r.id;
  ELSIF p_action = 'cancel' THEN
    UPDATE public.hospital_recalls SET status = 'cancelled', closed_at = now(), closed_by_name = v_by,
                                       close_reason = public.hospital_text(v_d ->> 'note', 'The reason', 500, true) WHERE id = r.id;
  ELSE
    RAISE EXCEPTION 'Book, complete or cancel the recall.' USING ERRCODE = '22023';
  END IF;
  PERFORM public.hospital_audit(r.business_id, 'recall', 'recall', r.id::text, r.client_id, jsonb_build_object('action', p_action));
  RETURN (SELECT x FROM jsonb_array_elements(public.hospital_recalls_list(r.business_id, 'all')) x WHERE x ->> 'id' = r.id::text);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_recall_action(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_recall_action(uuid, text, jsonb) TO authenticated, service_role;

-- ── 11. Row level security, shared triggers ─────────────────────────────────

SELECT public.hospital_ext_lock_table(t, false)
  FROM unnest(ARRAY['hospital_bed_states', 'hospital_admissions', 'hospital_bed_allocations', 'hospital_procedures', 'hospital_procedure_consents',
                    'hospital_referrals', 'hospital_register_enrolments', 'hospital_recalls']) t;
SELECT public.hospital_ext_lock_table(t, true)
  FROM unnest(ARRAY['hospital_transfers', 'medication_administration_voids', 'hospital_discharge_addenda', 'hospital_procedure_events',
                    'hospital_procedure_assessments', 'hospital_procedure_observations', 'hospital_referral_events', 'hospital_register_entries',
                    'hospital_register_entry_voids']) t;
DROP FUNCTION public.hospital_ext_lock_table(text, boolean);

-- The discharge summary and its lines: changes are governed by hospital_discharge_guard (drafts are rewritten by
-- hospital_save_discharge_summary; a signed summary never changes).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hospital_discharge_summaries', 'hospital_discharge_items', 'hospital_discharge_medications'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated, service_role', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hospital_bed_allocations', 'hospital_transfers', 'medication_administration_voids', 'hospital_discharge_summaries',
                           'hospital_discharge_items', 'hospital_discharge_medications', 'hospital_discharge_addenda', 'hospital_procedures',
                           'hospital_procedure_events', 'hospital_procedure_assessments', 'hospital_procedure_consents', 'hospital_procedure_observations',
                           'hospital_referrals', 'hospital_referral_events'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_row_matches_patient ON public.%I', t);
    EXECUTE format('CREATE TRIGGER hospital_row_matches_patient BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_row_matches_patient()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hospital_admissions', 'hospital_bed_allocations', 'hospital_transfers', 'hospital_discharge_summaries',
                           'hospital_discharge_addenda', 'hospital_procedures', 'hospital_procedure_assessments', 'hospital_procedure_consents',
                           'hospital_procedure_observations', 'hospital_referrals', 'hospital_register_enrolments', 'hospital_register_entries',
                           'medication_administration_voids'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_audit_row ON public.%I', t);
    EXECUTE format('CREATE TRIGGER hospital_audit_row AFTER INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_audit_row()', t);
  END LOOP;
END $$;

DROP POLICY IF EXISTS "hospital_bed_states: read" ON public.hospital_bed_states;
CREATE POLICY "hospital_bed_states: read" ON public.hospital_bed_states FOR SELECT
  USING (public.hospital_ext_can(business_id, 'inpatient', 'reception', 'triage', 'doctor') OR public.is_platform_admin());
DROP POLICY IF EXISTS "hospital_admissions: read" ON public.hospital_admissions;
CREATE POLICY "hospital_admissions: read" ON public.hospital_admissions FOR SELECT
  USING ((public.hospital_ext_can(business_id, 'inpatient', 'triage', 'doctor')
          AND public.hospital_visit_in_scope(coalesce(encounter_id, source_encounter_id))) OR public.is_platform_admin());
DROP POLICY IF EXISTS "hospital_bed_allocations: read" ON public.hospital_bed_allocations;
CREATE POLICY "hospital_bed_allocations: read" ON public.hospital_bed_allocations FOR SELECT
  USING ((public.hospital_ext_can(business_id, 'inpatient', 'reception', 'triage', 'doctor') AND public.hospital_visit_in_scope(patient_id))
         OR public.is_platform_admin());

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hospital_transfers', 'hospital_discharge_summaries', 'hospital_discharge_items', 'hospital_discharge_medications',
                           'hospital_discharge_addenda'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "%s: read" ON public.%I', t, t);
    EXECUTE format('CREATE POLICY "%s: read" ON public.%I FOR SELECT USING ((public.hospital_ext_can(business_id, ''inpatient'', ''triage'', ''doctor'') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin())', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hospital_procedures', 'hospital_procedure_events', 'hospital_procedure_assessments', 'hospital_procedure_consents',
                           'hospital_procedure_observations'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "%s: read" ON public.%I', t, t);
    EXECUTE format('CREATE POLICY "%s: read" ON public.%I FOR SELECT USING ((public.hospital_ext_can(business_id, ''procedures'', ''triage'', ''doctor'') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin())', t, t);
  END LOOP;
END $$;

DROP POLICY IF EXISTS "medication_administration_voids: read" ON public.medication_administration_voids;
CREATE POLICY "medication_administration_voids: read" ON public.medication_administration_voids FOR SELECT
  USING ((public.hospital_can(business_id, 'triage', 'doctor', 'rx_inbox') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());

DROP POLICY IF EXISTS "hospital_referrals: read" ON public.hospital_referrals;
CREATE POLICY "hospital_referrals: read" ON public.hospital_referrals FOR SELECT
  USING ((public.hospital_ext_can(business_id, 'referrals', 'doctor')
          AND (public.hospital_visit_in_scope(patient_id)
               OR (destination_kind = 'internal' AND public.hospital_unit_in_scope(business_id, destination_unit_id))))
         OR public.is_platform_admin());
DROP POLICY IF EXISTS "hospital_referral_events: read" ON public.hospital_referral_events;
CREATE POLICY "hospital_referral_events: read" ON public.hospital_referral_events FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.hospital_referrals r WHERE r.id = referral_id) OR public.is_platform_admin());

DROP POLICY IF EXISTS "hospital_register_enrolments: read" ON public.hospital_register_enrolments;
CREATE POLICY "hospital_register_enrolments: read" ON public.hospital_register_enrolments FOR SELECT
  USING ((public.hospital_ext_can(business_id, 'chronic_care', 'triage', 'doctor') AND public.hospital_unit_in_scope(business_id, unit_id))
         OR public.is_platform_admin());
DROP POLICY IF EXISTS "hospital_register_entries: read" ON public.hospital_register_entries;
CREATE POLICY "hospital_register_entries: read" ON public.hospital_register_entries FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.hospital_register_enrolments e WHERE e.id = enrolment_id) OR public.is_platform_admin());
DROP POLICY IF EXISTS "hospital_register_entry_voids: read" ON public.hospital_register_entry_voids;
CREATE POLICY "hospital_register_entry_voids: read" ON public.hospital_register_entry_voids FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.hospital_register_entries x WHERE x.id = entry_id) OR public.is_platform_admin());
DROP POLICY IF EXISTS "hospital_recalls: read" ON public.hospital_recalls;
CREATE POLICY "hospital_recalls: read" ON public.hospital_recalls FOR SELECT
  USING ((public.hospital_ext_can(business_id, 'chronic_care', 'triage', 'doctor')
          AND EXISTS (SELECT 1 FROM public.hospital_register_enrolments e WHERE e.id = enrolment_id AND public.hospital_unit_in_scope(e.business_id, e.unit_id)))
         OR public.is_platform_admin());
