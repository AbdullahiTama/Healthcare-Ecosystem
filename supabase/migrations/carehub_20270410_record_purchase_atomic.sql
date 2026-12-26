-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270410_record_purchase_atomic
-- Recording a purchase adds every line to Inventory in ONE database transaction, or saves nothing.
-- Reported 2026-12 by Al-Jazeera Pharmacy and Cosmetics: purchases were saved while some lines never reached
-- Inventory ("Not added to Inventory: … Add their stock from Inventory"), and the form was cleared.
-- Docs:  docs/architecture/Purchase-Inventory-Sync.md
-- Tests: scripts/db-tests/purchaseInventorySync.pglite.mjs (PGlite)
--
-- Status: APPLIED 2026-12-26 with the owner's approval (version 20261226194915), first of 20270410 → 20270419 → 20270420
--   → 20270421 → 20270422. Applied text md5 0c75864c3e64bcab762bc36f9c06f7ec. Written and tested on PGlite 2026-12-19.
--   Applied text = this file with the comments outside function bodies and the blank lines removed (bodies byte for
--   byte); every body's md5 matched this file after applying, and the VERIFY block below passed.
-- Requires (all applied live): apply_stock_change / stock ledger (carehub_20261223_receive_stock),
--   can_edit_purchases (carehub_20261229), can_view_cost_price (carehub_20270202), can_edit_prices (carehub_20270221),
--   can_edit_stock (carehub_20270303_product_stock_guard), can_add_products (carehub_20270304), pos_actor and
--   current_business_ids / is_business_owner.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY (root cause)
-- Record Purchase was assembled in the browser (recordPurchase.js) from many separate requests: insert the purchase,
-- then for each product create it or update its price and cost, then one receive_stock request per line, then the
-- "we owe" debt. Each request committed on its own. Any one failing (a dropped mobile connection, a product tracked by
-- batch whose batch was missing, a permission or plan refusal on a new product) left the purchase saved with some or
-- all of its lines never received. The page then cleared the draft and told the person to add the stock by hand,
-- and nothing remembered which lines were missing.
--
-- WHAT
-- 1. record_purchase(business, request_key, supplier, supply_date, due_date, notes, amount_paid, items): SECURITY
--    DEFINER, one transaction. Validates the header and every line first, then for each line with a quantity:
--      - finds the product: the product picked on the line (must belong to the business), else the one product with
--        that barcode, else the one product with that exact name (case and repeated spaces ignored; never a fuzzy
--        match). Two products with the same name: refused, the person picks one. No match: a new product is created
--        once (later lines of the same name reuse it), which needs "Add products" and a plan that is not expired and
--        has room (products_enforce_plan does not see inserts made inside a SECURITY DEFINER function, so the same
--        rules are applied here, as restore_deleted_products does);
--      - a new product gets the category, barcode, cost and the prices entered; only when no price was entered does
--        it get the usual 50% retail markup (as before). It is created at stock 0 and the units arrive through the
--        ledger below, so they are journalled as this purchase, never as opening stock;
--      - an existing product's cost becomes this purchase's unit cost; its selling prices change only for lines the
--        app marks apply_price (a price the person entered that differs from the product's) AND only when the caller
--        has "Edit prices" (can_edit_prices). Without it the purchase is still recorded and the result lists the
--        products whose price was left unchanged (prices_skipped);
--      - a product tracked by batch needs the line's batch number (and expiry, for batch_expiry), else the whole
--        purchase is refused naming the line, before anything is saved;
--      - a line with a batch number or expiry creates its stock_batches row (product, batch, expiry, received date =
--        supply date, supplier, received_by from the login, and the purchase + line it came from), then the units
--        go through apply_stock_change: movement purchase_receipt, qty before/after, source purchase/<id>/<line id>,
--        batch, reason "Purchase from <supplier>", actor from the login, idempotency key purchase:<id>:<line id>
--        (the same key format the browser used, so a line can never be received twice).
--    Then the purchase row (items carry product_id, batch_id, ledger_base 0 for every line), the "we owe" debt for any
--    balance, and an audit_log row (purchase.recorded). Any error rolls ALL of it back: nothing is half-recorded.
--    p_request_key makes it safe to retry: a request that already succeeded (the answer was lost on a bad connection,
--    or the button was pressed twice) returns the purchase it recorded and changes nothing (replayed: true).
-- 2. For purchases recorded before this fix, whose lines may have failed:
--      - purchase_line_sync_state(purchase): per line, from the stock ledger: received, missing, service,
--        amount_only, dismissed or legacy (recorded before the ledger, so it cannot be told);
--      - get_purchase_inventory_sync(purchase) and list_purchases_needing_inventory_sync(business): what still needs
--        adding (the app asks on page load and shows a banner; it never retries on its own, because the person may
--        have followed the old advice and added the stock by hand);
--      - sync_purchase_inventory(purchase, line_ids): Retry Inventory Sync. Receives only the missing lines, each in
--        its own sub-transaction (one failing line does not undo the others; its reason is returned), with the
--        original key purchase:<id>:<line id>, so a line already received is never received again;
--      - dismiss_purchase_inventory_sync(purchase, line_ids, reason): "I already added this stock by hand": recorded
--        (append-only table purchase_inventory_sync_dismissals) so the line stops being offered.
--    Retry and dismiss: the owner, a role allowed to edit purchases or stock, or the person who recorded the purchase.
-- 3. stock_batches gets source_type / source_id / source_line_id (which purchase and line created the batch), filled by
--    the functions above and backfilled from existing purchase receipts. Descriptive only: the authoritative link is
--    still the batch's purchase_receipt movement.
--
-- SECURITY
-- * Tenant boundary: every function checks the caller belongs to the business (current_business_ids()); a product id
--   from another business is refused. Identity (actor, staff, email) comes from the login, never from the request.
-- * No permission is widened: product creation still needs can_add_products, selling prices can_edit_prices, the plan
--   rules still apply; cost values in the answer only for can_view_cost_price. Recording a purchase stays open to
--   every member of the business, as it was (purchases RLS allowed any member to insert one).
-- * SECURITY DEFINER functions pin search_path; EXECUTE is revoked from PUBLIC and anon and granted to authenticated
--   only. Helper functions are not executable by any API role.
-- * purchase_inventory_sync_dismissals: RLS (members read their business's rows), no write grants, append-only trigger.
--
-- ROLLBACK
--   DROP FUNCTION public.record_purchase(uuid, text, text, date, date, text, numeric, jsonb);
--   DROP FUNCTION public.sync_purchase_inventory(uuid, text[]);
--   DROP FUNCTION public.dismiss_purchase_inventory_sync(uuid, text[], text);
--   DROP FUNCTION public.get_purchase_inventory_sync(uuid);
--   DROP FUNCTION public.list_purchases_needing_inventory_sync(uuid, integer);
--   DROP FUNCTION public.purchase_record_result(public.purchases, boolean);
--   DROP FUNCTION public.purchase_line_sync_state(public.purchases);
--   DROP FUNCTION public.purchase_sync_allowed(public.purchases);
--   DROP FUNCTION public.purchase_sync_cutoff();
--   DROP TABLE public.purchase_inventory_sync_dismissals;   (only if nothing needs its history)
--   The added columns and indexes are nullable / additive and may stay. The app falls back to its previous
--   (browser-assembled) path when record_purchase is missing.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Columns and indexes ─────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.purchases ADD COLUMN IF NOT EXISTS request_key text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchases_request_key_len' AND conrelid = 'public.purchases'::regclass) THEN
    ALTER TABLE public.purchases ADD CONSTRAINT purchases_request_key_len
      CHECK (request_key IS NULL OR length(request_key) BETWEEN 8 AND 100);
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS purchases_request_key_uniq
  ON public.purchases (business_id, request_key) WHERE request_key IS NOT NULL;

ALTER TABLE public.stock_batches ADD COLUMN IF NOT EXISTS source_type text;
ALTER TABLE public.stock_batches ADD COLUMN IF NOT EXISTS source_id text;
ALTER TABLE public.stock_batches ADD COLUMN IF NOT EXISTS source_line_id text;
CREATE INDEX IF NOT EXISTS stock_batches_source_idx
  ON public.stock_batches (business_id, source_id) WHERE source_id IS NOT NULL;
-- A purchase line's receipts are looked up by (business, purchase, line) on every sync check.
CREATE INDEX IF NOT EXISTS stock_movements_source_line_idx
  ON public.stock_movements (business_id, source_id, source_line_id) WHERE source_id IS NOT NULL;

-- Backfill: a batch created by a purchase receipt names the purchase and line (the earliest receipt into it).
UPDATE public.stock_batches b
   SET source_type = 'purchase', source_id = m.source_id, source_line_id = m.source_line_id
  FROM (SELECT DISTINCT ON (batch_id) batch_id, business_id, source_id, source_line_id
          FROM public.stock_movements
         WHERE batch_id IS NOT NULL AND movement_type = 'purchase_receipt'
           AND source_type IN ('purchase', 'purchase_edit') AND source_id IS NOT NULL
         ORDER BY batch_id, created_at, id) m
 WHERE m.batch_id = b.id AND m.business_id = b.business_id AND b.source_id IS NULL;

-- ── 2. "I already added this stock by hand" ─────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.purchase_inventory_sync_dismissals (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL,
  purchase_id  uuid NOT NULL,
  line_id      text NOT NULL,
  product_name text,
  quantity     integer,
  reason       text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 300),
  dismissed_by uuid NOT NULL,
  staff_id     uuid,
  staff_name   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_inventory_sync_dismissals_line_uniq UNIQUE (purchase_id, line_id)
);
CREATE INDEX IF NOT EXISTS purchase_inventory_sync_dismissals_business_idx
  ON public.purchase_inventory_sync_dismissals (business_id, created_at DESC);
ALTER TABLE public.purchase_inventory_sync_dismissals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "sync dismissals of own business" ON public.purchase_inventory_sync_dismissals;
CREATE POLICY "sync dismissals of own business" ON public.purchase_inventory_sync_dismissals
  FOR SELECT TO authenticated USING (business_id IN (SELECT public.current_business_ids()));
REVOKE ALL ON TABLE public.purchase_inventory_sync_dismissals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.purchase_inventory_sync_dismissals TO authenticated;

CREATE OR REPLACE FUNCTION public.purchase_sync_dismissals_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Inventory sync dismissals are a permanent record and cannot be changed or removed.' USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION public.purchase_sync_dismissals_append_only() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS purchase_sync_dismissals_append_only ON public.purchase_inventory_sync_dismissals;
CREATE TRIGGER purchase_sync_dismissals_append_only BEFORE UPDATE OR DELETE ON public.purchase_inventory_sync_dismissals
  FOR EACH ROW EXECUTE FUNCTION public.purchase_sync_dismissals_append_only();

-- ── 3. Helpers (not executable by API roles) ────────────────────────────────────────────────────────────────────
-- Purchases with no ledger receipt at all are only treated as "missing stock" when recorded from this date: by then
-- every app in use received purchases through the ledger (receive_stock went live 2026-10-30). Before it, a purchase
-- with no receipt may have added its stock the old way (straight onto the product), so it is never offered for retry.
CREATE OR REPLACE FUNCTION public.purchase_sync_cutoff() RETURNS timestamp
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$ SELECT timestamp '2026-11-15 00:00:00' $$;

-- Who may retry or dismiss a purchase's inventory sync.
CREATE OR REPLACE FUNCTION public.purchase_sync_allowed(p public.purchases) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT auth.uid() IS NOT NULL
     AND p.business_id IN (SELECT public.current_business_ids())
     AND (public.is_business_owner(p.business_id)
          OR coalesce(public.can_edit_purchases(p.business_id), false)
          OR coalesce(public.can_edit_stock(p.business_id), false)
          OR (p.recorded_by IS NOT NULL AND p.recorded_by = auth.uid()))
$$;

-- Each line of a purchase and whether its stock is in Inventory, from the stock ledger.
-- status: received | missing | service | amount_only | dismissed | legacy
CREATE OR REPLACE FUNCTION public.purchase_line_sync_state(p public.purchases) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_out      jsonb := '[]'::jsonb;
  e          jsonb;
  v_ledger   boolean;
  v_eligible boolean;
  v_qty      numeric;
  v_base     integer;
  v_recv     integer;
  v_pid      uuid;
  v_mpid     uuid;
  v_mid      uuid;
  v_batch    uuid;
  v_cat      text;
  v_status   text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM public.stock_movements
                  WHERE business_id = p.business_id AND source_type IN ('purchase', 'purchase_edit') AND source_id = p.id::text)
    INTO v_ledger;
  v_eligible := v_ledger OR p.created_at >= public.purchase_sync_cutoff();

  FOR e IN SELECT value FROM jsonb_array_elements(public.purchase_items_normalized(p)) LOOP
    v_qty := public.purchase_num(e ->> 'qty');
    v_base := greatest(trunc(public.purchase_num(e ->> 'ledger_base')), 0)::int;
    v_pid := CASE WHEN (e ->> 'product_id') ~* '^[0-9a-f-]{36}$' THEN (e ->> 'product_id')::uuid END;
    SELECT coalesce(sum(quantity), 0)::int INTO v_recv FROM public.stock_movements
     WHERE business_id = p.business_id AND source_id = p.id::text AND source_line_id = e ->> 'id'
       AND source_type IN ('purchase', 'purchase_edit');
    v_mid := NULL; v_batch := NULL; v_mpid := NULL;
    SELECT id, batch_id, product_id INTO v_mid, v_batch, v_mpid FROM public.stock_movements
     WHERE business_id = p.business_id AND source_id = p.id::text AND source_line_id = e ->> 'id'
       AND source_type IN ('purchase', 'purchase_edit') AND quantity > 0
     ORDER BY created_at DESC, id DESC LIMIT 1;
    v_cat := NULL;
    IF coalesce(v_mpid, v_pid) IS NOT NULL THEN
      SELECT category INTO v_cat FROM public.products WHERE id = coalesce(v_mpid, v_pid) AND business_id = p.business_id;
    END IF;
    v_status := CASE
      WHEN coalesce((e ->> 'summary')::boolean, false) THEN 'legacy'
      WHEN coalesce(e ->> 'no_qty', '') = 'true' THEN 'amount_only'
      WHEN v_base > 0 OR v_recv <> 0 THEN 'received'
      WHEN coalesce(v_cat, '') = 'Services' THEN 'service'
      WHEN v_qty <= 0 THEN 'legacy'
      WHEN EXISTS (SELECT 1 FROM public.purchase_inventory_sync_dismissals d
                    WHERE d.purchase_id = p.id AND d.line_id = e ->> 'id') THEN 'dismissed'
      WHEN v_eligible THEN 'missing'
      ELSE 'legacy' END;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'line_id', e ->> 'id', 'name', e ->> 'name', 'qty', v_qty, 'received', v_base + v_recv, 'status', v_status,
      'product_id', coalesce(v_mpid, v_pid), 'batch_id', coalesce(v_batch::text, nullif(e ->> 'batch_id', '')),
      'batch', nullif(e ->> 'batch', ''), 'expiry', nullif(e ->> 'expiry', ''), 'movement_id', v_mid));
  END LOOP;
  RETURN v_out;
END $$;

-- What record_purchase and the sync functions answer with: the purchase, its lines' state, and every product it
-- stocks as stored now (cost only for people allowed to see it), so the screen updates Inventory without a reload.
CREATE OR REPLACE FUNCTION public.purchase_record_result(p public.purchases, p_replayed boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_state    jsonb := public.purchase_line_sync_state(p);
  v_meta     jsonb;
  v_can_cost boolean := coalesce(public.can_view_cost_price(p.business_id), false);
BEGIN
  SELECT metadata INTO v_meta FROM public.audit_log
   WHERE action = 'purchase.recorded' AND target_id = p.id AND branch_id = p.business_id
   ORDER BY created_at DESC LIMIT 1;
  RETURN jsonb_build_object(
    'purchase', to_jsonb(p),
    'replayed', p_replayed,
    'lines', v_state,
    'complete', NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_state) x WHERE x ->> 'status' = 'missing'),
    'created_products', coalesce((v_meta ->> 'products_created')::int, 0),
    'prices', coalesce(v_meta -> 'prices', '[]'::jsonb),
    'prices_skipped', coalesce(v_meta -> 'prices_skipped', '[]'::jsonb),
    'debt_id', v_meta -> 'debt_id',
    'products', (SELECT coalesce(jsonb_agg(CASE WHEN v_can_cost THEN to_jsonb(pr) ELSE to_jsonb(pr) - 'cost_price' END), '[]'::jsonb)
                   FROM public.products pr
                  WHERE pr.business_id = p.business_id
                    AND pr.id IN (SELECT (x ->> 'product_id')::uuid FROM jsonb_array_elements(v_state) x
                                   WHERE (x ->> 'product_id') ~* '^[0-9a-f-]{36}$')));
END $$;

-- ── 4. record_purchase ──────────────────────────────────────────────────────────────────────────────────────────
-- p_items: [{ id, product_id?, name, qty, cost, sell?, wholesale?, apply_price?, batch?, expiry?, barcode?, cat? }]
-- or, for a line uploaded without a quantity, { id, product_id?, name, no_qty: true, amount, batch?, expiry?, barcode?, cat? }.
CREATE OR REPLACE FUNCTION public.record_purchase(
  p_business_id   uuid,
  p_request_key   text,
  p_supplier_name text,
  p_supply_date   date,
  p_due_date      date,
  p_notes         text,
  p_amount_paid   numeric,
  p_items         jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_biz        uuid := p_business_id;
  v_key        text := nullif(btrim(coalesce(p_request_key, '')), '');
  v_supplier   text := nullif(btrim(coalesce(p_supplier_name, '')), '');
  v_notes      text := nullif(btrim(coalesce(p_notes, '')), '');
  v_existing   public.purchases%ROWTYPE;
  v_row        public.purchases%ROWTYPE;
  v_id         uuid := gen_random_uuid();
  v_lines      jsonb := '[]'::jsonb;
  v_items      jsonb := '[]'::jsonb;
  v_results    jsonb := '[]'::jsonb;
  v_prices     jsonb := '[]'::jsonb;
  v_skipped    jsonb := '[]'::jsonb;
  v_skip_ids   uuid[] := '{}';
  v_seen       text[] := '{}';
  v_created    uuid[] := '{}';
  v_updated    uuid[] := '{}';
  v_names      text[] := '{}';
  e            jsonb;
  l            jsonb;
  i            integer := 0;
  v_line_id    text;
  v_name       text;
  v_qty        numeric;
  v_cost       numeric;
  v_sell       numeric;
  v_whole      numeric;
  v_amount     numeric;
  v_batch      text;
  v_expiry     date;
  v_barcode    text;
  v_cat        text;
  v_apply      boolean;
  v_pid        uuid;
  v_cnt        integer;
  v_new        boolean;
  v_pname      text;
  v_pbarcode   text;
  v_mode       text;
  v_pcat       text;
  v_pcost      numeric;
  v_pprice     numeric;
  v_pwhole     numeric;
  v_other      text;
  v_batch_id   uuid;
  v_mid        uuid;
  v_total      numeric := 0;
  v_stocked    numeric := 0;
  v_units      integer := 0;
  v_paid       numeric;
  v_balance    numeric;
  v_can_price  boolean;
  v_can_add    boolean;
  v_plan       text;
  v_plan_exp   timestamptz;
  v_limit      integer;
  v_staff_id   uuid;
  v_staff_name text;
  v_debt_id    uuid;
  v_label      text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to record purchases.' USING ERRCODE = '42501';
  END IF;
  IF v_biz IS NULL OR v_biz NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'You can only record purchases for a business you belong to.' USING ERRCODE = '42501';
  END IF;
  IF v_key IS NULL OR length(v_key) < 8 OR length(v_key) > 100 THEN
    RAISE EXCEPTION 'This purchase is missing its request reference. Reload the page and try again.' USING ERRCODE = '22023';
  END IF;

  -- One request per reference at a time; a request that already succeeded returns what it recorded.
  PERFORM pg_advisory_xact_lock(hashtextextended('record_purchase:' || v_biz::text || ':' || v_key, 0));
  SELECT * INTO v_existing FROM public.purchases WHERE business_id = v_biz AND request_key = v_key;
  IF FOUND THEN
    RETURN public.purchase_record_result(v_existing, true);
  END IF;

  -- ── Header ──
  IF v_supplier IS NULL OR length(v_supplier) > 200 THEN
    RAISE EXCEPTION 'Enter the supplier name (up to 200 characters).' USING ERRCODE = '22023';
  END IF;
  IF p_supply_date IS NULL OR p_supply_date > current_date + 1 THEN
    RAISE EXCEPTION 'Enter a supply date that is not in the future.' USING ERRCODE = '22023';
  END IF;
  IF v_notes IS NOT NULL AND length(v_notes) > 1000 THEN
    RAISE EXCEPTION 'Notes can be up to 1000 characters.' USING ERRCODE = '22023';
  END IF;
  IF p_amount_paid IS NOT NULL AND (p_amount_paid < 0 OR p_amount_paid > 1000000000000) THEN
    RAISE EXCEPTION 'Enter an amount paid of zero or more.' USING ERRCODE = '22023';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'A purchase needs at least one item.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_items) > 500 THEN
    RAISE EXCEPTION 'A purchase can have up to 500 items.' USING ERRCODE = '22023';
  END IF;

  -- ── Lines: validate everything before anything is written ──
  FOR e IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    i := i + 1;
    IF jsonb_typeof(e) <> 'object' THEN
      RAISE EXCEPTION 'Line %: not a valid item.', i USING ERRCODE = '22023';
    END IF;
    v_line_id := nullif(btrim(coalesce(e ->> 'id', '')), '');
    IF v_line_id IS NULL OR length(v_line_id) > 64 OR v_line_id = ANY (v_seen) THEN
      RAISE EXCEPTION 'Line %: the line is missing its reference. Reload the page and try again.', i USING ERRCODE = '22023';
    END IF;
    v_seen := v_seen || v_line_id;
    v_name := nullif(btrim(coalesce(e ->> 'name', '')), '');
    IF v_name IS NULL OR length(v_name) > 200 THEN
      RAISE EXCEPTION 'Line %: enter the product name.', i USING ERRCODE = '22023';
    END IF;
    v_batch := nullif(btrim(coalesce(e ->> 'batch', '')), '');
    v_barcode := nullif(btrim(coalesce(e ->> 'barcode', '')), '');
    v_cat := left(coalesce(nullif(btrim(coalesce(e ->> 'cat', '')), ''), 'Medicines'), 100);
    BEGIN
      v_expiry := nullif(btrim(coalesce(e ->> 'expiry', '')), '')::date;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Line % (%): the expiry date is not a valid date.', i, v_name USING ERRCODE = '22023';
    END;
    IF (v_batch IS NOT NULL AND length(v_batch) > 100) OR (v_barcode IS NOT NULL AND length(v_barcode) > 64) THEN
      RAISE EXCEPTION 'Line % (%): the batch number or barcode is too long.', i, v_name USING ERRCODE = '22023';
    END IF;

    -- A line uploaded without a quantity counts its amount and adds no stock (carehub_20270131).
    IF coalesce(e ->> 'no_qty', '') = 'true' AND public.purchase_num(e ->> 'qty') = 0 THEN
      v_amount := round(public.purchase_num(e ->> 'amount'), 2);
      IF v_amount <= 0 OR v_amount > 1000000000 THEN
        RAISE EXCEPTION 'Line % (%): enter the amount for this line, or its quantity and unit cost.', i, v_name USING ERRCODE = '22023';
      END IF;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'n', i, 'id', v_line_id, 'name', v_name, 'no_qty', true, 'amount', v_amount, 'batch', v_batch,
        'expiry', v_expiry::text, 'barcode', v_barcode, 'cat', v_cat, 'product_id', e ->> 'product_id'));
      v_total := v_total + v_amount;
      CONTINUE;
    END IF;

    v_qty := public.purchase_num(e ->> 'qty');
    IF v_qty <= 0 OR v_qty <> trunc(v_qty) OR v_qty > 1000000 THEN
      RAISE EXCEPTION 'Line % (%): the quantity must be a whole number above zero.', i, v_name USING ERRCODE = '22023';
    END IF;
    v_cost := round(public.purchase_num(e ->> 'cost'), 2);
    IF v_cost <= 0 OR v_cost > 1000000000 THEN
      RAISE EXCEPTION 'Line % (%): enter the unit cost.', i, v_name USING ERRCODE = '22023';
    END IF;
    v_sell := CASE WHEN public.purchase_num(e ->> 'sell') > 0 THEN round(public.purchase_num(e ->> 'sell'), 2) END;
    v_whole := CASE WHEN public.purchase_num(e ->> 'wholesale') > 0 THEN round(public.purchase_num(e ->> 'wholesale'), 2) END;
    IF coalesce(v_sell, 0) > 1000000000 OR coalesce(v_whole, 0) > 1000000000 THEN
      RAISE EXCEPTION 'Line % (%): the selling price is too large.', i, v_name USING ERRCODE = '22023';
    END IF;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'n', i, 'id', v_line_id, 'name', v_name, 'no_qty', false, 'qty', v_qty::int, 'cost', v_cost, 'sell', v_sell,
      'wholesale', v_whole, 'apply_price', coalesce(e ->> 'apply_price', '') = 'true', 'batch', v_batch,
      'expiry', v_expiry::text, 'barcode', v_barcode, 'cat', v_cat, 'product_id', e ->> 'product_id'));
    v_total := v_total + round(v_qty * v_cost, 2);
    v_stocked := v_stocked + round(v_qty * v_cost, 2);
    v_units := v_units + v_qty::int;
  END LOOP;

  v_total := round(v_total, 2);
  v_paid := round(coalesce(p_amount_paid, 0), 2);
  -- Overpaying a supplier never stores a negative balance (as before).
  v_balance := greatest(v_total - v_paid, 0);

  v_can_price := coalesce(public.can_edit_prices(v_biz), false);
  v_can_add := coalesce(public.can_add_products(v_biz), false);
  SELECT b.plan, b.plan_expires_at INTO v_plan, v_plan_exp FROM public.businesses b WHERE b.id = v_biz;
  SELECT a.staff_id, a.staff_name INTO v_staff_id, v_staff_name FROM public.pos_actor(v_biz) a LIMIT 1;
  v_label := 'Purchase from ' || v_supplier;

  -- ── Each line: product, prices, cost, batch, stock ──
  FOR l IN SELECT value FROM jsonb_array_elements(v_lines) LOOP
    i := (l ->> 'n')::int;
    v_line_id := l ->> 'id';
    v_name := l ->> 'name';
    v_batch := l ->> 'batch';
    v_expiry := (l ->> 'expiry')::date;
    v_barcode := l ->> 'barcode';
    v_cat := l ->> 'cat';

    -- The product picked on the line must still be in this business.
    v_pid := NULL;
    IF (l ->> 'product_id') ~* '^[0-9a-f-]{36}$' THEN
      SELECT id INTO v_pid FROM public.products WHERE id = (l ->> 'product_id')::uuid AND business_id = v_biz;
      IF v_pid IS NULL THEN
        RAISE EXCEPTION 'Line % (%): that product is no longer in Inventory. Pick it again from the list.', i, v_name USING ERRCODE = '22023';
      END IF;
    END IF;

    IF (l ->> 'no_qty')::boolean THEN
      v_names := v_names || v_name;
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'id', v_line_id, 'name', v_name, 'qty', NULL, 'cost', NULL, 'amount', (l ->> 'amount')::numeric, 'no_qty', true,
        'sell', NULL, 'wholesale', NULL, 'batch', v_batch, 'expiry', v_expiry::text, 'barcode', v_barcode, 'cat', v_cat,
        'product_id', v_pid, 'batch_id', NULL, 'ledger_base', 0));
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'line_id', v_line_id, 'name', v_name, 'product_id', v_pid, 'qty', NULL, 'received', 0, 'status', 'amount_only'));
      CONTINUE;
    END IF;

    v_qty := (l ->> 'qty')::numeric;
    v_cost := (l ->> 'cost')::numeric;
    v_sell := (l ->> 'sell')::numeric;
    v_whole := (l ->> 'wholesale')::numeric;
    v_apply := (l ->> 'apply_price')::boolean;

    -- Else the one product with this barcode, else the one with this exact name.
    IF v_pid IS NULL AND v_barcode IS NOT NULL THEN
      SELECT CASE WHEN count(*) = 1 THEN min(id::text)::uuid END INTO v_pid
        FROM public.products WHERE business_id = v_biz AND btrim(barcode) = v_barcode;
    END IF;
    IF v_pid IS NULL THEN
      SELECT count(*), min(id::text)::uuid INTO v_cnt, v_pid
        FROM public.products WHERE business_id = v_biz AND public.purchase_product_key(name) = public.purchase_product_key(v_name);
      IF v_cnt > 1 THEN
        RAISE EXCEPTION 'Line % (%): more than one product in Inventory has this name. Pick the one you mean from the list.', i, v_name
          USING ERRCODE = '22023';
      END IF;
    END IF;

    -- No match: a new product, once.
    v_new := false;
    IF v_pid IS NULL THEN
      IF NOT v_can_add THEN
        RAISE EXCEPTION 'Line % (%) is not in Inventory, and you are not allowed to add products. Pick a product you already stock, or ask the Owner for the "Add products" permission.', i, v_name
          USING ERRCODE = '42501';
      END IF;
      IF public.plan_state(v_plan_exp) = 'restricted' THEN
        RAISE EXCEPTION 'Line % (%) is not in Inventory, and your CareHub plan has expired, so new products cannot be added. Renew it in Settings, or pick a product you already stock.', i, v_name
          USING ERRCODE = '23514';
      END IF;
      v_other := NULL;
      IF v_barcode IS NOT NULL THEN
        SELECT name INTO v_other FROM public.products WHERE business_id = v_biz AND btrim(barcode) = v_barcode LIMIT 1;
      END IF;
      INSERT INTO public.products (business_id, name, category, price, wholesale_price, cost_price, stock, reorder_level, list_on_carefind, barcode)
      VALUES (v_biz, v_name, v_cat, coalesce(v_sell, CASE WHEN v_whole IS NULL THEN ceil(round(v_cost * 1.5, 2)) ELSE 0 END), v_whole, v_cost,
              0, 1, true, CASE WHEN v_other IS NULL THEN v_barcode END)
      RETURNING id INTO v_pid;
      v_new := true;
      v_created := v_created || v_pid;
    END IF;

    SELECT name, nullif(btrim(barcode), ''), tracking_mode, category, cost_price, price, wholesale_price
      INTO v_pname, v_pbarcode, v_mode, v_pcat, v_pcost, v_pprice, v_pwhole
      FROM public.products WHERE id = v_pid FOR UPDATE;

    IF NOT v_new THEN
      -- Selling prices: only a price the person entered on purpose, and only with "Edit prices".
      IF v_apply AND ((v_sell IS NOT NULL AND round(coalesce(v_pprice, 0), 2) <> v_sell)
                      OR (v_whole IS NOT NULL AND round(v_pwhole, 2) IS DISTINCT FROM v_whole)) THEN
        IF v_can_price THEN
          UPDATE public.products SET price = coalesce(v_sell, price), wholesale_price = coalesce(v_whole, wholesale_price) WHERE id = v_pid;
          v_prices := v_prices || jsonb_build_array(jsonb_build_object(
            'product_id', v_pid, 'name', v_pname, 'price_before', coalesce(v_pprice, 0), 'price', coalesce(v_sell, v_pprice, 0),
            'wholesale_before', v_pwhole, 'wholesale', coalesce(v_whole, v_pwhole)));
          v_pprice := coalesce(v_sell, v_pprice);
          v_pwhole := coalesce(v_whole, v_pwhole);
        ELSIF NOT (v_pid = ANY (v_skip_ids)) THEN
          v_skip_ids := v_skip_ids || v_pid;
          v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('product_id', v_pid, 'name', v_pname));
        END IF;
      END IF;
      -- A barcode typed on the line goes onto a product that has none, unless another product uses it.
      IF v_barcode IS NOT NULL AND v_pbarcode IS NULL THEN
        SELECT name INTO v_other FROM public.products
         WHERE business_id = v_biz AND id <> v_pid AND btrim(barcode) = v_barcode LIMIT 1;
        IF FOUND THEN
          RAISE EXCEPTION 'Line % (%): barcode % belongs to %.', i, v_pname, v_barcode, v_other USING ERRCODE = '22023';
        END IF;
        UPDATE public.products SET barcode = v_barcode WHERE id = v_pid;
      END IF;
      -- The product's cost becomes this purchase's unit cost.
      IF round(coalesce(v_pcost, 0), 2) <> v_cost THEN
        UPDATE public.products SET cost_price = v_cost WHERE id = v_pid;
        v_pcost := v_cost;
      END IF;
      IF NOT (v_pid = ANY (v_updated)) THEN
        v_updated := v_updated || v_pid;
      END IF;
    END IF;

    v_names := v_names || v_pname;
    v_batch_id := NULL;
    v_mid := NULL;
    IF coalesce(v_pcat, '') = 'Services' THEN
      -- A service carries no stock: linked, nothing received.
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'line_id', v_line_id, 'name', v_pname, 'entered_name', v_name, 'product_id', v_pid, 'qty', v_qty::int,
        'received', 0, 'status', 'service', 'created_product', v_new));
    ELSE
      IF v_mode <> 'none' AND v_batch IS NULL THEN
        RAISE EXCEPTION 'Line % (%): this product is tracked by batch; enter its batch number.', i, v_pname USING ERRCODE = '22023';
      END IF;
      IF v_mode = 'batch_expiry' AND v_expiry IS NULL THEN
        RAISE EXCEPTION 'Line % (%): this product is tracked by batch and expiry; enter the expiry date.', i, v_pname USING ERRCODE = '22023';
      END IF;
      IF v_batch IS NOT NULL OR v_expiry IS NOT NULL THEN
        INSERT INTO public.stock_batches (business_id, product_id, product_name, batch_number, quantity, expiry_date, date_received,
                                          supplier_source, status, received_by, location_id, source_type, source_id, source_line_id)
        VALUES (v_biz, v_pid, v_pname, v_batch, 0, v_expiry, p_supply_date, v_supplier, 'available', auth.email(), NULL,
                'purchase', v_id::text, v_line_id)
        RETURNING id INTO v_batch_id;
      END IF;
      BEGIN
        v_mid := public.apply_stock_change(
          v_biz, v_pid, v_qty::int, 'purchase_receipt', v_batch_id,
          'purchase', v_id::text, v_line_id, v_label, 'purchase:' || v_id::text || ':' || v_line_id, NULL);
      EXCEPTION WHEN check_violation THEN
        IF SQLERRM LIKE 'INVENTORY_INCONSISTENT%' THEN
          RAISE EXCEPTION 'Line % (%): this product''s batches do not add up to its stock. Reconcile it in Stock & Batches, then record the purchase again.', i, v_pname
            USING ERRCODE = '22023';
        END IF;
        RAISE;
      END;
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'line_id', v_line_id, 'name', v_pname, 'entered_name', v_name, 'product_id', v_pid, 'qty', v_qty::int,
        'received', v_qty::int, 'status', 'received', 'batch_id', v_batch_id, 'batch', v_batch, 'expiry', v_expiry::text,
        'movement_id', v_mid, 'created_product', v_new));
    END IF;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'id', v_line_id, 'name', v_pname, 'qty', v_qty::int, 'cost', v_cost, 'sell', v_sell, 'wholesale', v_whole,
      'batch', v_batch, 'expiry', v_expiry::text, 'barcode', v_barcode, 'cat', v_cat,
      'product_id', v_pid, 'batch_id', v_batch_id, 'ledger_base', 0));
  END LOOP;

  -- The plan's product limit, now that the new products exist (rolled back with everything else if over).
  IF cardinality(v_created) > 0 THEN
    v_limit := public.plan_limit(v_plan, 'products');
    IF v_limit IS NOT NULL AND (SELECT count(*) FROM public.products WHERE business_id = v_biz) > v_limit THEN
      RAISE EXCEPTION 'This purchase adds % new product(s), which takes Inventory over your plan''s % products. Upgrade your plan in Settings, or pick products you already stock.',
        cardinality(v_created), to_char(v_limit, 'FM999,999,999') USING ERRCODE = '23514';
    END IF;
  END IF;

  -- ── The purchase ──
  INSERT INTO public.purchases (id, business_id, supplier_name, product_name, quantity, cost_price, total_cost, amount_paid, balance,
                                supply_date, due_date, status, notes, expiry, batch, items, request_key)
  VALUES (v_id, v_biz, v_supplier, array_to_string(v_names, ', '), v_units,
          CASE WHEN v_units > 0 THEN round(v_stocked / v_units, 2) ELSE 0 END,
          v_total, v_paid, v_balance, p_supply_date::text, coalesce(p_due_date::text, ''),
          CASE WHEN v_paid >= v_total THEN 'paid' ELSE 'pending' END, coalesce(v_notes, ''),
          (SELECT min(nullif(x ->> 'expiry', '')::date) FROM jsonb_array_elements(v_items) x),
          (SELECT string_agg(DISTINCT x ->> 'batch', ', ') FROM jsonb_array_elements(v_items) x WHERE nullif(x ->> 'batch', '') IS NOT NULL),
          v_items, v_key)
  RETURNING * INTO v_row;

  -- ── The "we owe" debt for any balance ──
  IF v_balance > 0 THEN
    INSERT INTO public.debts (business_id, direction, party_name, amount, amount_paid, balance, due_date, status, description, source, source_ref)
    VALUES (v_biz, 'we_owe', v_supplier, v_total, v_paid, v_balance, coalesce(p_due_date::text, ''), 'pending',
            'Purchase: ' || coalesce(v_names[1], 'Stock')
              || CASE WHEN cardinality(v_names) > 1 THEN ' +' || (cardinality(v_names) - 1) || ' more' ELSE '' END
              || ': Due: ' || coalesce(p_due_date::text, 'Not set'),
            'purchase', v_id::text)
    RETURNING id INTO v_debt_id;
  END IF;

  -- ── Audit ──
  INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (auth.uid(), CASE WHEN public.is_business_owner(v_biz) THEN 'owner' ELSE 'staff' END, v_biz, 'purchase.recorded', 'purchase', v_id,
    jsonb_build_object(
      'request_key', v_key, 'staff_id', v_staff_id, 'staff_name', v_staff_name,
      'supplier_name', v_supplier, 'supply_date', p_supply_date, 'total_cost', v_total, 'amount_paid', v_paid, 'balance', v_balance,
      'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('line_id', x ->> 'line_id', 'product_id', x ->> 'product_id', 'name', x ->> 'name',
                                                              'qty', x -> 'qty', 'status', x ->> 'status', 'batch_id', x ->> 'batch_id',
                                                              'created_product', x -> 'created_product')), '[]'::jsonb)
                  FROM jsonb_array_elements(v_results) x),
      'products_created', cardinality(v_created), 'products_updated', cardinality(v_updated),
      'prices', v_prices, 'prices_skipped', v_skipped, 'debt_id', v_debt_id));

  RETURN public.purchase_record_result(v_row, false)
      || jsonb_build_object('lines', v_results, 'created_products', cardinality(v_created), 'updated_products', cardinality(v_updated),
                            'prices', v_prices, 'prices_skipped', v_skipped, 'debt_id', v_debt_id);
END $$;

COMMENT ON FUNCTION public.record_purchase(uuid, text, text, date, date, text, numeric, jsonb) IS
  'Records a purchase and receives every line into Inventory (products, cost, batches, stock ledger), its debt and audit row, '
  'in one transaction; replays a request_key that already succeeded. carehub_20270410.';

-- ── 5. Older purchases: what is missing, retry, dismiss ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_purchase_inventory_sync(p_purchase_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_p     public.purchases%ROWTYPE;
  v_state jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to see purchases.' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_p FROM public.purchases WHERE id = p_purchase_id;
  IF NOT FOUND OR v_p.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Purchase not found.' USING ERRCODE = 'P0002';
  END IF;
  v_state := public.purchase_line_sync_state(v_p);
  RETURN jsonb_build_object(
    'purchase_id', v_p.id, 'supplier_name', v_p.supplier_name, 'supply_date', v_p.supply_date,
    'lines', v_state,
    'missing', (SELECT count(*) FROM jsonb_array_elements(v_state) x WHERE x ->> 'status' = 'missing'),
    'complete', NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_state) x WHERE x ->> 'status' = 'missing'),
    'can_retry', public.purchase_sync_allowed(v_p));
END $$;

CREATE OR REPLACE FUNCTION public.list_purchases_needing_inventory_sync(p_business_id uuid, p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 100);
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to see purchases.' USING ERRCODE = '42501'; END IF;
  IF p_business_id IS NULL OR p_business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'You can only see purchases of a business you belong to.' USING ERRCODE = '42501';
  END IF;
  RETURN (
    WITH lines AS (
      SELECT p.id, p.supplier_name, p.supply_date, p.created_at, e ->> 'id' AS line_id, btrim(e ->> 'name') AS name,
             public.purchase_num(e ->> 'qty') AS qty
        FROM public.purchases p
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.items) = 'array' THEN p.items ELSE '[]'::jsonb END) e
       WHERE p.business_id = p_business_id
         AND p.created_at >= timestamp '2026-10-30 00:00:00'
         AND jsonb_typeof(e) = 'object'
         AND nullif(e ->> 'id', '') IS NOT NULL
         AND coalesce(e ->> 'no_qty', '') <> 'true'
         AND NOT coalesce((e ->> 'summary') = 'true', false)
         AND public.purchase_num(e ->> 'ledger_base') = 0
         AND public.purchase_num(e ->> 'qty') > 0
         AND (p.created_at >= public.purchase_sync_cutoff()
              OR EXISTS (SELECT 1 FROM public.stock_movements m
                          WHERE m.business_id = p.business_id AND m.source_type IN ('purchase', 'purchase_edit') AND m.source_id = p.id::text))
         AND NOT EXISTS (SELECT 1 FROM public.stock_movements m
                          WHERE m.business_id = p.business_id AND m.source_id = p.id::text AND m.source_line_id = e ->> 'id'
                            AND m.source_type IN ('purchase', 'purchase_edit'))
         AND NOT EXISTS (SELECT 1 FROM public.purchase_inventory_sync_dismissals d WHERE d.purchase_id = p.id AND d.line_id = e ->> 'id')
         AND NOT EXISTS (SELECT 1 FROM public.products pr
                          WHERE pr.business_id = p.business_id AND pr.category = 'Services'
                            AND (pr.id::text = e ->> 'product_id' OR public.purchase_product_key(pr.name) = public.purchase_product_key(e ->> 'name')))
    ), grouped AS (
      SELECT id, supplier_name, supply_date, created_at, count(*) AS missing,
             jsonb_agg(jsonb_build_object('line_id', line_id, 'name', name, 'qty', qty) ORDER BY name) AS lines
        FROM lines GROUP BY id, supplier_name, supply_date, created_at
       ORDER BY created_at DESC LIMIT v_limit
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'purchase_id', g.id, 'supplier_name', g.supplier_name, 'supply_date', g.supply_date, 'created_at', g.created_at,
             'missing', g.missing, 'lines', g.lines,
             'can_retry', public.purchase_sync_allowed(pp)) ORDER BY g.created_at DESC), '[]'::jsonb)
      FROM grouped g JOIN public.purchases pp ON pp.id = g.id);
END $$;

CREATE OR REPLACE FUNCTION public.sync_purchase_inventory(p_purchase_id uuid, p_line_ids text[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_p        public.purchases%ROWTYPE;
  v_state    jsonb;
  v_items    jsonb;
  s          jsonb;
  e          jsonb;
  v_line_id  text;
  v_name     text;
  v_qty      integer;
  v_cost     numeric;
  v_sell     numeric;
  v_whole    numeric;
  v_batch    text;
  v_expiry   date;
  v_barcode  text;
  v_cat      text;
  v_pid      uuid;
  v_cnt      integer;
  v_pname    text;
  v_mode     text;
  v_pcat     text;
  v_batch_id uuid;
  v_mid      uuid;
  v_other    text;
  v_can_add  boolean;
  v_plan     text;
  v_plan_exp timestamptz;
  v_limit    integer;
  v_created  integer := 0;
  v_received jsonb := '[]'::jsonb;
  v_failed   jsonb := '[]'::jsonb;
  v_staff    text;
  v_result   jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to add purchase stock.' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_p FROM public.purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND OR v_p.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Purchase not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.purchase_sync_allowed(v_p) THEN
    RAISE EXCEPTION 'You are not allowed to add this purchase''s stock. Ask the Owner, the person who recorded it, or someone allowed to edit purchases or stock.'
      USING ERRCODE = '42501';
  END IF;

  v_state := public.purchase_line_sync_state(v_p);
  v_items := public.purchase_items_normalized(v_p);
  v_can_add := coalesce(public.can_add_products(v_p.business_id), false);
  SELECT b.plan, b.plan_expires_at INTO v_plan, v_plan_exp FROM public.businesses b WHERE b.id = v_p.business_id;
  SELECT a.staff_name INTO v_staff FROM public.pos_actor(v_p.business_id) a LIMIT 1;

  FOR s IN SELECT value FROM jsonb_array_elements(v_state) LOOP
    CONTINUE WHEN s ->> 'status' <> 'missing';
    CONTINUE WHEN p_line_ids IS NOT NULL AND NOT ((s ->> 'line_id') = ANY (p_line_ids));
    v_line_id := s ->> 'line_id';
    SELECT value INTO e FROM jsonb_array_elements(v_items) WHERE value ->> 'id' = v_line_id LIMIT 1;
    v_name := btrim(coalesce(e ->> 'name', s ->> 'name'));
    BEGIN
      v_qty := trunc(public.purchase_num(e ->> 'qty'))::int;
      v_cost := round(public.purchase_num(e ->> 'cost'), 2);
      v_sell := CASE WHEN public.purchase_num(e ->> 'sell') > 0 THEN round(public.purchase_num(e ->> 'sell'), 2) END;
      v_whole := CASE WHEN public.purchase_num(e ->> 'wholesale') > 0 THEN round(public.purchase_num(e ->> 'wholesale'), 2) END;
      v_batch := nullif(btrim(coalesce(e ->> 'batch', '')), '');
      v_barcode := nullif(btrim(coalesce(e ->> 'barcode', '')), '');
      v_cat := left(coalesce(nullif(btrim(coalesce(e ->> 'cat', '')), ''), 'Medicines'), 100);
      BEGIN
        v_expiry := nullif(btrim(coalesce(e ->> 'expiry', '')), '')::date;
      EXCEPTION WHEN others THEN
        v_expiry := NULL;
      END;

      -- The line's product (as resolved when the line was recorded), else barcode, else exact name, else new.
      v_pid := NULL;
      IF (e ->> 'product_id') ~* '^[0-9a-f-]{36}$' THEN
        SELECT id INTO v_pid FROM public.products WHERE id = (e ->> 'product_id')::uuid AND business_id = v_p.business_id;
      END IF;
      IF v_pid IS NULL AND v_barcode IS NOT NULL THEN
        SELECT CASE WHEN count(*) = 1 THEN min(id::text)::uuid END INTO v_pid
          FROM public.products WHERE business_id = v_p.business_id AND btrim(barcode) = v_barcode;
      END IF;
      IF v_pid IS NULL THEN
        SELECT count(*), min(id::text)::uuid INTO v_cnt, v_pid
          FROM public.products WHERE business_id = v_p.business_id AND public.purchase_product_key(name) = public.purchase_product_key(v_name);
        IF v_cnt > 1 THEN
          RAISE EXCEPTION 'more than one product in Inventory is called %; open Edit Purchase and pick the right one', v_name USING ERRCODE = '22023';
        END IF;
      END IF;
      IF v_pid IS NULL THEN
        IF NOT v_can_add THEN
          RAISE EXCEPTION 'it is not in Inventory and you are not allowed to add products; ask the Owner to retry' USING ERRCODE = '42501';
        END IF;
        IF public.plan_state(v_plan_exp) = 'restricted' THEN
          RAISE EXCEPTION 'it is not in Inventory and your plan has expired, so it cannot be added; renew in Settings and retry' USING ERRCODE = '23514';
        END IF;
        IF v_cost <= 0 THEN
          RAISE EXCEPTION 'the line has no unit cost; open Edit Purchase to complete it' USING ERRCODE = '22023';
        END IF;
        v_other := NULL;
        IF v_barcode IS NOT NULL THEN
          SELECT name INTO v_other FROM public.products WHERE business_id = v_p.business_id AND btrim(barcode) = v_barcode LIMIT 1;
        END IF;
        INSERT INTO public.products (business_id, name, category, price, wholesale_price, cost_price, stock, reorder_level, list_on_carefind, barcode)
        VALUES (v_p.business_id, v_name, v_cat, coalesce(v_sell, CASE WHEN v_whole IS NULL THEN ceil(round(v_cost * 1.5, 2)) ELSE 0 END), v_whole, v_cost,
                0, 1, true, CASE WHEN v_other IS NULL THEN v_barcode END)
        RETURNING id INTO v_pid;
        v_created := v_created + 1;
      END IF;

      SELECT name, tracking_mode, category INTO v_pname, v_mode, v_pcat FROM public.products WHERE id = v_pid FOR UPDATE;
      IF coalesce(v_pcat, '') = 'Services' THEN
        v_received := v_received || jsonb_build_array(jsonb_build_object('line_id', v_line_id, 'name', v_pname, 'qty', 0, 'status', 'service'));
        CONTINUE;
      END IF;
      IF v_mode <> 'none' AND v_batch IS NULL THEN
        RAISE EXCEPTION '% is tracked by batch and this line has no batch number; open Edit Purchase, enter the batch and save (that adds the stock)', v_pname
          USING ERRCODE = '22023';
      END IF;
      IF v_mode = 'batch_expiry' AND v_expiry IS NULL THEN
        RAISE EXCEPTION '% is tracked by batch and expiry and this line has no expiry date; open Edit Purchase, enter it and save (that adds the stock)', v_pname
          USING ERRCODE = '22023';
      END IF;
      v_batch_id := NULL;
      IF v_batch IS NOT NULL OR v_expiry IS NOT NULL THEN
        INSERT INTO public.stock_batches (business_id, product_id, product_name, batch_number, quantity, expiry_date, date_received,
                                          supplier_source, status, received_by, location_id, source_type, source_id, source_line_id)
        VALUES (v_p.business_id, v_pid, v_pname, v_batch, 0, v_expiry,
                coalesce(public.purchase_effective_date(v_p.supply_date, v_p.created_at), current_date),
                nullif(btrim(v_p.supplier_name), ''), 'available', auth.email(), NULL, 'purchase', v_p.id::text, v_line_id)
        RETURNING id INTO v_batch_id;
      END IF;
      v_mid := public.apply_stock_change(
        v_p.business_id, v_pid, v_qty, 'purchase_receipt', v_batch_id,
        'purchase', v_p.id::text, v_line_id, 'Purchase from ' || btrim(v_p.supplier_name) || ' (inventory sync)',
        'purchase:' || v_p.id::text || ':' || v_line_id, NULL);
      v_received := v_received || jsonb_build_array(jsonb_build_object(
        'line_id', v_line_id, 'name', v_pname, 'product_id', v_pid, 'qty', v_qty, 'status', 'received',
        'batch_id', v_batch_id, 'batch', v_batch, 'expiry', v_expiry::text, 'movement_id', v_mid));
    EXCEPTION WHEN others THEN
      -- This line's sub-transaction is undone; the others stand. The reason is shown to the person as written.
      v_failed := v_failed || jsonb_build_array(jsonb_build_object(
        'line_id', v_line_id, 'name', v_name,
        'reason', CASE
          WHEN SQLERRM LIKE 'INVENTORY_INCONSISTENT%' THEN 'its batches do not add up to its stock; reconcile it in Stock & Batches and retry'
          WHEN SQLERRM LIKE 'BATCH_REQUIRED%' THEN 'it is tracked by batch; open Edit Purchase, enter the batch and save'
          ELSE regexp_replace(SQLERRM, '^[A-Z_]+: ', '') END));
    END;
  END LOOP;

  IF v_created > 0 THEN
    v_limit := public.plan_limit(v_plan, 'products');
    IF v_limit IS NOT NULL AND (SELECT count(*) FROM public.products WHERE business_id = v_p.business_id) > v_limit THEN
      RAISE EXCEPTION 'Adding this purchase''s missing products takes Inventory over your plan''s % products. Upgrade your plan in Settings and retry.',
        to_char(v_limit, 'FM999,999,999') USING ERRCODE = '23514';
    END IF;
  END IF;

  IF jsonb_array_length(v_received) > 0 OR jsonb_array_length(v_failed) > 0 THEN
    INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
    VALUES (auth.uid(), CASE WHEN public.is_business_owner(v_p.business_id) THEN 'owner' ELSE 'staff' END, v_p.business_id,
            'purchase.inventory_synced', 'purchase', v_p.id,
            jsonb_build_object('staff_name', v_staff, 'received', v_received, 'failed', v_failed, 'products_created', v_created));
  END IF;

  v_result := public.purchase_record_result(v_p, false);
  RETURN jsonb_build_object(
    'purchase_id', v_p.id, 'received', v_received, 'failed', v_failed, 'created_products', v_created,
    'lines', v_result -> 'lines', 'complete', v_result -> 'complete', 'products', v_result -> 'products');
END $$;

CREATE OR REPLACE FUNCTION public.dismiss_purchase_inventory_sync(p_purchase_id uuid, p_line_ids text[], p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_p      public.purchases%ROWTYPE;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_state  jsonb;
  s        jsonb;
  v_actor  record;
  v_done   jsonb := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to change purchases.' USING ERRCODE = '42501'; END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 OR length(v_reason) > 300 THEN
    RAISE EXCEPTION 'Say why this stock does not need adding (3 to 300 characters).' USING ERRCODE = '22023';
  END IF;
  IF p_line_ids IS NULL OR cardinality(p_line_ids) = 0 THEN
    RAISE EXCEPTION 'Choose the lines whose stock was already added.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_p FROM public.purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND OR v_p.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Purchase not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.purchase_sync_allowed(v_p) THEN
    RAISE EXCEPTION 'You are not allowed to change this purchase''s stock. Ask the Owner, the person who recorded it, or someone allowed to edit purchases or stock.'
      USING ERRCODE = '42501';
  END IF;
  SELECT a.staff_id, a.staff_name INTO v_actor FROM public.pos_actor(v_p.business_id) a LIMIT 1;
  v_state := public.purchase_line_sync_state(v_p);
  FOR s IN SELECT value FROM jsonb_array_elements(v_state) LOOP
    CONTINUE WHEN s ->> 'status' <> 'missing' OR NOT ((s ->> 'line_id') = ANY (p_line_ids));
    INSERT INTO public.purchase_inventory_sync_dismissals (business_id, purchase_id, line_id, product_name, quantity, reason,
                                                           dismissed_by, staff_id, staff_name)
    VALUES (v_p.business_id, v_p.id, s ->> 'line_id', s ->> 'name', trunc(public.purchase_num(s ->> 'qty'))::int, v_reason,
            auth.uid(), v_actor.staff_id, v_actor.staff_name)
    ON CONFLICT (purchase_id, line_id) DO NOTHING;
    v_done := v_done || jsonb_build_array(jsonb_build_object('line_id', s ->> 'line_id', 'name', s ->> 'name', 'qty', s -> 'qty'));
  END LOOP;
  IF jsonb_array_length(v_done) > 0 THEN
    INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
    VALUES (auth.uid(), CASE WHEN public.is_business_owner(v_p.business_id) THEN 'owner' ELSE 'staff' END, v_p.business_id,
            'purchase.inventory_sync_dismissed', 'purchase', v_p.id,
            jsonb_build_object('staff_name', v_actor.staff_name, 'reason', v_reason, 'lines', v_done));
  END IF;
  RETURN jsonb_build_object('purchase_id', v_p.id, 'dismissed', v_done, 'lines', public.purchase_line_sync_state(v_p));
END $$;

-- ── 6. Grants ───────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.purchase_sync_cutoff() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_sync_allowed(public.purchases) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_line_sync_state(public.purchases) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_record_result(public.purchases, boolean) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.record_purchase(uuid, text, text, date, date, text, numeric, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_purchase_inventory_sync(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_purchases_needing_inventory_sync(uuid, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sync_purchase_inventory(uuid, text[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dismiss_purchase_inventory_sync(uuid, text[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_purchase(uuid, text, text, date, date, text, numeric, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_purchase_inventory_sync(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_purchases_needing_inventory_sync(uuid, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_purchase_inventory(uuid, text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dismiss_purchase_inventory_sync(uuid, text[], text) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- VERIFY (read-only, after apply)
-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Functions: SECURITY DEFINER where expected, search_path pinned, no PUBLIC/anon EXECUTE.
-- SELECT p.proname, pg_get_function_identity_arguments(p.oid) args, p.prosecdef, p.proconfig, p.proacl::text
--   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--  WHERE n.nspname = 'public' AND p.proname IN ('record_purchase', 'get_purchase_inventory_sync', 'list_purchases_needing_inventory_sync',
--        'sync_purchase_inventory', 'dismiss_purchase_inventory_sync', 'purchase_line_sync_state', 'purchase_record_result',
--        'purchase_sync_allowed', 'purchase_sync_cutoff', 'purchase_sync_dismissals_append_only')
--  ORDER BY 1;
-- Expect: the five API functions prosecdef = true, proconfig {search_path=public, pg_temp}, ACL with authenticated=X and
-- no "=X/" (PUBLIC) or anon entry; the helpers with no authenticated/anon/PUBLIC entry.
-- 2. Columns and indexes.
-- SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
--    AND indexname IN ('purchases_request_key_uniq', 'stock_batches_source_idx', 'stock_movements_source_line_idx',
--                      'purchase_inventory_sync_dismissals_business_idx', 'purchase_inventory_sync_dismissals_line_uniq');
-- SELECT column_name FROM information_schema.columns WHERE table_schema = 'public'
--    AND ((table_name = 'purchases' AND column_name = 'request_key')
--      OR (table_name = 'stock_batches' AND column_name IN ('source_type', 'source_id', 'source_line_id')));
-- 3. Dismissals table: RLS on, one SELECT policy, authenticated SELECT only, append-only trigger.
-- SELECT relrowsecurity FROM pg_class WHERE oid = 'public.purchase_inventory_sync_dismissals'::regclass;   -- true
-- SELECT polname, polcmd FROM pg_policy WHERE polrelid = 'public.purchase_inventory_sync_dismissals'::regclass;  -- one, 'r'
-- SELECT grantee, privilege_type FROM information_schema.role_table_grants
--  WHERE table_schema = 'public' AND table_name = 'purchase_inventory_sync_dismissals' AND grantee IN ('anon', 'authenticated');
--  -- authenticated SELECT only
-- SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.purchase_inventory_sync_dismissals'::regclass AND NOT tgisinternal;
-- 4. Purchases still needing stock after apply (read-only, per business):
-- SELECT b.name, count(*) FROM public.businesses b,
--        LATERAL jsonb_array_elements(public.list_purchases_needing_inventory_sync(b.id, 100)) x  -- run as a member, or
--  GROUP BY 1;                                                                                 -- inspect via the SQL below
-- SELECT p.business_id, p.id, x ->> 'name', x ->> 'status' FROM public.purchases p,
--        LATERAL jsonb_array_elements(public.purchase_line_sync_state(p)) x
--  WHERE p.created_at >= now() - interval '60 days' AND x ->> 'status' = 'missing';
