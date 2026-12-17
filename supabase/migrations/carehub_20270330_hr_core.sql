-- carehub_20270330_hr_core.sql
-- Status: APPLIED 2026-12-17 (version 20261217065524), owner's go-ahead. Applied text md5 3065af882bb43ca760c2d12e96691fec
--   (this file as it was before this status line changed), after carehub_20270329_hr_attendance.sql. Probes after
--   applying: carehub_20270331_hr_advanced.sql.
--
-- WHAT
--   Core HRM (Part C, Stage 6).
--   1. Recruitment (canManageRecruitment only; HR administration does not imply it): hr_vacancies (job description,
--      requirements, openings, closing date, status), hr_applicants (stage), hr_applicant_events (stage history,
--      interview notes and ratings, decisions; append-only). hr_hire_applicant creates the employee in onboarding.
--      CVs go to the private hr-documents bucket under <business>/recruitment/<applicant>/.
--   2. Onboarding: hr_onboarding_templates (checklists) and hr_onboarding_tasks (tasks, documents, orientation, policy
--      acknowledgements, account). The account task completes when a CareHub login is linked (the existing staff
--      invitation creates the login; nothing here creates credentials). Activation is the existing 'activation' change.
--   3. Lifecycle: hr_offboard_employee (last working day, reason, note) and hr_rehire_employee. Both are job-history
--      changes: nothing is deleted, and the business's records (sales, attendance, leave, payroll) stay with the employee
--      record. When an exit takes effect (at once, or on its date through hr_apply_due_assignments) the schedule ends on
--      the last day, pending leave and leave after the last day are cancelled; the CareHub login is reported, not
--      changed: deactivating it stays with staff management (Staff module).
--   4. Leave: hr_leave_types (paid, sickness, needs a document, counts against a balance, working or calendar days),
--      hr_holidays (the business's own list; nothing is seeded — no statutory calendar is assumed), entitlements per
--      employee, type and year, and hr_leave_requests. Days are computed by the server from the employee's schedule and
--      the business's holidays. Overlapping requests are refused; the balance is checked at request and again at
--      approval (so concurrent approvals cannot overdraw it); cancelling approved leave restores the balance because
--      the balance is always derived from approved requests, never stored.
--      Sickness absence is protected: only the employee and HR administration see the request, its reason and its
--      document, and only HR administration decides it. Others see "on leave" in attendance, never the type.
--   5. hr_leave_on (carehub_20270329) now reads approved leave, so attendance shows on_leave instead of absent.
--
-- SECURITY
--   RLS on every table, per business, through hr_can (carehub_20270328). Decisions run in SECURITY DEFINER RPCs that
--   check the approver, refuse self-approval (the owner level excepted) and require a reason to reject. Leave approval
--   is canApproveLeave or the employee's own line manager (reporting line), so managers are not given blanket HR access.
--   Every change is in hr_audit_events (scopes 'recruitment', 'leave', 'hr').
--
-- ROLLBACK
--   Recreate hr_leave_on from carehub_20270329; DROP TRIGGER employees_account_task, employees_on_exit ON employees;
--   DROP the functions and tables created here; DROP the storage policies "hr recruitment: ...". Additive only: no
--   existing table or column is changed.

-- ── 1. Recruitment ────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hr_vacancies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 2 AND 120),
  department_id uuid REFERENCES public.hr_departments(id) ON DELETE RESTRICT,
  employment_type text NOT NULL DEFAULT 'full_time' CHECK (employment_type IN ('full_time', 'part_time', 'contract', 'temporary', 'intern', 'casual')),
  location text CHECK (location IS NULL OR length(location) <= 200),
  openings integer NOT NULL DEFAULT 1 CHECK (openings BETWEEN 1 AND 500),
  description text CHECK (description IS NULL OR length(description) <= 20000),
  requirements text CHECK (requirements IS NULL OR length(requirements) <= 10000),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'on_hold', 'closed', 'filled')),
  closing_date date,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_vacancies_business_idx ON public.hr_vacancies (business_id, status);

CREATE TABLE IF NOT EXISTS public.hr_applicants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  vacancy_id uuid NOT NULL REFERENCES public.hr_vacancies(id) ON DELETE RESTRICT,
  full_name text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 2 AND 160),
  email text CHECK (email IS NULL OR length(email) <= 200),
  phone text CHECK (phone IS NULL OR length(phone) <= 30),
  source text NOT NULL DEFAULT 'other' CHECK (source IN ('referral', 'walk_in', 'website', 'job_board', 'agency', 'internal', 'other')),
  cv_path text CHECK (cv_path IS NULL OR length(cv_path) <= 400),
  stage text NOT NULL DEFAULT 'applied' CHECK (stage IN ('applied', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn')),
  stage_changed_at timestamptz NOT NULL DEFAULT now(),
  employee_id uuid REFERENCES public.employees(id) ON DELETE RESTRICT,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hr_applicants_hired_has_employee CHECK ((stage = 'hired') = (employee_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS hr_applicants_vacancy_idx ON public.hr_applicants (vacancy_id, stage);

CREATE TABLE IF NOT EXISTS public.hr_applicant_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_id uuid NOT NULL REFERENCES public.hr_applicants(id) ON DELETE RESTRICT,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('stage_change', 'note', 'interview', 'decision')),
  from_stage text,
  to_stage text,
  note text CHECK (note IS NULL OR length(note) <= 5000),
  rating integer CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  interview_at timestamptz,
  recorded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_applicant_events_applicant_idx ON public.hr_applicant_events (applicant_id, created_at);

CREATE OR REPLACE FUNCTION public.hr_recruitment_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_api boolean := current_user IN ('authenticated', 'anon');
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF v_api THEN RAISE EXCEPTION 'Recruitment records are closed, not deleted' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF TG_TABLE_NAME = 'hr_vacancies' THEN
    NEW.updated_at := now();
    IF NEW.department_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hr_departments WHERE id = NEW.department_id AND business_id = NEW.business_id) THEN
      RAISE EXCEPTION 'The department belongs to another business' USING ERRCODE = '22023';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.business_id IS DISTINCT FROM OLD.business_id THEN RAISE EXCEPTION 'A vacancy stays with its business' USING ERRCODE = '22023'; END IF;
  ELSIF TG_TABLE_NAME = 'hr_applicants' THEN
    SELECT business_id INTO NEW.business_id FROM public.hr_vacancies WHERE id = NEW.vacancy_id;
    IF NEW.business_id IS NULL THEN RAISE EXCEPTION 'Vacancy not found' USING ERRCODE = 'P0002'; END IF;
    IF v_api THEN
      IF TG_OP = 'INSERT' AND (NEW.stage <> 'applied' OR NEW.employee_id IS NOT NULL) THEN
        RAISE EXCEPTION 'A new applicant starts at applied' USING ERRCODE = '22023';
      END IF;
      IF TG_OP = 'UPDATE' AND (NEW.stage IS DISTINCT FROM OLD.stage OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
                               OR NEW.vacancy_id IS DISTINCT FROM OLD.vacancy_id OR NEW.stage_changed_at IS DISTINCT FROM OLD.stage_changed_at) THEN
        RAISE EXCEPTION 'Stages change through the recruitment actions, so their history is kept' USING ERRCODE = '42501';
      END IF;
    END IF;
    IF NEW.cv_path IS NOT NULL AND (split_part(NEW.cv_path, '/', 1) <> NEW.business_id::text OR split_part(NEW.cv_path, '/', 2) <> 'recruitment') THEN
      RAISE EXCEPTION 'The CV is not in this business''s folder' USING ERRCODE = '22023';
    END IF;
  ELSE -- hr_applicant_events: append-only, written by the actions
    IF v_api OR TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Applicant history is written by the recruitment actions only' USING ERRCODE = '42501'; END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS hr_vacancies_guard ON public.hr_vacancies;
CREATE TRIGGER hr_vacancies_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_vacancies FOR EACH ROW EXECUTE FUNCTION public.hr_recruitment_guard();
DROP TRIGGER IF EXISTS hr_applicants_guard ON public.hr_applicants;
CREATE TRIGGER hr_applicants_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_applicants FOR EACH ROW EXECUTE FUNCTION public.hr_recruitment_guard();
DROP TRIGGER IF EXISTS hr_applicant_events_guard ON public.hr_applicant_events;
CREATE TRIGGER hr_applicant_events_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_applicant_events FOR EACH ROW EXECUTE FUNCTION public.hr_recruitment_guard();

CREATE OR REPLACE FUNCTION public.hr_move_applicant(p_applicant uuid, p_stage text, p_note text DEFAULT NULL) RETURNS public.hr_applicants
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a public.hr_applicants;
BEGIN
  SELECT * INTO a FROM public.hr_applicants WHERE id = p_applicant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Applicant not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(a.business_id, 'canManageRecruitment') THEN RAISE EXCEPTION 'You are not allowed to manage recruitment' USING ERRCODE = '42501'; END IF;
  IF p_stage NOT IN ('applied', 'screening', 'interview', 'offer', 'rejected', 'withdrawn') THEN
    RAISE EXCEPTION 'Use "hire" to hire an applicant' USING ERRCODE = '22023';
  END IF;
  IF a.stage = 'hired' THEN RAISE EXCEPTION 'This applicant was hired' USING ERRCODE = '22023'; END IF;
  IF a.stage = p_stage THEN RETURN a; END IF;
  IF p_stage = 'rejected' AND (p_note IS NULL OR length(btrim(p_note)) < 3) THEN RAISE EXCEPTION 'Record why the applicant was not taken forward' USING ERRCODE = '22023'; END IF;
  UPDATE public.hr_applicants SET stage = p_stage, stage_changed_at = now() WHERE id = a.id;
  INSERT INTO public.hr_applicant_events (applicant_id, business_id, kind, from_stage, to_stage, note, recorded_by)
  VALUES (a.id, a.business_id, CASE WHEN p_stage IN ('rejected', 'offer') THEN 'decision' ELSE 'stage_change' END, a.stage, p_stage, nullif(btrim(p_note), ''), auth.uid());
  SELECT * INTO a FROM public.hr_applicants WHERE id = a.id;
  RETURN a;
END $$;

CREATE OR REPLACE FUNCTION public.hr_add_applicant_note(p_applicant uuid, p_kind text, p_note text, p_rating integer DEFAULT NULL,
  p_interview_at timestamptz DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a public.hr_applicants;
BEGIN
  SELECT * INTO a FROM public.hr_applicants WHERE id = p_applicant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Applicant not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(a.business_id, 'canManageRecruitment') THEN RAISE EXCEPTION 'You are not allowed to manage recruitment' USING ERRCODE = '42501'; END IF;
  IF p_kind NOT IN ('note', 'interview') THEN RAISE EXCEPTION 'Unknown note' USING ERRCODE = '22023'; END IF;
  IF p_note IS NULL OR length(btrim(p_note)) < 2 THEN RAISE EXCEPTION 'Write the note' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.hr_applicant_events (applicant_id, business_id, kind, note, rating, interview_at, recorded_by)
  VALUES (a.id, a.business_id, p_kind, btrim(p_note), p_rating, p_interview_at, auth.uid());
END $$;

-- ── 2. Onboarding ─────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hr_onboarding_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  items jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) <= 60),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Items: [{"title": text, "kind": task|document|orientation|policy|account, "due_days": days from the start date}]
CREATE OR REPLACE FUNCTION public.hr_onboarding_templates_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE it jsonb; v_ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user IN ('authenticated', 'anon') THEN RAISE EXCEPTION 'Checklists are deactivated, not deleted' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.business_id IS DISTINCT FROM OLD.business_id THEN RAISE EXCEPTION 'A checklist stays with its business' USING ERRCODE = '22023'; END IF;
  FOR it IN SELECT * FROM jsonb_array_elements(NEW.items) LOOP
    -- nested checks: a later test may only run once the earlier one has passed (no cast of a non-number)
    v_ok := jsonb_typeof(it) = 'object';
    IF v_ok THEN v_ok := jsonb_typeof(it -> 'title') = 'string'; END IF;
    IF v_ok THEN v_ok := length(btrim(it ->> 'title')) BETWEEN 2 AND 200; END IF;
    IF v_ok AND it ? 'kind' THEN v_ok := coalesce(it ->> 'kind', '') IN ('task', 'document', 'orientation', 'policy', 'account'); END IF;
    IF v_ok AND it ? 'due_days' THEN v_ok := jsonb_typeof(it -> 'due_days') = 'number'; END IF;
    IF v_ok AND it ? 'due_days' THEN
      v_ok := (it ->> 'due_days')::numeric BETWEEN -365 AND 365 AND (it ->> 'due_days')::numeric = trunc((it ->> 'due_days')::numeric);
    END IF;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'Each checklist item needs a title (2 to 200 characters), a known kind and due days between -365 and 365' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS hr_onboarding_templates_guard ON public.hr_onboarding_templates;
CREATE TRIGGER hr_onboarding_templates_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_onboarding_templates FOR EACH ROW EXECUTE FUNCTION public.hr_onboarding_templates_guard();

CREATE TABLE IF NOT EXISTS public.hr_onboarding_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 2 AND 200),
  kind text NOT NULL DEFAULT 'task' CHECK (kind IN ('task', 'document', 'orientation', 'policy', 'account')),
  due_date date,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'skipped')),
  note text CHECK (note IS NULL OR length(note) <= 1000),
  completed_by uuid,
  completed_at timestamptz,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_onboarding_tasks_employee_idx ON public.hr_onboarding_tasks (employee_id, status);

CREATE OR REPLACE FUNCTION public.hr_onboarding_tasks_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user IN ('authenticated', 'anon') THEN RAISE EXCEPTION 'Onboarding tasks are skipped, not deleted' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.employee_id IS DISTINCT FROM OLD.employee_id THEN RAISE EXCEPTION 'A task stays with its employee' USING ERRCODE = '22023'; END IF;
  SELECT business_id INTO NEW.business_id FROM public.employees WHERE id = NEW.employee_id;
  IF NEW.business_id IS NULL THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  IF TG_OP = 'UPDATE' THEN NEW.created_by := OLD.created_by; NEW.created_at := OLD.created_at; ELSE NEW.created_by := auth.uid(); NEW.created_at := now(); END IF;
  IF NEW.status = 'pending' THEN NEW.completed_by := NULL; NEW.completed_at := NULL;
  ELSIF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN NEW.completed_by := auth.uid(); NEW.completed_at := now();
  ELSE NEW.completed_by := OLD.completed_by; NEW.completed_at := OLD.completed_at; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS hr_onboarding_tasks_guard ON public.hr_onboarding_tasks;
CREATE TRIGGER hr_onboarding_tasks_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_onboarding_tasks FOR EACH ROW EXECUTE FUNCTION public.hr_onboarding_tasks_guard();

-- Adds a template's items (title, kind, due_days from the start date) to an employee's checklist.
CREATE OR REPLACE FUNCTION public.hr_start_onboarding(p_employee uuid, p_template uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.employees; t public.hr_onboarding_templates; it jsonb; v_n integer := 0;
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(e.business_id, 'canManageEmployees') THEN RAISE EXCEPTION 'You are not allowed to onboard this employee' USING ERRCODE = '42501'; END IF;
  SELECT * INTO t FROM public.hr_onboarding_templates WHERE id = p_template AND business_id = e.business_id AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Checklist not found' USING ERRCODE = 'P0002'; END IF;
  FOR it IN SELECT * FROM jsonb_array_elements(t.items) LOOP
    INSERT INTO public.hr_onboarding_tasks (employee_id, title, kind, due_date, status)
    VALUES (e.id, left(btrim(it ->> 'title'), 200),
            CASE WHEN it ->> 'kind' IN ('task', 'document', 'orientation', 'policy', 'account') THEN it ->> 'kind' ELSE 'task' END,
            e.start_date + coalesce((it ->> 'due_days')::integer, 0),
            CASE WHEN it ->> 'kind' = 'account' AND e.staff_id IS NOT NULL THEN 'done' ELSE 'pending' END);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;

-- The employee acknowledges their own policy and document tasks.
CREATE OR REPLACE FUNCTION public.hr_complete_my_onboarding_task(p_task uuid, p_note text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t public.hr_onboarding_tasks;
BEGIN
  SELECT * INTO t FROM public.hr_onboarding_tasks WHERE id = p_task FOR UPDATE;
  IF NOT FOUND OR NOT public.hr_is_me(t.employee_id) OR NOT public.hr_self_service_allowed() THEN
    RAISE EXCEPTION 'Task not found' USING ERRCODE = 'P0002';
  END IF;
  IF t.kind NOT IN ('policy', 'document') THEN RAISE EXCEPTION 'HR completes this task' USING ERRCODE = '42501'; END IF;
  UPDATE public.hr_onboarding_tasks SET status = 'done', note = coalesce(nullif(btrim(p_note), ''), note) WHERE id = t.id;
END $$;

-- Linking a login completes the account task.
CREATE OR REPLACE FUNCTION public.hr_account_task_on_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.staff_id IS NOT NULL THEN
    UPDATE public.hr_onboarding_tasks SET status = 'done', note = coalesce(note, 'CareHub login linked')
     WHERE employee_id = NEW.id AND kind = 'account' AND status = 'pending';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS employees_account_task ON public.employees;
CREATE TRIGGER employees_account_task AFTER UPDATE OF staff_id ON public.employees FOR EACH ROW EXECUTE FUNCTION public.hr_account_task_on_link();

-- ── 3. Leave ──────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hr_leave_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  paid boolean NOT NULL DEFAULT true,
  is_sickness boolean NOT NULL DEFAULT false,
  requires_document boolean NOT NULL DEFAULT false,
  counts_against_balance boolean NOT NULL DEFAULT true,
  unit text NOT NULL DEFAULT 'working_days' CHECK (unit IN ('working_days', 'calendar_days')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS hr_leave_types_name_key ON public.hr_leave_types (business_id, lower(name));

CREATE TABLE IF NOT EXISTS public.hr_holidays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  holiday_date date NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, holiday_date)
);

CREATE TABLE IF NOT EXISTS public.hr_leave_entitlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  leave_type_id uuid NOT NULL REFERENCES public.hr_leave_types(id) ON DELETE RESTRICT,
  year integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  days numeric(6, 2) NOT NULL CHECK (days BETWEEN 0 AND 366),
  note text CHECK (note IS NULL OR length(note) <= 500),
  set_by uuid,
  set_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, leave_type_id, year)
);

CREATE TABLE IF NOT EXISTS public.hr_leave_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  leave_type_id uuid NOT NULL REFERENCES public.hr_leave_types(id) ON DELETE RESTRICT,
  start_date date NOT NULL,
  end_date date NOT NULL,
  days numeric(6, 2) NOT NULL CHECK (days > 0),
  reason text CHECK (reason IS NULL OR length(reason) <= 2000),
  document_id uuid REFERENCES public.employee_documents(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(decision_reason) <= 1000),
  cancelled_by uuid,
  cancelled_at timestamptz,
  cancel_reason text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 1000),
  CONSTRAINT hr_leave_requests_dates CHECK (end_date >= start_date AND extract(year FROM start_date) = extract(year FROM end_date))
);
CREATE INDEX IF NOT EXISTS hr_leave_requests_employee_idx ON public.hr_leave_requests (employee_id, start_date);
CREATE INDEX IF NOT EXISTS hr_leave_requests_business_idx ON public.hr_leave_requests (business_id, status, start_date);

CREATE OR REPLACE FUNCTION public.hr_leave_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user IN ('authenticated', 'anon') THEN RAISE EXCEPTION 'Leave records are cancelled or deactivated, not deleted' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF TG_TABLE_NAME = 'hr_leave_requests' THEN
    IF current_user IN ('authenticated', 'anon') THEN RAISE EXCEPTION 'Leave is requested and decided through its actions' USING ERRCODE = '42501'; END IF;
    IF TG_OP = 'UPDATE' AND OLD.status IN ('rejected', 'cancelled') THEN RAISE EXCEPTION 'A closed leave request cannot change' USING ERRCODE = '42501'; END IF;
  ELSIF TG_TABLE_NAME = 'hr_leave_entitlements' THEN
    SELECT business_id INTO NEW.business_id FROM public.employees WHERE id = NEW.employee_id;
    IF NOT EXISTS (SELECT 1 FROM public.hr_leave_types WHERE id = NEW.leave_type_id AND business_id = NEW.business_id) THEN
      RAISE EXCEPTION 'The leave type belongs to another business' USING ERRCODE = '22023';
    END IF;
    NEW.set_by := auth.uid(); NEW.set_at := now();
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.business_id IS DISTINCT FROM OLD.business_id THEN RAISE EXCEPTION 'Leave settings stay with their business' USING ERRCODE = '22023'; END IF;
    -- un-flagging sickness would expose the requests already made under it
    IF TG_TABLE_NAME = 'hr_leave_types' THEN
      IF NEW.is_sickness IS DISTINCT FROM OLD.is_sickness AND EXISTS (SELECT 1 FROM public.hr_leave_requests WHERE leave_type_id = OLD.id) THEN
        RAISE EXCEPTION 'Leave has been requested under this type: create a new type instead' USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DO $leave$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hr_leave_types', 'hr_holidays', 'hr_leave_entitlements', 'hr_leave_requests'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_guard', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hr_leave_guard()', t || '_guard', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hr_audit_row(%L)', t || '_audit', t, 'leave');
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hr_vacancies', 'hr_applicants', 'hr_applicant_events'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hr_audit_row(%L)', t || '_audit', t, 'recruitment');
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hr_onboarding_templates', 'hr_onboarding_tasks'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hr_audit_row(%L)', t || '_audit', t, 'hr');
  END LOOP;
END $leave$;

-- Working days between two dates for an employee: the days they are scheduled to work (Monday to Friday when they have
-- no schedule), less the business's holidays. Shared by leave and payroll (carehub_20270331).
CREATE OR REPLACE FUNCTION public.hr_working_days(p_employee uuid, p_start date, p_end date) RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_biz uuid; v_scheduled boolean; d date; v_n integer := 0;
BEGIN
  SELECT business_id INTO v_biz FROM public.employees WHERE id = p_employee;
  v_scheduled := EXISTS (SELECT 1 FROM public.attendance_schedules WHERE employee_id = p_employee AND effective_from <= p_end
                          AND (effective_to IS NULL OR effective_to >= p_start));
  d := p_start;
  WHILE d <= p_end LOOP
    IF NOT EXISTS (SELECT 1 FROM public.hr_holidays WHERE business_id = v_biz AND holiday_date = d)
       AND (CASE WHEN v_scheduled THEN (public.attendance_shift_on(p_employee, d)).id IS NOT NULL ELSE extract(isodow FROM d) < 6 END) THEN
      v_n := v_n + 1;
    END IF;
    d := d + 1;
  END LOOP;
  RETURN v_n;
END $$;

-- Leave days: calendar days, or working days (above), by the leave type's unit.
CREATE OR REPLACE FUNCTION public.hr_leave_days(p_employee uuid, p_type uuid, p_start date, p_end date) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN (SELECT unit FROM public.hr_leave_types WHERE id = p_type) = 'calendar_days' THEN (p_end - p_start + 1)::numeric
              ELSE public.hr_working_days(p_employee, p_start, p_end)::numeric END
$$;

-- Entitlement, used (approved), pending and remaining days for a type and year. Internal: the actions below call it,
-- and hr_leave_balances checks who is asking.
CREATE OR REPLACE FUNCTION public.hr_leave_figures(p_employee uuid, p_type uuid, p_year integer, p_excluding uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.employees; t public.hr_leave_types; v_ent numeric; v_used numeric; v_pending numeric;
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee;
  SELECT * INTO t FROM public.hr_leave_types WHERE id = p_type;
  IF e.id IS NULL OR t.id IS NULL THEN RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002'; END IF;
  SELECT days INTO v_ent FROM public.hr_leave_entitlements WHERE employee_id = e.id AND leave_type_id = t.id AND year = p_year;
  SELECT coalesce(sum(days) FILTER (WHERE status = 'approved'), 0), coalesce(sum(days) FILTER (WHERE status = 'pending'), 0)
    INTO v_used, v_pending
    FROM public.hr_leave_requests
   WHERE employee_id = e.id AND leave_type_id = t.id AND extract(year FROM start_date) = p_year AND id IS DISTINCT FROM p_excluding;
  RETURN jsonb_build_object('leave_type_id', t.id, 'name', t.name, 'year', p_year, 'counts_against_balance', t.counts_against_balance,
    'entitlement', coalesce(v_ent, 0), 'used', v_used, 'pending', v_pending,
    'remaining', CASE WHEN t.counts_against_balance THEN coalesce(v_ent, 0) - v_used END);
END $$;

-- Balances for every active leave type: the employee, HR administration, and (not sickness) leave approvers and the
-- line manager.
CREATE OR REPLACE FUNCTION public.hr_leave_balances(p_employee uuid, p_year integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.employees; v_full boolean; v_others boolean;
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  v_full := public.hr_is_me(e.id) OR public.hr_can(e.business_id, 'canAdministerHR');
  v_others := v_full OR public.hr_can(e.business_id, 'canApproveLeave') OR public.hr_is_my_report(e.id);
  IF NOT v_others THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  RETURN coalesce((SELECT jsonb_agg(public.hr_leave_figures(e.id, t.id, p_year) ORDER BY t.name)
                     FROM public.hr_leave_types t
                    WHERE t.business_id = e.business_id AND t.active AND (v_full OR NOT t.is_sickness)), '[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.hr_request_leave(p_employee uuid, p_type uuid, p_start date, p_end date, p_reason text DEFAULT NULL,
  p_document uuid DEFAULT NULL) RETURNS public.hr_leave_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.employees; t public.hr_leave_types; v_days numeric; v_bal jsonb; r public.hr_leave_requests; v_mgr_staff uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '42501'; END IF;
  -- one request at a time per employee: the overlap and balance checks below cannot race
  SELECT * INTO e FROM public.employees WHERE id = p_employee FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT ((public.hr_is_me(e.id) AND public.hr_self_service_allowed()) OR public.hr_can(e.business_id, 'canManageEmployees')) THEN
    RAISE EXCEPTION 'You are not allowed to request leave for this employee' USING ERRCODE = '42501';
  END IF;
  IF e.status NOT IN ('active', 'onboarding') THEN RAISE EXCEPTION 'Leave cannot be requested while the status is %', e.status USING ERRCODE = '22023'; END IF;
  SELECT * INTO t FROM public.hr_leave_types WHERE id = p_type AND business_id = e.business_id AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Leave type not found' USING ERRCODE = 'P0002'; END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN RAISE EXCEPTION 'Choose a start and an end date' USING ERRCODE = '22023'; END IF;
  IF extract(year FROM p_start) <> extract(year FROM p_end) THEN RAISE EXCEPTION 'Leave across two years is requested as two requests' USING ERRCODE = '22023'; END IF;
  IF p_start < e.start_date THEN RAISE EXCEPTION 'Leave cannot start before the employee did' USING ERRCODE = '22023'; END IF;
  IF p_end - p_start > 366 THEN RAISE EXCEPTION 'That period is too long' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.hr_leave_requests WHERE employee_id = e.id AND status IN ('pending', 'approved')
              AND start_date <= p_end AND end_date >= p_start) THEN
    RAISE EXCEPTION 'This overlaps leave already requested or approved' USING ERRCODE = '23P01';
  END IF;
  IF p_document IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.employee_documents WHERE id = p_document AND employee_id = e.id) THEN
    RAISE EXCEPTION 'Document not found' USING ERRCODE = 'P0002';
  END IF;
  v_days := public.hr_leave_days(e.id, t.id, p_start, p_end);
  IF v_days <= 0 THEN RAISE EXCEPTION 'There are no working days in that period' USING ERRCODE = '22023'; END IF;
  IF t.counts_against_balance THEN
    v_bal := public.hr_leave_figures(e.id, t.id, extract(year FROM p_start)::integer);
    IF (v_bal ->> 'remaining')::numeric - (v_bal ->> 'pending')::numeric < v_days THEN
      RAISE EXCEPTION 'Not enough % left: % day(s) requested, % available', t.name, v_days,
        greatest((v_bal ->> 'remaining')::numeric - (v_bal ->> 'pending')::numeric, 0) USING ERRCODE = '22023';
    END IF;
  END IF;
  INSERT INTO public.hr_leave_requests (business_id, employee_id, leave_type_id, start_date, end_date, days, reason, document_id, requested_by)
  VALUES (e.business_id, e.id, t.id, p_start, p_end, v_days, nullif(btrim(p_reason), ''), p_document, auth.uid())
  RETURNING * INTO r;
  -- who decides: sickness → HR administration only; otherwise the line manager and leave approvers
  IF t.is_sickness THEN
    PERFORM public.hr_notify_holders(e.business_id, 'canAdministerHR', 'hr_leave_request', 'Sickness absence to review',
      e.first_name || ' ' || e.last_name || ', ' || v_days || ' day(s) from ' || to_char(p_start, 'DD Mon'), '/dashboard/hr?tab=leave', e.staff_id);
  ELSE
    PERFORM public.hr_notify_holders(e.business_id, 'canApproveLeave', 'hr_leave_request', 'Leave request to review',
      e.first_name || ' ' || e.last_name || ': ' || t.name || ', ' || v_days || ' day(s) from ' || to_char(p_start, 'DD Mon'), '/dashboard/hr?tab=leave', e.staff_id);
    IF e.manager_id IS NOT NULL THEN
      PERFORM public.hr_notify_employee(e.manager_id, 'hr_leave_request', 'Leave request from your team',
        e.first_name || ' ' || e.last_name || ': ' || t.name || ', ' || v_days || ' day(s) from ' || to_char(p_start, 'DD Mon'), '/dashboard/my-hr?tab=team');
    END IF;
  END IF;
  RETURN r;
END $$;

-- May the caller decide this request? Sickness: HR administration. Otherwise leave approvers or the line manager.
CREATE OR REPLACE FUNCTION public.hr_can_decide_leave(p_request uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.hr_leave_requests r JOIN public.hr_leave_types t ON t.id = r.leave_type_id
    WHERE r.id = p_request
      AND CASE WHEN t.is_sickness THEN public.hr_can(r.business_id, 'canAdministerHR')
               ELSE public.hr_can(r.business_id, 'canApproveLeave') OR public.hr_is_my_report(r.employee_id) END
      AND (NOT public.hr_is_me(r.employee_id) OR public.is_business_owner(r.business_id)))
$$;

CREATE OR REPLACE FUNCTION public.hr_decide_leave(p_request uuid, p_approve boolean, p_reason text DEFAULT NULL) RETURNS public.hr_leave_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r public.hr_leave_requests; t public.hr_leave_types; v_bal jsonb;
BEGIN
  PERFORM 1 FROM public.employees e JOIN public.hr_leave_requests x ON x.employee_id = e.id WHERE x.id = p_request FOR UPDATE OF e;
  SELECT * INTO r FROM public.hr_leave_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Leave request not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can_decide_leave(r.id) THEN RAISE EXCEPTION 'You are not allowed to decide this request' USING ERRCODE = '42501'; END IF;
  IF r.status <> 'pending' THEN RAISE EXCEPTION 'This request was already decided' USING ERRCODE = '22023'; END IF;
  SELECT * INTO t FROM public.hr_leave_types WHERE id = r.leave_type_id;
  IF NOT p_approve AND (p_reason IS NULL OR length(btrim(p_reason)) < 3) THEN RAISE EXCEPTION 'Give a reason for declining' USING ERRCODE = '22023'; END IF;
  IF p_approve THEN
    IF t.requires_document AND r.document_id IS NULL THEN RAISE EXCEPTION 'This leave needs a supporting document before it can be approved' USING ERRCODE = '22023'; END IF;
    IF t.counts_against_balance THEN
      v_bal := public.hr_leave_figures(r.employee_id, t.id, extract(year FROM r.start_date)::integer, r.id);
      IF (v_bal ->> 'remaining')::numeric < r.days THEN
        RAISE EXCEPTION 'Not enough % left to approve this: % day(s) available', t.name, greatest((v_bal ->> 'remaining')::numeric, 0) USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;
  UPDATE public.hr_leave_requests SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END, decided_by = auth.uid(), decided_at = now(),
    decision_reason = nullif(btrim(coalesce(p_reason, '')), '')
  WHERE id = r.id RETURNING * INTO r;
  PERFORM public.hr_notify_employee(r.employee_id, 'hr_leave_decision',
    'Leave ' || CASE WHEN p_approve THEN 'approved' ELSE 'declined' END,
    t.name || ', ' || to_char(r.start_date, 'DD Mon') || ' to ' || to_char(r.end_date, 'DD Mon YYYY') || coalesce(': ' || r.decision_reason, ''),
    '/dashboard/my-hr?tab=leave');
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION public.hr_cancel_leave(p_request uuid, p_reason text DEFAULT NULL) RETURNS public.hr_leave_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r public.hr_leave_requests; v_self boolean; v_hr boolean;
BEGIN
  SELECT * INTO r FROM public.hr_leave_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Leave request not found' USING ERRCODE = 'P0002'; END IF;
  v_self := public.hr_is_me(r.employee_id);
  v_hr := public.hr_can_decide_leave(r.id) OR public.hr_can(r.business_id, 'canAdministerHR');
  IF r.status NOT IN ('pending', 'approved') THEN RAISE EXCEPTION 'This request is already closed' USING ERRCODE = '22023'; END IF;
  IF NOT (v_hr OR (v_self AND (r.status = 'pending' OR r.start_date > public.hr_today(r.business_id)))) THEN
    RAISE EXCEPTION 'Ask HR to cancel leave that has started' USING ERRCODE = '42501';
  END IF;
  IF r.status = 'approved' AND (p_reason IS NULL OR length(btrim(p_reason)) < 3) THEN RAISE EXCEPTION 'Give a reason for cancelling approved leave' USING ERRCODE = '22023'; END IF;
  UPDATE public.hr_leave_requests SET status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now(), cancel_reason = nullif(btrim(coalesce(p_reason, '')), '')
  WHERE id = r.id RETURNING * INTO r;
  IF NOT v_self THEN
    PERFORM public.hr_notify_employee(r.employee_id, 'hr_leave_decision', 'Leave cancelled',
      to_char(r.start_date, 'DD Mon') || ' to ' || to_char(r.end_date, 'DD Mon YYYY') || coalesce(': ' || r.cancel_reason, ''), '/dashboard/my-hr?tab=leave');
  END IF;
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION public.hr_attach_leave_document(p_request uuid, p_document uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r public.hr_leave_requests;
BEGIN
  SELECT * INTO r FROM public.hr_leave_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND OR NOT (public.hr_is_me(r.employee_id) OR public.hr_can(r.business_id, 'canManageEmployees')) THEN
    RAISE EXCEPTION 'Leave request not found' USING ERRCODE = 'P0002';
  END IF;
  IF r.status <> 'pending' THEN RAISE EXCEPTION 'Documents are added while the request is pending' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employee_documents WHERE id = p_document AND employee_id = r.employee_id) THEN
    RAISE EXCEPTION 'Document not found' USING ERRCODE = 'P0002';
  END IF;
  UPDATE public.hr_leave_requests SET document_id = p_document WHERE id = r.id;
END $$;

-- Who is away, for planning: the type is shown only when it is not sickness or the caller is HR administration.
CREATE OR REPLACE FUNCTION public.hr_team_absence(p_business uuid, p_from date, p_to date)
RETURNS TABLE (employee_id uuid, employee_name text, start_date date, end_date date, label text, status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_all boolean; v_admin boolean := public.hr_can(p_business, 'canAdministerHR');
BEGIN
  IF p_to < p_from OR p_to - p_from > 366 THEN RAISE EXCEPTION 'Choose a period of up to a year' USING ERRCODE = '22023'; END IF;
  v_all := public.hr_can(p_business, 'canApproveLeave') OR public.hr_can(p_business, 'canManageAttendance') OR public.hr_can(p_business, 'canApproveAttendance');
  RETURN QUERY
  SELECT r.employee_id, e.first_name || ' ' || e.last_name, r.start_date, r.end_date,
         CASE WHEN t.is_sickness AND NOT v_admin AND NOT public.hr_is_me(r.employee_id) THEN 'On leave' ELSE t.name END, r.status
  FROM public.hr_leave_requests r JOIN public.employees e ON e.id = r.employee_id JOIN public.hr_leave_types t ON t.id = r.leave_type_id
  WHERE r.business_id = p_business AND r.status IN ('approved', 'pending') AND r.start_date <= p_to AND r.end_date >= p_from
    AND (v_all OR public.hr_is_my_report(r.employee_id) OR public.hr_is_me(r.employee_id))
    AND (r.status = 'approved' OR v_admin OR NOT t.is_sickness OR public.hr_is_me(r.employee_id))
  ORDER BY r.start_date;
END $$;

-- Attendance now knows about approved leave.
CREATE OR REPLACE FUNCTION public.hr_leave_on(p_employee uuid, p_date date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.hr_leave_requests WHERE employee_id = p_employee AND status = 'approved'
                  AND p_date BETWEEN start_date AND end_date)
$$;

-- ── 4. Hiring and leaving ─────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.hr_hire_applicant(p_applicant uuid, p_start_date date, p_job_title text DEFAULT NULL,
  p_employment_type text DEFAULT NULL, p_department uuid DEFAULT NULL, p_template uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a public.hr_applicants; v public.hr_vacancies; v_emp uuid; v_first text; v_last text;
BEGIN
  SELECT * INTO a FROM public.hr_applicants WHERE id = p_applicant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Applicant not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(a.business_id, 'canManageRecruitment') OR NOT public.hr_can(a.business_id, 'canManageEmployees') THEN
    RAISE EXCEPTION 'Hiring needs both recruitment and employee permissions' USING ERRCODE = '42501';
  END IF;
  IF a.stage IN ('hired', 'rejected', 'withdrawn') THEN RAISE EXCEPTION 'This applicant cannot be hired from %', a.stage USING ERRCODE = '22023'; END IF;
  IF p_start_date IS NULL THEN RAISE EXCEPTION 'A start date is required' USING ERRCODE = '22023'; END IF;
  SELECT * INTO v FROM public.hr_vacancies WHERE id = a.vacancy_id;
  v_first := split_part(btrim(a.full_name), ' ', 1);
  v_last := coalesce(nullif(btrim(substr(btrim(a.full_name), length(v_first) + 1)), ''), '-');
  INSERT INTO public.employees (business_id, first_name, last_name, job_title, department_id, employment_type, start_date, status)
  VALUES (a.business_id, v_first, v_last, coalesce(nullif(btrim(p_job_title), ''), v.title),
          coalesce(p_department, v.department_id), coalesce(p_employment_type, v.employment_type), p_start_date, 'onboarding')
  RETURNING id INTO v_emp;
  -- the applicant's own contact details are personal details, not work ones
  IF nullif(btrim(a.email), '') IS NOT NULL OR nullif(btrim(a.phone), '') IS NOT NULL THEN
    INSERT INTO public.employee_private_details (employee_id, business_id, personal_email, personal_phone)
    VALUES (v_emp, a.business_id, nullif(btrim(a.email), ''), nullif(btrim(a.phone), ''));
  END IF;
  UPDATE public.hr_applicants SET stage = 'hired', stage_changed_at = now(), employee_id = v_emp WHERE id = a.id;
  INSERT INTO public.hr_applicant_events (applicant_id, business_id, kind, from_stage, to_stage, note, recorded_by)
  VALUES (a.id, a.business_id, 'decision', a.stage, 'hired', 'Hired, starting ' || to_char(p_start_date, 'DD Mon YYYY'), auth.uid());
  IF (SELECT count(*) FROM public.hr_applicants WHERE vacancy_id = v.id AND stage = 'hired') >= v.openings THEN
    UPDATE public.hr_vacancies SET status = 'filled' WHERE id = v.id;
  END IF;
  IF p_template IS NOT NULL THEN PERFORM public.hr_start_onboarding(v_emp, p_template); END IF;
  RETURN v_emp;
END $$;

CREATE OR REPLACE FUNCTION public.hr_offboard_employee(p_employee uuid, p_exit_date date, p_exit_reason text, p_note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.employees; v_row public.employee_assignments; v_result jsonb := jsonb_build_object('applied', false); v_login boolean;
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(e.business_id, 'canAdministerHR') THEN RAISE EXCEPTION 'You are not allowed to record an exit' USING ERRCODE = '42501'; END IF;
  IF e.status = 'exited' THEN RAISE EXCEPTION 'This employee has already left' USING ERRCODE = '22023'; END IF;
  IF p_exit_date IS NULL OR p_exit_date < e.start_date THEN RAISE EXCEPTION 'The last working day must be on or after the start date' USING ERRCODE = '22023'; END IF;
  IF p_exit_reason NOT IN ('resignation', 'termination', 'end_of_contract', 'retirement', 'redundancy', 'death', 'other') THEN
    RAISE EXCEPTION 'Choose the reason for leaving' USING ERRCODE = '22023';
  END IF;
  IF p_note IS NULL OR length(btrim(p_note)) < 3 THEN RAISE EXCEPTION 'A note is required' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.employee_assignments WHERE employee_id = e.id AND kind = 'exit' AND applied_at IS NULL AND cancelled_at IS NULL) THEN
    RAISE EXCEPTION 'An exit is already scheduled' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.employee_assignments (employee_id, business_id, from_business_id, kind, effective_date, changes, reason, recorded_by)
  VALUES (e.id, e.business_id, e.business_id, 'exit', p_exit_date,
          jsonb_build_object('status', 'exited', 'end_date', p_exit_date, 'exit_reason', p_exit_reason), btrim(p_note), auth.uid())
  RETURNING * INTO v_row;
  IF p_exit_date <= public.hr_today(e.business_id) THEN v_result := public.hr_apply_assignment(v_row.id); END IF;
  PERFORM public.hr_notify_employee(e.id, 'hr_action', 'Your employment record was updated',
    'Last working day ' || to_char(p_exit_date, 'DD Mon YYYY'), '/dashboard/my-hr');
  v_login := EXISTS (SELECT 1 FROM public.staff WHERE id = e.staff_id AND status = 'active');
  -- the login is governed by staff management (Staff module); HR reports it rather than changing it
  RETURN jsonb_build_object('id', v_row.id, 'login_active', v_login) || v_result;
END $$;

-- When an exit takes effect (at once or on its date): the schedule ends on the last day and leave after it is cancelled.
-- Records up to the last day are kept as they are.
CREATE OR REPLACE FUNCTION public.hr_on_exit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.attendance_schedules SET effective_to = NEW.end_date
   WHERE employee_id = NEW.id AND effective_from <= NEW.end_date AND (effective_to IS NULL OR effective_to > NEW.end_date);
  UPDATE public.hr_leave_requests SET status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = 'Employment ended'
   WHERE employee_id = NEW.id AND (status = 'pending' OR (status = 'approved' AND start_date > NEW.end_date));
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS employees_on_exit ON public.employees;
CREATE TRIGGER employees_on_exit AFTER UPDATE OF status ON public.employees FOR EACH ROW
  WHEN (NEW.status = 'exited' AND OLD.status IS DISTINCT FROM 'exited') EXECUTE FUNCTION public.hr_on_exit();

-- Rehiring is recorded at once: like a new hire, the person is in onboarding until their start date.
CREATE OR REPLACE FUNCTION public.hr_rehire_employee(p_employee uuid, p_start_date date, p_job_title text, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.employees; v_row public.employee_assignments;
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(e.business_id, 'canAdministerHR') THEN RAISE EXCEPTION 'You are not allowed to rehire' USING ERRCODE = '42501'; END IF;
  IF e.status <> 'exited' THEN RAISE EXCEPTION 'Only someone who has left can be rehired' USING ERRCODE = '22023'; END IF;
  IF p_start_date IS NULL OR p_start_date <= e.end_date THEN RAISE EXCEPTION 'The new start date must be after the last working day' USING ERRCODE = '22023'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.employee_assignments (employee_id, business_id, from_business_id, kind, effective_date, changes, reason, recorded_by)
  VALUES (e.id, e.business_id, e.business_id, 'rehire', p_start_date,
          jsonb_build_object('status', 'onboarding', 'start_date', p_start_date, 'end_date', NULL, 'exit_reason', NULL,
                             'job_title', coalesce(nullif(btrim(p_job_title), ''), e.job_title)), btrim(p_reason), auth.uid())
  RETURNING * INTO v_row;
  RETURN jsonb_build_object('id', v_row.id) || public.hr_apply_assignment(v_row.id);
END $$;

-- ── 5. Row level security ─────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.hr_vacancies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_applicants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_applicant_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_onboarding_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_onboarding_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_leave_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_holidays ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_leave_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_leave_requests ENABLE ROW LEVEL SECURITY;

DO $policies$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hr_vacancies', 'hr_applicants', 'hr_applicant_events'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "recruitment: recruiters read" ON public.%I', t);
    EXECUTE format($p$CREATE POLICY "recruitment: recruiters read" ON public.%I FOR SELECT TO authenticated USING (public.hr_can(business_id, 'canManageRecruitment'))$p$, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hr_vacancies', 'hr_applicants'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "recruitment: recruiters add" ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS "recruitment: recruiters change" ON public.%I', t);
    EXECUTE format($p$CREATE POLICY "recruitment: recruiters change" ON public.%I FOR UPDATE TO authenticated
      USING (public.hr_can(business_id, 'canManageRecruitment')) WITH CHECK (public.hr_can(business_id, 'canManageRecruitment'))$p$, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hr_leave_types', 'hr_holidays'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "leave settings: business reads" ON public.%I', t);
    EXECUTE format($p$CREATE POLICY "leave settings: business reads" ON public.%I FOR SELECT TO authenticated USING (business_id IN (SELECT public.current_business_ids()))$p$, t);
    EXECUTE format('DROP POLICY IF EXISTS "leave settings: hr administration adds" ON public.%I', t);
    EXECUTE format($p$CREATE POLICY "leave settings: hr administration adds" ON public.%I FOR INSERT TO authenticated WITH CHECK (public.hr_can(business_id, 'canAdministerHR'))$p$, t);
    EXECUTE format('DROP POLICY IF EXISTS "leave settings: hr administration changes" ON public.%I', t);
    EXECUTE format($p$CREATE POLICY "leave settings: hr administration changes" ON public.%I FOR UPDATE TO authenticated
      USING (public.hr_can(business_id, 'canAdministerHR')) WITH CHECK (public.hr_can(business_id, 'canAdministerHR'))$p$, t);
  END LOOP;
END $policies$;
DROP POLICY IF EXISTS "recruitment: recruiters add" ON public.hr_vacancies;
CREATE POLICY "recruitment: recruiters add" ON public.hr_vacancies FOR INSERT TO authenticated
  WITH CHECK (public.hr_can(business_id, 'canManageRecruitment'));
DROP POLICY IF EXISTS "recruitment: recruiters add" ON public.hr_applicants;
CREATE POLICY "recruitment: recruiters add" ON public.hr_applicants FOR INSERT TO authenticated
  WITH CHECK (public.hr_can((SELECT v.business_id FROM public.hr_vacancies v WHERE v.id = vacancy_id), 'canManageRecruitment'));

DROP POLICY IF EXISTS "onboarding templates: business reads" ON public.hr_onboarding_templates;
CREATE POLICY "onboarding templates: business reads" ON public.hr_onboarding_templates FOR SELECT TO authenticated
  USING (public.hr_can(business_id, 'canManageEmployees'));
DROP POLICY IF EXISTS "onboarding templates: employee managers add" ON public.hr_onboarding_templates;
CREATE POLICY "onboarding templates: employee managers add" ON public.hr_onboarding_templates FOR INSERT TO authenticated
  WITH CHECK (public.hr_can(business_id, 'canManageEmployees'));
DROP POLICY IF EXISTS "onboarding templates: employee managers change" ON public.hr_onboarding_templates;
CREATE POLICY "onboarding templates: employee managers change" ON public.hr_onboarding_templates FOR UPDATE TO authenticated
  USING (public.hr_can(business_id, 'canManageEmployees')) WITH CHECK (public.hr_can(business_id, 'canManageEmployees'));
DROP POLICY IF EXISTS "onboarding tasks: employee managers and self read" ON public.hr_onboarding_tasks;
CREATE POLICY "onboarding tasks: employee managers and self read" ON public.hr_onboarding_tasks FOR SELECT TO authenticated
  USING (public.hr_can(business_id, 'canManageEmployees') OR public.hr_is_me(employee_id));
DROP POLICY IF EXISTS "onboarding tasks: employee managers add" ON public.hr_onboarding_tasks;
CREATE POLICY "onboarding tasks: employee managers add" ON public.hr_onboarding_tasks FOR INSERT TO authenticated
  WITH CHECK (public.hr_can((SELECT e.business_id FROM public.employees e WHERE e.id = employee_id), 'canManageEmployees'));
DROP POLICY IF EXISTS "onboarding tasks: employee managers change" ON public.hr_onboarding_tasks;
CREATE POLICY "onboarding tasks: employee managers change" ON public.hr_onboarding_tasks FOR UPDATE TO authenticated
  USING (public.hr_can(business_id, 'canManageEmployees')) WITH CHECK (public.hr_can(business_id, 'canManageEmployees'));

DROP POLICY IF EXISTS "leave entitlements: self, approvers and hr read" ON public.hr_leave_entitlements;
CREATE POLICY "leave entitlements: self, approvers and hr read" ON public.hr_leave_entitlements FOR SELECT TO authenticated
  USING (public.hr_is_me(employee_id) OR public.hr_can(business_id, 'canApproveLeave') OR public.hr_is_my_report(employee_id));
DROP POLICY IF EXISTS "leave entitlements: hr administration sets" ON public.hr_leave_entitlements;
CREATE POLICY "leave entitlements: hr administration sets" ON public.hr_leave_entitlements FOR INSERT TO authenticated
  WITH CHECK (public.hr_can((SELECT e.business_id FROM public.employees e WHERE e.id = employee_id), 'canAdministerHR'));
DROP POLICY IF EXISTS "leave entitlements: hr administration changes" ON public.hr_leave_entitlements;
CREATE POLICY "leave entitlements: hr administration changes" ON public.hr_leave_entitlements FOR UPDATE TO authenticated
  USING (public.hr_can(business_id, 'canAdministerHR')) WITH CHECK (public.hr_can(business_id, 'canAdministerHR'));

-- Sickness requests: the employee and HR administration only.
DROP POLICY IF EXISTS "leave requests: protected read" ON public.hr_leave_requests;
CREATE POLICY "leave requests: protected read" ON public.hr_leave_requests FOR SELECT TO authenticated
  USING (public.hr_is_me(employee_id) OR public.hr_can(business_id, 'canAdministerHR')
         OR (NOT (SELECT t.is_sickness FROM public.hr_leave_types t WHERE t.id = leave_type_id)
             AND (public.hr_can(business_id, 'canApproveLeave') OR public.hr_is_my_report(employee_id))));

REVOKE ALL ON public.hr_vacancies, public.hr_applicants, public.hr_applicant_events, public.hr_onboarding_templates, public.hr_onboarding_tasks,
  public.hr_leave_types, public.hr_holidays, public.hr_leave_entitlements, public.hr_leave_requests FROM PUBLIC, anon;
REVOKE DELETE, TRUNCATE ON public.hr_vacancies, public.hr_applicants, public.hr_applicant_events, public.hr_onboarding_templates,
  public.hr_onboarding_tasks, public.hr_leave_types, public.hr_holidays, public.hr_leave_entitlements, public.hr_leave_requests FROM authenticated;
REVOKE INSERT, UPDATE ON public.hr_applicant_events, public.hr_leave_requests FROM authenticated;
GRANT SELECT ON public.hr_vacancies, public.hr_applicants, public.hr_applicant_events, public.hr_onboarding_templates, public.hr_onboarding_tasks,
  public.hr_leave_types, public.hr_holidays, public.hr_leave_entitlements, public.hr_leave_requests TO authenticated;
GRANT INSERT, UPDATE ON public.hr_vacancies, public.hr_applicants, public.hr_onboarding_templates, public.hr_onboarding_tasks,
  public.hr_leave_types, public.hr_holidays, public.hr_leave_entitlements TO authenticated;

REVOKE ALL ON FUNCTION public.hr_recruitment_guard(), public.hr_onboarding_templates_guard(), public.hr_onboarding_tasks_guard(),
  public.hr_account_task_on_link(), public.hr_leave_guard(), public.hr_on_exit(), public.hr_leave_days(uuid, uuid, date, date),
  public.hr_working_days(uuid, date, date),
  public.hr_leave_figures(uuid, uuid, integer, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hr_move_applicant(uuid, text, text), public.hr_add_applicant_note(uuid, text, text, integer, timestamptz),
  public.hr_start_onboarding(uuid, uuid), public.hr_complete_my_onboarding_task(uuid, text), public.hr_leave_balances(uuid, integer),
  public.hr_request_leave(uuid, uuid, date, date, text, uuid), public.hr_can_decide_leave(uuid), public.hr_decide_leave(uuid, boolean, text),
  public.hr_cancel_leave(uuid, text), public.hr_attach_leave_document(uuid, uuid), public.hr_team_absence(uuid, date, date),
  public.hr_hire_applicant(uuid, date, text, text, uuid, uuid), public.hr_offboard_employee(uuid, date, text, text),
  public.hr_rehire_employee(uuid, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_move_applicant(uuid, text, text), public.hr_add_applicant_note(uuid, text, text, integer, timestamptz),
  public.hr_start_onboarding(uuid, uuid), public.hr_complete_my_onboarding_task(uuid, text), public.hr_leave_balances(uuid, integer),
  public.hr_request_leave(uuid, uuid, date, date, text, uuid), public.hr_can_decide_leave(uuid), public.hr_decide_leave(uuid, boolean, text),
  public.hr_cancel_leave(uuid, text), public.hr_attach_leave_document(uuid, uuid), public.hr_team_absence(uuid, date, date),
  public.hr_hire_applicant(uuid, date, text, text, uuid, uuid), public.hr_offboard_employee(uuid, date, text, text),
  public.hr_rehire_employee(uuid, date, text, text) TO authenticated, service_role;

-- ── 6. Storage: CVs under <business>/recruitment/<applicant>/ ─────────────────────────────────────────────────────
DO $storage$
BEGIN
  IF to_regclass('storage.objects') IS NULL THEN RAISE NOTICE 'No storage schema: recruitment policies not created'; RETURN; END IF;
  EXECUTE 'DROP POLICY IF EXISTS "hr recruitment: read a CV" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "hr recruitment: upload a CV" ON storage.objects';
  EXECUTE $p$CREATE POLICY "hr recruitment: read a CV" ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'hr-documents' AND (storage.foldername(name))[2] = 'recruitment'
           AND EXISTS (SELECT 1 FROM public.hr_applicants a WHERE a.cv_path = storage.objects.name))$p$;
  EXECUTE $p$CREATE POLICY "hr recruitment: upload a CV" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'hr-documents' AND (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$' AND (storage.foldername(name))[2] = 'recruitment'
                AND public.hr_can(((storage.foldername(name))[1])::uuid, 'canManageRecruitment'))$p$;
END $storage$;
