-- ─────────────────────────────────────────────────────────────────────────────
-- Stock counts (Stock Management ▸ Stock Validation) can correct the selling price and the cost price.
-- 2026-12-01. Docs: docs/architecture/Stock-Ledger.md ("Prices in a stock count"),
-- docs/architecture/Pharmacy-Feedback-2026-12.md (item 1).
-- Status: APPLIED to the live carehub project 2026-12-01 with owner approval (version 20261201200706). Live bodies match
-- this file (md5 of prosrc: can_edit_prices 0683529e…, save_stock_validation_session 3ff54a7d…); one function of each
-- name; EXECUTE authenticated only. Probed live as the Owner and a staff member of a test business in a rolled-back
-- block: one count set price 700 -> 711, cost 450 -> 457 and stock 3 -> 4 with one ledger row, history 700 -> 711 and
-- cost flag true; staff without "Edit prices" refused (PRICE_FORBIDDEN); the 7-argument call still works; an outsider
-- refused (COUNT_FORBIDDEN). Afterwards the product read 700 / 450 / 3 and no probe session remained.
-- Tested first on PGlite (apps/carefind/src/test/stock-count/stockCountPrices.db.test.js).
-- Builds on carehub_20270129_stock_count_expiry, whose body matched the live function on 2026-12-01
-- (md5 of prosrc 1b199ee63e81a4b3fb8274fe03d020bd).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- Pharmacy feedback 2026-12: during a count staff can correct quantity and expiry, but a wrong selling or cost
-- price found on the shelf had to be corrected separately in Inventory ▸ Edit, product by product.
--
-- WHAT
-- * can_edit_prices(business): the database's reading of the app's "Edit prices" switch
--   (lib/permissions.js canEditPrice), the same rule guard_sale_item_prices uses: the Owner of the business (or of a
--   business above it), active staff whose role is 'Owner', or active staff whose custom role has canEditPrice on.
--   Presets other than Owner cannot edit prices (as in the app). A platform admin can.
-- * save_stock_validation_session gains p_apply_prices (default false). With it false the function behaves exactly as
--   before (older screens keep working, price keys are ignored). With it true each line may carry:
--     new_price       the selling (retail) price, naira, 0 to 1,000,000,000, up to 2 decimals;
--     new_cost_price  the cost price, same range.
--   A value equal to the product's current one is not a change. A change is written to products in the same
--   transaction as the line's quantity and expiry: the count saves whole or not at all.
--   Why a flag, not just the keys: an app that sends prices to the old function would have them silently ignored.
--   The new app sends p_apply_prices only when a line changes a price, so against a database without this migration
--   the call fails (function not found) and nothing is saved, instead of saving the count without the prices.
-- * History: stock_validation_items gains previous_price / new_price (the selling price is not confidential) and
--   cost_price_changed (boolean only). The count history is readable by every member of the business, and cost
--   prices are a data-level permission (carehub_20270202/20270203), so cost values are never copied into it.
-- * Refusals (same style as the other count refusals, code then a sentence for the person counting):
--   PRICE_FORBIDDEN  the caller cannot edit prices; or a cost change by someone who cannot see cost prices;
--   COUNT_INVALID    a price that is not a number in range.
--
-- SECURITY
-- * Narrower than today, not wider: any member of a business can already UPDATE products.price and cost_price
--   through the "products of own business" policy; this path checks the "Edit prices" switch in the database and,
--   for cost, also can_view_cost_price (you cannot overwrite a cost you are not allowed to see).
-- * can_edit_prices is SECURITY DEFINER, STABLE, takes the caller from auth.uid()/auth.email(), never a parameter,
--   and answers only for a business the caller belongs to. EXECUTE: authenticated only.
-- * The membership check and the product's business_id match are unchanged.
--
-- ROLLBACK
--   DROP FUNCTION public.save_stock_validation_session(uuid, uuid, text, integer, integer, jsonb, text, boolean);
--   then re-run the function, grants and comment from carehub_20270129_stock_count_expiry.sql.
--   Deploy the previous app first (or the app shows "available once the latest database update is applied" for
--   price changes; quantity and expiry counts keep working). Columns can stay (nullable, unused) or be dropped:
--   ALTER TABLE public.stock_validation_items DROP COLUMN previous_price, DROP COLUMN new_price, DROP COLUMN cost_price_changed;
--   DROP FUNCTION public.can_edit_prices(uuid);  (only once carehub_20270223 is rolled back too: edit_purchase uses it)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.can_edit_prices(p_business_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT auth.uid() IS NOT NULL
     AND (
       public.is_platform_admin()
       OR (
         p_business_id IN (SELECT public.current_business_ids())
         AND (
           public.is_business_owner(p_business_id)
           OR EXISTS (
             SELECT 1
               FROM public.staff s
               LEFT JOIN public.roles r ON r.business_id = s.business_id AND r.name = s.role
              WHERE s.business_id = p_business_id
                AND s.status = 'active'
                AND lower(s.email) = lower(btrim(auth.email()))
                AND (
                  (r.id IS NOT NULL AND (r.permissions ->> 'canEditPrice') = 'true')
                  OR (r.id IS NULL AND s.role = 'Owner')
                ))
         )
       )
     )
$$;

COMMENT ON FUNCTION public.can_edit_prices(uuid) IS
  'May the caller change selling and cost prices of this business? Same rule as the app (lib/permissions.js canEditPrice) and guard_sale_item_prices. carehub_20270221.';

REVOKE ALL ON FUNCTION public.can_edit_prices(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_edit_prices(uuid) TO authenticated, service_role;

ALTER TABLE public.stock_validation_items ADD COLUMN IF NOT EXISTS previous_price numeric;
ALTER TABLE public.stock_validation_items ADD COLUMN IF NOT EXISTS new_price numeric;
ALTER TABLE public.stock_validation_items ADD COLUMN IF NOT EXISTS cost_price_changed boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.stock_validation_items.previous_price IS 'The product''s selling price when the count was saved (null: a count saved before carehub_20270221).';
COMMENT ON COLUMN public.stock_validation_items.new_price IS 'The product''s selling price after the count; differs from previous_price when the count corrected it.';
COMMENT ON COLUMN public.stock_validation_items.cost_price_changed IS 'The count corrected the product''s cost price. The values are not kept here: cost prices are readable only through product_costs().';

-- The new argument changes the signature: drop the old one so only one exists (PostgREST resolves by the names sent,
-- and the default keeps every existing call working).
DROP FUNCTION IF EXISTS public.save_stock_validation_session(uuid, uuid, text, integer, integer, jsonb, text);

CREATE OR REPLACE FUNCTION public.save_stock_validation_session(
  p_business_id       uuid,
  p_user_id           uuid,
  p_user_name         text,
  p_products_checked  integer,
  p_products_adjusted integer,
  p_items             jsonb,
  p_request_key       text DEFAULT NULL,
  p_apply_prices      boolean DEFAULT false
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_uuid     constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_money    constant text := '^[0-9]{1,10}(\.[0-9]{1,2})?$';
  v_session  uuid;
  v_item     jsonb;
  v_item_id  uuid;
  v_product  uuid;
  v_label    text;
  v_qty      integer;
  v_dir      text;
  v_delta    integer;
  v_stock    integer;
  v_mode     text;
  v_category text;
  v_name     text;
  v_seen     integer;
  v_reason   text;
  v_by       text;
  v_exp_raw  text;
  v_exp_new  date;
  v_exp_old  date;
  v_can_price boolean;
  v_can_cost  boolean;
  v_price_raw text;
  v_cost_raw  text;
  v_price_new numeric;
  v_cost_new  numeric;
  v_price_old numeric;
  v_cost_old  numeric;
  v_price_chg boolean;
  v_cost_chg  boolean;
BEGIN
  IF p_business_id IS NULL THEN
    RAISE EXCEPTION 'COUNT_INVALID: The business is missing. Reload the page and try again.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'COUNT_INVALID: The count has no lines.' USING ERRCODE = 'check_violation';
  END IF;
  -- The boundary RLS used to give: the caller's own business (an owner's branches
  -- included) or a platform admin. Checked here because this function now writes
  -- as its owner, so the history tables need no client write access.
  IF NOT (p_business_id IN (SELECT public.current_business_ids()) OR public.is_platform_admin()) THEN
    RAISE EXCEPTION 'COUNT_FORBIDDEN: You can only save stock counts for your own business.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Who counted comes from the login, not from the screen: the staff member's
  -- name in this business, 'Owner' for the business login, else what was sent.
  SELECT s.full_name INTO v_by FROM public.staff s
   WHERE s.business_id = p_business_id AND s.status = 'active' AND lower(s.email) = lower(auth.email())
   LIMIT 1;
  IF v_by IS NULL AND EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id AND lower(b.email) = lower(auth.email())) THEN
    v_by := 'Owner';
  END IF;
  -- Price permissions, read once: "Edit prices" for any price, and "See cost prices" as well for the cost.
  v_can_price := coalesce(p_apply_prices, false) AND coalesce(public.can_edit_prices(p_business_id), false);
  v_can_cost  := v_can_price AND coalesce(public.can_view_cost_price(p_business_id), false);

  IF p_request_key IS NOT NULL THEN
    SELECT id INTO v_session FROM public.stock_validation_sessions
     WHERE business_id = p_business_id AND request_key = p_request_key;
    IF FOUND THEN RETURN v_session; END IF;
  END IF;

  BEGIN
    INSERT INTO public.stock_validation_sessions (business_id, user_id, user_name, products_checked, products_adjusted, request_key)
    VALUES (p_business_id, coalesce(auth.uid(), p_user_id), coalesce(nullif(v_by, ''), p_user_name), p_products_checked, p_products_adjusted, p_request_key)
    RETURNING id INTO v_session;
  EXCEPTION WHEN unique_violation THEN
    -- The same count saved twice at once: the first save stands.
    SELECT id INTO v_session FROM public.stock_validation_sessions
     WHERE business_id = p_business_id AND request_key = p_request_key;
    RETURN v_session;
  END;

  -- Product order, so two counts touching the same products lock them in the same order.
  FOR v_item IN
    SELECT e FROM jsonb_array_elements(p_items) e ORDER BY e ->> 'product_id'
  LOOP
    v_label := coalesce(nullif(v_item ->> 'product_name', ''), 'A product');
    IF coalesce(v_item ->> 'product_id', '') !~* c_uuid THEN
      RAISE EXCEPTION 'COUNT_INVALID: % has no product attached. Remove it from the count and save again.', v_label USING ERRCODE = 'check_violation';
    END IF;
    IF coalesce(v_item ->> 'adjustment_qty', '0') !~ '^[0-9]{1,9}$' THEN
      RAISE EXCEPTION 'COUNT_INVALID: Enter a whole number of units for %.', v_label USING ERRCODE = 'check_violation';
    END IF;
    -- The expiry as counted: absent or null leaves the product's expiry as it is.
    v_exp_raw := nullif(v_item ->> 'new_expiry_date', '');
    v_exp_new := NULL;
    IF v_exp_raw IS NOT NULL THEN
      IF v_exp_raw !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        RAISE EXCEPTION 'COUNT_INVALID: The expiry date for % is not a valid date.', v_label USING ERRCODE = 'check_violation';
      END IF;
      BEGIN
        v_exp_new := v_exp_raw::date;
      EXCEPTION WHEN others THEN
        RAISE EXCEPTION 'COUNT_INVALID: The expiry date for % is not a valid date.', v_label USING ERRCODE = 'check_violation';
      END;
      -- to_char round trip: a date the cast silently adjusted is refused too.
      IF to_char(v_exp_new, 'YYYY-MM-DD') <> v_exp_raw OR v_exp_new < date '2000-01-01' OR v_exp_new > date '2100-12-31' THEN
        RAISE EXCEPTION 'COUNT_INVALID: The expiry date for % is not a valid date.', v_label USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    -- Prices as counted (only when the caller asked for prices to be applied): absent or null leaves them as they are.
    v_price_new := NULL;
    v_cost_new := NULL;
    IF coalesce(p_apply_prices, false) THEN
      v_price_raw := nullif(btrim(coalesce(v_item ->> 'new_price', '')), '');
      v_cost_raw := nullif(btrim(coalesce(v_item ->> 'new_cost_price', '')), '');
      IF v_price_raw IS NOT NULL THEN
        IF v_price_raw !~ c_money OR v_price_raw::numeric > 1000000000 THEN
          RAISE EXCEPTION 'COUNT_INVALID: The selling price for % is not a valid amount.', v_label USING ERRCODE = 'check_violation';
        END IF;
        v_price_new := v_price_raw::numeric;
      END IF;
      IF v_cost_raw IS NOT NULL THEN
        IF v_cost_raw !~ c_money OR v_cost_raw::numeric > 1000000000 THEN
          RAISE EXCEPTION 'COUNT_INVALID: The cost price for % is not a valid amount.', v_label USING ERRCODE = 'check_violation';
        END IF;
        v_cost_new := v_cost_raw::numeric;
      END IF;
    END IF;
    v_product := (v_item ->> 'product_id')::uuid;
    v_qty := coalesce((v_item ->> 'adjustment_qty')::integer, 0);
    v_dir := CASE WHEN v_item ->> 'adjustment_direction' = '-' THEN '-' ELSE '+' END;
    v_delta := CASE WHEN v_dir = '-' THEN -v_qty ELSE v_qty END;

    SELECT coalesce(stock, 0), tracking_mode, category, name, expiry_date, price, cost_price
      INTO v_stock, v_mode, v_category, v_name, v_exp_old, v_price_old, v_cost_old
      FROM public.products
     WHERE id = v_product AND business_id = p_business_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'PRODUCT_NOT_FOUND: % is no longer in this inventory. Remove it from the count and save again.', v_label USING ERRCODE = 'no_data_found';
    END IF;
    IF coalesce(v_category, '') = 'Services' THEN v_delta := 0; v_exp_new := NULL; END IF;
    IF v_delta <> 0 AND v_mode <> 'none' THEN
      RAISE EXCEPTION 'BATCH_REQUIRED: % is tracked by batch, so it cannot be adjusted from a stock count yet.', v_name USING ERRCODE = 'check_violation';
    END IF;
    IF v_exp_new IS NOT NULL AND v_exp_new IS DISTINCT FROM v_exp_old AND v_mode <> 'none' THEN
      RAISE EXCEPTION 'BATCH_REQUIRED: % is tracked by batch, so its expiry dates are set on its batches, not from a stock count.', v_name USING ERRCODE = 'check_violation';
    END IF;
    IF v_delta < 0 AND v_stock + v_delta < 0 THEN
      RAISE EXCEPTION 'INSUFFICIENT_STOCK: % has % in stock now, so % cannot be removed. Reload the count and check it again.', v_name, v_stock, v_qty
        USING ERRCODE = 'check_violation';
    END IF;
    -- A price equal to the current one is not a change (so an unchanged field never needs the permission).
    v_price_chg := v_price_new IS NOT NULL AND v_price_new IS DISTINCT FROM round(coalesce(v_price_old, 0), 2);
    v_cost_chg := v_cost_new IS NOT NULL AND v_cost_new IS DISTINCT FROM round(coalesce(v_cost_old, 0), 2);
    IF (v_price_chg OR v_cost_chg) AND NOT v_can_price THEN
      RAISE EXCEPTION 'PRICE_FORBIDDEN: You are not allowed to change prices, so the price of % cannot be changed in this count. Ask the Owner for the "Edit prices" permission, or remove the price change.', v_name
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_cost_chg AND NOT v_can_cost THEN
      RAISE EXCEPTION 'PRICE_FORBIDDEN: You are not allowed to see cost prices, so the cost price of % cannot be changed in this count.', v_name
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    v_seen := CASE WHEN coalesce(v_item ->> 'previous_stock', '') ~ '^-?[0-9]{1,9}$' THEN (v_item ->> 'previous_stock')::integer END;
    INSERT INTO public.stock_validation_items (
      session_id, product_id, product_name, shelf_label, previous_stock,
      adjustment_qty, adjustment_direction, new_stock, reason, unit_price,
      previous_expiry_date, new_expiry_date,
      previous_price, new_price, cost_price_changed
    ) VALUES (
      v_session, v_product, v_name, nullif(v_item ->> 'shelf_label', ''), v_stock,
      v_qty, v_dir, v_stock + v_delta, nullif(v_item ->> 'reason', ''),
      CASE WHEN coalesce(v_item ->> 'unit_price', '') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (v_item ->> 'unit_price')::numeric ELSE 0 END,
      v_exp_old, coalesce(v_exp_new, v_exp_old),
      v_price_old, CASE WHEN v_price_chg THEN v_price_new ELSE v_price_old END, v_cost_chg
    )
    RETURNING id INTO v_item_id;

    IF v_exp_new IS NOT NULL AND v_exp_new IS DISTINCT FROM v_exp_old THEN
      UPDATE public.products SET expiry_date = v_exp_new WHERE id = v_product AND business_id = p_business_id;
    END IF;
    IF v_price_chg THEN
      UPDATE public.products SET price = v_price_new WHERE id = v_product AND business_id = p_business_id;
    END IF;
    IF v_cost_chg THEN
      UPDATE public.products SET cost_price = v_cost_new WHERE id = v_product AND business_id = p_business_id;
    END IF;

    IF v_delta <> 0 THEN
      v_reason := 'Stock count' || coalesce(': ' || nullif(v_item ->> 'reason', ''), '')
        || CASE WHEN v_seen IS NOT NULL AND v_seen <> v_stock THEN ' (screen showed ' || v_seen || ', stock was ' || v_stock || ')' ELSE '' END;
      PERFORM public.apply_stock_change(
        p_business_id, v_product, v_delta, 'adjustment', NULL, 'stock_count', v_session::text, v_item_id::text,
        v_reason, 'stock_count:' || v_session || ':' || v_item_id, NULL);
    END IF;
  END LOOP;

  RETURN v_session;
END;
$$;

REVOKE ALL ON FUNCTION public.save_stock_validation_session(uuid, uuid, text, integer, integer, jsonb, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_stock_validation_session(uuid, uuid, text, integer, integer, jsonb, text, boolean) TO authenticated, service_role;

COMMENT ON FUNCTION public.save_stock_validation_session(uuid, uuid, text, integer, integer, jsonb, text, boolean) IS
  'Saves a stock count: each line''s adjustment is applied to the stock as it is now through apply_stock_change (adjustment, source stock_count); a line''s new_expiry_date corrects products.expiry_date; with p_apply_prices, new_price / new_cost_price correct the selling and cost prices (Edit prices; cost also needs See cost prices). One transaction. Idempotent on p_request_key. SECURITY DEFINER with an explicit own business / platform admin check: the only writer of the stock count history.';
