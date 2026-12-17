-- carehub_20270336_website_commerce.sql
-- Status: APPLIED 2026-12-17 (version 20261217082233), owner's go-ahead. Applied text md5
--   2cf029bda3cbc9218a82530f13fa7008 (this file at f2d622e, before this status line changed). Apply after
--   carehub_20270335_business_websites.sql. (Was carehub_20270327; renumbered and reworked 2026-12-17 onto the live
--   publication model, product_publications, carehub_20270332.)
--   Before applying, production matched what 34-36 assume: set_product_publication's body was the capture's (md5
--   f7ad1128...), create_shop_order's was carefind_20270316's (78a9f383...), and no object 35/36 creates existed.
--   Probes after applying (each rolled back, run as the roles named):
--   * anon: CareFind listings visible 8 before and 8 after; business_websites, website_enquiries and
--     set_product_publication refused (42501); create_website_order not executable; an unknown site returns null.
--   * a signed-in stranger: save_website_draft refused ("not allowed to manage this business's website").
--   * a business owner: website publish succeeds, a repeat writes one audit row; as a CareFind customer an order for a
--     published listing passes the channel checks (stopped later by a deliberate price mismatch), is refused once the
--     listing is taken off CareFind ("not published on CareFind") and when it is Paused ("not active").
--   * grants: the 4 new tables have RLS and no client write grant; anon may execute only website_public_site,
--     _catalogue, _product, _reviews, website_resolve_host, submit_website_enquiry, website_cart_check and the
--     immutable website_slug_is_reserved; shop_create_order_core, website_catalogue_rows and website_log are not
--     executable by clients. Existing orders (55) read source_channel 'carefind'. Advisors: no new ERROR; WARN
--     0028/0029 list the intended public and signed-in RPCs.
--
-- WHAT
--   Ordering from a business website (Part B, Stage 3) on the existing CareFind shop order aggregate, and the permission
--   for managing online orders.
--   1. shop_orders.source_channel ('carefind' | 'business_website') and shop_orders.website_id: where an order came from.
--      Existing orders are 'carefind'. Set only by the server when the order is created; never changed afterwards.
--   2. shop_create_order_core(channel, website, ...): the one order-creation implementation (the body of create_shop_order
--      as live, carefind_20270316: carehub_20261225 plus the A112 hidden-price refusal for CareFind orders; unchanged except
--      for the channel rules and the two new columns). Not callable by clients.
--        * create_shop_order(...)          same 20-argument signature and grants → core('carefind', NULL, ...): unchanged.
--        * create_website_order(slug, ...) → core('business_website', <published site>, ...).
--      Per-line eligibility by channel, from product_publications (the single authority, carehub_20270332) and the
--      listing's lifecycle status, which applies to every channel:
--        carefind          the listing is Active and its 'carefind' row is published. The published row is new here:
--                          the live create_shop_order checked status only, so a listing unpublished from CareFind (hidden
--                          by the live read policy) could still be ordered by calling the RPC with its id. At
--                          2026-12-17 every Active listing has a published carefind row (13 of 13), so no order that
--                          works today is refused;
--        business_website  the listing is Active, its 'website' row is published, it is unrestricted, not
--                          prescription-required and the product is not prescription-only/controlled (the website
--                          catalogue's own rules, carehub_20270335), on THIS site's business.
--      Everything else is shared: idempotency on payment_reference, the caller must be the customer, vendor approval,
--      server-side price, stock reservation through the stock ledger (shop_take_stock), server-computed segment,
--      commission, fulfilment and delivery, the pending shop_payments row, the customer notification. Payment then runs
--      through the existing intents, settlement engine, webhook, refunds and wallet ledger: there is no second wallet and
--      no second payment path. Fees and settlement rules are the same for both channels (owner decision; documented).
--   3. website_cart_check(slug, listing ids): current price and orderable quantity for a site's cart, so checkout can
--      refuse stale prices and quantities before it creates an order (the order RPC checks again under row locks).
--   4. commerce_can_manage_orders(business): the owner level, a role granting canManageCommerceOrders, or a custom role
--      created before that switch existed that already had the Online Store in its menu (unchanged access for them).
--      A trigger on shop_orders refuses a status change made by a member of the vendor business without it, so every
--      vendor path (update_shop_order_status, quote_shop_order_delivery, ...) is covered without redefining them.
--   5. A guard keeps source_channel/website_id server-set and immutable.
--
-- WHY
--   Website orders must be first-class CareHub orders (one order list, one fulfilment flow, one ledger) while recording
--   which channel sold them, and the CareFind-only listings must not become purchasable through a website (or the
--   reverse) by calling the other RPC.
--
-- SECURITY
--   Client payment success is never trusted (unchanged: settlement verifies with Paystack and checks amount, currency,
--   customer and order). The order core is REVOKEd from API roles; the two entry points check the caller is the customer.
--   A website order is accepted only for a PUBLISHED site whose business is the order's vendor. Staff without the
--   commerce-orders permission cannot move orders; customers' own actions (cancel, confirm receipt) are unaffected.
--
-- ROLLBACK
--   Recreate create_shop_order from carefind_20270316_booking_credit_status_and_checkout_price_setting.sql (the live body);
--   DROP FUNCTION create_website_order,
--   shop_create_order_core, website_cart_check, commerce_can_manage_orders; DROP TRIGGER shop_orders_channel_guard,
--   shop_orders_vendor_permission; the two columns may stay (inert) or be dropped after confirming no website orders exist.

-- 1. Channel columns ───────────────────────────────────────────────────────────
ALTER TABLE public.shop_orders ADD COLUMN IF NOT EXISTS source_channel text NOT NULL DEFAULT 'carefind';
ALTER TABLE public.shop_orders ADD COLUMN IF NOT EXISTS website_id uuid REFERENCES public.business_websites(id) ON DELETE SET NULL;
DO $$ BEGIN
  ALTER TABLE public.shop_orders ADD CONSTRAINT shop_orders_source_channel_check CHECK (source_channel IN ('carefind', 'business_website'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.shop_orders ADD CONSTRAINT shop_orders_carefind_has_no_website CHECK (source_channel = 'business_website' OR website_id IS NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS idx_shop_orders_vendor_channel ON public.shop_orders (vendor_business_id, source_channel, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_orders_website ON public.shop_orders (website_id, created_at DESC) WHERE website_id IS NOT NULL;
COMMENT ON COLUMN public.shop_orders.source_channel IS 'Where the order was placed: carefind (CareFind Shop) or business_website. Server-set, immutable.';

CREATE OR REPLACE FUNCTION public.shop_orders_channel_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- only the order functions (SECURITY DEFINER, running as their owner) may record a channel other than the default
    IF current_user IN ('authenticated', 'anon') AND (NEW.source_channel <> 'carefind' OR NEW.website_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Orders are created through the order functions' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.source_channel IS DISTINCT FROM OLD.source_channel OR NEW.website_id IS DISTINCT FROM OLD.website_id THEN
    -- website_id may only be cleared by the ON DELETE SET NULL of a removed website, never re-pointed
    IF NOT (NEW.website_id IS NULL AND NEW.source_channel = OLD.source_channel) THEN
      RAISE EXCEPTION 'An order''s channel cannot be changed' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS shop_orders_channel_guard ON public.shop_orders;
CREATE TRIGGER shop_orders_channel_guard BEFORE INSERT OR UPDATE OF source_channel, website_id ON public.shop_orders
  FOR EACH ROW EXECUTE FUNCTION public.shop_orders_channel_guard();

-- 2. The order core and its two entry points ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.shop_create_order_core(
  p_channel text, p_website_id uuid,
  p_customer_id uuid, p_vendor_business_id uuid, p_items jsonb, p_subtotal_kobo integer, p_commission_kobo integer,
  p_fulfilment_kobo integer, p_delivery_kobo integer, p_total_kobo integer, p_delivery_address text, p_delivery_city text,
  p_delivery_state text, p_delivery_phone text, p_delivery_email text, p_delivery_instructions text,
  p_delivery_preference text, p_distance_km numeric, p_is_approved_city boolean, p_customer_name text,
  p_payment_reference text, p_pickup_station_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order_id uuid; v_order_ref text; v_item jsonb; v_ecom_id uuid;
  v_product_id uuid; v_qty int; v_ecom_price int; v_prod_price numeric;
  v_stock int; v_prod_name text; v_expected_price int; v_unit_price int;
  v_line_total int; v_existing uuid; v_ecom_status text; v_ecom_restricted boolean;
  v_ecom_business uuid; v_status text;
  v_subtotal_calc integer := 0; v_segment text; v_total_qty integer := 0;
  v_item_types text[]; v_commission_calc integer; v_fulfilment_calc integer;
  v_delivery_calc integer; v_total_calc integer;
  v_item_id uuid;
  v_rx_required boolean; v_rx_status text;
BEGIN
  IF p_channel NOT IN ('carefind', 'business_website') THEN RAISE EXCEPTION 'Unknown order channel' USING ERRCODE = '22023'; END IF;
  IF (p_channel = 'business_website') <> (p_website_id IS NOT NULL) THEN RAISE EXCEPTION 'Website orders need their website' USING ERRCODE = '22023'; END IF;
  IF p_payment_reference IS NOT NULL THEN
    SELECT id INTO v_existing FROM shop_orders WHERE payment_reference = p_payment_reference;
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;
  IF p_customer_id IS DISTINCT FROM auth.uid() AND NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE='42501';
  END IF;
  IF NOT is_ecommerce_vendor_approved(p_vendor_business_id) THEN
    RAISE EXCEPTION 'Vendor not approved' USING ERRCODE='42501';
  END IF;
  -- A112 (carefind_20270316, live): with "Show product prices on CareFind" (businesses.show_prices) off, nothing of the
  -- seller's can be bought on CareFind, including an item already in a cart. The setting is CareFind's (carefind_20270208);
  -- a business website sells only what the business published to it (its 'website' row), so it does not apply there
  -- (owner decision 2026-12-16).
  IF p_channel = 'carefind' AND EXISTS (SELECT 1 FROM businesses WHERE id = p_vendor_business_id AND show_prices = false) THEN
    RAISE EXCEPTION 'SELLER_PRICES_HIDDEN: this seller does not sell online at a shown price' USING ERRCODE='P0001';
  END IF;
  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN RAISE EXCEPTION 'Cart is empty'; END IF;
  IF p_pickup_station_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM shop_pickup_stations WHERE id = p_pickup_station_id AND is_active
  ) THEN RAISE EXCEPTION 'Invalid pickup station'; END IF;

  SELECT array_agg(COALESCE(LOWER(p.sale_type), 'retail')) INTO v_item_types
  FROM jsonb_array_elements(p_items) elem
  JOIN ecommerce_products ep ON ep.id = (elem->>'ecommerce_product_id')::uuid
  JOIN products p ON p.id = ep.product_id;
  IF v_item_types @> ARRAY['distributor'] THEN v_segment := 'distributor';
  ELSIF v_item_types @> ARRAY['wholesale'] THEN v_segment := 'wholesale';
  ELSE v_segment := 'retail'; END IF;
  SELECT COALESCE(SUM((elem->>'quantity')::int), 0) INTO v_total_qty
  FROM jsonb_array_elements(p_items) elem;
  IF v_segment = 'retail' AND v_total_qty >= 100 THEN v_segment := 'distributor';
  ELSIF v_segment = 'retail' AND v_total_qty >= 10 THEN v_segment := 'wholesale'; END IF;

  v_order_ref := generate_shop_order_ref();
  -- only HOME delivery outside the approved cities waits for a quote; a pickup order has nothing to deliver
  v_status := CASE WHEN p_is_approved_city = false AND p_delivery_preference = 'home' THEN 'delivery_quote_pending' ELSE 'pending_payment' END;

  BEGIN
    INSERT INTO shop_orders (order_ref, customer_id, vendor_business_id, status, payment_status,
      subtotal_kobo, commission_kobo, fulfilment_kobo, delivery_kobo, total_kobo,
      delivery_address, delivery_city, delivery_state, delivery_phone, delivery_email,
      delivery_instructions, delivery_preference, distance_km, is_approved_city,
      customer_name, payment_reference, pickup_station_id, segment, source_channel, website_id)
    VALUES (v_order_ref, p_customer_id, p_vendor_business_id, v_status, 'pending',
      p_subtotal_kobo, p_commission_kobo, p_fulfilment_kobo, p_delivery_kobo, p_total_kobo,
      p_delivery_address, p_delivery_city, p_delivery_state, p_delivery_phone, p_delivery_email,
      p_delivery_instructions, p_delivery_preference, p_distance_km, p_is_approved_city,
      p_customer_name, p_payment_reference, p_pickup_station_id, v_segment, p_channel, p_website_id)
    RETURNING id INTO v_order_id;
  EXCEPTION WHEN unique_violation THEN
    IF p_payment_reference IS NOT NULL THEN
      SELECT id INTO v_existing FROM shop_orders WHERE payment_reference = p_payment_reference;
      IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
    END IF;
    v_order_ref := 'CF-' || lpad((floor(random()*900000)::int + 100000)::text, 6, '0');
    INSERT INTO shop_orders (order_ref, customer_id, vendor_business_id, status, payment_status,
      subtotal_kobo, commission_kobo, fulfilment_kobo, delivery_kobo, total_kobo,
      delivery_address, delivery_city, delivery_state, delivery_phone, delivery_email,
      delivery_instructions, delivery_preference, distance_km, is_approved_city,
      customer_name, payment_reference, pickup_station_id, segment, source_channel, website_id)
    VALUES (v_order_ref, p_customer_id, p_vendor_business_id, v_status, 'pending',
      p_subtotal_kobo, p_commission_kobo, p_fulfilment_kobo, p_delivery_kobo, p_total_kobo,
      p_delivery_address, p_delivery_city, p_delivery_state, p_delivery_phone, p_delivery_email,
      p_delivery_instructions, p_delivery_preference, p_distance_km, p_is_approved_city,
      p_customer_name, p_payment_reference, p_pickup_station_id, v_segment, p_channel, p_website_id)
    RETURNING id INTO v_order_id;
  END;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_ecom_id := (v_item->>'ecommerce_product_id')::uuid;
    v_qty := (v_item->>'quantity')::int;
    IF v_qty IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'Invalid quantity %', v_qty; END IF;
    SELECT business_id, product_id, status, is_restricted, ecommerce_price_kobo, COALESCE(prescription_required, false)
    INTO v_ecom_business, v_product_id, v_ecom_status, v_ecom_restricted, v_ecom_price, v_rx_required
    FROM ecommerce_products WHERE id = v_ecom_id FOR UPDATE;
    IF v_product_id IS NULL THEN RAISE EXCEPTION 'E-commerce product not found %', v_ecom_id; END IF;
    IF v_ecom_business != p_vendor_business_id THEN RAISE EXCEPTION 'Product % does not belong to vendor', v_ecom_id; END IF;
    IF v_ecom_restricted THEN RAISE EXCEPTION 'Product % is restricted', v_ecom_id; END IF;
    -- Lifecycle (status) applies to every channel; publication is per channel, in product_publications.
    IF p_channel = 'carefind' THEN
      IF v_ecom_status != 'Active' THEN RAISE EXCEPTION 'Product % is not active', v_ecom_id; END IF;
      IF NOT EXISTS (SELECT 1 FROM product_publications pp
                      WHERE pp.ecommerce_product_id = v_ecom_id AND pp.business_id = v_ecom_business
                        AND pp.channel = 'carefind' AND pp.is_published) THEN
        RAISE EXCEPTION 'Product % is not published on CareFind', v_ecom_id USING ERRCODE = '42501';
      END IF;
    ELSE
      IF v_ecom_status != 'Active' OR v_rx_required
         OR NOT EXISTS (SELECT 1 FROM product_publications pp
                         WHERE pp.ecommerce_product_id = v_ecom_id AND pp.business_id = v_ecom_business
                           AND pp.channel = 'website' AND pp.is_published) THEN
        RAISE EXCEPTION 'Product % is not available on this website', v_ecom_id USING ERRCODE = '42501';
      END IF;
    END IF;
    SELECT name, price, stock, rx_status INTO v_prod_name, v_prod_price, v_stock, v_rx_status
    FROM products WHERE id = v_product_id FOR UPDATE;
    IF v_prod_name IS NULL THEN RAISE EXCEPTION 'Inventory product not found for ecom %', v_ecom_id; END IF;
    IF p_channel = 'business_website' AND public.is_rx_restricted(v_rx_status) THEN
      RAISE EXCEPTION 'Product % is not available on this website', v_ecom_id USING ERRCODE = '42501';
    END IF;
    IF v_stock < v_qty THEN RAISE EXCEPTION 'Insufficient stock for %: have %, need %', v_prod_name, v_stock, v_qty; END IF;
    v_expected_price := COALESCE(v_ecom_price, (v_prod_price * 100)::int);
    v_unit_price := (v_item->>'unit_price_kobo')::int;
    IF v_unit_price IS NULL THEN v_unit_price := v_expected_price; END IF;
    IF v_unit_price != v_expected_price THEN
      RAISE EXCEPTION 'Price mismatch for %: expected %, got %', v_prod_name, v_expected_price, v_unit_price USING ERRCODE='P0001';
    END IF;
    v_line_total := v_unit_price * v_qty;
    v_subtotal_calc := v_subtotal_calc + v_line_total;
    INSERT INTO shop_order_items (order_id, ecommerce_product_id, product_id, product_name, quantity, unit_price_kobo, line_total_kobo)
    VALUES (v_order_id, v_ecom_id, v_product_id, v_prod_name, v_qty, v_unit_price, v_line_total)
    RETURNING id INTO v_item_id;
    -- through the stock ledger (carehub_20261225_shop_order_stock_ledger): the same stock POS and transfers use
    PERFORM public.shop_take_stock(p_vendor_business_id, v_product_id, v_qty, v_order_id, v_item_id, v_order_ref, v_prod_name);
  END LOOP;

  v_commission_calc := public.calculate_shop_commission(v_segment, v_subtotal_calc);
  v_fulfilment_calc := public.calculate_shop_fulfilment_fee(v_segment, v_subtotal_calc, v_total_qty);
  v_delivery_calc := public.calculate_shop_delivery_fee(p_distance_km, p_delivery_preference);
  v_total_calc := v_subtotal_calc + v_fulfilment_calc + v_delivery_calc;

  IF p_subtotal_kobo IS DISTINCT FROM v_subtotal_calc THEN
    RAISE EXCEPTION 'Subtotal mismatch: expected %, got %', v_subtotal_calc, p_subtotal_kobo USING ERRCODE='P0002';
  END IF;
  IF p_commission_kobo != v_commission_calc THEN
    RAISE EXCEPTION 'Commission mismatch: expected %, got %', v_commission_calc, p_commission_kobo USING ERRCODE='P0002';
  END IF;
  IF p_fulfilment_kobo != v_fulfilment_calc THEN
    RAISE EXCEPTION 'Fulfilment fee mismatch: expected %, got %', v_fulfilment_calc, p_fulfilment_kobo USING ERRCODE='P0002';
  END IF;
  IF abs(p_delivery_kobo - v_delivery_calc) > (v_delivery_calc * 0.05)::int + 1 THEN
    RAISE EXCEPTION 'Delivery fee mismatch: expected ~%, got %', v_delivery_calc, p_delivery_kobo USING ERRCODE='P0002';
  END IF;
  IF abs(p_total_kobo - v_total_calc) > 2 THEN
    RAISE EXCEPTION 'Order total mismatch: expected %, got %', v_total_calc, p_total_kobo USING ERRCODE='P0002';
  END IF;

  INSERT INTO shop_order_status_history (order_id, from_status, to_status, changed_by, note)
  VALUES (v_order_id, null, v_status, p_customer_id, CASE WHEN p_channel = 'business_website' THEN 'Order created on the business website' ELSE 'Order created' END);
  INSERT INTO shop_payments (order_id, payment_reference, amount_kobo, status, gateway)
  VALUES (v_order_id, COALESCE(p_payment_reference, 'pay_' || v_order_ref), p_total_kobo, 'pending', 'paystack');

  -- Pay at Pickup is paused: every order is paid online and the vendor is told when it is paid (settlement effects)
  INSERT INTO notifications (recipient_id, type, message, link)
  VALUES (p_customer_id, 'shop_order_pending',
    CASE WHEN v_status = 'delivery_quote_pending'
      THEN 'Order '||v_order_ref||' received — the seller will quote delivery, then you can pay'
      ELSE 'Order '||v_order_ref||' created — complete payment to confirm' END,
    '/orders/'||v_order_id::text);
  RETURN v_order_id;
END;
$$;
REVOKE ALL ON FUNCTION public.shop_create_order_core(text, uuid, uuid, uuid, jsonb, integer, integer, integer, integer, integer, text, text, text, text, text, text, text, numeric, boolean, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shop_create_order_core(text, uuid, uuid, uuid, jsonb, integer, integer, integer, integer, integer, text, text, text, text, text, text, text, numeric, boolean, text, text, uuid) TO service_role;

-- CareFind Shop: the same signature and grants as before, now through the core.
CREATE OR REPLACE FUNCTION public.create_shop_order(p_customer_id uuid, p_vendor_business_id uuid, p_items jsonb, p_subtotal_kobo integer, p_commission_kobo integer, p_fulfilment_kobo integer, p_delivery_kobo integer, p_total_kobo integer, p_delivery_address text, p_delivery_city text, p_delivery_state text, p_delivery_phone text, p_delivery_email text, p_delivery_instructions text, p_delivery_preference text, p_distance_km numeric, p_is_approved_city boolean, p_customer_name text, p_payment_reference text, p_pickup_station_id uuid DEFAULT NULL::uuid)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.shop_create_order_core('carefind', NULL, p_customer_id, p_vendor_business_id, p_items, p_subtotal_kobo, p_commission_kobo,
    p_fulfilment_kobo, p_delivery_kobo, p_total_kobo, p_delivery_address, p_delivery_city, p_delivery_state, p_delivery_phone,
    p_delivery_email, p_delivery_instructions, p_delivery_preference, p_distance_km, p_is_approved_city, p_customer_name,
    p_payment_reference, p_pickup_station_id)
$$;
REVOKE ALL ON FUNCTION public.create_shop_order(uuid,uuid,jsonb,integer,integer,integer,integer,integer,text,text,text,text,text,text,text,numeric,boolean,text,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_shop_order(uuid,uuid,jsonb,integer,integer,integer,integer,integer,text,text,text,text,text,text,text,numeric,boolean,text,text,uuid) TO authenticated, service_role;

-- A business website: only for a published site, and only for that site's business.
CREATE OR REPLACE FUNCTION public.create_website_order(p_website_slug text, p_customer_id uuid, p_vendor_business_id uuid, p_items jsonb, p_subtotal_kobo integer, p_commission_kobo integer, p_fulfilment_kobo integer, p_delivery_kobo integer, p_total_kobo integer, p_delivery_address text, p_delivery_city text, p_delivery_state text, p_delivery_phone text, p_delivery_email text, p_delivery_instructions text, p_delivery_preference text, p_distance_km numeric, p_is_approved_city boolean, p_customer_name text, p_payment_reference text, p_pickup_station_id uuid DEFAULT NULL::uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  w public.business_websites%ROWTYPE;
BEGIN
  SELECT * INTO w FROM public.business_websites WHERE slug = lower(btrim(COALESCE(p_website_slug, ''))) AND status = 'published';
  IF NOT FOUND THEN RAISE EXCEPTION 'This website is not available' USING ERRCODE = 'P0002'; END IF;
  IF w.business_id IS DISTINCT FROM p_vendor_business_id THEN
    RAISE EXCEPTION 'These products are not sold on this website' USING ERRCODE = '42501';
  END IF;
  RETURN public.shop_create_order_core('business_website', w.id, p_customer_id, p_vendor_business_id, p_items, p_subtotal_kobo,
    p_commission_kobo, p_fulfilment_kobo, p_delivery_kobo, p_total_kobo, p_delivery_address, p_delivery_city, p_delivery_state,
    p_delivery_phone, p_delivery_email, p_delivery_instructions, p_delivery_preference, p_distance_km, p_is_approved_city,
    p_customer_name, p_payment_reference, p_pickup_station_id);
END;
$$;
REVOKE ALL ON FUNCTION public.create_website_order(text,uuid,uuid,jsonb,integer,integer,integer,integer,integer,text,text,text,text,text,text,text,numeric,boolean,text,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_website_order(text,uuid,uuid,jsonb,integer,integer,integer,integer,integer,text,text,text,text,text,text,text,numeric,boolean,text,text,uuid) TO authenticated, service_role;

-- 3. Cart check for a site ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.website_cart_check(p_slug text, p_listing_ids uuid[])
RETURNS TABLE (listing_id uuid, name text, price_kobo integer, available integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT r.listing_id, r.name, r.price_kobo, r.max_order_qty
    FROM public.business_websites w, public.website_catalogue_rows(w.business_id) r
   WHERE w.slug = lower(btrim(p_slug)) AND w.status = 'published'
     AND r.listing_id = ANY (COALESCE(p_listing_ids, ARRAY[]::uuid[]))
$$;
REVOKE ALL ON FUNCTION public.website_cart_check(text, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.website_cart_check(text, uuid[]) TO anon, authenticated, service_role;

-- 4. Who may manage online orders ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.commerce_can_manage_orders(p_business_id uuid)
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
            -- the switch when set; a role from before the switch keeps its Online Store access
            AND COALESCE((r.permissions ->> 'canManageCommerceOrders')::boolean, COALESCE(r.permissions -> 'nav', '[]'::jsonb) ? 'ecommerce')
       )
     )
$$;
REVOKE ALL ON FUNCTION public.commerce_can_manage_orders(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.commerce_can_manage_orders(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.shop_orders_vendor_permission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  -- the scheduler, settlement (service role), platform admins and the order's own customer act as before
  IF auth.uid() IS NULL OR COALESCE(auth.role(), '') = 'service_role' OR public.is_platform_admin() OR NEW.customer_id = auth.uid() THEN
    RETURN NEW;
  END IF;
  IF NEW.vendor_business_id IN (SELECT public.current_business_ids()) AND NOT public.commerce_can_manage_orders(NEW.vendor_business_id) THEN
    RAISE EXCEPTION 'You are not allowed to manage online orders for this business' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS shop_orders_vendor_permission ON public.shop_orders;
CREATE TRIGGER shop_orders_vendor_permission BEFORE UPDATE OF status ON public.shop_orders
  FOR EACH ROW EXECUTE FUNCTION public.shop_orders_vendor_permission();
