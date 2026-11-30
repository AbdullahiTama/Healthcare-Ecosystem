-- ============================================================================
-- Hospital Model: patient and encounter foundation. Safe patient matching and
-- controlled duplicate resolution on the one patient identity (clients); a
-- typed encounter (type, responsible service, source, referral, follow-up of,
-- routing history); the central clinical record (patient allergies, signed
-- clinical documents with amendments); the patient timeline
-- (docs/architecture/Hospital-Patient-and-Encounter-Foundation.md)
--
-- STATUS: APPLIED 2026-11-30 as versions 20261130091917 (part 1, through
--   hospital_resolve_duplicate) and 20261130092144 (part 2), statements
--   unchanged (whole-line comments removed). Pre-check: register_hospital_visit
--   and patients_from_client matched the committed definitions (normalized md5);
--   clients.date_of_birth is text; time zone UTC; new tables absent. After: all
--   18 function bodies match this file; the 12 live visits read outpatient/walk_in.
--   Live probe (rolled back) as the QA hospital's real roles: search and exact
--   duplicate found; emergency referral registered (responsible service
--   emergency); referral without source refused; routing recorded; reception
--   merge refused; nurse allergy with author and role; doctor signed a note,
--   edit refused (function, API, database owner), correction without reason
--   refused, with reason kept, original intact; reception timeline only
--   encounter/routing, no documents or allergies; pharmacist no documents, sees
--   allergy, cannot write; another hospital's owner refused (timeline, search,
--   documents, allergies, routing); anon refused. No probe rows left.
--   Tested on PGlite (apps/carefind/src/test/hospital/hospitalPatientRecord.db.test.js).
--
-- FIX
-- ---
-- 1. Patient matching. hospital_find_possible_duplicates(business, name, dob,
--    phone, exclude): other patients of the same hospital with the same phone
--    digits (exact), the same normalised name and date of birth, the same name
--    and the same last seven phone digits, or the same date of birth and the
--    same last seven phone digits; each with its reasons. Nothing is merged
--    automatically. patient_identity_reviews records each decision:
--    'distinct' (reception or the Owner; the pair is no longer suggested) or
--    'merged' (the Owner only, through hospital_resolve_duplicate): the other
--    record's visits and allergies move to the kept record and the other client
--    is marked merged_into_client_id. A merge is refused when the other record
--    is also used outside the hospital (sales, debts, appointments, consultation
--    forms, requests, links) or has an open visit. The moved visit ids are kept on
--    the review for a manual reversal. clients.merged_into_client_id cannot be set
--    through the API.
-- 2. Encounters gain encounter_type (outpatient, emergency, specialist,
--    follow_up; inpatient is allowed for the inpatient module, not offered at
--    registration), responsible_service (kept by the database from the type),
--    source (walk_in, appointment, referral, follow_up, transfer_in),
--    referral_source, previous_encounter_id (required for a follow-up; same
--    patient and hospital). Existing visits: outpatient, walk_in.
--    register_hospital_visit takes them (unchanged signature).
-- 3. route_hospital_encounter(visit, unit, attending, reason): moves an open
--    visit to another department or clinician (reception, triage, doctor or the
--    Owner; unit scope), recorded in encounter_routes (from/to, who, why, when).
-- 4. patient_allergies: substance, reaction, severity (FHIR reaction severity:
--    mild, moderate, severe), criticality (FHIR: low, high, unable_to_assess),
--    status (active, inactive, entered_in_error), on the patient (client) with
--    the visit it was recorded in. Recorded by triage or the doctor
--    (record_patient_allergy); status changes need a reason
--    (set_patient_allergy_status); never deleted. Read by the clinical modules
--    (triage, doctor, pharmacy, lab, imaging), not by reception.
-- 5. clinical_documents: a note on a visit (clinical_note, nursing_note,
--    progress_note, procedure_note, referral_note) with author, role, times;
--    draft (editable by its author) then signed (signed_by, signed_at). Signed
--    title and body cannot change for anyone. clinical_document_amendments:
--    addendum or correction (a correction needs a reason) by a doctor or triage,
--    author and time kept; the original stays as signed. Written only through
--    functions. Read by doctor and triage modules.
-- 6. hospital_patient_timeline(client): typed events of the patient at this
--    hospital, each kind shown only to the modules that may read its records;
--    written to the audit trail as a view. hospital_patient_encounters(client):
--    the patient's visits with type, source, unit, attending, times, routes.
--    hospital_patient_search(business, text): patients by name, phone or
--    registration number with their last visit.
--
-- SECURITY IMPLICATIONS
-- No access widens: every new read is limited to the hospital's clinical staff
-- (hospital_can) within the unit scope, each record kind to the modules that
-- already read it; merges are Owner-only and refused when unsafe. New tables
-- have RLS, no anon access, no client writes (functions only).
--
-- ROLLBACK
-- Re-run register_hospital_visit (carehub_20270209) and patients_from_client
-- (carehub_20270125); DROP the new functions; keep the new tables and columns
-- (clinical evidence).
-- ============================================================================

-- ── 1. Encounter fields ───────────────────────────────────────────────────────

ALTER TABLE public.encounters ADD COLUMN IF NOT EXISTS encounter_type text NOT NULL DEFAULT 'outpatient';
ALTER TABLE public.encounters ADD COLUMN IF NOT EXISTS responsible_service text NOT NULL DEFAULT 'outpatient';
ALTER TABLE public.encounters ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'walk_in';
ALTER TABLE public.encounters ADD COLUMN IF NOT EXISTS referral_source text;
ALTER TABLE public.encounters ADD COLUMN IF NOT EXISTS previous_encounter_id uuid REFERENCES public.encounters(id);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'encounters_encounter_type_check') THEN
    ALTER TABLE public.encounters ADD CONSTRAINT encounters_encounter_type_check
      CHECK (encounter_type IN ('outpatient', 'emergency', 'specialist', 'follow_up', 'inpatient'));
    ALTER TABLE public.encounters ADD CONSTRAINT encounters_source_check
      CHECK (source IN ('walk_in', 'appointment', 'referral', 'follow_up', 'transfer_in'));
    ALTER TABLE public.encounters ADD CONSTRAINT encounters_responsible_service_check
      CHECK (responsible_service IN ('outpatient', 'emergency', 'inpatient'));
    ALTER TABLE public.encounters ADD CONSTRAINT encounters_referral_source_length CHECK (referral_source IS NULL OR length(referral_source) <= 200);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_encounters_client_created ON public.encounters (client_id, created_at DESC);

-- The responsible service follows the encounter type; a follow-up's earlier visit is the same patient's, at the same
-- hospital. (Runs after the Phase 0/1 triggers by name.)
CREATE OR REPLACE FUNCTION public.zz_encounters_type_rules()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  NEW.responsible_service := CASE NEW.encounter_type WHEN 'emergency' THEN 'emergency' WHEN 'inpatient' THEN 'inpatient' ELSE 'outpatient' END;
  IF NEW.previous_encounter_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.previous_encounter_id IS DISTINCT FROM OLD.previous_encounter_id) THEN
    IF NEW.previous_encounter_id = NEW.id OR NOT EXISTS (SELECT 1 FROM public.encounters e
          WHERE e.id = NEW.previous_encounter_id AND e.client_id = NEW.client_id AND e.business_id = NEW.business_id) THEN
      RAISE EXCEPTION 'That earlier visit is not this patient''s.' USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.zz_encounters_type_rules() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS zz_encounters_type_rules ON public.encounters;
CREATE TRIGGER zz_encounters_type_rules BEFORE INSERT OR UPDATE ON public.encounters
  FOR EACH ROW EXECUTE FUNCTION public.zz_encounters_type_rules();

-- ── 2. Routing history ────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.encounter_routes (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id         uuid NOT NULL REFERENCES public.encounters(id),
  business_id        uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  from_unit_id       uuid,
  to_unit_id         uuid,
  from_attending_id  uuid,
  to_attending_id    uuid,
  from_department    text,
  to_department      text,
  reason             text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 500),
  routed_by          uuid,
  routed_by_name     text,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS encounter_routes_patient_idx ON public.encounter_routes (patient_id);
ALTER TABLE public.encounter_routes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.encounter_routes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.encounter_routes TO authenticated;
GRANT SELECT, INSERT ON public.encounter_routes TO service_role;
DROP POLICY IF EXISTS "encounter_routes: read" ON public.encounter_routes;
CREATE POLICY "encounter_routes: read" ON public.encounter_routes FOR SELECT
  USING ((public.hospital_can(business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());

CREATE OR REPLACE FUNCTION public.route_hospital_encounter(p_patient_id uuid, p_unit_id uuid, p_attending_staff_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p        public.encounters%ROWTYPE;
  v_name   text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_dept   text;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id FOR UPDATE;
  IF NOT FOUND OR NOT (public.hospital_can(p.business_id, 'reception', 'triage', 'doctor') OR coalesce(public.is_business_owner(p.business_id), false))
     OR NOT public.hospital_member(p.business_id) OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'Only reception, triage or a doctor of this hospital can route this visit.' USING ERRCODE = '42501';
  END IF;
  IF p.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'This visit is closed; register a new visit instead.' USING ERRCODE = '22023';
  END IF;
  IF v_reason = '' THEN
    RAISE EXCEPTION 'Enter the reason for routing the visit.' USING ERRCODE = '22023';
  END IF;
  IF p_unit_id IS NULL AND p_attending_staff_id IS NULL THEN
    RAISE EXCEPTION 'Choose a department or a clinician to route the visit to.' USING ERRCODE = '22023';
  END IF;
  IF p_unit_id IS NOT NULL THEN
    SELECT u.name INTO v_dept FROM public.hospital_units u
     WHERE u.id = p_unit_id AND u.business_id = p.business_id AND u.active AND u.kind IN ('department', 'unit', 'ward', 'service_point');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Choose an active department or service point of this hospital.' USING ERRCODE = '22023';
    END IF;
  END IF;
  SELECT a.staff_name INTO v_name FROM public.pos_actor(p.business_id) a LIMIT 1;
  INSERT INTO public.encounter_routes (patient_id, business_id, from_unit_id, to_unit_id, from_attending_id, to_attending_id,
                                       from_department, to_department, reason, routed_by, routed_by_name)
  VALUES (p.id, p.business_id, p.unit_id, coalesce(p_unit_id, p.unit_id), p.attending_staff_id, coalesce(p_attending_staff_id, p.attending_staff_id),
          p.department, coalesce(v_dept, p.department), v_reason, auth.uid(), v_name);
  UPDATE public.encounters
     SET unit_id = coalesce(p_unit_id, unit_id), department = coalesce(v_dept, department),
         attending_staff_id = coalesce(p_attending_staff_id, attending_staff_id)
   WHERE id = p.id;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (p.id, p.business_id, coalesce(v_name, ''), 'Staff', 'Routing',
          'Visit routed' || CASE WHEN v_dept IS NOT NULL THEN ' to ' || v_dept ELSE '' END || '.', 'routing');
  RETURN (SELECT jsonb_build_object('patient_id', e.id, 'unit_id', e.unit_id, 'department', e.department,
                                    'attending_staff_id', e.attending_staff_id, 'assigned_doctor', e.assigned_doctor)
            FROM public.encounters e WHERE e.id = p.id);
END;
$$;
REVOKE ALL ON FUNCTION public.route_hospital_encounter(uuid, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.route_hospital_encounter(uuid, uuid, uuid, text) TO authenticated, service_role;

-- ── 3. Registration (definition of carehub_20270209, extended) and the merge exception on the client link ─

CREATE OR REPLACE FUNCTION public.register_hospital_visit(p_business_id uuid, p_client_id uuid, p_client jsonb, p_visit jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_client  jsonb := coalesce(p_client, '{}'::jsonb);
  v_visit   jsonb := coalesce(p_visit, '{}'::jsonb);
  v_id      uuid := p_client_id;
  v_open    text;
  v_reg     text;
  v_patient uuid;
  v_unit    uuid;
  v_dept    text;
  v_att     uuid;
  v_type    text := coalesce(nullif(btrim(coalesce(p_visit ->> 'encounter_type', '')), ''), 'outpatient');
  v_source  text := coalesce(nullif(btrim(coalesce(p_visit ->> 'source', '')), ''), 'walk_in');
  v_prev    uuid;
  k         text;
BEGIN
  IF NOT public.hospital_can(p_business_id, 'reception') THEN
    RAISE EXCEPTION 'Only reception can register a patient.' USING ERRCODE = '42501';
  END IF;
  IF v_client ? 'full_name' AND nullif(btrim(v_client ->> 'full_name'), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the patient''s full name.' USING ERRCODE = '22023';
  END IF;
  IF v_client ? 'phone' AND regexp_replace(coalesce(v_client ->> 'phone', ''), '[^0-9]', '', 'g') !~ '^[0-9]{7,15}$' THEN
    RAISE EXCEPTION 'Enter a phone number of 7 to 15 digits.' USING ERRCODE = '22023';
  END IF;
  v_dept := nullif(btrim(coalesce(v_visit ->> 'department', '')), '');
  IF nullif(btrim(coalesce(v_visit ->> 'unit_id', '')), '') IS NOT NULL THEN
    BEGIN
      v_unit := (v_visit ->> 'unit_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Choose an active department or service point of this hospital.' USING ERRCODE = '22023';
    END;
    SELECT u.name INTO v_dept FROM public.hospital_units u
     WHERE u.id = v_unit AND u.business_id = p_business_id AND u.active AND u.kind IN ('department', 'unit', 'ward', 'service_point');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Choose an active department or service point of this hospital.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF v_type NOT IN ('outpatient', 'emergency', 'specialist', 'follow_up') THEN
    RAISE EXCEPTION 'Choose the kind of visit: outpatient, emergency, specialist or follow-up.' USING ERRCODE = '22023';
  END IF;
  IF v_source NOT IN ('walk_in', 'appointment', 'referral', 'follow_up', 'transfer_in') THEN
    RAISE EXCEPTION 'Choose how the patient arrived.' USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(v_visit ->> 'previous_encounter_id', '')), '') IS NOT NULL THEN
    BEGIN
      v_prev := (v_visit ->> 'previous_encounter_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'That earlier visit is not this patient''s.' USING ERRCODE = '22023';
    END;
  END IF;
  IF v_source = 'referral' AND nullif(btrim(coalesce(v_visit ->> 'referral_source', '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter who referred the patient.' USING ERRCODE = '22023';
  END IF;
  IF v_type = 'follow_up' AND v_prev IS NULL THEN
    RAISE EXCEPTION 'A follow-up visit names the earlier visit it follows.' USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(v_visit ->> 'attending_staff_id', '')), '') IS NOT NULL THEN
    BEGIN
      v_att := (v_visit ->> 'attending_staff_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Choose a clinician of this hospital.' USING ERRCODE = '22023';
    END;
  END IF;
  BEGIN
    IF v_id IS NULL THEN
      IF nullif(btrim(coalesce(v_client ->> 'full_name', '')), '') IS NULL OR nullif(btrim(coalesce(v_client ->> 'phone', '')), '') IS NULL THEN
        RAISE EXCEPTION 'Enter the patient''s full name and phone number.' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.clients (business_id, full_name, phone, date_of_birth, gender, address, email, next_of_kin_name, next_of_kin_phone, insurance)
      VALUES (p_business_id, btrim(v_client ->> 'full_name'), btrim(v_client ->> 'phone'),
              nullif(btrim(coalesce(v_client ->> 'date_of_birth', '')), ''), nullif(btrim(coalesce(v_client ->> 'gender', '')), ''),
              nullif(btrim(coalesce(v_client ->> 'address', '')), ''), nullif(btrim(coalesce(v_client ->> 'email', '')), ''),
              nullif(btrim(coalesce(v_client ->> 'next_of_kin_name', '')), ''), nullif(btrim(coalesce(v_client ->> 'next_of_kin_phone', '')), ''),
              nullif(btrim(coalesce(v_client ->> 'insurance', '')), ''))
      RETURNING id INTO v_id;
    ELSE
      PERFORM 1 FROM public.clients c WHERE c.id = v_id AND c.business_id = p_business_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'That client is not a client of this business.' USING ERRCODE = '42501';
      END IF;
      IF EXISTS (SELECT 1 FROM public.clients c WHERE c.id = v_id AND c.merged_into_client_id IS NOT NULL) THEN
        RAISE EXCEPTION 'This record was merged into another patient record; register the visit on that record.' USING ERRCODE = '22023';
      END IF;
      FOREACH k IN ARRAY ARRAY['full_name', 'phone', 'date_of_birth', 'gender', 'address', 'email', 'next_of_kin_name', 'next_of_kin_phone', 'insurance'] LOOP
        IF v_client ? k THEN
          EXECUTE format('UPDATE public.clients SET %I = $1 WHERE id = $2', k)
            USING CASE WHEN k IN ('full_name', 'phone') THEN btrim(v_client ->> k) ELSE nullif(btrim(coalesce(v_client ->> k, '')), '') END, v_id;
        END IF;
      END LOOP;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Another patient of this business already has that phone number. Search for them and register the visit on their record.'
      USING ERRCODE = '23505';
  END;
  IF v_prev IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.encounters e WHERE e.id = v_prev AND e.client_id = v_id AND e.business_id = p_business_id) THEN
    RAISE EXCEPTION 'That earlier visit is not this patient''s.' USING ERRCODE = '22023';
  END IF;
  SELECT p.status INTO v_open FROM public.encounters p
   WHERE p.client_id = v_id AND p.status IN ('at_reception', 'at_triage', 'at_doctor', 'at_lab', 'at_pharmacy', 'admitted')
   LIMIT 1;
  IF v_open IS NOT NULL THEN
    RAISE EXCEPTION 'This patient already has an open visit (%). Find them in the queue instead of registering again.', replace(v_open, '_', ' ')
      USING ERRCODE = '23505';
  END IF;
  v_reg := nullif(btrim(coalesce(v_visit ->> 'reg_no', '')), '');
  IF v_reg IS NULL THEN
    v_reg := 'REG-' || to_char(now(), 'YYMMDD') || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 5));
  END IF;
  BEGIN
    INSERT INTO public.encounters (business_id, client_id, reg_no, full_name, department, unit_id, attending_staff_id, encounter_type, source, referral_source, previous_encounter_id, assigned_doctor, pay_status, status)
    VALUES (p_business_id, v_id, v_reg, '', v_dept, v_unit, v_att, v_type, v_source, nullif(btrim(coalesce(v_visit ->> 'referral_source', '')), ''), v_prev,
            nullif(btrim(coalesce(v_visit ->> 'assigned_doctor', '')), ''), coalesce(nullif(btrim(v_visit ->> 'pay_status'), ''), 'Pending'), 'at_triage')
    RETURNING id INTO v_patient;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'That registration number is already in use. Clear it to have one made, or enter another.' USING ERRCODE = '23505';
  END;
  RETURN jsonb_build_object('patient_id', v_patient, 'client_id', v_id, 'reg_no', v_reg, 'status', 'at_triage', 'unit_id', v_unit, 'attending_staff_id', v_att, 'encounter_type', v_type, 'source', v_source);
END;
$$;
REVOKE ALL ON FUNCTION public.register_hospital_visit(uuid, uuid, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_hospital_visit(uuid, uuid, jsonb, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.patients_from_client()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  c public.clients%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' AND NEW.client_id IS NULL THEN
    NEW.client_id := public.hospital_client_for(NEW.business_id, NEW.full_name, NEW.phone, NEW.date_of_birth, NEW.gender,
                                                NEW.address, NEW.next_of_kin, NEW.next_of_kin_phone, NEW.insurance);
  END IF;
  -- A visit moves to another client only inside hospital_resolve_duplicate (a SECURITY DEFINER function, which sets
  -- carehub.identity_merge for its own transaction); never from the API.
  IF TG_OP = 'UPDATE' AND NEW.client_id IS DISTINCT FROM OLD.client_id
     AND NOT (current_user NOT IN ('authenticated', 'anon') AND current_setting('carehub.identity_merge', true) = 'on') THEN
    RAISE EXCEPTION 'A hospital visit cannot be moved to another patient.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO c FROM public.clients WHERE id = NEW.client_id;
  IF NOT FOUND OR c.business_id IS DISTINCT FROM NEW.business_id THEN
    RAISE EXCEPTION 'That client is not a client of this business.' USING ERRCODE = '42501';
  END IF;

  NEW.full_name         := c.full_name;
  NEW.phone             := c.phone;
  NEW.date_of_birth     := c.date_of_birth;
  NEW.gender            := c.gender;
  NEW.address           := c.address;
  NEW.next_of_kin       := c.next_of_kin_name;
  NEW.next_of_kin_phone := c.next_of_kin_phone;
  NEW.insurance         := c.insurance;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.patients_from_client() FROM PUBLIC, anon, authenticated;


-- ── 4. Patient matching and duplicate resolution ─────────────────────────────

ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS merged_into_client_id uuid REFERENCES public.clients(id);

-- merged_into_client_id is set only by hospital_resolve_duplicate.
CREATE OR REPLACE FUNCTION public.clients_guard_merged_into()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') AND NEW.merged_into_client_id IS DISTINCT FROM
     (CASE WHEN TG_OP = 'UPDATE' THEN OLD.merged_into_client_id ELSE NULL END) THEN
    RAISE EXCEPTION 'A patient record is merged only through duplicate review.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.clients_guard_merged_into() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS clients_guard_merged_into ON public.clients;
CREATE TRIGGER clients_guard_merged_into BEFORE INSERT OR UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.clients_guard_merged_into();

CREATE OR REPLACE FUNCTION public.hospital_norm_name(p text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT array_to_string(ARRAY(SELECT w FROM unnest(regexp_split_to_array(lower(btrim(regexp_replace(coalesce(p, ''), '[^[:alnum:][:space:]]', ' ', 'g'))), '\s+')) w
                               WHERE w <> '' ORDER BY w), ' ')
$$;
REVOKE ALL ON FUNCTION public.hospital_norm_name(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_norm_name(text) TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.patient_identity_reviews (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  client_low        uuid NOT NULL REFERENCES public.clients(id),
  client_high       uuid NOT NULL REFERENCES public.clients(id),
  decision          text NOT NULL CHECK (decision IN ('distinct', 'merged')),
  kept_client_id    uuid REFERENCES public.clients(id),
  reason            text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 500),
  moved_encounters  uuid[] NOT NULL DEFAULT '{}',
  decided_by        uuid,
  decided_by_name   text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT patient_identity_reviews_pair CHECK (client_low < client_high),
  CONSTRAINT patient_identity_reviews_once UNIQUE (client_low, client_high)
);
ALTER TABLE public.patient_identity_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.patient_identity_reviews FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.patient_identity_reviews TO authenticated;
GRANT SELECT, INSERT ON public.patient_identity_reviews TO service_role;
DROP POLICY IF EXISTS "patient_identity_reviews: read" ON public.patient_identity_reviews;
CREATE POLICY "patient_identity_reviews: read" ON public.patient_identity_reviews FOR SELECT
  USING (public.hospital_can(business_id, 'reception') OR coalesce(public.hospital_can_configure(business_id), false) OR public.is_platform_admin());

-- Possible matches of the given details among the hospital's patients (never merged automatically). Pairs reviewed as
-- distinct, and records merged into another, are not suggested.
CREATE OR REPLACE FUNCTION public.hospital_find_possible_duplicates(p_business_id uuid, p_full_name text, p_date_of_birth text,
                                                                    p_phone text, p_exclude_client_id uuid DEFAULT NULL)
RETURNS TABLE(client_id uuid, full_name text, phone text, date_of_birth text, gender text, reasons text[], exact boolean, last_visit timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  WITH q AS (
    SELECT public.hospital_norm_name(p_full_name) AS n, nullif(btrim(coalesce(p_date_of_birth, '')), '') AS dob,
           regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') AS ph
  ), c AS (
    SELECT cl.*, public.hospital_norm_name(cl.full_name) AS n, regexp_replace(coalesce(cl.phone, ''), '[^0-9]', '', 'g') AS ph
      FROM public.clients cl
     WHERE cl.business_id = p_business_id AND cl.merged_into_client_id IS NULL
       AND (p_exclude_client_id IS NULL OR cl.id <> p_exclude_client_id)
  ), m AS (
    SELECT c.id, c.full_name, c.phone, c.date_of_birth, c.gender,
           array_remove(ARRAY[
             CASE WHEN q.ph <> '' AND c.ph = q.ph THEN 'same_phone' END,
             CASE WHEN q.n <> '' AND c.n = q.n AND q.dob IS NOT NULL AND c.date_of_birth = q.dob THEN 'same_name_and_birth_date' END,
             CASE WHEN q.n <> '' AND c.n = q.n AND length(q.ph) >= 7 AND right(c.ph, 7) = right(q.ph, 7) AND c.ph <> q.ph THEN 'same_name_similar_phone' END,
             CASE WHEN q.dob IS NOT NULL AND c.date_of_birth = q.dob AND length(q.ph) >= 7 AND right(c.ph, 7) = right(q.ph, 7) AND c.ph <> q.ph THEN 'same_birth_date_similar_phone' END
           ], NULL) AS reasons,
           (q.ph <> '' AND c.ph = q.ph) AS exact
      FROM c, q
  )
  SELECT m.id, m.full_name, m.phone, m.date_of_birth, m.gender, m.reasons, m.exact,
         (SELECT max(e.created_at) FROM public.encounters e WHERE e.client_id = m.id)
    FROM m
   WHERE public.hospital_can(p_business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging')
     AND cardinality(m.reasons) > 0
     AND (p_exclude_client_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM public.patient_identity_reviews r
            WHERE r.client_low = least(m.id, p_exclude_client_id) AND r.client_high = greatest(m.id, p_exclude_client_id)))
   ORDER BY m.exact DESC, cardinality(m.reasons) DESC, m.full_name
   LIMIT 20
$$;
REVOKE ALL ON FUNCTION public.hospital_find_possible_duplicates(uuid, text, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_find_possible_duplicates(uuid, text, text, text, uuid) TO authenticated, service_role;

-- p_decision 'distinct' (reception or the Owner) or 'merged' (the Owner; p_keep_client_id is kept, the other is merged
-- into it). A merge is refused when the other record is used outside the hospital or has an open visit.
CREATE OR REPLACE FUNCTION public.hospital_resolve_duplicate(p_business_id uuid, p_keep_client_id uuid, p_other_client_id uuid,
                                                             p_decision text, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_reason text := btrim(coalesce(p_reason, ''));
  v_name   text;
  v_moved  uuid[] := '{}';
  v_uses   text[] := '{}';
  v_fk     record;
  v_used   boolean;
BEGIN
  IF NOT public.hospital_member(p_business_id)
     OR NOT (public.hospital_can(p_business_id, 'reception') OR coalesce(public.is_business_owner(p_business_id), false)) THEN
    RAISE EXCEPTION 'Only reception or the owner can review possible duplicate patients.' USING ERRCODE = '42501';
  END IF;
  IF p_keep_client_id IS NULL OR p_other_client_id IS NULL OR p_keep_client_id = p_other_client_id THEN
    RAISE EXCEPTION 'Choose two different patient records.' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.clients c WHERE c.id IN (p_keep_client_id, p_other_client_id) AND c.business_id = p_business_id AND c.merged_into_client_id IS NULL FOR UPDATE;
  IF (SELECT count(*) FROM public.clients c WHERE c.id IN (p_keep_client_id, p_other_client_id) AND c.business_id = p_business_id AND c.merged_into_client_id IS NULL) <> 2 THEN
    RAISE EXCEPTION 'Both records must be current patients of this hospital.' USING ERRCODE = '42501';
  END IF;
  IF v_reason = '' THEN
    RAISE EXCEPTION 'Enter the reason for this decision.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.patient_identity_reviews r
              WHERE r.client_low = least(p_keep_client_id, p_other_client_id) AND r.client_high = greatest(p_keep_client_id, p_other_client_id)) THEN
    RAISE EXCEPTION 'These two records have already been reviewed.' USING ERRCODE = '23505';
  END IF;
  SELECT a.staff_name INTO v_name FROM public.pos_actor(p_business_id) a LIMIT 1;
  IF p_decision = 'merged' THEN
    IF NOT coalesce(public.is_business_owner(p_business_id), false) THEN
      RAISE EXCEPTION 'Only the owner can merge two patient records.' USING ERRCODE = '42501';
    END IF;
    -- Every other table that references a client (found from the foreign keys, so a table added later is covered).
    FOR v_fk IN
      SELECT c.conrelid::regclass AS tbl, a.attname AS col
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
       WHERE c.contype = 'f' AND c.confrelid = 'public.clients'::regclass AND cardinality(c.conkey) = 1
         AND c.conrelid::regclass::text NOT IN ('encounters', 'public.encounters', 'patient_allergies', 'public.patient_allergies',
                                                'clinical_documents', 'public.clinical_documents', 'patient_identity_reviews', 'public.patient_identity_reviews')
         AND NOT (c.conrelid = 'public.clients'::regclass AND a.attname = 'merged_into_client_id')
    LOOP
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I = $1)', v_fk.tbl, v_fk.col) INTO v_used USING p_other_client_id;
      IF v_used THEN
        v_uses := v_uses || replace(regexp_replace(v_fk.tbl::text, '^public\.', ''), '_', ' ');
      END IF;
    END LOOP;
    IF cardinality(v_uses) > 0 THEN
      RAISE EXCEPTION 'This record is also used for % outside the hospital, so it cannot be merged here.', array_to_string(v_uses, ', ') USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.encounters e WHERE e.client_id = p_other_client_id AND e.closed_at IS NULL) THEN
      RAISE EXCEPTION 'The record to merge has an open visit; finish it first.' USING ERRCODE = '22023';
    END IF;
    PERFORM set_config('carehub.identity_merge', 'on', true);
    WITH moved AS (
      UPDATE public.encounters SET client_id = p_keep_client_id WHERE client_id = p_other_client_id RETURNING id
    ) SELECT coalesce(array_agg(id), '{}') INTO v_moved FROM moved;
    PERFORM set_config('carehub.identity_merge', 'off', true);
    UPDATE public.patient_allergies SET client_id = p_keep_client_id WHERE client_id = p_other_client_id;
    UPDATE public.clinical_documents SET client_id = p_keep_client_id WHERE client_id = p_other_client_id;
    UPDATE public.clients SET merged_into_client_id = p_keep_client_id WHERE id = p_other_client_id;
  ELSIF p_decision IS DISTINCT FROM 'distinct' THEN
    RAISE EXCEPTION 'The decision is either distinct or merged.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.patient_identity_reviews (business_id, client_low, client_high, decision, kept_client_id, reason, moved_encounters, decided_by, decided_by_name)
  VALUES (p_business_id, least(p_keep_client_id, p_other_client_id), greatest(p_keep_client_id, p_other_client_id), p_decision,
          CASE WHEN p_decision = 'merged' THEN p_keep_client_id END, v_reason, v_moved, auth.uid(), v_name);
  PERFORM public.hospital_audit(p_business_id, CASE WHEN p_decision = 'merged' THEN 'edit' ELSE 'approve' END, 'patient_identity',
    p_other_client_id::text, p_keep_client_id, jsonb_build_object('op', p_decision, 'moved_visits', cardinality(v_moved)));
  RETURN jsonb_build_object('decision', p_decision, 'kept_client_id', p_keep_client_id, 'moved_encounters', to_jsonb(v_moved));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_resolve_duplicate(uuid, uuid, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_resolve_duplicate(uuid, uuid, uuid, text, text) TO authenticated, service_role;

-- ── 5. Patient allergies ─────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.patient_allergies (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  client_id       uuid NOT NULL REFERENCES public.clients(id),
  patient_id      uuid NOT NULL REFERENCES public.encounters(id),
  substance       text NOT NULL CHECK (btrim(substance) <> '' AND length(substance) <= 200),
  reaction        text CHECK (reaction IS NULL OR length(reaction) <= 500),
  severity        text CHECK (severity IS NULL OR severity IN ('mild', 'moderate', 'severe')),
  criticality     text CHECK (criticality IS NULL OR criticality IN ('low', 'high', 'unable_to_assess')),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'entered_in_error')),
  status_reason   text CHECK (status_reason IS NULL OR length(status_reason) <= 500),
  recorded_by     uuid,
  recorded_by_name text,
  recorded_role   text,
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  status_changed_by_name text,
  status_changed_at timestamptz
);
CREATE INDEX IF NOT EXISTS patient_allergies_client_idx ON public.patient_allergies (client_id);
ALTER TABLE public.patient_allergies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.patient_allergies FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.patient_allergies TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.patient_allergies TO service_role;
DROP POLICY IF EXISTS "patient_allergies: read" ON public.patient_allergies;
CREATE POLICY "patient_allergies: read" ON public.patient_allergies FOR SELECT
  USING (public.hospital_can(business_id, 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging') OR public.is_platform_admin());
DROP TRIGGER IF EXISTS hospital_audit_row ON public.patient_allergies;
CREATE TRIGGER hospital_audit_row AFTER INSERT OR UPDATE ON public.patient_allergies
  FOR EACH ROW EXECUTE FUNCTION public.hospital_audit_row();

-- The caller's role label at a business, for authorship ("Owner" for the owner).
CREATE OR REPLACE FUNCTION public.hospital_my_role_label(p_business_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT coalesce((SELECT s.role FROM public.staff s WHERE s.business_id = p_business_id AND s.status = 'active'
                     AND lower(s.email) = lower(btrim(auth.email())) LIMIT 1),
                  CASE WHEN public.is_business_owner(p_business_id) THEN 'Owner' END, '')
$$;
REVOKE ALL ON FUNCTION public.hospital_my_role_label(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.record_patient_allergy(p_patient_id uuid, p_substance text, p_reaction text DEFAULT NULL,
                                                         p_severity text DEFAULT NULL, p_criticality text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p    public.encounters%ROWTYPE;
  v_id uuid;
  v_by text;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'triage', 'doctor') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'Only triage or a doctor of this hospital can record an allergy for this patient.' USING ERRCODE = '42501';
  END IF;
  IF nullif(btrim(coalesce(p_substance, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the substance the patient reacts to.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(p.business_id) a LIMIT 1;
  INSERT INTO public.patient_allergies (business_id, client_id, patient_id, substance, reaction, severity, criticality,
                                        recorded_by, recorded_by_name, recorded_role)
  VALUES (p.business_id, p.client_id, p.id, btrim(p_substance), nullif(btrim(coalesce(p_reaction, '')), ''),
          nullif(btrim(coalesce(p_severity, '')), ''), nullif(btrim(coalesce(p_criticality, '')), ''),
          auth.uid(), coalesce(v_by, ''), public.hospital_my_role_label(p.business_id))
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('allergy_id', v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.record_patient_allergy(uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_patient_allergy(uuid, text, text, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_patient_allergy_status(p_allergy_id uuid, p_status text, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a public.patient_allergies%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.patient_allergies WHERE id = p_allergy_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(a.business_id, 'triage', 'doctor') THEN
    RAISE EXCEPTION 'Only triage or a doctor of this hospital can change an allergy.' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('active', 'inactive', 'entered_in_error') THEN
    RAISE EXCEPTION 'The status is active, inactive or entered in error.' USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the reason for changing the allergy.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.patient_allergies
     SET status = p_status, status_reason = btrim(p_reason), status_changed_at = now(),
         status_changed_by_name = (SELECT x.staff_name FROM public.pos_actor(a.business_id) x LIMIT 1)
   WHERE id = a.id;
END;
$$;
REVOKE ALL ON FUNCTION public.set_patient_allergy_status(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_patient_allergy_status(uuid, text, text) TO authenticated, service_role;

-- ── 6. Clinical documents and amendments ─────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.clinical_documents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  client_id       uuid NOT NULL REFERENCES public.clients(id),
  patient_id      uuid NOT NULL REFERENCES public.encounters(id),
  note_type       text NOT NULL CHECK (note_type IN ('clinical_note', 'nursing_note', 'progress_note', 'procedure_note', 'referral_note')),
  title           text NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 200),
  body            text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 20000),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'signed')),
  author_id       uuid,
  author_name     text,
  author_role     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  signed_by_id    uuid,
  signed_by_name  text,
  signed_at       timestamptz
);
CREATE INDEX IF NOT EXISTS clinical_documents_client_idx ON public.clinical_documents (client_id);
CREATE INDEX IF NOT EXISTS clinical_documents_patient_idx ON public.clinical_documents (patient_id);
ALTER TABLE public.clinical_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.clinical_documents FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.clinical_documents TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.clinical_documents TO service_role;
DROP POLICY IF EXISTS "clinical_documents: read" ON public.clinical_documents;
CREATE POLICY "clinical_documents: read" ON public.clinical_documents FOR SELECT
  USING ((public.hospital_can(business_id, 'triage', 'doctor') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());

-- Once signed, a document's content and authorship never change, whoever asks (the merge may re-point client_id).
CREATE OR REPLACE FUNCTION public.clinical_documents_signed_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A clinical document cannot be deleted.' USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'signed' AND ((to_jsonb(NEW) - 'client_id') IS DISTINCT FROM (to_jsonb(OLD) - 'client_id')) THEN
    RAISE EXCEPTION 'A signed document cannot be edited; add an addendum or a correction.' USING ERRCODE = '42501';
  END IF;
  IF NEW.patient_id IS DISTINCT FROM OLD.patient_id OR NEW.business_id IS DISTINCT FROM OLD.business_id THEN
    RAISE EXCEPTION 'A clinical document cannot be moved to another visit.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.clinical_documents_signed_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS clinical_documents_signed_guard ON public.clinical_documents;
CREATE TRIGGER clinical_documents_signed_guard BEFORE UPDATE OR DELETE ON public.clinical_documents
  FOR EACH ROW EXECUTE FUNCTION public.clinical_documents_signed_guard();
DROP TRIGGER IF EXISTS hospital_row_matches_patient ON public.clinical_documents;
CREATE TRIGGER hospital_row_matches_patient BEFORE INSERT ON public.clinical_documents
  FOR EACH ROW EXECUTE FUNCTION public.hospital_row_matches_patient();
DROP TRIGGER IF EXISTS hospital_audit_row ON public.clinical_documents;
CREATE TRIGGER hospital_audit_row AFTER INSERT OR UPDATE ON public.clinical_documents
  FOR EACH ROW EXECUTE FUNCTION public.hospital_audit_row();

CREATE TABLE IF NOT EXISTS public.clinical_document_amendments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id  uuid NOT NULL REFERENCES public.clinical_documents(id),
  patient_id   uuid NOT NULL REFERENCES public.encounters(id),
  business_id  uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('addendum', 'correction')),
  body         text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 20000),
  reason       text CHECK (reason IS NULL OR length(reason) <= 500),
  author_id    uuid,
  author_name  text,
  author_role  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clinical_document_amendments_correction_reason CHECK (kind <> 'correction' OR nullif(btrim(coalesce(reason, '')), '') IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS clinical_document_amendments_document_idx ON public.clinical_document_amendments (document_id);
ALTER TABLE public.clinical_document_amendments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.clinical_document_amendments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.clinical_document_amendments TO authenticated;
GRANT SELECT, INSERT ON public.clinical_document_amendments TO service_role;
DROP POLICY IF EXISTS "clinical_document_amendments: read" ON public.clinical_document_amendments;
CREATE POLICY "clinical_document_amendments: read" ON public.clinical_document_amendments FOR SELECT
  USING ((public.hospital_can(business_id, 'triage', 'doctor') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP TRIGGER IF EXISTS consultation_addenda_immutable ON public.clinical_document_amendments;
CREATE TRIGGER consultation_addenda_immutable BEFORE UPDATE OR DELETE ON public.clinical_document_amendments
  FOR EACH ROW EXECUTE FUNCTION public.consultation_addenda_immutable();
DROP TRIGGER IF EXISTS hospital_audit_row ON public.clinical_document_amendments;
CREATE TRIGGER hospital_audit_row AFTER INSERT ON public.clinical_document_amendments
  FOR EACH ROW EXECUTE FUNCTION public.hospital_audit_row();

-- Writes a document: a new draft (p_document_id NULL), or a change to the caller's own draft; p_sign signs it.
CREATE OR REPLACE FUNCTION public.save_clinical_document(p_patient_id uuid, p_document_id uuid, p_note_type text, p_title text,
                                                         p_body text, p_sign boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p     public.encounters%ROWTYPE;
  d     public.clinical_documents%ROWTYPE;
  v_by  text;
  v_sid uuid;
  v_id  uuid;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'triage', 'doctor') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'Only triage or a doctor of this hospital can write a clinical document for this visit.' USING ERRCODE = '42501';
  END IF;
  IF nullif(btrim(coalesce(p_title, '')), '') IS NULL OR nullif(btrim(coalesce(p_body, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter a title and the text of the document.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name, a.staff_id INTO v_by, v_sid FROM public.pos_actor(p.business_id) a LIMIT 1;
  IF p_document_id IS NULL THEN
    INSERT INTO public.clinical_documents (business_id, client_id, patient_id, note_type, title, body, author_id, author_name, author_role)
    VALUES (p.business_id, p.client_id, p.id, coalesce(nullif(btrim(coalesce(p_note_type, '')), ''), 'clinical_note'), btrim(p_title), p_body,
            auth.uid(), coalesce(v_by, ''), public.hospital_my_role_label(p.business_id))
    RETURNING id INTO v_id;
  ELSE
    SELECT * INTO d FROM public.clinical_documents WHERE id = p_document_id AND patient_id = p.id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That document is not part of this visit.' USING ERRCODE = '42501';
    END IF;
    IF d.status = 'signed' THEN
      RAISE EXCEPTION 'A signed document cannot be edited; add an addendum or a correction.' USING ERRCODE = '42501';
    END IF;
    IF d.author_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Only the author can change a draft.' USING ERRCODE = '42501';
    END IF;
    UPDATE public.clinical_documents SET title = btrim(p_title), body = p_body,
           note_type = coalesce(nullif(btrim(coalesce(p_note_type, '')), ''), note_type), updated_at = now()
     WHERE id = d.id;
    v_id := d.id;
  END IF;
  IF p_sign THEN
    UPDATE public.clinical_documents SET status = 'signed', signed_by_id = v_sid, signed_by_name = coalesce(v_by, ''), signed_at = now(), updated_at = now()
     WHERE id = v_id;
    PERFORM public.hospital_audit(p.business_id, 'sign', 'clinical_document', v_id::text, p.client_id, '{}'::jsonb);
  END IF;
  RETURN (SELECT jsonb_build_object('document_id', d2.id, 'status', d2.status, 'signed_at', d2.signed_at) FROM public.clinical_documents d2 WHERE d2.id = v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.save_clinical_document(uuid, uuid, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_clinical_document(uuid, uuid, text, text, text, boolean) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.amend_clinical_document(p_document_id uuid, p_kind text, p_body text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  d    public.clinical_documents%ROWTYPE;
  v_by text;
  v_id uuid;
BEGIN
  SELECT * INTO d FROM public.clinical_documents WHERE id = p_document_id;
  IF NOT FOUND OR NOT public.hospital_can(d.business_id, 'triage', 'doctor') OR NOT public.hospital_visit_in_scope(d.patient_id) THEN
    RAISE EXCEPTION 'Only triage or a doctor of this hospital can amend this document.' USING ERRCODE = '42501';
  END IF;
  IF d.status <> 'signed' THEN
    RAISE EXCEPTION 'A draft is edited, not amended; amend it once it is signed.' USING ERRCODE = '22023';
  END IF;
  IF p_kind NOT IN ('addendum', 'correction') THEN
    RAISE EXCEPTION 'An amendment is an addendum or a correction.' USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_body, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the text of the amendment.' USING ERRCODE = '22023';
  END IF;
  IF p_kind = 'correction' AND nullif(btrim(coalesce(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'A correction needs a reason.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(d.business_id) a LIMIT 1;
  INSERT INTO public.clinical_document_amendments (document_id, patient_id, business_id, kind, body, reason, author_id, author_name, author_role)
  VALUES (d.id, d.patient_id, d.business_id, p_kind, p_body, nullif(btrim(coalesce(p_reason, '')), ''), auth.uid(), coalesce(v_by, ''),
          public.hospital_my_role_label(d.business_id))
  RETURNING id INTO v_id;
  PERFORM public.hospital_audit(d.business_id, 'sign', 'clinical_document_amendment', v_id::text, d.client_id, jsonb_build_object('op', p_kind));
  RETURN jsonb_build_object('amendment_id', v_id, 'kind', p_kind, 'author_name', coalesce(v_by, ''));
END;
$$;
REVOKE ALL ON FUNCTION public.amend_clinical_document(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.amend_clinical_document(uuid, text, text, text) TO authenticated, service_role;

-- ── 7. Reads: search, encounters, timeline ───────────────────────────────────

CREATE OR REPLACE FUNCTION public.hospital_patient_search(p_business_id uuid, p_query text, p_limit int DEFAULT 20)
RETURNS TABLE(client_id uuid, full_name text, phone text, date_of_birth text, gender text, last_visit timestamptz, last_reg_no text,
              open_status text, visits int)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  WITH q AS (SELECT lower(btrim(coalesce(p_query, ''))) AS t, regexp_replace(coalesce(p_query, ''), '[^0-9]', '', 'g') AS d)
  SELECT c.id, c.full_name, c.phone, c.date_of_birth, c.gender,
         (SELECT max(e.created_at) FROM public.encounters e WHERE e.client_id = c.id),
         (SELECT e.reg_no FROM public.encounters e WHERE e.client_id = c.id ORDER BY e.created_at DESC LIMIT 1),
         (SELECT e.status FROM public.encounters e WHERE e.client_id = c.id AND e.closed_at IS NULL ORDER BY e.created_at DESC LIMIT 1),
         (SELECT count(*)::int FROM public.encounters e WHERE e.client_id = c.id)
    FROM public.clients c, q
   WHERE public.hospital_can(p_business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging')
     AND c.business_id = p_business_id AND c.merged_into_client_id IS NULL
     AND length(q.t) >= 2
     AND (lower(c.full_name) LIKE '%' || q.t || '%'
          OR (length(q.d) >= 4 AND regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g') LIKE '%' || q.d || '%')
          OR EXISTS (SELECT 1 FROM public.encounters e WHERE e.client_id = c.id AND lower(e.reg_no) = q.t))
   ORDER BY 6 DESC NULLS LAST, c.full_name
   LIMIT greatest(1, least(coalesce(p_limit, 20), 50))
$$;
REVOKE ALL ON FUNCTION public.hospital_patient_search(uuid, text, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_patient_search(uuid, text, int) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_patient_encounters(p_client_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_biz uuid;
BEGIN
  SELECT business_id INTO v_biz FROM public.clients WHERE id = p_client_id;
  IF v_biz IS NULL OR NOT public.hospital_can(v_biz, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging') THEN
    RAISE EXCEPTION 'You do not have access to this patient.' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
            'id', e.id, 'reg_no', e.reg_no, 'status', e.status, 'encounter_type', e.encounter_type, 'responsible_service', e.responsible_service,
            'source', e.source, 'referral_source', e.referral_source, 'previous_encounter_id', e.previous_encounter_id,
            'unit_id', e.unit_id, 'department', e.department, 'attending_staff_id', e.attending_staff_id, 'assigned_doctor', e.assigned_doctor,
            'created_at', e.created_at, 'closed_at', e.closed_at,
            'routes', (SELECT coalesce(jsonb_agg(jsonb_build_object('from_department', r.from_department, 'to_department', r.to_department,
                          'reason', r.reason, 'routed_by_name', r.routed_by_name, 'created_at', r.created_at) ORDER BY r.created_at), '[]'::jsonb)
                         FROM public.encounter_routes r WHERE r.patient_id = e.id))
            ORDER BY e.created_at DESC), '[]'::jsonb)
            FROM public.encounters e
           WHERE e.client_id = p_client_id AND e.business_id = v_biz AND public.hospital_visit_in_scope(e.id));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_patient_encounters(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_patient_encounters(uuid) TO authenticated, service_role;

-- The patient's documents with their amendments, for doctors and triage.
CREATE OR REPLACE FUNCTION public.hospital_patient_documents(p_client_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_biz uuid;
BEGIN
  SELECT business_id INTO v_biz FROM public.clients WHERE id = p_client_id;
  IF v_biz IS NULL OR NOT public.hospital_can(v_biz, 'triage', 'doctor') THEN
    RAISE EXCEPTION 'You do not have access to this patient''s clinical documents.' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
            'id', d.id, 'patient_id', d.patient_id, 'note_type', d.note_type, 'title', d.title, 'body', d.body, 'status', d.status,
            'author_id', d.author_id, 'author_name', d.author_name, 'author_role', d.author_role, 'created_at', d.created_at,
            'updated_at', d.updated_at, 'signed_by_name', d.signed_by_name, 'signed_at', d.signed_at, 'mine', d.author_id = auth.uid(),
            'amendments', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'body', a.body, 'reason', a.reason,
                              'author_name', a.author_name, 'author_role', a.author_role, 'created_at', a.created_at) ORDER BY a.created_at), '[]'::jsonb)
                             FROM public.clinical_document_amendments a WHERE a.document_id = d.id))
            ORDER BY d.created_at DESC), '[]'::jsonb)
            FROM public.clinical_documents d
           WHERE d.client_id = p_client_id AND d.business_id = v_biz AND public.hospital_visit_in_scope(d.patient_id)
             AND (d.status = 'signed' OR d.author_id = auth.uid()));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_patient_documents(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_patient_documents(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_patient_timeline(p_client_id uuid)
RETURNS TABLE(at timestamptz, kind text, encounter_id uuid, title text, detail text, author text, ref_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_biz uuid;
  v_any boolean; v_doc boolean; v_obs boolean; v_lab boolean; v_img boolean; v_rx boolean; v_alg boolean;
BEGIN
  SELECT business_id INTO v_biz FROM public.clients WHERE id = p_client_id;
  v_any := v_biz IS NOT NULL AND public.hospital_can(v_biz, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging');
  IF NOT v_any THEN
    RAISE EXCEPTION 'You do not have access to this patient.' USING ERRCODE = '42501';
  END IF;
  v_doc := public.hospital_can(v_biz, 'doctor');
  v_obs := public.hospital_can(v_biz, 'triage', 'doctor');
  v_lab := public.hospital_can(v_biz, 'doctor', 'lab');
  v_img := public.hospital_can(v_biz, 'doctor', 'imaging');
  v_rx  := public.hospital_can(v_biz, 'doctor', 'rx_inbox');
  v_alg := public.hospital_can(v_biz, 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging');
  PERFORM public.hospital_audit(v_biz, 'view', 'patient_timeline', p_client_id::text, p_client_id, '{}'::jsonb);
  RETURN QUERY
  WITH enc AS (
    SELECT e.* FROM public.encounters e WHERE e.client_id = p_client_id AND e.business_id = v_biz AND public.hospital_visit_in_scope(e.id)
  )
  SELECT * FROM (
    SELECT e.created_at, 'encounter'::text, e.id, initcap(replace(e.encounter_type, '_', ' ')) || ' visit ' || e.reg_no,
           concat_ws(' · ', nullif(e.department, ''), 'arrived: ' || replace(e.source, '_', ' '), nullif(e.assigned_doctor, '')), NULL::text, e.id
      FROM enc e
    UNION ALL
    SELECT r.created_at, 'routing', r.patient_id, 'Routed' || coalesce(' to ' || r.to_department, ''), r.reason, r.routed_by_name, r.id
      FROM public.encounter_routes r JOIN enc e ON e.id = r.patient_id
    UNION ALL
    SELECT e.closed_at, 'discharge', e.id, 'Visit ' || e.reg_no || ' closed', replace(e.status, '_', ' '), NULL, e.id
      FROM enc e WHERE e.closed_at IS NOT NULL AND e.status = 'discharged'
    UNION ALL
    SELECT t.created_at, 'observation', t.patient_id, 'Vital signs',
           concat_ws(' · ', 'BP ' || nullif(t.bp, ''), 'Pulse ' || nullif(t.pulse, ''), 'Temp ' || nullif(t.temperature, ''),
                     'SpO2 ' || nullif(t.spo2, ''), 'Weight ' || nullif(t.weight, '')), t.nurse_name, t.id
      FROM public.triage t JOIN enc e ON e.id = t.patient_id WHERE v_obs
    UNION ALL
    SELECT c.created_at, 'consultation', c.patient_id, 'Consultation',
           concat_ws(' · ', nullif(c.primary_diagnosis, ''), nullif(c.secondary_diagnosis, ''), nullif(c.disposition, '')), coalesce(c.signed_by_name, c.doctor_name), c.id
      FROM public.consultations c JOIN enc e ON e.id = c.patient_id WHERE v_doc
    UNION ALL
    SELECT c.created_at, 'admission', c.patient_id, 'Admitted', nullif(c.ward, ''), coalesce(c.signed_by_name, c.doctor_name), c.id
      FROM public.consultations c JOIN enc e ON e.id = c.patient_id WHERE c.disposition = 'Admit'
    UNION ALL
    SELECT c.created_at, 'referral', c.patient_id, CASE WHEN c.disposition = 'Emergency Transfer' THEN 'Emergency transfer' ELSE 'Referred' END,
           CASE WHEN v_doc THEN concat_ws(' · ', nullif(c.referral_dest, ''), nullif(c.referral_reason, '')) ELSE nullif(c.referral_dest, '') END,
           coalesce(c.signed_by_name, c.doctor_name), c.id
      FROM public.consultations c JOIN enc e ON e.id = c.patient_id WHERE c.disposition IN ('Refer to Specialist', 'Emergency Transfer')
    UNION ALL
    SELECT a.created_at, 'amendment', a.patient_id, 'Consultation addendum', a.note, a.author_name, a.id
      FROM public.consultation_addenda a JOIN enc e ON e.id = a.patient_id WHERE v_doc
    UNION ALL
    SELECT coalesce(d.signed_at, d.created_at), CASE WHEN d.note_type = 'procedure_note' THEN 'procedure' ELSE 'note' END, d.patient_id,
           d.title, replace(d.note_type, '_', ' ') || CASE WHEN d.status = 'signed' THEN ' · signed' ELSE ' · draft' END, d.author_name, d.id
      FROM public.clinical_documents d JOIN enc e ON e.id = d.patient_id WHERE v_obs AND (d.status = 'signed' OR d.author_id = auth.uid())
    UNION ALL
    SELECT m.created_at, 'amendment', m.patient_id, initcap(m.kind) || ' to a document', coalesce(m.reason, ''), m.author_name, m.id
      FROM public.clinical_document_amendments m JOIN enc e ON e.id = m.patient_id WHERE v_obs
    UNION ALL
    SELECT l.created_at, 'order', l.patient_id, 'Lab request',
           (SELECT string_agg(coalesce(x ->> 'name', x #>> '{}'), ', ') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(l.tests) = 'array' THEN l.tests ELSE '[]'::jsonb END) x),
           l.requested_by, l.id
      FROM public.lab_requests l JOIN enc e ON e.id = l.patient_id WHERE v_lab
    UNION ALL
    SELECT r.created_at, 'result', r.patient_id, 'Lab results', nullif(r.summary, ''), r.performed_by, r.id
      FROM public.lab_results r JOIN enc e ON e.id = r.patient_id WHERE v_lab
    UNION ALL
    SELECT i.created_at, 'order', i.patient_id, 'Imaging request', concat_ws(' · ', i.scan_type, nullif(i.body_part, '')), i.requested_by, i.id
      FROM public.imaging_requests i JOIN enc e ON e.id = i.patient_id WHERE v_img
    UNION ALL
    SELECT i.created_at, 'result', i.patient_id, 'Imaging report: ' || coalesce(i.scan_type, ''), left(i.report, 160), i.performed_by, i.id
      FROM public.imaging_requests i JOIN enc e ON e.id = i.patient_id WHERE v_img AND i.status = 'completed'
    UNION ALL
    SELECT p.created_at, 'prescription', p.patient_id, 'Prescription',
           (SELECT string_agg(x ->> 'name', ', ') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.medicines) = 'array' THEN p.medicines ELSE '[]'::jsonb END) x),
           p.doctor_name, p.id
      FROM public.prescriptions p JOIN enc e ON e.id = p.patient_id WHERE v_rx
    UNION ALL
    SELECT p.dispensed_at, 'dispense', p.patient_id, 'Dispensed', NULL, p.dispensed_by, p.id
      FROM public.prescriptions p JOIN enc e ON e.id = p.patient_id WHERE v_rx AND p.status = 'dispensed' AND p.dispensed_at IS NOT NULL
    UNION ALL
    SELECT f.created_at, 'follow_up', f.patient_id, 'Follow-up booked', concat_ws(' · ', nullif(f.follow_up_date, ''), nullif(f.clinic, '')), NULL, f.id
      FROM public.follow_ups f JOIN enc e ON e.id = f.patient_id
    UNION ALL
    SELECT a.recorded_at, 'allergy', a.patient_id, 'Allergy: ' || a.substance,
           concat_ws(' · ', nullif(a.reaction, ''), a.severity, CASE WHEN a.status <> 'active' THEN replace(a.status, '_', ' ') END), a.recorded_by_name, a.id
      FROM public.patient_allergies a WHERE v_alg AND a.client_id = p_client_id AND a.business_id = v_biz
  ) t
  ORDER BY 1 DESC NULLS LAST;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_patient_timeline(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_patient_timeline(uuid) TO authenticated, service_role;
