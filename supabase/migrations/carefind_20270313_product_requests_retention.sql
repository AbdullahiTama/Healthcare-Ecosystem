-- ─────────────────────────────────────────────────────────────────────────────
-- carefind_20270313_product_requests_retention
-- Follow-up to carefind_20270312_product_requests (Part E, item 15; docs/architecture/CareFind-Product-Requests.md).
--
-- WHY
-- The live probe after carefind_20270312 showed service_role holding DELETE (and so TRUNCATE) on product_requests:
-- Supabase's default privileges grant every table privilege to service_role, and carefind_20270312 only revoked from
-- PUBLIC, anon and authenticated. DELETE was still refused by the row trigger, but TRUNCATE fires no row trigger, so a
-- TRUNCATE by the server's key would have emptied the table. Product requests must be retained.
--
-- WHAT
-- 1. service_role keeps exactly SELECT, INSERT and UPDATE: DELETE, TRUNCATE, REFERENCES and TRIGGER are revoked.
-- 2. A statement-level BEFORE TRUNCATE trigger refuses a TRUNCATE by any role that still holds the privilege (the
--    owner), as the row trigger already does for DELETE.
--
-- SECURITY IMPLICATIONS
-- Narrows privileges only. Nothing in the application deletes or truncates this table.
--
-- ROLLBACK
--   DROP TRIGGER product_requests_no_truncate ON public.product_requests;
--   DROP FUNCTION public.product_requests_no_truncate();
--   (Re-granting DELETE or TRUNCATE to service_role is not a rollback anyone should need.)
-- ─────────────────────────────────────────────────────────────────────────────

REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.product_requests FROM service_role;

CREATE OR REPLACE FUNCTION public.product_requests_no_truncate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Product requests are kept: they cannot be deleted.' USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS product_requests_no_truncate ON public.product_requests;
CREATE TRIGGER product_requests_no_truncate
  BEFORE TRUNCATE ON public.product_requests
  FOR EACH STATEMENT EXECUTE FUNCTION public.product_requests_no_truncate();
