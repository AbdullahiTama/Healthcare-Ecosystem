-- ============================================================================
-- The cost of each product at the moment it was sold, recorded by the database, for Total Profit
-- (owner review 2026-12-01, item 5; CODE_AUDIT A69)
-- Docs: docs/architecture/Total-Profit.md
--
-- STATUS: APPLIED 2026-12-01 as version 20261201230457, at the owner's request. Tested on PGlite
--   (apps/carefind/src/test/sale-costs/saleCosts.db.test.js) against the live shapes read 2026-12-01. Probed live before
--   (rolled back) and after (rolled back): 5,755 sales, 5,752 costed by the backfill (3 have no product lines), 5,727 with
--   at least one cost, 1,356 product entries estimated from today's cost; a sale inserted as the app writes it (items as
--   a JSON string, no line cost) was written, costed at its product's cost and posted to the payments ledger; the owner
--   reads the costs and cannot change them; a staff member without "See cost prices" reads 0; anon refused. Live line
--   costs were all numeric or absent (9,829 / 1,318). Security advisor: nothing for sale_costs, sale_lines or the
--   trigger function (not executable by API roles).
--
-- PROBLEM (read live 2026-12-01)
-- -------
-- Financial Reports had no sales profit. Its only profit figure, Net profit, was revenue - expenses - purchases, so
-- stock bought in a month counted as a loss in that month whether or not it sold. Profit needs the cost of what was
-- sold, at the time it was sold, and nothing records it: stock_movements has no cost, and sales.items has a
-- cost_price only because the browser copies the product into the cart. Since carehub_20270203 (2026-11-30) staff
-- without "See cost prices" no longer receive costs, so their sale lines have none: 37% of December's lines so far.
-- A cost written by the browser is also whatever the browser sends.
--
-- FIX (additive; nothing existing changes)
-- ---
-- * sale_costs (sale_id, business_id, sale_created_at, line_costs, estimated_ids): line_costs is
--   { "<product id>": unit cost } for the products on the sale.
-- * sales_stamp_costs, AFTER INSERT OR UPDATE OF items ON sales: records products.cost_price for each product on the
--   sale that has no cost recorded yet. An edit keeps the costs already recorded (a product's cost when it was sold
--   does not change when the sale is corrected later) and records the cost of products added by the edit.
--   SECURITY DEFINER (it reads products.cost_price, closed to API roles). It never blocks a sale: any error becomes a
--   WARNING and the sale is written as before.
-- * Backfill for existing sales: the line's own cost_price when it has one (captured at the sale), otherwise the
--   product's current cost, listed in estimated_ids so reports can say so.
--
-- SECURITY IMPLICATIONS
-- ---------------------
-- sale_costs is a cost record: readable only by those who may see cost prices (can_view_cost_price: the Owner, staff
-- whose role allows it), written only by the trigger (no INSERT / UPDATE / DELETE for API roles). Nothing about
-- sales changes for anyone. Found while doing this, not changed here: sales.items carries the line's cost_price when
-- the person who rang the sale could see costs, and every member who can read sales can read it (CODE_AUDIT A69).
--
-- ROLLBACK
-- --------
-- DROP TRIGGER sales_stamp_costs ON public.sales; DROP FUNCTION public.sales_stamp_costs();
-- DROP FUNCTION public.sale_lines(jsonb); DROP TABLE public.sale_costs;
-- ============================================================================

BEGIN;

-- The sale's lines as a jsonb array: almost every live sale stores items as a JSON string holding the array.
CREATE OR REPLACE FUNCTION public.sale_lines(p_items jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE v jsonb := p_items;
BEGIN
  IF v IS NULL THEN RETURN '[]'::jsonb; END IF;
  IF jsonb_typeof(v) = 'string' THEN
    BEGIN v := (v #>> '{}')::jsonb; EXCEPTION WHEN others THEN RETURN '[]'::jsonb; END;
  END IF;
  RETURN CASE WHEN jsonb_typeof(v) = 'array' THEN v ELSE '[]'::jsonb END;
END $$;
COMMENT ON FUNCTION public.sale_lines(jsonb) IS 'sales.items as a jsonb array (live rows store a JSON string). carehub_20270226.';

CREATE TABLE IF NOT EXISTS public.sale_costs (
  sale_id uuid PRIMARY KEY REFERENCES public.sales(id) ON DELETE CASCADE,
  business_id uuid NOT NULL,
  sale_created_at timestamp without time zone,
  line_costs jsonb NOT NULL DEFAULT '{}'::jsonb,
  estimated_ids text[] NOT NULL DEFAULT '{}',
  stamped_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sale_costs_business_date_idx ON public.sale_costs (business_id, sale_created_at);
COMMENT ON TABLE public.sale_costs IS
  'Unit cost of each product on a sale when it was sold ({ product id: cost }), stamped by sales_stamp_costs; estimated_ids: backfilled from the current cost. Readable with can_view_cost_price only. carehub_20270226.';

ALTER TABLE public.sale_costs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sale_costs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.sale_costs TO authenticated;
GRANT ALL ON public.sale_costs TO service_role;
DROP POLICY IF EXISTS "sale_costs read: may see cost prices" ON public.sale_costs;
CREATE POLICY "sale_costs read: may see cost prices" ON public.sale_costs FOR SELECT TO authenticated
  USING (public.can_view_cost_price(business_id));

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
    -- The current cost of each product on the sale that has none recorded yet.
    SELECT coalesce(jsonb_object_agg(p.id::text, p.cost_price), '{}'::jsonb) INTO v_new
      FROM (SELECT DISTINCT l ->> 'id' AS pid FROM jsonb_array_elements(public.sale_lines(NEW.items)) l) x
      JOIN public.products p ON p.id::text = x.pid AND p.business_id = NEW.business_id
     WHERE p.cost_price IS NOT NULL AND p.cost_price > 0 AND NOT (v_have ? x.pid);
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
  'Records the cost of each product on a sale when it is sold or added by an edit; never blocks the sale. carehub_20270226.';
REVOKE ALL ON FUNCTION public.sales_stamp_costs() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sales_stamp_costs ON public.sales;
CREATE TRIGGER sales_stamp_costs AFTER INSERT OR UPDATE OF items ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.sales_stamp_costs();

-- ── Backfill: existing sales ────────────────────────────────────────────────────────────────────────────────
-- Per product on the sale: the line's own cost_price (captured when it was sold) when it has one, else the
-- product's current cost (listed in estimated_ids).
WITH lines AS (
  SELECT s.id AS sale_id, s.business_id, s.created_at, l ->> 'id' AS pid,
         -- Nested CASE, not AND: Postgres does not promise to test the pattern before the cast.
         CASE WHEN (l ->> 'cost_price') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$'
              THEN CASE WHEN (l ->> 'cost_price')::numeric > 0 THEN (l ->> 'cost_price')::numeric END END AS line_cost
    FROM public.sales s, jsonb_array_elements(public.sale_lines(s.items)) l
   WHERE s.business_id IS NOT NULL AND (l ->> 'id') IS NOT NULL
), per_product AS (
  SELECT ln.sale_id, ln.business_id, min(ln.created_at) AS created_at, ln.pid,
         max(ln.line_cost) AS line_cost,
         max(p.cost_price) FILTER (WHERE p.cost_price > 0) AS current_cost
    FROM lines ln
    LEFT JOIN public.products p ON p.id::text = ln.pid AND p.business_id = ln.business_id
   GROUP BY ln.sale_id, ln.business_id, ln.pid
)
INSERT INTO public.sale_costs (sale_id, business_id, sale_created_at, line_costs, estimated_ids)
SELECT sale_id, business_id, min(created_at),
       coalesce(jsonb_object_agg(pid, coalesce(line_cost, current_cost)) FILTER (WHERE coalesce(line_cost, current_cost) IS NOT NULL), '{}'::jsonb),
       coalesce(array_agg(pid) FILTER (WHERE line_cost IS NULL AND current_cost IS NOT NULL), '{}')
  FROM per_product
 GROUP BY sale_id, business_id
ON CONFLICT (sale_id) DO NOTHING;

COMMIT;
