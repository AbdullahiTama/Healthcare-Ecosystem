-- ─────────────────────────────────────────────────────────────────────────────
-- ADR: names of the companies a report was routed to, and one alert per routed product. 2026-12-28.
-- Docs: docs/architecture/ADR-Facility-Company-Routing.md ("Company names and alerts per product").
-- Status: APPLIED 2026-12-28 with the owner's approval (version 20261228153604). Live bodies md5-match this file; grants verified;
-- alerts (22), log rows (40) and routes (14) unchanged by applying. The functions were not exercised live. Tested on PGlite (apps/carefind/src/test/adr/companyNamesAndRouteAlerts.db.test.js).
-- Apply after carehub_20270448_adr_short_company_names.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM
-- * The report form named a saved company by looking its id up in the first 50 companies of the search. With more
--   companies than that, or once a company stops being selectable, a reopened report said "Registered company".
--   businesses is readable by its own members (and when published on CareFind), so the form cannot read the name itself.
-- * adr_notify_route_routed alerted each person once per REPORT. When one company was responsible for two products of a
--   report, the second product's route got no alert and no log entry: it read "delivery not confirmed" for ever, stayed
--   in the reviewers' list, and Retry had "nothing new to send". A product matched by a reviewer days after the first
--   reached the company's tracker without anyone there being told.
--
-- WHAT
-- 1. get_adr_route_company_names(report): id and current name of the companies this report's routes point to. No other
--    column, no other company. The stored history stays the business id (responsible_business_id,
--    reporter_selected_business_id) and the typed name (reporter_candidate_name); no name snapshot is kept or invented.
-- 2. adr_notify_route_routed: each person is alerted once per ROUTE, judged by the alert log (adr_notification_log)
--    instead of by the link. Text, recipients, link and result are unchanged (base: live md5 of prosrc
--    3c012ee6f64d28f69b324dc227f09166 on 2026-12-28).
--
-- SECURITY
-- * 1 answers only people who may open or edit the report, and platform reviewers: the rule of get_adr_route_delivery.
--   The responsible company is not among them. SECURITY DEFINER with a pinned search_path; no EXECUTE for PUBLIC or anon.
-- * 2 gives no one new access. The alert still carries the case reference and product name only, and no API role may
--   execute it. Every caller holds the route's row lock, so repeats and concurrent retries cannot alert anyone twice.
--
-- EXISTING DATA: no row is written. On 2026-12-28 no report had two routes to one company, and all 12 routed routes had a
-- sent alert, so nothing is re-sent by applying this.
--
-- ROLLBACK
--   DROP FUNCTION IF EXISTS public.get_adr_route_company_names(uuid);   -- the app falls back to the search list
--   Re-run section 5 of carehub_20261114_adr_route_review.sql for adr_notify_route_routed.
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF to_regprocedure('public.adr_notify_route_routed(uuid)') IS NULL
     OR to_regprocedure('public.can_access_adr_report(uuid)') IS NULL
     OR to_regprocedure('public.can_write_adr_public_draft(uuid)') IS NULL
     OR to_regclass('public.adr_notification_log') IS NULL THEN
    RAISE EXCEPTION 'Apply carehub_20270422_adr_route_delivery first';
  END IF;
END $$;

-- ── 1. Company names for one report ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_adr_route_company_names(p_report_id uuid)
RETURNS TABLE(business_id uuid, business_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_report_id IS NULL OR NOT (public.can_access_adr_report(p_report_id) OR public.can_write_adr_public_draft(p_report_id)
                                 OR public.is_platform_admin()) THEN
    RAISE EXCEPTION 'Report not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY
    SELECT DISTINCT b.id, b.name
      FROM adr_product_company_routes r
      JOIN businesses b ON b.id IN (r.responsible_business_id, r.reporter_selected_business_id)
     WHERE r.report_id = p_report_id;
END $$;

REVOKE ALL ON FUNCTION public.get_adr_route_company_names(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_adr_route_company_names(uuid) TO authenticated;

-- ── 2. One alert per person per routed product ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.adr_notify_route_routed(p_route_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r adr_product_company_routes;
  v_num text;
  v_brand text;
  v_link text;
  v_title text := 'New safety case routed to your organisation';
  v_body text;
  rec record;
  v_n integer;
  v_sent integer := 0;
  v_failed integer := 0;
BEGIN
  SELECT * INTO r FROM adr_product_company_routes
   WHERE route_id = p_route_id AND status = 'routed' AND responsible_business_id IS NOT NULL;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('notified', 0, 'failed', 0, 'reason', 'route-not-routed');
  END IF;

  SELECT coalesce(a.report_number, a.report_id::text) INTO v_num FROM adr_reports a WHERE a.report_id = r.report_id;
  SELECT p.product_brand_name INTO v_brand FROM adr_report_products p WHERE p.product_id = r.product_id;
  v_link := '/dashboard/reports/pv-tracker/' || r.report_id::text;
  -- Reference + product name only: no patient identifiers, no clinical detail.
  v_body := format('Case %s was routed to you for %s. Open the PV Tracker to acknowledge receipt.',
                   v_num, coalesce(nullif(trim(v_brand), ''), 'a product'));

  FOR rec IN SELECT * FROM adr_tracker_recipients(r.responsible_business_id) LOOP
    BEGIN
      INSERT INTO staff_notifications (business_id, staff_id, is_owner, kind, title, body, link)
      SELECT r.responsible_business_id, rec.staff_id, rec.is_owner, 'adr_case_routed', v_title, v_body, v_link
       WHERE NOT EXISTS (
         SELECT 1 FROM adr_notification_log l
          WHERE l.route_id = r.route_id
            AND l.kind = 'adr_case_routed'
            AND l.status = 'sent'
            AND l.recipient_business_id = r.responsible_business_id
            AND l.recipient_staff_id IS NOT DISTINCT FROM rec.staff_id);
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n > 0 THEN
        INSERT INTO adr_notification_log (report_id, route_id, kind, recipient_business_id, recipient_staff_id, status)
        VALUES (r.report_id, r.route_id, 'adr_case_routed', r.responsible_business_id, rec.staff_id, 'sent');
        v_sent := v_sent + v_n;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      INSERT INTO adr_notification_log (report_id, route_id, kind, recipient_business_id, recipient_staff_id, status, error)
      VALUES (r.report_id, r.route_id, 'adr_case_routed', r.responsible_business_id, rec.staff_id, 'failed', left(SQLERRM, 500));
    END;
  END LOOP;

  RETURN jsonb_build_object('notified', v_sent, 'failed', v_failed);
END
$$;

REVOKE ALL ON FUNCTION public.adr_notify_route_routed(uuid) FROM PUBLIC, anon, authenticated;

-- ── VERIFY (after applying, read-only) ───────────────────────────────────────────────────────────────────────────
-- 1. Grants: get_adr_route_company_names anon false / authenticated true; adr_notify_route_routed false / false.
--    SELECT p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') auth
--      FROM pg_proc p WHERE p.proname IN ('get_adr_route_company_names', 'adr_notify_route_routed');
-- 2. Nothing was re-sent (same count before and after applying):
--    SELECT count(*) FROM staff_notifications WHERE kind = 'adr_case_routed';
