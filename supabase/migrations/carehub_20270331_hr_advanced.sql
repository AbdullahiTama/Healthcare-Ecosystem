-- carehub_20270331_hr_advanced.sql
-- Status: APPLIED 2026-12-17 (version 20261217070245), owner's go-ahead. Applied text md5 d7f8dc622f3750d72beb45b921ff5cca
--   (this file as it was before this status line changed, at commit cacb021). The database fetched that commit's file
--   itself (pg_net) and one DO statement checked its md5 and length, executed it and wrote the schema_migrations row,
--   so the text was never retyped; a full dry run (executed, then rolled back by a deliberate error) came first.
--   Probes after applying (28-31): all 39 employee, attendance and HR tables have RLS on and grant anon nothing; none of
--   the 78 HR SECURITY DEFINER functions is executable by anon; hr_reminder_log is service_role only; the hr-documents
--   bucket is private; businesses.timezone is Africa/Lagos on all 41 rows. Rolled back, as anon: pay and employee
--   tables and the payroll RPCs refused; as a signed-in user with no employee record: 0 payslips, 0 pay rows, direct
--   INSERT into hr_compensation refused, hr_set_compensation "Employee not found", hr_payslip "Payslip not found",
--   hr_send_due_reminders refused. Advisors: no new ERROR and no anon finding. WARN 0029 lists the 56 HR and attendance
--   RPCs as SECURITY DEFINER functions callable by authenticated: intended (each checks the caller), as for the
--   project's other 442. INFO: hr_reminder_log has RLS and no policy (intended), unindexed foreign keys and unused
--   indexes on the new, empty tables.
--
-- WHAT
--   Advanced HRM (Part C, Stage 7).
--   1. Compensation and payroll (canManagePayroll only: HR administration does not imply it; the owner level has it).
--      - hr_payroll_settings: the business's own choices (currency; whether unpaid leave and absence reduce monthly pay).
--        Both deductions are off until the business turns them on.
--      - hr_pay_components: the business's own earnings and deductions (e.g. "Transport allowance", "Staff loan",
--        "PAYE (as advised by our accountant)"). Nothing is seeded and NOTHING IS CALCULATED FOR TAX, PENSION, NHF OR ANY
--        OTHER STATUTORY ITEM: a statutory deduction is a component whose amount the business enters, from its own advice.
--      - hr_compensation: versioned salary structures (monthly, daily or hourly basis; overtime rate; recurring lines),
--        effective-dated; a new version closes the previous one. Set through hr_set_compensation only.
--      - hr_payroll_periods (draft → calculated → approved → paid; or cancelled), hr_pay_adjustments (one-off earnings and
--        deductions for a period, approved by a second payroll holder), hr_payroll_entries (one per employee per period:
--        inputs from attendance, overtime and leave; labelled lines; gross, deductions, net; warnings).
--      - hr_calculate_payroll recalculates a draft; hr_approve_payroll locks it (approver ≠ the person who calculated it,
--        the owner level excepted) and publishes payslips; hr_mark_payroll_paid records the payment reference. Nothing
--        moves money: payment stays with the business's bank. Corrections after approval go into the next period.
--      - hr_my_payslips / hr_payslip: the employee reads their own approved payslips; nobody else but payroll does.
--   2. Performance (canManagePerformance; HR administration implies it): review cycles, objectives (the line manager and
--      performance managers set them; the employee updates progress), appraisals (self review → manager review →
--      completed → acknowledged), feedback.
--   3. Training and certifications with expiry dates (renewal reminders). An employee may add their own; HR verifies.
--   4. hr_actions: recognition and formal actions (warnings, improvement plans). Warnings are HR administration only and
--      are withdrawn, never deleted; the employee sees an action only when it is shared, and may respond.
--   5. hr_change_requests: self-service changes. Contact details apply at once; legal name and date of birth wait for an
--      employee manager's approval (not their own).
--   6. hr_send_due_reminders (service_role, idempotent through hr_reminder_log): expiring documents and certifications,
--      overdue onboarding tasks, leave waiting more than three days.
--   7. Reports: headcount, turnover, leave, attendance. Each checks its own permission; nothing here filters in the
--      browser.
--
-- SECURITY
--   Pay data is readable by payroll holders only (RLS) and by the employee for their own approved payslips (RPC). No
--   pay table is granted for writing: every change goes through a SECURITY DEFINER function that checks the caller and
--   writes hr_audit_events (scope 'payroll'). Performance, actions and change requests follow the same pattern with
--   their own scopes. Warnings are not shown to line managers.
--
-- ROLLBACK
--   DROP the functions and tables created here. Additive only: no existing table or column is changed.

-- ── 1. Compensation and payroll ───────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hr_payroll_settings (
  business_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE RESTRICT,
  currency text NOT NULL DEFAULT 'NGN' CHECK (currency ~ '^[A-Z]{3}$'),
  deduct_unpaid_leave boolean NOT NULL DEFAULT false,
  deduct_absence boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

CREATE TABLE IF NOT EXISTS public.hr_pay_components (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  kind text NOT NULL CHECK (kind IN ('earning', 'deduction')),
  description text CHECK (description IS NULL OR length(description) <= 500),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS hr_pay_components_name_key ON public.hr_pay_components (business_id, lower(name));

CREATE TABLE IF NOT EXISTS public.hr_compensation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  effective_from date NOT NULL,
  effective_to date,
  pay_basis text NOT NULL CHECK (pay_basis IN ('monthly', 'daily', 'hourly')),
  base_amount_kobo bigint NOT NULL CHECK (base_amount_kobo BETWEEN 0 AND 10000000000000),
  overtime_hourly_kobo bigint CHECK (overtime_hourly_kobo IS NULL OR overtime_hourly_kobo BETWEEN 0 AND 100000000000),
  lines jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) <= 30),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 1000),
  recorded_by uuid,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hr_compensation_dates CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE INDEX IF NOT EXISTS hr_compensation_employee_idx ON public.hr_compensation (employee_id, effective_from DESC);

CREATE TABLE IF NOT EXISTS public.hr_payroll_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  start_date date NOT NULL,
  end_date date NOT NULL,
  pay_date date,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'calculated', 'approved', 'paid', 'cancelled')),
  calculated_by uuid,
  calculated_at timestamptz,
  approved_by uuid,
  approved_at timestamptz,
  paid_by uuid,
  paid_at timestamptz,
  payment_reference text CHECK (payment_reference IS NULL OR length(payment_reference) <= 120),
  cancelled_by uuid,
  cancelled_at timestamptz,
  cancel_reason text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 500),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hr_payroll_periods_dates CHECK (end_date >= start_date AND end_date - start_date <= 62)
);
CREATE INDEX IF NOT EXISTS hr_payroll_periods_business_idx ON public.hr_payroll_periods (business_id, start_date DESC);

CREATE TABLE IF NOT EXISTS public.hr_pay_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_id uuid NOT NULL REFERENCES public.hr_payroll_periods(id) ON DELETE RESTRICT,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  component_id uuid NOT NULL REFERENCES public.hr_pay_components(id) ON DELETE RESTRICT,
  amount_kobo bigint NOT NULL CHECK (amount_kobo BETWEEN 1 AND 10000000000000),
  note text NOT NULL CHECK (length(btrim(note)) BETWEEN 3 AND 500),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by uuid,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 500)
);
CREATE INDEX IF NOT EXISTS hr_pay_adjustments_period_idx ON public.hr_pay_adjustments (period_id, employee_id);

CREATE TABLE IF NOT EXISTS public.hr_payroll_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_id uuid NOT NULL REFERENCES public.hr_payroll_periods(id) ON DELETE RESTRICT,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  employee_name text NOT NULL,
  job_title text,
  compensation_ids uuid[] NOT NULL DEFAULT '{}',
  pay_basis text NOT NULL,
  scheduled_days integer NOT NULL DEFAULT 0,
  present_days integer NOT NULL DEFAULT 0,
  worked_minutes integer NOT NULL DEFAULT 0,
  overtime_minutes integer NOT NULL DEFAULT 0,
  absent_days integer NOT NULL DEFAULT 0,
  incomplete_days integer NOT NULL DEFAULT 0,
  paid_leave_days integer NOT NULL DEFAULT 0,
  unpaid_leave_days integer NOT NULL DEFAULT 0,
  lines jsonb NOT NULL DEFAULT '[]'::jsonb,
  gross_kobo bigint NOT NULL DEFAULT 0,
  deductions_kobo bigint NOT NULL DEFAULT 0,
  net_kobo bigint NOT NULL DEFAULT 0,
  warnings text[] NOT NULL DEFAULT '{}',
  calculated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (period_id, employee_id)
);
CREATE INDEX IF NOT EXISTS hr_payroll_entries_employee_idx ON public.hr_payroll_entries (employee_id);

-- Writes: settings and components through RLS; periods through RLS for name and pay date only; everything else
-- through the payroll functions. An approved or paid period never changes again.
CREATE OR REPLACE FUNCTION public.hr_payroll_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_api boolean := current_user IN ('authenticated', 'anon'); v_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF TG_TABLE_NAME = 'hr_payroll_entries' AND NOT v_api THEN
      SELECT status INTO v_status FROM public.hr_payroll_periods WHERE id = OLD.period_id;
      IF v_status IN ('draft', 'calculated') THEN RETURN OLD; END IF;
    END IF;
    RAISE EXCEPTION 'Payroll records are never deleted' USING ERRCODE = '42501';
  END IF;
  IF TG_TABLE_NAME = 'hr_payroll_settings' THEN
    NEW.updated_at := now(); NEW.updated_by := auth.uid();
  ELSIF TG_TABLE_NAME = 'hr_pay_components' THEN
    IF TG_OP = 'UPDATE' THEN
      IF NEW.business_id IS DISTINCT FROM OLD.business_id OR NEW.kind IS DISTINCT FROM OLD.kind THEN
        RAISE EXCEPTION 'A component keeps its business and kind: create a new one instead' USING ERRCODE = '22023';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'hr_compensation' THEN
    IF v_api THEN RAISE EXCEPTION 'Pay is set through "Set pay", with an effective date and a reason' USING ERRCODE = '42501'; END IF;
    IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'effective_to') IS DISTINCT FROM (to_jsonb(OLD) - 'effective_to') THEN
      RAISE EXCEPTION 'A pay version is closed and a new one started, so its history stays' USING ERRCODE = '42501';
    END IF;
  ELSIF TG_TABLE_NAME = 'hr_payroll_periods' THEN
    IF TG_OP = 'INSERT' THEN
      IF v_api AND NEW.status <> 'draft' THEN RAISE EXCEPTION 'A payroll period starts as a draft' USING ERRCODE = '22023'; END IF;
      NEW.created_by := auth.uid(); NEW.created_at := now();
      NEW.calculated_by := NULL; NEW.calculated_at := NULL; NEW.approved_by := NULL; NEW.approved_at := NULL; NEW.paid_by := NULL;
      NEW.paid_at := NULL; NEW.payment_reference := NULL; NEW.cancelled_by := NULL; NEW.cancelled_at := NULL; NEW.cancel_reason := NULL;
      IF EXISTS (SELECT 1 FROM public.hr_payroll_periods WHERE business_id = NEW.business_id AND status <> 'cancelled'
                  AND start_date <= NEW.end_date AND end_date >= NEW.start_date) THEN
        RAISE EXCEPTION 'This period overlaps another payroll period' USING ERRCODE = '23P01';
      END IF;
    ELSE
      IF OLD.status IN ('approved', 'paid', 'cancelled') AND NOT (OLD.status = 'approved' AND NEW.status = 'paid' AND NOT v_api) THEN
        RAISE EXCEPTION 'This payroll is % and locked', OLD.status USING ERRCODE = '42501';
      END IF;
      IF v_api AND ((to_jsonb(NEW) - 'name' - 'pay_date') IS DISTINCT FROM (to_jsonb(OLD) - 'name' - 'pay_date')) THEN
        RAISE EXCEPTION 'Payroll moves through calculate, approve and paid' USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSE -- hr_pay_adjustments, hr_payroll_entries: written by the payroll functions only, while the period is open
    IF v_api THEN RAISE EXCEPTION 'Payroll is changed through its actions' USING ERRCODE = '42501'; END IF;
    SELECT status INTO v_status FROM public.hr_payroll_periods WHERE id = NEW.period_id;
    IF v_status NOT IN ('draft', 'calculated') THEN RAISE EXCEPTION 'This payroll is % and locked', v_status USING ERRCODE = '42501'; END IF;
  END IF;
  RETURN NEW;
END $$;
DO $payroll$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hr_payroll_settings', 'hr_pay_components', 'hr_compensation', 'hr_payroll_periods', 'hr_pay_adjustments', 'hr_payroll_entries'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_guard', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hr_payroll_guard()', t || '_guard', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hr_audit_row(%L)', t || '_audit', t, 'payroll');
  END LOOP;
END $payroll$;

-- A new pay version from a date. Lines: [{"component_id": uuid, "amount_kobo": integer}] paid or deducted every period.
CREATE OR REPLACE FUNCTION public.hr_set_compensation(p_employee uuid, p_effective_from date, p_pay_basis text, p_base_kobo bigint,
  p_overtime_hourly_kobo bigint, p_lines jsonb, p_reason text) RETURNS public.hr_compensation
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.employees; li jsonb; r public.hr_compensation; v_lines jsonb := coalesce(p_lines, '[]'::jsonb);
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(e.business_id, 'canManagePayroll') THEN RAISE EXCEPTION 'You are not allowed to set pay' USING ERRCODE = '42501'; END IF;
  IF p_effective_from IS NULL THEN RAISE EXCEPTION 'An effective date is required' USING ERRCODE = '22023'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023'; END IF;
  IF jsonb_typeof(v_lines) <> 'array' THEN RAISE EXCEPTION 'Lines must be a list' USING ERRCODE = '22023'; END IF;
  FOR li IN SELECT * FROM jsonb_array_elements(v_lines) LOOP
    IF jsonb_typeof(li) <> 'object' OR jsonb_typeof(li -> 'amount_kobo') <> 'number' OR jsonb_typeof(li -> 'component_id') <> 'string' THEN
      RAISE EXCEPTION 'Each line needs a component and an amount' USING ERRCODE = '22023';
    END IF;
    IF (li ->> 'amount_kobo')::numeric <= 0 OR (li ->> 'amount_kobo')::numeric <> trunc((li ->> 'amount_kobo')::numeric) THEN
      RAISE EXCEPTION 'Line amounts are whole kobo above zero' USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.hr_pay_components WHERE id::text = li ->> 'component_id' AND business_id = e.business_id AND active) THEN
      RAISE EXCEPTION 'Pay component not found' USING ERRCODE = 'P0002';
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.hr_compensation WHERE employee_id = e.id AND effective_from >= p_effective_from) THEN
    RAISE EXCEPTION 'A pay version already starts on or after this date' USING ERRCODE = '23P01';
  END IF;
  UPDATE public.hr_compensation SET effective_to = p_effective_from - 1
   WHERE employee_id = e.id AND effective_from < p_effective_from AND (effective_to IS NULL OR effective_to >= p_effective_from);
  INSERT INTO public.hr_compensation (business_id, employee_id, effective_from, pay_basis, base_amount_kobo, overtime_hourly_kobo, lines, reason, recorded_by)
  VALUES (e.business_id, e.id, p_effective_from, p_pay_basis, p_base_kobo, p_overtime_hourly_kobo, v_lines, btrim(p_reason), auth.uid())
  RETURNING * INTO r;
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION public.hr_add_pay_adjustment(p_period uuid, p_employee uuid, p_component uuid, p_amount_kobo bigint, p_note text)
RETURNS public.hr_pay_adjustments
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p public.hr_payroll_periods; r public.hr_pay_adjustments;
BEGIN
  SELECT * INTO p FROM public.hr_payroll_periods WHERE id = p_period FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payroll period not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(p.business_id, 'canManagePayroll') THEN RAISE EXCEPTION 'You are not allowed to change payroll' USING ERRCODE = '42501'; END IF;
  IF p.status NOT IN ('draft', 'calculated') THEN RAISE EXCEPTION 'This payroll is % and locked', p.status USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employees WHERE id = p_employee AND business_id = p.business_id) THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.hr_pay_components WHERE id = p_component AND business_id = p.business_id AND active) THEN
    RAISE EXCEPTION 'Pay component not found' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.hr_pay_adjustments (period_id, business_id, employee_id, component_id, amount_kobo, note, requested_by)
  VALUES (p.id, p.business_id, p_employee, p_component, p_amount_kobo, btrim(p_note), auth.uid()) RETURNING * INTO r;
  PERFORM public.hr_notify_holders(p.business_id, 'canManagePayroll', 'hr_payroll', 'Pay adjustment to review',
    p.name || ': an adjustment needs a second approval', '/dashboard/hr?tab=payroll',
    (SELECT id FROM public.staff WHERE business_id = p.business_id AND status = 'active' AND lower(email) = lower(auth.email()) LIMIT 1));
  RETURN r;
END $$;

-- Approved by a payroll holder other than the one who entered it (the owner level excepted). Changing the inputs of a
-- calculated payroll returns it to draft: it must be recalculated before it can be approved.
CREATE OR REPLACE FUNCTION public.hr_decide_pay_adjustment(p_adjustment uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS public.hr_pay_adjustments
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a public.hr_pay_adjustments;
BEGIN
  SELECT * INTO a FROM public.hr_pay_adjustments WHERE id = p_adjustment FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Adjustment not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(a.business_id, 'canManagePayroll') THEN RAISE EXCEPTION 'You are not allowed to change payroll' USING ERRCODE = '42501'; END IF;
  IF a.status <> 'pending' THEN RAISE EXCEPTION 'This adjustment was already decided' USING ERRCODE = '22023'; END IF;
  IF a.requested_by = auth.uid() AND NOT public.is_business_owner(a.business_id) THEN
    RAISE EXCEPTION 'Another payroll holder must approve an adjustment you entered' USING ERRCODE = '42501';
  END IF;
  IF NOT p_approve AND (p_note IS NULL OR length(btrim(p_note)) < 3) THEN RAISE EXCEPTION 'Give a reason for rejecting' USING ERRCODE = '22023'; END IF;
  UPDATE public.hr_pay_adjustments SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END, decided_by = auth.uid(), decided_at = now(),
    decision_note = nullif(btrim(coalesce(p_note, '')), '') WHERE id = a.id RETURNING * INTO a;
  UPDATE public.hr_payroll_periods SET status = 'draft' WHERE id = a.period_id AND status = 'calculated' AND p_approve;
  RETURN a;
END $$;

CREATE OR REPLACE FUNCTION public.hr_cancel_pay_adjustment(p_adjustment uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a public.hr_pay_adjustments;
BEGIN
  SELECT * INTO a FROM public.hr_pay_adjustments WHERE id = p_adjustment FOR UPDATE;
  IF NOT FOUND OR NOT public.hr_can(a.business_id, 'canManagePayroll') THEN RAISE EXCEPTION 'Adjustment not found' USING ERRCODE = 'P0002'; END IF;
  IF a.status NOT IN ('pending', 'approved') THEN RAISE EXCEPTION 'This adjustment is already closed' USING ERRCODE = '22023'; END IF;
  UPDATE public.hr_pay_adjustments SET status = 'cancelled', decided_by = auth.uid(), decided_at = now() WHERE id = a.id;
  UPDATE public.hr_payroll_periods SET status = 'draft' WHERE id = a.period_id AND status = 'calculated' AND a.status = 'approved';
END $$;

-- Attendance figures for one employee over a range (from attendance_day_rows, which payroll may read without holding
-- attendance permissions): working days are scheduled days, or Monday to Friday without a schedule.
CREATE OR REPLACE FUNCTION public.hr_pay_inputs(p_business uuid, p_employee uuid, p_from date, p_to date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_sched boolean; v jsonb;
BEGIN
  v_sched := EXISTS (SELECT 1 FROM public.attendance_schedules WHERE employee_id = p_employee AND effective_from <= p_to
                      AND (effective_to IS NULL OR effective_to >= p_from));
  WITH day_rows AS (
    SELECT r.*, (r.shift_name IS NOT NULL OR (NOT v_sched AND extract(isodow FROM r.work_date) < 6)) AS working,
           EXISTS (SELECT 1 FROM public.hr_leave_requests lr JOIN public.hr_leave_types lt ON lt.id = lr.leave_type_id
                   WHERE lr.employee_id = p_employee AND lr.status = 'approved' AND r.work_date BETWEEN lr.start_date AND lr.end_date AND lt.paid) AS paid_leave
    FROM public.attendance_day_rows(p_business, p_from, p_to, p_employee) r
  )
  SELECT jsonb_build_object(
    'scheduled_days', count(*) FILTER (WHERE working),
    'present_days', count(*) FILTER (WHERE worked_minutes > 0),
    'worked_minutes', coalesce(sum(worked_minutes), 0),
    'overtime_minutes', coalesce(sum(overtime_minutes), 0),
    'absent_days', count(*) FILTER (WHERE status = 'absent'),
    'incomplete_days', count(*) FILTER (WHERE status = 'incomplete'),
    'paid_leave_days', count(*) FILTER (WHERE status = 'on_leave' AND working AND paid_leave),
    'unpaid_leave_days', count(*) FILTER (WHERE status = 'on_leave' AND working AND NOT paid_leave))
  INTO v FROM day_rows;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.hr_calculate_payroll(p_period uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  p public.hr_payroll_periods; cfg public.hr_payroll_settings; e public.employees; v public.hr_compensation; adj record; c public.hr_pay_components;
  li jsonb; inp jsonb; vin jsonb; v_lines jsonb; v_warn text[]; v_comp uuid[]; v_basis text; v_days integer; v_from date; v_to date;
  v_vfrom date; v_vto date; v_frac numeric; v_amount numeric; v_working integer; v_gross bigint; v_ded bigint; v_count integer := 0;
  v_missing jsonb := '[]'::jsonb; v_done uuid[] := '{}';
BEGIN
  SELECT * INTO p FROM public.hr_payroll_periods WHERE id = p_period FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payroll period not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(p.business_id, 'canManagePayroll') THEN RAISE EXCEPTION 'You are not allowed to run payroll' USING ERRCODE = '42501'; END IF;
  IF p.status NOT IN ('draft', 'calculated') THEN RAISE EXCEPTION 'This payroll is % and locked', p.status USING ERRCODE = '42501'; END IF;
  SELECT * INTO cfg FROM public.hr_payroll_settings WHERE business_id = p.business_id;
  v_days := p.end_date - p.start_date + 1;
  FOR e IN SELECT * FROM public.employees WHERE business_id = p.business_id AND start_date <= p.end_date
             AND (end_date IS NULL OR end_date >= p.start_date) ORDER BY last_name, first_name LOOP
    v_from := greatest(p.start_date, e.start_date);
    v_to := least(p.end_date, coalesce(e.end_date, p.end_date));
    IF NOT EXISTS (SELECT 1 FROM public.hr_compensation WHERE employee_id = e.id AND effective_from <= v_to AND (effective_to IS NULL OR effective_to >= v_from)) THEN
      v_missing := v_missing || jsonb_build_object('employee_id', e.id, 'name', e.first_name || ' ' || e.last_name);
      CONTINUE;
    END IF;
    v_lines := '[]'::jsonb; v_warn := '{}'; v_comp := '{}';
    inp := public.hr_pay_inputs(p.business_id, e.id, v_from, v_to);
    FOR v IN SELECT * FROM public.hr_compensation WHERE employee_id = e.id AND effective_from <= v_to
               AND (effective_to IS NULL OR effective_to >= v_from) ORDER BY effective_from LOOP
      v_comp := v_comp || v.id; v_basis := v.pay_basis;
      v_vfrom := greatest(v_from, v.effective_from); v_vto := least(v_to, coalesce(v.effective_to, v_to));
      v_frac := (v_vto - v_vfrom + 1)::numeric / v_days;
      vin := CASE WHEN v_vfrom = v_from AND v_vto = v_to THEN inp ELSE public.hr_pay_inputs(p.business_id, e.id, v_vfrom, v_vto) END;
      IF v.pay_basis = 'monthly' THEN
        v_amount := v.base_amount_kobo * v_frac;
        v_lines := v_lines || jsonb_build_object('label', CASE WHEN v_frac < 1 THEN 'Basic pay (' || (v_vto - v_vfrom + 1) || ' of ' || v_days || ' days)' ELSE 'Basic pay' END,
          'kind', 'earning', 'amount_kobo', round(v_amount)::bigint, 'source', 'structure');
        IF coalesce(cfg.deduct_unpaid_leave, false) OR coalesce(cfg.deduct_absence, false) THEN
          v_working := public.hr_working_days(e.id, p.start_date, p.end_date);
          IF v_working = 0 THEN
            v_warn := array_append(v_warn, 'no_working_days_for_deductions');
          ELSE
            IF coalesce(cfg.deduct_unpaid_leave, false) AND (vin ->> 'unpaid_leave_days')::integer > 0 THEN
              v_lines := v_lines || jsonb_build_object('label', 'Unpaid leave (' || (vin ->> 'unpaid_leave_days') || ' day(s))', 'kind', 'deduction',
                'amount_kobo', round(v.base_amount_kobo::numeric / v_working * (vin ->> 'unpaid_leave_days')::integer)::bigint, 'source', 'leave');
            END IF;
            IF coalesce(cfg.deduct_absence, false) AND (vin ->> 'absent_days')::integer > 0 THEN
              v_lines := v_lines || jsonb_build_object('label', 'Absence (' || (vin ->> 'absent_days') || ' day(s))', 'kind', 'deduction',
                'amount_kobo', round(v.base_amount_kobo::numeric / v_working * (vin ->> 'absent_days')::integer)::bigint, 'source', 'attendance');
            END IF;
          END IF;
        END IF;
      ELSIF v.pay_basis = 'daily' THEN
        v_lines := v_lines || jsonb_build_object('label', 'Days worked (' || (vin ->> 'present_days') || ')', 'kind', 'earning',
          'amount_kobo', v.base_amount_kobo * (vin ->> 'present_days')::integer, 'source', 'attendance');
        IF (vin ->> 'paid_leave_days')::integer > 0 THEN
          v_lines := v_lines || jsonb_build_object('label', 'Paid leave (' || (vin ->> 'paid_leave_days') || ' day(s))', 'kind', 'earning',
            'amount_kobo', v.base_amount_kobo * (vin ->> 'paid_leave_days')::integer, 'source', 'leave');
        END IF;
      ELSE
        v_lines := v_lines || jsonb_build_object('label', 'Hours worked (' || round((vin ->> 'worked_minutes')::numeric / 60, 2) || ')', 'kind', 'earning',
          'amount_kobo', round(v.base_amount_kobo * (vin ->> 'worked_minutes')::numeric / 60)::bigint, 'source', 'attendance');
        IF (vin ->> 'paid_leave_days')::integer > 0 THEN v_warn := array_append(v_warn, 'hourly_paid_leave_not_included'); END IF;
      END IF;
      IF (vin ->> 'overtime_minutes')::integer > 0 THEN
        IF v.overtime_hourly_kobo IS NULL THEN
          v_warn := array_append(v_warn, 'overtime_without_rate');
        ELSE
          v_lines := v_lines || jsonb_build_object('label', 'Overtime (' || round((vin ->> 'overtime_minutes')::numeric / 60, 2) || ' h)', 'kind', 'earning',
            'amount_kobo', round(v.overtime_hourly_kobo * (vin ->> 'overtime_minutes')::numeric / 60)::bigint, 'source', 'attendance');
        END IF;
      END IF;
      FOR li IN SELECT * FROM jsonb_array_elements(v.lines) LOOP
        SELECT * INTO c FROM public.hr_pay_components WHERE id::text = li ->> 'component_id';
        v_lines := v_lines || jsonb_build_object('label', c.name, 'kind', c.kind, 'component_id', c.id,
          'amount_kobo', round((li ->> 'amount_kobo')::numeric * v_frac)::bigint, 'source', 'structure');
      END LOOP;
    END LOOP;
    FOR adj IN SELECT a.amount_kobo, a.note, pc.id AS component_id, pc.name, pc.kind FROM public.hr_pay_adjustments a
               JOIN public.hr_pay_components pc ON pc.id = a.component_id
               WHERE a.period_id = p.id AND a.employee_id = e.id AND a.status = 'approved' ORDER BY a.requested_at LOOP
      v_lines := v_lines || jsonb_build_object('label', adj.name, 'kind', adj.kind, 'component_id', adj.component_id,
        'amount_kobo', adj.amount_kobo, 'source', 'adjustment', 'note', adj.note);
    END LOOP;
    SELECT coalesce(sum((x ->> 'amount_kobo')::bigint) FILTER (WHERE x ->> 'kind' = 'earning'), 0),
           coalesce(sum((x ->> 'amount_kobo')::bigint) FILTER (WHERE x ->> 'kind' = 'deduction'), 0)
      INTO v_gross, v_ded FROM jsonb_array_elements(v_lines) x;
    IF e.status = 'suspended' THEN v_warn := array_append(v_warn, 'suspended'); END IF;
    IF e.start_date > p.start_date THEN v_warn := array_append(v_warn, 'joined_in_period'); END IF;
    IF e.end_date IS NOT NULL AND e.end_date < p.end_date THEN v_warn := array_append(v_warn, 'left_in_period'); END IF;
    IF (inp ->> 'incomplete_days')::integer > 0 THEN v_warn := array_append(v_warn, 'incomplete_attendance'); END IF;
    IF v_gross - v_ded < 0 THEN v_warn := array_append(v_warn, 'negative_net'); END IF;
    INSERT INTO public.hr_payroll_entries AS x (period_id, business_id, employee_id, employee_name, job_title, compensation_ids, pay_basis,
      scheduled_days, present_days, worked_minutes, overtime_minutes, absent_days, incomplete_days, paid_leave_days, unpaid_leave_days,
      lines, gross_kobo, deductions_kobo, net_kobo, warnings, calculated_at)
    VALUES (p.id, p.business_id, e.id, e.first_name || ' ' || e.last_name, e.job_title, v_comp, v_basis,
      (inp ->> 'scheduled_days')::integer, (inp ->> 'present_days')::integer, (inp ->> 'worked_minutes')::integer, (inp ->> 'overtime_minutes')::integer,
      (inp ->> 'absent_days')::integer, (inp ->> 'incomplete_days')::integer, (inp ->> 'paid_leave_days')::integer, (inp ->> 'unpaid_leave_days')::integer,
      v_lines, v_gross, v_ded, v_gross - v_ded, v_warn, now())
    ON CONFLICT (period_id, employee_id) DO UPDATE SET employee_name = EXCLUDED.employee_name, job_title = EXCLUDED.job_title,
      compensation_ids = EXCLUDED.compensation_ids, pay_basis = EXCLUDED.pay_basis, scheduled_days = EXCLUDED.scheduled_days,
      present_days = EXCLUDED.present_days, worked_minutes = EXCLUDED.worked_minutes, overtime_minutes = EXCLUDED.overtime_minutes,
      absent_days = EXCLUDED.absent_days, incomplete_days = EXCLUDED.incomplete_days, paid_leave_days = EXCLUDED.paid_leave_days,
      unpaid_leave_days = EXCLUDED.unpaid_leave_days, lines = EXCLUDED.lines, gross_kobo = EXCLUDED.gross_kobo,
      deductions_kobo = EXCLUDED.deductions_kobo, net_kobo = EXCLUDED.net_kobo, warnings = EXCLUDED.warnings, calculated_at = now();
    v_done := v_done || e.id; v_count := v_count + 1;
  END LOOP;
  -- a draft's entries for people no longer in it (no pay version any more, or moved) are working figures: removed
  DELETE FROM public.hr_payroll_entries WHERE period_id = p.id AND employee_id <> ALL (v_done);
  UPDATE public.hr_payroll_periods SET status = 'calculated', calculated_by = auth.uid(), calculated_at = now() WHERE id = p.id;
  RETURN jsonb_build_object('entries', v_count, 'missing_compensation', v_missing);
END $$;

CREATE OR REPLACE FUNCTION public.hr_approve_payroll(p_period uuid) RETURNS public.hr_payroll_periods
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p public.hr_payroll_periods; x record;
BEGIN
  SELECT * INTO p FROM public.hr_payroll_periods WHERE id = p_period FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payroll period not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(p.business_id, 'canManagePayroll') THEN RAISE EXCEPTION 'You are not allowed to approve payroll' USING ERRCODE = '42501'; END IF;
  IF p.status <> 'calculated' THEN RAISE EXCEPTION 'Calculate this payroll before approving it' USING ERRCODE = '22023'; END IF;
  IF p.calculated_by = auth.uid() AND NOT public.is_business_owner(p.business_id) THEN
    RAISE EXCEPTION 'Another payroll holder must approve a payroll you calculated' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.hr_pay_adjustments WHERE period_id = p.id AND status = 'pending') THEN
    RAISE EXCEPTION 'Decide the pending adjustments first' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.hr_payroll_entries WHERE period_id = p.id) THEN RAISE EXCEPTION 'This payroll has nobody in it' USING ERRCODE = '22023'; END IF;
  UPDATE public.hr_payroll_periods SET status = 'approved', approved_by = auth.uid(), approved_at = now() WHERE id = p.id RETURNING * INTO p;
  FOR x IN SELECT employee_id FROM public.hr_payroll_entries WHERE period_id = p.id LOOP
    PERFORM public.hr_notify_employee(x.employee_id, 'hr_payslip', 'Your payslip is ready', p.name, '/dashboard/my-hr?tab=payslips');
  END LOOP;
  RETURN p;
END $$;

CREATE OR REPLACE FUNCTION public.hr_mark_payroll_paid(p_period uuid, p_reference text) RETURNS public.hr_payroll_periods
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p public.hr_payroll_periods;
BEGIN
  SELECT * INTO p FROM public.hr_payroll_periods WHERE id = p_period FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payroll period not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(p.business_id, 'canManagePayroll') THEN RAISE EXCEPTION 'You are not allowed to change payroll' USING ERRCODE = '42501'; END IF;
  IF p.status <> 'approved' THEN RAISE EXCEPTION 'Only an approved payroll can be marked paid' USING ERRCODE = '22023'; END IF;
  IF p_reference IS NULL OR length(btrim(p_reference)) < 3 THEN RAISE EXCEPTION 'Enter the payment reference' USING ERRCODE = '22023'; END IF;
  UPDATE public.hr_payroll_periods SET status = 'paid', paid_by = auth.uid(), paid_at = now(), payment_reference = btrim(p_reference)
   WHERE id = p.id RETURNING * INTO p;
  RETURN p;
END $$;

CREATE OR REPLACE FUNCTION public.hr_cancel_payroll(p_period uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p public.hr_payroll_periods;
BEGIN
  SELECT * INTO p FROM public.hr_payroll_periods WHERE id = p_period FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payroll period not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(p.business_id, 'canManagePayroll') THEN RAISE EXCEPTION 'You are not allowed to change payroll' USING ERRCODE = '42501'; END IF;
  IF p.status NOT IN ('draft', 'calculated') THEN RAISE EXCEPTION 'An approved payroll cannot be cancelled' USING ERRCODE = '42501'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023'; END IF;
  UPDATE public.hr_payroll_periods SET status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now(), cancel_reason = btrim(p_reason) WHERE id = p.id;
END $$;

-- The employee's own payslips: approved or paid periods only.
CREATE OR REPLACE FUNCTION public.hr_my_payslips()
RETURNS TABLE (entry_id uuid, period_name text, start_date date, end_date date, pay_date date, status text, net_kobo bigint, currency text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT x.id, p.name, p.start_date, p.end_date, p.pay_date, p.status, x.net_kobo, coalesce(s.currency, 'NGN')
  FROM public.hr_payroll_entries x JOIN public.hr_payroll_periods p ON p.id = x.period_id
  LEFT JOIN public.hr_payroll_settings s ON s.business_id = p.business_id
  WHERE x.employee_id IN (SELECT public.hr_my_employee_ids()) AND p.status IN ('approved', 'paid')
  ORDER BY p.start_date DESC
$$;

CREATE OR REPLACE FUNCTION public.hr_payslip(p_entry uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE x public.hr_payroll_entries; p public.hr_payroll_periods;
BEGIN
  SELECT * INTO x FROM public.hr_payroll_entries WHERE id = p_entry;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payslip not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO p FROM public.hr_payroll_periods WHERE id = x.period_id;
  IF NOT (public.hr_can(x.business_id, 'canManagePayroll') OR (public.hr_is_me(x.employee_id) AND p.status IN ('approved', 'paid'))) THEN
    RAISE EXCEPTION 'Payslip not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN to_jsonb(x) - 'compensation_ids' || jsonb_build_object(
    'business_name', (SELECT name FROM public.businesses WHERE id = x.business_id),
    'employee_number', (SELECT employee_number FROM public.employees WHERE id = x.employee_id),
    'period', jsonb_build_object('name', p.name, 'start_date', p.start_date, 'end_date', p.end_date, 'pay_date', p.pay_date, 'status', p.status),
    'currency', coalesce((SELECT currency FROM public.hr_payroll_settings WHERE business_id = x.business_id), 'NGN'));
END $$;

-- ── 2. Performance ────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hr_review_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  start_date date NOT NULL,
  end_date date NOT NULL CHECK (end_date >= start_date),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'closed')),
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.hr_objectives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  cycle_id uuid REFERENCES public.hr_review_cycles(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 2 AND 200),
  description text CHECK (description IS NULL OR length(description) <= 2000),
  due_date date,
  weight integer CHECK (weight IS NULL OR weight BETWEEN 0 AND 100),
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'achieved', 'partially_achieved', 'not_achieved', 'cancelled')),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_objectives_employee_idx ON public.hr_objectives (employee_id, status);

CREATE TABLE IF NOT EXISTS public.hr_appraisals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  cycle_id uuid NOT NULL REFERENCES public.hr_review_cycles(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  reviewer_employee_id uuid REFERENCES public.employees(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'self_review' CHECK (status IN ('self_review', 'manager_review', 'completed', 'acknowledged')),
  self_assessment text CHECK (self_assessment IS NULL OR length(self_assessment) <= 5000),
  self_submitted_at timestamptz,
  manager_assessment text CHECK (manager_assessment IS NULL OR length(manager_assessment) <= 5000),
  strengths text CHECK (strengths IS NULL OR length(strengths) <= 2000),
  development text CHECK (development IS NULL OR length(development) <= 2000),
  overall_rating integer CHECK (overall_rating IS NULL OR overall_rating BETWEEN 1 AND 5),
  completed_by uuid,
  completed_at timestamptz,
  employee_comment text CHECK (employee_comment IS NULL OR length(employee_comment) <= 2000),
  acknowledged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (cycle_id, employee_id)
);

CREATE TABLE IF NOT EXISTS public.hr_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  kind text NOT NULL DEFAULT 'feedback' CHECK (kind IN ('praise', 'feedback', 'concern')),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 3 AND 2000),
  shared_with_employee boolean NOT NULL DEFAULT true,
  author_id uuid,
  author_email text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_feedback_employee_idx ON public.hr_feedback (employee_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.hr_performance_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_api boolean := current_user IN ('authenticated', 'anon'); v_biz uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF v_api THEN RAISE EXCEPTION 'Performance records are closed, not deleted' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF TG_TABLE_NAME = 'hr_review_cycles' THEN
    IF TG_OP = 'UPDATE' AND NEW.business_id IS DISTINCT FROM OLD.business_id THEN RAISE EXCEPTION 'A cycle stays with its business' USING ERRCODE = '22023'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.employee_id IS DISTINCT FROM OLD.employee_id THEN RAISE EXCEPTION 'A record stays with its employee' USING ERRCODE = '22023'; END IF;
  SELECT business_id INTO v_biz FROM public.employees WHERE id = NEW.employee_id;
  IF v_biz IS NULL THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  NEW.business_id := v_biz;
  IF TG_TABLE_NAME = 'hr_objectives' THEN
    IF NEW.cycle_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hr_review_cycles WHERE id = NEW.cycle_id AND business_id = v_biz) THEN
      RAISE EXCEPTION 'The review cycle belongs to another business' USING ERRCODE = '22023';
    END IF;
    IF TG_OP = 'INSERT' THEN NEW.created_by := auth.uid(); NEW.created_at := now();
    ELSE
      NEW.created_by := OLD.created_by; NEW.created_at := OLD.created_at;
      -- the employee updates progress; the objective itself is their manager's or HR's
      IF v_api AND NOT (public.hr_can(v_biz, 'canManagePerformance') OR public.hr_is_my_report(NEW.employee_id))
         AND (NEW.title, NEW.description, NEW.due_date, NEW.weight, NEW.status, NEW.cycle_id)
             IS DISTINCT FROM (OLD.title, OLD.description, OLD.due_date, OLD.weight, OLD.status, OLD.cycle_id) THEN
        RAISE EXCEPTION 'You update the progress; your manager changes the objective' USING ERRCODE = '42501';
      END IF;
    END IF;
    NEW.updated_at := now();
  ELSIF TG_TABLE_NAME = 'hr_feedback' THEN
    IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Feedback is not edited' USING ERRCODE = '42501'; END IF;
    NEW.author_id := auth.uid(); NEW.author_email := auth.email(); NEW.created_at := now();
  ELSE -- hr_appraisals: through the appraisal actions only
    IF v_api THEN RAISE EXCEPTION 'Appraisals move through their actions' USING ERRCODE = '42501'; END IF;
  END IF;
  RETURN NEW;
END $$;
DO $perf$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hr_review_cycles', 'hr_objectives', 'hr_appraisals', 'hr_feedback'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_guard', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hr_performance_guard()', t || '_guard', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hr_audit_row(%L)', t || '_audit', t, 'performance');
  END LOOP;
END $perf$;

CREATE OR REPLACE FUNCTION public.hr_start_appraisals(p_cycle uuid, p_employees uuid[] DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c public.hr_review_cycles; e record; v_n integer := 0;
BEGIN
  SELECT * INTO c FROM public.hr_review_cycles WHERE id = p_cycle;
  IF NOT FOUND THEN RAISE EXCEPTION 'Review cycle not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(c.business_id, 'canManagePerformance') THEN RAISE EXCEPTION 'You are not allowed to run reviews' USING ERRCODE = '42501'; END IF;
  IF c.status <> 'active' THEN RAISE EXCEPTION 'Start the review cycle first' USING ERRCODE = '22023'; END IF;
  FOR e IN SELECT id, manager_id FROM public.employees
           WHERE business_id = c.business_id AND status IN ('active', 'onboarding') AND (p_employees IS NULL OR id = ANY (p_employees))
             AND NOT EXISTS (SELECT 1 FROM public.hr_appraisals a WHERE a.cycle_id = c.id AND a.employee_id = employees.id) LOOP
    INSERT INTO public.hr_appraisals (business_id, cycle_id, employee_id, reviewer_employee_id) VALUES (c.business_id, c.id, e.id, e.manager_id);
    PERFORM public.hr_notify_employee(e.id, 'hr_appraisal', 'Your review has started', c.name || ': add your self review', '/dashboard/my-hr?tab=performance');
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;

CREATE OR REPLACE FUNCTION public.hr_submit_self_review(p_appraisal uuid, p_assessment text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a public.hr_appraisals;
BEGIN
  SELECT * INTO a FROM public.hr_appraisals WHERE id = p_appraisal FOR UPDATE;
  IF NOT FOUND OR NOT public.hr_is_me(a.employee_id) OR NOT public.hr_self_service_allowed() THEN RAISE EXCEPTION 'Review not found' USING ERRCODE = 'P0002'; END IF;
  IF a.status <> 'self_review' THEN RAISE EXCEPTION 'Your self review has already been submitted' USING ERRCODE = '22023'; END IF;
  IF p_assessment IS NULL OR length(btrim(p_assessment)) < 3 THEN RAISE EXCEPTION 'Write your self review' USING ERRCODE = '22023'; END IF;
  UPDATE public.hr_appraisals SET self_assessment = btrim(p_assessment), self_submitted_at = now(), status = 'manager_review' WHERE id = a.id;
  IF a.reviewer_employee_id IS NOT NULL THEN
    PERFORM public.hr_notify_employee(a.reviewer_employee_id, 'hr_appraisal', 'A self review is ready for you',
      (SELECT first_name || ' ' || last_name FROM public.employees WHERE id = a.employee_id), '/dashboard/my-hr?tab=team');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.hr_complete_appraisal(p_appraisal uuid, p_assessment text, p_rating integer, p_strengths text DEFAULT NULL,
  p_development text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a public.hr_appraisals;
BEGIN
  SELECT * INTO a FROM public.hr_appraisals WHERE id = p_appraisal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Review not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT (public.hr_can(a.business_id, 'canManagePerformance') OR public.hr_is_my_report(a.employee_id))
     OR (public.hr_is_me(a.employee_id) AND NOT public.is_business_owner(a.business_id)) THEN
    RAISE EXCEPTION 'You are not allowed to complete this review' USING ERRCODE = '42501';
  END IF;
  IF a.status NOT IN ('self_review', 'manager_review') THEN RAISE EXCEPTION 'This review is already complete' USING ERRCODE = '22023'; END IF;
  IF p_assessment IS NULL OR length(btrim(p_assessment)) < 3 THEN RAISE EXCEPTION 'Write the assessment' USING ERRCODE = '22023'; END IF;
  IF p_rating IS NULL OR p_rating NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION 'Choose a rating from 1 to 5' USING ERRCODE = '22023'; END IF;
  UPDATE public.hr_appraisals SET manager_assessment = btrim(p_assessment), overall_rating = p_rating, strengths = nullif(btrim(coalesce(p_strengths, '')), ''),
    development = nullif(btrim(coalesce(p_development, '')), ''), completed_by = auth.uid(), completed_at = now(), status = 'completed' WHERE id = a.id;
  PERFORM public.hr_notify_employee(a.employee_id, 'hr_appraisal', 'Your review is complete', 'Read it and add your comments', '/dashboard/my-hr?tab=performance');
END $$;

CREATE OR REPLACE FUNCTION public.hr_acknowledge_appraisal(p_appraisal uuid, p_comment text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a public.hr_appraisals;
BEGIN
  SELECT * INTO a FROM public.hr_appraisals WHERE id = p_appraisal FOR UPDATE;
  IF NOT FOUND OR NOT public.hr_is_me(a.employee_id) THEN RAISE EXCEPTION 'Review not found' USING ERRCODE = 'P0002'; END IF;
  IF a.status <> 'completed' THEN RAISE EXCEPTION 'This review is not ready to acknowledge' USING ERRCODE = '22023'; END IF;
  UPDATE public.hr_appraisals SET employee_comment = nullif(btrim(coalesce(p_comment, '')), ''), acknowledged_at = now(), status = 'acknowledged' WHERE id = a.id;
END $$;

-- ── 3. Training and certifications ────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hr_training_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  kind text NOT NULL DEFAULT 'course' CHECK (kind IN ('course', 'certification', 'licence')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 2 AND 200),
  provider text CHECK (provider IS NULL OR length(provider) <= 200),
  reference text CHECK (reference IS NULL OR length(reference) <= 120),
  completed_on date,
  expires_on date,
  document_id uuid REFERENCES public.employee_documents(id) ON DELETE RESTRICT,
  verified boolean NOT NULL DEFAULT false,
  verified_by uuid,
  verified_at timestamptz,
  notes text CHECK (notes IS NULL OR length(notes) <= 1000),
  recorded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CONSTRAINT hr_training_dates CHECK (expires_on IS NULL OR completed_on IS NULL OR expires_on >= completed_on)
);
CREATE INDEX IF NOT EXISTS hr_training_expiry_idx ON public.hr_training_records (business_id, expires_on) WHERE expires_on IS NOT NULL AND archived_at IS NULL;

CREATE OR REPLACE FUNCTION public.hr_training_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_manager boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user IN ('authenticated', 'anon') THEN RAISE EXCEPTION 'Training records are archived, not deleted' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.employee_id IS DISTINCT FROM OLD.employee_id THEN RAISE EXCEPTION 'A record stays with its employee' USING ERRCODE = '22023'; END IF;
  SELECT business_id INTO NEW.business_id FROM public.employees WHERE id = NEW.employee_id;
  IF NEW.business_id IS NULL THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  IF NEW.document_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.employee_documents WHERE id = NEW.document_id AND employee_id = NEW.employee_id) THEN
    RAISE EXCEPTION 'Document not found' USING ERRCODE = 'P0002';
  END IF;
  v_manager := current_user NOT IN ('authenticated', 'anon') OR public.hr_can(NEW.business_id, 'canManageEmployees');
  IF TG_OP = 'INSERT' THEN
    NEW.recorded_by := auth.uid(); NEW.created_at := now();
    NEW.verified := v_manager AND NEW.verified;
  ELSE
    NEW.recorded_by := OLD.recorded_by; NEW.created_at := OLD.created_at;
  END IF;
  IF NOT v_manager THEN NEW.verified := false; END IF;
  IF NEW.verified AND (TG_OP = 'INSERT' OR NOT OLD.verified) THEN NEW.verified_by := auth.uid(); NEW.verified_at := now();
  ELSIF NOT NEW.verified THEN NEW.verified_by := NULL; NEW.verified_at := NULL;
  ELSE NEW.verified_by := OLD.verified_by; NEW.verified_at := OLD.verified_at; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS hr_training_records_guard ON public.hr_training_records;
CREATE TRIGGER hr_training_records_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_training_records FOR EACH ROW EXECUTE FUNCTION public.hr_training_guard();
DROP TRIGGER IF EXISTS hr_training_records_audit ON public.hr_training_records;
CREATE TRIGGER hr_training_records_audit AFTER INSERT OR UPDATE OR DELETE ON public.hr_training_records FOR EACH ROW EXECUTE FUNCTION public.hr_audit_row('hr');

-- ── 4. Recognition and formal HR actions ──────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hr_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('recognition', 'commendation', 'verbal_warning', 'written_warning', 'final_warning', 'improvement_plan', 'other')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 200),
  details text NOT NULL CHECK (length(btrim(details)) BETWEEN 3 AND 5000),
  effective_date date NOT NULL,
  expires_on date,
  shared_with_employee boolean NOT NULL DEFAULT true,
  document_id uuid REFERENCES public.employee_documents(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
  employee_response text CHECK (employee_response IS NULL OR length(employee_response) <= 2000),
  acknowledged_at timestamptz,
  withdrawn_by uuid,
  withdrawn_at timestamptz,
  withdraw_reason text CHECK (withdraw_reason IS NULL OR length(withdraw_reason) <= 1000),
  recorded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hr_actions_dates CHECK (expires_on IS NULL OR expires_on >= effective_date)
);
CREATE INDEX IF NOT EXISTS hr_actions_employee_idx ON public.hr_actions (employee_id, effective_date DESC);

CREATE OR REPLACE FUNCTION public.hr_actions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN RAISE EXCEPTION 'HR actions are recorded through their actions' USING ERRCODE = '42501'; END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'HR actions are withdrawn, never deleted' USING ERRCODE = '42501'; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.employee_id, NEW.kind, NEW.title, NEW.details, NEW.effective_date, NEW.business_id)
                          IS DISTINCT FROM (OLD.employee_id, OLD.kind, OLD.title, OLD.details, OLD.effective_date, OLD.business_id) THEN
    RAISE EXCEPTION 'An HR action is withdrawn and a new one recorded, so its history stays' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS hr_actions_guard ON public.hr_actions;
CREATE TRIGGER hr_actions_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_actions FOR EACH ROW EXECUTE FUNCTION public.hr_actions_guard();
DROP TRIGGER IF EXISTS hr_actions_audit ON public.hr_actions;
CREATE TRIGGER hr_actions_audit AFTER INSERT OR UPDATE OR DELETE ON public.hr_actions FOR EACH ROW EXECUTE FUNCTION public.hr_audit_row('hr');

-- Recognition: HR administration, performance managers and the line manager. Everything else: HR administration only.
CREATE OR REPLACE FUNCTION public.hr_record_action(p_employee uuid, p_kind text, p_title text, p_details text, p_effective_date date,
  p_expires_on date DEFAULT NULL, p_shared boolean DEFAULT true, p_document uuid DEFAULT NULL) RETURNS public.hr_actions
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.employees; r public.hr_actions; v_praise boolean := p_kind IN ('recognition', 'commendation');
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT (public.hr_can(e.business_id, 'canAdministerHR')
          OR (v_praise AND (public.hr_can(e.business_id, 'canManagePerformance') OR public.hr_is_my_report(e.id)))) THEN
    RAISE EXCEPTION 'You are not allowed to record this' USING ERRCODE = '42501';
  END IF;
  IF public.hr_is_me(e.id) AND NOT public.is_business_owner(e.business_id) THEN RAISE EXCEPTION 'You cannot record this for yourself' USING ERRCODE = '42501'; END IF;
  IF p_effective_date IS NULL THEN RAISE EXCEPTION 'An effective date is required' USING ERRCODE = '22023'; END IF;
  IF p_document IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.employee_documents WHERE id = p_document AND employee_id = e.id) THEN
    RAISE EXCEPTION 'Document not found' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.hr_actions (business_id, employee_id, kind, title, details, effective_date, expires_on, shared_with_employee, document_id, recorded_by)
  VALUES (e.business_id, e.id, p_kind, btrim(p_title), btrim(p_details), p_effective_date, p_expires_on, coalesce(p_shared, true), p_document, auth.uid())
  RETURNING * INTO r;
  IF r.shared_with_employee THEN
    PERFORM public.hr_notify_employee(e.id, 'hr_action', CASE WHEN v_praise THEN 'You have been recognised' ELSE 'A formal HR record was added' END,
      r.title, '/dashboard/my-hr?tab=records');
  END IF;
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION public.hr_withdraw_action(p_action uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a public.hr_actions;
BEGIN
  SELECT * INTO a FROM public.hr_actions WHERE id = p_action FOR UPDATE;
  IF NOT FOUND OR NOT public.hr_can(a.business_id, 'canAdministerHR') THEN RAISE EXCEPTION 'Record not found' USING ERRCODE = 'P0002'; END IF;
  IF a.status = 'withdrawn' THEN RAISE EXCEPTION 'Already withdrawn' USING ERRCODE = '22023'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023'; END IF;
  UPDATE public.hr_actions SET status = 'withdrawn', withdrawn_by = auth.uid(), withdrawn_at = now(), withdraw_reason = btrim(p_reason) WHERE id = a.id;
END $$;

CREATE OR REPLACE FUNCTION public.hr_respond_to_action(p_action uuid, p_response text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a public.hr_actions;
BEGIN
  SELECT * INTO a FROM public.hr_actions WHERE id = p_action FOR UPDATE;
  IF NOT FOUND OR NOT public.hr_is_me(a.employee_id) OR NOT a.shared_with_employee THEN RAISE EXCEPTION 'Record not found' USING ERRCODE = 'P0002'; END IF;
  IF a.acknowledged_at IS NOT NULL THEN RAISE EXCEPTION 'You have already responded' USING ERRCODE = '22023'; END IF;
  UPDATE public.hr_actions SET acknowledged_at = now(), employee_response = nullif(btrim(coalesce(p_response, '')), '') WHERE id = a.id;
END $$;

-- ── 5. Self-service change requests ───────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hr_change_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  changes jsonb NOT NULL CHECK (jsonb_typeof(changes) = 'object'),
  previous jsonb,
  sensitive boolean NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'applied', 'rejected', 'cancelled')),
  reason text CHECK (reason IS NULL OR length(reason) <= 1000),
  requested_by uuid,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 1000)
);
CREATE INDEX IF NOT EXISTS hr_change_requests_business_idx ON public.hr_change_requests (business_id, status);

CREATE OR REPLACE FUNCTION public.hr_change_requests_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN RAISE EXCEPTION 'Changes are requested through "Request a change"' USING ERRCODE = '42501'; END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Change requests are never deleted' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS hr_change_requests_guard ON public.hr_change_requests;
CREATE TRIGGER hr_change_requests_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_change_requests FOR EACH ROW EXECUTE FUNCTION public.hr_change_requests_guard();
DROP TRIGGER IF EXISTS hr_change_requests_audit ON public.hr_change_requests;
CREATE TRIGGER hr_change_requests_audit AFTER INSERT OR UPDATE OR DELETE ON public.hr_change_requests FOR EACH ROW EXECUTE FUNCTION public.hr_audit_row('hr');

-- Applies a validated change (internal).
CREATE OR REPLACE FUNCTION public.hr_apply_change(p_employee uuid, c jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF c ?| ARRAY['first_name', 'last_name', 'preferred_name'] THEN
    UPDATE public.employees SET
      first_name = CASE WHEN c ? 'first_name' THEN c ->> 'first_name' ELSE first_name END,
      last_name = CASE WHEN c ? 'last_name' THEN c ->> 'last_name' ELSE last_name END,
      preferred_name = CASE WHEN c ? 'preferred_name' THEN nullif(c ->> 'preferred_name', '') ELSE preferred_name END
    WHERE id = p_employee;
  END IF;
  IF c ?| ARRAY['date_of_birth', 'personal_email', 'personal_phone', 'home_address', 'emergency_contact_name', 'emergency_contact_phone', 'emergency_contact_relationship'] THEN
    INSERT INTO public.employee_private_details (employee_id, business_id) SELECT id, business_id FROM public.employees WHERE id = p_employee
    ON CONFLICT (employee_id) DO NOTHING;
    UPDATE public.employee_private_details SET
      date_of_birth = CASE WHEN c ? 'date_of_birth' THEN (c ->> 'date_of_birth')::date ELSE date_of_birth END,
      personal_email = CASE WHEN c ? 'personal_email' THEN nullif(c ->> 'personal_email', '') ELSE personal_email END,
      personal_phone = CASE WHEN c ? 'personal_phone' THEN nullif(c ->> 'personal_phone', '') ELSE personal_phone END,
      home_address = CASE WHEN c ? 'home_address' THEN nullif(c ->> 'home_address', '') ELSE home_address END,
      emergency_contact_name = CASE WHEN c ? 'emergency_contact_name' THEN nullif(c ->> 'emergency_contact_name', '') ELSE emergency_contact_name END,
      emergency_contact_phone = CASE WHEN c ? 'emergency_contact_phone' THEN nullif(c ->> 'emergency_contact_phone', '') ELSE emergency_contact_phone END,
      emergency_contact_relationship = CASE WHEN c ? 'emergency_contact_relationship' THEN nullif(c ->> 'emergency_contact_relationship', '') ELSE emergency_contact_relationship END
    WHERE employee_id = p_employee;
  END IF;
END $$;

-- The employee asks to change their own details. Contact details apply at once; legal name and date of birth wait for
-- an employee manager.
CREATE OR REPLACE FUNCTION public.hr_request_change(p_employee uuid, p_changes jsonb, p_reason text DEFAULT NULL) RETURNS public.hr_change_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  e public.employees; pd public.employee_private_details; k text; v_sensitive boolean := false; r public.hr_change_requests; v_prev jsonb;
  v_contact text[] := ARRAY['personal_email', 'personal_phone', 'home_address', 'emergency_contact_name', 'emergency_contact_phone', 'emergency_contact_relationship'];
  v_identity text[] := ARRAY['first_name', 'last_name', 'preferred_name', 'date_of_birth'];
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee FOR UPDATE;
  IF NOT FOUND OR NOT public.hr_is_me(e.id) OR NOT public.hr_self_service_allowed() THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'object' OR p_changes = '{}'::jsonb THEN RAISE EXCEPTION 'Nothing to change' USING ERRCODE = '22023'; END IF;
  FOR k IN SELECT jsonb_object_keys(p_changes) LOOP
    IF NOT (k = ANY (v_contact || v_identity)) THEN RAISE EXCEPTION 'This detail is changed by HR: %', k USING ERRCODE = '22023'; END IF;
    IF jsonb_typeof(p_changes -> k) NOT IN ('string', 'null') OR length(coalesce(p_changes ->> k, '')) > 500 THEN
      RAISE EXCEPTION 'Check the value for %', replace(k, '_', ' ') USING ERRCODE = '22023';
    END IF;
    IF k = ANY (v_identity) THEN v_sensitive := true; END IF;
  END LOOP;
  IF p_changes ?| ARRAY['first_name', 'last_name'] AND (length(btrim(coalesce(p_changes ->> 'first_name', e.first_name))) = 0
                                                       OR length(btrim(coalesce(p_changes ->> 'last_name', e.last_name))) = 0) THEN
    RAISE EXCEPTION 'A name cannot be empty' USING ERRCODE = '22023';
  END IF;
  IF p_changes ? 'date_of_birth' THEN
    BEGIN
      IF (p_changes ->> 'date_of_birth')::date NOT BETWEEN date '1900-01-01' AND current_date THEN RAISE EXCEPTION 'bad'; END IF;
    EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Check the date of birth' USING ERRCODE = '22023';
    END;
  END IF;
  IF nullif(p_changes ->> 'personal_email', '') IS NOT NULL AND p_changes ->> 'personal_email' !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
    RAISE EXCEPTION 'Check the email address' USING ERRCODE = '22023';
  END IF;
  IF v_sensitive AND EXISTS (SELECT 1 FROM public.hr_change_requests WHERE employee_id = e.id AND status = 'pending') THEN
    RAISE EXCEPTION 'You already have a change waiting for approval' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO pd FROM public.employee_private_details WHERE employee_id = e.id;
  SELECT jsonb_object_agg(key, src -> key) INTO v_prev
  FROM jsonb_object_keys(p_changes) key, LATERAL (SELECT to_jsonb(e) || coalesce(to_jsonb(pd), '{}'::jsonb) AS src) s;
  INSERT INTO public.hr_change_requests (business_id, employee_id, changes, previous, sensitive, status, reason, requested_by, decided_at)
  VALUES (e.business_id, e.id, p_changes, v_prev, v_sensitive, CASE WHEN v_sensitive THEN 'pending' ELSE 'applied' END,
          nullif(btrim(coalesce(p_reason, '')), ''), auth.uid(), CASE WHEN v_sensitive THEN NULL ELSE now() END)
  RETURNING * INTO r;
  IF v_sensitive THEN
    PERFORM public.hr_notify_holders(e.business_id, 'canManageEmployees', 'hr_change_request', 'Personal details change to review',
      e.first_name || ' ' || e.last_name, '/dashboard/hr?tab=requests', e.staff_id);
  ELSE
    PERFORM public.hr_apply_change(e.id, p_changes);
  END IF;
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION public.hr_decide_change(p_request uuid, p_approve boolean, p_note text DEFAULT NULL) RETURNS public.hr_change_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r public.hr_change_requests;
BEGIN
  SELECT * INTO r FROM public.hr_change_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND OR NOT public.hr_can(r.business_id, 'canManageEmployees') THEN RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002'; END IF;
  IF public.hr_is_me(r.employee_id) AND NOT public.is_business_owner(r.business_id) THEN RAISE EXCEPTION 'Someone else must approve your own change' USING ERRCODE = '42501'; END IF;
  IF r.status <> 'pending' THEN RAISE EXCEPTION 'This request was already decided' USING ERRCODE = '22023'; END IF;
  IF NOT p_approve AND (p_note IS NULL OR length(btrim(p_note)) < 3) THEN RAISE EXCEPTION 'Give a reason for declining' USING ERRCODE = '22023'; END IF;
  IF p_approve THEN PERFORM public.hr_apply_change(r.employee_id, r.changes); END IF;
  UPDATE public.hr_change_requests SET status = CASE WHEN p_approve THEN 'applied' ELSE 'rejected' END, decided_by = auth.uid(), decided_at = now(),
    decision_note = nullif(btrim(coalesce(p_note, '')), '') WHERE id = r.id RETURNING * INTO r;
  PERFORM public.hr_notify_employee(r.employee_id, 'hr_change_request', 'Your change was ' || CASE WHEN p_approve THEN 'approved' ELSE 'declined' END,
    coalesce(r.decision_note, 'Personal details'), '/dashboard/my-hr?tab=profile');
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION public.hr_cancel_change(p_request uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r public.hr_change_requests;
BEGIN
  SELECT * INTO r FROM public.hr_change_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND OR NOT public.hr_is_me(r.employee_id) THEN RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002'; END IF;
  IF r.status <> 'pending' THEN RAISE EXCEPTION 'This request was already decided' USING ERRCODE = '22023'; END IF;
  UPDATE public.hr_change_requests SET status = 'cancelled', decided_by = auth.uid(), decided_at = now() WHERE id = r.id;
END $$;

-- ── 6. Reminders (service_role, once a day) ───────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hr_reminder_log (
  kind text NOT NULL,
  ref_id uuid NOT NULL,
  due_on date NOT NULL,
  business_id uuid NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, ref_id, due_on)
);

CREATE OR REPLACE FUNCTION public.hr_send_due_reminders() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; v_n integer := 0;
BEGIN
  -- documents expiring within 30 days
  FOR r IN SELECT d.id, d.business_id, d.employee_id, d.title, d.expires_on, d.shared_with_employee, e.first_name || ' ' || e.last_name AS name
           FROM public.employee_documents d JOIN public.employees e ON e.id = d.employee_id
           WHERE d.archived_at IS NULL AND d.expires_on IS NOT NULL AND e.status <> 'exited'
             AND d.expires_on <= public.hr_today(d.business_id) + 30 LOOP
    INSERT INTO public.hr_reminder_log (kind, ref_id, due_on, business_id) VALUES ('document_expiry', r.id, r.expires_on, r.business_id) ON CONFLICT DO NOTHING;
    IF FOUND THEN
      PERFORM public.hr_notify_holders(r.business_id, 'canManageEmployees', 'hr_reminder', 'Document expiring',
        r.name || ': ' || r.title || ' expires ' || to_char(r.expires_on, 'DD Mon YYYY'), '/dashboard/hr?tab=employees', NULL);
      IF r.shared_with_employee THEN
        PERFORM public.hr_notify_employee(r.employee_id, 'hr_reminder', 'Document expiring', r.title || ' expires ' || to_char(r.expires_on, 'DD Mon YYYY'), '/dashboard/my-hr?tab=documents');
      END IF;
      v_n := v_n + 1;
    END IF;
  END LOOP;
  -- certifications and licences expiring within 30 days
  FOR r IN SELECT t.id, t.business_id, t.employee_id, t.title, t.expires_on, e.first_name || ' ' || e.last_name AS name
           FROM public.hr_training_records t JOIN public.employees e ON e.id = t.employee_id
           WHERE t.archived_at IS NULL AND t.expires_on IS NOT NULL AND e.status <> 'exited'
             AND t.expires_on <= public.hr_today(t.business_id) + 30 LOOP
    INSERT INTO public.hr_reminder_log (kind, ref_id, due_on, business_id) VALUES ('training_expiry', r.id, r.expires_on, r.business_id) ON CONFLICT DO NOTHING;
    IF FOUND THEN
      PERFORM public.hr_notify_holders(r.business_id, 'canManageEmployees', 'hr_reminder', 'Renewal due',
        r.name || ': ' || r.title || ' expires ' || to_char(r.expires_on, 'DD Mon YYYY'), '/dashboard/hr?tab=training', NULL);
      PERFORM public.hr_notify_employee(r.employee_id, 'hr_reminder', 'Renewal due', r.title || ' expires ' || to_char(r.expires_on, 'DD Mon YYYY'), '/dashboard/my-hr?tab=training');
      v_n := v_n + 1;
    END IF;
  END LOOP;
  -- onboarding tasks due or overdue
  FOR r IN SELECT t.id, t.business_id, t.title, t.due_date, e.first_name || ' ' || e.last_name AS name
           FROM public.hr_onboarding_tasks t JOIN public.employees e ON e.id = t.employee_id
           WHERE t.status = 'pending' AND t.due_date IS NOT NULL AND e.status IN ('onboarding', 'active')
             AND t.due_date <= public.hr_today(t.business_id) LOOP
    INSERT INTO public.hr_reminder_log (kind, ref_id, due_on, business_id) VALUES ('onboarding_due', r.id, r.due_date, r.business_id) ON CONFLICT DO NOTHING;
    IF FOUND THEN
      PERFORM public.hr_notify_holders(r.business_id, 'canManageEmployees', 'hr_reminder', 'Onboarding task due', r.name || ': ' || r.title, '/dashboard/hr?tab=onboarding', NULL);
      v_n := v_n + 1;
    END IF;
  END LOOP;
  -- leave waiting more than three days (sickness goes to HR administration only)
  FOR r IN SELECT lr.id, lr.business_id, lr.start_date, lt.is_sickness, e.first_name || ' ' || e.last_name AS name
           FROM public.hr_leave_requests lr JOIN public.hr_leave_types lt ON lt.id = lr.leave_type_id JOIN public.employees e ON e.id = lr.employee_id
           WHERE lr.status = 'pending' AND lr.requested_at < now() - interval '3 days' LOOP
    INSERT INTO public.hr_reminder_log (kind, ref_id, due_on, business_id) VALUES ('leave_pending', r.id, r.start_date, r.business_id) ON CONFLICT DO NOTHING;
    IF FOUND THEN
      PERFORM public.hr_notify_holders(r.business_id, CASE WHEN r.is_sickness THEN 'canAdministerHR' ELSE 'canApproveLeave' END, 'hr_reminder',
        'Leave waiting for a decision', r.name || ', from ' || to_char(r.start_date, 'DD Mon'), '/dashboard/hr?tab=leave', NULL);
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END $$;

-- ── 7. Reports ────────────────────────────────────────────────────────────────────────────────────────────────────
-- The businesses a report covers: the one asked for, or it and its branches, where the caller holds the permission.
CREATE OR REPLACE FUNCTION public.hr_report_scope(p_business uuid, p_perm text, p_include_branches boolean) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v uuid[];
BEGIN
  WITH RECURSIVE tree AS (
    SELECT id, 0 AS depth FROM public.businesses WHERE id = p_business
    UNION ALL
    SELECT b.id, t.depth + 1 FROM public.businesses b JOIN tree t ON b.parent_business_id = t.id WHERE coalesce(p_include_branches, false) AND t.depth < 10
  )
  SELECT array_agg(id) INTO v FROM tree WHERE public.hr_can(id, p_perm);
  IF v IS NULL OR NOT (p_business = ANY (v)) THEN RAISE EXCEPTION 'You are not allowed to see this report' USING ERRCODE = '42501'; END IF;
  RETURN v;
END $$;

-- Employed on the date, by business, department, employment type and current status.
CREATE OR REPLACE FUNCTION public.hr_report_headcount(p_business uuid, p_as_of date DEFAULT NULL, p_include_branches boolean DEFAULT false)
RETURNS TABLE (business_id uuid, business_name text, department text, employment_type text, status text, headcount integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_scope uuid[] := public.hr_report_scope(p_business, 'canManageEmployees', p_include_branches);
  v_date date := coalesce(p_as_of, public.hr_today(p_business));
BEGIN
  RETURN QUERY
  SELECT e.business_id, b.name, coalesce(d.name, 'No department'), e.employment_type, e.status, count(*)::integer
  FROM public.employees e JOIN public.businesses b ON b.id = e.business_id LEFT JOIN public.hr_departments d ON d.id = e.department_id
  WHERE e.business_id = ANY (v_scope) AND e.start_date <= v_date AND (e.end_date IS NULL OR e.end_date >= v_date)
  GROUP BY 1, 2, 3, 4, 5 ORDER BY 2, 3, 4, 5;
END $$;

CREATE OR REPLACE FUNCTION public.hr_report_turnover(p_business uuid, p_from date, p_to date, p_include_branches boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_scope uuid[] := public.hr_report_scope(p_business, 'canAdministerHR', p_include_branches);
  v_open integer; v_close integer; v_start integer; v_leave integer; v_reasons jsonb;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 731 THEN RAISE EXCEPTION 'Choose a period of up to two years' USING ERRCODE = '22023'; END IF;
  SELECT count(*) FILTER (WHERE start_date <= p_from AND (end_date IS NULL OR end_date >= p_from)),
         count(*) FILTER (WHERE start_date <= p_to AND (end_date IS NULL OR end_date >= p_to)),
         count(*) FILTER (WHERE start_date BETWEEN p_from AND p_to),
         count(*) FILTER (WHERE end_date BETWEEN p_from AND p_to)
    INTO v_open, v_close, v_start, v_leave
    FROM public.employees WHERE business_id = ANY (v_scope);
  SELECT coalesce(jsonb_object_agg(exit_reason, n), '{}'::jsonb) INTO v_reasons
    FROM (SELECT exit_reason, count(*) AS n FROM public.employees WHERE business_id = ANY (v_scope) AND end_date BETWEEN p_from AND p_to
          AND exit_reason IS NOT NULL GROUP BY exit_reason) x;
  RETURN jsonb_build_object('from', p_from, 'to', p_to, 'opening_headcount', v_open, 'closing_headcount', v_close, 'starters', v_start,
    'leavers', v_leave, 'leavers_by_reason', v_reasons,
    'turnover_percent', CASE WHEN v_open + v_close = 0 THEN NULL ELSE round(v_leave * 100.0 / ((v_open + v_close) / 2.0), 1) END);
END $$;

-- Leave by type. Sickness is reported to HR administration only.
CREATE OR REPLACE FUNCTION public.hr_report_leave(p_business uuid, p_from date, p_to date)
RETURNS TABLE (leave_type text, is_sickness boolean, requests integer, approved_days numeric, pending_requests integer, employees integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_admin boolean := public.hr_can(p_business, 'canAdministerHR');
BEGIN
  IF NOT (v_admin OR public.hr_can(p_business, 'canApproveLeave')) THEN RAISE EXCEPTION 'You are not allowed to see this report' USING ERRCODE = '42501'; END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 366 THEN RAISE EXCEPTION 'Choose a period of up to a year' USING ERRCODE = '22023'; END IF;
  RETURN QUERY
  SELECT t.name, t.is_sickness, count(r.id)::integer, coalesce(sum(r.days) FILTER (WHERE r.status = 'approved'), 0),
         count(r.id) FILTER (WHERE r.status = 'pending')::integer, count(DISTINCT r.employee_id)::integer
  FROM public.hr_leave_types t
  LEFT JOIN public.hr_leave_requests r ON r.leave_type_id = t.id AND r.status IN ('approved', 'pending') AND r.start_date <= p_to AND r.end_date >= p_from
  WHERE t.business_id = p_business AND (v_admin OR NOT t.is_sickness)
  GROUP BY t.name, t.is_sickness ORDER BY t.name;
END $$;

-- Attendance totals per employee (attendance managers and approvers; the day summary checks).
CREATE OR REPLACE FUNCTION public.hr_report_attendance(p_business uuid, p_from date, p_to date)
RETURNS TABLE (employee_id uuid, employee_name text, scheduled_days integer, present_days integer, absent_days integer, leave_days integer,
  incomplete_days integer, late_days integer, late_minutes integer, early_departure_minutes integer, overtime_minutes integer, worked_minutes integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT (public.hr_can(p_business, 'canManageAttendance') OR public.hr_can(p_business, 'canApproveAttendance')) THEN
    RAISE EXCEPTION 'You are not allowed to see this report' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT s.employee_id, min(s.employee_name), count(*) FILTER (WHERE s.shift_name IS NOT NULL)::integer,
         count(*) FILTER (WHERE s.status IN ('present', 'incomplete'))::integer, count(*) FILTER (WHERE s.status = 'absent')::integer,
         count(*) FILTER (WHERE s.status = 'on_leave')::integer, count(*) FILTER (WHERE s.status = 'incomplete')::integer,
         count(*) FILTER (WHERE s.late_minutes > 0)::integer, coalesce(sum(s.late_minutes), 0)::integer,
         coalesce(sum(s.early_departure_minutes), 0)::integer, coalesce(sum(s.overtime_minutes), 0)::integer, coalesce(sum(s.worked_minutes), 0)::integer
  FROM public.attendance_day_summary(p_business, p_from, p_to, NULL) s
  GROUP BY s.employee_id ORDER BY 2;
END $$;

-- ── 8. Row level security ─────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.hr_payroll_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_pay_components ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_compensation ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_payroll_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_pay_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_payroll_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_review_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_objectives ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_appraisals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_training_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_change_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_reminder_log ENABLE ROW LEVEL SECURITY;

DO $policies$
DECLARE t text;
BEGIN
  -- pay: payroll holders only
  FOREACH t IN ARRAY ARRAY['hr_payroll_settings', 'hr_pay_components', 'hr_compensation', 'hr_payroll_periods', 'hr_pay_adjustments', 'hr_payroll_entries'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "payroll: payroll holders read" ON public.%I', t);
    EXECUTE format($p$CREATE POLICY "payroll: payroll holders read" ON public.%I FOR SELECT TO authenticated USING (public.hr_can(business_id, 'canManagePayroll'))$p$, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hr_payroll_settings', 'hr_pay_components', 'hr_payroll_periods'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "payroll: payroll holders add" ON public.%I', t);
    EXECUTE format($p$CREATE POLICY "payroll: payroll holders add" ON public.%I FOR INSERT TO authenticated WITH CHECK (public.hr_can(business_id, 'canManagePayroll'))$p$, t);
    EXECUTE format('DROP POLICY IF EXISTS "payroll: payroll holders change" ON public.%I', t);
    EXECUTE format($p$CREATE POLICY "payroll: payroll holders change" ON public.%I FOR UPDATE TO authenticated
      USING (public.hr_can(business_id, 'canManagePayroll')) WITH CHECK (public.hr_can(business_id, 'canManagePayroll'))$p$, t);
  END LOOP;
END $policies$;

DROP POLICY IF EXISTS "review cycles: business reads" ON public.hr_review_cycles;
CREATE POLICY "review cycles: business reads" ON public.hr_review_cycles FOR SELECT TO authenticated USING (business_id IN (SELECT public.current_business_ids()));
DROP POLICY IF EXISTS "review cycles: performance managers add" ON public.hr_review_cycles;
CREATE POLICY "review cycles: performance managers add" ON public.hr_review_cycles FOR INSERT TO authenticated WITH CHECK (public.hr_can(business_id, 'canManagePerformance'));
DROP POLICY IF EXISTS "review cycles: performance managers change" ON public.hr_review_cycles;
CREATE POLICY "review cycles: performance managers change" ON public.hr_review_cycles FOR UPDATE TO authenticated
  USING (public.hr_can(business_id, 'canManagePerformance')) WITH CHECK (public.hr_can(business_id, 'canManagePerformance'));

DROP POLICY IF EXISTS "objectives: self, line manager and performance read" ON public.hr_objectives;
CREATE POLICY "objectives: self, line manager and performance read" ON public.hr_objectives FOR SELECT TO authenticated
  USING (public.hr_is_me(employee_id) OR public.hr_is_my_report(employee_id) OR public.hr_can(business_id, 'canManagePerformance'));
DROP POLICY IF EXISTS "objectives: set by the line manager, performance or self" ON public.hr_objectives;
CREATE POLICY "objectives: set by the line manager, performance or self" ON public.hr_objectives FOR INSERT TO authenticated
  WITH CHECK (public.hr_is_my_report(employee_id) OR public.hr_can(business_id, 'canManagePerformance')
              OR (public.hr_is_me(employee_id) AND public.hr_self_service_allowed()));
DROP POLICY IF EXISTS "objectives: updated by the line manager, performance or self" ON public.hr_objectives;
CREATE POLICY "objectives: updated by the line manager, performance or self" ON public.hr_objectives FOR UPDATE TO authenticated
  USING (public.hr_is_my_report(employee_id) OR public.hr_can(business_id, 'canManagePerformance')
         OR (public.hr_is_me(employee_id) AND public.hr_self_service_allowed()))
  WITH CHECK (public.hr_is_my_report(employee_id) OR public.hr_can(business_id, 'canManagePerformance')
              OR (public.hr_is_me(employee_id) AND public.hr_self_service_allowed()));

DROP POLICY IF EXISTS "appraisals: self, line manager and performance read" ON public.hr_appraisals;
CREATE POLICY "appraisals: self, line manager and performance read" ON public.hr_appraisals FOR SELECT TO authenticated
  USING (public.hr_is_me(employee_id) OR public.hr_is_my_report(employee_id) OR public.hr_can(business_id, 'canManagePerformance'));

DROP POLICY IF EXISTS "feedback: performance, line manager and (shared) self read" ON public.hr_feedback;
CREATE POLICY "feedback: performance, line manager and (shared) self read" ON public.hr_feedback FOR SELECT TO authenticated
  USING (public.hr_can(business_id, 'canManagePerformance') OR public.hr_is_my_report(employee_id)
         OR (shared_with_employee AND public.hr_is_me(employee_id)));
DROP POLICY IF EXISTS "feedback: given by performance or the line manager" ON public.hr_feedback;
CREATE POLICY "feedback: given by performance or the line manager" ON public.hr_feedback FOR INSERT TO authenticated
  WITH CHECK ((public.hr_is_my_report(employee_id) OR public.hr_can(business_id, 'canManagePerformance')) AND NOT public.hr_is_me(employee_id));

DROP POLICY IF EXISTS "training: self, line manager and employee managers read" ON public.hr_training_records;
CREATE POLICY "training: self, line manager and employee managers read" ON public.hr_training_records FOR SELECT TO authenticated
  USING (public.hr_is_me(employee_id) OR public.hr_is_my_report(employee_id) OR public.hr_can(business_id, 'canManageEmployees'));
DROP POLICY IF EXISTS "training: employee managers or self add" ON public.hr_training_records;
CREATE POLICY "training: employee managers or self add" ON public.hr_training_records FOR INSERT TO authenticated
  WITH CHECK (public.hr_can(business_id, 'canManageEmployees') OR (public.hr_is_me(employee_id) AND public.hr_self_service_allowed()));
DROP POLICY IF EXISTS "training: employee managers change" ON public.hr_training_records;
CREATE POLICY "training: employee managers change" ON public.hr_training_records FOR UPDATE TO authenticated
  USING (public.hr_can(business_id, 'canManageEmployees')) WITH CHECK (public.hr_can(business_id, 'canManageEmployees'));

-- Formal actions: HR administration; the employee when shared; recognition also to performance and the line manager.
DROP POLICY IF EXISTS "hr actions: protected read" ON public.hr_actions;
CREATE POLICY "hr actions: protected read" ON public.hr_actions FOR SELECT TO authenticated
  USING (public.hr_can(business_id, 'canAdministerHR') OR (shared_with_employee AND public.hr_is_me(employee_id))
         OR (kind IN ('recognition', 'commendation') AND (public.hr_can(business_id, 'canManagePerformance') OR public.hr_is_my_report(employee_id))));

DROP POLICY IF EXISTS "change requests: self and employee managers read" ON public.hr_change_requests;
CREATE POLICY "change requests: self and employee managers read" ON public.hr_change_requests FOR SELECT TO authenticated
  USING (public.hr_is_me(employee_id) OR public.hr_can(business_id, 'canManageEmployees'));

REVOKE ALL ON public.hr_payroll_settings, public.hr_pay_components, public.hr_compensation, public.hr_payroll_periods, public.hr_pay_adjustments,
  public.hr_payroll_entries, public.hr_review_cycles, public.hr_objectives, public.hr_appraisals, public.hr_feedback, public.hr_training_records,
  public.hr_actions, public.hr_change_requests, public.hr_reminder_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.hr_payroll_settings, public.hr_pay_components, public.hr_compensation, public.hr_payroll_periods, public.hr_pay_adjustments,
  public.hr_payroll_entries, public.hr_review_cycles, public.hr_objectives, public.hr_appraisals, public.hr_feedback, public.hr_training_records,
  public.hr_actions, public.hr_change_requests TO authenticated;
GRANT INSERT, UPDATE ON public.hr_payroll_settings, public.hr_pay_components, public.hr_payroll_periods, public.hr_review_cycles,
  public.hr_objectives, public.hr_training_records TO authenticated;
GRANT INSERT ON public.hr_feedback TO authenticated;

REVOKE ALL ON FUNCTION public.hr_payroll_guard(), public.hr_performance_guard(), public.hr_training_guard(), public.hr_actions_guard(),
  public.hr_change_requests_guard(), public.hr_apply_change(uuid, jsonb), public.hr_pay_inputs(uuid, uuid, date, date),
  public.hr_report_scope(uuid, text, boolean), public.hr_send_due_reminders() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hr_send_due_reminders() TO service_role;
REVOKE ALL ON FUNCTION public.hr_set_compensation(uuid, date, text, bigint, bigint, jsonb, text),
  public.hr_add_pay_adjustment(uuid, uuid, uuid, bigint, text), public.hr_decide_pay_adjustment(uuid, boolean, text),
  public.hr_cancel_pay_adjustment(uuid), public.hr_calculate_payroll(uuid), public.hr_approve_payroll(uuid),
  public.hr_mark_payroll_paid(uuid, text), public.hr_cancel_payroll(uuid, text), public.hr_my_payslips(), public.hr_payslip(uuid),
  public.hr_start_appraisals(uuid, uuid[]), public.hr_submit_self_review(uuid, text), public.hr_complete_appraisal(uuid, text, integer, text, text),
  public.hr_acknowledge_appraisal(uuid, text), public.hr_record_action(uuid, text, text, text, date, date, boolean, uuid),
  public.hr_withdraw_action(uuid, text), public.hr_respond_to_action(uuid, text), public.hr_request_change(uuid, jsonb, text),
  public.hr_decide_change(uuid, boolean, text), public.hr_cancel_change(uuid), public.hr_report_headcount(uuid, date, boolean),
  public.hr_report_turnover(uuid, date, date, boolean), public.hr_report_leave(uuid, date, date), public.hr_report_attendance(uuid, date, date)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_set_compensation(uuid, date, text, bigint, bigint, jsonb, text),
  public.hr_add_pay_adjustment(uuid, uuid, uuid, bigint, text), public.hr_decide_pay_adjustment(uuid, boolean, text),
  public.hr_cancel_pay_adjustment(uuid), public.hr_calculate_payroll(uuid), public.hr_approve_payroll(uuid),
  public.hr_mark_payroll_paid(uuid, text), public.hr_cancel_payroll(uuid, text), public.hr_my_payslips(), public.hr_payslip(uuid),
  public.hr_start_appraisals(uuid, uuid[]), public.hr_submit_self_review(uuid, text), public.hr_complete_appraisal(uuid, text, integer, text, text),
  public.hr_acknowledge_appraisal(uuid, text), public.hr_record_action(uuid, text, text, text, date, date, boolean, uuid),
  public.hr_withdraw_action(uuid, text), public.hr_respond_to_action(uuid, text), public.hr_request_change(uuid, jsonb, text),
  public.hr_decide_change(uuid, boolean, text), public.hr_cancel_change(uuid), public.hr_report_headcount(uuid, date, boolean),
  public.hr_report_turnover(uuid, date, date, boolean), public.hr_report_leave(uuid, date, date), public.hr_report_attendance(uuid, date, date)
  TO authenticated, service_role;
