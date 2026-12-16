-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270319_refund_return_conditions
-- Refund accounting: every returned item carries its condition (saleable / damaged / expired) and what happened to it
-- (restocked / written off), with its historical unit cost, so the cost of sales can be reversed for goods that went
-- back on the shelf and only for them. "Process refunds" becomes a permission of its own.
-- Business feedback 2026-12 (Al-Jazeera Pharmacy and Cosmetics), item 3.
-- Docs:  docs/architecture/CAREHUB_REFUND_ACCOUNTING.md
-- Tests: scripts/db-tests/refundConditions.pglite.mjs (PGlite); apps/carehub/src/modules/reports/profit.test.js
--
-- Status: APPLIED 2026-12-16 (version 20261216145515), owner's go-ahead. Backfill: 6 lines (= the 6 live refund
-- restocks), all saleable / restocked, each linked to its movement, cost basis 'sold', refund_amount NULL. Live probe
-- (rolled back): a cashier without "Process refunds" refused and cannot select unit_cost; a damaged return moved no
-- stock (4 -> 4) and wrote one written_off line; a saleable return restocked (4 -> 5) with its movement linked; a
-- replay with the same key returned replayed; audit actor_type 'owner'. Older screens keep working: a return without a
-- condition is a saleable return.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * refund_sale (carehub_20270301) puts every returned item back into stock. A damaged or expired item handed back by
--   a customer must not go back on the shelf, and the pharmacy had no way to say so.
-- * Total Profit treats a refund as money only: the cost of goods that came back and were restocked stayed in the
--   cost of sales, so a fully refunded and restocked sale showed a loss of its whole cost.
-- * Nothing recorded the cost of a returned item, its condition, or who decided its fate.
--
-- WHAT
-- 1. sale_return_lines: one row per refund, product and condition.
--      qty, condition saleable | damaged | expired, disposition restocked | written_off (saleable <-> restocked),
--      unit_cost (the cost recorded when the item was SOLD: sale_costs, else the cost captured on the sale line; NULL
--      when neither exists — never today's cost, never invented), cost_basis 'sold' | 'estimate' | 'line',
--      refund_amount (this line's share of the refund money, by selling value), stock_movement_ids (the ledger rows that
--      restocked it; empty for a write-off: the goods never re-entered stock), reason, staff, time.
--    Readable by members of the business EXCEPT unit_cost and cost_basis (cost is a data-level permission; the
--    movement history and profit read cost through sale_costs / definer functions that check can_view_cost_price).
--    No INSERT / UPDATE / DELETE for API roles: only refund_sale writes it. Append-only.
-- 2. Backfill, from the ledger only: every existing refund return (return_restock movements of source sale_refund)
--    becomes a saleable / restocked line, backfilled = true, with the refund's staff and time, the sale's recorded
--    cost when there is one, and refund_amount NULL (how the money split across items was never recorded).
--    Nothing is invented: a refund with no stock movement gets no return line.
-- 3. sale_refund_returned (caps, the edit guard, deletes of pre-ledger sales) counts every returned unit, whatever its
--    condition.
-- 4. sale_apply_stock_delta: an edit or delete gives back at most what the sale still holds minus units returned and
--    written off, for ledger sales too (sold 5, 2 returned damaged, delete -> 3 go back, not 5).
-- 5. refund_sale(p_sale_id, p_amount, p_method, p_reason, p_returns, p_request_key): same signature.
--      p_returns elements may carry "condition": saleable (default) | damaged | expired.
--      saleable -> restocked through the ledger as before (return_restock); damaged / expired -> no stock movement.
--      Permission: can_correct_sales(business, 'refund') — the Owner or a role with "Process refunds".
--      Audit: actor_type owner / staff, staff name, each returned line with its condition and disposition.
--
-- ACCOUNTING (implemented in apps/carehub/src/modules/reports/profit.js; this migration records the facts)
--   revenue        = sale net of discount and refunds (unchanged)
--   cost of sales  = cost of units sold - cost of units returned SALEABLE (restocked), at the same historical cost
--   damaged / expired returns keep their cost in cost of sales (the goods are lost); a refund without a return
--   reduces revenue only.
--
-- SECURITY
-- * refund_sale keeps SECURITY DEFINER, pinned search_path, membership first ("Sale not found"), completed sales only,
--   money capped by the payments ledger, reason required, idempotent on p_request_key, one transaction.
-- * The permission is widened only for roles the Owner (or a staff manager) explicitly gives "Process refunds"
--   (carehub_20270318); no existing role has it.
-- * Choosing "damaged" moves no stock and so cannot be used to inflate stock; choosing "saleable" is capped exactly as
--   before. Every choice is attributed and audited.
-- * Helpers are not executable by API roles.
--
-- ROLLBACK
--   Re-run sections 2-7 of carehub_20270301_refund_returns_stock.sql (refund_sale, sale_refund_returned,
--   sale_apply_stock_delta from the ledger). Then sale_return_lines may stay (read by nothing) or be dropped:
--   DROP TABLE public.sale_return_lines;  (loses the condition / cost record of refunds made since; the stock ledger
--   keeps every restock). Damaged / expired returns made while this was live have no ledger row by design.
--
-- PROBE AFTER APPLYING (rolled back): count of backfilled lines = count of distinct (refund payment, product) among
-- return_restock / sale_refund movements; a damaged return moves no stock and writes one line written_off; a saleable
-- return writes one line linked to its movements; a staff member with "Process refunds" refunds, one without is
-- refused; a member without "See cost prices" cannot select unit_cost.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. The record of returned items ────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.sale_return_lines (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  sale_id            uuid NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  refund_payment_id  uuid NOT NULL REFERENCES public.sale_payments(id) ON DELETE CASCADE,
  product_id         uuid NOT NULL,
  product_name       text,
  qty                integer NOT NULL CHECK (qty > 0),
  condition          text NOT NULL CHECK (condition IN ('saleable', 'damaged', 'expired')),
  disposition        text NOT NULL CHECK (disposition IN ('restocked', 'written_off')),
  unit_cost          numeric(14,2) CHECK (unit_cost IS NULL OR unit_cost >= 0),
  cost_basis         text CHECK (cost_basis IS NULL OR cost_basis IN ('sold', 'estimate', 'line')),
  refund_amount      numeric(14,2) CHECK (refund_amount IS NULL OR refund_amount >= 0),
  stock_movement_ids uuid[] NOT NULL DEFAULT '{}',
  reason             text,
  staff_id           uuid,
  staff_name         text,
  actor_id           uuid,
  backfilled         boolean NOT NULL DEFAULT false,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sale_return_lines_disposition_matches CHECK ((condition = 'saleable') = (disposition = 'restocked')),
  CONSTRAINT sale_return_lines_once UNIQUE (refund_payment_id, product_id, condition)
);
CREATE INDEX IF NOT EXISTS sale_return_lines_sale ON public.sale_return_lines (sale_id);
CREATE INDEX IF NOT EXISTS sale_return_lines_product ON public.sale_return_lines (business_id, product_id, created_at DESC);
COMMENT ON TABLE public.sale_return_lines IS
  'Items returned on a refund: condition, disposition (restocked / written_off), historical unit cost, share of the refund, '
  'the stock movements that restocked them. Written only by refund_sale; unit_cost needs can_view_cost_price. carehub_20270319.';

ALTER TABLE public.sale_return_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "sale return lines of own business" ON public.sale_return_lines;
CREATE POLICY "sale return lines of own business" ON public.sale_return_lines FOR SELECT
  USING (business_id IN (SELECT public.current_business_ids()));
REVOKE ALL ON public.sale_return_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, business_id, sale_id, refund_payment_id, product_id, product_name, qty, condition, disposition,
              refund_amount, stock_movement_ids, reason, staff_id, staff_name, actor_id, backfilled, created_at)
  ON public.sale_return_lines TO authenticated;
GRANT ALL ON public.sale_return_lines TO service_role;

CREATE OR REPLACE FUNCTION public.sale_return_lines_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Returned items are a permanent record and cannot be changed or removed' USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION public.sale_return_lines_append_only() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS sale_return_lines_append_only ON public.sale_return_lines;
-- UPDATE is refused for everyone. DELETE is closed by grants (no API role holds it) and left to the ON DELETE CASCADE
-- of businesses / sales, so closing a business account still removes its rows.
CREATE TRIGGER sale_return_lines_append_only BEFORE UPDATE ON public.sale_return_lines
  FOR EACH ROW EXECUTE FUNCTION public.sale_return_lines_append_only();

-- ── 2. The historical unit cost of a product on a sale (never today's cost) ────────────────────────────────────
CREATE OR REPLACE FUNCTION public.sale_return_unit_cost(p_sale uuid, p_items jsonb, p_product uuid,
  OUT unit_cost numeric, OUT cost_basis text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_rec public.sale_costs%ROWTYPE;
  v_c   numeric;
BEGIN
  SELECT * INTO v_rec FROM public.sale_costs WHERE sale_id = p_sale;
  IF FOUND THEN
    BEGIN v_c := (v_rec.line_costs ->> p_product::text)::numeric; EXCEPTION WHEN others THEN v_c := NULL; END;
    IF v_c IS NOT NULL AND v_c > 0 THEN
      unit_cost := round(v_c, 2);
      cost_basis := CASE WHEN p_product::text = ANY (v_rec.estimated_ids) THEN 'estimate' ELSE 'sold' END;
      RETURN;
    END IF;
  END IF;
  -- The cost captured on the sale line at the time (as Total Profit does).
  SELECT round(max((e ->> 'cost_price')::numeric), 2) INTO v_c
    FROM jsonb_array_elements(public.sale_items_array(p_items)) e
   WHERE coalesce(e ->> 'id', e ->> 'product_id') = p_product::text
     AND coalesce(e ->> 'cost_price', '') ~ '^[0-9]+(\.[0-9]+)?$';
  IF v_c IS NOT NULL AND v_c > 0 THEN unit_cost := v_c; cost_basis := 'line'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.sale_return_unit_cost(uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated;

-- ── 3. Backfill from the stock ledger (existing refund returns were all restocked) ─────────────────────────────
INSERT INTO public.sale_return_lines (business_id, sale_id, refund_payment_id, product_id, product_name, qty, condition,
  disposition, unit_cost, cost_basis, refund_amount, stock_movement_ids, reason, staff_id, staff_name, actor_id,
  backfilled, created_at)
SELECT p.business_id, p.sale_id, p.id, m.product_id, pr.name, m.qty, 'saleable', 'restocked',
       c.unit_cost, c.cost_basis, NULL, m.ids, p.note, p.staff_id, p.staff_name, p.received_by, true, m.at
  FROM (SELECT mv.business_id, mv.source_line_id, mv.product_id, sum(mv.quantity)::int AS qty,
               array_agg(mv.id ORDER BY mv.created_at, mv.id) AS ids, min(mv.created_at) AS at
          FROM public.stock_movements mv
         WHERE mv.source_type = 'sale_refund' AND mv.movement_type = 'return_restock' AND mv.product_id IS NOT NULL
           AND mv.source_line_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         GROUP BY 1, 2, 3
        HAVING sum(mv.quantity) > 0) m
  JOIN public.sale_payments p ON p.id = m.source_line_id::uuid AND p.business_id = m.business_id AND p.kind = 'refund'
  JOIN public.sales s ON s.id = p.sale_id
  LEFT JOIN public.products pr ON pr.id = m.product_id AND pr.business_id = m.business_id
  CROSS JOIN LATERAL public.sale_return_unit_cost(s.id, s.items, m.product_id) c
ON CONFLICT (refund_payment_id, product_id, condition) DO NOTHING;

-- ── 4. What earlier refunds already returned, per product, whatever its condition ──────────────────────────────
CREATE OR REPLACE FUNCTION public.sale_refund_returned(p_business uuid, p_sale uuid)
RETURNS TABLE (product_id uuid, qty integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT x.product_id, sum(x.qty)::int FROM (
    SELECT l.product_id, l.qty FROM public.sale_return_lines l
     WHERE l.business_id = p_business AND l.sale_id = p_sale
    UNION ALL
    -- A restock journaled without a return line (a refund made between this migration's backfill and its functions,
    -- or by a function this file replaced): count it, never twice.
    SELECT m.product_id, m.quantity FROM public.stock_movements m
     WHERE m.business_id = p_business AND m.source_type = 'sale_refund' AND m.source_id = p_sale::text
       AND m.movement_type = 'return_restock' AND m.product_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.sale_return_lines l WHERE l.business_id = p_business AND m.id = ANY (l.stock_movement_ids))
  ) x
  GROUP BY x.product_id
$$;
REVOKE ALL ON FUNCTION public.sale_refund_returned(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Units of a product returned on this sale and NOT restocked (damaged / expired).
CREATE OR REPLACE FUNCTION public.sale_refund_written_off(p_business uuid, p_sale uuid, p_product uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT coalesce(sum(l.qty), 0)::int FROM public.sale_return_lines l
   WHERE l.business_id = p_business AND l.sale_id = p_sale AND l.product_id = p_product AND l.disposition = 'written_off'
$$;
REVOKE ALL ON FUNCTION public.sale_refund_written_off(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ── 5. Edits and deletes never give back units that were returned and written off ──────────────────────────────
-- Same signature and callers as carehub_20270301. One change: on ledger sales the units given back per product are
-- capped at (what the ledger says the sale holds) - (units returned and written off), as pre-ledger sales already were
-- capped at (units on the old lines) - (units returned).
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
  v_units      integer;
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
      IF v_cur IS DISTINCT FROM r.product_id THEN
        v_cur := r.product_id;
        SELECT coalesce(-sum(m.quantity), 0)::int - public.sale_refund_written_off(p_business, v_sale, r.product_id)
          INTO v_unreturned
          FROM public.stock_movements m
         WHERE m.business_id = p_business AND m.product_id = r.product_id AND m.source_id = v_sale::text
           AND (m.movement_type IN ('sale', 'sale_reversal')
                OR (m.movement_type = 'return_restock' AND m.source_type = 'sale_refund'));
      END IF;
      v_left := least(r.delta, greatest(v_unreturned, 0));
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
        v_unreturned := v_unreturned - v_give;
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
REVOKE ALL ON FUNCTION public.sale_apply_stock_delta(uuid, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;

-- ── 6. refund_sale: money, returned goods by condition, one transaction ────────────────────────────────────────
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
  v_amount     numeric := round(p_amount, 2);
  v_sold       integer;
  v_back       integer;
  v_pname      text;
  v_owner      boolean;
  v_weight     numeric;
  v_share      numeric;
  v_given      numeric := 0;
  v_n          integer;
  v_units      integer;
  v_i          integer := 0;
  v_moves      uuid[];
  v_cost       record;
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

  -- Returned items: { product_id, qty, condition? }, merged per product and condition.
  IF p_returns IS NOT NULL AND jsonb_typeof(p_returns) <> 'null' THEN
    BEGIN
      IF jsonb_typeof(p_returns) <> 'array' THEN RAISE EXCEPTION 'not a list'; END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_returns) e
                  WHERE jsonb_typeof(e) <> 'object' OR (e ->> 'product_id') IS NULL
                     OR (e ->> 'qty')::numeric <= 0 OR (e ->> 'qty')::numeric <> trunc((e ->> 'qty')::numeric)
                     OR (e ->> 'qty')::numeric > 1000000) THEN
        RAISE EXCEPTION 'invalid return';
      END IF;
      SELECT coalesce(jsonb_agg(jsonb_build_object('product_id', x.pid, 'qty', x.q, 'condition', x.cond) ORDER BY x.pid, x.cond), '[]'::jsonb)
        INTO v_returns
        FROM (SELECT (e ->> 'product_id')::uuid AS pid, coalesce(nullif(lower(trim(e ->> 'condition')), ''), 'saleable') AS cond,
                     sum((e ->> 'qty')::numeric)::int AS q
                FROM jsonb_array_elements(p_returns) e GROUP BY 1, 2) x;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Each returned item needs a product and a whole-number quantity above zero' USING ERRCODE = '22023';
    END;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_returns) x WHERE x ->> 'condition' NOT IN ('saleable', 'damaged', 'expired')) THEN
      RAISE EXCEPTION 'A returned item''s condition must be saleable, damaged or expired' USING ERRCODE = '22023';
    END IF;
  END IF;

  SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND OR v_sale.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Sale not found' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_correct_sales(v_sale.business_id, 'refund') THEN
    RAISE EXCEPTION 'Only the Owner, or staff whose role has the "Process refunds" permission, can record a refund' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(v_sale.is_on_hold, false) OR (v_sale.status IS NOT NULL AND v_sale.status <> 'completed') THEN
    RAISE EXCEPTION 'Only a completed sale can be refunded' USING ERRCODE = '22023';
  END IF;
  v_owner := public.is_business_owner(v_sale.business_id);

  -- The same request again: answer with the first refund; move neither money nor stock a second time. Checked after
  -- the row lock, so two simultaneous copies cannot both pass.
  IF v_key IS NOT NULL THEN
    SELECT * INTO v_prior FROM public.sale_payments WHERE business_id = v_sale.business_id AND request_key = v_key;
    IF FOUND THEN
      IF v_prior.sale_id <> v_sale.id OR v_prior.kind <> 'refund' THEN
        RAISE EXCEPTION 'This refund request was already used for another transaction' USING ERRCODE = '22023';
      END IF;
      RETURN jsonb_build_object('sale_id', v_sale.id, 'payment_id', v_prior.id, 'refunded', v_prior.amount,
        'refunded_total', COALESCE(v_sale.refunded_amount, 0), 'replayed', true,
        'returned', COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id', l.product_id, 'name', l.product_name, 'qty', l.qty,
                                                                 'condition', l.condition, 'disposition', l.disposition)
                                               ORDER BY l.product_name, l.condition)
                                FROM public.sale_return_lines l WHERE l.refund_payment_id = v_prior.id), '[]'::jsonb));
    END IF;
  END IF;

  SELECT count(*), COALESCE(sum(CASE WHEN kind = 'refund' THEN -amount ELSE amount END), 0)
    INTO v_rows, v_ledger FROM public.sale_payments WHERE sale_id = v_sale.id;
  v_refundable := CASE WHEN v_rows > 0 THEN v_ledger
                       ELSE least(COALESCE(v_sale.amount_paid, 0), COALESCE(v_sale.total, 0)) - COALESCE(v_sale.refunded_amount, 0) END;
  IF v_amount > v_refundable THEN
    RAISE EXCEPTION 'Refund exceeds what was paid on this sale (at most %)', v_refundable USING ERRCODE = '22023';
  END IF;

  -- Never return more of a product than this sale still holds unreturned (all conditions together).
  FOR r IN SELECT (x ->> 'product_id')::uuid AS pid, sum((x ->> 'qty')::int)::int AS q
             FROM jsonb_array_elements(v_returns) x GROUP BY 1 LOOP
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
  VALUES (v_sale.business_id, v_sale.id, 'refund', p_method, v_amount,
          auth.uid(), v_actor.staff_id, v_actor.staff_name, v_shift, v_reason, v_key)
  RETURNING id INTO v_payment;

  -- Selling value of the returned units (average line price of the product on this sale), to share the refund money.
  SELECT coalesce(jsonb_agg(x || jsonb_build_object('unit_price',
           coalesce((SELECT sum((e ->> 'price')::numeric * (e ->> 'qty')::numeric) / nullif(sum((e ->> 'qty')::numeric), 0)
                       FROM jsonb_array_elements(public.sale_items_array(v_sale.items)) e
                      WHERE coalesce(e ->> 'id', e ->> 'product_id') = x ->> 'product_id'
                        AND coalesce(e ->> 'qty', '') ~ '^[0-9]+$' AND coalesce(e ->> 'price', '') ~ '^[0-9]+(\.[0-9]+)?$'), 0))), '[]'::jsonb)
    INTO v_returns FROM jsonb_array_elements(v_returns) x;
  SELECT count(*), sum((x ->> 'qty')::int * (x ->> 'unit_price')::numeric), sum((x ->> 'qty')::int)
    INTO v_n, v_weight, v_units FROM jsonb_array_elements(v_returns) x;

  -- The goods, in product order (the order sales lock products in). Saleable units go back to stock through the
  -- ledger; damaged and expired units do not move stock.
  FOR r IN SELECT w.product_id AS pid, w.condition AS cond, w.qty AS q, w.unit_price, p.name
             FROM jsonb_to_recordset(v_returns) AS w(product_id uuid, condition text, qty integer, unit_price numeric)
             LEFT JOIN public.products p ON p.id = w.product_id AND p.business_id = v_sale.business_id
            ORDER BY w.product_id, w.condition LOOP
    v_i := v_i + 1;
    v_moves := '{}';
    IF r.cond = 'saleable' THEN
      PERFORM public.sale_refund_restock(v_sale.business_id, v_sale.id, v_sale.txn_no, v_sale.created_at::timestamp, v_sale.items,
                                         r.pid, r.q, v_payment);
      SELECT coalesce(array_agg(m.id ORDER BY m.created_at, m.id), '{}') INTO v_moves FROM public.stock_movements m
       WHERE m.business_id = v_sale.business_id AND m.source_type = 'sale_refund' AND m.source_line_id = v_payment::text
         AND m.product_id = r.pid AND m.movement_type = 'return_restock';
    ELSE
      -- Same checks as a restock would make, so a damaged return of a service or a foreign product is refused too.
      PERFORM 1 FROM public.products WHERE id = r.pid AND business_id = v_sale.business_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'A returned product no longer exists in this business. Refund the money without returning it'
          USING ERRCODE = '22023';
      END IF;
      IF EXISTS (SELECT 1 FROM public.products WHERE id = r.pid AND business_id = v_sale.business_id AND coalesce(category, '') = 'Services') THEN
        RAISE EXCEPTION '% is a service; it cannot be returned', r.name USING ERRCODE = '22023';
      END IF;
    END IF;
    -- This line's share of the refund money: by selling value, the last line takes the rounding remainder; with no
    -- selling value at all, by quantity.
    IF v_i = v_n THEN
      v_share := v_amount - v_given;
    ELSIF coalesce(v_weight, 0) > 0 THEN
      v_share := round(v_amount * (r.q * r.unit_price) / v_weight, 2);
    ELSE
      v_share := round(v_amount * r.q / v_units, 2);
    END IF;
    v_share := greatest(least(v_share, v_amount - v_given), 0);
    v_given := v_given + v_share;
    SELECT * INTO v_cost FROM public.sale_return_unit_cost(v_sale.id, v_sale.items, r.pid);
    INSERT INTO public.sale_return_lines (business_id, sale_id, refund_payment_id, product_id, product_name, qty, condition,
      disposition, unit_cost, cost_basis, refund_amount, stock_movement_ids, reason, staff_id, staff_name, actor_id)
    VALUES (v_sale.business_id, v_sale.id, v_payment, r.pid, r.name, r.q, r.cond,
      CASE WHEN r.cond = 'saleable' THEN 'restocked' ELSE 'written_off' END,
      v_cost.unit_cost, v_cost.cost_basis, v_share, v_moves, v_reason, v_actor.staff_id, v_actor.staff_name, auth.uid());
  END LOOP;

  SELECT coalesce(jsonb_agg(jsonb_build_object('product_id', l.product_id, 'name', l.product_name, 'qty', l.qty,
                                               'condition', l.condition, 'disposition', l.disposition,
                                               'refund_amount', l.refund_amount) ORDER BY l.product_name, l.condition), '[]'::jsonb)
    INTO v_returned FROM public.sale_return_lines l WHERE l.refund_payment_id = v_payment;

  UPDATE public.sales SET refunded_amount = COALESCE(refunded_amount, 0) + v_amount WHERE id = v_sale.id;

  INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (auth.uid(), CASE WHEN v_owner THEN 'owner' ELSE 'staff' END, v_sale.business_id, 'sale.refunded', 'sale', v_sale.id, jsonb_build_object(
    'txn_no', v_sale.txn_no, 'reason', v_reason, 'amount', v_amount, 'method', p_method,
    'refunded_before', COALESCE(v_sale.refunded_amount, 0), 'refunded_after', COALESCE(v_sale.refunded_amount, 0) + v_amount,
    'payment_id', v_payment, 'returned', v_returned, 'staff_id', v_actor.staff_id, 'staff_name', v_actor.staff_name));

  RETURN jsonb_build_object('sale_id', v_sale.id, 'payment_id', v_payment, 'refunded', v_amount,
    'refunded_total', COALESCE(v_sale.refunded_amount, 0) + v_amount, 'returned', v_returned, 'replayed', false);
END $$;

REVOKE ALL ON FUNCTION public.refund_sale(uuid, numeric, text, text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refund_sale(uuid, numeric, text, text, jsonb, text) TO authenticated;
COMMENT ON FUNCTION public.refund_sale(uuid, numeric, text, text, jsonb, text) IS
  'Refund of a completed sale by the Owner or a role with "Process refunds": money on sale_payments and, for p_returns '
  '[{product_id, qty, condition}], saleable goods back into stock (return_restock) and damaged / expired goods recorded '
  'as written off, each in sale_return_lines, in one transaction. Idempotent on p_request_key. carehub_20270319.';
