-- ============================================================================
-- Hospital Model Phase 2: remove the compatibility view `patients`
--
-- STATUS: NOT APPLIED. Apply only after the app that reads `encounters` is
--   deployed (docs/architecture/Hospital-Phase-2-Encounter.md, release steps).
--
-- carehub_20270209_hospital_encounters renamed `patients` to `encounters` and
-- left a read-only view of the old name for the app deployed at the time. Once
-- the new app is live nothing reads it.
--
-- PRE-CHECK: the deployed CareHub build reads `encounters` (the commit that
-- added this file, or later, is in production).
--
-- SECURITY IMPLICATIONS: removes a read path; nothing widens.
-- ROLLBACK: CREATE VIEW public.patients WITH (security_invoker = true) AS
--   SELECT * FROM public.encounters; GRANT SELECT ON public.patients TO authenticated;
-- ============================================================================

DROP VIEW IF EXISTS public.patients;
