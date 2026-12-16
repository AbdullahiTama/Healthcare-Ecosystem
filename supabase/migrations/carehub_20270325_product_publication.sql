-- ─────────────────────────────────────────────────────────────────────────────
-- Product publication: one control, four states (CareFind, business website, both, neither).
-- 2026-12-15. Docs: docs/architecture/Product-Publication-and-Business-Websites.md
-- Status: NOT APPLIED. Tested on PGlite: apps/carefind/src/test/carehub-platform/productPublication.db.test.js
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM
--   A product reaches the public through its online-store listing (ecommerce_products, one row per business and
--   product, carrying the description, category, online price and the ordered images in ecommerce_product_images).
--   The only channel was the CareFind Shop: status = 'Active' put the listing live there. The platform programme adds
--   a second channel, the business's own website (carehub_20270326), and the business must decide per product where it
--   is published without uploading the product twice or keeping a second catalogue.
--
-- FIX
--   * The same listing row gains publish_website. Together with the existing status the row holds exactly four
--     publication states, read through product_publication_channels(status, publish_website):
--       'carefind' = status 'Active', not on the website        (every listing live before this migration)
--       'website'  = on the website only
--       'both'     = status 'Active' and on the website
--       'none'     = neither
--     status keeps its meaning for the CareFind Shop, so every CareFind read, policy and create_shop_order check is
--     unchanged (backward compatible: existing listings are 'carefind' or 'none').
--   * set_product_publication(listing, channels, reason) is the one way to change the state. It checks who may publish
--     (can_publish_products), that the store is approved, and, when a channel is switched on, that the listing is
--     complete (description of 10+ characters, a category, at least one image) and not restricted. Switching CareFind
--     off pauses the listing (status 'Paused'); switching it on re-activates it and lists the product on CareFind
--     (products.list_on_carefind), which the Shop's public product view requires.
--   * publish_website cannot be written directly by an API role (trigger): only the function changes it. status keeps
--     working through the old direct writes (older app builds) and is audited either way.
--   * product_publication_events is the audit trail: one row per change of the publication state, whatever made it
--     (the control, a direct status write, a platform restriction, hiding the product on CareFind Profile), with the
--     actor and reason. Append-only for every API role.
--   * Hiding a product on CareFind Profile (products.list_on_carefind = false) now also takes it off the CareFind Shop
--     (pauses an Active listing), so "not on CareFind" means the same thing on both screens.
--   * Nothing here touches stock, prices, images, sales or the product row's other columns. A publication change can
--     never delete a product, a listing, an image or an order.
--
-- PERMISSIONS
--   can_publish_products(business): the owner level (is_business_owner) or an active staff member whose custom role
--   grants canPublishProducts. Preset roles other than Owner do not publish. Platform admins restrict listings through
--   is_restricted (unchanged) rather than publishing for a business.
--
-- SECURITY IMPLICATIONS
--   * No read widens: the public read policy of ecommerce_products is unchanged (CareFind still sees only 'Active').
--     The website reads its catalogue through website_public_catalogue() (carehub_20270326), which returns only
--     website-published, unrestricted, non-prescription listings and never cost, supplier or stock-ledger data.
--   * set_product_publication is SECURITY DEFINER with a pinned search_path; EXECUTE for authenticated only. It refuses
--     a listing outside the caller's businesses. product_publication_events has SELECT for the business's members and
--     platform admins and no INSERT/UPDATE/DELETE for any API role.
--   * The audit trigger functions are revoked from every API role.
--
-- ROLLBACK
--   DROP TRIGGER trg_ecommerce_products_publication_audit ON public.ecommerce_products;
--   DROP TRIGGER trg_ecommerce_products_publication_guard ON public.ecommerce_products;
--   DROP TRIGGER trg_products_carefind_visibility_publication ON public.products;
--   DROP FUNCTION public.set_product_publication(uuid, text, text);
--   DROP FUNCTION public.can_publish_products(uuid);
--   DROP FUNCTION public.ecommerce_publication_audit(), public.ecommerce_publication_guard(),
--                 public.products_carefind_visibility_publication(), public.product_publication_channels(text, boolean);
--   DROP TABLE public.product_publication_events;
--   ALTER TABLE public.ecommerce_products DROP COLUMN publish_website, DROP COLUMN publication_changed_at,
--     DROP COLUMN publication_changed_by;   -- only after carehub_20270326 is rolled back (it reads publish_website)
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. The website channel on the existing listing row ──────────────────────────
ALTER TABLE public.ecommerce_products
  ADD COLUMN IF NOT EXISTS publish_website boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS publication_changed_at timestamptz,
  ADD COLUMN IF NOT EXISTS publication_changed_by uuid;

CREATE INDEX IF NOT EXISTS idx_ecommerce_products_website
  ON public.ecommerce_products (business_id) WHERE publish_website;

CREATE OR REPLACE FUNCTION public.product_publication_channels(p_status text, p_publish_website boolean)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN p_status = 'Active' AND COALESCE(p_publish_website, false) THEN 'both'
    WHEN p_status = 'Active' THEN 'carefind'
    WHEN COALESCE(p_publish_website, false) THEN 'website'
    ELSE 'none'
  END
$$;
COMMENT ON FUNCTION public.product_publication_channels(text, boolean) IS
  'The publication state of an online-store listing: carefind, website, both or none. carehub_20270325.';
GRANT EXECUTE ON FUNCTION public.product_publication_channels(text, boolean) TO anon, authenticated, service_role;

-- 2. Audit trail ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.product_publication_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  ecommerce_product_id uuid,
  product_id uuid,
  from_channels text NOT NULL CHECK (from_channels IN ('carefind', 'website', 'both', 'none')),
  to_channels text NOT NULL CHECK (to_channels IN ('carefind', 'website', 'both', 'none')),
  source text NOT NULL DEFAULT 'direct'
    CHECK (source IN ('publication_control', 'direct', 'carefind_profile', 'restriction', 'listing_created')),
  reason text CHECK (reason IS NULL OR char_length(reason) <= 500),
  actor_id uuid,
  actor_email text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_product_publication_events_business
  ON public.product_publication_events (business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_product_publication_events_listing
  ON public.product_publication_events (ecommerce_product_id, created_at DESC);

ALTER TABLE public.product_publication_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "product publication events: business members read" ON public.product_publication_events;
CREATE POLICY "product publication events: business members read" ON public.product_publication_events
  FOR SELECT TO authenticated
  USING (business_id IN (SELECT public.current_business_ids()) OR public.is_platform_admin());
REVOKE ALL ON public.product_publication_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.product_publication_events TO authenticated;
GRANT ALL ON public.product_publication_events TO service_role;

-- 3. Who may publish ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.can_publish_products(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_business_id IN (SELECT public.current_business_ids())
     AND (
       public.is_business_owner(p_business_id)
       OR EXISTS (
         SELECT 1
           FROM public.staff s
           JOIN public.roles r ON r.business_id = s.business_id AND r.name = s.role
          WHERE s.business_id = p_business_id
            AND s.status = 'active'
            AND lower(s.email) = lower(btrim(auth.email()))
            -- the switch when set; a custom role from before the switch keeps the Online Store access its menu gave it
            AND COALESCE((r.permissions ->> 'canPublishProducts')::boolean, COALESCE(r.permissions -> 'nav', '[]'::jsonb) ? 'ecommerce')
       )
     )
$$;
COMMENT ON FUNCTION public.can_publish_products(uuid) IS
  'The owner level, or an active staff member whose role grants canPublishProducts. carehub_20270325.';
REVOKE ALL ON FUNCTION public.can_publish_products(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_publish_products(uuid) TO authenticated, service_role;

-- 4. The audit and guard triggers ─────────────────────────────────────────────
-- The publication source of the current transaction, set by the function that is making the change.
CREATE OR REPLACE FUNCTION public.ecommerce_publication_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_from text;
  v_to text;
  v_source text := NULLIF(current_setting('carehub.publication_source', true), '');
  v_reason text := NULLIF(current_setting('carehub.publication_reason', true), '');
BEGIN
  v_to := public.product_publication_channels(NEW.status, NEW.publish_website);
  IF TG_OP = 'INSERT' THEN
    v_from := 'none';
    v_source := COALESCE(v_source, 'listing_created');
  ELSE
    v_from := public.product_publication_channels(OLD.status, OLD.publish_website);
    IF NEW.is_restricted AND NOT COALESCE(OLD.is_restricted, false) THEN v_source := COALESCE(v_source, 'restriction'); END IF;
  END IF;
  IF v_from IS DISTINCT FROM v_to THEN
    INSERT INTO public.product_publication_events
      (business_id, ecommerce_product_id, product_id, from_channels, to_channels, source, reason, actor_id, actor_email)
    VALUES (NEW.business_id, NEW.id, NEW.product_id, v_from, v_to, COALESCE(v_source, 'direct'), left(v_reason, 500),
            auth.uid(), auth.email());
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.ecommerce_publication_audit() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_ecommerce_products_publication_audit ON public.ecommerce_products;
CREATE TRIGGER trg_ecommerce_products_publication_audit
  AFTER INSERT OR UPDATE OF status, publish_website, is_restricted ON public.ecommerce_products
  FOR EACH ROW EXECUTE FUNCTION public.ecommerce_publication_audit();

-- publish_website belongs to set_product_publication: an API role (current_user authenticated/anon, i.e. a direct
-- PostgREST write) cannot set it. Functions owned by postgres run as postgres and pass.
CREATE OR REPLACE FUNCTION public.ecommerce_publication_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF TG_OP = 'INSERT' AND NEW.publish_website THEN
      RAISE EXCEPTION 'Use set_product_publication to publish a product on the business website' USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.publish_website IS DISTINCT FROM OLD.publish_website THEN
      RAISE EXCEPTION 'Use set_product_publication to publish a product on the business website' USING ERRCODE = '42501';
    END IF;
  END IF;
  -- a restricted listing leaves the website (CareFind already hides it: its reads and policy require is_restricted false)
  IF NEW.is_restricted THEN
    NEW.publish_website := false;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.ecommerce_publication_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_ecommerce_products_publication_guard ON public.ecommerce_products;
CREATE TRIGGER trg_ecommerce_products_publication_guard
  BEFORE INSERT OR UPDATE ON public.ecommerce_products
  FOR EACH ROW EXECUTE FUNCTION public.ecommerce_publication_guard();

-- Hiding a product on CareFind Profile takes it off the CareFind Shop too.
CREATE OR REPLACE FUNCTION public.products_carefind_visibility_publication()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.list_on_carefind IS FALSE AND OLD.list_on_carefind IS DISTINCT FROM false THEN
    PERFORM set_config('carehub.publication_source', 'carefind_profile', true);
    UPDATE public.ecommerce_products
       SET status = 'Paused', publication_changed_at = now(), publication_changed_by = auth.uid()
     WHERE product_id = NEW.id AND business_id = NEW.business_id AND status = 'Active';
    PERFORM set_config('carehub.publication_source', '', true);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.products_carefind_visibility_publication() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_products_carefind_visibility_publication ON public.products;
CREATE TRIGGER trg_products_carefind_visibility_publication
  AFTER UPDATE OF list_on_carefind ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.products_carefind_visibility_publication();

-- 5. The control ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_product_publication(p_listing_id uuid, p_channels text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  l public.ecommerce_products%ROWTYPE;
  v_channels text := lower(btrim(COALESCE(p_channels, '')));
  v_carefind boolean;
  v_website boolean;
  v_images integer;
  v_stock integer;
  v_rx boolean;
  v_warnings text[] := ARRAY[]::text[];
  v_new_status text;
BEGIN
  IF v_channels NOT IN ('carefind', 'website', 'both', 'none') THEN
    RAISE EXCEPTION 'Publication must be one of carefind, website, both or none' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO l FROM public.ecommerce_products WHERE id = p_listing_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Online store listing not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_publish_products(l.business_id) THEN
    RAISE EXCEPTION 'You are not allowed to publish products for this business' USING ERRCODE = '42501';
  END IF;

  v_carefind := v_channels IN ('carefind', 'both');
  v_website := v_channels IN ('website', 'both');

  IF v_carefind OR v_website THEN
    IF NOT public.is_ecommerce_vendor_approved(l.business_id) THEN
      RAISE EXCEPTION 'Apply for the online store before publishing products' USING ERRCODE = '42501';
    END IF;
    IF l.is_restricted THEN
      RAISE EXCEPTION 'This product is restricted and cannot be published' USING ERRCODE = '42501';
    END IF;
    IF l.description IS NULL OR char_length(btrim(l.description)) < 10 THEN
      RAISE EXCEPTION 'Add a description of at least 10 characters before publishing' USING ERRCODE = '23514';
    END IF;
    IF l.category IS NULL OR btrim(l.category) = '' THEN
      RAISE EXCEPTION 'Choose a category before publishing' USING ERRCODE = '23514';
    END IF;
    SELECT count(*) INTO v_images FROM public.ecommerce_product_images WHERE ecommerce_product_id = l.id;
    IF v_images = 0 THEN
      RAISE EXCEPTION 'Add at least one product image before publishing' USING ERRCODE = '23514';
    END IF;
    SELECT p.stock, public.is_rx_restricted(p.rx_status) INTO v_stock, v_rx
      FROM public.products p WHERE p.id = l.product_id AND p.business_id = l.business_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'The inventory product for this listing was not found' USING ERRCODE = 'P0002'; END IF;
    IF COALESCE(v_stock, 0) <= 0 THEN v_warnings := array_append(v_warnings, 'out_of_stock'); END IF;
    IF COALESCE(l.prescription_required, false) OR v_rx THEN v_warnings := array_append(v_warnings, 'prescription_hidden'); END IF;
  END IF;

  v_new_status := CASE
    WHEN v_carefind THEN 'Active'
    WHEN l.status = 'Active' THEN 'Paused'
    ELSE l.status
  END;

  PERFORM set_config('carehub.publication_source', 'publication_control', true);
  PERFORM set_config('carehub.publication_reason', COALESCE(left(btrim(p_reason), 500), ''), true);
  UPDATE public.ecommerce_products
     SET status = v_new_status,
         active_at = CASE WHEN v_carefind AND l.status <> 'Active' THEN now() ELSE active_at END,
         publish_website = v_website,
         publication_changed_at = now(),
         publication_changed_by = auth.uid(),
         updated_at = now()
   WHERE id = l.id;
  -- the CareFind Shop reads product details from the public carefind_products view, which lists only products shown on
  -- CareFind: publishing there lists the product on CareFind (the other direction is the trigger above)
  IF v_carefind THEN
    UPDATE public.products SET list_on_carefind = true
     WHERE id = l.product_id AND business_id = l.business_id AND list_on_carefind IS DISTINCT FROM true;
  END IF;
  PERFORM set_config('carehub.publication_source', '', true);
  PERFORM set_config('carehub.publication_reason', '', true);

  RETURN jsonb_build_object(
    'listing_id', l.id,
    'channels', public.product_publication_channels(v_new_status, v_website),
    'status', v_new_status,
    'publish_website', v_website,
    'warnings', to_jsonb(v_warnings)
  );
END;
$$;
COMMENT ON FUNCTION public.set_product_publication(uuid, text, text) IS
  'The one publication control: carefind, website, both or none for an online-store listing. Checks permission, approval and completeness; never touches stock, images or sales; audited. carehub_20270325.';
REVOKE ALL ON FUNCTION public.set_product_publication(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_product_publication(uuid, text, text) TO authenticated, service_role;
