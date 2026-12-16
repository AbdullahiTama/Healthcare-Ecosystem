-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270321_product_movement_history
-- Stock Management › Inventory › Product › Movement History: a product's stock ledger, page by page, filtered by
-- period and type, with references, staff names, the balance after each movement and (for those who may see cost
-- prices) unit costs; and a summary of the period. Direct stock edits are journaled from now on.
-- Business feedback 2026-12 (Al-Jazeera Pharmacy and Cosmetics), item 5.
-- Docs:  docs/architecture/CAREHUB_PRODUCT_MOVEMENT_HISTORY.md
-- Tests: scripts/db-tests/productMovementHistory.pglite.mjs (PGlite)
--
-- Status: APPLIED 2026-12-16 (version 20261216150533), owner's go-ahead. Live probe (rolled back): an Owner's direct
-- stock edit 320 -> 319 wrote one adjustment / direct_edit movement (qty -1, before 320, after 319); the helper refused
-- outside a trigger; get_product_movements paged 50 of 100 with total = the ledger, no emails, cost visible to the
-- Owner and hidden from a cashier without "See cost prices"; a stranger: "Product not found". Damaged / expired returns
-- are counted from sale_return_lines (carehub_20270319).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- Every stock change made through the ledger (apply_stock_change: purchases, sales, refunds, counts, transfers,
-- merges, write-offs, dispensing) is already journaled in stock_movements with the quantity before and after, but
-- nothing showed it per product. One path was never journaled: a direct edit of products.stock (Inventory › Edit with
-- "Edit stock", a CSV update). guard_product_stock (carehub_20270303) allows it for holders of "Edit stock" but the
-- change left no trace, so a history could not explain the stock it ends at.
--
-- WHAT
-- 1. journal_direct_stock_edit: AFTER UPDATE OF stock on products, for a request made as an API role and outside the
--    stock ledger (carehub.stock_authority not 'on'), on a business product that is not a Service: one
--    stock_movements row, movement_type 'adjustment', source_type 'direct_edit', quantity new - old, qty_before /
--    qty_after, actor = the signed-in person. Changes made through the ledger are already journaled and are skipped,
--    so each change is journaled exactly once, in the same transaction as the change.
--    The insert runs in stock_direct_edit_movement(), SECURITY DEFINER, which refuses to run outside a trigger
--    (pg_trigger_depth() = 0), so it cannot be called through the API to invent a movement.
-- 2. get_product_movements(business, product, from, to, types, limit, offset): newest first, server-side paging,
--    half-open [from, to) on created_at (the app computes the bounds in the business timezone). Each row: time, type,
--    quantity in / out, balance after (qty_after; NULL when the ledger did not record it — never reconstructed),
--    reference (the sale's TXN, the purchase's supplier, else the source), staff NAME (never an email: a person no
--    longer on the staff list shows as "Former staff member"), branch, notes, and unit_cost only for those who may see
--    cost prices (can_view_cost_price): the sale-time cost for sales and returns, the purchase line cost for receipts
--    when the purchase line names the product.
-- 3. get_product_movement_summary(business, product, from, to): current stock, stock at the start and end of the
--    period from the ledger (NULL when the ledger does not reach that far), totals by kind (received, sold, returned
--    to stock, adjustments, written off, transferred in / out, dispensed, other), damaged / expired returns that never
--    re-entered stock, the number of movements and the first movement on record.
--    Sales quantity, revenue, cost of sales and gross profit are computed in the app by the same code as Total Profit
--    (modules/reports/profit.js), so the two screens cannot disagree.
-- 4. Index stock_movements (business_id, product_id, created_at DESC, id DESC) for the paged read.
--
-- NOT JOURNALED (documented, unchanged): adjust_stock_batch / transfer_stock_batch (enterprise batch tools that do not
-- touch products.stock); writes inside older SECURITY DEFINER functions that bypass the ledger (the sale-ledger
-- fallback, which logs a WARNING). Stock history before the ledger existed is not reconstructed.
--
-- SECURITY
-- * Both read functions are SECURITY DEFINER (they resolve staff names and references across tables), pinned
--   search_path, check membership of the business first and that the product is the business's own; another
--   business gets "Product not found". EXECUTE authenticated only.
-- * Unit cost is returned only to callers who may see cost prices; emails are never returned.
-- * The trigger only adds a ledger row for a change the caller was already allowed to make (guard_product_stock runs
--   BEFORE it); it cannot block or widen anything. stock_movements stays append-only.
--
-- ROLLBACK
--   DROP TRIGGER journal_direct_stock_edit ON public.products; DROP FUNCTION public.journal_direct_stock_edit();
--   DROP FUNCTION public.stock_direct_edit_movement(uuid, uuid, integer, integer);
--   DROP FUNCTION public.get_product_movements(uuid, uuid, timestamptz, timestamptz, text[], integer, integer);
--   DROP FUNCTION public.get_product_movement_summary(uuid, uuid, timestamptz, timestamptz);
--   DROP INDEX public.stock_movements_product_time;  (movements journaled meanwhile stay: the ledger is append-only)
--
-- PROBE AFTER APPLYING (rolled back): an Inventory edit of stock 10 -> 7 by the Owner writes one adjustment of -3 with
-- before 10 / after 7; a sale through the ledger writes its own row and no direct_edit row; get_product_movements for
-- a product with N movements returns total N, pages of the asked size, no emails; unit_cost NULL for a member without
-- "See cost prices"; another business: "Product not found".
-- ─────────────────────────────────────────────────────────────────────────────

CREATE INDEX IF NOT EXISTS stock_movements_product_time
  ON public.stock_movements (business_id, product_id, created_at DESC, id DESC);

-- ── 1. Journal direct stock edits ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.stock_direct_edit_movement(p_business uuid, p_product uuid, p_before integer, p_after integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- Only from the trigger below: never as an API call (that would let anyone write a ledger row).
  IF pg_trigger_depth() = 0 THEN
    RAISE EXCEPTION 'stock_direct_edit_movement runs only from the products trigger' USING ERRCODE = '42501';
  END IF;
  IF p_after IS NOT DISTINCT FROM p_before THEN RETURN; END IF;
  -- The row must really hold the new figure (the trigger passes NEW.stock).
  PERFORM 1 FROM public.products WHERE id = p_product AND business_id = p_business AND stock IS NOT DISTINCT FROM p_after;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.stock_movements (business_id, product_id, movement_type, quantity, qty_before, qty_after,
                                      source_type, source_id, reason, actor_id, moved_by)
  VALUES (p_business, p_product, 'adjustment', coalesce(p_after, 0) - coalesce(p_before, 0), coalesce(p_before, 0),
          coalesce(p_after, 0), 'direct_edit', p_product::text,
          'Stock figure edited directly (Inventory edit or import)', auth.uid(), auth.email());
END $$;
REVOKE ALL ON FUNCTION public.stock_direct_edit_movement(uuid, uuid, integer, integer) FROM PUBLIC, anon;
-- The API roles need EXECUTE because the trigger runs as them; the depth check above is what stops a direct call.
GRANT EXECUTE ON FUNCTION public.stock_direct_edit_movement(uuid, uuid, integer, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.journal_direct_stock_edit() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NULL; END IF;          -- functions journal themselves
  IF coalesce(current_setting('carehub.stock_authority', true), '') = 'on' THEN RETURN NULL; END IF;  -- the ledger
  IF NEW.business_id IS NULL OR coalesce(NEW.category, '') = 'Services' THEN RETURN NULL; END IF;
  IF NEW.stock IS NOT DISTINCT FROM OLD.stock THEN RETURN NULL; END IF;
  PERFORM public.stock_direct_edit_movement(NEW.business_id, NEW.id, OLD.stock, NEW.stock);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.journal_direct_stock_edit() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS journal_direct_stock_edit ON public.products;
CREATE TRIGGER journal_direct_stock_edit AFTER UPDATE OF stock ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.journal_direct_stock_edit();

-- ── 2. A product's movements, a page at a time ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_product_movements(
  p_business_id uuid, p_product_id uuid,
  p_from timestamptz DEFAULT NULL, p_to timestamptz DEFAULT NULL,
  p_types text[] DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cost   boolean;
  v_limit  integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_total  bigint;
  v_rows   jsonb;
  v_uuid   constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF p_business_id IS NULL OR p_business_id NOT IN (SELECT public.current_business_ids())
     OR NOT EXISTS (SELECT 1 FROM public.products WHERE id = p_product_id AND business_id = p_business_id) THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_to <= p_from THEN
    RAISE EXCEPTION 'The end of the period must be after its start' USING ERRCODE = '22023';
  END IF;
  v_cost := coalesce(public.can_view_cost_price(p_business_id), false);

  SELECT count(*) INTO v_total FROM public.stock_movements m
   WHERE m.business_id = p_business_id AND m.product_id = p_product_id
     AND (p_from IS NULL OR m.created_at >= p_from) AND (p_to IS NULL OR m.created_at < p_to)
     AND (p_types IS NULL OR cardinality(p_types) = 0 OR m.movement_type = ANY (p_types));

  SELECT coalesce(jsonb_agg(r ORDER BY r.created_at DESC, r.id DESC), '[]'::jsonb) INTO v_rows FROM (
    SELECT m.id, m.created_at, m.movement_type AS type, m.quantity,
           greatest(m.quantity, 0) AS qty_in, greatest(-m.quantity, 0) AS qty_out,
           m.qty_before, m.qty_after AS balance_after, m.batch_id, sb.batch_number,
           m.source_type, m.reason AS notes,
           b.name AS branch,
           CASE
             WHEN s.id IS NOT NULL THEN 'Sale ' || coalesce(s.txn_no, '')
             WHEN pu.id IS NOT NULL THEN 'Purchase' || coalesce(' · ' || nullif(btrim(pu.supplier_name), ''), '')
             WHEN m.source_type = 'direct_edit' THEN 'Inventory edit'
             WHEN m.source_type IS NOT NULL THEN initcap(replace(m.source_type, '_', ' '))
             ELSE initcap(replace(m.movement_type, '_', ' '))
           END AS reference,
           s.id AS sale_id, pu.id AS purchase_id,
           coalesce(st.full_name,
                    CASE WHEN ow.id IS NOT NULL THEN coalesce(nullif(btrim(ow.owner_name), ''), 'Owner') END,
                    CASE WHEN m.moved_by IS NOT NULL AND position('@' IN m.moved_by) = 0 THEN m.moved_by END,
                    CASE WHEN m.moved_by IS NOT NULL OR m.actor_id IS NOT NULL THEN 'Former staff member' END) AS staff,
           CASE WHEN NOT v_cost THEN NULL
                WHEN s.id IS NOT NULL AND m.movement_type IN ('sale', 'sale_reversal', 'return_restock') THEN
                  (SELECT CASE WHEN (sc.line_costs ->> p_product_id::text) ~ '^[0-9]+(\.[0-9]+)?$'
                               THEN round((sc.line_costs ->> p_product_id::text)::numeric, 2) END
                     FROM public.sale_costs sc WHERE sc.sale_id = s.id)
                WHEN pu.id IS NOT NULL AND m.movement_type = 'purchase_receipt' AND jsonb_typeof(pu.items) = 'array' THEN
                  (SELECT round(max((e ->> 'cost')::numeric), 2) FROM jsonb_array_elements(pu.items) e
                    WHERE coalesce(e ->> 'product_id', e ->> 'id') = p_product_id::text
                      AND coalesce(e ->> 'cost', '') ~ '^[0-9]+(\.[0-9]+)?$')
           END AS unit_cost
      FROM public.stock_movements m
      LEFT JOIN public.businesses b ON b.id = m.business_id
      LEFT JOIN public.stock_batches sb ON sb.id = m.batch_id
      LEFT JOIN public.sales s ON m.source_id ~* v_uuid AND s.id = m.source_id::uuid AND s.business_id = m.business_id
      LEFT JOIN public.purchases pu ON s.id IS NULL AND m.source_id ~* v_uuid AND pu.id = m.source_id::uuid AND pu.business_id = m.business_id
      LEFT JOIN LATERAL (SELECT nullif(btrim(x.full_name), '') AS full_name FROM public.staff x
                          WHERE x.business_id = m.business_id
                            AND ((m.actor_id IS NOT NULL AND x.auth_user_id = m.actor_id)
                                 OR (m.moved_by IS NOT NULL AND lower(x.email) = lower(m.moved_by)))
                          ORDER BY (x.auth_user_id = m.actor_id) DESC NULLS LAST LIMIT 1) st ON true
      LEFT JOIN LATERAL (SELECT o.id, o.owner_name FROM public.businesses o
                          WHERE o.id = m.business_id AND m.moved_by IS NOT NULL AND lower(o.email) = lower(m.moved_by)) ow ON true
     WHERE m.business_id = p_business_id AND m.product_id = p_product_id
       AND (p_from IS NULL OR m.created_at >= p_from) AND (p_to IS NULL OR m.created_at < p_to)
       AND (p_types IS NULL OR cardinality(p_types) = 0 OR m.movement_type = ANY (p_types))
     ORDER BY m.created_at DESC, m.id DESC
     LIMIT v_limit OFFSET v_offset
  ) r;

  RETURN jsonb_build_object('rows', v_rows, 'total', v_total, 'limit', v_limit, 'offset', v_offset,
                            'cost_visible', v_cost);
END $$;
REVOKE ALL ON FUNCTION public.get_product_movements(uuid, uuid, timestamptz, timestamptz, text[], integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_product_movements(uuid, uuid, timestamptz, timestamptz, text[], integer, integer) TO authenticated;

-- ── 3. The period in figures ─────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_product_movement_summary(
  p_business_id uuid, p_product_id uuid, p_from timestamptz DEFAULT NULL, p_to timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_prod     record;
  v_t        record;
  v_open     integer;
  v_close    integer;
  v_first    timestamptz;
  v_damaged  integer := 0;
  v_expired  integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  SELECT id, name, stock, category, tracking_mode INTO v_prod FROM public.products
   WHERE id = p_product_id AND business_id = p_business_id;
  IF p_business_id IS NULL OR p_business_id NOT IN (SELECT public.current_business_ids()) OR v_prod.id IS NULL THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_to <= p_from THEN
    RAISE EXCEPTION 'The end of the period must be after its start' USING ERRCODE = '22023';
  END IF;

  SELECT
    count(*) AS n,
    coalesce(sum(quantity) FILTER (WHERE movement_type IN ('purchase_receipt', 'opening')), 0) AS received,
    coalesce(-sum(quantity) FILTER (WHERE movement_type IN ('sale', 'sale_reversal')), 0) AS sold,
    coalesce(sum(quantity) FILTER (WHERE movement_type = 'return_restock'), 0) AS returned,
    coalesce(sum(quantity) FILTER (WHERE movement_type IN ('adjustment', 'correction', 'tracking_change')), 0) AS adjustments,
    coalesce(-sum(quantity) FILTER (WHERE movement_type IN ('write_off', 'return_writeoff')), 0) AS written_off,
    coalesce(sum(quantity) FILTER (WHERE movement_type = 'transfer' AND quantity > 0), 0) AS transfer_in,
    coalesce(-sum(quantity) FILTER (WHERE movement_type = 'transfer' AND quantity < 0), 0) AS transfer_out,
    coalesce(-sum(quantity) FILTER (WHERE movement_type = 'dispense'), 0) AS dispensed,
    coalesce(sum(quantity), 0) AS net
    INTO v_t
    FROM public.stock_movements
   WHERE business_id = p_business_id AND product_id = p_product_id
     AND (p_from IS NULL OR created_at >= p_from) AND (p_to IS NULL OR created_at < p_to);

  -- Stock at the edges of the period, from the ledger only.
  SELECT qty_before INTO v_open FROM public.stock_movements
   WHERE business_id = p_business_id AND product_id = p_product_id AND qty_before IS NOT NULL
     AND (p_from IS NULL OR created_at >= p_from) AND (p_to IS NULL OR created_at < p_to)
   ORDER BY created_at, id LIMIT 1;
  SELECT qty_after INTO v_close FROM public.stock_movements
   WHERE business_id = p_business_id AND product_id = p_product_id AND qty_after IS NOT NULL
     AND (p_from IS NULL OR created_at >= p_from) AND (p_to IS NULL OR created_at < p_to)
   ORDER BY created_at DESC, id DESC LIMIT 1;
  SELECT min(created_at) INTO v_first FROM public.stock_movements WHERE business_id = p_business_id AND product_id = p_product_id;

  IF to_regclass('public.sale_return_lines') IS NOT NULL THEN
    EXECUTE $q$
      SELECT coalesce(sum(qty) FILTER (WHERE condition = 'damaged'), 0)::int, coalesce(sum(qty) FILTER (WHERE condition = 'expired'), 0)::int
        FROM public.sale_return_lines
       WHERE business_id = $1 AND product_id = $2 AND disposition = 'written_off'
         AND ($3::timestamptz IS NULL OR created_at >= $3) AND ($4::timestamptz IS NULL OR created_at < $4)$q$
      INTO v_damaged, v_expired USING p_business_id, p_product_id, p_from, p_to;
  END IF;

  RETURN jsonb_build_object(
    'product_id', v_prod.id, 'name', v_prod.name, 'current_stock', v_prod.stock, 'is_service', coalesce(v_prod.category, '') = 'Services',
    'tracking_mode', v_prod.tracking_mode,
    'opening_stock', v_open, 'closing_stock', v_close,
    'movement_count', v_t.n, 'received', v_t.received, 'sold', v_t.sold, 'returned', v_t.returned,
    'adjustments', v_t.adjustments, 'written_off', v_t.written_off, 'transfer_in', v_t.transfer_in,
    'transfer_out', v_t.transfer_out, 'dispensed', v_t.dispensed, 'net_change', v_t.net,
    'other', v_t.net - (v_t.received - v_t.sold + v_t.returned + v_t.adjustments - v_t.written_off
                        + v_t.transfer_in - v_t.transfer_out - v_t.dispensed),
    'returned_damaged', v_damaged, 'returned_expired', v_expired,
    'first_movement_at', v_first);
END $$;
REVOKE ALL ON FUNCTION public.get_product_movement_summary(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_product_movement_summary(uuid, uuid, timestamptz, timestamptz) TO authenticated;
