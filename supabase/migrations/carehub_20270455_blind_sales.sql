-- =============================================================================================
-- carehub_20270455_blind_sales
--
-- WHY: Faizal Pharmacy feedback, December 2026. An owner wants cashiers to sell without seeing how much the business sells. The
-- app showed "Sales & Accounts" to everyone at the till, and any staff member could read every sale, payment and shift of the
-- business through the API whatever the screens showed.
--
-- WHAT
--   1. blind_sales_business_ids()  the businesses where the caller works under a custom role with permissions.blindSales = true
--                                  (and the locations below them), except those they own. The Owner is never blind.
--   2. sales.recorded_at           when the database received the row, stamped by a trigger whatever the client sends. A sale rung
--                                  up offline keeps its own created_at, so that could not be used for the rule below.
--   3. RESTRICTIVE read policies. For a blind person:
--        sales            held sales; credit sales with money still owed (so a repayment can be taken); and their OWN sales
--                         for 10 minutes after recording, which the till needs to print the receipt.
--        sale_payments, sale_payment_method_corrections, sale_return_lines, sale_recipient_signatures, sale_costs
--                         only rows of a sale they may read. sale_payment_lines is a security_invoker view, so it follows.
--        pos_shifts       their own open shift.
--        audit_log        no entries about sales or sales report exports.
--   4. close_pos_shift()           a blind person counts the drawer and closes the shift, but is not told the expected cash or the
--                                  difference. Both are still recorded for the owner.
--   5. roles_audit_changes         creating, changing or deleting a role is written to audit_log (role.created / role.updated /
--                                  role.deleted) with each switch before and after. Until now only hospitals had this.
--
-- SECURITY: restrictive policies narrow whatever the permissive ones allow, now and later; nothing is widened. Selling, holding,
-- resuming, refunds and repayments go through INSERT or definer functions and are unchanged. Who may change the switch is decided
-- by guard_role_writes, as for every switch.
-- NOT COVERED, on purpose: quantities in a product's stock history (an Inventory right; no money is shown), the Debts and Clients
-- modules, which have their own menu rights, and wallet balances.
-- EXISTING DATA: no row is written; sales.recorded_at stays NULL on past sales. No role has the switch, so nobody loses anything.
-- ORDER: safe before or after the app. App first: the switch hides the screens but the API is not restricted until this is applied.
-- ROLLBACK: drop the "blind sales:" policies, sales_stamp_recorded_at and its function, sales.recorded_at,
--   blind_sales_business_ids(), roles_audit_changes and its function, and restore close_pos_shift from carehub_20270411.
-- STATUS: APPLIED 2026-12-31 (version 20261231193342) at the owner's request, after a rolled-back trial on live data. Live function bodies md5-match this file. Tested on PGlite (scripts/db-tests/blindSales.pglite.mjs).
-- =============================================================================================

create or replace function public.blind_sales_business_ids()
returns setof uuid language sql stable security definer set search_path = public, pg_temp as $$
  with recursive blind as (
    select s.business_id as id, 0 as depth
      from public.staff s
      join public.roles r on r.business_id = s.business_id and r.name = s.role
     where s.status = 'active' and s.role is distinct from 'Owner'
       and lower(s.email) = lower(btrim(auth.email()))
       and (r.permissions ->> 'blindSales') = 'true'
    union
    select b.id, blind.depth + 1 from public.businesses b join blind on b.parent_business_id = blind.id where blind.depth < 10
  )
  select distinct id from blind where not coalesce(public.is_business_owner(id), false)
$$;
revoke all on function public.blind_sales_business_ids() from public;
-- anon as well: the policies below are evaluated for every role that can reach the tables. It returns nothing without a session.
grant execute on function public.blind_sales_business_ids() to anon, authenticated, service_role;
comment on function public.blind_sales_business_ids() is
  'Businesses whose sales figures the caller may not see (custom role with blindSales = true). carehub_20270455.';

alter table public.sales add column if not exists recorded_at timestamptz;
comment on column public.sales.recorded_at is 'When the database received this sale (created_at is when it was rung up). NULL before carehub_20270455.';

create or replace function public.sales_stamp_recorded_at()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  new.recorded_at := now();
  return new;
end $$;
revoke all on function public.sales_stamp_recorded_at() from public, anon, authenticated;
drop trigger if exists sales_stamp_recorded_at on public.sales;
create trigger sales_stamp_recorded_at before insert on public.sales for each row execute function public.sales_stamp_recorded_at();

drop policy if exists "blind sales: only what the till needs" on public.sales;
create policy "blind sales: only what the till needs" on public.sales as restrictive for select using (
  business_id not in (select public.blind_sales_business_ids())
  or (coalesce(is_on_hold, false) and (status is null or status = 'held'))
  or (coalesce(is_credit, false) and coalesce(balance, 0) > 0 and deleted_at is null)
  or (cashier_user_id = (select auth.uid()) and recorded_at > now() - interval '10 minutes')
);

do $$
declare t text;
begin
  foreach t in array array['sale_payments', 'sale_payment_method_corrections', 'sale_return_lines', 'sale_recipient_signatures', 'sale_costs'] loop
    if to_regclass('public.' || t) is null then raise exception '% is missing: apply its migration first', t; end if;
    execute format('drop policy if exists "blind sales: rows of a readable sale" on public.%I', t);
    -- The inner read of sales is itself under the policy above.
    execute format($p$create policy "blind sales: rows of a readable sale" on public.%1$I as restrictive for select using (
      business_id not in (select public.blind_sales_business_ids())
      or exists (select 1 from public.sales s where s.id = %1$I.sale_id))$p$, t);
  end loop;
end $$;

drop policy if exists "blind sales: own open shift" on public.pos_shifts;
create policy "blind sales: own open shift" on public.pos_shifts as restrictive for select using (
  business_id not in (select public.blind_sales_business_ids())
  or (opened_by = (select auth.uid()) and closed_at is null)
);

drop policy if exists "blind sales: no sales entries" on public.audit_log;
create policy "blind sales: no sales entries" on public.audit_log as restrictive for select using (
  coalesce(target_type, '') not in ('sale', 'sales_report')
  or branch_id not in (select public.blind_sales_business_ids())
);

do $$
declare
  v_fn regprocedure := to_regprocedure('public.close_pos_shift(uuid, numeric, text)');
  v_def text;
  v_old text := 'RETURN jsonb_build_object(''shift_id'', v_shift.id, ''expected_cash'', v_expected,';
  v_new text := 'IF v_shift.business_id IN (SELECT public.blind_sales_business_ids()) THEN' || E'\n'
    || '    RETURN jsonb_build_object(''shift_id'', v_shift.id, ''counted_cash'', round(p_counted_cash, 2), ''blind'', true);' || E'\n'
    || '  END IF;' || E'\n  ';
  v_hits integer;
begin
  if v_fn is null then raise exception 'close_pos_shift is missing: apply carehub_20261210 first'; end if;
  v_def := replace(pg_get_functiondef(v_fn), E'\r\n', E'\n');
  if position('blind_sales_business_ids' in v_def) > 0 then return; end if;
  v_hits := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  if v_hits <> 1 then raise exception 'close_pos_shift was expected to return its result once, found %: review it before applying', v_hits; end if;
  execute replace(v_def, v_old, v_new || v_old);
end $$;

create or replace function public.roles_audit_changes()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old jsonb := case when tg_op = 'INSERT' then '{}'::jsonb else coalesce(old.permissions, '{}'::jsonb) end;
  v_new jsonb := case when tg_op = 'DELETE' then '{}'::jsonb else coalesce(new.permissions, '{}'::jsonb) end;
  v_biz uuid := case when tg_op = 'DELETE' then old.business_id else new.business_id end;
  v_changed jsonb;
begin
  if auth.uid() is null or v_biz is null then return null; end if;
  if jsonb_typeof(v_old) <> 'object' then v_old := '{}'; end if;
  if jsonb_typeof(v_new) <> 'object' then v_new := '{}'; end if;
  select coalesce(jsonb_object_agg(k, jsonb_build_object('from', v_old -> k, 'to', v_new -> k)), '{}'::jsonb) into v_changed
    from (select jsonb_object_keys(v_old) k union select jsonb_object_keys(v_new)) x
   where (v_old -> k) is distinct from (v_new -> k);
  if tg_op = 'UPDATE' and v_changed = '{}'::jsonb and new.name is not distinct from old.name then return null; end if;
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when coalesce(public.is_business_owner(v_biz), false) then 'owner' else 'staff' end, v_biz,
          'role.' || case tg_op when 'INSERT' then 'created' when 'UPDATE' then 'updated' else 'deleted' end, 'role',
          case when tg_op = 'DELETE' then old.id else new.id end,
          jsonb_build_object('role', case when tg_op = 'DELETE' then old.name else new.name end,
                             'previous_name', case when tg_op = 'UPDATE' and new.name is distinct from old.name then old.name end,
                             'changed', v_changed));
  return null;
end $$;
revoke all on function public.roles_audit_changes() from public, anon, authenticated;
drop trigger if exists roles_audit_changes on public.roles;
create trigger roles_audit_changes after insert or update or delete on public.roles for each row execute function public.roles_audit_changes();
