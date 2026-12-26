-- carehub_20270421_personnel_payments_reporting.sql
-- Status: APPLIED 2026-12-26 with the owner's approval (version 20261226200014). Applied text md5
--   6fa2456afe640e23df9d6380bceeee85 (comments outside bodies and blank lines removed; bodies md5-matched; VERIFY 1–4
--   passed, 4 as an active staff member without payroll rights; the backfill found no paid pay run). Written 2026-12-19.
--   Needs carehub_20270328 → carehub_20270331 (HR, applied 2026-12-17) and the expenses table. Tested on PGlite with the real HR
--   migrations: apps/carefind/src/test/carehub-platform/personnelPayments.db.test.js.
-- Docs: docs/architecture/HR-and-Attendance.md (§ Salary payments and personnel costs; § Salary disbursement).
--
-- PROBLEM
--   1. Payroll (carehub_20270331) calculates, approves and marks a pay run paid with one reference, but keeps no record
--      per employee of what was paid, when, how and with what outcome (pending, paid, failed, reversed). A salary paid
--      outside a pay run (an advance, a bonus, a part payment) cannot be recorded at all.
--   2. Financial Reports count no personnel cost: total expenses and net profit leave out every salary.
--   3. Expenses offers a "Salary" category: anyone with Expenses access can record, and read, what one person is paid,
--      and the same salary recorded there and in payroll would be counted twice.
--
-- WHAT
--   1. can_view_personnel_costs(business): the Owner, payroll holders, and a role given the new switch
--      canViewPersonnelCosts ("See personnel cost totals"). hr_role_is_confidential now includes that switch, so, like
--      payroll itself, only an owner-level person may create or change a role that has it, or give such a role.
--   2. hr_salary_payments: one row per payment to one employee: pay period, kind (salary, allowance, bonus, other),
--      amount (kobo), payment date, method, reference, status (pending → paid | failed; paid → reversed | failed),
--      the reason for a failure or reversal, who recorded it and who changed it, and the payslip it pays (optional).
--      Never deleted, never edited except through the status change; every write is in the payroll audit trail
--      (hr_audit_row 'payroll'). Readable by payroll holders only (RLS); no write grant.
--   3. hr_record_salary_payment: records one payment (payroll holders). A request key makes a retry return the payment
--      already recorded; an identical payment (same employee, period, kind, amount and date, still pending or paid) is
--      refused as a duplicate; a payment against a payslip needs an approved payroll and cannot exceed what is still to
--      pay on it. A paid payment cannot be dated after the business's today (hr_today).
--   4. hr_set_salary_payment_status: pending → paid (with the date and reference) or failed; paid → reversed or failed,
--      with a reason. The same status again changes nothing (a retry). Failed and reversed are final.
--   5. hr_list_salary_payments: payments in a date range (inclusive start, exclusive end), by employee and status, paged,
--      with totals by status. Payroll holders only.
--   6. hr_mark_payroll_paid gains p_method (default 'Transfer', so existing calls are unchanged) and records one paid
--      payment per payslip for whatever is still unpaid on it (request key 'payroll:<entry id>'), so a pay run marked
--      paid feeds the reports and a payment already recorded by hand is never counted twice. Paid runs from before this
--      migration are backfilled the same way (source 'backfill'), dated on their pay date.
--   7. get_personnel_expense_summary(business, from, before): ONE aggregated figure (paid in [from, before), by payment
--      date) for the people allowed (1); everyone else gets { allowed: false } and no number. No per-employee figure.
--   8. Expenses refuses a NEW salary expense (insert, or a change of category to Salary, Wages, Payroll, Bonus or
--      Allowance) from the API roles. Existing rows stay as recorded; the database's own functions (restore) pass.
--
-- SECURITY
--   Pay stays where carehub_20270331 put it: payroll holders read it (RLS), every write is a SECURITY DEFINER function
--   that checks hr_can(..., 'canManagePayroll') and is audited. The personnel total is one aggregate and is returned only
--   to can_view_personnel_costs; a refused caller is told only that it is not allowed. Nothing here moves money: a
--   payment is a record of what the business paid through its bank (see docs/architecture/HR-and-Attendance.md,
--   "Salary disbursement", for what an automated payout would need).
--
-- ROLLBACK
--   DROP TRIGGER expenses_refuse_personnel ON public.expenses; DROP FUNCTION public.expenses_refuse_personnel(),
--   public.expense_is_personnel_category(text), public.get_personnel_expense_summary(uuid, date, date),
--   public.hr_list_salary_payments(uuid, date, date, uuid, text, integer, integer),
--   public.hr_set_salary_payment_status(uuid, text, text, date, text),
--   public.hr_record_salary_payment(uuid, uuid, bigint, date, text, text, text, text, text, text, uuid, text),
--   public.hr_salary_payments_guard(), public.can_view_personnel_costs(uuid);
--   DROP TABLE public.hr_salary_payments; DROP FUNCTION public.hr_mark_payroll_paid(uuid, text, text) and re-create
--   carehub_20270331's hr_mark_payroll_paid(uuid, text) with its grants; re-create carehub_20270328's
--   hr_role_is_confidential(jsonb).

DO $pre$
BEGIN
  IF to_regclass('public.hr_payroll_entries') IS NULL OR to_regprocedure('public.hr_can(uuid, text)') IS NULL
     OR to_regprocedure('public.hr_role_flag(uuid, text)') IS NULL OR to_regprocedure('public.hr_today(uuid)') IS NULL
     OR to_regprocedure('public.hr_audit_row()') IS NULL OR to_regprocedure('public.hr_mark_payroll_paid(uuid, text)') IS NULL THEN
    RAISE EXCEPTION 'carehub_20270421: needs carehub_20270328 → carehub_20270331 (HR and payroll)';
  END IF;
  IF to_regclass('public.expenses') IS NULL THEN
    RAISE EXCEPTION 'carehub_20270421: needs the expenses table';
  END IF;
END
$pre$;

-- ── 1. Who may see personnel cost totals ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.can_view_personnel_costs(p_business uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT auth.uid() IS NOT NULL AND p_business IS NOT NULL
     AND (public.hr_can(p_business, 'canManagePayroll') OR public.hr_role_flag(p_business, 'canViewPersonnelCosts'))
$$;

-- carehub_20270328's definition plus the new switch: a role that shows personnel cost totals is confidential too, so
-- only an owner-level person creates, changes or assigns it (guard_role_hr_switches, guard_staff_hr_roles).
CREATE OR REPLACE FUNCTION public.hr_role_is_confidential(p_permissions jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(p_permissions -> 'canManagePayroll' = 'true'::jsonb, false)
      OR coalesce(p_permissions -> 'canAdministerHR' = 'true'::jsonb, false)
      OR coalesce(p_permissions -> 'canViewPersonnelCosts' = 'true'::jsonb, false)
$$;

-- ── 2. Salary payments ───────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hr_salary_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  employee_name text NOT NULL,
  period_id uuid REFERENCES public.hr_payroll_periods(id) ON DELETE RESTRICT,
  entry_id uuid REFERENCES public.hr_payroll_entries(id) ON DELETE RESTRICT,
  pay_period text NOT NULL CHECK (length(btrim(pay_period)) BETWEEN 2 AND 80),
  kind text NOT NULL DEFAULT 'salary' CHECK (kind IN ('salary', 'allowance', 'bonus', 'other')),
  amount_kobo bigint NOT NULL CHECK (amount_kobo BETWEEN 1 AND 10000000000000),
  payment_date date NOT NULL,
  method text NOT NULL CHECK (method IN ('Transfer', 'Cash', 'Cheque', 'POS', 'Other')),
  reference text CHECK (reference IS NULL OR length(reference) <= 120),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'reversed')),
  status_reason text CHECK (status_reason IS NULL OR length(status_reason) <= 500),
  note text CHECK (note IS NULL OR length(note) <= 500),
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'payroll_run', 'backfill')),
  request_key text CHECK (request_key IS NULL OR length(request_key) BETWEEN 8 AND 100),
  recorded_by uuid,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  paid_marked_by uuid,
  paid_marked_at timestamptz,
  status_changed_by uuid,
  status_changed_at timestamptz,
  CONSTRAINT hr_salary_payments_reason CHECK (status NOT IN ('failed', 'reversed') OR length(btrim(coalesce(status_reason, ''))) >= 3),
  CONSTRAINT hr_salary_payments_entry_needs_period CHECK (entry_id IS NULL OR period_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS hr_salary_payments_request_key ON public.hr_salary_payments (business_id, request_key) WHERE request_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS hr_salary_payments_business_date_idx ON public.hr_salary_payments (business_id, payment_date DESC, recorded_at DESC);
CREATE INDEX IF NOT EXISTS hr_salary_payments_employee_idx ON public.hr_salary_payments (employee_id, payment_date DESC);
CREATE INDEX IF NOT EXISTS hr_salary_payments_entry_idx ON public.hr_salary_payments (entry_id) WHERE entry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS hr_salary_payments_period_idx ON public.hr_salary_payments (period_id) WHERE period_id IS NOT NULL;

-- Written only by the functions below (the API roles are refused), never deleted, and only the status (with its date,
-- reference, reason and who changed it) ever changes, along the allowed steps.
CREATE OR REPLACE FUNCTION public.hr_salary_payments_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_fixed jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Salary payments are never deleted: mark one failed or reversed instead' USING ERRCODE = '42501'; END IF;
  IF current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'Salary payments are recorded and changed through Payroll' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    v_fixed := to_jsonb(OLD) - 'status' - 'status_reason' - 'status_changed_by' - 'status_changed_at' - 'paid_marked_by' - 'paid_marked_at'
               - 'payment_date' - 'reference';
    IF (to_jsonb(NEW) - 'status' - 'status_reason' - 'status_changed_by' - 'status_changed_at' - 'paid_marked_by' - 'paid_marked_at'
        - 'payment_date' - 'reference') IS DISTINCT FROM v_fixed THEN
      RAISE EXCEPTION 'A salary payment keeps its employee, amount and period: record a new one instead' USING ERRCODE = '42501';
    END IF;
    IF (NEW.payment_date IS DISTINCT FROM OLD.payment_date OR NEW.reference IS DISTINCT FROM OLD.reference)
       AND NOT (OLD.status = 'pending' AND NEW.status = 'paid') THEN
      RAISE EXCEPTION 'The date and reference are set when a pending payment is marked paid' USING ERRCODE = '42501';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
         (OLD.status = 'pending' AND NEW.status IN ('paid', 'failed'))
      OR (OLD.status = 'paid' AND NEW.status IN ('reversed', 'failed'))) THEN
      RAISE EXCEPTION 'A % payment cannot become %', OLD.status, NEW.status USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS hr_salary_payments_guard ON public.hr_salary_payments;
CREATE TRIGGER hr_salary_payments_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_salary_payments
  FOR EACH ROW EXECUTE FUNCTION public.hr_salary_payments_guard();
DROP TRIGGER IF EXISTS hr_salary_payments_audit ON public.hr_salary_payments;
CREATE TRIGGER hr_salary_payments_audit AFTER INSERT OR UPDATE OR DELETE ON public.hr_salary_payments
  FOR EACH ROW EXECUTE FUNCTION public.hr_audit_row('payroll');

ALTER TABLE public.hr_salary_payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "salary payments: payroll holders read" ON public.hr_salary_payments;
CREATE POLICY "salary payments: payroll holders read" ON public.hr_salary_payments FOR SELECT TO authenticated
  USING (public.hr_can(business_id, 'canManagePayroll'));
REVOKE ALL ON public.hr_salary_payments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.hr_salary_payments TO authenticated;
GRANT ALL ON public.hr_salary_payments TO service_role;

-- ── 3. Record a payment ──────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.hr_record_salary_payment(
  p_business uuid, p_employee uuid, p_amount_kobo bigint, p_payment_date date, p_method text, p_status text DEFAULT 'paid',
  p_pay_period text DEFAULT NULL, p_kind text DEFAULT 'salary', p_reference text DEFAULT NULL, p_note text DEFAULT NULL,
  p_entry uuid DEFAULT NULL, p_request_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  e        public.employees;
  x        public.hr_payroll_entries;
  per      public.hr_payroll_periods;
  r        public.hr_salary_payments;
  v_key    text := nullif(btrim(coalesce(p_request_key, '')), '');
  v_period text := nullif(btrim(coalesce(p_pay_period, '')), '');
  v_status text := coalesce(nullif(btrim(p_status), ''), 'paid');
  v_kind   text := coalesce(nullif(btrim(p_kind), ''), 'salary');
  v_today  date;
  v_open   bigint;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to record salary payments' USING ERRCODE = '42501'; END IF;
  IF NOT public.hr_can(p_business, 'canManagePayroll') THEN
    RAISE EXCEPTION 'You are not allowed to record salary payments' USING ERRCODE = '42501';
  END IF;
  IF v_key IS NOT NULL AND (length(v_key) < 8 OR length(v_key) > 100) THEN
    RAISE EXCEPTION 'This payment is missing its request reference. Reload the page and try again.' USING ERRCODE = '22023';
  END IF;

  -- The same request again (a second tap, a retry after a lost answer): the payment already recorded.
  IF v_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('hr_salary_payment:' || p_business::text || ':' || v_key, 0));
    SELECT * INTO r FROM public.hr_salary_payments WHERE business_id = p_business AND request_key = v_key;
    IF FOUND THEN
      IF r.employee_id <> p_employee OR r.amount_kobo <> p_amount_kobo THEN
        RAISE EXCEPTION 'This request reference was already used for another payment. Reload the page and try again.' USING ERRCODE = '22023';
      END IF;
      RETURN to_jsonb(r) || jsonb_build_object('replayed', true);
    END IF;
  END IF;

  SELECT * INTO e FROM public.employees WHERE id = p_employee AND business_id = p_business;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  -- One payment at a time per employee, so the duplicate and payslip checks below see each other.
  PERFORM pg_advisory_xact_lock(hashtextextended('hr_salary_payment_employee:' || e.id::text, 0));

  IF v_status NOT IN ('pending', 'paid') THEN
    RAISE EXCEPTION 'A new payment is pending or paid' USING ERRCODE = '22023';
  END IF;
  IF v_kind NOT IN ('salary', 'allowance', 'bonus', 'other') THEN
    RAISE EXCEPTION 'Choose what the payment is for: salary, allowance, bonus or other' USING ERRCODE = '22023';
  END IF;
  IF p_amount_kobo IS NULL OR p_amount_kobo < 1 OR p_amount_kobo > 10000000000000 THEN
    RAISE EXCEPTION 'Enter an amount greater than zero' USING ERRCODE = '22023';
  END IF;
  IF coalesce(p_method, '') NOT IN ('Transfer', 'Cash', 'Cheque', 'POS', 'Other') THEN
    RAISE EXCEPTION 'Choose how it was paid' USING ERRCODE = '22023';
  END IF;
  IF p_reference IS NOT NULL AND length(btrim(p_reference)) > 120 THEN
    RAISE EXCEPTION 'The reference can be up to 120 characters' USING ERRCODE = '22023';
  END IF;
  IF p_note IS NOT NULL AND length(btrim(p_note)) > 500 THEN
    RAISE EXCEPTION 'The note can be up to 500 characters' USING ERRCODE = '22023';
  END IF;
  v_today := public.hr_today(p_business);
  IF p_payment_date IS NULL THEN RAISE EXCEPTION 'Enter the payment date' USING ERRCODE = '22023'; END IF;
  IF v_status = 'paid' AND p_payment_date > v_today THEN
    RAISE EXCEPTION 'A paid payment cannot be dated after today: record it as pending instead' USING ERRCODE = '22023';
  END IF;
  IF p_payment_date > v_today + 366 OR p_payment_date < v_today - 3660 THEN
    RAISE EXCEPTION 'Check the payment date' USING ERRCODE = '22023';
  END IF;

  -- Against a payslip: an approved (or paid) payroll, and never more than is still to pay on it.
  IF p_entry IS NOT NULL THEN
    SELECT * INTO x FROM public.hr_payroll_entries WHERE id = p_entry AND business_id = p_business AND employee_id = e.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Payslip not found for this employee' USING ERRCODE = 'P0002'; END IF;
    SELECT * INTO per FROM public.hr_payroll_periods WHERE id = x.period_id;
    IF per.status NOT IN ('approved', 'paid') THEN
      RAISE EXCEPTION 'Approve this payroll before recording payments against it' USING ERRCODE = '22023';
    END IF;
    SELECT x.net_kobo - coalesce(sum(amount_kobo), 0) INTO v_open
      FROM public.hr_salary_payments WHERE entry_id = x.id AND status IN ('pending', 'paid');
    IF p_amount_kobo > v_open THEN
      RAISE EXCEPTION 'That is more than is still to pay on this payslip (%)',
        to_char(greatest(v_open, 0) / 100.0, 'FM999,999,999,990.00') USING ERRCODE = '22023';
    END IF;
    v_period := coalesce(v_period, per.name);
  END IF;
  IF v_period IS NULL OR length(v_period) < 2 OR length(v_period) > 80 THEN
    RAISE EXCEPTION 'Enter the pay period, e.g. December 2026' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (SELECT 1 FROM public.hr_salary_payments
              WHERE employee_id = e.id AND lower(pay_period) = lower(v_period) AND kind = v_kind AND amount_kobo = p_amount_kobo
                AND payment_date = p_payment_date AND status IN ('pending', 'paid')) THEN
    RAISE EXCEPTION 'The same payment (employee, period, amount and date) is already recorded' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.hr_salary_payments (business_id, employee_id, employee_name, period_id, entry_id, pay_period, kind, amount_kobo,
    payment_date, method, reference, status, note, source, request_key, recorded_by, paid_marked_by, paid_marked_at)
  VALUES (p_business, e.id, e.first_name || ' ' || e.last_name, x.period_id, x.id, v_period, v_kind, p_amount_kobo,
    p_payment_date, p_method, nullif(btrim(coalesce(p_reference, '')), ''), v_status, nullif(btrim(coalesce(p_note, '')), ''), 'manual', v_key,
    auth.uid(), CASE WHEN v_status = 'paid' THEN auth.uid() END, CASE WHEN v_status = 'paid' THEN now() END)
  RETURNING * INTO r;
  RETURN to_jsonb(r) || jsonb_build_object('replayed', false);
END $$;

-- ── 4. Change a payment's status ─────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.hr_set_salary_payment_status(p_payment uuid, p_status text, p_reason text DEFAULT NULL,
  p_payment_date date DEFAULT NULL, p_reference text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r        public.hr_salary_payments;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_date   date;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to change salary payments' USING ERRCODE = '42501'; END IF;
  SELECT * INTO r FROM public.hr_salary_payments WHERE id = p_payment FOR UPDATE;
  IF NOT FOUND OR NOT public.hr_can(r.business_id, 'canManagePayroll') THEN
    RAISE EXCEPTION 'Salary payment not found' USING ERRCODE = 'P0002';
  END IF;
  IF coalesce(p_status, '') NOT IN ('paid', 'failed', 'reversed') THEN
    RAISE EXCEPTION 'Choose paid, failed or reversed' USING ERRCODE = '22023';
  END IF;
  -- Already so (a retry after a lost answer): nothing changes.
  IF r.status = p_status THEN RETURN to_jsonb(r) || jsonb_build_object('unchanged', true); END IF;
  IF NOT ((r.status = 'pending' AND p_status IN ('paid', 'failed')) OR (r.status = 'paid' AND p_status IN ('reversed', 'failed'))) THEN
    RAISE EXCEPTION 'A % payment cannot be marked %', r.status, p_status USING ERRCODE = '22023';
  END IF;
  IF p_status IN ('failed', 'reversed') AND (v_reason IS NULL OR length(v_reason) < 3 OR length(v_reason) > 500) THEN
    RAISE EXCEPTION 'Say why the payment %, in 3 to 500 characters', CASE p_status WHEN 'failed' THEN 'failed' ELSE 'was reversed' END
      USING ERRCODE = '22023';
  END IF;

  IF p_status = 'paid' THEN
    v_date := coalesce(p_payment_date, least(r.payment_date, public.hr_today(r.business_id)));
    IF v_date > public.hr_today(r.business_id) THEN
      RAISE EXCEPTION 'A paid payment cannot be dated after today' USING ERRCODE = '22023';
    END IF;
    IF p_reference IS NOT NULL AND length(btrim(p_reference)) > 120 THEN
      RAISE EXCEPTION 'The reference can be up to 120 characters' USING ERRCODE = '22023';
    END IF;
    UPDATE public.hr_salary_payments
       SET status = 'paid', payment_date = v_date, reference = coalesce(nullif(btrim(coalesce(p_reference, '')), ''), reference),
           paid_marked_by = auth.uid(), paid_marked_at = now(), status_changed_by = auth.uid(), status_changed_at = now()
     WHERE id = r.id RETURNING * INTO r;
  ELSE
    UPDATE public.hr_salary_payments
       SET status = p_status, status_reason = v_reason, status_changed_by = auth.uid(), status_changed_at = now()
     WHERE id = r.id RETURNING * INTO r;
  END IF;
  RETURN to_jsonb(r) || jsonb_build_object('unchanged', false);
END $$;

-- ── 5. List payments ─────────────────────────────────────────────────────────────────────────────────────────────
-- [p_from, p_before): inclusive start, exclusive end, either open. Totals are for the whole selection, not the page.
CREATE OR REPLACE FUNCTION public.hr_list_salary_payments(p_business uuid, p_from date DEFAULT NULL, p_before date DEFAULT NULL,
  p_employee uuid DEFAULT NULL, p_status text DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_limit  integer := least(greatest(coalesce(p_limit, 50), 1), 500);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
BEGIN
  IF NOT public.hr_can(p_business, 'canManagePayroll') THEN
    RAISE EXCEPTION 'You are not allowed to see salary payments' USING ERRCODE = '42501';
  END IF;
  IF nullif(p_status, '') IS NOT NULL AND p_status NOT IN ('pending', 'paid', 'failed', 'reversed') THEN
    RAISE EXCEPTION 'Unknown payment status: %', p_status USING ERRCODE = '22023';
  END IF;
  RETURN (
    WITH sel AS (
      SELECT * FROM public.hr_salary_payments
       WHERE business_id = p_business
         AND (p_from IS NULL OR payment_date >= p_from) AND (p_before IS NULL OR payment_date < p_before)
         AND (p_employee IS NULL OR employee_id = p_employee)
         AND (nullif(p_status, '') IS NULL OR status = p_status)
    ), page AS (
      SELECT * FROM sel ORDER BY payment_date DESC, recorded_at DESC, id OFFSET v_offset LIMIT v_limit
    )
    SELECT jsonb_build_object(
      'rows', (SELECT coalesce(jsonb_agg(to_jsonb(pg) ORDER BY pg.payment_date DESC, pg.recorded_at DESC, pg.id), '[]'::jsonb) FROM page pg),
      'total', (SELECT count(*) FROM sel), 'limit', v_limit, 'offset', v_offset,
      'summary', (SELECT jsonb_build_object(
          'paid_kobo', coalesce(sum(amount_kobo) FILTER (WHERE status = 'paid'), 0),
          'pending_kobo', coalesce(sum(amount_kobo) FILTER (WHERE status = 'pending'), 0),
          'failed_kobo', coalesce(sum(amount_kobo) FILTER (WHERE status = 'failed'), 0),
          'reversed_kobo', coalesce(sum(amount_kobo) FILTER (WHERE status = 'reversed'), 0),
          'paid_count', count(*) FILTER (WHERE status = 'paid'),
          'pending_count', count(*) FILTER (WHERE status = 'pending')) FROM sel))
  );
END $$;

-- ── 6. Marking a pay run paid records each payslip's payment ─────────────────────────────────────────────────────
-- carehub_20270331's function, unchanged up to the period update, plus p_method and one paid payment per payslip for what
-- is still unpaid on it (a payment recorded by hand against the payslip, pending or paid, is not paid again).
DROP FUNCTION IF EXISTS public.hr_mark_payroll_paid(uuid, text);
CREATE OR REPLACE FUNCTION public.hr_mark_payroll_paid(p_period uuid, p_reference text, p_method text DEFAULT 'Transfer')
RETURNS public.hr_payroll_periods
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p public.hr_payroll_periods; v_date date;
BEGIN
  SELECT * INTO p FROM public.hr_payroll_periods WHERE id = p_period FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payroll period not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(p.business_id, 'canManagePayroll') THEN RAISE EXCEPTION 'You are not allowed to change payroll' USING ERRCODE = '42501'; END IF;
  IF p.status <> 'approved' THEN RAISE EXCEPTION 'Only an approved payroll can be marked paid' USING ERRCODE = '22023'; END IF;
  IF p_reference IS NULL OR length(btrim(p_reference)) < 3 THEN RAISE EXCEPTION 'Enter the payment reference' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_method, '') NOT IN ('Transfer', 'Cash', 'Cheque', 'POS', 'Other') THEN
    RAISE EXCEPTION 'Choose how the payroll was paid' USING ERRCODE = '22023';
  END IF;
  UPDATE public.hr_payroll_periods SET status = 'paid', paid_by = auth.uid(), paid_at = now(), payment_reference = btrim(p_reference)
   WHERE id = p.id RETURNING * INTO p;
  v_date := least(coalesce(p.pay_date, public.hr_today(p.business_id)), public.hr_today(p.business_id));
  INSERT INTO public.hr_salary_payments (business_id, employee_id, employee_name, period_id, entry_id, pay_period, kind, amount_kobo,
    payment_date, method, reference, status, note, source, request_key, recorded_by, paid_marked_by, paid_marked_at)
  SELECT x.business_id, x.employee_id, x.employee_name, p.id, x.id, p.name, 'salary', x.net_kobo - coalesce(s.active, 0),
         v_date, p_method, p.payment_reference, 'paid', 'Recorded when the payroll was marked paid', 'payroll_run', 'payroll:' || x.id::text,
         auth.uid(), auth.uid(), now()
    FROM public.hr_payroll_entries x
    LEFT JOIN LATERAL (SELECT sum(sp.amount_kobo) AS active FROM public.hr_salary_payments sp
                        WHERE sp.entry_id = x.id AND sp.status IN ('pending', 'paid')) s ON true
   WHERE x.period_id = p.id AND x.net_kobo - coalesce(s.active, 0) > 0
  ON CONFLICT (business_id, request_key) WHERE request_key IS NOT NULL DO NOTHING;
  RETURN p;
END $$;

-- Pay runs already marked paid: their payslips' payments, dated on the pay date (else the day it was marked paid).
INSERT INTO public.hr_salary_payments (business_id, employee_id, employee_name, period_id, entry_id, pay_period, kind, amount_kobo,
  payment_date, method, reference, status, note, source, request_key, recorded_by, recorded_at, paid_marked_by, paid_marked_at)
SELECT x.business_id, x.employee_id, x.employee_name, p.id, x.id, p.name, 'salary', x.net_kobo,
       coalesce(p.pay_date, (coalesce(p.paid_at, now()) AT TIME ZONE public.hr_business_tz(p.business_id))::date),
       'Transfer', p.payment_reference, 'paid', 'Recorded from the payroll marked paid before payment records were kept', 'backfill',
       'payroll:' || x.id::text, p.paid_by, coalesce(p.paid_at, now()), p.paid_by, p.paid_at
  FROM public.hr_payroll_entries x JOIN public.hr_payroll_periods p ON p.id = x.period_id
 WHERE p.status = 'paid' AND x.net_kobo > 0
ON CONFLICT (business_id, request_key) WHERE request_key IS NOT NULL DO NOTHING;

-- ── 7. The personnel cost total for Financial Reports ────────────────────────────────────────────────────────────
-- One figure: paid salary payments dated in [p_from, p_before) (either open). Nothing per employee. A caller who may not
-- see it is told so, and gets no number.
CREATE OR REPLACE FUNCTION public.get_personnel_expense_summary(p_business uuid, p_from date DEFAULT NULL, p_before date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to see reports' USING ERRCODE = '42501'; END IF;
  IF p_business IS NULL OR p_business NOT IN (SELECT public.current_business_ids()) THEN
    RAISE EXCEPTION 'You can only see reports of a business you belong to' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NOT NULL AND p_before IS NOT NULL AND p_from >= p_before THEN
    RAISE EXCEPTION 'The period must end after it starts' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_view_personnel_costs(p_business) THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;
  SELECT jsonb_build_object('allowed', true,
           'paid_kobo', coalesce(sum(amount_kobo) FILTER (WHERE status = 'paid'), 0),
           'payment_count', count(*) FILTER (WHERE status = 'paid'),
           'pending_kobo', coalesce(sum(amount_kobo) FILTER (WHERE status = 'pending'), 0),
           'from', p_from, 'before', p_before)
    INTO v
    FROM public.hr_salary_payments
   WHERE business_id = p_business
     AND (p_from IS NULL OR payment_date >= p_from) AND (p_before IS NULL OR payment_date < p_before);
  RETURN v;
END $$;

-- ── 8. No new salary expenses ────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.expense_is_personnel_category(p_category text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT lower(btrim(coalesce(p_category, ''))) IN ('salary', 'salaries', 'wage', 'wages', 'payroll', 'staff salary', 'staff salaries',
                                                    'bonus', 'bonuses', 'allowance', 'allowances', 'staff pay')
$$;

CREATE OR REPLACE FUNCTION public.expenses_refuse_personnel() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') AND public.expense_is_personnel_category(NEW.category)
     AND (TG_OP = 'INSERT' OR NOT public.expense_is_personnel_category(OLD.category)) THEN
    RAISE EXCEPTION 'Salaries, wages, allowances and bonuses are recorded in Human Resources, Payroll, not as expenses, so they stay confidential and are counted once.'
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS expenses_refuse_personnel ON public.expenses;
CREATE TRIGGER expenses_refuse_personnel BEFORE INSERT OR UPDATE OF category ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION public.expenses_refuse_personnel();

-- ── 9. Grants ────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.hr_salary_payments_guard(), public.expenses_refuse_personnel() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.can_view_personnel_costs(uuid),
  public.hr_record_salary_payment(uuid, uuid, bigint, date, text, text, text, text, text, text, uuid, text),
  public.hr_set_salary_payment_status(uuid, text, text, date, text),
  public.hr_list_salary_payments(uuid, date, date, uuid, text, integer, integer),
  public.hr_mark_payroll_paid(uuid, text, text),
  public.get_personnel_expense_summary(uuid, date, date),
  public.expense_is_personnel_category(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_personnel_costs(uuid),
  public.hr_record_salary_payment(uuid, uuid, bigint, date, text, text, text, text, text, text, uuid, text),
  public.hr_set_salary_payment_status(uuid, text, text, date, text),
  public.hr_list_salary_payments(uuid, date, date, uuid, text, integer, integer),
  public.hr_mark_payroll_paid(uuid, text, text),
  public.get_personnel_expense_summary(uuid, date, date),
  public.expense_is_personnel_category(text) TO authenticated, service_role;

-- ── VERIFY (after applying) ──────────────────────────────────────────────────────────────────────────────────────
-- 1. One overload each, none executable by anon:
--    select p.proname, count(*), bool_or(has_function_privilege('anon', p.oid, 'execute')) from pg_proc p
--     where p.pronamespace = 'public'::regnamespace and p.proname in ('hr_mark_payroll_paid', 'hr_record_salary_payment',
--       'hr_set_salary_payment_status', 'hr_list_salary_payments', 'get_personnel_expense_summary', 'can_view_personnel_costs')
--     group by 1;                                                   -- each count 1, anon false
-- 2. RLS on, no write grant: select relrowsecurity from pg_class where oid = 'public.hr_salary_payments'::regclass;
--    select privilege_type from information_schema.role_table_grants where table_name = 'hr_salary_payments' and grantee = 'authenticated';
--    -- true; SELECT only
-- 3. Every paid pay run is backfilled: select count(*) from hr_payroll_entries x join hr_payroll_periods p on p.id = x.period_id
--     where p.status = 'paid' and x.net_kobo > 0 and not exists (select 1 from hr_salary_payments s where s.entry_id = x.id); -- 0
-- 4. As a cashier (rolled back): select get_personnel_expense_summary('<business>', null, null); -- {"allowed": false}
