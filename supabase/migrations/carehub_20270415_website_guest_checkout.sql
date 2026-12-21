-- carehub_20270415_website_guest_checkout.sql
-- Status: APPLIED to production 2026-12-21 with the owner's go-ahead (version 20261221221614; pre-apply checks passed,
--   function bodies verified against this file). Applied after carehub_20270414_website_catalogue_query.sql (and after
--   carehub_20270336_website_commerce.sql, which is live). Before applying, check that production still matches what this
--   file assumes, and stop if it does not:
--   * md5(prosrc) of shop_create_order_core = 497e0c23beb943e3f8de590f5c204aad (20270336 as applied; read 2026-12-21);
--   * enqueue_shop_order_status_email is the body redefined in section 6 without order_path (read 2026-12-21);
--   * no notification has a NULL recipient_id (0 on 2026-12-21);
--   * email_event_catalog carefind/order_status_update has the payload_schema extended in section 6, without order_path.
--
-- WHAT
--   Guest checkout for business websites (website builder, Phase 4): a customer buys from a published business website
--   with a name, email and phone, without a CareFind account, and pays once through the existing Paystack shop-order
--   payment (payment intents, settlement engine, webhook, refunds). There is no second order system and no second payment
--   path.
--   1. shop_orders.customer_id becomes nullable, for business-website orders only (CHECK). Every other order keeps its
--      customer.
--   2. shop_order_guest_access: the guest's handle on their order. A random reference (WO-<20 hex>, about 80 bits) plus
--      the email it was placed with opens the order's page; the reference alone opens nothing. RLS on, no client grants:
--      only the server (service_role) reads it.
--   3. shop_order_segment(items): the order segment (retail / wholesale / distributor) that shop_create_order_core
--      computed inline, now one function used by the core and by the guest entry point, so the fees the guest entry
--      point computes are by construction the fees the core checks.
--   4. shop_create_order_core: unchanged except that (a) a NULL customer is accepted only for a business-website order
--      created by the server (service_role), (b) the in-app notification is written only when there is a customer, and
--      (c) the segment comes from shop_order_segment (the same code, moved). Generated from 20270336's text by exact
--      replacement; create_shop_order and create_website_order are not touched.
--   5. create_website_guest_order(slug, items, customer, fulfilment, idempotency_key) — service_role only. The server
--      prices the cart from the site's own catalogue (website_catalogue_rows: published to the website, Active, not
--      restricted, not prescription-only), computes segment, fees and total with the live fee functions, validates the
--      buyer's details and creates the order through the core, which re-checks everything under row locks and reserves
--      stock through the stock ledger. The client sends listing ids and quantities only: no price, fee or total.
--      Fulfilment:
--        pickup  collect from the business: payable at once (status pending_payment);
--        home    delivery to an address: the seller quotes delivery first (status delivery_quote_pending, delivery 0),
--                because the delivery fee depends on a distance the server cannot verify from a typed address. The seller
--                quotes it in CareHub (quote_shop_order_delivery, unchanged); the guest then pays from the order page.
--      Idempotent on the client's key: a double submit returns the same order. Rate limited per email and per site.
--   6. website_guest_order(reference, email) — service_role only: the guest's order page (items, totals, statuses,
--      fulfilment) when the email matches; NULL otherwise, so a wrong email and an unknown reference look the same.
--   7. A notification with no recipient is not stored (trigger): guest orders have no CareFind inbox, and the live
--      functions that notify the customer on expiry, quote, cancellation, settlement and refund
--      (expire_unpaid_shop_orders, quote_shop_order_delivery, cancel_shop_order, _settle_shop_order, settle_refund,
--      cleanup_pending_shop_orders) would otherwise write rows nobody can read. Those functions are not redefined.
--   8. Status emails for a guest order link to the guest's order page on the website (order_path) instead of CareFind's
--      signed-in /orders page. The status email event (carefind/order_status_update) is DISABLED in production
--      (email_event_catalog.enabled = false on 2026-12-21): this migration does not enable it; it only makes the link
--      right for when operations do.
--
-- WHY
--   The website builder's checkout required a CareFind sign-in (create_website_order is the caller's own order). A
--   business website must take a one-time purchase from anyone, while price, stock, prescription rules and payment
--   verification stay on the server.
--
-- SECURITY
--   * Guest orders are created only by the server. Clients cannot execute create_website_guest_order, website_guest_order,
--     shop_order_segment or the core, and cannot read shop_order_guest_access.
--   * Prices come from the database. A listing that is not on THIS site's catalogue (another business, CareFind-only,
--     paused, restricted, prescription-only) is refused; the core refuses it again.
--   * Payment: unchanged. The order is paid only when the settlement engine has verified with Paystack that the reference
--     succeeded for the intent's exact amount and currency, for this order (_settle_shop_order compares the intent's
--     customer with the order's: NULL with NULL for a guest). The return URL never marks anything paid.
--   * The guest's reference is random and is not the order_ref (CF-123456, guessable); with it, the email is still
--     required.
--   * Customer RLS (customer_id = auth.uid()) can never match a NULL customer: a guest order is visible only to its
--     vendor (and platform admins), as before.
--
-- ROLLBACK
--   Refuse new guest orders first: REVOKE EXECUTE ON create_website_guest_order FROM service_role. Then, if no guest order
--   exists (SELECT count(*) FROM shop_orders WHERE customer_id IS NULL), restore 20270336's shop_create_order_core and the
--   section 6 bodies, DROP the new functions, trigger and table, and SET NOT NULL on shop_orders.customer_id. With guest
--   orders present, keep the column nullable and the table: they are those orders' only record of their buyer access.

-- 1. A business-website order may have no account ─────────────────────────────
ALTER TABLE public.shop_orders ALTER COLUMN customer_id DROP NOT NULL;
DO $$ BEGIN
  ALTER TABLE public.shop_orders ADD CONSTRAINT shop_orders_guest_only_on_websites
    CHECK (customer_id IS NOT NULL OR source_channel = 'business_website');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 2. The guest's access to their order ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.shop_order_guest_access (
  order_id uuid PRIMARY KEY REFERENCES public.shop_orders(id) ON DELETE CASCADE,
  website_id uuid REFERENCES public.business_websites(id) ON DELETE SET NULL,
  reference text NOT NULL UNIQUE CHECK (reference ~ '^WO-[A-F0-9]{20}$'),
  email text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_shop_order_guest_access_rate ON public.shop_order_guest_access (website_id, lower(email), created_at DESC);
ALTER TABLE public.shop_order_guest_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shop_order_guest_access FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.shop_order_guest_access TO service_role;
COMMENT ON TABLE public.shop_order_guest_access IS
  'A business website guest order''s buyer access: random reference + email open the order page. Server only (carehub_20270415).';

-- 3. The order segment, shared by the core and the guest entry point ──────────
CREATE OR REPLACE FUNCTION public.shop_order_segment(p_items jsonb)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item_types text[]; v_total_qty integer; v_segment text;
BEGIN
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
  RETURN v_segment;
END;
$$;
REVOKE ALL ON FUNCTION public.shop_order_segment(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shop_order_segment(jsonb) TO service_role;

-- 4. The order core (20270336) with guest orders ───────────────────────────────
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
  v_commission_calc integer; v_fulfilment_calc integer;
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
  -- A guest (no CareFind account) may buy only from a business website, and only through the server
  -- (create_website_guest_order, service_role), which validated the buyer's details. Every other order is the caller's own.
  IF p_customer_id IS NULL THEN
    IF p_channel <> 'business_website' OR COALESCE(auth.role(), '') <> 'service_role' THEN
      RAISE EXCEPTION 'Not authorized' USING ERRCODE='42501';
    END IF;
  ELSIF p_customer_id IS DISTINCT FROM auth.uid() AND NOT is_platform_admin() THEN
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

  v_segment := public.shop_order_segment(p_items);
  SELECT COALESCE(SUM((elem->>'quantity')::int), 0) INTO v_total_qty
  FROM jsonb_array_elements(p_items) elem;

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

  -- Pay at Pickup is paused: every order is paid online and the vendor is told when it is paid (settlement effects).
  -- A guest has no CareFind inbox: their order page and email are the record (website-checkout).
  IF p_customer_id IS NOT NULL THEN
    INSERT INTO notifications (recipient_id, type, message, link)
    VALUES (p_customer_id, 'shop_order_pending',
      CASE WHEN v_status = 'delivery_quote_pending'
        THEN 'Order '||v_order_ref||' received — the seller will quote delivery, then you can pay'
        ELSE 'Order '||v_order_ref||' created — complete payment to confirm' END,
      '/orders/'||v_order_id::text);
  END IF;
  RETURN v_order_id;
END;
$$;
REVOKE ALL ON FUNCTION public.shop_create_order_core(text, uuid, uuid, uuid, jsonb, integer, integer, integer, integer, integer, text, text, text, text, text, text, text, numeric, boolean, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shop_create_order_core(text, uuid, uuid, uuid, jsonb, integer, integer, integer, integer, integer, text, text, text, text, text, text, text, numeric, boolean, text, text, uuid) TO service_role;

-- 5. Guest checkout for a published business website ──────────────────────────
-- p_items       [{ "listing_id": uuid, "quantity": 1..50 }, ...]   (repeats are added together; at most 50 lines)
-- p_customer    { "name", "email", "phone" }
-- p_fulfilment  { "method": "pickup" | "home", "address", "city", "state", "instructions" }
-- p_idempotency_key  the client's key for this checkout (8..64 of [A-Za-z0-9_-]): a repeat returns the same order.
-- Returns { order_id, order_ref, reference, status, total_kobo, created }.
CREATE OR REPLACE FUNCTION public.create_website_guest_order(
  p_slug text, p_items jsonb, p_customer jsonb, p_fulfilment jsonb, p_idempotency_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  w public.business_websites%ROWTYPE;
  v_name text := btrim(COALESCE(p_customer->>'name', ''));
  v_email text := lower(btrim(COALESCE(p_customer->>'email', '')));
  v_phone text := regexp_replace(COALESCE(p_customer->>'phone', ''), '[\s().-]', '', 'g');
  v_method text := lower(btrim(COALESCE(p_fulfilment->>'method', '')));
  v_address text := NULLIF(btrim(COALESCE(p_fulfilment->>'address', '')), '');
  v_city text := NULLIF(btrim(COALESCE(p_fulfilment->>'city', '')), '');
  v_state text := NULLIF(btrim(COALESCE(p_fulfilment->>'state', '')), '');
  v_notes text := NULLIF(btrim(COALESCE(p_fulfilment->>'instructions', '')), '');
  v_payref text;
  v_existing uuid;
  g public.shop_order_guest_access%ROWTYPE;
  v_lines jsonb;
  v_bad uuid;
  v_short text;
  v_segment text;
  v_subtotal integer;
  v_qty integer;
  v_commission integer;
  v_fulfilment integer;
  v_delivery integer;
  v_order_id uuid;
  v_reference text;
  o public.shop_orders%ROWTYPE;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501'; END IF;

  SELECT * INTO w FROM public.business_websites WHERE slug = lower(btrim(COALESCE(p_slug, ''))) AND status = 'published';
  IF NOT FOUND THEN RAISE EXCEPTION 'WEBSITE_UNAVAILABLE: This website is not available' USING ERRCODE = 'P0002'; END IF;

  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '^[A-Za-z0-9_-]{8,64}$' THEN
    RAISE EXCEPTION 'INVALID_REQUEST: missing checkout key' USING ERRCODE = '22023';
  END IF;
  v_payref := 'wco_' || p_idempotency_key;

  -- A repeat of the same checkout (double click, retried request) returns the order it created, never a second one.
  SELECT id INTO v_existing FROM public.shop_orders WHERE payment_reference = v_payref;
  IF v_existing IS NULL THEN
    SELECT o2.id INTO v_existing FROM public.shop_orders o2 JOIN public.shop_payments sp ON sp.order_id = o2.id
     WHERE sp.payment_reference = v_payref LIMIT 1;
  END IF;
  IF v_existing IS NOT NULL THEN
    SELECT * INTO g FROM public.shop_order_guest_access WHERE order_id = v_existing;
    IF NOT FOUND OR g.website_id IS DISTINCT FROM w.id OR g.email <> v_email THEN
      RAISE EXCEPTION 'INVALID_REQUEST: this checkout key was already used' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO o FROM public.shop_orders WHERE id = v_existing;
    RETURN jsonb_build_object('order_id', o.id, 'order_ref', o.order_ref, 'reference', g.reference, 'status', o.status,
                              'total_kobo', o.total_kobo, 'created', false);
  END IF;

  -- The buyer's details.
  IF char_length(v_name) < 2 OR char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'INVALID_CUSTOMER: Enter your full name' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_email) > 254 OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]{2,}$' THEN
    RAISE EXCEPTION 'INVALID_CUSTOMER: Enter a valid email address' USING ERRCODE = '22023';
  END IF;
  IF v_phone !~ '^\+?[0-9]{7,15}$' THEN
    RAISE EXCEPTION 'INVALID_CUSTOMER: Enter a valid phone number' USING ERRCODE = '22023';
  END IF;
  IF v_method NOT IN ('pickup', 'home') THEN
    RAISE EXCEPTION 'INVALID_FULFILMENT: Choose pickup or delivery' USING ERRCODE = '22023';
  END IF;
  IF v_method = 'home' AND (char_length(COALESCE(v_address, '')) < 5 OR v_city IS NULL OR v_state IS NULL) THEN
    RAISE EXCEPTION 'INVALID_FULFILMENT: Enter the delivery address, city and state' USING ERRCODE = '22023';
  END IF;
  IF char_length(COALESCE(v_address, '')) > 300 OR char_length(COALESCE(v_city, '')) > 80
     OR char_length(COALESCE(v_state, '')) > 80 OR char_length(COALESCE(v_notes, '')) > 500 THEN
    RAISE EXCEPTION 'INVALID_FULFILMENT: The delivery details are too long' USING ERRCODE = '22023';
  END IF;
  IF v_method = 'pickup' THEN v_address := NULL; v_city := NULL; v_state := NULL; END IF;

  -- Abuse limits: an unpaid guest order holds stock until it expires.
  IF (SELECT count(*) FROM public.shop_order_guest_access
       WHERE website_id = w.id AND lower(email) = v_email AND created_at > now() - interval '1 hour') >= 5 THEN
    RAISE EXCEPTION 'RATE_LIMITED: Too many orders from this email. Try again later.' USING ERRCODE = '54000';
  END IF;
  IF (SELECT count(*) FROM public.shop_order_guest_access
       WHERE website_id = w.id AND created_at > now() - interval '10 minutes') >= 60 THEN
    RAISE EXCEPTION 'RATE_LIMITED: This shop is busy. Try again in a few minutes.' USING ERRCODE = '54000';
  END IF;

  -- The cart: listing ids and quantities from the client; everything else from the site's own catalogue.
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 OR jsonb_array_length(p_items) > 50 THEN
    RAISE EXCEPTION 'INVALID_CART: Your cart is empty' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) e
              WHERE jsonb_typeof(e) <> 'object'
                 OR COALESCE(e->>'listing_id', '') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                 OR COALESCE(e->>'quantity', '') !~ '^[0-9]{1,3}$'
                 OR (e->>'quantity')::int NOT BETWEEN 1 AND 50) THEN
    RAISE EXCEPTION 'INVALID_CART: Check the quantities in your cart' USING ERRCODE = '22023';
  END IF;

  WITH wanted AS (
    SELECT (e->>'listing_id')::uuid AS listing_id, sum((e->>'quantity')::int)::int AS quantity
      FROM jsonb_array_elements(p_items) e GROUP BY 1
  )
  SELECT
    (SELECT wt.listing_id FROM wanted wt
      WHERE NOT EXISTS (SELECT 1 FROM public.website_catalogue_rows(w.business_id) r WHERE r.listing_id = wt.listing_id) LIMIT 1),
    (SELECT r.name FROM wanted wt JOIN public.website_catalogue_rows(w.business_id) r ON r.listing_id = wt.listing_id
      WHERE wt.quantity > r.max_order_qty LIMIT 1),
    (SELECT jsonb_agg(jsonb_build_object('ecommerce_product_id', r.listing_id, 'quantity', wt.quantity, 'unit_price_kobo', r.price_kobo)
                      ORDER BY r.name, r.listing_id)
       FROM wanted wt JOIN public.website_catalogue_rows(w.business_id) r ON r.listing_id = wt.listing_id)
  INTO v_bad, v_short, v_lines;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'ITEM_UNAVAILABLE: An item in your cart is no longer sold on this website' USING ERRCODE = '42501';
  END IF;
  IF v_short IS NOT NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_STOCK: Not enough % in stock', v_short USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(sum((l->>'quantity')::int * (l->>'unit_price_kobo')::int), 0)::int, COALESCE(sum((l->>'quantity')::int), 0)::int
    INTO v_subtotal, v_qty FROM jsonb_array_elements(v_lines) l;
  v_segment := public.shop_order_segment(v_lines);
  v_commission := public.calculate_shop_commission(v_segment, v_subtotal);
  v_fulfilment := public.calculate_shop_fulfilment_fee(v_segment, v_subtotal, v_qty);
  -- no distance: 0, and home delivery waits for the seller's quote (status delivery_quote_pending)
  v_delivery := public.calculate_shop_delivery_fee(NULL, v_method);

  v_order_id := public.shop_create_order_core('business_website', w.id, NULL, w.business_id, v_lines, v_subtotal, v_commission,
    v_fulfilment, v_delivery, v_subtotal + v_fulfilment + v_delivery, v_address, v_city, v_state, v_phone, v_email, v_notes,
    v_method, NULL, false, v_name, v_payref, NULL);

  v_reference := 'WO-' || upper(substr(md5(gen_random_uuid()::text || clock_timestamp()::text), 1, 20));
  INSERT INTO public.shop_order_guest_access (order_id, website_id, reference, email) VALUES (v_order_id, w.id, v_reference, v_email);

  SELECT * INTO o FROM public.shop_orders WHERE id = v_order_id;
  RETURN jsonb_build_object('order_id', o.id, 'order_ref', o.order_ref, 'reference', v_reference, 'status', o.status,
                            'total_kobo', o.total_kobo, 'created', true);
END;
$$;
REVOKE ALL ON FUNCTION public.create_website_guest_order(text, jsonb, jsonb, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_website_guest_order(text, jsonb, jsonb, jsonb, text) TO service_role;

-- 6. The guest's order page ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.website_guest_order(p_reference text, p_email text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'order_id', o.id, 'order_ref', o.order_ref, 'reference', g.reference,
    'status', o.status, 'payment_status', o.payment_status,
    'subtotal_kobo', o.subtotal_kobo, 'fulfilment_kobo', o.fulfilment_kobo, 'delivery_kobo', o.delivery_kobo,
    'total_kobo', o.total_kobo, 'fulfilment', o.delivery_preference,
    'customer_name', o.customer_name, 'email', o.delivery_email, 'phone', o.delivery_phone,
    'address', o.delivery_address, 'city', o.delivery_city, 'state', o.delivery_state, 'instructions', o.delivery_instructions,
    'created_at', o.created_at,
    'business_name', b.name, 'site_slug', w.slug,
    'items', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity,
                                                           'unit_price_kobo', i.unit_price_kobo, 'line_total_kobo', i.line_total_kobo)
                                        ORDER BY i.product_name)
                         FROM public.shop_order_items i WHERE i.order_id = o.id), '[]'::jsonb))
    FROM public.shop_order_guest_access g
    JOIN public.shop_orders o ON o.id = g.order_id
    LEFT JOIN public.business_websites w ON w.id = g.website_id
    LEFT JOIN public.businesses b ON b.id = o.vendor_business_id
   WHERE COALESCE(auth.role(), '') = 'service_role'
     AND g.reference = upper(btrim(COALESCE(p_reference, '')))
     AND g.email = lower(btrim(COALESCE(p_email, '')))
$$;
REVOKE ALL ON FUNCTION public.website_guest_order(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.website_guest_order(text, text) TO service_role;

-- 7. A notification without a recipient is not stored ─────────────────────────
CREATE OR REPLACE FUNCTION public.notifications_require_recipient()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.recipient_id IS NULL THEN RETURN NULL; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS notifications_require_recipient ON public.notifications;
CREATE TRIGGER notifications_require_recipient BEFORE INSERT ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.notifications_require_recipient();

-- 8. Status emails for guest orders link to the guest's order page ─────────────
-- The live body (read 2026-12-21) plus order_path for a guest order.
CREATE OR REPLACE FUNCTION public.enqueue_shop_order_status_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
declare
  v_order record;
  v_business_name text;
  v_template_status text;
  v_source_id uuid;
  v_order_path text;
begin
  if new.to_status is null then
    return new;
  end if;

  v_template_status := case new.to_status
    when 'packed' then 'packed'
    when 'in_transit' then 'shipped'
    when 'delivered' then 'delivered'
    when 'cancelled' then 'cancelled'
    when 'rejected' then 'cancelled'
    when 'accepted' then 'processing'
    when 'processing' then 'processing'
    when 'at_pickup_station' then 'processing'
    when 'ready_for_pickup' then 'processing'
    when 'pending_payment' then case when new.from_status = 'delivery_quote_pending' then 'delivery_quoted' end
    else null
  end;

  if v_template_status is null then
    return new;
  end if;

  select o.* into v_order
  from public.shop_orders o
  where o.id = new.order_id;

  if v_order is null then
    return new;
  end if;

  if v_order.delivery_email is null
     or position('@' in v_order.delivery_email) = 0 then
    return new;
  end if;

  select b.name into v_business_name
  from public.businesses b
  where b.id = v_order.vendor_business_id;

  -- a guest has no CareFind account: their order page is on the website, opened with their reference and email
  select '/site/' || w.slug || '/order-success/' || g.reference into v_order_path
  from public.shop_order_guest_access g
  join public.business_websites w on w.id = g.website_id
  where g.order_id = v_order.id;

  v_source_id := new.id;

  perform public.enqueue_business_email_event(
    'carefind',
    'order_status_update',
    v_order.delivery_email,
    jsonb_build_object(
      'recipient_name', coalesce(v_order.customer_name, 'Valued Customer'),
      'business_name', coalesce(v_business_name, 'CareFind'),
      'order_reference', v_order.order_ref,
      'order_id', v_order.id::text,
      'status', v_template_status
    ) || case when v_order_path is not null then jsonb_build_object('order_path', v_order_path) else '{}'::jsonb end,
    v_source_id
  );

  return new;
end;
$function$;

UPDATE public.email_event_catalog
   SET payload_schema = jsonb_set(payload_schema, '{properties,order_path}',
         '{"type":"string","maxLength":200,"pattern":"^/site/[a-z0-9-]+/order-success/WO-[A-F0-9]{20}$"}'::jsonb),
       updated_at = now()
 WHERE app = 'carefind' AND event_key = 'order_status_update'
   AND NOT (payload_schema -> 'properties' ? 'order_path');
