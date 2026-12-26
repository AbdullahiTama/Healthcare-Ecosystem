-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270420_purchase_payment_tracking
-- Purchase payments as transactions: each instalment with its reference, retry-safe, reversible (reversed or failed)
-- without overwriting; payment status (Paid / Partially paid / Unpaid) derived from the payments themselves; the
-- purchase list filterable by payment status and by payment date; a payment-activity view by the date money moved.
-- Owner brief 2026-12-19 ("Purchase payment status and date filtering").
-- Docs:  docs/architecture/Purchase-Payment-Tracking.md
-- Tests: scripts/db-tests/purchasePaymentTracking.pglite.mjs (PGlite, on the production purchase chain).
--
-- Status: APPLIED 2026-12-26 with the owner's approval (version 20261226195729). Applied text md5
--         c3c478c03b95b8fc12b37a10d3939742 (comments outside bodies and blank lines removed; bodies md5-matched; VERIFY
--         passed; PRE-APPLY found 2 purchases with a sub-kobo balance that moved from partly paid to paid). Uses hr_today (carehub_20270328, applied), purchase_payments.allocation_id
--         (carehub_20270117, applied) and restore_deleted_purchases (carehub_20270114, applied). Replaces the
--         get_purchases_page / get_purchase_totals of carehub_20270412 (applied 2026-12-20) with supersets: the same
--         parameters in the same order, plus p_paid_from / p_paid_to, so every call the app makes today still resolves.
--         Independent of carehub_20270410 / 20270419 (may be applied before or after them).
--         Before applying, run the PRE-APPLY query at the end: it counts purchases whose payment status would change.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * A payment could not be undone: a bounced cheque or a transfer that never arrived stayed "paid" for good, or was
--   hidden by editing the purchase's amount paid (a correction with no link to the payment it undid).
-- * Payments had no reference (transfer / cheque number) and no request key: a second tap or a retry after a lost
--   answer recorded the instalment twice.
-- * The payment date defaulted to the database's UTC date, not the business's day (Lagos is UTC+1: a payment made
--   at 00:30 was dated the day before).
-- * The purchase list could be filtered only by supply date. Payments made today on an old purchase could not be
--   found by "today". carehub_20270412 added a Paid / Partially paid / Unpaid filter read from the purchase's stored
--   figures (amount_paid, balance, status); those cannot tell a payment that later bounced from one that cleared.
--
-- WHAT
-- 1. purchase_payments gains reference, request_key (unique per business), status ('valid' | 'reversed' | 'failed'),
--    reverses_payment_id, reversed_at, reversed_by, reversal_reason; kind gains 'reversal' (a negative row pointing at
--    the payment it undoes; one per payment). Rows are never edited except to mark a payment reversed or failed.
-- 2. record_purchase_payment gains p_reference and p_request_key (both optional, so record_supplier_payment and
--    record_account_payment keep calling it unchanged). The same request key again returns the payment already
--    recorded ({ replayed: true }), even when the purchase is now fully paid. The date defaults to today in the
--    business's time zone and may not be after it.
-- 3. reverse_purchase_payment(payment, reason, outcome 'reversed' | 'failed', request_key): Owner or Edit purchases.
--    Writes the reversal row, marks the payment, puts the amount back on the purchase's balance and its "we owe" debt
--    (raising the debt again when the purchase had none because it was fully paid). A payment made from a supplier
--    account (one payment over several purchases, allocation_id) is reversed as a whole. Retry-safe; audited.
-- 4. What a purchase has been paid is the sum of its payment rows (a reversal cancels the payment it undoes); the
--    payment status is derived from that and the purchase total: Paid (nothing outstanding), Partially paid, Unpaid.
-- 5. get_purchases_page / get_purchase_totals keep carehub_20270412's p_payment_status ('paid' | 'partial' | 'unpaid')
--    and gain p_paid_from and p_paid_to (purchases with a valid payment dated in that inclusive range, whatever their
--    supply date). They return paid, outstanding and payment status per purchase from the payments, plus counts per
--    status and the amount paid in the period. The status is the one purchase_payment_status gives wherever the
--    payment history adds up to amount_paid, as every write path keeps it (carehub_20261212 backfill, the at-purchase
--    trigger, correction rows of carehub_20261229); a reversal (item 3) is where they part: the payments decide.
--    carehub_20270412's versions are dropped, not overloaded (PostgREST resolves named calls by name only).
-- 6. get_purchase_payment_activity: every payment row dated in a range (the date the money moved, not the purchase's
--    date), newest first, paged, with its purchase; and a summary that says what it counts: valid payments, reversed
--    or failed payments (not counted as paid), reversals and corrections.
-- 7. restore_deleted_purchases keeps the new columns (and allocation_id, which it dropped) when it puts payments back.
--
-- SECURITY
-- * Every function is SECURITY DEFINER with a pinned search_path and checks membership first; reversing needs the
--   Owner or Edit purchases (can_edit_purchases). purchase_payments stays SELECT-only to members, no client writes.
-- * Amounts come from the stored rows, never from the client; a reversal reverses exactly what was recorded.
-- * Payment amounts were already visible to members (purchase_payments RLS); nothing new is exposed.
--
-- ROLLBACK
--   DROP FUNCTION public.get_purchases_page(uuid, text, text, text, integer, integer, date, date, text, text, date, date),
--     public.get_purchase_totals(uuid, date, date, text, text, text, date, date);
--   re-run section 2 of carehub_20270412 (purchase_payment_status, get_purchases_page, get_purchase_totals and their
--   grants), restore_deleted_purchases from carehub_20270114 and record_purchase_payment from carehub_20261212 (after
--   DROP FUNCTION public.record_purchase_payment(uuid, numeric, text, date, text, text, text, text)), with their grants;
--   DROP FUNCTION public.reverse_purchase_payment(uuid, text, text, text, text),
--     public.get_purchase_payment_activity(uuid, date, date, text, text, text, integer, integer),
--     public.purchase_payment_rows(uuid, text, date, date, text, text, date, date), public.purchase_payment_state(numeric, numeric);
--   Reversal rows must be removed (and their purchases' amount_paid restored) before kind 'reversal' can be dropped
--   from the check. The added columns may stay (inert).
-- ─────────────────────────────────────────────────────────────────────────────

DO $pre$
BEGIN
  IF to_regprocedure('public.hr_today(uuid)') IS NULL THEN
    RAISE EXCEPTION 'carehub_20270420 needs hr_today: apply carehub_20270328_hr_employees first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'purchase_payments' AND column_name = 'allocation_id') THEN
    RAISE EXCEPTION 'carehub_20270420 needs purchase_payments.allocation_id: apply carehub_20270117_debt_and_supplier_accounts first';
  END IF;
  IF to_regprocedure('public.restore_deleted_purchases(uuid, uuid)') IS NULL THEN
    RAISE EXCEPTION 'carehub_20270420 needs restore_deleted_purchases: apply carehub_20270114_purchase_bulk_edit_delete first';
  END IF;
END
$pre$;

-- ── 1. Payment rows: reference, request key, status, reversal link ──────────────────────────────────────────
ALTER TABLE public.purchase_payments ADD COLUMN IF NOT EXISTS reference text;
ALTER TABLE public.purchase_payments ADD COLUMN IF NOT EXISTS request_key text;
ALTER TABLE public.purchase_payments ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'valid';
ALTER TABLE public.purchase_payments ADD COLUMN IF NOT EXISTS reverses_payment_id uuid;
ALTER TABLE public.purchase_payments ADD COLUMN IF NOT EXISTS reversed_at timestamptz;
ALTER TABLE public.purchase_payments ADD COLUMN IF NOT EXISTS reversed_by uuid;
ALTER TABLE public.purchase_payments ADD COLUMN IF NOT EXISTS reversal_reason text;

ALTER TABLE public.purchase_payments DROP CONSTRAINT IF EXISTS purchase_payments_kind_check;
ALTER TABLE public.purchase_payments ADD CONSTRAINT purchase_payments_kind_check
  CHECK (kind IN ('payment', 'at_purchase', 'before_history', 'correction', 'reversal'));
ALTER TABLE public.purchase_payments DROP CONSTRAINT IF EXISTS purchase_payments_amount_check;
ALTER TABLE public.purchase_payments ADD CONSTRAINT purchase_payments_amount_check
  CHECK (amount > 0 OR (kind IN ('correction', 'reversal') AND amount <> 0));
ALTER TABLE public.purchase_payments DROP CONSTRAINT IF EXISTS purchase_payments_reversal_shape;
ALTER TABLE public.purchase_payments ADD CONSTRAINT purchase_payments_reversal_shape
  CHECK (kind <> 'reversal' OR (amount < 0 AND reverses_payment_id IS NOT NULL));
ALTER TABLE public.purchase_payments DROP CONSTRAINT IF EXISTS purchase_payments_status_check;
ALTER TABLE public.purchase_payments ADD CONSTRAINT purchase_payments_status_check CHECK (status IN ('valid', 'reversed', 'failed'));
ALTER TABLE public.purchase_payments DROP CONSTRAINT IF EXISTS purchase_payments_reference_len;
ALTER TABLE public.purchase_payments ADD CONSTRAINT purchase_payments_reference_len CHECK (reference IS NULL OR length(reference) <= 100);
ALTER TABLE public.purchase_payments DROP CONSTRAINT IF EXISTS purchase_payments_request_key_len;
ALTER TABLE public.purchase_payments ADD CONSTRAINT purchase_payments_request_key_len CHECK (request_key IS NULL OR length(request_key) BETWEEN 8 AND 100);
ALTER TABLE public.purchase_payments DROP CONSTRAINT IF EXISTS purchase_payments_reversal_reason_len;
ALTER TABLE public.purchase_payments ADD CONSTRAINT purchase_payments_reversal_reason_len CHECK (reversal_reason IS NULL OR length(reversal_reason) <= 300);
ALTER TABLE public.purchase_payments DROP CONSTRAINT IF EXISTS purchase_payments_reverses_fk;
ALTER TABLE public.purchase_payments ADD CONSTRAINT purchase_payments_reverses_fk
  FOREIGN KEY (reverses_payment_id) REFERENCES public.purchase_payments(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;

CREATE UNIQUE INDEX IF NOT EXISTS purchase_payments_request_key_uniq ON public.purchase_payments (business_id, request_key) WHERE request_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS purchase_payments_one_reversal ON public.purchase_payments (reverses_payment_id) WHERE reverses_payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS purchase_payments_paid_on_idx ON public.purchase_payments (business_id, paid_on DESC, created_at DESC);

-- ── 4. Payment status from the payments ─────────────────────────────────────────────────────────────────────
-- Paid when nothing is outstanding (a purchase with a total of 0 owes nothing), Partially paid when something was
-- paid, otherwise Unpaid. Amounts in naira, compared to the kobo.
CREATE OR REPLACE FUNCTION public.purchase_payment_state(p_total numeric, p_paid numeric) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN round(coalesce(p_total, 0) - coalesce(p_paid, 0), 2) <= 0 THEN 'paid'
              WHEN round(coalesce(p_paid, 0), 2) > 0 THEN 'partial'
              ELSE 'unpaid' END
$$;

-- The purchases of a business with what was paid on each, from its payment rows: paid (every row, so a reversal
-- cancels the payment it undoes and a correction counts), outstanding, payment status, how many valid payments and the
-- last one's date, and what was paid in [p_paid_from, p_paid_to] (inclusive dates). The same selection as the list.
-- Not callable by API roles: the functions below check membership first.
CREATE OR REPLACE FUNCTION public.purchase_payment_rows(
  p_business_id uuid, p_search text, p_from date, p_to date, p_supplier_key text,
  p_payment_status text, p_paid_from date, p_paid_to date)
RETURNS TABLE (id uuid, supplier_name text, product_name text, quantity integer, cost_price numeric, total_cost numeric,
               amount_paid numeric, balance numeric, supply_date text, due_date text, expiry text, batch text, status text,
               notes text, created_at timestamp, edited_at timestamptz, edit_count integer, item_count integer,
               effective_date date, paid numeric, outstanding numeric, payment_status text, payment_count integer,
               last_paid_on date, period_paid numeric)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT x.id, x.supplier_name, x.product_name, x.quantity, x.cost_price, x.total_cost, x.amount_paid, x.balance,
         x.supply_date, x.due_date, x.expiry::text, x.batch, x.status, x.notes, x.created_at, x.edited_at, coalesce(x.edit_count, 0),
         CASE WHEN jsonb_typeof(x.items) = 'array' THEN jsonb_array_length(x.items) ELSE 0 END,
         x.eff, x.paid, greatest(round(coalesce(x.total_cost, 0) - x.paid, 2), 0), public.purchase_payment_state(x.total_cost, x.paid),
         x.cnt, x.last_paid, x.period_paid
    FROM (
      SELECT p.*, public.purchase_effective_date(p.supply_date, p.created_at) AS eff,
             coalesce(l.paid, 0) AS paid, coalesce(l.cnt, 0)::int AS cnt, l.last_paid, coalesce(l.period_paid, 0) AS period_paid,
             coalesce(l.in_period, false) AS in_period
        FROM public.purchases p
        LEFT JOIN LATERAL (
          SELECT round(sum(pp.amount), 2) AS paid,
                 count(*) FILTER (WHERE pp.kind IN ('payment', 'at_purchase', 'before_history') AND pp.status = 'valid') AS cnt,
                 max(pp.paid_on) FILTER (WHERE pp.kind IN ('payment', 'at_purchase', 'before_history') AND pp.status = 'valid') AS last_paid,
                 round(sum(pp.amount) FILTER (WHERE pp.kind IN ('payment', 'at_purchase', 'before_history') AND pp.status = 'valid'
                                               AND (p_paid_from IS NULL OR pp.paid_on >= p_paid_from)
                                               AND (p_paid_to IS NULL OR pp.paid_on <= p_paid_to)), 2) AS period_paid,
                 bool_or(pp.kind IN ('payment', 'at_purchase', 'before_history') AND pp.status = 'valid'
                         AND (p_paid_from IS NULL OR pp.paid_on >= p_paid_from)
                         AND (p_paid_to IS NULL OR pp.paid_on <= p_paid_to)) AS in_period
            FROM public.purchase_payments pp
           WHERE pp.purchase_id = p.id AND pp.business_id = p.business_id) l ON true
       WHERE p.business_id = p_business_id
         AND (p_search IS NULL OR p_search = '' OR p.supplier_name ILIKE '%' || p_search || '%' OR p.product_name ILIKE '%' || p_search || '%')
         AND (p_from IS NULL OR public.purchase_effective_date(p.supply_date, p.created_at) >= p_from)
         AND (p_to IS NULL OR public.purchase_effective_date(p.supply_date, p.created_at) <= p_to)
         AND (nullif(btrim(coalesce(p_supplier_key, '')), '') IS NULL OR lower(btrim(p.supplier_name)) = lower(btrim(p_supplier_key)))
    ) x
   WHERE (nullif(p_payment_status, '') IS NULL OR public.purchase_payment_state(x.total_cost, x.paid) = p_payment_status)
     AND ((p_paid_from IS NULL AND p_paid_to IS NULL) OR x.in_period)
$$;

-- ── 2. Record a payment: reference, request key, the business's day ─────────────────────────────────────────
-- The six-argument version is replaced (an overload would make PostgREST's named calls ambiguous). Positional calls
-- with six arguments (record_supplier_payment, record_account_payment) resolve to this one.
DROP FUNCTION IF EXISTS public.record_purchase_payment(uuid, numeric, text, date, text, text);
CREATE OR REPLACE FUNCTION public.record_purchase_payment(
  p_purchase_id uuid,
  p_amount      numeric,
  p_method      text DEFAULT 'Transfer',
  p_paid_on     date DEFAULT NULL,
  p_note        text DEFAULT NULL,
  p_staff_name  text DEFAULT NULL,
  p_reference   text DEFAULT NULL,
  p_request_key text DEFAULT NULL
) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  p          public.purchases%ROWTYPE;
  v_existing public.purchase_payments%ROWTYPE;
  v_amount   numeric(14,2);
  v_paid     numeric(14,2);
  v_bal      numeric(14,2);
  v_status   text;
  v_id       uuid;
  v_today    date;
  v_key      text := nullif(btrim(coalesce(p_request_key, '')), '');
  v_ref      text := nullif(btrim(coalesce(p_reference, '')), '');
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Enter an amount greater than zero.' USING ERRCODE = '22023';
  END IF;
  v_amount := round(p_amount, 2);
  IF v_key IS NOT NULL AND (length(v_key) < 8 OR length(v_key) > 100) THEN
    RAISE EXCEPTION 'This payment is missing its request reference. Reload the page and try again.' USING ERRCODE = '22023';
  END IF;
  IF v_ref IS NOT NULL AND length(v_ref) > 100 THEN
    RAISE EXCEPTION 'The payment reference can be up to 100 characters.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO p FROM public.purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND OR NOT (p.business_id IN (SELECT public.current_business_ids()) OR public.is_platform_admin()) THEN
    RAISE EXCEPTION 'Purchase not found.' USING ERRCODE = 'P0002';
  END IF;

  -- The same request again (a second tap, a retry after a lost answer): the payment already recorded.
  IF v_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('purchase_payment:' || p.business_id::text || ':' || v_key, 0));
    SELECT * INTO v_existing FROM public.purchase_payments WHERE business_id = p.business_id AND request_key = v_key;
    IF FOUND THEN
      IF v_existing.purchase_id <> p.id THEN
        RAISE EXCEPTION 'This payment reference was already used for another purchase. Reload the page and try again.' USING ERRCODE = '22023';
      END IF;
      RETURN json_build_object('payment_id', v_existing.id, 'purchase_id', p.id, 'amount', v_existing.amount,
                               'amount_paid', p.amount_paid, 'balance', p.balance, 'status', p.status,
                               'reference', v_existing.reference, 'paid_on', v_existing.paid_on, 'replayed', true);
    END IF;
  END IF;

  IF round(coalesce(p.balance, 0), 2) <= 0 THEN
    RAISE EXCEPTION 'This purchase is already fully paid.' USING ERRCODE = '22023';
  END IF;
  IF v_amount > round(p.balance, 2) THEN
    RAISE EXCEPTION 'The amount is more than the balance of %.', to_char(round(p.balance, 2), 'FM999,999,999,990.00') USING ERRCODE = '22023';
  END IF;
  IF coalesce(p_method, '') NOT IN ('Cash', 'Transfer', 'POS', 'Cheque', 'Other') THEN
    RAISE EXCEPTION 'Choose how the supplier was paid.' USING ERRCODE = '22023';
  END IF;
  v_today := public.hr_today(p.business_id);
  IF p_paid_on IS NOT NULL AND p_paid_on > v_today THEN
    RAISE EXCEPTION 'The payment date cannot be in the future.' USING ERRCODE = '22023';
  END IF;

  v_paid   := round(coalesce(p.amount_paid, 0) + v_amount, 2);
  v_bal    := greatest(round(p.balance - v_amount, 2), 0);
  v_status := CASE WHEN v_bal <= 0 THEN 'paid' ELSE 'partial' END;

  UPDATE public.purchases SET amount_paid = v_paid, balance = v_bal, status = v_status WHERE id = p.id;

  -- The "we owe" debt raised for this purchase on the Debts page moves with it.
  UPDATE public.debts
     SET amount_paid = round(coalesce(amount_paid, 0) + v_amount, 2),
         balance     = greatest(round(coalesce(balance, 0) - v_amount, 2), 0),
         status      = CASE WHEN round(coalesce(balance, 0) - v_amount, 2) <= 0 THEN 'paid' ELSE 'pending' END
   WHERE business_id = p.business_id AND source = 'purchase' AND source_ref = p.id::text
     AND coalesce(status, '') <> 'paid';

  INSERT INTO public.purchase_payments (business_id, purchase_id, supplier_name, amount, method, kind, paid_on, note, balance_after,
                                        recorded_by, staff_name, reference, request_key)
  VALUES (p.business_id, p.id, coalesce(nullif(btrim(p.supplier_name), ''), 'Unknown supplier'), v_amount, p_method, 'payment',
          coalesce(p_paid_on, v_today), nullif(btrim(p_note), ''), v_bal, auth.uid(), nullif(btrim(p_staff_name), ''), v_ref, v_key)
  RETURNING id INTO v_id;

  RETURN json_build_object('payment_id', v_id, 'purchase_id', p.id, 'amount', v_amount, 'amount_paid', v_paid, 'balance', v_bal,
                           'status', v_status, 'reference', v_ref, 'paid_on', coalesce(p_paid_on, v_today), 'replayed', false);
END $$;

-- ── 3. Reverse a payment (reversed, or failed: a bounced cheque, a transfer that did not arrive) ────────────
CREATE OR REPLACE FUNCTION public.reverse_purchase_payment(
  p_payment_id  uuid,
  p_reason      text,
  p_outcome     text DEFAULT 'reversed',
  p_request_key text DEFAULT NULL,
  p_staff_name  text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  pay      public.purchase_payments%ROWTYPE;
  leg      public.purchase_payments%ROWTYPE;
  p        public.purchases%ROWTYPE;
  v_debt   public.debts%ROWTYPE;
  v_key    text := nullif(btrim(coalesce(p_request_key, '')), '');
  v_reason text := btrim(coalesce(p_reason, ''));
  v_staff  text := nullif(btrim(coalesce(p_staff_name, '')), '');
  v_today  date;
  v_paid   numeric(14,2);
  v_bal    numeric(14,2);
  v_status text;
  v_rid    uuid;
  v_first  boolean := true;
  v_total  numeric(14,2) := 0;
  v_legs   jsonb := '[]'::jsonb;
  v_prev   public.purchase_payments%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to change payments.' USING ERRCODE = '42501'; END IF;
  IF coalesce(p_outcome, '') NOT IN ('reversed', 'failed') THEN
    RAISE EXCEPTION 'Say whether the payment was reversed or failed.' USING ERRCODE = '22023';
  END IF;
  IF length(v_reason) < 3 OR length(v_reason) > 300 THEN
    RAISE EXCEPTION 'Say why the payment is %, in 3 to 300 characters.', p_outcome USING ERRCODE = '22023';
  END IF;
  IF v_key IS NOT NULL AND (length(v_key) < 8 OR length(v_key) > 100) THEN
    RAISE EXCEPTION 'This change is missing its request reference. Reload the page and try again.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO pay FROM public.purchase_payments WHERE id = p_payment_id;
  IF NOT FOUND OR pay.business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Payment not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT (public.is_business_owner(pay.business_id) OR coalesce(public.can_edit_purchases(pay.business_id), false)) THEN
    RAISE EXCEPTION 'Only the Owner or someone allowed to edit purchases can reverse a payment.' USING ERRCODE = '42501';
  END IF;

  IF v_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('purchase_payment:' || pay.business_id::text || ':' || v_key, 0));
    SELECT * INTO v_prev FROM public.purchase_payments WHERE business_id = pay.business_id AND request_key = v_key;
    IF FOUND THEN
      IF v_prev.kind <> 'reversal' THEN
        RAISE EXCEPTION 'This request reference was already used. Reload the page and try again.' USING ERRCODE = '22023';
      END IF;
      RETURN jsonb_build_object('payment_id', v_prev.reverses_payment_id, 'reversal_id', v_prev.id, 'outcome',
                                (SELECT status FROM public.purchase_payments WHERE id = v_prev.reverses_payment_id),
                                'amount', -v_prev.amount, 'replayed', true);
    END IF;
  END IF;

  IF pay.kind NOT IN ('payment', 'at_purchase', 'before_history') THEN
    RAISE EXCEPTION 'Only a payment can be reversed. A correction or reversal is changed with Edit purchase.' USING ERRCODE = '22023';
  END IF;
  IF pay.status <> 'valid' OR EXISTS (SELECT 1 FROM public.purchase_payments WHERE reverses_payment_id = pay.id) THEN
    RAISE EXCEPTION 'This payment is already marked as %.', CASE WHEN pay.status = 'valid' THEN 'reversed' ELSE pay.status END USING ERRCODE = '22023';
  END IF;
  -- One payment over several purchases and hand-recorded debts (Supplier accounts): the debts' side has no reversal.
  IF pay.allocation_id IS NOT NULL AND to_regclass('public.debt_payments') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.debt_payments WHERE allocation_id = pay.allocation_id) THEN
      RAISE EXCEPTION 'This payment also settled other debts of the supplier, so it cannot be reversed here. Correct each purchase with Edit purchase.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  v_today := public.hr_today(pay.business_id);
  -- The payment itself, or every purchase it was split over (a supplier-account payment is reversed as a whole).
  FOR leg IN
    SELECT * FROM public.purchase_payments
     WHERE business_id = pay.business_id
       AND (id = pay.id OR (pay.allocation_id IS NOT NULL AND allocation_id = pay.allocation_id))
       AND kind IN ('payment', 'at_purchase', 'before_history') AND status = 'valid'
     ORDER BY created_at, id
     FOR UPDATE
  LOOP
    SELECT * INTO p FROM public.purchases WHERE id = leg.purchase_id FOR UPDATE;
    v_paid   := round(coalesce(p.amount_paid, 0) - leg.amount, 2);
    v_bal    := greatest(round(coalesce(p.total_cost, 0) - v_paid, 2), 0);
    v_status := CASE WHEN v_bal <= 0 THEN 'paid' WHEN v_paid > 0 THEN 'partial' ELSE 'pending' END;
    UPDATE public.purchases SET amount_paid = v_paid, balance = v_bal, status = v_status WHERE id = p.id;

    -- The "we owe" debt moves back with it; raised again when the purchase had none (it was paid in full).
    SELECT * INTO v_debt FROM public.debts
     WHERE business_id = p.business_id AND source = 'purchase' AND source_ref = p.id::text
     ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
    IF FOUND THEN
      UPDATE public.debts
         SET amount_paid = greatest(round(coalesce(amount_paid, 0) - leg.amount, 2), 0),
             balance     = greatest(round(coalesce(amount, 0) - greatest(round(coalesce(amount_paid, 0) - leg.amount, 2), 0), 2), 0),
             status      = CASE WHEN round(coalesce(amount, 0) - greatest(round(coalesce(amount_paid, 0) - leg.amount, 2), 0), 2) > 0
                                THEN 'pending' ELSE 'paid' END
       WHERE id = v_debt.id;
    ELSIF v_bal > 0 THEN
      INSERT INTO public.debts (business_id, direction, party_name, amount, amount_paid, balance, due_date, status, description, source, source_ref)
      VALUES (p.business_id, 'we_owe', p.supplier_name, coalesce(p.total_cost, 0), greatest(v_paid, 0), v_bal, coalesce(p.due_date, ''), 'pending',
              left('Purchase: ' || coalesce(p.product_name, 'Stock') || ': payment ' || p_outcome, 300), 'purchase', p.id::text);
    END IF;

    INSERT INTO public.purchase_payments (business_id, purchase_id, supplier_name, amount, method, kind, paid_on, note, balance_after,
                                          recorded_by, staff_name, reference, request_key, reverses_payment_id, allocation_id)
    VALUES (leg.business_id, leg.purchase_id, leg.supplier_name, -leg.amount, leg.method, 'reversal', v_today,
            left(CASE p_outcome WHEN 'failed' THEN 'Payment failed: ' ELSE 'Payment reversed: ' END || v_reason, 300), v_bal,
            auth.uid(), left(v_staff, 120), leg.reference, CASE WHEN v_first THEN v_key END, leg.id, leg.allocation_id)
    RETURNING id INTO v_rid;
    UPDATE public.purchase_payments
       SET status = p_outcome, reversed_at = now(), reversed_by = auth.uid(), reversal_reason = v_reason
     WHERE id = leg.id;

    v_first := false;
    v_total := v_total + leg.amount;
    v_legs := v_legs || jsonb_build_array(jsonb_build_object('payment_id', leg.id, 'reversal_id', v_rid, 'purchase_id', p.id,
                                                             'amount', leg.amount, 'amount_paid', v_paid, 'balance', v_bal, 'status', v_status));
  END LOOP;

  INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (auth.uid(), CASE WHEN public.is_business_owner(pay.business_id) THEN 'owner' ELSE 'staff' END, pay.business_id,
          'purchase_payment.' || p_outcome, 'purchase_payment', pay.id,
          jsonb_build_object('outcome', p_outcome, 'reason', v_reason, 'amount', v_total, 'staff_name', v_staff, 'legs', v_legs,
                             'allocation_id', pay.allocation_id));

  RETURN jsonb_build_object('payment_id', pay.id, 'outcome', p_outcome, 'amount', v_total, 'legs', v_legs, 'replayed', false);
END $$;

-- ── 5. The purchase list and its figures, with payment status and payment dates ────────────────────────────
DROP FUNCTION IF EXISTS public.get_purchases_page(uuid, text, text, text, integer, integer, date, date, text);
DROP FUNCTION IF EXISTS public.get_purchases_page(uuid, text, text, text, integer, integer, date, date, text, text);  -- carehub_20270412
DROP FUNCTION IF EXISTS public.get_purchases_page(uuid, text, text, text, integer, integer, date, date, text, text, date, date);
CREATE FUNCTION public.get_purchases_page(
  p_business_id uuid, p_search text DEFAULT NULL, p_month text DEFAULT NULL, p_year text DEFAULT NULL,
  p_offset integer DEFAULT 0, p_limit integer DEFAULT 50,
  p_from date DEFAULT NULL, p_to date DEFAULT NULL, p_supplier_key text DEFAULT NULL,
  p_payment_status text DEFAULT NULL, p_paid_from date DEFAULT NULL, p_paid_to date DEFAULT NULL)
RETURNS TABLE (id uuid, supplier_name text, product_name text, quantity integer, cost_price numeric, total_cost numeric,
               amount_paid numeric, balance numeric, supply_date text, due_date text, expiry text, batch text, status text,
               notes text, created_at timestamptz, edited_at timestamptz, edit_count integer, item_count integer,
               paid_valid numeric, outstanding numeric, payment_status text, payment_count integer, last_paid_on date,
               period_paid numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NOT (auth.role() = 'service_role' OR public.is_platform_admin() OR p_business_id IN (SELECT public.current_business_ids())) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  IF nullif(p_payment_status, '') IS NOT NULL AND p_payment_status NOT IN ('paid', 'partial', 'unpaid') THEN
    RAISE EXCEPTION 'Unknown payment status: %', p_payment_status USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT r.id, r.supplier_name, r.product_name, r.quantity, r.cost_price, r.total_cost, r.amount_paid, r.balance,
         r.supply_date, r.due_date, r.expiry, r.batch, r.status, r.notes, (r.created_at AT TIME ZONE 'UTC')::timestamptz,
         r.edited_at, r.edit_count, r.item_count, r.paid, r.outstanding, r.payment_status, r.payment_count, r.last_paid_on, r.period_paid
    FROM public.purchase_payment_rows(p_business_id, p_search, p_from, p_to, p_supplier_key, p_payment_status, p_paid_from, p_paid_to) r
   WHERE (p_month IS NULL OR p_month = '' OR r.created_at >= (p_month || '-01')::date)
     AND (p_month IS NULL OR p_month = '' OR r.created_at < ((p_month || '-01')::date + interval '1 month'))
     AND (p_year IS NULL OR p_year = '' OR r.created_at >= (p_year || '-01-01')::date)
     AND (p_year IS NULL OR p_year = '' OR r.created_at < ((p_year || '-01-01')::date + interval '1 year'))
   ORDER BY CASE WHEN p_paid_from IS NOT NULL OR p_paid_to IS NOT NULL THEN r.last_paid_on END DESC NULLS LAST,
            r.effective_date DESC, r.created_at DESC, r.id
  OFFSET p_offset LIMIT p_limit;
END $$;

-- The figures above the list for exactly the purchases it shows; the counts per payment status are for the same
-- selection without the status filter, so each filter shows how many it would list.
DROP FUNCTION IF EXISTS public.get_purchase_totals(uuid, date, date, text, text);
DROP FUNCTION IF EXISTS public.get_purchase_totals(uuid, date, date, text, text, text);  -- carehub_20270412
DROP FUNCTION IF EXISTS public.get_purchase_totals(uuid, date, date, text, text, text, date, date);
CREATE FUNCTION public.get_purchase_totals(
  p_business_id uuid, p_from date DEFAULT NULL, p_to date DEFAULT NULL, p_supplier_key text DEFAULT NULL, p_search text DEFAULT NULL,
  p_payment_status text DEFAULT NULL, p_paid_from date DEFAULT NULL, p_paid_to date DEFAULT NULL)
RETURNS TABLE (purchase_count bigint, total_paid numeric, total_owed numeric, total_amount numeric,
               paid_count bigint, partial_count bigint, unpaid_count bigint, period_paid numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NOT (auth.role() = 'service_role' OR public.is_platform_admin() OR p_business_id IN (SELECT public.current_business_ids())) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  IF nullif(p_payment_status, '') IS NOT NULL AND p_payment_status NOT IN ('paid', 'partial', 'unpaid') THEN
    RAISE EXCEPTION 'Unknown payment status: %', p_payment_status USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT count(*) FILTER (WHERE nullif(p_payment_status, '') IS NULL OR r.payment_status = p_payment_status)::bigint,
         coalesce(sum(r.paid) FILTER (WHERE nullif(p_payment_status, '') IS NULL OR r.payment_status = p_payment_status), 0)::numeric,
         coalesce(sum(r.outstanding) FILTER (WHERE nullif(p_payment_status, '') IS NULL OR r.payment_status = p_payment_status), 0)::numeric,
         coalesce(sum(r.total_cost) FILTER (WHERE nullif(p_payment_status, '') IS NULL OR r.payment_status = p_payment_status), 0)::numeric,
         count(*) FILTER (WHERE r.payment_status = 'paid')::bigint,
         count(*) FILTER (WHERE r.payment_status = 'partial')::bigint,
         count(*) FILTER (WHERE r.payment_status = 'unpaid')::bigint,
         coalesce(sum(r.period_paid) FILTER (WHERE nullif(p_payment_status, '') IS NULL OR r.payment_status = p_payment_status), 0)::numeric
    FROM public.purchase_payment_rows(p_business_id, p_search, p_from, p_to, p_supplier_key, NULL, p_paid_from, p_paid_to) r;
END $$;

-- ── 6. Payment activity: by the date the money moved ─────────────────────────────────────────────────────────
-- Every payment row dated in [p_from, p_to] (inclusive business dates; either may be null), newest first, paged, with
-- its purchase. The summary counts, for the same rows: valid payments (paid), payments later reversed or failed (not
-- counted as paid), the reversals and corrections dated in the range, and their net.
CREATE OR REPLACE FUNCTION public.get_purchase_payment_activity(
  p_business_id uuid, p_from date DEFAULT NULL, p_to date DEFAULT NULL, p_supplier_key text DEFAULT NULL,
  p_method text DEFAULT NULL, p_search text DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_limit  integer := least(greatest(coalesce(p_limit, 50), 1), 500);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to see payments.' USING ERRCODE = '42501'; END IF;
  IF p_business_id IS NULL OR p_business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'You can only see payments of a business you belong to.' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    RAISE EXCEPTION 'The start date must be on or before the end date.' USING ERRCODE = '22023';
  END IF;

  RETURN (
    WITH sel AS (
      SELECT pp.*, p.product_name, public.purchase_effective_date(p.supply_date, p.created_at) AS purchase_date, p.total_cost AS purchase_total
        FROM public.purchase_payments pp
        JOIN public.purchases p ON p.id = pp.purchase_id AND p.business_id = pp.business_id
       WHERE pp.business_id = p_business_id
         AND (p_from IS NULL OR pp.paid_on >= p_from)
         AND (p_to IS NULL OR pp.paid_on < p_to + 1)
         AND (nullif(btrim(coalesce(p_supplier_key, '')), '') IS NULL OR pp.supplier_key = lower(btrim(p_supplier_key)))
         AND (nullif(p_method, '') IS NULL OR pp.method = p_method)
         AND (nullif(btrim(coalesce(p_search, '')), '') IS NULL OR pp.supplier_name ILIKE '%' || btrim(p_search) || '%'
              OR p.product_name ILIKE '%' || btrim(p_search) || '%' OR coalesce(pp.reference, '') ILIKE '%' || btrim(p_search) || '%')
    ),
    page AS (
      SELECT s.id, s.purchase_id, s.supplier_name, s.amount, s.method, s.kind, s.status, s.paid_on, s.created_at, s.reference,
             s.note, s.staff_name, s.balance_after, s.reverses_payment_id, s.reversed_at, s.reversal_reason, s.allocation_id,
             s.product_name, s.purchase_date, s.purchase_total, l.paid AS purchase_paid,
             greatest(round(coalesce(s.purchase_total, 0) - l.paid, 2), 0) AS purchase_outstanding,
             public.purchase_payment_state(s.purchase_total, l.paid) AS purchase_payment_status
        FROM sel s
        CROSS JOIN LATERAL (SELECT coalesce(round(sum(x.amount), 2), 0) AS paid FROM public.purchase_payments x
                             WHERE x.purchase_id = s.purchase_id AND x.business_id = s.business_id) l
       ORDER BY s.paid_on DESC, s.created_at DESC, s.id
       OFFSET v_offset LIMIT v_limit
    )
    SELECT jsonb_build_object(
      'rows', (SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY g.paid_on DESC, g.created_at DESC, g.id), '[]'::jsonb) FROM page g),
      'total', (SELECT count(*) FROM sel), 'limit', v_limit, 'offset', v_offset, 'from', p_from, 'to', p_to,
      'summary', (SELECT jsonb_build_object(
           'payments_count', count(*) FILTER (WHERE kind IN ('payment', 'at_purchase', 'before_history') AND status = 'valid'),
           'paid_total', coalesce(round(sum(amount) FILTER (WHERE kind IN ('payment', 'at_purchase', 'before_history') AND status = 'valid'), 2), 0),
           'reversed_total', coalesce(round(sum(amount) FILTER (WHERE kind IN ('payment', 'at_purchase', 'before_history') AND status <> 'valid'), 2), 0),
           'reversed_count', count(*) FILTER (WHERE kind IN ('payment', 'at_purchase', 'before_history') AND status <> 'valid'),
           'reversals_total', coalesce(round(sum(amount) FILTER (WHERE kind = 'reversal'), 2), 0),
           'corrections_total', coalesce(round(sum(amount) FILTER (WHERE kind = 'correction'), 2), 0),
           'net_total', coalesce(round(sum(amount), 2), 0),
           'purchases_paid', count(DISTINCT purchase_id) FILTER (WHERE kind IN ('payment', 'at_purchase', 'before_history') AND status = 'valid'),
           'by_method', coalesce((SELECT jsonb_agg(jsonb_build_object('method', m.method, 'total', m.total) ORDER BY m.total DESC, m.method)
                                    FROM (SELECT method, round(sum(amount), 2) AS total FROM sel
                                           WHERE kind IN ('payment', 'at_purchase', 'before_history') AND status = 'valid'
                                           GROUP BY method) m), '[]'::jsonb))
           FROM sel)));
END $$;

-- ── 7. Restore keeps every payment column ────────────────────────────────────────────────────────────────────
-- carehub_20270114's restore_deleted_purchases, unchanged except the payment columns it puts back.
create or replace function public.restore_deleted_purchases(p_business_id uuid, p_deletion_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r            record;
  v_claims     text := current_setting('request.jwt.claims', true);
  v_actor      uuid := auth.uid();
  v_actor_name text;
  v_owner      boolean;
  v_row        public.purchases%rowtype;
  d            jsonb;
  s            jsonb;
  v_restored   int := 0;
  v_skipped_back int := 0;
  v_skipped    jsonb := '[]';
begin
  if not (public.member_can_delete(p_business_id) and public.can_edit_purchases(p_business_id)) then
    raise exception 'DELETE_NOT_ALLOWED: only the owner, or a role allowed to delete and to edit purchases, can restore purchases' using errcode = '42501';
  end if;
  if not exists (select 1 from public.deleted_purchases where business_id = p_business_id and deletion_id = p_deletion_id) then
    raise exception 'RESTORE_NOT_FOUND: that deletion was not found' using errcode = 'P0002';
  end if;
  v_owner := public.is_business_owner(p_business_id);
  select coalesce(nullif(st.full_name, ''), auth.email()) into v_actor_name
    from (select 1) one left join public.staff st
      on st.business_id = p_business_id and st.status = 'active' and lower(st.email) = lower(auth.email());

  for r in
    select x.id, x.purchase_id, x.purchase, x.payments, x.debts, x.stock, x.supplier_name
      from public.deleted_purchases x
     where x.business_id = p_business_id and x.deletion_id = p_deletion_id and x.restored_at is null
     order by x.supplier_name, x.id
     for update
  loop
    if exists (select 1 from public.purchases where id = r.purchase_id) then
      v_skipped_back := v_skipped_back + 1;
      continue;
    end if;
    v_row := jsonb_populate_record(null::public.purchases, r.purchase);
    begin
      -- Inserted with nothing paid (no "at purchase" payment is invented) and without the request's identity (the
      -- recorded-by stamp keeps the original recorder); the identity is put back at once.
      perform set_config('request.jwt.claims', '', true);
      insert into public.purchases select (jsonb_populate_record(null::public.purchases, r.purchase || jsonb_build_object('amount_paid', 0))).*;
      for d in select value from jsonb_array_elements(r.debts) loop
        continue when exists (select 1 from public.debts where id = (d ->> 'id')::uuid);
        if nullif(d ->> 'client_id', '') is not null
           and not exists (select 1 from public.clients c where c.id = (d ->> 'client_id')::uuid) then
          d := d || jsonb_build_object('client_id', null);
        end if;
        insert into public.debts select (jsonb_populate_record(null::public.debts, d)).*;
      end loop;
      perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);

      -- supplier_key is generated from supplier_name, so it is left out.
      -- carehub_20270420: with reference, request key, status and reversal link (and allocation_id), so a restored
      -- purchase keeps its payments exactly as they were.
      insert into public.purchase_payments (id, business_id, purchase_id, supplier_name, amount, method, kind, paid_on, note,
                                            balance_after, recorded_by, staff_name, created_at, allocation_id, reference,
                                            request_key, status, reverses_payment_id, reversed_at, reversed_by, reversal_reason)
      select x.id, x.business_id, x.purchase_id, x.supplier_name, x.amount, x.method, x.kind, x.paid_on, x.note,
             x.balance_after, x.recorded_by, x.staff_name, x.created_at, x.allocation_id, x.reference,
             x.request_key, coalesce(x.status, 'valid'), x.reverses_payment_id, x.reversed_at, x.reversed_by, x.reversal_reason
        from jsonb_array_elements(r.payments) p, jsonb_populate_record(null::public.purchase_payments, p) x;
      if coalesce(v_row.amount_paid, 0) <> 0 then
        update public.purchases set amount_paid = v_row.amount_paid where id = r.purchase_id;
      end if;

      -- The stock goes back into the batch it was taken from.
      for s in select value from jsonb_array_elements(r.stock) loop
        begin
          perform public.apply_stock_change(
            p_business_id, (s ->> 'product_id')::uuid, (s ->> 'qty')::int, 'correction', nullif(s ->> 'batch_id', '')::uuid,
            'purchase_edit', r.purchase_id::text, s ->> 'line_id', 'Purchase from ' || r.supplier_name || ' restored',
            'purchase_restore:' || p_deletion_id || ':' || (s ->> 'line_id') || ':' || (s ->> 'product_id'), v_actor_name);
        exception when check_violation or no_data_found then
          raise exception 'SKIP|%', coalesce(s ->> 'name', '');
        end;
      end loop;

      update public.deleted_purchases set restored_at = now(), restored_by = v_actor where id = r.id;
      v_restored := v_restored + 1;
    exception when raise_exception then
      perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
      if sqlerrm not like 'SKIP|%' then raise; end if;
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('id', r.purchase_id, 'name', r.supplier_name,
                                                                     'product', substr(sqlerrm, 6)));
    end;
  end loop;

  if v_restored > 0 then
    insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
    values (v_actor, case when v_owner then 'owner' else 'staff' end, p_business_id, 'purchases.restored', 'deletion', p_deletion_id,
            jsonb_build_object('restored', v_restored, 'skipped_already_back', v_skipped_back, 'skipped_stock', jsonb_array_length(v_skipped)));
  end if;

  return jsonb_build_object('restored', v_restored, 'skipped_already_back', v_skipped_back,
                            'skipped_stock', jsonb_array_length(v_skipped), 'skipped', v_skipped);
end $$;

-- ── Grants ──────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.purchase_payment_state(numeric, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_payment_rows(uuid, text, date, date, text, text, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_purchase_payment(uuid, numeric, text, date, text, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reverse_purchase_payment(uuid, text, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_purchases_page(uuid, text, text, text, integer, integer, date, date, text, text, date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_purchase_totals(uuid, date, date, text, text, text, date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_purchase_payment_activity(uuid, date, date, text, text, text, integer, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.restore_deleted_purchases(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_purchase_payment(uuid, numeric, text, date, text, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reverse_purchase_payment(uuid, text, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_purchases_page(uuid, text, text, text, integer, integer, date, date, text, text, date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_purchase_totals(uuid, date, date, text, text, text, date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_purchase_payment_activity(uuid, date, date, text, text, text, integer, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.restore_deleted_purchases(uuid, uuid) TO authenticated;

-- ── VERIFY (run after applying; each should return true) ────────────────────────────────────────────────────
-- SELECT count(*) = 1 FROM pg_proc WHERE proname = 'record_purchase_payment' AND pronamespace = 'public'::regnamespace;
-- SELECT count(*) = 1 FROM pg_proc WHERE proname = 'get_purchases_page' AND pronamespace = 'public'::regnamespace;
-- SELECT count(*) = 1 FROM pg_proc WHERE proname = 'get_purchase_totals' AND pronamespace = 'public'::regnamespace;
-- SELECT NOT has_function_privilege('anon', 'public.reverse_purchase_payment(uuid, text, text, text, text)', 'EXECUTE');
-- SELECT NOT EXISTS (SELECT 1 FROM public.purchases p WHERE round(coalesce(p.amount_paid, 0), 2) <>
--   (SELECT coalesce(round(sum(x.amount), 2), 0) FROM public.purchase_payments x WHERE x.purchase_id = p.id));
--   (the last: every purchase's amount paid equals its payment rows; a false lists purchases whose history is incomplete)
--
-- ── PRE-APPLY (read-only, before applying): purchases whose payment status would change ─────────────────────
-- carehub_20270412 reads the status from the stored figures; this migration from the payment rows. Expect 0 rows; any
-- row is a purchase whose payment history does not add up to its amount paid (see the last VERIFY query) and should be
-- looked at before applying, because its status on the list will change.
-- SELECT p.business_id, p.id, p.total_cost, p.amount_paid, p.balance, p.status,
--        public.purchase_payment_status(p.balance, p.amount_paid, p.status) AS status_now,
--        coalesce((SELECT round(sum(x.amount), 2) FROM public.purchase_payments x WHERE x.purchase_id = p.id), 0) AS paid_by_rows
--   FROM public.purchases p
--  WHERE public.purchase_payment_status(p.balance, p.amount_paid, p.status) <>
--        CASE WHEN round(coalesce(p.total_cost, 0) - coalesce((SELECT sum(x.amount) FROM public.purchase_payments x WHERE x.purchase_id = p.id), 0), 2) <= 0 THEN 'paid'
--             WHEN round(coalesce((SELECT sum(x.amount) FROM public.purchase_payments x WHERE x.purchase_id = p.id), 0), 2) > 0 THEN 'partial'
--             ELSE 'unpaid' END;
