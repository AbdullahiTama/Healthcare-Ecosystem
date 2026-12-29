-- ─────────────────────────────────────────────────────────────────────────────
-- ADR: CareHub evidence files become private. 2026-12-29.
-- Docs: docs/carehub/NAFDAC_UMC_PHARMACOVIGILANCE_INTEGRATION.md ("Evidence files")
-- Status: APPLIED 2026-12-29 at the owner's request. Live function bodies md5-match this file; access probed. Tested on PGlite (apps/carefind/src/test/adr/evidencePrivate.db.test.js).
-- Apply after carehub_20270453_adr_pv_review, and only once the CareHub version that signs its links is live: the older
-- one shows the stored public address, which stops working here.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM
-- * The adr-evidence bucket was public: anyone with an address could open a photo of a patient's reaction, and anyone at
--   all, signed out included, could list every file. Any signed-in user could add files anywhere in it.
--
-- WHAT
-- 1. The bucket is private. Files are opened through links that expire, which the app asks for with the user's session.
-- 2. can_read_adr_evidence: the people who may open the report may open its files: the reporting side, platform admins, and
--    a company the case was sent to, once it is submitted.
-- 3. can_add_adr_evidence: only somebody who may open the report, only while it can be edited, only in its own folder.
--    New files are named reports/<report id>/<file>, so the name alone says which report decides.
--
-- EXISTING DATA: no row and no file is changed. Files added before this have no report in their name
--   (adr-evidence/<file>, adr-hospital/<file>): they are read by whoever may open a report that names them. The stored
--   value is the old public address or a bare name; both are understood. A file no report names can be read by nobody.
--
-- ROLLBACK (makes every file public again)
--   UPDATE storage.buckets SET public = true WHERE id = 'adr-evidence';
--   DROP POLICY IF EXISTS "adr-evidence report read" ON storage.objects;
--   DROP POLICY IF EXISTS "adr-evidence report insert" ON storage.objects;
--   CREATE POLICY "adr-evidence public read" ON storage.objects FOR SELECT TO public USING (bucket_id = 'adr-evidence');
--   CREATE POLICY "adr-evidence authenticated insert" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'adr-evidence');
--   DROP FUNCTION IF EXISTS public.can_read_adr_evidence(text), public.can_add_adr_evidence(text),
--     public.adr_evidence_report_id(text), public.adr_evidence_object(text);
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'adr-evidence') THEN RAISE EXCEPTION 'the adr-evidence bucket is missing'; END IF;
  IF to_regprocedure('public.can_access_adr_report(uuid)') IS NULL OR to_regprocedure('public.can_access_adr_routed_report(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Apply the ADR migrations up to carehub_20270453 first';
  END IF;
END $$;

-- The report a file belongs to, from its name; null for a file added before this.
CREATE OR REPLACE FUNCTION public.adr_evidence_report_id(p_name text)
RETURNS uuid LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT substring(p_name FROM '^reports/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[A-Za-z0-9._-]+$')::uuid
$$;

-- The name of the file a report's stored value means: a bare name, or what follows the bucket in an old public address.
CREATE OR REPLACE FUNCTION public.adr_evidence_object(p_value text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT replace(regexp_replace(p_value, '^https?://[^/]+/storage/v1/object/public/adr-evidence/', ''), '%2F', '/')
$$;

CREATE OR REPLACE FUNCTION public.can_read_adr_evidence(p_name text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_report uuid := public.adr_evidence_report_id(p_name);
BEGIN
  IF auth.uid() IS NULL OR p_name IS NULL THEN RETURN false; END IF;
  RETURN EXISTS (
    SELECT 1 FROM adr_reports r
     WHERE (r.report_id = v_report
            OR (v_report IS NULL AND p_name ~ '^adr-(evidence|hospital)/' AND (
                  p_name IN (public.adr_evidence_object(r.lab_attachment_url), public.adr_evidence_object(r.discharge_summary_attachment_url))
                  OR EXISTS (SELECT 1 FROM adr_report_evidence_photos p WHERE p.report_id = r.report_id AND public.adr_evidence_object(p.evidence_photo_file) = p_name))))
       AND (public.can_access_adr_report(r.report_id) OR (r.status <> 'draft' AND public.can_access_adr_routed_report(r.report_id))));
END $$;

CREATE OR REPLACE FUNCTION public.can_add_adr_evidence(p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM adr_reports r WHERE r.report_id = public.adr_evidence_report_id(p_name)
       AND r.status NOT IN ('submitted','exported') AND r.gate_validated_at IS NULL AND public.can_access_adr_report(r.report_id))
$$;
REVOKE ALL ON FUNCTION public.adr_evidence_report_id(text), public.adr_evidence_object(text), public.can_read_adr_evidence(text),
  public.can_add_adr_evidence(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_read_adr_evidence(text), public.can_add_adr_evidence(text) TO authenticated;

DROP POLICY IF EXISTS "adr-evidence public read" ON storage.objects;
DROP POLICY IF EXISTS "adr-evidence authenticated insert" ON storage.objects;
DROP POLICY IF EXISTS "adr-evidence report read" ON storage.objects;
DROP POLICY IF EXISTS "adr-evidence report insert" ON storage.objects;
-- CASE, so that the check runs for this bucket only.
CREATE POLICY "adr-evidence report read" ON storage.objects FOR SELECT TO authenticated
  USING (CASE WHEN bucket_id = 'adr-evidence' THEN public.can_read_adr_evidence(name) ELSE false END);
CREATE POLICY "adr-evidence report insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (CASE WHEN bucket_id = 'adr-evidence' THEN public.can_add_adr_evidence(name) ELSE false END);

UPDATE storage.buckets SET public = false WHERE id = 'adr-evidence';

-- ── VERIFY ──────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF (SELECT public FROM storage.buckets WHERE id = 'adr-evidence') THEN RAISE EXCEPTION 'adr-evidence is still public'; END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND coalesce(qual, '') || coalesce(with_check, '') LIKE '%adr-evidence%') <> 2 THEN
    RAISE EXCEPTION 'another policy still opens adr-evidence';
  END IF;
  IF has_function_privilege('anon', 'public.can_read_adr_evidence(text)', 'EXECUTE') THEN RAISE EXCEPTION 'evidence grants are wrong'; END IF;
END $$;
