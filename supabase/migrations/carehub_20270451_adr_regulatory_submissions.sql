-- ─────────────────────────────────────────────────────────────────────────────
-- ADR: what is known about a report reaching the regulator, kept apart from the report and from company routing. 2026-12-29.
-- Docs: docs/carehub/NAFDAC_UMC_PHARMACOVIGILANCE_INTEGRATION.md
-- Status: APPLIED 2026-12-29 with the owner's approval. Live function bodies md5-match this file; grants and access probed. Tested on PGlite (apps/carefind/src/test/adr/regulatorySubmissions.db.test.js).
-- Apply after carehub_20270449_adr_company_names_and_route_alerts.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM
-- * "Submitted" on a report means submitted to CareFindHub. Nothing recorded whether NAFDAC was told, so nobody could see
--   which cases still have to be reported, and the word could be read as "NAFDAC has it".
--
-- WHAT
-- 1. Seven integration switches in feature_flags. Only the NAFDAC hand-off (a link and a record of it) starts on. The
--    others are off, and switching one on activates nothing by itself.
-- 2. adr_regulatory_submissions: one row per report, destination and submission version. No row means "not started".
--    No patient or reporter detail is copied into it.
-- 3. adr_submission_events: every change of state, append-only.
-- 4. Functions: open_adr_regulatory_handoff, confirm_adr_regulatory_submission (the reporter's own word, unverified),
--    request_adr_regulatory_follow_up (platform reviewer), get_adr_regulatory_status, get_pv_feature_flags, and
--    record_adr_regulatory_acknowledgement, which only the server may call.
--
-- SECURITY
-- * No API role can write either table, the service role included: every change goes through the functions, and a trigger
--   checks the transition and the evidence for every role. submitted, accepted and rejected are reachable only through
--   record_adr_regulatory_acknowledgement (service_role, and only while an authorised integration is switched on).
-- * Status is readable by the reporting side, the public reporter who owns the report, platform reviewers, and a company
--   the case was routed to. That company gets the state and dates, never the references or the reason.
-- * All functions pin search_path; none is executable by PUBLIC or anon.
--
-- EXISTING DATA: no report, route or event is read or changed. Seven rows are added to feature_flags.
--
-- ROLLBACK (export both tables first if any row is submitted, accepted or rejected)
--   DROP FUNCTION IF EXISTS public.get_pv_feature_flags(), public.open_adr_regulatory_handoff(uuid, text),
--     public.confirm_adr_regulatory_submission(uuid, text), public.request_adr_regulatory_follow_up(uuid, text),
--     public.get_adr_regulatory_status(uuid[]),
--     public.record_adr_regulatory_acknowledgement(uuid, text, integer, text, text, text, timestamptz, text, text);
--   DROP TABLE IF EXISTS public.adr_submission_events, public.adr_regulatory_submissions;
--   DROP FUNCTION IF EXISTS public.adr_submission_guard(), public.adr_submission_events_guard(), public.adr_pv_flag(text),
--     public.adr_submission_log(uuid, text, text, text, uuid, text, text, text, text);
--   The flag rows and the wider CHECK may stay: nothing else reads them.
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF to_regclass('public.feature_flags') IS NULL THEN
    RAISE EXCEPTION 'feature_flags is missing: apply apps/carehub/sql/20260908_admin_platform_health.sql first';
  END IF;
  IF to_regprocedure('public.can_access_adr_report(uuid)') IS NULL
     OR to_regprocedure('public.can_access_adr_public_draft(uuid)') IS NULL
     OR to_regprocedure('public.can_access_adr_routed_report(uuid)') IS NULL
     OR to_regprocedure('public.is_platform_admin()') IS NULL THEN
    RAISE EXCEPTION 'Apply the ADR migrations up to carehub_20270449 first';
  END IF;
END $$;

-- ── 1. Switches ─────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.feature_flags DROP CONSTRAINT IF EXISTS feature_flags_key_check;
ALTER TABLE public.feature_flags ADD CONSTRAINT feature_flags_key_check CHECK (key IN (
  'ecommerce_enabled','booking_enabled','visible_on_carefind','maintenance_mode',
  'nafdac_external_handoff_enabled','vigimobile_integration_enabled','vigiflow_integration_enabled',
  'e2b_r3_validated_export_enabled','vigiaccess_api_enabled','meddra_terminology_enabled','whodrug_terminology_enabled'
));
-- `enabled` defaults to true on this table, so each value is written out.
INSERT INTO public.feature_flags (key, enabled) VALUES
  ('nafdac_external_handoff_enabled', true),
  ('vigimobile_integration_enabled', false),
  ('vigiflow_integration_enabled', false),
  ('e2b_r3_validated_export_enabled', false),
  ('vigiaccess_api_enabled', false),
  ('meddra_terminology_enabled', false),
  ('whodrug_terminology_enabled', false)
ON CONFLICT (key) DO NOTHING;

-- An absent flag is off.
CREATE OR REPLACE FUNCTION public.adr_pv_flag(p_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce((SELECT enabled FROM feature_flags WHERE key = p_key), false)
$$;
REVOKE ALL ON FUNCTION public.adr_pv_flag(text) FROM PUBLIC, anon, authenticated;

-- feature_flags is readable by platform admins only. This answers with these seven booleans and nothing else.
CREATE OR REPLACE FUNCTION public.get_pv_feature_flags()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(jsonb_object_agg(key, enabled), '{}'::jsonb) FROM feature_flags
   WHERE key IN ('nafdac_external_handoff_enabled','vigimobile_integration_enabled','vigiflow_integration_enabled',
                 'e2b_r3_validated_export_enabled','vigiaccess_api_enabled','meddra_terminology_enabled','whodrug_terminology_enabled')
$$;
REVOKE ALL ON FUNCTION public.get_pv_feature_flags() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pv_feature_flags() TO authenticated, service_role;

-- ── 2. Submissions ──────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.adr_regulatory_submissions (
  submission_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.adr_reports(report_id) ON DELETE CASCADE, -- a verified record refuses: see the guard
  destination text NOT NULL CHECK (destination IN ('nafdac_public_ereporting','nafdac_med_safety','nafdac_industry_ereporting','other')),
  destination_organisation text NOT NULL DEFAULT 'NAFDAC' CHECK (length(destination_organisation) BETWEEN 1 AND 120),
  destination_country text NOT NULL DEFAULT 'NG' CHECK (destination_country ~ '^[A-Z]{2}$'),
  channel text NOT NULL CHECK (channel IN ('external_portal','mobile_app','authorised_integration')),
  status text NOT NULL CHECK (status IN ('handoff_opened','reporter_confirmed','submitted','accepted','rejected','follow_up_required')),
  submission_version integer NOT NULL DEFAULT 1 CHECK (submission_version >= 1),
  previous_submission_id uuid REFERENCES public.adr_regulatory_submissions(submission_id) ON DELETE SET NULL,
  reporter_reference text CHECK (length(reporter_reference) <= 120),   -- what the reporter typed: never verified
  external_reference text CHECK (length(external_reference) <= 200),   -- what the destination returned
  handoff_opened_at timestamptz,
  reporter_confirmed_at timestamptz,
  transmitted_at timestamptz,
  acknowledged_at timestamptz,
  response_code text CHECK (length(response_code) <= 60),
  response_detail text CHECK (length(response_detail) <= 1000),
  follow_up_reason text CHECK (length(follow_up_reason) <= 500),
  idempotency_key text NOT NULL,
  created_by uuid,
  last_updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT adr_regulatory_submissions_version_key UNIQUE (report_id, destination, submission_version),
  CONSTRAINT adr_regulatory_submissions_idempotency_key UNIQUE (idempotency_key),
  -- A verified state carries its evidence.
  CONSTRAINT adr_regulatory_submissions_evidence_check CHECK (
    (status <> 'submitted' OR (transmitted_at IS NOT NULL AND external_reference IS NOT NULL))
    AND (status <> 'accepted' OR (acknowledged_at IS NOT NULL AND external_reference IS NOT NULL))
    AND (status <> 'rejected' OR (acknowledged_at IS NOT NULL AND coalesce(response_code, response_detail) IS NOT NULL)))
);
CREATE INDEX IF NOT EXISTS adr_regulatory_submissions_status_idx ON public.adr_regulatory_submissions (status);
CREATE INDEX IF NOT EXISTS adr_regulatory_submissions_previous_idx ON public.adr_regulatory_submissions (previous_submission_id) WHERE previous_submission_id IS NOT NULL;
COMMENT ON TABLE public.adr_regulatory_submissions IS
  'What is known about a report reaching a regulator, per destination and version. No row = not started. Independent of adr_reports.status and of company routing. No patient or reporter data.';
COMMENT ON COLUMN public.adr_regulatory_submissions.reporter_reference IS 'Typed by the reporter. Not verified: never show it as the regulator''s acknowledgement.';

CREATE TABLE IF NOT EXISTS public.adr_submission_events (
  event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES public.adr_regulatory_submissions(submission_id) ON DELETE CASCADE,
  previous_status text NOT NULL,
  new_status text NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('facility','reporter','platform','integration')),
  actor_id uuid,
  source text NOT NULL CHECK (source IN ('carefindhub_app','platform_review','authorised_integration')),
  reference text CHECK (length(reference) <= 200),
  detail text CHECK (length(detail) <= 1000),
  external_event_id text CHECK (length(external_event_id) <= 200),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS adr_submission_events_submission_idx ON public.adr_submission_events (submission_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS adr_submission_events_external_key ON public.adr_submission_events (external_event_id) WHERE external_event_id IS NOT NULL;

ALTER TABLE public.adr_regulatory_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.adr_submission_events ENABLE ROW LEVEL SECURITY;
-- No policy on purpose: read through get_adr_regulatory_status, write through the functions below.
REVOKE ALL ON public.adr_regulatory_submissions, public.adr_submission_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.adr_regulatory_submissions, public.adr_submission_events TO service_role;

-- ── 3. Guards, for every role ───────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.adr_submission_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_from text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.transmitted_at IS NOT NULL OR OLD.acknowledged_at IS NOT NULL THEN
      RAISE EXCEPTION 'a verified regulatory record cannot be deleted' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  v_from := CASE WHEN TG_OP = 'INSERT' THEN 'not_started' ELSE OLD.status END;
  IF NEW.status IS DISTINCT FROM v_from AND NOT (
       (v_from = 'not_started'        AND NEW.status IN ('handoff_opened','submitted','rejected'))
    OR (v_from = 'handoff_opened'     AND NEW.status IN ('reporter_confirmed','submitted','rejected','follow_up_required'))
    OR (v_from = 'reporter_confirmed' AND NEW.status IN ('submitted','rejected','follow_up_required'))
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
       OR (OLD.external_reference IS NOT NULL AND NEW.external_reference IS DISTINCT FROM OLD.external_reference)
       OR (OLD.transmitted_at IS NOT NULL AND NEW.transmitted_at IS DISTINCT FROM OLD.transmitted_at)
       OR (OLD.handoff_opened_at IS NOT NULL AND NEW.handoff_opened_at IS DISTINCT FROM OLD.handoff_opened_at)
       OR (OLD.reporter_confirmed_at IS NOT NULL AND NEW.reporter_confirmed_at IS DISTINCT FROM OLD.reporter_confirmed_at) THEN
      RAISE EXCEPTION 'the history of a regulatory submission cannot be changed' USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_adr_submission_guard ON public.adr_regulatory_submissions;
CREATE TRIGGER trg_adr_submission_guard BEFORE INSERT OR UPDATE OR DELETE ON public.adr_regulatory_submissions
  FOR EACH ROW EXECUTE FUNCTION public.adr_submission_guard();

CREATE OR REPLACE FUNCTION public.adr_submission_events_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  -- Only the removal of the (unverified) submission itself takes its events with it.
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM adr_regulatory_submissions s WHERE s.submission_id = OLD.submission_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'regulatory submission events are append-only' USING ERRCODE = '42501';
END $$;
DROP TRIGGER IF EXISTS trg_adr_submission_events_guard ON public.adr_submission_events;
CREATE TRIGGER trg_adr_submission_events_guard BEFORE UPDATE OR DELETE ON public.adr_submission_events
  FOR EACH ROW EXECUTE FUNCTION public.adr_submission_events_guard();
REVOKE ALL ON FUNCTION public.adr_submission_guard(), public.adr_submission_events_guard() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.adr_submission_log(p_submission uuid, p_from text, p_to text, p_actor_type text, p_actor uuid,
  p_source text, p_reference text, p_detail text, p_external_event text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO adr_submission_events (submission_id, previous_status, new_status, actor_type, actor_id, source, reference, detail, external_event_id)
  VALUES (p_submission, p_from, p_to, p_actor_type, p_actor, p_source, p_reference, p_detail, p_external_event)
$$;
REVOKE ALL ON FUNCTION public.adr_submission_log(uuid, text, text, text, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;

-- ── 4. The hand-off ─────────────────────────────────────────────────────────────────────────────────────────────
-- Records that the reporting side was sent to the regulator's channel. Says nothing about what happened there.
CREATE OR REPLACE FUNCTION public.open_adr_regulatory_handoff(p_report_id uuid, p_destination text DEFAULT 'nafdac_public_ereporting')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_owner boolean := public.can_access_adr_public_draft(p_report_id);
  v_report adr_reports;
  v_last adr_regulatory_submissions;
  v_new adr_regulatory_submissions;
  v_version integer;
BEGIN
  IF v_uid IS NULL OR p_report_id IS NULL OR NOT (v_owner OR public.can_access_adr_report(p_report_id)) THEN
    RAISE EXCEPTION 'Report not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_destination IS NULL OR p_destination NOT IN ('nafdac_public_ereporting','nafdac_med_safety','nafdac_industry_ereporting') THEN
    RAISE EXCEPTION 'unknown reporting destination' USING ERRCODE = '22023';
  END IF;
  IF NOT public.adr_pv_flag('nafdac_external_handoff_enabled') THEN
    RAISE EXCEPTION 'nafdac_handoff_disabled' USING ERRCODE = '55000';
  END IF;
  -- The row lock makes two clicks at once one hand-off.
  SELECT * INTO v_report FROM adr_reports WHERE report_id = p_report_id FOR UPDATE;
  IF v_report.status = 'draft' THEN
    RAISE EXCEPTION 'Submit the report in CareFindHub first' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_last FROM adr_regulatory_submissions
   WHERE report_id = p_report_id AND destination = p_destination ORDER BY submission_version DESC LIMIT 1;
  IF FOUND AND v_last.status NOT IN ('rejected','follow_up_required') THEN
    RETURN jsonb_build_object('submission_id', v_last.submission_id, 'status', v_last.status, 'submission_version', v_last.submission_version, 'noop', true);
  END IF;
  v_version := coalesce(v_last.submission_version, 0) + 1;
  IF v_last.submission_id IS NULL AND v_report.follow_up_of_report_id IS NOT NULL THEN
    -- A follow-up of a case that was already reported points at that submission, whose reference stays as it is.
    SELECT s.* INTO v_last FROM adr_regulatory_submissions s JOIN adr_reports r ON r.report_id = s.report_id
     WHERE s.destination = p_destination AND s.report_id <> p_report_id
       AND (r.report_id = v_report.follow_up_of_report_id OR r.follow_up_of_report_id = v_report.follow_up_of_report_id)
     ORDER BY s.created_at DESC LIMIT 1;
  END IF;

  INSERT INTO adr_regulatory_submissions (report_id, destination, channel, status, submission_version, previous_submission_id,
      handoff_opened_at, idempotency_key, created_by, last_updated_by)
  VALUES (p_report_id, p_destination, CASE p_destination WHEN 'nafdac_med_safety' THEN 'mobile_app' ELSE 'external_portal' END,
      'handoff_opened', v_version, v_last.submission_id, now(), p_report_id || ':' || p_destination || ':' || v_version, v_uid, v_uid)
  RETURNING * INTO v_new;
  PERFORM public.adr_submission_log(v_new.submission_id, 'not_started', 'handoff_opened',
    CASE WHEN v_owner THEN 'reporter' WHEN v_report.business_id IN (SELECT public.current_business_ids()) THEN 'facility' ELSE 'platform' END,
    v_uid, 'carefindhub_app', NULL, NULL, NULL);
  RETURN jsonb_build_object('submission_id', v_new.submission_id, 'status', v_new.status, 'submission_version', v_new.submission_version, 'noop', false);
END $$;
REVOKE ALL ON FUNCTION public.open_adr_regulatory_handoff(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_adr_regulatory_handoff(uuid, text) TO authenticated;

-- The reporting side's own word that it finished the regulator's form. Unverified, and it can never be more than that.
CREATE OR REPLACE FUNCTION public.confirm_adr_regulatory_submission(p_submission_id uuid, p_reference text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  s adr_regulatory_submissions;
  v_ref text := nullif(trim(p_reference), '');
BEGIN
  SELECT * INTO s FROM adr_regulatory_submissions WHERE submission_id = p_submission_id FOR UPDATE;
  IF v_uid IS NULL OR s.submission_id IS NULL OR NOT (public.can_access_adr_public_draft(s.report_id) OR public.can_access_adr_report(s.report_id)) THEN
    RAISE EXCEPTION 'Submission not found' USING ERRCODE = 'P0002';
  END IF;
  IF length(v_ref) > 120 THEN RAISE EXCEPTION 'The reference is too long' USING ERRCODE = '22023'; END IF;
  IF s.status = 'reporter_confirmed' THEN
    RETURN jsonb_build_object('submission_id', s.submission_id, 'status', s.status, 'noop', true);
  END IF;
  IF s.status <> 'handoff_opened' THEN
    RAISE EXCEPTION 'regulatory status cannot change from % to reporter_confirmed', s.status USING ERRCODE = '22023';
  END IF;
  UPDATE adr_regulatory_submissions SET status = 'reporter_confirmed', reporter_confirmed_at = now(), reporter_reference = v_ref, last_updated_by = v_uid
   WHERE submission_id = s.submission_id;
  PERFORM public.adr_submission_log(s.submission_id, s.status, 'reporter_confirmed',
    CASE WHEN public.can_access_adr_public_draft(s.report_id) THEN 'reporter'
         WHEN EXISTS (SELECT 1 FROM adr_reports r WHERE r.report_id = s.report_id AND r.business_id IN (SELECT public.current_business_ids())) THEN 'facility' ELSE 'platform' END,
    v_uid, 'carefindhub_app', v_ref, 'Unverified confirmation', NULL);
  RETURN jsonb_build_object('submission_id', s.submission_id, 'status', 'reporter_confirmed', 'noop', false);
END $$;
REVOKE ALL ON FUNCTION public.confirm_adr_regulatory_submission(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_adr_regulatory_submission(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.request_adr_regulatory_follow_up(p_submission_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s adr_regulatory_submissions;
  v_reason text := nullif(trim(p_reason), '');
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;
  IF v_reason IS NULL OR length(v_reason) > 500 THEN RAISE EXCEPTION 'Give a reason of up to 500 characters' USING ERRCODE = '22023'; END IF;
  SELECT * INTO s FROM adr_regulatory_submissions WHERE submission_id = p_submission_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Submission not found' USING ERRCODE = 'P0002'; END IF;
  IF s.status = 'follow_up_required' THEN
    RETURN jsonb_build_object('submission_id', s.submission_id, 'status', s.status, 'noop', true);
  END IF;
  UPDATE adr_regulatory_submissions SET status = 'follow_up_required', follow_up_reason = v_reason, last_updated_by = auth.uid() WHERE submission_id = s.submission_id;
  PERFORM public.adr_submission_log(s.submission_id, s.status, 'follow_up_required', 'platform', auth.uid(), 'platform_review', NULL, v_reason, NULL);
  RETURN jsonb_build_object('submission_id', s.submission_id, 'status', 'follow_up_required', 'noop', false);
END $$;
REVOKE ALL ON FUNCTION public.request_adr_regulatory_follow_up(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_adr_regulatory_follow_up(uuid, text) TO authenticated;

-- ── 5. Evidence from the destination: the server only ───────────────────────────────────────────────────────────
-- No integration calls this today. It exists so that, once one is authorised, a verified state has exactly one way in.
-- p_external_event_id makes a repeated delivery harmless. It never touches the report or its company routes.
CREATE OR REPLACE FUNCTION public.record_adr_regulatory_acknowledgement(
  p_report_id uuid, p_destination text, p_submission_version integer, p_status text, p_external_event_id text,
  p_external_reference text DEFAULT NULL, p_occurred_at timestamptz DEFAULT now(), p_response_code text DEFAULT NULL, p_detail text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s adr_regulatory_submissions;
  e record;
  v_event text := nullif(trim(p_external_event_id), '');
  v_ref text := nullif(trim(p_external_reference), '');
  v_from text;
BEGIN
  IF NOT (public.adr_pv_flag('vigiflow_integration_enabled') OR public.adr_pv_flag('vigimobile_integration_enabled')) THEN
    RAISE EXCEPTION 'regulatory_integration_disabled' USING ERRCODE = '55000';
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('submitted','accepted','rejected') THEN
    RAISE EXCEPTION 'an acknowledgement can only record submitted, accepted or rejected' USING ERRCODE = '22023';
  END IF;
  IF v_event IS NULL THEN RAISE EXCEPTION 'the acknowledgement needs the identifier the destination gave it' USING ERRCODE = '22023'; END IF;
  IF p_occurred_at IS NULL OR p_occurred_at > now() + interval '1 day' THEN RAISE EXCEPTION 'the acknowledgement date is not valid' USING ERRCODE = '22023'; END IF;

  PERFORM 1 FROM adr_reports WHERE report_id = p_report_id AND status <> 'draft' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Report not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO s FROM adr_regulatory_submissions
   WHERE report_id = p_report_id AND destination = p_destination AND submission_version = p_submission_version FOR UPDATE;

  SELECT ev.submission_id, ev.new_status INTO e FROM adr_submission_events ev WHERE ev.external_event_id = v_event;
  IF FOUND THEN
    IF e.submission_id IS DISTINCT FROM s.submission_id OR e.new_status <> p_status THEN
      RAISE EXCEPTION 'this acknowledgement was already recorded for another submission or outcome' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_build_object('submission_id', s.submission_id, 'status', s.status, 'duplicate', true);
  END IF;

  IF s.submission_id IS NULL THEN
    IF p_submission_version IS DISTINCT FROM 1 OR EXISTS (SELECT 1 FROM adr_regulatory_submissions x WHERE x.report_id = p_report_id AND x.destination = p_destination) THEN
      RAISE EXCEPTION 'no such submission version' USING ERRCODE = '22023';
    END IF;
    v_from := 'not_started';
    INSERT INTO adr_regulatory_submissions (report_id, destination, channel, status, submission_version, external_reference,
        transmitted_at, acknowledged_at, response_code, response_detail, idempotency_key)
    VALUES (p_report_id, p_destination, 'authorised_integration', p_status, 1, v_ref,
        CASE WHEN p_status = 'submitted' THEN p_occurred_at END, CASE WHEN p_status <> 'submitted' THEN p_occurred_at END,
        p_response_code, p_detail, p_report_id || ':' || p_destination || ':1')
    RETURNING * INTO s;
  ELSE
    IF s.external_reference IS NOT NULL AND v_ref IS NOT NULL AND v_ref <> s.external_reference THEN
      RAISE EXCEPTION 'the acknowledgement names a different external reference' USING ERRCODE = '22023';
    END IF;
    IF s.status = p_status THEN RAISE EXCEPTION 'regulatory status is already %', p_status USING ERRCODE = '22023'; END IF;
    v_from := s.status;
    UPDATE adr_regulatory_submissions SET status = p_status, channel = 'authorised_integration',
        external_reference = coalesce(external_reference, v_ref),
        transmitted_at = CASE WHEN p_status = 'submitted' THEN coalesce(transmitted_at, p_occurred_at) ELSE transmitted_at END,
        acknowledged_at = CASE WHEN p_status <> 'submitted' THEN p_occurred_at ELSE acknowledged_at END,
        response_code = p_response_code, response_detail = p_detail, last_updated_by = NULL
     WHERE submission_id = s.submission_id;
  END IF;
  PERFORM public.adr_submission_log(s.submission_id, v_from, p_status, 'integration', NULL, 'authorised_integration', v_ref,
    nullif(concat_ws(': ', p_response_code, p_detail), ''), v_event);
  RETURN jsonb_build_object('submission_id', s.submission_id, 'status', p_status, 'duplicate', false);
END $$;
REVOKE ALL ON FUNCTION public.record_adr_regulatory_acknowledgement(uuid, text, integer, text, text, text, timestamptz, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_adr_regulatory_acknowledgement(uuid, text, integer, text, text, text, timestamptz, text, text) TO service_role;

-- ── 6. Reading it ───────────────────────────────────────────────────────────────────────────────────────────────
-- Reports the caller may not see are left out. A routed company gets the state and its dates only.
CREATE OR REPLACE FUNCTION public.get_adr_regulatory_status(p_report_ids uuid[])
RETURNS TABLE(submission_id uuid, report_id uuid, destination text, channel text, status text, submission_version integer,
  handoff_opened_at timestamptz, reporter_confirmed_at timestamptz, transmitted_at timestamptz, acknowledged_at timestamptz, updated_at timestamptz,
  reporter_reference text, external_reference text, response_code text, response_detail text, follow_up_reason text, events jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'sign_in_required' USING ERRCODE = '42501'; END IF;
  IF cardinality(p_report_ids) > 500 THEN RAISE EXCEPTION 'Ask for at most 500 reports at a time' USING ERRCODE = '22023'; END IF;
  RETURN QUERY
    WITH seen AS (
      SELECT i.id, (public.can_access_adr_report(i.id) OR public.can_access_adr_public_draft(i.id)) AS own
        FROM (SELECT DISTINCT unnest(p_report_ids) AS id) i
    )
    SELECT s.submission_id, s.report_id, s.destination, s.channel, s.status, s.submission_version,
           s.handoff_opened_at, s.reporter_confirmed_at, s.transmitted_at, s.acknowledged_at, s.updated_at,
           CASE WHEN v.own THEN s.reporter_reference END, CASE WHEN v.own THEN s.external_reference END,
           CASE WHEN v.own THEN s.response_code END, CASE WHEN v.own THEN s.response_detail END, CASE WHEN v.own THEN s.follow_up_reason END,
           CASE WHEN v.own THEN (SELECT jsonb_agg(jsonb_build_object('previous_status', e.previous_status, 'new_status', e.new_status, 'actor_type', e.actor_type,
                                   'source', e.source, 'reference', e.reference, 'detail', e.detail, 'created_at', e.created_at) ORDER BY e.created_at, e.event_id)
                                   FROM adr_submission_events e WHERE e.submission_id = s.submission_id) END
      FROM seen v JOIN adr_regulatory_submissions s ON s.report_id = v.id
     WHERE v.own OR public.can_access_adr_routed_report(v.id)
     ORDER BY s.report_id, s.destination, s.submission_version;
END $$;
REVOKE ALL ON FUNCTION public.get_adr_regulatory_status(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_adr_regulatory_status(uuid[]) TO authenticated;

-- ── VERIFY ──────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE r text; t text; p text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    FOREACH t IN ARRAY ARRAY['adr_regulatory_submissions','adr_submission_events'] LOOP
      FOREACH p IN ARRAY ARRAY['INSERT','UPDATE','DELETE','TRUNCATE'] LOOP
        IF has_table_privilege(r, 'public.' || t, p) THEN RAISE EXCEPTION '% still has % on %', r, p, t; END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  IF has_function_privilege('authenticated', 'public.record_adr_regulatory_acknowledgement(uuid,text,integer,text,text,text,timestamptz,text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_adr_regulatory_status(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'regulatory submission grants are wrong';
  END IF;
END $$;
