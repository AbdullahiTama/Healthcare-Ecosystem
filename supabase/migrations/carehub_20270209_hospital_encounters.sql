-- ============================================================================
-- Hospital Model Phase 2: the encounter. `patients` becomes `encounters` (one
-- row = one visit of a client, the patient), with an attending clinician and
-- time-zone-aware times; after the last lab or imaging result an encounter
-- returns to the doctor; the doctor's chart shows the results; follow_ups is
-- brought under the clinical controls (docs/architecture/Hospital-Phase-2-Encounter.md)
--
-- STATUS: APPLIED 2026-11-29 with owner approval as version 20261129201231
--   (sent with whole-line comments and indentation removed, statements
--   unchanged; one transaction). Pre-checks passed: session time zone UTC;
--   exactly the 12 listed functions named `patients`; no view on the clinical
--   tables; follow_ups empty; the backfill had nothing to move (the one at_lab
--   encounter still had a pending order).
--   Live probe as the real QA hospital roles (rolled back):
--   - Reading: Reception read the same 7 visits through the view and through
--     encounters; hospital_clinicians returned the Doctor.
--   - Registering: registration with the attending doctor succeeded, and the
--     database kept the doctor's name.
--   - Back to the doctor: a consultation with a lab test went to at_lab; the
--     last lab result moved it back to at_doctor.
--   - Results: the doctor's summary returned the lab results; the nurse's
--     returned none.
--   - Refused: a pharmacy read 0 through the view and in follow_ups; anon was
--     refused on both.
--   No probe rows remain. Then the app was deployed; carehub_20270210 follows.
--
-- OWNER DECISIONS (2026-11-29): rename `patients` to `encounters` (audit Q11);
--   after lab or imaging results the visit goes back to the doctor's queue
--   (audit Q16, closes A53 for results).
--
-- PRE-CHECK (live, read-only):
--   * the session time zone is UTC (show timezone), so the naive timestamps are
--     UTC and convert unchanged;
--   * no function other than those re-created here names the table:
--     select proname from pg_proc where pronamespace = 'public'::regnamespace
--       and prosrc ~* '\mpatients\M'
--     must return exactly: clients_refresh_patients, complete_hospital_consultation,
--     delete_clients, dispense_prescription, hospital_audit_row,
--     hospital_encounter_summary, hospital_guard_direct_write,
--     hospital_row_matches_patient, hospital_visit_in_scope,
--     record_hospital_audit_event, record_hospital_triage, register_hospital_visit;
--   * no view depends on the hospital tables' created_at columns.
--
-- PROBLEM
-- -------
-- * The table named `patients` holds visits, not patients (the patient is the
--   client since Phase 0), which every later phase would have to explain.
-- * A visit sent only to the lab or imaging stays at_lab forever and blocks the
--   patient's next registration; results never reach the doctor (A53, N1, N2).
-- * The assigned doctor is free text; clinical times are timestamps without
--   time zone (audit D8).
-- * follow_ups (live, empty, unused by the app, not in any migration) still has
--   the pre-Phase-0 protections: one FOR ALL policy by business membership, every
--   privilege to anon, no hospital boundary, ON DELETE CASCADE from the visit.
--
-- FIX
-- ---
-- 1. created_at on the eight clinical tables and follow_ups, and
--    prescriptions.dispensed_at, become timestamptz (values read as UTC).
-- 2. ALTER TABLE patients RENAME TO encounters. Policies, foreign keys,
--    triggers and indexes follow the table. The child tables keep their column
--    name patient_id, which now refers to the encounter (renaming it would break
--    the deployed app; a later clean-up may rename it).
-- 3. encounters.attending_staff_id (staff, SET NULL if the staff row is
--    deleted; the name stays in assigned_doctor, now kept by the database). It
--    must be active staff of the same hospital. hospital_clinicians(business)
--    lists the staff whose role grants the Doctor module, for Reception.
-- 4. The functions that name the table are re-created from their committed
--    definitions with the new name (and the trigger checks on TG_TABLE_NAME);
--    register_hospital_visit also takes attending_staff_id;
--    hospital_encounter_summary also returns, to a doctor, the encounter's lab
--    requests with their results and its imaging requests with their reports.
-- 5. hospital_results_back_to_doctor (AFTER UPDATE on lab_requests and
--    imaging_requests): when an order is completed and the encounter is at_lab
--    with no order still pending, the encounter returns to at_doctor and the
--    thread says so. Existing at_lab encounters with nothing pending are moved
--    the same way.
-- 6. follow_ups: version-controlled shape; doctor reads, writes and changes,
--    reception reads; unit scope; no client DELETE or TRUNCATE; anon nothing;
--    the patient foreign key becomes NO ACTION; the consistency and audit
--    triggers of the other clinical tables.
-- 7. A temporary read-only view `patients` (security_invoker, so the caller's
--    RLS applies) over encounters, for the deployed app until the new app is
--    live. carehub_20270210_drop_patients_view removes it.
--
-- WHO IS AFFECTED
-- * Hospitals: an encounter whose lab and imaging work is all done goes back to
--   the doctor (live: the at_lab encounters with nothing pending move once).
--   Reception chooses the attending doctor from a list (free text still
--   accepted when the hospital has none listed).
-- * Other business types: none.
--
-- SECURITY IMPLICATIONS
-- No access widens. hospital_clinicians returns names of staff with the Doctor
-- module, to callers with a clinical module at that hospital. The view grants
-- SELECT only, runs with the caller's rights and inherits encounters' policies.
-- follow_ups narrows from any member (and anon grants) to doctor/reception.
--
-- ROLLBACK
-- DROP VIEW patients; ALTER TABLE encounters RENAME TO patients; re-run the
-- function definitions of carehub_20270124/25/0208 (they name `patients`);
-- DROP TRIGGER hospital_results_back_to_doctor ON lab_requests, imaging_requests;
-- DROP FUNCTION hospital_results_back_to_doctor(), hospital_clinicians(uuid).
-- Keep attending_staff_id and the timestamptz columns (harmless).
-- ============================================================================


-- ── 1. Time-zone-aware times (values are UTC) ─────────────────────────────────

CREATE TABLE IF NOT EXISTS public.follow_ups (
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  patient_id      uuid,
  business_id     uuid,
  follow_up_date  text,
  clinic          text,
  reason          text,
  status          text,
  created_at      timestamp without time zone DEFAULT now(),
  CONSTRAINT follow_ups_pkey PRIMARY KEY (id),
  CONSTRAINT follow_ups_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES public.patients(id) ON DELETE CASCADE
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['patients', 'triage', 'consultations', 'prescriptions', 'lab_requests', 'lab_results', 'imaging_requests', 'patient_messages', 'follow_ups'] LOOP
    IF (SELECT data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = t AND column_name = 'created_at')
       = 'timestamp without time zone' THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN created_at TYPE timestamptz USING created_at AT TIME ZONE ''UTC''', t);
    END IF;
  END LOOP;
  IF (SELECT data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'prescriptions' AND column_name = 'dispensed_at')
     = 'timestamp without time zone' THEN
    ALTER TABLE public.prescriptions ALTER COLUMN dispensed_at TYPE timestamptz USING dispensed_at AT TIME ZONE 'UTC';
  END IF;
END $$;

-- ── 2. The rename ─────────────────────────────────────────────────────────────

ALTER TABLE public.patients RENAME TO encounters;
COMMENT ON TABLE public.encounters IS 'Hospital Model: one visit (encounter) of a client. The patient is the client (clients); clinical rows reference the encounter in their patient_id column.';

-- ── 3. Attending clinician ────────────────────────────────────────────────────

ALTER TABLE public.encounters ADD COLUMN IF NOT EXISTS attending_staff_id uuid;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'encounters_attending_staff_id_fkey') THEN
    ALTER TABLE public.encounters ADD CONSTRAINT encounters_attending_staff_id_fkey
      FOREIGN KEY (attending_staff_id) REFERENCES public.staff(id) ON DELETE SET NULL;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_encounters_attending_staff_id ON public.encounters (attending_staff_id);

-- The hospital's clinicians who can take a consultation: active staff whose role grants the Doctor module (a custom
-- role's nav, else the Doctor preset), as hospital_role_nav decides for the caller. For Reception's choice of doctor.
CREATE OR REPLACE FUNCTION public.hospital_clinicians(p_business_id uuid)
RETURNS TABLE(staff_id uuid, full_name text, role text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT s.id, coalesce(nullif(btrim(s.full_name), ''), s.email), s.role
    FROM public.staff s
   WHERE public.hospital_can(p_business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging')
     AND s.business_id = p_business_id AND s.status = 'active'
     AND CASE
           WHEN EXISTS (SELECT 1 FROM public.roles r WHERE r.business_id = s.business_id AND r.name = s.role)
             THEN EXISTS (SELECT 1 FROM public.roles r WHERE r.business_id = s.business_id AND r.name = s.role
                           AND jsonb_typeof(r.permissions -> 'nav') = 'array' AND (r.permissions -> 'nav') ? 'doctor')
           ELSE s.role = 'Doctor'
         END
   ORDER BY 2
$$;
REVOKE ALL ON FUNCTION public.hospital_clinicians(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_clinicians(uuid) TO authenticated, service_role;

-- ── 4. Functions that name the table (committed definitions, table renamed) ───

CREATE OR REPLACE FUNCTION public.hospital_visit_in_scope(p_patient_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_business uuid;
  v_unit     uuid;
BEGIN
  SELECT p.business_id, p.unit_id INTO v_business, v_unit FROM public.encounters p WHERE p.id = p_patient_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF NOT coalesce((SELECT f.restrict_to_assigned_units FROM public.hospital_facility_settings f WHERE f.business_id = v_business), false) THEN
    RETURN true;
  END IF;
  IF v_unit IS NULL OR coalesce(public.is_business_owner(v_business), false) THEN
    RETURN true;
  END IF;
  RETURN EXISTS (
    WITH RECURSIVE up AS (
      SELECT u.id, u.parent_id, 0 AS depth FROM public.hospital_units u WHERE u.id = v_unit
      UNION ALL
      SELECT u.id, u.parent_id, up.depth + 1 FROM public.hospital_units u JOIN up ON u.id = up.parent_id WHERE up.depth < 10
    )
    SELECT 1
      FROM public.hospital_staff_assignments a
      JOIN public.staff s ON s.id = a.staff_id
     WHERE a.business_id = v_business AND a.unit_id IN (SELECT id FROM up)
       AND s.status = 'active' AND lower(s.email) = lower(btrim(auth.email())));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_visit_in_scope(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_visit_in_scope(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_row_matches_patient()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_new jsonb := to_jsonb(NEW);
  v_old jsonb;
  v_patient uuid;
  v_ok boolean;
BEGIN
  IF TG_TABLE_NAME = 'encounters' THEN
    IF NEW.business_id IS NULL THEN
      RAISE EXCEPTION 'A patient must belong to a business.' USING ERRCODE = '23502';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.business_id IS DISTINCT FROM OLD.business_id THEN
      RAISE EXCEPTION 'A patient cannot be moved to another business.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  v_patient := (v_new ->> 'patient_id')::uuid;
  IF v_patient IS NULL OR NEW.business_id IS NULL THEN
    RAISE EXCEPTION 'A clinical record must name its patient and business.' USING ERRCODE = '23502';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    v_old := to_jsonb(OLD);
    IF v_new -> 'patient_id' IS DISTINCT FROM v_old -> 'patient_id' OR NEW.business_id IS DISTINCT FROM OLD.business_id
       OR v_new -> 'consultation_id' IS DISTINCT FROM v_old -> 'consultation_id'
       OR v_new -> 'lab_request_id' IS DISTINCT FROM v_old -> 'lab_request_id' THEN
      RAISE EXCEPTION 'A clinical record cannot be moved to another patient, business, consultation or request.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.encounters p WHERE p.id = v_patient AND p.business_id = NEW.business_id) INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'That patient is not a patient of this business.' USING ERRCODE = '42501';
  END IF;

  IF v_new ? 'consultation_id' AND (v_new ->> 'consultation_id') IS NOT NULL THEN
    SELECT EXISTS (SELECT 1 FROM public.consultations c
                    WHERE c.id = (v_new ->> 'consultation_id')::uuid AND c.patient_id = v_patient AND c.business_id = NEW.business_id) INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'That consultation is not this patient''s.' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_new ? 'lab_request_id' THEN
    SELECT EXISTS (SELECT 1 FROM public.lab_requests l
                    WHERE l.id = (v_new ->> 'lab_request_id')::uuid AND l.patient_id = v_patient AND l.business_id = NEW.business_id) INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'That lab request is not this patient''s.' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_row_matches_patient() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_audit_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_new     jsonb := to_jsonb(NEW);
  v_changed jsonb;
  v_actor   text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT jsonb_object_agg(o.key, o.value) INTO v_changed
      FROM jsonb_each(to_jsonb(OLD)) o
     WHERE o.value IS DISTINCT FROM (v_new -> o.key);
    IF v_changed IS NULL THEN
      RETURN NULL;
    END IF;
  END IF;

  -- The signed-in member's name (staff name, or the Owner's); none for platform staff and database jobs.
  IF auth.uid() IS NOT NULL THEN
    SELECT a.staff_name INTO v_actor FROM public.pos_actor(NEW.business_id) a LIMIT 1;
  END IF;

  INSERT INTO public.clinical_audit_log (business_id, table_name, row_id, patient_id, action, actor_id, actor_name, changed)
  VALUES (NEW.business_id, TG_TABLE_NAME, NEW.id,
          CASE WHEN TG_TABLE_NAME = 'encounters' THEN NEW.id ELSE (v_new ->> 'patient_id')::uuid END,
          lower(TG_OP), auth.uid(), v_actor, v_changed);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_audit_row() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_guard_direct_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_new jsonb := to_jsonb(NEW);
  v_old jsonb;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    v_old := to_jsonb(OLD);
  END IF;

  IF TG_TABLE_NAME = 'encounters' THEN
    IF TG_OP = 'INSERT' THEN
      IF coalesce(NEW.status, 'at_reception') NOT IN ('at_reception', 'at_triage') THEN
        RAISE EXCEPTION 'A new visit opens at reception or triage.' USING ERRCODE = '42501';
      END IF;
      RETURN NEW;
    END IF;
    -- The one direct update the deployed Triage screen makes. Everything else goes through the functions.
    IF (v_new - 'status') = (v_old - 'status') AND OLD.status = 'at_triage' AND NEW.status = 'at_doctor'
       AND public.hospital_can(NEW.business_id, 'triage') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'A visit moves along only through Reception, Triage, the Doctor, the Lab, Imaging and the Pharmacy.' USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'prescriptions' THEN
    RAISE EXCEPTION 'A prescription cannot be changed; it is dispensed in Rx Inbox.' USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'lab_requests' THEN
    IF (v_new - 'status') = (v_old - 'status') AND OLD.status = 'pending' AND NEW.status = 'completed' THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'The tests a doctor requested cannot be changed; the lab can only complete the request.' USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'imaging_requests' THEN
    IF (v_new - ARRAY['report', 'report_url', 'performed_by', 'status']) = (v_old - ARRAY['report', 'report_url', 'performed_by', 'status'])
       AND OLD.status = 'pending' AND NEW.status IN ('pending', 'completed') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'The scan a doctor requested cannot be changed, and a completed report is final.' USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'lab_results' THEN
    IF EXISTS (SELECT 1 FROM public.lab_results r WHERE r.lab_request_id = NEW.lab_request_id)
       OR NOT EXISTS (SELECT 1 FROM public.lab_requests l WHERE l.id = NEW.lab_request_id AND l.status = 'pending') THEN
      RAISE EXCEPTION 'This lab request already has its results.' USING ERRCODE = '23505';
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_guard_direct_write() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.patients_unit_and_closure()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NEW.unit_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.unit_id IS DISTINCT FROM OLD.unit_id) THEN
    IF NOT EXISTS (SELECT 1 FROM public.hospital_units u
                    WHERE u.id = NEW.unit_id AND u.business_id = NEW.business_id AND u.active
                      AND u.kind IN ('department', 'unit', 'ward', 'service_point')) THEN
      RAISE EXCEPTION 'Choose an active department or service point of this hospital.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF NEW.attending_staff_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.attending_staff_id IS DISTINCT FROM OLD.attending_staff_id) THEN
    IF NOT EXISTS (SELECT 1 FROM public.staff s
                    WHERE s.id = NEW.attending_staff_id AND s.business_id = NEW.business_id AND s.status = 'active') THEN
      RAISE EXCEPTION 'Choose a clinician of this hospital.' USING ERRCODE = '22023';
    END IF;
    NEW.assigned_doctor := (SELECT coalesce(nullif(btrim(s.full_name), ''), s.email) FROM public.staff s WHERE s.id = NEW.attending_staff_id);
  END IF;
  IF NEW.status IN ('at_reception', 'at_triage', 'at_doctor', 'at_lab', 'at_pharmacy', 'admitted') THEN
    NEW.closed_at := NULL;
  ELSIF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.closed_at := coalesce(NEW.closed_at, now());
  ELSE
    -- Status unchanged: keep the closing time, or take one the database sets on a closed visit that has none (the
    -- backfill below). Clients cannot reach this: direct visit updates are refused (hospital_guard_direct_write).
    NEW.closed_at := coalesce(OLD.closed_at, NEW.closed_at);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.patients_unit_and_closure() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.clients_refresh_patients()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF (NEW.full_name, NEW.phone, NEW.date_of_birth, NEW.gender, NEW.address, NEW.next_of_kin_name, NEW.next_of_kin_phone, NEW.insurance)
     IS DISTINCT FROM
     (OLD.full_name, OLD.phone, OLD.date_of_birth, OLD.gender, OLD.address, OLD.next_of_kin_name, OLD.next_of_kin_phone, OLD.insurance) THEN
    UPDATE public.encounters SET client_id = client_id WHERE client_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.clients_refresh_patients() FROM PUBLIC, anon, authenticated;

create or replace function public.delete_clients(p_business_id uuid, p_client_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_target     uuid[];
  v_requested  int;
  v_deletion   uuid := gen_random_uuid();
  v_actor_name text;
  v_kept       jsonb;
  v_deletable  uuid[];
  v_deleted    int := 0;
begin
  if not public.can_delete_clients(p_business_id) then
    raise exception 'DELETE_NOT_ALLOWED: only the owner, or a role allowed to delete, can delete clients' using errcode = '42501';
  end if;

  select coalesce(array_agg(distinct d), '{}') into v_target from unnest(coalesce(p_client_ids, '{}'::uuid[])) d where d is not null;
  v_requested := cardinality(v_target);
  if v_requested = 0 then
    raise exception 'DELETE_NONE: choose at least one client' using errcode = '22023';
  end if;
  if v_requested > 5000 then
    raise exception 'DELETE_TOO_MANY: delete at most 5,000 clients at a time' using errcode = '22023';
  end if;
  select coalesce(array_agg(id order by id), '{}') into v_target
    from (select id from public.clients where business_id = p_business_id and id = any (v_target) order by id for update) l;

  with reasons as (
    select c.id, c.full_name, array_remove(array[
             case when exists (select 1 from public.sales x where x.client_id = c.id) then 'sales' end,
             case when exists (select 1 from public.appointments x where x.client_id = c.id) then 'appointments' end,
             case when exists (select 1 from public.consultation_forms x where x.client_id = c.id)
                    or exists (select 1 from public.skincare_consultations x where x.client_id = c.id) then 'consultations' end,
             case when exists (select 1 from public.debts x where x.client_id = c.id) then 'debts' end,
             case when exists (select 1 from public.customer_requests x where x.client_id = c.id) then 'requests' end,
             case when exists (select 1 from public.clients x where x.global_client_id = c.id)
                    or exists (select 1 from public.client_visits x where x.global_client_id = c.id) then 'linked_records' end,
             case when exists (select 1 from public.encounters x where x.client_id = c.id) then 'hospital' end
           ], null) as why
      from public.clients c where c.id = any (v_target)
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', full_name, 'reasons', to_jsonb(why)) order by full_name) filter (where cardinality(why) > 0), '[]'),
         coalesce(array_agg(id) filter (where cardinality(why) = 0), '{}')
    into v_kept, v_deletable
    from reasons;

  if cardinality(v_deletable) > 0 then
    select coalesce(nullif(s.full_name, ''), auth.email()) into v_actor_name
      from (select 1) one left join public.staff s
        on s.business_id = p_business_id and s.status = 'active' and lower(s.email) = lower(auth.email());

    insert into public.deleted_clients (deletion_id, business_id, client_id, client_name, client, deleted_by, deleted_by_name)
    select v_deletion, c.business_id, c.id, c.full_name, to_jsonb(c), auth.uid(), v_actor_name
      from public.clients c where c.id = any (v_deletable);

    delete from public.clients where id = any (v_deletable);
    get diagnostics v_deleted = row_count;

    insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
    values (auth.uid(), case when public.is_business_owner(p_business_id) then 'owner' else 'staff' end, p_business_id,
            'clients.deleted', 'deletion', v_deletion,
            jsonb_build_object('deleted', v_deleted, 'kept', jsonb_array_length(v_kept), 'requested', v_requested));
  end if;

  return jsonb_build_object(
    'deletion_id', case when v_deleted > 0 then v_deletion end,
    'deleted', v_deleted,
    'kept', v_kept,
    'not_found', greatest(v_requested - cardinality(v_target), 0));
end $$;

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
    INSERT INTO public.encounters (business_id, client_id, reg_no, full_name, department, unit_id, attending_staff_id, assigned_doctor, pay_status, status)
    VALUES (p_business_id, v_id, v_reg, '', v_dept, v_unit, v_att,
            nullif(btrim(coalesce(v_visit ->> 'assigned_doctor', '')), ''), coalesce(nullif(btrim(v_visit ->> 'pay_status'), ''), 'Pending'), 'at_triage')
    RETURNING id INTO v_patient;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'That registration number is already in use. Clear it to have one made, or enter another.' USING ERRCODE = '23505';
  END;
  RETURN jsonb_build_object('patient_id', v_patient, 'client_id', v_id, 'reg_no', v_reg, 'status', 'at_triage', 'unit_id', v_unit, 'attending_staff_id', v_att);
END;
$$;
REVOKE ALL ON FUNCTION public.register_hospital_visit(uuid, uuid, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_hospital_visit(uuid, uuid, jsonb, jsonb) TO authenticated, service_role;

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
  INSERT INTO public.consultations (patient_id, business_id, hpi, examination, primary_diagnosis, secondary_diagnosis, clinical_notes,
                                    disposition, referral_dest, referral_reason, ward, counselling, doctor_name, performed_by, status)
  VALUES (p.id, p.business_id, coalesce(v_c ->> 'hpi', ''), coalesce(v_c ->> 'examination', ''), v_dx, coalesce(v_c ->> 'secondary_diagnosis', ''),
          coalesce(v_c ->> 'clinical_notes', ''), v_disposition, coalesce(v_c ->> 'referral_dest', ''), coalesce(v_c ->> 'referral_reason', ''),
          coalesce(v_c ->> 'ward', ''), coalesce(v_c ->> 'counselling', ''), v_doctor, v_doctor, 'completed')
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

CREATE OR REPLACE FUNCTION public.dispense_prescription(p_prescription_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  rx          public.prescriptions%ROWTYPE;
  v_by        text;
  v_status    text;
  v_pending   boolean;
  v_discharge boolean := false;
BEGIN
  SELECT * INTO rx FROM public.prescriptions WHERE id = p_prescription_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(rx.business_id, 'rx_inbox') OR NOT public.hospital_visit_in_scope(rx.patient_id) THEN
    RAISE EXCEPTION 'Only the pharmacy of this hospital can dispense this prescription.' USING ERRCODE = '42501';
  END IF;
  IF rx.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'This prescription has already been dispensed.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(rx.business_id) a LIMIT 1;
  UPDATE public.prescriptions SET status = 'dispensed', dispensed_by = coalesce(v_by, ''), dispensed_at = now() WHERE id = rx.id;
  SELECT status INTO v_status FROM public.encounters WHERE id = rx.patient_id FOR UPDATE;
  SELECT EXISTS (SELECT 1 FROM public.lab_requests x WHERE x.patient_id = rx.patient_id AND x.status IS DISTINCT FROM 'completed')
      OR EXISTS (SELECT 1 FROM public.imaging_requests x WHERE x.patient_id = rx.patient_id AND x.status IS DISTINCT FROM 'completed')
      OR EXISTS (SELECT 1 FROM public.prescriptions x WHERE x.patient_id = rx.patient_id AND x.id <> rx.id AND x.status = 'pending')
    INTO v_pending;
  IF v_status IN ('at_pharmacy', 'at_lab') AND NOT v_pending THEN
    UPDATE public.encounters SET status = 'discharged' WHERE id = rx.patient_id;
    v_discharge := true;
  END IF;
  RETURN jsonb_build_object('prescription_id', rx.id, 'dispensed_by', coalesce(v_by, ''), 'discharged', v_discharge,
                            'patient_status', CASE WHEN v_discharge THEN 'discharged' ELSE v_status END);
END;
$$;
REVOKE ALL ON FUNCTION public.dispense_prescription(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispense_prescription(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.record_hospital_triage(p_patient_id uuid, p_vitals jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p      public.encounters%ROWTYPE;
  v      jsonb := CASE WHEN jsonb_typeof(p_vitals) = 'object' THEN p_vitals ELSE '{}'::jsonb END;
  v_by   text;
  v_id   uuid;
  f      text := '';
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'triage') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'Only triage at this hospital can record vitals for this patient.' USING ERRCODE = '42501';
  END IF;
  IF p.status IS DISTINCT FROM 'at_triage' THEN
    RAISE EXCEPTION 'This patient is not waiting for triage (%).', replace(coalesce(p.status, 'no status'), '_', ' ') USING ERRCODE = '22023';
  END IF;
  SELECT k INTO f FROM jsonb_each_text(v) AS e(k, val)
   WHERE k IN ('weight', 'height', 'bp', 'pulse', 'temperature', 'rr', 'spo2', 'blood_sugar', 'chief_complaint', 'allergies')
     AND length(val) > CASE WHEN k IN ('chief_complaint', 'allergies') THEN 2000 ELSE 40 END
   LIMIT 1;
  IF f IS NOT NULL AND f <> '' THEN
    RAISE EXCEPTION 'Enter a shorter value for %.', replace(f, '_', ' ') USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(p.business_id) a LIMIT 1;
  INSERT INTO public.triage (patient_id, business_id, weight, height, bp, pulse, temperature, rr, spo2, blood_sugar,
                             chief_complaint, allergies, nurse_name, performed_by, status)
  VALUES (p.id, p.business_id, coalesce(v ->> 'weight', ''), coalesce(v ->> 'height', ''), coalesce(v ->> 'bp', ''),
          coalesce(v ->> 'pulse', ''), coalesce(v ->> 'temperature', ''), coalesce(v ->> 'rr', ''), coalesce(v ->> 'spo2', ''),
          coalesce(v ->> 'blood_sugar', ''), coalesce(v ->> 'chief_complaint', ''), coalesce(v ->> 'allergies', ''),
          coalesce(v_by, ''), coalesce(v_by, ''), 'done')
  RETURNING id INTO v_id;
  UPDATE public.encounters SET status = 'at_doctor' WHERE id = p.id;
  RETURN jsonb_build_object('triage_id', v_id, 'status', 'at_doctor');
END;
$$;
REVOKE ALL ON FUNCTION public.record_hospital_triage(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_hospital_triage(uuid, jsonb) TO authenticated, service_role;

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
  IF p_event NOT IN ('print', 'export', 'disclose') THEN
    RAISE EXCEPTION 'Only a print, an export or a disclosure can be recorded this way.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'reception', 'triage', 'doctor', 'rx_inbox', 'lab', 'imaging')
     OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'You do not have access to this visit.' USING ERRCODE = '42501';
  END IF;
  FOREACH k IN ARRAY ARRAY['format', 'recipient_kind'] LOOP
    IF jsonb_typeof(p_detail -> k) = 'string' AND (p_detail ->> k) ~ '^[a-z_]{1,30}$' THEN
      v_detail := v_detail || jsonb_build_object(k, p_detail ->> k);
    END IF;
  END LOOP;
  PERFORM public.hospital_audit(p.business_id, p_event, 'encounter', p.id::text, p.client_id, v_detail);
END;
$$;
REVOKE ALL ON FUNCTION public.record_hospital_audit_event(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_hospital_audit_event(uuid, text, jsonb) TO authenticated, service_role;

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
    'imaging', v_img);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_encounter_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_encounter_summary(uuid) TO authenticated, service_role;


-- ── 5. Back to the doctor when the results are in (owner decision, audit Q16) ─

CREATE OR REPLACE FUNCTION public.hospital_results_back_to_doctor()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_status text;
BEGIN
  IF NEW.status IS DISTINCT FROM 'completed' OR OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NULL;
  END IF;
  SELECT e.status INTO v_status FROM public.encounters e WHERE e.id = NEW.patient_id FOR UPDATE;
  IF v_status IS DISTINCT FROM 'at_lab'
     OR EXISTS (SELECT 1 FROM public.lab_requests x WHERE x.patient_id = NEW.patient_id AND x.status IS DISTINCT FROM 'completed')
     OR EXISTS (SELECT 1 FROM public.imaging_requests x WHERE x.patient_id = NEW.patient_id AND x.status IS DISTINCT FROM 'completed') THEN
    RETURN NULL;
  END IF;
  UPDATE public.encounters SET status = 'at_doctor' WHERE id = NEW.patient_id;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (NEW.patient_id, NEW.business_id, 'CareHub', 'System', 'Results', 'All results are in. The patient is back in the doctor''s queue for review.', 'results_ready');
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_results_back_to_doctor() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hospital_results_back_to_doctor ON public.lab_requests;
CREATE TRIGGER hospital_results_back_to_doctor AFTER UPDATE OF status ON public.lab_requests
  FOR EACH ROW EXECUTE FUNCTION public.hospital_results_back_to_doctor();
DROP TRIGGER IF EXISTS hospital_results_back_to_doctor ON public.imaging_requests;
CREATE TRIGGER hospital_results_back_to_doctor AFTER UPDATE OF status ON public.imaging_requests
  FOR EACH ROW EXECUTE FUNCTION public.hospital_results_back_to_doctor();

-- Encounters already waiting at the lab with nothing pending (the A53 cases) go back to the doctor once.
WITH done AS (
  SELECT e.id, e.business_id FROM public.encounters e
   WHERE e.status = 'at_lab'
     AND EXISTS (SELECT 1 FROM public.lab_requests x WHERE x.patient_id = e.id
                 UNION ALL SELECT 1 FROM public.imaging_requests x WHERE x.patient_id = e.id)
     AND NOT EXISTS (SELECT 1 FROM public.lab_requests x WHERE x.patient_id = e.id AND x.status IS DISTINCT FROM 'completed')
     AND NOT EXISTS (SELECT 1 FROM public.imaging_requests x WHERE x.patient_id = e.id AND x.status IS DISTINCT FROM 'completed')
), moved AS (
  UPDATE public.encounters e SET status = 'at_doctor' FROM done WHERE e.id = done.id RETURNING e.id, e.business_id
)
INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
SELECT id, business_id, 'CareHub', 'System', 'Results', 'All results are in. The patient is back in the doctor''s queue for review.', 'results_ready' FROM moved;

-- ── 6. follow_ups under the clinical controls ─────────────────────────────────

ALTER TABLE public.follow_ups ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "follow_ups of own business" ON public.follow_ups;
DROP POLICY IF EXISTS "follow_ups: read" ON public.follow_ups;
CREATE POLICY "follow_ups: read" ON public.follow_ups FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'reception') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "follow_ups: record" ON public.follow_ups;
CREATE POLICY "follow_ups: record" ON public.follow_ups FOR INSERT
  WITH CHECK (public.hospital_can(business_id, 'doctor') AND public.hospital_visit_in_scope(patient_id));
DROP POLICY IF EXISTS "follow_ups: change" ON public.follow_ups;
CREATE POLICY "follow_ups: change" ON public.follow_ups FOR UPDATE
  USING (public.hospital_can(business_id, 'doctor') AND public.hospital_visit_in_scope(patient_id))
  WITH CHECK (public.hospital_can(business_id, 'doctor'));
REVOKE ALL ON public.follow_ups FROM PUBLIC, anon;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.follow_ups FROM authenticated;
GRANT SELECT, INSERT, UPDATE ON public.follow_ups TO authenticated;
ALTER TABLE public.follow_ups DROP CONSTRAINT IF EXISTS follow_ups_patient_id_fkey,
  ADD CONSTRAINT follow_ups_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES public.encounters(id);
DROP TRIGGER IF EXISTS hospital_row_matches_patient ON public.follow_ups;
CREATE TRIGGER hospital_row_matches_patient BEFORE INSERT OR UPDATE ON public.follow_ups
  FOR EACH ROW EXECUTE FUNCTION public.hospital_row_matches_patient();
DROP TRIGGER IF EXISTS hospital_audit_row ON public.follow_ups;
CREATE TRIGGER hospital_audit_row AFTER INSERT OR UPDATE ON public.follow_ups
  FOR EACH ROW EXECUTE FUNCTION public.hospital_audit_row();

-- ── 7. Compatibility view for the deployed app (dropped by carehub_20270210) ──

CREATE OR REPLACE VIEW public.patients WITH (security_invoker = true) AS SELECT * FROM public.encounters;
REVOKE ALL ON public.patients FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.patients TO authenticated;
