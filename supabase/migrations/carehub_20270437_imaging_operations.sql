-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270437_imaging_operations: equipment booking, the appointment behind it, and private image files
--
-- WHY
-- Radiology (carehub_20270217) already covers ordering, booking a time, performance, reports, verification, release and
-- amendments. A booking names no machine, so two patients can be given the same one; it does not appear in Appointments;
-- and images can only be linked, not kept.
--
-- WHAT
-- 1. imaging_requests gains equipment_id, duration_minutes and appointment_id. schedule_imaging takes a machine and a
--    length: the machine must be in service, and two examinations never overlap on it.
-- 2. A booking keeps one ordinary appointment (the shared appointments table) in step: moved, completed when the
--    examination is performed, cancelled with it. Its service reads "Imaging examination", never the scan's name, because
--    every member of the business can read appointments. The usual reminders, with the client's consent, apply.
-- 3. imaging_files: pictures, PDFs and DICOM files of an examination in the PRIVATE bucket `imaging-files`, at most 50 MB
--    each and 50 per examination. imaging_file_access records every opening.
-- 4. diagnostic_imaging_extras: reference, referral, machine, billing and files beside each examination in the worklist.
--
-- DECISIONS
-- * An imaging booking is moved or cancelled in Imaging, not in Appointments (a trigger refuses it); reception may still mark
--   the patient arrived. It is not checked in: the patient's visit is already open.
-- * The scan's length is the one given, else the price list's, else 30 minutes.
-- * Files are never overwritten or deleted. Removing one hides it, with a reason; the object stays in storage.
-- * No viewer: a DICOM file is kept and downloaded. A later viewer can use the same rows.
--
-- SECURITY
-- * Upload: only imaging, only to the path the database just issued to that person, for an hour.
-- * Read: only through open_imaging_file, which checks the visit (imaging or a doctor in scope), records the access and
--   lets that person's session sign a link for two minutes. The bucket has no other read policy and no public access.
-- * SVG, HTML and office files are refused. Size and type are taken from storage, not from the browser. Nothing scans for
--   viruses.
-- * SECURITY DEFINER functions pin search_path and are not executable by anon.
--
-- ROLLBACK
--   Drop triggers zz_imaging_appointment (imaging_requests) and imaging_booking_guard (appointments), the storage policies
--   "imaging files: …", the functions below; restore schedule_imaging(uuid, timestamptz, text, text) from 20270217.
--   Tables and columns may stay.
--
-- STATUS: APPLIED to production 2026-12-27 (version 20261227125619). Requires carehub_20270436.
-- ─────────────────────────────────────────────────────────────────────────────
BEGIN;

DO $$ BEGIN
  IF to_regclass('public.diagnostic_equipment') IS NULL THEN RAISE EXCEPTION 'apply carehub_20270436_diagnostic_operations first'; END IF;
END $$;

-- ── 1. Booking a machine ────────────────────────────────────────────────────
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS equipment_id uuid REFERENCES public.diagnostic_equipment(id);
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS duration_minutes integer;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS appointment_id uuid REFERENCES public.appointments(id) ON DELETE SET NULL;
ALTER TABLE public.imaging_requests DROP CONSTRAINT IF EXISTS imaging_requests_duration_check;
ALTER TABLE public.imaging_requests ADD CONSTRAINT imaging_requests_duration_check CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 5 AND 480);
CREATE INDEX IF NOT EXISTS imaging_requests_equipment_idx ON public.imaging_requests (equipment_id, scheduled_for) WHERE exam_status = 'scheduled';
CREATE UNIQUE INDEX IF NOT EXISTS imaging_requests_appointment_idx ON public.imaging_requests (appointment_id) WHERE appointment_id IS NOT NULL;

-- As carehub_20270217, with the machine and the length. The earlier form (four arguments) is replaced: a caller that names
-- no machine books a time only, as before.
DROP FUNCTION IF EXISTS public.schedule_imaging(uuid, timestamptz, text, text);
CREATE OR REPLACE FUNCTION public.schedule_imaging(p_request_id uuid, p_scheduled_for timestamptz, p_location text DEFAULT NULL, p_note text DEFAULT NULL,
                                                   p_equipment_id uuid DEFAULT NULL, p_duration_minutes integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  r      public.imaging_requests%ROWTYPE;
  q      public.diagnostic_equipment%ROWTYPE;
  v_loc  text := nullif(btrim(coalesce(p_location, '')), '');
  v_nt   text := nullif(btrim(coalesce(p_note, '')), '');
  v_min  int;
  v_busy timestamptz;
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can schedule this examination.' USING ERRCODE = '42501';
  END IF;
  IF r.exam_status NOT IN ('requested', 'scheduled') THEN
    RAISE EXCEPTION 'This examination is % and cannot be scheduled.', r.exam_status USING ERRCODE = '22023';
  END IF;
  IF p_scheduled_for IS NULL THEN RAISE EXCEPTION 'Choose when the examination is booked.' USING ERRCODE = '22023'; END IF;
  IF p_scheduled_for < now() - interval '1 day' THEN RAISE EXCEPTION 'The booking cannot be more than a day in the past.' USING ERRCODE = '22023'; END IF;
  IF p_scheduled_for > now() + interval '400 days' THEN RAISE EXCEPTION 'Book examinations up to a year ahead.' USING ERRCODE = '22023'; END IF;
  v_min := coalesce(p_duration_minutes, (public.diagnostic_service_for(r.business_id, 'imaging', r.imaging_key, r.scan_type)).duration_minutes, 30);
  IF v_min NOT BETWEEN 5 AND 480 THEN RAISE EXCEPTION 'An examination lasts 5 to 480 minutes.' USING ERRCODE = '22023'; END IF;
  IF p_equipment_id IS NOT NULL THEN
    -- The row lock makes two people booking the same machine wait for each other.
    SELECT * INTO q FROM public.diagnostic_equipment WHERE id = p_equipment_id AND business_id = r.business_id AND kind = 'imaging' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Choose imaging equipment of this hospital.' USING ERRCODE = '22023'; END IF;
    IF q.status <> 'in_service' THEN RAISE EXCEPTION '% is not in service and cannot be booked.', q.name USING ERRCODE = '22023'; END IF;
    SELECT x.scheduled_for INTO v_busy FROM public.imaging_requests x
     WHERE x.equipment_id = q.id AND x.id <> r.id AND x.exam_status = 'scheduled'
       AND x.scheduled_for < p_scheduled_for + make_interval(mins => v_min)
       AND x.scheduled_for + make_interval(mins => coalesce(x.duration_minutes, 30)) > p_scheduled_for
     ORDER BY x.scheduled_for LIMIT 1;
    IF v_busy IS NOT NULL THEN
      RAISE EXCEPTION '% is already booked at %. Choose another time or machine.', q.name, public.hospital_report_time(v_busy) USING ERRCODE = '23505';
    END IF;
    v_loc := coalesce(v_loc, nullif(btrim(q.location), ''), q.name);
  END IF;
  IF length(coalesce(v_loc, '')) > 120 OR length(coalesce(v_nt, '')) > 500 THEN
    RAISE EXCEPTION 'Keep the room to 120 characters and the note to 500.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.imaging_requests
     SET scheduled_for = p_scheduled_for, scheduled_location = v_loc, schedule_note = v_nt, scheduled_by_name = public.diagnostic_actor_name(r.business_id),
         scheduled_at = now(), exam_status = 'scheduled', equipment_id = q.id, duration_minutes = v_min
   WHERE id = r.id;
  IF r.exam_status = 'scheduled' THEN
    PERFORM public.hospital_imaging_event(r.id, 'rescheduled',
      'From ' || public.hospital_report_time(r.scheduled_for) || ' to ' || public.hospital_report_time(p_scheduled_for), 'scheduled');
  END IF;
  RETURN jsonb_build_object('imaging_request_id', r.id, 'exam_status', 'scheduled', 'scheduled_for', p_scheduled_for, 'equipment_id', q.id, 'duration_minutes', v_min);
END $$;
REVOKE ALL ON FUNCTION public.schedule_imaging(uuid, timestamptz, text, text, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.schedule_imaging(uuid, timestamptz, text, text, uuid, integer) TO authenticated, service_role;

-- When a machine is taken on a day (times only: no patient, no scan).
CREATE OR REPLACE FUNCTION public.imaging_equipment_day(p_equipment_id uuid, p_day date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('request_id', x.id, 'starts_at', x.scheduled_for, 'minutes', coalesce(x.duration_minutes, 30)) ORDER BY x.scheduled_for)
    FROM public.imaging_requests x JOIN public.diagnostic_equipment q ON q.id = x.equipment_id
   WHERE q.id = p_equipment_id AND public.hospital_can(q.business_id, 'imaging') AND x.exam_status = 'scheduled'
     AND (x.scheduled_for AT TIME ZONE 'Africa/Lagos')::date = p_day), '[]'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.imaging_equipment_day(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.imaging_equipment_day(uuid, date) TO authenticated, service_role;

-- ── 2. The appointment behind a booking ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.imaging_booking_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE r public.imaging_requests%ROWTYPE;
BEGIN
  IF (NEW.status, NEW.starts_at, NEW.duration_minutes) IS NOT DISTINCT FROM (OLD.status, OLD.starts_at, OLD.duration_minutes) THEN RETURN NEW; END IF;
  SELECT * INTO r FROM public.imaging_requests WHERE appointment_id = OLD.id AND exam_status = 'scheduled';
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NEW.status = 'checked_in' AND OLD.status <> 'checked_in' THEN
    RAISE EXCEPTION 'This patient''s visit is already open. Mark them arrived; imaging does the rest.' USING ERRCODE = '22023';
  END IF;
  IF NEW.status = 'cancelled' OR (NEW.starts_at, NEW.duration_minutes) IS DISTINCT FROM (r.scheduled_for, r.duration_minutes) THEN
    RAISE EXCEPTION 'This is an imaging booking. Imaging moves or cancels it.' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.imaging_booking_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS imaging_booking_guard ON public.appointments;
CREATE TRIGGER imaging_booking_guard BEFORE UPDATE ON public.appointments FOR EACH ROW EXECUTE FUNCTION public.imaging_booking_guard();

CREATE OR REPLACE FUNCTION public.imaging_sync_appointment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE a public.appointments%ROWTYPE; c public.clients%ROWTYPE; v_id uuid; v_local timestamp; v_to text;
BEGIN
  IF (NEW.exam_status, NEW.scheduled_for, NEW.duration_minutes) IS NOT DISTINCT FROM (OLD.exam_status, OLD.scheduled_for, OLD.duration_minutes) THEN RETURN NULL; END IF;
  SELECT * INTO a FROM public.appointments WHERE id = NEW.appointment_id FOR UPDATE;
  IF NEW.exam_status = 'scheduled' THEN
    v_local := NEW.scheduled_for AT TIME ZONE 'Africa/Lagos';
    IF a.id IS NULL OR a.status NOT IN ('confirmed', 'arrived') THEN
      SELECT cl.* INTO c FROM public.clients cl JOIN public.encounters e ON e.client_id = cl.id WHERE e.id = NEW.patient_id;
      IF c.id IS NULL THEN RETURN NULL; END IF; -- a visit with no client record has no one to book for
      INSERT INTO public.appointments (business_id, client_id, client_name, phone, client_email, service, date, time, status, source, starts_at, duration_minutes,
                                       visit_type, encounter_id, booked_by_id, booked_by_name, booking_type)
      VALUES (NEW.business_id, c.id, c.full_name, c.phone, c.email, 'Imaging examination', to_char(v_local, 'YYYY-MM-DD'), to_char(v_local, 'HH24:MI'), 'confirmed',
              'imaging', NEW.scheduled_for, NEW.duration_minutes, 'outpatient', NEW.patient_id, auth.uid(), public.diagnostic_actor_name(NEW.business_id), 'hospital')
      RETURNING id INTO v_id;
      UPDATE public.imaging_requests SET appointment_id = v_id WHERE id = NEW.id;
      PERFORM public.hospital_appointment_event(v_id, 'booked', NULL, 'confirmed', NULL, NEW.scheduled_for, NULL, 'book');
      IF NEW.scheduled_for > now() THEN PERFORM public.hospital_comm_for_appointment(v_id, 'appointment_booked'); END IF;
    ELSIF (a.starts_at, a.duration_minutes) IS DISTINCT FROM (NEW.scheduled_for, NEW.duration_minutes) THEN
      UPDATE public.appointments SET starts_at = NEW.scheduled_for, duration_minutes = NEW.duration_minutes, date = to_char(v_local, 'YYYY-MM-DD'),
             time = to_char(v_local, 'HH24:MI'), reschedule_count = reschedule_count + 1, status = 'confirmed', arrived_at = NULL WHERE id = a.id;
      PERFORM public.hospital_appointment_event(a.id, 'rescheduled', a.status, 'confirmed', a.starts_at, NEW.scheduled_for, 'Moved in Imaging', 'reschedule');
      IF a.starts_at IS DISTINCT FROM NEW.scheduled_for THEN
        PERFORM public.hospital_comm_cancel_for_appointment(a.id, 'appointment moved');
        IF NEW.scheduled_for > now() THEN PERFORM public.hospital_comm_for_appointment(a.id, 'appointment_changed'); END IF;
      END IF;
    END IF;
  ELSIF a.id IS NOT NULL AND NEW.exam_status IN ('performed', 'cancelled') AND a.status NOT IN ('completed', 'cancelled') THEN
    v_to := CASE NEW.exam_status WHEN 'performed' THEN 'completed' ELSE 'cancelled' END;
    UPDATE public.appointments SET status = v_to, cancel_reason = CASE v_to WHEN 'cancelled' THEN 'Cancelled in Imaging' ELSE cancel_reason END,
           cancelled_at = CASE v_to WHEN 'cancelled' THEN now() ELSE cancelled_at END WHERE id = a.id;
    PERFORM public.hospital_appointment_event(a.id, v_to, a.status, v_to, a.starts_at, a.starts_at, NULL, CASE v_to WHEN 'cancelled' THEN 'cancel' ELSE 'edit' END);
    PERFORM public.hospital_comm_cancel_for_appointment(a.id, CASE v_to WHEN 'cancelled' THEN 'appointment cancelled' ELSE 'examination performed' END);
    IF v_to = 'cancelled' AND a.starts_at > now() THEN PERFORM public.hospital_comm_for_appointment(a.id, 'appointment_cancelled'); END IF;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.imaging_sync_appointment() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS zz_imaging_appointment ON public.imaging_requests;
CREATE TRIGGER zz_imaging_appointment AFTER UPDATE ON public.imaging_requests FOR EACH ROW EXECUTE FUNCTION public.imaging_sync_appointment();

-- ── 3. Files ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.imaging_files (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  imaging_request_id  uuid NOT NULL REFERENCES public.imaging_requests(id),
  patient_id          uuid NOT NULL REFERENCES public.encounters(id),
  storage_path        text NOT NULL UNIQUE,
  file_name           text NOT NULL CHECK (length(btrim(file_name)) BETWEEN 1 AND 200),
  content_type        text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'application/dicom')),
  size_bytes          bigint CHECK (size_bytes BETWEEN 1 AND 52428800),
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'removed')),
  uploaded_by_id      uuid NOT NULL,
  uploaded_by_name    text NOT NULL DEFAULT '',
  created_at          timestamptz NOT NULL DEFAULT now(),
  removed_at          timestamptz,
  removed_by_name     text,
  removed_reason      text CHECK (length(removed_reason) <= 500)
);
CREATE INDEX IF NOT EXISTS imaging_files_request_idx ON public.imaging_files (imaging_request_id, created_at);
CREATE INDEX IF NOT EXISTS imaging_files_patient_idx ON public.imaging_files (patient_id);
CREATE INDEX IF NOT EXISTS imaging_files_business_idx ON public.imaging_files (business_id);

CREATE TABLE IF NOT EXISTS public.imaging_file_access (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  file_id      uuid NOT NULL REFERENCES public.imaging_files(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL,
  user_name    text NOT NULL DEFAULT '',
  opened_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS imaging_file_access_file_idx ON public.imaging_file_access (file_id, user_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS imaging_file_access_business_idx ON public.imaging_file_access (business_id);

ALTER TABLE public.imaging_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imaging_file_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.imaging_files, public.imaging_file_access FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.imaging_files TO service_role;
GRANT SELECT, INSERT ON public.imaging_file_access TO service_role;
-- No policy: both tables are read only through the functions below.
DROP TRIGGER IF EXISTS diagnostic_history_guard ON public.imaging_file_access;
CREATE TRIGGER diagnostic_history_guard BEFORE UPDATE ON public.imaging_file_access FOR EACH ROW EXECUTE FUNCTION public.diagnostic_history_guard();

-- Step 1 of an upload: a path for this person, for this file.
CREATE OR REPLACE FUNCTION public.imaging_file_slot(p_request_id uuid, p_file_name text, p_content_type text, p_size bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE r public.imaging_requests%ROWTYPE; v_ext text; v_id uuid := gen_random_uuid(); v_path text;
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR auth.uid() IS NULL OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can add files.' USING ERRCODE = '42501';
  END IF;
  IF r.exam_status IN ('requested', 'scheduled', 'cancelled') THEN RAISE EXCEPTION 'Files are added once the examination has been performed.' USING ERRCODE = '22023'; END IF;
  v_ext := CASE p_content_type WHEN 'image/jpeg' THEN 'jpg' WHEN 'image/png' THEN 'png' WHEN 'image/webp' THEN 'webp' WHEN 'application/pdf' THEN 'pdf' WHEN 'application/dicom' THEN 'dcm' END;
  IF v_ext IS NULL THEN RAISE EXCEPTION 'Add a JPEG, PNG, WebP, PDF or DICOM file.' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_size, 0) NOT BETWEEN 1 AND 52428800 THEN RAISE EXCEPTION 'A file can be up to 50 MB.' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.imaging_files f WHERE f.imaging_request_id = r.id AND (f.status = 'ready' OR (f.status = 'pending' AND f.created_at > now() - interval '1 hour'))) >= 50 THEN
    RAISE EXCEPTION 'An examination can hold up to 50 files.' USING ERRCODE = '22023';
  END IF;
  v_path := r.business_id || '/' || r.id || '/' || v_id || '.' || v_ext;
  INSERT INTO public.imaging_files (id, business_id, imaging_request_id, patient_id, storage_path, file_name, content_type, uploaded_by_id, uploaded_by_name)
  VALUES (v_id, r.business_id, r.id, r.patient_id, v_path, coalesce(nullif(left(btrim(regexp_replace(coalesce(p_file_name, ''), '[[:cntrl:]/\\]', '_', 'g')), 200), ''), 'file.' || v_ext),
          p_content_type, auth.uid(), public.diagnostic_actor_name(r.business_id));
  RETURN jsonb_build_object('id', v_id, 'path', v_path);
END $$;
REVOKE ALL ON FUNCTION public.imaging_file_slot(uuid, text, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.imaging_file_slot(uuid, text, text, bigint) TO authenticated, service_role;

-- Step 3: the file is there; its size and type come from storage.
CREATE OR REPLACE FUNCTION public.imaging_file_finish(p_file_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE f public.imaging_files%ROWTYPE; v_meta jsonb; v_size bigint; v_type text;
BEGIN
  SELECT * INTO f FROM public.imaging_files WHERE id = p_file_id FOR UPDATE;
  IF NOT FOUND OR f.uploaded_by_id IS DISTINCT FROM auth.uid() OR NOT public.hospital_can(f.business_id, 'imaging') THEN
    RAISE EXCEPTION 'That file was not found.' USING ERRCODE = '42501';
  END IF;
  IF f.status <> 'pending' THEN RETURN jsonb_build_object('id', f.id, 'status', f.status); END IF;
  EXECUTE 'SELECT metadata FROM storage.objects WHERE bucket_id = $1 AND name = $2' INTO v_meta USING 'imaging-files', f.storage_path;
  v_size := (v_meta ->> 'size')::bigint; v_type := split_part(v_meta ->> 'mimetype', ';', 1);
  IF v_size IS NULL THEN RAISE EXCEPTION 'The file did not arrive. Please add it again.' USING ERRCODE = '22023'; END IF;
  IF v_type IS DISTINCT FROM f.content_type OR v_size NOT BETWEEN 1 AND 52428800 THEN RAISE EXCEPTION 'The file is not of the kind or size it was said to be.' USING ERRCODE = '22023'; END IF;
  UPDATE public.imaging_files SET status = 'ready', size_bytes = v_size WHERE id = f.id;
  PERFORM public.hospital_imaging_event(f.imaging_request_id, 'file_added', f.file_name);
  PERFORM public.hospital_audit(f.business_id, 'create', 'imaging_file', f.id::text, (SELECT e.client_id FROM public.encounters e WHERE e.id = f.patient_id),
                                jsonb_build_object('type', v_type, 'size', v_size));
  RETURN jsonb_build_object('id', f.id, 'status', 'ready');
END $$;
REVOKE ALL ON FUNCTION public.imaging_file_finish(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.imaging_file_finish(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.imaging_files_of(p_request_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'file_name', f.file_name, 'content_type', f.content_type, 'size_bytes', f.size_bytes, 'by', f.uploaded_by_name,
                                                       'created_at', f.created_at, 'removed_at', f.removed_at, 'removed_by', f.removed_by_name, 'removed_reason', f.removed_reason)
                                    ORDER BY f.created_at)
    FROM public.imaging_files f JOIN public.imaging_requests r ON r.id = f.imaging_request_id
   WHERE r.id = p_request_id AND f.status <> 'pending' AND public.hospital_can(r.business_id, 'doctor', 'imaging') AND public.hospital_visit_in_scope(r.patient_id)), '[]'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.imaging_files_of(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.imaging_files_of(uuid) TO authenticated, service_role;

-- Records the opening and lets this person's session sign a link for two minutes. A doctor sees files once the report is
-- released, as with the report itself.
CREATE OR REPLACE FUNCTION public.open_imaging_file(p_file_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE f public.imaging_files%ROWTYPE; r public.imaging_requests%ROWTYPE;
BEGIN
  SELECT * INTO f FROM public.imaging_files WHERE id = p_file_id AND status = 'ready';
  IF FOUND THEN SELECT * INTO r FROM public.imaging_requests WHERE id = f.imaging_request_id; END IF;
  IF f.id IS NULL OR auth.uid() IS NULL OR NOT public.hospital_visit_in_scope(f.patient_id)
     OR NOT (public.hospital_can(f.business_id, 'imaging') OR (public.hospital_can(f.business_id, 'doctor') AND r.released_entry_no IS NOT NULL)) THEN
    RAISE EXCEPTION 'You do not have access to this file.' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.imaging_file_access (business_id, file_id, user_id, user_name) VALUES (f.business_id, f.id, auth.uid(), public.diagnostic_actor_name(f.business_id));
  PERFORM public.hospital_audit(f.business_id, 'view', 'imaging_file', f.id::text, (SELECT e.client_id FROM public.encounters e WHERE e.id = f.patient_id), '{}'::jsonb);
  RETURN jsonb_build_object('path', f.storage_path, 'file_name', f.file_name, 'content_type', f.content_type);
END $$;
REVOKE ALL ON FUNCTION public.open_imaging_file(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_imaging_file(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.remove_imaging_file(p_file_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE f public.imaging_files%ROWTYPE; v_why text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  SELECT * INTO f FROM public.imaging_files WHERE id = p_file_id AND status = 'ready' FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(f.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(f.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can remove this file.' USING ERRCODE = '42501';
  END IF;
  IF v_why IS NULL OR length(v_why) > 500 THEN RAISE EXCEPTION 'Say why the file is removed (up to 500 characters).' USING ERRCODE = '22023'; END IF;
  UPDATE public.imaging_files SET status = 'removed', removed_at = now(), removed_by_name = public.diagnostic_actor_name(f.business_id), removed_reason = v_why WHERE id = f.id;
  PERFORM public.hospital_imaging_event(f.imaging_request_id, 'file_removed', f.file_name || ': ' || v_why);
  PERFORM public.hospital_audit(f.business_id, 'edit', 'imaging_file', f.id::text, (SELECT e.client_id FROM public.encounters e WHERE e.id = f.patient_id), jsonb_build_object('op', 'remove'));
END $$;
REVOKE ALL ON FUNCTION public.remove_imaging_file(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_imaging_file(uuid, text) TO authenticated, service_role;

-- The two storage rules.
CREATE OR REPLACE FUNCTION public._imaging_can_upload(p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (SELECT 1 FROM public.imaging_files f WHERE f.storage_path = p_name AND f.status = 'pending' AND f.uploaded_by_id = auth.uid()
                    AND f.created_at > now() - interval '1 hour' AND public.hospital_can(f.business_id, 'imaging'))
$$;
CREATE OR REPLACE FUNCTION public._imaging_can_read(p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (SELECT 1 FROM public.imaging_files f WHERE f.storage_path = p_name AND (
           (f.status = 'pending' AND f.uploaded_by_id = auth.uid())
        OR (f.status = 'ready' AND EXISTS (SELECT 1 FROM public.imaging_file_access x WHERE x.file_id = f.id AND x.user_id = auth.uid() AND x.opened_at > now() - interval '2 minutes'))))
$$;
REVOKE ALL ON FUNCTION public._imaging_can_upload(text), public._imaging_can_read(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._imaging_can_upload(text), public._imaging_can_read(text) TO authenticated, service_role;

DO $storage$
BEGIN
  IF to_regclass('storage.buckets') IS NULL OR to_regclass('storage.objects') IS NULL THEN
    RAISE NOTICE 'No storage schema: imaging-files bucket not created';
    RETURN;
  END IF;
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('imaging-files', 'imaging-files', false, 52428800, ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'application/dicom'])
  ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;
  EXECUTE 'DROP POLICY IF EXISTS "imaging files: upload to an issued path" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "imaging files: read just after opening" ON storage.objects';
  EXECUTE $p$CREATE POLICY "imaging files: upload to an issued path" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'imaging-files' AND public._imaging_can_upload(name))$p$;
  EXECUTE $p$CREATE POLICY "imaging files: read just after opening" ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'imaging-files' AND public._imaging_can_read(name))$p$;
  -- No UPDATE or DELETE policy: a file is never replaced or removed through the API.
END $storage$;

-- ── 4. Beside each examination in the worklist ──────────────────────────────
CREATE OR REPLACE FUNCTION public.diagnostic_imaging_extras(p_business_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN NOT public.hospital_can(p_business_id, 'imaging') THEN '{}'::jsonb ELSE
    (SELECT coalesce(jsonb_object_agg(i.id, jsonb_build_object(
        'reference', q.reference, 'referred_by', q.referred_by, 'referring_facility', q.referring_facility, 'referral_note', q.referral_note,
        'equipment_id', i.equipment_id, 'equipment', m.name, 'duration_minutes', i.duration_minutes,
        'default_minutes', (public.diagnostic_service_for(i.business_id, 'imaging', i.imaging_key, i.scan_type)).duration_minutes,
        'files', (SELECT count(*) FROM public.imaging_files f WHERE f.imaging_request_id = i.id AND f.status = 'ready'),
        'billing', coalesce((SELECT CASE WHEN c.status = 'unbilled' THEN 'unpaid' WHEN coalesce(s.balance, 0) > 0 THEN 'credit' ELSE 'paid' END
                               FROM public.diagnostic_charges c LEFT JOIN public.sales s ON s.id = c.sale_id
                              WHERE c.imaging_request_id = i.id AND c.status <> 'cancelled' ORDER BY c.created_at DESC LIMIT 1), 'none'))), '{}'::jsonb)
       FROM public.imaging_requests i LEFT JOIN public.diagnostic_requests q ON i.id = ANY (q.imaging_ids) LEFT JOIN public.diagnostic_equipment m ON m.id = i.equipment_id
      WHERE i.business_id = p_business_id AND public.hospital_visit_in_scope(i.patient_id)
        AND (i.exam_status NOT IN ('released', 'cancelled') OR i.created_at > now() - interval '30 days')) END
$$;
REVOKE ALL ON FUNCTION public.diagnostic_imaging_extras(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.diagnostic_imaging_extras(uuid) TO authenticated, service_role;

COMMIT;
