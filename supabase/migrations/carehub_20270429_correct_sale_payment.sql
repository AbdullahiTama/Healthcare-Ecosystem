-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270429_correct_sale_payment
-- Correct how a completed sale was paid, INCLUDING how much was received: Cash that was really a credit sale, a credit
-- sale that was really paid, a payment that was really split, a part payment. One audited transaction that moves the
-- sale, its payments, the customer's credit and every report together.
-- Docs:  docs/development/FINANCIAL_PAYMENT_CORRECTIONS.md, docs/architecture/Sales-Corrections.md
-- Tests: scripts/db-tests/correctSalePayment.pglite.mjs (PGlite)
--
-- Status: APPLIED 2026-12-25 with the owner's approval (version 20261225093820). Apply carehub_20270411 first (hard requirement, checked below); no
-- dependency on carehub_20270410 or 20270428. Then read the VERIFY block's result. Do not re-run 20270411 afterwards (it
-- stops at the view: "cannot drop columns from view").
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- carehub_20270411 corrects the METHOD of a payment and deliberately never its amount, so it cannot express "this was
-- keyed as Cash but nothing was paid" or "₦5,000 of this split is still owed".
--
-- MODEL (extends carehub_20270411; sale_payments stays append-only and is never updated)
-- * Only money taken AT THE TILL (kind 'sale') is corrected. Money collected later (kind 'collection') and refunds are
--   separate facts, recorded on their own days and shifts; they are kept and counted:
--       paid = till + collected later;  balance = total - paid;  paid <= total;  paid >= refunds already given.
-- * A correction row may now hold allocations whose sum differs from the payment's (down to [] = "never received").
--   sale_payment_lines resolves it as before: a payment corrected to [] contributes no line.
-- * A sale with no till payment (a credit sale) that turns out to have been paid gets its till payment inserted, dated
--   at the sale and on the sale's shift, together with a correction row from [] so the change is attributable and a
--   shift that was already closed shows it as a post-close adjustment instead of silently changing.
-- * An unpaid balance is never a payment: it is sales.balance and the sale's single debt (source 'credit_sale',
--   source_ref = txn_no), which is updated, settled or created, never deleted or duplicated.
-- * Items, prices, discount, total, date, transaction number, customer and stock are not touched.
--
-- WHAT
-- 1. sale_payment_method_corrections: checks relaxed for [] ('None') and changed amounts.
-- 2. sale_payment_method_summary: 'None' for []. sale_payment_lines: payment_amount is the amount in effect; new last
--    column original_amount.
-- 3. correct_sale_payment(p_sale_id, p_method, p_allocations, p_reason, p_expected).
-- 4. Readers that still used the raw amount now use the effective one (each changed by replacing one exact reference
--    in its live definition; refuses if not found exactly once): edit_sale, refund_sale, get_debt_payment_dates,
--    get_receivable_accounts.
--
-- SECURITY
-- * correct_sale_payment is SECURITY DEFINER because no API role may write the ledgers; search_path is pinned, EXECUTE
--   is for authenticated only, and it checks in this order: signed in; the sale is in one of the caller's businesses
--   ("Sale not found" otherwise, so other tenants' ids reveal nothing); can_correct_sales(..., 'edit') (the Owner, or a
--   role with "Edit sales"). Seeing Financial Reports does not grant it.
-- * No table grant, policy or append-only trigger changes.
--
-- ROLLBACK
--   DROP FUNCTION public.correct_sale_payment(uuid, text, jsonb, text, jsonb). Keep the rest once any amount has been
--   corrected: the earlier readers would count money that was corrected away. If none has (no correction row whose
--   from and to sums differ), re-run sections 1-4 of carehub_20270411 and the previous refund_sale (20270319),
--   get_debt_payment_dates and get_receivable_accounts.
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF to_regclass('public.sale_payment_method_corrections') IS NULL
     OR to_regprocedure('public.edit_sale(uuid, jsonb, numeric, uuid, text, text, jsonb, text)') IS NULL THEN
    RAISE EXCEPTION 'Apply carehub_20270411_sale_payment_method_corrections first';
  END IF;
END $$;

-- ── 1. The corrections ledger accepts changed amounts ───────────────────────────────────────────────────────────
ALTER TABLE public.sale_payment_method_corrections
  DROP CONSTRAINT IF EXISTS sale_payment_method_corrections_to_allocations_check,
  DROP CONSTRAINT IF EXISTS sale_payment_method_corrections_to_method_check;
ALTER TABLE public.sale_payment_method_corrections
  ADD CONSTRAINT sale_payment_method_corrections_to_allocations_check
    CHECK (jsonb_typeof(to_allocations) = 'array' AND jsonb_array_length(to_allocations) BETWEEN 0 AND 3),
  ADD CONSTRAINT sale_payment_method_corrections_to_method_check
    CHECK (to_method IN ('Cash', 'Transfer', 'POS', 'Split', 'None')
           AND (to_method = 'None') = (jsonb_array_length(to_allocations) = 0));
COMMENT ON TABLE public.sale_payment_method_corrections IS
  'Append-only corrections of one sale_payments row. The latest per payment (highest seq) is the effective allocation; '
  'read it through sale_payment_lines. edit_sale changes the method only; correct_sale_payment may also change the amount '
  '([] = never received). carehub_20270411, carehub_20270429.';
COMMENT ON COLUMN public.sale_payment_method_corrections.payment_amount IS
  'edit_sale: the amount in effect when corrected. correct_sale_payment: the amount first recorded on the payment; the '
  'amounts before and after are the sums of from_allocations and to_allocations.';

-- ── 2. Resolution ───────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.sale_payment_method_summary(p_allocations jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE jsonb_array_length(p_allocations) WHEN 0 THEN 'None' WHEN 1 THEN p_allocations -> 0 ->> 'method' ELSE 'Split' END
$$;

CREATE OR REPLACE VIEW public.sale_payment_lines WITH (security_invoker = true) AS
SELECT sp.id, sp.business_id, sp.sale_id, sp.kind,
       a.method, a.amount,
       sp.received_at, sp.received_by, sp.staff_id, sp.staff_name, sp.shift_id, sp.note, sp.backfilled, sp.request_key,
       a.payment_amount,
       sp.method AS original_method,
       (c.id IS NOT NULL) AS method_corrected,
       c.id AS correction_id,
       c.created_at AS corrected_at,
       a.allocation,
       a.allocations,
       round(sp.amount, 2) AS original_amount
  FROM public.sale_payments sp
  LEFT JOIN LATERAL (
    SELECT x.id, x.to_allocations, x.created_at FROM public.sale_payment_method_corrections x
     WHERE x.payment_id = sp.id ORDER BY x.seq DESC LIMIT 1) c ON true
  CROSS JOIN LATERAL (
    SELECT e.value ->> 'method' AS method, round((e.value ->> 'amount')::numeric, 2) AS amount,
           e.ordinality::integer AS allocation, jsonb_array_length(c.to_allocations) AS allocations,
           round((SELECT sum((y ->> 'amount')::numeric) FROM jsonb_array_elements(c.to_allocations) y), 2) AS payment_amount
      FROM jsonb_array_elements(c.to_allocations) WITH ORDINALITY AS e(value, ordinality)
     WHERE c.id IS NOT NULL
    UNION ALL
    SELECT sp.method, round(sp.amount, 2), 1, 1, round(sp.amount, 2) WHERE c.id IS NULL) a;
COMMENT ON VIEW public.sale_payment_lines IS
  'sale_payments as they stand after corrections (sale_payment_method_corrections): one row per payment and method; amount '
  'is that method''s share, payment_amount the payment''s amount in effect, original_amount what was first recorded. A '
  'payment corrected to nothing received has no row. carehub_20270411, carehub_20270429.';

-- ── 3. correct_sale_payment ─────────────────────────────────────────────────────────────────────────────────────
-- p_method       Cash | Transfer | POS | Split | Credit (the stored values; "Bank Transfer" and "POS (Card)" are labels)
-- p_allocations  what was received at the till: [{method: Cash|Transfer|POS, amount}]; [] or NULL for nothing
-- p_expected     what the person was looking at: {method, amount_paid, balance}; refused when the sale moved on since
CREATE OR REPLACE FUNCTION public.correct_sale_payment(
  p_sale_id uuid, p_method text, p_allocations jsonb, p_reason text, p_expected jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_sale public.sales%ROWTYPE;
  v_reason text := NULLIF(btrim(p_reason), '');
  v_owner boolean;
  v_actor record;
  v_total numeric;
  v_target jsonb := '[]'::jsonb;      -- the till payment after the correction
  v_before_till jsonb;                -- and before it
  v_till numeric;
  v_till_before numeric;
  v_collected numeric;
  v_refunded numeric;
  v_paid numeric;
  v_paid_before numeric;
  v_balance numeric;
  v_balance_before numeric;
  v_credit boolean;
  v_split jsonb;
  v_left jsonb;
  v_ids uuid[] := '{}';
  v_froms jsonb[] := '{}';
  v_tos jsonb[] := '{}';
  v_to jsonb;
  v_slot integer;
  v_pay public.sale_payments%ROWTYPE;
  v_closed boolean := false;
  v_closed_at timestamptz;
  v_delta numeric;
  v_corr_id uuid;
  v_corrections jsonb := '[]'::jsonb;
  v_debt public.debts%ROWTYPE;
  v_debt_after public.debts%ROWTYPE;
  v_debt_action text := 'none';
  v_audit_id uuid := gen_random_uuid();
  v_before jsonb;
  v_after jsonb;
  v_n integer;
  i integer;
  r record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;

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
  v_total := round(COALESCE(v_sale.total, 0), 2);
  IF v_total <= 0 THEN RAISE EXCEPTION 'This sale has no amount to pay' USING ERRCODE = '22023'; END IF;
  IF v_reason IS NULL OR length(v_reason) < 3 OR length(v_reason) > 300 THEN
    RAISE EXCEPTION 'An edit needs a reason (3 to 300 characters)' USING ERRCODE = '22023';
  END IF;

  -- What the caller says was received at the till.
  IF p_method IS NULL OR p_method NOT IN ('Cash', 'Transfer', 'POS', 'Split', 'Credit') THEN
    RAISE EXCEPTION 'Choose Cash, Bank Transfer, POS (Card), Split Payment or Credit' USING ERRCODE = '22023';
  END IF;
  IF p_allocations IS NOT NULL AND jsonb_typeof(p_allocations) = 'array' THEN
    BEGIN
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_allocations) e
                  WHERE (e ->> 'amount') IS NULL OR (e ->> 'amount')::numeric < 0
                     OR (e ->> 'amount')::numeric > v_total + greatest(COALESCE(v_sale.amount_paid, 0), 0)) THEN
        RAISE EXCEPTION 'out of range';
      END IF;
      SELECT coalesce(jsonb_agg(e), '[]'::jsonb), coalesce(sum((e ->> 'amount')::numeric), 0) INTO v_target, v_till
        FROM jsonb_array_elements(p_allocations) e WHERE (e ->> 'amount')::numeric > 0;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Each amount received must be zero or more, and not above the sale total' USING ERRCODE = '22023';
    END;
    -- Methods, duplicates and kobo; the order becomes Cash, Transfer, POS.
    IF jsonb_array_length(v_target) > 0 THEN
      v_target := public.sale_payment_normalize_allocations(v_target, v_till, 'payment');
    END IF;
  ELSIF p_allocations IS NOT NULL AND jsonb_typeof(p_allocations) <> 'null' THEN
    RAISE EXCEPTION 'The amounts received must be a list' USING ERRCODE = '22023';
  END IF;
  v_till := coalesce(v_till, 0);
  v_n := jsonb_array_length(v_target);
  IF p_method IN ('Cash', 'Transfer', 'POS') AND (v_n <> 1 OR v_target -> 0 ->> 'method' <> p_method) THEN
    RAISE EXCEPTION '%', CASE WHEN v_n = 0 THEN 'Enter the amount received, or choose Credit if nothing was paid'
                              ELSE 'One payment method takes one amount. Choose Split Payment for several' END USING ERRCODE = '22023';
  END IF;

  -- What is recorded now. Collections and refunds are facts of their own and stay as they are.
  SELECT coalesce(jsonb_agg(jsonb_build_object('method', t.method, 'amount', t.amt) ORDER BY t.method), '[]'::jsonb), coalesce(sum(t.amt), 0)
    INTO v_before_till, v_till_before
    FROM (SELECT l.method, sum(l.amount) AS amt FROM public.sale_payment_lines l
           WHERE l.sale_id = v_sale.id AND l.kind = 'sale' GROUP BY l.method) t;
  SELECT coalesce(sum(l.amount) FILTER (WHERE l.kind = 'collection'), 0), coalesce(sum(l.amount) FILTER (WHERE l.kind = 'refund'), 0)
    INTO v_collected, v_refunded FROM public.sale_payment_lines l WHERE l.sale_id = v_sale.id;
  v_refunded := greatest(v_refunded, COALESCE(v_sale.refunded_amount, 0));
  v_paid_before := least(greatest(COALESCE(v_sale.amount_paid, 0), 0), v_total);
  v_balance_before := round(greatest(COALESCE(v_sale.balance, 0), 0), 2);
  v_paid := v_till + v_collected;

  -- Already so: a request sent again after a lost answer, or nothing changed. Nothing is written, not even the audit.
  IF p_method = COALESCE(v_sale.payment_method, '')
     AND (SELECT coalesce(jsonb_object_agg(e ->> 'method', (e ->> 'amount')::numeric), '{}') FROM jsonb_array_elements(v_target) e)
       = (SELECT coalesce(jsonb_object_agg(e ->> 'method', (e ->> 'amount')::numeric), '{}') FROM jsonb_array_elements(v_before_till) e)
     AND v_balance_before = greatest(v_total - v_paid, 0) THEN
    RETURN jsonb_build_object('sale_id', v_sale.id, 'txn_no', v_sale.txn_no, 'unchanged', true, 'total', v_total,
      'payment_method', v_sale.payment_method, 'payment_split', v_sale.payment_split, 'amount_paid', v_paid_before,
      'balance', v_balance_before, 'is_credit', COALESCE(v_sale.is_credit, false), 'collected_later', v_collected);
  END IF;

  IF p_expected IS NOT NULL AND jsonb_typeof(p_expected) = 'object'
     AND ((p_expected ? 'method' AND coalesce(p_expected ->> 'method', '') <> COALESCE(v_sale.payment_method, ''))
       OR (p_expected ? 'amount_paid' AND round((p_expected ->> 'amount_paid')::numeric, 2) IS DISTINCT FROM round(v_paid_before, 2))
       OR (p_expected ? 'balance' AND round((p_expected ->> 'balance')::numeric, 2) IS DISTINCT FROM v_balance_before)) THEN
    RAISE EXCEPTION 'This sale was changed by someone else since you opened it. Close it, open it again and check the payment'
      USING ERRCODE = '22023';
  END IF;

  -- A sale whose total was edited down can already hold more than its total (a refund is owed): its method may still
  -- be corrected, but its amount may not be raised or invented.
  IF v_paid > v_total AND v_till <> v_till_before THEN
    IF v_collected > 0 THEN
      RAISE EXCEPTION '% was collected on this sale later, so at most % can have been received at the till',
        to_char(v_collected, 'FM999,999,999,990.00'), to_char(greatest(v_total - v_collected, 0), 'FM999,999,999,990.00') USING ERRCODE = '22023';
    END IF;
    RAISE EXCEPTION 'The amount received (%) is more than the sale total (%)',
      to_char(v_paid, 'FM999,999,999,990.00'), to_char(v_total, 'FM999,999,999,990.00') USING ERRCODE = '22023';
  END IF;
  IF p_method = 'Credit' AND v_till >= v_total THEN
    RAISE EXCEPTION 'A credit sale has a balance to pay later. If it was paid in full, choose how it was paid' USING ERRCODE = '22023';
  END IF;
  v_balance := greatest(v_total - v_paid, 0);
  IF p_method = 'Split' AND (v_n = 0 OR (v_n = 1 AND v_till >= v_total)) THEN
    RAISE EXCEPTION 'A split payment needs amounts for at least two of Cash, Bank Transfer, POS (Card) and customer credit' USING ERRCODE = '22023';
  END IF;
  IF v_paid < v_refunded THEN
    RAISE EXCEPTION '% was already refunded on this sale, so the amount received cannot be less than that',
      to_char(v_refunded, 'FM999,999,999,990.00') USING ERRCODE = '22023';
  END IF;
  -- The rule the till applies (sales_require_credit_customer): credit is owed by a customer of this business.
  IF v_balance > v_balance_before AND NOT EXISTS (
       SELECT 1 FROM public.clients c WHERE c.id = v_sale.client_id AND c.business_id = v_sale.business_id) THEN
    RAISE EXCEPTION 'Customer credit needs a customer on the sale. Add the customer to this sale first, then correct the payment'
      USING ERRCODE = '22023';
  END IF;

  v_owner := public.is_business_owner(v_sale.business_id);
  SELECT * INTO v_actor FROM public.pos_actor(v_sale.business_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'You are not an active member of this business' USING ERRCODE = '42501'; END IF;

  -- Spread the corrected till payment over the till rows this sale has: a row keeps the methods it already holds, what
  -- is left goes to rows left without one, and a row that ends up with nothing was not received.
  SELECT coalesce(jsonb_object_agg(e ->> 'method', (e ->> 'amount')::numeric), '{}'::jsonb) INTO v_left FROM jsonb_array_elements(v_target) e;
  FOR r IN SELECT p.id FROM public.sale_payments p WHERE p.sale_id = v_sale.id AND p.kind = 'sale' ORDER BY p.received_at, p.id LOOP
    v_ids := v_ids || r.id;
    v_froms := v_froms || public.sale_payment_current_allocations(r.id);
    v_to := '{}'::jsonb;
    FOR i IN 0 .. jsonb_array_length(v_froms[array_length(v_froms, 1)]) - 1 LOOP
      IF v_left ? (v_froms[array_length(v_froms, 1)] -> i ->> 'method') THEN
        v_to := v_to || jsonb_build_object(v_froms[array_length(v_froms, 1)] -> i ->> 'method',
                                           v_left -> (v_froms[array_length(v_froms, 1)] -> i ->> 'method'));
        v_left := v_left - (v_froms[array_length(v_froms, 1)] -> i ->> 'method');
      END IF;
    END LOOP;
    v_tos := v_tos || v_to;
  END LOOP;

  IF array_length(v_ids, 1) IS NULL THEN
    -- Nothing was recorded at the till: record it now, as money received with the sale.
    FOR r IN SELECT e ->> 'method' AS method, (e ->> 'amount')::numeric AS amount FROM jsonb_array_elements(v_target) e LOOP
      INSERT INTO public.sale_payments (business_id, sale_id, kind, method, amount, received_at, received_by, staff_id, staff_name, shift_id, note)
      VALUES (v_sale.business_id, v_sale.id, 'sale', r.method, r.amount, COALESCE(v_sale.created_at AT TIME ZONE 'UTC', now()),
              v_sale.cashier_user_id, v_sale.cashier_staff_id, v_sale.staff_name, v_sale.shift_id, left('Payment corrected: ' || v_reason, 300))
      RETURNING * INTO v_pay;
      v_ids := v_ids || v_pay.id;
      v_froms := v_froms || '[]'::jsonb;
      v_tos := v_tos || jsonb_build_object(r.method, r.amount);
    END LOOP;
  ELSE
    FOR r IN SELECT k AS method FROM jsonb_object_keys(v_left) k ORDER BY k LOOP
      v_slot := 1;
      FOR i IN 1 .. array_length(v_ids, 1) LOOP
        IF v_tos[i] = '{}'::jsonb THEN v_slot := i; EXIT; END IF;
      END LOOP;
      v_tos[v_slot] := v_tos[v_slot] || jsonb_build_object(r.method, v_left -> r.method);
    END LOOP;
  END IF;

  FOR i IN 1 .. coalesce(array_length(v_ids, 1), 0) LOOP
    SELECT coalesce(jsonb_agg(jsonb_build_object('method', m.m, 'amount', (v_tos[i] ->> m.m)::numeric) ORDER BY m.o), '[]'::jsonb) INTO v_to
      FROM unnest(ARRAY['Cash', 'Transfer', 'POS']) WITH ORDINALITY m(m, o) WHERE v_tos[i] ? m.m;
    CONTINUE WHEN v_to = v_froms[i];
    SELECT * INTO v_pay FROM public.sale_payments WHERE id = v_ids[i];
    -- FOR SHARE: a shift being closed at this moment either counts this correction or finds it marked as after the close.
    v_closed := false;
    IF v_pay.shift_id IS NOT NULL THEN
      SELECT sh.closed_at INTO v_closed_at FROM public.pos_shifts sh WHERE sh.id = v_pay.shift_id FOR SHARE;
      v_closed := FOUND AND v_closed_at IS NOT NULL;
    END IF;
    v_delta := public.sale_payment_cash_amount(v_to) - public.sale_payment_cash_amount(v_froms[i]);
    INSERT INTO public.sale_payment_method_corrections (
      business_id, sale_id, payment_id, seq, payment_kind, payment_amount, original_method, from_allocations, to_allocations,
      from_method, to_method, cash_delta, shift_id, after_shift_close, reason, corrected_by, actor_type, staff_id, staff_name, audit_id)
    VALUES (v_sale.business_id, v_sale.id, v_pay.id,
            (SELECT coalesce(max(c.seq), 0) + 1 FROM public.sale_payment_method_corrections c WHERE c.payment_id = v_pay.id),
            'sale', round(v_pay.amount, 2), v_pay.method, v_froms[i], v_to,
            public.sale_payment_method_summary(v_froms[i]), public.sale_payment_method_summary(v_to), v_delta, v_pay.shift_id, v_closed,
            v_reason, auth.uid(), CASE WHEN v_owner THEN 'owner' ELSE 'staff' END, v_actor.staff_id, v_actor.staff_name, v_audit_id)
    RETURNING id INTO v_corr_id;
    v_corrections := v_corrections || jsonb_build_array(jsonb_build_object(
      'correction_id', v_corr_id, 'payment_id', v_pay.id, 'kind', 'sale', 'amount', round(v_pay.amount, 2),
      'from', public.sale_payment_method_summary(v_froms[i]), 'to', public.sale_payment_method_summary(v_to),
      'from_allocations', v_froms[i], 'to_allocations', v_to,
      'shift_id', v_pay.shift_id, 'after_shift_close', v_closed, 'cash_delta', v_delta));
  END LOOP;

  -- The sale's own summary. payment_split names the tenders of a split, or a credit sale's deposit, as the till saves it.
  v_credit := v_balance > 0;
  v_split := NULL;
  IF p_method IN ('Split', 'Credit') AND v_n > 0 THEN
    SELECT jsonb_object_agg(e ->> 'method', (e ->> 'amount')::numeric) INTO v_split FROM jsonb_array_elements(v_target) e;
  END IF;
  UPDATE public.sales
     SET payment_method = p_method, payment_split = v_split, amount_paid = v_paid, balance = v_balance, is_credit = v_credit,
         edited_at = now()
   WHERE id = v_sale.id AND business_id = v_sale.business_id;

  -- The customer's credit: the sale's one debt.
  SELECT * INTO v_debt FROM public.debts
   WHERE business_id = v_sale.business_id AND source = 'credit_sale' AND source_ref = v_sale.txn_no
   ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    UPDATE public.debts
       SET amount = v_total, amount_paid = least(v_paid, v_total), balance = v_balance,
           status = CASE WHEN v_balance <= 0 THEN 'paid' ELSE 'pending' END
     WHERE id = v_debt.id RETURNING * INTO v_debt_after;
    v_debt_action := CASE WHEN v_balance = coalesce(v_debt.balance, 0) THEN 'unchanged' WHEN v_balance <= 0 THEN 'settled'
                          WHEN coalesce(v_debt.balance, 0) <= 0 THEN 'reopened'
                          WHEN v_balance > v_debt.balance THEN 'increased' ELSE 'reduced' END;
  ELSIF v_balance > 0 THEN
    INSERT INTO public.debts (business_id, client_id, direction, party_name, amount, amount_paid, balance, due_date, status, description, source, source_ref)
    VALUES (v_sale.business_id, v_sale.client_id, 'owes_us',
            CASE WHEN COALESCE(NULLIF(btrim(v_sale.client_name), ''), 'Walk-in') = 'Walk-in' THEN 'Walk-in · ' || v_sale.txn_no ELSE btrim(v_sale.client_name) END,
            v_total, v_paid, v_balance, '', 'pending', 'Balance after payment correction · TXN: ' || v_sale.txn_no, 'credit_sale', v_sale.txn_no)
    RETURNING * INTO v_debt_after;
    v_debt_action := 'created';
  END IF;

  v_before := jsonb_build_object('payment_method', v_sale.payment_method, 'payment_split', v_sale.payment_split, 'received_at_till', v_before_till,
    'amount_paid', v_paid_before, 'balance', v_balance_before, 'is_credit', COALESCE(v_sale.is_credit, false), 'total', v_sale.total);
  v_after := jsonb_build_object('payment_method', p_method, 'payment_split', v_split, 'received_at_till', v_target,
    'amount_paid', v_paid, 'balance', v_balance, 'is_credit', v_credit, 'total', v_sale.total);
  INSERT INTO public.audit_log (id, actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (v_audit_id, auth.uid(), CASE WHEN v_owner THEN 'owner' ELSE 'staff' END, v_sale.business_id, 'sale.payment_corrected', 'sale', v_sale.id,
    jsonb_build_object('txn_no', v_sale.txn_no, 'reason', v_reason, 'staff_id', v_actor.staff_id, 'staff_name', v_actor.staff_name,
      'actor_role', CASE WHEN v_owner THEN 'Owner' ELSE (SELECT st.role FROM public.staff st WHERE st.id = v_actor.staff_id) END,
      'before', v_before, 'after', v_after, 'payment_corrections', v_corrections, 'collected_later', v_collected,
      'credit', jsonb_build_object('action', v_debt_action, 'debt_id', v_debt_after.id,
                                   'balance_before', coalesce(v_debt.balance, 0), 'balance_after', v_balance)));

  RETURN jsonb_build_object('sale_id', v_sale.id, 'txn_no', v_sale.txn_no, 'unchanged', false, 'audit_id', v_audit_id, 'total', v_total,
    'payment_method', p_method, 'payment_split', v_split, 'amount_paid', v_paid, 'balance', v_balance, 'is_credit', v_credit,
    'collected_later', v_collected, 'credit_action', v_debt_action, 'debt_id', v_debt_after.id,
    'before', v_before, 'after', v_after, 'corrections', v_corrections);
END $$;
REVOKE ALL ON FUNCTION public.correct_sale_payment(uuid, text, jsonb, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.correct_sale_payment(uuid, text, jsonb, text, jsonb) TO authenticated;
COMMENT ON FUNCTION public.correct_sale_payment(uuid, text, jsonb, text, jsonb) IS
  'Correct how a completed sale was paid at the till (method, split, amount) with its customer credit, in one audited '
  'transaction. Later repayments and refunds are kept. The Owner or "Edit sales". carehub_20270429.';

-- ── 4. Readers of the amount ────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_targets text[][] := ARRAY[
    -- A payment whose amount was corrected is edited at the amount in effect; one corrected to nothing is not there.
    ARRAY['public.edit_sale(uuid, jsonb, numeric, uuid, text, text, jsonb, text)',
          'SELECT * INTO v_pay FROM public.sale_payments WHERE id = v_pid AND sale_id = v_sale.id;
    IF NOT FOUND THEN',
          'SELECT * INTO v_pay FROM public.sale_payments WHERE id = v_pid AND sale_id = v_sale.id;
    SELECT max(l.payment_amount) INTO v_pay.amount FROM public.sale_payment_lines l WHERE l.id = v_pid AND l.sale_id = v_sale.id;
    IF v_pay.amount IS NULL THEN'],
    ARRAY['public.refund_sale', 'INTO v_rows, v_ledger FROM public.sale_payments WHERE sale_id',
                                'INTO v_rows, v_ledger FROM public.sale_payment_lines WHERE sale_id'],
    -- One line per payment: allocation 1 exists exactly when the payment still holds money.
    ARRAY['public.get_debt_payment_dates', 'JOIN public.sale_payments sp ON sp.sale_id = s.id',
                                           'JOIN public.sale_payment_lines sp ON sp.sale_id = s.id AND sp.allocation = 1'],
    ARRAY['public.get_receivable_accounts', 'FROM public.sale_payments sp WHERE sp.sale_id', 'FROM public.sale_payment_lines sp WHERE sp.sale_id']];
  v_fn regprocedure;
  v_def text;
  v_hits integer;
  v_name text;
  i integer;
BEGIN
  FOR i IN 1 .. array_length(v_targets, 1) LOOP
    v_name := v_targets[i][1];
    IF position('(' IN v_name) > 0 THEN
      v_fn := to_regprocedure(v_name);
    ELSE
      SELECT count(*), max(p.oid::regprocedure::text)::regprocedure INTO v_hits, v_fn FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname = split_part(v_name, '.', 2);
      IF v_hits > 1 THEN RAISE EXCEPTION '% has % versions: review it before applying', v_name, v_hits; END IF;
    END IF;
    IF v_fn IS NULL THEN
      RAISE NOTICE '% does not exist here; nothing to change', v_name;
      CONTINUE;
    END IF;
    v_def := replace(pg_get_functiondef(v_fn), E'\r\n', E'\n');
    IF position(v_targets[i][3] IN v_def) > 0 THEN CONTINUE; END IF;  -- already done
    v_hits := (length(v_def) - length(replace(v_def, v_targets[i][2], ''))) / length(v_targets[i][2]);
    IF v_hits <> 1 THEN
      RAISE EXCEPTION '% was expected to contain "%" exactly once, found %: review it before applying', v_name, v_targets[i][2], v_hits;
    END IF;
    EXECUTE replace(v_def, v_targets[i][2], v_targets[i][3]);
  END LOOP;
END $$;

-- ── VERIFY (raises on the first failure) ────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_bad text;
BEGIN
  IF NOT has_function_privilege('authenticated', 'public.correct_sale_payment(uuid, text, jsonb, text, jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.correct_sale_payment(uuid, text, jsonb, text, jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'VERIFY: correct_sale_payment EXECUTE grants are wrong';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.correct_sale_payment(uuid, text, jsonb, text, jsonb)'::regprocedure
                  AND prosecdef AND array_to_string(proconfig, ',') LIKE '%search_path=%pg_temp%') THEN
    RAISE EXCEPTION 'VERIFY: correct_sale_payment does not pin its search_path';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.sale_payment_lines'::regclass
                  AND 'security_invoker=true' = ANY (coalesce(reloptions, '{}')))
     OR has_table_privilege('anon', 'public.sale_payment_lines', 'SELECT') THEN
    RAISE EXCEPTION 'VERIFY: sale_payment_lines access is wrong';
  END IF;
  IF has_table_privilege('authenticated', 'public.sale_payments', 'INSERT, UPDATE, DELETE')
     OR has_table_privilege('authenticated', 'public.sale_payment_method_corrections', 'INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'VERIFY: authenticated can write a payment ledger';
  END IF;
  SELECT string_agg(p.proname, ', ') INTO v_bad FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('refund_sale', 'get_debt_payment_dates', 'get_receivable_accounts')
     AND position('sale_payment_lines' IN p.prosrc) = 0;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'VERIFY: still reading recorded amounts: %', v_bad; END IF;
END $$;
