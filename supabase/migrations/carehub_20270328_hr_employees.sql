-- carehub_20270328_hr_employees.sql
-- Status: APPLIED 2026-12-17 (version 20261217063837), owner's go-ahead. Applied text md5 12cfb42af25185ca7a106f5d94086c8b
--   (this file as it was before this status line changed). Applied before the publication migrations (then _25-_27, now
--   reworked as carehub_20270332-_36, CODE_AUDIT A129): nothing in the HR migrations depends on them. Probes after
--   applying: carehub_20270331_hr_advanced.sql.
--
-- WHAT
--   The employee foundation of CareHub HR (Part C, Stage 4).
--   1. businesses.timezone (default Africa/Lagos): the clock HR dates, attendance and leave are read in.
--   2. Permission helpers, read by every HR table and RPC:
--        hr_can(business, permission)  the owner level of that business, or an ACTIVE staff member of THAT business whose
--                                      custom role grants the permission. canAdministerHR also grants canManageEmployees,
--                                      canApproveLeave and canManagePerformance; it never grants payroll, recruitment or
--                                      attendance. Platform admins get nothing here. Preset roles (Manager, Cashier, ...)
--                                      grant nothing: HR access is always an explicit role switch.
--        hr_can_any(business)          any HR or attendance permission (may see the employee list).
--        hr_my_employee_ids()          the caller's own employee record(s), through their active staff login.
--      Who may hand them out: only an owner-level person may create, change or delete a role that grants pay
--      (canManagePayroll) or HR administration (canAdministerHR), or give such a role to someone (guard_role_hr_switches on
--      roles, guard_staff_hr_roles on staff, beside the live guards, which treat "Manage staff" the same way).
--   3. Organisation structure: hr_departments (nestable), hr_teams.
--   4. employees: one row per person employed by a business (a branch is its own business, as everywhere in CareHub).
--      An employee may exist without a login; staff_id links an existing CareHub login (staff row) without copying any
--      credential. ON DELETE SET NULL: removing a staff login never removes the employee or their history.
--      employee_private_details: date of birth, personal contacts, home address, emergency contact — readable only by
--      employee managers and the employee.
--   5. employee_assignments: the job history (hire, transfer, role/department/manager change, suspension, reinstatement,
--      activation, exit, rehire) with effective dates. Job fields on employees change only through hr_change_assignment
--      (and the lifecycle RPCs of carehub_20270330); a future-dated change waits until hr_apply_due_assignments runs.
--   6. employee_documents + private storage bucket 'hr-documents': contracts, IDs, certificates, medical notes. Documents
--      are archived, never deleted. Medical, disciplinary and payroll documents are always confidential (HR admin only).
--   7. hr_audit_events: an append-only record of every change to HR rows (who, when, before and after), split by scope
--      (hr, attendance, leave, recruitment, payroll) so each is read only by those who hold that permission.
--   8. hr_notify_employee / hr_notify_holders: personal staff_notifications rows (the existing bell), never business-wide.
--
-- WHY
--   CareHub had staff logins and roles but no employment records: nothing outlived a login, and there was no structure,
--   history or document store for the HR, attendance and payroll stages built on top of this one.
--
-- SECURITY
--   Every table has RLS; isolation is in the database, per business. Staff see only their own business (the existing
--   rule of current_business_ids), owners their whole branch tree. Job fields, status and the login link cannot be written
--   through the REST API (a guard trigger refuses API roles); they change through SECURITY DEFINER RPCs that check
--   permissions and write history. Nothing is deletable by API roles. Personal details and confidential documents have
--   their own, narrower policies. Storage objects are readable only when the caller can read the document row.
--   A staff manager who is not the owner cannot reach pay or sickness details by handing those switches to a colleague:
--   granting, changing or assigning them is owner-only, including through invitations (checked on invited_by_email).
--   Needs is_staff_owner_level (carehub_20270322, live); the migration refuses to run without it.
--
-- ROLLBACK
--   DROP TRIGGER guard_role_hr_switches ON public.roles; DROP TRIGGER guard_staff_hr_roles ON public.staff (then their
--   functions). DROP the functions and tables created here (no existing table references them); DROP the storage policies named
--   "hr documents: ..." and the bucket 'hr-documents' after exporting its objects; businesses.timezone may stay (inert).

-- ── 1. Business time zone ─────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.businesses ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Africa/Lagos';

CREATE OR REPLACE FUNCTION public.businesses_timezone_valid() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.timezone IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.timezone) THEN
    RAISE EXCEPTION 'Unknown time zone: %', NEW.timezone USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS businesses_timezone_valid ON public.businesses;
CREATE TRIGGER businesses_timezone_valid BEFORE INSERT OR UPDATE OF timezone ON public.businesses
  FOR EACH ROW EXECUTE FUNCTION public.businesses_timezone_valid();

CREATE OR REPLACE FUNCTION public.hr_business_tz(p_business uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce((SELECT timezone FROM public.businesses WHERE id = p_business), 'Africa/Lagos')
$$;
CREATE OR REPLACE FUNCTION public.hr_today(p_business uuid) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT (now() AT TIME ZONE public.hr_business_tz(p_business))::date
$$;

-- ── 2. Permissions ────────────────────────────────────────────────────────────────────────────────────────────────
-- The caller is an active staff member of p_business whose custom role sets p_flag to true (JSON true, nothing else).
CREATE OR REPLACE FUNCTION public.hr_role_flag(p_business uuid, p_flag text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.staff s
    JOIN public.roles r ON r.business_id = s.business_id AND r.name = s.role
    WHERE s.business_id = p_business AND s.status = 'active' AND lower(s.email) = lower(auth.email())
      AND r.permissions -> p_flag = 'true'::jsonb)
$$;

CREATE OR REPLACE FUNCTION public.hr_can(p_business uuid, p_perm text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT auth.uid() IS NOT NULL AND p_business IS NOT NULL
     AND p_perm IN ('canManageEmployees', 'canAdministerHR', 'canApproveLeave', 'canManagePayroll', 'canManagePerformance',
                    'canManageRecruitment', 'canManageAttendance', 'canApproveAttendance')
     AND (public.is_business_owner(p_business)
          OR public.hr_role_flag(p_business, p_perm)
          OR (p_perm IN ('canManageEmployees', 'canApproveLeave', 'canManagePerformance')
              AND public.hr_role_flag(p_business, 'canAdministerHR')))
$$;

CREATE OR REPLACE FUNCTION public.hr_can_any(p_business uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.hr_can(p_business, 'canManageEmployees') OR public.hr_can(p_business, 'canManagePayroll')
      OR public.hr_can(p_business, 'canManageRecruitment') OR public.hr_can(p_business, 'canManageAttendance')
      OR public.hr_can(p_business, 'canApproveAttendance') OR public.hr_can(p_business, 'canApproveLeave')
      OR public.hr_can(p_business, 'canManagePerformance')
$$;

-- Self-service is on unless the caller's role switches it off explicitly (canUseSelfService = false).
CREATE OR REPLACE FUNCTION public.hr_self_service_allowed() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT auth.uid() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.staff s
    JOIN public.roles r ON r.business_id = s.business_id AND r.name = s.role
    WHERE s.status = 'active' AND lower(s.email) = lower(auth.email())
      AND r.permissions -> 'canUseSelfService' = 'false'::jsonb)
$$;

-- ── 2b. Who may hand out pay and HR administration ───────────────────────────────────────────────────────────────
-- The live roles guard (guard_role_writes, captured in carehub_20270322) lets any staff manager grant every switch except
-- "Manage staff", and the live staff guard (guard_staff_writes, carehub_20270314) lets them assign any role except one
-- that manages staff. Pay (canManagePayroll) and HR administration (canAdministerHR: sickness absence, disciplinary
-- records) are confidential, so the owner-only rule applies to them too: only an owner-level person (is_staff_owner_level,
-- the live guards' own test) may create, change or delete a role that has or grants either, or give such a role to a
-- staff member. Separate triggers, so the live guards are not redefined. A role switch counts only as JSON true, as
-- hr_can reads it.
DO $pre$
BEGIN
  IF to_regprocedure('public.is_staff_owner_level(text, uuid)') IS NULL THEN
    RAISE EXCEPTION 'carehub_20270328_hr_employees: needs is_staff_owner_level (carehub_20270322_roles_guard_capture)';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.hr_role_is_confidential(p_permissions jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(p_permissions -> 'canManagePayroll' = 'true'::jsonb, false)
      OR coalesce(p_permissions -> 'canAdministerHR' = 'true'::jsonb, false)
$$;

-- That business's custom role of that name grants pay or HR administration. Answers yes/no only.
CREATE OR REPLACE FUNCTION public.hr_role_name_is_confidential(p_business uuid, p_role text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.roles r
                  WHERE r.business_id = p_business AND r.name = p_role AND public.hr_role_is_confidential(r.permissions))
$$;
REVOKE ALL ON FUNCTION public.hr_role_name_is_confidential(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_role_name_is_confidential(uuid, text) TO authenticated, service_role;

-- roles: API callers only (the service role and migrations pass, as in guard_role_writes).
CREATE OR REPLACE FUNCTION public.guard_role_hr_switches() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_biz uuid := CASE WHEN TG_OP = 'INSERT' THEN NEW.business_id ELSE OLD.business_id END;
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND ((TG_OP <> 'INSERT' AND public.hr_role_is_confidential(OLD.permissions))
          OR (TG_OP <> 'DELETE' AND public.hr_role_is_confidential(NEW.permissions)))
     AND NOT public.is_staff_owner_level(lower(coalesce(auth.email(), '')), v_biz) THEN
    RAISE EXCEPTION 'Only the business owner can create, change or delete a role with payroll or HR administration access.'
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_role_hr_switches ON public.roles;
CREATE TRIGGER guard_role_hr_switches BEFORE INSERT OR UPDATE OR DELETE ON public.roles
  FOR EACH ROW EXECUTE FUNCTION public.guard_role_hr_switches();

-- staff: an API caller changing someone's role, and any path that creates an invitation (the live create_staff_invitation
-- runs with the service role and records the inviter in invited_by_email), may give a confidential role only when that
-- person is owner-level. Taking such a role away is not restricted.
CREATE OR REPLACE FUNCTION public.guard_staff_hr_roles() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_actor text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.role IS NOT DISTINCT FROM OLD.role THEN RETURN NEW; END IF;
  IF NOT public.hr_role_name_is_confidential(NEW.business_id, NEW.role) THEN RETURN NEW; END IF;
  IF current_user IN ('authenticated', 'anon') THEN
    v_actor := lower(coalesce(auth.email(), ''));
  ELSIF TG_OP = 'INSERT' AND nullif(btrim(NEW.invited_by_email), '') IS NOT NULL THEN
    v_actor := lower(btrim(NEW.invited_by_email));
  ELSE
    RETURN NEW; -- server code acting for nobody in particular (the service role without an inviter, migrations)
  END IF;
  IF NOT public.is_staff_owner_level(v_actor, NEW.business_id) THEN
    RAISE EXCEPTION 'Only the business owner can give someone a role with payroll or HR administration access.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_staff_hr_roles ON public.staff;
CREATE TRIGGER guard_staff_hr_roles BEFORE INSERT OR UPDATE OF role ON public.staff
  FOR EACH ROW EXECUTE FUNCTION public.guard_staff_hr_roles();

-- ── 3. Organisation structure ─────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hr_departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description text CHECK (description IS NULL OR length(description) <= 1000),
  parent_id uuid REFERENCES public.hr_departments(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  CONSTRAINT hr_departments_not_own_parent CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE UNIQUE INDEX IF NOT EXISTS hr_departments_name_key ON public.hr_departments (business_id, lower(name));

CREATE TABLE IF NOT EXISTS public.hr_teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  department_id uuid REFERENCES public.hr_departments(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid()
);
CREATE UNIQUE INDEX IF NOT EXISTS hr_teams_name_key ON public.hr_teams (business_id, lower(name));

CREATE OR REPLACE FUNCTION public.hr_structure_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_depth integer := 0; v_cur uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.business_id IS DISTINCT FROM OLD.business_id THEN
    RAISE EXCEPTION 'A department or team stays with its business' USING ERRCODE = '22023';
  END IF;
  -- nested IFs: a record field that the other table lacks must not be named in the same expression
  IF TG_TABLE_NAME = 'hr_departments' THEN
   IF NEW.parent_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.hr_departments WHERE id = NEW.parent_id AND business_id = NEW.business_id) THEN
      RAISE EXCEPTION 'The parent department belongs to another business' USING ERRCODE = '22023';
    END IF;
    v_cur := NEW.parent_id;
    WHILE v_cur IS NOT NULL LOOP
      IF v_cur = NEW.id THEN RAISE EXCEPTION 'A department cannot be inside itself' USING ERRCODE = '22023'; END IF;
      v_depth := v_depth + 1;
      IF v_depth > 10 THEN RAISE EXCEPTION 'Departments can be nested at most 10 levels deep' USING ERRCODE = '22023'; END IF;
      SELECT parent_id INTO v_cur FROM public.hr_departments WHERE id = v_cur;
    END LOOP;
   END IF;
  ELSIF TG_TABLE_NAME = 'hr_teams' THEN
    IF NEW.department_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.hr_departments WHERE id = NEW.department_id AND business_id = NEW.business_id) THEN
      RAISE EXCEPTION 'The department belongs to another business' USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS hr_departments_guard ON public.hr_departments;
CREATE TRIGGER hr_departments_guard BEFORE INSERT OR UPDATE ON public.hr_departments FOR EACH ROW EXECUTE FUNCTION public.hr_structure_guard();
DROP TRIGGER IF EXISTS hr_teams_guard ON public.hr_teams;
CREATE TRIGGER hr_teams_guard BEFORE INSERT OR UPDATE ON public.hr_teams FOR EACH ROW EXECUTE FUNCTION public.hr_structure_guard();

-- ── 4. Employees ──────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL,
  employee_number text CHECK (employee_number IS NULL OR length(btrim(employee_number)) BETWEEN 1 AND 40),
  first_name text NOT NULL CHECK (length(btrim(first_name)) BETWEEN 1 AND 80),
  last_name text NOT NULL CHECK (length(btrim(last_name)) BETWEEN 1 AND 80),
  preferred_name text CHECK (preferred_name IS NULL OR length(preferred_name) <= 80),
  work_email text CHECK (work_email IS NULL OR (length(work_email) <= 200 AND work_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
  work_phone text CHECK (work_phone IS NULL OR length(work_phone) <= 30),
  job_title text NOT NULL CHECK (length(btrim(job_title)) BETWEEN 1 AND 120),
  department_id uuid REFERENCES public.hr_departments(id) ON DELETE RESTRICT,
  team_id uuid REFERENCES public.hr_teams(id) ON DELETE RESTRICT,
  manager_id uuid REFERENCES public.employees(id) ON DELETE RESTRICT,
  employment_type text NOT NULL DEFAULT 'full_time'
    CHECK (employment_type IN ('full_time', 'part_time', 'contract', 'temporary', 'intern', 'casual')),
  start_date date NOT NULL,
  end_date date,
  status text NOT NULL DEFAULT 'onboarding' CHECK (status IN ('onboarding', 'active', 'suspended', 'exited')),
  exit_reason text CHECK (exit_reason IS NULL OR exit_reason IN
    ('resignation', 'termination', 'end_of_contract', 'retirement', 'redundancy', 'death', 'other')),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT employees_dates CHECK (end_date IS NULL OR end_date >= start_date),
  CONSTRAINT employees_exit_complete CHECK (status <> 'exited' OR (end_date IS NOT NULL AND exit_reason IS NOT NULL)),
  CONSTRAINT employees_exit_reason_only_when_exited CHECK (exit_reason IS NULL OR status = 'exited'),
  CONSTRAINT employees_not_own_manager CHECK (manager_id IS NULL OR manager_id <> id)
);
CREATE UNIQUE INDEX IF NOT EXISTS employees_staff_key ON public.employees (staff_id) WHERE staff_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS employees_number_key ON public.employees (business_id, lower(employee_number)) WHERE employee_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS employees_business_status_idx ON public.employees (business_id, status);
CREATE INDEX IF NOT EXISTS employees_manager_idx ON public.employees (manager_id) WHERE manager_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS employees_department_idx ON public.employees (department_id) WHERE department_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.employee_private_details (
  employee_id uuid PRIMARY KEY REFERENCES public.employees(id) ON DELETE RESTRICT,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  date_of_birth date CHECK (date_of_birth IS NULL OR date_of_birth BETWEEN date '1900-01-01' AND current_date),
  personal_email text CHECK (personal_email IS NULL OR length(personal_email) <= 200),
  personal_phone text CHECK (personal_phone IS NULL OR length(personal_phone) <= 30),
  home_address text CHECK (home_address IS NULL OR length(home_address) <= 500),
  emergency_contact_name text CHECK (emergency_contact_name IS NULL OR length(emergency_contact_name) <= 120),
  emergency_contact_phone text CHECK (emergency_contact_phone IS NULL OR length(emergency_contact_phone) <= 30),
  emergency_contact_relationship text CHECK (emergency_contact_relationship IS NULL OR length(emergency_contact_relationship) <= 60),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

-- The caller's own employee record(s): through their ACTIVE staff login, matched by email like every CareHub check.
CREATE OR REPLACE FUNCTION public.hr_my_employee_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT e.id FROM public.employees e
  JOIN public.staff s ON s.id = e.staff_id
  WHERE auth.uid() IS NOT NULL AND s.status = 'active' AND lower(s.email) = lower(auth.email())
$$;

-- The caller is this employee's reporting manager (the employee's manager_id is the caller's own employee record).
CREATE OR REPLACE FUNCTION public.hr_is_my_report(p_employee uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = p_employee
                   AND e.manager_id IN (SELECT public.hr_my_employee_ids()))
$$;

CREATE OR REPLACE FUNCTION public.hr_is_me(p_employee uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p_employee IN (SELECT public.hr_my_employee_ids())
$$;

-- References stay inside the business; job fields, status, business and the login link are not writable through the API.
CREATE OR REPLACE FUNCTION public.employees_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_api boolean := current_user IN ('authenticated', 'anon'); v_cur uuid; v_depth integer := 0;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF v_api THEN RAISE EXCEPTION 'Employee records are never deleted. Record an exit instead' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  NEW.first_name := btrim(NEW.first_name); NEW.last_name := btrim(NEW.last_name); NEW.job_title := btrim(NEW.job_title);
  NEW.work_email := nullif(lower(btrim(NEW.work_email)), '');
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now(); NEW.created_by := auth.uid();
    IF v_api THEN
      IF NEW.status NOT IN ('onboarding', 'active') OR NEW.end_date IS NOT NULL OR NEW.exit_reason IS NOT NULL THEN
        RAISE EXCEPTION 'A new employee starts as onboarding or active' USING ERRCODE = '22023';
      END IF;
    END IF;
  ELSE
    NEW.created_at := OLD.created_at; NEW.created_by := OLD.created_by;
    IF v_api AND (NEW.business_id IS DISTINCT FROM OLD.business_id OR NEW.job_title IS DISTINCT FROM OLD.job_title
        OR NEW.department_id IS DISTINCT FROM OLD.department_id OR NEW.team_id IS DISTINCT FROM OLD.team_id
        OR NEW.manager_id IS DISTINCT FROM OLD.manager_id OR NEW.employment_type IS DISTINCT FROM OLD.employment_type
        OR NEW.start_date IS DISTINCT FROM OLD.start_date OR NEW.end_date IS DISTINCT FROM OLD.end_date
        OR NEW.status IS DISTINCT FROM OLD.status OR NEW.exit_reason IS DISTINCT FROM OLD.exit_reason
        OR NEW.staff_id IS DISTINCT FROM OLD.staff_id) THEN
      RAISE EXCEPTION 'Job, status and login changes are recorded through HR actions, with an effective date and a reason'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  NEW.updated_at := now(); NEW.updated_by := auth.uid();
  IF NEW.department_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hr_departments WHERE id = NEW.department_id AND business_id = NEW.business_id) THEN
    RAISE EXCEPTION 'The department belongs to another business' USING ERRCODE = '22023';
  END IF;
  IF NEW.team_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hr_teams WHERE id = NEW.team_id AND business_id = NEW.business_id) THEN
    RAISE EXCEPTION 'The team belongs to another business' USING ERRCODE = '22023';
  END IF;
  IF NEW.staff_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.staff WHERE id = NEW.staff_id AND business_id = NEW.business_id) THEN
    RAISE EXCEPTION 'That login belongs to another business' USING ERRCODE = '22023';
  END IF;
  IF NEW.manager_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.employees WHERE id = NEW.manager_id AND business_id = NEW.business_id AND status <> 'exited') THEN
      RAISE EXCEPTION 'The manager must be a current employee of the same business' USING ERRCODE = '22023';
    END IF;
    v_cur := NEW.manager_id;
    WHILE v_cur IS NOT NULL LOOP
      IF v_cur = NEW.id THEN RAISE EXCEPTION 'Reporting lines cannot go round in a circle' USING ERRCODE = '22023'; END IF;
      v_depth := v_depth + 1;
      EXIT WHEN v_depth > 50;
      SELECT manager_id INTO v_cur FROM public.employees WHERE id = v_cur;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS employees_guard ON public.employees;
CREATE TRIGGER employees_guard BEFORE INSERT OR UPDATE OR DELETE ON public.employees FOR EACH ROW EXECUTE FUNCTION public.employees_guard();

CREATE OR REPLACE FUNCTION public.employee_private_details_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user IN ('authenticated', 'anon') THEN RAISE EXCEPTION 'Personal details are cleared, not deleted' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  -- always the employee's own business (a transfer moves them; carehub_20270328 hr_apply_assignment)
  SELECT business_id INTO NEW.business_id FROM public.employees WHERE id = NEW.employee_id;
  IF NEW.business_id IS NULL THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  NEW.updated_at := now(); NEW.updated_by := auth.uid();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS employee_private_details_guard ON public.employee_private_details;
CREATE TRIGGER employee_private_details_guard BEFORE INSERT OR UPDATE OR DELETE ON public.employee_private_details
  FOR EACH ROW EXECUTE FUNCTION public.employee_private_details_guard();

-- ── 5. Job history ────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.employee_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT, -- the business after the change
  from_business_id uuid REFERENCES public.businesses(id) ON DELETE RESTRICT,     -- before (a transfer)
  kind text NOT NULL CHECK (kind IN ('hire', 'transfer', 'role_change', 'department_change', 'manager_change',
                                     'suspension', 'reinstatement', 'activation', 'exit', 'rehire')),
  effective_date date NOT NULL,
  changes jsonb NOT NULL DEFAULT '{}'::jsonb,   -- the values after the change
  previous jsonb,                               -- the values before it, recorded when applied
  reason text CHECK (reason IS NULL OR length(reason) <= 2000),
  recorded_by uuid,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz,
  apply_error text,
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 1000),
  CONSTRAINT employee_assignments_one_outcome CHECK (applied_at IS NULL OR cancelled_at IS NULL)
);
CREATE INDEX IF NOT EXISTS employee_assignments_employee_idx ON public.employee_assignments (employee_id, effective_date DESC, recorded_at DESC);
CREATE INDEX IF NOT EXISTS employee_assignments_pending_idx ON public.employee_assignments (effective_date) WHERE applied_at IS NULL AND cancelled_at IS NULL;

-- History is append-only: only the outcome columns of a pending row may be set, and only by the HR functions.
CREATE OR REPLACE FUNCTION public.employee_assignments_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'Job history is written by HR actions only' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Job history is never deleted' USING ERRCODE = '42501'; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.applied_at IS NOT NULL OR OLD.cancelled_at IS NOT NULL
       OR (to_jsonb(NEW) - ARRAY['previous', 'applied_at', 'apply_error', 'cancelled_at', 'cancelled_by', 'cancel_reason'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['previous', 'applied_at', 'apply_error', 'cancelled_at', 'cancelled_by', 'cancel_reason']) THEN
      RAISE EXCEPTION 'Job history cannot be changed once recorded' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS employee_assignments_guard ON public.employee_assignments;
CREATE TRIGGER employee_assignments_guard BEFORE INSERT OR UPDATE OR DELETE ON public.employee_assignments
  FOR EACH ROW EXECUTE FUNCTION public.employee_assignments_guard();

-- Snapshot of the job fields, as recorded in history.
CREATE OR REPLACE FUNCTION public.hr_job_snapshot(e public.employees) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('business_id', e.business_id, 'job_title', e.job_title, 'department_id', e.department_id,
    'team_id', e.team_id, 'manager_id', e.manager_id, 'employment_type', e.employment_type, 'status', e.status,
    'start_date', e.start_date, 'end_date', e.end_date, 'exit_reason', e.exit_reason)
$$;

CREATE OR REPLACE FUNCTION public.employees_record_hire() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.employee_assignments (employee_id, business_id, kind, effective_date, changes, previous, reason, recorded_by, applied_at)
  VALUES (NEW.id, NEW.business_id, 'hire', NEW.start_date, public.hr_job_snapshot(NEW), NULL, 'Employee record created', auth.uid(), now());
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS employees_record_hire ON public.employees;
CREATE TRIGGER employees_record_hire AFTER INSERT ON public.employees FOR EACH ROW EXECUTE FUNCTION public.employees_record_hire();

-- Applies one pending change. Internal: called by hr_change_assignment and hr_apply_due_assignments.
CREATE OR REPLACE FUNCTION public.hr_apply_assignment(p_assignment uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  a public.employee_assignments; e public.employees; c jsonb; v_to uuid; v_staff uuid; v_warnings text[] := '{}';
BEGIN
  SELECT * INTO a FROM public.employee_assignments WHERE id = p_assignment FOR UPDATE;
  IF NOT FOUND OR a.applied_at IS NOT NULL OR a.cancelled_at IS NOT NULL THEN RETURN jsonb_build_object('applied', false); END IF;
  SELECT * INTO e FROM public.employees WHERE id = a.employee_id FOR UPDATE;
  c := a.changes;
  -- status transitions are checked again when the change takes effect (a future-dated change may be overtaken)
  IF c ? 'status' THEN
    IF NOT ((e.status, c ->> 'status') IN (('active', 'suspended'), ('onboarding', 'suspended'), ('suspended', 'active'),
            ('onboarding', 'active'), ('active', 'exited'), ('onboarding', 'exited'), ('suspended', 'exited'), ('exited', 'onboarding'))) THEN
      RAISE EXCEPTION 'Cannot change status from % to %', e.status, c ->> 'status' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF e.status = 'exited' AND a.kind <> 'rehire' THEN
    RAISE EXCEPTION 'This employee has left' USING ERRCODE = '22023';
  END IF;
  v_to := coalesce((c ->> 'business_id')::uuid, e.business_id);
  v_staff := e.staff_id;
  IF v_to <> e.business_id THEN
    -- the old business's department, team and manager do not apply in the new one unless given
    IF NOT c ? 'department_id' THEN c := c || '{"department_id": null}'::jsonb; END IF;
    IF NOT c ? 'team_id' THEN c := c || '{"team_id": null}'::jsonb; END IF;
    IF NOT c ? 'manager_id' THEN c := c || '{"manager_id": null}'::jsonb; END IF;
    -- a login belongs to one business: it stays linked only if it is already the new business's
    IF v_staff IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.staff WHERE id = v_staff AND business_id = v_to) THEN
      v_staff := NULL;
      v_warnings := array_append(v_warnings, 'login_unlinked');
    END IF;
    -- people who report to them stay in the old business: their manager is cleared, and recorded
    UPDATE public.employees SET manager_id = NULL WHERE manager_id = e.id AND business_id <> v_to;
  END IF;
  UPDATE public.employee_assignments SET previous = public.hr_job_snapshot(e) || jsonb_build_object('staff_id', e.staff_id) WHERE id = a.id;
  UPDATE public.employees SET
    business_id = v_to,
    staff_id = v_staff,
    job_title = CASE WHEN c ? 'job_title' THEN c ->> 'job_title' ELSE job_title END,
    department_id = CASE WHEN c ? 'department_id' THEN (c ->> 'department_id')::uuid ELSE department_id END,
    team_id = CASE WHEN c ? 'team_id' THEN (c ->> 'team_id')::uuid ELSE team_id END,
    manager_id = CASE WHEN c ? 'manager_id' THEN (c ->> 'manager_id')::uuid ELSE manager_id END,
    employment_type = CASE WHEN c ? 'employment_type' THEN c ->> 'employment_type' ELSE employment_type END,
    status = CASE WHEN c ? 'status' THEN c ->> 'status' ELSE status END,
    start_date = CASE WHEN c ? 'start_date' THEN (c ->> 'start_date')::date ELSE start_date END,
    end_date = CASE WHEN c ? 'end_date' THEN (c ->> 'end_date')::date ELSE end_date END,
    exit_reason = CASE WHEN c ? 'exit_reason' THEN c ->> 'exit_reason' ELSE exit_reason END
  WHERE id = e.id;
  IF v_to <> e.business_id THEN
    UPDATE public.employee_private_details SET business_id = v_to WHERE employee_id = e.id;
    UPDATE public.employee_documents SET business_id = v_to WHERE employee_id = e.id;
  END IF;
  UPDATE public.employee_assignments SET applied_at = now(), apply_error = NULL WHERE id = a.id;
  RETURN jsonb_build_object('applied', true, 'warnings', to_jsonb(v_warnings));
END $$;

CREATE OR REPLACE FUNCTION public.hr_change_assignment(p_employee uuid, p_kind text, p_effective_date date, p_changes jsonb, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  e public.employees; v_perm text; v_allowed text[]; v_changes jsonb := coalesce(p_changes, '{}'::jsonb);
  v_to uuid; v_row public.employee_assignments; v_result jsonb := jsonb_build_object('applied', false, 'warnings', '[]'::jsonb);
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '42501'; END IF;
  IF p_kind NOT IN ('transfer', 'role_change', 'department_change', 'manager_change', 'suspension', 'reinstatement', 'activation') THEN
    RAISE EXCEPTION 'Unknown change: %', p_kind USING ERRCODE = '22023';
  END IF;
  SELECT * INTO e FROM public.employees WHERE id = p_employee FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  v_perm := CASE WHEN p_kind IN ('suspension', 'reinstatement') THEN 'canAdministerHR' ELSE 'canManageEmployees' END;
  IF NOT public.hr_can(e.business_id, v_perm) THEN
    RAISE EXCEPTION 'You are not allowed to make this change' USING ERRCODE = '42501';
  END IF;
  IF e.status = 'exited' THEN RAISE EXCEPTION 'This employee has left. Rehire them first' USING ERRCODE = '22023'; END IF;
  IF p_effective_date IS NULL THEN RAISE EXCEPTION 'An effective date is required' USING ERRCODE = '22023'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023'; END IF;
  IF jsonb_typeof(v_changes) <> 'object' THEN RAISE EXCEPTION 'Changes must be an object' USING ERRCODE = '22023'; END IF;
  v_allowed := CASE p_kind
    WHEN 'transfer' THEN ARRAY['business_id', 'department_id', 'team_id', 'manager_id', 'job_title']
    WHEN 'role_change' THEN ARRAY['job_title', 'employment_type', 'department_id', 'team_id', 'manager_id']
    WHEN 'department_change' THEN ARRAY['department_id', 'team_id', 'manager_id']
    WHEN 'manager_change' THEN ARRAY['manager_id']
    ELSE ARRAY[]::text[] END;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_changes) k WHERE k <> ALL (v_allowed)) THEN
    RAISE EXCEPTION 'These details cannot be changed by a % change', replace(p_kind, '_', ' ') USING ERRCODE = '22023';
  END IF;
  IF v_changes ? 'job_title' AND length(btrim(coalesce(v_changes ->> 'job_title', ''))) = 0 THEN
    RAISE EXCEPTION 'A job title is required' USING ERRCODE = '22023';
  END IF;
  IF p_kind = 'transfer' THEN
    v_to := (v_changes ->> 'business_id')::uuid;
    IF v_to IS NULL OR v_to = e.business_id THEN RAISE EXCEPTION 'Choose the business to transfer to' USING ERRCODE = '22023'; END IF;
    IF NOT public.hr_can(v_to, 'canManageEmployees') THEN
      RAISE EXCEPTION 'You are not allowed to manage employees at that business' USING ERRCODE = '42501';
    END IF;
  END IF;
  v_changes := v_changes || CASE p_kind
    WHEN 'suspension' THEN '{"status": "suspended"}'::jsonb
    WHEN 'reinstatement' THEN '{"status": "active"}'::jsonb
    WHEN 'activation' THEN '{"status": "active"}'::jsonb
    ELSE '{}'::jsonb END;
  IF p_kind = 'suspension' AND e.status NOT IN ('active', 'onboarding') THEN RAISE EXCEPTION 'Only a current employee can be suspended' USING ERRCODE = '22023'; END IF;
  IF p_kind = 'reinstatement' AND e.status <> 'suspended' THEN RAISE EXCEPTION 'Only a suspended employee can be reinstated' USING ERRCODE = '22023'; END IF;
  IF p_kind = 'activation' AND e.status <> 'onboarding' THEN RAISE EXCEPTION 'Only an employee in onboarding can be activated' USING ERRCODE = '22023'; END IF;
  IF v_changes = '{}'::jsonb THEN RAISE EXCEPTION 'Nothing to change' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.employee_assignments (employee_id, business_id, from_business_id, kind, effective_date, changes, reason, recorded_by)
  VALUES (e.id, coalesce(v_to, e.business_id), e.business_id, p_kind, p_effective_date, v_changes, btrim(p_reason), auth.uid())
  RETURNING * INTO v_row;
  IF p_effective_date <= public.hr_today(e.business_id) THEN
    v_result := public.hr_apply_assignment(v_row.id);
  END IF;
  PERFORM public.hr_notify_employee(e.id, 'hr_action', 'Your employment record was updated',
    initcap(replace(p_kind, '_', ' ')) || ' effective ' || to_char(p_effective_date, 'DD Mon YYYY'), '/dashboard/my-hr');
  RETURN jsonb_build_object('id', v_row.id, 'effective_date', p_effective_date) || v_result;
END $$;

CREATE OR REPLACE FUNCTION public.hr_cancel_assignment(p_assignment uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a public.employee_assignments;
BEGIN
  SELECT * INTO a FROM public.employee_assignments WHERE id = p_assignment FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Change not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(a.from_business_id, CASE WHEN a.kind IN ('suspension', 'reinstatement') THEN 'canAdministerHR' ELSE 'canManageEmployees' END) THEN
    RAISE EXCEPTION 'You are not allowed to cancel this change' USING ERRCODE = '42501';
  END IF;
  IF a.applied_at IS NOT NULL OR a.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'Only a change that has not taken effect can be cancelled' USING ERRCODE = '22023';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023'; END IF;
  UPDATE public.employee_assignments SET cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = btrim(p_reason) WHERE id = a.id;
END $$;

-- Applies every change whose effective date has arrived (in each business's time zone). Run daily by the scheduler
-- (service role). A change that can no longer apply keeps its error and stays pending for HR to cancel.
CREATE OR REPLACE FUNCTION public.hr_apply_due_assignments() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; v_count integer := 0;
BEGIN
  FOR r IN SELECT id FROM public.employee_assignments a
           WHERE applied_at IS NULL AND cancelled_at IS NULL AND effective_date <= public.hr_today(a.from_business_id)
           ORDER BY effective_date, recorded_at LOOP
    BEGIN
      IF (public.hr_apply_assignment(r.id) ->> 'applied')::boolean THEN v_count := v_count + 1; END IF;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.employee_assignments SET apply_error = left(SQLERRM, 500) WHERE id = r.id;
    END;
  END LOOP;
  RETURN v_count;
END $$;

-- Link or unlink an existing CareHub login (staff row of the same business). No credential is created or copied.
CREATE OR REPLACE FUNCTION public.hr_link_staff(p_employee uuid, p_staff_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.employees;
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(e.business_id, 'canManageEmployees') THEN RAISE EXCEPTION 'You are not allowed to change this employee' USING ERRCODE = '42501'; END IF;
  IF p_staff_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.staff WHERE id = p_staff_id AND business_id = e.business_id) THEN
      RAISE EXCEPTION 'That login belongs to another business' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.employees WHERE staff_id = p_staff_id AND id <> e.id) THEN
      RAISE EXCEPTION 'That login is already linked to another employee' USING ERRCODE = '23505';
    END IF;
  END IF;
  UPDATE public.employees SET staff_id = p_staff_id WHERE id = e.id;
END $$;

-- ── 6. Documents ──────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.employee_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  category text NOT NULL CHECK (category IN ('contract', 'identity', 'certificate', 'qualification', 'reference', 'medical',
                                             'disciplinary', 'payroll', 'onboarding', 'training', 'other')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  storage_path text NOT NULL UNIQUE CHECK (length(storage_path) <= 400),
  mime_type text NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  confidential boolean NOT NULL DEFAULT false,
  shared_with_employee boolean NOT NULL DEFAULT true,
  expires_on date,
  uploaded_by uuid,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  archived_by uuid
);
CREATE INDEX IF NOT EXISTS employee_documents_employee_idx ON public.employee_documents (employee_id, uploaded_at DESC);
CREATE INDEX IF NOT EXISTS employee_documents_expiry_idx ON public.employee_documents (business_id, expires_on) WHERE expires_on IS NOT NULL AND archived_at IS NULL;

CREATE OR REPLACE FUNCTION public.employee_documents_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_api boolean := current_user IN ('authenticated', 'anon');
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF v_api THEN RAISE EXCEPTION 'Documents are archived, never deleted' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT business_id INTO NEW.business_id FROM public.employees WHERE id = NEW.employee_id;
    IF NEW.business_id IS NULL THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
    NEW.uploaded_at := now(); NEW.uploaded_by := auth.uid(); NEW.archived_at := NULL; NEW.archived_by := NULL;
    IF NEW.category IN ('medical', 'disciplinary', 'payroll') THEN NEW.confidential := true; END IF;
    -- the file must be in the employee's own folder: <business>/<employee>/...
    IF split_part(NEW.storage_path, '/', 1) <> NEW.business_id::text OR split_part(NEW.storage_path, '/', 2) <> NEW.employee_id::text THEN
      RAISE EXCEPTION 'The file is not in this employee''s folder' USING ERRCODE = '22023';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE: archive / unarchive, expiry, sharing and title only; the file and its classification are fixed
  IF v_api AND (NEW.employee_id IS DISTINCT FROM OLD.employee_id OR NEW.business_id IS DISTINCT FROM OLD.business_id
      OR NEW.storage_path IS DISTINCT FROM OLD.storage_path OR NEW.mime_type IS DISTINCT FROM OLD.mime_type
      OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes OR NEW.category IS DISTINCT FROM OLD.category
      OR NEW.confidential IS DISTINCT FROM OLD.confidential OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
      OR NEW.uploaded_at IS DISTINCT FROM OLD.uploaded_at) THEN
    RAISE EXCEPTION 'Only the title, expiry, sharing and archive state of a document can be changed' USING ERRCODE = '42501';
  END IF;
  IF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL THEN NEW.archived_at := now(); NEW.archived_by := auth.uid(); END IF;
  IF NEW.archived_at IS NULL THEN NEW.archived_by := NULL; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS employee_documents_guard ON public.employee_documents;
CREATE TRIGGER employee_documents_guard BEFORE INSERT OR UPDATE OR DELETE ON public.employee_documents
  FOR EACH ROW EXECUTE FUNCTION public.employee_documents_guard();

-- ── 7. Audit ──────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hr_audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_id uuid,
  scope text NOT NULL CHECK (scope IN ('hr', 'attendance', 'leave', 'recruitment', 'payroll', 'performance')),
  entity text NOT NULL,
  entity_id text,
  action text NOT NULL CHECK (action IN ('insert', 'update', 'delete')),
  before jsonb,
  after jsonb,
  actor_id uuid,
  actor_email text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_audit_events_business_idx ON public.hr_audit_events (business_id, scope, created_at DESC);
CREATE INDEX IF NOT EXISTS hr_audit_events_entity_idx ON public.hr_audit_events (entity, entity_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.hr_audit_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'The HR audit record cannot be changed' USING ERRCODE = '42501';
END $$;
DROP TRIGGER IF EXISTS hr_audit_events_append_only ON public.hr_audit_events;
CREATE TRIGGER hr_audit_events_append_only BEFORE UPDATE OR DELETE ON public.hr_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.hr_audit_append_only();

-- AFTER trigger for HR tables: TG_ARGV[0] is the scope. Records only the columns that changed.
CREATE OR REPLACE FUNCTION public.hr_audit_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_old jsonb; v_new jsonb; v_before jsonb; v_after jsonb; v_row jsonb;
BEGIN
  v_old := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END;
  v_new := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END;
  IF TG_OP = 'UPDATE' THEN
    SELECT jsonb_object_agg(key, v_old -> key), jsonb_object_agg(key, value) INTO v_before, v_after
    FROM jsonb_each(v_new) WHERE (v_old -> key) IS DISTINCT FROM value AND key NOT IN ('updated_at', 'updated_by');
    IF v_after IS NULL THEN RETURN NULL; END IF;
  ELSE
    v_before := v_old; v_after := v_new;
  END IF;
  v_row := coalesce(v_new, v_old);
  INSERT INTO public.hr_audit_events (business_id, scope, entity, entity_id, action, before, after, actor_id, actor_email)
  VALUES ((v_row ->> 'business_id')::uuid, TG_ARGV[0], TG_TABLE_NAME, coalesce(v_row ->> 'id', v_row ->> 'employee_id'),
          lower(TG_OP), v_before, v_after, auth.uid(), auth.email());
  RETURN NULL;
END $$;

DO $audit$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hr_departments', 'hr_teams', 'employees', 'employee_private_details', 'employee_assignments', 'employee_documents'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hr_audit_row(%L)', t || '_audit', t, 'hr');
  END LOOP;
END $audit$;

-- ── 8. Notifications (the existing staff bell; personal rows only) ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.hr_notify_employee(p_employee uuid, p_kind text, p_title text, p_body text, p_link text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e record;
BEGIN
  SELECT em.business_id, em.staff_id INTO e FROM public.employees em
  JOIN public.staff s ON s.id = em.staff_id AND s.status = 'active'
  WHERE em.id = p_employee;
  IF e.staff_id IS NULL THEN RETURN; END IF; -- no login: nothing to notify
  INSERT INTO public.staff_notifications (business_id, staff_id, is_owner, kind, title, body, link)
  VALUES (e.business_id, e.staff_id, false, p_kind, left(p_title, 200), left(p_body, 1000), p_link);
END $$;

-- Everyone at p_business who holds p_perm (personal rows), and the owner (one owner row). p_except: a staff id to skip
-- (the person who did the thing).
CREATE OR REPLACE FUNCTION public.hr_notify_holders(p_business uuid, p_perm text, p_kind text, p_title text, p_body text, p_link text,
  p_except uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.staff_notifications (business_id, staff_id, is_owner, kind, title, body, link)
  SELECT s.business_id, s.id, false, p_kind, left(p_title, 200), left(p_body, 1000), p_link
  FROM public.staff s JOIN public.roles r ON r.business_id = s.business_id AND r.name = s.role
  WHERE s.business_id = p_business AND s.status = 'active' AND s.id IS DISTINCT FROM p_except
    AND (r.permissions -> p_perm = 'true'::jsonb
         OR (p_perm IN ('canManageEmployees', 'canApproveLeave', 'canManagePerformance') AND r.permissions -> 'canAdministerHR' = 'true'::jsonb));
  INSERT INTO public.staff_notifications (business_id, staff_id, is_owner, kind, title, body, link)
  VALUES (p_business, NULL, true, p_kind, left(p_title, 200), left(p_body, 1000), p_link);
END $$;

-- ── 9. Row level security ─────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.hr_departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_private_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_audit_events ENABLE ROW LEVEL SECURITY;

-- The structure is not sensitive: everyone in the business may read it.
DROP POLICY IF EXISTS "hr departments: business reads" ON public.hr_departments;
CREATE POLICY "hr departments: business reads" ON public.hr_departments FOR SELECT TO authenticated
  USING (business_id IN (SELECT public.current_business_ids()));
DROP POLICY IF EXISTS "hr departments: employee managers write" ON public.hr_departments;
CREATE POLICY "hr departments: employee managers write" ON public.hr_departments FOR INSERT TO authenticated
  WITH CHECK (public.hr_can(business_id, 'canManageEmployees'));
DROP POLICY IF EXISTS "hr departments: employee managers update" ON public.hr_departments;
CREATE POLICY "hr departments: employee managers update" ON public.hr_departments FOR UPDATE TO authenticated
  USING (public.hr_can(business_id, 'canManageEmployees')) WITH CHECK (public.hr_can(business_id, 'canManageEmployees'));
DROP POLICY IF EXISTS "hr teams: business reads" ON public.hr_teams;
CREATE POLICY "hr teams: business reads" ON public.hr_teams FOR SELECT TO authenticated
  USING (business_id IN (SELECT public.current_business_ids()));
DROP POLICY IF EXISTS "hr teams: employee managers write" ON public.hr_teams;
CREATE POLICY "hr teams: employee managers write" ON public.hr_teams FOR INSERT TO authenticated
  WITH CHECK (public.hr_can(business_id, 'canManageEmployees'));
DROP POLICY IF EXISTS "hr teams: employee managers update" ON public.hr_teams;
CREATE POLICY "hr teams: employee managers update" ON public.hr_teams FOR UPDATE TO authenticated
  USING (public.hr_can(business_id, 'canManageEmployees')) WITH CHECK (public.hr_can(business_id, 'canManageEmployees'));

-- Employee list: anyone holding an HR or attendance permission at the business; the employee; their manager.
DROP POLICY IF EXISTS "employees: hr, self and manager read" ON public.employees;
CREATE POLICY "employees: hr, self and manager read" ON public.employees FOR SELECT TO authenticated
  USING (public.hr_can_any(business_id) OR id IN (SELECT public.hr_my_employee_ids())
         OR manager_id IN (SELECT public.hr_my_employee_ids()));
DROP POLICY IF EXISTS "employees: employee managers create" ON public.employees;
CREATE POLICY "employees: employee managers create" ON public.employees FOR INSERT TO authenticated
  WITH CHECK (public.hr_can(business_id, 'canManageEmployees'));
DROP POLICY IF EXISTS "employees: employee managers update" ON public.employees;
CREATE POLICY "employees: employee managers update" ON public.employees FOR UPDATE TO authenticated
  USING (public.hr_can(business_id, 'canManageEmployees')) WITH CHECK (public.hr_can(business_id, 'canManageEmployees'));

DROP POLICY IF EXISTS "employee private details: employee managers and self read" ON public.employee_private_details;
CREATE POLICY "employee private details: employee managers and self read" ON public.employee_private_details FOR SELECT TO authenticated
  USING (public.hr_can(business_id, 'canManageEmployees') OR employee_id IN (SELECT public.hr_my_employee_ids()));
DROP POLICY IF EXISTS "employee private details: employee managers create" ON public.employee_private_details;
CREATE POLICY "employee private details: employee managers create" ON public.employee_private_details FOR INSERT TO authenticated
  WITH CHECK (public.hr_can((SELECT e.business_id FROM public.employees e WHERE e.id = employee_id), 'canManageEmployees'));
DROP POLICY IF EXISTS "employee private details: employee managers update" ON public.employee_private_details;
CREATE POLICY "employee private details: employee managers update" ON public.employee_private_details FOR UPDATE TO authenticated
  USING (public.hr_can(business_id, 'canManageEmployees')) WITH CHECK (public.hr_can(business_id, 'canManageEmployees'));

DROP POLICY IF EXISTS "employee assignments: employee managers and self read" ON public.employee_assignments;
CREATE POLICY "employee assignments: employee managers and self read" ON public.employee_assignments FOR SELECT TO authenticated
  USING (public.hr_can(business_id, 'canManageEmployees') OR public.hr_can(from_business_id, 'canManageEmployees')
         OR employee_id IN (SELECT public.hr_my_employee_ids()));

-- Confidential documents: HR administrators only (and the employee for their own shared ones).
DROP POLICY IF EXISTS "employee documents: read" ON public.employee_documents;
CREATE POLICY "employee documents: read" ON public.employee_documents FOR SELECT TO authenticated
  USING (public.hr_can(business_id, 'canAdministerHR')
         OR (NOT confidential AND public.hr_can(business_id, 'canManageEmployees'))
         OR (shared_with_employee AND employee_id IN (SELECT public.hr_my_employee_ids())));
DROP POLICY IF EXISTS "employee documents: add" ON public.employee_documents;
CREATE POLICY "employee documents: add" ON public.employee_documents FOR INSERT TO authenticated
  WITH CHECK (
    (public.hr_can((SELECT e.business_id FROM public.employees e WHERE e.id = employee_id), 'canManageEmployees')
     AND (NOT confidential AND category NOT IN ('medical', 'disciplinary', 'payroll')
          OR public.hr_can((SELECT e.business_id FROM public.employees e WHERE e.id = employee_id), 'canAdministerHR')))
    OR (employee_id IN (SELECT public.hr_my_employee_ids()) AND public.hr_self_service_allowed()
        AND shared_with_employee AND category IN ('identity', 'certificate', 'qualification', 'medical', 'training', 'other')));
DROP POLICY IF EXISTS "employee documents: manage" ON public.employee_documents;
CREATE POLICY "employee documents: manage" ON public.employee_documents FOR UPDATE TO authenticated
  USING (public.hr_can(business_id, 'canAdministerHR') OR (NOT confidential AND public.hr_can(business_id, 'canManageEmployees')))
  WITH CHECK (public.hr_can(business_id, 'canAdministerHR') OR (NOT confidential AND public.hr_can(business_id, 'canManageEmployees')));

-- The audit is read by the owner level and by those who hold the scope's permission.
DROP POLICY IF EXISTS "hr audit: by scope" ON public.hr_audit_events;
CREATE POLICY "hr audit: by scope" ON public.hr_audit_events FOR SELECT TO authenticated
  USING (CASE scope
    WHEN 'hr' THEN public.hr_can(business_id, 'canAdministerHR')
    WHEN 'attendance' THEN public.hr_can(business_id, 'canManageAttendance') OR public.hr_can(business_id, 'canApproveAttendance')
    WHEN 'leave' THEN public.hr_can(business_id, 'canAdministerHR')
    WHEN 'recruitment' THEN public.hr_can(business_id, 'canManageRecruitment')
    WHEN 'payroll' THEN public.hr_can(business_id, 'canManagePayroll')
    WHEN 'performance' THEN public.hr_can(business_id, 'canManagePerformance')
    ELSE false END);

-- Grants: reads and the writes the policies allow; nothing for anon; no DELETE for anyone through the API.
REVOKE ALL ON public.hr_departments, public.hr_teams, public.employees, public.employee_private_details,
  public.employee_assignments, public.employee_documents, public.hr_audit_events FROM PUBLIC, anon;
REVOKE DELETE, TRUNCATE ON public.hr_departments, public.hr_teams, public.employees, public.employee_private_details,
  public.employee_assignments, public.employee_documents, public.hr_audit_events FROM authenticated;
REVOKE INSERT, UPDATE ON public.employee_assignments, public.hr_audit_events FROM authenticated;
GRANT SELECT, INSERT, UPDATE ON public.hr_departments, public.hr_teams, public.employees, public.employee_private_details,
  public.employee_documents TO authenticated;
GRANT SELECT ON public.employee_assignments, public.hr_audit_events TO authenticated;

-- Functions: only the RPCs and the helpers policies call are executable by signed-in users.
REVOKE ALL ON FUNCTION public.businesses_timezone_valid(), public.hr_role_flag(uuid, text), public.hr_structure_guard(),
  public.employees_guard(), public.employee_private_details_guard(), public.employee_assignments_guard(),
  public.employees_record_hire(), public.hr_apply_assignment(uuid), public.hr_apply_due_assignments(),
  public.employee_documents_guard(), public.hr_audit_append_only(), public.hr_audit_row(),
  public.hr_notify_employee(uuid, text, text, text, text), public.hr_notify_holders(uuid, text, text, text, text, text, uuid),
  public.hr_job_snapshot(public.employees)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hr_apply_due_assignments() TO service_role;
REVOKE ALL ON FUNCTION public.hr_business_tz(uuid), public.hr_today(uuid), public.hr_can(uuid, text), public.hr_can_any(uuid),
  public.hr_self_service_allowed(), public.hr_my_employee_ids(), public.hr_is_my_report(uuid), public.hr_is_me(uuid),
  public.hr_change_assignment(uuid, text, date, jsonb, text), public.hr_cancel_assignment(uuid, text), public.hr_link_staff(uuid, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_business_tz(uuid), public.hr_today(uuid), public.hr_can(uuid, text), public.hr_can_any(uuid),
  public.hr_self_service_allowed(), public.hr_my_employee_ids(), public.hr_is_my_report(uuid), public.hr_is_me(uuid),
  public.hr_change_assignment(uuid, text, date, jsonb, text), public.hr_cancel_assignment(uuid, text), public.hr_link_staff(uuid, uuid)
  TO authenticated, service_role;

-- ── 10. Storage: private bucket hr-documents, <business>/<employee>/<file> (skipped where there is no storage schema) ─
DO $storage$
BEGIN
  IF to_regclass('storage.buckets') IS NULL OR to_regclass('storage.objects') IS NULL THEN
    RAISE NOTICE 'No storage schema: hr-documents bucket not created';
    RETURN;
  END IF;
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('hr-documents', 'hr-documents', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
  ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;
  EXECUTE 'DROP POLICY IF EXISTS "hr documents: read with the document" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "hr documents: upload to the employee folder" ON storage.objects';
  -- reading a file needs reading its document row (that table's RLS applies inside the policy)
  EXECUTE $p$CREATE POLICY "hr documents: read with the document" ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'hr-documents' AND EXISTS (SELECT 1 FROM public.employee_documents d WHERE d.storage_path = storage.objects.name))$p$;
  EXECUTE $p$CREATE POLICY "hr documents: upload to the employee folder" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'hr-documents'
      AND (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$' AND (storage.foldername(name))[2] ~ '^[0-9a-f-]{36}$'
      AND EXISTS (SELECT 1 FROM public.employees e
                  WHERE e.id = ((storage.foldername(name))[2])::uuid AND e.business_id = ((storage.foldername(name))[1])::uuid
                    AND (public.hr_can(e.business_id, 'canManageEmployees')
                         OR (e.id IN (SELECT public.hr_my_employee_ids()) AND public.hr_self_service_allowed()))))$p$;
  -- no UPDATE or DELETE policy: files are immutable and never removed through the API
END $storage$;
