-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270305_demand_edit_delete
-- Demand (Out of Stock, Customer Requests, Requisitions): edit and delete records that are still open; records that
-- have been fulfilled or sent are kept as history and cannot be changed or deleted.
-- Pharmacy feedback 2026-12-07 ("users are unable to edit or delete previously prepared records under Demand").
-- Docs:  docs/architecture/Demand-Edit-and-Delete.md
-- Tests: apps/carefind/src/test/demand/demandEditDelete.db.test.js (PGlite)
--
-- Status: APPLIED 2026-12-07 as version 20261207202144 with the owner's go-ahead (statements unchanged). Afterwards:
-- triggers on the four tables; anon/authenticated keep SELECT, INSERT, UPDATE (and DELETE on requisition_items), no
-- DELETE on the three parents, no TRUNCATE; delete_demand_record and update_requisition EXECUTE postgres, authenticated,
-- service_role; trigger functions not executable by API roles; md5 delete_demand_record 6d7c51af…, update_requisition
-- dbc9afd9…, guard_demand_record 93d7a9d3…, guard_requisition_lines 6a1b355f…. Rows unchanged (90 / 11 / 9 / 116,
-- audit_log 594). Advisors: one new finding, authenticated_security_definer_function_executable for
-- delete_demand_record (intended, as delete_expenses). Live probe on the QA test pharmacy (one DO block that raised at
-- the end; afterwards no probe rows, counts as before): Cashier delete refused DELETE_NOT_ALLOWED; Cashier edit of a
-- pending entry 1 row; Cashier edit of a fulfilled request DEMAND_LOCKED; Cashier plain DELETE permission denied;
-- owner deleted the pending entry (1 audit row holding the edited record); owner delete of a fulfilled entry
-- DEMAND_LOCKED; update_requisition on a draft replaced supplier and lines; on a sent one DEMAND_LOCKED, its line kept.
-- 25 PGlite tests; 6 mutations, 6 caught.
--
-- Written against the live catalog read 2026-12-07 (read-only): the four tables' columns,
-- their single FOR ALL tenant policies, no triggers on any of them, create_requisition md5 0dfd8c2b…, member_can_delete
-- md5 800066ab… (carehub_20270112, EXECUTE postgres and service_role only). Live rows that day: out_of_stock 84 pending,
-- 6 fulfilled; customer_requests 9 open, 2 fulfilled; requisitions 7 draft, 2 sent (116 lines).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * The Demand page had no Edit or Delete. Mistakes stayed in the out-of-stock book, the request log and draft
--   requisitions for good.
-- * Underneath, nothing protected history: each table has one policy, "<table> of own business" (FOR ALL), so any
--   member of the business, in any role, could already change or delete any row through the API, including a fulfilled
--   request or a requisition already sent to the supplier, and leave no trace.
--
-- WHAT
-- * Open statuses. A record may be edited or deleted only while it is open:
--     out_of_stock       'pending' (the live default) or 'open' (the default in the tracked migration)
--     customer_requests  'open' or 'pending'
--     requisitions       'draft'
--   Anything else (fulfilled, sent, any later status) is processed: kept as history. The same rule is in the app,
--   apps/carehub/src/modules/demand/demandRecords.js (EDITABLE_STATUSES); the two must stay in step.
-- * guard_demand_record: BEFORE UPDATE on the three tables, for requests made as an API role.
--     - id, business_id, created_at, created_by (and the legacy added_by) never change (DEMAND_FIXED, 42501);
--     - a processed record refuses every change except its links: product_id (merging duplicate products repoints
--       it; deleting a product sets it null) and client_id (deleting a client sets it null). DEMAND_LOCKED, 55000.
--       So a fulfilled record cannot be edited or reopened, and a sent requisition cannot be renamed or un-sent.
--     - an open record may be edited and moved on (fulfilled, sent) by any member, as before.
-- * guard_requisition_lines: BEFORE INSERT, UPDATE, DELETE on requisition_items, for API roles: the lines of a
--   requisition that is not a draft cannot be added, changed or removed (DEMAND_LOCKED, 55000).
-- * delete_demand_record(kind, id): the only way to delete an out-of-stock entry, a customer request or a
--   requisition from the app. Who: the Owner, or a role allowed to delete (member_can_delete(), the rule every other
--   delete in CareHub uses, and the app's perms.canDelete). Only open records (DEMAND_LOCKED otherwise). One audit_log
--   entry per deletion ('demand.<kind>.deleted') holding the whole record, and a requisition's lines, so what was
--   deleted, by whom and when stays on record. A record of another business, or one already gone, reads as
--   DEMAND_NOT_FOUND (P0002) without saying which.
-- * update_requisition(id, supplier, note, lines): edits a draft requisition in one transaction: supplier and note
--   on the parent, then the lines replaced (the same line rules as create_requisition: a blank product name is
--   skipped, a blank quantity or cost stored as null). SECURITY INVOKER like create_requisition, so RLS decides which
--   requisitions the caller can reach; refuses a requisition that is not a draft, a blank supplier and no lines.
-- * Plain DELETE on out_of_stock, customer_requests and requisitions is revoked from anon and authenticated, so the
--   function above is the only path (as carehub_20270302 did for products). TRUNCATE (not subject to RLS) is revoked
--   from anon and authenticated on all four tables; PostgREST never issues it.
--
-- SECURITY
-- * Narrows access only. Before: any member could edit or delete any row, processed or not, unrecorded. After: editing
--   open records stays open to members (as creating them is); processed records are frozen; deleting needs the delete
--   permission and is audited.
-- * Trigger functions run as the caller (SECURITY INVOKER) and only check API roles (authenticated, anon): functions
--   running as their owner (merge_duplicate_products, delete_clients and the like) and the service role are not
--   stopped, and they only touch the link columns. Not executable by API roles.
-- * delete_demand_record: SECURITY DEFINER, search_path public, pg_temp; signed-in caller, business membership and
--   member_can_delete checked before anything is read back or changed; EXECUTE authenticated only.
-- * update_requisition: SECURITY INVOKER, search_path pinned; RLS and the triggers above apply; EXECUTE authenticated
--   only.
--
-- ROLLBACK
--   drop trigger guard_demand_record on public.out_of_stock; drop trigger guard_demand_record on public.customer_requests;
--   drop trigger guard_demand_record on public.requisitions; drop trigger guard_requisition_lines on public.requisition_items;
--   drop function public.guard_demand_record(); drop function public.guard_requisition_lines();
--   drop function public.delete_demand_record(text, uuid); drop function public.update_requisition(uuid, text, text, jsonb);
--   grant delete, truncate on public.out_of_stock, public.customer_requests, public.requisitions to anon, authenticated;
--   grant truncate on public.requisition_items to anon, authenticated;
--   (the app's Edit and Delete then fail with "function not found"; deploy the previous app first.)
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Edits: processed records are frozen; provenance never changes ------------------------------------------------
create or replace function public.guard_demand_record() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  v_old   jsonb := to_jsonb(old);
  v_new   jsonb := to_jsonb(new);
  v_open  text[] := case tg_table_name when 'requisitions' then array['draft'] else array['open', 'pending'] end;
  v_links text[] := array['product_id', 'client_id'];
  v_key   text;
begin
  -- Only requests made as an API role are checked; functions running as their owner check the caller themselves.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  foreach v_key in array array['id', 'business_id', 'created_at', 'created_by', 'added_by'] loop
    if v_old ? v_key and (v_new -> v_key) is distinct from (v_old -> v_key) then
      raise exception 'DEMAND_FIXED: % of a demand record cannot be changed', v_key using errcode = '42501';
    end if;
  end loop;

  if not (coalesce(old.status, '') = any (v_open)) and (v_new - v_links) is distinct from (v_old - v_links) then
    raise exception 'DEMAND_LOCKED: this record is %; it is kept as history and cannot be changed', old.status
      using errcode = '55000';
  end if;

  return new;
end $$;
revoke all on function public.guard_demand_record() from public, anon, authenticated;

drop trigger if exists guard_demand_record on public.out_of_stock;
create trigger guard_demand_record before update on public.out_of_stock
  for each row execute function public.guard_demand_record();
drop trigger if exists guard_demand_record on public.customer_requests;
create trigger guard_demand_record before update on public.customer_requests
  for each row execute function public.guard_demand_record();
drop trigger if exists guard_demand_record on public.requisitions;
create trigger guard_demand_record before update on public.requisitions
  for each row execute function public.guard_demand_record();

-- 2. The lines of a requisition change only while it is a draft --------------------------------------------------
create or replace function public.guard_requisition_lines() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  v_ids uuid[];
begin
  if current_user not in ('authenticated', 'anon') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  v_ids := case tg_op
             when 'INSERT' then array[new.requisition_id]
             when 'DELETE' then array[old.requisition_id]
             else array[old.requisition_id, new.requisition_id]
           end;
  -- A parent already gone (the cascade from deleting a draft) has nothing left to protect.
  if exists (select 1 from public.requisitions r where r.id = any (v_ids) and r.status is distinct from 'draft') then
    raise exception 'DEMAND_LOCKED: this requisition has been sent; its lines are kept as history and cannot be changed'
      using errcode = '55000';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end $$;
revoke all on function public.guard_requisition_lines() from public, anon, authenticated;

drop trigger if exists guard_requisition_lines on public.requisition_items;
create trigger guard_requisition_lines before insert or update or delete on public.requisition_items
  for each row execute function public.guard_requisition_lines();

-- 3. Delete: open records only, by the owner or a role allowed to delete, audited --------------------------------
create or replace function public.delete_demand_record(p_kind text, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_record   jsonb;
  v_business uuid;
  v_status   text;
  v_open     text[];
  v_lines    jsonb;
begin
  if auth.uid() is null then
    raise exception 'NOT_SIGNED_IN: sign in to delete demand records' using errcode = '42501';
  end if;

  if p_kind = 'out_of_stock' then
    select to_jsonb(x), x.business_id, x.status into v_record, v_business, v_status
      from public.out_of_stock x where x.id = p_id for update;
  elsif p_kind = 'customer_request' then
    select to_jsonb(x), x.business_id, x.status into v_record, v_business, v_status
      from public.customer_requests x where x.id = p_id for update;
  elsif p_kind = 'requisition' then
    select to_jsonb(x), x.business_id, x.status into v_record, v_business, v_status
      from public.requisitions x where x.id = p_id for update;
  else
    raise exception 'DEMAND_KIND: kind must be out_of_stock, customer_request or requisition' using errcode = '22023';
  end if;

  if v_record is null or not (v_business in (select public.current_business_ids())) then
    raise exception 'DEMAND_NOT_FOUND: that record was not found; it may already have been deleted' using errcode = 'P0002';
  end if;
  if not public.member_can_delete(v_business) then
    raise exception 'DELETE_NOT_ALLOWED: only the owner, or a role allowed to delete, can delete demand records'
      using errcode = '42501';
  end if;
  v_open := case p_kind when 'requisition' then array['draft'] else array['open', 'pending'] end;
  if not (coalesce(v_status, '') = any (v_open)) then
    raise exception 'DEMAND_LOCKED: this record is %; it is kept as history and cannot be deleted', v_status
      using errcode = '55000';
  end if;

  if p_kind = 'requisition' then
    select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at, i.id), '[]') into v_lines
      from public.requisition_items i where i.requisition_id = p_id;
  end if;

  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(v_business) then 'owner' else 'staff' end, v_business,
          'demand.' || p_kind || '.deleted', p_kind, p_id,
          jsonb_strip_nulls(jsonb_build_object('record', v_record, 'lines', v_lines)));

  if p_kind = 'out_of_stock' then
    delete from public.out_of_stock where id = p_id;
  elsif p_kind = 'customer_request' then
    delete from public.customer_requests where id = p_id;
  else
    delete from public.requisitions where id = p_id;   -- its lines go with it (ON DELETE CASCADE)
  end if;

  return jsonb_build_object('deleted', p_id, 'kind', p_kind);
end $$;
revoke all on function public.delete_demand_record(text, uuid) from public, anon;
grant execute on function public.delete_demand_record(text, uuid) to authenticated;

-- 4. Edit a draft requisition: parent and lines in one transaction -----------------------------------------------
create or replace function public.update_requisition(
  p_requisition_id uuid,
  p_supplier_name text,
  p_note text default null,
  p_items jsonb default '[]'
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_status text;
  v_item   jsonb;
begin
  select status into v_status from requisitions where id = p_requisition_id for update;
  if not found then
    raise exception 'DEMAND_NOT_FOUND: that requisition was not found; it may already have been deleted' using errcode = 'P0002';
  end if;
  if v_status is distinct from 'draft' then
    raise exception 'DEMAND_LOCKED: this requisition is %; it is kept as history and cannot be changed', v_status
      using errcode = '55000';
  end if;
  if coalesce(btrim(p_supplier_name), '') = '' then
    raise exception 'DEMAND_SUPPLIER_REQUIRED: enter the supplier name' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_items, '[]')) is distinct from 'array'
     or not exists (select 1 from jsonb_array_elements(p_items) e where coalesce(btrim(e ->> 'product_name'), '') <> '') then
    raise exception 'DEMAND_LINES_REQUIRED: add at least one item with a product name' using errcode = '22023';
  end if;

  update requisitions set supplier_name = btrim(p_supplier_name), note = p_note where id = p_requisition_id;

  delete from requisition_items where requisition_id = p_requisition_id;
  for v_item in select * from jsonb_array_elements(p_items)
  loop
    continue when coalesce(btrim(v_item ->> 'product_name'), '') = '';
    insert into requisition_items (requisition_id, product_name, quantity, cost, unit)
    values (
      p_requisition_id,
      btrim(v_item ->> 'product_name'),
      nullif(v_item ->> 'quantity', ''),
      nullif(v_item ->> 'cost', '')::numeric,
      coalesce(v_item ->> 'unit', 'unit')
    );
  end loop;

  return p_requisition_id;
end $$;
revoke all on function public.update_requisition(uuid, text, text, jsonb) from public, anon;
grant execute on function public.update_requisition(uuid, text, text, jsonb) to authenticated;

-- 5. Deleting goes through delete_demand_record only --------------------------------------------------------------
revoke delete, truncate on public.out_of_stock, public.customer_requests, public.requisitions from anon, authenticated;
revoke truncate on public.requisition_items from anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- VERIFY AFTER APPLYING (re-read the live catalog, do not trust the DDL):
--   1. Triggers: select tgrelid::regclass, tgname from pg_trigger where tgname in ('guard_demand_record',
--      'guard_requisition_lines'); expect out_of_stock, customer_requests, requisitions, requisition_items.
--   2. Grants: information_schema.role_table_grants for anon/authenticated on the four tables: no DELETE on the three
--      parents, no TRUNCATE on any; SELECT, INSERT, UPDATE kept; requisition_items keeps DELETE.
--   3. proacl of delete_demand_record and update_requisition: postgres, authenticated, service_role only (Supabase
--      can re-grant anon on create; the revoke above must have stuck). The two trigger functions: no anon or
--      authenticated EXECUTE.
--   4. Row counts unchanged (84/6, 9/2, 7/2, 116 lines on 2026-12-07, plus whatever was added since).
--   5. Probe in one DO block that raises at the end, on the QA test pharmacy: a role without canDelete is refused
--      DELETE_NOT_ALLOWED; the owner deletes a pending out-of-stock entry (one audit_log row with the record); editing
--      a fulfilled request is refused DEMAND_LOCKED; update_requisition on a draft replaces its lines; on a sent one
--      DEMAND_LOCKED; a plain DELETE as authenticated is refused (permission denied).
-- ─────────────────────────────────────────────────────────────────────────────
