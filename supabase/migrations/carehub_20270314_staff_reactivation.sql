-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270314_staff_reactivation
-- Activate (reactivating a deactivated staff member) failed for every business with "Could not update status".
-- Incident 2026-12-14: a Mekron Pharmacy Limited staff member was deactivated by an accidental tap and could not be
-- reactivated from the Staff page.
-- Docs:  docs/architecture/Staff-Membership.md (Reactivation); planning/CODE_AUDIT.md A109
-- Tests: apps/carefind/src/test/plan-enforcement/staffOffboarding.db.test.js (PGlite, with the live grants)
--
-- Status: APPLIED 2026-12-14 as version 20261214173050 with the owner's go-ahead (statements unchanged; the live
-- guard still had md5 0f6123ae… just before). Afterwards: guard_staff_writes SECURITY INVOKER, md5 e7aef0f7…, calls
-- staff_reactivation_conflict(old.id) and no longer staff_email_conflict; staff_reactivation_conflict SECURITY DEFINER,
-- md5 13f217f5…, EXECUTE postgres, authenticated, service_role (not anon); staff_email_conflict still not executable by
-- authenticated; three triggers on staff as before. Advisors: one new finding, authenticated_security_definer_function_
-- executable for staff_reactivation_conflict (intended: the guard runs as authenticated and must call it; it checks the
-- caller itself), not in the anon list. Live probe on Test Manufacturer Company — QA (plan active; one DO block that
-- raised at the end; afterwards no probe rows): the owner activated, deactivated and reactivated a probe staff row (1
-- row each, ends active); a probe row whose email is Test Pharmacy — QA's login was refused ("This email is a business
-- owner's CareHub login…"); the helper returned null to the owner; staff_email_conflict as authenticated: permission
-- denied; another business's owner got "You do not have permission to manage staff…" for that row and for an unknown
-- id alike, and its UPDATE touched 0 rows; anon: permission denied. (Test Pharmacy — QA itself was not usable: its plan
-- has expired, so staff_enforce_plan refuses new staff rows.)
--
-- Written against the live catalog read 2026-12-14 (read-only): guard_staff_writes() md5 0f6123ae… (the definition in
-- carehub_20261219_staff_offboarding_and_scope §5, CRLF line endings), SECURITY INVOKER; staff_email_conflict(uuid,
-- text, uuid) SECURITY DEFINER, EXECUTE postgres and service_role only (revoked from authenticated by C21,
-- c21_1_staff_columns_and_helpers, version 20261009091632); can_manage_staff_as, is_staff_owner_level,
-- role_grants_staff_management EXECUTE authenticated. Triggers on staff: guard_staff_writes (BEFORE INSERT, UPDATE,
-- DELETE), staff_enforce_plan (BEFORE INSERT), hospital_staff_audit (AFTER; returns at once outside hospitals).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * guard_staff_writes runs as the caller (SECURITY INVOKER: it tells server code from browser requests by
--   current_user, so it cannot be SECURITY DEFINER). When a status changes to 'active' it calls
--   staff_email_conflict(), which `authenticated` may not execute, on purpose: given any email, it says whether that
--   email is a business login or a staff member at any business, so open to every signed-in user it would let anyone
--   enumerate CareHub's logins and staff.
-- * Result: every Activate since C21 failed with "permission denied for function staff_email_conflict" (HTTP 403).
--   Deactivate kept working because the check runs only on the way to 'active', so a deactivation could not be undone
--   from the app. Postgres logs 2026-12-14 16:28–16:32 UTC: 50 failures for one staff member.
-- * The PGlite test did not catch it: it created staff_email_conflict with the default PUBLIC grant, not the live one,
--   and had no test of a reactivation that should succeed.
--
-- WHAT
-- * staff_reactivation_conflict(p_staff_id): SECURITY DEFINER. Looks up the staff row itself and refuses (42501) unless
--   the caller may manage staff for that row's business (can_manage_staff_as, the guard's own rule). Then returns
--   staff_email_conflict() for that row's business and email, ignoring the row itself.
-- * guard_staff_writes: identical to the live definition except that one call. It is reached only after the guard
--   has already refused identity changes (business, email, login), so the row read is the one being updated.
--
-- SECURITY
-- * staff_email_conflict stays closed to anon and authenticated.
-- * The new function answers only for a staff member the caller already manages, and their email is already on the
--   caller's Staff page. What it reveals (that email is now a business login or staff elsewhere) is what the guard's
--   refusal message has always told that same caller when they press Activate, as Staff-Membership.md intends.
--   Anyone else gets "You do not have permission to manage staff for this business." whether or not the id exists.
-- * EXECUTE: authenticated only (it must be callable from the guard, which runs as authenticated). Not anon.
-- * No rule of the guard changes: who may change whom, self-edits, staff managers, identity columns, invitations,
--   the Owner role and the conflict refusal all behave as before. Only a permitted reactivation now succeeds.
--
-- ROLLBACK
--   Restore guard_staff_writes from carehub_20261219_staff_offboarding_and_scope §5 (Activate fails again), then
--   drop function public.staff_reactivation_conflict(uuid);
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function public.staff_reactivation_conflict(p_staff_id uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_business uuid;
  v_email text;
begin
  select s.business_id, s.email into v_business, v_email from public.staff s where s.id = p_staff_id;
  if v_business is null or not public.can_manage_staff_as(lower(coalesce(auth.email(), '')), v_business) then
    raise exception 'You do not have permission to manage staff for this business.' using errcode = '42501';
  end if;
  return public.staff_email_conflict(v_business, v_email, p_staff_id);
end $function$;

revoke all on function public.staff_reactivation_conflict(uuid) from public, anon;
grant execute on function public.staff_reactivation_conflict(uuid) to authenticated;

create or replace function public.guard_staff_writes()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_actor text := lower(coalesce(auth.email(), ''));
  v_biz uuid := coalesce(new.business_id, old.business_id);
  v_owner_level boolean;
  v_conflict text;
begin
  if current_user not in ('authenticated', 'anon') then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    raise exception 'Staff members are added by invitation. Use "Invite staff" on the Staff page.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Staff members are removed with "Remove" on the Staff page, which also clears their login and personal data.' using errcode = '42501';
  end if;
  if not public.can_manage_staff_as(v_actor, v_biz) then
    raise exception 'You do not have permission to manage staff for this business.' using errcode = '42501';
  end if;
  v_owner_level := public.is_staff_owner_level(v_actor, v_biz);
  if lower(old.email) = v_actor then
    raise exception 'You cannot change or remove your own staff membership. Ask the business owner.' using errcode = '42501';
  end if;
  if not v_owner_level and public.role_grants_staff_management(old.business_id, old.role) then
    raise exception 'Only the business owner can change a staff member who manages staff.' using errcode = '42501';
  end if;
  if new.business_id is distinct from old.business_id
     or lower(new.email) is distinct from lower(old.email)
     or new.auth_user_id is distinct from old.auth_user_id
     or new.owns_login is distinct from old.owns_login
     or new.invited_at is distinct from old.invited_at
     or new.invited_by_email is distinct from old.invited_by_email
     or new.invite_token_hash is distinct from old.invite_token_hash
     or new.invite_expires_at is distinct from old.invite_expires_at
     or new.accepted_at is distinct from old.accepted_at then
    raise exception 'A staff member''s business, email and login cannot be edited. Remove them and send a new invitation instead.' using errcode = '42501';
  end if;
  if new.status is distinct from old.status then
    if old.status = 'invited' or new.status not in ('active', 'inactive') then
      raise exception 'An invitation becomes active only when the invitee accepts it.' using errcode = '42501';
    end if;
    if new.status = 'active' then
      -- staff_email_conflict is not executable by authenticated (it would be an email oracle); this wrapper answers
      -- only for a staff member the caller manages. The row read is OLD: business and email cannot change (above).
      v_conflict := public.staff_reactivation_conflict(old.id);
      if v_conflict is not null then
        raise exception '%', v_conflict using errcode = '42501';
      end if;
    end if;
  end if;
  if new.role is distinct from old.role then
    if lower(trim(coalesce(new.role, ''))) in ('', 'owner') then
      raise exception '"Owner" is the business account itself and cannot be assigned to staff.' using errcode = '42501';
    end if;
    if not v_owner_level and public.role_grants_staff_management(new.business_id, new.role) then
      raise exception 'Only the business owner can assign a role that manages staff.' using errcode = '42501';
    end if;
  end if;
  return new;
end $function$;
