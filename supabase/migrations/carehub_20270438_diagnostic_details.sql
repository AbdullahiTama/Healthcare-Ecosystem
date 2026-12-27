-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270438_diagnostic_details: what laboratory and imaging records did not hold yet
--
-- WHY
-- carehub_20270436 and 20270437 left out details the owner's brief asks for: descriptions, which machines do a scan, who does
-- it, arrival and start, the state of a referral, where and in what condition a sample was taken, files on a laboratory result
-- and on equipment, and a laboratory queue that is searched in the database.
--
-- WHAT
-- 1. Price list: description, and for a scan the machines that can do it (none chosen: any).
-- 2. Equipment: manufacturer, installation date, service provider, and documents.
-- 3. Samples: where collected; condition when received. Both are fixed once recorded, like the rest of a sample.
-- 4. Referrals: date, status, the facility a client was sent on to, a note, who and when.
-- 5. Imaging: the staff member booked, patient arrived, examination started. exam_status is unchanged: an examination in
--    progress is still 'scheduled' (or 'requested') with started_at set, so nothing that reads it needs to know.
-- 6. Files: imaging_files also holds files of a laboratory test and of equipment, with the same private bucket, upload path,
--    checks and record of each opening.
-- 7. diagnostic_lab_queue: the laboratory queue by step, filtered, counted and paged in the database.
--
-- DECISIONS
-- * A laboratory file is added before validation only, and a doctor sees it once the result it came with is released. A file
--   added during an amendment waits for that amendment's release.
-- * Rebooking clears arrival and start. Reception's arrival on the appointment counts for the examination, and the reverse.
-- * A staff member may have overlapping bookings (one person can run two machines); a machine may not.
-- * Sending a referral on, or declining it, is a record. It cancels nothing.
-- * Closed laboratory requests are listed for 90 days; the patient's record keeps them all.
--
-- SECURITY
-- * No new table. Every function is SECURITY DEFINER with a pinned search_path, checks the caller, and is not executable by anon.
-- * Narrower than before: a doctor's list of an examination's files is empty until the report is released (names could tell).
--
-- COMPATIBILITY
-- Existing calls keep working: new arguments have defaults, and a saved service or machine keeps the new fields when the
-- caller does not send them.
--
-- ROLLBACK
--   Restore the changed functions from 20270216, 20270217, 20270436 and 20270437 and drop those new here. Columns may stay.
--
-- STATUS: applied to production 2026-12-27, version 20261227134447. Requires carehub_20270437.
-- ─────────────────────────────────────────────────────────────────────────────
BEGIN;

DO $$ BEGIN
  IF to_regclass('public.imaging_files') IS NULL THEN RAISE EXCEPTION 'apply carehub_20270437_imaging_operations first'; END IF;
END $$;

-- ── 1. Columns ──────────────────────────────────────────────────────────────
ALTER TABLE public.diagnostic_services
  ADD COLUMN IF NOT EXISTS description text CHECK (length(description) <= 1000),
  ADD COLUMN IF NOT EXISTS equipment_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE public.diagnostic_equipment
  ADD COLUMN IF NOT EXISTS manufacturer text CHECK (length(manufacturer) <= 120),
  ADD COLUMN IF NOT EXISTS installed_on date,
  ADD COLUMN IF NOT EXISTS service_provider text CHECK (length(service_provider) <= 160);
ALTER TABLE public.lab_specimens
  ADD COLUMN IF NOT EXISTS collection_site text CHECK (length(collection_site) <= 120),
  ADD COLUMN IF NOT EXISTS received_condition text CHECK (length(received_condition) <= 120);
ALTER TABLE public.diagnostic_requests
  ADD COLUMN IF NOT EXISTS referred_on date,
  ADD COLUMN IF NOT EXISTS referral_status text CHECK (referral_status IN ('received', 'accepted', 'sent_on', 'declined', 'report_sent')),
  ADD COLUMN IF NOT EXISTS receiving_facility text CHECK (length(receiving_facility) <= 160),
  ADD COLUMN IF NOT EXISTS referral_status_note text CHECK (length(referral_status_note) <= 500),
  ADD COLUMN IF NOT EXISTS referral_status_at timestamptz,
  ADD COLUMN IF NOT EXISTS referral_status_by text;
ALTER TABLE public.imaging_requests
  ADD COLUMN IF NOT EXISTS assigned_staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS assigned_staff_name text,
  ADD COLUMN IF NOT EXISTS arrived_at timestamptz,
  ADD COLUMN IF NOT EXISTS started_at timestamptz,
  ADD COLUMN IF NOT EXISTS started_by_name text;
CREATE INDEX IF NOT EXISTS imaging_requests_assigned_idx ON public.imaging_requests (assigned_staff_id) WHERE assigned_staff_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS lab_requests_business_created_idx ON public.lab_requests (business_id, created_at DESC);

ALTER TABLE public.imaging_files ALTER COLUMN imaging_request_id DROP NOT NULL;
ALTER TABLE public.imaging_files ALTER COLUMN patient_id DROP NOT NULL;
ALTER TABLE public.imaging_files
  ADD COLUMN IF NOT EXISTS lab_order_item_id uuid REFERENCES public.lab_order_items(id),
  ADD COLUMN IF NOT EXISTS equipment_id uuid REFERENCES public.diagnostic_equipment(id);
ALTER TABLE public.imaging_files DROP CONSTRAINT IF EXISTS imaging_files_subject_check;
ALTER TABLE public.imaging_files ADD CONSTRAINT imaging_files_subject_check
  CHECK (num_nonnulls(imaging_request_id, lab_order_item_id, equipment_id) = 1 AND (equipment_id IS NOT NULL OR patient_id IS NOT NULL));
CREATE INDEX IF NOT EXISTS imaging_files_lab_idx ON public.imaging_files (lab_order_item_id) WHERE lab_order_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS imaging_files_equipment_idx ON public.imaging_files (equipment_id) WHERE equipment_id IS NOT NULL;
COMMENT ON TABLE public.imaging_files IS 'Private files of an examination, a laboratory test or a piece of equipment (carehub_20270437, 20270438).';

-- ── 2. Changes inside existing functions ────────────────────────────────────
-- Each fragment must be there exactly once, or nothing is changed. A new signature replaces the old one.
CREATE OR REPLACE FUNCTION pg_temp.carehub_20270438_patch(p_old text, p_new text, p_pairs text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v text; i int;
BEGIN
  IF p_new <> p_old AND to_regprocedure(p_new) IS NOT NULL THEN RETURN; END IF;
  v := pg_get_functiondef(p_old::regprocedure);
  IF position(p_pairs[2] IN v) > 0 THEN RETURN; END IF;
  FOR i IN 1 .. cardinality(p_pairs) / 2 LOOP
    IF length(v) - length(replace(v, p_pairs[2 * i - 1], '')) <> length(p_pairs[2 * i - 1]) THEN
      RAISE EXCEPTION 'carehub_20270438: % is not as expected (part %); nothing was changed', p_old, i;
    END IF;
    v := replace(v, p_pairs[2 * i - 1], p_pairs[2 * i]);
  END LOOP;
  IF p_new <> p_old THEN EXECUTE 'DROP FUNCTION ' || p_old; END IF;
  EXECUTE v;
END $$;

SELECT pg_temp.carehub_20270438_patch('public.save_diagnostic_service(uuid,jsonb)', 'public.save_diagnostic_service(uuid,jsonb)', ARRAY[
  $f$RETURNING s.* INTO r;$f$,
  $t$RETURNING s.* INTO r;
    -- Only machines of this business and kind are kept.
    UPDATE public.diagnostic_services s SET
        description = CASE WHEN d ? 'description' THEN nullif(btrim(d ->> 'description'), '') ELSE s.description END,
        equipment_ids = CASE WHEN jsonb_typeof(d -> 'equipment_ids') = 'array'
                             THEN ARRAY(SELECT q.id FROM public.diagnostic_equipment q WHERE q.business_id = p_business_id AND q.kind = s.kind AND (d -> 'equipment_ids') ? q.id::text ORDER BY q.name)
                             ELSE s.equipment_ids END
     WHERE s.id = r.id RETURNING s.* INTO r;$t$]);

SELECT pg_temp.carehub_20270438_patch('public.save_diagnostic_equipment(uuid,jsonb)', 'public.save_diagnostic_equipment(uuid,jsonb)', ARRAY[
  $f$notes = nullif(btrim(d ->> 'notes'), ''), updated_at = now()$f$,
  $t$notes = nullif(btrim(d ->> 'notes'), ''), updated_at = now(),
           manufacturer = CASE WHEN d ? 'manufacturer' THEN nullif(btrim(d ->> 'manufacturer'), '') ELSE manufacturer END,
           installed_on = CASE WHEN d ? 'installed_on' THEN nullif(d ->> 'installed_on', '')::date ELSE installed_on END,
           service_provider = CASE WHEN d ? 'service_provider' THEN nullif(btrim(d ->> 'service_provider'), '') ELSE service_provider END$t$]);

SELECT pg_temp.carehub_20270438_patch('public.lab_order_items_guard()', 'public.lab_order_items_guard()', ARRAY[
  $f$ARRAY['status', 'received_at',$f$, $t$ARRAY['status', 'received_condition', 'received_at',$t$]);

SELECT pg_temp.carehub_20270438_patch('public.collect_specimen(uuid[],text,timestamptz)', 'public.collect_specimen(uuid[],text,timestamptz,text)', ARRAY[
  $f$p_collected_at timestamp with time zone DEFAULT NULL::timestamp with time zone)$f$,
  $t$p_collected_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_site text DEFAULT NULL::text)$t$,
  $f$collected_by_id, collected_by_name)$f$, $t$collected_by_id, collected_by_name, collection_site)$t$,
  $f$auth.uid(), coalesce(v_by, ''))$f$, $t$auth.uid(), coalesce(v_by, ''), left(nullif(btrim(p_site), ''), 120))$t$]);
REVOKE ALL ON FUNCTION public.collect_specimen(uuid[], text, timestamptz, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collect_specimen(uuid[], text, timestamptz, text) TO authenticated, service_role;

SELECT pg_temp.carehub_20270438_patch('public.receive_specimen(uuid)', 'public.receive_specimen(uuid,text)', ARRAY[
  $f$(p_specimen_id uuid)$f$, $t$(p_specimen_id uuid, p_condition text DEFAULT NULL::text)$t$,
  $f$received_by_name = coalesce(v_by, '')$f$, $t$received_by_name = coalesce(v_by, ''), received_condition = left(nullif(btrim(p_condition), ''), 120)$t$]);
REVOKE ALL ON FUNCTION public.receive_specimen(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_specimen(uuid, text) TO authenticated, service_role;

-- A laboratory line says how many files it has: for a doctor, those of the released result.
SELECT pg_temp.carehub_20270438_patch('public.hospital_lab_item_json(uuid,boolean)', 'public.hospital_lab_item_json(uuid,boolean)', ARRAY[
  $f$'pending_amendment', i.released_entry_no IS NOT NULL AND i.status IN ('completed', 'validated'),$f$,
  $t$'pending_amendment', i.released_entry_no IS NOT NULL AND i.status IN ('completed', 'validated'),
           'files', (SELECT count(*) FROM public.imaging_files f WHERE f.lab_order_item_id = i.id AND f.status = 'ready' AND (NOT p_released_only OR f.created_at <= i.released_at)),$t$]);

-- The date a client was referred: a real date, not in the future. Internal.
CREATE OR REPLACE FUNCTION public.diagnostic_referral_date(p_date text)
RETURNS date LANGUAGE plpgsql STABLE SET search_path TO 'public', 'pg_temp' AS $$
DECLARE v date;
BEGIN
  BEGIN v := nullif(btrim(p_date), '')::date; EXCEPTION WHEN others THEN RAISE EXCEPTION 'Enter a valid referral date.' USING ERRCODE = '22023'; END;
  IF v > current_date + 1 THEN RAISE EXCEPTION 'The referral date cannot be in the future.' USING ERRCODE = '22023'; END IF;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.diagnostic_referral_date(text) FROM PUBLIC, anon, authenticated;
SELECT pg_temp.carehub_20270438_patch('public.create_diagnostic_request(uuid,uuid,jsonb,uuid[],jsonb)', 'public.create_diagnostic_request(uuid,uuid,jsonb,uuid[],jsonb)', ARRAY[
  $f$referring_facility, referral_note, created_by, created_by_name)$f$, $t$referring_facility, referral_note, created_by, created_by_name, referred_on)$t$,
  $f$auth.uid(), public.diagnostic_actor_name(p_business_id))$f$, $t$auth.uid(), public.diagnostic_actor_name(p_business_id), public.diagnostic_referral_date(d ->> 'referred_on'))$t$]);

-- ── 3. Referral status ──────────────────────────────────────────────────────
-- Null means received: nobody has acted on it yet.
CREATE OR REPLACE FUNCTION public.set_referral_status(p_request_id uuid, p_status text, p_facility text DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE q public.diagnostic_requests%ROWTYPE; v_fac text := nullif(btrim(p_facility), ''); v_note text := nullif(btrim(p_note), '');
BEGIN
  SELECT * INTO q FROM public.diagnostic_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(q.business_id, 'reception', 'lab', 'imaging') OR NOT public.hospital_visit_in_scope(q.patient_id) THEN
    RAISE EXCEPTION 'Only reception, the laboratory or imaging can update this referral.' USING ERRCODE = '42501';
  END IF;
  IF q.referred_by IS NULL AND q.referring_facility IS NULL THEN RAISE EXCEPTION 'This request was not referred.' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_status, '') NOT IN ('received', 'accepted', 'sent_on', 'declined', 'report_sent') THEN RAISE EXCEPTION 'Choose the referral''s status.' USING ERRCODE = '22023'; END IF;
  IF p_status = 'sent_on' AND v_fac IS NULL THEN RAISE EXCEPTION 'Enter the facility the client was sent to.' USING ERRCODE = '22023'; END IF;
  IF p_status = 'declined' AND v_note IS NULL THEN RAISE EXCEPTION 'Enter why the referral was declined.' USING ERRCODE = '22023'; END IF;
  IF length(v_fac) > 160 OR length(v_note) > 500 THEN RAISE EXCEPTION 'Keep the facility to 160 characters and the note to 500.' USING ERRCODE = '22023'; END IF;
  UPDATE public.diagnostic_requests SET referral_status = p_status, receiving_facility = CASE p_status WHEN 'sent_on' THEN v_fac END, referral_status_note = v_note,
         referral_status_at = now(), referral_status_by = public.diagnostic_actor_name(q.business_id) WHERE id = q.id;
  PERFORM public.hospital_audit(q.business_id, 'edit', 'diagnostic_request', q.id::text, (SELECT e.client_id FROM public.encounters e WHERE e.id = q.patient_id),
                                jsonb_build_object('op', 'referral', 'from', coalesce(q.referral_status, 'received'), 'to', p_status, 'facility', v_fac, 'note', v_note));
  RETURN public.diagnostic_referral(q.id);
END $$;
REVOKE ALL ON FUNCTION public.set_referral_status(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_referral_status(uuid, text, text, text) TO authenticated, service_role;

-- What the queues show of a request: its reference and referral. Internal.
CREATE OR REPLACE FUNCTION public.diagnostic_referral(p_request_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT jsonb_build_object('request_id', q.id, 'reference', q.reference, 'referred_by', q.referred_by, 'referring_facility', q.referring_facility, 'referral_note', q.referral_note,
           'referred_on', q.referred_on, 'referral_status', CASE WHEN q.referred_by IS NOT NULL OR q.referring_facility IS NOT NULL THEN coalesce(q.referral_status, 'received') END,
           'receiving_facility', q.receiving_facility, 'referral_status_note', q.referral_status_note, 'referral_status_at', q.referral_status_at, 'referral_status_by', q.referral_status_by)
    FROM public.diagnostic_requests q WHERE q.id = p_request_id
$$;
REVOKE ALL ON FUNCTION public.diagnostic_referral(uuid) FROM PUBLIC, anon, authenticated;

-- ── 4. Imaging: machine, person, arrival, start ─────────────────────────────
CREATE OR REPLACE FUNCTION public.imaging_staff(p_business_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN NOT public.hospital_can(p_business_id, 'imaging') THEN '[]'::jsonb ELSE
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.full_name, 'role', s.role) ORDER BY s.full_name), '[]'::jsonb)
       FROM public.staff s WHERE s.business_id = p_business_id AND s.status = 'active' AND 'imaging' = ANY (public.hospital_role_nav_of(p_business_id, s.email))) END
$$;
REVOKE ALL ON FUNCTION public.imaging_staff(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.imaging_staff(uuid) TO authenticated, service_role;

SELECT pg_temp.carehub_20270438_patch('public.schedule_imaging(uuid,timestamptz,text,text,uuid,integer)', 'public.schedule_imaging(uuid,timestamptz,text,text,uuid,integer,uuid)', ARRAY[
  $f$p_duration_minutes integer DEFAULT NULL::integer)$f$, $t$p_duration_minutes integer DEFAULT NULL::integer, p_staff_id uuid DEFAULT NULL::uuid)$t$,
  $f$  v_busy timestamptz;$f$, $t$  v_busy timestamptz;
  v_machines uuid[];
  v_staff text;$t$,
  $f$    -- The row lock makes$f$, $t$    v_machines := (public.diagnostic_service_for(r.business_id, 'imaging', r.imaging_key, r.scan_type)).equipment_ids;
    IF cardinality(v_machines) > 0 AND NOT p_equipment_id = ANY (v_machines) THEN
      RAISE EXCEPTION '% is done on: %. Choose one of these machines.', r.scan_type,
        (SELECT string_agg(m.name, ', ' ORDER BY m.name) FROM public.diagnostic_equipment m WHERE m.id = ANY (v_machines)) USING ERRCODE = '22023';
    END IF;
    -- The row lock makes$t$,
  $f$  UPDATE public.imaging_requests
     SET scheduled_for$f$, $t$  IF p_staff_id IS NOT NULL THEN
    SELECT s.full_name INTO v_staff FROM public.staff s WHERE s.id = p_staff_id AND s.business_id = r.business_id AND s.status = 'active'
       AND 'imaging' = ANY (public.hospital_role_nav_of(r.business_id, s.email));
    IF NOT FOUND THEN RAISE EXCEPTION 'Choose an active member of imaging.' USING ERRCODE = '22023'; END IF;
  END IF;
  UPDATE public.imaging_requests
     SET assigned_staff_id = p_staff_id, assigned_staff_name = v_staff, arrived_at = NULL, started_at = NULL, started_by_name = NULL, scheduled_for$t$]);
REVOKE ALL ON FUNCTION public.schedule_imaging(uuid, timestamptz, text, text, uuid, integer, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.schedule_imaging(uuid, timestamptz, text, text, uuid, integer, uuid) TO authenticated, service_role;

-- p_step: 'arrived' or 'started' (which also means arrived). Repeating a step changes nothing. Reception's arrival is read
-- from the appointment, never copied here: that write would lock the two rows in the opposite order.
CREATE OR REPLACE FUNCTION public.imaging_progress(p_request_id uuid, p_step text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE r public.imaging_requests%ROWTYPE; a public.appointments%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can update this examination.' USING ERRCODE = '42501';
  END IF;
  IF coalesce(p_step, '') NOT IN ('arrived', 'started') THEN RAISE EXCEPTION 'Choose arrived or started.' USING ERRCODE = '22023'; END IF;
  IF r.exam_status NOT IN ('requested', 'scheduled') THEN RAISE EXCEPTION 'This examination is % and cannot be started.', r.exam_status USING ERRCODE = '22023'; END IF;
  IF p_step = 'started' AND r.exam_status = 'requested' AND coalesce((public.hospital_imaging_lifecycle(r.business_id) ->> 'require_scheduling')::boolean, false) THEN
    RAISE EXCEPTION 'Schedule this examination before starting it.' USING ERRCODE = '22023';
  END IF;
  IF r.exam_status = 'scheduled' AND (r.scheduled_for AT TIME ZONE 'Africa/Lagos')::date > (now() AT TIME ZONE 'Africa/Lagos')::date THEN
    RAISE EXCEPTION 'This examination is booked for a later day. Rebook it first.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO a FROM public.appointments WHERE id = r.appointment_id FOR UPDATE;
  IF coalesce(r.arrived_at, a.arrived_at) IS NULL THEN
    UPDATE public.imaging_requests SET arrived_at = now() WHERE id = r.id;
    PERFORM public.hospital_imaging_event(r.id, 'patient_arrived');
    IF a.status = 'confirmed' THEN
      UPDATE public.appointments SET status = 'arrived', arrived_at = now() WHERE id = a.id;
      PERFORM public.hospital_appointment_event(a.id, 'arrived', 'confirmed', 'arrived', a.starts_at, a.starts_at, NULL, 'arrive');
      PERFORM public.hospital_comm_cancel_for_appointment(a.id, 'patient arrived');
    END IF;
  END IF;
  IF p_step = 'started' AND r.started_at IS NULL THEN
    UPDATE public.imaging_requests SET started_at = now(), started_by_name = public.diagnostic_actor_name(r.business_id) WHERE id = r.id;
    PERFORM public.hospital_imaging_event(r.id, 'examination_started');
  END IF;
  RETURN (SELECT jsonb_build_object('imaging_request_id', x.id, 'arrived_at', coalesce(x.arrived_at, a.arrived_at), 'started_at', x.started_at) FROM public.imaging_requests x WHERE x.id = r.id);
END $$;
REVOKE ALL ON FUNCTION public.imaging_progress(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.imaging_progress(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.diagnostic_imaging_extras(p_business_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN NOT public.hospital_can(p_business_id, 'imaging') THEN '{}'::jsonb ELSE
    (SELECT coalesce(jsonb_object_agg(i.id, coalesce(public.diagnostic_referral(q.id), '{}'::jsonb) || jsonb_build_object(
        'equipment_id', i.equipment_id, 'equipment', m.name, 'duration_minutes', i.duration_minutes,
        'default_minutes', s.duration_minutes, 'machine_ids', coalesce(to_jsonb(s.equipment_ids), '[]'::jsonb),
        'staff_id', i.assigned_staff_id, 'staff_name', i.assigned_staff_name, 'arrived_at', coalesce(i.arrived_at, p.arrived_at), 'started_at', i.started_at, 'started_by', i.started_by_name,
        'files', (SELECT count(*) FROM public.imaging_files f WHERE f.imaging_request_id = i.id AND f.status = 'ready'),
        'billing', coalesce((SELECT CASE WHEN c.status = 'unbilled' THEN 'unpaid' WHEN coalesce(x.balance, 0) > 0 THEN 'credit' ELSE 'paid' END
                               FROM public.diagnostic_charges c LEFT JOIN public.sales x ON x.id = c.sale_id
                              WHERE c.imaging_request_id = i.id AND c.status <> 'cancelled' ORDER BY c.created_at DESC LIMIT 1), 'none'))), '{}'::jsonb)
       FROM public.imaging_requests i LEFT JOIN public.diagnostic_requests q ON i.id = ANY (q.imaging_ids) LEFT JOIN public.diagnostic_equipment m ON m.id = i.equipment_id
       LEFT JOIN public.appointments p ON p.id = i.appointment_id
       LEFT JOIN LATERAL public.diagnostic_service_for(i.business_id, 'imaging', i.imaging_key, i.scan_type) s ON true
      WHERE i.business_id = p_business_id AND public.hospital_visit_in_scope(i.patient_id)
        AND (i.exam_status NOT IN ('released', 'cancelled') OR i.created_at > now() - interval '30 days')) END
$$;
REVOKE ALL ON FUNCTION public.diagnostic_imaging_extras(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.diagnostic_imaging_extras(uuid) TO authenticated, service_role;

-- ── 5. Files of an examination, a laboratory test or equipment ──────────────
-- What the caller may do with one subject's files. keeps: its own staff, who add, see all and remove. shown_until: a doctor
-- sees files added up to then. refusal: why nothing can be added now. Internal.
CREATE OR REPLACE FUNCTION public.diagnostic_file_subject(p_kind text, p_id uuid)
RETURNS TABLE (business_id uuid, patient_id uuid, keeps boolean, shown_until timestamptz, refusal text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT r.business_id, r.patient_id, public.hospital_can(r.business_id, 'imaging') AND public.hospital_visit_in_scope(r.patient_id),
         CASE WHEN r.released_entry_no IS NOT NULL AND public.hospital_can(r.business_id, 'doctor') AND public.hospital_visit_in_scope(r.patient_id) THEN 'infinity'::timestamptz END,
         CASE WHEN r.exam_status IN ('requested', 'scheduled', 'cancelled') THEN 'Files are added once the examination has been performed.' END
    FROM public.imaging_requests r WHERE p_kind = 'imaging' AND r.id = p_id
  UNION ALL
  SELECT i.business_id, i.patient_id, public.hospital_can(i.business_id, 'lab') AND public.hospital_visit_in_scope(i.patient_id),
         CASE WHEN i.released_entry_no IS NOT NULL AND public.hospital_can(i.business_id, 'doctor') AND public.hospital_visit_in_scope(i.patient_id) THEN i.released_at END,
         CASE WHEN i.status = 'cancelled' THEN 'This test was cancelled.'
              WHEN i.status IN ('validated', 'released', 'reviewed') THEN 'Files are added before the result is validated. Change or amend the result first.' END
    FROM public.lab_order_items i WHERE p_kind = 'lab' AND i.id = p_id
  UNION ALL
  SELECT q.business_id, NULL, public.hospital_can(q.business_id, q.kind) OR coalesce(public.hospital_can_configure(q.business_id), false), NULL, NULL
    FROM public.diagnostic_equipment q WHERE p_kind = 'equipment' AND q.id = p_id
$$;
REVOKE ALL ON FUNCTION public.diagnostic_file_subject(text, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.diagnostic_file_kind(f public.imaging_files)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN f.imaging_request_id IS NOT NULL THEN 'imaging' WHEN f.lab_order_item_id IS NOT NULL THEN 'lab' ELSE 'equipment' END
$$;
REVOKE ALL ON FUNCTION public.diagnostic_file_kind(public.imaging_files) FROM PUBLIC, anon, authenticated;

-- Puts an entry on the examination's or the order's trail, and in the audit. Internal.
CREATE OR REPLACE FUNCTION public.diagnostic_file_note(f public.imaging_files, p_event text, p_note text, p_audit text, p_detail jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_event IS NOT NULL AND f.imaging_request_id IS NOT NULL THEN
    PERFORM public.hospital_imaging_event(f.imaging_request_id, p_event, p_note);
  ELSIF p_event IS NOT NULL AND f.lab_order_item_id IS NOT NULL THEN
    PERFORM public.hospital_lab_event((SELECT i.lab_request_id FROM public.lab_order_items i WHERE i.id = f.lab_order_item_id), f.lab_order_item_id, NULL, p_event, p_note);
  END IF;
  PERFORM public.hospital_audit(f.business_id, p_audit, public.diagnostic_file_kind(f) || '_file', f.id::text, (SELECT e.client_id FROM public.encounters e WHERE e.id = f.patient_id), p_detail);
END $$;
REVOKE ALL ON FUNCTION public.diagnostic_file_note(public.imaging_files, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;

-- Step 1 of an upload: a path for this person, for this file.
CREATE OR REPLACE FUNCTION public.diagnostic_file_slot(p_kind text, p_id uuid, p_file_name text, p_content_type text, p_size bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE s record; v_ext text; v_id uuid := gen_random_uuid(); v_path text;
BEGIN
  -- One upload at a time per subject, so the limit of files holds.
  PERFORM pg_advisory_xact_lock(hashtextextended('diagnostic_file:' || p_id::text, 0));
  SELECT * INTO s FROM public.diagnostic_file_subject(p_kind, p_id);
  IF NOT FOUND OR auth.uid() IS NULL OR NOT coalesce(s.keeps, false) THEN
    RAISE EXCEPTION '%', CASE p_kind WHEN 'lab' THEN 'Only the laboratory of this hospital can add files.' WHEN 'imaging' THEN 'Only imaging at this hospital can add files.'
                                     ELSE 'Only the staff of this service can add files.' END USING ERRCODE = '42501';
  END IF;
  IF s.refusal IS NOT NULL THEN RAISE EXCEPTION '%', s.refusal USING ERRCODE = '22023'; END IF;
  v_ext := CASE p_content_type WHEN 'image/jpeg' THEN 'jpg' WHEN 'image/png' THEN 'png' WHEN 'image/webp' THEN 'webp' WHEN 'application/pdf' THEN 'pdf' WHEN 'application/dicom' THEN 'dcm' END;
  IF v_ext IS NULL THEN RAISE EXCEPTION 'Add a JPEG, PNG, WebP, PDF or DICOM file.' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_size, 0) NOT BETWEEN 1 AND 52428800 THEN RAISE EXCEPTION 'A file can be up to 50 MB.' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.imaging_files f WHERE p_id IN (f.imaging_request_id, f.lab_order_item_id, f.equipment_id)
        AND (f.status = 'ready' OR (f.status = 'pending' AND f.created_at > now() - interval '1 hour'))) >= 50 THEN
    RAISE EXCEPTION 'Up to 50 files can be kept here.' USING ERRCODE = '22023';
  END IF;
  v_path := s.business_id || '/' || p_id || '/' || v_id || '.' || v_ext;
  INSERT INTO public.imaging_files (id, business_id, imaging_request_id, lab_order_item_id, equipment_id, patient_id, storage_path, file_name, content_type, uploaded_by_id, uploaded_by_name)
  VALUES (v_id, s.business_id, CASE p_kind WHEN 'imaging' THEN p_id END, CASE p_kind WHEN 'lab' THEN p_id END, CASE p_kind WHEN 'equipment' THEN p_id END, s.patient_id, v_path,
          coalesce(nullif(left(btrim(regexp_replace(coalesce(p_file_name, ''), '[[:cntrl:]/\\]', '_', 'g')), 200), ''), 'file.' || v_ext),
          p_content_type, auth.uid(), public.diagnostic_actor_name(s.business_id));
  RETURN jsonb_build_object('id', v_id, 'path', v_path);
END $$;
REVOKE ALL ON FUNCTION public.diagnostic_file_slot(text, uuid, text, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.diagnostic_file_slot(text, uuid, text, text, bigint) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.diagnostic_files_of(p_kind text, p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'file_name', f.file_name, 'content_type', f.content_type, 'size_bytes', f.size_bytes, 'by', f.uploaded_by_name,
                                                       'created_at', f.created_at, 'removed_at', f.removed_at, 'removed_by', f.removed_by_name, 'removed_reason', f.removed_reason)
                                    ORDER BY f.created_at)
    FROM public.diagnostic_file_subject(p_kind, p_id) s JOIN public.imaging_files f ON p_id IN (f.imaging_request_id, f.lab_order_item_id, f.equipment_id)
   WHERE f.status <> 'pending' AND (s.keeps OR (f.status = 'ready' AND f.created_at <= s.shown_until))), '[]'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.diagnostic_files_of(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.diagnostic_files_of(text, uuid) TO authenticated, service_role;

-- The names of carehub_20270437, which the screens still use for examinations.
CREATE OR REPLACE FUNCTION public.imaging_file_slot(p_request_id uuid, p_file_name text, p_content_type text, p_size bigint)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT public.diagnostic_file_slot('imaging', p_request_id, p_file_name, p_content_type, p_size)
$$;
CREATE OR REPLACE FUNCTION public.imaging_files_of(p_request_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT public.diagnostic_files_of('imaging', p_request_id)
$$;

-- Step 3: the file is there; its size and type come from storage.
CREATE OR REPLACE FUNCTION public.imaging_file_finish(p_file_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE f public.imaging_files%ROWTYPE; s record; v_meta jsonb; v_size bigint; v_type text;
BEGIN
  SELECT * INTO f FROM public.imaging_files WHERE id = p_file_id FOR UPDATE;
  -- A result cannot be validated between this check and the file becoming visible.
  PERFORM 1 FROM public.lab_order_items i WHERE i.id = f.lab_order_item_id FOR UPDATE;
  SELECT * INTO f FROM public.imaging_files WHERE id = p_file_id;
  IF FOUND THEN SELECT * INTO s FROM public.diagnostic_file_subject(public.diagnostic_file_kind(f), coalesce(f.imaging_request_id, f.lab_order_item_id, f.equipment_id)); END IF;
  IF f.id IS NULL OR f.uploaded_by_id IS DISTINCT FROM auth.uid() OR NOT coalesce(s.keeps, false) THEN
    RAISE EXCEPTION 'That file was not found.' USING ERRCODE = '42501';
  END IF;
  IF f.status <> 'pending' THEN RETURN jsonb_build_object('id', f.id, 'status', f.status); END IF;
  IF s.refusal IS NOT NULL THEN RAISE EXCEPTION '%', s.refusal USING ERRCODE = '22023'; END IF;
  EXECUTE 'SELECT metadata FROM storage.objects WHERE bucket_id = $1 AND name = $2' INTO v_meta USING 'imaging-files', f.storage_path;
  v_size := (v_meta ->> 'size')::bigint; v_type := split_part(v_meta ->> 'mimetype', ';', 1);
  IF v_size IS NULL THEN RAISE EXCEPTION 'The file did not arrive. Please add it again.' USING ERRCODE = '22023'; END IF;
  IF v_type IS DISTINCT FROM f.content_type OR v_size NOT BETWEEN 1 AND 52428800 THEN RAISE EXCEPTION 'The file is not of the kind or size it was said to be.' USING ERRCODE = '22023'; END IF;
  UPDATE public.imaging_files SET status = 'ready', size_bytes = v_size WHERE id = f.id;
  PERFORM public.diagnostic_file_note(f, 'file_added', f.file_name, 'create', jsonb_build_object('type', v_type, 'size', v_size));
  RETURN jsonb_build_object('id', f.id, 'status', 'ready');
END $$;

-- Records the opening and lets this person's session sign a link for two minutes.
CREATE OR REPLACE FUNCTION public.open_imaging_file(p_file_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE f public.imaging_files%ROWTYPE; s record;
BEGIN
  SELECT * INTO f FROM public.imaging_files WHERE id = p_file_id AND status = 'ready';
  IF FOUND THEN SELECT * INTO s FROM public.diagnostic_file_subject(public.diagnostic_file_kind(f), coalesce(f.imaging_request_id, f.lab_order_item_id, f.equipment_id)); END IF;
  IF f.id IS NULL OR auth.uid() IS NULL OR NOT (coalesce(s.keeps, false) OR coalesce(f.created_at <= s.shown_until, false)) THEN
    RAISE EXCEPTION 'You do not have access to this file.' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.imaging_file_access (business_id, file_id, user_id, user_name) VALUES (f.business_id, f.id, auth.uid(), public.diagnostic_actor_name(f.business_id));
  PERFORM public.diagnostic_file_note(f, NULL, NULL, 'view', '{}'::jsonb);
  RETURN jsonb_build_object('path', f.storage_path, 'file_name', f.file_name, 'content_type', f.content_type);
END $$;

CREATE OR REPLACE FUNCTION public.remove_imaging_file(p_file_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE f public.imaging_files%ROWTYPE; s record; v_why text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  SELECT * INTO f FROM public.imaging_files WHERE id = p_file_id AND status = 'ready' FOR UPDATE;
  IF FOUND THEN SELECT * INTO s FROM public.diagnostic_file_subject(public.diagnostic_file_kind(f), coalesce(f.imaging_request_id, f.lab_order_item_id, f.equipment_id)); END IF;
  IF f.id IS NULL OR NOT coalesce(s.keeps, false) THEN
    RAISE EXCEPTION 'Only the staff of this service can remove this file.' USING ERRCODE = '42501';
  END IF;
  IF v_why IS NULL OR length(v_why) > 500 THEN RAISE EXCEPTION 'Say why the file is removed (up to 500 characters).' USING ERRCODE = '22023'; END IF;
  UPDATE public.imaging_files SET status = 'removed', removed_at = now(), removed_by_name = public.diagnostic_actor_name(f.business_id), removed_reason = v_why WHERE id = f.id;
  PERFORM public.diagnostic_file_note(f, 'file_removed', f.file_name || ': ' || v_why, 'edit', jsonb_build_object('op', 'remove'));
END $$;

CREATE OR REPLACE FUNCTION public._imaging_can_upload(p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (SELECT 1 FROM public.imaging_files f
                   CROSS JOIN LATERAL public.diagnostic_file_subject(public.diagnostic_file_kind(f), coalesce(f.imaging_request_id, f.lab_order_item_id, f.equipment_id)) s
                  WHERE f.storage_path = p_name AND f.status = 'pending' AND f.uploaded_by_id = auth.uid() AND f.created_at > now() - interval '1 hour' AND s.keeps)
$$;
DO $$
DECLARE fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['imaging_file_slot(uuid,text,text,bigint)', 'imaging_files_of(uuid)', 'imaging_file_finish(uuid)', 'open_imaging_file(uuid)',
                            'remove_imaging_file(uuid,text)', '_imaging_can_upload(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', fn);
  END LOOP;
END $$;

-- ── 6. The laboratory queue ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.diagnostic_lab_billing(p_request_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN count(*) = 0 THEN 'none' WHEN bool_or(c.status = 'unbilled') THEN CASE WHEN bool_or(c.status = 'billed') THEN 'part' ELSE 'unpaid' END
              WHEN bool_or(coalesce(s.balance, 0) > 0) THEN 'credit' ELSE 'paid' END
    FROM public.diagnostic_charges c JOIN public.lab_order_items i ON i.id = c.lab_order_item_id LEFT JOIN public.sales s ON s.id = c.sale_id
   WHERE i.lab_request_id = p_request_id AND c.status <> 'cancelled'
$$;
REVOKE ALL ON FUNCTION public.diagnostic_lab_billing(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.diagnostic_lab_extra(p_request_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT coalesce((SELECT public.diagnostic_referral(q.id) FROM public.diagnostic_requests q WHERE q.lab_request_id = p_request_id LIMIT 1), '{}'::jsonb) || jsonb_build_object(
    'accessions', (SELECT coalesce(jsonb_agg(s.accession_no ORDER BY s.created_at), '[]'::jsonb) FROM public.lab_specimens s WHERE s.lab_request_id = p_request_id),
    'due_at', (SELECT min(i.created_at + make_interval(hours => (public.diagnostic_service_for(i.business_id, 'lab', i.test_key, i.test_name)).turnaround_hours))
                 FROM public.lab_order_items i WHERE i.lab_request_id = p_request_id AND i.status NOT IN ('released', 'reviewed', 'cancelled')),
    'billing', public.diagnostic_lab_billing(p_request_id))
$$;
REVOKE ALL ON FUNCTION public.diagnostic_lab_extra(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.diagnostic_lab_extras(p_business_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN NOT public.hospital_can(p_business_id, 'lab') THEN '{}'::jsonb ELSE
    (SELECT coalesce(jsonb_object_agg(l.id, public.diagnostic_lab_extra(l.id)), '{}'::jsonb) FROM public.lab_requests l
      WHERE l.business_id = p_business_id AND public.hospital_visit_in_scope(l.patient_id) AND (l.status = 'pending' OR l.created_at > now() - interval '30 days')) END
$$;
REVOKE ALL ON FUNCTION public.diagnostic_lab_extras(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.diagnostic_lab_extras(uuid) TO authenticated, service_role;

-- One step of the queue (p_view; null: every step), narrowed by text (name, visit, reference, sample number, test),
-- priority and payment, a page at a time. counts: every step, before narrowing. rejected: a sample was rejected and a new one
-- is awaited. done and cancelled: the last 90 days, newest first. p_limit null: every row.
CREATE OR REPLACE FUNCTION public.diagnostic_lab_queue(p_business_id uuid, p_view text DEFAULT 'pending', p_text text DEFAULT NULL, p_priority text DEFAULT NULL,
                                                       p_billing text DEFAULT NULL, p_limit integer DEFAULT 25, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH found AS MATERIALIZED (
    SELECT l.id, l.priority, l.created_at, e.full_name, e.reg_no, v.tests,
           array_remove(ARRAY[CASE WHEN v.pending THEN 'pending' END,
                              CASE WHEN v.pending AND EXISTS (SELECT 1 FROM public.lab_specimens s WHERE s.lab_request_id = l.id AND s.status = 'rejected') THEN 'rejected' END,
                              CASE WHEN v.specimens THEN 'specimens' END, CASE WHEN v.processing THEN 'processing' END, CASE WHEN v.validation THEN 'validation' END,
                              CASE WHEN v.release THEN 'release' END, CASE WHEN v.cancelled THEN 'cancelled' WHEN v.closed THEN 'done' END], NULL) AS views
      FROM public.lab_requests l JOIN public.encounters e ON e.id = l.patient_id
      CROSS JOIN LATERAL (
        SELECT string_agg(i.test_name, ' ') AS tests, bool_or(i.status IN ('requested', 'accepted')) AS pending, bool_or(i.status = 'collected' AND s.status = 'collected') AS specimens,
               bool_or(i.status = 'processing' OR (i.status = 'collected' AND s.status = 'received')) AS processing, bool_or(i.status = 'completed') AS validation,
               bool_or(i.status = 'validated') AS release, coalesce(bool_and(i.status IN ('released', 'reviewed', 'cancelled')), true) AS closed, bool_and(i.status = 'cancelled') AS cancelled
          FROM public.lab_order_items i LEFT JOIN public.lab_specimens s ON s.id = i.specimen_id WHERE i.lab_request_id = l.id) v
     WHERE l.business_id = p_business_id AND public.hospital_can(p_business_id, 'lab') AND public.hospital_visit_in_scope(l.patient_id)
       AND (l.created_at > now() - interval '90 days'
            OR l.id IN (SELECT i.lab_request_id FROM public.lab_order_items i WHERE i.business_id = p_business_id AND i.status NOT IN ('released', 'reviewed', 'cancelled')))
  ), matched AS MATERIALIZED (
    SELECT f.* FROM found f
     WHERE (p_view IS NULL OR p_view = ANY (f.views)) AND (nullif(p_priority, '') IS NULL OR f.priority = p_priority)
       AND (nullif(p_billing, '') IS NULL OR public.diagnostic_lab_billing(f.id) = p_billing)
       AND (nullif(btrim(p_text), '') IS NULL OR position(lower(btrim(p_text)) IN lower(concat_ws(' ', f.full_name, f.reg_no, f.tests,
              (SELECT string_agg(q.reference, ' ') FROM public.diagnostic_requests q WHERE q.lab_request_id = f.id),
              (SELECT string_agg(s.accession_no, ' ') FROM public.lab_specimens s WHERE s.lab_request_id = f.id)))) > 0)
  ), page AS (
    SELECT m.id, row_number() OVER (ORDER BY (p_view IN ('done', 'cancelled')) IS NOT TRUE AND m.priority = 'urgent' DESC,
                                             CASE WHEN p_view IN ('done', 'cancelled') THEN m.created_at END DESC, m.created_at, m.id) AS n FROM matched m
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM matched),
    'counts', (SELECT coalesce(jsonb_object_agg(c.k, c.n), '{}'::jsonb) FROM (SELECT x.k, count(*) AS n FROM found f CROSS JOIN LATERAL unnest(f.views) x(k) GROUP BY x.k) c),
    'charges', public.hospital_can(p_business_id, 'lab') AND EXISTS (SELECT 1 FROM public.diagnostic_charges c WHERE c.business_id = p_business_id AND c.kind = 'lab'),
    'rows', (SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id', l.id, 'patient_id', l.patient_id, 'patient_name', e.full_name, 'reg_no', e.reg_no, 'priority', l.priority, 'notes', l.notes, 'status', l.status,
               'requested_by', l.requested_by, 'department', l.requesting_department, 'created_at', l.created_at, 'extra', public.diagnostic_lab_extra(l.id),
               'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.test_name, 'status', i.status, 'critical', i.critical,
                                   'catalogued', i.catalogue_version_id IS NOT NULL, 'version', i.result_version,
                                   'specimen_status', (SELECT s.status FROM public.lab_specimens s WHERE s.id = i.specimen_id)) ORDER BY i.line_no), '[]'::jsonb)
                           FROM public.lab_order_items i WHERE i.lab_request_id = l.id)) ORDER BY p.n), '[]'::jsonb)
               FROM (SELECT * FROM page ORDER BY n OFFSET greatest(coalesce(p_offset, 0), 0) LIMIT CASE WHEN p_limit IS NOT NULL THEN greatest(p_limit, 1) END) p
               JOIN public.lab_requests l ON l.id = p.id JOIN public.encounters e ON e.id = l.patient_id))
$$;
REVOKE ALL ON FUNCTION public.diagnostic_lab_queue(uuid, text, text, text, text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.diagnostic_lab_queue(uuid, text, text, text, text, integer, integer) TO authenticated, service_role;

DROP FUNCTION pg_temp.carehub_20270438_patch(text, text, text[]);
COMMIT;
