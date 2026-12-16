-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270324_core_tables_anon_grants
-- Takes away the table privileges that the anonymous API role (anon) holds on `staff`, `roles` and `businesses` and
-- never needs. Anonymous visitors keep exactly what CareFind uses: column SELECT on the public business columns.
-- CODE_AUDIT A128, open item 1; same rule as section 7 of carehub_20270124_hospital_access for the hospital tables.
-- Docs:  docs/architecture/Core-Tables-Baseline.md ("Anonymous access")
-- Tests: scripts/db-tests/coreTablesAnonGrants.pglite.mjs (PGlite)
--
-- Status: APPLIED 2026-12-16 (version 20261216215621), owner's go-ahead. Probe: the three tables' ACLs lost only their
-- anon entries (postgres, authenticated, service_role identical); column ACLs (md5 per table) and policies (md5)
-- identical before and after; businesses still has 42 columns with anon=r. As anon, in a rolled-back transaction:
-- the public business listing reads; roles, staff and a hidden business column are refused ("permission denied").
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY (production read 2026-12-16)
-- * Supabase's default privileges gave anon every privilege on new tables. On `staff` and `roles` anon still holds all
--   of them (SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN). On `businesses`,
--   carehub_20260808 replaced anon's table SELECT with column SELECT on the public columns (42 today, with later
--   additions such as carefind_20270201's updated_at) and carehub_20260813 took INSERT, but UPDATE, DELETE, TRUNCATE,
--   REFERENCES, TRIGGER and MAINTAIN were left.
-- * Defence in depth, not a live hole: PostgREST issues no TRUNCATE or LOCK, and the policies refuse anon's
--   INSERT, UPDATE and DELETE. But those privileges are the only barrier left if anything ever runs SQL as anon by
--   another path (a SECURITY INVOKER function with dynamic SQL, a future API surface), and the policies are the only
--   barrier for writes, so one policy mistake would open them. Row-level security does not cover TRUNCATE at all:
--   `roles` has no foreign key pointing at it and no TRUNCATE trigger, so TRUNCATE as anon empties it. MAINTAIN lets
--   anon LOCK, VACUUM, REINDEX or CLUSTER these tables.
-- * Nothing anonymous uses these privileges (checked 2026-12-16):
--     - CareFind reads `businesses` as anon through its public columns (and the definer view carefind_products and the
--       function search_carefind_products, which read only those columns). Kept.
--     - No anonymous code reads `staff` or `roles`. The one view that reads `staff` with the caller's rights,
--       staff_directory (security_invoker), already fails for anon: the "staff of own business" policy calls
--       is_platform_admin(), which anon may not execute. CareFind queries it only for a signed-in user
--       (ClaimStaffPosition). The same holds for the staff_claims policies.
--     - Server code that reads `staff` (api/_handlers/auth-email.js) uses the service role.
--     - Foreign-key checks run with the table owner's rights, so anon never needs REFERENCES.
--
-- WHAT
-- 1. `staff`, `roles`: REVOKE ALL FROM anon, PUBLIC.
-- 2. `businesses`: REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN FROM anon, PUBLIC.
--    SELECT is deliberately not revoked: in PostgreSQL revoking a table privilege also revokes it from every column,
--    and that would take away the 42 column SELECT grants CareFind needs.
-- 3. Postcondition: the migration fails, and so changes nothing, unless afterwards anon holds no table privilege on
--    any of the three tables, no column privilege on `staff` or `roles`, no column privilege but SELECT on
--    `businesses`, and still SELECT on the public business columns (name, status, visible_on_carefind).
-- authenticated, service_role and postgres are not touched.
--
-- SECURITY
-- * Narrows only. No policy, function or trigger changes; RLS stays enabled (and forced on businesses and staff).
-- * Not done here, recorded in A128: authenticated also holds TRUNCATE, REFERENCES, TRIGGER and MAINTAIN on all three
--   tables (the role every signed-in user, CareFind patients included, runs as; reachable the same way as anon's).
--   That needs its own migration and its own check of signed-in flows.
--
-- ROLLBACK (restores the exposure; only if an anonymous flow is found to need one of these privileges):
--   GRANT ALL ON public.staff, public.roles TO anon;
--   GRANT UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON public.businesses TO anon;
--
-- PROBE AFTER APPLYING (read only):
--   SELECT c.relname, c.relacl FROM pg_class c WHERE c.oid IN ('public.staff'::regclass, 'public.roles'::regclass,
--     'public.businesses'::regclass);
--   -- anon appears in none; the postgres, authenticated and service_role entries are as before. The column ACLs of
--   -- businesses are unchanged (42 columns with anon=r, updated_at also authenticated=r).
--   -- As anon (BEGIN; SET LOCAL ROLE anon; ... ROLLBACK): SELECT id, name FROM public.businesses LIMIT 1 works;
--   -- SELECT 1 FROM public.roles LIMIT 1 fails with "permission denied for table roles".
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 0. Preconditions ─────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.staff') IS NULL OR to_regclass('public.roles') IS NULL OR to_regclass('public.businesses') IS NULL THEN
    RAISE EXCEPTION 'carehub_20270324: missing public.staff, public.roles or public.businesses (apply carehub_20260727 first)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    RAISE EXCEPTION 'carehub_20270324: missing role anon';
  END IF;
END $$;

-- ── 1. staff and roles: anon holds nothing ──────────────────────────────────
REVOKE ALL ON public.staff, public.roles FROM anon, PUBLIC;

-- ── 2. businesses: anon keeps only its column SELECT ────────────────────────
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON public.businesses FROM anon, PUBLIC;

-- ── 3. Postcondition ─────────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
  p text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.staff', 'public.roles', 'public.businesses'] LOOP
    FOREACH p IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] LOOP
      IF has_table_privilege('anon', t, p) THEN
        RAISE EXCEPTION 'carehub_20270324: anon still holds % on %', p, t;
      END IF;
    END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['public.staff', 'public.roles'] LOOP
    FOREACH p IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] LOOP
      IF has_any_column_privilege('anon', t, p) THEN
        RAISE EXCEPTION 'carehub_20270324: anon still holds column % on %', p, t;
      END IF;
    END LOOP;
  END LOOP;
  FOREACH p IN ARRAY ARRAY['INSERT', 'UPDATE', 'REFERENCES'] LOOP
    IF has_any_column_privilege('anon', 'public.businesses', p) THEN
      RAISE EXCEPTION 'carehub_20270324: anon still holds column % on public.businesses', p;
    END IF;
  END LOOP;
  IF NOT (has_column_privilege('anon', 'public.businesses', 'name', 'SELECT')
          AND has_column_privilege('anon', 'public.businesses', 'status', 'SELECT')
          AND has_column_privilege('anon', 'public.businesses', 'visible_on_carefind', 'SELECT')) THEN
    RAISE EXCEPTION 'carehub_20270324: anon has lost SELECT on the public business columns CareFind lists';
  END IF;
END $$;
