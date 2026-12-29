-- ─────────────────────────────────────────────────────────────────────────────
-- ADR: pharmacovigilance review — possible duplicates, case reviews, coded terms and the facts behind filters and figures. 2026-12-29.
-- Docs: docs/carehub/NAFDAC_UMC_PHARMACOVIGILANCE_INTEGRATION.md
-- Status: APPLIED 2026-12-29 with the owner's approval. Live function bodies md5-match this file; grants and access probed. Tested on PGlite (apps/carefind/src/test/adr/pvReview.db.test.js).
-- Apply after carehub_20270452_adr_follow_up_versions.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHAT
-- 1. adr_duplicate_reviews, find_adr_duplicate_candidates, review_adr_duplicate: reports that may describe the same event,
--    with the reasons, and a reviewer's recorded decision. Nothing is merged, moved or deleted: a confirmed duplicate only
--    names its primary report. The same medicine and reaction alone never makes a candidate: the patient, the onset or the
--    batch has to agree as well.
-- 2. adr_case_reviews, record_adr_case_review: what a reviewer decided about a case and when to look at it again.
-- 3. adr_terminology_releases, adr_terminology_terms, adr_term_codings: a place for a licensed MedDRA or WHODrug release.
--    Both are empty. No term is shipped, and a code is accepted only from the loaded, active release while its flag is on.
--    The reporter's own words stay in the report.
-- 4. adr_report_products: active ingredients, strength, dosage form, country of authorisation. Optional.
-- 5. list_adr_pv_case_facts: one row per case with its routing, regulatory state, versions, reviews and completeness.
--
-- SECURITY
-- * Who reviews: a platform administrator (every case), or a member of a company for the cases routed to it. A company
--   sees and records its own decisions only, and only compares cases that are all routed to it. Reporters, reporting
--   facilities and unrouted companies get nothing.
-- * The new tables have row security on and no policy: they are read and written through these functions only. Decisions
--   and codings cannot be updated or deleted by any role except with the report itself.
-- * list_adr_pv_case_facts gives companies no facility and no reporter.
-- * Terms are searched and coded by platform administrators only, until the licence says who else may use them.
--
-- EXISTING DATA: none is changed.
-- ROLLBACK
--   DROP FUNCTION IF EXISTS public.list_adr_pv_case_facts(uuid), public.record_adr_case_review(uuid, text, text, date, uuid),
--     public.get_adr_case_reviews(uuid, uuid), public.review_adr_duplicate(uuid, uuid, text, text, uuid, uuid),
--     public.find_adr_duplicate_candidates(uuid, uuid), public.adr_duplicate_matches(uuid[], uuid[]), public.adr_review_scope(uuid, uuid),
--     public.adr_norm(text), public.adr_review_roots(uuid), public.get_adr_terminology_status(), public.search_adr_terms(text, text), public.code_adr_term(text, uuid, text, text),
--     public.get_adr_term_codings(uuid);
--   DROP TABLE IF EXISTS public.adr_term_codings, public.adr_terminology_terms, public.adr_terminology_releases,
--     public.adr_case_reviews, public.adr_duplicate_reviews;   -- loses the recorded decisions: export them first
--   DROP FUNCTION IF EXISTS public.adr_append_only(), public.adr_duplicate_reviews_guard();
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF to_regprocedure('public.adr_case_chain(uuid)') IS NULL THEN RAISE EXCEPTION 'Apply carehub_20270452_adr_follow_up_versions first'; END IF;
END $$;

ALTER TABLE public.adr_report_products
  ADD COLUMN IF NOT EXISTS active_ingredients text CHECK (length(active_ingredients) <= 500),
  ADD COLUMN IF NOT EXISTS strength text CHECK (length(strength) <= 120),
  ADD COLUMN IF NOT EXISTS dosage_form text CHECK (length(dosage_form) <= 120),
  ADD COLUMN IF NOT EXISTS country_of_authorisation text CHECK (length(country_of_authorisation) <= 80);

-- ── Shared ──────────────────────────────────────────────────────────────────────────────────────────────────────
-- Refuses changes, except the removal that follows from deleting the report itself (admins, or a draft's owner).
CREATE OR REPLACE FUNCTION public.adr_append_only()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM adr_reports r WHERE r.report_id = OLD.report_id) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'review records are append-only' USING ERRCODE = '42501';
END $$;

CREATE OR REPLACE FUNCTION public.adr_norm(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT nullif(trim(regexp_replace(lower(coalesce(p, '')), '[^a-z0-9]+', ' ', 'g')), '')
$$;

-- For whom the caller reviews a report: null = the platform. Raises when they may not.
CREATE OR REPLACE FUNCTION public.adr_review_scope(p_report_id uuid, p_business_id uuid)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND p_report_id IS NOT NULL THEN
    IF p_business_id IS NULL AND public.is_platform_admin()
       AND EXISTS (SELECT 1 FROM adr_reports r WHERE r.report_id = p_report_id AND r.status <> 'draft') THEN RETURN NULL; END IF;
    IF p_business_id IS NOT NULL AND p_business_id IN (SELECT public.current_business_ids())
       AND EXISTS (SELECT 1 FROM adr_case_chain(p_report_id) c JOIN adr_product_company_routes rt ON rt.report_id = c.report_id
                    WHERE rt.responsible_business_id = p_business_id AND rt.status IN ('verified','routed')) THEN RETURN p_business_id; END IF;
  END IF;
  RAISE EXCEPTION 'Case not found' USING ERRCODE = 'P0002';
END $$;
REVOKE ALL ON FUNCTION public.adr_append_only(), public.adr_norm(text), public.adr_review_scope(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ── 1. Possible duplicates ──────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.adr_duplicate_reviews (
  review_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.adr_reports(report_id) ON DELETE CASCADE,
  other_report_id uuid NOT NULL REFERENCES public.adr_reports(report_id) ON DELETE CASCADE,
  decision text NOT NULL CHECK (decision IN ('confirmed','dismissed','investigate')),
  primary_report_id uuid REFERENCES public.adr_reports(report_id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  score integer,
  reviewer_business_id uuid,  -- null = the platform's review
  reviewed_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (report_id < other_report_id)
);
CREATE INDEX IF NOT EXISTS adr_duplicate_reviews_pair_idx ON public.adr_duplicate_reviews (report_id, other_report_id, created_at DESC);
CREATE INDEX IF NOT EXISTS adr_duplicate_reviews_other_idx ON public.adr_duplicate_reviews (other_report_id);

-- Pairs (one of p_ids, one of p_scope) of first reports that may describe one event. Reasons name what agrees, never the value.
CREATE OR REPLACE FUNCTION public.adr_duplicate_matches(p_ids uuid[], p_scope uuid[])
RETURNS TABLE(report_id uuid, other_report_id uuid, score integer, reasons text[], likely boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH names AS (
    SELECT DISTINCT p.report_id, n.name FROM adr_report_products p
      CROSS JOIN LATERAL (VALUES (adr_norm(p.product_brand_name)), (adr_norm(p.product_generic_name))) n(name)
     WHERE n.name IS NOT NULL AND (p.report_id = ANY (p_ids) OR p.report_id = ANY (p_scope))
  ), pairs AS (
    SELECT DISTINCT a.report_id AS a, b.report_id AS b FROM names a JOIN names b ON b.name = a.name AND b.report_id <> a.report_id
     WHERE a.report_id = ANY (p_ids) AND b.report_id = ANY (p_scope)
  ), s AS (
    SELECT pairs.a, pairs.b,
      EXISTS (SELECT 1 FROM adr_report_reactions x JOIN adr_report_reactions y ON y.report_id = pairs.b
               WHERE x.report_id = pairs.a AND (adr_norm(x.reaction_description) = adr_norm(y.reaction_description)
                  OR string_to_array(adr_norm(x.reaction_description), ' ') <@ string_to_array(adr_norm(y.reaction_description), ' ')
                  OR string_to_array(adr_norm(y.reaction_description), ' ') <@ string_to_array(adr_norm(x.reaction_description), ' '))) AS reaction,
      EXISTS (SELECT 1 FROM adr_report_products x JOIN adr_report_products y ON y.report_id = pairs.b AND adr_norm(y.batch_lot_number) = adr_norm(x.batch_lot_number)
               WHERE x.report_id = pairs.a) AS batch,
      EXISTS (SELECT 1 FROM adr_report_reactions x JOIN adr_report_reactions y ON y.report_id = pairs.b AND y.onset_date = x.onset_date WHERE x.report_id = pairs.a) AS onset_same,
      EXISTS (SELECT 1 FROM adr_report_reactions x JOIN adr_report_reactions y ON y.report_id = pairs.b AND abs(y.onset_date - x.onset_date) <= 3 WHERE x.report_id = pairs.a) AS onset_near,
      coalesce(adr_norm(ra.patient_identifier) = adr_norm(rb.patient_identifier), false) AS patient,
      coalesce(ra.patient_dob = rb.patient_dob, false) AS dob,
      coalesce(ra.patient_age = rb.patient_age AND ra.patient_gender = rb.patient_gender, false) AS age_sex,
      -- Known and different: two people, unless their identifier is the same.
      coalesce(ra.patient_gender <> rb.patient_gender AND ra.patient_gender IN ('male','female') AND rb.patient_gender IN ('male','female'), false)
        OR coalesce(ra.patient_dob <> rb.patient_dob, false) OR coalesce(abs(ra.patient_age - rb.patient_age) > 2, false) AS differs
      FROM pairs JOIN adr_reports ra ON ra.report_id = pairs.a JOIN adr_reports rb ON rb.report_id = pairs.b
  ), scored AS (
    SELECT s.*, 2 + CASE WHEN reaction THEN 2 ELSE 0 END AS base,
      CASE WHEN patient THEN 4 ELSE 0 END + CASE WHEN dob THEN 3 WHEN age_sex THEN 2 ELSE 0 END
      + CASE WHEN onset_same THEN 2 WHEN onset_near THEN 1 ELSE 0 END + CASE WHEN batch THEN 2 ELSE 0 END AS support
      FROM s
  )
  SELECT a, b, base + support,
    array_remove(ARRAY['Same medicine', CASE WHEN reaction THEN 'Same or similar reaction' END, CASE WHEN patient THEN 'Same patient identifier' END,
      CASE WHEN dob THEN 'Same date of birth' WHEN age_sex THEN 'Same age and sex' END,
      CASE WHEN onset_same THEN 'Reaction started on the same day' WHEN onset_near THEN 'Reaction started within three days' END,
      CASE WHEN batch THEN 'Same batch number' END], NULL),
    base + support >= 8
    FROM scored WHERE support >= 3 AND (reaction OR patient) AND (patient OR NOT differs)
$$;
REVOKE ALL ON FUNCTION public.adr_duplicate_matches(uuid[], uuid[]) FROM PUBLIC, anon, authenticated;

-- The first reports a scope may compare.
CREATE OR REPLACE FUNCTION public.adr_review_roots(p_business_id uuid)
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(array_agg(r.report_id), '{}') FROM (
    SELECT r.report_id FROM adr_reports r
     WHERE r.status <> 'draft' AND r.follow_up_of_report_id IS NULL
       AND (p_business_id IS NULL OR EXISTS (SELECT 1 FROM adr_product_company_routes rt
             WHERE rt.report_id = r.report_id AND rt.responsible_business_id = p_business_id AND rt.status IN ('verified','routed')))
     ORDER BY r.created_at DESC LIMIT 2000) r
$$;
REVOKE ALL ON FUNCTION public.adr_review_roots(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.find_adr_duplicate_candidates(p_report_id uuid, p_business_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_scope uuid := public.adr_review_scope(p_report_id, p_business_id);
  v_root uuid := (SELECT c.root_id FROM adr_case_chain(p_report_id) c LIMIT 1);
BEGIN
  RETURN coalesce((
    WITH m AS (SELECT * FROM adr_duplicate_matches(ARRAY[v_root], adr_review_roots(v_scope))),
    d AS (SELECT DISTINCT ON (x.other) x.* FROM (
            SELECT CASE WHEN v.report_id = v_root THEN v.other_report_id ELSE v.report_id END AS other, v.* FROM adr_duplicate_reviews v
             WHERE v_root IN (v.report_id, v.other_report_id) AND v.reviewer_business_id IS NOT DISTINCT FROM v_scope) x
           ORDER BY x.other, x.created_at DESC)
    SELECT jsonb_agg(jsonb_build_object(
             'report_id', r.report_id, 'report_number', r.report_number, 'created_at', r.created_at, 'report_source', r.report_source,
             'products', (SELECT string_agg(p.product_brand_name, ', ') FROM adr_report_products p WHERE p.report_id = r.report_id),
             'reactions', (SELECT string_agg(x.reaction_description, '; ') FROM adr_report_reactions x WHERE x.report_id = r.report_id),
             'score', coalesce(m.score, d.score), 'likely', coalesce(m.likely, false), 'reasons', to_jsonb(coalesce(m.reasons, '{}')),
             'decision', d.decision, 'primary_report_id', d.primary_report_id, 'decision_reason', d.reason, 'decided_at', d.created_at)
           ORDER BY (d.decision IS NULL OR d.decision = 'investigate') DESC, coalesce(m.score, 0) DESC)
      FROM m FULL JOIN d ON d.other = m.other_report_id
      JOIN adr_reports r ON r.report_id = coalesce(m.other_report_id, d.other)), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.find_adr_duplicate_candidates(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_adr_duplicate_candidates(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.review_adr_duplicate(p_report_id uuid, p_other_report_id uuid, p_decision text, p_reason text,
  p_primary_report_id uuid DEFAULT NULL, p_business_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_scope uuid := public.adr_review_scope(p_report_id, p_business_id);
  a uuid := (SELECT c.root_id FROM adr_case_chain(p_report_id) c LIMIT 1);
  b uuid := (SELECT c.root_id FROM adr_case_chain(p_other_report_id) c LIMIT 1);
  v_id uuid;
BEGIN
  PERFORM public.adr_review_scope(p_other_report_id, p_business_id);
  IF a = b THEN RAISE EXCEPTION 'These are versions of the same case' USING ERRCODE = '22023'; END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('confirmed','dismissed','investigate') THEN RAISE EXCEPTION 'Choose a decision' USING ERRCODE = '22023'; END IF;
  IF nullif(trim(p_reason), '') IS NULL OR length(trim(p_reason)) > 1000 THEN RAISE EXCEPTION 'Give a reason of up to 1000 characters' USING ERRCODE = '22023'; END IF;
  IF p_decision = 'confirmed' AND (p_primary_report_id IS NULL OR p_primary_report_id NOT IN (a, b)) THEN
    RAISE EXCEPTION 'Choose which of the two reports is the primary case' USING ERRCODE = '22023';
  END IF;
  INSERT INTO adr_duplicate_reviews (report_id, other_report_id, decision, primary_report_id, reason, score, reviewer_business_id, reviewed_by)
  VALUES (least(a, b), greatest(a, b), p_decision, CASE WHEN p_decision = 'confirmed' THEN p_primary_report_id END, trim(p_reason),
          (SELECT m.score FROM adr_duplicate_matches(ARRAY[a], ARRAY[b]) m), v_scope, auth.uid())
  RETURNING review_id INTO v_id;
  RETURN jsonb_build_object('review_id', v_id, 'decision', p_decision);
END $$;
REVOKE ALL ON FUNCTION public.review_adr_duplicate(uuid, uuid, text, text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_adr_duplicate(uuid, uuid, text, text, uuid, uuid) TO authenticated;

-- ── 2. Case reviews ─────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.adr_case_reviews (
  review_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.adr_reports(report_id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('reviewed','escalated','information_requested','no_further_action')),
  note text NOT NULL CHECK (length(note) BETWEEN 1 AND 2000),
  remind_on date,
  reviewer_business_id uuid,
  reviewed_by uuid NOT NULL,
  reviewer_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS adr_case_reviews_report_idx ON public.adr_case_reviews (report_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.record_adr_case_review(p_report_id uuid, p_action text, p_note text, p_remind_on date DEFAULT NULL, p_business_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_scope uuid := public.adr_review_scope(p_report_id, p_business_id);
  v_root uuid := (SELECT c.root_id FROM adr_case_chain(p_report_id) c LIMIT 1);
  v_id uuid;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('reviewed','escalated','information_requested','no_further_action') THEN
    RAISE EXCEPTION 'Choose what was decided' USING ERRCODE = '22023';
  END IF;
  IF nullif(trim(p_note), '') IS NULL OR length(trim(p_note)) > 2000 THEN RAISE EXCEPTION 'Write a note of up to 2000 characters' USING ERRCODE = '22023'; END IF;
  IF p_remind_on < current_date THEN RAISE EXCEPTION 'The reminder date has passed' USING ERRCODE = '22023'; END IF;
  INSERT INTO adr_case_reviews (report_id, action, note, remind_on, reviewer_business_id, reviewed_by, reviewer_name)
  VALUES (v_root, p_action, trim(p_note), p_remind_on, v_scope, auth.uid(),
          CASE WHEN v_scope IS NULL THEN 'Platform reviewer'
               ELSE coalesce((SELECT s.full_name FROM staff s WHERE s.business_id = v_scope AND s.auth_user_id = auth.uid() LIMIT 1), 'Company reviewer') END)
  RETURNING review_id INTO v_id;
  RETURN jsonb_build_object('review_id', v_id, 'action', p_action);
END $$;
CREATE OR REPLACE FUNCTION public.get_adr_case_reviews(p_report_id uuid, p_business_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_scope uuid := public.adr_review_scope(p_report_id, p_business_id);
BEGIN
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('review_id', v.review_id, 'action', v.action, 'note', v.note, 'remind_on', v.remind_on,
             'reviewer_name', v.reviewer_name, 'created_at', v.created_at) ORDER BY v.created_at DESC)
           FROM adr_case_reviews v WHERE v.report_id = (SELECT c.root_id FROM adr_case_chain(p_report_id) c LIMIT 1)
            AND v.reviewer_business_id IS NOT DISTINCT FROM v_scope), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.record_adr_case_review(uuid, text, text, date, uuid), public.get_adr_case_reviews(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_adr_case_review(uuid, text, text, date, uuid), public.get_adr_case_reviews(uuid, uuid) TO authenticated;

-- ── 3. Licensed terminology ─────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.adr_terminology_releases (
  release_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dictionary text NOT NULL CHECK (dictionary IN ('meddra','whodrug')),
  version text NOT NULL,
  licence_reference text NOT NULL CHECK (length(trim(licence_reference)) > 0), -- the agreement it was loaded under
  is_active boolean NOT NULL DEFAULT false,
  loaded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dictionary, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS adr_terminology_releases_active_key ON public.adr_terminology_releases (dictionary) WHERE is_active;
CREATE TABLE IF NOT EXISTS public.adr_terminology_terms (
  release_id uuid NOT NULL REFERENCES public.adr_terminology_releases(release_id) ON DELETE CASCADE,
  code text NOT NULL,
  term text NOT NULL,
  level text,
  PRIMARY KEY (release_id, code)
);
CREATE INDEX IF NOT EXISTS adr_terminology_terms_term_idx ON public.adr_terminology_terms (release_id, lower(term) text_pattern_ops);
CREATE TABLE IF NOT EXISTS public.adr_term_codings (
  coding_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.adr_reports(report_id) ON DELETE CASCADE,
  target text NOT NULL CHECK (target IN ('reaction','product')),
  row_id uuid NOT NULL,
  dictionary text NOT NULL CHECK (dictionary IN ('meddra','whodrug')),
  dictionary_version text NOT NULL,
  code text NOT NULL,
  term text NOT NULL,
  verbatim text NOT NULL,  -- the reporter's words at the time
  coded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((target = 'reaction') = (dictionary = 'meddra'))
);
CREATE INDEX IF NOT EXISTS adr_term_codings_row_idx ON public.adr_term_codings (report_id, row_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['adr_duplicate_reviews','adr_case_reviews','adr_term_codings'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated, service_role', t);
    EXECUTE format('GRANT SELECT ON public.%I TO service_role', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_adr_append_only ON public.%I', t);
  END LOOP;
  CREATE TRIGGER trg_adr_append_only BEFORE UPDATE OR DELETE ON public.adr_case_reviews FOR EACH ROW EXECUTE FUNCTION public.adr_append_only();
  CREATE TRIGGER trg_adr_append_only BEFORE UPDATE OR DELETE ON public.adr_term_codings FOR EACH ROW EXECUTE FUNCTION public.adr_append_only();
END $$;
-- A duplicate decision names two or three reports: it goes with the first or the second, and forgets a deleted primary.
CREATE OR REPLACE FUNCTION public.adr_duplicate_reviews_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (SELECT count(*) FROM adr_reports r WHERE r.report_id IN (OLD.report_id, OLD.other_report_id)) < 2 THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND NEW.primary_report_id IS NULL AND (to_jsonb(NEW) - 'primary_report_id') = (to_jsonb(OLD) - 'primary_report_id')
     AND NOT EXISTS (SELECT 1 FROM adr_reports r WHERE r.report_id = OLD.primary_report_id) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'review records are append-only' USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION public.adr_duplicate_reviews_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_adr_append_only BEFORE UPDATE OR DELETE ON public.adr_duplicate_reviews FOR EACH ROW EXECUTE FUNCTION public.adr_duplicate_reviews_guard();

ALTER TABLE public.adr_terminology_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.adr_terminology_terms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.adr_terminology_releases, public.adr_terminology_terms FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.adr_terminology_releases, public.adr_terminology_terms TO service_role;

-- { meddra: {enabled, version}, whodrug: {...} }. version is null until a licensed release is loaded and active.
CREATE OR REPLACE FUNCTION public.get_adr_terminology_status()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN public.is_platform_admin() THEN jsonb_object_agg(d.name, jsonb_build_object('enabled', public.adr_pv_flag(d.name || '_terminology_enabled'),
           'version', (SELECT r.version FROM adr_terminology_releases r WHERE r.dictionary = d.name AND r.is_active)))
         ELSE '{}'::jsonb END FROM (VALUES ('meddra'), ('whodrug')) d(name)
$$;
CREATE OR REPLACE FUNCTION public.search_adr_terms(p_dictionary text, p_query text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_q text := lower(trim(coalesce(p_query, '')));
  v_release adr_terminology_releases;
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_release FROM adr_terminology_releases r WHERE r.dictionary = p_dictionary AND r.is_active;
  IF NOT FOUND OR NOT public.adr_pv_flag(p_dictionary || '_terminology_enabled') THEN
    RETURN jsonb_build_object('available', false, 'terms', '[]'::jsonb);
  END IF;
  RETURN jsonb_build_object('available', true, 'version', v_release.version, 'terms', CASE WHEN length(v_q) < 2 THEN '[]'::jsonb ELSE coalesce((
    SELECT jsonb_agg(jsonb_build_object('code', t.code, 'term', t.term, 'level', t.level)) FROM (
      SELECT * FROM adr_terminology_terms t WHERE t.release_id = v_release.release_id AND position(v_q IN lower(t.term)) > 0
       ORDER BY (lower(t.term) = v_q) DESC, length(t.term), t.term LIMIT 20) t), '[]'::jsonb) END);
END $$;
CREATE OR REPLACE FUNCTION public.code_adr_term(p_target text, p_row_id uuid, p_dictionary text, p_code text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_release adr_terminology_releases;
  v_term adr_terminology_terms;
  v_report uuid;
  v_words text;
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;
  IF (p_target, p_dictionary) NOT IN (('reaction', 'meddra'), ('product', 'whodrug')) OR p_target IS NULL OR p_dictionary IS NULL THEN
    RAISE EXCEPTION 'this dictionary does not code this kind of row' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_release FROM adr_terminology_releases r WHERE r.dictionary = p_dictionary AND r.is_active;
  IF NOT FOUND OR NOT public.adr_pv_flag(p_dictionary || '_terminology_enabled') THEN
    RAISE EXCEPTION 'terminology_not_licensed' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO v_term FROM adr_terminology_terms t WHERE t.release_id = v_release.release_id AND t.code = p_code;
  IF NOT FOUND THEN RAISE EXCEPTION 'This code is not in the active release' USING ERRCODE = '22023'; END IF;
  IF p_target = 'reaction' THEN SELECT x.report_id, x.reaction_description INTO v_report, v_words FROM adr_report_reactions x WHERE x.reaction_id = p_row_id;
  ELSE SELECT x.report_id, x.product_brand_name INTO v_report, v_words FROM adr_report_products x WHERE x.product_id = p_row_id; END IF;
  IF v_report IS NULL THEN RAISE EXCEPTION 'Row not found' USING ERRCODE = 'P0002'; END IF;
  INSERT INTO adr_term_codings (report_id, target, row_id, dictionary, dictionary_version, code, term, verbatim, coded_by)
  VALUES (v_report, p_target, p_row_id, p_dictionary, v_release.version, v_term.code, v_term.term, v_words, auth.uid());
  RETURN jsonb_build_object('code', v_term.code, 'term', v_term.term, 'version', v_release.version);
END $$;
CREATE OR REPLACE FUNCTION public.get_adr_term_codings(p_report_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN public.is_platform_admin() THEN coalesce(jsonb_agg(to_jsonb(c) - 'coded_by' ORDER BY c.created_at DESC), '[]'::jsonb) ELSE '[]'::jsonb END
    FROM adr_term_codings c WHERE c.report_id = p_report_id
$$;
REVOKE ALL ON FUNCTION public.get_adr_terminology_status(), public.search_adr_terms(text, text), public.code_adr_term(text, uuid, text, text), public.get_adr_term_codings(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_adr_terminology_status(), public.search_adr_terms(text, text), public.code_adr_term(text, uuid, text, text), public.get_adr_term_codings(uuid) TO authenticated;

-- ── 4. The facts behind the filters and the figures ─────────────────────────────────────────────────────────────
-- One row per case (first report), newest first, up to 2000. p_business_id null = the platform's view.
CREATE OR REPLACE FUNCTION public.list_adr_pv_case_facts(p_business_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_ids uuid[];
BEGIN
  IF auth.uid() IS NULL OR (p_business_id IS NULL AND NOT public.is_platform_admin())
     OR (p_business_id IS NOT NULL AND p_business_id NOT IN (SELECT public.current_business_ids())) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  v_ids := public.adr_review_roots(p_business_id);
  RETURN coalesce((
    WITH dup AS (
      SELECT m.report_id, count(*) AS n FROM adr_duplicate_matches(v_ids, v_ids) m
        LEFT JOIN LATERAL (SELECT v.decision FROM adr_duplicate_reviews v
           WHERE v.report_id = least(m.report_id, m.other_report_id) AND v.other_report_id = greatest(m.report_id, m.other_report_id)
             AND v.reviewer_business_id IS NOT DISTINCT FROM p_business_id ORDER BY v.created_at DESC LIMIT 1) d ON true
       WHERE d.decision IS NULL OR d.decision = 'investigate' GROUP BY m.report_id
    )
    SELECT jsonb_agg(jsonb_build_object(
      'report_id', r.report_id, 'report_number', r.report_number, 'created_at', r.created_at, 'submitted_at', r.gate_validated_at,
      'status', r.status, 'report_source', r.report_source, 'module_type', r.module_type, 'reporter_qualification', r.reporter_qualification,
      'facility', CASE WHEN p_business_id IS NULL THEN coalesce((SELECT b.name FROM businesses b WHERE b.id = r.business_id), r.reporter_facility_name) END,
      'products', coalesce((SELECT jsonb_agg(p.product_brand_name ORDER BY p.created_at) FROM adr_report_products p WHERE p.report_id = latest.report_id), '[]'::jsonb),
      'reactions', coalesce((SELECT jsonb_agg(to_jsonb(x) - ARRAY['report_id','source_row_id','created_at'] ORDER BY x.created_at) FROM adr_report_reactions x WHERE x.report_id = latest.report_id), '[]'::jsonb),
      'missing', (SELECT to_jsonb(g.missing) FROM adr_icsr_missing(latest.report_id) g),
      'follow_ups', (SELECT count(*) FROM adr_reports f WHERE f.follow_up_of_report_id = r.report_id AND f.status <> 'draft'),
      'routes', (SELECT jsonb_build_object('total', count(*), 'routed', count(*) FILTER (WHERE rt.status IN ('verified','routed')),
                   'unmatched', count(*) FILTER (WHERE rt.status = 'pending' AND rt.selection_kind <> 'verified'), 'pending', count(*) FILTER (WHERE rt.status = 'pending'))
                   FROM adr_product_company_routes rt WHERE rt.report_id = r.report_id AND (p_business_id IS NULL OR rt.responsible_business_id = p_business_id)),
      'regulatory', coalesce((SELECT jsonb_agg(jsonb_build_object('destination', s.destination, 'status', s.status, 'version', s.submission_version,
                   'handoff_opened_at', s.handoff_opened_at, 'transmitted_at', s.transmitted_at, 'acknowledged_at', s.acknowledged_at) ORDER BY s.created_at)
                   FROM adr_regulatory_submissions s JOIN adr_reports v ON v.report_id = s.report_id WHERE r.report_id IN (v.report_id, v.follow_up_of_report_id)), '[]'::jsonb),
      'duplicates', coalesce(dup.n, 0),
      'primary_report_id', (SELECT v.primary_report_id FROM adr_duplicate_reviews v WHERE r.report_id IN (v.report_id, v.other_report_id)
                   AND v.reviewer_business_id IS NOT DISTINCT FROM p_business_id AND v.decision = 'confirmed' AND v.primary_report_id <> r.report_id
                   AND NOT EXISTS (SELECT 1 FROM adr_duplicate_reviews w WHERE w.report_id = v.report_id AND w.other_report_id = v.other_report_id
                     AND w.reviewer_business_id IS NOT DISTINCT FROM p_business_id AND w.created_at > v.created_at)
                   ORDER BY v.created_at DESC LIMIT 1),
      'first_review_at', (SELECT min(v.created_at) FROM adr_case_reviews v WHERE v.report_id = r.report_id AND v.reviewer_business_id IS NOT DISTINCT FROM p_business_id),
      'review', (SELECT jsonb_build_object('action', v.action, 'remind_on', v.remind_on, 'created_at', v.created_at) FROM adr_case_reviews v
                   WHERE v.report_id = r.report_id AND v.reviewer_business_id IS NOT DISTINCT FROM p_business_id ORDER BY v.created_at DESC LIMIT 1),
      'questions', coalesce((SELECT jsonb_agg(jsonb_build_object('asked_at', q.created_at, 'open', q.status = 'open',
                   'answered_at', (SELECT min(e.created_at) FROM adr_report_events e WHERE e.report_id = q.report_id AND e.event_type = 'followup_addressed' AND e.metadata ->> 'request_id' = q.request_id::text)))
                   FROM adr_followup_requests q JOIN adr_product_company_routes rt ON rt.route_id = q.route_id
                   WHERE q.report_id = r.report_id AND (p_business_id IS NULL OR rt.responsible_business_id = p_business_id)), '[]'::jsonb),
      'coded', CASE WHEN p_business_id IS NULL THEN (SELECT count(DISTINCT c.row_id) FROM adr_term_codings c WHERE c.report_id = r.report_id AND c.target = 'reaction') END
    ) ORDER BY r.created_at DESC)
      FROM adr_reports r
      LEFT JOIN dup ON dup.report_id = r.report_id
      -- What is known now: the newest submitted version.
      CROSS JOIN LATERAL (SELECT f.report_id FROM adr_reports f WHERE r.report_id IN (f.report_id, f.follow_up_of_report_id) AND f.status <> 'draft'
                           ORDER BY (f.gate_validated_at IS NOT NULL) DESC, f.created_at DESC LIMIT 1) latest
     WHERE r.report_id = ANY (v_ids)), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.list_adr_pv_case_facts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_adr_pv_case_facts(uuid) TO authenticated;

-- ── VERIFY ──────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['adr_duplicate_reviews','adr_case_reviews','adr_term_codings','adr_terminology_releases','adr_terminology_terms'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass)
       OR has_table_privilege('authenticated', 'public.' || t, 'SELECT') OR has_table_privilege('anon', 'public.' || t, 'SELECT') THEN
      RAISE EXCEPTION '% is open to API roles', t;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', 'public.list_adr_pv_case_facts(uuid)', 'EXECUTE') OR has_function_privilege('authenticated', 'public.adr_duplicate_matches(uuid[],uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'review grants are wrong';
  END IF;
END $$;
