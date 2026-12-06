-- ─────────────────────────────────────────────────────────────────────────────
-- Refunds put returned items back into stock.
-- Docs: docs/architecture/Refund-Stock-Returns.md
-- Tests: scripts/db-tests/refundReturns.pglite.mjs
-- APPLIED 2026-12-04 (version 20261204212758) with the owner's go-ahead, then
-- probed live (rolled back). Live bodies of refund_sale and sale_apply_stock_delta
-- were read first and matched carehub_20261216 / carehub_20261224, which this
-- file replaces.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- A refund from Financial Reports (refund_sale) moved money only. The returned
-- goods stayed off the shelf unless someone re-entered them through Inventory,
-- so after a refund the money and the stock disagreed (17 refunds live, none
-- with stock returned).
--
-- WHAT
-- 1. refund_sale(p_sale_id, p_amount, p_method, p_reason, p_returns, p_request_key)
--    p_returns   [{ "product_id": uuid, "qty": whole number > 0 }, ...] — the
--                items coming back. NULL or [] keeps the old money-only refund.
--    p_request_key  optional, 8-100 chars, unique per business: the screen
--                sends one per refund attempt, so a double tap or a retry after
--                a lost reply returns the first refund instead of a second.
--    In ONE transaction, with the sale row locked:
--    * the money: a 'refund' row on sale_payments (now carrying request_key),
--      sales.refunded_amount, an audit_log row — exactly as before;
--    * the goods: each returned quantity goes back through apply_stock_change
--      as 'return_restock', source_type 'sale_refund', source_id = the sale,
--      source_line_id = the refund's sale_payments row. That ledger row IS the
--      stock history entry, and it links the refund to the stock it restored.
--    * Units go back to the batches this sale took them from (latest first, net
--      of edits and earlier returns). Units the ledger never recorded taking (a
--      sale from before the ledger, or one rung up short) go to the line's batch,
--      else the newest batch of a tracked product, else product stock.
--    * A product can never be returned more often than it was sold:
--      qty <= sold on this sale - already returned on earlier refunds.
--    * If stock cannot be restored the whole refund is refused with a sentence
--      naming the product: money and stock never disagree.
-- 2. sale_apply_stock_delta (edit_sale / delete_sale) now knows about returns:
--    deleting a sale gives back only units not already returned on a refund
--    (sold 5, returned 2, delete -> 3), for ledger and pre-ledger sales alike.
-- 3. sales_guard_returned_items: an edit cannot take a product's quantity on a
--    sale below what was already returned for it.
--
-- SECURITY
-- refund_sale keeps every rule it had: SECURITY DEFINER, pinned search_path,
-- membership via current_business_ids(), Owner only (is_business_owner()),
-- completed sales only, refund capped by the payments ledger, reason required.
-- Returned products are matched on business_id as well as id; a product of
-- another business, or one not on the sale, is refused. The new helpers are
-- revoked from PUBLIC, anon and authenticated (nobody can journal a "return"
-- without a refund). EXECUTE on refund_sale: authenticated only.
--
-- COMPATIBILITY
-- The 4-argument refund_sale is replaced by the 6-argument one whose new
-- parameters default to NULL, so a screen that still sends four named
-- arguments keeps working (money only). PostgREST reloads its schema cache on
-- DDL. Deploy order: this migration first, then the app.
--
-- Depends on: carehub_20261210_pos_accounting (sale_payments, pos_actor,
--   pos_shifts), carehub_20261216_sales_owner_corrections (is_business_owner,
--   sale_stock_lines, sale_items_array, edit_sale, delete_sale),
--   carehub_20261224_sale_stock_ledger (sale_ledger_cutover, sale_take_stock,
--   sale_return_stock), the live stock ledger (apply_stock_change,
--   stock_movements with 'return_restock' in stock_movements_type_check).
--
-- ROLLBACK
--   DROP TRIGGER IF EXISTS sales_guard_returned_items ON public.sales;
--   DROP FUNCTION IF EXISTS public.sales_guard_returned_items();
--   DROP FUNCTION IF EXISTS public.refund_sale(uuid, numeric, text, text, jsonb, text);
--   then re-apply section 8 of carehub_20261216_sales_owner_corrections.sql
--   (the 4-argument refund_sale and its grants) and the sale_apply_stock_delta
--   of carehub_20261224_sale_stock_ledger.sql;
--   DROP FUNCTION IF EXISTS public.sale_refund_restock(uuid, uuid, text, timestamp, jsonb, uuid, integer, uuid),
--     public.sale_refund_returned(uuid, uuid);
--   The request_key column and its index may stay (nullable, unused).
--   Stock already returned by refunds stays returned (it is on the ledger).
-- ─────────────────────────────────────────────────────────────────────────────

-- ---------------------------------------------------------------------------
-- 1. Idempotency key on refunds
-- ---------------------------------------------------------------------------
ALTER TABLE public.sale_payments ADD COLUMN IF NOT EXISTS request_key text;
DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sale_payments_request_key_len'
                  AND conrelid = 'public.sale_payments'::regclass) THEN
    ALTER TABLE public.sale_payments ADD CONSTRAINT sale_payments_request_key_len
      CHECK (request_key IS NULL OR length(request_key) BETWEEN 8 AND 100);
  END IF;
END
$c$;
CREATE UNIQUE INDEX IF NOT EXISTS sale_payments_request_key_uniq
  ON public.sale_payments (business_id, request_key) WHERE request_key IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. What earlier refunds already returned, per product
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sale_refund_returned(p_business uuid, p_sale uuid)
RETURNS TABLE (product_id uuid, qty integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT m.product_id, sum(m.quantity)::int
    FROM public.stock_movements m
   WHERE m.business_id = p_business AND m.source_type = 'sale_refund' AND m.source_id = p_sale::text
     AND m.movement_type = 'return_restock' AND m.product_id IS NOT NULL
   GROUP BY m.product_id
$$;

-- ---------------------------------------------------------------------------
-- 3. Put p_qty units of one product back for a refund. RAISES on failure:
--    the caller (refund_sale) must not record money without the stock.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sale_refund_restock(
  p_business uuid, p_sale uuid, p_txn text, p_created timestamp, p_items jsonb,
  p_product uuid, p_qty integer, p_payment uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_mode     text;
  v_category text;
  v_name     text;
  v_ledger   boolean;
  v_left     integer := p_qty;
  v_give     integer;
  v_batch    uuid;
  v_reason   text := 'Refund on sale ' || coalesce(p_txn, '') || ': items returned';
  v_key      text := 'sale_refund:' || p_payment || ':' || p_product;
  g          record;
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 THEN RETURN; END IF;

  SELECT tracking_mode, category, name INTO v_mode, v_category, v_name
    FROM public.products WHERE id = p_product AND business_id = p_business FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A returned product no longer exists in this business. Refund the money without returning it to stock'
      USING ERRCODE = '22023';
  END IF;
  IF coalesce(v_category, '') = 'Services' THEN
    RAISE EXCEPTION '% is a service; it has no stock to return', v_name USING ERRCODE = '22023';
  END IF;

  -- Same test as sale_apply_stock_delta: did the ledger record this sale's stock?
  v_ledger := p_created >= public.sale_ledger_cutover()
           OR EXISTS (SELECT 1 FROM public.stock_movements
                       WHERE business_id = p_business AND source_id = p_sale::text AND movement_type IN ('sale', 'sale_reversal'));

  BEGIN
    IF v_ledger THEN
      -- Back to the batches this sale took from, net of edits and earlier
      -- returns, latest first (as edits and deletes do).
      FOR g IN
        SELECT m.batch_id, (-sum(m.quantity))::int AS held
          FROM public.stock_movements m
         WHERE m.business_id = p_business AND m.product_id = p_product AND m.source_id = p_sale::text
           AND (m.movement_type IN ('sale', 'sale_reversal')
                OR (m.movement_type = 'return_restock' AND m.source_type = 'sale_refund'))
         GROUP BY m.batch_id
        HAVING -sum(m.quantity) > 0
         ORDER BY max(m.created_at) DESC, m.batch_id NULLS LAST
      LOOP
        EXIT WHEN v_left <= 0;
        -- A loose row on a product that has since become batch-tracked cannot
        -- take units without a batch; those fall through to the rule below.
        CONTINUE WHEN g.batch_id IS NULL AND v_mode <> 'none';
        v_give := least(v_left, g.held);
        PERFORM public.apply_stock_change(
          p_business, p_product, v_give, 'return_restock', g.batch_id, 'sale_refund', p_sale::text, p_payment::text,
          v_reason, v_key || ':' || coalesce(g.batch_id::text, '-'), NULL);
        v_left := v_left - v_give;
      END LOOP;
    END IF;

    IF v_left > 0 THEN
      -- Units the ledger did not record taking: the line's own batch when it
      -- belongs to the product, else the newest batch of a tracked product,
      -- else product stock alone.
      SELECT b.id INTO v_batch
        FROM public.sale_stock_lines(p_items) l
        JOIN public.stock_batches b ON b.id = l.batch_id AND b.business_id = p_business AND b.product_id = p_product
       WHERE l.product_id = p_product
       LIMIT 1;
      IF v_batch IS NULL AND v_mode <> 'none' THEN
        SELECT id INTO v_batch FROM public.stock_batches
         WHERE business_id = p_business AND product_id = p_product
         ORDER BY created_at DESC, id DESC LIMIT 1;
        IF v_batch IS NULL THEN
          RAISE EXCEPTION '% is tracked by batch but has no batch to return stock to. Receive a batch first, or refund the money without returning it to stock', v_name
            USING ERRCODE = '22023';
        END IF;
      END IF;
      PERFORM public.apply_stock_change(
        p_business, p_product, v_left, 'return_restock', v_batch, 'sale_refund', p_sale::text, p_payment::text,
        v_reason, v_key || ':rest', NULL);
    END IF;
  EXCEPTION
    WHEN SQLSTATE '22023' THEN RAISE;  -- our own sentence above, already clear
    WHEN OTHERS THEN
      -- The ledger refused (e.g. INVENTORY_INCONSISTENT batches): say which product.
      RAISE EXCEPTION 'Could not return % to stock (%). Nothing was refunded', v_name, SQLERRM USING ERRCODE = '22023';
  END;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. refund_sale: money AND returned goods, one transaction
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.refund_sale(uuid, numeric, text, text);
CREATE OR REPLACE FUNCTION public.refund_sale(
  p_sale_id uuid, p_amount numeric, p_method text, p_reason text,
  p_returns jsonb DEFAULT NULL, p_request_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_sale       public.sales%ROWTYPE;
  v_actor      record;
  v_shift      uuid;
  v_refundable numeric;
  v_ledger     numeric;
  v_rows       integer;
  v_reason     text := NULLIF(trim(p_reason), '');
  v_key        text := NULLIF(trim(p_request_key), '');
  v_prior      public.sale_payments%ROWTYPE;
  v_returns    jsonb := '[]'::jsonb;
  v_returned   jsonb := '[]'::jsonb;
  v_payment    uuid;
  v_sold       integer;
  v_back       integer;
  v_pname      text;
  r            record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF p_method IS NULL OR p_method NOT IN ('Cash', 'Transfer', 'POS') THEN
    RAISE EXCEPTION 'Refund method must be Cash, Transfer or POS' USING ERRCODE = '22023';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Amount must be more than zero' USING ERRCODE = '22023'; END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 OR length(v_reason) > 300 THEN
    RAISE EXCEPTION 'A refund needs a reason (3 to 300 characters)' USING ERRCODE = '22023';
  END IF;
  IF v_key IS NOT NULL AND (length(v_key) < 8 OR length(v_key) > 100) THEN
    RAISE EXCEPTION 'Invalid refund request key' USING ERRCODE = '22023';
  END IF;

  -- Returned items: a list of { product_id, qty }, merged per product.
  IF p_returns IS NOT NULL AND jsonb_typeof(p_returns) <> 'null' THEN
    BEGIN
      IF jsonb_typeof(p_returns) <> 'array' THEN RAISE EXCEPTION 'not a list'; END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_returns) e
                  WHERE jsonb_typeof(e) <> 'object' OR (e ->> 'product_id') IS NULL
                     OR (e ->> 'qty')::numeric <= 0 OR (e ->> 'qty')::numeric <> trunc((e ->> 'qty')::numeric)
                     OR (e ->> 'qty')::numeric > 1000000) THEN
        RAISE EXCEPTION 'invalid return';
      END IF;
      SELECT coalesce(jsonb_agg(jsonb_build_object('product_id', x.pid, 'qty', x.q) ORDER BY x.pid), '[]'::jsonb)
        INTO v_returns
        FROM (SELECT (e ->> 'product_id')::uuid AS pid, sum((e ->> 'qty')::numeric)::int AS q
                FROM jsonb_array_elements(p_returns) e GROUP BY 1) x;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Each returned item needs a product and a whole-number quantity above zero' USING ERRCODE = '22023';
    END;
  END IF;

  SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND OR v_sale.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Sale not found' USING ERRCODE = '42501';
  END IF;
  IF NOT public.is_business_owner(v_sale.business_id) THEN
    RAISE EXCEPTION 'Only the Owner can record a refund' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(v_sale.is_on_hold, false) OR (v_sale.status IS NOT NULL AND v_sale.status <> 'completed') THEN
    RAISE EXCEPTION 'Only a completed sale can be refunded' USING ERRCODE = '22023';
  END IF;

  -- The same request again (double tap, retry after a lost reply): answer with
  -- the first refund; move neither money nor stock a second time. Checked after
  -- the row lock, so two simultaneous copies cannot both pass.
  IF v_key IS NOT NULL THEN
    SELECT * INTO v_prior FROM public.sale_payments WHERE business_id = v_sale.business_id AND request_key = v_key;
    IF FOUND THEN
      IF v_prior.sale_id <> v_sale.id OR v_prior.kind <> 'refund' THEN
        RAISE EXCEPTION 'This refund request was already used for another transaction' USING ERRCODE = '22023';
      END IF;
      RETURN jsonb_build_object('sale_id', v_sale.id, 'payment_id', v_prior.id, 'refunded', v_prior.amount,
        'refunded_total', COALESCE(v_sale.refunded_amount, 0), 'replayed', true,
        'returned', COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id', m.product_id, 'qty', m.q))
                                FROM (SELECT product_id, sum(quantity)::int AS q FROM public.stock_movements
                                       WHERE business_id = v_sale.business_id AND source_type = 'sale_refund'
                                         AND source_line_id = v_prior.id::text GROUP BY product_id) m), '[]'::jsonb));
    END IF;
  END IF;

  SELECT count(*), COALESCE(sum(CASE WHEN kind = 'refund' THEN -amount ELSE amount END), 0)
    INTO v_rows, v_ledger FROM public.sale_payments WHERE sale_id = v_sale.id;
  v_refundable := CASE WHEN v_rows > 0 THEN v_ledger
                       ELSE least(COALESCE(v_sale.amount_paid, 0), COALESCE(v_sale.total, 0)) - COALESCE(v_sale.refunded_amount, 0) END;
  IF round(p_amount, 2) > v_refundable THEN
    RAISE EXCEPTION 'Refund exceeds what was paid on this sale (at most %)', v_refundable USING ERRCODE = '22023';
  END IF;

  -- Never return more of a product than this sale still holds unreturned.
  FOR r IN SELECT (x ->> 'product_id')::uuid AS pid, (x ->> 'qty')::int AS q FROM jsonb_array_elements(v_returns) x LOOP
    SELECT name INTO v_pname FROM public.products WHERE id = r.pid AND business_id = v_sale.business_id;
    SELECT coalesce(sum(l.qty), 0)::int INTO v_sold FROM public.sale_stock_lines(v_sale.items) l WHERE l.product_id = r.pid;
    IF v_sold = 0 THEN
      RAISE EXCEPTION '% was not sold on this transaction', coalesce(v_pname, 'A returned item') USING ERRCODE = '22023';
    END IF;
    SELECT coalesce(sum(rt.qty), 0)::int INTO v_back FROM public.sale_refund_returned(v_sale.business_id, v_sale.id) rt
     WHERE rt.product_id = r.pid;
    IF r.q > v_sold - v_back THEN
      RAISE EXCEPTION '%: at most % can still be returned on this sale (% sold, % already returned)',
        coalesce(v_pname, 'Item'), greatest(v_sold - v_back, 0), v_sold, v_back USING ERRCODE = '22023';
    END IF;
  END LOOP;

  SELECT * INTO v_actor FROM public.pos_actor(v_sale.business_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'You are not an active member of this business' USING ERRCODE = '42501'; END IF;
  SELECT sh.id INTO v_shift FROM public.pos_shifts sh
   WHERE sh.business_id = v_sale.business_id AND sh.opened_by = auth.uid() AND sh.closed_at IS NULL LIMIT 1;

  INSERT INTO public.sale_payments (business_id, sale_id, kind, method, amount, received_by, staff_id, staff_name, shift_id, note, request_key)
  VALUES (v_sale.business_id, v_sale.id, 'refund', p_method, round(p_amount, 2),
          auth.uid(), v_actor.staff_id, v_actor.staff_name, v_shift, v_reason, v_key)
  RETURNING id INTO v_payment;

  -- The goods, in product order (the order sales lock products in).
  FOR r IN SELECT (x ->> 'product_id')::uuid AS pid, (x ->> 'qty')::int AS q FROM jsonb_array_elements(v_returns) x ORDER BY 1 LOOP
    PERFORM public.sale_refund_restock(v_sale.business_id, v_sale.id, v_sale.txn_no, v_sale.created_at::timestamp, v_sale.items,
                                       r.pid, r.q, v_payment);
  END LOOP;
  SELECT coalesce(jsonb_agg(jsonb_build_object('product_id', x.pid, 'name', p.name, 'qty', x.q) ORDER BY p.name), '[]'::jsonb)
    INTO v_returned
    FROM (SELECT (e ->> 'product_id')::uuid AS pid, (e ->> 'qty')::int AS q FROM jsonb_array_elements(v_returns) e) x
    LEFT JOIN public.products p ON p.id = x.pid AND p.business_id = v_sale.business_id;

  UPDATE public.sales SET refunded_amount = COALESCE(refunded_amount, 0) + round(p_amount, 2) WHERE id = v_sale.id;

  INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (auth.uid(), 'owner', v_sale.business_id, 'sale.refunded', 'sale', v_sale.id, jsonb_build_object(
    'txn_no', v_sale.txn_no, 'reason', v_reason, 'amount', round(p_amount, 2), 'method', p_method,
    'refunded_before', COALESCE(v_sale.refunded_amount, 0), 'refunded_after', COALESCE(v_sale.refunded_amount, 0) + round(p_amount, 2),
    'payment_id', v_payment, 'returned', v_returned));

  RETURN jsonb_build_object('sale_id', v_sale.id, 'payment_id', v_payment, 'refunded', round(p_amount, 2),
    'refunded_total', COALESCE(v_sale.refunded_amount, 0) + round(p_amount, 2), 'returned', v_returned, 'replayed', false);
END $$;

-- ---------------------------------------------------------------------------
-- 5. Edits and deletes respect what refunds already returned
-- ---------------------------------------------------------------------------
-- Same signature and callers as carehub_20261224_sale_stock_ledger. Two changes:
-- * ledger sales: what the sale still holds per batch is net of refund returns
--   as well as edits (return_restock rows of this sale count against 'taken');
-- * pre-ledger sales: units given back are capped per product at
--   (quantity on the old lines - already returned on refunds).
-- The ledger test (v_ledger) is unchanged, so a refund on a pre-ledger sale
-- does not turn it into a ledger sale.
CREATE OR REPLACE FUNCTION public.sale_apply_stock_delta(p_business uuid, p_txn text, p_old jsonb, p_new jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r            record;
  g            record;
  v_sale       uuid;
  v_created    timestamp;
  v_n          integer;
  v_ledger     boolean := false;
  v_source     text;
  v_left       integer;
  v_give       integer;
  v_cur        uuid;
  v_unreturned integer;
BEGIN
  SELECT (array_agg(id))[1], (array_agg(created_at))[1], count(*) INTO v_sale, v_created, v_n
    FROM public.sales WHERE business_id = p_business AND txn_no = p_txn;
  IF v_n <> 1 THEN v_sale := NULL; END IF;
  IF v_sale IS NOT NULL THEN
    v_ledger := v_created >= public.sale_ledger_cutover()
             OR EXISTS (SELECT 1 FROM public.stock_movements
                         WHERE business_id = p_business AND source_id = v_sale::text AND movement_type IN ('sale', 'sale_reversal'));
  END IF;
  v_source := coalesce(v_sale::text, p_txn);

  FOR r IN
    SELECT coalesce(o.product_id, n.product_id) AS product_id,
           coalesce(o.batch_id, n.batch_id)     AS batch_id,
           (coalesce(o.q, 0) - coalesce(n.q, 0))::int AS delta
      FROM (SELECT l.product_id, l.batch_id, coalesce(l.batch_id::text, '-') AS bkey, sum(l.qty) AS q
              FROM public.sale_stock_lines(p_old) l GROUP BY 1, 2, 3) o
      FULL JOIN (SELECT l.product_id, l.batch_id, coalesce(l.batch_id::text, '-') AS bkey, sum(l.qty) AS q
              FROM public.sale_stock_lines(p_new) l GROUP BY 1, 2, 3) n
        ON n.product_id = o.product_id AND n.bkey = o.bkey
     ORDER BY 1, 2 NULLS LAST
  LOOP
    CONTINUE WHEN r.delta = 0;
    IF r.delta < 0 THEN
      PERFORM public.sale_take_stock(p_business, r.product_id, r.batch_id, -r.delta, 'sale_correction', v_source, p_txn, NULL);
    ELSIF v_ledger THEN
      v_left := r.delta;
      FOR g IN
        SELECT m.batch_id, (-sum(m.quantity))::int AS taken
          FROM public.stock_movements m
         WHERE m.business_id = p_business AND m.product_id = r.product_id
           AND m.source_id = v_sale::text
           AND (m.movement_type IN ('sale', 'sale_reversal')
                OR (m.movement_type = 'return_restock' AND m.source_type = 'sale_refund'))
           AND (r.batch_id IS NULL OR m.batch_id IS NOT DISTINCT FROM r.batch_id)
         GROUP BY m.batch_id
        HAVING -sum(m.quantity) > 0
         ORDER BY max(m.created_at) DESC, m.batch_id NULLS LAST
      LOOP
        EXIT WHEN v_left <= 0;
        v_give := least(v_left, g.taken);
        PERFORM public.sale_return_stock(p_business, r.product_id, g.batch_id, v_give, p_txn, v_source);
        v_left := v_left - v_give;
      END LOOP;
    ELSE
      IF v_cur IS DISTINCT FROM r.product_id THEN
        v_cur := r.product_id;
        SELECT coalesce(sum(l.qty), 0)::int
               - coalesce((SELECT sum(rt.qty) FROM public.sale_refund_returned(p_business, v_sale) rt
                            WHERE rt.product_id = r.product_id), 0)
          INTO v_unreturned
          FROM public.sale_stock_lines(p_old) l WHERE l.product_id = r.product_id;
      END IF;
      v_give := least(r.delta, greatest(v_unreturned, 0));
      IF v_give > 0 THEN
        PERFORM public.sale_return_stock(p_business, r.product_id, r.batch_id, v_give, p_txn, v_source);
        v_unreturned := v_unreturned - v_give;
      END IF;
    END IF;
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. An edit cannot drop a product below what refunds already returned
-- ---------------------------------------------------------------------------
-- SECURITY DEFINER: it reads the ledger through the internal parsers, which
-- signed-in users cannot call, and it also fires on a till's held-sale edits
-- (skipped at once: a held sale has no refunds).
CREATE OR REPLACE FUNCTION public.sales_guard_returned_items()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  r record;
BEGIN
  IF COALESCE(OLD.is_on_hold, false) OR NEW.items IS NOT DISTINCT FROM OLD.items THEN RETURN NEW; END IF;
  FOR r IN
    SELECT rt.qty AS returned,
           coalesce((SELECT sum(l.qty) FROM public.sale_stock_lines(NEW.items) l WHERE l.product_id = rt.product_id), 0)::int AS kept,
           (SELECT p.name FROM public.products p WHERE p.id = rt.product_id AND p.business_id = OLD.business_id) AS name
      FROM public.sale_refund_returned(OLD.business_id, OLD.id) rt
     WHERE rt.qty > 0
  LOOP
    IF r.kept < r.returned THEN
      RAISE EXCEPTION '% of % were returned on a refund, so this sale must keep at least % of it',
        r.returned, coalesce(r.name, 'a product'), r.returned USING ERRCODE = '22023';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS sales_guard_returned_items ON public.sales;
CREATE TRIGGER sales_guard_returned_items BEFORE UPDATE OF items ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.sales_guard_returned_items();

-- ---------------------------------------------------------------------------
-- 7. Grants (re-verify proacl after apply: Supabase re-grants anon)
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.sale_refund_returned(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sale_refund_restock(uuid, uuid, text, timestamp, jsonb, uuid, integer, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sale_apply_stock_delta(uuid, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sales_guard_returned_items() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refund_sale(uuid, numeric, text, text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refund_sale(uuid, numeric, text, text, jsonb, text) TO authenticated;

COMMENT ON FUNCTION public.refund_sale(uuid, numeric, text, text, jsonb, text) IS
  'Owner-only refund of a completed sale: money on sale_payments and, for p_returns [{product_id, qty}], the returned '
  'goods back into stock through apply_stock_change (return_restock, source sale_refund), in one transaction. '
  'Returns capped at sold minus already returned; idempotent on p_request_key (carehub_20270301).';
COMMENT ON FUNCTION public.sale_refund_restock(uuid, uuid, text, timestamp, jsonb, uuid, integer, uuid) IS
  'Internal: puts refunded units back to the batches the sale took them from (else line batch, newest batch, product '
  'stock). Raises on failure so refund_sale never records money without the stock.';
