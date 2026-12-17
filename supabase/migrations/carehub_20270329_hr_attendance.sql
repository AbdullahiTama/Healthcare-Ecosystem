-- carehub_20270329_hr_attendance.sql
-- Status: APPLIED 2026-12-17 (version 20261217065119), owner's go-ahead. Applied text md5 e4c98a92539a225bd88142fa1d2d4cde
--   (this file as it was before this status line changed), after carehub_20270328_hr_employees.sql. Probes after
--   applying: carehub_20270331_hr_advanced.sql.
--
-- WHAT
--   Time and attendance (Part C, Stage 5) on the employee records of carehub_20270328.
--   1. Setup: attendance_settings (per business: mobile clocking, location requirement, grace, overtime threshold, how
--      long an open session may run before it counts as a missing clock-out), attendance_locations (work locations with
--      a radius), attendance_shifts (start/end, overnight when the end is not after the start, unpaid break, grace,
--      working days), attendance_schedules (an employee's shift and location from a date, with history),
--      attendance_roster (a dated override: another shift, or a day off).
--   2. attendance_events: clock in/out and break start/end. Each records employee, business, server time, method
--      (mobile, web, terminal, correction), device reference, location and position when given, and how it was verified.
--      Append-only, for everyone. Written only by:
--        attendance_clock(...)                 the employee themself (server time; impossible sequences refused);
--        attendance_ingest_device_event(...)   a clocking terminal, through a server integration (service role only;
--                                              idempotent on the device's own event id). This is the integration
--                                              boundary: no device protocol is implemented here.
--        attendance_decide_correction(...)     an approved correction.
--   3. Corrections: attendance_corrections (original, proposed, reason, requester, approver, timestamps). Approval adds
--      a new event and marks the original superseded (attendance_event_supersessions); the original is never changed.
--   4. attendance_day_summary(business, from, to, employee): per employee and work date, in the business's time zone —
--      scheduled shift, first in, last out, worked and break minutes, lateness, early departure, overtime, status
--      (present, incomplete, absent, on_leave, scheduled, off) and exceptions (missing_clock_out, missing_clock_in,
--      duplicate_event, break_not_ended, orphan_break, unscheduled_work). Overnight shifts belong to the date they start.
--      Nothing is filled in: a missing event stays missing until a correction is approved. The calculation itself is
--      attendance_day_rows (internal, no grant to the API), shared with payroll inputs (carehub_20270331).
--   5. businesses' time zone (carehub_20270328) is used for every date and display.
--
-- WHY
--   CareHub had field check-ins (staff_checkins: a location log for field visits) but no time and attendance. Those
--   check-ins are unchanged and separate: a field visit is not a shift.
--
-- SECURITY
--   Employees read their own events and schedule; their reporting manager reads their reports'; attendance managers and
--   approvers read the business's. No API role can insert, change or delete an event. Approving a correction needs
--   canApproveAttendance, and nobody approves their own request (the owner level excepted). Rule changes are audited
--   (hr_audit_events, scope 'attendance'). Positions are stored only when the employee clocks, never tracked.
--
-- ROLLBACK
--   DROP the functions and tables created here; hr_leave_on is replaced by carehub_20270330 (drop it with that one).

-- ── 1. Setup ──────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.attendance_settings (
  business_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE RESTRICT,
  allow_mobile boolean NOT NULL DEFAULT true,
  require_location boolean NOT NULL DEFAULT false,
  default_grace_minutes integer NOT NULL DEFAULT 10 CHECK (default_grace_minutes BETWEEN 0 AND 240),
  overtime_after_minutes integer NOT NULL DEFAULT 0 CHECK (overtime_after_minutes BETWEEN 0 AND 600),
  max_session_hours integer NOT NULL DEFAULT 16 CHECK (max_session_hours BETWEEN 4 AND 36),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid DEFAULT auth.uid()
);

CREATE TABLE IF NOT EXISTS public.attendance_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  address text CHECK (address IS NULL OR length(address) <= 300),
  latitude double precision CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  longitude double precision CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
  radius_m integer NOT NULL DEFAULT 150 CHECK (radius_m BETWEEN 25 AND 5000),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT attendance_locations_position_pair CHECK ((latitude IS NULL) = (longitude IS NULL))
);
CREATE INDEX IF NOT EXISTS attendance_locations_business_idx ON public.attendance_locations (business_id) WHERE active;

CREATE TABLE IF NOT EXISTS public.attendance_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  start_time time NOT NULL,
  end_time time NOT NULL,
  unpaid_break_minutes integer NOT NULL DEFAULT 0 CHECK (unpaid_break_minutes BETWEEN 0 AND 240),
  grace_minutes integer CHECK (grace_minutes IS NULL OR grace_minutes BETWEEN 0 AND 240),
  working_days smallint[] NOT NULL DEFAULT ARRAY[1, 2, 3, 4, 5]::smallint[]
    CHECK (working_days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[] AND cardinality(working_days) BETWEEN 1 AND 7),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT attendance_shifts_not_empty CHECK (start_time <> end_time)
);
CREATE UNIQUE INDEX IF NOT EXISTS attendance_shifts_name_key ON public.attendance_shifts (business_id, lower(name));

CREATE TABLE IF NOT EXISTS public.attendance_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  shift_id uuid NOT NULL REFERENCES public.attendance_shifts(id) ON DELETE RESTRICT,
  location_id uuid REFERENCES public.attendance_locations(id) ON DELETE RESTRICT,
  effective_from date NOT NULL,
  effective_to date,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  CONSTRAINT attendance_schedules_dates CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE INDEX IF NOT EXISTS attendance_schedules_employee_idx ON public.attendance_schedules (employee_id, effective_from DESC);

CREATE TABLE IF NOT EXISTS public.attendance_roster (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  work_date date NOT NULL,
  shift_id uuid REFERENCES public.attendance_shifts(id) ON DELETE RESTRICT, -- NULL: a day off
  note text CHECK (note IS NULL OR length(note) <= 500),
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  cancelled_at timestamptz,
  cancelled_by uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS attendance_roster_one_per_day ON public.attendance_roster (employee_id, work_date) WHERE status = 'scheduled';

CREATE TABLE IF NOT EXISTS public.attendance_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  kind text NOT NULL DEFAULT 'terminal' CHECK (kind IN ('terminal', 'kiosk')),
  external_ref text NOT NULL CHECK (length(btrim(external_ref)) BETWEEN 1 AND 120), -- the device's own serial / id
  location_id uuid REFERENCES public.attendance_locations(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, external_ref)
);

-- ── 2. Events ─────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.attendance_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (event_type IN ('clock_in', 'clock_out', 'break_start', 'break_end')),
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  method text NOT NULL CHECK (method IN ('mobile', 'web', 'terminal', 'correction')),
  device_ref text CHECK (device_ref IS NULL OR length(device_ref) <= 120),
  device_id uuid REFERENCES public.attendance_devices(id) ON DELETE RESTRICT,
  external_id text CHECK (external_id IS NULL OR length(external_id) <= 120),
  location_id uuid REFERENCES public.attendance_locations(id) ON DELETE RESTRICT,
  latitude double precision CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  longitude double precision CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
  accuracy_m integer CHECK (accuracy_m IS NULL OR accuracy_m BETWEEN 0 AND 100000),
  distance_m integer,
  verification text NOT NULL CHECK (verification IN ('none', 'location_verified', 'location_outside', 'location_unavailable',
                                                       'device_reported', 'approved_correction')),
  correction_id uuid,
  client_time timestamptz,
  recorded_by uuid,
  CONSTRAINT attendance_events_position_pair CHECK ((latitude IS NULL) = (longitude IS NULL)),
  CONSTRAINT attendance_events_correction_link CHECK ((method = 'correction') = (correction_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS attendance_events_employee_time_idx ON public.attendance_events (employee_id, occurred_at);
CREATE INDEX IF NOT EXISTS attendance_events_business_time_idx ON public.attendance_events (business_id, occurred_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS attendance_events_device_event_key ON public.attendance_events (device_id, external_id) WHERE device_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.attendance_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  work_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('add', 'change', 'remove')),
  target_event_id uuid REFERENCES public.attendance_events(id) ON DELETE RESTRICT,
  original jsonb,                             -- the event as it was when the correction was requested
  proposed_event_type text CHECK (proposed_event_type IS NULL OR proposed_event_type IN ('clock_in', 'clock_out', 'break_start', 'break_end')),
  proposed_time timestamptz,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 1000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 1000),
  resulting_event_id uuid REFERENCES public.attendance_events(id) ON DELETE RESTRICT,
  CONSTRAINT attendance_corrections_shape CHECK (
    (kind = 'add' AND target_event_id IS NULL AND proposed_event_type IS NOT NULL AND proposed_time IS NOT NULL)
    OR (kind = 'change' AND target_event_id IS NOT NULL AND proposed_time IS NOT NULL)
    OR (kind = 'remove' AND target_event_id IS NOT NULL AND proposed_time IS NULL))
);
CREATE INDEX IF NOT EXISTS attendance_corrections_business_idx ON public.attendance_corrections (business_id, status, requested_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS attendance_corrections_one_pending_per_event ON public.attendance_corrections (target_event_id) WHERE status = 'pending';
ALTER TABLE public.attendance_events DROP CONSTRAINT IF EXISTS attendance_events_correction_fk;
ALTER TABLE public.attendance_events ADD CONSTRAINT attendance_events_correction_fk FOREIGN KEY (correction_id)
  REFERENCES public.attendance_corrections(id) ON DELETE RESTRICT;

CREATE TABLE IF NOT EXISTS public.attendance_event_supersessions (
  event_id uuid PRIMARY KEY REFERENCES public.attendance_events(id) ON DELETE RESTRICT,
  correction_id uuid NOT NULL REFERENCES public.attendance_corrections(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Events and supersessions are permanent; corrections change only through the decision RPC.
CREATE OR REPLACE FUNCTION public.attendance_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION '% is a permanent record: request a correction instead', TG_TABLE_NAME USING ERRCODE = '42501';
END $$;
DROP TRIGGER IF EXISTS attendance_events_append_only ON public.attendance_events;
CREATE TRIGGER attendance_events_append_only BEFORE UPDATE OR DELETE ON public.attendance_events
  FOR EACH ROW EXECUTE FUNCTION public.attendance_append_only();
DROP TRIGGER IF EXISTS attendance_event_supersessions_append_only ON public.attendance_event_supersessions;
CREATE TRIGGER attendance_event_supersessions_append_only BEFORE UPDATE OR DELETE ON public.attendance_event_supersessions
  FOR EACH ROW EXECUTE FUNCTION public.attendance_append_only();

CREATE OR REPLACE FUNCTION public.attendance_corrections_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'Corrections are requested and decided through their actions' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Corrections are never deleted' USING ERRCODE = '42501'; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'A decided correction cannot be changed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS attendance_corrections_guard ON public.attendance_corrections;
CREATE TRIGGER attendance_corrections_guard BEFORE INSERT OR UPDATE OR DELETE ON public.attendance_corrections
  FOR EACH ROW EXECUTE FUNCTION public.attendance_corrections_guard();

-- ── 3. Setup guards: same business, the employee's business, schedule history ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.attendance_setup_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_biz uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user IN ('authenticated', 'anon') THEN RAISE EXCEPTION 'Attendance setup is deactivated or ended, not deleted' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF TG_TABLE_NAME IN ('attendance_schedules', 'attendance_roster') THEN
    SELECT business_id INTO v_biz FROM public.employees WHERE id = NEW.employee_id;
    IF v_biz IS NULL THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
    NEW.business_id := v_biz;
    IF NEW.shift_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.attendance_shifts WHERE id = NEW.shift_id AND business_id = v_biz) THEN
      RAISE EXCEPTION 'The shift belongs to another business' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'attendance_schedules' THEN
    IF NEW.location_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.attendance_locations WHERE id = NEW.location_id AND business_id = v_biz) THEN
      RAISE EXCEPTION 'The location belongs to another business' USING ERRCODE = '22023';
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW.employee_id, NEW.shift_id, NEW.location_id, NEW.effective_from)
                             IS DISTINCT FROM (OLD.employee_id, OLD.shift_id, OLD.location_id, OLD.effective_from) THEN
      RAISE EXCEPTION 'A schedule is ended and a new one started, so its history stays' USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'INSERT' THEN
      -- a new schedule ends the open one that started before it; it may not start inside a closed period
      UPDATE public.attendance_schedules SET effective_to = NEW.effective_from - 1
       WHERE employee_id = NEW.employee_id AND effective_to IS NULL AND effective_from < NEW.effective_from;
      IF EXISTS (SELECT 1 FROM public.attendance_schedules
                  WHERE employee_id = NEW.employee_id AND effective_from >= NEW.effective_from) THEN
        RAISE EXCEPTION 'A schedule already starts on or after this date' USING ERRCODE = '23P01';
      END IF;
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'attendance_roster' AND TG_OP = 'UPDATE' THEN
    IF (NEW.employee_id, NEW.work_date, NEW.shift_id) IS DISTINCT FROM (OLD.employee_id, OLD.work_date, OLD.shift_id)
       OR OLD.status = 'cancelled' THEN
      RAISE EXCEPTION 'A rostered day is cancelled and a new one added, so its history stays' USING ERRCODE = '42501';
    END IF;
    IF NEW.status = 'cancelled' THEN NEW.cancelled_at := now(); NEW.cancelled_by := auth.uid(); END IF;
  END IF;
  IF TG_TABLE_NAME = 'attendance_devices' THEN -- nested: other tables have no location_id
    IF NEW.location_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.attendance_locations WHERE id = NEW.location_id AND business_id = NEW.business_id) THEN
      RAISE EXCEPTION 'The location belongs to another business' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'attendance_settings' THEN NEW.updated_at := now(); NEW.updated_by := auth.uid(); END IF;
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME <> 'attendance_settings' AND NEW.business_id IS DISTINCT FROM OLD.business_id THEN
    RAISE EXCEPTION 'Attendance setup stays with its business' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;

-- A change to someone's rostered day is told to them.
CREATE OR REPLACE FUNCTION public.attendance_roster_notify() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_shift text;
BEGIN
  SELECT name INTO v_shift FROM public.attendance_shifts WHERE id = NEW.shift_id;
  PERFORM public.hr_notify_employee(NEW.employee_id, 'hr_shift_change',
    CASE WHEN NEW.status = 'cancelled' THEN 'A rostered day was cancelled' ELSE 'Your shift changed' END,
    to_char(NEW.work_date, 'Dy DD Mon YYYY') || ': ' || CASE WHEN NEW.status = 'cancelled' THEN 'back to your usual schedule'
      WHEN NEW.shift_id IS NULL THEN 'day off' ELSE coalesce(v_shift, 'shift') END, '/dashboard/my-hr?tab=attendance');
  RETURN NULL;
END $$;

DO $triggers$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['attendance_settings', 'attendance_locations', 'attendance_shifts', 'attendance_schedules', 'attendance_roster', 'attendance_devices'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_guard', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.attendance_setup_guard()', t || '_guard', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['attendance_settings', 'attendance_locations', 'attendance_shifts', 'attendance_schedules', 'attendance_roster',
                           'attendance_devices', 'attendance_corrections'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hr_audit_row(%L)', t || '_audit', t, 'attendance');
  END LOOP;
END $triggers$;
DROP TRIGGER IF EXISTS attendance_roster_notify ON public.attendance_roster;
CREATE TRIGGER attendance_roster_notify AFTER INSERT OR UPDATE ON public.attendance_roster FOR EACH ROW EXECUTE FUNCTION public.attendance_roster_notify();

-- ── 4. Helpers ────────────────────────────────────────────────────────────────────────────────────────────────────
-- Replaced by carehub_20270330 (approved leave). Until then nobody is on leave.
CREATE OR REPLACE FUNCTION public.hr_leave_on(p_employee uuid, p_date date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT false $$;

-- Metres between two points (haversine).
CREATE OR REPLACE FUNCTION public.attendance_distance_m(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT round(2 * 6371000 * asin(sqrt(power(sin(radians(lat2 - lat1) / 2), 2)
         + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2))))::integer
$$;

-- The events that count: not superseded by an approved correction.
CREATE OR REPLACE FUNCTION public.attendance_live_events(p_employee uuid, p_from timestamptz, p_to timestamptz)
RETURNS SETOF public.attendance_events LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT ev.* FROM public.attendance_events ev
  WHERE ev.employee_id = p_employee AND ev.occurred_at >= p_from AND ev.occurred_at < p_to
    AND NOT EXISTS (SELECT 1 FROM public.attendance_event_supersessions x WHERE x.event_id = ev.id)
  ORDER BY ev.occurred_at, ev.received_at
$$;

-- The shift an employee is scheduled for on a date (a roster override first), or none.
CREATE OR REPLACE FUNCTION public.attendance_shift_on(p_employee uuid, p_date date)
RETURNS public.attendance_shifts LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r public.attendance_roster; s public.attendance_shifts;
BEGIN
  SELECT * INTO r FROM public.attendance_roster WHERE employee_id = p_employee AND work_date = p_date AND status = 'scheduled';
  IF FOUND THEN
    IF r.shift_id IS NULL THEN RETURN NULL; END IF;
    SELECT * INTO s FROM public.attendance_shifts WHERE id = r.shift_id;
    RETURN s;
  END IF;
  SELECT sh.* INTO s FROM public.attendance_schedules sc JOIN public.attendance_shifts sh ON sh.id = sc.shift_id
   WHERE sc.employee_id = p_employee AND sc.effective_from <= p_date AND (sc.effective_to IS NULL OR sc.effective_to >= p_date)
     AND extract(isodow FROM p_date)::smallint = ANY (sh.working_days)
   ORDER BY sc.effective_from DESC LIMIT 1;
  IF FOUND THEN RETURN s; END IF;
  RETURN NULL;
END $$;

-- ── 5. Clocking ───────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.attendance_clock(p_event_type text, p_method text DEFAULT 'mobile', p_latitude double precision DEFAULT NULL,
  p_longitude double precision DEFAULT NULL, p_accuracy_m integer DEFAULT NULL, p_device_ref text DEFAULT NULL,
  p_client_time timestamptz DEFAULT NULL, p_location_id uuid DEFAULT NULL)
RETURNS public.attendance_events LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  e public.employees; cfg public.attendance_settings; last public.attendance_events; ev public.attendance_events;
  v_open boolean := false; v_break boolean := false; v_loc public.attendance_locations; v_dist integer; v_verify text := 'none';
  r record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '42501'; END IF;
  IF p_event_type NOT IN ('clock_in', 'clock_out', 'break_start', 'break_end') THEN RAISE EXCEPTION 'Unknown event' USING ERRCODE = '22023'; END IF;
  IF p_method NOT IN ('mobile', 'web') THEN RAISE EXCEPTION 'Unknown clocking method' USING ERRCODE = '22023'; END IF;
  SELECT em.* INTO e FROM public.employees em WHERE em.id IN (SELECT public.hr_my_employee_ids()) ORDER BY em.created_at LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Your login is not linked to an employee record. Ask HR to link it' USING ERRCODE = '42501'; END IF;
  IF e.status NOT IN ('active', 'onboarding') THEN RAISE EXCEPTION 'Clocking is not available while your status is %', e.status USING ERRCODE = '42501'; END IF;
  IF NOT public.hr_self_service_allowed() THEN RAISE EXCEPTION 'Self-service is turned off for your role' USING ERRCODE = '42501'; END IF;
  SELECT * INTO cfg FROM public.attendance_settings WHERE business_id = e.business_id;
  IF FOUND AND NOT cfg.allow_mobile THEN RAISE EXCEPTION 'Clocking from your phone is turned off. Use the terminal' USING ERRCODE = '42501'; END IF;
  -- the state from the last events (a superseded event does not count)
  FOR r IN SELECT * FROM public.attendance_live_events(e.id, now() - interval '48 hours', now() + interval '1 minute') LOOP
    last := r;
    IF r.event_type = 'clock_in' THEN v_open := true; v_break := false;
    ELSIF r.event_type = 'clock_out' THEN v_open := false; v_break := false;
    ELSIF r.event_type = 'break_start' THEN v_break := true;
    ELSIF r.event_type = 'break_end' THEN v_break := false; END IF;
  END LOOP;
  -- a double tap or a retry returns the event already recorded
  IF last.id IS NOT NULL AND last.event_type = p_event_type AND last.occurred_at > now() - interval '60 seconds' THEN RETURN last; END IF;
  IF v_open AND last.event_type = 'clock_in'
     AND last.occurred_at < now() - make_interval(hours => coalesce(cfg.max_session_hours, 16)) THEN
    v_open := false; -- a session left open for too long is a missing clock-out (shown as an exception), not a reason to refuse
  END IF;
  IF p_event_type = 'clock_in' AND v_open THEN RAISE EXCEPTION 'You are already clocked in' USING ERRCODE = '22023'; END IF;
  IF p_event_type = 'clock_out' AND NOT v_open THEN RAISE EXCEPTION 'You are not clocked in. Ask for a correction if you forgot to clock in' USING ERRCODE = '22023'; END IF;
  IF p_event_type = 'break_start' AND (NOT v_open OR v_break) THEN RAISE EXCEPTION 'A break starts while you are clocked in and not already on a break' USING ERRCODE = '22023'; END IF;
  IF p_event_type = 'break_end' AND NOT v_break THEN RAISE EXCEPTION 'You are not on a break' USING ERRCODE = '22023'; END IF;
  -- location: verified against the chosen location (or the nearest active one) when a position is given
  IF (p_latitude IS NULL) <> (p_longitude IS NULL) THEN RAISE EXCEPTION 'A position needs both latitude and longitude' USING ERRCODE = '22023'; END IF;
  IF p_latitude IS NULL THEN
    IF coalesce(cfg.require_location, false) THEN RAISE EXCEPTION 'Your location is required to clock. Turn on location and try again' USING ERRCODE = '22023'; END IF;
    v_verify := 'location_unavailable';
  ELSE
    IF p_location_id IS NOT NULL THEN
      SELECT * INTO v_loc FROM public.attendance_locations WHERE id = p_location_id AND business_id = e.business_id AND active AND latitude IS NOT NULL;
    ELSE
      SELECT l.* INTO v_loc FROM public.attendance_locations l WHERE l.business_id = e.business_id AND l.active AND l.latitude IS NOT NULL
       ORDER BY public.attendance_distance_m(p_latitude, p_longitude, l.latitude, l.longitude) LIMIT 1;
    END IF;
    IF v_loc.id IS NULL THEN v_verify := 'none';
    ELSE
      v_dist := public.attendance_distance_m(p_latitude, p_longitude, v_loc.latitude, v_loc.longitude);
      v_verify := CASE WHEN v_dist <= v_loc.radius_m + least(coalesce(p_accuracy_m, 0), 200) THEN 'location_verified' ELSE 'location_outside' END;
    END IF;
  END IF;
  INSERT INTO public.attendance_events (business_id, employee_id, event_type, occurred_at, method, device_ref, location_id, latitude, longitude,
    accuracy_m, distance_m, verification, client_time, recorded_by)
  VALUES (e.business_id, e.id, p_event_type, now(), p_method, left(p_device_ref, 120), v_loc.id, p_latitude, p_longitude,
    p_accuracy_m, v_dist, v_verify,
    CASE WHEN p_client_time BETWEEN now() - interval '1 day' AND now() + interval '1 day' THEN p_client_time END, auth.uid())
  RETURNING * INTO ev;
  RETURN ev;
END $$;

-- Integration boundary for clocking terminals. Called only by a trusted server integration (service role) that has
-- authenticated the device; the device's own event id makes a resend harmless. Device events are facts reported by the
-- device: they are recorded as reported (sequence problems surface as exceptions in the day summary).
CREATE OR REPLACE FUNCTION public.attendance_ingest_device_event(p_device_id uuid, p_employee_number text, p_event_type text,
  p_occurred_at timestamptz, p_external_id text)
RETURNS public.attendance_events LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d public.attendance_devices; e public.employees; ev public.attendance_events;
BEGIN
  IF p_external_id IS NULL OR length(btrim(p_external_id)) = 0 THEN RAISE EXCEPTION 'The device event id is required' USING ERRCODE = '22023'; END IF;
  SELECT * INTO ev FROM public.attendance_events WHERE device_id = p_device_id AND external_id = p_external_id;
  IF FOUND THEN RETURN ev; END IF;
  SELECT * INTO d FROM public.attendance_devices WHERE id = p_device_id AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown or inactive device' USING ERRCODE = '42501'; END IF;
  SELECT * INTO e FROM public.employees WHERE business_id = d.business_id AND lower(employee_number) = lower(btrim(p_employee_number)) AND status IN ('active', 'onboarding');
  IF NOT FOUND THEN RAISE EXCEPTION 'No current employee with that number at this business' USING ERRCODE = 'P0002'; END IF;
  IF p_event_type NOT IN ('clock_in', 'clock_out', 'break_start', 'break_end') THEN RAISE EXCEPTION 'Unknown event' USING ERRCODE = '22023'; END IF;
  IF p_occurred_at IS NULL OR p_occurred_at > now() + interval '5 minutes' OR p_occurred_at < now() - interval '7 days' THEN
    RAISE EXCEPTION 'The device time is not plausible' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.attendance_events (business_id, employee_id, event_type, occurred_at, method, device_id, device_ref, external_id, location_id, verification)
  VALUES (d.business_id, e.id, p_event_type, p_occurred_at, 'terminal', d.id, d.external_ref, btrim(p_external_id), d.location_id, 'device_reported')
  RETURNING * INTO ev;
  RETURN ev;
END $$;

-- The caller's clocking state and today's shift, for the clock screen.
CREATE OR REPLACE FUNCTION public.attendance_my_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.employees; s public.attendance_shifts; v_state text := 'out'; v_since timestamptz; r record; v_events jsonb := '[]'; v_today date; v_tz text;
BEGIN
  SELECT em.* INTO e FROM public.employees em WHERE em.id IN (SELECT public.hr_my_employee_ids()) ORDER BY em.created_at LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('linked', false); END IF;
  v_tz := public.hr_business_tz(e.business_id); v_today := public.hr_today(e.business_id);
  FOR r IN SELECT * FROM public.attendance_live_events(e.id, now() - interval '48 hours', now() + interval '1 minute') LOOP
    v_state := CASE r.event_type WHEN 'clock_in' THEN 'in' WHEN 'clock_out' THEN 'out' WHEN 'break_start' THEN 'break' ELSE 'in' END;
    v_since := r.occurred_at;
    IF (r.occurred_at AT TIME ZONE v_tz)::date = v_today THEN
      v_events := v_events || jsonb_build_object('id', r.id, 'event_type', r.event_type, 'occurred_at', r.occurred_at, 'verification', r.verification, 'method', r.method);
    END IF;
  END LOOP;
  s := public.attendance_shift_on(e.id, v_today);
  RETURN jsonb_build_object('linked', true, 'employee_id', e.id, 'status', e.status, 'business_id', e.business_id, 'timezone', v_tz,
    'state', v_state, 'since', v_since, 'today', v_today, 'events', v_events,
    'shift', CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object('name', s.name, 'start_time', s.start_time, 'end_time', s.end_time) END,
    'require_location', coalesce((SELECT require_location FROM public.attendance_settings WHERE business_id = e.business_id), false),
    'allow_mobile', coalesce((SELECT allow_mobile FROM public.attendance_settings WHERE business_id = e.business_id), true));
END $$;

-- ── 6. Corrections ────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.attendance_request_correction(p_employee uuid, p_work_date date, p_kind text, p_target_event uuid,
  p_event_type text, p_time timestamptz, p_reason text)
RETURNS public.attendance_corrections LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.employees; t public.attendance_events; c public.attendance_corrections; v_self boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO e FROM public.employees WHERE id = p_employee;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;
  v_self := public.hr_is_me(e.id);
  IF NOT (public.hr_can(e.business_id, 'canManageAttendance') OR (v_self AND public.hr_self_service_allowed())) THEN
    RAISE EXCEPTION 'You are not allowed to request a correction for this employee' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('add', 'change', 'remove') THEN RAISE EXCEPTION 'Unknown correction' USING ERRCODE = '22023'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023'; END IF;
  IF p_time IS NOT NULL AND p_time > now() THEN RAISE EXCEPTION 'A correction cannot be in the future' USING ERRCODE = '22023'; END IF;
  IF p_kind <> 'add' THEN
    SELECT * INTO t FROM public.attendance_events WHERE id = p_target_event AND employee_id = e.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Event not found for this employee' USING ERRCODE = 'P0002'; END IF;
    IF EXISTS (SELECT 1 FROM public.attendance_event_supersessions WHERE event_id = t.id) THEN
      RAISE EXCEPTION 'That event was already corrected' USING ERRCODE = '22023';
    END IF;
  END IF;
  INSERT INTO public.attendance_corrections (business_id, employee_id, work_date, kind, target_event_id, original, proposed_event_type,
    proposed_time, reason, requested_by)
  VALUES (e.business_id, e.id, p_work_date, p_kind, CASE WHEN p_kind <> 'add' THEN t.id END,
    CASE WHEN p_kind <> 'add' THEN jsonb_build_object('event_type', t.event_type, 'occurred_at', t.occurred_at, 'method', t.method, 'verification', t.verification) END,
    CASE WHEN p_kind = 'add' THEN p_event_type WHEN p_kind = 'change' THEN t.event_type END,
    CASE WHEN p_kind <> 'remove' THEN p_time END, btrim(p_reason), auth.uid())
  RETURNING * INTO c;
  PERFORM public.hr_notify_holders(e.business_id, 'canApproveAttendance', 'hr_attendance_correction', 'Attendance correction to review',
    e.first_name || ' ' || e.last_name || ': ' || p_kind || ' on ' || to_char(p_work_date, 'DD Mon YYYY'), '/dashboard/attendance?tab=corrections',
    (SELECT s.id FROM public.staff s WHERE lower(s.email) = lower(auth.email()) AND s.business_id = e.business_id LIMIT 1));
  RETURN c;
END $$;

CREATE OR REPLACE FUNCTION public.attendance_decide_correction(p_correction uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS public.attendance_corrections LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c public.attendance_corrections; ev public.attendance_events; v_new uuid;
BEGIN
  SELECT * INTO c FROM public.attendance_corrections WHERE id = p_correction FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Correction not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.hr_can(c.business_id, 'canApproveAttendance') THEN RAISE EXCEPTION 'You are not allowed to decide attendance corrections' USING ERRCODE = '42501'; END IF;
  IF c.status <> 'pending' THEN RAISE EXCEPTION 'This correction was already decided' USING ERRCODE = '22023'; END IF;
  IF (c.requested_by = auth.uid() OR public.hr_is_me(c.employee_id)) AND NOT public.is_business_owner(c.business_id) THEN
    RAISE EXCEPTION 'Someone else must decide your own correction' USING ERRCODE = '42501';
  END IF;
  IF NOT p_approve AND (p_note IS NULL OR length(btrim(p_note)) < 3) THEN RAISE EXCEPTION 'Say why the correction is rejected' USING ERRCODE = '22023'; END IF;
  IF p_approve THEN
    IF c.kind IN ('change', 'remove') THEN
      IF EXISTS (SELECT 1 FROM public.attendance_event_supersessions WHERE event_id = c.target_event_id) THEN
        RAISE EXCEPTION 'That event was already corrected' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.attendance_event_supersessions (event_id, correction_id) VALUES (c.target_event_id, c.id);
    END IF;
    IF c.kind IN ('add', 'change') THEN
      SELECT * INTO ev FROM public.attendance_events WHERE id = c.target_event_id;
      INSERT INTO public.attendance_events (business_id, employee_id, event_type, occurred_at, method, location_id, verification, correction_id, recorded_by)
      VALUES (c.business_id, c.employee_id, c.proposed_event_type, c.proposed_time, 'correction', ev.location_id, 'approved_correction', c.id, auth.uid())
      RETURNING id INTO v_new;
    END IF;
  END IF;
  UPDATE public.attendance_corrections SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END, decided_by = auth.uid(),
    decided_at = now(), decision_note = nullif(btrim(coalesce(p_note, '')), ''), resulting_event_id = v_new
  WHERE id = c.id RETURNING * INTO c;
  PERFORM public.hr_notify_employee(c.employee_id, 'hr_attendance_correction',
    'Attendance correction ' || CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
    to_char(c.work_date, 'DD Mon YYYY') || coalesce(': ' || c.decision_note, ''), '/dashboard/my-hr?tab=attendance');
  RETURN c;
END $$;

CREATE OR REPLACE FUNCTION public.attendance_cancel_correction(p_correction uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c public.attendance_corrections;
BEGIN
  SELECT * INTO c FROM public.attendance_corrections WHERE id = p_correction FOR UPDATE;
  IF NOT FOUND OR c.requested_by <> auth.uid() THEN RAISE EXCEPTION 'Only the person who asked can withdraw a correction' USING ERRCODE = '42501'; END IF;
  IF c.status <> 'pending' THEN RAISE EXCEPTION 'This correction was already decided' USING ERRCODE = '22023'; END IF;
  UPDATE public.attendance_corrections SET status = 'cancelled', decided_at = now(), decided_by = auth.uid() WHERE id = c.id;
END $$;

-- ── 7. Calculation ────────────────────────────────────────────────────────────────────────────────────────────────
-- The calculation, without a permission check: internal (payroll reads it through carehub_20270331). The API reads it
-- through attendance_day_summary below.
CREATE OR REPLACE FUNCTION public.attendance_day_rows(p_business uuid, p_from date, p_to date, p_employee uuid DEFAULT NULL)
RETURNS TABLE (employee_id uuid, employee_name text, department_id uuid, work_date date, shift_name text, scheduled_start timestamptz,
  scheduled_end timestamptz, first_in timestamptz, last_out timestamptz, worked_minutes integer, break_minutes integer,
  late_minutes integer, early_departure_minutes integer, overtime_minutes integer, status text, exceptions text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tz text := public.hr_business_tz(p_business); cfg public.attendance_settings; v_today date := public.hr_today(p_business);
  emp record; ev record; d date; sh public.attendance_shifts;
  -- sessions of one employee
  s_start timestamptz[]; s_end timestamptz[]; s_break integer[]; s_flag text[]; s_n integer;
  v_open timestamptz; v_break_at timestamptz; v_breaks integer; v_flags text; v_prev_type text; v_prev_at timestamptz;
  v_sched_start timestamptz; v_sched_end timestamptz; v_sched_min integer; v_grace integer; i integer;
  v_worked integer; v_brk integer; v_first timestamptz; v_last timestamptz; v_ex text[]; v_any boolean; v_complete boolean;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 92 THEN
    RAISE EXCEPTION 'Choose a date range of up to 93 days' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO cfg FROM public.attendance_settings WHERE business_id = p_business;
  FOR emp IN SELECT e.id, e.first_name || ' ' || e.last_name AS name, e.department_id, e.start_date, e.end_date
             FROM public.employees e
             WHERE e.business_id = p_business AND (p_employee IS NULL OR e.id = p_employee)
               AND e.start_date <= p_to AND (e.end_date IS NULL OR e.end_date >= p_from)
             ORDER BY e.last_name, e.first_name LOOP
    -- build sessions from the live events around the range
    s_start := '{}'; s_end := '{}'; s_break := '{}'; s_flag := '{}'; s_n := 0;
    v_open := NULL; v_break_at := NULL; v_breaks := 0; v_flags := ''; v_prev_type := NULL; v_prev_at := NULL;
    FOR ev IN SELECT * FROM public.attendance_live_events(emp.id, (p_from::timestamp - interval '1 day') AT TIME ZONE v_tz,
                                                         (p_to::timestamp + interval '2 days') AT TIME ZONE v_tz) LOOP
      IF v_prev_type = ev.event_type AND ev.occurred_at - v_prev_at < interval '2 minutes' THEN
        v_flags := v_flags || ',duplicate_event';
        v_prev_at := ev.occurred_at;
        CONTINUE;
      END IF;
      v_prev_type := ev.event_type; v_prev_at := ev.occurred_at;
      IF ev.event_type = 'clock_in' THEN
        IF v_open IS NOT NULL THEN -- the previous session never ended
          s_n := s_n + 1; s_start[s_n] := v_open; s_end[s_n] := NULL; s_break[s_n] := v_breaks; s_flag[s_n] := v_flags || ',missing_clock_out';
        END IF;
        v_open := ev.occurred_at; v_break_at := NULL; v_breaks := 0; v_flags := '';
      ELSIF ev.event_type = 'break_start' THEN
        IF v_open IS NULL THEN
          s_n := s_n + 1; s_start[s_n] := ev.occurred_at; s_end[s_n] := ev.occurred_at; s_break[s_n] := 0; s_flag[s_n] := ',orphan_break,missing_clock_in';
        ELSE v_break_at := ev.occurred_at; END IF;
      ELSIF ev.event_type = 'break_end' THEN
        IF v_break_at IS NULL THEN
          IF v_open IS NULL THEN
            s_n := s_n + 1; s_start[s_n] := ev.occurred_at; s_end[s_n] := ev.occurred_at; s_break[s_n] := 0; s_flag[s_n] := ',orphan_break,missing_clock_in';
          ELSE v_flags := v_flags || ',orphan_break'; END IF;
        ELSE
          v_breaks := v_breaks + (extract(epoch FROM ev.occurred_at - v_break_at) / 60)::integer; v_break_at := NULL;
        END IF;
      ELSE -- clock_out
        IF v_open IS NULL THEN
          s_n := s_n + 1; s_start[s_n] := NULL; s_end[s_n] := ev.occurred_at; s_break[s_n] := 0; s_flag[s_n] := ',missing_clock_in';
        ELSE
          IF v_break_at IS NOT NULL THEN
            v_breaks := v_breaks + (extract(epoch FROM ev.occurred_at - v_break_at) / 60)::integer; v_flags := v_flags || ',break_not_ended';
          END IF;
          s_n := s_n + 1; s_start[s_n] := v_open; s_end[s_n] := ev.occurred_at; s_break[s_n] := v_breaks; s_flag[s_n] := v_flags;
          v_open := NULL; v_break_at := NULL; v_breaks := 0; v_flags := '';
        END IF;
      END IF;
    END LOOP;
    IF v_open IS NOT NULL THEN
      s_n := s_n + 1; s_start[s_n] := v_open; s_end[s_n] := NULL; s_break[s_n] := v_breaks;
      s_flag[s_n] := v_flags || CASE WHEN now() - v_open > make_interval(hours => coalesce(cfg.max_session_hours, 16)) THEN ',missing_clock_out' ELSE ',in_progress' END;
    END IF;
    -- one row per work date
    d := greatest(p_from, emp.start_date);
    WHILE d <= least(p_to, coalesce(emp.end_date, p_to)) LOOP
      sh := public.attendance_shift_on(emp.id, d);
      v_sched_start := NULL; v_sched_end := NULL; v_sched_min := NULL;
      IF sh.id IS NOT NULL THEN
        v_sched_start := (d + sh.start_time) AT TIME ZONE v_tz;
        v_sched_end := (d + sh.end_time + CASE WHEN sh.end_time <= sh.start_time THEN interval '1 day' ELSE interval '0' END) AT TIME ZONE v_tz;
        v_sched_min := (extract(epoch FROM v_sched_end - v_sched_start) / 60)::integer - sh.unpaid_break_minutes;
      END IF;
      v_grace := coalesce(sh.grace_minutes, cfg.default_grace_minutes, 10);
      v_worked := 0; v_brk := 0; v_first := NULL; v_last := NULL; v_ex := '{}'; v_any := false; v_complete := true;
      FOR i IN 1 .. s_n LOOP
        IF (coalesce(s_start[i], s_end[i]) AT TIME ZONE v_tz)::date = d THEN
          v_any := true;
          IF s_start[i] IS NOT NULL AND (v_first IS NULL OR s_start[i] < v_first) THEN v_first := s_start[i]; END IF;
          IF s_end[i] IS NOT NULL AND s_start[i] IS NOT NULL AND (v_last IS NULL OR s_end[i] > v_last) THEN v_last := s_end[i]; END IF;
          IF s_start[i] IS NOT NULL AND s_end[i] IS NOT NULL AND s_flag[i] NOT LIKE '%missing_clock_in%' THEN
            v_worked := v_worked + greatest(0, (extract(epoch FROM s_end[i] - s_start[i]) / 60)::integer - s_break[i]);
            v_brk := v_brk + s_break[i];
          ELSE
            v_complete := false;
          END IF;
          v_ex := v_ex || array_remove(string_to_array(s_flag[i], ','), '');
        END IF;
      END LOOP;
      IF v_any AND sh.id IS NULL THEN v_ex := v_ex || 'unscheduled_work'::text; END IF;
      v_ex := ARRAY(SELECT DISTINCT x FROM unnest(v_ex) x ORDER BY 1);
      employee_id := emp.id; employee_name := emp.name; department_id := emp.department_id; work_date := d;
      shift_name := sh.name; scheduled_start := v_sched_start; scheduled_end := v_sched_end;
      first_in := v_first; last_out := v_last; worked_minutes := v_worked; break_minutes := v_brk;
      late_minutes := CASE WHEN v_first IS NOT NULL AND v_sched_start IS NOT NULL AND v_first > v_sched_start + make_interval(mins => v_grace)
                           THEN (extract(epoch FROM v_first - v_sched_start) / 60)::integer ELSE 0 END;
      early_departure_minutes := CASE WHEN v_last IS NOT NULL AND v_sched_end IS NOT NULL AND v_complete
                                        AND v_last < v_sched_end - make_interval(mins => v_grace)
                                      THEN (extract(epoch FROM v_sched_end - v_last) / 60)::integer ELSE 0 END;
      overtime_minutes := CASE WHEN v_sched_min IS NOT NULL AND v_complete
                               THEN greatest(0, v_worked - v_sched_min - coalesce(cfg.overtime_after_minutes, 0)) ELSE 0 END;
      status := CASE
        WHEN public.hr_leave_on(emp.id, d) THEN 'on_leave'
        WHEN v_any AND (NOT v_complete OR v_ex && ARRAY['missing_clock_out', 'missing_clock_in', 'orphan_break']) THEN 'incomplete'
        WHEN v_any THEN 'present'
        WHEN sh.id IS NOT NULL AND d < v_today THEN 'absent'
        WHEN sh.id IS NOT NULL THEN 'scheduled'
        ELSE 'off' END;
      exceptions := v_ex;
      RETURN NEXT;
      d := d + 1;
    END LOOP;
  END LOOP;
END $$;

-- Attendance managers and approvers see everyone; anyone else only themselves or their own reports, one at a time.
CREATE OR REPLACE FUNCTION public.attendance_day_summary(p_business uuid, p_from date, p_to date, p_employee uuid DEFAULT NULL)
RETURNS TABLE (employee_id uuid, employee_name text, department_id uuid, work_date date, shift_name text, scheduled_start timestamptz,
  scheduled_end timestamptz, first_in timestamptz, last_out timestamptz, worked_minutes integer, break_minutes integer,
  late_minutes integer, early_departure_minutes integer, overtime_minutes integer, status text, exceptions text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT (public.hr_can(p_business, 'canManageAttendance') OR public.hr_can(p_business, 'canApproveAttendance'))
     AND (p_employee IS NULL OR NOT (public.hr_is_me(p_employee) OR public.hr_is_my_report(p_employee))) THEN
    RAISE EXCEPTION 'You are not allowed to see this attendance' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT * FROM public.attendance_day_rows(p_business, p_from, p_to, p_employee);
END $$;

-- ── 8. Row level security ─────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.attendance_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_roster ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_event_supersessions ENABLE ROW LEVEL SECURITY;

DO $policies$
DECLARE t text;
BEGIN
  -- setup the whole business may read (shifts, locations, rules are not personal); attendance managers write
  FOREACH t IN ARRAY ARRAY['attendance_settings', 'attendance_locations', 'attendance_shifts'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "attendance setup: business reads" ON public.%I', t);
    EXECUTE format('CREATE POLICY "attendance setup: business reads" ON public.%I FOR SELECT TO authenticated USING (business_id IN (SELECT public.current_business_ids()))', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['attendance_settings', 'attendance_locations', 'attendance_shifts', 'attendance_devices'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "attendance setup: managers add" ON public.%I', t);
    EXECUTE format('CREATE POLICY "attendance setup: managers add" ON public.%I FOR INSERT TO authenticated WITH CHECK (public.hr_can(business_id, %L))', t, 'canManageAttendance');
    EXECUTE format('DROP POLICY IF EXISTS "attendance setup: managers change" ON public.%I', t);
    EXECUTE format('CREATE POLICY "attendance setup: managers change" ON public.%I FOR UPDATE TO authenticated USING (public.hr_can(business_id, %L)) WITH CHECK (public.hr_can(business_id, %L))', t, 'canManageAttendance', 'canManageAttendance');
  END LOOP;
  -- personal schedules, rosters, events and corrections: attendance managers/approvers, the employee, their manager
  FOREACH t IN ARRAY ARRAY['attendance_schedules', 'attendance_roster', 'attendance_events', 'attendance_corrections'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "attendance: managers, self and line manager read" ON public.%I', t);
    EXECUTE format($p$CREATE POLICY "attendance: managers, self and line manager read" ON public.%I FOR SELECT TO authenticated
      USING (public.hr_can(business_id, 'canManageAttendance') OR public.hr_can(business_id, 'canApproveAttendance')
             OR public.hr_is_me(employee_id) OR public.hr_is_my_report(employee_id))$p$, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['attendance_schedules', 'attendance_roster'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "attendance plans: managers add" ON public.%I', t);
    EXECUTE format($p$CREATE POLICY "attendance plans: managers add" ON public.%I FOR INSERT TO authenticated
      WITH CHECK (public.hr_can((SELECT e.business_id FROM public.employees e WHERE e.id = employee_id), 'canManageAttendance'))$p$, t);
    EXECUTE format('DROP POLICY IF EXISTS "attendance plans: managers change" ON public.%I', t);
    EXECUTE format($p$CREATE POLICY "attendance plans: managers change" ON public.%I FOR UPDATE TO authenticated
      USING (public.hr_can(business_id, 'canManageAttendance')) WITH CHECK (public.hr_can(business_id, 'canManageAttendance'))$p$, t);
  END LOOP;
END $policies$;
DROP POLICY IF EXISTS "attendance devices: managers read" ON public.attendance_devices;
CREATE POLICY "attendance devices: managers read" ON public.attendance_devices FOR SELECT TO authenticated
  USING (public.hr_can(business_id, 'canManageAttendance'));
DROP POLICY IF EXISTS "attendance supersessions: with the event" ON public.attendance_event_supersessions;
CREATE POLICY "attendance supersessions: with the event" ON public.attendance_event_supersessions FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.attendance_events ev WHERE ev.id = event_id));

REVOKE ALL ON public.attendance_settings, public.attendance_locations, public.attendance_shifts, public.attendance_schedules,
  public.attendance_roster, public.attendance_devices, public.attendance_events, public.attendance_corrections,
  public.attendance_event_supersessions FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.attendance_events, public.attendance_corrections, public.attendance_event_supersessions FROM authenticated;
REVOKE DELETE, TRUNCATE ON public.attendance_settings, public.attendance_locations, public.attendance_shifts, public.attendance_schedules,
  public.attendance_roster, public.attendance_devices FROM authenticated;
GRANT SELECT ON public.attendance_events, public.attendance_corrections, public.attendance_event_supersessions TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.attendance_settings, public.attendance_locations, public.attendance_shifts, public.attendance_schedules,
  public.attendance_roster, public.attendance_devices TO authenticated;

REVOKE ALL ON FUNCTION public.attendance_append_only(), public.attendance_corrections_guard(), public.attendance_setup_guard(),
  public.attendance_roster_notify(), public.attendance_live_events(uuid, timestamptz, timestamptz), public.attendance_shift_on(uuid, date),
  public.attendance_ingest_device_event(uuid, text, text, timestamptz, text), public.hr_leave_on(uuid, date),
  public.attendance_day_rows(uuid, date, date, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attendance_ingest_device_event(uuid, text, text, timestamptz, text) TO service_role;
REVOKE ALL ON FUNCTION public.attendance_clock(text, text, double precision, double precision, integer, text, timestamptz, uuid),
  public.attendance_my_status(), public.attendance_request_correction(uuid, date, text, uuid, text, timestamptz, text),
  public.attendance_decide_correction(uuid, boolean, text), public.attendance_cancel_correction(uuid),
  public.attendance_day_summary(uuid, date, date, uuid), public.attendance_distance_m(double precision, double precision, double precision, double precision)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.attendance_clock(text, text, double precision, double precision, integer, text, timestamptz, uuid),
  public.attendance_my_status(), public.attendance_request_correction(uuid, date, text, uuid, text, timestamptz, text),
  public.attendance_decide_correction(uuid, boolean, text), public.attendance_cancel_correction(uuid),
  public.attendance_day_summary(uuid, date, date, uuid), public.attendance_distance_m(double precision, double precision, double precision, double precision)
  TO authenticated, service_role;
