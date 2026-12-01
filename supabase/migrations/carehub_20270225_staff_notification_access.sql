-- ============================================================================
-- Staff notification permissions: the Owner (or a role that manages staff) decides which business notifications
-- each staff member may see (owner review 2026-12-01, item 3; CODE_AUDIT A67)
-- Docs: docs/architecture/Staff-Notification-Permissions.md
--
-- STATUS: APPLIED 2026-12-01 as version 20261201225342, at the owner's request. Tested on PGlite
--   (apps/carefind/src/test/staff-notifications/staffNotificationAccess.db.test.js) against the live shapes read
--   2026-12-01. Probed live before (the whole migration in a rolled-back block) and after (rolled back), as a real
--   owner and a staff member whose role does not manage staff, at a business with 146 business notifications (132 of
--   them inventory): staff with no grant read 0 (directly and through my_notifications); staff cannot grant; the
--   owner reads 146 directly (the deployed app is unaffected) and through my_notifications; after the owner grants
--   Inventory the staff member reads exactly 132, updates 0, deletes 0; their read marks leave the owner's 11 unread
--   unread; one audit_log row; TRUNCATE and anon refused; policies DELETE, INSERT, SELECT, UPDATE.
--   Security advisor: four expected warnings, authenticated_security_definer_function_executable for
--   can_view_business_notification, my_notifications, mark_notifications_read and set_staff_notification_access:
--   intended (each answers only for the caller, as can_view_cost_price); nothing on the tables.
--
-- PROBLEM (read live 2026-12-01)
-- -------
-- staff_notifications has two kinds of row: personal rows (staff_id set) and business rows (is_owner = true: stock
-- and expiry alerts, shop orders and payments, ADR cases, appointments, CareFind leads). One FOR ALL policy, "for own
-- business and own recipient", lets a business row be read only by the person whose email is the business's, and a
-- personal row only by that staff member. So no staff member could ever be given the business's notifications, and
-- the owner had no say over it either way. Opening that policy up to staff would also have opened UPDATE and DELETE
-- (one FOR ALL policy), and a staff member marking a business row read would have cleared it for the owner too (one
-- read_at per row).
-- Grants: anon held every privilege (RLS denied it every row); authenticated also held TRUNCATE, REFERENCES and
-- TRIGGER. TRUNCATE is not subject to RLS (PostgREST does not expose it, so it was not reachable through the API).
--
-- FIX
-- ---
-- * notification_category(kind): the category of a kind, the same mapping as the app (lib/notificationCategories.js;
--   a test compares the two). Categories: appointments, inventory, orders, safety, social, general (unknown kinds).
-- * staff_notification_access (staff_id, business_id, categories[]): which categories of business notifications a
--   staff member may see. No row = none, which is what every staff member has today, so nothing widens until an owner
--   grants it. Read by the staff member and by whoever manages staff for the business; written only through
--   set_staff_notification_access. Removed with the staff member (ON DELETE CASCADE).
-- * set_staff_notification_access(staff, categories): the rules of staff edits (guard_staff_writes /
--   remove_staff_member): the caller must manage staff for the business (can_manage_staff_as); nobody changes their
--   own; only the owner level changes someone whose role manages staff. Unknown categories are refused. One audit_log
--   row per change, with the categories before and after.
-- * staff_notification_reads (notification, staff, read_at): a staff member's own read mark on a business row, so the
--   owner's read_at (and unread badge) is untouched. Written only through mark_notifications_read.
-- * Policies on staff_notifications: the FOR ALL policy is split. SELECT: as before, OR a business row of a granted
--   category (can_view_business_notification). INSERT / UPDATE / DELETE: exactly the earlier condition (recipient
--   only), so a granted staff member can read business rows but never edit, delete or mark them read for the owner.
-- * my_notifications(business, limit): the caller's notifications with their own read state and scope ('personal' or
--   'business'). mark_notifications_read(business, ids | null = all): marks the caller's own; for business rows seen
--   by staff, their own read mark.
-- * Grants on staff_notifications: anon none; authenticated SELECT, INSERT, UPDATE, DELETE (RLS scopes them).
--
-- SECURITY IMPLICATIONS
-- ---------------------
-- Widens reading only by an explicit grant from the owner level or a staff manager, per staff member and category, for
-- the staff member's own business (current_business_ids gives staff exactly one business, never its branches).
-- A revoked category stops being readable on the next read (the policy is evaluated per query; Realtime evaluates the
-- same SELECT policy per subscriber). Writes are not widened. Every grant change is in audit_log (append-only).
-- The helper functions are SECURITY DEFINER with a pinned search_path and answer only for the caller (auth.email()).
--
-- ROLLBACK
-- --------
-- DROP POLICY "staff_notifications read: recipient or granted" ON public.staff_notifications;
-- DROP POLICY "staff_notifications insert: recipient" ON public.staff_notifications;
-- DROP POLICY "staff_notifications update: recipient" ON public.staff_notifications;
-- DROP POLICY "staff_notifications delete: recipient" ON public.staff_notifications;
-- CREATE POLICY "staff_notifications for own business and own recipient" ON public.staff_notifications FOR ALL TO public
--   USING (<recipient condition below>) WITH CHECK (<recipient condition below>);
-- DROP FUNCTION public.mark_notifications_read(uuid, uuid[]); DROP FUNCTION public.my_notifications(uuid, integer);
-- DROP FUNCTION public.set_staff_notification_access(uuid, text[]);
-- DROP FUNCTION public.can_view_business_notification(uuid, text);
-- DROP TABLE public.staff_notification_reads; DROP TABLE public.staff_notification_access;
-- DROP FUNCTION public.notification_category(text);
-- (Grants: GRANT ALL ON public.staff_notifications TO anon, authenticated restores the earlier drift; not advised.)
-- ============================================================================

BEGIN;

-- ── Categories ──────────────────────────────────────────────────────────────────────────────────────────────
-- Keep in step with KIND_TO_CATEGORY in apps/carehub/src/lib/notificationCategories.js (notificationCategories.test.js
-- reads this function and fails when they differ).
CREATE OR REPLACE FUNCTION public.notification_category(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE
    WHEN p_kind IN ('booking_created', 'booking_confirmed', 'booking_paid', 'booking_completed', 'booking_interest') THEN 'appointments'
    WHEN p_kind IN ('product_expiring_soon', 'product_expired', 'low_stock', 'out_of_stock', 'sales_velocity') THEN 'inventory'
    WHEN p_kind IN ('shop_order', 'shop_order_paid', 'shop_order_status') THEN 'orders'
    WHEN p_kind IN ('adr_case_routed', 'adr_routing_review_needed') THEN 'safety'
    WHEN p_kind IN ('contact_lead', 'review_created', 'facility_review') THEN 'social'
    ELSE 'general'
  END
$$;
COMMENT ON FUNCTION public.notification_category(text) IS
  'Category of a staff_notifications kind; the same mapping as lib/notificationCategories.js. carehub_20270225.';

-- ── Grants per staff member ─────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.staff_notification_access (
  staff_id uuid PRIMARY KEY REFERENCES public.staff(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  categories text[] NOT NULL DEFAULT '{}'
    CONSTRAINT staff_notification_access_known_categories
    CHECK (categories <@ ARRAY['appointments', 'inventory', 'orders', 'safety', 'social', 'general']::text[]),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);
CREATE INDEX IF NOT EXISTS staff_notification_access_business_idx ON public.staff_notification_access (business_id);
COMMENT ON TABLE public.staff_notification_access IS
  'Which categories of business notifications (staff_notifications.is_owner) a staff member may see. No row = none. Written only by set_staff_notification_access. carehub_20270225.';

ALTER TABLE public.staff_notification_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_notification_access FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.staff_notification_access TO authenticated;
GRANT ALL ON public.staff_notification_access TO service_role;
DROP POLICY IF EXISTS "staff_notification_access read: self or staff manager" ON public.staff_notification_access;
CREATE POLICY "staff_notification_access read: self or staff manager" ON public.staff_notification_access
  FOR SELECT TO authenticated
  USING (
    business_id IN (SELECT public.current_business_ids())
    AND (
      staff_id IN (SELECT s.id FROM public.staff s WHERE lower(s.email) = lower(btrim(auth.email())) AND s.status = 'active')
      OR public.can_manage_staff_as(lower(btrim(auth.email())), business_id)
    )
  );

-- ── A staff member's own read marks on business rows ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.staff_notification_reads (
  notification_id uuid NOT NULL REFERENCES public.staff_notifications(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES public.staff(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notification_id, staff_id)
);
CREATE INDEX IF NOT EXISTS staff_notification_reads_staff_idx ON public.staff_notification_reads (staff_id);
COMMENT ON TABLE public.staff_notification_reads IS
  'A staff member''s own read mark on a business notification they were granted; the owner''s read_at is untouched. Written only by mark_notifications_read. carehub_20270225.';
ALTER TABLE public.staff_notification_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_notification_reads FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.staff_notification_reads TO authenticated;
GRANT ALL ON public.staff_notification_reads TO service_role;
DROP POLICY IF EXISTS "staff_notification_reads read: own" ON public.staff_notification_reads;
CREATE POLICY "staff_notification_reads read: own" ON public.staff_notification_reads
  FOR SELECT TO authenticated
  USING (staff_id IN (SELECT s.id FROM public.staff s WHERE lower(s.email) = lower(btrim(auth.email())) AND s.status = 'active'));

-- ── May the caller read this business row? (staff with the category granted) ────────────────────────────────
CREATE OR REPLACE FUNCTION public.can_view_business_notification(p_business_id uuid, p_kind text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_business_id IN (SELECT public.current_business_ids())
     AND EXISTS (
       SELECT 1
         FROM public.staff s
         JOIN public.staff_notification_access a ON a.staff_id = s.id AND a.business_id = s.business_id
        WHERE s.business_id = p_business_id
          AND s.status = 'active'
          AND lower(s.email) = lower(btrim(auth.email()))
          AND public.notification_category(p_kind) = ANY (a.categories))
$$;
COMMENT ON FUNCTION public.can_view_business_notification(uuid, text) IS
  'May the calling staff member read a business notification of this kind? Only with the category granted (staff_notification_access). carehub_20270225.';
REVOKE ALL ON FUNCTION public.can_view_business_notification(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_business_notification(uuid, text) TO authenticated, service_role;

-- ── Policies on staff_notifications: reading widened by grant; writes exactly as before ─────────────────────
-- Refuse to run over a policy this migration does not know: an unknown permissive policy would widen access.
DO $$
DECLARE v_unknown text;
BEGIN
  SELECT string_agg(policyname, ', ') INTO v_unknown
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'staff_notifications'
     AND policyname NOT IN ('staff_notifications for own business and own recipient',
                            'staff_notifications read: recipient or granted', 'staff_notifications insert: recipient',
                            'staff_notifications update: recipient', 'staff_notifications delete: recipient');
  IF v_unknown IS NOT NULL THEN
    RAISE EXCEPTION 'staff_notifications has policies this migration does not expect: %', v_unknown;
  END IF;
END $$;

DROP POLICY IF EXISTS "staff_notifications for own business and own recipient" ON public.staff_notifications;
DROP POLICY IF EXISTS "staff_notifications read: recipient or granted" ON public.staff_notifications;
DROP POLICY IF EXISTS "staff_notifications insert: recipient" ON public.staff_notifications;
DROP POLICY IF EXISTS "staff_notifications update: recipient" ON public.staff_notifications;
DROP POLICY IF EXISTS "staff_notifications delete: recipient" ON public.staff_notifications;

-- The recipient condition is the earlier FOR ALL policy's, unchanged.
CREATE POLICY "staff_notifications read: recipient or granted" ON public.staff_notifications FOR SELECT TO authenticated
  USING (
    is_platform_admin()
    OR ((business_id IN (SELECT current_business_ids()))
        AND (((is_owner = true) AND (EXISTS (SELECT 1 FROM businesses
                                              WHERE businesses.id = staff_notifications.business_id
                                                AND lower(businesses.email) = lower((SELECT auth.email())))))
             OR (staff_id IN (SELECT staff.id FROM staff
                               WHERE lower(staff.email) = lower((SELECT auth.email())) AND staff.status = 'active'))))
    OR (is_owner = true AND public.can_view_business_notification(business_id, kind))
  );
CREATE POLICY "staff_notifications insert: recipient" ON public.staff_notifications FOR INSERT TO authenticated
  WITH CHECK (
    is_platform_admin()
    OR ((business_id IN (SELECT current_business_ids()))
        AND (((is_owner = true) AND (EXISTS (SELECT 1 FROM businesses
                                              WHERE businesses.id = staff_notifications.business_id
                                                AND lower(businesses.email) = lower((SELECT auth.email())))))
             OR (staff_id IN (SELECT staff.id FROM staff
                               WHERE lower(staff.email) = lower((SELECT auth.email())) AND staff.status = 'active'))))
  );
CREATE POLICY "staff_notifications update: recipient" ON public.staff_notifications FOR UPDATE TO authenticated
  USING (
    is_platform_admin()
    OR ((business_id IN (SELECT current_business_ids()))
        AND (((is_owner = true) AND (EXISTS (SELECT 1 FROM businesses
                                              WHERE businesses.id = staff_notifications.business_id
                                                AND lower(businesses.email) = lower((SELECT auth.email())))))
             OR (staff_id IN (SELECT staff.id FROM staff
                               WHERE lower(staff.email) = lower((SELECT auth.email())) AND staff.status = 'active'))))
  )
  WITH CHECK (
    is_platform_admin()
    OR ((business_id IN (SELECT current_business_ids()))
        AND (((is_owner = true) AND (EXISTS (SELECT 1 FROM businesses
                                              WHERE businesses.id = staff_notifications.business_id
                                                AND lower(businesses.email) = lower((SELECT auth.email())))))
             OR (staff_id IN (SELECT staff.id FROM staff
                               WHERE lower(staff.email) = lower((SELECT auth.email())) AND staff.status = 'active'))))
  );
CREATE POLICY "staff_notifications delete: recipient" ON public.staff_notifications FOR DELETE TO authenticated
  USING (
    is_platform_admin()
    OR ((business_id IN (SELECT current_business_ids()))
        AND (((is_owner = true) AND (EXISTS (SELECT 1 FROM businesses
                                              WHERE businesses.id = staff_notifications.business_id
                                                AND lower(businesses.email) = lower((SELECT auth.email())))))
             OR (staff_id IN (SELECT staff.id FROM staff
                               WHERE lower(staff.email) = lower((SELECT auth.email())) AND staff.status = 'active'))))
  );

REVOKE ALL ON public.staff_notifications FROM anon;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.staff_notifications FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.staff_notifications TO authenticated;

-- ── Setting a staff member's grants ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_staff_notification_access(p_staff_id uuid, p_categories text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_actor text := lower(btrim(coalesce(auth.email(), '')));
  s public.staff%ROWTYPE;
  v_owner_level boolean;
  v_before text[];
  v_after text[];
  v_bad text;
BEGIN
  IF auth.uid() IS NULL OR v_actor = '' THEN
    RAISE EXCEPTION 'Sign in to manage notification access.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO s FROM public.staff WHERE id = p_staff_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This staff member no longer exists.' USING ERRCODE = 'P0002';
  END IF;
  -- The rules of staff edits (guard_staff_writes, remove_staff_member).
  IF NOT public.can_manage_staff_as(v_actor, s.business_id) THEN
    RAISE EXCEPTION 'You do not have permission to manage staff for this business.' USING ERRCODE = '42501';
  END IF;
  IF lower(btrim(s.email)) = v_actor THEN
    RAISE EXCEPTION 'You cannot change your own notification access. Ask the business owner.' USING ERRCODE = '42501';
  END IF;
  v_owner_level := public.is_staff_owner_level(v_actor, s.business_id);
  IF NOT v_owner_level AND public.role_grants_staff_management(s.business_id, s.role) THEN
    RAISE EXCEPTION 'Only the business owner can change the notification access of a staff member who manages staff.' USING ERRCODE = '42501';
  END IF;

  SELECT string_agg(c, ', ') INTO v_bad
    FROM unnest(coalesce(p_categories, '{}')) c
   WHERE c IS NULL OR c NOT IN ('appointments', 'inventory', 'orders', 'safety', 'social', 'general');
  IF v_bad IS NOT NULL OR array_position(coalesce(p_categories, '{}'), NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Unknown notification category: %', coalesce(v_bad, 'empty') USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(array_agg(DISTINCT c ORDER BY c), '{}') INTO v_after FROM unnest(coalesce(p_categories, '{}')) c;
  SELECT categories INTO v_before FROM public.staff_notification_access WHERE staff_id = s.id;

  INSERT INTO public.staff_notification_access (staff_id, business_id, categories, updated_at, updated_by)
  VALUES (s.id, s.business_id, v_after, now(), v_actor)
  ON CONFLICT (staff_id) DO UPDATE
    SET categories = EXCLUDED.categories, business_id = EXCLUDED.business_id,
        updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by;

  IF v_before IS DISTINCT FROM v_after THEN
    INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
    VALUES (auth.uid(), CASE WHEN v_owner_level THEN 'owner' ELSE 'staff' END, s.business_id,
            'staff.notification_access_changed', 'staff', s.id,
            jsonb_build_object('name', s.full_name, 'role', s.role,
                               'before', to_jsonb(coalesce(v_before, '{}'::text[])), 'after', to_jsonb(v_after)));
  END IF;

  RETURN jsonb_build_object('staff_id', s.id, 'categories', to_jsonb(v_after));
END $$;
COMMENT ON FUNCTION public.set_staff_notification_access(uuid, text[]) IS
  'Set which categories of business notifications a staff member may see; the rules of staff edits; audited. carehub_20270225.';
REVOKE ALL ON FUNCTION public.set_staff_notification_access(uuid, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_staff_notification_access(uuid, text[]) TO authenticated, service_role;

-- ── Reading and marking the caller's own notifications ──────────────────────────────────────────────────────
-- The caller's view of one business: the owner (the business's own email, as the earlier policy), or one active
-- staff member of it with their granted categories.
CREATE OR REPLACE FUNCTION public.my_notifications(p_business_id uuid, p_limit integer DEFAULT 50)
RETURNS TABLE (id uuid, business_id uuid, staff_id uuid, is_owner boolean, kind text, title text, body text, link text,
               read_at timestamptz, created_at timestamptz, scope text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_me text := lower(btrim(coalesce(auth.email(), '')));
  v_owner boolean;
  v_staff uuid;
  v_cats text[];
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
BEGIN
  IF auth.uid() IS NULL OR v_me = '' OR p_business_id IS NULL
     OR p_business_id NOT IN (SELECT public.current_business_ids()) THEN
    RETURN;
  END IF;
  v_owner := EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id AND lower(b.email) = v_me);
  IF v_owner THEN
    RETURN QUERY
      SELECT n.id, n.business_id, n.staff_id, n.is_owner, n.kind, n.title, n.body, n.link, n.read_at, n.created_at, 'personal'::text
        FROM public.staff_notifications n
       WHERE n.business_id = p_business_id AND n.is_owner = true
       ORDER BY n.created_at DESC NULLS LAST, n.id
       LIMIT v_limit;
    RETURN;
  END IF;

  SELECT s.id, coalesce(a.categories, '{}') INTO v_staff, v_cats
    FROM public.staff s
    LEFT JOIN public.staff_notification_access a ON a.staff_id = s.id AND a.business_id = s.business_id
   WHERE s.business_id = p_business_id AND s.status = 'active' AND lower(s.email) = v_me
   LIMIT 1;
  IF v_staff IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT n.id, n.business_id, n.staff_id, n.is_owner, n.kind, n.title, n.body, n.link,
           CASE WHEN n.staff_id = v_staff THEN n.read_at ELSE r.read_at END,
           n.created_at,
           CASE WHEN n.staff_id = v_staff THEN 'personal' ELSE 'business' END
      FROM public.staff_notifications n
      LEFT JOIN public.staff_notification_reads r ON r.notification_id = n.id AND r.staff_id = v_staff
     WHERE n.business_id = p_business_id
       AND (n.staff_id = v_staff
            OR (n.is_owner = true AND public.notification_category(n.kind) = ANY (v_cats)))
     ORDER BY n.created_at DESC NULLS LAST, n.id
     LIMIT v_limit;
END $$;
COMMENT ON FUNCTION public.my_notifications(uuid, integer) IS
  'The caller''s notifications for one business with their own read state: the owner''s business rows, or a staff member''s personal rows plus business rows of granted categories. carehub_20270225.';
REVOKE ALL ON FUNCTION public.my_notifications(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_notifications(uuid, integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.mark_notifications_read(p_business_id uuid, p_ids uuid[] DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_me text := lower(btrim(coalesce(auth.email(), '')));
  v_staff uuid;
  v_cats text[];
  v_n integer := 0;
  v_more integer;
BEGIN
  IF auth.uid() IS NULL OR v_me = '' OR p_business_id IS NULL
     OR p_business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id AND lower(b.email) = v_me) THEN
    UPDATE public.staff_notifications n SET read_at = now()
     WHERE n.business_id = p_business_id AND n.is_owner = true AND n.read_at IS NULL
       AND (p_ids IS NULL OR n.id = ANY (p_ids));
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
  END IF;

  SELECT s.id, coalesce(a.categories, '{}') INTO v_staff, v_cats
    FROM public.staff s
    LEFT JOIN public.staff_notification_access a ON a.staff_id = s.id AND a.business_id = s.business_id
   WHERE s.business_id = p_business_id AND s.status = 'active' AND lower(s.email) = v_me
   LIMIT 1;
  IF v_staff IS NULL THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  -- Personal rows: their read_at. Business rows of a granted category: the staff member's own mark only.
  UPDATE public.staff_notifications n SET read_at = now()
   WHERE n.business_id = p_business_id AND n.staff_id = v_staff AND n.read_at IS NULL
     AND (p_ids IS NULL OR n.id = ANY (p_ids));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO public.staff_notification_reads (notification_id, staff_id)
  SELECT n.id, v_staff
    FROM public.staff_notifications n
   WHERE n.business_id = p_business_id AND n.is_owner = true
     AND public.notification_category(n.kind) = ANY (v_cats)
     AND (p_ids IS NULL OR n.id = ANY (p_ids))
  ON CONFLICT (notification_id, staff_id) DO NOTHING;
  GET DIAGNOSTICS v_more = ROW_COUNT;
  RETURN v_n + v_more;
END $$;
COMMENT ON FUNCTION public.mark_notifications_read(uuid, uuid[]) IS
  'Mark the caller''s notifications read (all, or the ids given): the owner''s business rows; a staff member''s personal rows, and their own mark on granted business rows. carehub_20270225.';
REVOKE ALL ON FUNCTION public.mark_notifications_read(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_notifications_read(uuid, uuid[]) TO authenticated, service_role;

-- ── End state ───────────────────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'staff_notifications') <> 4 THEN
    RAISE EXCEPTION 'staff_notifications should have exactly 4 policies after carehub_20270225';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'staff_notifications' AND cmd = 'ALL') THEN
    RAISE EXCEPTION 'staff_notifications still has a FOR ALL policy';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.staff_notifications'::regclass) THEN
    RAISE EXCEPTION 'RLS is off on staff_notifications';
  END IF;
END $$;

COMMIT;
