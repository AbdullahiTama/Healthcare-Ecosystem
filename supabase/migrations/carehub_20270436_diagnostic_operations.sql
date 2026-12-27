-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270436_diagnostic_operations: priced services, direct requests, billing, quality control, equipment and
-- consumables for the laboratory (and shared with imaging, carehub_20270437)
--
-- WHY
-- The hospital laboratory already covers orders, specimens, structured results, validation, release, amendments and
-- critical alerts (carehub_20270216). It has no price list, no way to take a client without a doctor's visit, no charge
-- for a test, no quality-control record, no equipment register and no stock use.
--
-- WHAT (everything below adds to those tables; none is replaced)
-- 1. diagnostic_services: what the business sells: code, name, category, specimen, preparation, price, turnaround. The
--    clinical definition (components, units, ranges) stays the versioned lab_test.<code> entry; the code joins the two.
-- 2. create_diagnostic_request: a client of the business has tests done without seeing a doctor first. It opens a visit for
--    that client (or uses the open one) and orders through hospital_write_orders. diagnostic_requests keeps the
--    reference number and who referred the client.
-- 3. diagnostic_charges: one per ordered test or scan that has a price, at the price of that moment. Paid through an
--    ordinary sale: a line that names charge_id. The database links them and refuses a second payment. Editing the line
--    out of the sale, or deleting the sale, makes the charge payable again.
-- 4. lab_qc_controls / lab_qc_runs: the laboratory's own controls and limits. A control marked required holds back the
--    release of its test until its latest run passed and is recent enough.
-- 5. diagnostic_equipment / diagnostic_equipment_events: the register and its maintenance and calibration history.
-- 6. diagnostic_consumables / diagnostic_consumable_use: products a test uses, taken from the ordinary stock ledger once
--    per test. A shortage is recorded and can be retried; it never holds back a result.
-- 7. The person who asked for the tests is told when the results are all in (no values in the message).
-- 8. A stand-alone laboratory may keep its own catalogue: hospital_can_configure and the version guard accept the owner
--    of a business of type 'laboratory'.
--
-- DECISIONS
-- * No price, range or control limit is supplied. A test without a price makes no charge.
-- * Paying is not a condition of doing a test: results are never held back for money.
-- * Consumables are taken once per test. A repeat run is recorded as an ordinary stock adjustment.
-- * The client is the visit's client; it is not copied here, so merging two client records stays possible.
-- * Quality control is checked when a result is released, against the runs recorded by then.
--
-- SECURITY
-- * Every table: read by the members whose module it is; no direct writes; append-only histories.
-- * Prices, limits, the register and the consumable list: the owner or a hospital administrator. Runs, maintenance entries
--   and requests: the module's staff.
-- * Charges name the test, so they are read by reception, the laboratory, imaging and those who may use the till.
-- * SECURITY DEFINER functions pin search_path and are not executable by anon.
--
-- ROLLBACK
--   Drop triggers sales_link_diagnostic_charges, zz_diagnostic_order (lab_order_items, imaging_requests),
--   zz_diagnostic_done (lab_requests, imaging_requests); restore hospital_can_configure (20270208),
--   hospital_config_versions_guard (20270217) and hospital_results_back_to_doctor (20270216).
--
-- STATUS: APPLIED to production 2026-12-27 (version 20261227125035). Requires the hospital migrations to 20270220; uses 20270432 (product units) when it is there.
-- ─────────────────────────────────────────────────────────────────────────────
BEGIN;

-- ── 1. Tables ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.diagnostic_services (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  kind              text NOT NULL CHECK (kind IN ('lab', 'imaging')),
  code              text NOT NULL CHECK (code ~ '^[a-z0-9_]{1,60}$'),
  name              text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  category          text CHECK (length(category) <= 80),
  specimen          text CHECK (length(specimen) <= 80),
  modality          text CHECK (length(modality) <= 60),
  body_part         text CHECK (length(body_part) <= 60),
  preparation       text CHECK (length(preparation) <= 1000),
  price             numeric(14,2) CHECK (price >= 0),
  turnaround_hours  integer CHECK (turnaround_hours BETWEEN 1 AND 2160),
  duration_minutes  integer CHECK (duration_minutes BETWEEN 5 AND 480),
  active            boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, kind, code)
);
CREATE UNIQUE INDEX IF NOT EXISTS diagnostic_services_name_uniq ON public.diagnostic_services (business_id, kind, lower(btrim(name)));

CREATE TABLE IF NOT EXISTS public.diagnostic_requests (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  patient_id         uuid NOT NULL REFERENCES public.encounters(id),
  reference          text NOT NULL,
  opened_visit       boolean NOT NULL,
  lab_request_id     uuid REFERENCES public.lab_requests(id),
  imaging_ids        uuid[] NOT NULL DEFAULT '{}',
  referred_by        text CHECK (length(referred_by) <= 120),
  referring_facility text CHECK (length(referring_facility) <= 160),
  referral_note      text CHECK (length(referral_note) <= 1000),
  created_by         uuid,
  created_by_name    text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, reference)
);
CREATE INDEX IF NOT EXISTS diagnostic_requests_patient_idx ON public.diagnostic_requests (patient_id);
CREATE INDEX IF NOT EXISTS diagnostic_requests_lab_idx ON public.diagnostic_requests (lab_request_id);

CREATE TABLE IF NOT EXISTS public.diagnostic_charges (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  patient_id          uuid NOT NULL REFERENCES public.encounters(id),
  kind                text NOT NULL CHECK (kind IN ('lab', 'imaging')),
  lab_order_item_id   uuid UNIQUE REFERENCES public.lab_order_items(id),
  imaging_request_id  uuid UNIQUE REFERENCES public.imaging_requests(id),
  service_id          uuid REFERENCES public.diagnostic_services(id),
  description         text NOT NULL,
  price               numeric(14,2) NOT NULL CHECK (price > 0),
  status              text NOT NULL DEFAULT 'unbilled' CHECK (status IN ('unbilled', 'billed', 'waived', 'cancelled')),
  sale_id             uuid REFERENCES public.sales(id),
  billed_at           timestamptz,
  waived_reason       text CHECK (length(waived_reason) <= 300),
  waived_by_name      text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK ((lab_order_item_id IS NULL) <> (imaging_request_id IS NULL)),
  CHECK ((status = 'billed') = (sale_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS diagnostic_charges_due_idx ON public.diagnostic_charges (business_id, status, created_at);
CREATE INDEX IF NOT EXISTS diagnostic_charges_sale_idx ON public.diagnostic_charges (sale_id) WHERE sale_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.diagnostic_equipment (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('lab', 'imaging')),
  name             text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  model            text CHECK (length(model) <= 120),
  serial_no        text CHECK (length(serial_no) <= 80),
  location         text CHECK (length(location) <= 120),
  modality         text CHECK (length(modality) <= 60),
  status           text NOT NULL DEFAULT 'in_service' CHECK (status IN ('in_service', 'maintenance', 'out_of_service', 'retired')),
  maintenance_due  date,
  calibration_due  date,
  notes            text CHECK (length(notes) <= 1000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS diagnostic_equipment_name_uniq ON public.diagnostic_equipment (business_id, kind, lower(btrim(name)));

CREATE TABLE IF NOT EXISTS public.diagnostic_equipment_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  equipment_id  uuid NOT NULL REFERENCES public.diagnostic_equipment(id),
  event         text NOT NULL CHECK (event IN ('maintenance', 'calibration', 'fault', 'status', 'note')),
  done_on       date NOT NULL,
  next_due      date,
  from_status   text,
  to_status     text,
  note          text CHECK (length(note) <= 1000),
  by_id         uuid,
  by_name       text,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS diagnostic_equipment_events_idx ON public.diagnostic_equipment_events (equipment_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.lab_qc_controls (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  service_id       uuid NOT NULL REFERENCES public.diagnostic_services(id),
  equipment_id     uuid REFERENCES public.diagnostic_equipment(id),
  name             text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  lot_no           text CHECK (length(lot_no) <= 80),
  expiry_date      date,
  unit             text CHECK (length(unit) <= 30),
  low              numeric,
  high             numeric,
  valid_hours      integer CHECK (valid_hours BETWEEN 1 AND 8760),
  required         boolean NOT NULL DEFAULT false,
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (low IS NULL OR high IS NULL OR low <= high)
);
CREATE INDEX IF NOT EXISTS lab_qc_controls_service_idx ON public.lab_qc_controls (service_id) WHERE active;

-- The limits and lot in force are copied to each run, so changing a control never changes what a past run was judged by.
CREATE TABLE IF NOT EXISTS public.lab_qc_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  control_id   uuid NOT NULL REFERENCES public.lab_qc_controls(id),
  value        numeric,
  passed       boolean NOT NULL,
  low          numeric,
  high         numeric,
  lot_no       text,
  note         text CHECK (length(note) <= 1000),
  by_id        uuid,
  by_name      text,
  run_at       timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS lab_qc_runs_control_idx ON public.lab_qc_runs (control_id, run_at DESC);

CREATE TABLE IF NOT EXISTS public.diagnostic_consumables (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  service_id   uuid NOT NULL REFERENCES public.diagnostic_services(id) ON DELETE CASCADE,
  product_id   uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  qty          integer NOT NULL CHECK (qty > 0),
  entered      jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (service_id, product_id)
);

CREATE TABLE IF NOT EXISTS public.diagnostic_consumable_use (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('lab', 'imaging')),
  subject_id   uuid NOT NULL,
  service_id   uuid REFERENCES public.diagnostic_services(id) ON DELETE SET NULL,
  product_id   uuid REFERENCES public.products(id) ON DELETE SET NULL,
  description  text NOT NULL,
  qty          integer NOT NULL CHECK (qty > 0),
  status       text NOT NULL CHECK (status IN ('taken', 'short')),
  problem      text,
  movement_id  uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  taken_at     timestamptz,
  UNIQUE (subject_id, product_id)
);
CREATE INDEX IF NOT EXISTS diagnostic_consumable_use_short_idx ON public.diagnostic_consumable_use (business_id) WHERE status = 'short';

-- ── 2. Who may do what ──────────────────────────────────────────────────────
-- The owner of a stand-alone laboratory configures it like a hospital's owner does.
CREATE OR REPLACE FUNCTION public.hospital_can_configure(p_business_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT (public.hospital_member(p_business_id)
     AND (coalesce(public.is_business_owner(p_business_id), false)
          OR 'hospital-setup' = ANY (public.hospital_role_nav(p_business_id))))
     OR (auth.uid() IS NOT NULL AND p_business_id IN (SELECT public.current_business_ids())
         AND coalesce(public.is_business_owner(p_business_id), false)
         AND EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id AND b.business_type = 'laboratory'))
$$;
REVOKE ALL ON FUNCTION public.hospital_can_configure(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_can_configure(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION pg_temp.carehub_20270436_patch(p_fn regprocedure, p_from text, p_to text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v text := pg_get_functiondef(p_fn);
BEGIN
  IF position(p_to IN v) > 0 THEN RETURN; END IF;
  IF length(v) - length(replace(v, p_from, '')) <> length(p_from) THEN
    RAISE EXCEPTION 'carehub_20270436: % is not as expected; nothing was changed', p_fn;
  END IF;
  EXECUTE replace(v, p_from, p_to);
END $$;
SELECT pg_temp.carehub_20270436_patch('public.hospital_config_versions_guard()'::regprocedure,
  $f$b.business_type = 'hospital'$f$, $t$b.business_type IN ('hospital', 'laboratory')$t$);

-- Reads a charge or takes its payment: the front desk, the two services, the owner, a manager, or a role with the till.
CREATE OR REPLACE FUNCTION public.diagnostic_can_bill(p_business_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT auth.uid() IS NOT NULL AND p_business_id IN (SELECT public.current_business_ids()) AND (
    public.hospital_can(p_business_id, 'reception', 'lab', 'imaging')
    OR coalesce(public.is_business_owner(p_business_id), false)
    OR 'pos' = ANY (public.hospital_role_nav(p_business_id))
    OR EXISTS (SELECT 1 FROM public.staff s WHERE s.business_id = p_business_id AND s.status = 'active'
                 AND lower(s.email) = lower(btrim(auth.email())) AND s.role IN ('Manager', 'Pharmacist', 'Therapist', 'Cashier')
                 AND NOT EXISTS (SELECT 1 FROM public.roles r WHERE r.business_id = s.business_id AND r.name = s.role)))
$$;
REVOKE ALL ON FUNCTION public.diagnostic_can_bill(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.diagnostic_can_bill(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.diagnostic_actor_name(p_business_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT coalesce((SELECT a.staff_name FROM public.pos_actor(p_business_id) a LIMIT 1), '')
$$;
REVOKE ALL ON FUNCTION public.diagnostic_actor_name(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.diagnostic_history_guard() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  RAISE EXCEPTION 'This record cannot be changed or deleted; add a new entry.' USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION public.diagnostic_history_guard() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE t text; v_read text;
BEGIN
  FOREACH t IN ARRAY ARRAY['diagnostic_services', 'diagnostic_requests', 'diagnostic_charges', 'diagnostic_equipment', 'diagnostic_equipment_events',
                           'lab_qc_controls', 'lab_qc_runs', 'diagnostic_consumables', 'diagnostic_consumable_use'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS "%s: read" ON public.%I', t, t);
    v_read := CASE t
      WHEN 'diagnostic_services' THEN 'public.hospital_can(business_id, ''reception'', ''doctor'', ''lab'', ''imaging'') OR public.hospital_can_configure(business_id)'
      WHEN 'diagnostic_requests' THEN '(public.hospital_can(business_id, ''reception'', ''doctor'', ''lab'', ''imaging'') AND public.hospital_visit_in_scope(patient_id))'
      WHEN 'diagnostic_charges'  THEN 'public.diagnostic_can_bill(business_id)'
      WHEN 'lab_qc_controls'     THEN 'public.hospital_can(business_id, ''lab'')'
      WHEN 'lab_qc_runs'         THEN 'public.hospital_can(business_id, ''lab'')'
      WHEN 'diagnostic_equipment' THEN 'public.hospital_can(business_id, kind) OR public.hospital_can_configure(business_id)'
      WHEN 'diagnostic_consumable_use' THEN 'public.hospital_can(business_id, kind) OR public.hospital_can_configure(business_id)'
      ELSE 'public.hospital_can(business_id, ''lab'', ''imaging'') OR public.hospital_can_configure(business_id)' END;
    EXECUTE format('CREATE POLICY "%s: read" ON public.%I FOR SELECT TO authenticated USING (%s OR public.is_platform_admin())', t, t, v_read);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['diagnostic_equipment_events', 'lab_qc_runs'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS diagnostic_history_guard ON public.%I', t);
    EXECUTE format('CREATE TRIGGER diagnostic_history_guard BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.diagnostic_history_guard()', t);
  END LOOP;
END $$;

-- ── 3. The price list ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.save_diagnostic_service(p_business_id uuid, p_service jsonb)
RETURNS public.diagnostic_services LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  d jsonb := coalesce(p_service, '{}'::jsonb);
  o public.diagnostic_services%ROWTYPE;
  r public.diagnostic_services%ROWTYPE;
  t text;
BEGIN
  IF NOT coalesce(public.hospital_can_configure(p_business_id), false) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can change tests and prices.' USING ERRCODE = '42501';
  END IF;
  IF nullif(d ->> 'id', '') IS NOT NULL THEN
    SELECT * INTO o FROM public.diagnostic_services WHERE id = (d ->> 'id')::uuid AND business_id = p_business_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'That service was not found.' USING ERRCODE = '22023'; END IF;
  END IF;
  IF length(btrim(coalesce(d ->> 'name', ''))) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Enter a name of up to 120 characters.' USING ERRCODE = '22023';
  END IF;
  IF coalesce(o.kind, d ->> 'kind', '') NOT IN ('lab', 'imaging') THEN RAISE EXCEPTION 'Choose laboratory or imaging.' USING ERRCODE = '22023'; END IF;
  t := coalesce(o.code, d ->> 'code', '');
  IF t !~ '^[a-z0-9_]{1,60}$' THEN
    RAISE EXCEPTION 'Enter a code of small letters, numbers and _.' USING ERRCODE = '22023';
  END IF;
  BEGIN
    r.price := nullif(d ->> 'price', '')::numeric; r.turnaround_hours := nullif(d ->> 'turnaround_hours', '')::int;
    r.duration_minutes := nullif(d ->> 'duration_minutes', '')::int;
  EXCEPTION WHEN others THEN RAISE EXCEPTION 'Enter the price, turnaround and length as numbers.' USING ERRCODE = '22023'; END;
  IF r.price < 0 OR r.price <> round(r.price, 2) THEN RAISE EXCEPTION 'Enter a price of zero or more, in naira and kobo.' USING ERRCODE = '22023'; END IF;
  IF r.turnaround_hours NOT BETWEEN 1 AND 2160 THEN RAISE EXCEPTION 'Enter a turnaround of 1 to 2,160 hours.' USING ERRCODE = '22023'; END IF;
  IF r.duration_minutes NOT BETWEEN 5 AND 480 THEN RAISE EXCEPTION 'Enter a length of 5 to 480 minutes.' USING ERRCODE = '22023'; END IF;
  BEGIN
    INSERT INTO public.diagnostic_services AS s (id, business_id, kind, code, name, category, specimen, modality, body_part, preparation, price,
                                                 turnaround_hours, duration_minutes, active)
    VALUES (coalesce(o.id, gen_random_uuid()), p_business_id, coalesce(o.kind, d ->> 'kind'), t, btrim(d ->> 'name'), nullif(btrim(d ->> 'category'), ''),
            nullif(btrim(d ->> 'specimen'), ''), nullif(btrim(d ->> 'modality'), ''), nullif(btrim(d ->> 'body_part'), ''),
            nullif(btrim(d ->> 'preparation'), ''), r.price, r.turnaround_hours, r.duration_minutes, coalesce((d ->> 'active')::boolean, true))
    ON CONFLICT (id) DO UPDATE SET name = excluded.name, category = excluded.category, specimen = excluded.specimen, modality = excluded.modality,
      body_part = excluded.body_part, preparation = excluded.preparation, price = excluded.price, turnaround_hours = excluded.turnaround_hours,
      duration_minutes = excluded.duration_minutes, active = excluded.active, updated_at = now()
    RETURNING s.* INTO r;
  EXCEPTION
    WHEN unique_violation THEN RAISE EXCEPTION 'There is already a service with that name or code.' USING ERRCODE = '23505';
    WHEN check_violation THEN RAISE EXCEPTION 'One of the texts is too long.' USING ERRCODE = '22023';
  END;
  PERFORM public.hospital_audit(p_business_id, CASE WHEN o.id IS NULL THEN 'create' ELSE 'edit' END, 'diagnostic_service', r.id::text, NULL,
    jsonb_build_object('name', r.name, 'price', r.price, 'price_before', o.price, 'active', r.active));
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.save_diagnostic_service(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_diagnostic_service(uuid, jsonb) TO authenticated, service_role;

-- The service an ordered test or scan is: by its catalogue code, else by name. Internal.
CREATE OR REPLACE FUNCTION public.diagnostic_service_for(p_business_id uuid, p_kind text, p_key text, p_name text)
RETURNS public.diagnostic_services LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT s FROM public.diagnostic_services s
   WHERE s.business_id = p_business_id AND s.kind = p_kind AND s.active
     AND ((CASE p_kind WHEN 'lab' THEN 'lab_test.' ELSE 'imaging.' END) || s.code = p_key OR lower(btrim(s.name)) = lower(btrim(p_name)))
   ORDER BY (CASE p_kind WHEN 'lab' THEN 'lab_test.' ELSE 'imaging.' END) || s.code = p_key DESC NULLS LAST LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.diagnostic_service_for(uuid, text, text, text) FROM PUBLIC, anon, authenticated;

-- ── 4. A client's tests without a doctor's visit ────────────────────────────
-- p_lab / p_imaging: arrays of service ids. p_details: priority, notes, clinical_info, referred_by, referring_facility,
-- referral_note. p_client: a new client's details when p_client_id is null.
CREATE OR REPLACE FUNCTION public.create_diagnostic_request(p_business_id uuid, p_client_id uuid, p_client jsonb, p_services uuid[], p_details jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  d jsonb := coalesce(p_details, '{}'::jsonb);
  c public.clients%ROWTYPE;
  e public.encounters%ROWTYPE;
  s public.diagnostic_services%ROWTYPE;
  v_lab jsonb := '[]'; v_img jsonb := '[]'; v_res jsonb; v_key text; v_n int := 0;
  v_ref text; v_opened boolean := false; v_id uuid; v_img_ids uuid[];
BEGIN
  IF NOT public.hospital_can(p_business_id, 'reception', 'doctor', 'lab', 'imaging') THEN
    RAISE EXCEPTION 'You are not allowed to request tests here.' USING ERRCODE = '42501';
  END IF;
  IF coalesce(cardinality(p_services), 0) = 0 OR cardinality(p_services) > 40 THEN
    RAISE EXCEPTION 'Choose between 1 and 40 tests.' USING ERRCODE = '22023';
  END IF;
  FOR s IN SELECT x.* FROM public.diagnostic_services x WHERE x.id = ANY (p_services) AND x.business_id = p_business_id AND x.active ORDER BY x.name LOOP
    v_n := v_n + 1;
    IF NOT public.hospital_can(p_business_id, 'reception', 'doctor', s.kind) THEN
      RAISE EXCEPTION 'You are not allowed to request %.', s.name USING ERRCODE = '42501';
    END IF;
    IF NOT s.kind = ANY (public.hospital_enabled_modules(p_business_id)) THEN
      RAISE EXCEPTION 'This business does not offer %.', s.name USING ERRCODE = '22023';
    END IF;
    v_key := (CASE s.kind WHEN 'lab' THEN 'lab_test.' ELSE 'imaging.' END) || s.code;
    IF (public.hospital_active_config(p_business_id, 'terminology', v_key)).id IS NULL THEN v_key := NULL; END IF;
    IF s.kind = 'lab' THEN
      v_lab := v_lab || CASE WHEN v_key IS NULL THEN jsonb_build_object('name', s.name) ELSE jsonb_build_object('key', v_key) END;
    ELSE
      v_img := v_img || (CASE WHEN v_key IS NULL THEN jsonb_build_object('scan_type', s.name) ELSE jsonb_build_object('key', v_key) END
                         || jsonb_build_object('body_part', s.body_part, 'clinical_info', d ->> 'clinical_info'));
    END IF;
  END LOOP;
  IF v_n <> (SELECT count(DISTINCT x) FROM unnest(p_services) x) THEN
    RAISE EXCEPTION 'A test chosen is no longer offered; choose again.' USING ERRCODE = '22023';
  END IF;

  IF p_client_id IS NULL THEN
    IF length(btrim(coalesce(p_client ->> 'full_name', ''))) = 0 OR regexp_replace(coalesce(p_client ->> 'phone', ''), '[^0-9]', '', 'g') !~ '^[0-9]{7,15}$' THEN
      RAISE EXCEPTION 'Enter the client''s full name and a phone number of 7 to 15 digits.' USING ERRCODE = '22023';
    END IF;
    BEGIN
      INSERT INTO public.clients (business_id, full_name, phone, date_of_birth, gender)
      VALUES (p_business_id, btrim(p_client ->> 'full_name'), btrim(p_client ->> 'phone'), nullif(btrim(p_client ->> 'date_of_birth'), ''), nullif(btrim(p_client ->> 'gender'), ''))
      RETURNING * INTO c;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'A client with that phone number already exists. Search for them and use their record.' USING ERRCODE = '23505';
    END;
  ELSE
    SELECT * INTO c FROM public.clients WHERE id = p_client_id AND business_id = p_business_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Choose a client of this business.' USING ERRCODE = '42501'; END IF;
    IF to_jsonb(c) ->> 'merged_into_client_id' IS NOT NULL THEN
      RAISE EXCEPTION 'This record was merged into another one; use that record.' USING ERRCODE = '22023';
    END IF;
  END IF;

  SELECT * INTO e FROM public.encounters x WHERE x.client_id = c.id AND x.business_id = p_business_id
     AND x.closed_at IS NULL ORDER BY x.created_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.encounters (business_id, client_id, reg_no, full_name, department, pay_status, status, source, referral_source)
    VALUES (p_business_id, c.id, 'REG-' || to_char(now(), 'YYMMDD') || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 5)), '',
            CASE WHEN jsonb_array_length(v_lab) > 0 THEN 'Laboratory' ELSE 'Imaging' END, 'Pending', 'at_lab',
            CASE WHEN nullif(btrim(d ->> 'referred_by'), '') IS NULL THEN 'walk_in' ELSE 'referral' END, left(nullif(btrim(d ->> 'referred_by'), ''), 200))
    RETURNING * INTO e;
    v_opened := true;
  ELSIF NOT public.hospital_visit_in_scope(e.id) THEN
    RAISE EXCEPTION 'This client has an open visit in a department you are not assigned to.' USING ERRCODE = '42501';
  END IF;

  v_res := public.hospital_write_orders(e.id, NULL, jsonb_build_object('tests', v_lab, 'priority', d ->> 'priority', 'notes', d ->> 'notes'), v_img, d ->> 'clinical_info');
  v_img_ids := ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(v_res -> 'imaging_request_ids') x);
  -- An order without a clinical definition carries the scan's name as its modality; the price list knows the real one.
  UPDATE public.imaging_requests i SET modality = (public.diagnostic_service_for(p_business_id, 'imaging', NULL, i.scan_type)).modality
   WHERE i.id = ANY (v_img_ids) AND i.imaging_key IS NULL;
  v_ref := 'DX-' || to_char(now() AT TIME ZONE 'Africa/Lagos', 'YYMMDD') || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 6));
  BEGIN
    INSERT INTO public.diagnostic_requests (business_id, patient_id, reference, opened_visit, lab_request_id, imaging_ids, referred_by,
                                            referring_facility, referral_note, created_by, created_by_name)
    VALUES (p_business_id, e.id, v_ref, v_opened, (v_res ->> 'lab_request_id')::uuid, v_img_ids, nullif(btrim(d ->> 'referred_by'), ''),
            nullif(btrim(d ->> 'referring_facility'), ''), nullif(btrim(d ->> 'referral_note'), ''), auth.uid(), public.diagnostic_actor_name(p_business_id))
    RETURNING id INTO v_id;
  EXCEPTION WHEN check_violation THEN RAISE EXCEPTION 'The referral details are too long.' USING ERRCODE = '22023'; END;
  PERFORM public.hospital_audit(p_business_id, 'create', 'diagnostic_request', v_id::text, c.id, jsonb_build_object('reference', v_ref, 'tests', v_n));
  RETURN v_res || jsonb_build_object('id', v_id, 'reference', v_ref, 'client_id', c.id, 'reg_no', e.reg_no, 'opened_visit', v_opened);
END $$;
REVOKE ALL ON FUNCTION public.create_diagnostic_request(uuid, uuid, jsonb, uuid[], jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_diagnostic_request(uuid, uuid, jsonb, uuid[], jsonb) TO authenticated, service_role;

-- A visit opened only for tests ends when they are done: there is no doctor to go back to. A visit that a doctor or nurse
-- has since worked on follows the usual route. Internal.
CREATE OR REPLACE FUNCTION public.diagnostic_visit_done(p_patient_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.diagnostic_requests r WHERE r.patient_id = p_patient_id AND r.opened_visit)
     OR EXISTS (SELECT 1 FROM public.consultations x WHERE x.patient_id = p_patient_id) THEN
    RETURN false;
  END IF;
  PERFORM public.hospital_close_visit_if_done(p_patient_id);
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.diagnostic_visit_done(uuid) FROM PUBLIC, anon, authenticated;
SELECT pg_temp.carehub_20270436_patch('public.hospital_results_back_to_doctor()'::regprocedure,
  $f$IF v_status IS DISTINCT FROM 'at_lab'$f$, $t$IF v_status IS DISTINCT FROM 'at_lab' OR public.diagnostic_visit_done(NEW.patient_id)$t$);

-- Tells whoever asked for the tests that they are all in. No values and no test names.
CREATE OR REPLACE FUNCTION public.diagnostic_notify_requester()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE v_reg text;
BEGIN
  IF NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed' AND NEW.requested_by_id IS NOT NULL AND NEW.requested_by_id IS DISTINCT FROM auth.uid() THEN
    SELECT e.reg_no INTO v_reg FROM public.encounters e WHERE e.id = NEW.patient_id;
    PERFORM public.hospital_notify_member(NEW.business_id, NEW.requested_by_id, 'results_released',
      CASE TG_TABLE_NAME WHEN 'lab_requests' THEN 'Laboratory results released' ELSE 'Imaging report released' END, 'Visit ' || coalesce(v_reg, '') || ': ready for review.');
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.diagnostic_notify_requester() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS zz_diagnostic_done ON public.lab_requests;
CREATE TRIGGER zz_diagnostic_done AFTER UPDATE OF status ON public.lab_requests FOR EACH ROW EXECUTE FUNCTION public.diagnostic_notify_requester();
DROP TRIGGER IF EXISTS zz_diagnostic_done ON public.imaging_requests;
CREATE TRIGGER zz_diagnostic_done AFTER UPDATE OF status ON public.imaging_requests FOR EACH ROW EXECUTE FUNCTION public.diagnostic_notify_requester();

-- ── 5. Charges ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.diagnostic_charge_for(p_kind text, p_subject uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE v_biz uuid; v_pat uuid; v_key text; v_name text; s public.diagnostic_services%ROWTYPE; v_id uuid;
BEGIN
  IF p_kind = 'lab' THEN
    SELECT i.business_id, i.patient_id, i.test_key, i.test_name INTO v_biz, v_pat, v_key, v_name FROM public.lab_order_items i WHERE i.id = p_subject AND i.status <> 'cancelled';
  ELSE
    SELECT i.business_id, i.patient_id, i.imaging_key, i.scan_type INTO v_biz, v_pat, v_key, v_name FROM public.imaging_requests i WHERE i.id = p_subject AND i.exam_status <> 'cancelled';
  END IF;
  IF v_biz IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO s FROM public.diagnostic_service_for(v_biz, p_kind, v_key, v_name);
  IF s.id IS NULL OR coalesce(s.price, 0) = 0 THEN RETURN NULL; END IF;
  INSERT INTO public.diagnostic_charges (business_id, patient_id, kind, lab_order_item_id, imaging_request_id, service_id, description, price)
  VALUES (v_biz, v_pat, p_kind, CASE p_kind WHEN 'lab' THEN p_subject END,
          CASE p_kind WHEN 'imaging' THEN p_subject END, s.id, s.name, s.price)
  ON CONFLICT DO NOTHING RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.diagnostic_charge_for(text, uuid) FROM PUBLIC, anon, authenticated;

-- A price added after the test was ordered: charge the client's tests that have none.
CREATE OR REPLACE FUNCTION public.charge_unpriced_diagnostics(p_business_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE r record; n int := 0;
BEGIN
  IF NOT coalesce(public.hospital_can_configure(p_business_id), false) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can add charges.' USING ERRCODE = '42501';
  END IF;
  FOR r IN SELECT 'lab' k, i.id FROM public.lab_order_items i WHERE i.business_id = p_business_id AND i.created_at > now() - interval '30 days'
                AND NOT EXISTS (SELECT 1 FROM public.diagnostic_charges c WHERE c.lab_order_item_id = i.id)
           UNION ALL
           SELECT 'imaging', i.id FROM public.imaging_requests i WHERE i.business_id = p_business_id AND i.created_at > now() - interval '30 days'
                AND NOT EXISTS (SELECT 1 FROM public.diagnostic_charges c WHERE c.imaging_request_id = i.id) LOOP
    IF public.diagnostic_charge_for(r.k, r.id) IS NOT NULL THEN n := n + 1; END IF;
  END LOOP;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.charge_unpriced_diagnostics(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.charge_unpriced_diagnostics(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.waive_diagnostic_charge(p_charge_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE c public.diagnostic_charges%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.diagnostic_charges WHERE id = p_charge_id FOR UPDATE;
  IF NOT FOUND OR NOT coalesce(public.hospital_can_configure(c.business_id), false) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can waive a charge.' USING ERRCODE = '42501';
  END IF;
  IF c.status <> 'unbilled' THEN RAISE EXCEPTION 'This charge is % and cannot be waived.', c.status USING ERRCODE = '22023'; END IF;
  IF length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 3 AND 300 THEN RAISE EXCEPTION 'Enter the reason (3 to 300 characters).' USING ERRCODE = '22023'; END IF;
  UPDATE public.diagnostic_charges SET status = 'waived', waived_reason = btrim(p_reason), waived_by_name = public.diagnostic_actor_name(c.business_id) WHERE id = c.id;
  PERFORM public.hospital_audit(c.business_id, 'edit', 'diagnostic_charge', c.id::text, (SELECT e.client_id FROM public.encounters e WHERE e.id = c.patient_id), jsonb_build_object('op', 'waive', 'price', c.price));
END $$;
REVOKE ALL ON FUNCTION public.waive_diagnostic_charge(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.waive_diagnostic_charge(uuid, text) TO authenticated, service_role;

-- p_status 'unbilled' lists everything still to pay; the others the last 30 days.
CREATE OR REPLACE FUNCTION public.diagnostic_billing(p_business_id uuid, p_status text DEFAULT 'unbilled')
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN NOT public.diagnostic_can_bill(p_business_id) THEN '[]'::jsonb ELSE
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'description', c.description, 'price', c.price, 'status', c.status,
              'client_id', e.client_id, 'client_name', coalesce(cl.full_name, e.full_name), 'reg_no', e.reg_no, 'created_at', c.created_at, 'billed_at', c.billed_at,
              'sale_id', c.sale_id, 'txn_no', s.txn_no, 'refunded', coalesce(s.refunded_amount, 0), 'sale_balance', coalesce(s.balance, 0),
              'waived_reason', c.waived_reason) ORDER BY c.created_at DESC), '[]'::jsonb)
       FROM public.diagnostic_charges c JOIN public.encounters e ON e.id = c.patient_id
       LEFT JOIN public.clients cl ON cl.id = e.client_id LEFT JOIN public.sales s ON s.id = c.sale_id
      WHERE c.business_id = p_business_id AND c.status = p_status AND (p_status = 'unbilled' OR c.created_at > now() - interval '30 days')) END
$$;
REVOKE ALL ON FUNCTION public.diagnostic_billing(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.diagnostic_billing(uuid, text) TO authenticated, service_role;

-- The sale is where a charge is paid. A held sale pays nothing.
CREATE OR REPLACE FUNCTION public.sales_link_diagnostic_charges()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_done boolean := NOT coalesce(NEW.is_on_hold, false) AND coalesce(NEW.status, 'completed') = 'completed';
  v_ids uuid[] := '{}'; v_id uuid; l jsonb; c public.diagnostic_charges%ROWTYPE;
BEGIN
  IF v_done THEN
    FOR l IN SELECT x FROM jsonb_array_elements(public.sale_items_array(NEW.items)) x WHERE x ? 'charge_id' LOOP
      BEGIN v_id := (l ->> 'charge_id')::uuid; EXCEPTION WHEN others THEN v_id := NULL; END;
      SELECT * INTO c FROM public.diagnostic_charges WHERE id = v_id AND business_id = NEW.business_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'A test on this sale does not belong to this business. Remove it and add it again.' USING ERRCODE = '22023'; END IF;
      IF c.id = ANY (v_ids) OR (c.status = 'billed' AND c.sale_id <> NEW.id) THEN
        RAISE EXCEPTION '% is already paid for on another sale. Remove it from this sale.', c.description USING ERRCODE = '23505';
      END IF;
      IF c.status IN ('waived', 'cancelled') THEN
        RAISE EXCEPTION '% was % and is not to be paid. Remove it from this sale.', c.description, c.status USING ERRCODE = '22023';
      END IF;
      IF coalesce(l ->> 'qty', '') !~ '^1(\.0+)?$' OR (TG_OP = 'INSERT' AND round((l ->> 'price')::numeric, 2) IS DISTINCT FROM c.price) THEN
        RAISE EXCEPTION '% is charged once, at %.', c.description, c.price USING ERRCODE = '22023';
      END IF;
      v_ids := v_ids || c.id;
    END LOOP;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    UPDATE public.diagnostic_charges x SET sale_id = NULL, billed_at = NULL,
           status = CASE WHEN EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.id = x.lab_order_item_id AND i.status = 'cancelled')
                           OR EXISTS (SELECT 1 FROM public.imaging_requests i WHERE i.id = x.imaging_request_id AND i.exam_status = 'cancelled') THEN 'cancelled' ELSE 'unbilled' END
     WHERE x.sale_id = NEW.id AND NOT x.id = ANY (v_ids);
  END IF;
  UPDATE public.diagnostic_charges SET status = 'billed', sale_id = NEW.id, billed_at = now() WHERE id = ANY (v_ids) AND status = 'unbilled';
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.sales_link_diagnostic_charges() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS sales_link_diagnostic_charges ON public.sales;
CREATE TRIGGER sales_link_diagnostic_charges AFTER INSERT OR UPDATE OF items, status, is_on_hold ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.sales_link_diagnostic_charges();

-- ── 6. Consumables ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.save_diagnostic_consumables(p_service_id uuid, p_items jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE s public.diagnostic_services%ROWTYPE; x jsonb; v_pid uuid; v_qty numeric; v_in jsonb; v_ids uuid[] := '{}';
BEGIN
  SELECT * INTO s FROM public.diagnostic_services WHERE id = p_service_id FOR UPDATE;
  IF NOT FOUND OR NOT coalesce(public.hospital_can_configure(s.business_id), false) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can set what a test uses.' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) > 30 THEN
    RAISE EXCEPTION 'A test can use up to 30 products.' USING ERRCODE = '22023';
  END IF;
  FOR x IN SELECT v FROM jsonb_array_elements(p_items) v LOOP
    SELECT p.id INTO v_pid FROM public.products p WHERE p.id::text = x ->> 'product_id' AND p.business_id = s.business_id AND coalesce(p.category, '') <> 'Services';
    IF NOT FOUND THEN RAISE EXCEPTION 'Choose products from this business''s inventory.' USING ERRCODE = '22023'; END IF;
    IF v_pid = ANY (v_ids) THEN RAISE EXCEPTION 'Each product is listed once.' USING ERRCODE = '22023'; END IF;
    v_in := NULL;
    IF x ? 'entered' THEN
      v_in := public.product_unit_entry(s.business_id, v_pid, x -> 'entered');
      v_qty := (v_in ->> 'base_qty')::numeric;
    ELSE
      BEGIN v_qty := (x ->> 'qty')::numeric; EXCEPTION WHEN others THEN v_qty := NULL; END;
    END IF;
    IF v_qty IS NULL OR v_qty < 1 OR v_qty <> trunc(v_qty) OR v_qty > 1000000 THEN
      RAISE EXCEPTION 'Enter how many each test uses, as a whole number.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.diagnostic_consumables (business_id, service_id, product_id, qty, entered) VALUES (s.business_id, s.id, v_pid, v_qty, v_in)
    ON CONFLICT (service_id, product_id) DO UPDATE SET qty = excluded.qty, entered = excluded.entered;
    v_ids := v_ids || v_pid;
  END LOOP;
  DELETE FROM public.diagnostic_consumables WHERE service_id = s.id AND NOT product_id = ANY (v_ids);
  PERFORM public.hospital_audit(s.business_id, 'edit', 'diagnostic_service', s.id::text, NULL, jsonb_build_object('op', 'consumables', 'items', p_items));
  RETURN cardinality(v_ids);
END $$;
REVOKE ALL ON FUNCTION public.save_diagnostic_consumables(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_diagnostic_consumables(uuid, jsonb) TO authenticated, service_role;

-- Takes one use from stock: the batch that expires first when the product is tracked by batch. A refusal of the stock
-- ledger is kept on the row. Internal.
CREATE OR REPLACE FUNCTION public.diagnostic_take_stock(p_use_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE u public.diagnostic_consumable_use%ROWTYPE; v_mode text; v_batch uuid; v_mid uuid;
BEGIN
  SELECT * INTO u FROM public.diagnostic_consumable_use WHERE id = p_use_id FOR UPDATE;
  IF NOT FOUND OR u.status = 'taken' OR u.product_id IS NULL THEN RETURN false; END IF;
  BEGIN
    SELECT p.tracking_mode INTO v_mode FROM public.products p WHERE p.id = u.product_id;
    IF coalesce(v_mode, 'none') <> 'none' THEN
      SELECT b.id INTO v_batch FROM public.stock_batches b
       WHERE b.product_id = u.product_id AND b.business_id = u.business_id AND b.quantity >= u.qty AND coalesce(b.status, 'available') = 'available'
         AND (b.expiry_date IS NULL OR b.expiry_date >= current_date)
       ORDER BY b.expiry_date NULLS LAST, b.created_at LIMIT 1;
      IF v_batch IS NULL THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK: no batch in date holds enough'; END IF;
    END IF;
    v_mid := public.apply_stock_change(u.business_id, u.product_id, -u.qty, 'adjustment', v_batch, 'diagnostic_use', u.subject_id::text, u.id::text,
                                       left('Used for ' || u.description, 300), 'diagnostic_use:' || u.id::text, nullif(public.diagnostic_actor_name(u.business_id), ''));
    UPDATE public.diagnostic_consumable_use SET status = 'taken', problem = NULL, movement_id = v_mid, taken_at = now() WHERE id = u.id;
    RETURN true;
  EXCEPTION WHEN others THEN
    UPDATE public.diagnostic_consumable_use SET problem = left(SQLERRM, 300) WHERE id = u.id;
    RETURN false;
  END;
END $$;
REVOKE ALL ON FUNCTION public.diagnostic_take_stock(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.diagnostic_use_consumables(p_kind text, p_subject uuid, p_business_id uuid, p_key text, p_name text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE s public.diagnostic_services%ROWTYPE; r record;
BEGIN
  SELECT * INTO s FROM public.diagnostic_service_for(p_business_id, p_kind, p_key, p_name);
  IF s.id IS NULL THEN RETURN; END IF;
  FOR r IN INSERT INTO public.diagnostic_consumable_use (business_id, kind, subject_id, service_id, product_id, description, qty, status)
           SELECT p_business_id, p_kind, p_subject, s.id, c.product_id, s.name, c.qty, 'short' FROM public.diagnostic_consumables c WHERE c.service_id = s.id
           ON CONFLICT DO NOTHING RETURNING id LOOP
    PERFORM public.diagnostic_take_stock(r.id);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.diagnostic_use_consumables(text, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.retry_diagnostic_consumable(p_use_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE u public.diagnostic_consumable_use%ROWTYPE;
BEGIN
  SELECT * INTO u FROM public.diagnostic_consumable_use WHERE id = p_use_id;
  IF NOT FOUND OR NOT public.hospital_can(u.business_id, u.kind) THEN
    RAISE EXCEPTION 'Only the staff of this service can do this.' USING ERRCODE = '42501';
  END IF;
  RETURN public.diagnostic_take_stock(u.id);
END $$;
REVOKE ALL ON FUNCTION public.retry_diagnostic_consumable(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.retry_diagnostic_consumable(uuid) TO authenticated, service_role;

-- ── 7. Quality control ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.save_lab_qc_control(p_business_id uuid, p_control jsonb)
RETURNS public.lab_qc_controls LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE d jsonb := coalesce(p_control, '{}'); r public.lab_qc_controls%ROWTYPE; v_id uuid;
BEGIN
  IF NOT coalesce(public.hospital_can_configure(p_business_id), false) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can set quality controls.' USING ERRCODE = '42501';
  END IF;
  IF length(btrim(coalesce(d ->> 'name', ''))) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'Enter the control''s name.' USING ERRCODE = '22023'; END IF;
  BEGIN
    v_id := nullif(d ->> 'id', '')::uuid; r.service_id := nullif(d ->> 'service_id', '')::uuid; r.equipment_id := nullif(d ->> 'equipment_id', '')::uuid;
    r.expiry_date := nullif(d ->> 'expiry_date', '')::date; r.low := nullif(d ->> 'low', '')::numeric; r.high := nullif(d ->> 'high', '')::numeric;
    r.valid_hours := nullif(d ->> 'valid_hours', '')::int;
  EXCEPTION WHEN others THEN RAISE EXCEPTION 'Enter the limits, hours and date as numbers and a date.' USING ERRCODE = '22023'; END;
  IF r.low > r.high THEN RAISE EXCEPTION 'The lower limit is above the upper one.' USING ERRCODE = '22023'; END IF;
  IF r.valid_hours NOT BETWEEN 1 AND 8760 THEN RAISE EXCEPTION 'A run counts for 1 to 8,760 hours.' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.diagnostic_services s WHERE s.id = r.service_id AND s.business_id = p_business_id AND s.kind = 'lab') THEN
    RAISE EXCEPTION 'Choose the test this control is for.' USING ERRCODE = '22023';
  END IF;
  IF r.equipment_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.diagnostic_equipment x WHERE x.id = r.equipment_id AND x.business_id = p_business_id) THEN
    RAISE EXCEPTION 'Choose equipment of this business.' USING ERRCODE = '22023';
  END IF;
  IF v_id IS NULL THEN
    INSERT INTO public.lab_qc_controls (business_id, service_id, name) VALUES (p_business_id, r.service_id, btrim(d ->> 'name')) RETURNING id INTO v_id;
  END IF;
  UPDATE public.lab_qc_controls SET service_id = r.service_id, equipment_id = r.equipment_id, name = btrim(d ->> 'name'), lot_no = left(nullif(btrim(d ->> 'lot_no'), ''), 80),
         expiry_date = r.expiry_date, unit = left(nullif(btrim(d ->> 'unit'), ''), 30), low = r.low, high = r.high, valid_hours = r.valid_hours,
         required = coalesce((d ->> 'required')::boolean, false), active = coalesce((d ->> 'active')::boolean, true), updated_at = now()
   WHERE id = v_id AND business_id = p_business_id RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'That control was not found.' USING ERRCODE = '22023'; END IF;
  PERFORM public.hospital_audit(p_business_id, 'edit', 'lab_qc_control', r.id::text, NULL, to_jsonb(r) - 'business_id');
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.save_lab_qc_control(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_lab_qc_control(uuid, jsonb) TO authenticated, service_role;

-- With limits the value decides; without them the person says whether it passed.
CREATE OR REPLACE FUNCTION public.record_lab_qc_run(p_control_id uuid, p_value numeric, p_passed boolean, p_note text DEFAULT NULL)
RETURNS public.lab_qc_runs LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE q public.lab_qc_controls%ROWTYPE; r public.lab_qc_runs%ROWTYPE; v_pass boolean; v_note text := nullif(btrim(coalesce(p_note, '')), '');
BEGIN
  SELECT * INTO q FROM public.lab_qc_controls WHERE id = p_control_id;
  IF NOT FOUND OR NOT public.hospital_can(q.business_id, 'lab') THEN
    RAISE EXCEPTION 'Only the laboratory can record a control run.' USING ERRCODE = '42501';
  END IF;
  IF NOT q.active THEN RAISE EXCEPTION 'This control is switched off.' USING ERRCODE = '22023'; END IF;
  IF q.expiry_date < current_date THEN RAISE EXCEPTION 'This control expired on %. Enter the new lot first.', q.expiry_date USING ERRCODE = '22023'; END IF;
  IF q.low IS NOT NULL OR q.high IS NOT NULL THEN
    IF p_value IS NULL THEN RAISE EXCEPTION 'Enter the value measured.' USING ERRCODE = '22023'; END IF;
    v_pass := p_value >= coalesce(q.low, p_value) AND p_value <= coalesce(q.high, p_value);
  ELSE
    IF p_passed IS NULL THEN RAISE EXCEPTION 'Say whether the control passed.' USING ERRCODE = '22023'; END IF;
    v_pass := p_passed;
  END IF;
  IF NOT v_pass AND v_note IS NULL THEN RAISE EXCEPTION 'The control failed. Enter what was done about it.' USING ERRCODE = '22023'; END IF;
  IF length(v_note) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1,000 characters.' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.lab_qc_runs (business_id, control_id, value, passed, low, high, lot_no, note, by_id, by_name)
  VALUES (q.business_id, q.id, p_value, v_pass, q.low, q.high, q.lot_no, v_note, auth.uid(), public.diagnostic_actor_name(q.business_id)) RETURNING * INTO r;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.record_lab_qc_run(uuid, numeric, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_lab_qc_run(uuid, numeric, boolean, text) TO authenticated, service_role;

-- Why a service's results cannot be released now, or null. Internal.
CREATE OR REPLACE FUNCTION public.lab_qc_problem(p_service_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN r.id IS NULL THEN 'no run of the control "' || q.name || '" is recorded'
              WHEN NOT r.passed THEN 'the last run of the control "' || q.name || '" failed'
              ELSE 'the last run of the control "' || q.name || '" is more than ' || q.valid_hours || ' hours old' END
    FROM public.lab_qc_controls q
    LEFT JOIN LATERAL (SELECT x.* FROM public.lab_qc_runs x WHERE x.control_id = q.id ORDER BY x.run_at DESC LIMIT 1) r ON true
   WHERE q.service_id = p_service_id AND q.active AND q.required
     AND (r.id IS NULL OR NOT r.passed OR r.run_at < now() - make_interval(hours => q.valid_hours))
   ORDER BY q.name LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.lab_qc_problem(uuid) FROM PUBLIC, anon, authenticated;

-- ── 8. What an order sets off ───────────────────────────────────────────────
-- One trigger per table, after every other one: a charge on ordering, its cancellation, the stock used, and the
-- quality-control rule at release (raised after the change, so the whole release is undone).
CREATE OR REPLACE FUNCTION public.diagnostic_order_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE v_kind text := CASE TG_TABLE_NAME WHEN 'lab_order_items' THEN 'lab' ELSE 'imaging' END;
        n jsonb := to_jsonb(NEW); v_status text; v_old text; v_key text; v_name text; v_problem text;
BEGIN
  v_status := n ->> CASE v_kind WHEN 'lab' THEN 'status' ELSE 'exam_status' END;
  v_key := n ->> CASE v_kind WHEN 'lab' THEN 'test_key' ELSE 'imaging_key' END;
  v_name := n ->> CASE v_kind WHEN 'lab' THEN 'test_name' ELSE 'scan_type' END;
  IF TG_OP = 'INSERT' THEN
    PERFORM public.diagnostic_charge_for(v_kind, NEW.id);
    RETURN NULL;
  END IF;
  v_old := to_jsonb(OLD) ->> CASE v_kind WHEN 'lab' THEN 'status' ELSE 'exam_status' END;
  IF v_status IS NOT DISTINCT FROM v_old THEN RETURN NULL; END IF;
  IF v_status = 'cancelled' THEN
    UPDATE public.diagnostic_charges SET status = 'cancelled' WHERE (lab_order_item_id = NEW.id OR imaging_request_id = NEW.id) AND status = 'unbilled';
  ELSIF (v_kind = 'lab' AND v_status IN ('completed', 'released')) OR (v_kind = 'imaging' AND v_status = 'performed') THEN
    PERFORM public.diagnostic_use_consumables(v_kind, NEW.id, NEW.business_id, v_key, v_name);
  END IF;
  IF v_kind = 'lab' AND v_status = 'released' THEN
    v_problem := public.lab_qc_problem((public.diagnostic_service_for(NEW.business_id, 'lab', v_key, v_name)).id);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION '% cannot be released: %. Record a passing run first.', v_name, v_problem USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.diagnostic_order_changed() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS zz_diagnostic_order ON public.lab_order_items;
CREATE TRIGGER zz_diagnostic_order AFTER INSERT OR UPDATE OF status ON public.lab_order_items FOR EACH ROW EXECUTE FUNCTION public.diagnostic_order_changed();
DROP TRIGGER IF EXISTS zz_diagnostic_order ON public.imaging_requests;
CREATE TRIGGER zz_diagnostic_order AFTER INSERT OR UPDATE OF exam_status ON public.imaging_requests FOR EACH ROW EXECUTE FUNCTION public.diagnostic_order_changed();

-- ── 9. Equipment ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.save_diagnostic_equipment(p_business_id uuid, p_equipment jsonb)
RETURNS public.diagnostic_equipment LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE d jsonb := coalesce(p_equipment, '{}'); r public.diagnostic_equipment%ROWTYPE; v_id uuid := nullif(d ->> 'id', '')::uuid;
BEGIN
  IF NOT coalesce(public.hospital_can_configure(p_business_id), false) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can change the equipment list.' USING ERRCODE = '42501';
  END IF;
  IF length(btrim(coalesce(d ->> 'name', ''))) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'Enter the equipment''s name.' USING ERRCODE = '22023'; END IF;
  BEGIN
    IF v_id IS NULL THEN
      INSERT INTO public.diagnostic_equipment (business_id, kind, name) VALUES (p_business_id, d ->> 'kind', btrim(d ->> 'name')) RETURNING id INTO v_id;
    END IF;
    UPDATE public.diagnostic_equipment SET name = btrim(d ->> 'name'), model = nullif(btrim(d ->> 'model'), ''), serial_no = nullif(btrim(d ->> 'serial_no'), ''),
           location = nullif(btrim(d ->> 'location'), ''), modality = nullif(btrim(d ->> 'modality'), ''), maintenance_due = nullif(d ->> 'maintenance_due', '')::date,
           calibration_due = nullif(d ->> 'calibration_due', '')::date, notes = nullif(btrim(d ->> 'notes'), ''), updated_at = now()
     WHERE id = v_id AND business_id = p_business_id RETURNING * INTO r;
  EXCEPTION
    WHEN unique_violation THEN RAISE EXCEPTION 'There is already equipment with that name.' USING ERRCODE = '23505';
    WHEN check_violation OR not_null_violation OR invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION 'Check the equipment''s details and dates.' USING ERRCODE = '22023';
  END;
  IF r.id IS NULL THEN RAISE EXCEPTION 'That equipment was not found.' USING ERRCODE = '22023'; END IF;
  PERFORM public.hospital_audit(p_business_id, 'edit', 'diagnostic_equipment', r.id::text, NULL, to_jsonb(r) - 'business_id');
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.save_diagnostic_equipment(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_diagnostic_equipment(uuid, jsonb) TO authenticated, service_role;

-- p_entry: event, done_on, next_due, status, note.
CREATE OR REPLACE FUNCTION public.record_equipment_event(p_equipment_id uuid, p_entry jsonb)
RETURNS public.diagnostic_equipment LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE q public.diagnostic_equipment%ROWTYPE; v_ev text := p_entry ->> 'event'; v_on date; v_next date;
        v_to text := nullif(p_entry ->> 'status', ''); v_note text := nullif(btrim(p_entry ->> 'note'), '');
BEGIN
  SELECT * INTO q FROM public.diagnostic_equipment WHERE id = p_equipment_id FOR UPDATE;
  IF NOT FOUND OR NOT (public.hospital_can(q.business_id, q.kind) OR coalesce(public.hospital_can_configure(q.business_id), false)) THEN
    RAISE EXCEPTION 'Only the staff of this service can record this.' USING ERRCODE = '42501';
  END IF;
  BEGIN v_on := coalesce(nullif(p_entry ->> 'done_on', '')::date, current_date); v_next := nullif(p_entry ->> 'next_due', '')::date;
  EXCEPTION WHEN others THEN RAISE EXCEPTION 'Enter valid dates.' USING ERRCODE = '22023'; END;
  IF coalesce(v_ev, '') NOT IN ('maintenance', 'calibration', 'fault', 'status', 'note') THEN RAISE EXCEPTION 'Choose what was done.' USING ERRCODE = '22023'; END IF;
  IF v_on > current_date + 1 THEN RAISE EXCEPTION 'The date done cannot be in the future.' USING ERRCODE = '22023'; END IF;
  IF v_next <= v_on THEN RAISE EXCEPTION 'The next date must be after the date done.' USING ERRCODE = '22023'; END IF;
  IF v_to IS NOT NULL AND v_to NOT IN ('in_service', 'maintenance', 'out_of_service', 'retired') THEN RAISE EXCEPTION 'Choose the equipment''s status.' USING ERRCODE = '22023'; END IF;
  IF v_ev IN ('fault', 'note') AND v_note IS NULL THEN RAISE EXCEPTION 'Enter a note.' USING ERRCODE = '22023'; END IF;
  IF length(v_note) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1,000 characters.' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.diagnostic_equipment_events (business_id, equipment_id, event, done_on, next_due, from_status, to_status, note, by_id, by_name)
  VALUES (q.business_id, q.id, v_ev, v_on, v_next, q.status, coalesce(v_to, q.status), v_note, auth.uid(), public.diagnostic_actor_name(q.business_id));
  UPDATE public.diagnostic_equipment SET status = coalesce(v_to, status), updated_at = now(),
         maintenance_due = CASE WHEN v_ev = 'maintenance' THEN v_next ELSE maintenance_due END,
         calibration_due = CASE WHEN v_ev = 'calibration' THEN v_next ELSE calibration_due END
   WHERE id = q.id RETURNING * INTO q;
  RETURN q;
END $$;
REVOKE ALL ON FUNCTION public.record_equipment_event(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_equipment_event(uuid, jsonb) TO authenticated, service_role;

-- ── 10. What the queue shows beside each request ────────────────────────────
CREATE OR REPLACE FUNCTION public.diagnostic_lab_extras(p_business_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN NOT public.hospital_can(p_business_id, 'lab') THEN '{}'::jsonb ELSE
    (SELECT coalesce(jsonb_object_agg(l.id, jsonb_build_object(
        'reference', q.reference, 'referred_by', q.referred_by, 'referring_facility', q.referring_facility,
        'accessions', (SELECT coalesce(jsonb_agg(s.accession_no), '[]'::jsonb) FROM public.lab_specimens s WHERE s.lab_request_id = l.id),
        'due_at', (SELECT min(i.created_at + make_interval(hours => (public.diagnostic_service_for(l.business_id, 'lab', i.test_key, i.test_name)).turnaround_hours))
                     FROM public.lab_order_items i WHERE i.lab_request_id = l.id AND i.status NOT IN ('released', 'reviewed', 'cancelled')),
        'billing', (SELECT CASE WHEN count(*) = 0 THEN 'none' WHEN bool_or(c.status = 'unbilled') THEN CASE WHEN bool_or(c.status = 'billed') THEN 'part' ELSE 'unpaid' END
                                WHEN bool_or(coalesce(s.balance, 0) > 0) THEN 'credit' ELSE 'paid' END
                      FROM public.diagnostic_charges c JOIN public.lab_order_items i ON i.id = c.lab_order_item_id LEFT JOIN public.sales s ON s.id = c.sale_id
                     WHERE i.lab_request_id = l.id AND c.status <> 'cancelled'))), '{}'::jsonb)
       FROM public.lab_requests l LEFT JOIN public.diagnostic_requests q ON q.lab_request_id = l.id
      WHERE l.business_id = p_business_id AND public.hospital_visit_in_scope(l.patient_id) AND (l.status = 'pending' OR l.created_at > now() - interval '30 days')) END
$$;
REVOKE ALL ON FUNCTION public.diagnostic_lab_extras(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.diagnostic_lab_extras(uuid) TO authenticated, service_role;

DROP FUNCTION pg_temp.carehub_20270436_patch(regprocedure, text, text);

COMMIT;
