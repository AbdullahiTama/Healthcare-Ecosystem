-- ============================================================================
-- Inventory and expiring-product notifications are two categories (Faizal Pharmacy feedback, feature 8)
-- Docs: docs/architecture/Staff-Notification-Permissions.md
--
-- STATUS: APPLIED 2026-12-31 (version 20261231194611) at the owner's request, after a rolled-back trial on live data. Live function bodies md5-match this file. Tested on PGlite (apps/carefind/src/test/staff-notifications/staffNotificationAccess.db.test.js). Apply after 20270457.
--
-- WHY (read live 2026-12-30)
-- One category held stock and expiry alerts together. The bell read the latest 50 rows of everything and counted unread
-- within those 50. Of 2,520 stock and expiry alerts, 674 repeated the same text for the same business on the same day:
-- the "once a day" rule is kept in each browser, so every device sends its own.
--
-- WHAT
-- * notification_category(): new category 'expiry' (product_expiring_soon, product_expired). Notices about stock moving
--   (stock_transfer_*, external_transfer_received) move from general to inventory. Rows are classified from their kind
--   when read, so existing notifications change category without being rewritten and keep their read state.
-- * Staff given 'inventory' are also given 'expiry', so nobody loses what they see today. Done on the first run only: an
--   owner may take it away afterwards. set_staff_notification_access and the CHECK accept 'expiry'.
-- * my_notification_feed(business, category, limit, offset), my_notification_counts(business) (unread per category over
--   ALL the caller's notifications) and mark_notification_category_read(business, category).
-- * A stock or expiry alert to the business that repeats one already sent that day (Lagos), word for word, is not stored.
-- * Two indexes. Expiry thresholds are unchanged (the app's 60 days).
--
-- SECURITY
-- The new functions answer only for the caller, with the rules of my_notifications / mark_notifications_read: the owner's
-- business rows, or a staff member's own rows plus granted categories, in a business of theirs. No policy changes.
-- Staff with 'inventory' can now also read the business's stock transfer notices.
--
-- EXISTING DATA: only staff_notification_access is updated. The repeats already stored are kept.
-- ROLLBACK: drop trigger staff_notifications_skip_repeat on staff_notifications; drop the four new functions and two
--   indexes; remove 'expiry' from staff_notification_access; restore the CHECK, notification_category and
--   set_staff_notification_access from carehub_20270225.
-- ============================================================================

BEGIN;

-- Keep in step with KIND_TO_CATEGORY in apps/carehub/src/lib/notificationCategories.js (a test compares them).
CREATE OR REPLACE FUNCTION public.notification_category(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE
    WHEN p_kind IN ('low_stock', 'out_of_stock', 'sales_velocity', 'stock_transfer_sent', 'stock_transfer_short', 'external_transfer_received') THEN 'inventory'
    WHEN p_kind IN ('product_expiring_soon', 'product_expired') THEN 'expiry'
    WHEN p_kind IN ('booking_created', 'booking_confirmed', 'booking_paid', 'booking_completed', 'booking_interest') THEN 'appointments'
    WHEN p_kind IN ('shop_order', 'shop_order_paid', 'shop_order_status') THEN 'orders'
    WHEN p_kind IN ('adr_case_routed', 'adr_routing_review_needed') THEN 'safety'
    WHEN p_kind IN ('contact_lead', 'review_created', 'facility_review') THEN 'social'
    ELSE 'general'
  END
$$;
COMMENT ON FUNCTION public.notification_category(text) IS
  'Category of a staff_notifications kind; the same mapping as lib/notificationCategories.js. carehub_20270225, carehub_20270458.';

DO $$
DECLARE v_def text; v_old text := '''inventory'', ''orders'', ''safety'''; v_new text := '''inventory'', ''expiry'', ''orders'', ''safety''';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.staff_notification_access'::regclass
                  AND conname = 'staff_notification_access_known_categories' AND pg_get_constraintdef(oid) LIKE '%expiry%') THEN
    ALTER TABLE public.staff_notification_access DROP CONSTRAINT IF EXISTS staff_notification_access_known_categories;
    ALTER TABLE public.staff_notification_access ADD CONSTRAINT staff_notification_access_known_categories
      CHECK (categories <@ ARRAY['inventory', 'expiry', 'appointments', 'orders', 'safety', 'social', 'general']::text[]);
    UPDATE public.staff_notification_access
       SET categories = (SELECT array_agg(c ORDER BY c) FROM unnest(categories || 'expiry'::text) c)
     WHERE 'inventory' = ANY (categories) AND NOT 'expiry' = ANY (categories);
  END IF;

  v_def := replace(pg_get_functiondef('public.set_staff_notification_access(uuid,text[])'::regprocedure), E'\r\n', E'\n');
  IF position('''expiry''' IN v_def) = 0 THEN
    IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
      RAISE EXCEPTION 'set_staff_notification_access is not the version this migration expects';
    END IF;
    EXECUTE replace(v_def, v_old, v_new);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS staff_notifications_business_latest_idx ON public.staff_notifications (business_id, created_at DESC) WHERE is_owner;
CREATE INDEX IF NOT EXISTS staff_notifications_staff_latest_idx ON public.staff_notifications (staff_id, created_at DESC) WHERE staff_id IS NOT NULL;

-- Everything the caller may see in one business, with their own read state. Internal: not callable through the API.
CREATE OR REPLACE FUNCTION public.notifications_of_caller(p_business_id uuid)
RETURNS TABLE (id uuid, business_id uuid, staff_id uuid, is_owner boolean, kind text, title text, body text, link text,
               read_at timestamptz, created_at timestamptz, scope text, category text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_me text := lower(btrim(coalesce(auth.email(), '')));
  v_staff uuid;
  v_cats text[];
BEGIN
  IF auth.uid() IS NULL OR v_me = '' OR p_business_id IS NULL
     OR p_business_id NOT IN (SELECT public.current_business_ids()) THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id AND lower(b.email) = v_me) THEN
    RETURN QUERY
      SELECT n.id, n.business_id, n.staff_id, n.is_owner, n.kind, n.title, n.body, n.link, n.read_at, n.created_at, 'personal'::text,
             public.notification_category(n.kind)
        FROM public.staff_notifications n WHERE n.business_id = p_business_id AND n.is_owner;
    RETURN;
  END IF;
  SELECT s.id, coalesce(a.categories, '{}') INTO v_staff, v_cats
    FROM public.staff s
    LEFT JOIN public.staff_notification_access a ON a.staff_id = s.id AND a.business_id = s.business_id
   WHERE s.business_id = p_business_id AND s.status = 'active' AND lower(s.email) = v_me
   LIMIT 1;
  IF v_staff IS NULL THEN RETURN; END IF;
  RETURN QUERY
    SELECT n.id, n.business_id, n.staff_id, n.is_owner, n.kind, n.title, n.body, n.link, n.read_at, n.created_at, 'personal'::text,
           public.notification_category(n.kind)
      FROM public.staff_notifications n WHERE n.staff_id = v_staff AND n.business_id = p_business_id
    UNION ALL
    SELECT n.id, n.business_id, n.staff_id, n.is_owner, n.kind, n.title, n.body, n.link, r.read_at, n.created_at, 'business'::text,
           public.notification_category(n.kind)
      FROM public.staff_notifications n
      LEFT JOIN public.staff_notification_reads r ON r.notification_id = n.id AND r.staff_id = v_staff
     WHERE n.business_id = p_business_id AND n.is_owner AND n.staff_id IS DISTINCT FROM v_staff
       AND public.notification_category(n.kind) = ANY (v_cats);
END $$;
REVOKE ALL ON FUNCTION public.notifications_of_caller(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.my_notification_feed(p_business_id uuid, p_category text DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS TABLE (id uuid, business_id uuid, staff_id uuid, is_owner boolean, kind text, title text, body text, link text,
               read_at timestamptz, created_at timestamptz, scope text, category text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT n.* FROM public.notifications_of_caller(p_business_id) n
   WHERE p_category IS NULL OR n.category = p_category
   ORDER BY n.created_at DESC NULLS LAST, n.id
   LIMIT least(greatest(coalesce(p_limit, 50), 1), 200) OFFSET greatest(coalesce(p_offset, 0), 0)
$$;
COMMENT ON FUNCTION public.my_notification_feed(uuid, text, integer, integer) IS
  'The caller''s notifications for one business, newest first, of one category or all, with their own read state. carehub_20270458.';

-- {"inventory": 3, "expiry": 1}: unread per category; a category with none is left out.
CREATE OR REPLACE FUNCTION public.my_notification_counts(p_business_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(jsonb_object_agg(category, n), '{}'::jsonb)
    FROM (SELECT category, count(*) n FROM public.notifications_of_caller(p_business_id) WHERE read_at IS NULL GROUP BY category) x
$$;
COMMENT ON FUNCTION public.my_notification_counts(uuid) IS 'The caller''s unread notifications for one business, per category. carehub_20270458.';

-- mark_notifications_read checks the caller and never changes a mark that is already there.
CREATE OR REPLACE FUNCTION public.mark_notification_category_read(p_business_id uuid, p_category text) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.mark_notifications_read(p_business_id,
    coalesce((SELECT array_agg(id) FROM public.notifications_of_caller(p_business_id) WHERE read_at IS NULL AND category = p_category), '{}'))
$$;
COMMENT ON FUNCTION public.mark_notification_category_read(uuid, text) IS 'Mark the caller''s notifications of one category read. carehub_20270458.';

REVOKE ALL ON FUNCTION public.my_notification_feed(uuid, text, integer, integer), public.my_notification_counts(uuid), public.mark_notification_category_read(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_notification_feed(uuid, text, integer, integer), public.my_notification_counts(uuid), public.mark_notification_category_read(uuid, text) TO authenticated, service_role;

-- A daily alert already sent today, word for word, is skipped. The insert still succeeds, so the sending page is unaffected.
CREATE OR REPLACE FUNCTION public.skip_repeated_stock_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_day timestamptz := date_trunc('day', now() AT TIME ZONE 'Africa/Lagos') AT TIME ZONE 'Africa/Lagos';
BEGIN
  -- Two devices at the same moment: the second waits for the first.
  PERFORM pg_advisory_xact_lock(hashtextextended('stock-alert:' || NEW.business_id::text || NEW.kind, 0));
  IF EXISTS (SELECT 1 FROM public.staff_notifications n
              WHERE n.business_id = NEW.business_id AND n.is_owner AND n.created_at >= v_day AND n.kind = NEW.kind
                AND n.title IS NOT DISTINCT FROM NEW.title AND n.body IS NOT DISTINCT FROM NEW.body) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.skip_repeated_stock_alert() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS staff_notifications_skip_repeat ON public.staff_notifications;
CREATE TRIGGER staff_notifications_skip_repeat BEFORE INSERT ON public.staff_notifications FOR EACH ROW
  WHEN (NEW.is_owner AND NEW.business_id IS NOT NULL AND NEW.kind IN ('low_stock', 'out_of_stock', 'product_expiring_soon', 'product_expired', 'sales_velocity'))
  EXECUTE FUNCTION public.skip_repeated_stock_alert();

COMMIT;
