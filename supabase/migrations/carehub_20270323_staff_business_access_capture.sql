-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270323_staff_business_access_capture
-- Brings into the repository, unchanged, the access rules on `staff` and `businesses` that exist only in production:
-- the trigger guard_staff_writes, five policies, and the two functions they need that no migration defines
-- (is_platform_admin, staff_email_conflict). Second half of CODE_AUDIT A128 (the tables are
-- carehub_20260727_baseline_businesses_staff_roles); the same kind of capture as A121.
-- Docs:  docs/architecture/Core-Tables-Baseline.md ("Access rules captured")
-- Tests: scripts/db-tests/staffBusinessAccess.pglite.mjs (PGlite)
--
-- Status: APPLIED 2026-12-16 (version 20261216214557), owner's go-ahead. Probe: one fingerprint over the five functions
-- involved (OID, body md5, settings, ACL, owner, arguments), all eight policies and all sixteen triggers on
-- businesses, staff and roles (OIDs and definitions), and the three tables' RLS flags and ACLs, plus the staff rows,
-- identical before and after. No change in production, as intended.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * guard_staff_writes is what stops a cashier from promoting themselves, adding or deleting staff through the API,
--   or editing a colleague's email or login: the `staff` policy ("staff of own business", FOR ALL) lets every member
--   write. Its function is in the repository (carehub_20261219, current body carehub_20270314), but the statement
--   that attaches it to `staff` was in C21 (sql/20261009_staff_invitations_and_role_governance.sql), which was applied
--   on 2026-10-09 and never committed. A database built from the repository would have the function and no trigger.
-- * staff_email_conflict, which the guard reaches through staff_reactivation_conflict, was also only in C21.
-- * Five policies exist in no migration: two only in sql/phase2_rls_pilot.sql (not a migration; production has
--   since changed one of them), three in no file at all.
-- * is_platform_admin(), called by four of these policies and by many functions, is only in sql/phase2_rls_pilot.sql.
--
-- WHAT (production definitions read 2026-12-16; function bodies character for character, checked by md5 in the test)
-- 0. Preconditions: refuse to run, naming what is missing, without the tables, auth.email(), current_business_ids()
--    and guard_staff_writes().
-- 1. is_platform_admin(): a login whose business row has is_platform_admin = true. SECURITY DEFINER,
--    search_path = public; EXECUTE for authenticated and service_role (not anon: the policies that anon meets are
--    written so that it never needs to call it).
-- 2. staff_email_conflict(business, email, ignore_staff_id): the reason an email cannot become (or again be) a staff
--    login (a business login; already at this business; at another business), else NULL. SECURITY DEFINER; EXECUTE
--    for service_role only, so it is not an email oracle (A109).
-- 3. Policies, each created only if a policy of that name is missing on that table:
--      businesses  "own business row"                          ALL     authenticated  own login row, or platform admin
--      businesses  "authenticated view own business"           SELECT  authenticated  the same rule, read only
--      businesses  "public can view active visible businesses" SELECT  public         status active and listed
--      staff       "staff of own business"                     ALL     public         staff of a business you belong to
--      staff       "authenticated staff view own business"     SELECT  authenticated  own row, own businesses, admin
-- 4. The trigger guard_staff_writes: BEFORE INSERT OR DELETE OR UPDATE ON staff, FOR EACH ROW.
-- Nothing else on these tables is restated: the other three policies and all other triggers are in migrations
-- (checked 2026-12-16).
--
-- SECURITY
-- * Production: no change. Every function body, setting, owner and grant is the live one; policies are only added
--   when missing (all five exist live); CREATE OR REPLACE TRIGGER restates the live trigger.
-- * A database built from the repository gains the guard and the policies production relies on; until now it would
--   have had RLS forced on staff and businesses with only the migration-made policies, and no staff guard.
-- * Weaknesses kept as they are (recorded in A128, to be fixed separately): "staff of own business" and the roles
--   policy are FOR ALL to every member, so the triggers are the real write boundary; is_platform_admin's search_path
--   does not pin pg_temp (it is SECURITY DEFINER, owned by postgres, and qualifies nothing but `businesses`).
--
-- ROLLBACK
--   Nothing to roll back in production. On a fresh database the trigger must not be dropped while
--   "staff of own business" lets members write; the policies and functions are relied on by later code.
--
-- PROBE AFTER APPLYING (read only), all equal to the values before applying:
--   md5(prosrc), prosecdef, proconfig, proacl and owner of is_platform_admin (c369f6dcbdfef67352acf3441b7299fe) and
--   staff_email_conflict (1bfe149dec8e6a3958bcaa5bde981738); OID, command, roles, USING and WITH CHECK of the
--   eight policies on businesses, staff and roles; OID and pg_get_triggerdef of every trigger on staff.
-- ─────────────────────────────────────────────────────────────────────────────

-- 0. Preconditions ------------------------------------------------------------------------------------------------
do $pre$
declare
  v_missing text[] := array[]::text[];
begin
  if to_regclass('public.businesses') is null then v_missing := v_missing || 'public.businesses'::text; end if;
  if to_regclass('public.staff') is null then v_missing := v_missing || 'public.staff'::text; end if;
  if to_regprocedure('auth.email()') is null then v_missing := v_missing || 'auth.email()'::text; end if;
  if to_regprocedure('public.current_business_ids()') is null then v_missing := v_missing || 'public.current_business_ids()'::text; end if;
  if to_regprocedure('public.guard_staff_writes()') is null then v_missing := v_missing || 'public.guard_staff_writes()'::text; end if;
  if cardinality(v_missing) > 0 then
    raise exception 'carehub_20270323_staff_business_access_capture: missing %', array_to_string(v_missing, ', ');
  end if;
end
$pre$;

-- 1. is_platform_admin -------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_platform_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
    (SELECT is_platform_admin FROM businesses WHERE lower(email) = lower(auth.email())),
    false
  )
$function$;
REVOKE ALL ON FUNCTION public.is_platform_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_platform_admin() TO authenticated, service_role;

-- 2. staff_email_conflict ----------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.staff_email_conflict(p_business_id uuid, p_email text, p_ignore_staff_id uuid DEFAULT NULL::uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_email text := lower(trim(p_email));
begin
  if exists (select 1 from public.businesses where lower(email) = v_email) then
    return 'This email is a business owner''s CareHub login. Each staff member needs their own email address.';
  end if;
  if exists (select 1 from public.staff where business_id = p_business_id and lower(email) = v_email
               and (p_ignore_staff_id is null or id <> p_ignore_staff_id)) then
    return 'This person is already a member of (or invited to) this business.';
  end if;
  if exists (select 1 from public.staff where business_id <> p_business_id and lower(email) = v_email
               and (p_ignore_staff_id is null or id <> p_ignore_staff_id)) then
    return 'This email already belongs to a staff member (or pending invitation) at another business. Ask them to use a different email address.';
  end if;
  return null;
end $function$;
REVOKE ALL ON FUNCTION public.staff_email_conflict(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.staff_email_conflict(uuid, text, uuid) TO service_role;

-- 3. Policies (added only when missing) --------------------------------------------------------------------------
do $policies$
begin
  if not exists (select 1 from pg_policy where polrelid = 'public.businesses'::regclass and polname = 'own business row') then
    create policy "own business row" on public.businesses for all to authenticated
      using ((lower(email) = lower((select auth.email() as email))) or public.is_platform_admin())
      with check ((lower(email) = lower((select auth.email() as email))) or public.is_platform_admin());
  end if;
  if not exists (select 1 from pg_policy where polrelid = 'public.businesses'::regclass and polname = 'authenticated view own business') then
    create policy "authenticated view own business" on public.businesses for select to authenticated
      using ((lower(email) = lower((select auth.email() as email))) or public.is_platform_admin());
  end if;
  if not exists (select 1 from pg_policy where polrelid = 'public.businesses'::regclass and polname = 'public can view active visible businesses') then
    create policy "public can view active visible businesses" on public.businesses for select to public
      using ((status = 'active'::text) and (visible_on_carefind = true));
  end if;
  if not exists (select 1 from pg_policy where polrelid = 'public.staff'::regclass and polname = 'staff of own business') then
    create policy "staff of own business" on public.staff for all to public
      using ((business_id in (select public.current_business_ids() as current_business_ids)) or public.is_platform_admin())
      with check ((business_id in (select public.current_business_ids() as current_business_ids)) or public.is_platform_admin());
  end if;
  if not exists (select 1 from pg_policy where polrelid = 'public.staff'::regclass and polname = 'authenticated staff view own business') then
    create policy "authenticated staff view own business" on public.staff for select to authenticated
      using ((lower(email) = lower((select auth.email() as email)))
             or (business_id in (select public.current_business_ids() as current_business_ids))
             or public.is_platform_admin());
  end if;
end
$policies$;

-- 4. The staff guard ---------------------------------------------------------------------------------------------
CREATE OR REPLACE TRIGGER guard_staff_writes
  BEFORE INSERT OR DELETE OR UPDATE ON public.staff
  FOR EACH ROW EXECUTE FUNCTION public.guard_staff_writes();
