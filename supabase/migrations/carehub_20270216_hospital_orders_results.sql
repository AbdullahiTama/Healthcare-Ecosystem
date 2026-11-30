-- ============================================================================
-- Hospital Model: catalogues, orders, results and review. The hospital's own
-- lab test and imaging catalogue (versioned configuration); one order line per
-- test; structured lab results with the flag worked out from the catalogue
-- version on the order; imaging reports (findings, impression); release (with
-- an optional two-person rule the hospital turns on); amendments with a
-- reason; the doctor's acknowledgement of every released result.
-- (docs/architecture/Hospital-Orders-and-Results.md)
--
-- STATUS: NOT APPLIED. Written 2026-11-30; tested on PGlite
--   (apps/carefind/src/test/hospital/hospitalOrdersResults.db.test.js).
--   Compatible with the deployed app (complete_hospital_consultation keeps its
--   signature and accepts test names; complete_lab_request and
--   complete_imaging_request keep working and also settle the new lines).
--   Apply, probe, then deploy. A later migration retires the one-step result
--   functions for hospitals.
--   Drift check 2026-11-30: the seven functions re-created here matched their
--   committed definitions in production (normalized md5).
--
-- OWNER DECISIONS (2026-11-30): lab and imaging together; each hospital enters
-- and approves its own catalogue (no clinical values are shipped); diagnoses
-- stay free text; stand-alone laboratory businesses are unchanged.
--
-- FIX
-- ---
-- 1. Catalogue: hospital_config_shape_problem learns three shapes, checked at
--    approval like the others:
--      terminology / lab_test.<code>   {"name", "specimen"?, "components": [{"code",
--        "label", "kind": "numeric"|"choice"|"text", "unit"?, "ranges"?: [{"sex"?:
--        "any"|"male"|"female", "age_min"?, "age_max"?, "low"?, "high"?,
--        "critical_low"?, "critical_high"?}], "choices"?: [{"value", "flag"?:
--        "abnormal"|"critical"}]}]}  1-40 components, up to 10 ranges, 1-20 choices
--      terminology / imaging.<code>    {"name", "modality", "body_part"?, "preparation"?}
--      workflow / results_release      {"two_person_release": true|false}
-- 2. Orders: lab_order_items (one per test, under the visit's lab request),
--    naming the catalogue version it was ordered from, or none (a test ordered
--    by name; resulted as text). imaging_requests gain the catalogue key and
--    version, modality, reported / released / cancelled by and at, and a
--    result version. Existing lab requests are given lines from their tests,
--    and results and reports recorded by the earlier screens become the first
--    entry of their line or scan (text, unflagged).
-- 3. Results: lab_result_values (one per component per entry: value, unit, the
--    range applied, the flag) and imaging_reports (technique, findings,
--    impression, link). Never changed; a correction is a new entry with a
--    reason.
-- 4. Flags are computed here from the version on the order and the patient's
--    recorded sex and age: below critical low / above critical high /
--    below low / above high / normal; a value equal to a limit is inside it;
--    no matching range: no flag. Choices carry the hospital's own marks.
-- 5. Release: release_lab_results and release_imaging (lab or imaging
--    members). With two-person release on, the person who entered cannot
--    release. A lab request is completed when all its lines are released or
--    cancelled; the visit then returns to the doctor (Phase 2 rule; a
--    cancelled order now counts as done, here and when the visit closes).
-- 6. Review: hospital_results_inbox, hospital_visit_results,
--    acknowledge_results (doctor; a critical result needs a note; an amended
--    result is acknowledged again).
-- 7. Writes: direct INSERT and UPDATE on lab_requests, lab_results and
--    imaging_requests are withdrawn from authenticated (every screen already
--    writes through functions); the new tables have no client writes.
-- 8. complete_hospital_consultation (same signature) writes orders through
--    hospital_write_orders; place_orders orders on an open visit;
--    hospital_patient_timeline shows released lab lines.
--
-- Re-creates (checked by hash before apply): hospital_config_shape_problem
-- (carehub_20270213), hospital_results_back_to_doctor (carehub_20270209),
-- complete_lab_request and complete_imaging_request (carehub_20270208),
-- hospital_close_visit_if_done, complete_hospital_consultation and
-- hospital_patient_timeline (carehub_20270214).
-- ============================================================================

-- ── 1. Catalogue shapes ─────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.hospital_config_shape_problem(p_type text, p_key text, p_def jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  x jsonb;
  y jsonb;
  n int;
BEGIN
  IF p_type = 'form' AND p_key = 'triage_scale' THEN
    IF jsonb_typeof(p_def -> 'levels') <> 'array' OR jsonb_array_length(p_def -> 'levels') NOT BETWEEN 1 AND 10 THEN
      RETURN 'A triage scale has 1 to 10 levels.';
    END IF;
    FOR x IN SELECT * FROM jsonb_array_elements(p_def -> 'levels') LOOP
      IF coalesce(x ->> 'code', '') !~ '^[a-z0-9_-]{1,20}$' OR length(btrim(coalesce(x ->> 'label', ''))) NOT BETWEEN 1 AND 60
         OR coalesce(x ->> 'rank', '') !~ '^[0-9]{1,2}$' OR (x ->> 'rank')::int NOT BETWEEN 1 AND 10
         OR (x ? 'reassess_minutes' AND jsonb_typeof(x -> 'reassess_minutes') <> 'null'
             AND (coalesce(x ->> 'reassess_minutes', '') !~ '^[0-9]{1,4}$' OR (x ->> 'reassess_minutes')::int NOT BETWEEN 5 AND 1440)) THEN
        RETURN 'Each triage level has a code (a-z, 0-9), a label, a rank from 1 (most urgent) to 10, and optionally a reassessment interval of 5 to 1440 minutes.';
      END IF;
    END LOOP;
    SELECT count(*) - count(DISTINCT e ->> 'code') + count(*) - count(DISTINCT e ->> 'rank') INTO n FROM jsonb_array_elements(p_def -> 'levels') e;
    IF n > 0 THEN
      RETURN 'Each triage level needs its own code and its own rank.';
    END IF;
  ELSIF p_type = 'form' AND p_key = 'nursing_observations' THEN
    IF jsonb_typeof(p_def -> 'items') <> 'array' OR jsonb_array_length(p_def -> 'items') > 40 THEN
      RETURN 'The observation list has up to 40 items.';
    END IF;
    FOR x IN SELECT * FROM jsonb_array_elements(p_def -> 'items') LOOP
      IF coalesce(x ->> 'code', '') !~ '^[a-z0-9_]{1,30}$' OR length(btrim(coalesce(x ->> 'label', ''))) NOT BETWEEN 1 AND 60
         OR coalesce(x ->> 'kind', '') NOT IN ('number', 'text') OR length(coalesce(x ->> 'unit', '')) > 20
         OR (x ? 'min' AND jsonb_typeof(x -> 'min') NOT IN ('number', 'null')) OR (x ? 'max' AND jsonb_typeof(x -> 'max') NOT IN ('number', 'null')) THEN
        RETURN 'Each observation has a code (a-z, 0-9, _), a label, a kind (number or text), and optionally a unit and numeric limits.';
      END IF;
    END LOOP;
    SELECT count(*) - count(DISTINCT e ->> 'code') INTO n FROM jsonb_array_elements(p_def -> 'items') e;
    IF n > 0 THEN
      RETURN 'Each observation needs its own code.';
    END IF;
  ELSIF p_type = 'template' AND p_key LIKE 'consultation.%' THEN
    IF length(btrim(coalesce(p_def ->> 'name', ''))) NOT BETWEEN 1 AND 80 OR length(btrim(coalesce(p_def ->> 'specialty', ''))) NOT BETWEEN 1 AND 80 THEN
      RETURN 'A consultation template has a name and a specialty.';
    END IF;
    IF jsonb_typeof(p_def -> 'sections') <> 'array' OR jsonb_array_length(p_def -> 'sections') NOT BETWEEN 1 AND 30 THEN
      RETURN 'A consultation template has 1 to 30 sections.';
    END IF;
    FOR x IN SELECT * FROM jsonb_array_elements(p_def -> 'sections') LOOP
      IF coalesce(x ->> 'key', '') !~ '^[a-z0-9_]{1,40}$' OR length(btrim(coalesce(x ->> 'label', ''))) NOT BETWEEN 1 AND 80
         OR length(coalesce(x ->> 'hint', '')) > 200 OR (x ? 'required' AND jsonb_typeof(x -> 'required') NOT IN ('boolean', 'null')) THEN
        RETURN 'Each template section has a key (a-z, 0-9, _), a label, and optionally a hint and whether it is required.';
      END IF;
    END LOOP;
    SELECT count(*) - count(DISTINCT e ->> 'key') INTO n FROM jsonb_array_elements(p_def -> 'sections') e;
    IF n > 0 THEN
      RETURN 'Each template section needs its own key.';
    END IF;
  ELSIF p_type = 'terminology' AND p_key LIKE 'lab_test.%' THEN
    IF length(btrim(coalesce(p_def ->> 'name', ''))) NOT BETWEEN 1 AND 120 OR length(coalesce(p_def ->> 'specimen', '')) > 60 THEN
      RETURN 'A lab test has a name (up to 120 characters) and optionally a specimen.';
    END IF;
    IF jsonb_typeof(p_def -> 'components') <> 'array' OR jsonb_array_length(p_def -> 'components') NOT BETWEEN 1 AND 40 THEN
      RETURN 'A lab test has 1 to 40 components (one for a single result).';
    END IF;
    FOR x IN SELECT * FROM jsonb_array_elements(p_def -> 'components') LOOP
      IF jsonb_typeof(x) <> 'object' OR coalesce(x ->> 'code', '') !~ '^[a-z0-9_]{1,30}$' OR length(btrim(coalesce(x ->> 'label', ''))) NOT BETWEEN 1 AND 80
         OR coalesce(x ->> 'kind', '') NOT IN ('numeric', 'choice', 'text') OR length(coalesce(x ->> 'unit', '')) > 20 THEN
        RETURN 'Each component has a code (a-z, 0-9, _), a label, a kind (numeric, choice or text), and optionally a unit.';
      END IF;
      IF x ->> 'kind' = 'numeric' AND x ? 'ranges' AND jsonb_typeof(x -> 'ranges') <> 'null' THEN
        IF jsonb_typeof(x -> 'ranges') <> 'array' OR jsonb_array_length(x -> 'ranges') > 10 THEN
          RETURN format('%s: up to 10 reference ranges.', x ->> 'label');
        END IF;
        FOR y IN SELECT * FROM jsonb_array_elements(x -> 'ranges') LOOP
          IF jsonb_typeof(y) <> 'object' OR coalesce(y ->> 'sex', 'any') NOT IN ('any', 'male', 'female')
             OR EXISTS (SELECT 1 FROM unnest(ARRAY['age_min', 'age_max', 'low', 'high', 'critical_low', 'critical_high']) k
                         WHERE y ? k AND jsonb_typeof(y -> k) NOT IN ('number', 'null'))
             OR (y ->> 'age_min')::numeric < 0 OR (y ->> 'age_max')::numeric > 150
             OR (y ->> 'age_min')::numeric >= (y ->> 'age_max')::numeric THEN
            RETURN format('%s: each range has a sex (any, male or female), optionally an age band in years (from, up to), and numeric limits.', x ->> 'label');
          END IF;
          IF (y ->> 'low')::numeric > (y ->> 'high')::numeric
             OR (y ->> 'critical_low')::numeric > (y ->> 'low')::numeric
             OR (y ->> 'critical_high')::numeric < (y ->> 'high')::numeric
             OR (y ->> 'critical_low')::numeric >= (y ->> 'critical_high')::numeric THEN
            RETURN format('%s: the limits must be in order (critical low, low, high, critical high).', x ->> 'label');
          END IF;
        END LOOP;
      ELSIF x ->> 'kind' = 'choice' THEN
        IF jsonb_typeof(x -> 'choices') <> 'array' OR jsonb_array_length(x -> 'choices') NOT BETWEEN 1 AND 20 THEN
          RETURN format('%s: a choice has 1 to 20 answers.', x ->> 'label');
        END IF;
        FOR y IN SELECT * FROM jsonb_array_elements(x -> 'choices') LOOP
          IF jsonb_typeof(y) <> 'object' OR length(btrim(coalesce(y ->> 'value', ''))) NOT BETWEEN 1 AND 40
             OR coalesce(y ->> 'flag', 'none') NOT IN ('none', 'abnormal', 'critical') THEN
            RETURN format('%s: each answer has a value and optionally a mark (abnormal or critical).', x ->> 'label');
          END IF;
        END LOOP;
        SELECT count(*) - count(DISTINCT lower(btrim(e ->> 'value'))) INTO n FROM jsonb_array_elements(x -> 'choices') e;
        IF n > 0 THEN
          RETURN format('%s: each answer must be different.', x ->> 'label');
        END IF;
      END IF;
    END LOOP;
    SELECT count(*) - count(DISTINCT e ->> 'code') INTO n FROM jsonb_array_elements(p_def -> 'components') e;
    IF n > 0 THEN
      RETURN 'Each component needs its own code.';
    END IF;
  ELSIF p_type = 'terminology' AND p_key LIKE 'imaging.%' THEN
    IF length(btrim(coalesce(p_def ->> 'name', ''))) NOT BETWEEN 1 AND 120 OR length(btrim(coalesce(p_def ->> 'modality', ''))) NOT BETWEEN 1 AND 40
       OR length(coalesce(p_def ->> 'body_part', '')) > 60 OR length(coalesce(p_def ->> 'preparation', '')) > 500 THEN
      RETURN 'An imaging procedure has a name and a modality, and optionally a body part and preparation instructions.';
    END IF;
  ELSIF p_type = 'workflow' AND p_key = 'results_release' THEN
    IF jsonb_typeof(p_def -> 'two_person_release') <> 'boolean' THEN
      RETURN 'Say whether results need a second person to release them.';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_shape_problem(text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_config_shape_problem(text, text, jsonb) TO authenticated, service_role;

-- ── 2. Orders, results, acknowledgements ────────────────────────────────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'lab_requests_status_check') THEN
    ALTER TABLE public.lab_requests ADD CONSTRAINT lab_requests_status_check CHECK (status IN ('pending', 'completed', 'cancelled'));
  END IF;
END $$;

ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS imaging_key text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS catalogue_version_id uuid REFERENCES public.hospital_config_versions(id);
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS modality text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS reported_at timestamptz;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS reported_by_id uuid;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS reported_by_name text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS released_at timestamptz;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS released_by_id uuid;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS released_by_name text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS cancelled_by_name text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS cancel_reason text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS result_version integer NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'imaging_requests_status_check') THEN
    ALTER TABLE public.imaging_requests ADD CONSTRAINT imaging_requests_status_check CHECK (status IN ('pending', 'reported', 'completed', 'cancelled'));
  END IF;
END $$;
UPDATE public.imaging_requests SET released_at = created_at, released_by_name = performed_by, result_version = 1
 WHERE status = 'completed' AND released_at IS NULL;

CREATE TABLE IF NOT EXISTS public.lab_order_items (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_request_id        uuid NOT NULL REFERENCES public.lab_requests(id),
  patient_id            uuid NOT NULL REFERENCES public.encounters(id),
  business_id           uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  line_no               integer NOT NULL,
  test_key              text,
  catalogue_version_id  uuid REFERENCES public.hospital_config_versions(id),
  test_name             text NOT NULL CHECK (btrim(test_name) <> '' AND length(test_name) <= 120),
  status                text NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'resulted', 'released', 'cancelled')),
  critical              boolean NOT NULL DEFAULT false,
  result_version        integer NOT NULL DEFAULT 0,
  resulted_at           timestamptz,
  resulted_by_id        uuid,
  resulted_by_name      text,
  released_at           timestamptz,
  released_by_id        uuid,
  released_by_name      text,
  cancelled_at          timestamptz,
  cancelled_by_name     text,
  cancel_reason         text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 500),
  created_at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT lab_order_items_line UNIQUE (lab_request_id, line_no)
);
CREATE INDEX IF NOT EXISTS lab_order_items_patient_idx ON public.lab_order_items (patient_id);
CREATE INDEX IF NOT EXISTS lab_order_items_open_idx ON public.lab_order_items (business_id, status);

INSERT INTO public.lab_order_items (lab_request_id, patient_id, business_id, line_no, test_name, status, result_version,
                                    released_at, released_by_name, created_at)
SELECT l.id, l.patient_id, l.business_id, t.n,
       left(coalesce(nullif(btrim(CASE WHEN jsonb_typeof(t.x) = 'object' THEN t.x ->> 'name' ELSE t.x #>> '{}' END), ''), 'Test'), 120),
       CASE WHEN l.status = 'completed' THEN 'released' ELSE 'ordered' END,
       CASE WHEN l.status = 'completed' THEN 1 ELSE 0 END,
       CASE WHEN l.status = 'completed' THEN coalesce((SELECT min(r.created_at) FROM public.lab_results r WHERE r.lab_request_id = l.id), l.created_at) END,
       CASE WHEN l.status = 'completed' THEN (SELECT r.performed_by FROM public.lab_results r WHERE r.lab_request_id = l.id ORDER BY r.created_at LIMIT 1) END,
       l.created_at
  FROM public.lab_requests l
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(l.tests) = 'array' THEN l.tests ELSE '[]'::jsonb END) WITH ORDINALITY AS t(x, n)
 WHERE l.patient_id IS NOT NULL AND l.business_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.lab_request_id = l.id);

CREATE TABLE IF NOT EXISTS public.lab_result_values (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id          uuid NOT NULL REFERENCES public.lab_order_items(id),
  patient_id       uuid NOT NULL REFERENCES public.encounters(id),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  entry_no         integer NOT NULL CHECK (entry_no > 0),
  component_code   text NOT NULL,
  label            text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('numeric', 'choice', 'text')),
  value_numeric    numeric,
  value_text       text CHECK (value_text IS NULL OR length(value_text) <= 2000),
  unit             text,
  range_applied    jsonb,
  flag             text CHECK (flag IS NULL OR flag IN ('normal', 'low', 'high', 'critical_low', 'critical_high', 'abnormal', 'critical')),
  reason           text CHECK (reason IS NULL OR length(reason) <= 500),
  entered_by_id    uuid,
  entered_by_name  text,
  entered_role     text,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT lab_result_values_once UNIQUE (item_id, entry_no, component_code),
  CONSTRAINT lab_result_values_has_value CHECK (value_numeric IS NOT NULL OR nullif(btrim(coalesce(value_text, '')), '') IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS lab_result_values_item_idx ON public.lab_result_values (item_id, entry_no);
-- Results recorded by the earlier Lab screen become the first entry of their line (as text, unflagged).
INSERT INTO public.lab_result_values (item_id, patient_id, business_id, entry_no, component_code, label, kind, value_text, unit, reason,
                                      entered_by_id, entered_by_name, created_at)
SELECT i.id, i.patient_id, i.business_id, 1, 'result', i.test_name, 'text', left(btrim(m.x ->> 'result'), 2000),
       nullif(left(btrim(coalesce(m.x ->> 'unit', '')), 20), ''), 'Recorded by the earlier Lab screen.', r.performed_by_id, r.performed_by, r.created_at
  FROM public.lab_order_items i
  JOIN LATERAL (SELECT * FROM public.lab_results r0 WHERE r0.lab_request_id = i.lab_request_id ORDER BY r0.created_at LIMIT 1) r ON true
  CROSS JOIN LATERAL (SELECT y FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.results) = 'array' THEN r.results ELSE '[]'::jsonb END) y
                       WHERE jsonb_typeof(y) = 'object' AND lower(btrim(coalesce(y ->> 'test_name', y ->> 'test', ''))) = lower(btrim(i.test_name)) LIMIT 1) m(x)
 WHERE nullif(btrim(coalesce(m.x ->> 'result', '')), '') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM public.lab_result_values v WHERE v.item_id = i.id);

CREATE TABLE IF NOT EXISTS public.imaging_reports (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  imaging_request_id  uuid NOT NULL REFERENCES public.imaging_requests(id),
  patient_id          uuid NOT NULL REFERENCES public.encounters(id),
  business_id         uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  entry_no            integer NOT NULL CHECK (entry_no > 0),
  technique           text CHECK (technique IS NULL OR length(technique) <= 2000),
  findings            text NOT NULL CHECK (btrim(findings) <> '' AND length(findings) <= 20000),
  impression          text CHECK (impression IS NULL OR length(impression) <= 4000),
  report_url          text CHECK (report_url IS NULL OR report_url ~* '^https://[^[:space:]]+$'),
  reason              text CHECK (reason IS NULL OR length(reason) <= 500),
  entered_by_id       uuid,
  entered_by_name     text,
  entered_role        text,
  created_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT imaging_reports_once UNIQUE (imaging_request_id, entry_no)
);
-- Reports recorded by the earlier Imaging screen become the first entry of their scan.
INSERT INTO public.imaging_reports (imaging_request_id, patient_id, business_id, entry_no, findings, report_url, reason, entered_by_name, created_at)
SELECT r.id, r.patient_id, r.business_id, 1, left(btrim(r.report), 20000),
       CASE WHEN r.report_url ~* '^https://[^[:space:]]+$' THEN r.report_url END, 'Recorded by the earlier Imaging screen.', r.performed_by, r.created_at
  FROM public.imaging_requests r
 WHERE r.status = 'completed' AND nullif(btrim(coalesce(r.report, '')), '') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM public.imaging_reports x WHERE x.imaging_request_id = r.id);

CREATE TABLE IF NOT EXISTS public.result_acknowledgements (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id       uuid NOT NULL REFERENCES public.encounters(id),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  subject_type     text NOT NULL CHECK (subject_type IN ('lab_item', 'imaging')),
  subject_id       uuid NOT NULL,
  result_version   integer NOT NULL CHECK (result_version > 0),
  critical         boolean NOT NULL DEFAULT false,
  note             text CHECK (note IS NULL OR length(note) <= 1000),
  by_id            uuid,
  by_name          text,
  by_role          text,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT result_acknowledgements_once UNIQUE (subject_type, subject_id, result_version),
  CONSTRAINT result_acknowledgements_critical_note CHECK (NOT critical OR nullif(btrim(coalesce(note, '')), '') IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS result_acknowledgements_patient_idx ON public.result_acknowledgements (patient_id);

-- A line changes only in its status fields, forward, and never once cancelled.
CREATE OR REPLACE FUNCTION public.lab_order_items_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_moving text[] := ARRAY['status', 'critical', 'result_version', 'resulted_at', 'resulted_by_id', 'resulted_by_name', 'released_at',
                           'released_by_id', 'released_by_name', 'cancelled_at', 'cancelled_by_name', 'cancel_reason'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'An ordered test cannot be deleted; it is cancelled with a reason.' USING ERRCODE = '42501';
  END IF;
  IF (to_jsonb(NEW) - v_moving) IS DISTINCT FROM (to_jsonb(OLD) - v_moving) THEN
    RAISE EXCEPTION 'An ordered test cannot be changed; cancel it and order again.' USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'cancelled' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'This test was cancelled.' USING ERRCODE = '42501';
  END IF;
  IF NEW.result_version < OLD.result_version THEN
    RAISE EXCEPTION 'A released result cannot be withdrawn; amend it.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.lab_order_items_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS lab_order_items_guard ON public.lab_order_items;
CREATE TRIGGER lab_order_items_guard BEFORE UPDATE OR DELETE ON public.lab_order_items
  FOR EACH ROW EXECUTE FUNCTION public.lab_order_items_guard();

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['lab_order_items', 'lab_result_values', 'imaging_reports', 'result_acknowledgements'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT ON public.%I TO service_role', t);
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_row_matches_patient ON public.%I', t);
    EXECUTE format('CREATE TRIGGER hospital_row_matches_patient BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_row_matches_patient()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_audit_row ON public.%I', t);
    EXECUTE format('CREATE TRIGGER hospital_audit_row AFTER INSERT %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_audit_row()',
                   CASE WHEN t = 'lab_order_items' THEN 'OR UPDATE' ELSE '' END, t);
    IF t <> 'lab_order_items' THEN
      EXECUTE format('DROP TRIGGER IF EXISTS hospital_clinical_row_immutable ON public.%I', t);
      EXECUTE format('CREATE TRIGGER hospital_clinical_row_immutable BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_clinical_row_immutable()', t);
    END IF;
  END LOOP;
END $$;
GRANT UPDATE ON public.lab_order_items TO service_role;

DROP POLICY IF EXISTS "lab_order_items: read" ON public.lab_order_items;
CREATE POLICY "lab_order_items: read" ON public.lab_order_items FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'lab') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "lab_result_values: read" ON public.lab_result_values;
CREATE POLICY "lab_result_values: read" ON public.lab_result_values FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'lab') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "imaging_reports: read" ON public.imaging_reports;
CREATE POLICY "imaging_reports: read" ON public.imaging_reports FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'imaging') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "result_acknowledgements: read" ON public.result_acknowledgements;
CREATE POLICY "result_acknowledgements: read" ON public.result_acknowledgements FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'lab', 'imaging') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());

-- Every write to the order and result tables is a function from here on.
DROP POLICY IF EXISTS "lab_requests: request" ON public.lab_requests;
DROP POLICY IF EXISTS "lab_requests: work" ON public.lab_requests;
DROP POLICY IF EXISTS "lab_results: record" ON public.lab_results;
DROP POLICY IF EXISTS "imaging_requests: request" ON public.imaging_requests;
DROP POLICY IF EXISTS "imaging_requests: report" ON public.imaging_requests;
REVOKE INSERT, UPDATE, DELETE ON public.lab_requests, public.lab_results, public.imaging_requests FROM authenticated;

-- ── 3. Helpers ──────────────────────────────────────────────────────────────

-- The patient's recorded sex ('male', 'female' or NULL) and age in years (NULL without a readable date of birth).
CREATE OR REPLACE FUNCTION public.hospital_patient_sex_age(p_patient_id uuid, OUT sex text, OUT age_years numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT CASE lower(btrim(coalesce(c.gender, ''))) WHEN 'male' THEN 'male' WHEN 'm' THEN 'male' WHEN 'female' THEN 'female' WHEN 'f' THEN 'female' END,
         CASE WHEN c.date_of_birth ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' AND left(c.date_of_birth, 10)::date <= current_date
              THEN round(((current_date - left(c.date_of_birth, 10)::date) / 365.25)::numeric, 3) END
    FROM public.encounters e JOIN public.clients c ON c.id = e.client_id WHERE e.id = p_patient_id
$$;
REVOKE ALL ON FUNCTION public.hospital_patient_sex_age(uuid) FROM PUBLIC, anon, authenticated;

-- The first range that applies to this patient: its sex is 'any' or the patient's recorded sex; its age band (from,
-- up to but not including) contains the patient's age. A sex- or age-specific range never applies when that is unknown.
CREATE OR REPLACE FUNCTION public.hospital_pick_range(p_ranges jsonb, p_sex text, p_age numeric)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT r.x FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_ranges) = 'array' THEN p_ranges ELSE '[]'::jsonb END) WITH ORDINALITY AS r(x, n)
   WHERE (coalesce(r.x ->> 'sex', 'any') = 'any' OR r.x ->> 'sex' = p_sex)
     AND (jsonb_typeof(r.x -> 'age_min') IS DISTINCT FROM 'number' OR (p_age IS NOT NULL AND p_age >= (r.x ->> 'age_min')::numeric))
     AND (jsonb_typeof(r.x -> 'age_max') IS DISTINCT FROM 'number' OR (p_age IS NOT NULL AND p_age < (r.x ->> 'age_max')::numeric))
   ORDER BY r.n LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.hospital_pick_range(jsonb, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_pick_range(jsonb, text, numeric) TO authenticated, service_role;

-- The flag for a numeric value against a range (NULL range or no limits: no flag). A value equal to a limit is inside it.
CREATE OR REPLACE FUNCTION public.hospital_numeric_flag(p_value numeric, p_range jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT CASE
    WHEN p_range IS NULL OR p_value IS NULL THEN NULL
    WHEN jsonb_typeof(p_range -> 'critical_low') = 'number' AND p_value < (p_range ->> 'critical_low')::numeric THEN 'critical_low'
    WHEN jsonb_typeof(p_range -> 'critical_high') = 'number' AND p_value > (p_range ->> 'critical_high')::numeric THEN 'critical_high'
    WHEN jsonb_typeof(p_range -> 'low') = 'number' AND p_value < (p_range ->> 'low')::numeric THEN 'low'
    WHEN jsonb_typeof(p_range -> 'high') = 'number' AND p_value > (p_range ->> 'high')::numeric THEN 'high'
    WHEN EXISTS (SELECT 1 FROM unnest(ARRAY['low', 'high', 'critical_low', 'critical_high']) k WHERE jsonb_typeof(p_range -> k) = 'number') THEN 'normal'
  END
$$;
REVOKE ALL ON FUNCTION public.hospital_numeric_flag(numeric, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_numeric_flag(numeric, jsonb) TO authenticated, service_role;

-- Whether this hospital requires a second person to release results (its active workflow / results_release; off when
-- the hospital has not set it).
CREATE OR REPLACE FUNCTION public.hospital_two_person_release(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT coalesce((SELECT (v.definition ->> 'two_person_release')::boolean FROM public.hospital_config_versions v
                    WHERE v.business_id = p_business_id AND v.config_type = 'workflow' AND v.config_key = 'results_release'
                      AND v.status = 'active' LIMIT 1), false)
$$;
REVOKE ALL ON FUNCTION public.hospital_two_person_release(uuid) FROM PUBLIC, anon, authenticated;

-- A lab request is completed when every line is released or cancelled (cancelled if every line was). Internal.
CREATE OR REPLACE FUNCTION public.hospital_settle_lab_request(p_request_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_new text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.lab_request_id = p_request_id AND i.status NOT IN ('released', 'cancelled'))
     AND EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.lab_request_id = p_request_id) THEN
    v_new := CASE WHEN EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.lab_request_id = p_request_id AND i.status = 'released')
                  THEN 'completed' ELSE 'cancelled' END;
    UPDATE public.lab_requests SET status = v_new WHERE id = p_request_id AND status = 'pending';
  END IF;
  RETURN (SELECT status FROM public.lab_requests WHERE id = p_request_id);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_settle_lab_request(uuid) FROM PUBLIC, anon, authenticated;

-- The visit returns to the doctor when its last lab or imaging order is done (completed or cancelled). (Phase 2 rule.)
CREATE OR REPLACE FUNCTION public.hospital_results_back_to_doctor()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_status text;
BEGIN
  IF NEW.status NOT IN ('completed', 'cancelled') OR OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NULL;
  END IF;
  SELECT e.status INTO v_status FROM public.encounters e WHERE e.id = NEW.patient_id FOR UPDATE;
  IF v_status IS DISTINCT FROM 'at_lab'
     OR EXISTS (SELECT 1 FROM public.lab_requests x WHERE x.patient_id = NEW.patient_id AND x.status NOT IN ('completed', 'cancelled'))
     OR EXISTS (SELECT 1 FROM public.imaging_requests x WHERE x.patient_id = NEW.patient_id AND x.status NOT IN ('completed', 'cancelled')) THEN
    RETURN NULL;
  END IF;
  UPDATE public.encounters SET status = 'at_doctor' WHERE id = NEW.patient_id;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (NEW.patient_id, NEW.business_id, 'CareHub', 'System', 'Results', 'All results are in. The patient is back in the doctor''s queue for review.', 'results_ready');
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_results_back_to_doctor() FROM PUBLIC, anon, authenticated;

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
     AND NOT EXISTS (SELECT 1 FROM public.lab_requests x WHERE x.patient_id = p_patient_id AND x.status NOT IN ('completed', 'cancelled'))
     AND NOT EXISTS (SELECT 1 FROM public.imaging_requests x WHERE x.patient_id = p_patient_id AND x.status NOT IN ('completed', 'cancelled'))
     AND NOT EXISTS (SELECT 1 FROM public.prescriptions x WHERE x.patient_id = p_patient_id
                      AND x.status IN ('pending', 'verified', 'clarification_requested', 'rejected', 'partially_dispensed')) THEN
    UPDATE public.encounters SET status = 'discharged' WHERE id = p_patient_id;
    RETURN true;
  END IF;
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_close_visit_if_done(uuid) FROM PUBLIC, anon, authenticated;

-- ── 4. Ordering ─────────────────────────────────────────────────────────────

-- Writes a visit's lab and imaging orders. Internal: the callers check the doctor, the visit and its status.
-- p_lab: {"tests": [ "<name>" | {"key": "lab_test.<code>"} | {"name": "<name>"} ], "priority", "notes"}
-- p_imaging: [ {"key": "imaging.<code>"} | {"scan_type", "body_part"?}, with "clinical_info"? ]
-- A test named (not keyed) that matches an active catalogue entry by name is linked to it; otherwise it is ordered
-- as a test not in the catalogue.
CREATE OR REPLACE FUNCTION public.hospital_write_orders(p_patient_id uuid, p_consultation_id uuid, p_lab jsonb, p_imaging jsonb, p_default_info text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p         public.encounters%ROWTYPE;
  v_lab     jsonb := coalesce(p_lab, '{}'::jsonb);
  v_tests   jsonb := CASE WHEN jsonb_typeof(p_lab -> 'tests') = 'array' THEN p_lab -> 'tests' ELSE '[]'::jsonb END;
  v_img     jsonb := CASE WHEN jsonb_typeof(p_imaging) = 'array' THEN p_imaging ELSE '[]'::jsonb END;
  v_lines   jsonb := '[]'::jsonb;
  x         jsonb;
  v_key     text;
  v_name    text;
  v_ver     public.hospital_config_versions%ROWTYPE;
  v_by      text;
  v_req     uuid;
  v_img_ids uuid[] := '{}';
  v_one     uuid;
  n         int := 0;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(p.business_id) a LIMIT 1;
  v_by := coalesce(v_by, 'Doctor');
  FOR x IN SELECT e FROM jsonb_array_elements(v_tests) e LOOP
    v_key := NULL; v_name := NULL; v_ver := NULL;
    IF jsonb_typeof(x) = 'object' THEN
      v_key := nullif(btrim(coalesce(x ->> 'key', '')), '');
      v_name := nullif(btrim(coalesce(x ->> 'name', '')), '');
    ELSIF jsonb_typeof(x) = 'string' THEN
      v_name := nullif(btrim(x #>> '{}'), '');
    END IF;
    IF v_key IS NOT NULL THEN
      IF v_key NOT LIKE 'lab_test.%' THEN
        RAISE EXCEPTION 'That is not a lab test.' USING ERRCODE = '22023';
      END IF;
      v_ver := public.hospital_active_config(p.business_id, 'terminology', v_key);
      IF v_ver.id IS NULL THEN
        RAISE EXCEPTION 'A test ordered is no longer in this hospital''s catalogue; choose it again.' USING ERRCODE = '22023';
      END IF;
    ELSIF v_name IS NOT NULL THEN
      SELECT * INTO v_ver FROM public.hospital_config_versions v
       WHERE v.business_id = p.business_id AND v.config_type = 'terminology' AND v.config_key LIKE 'lab_test.%' AND v.status = 'active'
         AND lower(btrim(v.definition ->> 'name')) = lower(v_name)
       ORDER BY v.config_key LIMIT 1;
    ELSE
      CONTINUE;
    END IF;
    n := n + 1;
    v_lines := v_lines || jsonb_build_object('line_no', n, 'key', v_ver.config_key, 'version', v_ver.id,
                                             'name', left(coalesce(v_ver.definition ->> 'name', v_name), 120));
  END LOOP;
  IF n > 40 THEN
    RAISE EXCEPTION 'Order up to 40 tests at a time.' USING ERRCODE = '22023';
  END IF;
  IF n > 0 THEN
    INSERT INTO public.lab_requests (patient_id, business_id, consultation_id, requested_by, requested_by_id, tests, priority, notes, status)
    VALUES (p.id, p.business_id, p_consultation_id, v_by, auth.uid(),
            (SELECT jsonb_agg(jsonb_build_object('name', l ->> 'name', 'key', l ->> 'key') ORDER BY (l ->> 'line_no')::int) FROM jsonb_array_elements(v_lines) l),
            CASE WHEN v_lab ->> 'priority' IN ('urgent', 'stat') THEN 'urgent' ELSE 'routine' END, left(coalesce(v_lab ->> 'notes', ''), 2000), 'pending')
    RETURNING id INTO v_req;
    INSERT INTO public.lab_order_items (lab_request_id, patient_id, business_id, line_no, test_key, catalogue_version_id, test_name)
    SELECT v_req, p.id, p.business_id, (l ->> 'line_no')::int, l ->> 'key', (l ->> 'version')::uuid, l ->> 'name'
      FROM jsonb_array_elements(v_lines) l;
  END IF;
  FOR x IN SELECT e FROM jsonb_array_elements(v_img) e LOOP
    CONTINUE WHEN jsonb_typeof(x) <> 'object';
    v_key := nullif(btrim(coalesce(x ->> 'key', '')), '');
    v_ver := NULL;
    IF v_key IS NOT NULL THEN
      v_ver := public.hospital_active_config(p.business_id, 'terminology', v_key);
      IF v_key NOT LIKE 'imaging.%' OR v_ver.id IS NULL THEN
        RAISE EXCEPTION 'A scan ordered is no longer in this hospital''s catalogue; choose it again.' USING ERRCODE = '22023';
      END IF;
    ELSIF nullif(btrim(coalesce(x ->> 'scan_type', '')), '') IS NULL THEN
      CONTINUE;
    END IF;
    INSERT INTO public.imaging_requests (patient_id, business_id, consultation_id, requested_by, scan_type, body_part, clinical_info, status,
                                         imaging_key, catalogue_version_id, modality)
    VALUES (p.id, p.business_id, p_consultation_id, v_by,
            left(coalesce(v_ver.definition ->> 'name', btrim(x ->> 'scan_type')), 120),
            left(coalesce(nullif(btrim(coalesce(x ->> 'body_part', '')), ''), v_ver.definition ->> 'body_part', ''), 60),
            left(coalesce(nullif(btrim(coalesce(x ->> 'clinical_info', '')), ''), p_default_info, ''), 2000), 'pending',
            v_ver.config_key, v_ver.id, coalesce(v_ver.definition ->> 'modality', nullif(btrim(coalesce(x ->> 'scan_type', '')), '')))
    RETURNING id INTO v_one;
    v_img_ids := array_append(v_img_ids, v_one);
  END LOOP;
  IF cardinality(v_img_ids) > 20 THEN
    RAISE EXCEPTION 'Order up to 20 scans at a time.' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('lab_request_id', v_req, 'imaging_request_ids', to_jsonb(v_img_ids), 'tests', n, 'scans', cardinality(v_img_ids));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_write_orders(uuid, uuid, jsonb, jsonb, text) FROM PUBLIC, anon, authenticated;

-- A doctor orders tests or scans on an open visit (after results, or for an admitted patient).
CREATE OR REPLACE FUNCTION public.place_orders(p_patient_id uuid, p_lab jsonb, p_imaging jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  p      public.encounters%ROWTYPE;
  v_res  jsonb;
  v_by   text;
BEGIN
  SELECT * INTO p FROM public.encounters WHERE id = p_patient_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(p.business_id, 'doctor') OR NOT public.hospital_visit_in_scope(p.id) THEN
    RAISE EXCEPTION 'Only a doctor of this hospital can order for this patient.' USING ERRCODE = '42501';
  END IF;
  IF p.closed_at IS NOT NULL OR p.status NOT IN ('at_doctor', 'at_lab', 'at_pharmacy', 'admitted') THEN
    RAISE EXCEPTION 'Order for a visit that is open and has been seen by a doctor.' USING ERRCODE = '22023';
  END IF;
  v_res := public.hospital_write_orders(p.id, NULL, p_lab, p_imaging);
  IF (v_res ->> 'tests')::int + (v_res ->> 'scans')::int = 0 THEN
    RAISE EXCEPTION 'Choose at least one test or scan.' USING ERRCODE = '22023';
  END IF;
  IF p.status IN ('at_doctor', 'at_pharmacy') THEN
    UPDATE public.encounters SET status = 'at_lab' WHERE id = p.id;
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(p.business_id) a LIMIT 1;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (p.id, p.business_id, coalesce(v_by, ''), 'Doctor', 'Consultation', 'New tests or scans ordered.', 'order');
  PERFORM public.hospital_audit(p.business_id, 'create', 'order', p.id::text, p.client_id, v_res);
  RETURN v_res || jsonb_build_object('status', (SELECT status FROM public.encounters WHERE id = p.id));
END;
$$;
REVOKE ALL ON FUNCTION public.place_orders(uuid, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.place_orders(uuid, jsonb, jsonb) TO authenticated, service_role;

-- ── 5. Lab results ──────────────────────────────────────────────────────────

-- Enter the results of one ordered test. p_values: {"<component code>": value, ...} for a catalogued test (numbers for
-- numeric, one of the answers for choice, text for text; components left out are not reported), or {"result": "<text>",
-- "unit"?} for a test not in the catalogue. Re-entry before release, and amendment after release, need a reason; an
-- amended result is released again.
CREATE OR REPLACE FUNCTION public.record_lab_results(p_item_id uuid, p_values jsonb, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  it       public.lab_order_items%ROWTYPE;
  v_def    jsonb;
  v_sex    text;
  v_age    numeric;
  v_entry  int;
  v_by     text;
  v_role   text;
  v_vals   jsonb := CASE WHEN jsonb_typeof(p_values) = 'object' THEN p_values ELSE '{}'::jsonb END;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  c        jsonb;
  v_raw    jsonb;
  v_num    numeric;
  v_txt    text;
  v_range  jsonb;
  v_flag   text;
  n        int := 0;
  k        text;
BEGIN
  SELECT * INTO it FROM public.lab_order_items WHERE id = p_item_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(it.business_id, 'lab') OR NOT public.hospital_visit_in_scope(it.patient_id) THEN
    RAISE EXCEPTION 'Only the laboratory of this hospital can record these results.' USING ERRCODE = '42501';
  END IF;
  IF it.status = 'cancelled' THEN
    RAISE EXCEPTION 'This test was cancelled.' USING ERRCODE = '22023';
  END IF;
  IF it.status IN ('resulted', 'released') AND v_reason IS NULL THEN
    RAISE EXCEPTION '%', CASE WHEN it.status = 'released' THEN 'Enter the reason for amending a released result.'
                              ELSE 'Enter the reason for changing the results entered.' END USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(max(v.entry_no), 0) + 1 INTO v_entry FROM public.lab_result_values v WHERE v.item_id = it.id;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(it.business_id) a LIMIT 1;
  v_role := public.hospital_my_role_label(it.business_id);
  IF it.catalogue_version_id IS NOT NULL THEN
    SELECT definition INTO v_def FROM public.hospital_config_versions WHERE id = it.catalogue_version_id;
    SELECT s.sex, s.age_years INTO v_sex, v_age FROM public.hospital_patient_sex_age(it.patient_id) s;
    FOR k IN SELECT jsonb_object_keys(v_vals) LOOP
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_def -> 'components') e WHERE e ->> 'code' = k) THEN
        RAISE EXCEPTION '"%" is not part of %.', k, it.test_name USING ERRCODE = '22023';
      END IF;
    END LOOP;
    FOR c IN SELECT e FROM jsonb_array_elements(v_def -> 'components') e LOOP
      v_raw := v_vals -> (c ->> 'code');
      CONTINUE WHEN v_raw IS NULL OR jsonb_typeof(v_raw) = 'null' OR btrim(v_raw #>> '{}') = '';
      v_num := NULL; v_txt := NULL; v_range := NULL; v_flag := NULL;
      IF c ->> 'kind' = 'numeric' THEN
        IF btrim(v_raw #>> '{}') !~ '^-?[0-9]{1,12}(\.[0-9]{1,6})?$' THEN
          RAISE EXCEPTION 'Enter % as a number.', c ->> 'label' USING ERRCODE = '22023';
        END IF;
        v_num := btrim(v_raw #>> '{}')::numeric;
        v_range := public.hospital_pick_range(c -> 'ranges', v_sex, v_age);
        v_flag := public.hospital_numeric_flag(v_num, v_range);
      ELSIF c ->> 'kind' = 'choice' THEN
        SELECT e ->> 'value', CASE WHEN coalesce(e ->> 'flag', 'none') = 'none' THEN 'normal' ELSE e ->> 'flag' END INTO v_txt, v_flag
          FROM jsonb_array_elements(c -> 'choices') e WHERE lower(btrim(e ->> 'value')) = lower(btrim(v_raw #>> '{}')) LIMIT 1;
        IF v_txt IS NULL THEN
          RAISE EXCEPTION 'Choose one of the answers for %.', c ->> 'label' USING ERRCODE = '22023';
        END IF;
      ELSE
        v_txt := left(btrim(v_raw #>> '{}'), 2000);
      END IF;
      INSERT INTO public.lab_result_values (item_id, patient_id, business_id, entry_no, component_code, label, kind, value_numeric, value_text,
                                            unit, range_applied, flag, reason, entered_by_id, entered_by_name, entered_role)
      VALUES (it.id, it.patient_id, it.business_id, v_entry, c ->> 'code', c ->> 'label', c ->> 'kind', v_num, v_txt,
              nullif(c ->> 'unit', ''), v_range, v_flag, v_reason, auth.uid(), coalesce(v_by, ''), v_role);
      n := n + 1;
    END LOOP;
  ELSE
    v_txt := nullif(btrim(coalesce(v_vals ->> 'result', '')), '');
    IF v_txt IS NOT NULL THEN
      INSERT INTO public.lab_result_values (item_id, patient_id, business_id, entry_no, component_code, label, kind, value_text, unit, reason,
                                            entered_by_id, entered_by_name, entered_role)
      VALUES (it.id, it.patient_id, it.business_id, v_entry, 'result', it.test_name, 'text', left(v_txt, 2000),
              nullif(left(btrim(coalesce(v_vals ->> 'unit', '')), 20), ''), v_reason, auth.uid(), coalesce(v_by, ''), v_role);
      n := 1;
    END IF;
  END IF;
  IF n = 0 THEN
    RAISE EXCEPTION 'Enter at least one result for %.', it.test_name USING ERRCODE = '22023';
  END IF;
  UPDATE public.lab_order_items SET status = 'resulted', resulted_at = now(), resulted_by_id = auth.uid(), resulted_by_name = coalesce(v_by, '')
   WHERE id = it.id;
  PERFORM public.hospital_audit(it.business_id, 'edit', 'lab_result', it.id::text,
                                (SELECT e.client_id FROM public.encounters e WHERE e.id = it.patient_id),
                                jsonb_build_object('entry', v_entry, 'amended', it.status = 'released'));
  RETURN jsonb_build_object('item_id', it.id, 'entry_no', v_entry, 'status', 'resulted', 'amended', it.status = 'released',
                            'flags', (SELECT coalesce(jsonb_object_agg(v.component_code, v.flag), '{}'::jsonb) FROM public.lab_result_values v
                                       WHERE v.item_id = it.id AND v.entry_no = v_entry));
END;
$$;
REVOKE ALL ON FUNCTION public.record_lab_results(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_lab_results(uuid, jsonb, text) TO authenticated, service_role;

-- Release (validate) entered results. With two-person release on, not by the person who entered them.
CREATE OR REPLACE FUNCTION public.release_lab_results(p_item_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  it       public.lab_order_items%ROWTYPE;
  v_by     text;
  v_crit   boolean;
  v_any    boolean := false;
  v_reqs   uuid[] := '{}';
  r        uuid;
  v_out    jsonb := '[]'::jsonb;
BEGIN
  IF p_item_ids IS NULL OR cardinality(p_item_ids) = 0 THEN
    RAISE EXCEPTION 'Choose the results to release.' USING ERRCODE = '22023';
  END IF;
  FOR it IN SELECT * FROM public.lab_order_items WHERE id = ANY (p_item_ids) ORDER BY lab_request_id, line_no FOR UPDATE LOOP
    IF NOT public.hospital_can(it.business_id, 'lab') OR NOT public.hospital_visit_in_scope(it.patient_id) THEN
      RAISE EXCEPTION 'Only the laboratory of this hospital can release these results.' USING ERRCODE = '42501';
    END IF;
    IF it.status <> 'resulted' THEN
      RAISE EXCEPTION '% has no results waiting for release.', it.test_name USING ERRCODE = '22023';
    END IF;
    IF public.hospital_two_person_release(it.business_id) AND it.resulted_by_id IS NOT DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Another member of the laboratory must release results you entered (%).', it.test_name USING ERRCODE = '42501';
    END IF;
    SELECT a.staff_name INTO v_by FROM public.pos_actor(it.business_id) a LIMIT 1;
    v_crit := EXISTS (SELECT 1 FROM public.lab_result_values v WHERE v.item_id = it.id
                       AND v.entry_no = (SELECT max(x.entry_no) FROM public.lab_result_values x WHERE x.item_id = it.id)
                       AND v.flag IN ('critical', 'critical_low', 'critical_high'));
    v_any := v_any OR v_crit;
    UPDATE public.lab_order_items SET status = 'released', released_at = now(), released_by_id = auth.uid(), released_by_name = coalesce(v_by, ''),
                                      critical = v_crit, result_version = result_version + 1
     WHERE id = it.id;
    IF NOT it.lab_request_id = ANY (v_reqs) THEN
      v_reqs := array_append(v_reqs, it.lab_request_id);
    END IF;
    v_out := v_out || jsonb_build_object('item_id', it.id, 'critical', v_crit, 'version', it.result_version + 1);
  END LOOP;
  IF jsonb_array_length(v_out) <> cardinality(p_item_ids) THEN
    RAISE EXCEPTION 'A result to release was not found.' USING ERRCODE = '22023';
  END IF;
  FOREACH r IN ARRAY v_reqs LOOP
    PERFORM public.hospital_settle_lab_request(r);
    INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
    SELECT l.patient_id, l.business_id, coalesce(v_by, ''), 'Lab Technician', 'Laboratory',
           CASE WHEN EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.lab_request_id = l.id AND i.id = ANY (p_item_ids) AND i.critical)
                THEN 'CRITICAL lab result released. The doctor must review it now.' ELSE 'Lab results released for the doctor.' END,
           'lab_result'
      FROM public.lab_requests l WHERE l.id = r;
    PERFORM public.hospital_audit(l.business_id, 'release', 'lab_request', l.id::text, e.client_id,
                                  jsonb_build_object('items', (SELECT jsonb_agg(i.id) FROM public.lab_order_items i WHERE i.lab_request_id = l.id AND i.id = ANY (p_item_ids))))
       FROM public.lab_requests l JOIN public.encounters e ON e.id = l.patient_id WHERE l.id = r;
  END LOOP;
  RETURN jsonb_build_object('released', v_out, 'critical', v_any);
END;
$$;
REVOKE ALL ON FUNCTION public.release_lab_results(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_lab_results(uuid[]) TO authenticated, service_role;

-- A doctor, or the laboratory, cancels a test not yet released, with a reason.
CREATE OR REPLACE FUNCTION public.cancel_lab_item(p_item_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  it    public.lab_order_items%ROWTYPE;
  v_by  text;
  v_req text;
BEGIN
  SELECT * INTO it FROM public.lab_order_items WHERE id = p_item_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(it.business_id, 'doctor', 'lab') OR NOT public.hospital_visit_in_scope(it.patient_id) THEN
    RAISE EXCEPTION 'Only a doctor or the laboratory of this hospital can cancel this test.' USING ERRCODE = '42501';
  END IF;
  IF it.status NOT IN ('ordered', 'resulted') THEN
    RAISE EXCEPTION 'This test is % and cannot be cancelled.', it.status USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the reason for cancelling.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(it.business_id) a LIMIT 1;
  UPDATE public.lab_order_items SET status = 'cancelled', cancelled_at = now(), cancelled_by_name = coalesce(v_by, ''), cancel_reason = left(btrim(p_reason), 500)
   WHERE id = it.id;
  v_req := public.hospital_settle_lab_request(it.lab_request_id);
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (it.patient_id, it.business_id, coalesce(v_by, ''), coalesce(nullif(public.hospital_my_role_label(it.business_id), ''), 'Staff'), 'Laboratory',
          it.test_name || ' cancelled: ' || left(btrim(p_reason), 200), 'order');
  PERFORM public.hospital_audit(it.business_id, 'edit', 'lab_result', it.id::text,
                                (SELECT e.client_id FROM public.encounters e WHERE e.id = it.patient_id), jsonb_build_object('op', 'cancel'));
  RETURN jsonb_build_object('item_id', it.id, 'status', 'cancelled', 'request_status', v_req);
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_lab_item(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_lab_item(uuid, text) TO authenticated, service_role;

-- ── 6. Imaging ──────────────────────────────────────────────────────────────

-- Enter (or amend, with a reason) the report of a scan; it waits for release.
CREATE OR REPLACE FUNCTION public.report_imaging(p_request_id uuid, p_findings text, p_impression text, p_technique text DEFAULT NULL,
                                                 p_report_url text DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r        public.imaging_requests%ROWTYPE;
  v_by     text;
  v_entry  int;
  v_url    text := nullif(btrim(coalesce(p_report_url, '')), '');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can report this scan.' USING ERRCODE = '42501';
  END IF;
  IF r.status = 'cancelled' THEN
    RAISE EXCEPTION 'This scan was cancelled.' USING ERRCODE = '22023';
  END IF;
  IF r.status IN ('reported', 'completed') AND v_reason IS NULL THEN
    RAISE EXCEPTION '%', CASE WHEN r.status = 'completed' THEN 'Enter the reason for amending a released report.'
                              ELSE 'Enter the reason for changing the report.' END USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_findings, '')), '') IS NULL OR nullif(btrim(coalesce(p_impression, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the findings and the impression.' USING ERRCODE = '22023';
  END IF;
  IF v_url IS NOT NULL AND v_url !~* '^https://[^[:space:]]+$' THEN
    RAISE EXCEPTION 'Enter a link that starts with https://, or leave it empty.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  SELECT coalesce(max(x.entry_no), 0) + 1 INTO v_entry FROM public.imaging_reports x WHERE x.imaging_request_id = r.id;
  INSERT INTO public.imaging_reports (imaging_request_id, patient_id, business_id, entry_no, technique, findings, impression, report_url, reason,
                                      entered_by_id, entered_by_name, entered_role)
  VALUES (r.id, r.patient_id, r.business_id, v_entry, nullif(left(btrim(coalesce(p_technique, '')), 2000), ''), left(btrim(p_findings), 20000),
          left(btrim(p_impression), 4000), v_url, v_reason, auth.uid(), coalesce(v_by, ''), public.hospital_my_role_label(r.business_id));
  UPDATE public.imaging_requests SET status = 'reported', reported_at = now(), reported_by_id = auth.uid(), reported_by_name = coalesce(v_by, '')
   WHERE id = r.id;
  PERFORM public.hospital_audit(r.business_id, 'edit', 'imaging_report', r.id::text,
                                (SELECT e.client_id FROM public.encounters e WHERE e.id = r.patient_id),
                                jsonb_build_object('entry', v_entry, 'amended', r.status = 'completed'));
  RETURN jsonb_build_object('imaging_request_id', r.id, 'entry_no', v_entry, 'status', 'reported', 'amended', r.status = 'completed');
END;
$$;
REVOKE ALL ON FUNCTION public.report_imaging(uuid, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_imaging(uuid, text, text, text, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.release_imaging(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r     public.imaging_requests%ROWTYPE;
  rep   public.imaging_reports%ROWTYPE;
  v_by  text;
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can release this report.' USING ERRCODE = '42501';
  END IF;
  IF r.status <> 'reported' THEN
    RAISE EXCEPTION 'This scan has no report waiting for release.' USING ERRCODE = '22023';
  END IF;
  IF public.hospital_two_person_release(r.business_id) AND r.reported_by_id IS NOT DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Another member of imaging must release a report you entered.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO rep FROM public.imaging_reports x WHERE x.imaging_request_id = r.id ORDER BY x.entry_no DESC LIMIT 1;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  UPDATE public.imaging_requests
     SET status = 'completed', released_at = now(), released_by_id = auth.uid(), released_by_name = coalesce(v_by, ''),
         result_version = result_version + 1, performed_by = coalesce(r.reported_by_name, ''),
         report = left(concat_ws(E'\n\n', CASE WHEN rep.technique IS NOT NULL THEN 'Technique: ' || rep.technique END,
                                 'Findings: ' || rep.findings, 'Impression: ' || rep.impression), 30000),
         report_url = coalesce(rep.report_url, '')
   WHERE id = r.id;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (r.patient_id, r.business_id, coalesce(v_by, ''), 'Radiographer', 'Imaging',
          CASE WHEN r.result_version > 0 THEN 'Amended imaging report released for the doctor.' ELSE 'Imaging report released for the doctor.' END, 'imaging_result');
  PERFORM public.hospital_audit(r.business_id, 'release', 'imaging_report', r.id::text,
                                (SELECT e.client_id FROM public.encounters e WHERE e.id = r.patient_id), jsonb_build_object('version', r.result_version + 1));
  RETURN jsonb_build_object('imaging_request_id', r.id, 'status', 'completed', 'version', r.result_version + 1);
END;
$$;
REVOKE ALL ON FUNCTION public.release_imaging(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_imaging(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.cancel_imaging(p_request_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r    public.imaging_requests%ROWTYPE;
  v_by text;
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'doctor', 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only a doctor or imaging at this hospital can cancel this scan.' USING ERRCODE = '42501';
  END IF;
  IF r.status NOT IN ('pending', 'reported') THEN
    RAISE EXCEPTION 'This scan is % and cannot be cancelled.', r.status USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the reason for cancelling.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  UPDATE public.imaging_requests SET status = 'cancelled', cancelled_at = now(), cancelled_by_name = coalesce(v_by, ''),
                                     cancel_reason = left(btrim(p_reason), 500)
   WHERE id = r.id;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (r.patient_id, r.business_id, coalesce(v_by, ''), coalesce(nullif(public.hospital_my_role_label(r.business_id), ''), 'Staff'), 'Imaging',
          coalesce(r.scan_type, 'Scan') || ' cancelled: ' || left(btrim(p_reason), 200), 'order');
  PERFORM public.hospital_audit(r.business_id, 'edit', 'imaging_report', r.id::text,
                                (SELECT e.client_id FROM public.encounters e WHERE e.id = r.patient_id), jsonb_build_object('op', 'cancel'));
  RETURN jsonb_build_object('imaging_request_id', r.id, 'status', 'cancelled');
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_imaging(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_imaging(uuid, text) TO authenticated, service_role;

-- ── 7. The earlier one-step result functions (the deployed screens; stand-alone laboratories) ──

-- As before (carehub_20270208), and the request's open lines are released with the text entered for them.
CREATE OR REPLACE FUNCTION public.complete_lab_request(p_request_id uuid, p_results jsonb, p_summary text DEFAULT '')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r      public.lab_requests%ROWTYPE;
  v_by   text;
  v_id   uuid;
  it     public.lab_order_items%ROWTYPE;
  v_txt  text;
BEGIN
  SELECT * INTO r FROM public.lab_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'lab') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only the laboratory of this hospital can record these results.' USING ERRCODE = '42501';
  END IF;
  IF r.status IS DISTINCT FROM 'pending' OR EXISTS (SELECT 1 FROM public.lab_results x WHERE x.lab_request_id = r.id) THEN
    RAISE EXCEPTION 'This lab request already has its results.' USING ERRCODE = '23505';
  END IF;
  IF jsonb_typeof(p_results) IS DISTINCT FROM 'array' OR jsonb_array_length(p_results) = 0 THEN
    RAISE EXCEPTION 'Enter the results of the tests requested.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  INSERT INTO public.lab_results (lab_request_id, patient_id, business_id, performed_by, performed_by_id, results, summary, status)
  VALUES (r.id, r.patient_id, r.business_id, coalesce(v_by, ''), auth.uid(), p_results, coalesce(p_summary, ''), 'completed')
  RETURNING id INTO v_id;
  FOR it IN SELECT * FROM public.lab_order_items WHERE lab_request_id = r.id AND status IN ('ordered', 'resulted') ORDER BY line_no LOOP
    SELECT nullif(btrim(coalesce(x ->> 'result', '')), '') INTO v_txt FROM jsonb_array_elements(p_results) x
     WHERE lower(btrim(coalesce(x ->> 'test_name', ''))) = lower(btrim(it.test_name)) LIMIT 1;
    IF v_txt IS NOT NULL THEN
      INSERT INTO public.lab_result_values (item_id, patient_id, business_id, entry_no, component_code, label, kind, value_text, reason,
                                            entered_by_id, entered_by_name, entered_role)
      VALUES (it.id, it.patient_id, it.business_id, coalesce((SELECT max(v.entry_no) FROM public.lab_result_values v WHERE v.item_id = it.id), 0) + 1,
              'result', it.test_name, 'text', left(v_txt, 2000), 'Recorded by the earlier Lab screen.', auth.uid(), coalesce(v_by, ''),
              public.hospital_my_role_label(r.business_id));
    END IF;
    UPDATE public.lab_order_items SET status = 'released', resulted_at = coalesce(resulted_at, now()), resulted_by_id = coalesce(resulted_by_id, auth.uid()),
                                      resulted_by_name = coalesce(resulted_by_name, coalesce(v_by, '')), released_at = now(), released_by_id = auth.uid(),
                                      released_by_name = coalesce(v_by, ''), result_version = result_version + 1
     WHERE id = it.id;
  END LOOP;
  UPDATE public.lab_requests SET status = 'completed' WHERE id = r.id;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (r.patient_id, r.business_id, coalesce(v_by, ''), 'Lab Technician', 'Laboratory', 'Lab results are ready for the doctor.', 'lab_result');
  RETURN jsonb_build_object('lab_result_id', v_id, 'lab_request_id', r.id, 'status', 'completed');
END;
$$;
REVOKE ALL ON FUNCTION public.complete_lab_request(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_lab_request(uuid, jsonb, text) TO authenticated, service_role;

-- As before (carehub_20270208), and the report is kept as an imaging report entry, released.
CREATE OR REPLACE FUNCTION public.complete_imaging_request(p_request_id uuid, p_report text, p_report_url text DEFAULT '')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r     public.imaging_requests%ROWTYPE;
  v_by  text;
  v_url text := btrim(coalesce(p_report_url, ''));
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can report this scan.' USING ERRCODE = '42501';
  END IF;
  IF r.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'This scan has already been reported.' USING ERRCODE = '23505';
  END IF;
  IF nullif(btrim(coalesce(p_report, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the imaging report.' USING ERRCODE = '22023';
  END IF;
  IF v_url <> '' AND v_url !~* '^https://[^[:space:]]+$' THEN
    RAISE EXCEPTION 'Enter a link that starts with https://, or leave it empty.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  INSERT INTO public.imaging_reports (imaging_request_id, patient_id, business_id, entry_no, findings, report_url, reason,
                                      entered_by_id, entered_by_name, entered_role)
  VALUES (r.id, r.patient_id, r.business_id, 1, left(btrim(p_report), 20000), nullif(v_url, ''), 'Recorded by the earlier Imaging screen.',
          auth.uid(), coalesce(v_by, ''), public.hospital_my_role_label(r.business_id));
  UPDATE public.imaging_requests SET report = btrim(p_report), report_url = v_url, performed_by = coalesce(v_by, ''), status = 'completed',
                                     reported_at = now(), reported_by_id = auth.uid(), reported_by_name = coalesce(v_by, ''),
                                     released_at = now(), released_by_id = auth.uid(), released_by_name = coalesce(v_by, ''), result_version = 1
   WHERE id = r.id;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (r.patient_id, r.business_id, coalesce(v_by, ''), 'Radiographer', 'Imaging', 'Imaging report is ready for the doctor.', 'imaging_result');
  RETURN jsonb_build_object('imaging_request_id', r.id, 'status', 'completed');
END;
$$;
REVOKE ALL ON FUNCTION public.complete_imaging_request(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_imaging_request(uuid, text, text) TO authenticated, service_role;

-- ── 8. Review ───────────────────────────────────────────────────────────────

-- A doctor acknowledges released results: p_items [{"type": "lab_item"|"imaging", "id"}]. A critical result needs a
-- note of the action taken. Acknowledging the same version twice is a no-op.
CREATE OR REPLACE FUNCTION public.acknowledge_results(p_items jsonb, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  x       jsonb;
  v_pid   uuid;
  v_biz   uuid;
  v_ver   int;
  v_crit  boolean;
  v_by    text;
  v_note  text := nullif(btrim(coalesce(p_note, '')), '');
  n       int := 0;
BEGIN
  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Choose the results to acknowledge.' USING ERRCODE = '22023';
  END IF;
  FOR x IN SELECT e FROM jsonb_array_elements(p_items) e LOOP
    v_pid := NULL;
    IF x ->> 'type' = 'lab_item' AND coalesce(x ->> 'id', '') ~* '^[0-9a-f-]{36}$' THEN
      SELECT i.patient_id, i.business_id, i.result_version, i.critical INTO v_pid, v_biz, v_ver, v_crit
        FROM public.lab_order_items i WHERE i.id = (x ->> 'id')::uuid AND i.status = 'released';
    ELSIF x ->> 'type' = 'imaging' AND coalesce(x ->> 'id', '') ~* '^[0-9a-f-]{36}$' THEN
      SELECT r.patient_id, r.business_id, r.result_version, false INTO v_pid, v_biz, v_ver, v_crit
        FROM public.imaging_requests r WHERE r.id = (x ->> 'id')::uuid AND r.status = 'completed';
    END IF;
    IF v_pid IS NULL OR NOT public.hospital_can(v_biz, 'doctor') OR NOT public.hospital_visit_in_scope(v_pid) THEN
      RAISE EXCEPTION 'Only a doctor of this hospital can acknowledge released results.' USING ERRCODE = '42501';
    END IF;
    IF v_crit AND v_note IS NULL THEN
      RAISE EXCEPTION 'A critical result needs a note of the action taken.' USING ERRCODE = '22023';
    END IF;
    SELECT a.staff_name INTO v_by FROM public.pos_actor(v_biz) a LIMIT 1;
    INSERT INTO public.result_acknowledgements (patient_id, business_id, subject_type, subject_id, result_version, critical, note, by_id, by_name, by_role)
    VALUES (v_pid, v_biz, x ->> 'type', (x ->> 'id')::uuid, greatest(v_ver, 1), v_crit, left(v_note, 1000), auth.uid(), coalesce(v_by, ''),
            public.hospital_my_role_label(v_biz))
    ON CONFLICT (subject_type, subject_id, result_version) DO NOTHING;
    IF FOUND THEN
      n := n + 1;
      PERFORM public.hospital_audit(v_biz, 'sign', 'result_acknowledgement', (x ->> 'id'), (SELECT e.client_id FROM public.encounters e WHERE e.id = v_pid),
                                    jsonb_build_object('type', x ->> 'type', 'version', v_ver, 'critical', v_crit));
    END IF;
  END LOOP;
  RETURN jsonb_build_object('acknowledged', n);
END;
$$;
REVOKE ALL ON FUNCTION public.acknowledge_results(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acknowledge_results(jsonb, text) TO authenticated, service_role;

-- ── 9. Reads ────────────────────────────────────────────────────────────────

-- The hospital's active catalogue (doctors, lab, imaging).
CREATE OR REPLACE FUNCTION public.hospital_catalogue(p_business_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT CASE WHEN public.hospital_can(p_business_id, 'doctor', 'lab', 'imaging') THEN
    (SELECT coalesce(jsonb_agg(jsonb_build_object('key', v.config_key, 'version_id', v.id, 'version', v.version,
              'kind', CASE WHEN v.config_key LIKE 'lab_test.%' THEN 'lab' ELSE 'imaging' END, 'name', v.definition ->> 'name', 'definition', v.definition)
              ORDER BY v.config_key LIKE 'imaging.%', lower(v.definition ->> 'name')), '[]'::jsonb)
       FROM public.hospital_config_versions v
      WHERE v.business_id = p_business_id AND v.config_type = 'terminology' AND v.status = 'active'
        AND (v.config_key LIKE 'lab_test.%' OR v.config_key LIKE 'imaging.%'))
  ELSE '[]'::jsonb END
$$;
REVOKE ALL ON FUNCTION public.hospital_catalogue(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_catalogue(uuid) TO authenticated, service_role;

-- One lab line with its catalogue definition and every entry (newest first).
CREATE OR REPLACE FUNCTION public.hospital_lab_item_json(p_item_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT to_jsonb(i) - 'business_id' || jsonb_build_object(
           'catalogued', i.catalogue_version_id IS NOT NULL,
           'definition', (SELECT v.definition FROM public.hospital_config_versions v WHERE v.id = i.catalogue_version_id),
           'catalogue_version', (SELECT v.version FROM public.hospital_config_versions v WHERE v.id = i.catalogue_version_id),
           'entries', (SELECT coalesce(jsonb_agg(jsonb_build_object('entry_no', g.entry_no, 'reason', g.reason, 'by', g.by, 'role', g.role, 'at', g.at,
                                                                    'values', g.vals) ORDER BY g.entry_no DESC), '[]'::jsonb)
                         FROM (SELECT v.entry_no, max(v.reason) reason, max(v.entered_by_name) by, max(v.entered_role) role, min(v.created_at) at,
                                      jsonb_agg(jsonb_build_object('code', v.component_code, 'label', v.label, 'kind', v.kind, 'value_numeric', v.value_numeric,
                                                                   'value_text', v.value_text, 'unit', v.unit, 'range', v.range_applied, 'flag', v.flag)
                                                ORDER BY v.created_at) vals
                                 FROM public.lab_result_values v WHERE v.item_id = i.id GROUP BY v.entry_no) g),
           'acknowledgements', (SELECT coalesce(jsonb_agg(jsonb_build_object('version', a.result_version, 'by', a.by_name, 'at', a.created_at, 'note', a.note)
                                  ORDER BY a.created_at), '[]'::jsonb)
                                  FROM public.result_acknowledgements a WHERE a.subject_type = 'lab_item' AND a.subject_id = i.id))
    FROM public.lab_order_items i WHERE i.id = p_item_id
$$;
REVOKE ALL ON FUNCTION public.hospital_lab_item_json(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_imaging_json(p_request_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('id', r.id, 'patient_id', r.patient_id, 'scan_type', r.scan_type, 'body_part', r.body_part, 'modality', r.modality,
           'clinical_info', r.clinical_info, 'status', r.status, 'requested_by', r.requested_by, 'created_at', r.created_at,
           'imaging_key', r.imaging_key, 'catalogued', r.catalogue_version_id IS NOT NULL,
           'preparation', (SELECT v.definition ->> 'preparation' FROM public.hospital_config_versions v WHERE v.id = r.catalogue_version_id),
           'reported_by_name', r.reported_by_name, 'reported_by_id', r.reported_by_id, 'reported_at', r.reported_at, 'released_by_name', r.released_by_name, 'released_at', r.released_at,
           'cancelled_by_name', r.cancelled_by_name, 'cancelled_at', r.cancelled_at, 'cancel_reason', r.cancel_reason, 'result_version', r.result_version,
           'reports', (SELECT coalesce(jsonb_agg(jsonb_build_object('entry_no', x.entry_no, 'technique', x.technique, 'findings', x.findings,
                                 'impression', x.impression, 'report_url', x.report_url, 'reason', x.reason, 'by', x.entered_by_name, 'at', x.created_at)
                                 ORDER BY x.entry_no DESC), '[]'::jsonb) FROM public.imaging_reports x WHERE x.imaging_request_id = r.id),
           'acknowledgements', (SELECT coalesce(jsonb_agg(jsonb_build_object('version', a.result_version, 'by', a.by_name, 'at', a.created_at, 'note', a.note)
                                  ORDER BY a.created_at), '[]'::jsonb)
                                  FROM public.result_acknowledgements a WHERE a.subject_type = 'imaging' AND a.subject_id = r.id))
    FROM public.imaging_requests r WHERE r.id = p_request_id
$$;
REVOKE ALL ON FUNCTION public.hospital_imaging_json(uuid) FROM PUBLIC, anon, authenticated;

-- The lab's worklist: open requests, and those finished in the last p_days days, with the patient and each line.
CREATE OR REPLACE FUNCTION public.hospital_lab_worklist(p_business_id uuid, p_days int DEFAULT 2)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT CASE WHEN NOT public.hospital_can(p_business_id, 'lab') THEN '[]'::jsonb ELSE
    (SELECT coalesce(jsonb_agg(jsonb_build_object(
              'id', l.id, 'patient_id', l.patient_id, 'patient_name', e.full_name, 'reg_no', e.reg_no, 'priority', l.priority, 'notes', l.notes,
              'status', l.status, 'requested_by', l.requested_by, 'created_at', l.created_at,
              'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.test_name, 'status', i.status, 'critical', i.critical,
                                                                     'catalogued', i.catalogue_version_id IS NOT NULL) ORDER BY i.line_no), '[]'::jsonb)
                          FROM public.lab_order_items i WHERE i.lab_request_id = l.id))
              ORDER BY (l.status = 'pending') DESC, (l.priority = 'urgent') DESC, l.created_at), '[]'::jsonb)
       FROM public.lab_requests l JOIN public.encounters e ON e.id = l.patient_id
      WHERE l.business_id = p_business_id AND public.hospital_visit_in_scope(l.patient_id)
        AND (l.status = 'pending'
             OR EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.lab_request_id = l.id AND i.status = 'resulted')
             OR l.created_at > now() - make_interval(days => greatest(0, least(coalesce(p_days, 2), 30)))))
  END
$$;
REVOKE ALL ON FUNCTION public.hospital_lab_worklist(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_lab_worklist(uuid, int) TO authenticated, service_role;

-- One lab request for the bench (or the doctor): the patient's sex and age (for the ranges), the release rule, each
-- line with its definition and entries. Viewing is audited.
CREATE OR REPLACE FUNCTION public.hospital_lab_request_detail(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  l   public.lab_requests%ROWTYPE;
  e   public.encounters%ROWTYPE;
  v_s text;
  v_a numeric;
BEGIN
  SELECT * INTO l FROM public.lab_requests WHERE id = p_request_id;
  IF NOT FOUND OR NOT public.hospital_can(l.business_id, 'doctor', 'lab') OR NOT public.hospital_visit_in_scope(l.patient_id) THEN
    RAISE EXCEPTION 'You do not have access to this lab request.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO e FROM public.encounters WHERE id = l.patient_id;
  SELECT s.sex, s.age_years INTO v_s, v_a FROM public.hospital_patient_sex_age(l.patient_id) s;
  PERFORM public.hospital_audit(l.business_id, 'view', 'lab_request', l.id::text, e.client_id, '{}'::jsonb);
  RETURN jsonb_build_object(
    'request', jsonb_build_object('id', l.id, 'status', l.status, 'priority', l.priority, 'notes', l.notes, 'requested_by', l.requested_by, 'created_at', l.created_at),
    'patient', jsonb_build_object('encounter_id', e.id, 'full_name', e.full_name, 'reg_no', e.reg_no, 'sex', v_s, 'age_years', v_a),
    'two_person_release', public.hospital_two_person_release(l.business_id),
    'me', auth.uid(),
    'items', (SELECT coalesce(jsonb_agg(public.hospital_lab_item_json(i.id) ORDER BY i.line_no), '[]'::jsonb) FROM public.lab_order_items i WHERE i.lab_request_id = l.id));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_lab_request_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_lab_request_detail(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_imaging_worklist(p_business_id uuid, p_days int DEFAULT 2)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT CASE WHEN NOT public.hospital_can(p_business_id, 'imaging') THEN '[]'::jsonb ELSE
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'patient_id', r.patient_id, 'patient_name', e.full_name, 'reg_no', e.reg_no,
              'scan_type', r.scan_type, 'body_part', r.body_part, 'modality', r.modality, 'status', r.status, 'requested_by', r.requested_by,
              'created_at', r.created_at, 'catalogued', r.catalogue_version_id IS NOT NULL)
              ORDER BY (r.status IN ('pending', 'reported')) DESC, r.created_at), '[]'::jsonb)
       FROM public.imaging_requests r JOIN public.encounters e ON e.id = r.patient_id
      WHERE r.business_id = p_business_id AND public.hospital_visit_in_scope(r.patient_id)
        AND (r.status IN ('pending', 'reported') OR r.created_at > now() - make_interval(days => greatest(0, least(coalesce(p_days, 2), 30)))))
  END
$$;
REVOKE ALL ON FUNCTION public.hospital_imaging_worklist(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_imaging_worklist(uuid, int) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_imaging_detail(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r public.imaging_requests%ROWTYPE;
  e public.encounters%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'doctor', 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'You do not have access to this scan.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO e FROM public.encounters WHERE id = r.patient_id;
  PERFORM public.hospital_audit(r.business_id, 'view', 'imaging_request', r.id::text, e.client_id, '{}'::jsonb);
  RETURN jsonb_build_object('scan', public.hospital_imaging_json(r.id),
                            'patient', jsonb_build_object('encounter_id', e.id, 'full_name', e.full_name, 'reg_no', e.reg_no),
                            'two_person_release', public.hospital_two_person_release(r.business_id), 'me', auth.uid());
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_imaging_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_imaging_detail(uuid) TO authenticated, service_role;

-- A visit's orders and results for the doctor: every lab line (with its entries) and scan (with its reports).
CREATE OR REPLACE FUNCTION public.hospital_visit_results(p_patient_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  e public.encounters%ROWTYPE;
BEGIN
  SELECT * INTO e FROM public.encounters WHERE id = p_patient_id;
  IF NOT FOUND OR NOT public.hospital_can(e.business_id, 'doctor') OR NOT public.hospital_visit_in_scope(e.id) THEN
    RAISE EXCEPTION 'You do not have access to this visit''s results.' USING ERRCODE = '42501';
  END IF;
  PERFORM public.hospital_audit(e.business_id, 'view', 'visit_results', e.id::text, e.client_id, '{}'::jsonb);
  RETURN jsonb_build_object(
    'lab', (SELECT coalesce(jsonb_agg(public.hospital_lab_item_json(i.id) || jsonb_build_object('priority', l.priority, 'requested_by', l.requested_by,
                                                                                                'ordered_at', l.created_at)
                                      ORDER BY l.created_at, i.line_no), '[]'::jsonb)
              FROM public.lab_order_items i JOIN public.lab_requests l ON l.id = i.lab_request_id WHERE i.patient_id = e.id),
    'imaging', (SELECT coalesce(jsonb_agg(public.hospital_imaging_json(r.id) ORDER BY r.created_at), '[]'::jsonb)
                  FROM public.imaging_requests r WHERE r.patient_id = e.id));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_visit_results(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_visit_results(uuid) TO authenticated, service_role;

-- Released results no doctor has acknowledged (in their current version), critical first.
CREATE OR REPLACE FUNCTION public.hospital_results_inbox(p_business_id uuid)
RETURNS TABLE(subject_type text, subject_id uuid, patient_id uuid, patient_name text, reg_no text, encounter_status text, name text,
              critical boolean, abnormal boolean, amended boolean, released_at timestamptz, released_by text, result_version int)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT * FROM (
    SELECT 'lab_item'::text, i.id, i.patient_id, e.full_name, e.reg_no, e.status, i.test_name, i.critical,
           EXISTS (SELECT 1 FROM public.lab_result_values v WHERE v.item_id = i.id
                    AND v.entry_no = (SELECT max(x.entry_no) FROM public.lab_result_values x WHERE x.item_id = i.id)
                    AND v.flag IS NOT NULL AND v.flag <> 'normal'),
           i.result_version > 1, i.released_at, i.released_by_name, i.result_version
      FROM public.lab_order_items i JOIN public.encounters e ON e.id = i.patient_id
     WHERE i.business_id = p_business_id AND i.status = 'released'
       AND NOT EXISTS (SELECT 1 FROM public.result_acknowledgements a WHERE a.subject_type = 'lab_item' AND a.subject_id = i.id AND a.result_version = i.result_version)
    UNION ALL
    SELECT 'imaging', r.id, r.patient_id, e.full_name, e.reg_no, e.status, concat_ws(' · ', r.scan_type, nullif(r.body_part, '')), false, false,
           r.result_version > 1, r.released_at, r.released_by_name, r.result_version
      FROM public.imaging_requests r JOIN public.encounters e ON e.id = r.patient_id
     WHERE r.business_id = p_business_id AND r.status = 'completed' AND r.result_version > 0
       AND NOT EXISTS (SELECT 1 FROM public.result_acknowledgements a WHERE a.subject_type = 'imaging' AND a.subject_id = r.id AND a.result_version = r.result_version)
  ) x(subject_type, subject_id, patient_id, patient_name, reg_no, encounter_status, name, critical, abnormal, amended, released_at, released_by, result_version)
  WHERE public.hospital_can(p_business_id, 'doctor') AND public.hospital_visit_in_scope(x.patient_id)
  ORDER BY x.critical DESC, x.released_at
$$;
REVOKE ALL ON FUNCTION public.hospital_results_inbox(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_results_inbox(uuid) TO authenticated, service_role;

-- ── 10. The consultation and the timeline ───────────────────────────────────

-- complete_hospital_consultation (carehub_20270214, same signature): the orders go through hospital_write_orders
-- (catalogue keys or names; the deployed form sends names).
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
  v_imaging     jsonb := CASE WHEN jsonb_typeof(p_imaging) = 'array' THEN p_imaging ELSE '[]'::jsonb END;
  v_disposition text := coalesce(nullif(btrim(v_c ->> 'disposition'), ''), 'Discharge');
  v_dx          text := nullif(btrim(coalesce(v_c ->> 'primary_diagnosis', '')), '');
  v_doctor      text;
  v_consult     uuid;
  v_rx          uuid;
  v_labreq      uuid;
  v_img_ids     uuid[] := '{}';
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
  v_orders      jsonb;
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
  v_orders := public.hospital_write_orders(p.id, v_consult, v_lab, v_imaging, v_dx);
  v_labreq := (v_orders ->> 'lab_request_id')::uuid;
  SELECT coalesce(array_agg(x::uuid), '{}') INTO v_img_ids FROM jsonb_array_elements_text(v_orders -> 'imaging_request_ids') x;
  IF (v_orders ->> 'tests')::int > 0 THEN
    v_sent := array_append(v_sent, 'lab');
  END IF;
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

-- The timeline (carehub_20270214) also shows released lab lines (not those released by the earlier one-step screen,
-- whose result is already shown).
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
    SELECT i.released_at, 'result', i.patient_id, 'Lab result: ' || i.test_name || CASE WHEN i.result_version > 1 THEN ' (amended)' ELSE '' END,
           CASE WHEN i.critical THEN 'critical' ELSE (SELECT CASE WHEN bool_or(v.flag IS NOT NULL AND v.flag <> 'normal') THEN 'abnormal'
                                                                  WHEN bool_or(v.flag = 'normal') THEN 'within range' END
                                                        FROM public.lab_result_values v WHERE v.item_id = i.id
                                                         AND v.entry_no = (SELECT max(x.entry_no) FROM public.lab_result_values x WHERE x.item_id = i.id)) END,
           i.released_by_name, i.id
      FROM public.lab_order_items i JOIN enc e ON e.id = i.patient_id
     WHERE v_lab AND i.status = 'released' AND NOT EXISTS (SELECT 1 FROM public.lab_results r WHERE r.lab_request_id = i.lab_request_id)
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
