-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270432_product_units: packaging units per product, and one conversion rule
--
-- WHY
-- Stock is a whole number of one unnamed unit. A business that buys cartons, sells packs and dispenses tablets has to
-- convert by hand, and nothing records what was actually bought or sold.
--
-- WHAT
-- 1. business_units: the unit names a business has added to the standard list (which lives in the app); no duplicates.
-- 2. product_units: a product's own packaging. One base unit (what products.stock counts) and any number of larger ones,
--    each "N of a smaller one". A row is a VERSION: its name and factor never change. Editing them makes a new row and
--    switches the old one off, so a sale or purchase that names a unit id always means what it meant.
--    Optional: a product without rows behaves exactly as before, and nothing is guessed for existing products.
-- 3. save_product_units(product, units, confirm_base, expected): the whole packaging in one transaction.
-- 4. Conversion: product_unit_entry() is the only place an entered quantity becomes base units.
-- 5. Sales: a line may carry `unit`. qty stays the base quantity and price the price per base unit, so stock, cost, reports
--    and refunds need no change. sales_stamp_units checks the arithmetic and stores the label, packaging and line total of
--    the day from the database's own row. The price guard holds a unit line to the unit's own listed price.
-- 6. Purchases: record_purchase, edit_purchase (and purchase_order_items when present) keep the unit bought and its cost,
--    and the cost per base unit at full precision, so 1 carton of 1,000 at 12,345.00 costs 12,345.00.
-- 7. Stock entry, batch adjustment, warehouse transfer, stock counts and branch transfers keep what was typed
--    (`entered` on stock_movements, stock_validation_items and stock_transfer_lines).
--
-- DECISIONS
-- * No selling price is ever derived by multiplying or dividing another. A unit is offered for sale only with its own price;
--   the base unit uses the product's price.
-- * Today's stock figure is never multiplied. The first time units are set on a product that has stock, the caller confirms
--   that the figure is counted in the base unit.
-- * Factors are whole numbers, so base quantities are whole and no rounding is involved.
--
-- SECURITY
-- * Both tables: members read their own business; nobody writes directly. save_product_units needs Edit stock, Edit
--   prices, or a manager; changing a unit's price needs Edit prices.
-- * SECURITY DEFINER functions have a pinned search_path and are not executable by anon. The *_in_unit functions are
--   SECURITY INVOKER: they convert and then call the existing stock function, whose rules are unchanged.
-- * The price guard accepts a unit line only at a price that someone with Edit prices set on that product's unit.
--
-- ROLLBACK
--   DROP TRIGGER sales_stamp_units ON public.sales; restore guard_sale_item_prices (20270205), edit_sale (20270411), record_purchase (20270410),
--   edit_purchase (20270223), save_stock_validation_session (20270221), send_stock_transfer (20261228) from their files.
--   Tables and `entered` columns can stay: nothing else reads them.
--
-- STATUS: APPLIED to production 2026-12-27 (version 20261227124705). Requires 20270410, 20270411 and (for purchase orders) 20270419; all three, and every fragment changed
-- below, were found live on 2026-12-26 (read only).
-- ─────────────────────────────────────────────────────────────────────────────
BEGIN;

-- ── 1. Tables ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.business_units (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40),
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS business_units_name_uniq ON public.business_units (business_id, lower(name));

CREATE TABLE IF NOT EXISTS public.product_units (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  product_id      uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  label           text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 40),
  factor          integer NOT NULL CHECK (factor BETWEEN 1 AND 1000000),
  contains_label  text,
  contains_count  integer CHECK (contains_count IS NULL OR contains_count BETWEEN 1 AND 1000000),
  is_base         boolean NOT NULL DEFAULT false,
  base_label      text NOT NULL,
  pack            text NOT NULL DEFAULT '',
  for_purchase    boolean NOT NULL DEFAULT false,
  for_wholesale   boolean NOT NULL DEFAULT false,
  for_retail      boolean NOT NULL DEFAULT false,
  for_dispensing  boolean NOT NULL DEFAULT false,
  retail_price    numeric CHECK (retail_price IS NULL OR retail_price > 0),
  wholesale_price numeric CHECK (wholesale_price IS NULL OR wholesale_price > 0),
  sort_order      integer NOT NULL DEFAULT 0,
  is_active       boolean NOT NULL DEFAULT true,
  replaced_by     uuid REFERENCES public.product_units(id) ON DELETE SET NULL,
  deactivated_at  timestamptz,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_units_base_shape CHECK (
    (is_base AND factor = 1 AND contains_label IS NULL AND contains_count IS NULL AND retail_price IS NULL AND wholesale_price IS NULL)
    OR (NOT is_base AND contains_label IS NOT NULL AND contains_count IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS product_units_label_uniq ON public.product_units (product_id, lower(label)) WHERE is_active;
CREATE UNIQUE INDEX IF NOT EXISTS product_units_one_base ON public.product_units (product_id) WHERE is_active AND is_base;
CREATE INDEX IF NOT EXISTS product_units_business_idx ON public.product_units (business_id, product_id) WHERE is_active;
COMMENT ON TABLE public.product_units IS
  'A product''s packaging. factor = base units in one of this unit; products.stock counts base units. label and factor of a row never change: an edit makes a new row. carehub_20270432.';

ALTER TABLE public.business_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_units ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "units of own business" ON public.business_units;
CREATE POLICY "units of own business" ON public.business_units FOR SELECT TO authenticated
  USING (business_id IN (SELECT public.current_business_ids()) OR public.is_platform_admin());
DROP POLICY IF EXISTS "product units of own business" ON public.product_units;
CREATE POLICY "product units of own business" ON public.product_units FOR SELECT TO authenticated
  USING (business_id IN (SELECT public.current_business_ids()) OR public.is_platform_admin());
REVOKE ALL ON public.business_units, public.product_units FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.business_units, public.product_units TO authenticated;
GRANT ALL ON public.business_units, public.product_units TO service_role;

-- A version never changes meaning, whoever writes.
CREATE OR REPLACE FUNCTION public.product_units_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (NEW.business_id, NEW.product_id, NEW.label, NEW.factor, NEW.is_base, NEW.base_label, NEW.pack)
     IS DISTINCT FROM (OLD.business_id, OLD.product_id, OLD.label, OLD.factor, OLD.is_base, OLD.base_label, OLD.pack)
     OR (NEW.is_active AND NOT OLD.is_active) THEN
    RAISE EXCEPTION 'A unit that has been saved cannot change its name or size; save a new version.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.product_units_immutable() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS product_units_immutable ON public.product_units;
CREATE TRIGGER product_units_immutable BEFORE UPDATE ON public.product_units FOR EACH ROW EXECUTE FUNCTION public.product_units_immutable();

-- ── 2. Conversion ───────────────────────────────────────────────────────────
-- p_entered { unit_id, qty, loose? } -> what was entered, with the base quantity. `loose` is base units on top of whole units
-- (a count of "3 cards and 4 tablets"). Raises 22023 with a sentence for the person.
CREATE OR REPLACE FUNCTION public.product_unit_entry(p_business_id uuid, p_product_id uuid, p_entered jsonb, p_allow_inactive boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  u public.product_units%ROWTYPE;
  v_qty numeric; v_loose numeric; v_base numeric;
BEGIN
  IF p_entered IS NULL OR jsonb_typeof(p_entered) <> 'object' THEN RETURN NULL; END IF;
  IF coalesce(p_entered ->> 'unit_id', '') !~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'Choose the unit again.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO u FROM public.product_units
   WHERE id = (p_entered ->> 'unit_id')::uuid AND product_id = p_product_id AND business_id = p_business_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'That unit does not belong to this product. Choose the unit again.' USING ERRCODE = '22023'; END IF;
  IF NOT u.is_active AND NOT p_allow_inactive THEN
    RAISE EXCEPTION 'The packaging of this product has changed, so "%" cannot be used any more. Choose the unit again.', u.label USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_qty := (p_entered ->> 'qty')::numeric;
    v_loose := coalesce((p_entered ->> 'loose')::numeric, 0);
  EXCEPTION WHEN others THEN v_qty := NULL; END;
  IF v_qty IS NULL OR v_loose IS NULL OR v_qty < 0 OR v_loose < 0 OR v_qty <> trunc(v_qty) OR v_loose <> trunc(v_loose) THEN
    RAISE EXCEPTION 'Enter a whole number of %.', u.label USING ERRCODE = '22023';
  END IF;
  v_base := v_qty * u.factor + v_loose;
  IF v_base > 1000000000 THEN RAISE EXCEPTION 'That quantity is too large.' USING ERRCODE = '22023'; END IF;
  RETURN jsonb_build_object('product_id', p_product_id, 'id', u.id, 'label', u.label, 'qty', v_qty::bigint, 'loose', v_loose::bigint,
    'factor', u.factor, 'base', u.base_label, 'pack', u.pack, 'base_qty', v_base::bigint);
END $$;
REVOKE ALL ON FUNCTION public.product_unit_entry(uuid, uuid, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.product_unit_entry(uuid, uuid, jsonb, boolean) TO authenticated, service_role;

-- "2 Boxes", "1 Box": the same rule as unitPlural in apps/carehub/src/lib/productUnits.js.
CREATE OR REPLACE FUNCTION public.unit_plural(p_label text, p_n numeric) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN p_n = 1 THEN p_label WHEN p_label ~* '(s|x|z|ch|sh)$' THEN p_label || 'es'
              WHEN p_label ~* '[^aeiou]y$' THEN regexp_replace(p_label, 'y$', 'ies', 'i') ELSE p_label || 's' END
$$;
REVOKE ALL ON FUNCTION public.unit_plural(text, numeric) FROM PUBLIC, anon, authenticated;

-- ── 3. Saving a product's packaging ─────────────────────────────────────────
-- p_units: [{ label, base: true, purchase, wholesale, retail, dispensing }
--           { label, of: "<smaller unit>", count, purchase, wholesale, retail, dispensing, retail_price, wholesale_price }], any order.
-- [] removes the packaging. p_expected: the active unit ids the screen loaded; when they differ the save is refused.
CREATE OR REPLACE FUNCTION public.save_product_units(p_product_id uuid, p_units jsonb, p_confirm_base boolean DEFAULT false, p_expected uuid[] DEFAULT NULL)
RETURNS SETOF public.product_units LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  p public.products%ROWTYPE;
  v_prices boolean;
  v_now uuid[];
  e jsonb; v_label text; v_of text; v_count numeric; v_n integer := 0;
  v_defs jsonb := '{}'::jsonb;      -- lower(label) -> definition
  v_base text;
  v_left integer; v_done boolean;
  d jsonb; k text; s jsonb; v_factor numeric; v_rp numeric; v_wp numeric;
  o public.product_units%ROWTYPE; v_old_base text; v_id uuid;
  v_before jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to change units.' USING ERRCODE = '42501'; END IF;
  SELECT * INTO p FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND OR NOT (p.business_id IN (SELECT public.current_business_ids()) OR public.is_platform_admin()) THEN
    RAISE EXCEPTION 'Product not found.' USING ERRCODE = 'P0002';
  END IF;
  v_prices := coalesce(public.can_edit_prices(p.business_id), false);
  IF NOT (v_prices OR coalesce(public.can_edit_stock(p.business_id), false) OR coalesce(public.is_business_manager(p.business_id), false)) THEN
    RAISE EXCEPTION 'You are not allowed to change a product''s units. Ask the Owner for the "Edit stock" or "Edit prices" permission.' USING ERRCODE = '42501';
  END IF;
  IF coalesce(p.category, '') = 'Services' AND jsonb_array_length(coalesce(p_units, '[]'::jsonb)) > 0 THEN
    RAISE EXCEPTION 'A service has no packaging.' USING ERRCODE = '22023';
  END IF;
  IF p_units IS NULL OR jsonb_typeof(p_units) <> 'array' OR jsonb_array_length(p_units) > 20 THEN
    RAISE EXCEPTION 'A product can have up to 20 units.' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(array_agg(id ORDER BY id), '{}'), coalesce(jsonb_agg(to_jsonb(x) ORDER BY factor), '[]'::jsonb)
    INTO v_now, v_before FROM public.product_units x WHERE product_id = p.id AND is_active;
  IF p_expected IS NOT NULL AND (SELECT coalesce(array_agg(i ORDER BY i), '{}') FROM unnest(p_expected) i) <> v_now THEN
    RAISE EXCEPTION 'The units of this product were changed on another screen. Close it, open it again and redo your change.' USING ERRCODE = '22023';
  END IF;
  SELECT label INTO v_old_base FROM public.product_units WHERE product_id = p.id AND is_active AND is_base;

  -- Read and check each unit.
  FOR e IN SELECT value FROM jsonb_array_elements(p_units) LOOP
    v_n := v_n + 1;
    IF jsonb_typeof(e) <> 'object' THEN RAISE EXCEPTION 'Unit % is not valid.', v_n USING ERRCODE = '22023'; END IF;
    v_label := regexp_replace(btrim(coalesce(e ->> 'label', '')), '\s+', ' ', 'g');
    IF v_label = '' OR length(v_label) > 40 THEN RAISE EXCEPTION 'Give each unit a name of up to 40 characters.' USING ERRCODE = '22023'; END IF;
    IF v_defs ? lower(v_label) THEN RAISE EXCEPTION '"%" is listed twice.', v_label USING ERRCODE = '22023'; END IF;
    v_rp := NULL; v_wp := NULL;
    BEGIN
      v_rp := round(nullif(btrim(coalesce(e ->> 'retail_price', '')), '')::numeric, 2);
      v_wp := round(nullif(btrim(coalesce(e ->> 'wholesale_price', '')), '')::numeric, 2);
    EXCEPTION WHEN others THEN RAISE EXCEPTION 'The price of a % is not a valid amount.', v_label USING ERRCODE = '22023'; END;
    IF coalesce(v_rp, 1) <= 0 OR coalesce(v_wp, 1) <= 0 OR greatest(v_rp, v_wp) > 1000000000 THEN
      RAISE EXCEPTION 'The price of a % must be above zero.', v_label USING ERRCODE = '22023';
    END IF;
    IF coalesce(e ->> 'base', '') = 'true' THEN
      IF v_base IS NOT NULL THEN RAISE EXCEPTION 'A product has one smallest unit; "%" and "%" are both marked.', v_base, v_label USING ERRCODE = '22023'; END IF;
      v_base := v_label;
      s := jsonb_build_object('label', v_label, 'base', true, 'factor', 1, 'pack', '');
      v_rp := NULL; v_wp := NULL;
    ELSE
      v_of := lower(regexp_replace(btrim(coalesce(e ->> 'of', '')), '\s+', ' ', 'g'));
      BEGIN v_count := (e ->> 'count')::numeric; EXCEPTION WHEN others THEN v_count := NULL; END;
      IF v_count IS NULL OR v_count <> trunc(v_count) OR v_count <= 0 OR v_count > 1000000 THEN
        RAISE EXCEPTION 'Enter how many are in one %: a whole number above zero.', v_label USING ERRCODE = '22023';
      END IF;
      IF v_of = '' THEN RAISE EXCEPTION 'Say what one % contains.', v_label USING ERRCODE = '22023'; END IF;
      IF v_of = lower(v_label) THEN RAISE EXCEPTION 'A % cannot contain itself.', v_label USING ERRCODE = '22023'; END IF;
      s := jsonb_build_object('label', v_label, 'base', false, 'of', v_of, 'count', v_count);
      -- Offered for sale only with its own price; never worked out from another.
      IF (coalesce(e ->> 'retail', '') = 'true' OR coalesce(e ->> 'dispensing', '') = 'true') AND v_rp IS NULL THEN
        RAISE EXCEPTION 'Enter the retail price of a %, or do not sell it at retail.', v_label USING ERRCODE = '22023';
      END IF;
      IF coalesce(e ->> 'wholesale', '') = 'true' AND v_wp IS NULL THEN
        RAISE EXCEPTION 'Enter the wholesale price of a %, or do not sell it at wholesale.', v_label USING ERRCODE = '22023';
      END IF;
    END IF;
    v_defs := v_defs || jsonb_build_object(lower(v_label), s || jsonb_build_object('n', v_n,
      'purchase', coalesce(e ->> 'purchase', '') = 'true', 'wholesale', coalesce(e ->> 'wholesale', '') = 'true',
      'retail', coalesce(e ->> 'retail', '') = 'true', 'dispensing', coalesce(e ->> 'dispensing', '') = 'true', 'rp', v_rp, 'wp', v_wp));
  END LOOP;
  IF v_n > 0 AND v_base IS NULL THEN RAISE EXCEPTION 'Choose the smallest unit: the one your stock is counted in.' USING ERRCODE = '22023'; END IF;

  -- Factors, smallest upwards. A unit that cannot be worked out contains an unknown unit or goes round in a circle.
  LOOP
    v_done := true; v_left := 0;
    FOR k, d IN SELECT key, value FROM jsonb_each(v_defs) LOOP
      CONTINUE WHEN d ? 'factor';
      s := v_defs -> (d ->> 'of');
      IF s IS NULL THEN RAISE EXCEPTION 'A % contains "%", which is not one of this product''s units.', d ->> 'label', d ->> 'of' USING ERRCODE = '22023'; END IF;
      IF NOT s ? 'factor' THEN v_left := v_left + 1; CONTINUE; END IF;
      v_factor := (d ->> 'count')::numeric * (s ->> 'factor')::numeric;
      IF v_factor > 1000000 THEN RAISE EXCEPTION 'One % would hold more than 1,000,000 %. Check the numbers.', d ->> 'label', v_base USING ERRCODE = '22023'; END IF;
      v_defs := v_defs || jsonb_build_object(k, d || jsonb_build_object('factor', v_factor, 'of_label', s ->> 'label',
        'pack', (d ->> 'count') || ' ' || public.unit_plural(s ->> 'label', (d ->> 'count')::numeric) || ' per ' || (d ->> 'label')
                || CASE WHEN s ->> 'pack' <> '' THEN '; ' || (s ->> 'pack') ELSE '' END));
      v_done := false;
    END LOOP;
    EXIT WHEN v_left = 0;
    IF v_done THEN RAISE EXCEPTION 'These units go round in a circle: each must contain a smaller one, down to %.', v_base USING ERRCODE = '22023'; END IF;
  END LOOP;

  -- What today's stock figure means is stated by a person, never assumed.
  IF v_base IS NOT NULL AND coalesce(p.stock, 0) <> 0 AND lower(coalesce(v_old_base, '')) <> lower(v_base) AND NOT coalesce(p_confirm_base, false) THEN
    RAISE EXCEPTION 'CONFIRM_BASE: % has % in stock. Confirm that this number is counted in %.', p.name, p.stock, v_base USING ERRCODE = '22023';
  END IF;

  -- Switch off what is gone or redefined, then add; unchanged versions keep their id and take new prices and uses.
  FOR o IN SELECT * FROM public.product_units WHERE product_id = p.id AND is_active LOOP
    d := v_defs -> lower(o.label);
    IF NOT v_prices AND (d IS NULL AND (o.retail_price IS NOT NULL OR o.wholesale_price IS NOT NULL)
       OR d IS NOT NULL AND ((d ->> 'rp')::numeric IS DISTINCT FROM o.retail_price OR (d ->> 'wp')::numeric IS DISTINCT FROM o.wholesale_price)) THEN
      RAISE EXCEPTION 'You are not allowed to change selling prices, so the price of a % must stay as it is.', o.label USING ERRCODE = '42501';
    END IF;
    IF d IS NOT NULL AND d ->> 'label' = o.label AND (d ->> 'factor')::int = o.factor AND (d ->> 'base')::boolean = o.is_base
       AND o.base_label = v_base AND d ->> 'pack' = o.pack THEN
      UPDATE public.product_units SET for_purchase = (d ->> 'purchase')::boolean, for_wholesale = (d ->> 'wholesale')::boolean,
        for_retail = (d ->> 'retail')::boolean, for_dispensing = (d ->> 'dispensing')::boolean, retail_price = (d ->> 'rp')::numeric,
        wholesale_price = (d ->> 'wp')::numeric, sort_order = (d ->> 'n')::int, updated_at = now() WHERE id = o.id;
      v_defs := v_defs || jsonb_build_object(lower(o.label), d || '{"kept": true}'::jsonb);
    ELSE
      UPDATE public.product_units SET is_active = false, deactivated_at = now(), updated_at = now() WHERE id = o.id;
      IF d IS NOT NULL THEN v_defs := v_defs || jsonb_build_object(lower(o.label), d || jsonb_build_object('was', o.id)); END IF;
    END IF;
  END LOOP;
  FOR k, d IN SELECT key, value FROM jsonb_each(v_defs) LOOP
    CONTINUE WHEN d ? 'kept';
    IF NOT v_prices AND NOT d ? 'was' AND (d ->> 'rp' IS NOT NULL OR d ->> 'wp' IS NOT NULL) THEN
      RAISE EXCEPTION 'You are not allowed to set selling prices. Leave the price of a % empty, or ask the Owner.', d ->> 'label' USING ERRCODE = '42501';
    END IF;
    INSERT INTO public.product_units (business_id, product_id, label, factor, contains_label, contains_count, is_base, base_label, pack,
      for_purchase, for_wholesale, for_retail, for_dispensing, retail_price, wholesale_price, sort_order, created_by)
    VALUES (p.business_id, p.id, d ->> 'label', (d ->> 'factor')::int, d ->> 'of_label', (d ->> 'count')::int, (d ->> 'base')::boolean, v_base, d ->> 'pack',
      (d ->> 'purchase')::boolean, (d ->> 'wholesale')::boolean, (d ->> 'retail')::boolean, (d ->> 'dispensing')::boolean,
      (d ->> 'rp')::numeric, (d ->> 'wp')::numeric, (d ->> 'n')::int, auth.uid())
    RETURNING id INTO v_id;
    IF d ? 'was' THEN UPDATE public.product_units SET replaced_by = v_id WHERE id = (d ->> 'was')::uuid; END IF;
    INSERT INTO public.business_units (business_id, name, created_by)
    SELECT p.business_id, d ->> 'label', auth.uid()
     WHERE lower(d ->> 'label') NOT IN ('carton', 'box', 'pack', 'card', 'strip', 'bottle', 'sachet', 'tablet', 'capsule', 'piece')
    ON CONFLICT DO NOTHING;
  END LOOP;

  INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (auth.uid(), CASE WHEN public.is_business_owner(p.business_id) THEN 'owner' ELSE 'staff' END, p.business_id, 'product.units_changed', 'product', p.id,
    jsonb_build_object('name', p.name, 'stock', p.stock, 'before', v_before,
      'after', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY factor), '[]'::jsonb) FROM public.product_units x WHERE product_id = p.id AND is_active)));
  RETURN QUERY SELECT * FROM public.product_units WHERE product_id = p.id AND is_active ORDER BY factor, sort_order;
END $$;
REVOKE ALL ON FUNCTION public.save_product_units(uuid, jsonb, boolean, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_product_units(uuid, jsonb, boolean, uuid[]) TO authenticated;

-- ── 4. What was typed, on stock records ─────────────────────────────────────
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS entered jsonb;
ALTER TABLE public.stock_validation_items ADD COLUMN IF NOT EXISTS entered jsonb;
ALTER TABLE public.stock_transfer_lines ADD COLUMN IF NOT EXISTS entered jsonb;
COMMENT ON COLUMN public.stock_movements.entered IS 'The unit and quantity typed, when not the base unit: { id, label, qty, loose, factor, base, pack, base_qty }. quantity is always base units. carehub_20270432.';

-- Set only by the functions below, for the rest of their transaction. A client cannot write the column: it is replaced here.
CREATE OR REPLACE FUNCTION public.stamp_entered_unit() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v jsonb := nullif(current_setting('carehub.entered', true), '')::jsonb;
  v_product text := coalesce(to_jsonb(NEW) ->> 'product_id', to_jsonb(NEW) ->> 'from_product_id');
BEGIN
  NEW.entered := CASE WHEN v IS NOT NULL AND (v_product IS NULL OR v ->> 'product_id' = v_product) THEN v - 'product_id' END;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.stamp_entered_unit() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS stamp_entered_unit ON public.stock_movements;
CREATE TRIGGER stamp_entered_unit BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.stamp_entered_unit();
DROP TRIGGER IF EXISTS stamp_entered_unit ON public.stock_validation_items;
CREATE TRIGGER stamp_entered_unit BEFORE INSERT ON public.stock_validation_items FOR EACH ROW EXECUTE FUNCTION public.stamp_entered_unit();
DROP TRIGGER IF EXISTS stamp_entered_unit ON public.stock_transfer_lines;
CREATE TRIGGER stamp_entered_unit BEFORE INSERT ON public.stock_transfer_lines FOR EACH ROW EXECUTE FUNCTION public.stamp_entered_unit();

-- Converts, remembers what was typed for the trigger above, and returns the base quantity.
CREATE OR REPLACE FUNCTION public.begin_unit_entry(p_business_id uuid, p_product_id uuid, p_entered jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE v jsonb := public.product_unit_entry(p_business_id, p_product_id, p_entered);
BEGIN
  PERFORM set_config('carehub.entered', coalesce(v::text, ''), true);
  RETURN (v ->> 'base_qty')::integer;
END $$;
REVOKE ALL ON FUNCTION public.begin_unit_entry(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.begin_unit_entry(uuid, uuid, jsonb) TO authenticated, service_role;

-- receive_stock with the quantity as typed: { unit_id, qty, loose? }.
CREATE OR REPLACE FUNCTION public.receive_stock_in_unit(
  p_business_id uuid, p_product_id uuid, p_entered jsonb, p_movement_type text, p_idempotency_key text, p_source_type text DEFAULT NULL,
  p_source_id text DEFAULT NULL, p_source_line_id text DEFAULT NULL, p_reason text DEFAULT NULL, p_batch_number text DEFAULT NULL,
  p_expiry_date date DEFAULT NULL, p_date_received date DEFAULT NULL, p_supplier text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE v_base integer; v_out jsonb;
BEGIN
  v_base := public.begin_unit_entry(p_business_id, p_product_id, p_entered);
  v_out := public.receive_stock(p_business_id, p_product_id, v_base, p_movement_type, p_idempotency_key, p_source_type, p_source_id,
    p_source_line_id, p_reason, p_batch_number, p_expiry_date, p_date_received, p_supplier);
  PERFORM set_config('carehub.entered', '', true);
  RETURN v_out || jsonb_build_object('base_qty', v_base);
END $$;
REVOKE ALL ON FUNCTION public.receive_stock_in_unit(uuid, uuid, jsonb, text, text, text, text, text, text, text, date, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_stock_in_unit(uuid, uuid, jsonb, text, text, text, text, text, text, text, date, date, text) TO authenticated;

DO $$
BEGIN
  IF to_regprocedure('public.adjust_stock_batch(uuid, uuid, integer, text, text)') IS NOT NULL THEN
    EXECUTE $f$
      CREATE OR REPLACE FUNCTION public.adjust_stock_batch_in_unit(p_batch_id uuid, p_business_id uuid, p_entered jsonb, p_reason text DEFAULT NULL, p_moved_by text DEFAULT NULL)
      RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $b$
      DECLARE v_product uuid; v_out integer; v_base integer;
      BEGIN
        SELECT product_id INTO v_product FROM public.stock_batches WHERE id = p_batch_id AND business_id = p_business_id;
        v_base := public.begin_unit_entry(p_business_id, v_product, p_entered);
        v_out := public.adjust_stock_batch(p_batch_id, p_business_id, v_base, p_reason, p_moved_by);
        PERFORM set_config('carehub.entered', '', true);
        RETURN v_out;
      END $b$ $f$;
    REVOKE ALL ON FUNCTION public.adjust_stock_batch_in_unit(uuid, uuid, jsonb, text, text) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.adjust_stock_batch_in_unit(uuid, uuid, jsonb, text, text) TO authenticated;
  END IF;
  IF to_regprocedure('public.transfer_stock_batch(uuid, uuid, uuid, integer, text)') IS NOT NULL THEN
    EXECUTE $f$
      CREATE OR REPLACE FUNCTION public.transfer_stock_batch_in_unit(p_batch_id uuid, p_business_id uuid, p_to_location_id uuid, p_entered jsonb, p_moved_by text DEFAULT NULL)
      RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $b$
      DECLARE v_product uuid; v_out uuid; v_base integer;
      BEGIN
        SELECT product_id INTO v_product FROM public.stock_batches WHERE id = p_batch_id AND business_id = p_business_id;
        v_base := public.begin_unit_entry(p_business_id, v_product, p_entered);
        v_out := public.transfer_stock_batch(p_batch_id, p_business_id, p_to_location_id, v_base, p_moved_by);
        PERFORM set_config('carehub.entered', '', true);
        RETURN v_out;
      END $b$ $f$;
    REVOKE ALL ON FUNCTION public.transfer_stock_batch_in_unit(uuid, uuid, uuid, jsonb, text) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.transfer_stock_batch_in_unit(uuid, uuid, uuid, jsonb, text) TO authenticated;
  END IF;
END $$;

-- A stock count line: `entered` is the adjustment as typed ("add 3 cards"); its base quantity must be the line's adjustment.
CREATE OR REPLACE FUNCTION public.begin_count_entry(p_business_id uuid, p_product_id uuid, p_item jsonb, p_delta integer) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
BEGIN
  IF jsonb_typeof(p_item -> 'entered') IS DISTINCT FROM 'object' THEN PERFORM set_config('carehub.entered', '', true); RETURN; END IF;
  IF public.begin_unit_entry(p_business_id, p_product_id, p_item -> 'entered') IS DISTINCT FROM abs(p_delta) THEN
    RAISE EXCEPTION 'COUNT_INVALID: The adjustment for % does not match its unit. Enter it again.', coalesce(p_item ->> 'product_name', 'a product')
      USING ERRCODE = 'check_violation';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.begin_count_entry(uuid, uuid, jsonb, integer) FROM PUBLIC, anon, authenticated;

-- A branch transfer line may be typed in a unit; qty is then worked out here.
CREATE OR REPLACE FUNCTION public.begin_transfer_entry(p_business_id uuid, p_product_id uuid, p_line jsonb, p_qty integer) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
BEGIN
  IF jsonb_typeof(p_line -> 'entered') IS DISTINCT FROM 'object' THEN PERFORM set_config('carehub.entered', '', true); RETURN; END IF;
  IF public.begin_unit_entry(p_business_id, p_product_id, p_line -> 'entered') IS DISTINCT FROM p_qty THEN
    RAISE EXCEPTION 'The quantity of an item does not match its unit. Enter it again.' USING ERRCODE = '22023';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.begin_transfer_entry(uuid, uuid, jsonb, integer) FROM PUBLIC, anon, authenticated;

-- ── 5. Sales ────────────────────────────────────────────────────────────────
-- The price guard: is this line at its unit's own listed price?
CREATE OR REPLACE FUNCTION public.sale_unit_price_listed(p_item jsonb, p_product_id text, p_business_id uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE v_price numeric; v_unit jsonb := p_item -> 'unit';
BEGIN
  IF jsonb_typeof(v_unit) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
  v_price := round((v_unit ->> 'price')::numeric, 2);
  RETURN EXISTS (
    SELECT 1 FROM public.product_units u JOIN public.products p ON p.id = u.product_id
     WHERE u.id::text = v_unit ->> 'id' AND u.product_id::text = p_product_id AND u.business_id = p_business_id
       AND abs((p_item ->> 'price')::numeric * u.factor - v_price) <= 0.005
       AND CASE WHEN u.is_base THEN v_price IN (coalesce(p.price, 0), p.wholesale_price)
                ELSE (u.for_retail OR u.for_dispensing) AND v_price = u.retail_price OR u.for_wholesale AND v_price = u.wholesale_price END);
EXCEPTION WHEN others THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION public.sale_unit_price_listed(jsonb, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sale_unit_price_listed(jsonb, text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.sales_stamp_units() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_items jsonb; v_old jsonb := '[]'::jsonb; v_out jsonb := '[]'::jsonb;
  l jsonb; u public.product_units%ROWTYPE; v_unit jsonb; v_name text; v_qty numeric; v_price numeric; v_uprice numeric; v_uqty numeric;
BEGIN
  IF NEW.items IS NULL OR position('"unit' IN replace(NEW.items::text, '\', '')) = 0 THEN RETURN NEW; END IF;
  v_items := public.sale_items_array(NEW.items);
  IF TG_OP = 'UPDATE' THEN v_old := public.sale_items_array(OLD.items); END IF;
  FOR l IN SELECT value FROM jsonb_array_elements(v_items) LOOP
    v_unit := l -> 'unit';
    IF jsonb_typeof(v_unit) IS DISTINCT FROM 'object' THEN v_out := v_out || jsonb_build_array(l - 'unit'); CONTINUE; END IF;
    v_name := coalesce(l ->> 'name', 'A product');
    BEGIN
      v_qty := (l ->> 'qty')::numeric; v_price := (l ->> 'price')::numeric;
      v_uqty := (v_unit ->> 'qty')::numeric; v_uprice := round((v_unit ->> 'price')::numeric, 2);
    EXCEPTION WHEN others THEN v_qty := NULL; END;
    SELECT * INTO u FROM public.product_units
     WHERE id::text = v_unit ->> 'id' AND product_id::text = l ->> 'id' AND business_id = NEW.business_id;
    IF NOT FOUND THEN
      -- The product was removed or merged since: the line keeps what it recorded, and only that.
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_old) o WHERE o -> 'unit' = v_unit AND o -> 'qty' = l -> 'qty') THEN
        v_out := v_out || jsonb_build_array(l); CONTINUE;
      END IF;
      RAISE EXCEPTION '%: that unit does not belong to this product. Choose the unit again.', v_name USING ERRCODE = '22023';
    END IF;
    IF TG_OP = 'INSERT' AND NOT u.is_active AND NOT coalesce(NEW.is_on_hold, false)
       AND NOT (NEW.created_at IS NOT NULL AND NEW.created_at::timestamp < u.deactivated_at AT TIME ZONE 'UTC') THEN
      RAISE EXCEPTION '%: its packaging has changed, so "%" cannot be sold any more. Choose the unit again.', v_name, u.label USING ERRCODE = '22023';
    END IF;
    IF v_qty IS NULL OR v_price IS NULL OR v_uqty IS NULL OR v_uprice IS NULL OR v_uqty <= 0 OR v_uqty <> trunc(v_uqty)
       OR v_qty <> v_uqty * u.factor OR abs(v_price * u.factor - v_uprice) > 0.005 THEN
      IF TG_OP = 'INSERT' THEN
        RAISE EXCEPTION '%: the quantity or price does not match its unit (% % is % %). Remove the line and add it again.',
          v_name, coalesce(v_uqty, 0), u.label, coalesce(v_uqty, 0) * u.factor, u.base_label USING ERRCODE = '22023';
      END IF;
      -- An edit made without units (an older screen): the base quantity and price are the facts.
      IF v_qty IS NULL OR v_price IS NULL OR v_qty % u.factor <> 0 THEN v_out := v_out || jsonb_build_array(l - 'unit'); CONTINUE; END IF;
      v_uqty := v_qty / u.factor; v_uprice := round(v_price * u.factor, 2);
    END IF;
    v_out := v_out || jsonb_build_array(l || jsonb_build_object('unit', jsonb_build_object(
      'id', u.id, 'label', u.label, 'qty', v_uqty::bigint, 'factor', u.factor, 'price', v_uprice, 'base', u.base_label, 'pack', u.pack,
      'base_qty', v_qty::bigint, 'line_total', round(v_uqty * v_uprice, 2))));
  END LOOP;
  NEW.items := CASE WHEN jsonb_typeof(NEW.items) = 'string' THEN to_jsonb(v_out::text) ELSE v_out END;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.sales_stamp_units() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS sales_stamp_units ON public.sales;
CREATE TRIGGER sales_stamp_units BEFORE INSERT OR UPDATE OF items ON public.sales FOR EACH ROW EXECUTE FUNCTION public.sales_stamp_units();

-- ── 6. Purchases ────────────────────────────────────────────────────────────
-- Cost per base unit of a line: from the unit's own cost when there is one (kept to 10 places so the line value is exact).
-- p_old: the same line as recorded, on an edit; its cost keeps its places even when an older screen sends the line without a unit.
CREATE OR REPLACE FUNCTION public.purchase_line_cost(p_business_id uuid, p_line jsonb, p_old jsonb DEFAULT NULL) RETURNS numeric
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE v_factor integer; v_cost numeric := public.purchase_num(p_line -> 'unit' ->> 'cost');
BEGIN
  SELECT factor INTO v_factor FROM public.product_units
   WHERE id::text = p_line -> 'unit' ->> 'id' AND product_id::text = p_line ->> 'product_id' AND business_id = p_business_id;
  IF v_factor IS NULL THEN
    RETURN round(public.purchase_num(p_line ->> 'cost'), CASE WHEN jsonb_typeof(p_old -> 'unit') = 'object' THEN 10 ELSE 2 END);
  END IF;
  RETURN round(CASE WHEN v_cost > 0 THEN round(v_cost, 2) / v_factor ELSE public.purchase_num(p_line ->> 'cost') END, 10);
END $$;
-- { unit: {...} } to add to a stored line, or {}. The base quantity decides: a part delivery of half a carton has no carton.
CREATE OR REPLACE FUNCTION public.purchase_line_unit(p_business_id uuid, p_line jsonb, p_old jsonb, p_qty numeric, p_cost numeric, p_product_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE u public.product_units%ROWTYPE; v_unit jsonb := CASE WHEN p_line ? 'unit' THEN p_line -> 'unit' ELSE p_old -> 'unit' END;
BEGIN
  IF jsonb_typeof(v_unit) IS DISTINCT FROM 'object' THEN RETURN '{}'::jsonb; END IF;
  SELECT * INTO u FROM public.product_units WHERE id::text = v_unit ->> 'id' AND product_id = p_product_id AND business_id = p_business_id;
  IF NOT FOUND THEN
    IF NOT p_line ? 'unit' THEN RETURN '{}'::jsonb; END IF;
    RAISE EXCEPTION '%: that unit does not belong to this product. Choose the unit again.', coalesce(p_line ->> 'name', 'A line') USING ERRCODE = '22023';
  END IF;
  IF NOT u.is_active AND p_old -> 'unit' ->> 'id' IS DISTINCT FROM u.id::text AND NOT coalesce(p_line ->> 'ordered_unit', '') = 'true' THEN
    RAISE EXCEPTION '%: its packaging has changed, so "%" cannot be used any more. Choose the unit again.', coalesce(p_line ->> 'name', 'A line'), u.label USING ERRCODE = '22023';
  END IF;
  IF p_qty % u.factor <> 0 THEN RETURN '{}'::jsonb; END IF;
  RETURN jsonb_build_object('unit', jsonb_build_object('id', u.id, 'label', u.label, 'qty', (p_qty / u.factor)::bigint, 'factor', u.factor,
    'cost', round(p_cost * u.factor, 2), 'base', u.base_label, 'pack', u.pack, 'base_qty', p_qty::bigint, 'line_total', round(p_qty * p_cost, 2)));
END $$;
REVOKE ALL ON FUNCTION public.purchase_line_cost(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_line_unit(uuid, jsonb, jsonb, numeric, numeric, uuid) FROM PUBLIC, anon, authenticated;

-- ── 7. The live functions, changed at exact places ──────────────────────────
-- Each fragment must be found the stated number of times, or the migration stops and changes nothing.
CREATE OR REPLACE FUNCTION pg_temp.patch(p_fn regprocedure, p_marker text, VARIADIC p_edits text[]) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE v text := pg_get_functiondef(p_fn); i integer; n integer;
BEGIN
  IF position(p_marker IN v) > 0 THEN RETURN; END IF;  -- already done
  FOR i IN 1 .. array_length(p_edits, 1) / 3 LOOP
    n := (length(v) - length(replace(v, p_edits[i * 3 - 1], ''))) / length(p_edits[i * 3 - 1]);
    IF n <> p_edits[i * 3 - 2]::int THEN
      RAISE EXCEPTION 'carehub_20270432: % is not as expected (part % found % times): %', p_fn, i, n, p_edits[i * 3 - 1];
    END IF;
    v := replace(v, p_edits[i * 3 - 1], p_edits[i * 3]);
  END LOOP;
  EXECUTE v;
END $$;

-- A line sold in a unit is held to that unit's own price: 10 tablets at the tablet price is not a card.
SELECT pg_temp.patch('public.guard_sale_item_prices()', 'sale_unit_price_listed',
  '1', 'IF v_line_price IS DISTINCT FROM coalesce(v_catalog_price, 0)',
       'IF (CASE WHEN jsonb_typeof(v_item -> ''unit'') = ''object'' THEN NOT public.sale_unit_price_listed(v_item, v_product_id::text, NEW.business_id)
            ELSE v_line_price IS DISTINCT FROM coalesce(v_catalog_price, 0)',
  '1', 'AND (v_wholesale_price IS NULL OR v_line_price IS DISTINCT FROM v_wholesale_price)',
       'AND (v_wholesale_price IS NULL OR v_line_price IS DISTINCT FROM v_wholesale_price) END)');

SELECT pg_temp.patch('public.edit_sale(uuid, jsonb, numeric, uuid, text, text, jsonb, text)', 'sale_unit_price_listed',
  '1', $f$                               OR round(p.wholesale_price, 2) = round((n ->> 'price')::numeric, 2)))
$f$, $f$                               OR round(p.wholesale_price, 2) = round((n ->> 'price')::numeric, 2)))
       AND NOT public.sale_unit_price_listed(n, n ->> 'id', v_sale.business_id)
$f$);

SELECT pg_temp.patch('public.record_purchase(uuid, text, text, date, date, text, numeric, jsonb)', 'purchase_line_unit',
  '1', $f$v_cost := round(public.purchase_num(e ->> 'cost'), 2);$f$, $f$v_cost := public.purchase_line_cost(v_biz, e);$f$,
  '1', $f$'expiry', v_expiry::text, 'barcode', v_barcode, 'cat', v_cat, 'product_id', e ->> 'product_id'));
    v_total := v_total + round(v_qty * v_cost, 2);$f$,
       $f$'expiry', v_expiry::text, 'barcode', v_barcode, 'cat', v_cat, 'product_id', e ->> 'product_id')
      || jsonb_strip_nulls(jsonb_build_object('unit', e -> 'unit', 'ordered_unit', e -> 'ordered_unit')));
    v_total := v_total + round(v_qty * v_cost, 2);$f$,
  '1', 'UPDATE public.products SET cost_price = v_cost WHERE id = v_pid;', 'UPDATE public.products SET cost_price = round(v_cost, 4) WHERE id = v_pid;',
  '1', $f$'product_id', v_pid, 'batch_id', v_batch_id, 'ledger_base', 0));$f$,
       $f$'product_id', v_pid, 'batch_id', v_batch_id, 'ledger_base', 0) || public.purchase_line_unit(v_biz, l, NULL, v_qty, v_cost, v_pid));$f$);

SELECT pg_temp.patch('public.edit_purchase(uuid, text, date, date, text, jsonb, numeric, text, text, integer, numeric, boolean)', 'purchase_line_unit',
  '1', $f$v_cost := round(public.purchase_num(e ->> 'cost'), 2);$f$, $f$v_cost := public.purchase_line_cost(v_biz, e, v_old_map -> (e ->> 'id'));$f$,
  '1', $f$v_cost <> round(public.purchase_num(o ->> 'cost'), 2)$f$, $f$v_cost <> round(public.purchase_num(o ->> 'cost'), CASE WHEN 'object' IN (jsonb_typeof(e -> 'unit'), jsonb_typeof(o -> 'unit')) THEN 10 ELSE 2 END)$f$,
  '1', 'UPDATE public.products SET cost_price = v_cost WHERE id = v_pid;', 'UPDATE public.products SET cost_price = round(v_cost, 4) WHERE id = v_pid;',
  '1', $f$'product_id', v_pid, 'batch_id', v_batch_id, 'ledger_base', v_base));$f$,
       $f$'product_id', v_pid, 'batch_id', v_batch_id, 'ledger_base', v_base) || public.purchase_line_unit(v_biz, e, o, v_qty, v_cost, v_pid));$f$,
  '2', $f$'barcode', nullif(btrim(coalesce(x ->> 'barcode', '')), ''), 'product_id', x ->> 'product_id') ORDER BY n), '[]')$f$,
       $f$'barcode', nullif(btrim(coalesce(x ->> 'barcode', '')), ''), 'product_id', x ->> 'product_id', 'unit', x -> 'unit') ORDER BY n), '[]')$f$);

SELECT pg_temp.patch('public.save_stock_validation_session(uuid, uuid, text, integer, integer, jsonb, text, boolean)', 'begin_count_entry',
  '1', $f$    v_seen := CASE WHEN coalesce(v_item ->> 'previous_stock', '')$f$,
       $f$    PERFORM public.begin_count_entry(p_business_id, v_product, v_item, v_delta);
    v_seen := CASE WHEN coalesce(v_item ->> 'previous_stock', '')$f$);

SELECT pg_temp.patch('public.send_stock_transfer(uuid, uuid, jsonb, text)', 'begin_transfer_entry',
  '1', $f$    insert into public.stock_transfer_lines (transfer_id,$f$,
       $f$    perform public.begin_transfer_entry(p_from_branch_id, v_prod.id, v_line, v_qty);
    insert into public.stock_transfer_lines (transfer_id,$f$);

DO $$
BEGIN
  IF to_regprocedure('public.purchase_order_items(uuid, jsonb)') IS NULL THEN
    RAISE NOTICE 'carehub_20270432: purchase orders (20270419) are not installed; that part is skipped';
    RETURN;
  END IF;
  PERFORM pg_temp.patch('public.purchase_order_items(uuid, jsonb)', 'purchase_line_unit',
    '1', $f$v_cost := round(public.purchase_num(e ->> 'cost'), 2);$f$, $f$v_cost := public.purchase_line_cost(p_business, e);$f$,
    '1', $f$'barcode', v_barcode, 'cat', v_cat));$f$,
         $f$'barcode', v_barcode, 'cat', v_cat) || CASE WHEN v_pid IS NULL THEN '{}'::jsonb ELSE public.purchase_line_unit(p_business, e || '{"ordered_unit": true}', NULL, v_qty, v_cost, v_pid)
        || CASE WHEN jsonb_typeof(e -> 'unit') = 'object' THEN '{"ordered_unit": true}'::jsonb ELSE '{}'::jsonb END END);$f$);
END $$;

-- Product history shows how a movement was entered ("2 Cartons") beside its stock units.
DO $$
BEGIN
  IF to_regprocedure('public.get_product_movements(uuid, uuid, timestamptz, timestamptz, text[], integer, integer)') IS NULL THEN
    RAISE NOTICE 'carehub_20270432: product movement history (20270321) is not installed; that part is skipped';
    RETURN;
  END IF;
  PERFORM pg_temp.patch('public.get_product_movements(uuid, uuid, timestamptz, timestamptz, text[], integer, integer)', 'm.entered',
    '1', 'm.source_type, m.reason AS notes,', 'm.source_type, m.reason AS notes, m.entered,');
END $$;

COMMIT;
