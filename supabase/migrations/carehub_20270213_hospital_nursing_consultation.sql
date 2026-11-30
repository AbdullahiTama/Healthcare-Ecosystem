-- ============================================================================
-- Hospital Model: nursing/triage and doctor consultation workflows. Triage
-- assessments with reassessment, pain, the facility's observations and its
-- configurable triage scale; escalation to the doctor; care plans; the nursing
-- and doctor queues; the structured consultation with specialty templates and
-- a booked follow-up; the doctor's clinical context
-- (docs/architecture/Hospital-Nursing-and-Consultation.md)
--
-- STATUS: APPLIED 2026-11-30 as versions 20261130100041, 20261130100200,
--   20261130100301 and 20261130100447 (four parts, statements unchanged, whole-
--   line comments removed). Pre-check: complete_hospital_consultation,
--   hospital_encounter_summary (carehub_20270211) and hospital_patient_timeline
--   (carehub_20270212) matched their committed definitions; the new tables were
--   absent; no configuration versions. After: all 23 function bodies match this
--   file; the 2 live triage rows have assessed_at; no INSERT grant on triage or
--   consultations for authenticated.
--   Live probe (rolled back) as the QA hospital's real roles: the owner's empty
--   scale refused at approval, then a scale and a template activated; the
--   emergency first in the nurse's queue (reception sees no queue); triage
--   without a concern or with a level not on the scale refused; recorded with
--   its priority, a 15-minute reassessment and the nurse's name, escalated; the
--   nurse refused a consultation and the escalation response; the escalated
--   patient first for the doctor, with the context; the doctor refused triage
--   and configuration; consultation without a plan or the required template
--   section refused, then saved (presenting complaint from triage, plan,
--   follow-up, section); after the lab the patient was back with the doctor;
--   reassessment recorded; delayed care and an unreasoned correction refused;
--   the database owner could not edit the assessment; the pharmacist and
--   another hospital's owner saw and changed nothing. No probe rows left.
--   Tested on PGlite (apps/carefind/src/test/hospital/hospitalNursingConsultation.db.test.js).
--
-- FIX
-- ---
-- 1. Configuration (hospital_config_versions, Phase 1; drafted, approved and
--    activated in Hospital Setup by the Owner or a hospital administrator):
--    form/triage_scale (levels: code, label, rank 1 = most urgent, optional
--    reassessment minutes), form/nursing_observations (code, label, unit,
--    number or text, limits), template/consultation.<specialty> (name,
--    specialty, sections with key, label, hint, required). Their shape is
--    checked when a version is approved (hospital_config_shape_check); a draft
--    may be incomplete. Nothing clinical is
--    supplied: until a hospital activates its scale, three neutral levels
--    (Immediate, Urgent, Standard; no criteria, no times) are offered and the
--    screens say the scale is not configured. hospital_clinical_forms(business)
--    returns what is in use (templates to doctors only).
-- 2. Triage assessments: triage gains assessment_kind (initial, reassessment),
--    relevant_history, pain score 0-10 / location / character, priority (code,
--    label, rank, scale version), assessed_at, reassess_due_at, nurse_staff_id;
--    triage_observations holds the facility's observations. Written only by
--    record_triage_assessment (triage module, unit scope): the initial one needs
--    the presenting concern, a priority on the scale and at least one vital sign
--    or observation, and sends the patient to the doctor; reassessments are
--    recorded while the patient is under care. Recorded assessments never
--    change (any path); triage_amendments (amend_triage_assessment) holds
--    addenda and corrections with a reason. assign_triage_nurse sets the visit's
--    nurse (encounters.assigned_nurse_staff_id); hospital_nurses lists them.
-- 3. Escalations: clinical_escalations (urgent / emergency, reason), raised by
--    triage with an assessment or on their own (raise_clinical_escalation);
--    acknowledged and resolved (with what was done) only by a doctor
--    (respond_clinical_escalation). What was raised never changes.
-- 4. Care plans: care_plan_items (need, goal, intervention, rationale,
--    frequency, responsible nurse or doctor, review date, status) and
--    care_plan_events (done, delayed, omitted (reason), evaluation (text),
--    completed, discontinued (reason)); by triage or a doctor; items never
--    change except closing; events never change. hospital_care_plan(visit).
-- 5. Queues: hospital_nursing_queue (waiting and under-care visits: priority,
--    assigned nurse, triage status, reassessment due and overdue, open
--    escalations, care plan reviews due; waiting emergencies first, then rank
--    and arrival) and hospital_doctor_queue (escalated first, then rank).
-- 6. Consultation: complete_hospital_consultation (unchanged signature) also
--    keeps the presenting complaint (the doctor's, else triage's; required),
--    review of systems, assessment, management plan (required when sent), the
--    referral destination (required for a referral), a specialty template's
--    sections (consultation_sections; required sections enforced) and books
--    the follow-up (follow_ups) it used to drop. Consultations and their
--    sections never change; consultation_addenda (Phase 3) amend them.
-- 7. hospital_encounter_summary adds the visit's assessments with observations
--    and amendments, active allergies, escalations, care plan, and for doctors
--    the patient's medicines of the last 90 days. hospital_patient_timeline
--    adds escalations and care plan items and labels reassessments.
-- 8. Direct INSERT on triage and consultations is withdrawn (functions only).
--
-- SECURITY IMPLICATIONS
-- Nurses get no doctor function: escalation responses, consultations,
-- templates and medicines stay with the Doctor module; doctors get no
-- configuration (hospital_can_configure) and no triage writes. Every new table
-- has RLS, no anon access and no client writes; reads follow the triage/doctor
-- modules and the unit scope. Writes narrow (item 8).
--
-- ROLLBACK
-- Re-run complete_hospital_consultation and hospital_encounter_summary
-- (carehub_20270211) and hospital_patient_timeline (carehub_20270212); restore
-- the "triage: record" and "consultations: record" policies and INSERT grants
-- (carehub_20270208); DROP the new functions and triggers; keep the tables and
-- columns (clinical evidence).
-- ============================================================================

-- ── 1. Facility configuration of nursing and consultation forms ──────────────
-- Shapes of the configuration this migration reads (hospital_config_versions, Phase 1). The hospital writes them in
-- Hospital Setup; a definition of a known key that does not have this shape cannot be approved (so never activated).
--   form / triage_scale          {"levels": [{"code", "label", "rank", "reassess_minutes"?}]}  1-10 levels
--   form / nursing_observations  {"items": [{"code", "label", "unit"?, "kind": "number"|"text", "min"?, "max"?}]}  up to 40
--   template / consultation.<x>  {"name", "specialty", "sections": [{"key", "label", "hint"?, "required"?}]}  1-30 sections
-- No clinical content is supplied here: the levels, observations and templates are the hospital's own.

CREATE OR REPLACE FUNCTION public.hospital_config_shape_problem(p_type text, p_key text, p_def jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  x jsonb;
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
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_shape_problem(text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_config_shape_problem(text, text, jsonb) TO authenticated, service_role;

-- Checked when a version leaves draft (approval): a draft may be incomplete while it is written, and an approved
-- version can no longer change (Phase 1), so every approved or active definition has the shape.
CREATE OR REPLACE FUNCTION public.hospital_config_shape_check()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_problem text;
BEGIN
  IF NEW.status = 'draft' THEN
    RETURN NEW;
  END IF;
  v_problem := public.hospital_config_shape_problem(NEW.config_type, NEW.config_key, NEW.definition);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_shape_check() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_config_shape_check ON public.hospital_config_versions;
CREATE TRIGGER hospital_config_shape_check BEFORE INSERT OR UPDATE ON public.hospital_config_versions
  FOR EACH ROW EXECUTE FUNCTION public.hospital_config_shape_check();

-- The active definition of a key, or NULL.
CREATE OR REPLACE FUNCTION public.hospital_active_config(p_business_id uuid, p_type text, p_key text)
RETURNS public.hospital_config_versions
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT v.* FROM public.hospital_config_versions v
   WHERE v.business_id = p_business_id AND v.config_type = p_type AND v.config_key = p_key AND v.status = 'active'
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.hospital_active_config(uuid, text, text) FROM PUBLIC, anon, authenticated;

-- Priority levels used until the hospital activates its own triage scale: three neutral levels with no criteria and
-- no reassessment times (the nurse sets the time). They are not a triage protocol.
CREATE OR REPLACE FUNCTION public.hospital_default_triage_levels()
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT '[{"code": "immediate", "label": "Immediate", "rank": 1}, {"code": "urgent", "label": "Urgent", "rank": 2}, {"code": "standard", "label": "Standard", "rank": 3}]'::jsonb
$$;
REVOKE ALL ON FUNCTION public.hospital_default_triage_levels() FROM PUBLIC, anon, authenticated;

-- What the nursing and doctor screens need of the configuration: the triage scale in use (the active one, or the
-- default levels, marked configured=false), the facility's observations and the active consultation templates.
CREATE OR REPLACE FUNCTION public.hospital_clinical_forms(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  s public.hospital_config_versions;
  o public.hospital_config_versions;
BEGIN
  IF NOT public.hospital_can(p_business_id, 'triage', 'doctor') THEN
    RAISE EXCEPTION 'Only clinical staff of this hospital can read its clinical forms.' USING ERRCODE = '42501';
  END IF;
  s := public.hospital_active_config(p_business_id, 'form', 'triage_scale');
  o := public.hospital_active_config(p_business_id, 'form', 'nursing_observations');
  RETURN jsonb_build_object(
    'triage_scale', CASE WHEN s.id IS NOT NULL
                      THEN jsonb_build_object('configured', true, 'version_id', s.id, 'version', s.version, 'levels', s.definition -> 'levels')
                      ELSE jsonb_build_object('configured', false, 'version_id', NULL, 'version', NULL, 'levels', public.hospital_default_triage_levels()) END,
    'observations', CASE WHEN o.id IS NOT NULL THEN jsonb_build_object('version_id', o.id, 'items', o.definition -> 'items')
                      ELSE jsonb_build_object('version_id', NULL, 'items', '[]'::jsonb) END,
    'templates', CASE WHEN public.hospital_can(p_business_id, 'doctor') THEN (
                   SELECT coalesce(jsonb_agg(jsonb_build_object('key', v.config_key, 'version_id', v.id, 'version', v.version,
                            'name', v.definition ->> 'name', 'specialty', v.definition ->> 'specialty', 'sections', v.definition -> 'sections')
                            ORDER BY v.definition ->> 'specialty', v.definition ->> 'name'), '[]'::jsonb)
                     FROM public.hospital_config_versions v
                    WHERE v.business_id = p_business_id AND v.config_type = 'template' AND v.config_key LIKE 'consultation.%' AND v.status = 'active')
                   ELSE '[]'::jsonb END);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_clinical_forms(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_clinical_forms(uuid) TO authenticated, service_role;

-- ── 2. Triage assessments (initial and reassessment) ─────────────────────────

ALTER TABLE public.triage ADD COLUMN IF NOT EXISTS assessment_kind text NOT NULL DEFAULT 'initial';
ALTER TABLE public.triage ADD COLUMN IF NOT EXISTS relevant_history text;
ALTER TABLE public.triage ADD COLUMN IF NOT EXISTS pain_score integer;
ALTER TABLE public.triage ADD COLUMN IF NOT EXISTS pain_location text;
ALTER TABLE public.triage ADD COLUMN IF NOT EXISTS pain_character text;
ALTER TABLE public.triage ADD COLUMN IF NOT EXISTS priority_code text;
ALTER TABLE public.triage ADD COLUMN IF NOT EXISTS priority_label text;
ALTER TABLE public.triage ADD COLUMN IF NOT EXISTS priority_rank integer;
ALTER TABLE public.triage ADD COLUMN IF NOT EXISTS scale_version_id uuid REFERENCES public.hospital_config_versions(id);
ALTER TABLE public.triage ADD COLUMN IF NOT EXISTS assessed_at timestamptz;
ALTER TABLE public.triage ADD COLUMN IF NOT EXISTS reassess_due_at timestamptz;
ALTER TABLE public.triage ADD COLUMN IF NOT EXISTS nurse_staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL;
UPDATE public.triage SET assessed_at = created_at WHERE assessed_at IS NULL;
ALTER TABLE public.triage ALTER COLUMN assessed_at SET DEFAULT now();
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'triage_assessment_kind_check') THEN
    ALTER TABLE public.triage ADD CONSTRAINT triage_assessment_kind_check CHECK (assessment_kind IN ('initial', 'reassessment'));
    ALTER TABLE public.triage ADD CONSTRAINT triage_pain_score_check CHECK (pain_score IS NULL OR pain_score BETWEEN 0 AND 10);
    ALTER TABLE public.triage ADD CONSTRAINT triage_text_lengths CHECK (length(coalesce(relevant_history, '')) <= 4000
      AND length(coalesce(pain_location, '')) <= 200 AND length(coalesce(pain_character, '')) <= 200);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS triage_patient_assessed_idx ON public.triage (patient_id, assessed_at DESC);

-- The facility's own observations recorded with an assessment, one row each.
CREATE TABLE IF NOT EXISTS public.triage_observations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  triage_id    uuid NOT NULL REFERENCES public.triage(id),
  patient_id   uuid NOT NULL REFERENCES public.encounters(id),
  business_id  uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  code         text NOT NULL,
  label        text NOT NULL,
  value        text NOT NULL CHECK (btrim(value) <> '' AND length(value) <= 40),
  unit         text,
  config_version_id uuid REFERENCES public.hospital_config_versions(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS triage_observations_triage_idx ON public.triage_observations (triage_id);
CREATE INDEX IF NOT EXISTS triage_observations_patient_idx ON public.triage_observations (patient_id);

-- Addenda and corrections to a recorded assessment; the assessment itself never changes.
CREATE TABLE IF NOT EXISTS public.triage_amendments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  triage_id    uuid NOT NULL REFERENCES public.triage(id),
  patient_id   uuid NOT NULL REFERENCES public.encounters(id),
  business_id  uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('addendum', 'correction')),
  body         text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 4000),
  reason       text CHECK (reason IS NULL OR length(reason) <= 500),
  author_id    uuid,
  author_name  text,
  author_role  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT triage_amendments_correction_reason CHECK (kind <> 'correction' OR nullif(btrim(coalesce(reason, '')), '') IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS triage_amendments_triage_idx ON public.triage_amendments (triage_id);

-- Recorded clinical rows never change and are never deleted through any path (the database owner included); later
-- information is a new row (a reassessment, an amendment, an addendum).
CREATE OR REPLACE FUNCTION public.hospital_clinical_row_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A recorded % cannot be deleted.', replace(TG_TABLE_NAME, '_', ' ') USING ERRCODE = '42501';
  END IF;
  RAISE EXCEPTION 'A recorded % cannot be changed; add an amendment or record a new one.', replace(TG_TABLE_NAME, '_', ' ') USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_clinical_row_immutable() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_clinical_row_immutable ON public.triage;
CREATE TRIGGER hospital_clinical_row_immutable BEFORE UPDATE ON public.triage
  FOR EACH ROW EXECUTE FUNCTION public.hospital_clinical_row_immutable();
DROP TRIGGER IF EXISTS hospital_clinical_row_immutable ON public.consultations;
CREATE TRIGGER hospital_clinical_row_immutable BEFORE UPDATE ON public.consultations
  FOR EACH ROW EXECUTE FUNCTION public.hospital_clinical_row_immutable();
DROP TRIGGER IF EXISTS hospital_clinical_row_immutable ON public.triage_observations;
CREATE TRIGGER hospital_clinical_row_immutable BEFORE UPDATE OR DELETE ON public.triage_observations
  FOR EACH ROW EXECUTE FUNCTION public.hospital_clinical_row_immutable();
DROP TRIGGER IF EXISTS hospital_clinical_row_immutable ON public.triage_amendments;
CREATE TRIGGER hospital_clinical_row_immutable BEFORE UPDATE OR DELETE ON public.triage_amendments
  FOR EACH ROW EXECUTE FUNCTION public.hospital_clinical_row_immutable();

-- Triage and consultations are written only through their functions from now on (the app has used them since Phase 1).
DROP POLICY IF EXISTS "triage: record" ON public.triage;
DROP POLICY IF EXISTS "consultations: record" ON public.consultations;
REVOKE INSERT ON public.triage, public.consultations FROM authenticated;

-- ── 3. Escalations ───────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.clinical_escalations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id          uuid NOT NULL REFERENCES public.encounters(id),
  business_id         uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  triage_id           uuid REFERENCES public.triage(id),
  urgency             text NOT NULL CHECK (urgency IN ('urgent', 'emergency')),
  reason              text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 1000),
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  raised_by           uuid,
  raised_by_name      text,
  raised_role         text,
  raised_at           timestamptz NOT NULL DEFAULT now(),
  acknowledged_by_name text,
  acknowledged_at     timestamptz,
  resolved_by_name    text,
  resolved_at         timestamptz,
  resolution          text CHECK (resolution IS NULL OR length(resolution) <= 1000)
);
CREATE INDEX IF NOT EXISTS clinical_escalations_patient_idx ON public.clinical_escalations (patient_id);
CREATE INDEX IF NOT EXISTS clinical_escalations_open_idx ON public.clinical_escalations (business_id) WHERE status <> 'resolved';

-- Only the status moves (open -> acknowledged -> resolved), with who and when; what was raised never changes.
CREATE OR REPLACE FUNCTION public.clinical_escalations_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'An escalation cannot be deleted.' USING ERRCODE = '42501';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'acknowledged_by_name', 'acknowledged_at', 'resolved_by_name', 'resolved_at', 'resolution'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'acknowledged_by_name', 'acknowledged_at', 'resolved_by_name', 'resolved_at', 'resolution'])
     OR OLD.status = 'resolved'
     OR NOT ((OLD.status = 'open' AND NEW.status IN ('acknowledged', 'resolved')) OR (OLD.status = 'acknowledged' AND NEW.status = 'resolved')) THEN
    RAISE EXCEPTION 'An escalation is only acknowledged and then resolved.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.clinical_escalations_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS clinical_escalations_guard ON public.clinical_escalations;
CREATE TRIGGER clinical_escalations_guard BEFORE UPDATE OR DELETE ON public.clinical_escalations
  FOR EACH ROW EXECUTE FUNCTION public.clinical_escalations_guard();

-- ── 4. Care plans ────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.care_plan_items (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id            uuid NOT NULL REFERENCES public.encounters(id),
  client_id             uuid NOT NULL REFERENCES public.clients(id),
  business_id           uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  need                  text NOT NULL CHECK (btrim(need) <> '' AND length(need) <= 500),
  goal                  text NOT NULL CHECK (btrim(goal) <> '' AND length(goal) <= 500),
  intervention          text NOT NULL CHECK (btrim(intervention) <> '' AND length(intervention) <= 1000),
  rationale             text CHECK (rationale IS NULL OR length(rationale) <= 1000),
  frequency             text CHECK (frequency IS NULL OR length(frequency) <= 100),
  responsible_staff_id  uuid REFERENCES public.staff(id) ON DELETE SET NULL,
  responsible_name      text,
  review_date           date,
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'discontinued')),
  created_by            uuid,
  created_by_name       text,
  created_role          text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  closed_at             timestamptz,
  closed_by_name        text
);
CREATE INDEX IF NOT EXISTS care_plan_items_patient_idx ON public.care_plan_items (patient_id);

-- What a plan item says never changes; it is completed or discontinued (and a new item written if the plan changes).
CREATE OR REPLACE FUNCTION public.care_plan_items_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A care plan item cannot be deleted; discontinue it with a reason.' USING ERRCODE = '42501';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'closed_at', 'closed_by_name', 'client_id']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'closed_at', 'closed_by_name', 'client_id'])
     OR (OLD.status <> 'active' AND NEW.status IS DISTINCT FROM OLD.status) THEN
    RAISE EXCEPTION 'A care plan item cannot be changed; complete or discontinue it and add a new one.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.care_plan_items_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS care_plan_items_guard ON public.care_plan_items;
CREATE TRIGGER care_plan_items_guard BEFORE UPDATE OR DELETE ON public.care_plan_items
  FOR EACH ROW EXECUTE FUNCTION public.care_plan_items_guard();

CREATE TABLE IF NOT EXISTS public.care_plan_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id          uuid NOT NULL REFERENCES public.care_plan_items(id),
  patient_id       uuid NOT NULL REFERENCES public.encounters(id),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('done', 'delayed', 'omitted', 'evaluation', 'completed', 'discontinued')),
  note             text CHECK (note IS NULL OR length(note) <= 2000),
  reason           text CHECK (reason IS NULL OR length(reason) <= 500),
  recorded_by      uuid,
  recorded_by_name text,
  recorded_role    text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT care_plan_events_reason CHECK (kind NOT IN ('delayed', 'omitted', 'discontinued') OR nullif(btrim(coalesce(reason, '')), '') IS NOT NULL),
  CONSTRAINT care_plan_events_evaluation CHECK (kind <> 'evaluation' OR nullif(btrim(coalesce(note, '')), '') IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS care_plan_events_item_idx ON public.care_plan_events (item_id);
DROP TRIGGER IF EXISTS hospital_clinical_row_immutable ON public.care_plan_events;
CREATE TRIGGER hospital_clinical_row_immutable BEFORE UPDATE OR DELETE ON public.care_plan_events
  FOR EACH ROW EXECUTE FUNCTION public.hospital_clinical_row_immutable();

-- ── 5. Consultation fields, template sections, assigned nurse ────────────────

ALTER TABLE public.consultations ADD COLUMN IF NOT EXISTS presenting_complaint text;
ALTER TABLE public.consultations ADD COLUMN IF NOT EXISTS review_of_systems text;
ALTER TABLE public.consultations ADD COLUMN IF NOT EXISTS assessment text;
ALTER TABLE public.consultations ADD COLUMN IF NOT EXISTS management_plan text;
ALTER TABLE public.consultations ADD COLUMN IF NOT EXISTS template_key text;
ALTER TABLE public.consultations ADD COLUMN IF NOT EXISTS template_version_id uuid REFERENCES public.hospital_config_versions(id);
ALTER TABLE public.consultations ADD COLUMN IF NOT EXISTS follow_up_id uuid;

CREATE TABLE IF NOT EXISTS public.consultation_sections (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  consultation_id  uuid NOT NULL REFERENCES public.consultations(id),
  patient_id       uuid NOT NULL REFERENCES public.encounters(id),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  section_key      text NOT NULL,
  label            text NOT NULL,
  body             text NOT NULL CHECK (length(body) <= 8000),
  position         integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS consultation_sections_consultation_idx ON public.consultation_sections (consultation_id);
DROP TRIGGER IF EXISTS hospital_clinical_row_immutable ON public.consultation_sections;
CREATE TRIGGER hospital_clinical_row_immutable BEFORE UPDATE OR DELETE ON public.consultation_sections
  FOR EACH ROW EXECUTE FUNCTION public.hospital_clinical_row_immutable();

ALTER TABLE public.encounters ADD COLUMN IF NOT EXISTS assigned_nurse_staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL;

-- ── 6. Policies, grants and the shared triggers of the new tables ────────────

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['triage_observations', 'triage_amendments', 'clinical_escalations', 'care_plan_items', 'care_plan_events', 'consultation_sections'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO service_role', t);
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_row_matches_patient ON public.%I', t);
    EXECUTE format('CREATE TRIGGER hospital_row_matches_patient BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_row_matches_patient()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_audit_row ON public.%I', t);
    EXECUTE format('CREATE TRIGGER hospital_audit_row AFTER INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_audit_row()', t);
  END LOOP;
END $$;

DROP POLICY IF EXISTS "triage_observations: read" ON public.triage_observations;
CREATE POLICY "triage_observations: read" ON public.triage_observations FOR SELECT
  USING ((public.hospital_can(business_id, 'triage', 'doctor') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "triage_amendments: read" ON public.triage_amendments;
CREATE POLICY "triage_amendments: read" ON public.triage_amendments FOR SELECT
  USING ((public.hospital_can(business_id, 'triage', 'doctor') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "clinical_escalations: read" ON public.clinical_escalations;
CREATE POLICY "clinical_escalations: read" ON public.clinical_escalations FOR SELECT
  USING ((public.hospital_can(business_id, 'triage', 'doctor') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "care_plan_items: read" ON public.care_plan_items;
CREATE POLICY "care_plan_items: read" ON public.care_plan_items FOR SELECT
  USING ((public.hospital_can(business_id, 'triage', 'doctor') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "care_plan_events: read" ON public.care_plan_events;
CREATE POLICY "care_plan_events: read" ON public.care_plan_events FOR SELECT
  USING ((public.hospital_can(business_id, 'triage', 'doctor') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "consultation_sections: read" ON public.consultation_sections;
CREATE POLICY "consultation_sections: read" ON public.consultation_sections FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());

-- ── 7. Nursing functions ─────────────────────────────────────────────────────

-- Whether an active staff member of the business has a module through their role (custom role, else the preset), as
-- hospital_clinicians decides for doctors. Internal.
CREATE OR REPLACE FUNCTION public.hospital_staff_has_module(p_business_id uuid, p_staff_id uuid, p_module text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT coalesce((
    SELECT CASE
             WHEN EXISTS (SELECT 1 FROM public.roles r WHERE r.business_id = s.business_id AND r.name = s.role)
               THEN EXISTS (SELECT 1 FROM public.roles r WHERE r.business_id = s.business_id AND r.name = s.role
                             AND jsonb_typeof(r.permissions -> 'nav') = 'array' AND (r.permissions -> 'nav') ? p_module)
             ELSE s.role = CASE p_module WHEN 'triage' THEN 'Nurse' WHEN 'doctor' THEN 'Doctor' END
           END
      FROM public.staff s
     WHERE s.id = p_staff_id AND s.business_id = p_business_id AND s.status = 'active'), false)
$$;
REVOKE ALL ON FUNCTION public.hospital_staff_has_module(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

-- The hospital's nurses (role grants Triage), for assigning a patient or a care plan item.
CREATE OR REPLACE FUNCTION public.hospital_nurses(p_business_id uuid)
RETURNS TABLE(staff_id uuid, full_name text, role text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT s.id, coalesce(nullif(btrim(s.full_name), ''), s.email), s.role
    FROM public.staff s
   WHERE public.hospital_can(p_business_id, 'triage', 'doctor')
     AND s.business_id = p_business_id AND s.status = 'active'
     AND public.hospital_staff_has_module(p_business_id, s.id, 'triage')
   ORDER BY 2
$$;
REVOKE ALL ON FUNCTION public.hospital_nurses(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_nurses(uuid) TO authenticated, service_role;

-- Assigns the visit's nurse: the caller (p_staff_id NULL) or another nurse of the hospital.
CREATE OR REPLACE FUNCTION public.assign_triage_nurse(p_patient_id uuid, p_staff_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p     public.encounters%ROWTYPE;
  v_sid uuid := p_staff_id;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'triage') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'Only triage at this hospital can assign the nurse of this visit.' USING ERRCODE = '42501';
  END IF;
  IF p.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'This visit is closed.' USING ERRCODE = '22023';
  END IF;
  IF v_sid IS NULL THEN
    SELECT a.staff_id INTO v_sid FROM public.pos_actor(p.business_id) a LIMIT 1;
    IF v_sid IS NULL THEN
      RAISE EXCEPTION 'Only a staff member can take a patient; the owner can assign a nurse.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF NOT public.hospital_staff_has_module(p.business_id, v_sid, 'triage') THEN
    RAISE EXCEPTION 'Choose a nurse of this hospital.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.encounters SET assigned_nurse_staff_id = v_sid WHERE id = p.id;
  RETURN jsonb_build_object('patient_id', p.id, 'assigned_nurse_staff_id', v_sid,
                            'assigned_nurse', (SELECT s.full_name FROM public.staff s WHERE s.id = v_sid));
END;
$$;
REVOKE ALL ON FUNCTION public.assign_triage_nurse(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_triage_nurse(uuid, uuid) TO authenticated, service_role;

-- A triage assessment: the initial one while the patient waits for triage (which sends them to the doctor), or a
-- reassessment while they are under care. p_assessment: presenting_concern (initial), relevant_history, the vital
-- signs (bp, pulse, temperature, rr, spo2, weight, height, blood_sugar), pain_score 0-10, pain_location,
-- pain_character, observations [{code, value}] from the facility's list, priority_code from the triage scale in use,
-- assessed_at (between arrival and now; default now), reassess_in_minutes (5-1440; default from the level),
-- escalation {urgency: urgent|emergency, reason}. The nurse is the caller. The row is final once recorded.
CREATE OR REPLACE FUNCTION public.record_triage_assessment(p_patient_id uuid, p_assessment jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p          public.encounters%ROWTYPE;
  a          jsonb := CASE WHEN jsonb_typeof(p_assessment) = 'object' THEN p_assessment ELSE '{}'::jsonb END;
  v_kind     text;
  v_concern  text := nullif(btrim(coalesce(a ->> 'presenting_concern', '')), '');
  v_code     text := nullif(btrim(coalesce(a ->> 'priority_code', '')), '');
  v_scale    public.hospital_config_versions;
  v_obs_cfg  public.hospital_config_versions;
  v_levels   jsonb;
  v_level    jsonb;
  v_items    jsonb;
  o          jsonb;
  v_item     jsonb;
  v_val      text;
  v_num      numeric;
  v_at       timestamptz;
  v_due      timestamptz;
  v_minutes  int;
  v_pain     int;
  v_vitals   int;
  v_obs      int := 0;
  v_by       text;
  v_sid      uuid;
  v_id       uuid;
  v_esc      uuid;
  f          text;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'triage') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'Only triage at this hospital can assess this patient.' USING ERRCODE = '42501';
  END IF;
  IF p.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'This visit is closed.' USING ERRCODE = '22023';
  END IF;
  IF p.status = 'at_triage' THEN
    v_kind := 'initial';
  ELSIF p.status IN ('at_doctor', 'at_lab', 'at_pharmacy', 'admitted') THEN
    v_kind := 'reassessment';
  ELSE
    RAISE EXCEPTION 'This patient is not under nursing care (%).', replace(coalesce(p.status, 'no status'), '_', ' ') USING ERRCODE = '22023';
  END IF;
  IF v_kind = 'initial' AND v_concern IS NULL THEN
    RAISE EXCEPTION 'Enter the presenting concern.' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(v_concern, '')) > 2000 OR length(coalesce(a ->> 'relevant_history', '')) > 4000 THEN
    RAISE EXCEPTION 'Enter a shorter presenting concern or history.' USING ERRCODE = '22023';
  END IF;
  IF v_code IS NULL THEN
    RAISE EXCEPTION 'Choose the priority.' USING ERRCODE = '22023';
  END IF;
  v_scale := public.hospital_active_config(p.business_id, 'form', 'triage_scale');
  v_levels := CASE WHEN v_scale.id IS NOT NULL THEN v_scale.definition -> 'levels' ELSE public.hospital_default_triage_levels() END;
  SELECT l INTO v_level FROM jsonb_array_elements(v_levels) l WHERE l ->> 'code' = v_code LIMIT 1;
  IF v_level IS NULL THEN
    RAISE EXCEPTION 'That priority is not on this hospital''s triage scale.' USING ERRCODE = '22023';
  END IF;
  SELECT k INTO f FROM jsonb_each_text(a) AS e(k, val)
   WHERE k IN ('weight', 'height', 'bp', 'pulse', 'temperature', 'rr', 'spo2', 'blood_sugar') AND length(val) > 40 LIMIT 1;
  IF f IS NOT NULL THEN
    RAISE EXCEPTION 'Enter a shorter value for %.', replace(f, '_', ' ') USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO v_vitals FROM jsonb_each_text(a) AS e(k, val)
   WHERE k IN ('bp', 'pulse', 'temperature', 'rr', 'spo2') AND btrim(coalesce(val, '')) <> '';
  IF nullif(btrim(coalesce(a ->> 'pain_score', '')), '') IS NOT NULL THEN
    IF (a ->> 'pain_score') !~ '^[0-9]{1,2}$' OR (a ->> 'pain_score')::int > 10 THEN
      RAISE EXCEPTION 'The pain score is a whole number from 0 to 10.' USING ERRCODE = '22023';
    END IF;
    v_pain := (a ->> 'pain_score')::int;
  END IF;
  IF nullif(btrim(coalesce(a ->> 'assessed_at', '')), '') IS NOT NULL THEN
    BEGIN
      v_at := (a ->> 'assessed_at')::timestamptz;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Enter the assessment time as a date and time.' USING ERRCODE = '22023';
    END;
    IF v_at > now() + interval '2 minutes' OR v_at < p.created_at - interval '2 minutes' THEN
      RAISE EXCEPTION 'The assessment time must be between the patient''s arrival and now.' USING ERRCODE = '22023';
    END IF;
  ELSE
    v_at := now();
  END IF;
  IF nullif(btrim(coalesce(a ->> 'reassess_in_minutes', '')), '') IS NOT NULL THEN
    IF (a ->> 'reassess_in_minutes') !~ '^[0-9]{1,4}$' OR (a ->> 'reassess_in_minutes')::int NOT BETWEEN 5 AND 1440 THEN
      RAISE EXCEPTION 'Set the next reassessment between 5 minutes and 24 hours.' USING ERRCODE = '22023';
    END IF;
    v_minutes := (a ->> 'reassess_in_minutes')::int;
  ELSIF jsonb_typeof(v_level -> 'reassess_minutes') = 'number' THEN
    v_minutes := (v_level ->> 'reassess_minutes')::int;
  END IF;
  v_due := CASE WHEN v_minutes IS NOT NULL THEN v_at + make_interval(mins => v_minutes) END;
  v_obs_cfg := public.hospital_active_config(p.business_id, 'form', 'nursing_observations');
  v_items := coalesce(v_obs_cfg.definition -> 'items', '[]'::jsonb);
  IF jsonb_typeof(a -> 'observations') = 'array' THEN
    FOR o IN SELECT x FROM jsonb_array_elements(a -> 'observations') x LOOP
      v_val := btrim(coalesce(o ->> 'value', ''));
      CONTINUE WHEN v_val = '';
      v_item := NULL;
      SELECT i INTO v_item FROM jsonb_array_elements(v_items) i WHERE i ->> 'code' = o ->> 'code' LIMIT 1;
      IF v_item IS NULL THEN
        RAISE EXCEPTION 'That observation is not on this hospital''s list.' USING ERRCODE = '22023';
      END IF;
      IF length(v_val) > 40 THEN
        RAISE EXCEPTION 'Enter a shorter value for %.', v_item ->> 'label' USING ERRCODE = '22023';
      END IF;
      IF v_item ->> 'kind' = 'number' THEN
        IF v_val !~ '^-?[0-9]{1,9}(\.[0-9]{1,4})?$' THEN
          RAISE EXCEPTION 'Enter a number for %.', v_item ->> 'label' USING ERRCODE = '22023';
        END IF;
        v_num := v_val::numeric;
        IF (jsonb_typeof(v_item -> 'min') = 'number' AND v_num < (v_item ->> 'min')::numeric)
           OR (jsonb_typeof(v_item -> 'max') = 'number' AND v_num > (v_item ->> 'max')::numeric) THEN
          RAISE EXCEPTION '% must be between % and %.', v_item ->> 'label', coalesce(v_item ->> 'min', '-'), coalesce(v_item ->> 'max', '-') USING ERRCODE = '22023';
        END IF;
      END IF;
      v_obs := v_obs + 1;
    END LOOP;
  END IF;
  IF v_vitals = 0 AND v_obs = 0 THEN
    RAISE EXCEPTION 'Record at least one vital sign (blood pressure, pulse, temperature, respiratory rate or oxygen saturation) or observation.'
      USING ERRCODE = '22023';
  END IF;
  IF a ? 'escalation' AND jsonb_typeof(a -> 'escalation') = 'object'
     AND (coalesce(a -> 'escalation' ->> 'urgency', '') NOT IN ('urgent', 'emergency') OR nullif(btrim(coalesce(a -> 'escalation' ->> 'reason', '')), '') IS NULL) THEN
    RAISE EXCEPTION 'An escalation needs its urgency and the reason.' USING ERRCODE = '22023';
  END IF;
  SELECT x.staff_name, x.staff_id INTO v_by, v_sid FROM public.pos_actor(p.business_id) x LIMIT 1;
  INSERT INTO public.triage (patient_id, business_id, weight, height, bp, pulse, temperature, rr, spo2, blood_sugar, chief_complaint, allergies,
                             nurse_name, performed_by, status, assessment_kind, relevant_history, pain_score, pain_location, pain_character,
                             priority_code, priority_label, priority_rank, scale_version_id, assessed_at, reassess_due_at, nurse_staff_id)
  VALUES (p.id, p.business_id, coalesce(btrim(a ->> 'weight'), ''), coalesce(btrim(a ->> 'height'), ''), coalesce(btrim(a ->> 'bp'), ''),
          coalesce(btrim(a ->> 'pulse'), ''), coalesce(btrim(a ->> 'temperature'), ''), coalesce(btrim(a ->> 'rr'), ''), coalesce(btrim(a ->> 'spo2'), ''),
          coalesce(btrim(a ->> 'blood_sugar'), ''), coalesce(v_concern, ''), '', coalesce(v_by, ''), coalesce(v_by, ''), 'done', v_kind,
          nullif(btrim(coalesce(a ->> 'relevant_history', '')), ''), v_pain, nullif(btrim(coalesce(a ->> 'pain_location', '')), ''),
          nullif(btrim(coalesce(a ->> 'pain_character', '')), ''), v_code, v_level ->> 'label', (v_level ->> 'rank')::int, v_scale.id, v_at, v_due, v_sid)
  RETURNING id INTO v_id;
  IF jsonb_typeof(a -> 'observations') = 'array' THEN
    INSERT INTO public.triage_observations (triage_id, patient_id, business_id, code, label, value, unit, config_version_id)
    SELECT v_id, p.id, p.business_id, i ->> 'code', i ->> 'label', btrim(o2 ->> 'value'), nullif(btrim(coalesce(i ->> 'unit', '')), ''), v_obs_cfg.id
      FROM jsonb_array_elements(a -> 'observations') o2
      JOIN LATERAL (SELECT i FROM jsonb_array_elements(v_items) i WHERE i ->> 'code' = o2 ->> 'code' LIMIT 1) m ON true
     WHERE btrim(coalesce(o2 ->> 'value', '')) <> '';
  END IF;
  IF v_kind = 'initial' THEN
    UPDATE public.encounters SET status = 'at_doctor', assigned_nurse_staff_id = coalesce(assigned_nurse_staff_id, v_sid) WHERE id = p.id;
  END IF;
  IF jsonb_typeof(a -> 'escalation') = 'object' THEN
    INSERT INTO public.clinical_escalations (patient_id, business_id, triage_id, urgency, reason, raised_by, raised_by_name, raised_role)
    VALUES (p.id, p.business_id, v_id, a -> 'escalation' ->> 'urgency', btrim(a -> 'escalation' ->> 'reason'), auth.uid(), coalesce(v_by, ''),
            public.hospital_my_role_label(p.business_id))
    RETURNING id INTO v_esc;
  END IF;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (p.id, p.business_id, coalesce(v_by, ''), 'Nurse', 'Triage',
          CASE WHEN v_kind = 'initial' THEN 'Triaged: ' || (v_level ->> 'label') || '. Waiting for the doctor.' ELSE 'Reassessed: ' || (v_level ->> 'label') || '.' END
          || CASE WHEN v_esc IS NOT NULL THEN ' Escalated to the doctor (' || (a -> 'escalation' ->> 'urgency') || ').' ELSE '' END,
          'triage');
  PERFORM public.hospital_audit(p.business_id, 'sign', 'triage_assessment', v_id::text, p.client_id, jsonb_build_object('op', v_kind));
  RETURN jsonb_build_object('triage_id', v_id, 'kind', v_kind, 'status', (SELECT e.status FROM public.encounters e WHERE e.id = p.id),
                            'priority_label', v_level ->> 'label', 'reassess_due_at', v_due, 'escalation_id', v_esc);
END;
$$;
REVOKE ALL ON FUNCTION public.record_triage_assessment(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_triage_assessment(uuid, jsonb) TO authenticated, service_role;

-- An addendum, or a correction with its reason, to a recorded assessment (triage or a doctor).
CREATE OR REPLACE FUNCTION public.amend_triage_assessment(p_triage_id uuid, p_kind text, p_body text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  t    public.triage%ROWTYPE;
  v_by text;
  v_id uuid;
BEGIN
  SELECT * INTO t FROM public.triage WHERE id = p_triage_id;
  IF NOT FOUND OR NOT public.hospital_can(t.business_id, 'triage', 'doctor') OR NOT public.hospital_visit_in_scope(t.patient_id) THEN
    RAISE EXCEPTION 'Only triage or a doctor of this hospital can amend this assessment.' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('addendum', 'correction') THEN
    RAISE EXCEPTION 'An amendment is an addendum or a correction.' USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_body, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the text of the amendment.' USING ERRCODE = '22023';
  END IF;
  IF p_kind = 'correction' AND nullif(btrim(coalesce(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'A correction needs a reason.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(t.business_id) a LIMIT 1;
  INSERT INTO public.triage_amendments (triage_id, patient_id, business_id, kind, body, reason, author_id, author_name, author_role)
  VALUES (t.id, t.patient_id, t.business_id, p_kind, p_body, nullif(btrim(coalesce(p_reason, '')), ''), auth.uid(), coalesce(v_by, ''),
          public.hospital_my_role_label(t.business_id))
  RETURNING id INTO v_id;
  PERFORM public.hospital_audit(t.business_id, 'sign', 'triage_amendment', v_id::text,
                                (SELECT e.client_id FROM public.encounters e WHERE e.id = t.patient_id), jsonb_build_object('op', p_kind));
  RETURN jsonb_build_object('amendment_id', v_id, 'kind', p_kind);
END;
$$;
REVOKE ALL ON FUNCTION public.amend_triage_assessment(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.amend_triage_assessment(uuid, text, text, text) TO authenticated, service_role;

-- Escalation to the doctor without a new assessment (triage).
CREATE OR REPLACE FUNCTION public.raise_clinical_escalation(p_patient_id uuid, p_urgency text, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p    public.encounters%ROWTYPE;
  v_by text;
  v_id uuid;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'triage') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'Only triage at this hospital can escalate this patient.' USING ERRCODE = '42501';
  END IF;
  IF p.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'This visit is closed.' USING ERRCODE = '22023';
  END IF;
  IF coalesce(p_urgency, '') NOT IN ('urgent', 'emergency') OR nullif(btrim(coalesce(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'An escalation needs its urgency and the reason.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(p.business_id) a LIMIT 1;
  INSERT INTO public.clinical_escalations (patient_id, business_id, urgency, reason, raised_by, raised_by_name, raised_role)
  VALUES (p.id, p.business_id, p_urgency, btrim(p_reason), auth.uid(), coalesce(v_by, ''), public.hospital_my_role_label(p.business_id))
  RETURNING id INTO v_id;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (p.id, p.business_id, coalesce(v_by, ''), 'Nurse', 'Triage', 'Escalated to the doctor (' || p_urgency || ').', 'escalation');
  RETURN jsonb_build_object('escalation_id', v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.raise_clinical_escalation(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.raise_clinical_escalation(uuid, text, text) TO authenticated, service_role;

-- A doctor acknowledges (p_action 'acknowledge') or resolves ('resolve', with what was done) an escalation.
CREATE OR REPLACE FUNCTION public.respond_clinical_escalation(p_escalation_id uuid, p_action text, p_resolution text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  x    public.clinical_escalations%ROWTYPE;
  v_by text;
BEGIN
  SELECT * INTO x FROM public.clinical_escalations WHERE id = p_escalation_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(x.business_id, 'doctor') OR NOT public.hospital_visit_in_scope(x.patient_id) THEN
    RAISE EXCEPTION 'Only a doctor of this hospital can respond to this escalation.' USING ERRCODE = '42501';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(x.business_id) a LIMIT 1;
  IF p_action = 'acknowledge' AND x.status = 'open' THEN
    UPDATE public.clinical_escalations SET status = 'acknowledged', acknowledged_by_name = coalesce(v_by, ''), acknowledged_at = now() WHERE id = x.id;
  ELSIF p_action = 'resolve' AND x.status IN ('open', 'acknowledged') THEN
    IF nullif(btrim(coalesce(p_resolution, '')), '') IS NULL THEN
      RAISE EXCEPTION 'Enter what was done.' USING ERRCODE = '22023';
    END IF;
    UPDATE public.clinical_escalations
       SET status = 'resolved', resolved_by_name = coalesce(v_by, ''), resolved_at = now(), resolution = btrim(p_resolution),
           acknowledged_by_name = coalesce(acknowledged_by_name, v_by), acknowledged_at = coalesce(acknowledged_at, now())
     WHERE id = x.id;
  ELSE
    RAISE EXCEPTION 'This escalation is already %.', x.status USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (x.patient_id, x.business_id, coalesce(v_by, ''), 'Doctor', 'Consultation',
          CASE WHEN p_action = 'acknowledge' THEN 'Escalation acknowledged.' ELSE 'Escalation resolved.' END, 'escalation');
  RETURN jsonb_build_object('escalation_id', x.id, 'status', (SELECT c.status FROM public.clinical_escalations c WHERE c.id = x.id));
END;
$$;
REVOKE ALL ON FUNCTION public.respond_clinical_escalation(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_clinical_escalation(uuid, text, text) TO authenticated, service_role;

-- A care plan item on an open visit (triage or a doctor). p_item: need, goal, intervention, rationale, frequency,
-- responsible_staff_id (a nurse or doctor of the hospital), review_date (today or later).
CREATE OR REPLACE FUNCTION public.add_care_plan_item(p_patient_id uuid, p_item jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p        public.encounters%ROWTYPE;
  i        jsonb := CASE WHEN jsonb_typeof(p_item) = 'object' THEN p_item ELSE '{}'::jsonb END;
  v_resp   uuid;
  v_review date;
  v_by     text;
  v_id     uuid;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'triage', 'doctor') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'Only triage or a doctor of this hospital can plan care for this patient.' USING ERRCODE = '42501';
  END IF;
  IF p.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'This visit is closed.' USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(i ->> 'need', '')), '') IS NULL OR nullif(btrim(coalesce(i ->> 'goal', '')), '') IS NULL
     OR nullif(btrim(coalesce(i ->> 'intervention', '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the identified need, the goal and the intervention.' USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(i ->> 'responsible_staff_id', '')), '') IS NOT NULL THEN
    BEGIN
      v_resp := (i ->> 'responsible_staff_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Choose a nurse or doctor of this hospital.' USING ERRCODE = '22023';
    END;
    IF NOT (public.hospital_staff_has_module(p.business_id, v_resp, 'triage') OR public.hospital_staff_has_module(p.business_id, v_resp, 'doctor')) THEN
      RAISE EXCEPTION 'Choose a nurse or doctor of this hospital.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF nullif(btrim(coalesce(i ->> 'review_date', '')), '') IS NOT NULL THEN
    BEGIN
      v_review := (i ->> 'review_date')::date;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Enter the review date as a date.' USING ERRCODE = '22023';
    END;
    IF v_review < current_date THEN
      RAISE EXCEPTION 'The review date cannot be in the past.' USING ERRCODE = '22023';
    END IF;
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(p.business_id) a LIMIT 1;
  INSERT INTO public.care_plan_items (patient_id, client_id, business_id, need, goal, intervention, rationale, frequency,
                                      responsible_staff_id, responsible_name, review_date, created_by, created_by_name, created_role)
  VALUES (p.id, p.client_id, p.business_id, btrim(i ->> 'need'), btrim(i ->> 'goal'), btrim(i ->> 'intervention'),
          nullif(btrim(coalesce(i ->> 'rationale', '')), ''), nullif(btrim(coalesce(i ->> 'frequency', '')), ''),
          v_resp, (SELECT s.full_name FROM public.staff s WHERE s.id = v_resp), v_review, auth.uid(), coalesce(v_by, ''),
          public.hospital_my_role_label(p.business_id))
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('item_id', v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.add_care_plan_item(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_care_plan_item(uuid, jsonb) TO authenticated, service_role;

-- What happened to a care plan item: done, delayed or omitted (a reason for both), an evaluation (its text),
-- completed, or discontinued (a reason). Completed and discontinued close the item.
CREATE OR REPLACE FUNCTION public.record_care_plan_event(p_item_id uuid, p_kind text, p_note text DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  it   public.care_plan_items%ROWTYPE;
  v_by text;
  v_id uuid;
BEGIN
  SELECT * INTO it FROM public.care_plan_items WHERE id = p_item_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(it.business_id, 'triage', 'doctor') OR NOT public.hospital_visit_in_scope(it.patient_id) THEN
    RAISE EXCEPTION 'Only triage or a doctor of this hospital can record care for this patient.' USING ERRCODE = '42501';
  END IF;
  IF it.status <> 'active' THEN
    RAISE EXCEPTION 'This care plan item is already %.', it.status USING ERRCODE = '22023';
  END IF;
  IF coalesce(p_kind, '') NOT IN ('done', 'delayed', 'omitted', 'evaluation', 'completed', 'discontinued') THEN
    RAISE EXCEPTION 'Choose what happened: done, delayed, omitted, an evaluation, completed or discontinued.' USING ERRCODE = '22023';
  END IF;
  IF p_kind IN ('delayed', 'omitted', 'discontinued') AND nullif(btrim(coalesce(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the reason it was %.', p_kind USING ERRCODE = '22023';
  END IF;
  IF p_kind = 'evaluation' AND nullif(btrim(coalesce(p_note, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the evaluation.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(it.business_id) a LIMIT 1;
  INSERT INTO public.care_plan_events (item_id, patient_id, business_id, kind, note, reason, recorded_by, recorded_by_name, recorded_role)
  VALUES (it.id, it.patient_id, it.business_id, p_kind, nullif(btrim(coalesce(p_note, '')), ''), nullif(btrim(coalesce(p_reason, '')), ''),
          auth.uid(), coalesce(v_by, ''), public.hospital_my_role_label(it.business_id))
  RETURNING id INTO v_id;
  IF p_kind IN ('completed', 'discontinued') THEN
    UPDATE public.care_plan_items SET status = p_kind, closed_at = now(), closed_by_name = coalesce(v_by, '') WHERE id = it.id;
  END IF;
  RETURN jsonb_build_object('event_id', v_id, 'item_status', (SELECT c.status FROM public.care_plan_items c WHERE c.id = it.id));
END;
$$;
REVOKE ALL ON FUNCTION public.record_care_plan_event(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_care_plan_event(uuid, text, text, text) TO authenticated, service_role;

-- The visit's care plan with each item's events, for triage and doctors.
CREATE OR REPLACE FUNCTION public.hospital_care_plan(p_patient_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p public.encounters%ROWTYPE;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'triage', 'doctor') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'You do not have access to this visit.' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(to_jsonb(i) - 'business_id' - 'client_id' || jsonb_build_object(
            'review_due', i.status = 'active' AND i.review_date IS NOT NULL AND i.review_date <= current_date,
            'events', (SELECT coalesce(jsonb_agg(to_jsonb(e) - 'business_id' - 'patient_id' ORDER BY e.created_at), '[]'::jsonb)
                         FROM public.care_plan_events e WHERE e.item_id = i.id))
            ORDER BY (i.status = 'active') DESC, i.review_date NULLS LAST, i.created_at), '[]'::jsonb)
            FROM public.care_plan_items i WHERE i.patient_id = p.id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_care_plan(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_care_plan(uuid) TO authenticated, service_role;

-- The nursing workspace: open visits waiting for triage or under care, with their latest priority, assigned nurse,
-- triage status, when reassessment is due and open escalations. Waiting emergencies first, then by priority rank
-- (1 = most urgent) and arrival.
CREATE OR REPLACE FUNCTION public.hospital_nursing_queue(p_business_id uuid)
RETURNS TABLE(patient_id uuid, client_id uuid, full_name text, reg_no text, encounter_type text, status text, department text,
              arrived_at timestamptz, assigned_nurse_staff_id uuid, assigned_nurse text, triage_status text, priority_code text,
              priority_label text, priority_rank int, last_assessed_at timestamptz, reassess_due_at timestamptz, reassessment_overdue boolean,
              open_escalations int, escalation_urgency text, care_plan_reviews_due int)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT e.id, e.client_id, e.full_name, e.reg_no, e.encounter_type, e.status, e.department, e.created_at,
         e.assigned_nurse_staff_id, n.full_name,
         CASE WHEN e.status = 'at_triage' THEN CASE WHEN e.assigned_nurse_staff_id IS NULL THEN 'waiting' ELSE 'in_progress' END ELSE 'triaged' END,
         t.priority_code, t.priority_label, t.priority_rank, t.assessed_at, t.reassess_due_at,
         coalesce(t.reassess_due_at <= now(), false),
         (SELECT count(*)::int FROM public.clinical_escalations x WHERE x.patient_id = e.id AND x.status <> 'resolved'),
         (SELECT x.urgency FROM public.clinical_escalations x WHERE x.patient_id = e.id AND x.status <> 'resolved'
           ORDER BY (x.urgency = 'emergency') DESC, x.raised_at LIMIT 1),
         (SELECT count(*)::int FROM public.care_plan_items c WHERE c.patient_id = e.id AND c.status = 'active' AND c.review_date <= current_date)
    FROM public.encounters e
    LEFT JOIN public.staff n ON n.id = e.assigned_nurse_staff_id
    LEFT JOIN LATERAL (SELECT tr.* FROM public.triage tr WHERE tr.patient_id = e.id ORDER BY tr.assessed_at DESC NULLS LAST, tr.created_at DESC LIMIT 1) t ON true
   WHERE public.hospital_can(p_business_id, 'triage')
     AND e.business_id = p_business_id AND e.closed_at IS NULL
     AND e.status IN ('at_triage', 'at_doctor', 'at_lab', 'at_pharmacy', 'admitted')
     AND public.hospital_visit_in_scope(e.id)
   ORDER BY (e.status = 'at_triage' AND e.encounter_type = 'emergency') DESC, coalesce(t.priority_rank, 99), e.created_at
$$;
REVOKE ALL ON FUNCTION public.hospital_nursing_queue(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_nursing_queue(uuid) TO authenticated, service_role;

-- The doctor's queue: visits waiting for the doctor, open escalations first, then priority rank and arrival.
CREATE OR REPLACE FUNCTION public.hospital_doctor_queue(p_business_id uuid)
RETURNS TABLE(patient_id uuid, client_id uuid, full_name text, reg_no text, phone text, encounter_type text, status text, department text,
              assigned_doctor text, arrived_at timestamptz, priority_label text, priority_rank int, presenting_concern text,
              open_escalations int, escalation_urgency text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT e.id, e.client_id, e.full_name, e.reg_no, e.phone, e.encounter_type, e.status, e.department, e.assigned_doctor, e.created_at,
         t.priority_label, t.priority_rank, nullif(t0.chief_complaint, ''),
         (SELECT count(*)::int FROM public.clinical_escalations x WHERE x.patient_id = e.id AND x.status <> 'resolved'),
         (SELECT x.urgency FROM public.clinical_escalations x WHERE x.patient_id = e.id AND x.status <> 'resolved'
           ORDER BY (x.urgency = 'emergency') DESC, x.raised_at LIMIT 1)
    FROM public.encounters e
    LEFT JOIN LATERAL (SELECT tr.* FROM public.triage tr WHERE tr.patient_id = e.id ORDER BY tr.assessed_at DESC NULLS LAST, tr.created_at DESC LIMIT 1) t ON true
    LEFT JOIN LATERAL (SELECT tr.* FROM public.triage tr WHERE tr.patient_id = e.id AND tr.assessment_kind = 'initial' ORDER BY tr.assessed_at DESC LIMIT 1) t0 ON true
   WHERE public.hospital_can(p_business_id, 'doctor')
     AND e.business_id = p_business_id AND e.status = 'at_doctor' AND public.hospital_visit_in_scope(e.id)
   ORDER BY (SELECT count(*) FROM public.clinical_escalations x WHERE x.patient_id = e.id AND x.status <> 'resolved') > 0 DESC,
            coalesce(t.priority_rank, CASE WHEN e.encounter_type = 'emergency' THEN 0 ELSE 99 END), e.created_at
$$;
REVOKE ALL ON FUNCTION public.hospital_doctor_queue(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_doctor_queue(uuid) TO authenticated, service_role;

-- ── 8. Consultation, chart and timeline (definitions of carehub_20270211 / 20270212, extended) ──

CREATE OR REPLACE FUNCTION public.complete_hospital_consultation(
  p_patient_id uuid, p_consultation jsonb, p_medicines jsonb, p_lab jsonb, p_imaging jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p             public.encounters%ROWTYPE;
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
  v_signer      uuid;
  v_pc          text := nullif(btrim(coalesce(v_c ->> 'presenting_complaint', '')), '');
  v_tkey        text := nullif(btrim(coalesce(v_c ->> 'template_key', '')), '');
  v_tmpl        public.hospital_config_versions;
  v_sec         jsonb;
  v_fu          uuid;
  v_fu_date     date;
  f             text;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id FOR UPDATE;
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
  -- The presenting complaint: the doctor's, else the one recorded at triage.
  IF v_pc IS NULL THEN
    SELECT nullif(btrim(t.chief_complaint), '') INTO v_pc FROM public.triage t
     WHERE t.patient_id = p.id AND t.assessment_kind = 'initial' ORDER BY t.assessed_at DESC NULLS LAST LIMIT 1;
  END IF;
  IF v_pc IS NULL THEN
    RAISE EXCEPTION 'Enter the presenting complaint.' USING ERRCODE = '22023';
  END IF;
  -- The structured consultation form always sends a management plan; it is required when sent.
  IF v_c ? 'management_plan' AND nullif(btrim(coalesce(v_c ->> 'management_plan', '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the management plan.' USING ERRCODE = '22023';
  END IF;
  IF v_disposition = 'Refer to Specialist' AND nullif(btrim(coalesce(v_c ->> 'referral_dest', '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter where the patient is referred.' USING ERRCODE = '22023';
  END IF;
  SELECT k INTO f FROM jsonb_each_text(v_c) AS e(k, val)
   WHERE k IN ('presenting_complaint', 'hpi', 'review_of_systems', 'examination', 'assessment', 'management_plan', 'clinical_notes', 'counselling')
     AND length(val) > 8000 LIMIT 1;
  IF f IS NOT NULL THEN
    RAISE EXCEPTION 'Keep % to 8000 characters.', replace(f, '_', ' ') USING ERRCODE = '22023';
  END IF;
  -- A specialty template: the hospital's active version; its required sections must be filled.
  IF v_tkey IS NOT NULL THEN
    v_tmpl := public.hospital_active_config(p.business_id, 'template', v_tkey);
    IF v_tmpl.id IS NULL OR v_tkey NOT LIKE 'consultation.%' THEN
      RAISE EXCEPTION 'That consultation template is not in use at this hospital.' USING ERRCODE = '22023';
    END IF;
    FOR v_sec IN SELECT x FROM jsonb_array_elements(v_tmpl.definition -> 'sections') x LOOP
      IF coalesce((v_sec ->> 'required')::boolean, false) AND nullif(btrim(coalesce(v_c -> 'sections' ->> (v_sec ->> 'key'), '')), '') IS NULL THEN
        RAISE EXCEPTION 'Complete the template section "%".', v_sec ->> 'label' USING ERRCODE = '22023';
      END IF;
      IF length(coalesce(v_c -> 'sections' ->> (v_sec ->> 'key'), '')) > 8000 THEN
        RAISE EXCEPTION 'Keep "%" to 8000 characters.', v_sec ->> 'label' USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END IF;
  -- Follow-up: booked with the consultation.
  IF nullif(btrim(coalesce(v_c ->> 'follow_up_date', '')), '') IS NOT NULL THEN
    BEGIN
      v_fu_date := (v_c ->> 'follow_up_date')::date;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Enter the follow-up date as a date.' USING ERRCODE = '22023';
    END;
    IF v_fu_date < current_date THEN
      RAISE EXCEPTION 'The follow-up date cannot be in the past.' USING ERRCODE = '22023';
    END IF;
  END IF;
  SELECT a.staff_name INTO v_doctor FROM public.pos_actor(p.business_id) a LIMIT 1;
  v_doctor := coalesce(v_doctor, 'Doctor');
  SELECT a.staff_id INTO v_signer FROM public.pos_actor(p.business_id) a LIMIT 1;
  IF v_fu_date IS NOT NULL THEN
    INSERT INTO public.follow_ups (patient_id, business_id, follow_up_date, clinic, reason, status)
    VALUES (p.id, p.business_id, v_fu_date::text, nullif(btrim(coalesce(v_c ->> 'follow_up_clinic', '')), ''),
            nullif(btrim(coalesce(v_c ->> 'follow_up_reason', '')), ''), 'booked')
    RETURNING id INTO v_fu;
  END IF;
  INSERT INTO public.consultations (patient_id, business_id, hpi, examination, primary_diagnosis, secondary_diagnosis, clinical_notes,
                                    disposition, referral_dest, referral_reason, ward, counselling, doctor_name, performed_by, status, signed_by_id, signed_by_name, signed_at,
                                    presenting_complaint, review_of_systems, assessment, management_plan, template_key, template_version_id, follow_up_id)
  VALUES (p.id, p.business_id, coalesce(v_c ->> 'hpi', ''), coalesce(v_c ->> 'examination', ''), v_dx, coalesce(v_c ->> 'secondary_diagnosis', ''),
          coalesce(v_c ->> 'clinical_notes', ''), v_disposition, coalesce(v_c ->> 'referral_dest', ''), coalesce(v_c ->> 'referral_reason', ''),
          coalesce(v_c ->> 'ward', ''), coalesce(v_c ->> 'counselling', ''), v_doctor, v_doctor, 'completed', v_signer, v_doctor, now(),
          v_pc, nullif(btrim(coalesce(v_c ->> 'review_of_systems', '')), ''), nullif(btrim(coalesce(v_c ->> 'assessment', '')), ''),
          nullif(btrim(coalesce(v_c ->> 'management_plan', '')), ''), v_tmpl.config_key, v_tmpl.id, v_fu)
  RETURNING id INTO v_consult;
  IF v_tmpl.id IS NOT NULL THEN
    INSERT INTO public.consultation_sections (consultation_id, patient_id, business_id, section_key, label, body, position)
    SELECT v_consult, p.id, p.business_id, s.x ->> 'key', s.x ->> 'label', btrim(v_c -> 'sections' ->> (s.x ->> 'key')), s.n
      FROM jsonb_array_elements(v_tmpl.definition -> 'sections') WITH ORDINALITY AS s(x, n)
     WHERE nullif(btrim(coalesce(v_c -> 'sections' ->> (s.x ->> 'key'), '')), '') IS NOT NULL;
  END IF;
  PERFORM public.hospital_audit(p.business_id, 'sign', 'consultation', v_consult::text, p.client_id, '{}'::jsonb);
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
  UPDATE public.encounters SET status = v_status WHERE id = p.id;
  -- Every clinical role reads the thread: it says where the patient went, never the diagnosis (audit N5).
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (p.id, p.business_id, v_doctor, 'Doctor', 'Consultation',
          'Consultation complete.' || CASE WHEN cardinality(v_sent) > 0 THEN ' Sent to: ' || array_to_string(v_sent, ', ') || '.' ELSE '' END
            || CASE WHEN v_fu IS NOT NULL THEN ' Follow-up booked.' ELSE '' END,
          'consultation');
  RETURN jsonb_build_object('consultation_id', v_consult, 'prescription_id', v_rx, 'lab_request_id', v_labreq,
                            'imaging_request_ids', to_jsonb(v_img_ids), 'sent', to_jsonb(v_sent), 'status', v_status, 'follow_up_id', v_fu);
END;
$$;
REVOKE ALL ON FUNCTION public.complete_hospital_consultation(uuid, jsonb, jsonb, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_hospital_consultation(uuid, jsonb, jsonb, jsonb, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_encounter_summary(p_patient_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p   public.encounters%ROWTYPE;
  c   public.clients%ROWTYPE;
  v_t jsonb;
  v_m jsonb;
  v_lab jsonb;
  v_img jsonb;
  v_hist jsonb;
  v_obs  jsonb;
  v_all  jsonb;
  v_meds jsonb;
  v_esc  jsonb;
  v_cp   jsonb;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'triage', 'doctor') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'You do not have access to this visit.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO c FROM public.clients WHERE id = p.client_id;
  SELECT to_jsonb(t) - 'business_id' INTO v_t FROM public.triage t WHERE t.patient_id = p.id ORDER BY t.created_at DESC LIMIT 1;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'sender_name', m.sender_name, 'sender_role', m.sender_role,
                                               'department', m.department, 'message', m.message, 'message_type', m.message_type,
                                               'created_at', m.created_at) ORDER BY m.created_at), '[]'::jsonb)
    INTO v_m FROM public.patient_messages m WHERE m.patient_id = p.id;
  -- Results are for the doctor (the lab_results / imaging policies give them to the doctor and the department, not to
  -- triage). Only https report links are returned.
  IF public.hospital_can(p.business_id, 'doctor') THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', l.id, 'tests', l.tests, 'priority', l.priority, 'status', l.status, 'requested_by', l.requested_by,
             'created_at', l.created_at,
             'result', (SELECT jsonb_build_object('results', r.results, 'summary', r.summary, 'performed_by', r.performed_by, 'created_at', r.created_at)
                          FROM public.lab_results r WHERE r.lab_request_id = l.id ORDER BY r.created_at LIMIT 1))
             ORDER BY l.created_at), '[]'::jsonb)
      INTO v_lab FROM public.lab_requests l WHERE l.patient_id = p.id;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', i.id, 'scan_type', i.scan_type, 'body_part', i.body_part, 'status', i.status, 'report', i.report,
             'report_url', CASE WHEN i.report_url ~* '^https://[^[:space:]]+$' THEN i.report_url ELSE '' END,
             'performed_by', i.performed_by, 'created_at', i.created_at)
             ORDER BY i.created_at), '[]'::jsonb)
      INTO v_img FROM public.imaging_requests i WHERE i.patient_id = p.id;
  END IF;
  -- The patient's record at this hospital (Phase 3): every encounter of the same client, newest first, with its signed
  -- consultations and their addenda. For doctors only, and only encounters within the doctor's unit scope.
  IF public.hospital_can(p.business_id, 'doctor') THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', e.id, 'reg_no', e.reg_no, 'status', e.status, 'department', e.department, 'created_at', e.created_at,
             'closed_at', e.closed_at, 'current', e.id = p.id,
             'consultations', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                  'id', c2.id, 'primary_diagnosis', c2.primary_diagnosis, 'secondary_diagnosis', c2.secondary_diagnosis,
                  'disposition', c2.disposition, 'doctor_name', c2.doctor_name, 'signed_by_name', c2.signed_by_name,
                  'signed_at', coalesce(c2.signed_at, c2.created_at), 'clinical_notes', c2.clinical_notes,
                  'addenda', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'note', a.note, 'author_name', a.author_name,
                                'created_at', a.created_at) ORDER BY a.created_at), '[]'::jsonb)
                                FROM public.consultation_addenda a WHERE a.consultation_id = c2.id))
                  ORDER BY c2.created_at), '[]'::jsonb) FROM public.consultations c2 WHERE c2.patient_id = e.id))
             ORDER BY e.created_at DESC), '[]'::jsonb)
      INTO v_hist FROM public.encounters e
     WHERE e.client_id = p.client_id AND e.business_id = p.business_id AND public.hospital_visit_in_scope(e.id);
  END IF;
  -- Clinical context (nursing and consultation workflows): every assessment of this visit with its observations and
  -- amendments (newest first, up to 20), the patient's active allergies, open and recent escalations, the care plan
  -- items; for doctors also the patient's medicines (prescriptions at this hospital in the last 90 days).
  SELECT coalesce(jsonb_agg(x ORDER BY x ->> 'assessed_at' DESC), '[]'::jsonb) INTO v_obs FROM (
    SELECT to_jsonb(t) - 'business_id' || jsonb_build_object(
             'observations', (SELECT coalesce(jsonb_agg(jsonb_build_object('code', o.code, 'label', o.label, 'value', o.value, 'unit', o.unit) ORDER BY o.created_at), '[]'::jsonb)
                                FROM public.triage_observations o WHERE o.triage_id = t.id),
             'amendments', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'body', m.body, 'reason', m.reason,
                              'author_name', m.author_name, 'author_role', m.author_role, 'created_at', m.created_at) ORDER BY m.created_at), '[]'::jsonb)
                              FROM public.triage_amendments m WHERE m.triage_id = t.id)) AS x
      FROM public.triage t WHERE t.patient_id = p.id ORDER BY t.assessed_at DESC NULLS LAST LIMIT 20) q;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'substance', a.substance, 'reaction', a.reaction, 'severity', a.severity,
           'criticality', a.criticality, 'recorded_by_name', a.recorded_by_name, 'recorded_at', a.recorded_at) ORDER BY a.recorded_at DESC), '[]'::jsonb)
    INTO v_all FROM public.patient_allergies a WHERE a.client_id = p.client_id AND a.business_id = p.business_id AND a.status = 'active';
  SELECT coalesce(jsonb_agg(to_jsonb(x) - 'business_id' ORDER BY (x.status <> 'resolved') DESC, x.raised_at DESC), '[]'::jsonb)
    INTO v_esc FROM public.clinical_escalations x WHERE x.patient_id = p.id;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'need', i.need, 'goal', i.goal, 'intervention', i.intervention, 'frequency', i.frequency,
           'responsible_name', i.responsible_name, 'review_date', i.review_date, 'status', i.status) ORDER BY (i.status = 'active') DESC, i.created_at), '[]'::jsonb)
    INTO v_cp FROM public.care_plan_items i WHERE i.patient_id = p.id;
  IF public.hospital_can(p.business_id, 'doctor') THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'medicines', r.medicines, 'status', r.status, 'doctor_name', r.doctor_name,
             'created_at', r.created_at, 'dispensed_at', r.dispensed_at, 'current_visit', r.patient_id = p.id) ORDER BY r.created_at DESC), '[]'::jsonb)
      INTO v_meds FROM public.prescriptions r JOIN public.encounters e ON e.id = r.patient_id
     WHERE e.client_id = p.client_id AND e.business_id = p.business_id AND r.created_at > now() - interval '90 days'
       AND public.hospital_visit_in_scope(e.id);
  END IF;
  PERFORM public.hospital_audit(p.business_id, 'view', 'encounter', p.id::text, p.client_id, '{}'::jsonb);
  RETURN jsonb_build_object(
    'visit', jsonb_build_object('id', p.id, 'reg_no', p.reg_no, 'status', p.status, 'department', p.department, 'unit_id', p.unit_id,
                                'encounter_type', p.encounter_type, 'source', p.source, 'referral_source', p.referral_source,
                                'assigned_doctor', p.assigned_doctor, 'attending_staff_id', p.attending_staff_id, 'pay_status', p.pay_status, 'created_at', p.created_at, 'closed_at', p.closed_at),
    'patient', jsonb_build_object('client_id', c.id, 'full_name', c.full_name, 'phone', c.phone, 'date_of_birth', c.date_of_birth,
                                  'gender', c.gender, 'address', c.address, 'next_of_kin_name', c.next_of_kin_name,
                                  'next_of_kin_phone', c.next_of_kin_phone, 'insurance', c.insurance),
    'triage', v_t,
    'messages', v_m,
    'lab', v_lab,
    'imaging', v_img,
    'history', v_hist,
    'assessments', v_obs,
    'allergies', v_all,
    'escalations', v_esc,
    'care_plan', v_cp,
    'medicines', v_meds);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_encounter_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_encounter_summary(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_patient_timeline(p_client_id uuid)
RETURNS TABLE(at timestamptz, kind text, encounter_id uuid, title text, detail text, author text, ref_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_biz uuid;
  v_any boolean; v_doc boolean; v_obs boolean; v_lab boolean; v_img boolean; v_rx boolean; v_alg boolean;
BEGIN
  SELECT business_id INTO v_biz FROM public.clients WHERE id = p_client_id;
  v_any := v_biz IS NOT NULL AND public.hospital_can(v_biz, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging');
  IF NOT v_any THEN
    RAISE EXCEPTION 'You do not have access to this patient.' USING ERRCODE = '42501';
  END IF;
  v_doc := public.hospital_can(v_biz, 'doctor');
  v_obs := public.hospital_can(v_biz, 'triage', 'doctor');
  v_lab := public.hospital_can(v_biz, 'doctor', 'lab');
  v_img := public.hospital_can(v_biz, 'doctor', 'imaging');
  v_rx  := public.hospital_can(v_biz, 'doctor', 'rx_inbox');
  v_alg := public.hospital_can(v_biz, 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging');
  PERFORM public.hospital_audit(v_biz, 'view', 'patient_timeline', p_client_id::text, p_client_id, '{}'::jsonb);
  RETURN QUERY
  WITH enc AS (
    SELECT e.* FROM public.encounters e WHERE e.client_id = p_client_id AND e.business_id = v_biz AND public.hospital_visit_in_scope(e.id)
  )
  SELECT * FROM (
    SELECT e.created_at, 'encounter'::text, e.id, initcap(replace(e.encounter_type, '_', ' ')) || ' visit ' || e.reg_no,
           concat_ws(' · ', nullif(e.department, ''), 'arrived: ' || replace(e.source, '_', ' '), nullif(e.assigned_doctor, '')), NULL::text, e.id
      FROM enc e
    UNION ALL
    SELECT r.created_at, 'routing', r.patient_id, 'Routed' || coalesce(' to ' || r.to_department, ''), r.reason, r.routed_by_name, r.id
      FROM public.encounter_routes r JOIN enc e ON e.id = r.patient_id
    UNION ALL
    SELECT e.closed_at, 'discharge', e.id, 'Visit ' || e.reg_no || ' closed', replace(e.status, '_', ' '), NULL, e.id
      FROM enc e WHERE e.closed_at IS NOT NULL AND e.status = 'discharged'
    UNION ALL
    SELECT x.raised_at, 'escalation', x.patient_id, 'Escalated (' || x.urgency || ')',
           x.reason || CASE WHEN x.status = 'resolved' THEN ' · resolved: ' || coalesce(x.resolution, '') ELSE ' · ' || x.status END, x.raised_by_name, x.id
      FROM public.clinical_escalations x JOIN enc e ON e.id = x.patient_id WHERE v_obs
    UNION ALL
    SELECT i.created_at, 'care_plan', i.patient_id, 'Care plan: ' || i.need, i.intervention || ' · ' || i.status, i.created_by_name, i.id
      FROM public.care_plan_items i JOIN enc e ON e.id = i.patient_id WHERE v_obs
    UNION ALL
    SELECT coalesce(t.assessed_at, t.created_at), 'observation', t.patient_id,
           CASE WHEN t.assessment_kind = 'reassessment' THEN 'Reassessment' ELSE 'Triage assessment' END || coalesce(': ' || t.priority_label, ''),
           concat_ws(' · ', 'BP ' || nullif(t.bp, ''), 'Pulse ' || nullif(t.pulse, ''), 'Temp ' || nullif(t.temperature, ''),
                     'SpO2 ' || nullif(t.spo2, ''), 'Weight ' || nullif(t.weight, '')), t.nurse_name, t.id
      FROM public.triage t JOIN enc e ON e.id = t.patient_id WHERE v_obs
    UNION ALL
    SELECT c.created_at, 'consultation', c.patient_id, 'Consultation',
           concat_ws(' · ', nullif(c.primary_diagnosis, ''), nullif(c.secondary_diagnosis, ''), nullif(c.disposition, '')), coalesce(c.signed_by_name, c.doctor_name), c.id
      FROM public.consultations c JOIN enc e ON e.id = c.patient_id WHERE v_doc
    UNION ALL
    SELECT c.created_at, 'admission', c.patient_id, 'Admitted', nullif(c.ward, ''), coalesce(c.signed_by_name, c.doctor_name), c.id
      FROM public.consultations c JOIN enc e ON e.id = c.patient_id WHERE c.disposition = 'Admit'
    UNION ALL
    SELECT c.created_at, 'referral', c.patient_id, CASE WHEN c.disposition = 'Emergency Transfer' THEN 'Emergency transfer' ELSE 'Referred' END,
           CASE WHEN v_doc THEN concat_ws(' · ', nullif(c.referral_dest, ''), nullif(c.referral_reason, '')) ELSE nullif(c.referral_dest, '') END,
           coalesce(c.signed_by_name, c.doctor_name), c.id
      FROM public.consultations c JOIN enc e ON e.id = c.patient_id WHERE c.disposition IN ('Refer to Specialist', 'Emergency Transfer')
    UNION ALL
    SELECT a.created_at, 'amendment', a.patient_id, 'Consultation addendum', a.note, a.author_name, a.id
      FROM public.consultation_addenda a JOIN enc e ON e.id = a.patient_id WHERE v_doc
    UNION ALL
    SELECT coalesce(d.signed_at, d.created_at), CASE WHEN d.note_type = 'procedure_note' THEN 'procedure' ELSE 'note' END, d.patient_id,
           d.title, replace(d.note_type, '_', ' ') || CASE WHEN d.status = 'signed' THEN ' · signed' ELSE ' · draft' END, d.author_name, d.id
      FROM public.clinical_documents d JOIN enc e ON e.id = d.patient_id WHERE v_obs AND (d.status = 'signed' OR d.author_id = auth.uid())
    UNION ALL
    SELECT m.created_at, 'amendment', m.patient_id, initcap(m.kind) || ' to a document', coalesce(m.reason, ''), m.author_name, m.id
      FROM public.clinical_document_amendments m JOIN enc e ON e.id = m.patient_id WHERE v_obs
    UNION ALL
    SELECT l.created_at, 'order', l.patient_id, 'Lab request',
           (SELECT string_agg(coalesce(x ->> 'name', x #>> '{}'), ', ') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(l.tests) = 'array' THEN l.tests ELSE '[]'::jsonb END) x),
           l.requested_by, l.id
      FROM public.lab_requests l JOIN enc e ON e.id = l.patient_id WHERE v_lab
    UNION ALL
    SELECT r.created_at, 'result', r.patient_id, 'Lab results', nullif(r.summary, ''), r.performed_by, r.id
      FROM public.lab_results r JOIN enc e ON e.id = r.patient_id WHERE v_lab
    UNION ALL
    SELECT i.created_at, 'order', i.patient_id, 'Imaging request', concat_ws(' · ', i.scan_type, nullif(i.body_part, '')), i.requested_by, i.id
      FROM public.imaging_requests i JOIN enc e ON e.id = i.patient_id WHERE v_img
    UNION ALL
    SELECT i.created_at, 'result', i.patient_id, 'Imaging report: ' || coalesce(i.scan_type, ''), left(i.report, 160), i.performed_by, i.id
      FROM public.imaging_requests i JOIN enc e ON e.id = i.patient_id WHERE v_img AND i.status = 'completed'
    UNION ALL
    SELECT p.created_at, 'prescription', p.patient_id, 'Prescription',
           (SELECT string_agg(x ->> 'name', ', ') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.medicines) = 'array' THEN p.medicines ELSE '[]'::jsonb END) x),
           p.doctor_name, p.id
      FROM public.prescriptions p JOIN enc e ON e.id = p.patient_id WHERE v_rx
    UNION ALL
    SELECT p.dispensed_at, 'dispense', p.patient_id, 'Dispensed', NULL, p.dispensed_by, p.id
      FROM public.prescriptions p JOIN enc e ON e.id = p.patient_id WHERE v_rx AND p.status = 'dispensed' AND p.dispensed_at IS NOT NULL
    UNION ALL
    SELECT f.created_at, 'follow_up', f.patient_id, 'Follow-up booked', concat_ws(' · ', nullif(f.follow_up_date, ''), nullif(f.clinic, '')), NULL, f.id
      FROM public.follow_ups f JOIN enc e ON e.id = f.patient_id
    UNION ALL
    SELECT a.recorded_at, 'allergy', a.patient_id, 'Allergy: ' || a.substance,
           concat_ws(' · ', nullif(a.reaction, ''), a.severity, CASE WHEN a.status <> 'active' THEN replace(a.status, '_', ' ') END), a.recorded_by_name, a.id
      FROM public.patient_allergies a WHERE v_alg AND a.client_id = p_client_id AND a.business_id = v_biz
  ) t
  ORDER BY 1 DESC NULLS LAST;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_patient_timeline(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_patient_timeline(uuid) TO authenticated, service_role;
