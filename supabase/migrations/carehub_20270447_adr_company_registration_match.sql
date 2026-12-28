-- ─────────────────────────────────────────────────────────────────────────────
-- ADR: when a company registers, find the reports waiting for it. 2026-12-28.
-- Docs: docs/architecture/ADR-Facility-Company-Routing.md ("When the company registers later").
-- Status: APPLIED 2026-12-28 with the owner's approval (version 20261228140005). Live bodies md5-match this file; grants and
-- trigger verified. Short names ("JJ") are completed by carehub_20270448. Tested on PGlite
-- (apps/carefind/src/test/adr/companyRegistrationMatch.db.test.js).
-- Apply after carehub_20270422_adr_route_delivery.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM
-- A company typed by hand keeps the report pending in the reviewer queue, and a reviewer can route it to a registered
-- company (review_adr_product_route). But:
-- * nothing told reviewers when that company registered, so the report waited until somebody happened to look;
-- * the queue suggested a registered company only when its name contained the typed text whole, so
--   "Emzor Pharmaceutical Industries Ltd" never suggested "Emzor Pharma".
--
-- WHAT
-- 1. adr_company_name_key / adr_company_name_matches: compare names without punctuation, legal endings (Ltd, Plc,
--    Nigeria) and trade words (Pharma, Laboratories), against the name and approved aliases. The earlier rule
--    (name contains the typed text) still counts, so no suggestion is lost.
-- 2. list_adr_route_review_queue: suggestions use that comparison, closest first. Nothing else in the function
--    changes (base: carehub_20270130, live md5 of prosrc 4af252a1ed588a833c773be09b16b8e4 on 2026-12-28).
-- 3. trg_adr_company_registered: when a business becomes an active Manufacturer / Importer or Wholesale business
--    (approved, reactivated, or its type corrected), platform reviewers are alerted if submitted reports are waiting
--    that name it or that selected it earlier. One alert per reviewer, linking to the oldest of those reports.
--
-- SECURITY
-- * Nothing here routes a report or gives a company access. A name is not proof of identity: a person confirms every
--   match through review_adr_product_route, which records who, when and why.
-- * "Verified company account" means what it means elsewhere in ADR routing: a business approved by a platform admin
--   (status active, owner e-mail confirmed) of an eligible type (is_eligible_product_company).
-- * The alert goes to platform admins only and carries the company's name and a count: no patient or reporter data.
-- * An alerting failure never blocks the approval of a business.
-- * The three new functions are executable by no API role. Queue grants are unchanged.
-- * Reports are never written: the original details, the typed name and the submission date stay as submitted.
--
-- ROLLBACK
--   DROP TRIGGER IF EXISTS trg_adr_company_registered ON public.businesses;
--   DROP FUNCTION IF EXISTS public.adr_notify_company_registered();
--   Re-run list_adr_route_review_queue from carehub_20270130, then:
--   DROP FUNCTION IF EXISTS public.adr_company_name_matches(uuid, text), public.adr_company_name_key(text);
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF to_regprocedure('public.list_adr_route_review_queue(text)') IS NULL
     OR to_regprocedure('public.is_eligible_product_company(uuid)') IS NULL
     OR to_regclass('public.adr_route_candidate_contacts') IS NULL THEN
    RAISE EXCEPTION 'Apply carehub_20270422_adr_route_delivery first';
  END IF;
END $$;

-- ── 1. Comparing names ───────────────────────────────────────────────────────────────────────────────────────────
-- The distinctive part of a company name: "Emzor Pharmaceutical Industries Ltd." -> "emzor". A name made only of
-- trade words ("Health Products Ltd") keeps them, so it never becomes empty and matches everything.
CREATE OR REPLACE FUNCTION public.adr_company_name_key(p_name text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  WITH plain AS (
    SELECT btrim(regexp_replace(lower(coalesce(p_name, '')), '[^[:alnum:]]+', ' ', 'g')) AS n
  ), legal AS (
    SELECT n, btrim(regexp_replace(regexp_replace(n,
      '\y(ltd|limited|plc|inc|llc|llp|gmbh|co|company|corp|corporation|nig|nigeria|the)\y', ' ', 'g'), ' +', ' ', 'g')) AS l
    FROM plain
  )
  SELECT coalesce(
    nullif(btrim(regexp_replace(regexp_replace(l,
      '\y(pharma|pharm|pharmaceutical|pharmaceuticals|industry|industries|laboratory|laboratories|lab|labs|health|healthcare|products|group|international|and)\y',
      ' ', 'g'), ' +', ' ', 'g')), ''),
    nullif(l, ''), n)
  FROM legal
$$;

-- Advice for a reviewer, never a decision: may this text name this business?
CREATE OR REPLACE FUNCTION public.adr_company_name_matches(p_business_id uuid, p_text text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH typed AS (
    SELECT lower(regexp_replace(btrim(coalesce(p_text, '')), '\s+', ' ', 'g')) AS t, public.adr_company_name_key(p_text) AS k
  ), names AS (
    SELECT b.name AS n FROM businesses b WHERE b.id = p_business_id
    UNION ALL
    SELECT a.alias FROM business_aliases a WHERE a.business_id = p_business_id AND a.is_approved IS TRUE
  )
  SELECT EXISTS (
    SELECT 1 FROM typed, names, LATERAL (SELECT public.adr_company_name_key(names.n) AS k) nk
     WHERE length(typed.t) >= 3
       AND (position(typed.t IN lower(names.n)) > 0
            -- One distinctive name holds the other as whole words.
            OR (length(typed.k) >= 3 AND length(nk.k) >= 3
                AND (position(' ' || typed.k || ' ' IN ' ' || nk.k || ' ') > 0
                     OR position(' ' || nk.k || ' ' IN ' ' || typed.k || ' ') > 0)))
  )
$$;

-- ── 2. The queue's suggestions ───────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.list_adr_route_review_queue(p_state text DEFAULT 'open')
RETURNS TABLE(
  route_id uuid, report_id uuid, report_number text, submitted_at timestamptz,
  is_serious boolean,
  product_brand_name text, product_generic_name text, product_manufacturer_text text,
  selection_kind text,
  selected_business_id uuid, selected_business_name text, selected_business_type text,
  selected_business_state text, selected_business_eligible boolean,
  candidate_name text,
  match_evidence jsonb, suggestions jsonb,
  held_at timestamptz, held_reason text, route_created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    rt.route_id, rep.report_id, rep.report_number, rep.gate_validated_at,
    COALESCE((SELECT bool_or(x.seriousness_death OR x.seriousness_life_threatening OR x.seriousness_hospitalization
                OR x.seriousness_disability OR x.seriousness_congenital_anomaly OR x.seriousness_other_medically_important)
                FROM adr_report_reactions x WHERE x.report_id = rep.report_id), false),
    pr.product_brand_name, pr.product_generic_name, pr.manufacturer,
    rt.selection_kind,
    rt.reporter_selected_business_id, sb.name, sb.business_type, sb.state,
    CASE WHEN rt.reporter_selected_business_id IS NULL THEN NULL
         ELSE public.is_eligible_product_company(rt.reporter_selected_business_id) END,
    rt.reporter_candidate_name,
    jsonb_build_object(
      'basis', CASE rt.selection_kind
                 WHEN 'verified' THEN 'reporter picked a registered company; not independently verified'
                 WHEN 'unverified_candidate' THEN 'reporter typed a company name; no registry match'
                 ELSE 'reporter did not know the company' END,
      'manufacturer_text', nullif(trim(pr.manufacturer), ''),
      'selected_name_matches_manufacturer_text',
        CASE WHEN sb.name IS NULL OR nullif(trim(pr.manufacturer), '') IS NULL THEN NULL
             ELSE (lower(sb.name) LIKE '%' || lower(trim(pr.manufacturer)) || '%'
                   OR lower(trim(pr.manufacturer)) LIKE '%' || lower(sb.name) || '%') END
    ),
    CASE WHEN rt.selection_kind = 'verified' THEN '[]'::jsonb ELSE COALESCE((
      SELECT jsonb_agg(jsonb_build_object('business_id', c.id, 'name', c.name, 'type', c.business_type,
                                          'state', c.state, 'city', c.city))
        FROM (
          SELECT b.* FROM businesses b
           WHERE public.is_eligible_product_company(b.id)
             AND public.adr_company_name_matches(b.id, coalesce(rt.reporter_candidate_name, pr.manufacturer))
           ORDER BY (public.adr_company_name_key(b.name)
                     = public.adr_company_name_key(coalesce(rt.reporter_candidate_name, pr.manufacturer))) DESC, b.name
           LIMIT 5
        ) c
    ), '[]'::jsonb) END,
    rt.held_at, rt.held_reason, rt.created_at
  FROM adr_product_company_routes rt
  JOIN adr_reports rep ON rep.report_id = rt.report_id
  JOIN adr_report_products pr ON pr.product_id = rt.product_id
  LEFT JOIN businesses sb ON sb.id = rt.reporter_selected_business_id
  WHERE public.is_platform_admin()
    AND rt.status = 'pending'
    AND rep.status <> 'draft'
    AND rep.gate_validated_at IS NOT NULL
    AND rep.report_source IN ('public', 'health_facility', 'business_facility')
    AND CASE coalesce(p_state, 'open')
          WHEN 'held' THEN rt.held_at IS NOT NULL
          WHEN 'all' THEN true
          ELSE rt.held_at IS NULL END
  ORDER BY rt.created_at ASC
$$;

-- ── 3. A company becomes eligible while reports wait for it ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.adr_notify_company_registered() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_count integer;
  v_first uuid;
  v_link text;
  v_body text;
  v_n integer;
  rec record;
BEGIN
  IF NOT public.is_eligible_product_company(NEW.id) THEN RETURN NULL; END IF;
  -- Same test as is_eligible_product_company, on the row as it was: already eligible means nothing new.
  IF TG_OP = 'UPDATE' AND OLD.status = 'active' AND OLD.business_type IN ('manufacturer_importer', 'wholesale') THEN
    RETURN NULL;
  END IF;

  BEGIN
    SELECT count(DISTINCT w.report_id), (array_agg(w.report_id ORDER BY w.created_at, w.report_id))[1] INTO v_count, v_first
      FROM (
        SELECT rt.report_id, rt.created_at
          FROM adr_product_company_routes rt
          JOIN adr_reports rep ON rep.report_id = rt.report_id
          JOIN adr_report_products pr ON pr.product_id = rt.product_id
         WHERE rt.status = 'pending' AND rep.status <> 'draft' AND rep.gate_validated_at IS NOT NULL
           AND rep.report_source IN ('public', 'health_facility', 'business_facility')
           AND CASE WHEN rt.selection_kind = 'verified' THEN rt.reporter_selected_business_id = NEW.id
                    ELSE public.adr_company_name_matches(NEW.id, coalesce(rt.reporter_candidate_name, pr.manufacturer)) END
      ) w;
    IF v_count = 0 THEN RETURN NULL; END IF;

    v_link := '/admin#adr-' || v_first::text;
    v_body := format('%s is now registered. %s waiting safety report%s may belong to it. Confirm the match in PV Routing.',
                     coalesce(nullif(btrim(NEW.name), ''), 'A company'), v_count, CASE WHEN v_count = 1 THEN '' ELSE 's' END);
    FOR rec IN SELECT b.id FROM businesses b WHERE b.is_platform_admin IS TRUE LOOP
      BEGIN
        INSERT INTO staff_notifications (business_id, staff_id, is_owner, kind, title, body, link)
        SELECT rec.id, NULL, true, 'adr_routing_review_needed', 'Registered company may match waiting safety reports', v_body, v_link
         WHERE NOT EXISTS (SELECT 1 FROM staff_notifications n
                            WHERE n.business_id = rec.id AND n.kind = 'adr_routing_review_needed' AND n.link = v_link AND n.body = v_body);
        GET DIAGNOSTICS v_n = ROW_COUNT;
        IF v_n > 0 THEN
          INSERT INTO adr_notification_log (report_id, kind, recipient_business_id, status)
          VALUES (v_first, 'adr_routing_review_needed', rec.id, 'sent');
        END IF;
      EXCEPTION WHEN OTHERS THEN
        INSERT INTO adr_notification_log (report_id, kind, recipient_business_id, status, error)
        VALUES (v_first, 'adr_routing_review_needed', rec.id, 'failed', left(SQLERRM, 500));
      END;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    -- Approving a business must never fail because of an alert.
    RAISE WARNING 'adr_notify_company_registered: %', SQLERRM;
  END;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_adr_company_registered ON public.businesses;
CREATE TRIGGER trg_adr_company_registered
  AFTER INSERT OR UPDATE OF status, business_type ON public.businesses
  FOR EACH ROW EXECUTE FUNCTION public.adr_notify_company_registered();

-- ── 4. Grants ────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.adr_company_name_key(text), public.adr_company_name_matches(uuid, text),
  public.adr_notify_company_registered() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_adr_route_review_queue(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_adr_route_review_queue(text) TO authenticated, service_role;

-- ── VERIFY (after applying) ──────────────────────────────────────────────────────────────────────────────────────
-- SELECT adr_company_name_key('Emzor Pharmaceutical Industries Ltd.');                                -- emzor
-- SELECT has_function_privilege('authenticated','public.adr_company_name_matches(uuid,text)','EXECUTE'); -- false
-- SELECT tgenabled FROM pg_trigger WHERE tgname = 'trg_adr_company_registered';                       -- O
