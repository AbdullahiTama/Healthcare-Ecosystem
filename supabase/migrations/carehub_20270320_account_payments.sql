-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270320_account_payments
-- Consolidated receivable and payable accounts: one row per customer / supplier, a profile with every transaction and
-- payment, and ONE payment recorded across the transactions the person chooses, with traceable allocations.
-- Business feedback 2026-12 (Al-Jazeera Pharmacy and Cosmetics), items 1 and 2.
-- Docs:  docs/architecture/CAREHUB_DEBT_ACCOUNT_CONSOLIDATION.md
-- Tests: apps/carefind/src/test/debts/accountPayments.db.test.js (PGlite)
--
-- Status: APPLIED 2026-12-16 (version 20261216150225), owner's go-ahead. Before applying, the live supplier functions
-- were found to carry carehub_20270120's client_id IS NULL rule (patched in place, so not in the 20270117 file); this
-- file was corrected to keep it before it was applied. Live probe (rolled back): get_receivable_accounts outstanding =
-- open owes_us balances (248,400.00 over 17 accounts); one payment over two credit sales wrote 2 sale_payments rows,
-- moved each sale and its debt, balance_after correct, one audit row; replay returned the same payment; an amount
-- above a balance and a cheque on a credit sale refused; a stranger: "Account not found", 0 accounts visible.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * Receivables listed one row per credit sale / debt: a customer with 12 credit sales showed 12 rows and their real
--   balance was nowhere. A payment for several of them had to be recorded one by one.
-- * Payables had supplier accounts (carehub_20270117) but a supplier payment could only be spread oldest first; the
--   pharmacy needs to say which invoices a payment settles, with a reference (bank transfer, cheque number).
--
-- WHAT
-- 1. account_payments: one row per account payment (receivable or payable): party, amount, method, date, reference,
--    note, staff, idempotency key, and allocations [{ kind, id, amount, balance_after, payment_row_id, sale_id }].
--    Each underlying ledger row (sale_payments / debt_payments / purchase_payments) is written by the function that
--    already owns it, so a credit sale, its debt, the till, a purchase and its debt move exactly as a single payment
--    on that item would. debt_payments / purchase_payments rows carry allocation_id = account_payments.id; sale_payments
--    is append-only and has no such column, so its row id is kept in the allocation instead.
-- 2. Customer identity: a receivable belongs to the customer profile it is linked to (debts.client_id, else the credit
--    sale's client_id): account key 'client:<uuid>'. Records linked to no profile are grouped by exact name among
--    unlinked records only: 'name:<lower(btrim(name))>'. Two profiles that share a name are NEVER merged.
-- 3. get_receivable_accounts(business) and get_receivable_activity(business, account_key): SECURITY INVOKER, so RLS on
--    debts, sales, sale_payments, debt_payments and clients decides what is returned.
-- 4. record_account_payment(business, direction, party_key, allocations, method, paid_on, reference, note, request_key):
--      * all or nothing, in one transaction;
--      * every item must belong to that party (customer key or supplier key) and to the business;
--      * each allocation > 0 and <= that item's outstanding balance, read AFTER the item is locked; items distinct;
--      * idempotent on request_key (8-100 chars, unique per business): a retry returns the first payment; serialised
--        by a transaction advisory lock on (business, key), so two copies cannot both record;
--      * locks: sales, then debts, then purchases, each in id order (record_sale_payment locks the sale then its debt,
--        so this order cannot deadlock against it);
--      * credit sales go through record_sale_payment (Cash / Transfer / POS only; the till ledger records the time the
--        money was entered, so a backdated date is refused for them), hand-recorded debts through record_debt_payment,
--        purchases through record_purchase_payment;
--      * staff: from pos_actor (the signed-in person), never from the client; audited ('account.payment_recorded').
-- 5. get_supplier_accounts gains last_payment_at (a column added at the end; dropped and re-created, same grants) and
--    get_supplier_activity returns each purchase's lines, so the supplier profile shows products, quantities and
--    unit costs. Both keep carehub_20270120's rule (applied live to these functions in place, so it is not in
--    the 20270117 file): a manual "we_owe" debt linked to a customer (client_id set, a client opening balance) is
--    never a supplier's record. record_account_payment applies the same rule to payables. Both stay SECURITY INVOKER: what a member can read of purchases is unchanged.
--
-- SECURITY
-- * No access widened: who may pay is who may already pay each item (a member of the business; platform admins are
--   not included). Reads stay under RLS (invoker functions).
-- * record_account_payment: SECURITY DEFINER, search_path public, pg_temp, membership first ("not found" for anyone
--   else), EXECUTE authenticated only.
-- * account_payments: RLS select for members; no INSERT / UPDATE / DELETE for API roles; UPDATE refused for everyone.
-- * Money is numeric(14,2) throughout; no floating point.
--
-- ROLLBACK
--   DROP FUNCTION public.record_account_payment(uuid, text, text, jsonb, text, date, text, text, text);
--   DROP FUNCTION public.get_receivable_activity(uuid, text); DROP FUNCTION public.get_receivable_accounts(uuid);
--   DROP FUNCTION public.receivable_account_key(uuid, text);
--   Re-run section E of carehub_20270117_debt_and_supplier_accounts.sql (get_supplier_accounts / activity; drop the
--   new get_supplier_accounts first: its return type differs).
--   account_payments may stay (read by nothing) or be dropped (the underlying ledgers keep every payment).
--
-- PROBE AFTER APPLYING (rolled back): get_receivable_accounts totals equal the sum of open owes_us debts; two clients
-- sharing a name are two accounts; a payment over two credit sales and a manual debt writes 2 sale_payments + 1
-- debt_payments row and one account_payments row; the same request_key again returns replayed; an amount above an
-- item's balance and an item of another customer are refused with nothing written; another business: not found.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Account payments ────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.account_payments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  direction    text NOT NULL CHECK (direction IN ('receivable', 'payable')),
  party_key    text NOT NULL CHECK (length(party_key) BETWEEN 1 AND 260),
  party_name   text,
  client_id    uuid,
  amount       numeric(14,2) NOT NULL CHECK (amount > 0),
  method       text NOT NULL CHECK (method IN ('Cash', 'Transfer', 'POS', 'Cheque', 'Other')),
  paid_on      date NOT NULL,
  reference    text CHECK (reference IS NULL OR length(reference) <= 100),
  note         text CHECK (note IS NULL OR length(note) <= 300),
  allocations  jsonb NOT NULL CHECK (jsonb_typeof(allocations) = 'array'),
  recorded_by  uuid,
  staff_id     uuid,
  staff_name   text,
  request_key  text NOT NULL CHECK (length(request_key) BETWEEN 8 AND 100),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT account_payments_request_key_uniq UNIQUE (business_id, request_key)
);
CREATE INDEX IF NOT EXISTS account_payments_party ON public.account_payments (business_id, direction, party_key, created_at DESC);
COMMENT ON TABLE public.account_payments IS
  'One payment on a customer or supplier account, spread over chosen transactions (allocations). Written only by '
  'record_account_payment; the item ledgers hold the money. carehub_20270320.';

ALTER TABLE public.account_payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "account payments of own business" ON public.account_payments;
CREATE POLICY "account payments of own business" ON public.account_payments FOR SELECT
  USING (business_id IN (SELECT public.current_business_ids()));
REVOKE ALL ON public.account_payments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.account_payments TO authenticated;
GRANT ALL ON public.account_payments TO service_role;

CREATE OR REPLACE FUNCTION public.account_payments_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'An account payment is a permanent record and cannot be changed' USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION public.account_payments_append_only() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS account_payments_append_only ON public.account_payments;
CREATE TRIGGER account_payments_append_only BEFORE UPDATE ON public.account_payments
  FOR EACH ROW EXECUTE FUNCTION public.account_payments_append_only();

-- ── 2. Customer account key ────────────────────────────────────────────────────────────────────────────────────
-- The linked profile when there is one; otherwise the exact name, among unlinked records only.
CREATE OR REPLACE FUNCTION public.receivable_account_key(p_client_id uuid, p_name text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN p_client_id IS NOT NULL THEN 'client:' || p_client_id::text
              ELSE 'name:' || lower(btrim(coalesce(p_name, ''))) END
$$;
GRANT EXECUTE ON FUNCTION public.receivable_account_key(uuid, text) TO authenticated, service_role;

-- ── 3. Receivable accounts ─────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_receivable_accounts(p_business_id uuid)
RETURNS TABLE (account_key text, client_id uuid, name text, phone text, linked boolean, txn_count bigint, open_count bigint,
               credit_total numeric, paid_total numeric, outstanding numeric, first_at timestamp, last_activity_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
  WITH items AS (
    SELECT d.id, coalesce(d.client_id, s.client_id) AS cid, d.party_name, d.created_at,
           round(coalesce(d.amount, 0), 2) AS amount, round(coalesce(d.amount_paid, 0), 2) AS paid,
           round(greatest(coalesce(d.balance, 0), 0), 2) AS bal,
           CASE WHEN s.id IS NOT NULL
                THEN (SELECT max(sp.received_at) FROM public.sale_payments sp WHERE sp.sale_id = s.id)
                ELSE (SELECT max(dp.created_at) FROM public.debt_payments dp WHERE dp.debt_id = d.id) END AS paid_at
      FROM public.debts d
      LEFT JOIN LATERAL (
        SELECT x.id, x.client_id FROM public.sales x
         WHERE d.source = 'credit_sale' AND x.business_id = d.business_id AND x.txn_no = d.source_ref
         ORDER BY x.created_at DESC LIMIT 1) s ON true
     WHERE d.business_id = p_business_id AND d.direction = 'owes_us'
  )
  SELECT public.receivable_account_key(i.cid, i.party_name),
         i.cid,
         coalesce(max(c.full_name), (array_agg(nullif(btrim(i.party_name), '') ORDER BY i.created_at DESC NULLS LAST)
                                      FILTER (WHERE nullif(btrim(i.party_name), '') IS NOT NULL))[1], 'No name'),
         max(c.phone),
         i.cid IS NOT NULL,
         count(*), count(*) FILTER (WHERE i.bal > 0),
         coalesce(sum(i.amount), 0), coalesce(sum(i.paid), 0), coalesce(sum(i.bal), 0),
         min(i.created_at),
         greatest(max(i.created_at) AT TIME ZONE 'UTC', max(i.paid_at))
    FROM items i
    LEFT JOIN public.clients c ON c.id = i.cid
   GROUP BY 1, 2, 5
   ORDER BY coalesce(sum(i.bal), 0) DESC, 3
$$;
REVOKE ALL ON FUNCTION public.get_receivable_accounts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_receivable_accounts(uuid) TO authenticated, service_role;

-- One customer account: every transaction with its products, and every payment with the transaction's balance after it.
CREATE OR REPLACE FUNCTION public.get_receivable_activity(p_business_id uuid, p_account_key text)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
  WITH items AS (
    SELECT d.*, s.id AS sale_id, s.txn_no AS sale_txn, s.items AS sale_items, s.subtotal AS sale_subtotal,
           s.discount AS sale_discount, s.total AS sale_total, s.refunded_amount AS sale_refunded, s.created_at AS sale_at
      FROM public.debts d
      LEFT JOIN LATERAL (
        SELECT x.* FROM public.sales x
         WHERE d.source = 'credit_sale' AND x.business_id = d.business_id AND x.txn_no = d.source_ref
         ORDER BY x.created_at DESC LIMIT 1) s ON true
     WHERE d.business_id = p_business_id AND d.direction = 'owes_us'
       AND public.receivable_account_key(coalesce(d.client_id, s.client_id), d.party_name) = p_account_key
  ),
  pays AS (
    SELECT 'sale' AS source, sp.id, i.id AS debt_id, i.sale_id, i.sale_txn AS txn_no, sp.kind, sp.method,
           round(sp.amount, 2) AS amount, sp.received_at AS at, (sp.received_at AT TIME ZONE 'Africa/Lagos')::date AS paid_on,
           sp.staff_name, sp.note,
           round(greatest(coalesce(i.sale_total, i.amount, 0) - least(
             sum(CASE WHEN sp.kind IN ('sale', 'collection') THEN sp.amount ELSE 0 END)
               OVER (PARTITION BY sp.sale_id ORDER BY sp.received_at, sp.id), coalesce(i.sale_total, i.amount, 0)), 0), 2) AS balance_after,
           ap.id AS account_payment_id, ap.reference
      FROM items i
      JOIN public.sale_payments sp ON sp.sale_id = i.sale_id
      LEFT JOIN LATERAL (
        SELECT a.id, a.reference FROM public.account_payments a
         WHERE a.business_id = p_business_id AND a.direction = 'receivable'
           AND a.allocations @> jsonb_build_array(jsonb_build_object('payment_row_id', sp.id::text)) LIMIT 1) ap ON true
    UNION ALL
    SELECT 'debt', dp.id, i.id, NULL, NULL, dp.kind, dp.method, round(dp.amount, 2), dp.created_at, dp.paid_on,
           dp.staff_name, dp.note, round(dp.balance_after, 2), ap.id, ap.reference
      FROM items i
      JOIN public.debt_payments dp ON dp.debt_id = i.id
      LEFT JOIN public.account_payments ap ON ap.id = dp.allocation_id
  )
  SELECT jsonb_build_object(
    'transactions', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', i.id, 'kind', CASE WHEN i.sale_id IS NOT NULL THEN 'credit_sale' ELSE 'debt' END,
        'sale_id', i.sale_id, 'txn_no', i.sale_txn, 'date', coalesce(i.sale_at, i.created_at),
        'description', coalesce(nullif(i.description, ''), CASE WHEN i.sale_id IS NOT NULL THEN 'Credit sale' ELSE 'Debt' END),
        'items', CASE WHEN i.sale_id IS NOT NULL THEN public.sale_lines(i.sale_items) ELSE '[]'::jsonb END,
        'subtotal', i.sale_subtotal, 'discount', i.sale_discount, 'refunded', i.sale_refunded,
        'amount', round(coalesce(i.amount, 0), 2), 'paid', round(coalesce(i.amount_paid, 0), 2),
        'balance', round(greatest(coalesce(i.balance, 0), 0), 2), 'due_date', i.due_date, 'status', i.status,
        'client_id', i.client_id, 'party_name', i.party_name)
        ORDER BY coalesce(i.sale_at, i.created_at), i.id) FROM items i), '[]'::jsonb),
    'payments', coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.at, p.id) FROM pays p), '[]'::jsonb))
$$;
REVOKE ALL ON FUNCTION public.get_receivable_activity(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_receivable_activity(uuid, text) TO authenticated, service_role;

-- ── 4. Supplier accounts: last payment, purchase lines ────────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.get_supplier_accounts(uuid);
CREATE FUNCTION public.get_supplier_accounts(p_business_id uuid)
RETURNS TABLE (supplier_key text, supplier_name text, purchase_count bigint, supply_count bigint, supplied_total numeric,
               paid_total numeric, balance numeric, open_count bigint, mismatch_count bigint, last_supply_at timestamp,
               last_payment_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
  WITH items AS (
    SELECT lower(btrim(coalesce(p.supplier_name, ''))) AS k, nullif(btrim(p.supplier_name), '') AS name, true AS is_purchase,
           round(coalesce(p.total_cost, 0), 2) AS supplied, round(coalesce(p.amount_paid, 0), 2) AS paid,
           round(greatest(coalesce(p.balance, 0), 0), 2) AS bal, p.created_at AS at,
           (SELECT max(pp.created_at) FROM public.purchase_payments pp WHERE pp.purchase_id = p.id) AS paid_at
      FROM public.purchases p
     WHERE p.business_id = p_business_id
    UNION ALL
    SELECT lower(btrim(coalesce(d.party_name, ''))), nullif(btrim(d.party_name), ''), false,
           round(coalesce(d.amount, 0), 2), round(coalesce(d.amount_paid, 0), 2), round(greatest(coalesce(d.balance, 0), 0), 2), d.created_at,
           (SELECT max(dp.created_at) FROM public.debt_payments dp WHERE dp.debt_id = d.id)
      FROM public.debts d
     WHERE d.business_id = p_business_id AND d.direction = 'we_owe' AND coalesce(d.source, 'manual') = 'manual' AND d.client_id IS NULL
  )
  SELECT k,
         coalesce((array_agg(name ORDER BY at DESC NULLS LAST) FILTER (WHERE name IS NOT NULL))[1], 'No supplier name'),
         count(*) FILTER (WHERE is_purchase),
         count(*) FILTER (WHERE NOT is_purchase),
         coalesce(sum(supplied), 0), coalesce(sum(paid), 0), coalesce(sum(bal), 0),
         count(*) FILTER (WHERE bal > 0),
         count(*) FILTER (WHERE abs(supplied - paid - bal) > 0.005),
         max(at),
         max(paid_at)
    FROM items
   GROUP BY k
   ORDER BY coalesce(sum(bal), 0) DESC, 2
$$;
REVOKE ALL ON FUNCTION public.get_supplier_accounts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_supplier_accounts(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_supplier_activity(p_business_id uuid, p_supplier_key text)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'supplies', coalesce((
      SELECT jsonb_agg(s ORDER BY s.created_at DESC, s.id) FROM (
        SELECT 'purchase' AS kind, p.id, p.supplier_name AS party_name, p.supply_date AS date, p.created_at,
               coalesce(nullif(p.product_name, ''), 'Purchase') AS description,
               CASE WHEN jsonb_typeof(p.items) = 'array' THEN jsonb_array_length(p.items) ELSE NULL END AS lines,
               round(coalesce(p.total_cost, 0), 2) AS amount, round(coalesce(p.amount_paid, 0), 2) AS paid,
               round(greatest(coalesce(p.balance, 0), 0), 2) AS balance, p.due_date, p.status, NULL::text AS ref,
               CASE WHEN jsonb_typeof(p.items) = 'array' THEN p.items ELSE NULL END AS items,
               p.product_name, p.quantity
          FROM public.purchases p
         WHERE p.business_id = p_business_id AND lower(btrim(coalesce(p.supplier_name, ''))) = lower(btrim(coalesce(p_supplier_key, '')))
        UNION ALL
        SELECT 'supply', d.id, d.party_name, d.created_at::date::text, d.created_at,
               coalesce(nullif(d.description, ''), 'Supply record'), NULL,
               round(coalesce(d.amount, 0), 2), round(coalesce(d.amount_paid, 0), 2), round(greatest(coalesce(d.balance, 0), 0), 2),
               d.due_date, d.status, nullif(d.source_ref, ''), NULL::jsonb, NULL::text, NULL::integer
          FROM public.debts d
         WHERE d.business_id = p_business_id AND d.direction = 'we_owe' AND coalesce(d.source, 'manual') = 'manual' AND d.client_id IS NULL
           AND lower(btrim(coalesce(d.party_name, ''))) = lower(btrim(coalesce(p_supplier_key, '')))
      ) s), '[]'),
    'payments', coalesce((
      SELECT jsonb_agg(x ORDER BY x.paid_on DESC, x.created_at DESC, x.id) FROM (
        SELECT 'purchase' AS source, pp.id, pp.purchase_id AS item_id, pp.amount, pp.method, pp.kind, pp.paid_on, pp.note,
               pp.balance_after, pp.staff_name, pp.allocation_id, pp.created_at, ap.reference AS reference,
               (ap.id IS NOT NULL) AS chosen_items
          FROM public.purchase_payments pp
          JOIN public.purchases p ON p.id = pp.purchase_id
          LEFT JOIN public.account_payments ap ON ap.id = pp.allocation_id
         WHERE p.business_id = p_business_id AND lower(btrim(coalesce(p.supplier_name, ''))) = lower(btrim(coalesce(p_supplier_key, '')))
        UNION ALL
        SELECT 'supply', dp.id, dp.debt_id, dp.amount, dp.method, dp.kind, dp.paid_on, dp.note,
               dp.balance_after, dp.staff_name, dp.allocation_id, dp.created_at, ap.reference, (ap.id IS NOT NULL)
          FROM public.debt_payments dp
          JOIN public.debts d ON d.id = dp.debt_id
          LEFT JOIN public.account_payments ap ON ap.id = dp.allocation_id
         WHERE d.business_id = p_business_id AND d.direction = 'we_owe' AND coalesce(d.source, 'manual') = 'manual' AND d.client_id IS NULL
           AND lower(btrim(coalesce(d.party_name, ''))) = lower(btrim(coalesce(p_supplier_key, '')))
      ) x), '[]'))
$$;
REVOKE ALL ON FUNCTION public.get_supplier_activity(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_supplier_activity(uuid, text) TO authenticated, service_role;

-- ── 5. One payment across chosen transactions ──────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.record_account_payment(
  p_business_id uuid,
  p_direction   text,
  p_party_key   text,
  p_allocations jsonb,
  p_method      text,
  p_paid_on     date DEFAULT NULL,
  p_reference   text DEFAULT NULL,
  p_note        text DEFAULT NULL,
  p_request_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_key      text := nullif(btrim(coalesce(p_request_key, '')), '');
  v_party    text := btrim(coalesce(p_party_key, ''));
  v_method   text := nullif(btrim(coalesce(p_method, '')), '');
  v_ref      text := nullif(left(btrim(coalesce(p_reference, '')), 100), '');
  v_note     text := nullif(left(btrim(coalesce(p_note, '')), 300), '');
  v_paid_on  date := coalesce(p_paid_on, (now() AT TIME ZONE 'Africa/Lagos')::date);
  v_prior    public.account_payments%ROWTYPE;
  v_allocs   jsonb;
  v_n        integer;
  v_distinct integer;
  v_line_note text;
  v_total    numeric(14,2);
  v_actor    record;
  v_owner    boolean;
  v_id       uuid := gen_random_uuid();
  v_out      jsonb := '[]';
  v_result   jsonb;
  v_row      uuid;
  v_bal      numeric(14,2);
  v_name     text;
  v_client   uuid;
  v_has_sale boolean := false;
  v_label    text;
  a          record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to record a payment.' USING ERRCODE = '42501'; END IF;
  IF p_business_id IS NULL OR p_business_id NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'Account not found.' USING ERRCODE = 'P0002';
  END IF;
  IF p_direction IS NULL OR p_direction NOT IN ('receivable', 'payable') THEN
    RAISE EXCEPTION 'Choose receivable or payable.' USING ERRCODE = '22023';
  END IF;
  IF v_party = '' OR length(v_party) > 260 THEN RAISE EXCEPTION 'Account not found.' USING ERRCODE = 'P0002'; END IF;
  IF v_method IS NULL OR v_method NOT IN ('Cash', 'Transfer', 'POS', 'Cheque', 'Other') THEN
    RAISE EXCEPTION 'Choose how it was paid: Cash, Transfer, POS, Cheque or Other.' USING ERRCODE = '22023';
  END IF;
  IF v_paid_on > (now() AT TIME ZONE 'Africa/Lagos')::date THEN
    RAISE EXCEPTION 'The payment date cannot be in the future.' USING ERRCODE = '22023';
  END IF;
  IF v_paid_on < (now() AT TIME ZONE 'Africa/Lagos')::date - 3650 THEN
    RAISE EXCEPTION 'The payment date is too far in the past.' USING ERRCODE = '22023';
  END IF;
  IF v_key IS NULL OR length(v_key) < 8 OR length(v_key) > 100 THEN
    RAISE EXCEPTION 'Invalid payment request key.' USING ERRCODE = '22023';
  END IF;
  -- The note each item's own ledger row carries: the reference first, so it can be found from the item.
  v_line_note := left(coalesce(v_ref || coalesce(' · ' || v_note, ''), v_note), 300);

  -- Allocations: [{ id, amount }], distinct ids, amounts above zero with at most 2 decimals.
  BEGIN
    IF p_allocations IS NULL OR jsonb_typeof(p_allocations) <> 'array' THEN RAISE EXCEPTION 'not a list'; END IF;
    SELECT jsonb_agg(jsonb_build_object('id', (e ->> 'id')::uuid, 'amount', (e ->> 'amount')::numeric) ORDER BY (e ->> 'id')::uuid),
           count(*), count(DISTINCT (e ->> 'id')::uuid), sum((e ->> 'amount')::numeric)
      INTO v_allocs, v_n, v_distinct, v_total
      FROM jsonb_array_elements(p_allocations) e;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_allocations) e
                WHERE jsonb_typeof(e) <> 'object' OR (e ->> 'amount')::numeric <= 0
                   OR (e ->> 'amount')::numeric <> round((e ->> 'amount')::numeric, 2)
                   OR (e ->> 'amount')::numeric > 1000000000000) THEN
      RAISE EXCEPTION 'bad amount';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Each allocation needs a transaction and an amount above zero (at most 2 decimals).' USING ERRCODE = '22023';
  END;
  IF coalesce(v_n, 0) = 0 THEN RAISE EXCEPTION 'Choose at least one transaction to pay.' USING ERRCODE = '22023'; END IF;
  IF v_n > 200 THEN RAISE EXCEPTION 'One payment covers at most 200 transactions.' USING ERRCODE = '22023'; END IF;
  IF v_distinct <> v_n THEN RAISE EXCEPTION 'A transaction is listed twice.' USING ERRCODE = '22023'; END IF;

  -- Idempotency: one request key, one payment. The advisory lock serialises two copies of the same request.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_business_id::text || '|account_payment|' || v_key, 0));
  SELECT * INTO v_prior FROM public.account_payments WHERE business_id = p_business_id AND request_key = v_key;
  IF FOUND THEN
    IF v_prior.direction <> p_direction OR v_prior.party_key <> v_party THEN
      RAISE EXCEPTION 'This payment request was already used for another account.' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_build_object('payment_id', v_prior.id, 'amount', v_prior.amount, 'allocations', v_prior.allocations,
                              'replayed', true);
  END IF;

  SELECT * INTO v_actor FROM public.pos_actor(p_business_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'You are not an active member of this business.' USING ERRCODE = '42501'; END IF;
  v_owner := public.is_business_owner(p_business_id);

  IF p_direction = 'receivable' THEN
    -- Lock the credit sales first (record_sale_payment's order: sale, then its debt), then the debts, in id order.
    PERFORM 1 FROM public.sales s
     WHERE s.business_id = p_business_id
       AND s.id IN (SELECT x.id FROM public.debts d
                     JOIN public.sales x ON x.business_id = d.business_id AND x.txn_no = d.source_ref
                    WHERE d.id IN (SELECT (j ->> 'id')::uuid FROM jsonb_array_elements(v_allocs) j)
                      AND d.business_id = p_business_id AND d.source = 'credit_sale')
     ORDER BY s.id FOR UPDATE;
    PERFORM 1 FROM public.debts d
     WHERE d.id IN (SELECT (j ->> 'id')::uuid FROM jsonb_array_elements(v_allocs) j) AND d.business_id = p_business_id
     ORDER BY d.id FOR UPDATE;

    FOR a IN
      SELECT (j ->> 'id')::uuid AS id, (j ->> 'amount')::numeric(14,2) AS amount, d.id AS debt_id, d.direction, d.source,
             d.party_name, d.amount AS d_amount, d.amount_paid AS d_paid, d.description,
             s.id AS sale_id, s.txn_no, s.total, s.amount_paid, s.is_on_hold, s.status, s.client_id AS s_client, d.client_id AS d_client,
             (SELECT count(*) FROM public.sales y WHERE y.business_id = p_business_id AND y.txn_no = d.source_ref) AS sale_matches
        FROM jsonb_array_elements(v_allocs) j
        LEFT JOIN public.debts d ON d.id = (j ->> 'id')::uuid AND d.business_id = p_business_id
        LEFT JOIN LATERAL (SELECT x.* FROM public.sales x WHERE d.source = 'credit_sale' AND x.business_id = d.business_id
                            AND x.txn_no = d.source_ref ORDER BY x.created_at DESC LIMIT 1) s ON true
       ORDER BY (j ->> 'id')::uuid
    LOOP
      IF a.debt_id IS NULL OR a.direction <> 'owes_us'
         OR public.receivable_account_key(coalesce(a.d_client, a.s_client), a.party_name) <> v_party THEN
        RAISE EXCEPTION 'A chosen transaction does not belong to this customer.' USING ERRCODE = '22023';
      END IF;
      v_name := coalesce(v_name, nullif(btrim(a.party_name), ''));
      v_client := coalesce(v_client, a.d_client, a.s_client);
      IF a.source = 'credit_sale' THEN
        IF a.sale_id IS NULL OR a.sale_matches <> 1 THEN
          RAISE EXCEPTION 'The credit sale behind "%" could not be found uniquely; record that payment from the sale.', coalesce(a.description, a.party_name)
            USING ERRCODE = '22023';
        END IF;
        IF coalesce(a.is_on_hold, false) OR (a.status IS NOT NULL AND a.status <> 'completed') THEN
          RAISE EXCEPTION 'Sale % is not a completed sale.', a.txn_no USING ERRCODE = '22023';
        END IF;
        v_has_sale := true;
        v_bal := round(greatest(coalesce(a.total, 0) - least(coalesce(a.amount_paid, 0), coalesce(a.total, 0)), 0), 2);
        v_label := 'sale ' || coalesce(a.txn_no, '');
      ELSIF coalesce(a.source, 'manual') = 'manual' THEN
        v_bal := round(greatest(coalesce(a.d_amount, 0) - coalesce(a.d_paid, 0), 0), 2);
        v_label := coalesce(nullif(a.description, ''), 'debt');
      ELSE
        RAISE EXCEPTION 'A chosen transaction cannot be paid from the customer account.' USING ERRCODE = '22023';
      END IF;
      IF v_bal <= 0 THEN RAISE EXCEPTION '% is already paid in full.', initcap(v_label) USING ERRCODE = '22023'; END IF;
      IF a.amount > v_bal THEN
        RAISE EXCEPTION 'The amount for % (%) is more than its balance of %.', v_label,
          to_char(a.amount, 'FM999,999,999,990.00'), to_char(v_bal, 'FM999,999,999,990.00') USING ERRCODE = '22023';
      END IF;
    END LOOP;
    IF v_has_sale THEN
      IF v_method NOT IN ('Cash', 'Transfer', 'POS') THEN
        RAISE EXCEPTION 'Credit sales are paid by Cash, Transfer or POS.' USING ERRCODE = '22023';
      END IF;
      IF v_paid_on <> (now() AT TIME ZONE 'Africa/Lagos')::date THEN
        RAISE EXCEPTION 'Payments on credit sales are entered on the till ledger with today''s date. Record an earlier payment on its own debt, or with today''s date and the real date in the note.'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    -- Apply, item by item, through the functions that own each ledger.
    FOR a IN
      SELECT (j ->> 'id')::uuid AS id, (j ->> 'amount')::numeric(14,2) AS amount, d.source, s.id AS sale_id, s.txn_no
        FROM jsonb_array_elements(v_allocs) j
        JOIN public.debts d ON d.id = (j ->> 'id')::uuid
        LEFT JOIN LATERAL (SELECT x.id, x.txn_no FROM public.sales x WHERE d.source = 'credit_sale' AND x.business_id = d.business_id
                            AND x.txn_no = d.source_ref ORDER BY x.created_at DESC LIMIT 1) s ON true
       ORDER BY (j ->> 'id')::uuid
    LOOP
      IF a.source = 'credit_sale' THEN
        v_result := public.record_sale_payment(a.sale_id, a.amount, v_method);
        IF round((v_result ->> 'applied')::numeric, 2) <> a.amount THEN
          RAISE EXCEPTION 'Sale % could not take the full amount; nothing was recorded.', a.txn_no USING ERRCODE = '22023';
        END IF;
        SELECT sp.id INTO v_row FROM public.sale_payments sp
         WHERE sp.sale_id = a.sale_id AND sp.kind = 'collection' AND sp.received_by = auth.uid() AND sp.received_at = now()
         ORDER BY sp.id DESC LIMIT 1;
        v_out := v_out || jsonb_build_object('kind', 'credit_sale', 'id', a.id, 'sale_id', a.sale_id, 'txn_no', a.txn_no,
          'amount', a.amount, 'balance_after', round((v_result ->> 'balance')::numeric, 2), 'payment_row_id', v_row);
      ELSE
        v_result := to_jsonb(public.record_debt_payment(a.id, a.amount, v_method, v_paid_on,
                      coalesce(v_line_note, 'Account payment'), v_actor.staff_name));
        UPDATE public.debt_payments SET allocation_id = v_id WHERE id = (v_result ->> 'payment_id')::uuid;
        v_out := v_out || jsonb_build_object('kind', 'debt', 'id', a.id, 'amount', a.amount,
          'balance_after', round((v_result ->> 'balance')::numeric, 2), 'payment_row_id', v_result ->> 'payment_id');
      END IF;
    END LOOP;

  ELSE
    -- Payables: purchases and hand-recorded "we owe" debts of this supplier key.
    PERFORM 1 FROM public.purchases p
     WHERE p.business_id = p_business_id AND p.id IN (SELECT (j ->> 'id')::uuid FROM jsonb_array_elements(v_allocs) j)
     ORDER BY p.id FOR UPDATE;
    PERFORM 1 FROM public.debts d
     WHERE d.business_id = p_business_id AND d.id IN (SELECT (j ->> 'id')::uuid FROM jsonb_array_elements(v_allocs) j)
     ORDER BY d.id FOR UPDATE;

    FOR a IN
      SELECT (j ->> 'id')::uuid AS id, (j ->> 'amount')::numeric(14,2) AS amount,
             p.id AS purchase_id, p.supplier_name, p.balance AS p_balance, p.product_name,
             d.id AS debt_id, d.party_name, d.direction, d.source, d.client_id AS d_client, d.amount AS d_amount, d.amount_paid AS d_paid, d.description
        FROM jsonb_array_elements(v_allocs) j
        LEFT JOIN public.purchases p ON p.id = (j ->> 'id')::uuid AND p.business_id = p_business_id
        LEFT JOIN public.debts d ON d.id = (j ->> 'id')::uuid AND d.business_id = p_business_id
       ORDER BY (j ->> 'id')::uuid
    LOOP
      IF a.purchase_id IS NOT NULL THEN
        IF lower(btrim(coalesce(a.supplier_name, ''))) <> v_party THEN
          RAISE EXCEPTION 'A chosen purchase does not belong to this supplier.' USING ERRCODE = '22023';
        END IF;
        v_name := coalesce(v_name, nullif(btrim(a.supplier_name), ''));
        v_bal := round(greatest(coalesce(a.p_balance, 0), 0), 2);
        v_label := 'purchase ' || coalesce(nullif(a.product_name, ''), '');
      ELSIF a.debt_id IS NOT NULL AND a.direction = 'we_owe' AND coalesce(a.source, 'manual') = 'manual' AND a.d_client IS NULL
            AND lower(btrim(coalesce(a.party_name, ''))) = v_party THEN
        v_name := coalesce(v_name, nullif(btrim(a.party_name), ''));
        v_bal := round(greatest(coalesce(a.d_amount, 0) - coalesce(a.d_paid, 0), 0), 2);
        v_label := coalesce(nullif(a.description, ''), 'supply record');
      ELSE
        RAISE EXCEPTION 'A chosen transaction does not belong to this supplier.' USING ERRCODE = '22023';
      END IF;
      IF v_bal <= 0 THEN RAISE EXCEPTION '% is already paid in full.', initcap(btrim(v_label)) USING ERRCODE = '22023'; END IF;
      IF a.amount > v_bal THEN
        RAISE EXCEPTION 'The amount for % (%) is more than its balance of %.', btrim(v_label),
          to_char(a.amount, 'FM999,999,999,990.00'), to_char(v_bal, 'FM999,999,999,990.00') USING ERRCODE = '22023';
      END IF;
    END LOOP;

    FOR a IN
      SELECT (j ->> 'id')::uuid AS id, (j ->> 'amount')::numeric(14,2) AS amount,
             EXISTS (SELECT 1 FROM public.purchases p WHERE p.id = (j ->> 'id')::uuid AND p.business_id = p_business_id) AS is_purchase
        FROM jsonb_array_elements(v_allocs) j ORDER BY (j ->> 'id')::uuid
    LOOP
      IF a.is_purchase THEN
        v_result := to_jsonb(public.record_purchase_payment(a.id, a.amount, v_method, v_paid_on,
                      coalesce(v_line_note, 'Supplier account payment'), v_actor.staff_name));
        UPDATE public.purchase_payments SET allocation_id = v_id WHERE id = (v_result ->> 'payment_id')::uuid;
      ELSE
        v_result := to_jsonb(public.record_debt_payment(a.id, a.amount, v_method, v_paid_on,
                      coalesce(v_line_note, 'Supplier account payment'), v_actor.staff_name));
        UPDATE public.debt_payments SET allocation_id = v_id WHERE id = (v_result ->> 'payment_id')::uuid;
      END IF;
      v_out := v_out || jsonb_build_object('kind', CASE WHEN a.is_purchase THEN 'purchase' ELSE 'supply' END, 'id', a.id,
        'amount', a.amount, 'balance_after', round((v_result ->> 'balance')::numeric, 2), 'payment_row_id', v_result ->> 'payment_id');
    END LOOP;
  END IF;

  INSERT INTO public.account_payments (id, business_id, direction, party_key, party_name, client_id, amount, method, paid_on,
    reference, note, allocations, recorded_by, staff_id, staff_name, request_key)
  VALUES (v_id, p_business_id, p_direction, v_party, v_name, v_client, v_total, v_method, v_paid_on,
    v_ref, v_note, v_out, auth.uid(), v_actor.staff_id, v_actor.staff_name, v_key);

  INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (auth.uid(), CASE WHEN v_owner THEN 'owner' ELSE 'staff' END, p_business_id, 'account.payment_recorded',
    'account_payment', v_id, jsonb_build_object('direction', p_direction, 'party_key', v_party, 'party_name', v_name,
    'amount', v_total, 'method', v_method, 'paid_on', v_paid_on, 'reference', v_ref, 'allocations', v_out,
    'staff_id', v_actor.staff_id, 'staff_name', v_actor.staff_name));

  RETURN jsonb_build_object('payment_id', v_id, 'amount', v_total, 'allocations', v_out, 'replayed', false);
END $$;
REVOKE ALL ON FUNCTION public.record_account_payment(uuid, text, text, jsonb, text, date, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_account_payment(uuid, text, text, jsonb, text, date, text, text, text) TO authenticated;
COMMENT ON FUNCTION public.record_account_payment(uuid, text, text, jsonb, text, date, text, text, text) IS
  'One payment on a customer (receivable) or supplier (payable) account across chosen transactions [{id, amount}]: '
  'all or nothing, each amount within its item''s balance, idempotent on request_key. carehub_20270320.';
