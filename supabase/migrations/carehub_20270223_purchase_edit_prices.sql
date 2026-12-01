-- ─────────────────────────────────────────────────────────────────────────────
-- Edit Purchase can set the selling prices of a purchase's products; a changed unit cost reaches the product.
-- 2026-12-01. Docs: docs/architecture/Pharmacy-Feedback-2026-12.md (item 6), Purchases-Totals-Reconciliation.md.
-- Status: APPLIED to the live carehub project 2026-12-01 with owner approval (version 20261201201732). The live body
-- matches this file (md5 of prosrc be2b5333…); one edit_purchase; EXECUTE authenticated only. Probed live as a business
-- Owner on a one-line purchase in a rolled-back block: apply_price set the product 200 -> 205 and wholesale none -> 999,
-- cost unchanged, line kept wholesale, one audit row, owner received cost_price; an outsider got "Purchase not found.";
-- bulk_edit_purchases still edited through it. Afterwards the purchase (edit_count 0, notes, audit rows 0) and the
-- product (200, no wholesale) were as before.
-- Tested first on PGlite (scripts/db-tests/purchaseEditPrices.pglite.mjs).
-- Requires carehub_20270221_stock_count_prices (can_edit_prices). Builds on carehub_20270131_purchase_totals_reconcile,
-- whose edit_purchase matched the live function on 2026-12-01 (md5 of prosrc 8ee24db2116e54ff6e5b8096cf87534d).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- Pharmacy feedback 2026-12: once a purchase is saved, its selling prices cannot be changed from Purchases ▸ Edit
-- (the screen said "changed in Inventory" and the function ignored them). Also found while reading it:
--   * A50 follow-up 2: edited lines lost their wholesale price, and a product created by an edit got none.
--   * A changed unit cost reached the product only when the product's cost still equalled the old line cost.
--   * The returned product rows (to_jsonb) included cost_price for every caller with "Edit purchases", including
--     staff not allowed to see cost prices (the column is closed to API roles since carehub_20270203, but this
--     function runs as its owner).
--
-- WHAT (everything else is identical to the carehub_20270131 body)
-- * p_apply_prices (default false; the deployed app does not send it and behaves as before). With it true the caller
--   must have "Edit prices" (can_edit_prices) or the edit is refused; each line marked "apply_price": true sets its
--   product's retail price (sell; blank is 0, as in Inventory ▸ Edit) and wholesale price (wholesale; blank is none).
--   Unmarked lines never move a price, so a stale value on an untouched line cannot revert a newer price.
-- * Lines keep "wholesale"; a product created by an edit gets the wholesale price entered, and reorder level 1.
-- * A unit cost changed in the edit becomes the product's cost, unless a later purchase has received the product
--   since (a purchase_receipt movement from another purchase after this one): that newer cost is kept.
-- * Result: "prices" lists each product whose selling price was set ("selling", with before/after), whose cost was
--   set ("cost") or kept ("cost_kept"); the audit row records the same. Returned products carry cost_price only for
--   callers allowed to see cost prices (can_view_cost_price).
--
-- SECURITY
-- * Narrower than today, not wider: any member can already UPDATE products.price through RLS; this path requires
--   "Edit purchases" (unchanged) and "Edit prices" for selling prices, both checked in the database.
-- * Cost writes are as before (recording or editing a purchase sets the product's cost by design: staff without
--   "See cost prices" type the invoice cost). The cost leak in the returned rows is closed.
-- * Grants unchanged: authenticated and service_role only.
--
-- ROLLBACK
--   DROP FUNCTION public.edit_purchase(uuid, text, date, date, text, jsonb, numeric, text, text, integer, numeric, boolean);
--   then re-run edit_purchase and its grants from carehub_20270131_purchase_totals_reconcile.sql. Deploy the previous
--   app first, or price changes show "available once the latest database update is applied" (other edits work).
--   Prices and costs already set stay set; "wholesale" kept on lines is ignored by the older body.
-- ─────────────────────────────────────────────────────────────────────────────

DROP FUNCTION IF EXISTS public.edit_purchase(uuid, text, date, date, text, jsonb, numeric, text, text, integer, numeric);

CREATE OR REPLACE FUNCTION public.edit_purchase(
  p_purchase_id uuid,
  p_supplier_name text,
  p_supply_date date,
  p_due_date date,
  p_notes text,
  p_items jsonb,
  p_amount_paid numeric,
  p_reason text,
  p_staff_name text DEFAULT NULL,
  -- What the screen loaded: when either has moved since (another edit, or a payment recorded meanwhile), the
  -- edit is refused rather than overwriting it. NULL skips the check (older callers).
  p_expected_edit_count integer DEFAULT NULL,
  p_expected_amount_paid numeric DEFAULT NULL,
  -- carehub_20270223: lines marked apply_price set their product's selling prices (needs "Edit prices").
  p_apply_prices boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_p        public.purchases%ROWTYPE;
  v_biz      uuid;
  v_reason   text := nullif(btrim(coalesce(p_reason, '')), '');
  v_supplier text := nullif(btrim(coalesce(p_supplier_name, '')), '');
  v_notes    text := nullif(btrim(coalesce(p_notes, '')), '');
  v_staff    text := nullif(btrim(coalesce(p_staff_name, '')), '');
  v_old      jsonb;
  v_old_map  jsonb := '{}'::jsonb;
  v_new      jsonb := '[]'::jsonb;
  v_ops      jsonb := '[]'::jsonb;
  v_seen     text[] := '{}';
  v_touched  uuid[] := '{}';
  v_edit_no  integer;
  v_created  integer := 0;
  e          jsonb;
  o          jsonb;
  op         jsonb;
  i          integer := 0;
  v_id       text;
  v_name     text;
  v_qty      numeric;
  v_cost     numeric;
  v_sell     numeric;
  v_batch    text;
  v_expiry   date;
  v_barcode  text;
  v_cat      text;
  v_pid      uuid;
  v_old_pid  uuid;
  v_old_recv integer;
  v_old_base integer;
  v_batch_id uuid;
  v_mode     text;
  v_pname    text;
  v_pbarcode text;
  v_pcost    numeric;
  v_other    text;
  v_stock    integer;
  v_base     integer;
  v_total    numeric := 0;
  v_qty_total numeric := 0;
  v_amount   numeric;
  v_units    integer := 0;
  v_paid     numeric;
  v_old_paid numeric;
  v_balance  numeric;
  v_status   text;
  v_debt     public.debts%ROWTYPE;
  v_label    text;
  v_canon_old jsonb;
  v_canon_new jsonb;
  v_result   public.purchases%ROWTYPE;
  v_whole    numeric;
  v_apply    boolean;
  v_can_price boolean := false;
  v_can_cost boolean := false;
  v_pprice   numeric;
  v_pwhole   numeric;
  v_prices   jsonb := '[]'::jsonb;
  v_price_ops integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to edit purchases.' USING ERRCODE = '42501'; END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 OR length(v_reason) > 300 THEN
    RAISE EXCEPTION 'Say why the purchase is being changed (3 to 300 characters).' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_p FROM public.purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND OR v_p.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Purchase not found.' USING ERRCODE = 'P0002';
  END IF;
  v_biz := v_p.business_id;
  IF NOT public.can_edit_purchases(v_biz) THEN
    RAISE EXCEPTION 'You are not allowed to edit purchases. Ask the Owner for the "Edit purchases" permission.' USING ERRCODE = '42501';
  END IF;
  v_can_cost := coalesce(public.can_view_cost_price(v_biz), false);
  IF coalesce(p_apply_prices, false) THEN
    v_can_price := coalesce(public.can_edit_prices(v_biz), false);
    IF NOT v_can_price THEN
      RAISE EXCEPTION 'You are not allowed to change selling prices. Ask the Owner for the "Edit prices" permission, or leave the prices as they are.' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF (p_expected_edit_count IS NOT NULL AND p_expected_edit_count <> coalesce(v_p.edit_count, 0))
     OR (p_expected_amount_paid IS NOT NULL AND round(p_expected_amount_paid, 2) <> round(coalesce(v_p.amount_paid, 0), 2)) THEN
    RAISE EXCEPTION 'This purchase was changed while you were editing it (another edit or a payment). Close it, open it again and redo your change.'
      USING ERRCODE = '22023';
  END IF;

  -- Header
  IF v_supplier IS NULL OR length(v_supplier) > 200 THEN
    RAISE EXCEPTION 'Enter the supplier name (up to 200 characters).' USING ERRCODE = '22023';
  END IF;
  IF p_supply_date IS NULL OR p_supply_date > current_date + 1 THEN
    RAISE EXCEPTION 'Enter a supply date that is not in the future.' USING ERRCODE = '22023';
  END IF;
  IF v_notes IS NOT NULL AND length(v_notes) > 1000 THEN
    RAISE EXCEPTION 'Notes can be up to 1000 characters.' USING ERRCODE = '22023';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'A purchase needs at least one item.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_items) > 500 THEN
    RAISE EXCEPTION 'A purchase can have up to 500 items.' USING ERRCODE = '22023';
  END IF;

  v_old := public.purchase_items_normalized(v_p);
  FOR o IN SELECT value FROM jsonb_array_elements(v_old) LOOP
    v_old_map := v_old_map || jsonb_build_object(o ->> 'id', o);
  END LOOP;
  v_edit_no := coalesce(v_p.edit_count, 0) + 1;
  v_label := 'Purchase from ' || v_supplier || ' edited: ' || v_reason;

  -- ── Lines: validate, resolve the product, plan the stock change ──
  FOR e IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    i := i + 1;
    IF jsonb_typeof(e) <> 'object' THEN
      RAISE EXCEPTION 'Line %: not a valid item.', i USING ERRCODE = '22023';
    END IF;
    v_id := nullif(btrim(coalesce(e ->> 'id', '')), '');
    v_name := nullif(btrim(coalesce(e ->> 'name', '')), '');
    v_qty := public.purchase_num(e ->> 'qty');
    v_cost := round(public.purchase_num(e ->> 'cost'), 2);
    v_sell := CASE WHEN public.purchase_num(e ->> 'sell') > 0 THEN round(public.purchase_num(e ->> 'sell'), 2) END;
    v_whole := CASE WHEN public.purchase_num(e ->> 'wholesale') > 0 THEN round(public.purchase_num(e ->> 'wholesale'), 2) END;
    v_apply := v_can_price AND coalesce(e ->> 'apply_price', '') = 'true';
    IF coalesce(v_sell, 0) > 1000000000 OR coalesce(v_whole, 0) > 1000000000 THEN
      RAISE EXCEPTION 'Line %: the selling price is too large.', i USING ERRCODE = '22023';
    END IF;
    v_batch := nullif(btrim(coalesce(e ->> 'batch', '')), '');
    v_barcode := nullif(btrim(coalesce(e ->> 'barcode', '')), '');
    v_cat := coalesce(nullif(btrim(coalesce(e ->> 'cat', '')), ''), 'Medicines');
    BEGIN
      v_expiry := nullif(btrim(coalesce(e ->> 'expiry', '')), '')::date;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Line %: the expiry date is not a valid date.', i USING ERRCODE = '22023';
    END;

    IF v_id IS NULL OR length(v_id) > 64 OR v_id = ANY (v_seen) THEN
      RAISE EXCEPTION 'Line %: the line is missing its id. Reload the purchase and try again.', i USING ERRCODE = '22023';
    END IF;
    v_seen := v_seen || v_id;
    IF v_name IS NULL OR length(v_name) > 200 THEN
      RAISE EXCEPTION 'Line %: enter the product name.', i USING ERRCODE = '22023';
    END IF;

    -- A line recorded without a quantity (no_qty, from an upload: carehub_20270131) keeps its amount, and adds no
    -- stock, until its quantity and unit cost are entered; it is then received like a new line (below). Only a
    -- line that already had no quantity can stay that way: a new line, or one that added stock, needs a quantity.
    o := v_old_map -> v_id;
    IF coalesce(e ->> 'no_qty', '') = 'true' AND public.purchase_num(e ->> 'qty') = 0 THEN
      IF o IS NULL OR coalesce(o ->> 'no_qty', '') <> 'true' THEN
        RAISE EXCEPTION 'Line % (%): the quantity must be a whole number above zero.', i, v_name USING ERRCODE = '22023';
      END IF;
      v_amount := round(public.purchase_num(e ->> 'amount'), 2);
      IF v_amount <= 0 OR v_amount > 1000000000 THEN
        RAISE EXCEPTION 'Line % (%): enter the amount for this line, or its quantity and unit cost.', i, v_name USING ERRCODE = '22023';
      END IF;
      IF (v_batch IS NOT NULL AND length(v_batch) > 100) OR (v_barcode IS NOT NULL AND length(v_barcode) > 64) THEN
        RAISE EXCEPTION 'Line % (%): the batch number or barcode is too long.', i, v_name USING ERRCODE = '22023';
      END IF;
      v_new := v_new || jsonb_build_array(jsonb_build_object(
        'id', v_id, 'name', v_name, 'qty', NULL, 'cost', NULL, 'amount', v_amount, 'no_qty', true, 'sell', NULL, 'wholesale', NULL,
        'batch', v_batch, 'expiry', v_expiry::text, 'barcode', v_barcode, 'cat', v_cat,
        'product_id', o -> 'product_id', 'batch_id', NULL, 'ledger_base', 0));
      v_total := v_total + v_amount;
      CONTINUE;
    END IF;
    IF v_qty <= 0 OR v_qty <> trunc(v_qty) OR v_qty > 1000000 THEN
      RAISE EXCEPTION 'Line % (%): the quantity must be a whole number above zero.', i, v_name USING ERRCODE = '22023';
    END IF;
    IF v_cost <= 0 OR v_cost > 1000000000 THEN
      RAISE EXCEPTION 'Line % (%): enter the unit cost.', i, v_name USING ERRCODE = '22023';
    END IF;
    IF (v_batch IS NOT NULL AND length(v_batch) > 100) OR (v_barcode IS NOT NULL AND length(v_barcode) > 64) THEN
      RAISE EXCEPTION 'Line % (%): the batch number or barcode is too long.', i, v_name USING ERRCODE = '22023';
    END IF;

    o := v_old_map -> v_id;
    v_old_pid := nullif(o ->> 'product_id', '')::uuid;
    v_old_base := coalesce((o ->> 'ledger_base')::int, 0);
    v_old_recv := CASE WHEN v_old_pid IS NULL THEN 0
                       ELSE v_old_base + public.purchase_line_received(v_biz, v_p.id, v_id, v_old_pid) END;
    v_batch_id := nullif(o ->> 'batch_id', '')::uuid;
    IF v_old_pid IS NOT NULL AND v_batch_id IS NULL THEN
      SELECT batch_id INTO v_batch_id FROM public.stock_movements
       WHERE business_id = v_biz AND source_id = v_p.id::text AND source_line_id = v_id AND product_id = v_old_pid
         AND batch_id IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 1;
    END IF;
    -- Completing a line that had no quantity: it has added nothing yet, so it is received like a new line.
    IF o IS NOT NULL AND coalesce(o ->> 'no_qty', '') = 'true' THEN
      v_old_pid := NULL; v_old_recv := 0; v_batch_id := NULL;
    END IF;

    -- A line that added stock to a product nobody can identify (recorded before the ledger under a name that
    -- matches no product) keeps its product and quantity; its prices, batch text and dates can still change.
    IF o IS NOT NULL AND v_old_pid IS NULL AND v_old_base > 0 THEN
      IF public.purchase_product_key(v_name) <> public.purchase_product_key(o ->> 'name')
         OR v_qty <> public.purchase_num(o ->> 'qty') THEN
        RAISE EXCEPTION 'Line % (%) is not linked to a product in Inventory, so its product and quantity cannot be changed here. Correct the stock in Inventory instead.', i, o ->> 'name'
          USING ERRCODE = '22023';
      END IF;
      v_new := v_new || jsonb_build_array(jsonb_build_object(
        'id', v_id, 'name', v_name, 'qty', v_qty::int, 'cost', v_cost, 'sell', v_sell, 'wholesale', v_whole, 'batch', v_batch,
        'expiry', v_expiry::text, 'barcode', v_barcode, 'cat', v_cat,
        'product_id', NULL, 'batch_id', NULL, 'ledger_base', v_old_base)
        || CASE WHEN coalesce((o ->> 'summary')::boolean, false) THEN '{"summary": true}'::jsonb ELSE '{}'::jsonb END);
      v_total := v_total + round(v_qty * v_cost, 2);
      v_qty_total := v_qty_total + round(v_qty * v_cost, 2);
      v_units := v_units + v_qty::int;
      CONTINUE;
    END IF;

    -- Which product does the line stock now? An explicit product, else the barcode, else the exact name,
    -- else a new product (as recording a purchase does).
    v_pid := NULL;
    IF (e ->> 'product_id') ~ '^[0-9a-fA-F-]{36}$' THEN
      SELECT id INTO v_pid FROM public.products WHERE id = (e ->> 'product_id')::uuid AND business_id = v_biz;
      IF v_pid IS NULL THEN
        RAISE EXCEPTION 'Line % (%): that product is no longer in Inventory. Pick it again.', i, v_name USING ERRCODE = '22023';
      END IF;
    END IF;
    IF v_pid IS NULL AND v_barcode IS NOT NULL THEN
      SELECT CASE WHEN count(*) = 1 THEN min(id::text)::uuid END INTO v_pid
        FROM public.products WHERE business_id = v_biz AND btrim(barcode) = v_barcode;
    END IF;
    IF v_pid IS NULL THEN
      SELECT CASE WHEN count(*) = 1 THEN min(id::text)::uuid END INTO v_pid
        FROM public.products WHERE business_id = v_biz AND public.purchase_product_key(name) = public.purchase_product_key(v_name);
    END IF;
    IF v_pid IS NULL THEN
      -- Retail and wholesale as entered (with neither, retail = cost + 50%, as recording a purchase does); reorder
      -- level 1, the default since carehub_20270222.
      INSERT INTO public.products (business_id, name, category, price, wholesale_price, cost_price, stock, reorder_level, list_on_carefind, barcode)
      VALUES (v_biz, v_name, v_cat, coalesce(v_sell, CASE WHEN v_whole IS NULL THEN ceil(v_cost * 1.5) ELSE 0 END), v_whole, v_cost, 0, 1, true, NULL)
      RETURNING id INTO v_pid;
      v_created := v_created + 1;
    END IF;

    SELECT name, nullif(btrim(barcode), ''), tracking_mode, cost_price, stock, price, wholesale_price
      INTO v_pname, v_pbarcode, v_mode, v_pcost, v_stock, v_pprice, v_pwhole
      FROM public.products WHERE id = v_pid FOR UPDATE;
    v_name := v_pname;

    -- Selling prices (carehub_20270223): a line the person repriced in this edit sets its product's retail and
    -- wholesale prices, as Inventory ▸ Edit would (blank retail is 0, blank wholesale is none). Only lines marked
    -- apply_price, and only with "Edit prices" (checked above): an untouched line never moves a price.
    IF v_apply AND (round(coalesce(v_pprice, 0), 2) IS DISTINCT FROM coalesce(v_sell, 0)
                    OR round(v_pwhole, 2) IS DISTINCT FROM v_whole) THEN
      UPDATE public.products SET price = coalesce(v_sell, 0), wholesale_price = v_whole WHERE id = v_pid;
      v_price_ops := v_price_ops + 1;
      v_prices := v_prices || jsonb_build_array(jsonb_build_object(
        'product_id', v_pid, 'name', v_name, 'kind', 'selling',
        'price_before', coalesce(v_pprice, 0), 'price', coalesce(v_sell, 0), 'wholesale_before', v_pwhole, 'wholesale', v_whole));
    END IF;

    -- Barcode: kept on the product when it has none and no other product uses it.
    IF v_barcode IS NOT NULL THEN
      IF v_pbarcode IS NOT NULL AND v_pbarcode <> v_barcode THEN
        RAISE EXCEPTION 'Line % (%): this product already has barcode %. Change barcodes in Inventory.', i, v_name, v_pbarcode USING ERRCODE = '22023';
      END IF;
      SELECT name INTO v_other FROM public.products
       WHERE business_id = v_biz AND id <> v_pid AND btrim(barcode) = v_barcode LIMIT 1;
      IF FOUND THEN
        RAISE EXCEPTION 'Line % (%): barcode % belongs to %.', i, v_name, v_barcode, v_other USING ERRCODE = '22023';
      END IF;
      IF v_pbarcode IS NULL THEN
        UPDATE public.products SET barcode = v_barcode WHERE id = v_pid;
      END IF;
    END IF;

    IF v_mode <> 'none' AND v_batch IS NULL THEN
      RAISE EXCEPTION 'Line % (%): this product is tracked by batch; enter its batch number.', i, v_name USING ERRCODE = '22023';
    END IF;
    IF v_mode = 'batch_expiry' AND v_expiry IS NULL THEN
      RAISE EXCEPTION 'Line % (%): this product is tracked by batch and expiry; enter the expiry date.', i, v_name USING ERRCODE = '22023';
    END IF;

    v_base := 0;
    IF v_old_pid IS NOT NULL AND v_old_pid = v_pid THEN
      -- Same product: move the difference, into or out of the batch this line created.
      v_base := v_old_base;
      IF v_batch_id IS NOT NULL THEN
        UPDATE public.stock_batches SET batch_number = v_batch, expiry_date = v_expiry
         WHERE id = v_batch_id AND business_id = v_biz
           AND (batch_number IS DISTINCT FROM v_batch OR expiry_date IS DISTINCT FROM v_expiry);
      END IF;
      IF v_qty::int <> v_old_recv THEN
        v_ops := v_ops || jsonb_build_array(jsonb_build_object(
          'line', i, 'line_id', v_id, 'name', v_name, 'product_id', v_pid, 'delta', v_qty::int - v_old_recv,
          'batch_id', v_batch_id, 'new_batch', v_batch, 'new_expiry', v_expiry, 'kind', 'adjust',
          'received', v_old_recv, 'type', 'correction'));
      END IF;
      -- A unit cost changed in this edit becomes the product's cost (carehub_20270223; before, only when the product's
      -- cost still equalled the old line cost), unless a later purchase has received this product since: its cost is
      -- the newer one and is kept, and the result says so.
      IF o IS NOT NULL AND v_cost <> round(public.purchase_num(o ->> 'cost'), 2) THEN
        IF EXISTS (SELECT 1 FROM public.stock_movements m
                    WHERE m.business_id = v_biz AND m.product_id = v_pid AND m.movement_type = 'purchase_receipt'
                      AND m.source_id IS DISTINCT FROM v_p.id::text AND m.created_at > v_p.created_at) THEN
          v_prices := v_prices || jsonb_build_array(jsonb_build_object('product_id', v_pid, 'name', v_name, 'kind', 'cost_kept'));
        ELSIF round(coalesce(v_pcost, 0), 2) <> v_cost THEN
          UPDATE public.products SET cost_price = v_cost WHERE id = v_pid;
          v_prices := v_prices || jsonb_build_array(jsonb_build_object('product_id', v_pid, 'name', v_name, 'kind', 'cost'));
        END IF;
      END IF;
    ELSE
      -- New line, or the line now stocks another product: take back what it added, receive into the new one.
      IF v_old_pid IS NOT NULL AND v_old_recv <> 0 THEN
        v_ops := v_ops || jsonb_build_array(jsonb_build_object(
          'line', i, 'line_id', v_id, 'name', o ->> 'name', 'product_id', v_old_pid, 'delta', -v_old_recv,
          'batch_id', v_batch_id, 'kind', 'reverse', 'received', v_old_recv, 'type', 'correction'));
      END IF;
      v_batch_id := NULL;
      v_ops := v_ops || jsonb_build_array(jsonb_build_object(
        'line', i, 'line_id', v_id, 'name', v_name, 'product_id', v_pid, 'delta', v_qty::int,
        'batch_id', NULL, 'new_batch', v_batch, 'new_expiry', v_expiry, 'kind', 'receive', 'received', 0,
        'type', 'purchase_receipt'));
    END IF;

    v_new := v_new || jsonb_build_array(jsonb_build_object(
      'id', v_id, 'name', v_name, 'qty', v_qty::int, 'cost', v_cost, 'sell', v_sell, 'wholesale', v_whole, 'batch', v_batch,
      'expiry', v_expiry::text, 'barcode', v_barcode, 'cat', v_cat,
      'product_id', v_pid, 'batch_id', v_batch_id, 'ledger_base', v_base));
    v_total := v_total + round(v_qty * v_cost, 2);
    v_qty_total := v_qty_total + round(v_qty * v_cost, 2);
    v_units := v_units + v_qty::int;
  END LOOP;

  -- Lines removed by the edit give back what they added.
  FOR o IN SELECT value FROM jsonb_array_elements(v_old) LOOP
    CONTINUE WHEN (o ->> 'id') = ANY (v_seen);
    v_old_pid := nullif(o ->> 'product_id', '')::uuid;
    v_old_base := coalesce((o ->> 'ledger_base')::int, 0);
    IF v_old_pid IS NULL THEN
      IF v_old_base > 0 THEN
        RAISE EXCEPTION '% is not linked to a product in Inventory, so it cannot be removed here. Correct the stock in Inventory instead.', o ->> 'name'
          USING ERRCODE = '22023';
      END IF;
      CONTINUE;
    END IF;
    v_old_recv := v_old_base + public.purchase_line_received(v_biz, v_p.id, o ->> 'id', v_old_pid);
    CONTINUE WHEN v_old_recv = 0;
    v_batch_id := nullif(o ->> 'batch_id', '')::uuid;
    IF v_batch_id IS NULL THEN
      SELECT batch_id INTO v_batch_id FROM public.stock_movements
       WHERE business_id = v_biz AND source_id = v_p.id::text AND source_line_id = o ->> 'id' AND product_id = v_old_pid
         AND batch_id IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 1;
    END IF;
    v_ops := v_ops || jsonb_build_array(jsonb_build_object(
      'line', NULL, 'line_id', o ->> 'id', 'name', o ->> 'name', 'product_id', v_old_pid, 'delta', -v_old_recv,
      'batch_id', v_batch_id, 'kind', 'remove', 'received', v_old_recv, 'type', 'correction'));
  END LOOP;

  -- Money
  v_total := round(v_total, 2);
  v_old_paid := round(coalesce(v_p.amount_paid, 0), 2);
  v_paid := CASE WHEN p_amount_paid IS NULL THEN v_old_paid ELSE round(p_amount_paid, 2) END;
  IF v_paid < 0 THEN
    RAISE EXCEPTION 'The amount paid cannot be negative.' USING ERRCODE = '22023';
  END IF;
  IF v_paid > v_total THEN
    RAISE EXCEPTION 'The amount paid (%) is more than the new total (%). Lower the amount paid, or record the refund from the supplier first.',
      to_char(v_paid, 'FM999,999,999,990.00'), to_char(v_total, 'FM999,999,999,990.00') USING ERRCODE = '22023';
  END IF;
  v_balance := greatest(v_total - v_paid, 0);
  v_status := CASE WHEN v_balance <= 0 THEN 'paid' WHEN v_paid > 0 THEN 'partial' ELSE 'pending' END;

  -- Nothing changed: say so and write nothing.
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', x ->> 'id', 'name', public.purchase_product_key(x ->> 'name'),
           'qty', public.purchase_num(x ->> 'qty'), 'cost', round(public.purchase_num(x ->> 'cost'), 2),
           'amount', round(public.purchase_num(x ->> 'amount'), 2),
           'sell', CASE WHEN public.purchase_num(x ->> 'sell') > 0 THEN round(public.purchase_num(x ->> 'sell'), 2) END,
           'wholesale', CASE WHEN public.purchase_num(x ->> 'wholesale') > 0 THEN round(public.purchase_num(x ->> 'wholesale'), 2) END,
           'batch', nullif(btrim(coalesce(x ->> 'batch', '')), ''), 'expiry', nullif(x ->> 'expiry', ''),
           'barcode', nullif(btrim(coalesce(x ->> 'barcode', '')), ''), 'product_id', x ->> 'product_id') ORDER BY n), '[]')
    INTO v_canon_old FROM jsonb_array_elements(v_old) WITH ORDINALITY t(x, n);
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', x ->> 'id', 'name', public.purchase_product_key(x ->> 'name'),
           'qty', public.purchase_num(x ->> 'qty'), 'cost', round(public.purchase_num(x ->> 'cost'), 2),
           'amount', round(public.purchase_num(x ->> 'amount'), 2),
           'sell', CASE WHEN public.purchase_num(x ->> 'sell') > 0 THEN round(public.purchase_num(x ->> 'sell'), 2) END,
           'wholesale', CASE WHEN public.purchase_num(x ->> 'wholesale') > 0 THEN round(public.purchase_num(x ->> 'wholesale'), 2) END,
           'batch', nullif(btrim(coalesce(x ->> 'batch', '')), ''), 'expiry', nullif(x ->> 'expiry', ''),
           'barcode', nullif(btrim(coalesce(x ->> 'barcode', '')), ''), 'product_id', x ->> 'product_id') ORDER BY n), '[]')
    INTO v_canon_new FROM jsonb_array_elements(v_new) WITH ORDINALITY t(x, n);
  IF jsonb_array_length(v_ops) = 0 AND v_created = 0 AND v_price_ops = 0 AND jsonb_array_length(v_prices) = 0 AND v_canon_old = v_canon_new
     AND btrim(v_p.supplier_name) = v_supplier
     AND public.purchase_effective_date(v_p.supply_date, v_p.created_at) = p_supply_date
     AND coalesce(nullif(v_p.due_date, ''), '') = coalesce(p_due_date::text, '')
     AND coalesce(nullif(btrim(v_p.notes), ''), '') = coalesce(v_notes, '')
     AND v_paid = v_old_paid THEN
    RETURN jsonb_build_object('purchase', to_jsonb(v_p), 'unchanged', true, 'products', '[]'::jsonb, 'stock_changes', '[]'::jsonb);
  END IF;

  -- ── Stock: increases first, so moving units between lines of one product never dips below zero ──
  FOR op IN SELECT x FROM jsonb_array_elements(v_ops) x ORDER BY ((x ->> 'delta')::int < 0), (x ->> 'line')::int NULLS LAST LOOP
    v_pid := (op ->> 'product_id')::uuid;
    v_batch_id := nullif(op ->> 'batch_id', '')::uuid;
    SELECT tracking_mode INTO v_mode FROM public.products WHERE id = v_pid;
    -- A received line gets a batch of its own when it names one, as receive_stock does. An increase on a line
    -- that has no batch gets one only when the product is tracked (a batch holding just the extra units of an
    -- untracked product would mislead).
    IF (op ->> 'delta')::int > 0 AND v_batch_id IS NULL
       AND (op ->> 'kind' = 'receive' OR v_mode <> 'none')
       AND (nullif(op ->> 'new_batch', '') IS NOT NULL OR nullif(op ->> 'new_expiry', '') IS NOT NULL) THEN
      INSERT INTO public.stock_batches (business_id, product_id, product_name, batch_number, quantity, expiry_date,
                                        date_received, supplier_source, status, received_by, location_id)
      SELECT v_biz, v_pid, pr.name, nullif(op ->> 'new_batch', ''), 0, nullif(op ->> 'new_expiry', '')::date,
             p_supply_date, v_supplier, 'available', auth.email(), NULL
        FROM public.products pr WHERE pr.id = v_pid
      RETURNING id INTO v_batch_id;
      -- Remember the batch on the line so later edits move the same batch.
      v_new := (SELECT jsonb_agg(CASE WHEN x ->> 'id' = op ->> 'line_id' AND x ->> 'product_id' = op ->> 'product_id'
                                      THEN x || jsonb_build_object('batch_id', v_batch_id) ELSE x END ORDER BY n)
                  FROM jsonb_array_elements(v_new) WITH ORDINALITY t(x, n));
    END IF;
    BEGIN
      PERFORM public.apply_stock_change(
        v_biz, v_pid, (op ->> 'delta')::int, op ->> 'type', v_batch_id,
        'purchase_edit', v_p.id::text, op ->> 'line_id', v_label,
        'purchase_edit:' || v_p.id || ':' || v_edit_no || ':' || (op ->> 'line_id') || ':' || (op ->> 'kind') || ':' || v_pid,
        NULL);
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM LIKE 'INSUFFICIENT_STOCK%' THEN
        SELECT stock INTO v_stock FROM public.products WHERE id = v_pid;
        IF op ->> 'kind' = 'adjust' THEN
          RAISE EXCEPTION 'Line % (%): only % in stock now, so this purchase cannot take back % units. The lowest quantity you can set is %.',
            op ->> 'line', op ->> 'name', greatest(coalesce(v_stock, 0), 0), -(op ->> 'delta')::int,
            greatest((op ->> 'received')::int - greatest(coalesce(v_stock, 0), 0), 1) USING ERRCODE = '22023';
        ELSE
          RAISE EXCEPTION '%: only % of the % units this purchase added are still in stock, so the line cannot be removed or moved to another product.',
            op ->> 'name', greatest(coalesce(v_stock, 0), 0), (op ->> 'received')::int USING ERRCODE = '22023';
        END IF;
      ELSIF SQLERRM LIKE 'BATCH_REQUIRED%' THEN
        RAISE EXCEPTION '%: this product is tracked by batch, and the units this purchase added have no batch to take them from. Correct the stock in Stock & Batches.', op ->> 'name'
          USING ERRCODE = '22023';
      END IF;
      RAISE;
    END;
    v_touched := v_touched || v_pid;
  END LOOP;

  -- ── The purchase ──
  UPDATE public.purchases SET
    supplier_name = v_supplier,
    supply_date = p_supply_date::text,
    due_date = coalesce(p_due_date::text, ''),
    notes = coalesce(v_notes, ''),
    items = v_new,
    product_name = (SELECT string_agg(x ->> 'name', ', ' ORDER BY n) FROM jsonb_array_elements(v_new) WITH ORDINALITY t(x, n)),
    quantity = v_units,
    -- The average unit cost of the lines with a quantity (an amount-only line has no units).
    cost_price = CASE WHEN v_units > 0 THEN round(v_qty_total / v_units, 2) ELSE 0 END,
    total_cost = v_total,
    amount_paid = v_paid,
    balance = v_balance,
    status = v_status,
    expiry = (SELECT min(nullif(x ->> 'expiry', '')::date) FROM jsonb_array_elements(v_new) x),
    batch = (SELECT string_agg(DISTINCT x ->> 'batch', ', ') FROM jsonb_array_elements(v_new) x WHERE nullif(x ->> 'batch', '') IS NOT NULL),
    edited_at = now(),
    edit_count = v_edit_no
  WHERE id = v_p.id
  RETURNING * INTO v_result;

  -- ── Payments: a changed amount paid is recorded as a correction, so history adds up to amount_paid ──
  IF btrim(v_p.supplier_name) <> v_supplier THEN
    UPDATE public.purchase_payments SET supplier_name = v_supplier WHERE purchase_id = v_p.id AND business_id = v_biz;
  END IF;
  IF v_paid <> v_old_paid THEN
    INSERT INTO public.purchase_payments (business_id, purchase_id, supplier_name, amount, method, kind, paid_on, note,
                                          balance_after, recorded_by, staff_name)
    VALUES (v_biz, v_p.id, v_supplier, v_paid - v_old_paid, 'Other', 'correction', current_date,
            left('Corrected in an edit: ' || v_reason, 300), v_balance, auth.uid(), left(v_staff, 120));
  END IF;

  -- ── The "we owe" debt follows the purchase ──
  SELECT * INTO v_debt FROM public.debts
   WHERE business_id = v_biz AND source = 'purchase' AND source_ref = v_p.id::text
   ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN
    UPDATE public.debts
       SET amount = v_total, amount_paid = v_paid, balance = v_balance,
           status = CASE WHEN v_balance <= 0 THEN 'paid' ELSE 'pending' END,
           party_name = v_supplier, due_date = coalesce(p_due_date::text, '')
     WHERE id = v_debt.id;
  ELSIF v_balance > 0 THEN
    INSERT INTO public.debts (business_id, direction, party_name, amount, amount_paid, balance, due_date, status, description, source, source_ref)
    VALUES (v_biz, 'we_owe', v_supplier, v_total, v_paid, v_balance, coalesce(p_due_date::text, ''), 'pending',
            'Purchase: ' || (v_new -> 0 ->> 'name') || CASE WHEN jsonb_array_length(v_new) > 1 THEN ' +' || (jsonb_array_length(v_new) - 1) || ' more' ELSE '' END
              || ': Due: ' || coalesce(p_due_date::text, 'Not set'),
            'purchase', v_p.id::text);
  END IF;

  -- ── Audit ──
  INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (auth.uid(), CASE WHEN public.is_business_owner(v_biz) THEN 'owner' ELSE 'staff' END, v_biz, 'purchase.edited', 'purchase', v_p.id,
    jsonb_build_object(
      'reason', v_reason, 'staff_name', v_staff, 'edit_no', v_edit_no,
      'before', jsonb_build_object('supplier_name', v_p.supplier_name, 'supply_date', v_p.supply_date, 'due_date', v_p.due_date,
                                   'notes', v_p.notes, 'items', v_old, 'total_cost', v_p.total_cost, 'amount_paid', v_p.amount_paid,
                                   'balance', v_p.balance),
      'after', jsonb_build_object('supplier_name', v_supplier, 'supply_date', p_supply_date, 'due_date', p_due_date,
                                  'notes', v_notes, 'items', v_new, 'total_cost', v_total, 'amount_paid', v_paid, 'balance', v_balance),
      'stock', (SELECT coalesce(jsonb_agg(jsonb_build_object('product_id', x ->> 'product_id', 'name', x ->> 'name', 'change', (x ->> 'delta')::int)), '[]')
                  FROM jsonb_array_elements(v_ops) x),
      'products_created', v_created,
      -- Which products had a selling price (before and after) or their cost set by the edit. Cost values are not
      -- copied here: the line items above already carry the purchase's own unit costs.
      'prices', v_prices));

  RETURN jsonb_build_object(
    'purchase', to_jsonb(v_result),
    'unchanged', false,
    'created_products', v_created,
    'prices', v_prices,
    'stock_changes', (SELECT coalesce(jsonb_agg(jsonb_build_object('product_id', x ->> 'product_id', 'name', x ->> 'name', 'change', (x ->> 'delta')::int)), '[]')
                        FROM jsonb_array_elements(v_ops) x),
    -- Every product the edit touched, as stored now, so the screen updates Inventory and POS without a reload.
    -- cost_price only for people allowed to see costs (carehub_20270203 closed the column to the API roles; this
    -- function runs as its owner, so it removes the cost itself).
    'products', (SELECT coalesce(jsonb_agg(CASE WHEN v_can_cost THEN to_jsonb(pr) ELSE to_jsonb(pr) - 'cost_price' END), '[]') FROM public.products pr
                  WHERE pr.business_id = v_biz
                    AND pr.id IN (SELECT (x ->> 'product_id')::uuid FROM jsonb_array_elements(v_new) x WHERE x ->> 'product_id' IS NOT NULL
                                  UNION SELECT unnest(v_touched))));
END $$;

REVOKE ALL ON FUNCTION public.edit_purchase(uuid, text, date, date, text, jsonb, numeric, text, text, integer, numeric, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_purchase(uuid, text, date, date, text, jsonb, numeric, text, text, integer, numeric, boolean) TO authenticated, service_role;
