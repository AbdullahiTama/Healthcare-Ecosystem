-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270419_purchase_orders_receiving
-- A purchase can be saved without receiving it (a draft order); stock arrives only when the order is received, in full
-- or in parts, each receipt through record_purchase. A product's batches can be read with the purchase they came from.
-- Owner brief 2026-12-19 ("Purchase and inventory synchronisation").
-- Docs:  docs/architecture/Purchase-Inventory-Sync.md (§ Drafts, receiving and expiry)
-- Tests: scripts/db-tests/purchaseOrdersReceiving.pglite.mjs (PGlite, on the production purchase chain).
--
-- Status: APPLIED 2026-12-26 with the owner's approval (version 20261226195219), after carehub_20270410 (version
--         20261226194915). Applied text md5 29b268a48ca30f850db58f29acb42fc5 (comments outside bodies and blank lines
--         removed; bodies byte for byte and md5-matched after applying; VERIFY passed).
--         Uses hr_today (carehub_20270328_hr_employees, applied). The expiry entered on a received line reaches the
--         product through carehub_20270412_purchase_expiry_and_payment_filters (applied 2026-12-20), whose trigger runs
--         on every purchase receipt, so receipts from an order need nothing more here.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * Recording a purchase was the only way to enter one, and recording receives it: every line goes into stock at once.
--   A purchase entered before the goods arrive (ordered, or invoiced ahead) had to be kept on paper or added to stock
--   early. The browser kept an unsaved draft on one device only.
-- * Nothing showed a product's batches with the purchase each came from, or a purchase's batches from the purchase.
--
-- WHAT
-- 1. purchase_orders: a saved purchase that is not (fully) received. Status draft → partially_received → received, or
--    cancelled. Lines have the shape record_purchase takes (id, product_id, name, qty, cost, sell, wholesale,
--    apply_price, batch, expiry, barcode, cat). It is NOT a purchase: nothing reads it as spend, stock or debt.
--    Written only through the functions below; members read their business's rows.
-- 2. purchases.order_id: the order a purchase was received from. A receipt's line ids are the order's line ids, so what
--    has been received of each order line is read from the receipts themselves (an edit or deletion of a receipt is
--    reflected at once; nothing is stored twice).
-- 3. save_purchase_order: create (idempotent on request_key) or change an order. A draft is changed freely by the
--    person who saved it, the Owner or a role with Edit purchases; once partly received, only the Owner or Edit
--    purchases may change it, and a line can never go below what has been received (raising it is the authorised way
--    to receive more than first ordered). Optimistic: a change made meanwhile by someone else is refused, not
--    overwritten. Audited (purchase_order.saved).
-- 4. receive_purchase_order: receives all outstanding quantities, or the quantities given per line (with the batch
--    and expiry on the delivery when they differ), through record_purchase: one transaction, products, batches,
--    ledger, debt, audit. Refuses more than is outstanding. The receipt's request key is derived from the order and
--    the caller's key, so a retry returns the receipt already recorded and never receives twice. Audited
--    (purchase_order.received).
-- 5. cancel_purchase_order: the rest of an order is no longer expected (reason required, audited). Receipts stay.
-- 6. get_purchase_orders: a business's orders with, per line, ordered / received / outstanding.
-- 7. (No expiry trigger here.) A receipt is a record_purchase call, so carehub_20270412's stock_movements_purchase_expiry
--    trigger sets the product's expiry from each received batch exactly as for a purchase recorded directly. The expiry
--    of each delivery is the one entered on it (a different batch keeps its own date); none is ever invented.
-- 8. get_product_batches: a product's batches with quantity, expiry, supplier, date received and the purchase and line
--    they came from; the line's unit cost only for people allowed to see cost prices (can_view_cost_price).
-- 9. An order's status follows its receipts: when a receipt is edited (Edit purchase), deleted or restored, the order
--    becomes draft / partially_received / received again from what its receipts now hold (a cancelled order stays
--    cancelled). The date a receipt is recorded on defaults to today in the business's time zone (hr_today).
--
-- SECURITY
-- * Every function is SECURITY DEFINER with a pinned search_path, checks auth.uid() and membership
--   (current_business_ids()) first; anyone else gets "not found". Identity comes from the login.
-- * No permission is widened: receiving goes through record_purchase, so creating a product still needs Add products,
--   selling prices Edit prices, and plan rules apply. Saving an order is open to every member (as recording a purchase
--   is); changing or cancelling one needs its author, the Owner or Edit purchases.
-- * purchase_orders: RLS select for members; no INSERT / UPDATE / DELETE for API roles. Costs on order lines are
--   visible to members exactly as purchase lines already are (CODE_AUDIT A25 step 2 covers both).
--
-- ROLLBACK
--   DROP TRIGGER IF EXISTS purchases_order_status_upd ON public.purchases;
--   DROP TRIGGER IF EXISTS purchases_order_status_del ON public.purchases;
--   DROP FUNCTION public.get_product_batches(uuid), public.get_purchase_orders(uuid, text), public.cancel_purchase_order(uuid, text),
--     public.receive_purchase_order(uuid, text, date, numeric, jsonb),
--     public.save_purchase_order(uuid, uuid, text, text, date, date, text, jsonb, integer),
--     public.purchase_order_result(public.purchase_orders), public.purchase_order_lines(public.purchase_orders),
--     public.purchases_order_status(), public.purchase_order_derived_status(public.purchase_orders),
--     public.purchase_order_allowed(public.purchase_orders), public.purchase_order_items(uuid, jsonb);
--   ALTER TABLE public.purchases DROP COLUMN order_id;  DROP TABLE public.purchase_orders;
-- ─────────────────────────────────────────────────────────────────────────────

DO $pre$
BEGIN
  IF to_regprocedure('public.record_purchase(uuid, text, text, date, date, text, numeric, jsonb)') IS NULL THEN
    RAISE EXCEPTION 'carehub_20270419 needs record_purchase: apply carehub_20270410_record_purchase_atomic first';
  END IF;
  IF to_regprocedure('public.hr_today(uuid)') IS NULL THEN
    RAISE EXCEPTION 'carehub_20270419 needs hr_today: apply carehub_20270328_hr_employees first';
  END IF;
  IF to_regprocedure('public.sync_product_expiry_from_receipt()') IS NULL THEN
    RAISE EXCEPTION 'carehub_20270419 needs the purchase expiry trigger: apply carehub_20270412_purchase_expiry_and_payment_filters first';
  END IF;
END
$pre$;

-- ── 1. Orders ───────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.purchase_orders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL,
  request_key      text NOT NULL CHECK (length(request_key) BETWEEN 8 AND 100),
  supplier_name    text NOT NULL CHECK (length(btrim(supplier_name)) BETWEEN 1 AND 200),
  supplier_key     text GENERATED ALWAYS AS (lower(btrim(supplier_name))) STORED,
  expected_date    date,
  due_date         date,
  notes            text CHECK (notes IS NULL OR length(notes) <= 1000),
  items            jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'partially_received', 'received', 'cancelled')),
  version          integer NOT NULL DEFAULT 1,
  created_by       uuid,
  created_by_name  text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  cancelled_by     uuid,
  cancelled_at     timestamptz,
  cancel_reason    text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 300),
  CONSTRAINT purchase_orders_request_key_uniq UNIQUE (business_id, request_key)
);
CREATE INDEX IF NOT EXISTS purchase_orders_business_idx ON public.purchase_orders (business_id, status, created_at DESC);

ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "purchase orders of own business" ON public.purchase_orders;
CREATE POLICY "purchase orders of own business" ON public.purchase_orders
  FOR SELECT TO authenticated USING (business_id IN (SELECT public.current_business_ids()));
REVOKE ALL ON TABLE public.purchase_orders FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.purchase_orders TO authenticated;
GRANT ALL ON TABLE public.purchase_orders TO service_role;

-- ── 2. Which order a purchase was received from ─────────────────────────────────────────────────────────────────
ALTER TABLE public.purchases ADD COLUMN IF NOT EXISTS order_id uuid REFERENCES public.purchase_orders(id);
CREATE INDEX IF NOT EXISTS purchases_order_idx ON public.purchases (order_id) WHERE order_id IS NOT NULL;

-- ── Helpers (not executable by API roles) ────────────────────────────────────────────────────────────────────────
-- An order's lines, validated and normalised to the shape record_purchase takes. Raises 22023 naming the line.
CREATE OR REPLACE FUNCTION public.purchase_order_items(p_business uuid, p_items jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  e jsonb; i integer := 0; v_out jsonb := '[]'::jsonb; v_seen text[] := '{}';
  v_id text; v_name text; v_qty numeric; v_cost numeric; v_sell numeric; v_whole numeric; v_batch text; v_barcode text;
  v_expiry date; v_cat text; v_pid uuid;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'A purchase needs at least one item.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_items) > 500 THEN
    RAISE EXCEPTION 'A purchase can have up to 500 items.' USING ERRCODE = '22023';
  END IF;
  FOR e IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    i := i + 1;
    IF jsonb_typeof(e) <> 'object' THEN RAISE EXCEPTION 'Line %: not a valid item.', i USING ERRCODE = '22023'; END IF;
    v_id := nullif(btrim(coalesce(e ->> 'id', '')), '');
    IF v_id IS NULL OR length(v_id) > 64 OR v_id = ANY (v_seen) THEN
      RAISE EXCEPTION 'Line %: the line is missing its reference. Reload the page and try again.', i USING ERRCODE = '22023';
    END IF;
    v_seen := v_seen || v_id;
    v_name := nullif(btrim(coalesce(e ->> 'name', '')), '');
    IF v_name IS NULL OR length(v_name) > 200 THEN RAISE EXCEPTION 'Line %: enter the product name.', i USING ERRCODE = '22023'; END IF;
    v_qty := public.purchase_num(e ->> 'qty');
    IF v_qty <= 0 OR v_qty <> trunc(v_qty) OR v_qty > 1000000 THEN
      RAISE EXCEPTION 'Line % (%): the quantity must be a whole number above zero.', i, v_name USING ERRCODE = '22023';
    END IF;
    v_cost := round(public.purchase_num(e ->> 'cost'), 2);
    IF v_cost <= 0 OR v_cost > 1000000000 THEN RAISE EXCEPTION 'Line % (%): enter the unit cost.', i, v_name USING ERRCODE = '22023'; END IF;
    v_sell := CASE WHEN public.purchase_num(e ->> 'sell') > 0 THEN round(public.purchase_num(e ->> 'sell'), 2) END;
    v_whole := CASE WHEN public.purchase_num(e ->> 'wholesale') > 0 THEN round(public.purchase_num(e ->> 'wholesale'), 2) END;
    IF coalesce(v_sell, 0) > 1000000000 OR coalesce(v_whole, 0) > 1000000000 THEN
      RAISE EXCEPTION 'Line % (%): the selling price is too large.', i, v_name USING ERRCODE = '22023';
    END IF;
    v_batch := nullif(btrim(coalesce(e ->> 'batch', '')), '');
    v_barcode := nullif(btrim(coalesce(e ->> 'barcode', '')), '');
    IF (v_batch IS NOT NULL AND length(v_batch) > 100) OR (v_barcode IS NOT NULL AND length(v_barcode) > 64) THEN
      RAISE EXCEPTION 'Line % (%): the batch number or barcode is too long.', i, v_name USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_expiry := nullif(btrim(coalesce(e ->> 'expiry', '')), '')::date;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Line % (%): the expiry date is not a valid date.', i, v_name USING ERRCODE = '22023';
    END;
    v_cat := left(coalesce(nullif(btrim(coalesce(e ->> 'cat', '')), ''), 'Medicines'), 100);
    v_pid := NULL;
    IF (e ->> 'product_id') ~* '^[0-9a-f-]{36}$' THEN
      SELECT id INTO v_pid FROM public.products WHERE id = (e ->> 'product_id')::uuid AND business_id = p_business;
      IF v_pid IS NULL THEN
        RAISE EXCEPTION 'Line % (%): that product is no longer in Inventory. Pick it again from the list.', i, v_name USING ERRCODE = '22023';
      END IF;
    END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'id', v_id, 'product_id', v_pid, 'name', v_name, 'qty', v_qty::int, 'cost', v_cost, 'sell', v_sell, 'wholesale', v_whole,
      'apply_price', coalesce(e ->> 'apply_price', '') = 'true', 'batch', v_batch, 'expiry', v_expiry::text,
      'barcode', v_barcode, 'cat', v_cat));
  END LOOP;
  RETURN v_out;
END $$;

-- Who may change or cancel an order: its author, the Owner or a role with Edit purchases.
CREATE OR REPLACE FUNCTION public.purchase_order_allowed(o public.purchase_orders) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT auth.uid() IS NOT NULL
     AND o.business_id IN (SELECT public.current_business_ids())
     AND (public.is_business_owner(o.business_id)
          OR coalesce(public.can_edit_purchases(o.business_id), false)
          OR (o.created_by IS NOT NULL AND o.created_by = auth.uid()))
$$;

-- Each order line with what its receipts brought in: ordered, received, outstanding (never below 0).
CREATE OR REPLACE FUNCTION public.purchase_order_lines(o public.purchase_orders) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH recv AS (
    SELECT e ->> 'id' AS line_id, sum(public.purchase_num(e ->> 'qty'))::int AS qty
      FROM public.purchases p
     CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.items) = 'array' THEN p.items ELSE '[]'::jsonb END) e
     WHERE p.business_id = o.business_id AND p.order_id = o.id AND jsonb_typeof(e) = 'object'
     GROUP BY e ->> 'id'
  )
  SELECT coalesce(jsonb_agg(l.e || jsonb_build_object(
           'ordered', (l.e ->> 'qty')::int,
           'received', coalesce(r.qty, 0),
           'outstanding', greatest((l.e ->> 'qty')::int - coalesce(r.qty, 0), 0)) ORDER BY l.n), '[]'::jsonb)
    FROM jsonb_array_elements(o.items) WITH ORDINALITY AS l(e, n)
    LEFT JOIN recv r ON r.line_id = l.e ->> 'id'
$$;

CREATE OR REPLACE FUNCTION public.purchase_order_result(o public.purchase_orders) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_lines jsonb := public.purchase_order_lines(o);
BEGIN
  RETURN to_jsonb(o) - 'items' || jsonb_build_object(
    'lines', v_lines,
    'ordered_units', (SELECT coalesce(sum((x ->> 'ordered')::int), 0) FROM jsonb_array_elements(v_lines) x),
    'received_units', (SELECT coalesce(sum((x ->> 'received')::int), 0) FROM jsonb_array_elements(v_lines) x),
    'outstanding_units', (SELECT coalesce(sum((x ->> 'outstanding')::int), 0) FROM jsonb_array_elements(v_lines) x),
    'total_cost', (SELECT coalesce(round(sum((x ->> 'ordered')::numeric * (x ->> 'cost')::numeric), 2), 0) FROM jsonb_array_elements(v_lines) x),
    'receipts', (SELECT coalesce(jsonb_agg(jsonb_build_object('purchase_id', p.id, 'supply_date', p.supply_date, 'total_cost', p.total_cost,
                                                              'created_at', p.created_at) ORDER BY p.created_at, p.id), '[]'::jsonb)
                   FROM public.purchases p WHERE p.business_id = o.business_id AND p.order_id = o.id),
    'can_manage', public.purchase_order_allowed(o));
END $$;

-- What an order's status is from its receipts: nothing received → draft, all received → received, else partly.
CREATE OR REPLACE FUNCTION public.purchase_order_derived_status(o public.purchase_orders) RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN o.status = 'cancelled' THEN 'cancelled'
              WHEN coalesce(sum((x ->> 'received')::int), 0) = 0 THEN 'draft'
              WHEN coalesce(sum((x ->> 'outstanding')::int), 0) = 0 THEN 'received'
              ELSE 'partially_received' END
    FROM jsonb_array_elements(public.purchase_order_lines(o)) x
$$;

-- ── 3. Save (create or change) an order ──────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.save_purchase_order(
  p_business_id      uuid,
  p_order_id         uuid,
  p_request_key      text,
  p_supplier_name    text,
  p_expected_date    date,
  p_due_date         date,
  p_notes            text,
  p_items            jsonb,
  p_expected_version integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_key      text := nullif(btrim(coalesce(p_request_key, '')), '');
  v_supplier text := nullif(btrim(coalesce(p_supplier_name, '')), '');
  v_notes    text := nullif(btrim(coalesce(p_notes, '')), '');
  v_items    jsonb;
  o          public.purchase_orders%ROWTYPE;
  v_lines    jsonb;
  r          jsonb;
  v_new      jsonb;
  v_staff    text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to save purchases.' USING ERRCODE = '42501'; END IF;
  IF p_business_id IS NULL OR p_business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'You can only save purchases for a business you belong to.' USING ERRCODE = '42501';
  END IF;
  IF v_supplier IS NULL OR length(v_supplier) > 200 THEN
    RAISE EXCEPTION 'Enter the supplier name (up to 200 characters).' USING ERRCODE = '22023';
  END IF;
  IF v_notes IS NOT NULL AND length(v_notes) > 1000 THEN RAISE EXCEPTION 'Notes can be up to 1000 characters.' USING ERRCODE = '22023'; END IF;
  v_items := public.purchase_order_items(p_business_id, p_items);
  SELECT a.staff_name INTO v_staff FROM public.pos_actor(p_business_id) a LIMIT 1;

  IF p_order_id IS NULL THEN
    IF v_key IS NULL OR length(v_key) < 8 OR length(v_key) > 100 THEN
      RAISE EXCEPTION 'This purchase is missing its request reference. Reload the page and try again.' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('save_purchase_order:' || p_business_id::text || ':' || v_key, 0));
    SELECT * INTO o FROM public.purchase_orders WHERE business_id = p_business_id AND request_key = v_key;
    IF FOUND THEN
      RETURN public.purchase_order_result(o) || jsonb_build_object('replayed', true);
    END IF;
    INSERT INTO public.purchase_orders (business_id, request_key, supplier_name, expected_date, due_date, notes, items,
                                        created_by, created_by_name, updated_by)
    VALUES (p_business_id, v_key, v_supplier, p_expected_date, p_due_date, v_notes, v_items, auth.uid(), v_staff, auth.uid())
    RETURNING * INTO o;
    INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
    VALUES (auth.uid(), CASE WHEN public.is_business_owner(p_business_id) THEN 'owner' ELSE 'staff' END, p_business_id,
            'purchase_order.saved', 'purchase_order', o.id,
            jsonb_build_object('created', true, 'staff_name', v_staff, 'supplier_name', v_supplier, 'lines', jsonb_array_length(v_items)));
    RETURN public.purchase_order_result(o) || jsonb_build_object('replayed', false);
  END IF;

  SELECT * INTO o FROM public.purchase_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR o.business_id <> p_business_id OR o.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Purchase draft not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.purchase_order_allowed(o) THEN
    RAISE EXCEPTION 'Only the person who saved this draft, the Owner or someone allowed to edit purchases can change it.' USING ERRCODE = '42501';
  END IF;
  IF o.status IN ('received', 'cancelled') THEN
    RAISE EXCEPTION 'This purchase is % and can no longer be changed here. Received stock is changed with Edit purchase.',
      CASE o.status WHEN 'received' THEN 'fully received' ELSE 'cancelled' END USING ERRCODE = '22023';
  END IF;
  IF p_expected_version IS NOT NULL AND p_expected_version <> o.version THEN
    RAISE EXCEPTION 'Someone changed this draft meanwhile. Reload it to see their changes, then make yours.' USING ERRCODE = '40001';
  END IF;
  IF o.status = 'partially_received' THEN
    IF NOT (public.is_business_owner(o.business_id) OR coalesce(public.can_edit_purchases(o.business_id), false)) THEN
      RAISE EXCEPTION 'Part of this purchase has been received. Only the Owner or someone allowed to edit purchases can change the rest.' USING ERRCODE = '42501';
    END IF;
    -- A received line stays, never below what was received, and keeps its product.
    v_lines := public.purchase_order_lines(o);
    FOR r IN SELECT value FROM jsonb_array_elements(v_lines) WHERE (value ->> 'received')::int > 0 LOOP
      SELECT value INTO v_new FROM jsonb_array_elements(v_items) WHERE value ->> 'id' = r ->> 'id';
      IF v_new IS NULL THEN
        RAISE EXCEPTION '% has been received in part, so it cannot be removed. Set it to the % received, or cancel the rest of the purchase.',
          r ->> 'name', r ->> 'received' USING ERRCODE = '22023';
      END IF;
      IF (v_new ->> 'qty')::int < (r ->> 'received')::int THEN
        RAISE EXCEPTION '% cannot be set below the % already received.', r ->> 'name', r ->> 'received' USING ERRCODE = '22023';
      END IF;
      IF (v_new ->> 'product_id') IS DISTINCT FROM (r ->> 'product_id') AND (r ->> 'product_id') IS NOT NULL THEN
        RAISE EXCEPTION '% has been received in part, so its product cannot be changed.', r ->> 'name' USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END IF;

  UPDATE public.purchase_orders
     SET supplier_name = v_supplier, expected_date = p_expected_date, due_date = p_due_date, notes = v_notes, items = v_items,
         version = version + 1, updated_by = auth.uid(), updated_at = now()
   WHERE id = o.id RETURNING * INTO o;
  INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (auth.uid(), CASE WHEN public.is_business_owner(o.business_id) THEN 'owner' ELSE 'staff' END, o.business_id,
          'purchase_order.saved', 'purchase_order', o.id,
          jsonb_build_object('created', false, 'staff_name', v_staff, 'version', o.version, 'supplier_name', v_supplier,
                             'lines', jsonb_array_length(v_items)));
  RETURN public.purchase_order_result(o) || jsonb_build_object('replayed', false);
END $$;

-- ── 4. Receive an order (all outstanding, or the quantities given) ──────────────────────────────────────────────
-- p_lines: null for everything outstanding, or [{ line_id, qty, batch?, expiry? }] (batch / expiry as on the delivery;
-- a key that is absent keeps the order's value).
CREATE OR REPLACE FUNCTION public.receive_purchase_order(
  p_order_id    uuid,
  p_request_key text,
  p_supply_date date DEFAULT NULL,
  p_amount_paid numeric DEFAULT 0,
  p_lines       jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_key      text := nullif(btrim(coalesce(p_request_key, '')), '');
  o          public.purchase_orders%ROWTYPE;
  v_rkey     text;
  v_existing public.purchases%ROWTYPE;
  v_lines    jsonb;
  v_items    jsonb := '[]'::jsonb;
  l          jsonb;
  q          jsonb;
  v_qty      integer;
  v_item     jsonb;
  v_receipt  jsonb;
  v_pid      uuid;
  v_row      public.purchases%ROWTYPE;
  v_left     integer;
  v_staff    text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to receive purchases.' USING ERRCODE = '42501'; END IF;
  IF v_key IS NULL OR length(v_key) < 8 OR length(v_key) > 50 THEN
    RAISE EXCEPTION 'This delivery is missing its request reference. Reload the page and try again.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO o FROM public.purchase_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR o.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Purchase draft not found.' USING ERRCODE = 'P0002';
  END IF;

  -- A delivery already recorded under this key: the receipt it made, unchanged.
  v_rkey := 'order:' || o.id::text || ':' || v_key;
  SELECT * INTO v_existing FROM public.purchases WHERE business_id = o.business_id AND request_key = v_rkey;
  IF FOUND THEN
    RETURN jsonb_build_object('order', public.purchase_order_result(o), 'receipt', public.purchase_record_result(v_existing, true),
                              'replayed', true);
  END IF;

  IF o.status = 'received' THEN RAISE EXCEPTION 'Everything on this purchase has already been received.' USING ERRCODE = '22023'; END IF;
  IF o.status = 'cancelled' THEN RAISE EXCEPTION 'This purchase was cancelled, so nothing more can be received on it.' USING ERRCODE = '22023'; END IF;
  IF p_lines IS NOT NULL AND (jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0) THEN
    RAISE EXCEPTION 'Choose what was delivered.' USING ERRCODE = '22023';
  END IF;

  v_lines := public.purchase_order_lines(o);
  IF p_lines IS NULL THEN
    FOR l IN SELECT value FROM jsonb_array_elements(v_lines) WHERE (value ->> 'outstanding')::int > 0 LOOP
      v_items := v_items || jsonb_build_array((l - 'ordered' - 'received' - 'outstanding') || jsonb_build_object('qty', (l ->> 'outstanding')::int));
    END LOOP;
  ELSE
    FOR q IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
      SELECT value INTO l FROM jsonb_array_elements(v_lines) WHERE value ->> 'id' = q ->> 'line_id';
      IF l IS NULL THEN RAISE EXCEPTION 'A delivered line is not on this purchase. Reload it and try again.' USING ERRCODE = '22023'; END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) x WHERE x ->> 'id' = q ->> 'line_id') THEN
        RAISE EXCEPTION '% is listed twice in this delivery.', l ->> 'name' USING ERRCODE = '22023';
      END IF;
      IF public.purchase_num(q ->> 'qty') = 0 THEN CONTINUE; END IF;
      IF public.purchase_num(q ->> 'qty') < 0 OR public.purchase_num(q ->> 'qty') <> trunc(public.purchase_num(q ->> 'qty')) THEN
        RAISE EXCEPTION '%: the quantity delivered must be a whole number.', l ->> 'name' USING ERRCODE = '22023';
      END IF;
      v_qty := public.purchase_num(q ->> 'qty')::int;
      IF v_qty > (l ->> 'outstanding')::int THEN
        RAISE EXCEPTION '%: only % still to receive (% ordered, % received). To receive more, change the purchase first.',
          l ->> 'name', l ->> 'outstanding', l ->> 'ordered', l ->> 'received' USING ERRCODE = '22023';
      END IF;
      v_item := (l - 'ordered' - 'received' - 'outstanding') || jsonb_build_object('qty', v_qty);
      IF q ? 'batch' THEN v_item := v_item || jsonb_build_object('batch', nullif(btrim(coalesce(q ->> 'batch', '')), '')); END IF;
      IF q ? 'expiry' THEN v_item := v_item || jsonb_build_object('expiry', nullif(btrim(coalesce(q ->> 'expiry', '')), '')); END IF;
      v_items := v_items || jsonb_build_array(v_item);
    END LOOP;
  END IF;
  IF jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'Enter the quantity delivered for at least one item.' USING ERRCODE = '22023';
  END IF;

  -- The receipt: a purchase recorded and received by record_purchase (products, batches, ledger, debt, audit).
  v_receipt := public.record_purchase(o.business_id, v_rkey, o.supplier_name, coalesce(p_supply_date, public.hr_today(o.business_id)),
                                      o.due_date, o.notes, coalesce(p_amount_paid, 0), v_items);
  v_pid := (v_receipt -> 'purchase' ->> 'id')::uuid;
  UPDATE public.purchases SET order_id = o.id WHERE id = v_pid RETURNING * INTO v_row;

  -- Products the receipt created are now on the order, so a later receipt of the same line reuses them.
  UPDATE public.purchase_orders po
     SET items = (SELECT jsonb_agg(CASE WHEN x.e ->> 'product_id' IS NULL AND rl.pid IS NOT NULL
                                        THEN x.e || jsonb_build_object('product_id', rl.pid) ELSE x.e END ORDER BY x.n)
                    FROM jsonb_array_elements(po.items) WITH ORDINALITY AS x(e, n)
                    LEFT JOIN LATERAL (SELECT (y ->> 'product_id') AS pid FROM jsonb_array_elements(v_row.items) y
                                        WHERE y ->> 'id' = x.e ->> 'id' LIMIT 1) rl ON true)
   WHERE po.id = o.id
  RETURNING * INTO o;
  SELECT coalesce(sum((x ->> 'outstanding')::int), 0) INTO v_left FROM jsonb_array_elements(public.purchase_order_lines(o)) x;
  UPDATE public.purchase_orders
     SET status = public.purchase_order_derived_status(o),
         version = version + 1, updated_by = auth.uid(), updated_at = now()
   WHERE id = o.id RETURNING * INTO o;

  SELECT a.staff_name INTO v_staff FROM public.pos_actor(o.business_id) a LIMIT 1;
  INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (auth.uid(), CASE WHEN public.is_business_owner(o.business_id) THEN 'owner' ELSE 'staff' END, o.business_id,
          'purchase_order.received', 'purchase_order', o.id,
          jsonb_build_object('purchase_id', v_pid, 'staff_name', v_staff, 'status', o.status, 'outstanding_units', v_left,
                             'lines', (SELECT jsonb_agg(jsonb_build_object('line_id', x ->> 'id', 'qty', (x ->> 'qty')::int)) FROM jsonb_array_elements(v_items) x)));

  RETURN jsonb_build_object('order', public.purchase_order_result(o),
                            'receipt', v_receipt || jsonb_build_object('purchase', to_jsonb(v_row)),
                            'replayed', false);
END $$;

-- ── 5. Cancel the rest of an order ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cancel_purchase_order(p_order_id uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o       public.purchase_orders%ROWTYPE;
  v_staff text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to change purchases.' USING ERRCODE = '42501'; END IF;
  SELECT * INTO o FROM public.purchase_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR o.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Purchase draft not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.purchase_order_allowed(o) THEN
    RAISE EXCEPTION 'Only the person who saved this draft, the Owner or someone allowed to edit purchases can cancel it.' USING ERRCODE = '42501';
  END IF;
  IF o.status NOT IN ('draft', 'partially_received') THEN
    RAISE EXCEPTION 'This purchase is already %.', CASE o.status WHEN 'received' THEN 'fully received' ELSE 'cancelled' END USING ERRCODE = '22023';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 OR length(btrim(p_reason)) > 300 THEN
    RAISE EXCEPTION 'Say why it is cancelled (3 to 300 characters).' USING ERRCODE = '22023';
  END IF;
  UPDATE public.purchase_orders
     SET status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now(), cancel_reason = btrim(p_reason),
         version = version + 1, updated_by = auth.uid(), updated_at = now()
   WHERE id = o.id RETURNING * INTO o;
  SELECT a.staff_name INTO v_staff FROM public.pos_actor(o.business_id) a LIMIT 1;
  INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (auth.uid(), CASE WHEN public.is_business_owner(o.business_id) THEN 'owner' ELSE 'staff' END, o.business_id,
          'purchase_order.cancelled', 'purchase_order', o.id, jsonb_build_object('reason', btrim(p_reason), 'staff_name', v_staff));
  RETURN public.purchase_order_result(o);
END $$;

-- ── 6. A business's orders ──────────────────────────────────────────────────────────────────────────────────────
-- p_status: 'open' (draft or partly received, the default), 'all', or one status.
CREATE OR REPLACE FUNCTION public.get_purchase_orders(p_business_id uuid, p_status text DEFAULT 'open') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to see purchases.' USING ERRCODE = '42501'; END IF;
  IF p_business_id IS NULL OR p_business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'You can only see purchases of a business you belong to.' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(public.purchase_order_result(o) ORDER BY o.created_at DESC, o.id), '[]'::jsonb)
            FROM (SELECT * FROM public.purchase_orders po
                   WHERE po.business_id = p_business_id
                     AND CASE coalesce(p_status, 'open')
                           WHEN 'open' THEN po.status IN ('draft', 'partially_received')
                           WHEN 'all' THEN true
                           ELSE po.status = p_status END
                   ORDER BY po.created_at DESC, po.id LIMIT 200) o);
END $$;

-- ── 9. An order's status follows its receipts (Edit purchase, Delete, Restore) ─────────────────────────────────
CREATE OR REPLACE FUNCTION public.purchases_order_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_order uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.order_id ELSE NEW.order_id END;
  o       public.purchase_orders%ROWTYPE;
  v_new   text;
BEGIN
  SELECT * INTO o FROM public.purchase_orders WHERE id = v_order FOR UPDATE;
  IF NOT FOUND OR o.status = 'cancelled' THEN RETURN NULL; END IF;
  v_new := public.purchase_order_derived_status(o);
  IF v_new IS DISTINCT FROM o.status THEN
    UPDATE public.purchase_orders SET status = v_new, version = version + 1, updated_at = now() WHERE id = o.id;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.purchases_order_status() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS purchases_order_status_upd ON public.purchases;
CREATE TRIGGER purchases_order_status_upd AFTER INSERT OR UPDATE OF items, order_id ON public.purchases
  FOR EACH ROW WHEN (NEW.order_id IS NOT NULL) EXECUTE FUNCTION public.purchases_order_status();
DROP TRIGGER IF EXISTS purchases_order_status_del ON public.purchases;
CREATE TRIGGER purchases_order_status_del AFTER DELETE ON public.purchases
  FOR EACH ROW WHEN (OLD.order_id IS NOT NULL) EXECUTE FUNCTION public.purchases_order_status();

-- ── 8. A product's batches, with the purchase each came from ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_product_batches(p_product_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_biz      uuid;
  v_can_cost boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to see stock.' USING ERRCODE = '42501'; END IF;
  SELECT business_id INTO v_biz FROM public.products WHERE id = p_product_id;
  IF v_biz IS NULL OR v_biz NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Product not found.' USING ERRCODE = 'P0002';
  END IF;
  v_can_cost := coalesce(public.can_view_cost_price(v_biz), false);
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', b.id, 'batch_number', b.batch_number, 'expiry_date', b.expiry_date, 'quantity', b.quantity,
             'date_received', b.date_received, 'supplier', b.supplier_source, 'status', b.status, 'created_at', b.created_at,
             'source_type', b.source_type, 'purchase_id', p.id, 'purchase_supplier', p.supplier_name, 'purchase_supply_date', p.supply_date,
             'received_qty', (SELECT coalesce(sum(m.quantity), 0) FROM public.stock_movements m
                               WHERE m.batch_id = b.id AND m.business_id = v_biz AND m.movement_type = 'purchase_receipt'),
             'unit_cost', CASE WHEN v_can_cost AND p.id IS NOT NULL THEN
                            (SELECT public.purchase_num(e ->> 'cost') FROM jsonb_array_elements(p.items) e
                              WHERE e ->> 'id' = b.source_line_id LIMIT 1) END)
           ORDER BY b.expiry_date NULLS LAST, b.created_at, b.id), '[]'::jsonb)
      FROM public.stock_batches b
      LEFT JOIN public.purchases p
        ON b.source_type = 'purchase' AND p.business_id = v_biz AND p.id::text = b.source_id
     WHERE b.product_id = p_product_id AND b.business_id = v_biz);
END $$;

-- ── Grants ──────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.purchase_order_items(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_order_allowed(public.purchase_orders) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_order_lines(public.purchase_orders) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_order_result(public.purchase_orders) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_order_derived_status(public.purchase_orders) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_purchase_order(uuid, uuid, text, text, date, date, text, jsonb, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.receive_purchase_order(uuid, text, date, numeric, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cancel_purchase_order(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_purchase_orders(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_product_batches(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_purchase_order(uuid, uuid, text, text, date, date, text, jsonb, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.receive_purchase_order(uuid, text, date, numeric, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_purchase_order(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_purchase_orders(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_product_batches(uuid) TO authenticated, service_role;

-- ── VERIFY (run after applying; each should return true) ────────────────────────────────────────────────────────
-- SELECT to_regclass('public.purchase_orders') IS NOT NULL;
-- SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'purchases' AND column_name = 'order_id');
-- SELECT count(*) = 2 FROM pg_trigger WHERE tgname IN ('purchases_order_status_upd', 'purchases_order_status_del') AND NOT tgisinternal;
-- SELECT count(*) = 1 FROM pg_trigger WHERE tgname = 'stock_movements_purchase_expiry' AND NOT tgisinternal;  -- carehub_20270412
-- SELECT NOT has_function_privilege('anon', 'public.receive_purchase_order(uuid, text, date, numeric, jsonb)', 'EXECUTE');
-- SELECT NOT has_table_privilege('authenticated', 'public.purchase_orders', 'INSERT');
