-- ─────────────────────────────────────────────────────────────────────────────
-- ADR: the fields of NAFDAC's e-Reporting form that a report could not hold. 2026-12-31.
-- Docs: docs/carehub/NAFDAC_EREPORTING.md
-- Status: APPLIED to production 2027-01-01 with the owner's approval. Tested on PGlite (apps/carefind/src/test/adr/nafdacFormFields.db.test.js).
-- Apply after carehub_20270454_adr_evidence_private, once the apps that write these columns are live.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHAT
-- 1. adr_reports: age unit, pregnant, lactating, country where the reaction started, additional comments (apart from the
--    narrative), given and family name of the reporter, and whether the reporter wants an e-mail receipt.
-- 2. adr_report_reactions: end date, what the other medically important condition was, and duration as a number and a unit. The older free-text duration stays.
-- 3. adr_report_products and adr_report_concomitant_meds: duration as a number and a unit, and what was done with that
--    medicine. Other medicines also get what a suspected one has: generic name, producer, batch, expiry, frequency, route, reason.
--    "Probably causing the reaction" is which of the two tables a medicine is in, as before: a suspected medicine is routed
--    to its company, another medicine never is. A flag in one table would have let a company be told of a medicine nobody
--    suspects.
-- 4. The completeness gate: a date of birth, or an age with its unit. An age group alone is no longer enough for a new
--    submission. No range is put on the age.
-- 5. Duplicate suggestions compare two ages only when their units agree.
--
-- SECURITY
-- * A routed company never sees the reporter: the two new name columns are left out of get_adr_case_history for it and
--   masked in adr_pv_case_view, like reporter_name.
-- * adr_pv_case_view runs with its owner's rights and was meant to be read only, but Supabase's default privileges had also
--   given signed-in users INSERT, UPDATE and DELETE on it. Those are taken back: a routed company could otherwise write to
--   a case through the view. Nothing in either app writes to it.
-- * Submitted reports stay fixed: adr_guard_report_content and adr_guard_child_content compare whole rows, so the new
--   columns are covered. start_adr_follow_up copies whole rows, so a follow-up carries them.
--
-- EXISTING DATA: none is changed. An age saved before this has no unit, and is not assumed to be in years: the NAFDAC
-- mapping asks a person to confirm it.
--
-- ROLLBACK
--   Re-create adr_icsr_missing (carehub_20261104), adr_duplicate_matches (carehub_20270453), get_adr_case_history
--   (carehub_20270452) and adr_pv_case_view (DROP, then carehub_20261105) from their files. The columns are nullable and may stay.
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF to_regprocedure('public.adr_duplicate_matches(uuid[],uuid[])') IS NULL OR to_regprocedure('public.get_adr_case_history(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Apply the ADR migrations up to carehub_20270453 first';
  END IF;
END $$;

-- ── 1. Columns ──────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.adr_reports
  ADD COLUMN IF NOT EXISTS patient_age_unit text CHECK (patient_age_unit IN ('year','month','week','day','hour')),
  ADD COLUMN IF NOT EXISTS patient_pregnant boolean,   -- null = not answered
  ADD COLUMN IF NOT EXISTS patient_lactating boolean,
  ADD COLUMN IF NOT EXISTS reaction_country text CHECK (reaction_country ~ '^[A-Z]{2}$'), -- ISO 3166-1 alpha-2
  ADD COLUMN IF NOT EXISTS additional_comments text CHECK (length(additional_comments) <= 10000),
  ADD COLUMN IF NOT EXISTS reporter_given_name text CHECK (length(reporter_given_name) <= 120),
  ADD COLUMN IF NOT EXISTS reporter_family_name text CHECK (length(reporter_family_name) <= 120),
  ADD COLUMN IF NOT EXISTS reporter_email_receipt boolean;
COMMENT ON COLUMN public.adr_reports.patient_age_unit IS 'Unit of patient_age. Null on reports made before 2027: do not assume years.';

ALTER TABLE public.adr_report_reactions
  ADD COLUMN IF NOT EXISTS end_date date,
  ADD COLUMN IF NOT EXISTS seriousness_other_detail text CHECK (length(seriousness_other_detail) <= 500),
  ADD COLUMN IF NOT EXISTS duration_value numeric CHECK (duration_value >= 0),
  ADD COLUMN IF NOT EXISTS duration_unit text CHECK (duration_unit IN ('year','month','week','day','hour','minute'));

ALTER TABLE public.adr_report_products
  ADD COLUMN IF NOT EXISTS duration_value numeric CHECK (duration_value >= 0),
  ADD COLUMN IF NOT EXISTS duration_unit text CHECK (duration_unit IN ('year','month','week','day','hour','minute')),
  ADD COLUMN IF NOT EXISTS action_taken text CHECK (action_taken IN ('stopped','dose_reduced','dose_increased','dose_not_changed','unknown','not_applicable'));

ALTER TABLE public.adr_report_concomitant_meds
  ADD COLUMN IF NOT EXISTS product_generic_name text CHECK (length(product_generic_name) <= 300),
  ADD COLUMN IF NOT EXISTS manufacturer text CHECK (length(manufacturer) <= 300),
  ADD COLUMN IF NOT EXISTS batch_lot_number text CHECK (length(batch_lot_number) <= 120),
  ADD COLUMN IF NOT EXISTS expiry_date date,
  ADD COLUMN IF NOT EXISTS frequency text CHECK (length(frequency) <= 120),
  ADD COLUMN IF NOT EXISTS route text CHECK (length(route) <= 120),
  ADD COLUMN IF NOT EXISTS indication text CHECK (length(indication) <= 500),
  ADD COLUMN IF NOT EXISTS duration_value numeric CHECK (duration_value >= 0),
  ADD COLUMN IF NOT EXISTS duration_unit text CHECK (duration_unit IN ('year','month','week','day','hour','minute')),
  ADD COLUMN IF NOT EXISTS action_taken text CHECK (action_taken IN ('stopped','dose_reduced','dose_increased','dose_not_changed','unknown','not_applicable'));

-- ── 2. Functions that change by a line or two ───────────────────────────────────────────────────────────────────
-- Each is patched where it stands and the patch must match exactly once, so a body that is not the one this was written
-- against stops the migration instead of being overwritten.
CREATE FUNCTION pg_temp.adr_patch(p_fn regprocedure, p_old text, p_new text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_def text := replace(pg_get_functiondef(p_fn), E'\r', '');
BEGIN
  IF (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old) <> 1 THEN
    RAISE EXCEPTION '% is not the version this migration expects', p_fn;
  END IF;
  EXECUTE replace(v_def, p_old, p_new);
END $$;

SELECT pg_temp.adr_patch('public.adr_icsr_missing(uuid)',
  $o$  IF v_report.patient_age IS NULL AND v_report.patient_dob IS NULL
     AND coalesce(v_report.patient_age_group, '') = '' THEN
    v_m := array_append(v_m, 'Patient age or DOB or age group');
    v_f := v_f || jsonb_build_object('id', 'patient_age', 'label', 'Patient age or DOB or age group');
  END IF;$o$,
  $n$  IF v_report.patient_age IS NULL AND v_report.patient_dob IS NULL THEN
    v_m := array_append(v_m, 'Patient age or date of birth');
    v_f := v_f || jsonb_build_object('id', 'patient_age', 'label', 'Patient age or date of birth');
  END IF;

  IF v_report.patient_age IS NOT NULL AND v_report.patient_age_unit IS NULL THEN
    v_m := array_append(v_m, 'Age unit');
    v_f := v_f || jsonb_build_object('id', 'patient_age_unit', 'label', 'Age unit');
  END IF;$n$);

SELECT pg_temp.adr_patch('public.adr_duplicate_matches(uuid[],uuid[])',
  $o$ra.patient_age = rb.patient_age AND ra.patient_gender$o$,
  $n$ra.patient_age = rb.patient_age AND ra.patient_age_unit IS NOT DISTINCT FROM rb.patient_age_unit AND ra.patient_gender$n$);
SELECT pg_temp.adr_patch('public.adr_duplicate_matches(uuid[],uuid[])',
  $o$coalesce(abs(ra.patient_age - rb.patient_age) > 2, false)$o$,
  $n$coalesce(abs(ra.patient_age - rb.patient_age) > 2 AND ra.patient_age_unit IS NOT DISTINCT FROM rb.patient_age_unit, false)$n$);

SELECT pg_temp.adr_patch('public.get_adr_case_history(uuid)',
  $o$ARRAY['reporter_name',$o$, $n$ARRAY['reporter_name','reporter_given_name','reporter_family_name',$n$);
DROP FUNCTION pg_temp.adr_patch(regprocedure, text, text);

-- ── 3. What a routed company reads ──────────────────────────────────────────────────────────────────────────────
-- The view as it stands, with the new columns after the old ones (the only place CREATE OR REPLACE accepts them).
DO $$
DECLARE
  v_def text := rtrim(replace(pg_get_viewdef('public.adr_pv_case_view'::regclass), E'\r', ''), E'; \n');
  v_at integer := position(E'\n   FROM adr_reports r' IN v_def);
BEGIN
  IF position('patient_age_unit' IN v_def) > 0 THEN RETURN; END IF;
  IF v_at = 0 THEN RAISE EXCEPTION 'adr_pv_case_view is not the version this migration expects'; END IF;
  EXECUTE 'CREATE OR REPLACE VIEW public.adr_pv_case_view AS ' || substr(v_def, 1, v_at - 1) || $v$,
    patient_age_unit, patient_pregnant, patient_lactating, reaction_country, additional_comments,
    CASE WHEN is_platform_admin() OR can_access_adr_report(report_id) THEN reporter_given_name ELSE NULL::text END AS reporter_given_name,
    CASE WHEN is_platform_admin() OR can_access_adr_report(report_id) THEN reporter_family_name ELSE NULL::text END AS reporter_family_name$v$
    || substr(v_def, v_at);
END $$;
REVOKE ALL ON public.adr_pv_case_view FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.adr_pv_case_view TO authenticated;

-- ── VERIFY ──────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF has_table_privilege('authenticated', 'public.adr_pv_case_view', 'UPDATE') OR has_table_privilege('authenticated', 'public.adr_pv_case_view', 'DELETE')
     OR has_table_privilege('anon', 'public.adr_pv_case_view', 'SELECT') OR NOT has_table_privilege('authenticated', 'public.adr_pv_case_view', 'SELECT') THEN
    RAISE EXCEPTION 'adr_pv_case_view grants are wrong';
  END IF;
  IF has_function_privilege('authenticated', 'public.adr_duplicate_matches(uuid[],uuid[])', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_adr_case_history(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'function grants changed';
  END IF;
END $$;
