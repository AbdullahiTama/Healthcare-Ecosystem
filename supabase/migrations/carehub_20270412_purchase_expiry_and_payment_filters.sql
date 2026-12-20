-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270412_purchase_expiry_and_payment_filters
-- Three outstanding issues reported by the business (2026-12-20 reminder):
--   1. Expiry dates entered on a purchase did not reach Inventory.
--   2. Purchases had no Paid / Unpaid / Partially paid filter.
--   3. The Debts date filter used the date a debt was recorded, not the date it was paid.
-- Docs:  docs/architecture/Purchase-Expiry-and-Payment-Filters.md
-- Tests: apps/carefind/src/test/purchases/purchaseExpiryPaymentFilters.db.test.js (PGlite)
--
-- Status: APPLIED 2026-12-20 (version 20261220095022), owner's go-ahead. Applied text md5 3925e657b8feb2ca1dd3b418e3a3a063
--   (this file before this status block; the header comments were left out of the applied text). Tested first on
--   PGlite (13/13). Before applying: get_purchases_page / get_purchase_totals live bodies matched (fa7b0870…, 6e0cba4c…),
--   none of the new functions existed, 130 products had a purchase-batch expiry but none on the product.
--   After: one of each function; get_purchases_page, get_purchase_totals, get_debt_payment_dates executable by
--   authenticated and service_role only; the two trigger functions by no API role; both triggers present.
--   purchase_payment_status is executable by anon too (Supabase's default grant on new functions; it is a pure
--   function of its arguments and reads no table). Backfill: products with an expiry 3,453 -> 3,581 (128 filled); 2
--   products remain whose batches never came from a purchase receipt (outside this rule, by design).
--   Probes as the owner of the business with most purchases, each in a rolled-back transaction:
--     get_purchases_page: 105 in all = 88 paid + 3 partial + 14 unpaid; get_purchase_totals partial = 3 purchases;
--     get_debt_payment_dates: 657 debts with a date = the 657 debts of that business with amount_paid > 0; other
--       businesses' ids: 0 rows (RLS);
--     receive_stock on a product with stock (expiry 2028-03-08): a batch expiring sooner set it to that date; a later
--       batch then left it. Afterwards 0 probe movements and 0 probe batches.
-- Requires (all applied live, checked 2026-12-20): stock_movements with qty_before (carehub_20261140 / 20261223),
--   stock_batches, purchase_effective_date (carehub_20261229), get_purchases_page as in carehub_20261229 and
--   get_purchase_totals as in carehub_20270131 (live bodies md5 fa7b0870… and 6e0cba4c…, identical to those files),
--   debt_payments (carehub_20270117), purchase_payments (carehub_20261212), sale_payments (carehub_20261210).
--   Independent of carehub_20270410 / 20270411 (not applied): it works with or without them, in either order.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY (verified against the code and the live database, 2026-12-20, read-only)
-- 1. Inventory shows products.expiry_date (the Expiry column, the expiry alerts and reports). A purchase line's expiry
--    is written only to its stock_batches row (receive_stock, record_purchase, sync_purchase_inventory, edit_purchase);
--    nothing copies it to the product. Live: 343 products have a purchase batch with an expiry; 130 of them have no
--    expiry on the product at all.
-- 2. The Purchases list is paged by the database (get_purchases_page), so a payment filter must be applied there, and
--    in get_purchase_totals so the figures above the list describe the same purchases.
-- 3. A debt's payments are kept in the ledger of what it came from: debt_payments (recorded by hand or imported),
--    purchase_payments (a purchase's debt, matched by debts.source_ref = purchase id) and sale_payments (a credit
--    sale's debt, matched by the sale's txn_no). The debts row itself has no payment date. Live: every debt with
--    amount_paid > 0 has at least one ledger row (0 manual, 0 purchase, 0 credit-sale debts without one).
--
-- WHAT
-- 1. Expiry from a purchase reaches the product, in the same transaction as the receipt, whichever path received it:
--    an AFTER INSERT trigger on stock_movements, for a purchase_receipt movement with a batch that has an expiry:
--      * the product has no expiry, or had no stock before this receipt (qty_before <= 0): the batch's expiry;
--      * otherwise the EARLIER of the two: stock on hand that expires first stays visible (a later batch never hides
--        it). A product whose old stock is sold out takes the new date at its next receipt.
--    Services are skipped. An AFTER UPDATE OF expiry_date trigger on stock_batches carries a correction made in
--    Edit Purchase to the product, when the product still shows the batch's old date.
--    Backfill: products with NO expiry that have a purchase batch with one get the expiry of their most recent such
--    receipt. Products that already have an expiry (set by hand or by a stock count) are not changed.
-- 2. purchase_payment_status(balance, amount_paid, status): 'paid' | 'partial' | 'unpaid', the same rule the app shows
--    (SupplierPayments.purchaseStatus). get_purchases_page and get_purchase_totals gain p_payment_status (NULL or ''
--    = every purchase). Old clients that do not send it are answered exactly as before.
-- 3. get_debt_payment_dates(p_business_ids uuid[]): for each debt with at least one payment, the latest payment date
--    (last_paid_on), the first (first_paid_on) and the number of payments. Payments are money received or paid:
--    refunds and purchase-payment corrections are not payments. Dates: paid_on for debt and purchase payments (the
--    date entered), the Lagos calendar day of received_at for sale payments.
--
-- SECURITY
-- * get_debt_payment_dates is SECURITY INVOKER: RLS on debts, sales and the three payment ledgers decides what is
--   returned (a member reads their own business's rows; another business's ids return nothing). EXECUTE for
--   authenticated and service_role only.
-- * get_purchases_page / get_purchase_totals keep their SECURITY DEFINER membership check and grants.
-- * The two trigger functions are SECURITY DEFINER with a pinned search_path and not executable by any API role. They
--   change only products.expiry_date of the product the movement or batch belongs to, in the same business. Members
--   could already change that column (Inventory ▸ Edit); no price, cost or stock column is touched, so the price and
--   stock guards are unaffected. A failure inside them is reported as a warning and never blocks the stock write.
--
-- ROLLBACK
--   DROP TRIGGER stock_movements_purchase_expiry ON public.stock_movements;
--   DROP TRIGGER stock_batches_expiry_correction ON public.stock_batches;
--   DROP FUNCTION public.sync_product_expiry_from_receipt(), public.sync_product_expiry_from_batch_edit(),
--     public.get_debt_payment_dates(uuid[]);
--   DROP FUNCTION public.get_purchases_page(uuid, text, text, text, integer, integer, date, date, text, text);
--   DROP FUNCTION public.get_purchase_totals(uuid, date, date, text, text, text);
--   then re-run section 9 of carehub_20261229_purchase_editing_and_analytics.sql (get_purchases_page) and the
--   get_purchase_totals block of carehub_20270131_purchase_totals_reconcile.sql, with their grants;
--   DROP FUNCTION public.purchase_payment_status(numeric, numeric, text).
--   Expiry dates set by the backfill or the trigger stay (they are the dates entered on purchases).
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Expiry from purchases reaches Inventory ────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.sync_product_expiry_from_receipt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_expiry date;
BEGIN
  -- Everything sits inside one guard: nothing here may ever block the stock write that fired it.
  BEGIN
    IF NEW.movement_type IS DISTINCT FROM 'purchase_receipt' OR NEW.batch_id IS NULL OR coalesce(NEW.quantity, 0) <= 0 THEN
      RETURN NULL;
    END IF;
    SELECT b.expiry_date INTO v_expiry FROM public.stock_batches b
     WHERE b.id = NEW.batch_id AND b.product_id = NEW.product_id;
    IF v_expiry IS NULL THEN
      RETURN NULL;
    END IF;
    UPDATE public.products p
       SET expiry_date = CASE WHEN p.expiry_date IS NULL OR coalesce(NEW.qty_before, 0) <= 0 THEN v_expiry
                              ELSE least(p.expiry_date, v_expiry) END
     WHERE p.id = NEW.product_id AND p.business_id = NEW.business_id
       AND coalesce(p.category, '') <> 'Services'
       AND p.expiry_date IS DISTINCT FROM (CASE WHEN p.expiry_date IS NULL OR coalesce(NEW.qty_before, 0) <= 0 THEN v_expiry
                                                ELSE least(p.expiry_date, v_expiry) END);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'product expiry not updated from purchase receipt %: %', NEW.id, sqlerrm;
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.sync_product_expiry_from_receipt() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.sync_product_expiry_from_receipt() IS
  'Trigger: a purchase receipt with a batch expiry sets the product''s expiry_date (the batch''s date when the product '
  'had none or no stock before; otherwise the earlier date). carehub_20270412.';

DROP TRIGGER IF EXISTS stock_movements_purchase_expiry ON public.stock_movements;
CREATE TRIGGER stock_movements_purchase_expiry AFTER INSERT ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.sync_product_expiry_from_receipt();

-- A batch's expiry corrected later (Edit Purchase): the product follows when it still shows the old date.
CREATE OR REPLACE FUNCTION public.sync_product_expiry_from_batch_edit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  BEGIN
    IF NEW.expiry_date IS NULL OR OLD.expiry_date IS NULL OR NEW.expiry_date = OLD.expiry_date THEN
      RETURN NULL;
    END IF;
    UPDATE public.products p SET expiry_date = NEW.expiry_date
     WHERE p.id = NEW.product_id AND p.business_id = NEW.business_id
       AND coalesce(p.category, '') <> 'Services'
       AND p.expiry_date = OLD.expiry_date;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'product expiry not updated from batch %: %', NEW.id, sqlerrm;
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.sync_product_expiry_from_batch_edit() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.sync_product_expiry_from_batch_edit() IS
  'Trigger: a batch expiry corrected (Edit Purchase) is carried to the product when the product shows the old date. '
  'carehub_20270412.';

DROP TRIGGER IF EXISTS stock_batches_expiry_correction ON public.stock_batches;
CREATE TRIGGER stock_batches_expiry_correction AFTER UPDATE OF expiry_date ON public.stock_batches
  FOR EACH ROW EXECUTE FUNCTION public.sync_product_expiry_from_batch_edit();

-- Backfill: only products with NO expiry, from their most recent purchase receipt whose batch has one. Idempotent.
UPDATE public.products p
   SET expiry_date = last_receipt.expiry_date
  FROM (
    SELECT DISTINCT ON (m.product_id) m.product_id, m.business_id, b.expiry_date
      FROM public.stock_movements m
      JOIN public.stock_batches b ON b.id = m.batch_id AND b.product_id = m.product_id
     WHERE m.movement_type = 'purchase_receipt' AND m.quantity > 0 AND b.expiry_date IS NOT NULL
     ORDER BY m.product_id, m.created_at DESC, m.id DESC
  ) last_receipt
 WHERE p.id = last_receipt.product_id AND p.business_id = last_receipt.business_id
   AND p.expiry_date IS NULL AND coalesce(p.category, '') <> 'Services';

-- ── 2. Purchases: payment status filter ───────────────────────────────────────────────────────────────────────
-- The rule the app shows (SupplierPayments.purchaseStatus): nothing left (or closed as paid) = paid; something paid
-- (or marked partial) = partial; else unpaid.
CREATE OR REPLACE FUNCTION public.purchase_payment_status(p_balance numeric, p_amount_paid numeric, p_status text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN coalesce(p_balance, 0) <= 0 OR p_status = 'paid' THEN 'paid'
              WHEN coalesce(p_amount_paid, 0) > 0 OR p_status = 'partial' THEN 'partial'
              ELSE 'unpaid' END
$$;
GRANT EXECUTE ON FUNCTION public.purchase_payment_status(numeric, numeric, text) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.get_purchases_page(uuid, text, text, text, integer, integer, date, date, text);
CREATE OR REPLACE FUNCTION public.get_purchases_page(
  p_business_id uuid, p_search text DEFAULT NULL, p_month text DEFAULT NULL, p_year text DEFAULT NULL,
  p_offset integer DEFAULT 0, p_limit integer DEFAULT 50,
  p_from date DEFAULT NULL, p_to date DEFAULT NULL, p_supplier_key text DEFAULT NULL, p_payment_status text DEFAULT NULL)
RETURNS TABLE (id uuid, supplier_name text, product_name text, quantity integer, cost_price numeric, total_cost numeric,
               amount_paid numeric, balance numeric, supply_date text, due_date text, expiry text, batch text, status text,
               notes text, created_at timestamptz, edited_at timestamptz, edit_count integer, item_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NOT (auth.role() = 'service_role' OR public.is_platform_admin() OR p_business_id IN (SELECT public.current_business_ids())) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  IF nullif(p_payment_status, '') IS NOT NULL AND p_payment_status NOT IN ('paid', 'partial', 'unpaid') THEN
    RAISE EXCEPTION 'Unknown payment status %', p_payment_status USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT p.id, p.supplier_name, p.product_name, p.quantity, p.cost_price, p.total_cost, p.amount_paid, p.balance,
         p.supply_date, p.due_date, p.expiry::text, p.batch, p.status, p.notes, (p.created_at AT TIME ZONE 'UTC')::timestamptz,
         p.edited_at, coalesce(p.edit_count, 0),
         CASE WHEN jsonb_typeof(p.items) = 'array' THEN jsonb_array_length(p.items) ELSE 0 END
    FROM public.purchases p
   WHERE p.business_id = p_business_id
     AND (p_search IS NULL OR p_search = '' OR p.supplier_name ILIKE '%' || p_search || '%' OR p.product_name ILIKE '%' || p_search || '%')
     AND (p_month IS NULL OR p_month = '' OR p.created_at >= (p_month || '-01')::date)
     AND (p_month IS NULL OR p_month = '' OR p.created_at < ((p_month || '-01')::date + interval '1 month'))
     AND (p_year IS NULL OR p_year = '' OR p.created_at >= (p_year || '-01-01')::date)
     AND (p_year IS NULL OR p_year = '' OR p.created_at < ((p_year || '-01-01')::date + interval '1 year'))
     AND (p_from IS NULL OR public.purchase_effective_date(p.supply_date, p.created_at) >= p_from)
     AND (p_to IS NULL OR public.purchase_effective_date(p.supply_date, p.created_at) <= p_to)
     AND (nullif(btrim(coalesce(p_supplier_key, '')), '') IS NULL OR lower(btrim(p.supplier_name)) = lower(btrim(p_supplier_key)))
     AND (nullif(p_payment_status, '') IS NULL OR public.purchase_payment_status(p.balance, p.amount_paid, p.status) = p_payment_status)
   ORDER BY public.purchase_effective_date(p.supply_date, p.created_at) DESC, p.created_at DESC, p.id
  OFFSET p_offset LIMIT p_limit;
END $$;

DROP FUNCTION IF EXISTS public.get_purchase_totals(uuid, date, date, text, text);
CREATE OR REPLACE FUNCTION public.get_purchase_totals(
  p_business_id uuid, p_from date DEFAULT NULL, p_to date DEFAULT NULL, p_supplier_key text DEFAULT NULL,
  p_search text DEFAULT NULL, p_payment_status text DEFAULT NULL)
RETURNS TABLE (purchase_count bigint, total_paid numeric, total_owed numeric, total_amount numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NOT (auth.role() = 'service_role' OR public.is_platform_admin() OR p_business_id IN (SELECT public.current_business_ids())) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  IF nullif(p_payment_status, '') IS NOT NULL AND p_payment_status NOT IN ('paid', 'partial', 'unpaid') THEN
    RAISE EXCEPTION 'Unknown payment status %', p_payment_status USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT count(*)::bigint,
         coalesce(sum(p.amount_paid), 0)::numeric,
         coalesce(sum(greatest(coalesce(p.balance, 0), 0)), 0)::numeric,
         coalesce(sum(p.total_cost), 0)::numeric
    FROM public.purchases p
   WHERE p.business_id = p_business_id
     -- The same selection as get_purchases_page.
     AND (p_search IS NULL OR p_search = '' OR p.supplier_name ILIKE '%' || p_search || '%' OR p.product_name ILIKE '%' || p_search || '%')
     AND (p_from IS NULL OR public.purchase_effective_date(p.supply_date, p.created_at) >= p_from)
     AND (p_to IS NULL OR public.purchase_effective_date(p.supply_date, p.created_at) <= p_to)
     AND (nullif(btrim(coalesce(p_supplier_key, '')), '') IS NULL OR lower(btrim(p.supplier_name)) = lower(btrim(p_supplier_key)))
     AND (nullif(p_payment_status, '') IS NULL OR public.purchase_payment_status(p.balance, p.amount_paid, p.status) = p_payment_status);
END $$;

REVOKE ALL ON FUNCTION public.get_purchases_page(uuid, text, text, text, integer, integer, date, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_purchases_page(uuid, text, text, text, integer, integer, date, date, text, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_purchase_totals(uuid, date, date, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_purchase_totals(uuid, date, date, text, text, text) TO authenticated, service_role;

-- ── 3. Debts: when each debt was paid ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_debt_payment_dates(p_business_ids uuid[])
RETURNS TABLE (debt_id uuid, last_paid_on date, first_paid_on date, payment_count integer)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
  WITH d AS (
    SELECT x.id, x.business_id, x.source, x.source_ref
      FROM public.debts x
     WHERE x.business_id = ANY (p_business_ids)
  ),
  pays AS (
    -- Hand-recorded and imported debts (and any debt_payments row of another debt).
    SELECT dp.debt_id, dp.paid_on
      FROM public.debt_payments dp JOIN d ON d.id = dp.debt_id
     WHERE dp.amount > 0
    UNION ALL
    -- A purchase's debt: the purchase's payments (corrections are not payments).
    SELECT d.id, pp.paid_on
      FROM d JOIN public.purchase_payments pp
        ON d.source = 'purchase' AND pp.business_id = d.business_id AND pp.purchase_id::text = d.source_ref
     WHERE pp.amount > 0 AND pp.kind <> 'correction'
    UNION ALL
    -- A credit sale's debt: the sale's payments at the till or collected later (refunds are not payments).
    SELECT d.id, (sp.received_at AT TIME ZONE 'Africa/Lagos')::date
      FROM d
      JOIN LATERAL (
        SELECT s.id FROM public.sales s
         WHERE d.source = 'credit_sale' AND s.business_id = d.business_id AND s.txn_no = d.source_ref
         ORDER BY s.created_at DESC LIMIT 1) s ON true
      JOIN public.sale_payments sp ON sp.sale_id = s.id
     WHERE sp.amount > 0 AND sp.kind IN ('sale', 'collection')
  )
  SELECT pays.debt_id, max(pays.paid_on), min(pays.paid_on), count(*)::int
    FROM pays
   WHERE pays.paid_on IS NOT NULL
   GROUP BY pays.debt_id
$$;
REVOKE ALL ON FUNCTION public.get_debt_payment_dates(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_debt_payment_dates(uuid[]) TO authenticated, service_role;
COMMENT ON FUNCTION public.get_debt_payment_dates(uuid[]) IS
  'For each debt with a payment: the latest and first payment dates and the number of payments, from the ledger the '
  'debt belongs to (debt_payments, purchase_payments, sale_payments). SECURITY INVOKER: RLS decides. carehub_20270412.';

-- ─────────────────────────────────────────────────────────────────────────────
-- VERIFY (read-only, after apply)
-- ─────────────────────────────────────────────────────────────────────────────
-- SELECT proname, prosecdef, proconfig, proacl::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--  WHERE n.nspname = 'public' AND proname IN ('get_purchases_page', 'get_purchase_totals', 'get_debt_payment_dates',
--        'purchase_payment_status', 'sync_product_expiry_from_receipt', 'sync_product_expiry_from_batch_edit');
-- Expect one of each; no anon / PUBLIC execute; the two trigger functions executable by no API role.
-- SELECT count(DISTINCT b.product_id) FILTER (WHERE pr.expiry_date IS NULL)
--   FROM stock_batches b JOIN products pr ON pr.id = b.product_id
--  WHERE b.expiry_date IS NOT NULL AND coalesce(pr.category, '') <> 'Services';
-- Expect 0 (was 130 on 2026-12-20).
