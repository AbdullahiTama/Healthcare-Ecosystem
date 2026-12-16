-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270322_roles_guard_capture
-- Brings the LIVE guard on the `roles` table into the repository, unchanged: the trigger guard_role_writes and the five
-- functions it depends on. Closes CODE_AUDIT A121.
-- Docs:  docs/architecture/CAREHUB_SALES_PERMISSION_MODEL.md ("Who may hand out the switches: the live roles guard")
-- Tests: scripts/db-tests/rolesGuard.pglite.mjs (PGlite), scripts/db-tests/salesPermissions.pglite.mjs
--
-- Status: APPLIED 2026-12-16 (version 20261216152641), owner's go-ahead. Probe after applying: all six bodies' md5,
-- security mode, volatility, search_path, owner and ACL identical to the values below; function and trigger OIDs
-- unchanged (trigger 30466); trigger definition identical. No change in production, as intended.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * The `roles` RLS policy ("roles of own business", FOR ALL) lets every member of a business write its roles, and
--   every custom-role switch the database honours (refunds, sale edits and deletions, cost prices, purchases, staff
--   management ...) lives in roles.permissions. What stops a cashier from granting themselves a switch is the trigger
--   guard_role_writes. It, and the five helpers below, existed only in production (found 2026-12-16, A121): a database
--   rebuilt from this repository would have no guard at all.
-- * Nothing else in the repository defines these six functions; several migrations call them
--   (carehub_20261219, carehub_20270225, carehub_20270314, carehub_20270318).
--
-- WHAT (each definition is the production definition of 2026-12-16, character for character; the bodies' md5 is
-- checked by the PGlite test against the fingerprints taken from production)
-- 0. Preconditions: refuse to run, naming what is missing, unless roles, staff, businesses and auth.email() exist
--    with the columns used below. These come from the baseline schema, which predates the migrations folder.
-- 1. is_platform_admin_email(email)          a business login flagged is_platform_admin.
-- 2. is_business_owner_email(email, biz)     the login email of the business or of a parent (up to 10 levels).
-- 3. is_staff_owner_level(email, biz)        1 or 2.
-- 4. role_grants_staff_management(biz, role) that business's custom role of that name has canManageStaff = true.
-- 5. can_manage_staff_as(email, biz)         3, or an ACTIVE staff member of that business whose role satisfies 4.
-- 6. guard_role_writes()  BEFORE INSERT/UPDATE/DELETE on roles, for API callers only (current_user authenticated or
--    anon; the service role and migrations pass):
--      * refuses anyone who is not a staff manager of the row's business (can_manage_staff_as);
--      * refuses moving a role to another business;
--      * only owner-level people may change or delete a role that has, or grant, "Manage staff";
--      * reserves the name "Owner" (and refuses an empty name).
--
-- SECURITY
-- * 1–5 are SECURITY DEFINER (they read businesses/staff/roles under RLS-free rights to answer one yes/no), owned by
--   postgres, search_path pinned to public, pg_temp, and EXECUTE is limited to authenticated and service_role, not
--   anon or PUBLIC, as in production. They reveal only whether a given email has a given standing in a given business.
-- * guard_role_writes is SECURITY INVOKER with a pinned search_path; it only refuses. Calling a trigger function
--   directly is refused by Postgres, so its default EXECUTE grant (as in production) exposes nothing.
-- * The actor comes from auth.email() (the verified JWT), never from the row or an argument.
-- * Nothing is widened: in production every statement here is a no-op (same text, same settings, same grants,
--   same trigger).
--
-- ROLLBACK
--   Nothing to roll back in production (no change). On a fresh database, the guard must not be removed while the
--   `roles` policy lets members write; to remove it anyway:
--   DROP TRIGGER guard_role_writes ON public.roles; DROP FUNCTION public.guard_role_writes();
--   (keep the five helpers: other functions call them).
--
-- PROBE AFTER APPLYING (read only)
--   select proname, md5(prosrc), prosecdef, proconfig, proacl from pg_proc
--    where pronamespace = 'public'::regnamespace and proname in ('guard_role_writes','can_manage_staff_as',
--      'is_staff_owner_level','role_grants_staff_management','is_platform_admin_email','is_business_owner_email');
--   must equal the values recorded before applying:
--     can_manage_staff_as          184a0fac5ca59c4b1daff038da8c45c2  definer
--     guard_role_writes            4cae6ea42fbd4dccff74960f07558393  invoker
--     is_business_owner_email      2c03941dba43ed4db3c98fbad88ababe  definer
--     is_platform_admin_email      92ea4b87fbb4fd3b0b758c6e50aeb325  definer
--     is_staff_owner_level         c9223a742c3b8c34cd8e066119a2f63d  definer
--     role_grants_staff_management 16114b064b56ef82b8838b06891e04b7  definer
--   all with search_path=public, pg_temp; helpers' ACL {postgres, authenticated, service_role}; and
--   select pg_get_triggerdef(oid) from pg_trigger where tgrelid = 'public.roles'::regclass and tgname = 'guard_role_writes'
--   = CREATE TRIGGER guard_role_writes BEFORE INSERT OR DELETE OR UPDATE ON public.roles FOR EACH ROW EXECUTE FUNCTION guard_role_writes()
-- ─────────────────────────────────────────────────────────────────────────────

-- 0. Preconditions ------------------------------------------------------------------------------------------------
do $pre$
declare
  v_missing text[] := array[]::text[];
  v_need constant text[][] := array[
    ['roles', 'business_id'], ['roles', 'name'], ['roles', 'permissions'],
    ['staff', 'business_id'], ['staff', 'email'], ['staff', 'status'], ['staff', 'role'],
    ['businesses', 'id'], ['businesses', 'email'], ['businesses', 'parent_business_id'],
    ['businesses', 'is_platform_admin']];
  i int;
begin
  for i in 1 .. array_length(v_need, 1) loop
    if not exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = v_need[i][1] and column_name = v_need[i][2]) then
      v_missing := v_missing || (v_need[i][1] || '.' || v_need[i][2]);
    end if;
  end loop;
  if to_regprocedure('auth.email()') is null then
    v_missing := v_missing || 'auth.email()'::text;
  end if;
  if cardinality(v_missing) > 0 then
    raise exception 'carehub_20270322_roles_guard_capture: missing %', array_to_string(v_missing, ', ');
  end if;
end
$pre$;

-- 1. is_platform_admin_email -------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_platform_admin_email(p_email text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select coalesce((select bool_or(is_platform_admin) from public.businesses where lower(email) = lower(trim(p_email))), false)
$function$;

-- 2. is_business_owner_email -------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_business_owner_email(p_email text, p_business_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with recursive chain as (
    select b.id, b.parent_business_id, b.email, 0 as depth from public.businesses b where b.id = p_business_id
    union all
    select p.id, p.parent_business_id, p.email, c.depth + 1
      from public.businesses p join chain c on p.id = c.parent_business_id where c.depth < 10
  )
  select coalesce(p_email, '') <> '' and exists (select 1 from chain where lower(email) = lower(trim(p_email)))
$function$;

-- 3. is_staff_owner_level ----------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_staff_owner_level(p_email text, p_business_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select public.is_platform_admin_email(p_email) or public.is_business_owner_email(p_email, p_business_id)
$function$;

-- 4. role_grants_staff_management --------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.role_grants_staff_management(p_business_id uuid, p_role text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select coalesce((select (r.permissions ->> 'canManageStaff') = 'true' from public.roles r
                    where r.business_id = p_business_id and r.name = p_role limit 1), false)
$function$;

-- 5. can_manage_staff_as -----------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_manage_staff_as(p_email text, p_business_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select public.is_staff_owner_level(p_email, p_business_id)
      or exists (select 1 from public.staff s
                  where s.business_id = p_business_id and lower(s.email) = lower(trim(p_email))
                    and s.status = 'active' and public.role_grants_staff_management(s.business_id, s.role))
$function$;

-- Grants for 1–5, as in production: signed-in users and the service role only.
REVOKE ALL ON FUNCTION public.is_platform_admin_email(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_business_owner_email(text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_staff_owner_level(text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.role_grants_staff_management(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_manage_staff_as(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_platform_admin_email(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_business_owner_email(text, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_staff_owner_level(text, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.role_grants_staff_management(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_manage_staff_as(text, uuid) TO authenticated, service_role;

-- 6. guard_role_writes and its trigger ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_role_writes()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_actor text := lower(coalesce(auth.email(), ''));
  v_biz uuid := coalesce(new.business_id, old.business_id);
  v_owner_level boolean;
begin
  if current_user not in ('authenticated', 'anon') then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if not public.can_manage_staff_as(v_actor, v_biz) then
    raise exception 'You do not have permission to manage roles for this business.' using errcode = '42501';
  end if;
  v_owner_level := public.is_staff_owner_level(v_actor, v_biz);
  if tg_op in ('UPDATE', 'DELETE') then
    if tg_op = 'UPDATE' and new.business_id is distinct from old.business_id then
      raise exception 'A role cannot be moved to another business.' using errcode = '42501';
    end if;
    if not v_owner_level and (old.permissions ->> 'canManageStaff') = 'true' then
      raise exception 'Only the business owner can change a role that manages staff.' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if lower(trim(coalesce(new.name, ''))) in ('', 'owner') then
    raise exception '"Owner" is reserved for the business account — pick a different role name.' using errcode = '42501';
  end if;
  if not v_owner_level and (new.permissions ->> 'canManageStaff') = 'true' then
    raise exception 'Only the business owner can grant "Manage staff".' using errcode = '42501';
  end if;
  return new;
end $function$;

CREATE OR REPLACE TRIGGER guard_role_writes
  BEFORE INSERT OR DELETE OR UPDATE ON public.roles
  FOR EACH ROW EXECUTE FUNCTION public.guard_role_writes();
