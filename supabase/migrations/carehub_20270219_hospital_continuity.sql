-- ============================================================================
-- carehub_20270219_hospital_continuity
-- Hospital Model: continuity of care and communication. Hospital appointments
-- (on the shared appointments table) with arrival, check-in into a visit,
-- missed and follow-up appointments; patient communication with consent,
-- preferences, delivery attempts, retries and no clinical content; secure
-- staff messages about a patient that are not the clinical record; clinical
-- tasks with ownership and overdue escalation; work queues; structured
-- handover; and one database job that drives reminders, notifications,
-- retries and escalation with idempotency and run monitoring.
-- docs/architecture/Hospital-Continuity-and-Communication.md
--
-- STATUS: APPLIED 2026-12-01 in six parts (statements unchanged, comments
--   removed) as versions 20261201074215, 20261201074316, 20261201074527,
--   20261201074741, 20261201074949, 20261201075325
--   (carehub_20270219_hospital_continuity_part1..part6), before the app that
--   uses it was deployed. After the apply: all 79 functions defined here
--   matched this file (normalized md5, one overload each); RLS on for all 12
--   new tables; the cron job hospital-continuity is scheduled (*/5, active)
--   and its first run (07:55 UTC) succeeded with no errors; the email event
--   carehub/hospital_patient_message is enabled (live).
--   A rolled-back live probe on the QA hospital as its real roles confirmed:
--   a nurse cannot book; reception booked (confirmed), a direct API status
--   update and a clinician clash were refused; the booking notice was not
--   sent without consent ("No channel with the patient's consent") and its
--   wording held no clinician; a nurse cannot record consent; reception's
--   in-app consent showed as unusable without a CareFind account; arrival and
--   check-in opened the visit at triage; a doctor's task for the nurse could
--   be completed only by the nurse; a doctor's message about a patient was
--   read by the nurse, refused to the lab technician (thread and table) and
--   another business could neither send nor see queues; a nurse's handover
--   was given and acknowledged by the doctor; each role saw its own queues;
--   job health showed it scheduled; reception cannot run the job, the owner
--   ran it (ok), and the tick itself is not callable. No probe rows remained.
-- Written 2026-12-01. Tested on PGlite
--   (apps/carefind/src/test/hospital/hospitalContinuity.db.test.js).
--   Compatible with the deployed app: other business types' appointments are
--   untouched; the new appointment columns are nullable; existing functions
--   re-created here keep their signatures and results.
--   Drift check 2026-12-01: the 4 functions re-created here matched their
--   committed definitions in production (normalized md5); none of the new
--   tables, appointment columns, functions, the email event or the cron job
--   existed. The email catalog row passed production's own checks
--   (email_catalog_schema_is_valid, email_payload_schema_matches) in a
--   rolled-back insert.
--
-- OWNER DECISIONS (2026-12-01): no SMS provider yet (the channel is modelled;
-- attempts are recorded as skipped, "SMS not configured", and delivery falls
-- through to the next allowed channel); consent is opt-in per channel; the
-- job is scheduled with pg_cron when this is applied; A49 (the email outbox's
-- every-minute dispatcher) is fixed separately by the owner.
--
-- Re-creates (checked by hash before apply): hospital_role_nav,
-- hospital_clinical_modules, hospital_visit_in_scope (each now delegates to a
-- new "of" form taking an email, with identical results for the caller),
-- hospital_config_shape_problem (adds workflow/continuity).
--
-- SECURITY
-- --------
-- Every new table has RLS on and no client write grant; SECURITY DEFINER
-- functions write, check the caller's hospital modules and visit scope, and
-- audit. Patient messages are built only from fixed wording with the
-- hospital's name and phone and the appointment's date and time: no function
-- takes free text for a patient, so no diagnosis, result, medicine,
-- department or clinician can reach an SMS, email or app message. Staff
-- messages are readable by their participants only (unlike the business
-- mailbox internal_messages, see A63). The job functions are not callable by
-- signed-in users.
--
-- ROLLBACK
-- --------
-- Unschedule the cron job 'hospital-continuity'; drop the new tables and
-- functions; drop the appointment columns added here and the trigger
-- appointments_hospital_guard; restore the four re-created functions from
-- their previous migrations; remove the email catalog row
-- carehub/hospital_patient_message.
-- ============================================================================

-- ── 1. Audit events ──────────────────────────────────────────────────────────

ALTER TABLE public.hospital_audit_events DROP CONSTRAINT IF EXISTS hospital_audit_events_event_check;
ALTER TABLE public.hospital_audit_events ADD CONSTRAINT hospital_audit_events_event_check
  CHECK (event IN ('view', 'create', 'edit', 'sign', 'approve', 'release', 'export', 'print', 'disclose', 'permission_change', 'config_change',
                   'upload', 'submit', 'return', 'activate', 'generate', 'verify', 'reprint',
                   'book', 'reschedule', 'cancel', 'arrive', 'check_in', 'miss', 'consent', 'preference', 'send', 'retry',
                   'assign', 'start', 'complete', 'escalate', 'give', 'acknowledge'));

-- ── 2. Who is who: the same answers for any member, not only the caller ─────

-- A member's role nav at a business, by email (definition of hospital_role_nav, carehub_20270208, with the email as a
-- parameter). Internal.
CREATE OR REPLACE FUNCTION public.hospital_role_nav_of(p_business_id uuid, p_email text)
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
     AND lower(s.email) = lower(btrim(p_email))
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
REVOKE ALL ON FUNCTION public.hospital_role_nav_of(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_role_nav(p_business_id uuid)
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT public.hospital_role_nav_of(p_business_id, auth.email())
$$;
REVOKE ALL ON FUNCTION public.hospital_role_nav(uuid) FROM PUBLIC, anon, authenticated;

-- The clinical modules a business offers at all (its type and enabled services), before anyone's role. Internal.
CREATE OR REPLACE FUNCTION public.hospital_enabled_modules(p_business_id uuid)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_type text;
BEGIN
  SELECT b.business_type INTO v_type FROM public.businesses b WHERE b.id = p_business_id;
  IF v_type = 'hospital' THEN
    RETURN ARRAY(
      SELECT m FROM unnest(ARRAY['reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging']) WITH ORDINALITY AS t(m, n)
       WHERE public.hospital_service_enabled(p_business_id, CASE
               WHEN m IN ('reception', 'triage', 'doctor') THEN 'outpatient'
               WHEN m = 'rx_inbox' THEN 'pharmacy'
               WHEN m = 'lab' THEN 'laboratory'
               ELSE 'radiology' END)
       ORDER BY n);
  ELSIF v_type = 'laboratory' THEN
    RETURN ARRAY['lab'];
  END IF;
  RETURN '{}'::text[];
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_enabled_modules(uuid) FROM PUBLIC, anon, authenticated;

-- Same contract as carehub_20270208 (the caller's clinical modules), through hospital_enabled_modules.
CREATE OR REPLACE FUNCTION public.hospital_clinical_modules(p_business_id uuid)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_allowed text[];
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL
     OR p_business_id NOT IN (SELECT public.current_business_ids()) THEN
    RETURN '{}'::text[];
  END IF;
  v_allowed := public.hospital_enabled_modules(p_business_id);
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

-- A person by account: their email, and whether they own the business (or an ancestor). Internal.
CREATE OR REPLACE FUNCTION public.hospital_user_email(p_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT lower(btrim(u.email)) FROM auth.users u WHERE u.id = p_user_id
$$;
REVOKE ALL ON FUNCTION public.hospital_user_email(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_is_owner_email(p_business_id uuid, p_email text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  WITH RECURSIVE up AS (
    SELECT b.id, b.parent_business_id, b.email, 0 AS depth FROM public.businesses b WHERE b.id = p_business_id
    UNION ALL
    SELECT p.id, p.parent_business_id, p.email, up.depth + 1 FROM public.businesses p JOIN up ON p.id = up.parent_business_id WHERE up.depth < 10
  )
  SELECT p_email IS NOT NULL AND EXISTS (SELECT 1 FROM up WHERE lower(btrim(up.email)) = lower(btrim(p_email)))
$$;
REVOKE ALL ON FUNCTION public.hospital_is_owner_email(uuid, text) FROM PUBLIC, anon, authenticated;

-- Another member's clinical modules at a hospital (the owner: every enabled module). Empty for a non-member. Internal.
CREATE OR REPLACE FUNCTION public.hospital_member_modules(p_business_id uuid, p_user_id uuid)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_email   text := public.hospital_user_email(p_user_id);
  v_allowed text[] := public.hospital_enabled_modules(p_business_id);
BEGIN
  IF v_email IS NULL OR cardinality(v_allowed) = 0 THEN
    RETURN '{}'::text[];
  END IF;
  IF public.hospital_is_owner_email(p_business_id, v_email) THEN
    RETURN v_allowed;
  END IF;
  RETURN ARRAY(SELECT m FROM unnest(v_allowed) m WHERE m = ANY (public.hospital_role_nav_of(p_business_id, v_email)));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_member_modules(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Visit scope for a member by email (definition of hospital_visit_in_scope, carehub_20270209, with the email and the
-- owner's exemption as parameters). Internal.
CREATE OR REPLACE FUNCTION public.hospital_visit_in_scope_of(p_patient_id uuid, p_email text)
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
  SELECT p.business_id, p.unit_id INTO v_business, v_unit FROM public.encounters p WHERE p.id = p_patient_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF NOT coalesce((SELECT f.restrict_to_assigned_units FROM public.hospital_facility_settings f WHERE f.business_id = v_business), false) THEN
    RETURN true;
  END IF;
  IF v_unit IS NULL OR public.hospital_is_owner_email(v_business, p_email) THEN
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
       AND s.status = 'active' AND lower(s.email) = lower(btrim(p_email)));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_visit_in_scope_of(uuid, text) FROM PUBLIC, anon, authenticated;

-- Same contract as carehub_20270209, through hospital_visit_in_scope_of. The owner test is is_business_owner (the
-- caller), as before.
CREATE OR REPLACE FUNCTION public.hospital_visit_in_scope(p_patient_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_business uuid;
BEGIN
  SELECT p.business_id INTO v_business FROM public.encounters p WHERE p.id = p_patient_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF coalesce(public.is_business_owner(v_business), false) THEN
    RETURN true;
  END IF;
  RETURN public.hospital_visit_in_scope_of(p_patient_id, auth.email());
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_visit_in_scope(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_visit_in_scope(uuid) TO authenticated, service_role;

-- The hospital's clinical members (staff with a clinical module, and the owner), by account, for choosing a task
-- owner, a message recipient or a handover receiver. Members without a CareHub account cannot act, so are not listed.
CREATE OR REPLACE FUNCTION public.hospital_care_members(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT public.hospital_can(p_business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging') THEN
    RAISE EXCEPTION 'Only clinical members of this hospital can see its care team.' USING ERRCODE = '42501';
  END IF;
  RETURN (
    WITH people AS (
      SELECT u.id AS user_id, coalesce(nullif(btrim(s.full_name), ''), s.email) AS name, s.role
        FROM public.staff s JOIN auth.users u ON u.id = s.auth_user_id OR lower(u.email) = lower(btrim(s.email))
       WHERE s.business_id = p_business_id AND s.status = 'active'
      UNION
      SELECT u.id, coalesce(nullif(btrim(b.owner_name), ''), 'Owner'), 'Owner'
        FROM public.businesses b JOIN auth.users u ON lower(u.email) = lower(btrim(b.email))
       WHERE b.id = p_business_id
    ), dedup AS (
      SELECT DISTINCT ON (user_id) user_id, name, role FROM people ORDER BY user_id, (role = 'Owner') DESC
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', d.user_id, 'name', d.name, 'role', d.role,
                                                 'modules', to_jsonb(public.hospital_member_modules(p_business_id, d.user_id)),
                                                 'me', d.user_id = auth.uid())
                              ORDER BY d.name), '[]'::jsonb)
      FROM dedup d WHERE cardinality(public.hospital_member_modules(p_business_id, d.user_id)) > 0);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_care_members(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_care_members(uuid) TO authenticated, service_role;

-- The caller's display name and role label at a hospital, for snapshots. Internal.
CREATE OR REPLACE FUNCTION public.hospital_me(p_business_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('user_id', auth.uid(),
                            'name', coalesce((SELECT a.staff_name FROM public.pos_actor(p_business_id) a LIMIT 1), 'Staff'),
                            'role', coalesce(public.hospital_my_role_label(p_business_id), ''))
$$;
REVOKE ALL ON FUNCTION public.hospital_me(uuid) FROM PUBLIC, anon, authenticated;

-- ── 3. The hospital's continuity settings (workflow/continuity) ─────────────

CREATE OR REPLACE FUNCTION public.hospital_continuity_settings(p_business_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('reminder_hours_before', 24, 'missed_grace_minutes', 30, 'missed_outreach', true,
                            'post_consultation_hours', 0, 'post_discharge_hours', 24, 'review_reminder_days_before', 1,
                            'notify_on_booking', true, 'max_attempts', 3, 'retry_minutes', 15, 'task_escalate_after_minutes', 60)
         || coalesce((SELECT v.definition FROM public.hospital_config_versions v
                       WHERE v.business_id = p_business_id AND v.config_type = 'workflow' AND v.config_key = 'continuity' AND v.status = 'active'
                       LIMIT 1), '{}'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.hospital_continuity_settings(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_continuity_settings(uuid) TO authenticated, service_role;

-- ── 3b. Configuration shapes (definition of carehub_20270217, with workflow/continuity added) ─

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
  ELSIF p_type = 'report_layout' THEN
    RETURN public.hospital_report_layout_problem(p_key, p_def);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_shape_problem(text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_config_shape_problem(text, text, jsonb) TO authenticated, service_role;

-- ── 4. Appointments at a hospital (the shared appointments table) ───────────

ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS starts_at timestamptz;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS duration_minutes integer;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS unit_id uuid REFERENCES public.hospital_units(id);
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS clinician_staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS visit_type text;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS previous_encounter_id uuid REFERENCES public.encounters(id);
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS follow_up_id uuid REFERENCES public.follow_ups(id);
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS encounter_id uuid REFERENCES public.encounters(id);
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS arrived_at timestamptz;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS checked_in_at timestamptz;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS missed_at timestamptz;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS reschedule_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS cancel_reason text;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS rebooked_from_id uuid REFERENCES public.appointments(id);
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS booked_by_id uuid;
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS booked_by_name text;
ALTER TABLE public.appointments DROP CONSTRAINT IF EXISTS appointments_hospital_shape;
ALTER TABLE public.appointments ADD CONSTRAINT appointments_hospital_shape CHECK (
  (duration_minutes IS NULL OR duration_minutes BETWEEN 5 AND 480)
  AND (visit_type IS NULL OR visit_type IN ('outpatient', 'specialist', 'follow_up', 'review'))
  AND (cancel_reason IS NULL OR length(cancel_reason) <= 500)
  AND reschedule_count >= 0);
CREATE INDEX IF NOT EXISTS appointments_hospital_start_idx ON public.appointments (business_id, starts_at) WHERE starts_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS appointments_encounter_idx ON public.appointments (encounter_id) WHERE encounter_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS appointments_follow_up_idx ON public.appointments (follow_up_id) WHERE follow_up_id IS NOT NULL;

-- Every change to a hospital appointment, in order.
CREATE TABLE IF NOT EXISTS public.appointment_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id  uuid NOT NULL REFERENCES public.appointments(id) ON DELETE CASCADE,
  business_id     uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  event           text NOT NULL CHECK (event IN ('booked', 'confirmed', 'rescheduled', 'cancelled', 'arrived', 'checked_in', 'missed', 'completed', 'rebooked')),
  from_status     text,
  to_status       text,
  old_starts_at   timestamptz,
  new_starts_at   timestamptz,
  note            text CHECK (note IS NULL OR length(note) <= 500),
  by_id           uuid,
  by_name         text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS appointment_events_appt_idx ON public.appointment_events (appointment_id, created_at);
ALTER TABLE public.appointment_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.appointment_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.appointment_events TO service_role;

-- Whether a business is a hospital, whoever asks (the guard below runs as the caller, who may not see the row). Internal.
CREATE OR REPLACE FUNCTION public.hospital_is_hospital(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id AND b.business_type = 'hospital')
$$;
REVOKE ALL ON FUNCTION public.hospital_is_hospital(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_is_hospital(uuid) TO authenticated, anon, service_role;

-- A hospital appointment's lifecycle is written only by the functions below (they run as the function owner). A
-- direct API write (as authenticated or anon) may still create an online request ('pending', nothing else set) and
-- may change payment columns, as at any business; everything else is refused. Other business types are untouched.
CREATE OR REPLACE FUNCTION public.appointments_hospital_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR NOT public.hospital_is_hospital(NEW.business_id) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF coalesce(NEW.status, 'pending') <> 'pending' OR NEW.encounter_id IS NOT NULL OR NEW.arrived_at IS NOT NULL OR NEW.checked_in_at IS NOT NULL
       OR NEW.missed_at IS NOT NULL OR NEW.follow_up_id IS NOT NULL OR NEW.rebooked_from_id IS NOT NULL THEN
      RAISE EXCEPTION 'A hospital appointment is booked through Care Coordination.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.status, NEW.starts_at, NEW.date, NEW.time, NEW.client_id, NEW.unit_id, NEW.clinician_staff_id, NEW.encounter_id, NEW.arrived_at,
      NEW.checked_in_at, NEW.missed_at, NEW.reschedule_count, NEW.cancel_reason, NEW.follow_up_id, NEW.previous_encounter_id, NEW.rebooked_from_id,
      NEW.visit_type, NEW.duration_minutes, NEW.business_id)
     IS DISTINCT FROM
     (OLD.status, OLD.starts_at, OLD.date, OLD.time, OLD.client_id, OLD.unit_id, OLD.clinician_staff_id, OLD.encounter_id, OLD.arrived_at,
      OLD.checked_in_at, OLD.missed_at, OLD.reschedule_count, OLD.cancel_reason, OLD.follow_up_id, OLD.previous_encounter_id, OLD.rebooked_from_id,
      OLD.visit_type, OLD.duration_minutes, OLD.business_id) THEN
    RAISE EXCEPTION 'A hospital appointment is changed through Care Coordination.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.appointments_hospital_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS appointments_hospital_guard ON public.appointments;
CREATE TRIGGER appointments_hospital_guard BEFORE INSERT OR UPDATE ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.appointments_hospital_guard();

-- A CareFind booking names the patient's CareFind account: once reception has linked it to a patient record, that
-- account is the patient's in-app channel at this hospital (consent is still needed to use it).
CREATE OR REPLACE FUNCTION public.appointments_portal_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NEW.patient_user_id IS NOT NULL AND NEW.client_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = NEW.business_id AND b.business_type = 'hospital')
     AND EXISTS (SELECT 1 FROM public.clients c WHERE c.id = NEW.client_id AND c.business_id = NEW.business_id) THEN
    INSERT INTO public.hospital_contact_preferences (business_id, client_id, portal_user_id, updated_at)
    VALUES (NEW.business_id, NEW.client_id, NEW.patient_user_id, now())
    ON CONFLICT (business_id, client_id) DO UPDATE SET portal_user_id = EXCLUDED.portal_user_id, updated_at = now();
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.appointments_portal_link() FROM PUBLIC, anon, authenticated;

-- One appointment as the screens read it. Internal.
CREATE OR REPLACE FUNCTION public.hospital_appointment_json(p_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('id', a.id, 'client_id', a.client_id, 'patient_name', coalesce(nullif(btrim(c.full_name), ''), a.client_name),
           'patient_phone', coalesce(c.phone, a.phone), 'status', a.status, 'starts_at', a.starts_at, 'date', a.date, 'time', a.time,
           'duration_minutes', a.duration_minutes, 'unit_id', a.unit_id, 'unit_name', u.name, 'clinician_staff_id', a.clinician_staff_id,
           'clinician_name', coalesce(nullif(btrim(s.full_name), ''), s.email, a.staff_name), 'visit_type', a.visit_type, 'service', a.service,
           'follow_up_id', a.follow_up_id, 'previous_encounter_id', a.previous_encounter_id, 'encounter_id', a.encounter_id,
           'arrived_at', a.arrived_at, 'checked_in_at', a.checked_in_at, 'missed_at', a.missed_at, 'reschedule_count', a.reschedule_count,
           'cancel_reason', a.cancel_reason, 'cancelled_at', a.cancelled_at, 'rebooked_from_id', a.rebooked_from_id, 'source', a.source,
           'booked_by_name', a.booked_by_name, 'created_at', a.created_at,
           'rebooked', EXISTS (SELECT 1 FROM public.appointments r WHERE r.rebooked_from_id = a.id))
    FROM public.appointments a
    LEFT JOIN public.clients c ON c.id = a.client_id
    LEFT JOIN public.hospital_units u ON u.id = a.unit_id
    LEFT JOIN public.staff s ON s.id = a.clinician_staff_id
   WHERE a.id = p_id
$$;
REVOKE ALL ON FUNCTION public.hospital_appointment_json(uuid) FROM PUBLIC, anon, authenticated;

-- Write one event and the audit row. Internal.
CREATE OR REPLACE FUNCTION public.hospital_appointment_event(p_id uuid, p_event text, p_from text, p_to text, p_old timestamptz,
                                                             p_new timestamptz, p_note text, p_audit text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a public.appointments%ROWTYPE;
  v_by text;
BEGIN
  SELECT * INTO a FROM public.appointments WHERE id = p_id;
  IF auth.uid() IS NOT NULL THEN
    SELECT x.staff_name INTO v_by FROM public.pos_actor(a.business_id) x LIMIT 1;
  END IF;
  INSERT INTO public.appointment_events (appointment_id, business_id, event, from_status, to_status, old_starts_at, new_starts_at, note, by_id, by_name)
  VALUES (a.id, a.business_id, p_event, p_from, p_to, p_old, p_new, left(p_note, 500), auth.uid(), coalesce(v_by, CASE WHEN auth.uid() IS NULL THEN 'CareHub' END));
  PERFORM public.hospital_audit(a.business_id, p_audit, 'appointment', a.id::text, a.client_id,
    jsonb_build_object('from', p_from, 'to', p_to) || CASE WHEN p_new IS DISTINCT FROM p_old AND p_new IS NOT NULL THEN jsonb_build_object('starts_at', p_new) ELSE '{}'::jsonb END);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_appointment_event(uuid, text, text, text, timestamptz, timestamptz, text, text) FROM PUBLIC, anon, authenticated;

-- Validate the where, who and when of a booking; returns the clean values. Internal.
CREATE OR REPLACE FUNCTION public.hospital_appointment_slot(p_business_id uuid, p_details jsonb, p_ignore uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_start timestamptz;
  v_dur   int;
  v_unit  uuid;
  v_clin  uuid;
BEGIN
  BEGIN
    v_start := (p_details ->> 'starts_at')::timestamptz;
    v_dur := coalesce(nullif(p_details ->> 'duration_minutes', '')::int, 15);
    v_unit := nullif(p_details ->> 'unit_id', '')::uuid;
    v_clin := nullif(p_details ->> 'clinician_staff_id', '')::uuid;
  EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION 'Enter a valid date, time and length for the appointment.' USING ERRCODE = '22023';
  END;
  IF v_start IS NULL THEN
    RAISE EXCEPTION 'Choose the date and time of the appointment.' USING ERRCODE = '22023';
  END IF;
  IF v_start < now() - interval '5 minutes' THEN
    RAISE EXCEPTION 'An appointment cannot be booked in the past.' USING ERRCODE = '22023';
  END IF;
  IF v_start > now() + interval '400 days' THEN
    RAISE EXCEPTION 'Book appointments up to a year ahead.' USING ERRCODE = '22023';
  END IF;
  IF v_dur NOT BETWEEN 5 AND 480 THEN
    RAISE EXCEPTION 'An appointment lasts 5 to 480 minutes.' USING ERRCODE = '22023';
  END IF;
  IF v_unit IS NULL AND v_clin IS NULL THEN
    RAISE EXCEPTION 'Choose the department or the clinician the appointment is with.' USING ERRCODE = '22023';
  END IF;
  IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hospital_units u WHERE u.id = v_unit AND u.business_id = p_business_id AND u.active
                                                                              AND u.kind IN ('department', 'unit', 'service_point')) THEN
    RAISE EXCEPTION 'Choose an active department or service point of this hospital.' USING ERRCODE = '22023';
  END IF;
  IF v_clin IS NOT NULL AND NOT public.hospital_staff_has_module(p_business_id, v_clin, 'doctor') THEN
    RAISE EXCEPTION 'Choose a clinician of this hospital.' USING ERRCODE = '22023';
  END IF;
  IF v_clin IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.appointments a
        WHERE a.business_id = p_business_id AND a.clinician_staff_id = v_clin AND a.id IS DISTINCT FROM p_ignore
          AND a.status IN ('confirmed', 'arrived', 'checked_in')
          AND tstzrange(a.starts_at, a.starts_at + make_interval(mins => coalesce(a.duration_minutes, 15)))
              && tstzrange(v_start, v_start + make_interval(mins => v_dur))) THEN
    RAISE EXCEPTION 'The clinician already has an appointment at that time.' USING ERRCODE = '23505';
  END IF;
  RETURN jsonb_build_object('starts_at', v_start, 'duration_minutes', v_dur, 'unit_id', v_unit, 'clinician_staff_id', v_clin);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_appointment_slot(uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated;

-- Book an appointment (reception or a doctor). p_details: starts_at, duration_minutes, unit_id and/or
-- clinician_staff_id, visit_type, service, follow_up_id or previous_encounter_id, rebooked_from_id.
CREATE OR REPLACE FUNCTION public.hospital_book_appointment(p_business_id uuid, p_client_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  d       jsonb := coalesce(p_details, '{}'::jsonb);
  s       jsonb;
  c       public.clients%ROWTYPE;
  v_type  text := coalesce(nullif(btrim(coalesce(p_details ->> 'visit_type', '')), ''), 'outpatient');
  v_fu    uuid;
  v_prev  uuid;
  v_reb   uuid;
  v_id    uuid;
  v_me    jsonb := public.hospital_me(p_business_id);
  v_local timestamp;
BEGIN
  IF NOT public.hospital_can(p_business_id, 'reception', 'doctor') THEN
    RAISE EXCEPTION 'Only reception or a doctor can book an appointment.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO c FROM public.clients WHERE id = p_client_id AND business_id = p_business_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Choose a patient of this hospital.' USING ERRCODE = '22023';
  END IF;
  IF c.merged_into_client_id IS NOT NULL THEN
    RAISE EXCEPTION 'This record was merged into another patient record; book on that record.' USING ERRCODE = '22023';
  END IF;
  IF v_type NOT IN ('outpatient', 'specialist', 'follow_up', 'review') THEN
    RAISE EXCEPTION 'Choose the kind of appointment: outpatient, specialist, follow-up or review.' USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_fu := nullif(d ->> 'follow_up_id', '')::uuid;
    v_prev := nullif(d ->> 'previous_encounter_id', '')::uuid;
    v_reb := nullif(d ->> 'rebooked_from_id', '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'That earlier visit, follow-up or appointment is not this patient''s.' USING ERRCODE = '22023';
  END;
  IF v_fu IS NOT NULL THEN
    SELECT f.patient_id INTO v_prev FROM public.follow_ups f JOIN public.encounters e ON e.id = f.patient_id
     WHERE f.id = v_fu AND e.client_id = c.id AND e.business_id = p_business_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That earlier visit, follow-up or appointment is not this patient''s.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.appointments a WHERE a.follow_up_id = v_fu AND a.status IN ('pending', 'confirmed', 'arrived', 'checked_in', 'completed')) THEN
      RAISE EXCEPTION 'This follow-up already has an appointment.' USING ERRCODE = '23505';
    END IF;
    v_type := 'follow_up';
  END IF;
  IF v_prev IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.encounters e WHERE e.id = v_prev AND e.client_id = c.id AND e.business_id = p_business_id) THEN
    RAISE EXCEPTION 'That earlier visit, follow-up or appointment is not this patient''s.' USING ERRCODE = '22023';
  END IF;
  IF v_type = 'follow_up' AND v_prev IS NULL THEN
    RAISE EXCEPTION 'A follow-up appointment names the earlier visit it follows.' USING ERRCODE = '22023';
  END IF;
  IF v_reb IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.appointments a WHERE a.id = v_reb AND a.client_id = c.id AND a.business_id = p_business_id
                                                                          AND a.status IN ('missed', 'cancelled')) THEN
    RAISE EXCEPTION 'Only a missed or cancelled appointment of this patient can be booked again.' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(d ->> 'service', '')) > 120 THEN
    RAISE EXCEPTION 'Describe the service in up to 120 characters.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('appointments/' || p_business_id::text));
  s := public.hospital_appointment_slot(p_business_id, d, NULL);
  v_local := (s ->> 'starts_at')::timestamptz AT TIME ZONE 'Africa/Lagos';
  INSERT INTO public.appointments (business_id, client_id, client_name, phone, client_email, service, date, time, status, staff_name, source,
                                   starts_at, duration_minutes, unit_id, clinician_staff_id, visit_type, previous_encounter_id, follow_up_id,
                                   rebooked_from_id, booked_by_id, booked_by_name, booking_type)
  VALUES (p_business_id, c.id, c.full_name, c.phone, c.email, coalesce(nullif(btrim(coalesce(d ->> 'service', '')), ''), initcap(replace(v_type, '_', ' '))),
          to_char(v_local, 'YYYY-MM-DD'), to_char(v_local, 'HH24:MI'), 'confirmed',
          (SELECT coalesce(nullif(btrim(x.full_name), ''), x.email) FROM public.staff x WHERE x.id = (s ->> 'clinician_staff_id')::uuid),
          'hospital', (s ->> 'starts_at')::timestamptz, (s ->> 'duration_minutes')::int, (s ->> 'unit_id')::uuid, (s ->> 'clinician_staff_id')::uuid,
          v_type, v_prev, v_fu, v_reb, auth.uid(), v_me ->> 'name', 'hospital')
  RETURNING id INTO v_id;
  PERFORM public.hospital_appointment_event(v_id, CASE WHEN v_reb IS NULL THEN 'booked' ELSE 'rebooked' END, NULL, 'confirmed', NULL,
                                            (s ->> 'starts_at')::timestamptz, NULL, 'book');
  PERFORM public.hospital_comm_for_appointment(v_id, 'appointment_booked');
  RETURN public.hospital_appointment_json(v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_book_appointment(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_book_appointment(uuid, uuid, jsonb) TO authenticated, service_role;

-- Lock and check an appointment for a lifecycle action. Internal.
CREATE OR REPLACE FUNCTION public.hospital_appointment_for(p_id uuid, VARIADIC p_modules text[])
RETURNS public.appointments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a public.appointments%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.appointments WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = a.business_id AND b.business_type = 'hospital')
     OR NOT public.hospital_can(a.business_id, VARIADIC p_modules) THEN
    RAISE EXCEPTION 'You cannot change this appointment.' USING ERRCODE = '42501';
  END IF;
  RETURN a;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_appointment_for(uuid, text[]) FROM PUBLIC, anon, authenticated;

-- An online request (from CareFind) becomes a booking, linked to a patient record and a time.
CREATE OR REPLACE FUNCTION public.hospital_confirm_appointment(p_id uuid, p_client_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a       public.appointments%ROWTYPE := public.hospital_appointment_for(p_id, 'reception');
  c       public.clients%ROWTYPE;
  s       jsonb;
  v_local timestamp;
BEGIN
  IF a.status <> 'pending' THEN
    RAISE EXCEPTION 'Only a requested appointment can be confirmed.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO c FROM public.clients WHERE id = coalesce(p_client_id, a.client_id) AND business_id = a.business_id AND merged_into_client_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Link the request to the patient''s record first.' USING ERRCODE = '22023';
  END IF;
  s := public.hospital_appointment_slot(a.business_id, coalesce(p_details, '{}'::jsonb), a.id);
  v_local := (s ->> 'starts_at')::timestamptz AT TIME ZONE 'Africa/Lagos';
  UPDATE public.appointments
     SET status = 'confirmed', client_id = c.id, starts_at = (s ->> 'starts_at')::timestamptz, duration_minutes = (s ->> 'duration_minutes')::int,
         unit_id = (s ->> 'unit_id')::uuid, clinician_staff_id = (s ->> 'clinician_staff_id')::uuid, visit_type = coalesce(visit_type, 'outpatient'),
         date = to_char(v_local, 'YYYY-MM-DD'), time = to_char(v_local, 'HH24:MI')
   WHERE id = a.id;
  PERFORM public.hospital_appointment_event(a.id, 'confirmed', 'pending', 'confirmed', a.starts_at, (s ->> 'starts_at')::timestamptz, NULL, 'book');
  PERFORM public.hospital_comm_for_appointment(a.id, 'appointment_booked');
  RETURN public.hospital_appointment_json(a.id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_confirm_appointment(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_confirm_appointment(uuid, uuid, jsonb) TO authenticated, service_role;

-- Move a confirmed appointment (before arrival), with a reason. Earlier scheduled reminders are cancelled.
CREATE OR REPLACE FUNCTION public.hospital_reschedule_appointment(p_id uuid, p_details jsonb, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a       public.appointments%ROWTYPE := public.hospital_appointment_for(p_id, 'reception', 'doctor');
  s       jsonb;
  v_local timestamp;
  v_why   text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  IF a.status <> 'confirmed' THEN
    RAISE EXCEPTION 'Only a booked appointment that has not started can be moved.' USING ERRCODE = '22023';
  END IF;
  IF v_why IS NULL THEN
    RAISE EXCEPTION 'Say why the appointment is moving.' USING ERRCODE = '22023';
  END IF;
  s := public.hospital_appointment_slot(a.business_id,
         jsonb_build_object('starts_at', a.starts_at, 'duration_minutes', a.duration_minutes, 'unit_id', a.unit_id, 'clinician_staff_id', a.clinician_staff_id)
         || coalesce(p_details, '{}'::jsonb), a.id);
  IF (s ->> 'starts_at')::timestamptz = a.starts_at AND (s ->> 'unit_id') IS NOT DISTINCT FROM a.unit_id::text
     AND (s ->> 'clinician_staff_id') IS NOT DISTINCT FROM a.clinician_staff_id::text THEN
    RAISE EXCEPTION 'Choose a different time, department or clinician.' USING ERRCODE = '22023';
  END IF;
  v_local := (s ->> 'starts_at')::timestamptz AT TIME ZONE 'Africa/Lagos';
  UPDATE public.appointments
     SET starts_at = (s ->> 'starts_at')::timestamptz, duration_minutes = (s ->> 'duration_minutes')::int, unit_id = (s ->> 'unit_id')::uuid,
         clinician_staff_id = (s ->> 'clinician_staff_id')::uuid, reschedule_count = reschedule_count + 1,
         date = to_char(v_local, 'YYYY-MM-DD'), time = to_char(v_local, 'HH24:MI'),
         staff_name = (SELECT coalesce(nullif(btrim(x.full_name), ''), x.email) FROM public.staff x WHERE x.id = (s ->> 'clinician_staff_id')::uuid)
   WHERE id = a.id;
  PERFORM public.hospital_appointment_event(a.id, 'rescheduled', 'confirmed', 'confirmed', a.starts_at, (s ->> 'starts_at')::timestamptz, v_why, 'reschedule');
  PERFORM public.hospital_comm_cancel_for_appointment(a.id, 'appointment moved');
  PERFORM public.hospital_comm_for_appointment(a.id, 'appointment_changed');
  RETURN public.hospital_appointment_json(a.id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_reschedule_appointment(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_reschedule_appointment(uuid, jsonb, text) TO authenticated, service_role;

-- Cancel (requested, booked or arrived), with a reason. A paid CareFind booking keeps its own refund path.
CREATE OR REPLACE FUNCTION public.hospital_cancel_appointment(p_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a     public.appointments%ROWTYPE := public.hospital_appointment_for(p_id, 'reception', 'doctor');
  v_why text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  IF a.status NOT IN ('pending', 'confirmed', 'arrived') THEN
    RAISE EXCEPTION 'This appointment can no longer be cancelled.' USING ERRCODE = '22023';
  END IF;
  IF v_why IS NULL OR length(v_why) > 500 THEN
    RAISE EXCEPTION 'Say why the appointment is cancelled (up to 500 characters).' USING ERRCODE = '22023';
  END IF;
  UPDATE public.appointments SET status = 'cancelled', cancel_reason = v_why, cancelled_at = now() WHERE id = a.id;
  PERFORM public.hospital_appointment_event(a.id, 'cancelled', a.status, 'cancelled', a.starts_at, a.starts_at, v_why, 'cancel');
  PERFORM public.hospital_comm_cancel_for_appointment(a.id, 'appointment cancelled');
  IF a.status <> 'pending' THEN
    PERFORM public.hospital_comm_for_appointment(a.id, 'appointment_cancelled');
  END IF;
  RETURN public.hospital_appointment_json(a.id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_cancel_appointment(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_cancel_appointment(uuid, text) TO authenticated, service_role;

-- The patient has arrived (reception). Not before the day of the appointment.
CREATE OR REPLACE FUNCTION public.hospital_mark_arrived(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a public.appointments%ROWTYPE := public.hospital_appointment_for(p_id, 'reception');
BEGIN
  IF a.status <> 'confirmed' THEN
    RAISE EXCEPTION 'Only a booked appointment can be marked arrived.' USING ERRCODE = '22023';
  END IF;
  IF (a.starts_at AT TIME ZONE 'Africa/Lagos')::date > (now() AT TIME ZONE 'Africa/Lagos')::date THEN
    RAISE EXCEPTION 'This appointment is on a later day. Move it, or book a visit now.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.appointments SET status = 'arrived', arrived_at = now() WHERE id = a.id;
  PERFORM public.hospital_appointment_event(a.id, 'arrived', 'confirmed', 'arrived', a.starts_at, a.starts_at, NULL, 'arrive');
  PERFORM public.hospital_comm_cancel_for_appointment(a.id, 'patient arrived');
  RETURN public.hospital_appointment_json(a.id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_mark_arrived(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_mark_arrived(uuid) TO authenticated, service_role;

-- Check in (reception): opens the visit through register_hospital_visit (as an appointment, or as the follow-up of
-- the earlier visit) and links it. p_visit may add reg_no, pay_status or override the department.
CREATE OR REPLACE FUNCTION public.hospital_check_in_appointment(p_id uuid, p_visit jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a public.appointments%ROWTYPE := public.hospital_appointment_for(p_id, 'reception');
  r jsonb;
  v jsonb;
BEGIN
  IF a.status NOT IN ('confirmed', 'arrived') THEN
    RAISE EXCEPTION 'Only a booked or arrived appointment can be checked in.' USING ERRCODE = '22023';
  END IF;
  IF (a.starts_at AT TIME ZONE 'Africa/Lagos')::date > (now() AT TIME ZONE 'Africa/Lagos')::date THEN
    RAISE EXCEPTION 'This appointment is on a later day. Move it, or book a visit now.' USING ERRCODE = '22023';
  END IF;
  v := jsonb_build_object('encounter_type', CASE WHEN a.previous_encounter_id IS NOT NULL THEN 'follow_up'
                                                 WHEN a.visit_type = 'specialist' THEN 'specialist' ELSE 'outpatient' END,
                          'source', CASE WHEN a.previous_encounter_id IS NOT NULL THEN 'follow_up' ELSE 'appointment' END,
                          'previous_encounter_id', a.previous_encounter_id, 'unit_id', a.unit_id, 'attending_staff_id', a.clinician_staff_id)
       || (coalesce(p_visit, '{}'::jsonb) - 'encounter_type' - 'source' - 'previous_encounter_id' - 'attending_staff_id');
  r := public.register_hospital_visit(a.business_id, a.client_id, '{}'::jsonb, v);
  UPDATE public.appointments SET status = 'checked_in', checked_in_at = now(), arrived_at = coalesce(arrived_at, now()),
                                 encounter_id = (r ->> 'patient_id')::uuid
   WHERE id = a.id;
  PERFORM public.hospital_appointment_event(a.id, 'checked_in', a.status, 'checked_in', a.starts_at, a.starts_at, r ->> 'reg_no', 'check_in');
  PERFORM public.hospital_comm_cancel_for_appointment(a.id, 'patient checked in');
  RETURN public.hospital_appointment_json(a.id) || jsonb_build_object('visit', r);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_check_in_appointment(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_check_in_appointment(uuid, jsonb) TO authenticated, service_role;

-- Missed: no arrival by the start time plus the hospital's grace. Reception, or the job (with no caller). Schedules
-- the missed-appointment outreach when the hospital has it on.
CREATE OR REPLACE FUNCTION public.hospital_miss_appointment(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a public.appointments%ROWTYPE;
  v_set jsonb;
BEGIN
  SELECT * INTO a FROM public.appointments WHERE id = p_id FOR UPDATE;
  v_set := public.hospital_continuity_settings(a.business_id);
  IF a.status <> 'confirmed' OR a.starts_at IS NULL
     OR a.starts_at + make_interval(mins => (v_set ->> 'missed_grace_minutes')::int) > now() THEN
    RAISE EXCEPTION 'An appointment is missed only after its start time and the grace period (% minutes).', v_set ->> 'missed_grace_minutes'
      USING ERRCODE = '22023';
  END IF;
  UPDATE public.appointments SET status = 'missed', missed_at = now() WHERE id = a.id;
  PERFORM public.hospital_appointment_event(a.id, 'missed', 'confirmed', 'missed', a.starts_at, a.starts_at, NULL, 'miss');
  PERFORM public.hospital_comm_cancel_for_appointment(a.id, 'appointment missed');
  IF (v_set ->> 'missed_outreach')::boolean THEN
    PERFORM public.hospital_comm_for_appointment(a.id, 'missed_outreach');
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_miss_appointment(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_mark_missed(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a public.appointments%ROWTYPE := public.hospital_appointment_for(p_id, 'reception');
BEGIN
  PERFORM public.hospital_miss_appointment(a.id);
  RETURN public.hospital_appointment_json(a.id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_mark_missed(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_mark_missed(uuid) TO authenticated, service_role;

-- A checked-in appointment is completed when its visit closes.
CREATE OR REPLACE FUNCTION public.encounters_complete_appointment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r record;
BEGIN
  IF OLD.status IN ('at_reception', 'at_triage', 'at_doctor', 'at_lab', 'at_pharmacy', 'admitted')
     AND NEW.status NOT IN ('at_reception', 'at_triage', 'at_doctor', 'at_lab', 'at_pharmacy', 'admitted') THEN
    FOR r IN SELECT id FROM public.appointments WHERE encounter_id = NEW.id AND status = 'checked_in' LOOP
      UPDATE public.appointments SET status = 'completed' WHERE id = r.id;
      PERFORM public.hospital_appointment_event(r.id, 'completed', 'checked_in', 'completed', NULL, NULL, NULL, 'complete');
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.encounters_complete_appointment() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS encounters_complete_appointment ON public.encounters;
CREATE TRIGGER encounters_complete_appointment AFTER UPDATE OF status ON public.encounters
  FOR EACH ROW EXECUTE FUNCTION public.encounters_complete_appointment();

-- The appointment book: a day (or a range of up to 31 days) of a hospital, optionally one department or clinician,
-- plus open online requests. Reception, triage and doctors.
CREATE OR REPLACE FUNCTION public.hospital_appointments(p_business_id uuid, p_from date, p_to date DEFAULT NULL, p_unit_id uuid DEFAULT NULL,
                                                        p_clinician_staff_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_to date := coalesce(p_to, p_from);
BEGIN
  IF NOT public.hospital_can(p_business_id, 'reception', 'triage', 'doctor') THEN
    RAISE EXCEPTION 'Only reception, nursing and doctors can see the appointment book.' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR v_to < p_from OR v_to - p_from > 31 THEN
    RAISE EXCEPTION 'Choose up to 31 days.' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object(
    'appointments', (SELECT coalesce(jsonb_agg(public.hospital_appointment_json(a.id) ORDER BY a.starts_at, a.id), '[]'::jsonb)
                       FROM public.appointments a
                      WHERE a.business_id = p_business_id AND a.starts_at IS NOT NULL
                        AND (a.starts_at AT TIME ZONE 'Africa/Lagos')::date BETWEEN p_from AND v_to
                        AND (p_unit_id IS NULL OR a.unit_id = p_unit_id)
                        AND (p_clinician_staff_id IS NULL OR a.clinician_staff_id = p_clinician_staff_id)),
    'requests', (SELECT coalesce(jsonb_agg(public.hospital_appointment_json(a.id) ORDER BY a.created_at), '[]'::jsonb)
                   FROM public.appointments a WHERE a.business_id = p_business_id AND a.status = 'pending'));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_appointments(uuid, date, date, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_appointments(uuid, date, date, uuid, uuid) TO authenticated, service_role;

-- One appointment with its trail.
CREATE OR REPLACE FUNCTION public.hospital_appointment_detail(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a public.appointments%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.appointments WHERE id = p_id;
  IF NOT FOUND OR NOT public.hospital_can(a.business_id, 'reception', 'triage', 'doctor') THEN
    RAISE EXCEPTION 'You do not have access to this appointment.' USING ERRCODE = '42501';
  END IF;
  RETURN public.hospital_appointment_json(a.id) || jsonb_build_object(
    'events', (SELECT coalesce(jsonb_agg(jsonb_build_object('event', e.event, 'from', e.from_status, 'to', e.to_status, 'old_starts_at', e.old_starts_at,
                                                            'new_starts_at', e.new_starts_at, 'note', e.note, 'by_name', e.by_name, 'at', e.created_at)
                                         ORDER BY e.created_at, e.id), '[]'::jsonb)
                 FROM public.appointment_events e WHERE e.appointment_id = a.id),
    'messages', public.hospital_comms_json(a.business_id, NULL, a.id));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_appointment_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_appointment_detail(uuid) TO authenticated, service_role;

-- ── 5. Patient contact: consent and preferences ─────────────────────────────

-- Consent history, per patient and channel. The latest row per channel is the current consent. Never changed.
CREATE TABLE IF NOT EXISTS public.hospital_contact_consents (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  client_id         uuid NOT NULL REFERENCES public.clients(id),
  channel           text NOT NULL CHECK (channel IN ('sms', 'email', 'in_app')),
  granted           boolean NOT NULL,
  source            text NOT NULL CHECK (source IN ('in_person', 'phone', 'written', 'portal')),
  note              text CHECK (note IS NULL OR length(note) <= 300),
  recorded_by_id    uuid,
  recorded_by_name  text,
  recorded_at       timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS hospital_contact_consents_client_idx ON public.hospital_contact_consents (client_id, channel, recorded_at DESC);
ALTER TABLE public.hospital_contact_consents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hospital_contact_consents FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.hospital_contact_consents TO service_role;
DROP TRIGGER IF EXISTS hospital_clinical_row_immutable ON public.hospital_contact_consents;
CREATE TRIGGER hospital_clinical_row_immutable BEFORE UPDATE OR DELETE ON public.hospital_contact_consents
  FOR EACH ROW EXECUTE FUNCTION public.hospital_clinical_row_immutable();

CREATE TABLE IF NOT EXISTS public.hospital_contact_preferences (
  business_id         uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  client_id           uuid NOT NULL REFERENCES public.clients(id),
  preferred_channels  text[] NOT NULL DEFAULT ARRAY['in_app', 'email', 'sms']
                        CHECK (cardinality(preferred_channels) BETWEEN 1 AND 3 AND preferred_channels <@ ARRAY['sms', 'email', 'in_app']),
  do_not_contact      boolean NOT NULL DEFAULT false,
  portal_user_id      uuid,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by_id       uuid,
  updated_by_name     text,
  PRIMARY KEY (business_id, client_id)
);
ALTER TABLE public.hospital_contact_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hospital_contact_preferences FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.hospital_contact_preferences TO service_role;

DROP TRIGGER IF EXISTS appointments_portal_link ON public.appointments;
CREATE TRIGGER appointments_portal_link AFTER INSERT OR UPDATE OF client_id, patient_user_id ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.appointments_portal_link();

-- Current consent per channel: {"sms": bool, "email": bool, "in_app": bool}. Internal.
CREATE OR REPLACE FUNCTION public.hospital_contact_consent_now(p_business_id uuid, p_client_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('sms', false, 'email', false, 'in_app', false)
         || coalesce((SELECT jsonb_object_agg(x.channel, x.granted) FROM (
              SELECT DISTINCT ON (k.channel) k.channel, k.granted FROM public.hospital_contact_consents k
               WHERE k.business_id = p_business_id AND k.client_id = p_client_id ORDER BY k.channel, k.recorded_at DESC, k.id DESC) x), '{}'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.hospital_contact_consent_now(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- A patient of the caller's hospital, for reception's contact actions. Internal.
CREATE OR REPLACE FUNCTION public.hospital_client_for_contact(p_client_id uuid, VARIADIC p_modules text[])
RETURNS public.clients
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  c public.clients%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.clients WHERE id = p_client_id;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = c.business_id AND b.business_type = 'hospital')
     OR NOT public.hospital_can(c.business_id, VARIADIC p_modules) THEN
    RAISE EXCEPTION 'You do not have access to this patient''s contact settings.' USING ERRCODE = '42501';
  END IF;
  RETURN c;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_client_for_contact(uuid, text[]) FROM PUBLIC, anon, authenticated;

-- The patient's contact settings as reception sees them: current consent per channel (who, when, how), the history,
-- preferences, and which channels can actually be used. Contact details are masked.
CREATE OR REPLACE FUNCTION public.hospital_contact_profile(p_client_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  c public.clients%ROWTYPE := public.hospital_client_for_contact(p_client_id, 'reception', 'triage', 'doctor');
  p public.hospital_contact_preferences%ROWTYPE;
BEGIN
  SELECT * INTO p FROM public.hospital_contact_preferences WHERE business_id = c.business_id AND client_id = c.id;
  RETURN jsonb_build_object(
    'client_id', c.id,
    'consent', public.hospital_contact_consent_now(c.business_id, c.id),
    'current', (SELECT coalesce(jsonb_agg(jsonb_build_object('channel', x.channel, 'granted', x.granted, 'source', x.source, 'note', x.note,
                                                             'recorded_by_name', x.recorded_by_name, 'recorded_at', x.recorded_at)), '[]'::jsonb)
                  FROM (SELECT DISTINCT ON (k.channel) k.* FROM public.hospital_contact_consents k
                         WHERE k.business_id = c.business_id AND k.client_id = c.id ORDER BY k.channel, k.recorded_at DESC, k.id DESC) x),
    'history', (SELECT coalesce(jsonb_agg(jsonb_build_object('channel', k.channel, 'granted', k.granted, 'source', k.source, 'note', k.note,
                                                             'recorded_by_name', k.recorded_by_name, 'recorded_at', k.recorded_at)
                                          ORDER BY k.recorded_at DESC, k.id DESC), '[]'::jsonb)
                  FROM (SELECT * FROM public.hospital_contact_consents k WHERE k.business_id = c.business_id AND k.client_id = c.id
                         ORDER BY k.recorded_at DESC, k.id DESC LIMIT 30) k),
    'preferred_channels', to_jsonb(coalesce(p.preferred_channels, ARRAY['in_app', 'email', 'sms'])),
    'do_not_contact', coalesce(p.do_not_contact, false),
    'channels', jsonb_build_object(
      'sms', jsonb_build_object('usable', false, 'reason', 'SMS is not configured for this hospital yet',
                                'contact', CASE WHEN length(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g')) >= 7
                                                THEN '••• ' || right(regexp_replace(c.phone, '[^0-9]', '', 'g'), 3) END),
      'email', jsonb_build_object('usable', coalesce(c.email, '') ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$',
                                  'reason', CASE WHEN coalesce(c.email, '') !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN 'No email address on the record' END,
                                  'contact', CASE WHEN coalesce(c.email, '') ~ '@' THEN left(c.email, 1) || '•••@' || split_part(c.email, '@', 2) END),
      'in_app', jsonb_build_object('usable', p.portal_user_id IS NOT NULL,
                                   'reason', CASE WHEN p.portal_user_id IS NULL THEN 'No CareFind account linked (linked when the patient books on CareFind)' END)),
    'updated_by_name', p.updated_by_name, 'updated_at', p.updated_at);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_contact_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_contact_profile(uuid) TO authenticated, service_role;

-- Record consent for one channel (granted or withdrawn), as the patient gave it. Reception.
CREATE OR REPLACE FUNCTION public.record_contact_consent(p_client_id uuid, p_channel text, p_granted boolean, p_source text, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  c    public.clients%ROWTYPE := public.hospital_client_for_contact(p_client_id, 'reception');
  v_me jsonb := public.hospital_me(c.business_id);
BEGIN
  IF p_channel IS NULL OR p_channel NOT IN ('sms', 'email', 'in_app') THEN
    RAISE EXCEPTION 'Choose the channel: SMS, email or the CareFind app.' USING ERRCODE = '22023';
  END IF;
  IF p_granted IS NULL THEN
    RAISE EXCEPTION 'Say whether the patient agrees or withdraws.' USING ERRCODE = '22023';
  END IF;
  IF p_source IS NULL OR p_source NOT IN ('in_person', 'phone', 'written', 'portal') THEN
    RAISE EXCEPTION 'Say how the patient gave this answer: in person, by phone, in writing or through the portal.' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(p_note, '')) > 300 THEN
    RAISE EXCEPTION 'Keep the note to 300 characters.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.hospital_contact_consents (business_id, client_id, channel, granted, source, note, recorded_by_id, recorded_by_name)
  VALUES (c.business_id, c.id, p_channel, p_granted, p_source, nullif(btrim(coalesce(p_note, '')), ''), auth.uid(), v_me ->> 'name');
  PERFORM public.hospital_audit(c.business_id, 'consent', 'contact_consent', c.id::text, c.id,
                                jsonb_build_object('channel', p_channel, 'granted', p_granted, 'source', p_source));
  RETURN public.hospital_contact_profile(c.id);
END;
$$;
REVOKE ALL ON FUNCTION public.record_contact_consent(uuid, text, boolean, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_contact_consent(uuid, text, boolean, text, text) TO authenticated, service_role;

-- Preferred channel order and "do not contact". Reception. Do-not-contact cancels everything still scheduled.
CREATE OR REPLACE FUNCTION public.set_contact_preferences(p_client_id uuid, p_channels text[], p_do_not_contact boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  c    public.clients%ROWTYPE := public.hospital_client_for_contact(p_client_id, 'reception');
  v_me jsonb := public.hospital_me(c.business_id);
BEGIN
  IF p_channels IS NULL OR cardinality(p_channels) NOT BETWEEN 1 AND 3 OR NOT (p_channels <@ ARRAY['sms', 'email', 'in_app'])
     OR cardinality(p_channels) <> (SELECT count(DISTINCT x) FROM unnest(p_channels) x) THEN
    RAISE EXCEPTION 'List the channels in the patient''s order of preference: SMS, email and the CareFind app, each once.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.hospital_contact_preferences (business_id, client_id, preferred_channels, do_not_contact, updated_at, updated_by_id, updated_by_name)
  VALUES (c.business_id, c.id, p_channels, coalesce(p_do_not_contact, false), now(), auth.uid(), v_me ->> 'name')
  ON CONFLICT (business_id, client_id) DO UPDATE
    SET preferred_channels = EXCLUDED.preferred_channels, do_not_contact = EXCLUDED.do_not_contact, updated_at = now(),
        updated_by_id = EXCLUDED.updated_by_id, updated_by_name = EXCLUDED.updated_by_name;
  IF coalesce(p_do_not_contact, false) THEN
    UPDATE public.hospital_communications SET status = 'cancelled', status_reason = 'Patient asked not to be contacted', cancelled_at = now(), updated_at = now()
     WHERE business_id = c.business_id AND client_id = c.id AND status IN ('scheduled', 'retry_wait');
  END IF;
  PERFORM public.hospital_audit(c.business_id, 'preference', 'contact_preferences', c.id::text, c.id,
                                jsonb_build_object('channels', to_jsonb(p_channels), 'do_not_contact', coalesce(p_do_not_contact, false)));
  RETURN public.hospital_contact_profile(c.id);
END;
$$;
REVOKE ALL ON FUNCTION public.set_contact_preferences(uuid, text[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_contact_preferences(uuid, text[], boolean) TO authenticated, service_role;

-- ── 6. Patient messages: the record, the fixed wording, sending and retries ──

CREATE TABLE IF NOT EXISTS public.hospital_communications (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  client_id        uuid NOT NULL REFERENCES public.clients(id),
  patient_id       uuid REFERENCES public.encounters(id),
  appointment_id   uuid REFERENCES public.appointments(id),
  follow_up_id     uuid REFERENCES public.follow_ups(id),
  purpose          text NOT NULL CHECK (purpose IN ('appointment_booked', 'appointment_changed', 'appointment_cancelled', 'appointment_reminder',
                                                   'missed_outreach', 'post_consultation', 'post_discharge', 'review_reminder')),
  idempotency_key  text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  body             text NOT NULL CHECK (length(body) BETWEEN 1 AND 320),
  status           text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'sent', 'delivered', 'retry_wait', 'failed', 'cancelled', 'skipped')),
  status_reason    text,
  channel          text CHECK (channel IN ('sms', 'email', 'in_app')),
  scheduled_for    timestamptz NOT NULL,
  next_attempt_at  timestamptz,
  attempts         integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts     integer NOT NULL CHECK (max_attempts BETWEEN 1 AND 20),
  created_by_id    uuid,
  created_by_name  text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  sent_at          timestamptz,
  delivered_at     timestamptz,
  failed_at        timestamptz,
  cancelled_at     timestamptz,
  CONSTRAINT hospital_communications_once UNIQUE (business_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS hospital_communications_due_idx ON public.hospital_communications (coalesce(next_attempt_at, scheduled_for))
  WHERE status IN ('scheduled', 'retry_wait');
CREATE INDEX IF NOT EXISTS hospital_communications_client_idx ON public.hospital_communications (client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS hospital_communications_appt_idx ON public.hospital_communications (appointment_id) WHERE appointment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS hospital_communications_sent_idx ON public.hospital_communications (business_id) WHERE status = 'sent';
ALTER TABLE public.hospital_communications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hospital_communications FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.hospital_communications TO service_role;

-- One row per channel tried in each attempt. Never changed except to record the email's final outcome.
CREATE TABLE IF NOT EXISTS public.hospital_communication_attempts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  communication_id  uuid NOT NULL REFERENCES public.hospital_communications(id) ON DELETE CASCADE,
  business_id       uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  attempt_no        integer NOT NULL,
  channel           text NOT NULL CHECK (channel IN ('sms', 'email', 'in_app')),
  outcome           text NOT NULL CHECK (outcome IN ('sent', 'delivered', 'failed', 'skipped')),
  code              text CHECK (code IS NULL OR length(code) <= 200),
  email_outbox_id   uuid,
  notification_id   uuid,
  created_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at       timestamptz
);
CREATE INDEX IF NOT EXISTS hospital_communication_attempts_comm_idx ON public.hospital_communication_attempts (communication_id, created_at);
ALTER TABLE public.hospital_communication_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hospital_communication_attempts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.hospital_communication_attempts TO service_role;

-- The only words a patient message can contain: fixed wording per purpose, with the hospital's name and phone and,
-- where it applies, a date and time. No caller-supplied text reaches it, so nothing clinical can.
CREATE OR REPLACE FUNCTION public.hospital_comm_body(p_purpose text, p_facility text, p_phone text, p_when timestamptz)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_name  text := left(coalesce(nullif(btrim(regexp_replace(coalesce(p_facility, ''), '[[:cntrl:]<>]', '', 'g')), ''), 'Your hospital'), 60);
  v_phone text := nullif(btrim(regexp_replace(coalesce(p_phone, ''), '[^0-9+ ]', '', 'g')), '');
  v_call  text;
  v_day   text := to_char(p_when AT TIME ZONE 'Africa/Lagos', 'Dy DD Mon YYYY');
  v_time  text := to_char(p_when AT TIME ZONE 'Africa/Lagos', 'HH12:MI AM');
BEGIN
  v_call := CASE WHEN v_phone IS NULL OR length(v_phone) < 7 THEN 'contact the hospital' ELSE 'call ' || left(v_phone, 20) END;
  RETURN CASE p_purpose
    WHEN 'appointment_booked'    THEN format('%s: your appointment is booked for %s at %s. To change it, %s.', v_name, v_day, v_time, v_call)
    WHEN 'appointment_changed'   THEN format('%s: your appointment has moved to %s at %s. To change it, %s.', v_name, v_day, v_time, v_call)
    WHEN 'appointment_cancelled' THEN format('%s: your appointment on %s at %s has been cancelled. To book again, %s.', v_name, v_day, v_time, v_call)
    WHEN 'appointment_reminder'  THEN format('%s: a reminder of your appointment on %s at %s. To change it, %s.', v_name, v_day, v_time, v_call)
    WHEN 'missed_outreach'       THEN format('%s: we missed you at your appointment on %s. To book again, %s.', v_name, v_day, v_call)
    WHEN 'post_consultation'     THEN format('%s: thank you for your visit. If you have any questions about your care, %s.', v_name, v_call)
    WHEN 'post_discharge'        THEN format('%s: we hope you are recovering well. If you have any concerns about your care, %s.', v_name, v_call)
    WHEN 'review_reminder'       THEN format('%s: you are due for a review around %s. To book your appointment, %s.', v_name, v_day, v_call)
  END;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_comm_body(text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;

-- Schedule one message, once (the idempotency key decides). Returns its id, or NULL if it already exists. Internal.
CREATE OR REPLACE FUNCTION public.hospital_comm_schedule(p_business_id uuid, p_client_id uuid, p_purpose text, p_key text, p_when timestamptz,
                                                         p_body_when timestamptz, p_patient_id uuid, p_appointment_id uuid, p_follow_up_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  b    public.businesses%ROWTYPE;
  v_id uuid;
  v_me jsonb;
BEGIN
  SELECT * INTO b FROM public.businesses WHERE id = p_business_id;
  IF auth.uid() IS NOT NULL THEN
    v_me := public.hospital_me(p_business_id);
  END IF;
  INSERT INTO public.hospital_communications (business_id, client_id, patient_id, appointment_id, follow_up_id, purpose, idempotency_key, body,
                                              scheduled_for, next_attempt_at, max_attempts, created_by_id, created_by_name)
  VALUES (p_business_id, p_client_id, p_patient_id, p_appointment_id, p_follow_up_id, p_purpose, p_key,
          public.hospital_comm_body(p_purpose, b.name, to_jsonb(b) ->> 'phone', p_body_when), p_when, p_when,
          (public.hospital_continuity_settings(p_business_id) ->> 'max_attempts')::int, auth.uid(), coalesce(v_me ->> 'name', 'CareHub'))
  ON CONFLICT (business_id, idempotency_key) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_comm_schedule(uuid, uuid, text, text, timestamptz, timestamptz, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- The appointment notices (booked, changed, cancelled, missed). Booking notices follow the hospital's setting;
-- outreach after a missed appointment is decided by the caller. Internal.
CREATE OR REPLACE FUNCTION public.hospital_comm_for_appointment(p_appointment_id uuid, p_purpose text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a public.appointments%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.appointments WHERE id = p_appointment_id;
  IF a.client_id IS NULL OR a.starts_at IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_purpose IN ('appointment_booked', 'appointment_changed', 'appointment_cancelled')
     AND NOT (public.hospital_continuity_settings(a.business_id) ->> 'notify_on_booking')::boolean THEN
    RETURN NULL;
  END IF;
  RETURN public.hospital_comm_schedule(a.business_id, a.client_id, p_purpose,
           p_purpose || ':' || a.id::text || CASE WHEN p_purpose IN ('appointment_booked', 'appointment_changed')
                                                  THEN ':' || extract(epoch FROM a.starts_at)::bigint::text ELSE '' END,
           now(), a.starts_at, a.encounter_id, a.id, a.follow_up_id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_comm_for_appointment(uuid, text) FROM PUBLIC, anon, authenticated;

-- An appointment changed: its notices still waiting no longer apply. Internal.
CREATE OR REPLACE FUNCTION public.hospital_comm_cancel_for_appointment(p_appointment_id uuid, p_reason text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  UPDATE public.hospital_communications
     SET status = 'cancelled', status_reason = 'No longer applies: ' || p_reason, cancelled_at = now(), updated_at = now()
   WHERE appointment_id = p_appointment_id AND status IN ('scheduled', 'retry_wait')
     AND purpose IN ('appointment_booked', 'appointment_changed', 'appointment_reminder')
$$;
REVOKE ALL ON FUNCTION public.hospital_comm_cancel_for_appointment(uuid, text) FROM PUBLIC, anon, authenticated;

-- After a failed attempt: wait and try again, or give up after the last attempt. Internal.
CREATE OR REPLACE FUNCTION public.hospital_comm_after_failure(p_id uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  m public.hospital_communications%ROWTYPE;
  v_retry int;
BEGIN
  SELECT * INTO m FROM public.hospital_communications WHERE id = p_id FOR UPDATE;
  v_retry := (public.hospital_continuity_settings(m.business_id) ->> 'retry_minutes')::int;
  IF m.attempts >= m.max_attempts THEN
    UPDATE public.hospital_communications SET status = 'failed', status_reason = left(p_reason, 300), failed_at = now(), next_attempt_at = NULL,
                                              updated_at = now()
     WHERE id = m.id;
  ELSE
    UPDATE public.hospital_communications
       SET status = 'retry_wait', status_reason = left(p_reason, 300), updated_at = now(),
           next_attempt_at = now() + make_interval(mins => v_retry * (2 ^ greatest(m.attempts - 1, 0))::int)
     WHERE id = m.id;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_comm_after_failure(uuid, text) FROM PUBLIC, anon, authenticated;

-- Send one due message: check it still applies, then try the patient's channels in their order, keeping only those
-- with current consent and a usable contact. SMS has no provider (owner decision 2026-12-01): recorded as skipped.
-- Returns the message's status afterwards. Internal (the job).
CREATE OR REPLACE FUNCTION public.hospital_comm_dispatch(p_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  m        public.hospital_communications%ROWTYPE;
  a        public.appointments%ROWTYPE;
  c        public.clients%ROWTYPE;
  p        public.hospital_contact_preferences%ROWTYPE;
  b        public.businesses%ROWTYPE;
  v_cons   jsonb;
  v_chans  text[];
  ch       text;
  v_no     int;
  v_att    uuid;
  v_out    uuid;
  v_note   uuid;
  v_codes  text[] := '{}';
  v_stale  text;
BEGIN
  SELECT * INTO m FROM public.hospital_communications WHERE id = p_id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR m.status NOT IN ('scheduled', 'retry_wait') OR coalesce(m.next_attempt_at, m.scheduled_for) > now() THEN
    RETURN m.status;
  END IF;
  -- Still applies?
  IF m.appointment_id IS NOT NULL THEN
    SELECT * INTO a FROM public.appointments WHERE id = m.appointment_id;
    v_stale := CASE
      WHEN m.purpose IN ('appointment_booked', 'appointment_changed', 'appointment_reminder') AND a.status <> 'confirmed' THEN 'the appointment is ' || a.status
      WHEN m.purpose IN ('appointment_booked', 'appointment_changed', 'appointment_reminder')
           AND m.idempotency_key NOT LIKE '%:' || extract(epoch FROM a.starts_at)::bigint::text THEN 'the appointment has moved'
      WHEN m.purpose = 'missed_outreach' AND EXISTS (SELECT 1 FROM public.appointments r WHERE r.rebooked_from_id = a.id) THEN 'already booked again'
    END;
  ELSIF m.follow_up_id IS NOT NULL AND m.purpose = 'review_reminder'
        AND EXISTS (SELECT 1 FROM public.appointments x WHERE x.follow_up_id = m.follow_up_id AND x.status IN ('pending', 'confirmed', 'arrived', 'checked_in', 'completed')) THEN
    v_stale := 'the review is already booked';
  END IF;
  IF v_stale IS NOT NULL THEN
    UPDATE public.hospital_communications SET status = 'cancelled', status_reason = 'No longer applies: ' || v_stale, cancelled_at = now(), updated_at = now()
     WHERE id = m.id;
    RETURN 'cancelled';
  END IF;
  SELECT * INTO c FROM public.clients WHERE id = m.client_id;
  SELECT * INTO b FROM public.businesses WHERE id = m.business_id;
  SELECT * INTO p FROM public.hospital_contact_preferences WHERE business_id = m.business_id AND client_id = m.client_id;
  IF coalesce(p.do_not_contact, false) THEN
    UPDATE public.hospital_communications SET status = 'cancelled', status_reason = 'Patient asked not to be contacted', cancelled_at = now(), updated_at = now()
     WHERE id = m.id;
    RETURN 'cancelled';
  END IF;
  v_cons := public.hospital_contact_consent_now(m.business_id, m.client_id);
  v_chans := ARRAY(SELECT x FROM unnest(coalesce(p.preferred_channels, ARRAY['in_app', 'email', 'sms'])) WITH ORDINALITY t(x, n)
                    WHERE coalesce((v_cons ->> x)::boolean, false) ORDER BY n);
  IF cardinality(v_chans) = 0 THEN
    UPDATE public.hospital_communications SET status = 'skipped', status_reason = 'No channel with the patient''s consent', updated_at = now(), next_attempt_at = NULL
     WHERE id = m.id;
    RETURN 'skipped';
  END IF;
  v_no := m.attempts + 1;
  UPDATE public.hospital_communications SET attempts = v_no, updated_at = now() WHERE id = m.id;
  FOREACH ch IN ARRAY v_chans LOOP
    IF ch = 'sms' THEN
      INSERT INTO public.hospital_communication_attempts (communication_id, business_id, attempt_no, channel, outcome, code)
      VALUES (m.id, m.business_id, v_no, 'sms', 'skipped', 'sms_not_configured');
      v_codes := array_append(v_codes, 'SMS not configured');
    ELSIF ch = 'in_app' THEN
      IF p.portal_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles x WHERE x.id = p.portal_user_id) THEN
        INSERT INTO public.hospital_communication_attempts (communication_id, business_id, attempt_no, channel, outcome, code)
        VALUES (m.id, m.business_id, v_no, 'in_app', 'skipped', 'no_app_account');
        v_codes := array_append(v_codes, 'no CareFind account');
      ELSE
        INSERT INTO public.notifications (recipient_id, type, message, link)
        VALUES (p.portal_user_id, 'hospital_message', m.body, '/notifications')
        RETURNING id INTO v_note;
        INSERT INTO public.hospital_communication_attempts (communication_id, business_id, attempt_no, channel, outcome, notification_id, resolved_at)
        VALUES (m.id, m.business_id, v_no, 'in_app', 'delivered', v_note, now());
        UPDATE public.hospital_communications SET status = 'delivered', channel = 'in_app', sent_at = now(), delivered_at = now(), status_reason = NULL,
                                                  next_attempt_at = NULL, updated_at = now()
         WHERE id = m.id;
        RETURN 'delivered';
      END IF;
    ELSIF ch = 'email' THEN
      IF coalesce(c.email, '') !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
        INSERT INTO public.hospital_communication_attempts (communication_id, business_id, attempt_no, channel, outcome, code)
        VALUES (m.id, m.business_id, v_no, 'email', 'skipped', 'no_email_address');
        v_codes := array_append(v_codes, 'no email address');
      ELSE
        v_att := gen_random_uuid();
        BEGIN
          v_out := public.enqueue_business_email_event('carehub', 'hospital_patient_message', btrim(c.email),
                     jsonb_build_object('facility_name', left(coalesce(nullif(btrim(b.name), ''), 'Your hospital'), 120), 'message', m.body), v_att);
        EXCEPTION WHEN others THEN
          INSERT INTO public.hospital_communication_attempts (id, communication_id, business_id, attempt_no, channel, outcome, code)
          VALUES (v_att, m.id, m.business_id, v_no, 'email', 'failed', left('email_enqueue_failed: ' || SQLERRM, 200));
          PERFORM public.hospital_comm_after_failure(m.id, 'Email could not be queued');
          RETURN (SELECT status FROM public.hospital_communications WHERE id = m.id);
        END;
        IF v_out IS NULL THEN
          INSERT INTO public.hospital_communication_attempts (id, communication_id, business_id, attempt_no, channel, outcome, code)
          VALUES (v_att, m.id, m.business_id, v_no, 'email', 'skipped', 'email_disabled');
          v_codes := array_append(v_codes, 'hospital emails are switched off');
        ELSE
          INSERT INTO public.hospital_communication_attempts (id, communication_id, business_id, attempt_no, channel, outcome, email_outbox_id)
          VALUES (v_att, m.id, m.business_id, v_no, 'email', 'sent', v_out);
          UPDATE public.hospital_communications SET status = 'sent', channel = 'email', sent_at = now(), status_reason = NULL, next_attempt_at = NULL,
                                                    updated_at = now()
           WHERE id = m.id;
          RETURN 'sent';
        END IF;
      END IF;
    END IF;
  END LOOP;
  UPDATE public.hospital_communications SET status = 'skipped', status_reason = left('Not sent: ' || array_to_string(v_codes, ', '), 300),
                                            next_attempt_at = NULL, updated_at = now()
   WHERE id = m.id;
  RETURN 'skipped';
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_comm_dispatch(uuid) FROM PUBLIC, anon, authenticated;

-- Emails handed to the outbox: delivered when the provider reports delivery; a bounce, complaint, cancellation or
-- dead letter fails the attempt and the message is retried (or fails after its last attempt). Internal (the job).
CREATE OR REPLACE FUNCTION public.hospital_comm_sync_email(p_business_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r        record;
  v_deliv  int := 0;
  v_failed int := 0;
BEGIN
  FOR r IN
    SELECT m.id AS comm_id, t.id AS attempt_id, o.status AS out_status, o.delivered_at, o.dead_at
      FROM public.hospital_communications m
      JOIN LATERAL (SELECT x.* FROM public.hospital_communication_attempts x
                     WHERE x.communication_id = m.id AND x.channel = 'email' AND x.outcome = 'sent'
                     ORDER BY x.created_at DESC LIMIT 1) t ON true
      JOIN public.email_outbox o ON o.id = t.email_outbox_id
     WHERE m.status = 'sent' AND m.channel = 'email' AND (p_business_id IS NULL OR m.business_id = p_business_id)
  LOOP
    IF r.delivered_at IS NOT NULL THEN
      UPDATE public.hospital_communication_attempts SET outcome = 'delivered', resolved_at = now() WHERE id = r.attempt_id;
      UPDATE public.hospital_communications SET status = 'delivered', delivered_at = r.delivered_at, updated_at = now() WHERE id = r.comm_id;
      v_deliv := v_deliv + 1;
    ELSIF r.out_status IN ('failed', 'bounced', 'complained', 'dead', 'cancelled') OR r.dead_at IS NOT NULL THEN
      UPDATE public.hospital_communication_attempts SET outcome = 'failed', code = 'email_' || r.out_status, resolved_at = now() WHERE id = r.attempt_id;
      PERFORM public.hospital_comm_after_failure(r.comm_id, 'Email ' || r.out_status);
      v_failed := v_failed + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('delivered', v_deliv, 'failed', v_failed);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_comm_sync_email(uuid) FROM PUBLIC, anon, authenticated;

-- Messages as the screens read them, with their attempts. Internal.
CREATE OR REPLACE FUNCTION public.hospital_comms_json(p_business_id uuid, p_client_id uuid, p_appointment_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'client_id', m.client_id, 'patient_name', c.full_name, 'purpose', m.purpose, 'body', m.body,
           'status', m.status, 'status_reason', m.status_reason, 'channel', m.channel, 'scheduled_for', m.scheduled_for,
           'next_attempt_at', m.next_attempt_at, 'attempts', m.attempts, 'max_attempts', m.max_attempts, 'appointment_id', m.appointment_id,
           'sent_at', m.sent_at, 'delivered_at', m.delivered_at, 'failed_at', m.failed_at, 'cancelled_at', m.cancelled_at, 'created_by_name', m.created_by_name,
           'created_at', m.created_at,
           'tries', (SELECT coalesce(jsonb_agg(jsonb_build_object('attempt_no', t.attempt_no, 'channel', t.channel, 'outcome', t.outcome, 'code', t.code,
                                                                  'at', t.created_at, 'resolved_at', t.resolved_at) ORDER BY t.created_at), '[]'::jsonb)
                       FROM public.hospital_communication_attempts t WHERE t.communication_id = m.id))
           ORDER BY m.scheduled_for DESC, m.id), '[]'::jsonb)
    FROM (SELECT * FROM public.hospital_communications x
           WHERE x.business_id = p_business_id AND (p_client_id IS NULL OR x.client_id = p_client_id)
             AND (p_appointment_id IS NULL OR x.appointment_id = p_appointment_id)
           ORDER BY x.scheduled_for DESC LIMIT 100) m
    JOIN public.clients c ON c.id = m.client_id
$$;
REVOKE ALL ON FUNCTION public.hospital_comms_json(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- A patient's messages (reception, nursing, doctors).
CREATE OR REPLACE FUNCTION public.hospital_patient_communications(p_client_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  c public.clients%ROWTYPE := public.hospital_client_for_contact(p_client_id, 'reception', 'triage', 'doctor');
BEGIN
  RETURN public.hospital_comms_json(c.business_id, c.id, NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_patient_communications(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_patient_communications(uuid) TO authenticated, service_role;

-- Messages that need someone: failed, waiting to retry, or not sent for a reason other than missing consent (last 30
-- days), and counts by status. A patient who has not agreed to any channel is expected not to be messaged: those stay in
-- the patient's history and the counts, not in this list. Reception.
CREATE OR REPLACE FUNCTION public.hospital_communication_issues(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT public.hospital_can(p_business_id, 'reception') THEN
    RAISE EXCEPTION 'Only reception can see the patient messages that need attention.' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'counts', (SELECT coalesce(jsonb_object_agg(s.status, s.n), '{}'::jsonb) FROM (
                 SELECT m.status, count(*) n FROM public.hospital_communications m
                  WHERE m.business_id = p_business_id AND m.created_at > now() - interval '30 days' GROUP BY m.status) s),
    'items', (SELECT coalesce(jsonb_agg(x ORDER BY x ->> 'scheduled_for' DESC), '[]'::jsonb)
                FROM jsonb_array_elements(public.hospital_comms_json(p_business_id, NULL, NULL)) x
               WHERE x ->> 'status' IN ('failed', 'retry_wait')
                  OR (x ->> 'status' = 'skipped' AND x ->> 'status_reason' IS DISTINCT FROM 'No channel with the patient''s consent')));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_communication_issues(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_communication_issues(uuid) TO authenticated, service_role;

-- Try a failed or skipped message again now (one more attempt). Reception.
CREATE OR REPLACE FUNCTION public.retry_hospital_communication(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  m public.hospital_communications%ROWTYPE;
BEGIN
  SELECT * INTO m FROM public.hospital_communications WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(m.business_id, 'reception') THEN
    RAISE EXCEPTION 'Only reception can retry a patient message.' USING ERRCODE = '42501';
  END IF;
  IF m.status NOT IN ('failed', 'skipped') THEN
    RAISE EXCEPTION 'Only a failed or skipped message can be tried again.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.hospital_communications
     SET status = 'scheduled', next_attempt_at = now(), max_attempts = greatest(max_attempts, attempts + 1), status_reason = NULL, failed_at = NULL,
         updated_at = now()
   WHERE id = m.id;
  PERFORM public.hospital_audit(m.business_id, 'retry', 'communication', m.id::text, m.client_id, jsonb_build_object('purpose', m.purpose));
  RETURN jsonb_build_object('id', m.id, 'status', 'scheduled');
END;
$$;
REVOKE ALL ON FUNCTION public.retry_hospital_communication(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.retry_hospital_communication(uuid) TO authenticated, service_role;

-- Stop a message that has not gone yet. Reception.
CREATE OR REPLACE FUNCTION public.cancel_hospital_communication(p_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  m public.hospital_communications%ROWTYPE;
  v_why text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  SELECT * INTO m FROM public.hospital_communications WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(m.business_id, 'reception') THEN
    RAISE EXCEPTION 'Only reception can stop a patient message.' USING ERRCODE = '42501';
  END IF;
  IF m.status NOT IN ('scheduled', 'retry_wait') THEN
    RAISE EXCEPTION 'Only a message that has not been sent can be stopped.' USING ERRCODE = '22023';
  END IF;
  IF v_why IS NULL OR length(v_why) > 300 THEN
    RAISE EXCEPTION 'Say why the message is stopped (up to 300 characters).' USING ERRCODE = '22023';
  END IF;
  UPDATE public.hospital_communications SET status = 'cancelled', status_reason = v_why, cancelled_at = now(), next_attempt_at = NULL, updated_at = now()
   WHERE id = m.id;
  PERFORM public.hospital_audit(m.business_id, 'cancel', 'communication', m.id::text, m.client_id, jsonb_build_object('purpose', m.purpose));
  RETURN jsonb_build_object('id', m.id, 'status', 'cancelled');
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_hospital_communication(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_hospital_communication(uuid, text) TO authenticated, service_role;

-- ── 7. Staff messages (participants only; not the clinical record) ───────────

CREATE TABLE IF NOT EXISTS public.hospital_care_messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  thread_id           uuid NOT NULL,
  sender_user_id      uuid NOT NULL,
  sender_name         text NOT NULL,
  sender_role         text,
  recipient_user_ids  uuid[] NOT NULL CHECK (cardinality(recipient_user_ids) BETWEEN 1 AND 10),
  recipient_names     text[] NOT NULL,
  body                text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 2000),
  client_id           uuid REFERENCES public.clients(id),
  patient_id          uuid REFERENCES public.encounters(id),
  created_at          timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS hospital_care_messages_thread_idx ON public.hospital_care_messages (thread_id, created_at);
CREATE INDEX IF NOT EXISTS hospital_care_messages_business_idx ON public.hospital_care_messages (business_id, created_at DESC);
ALTER TABLE public.hospital_care_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hospital_care_messages FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.hospital_care_messages TO authenticated;
GRANT SELECT, INSERT ON public.hospital_care_messages TO service_role;
DROP POLICY IF EXISTS "hospital_care_messages: participants" ON public.hospital_care_messages;
CREATE POLICY "hospital_care_messages: participants" ON public.hospital_care_messages FOR SELECT
  USING (public.hospital_member(business_id) AND (sender_user_id = auth.uid() OR auth.uid() = ANY (recipient_user_ids)));
DROP TRIGGER IF EXISTS hospital_clinical_row_immutable ON public.hospital_care_messages;
CREATE TRIGGER hospital_clinical_row_immutable BEFORE UPDATE OR DELETE ON public.hospital_care_messages
  FOR EACH ROW EXECUTE FUNCTION public.hospital_clinical_row_immutable();

CREATE TABLE IF NOT EXISTS public.hospital_care_message_reads (
  message_id  uuid NOT NULL REFERENCES public.hospital_care_messages(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL,
  read_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id)
);
ALTER TABLE public.hospital_care_message_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hospital_care_message_reads FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.hospital_care_message_reads TO service_role;

-- Send a message to one to ten clinical colleagues, optionally about one visit, or reply in a thread (to its
-- participants). Every participant must be a clinical member of the hospital and, when a patient is named, have the
-- visit in scope. Messages are coordination: the clinical record is written in the patient's notes.
CREATE OR REPLACE FUNCTION public.send_care_message(p_business_id uuid, p_recipient_user_ids uuid[], p_body text, p_patient_id uuid DEFAULT NULL,
                                                    p_reply_to uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_me     jsonb := public.hospital_me(p_business_id);
  v_to     uuid[];
  v_names  text[];
  v_thread uuid;
  v_client uuid;
  v_pt     uuid := p_patient_id;
  v_id     uuid;
  r        uuid;
  parent   public.hospital_care_messages%ROWTYPE;
BEGIN
  IF NOT public.hospital_can(p_business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging') THEN
    RAISE EXCEPTION 'Only clinical members of this hospital can send care messages.' USING ERRCODE = '42501';
  END IF;
  IF nullif(btrim(coalesce(p_body, '')), '') IS NULL OR length(p_body) > 2000 THEN
    RAISE EXCEPTION 'Write the message (up to 2,000 characters).' USING ERRCODE = '22023';
  END IF;
  IF p_reply_to IS NOT NULL THEN
    SELECT * INTO parent FROM public.hospital_care_messages WHERE id = p_reply_to AND business_id = p_business_id;
    IF NOT FOUND OR NOT (parent.sender_user_id = auth.uid() OR auth.uid() = ANY (parent.recipient_user_ids)) THEN
      RAISE EXCEPTION 'You can reply only in a conversation you are part of.' USING ERRCODE = '42501';
    END IF;
    v_thread := parent.thread_id;
    v_pt := parent.patient_id;
    v_to := ARRAY(SELECT DISTINCT x FROM unnest(parent.recipient_user_ids || parent.sender_user_id) x WHERE x <> auth.uid());
  ELSE
    v_to := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_recipient_user_ids, '{}'::uuid[])) x WHERE x IS NOT NULL);
  END IF;
  IF cardinality(v_to) NOT BETWEEN 1 AND 10 OR auth.uid() = ANY (v_to) THEN
    RAISE EXCEPTION 'Send the message to one to ten colleagues (not to yourself).' USING ERRCODE = '22023';
  END IF;
  FOREACH r IN ARRAY v_to LOOP
    IF cardinality(public.hospital_member_modules(p_business_id, r)) = 0 THEN
      RAISE EXCEPTION 'Every recipient must be a clinical member of this hospital.' USING ERRCODE = '42501';
    END IF;
  END LOOP;
  IF v_pt IS NOT NULL THEN
    SELECT e.client_id INTO v_client FROM public.encounters e WHERE e.id = v_pt AND e.business_id = p_business_id;
    IF NOT FOUND OR NOT public.hospital_visit_in_scope(v_pt) THEN
      RAISE EXCEPTION 'You do not have access to that patient.' USING ERRCODE = '42501';
    END IF;
    FOREACH r IN ARRAY v_to LOOP
      IF NOT public.hospital_visit_in_scope_of(v_pt, public.hospital_user_email(r)) THEN
        RAISE EXCEPTION 'A recipient does not have access to that patient''s department.' USING ERRCODE = '42501';
      END IF;
    END LOOP;
  END IF;
  v_names := ARRAY(SELECT coalesce((SELECT m ->> 'name' FROM jsonb_array_elements(public.hospital_care_members(p_business_id)) m
                                     WHERE (m ->> 'user_id')::uuid = x LIMIT 1), 'Colleague')
                     FROM unnest(v_to) WITH ORDINALITY t(x, n) ORDER BY n);
  v_id := gen_random_uuid();
  INSERT INTO public.hospital_care_messages (id, business_id, thread_id, sender_user_id, sender_name, sender_role, recipient_user_ids, recipient_names,
                                             body, client_id, patient_id)
  VALUES (v_id, p_business_id, coalesce(v_thread, v_id), auth.uid(), v_me ->> 'name', nullif(v_me ->> 'role', ''), v_to, v_names, btrim(p_body),
          v_client, v_pt);
  INSERT INTO public.hospital_care_message_reads (message_id, user_id) VALUES (v_id, auth.uid()) ON CONFLICT DO NOTHING;
  IF v_pt IS NOT NULL THEN
    PERFORM public.hospital_audit(p_business_id, 'create', 'care_message', v_id::text, v_client,
                                  jsonb_build_object('recipients', cardinality(v_to), 'patient_id', v_pt));
  END IF;
  RETURN jsonb_build_object('id', v_id, 'thread_id', coalesce(v_thread, v_id));
END;
$$;
REVOKE ALL ON FUNCTION public.send_care_message(uuid, uuid[], text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_care_message(uuid, uuid[], text, uuid, uuid) TO authenticated, service_role;

-- The caller's conversations: each thread's latest message, unread count and patient.
CREATE OR REPLACE FUNCTION public.hospital_care_inbox(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT public.hospital_can(p_business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging') THEN
    RAISE EXCEPTION 'Only clinical members of this hospital have care messages.' USING ERRCODE = '42501';
  END IF;
  RETURN (
    WITH mine AS (
      SELECT m.* FROM public.hospital_care_messages m
       WHERE m.business_id = p_business_id AND (m.sender_user_id = auth.uid() OR auth.uid() = ANY (m.recipient_user_ids))
    ), latest AS (
      SELECT DISTINCT ON (thread_id) * FROM mine ORDER BY thread_id, created_at DESC, id DESC
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('thread_id', l.thread_id, 'last_id', l.id, 'last_body', left(l.body, 160), 'last_at', l.created_at,
             'last_sender_name', l.sender_name, 'participants', to_jsonb(ARRAY(SELECT DISTINCT x FROM unnest(l.recipient_names || l.sender_name) x)),
             'patient_id', l.patient_id, 'patient_name', (SELECT c.full_name FROM public.clients c WHERE c.id = l.client_id),
             'reg_no', (SELECT e.reg_no FROM public.encounters e WHERE e.id = l.patient_id),
             'unread', (SELECT count(*) FROM mine x WHERE x.thread_id = l.thread_id AND x.sender_user_id <> auth.uid()
                          AND NOT EXISTS (SELECT 1 FROM public.hospital_care_message_reads rd WHERE rd.message_id = x.id AND rd.user_id = auth.uid())))
           ORDER BY l.created_at DESC), '[]'::jsonb)
      FROM latest l);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_care_inbox(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_care_inbox(uuid) TO authenticated, service_role;

-- One conversation (participants only); marks it read for the caller.
CREATE OR REPLACE FUNCTION public.hospital_care_thread(p_thread_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_biz uuid;
BEGIN
  SELECT m.business_id INTO v_biz FROM public.hospital_care_messages m
   WHERE m.thread_id = p_thread_id AND (m.sender_user_id = auth.uid() OR auth.uid() = ANY (m.recipient_user_ids)) LIMIT 1;
  IF v_biz IS NULL OR NOT public.hospital_member(v_biz) THEN
    RAISE EXCEPTION 'You are not part of this conversation.' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.hospital_care_message_reads (message_id, user_id)
  SELECT m.id, auth.uid() FROM public.hospital_care_messages m
   WHERE m.thread_id = p_thread_id AND (m.sender_user_id = auth.uid() OR auth.uid() = ANY (m.recipient_user_ids))
  ON CONFLICT DO NOTHING;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'sender_name', m.sender_name, 'sender_role', m.sender_role, 'mine', m.sender_user_id = auth.uid(),
                                                       'recipient_names', to_jsonb(m.recipient_names), 'body', m.body, 'created_at', m.created_at,
                                                       'patient_id', m.patient_id,
                                                       'patient_name', (SELECT c.full_name FROM public.clients c WHERE c.id = m.client_id))
                                    ORDER BY m.created_at, m.id), '[]'::jsonb)
            FROM public.hospital_care_messages m
           WHERE m.thread_id = p_thread_id AND (m.sender_user_id = auth.uid() OR auth.uid() = ANY (m.recipient_user_ids)));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_care_thread(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_care_thread(uuid) TO authenticated, service_role;

-- ── 8. Tasks: owner, priority, due, status, escalation, completion note ─────

CREATE TABLE IF NOT EXISTS public.hospital_tasks (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  title             text NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 160),
  detail            text CHECK (detail IS NULL OR length(detail) <= 2000),
  owner_user_id     uuid NOT NULL,
  owner_name        text NOT NULL,
  created_by_id     uuid,
  created_by_name   text NOT NULL,
  priority          text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  due_at            timestamptz NOT NULL,
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'completed', 'cancelled')),
  escalation_level  integer NOT NULL DEFAULT 0 CHECK (escalation_level BETWEEN 0 AND 2),
  escalated_at      timestamptz,
  completion_note   text CHECK (completion_note IS NULL OR length(completion_note) <= 1000),
  cancel_reason     text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 500),
  client_id         uuid REFERENCES public.clients(id),
  patient_id        uuid REFERENCES public.encounters(id),
  source            text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'handover', 'message')),
  source_id         uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  started_at        timestamptz,
  completed_at      timestamptz,
  cancelled_at      timestamptz,
  CONSTRAINT hospital_tasks_done_note CHECK (status <> 'completed' OR (completion_note IS NOT NULL AND btrim(completion_note) <> '')),
  CONSTRAINT hospital_tasks_cancel_reason CHECK (status <> 'cancelled' OR (cancel_reason IS NOT NULL AND btrim(cancel_reason) <> ''))
);
CREATE INDEX IF NOT EXISTS hospital_tasks_owner_idx ON public.hospital_tasks (business_id, owner_user_id, status);
CREATE INDEX IF NOT EXISTS hospital_tasks_due_idx ON public.hospital_tasks (due_at) WHERE status IN ('open', 'in_progress');
CREATE INDEX IF NOT EXISTS hospital_tasks_patient_idx ON public.hospital_tasks (patient_id) WHERE patient_id IS NOT NULL;
ALTER TABLE public.hospital_tasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hospital_tasks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.hospital_tasks TO service_role;

CREATE TABLE IF NOT EXISTS public.hospital_task_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id     uuid NOT NULL REFERENCES public.hospital_tasks(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  event       text NOT NULL CHECK (event IN ('created', 'started', 'reassigned', 'completed', 'cancelled', 'escalated')),
  note        text CHECK (note IS NULL OR length(note) <= 1000),
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
  by_id       uuid,
  by_name     text,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS hospital_task_events_task_idx ON public.hospital_task_events (task_id, created_at);
ALTER TABLE public.hospital_task_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hospital_task_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.hospital_task_events TO service_role;

-- A task the caller may see: the owner, the creator, a configurer, or (for a patient's task) a clinical member with
-- the visit in scope. Internal.
CREATE OR REPLACE FUNCTION public.hospital_task_visible(t public.hospital_tasks)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT public.hospital_member(t.business_id)
     AND (t.owner_user_id = auth.uid() OR t.created_by_id = auth.uid() OR public.hospital_can_configure(t.business_id)
          OR (t.patient_id IS NOT NULL AND public.hospital_can(t.business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging')
              AND public.hospital_visit_in_scope(t.patient_id)))
$$;
REVOKE ALL ON FUNCTION public.hospital_task_visible(public.hospital_tasks) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_task_json(t public.hospital_tasks)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('id', t.id, 'title', t.title, 'detail', t.detail, 'owner_user_id', t.owner_user_id, 'owner_name', t.owner_name,
           'created_by_name', t.created_by_name, 'priority', t.priority, 'due_at', t.due_at, 'status', t.status,
           'overdue', t.status IN ('open', 'in_progress') AND t.due_at < now(), 'escalation_level', t.escalation_level, 'escalated_at', t.escalated_at,
           'completion_note', t.completion_note, 'cancel_reason', t.cancel_reason, 'patient_id', t.patient_id,
           'patient_name', (SELECT c.full_name FROM public.clients c WHERE c.id = t.client_id),
           'reg_no', (SELECT e.reg_no FROM public.encounters e WHERE e.id = t.patient_id), 'source', t.source,
           'created_at', t.created_at, 'started_at', t.started_at, 'completed_at', t.completed_at, 'cancelled_at', t.cancelled_at,
           'mine', t.owner_user_id = auth.uid(), 'created_by_me', t.created_by_id = auth.uid())
$$;
REVOKE ALL ON FUNCTION public.hospital_task_json(public.hospital_tasks) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_task_event(t public.hospital_tasks, p_event text, p_note text, p_detail jsonb, p_audit text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_by text;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    v_by := public.hospital_me(t.business_id) ->> 'name';
  END IF;
  INSERT INTO public.hospital_task_events (task_id, business_id, event, note, detail, by_id, by_name)
  VALUES (t.id, t.business_id, p_event, left(p_note, 1000), coalesce(p_detail, '{}'::jsonb), auth.uid(), coalesce(v_by, 'CareHub'));
  PERFORM public.hospital_audit(t.business_id, p_audit, 'task', t.id::text, t.client_id, jsonb_build_object('event', p_event) || coalesce(p_detail, '{}'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_task_event(public.hospital_tasks, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;

-- Check a proposed owner: a clinical member of the hospital, with the patient's visit in scope. Returns their name.
CREATE OR REPLACE FUNCTION public.hospital_task_owner_name(p_business_id uuid, p_owner uuid, p_patient_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_name text;
BEGIN
  IF p_owner IS NULL OR cardinality(public.hospital_member_modules(p_business_id, p_owner)) = 0 THEN
    RAISE EXCEPTION 'A task is owned by a clinical member of this hospital.' USING ERRCODE = '22023';
  END IF;
  IF p_patient_id IS NOT NULL AND NOT public.hospital_visit_in_scope_of(p_patient_id, public.hospital_user_email(p_owner)) THEN
    RAISE EXCEPTION 'That person does not have access to this patient''s department.' USING ERRCODE = '22023';
  END IF;
  SELECT m ->> 'name' INTO v_name FROM jsonb_array_elements(public.hospital_care_members(p_business_id)) m WHERE (m ->> 'user_id')::uuid = p_owner;
  RETURN coalesce(v_name, 'Colleague');
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_task_owner_name(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Create a task (any clinical member). p_details: title, detail, owner_user_id (default the caller), priority,
-- due_at, patient_id, source, source_id.
CREATE OR REPLACE FUNCTION public.create_hospital_task(p_business_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  d       jsonb := coalesce(p_details, '{}'::jsonb);
  v_owner uuid;
  v_pt    uuid;
  v_due   timestamptz;
  v_cl    uuid;
  v_name  text;
  t       public.hospital_tasks%ROWTYPE;
BEGIN
  IF NOT public.hospital_can(p_business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging') THEN
    RAISE EXCEPTION 'Only clinical members of this hospital can create tasks.' USING ERRCODE = '42501';
  END IF;
  BEGIN
    v_owner := coalesce(nullif(d ->> 'owner_user_id', '')::uuid, auth.uid());
    v_pt := nullif(d ->> 'patient_id', '')::uuid;
    v_due := (d ->> 'due_at')::timestamptz;
  EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION 'Enter a valid owner, patient and due time.' USING ERRCODE = '22023';
  END;
  IF nullif(btrim(coalesce(d ->> 'title', '')), '') IS NULL OR length(d ->> 'title') > 160 THEN
    RAISE EXCEPTION 'Give the task a title (up to 160 characters).' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(d ->> 'detail', '')) > 2000 THEN
    RAISE EXCEPTION 'Keep the detail to 2,000 characters.' USING ERRCODE = '22023';
  END IF;
  IF v_due IS NULL OR v_due < now() - interval '5 minutes' THEN
    RAISE EXCEPTION 'Choose when the task is due (not in the past).' USING ERRCODE = '22023';
  END IF;
  IF coalesce(d ->> 'priority', 'normal') NOT IN ('low', 'normal', 'high', 'urgent') THEN
    RAISE EXCEPTION 'The priority is low, normal, high or urgent.' USING ERRCODE = '22023';
  END IF;
  IF v_pt IS NOT NULL THEN
    SELECT e.client_id INTO v_cl FROM public.encounters e WHERE e.id = v_pt AND e.business_id = p_business_id;
    IF NOT FOUND OR NOT public.hospital_visit_in_scope(v_pt) THEN
      RAISE EXCEPTION 'You do not have access to that patient.' USING ERRCODE = '42501';
    END IF;
  END IF;
  v_name := public.hospital_task_owner_name(p_business_id, v_owner, v_pt);
  INSERT INTO public.hospital_tasks (business_id, title, detail, owner_user_id, owner_name, created_by_id, created_by_name, priority, due_at,
                                     client_id, patient_id, source, source_id)
  VALUES (p_business_id, btrim(d ->> 'title'), nullif(btrim(coalesce(d ->> 'detail', '')), ''), v_owner, v_name, auth.uid(),
          public.hospital_me(p_business_id) ->> 'name', coalesce(d ->> 'priority', 'normal'), v_due, v_cl, v_pt,
          coalesce(nullif(d ->> 'source', ''), 'manual'), nullif(d ->> 'source_id', '')::uuid)
  RETURNING * INTO t;
  PERFORM public.hospital_task_event(t, 'created', NULL, jsonb_build_object('owner', v_name, 'priority', t.priority), 'create');
  IF v_owner <> auth.uid() THEN
    PERFORM public.hospital_notify_member(p_business_id, v_owner, 'task', 'New task: ' || t.title, 'Due ' || to_char(t.due_at AT TIME ZONE 'Africa/Lagos', 'Dy DD Mon HH24:MI'));
  END IF;
  RETURN public.hospital_task_json(t);
END;
$$;
REVOKE ALL ON FUNCTION public.create_hospital_task(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_hospital_task(uuid, jsonb) TO authenticated, service_role;

-- Act on a task: start, complete (note), cancel (reason), reassign (new owner, note). Who may:
--   start, complete: the owner;  cancel: the creator or a configurer;  reassign: the owner, the creator or a configurer.
CREATE OR REPLACE FUNCTION public.update_hospital_task(p_task_id uuid, p_action text, p_note text DEFAULT NULL, p_owner_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  t      public.hospital_tasks%ROWTYPE;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_name text;
  v_old  text;
BEGIN
  SELECT * INTO t FROM public.hospital_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_task_visible(t) THEN
    RAISE EXCEPTION 'You do not have access to this task.' USING ERRCODE = '42501';
  END IF;
  IF t.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'This task is already %.', t.status USING ERRCODE = '22023';
  END IF;
  IF p_action IN ('start', 'complete') AND t.owner_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Only the task''s owner can % it.', p_action USING ERRCODE = '42501';
  END IF;
  IF p_action = 'cancel' AND NOT (t.created_by_id = auth.uid() OR public.hospital_can_configure(t.business_id)) THEN
    RAISE EXCEPTION 'Only whoever created the task, or a hospital administrator, can cancel it.' USING ERRCODE = '42501';
  END IF;
  IF p_action = 'reassign' AND NOT (t.owner_user_id = auth.uid() OR t.created_by_id = auth.uid() OR public.hospital_can_configure(t.business_id)) THEN
    RAISE EXCEPTION 'Only the owner, whoever created the task, or a hospital administrator can reassign it.' USING ERRCODE = '42501';
  END IF;
  IF p_action = 'start' THEN
    IF t.status <> 'open' THEN
      RAISE EXCEPTION 'This task has already started.' USING ERRCODE = '22023';
    END IF;
    UPDATE public.hospital_tasks SET status = 'in_progress', started_at = now(), updated_at = now() WHERE id = t.id RETURNING * INTO t;
    PERFORM public.hospital_task_event(t, 'started', NULL, NULL, 'start');
  ELSIF p_action = 'complete' THEN
    IF v_note IS NULL OR length(v_note) > 1000 THEN
      RAISE EXCEPTION 'Write what was done (up to 1,000 characters).' USING ERRCODE = '22023';
    END IF;
    UPDATE public.hospital_tasks SET status = 'completed', completion_note = v_note, completed_at = now(), updated_at = now() WHERE id = t.id RETURNING * INTO t;
    PERFORM public.hospital_task_event(t, 'completed', v_note, NULL, 'complete');
  ELSIF p_action = 'cancel' THEN
    IF v_note IS NULL OR length(v_note) > 500 THEN
      RAISE EXCEPTION 'Say why the task is cancelled (up to 500 characters).' USING ERRCODE = '22023';
    END IF;
    UPDATE public.hospital_tasks SET status = 'cancelled', cancel_reason = v_note, cancelled_at = now(), updated_at = now() WHERE id = t.id RETURNING * INTO t;
    PERFORM public.hospital_task_event(t, 'cancelled', v_note, NULL, 'cancel');
  ELSIF p_action = 'reassign' THEN
    IF p_owner_user_id IS NULL OR p_owner_user_id = t.owner_user_id THEN
      RAISE EXCEPTION 'Choose someone else to own the task.' USING ERRCODE = '22023';
    END IF;
    IF v_note IS NULL OR length(v_note) > 1000 THEN
      RAISE EXCEPTION 'Say why the task is passed on (up to 1,000 characters).' USING ERRCODE = '22023';
    END IF;
    v_name := public.hospital_task_owner_name(t.business_id, p_owner_user_id, t.patient_id);
    v_old := t.owner_name;
    UPDATE public.hospital_tasks SET owner_user_id = p_owner_user_id, owner_name = v_name, status = 'open', started_at = NULL, updated_at = now()
     WHERE id = t.id RETURNING * INTO t;
    PERFORM public.hospital_task_event(t, 'reassigned', v_note, jsonb_build_object('from', v_old, 'to', v_name), 'assign');
    IF p_owner_user_id <> auth.uid() THEN
      PERFORM public.hospital_notify_member(t.business_id, p_owner_user_id, 'task', 'Task passed to you: ' || t.title, v_note);
    END IF;
  ELSE
    RAISE EXCEPTION 'Unknown task action.' USING ERRCODE = '22023';
  END IF;
  RETURN public.hospital_task_json(t);
END;
$$;
REVOKE ALL ON FUNCTION public.update_hospital_task(uuid, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_hospital_task(uuid, text, text, uuid) TO authenticated, service_role;

-- Tasks: 'mine' (owned), 'created' (by me), 'patient' (one visit), 'all' (configurers; every open task).
CREATE OR REPLACE FUNCTION public.hospital_task_list(p_business_id uuid, p_scope text DEFAULT 'mine', p_patient_id uuid DEFAULT NULL,
                                                     p_include_closed boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT public.hospital_member(p_business_id) THEN
    RAISE EXCEPTION 'You do not have access to this hospital''s tasks.' USING ERRCODE = '42501';
  END IF;
  IF p_scope = 'all' AND NOT public.hospital_can_configure(p_business_id) THEN
    RAISE EXCEPTION 'Only a hospital administrator can see every task.' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(public.hospital_task_json(t) ORDER BY (t.status IN ('open', 'in_progress')) DESC, t.due_at, t.id), '[]'::jsonb)
            FROM (SELECT * FROM public.hospital_tasks x
                   WHERE x.business_id = p_business_id
                     AND (p_include_closed OR x.status IN ('open', 'in_progress'))
                     AND CASE p_scope WHEN 'mine' THEN x.owner_user_id = auth.uid()
                                      WHEN 'created' THEN x.created_by_id = auth.uid()
                                      WHEN 'patient' THEN x.patient_id = p_patient_id
                                      WHEN 'all' THEN true ELSE false END
                   ORDER BY x.due_at LIMIT 300) t
           WHERE public.hospital_task_visible(t));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_task_list(uuid, text, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_task_list(uuid, text, uuid, boolean) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_task_detail(p_task_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  t public.hospital_tasks%ROWTYPE;
BEGIN
  SELECT * INTO t FROM public.hospital_tasks WHERE id = p_task_id;
  IF NOT FOUND OR NOT public.hospital_task_visible(t) THEN
    RAISE EXCEPTION 'You do not have access to this task.' USING ERRCODE = '42501';
  END IF;
  RETURN public.hospital_task_json(t) || jsonb_build_object('events',
    (SELECT coalesce(jsonb_agg(jsonb_build_object('event', e.event, 'note', e.note, 'detail', e.detail, 'by_name', e.by_name, 'at', e.created_at)
                               ORDER BY e.created_at, e.id), '[]'::jsonb)
       FROM public.hospital_task_events e WHERE e.task_id = t.id));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_task_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_task_detail(uuid) TO authenticated, service_role;

-- A CareHub notification (the bell) for one member, by account: their staff row, or the owner's. Internal.
CREATE OR REPLACE FUNCTION public.hospital_notify_member(p_business_id uuid, p_user_id uuid, p_kind text, p_title text, p_body text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_email text := public.hospital_user_email(p_user_id);
  v_staff uuid;
BEGIN
  IF v_email IS NULL THEN
    RETURN;
  END IF;
  SELECT s.id INTO v_staff FROM public.staff s
   WHERE s.business_id = p_business_id AND s.status = 'active' AND (s.auth_user_id = p_user_id OR lower(s.email) = v_email) LIMIT 1;
  IF v_staff IS NOT NULL THEN
    INSERT INTO public.staff_notifications (business_id, staff_id, is_owner, kind, title, body, link)
    VALUES (p_business_id, v_staff, false, p_kind, left(p_title, 200), left(p_body, 500), '/dashboard/care');
  ELSIF public.hospital_is_owner_email(p_business_id, v_email) THEN
    INSERT INTO public.staff_notifications (business_id, staff_id, is_owner, kind, title, body, link)
    VALUES (p_business_id, NULL, true, p_kind, left(p_title, 200), left(p_body, 500), '/dashboard/care');
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_notify_member(uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;

-- Overdue tasks: level 1 at the due time tells the owner; level 2, the hospital's escalation minutes later, tells the
-- leads of the patient's department, or the Owner when there are none. Each level once. Internal (the job).
CREATE OR REPLACE FUNCTION public.hospital_escalate_overdue_tasks(p_business_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  t       public.hospital_tasks%ROWTYPE;
  v_after int;
  v_one   int := 0;
  v_two   int := 0;
  v_lead  record;
  v_unit  uuid;
  v_sent  boolean;
BEGIN
  FOR t IN SELECT * FROM public.hospital_tasks x
            WHERE x.status IN ('open', 'in_progress') AND x.due_at <= now() AND x.escalation_level < 2
              AND (p_business_id IS NULL OR x.business_id = p_business_id)
            ORDER BY x.due_at FOR UPDATE SKIP LOCKED LOOP
    v_after := (public.hospital_continuity_settings(t.business_id) ->> 'task_escalate_after_minutes')::int;
    IF t.escalation_level = 0 THEN
      UPDATE public.hospital_tasks SET escalation_level = 1, escalated_at = now(), updated_at = now() WHERE id = t.id RETURNING * INTO t;
      PERFORM public.hospital_notify_member(t.business_id, t.owner_user_id, 'task_overdue', 'Overdue task: ' || t.title,
                                            'It was due ' || to_char(t.due_at AT TIME ZONE 'Africa/Lagos', 'Dy DD Mon HH24:MI') || '.');
      PERFORM public.hospital_task_event(t, 'escalated', NULL, jsonb_build_object('level', 1, 'to', t.owner_name), 'escalate');
      v_one := v_one + 1;
    ELSIF t.due_at + make_interval(mins => v_after) <= now() THEN
      UPDATE public.hospital_tasks SET escalation_level = 2, escalated_at = now(), updated_at = now() WHERE id = t.id RETURNING * INTO t;
      SELECT e.unit_id INTO v_unit FROM public.encounters e WHERE e.id = t.patient_id;
      v_sent := false;
      FOR v_lead IN SELECT DISTINCT s.id FROM public.hospital_staff_assignments a JOIN public.staff s ON s.id = a.staff_id
                     WHERE a.business_id = t.business_id AND a.is_lead AND s.status = 'active' AND v_unit IS NOT NULL AND a.unit_id = v_unit LOOP
        INSERT INTO public.staff_notifications (business_id, staff_id, is_owner, kind, title, body, link)
        VALUES (t.business_id, v_lead.id, false, 'task_overdue', left('Overdue task escalated: ' || t.title, 200),
                left(t.owner_name || ' has not completed it.', 500), '/dashboard/care');
        v_sent := true;
      END LOOP;
      IF NOT v_sent THEN
        INSERT INTO public.staff_notifications (business_id, staff_id, is_owner, kind, title, body, link)
        VALUES (t.business_id, NULL, true, 'task_overdue', left('Overdue task escalated: ' || t.title, 200),
                left(t.owner_name || ' has not completed it.', 500), '/dashboard/care');
      END IF;
      PERFORM public.hospital_task_event(t, 'escalated', NULL, jsonb_build_object('level', 2, 'to', CASE WHEN v_sent THEN 'department leads' ELSE 'owner' END),
                                        'escalate');
      v_two := v_two + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('level_1', v_one, 'level_2', v_two);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_escalate_overdue_tasks(uuid) FROM PUBLIC, anon, authenticated;

-- ── 9. Work queues ───────────────────────────────────────────────────────────

-- One call for the caller's queues, each with a count and its first items; only the queues the caller's modules
-- allow: pending consultations and unreviewed results (doctor), unsigned notes (doctor, triage), outstanding orders
-- (doctor, lab, imaging, pharmacy), follow-up actions (reception, triage, doctor), and the caller's own tasks.
CREATE OR REPLACE FUNCTION public.hospital_work_queues(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_mods text[] := public.hospital_clinical_modules(p_business_id);
  v_out  jsonb := '{}'::jsonb;
  v_conf boolean := public.hospital_can_configure(p_business_id);
BEGIN
  IF cardinality(v_mods) = 0 THEN
    RAISE EXCEPTION 'Only clinical members of this hospital have work queues.' USING ERRCODE = '42501';
  END IF;
  IF 'doctor' = ANY (v_mods) THEN
    v_out := v_out || jsonb_build_object('pending_consultations', (
      WITH q AS (SELECT e.id, e.reg_no, c.full_name, e.created_at, e.department, e.attending_staff_id
                   FROM public.encounters e JOIN public.clients c ON c.id = e.client_id
                  WHERE e.business_id = p_business_id AND e.status = 'at_doctor' AND public.hospital_visit_in_scope(e.id))
      SELECT jsonb_build_object('count', (SELECT count(*) FROM q),
               'items', coalesce((SELECT jsonb_agg(jsonb_build_object('patient_id', x.id, 'reg_no', x.reg_no, 'name', x.full_name, 'since', x.created_at,
                                                                     'department', x.department) ORDER BY x.created_at)
                                    FROM (SELECT * FROM q ORDER BY created_at LIMIT 20) x), '[]'::jsonb))));
    v_out := v_out || jsonb_build_object('unreviewed_results', (
      WITH q AS (SELECT * FROM public.hospital_results_inbox(p_business_id))
      SELECT jsonb_build_object('count', (SELECT count(*) FROM q), 'critical', (SELECT count(*) FROM q WHERE q.critical),
               'items', coalesce((SELECT jsonb_agg(jsonb_build_object('subject_type', x.subject_type, 'subject_id', x.subject_id, 'patient_id', x.patient_id,
                                                                     'name', x.patient_name, 'reg_no', x.reg_no, 'test', x.name, 'critical', x.critical,
                                                                     'since', x.released_at) ORDER BY x.critical DESC, x.released_at)
                                    FROM (SELECT * FROM q ORDER BY q.critical DESC, q.released_at LIMIT 20) x), '[]'::jsonb))));
  END IF;
  IF v_mods && ARRAY['doctor', 'triage'] THEN
    v_out := v_out || jsonb_build_object('unsigned_notes', (
      WITH q AS (SELECT d.id, d.patient_id, d.title, d.note_type, d.author_name, d.updated_at, e.reg_no, c.full_name
                   FROM public.clinical_documents d JOIN public.encounters e ON e.id = d.patient_id JOIN public.clients c ON c.id = d.client_id
                  WHERE d.business_id = p_business_id AND d.status = 'draft' AND (d.author_id = auth.uid() OR v_conf)
                    AND public.hospital_visit_in_scope(d.patient_id))
      SELECT jsonb_build_object('count', (SELECT count(*) FROM q),
               'items', coalesce((SELECT jsonb_agg(jsonb_build_object('document_id', x.id, 'patient_id', x.patient_id, 'title', x.title, 'note_type', x.note_type,
                                                                     'author_name', x.author_name, 'reg_no', x.reg_no, 'name', x.full_name, 'since', x.updated_at)
                                                   ORDER BY x.updated_at)
                                    FROM (SELECT * FROM q ORDER BY updated_at LIMIT 20) x), '[]'::jsonb))));
  END IF;
  IF v_mods && ARRAY['doctor', 'lab', 'imaging', 'rx_inbox'] THEN
    v_out := v_out || jsonb_build_object('outstanding_orders', (
      WITH q AS (
        SELECT 'lab' AS kind, i.id, i.patient_id, i.test_name AS name, i.status, i.created_at FROM public.lab_order_items i
         WHERE i.business_id = p_business_id AND i.status NOT IN ('released', 'reviewed', 'cancelled') AND v_mods && ARRAY['doctor', 'lab']
        UNION ALL
        SELECT 'imaging', r.id, r.patient_id, r.scan_type, r.exam_status, r.created_at FROM public.imaging_requests r
         WHERE r.business_id = p_business_id AND r.exam_status NOT IN ('released', 'cancelled') AND v_mods && ARRAY['doctor', 'imaging']
        UNION ALL
        SELECT 'prescription', p.id, p.patient_id, 'Prescription', p.status, p.created_at FROM public.prescriptions p
         WHERE p.business_id = p_business_id AND p.status IN ('pending', 'verified', 'clarification_requested', 'partially_dispensed')
           AND v_mods && ARRAY['doctor', 'rx_inbox'])
      , s AS (SELECT q.*, e.reg_no, c.full_name FROM q JOIN public.encounters e ON e.id = q.patient_id JOIN public.clients c ON c.id = e.client_id
               WHERE public.hospital_visit_in_scope(q.patient_id))
      SELECT jsonb_build_object('count', (SELECT count(*) FROM s),
               'by_kind', (SELECT coalesce(jsonb_object_agg(k.kind, k.n), '{}'::jsonb) FROM (SELECT kind, count(*) n FROM s GROUP BY kind) k),
               'items', coalesce((SELECT jsonb_agg(jsonb_build_object('kind', x.kind, 'id', x.id, 'patient_id', x.patient_id, 'name', x.full_name,
                                                                     'reg_no', x.reg_no, 'item', x.name, 'status', x.status, 'since', x.created_at)
                                                   ORDER BY x.created_at)
                                    FROM (SELECT * FROM s ORDER BY created_at LIMIT 20) x), '[]'::jsonb))));
  END IF;
  IF v_mods && ARRAY['reception', 'triage', 'doctor'] THEN
    v_out := v_out || jsonb_build_object('follow_up_actions', (
      WITH q AS (
        SELECT 'follow_up_unbooked' AS kind, f.id, e.client_id, f.patient_id, c.full_name, e.reg_no,
               CASE WHEN f.follow_up_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN f.follow_up_date::date::timestamptz END AS due, f.clinic AS detail
          FROM public.follow_ups f JOIN public.encounters e ON e.id = f.patient_id JOIN public.clients c ON c.id = e.client_id
         WHERE f.business_id = p_business_id AND f.status = 'booked'
           AND NOT EXISTS (SELECT 1 FROM public.appointments a WHERE a.follow_up_id = f.id AND a.status IN ('pending', 'confirmed', 'arrived', 'checked_in', 'completed'))
           AND (f.follow_up_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR f.follow_up_date::date >= current_date - 30)
        UNION ALL
        SELECT 'missed_appointment', a.id, a.client_id, a.previous_encounter_id, coalesce(c.full_name, a.client_name), NULL, a.starts_at, a.service
          FROM public.appointments a LEFT JOIN public.clients c ON c.id = a.client_id
         WHERE a.business_id = p_business_id AND a.status = 'missed' AND a.missed_at > now() - interval '30 days'
           AND NOT EXISTS (SELECT 1 FROM public.appointments r WHERE r.rebooked_from_id = a.id)
        UNION ALL
        SELECT 'message_failed', m.id, m.client_id, m.patient_id, c.full_name, NULL, m.scheduled_for, m.purpose
          FROM public.hospital_communications m JOIN public.clients c ON c.id = m.client_id
         WHERE m.business_id = p_business_id AND m.created_at > now() - interval '30 days'
           AND (m.status = 'failed' OR (m.status = 'skipped' AND m.status_reason IS DISTINCT FROM 'No channel with the patient''s consent'))
           AND 'reception' = ANY (v_mods)
        UNION ALL
        SELECT 'task_overdue', t.id, t.client_id, t.patient_id, coalesce((SELECT c.full_name FROM public.clients c WHERE c.id = t.client_id), ''), NULL,
               t.due_at, t.title
          FROM public.hospital_tasks t
         WHERE t.business_id = p_business_id AND t.owner_user_id = auth.uid() AND t.status IN ('open', 'in_progress') AND t.due_at < now())
      , s AS (SELECT * FROM q WHERE q.patient_id IS NULL OR q.kind = 'missed_appointment' OR public.hospital_visit_in_scope(q.patient_id))
      SELECT jsonb_build_object('count', (SELECT count(*) FROM s),
               'by_kind', (SELECT coalesce(jsonb_object_agg(k.kind, k.n), '{}'::jsonb) FROM (SELECT kind, count(*) n FROM s GROUP BY kind) k),
               'items', coalesce((SELECT jsonb_agg(jsonb_build_object('kind', x.kind, 'id', x.id, 'client_id', x.client_id, 'patient_id', x.patient_id,
                                                                     'name', x.full_name, 'reg_no', x.reg_no, 'due', x.due, 'detail', x.detail)
                                                   ORDER BY x.due NULLS LAST)
                                    FROM (SELECT * FROM s ORDER BY due NULLS LAST LIMIT 30) x), '[]'::jsonb))));
  END IF;
  v_out := v_out || jsonb_build_object('my_tasks', (
    SELECT jsonb_build_object('open', count(*) FILTER (WHERE t.status IN ('open', 'in_progress')),
                              'overdue', count(*) FILTER (WHERE t.status IN ('open', 'in_progress') AND t.due_at < now()))
      FROM public.hospital_tasks t WHERE t.business_id = p_business_id AND t.owner_user_id = auth.uid()));
  RETURN v_out || jsonb_build_object('modules', to_jsonb(v_mods));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_work_queues(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_work_queues(uuid) TO authenticated, service_role;

-- ── 10. Handover (structured, per shift; not a chat) ─────────────────────────

CREATE TABLE IF NOT EXISTS public.hospital_handovers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  unit_id          uuid REFERENCES public.hospital_units(id),
  shift_date       date NOT NULL,
  shift            text NOT NULL CHECK (shift IN ('morning', 'afternoon', 'night')),
  from_user_id     uuid NOT NULL,
  from_name        text NOT NULL,
  to_user_id       uuid NOT NULL,
  to_name          text NOT NULL,
  summary          text CHECK (summary IS NULL OR length(summary) <= 1000),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'given', 'acknowledged')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  given_at         timestamptz,
  acknowledged_at  timestamptz,
  ack_note         text CHECK (ack_note IS NULL OR length(ack_note) <= 500),
  CONSTRAINT hospital_handovers_people CHECK (from_user_id <> to_user_id)
);
CREATE INDEX IF NOT EXISTS hospital_handovers_business_idx ON public.hospital_handovers (business_id, shift_date DESC);
ALTER TABLE public.hospital_handovers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hospital_handovers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.hospital_handovers TO service_role;

CREATE TABLE IF NOT EXISTS public.hospital_handover_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  handover_id     uuid NOT NULL REFERENCES public.hospital_handovers(id) ON DELETE CASCADE,
  business_id     uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  patient_id      uuid NOT NULL REFERENCES public.encounters(id),
  client_id       uuid NOT NULL REFERENCES public.clients(id),
  situation       text NOT NULL CHECK (btrim(situation) <> '' AND length(situation) <= 500),
  background      text CHECK (background IS NULL OR length(background) <= 1000),
  assessment      text CHECK (assessment IS NULL OR length(assessment) <= 1000),
  recommendation  text NOT NULL CHECK (btrim(recommendation) <> '' AND length(recommendation) <= 1000),
  risk            text NOT NULL DEFAULT 'routine' CHECK (risk IN ('routine', 'watch', 'high')),
  task_title      text CHECK (task_title IS NULL OR length(task_title) <= 160),
  task_due_at     timestamptz,
  task_priority   text CHECK (task_priority IS NULL OR task_priority IN ('low', 'normal', 'high', 'urgent')),
  task_id         uuid REFERENCES public.hospital_tasks(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hospital_handover_items_once UNIQUE (handover_id, patient_id),
  CONSTRAINT hospital_handover_items_task CHECK ((task_title IS NULL) = (task_due_at IS NULL))
);
ALTER TABLE public.hospital_handover_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hospital_handover_items FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.hospital_handover_items TO service_role;

-- Once given, a handover's items never change (the task link is set as it is given).
CREATE OR REPLACE FUNCTION public.hospital_handover_items_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF (SELECT h.status FROM public.hospital_handovers h WHERE h.id = coalesce(NEW.handover_id, OLD.handover_id)) <> 'draft'
     AND NOT (TG_OP = 'UPDATE' AND current_setting('carehub.handover_giving', true) = 'on'
              AND (to_jsonb(NEW) - 'task_id' - 'updated_at') = (to_jsonb(OLD) - 'task_id' - 'updated_at')) THEN
    RAISE EXCEPTION 'A handover that has been given cannot be changed.' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_handover_items_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_handover_items_guard ON public.hospital_handover_items;
CREATE TRIGGER hospital_handover_items_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hospital_handover_items
  FOR EACH ROW EXECUTE FUNCTION public.hospital_handover_items_guard();

-- Who may see a handover: its giver and receiver, a configurer, or a nurse or doctor of the hospital (items are then
-- limited to the visits in their scope). Internal.
CREATE OR REPLACE FUNCTION public.hospital_handover_visible(h public.hospital_handovers)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT public.hospital_member(h.business_id)
     AND (h.from_user_id = auth.uid() OR h.to_user_id = auth.uid() OR public.hospital_can_configure(h.business_id)
          OR public.hospital_can(h.business_id, 'triage', 'doctor'))
$$;
REVOKE ALL ON FUNCTION public.hospital_handover_visible(public.hospital_handovers) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_handover_json(p_id uuid, p_items boolean)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('id', h.id, 'unit_id', h.unit_id, 'unit_name', (SELECT u.name FROM public.hospital_units u WHERE u.id = h.unit_id),
           'shift_date', h.shift_date, 'shift', h.shift, 'from_name', h.from_name, 'to_name', h.to_name, 'to_user_id', h.to_user_id,
           'summary', h.summary, 'status', h.status, 'created_at', h.created_at, 'given_at', h.given_at, 'acknowledged_at', h.acknowledged_at,
           'ack_note', h.ack_note, 'mine', h.from_user_id = auth.uid(), 'for_me', h.to_user_id = auth.uid(),
           'item_count', (SELECT count(*) FROM public.hospital_handover_items i WHERE i.handover_id = h.id),
           'high_risk', (SELECT count(*) FROM public.hospital_handover_items i WHERE i.handover_id = h.id AND i.risk = 'high'))
         || CASE WHEN p_items THEN jsonb_build_object('items', (
              SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'patient_id', i.patient_id, 'name', c.full_name, 'reg_no', e.reg_no,
                                                           'situation', i.situation, 'background', i.background, 'assessment', i.assessment,
                                                           'recommendation', i.recommendation, 'risk', i.risk, 'task_title', i.task_title,
                                                           'task_due_at', i.task_due_at, 'task_priority', i.task_priority, 'task_id', i.task_id)
                                        ORDER BY (i.risk = 'high') DESC, (i.risk = 'watch') DESC, i.created_at), '[]'::jsonb)
                FROM public.hospital_handover_items i JOIN public.encounters e ON e.id = i.patient_id JOIN public.clients c ON c.id = i.client_id
               WHERE i.handover_id = h.id AND public.hospital_visit_in_scope(i.patient_id)),
              'hidden_items', (SELECT count(*) FROM public.hospital_handover_items i WHERE i.handover_id = h.id AND NOT public.hospital_visit_in_scope(i.patient_id)))
            ELSE '{}'::jsonb END
    FROM public.hospital_handovers h WHERE h.id = p_id
$$;
REVOKE ALL ON FUNCTION public.hospital_handover_json(uuid, boolean) FROM PUBLIC, anon, authenticated;

-- Start a handover (a nurse or doctor) to a named nurse or doctor, for a shift and optionally a department.
CREATE OR REPLACE FUNCTION public.create_handover(p_business_id uuid, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  d      jsonb := coalesce(p_details, '{}'::jsonb);
  v_to   uuid;
  v_unit uuid;
  v_date date;
  v_name text;
  v_id   uuid;
BEGIN
  IF NOT public.hospital_can(p_business_id, 'triage', 'doctor') THEN
    RAISE EXCEPTION 'Only nurses and doctors give handovers.' USING ERRCODE = '42501';
  END IF;
  BEGIN
    v_to := nullif(d ->> 'to_user_id', '')::uuid;
    v_unit := nullif(d ->> 'unit_id', '')::uuid;
    v_date := coalesce(nullif(d ->> 'shift_date', '')::date, (now() AT TIME ZONE 'Africa/Lagos')::date);
  EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION 'Enter a valid receiver, department and date.' USING ERRCODE = '22023';
  END;
  IF coalesce(d ->> 'shift', '') NOT IN ('morning', 'afternoon', 'night') THEN
    RAISE EXCEPTION 'Choose the shift: morning, afternoon or night.' USING ERRCODE = '22023';
  END IF;
  IF v_to IS NULL OR v_to = auth.uid() OR NOT (public.hospital_member_modules(p_business_id, v_to) && ARRAY['triage', 'doctor']) THEN
    RAISE EXCEPTION 'Hand over to another nurse or doctor of this hospital.' USING ERRCODE = '22023';
  END IF;
  IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hospital_units u WHERE u.id = v_unit AND u.business_id = p_business_id AND u.active) THEN
    RAISE EXCEPTION 'Choose an active department of this hospital.' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(d ->> 'summary', '')) > 1000 THEN
    RAISE EXCEPTION 'Keep the summary to 1,000 characters.' USING ERRCODE = '22023';
  END IF;
  SELECT m ->> 'name' INTO v_name FROM jsonb_array_elements(public.hospital_care_members(p_business_id)) m WHERE (m ->> 'user_id')::uuid = v_to;
  INSERT INTO public.hospital_handovers (business_id, unit_id, shift_date, shift, from_user_id, from_name, to_user_id, to_name, summary)
  VALUES (p_business_id, v_unit, v_date, d ->> 'shift', auth.uid(), public.hospital_me(p_business_id) ->> 'name', v_to, coalesce(v_name, 'Colleague'),
          nullif(btrim(coalesce(d ->> 'summary', '')), ''))
  RETURNING id INTO v_id;
  PERFORM public.hospital_audit(p_business_id, 'create', 'handover', v_id::text, NULL, jsonb_build_object('shift', d ->> 'shift', 'shift_date', v_date));
  RETURN public.hospital_handover_json(v_id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.create_handover(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_handover(uuid, jsonb) TO authenticated, service_role;

-- Lock a draft handover for its author. Internal.
CREATE OR REPLACE FUNCTION public.hospital_handover_draft(p_id uuid)
RETURNS public.hospital_handovers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  h public.hospital_handovers%ROWTYPE;
BEGIN
  SELECT * INTO h FROM public.hospital_handovers WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR h.from_user_id IS DISTINCT FROM auth.uid() OR NOT public.hospital_member(h.business_id) THEN
    RAISE EXCEPTION 'Only whoever is giving this handover can change it.' USING ERRCODE = '42501';
  END IF;
  IF h.status <> 'draft' THEN
    RAISE EXCEPTION 'A handover that has been given cannot be changed.' USING ERRCODE = '42501';
  END IF;
  RETURN h;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_handover_draft(uuid) FROM PUBLIC, anon, authenticated;

-- Add or edit one patient's entry (SBAR), with optionally a task for the receiver (created when the handover is
-- given). Both giver and receiver must have the visit in scope.
CREATE OR REPLACE FUNCTION public.save_handover_item(p_handover_id uuid, p_item jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  h     public.hospital_handovers%ROWTYPE := public.hospital_handover_draft(p_handover_id);
  i     jsonb := coalesce(p_item, '{}'::jsonb);
  v_pt  uuid;
  v_cl  uuid;
  v_due timestamptz;
  k     text;
BEGIN
  BEGIN
    v_pt := (i ->> 'patient_id')::uuid;
    v_due := nullif(i ->> 'task_due_at', '')::timestamptz;
  EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION 'Enter a valid patient and task time.' USING ERRCODE = '22023';
  END;
  SELECT e.client_id INTO v_cl FROM public.encounters e WHERE e.id = v_pt AND e.business_id = h.business_id;
  IF NOT FOUND OR NOT public.hospital_visit_in_scope(v_pt) THEN
    RAISE EXCEPTION 'You do not have access to that patient.' USING ERRCODE = '42501';
  END IF;
  IF NOT public.hospital_visit_in_scope_of(v_pt, public.hospital_user_email(h.to_user_id)) THEN
    RAISE EXCEPTION 'The receiver does not have access to that patient''s department.' USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(i ->> 'situation', '')), '') IS NULL OR nullif(btrim(coalesce(i ->> 'recommendation', '')), '') IS NULL THEN
    RAISE EXCEPTION 'Give at least the situation and what the receiver should do.' USING ERRCODE = '22023';
  END IF;
  FOREACH k IN ARRAY ARRAY['situation', 'background', 'assessment', 'recommendation'] LOOP
    IF length(coalesce(i ->> k, '')) > (CASE WHEN k = 'situation' THEN 500 ELSE 1000 END) THEN
      RAISE EXCEPTION 'The % is too long.', k USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF coalesce(i ->> 'risk', 'routine') NOT IN ('routine', 'watch', 'high') THEN
    RAISE EXCEPTION 'The risk is routine, watch or high.' USING ERRCODE = '22023';
  END IF;
  IF (nullif(btrim(coalesce(i ->> 'task_title', '')), '') IS NULL) <> (v_due IS NULL) THEN
    RAISE EXCEPTION 'A task for the receiver needs both a title and a due time.' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(i ->> 'task_title', '')) > 160 OR coalesce(i ->> 'task_priority', 'normal') NOT IN ('low', 'normal', 'high', 'urgent') THEN
    RAISE EXCEPTION 'A task title is up to 160 characters, with a priority of low, normal, high or urgent.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.hospital_handover_items (handover_id, business_id, patient_id, client_id, situation, background, assessment, recommendation, risk,
                                              task_title, task_due_at, task_priority)
  VALUES (h.id, h.business_id, v_pt, v_cl, btrim(i ->> 'situation'), nullif(btrim(coalesce(i ->> 'background', '')), ''),
          nullif(btrim(coalesce(i ->> 'assessment', '')), ''), btrim(i ->> 'recommendation'), coalesce(i ->> 'risk', 'routine'),
          nullif(btrim(coalesce(i ->> 'task_title', '')), ''), v_due, CASE WHEN v_due IS NOT NULL THEN coalesce(i ->> 'task_priority', 'normal') END)
  ON CONFLICT (handover_id, patient_id) DO UPDATE
    SET situation = EXCLUDED.situation, background = EXCLUDED.background, assessment = EXCLUDED.assessment, recommendation = EXCLUDED.recommendation,
        risk = EXCLUDED.risk, task_title = EXCLUDED.task_title, task_due_at = EXCLUDED.task_due_at, task_priority = EXCLUDED.task_priority,
        updated_at = now();
  RETURN public.hospital_handover_json(h.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.save_handover_item(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_handover_item(uuid, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.remove_handover_item(p_item_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_h uuid;
  h   public.hospital_handovers%ROWTYPE;
BEGIN
  SELECT i.handover_id INTO v_h FROM public.hospital_handover_items i WHERE i.id = p_item_id;
  h := public.hospital_handover_draft(v_h);
  DELETE FROM public.hospital_handover_items WHERE id = p_item_id;
  RETURN public.hospital_handover_json(h.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.remove_handover_item(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_handover_item(uuid) TO authenticated, service_role;

-- Give the handover: it can no longer change; the items' tasks are created for the receiver, who is notified.
CREATE OR REPLACE FUNCTION public.give_handover(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  h public.hospital_handovers%ROWTYPE := public.hospital_handover_draft(p_id);
  i public.hospital_handover_items%ROWTYPE;
  t jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.hospital_handover_items x WHERE x.handover_id = h.id) THEN
    RAISE EXCEPTION 'Add at least one patient before giving the handover.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.hospital_handovers SET status = 'given', given_at = now() WHERE id = h.id;
  PERFORM set_config('carehub.handover_giving', 'on', true);
  FOR i IN SELECT * FROM public.hospital_handover_items x WHERE x.handover_id = h.id AND x.task_title IS NOT NULL ORDER BY x.created_at LOOP
    t := public.create_hospital_task(h.business_id, jsonb_build_object('title', i.task_title, 'owner_user_id', h.to_user_id,
           'due_at', greatest(i.task_due_at, now()), 'priority', i.task_priority, 'patient_id', i.patient_id, 'source', 'handover', 'source_id', h.id,
           'detail', 'From the ' || h.shift || ' handover of ' || to_char(h.shift_date, 'DD Mon YYYY') || '.'));
    UPDATE public.hospital_handover_items SET task_id = (t ->> 'id')::uuid WHERE id = i.id;
  END LOOP;
  PERFORM set_config('carehub.handover_giving', 'off', true);
  PERFORM public.hospital_notify_member(h.business_id, h.to_user_id, 'handover', 'Handover for you (' || h.shift || ')',
                                        'From ' || h.from_name || '. Read and acknowledge it in Care Coordination.');
  PERFORM public.hospital_audit(h.business_id, 'give', 'handover', h.id::text, NULL,
                                jsonb_build_object('items', (SELECT count(*) FROM public.hospital_handover_items x WHERE x.handover_id = h.id)));
  RETURN public.hospital_handover_json(h.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.give_handover(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.give_handover(uuid) TO authenticated, service_role;

-- The receiver acknowledges they have read it (optionally with a note).
CREATE OR REPLACE FUNCTION public.acknowledge_handover(p_id uuid, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  h public.hospital_handovers%ROWTYPE;
BEGIN
  SELECT * INTO h FROM public.hospital_handovers WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR h.to_user_id IS DISTINCT FROM auth.uid() OR NOT public.hospital_member(h.business_id) THEN
    RAISE EXCEPTION 'Only the person the handover is for can acknowledge it.' USING ERRCODE = '42501';
  END IF;
  IF h.status <> 'given' THEN
    RAISE EXCEPTION 'Only a handover that has been given can be acknowledged, once.' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(p_note, '')) > 500 THEN
    RAISE EXCEPTION 'Keep the note to 500 characters.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.hospital_handovers SET status = 'acknowledged', acknowledged_at = now(), ack_note = nullif(btrim(coalesce(p_note, '')), '') WHERE id = h.id;
  PERFORM public.hospital_audit(h.business_id, 'acknowledge', 'handover', h.id::text, NULL, '{}'::jsonb);
  RETURN public.hospital_handover_json(h.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.acknowledge_handover(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acknowledge_handover(uuid, text) TO authenticated, service_role;

-- Handovers: 'mine' (given by or to me, last 14 days of shifts and anything not acknowledged) or 'all' (the
-- hospital's last 14 days, for nurses, doctors and configurers).
CREATE OR REPLACE FUNCTION public.hospital_handover_list(p_business_id uuid, p_scope text DEFAULT 'mine')
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT (public.hospital_can(p_business_id, 'triage', 'doctor') OR public.hospital_can_configure(p_business_id)) THEN
    RAISE EXCEPTION 'Only nurses, doctors and hospital administrators see handovers.' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(public.hospital_handover_json(h.id, false) ORDER BY h.shift_date DESC, h.created_at DESC), '[]'::jsonb)
            FROM public.hospital_handovers h
           WHERE h.business_id = p_business_id
             AND (h.shift_date >= (now() AT TIME ZONE 'Africa/Lagos')::date - 14 OR h.status <> 'acknowledged')
             AND (p_scope = 'all' OR h.from_user_id = auth.uid() OR h.to_user_id = auth.uid())
             AND (h.status <> 'draft' OR h.from_user_id = auth.uid())
             AND public.hospital_handover_visible(h));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_handover_list(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_handover_list(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_handover_detail(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  h public.hospital_handovers%ROWTYPE;
BEGIN
  SELECT * INTO h FROM public.hospital_handovers WHERE id = p_id;
  IF NOT FOUND OR NOT public.hospital_handover_visible(h) OR (h.status = 'draft' AND h.from_user_id IS DISTINCT FROM auth.uid()) THEN
    RAISE EXCEPTION 'You do not have access to this handover.' USING ERRCODE = '42501';
  END IF;
  RETURN public.hospital_handover_json(h.id, true);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_handover_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_handover_detail(uuid) TO authenticated, service_role;

-- ── 11. The job: reminders, notifications, retries, escalation; monitored ───

CREATE TABLE IF NOT EXISTS public.hospital_job_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job          text NOT NULL CHECK (job = 'continuity'),
  business_id  uuid REFERENCES public.businesses(id) ON DELETE CASCADE,
  started_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at  timestamptz,
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'partial', 'failed', 'skipped')),
  counts       jsonb NOT NULL DEFAULT '{}'::jsonb,
  errors       jsonb NOT NULL DEFAULT '[]'::jsonb,
  triggered_by uuid
);
CREATE INDEX IF NOT EXISTS hospital_job_runs_started_idx ON public.hospital_job_runs (job, started_at DESC);
ALTER TABLE public.hospital_job_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hospital_job_runs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.hospital_job_runs TO service_role;

-- Step 1: appointments with no arrival by the start plus each hospital's grace become missed.
CREATE OR REPLACE FUNCTION public.hospital_job_mark_missed(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r      record;
  v_n    int := 0;
  v_errs jsonb := '[]'::jsonb;
BEGIN
  FOR r IN SELECT a.id FROM public.appointments a JOIN public.businesses b ON b.id = a.business_id AND b.business_type = 'hospital'
            WHERE a.status = 'confirmed' AND a.starts_at IS NOT NULL AND a.starts_at < now() - interval '5 minutes'
              AND (p_business_id IS NULL OR a.business_id = p_business_id)
              AND a.starts_at + make_interval(mins => (public.hospital_continuity_settings(a.business_id) ->> 'missed_grace_minutes')::int) <= now()
            ORDER BY a.starts_at LIMIT 500 LOOP
    BEGIN
      PERFORM public.hospital_miss_appointment(r.id);
      v_n := v_n + 1;
    EXCEPTION WHEN others THEN
      v_errs := v_errs || jsonb_build_array(jsonb_build_object('step', 'missed', 'id', r.id, 'error', left(SQLERRM, 200)));
    END;
  END LOOP;
  RETURN jsonb_build_object('missed', v_n, 'errors', v_errs);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_job_mark_missed(uuid) FROM PUBLIC, anon, authenticated;

-- Step 2: reminders, review reminders and follow-up messages that are due, each once (idempotency keys).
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
              AND e.status NOT IN ('at_reception', 'at_triage', 'at_doctor', 'at_lab', 'at_pharmacy', 'admitted')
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

-- Step 3: send what is due (new messages and retries).
CREATE OR REPLACE FUNCTION public.hospital_job_dispatch(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r      record;
  v_st   text;
  v_out  jsonb := '{}'::jsonb;
  v_errs jsonb := '[]'::jsonb;
BEGIN
  FOR r IN SELECT m.id FROM public.hospital_communications m
            WHERE m.status IN ('scheduled', 'retry_wait') AND coalesce(m.next_attempt_at, m.scheduled_for) <= now()
              AND (p_business_id IS NULL OR m.business_id = p_business_id)
            ORDER BY coalesce(m.next_attempt_at, m.scheduled_for) LIMIT 500 LOOP
    BEGIN
      v_st := public.hospital_comm_dispatch(r.id);
      IF v_st IS NOT NULL THEN
        v_out := jsonb_set(v_out, ARRAY[v_st], to_jsonb(coalesce((v_out ->> v_st)::int, 0) + 1));
      END IF;
    EXCEPTION WHEN others THEN
      v_errs := v_errs || jsonb_build_array(jsonb_build_object('step', 'dispatch', 'id', r.id, 'error', left(SQLERRM, 200)));
    END;
  END LOOP;
  RETURN jsonb_build_object('dispatched', v_out, 'errors', v_errs);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_job_dispatch(uuid) FROM PUBLIC, anon, authenticated;

-- The job: all hospitals (from pg_cron) or one (a configurer's "Run now"). One run at a time (advisory lock); each step
-- runs in its own block so a failing step is recorded and the others still run; every run is a row.
CREATE OR REPLACE FUNCTION public.hospital_continuity_tick(p_business_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_run    uuid;
  v_counts jsonb := '{}'::jsonb;
  v_errs   jsonb := '[]'::jsonb;
  v_step   jsonb;
  v_status text;
  s        text;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('hospital_continuity_tick')) THEN
    INSERT INTO public.hospital_job_runs (job, business_id, status, finished_at, triggered_by)
    VALUES ('continuity', p_business_id, 'skipped', clock_timestamp(), auth.uid())
    RETURNING id INTO v_run;
    RETURN jsonb_build_object('run_id', v_run, 'status', 'skipped');
  END IF;
  INSERT INTO public.hospital_job_runs (job, business_id, triggered_by) VALUES ('continuity', p_business_id, auth.uid()) RETURNING id INTO v_run;
  FOREACH s IN ARRAY ARRAY['missed', 'generate', 'dispatch', 'email_sync', 'tasks'] LOOP
    BEGIN
      v_step := CASE s
        WHEN 'missed' THEN public.hospital_job_mark_missed(p_business_id)
        WHEN 'generate' THEN public.hospital_job_generate(p_business_id)
        WHEN 'dispatch' THEN public.hospital_job_dispatch(p_business_id)
        WHEN 'email_sync' THEN public.hospital_comm_sync_email(p_business_id)
        WHEN 'tasks' THEN public.hospital_escalate_overdue_tasks(p_business_id) END;
      v_errs := v_errs || coalesce(v_step -> 'errors', '[]'::jsonb);
      v_counts := v_counts || jsonb_build_object(s, v_step - 'errors');
    EXCEPTION WHEN others THEN
      v_errs := v_errs || jsonb_build_array(jsonb_build_object('step', s, 'error', left(SQLERRM, 300)));
      v_counts := v_counts || jsonb_build_object(s, 'failed');
    END;
  END LOOP;
  v_status := CASE WHEN jsonb_array_length(v_errs) = 0 THEN 'ok'
                   WHEN (SELECT count(*) FROM jsonb_each(v_counts) x WHERE x.value = '"failed"'::jsonb) = 5 THEN 'failed'
                   ELSE 'partial' END;
  UPDATE public.hospital_job_runs SET finished_at = clock_timestamp(), status = v_status, counts = v_counts,
                                      errors = (SELECT coalesce(jsonb_agg(e), '[]'::jsonb) FROM (SELECT e FROM jsonb_array_elements(v_errs) e LIMIT 50) x)
   WHERE id = v_run;
  DELETE FROM public.hospital_job_runs WHERE job = 'continuity' AND started_at < now() - interval '30 days';
  RETURN jsonb_build_object('run_id', v_run, 'status', v_status, 'counts', v_counts, 'errors', v_errs);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_continuity_tick(uuid) FROM PUBLIC, anon, authenticated;

-- Run the job now for one hospital (a configurer).
CREATE OR REPLACE FUNCTION public.run_hospital_continuity(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT public.hospital_can_configure(p_business_id) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can run the reminders job by hand.' USING ERRCODE = '42501';
  END IF;
  RETURN public.hospital_continuity_tick(p_business_id);
END;
$$;
REVOKE ALL ON FUNCTION public.run_hospital_continuity(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.run_hospital_continuity(uuid) TO authenticated, service_role;

-- Monitoring for a hospital: whether the job is scheduled and running, its recent failures, and this hospital's
-- messages and overdue tasks. Reception and configurers.
CREATE OR REPLACE FUNCTION public.hospital_continuity_health(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_sched boolean := false;
  v_last  public.hospital_job_runs%ROWTYPE;
BEGIN
  IF NOT (public.hospital_can(p_business_id, 'reception') OR public.hospital_can_configure(p_business_id)) THEN
    RAISE EXCEPTION 'Only reception and hospital administrators see the reminders job.' USING ERRCODE = '42501';
  END IF;
  IF to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM cron.job WHERE jobname = ''hospital-continuity'' AND active)' INTO v_sched;
  END IF;
  SELECT * INTO v_last FROM public.hospital_job_runs WHERE job = 'continuity' AND status <> 'skipped' ORDER BY started_at DESC LIMIT 1;
  RETURN jsonb_build_object(
    'scheduled', v_sched,
    'last_run', CASE WHEN v_last.id IS NOT NULL THEN jsonb_build_object('started_at', v_last.started_at, 'finished_at', v_last.finished_at,
                                                                       'status', v_last.status, 'counts', v_last.counts) END,
    'last_ok_at', (SELECT max(started_at) FROM public.hospital_job_runs WHERE job = 'continuity' AND status = 'ok'),
    'stale', v_last.id IS NULL OR v_last.started_at < now() - interval '20 minutes',
    'failed_runs_24h', (SELECT count(*) FROM public.hospital_job_runs WHERE job = 'continuity' AND status IN ('failed', 'partial')
                                                                        AND started_at > now() - interval '24 hours'),
    'last_errors', (SELECT coalesce(jsonb_agg(e), '[]'::jsonb) FROM (
                      SELECT jsonb_build_object('at', r.started_at, 'step', x ->> 'step', 'error', x ->> 'error') e
                        FROM public.hospital_job_runs r CROSS JOIN LATERAL jsonb_array_elements(r.errors) x
                       WHERE r.job = 'continuity' AND r.started_at > now() - interval '24 hours'
                       ORDER BY r.started_at DESC LIMIT 10) y),
    'messages_7d', (SELECT coalesce(jsonb_object_agg(s.status, s.n), '{}'::jsonb) FROM (
                      SELECT m.status, count(*) n FROM public.hospital_communications m
                       WHERE m.business_id = p_business_id AND m.created_at > now() - interval '7 days' GROUP BY m.status) s),
    'overdue_tasks', (SELECT count(*) FROM public.hospital_tasks t WHERE t.business_id = p_business_id AND t.status IN ('open', 'in_progress') AND t.due_at < now()),
    'sms_configured', false);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_continuity_health(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_continuity_health(uuid) TO authenticated, service_role;

-- ── 12. Email event and schedule ────────────────────────────────────────────

INSERT INTO public.email_event_catalog (app, event_key, template_key, subject_template, from_email, reply_to, payload_schema, enabled,
                                        required_for_business, category, rollout_mode)
VALUES ('carehub', 'hospital_patient_message', 'hospital_patient_message', 'CareHub: a message from {{facility_name}}',
        'CareHub <support@mail.carefindhub.com>', 'support@mail.carefindhub.com',
        '{"type": "object", "required": ["facility_name", "message"], "properties": {"facility_name": {"type": "string", "maxLength": 120},
          "message": {"type": "string", "maxLength": 320}}, "additionalProperties": false}'::jsonb,
        true, false, 'transactional', 'live')
ON CONFLICT (app, event_key) DO NOTHING;

-- Every 5 minutes, inside the database (no secrets, no outbound call). Where pg_cron is not installed (local test
-- databases) nothing is scheduled.
DO $schedule$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'hospital-continuity') THEN
      PERFORM cron.unschedule('hospital-continuity');
    END IF;
    PERFORM cron.schedule('hospital-continuity', '*/5 * * * *', 'SELECT public.hospital_continuity_tick()');
  END IF;
END
$schedule$;
