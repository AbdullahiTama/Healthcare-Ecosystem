-- ============================================================================
-- Sale lines without cost prices: cost is no longer stored on sales.items or in new sale audit records
-- (CODE_AUDIT A69, found 2026-12-01 while building Total Profit)
-- Docs: docs/architecture/Total-Profit.md §4, docs/architecture/Cost-Price-Access.md
--
-- STATUS: APPLIED 2026-12-02 as version 20261202103901, with the owner's go-ahead. Tested on PGlite
--   (apps/carefind/src/test/sale-costs/saleLinesWithoutCost.db.test.js). Dry runs on live data (rolled back) before the
--   go-ahead and again just before applying: 5,118 of 5,799 sales carried costs, none after; sales, lines (11,220),
--   sum of price x qty, totals and held sales (20) identical; sale_costs byte-identical (checksum). Probed after
--   applying (rolled back): no sale carries a cost; a sale sent with cost_price is stored without it, as a JSON string,
--   costed in sale_costs and posted to the payments ledger; a new sale audit record is written without cost_price.
--
-- PROBLEM (read live 2026-12-02)
-- -------
-- A POS cart line is a copy of the product, so when the person ringing the sale could see costs, the line carried
-- cost_price into sales.items: 5,109 of 5,755 sales, 13 of them held. Every member of the business can read sales
-- (a cashier included), so the cost price closed to them on products (carehub_20270203, CODE_AUDIT A25) was readable
-- through the sales they make. The Owner's sale edits copy the lines into audit_log (sale.edited, before / after),
-- which every member can also read ("audit_log tenant visibility"): 5 of 8 such rows carry costs.
-- Since carehub_20270226 the cost when sold is recorded in sale_costs (readable only with can_view_cost_price), and its
-- backfill took each line's cost_price first, so the copies on the lines are no longer needed for anything.
--
-- FIX
-- ---
-- * jsonb_without_key(value, key): value with that key removed from every object, at any depth.
-- * sale_lines_without_cost(items): sales.items without cost_price on its lines, in the form it was stored (a JSON
--   string stays a string, an array an array; anything unreadable is returned as it was).
-- * sales_strip_line_costs, BEFORE INSERT OR UPDATE OF items ON sales: every write of a sale's lines loses cost_price,
--   whoever writes it (the POS, held sales, edit_sale, the consultation charge, older app versions, offline queues).
--   It runs after the guards (trigger names sort "guard_…", "sales_guard_…" first); nothing they check is changed.
-- * audit_log_strip_sale_costs, BEFORE INSERT ON audit_log: a sale's audit record (target_type 'sale') is written
--   without cost_price. Existing audit rows are not changed: audit_log is append-only by design (the 5 rows are listed
--   in CODE_AUDIT A69 for the owner).
-- * sales_stamp_costs: an update records costs only for products the update adds (it already never replaced a recorded
--   cost); with nothing to add it writes nothing. So the clean-up below changes no cost record.
-- * Clean-up: every stored sale's lines without cost_price. sale_costs keeps the cost when sold.
-- * End state asserted: no sale line has cost_price.
--
-- SECURITY IMPLICATIONS
-- ---------------------
-- Narrows access only: cost prices leave a table every member reads. No policy or grant changes. The functions are
-- SECURITY INVOKER except sales_stamp_costs (unchanged: DEFINER, reads products.cost_price); none is executable through
-- the API (trigger functions; the two jsonb helpers are pure and grant nothing).
--
-- ROLLBACK
-- --------
-- DROP TRIGGER sales_strip_line_costs ON public.sales; DROP FUNCTION public.sales_strip_line_costs();
-- DROP TRIGGER audit_log_strip_sale_costs ON public.audit_log; DROP FUNCTION public.audit_log_strip_sale_costs();
-- Re-create sales_stamp_costs from carehub_20270226. The removed copies are not restored (sale_costs holds the costs).
-- DROP FUNCTION public.sale_lines_without_cost(jsonb); DROP FUNCTION public.jsonb_without_key(jsonb, text);
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.jsonb_without_key(p_value jsonb, p_key text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE jsonb_typeof(p_value)
    WHEN 'object' THEN (SELECT coalesce(jsonb_object_agg(e.key, public.jsonb_without_key(e.value, p_key)), '{}'::jsonb)
                          FROM jsonb_each(p_value) e WHERE e.key <> p_key)
    WHEN 'array' THEN (SELECT coalesce(jsonb_agg(public.jsonb_without_key(e.value, p_key) ORDER BY e.ord), '[]'::jsonb)
                         FROM jsonb_array_elements(p_value) WITH ORDINALITY e(value, ord))
    ELSE p_value
  END
$$;
COMMENT ON FUNCTION public.jsonb_without_key(jsonb, text) IS 'The value with the key removed from every object, at any depth. carehub_20270227.';

CREATE OR REPLACE FUNCTION public.sale_lines_without_cost(p_items jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  IF p_items IS NULL THEN RETURN NULL; END IF;
  IF jsonb_typeof(p_items) = 'string' THEN
    BEGIN v := (p_items #>> '{}')::jsonb; EXCEPTION WHEN others THEN RETURN p_items; END;
    -- A string holding a string (some older rows): unwrap once more, and store it back the same way.
    IF jsonb_typeof(v) = 'string' THEN
      RETURN to_jsonb(public.sale_lines_without_cost(v)::text);
    END IF;
    IF position('cost_price' IN p_items #>> '{}') = 0 THEN RETURN p_items; END IF;
    RETURN to_jsonb(public.jsonb_without_key(v, 'cost_price')::text);
  END IF;
  RETURN public.jsonb_without_key(p_items, 'cost_price');
END $$;
COMMENT ON FUNCTION public.sale_lines_without_cost(jsonb) IS
  'sales.items without cost_price on its lines, in the form it was stored. carehub_20270227.';

CREATE OR REPLACE FUNCTION public.sales_strip_line_costs() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.items := public.sale_lines_without_cost(NEW.items);
  RETURN NEW;
END $$;
COMMENT ON FUNCTION public.sales_strip_line_costs() IS 'Sale lines are stored without cost_price (sale_costs holds the cost when sold). carehub_20270227.';
REVOKE ALL ON FUNCTION public.sales_strip_line_costs() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS sales_strip_line_costs ON public.sales;
CREATE TRIGGER sales_strip_line_costs BEFORE INSERT OR UPDATE OF items ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.sales_strip_line_costs();

CREATE OR REPLACE FUNCTION public.audit_log_strip_sale_costs() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.target_type = 'sale' AND NEW.metadata IS NOT NULL AND position('cost_price' IN NEW.metadata::text) > 0 THEN
    NEW.metadata := public.jsonb_without_key(NEW.metadata, 'cost_price');
  END IF;
  RETURN NEW;
END $$;
COMMENT ON FUNCTION public.audit_log_strip_sale_costs() IS 'Sale audit records are written without cost_price (every member reads audit_log). carehub_20270227.';
REVOKE ALL ON FUNCTION public.audit_log_strip_sale_costs() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS audit_log_strip_sale_costs ON public.audit_log;
CREATE TRIGGER audit_log_strip_sale_costs BEFORE INSERT ON public.audit_log
  FOR EACH ROW EXECUTE FUNCTION public.audit_log_strip_sale_costs();

-- The cost stamp, from carehub_20270226, now adding only products an update brings in.
CREATE OR REPLACE FUNCTION public.sales_stamp_costs() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_have jsonb;
  v_new jsonb;
BEGIN
  BEGIN
    IF NEW.business_id IS NULL THEN RETURN NULL; END IF;
    SELECT line_costs INTO v_have FROM public.sale_costs WHERE sale_id = NEW.id;
    v_have := coalesce(v_have, '{}'::jsonb);
    SELECT coalesce(jsonb_object_agg(p.id::text, p.cost_price), '{}'::jsonb) INTO v_new
      FROM (SELECT DISTINCT l ->> 'id' AS pid FROM jsonb_array_elements(public.sale_lines(NEW.items)) l) x
      JOIN public.products p ON p.id::text = x.pid AND p.business_id = NEW.business_id
     WHERE p.cost_price IS NOT NULL AND p.cost_price > 0 AND NOT (v_have ? x.pid)
       AND (TG_OP = 'INSERT'
            OR x.pid NOT IN (SELECT o ->> 'id' FROM jsonb_array_elements(public.sale_lines(OLD.items)) o WHERE o ->> 'id' IS NOT NULL));
    IF TG_OP = 'UPDATE' AND v_new = '{}'::jsonb THEN RETURN NULL; END IF;
    INSERT INTO public.sale_costs (sale_id, business_id, sale_created_at, line_costs)
    VALUES (NEW.id, NEW.business_id, NEW.created_at, v_have || v_new)
    ON CONFLICT (sale_id) DO UPDATE
      SET line_costs = public.sale_costs.line_costs || EXCLUDED.line_costs,
          sale_created_at = EXCLUDED.sale_created_at, stamped_at = now();
  EXCEPTION WHEN others THEN
    -- A cost record must never cost a sale.
    RAISE WARNING 'sales_stamp_costs: cost not recorded for sale % (%)', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $$;
COMMENT ON FUNCTION public.sales_stamp_costs() IS
  'Records the cost of each product on a sale when it is sold or added by an edit; never blocks the sale. carehub_20270226, carehub_20270227.';
REVOKE ALL ON FUNCTION public.sales_stamp_costs() FROM PUBLIC, anon, authenticated;

-- ── Clean-up: stored sales ──────────────────────────────────────────────────────────────────────────────────
UPDATE public.sales SET items = public.sale_lines_without_cost(items)
 WHERE position('cost_price' IN items::text) > 0;

DO $$
DECLARE n integer;
BEGIN
  -- Text, not a path: it also sees rows stored as a string holding a string. Fails closed.
  SELECT count(*) INTO n FROM public.sales s WHERE position('cost_price' IN s.items::text) > 0;
  IF n > 0 THEN
    RAISE EXCEPTION 'carehub_20270227: % sale(s) still carry cost_price on their lines', n;
  END IF;
END $$;

COMMIT;
