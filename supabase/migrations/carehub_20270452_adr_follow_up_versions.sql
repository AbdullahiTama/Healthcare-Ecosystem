-- ─────────────────────────────────────────────────────────────────────────────
-- ADR: follow-up versions that keep the original, and submitted reports that cannot be edited. 2026-12-29.
-- Docs: docs/carehub/NAFDAC_UMC_PHARMACOVIGILANCE_INTEGRATION.md ("Follow-up versions")
-- Status: APPLIED 2026-12-29 with the owner's approval. Live function bodies md5-match this file; grants and access probed. Tested on PGlite (apps/carefind/src/test/adr/followUpVersions.db.test.js).
-- Apply after carehub_20270451_adr_regulatory_submissions.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM
-- * A submitted report could still be changed: the screens hid the fields, but the API accepted an update to the report or
--   to its products and reactions, and "Archive" opened the fields again. A regulator's copy and ours could differ with no trace.
-- * A follow-up started as an empty report with a new, unrelated number, so its reader could not tell what had changed.
-- * Routed companies were told of a follow-up but could not read it.
--
-- WHAT
-- 1. adr_guard_report_content and adr_guard_child_content: once a report is submitted, API roles may change only its
--    status, and never back to draft. Submitting still runs the same gate, now also when the RPC is not used.
-- 2. start_adr_follow_up(report, kind, reason): a draft copy of the latest submitted version, linked to the first report,
--    numbered after it (ADR-2026-000123-F1). The original is not touched. An open follow-up draft is returned, not doubled.
-- 3. get_adr_case_history(report): every version the caller may see, for comparison. A company sees the submitted versions
--    of a case routed to it, with the reporter's identity left out, as in adr_pv_case_view.
-- 4. A submitted follow-up alerts the companies the case was routed to (reference only), and the reporter's receipt e-mail
--    is sent for the first report only.
--
-- SECURITY
-- * Follow-ups can be started by those who may open the report as its reporting side, its public reporter, or a platform
--   reviewer. Reports of the version chain are linked by the function only: an API role cannot set or change the link.
-- * Evidence photos are not copied: they stay with the version they were added to.
--
-- EXISTING DATA: none is changed. Follow-ups made before this keep their own number and read as part of the case.
--   A report archived after submission (gate_validated_at set) is locked again; an archived draft stays editable.
--
-- ROLLBACK
--   DROP TRIGGER IF EXISTS trg_adr_guard_report_content ON public.adr_reports;
--   DROP TRIGGER IF EXISTS trg_adr_follow_up_submitted ON public.adr_reports;
--   DROP TRIGGER IF EXISTS trg_adr_guard_child_content ON public.adr_report_products;        -- and the other three child tables
--   DROP FUNCTION IF EXISTS public.start_adr_follow_up(uuid, text, text), public.get_adr_case_history(uuid),
--     public.adr_case_chain(uuid), public.adr_guard_report_content(), public.adr_guard_child_content(), public.adr_follow_up_submitted();
--   Re-create trg_adr_reporter_receipt as in carehub_20261205. The added columns are nullable and may stay.
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF to_regclass('public.adr_regulatory_submissions') IS NULL THEN RAISE EXCEPTION 'Apply carehub_20270451_adr_regulatory_submissions first'; END IF;
  IF to_regprocedure('public.adr_tracker_recipients(uuid)') IS NULL OR to_regprocedure('public.adr_icsr_missing(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Apply the ADR migrations up to carehub_20270449 first';
  END IF;
END $$;

-- ── 1. Columns ──────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.adr_reports
  ADD COLUMN IF NOT EXISTS follow_up_kind text CHECK (follow_up_kind IN ('additional_information','corrected_information','final_outcome','administrative_correction')),
  ADD COLUMN IF NOT EXISTS follow_up_reason text CHECK (length(follow_up_reason) <= 1000),
  ADD COLUMN IF NOT EXISTS follow_up_created_by uuid;
-- The row of the version before that this row was copied from, so a comparison can say "changed" instead of "removed, added".
ALTER TABLE public.adr_report_products ADD COLUMN IF NOT EXISTS source_row_id uuid;
ALTER TABLE public.adr_report_concomitant_meds ADD COLUMN IF NOT EXISTS source_row_id uuid;
ALTER TABLE public.adr_report_reactions ADD COLUMN IF NOT EXISTS source_row_id uuid;

-- ── 2. A submitted report is fixed ──────────────────────────────────────────────────────────────────────────────
-- SECURITY INVOKER, so current_user is the role that writes: definer functions (which make their own checks) pass.
CREATE OR REPLACE FUNCTION public.adr_guard_report_content()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_free constant text[] := ARRAY['status','updated_at','submission_deadline','gate_validated_at','deadline_rule_version'];
  v_missing text[];
BEGIN
  IF current_user NOT IN ('authenticated','anon') THEN RETURN NEW; END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'draft' OR NEW.gate_validated_at IS NOT NULL THEN
      RAISE EXCEPTION 'a report starts as a draft' USING ERRCODE = '42501';
    END IF;
    IF NEW.follow_up_of_report_id IS NOT NULL OR NEW.follow_up_kind IS NOT NULL OR NEW.follow_up_created_by IS NOT NULL THEN
      RAISE EXCEPTION 'start a follow-up from the report it belongs to' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW.report_id, NEW.report_number, NEW.created_at) IS DISTINCT FROM (OLD.report_id, OLD.report_number, OLD.created_at)
     OR (NEW.follow_up_of_report_id, NEW.follow_up_version_number, NEW.follow_up_kind, NEW.follow_up_reason, NEW.follow_up_created_by)
        IS DISTINCT FROM (OLD.follow_up_of_report_id, OLD.follow_up_version_number, OLD.follow_up_kind, OLD.follow_up_reason, OLD.follow_up_created_by) THEN
    RAISE EXCEPTION 'the identity and version of a report cannot be changed' USING ERRCODE = '42501';
  END IF;

  IF OLD.status IN ('submitted','exported') OR OLD.gate_validated_at IS NOT NULL THEN
    IF NEW.status = 'draft' OR NEW.gate_validated_at IS DISTINCT FROM OLD.gate_validated_at
       OR NEW.submission_deadline IS DISTINCT FROM OLD.submission_deadline
       OR (to_jsonb(NEW) - v_free) IS DISTINCT FROM (to_jsonb(OLD) - v_free) THEN
      RAISE EXCEPTION 'a submitted report cannot be changed; add follow-up information instead' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- Leaving draft: the same gate as submit_adr_report, whichever way it is asked for, and not together with an edit.
  IF NEW.status IN ('submitted','exported') THEN
    IF (to_jsonb(NEW) - v_free) IS DISTINCT FROM (to_jsonb(OLD) - v_free) THEN
      RAISE EXCEPTION 'save the report before submitting it' USING ERRCODE = '42501';
    END IF;
    SELECT g.missing INTO v_missing FROM public.adr_icsr_missing(OLD.report_id) g;
    IF cardinality(v_missing) > 0 THEN
      RAISE EXCEPTION 'the report is not complete: %', array_to_string(v_missing, ', ') USING ERRCODE = '22023';
    END IF;
  ELSIF NEW.gate_validated_at IS NOT NULL THEN
    RAISE EXCEPTION 'validation is recorded when the report is submitted' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
-- Named to run before trg_adr_lock_report_source and trg_adr_stamp_deadline_rule.
DROP TRIGGER IF EXISTS trg_adr_guard_report_content ON public.adr_reports;
CREATE TRIGGER trg_adr_guard_report_content BEFORE INSERT OR UPDATE ON public.adr_reports
  FOR EACH ROW EXECUTE FUNCTION public.adr_guard_report_content();

CREATE OR REPLACE FUNCTION public.adr_guard_child_content()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user NOT IN ('authenticated','anon') THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.report_id IS DISTINCT FROM OLD.report_id THEN
    RAISE EXCEPTION 'a row cannot move to another report' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM adr_reports r WHERE r.report_id = NEW.report_id AND (r.status IN ('submitted','exported') OR r.gate_validated_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'a submitted report cannot be changed; add follow-up information instead' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['adr_report_products','adr_report_concomitant_meds','adr_report_reactions','adr_report_evidence_photos'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_adr_guard_child_content ON public.%I', t);
    EXECUTE format('CREATE TRIGGER trg_adr_guard_child_content BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.adr_guard_child_content()', t);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.adr_guard_report_content(), public.adr_guard_child_content() FROM PUBLIC, anon, authenticated;

-- ── 3. The versions of one case ─────────────────────────────────────────────────────────────────────────────────
-- The first report and every follow-up of it, however they were chained before this migration.
CREATE OR REPLACE FUNCTION public.adr_case_chain(p_report_id uuid)
RETURNS TABLE(report_id uuid, root_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH RECURSIVE up AS (
    SELECT r.report_id, r.follow_up_of_report_id, 0 AS n FROM adr_reports r WHERE r.report_id = p_report_id
    UNION ALL
    SELECT r.report_id, r.follow_up_of_report_id, up.n + 1 FROM up JOIN adr_reports r ON r.report_id = up.follow_up_of_report_id WHERE up.n < 50
  ), root AS (SELECT up.report_id FROM up ORDER BY n DESC LIMIT 1),
  down AS (
    SELECT root.report_id FROM root
    UNION
    SELECT r.report_id FROM down JOIN adr_reports r ON r.follow_up_of_report_id = down.report_id
  )
  SELECT down.report_id, (SELECT root.report_id FROM root) FROM down
$$;
REVOKE ALL ON FUNCTION public.adr_case_chain(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.start_adr_follow_up(p_report_id uuid, p_kind text, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := nullif(trim(p_reason), '');
  v_root adr_reports;
  v_src adr_reports;
  v_open adr_reports;
  v_n integer;
  v_new uuid := gen_random_uuid();
  v_actor record;
BEGIN
  IF v_uid IS NULL OR p_report_id IS NULL OR NOT (public.can_access_adr_report(p_report_id) OR public.can_access_adr_public_draft(p_report_id)) THEN
    RAISE EXCEPTION 'Report not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('additional_information','corrected_information','final_outcome','administrative_correction') THEN
    RAISE EXCEPTION 'Choose what kind of follow-up this is' USING ERRCODE = '22023';
  END IF;
  IF p_kind IN ('corrected_information','administrative_correction') AND v_reason IS NULL THEN
    RAISE EXCEPTION 'Say why the report is being corrected' USING ERRCODE = '22023';
  END IF;
  IF length(v_reason) > 1000 THEN RAISE EXCEPTION 'The reason is too long' USING ERRCODE = '22023'; END IF;

  -- The lock on the first report makes two people starting at once share one draft.
  SELECT r.* INTO v_root FROM adr_reports r WHERE r.report_id = (SELECT c.root_id FROM adr_case_chain(p_report_id) c LIMIT 1) FOR UPDATE;
  IF v_root.status = 'draft' THEN
    RAISE EXCEPTION 'Submit the report before adding a follow-up' USING ERRCODE = '22023';
  END IF;
  SELECT r.* INTO v_open FROM adr_reports r JOIN adr_case_chain(p_report_id) c USING (report_id) WHERE r.status = 'draft' ORDER BY r.created_at DESC LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('report_id', v_open.report_id, 'report_number', v_open.report_number, 'version', v_open.follow_up_version_number, 'noop', true);
  END IF;
  SELECT r.* INTO v_src FROM adr_reports r JOIN adr_case_chain(p_report_id) c USING (report_id)
   WHERE r.gate_validated_at IS NOT NULL OR r.report_id = v_root.report_id ORDER BY r.created_at DESC LIMIT 1;
  SELECT greatest(coalesce(max(r.follow_up_version_number), 0), count(*) - 1) + 1 INTO v_n FROM adr_reports r JOIN adr_case_chain(p_report_id) c USING (report_id);

  INSERT INTO adr_reports
    SELECT x.* FROM jsonb_populate_record(NULL::adr_reports, to_jsonb(v_src) || jsonb_build_object(
      'report_id', v_new, 'report_number', coalesce(v_root.report_number, v_root.report_id::text) || '-F' || v_n,
      'status', 'draft', 'created_at', now(), 'updated_at', now(),
      'gate_validated_at', NULL, 'submission_deadline', NULL, 'deadline_rule_version', NULL,
      'follow_up_of_report_id', v_root.report_id, 'follow_up_version_number', v_n,
      'follow_up_kind', p_kind, 'follow_up_reason', v_reason, 'follow_up_created_by', v_uid)) x;
  -- One microsecond apart, so the rows keep their order.
  INSERT INTO adr_report_products
    SELECT x.* FROM (SELECT p.*, row_number() OVER (ORDER BY p.created_at, p.product_id) AS n FROM adr_report_products p WHERE p.report_id = v_src.report_id) s,
      LATERAL jsonb_populate_record(NULL::adr_report_products, to_jsonb(s) || jsonb_build_object('product_id', gen_random_uuid(), 'report_id', v_new, 'source_row_id', s.product_id, 'created_at', now() + s.n * interval '1 microsecond')) x;
  INSERT INTO adr_report_concomitant_meds
    SELECT x.* FROM (SELECT p.*, row_number() OVER (ORDER BY p.created_at, p.med_id) AS n FROM adr_report_concomitant_meds p WHERE p.report_id = v_src.report_id) s,
      LATERAL jsonb_populate_record(NULL::adr_report_concomitant_meds, to_jsonb(s) || jsonb_build_object('med_id', gen_random_uuid(), 'report_id', v_new, 'source_row_id', s.med_id, 'created_at', now() + s.n * interval '1 microsecond')) x;
  INSERT INTO adr_report_reactions
    SELECT x.* FROM (SELECT p.*, row_number() OVER (ORDER BY p.created_at, p.reaction_id) AS n FROM adr_report_reactions p WHERE p.report_id = v_src.report_id) s,
      LATERAL jsonb_populate_record(NULL::adr_report_reactions, to_jsonb(s) || jsonb_build_object('reaction_id', gen_random_uuid(), 'report_id', v_new, 'source_row_id', s.reaction_id, 'created_at', now() + s.n * interval '1 microsecond')) x;

  SELECT * INTO v_actor FROM adr_event_actor(v_root.report_id);
  INSERT INTO adr_report_events (report_id, event_type, actor_type, actor_name, metadata)
  SELECT i, 'history_linked', coalesce(v_actor.actor_type, 'system'), coalesce(v_actor.actor_name, 'System'),
         jsonb_build_object('action', 'follow_up_started', 'follow_up_report_id', v_new, 'version', v_n, 'kind', p_kind, 'copied_from', v_src.report_id)
    FROM unnest(ARRAY[v_root.report_id, v_new]) i;
  RETURN jsonb_build_object('report_id', v_new, 'report_number', coalesce(v_root.report_number, v_root.report_id::text) || '-F' || v_n, 'version', v_n, 'noop', false);
END $$;
REVOKE ALL ON FUNCTION public.start_adr_follow_up(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_adr_follow_up(uuid, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_adr_case_history(p_report_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_company boolean;
  v_out jsonb;
BEGIN
  v_company := EXISTS (SELECT 1 FROM adr_case_chain(p_report_id) c WHERE public.can_access_adr_routed_report(c.report_id));
  SELECT jsonb_agg(jsonb_build_object(
           'report_id', r.report_id, 'report_number', r.report_number, 'is_original', r.report_id = c.root_id,
           'version', r.follow_up_version_number, 'kind', r.follow_up_kind, 'reason', CASE WHEN a.own THEN r.follow_up_reason END,
           'status', r.status, 'created_at', r.created_at, 'submitted_at', r.gate_validated_at,
           'recorded_by', CASE WHEN a.own THEN (SELECT e.actor_name FROM adr_report_events e WHERE e.report_id = r.report_id AND e.event_type = 'created' ORDER BY e.created_at LIMIT 1) END,
           'report', to_jsonb(r) - ARRAY['created_by_user_id','reporter_auth_user_id','follow_up_created_by','business_id','origin_channel_detail']
                     - CASE WHEN a.own THEN ARRAY[]::text[] ELSE ARRAY['reporter_name','reporter_facility_name','reporter_phone','reporter_email','reporter_license_number','follow_up_reason'] END,
           'products', coalesce((SELECT jsonb_agg(to_jsonb(p) - 'report_id' ORDER BY p.created_at, p.product_id) FROM adr_report_products p WHERE p.report_id = r.report_id), '[]'::jsonb),
           'meds', coalesce((SELECT jsonb_agg(to_jsonb(p) - 'report_id' ORDER BY p.created_at, p.med_id) FROM adr_report_concomitant_meds p WHERE p.report_id = r.report_id), '[]'::jsonb),
           'reactions', coalesce((SELECT jsonb_agg(to_jsonb(p) - 'report_id' ORDER BY p.created_at, p.reaction_id) FROM adr_report_reactions p WHERE p.report_id = r.report_id), '[]'::jsonb)
         ) ORDER BY (r.report_id = c.root_id) DESC, r.created_at)
    INTO v_out
    FROM adr_case_chain(p_report_id) c
    JOIN adr_reports r ON r.report_id = c.report_id
    CROSS JOIN LATERAL (SELECT public.can_access_adr_report(r.report_id) OR public.can_access_adr_public_draft(r.report_id) AS own) a
   WHERE a.own OR (v_company AND r.gate_validated_at IS NOT NULL);
  IF v_out IS NULL THEN RAISE EXCEPTION 'Report not found' USING ERRCODE = 'P0002'; END IF;
  RETURN v_out;
END $$;
REVOKE ALL ON FUNCTION public.get_adr_case_history(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_adr_case_history(uuid) TO authenticated;

-- ── 4. A submitted follow-up reaches those who have the case ────────────────────────────────────────────────────
-- Same kind and link as notify_adr_party's 'followup_version_created', which the CareHub form also sends; that function
-- skips what was sent within the hour, so nobody is told twice. Reference only: no patient, reporter or product detail.
CREATE OR REPLACE FUNCTION public.adr_follow_up_submitted()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_root uuid;
  v_num text;
BEGIN
  BEGIN
    SELECT c.root_id INTO v_root FROM adr_case_chain(NEW.report_id) c LIMIT 1;
    SELECT coalesce(report_number, report_id::text) INTO v_num FROM adr_reports WHERE report_id = v_root;
    INSERT INTO staff_notifications (business_id, staff_id, is_owner, kind, title, body, link)
    SELECT t.business_id, rec.staff_id, rec.is_owner, 'adr_followup_version_created', 'Follow-up received for a safety case',
           format('Case %s has a new follow-up version. Open the PV Tracker to compare it.', v_num), '/dashboard/reports/pv-tracker/' || v_root
      FROM (SELECT DISTINCT rt.responsible_business_id AS business_id FROM adr_product_company_routes rt
             WHERE rt.report_id = v_root AND rt.status IN ('verified','routed') AND rt.responsible_business_id IS NOT NULL) t
      CROSS JOIN LATERAL adr_tracker_recipients(t.business_id) rec;
  EXCEPTION WHEN OTHERS THEN
    -- An alert that fails never undoes a submission.
    INSERT INTO adr_notification_log (report_id, kind, status, error) VALUES (NEW.report_id, 'adr_followup_version_created', 'failed', left(SQLERRM, 500));
  END;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.adr_follow_up_submitted() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_adr_follow_up_submitted ON public.adr_reports;
CREATE TRIGGER trg_adr_follow_up_submitted AFTER UPDATE OF status ON public.adr_reports
  FOR EACH ROW WHEN (OLD.status = 'draft' AND NEW.status = 'submitted' AND NEW.follow_up_of_report_id IS NOT NULL)
  EXECUTE FUNCTION public.adr_follow_up_submitted();

-- The receipt gives the number to track the case with: that is the first report's.
DO $$
BEGIN
  IF to_regprocedure('public.adr_enqueue_reporter_receipt()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_adr_reporter_receipt ON public.adr_reports;
    CREATE TRIGGER trg_adr_reporter_receipt AFTER UPDATE OF status ON public.adr_reports
      FOR EACH ROW WHEN (NEW.follow_up_of_report_id IS NULL) EXECUTE FUNCTION public.adr_enqueue_reporter_receipt();
  END IF;
END $$;

-- ── VERIFY ──────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.start_adr_follow_up(uuid,text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_adr_case_history(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.adr_case_chain(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'follow-up grants are wrong';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('trg_adr_guard_report_content','trg_adr_guard_child_content') AND NOT tgisinternal) <> 5 THEN
    RAISE EXCEPTION 'a content guard is missing';
  END IF;
END $$;
