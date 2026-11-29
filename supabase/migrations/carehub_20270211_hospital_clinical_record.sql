-- ============================================================================
-- Hospital Model Phase 3: the clinical record. Signed consultations and signed
-- addenda; the patient's longitudinal record on the doctor's chart; views of
-- lab requests, scans and prescriptions audited; the clinical change trail
-- readable in Hospital Setup (docs/architecture/Hospital-Phase-3-Clinical-Record.md)
--
-- STATUS: APPLIED 2026-11-29 with owner approval (one transaction; sent with
--   whole-line comments and indentation removed, statements unchanged).
--   Pre-check: the three replaced functions equal carehub_20270209's (comments
--   and whitespace ignored); consultation_addenda and signed_* absent.
--   Live probe as the real QA hospital roles (rolled back):
--   - Signing: 5 completed consultations were backfilled as signed; a new
--     consultation recorded its signer (id and name).
--   - Addenda: the doctor's addendum was signed with their name, and editing
--     it was refused; the nurse's addendum was refused.
--   - Earlier visits: the doctor's chart returned the history.
--   - View audit: the lab's view was recorded.
--   - Change trail: the Owner read clinical changes; the doctor read none.
--   - Isolation: a pharmacy read no addenda.
--   No probe rows remain. Tested on PGlite
--   (apps/carefind/src/test/hospital/hospitalClinicalRecord.db.test.js).
--
-- PROBLEM
-- -------
-- * A consultation records the doctor's name but not who signed it (the
--   person) or when; a correction has nowhere to go (notes are rightly not
--   edited in place, Phase 0), so mistakes stay uncorrectable.
-- * The doctor sees only the current visit: no earlier diagnoses or outcomes
--   of the same patient (the longitudinal record, spec 7.2).
-- * Only the doctor's chart is audited as a view; opening a lab request, a scan
--   or a prescription is not.
-- * clinical_audit_log (every clinical insert/update since Phase 0) has no
--   screen.
--
-- FIX
-- ---
-- 1. consultations.signed_by_id / signed_by_name / signed_at, set by
--    complete_hospital_consultation from the session (pos_actor); existing
--    consultations: signed_at = created_at, signed_by_name = doctor_name.
--    Consultations stay insert-only (no UPDATE policy since Phase 0).
-- 2. consultation_addenda: a signed note on a consultation (1 to 4000
--    characters), written only through add_consultation_addendum by a doctor of
--    the hospital with the visit in scope; author from the session; never
--    changed or deleted (no UPDATE or DELETE privilege, guard trigger). Read by
--    doctors (as consultations). Consistency and clinical audit triggers.
-- 3. hospital_encounter_summary also returns, to doctors, `history`: every
--    encounter of the same client at this hospital within the doctor's unit
--    scope, newest first, with its signed consultations and their addenda.
-- 4. record_hospital_audit_event also accepts 'view' (detail key `record`:
--    lab_request, imaging_request or prescription), which the Lab, Imaging and
--    Rx Inbox screens record when a record is opened. App-recorded, so a direct
--    API read is not caught; the database-side view audit stays the chart.
-- 5. hospital_clinical_changes(business, limit): the latest clinical_audit_log
--    entries (table, action, who, when, which columns changed; never values),
--    for the Owner and platform admins (clinical_audit_can_read).
--
-- SECURITY IMPLICATIONS
-- No access widens. History is shown only to doctors, within their unit scope,
-- at the same hospital; addenda follow the consultation policy; the change
-- trail returns column names only, to whoever could already read
-- clinical_audit_log.
--
-- ROLLBACK
-- Re-run the three function definitions of carehub_20270209; DROP FUNCTION
-- add_consultation_addendum(uuid, text), hospital_clinical_changes(uuid, int);
-- keep consultation_addenda and the signed_* columns (clinical evidence).
-- ============================================================================

-- ── 1. Signed consultations ──────────────────────────────────────────────────

ALTER TABLE public.consultations ADD COLUMN IF NOT EXISTS signed_by_id uuid;
ALTER TABLE public.consultations ADD COLUMN IF NOT EXISTS signed_by_name text;
ALTER TABLE public.consultations ADD COLUMN IF NOT EXISTS signed_at timestamptz;
UPDATE public.consultations SET signed_at = created_at, signed_by_name = nullif(btrim(coalesce(doctor_name, '')), '')
 WHERE signed_at IS NULL AND status = 'completed';

-- ── 2. Addenda ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.consultation_addenda (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  consultation_id uuid NOT NULL REFERENCES public.consultations(id),
  patient_id      uuid NOT NULL REFERENCES public.encounters(id),
  business_id     uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  note            text NOT NULL CHECK (btrim(note) <> '' AND length(note) <= 4000),
  author_id       uuid,
  author_staff_id uuid,
  author_name     text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS consultation_addenda_consultation_idx ON public.consultation_addenda (consultation_id);
CREATE INDEX IF NOT EXISTS consultation_addenda_patient_idx ON public.consultation_addenda (patient_id);
ALTER TABLE public.consultation_addenda ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.consultation_addenda FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.consultation_addenda TO authenticated;
GRANT SELECT, INSERT ON public.consultation_addenda TO service_role;
DROP POLICY IF EXISTS "consultation_addenda: read" ON public.consultation_addenda;
CREATE POLICY "consultation_addenda: read" ON public.consultation_addenda FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());

CREATE OR REPLACE FUNCTION public.consultation_addenda_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RAISE EXCEPTION 'An addendum cannot be changed or deleted; add another one.' USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION public.consultation_addenda_immutable() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS consultation_addenda_immutable ON public.consultation_addenda;
CREATE TRIGGER consultation_addenda_immutable BEFORE UPDATE OR DELETE ON public.consultation_addenda
  FOR EACH ROW EXECUTE FUNCTION public.consultation_addenda_immutable();
DROP TRIGGER IF EXISTS hospital_row_matches_patient ON public.consultation_addenda;
CREATE TRIGGER hospital_row_matches_patient BEFORE INSERT ON public.consultation_addenda
  FOR EACH ROW EXECUTE FUNCTION public.hospital_row_matches_patient();
DROP TRIGGER IF EXISTS hospital_audit_row ON public.consultation_addenda;
CREATE TRIGGER hospital_audit_row AFTER INSERT ON public.consultation_addenda
  FOR EACH ROW EXECUTE FUNCTION public.hospital_audit_row();

CREATE OR REPLACE FUNCTION public.add_consultation_addendum(p_consultation_id uuid, p_note text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  c      public.consultations%ROWTYPE;
  v_name text;
  v_sid  uuid;
  v_id   uuid;
  v_note text := btrim(coalesce(p_note, ''));
BEGIN
  SELECT * INTO c FROM public.consultations WHERE id = p_consultation_id;
  IF NOT FOUND OR NOT public.hospital_can(c.business_id, 'doctor') OR NOT public.hospital_visit_in_scope(c.patient_id) THEN
    RAISE EXCEPTION 'Only a doctor of this hospital can add to this consultation.' USING ERRCODE = '42501';
  END IF;
  IF v_note = '' THEN
    RAISE EXCEPTION 'Enter the addendum.' USING ERRCODE = '22023';
  END IF;
  IF length(v_note) > 4000 THEN
    RAISE EXCEPTION 'Keep an addendum to 4000 characters; add another for more.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name, a.staff_id INTO v_name, v_sid FROM public.pos_actor(c.business_id) a LIMIT 1;
  INSERT INTO public.consultation_addenda (consultation_id, patient_id, business_id, note, author_id, author_staff_id, author_name)
  VALUES (c.id, c.patient_id, c.business_id, v_note, auth.uid(), v_sid, coalesce(v_name, 'Doctor'))
  RETURNING id INTO v_id;
  PERFORM public.hospital_audit(c.business_id, 'sign', 'consultation_addendum', v_id::text,
    (SELECT e.client_id FROM public.encounters e WHERE e.id = c.patient_id), '{}'::jsonb);
  RETURN jsonb_build_object('addendum_id', v_id, 'consultation_id', c.id, 'author_name', coalesce(v_name, 'Doctor'));
END;
$$;
REVOKE ALL ON FUNCTION public.add_consultation_addendum(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_consultation_addendum(uuid, text) TO authenticated, service_role;

-- ── 3 and 4. The consultation, the chart and the audit event (definitions of carehub_20270209, extended) ─

CREATE OR REPLACE FUNCTION public.complete_hospital_consultation(
  p_patient_id uuid, p_consultation jsonb, p_medicines jsonb, p_lab jsonb, p_imaging jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p             public.encounters%ROWTYPE;
  v_c           jsonb := coalesce(p_consultation, '{}'::jsonb);
  v_meds        jsonb := CASE WHEN jsonb_typeof(p_medicines) = 'array' THEN p_medicines ELSE '[]'::jsonb END;
  v_lab         jsonb := coalesce(p_lab, '{}'::jsonb);
  v_tests       jsonb;
  v_imaging     jsonb := CASE WHEN jsonb_typeof(p_imaging) = 'array' THEN p_imaging ELSE '[]'::jsonb END;
  v_disposition text := coalesce(nullif(btrim(v_c ->> 'disposition'), ''), 'Discharge');
  v_dx          text := nullif(btrim(coalesce(v_c ->> 'primary_diagnosis', '')), '');
  v_doctor      text;
  v_consult     uuid;
  v_rx          uuid;
  v_labreq      uuid;
  v_img_ids     uuid[] := '{}';
  v_img         jsonb;
  v_one         uuid;
  v_sent        text[] := '{}';
  v_status      text;
  v_signer      uuid;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'doctor') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'Only a doctor of this hospital can complete a consultation for this patient.' USING ERRCODE = '42501';
  END IF;
  IF p.status IS DISTINCT FROM 'at_doctor' THEN
    RAISE EXCEPTION 'This patient is not waiting for the doctor (%). Their consultation may already have been saved.', replace(coalesce(p.status, 'no status'), '_', ' ')
      USING ERRCODE = '22023';
  END IF;
  IF v_dx IS NULL THEN
    RAISE EXCEPTION 'Enter at least a primary diagnosis.' USING ERRCODE = '22023';
  END IF;
  IF v_disposition NOT IN ('Discharge', 'Admit', 'Refer to Specialist', 'Emergency Transfer') THEN
    RAISE EXCEPTION 'Unknown disposition: %', v_disposition USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_doctor FROM public.pos_actor(p.business_id) a LIMIT 1;
  v_doctor := coalesce(v_doctor, 'Doctor');
  SELECT a.staff_id INTO v_signer FROM public.pos_actor(p.business_id) a LIMIT 1;
  INSERT INTO public.consultations (patient_id, business_id, hpi, examination, primary_diagnosis, secondary_diagnosis, clinical_notes,
                                    disposition, referral_dest, referral_reason, ward, counselling, doctor_name, performed_by, status, signed_by_id, signed_by_name, signed_at)
  VALUES (p.id, p.business_id, coalesce(v_c ->> 'hpi', ''), coalesce(v_c ->> 'examination', ''), v_dx, coalesce(v_c ->> 'secondary_diagnosis', ''),
          coalesce(v_c ->> 'clinical_notes', ''), v_disposition, coalesce(v_c ->> 'referral_dest', ''), coalesce(v_c ->> 'referral_reason', ''),
          coalesce(v_c ->> 'ward', ''), coalesce(v_c ->> 'counselling', ''), v_doctor, v_doctor, 'completed', v_signer, v_doctor, now())
  RETURNING id INTO v_consult;
  IF jsonb_array_length(v_meds) > 0 THEN
    INSERT INTO public.prescriptions (patient_id, consultation_id, business_id, patient_name, doctor_name, medicines, notes, status)
    VALUES (p.id, v_consult, p.business_id, p.full_name, v_doctor, v_meds, coalesce(v_c ->> 'prescription_notes', ''), 'pending')
    RETURNING id INTO v_rx;
    v_sent := array_append(v_sent, 'pharmacy');
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('name', n)), '[]'::jsonb) INTO v_tests
    FROM (
      SELECT btrim(CASE WHEN jsonb_typeof(t) = 'object' THEN t ->> 'name' ELSE t #>> '{}' END) n
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_lab -> 'tests') = 'array' THEN v_lab -> 'tests' ELSE '[]'::jsonb END) t
    ) x
   WHERE n IS NOT NULL AND n <> '';
  IF jsonb_array_length(v_tests) > 0 THEN
    INSERT INTO public.lab_requests (patient_id, business_id, consultation_id, requested_by, requested_by_id, tests, priority, notes, status)
    VALUES (p.id, p.business_id, v_consult, v_doctor, auth.uid(), v_tests,
            CASE WHEN v_lab ->> 'priority' = 'urgent' THEN 'urgent' ELSE 'routine' END, coalesce(v_lab ->> 'notes', ''), 'pending')
    RETURNING id INTO v_labreq;
    v_sent := array_append(v_sent, 'lab');
  END IF;
  FOR v_img IN SELECT x FROM jsonb_array_elements(v_imaging) x LOOP
    IF nullif(btrim(coalesce(v_img ->> 'scan_type', '')), '') IS NOT NULL THEN
      INSERT INTO public.imaging_requests (patient_id, business_id, consultation_id, requested_by, scan_type, body_part, clinical_info, status)
      VALUES (p.id, p.business_id, v_consult, v_doctor, btrim(v_img ->> 'scan_type'), coalesce(v_img ->> 'body_part', ''),
              coalesce(nullif(btrim(coalesce(v_img ->> 'clinical_info', '')), ''), v_dx), 'pending')
      RETURNING id INTO v_one;
      v_img_ids := array_append(v_img_ids, v_one);
    END IF;
  END LOOP;
  IF cardinality(v_img_ids) > 0 THEN
    v_sent := array_append(v_sent, 'imaging');
  END IF;
  v_status := CASE
    WHEN v_disposition = 'Admit' THEN 'admitted'
    WHEN v_disposition = 'Refer to Specialist' THEN 'referred'
    WHEN v_disposition = 'Emergency Transfer' THEN 'transferred'
    WHEN 'lab' = ANY (v_sent) OR 'imaging' = ANY (v_sent) THEN 'at_lab'
    WHEN 'pharmacy' = ANY (v_sent) THEN 'at_pharmacy'
    ELSE 'discharged'
  END;
  UPDATE public.encounters SET status = v_status WHERE id = p.id;
  -- Every clinical role reads the thread: it says where the patient went, never the diagnosis (audit N5).
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (p.id, p.business_id, v_doctor, 'Doctor', 'Consultation',
          'Consultation complete.' || CASE WHEN cardinality(v_sent) > 0 THEN ' Sent to: ' || array_to_string(v_sent, ', ') || '.' ELSE '' END,
          'consultation');
  RETURN jsonb_build_object('consultation_id', v_consult, 'prescription_id', v_rx, 'lab_request_id', v_labreq,
                            'imaging_request_ids', to_jsonb(v_img_ids), 'sent', to_jsonb(v_sent), 'status', v_status);
END;
$$;
REVOKE ALL ON FUNCTION public.complete_hospital_consultation(uuid, jsonb, jsonb, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_hospital_consultation(uuid, jsonb, jsonb, jsonb, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_encounter_summary(p_patient_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p   public.encounters%ROWTYPE;
  c   public.clients%ROWTYPE;
  v_t jsonb;
  v_m jsonb;
  v_lab jsonb;
  v_img jsonb;
  v_hist jsonb;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'triage', 'doctor') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'You do not have access to this visit.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO c FROM public.clients WHERE id = p.client_id;
  SELECT to_jsonb(t) - 'business_id' INTO v_t FROM public.triage t WHERE t.patient_id = p.id ORDER BY t.created_at DESC LIMIT 1;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'sender_name', m.sender_name, 'sender_role', m.sender_role,
                                               'department', m.department, 'message', m.message, 'message_type', m.message_type,
                                               'created_at', m.created_at) ORDER BY m.created_at), '[]'::jsonb)
    INTO v_m FROM public.patient_messages m WHERE m.patient_id = p.id;
  -- Results are for the doctor (the lab_results / imaging policies give them to the doctor and the department, not to
  -- triage). Only https report links are returned.
  IF public.hospital_can(p.business_id, 'doctor') THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', l.id, 'tests', l.tests, 'priority', l.priority, 'status', l.status, 'requested_by', l.requested_by,
             'created_at', l.created_at,
             'result', (SELECT jsonb_build_object('results', r.results, 'summary', r.summary, 'performed_by', r.performed_by, 'created_at', r.created_at)
                          FROM public.lab_results r WHERE r.lab_request_id = l.id ORDER BY r.created_at LIMIT 1))
             ORDER BY l.created_at), '[]'::jsonb)
      INTO v_lab FROM public.lab_requests l WHERE l.patient_id = p.id;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', i.id, 'scan_type', i.scan_type, 'body_part', i.body_part, 'status', i.status, 'report', i.report,
             'report_url', CASE WHEN i.report_url ~* '^https://[^[:space:]]+$' THEN i.report_url ELSE '' END,
             'performed_by', i.performed_by, 'created_at', i.created_at)
             ORDER BY i.created_at), '[]'::jsonb)
      INTO v_img FROM public.imaging_requests i WHERE i.patient_id = p.id;
  END IF;
  -- The patient's record at this hospital (Phase 3): every encounter of the same client, newest first, with its signed
  -- consultations and their addenda. For doctors only, and only encounters within the doctor's unit scope.
  IF public.hospital_can(p.business_id, 'doctor') THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', e.id, 'reg_no', e.reg_no, 'status', e.status, 'department', e.department, 'created_at', e.created_at,
             'closed_at', e.closed_at, 'current', e.id = p.id,
             'consultations', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                  'id', c2.id, 'primary_diagnosis', c2.primary_diagnosis, 'secondary_diagnosis', c2.secondary_diagnosis,
                  'disposition', c2.disposition, 'doctor_name', c2.doctor_name, 'signed_by_name', c2.signed_by_name,
                  'signed_at', coalesce(c2.signed_at, c2.created_at), 'clinical_notes', c2.clinical_notes,
                  'addenda', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'note', a.note, 'author_name', a.author_name,
                                'created_at', a.created_at) ORDER BY a.created_at), '[]'::jsonb)
                                FROM public.consultation_addenda a WHERE a.consultation_id = c2.id))
                  ORDER BY c2.created_at), '[]'::jsonb) FROM public.consultations c2 WHERE c2.patient_id = e.id))
             ORDER BY e.created_at DESC), '[]'::jsonb)
      INTO v_hist FROM public.encounters e
     WHERE e.client_id = p.client_id AND e.business_id = p.business_id AND public.hospital_visit_in_scope(e.id);
  END IF;
  PERFORM public.hospital_audit(p.business_id, 'view', 'encounter', p.id::text, p.client_id, '{}'::jsonb);
  RETURN jsonb_build_object(
    'visit', jsonb_build_object('id', p.id, 'reg_no', p.reg_no, 'status', p.status, 'department', p.department, 'unit_id', p.unit_id,
                                'assigned_doctor', p.assigned_doctor, 'attending_staff_id', p.attending_staff_id, 'pay_status', p.pay_status, 'created_at', p.created_at, 'closed_at', p.closed_at),
    'patient', jsonb_build_object('client_id', c.id, 'full_name', c.full_name, 'phone', c.phone, 'date_of_birth', c.date_of_birth,
                                  'gender', c.gender, 'address', c.address, 'next_of_kin_name', c.next_of_kin_name,
                                  'next_of_kin_phone', c.next_of_kin_phone, 'insurance', c.insurance),
    'triage', v_t,
    'messages', v_m,
    'lab', v_lab,
    'imaging', v_img,
    'history', v_hist);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_encounter_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_encounter_summary(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.record_hospital_audit_event(p_patient_id uuid, p_event text, p_detail jsonb DEFAULT '{}'::jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p        public.encounters%ROWTYPE;
  v_detail jsonb := '{}'::jsonb;
  k        text;
BEGIN
  IF p_event NOT IN ('view', 'print', 'export', 'disclose') THEN
    RAISE EXCEPTION 'Only a view, a print, an export or a disclosure can be recorded this way.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging')
     OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'You do not have access to this visit.' USING ERRCODE = '42501';
  END IF;
  FOREACH k IN ARRAY ARRAY['format', 'recipient_kind', 'record'] LOOP
    IF jsonb_typeof(p_detail -> k) = 'string' AND (p_detail ->> k) ~ '^[a-z_]{1,30}$' THEN
      v_detail := v_detail || jsonb_build_object(k, p_detail ->> k);
    END IF;
  END LOOP;
  PERFORM public.hospital_audit(p.business_id, p_event, 'encounter', p.id::text, p.client_id, v_detail);
END;
$$;
REVOKE ALL ON FUNCTION public.record_hospital_audit_event(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_hospital_audit_event(uuid, text, jsonb) TO authenticated, service_role;

-- ── 5. The clinical change trail for the Owner ───────────────────────────────

CREATE OR REPLACE FUNCTION public.hospital_clinical_changes(p_business_id uuid, p_limit int DEFAULT 100)
RETURNS TABLE(id bigint, table_name text, action text, actor_name text, at timestamptz, changed_columns text[])
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT l.id, l.table_name, l.action, l.actor_name, l.at,
         CASE WHEN l.changed IS NULL THEN '{}'::text[] ELSE ARRAY(SELECT jsonb_object_keys(l.changed) ORDER BY 1) END
    FROM public.clinical_audit_log l
   WHERE public.clinical_audit_can_read(p_business_id) AND l.business_id = p_business_id
   ORDER BY l.at DESC, l.id DESC
   LIMIT greatest(1, least(coalesce(p_limit, 100), 500))
$$;
REVOKE ALL ON FUNCTION public.hospital_clinical_changes(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_clinical_changes(uuid, int) TO authenticated, service_role;
