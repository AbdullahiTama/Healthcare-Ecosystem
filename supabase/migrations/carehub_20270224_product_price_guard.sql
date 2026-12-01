-- ─────────────────────────────────────────────────────────────────────────────
-- Product prices are changed only by people allowed to: a database guard on products.price, wholesale_price and
-- cost_price, and a checked path for the cost a recorded purchase sets.
-- 2026-12-01. Docs: docs/architecture/Pharmacy-Feedback-2026-12.md ("Price writes in the database"). CODE_AUDIT A64 follow-up 1.
-- Status: APPLIED to the live carehub project 2026-12-01 with owner approval (version 20261201222407); app pushed
-- right after (a830dc1, deployed). Live bodies match this file (md5 of prosrc: guard_product_prices c79b7317…,
-- set_product_cost_from_purchase 688bc734…); one trigger; trigger function not executable by API roles; the cost
-- function authenticated only. Probed live on a test business in a rolled-back block: staff without "Edit prices"
-- refused for a direct price and a direct cost change (PRICE_FORBIDDEN), an unchanged price saved, their stock count
-- worked; for a purchase just recorded the staff set its line cost (123.45) and a cost not on the purchase was refused
-- (COST_REFUSED); the Owner changed price and cost directly. Afterwards the product read 700 / 450 / 3 and no probe
-- rows remained. No purchase was recorded between the apply and the deploy (checked).
-- Tested first on PGlite (scripts/db-tests/productPriceGuard.pglite.mjs).
-- Requires carehub_20270221_stock_count_prices (can_edit_prices) and carehub_20270202_cost_price_access (can_view_cost_price).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY (verified against the live database, 2026-12-01)
-- The policy "products of own business" lets every member of a business UPDATE any column of its products. The app
-- hides the price fields from staff without "Edit prices" (and the cost from staff without "See cost prices"), but a
-- member could still change prices with a direct API request. Two functions that run as the caller also write
-- prices: carry_master_items (with p_price, sets a location's price) and push_master_product (copies the master
-- price). Recording a purchase writes the product's cost from the browser for any staff member recording it (by
-- design: they type the invoice cost), so a blanket rule would break purchases.
--
-- WHAT
-- * guard_product_prices: BEFORE UPDATE OF price, wholesale_price, cost_price ON products. For requests made as an
--   API role (current_user authenticated or anon) that change a value:
--     - selling price (price, wholesale_price) or cost: the caller needs can_edit_prices(business), unless they are a
--       platform admin, the product's owner_id, or an approved CareFind claimant of the business (they manage the
--       listing as its owner, as the products policies already allow);
--     - cost: also can_view_cost_price(business) (a cost you may not see is not yours to overwrite).
--   Refused with PRICE_FORBIDDEN (42501). A value sent unchanged is not a change. Inserting a product is not guarded
--   (Add product lets staff price a new product, by design). Functions that run as their owner (SECURITY DEFINER:
--   stock counts, edit_purchase, the stock ledger, catalogue fixes) are not checked here: they check the caller
--   themselves. carry_master_items and push_master_product run as the caller, so a price they change now needs
--   "Edit prices" too.
-- * set_product_cost_from_purchase(purchase, product, cost): the cost a purchase sets on a product, for anyone who
--   can see the purchase (a member of its business), only when that purchase was recorded in the last day and has a
--   line for that product (by product id or name) at that unit cost. Record Purchase uses it instead of writing the
--   column. Older costs are corrected with Edit purchase (edit_purchase).
--
-- SECURITY
-- * Narrows access only. No policy changes. The trigger function runs as the caller (SECURITY INVOKER) so it sees
--   who is writing; EXECUTE is not granted to API roles (a trigger needs none).
-- * set_product_cost_from_purchase is SECURITY DEFINER with a pinned search_path, takes the caller from the login,
--   is scoped to the purchase's business, and can only repeat a cost that a recent purchase line already records.
--   EXECUTE: authenticated only.
--
-- ROLLBACK
--   DROP TRIGGER guard_product_prices ON public.products; DROP FUNCTION public.guard_product_prices();
--   DROP FUNCTION public.set_product_cost_from_purchase(uuid, uuid, numeric);
--   (Deploy the previous app first, or Record Purchase falls back to writing the cost directly when the function is
--   missing, which the old access allows.)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.guard_product_prices() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_selling boolean;
  v_cost    boolean;
BEGIN
  -- Only requests made as an API role are checked; functions running as their owner check the caller themselves.
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  v_selling := NEW.price IS DISTINCT FROM OLD.price OR NEW.wholesale_price IS DISTINCT FROM OLD.wholesale_price;
  v_cost := NEW.cost_price IS DISTINCT FROM OLD.cost_price;
  IF NOT (v_selling OR v_cost) THEN
    RETURN NEW;
  END IF;
  IF coalesce(public.is_platform_admin(), false) THEN
    RETURN NEW;
  END IF;
  -- CareFind: the product's owner, or an approved claimant of its business, manages it as its owner.
  IF OLD.owner_id IS NOT NULL AND OLD.owner_id = auth.uid() THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.business_claims c
              WHERE c.business_id = OLD.business_id AND c.user_id = auth.uid() AND c.status = 'approved') THEN
    RETURN NEW;
  END IF;
  IF NOT coalesce(public.can_edit_prices(OLD.business_id), false) THEN
    RAISE EXCEPTION 'PRICE_FORBIDDEN: You are not allowed to change the prices of %. Ask the Owner for the "Edit prices" permission.', OLD.name
      USING ERRCODE = '42501';
  END IF;
  IF v_cost AND NOT coalesce(public.can_view_cost_price(OLD.business_id), false) THEN
    RAISE EXCEPTION 'PRICE_FORBIDDEN: You are not allowed to see cost prices, so the cost price of % cannot be changed.', OLD.name
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

COMMENT ON FUNCTION public.guard_product_prices() IS
  'Trigger: a direct change to products.price, wholesale_price or cost_price by an API role needs "Edit prices" (and "See cost prices" for the cost), except for platform admins, the product owner and approved CareFind claimants. carehub_20270224.';

REVOKE ALL ON FUNCTION public.guard_product_prices() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS guard_product_prices ON public.products;
CREATE TRIGGER guard_product_prices
  BEFORE UPDATE OF price, wholesale_price, cost_price ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.guard_product_prices();

CREATE OR REPLACE FUNCTION public.set_product_cost_from_purchase(p_purchase_id uuid, p_product_id uuid, p_cost numeric)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_p    public.purchases%ROWTYPE;
  v_name text;
  v_cost numeric := round(p_cost, 2);
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to record purchases.' USING ERRCODE = '42501';
  END IF;
  IF v_cost IS NULL OR v_cost <= 0 OR v_cost > 1000000000 THEN
    RAISE EXCEPTION 'COST_INVALID: Enter the unit cost.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_p FROM public.purchases WHERE id = p_purchase_id;
  IF NOT FOUND OR NOT (v_p.business_id IN (SELECT public.current_business_ids()) OR public.is_platform_admin()) THEN
    RAISE EXCEPTION 'Purchase not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_p.created_at < now() - interval '1 day' THEN
    RAISE EXCEPTION 'COST_REFUSED: This purchase was recorded more than a day ago. Change its cost with Edit purchase.' USING ERRCODE = '22023';
  END IF;
  SELECT name INTO v_name FROM public.products WHERE id = p_product_id AND business_id = v_p.business_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_p.items) = 'array' THEN v_p.items ELSE '[]'::jsonb END) x
     WHERE jsonb_typeof(x) = 'object'
       AND round(public.purchase_num(x ->> 'cost'), 2) = v_cost
       AND (x ->> 'product_id' = p_product_id::text
            OR public.purchase_product_key(x ->> 'name') = public.purchase_product_key(v_name))
  ) THEN
    RAISE EXCEPTION 'COST_REFUSED: This purchase has no line for % at that unit cost.', v_name USING ERRCODE = '22023';
  END IF;
  UPDATE public.products SET cost_price = v_cost WHERE id = p_product_id AND business_id = v_p.business_id;
  RETURN true;
END $$;

COMMENT ON FUNCTION public.set_product_cost_from_purchase(uuid, uuid, numeric) IS
  'Record Purchase: sets a product''s cost to the unit cost of a line of a purchase recorded in the last day, for a member of its business. carehub_20270224.';

REVOKE ALL ON FUNCTION public.set_product_cost_from_purchase(uuid, uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_product_cost_from_purchase(uuid, uuid, numeric) TO authenticated, service_role;
