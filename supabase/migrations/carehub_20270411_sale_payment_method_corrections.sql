-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270411_sale_payment_method_corrections
-- Complete editing of a completed sale, including the payment method of each payment, without ever rewriting a
-- payment. Business feedback 2026-12 (Al-Jazeera Pharmacy and Cosmetics): a sale keyed as Cash that was paid by
-- transfer could not be put right, so Cash in hand, shift reconciliation and the by-method reports stayed wrong.
-- Docs:  docs/architecture/Sales-Corrections.md (the correction model), CAREHUB_SALES_PERMISSION_MODEL.md
-- Tests: scripts/db-tests/salePaymentCorrections.pglite.mjs (PGlite)
--
-- Status: APPLIED 2026-12-25 with the owner's approval (version 20261225093556). Do not re-run after carehub_20270429.
-- Requires (all applied live): sale_payments + pos_actor + close_pos_shift (carehub_20261210_pos_accounting),
--   sale_items_array (carehub_20261216), sale_apply_stock_delta (carehub_20261224_sale_stock_ledger), can_edit_prices
--   (carehub_20270221), can_correct_sales + edit_sale / delete_sale (carehub_20270318), refund conditions
--   (carehub_20270319). Patches staff_activity (carehub_20270108) and get_receivable_activity (carehub_20270320) only
--   where they exist. No dependency on carehub_20270410 (order only).
-- Regression: salesPermissions and refundConditions re-run with this migration applied on top pass unchanged.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * sale_payments is append-only (sale_payments_append_only): a payment is a fact about money that moved, so its
--   method could not be corrected at all. The only "fix" available was a fake refund plus a new payment, which
--   inflates refunds and moves money between days and shifts that never moved.
-- * edit_sale (carehub_20270318) changed products, discount and customer only, detached a linked customer whenever the
--   name was retyped, and could not change the notes.
--
-- THE CORRECTION MODEL
-- * sale_payment_method_corrections (new, append-only) holds one row per correction of one payment: the payment, the
--   sale, the allocation before and after ([{method, amount}], adding up to the payment's amount: one method, or a
--   split across Cash / Transfer / POS), a required reason, who (auth user, staff id and name, owner/staff), the
--   server time, the payment's shift and whether that shift was already closed, and the change it makes to that
--   shift's expected cash. seq numbers the corrections of one payment (unique per payment), so a payment can be
--   corrected again later and the latest correction is unambiguous.
-- * A payment's EFFECTIVE allocation is its latest correction's, else its own method and amount. Amounts never
--   change: every correction must add up to the payment's amount exactly, and money is only moved between methods.
-- * sale_payment_lines (new view, security_invoker) is the one resolution every reader uses: one row per payment and
--   effective method, with sale_payments' columns (method = effective method, amount = its share) plus
--   payment_amount, original_method, method_corrected, correction_id, corrected_at, allocation and allocations.
--   An uncorrected payment is exactly its sale_payments row. Sum by method and the figures are right.
-- * sales.payment_method / payment_split are the receipt's and the reports' summary of how the sale was paid at the
--   till. When a till payment ('sale' kind) is corrected, edit_sale sets them from the effective lines in the same
--   transaction (a Credit sale stays 'Credit'); amount_paid holds the cash tendered only on a Cash sale, so a sale
--   moved off Cash keeps the money received there (change is never given on a transfer or card).
-- * Shifts: close_pos_shift counts the effective Cash, so an open shift closes on corrected figures. A closed shift
--   keeps its expected and counted cash as they were at close; a later correction of one of its payments is a
--   post-close adjustment (after_shift_close, cash_delta) that the reports show beside it. Nothing is created or
--   destroyed: cash_delta is exactly the cash moved to or from another method.
--
-- WHAT
-- 1. sale_payment_method_corrections + RLS (members read their business's rows) + append-only triggers.
-- 2. Helpers (not executable by API roles): sale_payment_normalize_allocations, sale_payment_current_allocations,
--    sale_payment_method_summary, sale_payment_cash_amount, sale_lines_signature, sale_line_totals.
-- 3. sale_payment_lines view (SELECT for authenticated; security_invoker, so sale_payments' RLS applies).
-- 4. edit_sale(p_sale_id, p_items, p_discount, p_client_id, p_client_name, p_reason, p_payment_methods DEFAULT NULL,
--    p_notes DEFAULT NULL). The old six-argument signature is dropped and the new one keeps its first six arguments,
--    so an older app build still calls it unchanged. New:
--      * p_payment_methods [{payment_id, method} | {payment_id, allocations: [{method, amount}]}, optional expected]:
--        each payment of THIS sale corrected on its own (sale, repayment or refund row); a target equal to the
--        current allocation records nothing (a retried request is harmless); `expected` (the method the person saw)
--        refuses a correction made on a stale screen; one correction per payment per edit;
--      * p_notes: NULL keeps the note, '' clears it;
--      * a newly linked customer must be one of this business's customers; a linked customer is kept as long as the
--        caller sends it (the app no longer detaches one because the name was retyped);
--      * money, stock and the debt move only when products or discount change; a method-only correction changes no
--        money, stock or revenue; nothing changed at all -> nothing written, { unchanged: true };
--      * the audit row records before/after (incl. method, split and notes), the line differences, every payment
--        correction, the reason, actor, staff and owner/staff.
--    Kept from carehub_20270318: can_correct_sales(..., 'edit'), membership first ("Sale not found"), the "Edit prices"
--    rule for lines, completed sales only, the row lock, sale_apply_stock_delta, debt reconciliation, one transaction.
-- 5. delete_sale: reverses what is held per EFFECTIVE method (otherwise a sale corrected from Cash to Transfer would
--    be reversed out of the cash drawer). Otherwise the carehub_20270318 body.
-- 6. close_pos_shift: expected cash from the effective Cash. Otherwise the carehub_20261210 body.
-- 7. staff_activity and get_receivable_activity read sale_payment_lines instead of sale_payments. Each live
--    definition is changed in place by replacing exactly that one table reference (pg_get_functiondef), so nothing
--    else in them can drift from production; the migration refuses if the reference is not found exactly once.
--
-- SECURITY
-- * sale_payments is untouched: its append-only trigger, grants and RLS are exactly as before. Nothing here updates a
--   payment row, and no API role gains INSERT, UPDATE or DELETE on any ledger.
-- * Corrections are written only by edit_sale (SECURITY DEFINER, pinned search_path), which checks the caller first:
--   signed in, member of the sale's business ("Sale not found" otherwise), can_correct_sales(...,'edit') (the Owner
--   or a role with "Edit sales"; platform admins are not included, as before). "Edit prices" still governs prices.
-- * sale_payment_method_corrections: RLS SELECT for members of the business only; authenticated may SELECT, nothing
--   else; UPDATE refused for everyone; DELETE refused unless it is the cascade of deleting the sale, payment or
--   business (the same lifecycle as sale_payments and sale_return_lines).
-- * sale_payment_lines is security_invoker: a caller sees exactly the payments (and corrections) RLS lets them see.
-- * Helpers: EXECUTE revoked from PUBLIC, anon and authenticated.
--
-- ROLLBACK (in order; corrections recorded meanwhile stay as history but stop being applied):
--   Re-run section 2a/2b of carehub_20270318_sales_correction_permissions.sql after
--     DROP FUNCTION public.edit_sale(uuid, jsonb, numeric, uuid, text, text, jsonb, text);
--   Re-run close_pos_shift from carehub_20261210_pos_accounting.sql;
--   Re-run staff_activity from carehub_20270108 and get_receivable_activity from carehub_20270320;
--   DROP VIEW public.sale_payment_lines; then the helpers; the table may stay (read by nothing).
--   sales.payment_method / payment_split of corrected sales keep their corrected summary (the audit row has before).
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. The corrections ledger ───────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.sale_payment_method_corrections (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  sale_id           uuid NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  payment_id        uuid NOT NULL REFERENCES public.sale_payments(id) ON DELETE CASCADE,
  seq               integer NOT NULL CHECK (seq >= 1),
  payment_kind      text NOT NULL CHECK (payment_kind IN ('sale', 'collection', 'refund')),
  payment_amount    numeric(14,2) NOT NULL CHECK (payment_amount > 0),
  original_method   text NOT NULL,
  from_allocations  jsonb NOT NULL CHECK (jsonb_typeof(from_allocations) = 'array'),
  to_allocations    jsonb NOT NULL CHECK (jsonb_typeof(to_allocations) = 'array' AND jsonb_array_length(to_allocations) BETWEEN 1 AND 3),
  from_method       text NOT NULL,
  to_method         text NOT NULL CHECK (to_method IN ('Cash', 'Transfer', 'POS', 'Split')),
  -- The change this correction makes to the expected cash of the payment's shift (negative: less cash expected).
  cash_delta        numeric(14,2) NOT NULL,
  shift_id          uuid,
  after_shift_close boolean NOT NULL DEFAULT false,
  reason            text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 300),
  corrected_by      uuid NOT NULL,
  actor_type        text NOT NULL CHECK (actor_type IN ('owner', 'staff')),
  staff_id          uuid,
  staff_name        text,
  audit_id          uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sale_payment_method_corrections_seq_uniq UNIQUE (payment_id, seq),
  CONSTRAINT sale_payment_method_corrections_changes CHECK (from_allocations <> to_allocations)
);
CREATE INDEX IF NOT EXISTS sale_payment_method_corrections_sale ON public.sale_payment_method_corrections (sale_id);
CREATE INDEX IF NOT EXISTS sale_payment_method_corrections_business ON public.sale_payment_method_corrections (business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sale_payment_method_corrections_shift ON public.sale_payment_method_corrections (shift_id)
  WHERE shift_id IS NOT NULL;
COMMENT ON TABLE public.sale_payment_method_corrections IS
  'Append-only corrections of the method of one sale_payments row (amounts never change). The latest per payment '
  '(highest seq) is the effective allocation; read it through sale_payment_lines. Written only by edit_sale. carehub_20270411.';

ALTER TABLE public.sale_payment_method_corrections ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "payment method corrections of own business" ON public.sale_payment_method_corrections;
CREATE POLICY "payment method corrections of own business" ON public.sale_payment_method_corrections
  FOR SELECT TO authenticated USING (business_id IN (SELECT public.current_business_ids()));
REVOKE ALL ON public.sale_payment_method_corrections FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.sale_payment_method_corrections TO authenticated;
GRANT SELECT, INSERT ON public.sale_payment_method_corrections TO service_role;

CREATE OR REPLACE FUNCTION public.sale_payment_method_corrections_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  -- Deleting the sale, payment or business cascades here from inside the foreign key's own trigger (depth 2 or
  -- more); a DELETE aimed at this table directly runs at depth 1 and is refused, like every UPDATE.
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Payment method corrections are a permanent record and cannot be changed or removed' USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION public.sale_payment_method_corrections_append_only() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS sale_payment_method_corrections_append_only ON public.sale_payment_method_corrections;
CREATE TRIGGER sale_payment_method_corrections_append_only BEFORE UPDATE OR DELETE ON public.sale_payment_method_corrections
  FOR EACH ROW EXECUTE FUNCTION public.sale_payment_method_corrections_append_only();

-- ── 2. Helpers ──────────────────────────────────────────────────────────────────────────────────────────────────
-- An allocation as stored: [{method, amount}] in the order Cash, Transfer, POS, each method once, amounts above zero
-- in kobo, adding up to the payment's amount exactly. Raises a sentence naming the payment (p_label) otherwise.
CREATE OR REPLACE FUNCTION public.sale_payment_normalize_allocations(p_allocations jsonb, p_amount numeric, p_label text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_out jsonb := '[]'::jsonb;
  v_sum numeric := 0;
  v_m text;
  v_raw text;
  v_amt numeric;
BEGIN
  IF p_allocations IS NULL OR jsonb_typeof(p_allocations) <> 'array' OR jsonb_array_length(p_allocations) = 0 THEN
    RAISE EXCEPTION 'Choose how the % was paid', p_label USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_allocations) e
              WHERE jsonb_typeof(e) <> 'object' OR coalesce(e ->> 'method', '') NOT IN ('Cash', 'Transfer', 'POS')) THEN
    RAISE EXCEPTION 'The % can be corrected to Cash, Transfer, POS or a split of them only', p_label USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(DISTINCT e ->> 'method') FROM jsonb_array_elements(p_allocations) e) <> jsonb_array_length(p_allocations) THEN
    RAISE EXCEPTION 'Each method can appear once in the split of the %', p_label USING ERRCODE = '22023';
  END IF;
  FOREACH v_m IN ARRAY ARRAY['Cash', 'Transfer', 'POS'] LOOP
    SELECT e ->> 'amount' INTO v_raw FROM jsonb_array_elements(p_allocations) e WHERE e ->> 'method' = v_m;
    CONTINUE WHEN NOT FOUND;
    BEGIN
      v_amt := v_raw::numeric;
    EXCEPTION WHEN others THEN
      v_amt := NULL;
    END;
    IF v_amt IS NULL OR v_amt <= 0 OR v_amt <> round(v_amt, 2) THEN
      RAISE EXCEPTION 'Enter each amount in the split of the % as naira and kobo above zero', p_label USING ERRCODE = '22023';
    END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object('method', v_m, 'amount', v_amt));
    v_sum := v_sum + v_amt;
  END LOOP;
  IF v_sum <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'The split of the % must add up to exactly %: the amount itself cannot change', p_label,
      to_char(round(p_amount, 2), 'FM999,999,999,990.00') USING ERRCODE = '22023';
  END IF;
  RETURN v_out;
END $$;

-- A payment's effective allocation: its latest correction's, else its own method and amount.
CREATE OR REPLACE FUNCTION public.sale_payment_current_allocations(p_payment_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(
    (SELECT c.to_allocations FROM public.sale_payment_method_corrections c
      WHERE c.payment_id = p_payment_id ORDER BY c.seq DESC LIMIT 1),
    (SELECT jsonb_build_array(jsonb_build_object('method', p.method, 'amount', round(p.amount, 2)))
       FROM public.sale_payments p WHERE p.id = p_payment_id))
$$;

-- 'Cash' | 'Transfer' | 'POS' | 'Unspecified' for one method, 'Split' for several.
CREATE OR REPLACE FUNCTION public.sale_payment_method_summary(p_allocations jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN jsonb_array_length(p_allocations) = 1 THEN p_allocations -> 0 ->> 'method' ELSE 'Split' END
$$;

CREATE OR REPLACE FUNCTION public.sale_payment_cash_amount(p_allocations jsonb)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(sum((e ->> 'amount')::numeric) FILTER (WHERE e ->> 'method' = 'Cash'), 0)
    FROM jsonb_array_elements(p_allocations) e
$$;

-- A number from a sale line, or NULL (older lines can hold '' or text).
CREATE OR REPLACE FUNCTION public.sale_line_number(p text)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN btrim(coalesce(p, '')) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN btrim(p)::numeric END
$$;

-- The lines of a sale as compared by an edit: product, name, quantity and price, in order.
CREATE OR REPLACE FUNCTION public.sale_lines_signature(p_items jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_array(coalesce(x.e ->> 'id', ''), btrim(coalesce(x.e ->> 'name', '')),
                                              public.sale_line_number(x.e ->> 'qty'),
                                              round(public.sale_line_number(x.e ->> 'price'), 2)) ORDER BY x.o), '[]'::jsonb)
    FROM jsonb_array_elements(public.sale_items_array(p_items)) WITH ORDINALITY AS x(e, o)
$$;

-- Quantity and amount per product (or per free-text name) of a sale's lines, for the audit's line differences.
CREATE OR REPLACE FUNCTION public.sale_line_totals(p_items jsonb)
RETURNS TABLE (key text, name text, qty numeric, amount numeric)
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(nullif(e ->> 'id', ''), 'name:' || lower(btrim(coalesce(e ->> 'name', '')))),
         max(btrim(coalesce(e ->> 'name', ''))),
         coalesce(sum(public.sale_line_number(e ->> 'qty')), 0),
         round(coalesce(sum(public.sale_line_number(e ->> 'qty') * public.sale_line_number(e ->> 'price')), 0), 2)
    FROM jsonb_array_elements(public.sale_items_array(p_items)) e
   GROUP BY 1
$$;

REVOKE ALL ON FUNCTION public.sale_payment_normalize_allocations(jsonb, numeric, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sale_payment_current_allocations(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sale_payment_method_summary(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sale_payment_cash_amount(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sale_line_number(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sale_lines_signature(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sale_line_totals(jsonb) FROM PUBLIC, anon, authenticated;

-- ── 3. The effective payment lines: the one resolution every reader uses ────────────────────────────────────────
CREATE OR REPLACE VIEW public.sale_payment_lines WITH (security_invoker = true) AS
SELECT sp.id, sp.business_id, sp.sale_id, sp.kind,
       a.method, a.amount,
       sp.received_at, sp.received_by, sp.staff_id, sp.staff_name, sp.shift_id, sp.note, sp.backfilled, sp.request_key,
       round(sp.amount, 2) AS payment_amount,
       sp.method AS original_method,
       (c.id IS NOT NULL) AS method_corrected,
       c.id AS correction_id,
       c.created_at AS corrected_at,
       a.allocation,
       a.allocations
  FROM public.sale_payments sp
  LEFT JOIN LATERAL (
    SELECT x.id, x.to_allocations, x.created_at FROM public.sale_payment_method_corrections x
     WHERE x.payment_id = sp.id ORDER BY x.seq DESC LIMIT 1) c ON true
  CROSS JOIN LATERAL (
    SELECT e.value ->> 'method' AS method, round((e.value ->> 'amount')::numeric, 2) AS amount,
           e.ordinality::integer AS allocation, jsonb_array_length(c.to_allocations) AS allocations
      FROM jsonb_array_elements(c.to_allocations) WITH ORDINALITY AS e(value, ordinality)
     WHERE c.id IS NOT NULL
    UNION ALL
    SELECT sp.method, round(sp.amount, 2), 1, 1 WHERE c.id IS NULL) a;
COMMENT ON VIEW public.sale_payment_lines IS
  'sale_payments with each payment''s EFFECTIVE method (its latest correction, sale_payment_method_corrections): one row '
  'per payment and method; amount is that method''s share, payment_amount the payment''s. carehub_20270411.';
REVOKE ALL ON public.sale_payment_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.sale_payment_lines TO authenticated, service_role;

-- ── 4. edit_sale ────────────────────────────────────────────────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.edit_sale(uuid, jsonb, numeric, uuid, text, text);
CREATE OR REPLACE FUNCTION public.edit_sale(
  p_sale_id uuid, p_items jsonb, p_discount numeric, p_client_id uuid, p_client_name text, p_reason text,
  p_payment_methods jsonb DEFAULT NULL, p_notes text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_sale public.sales%ROWTYPE;
  v_reason text := NULLIF(trim(p_reason), '');
  v_client text := COALESCE(NULLIF(trim(p_client_name), ''), 'Walk-in');
  v_old_client text;
  v_notes text;
  v_items jsonb;
  v_subtotal numeric;
  v_discount numeric := round(COALESCE(p_discount, 0), 2);
  v_total numeric;
  v_paid numeric;
  v_received numeric;
  v_balance numeric;
  v_is_credit boolean;
  v_old_items jsonb;
  v_debt public.debts%ROWTYPE;
  v_owner boolean;
  v_actor record;
  v_bad text;
  v_lines_changed boolean;
  v_client_changed boolean;
  v_notes_changed boolean;
  v_line_changes jsonb := '[]'::jsonb;
  v_corrections jsonb := '[]'::jsonb;
  v_req jsonb;
  v_pid uuid;
  v_ids uuid[] := '{}';
  v_pay public.sale_payments%ROWTYPE;
  v_label text;
  v_from jsonb;
  v_to jsonb;
  v_seq integer;
  v_shift_closed boolean;
  v_cash_delta numeric;
  v_corr_id uuid;
  v_till_corrected boolean := false;
  v_method text;
  v_split jsonb;
  v_known integer;
  v_unspecified boolean;
  v_audit_id uuid := gen_random_uuid();
  v_before jsonb;
  v_after jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 OR length(v_reason) > 300 THEN
    RAISE EXCEPTION 'An edit needs a reason (3 to 300 characters)' USING ERRCODE = '22023';
  END IF;
  IF p_notes IS NOT NULL AND length(p_notes) > 500 THEN
    RAISE EXCEPTION 'The note is too long (500 characters at most)' USING ERRCODE = '22023';
  END IF;
  IF length(v_client) > 200 THEN
    RAISE EXCEPTION 'The customer name is too long (200 characters at most)' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND OR v_sale.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Sale not found' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_correct_sales(v_sale.business_id, 'edit') THEN
    RAISE EXCEPTION 'Only the Owner, or staff whose role has the "Edit sales" permission, can edit a completed sale' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(v_sale.is_on_hold, false) OR (v_sale.status IS NOT NULL AND v_sale.status <> 'completed') THEN
    RAISE EXCEPTION 'Only a completed sale can be edited' USING ERRCODE = '22023';
  END IF;
  v_owner := public.is_business_owner(v_sale.business_id);
  SELECT * INTO v_actor FROM public.pos_actor(v_sale.business_id);

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'A sale needs at least one product. To remove the sale, delete it instead' USING ERRCODE = '22023';
  END IF;
  BEGIN
    SELECT jsonb_agg(e || jsonb_build_object('qty', (e ->> 'qty')::numeric, 'price', (e ->> 'price')::numeric)),
           round(sum((e ->> 'qty')::numeric * (e ->> 'price')::numeric), 2)
      INTO v_items, v_subtotal
      FROM jsonb_array_elements(p_items) e;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) e
                WHERE jsonb_typeof(e) <> 'object' OR (e ->> 'qty')::numeric <= 0 OR (e ->> 'qty')::numeric <> trunc((e ->> 'qty')::numeric)
                   OR (e ->> 'price')::numeric < 0 OR coalesce(trim(e ->> 'name'), '') = '') THEN
      RAISE EXCEPTION 'invalid line';
    END IF;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'Every line needs a name, a whole-number quantity above zero and a price of zero or more' USING ERRCODE = '22023';
  END;
  IF v_discount < 0 OR v_discount > v_subtotal THEN
    RAISE EXCEPTION 'Discount must be between zero and the subtotal (%)', v_subtotal USING ERRCODE = '22023';
  END IF;

  v_old_items := public.sale_items_array(v_sale.items);

  -- "Edit sales" is not "Edit prices": without the price permission a line keeps the price that product had on this
  -- sale; a product the edit adds is charged at its current retail or wholesale price.
  IF NOT v_owner AND NOT coalesce(public.can_edit_prices(v_sale.business_id), false) THEN
    SELECT coalesce(n ->> 'name', 'A line') INTO v_bad
      FROM jsonb_array_elements(v_items) n
     WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_old_items) o
                        WHERE CASE WHEN coalesce(n ->> 'id', '') <> ''
                                   THEN coalesce(o ->> 'id', '') = n ->> 'id'            -- same product
                                   ELSE coalesce(o ->> 'id', '') = '' AND o ->> 'name' = n ->> 'name' END  -- same free-text line
                          AND round((o ->> 'price')::numeric, 2) = round((n ->> 'price')::numeric, 2))
       AND NOT EXISTS (SELECT 1 FROM public.products p
                        WHERE p.business_id = v_sale.business_id AND p.id::text = coalesce(n ->> 'id', '')
                          AND (round(coalesce(p.price, 0), 2) = round((n ->> 'price')::numeric, 2)
                               OR round(p.wholesale_price, 2) = round((n ->> 'price')::numeric, 2)))
     LIMIT 1;
    IF v_bad IS NOT NULL THEN
      RAISE EXCEPTION 'The price of % cannot be changed without the "Edit prices" permission', v_bad USING ERRCODE = '42501';
    END IF;
  END IF;

  -- The customer. A customer already on the sale is kept as long as the caller sends it; a newly linked one must be
  -- one of this business's own customers.
  IF p_client_id IS NOT NULL AND p_client_id IS DISTINCT FROM v_sale.client_id
     AND NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = p_client_id AND c.business_id = v_sale.business_id) THEN
    RAISE EXCEPTION 'That customer is not one of this business''s customers' USING ERRCODE = '22023';
  END IF;
  v_old_client := COALESCE(NULLIF(trim(v_sale.client_name), ''), 'Walk-in');
  v_notes := CASE WHEN p_notes IS NULL THEN v_sale.notes ELSE NULLIF(trim(p_notes), '') END;

  v_lines_changed := v_discount <> round(COALESCE(v_sale.discount, 0), 2)
                     OR public.sale_lines_signature(v_items) IS DISTINCT FROM public.sale_lines_signature(v_old_items);
  v_client_changed := p_client_id IS DISTINCT FROM v_sale.client_id OR v_client IS DISTINCT FROM v_old_client;
  v_notes_changed := v_notes IS DISTINCT FROM v_sale.notes;

  IF v_lines_changed THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'change', CASE WHEN o.key IS NULL THEN 'added' WHEN n.key IS NULL THEN 'removed' ELSE 'changed' END,
             'name', coalesce(n.name, o.name), 'product_id', CASE WHEN coalesce(n.key, o.key) LIKE 'name:%' THEN NULL ELSE coalesce(n.key, o.key) END,
             'qty_before', coalesce(o.qty, 0), 'qty_after', coalesce(n.qty, 0),
             'amount_before', coalesce(o.amount, 0), 'amount_after', coalesce(n.amount, 0)) ORDER BY coalesce(n.name, o.name)), '[]'::jsonb)
      INTO v_line_changes
      FROM public.sale_line_totals(v_old_items) o
      FULL JOIN public.sale_line_totals(v_items) n ON n.key = o.key
     WHERE o.key IS NULL OR n.key IS NULL OR o.qty <> n.qty OR o.amount <> n.amount;
  END IF;

  -- Payment methods: each payment of this sale corrected on its own; amounts never change.
  IF p_payment_methods IS NOT NULL AND jsonb_typeof(p_payment_methods) NOT IN ('array', 'null') THEN
    RAISE EXCEPTION 'Payment corrections must be a list' USING ERRCODE = '22023';
  END IF;
  FOR v_req IN SELECT e FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payment_methods) = 'array' THEN p_payment_methods ELSE '[]'::jsonb END) e LOOP
    BEGIN
      v_pid := (v_req ->> 'payment_id')::uuid;
    EXCEPTION WHEN others THEN
      v_pid := NULL;
    END;
    IF v_pid IS NULL THEN
      RAISE EXCEPTION 'Each payment correction must name the payment it corrects' USING ERRCODE = '22023';
    END IF;
    IF v_pid = ANY (v_ids) THEN
      RAISE EXCEPTION 'A payment can be corrected only once in one edit' USING ERRCODE = '22023';
    END IF;
    v_ids := v_ids || v_pid;
    SELECT * INTO v_pay FROM public.sale_payments WHERE id = v_pid AND sale_id = v_sale.id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That payment is not on this sale' USING ERRCODE = '22023';
    END IF;
    v_label := CASE v_pay.kind WHEN 'refund' THEN 'refund' WHEN 'collection' THEN 'repayment' ELSE 'payment' END
               || ' of ' || to_char(round(v_pay.amount, 2), 'FM999,999,999,990.00');
    v_to := public.sale_payment_normalize_allocations(
              CASE WHEN v_req ? 'allocations' THEN v_req -> 'allocations'
                   ELSE jsonb_build_array(jsonb_build_object('method', v_req ->> 'method', 'amount', round(v_pay.amount, 2))) END,
              v_pay.amount, v_label);
    v_from := public.sale_payment_current_allocations(v_pay.id);
    -- Already so (a request sent again after a lost answer, or nothing chosen): nothing to record.
    CONTINUE WHEN v_from = v_to;
    IF v_req ? 'expected' AND coalesce(v_req ->> 'expected', '') <> public.sale_payment_method_summary(v_from) THEN
      RAISE EXCEPTION 'The method of the % was changed by someone else since this sale was opened. Close the sale, open it again and check it',
        v_label USING ERRCODE = '22023';
    END IF;
    SELECT coalesce(max(c.seq), 0) + 1 INTO v_seq FROM public.sale_payment_method_corrections c WHERE c.payment_id = v_pay.id;
    v_shift_closed := v_pay.shift_id IS NOT NULL
                      AND EXISTS (SELECT 1 FROM public.pos_shifts sh WHERE sh.id = v_pay.shift_id AND sh.closed_at IS NOT NULL);
    v_cash_delta := (public.sale_payment_cash_amount(v_to) - public.sale_payment_cash_amount(v_from))
                    * CASE WHEN v_pay.kind = 'refund' THEN -1 ELSE 1 END;
    INSERT INTO public.sale_payment_method_corrections (
      business_id, sale_id, payment_id, seq, payment_kind, payment_amount, original_method, from_allocations, to_allocations,
      from_method, to_method, cash_delta, shift_id, after_shift_close, reason, corrected_by, actor_type, staff_id, staff_name, audit_id)
    VALUES (v_sale.business_id, v_sale.id, v_pay.id, v_seq, v_pay.kind, round(v_pay.amount, 2), v_pay.method, v_from, v_to,
            public.sale_payment_method_summary(v_from), public.sale_payment_method_summary(v_to), v_cash_delta, v_pay.shift_id,
            v_shift_closed, v_reason, auth.uid(), CASE WHEN v_owner THEN 'owner' ELSE 'staff' END, v_actor.staff_id, v_actor.staff_name,
            v_audit_id)
    RETURNING id INTO v_corr_id;
    v_corrections := v_corrections || jsonb_build_array(jsonb_build_object(
      'correction_id', v_corr_id, 'payment_id', v_pay.id, 'kind', v_pay.kind, 'amount', round(v_pay.amount, 2),
      'received_at', v_pay.received_at, 'from', public.sale_payment_method_summary(v_from),
      'to', public.sale_payment_method_summary(v_to), 'from_allocations', v_from, 'to_allocations', v_to,
      'shift_id', v_pay.shift_id, 'after_shift_close', v_shift_closed, 'cash_delta', v_cash_delta));
    IF v_pay.kind = 'sale' THEN v_till_corrected := true; END IF;
  END LOOP;

  IF NOT v_lines_changed AND NOT v_client_changed AND NOT v_notes_changed AND jsonb_array_length(v_corrections) = 0 THEN
    RETURN jsonb_build_object('sale_id', v_sale.id, 'unchanged', true,
      'subtotal', v_sale.subtotal, 'discount', v_sale.discount, 'total', v_sale.total,
      'amount_paid', least(COALESCE(v_sale.amount_paid, 0), COALESCE(v_sale.total, 0)), 'balance', v_sale.balance,
      'overpaid', 0, 'payment_method', v_sale.payment_method, 'corrections', '[]'::jsonb, 'line_changes', '[]'::jsonb);
  END IF;

  -- Money moves only when the products or the discount change.
  IF v_lines_changed THEN
    v_total := v_subtotal - v_discount;
    -- Money actually received is the paid amount up to the OLD total: the cash path stores cash tendered, so change
    -- handed back is not money received.
    v_paid := least(COALESCE(v_sale.amount_paid, 0), COALESCE(v_sale.total, 0));
    v_received := v_paid;
    v_balance := greatest(v_total - v_paid, 0);
    v_is_credit := v_balance > 0;
  ELSE
    v_subtotal := v_sale.subtotal;
    v_discount := v_sale.discount;
    v_total := v_sale.total;
    v_paid := v_sale.amount_paid;
    v_received := least(COALESCE(v_sale.amount_paid, 0), COALESCE(v_sale.total, 0));
    v_balance := v_sale.balance;
    v_is_credit := v_sale.is_credit;
  END IF;

  -- How the sale was paid at the till, from its effective lines, when a till payment was corrected.
  v_method := v_sale.payment_method;
  v_split := v_sale.payment_split;
  IF v_till_corrected THEN
    SELECT coalesce(jsonb_object_agg(t.method, t.amt) FILTER (WHERE t.method <> 'Unspecified'), '{}'::jsonb),
           count(*) FILTER (WHERE t.method <> 'Unspecified'), coalesce(bool_or(t.method = 'Unspecified'), false)
      INTO v_split, v_known, v_unspecified
      FROM (SELECT l.method, round(sum(l.amount), 2) AS amt FROM public.sale_payment_lines l
             WHERE l.sale_id = v_sale.id AND l.kind = 'sale' GROUP BY l.method) t;
    IF coalesce(v_sale.payment_method, '') = 'Credit' THEN
      v_method := 'Credit';
    ELSIF v_known = 1 AND NOT v_unspecified THEN
      SELECT k INTO v_method FROM jsonb_object_keys(v_split) k;
      v_split := NULL;
    ELSE
      v_method := 'Split';
    END IF;
    -- amount_paid holds the cash tendered only on a Cash sale; off Cash it is the money received. (After a change of
    -- products it already is: the received amount up to the old total, which may exceed the new one: a refund due.)
    IF v_method <> 'Cash' AND NOT v_lines_changed THEN v_paid := least(COALESCE(v_paid, 0), COALESCE(v_total, 0)); END IF;
  END IF;

  -- items in its own statement, only when the lines changed: the UPDATE OF items triggers (returned-items guard, cost
  -- stamp, line-cost strip) then run exactly as they did for carehub_20270318, and never for a method-only correction.
  IF v_lines_changed THEN
    UPDATE public.sales SET items = to_jsonb(v_items::text) WHERE id = v_sale.id;
  END IF;
  UPDATE public.sales
     SET subtotal = v_subtotal, discount = v_discount, total = v_total,
         amount_paid = v_paid, balance = v_balance, is_credit = v_is_credit,
         client_id = p_client_id, client_name = v_client, notes = v_notes,
         payment_method = v_method, payment_split = v_split, edited_at = now()
   WHERE id = v_sale.id;

  IF v_lines_changed THEN
    PERFORM public.sale_apply_stock_delta(v_sale.business_id, v_sale.txn_no, v_old_items, v_items);
  END IF;

  -- The customer's debt follows the sale.
  SELECT * INTO v_debt FROM public.debts
   WHERE business_id = v_sale.business_id AND source = 'credit_sale' AND source_ref = v_sale.txn_no
   ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN
    IF v_lines_changed THEN
      UPDATE public.debts
         SET amount = v_total, amount_paid = least(COALESCE(v_sale.amount_paid, 0), COALESCE(v_sale.total, 0)), balance = v_balance,
             status = CASE WHEN v_balance <= 0 THEN 'paid' ELSE 'pending' END,
             party_name = CASE WHEN p_client_id IS NOT NULL OR v_client <> 'Walk-in' THEN v_client ELSE party_name END,
             client_id = p_client_id
       WHERE id = v_debt.id;
    ELSIF v_client_changed THEN
      UPDATE public.debts
         SET party_name = CASE WHEN p_client_id IS NOT NULL OR v_client <> 'Walk-in' THEN v_client ELSE party_name END,
             client_id = p_client_id
       WHERE id = v_debt.id;
    END IF;
  ELSIF v_lines_changed AND v_balance > 0 THEN
    INSERT INTO public.debts (business_id, client_id, direction, party_name, amount, amount_paid, balance, due_date, status, description, source, source_ref)
    VALUES (v_sale.business_id, p_client_id, 'owes_us',
            CASE WHEN v_client = 'Walk-in' THEN 'Walk-in · ' || v_sale.txn_no ELSE v_client END,
            v_total, v_received, v_balance, '', 'pending', 'Balance after edit · TXN: ' || v_sale.txn_no, 'credit_sale', v_sale.txn_no);
  END IF;

  v_before := jsonb_build_object('items', v_old_items, 'subtotal', v_sale.subtotal, 'discount', v_sale.discount, 'total', v_sale.total,
    'balance', v_sale.balance, 'amount_paid', v_sale.amount_paid, 'client_name', v_sale.client_name, 'client_id', v_sale.client_id,
    'payment_method', v_sale.payment_method, 'payment_split', v_sale.payment_split, 'notes', v_sale.notes);
  v_after := jsonb_build_object('items', CASE WHEN v_lines_changed THEN v_items ELSE v_old_items END, 'subtotal', v_subtotal,
    'discount', v_discount, 'total', v_total, 'balance', v_balance, 'amount_paid', v_paid, 'client_name', v_client,
    'client_id', p_client_id, 'payment_method', v_method, 'payment_split', v_split, 'notes', v_notes);

  INSERT INTO public.audit_log (id, actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (v_audit_id, auth.uid(), CASE WHEN v_owner THEN 'owner' ELSE 'staff' END, v_sale.business_id, 'sale.edited', 'sale', v_sale.id,
    jsonb_build_object(
      'txn_no', v_sale.txn_no, 'reason', v_reason, 'staff_id', v_actor.staff_id, 'staff_name', v_actor.staff_name,
      'before', v_before, 'after', v_after, 'line_changes', v_line_changes, 'payment_corrections', v_corrections,
      'changed', jsonb_build_object('lines', v_lines_changed, 'customer', v_client_changed, 'notes', v_notes_changed,
                                    'payment_methods', jsonb_array_length(v_corrections) > 0),
      'method_only', NOT v_lines_changed AND NOT v_client_changed AND NOT v_notes_changed));

  RETURN jsonb_build_object('sale_id', v_sale.id, 'unchanged', false, 'audit_id', v_audit_id,
    'subtotal', v_subtotal, 'discount', v_discount, 'total', v_total, 'amount_paid', v_received, 'balance', v_balance,
    'overpaid', greatest(v_received - v_total, 0), 'payment_method', v_method,
    'before', v_before - 'items', 'after', v_after - 'items', 'line_changes', v_line_changes, 'corrections', v_corrections);
END $$;
REVOKE ALL ON FUNCTION public.edit_sale(uuid, jsonb, numeric, uuid, text, text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_sale(uuid, jsonb, numeric, uuid, text, text, jsonb, text) TO authenticated;
COMMENT ON FUNCTION public.edit_sale(uuid, jsonb, numeric, uuid, text, text, jsonb, text) IS
  'Edit a completed sale: products, discount, customer, notes and the method of each payment (append-only corrections; '
  'amounts never change). The Owner or "Edit sales"; prices need "Edit prices". One transaction, audited. carehub_20270411.';

-- ── 5. delete_sale: reverse what is held per effective method ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.delete_sale(p_sale_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_sale public.sales%ROWTYPE;
  v_actor record;
  v_reason text := NULLIF(trim(p_reason), '');
  v_old_items jsonb;
  v_debt jsonb;
  v_reversed numeric := 0;
  v_owner boolean;
  r record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 OR length(v_reason) > 300 THEN
    RAISE EXCEPTION 'A deletion needs a reason (3 to 300 characters)' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND OR v_sale.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Sale not found' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_correct_sales(v_sale.business_id, 'delete') THEN
    RAISE EXCEPTION 'Only the Owner, or staff whose role has the "Delete sales" permission, can delete a completed sale' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(v_sale.is_on_hold, false) OR (v_sale.status IS NOT NULL AND v_sale.status <> 'completed') THEN
    RAISE EXCEPTION 'Only a completed sale can be deleted' USING ERRCODE = '22023';
  END IF;
  v_owner := public.is_business_owner(v_sale.business_id);
  SELECT * INTO v_actor FROM public.pos_actor(v_sale.business_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'You are not an active member of this business' USING ERRCODE = '42501'; END IF;

  -- Reverse what is still held per method: money in less earlier refunds, by each payment's EFFECTIVE method
  -- (sale_payment_lines), so a payment corrected from Cash to Transfer is not reversed out of the cash drawer.
  FOR r IN
    SELECT method, round(sum(CASE WHEN kind = 'refund' THEN -amount ELSE amount END), 2) AS net
      FROM public.sale_payment_lines WHERE sale_id = v_sale.id GROUP BY method
  LOOP
    CONTINUE WHEN r.net <= 0;
    INSERT INTO public.sale_payments (business_id, sale_id, kind, method, amount, received_by, staff_id, staff_name, shift_id, note)
    VALUES (v_sale.business_id, v_sale.id, 'refund', r.method, r.net, auth.uid(), v_actor.staff_id, v_actor.staff_name,
            v_sale.shift_id, left('Sale deleted: ' || v_reason, 300));
    v_reversed := v_reversed + r.net;
  END LOOP;

  v_old_items := public.sale_items_array(v_sale.items);
  PERFORM public.sale_apply_stock_delta(v_sale.business_id, v_sale.txn_no, v_old_items, '[]'::jsonb);

  SELECT to_jsonb(d) INTO v_debt FROM public.debts d
   WHERE d.business_id = v_sale.business_id AND d.source = 'credit_sale' AND d.source_ref = v_sale.txn_no
   ORDER BY d.created_at DESC LIMIT 1;
  DELETE FROM public.debts WHERE business_id = v_sale.business_id AND source = 'credit_sale' AND source_ref = v_sale.txn_no;

  UPDATE public.sales
     SET status = 'deleted', balance = 0, is_credit = false, deleted_at = now()
   WHERE id = v_sale.id;

  INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (auth.uid(), CASE WHEN v_owner THEN 'owner' ELSE 'staff' END, v_sale.business_id, 'sale.deleted', 'sale', v_sale.id, jsonb_build_object(
    'txn_no', v_sale.txn_no, 'reason', v_reason, 'reversed_payments', v_reversed, 'debt_removed', v_debt,
    'staff_id', v_actor.staff_id, 'staff_name', v_actor.staff_name,
    'before', jsonb_build_object('items', v_old_items, 'subtotal', v_sale.subtotal, 'discount', v_sale.discount, 'total', v_sale.total,
                                 'balance', v_sale.balance, 'amount_paid', v_sale.amount_paid, 'client_name', v_sale.client_name,
                                 'payment_method', v_sale.payment_method, 'refunded_amount', v_sale.refunded_amount)));

  RETURN jsonb_build_object('sale_id', v_sale.id, 'reversed', v_reversed);
END $$;
REVOKE ALL ON FUNCTION public.delete_sale(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_sale(uuid, text) TO authenticated;

-- ── 6. close_pos_shift: expected cash from the effective Cash ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.close_pos_shift(p_shift_id uuid, p_counted_cash numeric, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_shift public.pos_shifts%ROWTYPE;
  v_actor record;
  v_cash_in numeric;
  v_cash_out numeric;
  v_expected numeric;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF p_counted_cash IS NULL OR p_counted_cash < 0 THEN
    RAISE EXCEPTION 'Counted cash must be zero or more' USING ERRCODE = '22023';
  END IF;
  IF p_note IS NOT NULL AND length(p_note) > 500 THEN
    RAISE EXCEPTION 'Note is too long' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_shift FROM public.pos_shifts WHERE id = p_shift_id FOR UPDATE;
  IF NOT FOUND OR v_shift.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Shift not found' USING ERRCODE = '42501';
  END IF;
  IF v_shift.closed_at IS NOT NULL THEN RAISE EXCEPTION 'This shift is already closed' USING ERRCODE = '22023'; END IF;
  IF v_shift.opened_by <> auth.uid() AND NOT public.is_business_manager(v_shift.business_id) THEN
    RAISE EXCEPTION 'Only the person who opened this shift, the owner or a manager can close it' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_actor FROM public.pos_actor(v_shift.business_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'You are not an active member of this business' USING ERRCODE = '42501'; END IF;

  -- Each payment's effective method (sale_payment_lines): a payment corrected from Cash before the close is not cash.
  SELECT COALESCE(sum(amount) FILTER (WHERE kind IN ('sale', 'collection')), 0),
         COALESCE(sum(amount) FILTER (WHERE kind = 'refund'), 0)
    INTO v_cash_in, v_cash_out
    FROM public.sale_payment_lines WHERE shift_id = v_shift.id AND method = 'Cash';
  v_expected := v_shift.opening_float + v_cash_in - v_cash_out;

  UPDATE public.pos_shifts
     SET closed_at = now(), closed_by = auth.uid(), closed_by_name = v_actor.staff_name,
         counted_cash = round(p_counted_cash, 2), expected_cash = v_expected,
         close_note = NULLIF(trim(p_note), '')
   WHERE id = v_shift.id;
  RETURN jsonb_build_object('shift_id', v_shift.id, 'expected_cash', v_expected,
    'counted_cash', round(p_counted_cash, 2), 'difference', round(p_counted_cash, 2) - v_expected);
END $$;
REVOKE ALL ON FUNCTION public.close_pos_shift(uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_pos_shift(uuid, numeric, text) TO authenticated;

-- ── 7. staff_activity and get_receivable_activity read the effective lines ──────────────────────────────────────
-- Each live definition is re-created from itself with exactly one table reference replaced, so the rest of the
-- function stays byte-for-byte what production runs. CREATE OR REPLACE keeps owner, grants and dependants.
DO $$
DECLARE
  v_targets text[][] := ARRAY[
    ARRAY['public.staff_activity(uuid, timestamptz, timestamptz, integer)', 'FROM public.sale_payments sp', 'FROM public.sale_payment_lines sp'],
    ARRAY['public.get_receivable_activity(uuid, text)', 'JOIN public.sale_payments sp', 'JOIN public.sale_payment_lines sp']];
  v_fn regprocedure;
  v_def text;
  v_hits integer;
  i integer;
BEGIN
  FOR i IN 1 .. array_length(v_targets, 1) LOOP
    v_fn := to_regprocedure(v_targets[i][1]);
    IF v_fn IS NULL THEN
      RAISE NOTICE '% does not exist here; nothing to change', v_targets[i][1];
      CONTINUE;
    END IF;
    v_def := pg_get_functiondef(v_fn);
    IF position(v_targets[i][3] IN v_def) > 0 THEN CONTINUE; END IF;  -- already reads the effective lines
    v_hits := (length(v_def) - length(replace(v_def, v_targets[i][2], ''))) / length(v_targets[i][2]);
    IF v_hits <> 1 THEN
      RAISE EXCEPTION '% was expected to read sale_payments exactly once (as "%"), found %: review it before applying',
        v_targets[i][1], v_targets[i][2], v_hits;
    END IF;
    EXECUTE replace(v_def, v_targets[i][2], v_targets[i][3]);
  END LOOP;
END $$;

-- ── VERIFY (run after applying; raises on the first failure) ────────────────────────────────────────────────────
DO $$
DECLARE
  v_bad text;
  v_fn regprocedure;
BEGIN
  IF to_regclass('public.sale_payment_method_corrections') IS NULL THEN RAISE EXCEPTION 'VERIFY: corrections table missing'; END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.sale_payment_method_corrections'::regclass) THEN
    RAISE EXCEPTION 'VERIFY: RLS is off on the corrections table';
  END IF;
  IF has_table_privilege('authenticated', 'public.sale_payment_method_corrections', 'INSERT')
     OR has_table_privilege('authenticated', 'public.sale_payment_method_corrections', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.sale_payment_method_corrections', 'DELETE')
     OR has_table_privilege('anon', 'public.sale_payment_method_corrections', 'SELECT') THEN
    RAISE EXCEPTION 'VERIFY: an API role can write the corrections table, or anon can read it';
  END IF;
  IF has_table_privilege('authenticated', 'public.sale_payments', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.sale_payments', 'INSERT')
     OR has_table_privilege('authenticated', 'public.sale_payments', 'DELETE') THEN
    RAISE EXCEPTION 'VERIFY: authenticated can write sale_payments';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'sale_payments_no_update' AND tgrelid = 'public.sale_payments'::regclass) THEN
    RAISE EXCEPTION 'VERIFY: sale_payments lost its append-only trigger';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'sale_payment_method_corrections_append_only') THEN
    RAISE EXCEPTION 'VERIFY: corrections append-only trigger missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.sale_payment_lines'::regclass
                  AND 'security_invoker=true' = ANY (coalesce(reloptions, '{}'))) THEN
    RAISE EXCEPTION 'VERIFY: sale_payment_lines is not security_invoker';
  END IF;
  IF has_table_privilege('anon', 'public.sale_payment_lines', 'SELECT') THEN RAISE EXCEPTION 'VERIFY: anon can read sale_payment_lines'; END IF;
  IF to_regprocedure('public.edit_sale(uuid, jsonb, numeric, uuid, text, text)') IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY: the old edit_sale signature still exists';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.edit_sale(uuid, jsonb, numeric, uuid, text, text, jsonb, text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.edit_sale(uuid, jsonb, numeric, uuid, text, text, jsonb, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'VERIFY: edit_sale EXECUTE grants are wrong';
  END IF;
  SELECT string_agg(f, ', ') INTO v_bad FROM unnest(ARRAY[
      'public.sale_payment_normalize_allocations(jsonb, numeric, text)', 'public.sale_payment_current_allocations(uuid)',
      'public.sale_payment_method_summary(jsonb)', 'public.sale_payment_cash_amount(jsonb)', 'public.sale_line_number(text)',
      'public.sale_lines_signature(jsonb)', 'public.sale_line_totals(jsonb)']) f
   WHERE has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE');
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'VERIFY: helpers executable by API roles: %', v_bad; END IF;
  IF position('sale_payment_lines' IN pg_get_functiondef('public.close_pos_shift(uuid, numeric, text)'::regprocedure)) = 0
     OR position('sale_payment_lines' IN pg_get_functiondef('public.delete_sale(uuid, text)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'VERIFY: close_pos_shift / delete_sale do not read the effective lines';
  END IF;
  -- Functions that may not exist on every database are looked up with to_regprocedure (NULL when absent), never a
  -- '...'::regprocedure constant: SQL does not short-circuit AND, and the cast fails at plan time where it is missing.
  v_fn := to_regprocedure('public.staff_activity(uuid, timestamptz, timestamptz, integer)');
  IF v_fn IS NOT NULL AND position('sale_payment_lines' IN pg_get_functiondef(v_fn)) = 0 THEN
    RAISE EXCEPTION 'VERIFY: staff_activity does not read the effective lines';
  END IF;
  v_fn := to_regprocedure('public.get_receivable_activity(uuid, text)');
  IF v_fn IS NOT NULL AND position('sale_payment_lines' IN pg_get_functiondef(v_fn)) = 0 THEN
    RAISE EXCEPTION 'VERIFY: get_receivable_activity does not read the effective lines';
  END IF;
END $$;
