-- ============================================================================
-- Hospital Model: prescription and hospital pharmacy. Signed prescriptions with
-- one row per medicine; pharmacist review (verify, clarify, reject) and the
-- prescriber's answer or cancellation; dispensing events (supplied, partial,
-- unavailable) taken from the hospital's stock through the stock ledger; the
-- patient's medication record; the table for future medication administration
-- (docs/architecture/Hospital-Pharmacy.md)
--
-- STATUS: APPLIED 2026-11-30 as versions 20261130110751, 20261130111026,
--   20261130111232 and 20261130111345 (four parts, statements unchanged, whole-
--   line comments removed). Pre-check: complete_hospital_consultation,
--   hospital_patient_timeline, dispense_prescription and apply_stock_change
--   matched their committed definitions; the movement check had exactly the 11
--   earlier types; the new tables and columns were absent. After: all 16
--   function bodies match this file; apply_stock_change unchanged; the 2 earlier
--   prescriptions have their 3 items; the movement check allows dispense; the
--   only policy left on prescriptions is read.
--   Live probe (rolled back) as the QA hospital's real roles: the doctor's lines
--   without a quantity refused, then a consultation prescribed two stocked
--   products and a typed medicine (visit at the pharmacy); the doctor could not
--   review or dispense; the nurse saw no items, could not review, and could not
--   insert a prescription; the pharmacist saw it pending, could not dispense
--   before verifying, prescribe, ask without a question, or answer for the
--   doctor; the doctor saw the query and answered; the pharmacist verified,
--   dispensed one item in full and one in part (partially dispensed), was
--   refused over-supply and an unreasoned "unavailable", then finished
--   (dispensed, visit discharged). The trace: 3 items, reviews clarification
--   requested / answered / verified, 4 events, 3 with stock movements (stock
--   152 -> 149 and 60 -> 58, movements dispense / hospital_dispense), signed
--   by the doctor with role. Audit: sign, approve, edit, approve, release,
--   release, view. A closed prescription refused more dispensing. Another
--   hospital's owner saw no items, events or queue and was refused the trace
--   and review. The hospital owner could not update a prescription or item; the
--   database owner could not edit an item or what was prescribed, reopen the
--   prescription, or delete an event. No probe rows left; stock unchanged.
--   Tested on PGlite with the live stock ledger
--   (apps/carefind/src/test/hospital/hospitalPharmacy.db.test.js).
--
-- FIX
-- ---
-- 1. Three medication events are kept apart: prescribing (prescriptions +
--    prescription_items), dispensing (dispensing_events) and administration
--    (medication_administrations). None is a status of another.
-- 2. prescription_items: medicine (and the hospital's own product, by id; no
--    product record is copied), generic name, strength, dosage form, dose,
--    route, frequency, duration, quantity, instructions. Earlier
--    prescriptions are given items from their medicines list (quantity
--    unknown). Items never change (any path).
-- 3. prescriptions gain the prescriber (user, staff, role), signed_at, the
--    setting (take_home, or ward for an admitted patient), the prescription it
--    replaces, and a pharmacy status: pending -> verified -> partially_dispensed
--    -> dispensed; clarification_requested; rejected; cancelled. Only those
--    status fields can change, and only through the functions; what was
--    prescribed and by whom never changes (prescriptions_signed_guard).
-- 4. Prescribing: complete_hospital_consultation (unchanged signature) and
--    issue_prescription (a doctor, an open visit; optionally replacing a
--    prescription not yet dispensed from) write through
--    hospital_write_prescription. The structured form requires quantity, dose
--    and frequency on every line.
-- 5. Review: review_prescription (pharmacy: verify; clarify with a question;
--    reject with a reason) and respond_prescription_review (doctor: answer;
--    cancel with a reason). Each is a prescription_reviews row.
-- 6. Dispensing: dispense_prescription_items (pharmacy, verified or partly
--    dispensed only): per item a quantity up to what is still to supply, from
--    the prescribed product or another the pharmacist names (and a batch for a
--    batch-tracked product), taken through apply_stock_change with the new
--    movement type 'dispense' (key dispense:<event>), never more than on hand;
--    or "unavailable" with a reason. The prescription becomes partially
--    dispensed, then dispensed when every item is supplied or unavailable, and
--    the visit is discharged when nothing else is open (the earlier rule).
--    dispense_prescription (the earlier one-step call) stays for the deployed
--    screen: it records the rest as dispensed without stock, and says so.
-- 7. medication_administrations: the structure for the inpatient module (given,
--    held, refused, omitted, not available, against the item); no writer yet.
-- 8. Reads: hospital_pharmacy_queue, hospital_prescription_detail (the full
--    trace: patient, visit, consultation, prescriber, items, reviews,
--    dispensing events with their stock movements), hospital_prescription_
--    queries (doctors), hospital_patient_medications. The timeline shows each
--    dispensing event and review.
--
-- SECURITY IMPLICATIONS
-- Doctors prescribe and answer; only the pharmacy reviews and dispenses; nobody
-- changes a signed prescription or its items. Stock moves only through the
-- ledger, inside the hospital, keyed per event. New tables: RLS, no anon, no
-- client writes; reads follow the doctor and pharmacy modules and the unit
-- scope. stock_movements_type_check gains 'dispense'.
--
-- ROLLBACK
-- Re-run dispense_prescription (carehub_20270209), complete_hospital_
-- consultation and hospital_patient_timeline (carehub_20270213), the
-- prescriptions policies (carehub_20270208); restore the movement-type check
-- without 'dispense' once no movement uses it; DROP the new functions; keep the
-- tables and columns (clinical and stock evidence).
-- ============================================================================

-- ── 1. Stock ledger: hospital dispensing is its own movement type ────────────

ALTER TABLE public.stock_movements DROP CONSTRAINT IF EXISTS stock_movements_type_check;
ALTER TABLE public.stock_movements ADD CONSTRAINT stock_movements_type_check
  CHECK (movement_type = ANY (ARRAY['opening'::text, 'purchase_receipt'::text, 'sale'::text, 'sale_reversal'::text, 'return_restock'::text,
         'return_writeoff'::text, 'adjustment'::text, 'write_off'::text, 'transfer'::text, 'tracking_change'::text, 'correction'::text,
         'dispense'::text]));

-- ── 2. Prescriptions: signed by the prescriber, then a pharmacy status ───────

ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS prescriber_user_id uuid;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS prescriber_staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS prescriber_role text;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS signed_at timestamptz;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS setting text NOT NULL DEFAULT 'take_home';
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS replaces_prescription_id uuid REFERENCES public.prescriptions(id);
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS reviewed_by_name text;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS closed_at timestamptz;
UPDATE public.prescriptions SET signed_at = created_at WHERE signed_at IS NULL;
UPDATE public.prescriptions SET closed_at = coalesce(dispensed_at, created_at) WHERE status = 'dispensed' AND closed_at IS NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'prescriptions_status_check') THEN
    ALTER TABLE public.prescriptions ADD CONSTRAINT prescriptions_status_check CHECK (status IN
      ('pending', 'verified', 'clarification_requested', 'rejected', 'cancelled', 'partially_dispensed', 'dispensed'));
    ALTER TABLE public.prescriptions ADD CONSTRAINT prescriptions_setting_check CHECK (setting IN ('take_home', 'ward'));
  END IF;
END $$;

-- What was prescribed and by whom never changes, by any path (the database owner included); only the pharmacy status
-- moves, through the functions below. Corrections are a new prescription that replaces this one.
CREATE OR REPLACE FUNCTION public.prescriptions_signed_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A prescription cannot be deleted; it is cancelled with a reason.' USING ERRCODE = '42501';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'dispensed_by', 'dispensed_at', 'reviewed_by_name', 'reviewed_at', 'closed_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'dispensed_by', 'dispensed_at', 'reviewed_by_name', 'reviewed_at', 'closed_at']) THEN
    RAISE EXCEPTION 'A signed prescription cannot be changed; the doctor cancels it and writes a new one.' USING ERRCODE = '42501';
  END IF;
  IF OLD.status IN ('dispensed', 'cancelled') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'This prescription is closed (%).', OLD.status USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.prescriptions_signed_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS prescriptions_signed_guard ON public.prescriptions;
CREATE TRIGGER prescriptions_signed_guard BEFORE UPDATE OR DELETE ON public.prescriptions
  FOR EACH ROW EXECUTE FUNCTION public.prescriptions_signed_guard();

-- Prescriptions are written only through the functions from now on (the app has used them since Phase 0/1).
DROP POLICY IF EXISTS "prescriptions: prescribe" ON public.prescriptions;
DROP POLICY IF EXISTS "prescriptions: dispense" ON public.prescriptions;
REVOKE INSERT, UPDATE ON public.prescriptions FROM authenticated;

-- ── 3. Prescription items (what was prescribed, one row per medicine) ────────

CREATE TABLE IF NOT EXISTS public.prescription_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id  uuid NOT NULL REFERENCES public.prescriptions(id),
  patient_id       uuid NOT NULL REFERENCES public.encounters(id),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  line_no          integer NOT NULL,
  product_id       uuid,
  medicine_name    text NOT NULL CHECK (btrim(medicine_name) <> '' AND length(medicine_name) <= 200),
  generic_name     text CHECK (generic_name IS NULL OR length(generic_name) <= 200),
  strength         text CHECK (strength IS NULL OR length(strength) <= 60),
  dosage_form      text CHECK (dosage_form IS NULL OR length(dosage_form) <= 60),
  dose             text CHECK (dose IS NULL OR length(dose) <= 100),
  route            text CHECK (route IS NULL OR length(route) <= 60),
  frequency        text CHECK (frequency IS NULL OR length(frequency) <= 100),
  duration         text CHECK (duration IS NULL OR length(duration) <= 100),
  quantity         integer CHECK (quantity IS NULL OR quantity BETWEEN 1 AND 100000),
  instructions     text CHECK (instructions IS NULL OR length(instructions) <= 1000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT prescription_items_line UNIQUE (prescription_id, line_no)
);
CREATE INDEX IF NOT EXISTS prescription_items_patient_idx ON public.prescription_items (patient_id);

-- Earlier prescriptions get their items from the medicines list they were written with (quantity unknown; the product
-- only when the line named a product of the same hospital).
INSERT INTO public.prescription_items (prescription_id, patient_id, business_id, line_no, product_id, medicine_name, generic_name,
                                       dose, route, frequency, duration, instructions, created_at)
SELECT r.id, r.patient_id, r.business_id, m.n,
       (SELECT pr.id FROM public.products pr
         WHERE pr.business_id = r.business_id AND m.x ->> 'id' ~* '^[0-9a-f-]{36}$' AND pr.id = (m.x ->> 'id')::uuid),
       left(coalesce(nullif(btrim(m.x ->> 'name'), ''), 'Medicine'), 200), nullif(left(btrim(coalesce(m.x ->> 'generic_name', '')), 200), ''),
       nullif(left(btrim(coalesce(m.x ->> 'dose', '')), 100), ''), nullif(left(btrim(coalesce(m.x ->> 'route', '')), 60), ''),
       nullif(left(btrim(coalesce(m.x ->> 'freq', m.x ->> 'frequency', '')), 100), ''), nullif(left(btrim(coalesce(m.x ->> 'dur', m.x ->> 'duration', '')), 100), ''),
       nullif(left(btrim(coalesce(m.x ->> 'instructions', '')), 1000), ''), coalesce(r.created_at, now())
  FROM public.prescriptions r
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.medicines) = 'array' THEN r.medicines ELSE '[]'::jsonb END) WITH ORDINALITY AS m(x, n)
 WHERE r.patient_id IS NOT NULL AND r.business_id IS NOT NULL AND jsonb_typeof(m.x) = 'object'
   AND NOT EXISTS (SELECT 1 FROM public.prescription_items i WHERE i.prescription_id = r.id);

-- ── 4. Pharmacist review and dispensing events (kept apart from prescribing) ─
-- Their times are when each event happened (clock_timestamp), so events written in one call keep their order.

CREATE TABLE IF NOT EXISTS public.prescription_reviews (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id  uuid NOT NULL REFERENCES public.prescriptions(id),
  patient_id       uuid NOT NULL REFERENCES public.encounters(id),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  action           text NOT NULL CHECK (action IN ('verified', 'clarification_requested', 'clarification_answered', 'rejected', 'cancelled')),
  note             text CHECK (note IS NULL OR length(note) <= 1000),
  by_id            uuid,
  by_name          text,
  by_role          text,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT prescription_reviews_note CHECK (action = 'verified' OR nullif(btrim(coalesce(note, '')), '') IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS prescription_reviews_rx_idx ON public.prescription_reviews (prescription_id);

CREATE TABLE IF NOT EXISTS public.dispensing_events (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id    uuid NOT NULL REFERENCES public.prescriptions(id),
  item_id            uuid NOT NULL REFERENCES public.prescription_items(id),
  patient_id         uuid NOT NULL REFERENCES public.encounters(id),
  business_id        uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  kind               text NOT NULL CHECK (kind IN ('dispensed', 'unavailable')),
  quantity           integer CHECK (quantity IS NULL OR quantity > 0),
  product_id         uuid,
  batch_id           uuid,
  stock_movement_id  uuid,
  reason             text CHECK (reason IS NULL OR length(reason) <= 500),
  note               text CHECK (note IS NULL OR length(note) <= 500),
  dispensed_by_id    uuid,
  dispensed_by_name  text,
  dispensed_role     text,
  created_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT dispensing_events_unavailable_reason CHECK (kind <> 'unavailable' OR nullif(btrim(coalesce(reason, '')), '') IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS dispensing_events_rx_idx ON public.dispensing_events (prescription_id);
CREATE INDEX IF NOT EXISTS dispensing_events_item_idx ON public.dispensing_events (item_id);

-- ── 5. Medication administration (for the inpatient module) ──────────────────
-- A separate record of each dose given (or held, refused, omitted) on the ward, against the prescription item it
-- fulfils. Only the structure is created here: no function writes it yet, and clients cannot. The inpatient module
-- will add the charting functions (who may administer, schedules) on this table.
CREATE TABLE IF NOT EXISTS public.medication_administrations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id          uuid NOT NULL REFERENCES public.prescription_items(id),
  prescription_id  uuid NOT NULL REFERENCES public.prescriptions(id),
  patient_id       uuid NOT NULL REFERENCES public.encounters(id),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  scheduled_for    timestamptz,
  administered_at  timestamptz,
  outcome          text NOT NULL CHECK (outcome IN ('given', 'held', 'refused', 'omitted', 'not_available')),
  dose_given       text CHECK (dose_given IS NULL OR length(dose_given) <= 100),
  route            text CHECK (route IS NULL OR length(route) <= 60),
  reason           text CHECK (reason IS NULL OR length(reason) <= 500),
  recorded_by_id   uuid,
  recorded_by_name text,
  recorded_role    text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT medication_administrations_reason CHECK (outcome = 'given' OR nullif(btrim(coalesce(reason, '')), '') IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS medication_administrations_item_idx ON public.medication_administrations (item_id);

-- ── 6. Shared controls of the new tables ─────────────────────────────────────

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['prescription_items', 'prescription_reviews', 'dispensing_events', 'medication_administrations'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT ON public.%I TO service_role', t);
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_clinical_row_immutable ON public.%I', t);
    EXECUTE format('CREATE TRIGGER hospital_clinical_row_immutable BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_clinical_row_immutable()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_row_matches_patient ON public.%I', t);
    EXECUTE format('CREATE TRIGGER hospital_row_matches_patient BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_row_matches_patient()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_audit_row ON public.%I', t);
    EXECUTE format('CREATE TRIGGER hospital_audit_row AFTER INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_audit_row()', t);
  END LOOP;
END $$;

DROP POLICY IF EXISTS "prescription_items: read" ON public.prescription_items;
CREATE POLICY "prescription_items: read" ON public.prescription_items FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'rx_inbox') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "prescription_reviews: read" ON public.prescription_reviews;
CREATE POLICY "prescription_reviews: read" ON public.prescription_reviews FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'rx_inbox') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "dispensing_events: read" ON public.dispensing_events;
CREATE POLICY "dispensing_events: read" ON public.dispensing_events FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'rx_inbox') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "medication_administrations: read" ON public.medication_administrations;
CREATE POLICY "medication_administrations: read" ON public.medication_administrations FOR SELECT
  USING ((public.hospital_can(business_id, 'triage', 'doctor', 'rx_inbox') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());

-- ── 7. Prescribing ───────────────────────────────────────────────────────────

-- Writes a signed prescription and its items for a visit (setting: ward for an admitted patient or a consultation
-- that admits; else take-home). Internal: the callers (complete_hospital_consultation,
-- issue_prescription) check that the caller is a doctor of the hospital with the visit in scope.
-- Each item: name (or product_id of a product of this hospital, whose name is used), generic_name, strength,
-- dosage_form, dose, route, frequency (or freq), duration (or dur), quantity, instructions. The structured form sends
-- quantity on every line, and then dose, frequency and quantity are required on every line; a list without any
-- quantity (the earlier consultation form) is accepted with the quantity unknown.
CREATE OR REPLACE FUNCTION public.hospital_write_prescription(p_patient_id uuid, p_consultation_id uuid, p_items jsonb, p_notes text,
                                                              p_replaces uuid DEFAULT NULL, p_setting text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p          public.encounters%ROWTYPE;
  v_items    jsonb := CASE WHEN jsonb_typeof(p_items) = 'array' THEN p_items ELSE '[]'::jsonb END;
  v_struct   boolean;
  x          jsonb;
  v_n        int := 0;
  v_pid      uuid;
  v_name     text;
  v_qty      int;
  v_rx       uuid;
  v_by       text;
  v_sid      uuid;
  v_clean    jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id;
  IF jsonb_array_length(v_items) < 1 OR jsonb_array_length(v_items) > 30 THEN
    RAISE EXCEPTION 'A prescription has 1 to 30 medicines.' USING ERRCODE = '22023';
  END IF;
  v_struct := EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) e WHERE jsonb_typeof(e) = 'object' AND e ? 'quantity');
  FOR x IN SELECT e FROM jsonb_array_elements(v_items) e LOOP
    v_n := v_n + 1;
    IF jsonb_typeof(x) <> 'object' THEN
      RAISE EXCEPTION 'Medicine % is not readable.', v_n USING ERRCODE = '22023';
    END IF;
    v_pid := NULL;
    IF coalesce(x ->> 'product_id', x ->> 'id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT pr.id, pr.name INTO v_pid, v_name FROM public.products pr
       WHERE pr.id = coalesce(x ->> 'product_id', x ->> 'id')::uuid AND pr.business_id = p.business_id;
      IF v_pid IS NULL AND x ? 'product_id' THEN
        RAISE EXCEPTION 'Medicine % is not a product of this hospital.', v_n USING ERRCODE = '22023';
      END IF;
    END IF;
    v_name := coalesce(nullif(btrim(coalesce(x ->> 'name', '')), ''), v_name);
    IF v_name IS NULL THEN
      RAISE EXCEPTION 'Name medicine %.', v_n USING ERRCODE = '22023';
    END IF;
    v_qty := NULL;
    IF v_struct THEN
      IF coalesce(x ->> 'quantity', '') !~ '^[0-9]{1,6}$' OR (x ->> 'quantity')::int NOT BETWEEN 1 AND 100000 THEN
        RAISE EXCEPTION 'Enter the quantity to supply for %, as a whole number.', v_name USING ERRCODE = '22023';
      END IF;
      v_qty := (x ->> 'quantity')::int;
      IF nullif(btrim(coalesce(x ->> 'dose', '')), '') IS NULL OR nullif(btrim(coalesce(x ->> 'frequency', x ->> 'freq', '')), '') IS NULL THEN
        RAISE EXCEPTION 'Enter the dose and frequency for %.', v_name USING ERRCODE = '22023';
      END IF;
    END IF;
    v_clean := v_clean || jsonb_build_object(
      'line_no', v_n, 'product_id', v_pid, 'name', btrim(v_name), 'generic_name', nullif(btrim(coalesce(x ->> 'generic_name', '')), ''),
      'strength', nullif(btrim(coalesce(x ->> 'strength', '')), ''), 'dosage_form', nullif(btrim(coalesce(x ->> 'dosage_form', '')), ''),
      'dose', nullif(btrim(coalesce(x ->> 'dose', '')), ''), 'route', nullif(btrim(coalesce(x ->> 'route', '')), ''),
      'frequency', nullif(btrim(coalesce(x ->> 'frequency', x ->> 'freq', '')), ''), 'duration', nullif(btrim(coalesce(x ->> 'duration', x ->> 'dur', '')), ''),
      'quantity', v_qty, 'instructions', nullif(btrim(coalesce(x ->> 'instructions', '')), ''));
  END LOOP;
  SELECT a.staff_name, a.staff_id INTO v_by, v_sid FROM public.pos_actor(p.business_id) a LIMIT 1;
  -- medicines keeps the list in the earlier shape for the screens and reads that use it.
  INSERT INTO public.prescriptions (patient_id, consultation_id, business_id, patient_name, doctor_name, medicines, notes, status,
                                    prescriber_user_id, prescriber_staff_id, prescriber_role, signed_at, setting, replaces_prescription_id)
  VALUES (p.id, p_consultation_id, p.business_id, p.full_name, coalesce(v_by, 'Doctor'),
          (SELECT jsonb_agg(jsonb_build_object('id', c ->> 'product_id', 'name', c ->> 'name', 'generic_name', c ->> 'generic_name', 'strength', c ->> 'strength',
                  'dosage_form', c ->> 'dosage_form', 'dose', c ->> 'dose', 'route', c ->> 'route', 'freq', c ->> 'frequency', 'dur', c ->> 'duration',
                  'quantity', c -> 'quantity', 'instructions', c ->> 'instructions')) FROM jsonb_array_elements(v_clean) c),
          coalesce(p_notes, ''), 'pending', auth.uid(), v_sid, public.hospital_my_role_label(p.business_id), now(),
          coalesce(p_setting, CASE WHEN p.status = 'admitted' THEN 'ward' ELSE 'take_home' END), p_replaces)
  RETURNING id INTO v_rx;
  INSERT INTO public.prescription_items (prescription_id, patient_id, business_id, line_no, product_id, medicine_name, generic_name, strength,
                                         dosage_form, dose, route, frequency, duration, quantity, instructions)
  SELECT v_rx, p.id, p.business_id, (c ->> 'line_no')::int, (c ->> 'product_id')::uuid, c ->> 'name', c ->> 'generic_name', c ->> 'strength',
         c ->> 'dosage_form', c ->> 'dose', c ->> 'route', c ->> 'frequency', c ->> 'duration', (c ->> 'quantity')::int, c ->> 'instructions'
    FROM jsonb_array_elements(v_clean) c;
  PERFORM public.hospital_audit(p.business_id, 'sign', 'prescription', v_rx::text, p.client_id, jsonb_build_object('op', 'prescribe'));
  RETURN v_rx;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_write_prescription(uuid, uuid, jsonb, text, uuid, text) FROM PUBLIC, anon, authenticated;

-- When a prescription closes: a visit waiting only for the pharmacy (or the lab, all done) is discharged once nothing
-- else is open for it (the rule of dispense_prescription since Phase 0). Internal.
CREATE OR REPLACE FUNCTION public.hospital_close_visit_if_done(p_patient_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status INTO v_status FROM public.encounters WHERE id = p_patient_id FOR UPDATE;
  IF v_status IN ('at_pharmacy', 'at_lab')
     AND NOT EXISTS (SELECT 1 FROM public.lab_requests x WHERE x.patient_id = p_patient_id AND x.status IS DISTINCT FROM 'completed')
     AND NOT EXISTS (SELECT 1 FROM public.imaging_requests x WHERE x.patient_id = p_patient_id AND x.status IS DISTINCT FROM 'completed')
     AND NOT EXISTS (SELECT 1 FROM public.prescriptions x WHERE x.patient_id = p_patient_id
                      AND x.status IN ('pending', 'verified', 'clarification_requested', 'rejected', 'partially_dispensed')) THEN
    UPDATE public.encounters SET status = 'discharged' WHERE id = p_patient_id;
    RETURN true;
  END IF;
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_close_visit_if_done(uuid) FROM PUBLIC, anon, authenticated;

-- A prescription outside a consultation, by a doctor, for an open visit (for example a replacement after the pharmacy
-- asked for clarification). p_replaces (optional): a prescription of the same visit, not yet dispensed from, which is
-- cancelled with the reason "Replaced".
CREATE OR REPLACE FUNCTION public.issue_prescription(p_patient_id uuid, p_items jsonb, p_notes text DEFAULT '', p_replaces uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p     public.encounters%ROWTYPE;
  old   public.prescriptions%ROWTYPE;
  v_rx  uuid;
  v_by  text;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'doctor') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'Only a doctor of this hospital can prescribe for this patient.' USING ERRCODE = '42501';
  END IF;
  IF p.closed_at IS NOT NULL OR p.status NOT IN ('at_doctor', 'at_lab', 'at_pharmacy', 'admitted') THEN
    RAISE EXCEPTION 'Prescribe for a visit that is open and has been seen by a doctor.' USING ERRCODE = '22023';
  END IF;
  IF p_replaces IS NOT NULL THEN
    SELECT * INTO old FROM public.prescriptions WHERE id = p_replaces AND patient_id = p.id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That prescription is not this visit''s.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.dispensing_events d WHERE d.prescription_id = old.id) OR old.status IN ('dispensed', 'cancelled') THEN
      RAISE EXCEPTION 'That prescription has already been dispensed from or closed; prescribe without replacing it.' USING ERRCODE = '22023';
    END IF;
  END IF;
  v_rx := public.hospital_write_prescription(p.id, NULL, p_items, p_notes, p_replaces);
  SELECT a.staff_name INTO v_by FROM public.pos_actor(p.business_id) a LIMIT 1;
  IF p_replaces IS NOT NULL THEN
    UPDATE public.prescriptions SET status = 'cancelled', closed_at = now() WHERE id = p_replaces;
    INSERT INTO public.prescription_reviews (prescription_id, patient_id, business_id, action, note, by_id, by_name, by_role)
    VALUES (p_replaces, p.id, p.business_id, 'cancelled', 'Replaced by a new prescription.', auth.uid(), coalesce(v_by, ''), public.hospital_my_role_label(p.business_id));
  END IF;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (p.id, p.business_id, coalesce(v_by, ''), 'Doctor', 'Consultation',
          CASE WHEN p_replaces IS NOT NULL THEN 'New prescription sent to the pharmacy (replaces the earlier one).' ELSE 'New prescription sent to the pharmacy.' END, 'prescription');
  IF p.status = 'at_doctor' THEN
    UPDATE public.encounters SET status = 'at_pharmacy' WHERE id = p.id;
  END IF;
  RETURN jsonb_build_object('prescription_id', v_rx, 'replaced', p_replaces);
END;
$$;
REVOKE ALL ON FUNCTION public.issue_prescription(uuid, jsonb, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_prescription(uuid, jsonb, text, uuid) TO authenticated, service_role;

-- ── 8. Pharmacist review; the doctor's answer or cancellation ────────────────

-- p_action: 'verify' (pending -> verified, ready to dispense), 'clarify' (pending or verified -> clarification_requested,
-- with the question), 'reject' (pending, verified or clarification_requested -> rejected, with the reason). Pharmacy only.
CREATE OR REPLACE FUNCTION public.review_prescription(p_prescription_id uuid, p_action text, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  rx     public.prescriptions%ROWTYPE;
  v_by   text;
  v_new  text;
  v_act  text;
BEGIN
  SELECT * INTO rx FROM public.prescriptions WHERE id = p_prescription_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(rx.business_id, 'rx_inbox') OR NOT public.hospital_visit_in_scope(rx.patient_id) THEN
    RAISE EXCEPTION 'Only the pharmacy of this hospital can review this prescription.' USING ERRCODE = '42501';
  END IF;
  IF p_action = 'verify' AND rx.status = 'pending' THEN
    v_new := 'verified'; v_act := 'verified';
  ELSIF p_action = 'clarify' AND rx.status IN ('pending', 'verified') THEN
    v_new := 'clarification_requested'; v_act := 'clarification_requested';
  ELSIF p_action = 'reject' AND rx.status IN ('pending', 'verified', 'clarification_requested') THEN
    v_new := 'rejected'; v_act := 'rejected';
  ELSE
    RAISE EXCEPTION 'This prescription is % and cannot be given that review.', replace(rx.status, '_', ' ') USING ERRCODE = '22023';
  END IF;
  IF v_act <> 'verified' AND nullif(btrim(coalesce(p_note, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter %.', CASE WHEN v_act = 'rejected' THEN 'the reason for rejecting it' ELSE 'the question for the prescriber' END USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(rx.business_id) a LIMIT 1;
  UPDATE public.prescriptions SET status = v_new, reviewed_by_name = coalesce(v_by, ''), reviewed_at = now() WHERE id = rx.id;
  INSERT INTO public.prescription_reviews (prescription_id, patient_id, business_id, action, note, by_id, by_name, by_role)
  VALUES (rx.id, rx.patient_id, rx.business_id, v_act, nullif(btrim(coalesce(p_note, '')), ''), auth.uid(), coalesce(v_by, ''),
          public.hospital_my_role_label(rx.business_id));
  IF v_act <> 'verified' THEN
    INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
    VALUES (rx.patient_id, rx.business_id, coalesce(v_by, ''), 'Pharmacist', 'Pharmacy',
            CASE WHEN v_act = 'rejected' THEN 'Prescription rejected by the pharmacy; the prescriber has the reason.'
                 ELSE 'The pharmacy has a question about the prescription for the prescriber.' END, 'prescription');
  END IF;
  PERFORM public.hospital_audit(rx.business_id, 'approve', 'prescription', rx.id::text,
                                (SELECT e.client_id FROM public.encounters e WHERE e.id = rx.patient_id), jsonb_build_object('op', v_act));
  RETURN jsonb_build_object('prescription_id', rx.id, 'status', v_new);
END;
$$;
REVOKE ALL ON FUNCTION public.review_prescription(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_prescription(uuid, text, text) TO authenticated, service_role;

-- The doctor answers the pharmacy's question (the prescription goes back for review) or cancels the prescription
-- (p_action 'answer' or 'cancel', with the text). A prescription already dispensed from cannot be cancelled.
CREATE OR REPLACE FUNCTION public.respond_prescription_review(p_prescription_id uuid, p_action text, p_note text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  rx    public.prescriptions%ROWTYPE;
  v_by  text;
  v_new text;
  v_closed boolean := false;
BEGIN
  SELECT * INTO rx FROM public.prescriptions WHERE id = p_prescription_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(rx.business_id, 'doctor') OR NOT public.hospital_visit_in_scope(rx.patient_id) THEN
    RAISE EXCEPTION 'Only a doctor of this hospital can answer for this prescription.' USING ERRCODE = '42501';
  END IF;
  IF nullif(btrim(coalesce(p_note, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter %.', CASE WHEN p_action = 'cancel' THEN 'the reason for cancelling' ELSE 'the answer' END USING ERRCODE = '22023';
  END IF;
  IF p_action = 'answer' AND rx.status = 'clarification_requested' THEN
    v_new := 'pending';
  ELSIF p_action = 'cancel' AND rx.status IN ('pending', 'verified', 'clarification_requested', 'rejected')
        AND NOT EXISTS (SELECT 1 FROM public.dispensing_events d WHERE d.prescription_id = rx.id) THEN
    v_new := 'cancelled';
  ELSE
    RAISE EXCEPTION 'This prescription is % and cannot be %.', replace(rx.status, '_', ' '),
      CASE WHEN p_action = 'cancel' THEN 'cancelled' ELSE 'answered' END USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(rx.business_id) a LIMIT 1;
  UPDATE public.prescriptions SET status = v_new, closed_at = CASE WHEN v_new = 'cancelled' THEN now() ELSE closed_at END WHERE id = rx.id;
  INSERT INTO public.prescription_reviews (prescription_id, patient_id, business_id, action, note, by_id, by_name, by_role)
  VALUES (rx.id, rx.patient_id, rx.business_id, CASE WHEN v_new = 'cancelled' THEN 'cancelled' ELSE 'clarification_answered' END, btrim(p_note),
          auth.uid(), coalesce(v_by, ''), public.hospital_my_role_label(rx.business_id));
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (rx.patient_id, rx.business_id, coalesce(v_by, ''), 'Doctor', 'Consultation',
          CASE WHEN v_new = 'cancelled' THEN 'Prescription cancelled by the doctor.' ELSE 'The doctor answered the pharmacy''s question.' END, 'prescription');
  IF v_new = 'cancelled' THEN
    v_closed := public.hospital_close_visit_if_done(rx.patient_id);
  END IF;
  PERFORM public.hospital_audit(rx.business_id, 'edit', 'prescription', rx.id::text,
                                (SELECT e.client_id FROM public.encounters e WHERE e.id = rx.patient_id), jsonb_build_object('op', p_action));
  RETURN jsonb_build_object('prescription_id', rx.id, 'status', v_new, 'discharged', v_closed);
END;
$$;
REVOKE ALL ON FUNCTION public.respond_prescription_review(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_prescription_review(uuid, text, text) TO authenticated, service_role;

-- ── 9. Dispensing ────────────────────────────────────────────────────────────

-- How much of an item is still to be supplied: the prescribed quantity less what was dispensed; 0 once it was
-- recorded unavailable, or (quantity unknown) once anything was dispensed. Internal.
CREATE OR REPLACE FUNCTION public.hospital_item_outstanding(p_item_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT CASE
           WHEN EXISTS (SELECT 1 FROM public.dispensing_events d WHERE d.item_id = i.id AND d.kind = 'unavailable') THEN 0
           WHEN i.quantity IS NULL THEN CASE WHEN EXISTS (SELECT 1 FROM public.dispensing_events d WHERE d.item_id = i.id AND d.kind = 'dispensed') THEN 0 ELSE NULL END
           ELSE greatest(0, i.quantity - coalesce((SELECT sum(d.quantity) FROM public.dispensing_events d WHERE d.item_id = i.id AND d.kind = 'dispensed'), 0))::int
         END
    FROM public.prescription_items i WHERE i.id = p_item_id
$$;
REVOKE ALL ON FUNCTION public.hospital_item_outstanding(uuid) FROM PUBLIC, anon, authenticated;

-- After dispensing events: partially_dispensed while something is still to supply, dispensed (completed) when every
-- item is supplied or recorded unavailable; then the visit may be discharged. Internal.
CREATE OR REPLACE FUNCTION public.hospital_settle_prescription(p_prescription_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  rx      public.prescriptions%ROWTYPE;
  v_open  boolean;
  v_by    text;
  v_disc  boolean := false;
BEGIN
  SELECT * INTO rx FROM public.prescriptions WHERE id = p_prescription_id FOR UPDATE;
  v_open := EXISTS (SELECT 1 FROM public.prescription_items i WHERE i.prescription_id = rx.id
                     AND coalesce(public.hospital_item_outstanding(i.id), 1) > 0);
  SELECT a.staff_name INTO v_by FROM public.pos_actor(rx.business_id) a LIMIT 1;
  IF v_open THEN
    UPDATE public.prescriptions SET status = 'partially_dispensed' WHERE id = rx.id AND status <> 'partially_dispensed';
  ELSE
    UPDATE public.prescriptions SET status = 'dispensed', dispensed_by = coalesce(v_by, ''), dispensed_at = now(), closed_at = now() WHERE id = rx.id;
    v_disc := public.hospital_close_visit_if_done(rx.patient_id);
  END IF;
  RETURN jsonb_build_object('prescription_id', rx.id, 'status', CASE WHEN v_open THEN 'partially_dispensed' ELSE 'dispensed' END,
                            'discharged', v_disc, 'patient_status', (SELECT e.status FROM public.encounters e WHERE e.id = rx.patient_id));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_settle_prescription(uuid) FROM PUBLIC, anon, authenticated;

-- Dispenses from a verified (or partly dispensed) prescription. p_lines: [{item_id, quantity, product_id?, batch_id?,
-- note?}] to supply, or [{item_id, unavailable: true, reason}] for a medicine that cannot be supplied. A supplied line
-- takes the units from the hospital's stock through the stock ledger (apply_stock_change, movement 'dispense') when it
-- names a product (the prescribed one by default); never more than is on hand, and never more than is still to supply.
-- All lines or none.
CREATE OR REPLACE FUNCTION public.dispense_prescription_items(p_prescription_id uuid, p_lines jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  rx       public.prescriptions%ROWTYPE;
  it       public.prescription_items%ROWTYPE;
  l        jsonb;
  v_lines  jsonb := CASE WHEN jsonb_typeof(p_lines) = 'array' THEN p_lines ELSE '[]'::jsonb END;
  v_out    int;
  v_qty    int;
  v_pid    uuid;
  v_batch  uuid;
  v_eid    uuid;
  v_mid    uuid;
  v_by     text;
  v_role   text;
  v_stock  int;
  v_pname  text;
BEGIN
  SELECT * INTO rx FROM public.prescriptions WHERE id = p_prescription_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(rx.business_id, 'rx_inbox') OR NOT public.hospital_visit_in_scope(rx.patient_id) THEN
    RAISE EXCEPTION 'Only the pharmacy of this hospital can dispense this prescription.' USING ERRCODE = '42501';
  END IF;
  IF rx.status NOT IN ('verified', 'partially_dispensed') THEN
    RAISE EXCEPTION 'This prescription is %; it is dispensed once a pharmacist has verified it.', replace(rx.status, '_', ' ') USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(v_lines) = 0 THEN
    RAISE EXCEPTION 'Choose what to dispense.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(rx.business_id) a LIMIT 1;
  v_role := public.hospital_my_role_label(rx.business_id);
  FOR l IN SELECT x FROM jsonb_array_elements(v_lines) x ORDER BY x ->> 'item_id' LOOP
    IF coalesce(l ->> 'item_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'A dispensing line does not name a medicine of this prescription.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO it FROM public.prescription_items WHERE id = (l ->> 'item_id')::uuid AND prescription_id = rx.id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A dispensing line does not name a medicine of this prescription.' USING ERRCODE = '22023';
    END IF;
    v_out := public.hospital_item_outstanding(it.id);
    IF v_out = 0 THEN
      RAISE EXCEPTION '% has already been dispensed or recorded unavailable.', it.medicine_name USING ERRCODE = '22023';
    END IF;
    v_eid := gen_random_uuid();
    IF coalesce((l ->> 'unavailable')::boolean, false) THEN
      IF nullif(btrim(coalesce(l ->> 'reason', '')), '') IS NULL THEN
        RAISE EXCEPTION 'Enter why % cannot be supplied.', it.medicine_name USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.dispensing_events (id, prescription_id, item_id, patient_id, business_id, kind, quantity, reason, note,
                                            dispensed_by_id, dispensed_by_name, dispensed_role)
      VALUES (v_eid, rx.id, it.id, rx.patient_id, rx.business_id, 'unavailable', v_out, btrim(l ->> 'reason'), nullif(btrim(coalesce(l ->> 'note', '')), ''),
              auth.uid(), coalesce(v_by, ''), v_role);
      CONTINUE;
    END IF;
    IF coalesce(l ->> 'quantity', '') !~ '^[0-9]{1,6}$' OR (l ->> 'quantity')::int < 1 THEN
      RAISE EXCEPTION 'Enter how many of % to dispense, as a whole number.', it.medicine_name USING ERRCODE = '22023';
    END IF;
    v_qty := (l ->> 'quantity')::int;
    IF v_out IS NOT NULL AND v_qty > v_out THEN
      RAISE EXCEPTION 'Only % of % is still to be dispensed.', v_out, it.medicine_name USING ERRCODE = '22023';
    END IF;
    v_pid := coalesce(CASE WHEN coalesce(l ->> 'product_id', '') ~* '^[0-9a-f-]{36}$' THEN (l ->> 'product_id')::uuid END, it.product_id);
    v_batch := CASE WHEN coalesce(l ->> 'batch_id', '') ~* '^[0-9a-f-]{36}$' THEN (l ->> 'batch_id')::uuid END;
    v_mid := NULL;
    IF v_pid IS NOT NULL THEN
      SELECT pr.stock, pr.name INTO v_stock, v_pname FROM public.products pr WHERE pr.id = v_pid AND pr.business_id = rx.business_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'That product is not in this hospital''s stock.' USING ERRCODE = '22023';
      END IF;
      BEGIN
        v_mid := public.apply_stock_change(rx.business_id, v_pid, -v_qty, 'dispense', v_batch, 'hospital_dispense', rx.id::text, v_eid::text,
                                           'Prescription for ' || coalesce(rx.patient_name, 'a patient'), 'dispense:' || v_eid::text,
                                           coalesce(v_by, 'Pharmacy'));
      EXCEPTION WHEN others THEN
        IF SQLERRM LIKE 'INSUFFICIENT_STOCK%' THEN
          RAISE EXCEPTION 'Only % of % in stock. Dispense what is in stock now, or record it as unavailable.', greatest(coalesce(v_stock, 0), 0), v_pname
            USING ERRCODE = '22023';
        ELSIF SQLERRM LIKE 'BATCH_REQUIRED%' OR SQLERRM LIKE 'BATCH_NOT_FOUND%' THEN
          RAISE EXCEPTION 'Choose the batch of % to dispense from.', v_pname USING ERRCODE = '22023';
        END IF;
        RAISE;
      END;
    END IF;
    INSERT INTO public.dispensing_events (id, prescription_id, item_id, patient_id, business_id, kind, quantity, product_id, batch_id, stock_movement_id,
                                          note, dispensed_by_id, dispensed_by_name, dispensed_role)
    VALUES (v_eid, rx.id, it.id, rx.patient_id, rx.business_id, 'dispensed', v_qty, v_pid, v_batch, v_mid,
            nullif(btrim(coalesce(l ->> 'note', '')), ''), auth.uid(), coalesce(v_by, ''), v_role);
  END LOOP;
  PERFORM public.hospital_audit(rx.business_id, 'release', 'prescription', rx.id::text,
                                (SELECT e.client_id FROM public.encounters e WHERE e.id = rx.patient_id), jsonb_build_object('op', 'dispense'));
  RETURN public.hospital_settle_prescription(rx.id);
END;
$$;
REVOKE ALL ON FUNCTION public.dispense_prescription_items(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispense_prescription_items(uuid, jsonb) TO authenticated, service_role;

-- The earlier Rx Inbox's one-step dispense, kept for the screen deployed before this release: it records each item
-- still to supply as dispensed (stock not adjusted, as before, and said so on the event), then closes as before.
CREATE OR REPLACE FUNCTION public.dispense_prescription(p_prescription_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  rx    public.prescriptions%ROWTYPE;
  v_by  text;
  v_res jsonb;
BEGIN
  SELECT * INTO rx FROM public.prescriptions WHERE id = p_prescription_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(rx.business_id, 'rx_inbox') OR NOT public.hospital_visit_in_scope(rx.patient_id) THEN
    RAISE EXCEPTION 'Only the pharmacy of this hospital can dispense this prescription.' USING ERRCODE = '42501';
  END IF;
  IF rx.status NOT IN ('pending', 'verified', 'partially_dispensed') THEN
    RAISE EXCEPTION 'This prescription has already been dispensed.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(rx.business_id) a LIMIT 1;
  INSERT INTO public.dispensing_events (prescription_id, item_id, patient_id, business_id, kind, quantity, note, dispensed_by_id, dispensed_by_name, dispensed_role)
  SELECT rx.id, i.id, rx.patient_id, rx.business_id, 'dispensed', public.hospital_item_outstanding(i.id),
         'Recorded by the earlier Rx Inbox screen; stock not adjusted.', auth.uid(), coalesce(v_by, ''), public.hospital_my_role_label(rx.business_id)
    FROM public.prescription_items i
   WHERE i.prescription_id = rx.id AND coalesce(public.hospital_item_outstanding(i.id), 1) > 0;
  PERFORM public.hospital_audit(rx.business_id, 'release', 'prescription', rx.id::text,
                                (SELECT e.client_id FROM public.encounters e WHERE e.id = rx.patient_id), jsonb_build_object('op', 'dispense_all'));
  v_res := public.hospital_settle_prescription(rx.id);
  RETURN jsonb_build_object('prescription_id', rx.id, 'dispensed_by', coalesce(v_by, ''), 'discharged', (v_res ->> 'discharged')::boolean,
                            'patient_status', v_res ->> 'patient_status');
END;
$$;
REVOKE ALL ON FUNCTION public.dispense_prescription(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispense_prescription(uuid) TO authenticated, service_role;

-- ── 10. Reads ────────────────────────────────────────────────────────────────

-- The pharmacy queue: open prescriptions first (to review, to dispense, waiting for the prescriber), then recent
-- closed ones, with the patient, visit, prescriber, how much is outstanding and whether the patient has allergies.
CREATE OR REPLACE FUNCTION public.hospital_pharmacy_queue(p_business_id uuid, p_closed_days int DEFAULT 2)
RETURNS TABLE(prescription_id uuid, patient_id uuid, client_id uuid, patient_name text, reg_no text, encounter_status text, setting text,
              prescriber text, prescriber_role text, signed_at timestamptz, status text, items int, items_open int, allergies int,
              reviewed_by_name text, last_review_note text, closed_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT r.id, r.patient_id, e.client_id, e.full_name, e.reg_no, e.status, r.setting, r.doctor_name, r.prescriber_role,
         coalesce(r.signed_at, r.created_at), r.status,
         (SELECT count(*)::int FROM public.prescription_items i WHERE i.prescription_id = r.id),
         (SELECT count(*)::int FROM public.prescription_items i WHERE i.prescription_id = r.id AND coalesce(public.hospital_item_outstanding(i.id), 1) > 0),
         (SELECT count(*)::int FROM public.patient_allergies a WHERE a.client_id = e.client_id AND a.business_id = r.business_id AND a.status = 'active'),
         r.reviewed_by_name,
         (SELECT v.note FROM public.prescription_reviews v WHERE v.prescription_id = r.id ORDER BY v.created_at DESC LIMIT 1),
         r.closed_at
    FROM public.prescriptions r JOIN public.encounters e ON e.id = r.patient_id
   WHERE public.hospital_can(p_business_id, 'rx_inbox') AND r.business_id = p_business_id AND public.hospital_visit_in_scope(r.patient_id)
     AND (r.status IN ('pending', 'verified', 'clarification_requested', 'rejected', 'partially_dispensed')
          OR r.closed_at > now() - make_interval(days => greatest(0, least(coalesce(p_closed_days, 2), 30))))
   ORDER BY CASE r.status WHEN 'pending' THEN 1 WHEN 'verified' THEN 2 WHEN 'partially_dispensed' THEN 3 WHEN 'clarification_requested' THEN 4
                          WHEN 'rejected' THEN 5 ELSE 6 END, coalesce(r.signed_at, r.created_at)
$$;
REVOKE ALL ON FUNCTION public.hospital_pharmacy_queue(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_pharmacy_queue(uuid, int) TO authenticated, service_role;

-- One prescription traced end to end: the patient, the visit, the consultation, the prescriber, each medicine with
-- what was dispensed and what is outstanding (and, for the pharmacy, the stock on hand and the available batches of
-- its product), every review and every dispensing event with its stock movement. Pharmacy and doctors; audited as a view.
CREATE OR REPLACE FUNCTION public.hospital_prescription_detail(p_prescription_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  rx public.prescriptions%ROWTYPE;
  e  public.encounters%ROWTYPE;
  c  public.clients%ROWTYPE;
  v_stock boolean;
BEGIN
  SELECT * INTO rx FROM public.prescriptions WHERE id = p_prescription_id;
  IF NOT FOUND OR NOT public.hospital_can(rx.business_id, 'doctor', 'rx_inbox') OR NOT public.hospital_visit_in_scope(rx.patient_id) THEN
    RAISE EXCEPTION 'You do not have access to this prescription.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO e FROM public.encounters WHERE id = rx.patient_id;
  SELECT * INTO c FROM public.clients WHERE id = e.client_id;
  v_stock := public.hospital_can(rx.business_id, 'rx_inbox');
  PERFORM public.hospital_audit(rx.business_id, 'view', 'prescription', rx.id::text, e.client_id, '{}'::jsonb);
  RETURN jsonb_build_object(
    'prescription', jsonb_build_object('id', rx.id, 'status', rx.status, 'setting', rx.setting, 'notes', rx.notes, 'signed_at', coalesce(rx.signed_at, rx.created_at),
                      'prescriber', rx.doctor_name, 'prescriber_role', rx.prescriber_role, 'prescriber_staff_id', rx.prescriber_staff_id,
                      'consultation_id', rx.consultation_id, 'replaces_prescription_id', rx.replaces_prescription_id,
                      'reviewed_by_name', rx.reviewed_by_name, 'reviewed_at', rx.reviewed_at, 'dispensed_by', nullif(rx.dispensed_by, ''),
                      'dispensed_at', rx.dispensed_at, 'closed_at', rx.closed_at,
                      'replaced_by', (SELECT x.id FROM public.prescriptions x WHERE x.replaces_prescription_id = rx.id LIMIT 1)),
    'patient', jsonb_build_object('client_id', c.id, 'full_name', c.full_name, 'date_of_birth', c.date_of_birth, 'gender', c.gender),
    'encounter', jsonb_build_object('id', e.id, 'reg_no', e.reg_no, 'status', e.status, 'encounter_type', e.encounter_type, 'department', e.department,
                      'created_at', e.created_at),
    'allergies', (SELECT coalesce(jsonb_agg(jsonb_build_object('substance', a.substance, 'reaction', a.reaction, 'severity', a.severity) ORDER BY a.recorded_at), '[]'::jsonb)
                    FROM public.patient_allergies a WHERE a.client_id = e.client_id AND a.business_id = rx.business_id AND a.status = 'active'),
    'items', (SELECT coalesce(jsonb_agg(to_jsonb(i) - 'business_id' - 'patient_id' || jsonb_build_object(
                'dispensed', coalesce((SELECT sum(d.quantity) FROM public.dispensing_events d WHERE d.item_id = i.id AND d.kind = 'dispensed'), 0),
                'outstanding', public.hospital_item_outstanding(i.id),
                'unavailable', EXISTS (SELECT 1 FROM public.dispensing_events d WHERE d.item_id = i.id AND d.kind = 'unavailable'),
                'product', CASE WHEN v_stock AND i.product_id IS NOT NULL THEN (
                    SELECT jsonb_build_object('id', pr.id, 'name', pr.name, 'stock', pr.stock, 'tracking_mode', pr.tracking_mode,
                      'batches', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'batch_number', b.batch_number, 'quantity', b.quantity, 'expiry_date', b.expiry_date)
                                   ORDER BY b.expiry_date NULLS LAST), '[]'::jsonb)
                                    FROM public.stock_batches b WHERE b.product_id = pr.id AND b.business_id = pr.business_id AND b.quantity > 0))
                      FROM public.products pr WHERE pr.id = i.product_id AND pr.business_id = rx.business_id) END)
                ORDER BY i.line_no), '[]'::jsonb)
                FROM public.prescription_items i WHERE i.prescription_id = rx.id),
    'reviews', (SELECT coalesce(jsonb_agg(to_jsonb(v) - 'business_id' - 'patient_id' ORDER BY v.created_at), '[]'::jsonb)
                  FROM public.prescription_reviews v WHERE v.prescription_id = rx.id),
    'dispensing', (SELECT coalesce(jsonb_agg(to_jsonb(d) - 'business_id' - 'patient_id' || jsonb_build_object(
                     'medicine_name', (SELECT i.medicine_name FROM public.prescription_items i WHERE i.id = d.item_id),
                     'movement', (SELECT jsonb_build_object('id', m.id, 'quantity', m.quantity, 'qty_before', m.qty_before, 'qty_after', m.qty_after)
                                    FROM public.stock_movements m WHERE m.id = d.stock_movement_id))
                     ORDER BY d.created_at, (SELECT i.line_no FROM public.prescription_items i WHERE i.id = d.item_id)), '[]'::jsonb)
                     FROM public.dispensing_events d WHERE d.prescription_id = rx.id),
    'administrations', (SELECT count(*) FROM public.medication_administrations m WHERE m.prescription_id = rx.id));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_prescription_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_prescription_detail(uuid) TO authenticated, service_role;

-- For doctors: prescriptions the pharmacy is waiting on them for (a question, or a rejection), with the last note.
CREATE OR REPLACE FUNCTION public.hospital_prescription_queries(p_business_id uuid)
RETURNS TABLE(prescription_id uuid, patient_id uuid, patient_name text, reg_no text, status text, prescriber text, signed_at timestamptz,
              note text, noted_by text, noted_at timestamptz, mine boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT r.id, r.patient_id, e.full_name, e.reg_no, r.status, r.doctor_name, coalesce(r.signed_at, r.created_at),
         v.note, v.by_name, v.created_at, r.prescriber_user_id = auth.uid()
    FROM public.prescriptions r
    JOIN public.encounters e ON e.id = r.patient_id
    LEFT JOIN LATERAL (SELECT x.* FROM public.prescription_reviews x WHERE x.prescription_id = r.id ORDER BY x.created_at DESC LIMIT 1) v ON true
   WHERE public.hospital_can(p_business_id, 'doctor') AND r.business_id = p_business_id AND public.hospital_visit_in_scope(r.patient_id)
     AND r.status IN ('clarification_requested', 'rejected')
   ORDER BY (r.prescriber_user_id = auth.uid()) DESC, v.created_at
$$;
REVOKE ALL ON FUNCTION public.hospital_prescription_queries(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_prescription_queries(uuid) TO authenticated, service_role;

-- The patient's medication record at this hospital: every prescribed item with its prescriber, visit, status and
-- what was dispensed (and administered, once the inpatient module records it). Doctors and the pharmacy.
CREATE OR REPLACE FUNCTION public.hospital_patient_medications(p_client_id uuid)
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
  IF v_biz IS NULL OR NOT public.hospital_can(v_biz, 'doctor', 'rx_inbox') THEN
    RAISE EXCEPTION 'You do not have access to this patient''s medicines.' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
            'item_id', i.id, 'prescription_id', r.id, 'encounter_id', e.id, 'reg_no', e.reg_no, 'signed_at', coalesce(r.signed_at, r.created_at),
            'prescriber', r.doctor_name, 'prescription_status', r.status, 'setting', r.setting,
            'medicine_name', i.medicine_name, 'strength', i.strength, 'dosage_form', i.dosage_form, 'dose', i.dose, 'route', i.route,
            'frequency', i.frequency, 'duration', i.duration, 'quantity', i.quantity, 'instructions', i.instructions,
            'dispensed', coalesce((SELECT sum(d.quantity) FROM public.dispensing_events d WHERE d.item_id = i.id AND d.kind = 'dispensed'), 0),
            'unavailable', EXISTS (SELECT 1 FROM public.dispensing_events d WHERE d.item_id = i.id AND d.kind = 'unavailable'),
            'outstanding', public.hospital_item_outstanding(i.id),
            'last_dispensed_at', (SELECT max(d.created_at) FROM public.dispensing_events d WHERE d.item_id = i.id AND d.kind = 'dispensed'),
            'administrations', (SELECT count(*) FROM public.medication_administrations m WHERE m.item_id = i.id))
            ORDER BY coalesce(r.signed_at, r.created_at) DESC, i.line_no), '[]'::jsonb)
            FROM public.prescription_items i
            JOIN public.prescriptions r ON r.id = i.prescription_id
            JOIN public.encounters e ON e.id = i.patient_id
           WHERE e.client_id = p_client_id AND e.business_id = v_biz AND public.hospital_visit_in_scope(e.id));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_patient_medications(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_patient_medications(uuid) TO authenticated, service_role;

-- ── 11. Consultation and timeline (definitions of carehub_20270213, extended) ──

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
  v_pc          text := nullif(btrim(coalesce(v_c ->> 'presenting_complaint', '')), '');
  v_tkey        text := nullif(btrim(coalesce(v_c ->> 'template_key', '')), '');
  v_tmpl        public.hospital_config_versions;
  v_sec         jsonb;
  v_fu          uuid;
  v_fu_date     date;
  f             text;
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
  -- The presenting complaint: the doctor's, else the one recorded at triage.
  IF v_pc IS NULL THEN
    SELECT nullif(btrim(t.chief_complaint), '') INTO v_pc FROM public.triage t
     WHERE t.patient_id = p.id AND t.assessment_kind = 'initial' ORDER BY t.assessed_at DESC NULLS LAST LIMIT 1;
  END IF;
  IF v_pc IS NULL THEN
    RAISE EXCEPTION 'Enter the presenting complaint.' USING ERRCODE = '22023';
  END IF;
  -- The structured consultation form always sends a management plan; it is required when sent.
  IF v_c ? 'management_plan' AND nullif(btrim(coalesce(v_c ->> 'management_plan', '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the management plan.' USING ERRCODE = '22023';
  END IF;
  IF v_disposition = 'Refer to Specialist' AND nullif(btrim(coalesce(v_c ->> 'referral_dest', '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter where the patient is referred.' USING ERRCODE = '22023';
  END IF;
  SELECT k INTO f FROM jsonb_each_text(v_c) AS e(k, val)
   WHERE k IN ('presenting_complaint', 'hpi', 'review_of_systems', 'examination', 'assessment', 'management_plan', 'clinical_notes', 'counselling')
     AND length(val) > 8000 LIMIT 1;
  IF f IS NOT NULL THEN
    RAISE EXCEPTION 'Keep % to 8000 characters.', replace(f, '_', ' ') USING ERRCODE = '22023';
  END IF;
  -- A specialty template: the hospital's active version; its required sections must be filled.
  IF v_tkey IS NOT NULL THEN
    v_tmpl := public.hospital_active_config(p.business_id, 'template', v_tkey);
    IF v_tmpl.id IS NULL OR v_tkey NOT LIKE 'consultation.%' THEN
      RAISE EXCEPTION 'That consultation template is not in use at this hospital.' USING ERRCODE = '22023';
    END IF;
    FOR v_sec IN SELECT x FROM jsonb_array_elements(v_tmpl.definition -> 'sections') x LOOP
      IF coalesce((v_sec ->> 'required')::boolean, false) AND nullif(btrim(coalesce(v_c -> 'sections' ->> (v_sec ->> 'key'), '')), '') IS NULL THEN
        RAISE EXCEPTION 'Complete the template section "%".', v_sec ->> 'label' USING ERRCODE = '22023';
      END IF;
      IF length(coalesce(v_c -> 'sections' ->> (v_sec ->> 'key'), '')) > 8000 THEN
        RAISE EXCEPTION 'Keep "%" to 8000 characters.', v_sec ->> 'label' USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END IF;
  -- Follow-up: booked with the consultation.
  IF nullif(btrim(coalesce(v_c ->> 'follow_up_date', '')), '') IS NOT NULL THEN
    BEGIN
      v_fu_date := (v_c ->> 'follow_up_date')::date;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Enter the follow-up date as a date.' USING ERRCODE = '22023';
    END;
    IF v_fu_date < current_date THEN
      RAISE EXCEPTION 'The follow-up date cannot be in the past.' USING ERRCODE = '22023';
    END IF;
  END IF;
  SELECT a.staff_name INTO v_doctor FROM public.pos_actor(p.business_id) a LIMIT 1;
  v_doctor := coalesce(v_doctor, 'Doctor');
  SELECT a.staff_id INTO v_signer FROM public.pos_actor(p.business_id) a LIMIT 1;
  IF v_fu_date IS NOT NULL THEN
    INSERT INTO public.follow_ups (patient_id, business_id, follow_up_date, clinic, reason, status)
    VALUES (p.id, p.business_id, v_fu_date::text, nullif(btrim(coalesce(v_c ->> 'follow_up_clinic', '')), ''),
            nullif(btrim(coalesce(v_c ->> 'follow_up_reason', '')), ''), 'booked')
    RETURNING id INTO v_fu;
  END IF;
  INSERT INTO public.consultations (patient_id, business_id, hpi, examination, primary_diagnosis, secondary_diagnosis, clinical_notes,
                                    disposition, referral_dest, referral_reason, ward, counselling, doctor_name, performed_by, status, signed_by_id, signed_by_name, signed_at,
                                    presenting_complaint, review_of_systems, assessment, management_plan, template_key, template_version_id, follow_up_id)
  VALUES (p.id, p.business_id, coalesce(v_c ->> 'hpi', ''), coalesce(v_c ->> 'examination', ''), v_dx, coalesce(v_c ->> 'secondary_diagnosis', ''),
          coalesce(v_c ->> 'clinical_notes', ''), v_disposition, coalesce(v_c ->> 'referral_dest', ''), coalesce(v_c ->> 'referral_reason', ''),
          coalesce(v_c ->> 'ward', ''), coalesce(v_c ->> 'counselling', ''), v_doctor, v_doctor, 'completed', v_signer, v_doctor, now(),
          v_pc, nullif(btrim(coalesce(v_c ->> 'review_of_systems', '')), ''), nullif(btrim(coalesce(v_c ->> 'assessment', '')), ''),
          nullif(btrim(coalesce(v_c ->> 'management_plan', '')), ''), v_tmpl.config_key, v_tmpl.id, v_fu)
  RETURNING id INTO v_consult;
  IF v_tmpl.id IS NOT NULL THEN
    INSERT INTO public.consultation_sections (consultation_id, patient_id, business_id, section_key, label, body, position)
    SELECT v_consult, p.id, p.business_id, s.x ->> 'key', s.x ->> 'label', btrim(v_c -> 'sections' ->> (s.x ->> 'key')), s.n
      FROM jsonb_array_elements(v_tmpl.definition -> 'sections') WITH ORDINALITY AS s(x, n)
     WHERE nullif(btrim(coalesce(v_c -> 'sections' ->> (s.x ->> 'key'), '')), '') IS NOT NULL;
  END IF;
  PERFORM public.hospital_audit(p.business_id, 'sign', 'consultation', v_consult::text, p.client_id, '{}'::jsonb);
  -- The prescription is signed with its items (hospital_write_prescription, carehub_20270214).
  IF jsonb_array_length(v_meds) > 0 THEN
    v_rx := public.hospital_write_prescription(p.id, v_consult, v_meds, coalesce(v_c ->> 'prescription_notes', ''), NULL,
                                               CASE WHEN v_disposition = 'Admit' THEN 'ward' END);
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
          'Consultation complete.' || CASE WHEN cardinality(v_sent) > 0 THEN ' Sent to: ' || array_to_string(v_sent, ', ') || '.' ELSE '' END
            || CASE WHEN v_fu IS NOT NULL THEN ' Follow-up booked.' ELSE '' END,
          'consultation');
  RETURN jsonb_build_object('consultation_id', v_consult, 'prescription_id', v_rx, 'lab_request_id', v_labreq,
                            'imaging_request_ids', to_jsonb(v_img_ids), 'sent', to_jsonb(v_sent), 'status', v_status, 'follow_up_id', v_fu);
END;
$$;
REVOKE ALL ON FUNCTION public.complete_hospital_consultation(uuid, jsonb, jsonb, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_hospital_consultation(uuid, jsonb, jsonb, jsonb, jsonb) TO authenticated, service_role;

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
    SELECT x.raised_at, 'escalation', x.patient_id, 'Escalated (' || x.urgency || ')',
           x.reason || CASE WHEN x.status = 'resolved' THEN ' · resolved: ' || coalesce(x.resolution, '') ELSE ' · ' || x.status END, x.raised_by_name, x.id
      FROM public.clinical_escalations x JOIN enc e ON e.id = x.patient_id WHERE v_obs
    UNION ALL
    SELECT i.created_at, 'care_plan', i.patient_id, 'Care plan: ' || i.need, i.intervention || ' · ' || i.status, i.created_by_name, i.id
      FROM public.care_plan_items i JOIN enc e ON e.id = i.patient_id WHERE v_obs
    UNION ALL
    SELECT coalesce(t.assessed_at, t.created_at), 'observation', t.patient_id,
           CASE WHEN t.assessment_kind = 'reassessment' THEN 'Reassessment' ELSE 'Triage assessment' END || coalesce(': ' || t.priority_label, ''),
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
    SELECT d.created_at, 'dispense', d.patient_id,
           CASE WHEN d.kind = 'unavailable' THEN 'Not available: ' ELSE 'Dispensed: ' END || i.medicine_name || coalesce(' × ' || d.quantity, ''),
           CASE WHEN d.kind = 'unavailable' THEN d.reason ELSE d.note END, d.dispensed_by_name, d.id
      FROM public.dispensing_events d JOIN public.prescription_items i ON i.id = d.item_id JOIN enc e ON e.id = d.patient_id WHERE v_rx
    UNION ALL
    SELECT v.created_at, 'prescription', v.patient_id, 'Prescription ' || replace(v.action, '_', ' '), v.note, v.by_name, v.id
      FROM public.prescription_reviews v JOIN enc e ON e.id = v.patient_id WHERE v_rx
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
