-- ─────────────────────────────────────────────────────────────────────────────
-- ADR: preparing, queuing and recording a submission to NAFDAC. 2026-12-31.
-- Docs: docs/carehub/NAFDAC_EREPORTING.md
-- Status: APPLIED to production 2027-01-01 with the owner's approval. Tested on PGlite (apps/carefind/src/test/adr/nafdacSubmissionQueue.db.test.js).
-- Apply after carehub_20270459_adr_nafdac_form_fields.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHAT
-- 1. adr_regulatory_submissions (carehub_20270451) stays the one record per report, destination and version. It gains the
--    states pending, processing, failed, requires_attention and unconfirmed, and what a queue needs.
-- 2. adr_submission_attempts: every try, with its times, outcome, error category and evidence. adr_submission_events gains
--    the worker's steps, on the same append-only timeline.
-- 3. For a platform administrator: queue_adr_submission, record_adr_submission_check, record_adr_submission_result,
--    list_adr_submissions, get_adr_submission_history.
-- 4. For the worker (service_role only): claim_adr_submission, get_adr_submission_payload, record_adr_submission_step,
--    finish_adr_submission_attempt.
--
-- RULES THE DATABASE KEEPS, WHATEVER THE WORKER SAYS
-- * One claim at a time per submission: the row is locked, and a unique index allows one open attempt.
-- * The worker must record "submission_attempted" BEFORE it presses Submit. From then on the attempt can end only as
--   submitted (with evidence), unconfirmed, or refused by the form itself. It can never go back to the queue by itself.
-- * A worker that disappears: before Submit the job is queued again; after Submit it is unconfirmed.
-- * An unconfirmed submission is queued again only after a person recorded that they checked with NAFDAC.
-- * A case that was, or may have been, reported already (by the reporter, or by an earlier version) needs a written reason.
-- * submitted needs a transmission time and either NAFDAC's reference or the evidence that was seen.
--
-- SECURITY
-- * nafdac_automated_submission_enabled is OFF. While it is off nothing can be queued or claimed. Switching it on is the
--   record that NAFDAC permits automated submission.
-- * No API role can write the tables. The payload is given only for an attempt that is open, and only to service_role.
-- * Attempts hold categories, step names and the reference. No patient or reporter detail: the functions refuse free
--   diagnostics longer than 300 characters, and the worker sends field names, never values.
-- * Reporters, facilities and companies see the state, never the attempts or the worker's steps.
--
-- EXISTING DATA: none is changed. One row is added to feature_flags.
--
-- ROLLBACK (export the tables first)
--   DROP FUNCTION IF EXISTS public.queue_adr_submission(uuid, text), public.record_adr_submission_check(uuid, text),
--     public.record_adr_submission_result(uuid, text, text, text, timestamptz), public.get_adr_submission_history(uuid),
--     public.list_adr_submissions(text, text, text, text, text, date, date, text, boolean, integer, integer),
--     public.claim_adr_submission(text, integer), public.get_adr_submission_payload(uuid),
--     public.record_adr_submission_step(uuid, text, text), public.finish_adr_submission_attempt(uuid, text, text, text, text, text, integer),
--     public.get_adr_queue_health(), public.adr_open_attempt(uuid), public.adr_may_be_reported(uuid);
--   DROP TABLE IF EXISTS public.adr_submission_attempts CASCADE;
--   Re-create adr_submission_guard, get_pv_feature_flags and get_adr_regulatory_status from carehub_20270451. The wider CHECKs and the added columns may stay.
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF to_regclass('public.adr_regulatory_submissions') IS NULL OR NOT EXISTS (SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'adr_reports' AND column_name = 'patient_age_unit') THEN
    RAISE EXCEPTION 'Apply carehub_20270459_adr_nafdac_form_fields first';
  END IF;
END $$;

-- ── 1. The switch ───────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.feature_flags DROP CONSTRAINT IF EXISTS feature_flags_key_check;
ALTER TABLE public.feature_flags ADD CONSTRAINT feature_flags_key_check CHECK (key IN (
  'ecommerce_enabled','booking_enabled','visible_on_carefind','maintenance_mode',
  'nafdac_external_handoff_enabled','vigimobile_integration_enabled','vigiflow_integration_enabled',
  'e2b_r3_validated_export_enabled','vigiaccess_api_enabled','meddra_terminology_enabled','whodrug_terminology_enabled',
  'nafdac_automated_submission_enabled'
));
INSERT INTO public.feature_flags (key, enabled) VALUES ('nafdac_automated_submission_enabled', false) ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.get_pv_feature_flags()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(jsonb_object_agg(key, enabled), '{}'::jsonb) FROM feature_flags
   WHERE key IN ('nafdac_external_handoff_enabled','vigimobile_integration_enabled','vigiflow_integration_enabled',
                 'e2b_r3_validated_export_enabled','vigiaccess_api_enabled','meddra_terminology_enabled','whodrug_terminology_enabled',
                 'nafdac_automated_submission_enabled')
$$;

-- ── 2. Tables ───────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.adr_regulatory_submissions
  ADD COLUMN IF NOT EXISTS confirmation_evidence text CHECK (length(confirmation_evidence) <= 1000),
  ADD COLUMN IF NOT EXISTS queued_at timestamptz,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text CHECK (length(last_error) <= 400);
ALTER TABLE public.adr_regulatory_submissions DROP CONSTRAINT IF EXISTS adr_regulatory_submissions_status_check;
ALTER TABLE public.adr_regulatory_submissions ADD CONSTRAINT adr_regulatory_submissions_status_check CHECK (status IN (
  'handoff_opened','reporter_confirmed','submitted','accepted','rejected','follow_up_required',
  'pending','processing','failed','requires_attention','unconfirmed'));
ALTER TABLE public.adr_regulatory_submissions DROP CONSTRAINT IF EXISTS adr_regulatory_submissions_evidence_check;
ALTER TABLE public.adr_regulatory_submissions ADD CONSTRAINT adr_regulatory_submissions_evidence_check CHECK (
  (status <> 'submitted' OR (transmitted_at IS NOT NULL AND coalesce(external_reference, confirmation_evidence) IS NOT NULL))
  AND (status <> 'accepted' OR (acknowledged_at IS NOT NULL AND coalesce(external_reference, confirmation_evidence) IS NOT NULL))
  AND (status <> 'rejected' OR (acknowledged_at IS NOT NULL AND coalesce(response_code, response_detail) IS NOT NULL)));
CREATE INDEX IF NOT EXISTS adr_regulatory_submissions_queue_idx ON public.adr_regulatory_submissions (next_attempt_at) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS public.adr_submission_attempts (
  attempt_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES public.adr_regulatory_submissions(submission_id) ON DELETE CASCADE,
  attempt_number integer NOT NULL CHECK (attempt_number >= 1),
  method text NOT NULL CHECK (method IN ('worker','manual')),
  worker_id text CHECK (length(worker_id) <= 120),
  recorded_by uuid,                       -- the administrator, for a manual one
  started_at timestamptz NOT NULL DEFAULT now(),
  lease_expires_at timestamptz,
  submit_started_at timestamptz,          -- set before Submit is pressed: after this NAFDAC may have the report
  completed_at timestamptz,
  outcome text CHECK (outcome IN ('submitted','failed','retry','requires_attention','unconfirmed')),
  error_category text CHECK (error_category IN ('mapping','validation','form_changed','form_not_verified','form_unavailable','network','timeout','browser',
    'captcha','access_denied','rejected_by_form','no_confirmation','worker_lost','other')),
  diagnostic text CHECK (length(diagnostic) <= 300),
  evidence_reference text CHECK (length(evidence_reference) <= 1000),
  CONSTRAINT adr_submission_attempts_number_key UNIQUE (submission_id, attempt_number),
  CONSTRAINT adr_submission_attempts_done_check CHECK ((completed_at IS NULL) = (outcome IS NULL))
);
-- At most one open attempt per submission.
CREATE UNIQUE INDEX IF NOT EXISTS adr_submission_attempts_open_key ON public.adr_submission_attempts (submission_id) WHERE completed_at IS NULL;
COMMENT ON TABLE public.adr_submission_attempts IS 'Every try at giving a report to a regulator. No patient or reporter data.';

ALTER TABLE public.adr_submission_events
  ADD COLUMN IF NOT EXISTS attempt_id uuid REFERENCES public.adr_submission_attempts(attempt_id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS step text CHECK (step IN ('worker_started','report_validated','form_opened','fields_populated','validation_performed','submission_attempted','response_detected'));

ALTER TABLE public.adr_submission_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.adr_submission_attempts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.adr_submission_attempts TO service_role;

-- ── 3. Guards ───────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.adr_submission_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_from text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.transmitted_at IS NOT NULL OR OLD.acknowledged_at IS NOT NULL OR OLD.status IN ('processing','unconfirmed') THEN
      RAISE EXCEPTION 'a regulatory record that may have reached the regulator cannot be deleted' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  v_from := CASE WHEN TG_OP = 'INSERT' THEN 'not_started' ELSE OLD.status END;
  IF NEW.status IS DISTINCT FROM v_from AND NOT (
       (v_from = 'not_started'        AND NEW.status IN ('handoff_opened','pending','submitted','rejected'))
    OR (v_from = 'handoff_opened'     AND NEW.status IN ('reporter_confirmed','pending','submitted','rejected','follow_up_required'))
    OR (v_from = 'reporter_confirmed' AND NEW.status IN ('pending','submitted','rejected','follow_up_required'))
    OR (v_from = 'pending'            AND NEW.status IN ('processing','requires_attention','submitted'))
    OR (v_from = 'processing'         AND NEW.status IN ('pending','submitted','failed','requires_attention','unconfirmed'))
    OR (v_from = 'failed'             AND NEW.status IN ('pending','requires_attention','submitted'))
    OR (v_from = 'requires_attention' AND NEW.status IN ('pending','submitted'))
    OR (v_from = 'unconfirmed'        AND NEW.status IN ('requires_attention','submitted'))
    OR (v_from = 'submitted'          AND NEW.status IN ('accepted','rejected','follow_up_required'))
    OR (v_from = 'accepted'           AND NEW.status = 'follow_up_required')
    OR (v_from = 'rejected'           AND NEW.status = 'follow_up_required')
    OR (v_from = 'follow_up_required' AND NEW.status IN ('submitted','accepted','rejected'))) THEN
    RAISE EXCEPTION 'regulatory status cannot change from % to %', v_from, NEW.status USING ERRCODE = '22023';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.submission_id, NEW.report_id, NEW.destination, NEW.destination_organisation, NEW.destination_country,
        NEW.submission_version, NEW.idempotency_key, NEW.created_at)
       IS DISTINCT FROM (OLD.submission_id, OLD.report_id, OLD.destination, OLD.destination_organisation, OLD.destination_country,
        OLD.submission_version, OLD.idempotency_key, OLD.created_at)
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.attempt_count < OLD.attempt_count
       OR (OLD.external_reference IS NOT NULL AND NEW.external_reference IS DISTINCT FROM OLD.external_reference)
       OR (OLD.confirmation_evidence IS NOT NULL AND NEW.confirmation_evidence IS DISTINCT FROM OLD.confirmation_evidence)
       OR (OLD.transmitted_at IS NOT NULL AND NEW.transmitted_at IS DISTINCT FROM OLD.transmitted_at)
       OR (OLD.handoff_opened_at IS NOT NULL AND NEW.handoff_opened_at IS DISTINCT FROM OLD.handoff_opened_at)
       OR (OLD.reporter_confirmed_at IS NOT NULL AND NEW.reporter_confirmed_at IS DISTINCT FROM OLD.reporter_confirmed_at) THEN
      RAISE EXCEPTION 'the history of a regulatory submission cannot be changed' USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END $$;

-- An attempt is written once and completed once.
CREATE OR REPLACE FUNCTION public.adr_submission_attempts_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM adr_regulatory_submissions s WHERE s.submission_id = OLD.submission_id) THEN
      RAISE EXCEPTION 'submission attempts cannot be deleted' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.completed_at IS NOT NULL
     OR (NEW.attempt_id, NEW.submission_id, NEW.attempt_number, NEW.method, NEW.started_at) IS DISTINCT FROM (OLD.attempt_id, OLD.submission_id, OLD.attempt_number, OLD.method, OLD.started_at)
     OR (OLD.submit_started_at IS NOT NULL AND NEW.submit_started_at IS DISTINCT FROM OLD.submit_started_at) THEN
    RAISE EXCEPTION 'a submission attempt cannot be rewritten' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_adr_submission_attempts_guard ON public.adr_submission_attempts;
CREATE TRIGGER trg_adr_submission_attempts_guard BEFORE UPDATE OR DELETE ON public.adr_submission_attempts
  FOR EACH ROW EXECUTE FUNCTION public.adr_submission_attempts_guard();
REVOKE ALL ON FUNCTION public.adr_submission_guard(), public.adr_submission_attempts_guard() FROM PUBLIC, anon, authenticated;

-- The worker's steps are for platform administrators (get_adr_submission_history), not for reporters and facilities.
DO $$
DECLARE
  v_def text := replace(pg_get_functiondef('public.get_adr_regulatory_status(uuid[])'::regprocedure), E'\r', '');
  v_old constant text := 'WHERE e.submission_id = s.submission_id)';
BEGIN
  IF position('e.step IS NULL' IN v_def) > 0 THEN RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'get_adr_regulatory_status is not the version this migration expects';
  END IF;
  EXECUTE replace(v_def, v_old, 'WHERE e.submission_id = s.submission_id AND e.step IS NULL)');
END $$;

-- ── 4. For a platform administrator ─────────────────────────────────────────────────────────────────────────────
-- The newest NAFDAC public e-Reporting record of a report, and whether the case may be with NAFDAC already.
CREATE OR REPLACE FUNCTION public.adr_may_be_reported(p_report_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM adr_case_chain(p_report_id) c JOIN adr_regulatory_submissions s ON s.report_id = c.report_id
    WHERE s.transmitted_at IS NOT NULL OR s.handoff_opened_at IS NOT NULL OR s.status = 'unconfirmed'
       OR EXISTS (SELECT 1 FROM adr_submission_attempts a WHERE a.submission_id = s.submission_id AND a.submit_started_at IS NOT NULL
                    AND a.error_category IS DISTINCT FROM 'rejected_by_form'))
$$;
REVOKE ALL ON FUNCTION public.adr_may_be_reported(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.queue_adr_submission(p_report_id uuid, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_dest constant text := 'nafdac_public_ereporting';
  v_reason text := nullif(trim(p_reason), '');
  r adr_reports;
  s adr_regulatory_submissions;
  v_from text;
  v_version integer;
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;
  IF NOT public.adr_pv_flag('nafdac_automated_submission_enabled') THEN
    RAISE EXCEPTION 'Automated submission is switched off' USING ERRCODE = '55000';
  END IF;
  IF length(v_reason) > 500 THEN RAISE EXCEPTION 'Give a reason of up to 500 characters' USING ERRCODE = '22023'; END IF;
  SELECT * INTO r FROM adr_reports WHERE report_id = p_report_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Report not found' USING ERRCODE = 'P0002'; END IF;
  IF r.gate_validated_at IS NULL THEN RAISE EXCEPTION 'Only a submitted report can be queued' USING ERRCODE = '22023'; END IF;

  SELECT * INTO s FROM adr_regulatory_submissions WHERE report_id = p_report_id AND destination = c_dest ORDER BY submission_version DESC LIMIT 1 FOR UPDATE;
  IF s.status IN ('pending','processing') THEN
    RETURN jsonb_build_object('submission_id', s.submission_id, 'status', s.status, 'noop', true);
  END IF;
  IF s.status IN ('submitted','accepted') THEN RAISE EXCEPTION 'This report is already with NAFDAC' USING ERRCODE = '22023'; END IF;
  IF s.status = 'unconfirmed' THEN
    RAISE EXCEPTION 'Check with NAFDAC first, and record what you found' USING ERRCODE = '22023';
  END IF;
  IF v_reason IS NULL AND public.adr_may_be_reported(p_report_id) THEN
    RAISE EXCEPTION 'This case may already be with NAFDAC. Say why it should be sent again' USING ERRCODE = '22023';
  END IF;

  v_from := coalesce(s.status, 'not_started');
  IF s.submission_id IS NULL OR s.status IN ('rejected','follow_up_required') THEN
    v_version := coalesce(s.submission_version, 0) + 1;
    v_from := 'not_started';
    INSERT INTO adr_regulatory_submissions (report_id, destination, channel, status, submission_version, previous_submission_id, queued_at, next_attempt_at, idempotency_key, created_by, last_updated_by)
    VALUES (p_report_id, c_dest, 'authorised_integration', 'pending', v_version, s.submission_id, now(), now(), p_report_id || ':' || c_dest || ':' || v_version, auth.uid(), auth.uid())
    RETURNING * INTO s;
  ELSE
    UPDATE adr_regulatory_submissions SET status = 'pending', channel = 'authorised_integration', queued_at = now(), next_attempt_at = now(), last_error = NULL, last_updated_by = auth.uid()
     WHERE submission_id = s.submission_id;
  END IF;
  PERFORM public.adr_submission_log(s.submission_id, v_from, 'pending', 'platform', auth.uid(), 'platform_review', NULL, v_reason, NULL);
  RETURN jsonb_build_object('submission_id', s.submission_id, 'status', 'pending', 'noop', false);
END $$;

-- A person looked and NAFDAC has no such report (unconfirmed), or takes a waiting or failed one out of the queue.
CREATE OR REPLACE FUNCTION public.record_adr_submission_check(p_submission_id uuid, p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s adr_regulatory_submissions;
  v_note text := nullif(trim(p_note), '');
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;
  IF v_note IS NULL OR length(v_note) > 500 THEN RAISE EXCEPTION 'Say what was checked, in up to 500 characters' USING ERRCODE = '22023'; END IF;
  SELECT * INTO s FROM adr_regulatory_submissions WHERE submission_id = p_submission_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Submission not found' USING ERRCODE = 'P0002'; END IF;
  IF s.status NOT IN ('unconfirmed','pending','failed') THEN
    RAISE EXCEPTION 'There is nothing to check for this submission' USING ERRCODE = '22023';
  END IF;
  UPDATE adr_regulatory_submissions SET status = 'requires_attention', next_attempt_at = NULL, last_updated_by = auth.uid() WHERE submission_id = s.submission_id;
  PERFORM public.adr_submission_log(s.submission_id, s.status, 'requires_attention', 'platform', auth.uid(), 'platform_review', NULL, v_note, NULL);
  RETURN jsonb_build_object('submission_id', s.submission_id, 'status', 'requires_attention', 'noop', false);
END $$;

-- An administrator entered the report on NAFDAC's form, or found it there, or holds NAFDAC's acknowledgement.
-- p_result: 'submitted' or 'acknowledged'. The evidence is what was seen, in words; the reference is NAFDAC's, if it gave one.
CREATE OR REPLACE FUNCTION public.record_adr_submission_result(p_report_id uuid, p_result text, p_reference text, p_evidence text, p_occurred_at timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_dest constant text := 'nafdac_public_ereporting';
  v_ref text := nullif(trim(p_reference), '');
  v_evidence text := nullif(trim(p_evidence), '');
  v_status text := CASE p_result WHEN 'submitted' THEN 'submitted' WHEN 'acknowledged' THEN 'accepted' END;
  v_submitted timestamptz;
  v_from text;
  v_version integer;
  s adr_regulatory_submissions;
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;
  IF v_status IS NULL THEN RAISE EXCEPTION 'Choose what happened' USING ERRCODE = '22023'; END IF;
  IF v_evidence IS NULL OR length(v_evidence) > 1000 THEN RAISE EXCEPTION 'Describe the confirmation you saw, in up to 1000 characters' USING ERRCODE = '22023'; END IF;
  IF length(v_ref) > 200 THEN RAISE EXCEPTION 'The reference is too long' USING ERRCODE = '22023'; END IF;
  SELECT r.gate_validated_at INTO v_submitted FROM adr_reports r WHERE r.report_id = p_report_id AND r.gate_validated_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Report not found' USING ERRCODE = 'P0002'; END IF;
  IF p_occurred_at IS NULL OR p_occurred_at > now() + interval '5 minutes' OR p_occurred_at < v_submitted - interval '1 day' THEN
    RAISE EXCEPTION 'The date is not valid for this report' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO s FROM adr_regulatory_submissions WHERE report_id = p_report_id AND destination = c_dest ORDER BY submission_version DESC LIMIT 1 FOR UPDATE;
  IF v_status = 'accepted' THEN
    IF s.status IS DISTINCT FROM 'submitted' THEN RAISE EXCEPTION 'Record the submission before its acknowledgement' USING ERRCODE = '22023'; END IF;
  ELSIF s.status = 'processing' THEN RAISE EXCEPTION 'This report is being submitted now. Wait for the result' USING ERRCODE = '22023';
  ELSIF s.status IN ('submitted','accepted') THEN RAISE EXCEPTION 'This report is already recorded as submitted' USING ERRCODE = '22023';
  END IF;
  IF s.external_reference IS NOT NULL AND v_ref IS NOT NULL AND v_ref <> s.external_reference AND s.status NOT IN ('rejected','follow_up_required') THEN
    RAISE EXCEPTION 'This names a different NAFDAC reference from the one on record' USING ERRCODE = '22023';
  END IF;

  v_from := coalesce(s.status, 'not_started');
  IF v_status = 'accepted' THEN
    UPDATE adr_regulatory_submissions SET status = 'accepted', acknowledged_at = p_occurred_at, external_reference = coalesce(external_reference, v_ref), last_updated_by = auth.uid()
     WHERE submission_id = s.submission_id;
  ELSE
    IF s.submission_id IS NULL OR s.status IN ('rejected','follow_up_required') THEN
      v_version := coalesce(s.submission_version, 0) + 1;
      v_from := 'not_started';
      INSERT INTO adr_regulatory_submissions (report_id, destination, channel, status, submission_version, previous_submission_id, transmitted_at, external_reference, confirmation_evidence,
          attempt_count, last_attempt_at, idempotency_key, created_by, last_updated_by)
      VALUES (p_report_id, c_dest, 'external_portal', 'submitted', v_version, s.submission_id, p_occurred_at, v_ref, v_evidence, 1, now(), p_report_id || ':' || c_dest || ':' || v_version, auth.uid(), auth.uid())
      RETURNING * INTO s;
    ELSE
      UPDATE adr_regulatory_submissions SET status = 'submitted', transmitted_at = p_occurred_at, external_reference = coalesce(external_reference, v_ref), confirmation_evidence = v_evidence,
          attempt_count = attempt_count + 1, last_attempt_at = now(), next_attempt_at = NULL, last_error = NULL, last_updated_by = auth.uid()
       WHERE submission_id = s.submission_id RETURNING * INTO s;
    END IF;
    INSERT INTO adr_submission_attempts (submission_id, attempt_number, method, recorded_by, submit_started_at, completed_at, outcome, evidence_reference)
    VALUES (s.submission_id, s.attempt_count, 'manual', auth.uid(), p_occurred_at, now(), 'submitted', coalesce(v_ref, 'described by the administrator'));
  END IF;
  PERFORM public.adr_submission_log(s.submission_id, v_from, v_status, 'platform', auth.uid(), 'platform_review', v_ref, v_evidence, NULL);
  RETURN jsonb_build_object('submission_id', s.submission_id, 'status', v_status, 'noop', false);
END $$;

-- Attempts, steps and decisions of one report's submissions.
CREATE OR REPLACE FUNCTION public.get_adr_submission_history(p_report_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;
  RETURN jsonb_build_object(
    'may_be_reported', public.adr_may_be_reported(p_report_id),
    'attempts', coalesce((SELECT jsonb_agg(jsonb_build_object('attempt_id', a.attempt_id, 'submission_version', s.submission_version, 'attempt_number', a.attempt_number, 'method', a.method,
        'started_at', a.started_at, 'submit_started_at', a.submit_started_at, 'completed_at', a.completed_at, 'outcome', a.outcome, 'error_category', a.error_category,
        'diagnostic', a.diagnostic, 'evidence_reference', a.evidence_reference) ORDER BY a.started_at DESC, a.attempt_number DESC)
      FROM adr_submission_attempts a JOIN adr_regulatory_submissions s USING (submission_id) WHERE s.report_id = p_report_id), '[]'::jsonb),
    'events', coalesce((SELECT jsonb_agg(jsonb_build_object('previous_status', e.previous_status, 'new_status', e.new_status, 'step', e.step, 'actor_type', e.actor_type,
        'reference', e.reference, 'detail', e.detail, 'created_at', e.created_at) ORDER BY e.created_at, (e.step IS NULL), e.event_id)
      FROM adr_submission_events e JOIN adr_regulatory_submissions s USING (submission_id) WHERE s.report_id = p_report_id), '[]'::jsonb),
    'evidence', (SELECT s.confirmation_evidence FROM adr_regulatory_submissions s WHERE s.report_id = p_report_id AND s.confirmation_evidence IS NOT NULL ORDER BY s.submission_version DESC LIMIT 1));
END $$;

-- The register: one row per submitted report (each follow-up is a report of its own), a page at a time, with the counts
-- of every state for the cards. The counts follow every filter except the state itself.
CREATE OR REPLACE FUNCTION public.list_adr_submissions(p_status text DEFAULT NULL, p_search text DEFAULT NULL, p_qualification text DEFAULT NULL, p_seriousness text DEFAULT NULL,
  p_medicine text DEFAULT NULL, p_from date DEFAULT NULL, p_to date DEFAULT NULL, p_sort text DEFAULT 'received', p_desc boolean DEFAULT true, p_limit integer DEFAULT 25, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_like text := '%' || replace(replace(replace(nullif(trim(p_search), ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_med text := '%' || replace(replace(replace(nullif(trim(p_medicine), ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_out jsonb;
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;
  IF p_sort IS NULL OR p_sort NOT IN ('received','number','status','last_attempt') THEN RAISE EXCEPTION 'unknown sort' USING ERRCODE = '22023'; END IF;
  WITH base AS (
    SELECT r.report_id, r.report_number, coalesce(r.gate_validated_at, r.created_at) AS received_at, r.reporter_qualification, r.report_source,
      coalesce(s.status, 'not_started') AS status, s.external_reference, s.reporter_reference, s.last_attempt_at, coalesce(s.attempt_count, 0) AS attempts, s.last_error, s.transmitted_at,
      (SELECT string_agg(p.product_brand_name, ', ' ORDER BY p.created_at) FROM adr_report_products p WHERE p.report_id = r.report_id) AS medicines,
      (SELECT string_agg(x.reaction_description, '; ' ORDER BY x.created_at) FROM adr_report_reactions x WHERE x.report_id = r.report_id) AS reactions,
      -- The shared rule: yes if a criterion is met, no if every one was answered no, otherwise not established.
      (SELECT CASE WHEN bool_or(x.seriousness_death OR x.seriousness_life_threatening OR x.seriousness_hospitalization OR x.seriousness_disability
                      OR x.seriousness_congenital_anomaly OR x.seriousness_other_medically_important) THEN 'serious'
                   WHEN bool_or(coalesce(cardinality(x.seriousness_unknown), 0) > 0) OR count(*) = 0 THEN 'not_established' ELSE 'not_serious' END
         FROM adr_report_reactions x WHERE x.report_id = r.report_id) AS seriousness
    FROM adr_reports r
    -- One row for the report: the regulator's own channels weigh by what they say, as latestSubmission() does.
    LEFT JOIN LATERAL (SELECT n.* FROM (SELECT DISTINCT ON (z.destination) z.* FROM adr_regulatory_submissions z WHERE z.report_id = r.report_id ORDER BY z.destination, z.submission_version DESC) n
      ORDER BY CASE n.status WHEN 'handoff_opened' THEN 1 WHEN 'reporter_confirmed' THEN 2 ELSE 3 END DESC, n.updated_at DESC LIMIT 1) s ON true
    WHERE r.status <> 'draft'
  ), hit AS (
    SELECT * FROM base b
     WHERE (v_like IS NULL OR b.report_number ILIKE v_like OR b.medicines ILIKE v_like OR b.external_reference ILIKE v_like OR b.reporter_reference ILIKE v_like)
       AND (v_med IS NULL OR b.medicines ILIKE v_med)
       AND (p_qualification IS NULL OR b.reporter_qualification = p_qualification)
       AND (p_seriousness IS NULL OR b.seriousness = p_seriousness)
       AND (p_from IS NULL OR (b.received_at AT TIME ZONE 'Africa/Lagos')::date >= p_from)
       AND (p_to IS NULL OR (b.received_at AT TIME ZONE 'Africa/Lagos')::date <= p_to)
  ), chosen AS (SELECT * FROM hit WHERE p_status IS NULL OR status = p_status),
  page AS (
    SELECT c.*, row_number() OVER (ORDER BY
        CASE WHEN p_desc THEN CASE p_sort WHEN 'number' THEN c.report_number WHEN 'status' THEN c.status END END DESC NULLS LAST,
        CASE WHEN NOT p_desc THEN CASE p_sort WHEN 'number' THEN c.report_number WHEN 'status' THEN c.status END END ASC NULLS LAST,
        CASE WHEN p_desc AND p_sort = 'last_attempt' THEN c.last_attempt_at END DESC NULLS LAST,
        CASE WHEN NOT p_desc AND p_sort = 'last_attempt' THEN c.last_attempt_at END ASC NULLS LAST,
        CASE WHEN p_desc OR p_sort <> 'received' THEN c.received_at END DESC,
        CASE WHEN NOT p_desc AND p_sort = 'received' THEN c.received_at END ASC, c.report_id) AS n
      FROM chosen c
     ORDER BY n LIMIT greatest(1, least(coalesce(p_limit, 25), 500)) OFFSET greatest(coalesce(p_offset, 0), 0)
  )
  SELECT jsonb_build_object('total', (SELECT count(*) FROM chosen), 'received', (SELECT count(*) FROM hit),
           'counts', coalesce((SELECT jsonb_object_agg(q.status, q.n) FROM (SELECT status, count(*) AS n FROM hit GROUP BY status) q), '{}'::jsonb),
           'rows', coalesce((SELECT jsonb_agg(to_jsonb(page) - 'n' ORDER BY page.n) FROM page), '[]'::jsonb)) INTO v_out;
  RETURN v_out;
END $$;

REVOKE ALL ON FUNCTION public.queue_adr_submission(uuid, text), public.record_adr_submission_check(uuid, text), public.record_adr_submission_result(uuid, text, text, text, timestamptz),
  public.get_adr_submission_history(uuid), public.list_adr_submissions(text, text, text, text, text, date, date, text, boolean, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.queue_adr_submission(uuid, text), public.record_adr_submission_check(uuid, text), public.record_adr_submission_result(uuid, text, text, text, timestamptz),
  public.get_adr_submission_history(uuid), public.list_adr_submissions(text, text, text, text, text, date, date, text, boolean, integer, integer) TO authenticated;

-- ── 5. For the worker: service_role only ────────────────────────────────────────────────────────────────────────
-- Settles what a lost worker left behind, then gives out one waiting submission. Null when there is nothing to do.
CREATE OR REPLACE FUNCTION public.claim_adr_submission(p_worker text, p_lease_seconds integer DEFAULT 600)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  a record;
  s adr_regulatory_submissions;
  v_to text;
  v_attempt uuid;
BEGIN
  IF nullif(trim(p_worker), '') IS NULL OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 3600 THEN
    RAISE EXCEPTION 'a worker name and a lease of 30 to 3600 seconds are needed' USING ERRCODE = '22023';
  END IF;
  -- Runs even while the switch is off: a job that may have reached NAFDAC must not stay "processing".
  FOR a IN SELECT t.attempt_id, t.submission_id, t.submit_started_at FROM adr_submission_attempts t JOIN adr_regulatory_submissions q USING (submission_id)
            WHERE t.completed_at IS NULL AND t.lease_expires_at < now() AND q.status = 'processing' FOR UPDATE OF q, t SKIP LOCKED LOOP
    v_to := CASE WHEN a.submit_started_at IS NULL THEN 'pending' ELSE 'unconfirmed' END;
    UPDATE adr_submission_attempts SET completed_at = now(), outcome = CASE v_to WHEN 'pending' THEN 'retry' ELSE 'unconfirmed' END, error_category = 'worker_lost' WHERE attempt_id = a.attempt_id;
    UPDATE adr_regulatory_submissions SET status = v_to, next_attempt_at = CASE v_to WHEN 'pending' THEN now() END, last_error = 'worker_lost' WHERE submission_id = a.submission_id;
    PERFORM public.adr_submission_log(a.submission_id, 'processing', v_to, 'integration', NULL, 'authorised_integration', NULL, 'The worker stopped responding', NULL);
  END LOOP;

  IF NOT public.adr_pv_flag('nafdac_automated_submission_enabled') THEN RETURN NULL; END IF;
  SELECT * INTO s FROM adr_regulatory_submissions WHERE status = 'pending' AND next_attempt_at <= now() ORDER BY next_attempt_at, created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE adr_regulatory_submissions SET status = 'processing', attempt_count = attempt_count + 1, last_attempt_at = now() WHERE submission_id = s.submission_id RETURNING * INTO s;
  INSERT INTO adr_submission_attempts (submission_id, attempt_number, method, worker_id, lease_expires_at)
  VALUES (s.submission_id, s.attempt_count, 'worker', left(trim(p_worker), 120), now() + make_interval(secs => p_lease_seconds)) RETURNING attempt_id INTO v_attempt;
  INSERT INTO adr_submission_events (submission_id, attempt_id, previous_status, new_status, step, actor_type, source)
  VALUES (s.submission_id, v_attempt, 'pending', 'processing', 'worker_started', 'integration', 'authorised_integration');
  RETURN jsonb_build_object('attempt_id', v_attempt, 'submission_id', s.submission_id, 'attempt_number', s.attempt_count,
    'report_number', (SELECT r.report_number FROM adr_reports r WHERE r.report_id = s.report_id));
END $$;

-- The open attempt and its submission, locked. Refuses one that is finished or whose lease has run out.
CREATE OR REPLACE FUNCTION public.adr_open_attempt(p_attempt_id uuid)
RETURNS public.adr_submission_attempts LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a adr_submission_attempts;
BEGIN
  PERFORM 1 FROM adr_regulatory_submissions s JOIN adr_submission_attempts t USING (submission_id) WHERE t.attempt_id = p_attempt_id AND s.status = 'processing' FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'this attempt is not open' USING ERRCODE = '55000'; END IF;
  SELECT * INTO a FROM adr_submission_attempts WHERE attempt_id = p_attempt_id AND method = 'worker' AND completed_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'this attempt is not open' USING ERRCODE = '55000'; END IF;
  RETURN a;
END $$;
REVOKE ALL ON FUNCTION public.adr_open_attempt(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_adr_submission_payload(p_attempt_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  a adr_submission_attempts := public.adr_open_attempt(p_attempt_id);
  v_report uuid := (SELECT s.report_id FROM adr_regulatory_submissions s WHERE s.submission_id = a.submission_id);
BEGIN
  RETURN jsonb_build_object(
    'report', (SELECT to_jsonb(r) - ARRAY['created_by_user_id','reporter_auth_user_id','follow_up_created_by','business_id'] FROM adr_reports r WHERE r.report_id = v_report),
    'products', coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at, p.product_id) FROM adr_report_products p WHERE p.report_id = v_report), '[]'::jsonb),
    'meds', coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at, p.med_id) FROM adr_report_concomitant_meds p WHERE p.report_id = v_report), '[]'::jsonb),
    'reactions', coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at, p.reaction_id) FROM adr_report_reactions p WHERE p.report_id = v_report), '[]'::jsonb));
END $$;

-- A step of the open attempt. 'submission_attempted' must be recorded before Submit is pressed: it cannot be taken back.
CREATE OR REPLACE FUNCTION public.record_adr_submission_step(p_attempt_id uuid, p_step text, p_detail text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a adr_submission_attempts := public.adr_open_attempt(p_attempt_id);
BEGIN
  IF p_step IS NULL OR p_step = 'worker_started' THEN RAISE EXCEPTION 'unknown step' USING ERRCODE = '22023'; END IF;
  IF length(p_detail) > 300 THEN RAISE EXCEPTION 'the detail is too long' USING ERRCODE = '22023'; END IF;
  IF p_step = 'submission_attempted' THEN
    IF a.submit_started_at IS NOT NULL THEN RAISE EXCEPTION 'Submit was already pressed in this attempt' USING ERRCODE = '55000'; END IF;
    IF a.lease_expires_at < now() THEN RAISE EXCEPTION 'the lease of this attempt has run out' USING ERRCODE = '55000'; END IF;
    IF NOT public.adr_pv_flag('nafdac_automated_submission_enabled') THEN RAISE EXCEPTION 'automated submission is switched off' USING ERRCODE = '55000'; END IF;
    UPDATE adr_submission_attempts SET submit_started_at = now() WHERE attempt_id = a.attempt_id;
  END IF;
  INSERT INTO adr_submission_events (submission_id, attempt_id, previous_status, new_status, step, actor_type, source, detail)
  VALUES (a.submission_id, a.attempt_id, 'processing', 'processing', p_step, 'integration', 'authorised_integration', p_detail);
END $$;

-- How the attempt ended. 'retry': something passing went wrong before Submit; it is queued again with a growing wait, up to
-- p_max_attempts since it was last queued, then failed.
CREATE OR REPLACE FUNCTION public.finish_adr_submission_attempt(p_attempt_id uuid, p_outcome text, p_error_category text DEFAULT NULL, p_diagnostic text DEFAULT NULL,
  p_reference text DEFAULT NULL, p_evidence text DEFAULT NULL, p_max_attempts integer DEFAULT 3)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  a adr_submission_attempts := public.adr_open_attempt(p_attempt_id);
  v_ref text := nullif(trim(p_reference), '');
  v_evidence text := nullif(trim(p_evidence), '');
  v_tries integer;
  v_to text := p_outcome;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('submitted','failed','retry','requires_attention','unconfirmed') THEN RAISE EXCEPTION 'unknown outcome' USING ERRCODE = '22023'; END IF;
  IF p_outcome = 'submitted' THEN
    IF a.submit_started_at IS NULL OR v_evidence IS NULL THEN
      RAISE EXCEPTION 'submitted needs a recorded Submit and the confirmation that was seen' USING ERRCODE = '22023';
    END IF;
  ELSIF p_error_category IS NULL THEN RAISE EXCEPTION 'say what kind of problem it was' USING ERRCODE = '22023';
  ELSIF p_outcome = 'unconfirmed' AND a.submit_started_at IS NULL THEN RAISE EXCEPTION 'Submit was not pressed: the outcome is known' USING ERRCODE = '22023';
  ELSIF a.submit_started_at IS NOT NULL AND p_outcome <> 'unconfirmed' AND NOT (p_error_category = 'rejected_by_form' AND p_outcome IN ('failed','requires_attention')) THEN
    RAISE EXCEPTION 'Submit was pressed: NAFDAC may have this report, so it can only be unconfirmed' USING ERRCODE = '22023';
  END IF;

  IF p_outcome = 'retry' THEN
    SELECT count(*) INTO v_tries FROM adr_submission_attempts t JOIN adr_regulatory_submissions s USING (submission_id) WHERE t.submission_id = a.submission_id AND t.started_at >= s.queued_at;
    v_to := CASE WHEN v_tries >= greatest(coalesce(p_max_attempts, 3), 1) THEN 'failed' ELSE 'pending' END;
  END IF;
  UPDATE adr_submission_attempts SET completed_at = now(), outcome = CASE WHEN p_outcome = 'retry' AND v_to = 'failed' THEN 'failed' ELSE p_outcome END,
      error_category = CASE WHEN p_outcome <> 'submitted' THEN p_error_category END, diagnostic = p_diagnostic, evidence_reference = v_evidence WHERE attempt_id = a.attempt_id;
  UPDATE adr_regulatory_submissions SET status = v_to,
      transmitted_at = CASE WHEN v_to = 'submitted' THEN a.submit_started_at ELSE transmitted_at END,
      external_reference = coalesce(external_reference, v_ref),
      confirmation_evidence = CASE WHEN v_to = 'submitted' THEN v_evidence ELSE confirmation_evidence END,
      next_attempt_at = CASE WHEN v_to = 'pending' THEN now() + make_interval(mins => (5 * power(3, v_tries - 1))::integer) END,
      last_error = CASE WHEN v_to = 'submitted' THEN NULL ELSE left(concat_ws(': ', p_error_category, p_diagnostic), 400) END, last_updated_by = NULL
   WHERE submission_id = a.submission_id;
  -- The diagnostic stays with the attempt: this event is also read by the reporter and the facility.
  INSERT INTO adr_submission_events (submission_id, attempt_id, previous_status, new_status, actor_type, source, reference)
  VALUES (a.submission_id, a.attempt_id, 'processing', v_to, 'integration', 'authorised_integration', v_ref);
  RETURN jsonb_build_object('submission_id', a.submission_id, 'status', v_to);
END $$;

-- Numbers for health checks and alerts. No case detail.
CREATE OR REPLACE FUNCTION public.get_adr_queue_health()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('enabled', public.adr_pv_flag('nafdac_automated_submission_enabled'),
    'pending', count(*) FILTER (WHERE status = 'pending'), 'processing', count(*) FILTER (WHERE status = 'processing'), 'failed', count(*) FILTER (WHERE status = 'failed'),
    'requires_attention', count(*) FILTER (WHERE status = 'requires_attention'), 'unconfirmed', count(*) FILTER (WHERE status = 'unconfirmed'),
    'oldest_pending_at', min(queued_at) FILTER (WHERE status = 'pending')) FROM adr_regulatory_submissions
$$;

REVOKE ALL ON FUNCTION public.claim_adr_submission(text, integer), public.get_adr_submission_payload(uuid), public.record_adr_submission_step(uuid, text, text),
  public.finish_adr_submission_attempt(uuid, text, text, text, text, text, integer), public.get_adr_queue_health() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_adr_submission(text, integer), public.get_adr_submission_payload(uuid), public.record_adr_submission_step(uuid, text, text),
  public.finish_adr_submission_attempt(uuid, text, text, text, text, text, integer), public.get_adr_queue_health() TO service_role;

-- ── VERIFY ──────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE f text; r text; p text;
BEGIN
  FOREACH f IN ARRAY ARRAY['claim_adr_submission(text,integer)','get_adr_submission_payload(uuid)','record_adr_submission_step(uuid,text,text)',
      'finish_adr_submission_attempt(uuid,text,text,text,text,text,integer)','get_adr_queue_health()','adr_open_attempt(uuid)','adr_may_be_reported(uuid)'] LOOP
    IF has_function_privilege('authenticated', 'public.' || f, 'EXECUTE') OR has_function_privilege('anon', 'public.' || f, 'EXECUTE') THEN
      RAISE EXCEPTION '% is open to signed-in users', f;
    END IF;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['queue_adr_submission(uuid,text)','record_adr_submission_check(uuid,text)','record_adr_submission_result(uuid,text,text,text,timestamptz)','get_adr_submission_history(uuid)'] LOOP
    IF has_function_privilege('anon', 'public.' || f, 'EXECUTE') THEN RAISE EXCEPTION '% is open to anon', f; END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    FOREACH p IN ARRAY ARRAY['INSERT','UPDATE','DELETE','TRUNCATE'] LOOP
      IF has_table_privilege(r, 'public.adr_submission_attempts', p) THEN RAISE EXCEPTION '% has % on adr_submission_attempts', r, p; END IF;
    END LOOP;
  END LOOP;
  IF (SELECT enabled FROM feature_flags WHERE key = 'nafdac_automated_submission_enabled') THEN
    RAISE NOTICE 'nafdac_automated_submission_enabled is ON';
  END IF;
END $$;
