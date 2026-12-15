-- =============================================================================================
-- carefind_20270316_booking_credit_status_and_checkout_price_setting  (CODE_AUDIT A120 and A112)
--
-- Two money gaps, read from the live catalog 2026-12-15:
--
-- A120. fn_credit_business_booking writes the booking_credit row without a status, so it takes the column default 'pending'.
--   Every other wallet writer sets 'confirmed', and reconcile_business_wallets counts only rows that are not pending, so a
--   wallet holding a paid booking's money would be reported as balance_not_derivable. The credit is written only after the
--   payment has settled (_settle_booking, pay_booking_with_credits), so it is confirmed money: write it 'confirmed'.
--   No reader filters booking_credit by status (live: appointments_after_update and request_refund read it by type).
--   Live data at writing: no booking_credit rows, so nothing to backfill.
--
-- A112. create_shop_order does not check the seller's "Show product prices on CareFind" (businesses.show_prices). The shop
--   hides the price and the cart for such a seller, but an item already in a cart could still be bought at its stored price.
--   create_shop_order now refuses the order (SELLER_PRICES_HIDDEN) before anything is written. Prescription-restricted items
--   were already refused (ecommerce_products.is_restricted). Live: 3 of 41 businesses have show_prices off.
--
-- Both bodies are the live ones (create_shop_order md5 2b595537a98a900bf10e7da08e913af0, as in
-- carehub_20261225_shop_order_stock_ledger; fn_credit_business_booking as in carefind_20261017_engine_timeouts_and_hot_paths)
-- with only the change above. Grants are unchanged: CREATE OR REPLACE keeps create_shop_order's, and fn_credit_business_booking
-- stays callable by no API role.
-- STATUS: written and applied live 2026-12-15 on the owner's go-ahead. Rolled-back live probe (nothing kept):
--   * a hidden-price seller (Carefind pharmacy, show_prices set off inside the probe): P0001 SELLER_PRICES_HIDDEN, no order row,
--     stock unchanged; with prices shown the same order is created; a replay of that payment reference after hiding prices
--     returns the same order;
--   * fn_credit_business_booking on the QA pharmacy: credit row 'confirmed' 80000, held +80000, reconciliation delta unchanged
--     at 500,000 (the wallet's earlier seeded balance), so the credit is counted;
--   * grants: fn_credit_business_booking to no API role; create_shop_order to authenticated and service_role, as before.
-- =============================================================================================

-- A120 ------------------------------------------------------------------------------------------------------------------------
create or replace function public.fn_credit_business_booking(p_business_id uuid, p_appointment_id uuid, p_rounded_kobo integer, p_platform_kobo integer, p_reference text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_business_kobo integer := p_rounded_kobo - p_platform_kobo;
  v_new integer;
begin
  insert into business_wallet_transactions (business_id, appointment_id, type, amount, reference, status) values (p_business_id, p_appointment_id, 'booking_credit', v_business_kobo, p_reference, 'confirmed')
  on conflict (reference) where type = 'booking_credit' do nothing;
  get diagnostics v_new = row_count;
  insert into platform_transactions (appointment_id, business_id, type, amount, reference) values (p_appointment_id, p_business_id, 'commission', p_platform_kobo, p_reference)
  on conflict (reference) where type = 'commission' do nothing;
  if v_new > 0 then
    update business_wallets set held_balance = held_balance + v_business_kobo, updated_at = now() where business_id = p_business_id;
    if not found then
      insert into business_wallets (business_id, held_balance) values (p_business_id, v_business_kobo)
      on conflict (business_id) do update set held_balance = business_wallets.held_balance + excluded.held_balance, updated_at = now();
    end if;
  end if;
end;
$$;
revoke all on function public.fn_credit_business_booking(uuid, uuid, integer, integer, text) from public, anon, authenticated, service_role;

-- A112 ------------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_shop_order(p_customer_id uuid, p_vendor_business_id uuid, p_items jsonb, p_subtotal_kobo integer, p_commission_kobo integer, p_fulfilment_kobo integer, p_delivery_kobo integer, p_total_kobo integer, p_delivery_address text, p_delivery_city text, p_delivery_state text, p_delivery_phone text, p_delivery_email text, p_delivery_instructions text, p_delivery_preference text, p_distance_km numeric, p_is_approved_city boolean, p_customer_name text, p_payment_reference text, p_pickup_station_id uuid DEFAULT NULL::uuid)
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
BEGIN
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
  -- A112: the seller's "Show product prices on CareFind" (businesses.show_prices) is the only price control
  -- (carefind_20270208). With it off the shop shows "Ask for price" and offers no cart, so nothing of theirs can be bought
  -- online, including an item that sat in a cart from before the seller turned it off.
  IF EXISTS (SELECT 1 FROM businesses WHERE id = p_vendor_business_id AND show_prices = false) THEN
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
      customer_name, payment_reference, pickup_station_id, segment)
    VALUES (v_order_ref, p_customer_id, p_vendor_business_id, v_status, 'pending',
      p_subtotal_kobo, p_commission_kobo, p_fulfilment_kobo, p_delivery_kobo, p_total_kobo,
      p_delivery_address, p_delivery_city, p_delivery_state, p_delivery_phone, p_delivery_email,
      p_delivery_instructions, p_delivery_preference, p_distance_km, p_is_approved_city,
      p_customer_name, p_payment_reference, p_pickup_station_id, v_segment)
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
      customer_name, payment_reference, pickup_station_id, segment)
    VALUES (v_order_ref, p_customer_id, p_vendor_business_id, v_status, 'pending',
      p_subtotal_kobo, p_commission_kobo, p_fulfilment_kobo, p_delivery_kobo, p_total_kobo,
      p_delivery_address, p_delivery_city, p_delivery_state, p_delivery_phone, p_delivery_email,
      p_delivery_instructions, p_delivery_preference, p_distance_km, p_is_approved_city,
      p_customer_name, p_payment_reference, p_pickup_station_id, v_segment)
    RETURNING id INTO v_order_id;
  END;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_ecom_id := (v_item->>'ecommerce_product_id')::uuid;
    v_qty := (v_item->>'quantity')::int;
    IF v_qty IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'Invalid quantity %', v_qty; END IF;
    SELECT business_id, product_id, status, is_restricted, ecommerce_price_kobo
    INTO v_ecom_business, v_product_id, v_ecom_status, v_ecom_restricted, v_ecom_price
    FROM ecommerce_products WHERE id = v_ecom_id FOR UPDATE;
    IF v_product_id IS NULL THEN RAISE EXCEPTION 'E-commerce product not found %', v_ecom_id; END IF;
    IF v_ecom_business != p_vendor_business_id THEN RAISE EXCEPTION 'Product % does not belong to vendor', v_ecom_id; END IF;
    IF v_ecom_status != 'Active' THEN RAISE EXCEPTION 'Product % is not active', v_ecom_id; END IF;
    IF v_ecom_restricted THEN RAISE EXCEPTION 'Product % is restricted', v_ecom_id; END IF;
    SELECT name, price, stock INTO v_prod_name, v_prod_price, v_stock
    FROM products WHERE id = v_product_id FOR UPDATE;
    IF v_prod_name IS NULL THEN RAISE EXCEPTION 'Inventory product not found for ecom %', v_ecom_id; END IF;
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
    -- through the stock ledger (carehub_20261225_shop_order_stock_ledger)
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
  VALUES (v_order_id, null, v_status, p_customer_id, 'Order created');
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
