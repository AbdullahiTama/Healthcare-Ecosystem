-- ─────────────────────────────────────────────────────────────────────────────
-- ADR: delivery status read from the alert log, a reviewer-only contact for a company typed by hand, and the list of
-- routed cases whose delivery is not confirmed. 2026-12-23.
-- Docs: docs/architecture/ADR-Facility-Company-Routing.md ("Delivery status"). Plan:
-- docs/superpowers/plans/2026-12-19-purchases-pv-payroll-payments.md (decision 11).
-- Status: APPLIED 2026-12-26 with the owner's approval (version 20261226200326). Applied text md5
-- 1310802930bd55bfb6876b8add90978f (comments outside bodies and blank lines removed; bodies md5-matched; VERIFY passed:
-- of 14 routes, 12 delivered, each with a sent alert, and 2 not applicable). Tested on PGlite (apps/carefind/src/test/adr/routeDelivery.db.test.js) on top of the ADR
-- migrations through carehub_20270130. Apply after carehub_20270130_adr_facility_company_routing.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM
-- * A registered company's case is routed at submission and its PV Tracker users are alerted (adr_notify_route_routed,
--   one adr_notification_log row per recipient, 'sent' or 'failed'). The reporter's screen read only the route status,
--   so it said "sent to the company" whenever the route was routed, even when every alert had failed. The log is
--   readable by platform reviewers only, so the reporter's screen could not do better.
-- * A company typed by hand ("unverified candidate") goes to the reviewer queue. The reporter could give no contact to
--   help the reviewer find the company, and nothing told them the report was awaiting recipient verification.
-- * Reviewers saw failed alerts (list_adr_notification_failures) but not routed cases that were never alerted at all
--   (routed before the log existed, or an alert run that wrote nothing), and a retry left no trace in the case history.
--
-- WHAT
-- 1. adr_route_candidate_contacts: one optional contact e-mail per typed-company route, given by the reporter, read by
--    platform reviewers only (row level security), written only by set_adr_route_candidate_contact. CareHub never sends
--    the report to it: it helps a reviewer confirm the company, who then routes the case to a registered company
--    through the existing review (review_adr_product_route). It is dropped when the reporter changes the selection.
-- 2. get_adr_route_delivery(report): for people who may open the report (the submitter chain, a public draft's
--    writer, a reviewer), each route's delivery state, read from the alert log:
--      delivered               routed or verified, and at least one alert to the company was written ('sent')
--      alert_failed            routed or verified, every alert attempt failed: not delivered
--      unconfirmed             routed or verified, no alert attempt recorded
--      awaiting_verification   a company typed by hand: nothing is sent until a reviewer confirms a registered company
--      awaiting_submission     a registered company on a draft: sent when the report is submitted
--      awaiting_review         a registered company on a submitted report, waiting for a reviewer (held, ineligible)
--      not_applicable          "I don't know"
--    With the number of alert attempts (sent, failed) and the time of the last. No recipient, no error text.
-- 3. list_adr_route_delivery_issues(): for reviewers, every routed or verified case with no alert written, with the
--    company, the failed attempts, the last error and when. Retry stays retry_adr_route_notification.
-- 4. retry_adr_route_notification: unchanged result, and now records 'routing_notification_retried' in the case
--    history (who, and how many alerts were written or failed). Alerts stay idempotent per recipient: a retry never
--    alerts anyone twice.
-- 5. list_adr_candidate_contacts(): the contacts, for reviewers, beside the review queue.
--
-- SECURITY
-- * No new access to any report. Delivery state is returned only to callers that can_access_adr_report,
--   can_write_adr_public_draft or is_platform_admin; it carries counts and a time, never recipients or errors.
-- * The contact e-mail is a company's address typed by the reporter, not patient or reporter data. Only reviewers read
--   it; it is never written to the case history (events record that a contact was given, not the address) and never
--   used to send anything. It cannot be set on a registered, "I don't know", reviewed or held selection.
-- * Company notification and regulatory reporting stay distinct: nothing here submits to NAFDAC or any regulator.
-- * Every function is SECURITY DEFINER with a pinned search_path; EXECUTE is revoked from PUBLIC and anon.
--
-- ROLLBACK
--   DROP FUNCTION IF EXISTS public.get_adr_route_delivery(uuid), public.list_adr_route_delivery_issues(),
--     public.set_adr_route_candidate_contact(uuid, text), public.list_adr_candidate_contacts(),
--     public.adr_route_delivery_state(uuid, text, text, uuid, uuid), public.adr_route_contact_follow_selection();
--   DROP TABLE IF EXISTS public.adr_route_candidate_contacts;
--   Re-run section 9 of carehub_20261114_adr_route_review.sql for retry_adr_route_notification, and its section 2
--   for the event type constraint (after deleting events of the two new types, which only this migration writes).
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF to_regclass('public.adr_notification_log') IS NULL OR to_regclass('public.adr_product_company_routes') IS NULL
     OR to_regprocedure('public.adr_notify_route_routed(uuid)') IS NULL
     OR to_regprocedure('public.can_access_adr_report(uuid)') IS NULL
     OR to_regprocedure('public.can_write_adr_public_draft(uuid)') IS NULL
     OR to_regprocedure('public.adr_event_actor(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Apply carehub_20261114_adr_route_review and carehub_20270130_adr_facility_company_routing first';
  END IF;
END $$;

-- ── 1. Case history vocabulary ───────────────────────────────────────────────────────────────────────────────────
-- carehub_20261114's list plus the two events written here.
ALTER TABLE adr_report_events DROP CONSTRAINT IF EXISTS adr_report_events_event_type_check;
ALTER TABLE adr_report_events
  ADD CONSTRAINT adr_report_events_event_type_check
  CHECK (event_type IN (
    'created','status_changed','exported','note',
    'routing_created','routing_verified','routing_routed',
    'verification_recorded','history_linked',
    'acknowledged','assessment_recorded','followup_requested',
    'followup_addressed','workflow_updated',
    'source_corrected',
    'routing_held',
    'routing_contact_provided','routing_notification_retried'
  ));

-- ── 2. The contact of a company typed by hand ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.adr_route_candidate_contacts (
  route_id uuid PRIMARY KEY REFERENCES public.adr_product_company_routes(route_id) ON DELETE CASCADE,
  report_id uuid NOT NULL REFERENCES public.adr_reports(report_id) ON DELETE CASCADE,
  contact_email text NOT NULL CHECK (length(contact_email) BETWEEN 6 AND 254 AND contact_email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  provided_by uuid,
  provided_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS adr_route_candidate_contacts_report_idx ON public.adr_route_candidate_contacts (report_id);
ALTER TABLE public.adr_route_candidate_contacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.adr_route_candidate_contacts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.adr_route_candidate_contacts TO authenticated;
DROP POLICY IF EXISTS "adr_route_candidate_contacts reviewer read" ON public.adr_route_candidate_contacts;
CREATE POLICY "adr_route_candidate_contacts reviewer read" ON public.adr_route_candidate_contacts
  FOR SELECT TO authenticated USING (public.is_platform_admin());

-- A changed selection (another company typed, or a registered one chosen) drops the contact given for the old one.
CREATE OR REPLACE FUNCTION public.adr_route_contact_follow_selection() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.selection_kind IS DISTINCT FROM OLD.selection_kind OR NEW.normalized_candidate IS DISTINCT FROM OLD.normalized_candidate THEN
    DELETE FROM public.adr_route_candidate_contacts WHERE route_id = NEW.route_id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS adr_route_contact_follow_selection ON public.adr_product_company_routes;
CREATE TRIGGER adr_route_contact_follow_selection AFTER UPDATE OF selection_kind, normalized_candidate ON public.adr_product_company_routes
  FOR EACH ROW EXECUTE FUNCTION public.adr_route_contact_follow_selection();

-- Give, change or remove (empty) the contact. Same access as choosing the company.
CREATE OR REPLACE FUNCTION public.set_adr_route_candidate_contact(p_route_id uuid, p_email text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r       adr_product_company_routes;
  v_email text := lower(nullif(btrim(coalesce(p_email, '')), ''));
  v_old   text;
BEGIN
  SELECT * INTO r FROM adr_product_company_routes WHERE route_id = p_route_id FOR UPDATE;
  IF NOT FOUND OR NOT (public.can_access_adr_report(r.report_id) OR public.can_write_adr_public_draft(r.report_id)) THEN
    RAISE EXCEPTION 'Company selection not found' USING ERRCODE = 'P0002';
  END IF;
  IF r.selection_kind <> 'unverified_candidate' OR r.status <> 'pending' OR r.reviewed_at IS NOT NULL OR r.held_at IS NOT NULL THEN
    RAISE EXCEPTION 'A contact can be given only for a company entered by hand that is still awaiting verification' USING ERRCODE = '22023';
  END IF;
  IF v_email IS NOT NULL AND (length(v_email) NOT BETWEEN 6 AND 254 OR v_email !~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$') THEN
    RAISE EXCEPTION 'Enter the company''s e-mail address, for example safety@company.com' USING ERRCODE = '22023';
  END IF;

  SELECT contact_email INTO v_old FROM adr_route_candidate_contacts WHERE route_id = r.route_id;
  -- The same address again (an autosave) changes nothing and records nothing.
  IF v_old IS NOT DISTINCT FROM v_email THEN
    RETURN jsonb_build_object('route_id', r.route_id, 'contact_provided', v_email IS NOT NULL);
  END IF;
  IF v_email IS NULL THEN
    DELETE FROM adr_route_candidate_contacts WHERE route_id = r.route_id;
  ELSE
    INSERT INTO adr_route_candidate_contacts (route_id, report_id, contact_email, provided_by)
    VALUES (r.route_id, r.report_id, v_email, auth.uid())
    ON CONFLICT (route_id) DO UPDATE SET contact_email = EXCLUDED.contact_email, provided_by = EXCLUDED.provided_by, provided_at = now();
  END IF;

  -- The history says a contact was given, changed or removed, never the address.
  INSERT INTO adr_report_events (report_id, event_type, actor_type, actor_name, metadata)
  SELECT r.report_id, 'routing_contact_provided', a.actor_type, a.actor_name,
         jsonb_build_object('route_id', r.route_id, 'removed', v_email IS NULL)
    FROM adr_event_actor(r.report_id) a;
  RETURN jsonb_build_object('route_id', r.route_id, 'contact_provided', v_email IS NOT NULL);
END $$;

-- ── 3. Delivery state ────────────────────────────────────────────────────────────────────────────────────────────
-- One route's state from its alert log. Internal: no access check, never granted.
CREATE OR REPLACE FUNCTION public.adr_route_delivery_state(p_route_id uuid, p_kind text, p_status text, p_business uuid, p_report uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH log AS (
    SELECT count(*) FILTER (WHERE l.status = 'sent') AS sent, count(*) FILTER (WHERE l.status = 'failed') AS failed,
           max(l.created_at) AS last_at
      FROM adr_notification_log l
     WHERE l.route_id = p_route_id AND l.kind = 'adr_case_routed'
  )
  SELECT jsonb_build_object(
    'delivery', CASE
      WHEN p_kind = 'unknown' THEN 'not_applicable'
      WHEN p_kind = 'unverified_candidate' THEN 'awaiting_verification'
      WHEN p_status IN ('routed', 'verified') AND p_business IS NOT NULL THEN
        CASE WHEN log.sent > 0 THEN 'delivered' WHEN log.failed > 0 THEN 'alert_failed' ELSE 'unconfirmed' END
      WHEN (SELECT a.status FROM adr_reports a WHERE a.report_id = p_report) = 'draft' THEN 'awaiting_submission'
      ELSE 'awaiting_review' END,
    'sent', log.sent, 'failed', log.failed, 'attempts', log.sent + log.failed, 'last_attempt_at', log.last_at)
  FROM log
$$;

CREATE OR REPLACE FUNCTION public.get_adr_route_delivery(p_report_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_report_id IS NULL OR NOT (public.can_access_adr_report(p_report_id) OR public.can_write_adr_public_draft(p_report_id)
                                 OR public.is_platform_admin()) THEN
    RAISE EXCEPTION 'Report not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'route_id', r.route_id, 'product_id', r.product_id, 'selection_kind', r.selection_kind, 'status', r.status,
             'contact_provided', EXISTS (SELECT 1 FROM adr_route_candidate_contacts c WHERE c.route_id = r.route_id)
           ) || public.adr_route_delivery_state(r.route_id, r.selection_kind, r.status, r.responsible_business_id, r.report_id)
           ORDER BY r.created_at, r.route_id), '[]'::jsonb)
      FROM adr_product_company_routes r
     WHERE r.report_id = p_report_id
  );
END $$;

-- ── 4. Cases whose delivery is not confirmed (reviewers) ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.list_adr_route_delivery_issues()
RETURNS TABLE(route_id uuid, report_id uuid, report_number text, product_name text, company_id uuid, company_name text,
              route_status text, since timestamptz, failed_count integer, last_error text, last_attempt_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Only platform reviewers can see delivery problems' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT r.route_id, r.report_id, a.report_number, p.product_brand_name, r.responsible_business_id, b.name,
           r.status, coalesce(r.reviewed_at, r.verified_at, r.created_at),
           (SELECT count(*)::int FROM adr_notification_log l WHERE l.route_id = r.route_id AND l.kind = 'adr_case_routed' AND l.status = 'failed'),
           (SELECT l.error FROM adr_notification_log l WHERE l.route_id = r.route_id AND l.kind = 'adr_case_routed' AND l.status = 'failed'
             ORDER BY l.created_at DESC LIMIT 1),
           (SELECT max(l.created_at) FROM adr_notification_log l WHERE l.route_id = r.route_id AND l.kind = 'adr_case_routed')
      FROM adr_product_company_routes r
      JOIN adr_reports a ON a.report_id = r.report_id
      LEFT JOIN adr_report_products p ON p.product_id = r.product_id
      LEFT JOIN businesses b ON b.id = r.responsible_business_id
     WHERE r.status IN ('routed', 'verified') AND r.responsible_business_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM adr_notification_log s
                        WHERE s.route_id = r.route_id AND s.kind = 'adr_case_routed' AND s.status = 'sent')
     ORDER BY 11 DESC NULLS LAST, 8 DESC;
END $$;

CREATE OR REPLACE FUNCTION public.list_adr_candidate_contacts()
RETURNS TABLE(route_id uuid, report_id uuid, contact_email text, provided_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Only platform reviewers can see company contacts' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT c.route_id, c.report_id, c.contact_email, c.provided_at
      FROM adr_route_candidate_contacts c
      JOIN adr_product_company_routes r ON r.route_id = c.route_id
     WHERE r.selection_kind = 'unverified_candidate'
     ORDER BY c.provided_at DESC;
END $$;

-- ── 5. Retry, now in the case history ────────────────────────────────────────────────────────────────────────────
-- carehub_20261114's function plus the event. adr_notify_route_routed alerts each recipient at most once.
CREATE OR REPLACE FUNCTION public.retry_adr_route_notification(p_route_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r adr_product_company_routes;
  v_found boolean;
  v_out jsonb;
  v_actor text;
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'admin only';
  END IF;
  SELECT * INTO r FROM adr_product_company_routes WHERE route_id = p_route_id FOR UPDATE;
  v_found := FOUND;
  v_out := public.adr_notify_route_routed(p_route_id);
  IF v_found AND r.status = 'routed' THEN
    v_actor := coalesce((SELECT b.owner FROM businesses b WHERE lower(b.email) = lower(auth.email()) LIMIT 1), 'Platform reviewer');
    INSERT INTO adr_report_events (report_id, event_type, actor_type, actor_name, metadata)
    VALUES (r.report_id, 'routing_notification_retried', 'platform_reviewer', v_actor,
            jsonb_build_object('route_id', r.route_id, 'notified', coalesce((v_out->>'notified')::int, 0),
                               'failed', coalesce((v_out->>'failed')::int, 0)));
  END IF;
  RETURN v_out;
END
$$;

-- ── 6. Grants ────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE EXECUTE ON FUNCTION public.adr_route_contact_follow_selection() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.adr_route_delivery_state(uuid, text, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.set_adr_route_candidate_contact(uuid, text), public.get_adr_route_delivery(uuid),
  public.list_adr_route_delivery_issues(), public.list_adr_candidate_contacts(), public.retry_adr_route_notification(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_adr_route_candidate_contact(uuid, text), public.get_adr_route_delivery(uuid),
  public.list_adr_route_delivery_issues(), public.list_adr_candidate_contacts(), public.retry_adr_route_notification(uuid) TO authenticated;

-- ── VERIFY (after applying) ──────────────────────────────────────────────────────────────────────────────────────
-- 1. No function above is executable by anon:
--    SELECT p.proname FROM pg_proc p WHERE p.proname IN ('get_adr_route_delivery','list_adr_route_delivery_issues',
--      'set_adr_route_candidate_contact','list_adr_candidate_contacts','retry_adr_route_notification')
--      AND has_function_privilege('anon', p.oid, 'EXECUTE');                                     -- expect 0 rows
-- 2. Routed cases never alerted (expect a short list, e.g. routes from before carehub_20261114):
--    SELECT count(*) FROM adr_product_company_routes r WHERE r.status = 'routed' AND NOT EXISTS
--      (SELECT 1 FROM adr_notification_log l WHERE l.route_id = r.route_id AND l.status = 'sent');
