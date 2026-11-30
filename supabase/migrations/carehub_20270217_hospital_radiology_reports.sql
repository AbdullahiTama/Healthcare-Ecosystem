-- ============================================================================
-- carehub_20270217_hospital_radiology_reports
-- Hospital Model: radiology examination workflow, the clinical report template
-- engine, immutable issued reports, print/PDF retrieval, DICOM/PACS/RIS-ready
-- interfaces. docs/architecture/Hospital-Radiology-and-Reports.md
--
-- STATUS: APPLIED 2026-11-30 in nine parts (statements unchanged, comments
--   removed) as versions 20261130233132, 20261130233223, 20261130233511,
--   20261130233859, 20261130233939, 20261130234059, 20261130234221,
--   20261130234354, 20261130234623
--   (carehub_20270217_hospital_radiology_reports_part1..part9), before the app
--   that uses it was deployed. After the apply: all 50 functions defined here
--   matched this file (normalized md5, one overload each); the backfill gave
--   the one live imaging request exam_status 'requested' and an accession
--   number. A rolled-back live probe (QA roles; a nurse and a receptionist
--   given Hospital Administrator and Radiographer inside the probe only)
--   confirmed: a template with an unapproved field cannot be submitted; the
--   author cannot approve their own template; a radiographer can neither
--   approve nor activate; the reporter and the doctor cannot verify;
--   verification released the exam and issued report A on template V1;
--   activating V2 retired V1 and left A byte-identical; a direct UPDATE of A
--   was refused; an amendment issued B on V2, superseding A; the doctor's
--   print then reprint of A returned exactly the V1 document; the doctor cannot
--   read the table directly or issue reports; another business cannot read or
--   print A; the audit trail held submit, approve, activate, generate, verify,
--   release, print and reprint. No probe rows remained afterwards.
-- Written 2026-11-30. Tested on PGlite
--   (apps/carefind/src/test/hospital/hospitalRadiology.db.test.js,
--   hospitalReports.db.test.js). Compatible with the deployed app: the
--   earlier imaging status column is kept and derived from the new
--   exam_status; report_imaging saves and submits in one call (marking the exam
--   performed when scheduling is not required); release_imaging verifies.
--   Apply, probe, then deploy.
--   Drift check 2026-11-30: the 14 functions re-created here matched their
--   committed definitions in production (normalized md5).
--
-- OWNER DECISIONS (2026-11-30): PDF is made in the browser from the stored
-- document (no stored PDF file); a report template is approved by someone who
-- did not write or change it; a radiology report is verified by a second
-- imaging member by default (configurable); the report document is issued on
-- release when an active template exists.
--
-- WHAT
-- ----
-- 1. Audit events gain upload, submit, return, activate, generate, verify and
--    reprint.
-- 2. Configuration versions gain a review step (draft -> in_review ->
--    approved) with the authors recorded; report templates (report_layout)
--    must pass review and be approved by someone who is not an author;
--    activation is audited as "activate" for every configuration type;
--    hospital_config_transition takes an optional note (returning a draft).
-- 3. Shapes checked at submission and approval: report_layout (the template
--    engine definition, the approved-field registry, required content),
--    workflow/imaging_lifecycle, workflow/imaging_integration.
-- 4. The renderer: approved fields only, every value HTML-escaped, print CSS
--    from validated settings only, a content security policy in the document.
-- 5. Radiology: exam_status (requested, scheduled, performed, draft,
--    verification, released, cancelled) with the earlier status derived;
--    priority, requesting clinician, accession number, scheduling,
--    performance, verification; drafts; the exam event trail; the
--    integration outbox and the study link.
-- 6. Issued reports: rendered once, with the template version and definition,
--    the clinical data used, author, verifier, release time and a SHA-256 of
--    the content; never changed; reprints return the stored document.
-- 7. Issue on release (radiology verification, lab release), never blocking
--    the release; manual issue; secure retrieval, printing and reprint audit;
--    preview with sample data only; the template list with the caller's
--    authorship (hospital_report_templates).
--
-- Re-creates (checked by hash before apply): hospital_config_versions_guard,
-- hospital_config_create_draft, hospital_config_update_draft (carehub_20270208);
-- hospital_config_transition (dropped and re-created with a note);
-- hospital_config_shape_problem, hospital_write_orders, report_imaging,
-- release_imaging, cancel_imaging, complete_imaging_request,
-- hospital_imaging_json, hospital_imaging_worklist, hospital_imaging_detail,
-- hospital_after_lab_release (carehub_20270216).
-- ============================================================================

-- ── 1. Audit events ────────────────────────────────────────────────────────

ALTER TABLE public.hospital_audit_events DROP CONSTRAINT IF EXISTS hospital_audit_events_event_check;
ALTER TABLE public.hospital_audit_events ADD CONSTRAINT hospital_audit_events_event_check
  CHECK (event IN ('view', 'create', 'edit', 'sign', 'approve', 'release', 'export', 'print', 'disclose', 'permission_change', 'config_change',
                   'upload', 'submit', 'return', 'activate', 'generate', 'verify', 'reprint'));

-- ── 2. Configuration versions: review, authors, four-eyes for report templates ──

ALTER TABLE public.hospital_config_versions DROP CONSTRAINT IF EXISTS hospital_config_versions_status_check;
ALTER TABLE public.hospital_config_versions ADD CONSTRAINT hospital_config_versions_status_check
  CHECK (status IN ('draft', 'in_review', 'approved', 'active', 'retired'));
ALTER TABLE public.hospital_config_versions ADD COLUMN IF NOT EXISTS authors uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE public.hospital_config_versions ADD COLUMN IF NOT EXISTS submitted_by uuid;
ALTER TABLE public.hospital_config_versions ADD COLUMN IF NOT EXISTS submitted_by_name text;
ALTER TABLE public.hospital_config_versions ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
ALTER TABLE public.hospital_config_versions ADD COLUMN IF NOT EXISTS review_note text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'hospital_config_versions_review_note_len') THEN
    ALTER TABLE public.hospital_config_versions ADD CONSTRAINT hospital_config_versions_review_note_len CHECK (review_note IS NULL OR length(review_note) <= 1000);
  END IF;
END $$;
UPDATE public.hospital_config_versions SET authors = ARRAY[created_by] WHERE created_by IS NOT NULL AND authors = '{}';

CREATE OR REPLACE FUNCTION public.hospital_config_versions_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = NEW.business_id AND b.business_type = 'hospital') THEN
    RAISE EXCEPTION 'Configuration versions exist only for a hospital.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.business_id, NEW.config_type, NEW.config_key, NEW.version, NEW.created_by, NEW.created_at)
       IS DISTINCT FROM (OLD.business_id, OLD.config_type, OLD.config_key, OLD.version, OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION 'A configuration version cannot be renamed or renumbered.' USING ERRCODE = '42501';
    END IF;
    IF OLD.status <> 'draft' AND (NEW.definition IS DISTINCT FROM OLD.definition OR NEW.change_note IS DISTINCT FROM OLD.change_note) THEN
      RAISE EXCEPTION 'An approved configuration cannot be edited; create a new version.' USING ERRCODE = '42501';
    END IF;
    IF NOT (NEW.authors @> OLD.authors) OR (OLD.status <> 'draft' AND NEW.authors IS DISTINCT FROM OLD.authors) THEN
      RAISE EXCEPTION 'The authors of a configuration version are only ever added to, while it is a draft.' USING ERRCODE = '42501';
    END IF;
    IF NOT ((OLD.status = NEW.status)
            OR (OLD.status = 'draft' AND NEW.status = 'in_review')
            OR (OLD.status = 'in_review' AND NEW.status IN ('draft', 'approved'))
            OR (OLD.status = 'draft' AND NEW.status = 'approved' AND OLD.config_type <> 'report_layout')
            OR (OLD.status = 'approved' AND NEW.status IN ('active', 'retired'))
            OR (OLD.status = 'active' AND NEW.status = 'retired')) THEN
      RAISE EXCEPTION 'A configuration version cannot go from % to %.', replace(OLD.status, '_', ' '), replace(NEW.status, '_', ' ') USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_versions_guard() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_config_create_draft(p_business_id uuid, p_config_type text, p_config_key text,
                                                               p_definition jsonb, p_change_note text DEFAULT '')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_version int;
  v_id      uuid;
  v_name    text;
  v_unit    text;
BEGIN
  IF NOT public.hospital_can_configure(p_business_id) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can change this hospital''s configuration.' USING ERRCODE = '42501';
  END IF;
  IF p_config_type = 'report_layout' THEN
    IF coalesce(p_config_key, '') !~ '^report\.(laboratory|radiology)(\.unit\.[0-9a-f-]{36})?$' THEN
      RAISE EXCEPTION 'A report template is for laboratory or radiology reports, optionally for one department.' USING ERRCODE = '22023';
    END IF;
    v_unit := substring(p_config_key FROM '\.unit\.([0-9a-f-]{36})$');
    IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hospital_units u WHERE u.id::text = v_unit AND u.business_id = p_business_id) THEN
      RAISE EXCEPTION 'That department is not part of this hospital.' USING ERRCODE = '22023';
    END IF;
    IF length(coalesce(p_definition, '{}'::jsonb)::text) > 400000 THEN
      RAISE EXCEPTION 'A report template is too large; use a smaller logo.' USING ERRCODE = '22023';
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext(p_business_id::text || '/' || coalesce(p_config_type, '') || '/' || coalesce(p_config_key, '')));
  SELECT coalesce(max(version), 0) + 1 INTO v_version FROM public.hospital_config_versions
   WHERE business_id = p_business_id AND config_type = p_config_type AND config_key = p_config_key;
  SELECT a.staff_name INTO v_name FROM public.pos_actor(p_business_id) a LIMIT 1;
  INSERT INTO public.hospital_config_versions (business_id, config_type, config_key, version, definition, change_note, created_by, created_by_name, authors)
  VALUES (p_business_id, p_config_type, p_config_key, v_version, coalesce(p_definition, '{}'::jsonb), coalesce(p_change_note, ''), auth.uid(), v_name,
          CASE WHEN auth.uid() IS NULL THEN '{}'::uuid[] ELSE ARRAY[auth.uid()] END)
  RETURNING id INTO v_id;
  PERFORM public.hospital_audit(p_business_id, 'config_change', 'config_version', v_id::text, NULL,
    jsonb_build_object('op', 'draft', 'config_type', p_config_type, 'config_key', p_config_key, 'version', v_version));
  RETURN jsonb_build_object('id', v_id, 'version', v_version, 'status', 'draft');
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_create_draft(uuid, text, text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_config_create_draft(uuid, text, text, jsonb, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hospital_config_update_draft(p_version_id uuid, p_definition jsonb, p_change_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v public.hospital_config_versions%ROWTYPE;
BEGIN
  SELECT * INTO v FROM public.hospital_config_versions WHERE id = p_version_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can_configure(v.business_id) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can change this hospital''s configuration.' USING ERRCODE = '42501';
  END IF;
  IF v.status <> 'draft' THEN
    RAISE EXCEPTION 'An approved configuration cannot be edited; create a new version.' USING ERRCODE = '42501';
  END IF;
  IF v.config_type = 'report_layout' AND length(coalesce(p_definition, v.definition)::text) > 400000 THEN
    RAISE EXCEPTION 'A report template is too large; use a smaller logo.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.hospital_config_versions
     SET definition = coalesce(p_definition, definition), change_note = coalesce(p_change_note, change_note),
         authors = CASE WHEN auth.uid() IS NULL OR auth.uid() = ANY (authors) THEN authors ELSE authors || auth.uid() END
   WHERE id = v.id;
  PERFORM public.hospital_audit(v.business_id, 'config_change', 'config_version', v.id::text, NULL,
    jsonb_build_object('op', 'edit_draft', 'config_type', v.config_type, 'config_key', v.config_key, 'version', v.version,
                       'logo_changed', v.config_type = 'report_layout' AND p_definition IS NOT NULL
                                       AND (p_definition #>> '{letterhead,logo}') IS DISTINCT FROM (v.definition #>> '{letterhead,logo}')));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_update_draft(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_config_update_draft(uuid, jsonb, text) TO authenticated, service_role;

-- The note is required to return a version to its authors; other actions ignore it.
DROP FUNCTION IF EXISTS public.hospital_config_transition(uuid, text);
CREATE OR REPLACE FUNCTION public.hospital_config_transition(p_version_id uuid, p_action text, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v      public.hospital_config_versions%ROWTYPE;
  v_name text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_det  jsonb;
BEGIN
  SELECT * INTO v FROM public.hospital_config_versions WHERE id = p_version_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can_configure(v.business_id) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can change this hospital''s configuration.' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext(v.business_id::text || '/' || v.config_type || '/' || v.config_key));
  SELECT a.staff_name INTO v_name FROM public.pos_actor(v.business_id) a LIMIT 1;
  v_det := jsonb_build_object('config_type', v.config_type, 'config_key', v.config_key, 'version', v.version);
  IF p_action = 'submit' AND v.status = 'draft' THEN
    UPDATE public.hospital_config_versions SET status = 'in_review', submitted_by = auth.uid(), submitted_by_name = v_name, submitted_at = now(),
                                               review_note = NULL
     WHERE id = v.id;
    PERFORM public.hospital_audit(v.business_id, 'submit', 'config_version', v.id::text, NULL, v_det);
  ELSIF p_action = 'return' AND v.status = 'in_review' THEN
    IF v_note IS NULL THEN
      RAISE EXCEPTION 'Say what needs to change before returning it.' USING ERRCODE = '22023';
    END IF;
    UPDATE public.hospital_config_versions SET status = 'draft', review_note = left(v_note, 1000) WHERE id = v.id;
    PERFORM public.hospital_audit(v.business_id, 'return', 'config_version', v.id::text, NULL, v_det);
  ELSIF p_action = 'approve' AND (v.status = 'in_review' OR (v.status = 'draft' AND v.config_type <> 'report_layout')) THEN
    IF v.config_type = 'report_layout' AND (auth.uid() IS NULL OR auth.uid() = ANY (v.authors) OR auth.uid() IS NOT DISTINCT FROM v.submitted_by) THEN
      RAISE EXCEPTION 'A report template must be approved by someone who did not write or change it.' USING ERRCODE = '42501';
    END IF;
    UPDATE public.hospital_config_versions SET status = 'approved', approved_by = auth.uid(), approved_by_name = v_name, approved_at = now()
     WHERE id = v.id;
    PERFORM public.hospital_audit(v.business_id, 'approve', 'config_version', v.id::text, NULL, v_det);
  ELSIF p_action = 'activate' AND v.status = 'approved' THEN
    UPDATE public.hospital_config_versions SET status = 'retired', retired_at = now()
     WHERE business_id = v.business_id AND config_type = v.config_type AND config_key = v.config_key AND status = 'active';
    UPDATE public.hospital_config_versions SET status = 'active', activated_at = now() WHERE id = v.id;
    PERFORM public.hospital_audit(v.business_id, 'activate', 'config_version', v.id::text, NULL, v_det);
  ELSIF p_action = 'retire' AND v.status IN ('approved', 'active') THEN
    UPDATE public.hospital_config_versions SET status = 'retired', retired_at = now() WHERE id = v.id;
    PERFORM public.hospital_audit(v.business_id, 'config_change', 'config_version', v.id::text, NULL, v_det || jsonb_build_object('op', 'retire'));
  ELSIF p_action = 'approve' AND v.status = 'draft' THEN
    RAISE EXCEPTION 'Submit the report template for review before it is approved.' USING ERRCODE = '22023';
  ELSE
    RAISE EXCEPTION 'A % version cannot be given the action "%".', replace(v.status, '_', ' '), coalesce(p_action, '') USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('id', v.id, 'status', (SELECT status FROM public.hospital_config_versions WHERE id = v.id));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_transition(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_config_transition(uuid, text, text) TO authenticated, service_role;

-- A report template imported from a file (the designer's "Upload"): a new draft, audited as an upload.
CREATE OR REPLACE FUNCTION public.upload_report_template(p_business_id uuid, p_config_key text, p_definition jsonb, p_change_note text DEFAULT '')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r jsonb;
BEGIN
  IF jsonb_typeof(p_definition) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'The file is not a report template.' USING ERRCODE = '22023';
  END IF;
  r := public.hospital_config_create_draft(p_business_id, 'report_layout', p_config_key, p_definition,
                                           coalesce(nullif(btrim(coalesce(p_change_note, '')), ''), 'Uploaded'));
  PERFORM public.hospital_audit(p_business_id, 'upload', 'config_version', r ->> 'id', NULL,
    jsonb_build_object('config_type', 'report_layout', 'config_key', p_config_key, 'version', (r ->> 'version')::int));
  RETURN r;
END;
$$;
REVOKE ALL ON FUNCTION public.upload_report_template(uuid, text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upload_report_template(uuid, text, jsonb, text) TO authenticated, service_role;
-- ── 3. Shapes: report templates, the radiology workflow, the imaging integration ──
-- (carehub_20270216 + three branches; checked when a version leaves draft.)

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
  ELSIF p_type = 'workflow' AND p_key = 'imaging_lifecycle' THEN
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_def) k WHERE k NOT IN ('require_scheduling', 'verifier_must_differ', 'verifier_roles')) THEN
      RETURN 'The radiology workflow has: scheduling required, a second person to verify, and the roles that verify.';
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(ARRAY['require_scheduling', 'verifier_must_differ']) k WHERE p_def ? k AND jsonb_typeof(p_def -> k) <> 'boolean') THEN
      RETURN 'Each radiology workflow setting is on or off.';
    END IF;
    IF p_def ? 'verifier_roles' AND (jsonb_typeof(p_def -> 'verifier_roles') <> 'array' OR jsonb_array_length(p_def -> 'verifier_roles') > 20
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_def -> 'verifier_roles') r WHERE jsonb_typeof(r) <> 'string' OR length(btrim(r #>> '{}')) NOT BETWEEN 1 AND 60)) THEN
      RETURN 'Roles are listed by name (up to 20).';
    END IF;
  ELSIF p_type = 'workflow' AND p_key = 'imaging_integration' THEN
    IF jsonb_typeof(p_def -> 'enabled') <> 'boolean' OR length(coalesce(p_def ->> 'system', '')) > 60
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_def) k WHERE k NOT IN ('enabled', 'system')) THEN
      RETURN 'The imaging integration is on or off, with optionally the name of the system it feeds.';
    END IF;
  ELSIF p_type = 'report_layout' THEN
    RETURN public.hospital_report_layout_problem(p_key, p_def);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_config_shape_problem(text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_config_shape_problem(text, text, jsonb) TO authenticated, service_role;


-- ── 4. The approved report fields, template checks and the renderer ─────────

-- The approved fields a template may map to, per report type: key, label, kind (value: a short value in a fields or
-- signatures block; text: a long text block; column: a results table column). A field is added here, in a migration,
-- and nowhere else: templates cannot reach any other data.
CREATE OR REPLACE FUNCTION public.hospital_report_fields(p_type text)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('key', f.k, 'label', f.l, 'kind', f.kind) ORDER BY f.n), '[]'::jsonb)
    FROM (VALUES
      (1, 'facility.name', 'Hospital', 'value', '*'), (2, 'facility.address', 'Address', 'value', '*'), (3, 'facility.phone', 'Phone', 'value', '*'),
      (10, 'patient.full_name', 'Patient name', 'value', '*'), (11, 'patient.patient_id', 'Patient ID', 'value', '*'),
      (12, 'patient.sex', 'Sex', 'value', '*'), (13, 'patient.date_of_birth', 'Date of birth', 'value', '*'), (14, 'patient.age', 'Age', 'value', '*'),
      (15, 'patient.phone', 'Patient phone', 'value', '*'),
      (20, 'encounter.reg_no', 'Visit number', 'value', '*'), (21, 'encounter.type', 'Visit type', 'value', '*'),
      (22, 'encounter.department', 'Department', 'value', '*'), (23, 'encounter.date', 'Visit date', 'value', '*'),
      (30, 'order.requested_by', 'Requesting clinician', 'value', '*'), (31, 'order.requested_at', 'Requested', 'value', '*'),
      (32, 'order.priority', 'Priority', 'value', '*'), (33, 'order.department', 'Requesting department', 'value', '*'),
      (40, 'report.number', 'Report number', 'value', '*'), (41, 'report.issued_at', 'Issued', 'value', '*'),
      (42, 'report.version', 'Result version', 'value', '*'), (43, 'report.status', 'Report status', 'value', '*'),
      (44, 'report.released_by', 'Released by', 'value', '*'), (45, 'report.released_at', 'Released', 'value', '*'),
      (46, 'report.signature', 'Electronic signature', 'value', '*'),
      (100, 'exam.name', 'Examination', 'value', 'radiology'), (101, 'exam.modality', 'Modality', 'value', 'radiology'),
      (102, 'exam.body_region', 'Body region', 'value', 'radiology'), (103, 'exam.accession_no', 'Accession number', 'value', 'radiology'),
      (104, 'exam.scheduled_for', 'Scheduled for', 'value', 'radiology'), (105, 'exam.performed_at', 'Performed', 'value', 'radiology'),
      (106, 'exam.performed_by', 'Performed by', 'value', 'radiology'),
      (110, 'report.reported_by', 'Reported by', 'value', 'radiology'), (111, 'report.reported_at', 'Reported', 'value', 'radiology'),
      (112, 'report.verified_by', 'Verified by', 'value', 'radiology'), (113, 'report.verified_at', 'Verified', 'value', 'radiology'),
      (114, 'report.amendment_reason', 'Reason for amendment', 'value', 'radiology'),
      (120, 'exam.indication', 'Indication', 'text', 'radiology'), (121, 'exam.preparation', 'Preparation', 'text', 'radiology'),
      (122, 'report.technique', 'Technique', 'text', 'radiology'), (123, 'report.findings', 'Findings', 'text', 'radiology'),
      (124, 'report.impression', 'Impression', 'text', 'radiology'),
      (200, 'request.tests', 'Tests', 'value', 'laboratory'), (201, 'specimen.types', 'Specimen', 'value', 'laboratory'),
      (202, 'specimen.accession_nos', 'Specimen number', 'value', 'laboratory'), (203, 'specimen.collected_at', 'Collected', 'value', 'laboratory'),
      (204, 'specimen.received_at', 'Received', 'value', 'laboratory'), (205, 'report.performed_by', 'Performed by', 'value', 'laboratory'),
      (206, 'report.validated_by', 'Validated by', 'value', 'laboratory'), (207, 'report.validated_at', 'Validated', 'value', 'laboratory'),
      (210, 'order.notes', 'Clinical notes', 'text', 'laboratory'), (211, 'report.comments', 'Comments', 'text', 'laboratory'),
      (220, 'result.test', 'Test', 'column', 'laboratory'), (221, 'result.component', 'Component', 'column', 'laboratory'),
      (222, 'result.value', 'Result', 'column', 'laboratory'), (223, 'result.unit', 'Units', 'column', 'laboratory'),
      (224, 'result.range', 'Reference range', 'column', 'laboratory'), (225, 'result.flag', 'Flag', 'column', 'laboratory'),
      (226, 'result.comment', 'Comment', 'column', 'laboratory')
    ) f(n, k, l, kind, types)
   WHERE p_type IN ('laboratory', 'radiology') AND (f.types = '*' OR f.types = p_type)
$$;
REVOKE ALL ON FUNCTION public.hospital_report_fields(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_report_fields(text) TO authenticated, service_role;

-- What is wrong with a report template definition, or NULL. Shape, sizes, approved fields only, and the content every
-- clinical report must carry (patient identification, the result, who verified or validated it, the release time).
CREATE OR REPLACE FUNCTION public.hospital_report_layout_problem(p_key text, p_def jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_type   text := substring(coalesce(p_key, '') FROM '^report\.(laboratory|radiology)(?:\.unit\.[0-9a-f-]{36})?$');
  v_value  text[];
  v_text   text[];
  v_col    text[];
  v_used   text[] := '{}';
  v_texts  text[] := '{}';
  v_sig    text[] := '{}';
  v_tbl    text[] := '{}';
  v_lh     jsonb;
  b        jsonb;
  f        jsonb;
BEGIN
  IF v_type IS NULL THEN
    RETURN 'A report template is for laboratory or radiology reports, optionally for one department.';
  END IF;
  IF jsonb_typeof(p_def) IS DISTINCT FROM 'object' OR p_def ->> 'report_type' IS DISTINCT FROM v_type THEN
    RETURN format('This must be a %s report template.', v_type);
  END IF;
  SELECT coalesce(array_agg(e ->> 'key') FILTER (WHERE e ->> 'kind' = 'value'), '{}'),
         coalesce(array_agg(e ->> 'key') FILTER (WHERE e ->> 'kind' = 'text'), '{}'),
         coalesce(array_agg(e ->> 'key') FILTER (WHERE e ->> 'kind' = 'column'), '{}')
    INTO v_value, v_text, v_col FROM jsonb_array_elements(public.hospital_report_fields(v_type)) e;

  IF jsonb_typeof(p_def -> 'title') IS DISTINCT FROM 'string' OR length(btrim(p_def ->> 'title')) NOT BETWEEN 1 AND 120 THEN
    RETURN 'Give the report a title (up to 120 characters).';
  END IF;
  IF jsonb_typeof(p_def -> 'page') IS DISTINCT FROM 'object' OR coalesce(p_def #>> '{page,size}', '') NOT IN ('A4', 'A5', 'Letter', 'Legal') THEN
    RETURN 'The page size is A4, A5, Letter or Legal.';
  END IF;
  IF coalesce(p_def #>> '{page,orientation}', '') NOT IN ('portrait', 'landscape') THEN
    RETURN 'The page is portrait or landscape.';
  END IF;
  IF jsonb_typeof(p_def #> '{page,margins_mm}') IS DISTINCT FROM 'object'
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['top', 'right', 'bottom', 'left']) m
                 WHERE CASE WHEN jsonb_typeof(p_def #> ARRAY['page', 'margins_mm', m]) = 'number'
                            THEN (p_def #>> ARRAY['page', 'margins_mm', m])::numeric NOT BETWEEN 5 AND 40 ELSE true END) THEN
    RETURN 'Each page margin is 5 to 40 mm.';
  END IF;
  IF (p_def -> 'page') ? 'numbering' AND jsonb_typeof(p_def #> '{page,numbering}') <> 'boolean' THEN
    RETURN 'Page numbering is on or off.';
  END IF;

  v_lh := p_def -> 'letterhead';
  IF v_lh IS NOT NULL AND jsonb_typeof(v_lh) <> 'null' THEN
    IF jsonb_typeof(v_lh) <> 'object'
       OR (v_lh ? 'name' AND jsonb_typeof(v_lh -> 'name') NOT IN ('string', 'null'))
       OR length(coalesce(v_lh ->> 'name', '')) > 120 THEN
      RETURN 'The letterhead name is up to 120 characters (empty uses the hospital''s name).';
    END IF;
    IF v_lh ? 'lines' AND jsonb_typeof(v_lh -> 'lines') <> 'null'
       AND (jsonb_typeof(v_lh -> 'lines') <> 'array' OR jsonb_array_length(v_lh -> 'lines') > 4
            OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_lh -> 'lines') l WHERE jsonb_typeof(l) <> 'string' OR length(l #>> '{}') > 120)) THEN
      RETURN 'The letterhead has up to 4 lines of up to 120 characters.';
    END IF;
    IF v_lh ? 'logo' AND jsonb_typeof(v_lh -> 'logo') <> 'null'
       AND (jsonb_typeof(v_lh -> 'logo') <> 'string' OR length(v_lh ->> 'logo') > 200000
            OR (v_lh ->> 'logo') !~ '^data:image/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$') THEN
      RETURN 'The logo must be a PNG or JPEG image of up to about 140 KB.';
    END IF;
    IF v_lh ? 'logo_position' AND coalesce(v_lh ->> 'logo_position', '') NOT IN ('left', 'center', 'right') THEN
      RETURN 'The logo is on the left, in the centre or on the right.';
    END IF;
    IF v_lh ? 'accent' AND coalesce(v_lh ->> 'accent', '') !~ '^#[0-9a-fA-F]{6}$' THEN
      RETURN 'The accent colour is a hex colour such as #0f766e.';
    END IF;
  END IF;
  IF (p_def ? 'header' AND jsonb_typeof(p_def -> 'header') NOT IN ('string', 'null')) OR length(coalesce(p_def ->> 'header', '')) > 200 THEN
    RETURN 'The page header is up to 200 characters.';
  END IF;
  IF (p_def ? 'footer' AND jsonb_typeof(p_def -> 'footer') NOT IN ('string', 'null')) OR length(coalesce(p_def ->> 'footer', '')) > 300 THEN
    RETURN 'The page footer is up to 300 characters.';
  END IF;

  IF jsonb_typeof(p_def -> 'blocks') IS DISTINCT FROM 'array' OR jsonb_array_length(p_def -> 'blocks') NOT BETWEEN 1 AND 30 THEN
    RETURN 'A report has 1 to 30 blocks.';
  END IF;
  FOR b IN SELECT * FROM jsonb_array_elements(p_def -> 'blocks') LOOP
    IF jsonb_typeof(b) <> 'object' THEN
      RETURN 'Each block is a fields, text, results table, fixed text or signatures block.';
    END IF;
    IF (b ? 'title' AND jsonb_typeof(b -> 'title') NOT IN ('string', 'null')) OR length(coalesce(b ->> 'title', '')) > 80
       OR (b ? 'label' AND jsonb_typeof(b -> 'label') NOT IN ('string', 'null')) OR length(coalesce(b ->> 'label', '')) > 80 THEN
      RETURN 'A block title is up to 80 characters.';
    END IF;
    IF b ->> 'type' IN ('fields', 'signatures') THEN
      IF jsonb_typeof(b -> 'fields') IS DISTINCT FROM 'array'
         OR jsonb_array_length(b -> 'fields') NOT BETWEEN 1 AND (CASE WHEN b ->> 'type' = 'fields' THEN 30 ELSE 6 END) THEN
        RETURN CASE WHEN b ->> 'type' = 'fields' THEN 'A fields block has 1 to 30 fields.' ELSE 'A signatures block has 1 to 6 fields.' END;
      END IF;
      IF b ->> 'type' = 'fields' AND b ? 'columns' AND (jsonb_typeof(b -> 'columns') <> 'number' OR (b ->> 'columns') NOT IN ('1', '2', '3')) THEN
        RETURN 'A fields block has 1, 2 or 3 columns.';
      END IF;
      FOR f IN SELECT * FROM jsonb_array_elements(b -> 'fields') LOOP
        IF jsonb_typeof(f) <> 'object' OR NOT (coalesce(f ->> 'field', '') = ANY (v_value)) THEN
          RETURN format('"%s" is not an approved field for a %s report.', left(coalesce(f ->> 'field', f #>> '{}', ''), 60), v_type);
        END IF;
        IF (f ? 'label' AND jsonb_typeof(f -> 'label') NOT IN ('string', 'null')) OR length(coalesce(f ->> 'label', '')) > 60 THEN
          RETURN 'A field label is up to 60 characters.';
        END IF;
        v_used := v_used || (f ->> 'field');
        IF b ->> 'type' = 'signatures' THEN
          v_sig := v_sig || (f ->> 'field');
        END IF;
      END LOOP;
    ELSIF b ->> 'type' = 'text' THEN
      IF NOT (coalesce(b ->> 'field', '') = ANY (v_text)) THEN
        RETURN format('"%s" is not an approved text field for a %s report.', left(coalesce(b ->> 'field', ''), 60), v_type);
      END IF;
      v_texts := v_texts || (b ->> 'field');
    ELSIF b ->> 'type' = 'results_table' THEN
      IF v_type <> 'laboratory' THEN
        RETURN 'A results table is only for laboratory reports.';
      END IF;
      IF jsonb_typeof(b -> 'columns') IS DISTINCT FROM 'array' OR jsonb_array_length(b -> 'columns') NOT BETWEEN 2 AND 8 THEN
        RETURN 'A results table has 2 to 8 columns.';
      END IF;
      FOR f IN SELECT * FROM jsonb_array_elements(b -> 'columns') LOOP
        IF jsonb_typeof(f) <> 'object' OR NOT (coalesce(f ->> 'field', '') = ANY (v_col)) THEN
          RETURN format('"%s" is not an approved results column.', left(coalesce(f ->> 'field', f #>> '{}', ''), 60));
        END IF;
        IF (f ? 'label' AND jsonb_typeof(f -> 'label') NOT IN ('string', 'null')) OR length(coalesce(f ->> 'label', '')) > 40 THEN
          RETURN 'A column heading is up to 40 characters.';
        END IF;
        v_tbl := v_tbl || (f ->> 'field');
      END LOOP;
    ELSIF b ->> 'type' = 'static' THEN
      IF jsonb_typeof(b -> 'text') IS DISTINCT FROM 'string' OR length(btrim(b ->> 'text')) NOT BETWEEN 1 AND 2000 THEN
        RETURN 'Fixed text is 1 to 2000 characters.';
      END IF;
    ELSE
      RETURN 'Each block is a fields, text, results table, fixed text or signatures block.';
    END IF;
  END LOOP;

  IF NOT ('patient.full_name' = ANY (v_used)) THEN
    RETURN 'The report must show the patient''s name.';
  END IF;
  IF NOT ('patient.patient_id' = ANY (v_used) OR 'encounter.reg_no' = ANY (v_used)) THEN
    RETURN 'The report must show the patient ID or the visit number.';
  END IF;
  IF v_type = 'radiology' THEN
    IF NOT ('report.findings' = ANY (v_texts) AND 'report.impression' = ANY (v_texts)) THEN
      RETURN 'A radiology report must show the findings and the impression.';
    END IF;
    IF NOT ('report.verified_by' = ANY (v_sig) OR 'report.signature' = ANY (v_sig)) THEN
      RETURN 'The signatures must show who verified the report.';
    END IF;
  ELSE
    IF NOT ('result.test' = ANY (v_tbl) AND 'result.value' = ANY (v_tbl)) THEN
      RETURN 'A laboratory report needs a results table showing the test and the result.';
    END IF;
    IF NOT ('report.validated_by' = ANY (v_sig) OR 'report.signature' = ANY (v_sig)) THEN
      RETURN 'The signatures must show who validated the results.';
    END IF;
  END IF;
  IF NOT ('report.released_at' = ANY (v_sig)) THEN
    RETURN 'The signatures must show when the report was released.';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_report_layout_problem(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_report_layout_problem(text, jsonb) TO authenticated, service_role;

-- Text made safe for HTML (every value, label and fixed text the renderer places).
CREATE OR REPLACE FUNCTION public.hospital_html(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT replace(replace(replace(replace(replace(coalesce(p_text, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;'), '''', '&#39;')
$$;
CREATE OR REPLACE FUNCTION public.hospital_html_lines(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT replace(public.hospital_html(replace(coalesce(p_text, ''), E'\r', '')), E'\n', '<br>')
$$;
-- Text made safe as a CSS string inside <style> (page header and footer): no control characters, escaped quotes and
-- backslashes, and no "<" or ">" so the style element cannot be closed.
CREATE OR REPLACE FUNCTION public.hospital_css_string(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT '"' || replace(replace(replace(replace(regexp_replace(coalesce(p_text, ''), '[[:cntrl:]]', ' ', 'g'), '\', '\\'), '"', '\"'),
                                '<', '\3c '), '>', '\3e ') || '"'
$$;
REVOKE ALL ON FUNCTION public.hospital_html(text), public.hospital_html_lines(text), public.hospital_css_string(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_html(text), public.hospital_html_lines(text), public.hospital_css_string(text) TO authenticated, service_role;

-- A time as printed on reports (Africa/Lagos, the platform's time zone).
CREATE OR REPLACE FUNCTION public.hospital_report_time(p_at timestamptz)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT CASE WHEN p_at IS NULL THEN '' ELSE to_char(p_at AT TIME ZONE 'Africa/Lagos', 'DD Mon YYYY HH24:MI') END
$$;
REVOKE ALL ON FUNCTION public.hospital_report_time(timestamptz) FROM PUBLIC, anon, authenticated;

-- The renderer: a definition and a data snapshot ({"values": {field: text}, "rows": [{column: text, "flag_code"}],
-- "preview": bool}) to a complete HTML document. Pure: the same inputs give the same document. Only approved fields
-- are placed, every text is escaped, and the CSS uses only validated settings. Issued reports store its output; they
-- never call it again.
CREATE OR REPLACE FUNCTION public.hospital_render_report(p_def jsonb, p_data jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_type   text := p_def ->> 'report_type';
  v_labels jsonb;
  v_kinds  jsonb;
  v_vals   jsonb := CASE WHEN jsonb_typeof(p_data -> 'values') = 'object' THEN p_data -> 'values' ELSE '{}'::jsonb END;
  v_rows   jsonb := CASE WHEN jsonb_typeof(p_data -> 'rows') = 'array' THEN p_data -> 'rows' ELSE '[]'::jsonb END;
  v_acc    text := CASE WHEN coalesce(p_def #>> '{letterhead,accent}', '') ~ '^#[0-9a-fA-F]{6}$' THEN p_def #>> '{letterhead,accent}' ELSE '#0f766e' END;
  v_logo   text;
  v_pos    text := CASE WHEN p_def #>> '{letterhead,logo_position}' IN ('center', 'right') THEN p_def #>> '{letterhead,logo_position}' ELSE 'left' END;
  v_m      numeric[] := '{}';
  v_header text := btrim(coalesce(p_def ->> 'header', ''));
  v_footer text := btrim(coalesce(p_def ->> 'footer', ''));
  v_lines  text := '';
  h        text;
  b        jsonb;
  f        jsonb;
  r        jsonb;
  v_cells  text[];
  v_ncol   int;
  v_key    text;
  v_cls    text;
  i        int;
  m        text;
BEGIN
  SELECT jsonb_object_agg(e ->> 'key', e ->> 'label'), jsonb_object_agg(e ->> 'key', e ->> 'kind')
    INTO v_labels, v_kinds FROM jsonb_array_elements(public.hospital_report_fields(v_type)) e;
  IF v_labels IS NULL THEN
    RAISE EXCEPTION 'Unknown report type.' USING ERRCODE = '22023';
  END IF;
  IF coalesce(p_def #>> '{letterhead,logo}', '') ~ '^data:image/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$'
     AND length(p_def #>> '{letterhead,logo}') <= 200000 THEN
    v_logo := p_def #>> '{letterhead,logo}';
  END IF;
  FOREACH m IN ARRAY ARRAY['top', 'right', 'bottom', 'left'] LOOP
    v_m := v_m || CASE WHEN jsonb_typeof(p_def #> ARRAY['page', 'margins_mm', m]) = 'number'
                       THEN least(greatest((p_def #>> ARRAY['page', 'margins_mm', m])::numeric, 5), 40) ELSE 15 END;
  END LOOP;
  IF jsonb_typeof(p_def #> '{letterhead,lines}') = 'array' THEN
    SELECT coalesce(string_agg(public.hospital_html(l #>> '{}'), '<br>'), '') INTO v_lines
      FROM jsonb_array_elements(p_def #> '{letterhead,lines}') l WHERE jsonb_typeof(l) = 'string' AND btrim(l #>> '{}') <> '';
  ELSE
    SELECT coalesce(string_agg(public.hospital_html(x), '<br>'), '') INTO v_lines
      FROM unnest(ARRAY[v_vals ->> 'facility.address', v_vals ->> 'facility.phone']) x WHERE btrim(coalesce(x, '')) <> '';
  END IF;

  h := '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
    || '<meta http-equiv="Content-Security-Policy" content="default-src ''none''; img-src data:; style-src ''unsafe-inline''">'
    || '<meta name="viewport" content="width=device-width, initial-scale=1">'
    || '<title>' || public.hospital_html(btrim(coalesce(p_def ->> 'title', 'Report') || ' ' || coalesce(v_vals ->> 'report.number', ''))) || '</title><style>'
    || '@page { size: ' || CASE p_def #>> '{page,size}' WHEN 'A5' THEN 'A5' WHEN 'Letter' THEN 'letter' WHEN 'Legal' THEN 'legal' ELSE 'A4' END
    || ' ' || CASE WHEN p_def #>> '{page,orientation}' = 'landscape' THEN 'landscape' ELSE 'portrait' END
    || '; margin: ' || v_m[1] || 'mm ' || v_m[2] || 'mm ' || v_m[3] || 'mm ' || v_m[4] || 'mm;'
    || CASE WHEN v_header <> '' THEN ' @top-center { content: ' || public.hospital_css_string(v_header) || '; font: 8pt Arial, sans-serif; color: #555; }' ELSE '' END
    || CASE WHEN v_footer <> '' THEN ' @bottom-left { content: ' || public.hospital_css_string(v_footer) || '; font: 8pt Arial, sans-serif; color: #555; }' ELSE '' END
    || CASE WHEN CASE WHEN jsonb_typeof(p_def #> '{page,numbering}') = 'boolean' THEN (p_def #>> '{page,numbering}')::boolean ELSE true END
            THEN ' @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8pt Arial, sans-serif; color: #555; }' ELSE '' END
    || ' } *{box-sizing:border-box} body{margin:0;font-family:Arial,Helvetica,sans-serif;font-size:10pt;color:#111;line-height:1.4;background:#fff}'
    || ' @media screen{body{max-width:200mm;margin:0 auto;padding:12mm 14mm}} @media print{.screen-only{display:none}}'
    || ' .letterhead{display:flex;align-items:center;gap:12px;border-bottom:2px solid ' || v_acc || ';padding-bottom:8px;margin-bottom:10px}'
    || ' .letterhead.center{flex-direction:column;text-align:center} .letterhead.right{flex-direction:row-reverse;text-align:right}'
    || ' .letterhead img{max-height:22mm;max-width:45mm} .org{font-size:14pt;font-weight:bold;color:' || v_acc || '} .lines{font-size:9pt;color:#444}'
    || ' h1{font-size:13pt;margin:6px 0 10px;text-transform:uppercase;letter-spacing:.5px}'
    || ' h2{font-size:10.5pt;margin:12px 0 4px;color:' || v_acc || ';border-bottom:1px solid #ddd;padding-bottom:2px;break-after:avoid;page-break-after:avoid}'
    || ' table{width:100%;border-collapse:collapse} tr{break-inside:avoid;page-break-inside:avoid}'
    || ' table.fields th{text-align:left;font-weight:normal;color:#555;padding:2px 6px 2px 0;white-space:nowrap;vertical-align:top}'
    || ' table.fields td{padding:2px 12px 2px 0;font-weight:bold;vertical-align:top}'
    || ' table.results thead{display:table-header-group} table.results th{background:#f2f2f2;text-align:left;padding:4px;border:1px solid #ccc;font-size:9pt}'
    || ' table.results td{padding:4px;border:1px solid #ddd;vertical-align:top} tr.abnormal td.flag{font-weight:bold} tr.critical td{font-weight:bold;background:#fdecea}'
    || ' .static{font-size:9pt;color:#333} .signatures{margin-top:14px;break-inside:avoid;page-break-inside:avoid}'
    || ' .page-note{font-size:8pt;color:#555} .empty{color:#888;font-weight:normal}'
    || ' .preview-banner{border:2px dashed #b45309;color:#b45309;padding:6px;text-align:center;font-weight:bold;margin-bottom:8px}'
    || ' .meta{margin-top:14px;font-size:8pt;color:#666;border-top:1px solid #ddd;padding-top:4px}'
    || '</style></head><body>';
  IF coalesce((p_data ->> 'preview')::boolean, false) THEN
    h := h || '<div class="preview-banner">PREVIEW WITH SAMPLE DATA. NOT A CLINICAL REPORT.</div>';
  END IF;
  IF v_header <> '' THEN
    h := h || '<div class="screen-only page-note">' || public.hospital_html(v_header) || '</div>';
  END IF;
  h := h || '<header class="letterhead ' || v_pos || '">'
         || CASE WHEN v_logo IS NOT NULL THEN '<img alt="" src="' || v_logo || '">' ELSE '' END
         || '<div><div class="org">' || public.hospital_html(coalesce(nullif(btrim(coalesce(p_def #>> '{letterhead,name}', '')), ''), v_vals ->> 'facility.name', ''))
         || '</div><div class="lines">' || v_lines || '</div></div></header>'
         || '<h1>' || public.hospital_html(p_def ->> 'title') || '</h1>';

  FOR b IN SELECT * FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_def -> 'blocks') = 'array' THEN p_def -> 'blocks' ELSE '[]'::jsonb END) LOOP
    IF b ->> 'type' IN ('fields', 'signatures') THEN
      v_cells := '{}';
      FOR f IN SELECT * FROM jsonb_array_elements(CASE WHEN jsonb_typeof(b -> 'fields') = 'array' THEN b -> 'fields' ELSE '[]'::jsonb END) LOOP
        v_key := f ->> 'field';
        CONTINUE WHEN v_kinds ->> v_key IS DISTINCT FROM 'value';
        v_cells := v_cells || ('<th>' || public.hospital_html(coalesce(nullif(btrim(coalesce(f ->> 'label', '')), ''), v_labels ->> v_key)) || '</th><td>'
                               || CASE WHEN btrim(coalesce(v_vals ->> v_key, '')) = '' THEN '<span class="empty">—</span>'
                                       ELSE public.hospital_html(v_vals ->> v_key) END || '</td>');
      END LOOP;
      v_ncol := CASE WHEN b ->> 'type' = 'signatures' THEN 1 WHEN (b ->> 'columns') IN ('1', '2', '3') THEN (b ->> 'columns')::int ELSE 2 END;
      h := h || '<section class="block ' || CASE WHEN b ->> 'type' = 'signatures' THEN 'signatures' ELSE 'fields' END || '">'
             || CASE WHEN btrim(coalesce(b ->> 'title', '')) <> '' THEN '<h2>' || public.hospital_html(b ->> 'title') || '</h2>' ELSE '' END
             || '<table class="fields"><tbody>';
      i := 1;
      WHILE i <= coalesce(cardinality(v_cells), 0) LOOP
        h := h || '<tr>' || array_to_string(v_cells[i:i + v_ncol - 1], '') || '</tr>';
        i := i + v_ncol;
      END LOOP;
      h := h || '</tbody></table></section>';
    ELSIF b ->> 'type' = 'text' THEN
      v_key := b ->> 'field';
      CONTINUE WHEN v_kinds ->> v_key IS DISTINCT FROM 'text';
      h := h || '<section class="block text"><h2>' || public.hospital_html(coalesce(nullif(btrim(coalesce(b ->> 'label', '')), ''), v_labels ->> v_key))
             || '</h2><div class="body">'
             || CASE WHEN btrim(coalesce(v_vals ->> v_key, '')) = '' THEN '<span class="empty">—</span>' ELSE public.hospital_html_lines(v_vals ->> v_key) END
             || '</div></section>';
    ELSIF b ->> 'type' = 'results_table' AND v_type = 'laboratory' THEN
      v_cells := '{}';
      FOR f IN SELECT * FROM jsonb_array_elements(CASE WHEN jsonb_typeof(b -> 'columns') = 'array' THEN b -> 'columns' ELSE '[]'::jsonb END) LOOP
        CONTINUE WHEN v_kinds ->> (f ->> 'field') IS DISTINCT FROM 'column';
        v_cells := v_cells || (f ->> 'field');
      END LOOP;
      h := h || '<section class="block results">'
             || CASE WHEN btrim(coalesce(b ->> 'title', '')) <> '' THEN '<h2>' || public.hospital_html(b ->> 'title') || '</h2>' ELSE '' END
             || '<table class="results"><thead><tr>';
      FOR f IN SELECT * FROM jsonb_array_elements(b -> 'columns') LOOP
        CONTINUE WHEN v_kinds ->> (f ->> 'field') IS DISTINCT FROM 'column';
        h := h || '<th>' || public.hospital_html(coalesce(nullif(btrim(coalesce(f ->> 'label', '')), ''), v_labels ->> (f ->> 'field'))) || '</th>';
      END LOOP;
      h := h || '</tr></thead><tbody>';
      IF jsonb_array_length(v_rows) = 0 THEN
        h := h || '<tr><td colspan="' || greatest(cardinality(v_cells), 1) || '">No released results.</td></tr>';
      END IF;
      FOR r IN SELECT * FROM jsonb_array_elements(v_rows) LOOP
        v_cls := CASE WHEN r ->> 'flag_code' IN ('critical', 'critical_low', 'critical_high') THEN 'critical'
                      WHEN r ->> 'flag_code' IN ('low', 'high', 'abnormal') THEN 'abnormal' ELSE 'normal' END;
        h := h || '<tr class="' || v_cls || '">';
        FOREACH v_key IN ARRAY v_cells LOOP
          h := h || '<td' || CASE WHEN v_key = 'result.flag' THEN ' class="flag"' ELSE '' END || '>' || public.hospital_html(r ->> v_key) || '</td>';
        END LOOP;
        h := h || '</tr>';
      END LOOP;
      h := h || '</tbody></table></section>';
    ELSIF b ->> 'type' = 'static' THEN
      h := h || '<section class="block static"><p>' || public.hospital_html_lines(b ->> 'text') || '</p></section>';
    END IF;
  END LOOP;

  IF v_footer <> '' THEN
    h := h || '<div class="screen-only page-note">' || public.hospital_html(v_footer) || '</div>';
  END IF;
  h := h || '<div class="meta">' || public.hospital_html(concat_ws(' · ', nullif('Report ' || coalesce(v_vals ->> 'report.number', ''), 'Report '),
                                                                  nullif('Issued ' || coalesce(v_vals ->> 'report.issued_at', ''), 'Issued '),
                                                                  nullif(v_vals ->> 'report.status', '')))
         || '</div></body></html>';
  RETURN h;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_render_report(jsonb, jsonb) FROM PUBLIC, anon, authenticated;

-- Sample data for previews, clearly not a patient (preview never reads patient data).
CREATE OR REPLACE FUNCTION public.hospital_report_sample(p_type text)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('preview', true, 'values', jsonb_build_object(
      'facility.name', 'Sample Hospital', 'facility.address', '1 Sample Road', 'facility.phone', '0800 000 0000',
      'patient.full_name', 'SAMPLE PATIENT', 'patient.patient_id', 'P-SAMPLE01', 'patient.sex', 'Female', 'patient.date_of_birth', '1990-01-01',
      'patient.age', '35 years', 'patient.phone', '0800 000 0001', 'encounter.reg_no', 'REG-SAMPLE', 'encounter.type', 'Outpatient',
      'encounter.department', 'General Outpatient', 'encounter.date', '01 Jan 2026 09:00', 'order.requested_by', 'Dr Sample',
      'order.requested_at', '01 Jan 2026 09:30', 'order.priority', 'Routine', 'order.department', 'General Outpatient',
      'report.number', CASE WHEN p_type = 'laboratory' THEN 'LAB-SAMPLE' ELSE 'RAD-SAMPLE' END, 'report.issued_at', '01 Jan 2026 12:00',
      'report.version', '1', 'report.status', 'Final', 'report.released_by', 'Sample Releaser', 'report.released_at', '01 Jan 2026 12:00',
      'report.signature', CASE WHEN p_type = 'laboratory' THEN 'Validated by Sample Scientist on 01 Jan 2026 11:50'
                               ELSE 'Electronically verified by Dr Sample Radiologist on 01 Jan 2026 11:50' END,
      'exam.name', 'Chest X-ray', 'exam.modality', 'X-ray', 'exam.body_region', 'Chest', 'exam.accession_no', 'RAD-SAMPLE',
      'exam.scheduled_for', '01 Jan 2026 10:00', 'exam.performed_at', '01 Jan 2026 10:05', 'exam.performed_by', 'Sample Radiographer',
      'report.reported_by', 'Dr Sample Reporter', 'report.reported_at', '01 Jan 2026 11:30', 'report.verified_by', 'Dr Sample Radiologist',
      'report.verified_at', '01 Jan 2026 11:50', 'report.amendment_reason', '') || jsonb_build_object(
      'exam.indication', 'Sample indication text.', 'exam.preparation', 'Sample preparation text.',
      'report.technique', 'Sample technique text.', 'report.findings', 'Sample findings text.' || E'\n' || 'A second line of sample findings.',
      'report.impression', 'Sample impression text.',
      'request.tests', 'Sample test', 'specimen.types', 'Blood', 'specimen.accession_nos', 'S-SAMPLE', 'specimen.collected_at', '01 Jan 2026 09:45',
      'specimen.received_at', '01 Jan 2026 09:50', 'report.performed_by', 'Sample Technician', 'report.validated_by', 'Sample Scientist',
      'report.validated_at', '01 Jan 2026 11:50', 'order.notes', 'Sample clinical notes.', 'report.comments', 'Sample comment.'),
    'rows', CASE WHEN p_type = 'laboratory' THEN jsonb_build_array(
      jsonb_build_object('result.test', 'Sample test', 'result.component', 'Component A', 'result.value', '12', 'result.unit', 'u/L',
                         'result.range', '10 – 20', 'result.flag', '', 'result.comment', '', 'flag_code', 'normal'),
      jsonb_build_object('result.test', 'Sample test', 'result.component', 'Component B', 'result.value', '3', 'result.unit', 'u/L',
                         'result.range', '10 – 20', 'result.flag', 'Low', 'result.comment', 'Sample', 'flag_code', 'low')) ELSE '[]'::jsonb END)
$$;
REVOKE ALL ON FUNCTION public.hospital_report_sample(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_report_sample(text) TO authenticated, service_role;

-- ── 5. Radiology: the examination, its lifecycle, drafts, the trail, the integration outbox ──

ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS exam_status text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'routine';
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS requested_by_id uuid;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS requested_by_staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS requesting_department text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS accession_no text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS scheduled_for timestamptz;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS scheduled_location text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS schedule_note text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS scheduled_by_name text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS scheduled_at timestamptz;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS performed_at timestamptz;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS performed_by_id uuid;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS performed_by_name text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS verified_entry_no integer;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS verified_by_id uuid;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS verified_by_name text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS verified_at timestamptz;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS verified_role text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS study_instance_uid text;
ALTER TABLE public.imaging_requests ADD COLUMN IF NOT EXISTS viewer_url text;

-- Existing scans: the lifecycle from the earlier status, and an accession number each.
UPDATE public.imaging_requests
   SET exam_status = CASE status WHEN 'reported' THEN 'verification' WHEN 'completed' THEN 'released' WHEN 'cancelled' THEN 'cancelled' ELSE 'requested' END
 WHERE exam_status IS NULL;
UPDATE public.imaging_requests
   SET accession_no = 'RAD-' || to_char(created_at AT TIME ZONE 'Africa/Lagos', 'YYMMDD') || '-' || upper(substr(md5(id::text), 1, 6))
 WHERE accession_no IS NULL;
ALTER TABLE public.imaging_requests ALTER COLUMN exam_status SET DEFAULT 'requested';
ALTER TABLE public.imaging_requests ALTER COLUMN exam_status SET NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'imaging_requests_exam_status_check') THEN
    ALTER TABLE public.imaging_requests ADD CONSTRAINT imaging_requests_exam_status_check
      CHECK (exam_status IN ('requested', 'scheduled', 'performed', 'draft', 'verification', 'released', 'cancelled'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'imaging_requests_priority_check') THEN
    ALTER TABLE public.imaging_requests ADD CONSTRAINT imaging_requests_priority_check CHECK (priority IN ('routine', 'urgent'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'imaging_requests_schedule_text') THEN
    ALTER TABLE public.imaging_requests ADD CONSTRAINT imaging_requests_schedule_text
      CHECK ((scheduled_location IS NULL OR length(scheduled_location) <= 120) AND (schedule_note IS NULL OR length(schedule_note) <= 500));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'imaging_requests_study_uid') THEN
    ALTER TABLE public.imaging_requests ADD CONSTRAINT imaging_requests_study_uid
      CHECK (study_instance_uid IS NULL OR (study_instance_uid ~ '^[0-9]+(\.[0-9]+)*$' AND length(study_instance_uid) <= 64));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'imaging_requests_viewer_url') THEN
    ALTER TABLE public.imaging_requests ADD CONSTRAINT imaging_requests_viewer_url
      CHECK (viewer_url IS NULL OR (viewer_url ~* '^https://[^[:space:]]+$' AND length(viewer_url) <= 500));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS imaging_requests_accession ON public.imaging_requests (business_id, accession_no);
CREATE INDEX IF NOT EXISTS imaging_requests_exam_status_idx ON public.imaging_requests (business_id, exam_status);

-- The lifecycle (the only status written from now on) moves only along the workflow; the earlier status is derived
-- from it for visit routing, visit closing and the earlier screens; an accession number is made for every new scan.
CREATE OR REPLACE FUNCTION public.imaging_requests_exam()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.exam_status := coalesce(NEW.exam_status, CASE NEW.status WHEN 'reported' THEN 'verification' WHEN 'completed' THEN 'released'
                                                                 WHEN 'cancelled' THEN 'cancelled' ELSE 'requested' END);
    NEW.accession_no := coalesce(NEW.accession_no,
                                 'RAD-' || to_char(now() AT TIME ZONE 'Africa/Lagos', 'YYMMDD') || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 6)));
  ELSIF NEW.exam_status IS DISTINCT FROM OLD.exam_status THEN
    IF NOT ((OLD.exam_status = 'requested' AND NEW.exam_status IN ('scheduled', 'performed', 'cancelled'))
            OR (OLD.exam_status = 'scheduled' AND NEW.exam_status IN ('performed', 'cancelled'))
            OR (OLD.exam_status = 'performed' AND NEW.exam_status IN ('draft', 'cancelled'))
            OR (OLD.exam_status = 'draft' AND NEW.exam_status IN ('verification', 'cancelled'))
            OR (OLD.exam_status = 'verification' AND NEW.exam_status IN ('draft', 'released', 'cancelled'))
            OR (OLD.exam_status = 'released' AND NEW.exam_status = 'draft'))
       OR (NEW.exam_status = 'cancelled' AND OLD.released_entry_no IS NOT NULL) THEN
      RAISE EXCEPTION 'An examination cannot go from % to %.', OLD.exam_status, NEW.exam_status USING ERRCODE = '22023';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.accession_no IS DISTINCT FROM OLD.accession_no THEN
    RAISE EXCEPTION 'An accession number never changes.' USING ERRCODE = '42501';
  END IF;
  NEW.status := CASE NEW.exam_status WHEN 'verification' THEN 'reported' WHEN 'released' THEN 'completed' WHEN 'cancelled' THEN 'cancelled' ELSE 'pending' END;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.imaging_requests_exam() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS imaging_requests_exam ON public.imaging_requests;
CREATE TRIGGER imaging_requests_exam BEFORE INSERT OR UPDATE ON public.imaging_requests FOR EACH ROW EXECUTE FUNCTION public.imaging_requests_exam();

-- The examination's trail: every status change (by trigger) and the notes of scheduling, returns, verification and
-- study links. Never changed.
CREATE TABLE IF NOT EXISTS public.imaging_exam_events (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  imaging_request_id  uuid NOT NULL REFERENCES public.imaging_requests(id),
  patient_id          uuid NOT NULL REFERENCES public.encounters(id),
  business_id         uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  event               text NOT NULL CHECK (event ~ '^[a-z_]{1,40}$'),
  from_status         text,
  to_status           text,
  note                text CHECK (note IS NULL OR length(note) <= 1000),
  by_id               uuid,
  by_name             text,
  created_at          timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS imaging_exam_events_request_idx ON public.imaging_exam_events (imaging_request_id, created_at);

-- The report being written (one per examination, imaging only). Submitting copies it into a report entry.
CREATE TABLE IF NOT EXISTS public.imaging_report_drafts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  imaging_request_id  uuid NOT NULL UNIQUE REFERENCES public.imaging_requests(id),
  patient_id          uuid NOT NULL REFERENCES public.encounters(id),
  business_id         uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  technique           text CHECK (technique IS NULL OR length(technique) <= 2000),
  findings            text CHECK (findings IS NULL OR length(findings) <= 20000),
  impression          text CHECK (impression IS NULL OR length(impression) <= 4000),
  report_url          text CHECK (report_url IS NULL OR report_url ~* '^https://[^[:space:]]+$'),
  reason              text CHECK (reason IS NULL OR length(reason) <= 500),
  author_id           uuid,
  author_name         text,
  author_role         text,
  updated_at          timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Events for a future RIS / modality worklist / PACS bridge (ids and codes, no names), only when the hospital turns
-- the integration on. Read and acknowledged by the service role only.
CREATE TABLE IF NOT EXISTS public.imaging_integration_events (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_id         uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  imaging_request_id  uuid NOT NULL REFERENCES public.imaging_requests(id),
  event               text NOT NULL CHECK (event IN ('order_created', 'scheduled', 'performed', 'cancelled', 'report_released', 'study_attached')),
  payload             jsonb NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at        timestamptz,
  delivery_note       text CHECK (delivery_note IS NULL OR length(delivery_note) <= 500)
);
CREATE INDEX IF NOT EXISTS imaging_integration_events_pending_idx ON public.imaging_integration_events (id) WHERE delivered_at IS NULL;

ALTER TABLE public.imaging_exam_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imaging_report_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imaging_integration_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.imaging_exam_events, public.imaging_report_drafts, public.imaging_integration_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.imaging_exam_events, public.imaging_report_drafts TO authenticated;
GRANT SELECT, INSERT ON public.imaging_exam_events TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.imaging_report_drafts TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.imaging_integration_events TO service_role;
DROP POLICY IF EXISTS "imaging_exam_events: read" ON public.imaging_exam_events;
CREATE POLICY "imaging_exam_events: read" ON public.imaging_exam_events FOR SELECT
  USING ((public.hospital_can(business_id, 'doctor', 'imaging') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());
DROP POLICY IF EXISTS "imaging_report_drafts: read" ON public.imaging_report_drafts;
CREATE POLICY "imaging_report_drafts: read" ON public.imaging_report_drafts FOR SELECT
  USING ((public.hospital_can(business_id, 'imaging') AND public.hospital_visit_in_scope(patient_id)) OR public.is_platform_admin());

DROP TRIGGER IF EXISTS hospital_row_matches_patient ON public.imaging_exam_events;
CREATE TRIGGER hospital_row_matches_patient BEFORE INSERT ON public.imaging_exam_events FOR EACH ROW EXECUTE FUNCTION public.hospital_row_matches_patient();
DROP TRIGGER IF EXISTS hospital_clinical_row_immutable ON public.imaging_exam_events;
CREATE TRIGGER hospital_clinical_row_immutable BEFORE UPDATE OR DELETE ON public.imaging_exam_events FOR EACH ROW EXECUTE FUNCTION public.hospital_clinical_row_immutable();
DROP TRIGGER IF EXISTS hospital_row_matches_patient ON public.imaging_report_drafts;
CREATE TRIGGER hospital_row_matches_patient BEFORE INSERT OR UPDATE ON public.imaging_report_drafts FOR EACH ROW EXECUTE FUNCTION public.hospital_row_matches_patient();
DROP TRIGGER IF EXISTS hospital_audit_row ON public.imaging_report_drafts;
CREATE TRIGGER hospital_audit_row AFTER INSERT OR UPDATE ON public.imaging_report_drafts FOR EACH ROW EXECUTE FUNCTION public.hospital_audit_row();

-- The radiology workflow of a hospital (workflow / imaging_lifecycle), with the defaults the owner chose.
CREATE OR REPLACE FUNCTION public.hospital_imaging_lifecycle(p_business_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('require_scheduling', false, 'verifier_must_differ', true, 'verifier_roles', '[]'::jsonb)
         || coalesce((SELECT v.definition FROM public.hospital_config_versions v
                       WHERE v.business_id = p_business_id AND v.config_type = 'workflow' AND v.config_key = 'imaging_lifecycle' AND v.status = 'active'
                       LIMIT 1), '{}'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.hospital_imaging_lifecycle(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_imaging_lifecycle(uuid) TO authenticated, service_role;

-- Whether the caller may verify radiology reports: an imaging member and, when the hospital lists the roles, one of them.
CREATE OR REPLACE FUNCTION public.hospital_imaging_can_verify(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT public.hospital_can(p_business_id, 'imaging')
     AND (jsonb_array_length(coalesce(public.hospital_imaging_lifecycle(p_business_id) -> 'verifier_roles', '[]'::jsonb)) = 0
          OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(public.hospital_imaging_lifecycle(p_business_id) -> 'verifier_roles') r
                      WHERE lower(btrim(r)) = lower(btrim(public.hospital_my_role_label(p_business_id)))))
$$;
REVOKE ALL ON FUNCTION public.hospital_imaging_can_verify(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_imaging_can_verify(uuid) TO authenticated, service_role;

-- An event in the examination's trail, and (when the hospital has turned the integration on) in the outbox. Internal.
CREATE OR REPLACE FUNCTION public.hospital_imaging_event(p_request_id uuid, p_event text, p_note text DEFAULT NULL, p_outbox text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r    public.imaging_requests%ROWTYPE;
  v_by text;
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id;
  IF auth.uid() IS NOT NULL THEN
    SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  END IF;
  IF p_event IS NOT NULL THEN
    INSERT INTO public.imaging_exam_events (imaging_request_id, patient_id, business_id, event, from_status, to_status, note, by_id, by_name)
    VALUES (r.id, r.patient_id, r.business_id, p_event, NULL, NULL, left(p_note, 1000), auth.uid(), v_by);
  END IF;
  IF p_outbox IS NOT NULL AND coalesce((SELECT (v.definition ->> 'enabled')::boolean FROM public.hospital_config_versions v
                                         WHERE v.business_id = r.business_id AND v.config_type = 'workflow' AND v.config_key = 'imaging_integration'
                                           AND v.status = 'active' LIMIT 1), false) THEN
    INSERT INTO public.imaging_integration_events (business_id, imaging_request_id, event, payload)
    VALUES (r.business_id, r.id, p_outbox, jsonb_build_object(
      'request_id', r.id, 'encounter_id', r.patient_id, 'accession_no', r.accession_no, 'exam_key', r.imaging_key, 'modality', r.modality,
      'body_region', r.body_part, 'priority', r.priority, 'exam_status', r.exam_status, 'scheduled_for', r.scheduled_for,
      'scheduled_location', r.scheduled_location, 'performed_at', r.performed_at, 'result_version', r.result_version,
      'study_instance_uid', r.study_instance_uid));
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_imaging_event(uuid, text, text, text) FROM PUBLIC, anon, authenticated;

-- Every change of the lifecycle into the trail (and the outbox).
CREATE OR REPLACE FUNCTION public.imaging_requests_exam_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_by text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.exam_status IS NOT DISTINCT FROM OLD.exam_status THEN
    RETURN NULL;
  END IF;
  IF auth.uid() IS NOT NULL THEN
    SELECT a.staff_name INTO v_by FROM public.pos_actor(NEW.business_id) a LIMIT 1;
  END IF;
  INSERT INTO public.imaging_exam_events (imaging_request_id, patient_id, business_id, event, from_status, to_status, note, by_id, by_name)
  VALUES (NEW.id, NEW.patient_id, NEW.business_id, 'status', CASE WHEN TG_OP = 'UPDATE' THEN OLD.exam_status END, NEW.exam_status,
          CASE WHEN NEW.exam_status = 'cancelled' THEN NEW.cancel_reason END, auth.uid(), v_by);
  PERFORM public.hospital_imaging_event(NEW.id, NULL, NULL,
    CASE WHEN TG_OP = 'INSERT' THEN 'order_created' WHEN NEW.exam_status IN ('scheduled', 'performed', 'cancelled') THEN NEW.exam_status
         WHEN NEW.exam_status = 'released' THEN 'report_released' END);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.imaging_requests_exam_log() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS imaging_requests_exam_log ON public.imaging_requests;
CREATE TRIGGER imaging_requests_exam_log AFTER INSERT OR UPDATE ON public.imaging_requests FOR EACH ROW EXECUTE FUNCTION public.imaging_requests_exam_log();

-- The orders (carehub_20270216): scans now record their priority (the scan's own, else the order's; "stat" is
-- urgent), the requesting clinician's user and staff record, the requesting department and the exam status; the
-- accession number is made by the trigger. The lab half is unchanged.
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
                                         imaging_key, catalogue_version_id, modality, exam_status, priority, requested_by_id, requested_by_staff_id,
                                         requesting_department)
    VALUES (p.id, p.business_id, p_consultation_id, v_by,
            left(coalesce(v_ver.definition ->> 'name', btrim(x ->> 'scan_type')), 120),
            left(coalesce(nullif(btrim(coalesce(x ->> 'body_part', '')), ''), v_ver.definition ->> 'body_part', ''), 60),
            left(coalesce(nullif(btrim(coalesce(x ->> 'clinical_info', '')), ''), p_default_info, ''), 2000), 'pending',
            v_ver.config_key, v_ver.id, coalesce(v_ver.definition ->> 'modality', nullif(btrim(coalesce(x ->> 'scan_type', '')), '')), 'requested',
            CASE WHEN coalesce(x ->> 'priority', v_lab ->> 'priority') IN ('urgent', 'stat') THEN 'urgent' ELSE 'routine' END,
            auth.uid(), (SELECT a.staff_id FROM public.pos_actor(p.business_id) a LIMIT 1), nullif(p.department, ''))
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

-- ── 6. Radiology functions ──────────────────────────────────────────────────

-- Book (or rebook) an examination: when and where, and any note for the patient (preparation, arrival).
CREATE OR REPLACE FUNCTION public.schedule_imaging(p_request_id uuid, p_scheduled_for timestamptz, p_location text DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r     public.imaging_requests%ROWTYPE;
  v_by  text;
  v_loc text := nullif(btrim(coalesce(p_location, '')), '');
  v_nt  text := nullif(btrim(coalesce(p_note, '')), '');
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can schedule this examination.' USING ERRCODE = '42501';
  END IF;
  IF r.exam_status NOT IN ('requested', 'scheduled') THEN
    RAISE EXCEPTION 'This examination is % and cannot be scheduled.', r.exam_status USING ERRCODE = '22023';
  END IF;
  IF p_scheduled_for IS NULL THEN
    RAISE EXCEPTION 'Choose when the examination is booked.' USING ERRCODE = '22023';
  END IF;
  IF p_scheduled_for < now() - interval '1 day' THEN
    RAISE EXCEPTION 'The booking cannot be more than a day in the past.' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(v_loc, '')) > 120 OR length(coalesce(v_nt, '')) > 500 THEN
    RAISE EXCEPTION 'Keep the room to 120 characters and the note to 500.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  UPDATE public.imaging_requests
     SET scheduled_for = p_scheduled_for, scheduled_location = v_loc, schedule_note = v_nt, scheduled_by_name = coalesce(v_by, ''), scheduled_at = now(),
         exam_status = 'scheduled'
   WHERE id = r.id;
  IF r.exam_status = 'scheduled' THEN
    PERFORM public.hospital_imaging_event(r.id, 'rescheduled',
      'From ' || public.hospital_report_time(r.scheduled_for) || ' to ' || public.hospital_report_time(p_scheduled_for), 'scheduled');
  END IF;
  RETURN jsonb_build_object('imaging_request_id', r.id, 'exam_status', 'scheduled', 'scheduled_for', p_scheduled_for);
END;
$$;
REVOKE ALL ON FUNCTION public.schedule_imaging(uuid, timestamptz, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.schedule_imaging(uuid, timestamptz, text, text) TO authenticated, service_role;

-- The examination was done (by the caller): when, and an optional note for the trail.
CREATE OR REPLACE FUNCTION public.perform_imaging(p_request_id uuid, p_performed_at timestamptz DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r    public.imaging_requests%ROWTYPE;
  v_by text;
  v_at timestamptz := coalesce(p_performed_at, now());
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can record this examination.' USING ERRCODE = '42501';
  END IF;
  IF r.exam_status = 'requested' AND coalesce((public.hospital_imaging_lifecycle(r.business_id) ->> 'require_scheduling')::boolean, false) THEN
    RAISE EXCEPTION 'Schedule this examination before recording it as performed.' USING ERRCODE = '22023';
  END IF;
  IF r.exam_status NOT IN ('requested', 'scheduled') THEN
    RAISE EXCEPTION 'This examination is % and cannot be recorded as performed.', r.exam_status USING ERRCODE = '22023';
  END IF;
  IF v_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'An examination cannot be recorded as performed in the future.' USING ERRCODE = '22023';
  END IF;
  IF v_at < r.created_at THEN
    RAISE EXCEPTION 'An examination cannot be performed before it was requested.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  UPDATE public.imaging_requests
     SET performed_at = v_at, performed_by_id = auth.uid(), performed_by_name = coalesce(v_by, ''), performed_by = coalesce(v_by, ''), exam_status = 'performed'
   WHERE id = r.id;
  IF nullif(btrim(coalesce(p_note, '')), '') IS NOT NULL THEN
    PERFORM public.hospital_imaging_event(r.id, 'performed_note', btrim(p_note));
  END IF;
  RETURN jsonb_build_object('imaging_request_id', r.id, 'exam_status', 'performed', 'performed_at', v_at);
END;
$$;
REVOKE ALL ON FUNCTION public.perform_imaging(uuid, timestamptz, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.perform_imaging(uuid, timestamptz, text) TO authenticated, service_role;

-- Save the report being written (may be incomplete). After release, a draft is an amendment (its reason is required
-- when it is submitted); the released report stays the one the doctor sees until the amendment is released.
CREATE OR REPLACE FUNCTION public.save_imaging_draft(p_request_id uuid, p_technique text, p_findings text, p_impression text,
                                                     p_reason text DEFAULT NULL, p_report_url text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r     public.imaging_requests%ROWTYPE;
  v_by  text;
  v_url text := nullif(btrim(coalesce(p_report_url, '')), '');
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can report this examination.' USING ERRCODE = '42501';
  END IF;
  IF r.exam_status IN ('requested', 'scheduled') THEN
    RAISE EXCEPTION 'Record the examination as performed before reporting it.' USING ERRCODE = '22023';
  ELSIF r.exam_status = 'verification' THEN
    RAISE EXCEPTION 'This report is waiting for verification; a verifier can return it for changes.' USING ERRCODE = '22023';
  ELSIF r.exam_status = 'cancelled' THEN
    RAISE EXCEPTION 'This examination was cancelled.' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(p_technique, '')) > 2000 OR length(coalesce(p_findings, '')) > 20000 OR length(coalesce(p_impression, '')) > 4000
     OR length(coalesce(p_reason, '')) > 500 THEN
    RAISE EXCEPTION 'Keep the technique to 2000 characters, the findings to 20000, the impression to 4000 and the reason to 500.' USING ERRCODE = '22023';
  END IF;
  IF v_url IS NOT NULL AND v_url !~* '^https://[^[:space:]]+$' THEN
    RAISE EXCEPTION 'Enter a link that starts with https://, or leave it empty.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  INSERT INTO public.imaging_report_drafts (imaging_request_id, patient_id, business_id, technique, findings, impression, report_url, reason,
                                            author_id, author_name, author_role, updated_at)
  VALUES (r.id, r.patient_id, r.business_id, nullif(btrim(coalesce(p_technique, '')), ''), nullif(btrim(coalesce(p_findings, '')), ''),
          nullif(btrim(coalesce(p_impression, '')), ''), v_url, nullif(btrim(coalesce(p_reason, '')), ''), auth.uid(), coalesce(v_by, ''),
          public.hospital_my_role_label(r.business_id), clock_timestamp())
  ON CONFLICT (imaging_request_id) DO UPDATE
    SET technique = excluded.technique, findings = excluded.findings, impression = excluded.impression, report_url = excluded.report_url,
        reason = excluded.reason, author_id = excluded.author_id, author_name = excluded.author_name, author_role = excluded.author_role,
        updated_at = excluded.updated_at;
  IF r.exam_status IN ('performed', 'released') THEN
    UPDATE public.imaging_requests SET exam_status = 'draft' WHERE id = r.id;
  END IF;
  RETURN jsonb_build_object('imaging_request_id', r.id, 'exam_status', 'draft', 'amendment', r.released_entry_no IS NOT NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.save_imaging_draft(uuid, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_imaging_draft(uuid, text, text, text, text, text) TO authenticated, service_role;

-- Submit the draft for verification: it becomes a report entry (never changed) by the caller, the reporting
-- professional.
CREATE OR REPLACE FUNCTION public.submit_imaging_report(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r       public.imaging_requests%ROWTYPE;
  d       public.imaging_report_drafts%ROWTYPE;
  v_by    text;
  v_entry int;
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can report this examination.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO d FROM public.imaging_report_drafts WHERE imaging_request_id = r.id FOR UPDATE;
  IF r.exam_status <> 'draft' OR NOT FOUND THEN
    RAISE EXCEPTION 'There is no report draft to submit for this examination.' USING ERRCODE = '22023';
  END IF;
  IF d.findings IS NULL OR d.impression IS NULL THEN
    RAISE EXCEPTION 'Enter the findings and the impression.' USING ERRCODE = '22023';
  END IF;
  IF r.released_entry_no IS NOT NULL AND d.reason IS NULL THEN
    RAISE EXCEPTION 'Enter the reason for amending a released report.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  SELECT coalesce(max(x.entry_no), 0) + 1 INTO v_entry FROM public.imaging_reports x WHERE x.imaging_request_id = r.id;
  INSERT INTO public.imaging_reports (imaging_request_id, patient_id, business_id, entry_no, technique, findings, impression, report_url, reason,
                                      entered_by_id, entered_by_name, entered_role)
  VALUES (r.id, r.patient_id, r.business_id, v_entry, d.technique, d.findings, d.impression, d.report_url, d.reason, auth.uid(), coalesce(v_by, ''),
          public.hospital_my_role_label(r.business_id));
  DELETE FROM public.imaging_report_drafts WHERE id = d.id;
  UPDATE public.imaging_requests SET reported_at = now(), reported_by_id = auth.uid(), reported_by_name = coalesce(v_by, ''), exam_status = 'verification'
   WHERE id = r.id;
  PERFORM public.hospital_audit(r.business_id, 'edit', 'imaging_report', r.id::text, (SELECT e.client_id FROM public.encounters e WHERE e.id = r.patient_id),
                                jsonb_build_object('op', 'submit', 'entry', v_entry, 'amended', r.released_entry_no IS NOT NULL));
  RETURN jsonb_build_object('imaging_request_id', r.id, 'entry_no', v_entry, 'exam_status', 'verification', 'amended', r.released_entry_no IS NOT NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.submit_imaging_report(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_imaging_report(uuid) TO authenticated, service_role;

-- A verifier sends a report back for changes, with what needs to change; the submitted text becomes the draft again.
CREATE OR REPLACE FUNCTION public.return_imaging_report(p_request_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r public.imaging_requests%ROWTYPE;
  e public.imaging_reports%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can return this report.' USING ERRCODE = '42501';
  END IF;
  IF NOT public.hospital_imaging_can_verify(r.business_id) THEN
    RAISE EXCEPTION 'Your role cannot verify reports at this hospital.' USING ERRCODE = '42501';
  END IF;
  IF r.exam_status <> 'verification' THEN
    RAISE EXCEPTION 'There is no report waiting for verification.' USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Say what needs to change.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO e FROM public.imaging_reports x WHERE x.imaging_request_id = r.id ORDER BY x.entry_no DESC LIMIT 1;
  INSERT INTO public.imaging_report_drafts (imaging_request_id, patient_id, business_id, technique, findings, impression, report_url, reason,
                                            author_id, author_name, author_role, updated_at)
  VALUES (r.id, r.patient_id, r.business_id, e.technique, e.findings, e.impression, e.report_url, e.reason, e.entered_by_id, e.entered_by_name,
          e.entered_role, clock_timestamp())
  ON CONFLICT (imaging_request_id) DO NOTHING;
  UPDATE public.imaging_requests SET exam_status = 'draft' WHERE id = r.id;
  PERFORM public.hospital_imaging_event(r.id, 'returned', left(btrim(p_reason), 1000));
  RETURN jsonb_build_object('imaging_request_id', r.id, 'exam_status', 'draft');
END;
$$;
REVOKE ALL ON FUNCTION public.return_imaging_report(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.return_imaging_report(uuid, text) TO authenticated, service_role;

-- Verification: an authorised imaging member (not the reporter when the hospital requires a second person) confirms
-- the submitted report, which releases it to the doctor and issues the report document.
CREATE OR REPLACE FUNCTION public.verify_imaging_report(p_request_id uuid, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r     public.imaging_requests%ROWTYPE;
  e     public.imaging_reports%ROWTYPE;
  v_by  text;
  v_doc uuid;
  v_cl  uuid;
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can verify this report.' USING ERRCODE = '42501';
  END IF;
  IF r.exam_status <> 'verification' THEN
    RAISE EXCEPTION 'There is no report waiting for verification.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.hospital_imaging_can_verify(r.business_id) THEN
    RAISE EXCEPTION 'Your role cannot verify reports at this hospital.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO e FROM public.imaging_reports x WHERE x.imaging_request_id = r.id ORDER BY x.entry_no DESC LIMIT 1;
  IF coalesce((public.hospital_imaging_lifecycle(r.business_id) ->> 'verifier_must_differ')::boolean, true)
     AND e.entered_by_id IS NOT DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Another member of imaging must verify a report you wrote.' USING ERRCODE = '42501';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  UPDATE public.imaging_requests
     SET verified_entry_no = e.entry_no, verified_by_id = auth.uid(), verified_by_name = coalesce(v_by, ''), verified_at = now(),
         verified_role = public.hospital_my_role_label(r.business_id),
         exam_status = 'released', released_at = now(), released_by_id = auth.uid(), released_by_name = coalesce(v_by, ''), released_entry_no = e.entry_no,
         result_version = result_version + 1, performed_by = coalesce(nullif(performed_by, ''), e.entered_by_name, ''),
         report = left(concat_ws(E'\n\n', CASE WHEN e.technique IS NOT NULL THEN 'Technique: ' || e.technique END,
                                 'Findings: ' || e.findings, 'Impression: ' || e.impression), 30000),
         report_url = coalesce(e.report_url, '')
   WHERE id = r.id;
  IF nullif(btrim(coalesce(p_note, '')), '') IS NOT NULL THEN
    PERFORM public.hospital_imaging_event(r.id, 'verification_note', btrim(p_note));
  END IF;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (r.patient_id, r.business_id, coalesce(v_by, ''), 'Radiology', 'Imaging',
          CASE WHEN r.result_version > 0 THEN 'Amended imaging report verified and released for the doctor.'
               ELSE 'Imaging report verified and released for the doctor.' END, 'imaging_result');
  SELECT e2.client_id INTO v_cl FROM public.encounters e2 WHERE e2.id = r.patient_id;
  PERFORM public.hospital_audit(r.business_id, 'verify', 'imaging_report', r.id::text, v_cl, jsonb_build_object('entry', e.entry_no));
  PERFORM public.hospital_audit(r.business_id, 'release', 'imaging_report', r.id::text, v_cl, jsonb_build_object('version', r.result_version + 1));
  v_doc := public.hospital_issue_report_quietly('imaging_request', r.id);
  RETURN jsonb_build_object('imaging_request_id', r.id, 'exam_status', 'released', 'status', 'completed', 'version', r.result_version + 1,
                            'issued_report_id', v_doc);
END;
$$;
REVOKE ALL ON FUNCTION public.verify_imaging_report(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_imaging_report(uuid, text) TO authenticated, service_role;

-- The earlier screen's "Save report" (carehub_20270216, same signature): record the examination as performed when
-- it is not yet (unless the hospital requires scheduling), then save and submit the report in one call. A change
-- before verification or an amendment after release needs a reason, as before.
CREATE OR REPLACE FUNCTION public.report_imaging(p_request_id uuid, p_findings text, p_impression text, p_technique text DEFAULT NULL,
                                                 p_report_url text DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r        public.imaging_requests%ROWTYPE;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_out    jsonb;
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can report this scan.' USING ERRCODE = '42501';
  END IF;
  IF r.exam_status = 'cancelled' THEN
    RAISE EXCEPTION 'This scan was cancelled.' USING ERRCODE = '22023';
  END IF;
  IF r.exam_status IN ('verification', 'released') AND v_reason IS NULL THEN
    RAISE EXCEPTION '%', CASE WHEN r.exam_status = 'released' THEN 'Enter the reason for amending a released report.'
                              ELSE 'Enter the reason for changing the report.' END USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_findings, '')), '') IS NULL OR nullif(btrim(coalesce(p_impression, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the findings and the impression.' USING ERRCODE = '22023';
  END IF;
  IF r.exam_status IN ('requested', 'scheduled') THEN
    PERFORM public.perform_imaging(r.id, NULL, NULL);
  ELSIF r.exam_status = 'verification' THEN
    DELETE FROM public.imaging_report_drafts WHERE imaging_request_id = r.id;
    UPDATE public.imaging_requests SET exam_status = 'draft' WHERE id = r.id;
    PERFORM public.hospital_imaging_event(r.id, 'changed_before_verification', v_reason);
  END IF;
  PERFORM public.save_imaging_draft(r.id, p_technique, p_findings, p_impression, v_reason, p_report_url);
  v_out := public.submit_imaging_report(r.id);
  RETURN jsonb_build_object('imaging_request_id', r.id, 'entry_no', v_out -> 'entry_no', 'status', 'reported',
                            'exam_status', 'verification', 'amended', v_out -> 'amended');
END;
$$;
REVOKE ALL ON FUNCTION public.report_imaging(uuid, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_imaging(uuid, text, text, text, text, text) TO authenticated, service_role;

-- The earlier screen's "Release" (same signature): verification, which releases.
CREATE OR REPLACE FUNCTION public.release_imaging(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RETURN public.verify_imaging_report(p_request_id, NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.release_imaging(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_imaging(uuid) TO authenticated, service_role;

-- A doctor or imaging records that an examination cannot be done (before any report is released), with the reason.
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
  IF r.released_entry_no IS NOT NULL THEN
    RAISE EXCEPTION 'A released report cannot be cancelled; amend it instead.' USING ERRCODE = '22023';
  END IF;
  IF r.exam_status IN ('released', 'cancelled') THEN
    RAISE EXCEPTION 'This scan is % and cannot be cancelled.', r.exam_status USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(coalesce(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the reason for cancelling.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  DELETE FROM public.imaging_report_drafts WHERE imaging_request_id = r.id;
  UPDATE public.imaging_requests SET exam_status = 'cancelled', cancelled_at = now(), cancelled_by_name = coalesce(v_by, ''),
                                     cancel_reason = left(btrim(p_reason), 500)
   WHERE id = r.id;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (r.patient_id, r.business_id, coalesce(v_by, ''), coalesce(nullif(public.hospital_my_role_label(r.business_id), ''), 'Staff'), 'Imaging',
          coalesce(r.scan_type, 'Scan') || ' cancelled: ' || left(btrim(p_reason), 200), 'order');
  PERFORM public.hospital_audit(r.business_id, 'edit', 'imaging_report', r.id::text,
                                (SELECT e.client_id FROM public.encounters e WHERE e.id = r.patient_id), jsonb_build_object('op', 'cancel'));
  RETURN jsonb_build_object('imaging_request_id', r.id, 'status', 'cancelled', 'exam_status', 'cancelled');
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_imaging(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_imaging(uuid, text) TO authenticated, service_role;

-- The one-step report and release (carehub_20270208). It bypassed verification; withdrawn from signed-in users (no
-- screen calls it). Kept for the service role, moving through the workflow so the trail and the document are right.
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
  v_ent int;
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can report this scan.' USING ERRCODE = '42501';
  END IF;
  IF r.exam_status NOT IN ('requested', 'scheduled', 'performed') THEN
    RAISE EXCEPTION 'This scan has already been reported.' USING ERRCODE = '23505';
  END IF;
  IF nullif(btrim(coalesce(p_report, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Enter the imaging report.' USING ERRCODE = '22023';
  END IF;
  IF v_url <> '' AND v_url !~* '^https://[^[:space:]]+$' THEN
    RAISE EXCEPTION 'Enter a link that starts with https://, or leave it empty.' USING ERRCODE = '22023';
  END IF;
  SELECT a.staff_name INTO v_by FROM public.pos_actor(r.business_id) a LIMIT 1;
  IF r.exam_status <> 'performed' THEN
    UPDATE public.imaging_requests SET performed_at = now(), performed_by_id = auth.uid(), performed_by_name = coalesce(v_by, ''), exam_status = 'performed'
     WHERE id = r.id;
  END IF;
  UPDATE public.imaging_requests SET exam_status = 'draft' WHERE id = r.id;
  SELECT coalesce(max(x.entry_no), 0) + 1 INTO v_ent FROM public.imaging_reports x WHERE x.imaging_request_id = r.id;
  INSERT INTO public.imaging_reports (imaging_request_id, patient_id, business_id, entry_no, findings, report_url, reason,
                                      entered_by_id, entered_by_name, entered_role)
  VALUES (r.id, r.patient_id, r.business_id, v_ent, left(btrim(p_report), 20000), nullif(v_url, ''), 'Recorded by the earlier Imaging screen.',
          auth.uid(), coalesce(v_by, ''), public.hospital_my_role_label(r.business_id));
  UPDATE public.imaging_requests SET reported_at = now(), reported_by_id = auth.uid(), reported_by_name = coalesce(v_by, ''), exam_status = 'verification'
   WHERE id = r.id;
  UPDATE public.imaging_requests SET report = btrim(p_report), report_url = v_url, performed_by = coalesce(v_by, ''), exam_status = 'released',
                                     verified_entry_no = v_ent, verified_by_id = auth.uid(), verified_by_name = coalesce(v_by, ''), verified_at = now(),
                                     verified_role = public.hospital_my_role_label(r.business_id),
                                     released_at = now(), released_by_id = auth.uid(), released_by_name = coalesce(v_by, ''),
                                     result_version = result_version + 1, released_entry_no = v_ent
   WHERE id = r.id;
  INSERT INTO public.patient_messages (patient_id, business_id, sender_name, sender_role, department, message, message_type)
  VALUES (r.patient_id, r.business_id, coalesce(v_by, ''), 'Radiographer', 'Imaging', 'Imaging report is ready for the doctor.', 'imaging_result');
  PERFORM public.hospital_issue_report_quietly('imaging_request', r.id);
  RETURN jsonb_build_object('imaging_request_id', r.id, 'status', 'completed');
END;
$$;
REVOKE ALL ON FUNCTION public.complete_imaging_request(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_imaging_request(uuid, text, text) TO service_role;

-- Link the examination to its images: a DICOM Study Instance UID and/or an https viewer link (imaging staff, or the
-- service role for a future PACS bridge).
CREATE OR REPLACE FUNCTION public.attach_imaging_study(p_request_id uuid, p_study_instance_uid text, p_viewer_url text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r       public.imaging_requests%ROWTYPE;
  v_uid   text := nullif(btrim(coalesce(p_study_instance_uid, '')), '');
  v_url   text := nullif(btrim(coalesce(p_viewer_url, '')), '');
  v_svc   boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') = 'service_role';
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT (v_svc OR (public.hospital_can(r.business_id, 'imaging') AND public.hospital_visit_in_scope(r.patient_id))) THEN
    RAISE EXCEPTION 'Only imaging at this hospital can link images to this examination.' USING ERRCODE = '42501';
  END IF;
  IF r.exam_status NOT IN ('performed', 'draft', 'verification', 'released') THEN
    RAISE EXCEPTION 'Link images once the examination is performed.' USING ERRCODE = '22023';
  END IF;
  IF v_uid IS NULL AND v_url IS NULL THEN
    RAISE EXCEPTION 'Enter the study UID or the viewer link.' USING ERRCODE = '22023';
  END IF;
  IF v_uid IS NOT NULL AND (v_uid !~ '^[0-9]+(\.[0-9]+)*$' OR length(v_uid) > 64) THEN
    RAISE EXCEPTION 'A study UID is digits separated by dots, up to 64 characters.' USING ERRCODE = '22023';
  END IF;
  IF v_url IS NOT NULL AND (v_url !~* '^https://[^[:space:]]+$' OR length(v_url) > 500) THEN
    RAISE EXCEPTION 'Enter a viewer link that starts with https://.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.imaging_requests SET study_instance_uid = coalesce(v_uid, study_instance_uid), viewer_url = coalesce(v_url, viewer_url) WHERE id = r.id;
  PERFORM public.hospital_imaging_event(r.id, 'study_attached', concat_ws(' · ', 'UID ' || v_uid, CASE WHEN v_url IS NOT NULL THEN 'viewer link' END),
                                        'study_attached');
  PERFORM public.hospital_audit(r.business_id, 'edit', 'imaging_request', r.id::text,
                                (SELECT e.client_id FROM public.encounters e WHERE e.id = r.patient_id), jsonb_build_object('op', 'study_attached'));
  RETURN jsonb_build_object('imaging_request_id', r.id, 'study_instance_uid', coalesce(v_uid, r.study_instance_uid), 'viewer_url', coalesce(v_url, r.viewer_url));
END;
$$;
REVOKE ALL ON FUNCTION public.attach_imaging_study(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.attach_imaging_study(uuid, text, text) TO authenticated, service_role;

-- The integration outbox, for a future RIS / worklist / PACS service (service role only): claim the oldest pending
-- events, then acknowledge them once delivered.
CREATE OR REPLACE FUNCTION public.imaging_integration_claim(p_limit int DEFAULT 100)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'business_id', x.business_id, 'imaging_request_id', x.imaging_request_id, 'event', x.event,
                                               'payload', x.payload, 'created_at', x.created_at) ORDER BY x.id), '[]'::jsonb)
    FROM (SELECT * FROM public.imaging_integration_events WHERE delivered_at IS NULL ORDER BY id
           LIMIT greatest(1, least(coalesce(p_limit, 100), 500)) FOR UPDATE SKIP LOCKED) x
$$;
CREATE OR REPLACE FUNCTION public.imaging_integration_ack(p_ids bigint[], p_note text DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  n int;
BEGIN
  UPDATE public.imaging_integration_events SET delivered_at = now(), delivery_note = left(nullif(btrim(coalesce(p_note, '')), ''), 500)
   WHERE id = ANY (coalesce(p_ids, '{}')) AND delivered_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.imaging_integration_claim(int), public.imaging_integration_ack(bigint[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.imaging_integration_claim(int), public.imaging_integration_ack(bigint[], text) TO service_role;

-- ── 7. Radiology reads ──────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.hospital_imaging_json(p_request_id uuid, p_released_only boolean DEFAULT false)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('id', r.id, 'patient_id', r.patient_id, 'scan_type', r.scan_type, 'body_part', r.body_part, 'modality', r.modality,
           'clinical_info', r.clinical_info, 'status', r.status, 'exam_status', r.exam_status, 'priority', r.priority, 'accession_no', r.accession_no,
           'requested_by', r.requested_by, 'requesting_department', r.requesting_department, 'created_at', r.created_at,
           'imaging_key', r.imaging_key, 'catalogued', r.catalogue_version_id IS NOT NULL,
           'preparation', (SELECT v.definition ->> 'preparation' FROM public.hospital_config_versions v WHERE v.id = r.catalogue_version_id),
           'scheduled_for', r.scheduled_for, 'scheduled_location', r.scheduled_location, 'schedule_note', r.schedule_note,
           'scheduled_by_name', r.scheduled_by_name, 'performed_at', r.performed_at, 'performed_by_name', r.performed_by_name,
           'reported_by_name', r.reported_by_name, 'reported_by_id', CASE WHEN p_released_only THEN NULL ELSE r.reported_by_id END, 'reported_at', r.reported_at,
           'verified_by_name', r.verified_by_name, 'verified_at', r.verified_at,
           'released_by_name', r.released_by_name, 'released_at', r.released_at,
           'study_instance_uid', r.study_instance_uid, 'viewer_url', r.viewer_url,
           'cancelled_by_name', r.cancelled_by_name, 'cancelled_at', r.cancelled_at, 'cancel_reason', r.cancel_reason, 'result_version', r.result_version,
           'pending_amendment', r.released_entry_no IS NOT NULL AND r.exam_status IN ('draft', 'verification'),
           'latest_entry_by_id', CASE WHEN p_released_only THEN NULL
                                      ELSE (SELECT x.entered_by_id FROM public.imaging_reports x WHERE x.imaging_request_id = r.id ORDER BY x.entry_no DESC LIMIT 1) END,
           'reports', (SELECT coalesce(jsonb_agg(jsonb_build_object('entry_no', x.entry_no, 'technique', x.technique, 'findings', x.findings,
                                 'impression', x.impression, 'report_url', x.report_url, 'reason', x.reason, 'by', x.entered_by_name,
                                 'role', x.entered_role, 'at', x.created_at)
                                 ORDER BY x.entry_no DESC), '[]'::jsonb) FROM public.imaging_reports x
                         WHERE x.imaging_request_id = r.id AND (NOT p_released_only OR x.entry_no <= coalesce(r.released_entry_no, 0))),
           'acknowledgements', (SELECT coalesce(jsonb_agg(jsonb_build_object('version', a.result_version, 'by', a.by_name, 'at', a.created_at, 'note', a.note)
                                  ORDER BY a.created_at), '[]'::jsonb)
                                  FROM public.result_acknowledgements a WHERE a.subject_type = 'imaging' AND a.subject_id = r.id))
    FROM public.imaging_requests r WHERE r.id = p_request_id
$$;
REVOKE ALL ON FUNCTION public.hospital_imaging_json(uuid, boolean) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hospital_imaging_worklist(p_business_id uuid, p_days int DEFAULT 2)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT CASE WHEN NOT public.hospital_can(p_business_id, 'imaging') THEN '[]'::jsonb ELSE
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'patient_id', r.patient_id, 'patient_name', e.full_name, 'reg_no', e.reg_no,
              'scan_type', r.scan_type, 'body_part', r.body_part, 'modality', r.modality, 'status', r.status, 'exam_status', r.exam_status,
              'priority', r.priority, 'accession_no', r.accession_no, 'requested_by', r.requested_by, 'created_at', r.created_at,
              'scheduled_for', r.scheduled_for, 'scheduled_location', r.scheduled_location, 'performed_at', r.performed_at,
              'catalogued', r.catalogue_version_id IS NOT NULL, 'pending_amendment', r.released_entry_no IS NOT NULL AND r.exam_status IN ('draft', 'verification'),
              'latest_entry_by_id', (SELECT x.entered_by_id FROM public.imaging_reports x WHERE x.imaging_request_id = r.id ORDER BY x.entry_no DESC LIMIT 1),
              'draft_by', (SELECT d.author_name FROM public.imaging_report_drafts d WHERE d.imaging_request_id = r.id))
              ORDER BY (r.exam_status NOT IN ('released', 'cancelled')) DESC, (r.priority = 'urgent') DESC, r.scheduled_for NULLS LAST, r.created_at), '[]'::jsonb)
       FROM public.imaging_requests r JOIN public.encounters e ON e.id = r.patient_id
      WHERE r.business_id = p_business_id AND public.hospital_visit_in_scope(r.patient_id)
        AND (r.exam_status NOT IN ('released', 'cancelled') OR r.created_at > now() - make_interval(days => greatest(0, least(coalesce(p_days, 2), 30)))))
  END
$$;
REVOKE ALL ON FUNCTION public.hospital_imaging_worklist(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_imaging_worklist(uuid, int) TO authenticated, service_role;

-- One examination for imaging (or the requesting doctor): the scan, the patient, the workflow settings, whether the
-- caller may verify, the draft (imaging only), the trail and the issued documents.
CREATE OR REPLACE FUNCTION public.hospital_imaging_detail(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r     public.imaging_requests%ROWTYPE;
  e     public.encounters%ROWTYPE;
  v_img boolean;
  v_cfg jsonb;
BEGIN
  SELECT * INTO r FROM public.imaging_requests WHERE id = p_request_id;
  IF NOT FOUND OR NOT public.hospital_can(r.business_id, 'doctor', 'imaging') OR NOT public.hospital_visit_in_scope(r.patient_id) THEN
    RAISE EXCEPTION 'You do not have access to this scan.' USING ERRCODE = '42501';
  END IF;
  v_img := public.hospital_can(r.business_id, 'imaging');
  v_cfg := public.hospital_imaging_lifecycle(r.business_id);
  SELECT * INTO e FROM public.encounters WHERE id = r.patient_id;
  PERFORM public.hospital_audit(r.business_id, 'view', 'imaging_request', r.id::text, e.client_id, '{}'::jsonb);
  RETURN jsonb_build_object(
    'scan', public.hospital_imaging_json(r.id, NOT v_img),
    'patient', jsonb_build_object('encounter_id', e.id, 'full_name', e.full_name, 'reg_no', e.reg_no, 'client_id', e.client_id),
    'lifecycle', v_cfg,
    'two_person_release', coalesce((v_cfg ->> 'verifier_must_differ')::boolean, true),
    'can_verify', public.hospital_imaging_can_verify(r.business_id),
    'me', auth.uid(),
    'draft', CASE WHEN v_img THEN (SELECT to_jsonb(d) - 'business_id' - 'patient_id' FROM public.imaging_report_drafts d WHERE d.imaging_request_id = r.id) END,
    'events', (SELECT coalesce(jsonb_agg(jsonb_build_object('event', x.event, 'from', x.from_status, 'to', x.to_status, 'note', x.note, 'by', x.by_name,
                                                            'at', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
                 FROM public.imaging_exam_events x WHERE x.imaging_request_id = r.id),
    'documents', public.hospital_issued_reports_json('imaging_request', r.id));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_imaging_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_imaging_detail(uuid) TO authenticated, service_role;

-- ── 8. Issued reports (immutable) ───────────────────────────────────────────
-- A document as issued: the rendered HTML, the template version and its definition, the clinical data used, who
-- reported and verified it, when it was released and issued, and a SHA-256 of the content (checked on insert).
-- Never changed or deleted; reading and printing return rendered_html as stored.

CREATE TABLE IF NOT EXISTS public.issued_reports (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id          uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  patient_id           uuid NOT NULL REFERENCES public.encounters(id),
  client_id            uuid,
  report_type          text NOT NULL CHECK (report_type IN ('laboratory', 'radiology')),
  subject_type         text NOT NULL CHECK (subject_type IN ('lab_request', 'imaging_request')),
  subject_id           uuid NOT NULL,
  subject_version      integer NOT NULL,
  issue_key            text NOT NULL,
  report_no            text NOT NULL,
  template_version_id  uuid NOT NULL REFERENCES public.hospital_config_versions(id),
  template_key         text NOT NULL,
  template_version     integer NOT NULL,
  template_definition  jsonb NOT NULL,
  data_snapshot        jsonb NOT NULL,
  rendered_html        text NOT NULL,
  content_hash         text NOT NULL,
  renderer_version     text NOT NULL,
  author_name          text,
  verifier_name        text,
  released_at          timestamptz,
  issued_at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  issued_by_id         uuid,
  issued_by_name       text,
  supersedes_id        uuid REFERENCES public.issued_reports(id),
  CONSTRAINT issued_reports_once UNIQUE (subject_type, subject_id, issue_key),
  CONSTRAINT issued_reports_number UNIQUE (business_id, report_no),
  CONSTRAINT issued_reports_hash CHECK (content_hash = encode(sha256(convert_to(rendered_html, 'UTF8')), 'hex'))
);
CREATE INDEX IF NOT EXISTS issued_reports_patient_idx ON public.issued_reports (patient_id);
CREATE INDEX IF NOT EXISTS issued_reports_subject_idx ON public.issued_reports (subject_type, subject_id, issued_at);
ALTER TABLE public.issued_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.issued_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.issued_reports TO service_role;
DROP TRIGGER IF EXISTS hospital_row_matches_patient ON public.issued_reports;
CREATE TRIGGER hospital_row_matches_patient BEFORE INSERT ON public.issued_reports FOR EACH ROW EXECUTE FUNCTION public.hospital_row_matches_patient();
DROP TRIGGER IF EXISTS hospital_audit_row ON public.issued_reports;
CREATE TRIGGER hospital_audit_row AFTER INSERT ON public.issued_reports FOR EACH ROW EXECUTE FUNCTION public.hospital_audit_row();
DROP TRIGGER IF EXISTS hospital_clinical_row_immutable ON public.issued_reports;
CREATE TRIGGER hospital_clinical_row_immutable BEFORE UPDATE OR DELETE ON public.issued_reports FOR EACH ROW EXECUTE FUNCTION public.hospital_clinical_row_immutable();

-- The active template for a report: the visit's unit (then each parent unit), then the business's general template,
-- then a branch's parent hospital's general template. Internal.
CREATE OR REPLACE FUNCTION public.hospital_report_template(p_business_id uuid, p_type text, p_unit_id uuid)
RETURNS public.hospital_config_versions
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v      public.hospital_config_versions;
  u      uuid := p_unit_id;
  depth  int := 0;
  v_par  uuid;
BEGIN
  WHILE u IS NOT NULL AND depth < 20 LOOP
    v := public.hospital_active_config(p_business_id, 'report_layout', 'report.' || p_type || '.unit.' || u::text);
    IF v.id IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT x.parent_id INTO u FROM public.hospital_units x WHERE x.id = u AND x.business_id = p_business_id;
    depth := depth + 1;
  END LOOP;
  v := public.hospital_active_config(p_business_id, 'report_layout', 'report.' || p_type);
  IF v.id IS NOT NULL THEN
    RETURN v;
  END IF;
  SELECT b.parent_business_id INTO v_par FROM public.businesses b WHERE b.id = p_business_id;
  IF v_par IS NOT NULL THEN
    RETURN public.hospital_active_config(v_par, 'report_layout', 'report.' || p_type);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_report_template(uuid, text, uuid) FROM PUBLIC, anon, authenticated;

-- The facility, patient and visit values every report can show. Internal.
CREATE OR REPLACE FUNCTION public.hospital_report_common_values(p_patient_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object(
      'facility.name', coalesce(b.name, ''),
      'facility.address', concat_ws(', ', nullif(btrim(to_jsonb(b) ->> 'address'), ''), nullif(btrim(to_jsonb(b) ->> 'city'), ''),
                                    nullif(btrim(to_jsonb(b) ->> 'state'), '')),
      'facility.phone', coalesce(to_jsonb(b) ->> 'phone', ''),
      'patient.full_name', coalesce(nullif(btrim(c.full_name), ''), e.full_name, ''),
      'patient.patient_id', CASE WHEN c.id IS NOT NULL THEN 'P-' || upper(left(replace(c.id::text, '-', ''), 8)) ELSE '' END,
      'patient.sex', coalesce(nullif(btrim(c.gender), ''), e.gender, ''),
      'patient.date_of_birth', coalesce(nullif(btrim(c.date_of_birth), ''), e.date_of_birth, ''),
      'patient.age', CASE WHEN sa.age_years IS NOT NULL THEN floor(sa.age_years)::int || ' years' ELSE '' END,
      'patient.phone', coalesce(nullif(btrim(c.phone), ''), e.phone, ''),
      'encounter.reg_no', coalesce(e.reg_no, ''), 'encounter.type', initcap(replace(coalesce(e.encounter_type, ''), '_', ' ')),
      'encounter.department', coalesce(e.department, ''), 'encounter.date', public.hospital_report_time(e.created_at))
    FROM public.encounters e
    JOIN public.businesses b ON b.id = e.business_id
    LEFT JOIN public.clients c ON c.id = e.client_id
    LEFT JOIN LATERAL public.hospital_patient_sex_age(e.id) sa ON true
   WHERE e.id = p_patient_id
$$;
REVOKE ALL ON FUNCTION public.hospital_report_common_values(uuid) FROM PUBLIC, anon, authenticated;

-- What a report shows, from the released results only: {report_type, business_id, patient_id, client_id, unit_id,
-- subject_version, issue_key, author, verifier, released_at, values, rows}, or NULL when nothing is released.
-- Radiology: the released entry. Laboratory: every line of the request with a released entry (an amendment waiting
-- shows the released one). Internal; the only place report data is read.
CREATE OR REPLACE FUNCTION public.hospital_report_snapshot(p_subject_type text, p_subject_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r      public.imaging_requests%ROWTYPE;
  x      public.imaging_reports%ROWTYPE;
  l      public.lab_requests%ROWTYPE;
  e      public.encounters%ROWTYPE;
  v_vals jsonb;
  v_rows jsonb;
  v_agg  record;
BEGIN
  IF p_subject_type = 'imaging_request' THEN
    SELECT * INTO r FROM public.imaging_requests WHERE id = p_subject_id;
    IF NOT FOUND OR r.released_entry_no IS NULL THEN
      RETURN NULL;
    END IF;
    SELECT * INTO x FROM public.imaging_reports WHERE imaging_request_id = r.id AND entry_no = r.released_entry_no;
    SELECT * INTO e FROM public.encounters WHERE id = r.patient_id;
    v_vals := public.hospital_report_common_values(r.patient_id) || jsonb_build_object(
      'order.requested_by', coalesce(r.requested_by, ''), 'order.requested_at', public.hospital_report_time(r.created_at),
      'order.priority', initcap(coalesce(r.priority, 'routine')), 'order.department', coalesce(r.requesting_department, ''),
      'report.version', r.result_version::text, 'report.status', CASE WHEN r.result_version > 1 THEN 'Amended' ELSE 'Final' END,
      'report.released_by', coalesce(r.released_by_name, ''), 'report.released_at', public.hospital_report_time(r.released_at),
      'report.signature', CASE WHEN r.verified_at IS NULL THEN ''
                               ELSE 'Electronically verified by ' || coalesce(nullif(r.verified_by_name, ''), 'imaging')
                                    || coalesce(' (' || nullif(r.verified_role, '') || ')', '') || ' on ' || public.hospital_report_time(r.verified_at) END,
      'exam.name', coalesce(r.scan_type, ''), 'exam.modality', coalesce(r.modality, ''), 'exam.body_region', coalesce(r.body_part, ''),
      'exam.accession_no', coalesce(r.accession_no, ''), 'exam.scheduled_for', public.hospital_report_time(r.scheduled_for),
      'exam.performed_at', public.hospital_report_time(r.performed_at), 'exam.performed_by', coalesce(r.performed_by_name, r.performed_by, ''),
      'report.reported_by', coalesce(x.entered_by_name, '') || coalesce(' (' || nullif(x.entered_role, '') || ')', ''),
      'report.reported_at', public.hospital_report_time(x.created_at),
      'report.verified_by', coalesce(r.verified_by_name, ''), 'report.verified_at', public.hospital_report_time(r.verified_at),
      'report.amendment_reason', CASE WHEN r.result_version > 1 THEN coalesce(x.reason, '') ELSE '' END,
      'exam.indication', coalesce(r.clinical_info, ''),
      'exam.preparation', concat_ws(E'\n', nullif(btrim((SELECT v.definition ->> 'preparation' FROM public.hospital_config_versions v
                                                           WHERE v.id = r.catalogue_version_id)), ''), nullif(btrim(r.schedule_note), '')),
      'report.technique', coalesce(x.technique, ''), 'report.findings', coalesce(x.findings, ''), 'report.impression', coalesce(x.impression, ''));
    RETURN jsonb_build_object('report_type', 'radiology', 'business_id', r.business_id, 'patient_id', r.patient_id, 'client_id', e.client_id,
                              'unit_id', e.unit_id, 'subject_version', r.result_version, 'issue_key', 'v' || r.result_version,
                              'author', x.entered_by_name, 'verifier', r.verified_by_name, 'released_at', r.released_at,
                              'values', v_vals, 'rows', '[]'::jsonb);
  ELSIF p_subject_type = 'lab_request' THEN
    SELECT * INTO l FROM public.lab_requests WHERE id = p_subject_id;
    IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.lab_request_id = l.id AND i.released_entry_no IS NOT NULL AND i.status <> 'cancelled') THEN
      RETURN NULL;
    END IF;
    SELECT * INTO e FROM public.encounters WHERE id = l.patient_id;
    SELECT string_agg(i.test_name, ', ' ORDER BY i.line_no) AS tests,
           string_agg(DISTINCT nullif(i.resulted_by_name, ''), ', ') AS performed,
           string_agg(DISTINCT nullif(i.validated_by_name, ''), ', ') AS validated,
           max(i.validated_at) AS validated_at,
           string_agg(DISTINCT nullif(i.released_by_name, ''), ', ') AS released,
           max(i.released_at) AS released_at,
           max(i.result_version) AS version,
           bool_or(i.result_version > 1) AS amended,
           md5(string_agg(i.id::text || ':' || i.result_version, ',' ORDER BY i.id)) AS key
      INTO v_agg
      FROM public.lab_order_items i WHERE i.lab_request_id = l.id AND i.released_entry_no IS NOT NULL AND i.status <> 'cancelled';
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'result.test', i.test_name, 'result.component', coalesce(v.label, ''),
             'result.value', coalesce(v.value_text, trim_scale(v.value_numeric)::text, ''), 'result.unit', coalesce(v.unit, ''),
             'result.range', CASE WHEN jsonb_typeof(v.range_applied -> 'low') = 'number' AND jsonb_typeof(v.range_applied -> 'high') = 'number'
                                    THEN (v.range_applied ->> 'low') || ' – ' || (v.range_applied ->> 'high')
                                  WHEN jsonb_typeof(v.range_applied -> 'low') = 'number' THEN '≥ ' || (v.range_applied ->> 'low')
                                  WHEN jsonb_typeof(v.range_applied -> 'high') = 'number' THEN '≤ ' || (v.range_applied ->> 'high') ELSE '' END,
             'result.flag', CASE v.flag WHEN 'low' THEN 'Low' WHEN 'high' THEN 'High' WHEN 'critical_low' THEN 'Critical low'
                                        WHEN 'critical_high' THEN 'Critical high' WHEN 'critical' THEN 'Critical' WHEN 'abnormal' THEN 'Abnormal' ELSE '' END,
             'result.comment', coalesce(v.comment, ''), 'flag_code', coalesce(v.flag, ''))
             ORDER BY i.line_no, v.created_at), '[]'::jsonb)
      INTO v_rows
      FROM public.lab_order_items i JOIN public.lab_result_values v ON v.item_id = i.id AND v.entry_no = i.released_entry_no
     WHERE i.lab_request_id = l.id AND i.released_entry_no IS NOT NULL AND i.status <> 'cancelled';
    v_vals := public.hospital_report_common_values(l.patient_id) || jsonb_build_object(
      'order.requested_by', coalesce(l.requested_by, ''), 'order.requested_at', public.hospital_report_time(l.created_at),
      'order.priority', initcap(coalesce(l.priority, 'routine')), 'order.department', coalesce(l.requesting_department, ''),
      'order.notes', coalesce(l.notes, ''), 'request.tests', coalesce(v_agg.tests, ''),
      'specimen.types', coalesce((SELECT string_agg(DISTINCT s.specimen_type, ', ') FROM public.lab_specimens s JOIN public.lab_order_items i ON i.specimen_id = s.id
                                   WHERE i.lab_request_id = l.id AND i.released_entry_no IS NOT NULL AND i.status <> 'cancelled'), ''),
      'specimen.accession_nos', coalesce((SELECT string_agg(DISTINCT s.accession_no, ', ') FROM public.lab_specimens s JOIN public.lab_order_items i ON i.specimen_id = s.id
                                           WHERE i.lab_request_id = l.id AND i.released_entry_no IS NOT NULL AND i.status <> 'cancelled'), ''),
      'specimen.collected_at', public.hospital_report_time((SELECT min(s.collected_at) FROM public.lab_specimens s JOIN public.lab_order_items i ON i.specimen_id = s.id
                                                            WHERE i.lab_request_id = l.id AND i.released_entry_no IS NOT NULL AND i.status <> 'cancelled')),
      'specimen.received_at', public.hospital_report_time((SELECT min(s.received_at) FROM public.lab_specimens s JOIN public.lab_order_items i ON i.specimen_id = s.id
                                                           WHERE i.lab_request_id = l.id AND i.released_entry_no IS NOT NULL AND i.status <> 'cancelled')),
      'report.performed_by', coalesce(v_agg.performed, ''), 'report.validated_by', coalesce(v_agg.validated, ''),
      'report.validated_at', public.hospital_report_time(v_agg.validated_at),
      'report.released_by', coalesce(v_agg.released, ''), 'report.released_at', public.hospital_report_time(v_agg.released_at),
      'report.version', coalesce(v_agg.version, 0)::text,
      'report.status', CASE WHEN EXISTS (SELECT 1 FROM public.lab_order_items i WHERE i.lab_request_id = l.id AND i.released_entry_no IS NULL AND i.status <> 'cancelled')
                            THEN 'Partial: ' || (SELECT count(*) FROM public.lab_order_items i WHERE i.lab_request_id = l.id AND i.released_entry_no IS NULL
                                                   AND i.status <> 'cancelled') || ' test(s) still pending'
                            WHEN v_agg.amended THEN 'Amended' ELSE 'Final' END,
      'report.signature', CASE WHEN v_agg.validated IS NULL THEN '' ELSE 'Validated by ' || v_agg.validated || ' on ' || public.hospital_report_time(v_agg.validated_at) END,
      'report.comments', coalesce((SELECT string_agg(i.test_name || ': ' || en.comment, E'\n' ORDER BY i.line_no)
                                     FROM public.lab_order_items i JOIN public.lab_result_entries en ON en.item_id = i.id AND en.entry_no = i.released_entry_no
                                    WHERE i.lab_request_id = l.id AND i.status <> 'cancelled' AND nullif(btrim(en.comment), '') IS NOT NULL), ''));
    RETURN jsonb_build_object('report_type', 'laboratory', 'business_id', l.business_id, 'patient_id', l.patient_id, 'client_id', e.client_id,
                              'unit_id', e.unit_id, 'subject_version', coalesce(v_agg.version, 0), 'issue_key', v_agg.key,
                              'author', v_agg.performed, 'verifier', v_agg.validated, 'released_at', v_agg.released_at,
                              'values', v_vals, 'rows', v_rows);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_report_snapshot(text, uuid) FROM PUBLIC, anon, authenticated;

-- Issue the document for a subject's released results with the active template, once per released content. Returns
-- the document (existing or new), or NULL when nothing is released or no template is active. Internal.
CREATE OR REPLACE FUNCTION public.hospital_issue_report(p_subject_type text, p_subject_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  s       jsonb;
  t       public.hospital_config_versions;
  v_id    uuid;
  v_prev  uuid;
  v_no    text;
  v_at    timestamptz;
  v_data  jsonb;
  v_html  text;
  v_by    text;
  v_biz   uuid;
  i       int := 0;
BEGIN
  IF p_subject_type = 'imaging_request' THEN
    PERFORM 1 FROM public.imaging_requests WHERE id = p_subject_id FOR UPDATE;
  ELSIF p_subject_type = 'lab_request' THEN
    PERFORM 1 FROM public.lab_requests WHERE id = p_subject_id FOR UPDATE;
  ELSE
    RAISE EXCEPTION 'Unknown report subject.' USING ERRCODE = '22023';
  END IF;
  s := public.hospital_report_snapshot(p_subject_type, p_subject_id);
  IF s IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT x.id INTO v_id FROM public.issued_reports x WHERE x.subject_type = p_subject_type AND x.subject_id = p_subject_id AND x.issue_key = s ->> 'issue_key';
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;
  v_biz := (s ->> 'business_id')::uuid;
  t := public.hospital_report_template(v_biz, s ->> 'report_type', (s ->> 'unit_id')::uuid);
  IF t.id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT x.id INTO v_prev FROM public.issued_reports x WHERE x.subject_type = p_subject_type AND x.subject_id = p_subject_id
   ORDER BY x.issued_at DESC, x.id DESC LIMIT 1;
  IF auth.uid() IS NOT NULL THEN
    SELECT a.staff_name INTO v_by FROM public.pos_actor(v_biz) a LIMIT 1;
  END IF;
  LOOP
    i := i + 1;
    v_no := CASE WHEN s ->> 'report_type' = 'laboratory' THEN 'LAB' ELSE 'RAD' END || '-' || to_char(now() AT TIME ZONE 'Africa/Lagos', 'YYMMDD')
            || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 6));
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.issued_reports x WHERE x.business_id = v_biz AND x.report_no = v_no) OR i >= 5;
  END LOOP;
  v_at := clock_timestamp();
  v_data := jsonb_build_object('values', (s -> 'values') || jsonb_build_object('report.number', v_no, 'report.issued_at', public.hospital_report_time(v_at)),
                               'rows', s -> 'rows');
  v_html := public.hospital_render_report(t.definition, v_data);
  INSERT INTO public.issued_reports (business_id, patient_id, client_id, report_type, subject_type, subject_id, subject_version, issue_key, report_no,
                                     template_version_id, template_key, template_version, template_definition, data_snapshot, rendered_html,
                                     content_hash, renderer_version, author_name, verifier_name, released_at, issued_at, issued_by_id, issued_by_name,
                                     supersedes_id)
  VALUES (v_biz, (s ->> 'patient_id')::uuid, (s ->> 'client_id')::uuid, s ->> 'report_type', p_subject_type, p_subject_id, (s ->> 'subject_version')::int,
          s ->> 'issue_key', v_no, t.id, t.config_key, t.version, t.definition, v_data, v_html, encode(sha256(convert_to(v_html, 'UTF8')), 'hex'), '1',
          s ->> 'author', s ->> 'verifier', (s ->> 'released_at')::timestamptz, v_at, auth.uid(), coalesce(v_by, 'CareHub'), v_prev)
  RETURNING id INTO v_id;
  PERFORM public.hospital_audit(v_biz, 'generate', 'issued_report', v_id::text, (s ->> 'client_id')::uuid,
    jsonb_build_object('report_no', v_no, 'report_type', s ->> 'report_type', 'subject_type', p_subject_type, 'template_key', t.config_key,
                       'template_version', t.version, 'supersedes', v_prev));
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_issue_report(text, uuid) FROM PUBLIC, anon, authenticated;

-- Issuing inside a release never stops the release: a failure is audited (generate, failed) and the result is still
-- released; the document can be issued later from the report screen. Internal.
CREATE OR REPLACE FUNCTION public.hospital_issue_report_quietly(p_subject_type text, p_subject_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_biz uuid;
BEGIN
  BEGIN
    RETURN public.hospital_issue_report(p_subject_type, p_subject_id);
  EXCEPTION WHEN others THEN
    v_biz := CASE WHEN p_subject_type = 'imaging_request' THEN (SELECT business_id FROM public.imaging_requests WHERE id = p_subject_id)
                  ELSE (SELECT business_id FROM public.lab_requests WHERE id = p_subject_id) END;
    IF v_biz IS NOT NULL THEN
      PERFORM public.hospital_audit(v_biz, 'generate', p_subject_type, p_subject_id::text, NULL, jsonb_build_object('failed', true, 'sqlstate', SQLSTATE));
    END IF;
    RETURN NULL;
  END;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_issue_report_quietly(text, uuid) FROM PUBLIC, anon, authenticated;

-- Who may read a subject's documents: the department that produced them, or a doctor; within the visit scope. Internal.
CREATE OR REPLACE FUNCTION public.hospital_can_read_report(p_business_id uuid, p_report_type text, p_patient_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT CASE p_report_type WHEN 'laboratory' THEN public.hospital_can(p_business_id, 'lab', 'doctor')
                            WHEN 'radiology' THEN public.hospital_can(p_business_id, 'imaging', 'doctor') ELSE false END
     AND public.hospital_visit_in_scope(p_patient_id)
$$;
REVOKE ALL ON FUNCTION public.hospital_can_read_report(uuid, text, uuid) FROM PUBLIC, anon, authenticated;

-- A subject's documents, newest first, without their content. Internal (the caller has checked access).
CREATE OR REPLACE FUNCTION public.hospital_issued_reports_json(p_subject_type text, p_subject_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'report_no', x.report_no, 'report_type', x.report_type, 'subject_type', x.subject_type,
           'subject_id', x.subject_id, 'subject_version', x.subject_version, 'template_key', x.template_key, 'template_version', x.template_version,
           'issued_at', x.issued_at, 'issued_by_name', x.issued_by_name, 'author_name', x.author_name, 'verifier_name', x.verifier_name,
           'released_at', x.released_at, 'supersedes_id', x.supersedes_id, 'content_hash', x.content_hash,
           'superseded', EXISTS (SELECT 1 FROM public.issued_reports y WHERE y.supersedes_id = x.id))
           ORDER BY x.issued_at DESC, x.id DESC), '[]'::jsonb)
    FROM public.issued_reports x WHERE x.subject_type = p_subject_type AND x.subject_id = p_subject_id
$$;
REVOKE ALL ON FUNCTION public.hospital_issued_reports_json(text, uuid) FROM PUBLIC, anon, authenticated;

-- Issue the document by hand (released results issued before a template was active): the department that produced
-- the results.
CREATE OR REPLACE FUNCTION public.issue_clinical_report(p_subject_type text, p_subject_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_biz  uuid;
  v_pt   uuid;
  v_had  uuid;
  v_id   uuid;
  s      jsonb;
BEGIN
  IF p_subject_type = 'imaging_request' THEN
    SELECT business_id, patient_id INTO v_biz, v_pt FROM public.imaging_requests WHERE id = p_subject_id;
  ELSIF p_subject_type = 'lab_request' THEN
    SELECT business_id, patient_id INTO v_biz, v_pt FROM public.lab_requests WHERE id = p_subject_id;
  END IF;
  IF v_biz IS NULL OR NOT public.hospital_can(v_biz, CASE WHEN p_subject_type = 'lab_request' THEN 'lab' ELSE 'imaging' END)
     OR NOT public.hospital_visit_in_scope(v_pt) THEN
    RAISE EXCEPTION 'Only the department that produced these results can issue their report.' USING ERRCODE = '42501';
  END IF;
  s := public.hospital_report_snapshot(p_subject_type, p_subject_id);
  IF s IS NULL THEN
    RAISE EXCEPTION 'Nothing has been released yet to issue a report for.' USING ERRCODE = '22023';
  END IF;
  SELECT x.id INTO v_had FROM public.issued_reports x WHERE x.subject_type = p_subject_type AND x.subject_id = p_subject_id AND x.issue_key = s ->> 'issue_key';
  v_id := public.hospital_issue_report(p_subject_type, p_subject_id);
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'There is no active % report template. Ask an administrator to activate one in Hospital Setup.', s ->> 'report_type' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('issued_report_id', v_id, 'report_no', (SELECT report_no FROM public.issued_reports WHERE id = v_id), 'new', v_had IS NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.issue_clinical_report(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_clinical_report(text, uuid) TO authenticated, service_role;

-- The documents of a visit (p_patient_id) or of a patient across visits (p_client_id) that the caller may read,
-- without their content.
CREATE OR REPLACE FUNCTION public.hospital_issued_reports(p_patient_id uuid DEFAULT NULL, p_client_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_biz uuid;
BEGIN
  IF p_patient_id IS NOT NULL THEN
    SELECT business_id INTO v_biz FROM public.encounters WHERE id = p_patient_id;
  ELSE
    SELECT business_id INTO v_biz FROM public.clients WHERE id = p_client_id;
  END IF;
  IF v_biz IS NULL OR NOT public.hospital_can(v_biz, 'doctor', 'lab', 'imaging') THEN
    RAISE EXCEPTION 'You do not have access to these reports.' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'report_no', x.report_no, 'report_type', x.report_type, 'subject_type', x.subject_type,
            'subject_id', x.subject_id, 'subject_version', x.subject_version, 'template_key', x.template_key, 'template_version', x.template_version,
            'issued_at', x.issued_at, 'issued_by_name', x.issued_by_name, 'author_name', x.author_name, 'verifier_name', x.verifier_name,
            'released_at', x.released_at, 'encounter_id', x.patient_id, 'reg_no', e.reg_no, 'supersedes_id', x.supersedes_id,
            'superseded', EXISTS (SELECT 1 FROM public.issued_reports y WHERE y.supersedes_id = x.id),
            'title', x.template_definition ->> 'title')
            ORDER BY x.issued_at DESC, x.id DESC), '[]'::jsonb)
            FROM public.issued_reports x JOIN public.encounters e ON e.id = x.patient_id
           WHERE x.business_id = v_biz
             AND ((p_patient_id IS NOT NULL AND x.patient_id = p_patient_id) OR (p_patient_id IS NULL AND x.client_id = p_client_id))
             AND public.hospital_can_read_report(x.business_id, x.report_type, x.patient_id));
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_issued_reports(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_issued_reports(uuid, uuid) TO authenticated, service_role;

-- One document as issued (secure retrieval): the stored HTML, never regenerated. Audited as a view.
CREATE OR REPLACE FUNCTION public.hospital_issued_report(p_report_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  x public.issued_reports%ROWTYPE;
BEGIN
  SELECT * INTO x FROM public.issued_reports WHERE id = p_report_id;
  IF NOT FOUND OR NOT public.hospital_can_read_report(x.business_id, x.report_type, x.patient_id) THEN
    RAISE EXCEPTION 'You do not have access to this report.' USING ERRCODE = '42501';
  END IF;
  PERFORM public.hospital_audit(x.business_id, 'view', 'issued_report', x.id::text, x.client_id, jsonb_build_object('report_no', x.report_no));
  RETURN jsonb_build_object('id', x.id, 'report_no', x.report_no, 'report_type', x.report_type, 'subject_type', x.subject_type, 'subject_id', x.subject_id,
    'subject_version', x.subject_version, 'template_key', x.template_key, 'template_version', x.template_version, 'issued_at', x.issued_at,
    'issued_by_name', x.issued_by_name, 'author_name', x.author_name, 'verifier_name', x.verifier_name, 'released_at', x.released_at,
    'content_hash', x.content_hash, 'renderer_version', x.renderer_version, 'supersedes_id', x.supersedes_id,
    'superseded_by', (SELECT y.id FROM public.issued_reports y WHERE y.supersedes_id = x.id LIMIT 1),
    'title', x.template_definition ->> 'title', 'html', x.rendered_html);
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_issued_report(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_issued_report(uuid) TO authenticated, service_role;

-- Before printing (or saving as PDF): the stored HTML, and the print recorded as "print" the first time and
-- "reprint" after. A reprint is the stored document, byte for byte.
CREATE OR REPLACE FUNCTION public.record_report_print(p_report_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  x     public.issued_reports%ROWTYPE;
  n     int;
  v_ev  text;
BEGIN
  SELECT * INTO x FROM public.issued_reports WHERE id = p_report_id;
  IF NOT FOUND OR NOT public.hospital_can_read_report(x.business_id, x.report_type, x.patient_id) THEN
    RAISE EXCEPTION 'You do not have access to this report.' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('report_print/' || x.id::text));
  SELECT count(*) INTO n FROM public.hospital_audit_events a
   WHERE a.business_id = x.business_id AND a.subject_type = 'issued_report' AND a.subject_id = x.id::text AND a.event IN ('print', 'reprint');
  v_ev := CASE WHEN n = 0 THEN 'print' ELSE 'reprint' END;
  PERFORM public.hospital_audit(x.business_id, v_ev, 'issued_report', x.id::text, x.client_id, jsonb_build_object('report_no', x.report_no, 'print_no', n + 1));
  RETURN jsonb_build_object('id', x.id, 'report_no', x.report_no, 'event', v_ev, 'print_no', n + 1, 'content_hash', x.content_hash, 'html', x.rendered_html);
END;
$$;
REVOKE ALL ON FUNCTION public.record_report_print(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_report_print(uuid) TO authenticated, service_role;

-- Preview a definition (saved or being edited) with sample data, for the hospital's configurers: what is wrong with it
-- (NULL when it can be submitted) and how it prints. Never reads a patient and stores nothing.
CREATE OR REPLACE FUNCTION public.preview_report_template(p_business_id uuid, p_config_key text, p_definition jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_problem text;
  v_html    text;
  v_type    text := substring(coalesce(p_config_key, '') FROM '^report\.(laboratory|radiology)');
BEGIN
  IF NOT public.hospital_can_configure(p_business_id) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can preview report templates.' USING ERRCODE = '42501';
  END IF;
  v_problem := public.hospital_report_layout_problem(p_config_key, p_definition);
  IF v_type IS NOT NULL AND jsonb_typeof(p_definition) = 'object' AND length(p_definition::text) <= 400000 THEN
    BEGIN
      v_html := public.hospital_render_report(p_definition || jsonb_build_object('report_type', v_type), public.hospital_report_sample(v_type));
    EXCEPTION WHEN others THEN
      v_html := NULL;
    END;
  END IF;
  RETURN jsonb_build_object('problem', v_problem, 'html', v_html, 'fields', public.hospital_report_fields(v_type));
END;
$$;
REVOKE ALL ON FUNCTION public.preview_report_template(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_report_template(uuid, text, jsonb) TO authenticated, service_role;

-- The hospital's report template versions for Hospital Setup (configurers only), each with whether the caller wrote,
-- changed or submitted it (then someone else must approve it).
CREATE OR REPLACE FUNCTION public.hospital_report_templates(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT public.hospital_can_configure(p_business_id) THEN
    RAISE EXCEPTION 'Only the owner or a hospital administrator can see report templates.' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'config_key', v.config_key, 'version', v.version, 'status', v.status,
            'definition', v.definition, 'change_note', v.change_note, 'created_by_name', v.created_by_name, 'created_at', v.created_at,
            'submitted_by_name', v.submitted_by_name, 'submitted_at', v.submitted_at, 'review_note', v.review_note,
            'approved_by_name', v.approved_by_name, 'approved_at', v.approved_at, 'activated_at', v.activated_at, 'retired_at', v.retired_at,
            'mine', auth.uid() = ANY (v.authors) OR v.submitted_by IS NOT DISTINCT FROM auth.uid())
            ORDER BY v.config_key, v.version DESC), '[]'::jsonb)
            FROM public.hospital_config_versions v WHERE v.business_id = p_business_id AND v.config_type = 'report_layout');
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_report_templates(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hospital_report_templates(uuid) TO authenticated, service_role;

-- ── 9. Laboratory: issue the report when results are released (carehub_20270216 + the document) ──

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
    PERFORM public.hospital_issue_report_quietly('lab_request', r);
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.hospital_after_lab_release(uuid[]) FROM PUBLIC, anon, authenticated;
