-- ============================================================================
-- Hospital Model: catalogues, orders, the laboratory, imaging results and
-- review. The hospital's own lab test and imaging catalogue (versioned
-- configuration); one order line per test; the laboratory lifecycle (requested,
-- accepted, sample collected, processing, completed, validated, released,
-- reviewed) with the hospital choosing its optional steps; specimens (collected,
-- received, rejected with a reason); structured results with comments and the
-- flag worked out from the catalogue version on the order; validation by an
-- authorised person before release; amendments with a reason; critical-result
-- alerts (clinician notification, acknowledgement, escalation, their own trail);
-- imaging reports; the doctor's acknowledgement of every released result.
-- (docs/architecture/Hospital-Orders-and-Results.md,
--  docs/architecture/Hospital-Laboratory.md)
--
-- STATUS: APPLIED 2026-11-30 in seven parts (statements unchanged, comments
--   removed) as versions 20261130155844, 20261130160112, 20261130160313,
--   20261130160435, 20261130160603, 20261130160852, 20261130161014
--   (carehub_20270216_hospital_orders_results_part1..part7), before the app
--   that uses it was deployed. After the apply: all 50 functions defined here
--   matched this file (normalized md5, one overload each); RLS on for all nine
--   new tables; the backfill gave both live lab requests their order lines
--   (4 lines: 3 requested, 1 released) and the live imaging request its status.
--   Live probe (rolled back; no rows left behind) as the QA hospital's real
--   roles on an at_doctor visit, with a test catalogue entry whose limits are
--   arbitrary numbers, not clinical values: the owner activated the entry; the
--   doctor ordered it (visit at_lab); the lab could not enter results before a
--   specimen; the nurse could not record, could not read the line, collected
--   from the collection list (type Blood from the catalogue) and could not
--   receive; the lab received and recorded a critical-low value; release before
--   validation was refused; the doctor saw "completed" with no values (table
--   and visit results) and could not validate; another business's owner saw no
--   lines, no values, no worklist and was refused the detail; the lab validated
--   and released (critical); the alert reached the lab's list; the doctor then
--   saw the value and flag and the result in the inbox; acknowledging without a
--   note was refused, with a note it closed the alert and set "reviewed"; the
--   doctor and the database owner could not edit a value, and the database
--   owner could not delete the trail. Trail: requested > collected > completed
--   > validated > released > reviewed; alert: notified, viewed, acknowledged;
--   audit: specimen create, result edit, approve, release, acknowledgement.
--   Written 2026-11-30 and extended the same day into the
--   laboratory module, before any apply (one migration, each function defined
--   once). Tested on PGlite (apps/carefind/src/test/hospital/
--   hospitalOrdersResults.db.test.js, hospitalLaboratory.db.test.js).
--   Compatible with the deployed app (complete_hospital_consultation keeps its
--   signature and accepts test names; complete_lab_request and
--   complete_imaging_request keep working and also settle the new lines).
--   Applied, probed, then deployed. A later migration retires the one-step result
--   functions for hospitals.
--   Drift check 2026-11-30: the seven functions re-created here matched their
--   committed definitions in production (normalized md5).
--
-- OWNER DECISIONS (2026-11-30): lab and imaging together; each hospital enters
-- and approves its own catalogue (no clinical values are shipped); diagnoses
-- stay free text; stand-alone laboratory businesses are unchanged. Laboratory
-- module brief (2026-11-30): configurable lifecycle states; specimens; results
-- with validation and release; critical-result framework with thresholds only
-- from the hospital's approved catalogue; patient-record integration.
--
-- FIX
-- ---
-- 1. Catalogue and workflow shapes (hospital_config_shape_problem, checked at
--    approval):
--      terminology / lab_test.<code>   {"name", "specimen"?, "components": [{"code",
--        "label", "kind": "numeric"|"choice"|"text", "unit"?, "ranges"?: [{"sex"?:
--        "any"|"male"|"female", "age_min"?, "age_max"?, "low"?, "high"?,
--        "critical_low"?, "critical_high"?}], "choices"?: [{"value", "flag"?:
--        "abnormal"|"critical"}]}]}  1-40 components, up to 10 ranges, 1-20 choices
--      terminology / imaging.<code>    {"name", "modality", "body_part"?, "preparation"?}
--      workflow / results_release      {"two_person_release": true|false}  (imaging)
--      workflow / lab_lifecycle        {"require_acceptance"?, "require_specimen"?,
--        "processing_step"?, "release_on_validation"?, "validator_must_differ"?:
--        booleans; "validator_roles"?, "escalate_to_roles"?: role names;
--        "critical_ack_minutes"?: 5-1440}
--    Defaults when a hospital sets none: no acceptance step, a received
--    specimen before results, no separate processing step, release separate
--    from validation, any laboratory member validates, no escalation timer.
-- 2. The laboratory order: lab_requests (the requesting clinician and their
--    staff record, the requesting department, priority, notes, timestamps) and
--    lab_order_items (one per test, its catalogue version or none, its status
--    and who and when for each step). Existing requests get lines; results and
--    reports from the earlier screens become released first entries.
-- 3. Specimens (lab_specimens): type, accession number, collected (when, by
--    whom: laboratory or nurse), received, or rejected with a reason, which
--    frees its tests for a new collection.
-- 4. Results: lab_result_entries (who, when, reason, comment) and
--    lab_result_values (value, unit, the range applied, the flag, a comment).
--    Never changed. Entering results makes a test completed, never released.
-- 5. Flags are computed here from the version on the order and the patient's
--    recorded sex and age; a value equal to a limit is inside it; no matching
--    range, no flag; choices carry the hospital's own marks.
-- 6. Validation (validate_lab_results): a laboratory member whose role the
--    hospital allows; not the person who entered the results when the hospital
--    requires a second person. Release (release_lab_results) of validated
--    results only, or on validation when the hospital chooses. Doctors read
--    only released entries (policies and reads); the laboratory reads all.
-- 7. Critical results: an alert per released critical result to the requesting
--    clinician (patient_messages carry no values), viewed / contacted /
--    escalated / acknowledged events, escalation when the hospital's time
--    passes (run whenever the laboratory or a doctor opens a worklist), closed
--    by the doctor's acknowledgement (a note of the action taken).
-- 8. lab_order_events: every status change (by trigger) and specimen event.
-- 9. Review: hospital_results_inbox, hospital_visit_results,
--    hospital_patient_results (the longitudinal record), acknowledge_results
--    (a lab result becomes reviewed).
-- 10. Writes: direct INSERT and UPDATE on lab_requests, lab_results and
--    imaging_requests are withdrawn from authenticated; the new tables have no
--    client writes.
-- 11. complete_hospital_consultation (same signature) writes orders through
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
  ELSIF p_type = 'workflow' AND p_key = 'lab_lifecycle' THEN
    IF EXISTS (SELECT 1 FROM unnest(ARRAY['require_acceptance', 'require_specimen', 'processing_step', 'release_on_validation', 'validator_must_differ']) k
                WHERE p_def ? k AND jsonb_typeof(p_def -> k) <> 'boolean') THEN
      RETURN 'Each laboratory workflow step is on or off.';
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(ARRAY['validator_roles', 'escalate_to_roles']) k
                WHERE p_def ? k AND (jsonb_typeof(p_def -> k) <> 'array' OR jsonb_array_length(p_def -> k) > 20
                                     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_def -> k) r WHERE jsonb_typeof(r) <> 'string' OR length(btrim(r #>> '{}')) NOT BETWEEN 1 AND 60))) THEN
      RETURN 'Roles are listed by name (up to 20).';
    END IF;
    IF p_def ? 'critical_ack_minutes' AND jsonb_typeof(p_def -> 'critical_ack_minutes') <> 'null'
       AND (jsonb_typeof(p_def -> 'critical_ack_minutes') <> 'number' OR (p_def ->> 'critical_ack_minutes') !~ '^[0-9]{1,4}$'
            OR (p_def ->> 'critical_ack_minutes')::int NOT BETWEEN 5 AND 1440) THEN
      RETURN 'The time to acknowledge a critical result is 5 to 1440 minutes, or not set.';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_shape_problem(text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_config_shape_problem(text, text, jsonb) TO authenticated, service_role;

-- ── 2. Orders, specimens, results, acknowledgements, the event log ─────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'lab_requests_status_check') THEN
    ALTER TABLE public.lab_requests ADD CONSTRAINT lab_requests_status_check CHECK (status IN ('pending', 'completed', 'cancelled'));
  END IF;
END $$;
-- The laboratory order (header): the requesting clinician's staff record and the department the order came from.
ALTER TABLE public.lab_requests ADD COLUMN IF NOT EXISTS requested_by_staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL;
ALTER TABLE public.lab_requests ADD COLUMN IF NOT EXISTS requesting_department text;

ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS imaging_key text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS catalogue_version_id uuid REFERENCES public.hospital_config_versions(id);
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS modality text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS reported_at timestamptz;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS reported_by_id uuid;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS reported_by_name text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS released_at timestamptz;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS released_by_id uuid;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS released_by_name text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS released_entry_no integer;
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

-- A specimen: collected (by whom, when), received in the laboratory, or rejected with a reason. One specimen may serve
-- several tests of the same order; a rejected specimen frees its tests for a new collection.
CREATE TABLE IF NOT EXISTS public.lab_specimens (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_request_id     uuid NOT NULL REFERENCES public.lab_requests(id),
  patient_id         uuid NOT NULL REFERENCES public.encounters(id),
  business_id        uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  accession_no       text NOT NULL,
  specimen_type      text NOT NULL CHECK (btrim(specimen_type) <> '' AND length(specimen_type) <= 60),
  status             text NOT NULL DEFAULT 'collected' CHECK (status IN ('collected', 'received', 'rejected')),
  collected_at       timestamptz NOT NULL,
  collected_by_id    uuid,
  collected_by_name  text,
  received_at        timestamptz,
  received_by_id     uuid,
  received_by_name   text,
  rejected_at        timestamptz,
  rejected_by_name   text,
  rejection_reason   text CHECK (rejection_reason IS NULL OR length(rejection_reason) <= 500),
  created_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT lab_specimens_accession UNIQUE (business_id, accession_no),
  CONSTRAINT lab_specimens_rejection CHECK (status <> 'rejected' OR nullif(btrim(coalesce(rejection_reason, '')), '') IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS lab_specimens_request_idx ON public.lab_specimens (lab_request_id);

-- One line per ordered test. Its status is the laboratory's progress on it; the steps a hospital uses are its
-- workflow / lab_lifecycle (acceptance, processing and a separate release are optional steps):
--   requested → accepted → collected → processing → completed → validated → released → reviewed; cancelled.
CREATE TABLE IF NOT EXISTS public.lab_order_items (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_request_id        uuid NOT NULL REFERENCES public.lab_requests(id),
  patient_id            uuid NOT NULL REFERENCES public.encounters(id),
  business_id           uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  line_no               integer NOT NULL,
  test_key              text,
  catalogue_version_id  uuid REFERENCES public.hospital_config_versions(id),
  test_name             text NOT NULL CHECK (btrim(test_name) <> '' AND length(test_name) <= 120),
  status                text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'accepted', 'collected', 'processing', 'completed',
                                                                         'validated', 'released', 'reviewed', 'cancelled')),
  specimen_id           uuid REFERENCES public.lab_specimens(id),
  critical              boolean NOT NULL DEFAULT false,
  result_version        integer NOT NULL DEFAULT 0,
  accepted_at           timestamptz,
  accepted_by_name      text,
  processing_at         timestamptz,
  processing_by_name    text,
  resulted_at           timestamptz,
  resulted_by_id        uuid,
  resulted_by_name      text,
  validated_at          timestamptz,
  validated_by_id       uuid,
  validated_by_name     text,
  validated_entry_no    integer,
  released_at           timestamptz,
  released_by_id        uuid,
  released_by_name      text,
  released_entry_no     integer,
  reviewed_at           timestamptz,
  reviewed_by_name      text,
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
       CASE WHEN l.status = 'completed' THEN 'released' ELSE 'requested' END,
       CASE WHEN l.status = 'completed' THEN 1 ELSE 0 END,
       CASE WHEN l.status = 'completed' THEN coalesce((SELECT min(r.created_at) FROM public.lab_results r WHERE r.lab_request_id = l.id), l.created_at) END,
       CASE WHEN l.status = 'completed' THEN (SELECT r.performed_by FROM public.lab_results r WHERE r.lab_request_id = l.id ORDER BY r.created_at LIMIT 1) END,
       l.created_at
  FROM public.lab_requests l
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(l.tests) = 'array' THEN l.tests ELSE '[]'::jsonb END) WITH ORDINALITY AS t(x, n)
 WHERE l.patient_id IS NOT NULL AND l.business_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.lab_request_id = l.id);

-- An entry of results for a line: who, when, why (a change or an amendment), and an overall comment. Its values are
-- in lab_result_values (one per component, each with its own comment).
CREATE TABLE IF NOT EXISTS public.lab_result_entries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id          uuid NOT NULL REFERENCES public.lab_order_items(id),
  patient_id       uuid NOT NULL REFERENCES public.encounters(id),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  entry_no         integer NOT NULL CHECK (entry_no > 0),
  comment          text CHECK (comment IS NULL OR length(comment) <= 2000),
  reason           text CHECK (reason IS NULL OR length(reason) <= 500),
  entered_by_id    uuid,
  entered_by_name  text,
  entered_role     text,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT lab_result_entries_once UNIQUE (item_id, entry_no)
);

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
  comment          text CHECK (comment IS NULL OR length(comment) <= 500),
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT lab_result_values_once UNIQUE (item_id, entry_no, component_code),
  CONSTRAINT lab_result_values_has_value CHECK (value_numeric IS NOT NULL OR nullif(btrim(coalesce(value_text, '')), '') IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS lab_result_values_item_idx ON public.lab_result_values (item_id, entry_no);
-- Results recorded by the earlier Lab screen become the first entry of their line (as text, unflagged), released.
INSERT INTO public.lab_result_entries (item_id, patient_id, business_id, entry_no, reason, entered_by_id, entered_by_name, created_at)
SELECT i.id, i.patient_id, i.business_id, 1, 'Recorded by the earlier Lab screen.', r.performed_by_id, r.performed_by, r.created_at
  FROM public.lab_order_items i
  JOIN LATERAL (SELECT * FROM public.lab_results r0 WHERE r0.lab_request_id = i.lab_request_id ORDER BY r0.created_at LIMIT 1) r ON true
 WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.results) = 'array' THEN r.results ELSE '[]'::jsonb END) y
                WHERE jsonb_typeof(y) = 'object' AND lower(btrim(coalesce(y ->> 'test_name', y ->> 'test', ''))) = lower(btrim(i.test_name))
                  AND nullif(btrim(coalesce(y ->> 'result', '')), '') IS NOT NULL)
   AND NOT EXISTS (SELECT 1 FROM public.lab_result_entries v WHERE v.item_id = i.id);
INSERT INTO public.lab_result_values (item_id, patient_id, business_id, entry_no, component_code, label, kind, value_text, unit, created_at)
SELECT i.id, i.patient_id, i.business_id, 1, 'result', i.test_name, 'text', left(btrim(m.x ->> 'result'), 2000),
       nullif(left(btrim(coalesce(m.x ->> 'unit', '')), 20), ''), r.created_at
  FROM public.lab_order_items i
  JOIN LATERAL (SELECT * FROM public.lab_results r0 WHERE r0.lab_request_id = i.lab_request_id ORDER BY r0.created_at LIMIT 1) r ON true
  CROSS JOIN LATERAL (SELECT y FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.results) = 'array' THEN r.results ELSE '[]'::jsonb END) y
                       WHERE jsonb_typeof(y) = 'object' AND lower(btrim(coalesce(y ->> 'test_name', y ->> 'test', ''))) = lower(btrim(i.test_name)) LIMIT 1) m(x)
 WHERE nullif(btrim(coalesce(m.x ->> 'result', '')), '') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM public.lab_result_values v WHERE v.item_id = i.id);
UPDATE public.lab_order_items i SET released_entry_no = 1, validated_entry_no = 1
 WHERE i.status = 'released' AND i.released_entry_no IS NULL AND EXISTS (SELECT 1 FROM public.lab_result_entries e WHERE e.item_id = i.id AND e.entry_no = 1);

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
-- Reports recorded by the earlier Imaging screen become the first entry of their scan, released.
INSERT INTO public.imaging_reports (imaging_request_id, patient_id, business_id, entry_no, findings, report_url, reason, entered_by_name, created_at)
SELECT r.id, r.patient_id, r.business_id, 1, left(btrim(r.report), 20000),
       CASE WHEN r.report_url ~* '^https://[^[:space:]]+$' THEN r.report_url END, 'Recorded by the earlier Imaging screen.', r.performed_by, r.created_at
  FROM public.imaging_requests r
 WHERE r.status = 'completed' AND nullif(btrim(coalesce(r.report, '')), '') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM public.imaging_reports x WHERE x.imaging_request_id = r.id);
UPDATE public.imaging_requests r SET released_entry_no = 1
 WHERE r.status = 'completed' AND r.released_entry_no IS NULL AND EXISTS (SELECT 1 FROM public.imaging_reports x WHERE x.imaging_request_id = r.id);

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

-- Every change of a line's status, and every specimen event, in order: the order's own audit trail.
CREATE TABLE IF NOT EXISTS public.lab_order_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_request_id   uuid NOT NULL REFERENCES public.lab_requests(id),
  item_id          uuid REFERENCES public.lab_order_items(id),
  specimen_id      uuid REFERENCES public.lab_specimens(id),
  patient_id       uuid NOT NULL REFERENCES public.encounters(id),
  business_id      uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  event            text NOT NULL,
  from_status      text,
  to_status        text,
  note             text,
  by_id            uuid,
  by_name          text,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS lab_order_events_request_idx ON public.lab_order_events (lab_request_id, created_at);

-- Critical results: an alert per released critical result version, to the requesting clinician, with a due time when
-- the hospital sets one (workflow / lab_lifecycle critical_ack_minutes), escalation, and its own event trail.
CREATE TABLE IF NOT EXISTS public.critical_result_alerts (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id                uuid NOT NULL REFERENCES public.lab_order_items(id),
  patient_id             uuid NOT NULL REFERENCES public.encounters(id),
  business_id            uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  result_version         integer NOT NULL CHECK (result_version > 0),
  notify_user_id         uuid,
  notify_staff_id        uuid,
  notify_name            text,
  status                 text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'escalated', 'acknowledged', 'superseded')),
  due_at                 timestamptz,
  escalation_level       integer NOT NULL DEFAULT 0,
  escalated_at           timestamptz,
  acknowledged_at        timestamptz,
  acknowledged_by_name   text,
  created_at             timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT critical_result_alerts_once UNIQUE (item_id, result_version)
);
CREATE TABLE IF NOT EXISTS public.critical_result_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_id     uuid NOT NULL REFERENCES public.critical_result_alerts(id),
  patient_id   uuid NOT NULL REFERENCES public.encounters(id),
  business_id  uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  event        text NOT NULL CHECK (event IN ('notified', 'viewed', 'contacted', 'escalated', 'acknowledged', 'superseded')),
  note         text CHECK (note IS NULL OR length(note) <= 1000),
  by_id        uuid,
  by_name      text,
  by_role      text,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS critical_result_events_alert_idx ON public.critical_result_events (alert_id, created_at);

-- Lines, specimens and alerts change only in their moving fields; nothing is deleted; a cancelled line, a rejected
-- specimen and a closed alert stay as they are.
CREATE OR REPLACE FUNCTION public.lab_order_items_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_moving text[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A laboratory record cannot be deleted; it is cancelled or rejected with a reason.' USING ERRCODE = '42501';
  END IF;
  IF TG_TABLE_NAME = 'lab_order_items' THEN
    v_moving := ARRAY['status', 'specimen_id', 'critical', 'result_version', 'accepted_at', 'accepted_by_name', 'processing_at', 'processing_by_name',
                      'resulted_at', 'resulted_by_id', 'resulted_by_name', 'validated_at', 'validated_by_id', 'validated_by_name', 'validated_entry_no',
                      'released_at', 'released_by_id', 'released_by_name', 'released_entry_no', 'reviewed_at', 'reviewed_by_name',
                      'cancelled_at', 'cancelled_by_name', 'cancel_reason'];
    IF (to_jsonb(NEW) - v_moving) IS DISTINCT FROM (to_jsonb(OLD) - v_moving) THEN
      RAISE EXCEPTION 'An ordered test cannot be changed; cancel it and order again.' USING ERRCODE = '42501';
    END IF;
    IF OLD.status = 'cancelled' AND NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'This test was cancelled.' USING ERRCODE = '42501';
    END IF;
    IF NEW.result_version < OLD.result_version
       OR (OLD.released_entry_no IS NOT NULL AND (NEW.released_entry_no IS NULL OR NEW.released_entry_no < OLD.released_entry_no)) THEN
      RAISE EXCEPTION 'A released result cannot be withdrawn; amend it.' USING ERRCODE = '42501';
    END IF;
  ELSIF TG_TABLE_NAME = 'lab_specimens' THEN
    v_moving := ARRAY['status', 'received_at', 'received_by_id', 'received_by_name', 'rejected_at', 'rejected_by_name', 'rejection_reason'];
    IF (to_jsonb(NEW) - v_moving) IS DISTINCT FROM (to_jsonb(OLD) - v_moving) OR (OLD.status = 'rejected' AND NEW IS DISTINCT FROM OLD) THEN
      RAISE EXCEPTION 'A recorded specimen cannot be changed; reject it and collect another.' USING ERRCODE = '42501';
    END IF;
  ELSE
    v_moving := ARRAY['status', 'due_at', 'escalation_level', 'escalated_at', 'acknowledged_at', 'acknowledged_by_name'];
    IF (to_jsonb(NEW) - v_moving) IS DISTINCT FROM (to_jsonb(OLD) - v_moving) OR (OLD.status IN ('acknowledged', 'superseded') AND NEW IS DISTINCT FROM OLD) THEN
      RAISE EXCEPTION 'A critical-result alert cannot be changed once closed.' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.lab_order_items_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS lab_order_items_guard ON public.lab_order_items;
CREATE TRIGGER lab_order_items_guard BEFORE UPDATE OR DELETE ON public.lab_order_items FOR EACH ROW EXECUTE FUNCTION public.lab_order_items_guard();
DROP TRIGGER IF EXISTS lab_order_items_guard ON public.lab_specimens;
CREATE TRIGGER lab_order_items_guard BEFORE UPDATE OR DELETE ON public.lab_specimens FOR EACH ROW EXECUTE FUNCTION public.lab_order_items_guard();
DROP TRIGGER IF EXISTS lab_order_items_guard ON public.critical_result_alerts;
CREATE TRIGGER lab_order_items_guard BEFORE UPDATE OR DELETE ON public.critical_result_alerts FOR EACH ROW EXECUTE FUNCTION public.lab_order_items_guard();

-- Each status change of a line is written to the event log, whatever function made it.
CREATE OR REPLACE FUNCTION public.lab_order_items_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_by text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NULL;
  END IF;
  IF auth.uid() IS NOT NULL THEN
    SELECT a.staff_name INTO v_by FROM public.pos_actor(NEW.business_id) a LIMIT 1;
  END IF;
  INSERT INTO public.lab_order_events (lab_request_id, item_id, specimen_id, patient_id, business_id, event, from_status, to_status, note, by_id, by_name)
  VALUES (NEW.lab_request_id, NEW.id, NEW.specimen_id, NEW.patient_id, NEW.business_id, 'status', CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status,
          CASE WHEN NEW.status = 'cancelled' THEN NEW.cancel_reason END, auth.uid(), v_by);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.lab_order_items_log() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS lab_order_items_log ON public.lab_order_items;
CREATE TRIGGER lab_order_items_log AFTER INSERT OR UPDATE ON public.lab_order_items FOR EACH ROW EXECUTE FUNCTION public.lab_order_items_log();

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['lab_order_items', 'lab_specimens', 'lab_result_entries', 'lab_result_values', 'lab_order_events', 'imaging_reports',
                           'result_acknowledgements', 'critical_result_alerts', 'critical_result_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT ON public.%I TO service_role', t);
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_row_matches_patient ON public.%I', t);
    EXECUTE format('CREATE TRIGGER hospital_row_matches_patient BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_row_matches_patient()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS hospital_audit_row ON public.%I', t);
    IF t <> 'lab_order_events' THEN
      EXECUTE format('CREATE TRIGGER hospital_audit_row AFTER INSERT %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_audit_row()',
                     CASE WHEN t IN ('lab_order_items', 'lab_specimens', 'critical_result_alerts') THEN 'OR UPDATE' ELSE '' END, t);
    END IF;
    IF t NOT IN ('lab_order_items', 'lab_specimens', 'critical_result_alerts') THEN
      EXECUTE format('DROP TRIGGER IF EXISTS hospital_clinical_row_immutable ON public.%I', t);
      EXECUTE format('CREATE TRIGGER hospital_clinical_row_immutable BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hospital_clinical_row_immutable()', t);
    END IF;
  END LOOP;
END $$;
GRANT UPDATE ON public.lab_order_items, public.lab_specimens, public.critical_result_alerts TO service_role;

-- Results are visible to the doctor only once released (the entry released, or an earlier released one while an
-- amendment waits); the laboratory sees every entry. (Internal; used by the policies and the reads.)
CREATE OR REPLACE FUNCTION public.hospital_result_entry_released(p_kind text, p_subject_id uuid, p_entry_no int)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT CASE WHEN p_kind = 'lab' THEN EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.id = p_subject_id AND i.released_entry_no >= p_entry_no)
              ELSE EXISTS (SELECT 1 FROM public.imaging_requests r WHERE r.id = p_subject_id AND r.released_entry_no >= p_entry_no) END
$$;
REVOKE ALL ON FUNCTION public.hospital_result_entry_released(text, uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_result_entry_released(text, uuid, int) TO authenticated, service_role;

DROP POLICY IF EXISTS "lab_order_items: read" ON public.lab_order_items;
CREATE POLICY "lab_order_items: read" ON public.lab_order_items FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'lab') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "lab_specimens: read" ON public.lab_specimens;
CREATE POLICY "lab_specimens: read" ON public.lab_specimens FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'lab', 'triage') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "lab_order_events: read" ON public.lab_order_events;
CREATE POLICY "lab_order_events: read" ON public.lab_order_events FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'lab') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "lab_result_entries: read" ON public.lab_result_entries;
CREATE POLICY "lab_result_entries: read" ON public.lab_result_entries FOR SELECT
  USING (((public.hospital_can(business_id, 'lab')
           OR (public.hospital_can(business_id, 'doctor') AND public.hospital_result_entry_released('lab', item_id, entry_no)))
          AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "lab_result_values: read" ON public.lab_result_values;
CREATE POLICY "lab_result_values: read" ON public.lab_result_values FOR SELECT
  USING (((public.hospital_can(business_id, 'lab')
           OR (public.hospital_can(business_id, 'doctor') AND public.hospital_result_entry_released('lab', item_id, entry_no)))
          AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "imaging_reports: read" ON public.imaging_reports;
CREATE POLICY "imaging_reports: read" ON public.imaging_reports FOR SELECT
  USING (((public.hospital_can(business_id, 'imaging')
           OR (public.hospital_can(business_id, 'doctor') AND public.hospital_result_entry_released('imaging', imaging_request_id, entry_no)))
          AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "result_acknowledgements: read" ON public.result_acknowledgements;
CREATE POLICY "result_acknowledgements: read" ON public.result_acknowledgements FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'lab', 'imaging') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "critical_result_alerts: read" ON public.critical_result_alerts;
CREATE POLICY "critical_result_alerts: read" ON public.critical_result_alerts FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'lab') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "critical_result_events: read" ON public.critical_result_events;
CREATE POLICY "critical_result_events: read" ON public.critical_result_events FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'lab') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());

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

-- A lab request is completed when every line is released (or reviewed) or cancelled (cancelled if every line was). Internal.
CREATE OR REPLACE FUNCTION public.hospital_settle_lab_request(p_request_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_new text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.lab_request_id = p_request_id AND i.status NOT IN ('released', 'reviewed', 'cancelled'))
     AND EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.lab_request_id = p_request_id) THEN
    v_new := CASE WHEN EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.lab_request_id = p_request_id AND i.status IN ('released', 'reviewed'))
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
    INSERT INTO public.lab_requests (patient_id, business_id, consultation_id, requested_by, requested_by_id, requested_by_staff_id, requesting_department,
                                     tests, priority, notes, status)
    VALUES (p.id, p.business_id, p_consultation_id, v_by, auth.uid(), (SELECT a.staff_id FROM public.pos_actor(p.business_id) a LIMIT 1), nullif(p.department, ''),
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

-- ── 5. The laboratory ───────────────────────────────────────────────────────

-- The hospital's laboratory workflow (its active workflow / lab_lifecycle over these defaults). Nothing clinical: which
-- optional steps the hospital uses, who may validate, and when an unacknowledged critical result escalates.
CREATE OR REPLACE FUNCTION public.hospital_lab_lifecycle(p_business_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('require_acceptance', false, 'require_specimen', true, 'processing_step', false, 'release_on_validation', false,
                            'validator_must_differ', false, 'validator_roles', '[]'::jsonb, 'critical_ack_minutes', NULL,
                            'escalate_to_roles', '[]'::jsonb)
         || coalesce((SELECT v.definition FROM public.hospital_config_versions v
                       WHERE v.business_id = p_business_id AND v.config_type = 'workflow' AND v.config_key = 'lab_lifecycle' AND v.status = 'active'
                       LIMIT 1), '{}'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.hospital_lab_lifecycle(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_lab_lifecycle(uuid) TO authenticated, service_role;

-- Whether the caller may validate results at this hospital: a laboratory member, and, when the hospital lists the
-- roles that validate, one of them.
CREATE OR REPLACE FUNCTION public.hospital_lab_can_validate(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT public.hospital_can(p_business_id, 'lab')
     AND (jsonb_array_length(coalesce(public.hospital_lab_lifecycle(p_business_id) -> 'validator_roles', '[]'::jsonb)) = 0
          OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(public.hospital_lab_lifecycle(p_business_id) -> 'validator_roles') r
                      WHERE lower(btrim(r)) = lower(btrim(public.hospital_my_role_label(p_business_id)))))
$$;
REVOKE ALL ON FUNCTION public.hospital_lab_can_validate(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_lab_can_validate(uuid) TO authenticated, service_role;

-- An event in the order's trail (specimens, validation notes, critical contacts). Internal.
CREATE OR REPLACE FUNCTION public.hospital_lab_event(p_request_id uuid, p_item_id uuid, p_specimen_id uuid, p_event text, p_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  l    public.lab_requests%ROWTYPE;
  v_by text;
BEGIN
  SELECT * INTO l FROM public.lab_requests WHERE id = p_request_id;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(l.business_id) a LIMIT 1;
  INSERT INTO public.lab_order_events (lab_request_id, item_id, specimen_id, patient_id, business_id, event, note, by_id, by_name)
  VALUES (l.id, p_item_id, p_specimen_id, l.patient_id, l.business_id, p_event, left(p_note, 1000), auth.uid(), v_by);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_lab_event(uuid, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;

-- The laboratory accepts requested tests (when the hospital uses acceptance).
CREATE OR REPLACE FUNCTION public.accept_lab_items(p_item_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  it   public.lab_order_items%ROWTYPE;
  v_by text;
  n    int := 0;
BEGIN
  FOR it IN SELECT * FROM public.lab_order_items WHERE id = ANY (coalesce(p_item_ids, '{}')) ORDER BY lab_request_id, line_no FOR UPDATE LOOP
    IF NOT public.hospital_can(it.business_id, 'lab') OR NOT public.hospital_visit_in_scope(it.patient_id) THEN
      RAISE EXCEPTION 'Only the laboratory of this hospital can accept these tests.' USING ERRCODE = '42501';
    END IF;
    IF it.status <> 'requested' THEN
      RAISE EXCEPTION '% is % and cannot be accepted.', it.test_name, it.status USING ERRCODE = '22023';
    END IF;
    SELECT a.staff_name INTO v_by FROM public.pos_actor(it.business_id) a LIMIT 1;
    UPDATE public.lab_order_items SET status = 'accepted', accepted_at = now(), accepted_by_name = coalesce(v_by, '') WHERE id = it.id;
    n := n + 1;
  END LOOP;
  IF n = 0 OR n <> cardinality(p_item_ids) THEN
    RAISE EXCEPTION 'Choose the tests to accept.' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('accepted', n);
END;
$$;
REVOKE ALL ON FUNCTION public.accept_lab_items(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_lab_items(uuid[]) TO authenticated, service_role;

-- A specimen is collected for tests of one order (by the laboratory or a nurse). The type defaults to the catalogue's
-- specimen when every test names the same one. The collection time may be earlier than now (recorded afterwards).
CREATE OR REPLACE FUNCTION public.collect_specimen(p_item_ids uuid[], p_specimen_type text DEFAULT NULL, p_collected_at timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  it      public.lab_order_items%ROWTYPE;
  l       public.lab_requests%ROWTYPE;
  v_cfg   jsonb;
  v_type  text := nullif(btrim(coalesce(p_specimen_type, '')), '');
  v_at    timestamptz := coalesce(p_collected_at, now());
  v_by    text;
  v_sid   uuid;
  v_acc   text;
  n       int := 0;
BEGIN
  IF p_item_ids IS NULL OR cardinality(p_item_ids) = 0 THEN
    RAISE EXCEPTION 'Choose the tests the specimen is for.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO l FROM public.lab_requests WHERE id = (SELECT i.lab_request_id FROM public.lab_order_items i WHERE i.id = p_item_ids[1]) FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(l.business_id, 'lab', 'triage') OR NOT public.hospital_visit_in_scope(l.patient_id) THEN
    RAISE EXCEPTION 'Only the laboratory or a nurse of this hospital can collect this specimen.' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(DISTINCT i.lab_request_id) FROM public.lab_order_items i WHERE i.id = ANY (p_item_ids)) <> 1
     OR (SELECT count(*) FROM public.lab_order_items i WHERE i.id = ANY (p_item_ids)) <> cardinality(p_item_ids) THEN
    RAISE EXCEPTION 'A specimen is collected for tests of one order.' USING ERRCODE = '22023';
  END IF;
  v_cfg := public.hospital_lab_lifecycle(l.business_id);
  IF v_type IS NULL THEN
    SELECT CASE WHEN count(DISTINCT lower(btrim(v.definition ->> 'specimen'))) = 1 AND bool_and(nullif(btrim(v.definition ->> 'specimen'), '') IS NOT NULL)
                THEN min(btrim(v.definition ->> 'specimen')) END
      INTO v_type
      FROM public.lab_order_items i LEFT JOIN public.hospital_config_versions v ON v.id = i.catalogue_version_id WHERE i.id = ANY (p_item_ids);
  END IF;
  IF v_type IS NULL THEN
    RAISE EXCEPTION 'Enter the specimen type.' USING ERRCODE = '22023';
  END IF;
  IF v_at > now() + interval '5 minutes' OR v_at < l.created_at - interval '1 hour' THEN
    RAISE EXCEPTION 'The collection time must be after the order and not in the future.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(l.business_id) a LIMIT 1;
  v_acc := 'S' || to_char(now(), 'YYMMDD') || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 6));
  INSERT INTO public.lab_specimens (lab_request_id, patient_id, business_id, accession_no, specimen_type, collected_at, collected_by_id, collected_by_name)
  VALUES (l.id, l.patient_id, l.business_id, v_acc, left(v_type, 60), v_at, auth.uid(), coalesce(v_by, ''))
  RETURNING id INTO v_sid;
  FOR it IN SELECT * FROM public.lab_order_items WHERE id = ANY (p_item_ids) ORDER BY line_no FOR UPDATE LOOP
    IF NOT (it.status = 'accepted' OR (it.status = 'requested' AND NOT coalesce((v_cfg ->> 'require_acceptance')::boolean, false))) THEN
      RAISE EXCEPTION '% is % and its specimen cannot be collected now.', it.test_name,
        CASE WHEN it.status = 'requested' THEN 'not yet accepted' ELSE it.status END USING ERRCODE = '22023';
    END IF;
    UPDATE public.lab_order_items SET status = 'collected', specimen_id = v_sid WHERE id = it.id;
    n := n + 1;
  END LOOP;
  PERFORM public.hospital_lab_event(l.id, NULL, v_sid, 'specimen_collected', v_type || ' · ' || v_acc);
  PERFORM public.hospital_audit(l.business_id, 'create', 'lab_specimen', v_sid::text, (SELECT e.client_id FROM public.encounters e WHERE e.id = l.patient_id),
                                jsonb_build_object('items', n));
  RETURN jsonb_build_object('specimen_id', v_sid, 'accession_no', v_acc, 'specimen_type', v_type, 'items', n);
END;
$$;
REVOKE ALL ON FUNCTION public.collect_specimen(uuid[], text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collect_specimen(uuid[], text, timestamptz) TO authenticated, service_role;

-- Tests waiting for a specimen, for whoever collects (the laboratory or a nurse): the patient, the test and the
-- specimen its catalogue names; never results.
CREATE OR REPLACE FUNCTION public.hospital_specimens_to_collect(p_business_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT CASE WHEN NOT public.hospital_can(p_business_id, 'lab', 'triage') THEN '[]'::jsonb ELSE
    (SELECT coalesce(jsonb_agg(jsonb_build_object('request_id', l.id, 'patient_id', l.patient_id, 'patient_name', e.full_name, 'reg_no', e.reg_no,
              'priority', l.priority, 'requested_by', l.requested_by, 'created_at', l.created_at,
              'items', (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'name', i.test_name, 'status', i.status,
                                                            'specimen', (SELECT v.definition ->> 'specimen' FROM public.hospital_config_versions v WHERE v.id = i.catalogue_version_id))
                                         ORDER BY i.line_no)
                          FROM public.lab_order_items i WHERE i.lab_request_id = l.id AND i.status IN ('requested', 'accepted')))
              ORDER BY (l.priority = 'urgent') DESC, l.created_at), '[]'::jsonb)
       FROM public.lab_requests l JOIN public.encounters e ON e.id = l.patient_id
      WHERE l.business_id = p_business_id AND public.hospital_visit_in_scope(l.patient_id)
        AND EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.lab_request_id = l.id AND i.status IN ('requested', 'accepted')))
  END
$$;
REVOKE ALL ON FUNCTION public.hospital_specimens_to_collect(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_specimens_to_collect(uuid) TO authenticated, service_role;

-- The laboratory records receipt of a collected specimen.
CREATE OR REPLACE FUNCTION public.receive_specimen(p_specimen_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  s    public.lab_specimens%ROWTYPE;
  v_by text;
BEGIN
  SELECT * INTO s FROM public.lab_specimens WHERE id = p_specimen_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(s.business_id, 'lab') OR NOT public.hospital_visit_in_scope(s.patient_id) THEN
    RAISE EXCEPTION 'Only the laboratory of this hospital can receive this specimen.' USING ERRCODE = '42501';
  END IF;
  IF s.status <> 'collected' THEN
    RAISE EXCEPTION 'This specimen is already %.', s.status USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(s.business_id) a LIMIT 1;
  UPDATE public.lab_specimens SET status = 'received', received_at = now(), received_by_id = auth.uid(), received_by_name = coalesce(v_by, '') WHERE id = s.id;
  PERFORM public.hospital_lab_event(s.lab_request_id, NULL, s.id, 'specimen_received', s.accession_no);
  RETURN jsonb_build_object('specimen_id', s.id, 'status', 'received');
END;
$$;
REVOKE ALL ON FUNCTION public.receive_specimen(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_specimen(uuid) TO authenticated, service_role;

-- The laboratory rejects a specimen with a reason; its tests wait for a new collection. Not once results were entered
-- from it (those are amended or cancelled instead).
CREATE OR REPLACE FUNCTION public.reject_specimen(p_specimen_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  s       public.lab_specimens%ROWTYPE;
  v_by    text;
  v_tests text;
BEGIN
  SELECT * INTO s FROM public.lab_specimens WHERE id = p_specimen_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(s.business_id, 'lab') OR NOT public.hospital_visit_in_scope(s.patient_id) THEN
    RAISE EXCEPTION 'Only the laboratory of this hospital can reject this specimen.' USING ERRCODE = '42501';
  END IF;
  IF s.status = 'rejected' THEN
    RAISE EXCEPTION 'This specimen is already rejected.' USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the reason for rejecting the specimen.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.specimen_id = s.id AND i.status NOT IN ('collected', 'processing', 'cancelled')) THEN
    RAISE EXCEPTION 'Results were entered from this specimen; amend or cancel them instead.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(s.business_id) a LIMIT 1;
  UPDATE public.lab_specimens SET status = 'rejected', rejected_at = now(), rejected_by_name = coalesce(v_by, ''), rejection_reason = left(btrim(p_reason), 500)
   WHERE id = s.id;
  SELECT string_agg(i.test_name, ', ' ORDER BY i.line_no) INTO v_tests FROM public.lab_order_items i WHERE i.specimen_id = s.id AND i.status <> 'cancelled';
  UPDATE public.lab_order_items SET status = CASE WHEN accepted_at IS NOT NULL THEN 'accepted' ELSE 'requested' END, specimen_id = NULL,
                                    processing_at = NULL, processing_by_name = NULL
   WHERE specimen_id = s.id AND status IN ('collected', 'processing');
  PERFORM public.hospital_lab_event(s.lab_request_id, NULL, s.id, 'specimen_rejected', btrim(p_reason));
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (s.patient_id, s.business_id, coalesce(v_by, ''), 'Lab Technician', 'Laboratory',
          'Specimen rejected (' || s.specimen_type || '): ' || left(btrim(p_reason), 200) || '. A new sample is needed for: ' || coalesce(v_tests, 'the tests') || '.', 'order');
  RETURN jsonb_build_object('specimen_id', s.id, 'status', 'rejected');
END;
$$;
REVOKE ALL ON FUNCTION public.reject_specimen(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_specimen(uuid, text) TO authenticated, service_role;

-- The laboratory starts processing tests whose specimen it has received.
CREATE OR REPLACE FUNCTION public.start_lab_processing(p_item_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  it   public.lab_order_items%ROWTYPE;
  v_by text;
  n    int := 0;
BEGIN
  FOR it IN SELECT * FROM public.lab_order_items WHERE id = ANY (coalesce(p_item_ids, '{}')) ORDER BY lab_request_id, line_no FOR UPDATE LOOP
    IF NOT public.hospital_can(it.business_id, 'lab') OR NOT public.hospital_visit_in_scope(it.patient_id) THEN
      RAISE EXCEPTION 'Only the laboratory of this hospital can process these tests.' USING ERRCODE = '42501';
    END IF;
    IF it.status <> 'collected' OR NOT EXISTS (SELECT 1 FROM public.lab_specimens s WHERE s.id = it.specimen_id AND s.status = 'received') THEN
      RAISE EXCEPTION '% needs a received specimen before processing.', it.test_name USING ERRCODE = '22023';
    END IF;
    SELECT a.staff_name INTO v_by FROM public.pos_actor(it.business_id) a LIMIT 1;
    UPDATE public.lab_order_items SET status = 'processing', processing_at = now(), processing_by_name = coalesce(v_by, '') WHERE id = it.id;
    n := n + 1;
  END LOOP;
  IF n = 0 OR n <> cardinality(p_item_ids) THEN
    RAISE EXCEPTION 'Choose the tests to process.' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('processing', n);
END;
$$;
REVOKE ALL ON FUNCTION public.start_lab_processing(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_lab_processing(uuid[]) TO authenticated, service_role;

-- Enter the results of one test. p_values: {"<component code>": value, ...} for a catalogued test (numbers for
-- numeric, one of the answers for choice, text for text; components left out are not reported), or {"result": "<text>",
-- "unit"?} for a test not in the catalogue; p_comments: {"<component code>": "<comment>"}; p_comment: the entry's.
-- Entering results makes the test completed, never released: it then needs validation and release. A change before
-- release, and an amendment after it, need a reason; an amendment is validated and released again, while the doctor
-- keeps seeing the released result.
CREATE OR REPLACE FUNCTION public.record_lab_results(p_item_id uuid, p_values jsonb, p_reason text DEFAULT NULL,
                                                     p_comment text DEFAULT NULL, p_comments jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  it       public.lab_order_items%ROWTYPE;
  v_cfg    jsonb;
  v_def    jsonb;
  v_sex    text;
  v_age    numeric;
  v_entry  int;
  v_by     text;
  v_role   text;
  v_vals   jsonb := CASE WHEN jsonb_typeof(p_values) = 'object' THEN p_values ELSE '{}'::jsonb END;
  v_cmts   jsonb := CASE WHEN jsonb_typeof(p_comments) = 'object' THEN p_comments ELSE '{}'::jsonb END;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_spec   text;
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
  v_cfg := public.hospital_lab_lifecycle(it.business_id);
  IF it.status = 'cancelled' THEN
    RAISE EXCEPTION 'This test was cancelled.' USING ERRCODE = '22023';
  END IF;
  IF it.status IN ('requested', 'accepted', 'collected', 'processing') THEN
    SELECT s.status INTO v_spec FROM public.lab_specimens s WHERE s.id = it.specimen_id;
    IF coalesce((v_cfg ->> 'require_specimen')::boolean, true) AND v_spec IS DISTINCT FROM 'received' THEN
      RAISE EXCEPTION 'Receive the specimen for % before entering results.', it.test_name USING ERRCODE = '22023';
    END IF;
    IF it.status = 'requested' AND coalesce((v_cfg ->> 'require_acceptance')::boolean, false) THEN
      RAISE EXCEPTION 'Accept % before entering results.', it.test_name USING ERRCODE = '22023';
    END IF;
    IF coalesce((v_cfg ->> 'processing_step')::boolean, false) AND it.status <> 'processing' THEN
      RAISE EXCEPTION 'Start processing % before entering results.', it.test_name USING ERRCODE = '22023';
    END IF;
  ELSIF v_reason IS NULL THEN
    RAISE EXCEPTION '%', CASE WHEN it.status IN ('released', 'reviewed') THEN 'Enter the reason for amending a released result.'
                              ELSE 'Enter the reason for changing the results entered.' END USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(max(e.entry_no), 0) + 1 INTO v_entry FROM public.lab_result_entries e WHERE e.item_id = it.id;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(it.business_id) a LIMIT 1;
  v_role := public.hospital_my_role_label(it.business_id);
  INSERT INTO public.lab_result_entries (item_id, patient_id, business_id, entry_no, comment, reason, entered_by_id, entered_by_name, entered_role)
  VALUES (it.id, it.patient_id, it.business_id, v_entry, nullif(left(btrim(coalesce(p_comment, '')), 2000), ''), v_reason, auth.uid(), coalesce(v_by, ''), v_role);
  IF it.catalogue_version_id IS NOT NULL THEN
    SELECT definition INTO v_def FROM public.hospital_config_versions WHERE id = it.catalogue_version_id;
    SELECT s.sex, s.age_years INTO v_sex, v_age FROM public.hospital_patient_sex_age(it.patient_id) s;
    FOR k IN SELECT jsonb_object_keys(v_vals) UNION SELECT jsonb_object_keys(v_cmts) LOOP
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
                                            unit, range_applied, flag, comment)
      VALUES (it.id, it.patient_id, it.business_id, v_entry, c ->> 'code', c ->> 'label', c ->> 'kind', v_num, v_txt,
              nullif(c ->> 'unit', ''), v_range, v_flag, nullif(left(btrim(coalesce(v_cmts ->> (c ->> 'code'), '')), 500), ''));
      n := n + 1;
    END LOOP;
  ELSE
    v_txt := nullif(btrim(coalesce(v_vals ->> 'result', '')), '');
    IF v_txt IS NOT NULL THEN
      INSERT INTO public.lab_result_values (item_id, patient_id, business_id, entry_no, component_code, label, kind, value_text, unit, comment)
      VALUES (it.id, it.patient_id, it.business_id, v_entry, 'result', it.test_name, 'text', left(v_txt, 2000),
              nullif(left(btrim(coalesce(v_vals ->> 'unit', '')), 20), ''), nullif(left(btrim(coalesce(v_cmts ->> 'result', '')), 500), ''));
      n := 1;
    END IF;
  END IF;
  IF n = 0 THEN
    RAISE EXCEPTION 'Enter at least one result for %.', it.test_name USING ERRCODE = '22023';
  END IF;
  UPDATE public.lab_order_items SET status = 'completed', resulted_at = now(), resulted_by_id = auth.uid(), resulted_by_name = coalesce(v_by, ''),
                                    validated_at = NULL, validated_by_id = NULL, validated_by_name = NULL, validated_entry_no = NULL
   WHERE id = it.id;
  PERFORM public.hospital_audit(it.business_id, 'edit', 'lab_result', it.id::text,
                                (SELECT e.client_id FROM public.encounters e WHERE e.id = it.patient_id),
                                jsonb_build_object('entry', v_entry, 'amended', it.status IN ('released', 'reviewed')));
  RETURN jsonb_build_object('item_id', it.id, 'entry_no', v_entry, 'status', 'completed', 'amended', it.status IN ('released', 'reviewed'),
                            'flags', (SELECT coalesce(jsonb_object_agg(v.component_code, v.flag), '{}'::jsonb) FROM public.lab_result_values v
                                       WHERE v.item_id = it.id AND v.entry_no = v_entry));
END;
$$;
REVOKE ALL ON FUNCTION public.record_lab_results(uuid, jsonb, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_lab_results(uuid, jsonb, text, text, jsonb) TO authenticated, service_role;

-- Releases one validated line: the doctor sees the validated entry from now; a critical result raises an alert. Internal.
CREATE OR REPLACE FUNCTION public.hospital_release_lab_item(p_item_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  it      public.lab_order_items%ROWTYPE;
  v_by    text;
  v_crit  boolean;
BEGIN
  SELECT * INTO it FROM public.lab_order_items WHERE id = p_item_id FOR UPDATE;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(it.business_id) a LIMIT 1;
  v_crit := EXISTS (SELECT 1 FROM public.lab_result_values v WHERE v.item_id = it.id AND v.entry_no = it.validated_entry_no
                     AND v.flag IN ('critical', 'critical_low', 'critical_high'));
  UPDATE public.lab_order_items SET status = 'released', released_at = now(), released_by_id = auth.uid(), released_by_name = coalesce(v_by, ''),
                                    released_entry_no = it.validated_entry_no, critical = v_crit, result_version = result_version + 1,
                                    reviewed_at = NULL, reviewed_by_name = NULL
   WHERE id = it.id;
  IF v_crit THEN
    PERFORM public.hospital_raise_critical_alert(it.id);
  ELSE
    UPDATE public.critical_result_alerts SET status = 'superseded' WHERE item_id = it.id AND status IN ('open', 'escalated');
  END IF;
  RETURN v_crit;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_release_lab_item(uuid) FROM PUBLIC, anon, authenticated;

-- The release of one or more lines' requests: settle the requests and tell the doctor (never with values). Internal.
CREATE OR REPLACE FUNCTION public.hospital_after_lab_release(p_item_ids uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r    uuid;
  v_by text;
BEGIN
  FOR r IN SELECT DISTINCT i.lab_request_id FROM public.lab_order_items i WHERE i.id = ANY (p_item_ids) LOOP
    PERFORM public.hospital_settle_lab_request(r);
    SELECT a.staff_name INTO v_by FROM public.lab_requests l, public.pos_actor(l.business_id) a WHERE l.id = r LIMIT 1;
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
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_after_lab_release(uuid[]) FROM PUBLIC, anon, authenticated;

-- Validation: an authorised member of the laboratory confirms completed results (not their own when the hospital
-- requires a second person). Results are released next, or at once when the hospital releases on validation.
CREATE OR REPLACE FUNCTION public.validate_lab_results(p_item_ids uuid[], p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  it       public.lab_order_items%ROWTYPE;
  v_cfg    jsonb;
  v_by     text;
  v_rel    boolean := false;
  v_crit   boolean := false;
  n        int := 0;
BEGIN
  IF p_item_ids IS NULL OR cardinality(p_item_ids) = 0 THEN
    RAISE EXCEPTION 'Choose the results to validate.' USING ERRCODE = '22023';
  END IF;
  FOR it IN SELECT * FROM public.lab_order_items WHERE id = ANY (p_item_ids) ORDER BY lab_request_id, line_no FOR UPDATE LOOP
    IF NOT public.hospital_can(it.business_id, 'lab') OR NOT public.hospital_visit_in_scope(it.patient_id) THEN
      RAISE EXCEPTION 'Only the laboratory of this hospital can validate these results.' USING ERRCODE = '42501';
    END IF;
    IF NOT public.hospital_lab_can_validate(it.business_id) THEN
      RAISE EXCEPTION 'Your role cannot validate results at this hospital.' USING ERRCODE = '42501';
    END IF;
    v_cfg := public.hospital_lab_lifecycle(it.business_id);
    IF it.status <> 'completed' THEN
      RAISE EXCEPTION '% has no completed results waiting for validation.', it.test_name USING ERRCODE = '22023';
    END IF;
    IF coalesce((v_cfg ->> 'validator_must_differ')::boolean, false) AND it.resulted_by_id IS NOT DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Another member of the laboratory must validate results you entered (%).', it.test_name USING ERRCODE = '42501';
    END IF;
    SELECT a.staff_name INTO v_by FROM public.pos_actor(it.business_id) a LIMIT 1;
    UPDATE public.lab_order_items SET status = 'validated', validated_at = now(), validated_by_id = auth.uid(), validated_by_name = coalesce(v_by, ''),
                                      validated_entry_no = (SELECT max(e.entry_no) FROM public.lab_result_entries e WHERE e.item_id = it.id)
     WHERE id = it.id;
    IF nullif(btrim(coalesce(p_note, '')), '') IS NOT NULL THEN
      PERFORM public.hospital_lab_event(it.lab_request_id, it.id, NULL, 'validation_note', btrim(p_note));
    END IF;
    IF coalesce((v_cfg ->> 'release_on_validation')::boolean, false) THEN
      v_crit := public.hospital_release_lab_item(it.id) OR v_crit;
      v_rel := true;
    END IF;
    n := n + 1;
  END LOOP;
  IF n <> cardinality(p_item_ids) THEN
    RAISE EXCEPTION 'A result to validate was not found.' USING ERRCODE = '22023';
  END IF;
  IF v_rel THEN
    PERFORM public.hospital_after_lab_release(p_item_ids);
  END IF;
  PERFORM public.hospital_audit(i.business_id, 'approve', 'lab_result', i.id::text, e.client_id, jsonb_build_object('op', 'validate', 'released', v_rel))
     FROM public.lab_order_items i JOIN public.encounters e ON e.id = i.patient_id WHERE i.id = ANY (p_item_ids);
  RETURN jsonb_build_object('validated', n, 'released', v_rel, 'critical', v_crit);
END;
$$;
REVOKE ALL ON FUNCTION public.validate_lab_results(uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.validate_lab_results(uuid[], text) TO authenticated, service_role;

-- Release of validated results to the clinician (a laboratory member).
CREATE OR REPLACE FUNCTION public.release_lab_results(p_item_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  it     public.lab_order_items%ROWTYPE;
  v_any  boolean := false;
  v_crit boolean;
  v_out  jsonb := '[]'::jsonb;
BEGIN
  IF p_item_ids IS NULL OR cardinality(p_item_ids) = 0 THEN
    RAISE EXCEPTION 'Choose the results to release.' USING ERRCODE = '22023';
  END IF;
  FOR it IN SELECT * FROM public.lab_order_items WHERE id = ANY (p_item_ids) ORDER BY lab_request_id, line_no FOR UPDATE LOOP
    IF NOT public.hospital_can(it.business_id, 'lab') OR NOT public.hospital_visit_in_scope(it.patient_id) THEN
      RAISE EXCEPTION 'Only the laboratory of this hospital can release these results.' USING ERRCODE = '42501';
    END IF;
    IF it.status <> 'validated' THEN
      RAISE EXCEPTION '% is % and cannot be released; results are released once validated.', it.test_name, it.status USING ERRCODE = '22023';
    END IF;
    v_crit := public.hospital_release_lab_item(it.id);
    v_any := v_any OR v_crit;
    v_out := v_out || jsonb_build_object('item_id', it.id, 'critical', v_crit, 'version', it.result_version + 1);
  END LOOP;
  IF jsonb_array_length(v_out) <> cardinality(p_item_ids) THEN
    RAISE EXCEPTION 'A result to release was not found.' USING ERRCODE = '22023';
  END IF;
  PERFORM public.hospital_after_lab_release(p_item_ids);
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
  IF it.status IN ('released', 'reviewed', 'cancelled') OR it.result_version > 0 THEN
    RAISE EXCEPTION 'This test is % and cannot be cancelled.', CASE WHEN it.result_version > 0 THEN 'released' ELSE it.status END USING ERRCODE = '22023';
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

-- ── 5b. Critical results ────────────────────────────────────────────────────

-- An alert for a released critical result, to the requesting clinician, due when the hospital sets a time
-- (critical_ack_minutes); an earlier open alert for the same test is superseded. Internal.
CREATE OR REPLACE FUNCTION public.hospital_raise_critical_alert(p_item_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  it    public.lab_order_items%ROWTYPE;
  l     public.lab_requests%ROWTYPE;
  v_min int;
  v_id  uuid;
  a     public.critical_result_alerts%ROWTYPE;
BEGIN
  SELECT * INTO it FROM public.lab_order_items WHERE id = p_item_id;
  SELECT * INTO l FROM public.lab_requests WHERE id = it.lab_request_id;
  FOR a IN SELECT * FROM public.critical_result_alerts WHERE item_id = it.id AND status IN ('open', 'escalated') LOOP
    UPDATE public.critical_result_alerts SET status = 'superseded' WHERE id = a.id;
    INSERT INTO public.critical_result_events (alert_id, patient_id, business_id, event, note, by_id)
    VALUES (a.id, a.patient_id, a.business_id, 'superseded', 'An amended result was released.', auth.uid());
  END LOOP;
  v_min := CASE WHEN jsonb_typeof(public.hospital_lab_lifecycle(it.business_id) -> 'critical_ack_minutes') = 'number'
                THEN (public.hospital_lab_lifecycle(it.business_id) ->> 'critical_ack_minutes')::int END;
  INSERT INTO public.critical_result_alerts (item_id, patient_id, business_id, result_version, notify_user_id, notify_staff_id, notify_name, due_at)
  VALUES (it.id, it.patient_id, it.business_id, it.result_version, l.requested_by_id, l.requested_by_staff_id, l.requested_by,
          CASE WHEN v_min IS NOT NULL THEN now() + make_interval(mins => v_min) END)
  RETURNING id INTO v_id;
  INSERT INTO public.critical_result_events (alert_id, patient_id, business_id, event, note, by_id, by_name, by_role)
  VALUES (v_id, it.patient_id, it.business_id, 'notified', 'Requesting clinician: ' || coalesce(nullif(l.requested_by, ''), 'not recorded'),
          auth.uid(), it.released_by_name, public.hospital_my_role_label(it.business_id));
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (it.patient_id, it.business_id, 'CareHub', 'System', 'Laboratory',
          'CRITICAL result for ' || it.test_name || ': ' || coalesce(nullif(l.requested_by, ''), 'the requesting doctor') || ' must acknowledge it.', 'critical_result');
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_raise_critical_alert(uuid) FROM PUBLIC, anon, authenticated;

-- The laboratory or a doctor records contact about a critical result (for example, a call to the clinician).
CREATE OR REPLACE FUNCTION public.record_critical_contact(p_alert_id uuid, p_note text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a    public.critical_result_alerts%ROWTYPE;
  v_by text;
BEGIN
  SELECT * INTO a FROM public.critical_result_alerts WHERE id = p_alert_id;
  IF NOT FOUND OR NOT public.hospital_can(a.business_id, 'doctor', 'lab') OR NOT public.hospital_visit_in_scope(a.patient_id) THEN
    RAISE EXCEPTION 'Only a doctor or the laboratory of this hospital can record contact about this result.' USING ERRCODE = '42501';
  END IF;
  IF a.status NOT IN ('open', 'escalated') THEN
    RAISE EXCEPTION 'This critical result is already %.', a.status USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_note, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter who was contacted and how.' USING ERRCODE = '22023';
  END IF;
  SELECT x.staff_name INTO v_by FROM public.pos_actor(a.business_id) x LIMIT 1;
  INSERT INTO public.critical_result_events (alert_id, patient_id, business_id, event, note, by_id, by_name, by_role)
  VALUES (a.id, a.patient_id, a.business_id, 'contacted', left(btrim(p_note), 1000), auth.uid(), coalesce(v_by, ''), public.hospital_my_role_label(a.business_id));
  RETURN jsonb_build_object('alert_id', a.id, 'status', a.status);
END;
$$;
REVOKE ALL ON FUNCTION public.record_critical_contact(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_critical_contact(uuid, text) TO authenticated, service_role;

-- Escalates critical results not acknowledged by their due time: the alert goes to the roles the hospital names
-- (escalate_to_roles; every doctor sees an escalated alert), with a new due time. Run whenever the laboratory or a
-- doctor opens their worklist (a scheduled job will also run it once background jobs exist; notifications phase).
CREATE OR REPLACE FUNCTION public.hospital_escalate_critical_alerts(p_business_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  a     public.critical_result_alerts%ROWTYPE;
  v_cfg jsonb;
  v_min int;
  v_to  text;
  n     int := 0;
BEGIN
  IF NOT public.hospital_can(p_business_id, 'doctor', 'lab') THEN
    RETURN 0;
  END IF;
  v_cfg := public.hospital_lab_lifecycle(p_business_id);
  v_min := CASE WHEN jsonb_typeof(v_cfg -> 'critical_ack_minutes') = 'number' THEN (v_cfg ->> 'critical_ack_minutes')::int END;
  IF v_min IS NULL THEN
    RETURN 0;
  END IF;
  SELECT coalesce(nullif(string_agg(r, ', '), ''), 'every doctor of the hospital') INTO v_to FROM jsonb_array_elements_text(coalesce(v_cfg -> 'escalate_to_roles', '[]')) r;
  FOR a IN SELECT * FROM public.critical_result_alerts WHERE business_id = p_business_id AND status IN ('open', 'escalated') AND due_at < now() FOR UPDATE LOOP
    UPDATE public.critical_result_alerts SET status = 'escalated', escalation_level = escalation_level + 1, escalated_at = now(),
                                             due_at = now() + make_interval(mins => v_min)
     WHERE id = a.id;
    INSERT INTO public.critical_result_events (alert_id, patient_id, business_id, event, note)
    VALUES (a.id, a.patient_id, a.business_id, 'escalated', 'Not acknowledged in time; escalated (level ' || (a.escalation_level + 1) || ') to ' || v_to || '.');
    INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
    VALUES (a.patient_id, a.business_id, 'CareHub', 'System', 'Laboratory', 'A CRITICAL result is still not acknowledged; escalated to ' || v_to || '.', 'critical_result');
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_escalate_critical_alerts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_escalate_critical_alerts(uuid) TO authenticated, service_role;

-- Open and escalated critical results (doctors and the laboratory): the requesting clinician's own first, overdue
-- marked, with the trail of each.
CREATE OR REPLACE FUNCTION public.hospital_critical_alerts(p_business_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT CASE WHEN NOT public.hospital_can(p_business_id, 'doctor', 'lab') THEN '[]'::jsonb ELSE
    (SELECT coalesce(jsonb_agg(jsonb_build_object(
              'id', a.id, 'item_id', a.item_id, 'patient_id', a.patient_id, 'patient_name', e.full_name, 'reg_no', e.reg_no, 'test_name', i.test_name,
              'status', a.status, 'level', a.escalation_level, 'due_at', a.due_at, 'overdue', a.due_at IS NOT NULL AND a.due_at < now(),
              'notify_name', a.notify_name, 'mine', a.notify_user_id IS NOT DISTINCT FROM auth.uid(), 'created_at', a.created_at,
              'events', (SELECT coalesce(jsonb_agg(jsonb_build_object('event', x.event, 'note', x.note, 'by', x.by_name, 'at', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
                           FROM public.critical_result_events x WHERE x.alert_id = a.id))
              ORDER BY (a.notify_user_id IS NOT DISTINCT FROM auth.uid()) DESC, a.status = 'escalated' DESC, a.created_at), '[]'::jsonb)
       FROM public.critical_result_alerts a JOIN public.encounters e ON e.id = a.patient_id JOIN public.lab_order_items i ON i.id = a.item_id
      WHERE a.business_id = p_business_id AND a.status IN ('open', 'escalated') AND public.hospital_visit_in_scope(a.patient_id))
  END
$$;
REVOKE ALL ON FUNCTION public.hospital_critical_alerts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_critical_alerts(uuid) TO authenticated, service_role;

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
         result_version = result_version + 1, released_entry_no = rep.entry_no, performed_by = coalesce(r.reported_by_name, ''),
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

-- As before (carehub_20270208), and the request's open lines are entered, validated and released in one step with
-- the text entered for them (the deployed screen until this release's app; stand-alone laboratories keep it).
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
  v_no   int;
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
  FOR it IN SELECT * FROM public.lab_order_items WHERE lab_request_id = r.id AND status NOT IN ('released', 'reviewed', 'cancelled') ORDER BY line_no LOOP
    SELECT nullif(btrim(coalesce(x ->> 'result', '')), '') INTO v_txt FROM jsonb_array_elements(p_results) x
     WHERE lower(btrim(coalesce(x ->> 'test_name', x ->> 'test', ''))) = lower(btrim(it.test_name)) LIMIT 1;
    v_no := NULL;
    IF v_txt IS NOT NULL THEN
      v_no := coalesce((SELECT max(e.entry_no) FROM public.lab_result_entries e WHERE e.item_id = it.id), 0) + 1;
      INSERT INTO public.lab_result_entries (item_id, patient_id, business_id, entry_no, reason, entered_by_id, entered_by_name, entered_role)
      VALUES (it.id, it.patient_id, it.business_id, v_no, 'Recorded by the earlier Lab screen.', auth.uid(), coalesce(v_by, ''), public.hospital_my_role_label(r.business_id));
      INSERT INTO public.lab_result_values (item_id, patient_id, business_id, entry_no, component_code, label, kind, value_text)
      VALUES (it.id, it.patient_id, it.business_id, v_no, 'result', it.test_name, 'text', left(v_txt, 2000));
    END IF;
    UPDATE public.lab_order_items SET status = 'released', resulted_at = now(), resulted_by_id = auth.uid(), resulted_by_name = coalesce(v_by, ''),
                                      validated_at = now(), validated_by_id = auth.uid(), validated_by_name = coalesce(v_by, ''), validated_entry_no = v_no,
                                      released_at = now(), released_by_id = auth.uid(), released_by_name = coalesce(v_by, ''), released_entry_no = v_no,
                                      result_version = result_version + 1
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
                                     released_at = now(), released_by_id = auth.uid(), released_by_name = coalesce(v_by, ''), result_version = 1,
                                     released_entry_no = 1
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
-- note of the action taken; acknowledging closes its alert. A lab result becomes reviewed. Acknowledging the same
-- version twice is a no-op.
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
  al      public.critical_result_alerts%ROWTYPE;
  n       int := 0;
BEGIN
  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Choose the results to acknowledge.' USING ERRCODE = '22023';
  END IF;
  FOR x IN SELECT e FROM jsonb_array_elements(p_items) e LOOP
    v_pid := NULL;
    IF x ->> 'type' = 'lab_item' AND coalesce(x ->> 'id', '') ~* '^[0-9a-f-]{36}$' THEN
      SELECT i.patient_id, i.business_id, i.result_version, i.critical INTO v_pid, v_biz, v_ver, v_crit
        FROM public.lab_order_items i WHERE i.id = (x ->> 'id')::uuid AND i.result_version > 0 AND i.released_entry_no IS NOT NULL AND i.status <> 'cancelled';
    ELSIF x ->> 'type' = 'imaging' AND coalesce(x ->> 'id', '') ~* '^[0-9a-f-]{36}$' THEN
      SELECT r.patient_id, r.business_id, r.result_version, false INTO v_pid, v_biz, v_ver, v_crit
        FROM public.imaging_requests r WHERE r.id = (x ->> 'id')::uuid AND r.result_version > 0;
    END IF;
    IF v_pid IS NULL OR NOT public.hospital_can(v_biz, 'doctor') OR NOT public.hospital_visit_in_scope(v_pid) THEN
      RAISE EXCEPTION 'Only a doctor of this hospital can acknowledge released results.' USING ERRCODE = '42501';
    END IF;
    IF v_crit AND v_note IS NULL THEN
      RAISE EXCEPTION 'A critical result needs a note of the action taken.' USING ERRCODE = '22023';
    END IF;
    SELECT a.staff_name INTO v_by FROM public.pos_actor(v_biz) a LIMIT 1;
    INSERT INTO public.result_acknowledgements (patient_id, business_id, subject_type, subject_id, result_version, critical, note, by_id, by_name, by_role)
    VALUES (v_pid, v_biz, x ->> 'type', (x ->> 'id')::uuid, v_ver, v_crit, left(v_note, 1000), auth.uid(), coalesce(v_by, ''),
            public.hospital_my_role_label(v_biz))
    ON CONFLICT (subject_type, subject_id, result_version) DO NOTHING;
    IF FOUND THEN
      n := n + 1;
      IF x ->> 'type' = 'lab_item' THEN
        UPDATE public.lab_order_items SET status = 'reviewed', reviewed_at = now(), reviewed_by_name = coalesce(v_by, '')
         WHERE id = (x ->> 'id')::uuid AND status = 'released';
        FOR al IN SELECT * FROM public.critical_result_alerts WHERE item_id = (x ->> 'id')::uuid AND result_version = v_ver AND status IN ('open', 'escalated') LOOP
          UPDATE public.critical_result_alerts SET status = 'acknowledged', acknowledged_at = now(), acknowledged_by_name = coalesce(v_by, '') WHERE id = al.id;
          INSERT INTO public.critical_result_events (alert_id, patient_id, business_id, event, note, by_id, by_name, by_role)
          VALUES (al.id, al.patient_id, al.business_id, 'acknowledged', left(v_note, 1000), auth.uid(), coalesce(v_by, ''), public.hospital_my_role_label(v_biz));
        END LOOP;
      END IF;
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

-- One lab line with its catalogue definition, its specimen and its entries (newest first). With p_released_only, only
-- the entries released to the clinician (the doctor's view); otherwise every entry (the laboratory's). Internal.
CREATE OR REPLACE FUNCTION public.hospital_lab_item_json(p_item_id uuid, p_released_only boolean DEFAULT false)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT to_jsonb(i) - 'business_id' - CASE WHEN p_released_only THEN 'resulted_by_id' ELSE '' END || jsonb_build_object(
           'catalogued', i.catalogue_version_id IS NOT NULL,
           'definition', (SELECT v.definition FROM public.hospital_config_versions v WHERE v.id = i.catalogue_version_id),
           'catalogue_version', (SELECT v.version FROM public.hospital_config_versions v WHERE v.id = i.catalogue_version_id),
           'specimen', (SELECT jsonb_build_object('id', s.id, 'accession_no', s.accession_no, 'type', s.specimen_type, 'status', s.status,
                                                  'collected_at', s.collected_at, 'collected_by', s.collected_by_name, 'received_at', s.received_at,
                                                  'received_by', s.received_by_name)
                          FROM public.lab_specimens s WHERE s.id = i.specimen_id),
           'pending_amendment', i.released_entry_no IS NOT NULL AND i.status IN ('completed', 'validated'),
           'entries', (SELECT coalesce(jsonb_agg(jsonb_build_object('entry_no', en.entry_no, 'reason', en.reason, 'comment', en.comment, 'by', en.entered_by_name,
                                                                    'role', en.entered_role, 'at', en.created_at,
                                                                    'values', (SELECT coalesce(jsonb_agg(jsonb_build_object('code', v.component_code, 'label', v.label,
                                                                                 'kind', v.kind, 'value_numeric', v.value_numeric, 'value_text', v.value_text, 'unit', v.unit,
                                                                                 'range', v.range_applied, 'flag', v.flag, 'comment', v.comment) ORDER BY v.created_at), '[]'::jsonb)
                                                                                 FROM public.lab_result_values v WHERE v.item_id = i.id AND v.entry_no = en.entry_no))
                                                 ORDER BY en.entry_no DESC), '[]'::jsonb)
                         FROM public.lab_result_entries en
                        WHERE en.item_id = i.id AND (NOT p_released_only OR en.entry_no <= coalesce(i.released_entry_no, 0))),
           'acknowledgements', (SELECT coalesce(jsonb_agg(jsonb_build_object('version', a.result_version, 'by', a.by_name, 'at', a.created_at, 'note', a.note)
                                  ORDER BY a.created_at), '[]'::jsonb)
                                  FROM public.result_acknowledgements a WHERE a.subject_type = 'lab_item' AND a.subject_id = i.id),
           'alert', (SELECT jsonb_build_object('id', a.id, 'status', a.status, 'due_at', a.due_at, 'level', a.escalation_level, 'notify_name', a.notify_name)
                       FROM public.critical_result_alerts a WHERE a.item_id = i.id AND a.status IN ('open', 'escalated') LIMIT 1))
    FROM public.lab_order_items i WHERE i.id = p_item_id
$$;
REVOKE ALL ON FUNCTION public.hospital_lab_item_json(uuid, boolean) FROM PUBLIC, anon, authenticated;

-- One scan with its reports (newest first); with p_released_only, only those released to the clinician. Internal.
CREATE OR REPLACE FUNCTION public.hospital_imaging_json(p_request_id uuid, p_released_only boolean DEFAULT false)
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
           'reported_by_name', r.reported_by_name, 'reported_by_id', CASE WHEN p_released_only THEN NULL ELSE r.reported_by_id END, 'reported_at', r.reported_at,
           'released_by_name', r.released_by_name, 'released_at', r.released_at,
           'cancelled_by_name', r.cancelled_by_name, 'cancelled_at', r.cancelled_at, 'cancel_reason', r.cancel_reason, 'result_version', r.result_version,
           'pending_amendment', r.released_entry_no IS NOT NULL AND r.status = 'reported',
           'reports', (SELECT coalesce(jsonb_agg(jsonb_build_object('entry_no', x.entry_no, 'technique', x.technique, 'findings', x.findings,
                                 'impression', x.impression, 'report_url', x.report_url, 'reason', x.reason, 'by', x.entered_by_name, 'at', x.created_at)
                                 ORDER BY x.entry_no DESC), '[]'::jsonb) FROM public.imaging_reports x
                         WHERE x.imaging_request_id = r.id AND (NOT p_released_only OR x.entry_no <= coalesce(r.released_entry_no, 0))),
           'acknowledgements', (SELECT coalesce(jsonb_agg(jsonb_build_object('version', a.result_version, 'by', a.by_name, 'at', a.created_at, 'note', a.note)
                                  ORDER BY a.created_at), '[]'::jsonb)
                                  FROM public.result_acknowledgements a WHERE a.subject_type = 'imaging' AND a.subject_id = r.id))
    FROM public.imaging_requests r WHERE r.id = p_request_id
$$;
REVOKE ALL ON FUNCTION public.hospital_imaging_json(uuid, boolean) FROM PUBLIC, anon, authenticated;

-- The laboratory's worklist: open requests and those finished in the last p_days days, with the patient, each line's
-- status and its specimen's.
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
              'status', l.status, 'requested_by', l.requested_by, 'department', l.requesting_department, 'created_at', l.created_at,
              'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.test_name, 'status', i.status, 'critical', i.critical,
                                                                     'catalogued', i.catalogue_version_id IS NOT NULL, 'version', i.result_version,
                                                                     'specimen_status', (SELECT s.status FROM public.lab_specimens s WHERE s.id = i.specimen_id))
                                                  ORDER BY i.line_no), '[]'::jsonb)
                          FROM public.lab_order_items i WHERE i.lab_request_id = l.id))
              ORDER BY (l.priority = 'urgent') DESC, l.created_at), '[]'::jsonb)
       FROM public.lab_requests l JOIN public.encounters e ON e.id = l.patient_id
      WHERE l.business_id = p_business_id AND public.hospital_visit_in_scope(l.patient_id)
        AND (EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.lab_request_id = l.id AND i.status NOT IN ('released', 'reviewed', 'cancelled'))
             OR l.created_at > now() - make_interval(days => greatest(0, least(coalesce(p_days, 2), 30)))))
  END
$$;
REVOKE ALL ON FUNCTION public.hospital_lab_worklist(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_lab_worklist(uuid, int) TO authenticated, service_role;

-- One lab request for the laboratory: the patient's context (sex and age for the ranges, the visit, the requesting
-- clinician and department), the hospital's workflow, whether the caller may validate, the specimens, each line with
-- every entry, and the order's trail. Viewing is audited. (Doctors read released results with hospital_visit_results.)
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
  IF NOT FOUND OR NOT public.hospital_can(l.business_id, 'lab') OR NOT public.hospital_visit_in_scope(l.patient_id) THEN
    RAISE EXCEPTION 'You do not have access to this lab request.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO e FROM public.encounters WHERE id = l.patient_id;
  SELECT s.sex, s.age_years INTO v_s, v_a FROM public.hospital_patient_sex_age(l.patient_id) s;
  PERFORM public.hospital_audit(l.business_id, 'view', 'lab_request', l.id::text, e.client_id, '{}'::jsonb);
  RETURN jsonb_build_object(
    'request', jsonb_build_object('id', l.id, 'status', l.status, 'priority', l.priority, 'notes', l.notes, 'requested_by', l.requested_by,
                                  'department', l.requesting_department, 'created_at', l.created_at),
    'patient', jsonb_build_object('encounter_id', e.id, 'full_name', e.full_name, 'reg_no', e.reg_no, 'sex', v_s, 'age_years', v_a,
                                  'encounter_status', e.status, 'encounter_type', e.encounter_type, 'department', e.department),
    'lifecycle', public.hospital_lab_lifecycle(l.business_id),
    'can_validate', public.hospital_lab_can_validate(l.business_id),
    'me', auth.uid(),
    'specimens', (SELECT coalesce(jsonb_agg(to_jsonb(s) - 'business_id' - 'patient_id' ORDER BY s.created_at), '[]'::jsonb) FROM public.lab_specimens s WHERE s.lab_request_id = l.id),
    'items', (SELECT coalesce(jsonb_agg(public.hospital_lab_item_json(i.id, false) ORDER BY i.line_no), '[]'::jsonb) FROM public.lab_order_items i WHERE i.lab_request_id = l.id),
    'events', (SELECT coalesce(jsonb_agg(jsonb_build_object('event', x.event, 'item_id', x.item_id, 'from', x.from_status, 'to', x.to_status, 'note', x.note,
                                                            'by', x.by_name, 'at', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
                 FROM public.lab_order_events x WHERE x.lab_request_id = l.id));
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

-- A visit's orders and results for the doctor: every lab line (its status and specimen, and the released entries
-- only) and scan (released reports only), with open critical alerts; opening it is recorded on those alerts.
CREATE OR REPLACE FUNCTION public.hospital_visit_results(p_patient_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  e    public.encounters%ROWTYPE;
  v_by text;
BEGIN
  SELECT * INTO e FROM public.encounters WHERE id = p_patient_id;
  IF NOT FOUND OR NOT public.hospital_can(e.business_id, 'doctor') OR NOT public.hospital_visit_in_scope(e.id) THEN
    RAISE EXCEPTION 'You do not have access to this visit''s results.' USING ERRCODE = '42501';
  END IF;
  PERFORM public.hospital_audit(e.business_id, 'view', 'visit_results', e.id::text, e.client_id, '{}'::jsonb);
  SELECT a.staff_name INTO v_by FROM public.pos_actor(e.business_id) a LIMIT 1;
  INSERT INTO public.critical_result_events (alert_id, patient_id, business_id, event, by_id, by_name, by_role)
  SELECT a.id, a.patient_id, a.business_id, 'viewed', auth.uid(), coalesce(v_by, ''), public.hospital_my_role_label(e.business_id)
    FROM public.critical_result_alerts a
   WHERE a.patient_id = e.id AND a.status IN ('open', 'escalated')
     AND NOT EXISTS (SELECT 1 FROM public.critical_result_events x WHERE x.alert_id = a.id AND x.event = 'viewed' AND x.by_id IS NOT DISTINCT FROM auth.uid());
  RETURN jsonb_build_object(
    'lab', (SELECT coalesce(jsonb_agg(public.hospital_lab_item_json(i.id, true) || jsonb_build_object('priority', l.priority, 'requested_by', l.requested_by,
                                                                                                      'ordered_at', l.created_at)
                                      ORDER BY l.created_at, i.line_no), '[]'::jsonb)
              FROM public.lab_order_items i JOIN public.lab_requests l ON l.id = i.lab_request_id WHERE i.patient_id = e.id),
    'imaging', (SELECT coalesce(jsonb_agg(public.hospital_imaging_json(r.id, true) ORDER BY r.created_at), '[]'::jsonb)
                  FROM public.imaging_requests r WHERE r.patient_id = e.id));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_visit_results(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_visit_results(uuid) TO authenticated, service_role;

-- The patient's released results across their visits at this hospital (the longitudinal record; doctors), newest first.
CREATE OR REPLACE FUNCTION public.hospital_patient_results(p_client_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_biz uuid;
BEGIN
  SELECT business_id INTO v_biz FROM public.clients WHERE id = p_client_id;
  IF v_biz IS NULL OR NOT public.hospital_can(v_biz, 'doctor') THEN
    RAISE EXCEPTION 'You do not have access to this patient''s results.' USING ERRCODE = '42501';
  END IF;
  PERFORM public.hospital_audit(v_biz, 'view', 'patient_results', p_client_id::text, p_client_id, '{}'::jsonb);
  RETURN jsonb_build_object(
    'lab', (SELECT coalesce(jsonb_agg(public.hospital_lab_item_json(i.id, true) || jsonb_build_object('reg_no', e.reg_no, 'encounter_id', e.id)
                                      ORDER BY i.released_at DESC), '[]'::jsonb)
              FROM public.lab_order_items i JOIN public.encounters e ON e.id = i.patient_id
             WHERE e.client_id = p_client_id AND e.business_id = v_biz AND i.released_entry_no IS NOT NULL AND public.hospital_visit_in_scope(e.id)),
    'imaging', (SELECT coalesce(jsonb_agg(public.hospital_imaging_json(r.id, true) || jsonb_build_object('reg_no', e.reg_no, 'encounter_id', e.id)
                                          ORDER BY r.released_at DESC), '[]'::jsonb)
                  FROM public.imaging_requests r JOIN public.encounters e ON e.id = r.patient_id
                 WHERE e.client_id = p_client_id AND e.business_id = v_biz AND r.released_entry_no IS NOT NULL AND public.hospital_visit_in_scope(e.id)));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_patient_results(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_patient_results(uuid) TO authenticated, service_role;

-- Released results no doctor has acknowledged (in their current version), critical first.
CREATE OR REPLACE FUNCTION public.hospital_results_inbox(p_business_id uuid)
RETURNS TABLE(subject_type text, subject_id uuid, patient_id uuid, patient_name text, reg_no text, encounter_status text, name text,
              critical boolean, abnormal boolean, amended boolean, released_at timestamptz, released_by text, result_version int, mine boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT * FROM (
    SELECT 'lab_item'::text, i.id, i.patient_id, e.full_name, e.reg_no, e.status, i.test_name, i.critical,
           EXISTS (SELECT 1 FROM public.lab_result_values v WHERE v.item_id = i.id AND v.entry_no = i.released_entry_no
                    AND v.flag IS NOT NULL AND v.flag <> 'normal'),
           i.result_version > 1, i.released_at, i.released_by_name, i.result_version,
           (SELECT l.requested_by_id FROM public.lab_requests l WHERE l.id = i.lab_request_id) IS NOT DISTINCT FROM auth.uid()
      FROM public.lab_order_items i JOIN public.encounters e ON e.id = i.patient_id
     WHERE i.business_id = p_business_id AND i.result_version > 0 AND i.released_entry_no IS NOT NULL AND i.status <> 'cancelled'
       AND NOT EXISTS (SELECT 1 FROM public.result_acknowledgements a WHERE a.subject_type = 'lab_item' AND a.subject_id = i.id AND a.result_version = i.result_version)
    UNION ALL
    SELECT 'imaging', r.id, r.patient_id, e.full_name, e.reg_no, e.status, concat_ws(' · ', r.scan_type, nullif(r.body_part, '')), false, false,
           r.result_version > 1, r.released_at, r.released_by_name, r.result_version, false
      FROM public.imaging_requests r JOIN public.encounters e ON e.id = r.patient_id
     WHERE r.business_id = p_business_id AND r.result_version > 0 AND r.released_entry_no IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.result_acknowledgements a WHERE a.subject_type = 'imaging' AND a.subject_id = r.id AND a.result_version = r.result_version)
  ) x(subject_type, subject_id, patient_id, patient_name, reg_no, encounter_status, name, critical, abnormal, amended, released_at, released_by, result_version, mine)
  WHERE public.hospital_can(p_business_id, 'doctor') AND public.hospital_visit_in_scope(x.patient_id)
  ORDER BY x.critical DESC, x.mine DESC, x.released_at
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
     WHERE v_lab AND i.status IN ('released', 'reviewed') AND NOT EXISTS (SELECT 1 FROM public.lab_results r WHERE r.lab_request_id = i.lab_request_id)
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
