-- =============================================================================================
-- carehub_20270450_payment_methods_permission
--
-- WHY: save_pos_payment_methods (20270431) accepts the owner or anyone whose role NAME contains "manager". The app offered the
-- screen to the Owner only, so a manager was blocked by the screen, and a person's right depended on what their role was called.
--
-- WHAT
--   1. can_manage_payment_methods(business)  the Owner (is_business_owner), or active staff whose custom role has
--                                            permissions.canManagePaymentMethods = true. The same shape as can_edit_purchases.
--   2. save_pos_payment_methods()            asks it instead of is_business_manager. Nothing else in the function changes:
--                                            the one condition is replaced in the function as it stands, and the migration
--                                            stops if it is not found exactly once.
--
-- SECURITY: this narrows who may save. A role called "...manager" loses a right the app never offered, until the Owner turns the
-- switch on. Platform admins who are not members lose it too; no admin screen uses it. Who may turn the switch on is decided by
-- guard_role_writes on roles (staff managers), as for the other switches. Reading the methods is unchanged (RLS, own business).
-- EXISTING DATA: no row is written.
-- ORDER: safe before or after the app. App first: a role with the switch is refused with a message until this is applied, unless
-- its name contains "manager".
-- ROLLBACK: put public.is_business_manager(p_business_id) back in save_pos_payment_methods, then
--   DROP FUNCTION public.can_manage_payment_methods(uuid);
-- STATUS: APPLIED 2026-12-29 with the owner's approval (version 20261229110219). Live: only the two texts in
-- save_pos_payment_methods changed, grants as below, the 6 saved rows untouched, no role had the switch yet. Tested on PGlite (scripts/db-tests/paymentMethodsPermission.pglite.mjs).
-- =============================================================================================

create or replace function public.can_manage_payment_methods(p_business_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null
     and p_business_id in (select public.current_business_ids())
     and (
       public.is_business_owner(p_business_id)
       or exists (
         select 1 from public.staff s
           join public.roles r on r.business_id = s.business_id and r.name = s.role
          where s.business_id = p_business_id and s.status = 'active'
            and lower(s.email) = lower(btrim(auth.email()))
            and (r.permissions ->> 'canManagePaymentMethods') = 'true')
     )
$$;
revoke all on function public.can_manage_payment_methods(uuid) from public, anon;
grant execute on function public.can_manage_payment_methods(uuid) to authenticated, service_role;
comment on function public.can_manage_payment_methods(uuid) is
  'May the caller arrange this business''s payment methods? The Owner, or a custom role with canManagePaymentMethods. carehub_20270450.';

do $$
declare
  v_fn regprocedure := to_regprocedure('public.save_pos_payment_methods(uuid, jsonb)');
  v_def text;
  v_pairs text[][] := array[
    array['not coalesce(public.is_business_manager(p_business_id), false)',
          'not coalesce(public.can_manage_payment_methods(p_business_id), false)'],
    array['Only the owner or a manager can change the payment methods',
          'Only the owner, or a role with "Manage payment methods", can change the payment methods']];
  v_hits integer;
  i integer;
begin
  if v_fn is null then raise exception 'save_pos_payment_methods is missing: apply carehub_20270431 first'; end if;
  v_def := replace(pg_get_functiondef(v_fn), E'\r\n', E'\n');
  for i in 1 .. array_length(v_pairs, 1) loop
    continue when position(v_pairs[i][2] in v_def) > 0;
    v_hits := (length(v_def) - length(replace(v_def, v_pairs[i][1], ''))) / length(v_pairs[i][1]);
    if v_hits <> 1 then
      raise exception 'save_pos_payment_methods was expected to contain "%" once, found %: review it before applying', v_pairs[i][1], v_hits;
    end if;
    v_def := replace(v_def, v_pairs[i][1], v_pairs[i][2]);
  end loop;
  execute v_def;
end $$;
