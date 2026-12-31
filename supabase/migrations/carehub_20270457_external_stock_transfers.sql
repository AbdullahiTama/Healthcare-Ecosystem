-- carehub_20270457_external_stock_transfers  (Faizal Pharmacy feedback, feature 7)
--
-- WHY: goods given to another, independent business on consignment had no place in CareHub. A sale is wrong (nothing is sold
-- yet) and a branch transfer is wrong (the other business is not a branch).
--
-- WHAT
--   external_businesses          who goods are sent to: name, address, contact. Private to the sending business.
--   external_transfers / _lines  the document, with a counter per state on each line. Once acknowledged, a CHECK holds
--                                qty = held + sold + returned + return pending + damaged + missing + disputed.
--   external_transfer_events     append-only: every movement (from state, to state, quantity), amount and step, with who and when.
--   external_transfer_returns    goods coming back; stock is added only when the return is checked in.
--   external_transfer_payments   money received; a wrong one is voided with a reason, never edited.
--   external_transfer_requests   request keys: a repeated request returns the first answer and changes nothing.
-- Steps: draft -> pending_dispatch -> dispatched -> awaiting_receipt -> received -> partially_reconciled -> fully_reconciled;
-- cancelled from any step before receipt. Stock leaves at dispatch and comes back at cancellation or a checked-in return, only
-- through apply_stock_change ('transfer'). Nothing is written to sales, debts or the branch transfer tables.
-- Amount due = units sold x the agreed settlement price of the line, plus recorded adjustments.
--
-- SECURITY
--   * No table grants at all: every read and write is a function below, which checks the business and the permission. Owner, or a
--     role with canViewExternalTransfers / canManageExternalTransfers / canApproveExternalTransfers (dispatch, cancel, check in
--     returns, amount adjustments) / canRecordExternalPayments. The last three imply viewing.
--   * Cost prices only to people who may see costs.
--   * The receiving business is just a name, unless it enters a one-time code the sender gives it. The code is stored hashed,
--     expires in 14 days and links ONE transfer. The receiver then sees products, quantities, settlement prices and amounts of that
--     transfer, never costs, selling prices, stock, notes or staff names, and can acknowledge receipt. The sender can end it.
-- EXISTING DATA: none touched. ORDER: any time after carehub_20270302. The app hides the screen's data until this is applied.
-- ROLLBACK: drop the functions, then the seven tables. Stock already moved keeps its stock_movements rows.
-- STATUS: APPLIED 2026-12-31 (version 20261231194338) at the owner's request, after a rolled-back trial on live data. Live function bodies md5-match this file. Tested by scripts/db-tests/externalTransfers.pglite.mjs.

create table if not exists public.external_businesses (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 200),
  address text, contact_name text, phone text, email text,
  created_by uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create unique index if not exists external_businesses_name on public.external_businesses (business_id, lower(btrim(name)));

create table if not exists public.external_transfers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  reference text not null unique,
  status text not null default 'draft' check (status in ('draft', 'pending_dispatch', 'dispatched', 'awaiting_receipt', 'received',
    'partially_reconciled', 'fully_reconciled', 'cancelled')),
  party_id uuid not null references public.external_businesses(id),
  party_name text not null, party_address text, contact_name text, contact_phone text, contact_email text,
  transfer_date date not null, notes text,
  receiver_business_id uuid references public.businesses(id) on delete set null,
  invite_hash text, invite_expires_at timestamptz,
  received_by_name text, receipt_reference text, received_on date, receipt_note text, receipt_side text check (receipt_side in ('sender', 'receiver')),
  cancel_reason text,
  amount_adjusted numeric(14,2) not null default 0,
  amount_due numeric(14,2) not null default 0 check (amount_due >= 0),
  amount_paid numeric(14,2) not null default 0 check (amount_paid >= 0),
  created_by uuid, created_by_name text, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists external_transfers_recent on public.external_transfers (business_id, created_at desc);
create index if not exists external_transfers_party on public.external_transfers (party_id);
create index if not exists external_transfers_receiver on public.external_transfers (receiver_business_id) where receiver_business_id is not null;
create unique index if not exists external_transfers_invite on public.external_transfers (invite_hash) where invite_hash is not null;

create table if not exists public.external_transfer_lines (
  id uuid primary key default gen_random_uuid(),
  transfer_id uuid not null references public.external_transfers(id) on delete cascade,
  business_id uuid not null,
  position integer not null,
  product_id uuid not null,              -- no foreign key: the record outlives a deleted or merged product
  batch_id uuid, batch_number text, expiry_date date,
  product_name text not null,
  unit_cost numeric, selling_price numeric,
  settlement_price numeric(14,2) not null check (settlement_price between 0 and 1000000000),
  qty integer not null check (qty between 1 and 1000000),
  qty_received integer,                  -- arrived in good order, as acknowledged; never changed afterwards
  qty_held integer not null default 0 check (qty_held >= 0),
  qty_sold integer not null default 0 check (qty_sold >= 0),
  qty_returned integer not null default 0 check (qty_returned >= 0),
  qty_return_pending integer not null default 0 check (qty_return_pending >= 0),
  qty_damaged integer not null default 0 check (qty_damaged >= 0),
  qty_missing integer not null default 0 check (qty_missing >= 0),
  qty_disputed integer not null default 0 check (qty_disputed >= 0),
  constraint external_transfer_lines_conserved check (
    qty_held + qty_sold + qty_returned + qty_return_pending + qty_damaged + qty_missing + qty_disputed = case when qty_received is null then 0 else qty end)
);
create index if not exists external_transfer_lines_transfer on public.external_transfer_lines (transfer_id, position);
create index if not exists external_transfer_lines_product on public.external_transfer_lines (business_id, product_id);
create unique index if not exists external_transfer_lines_once on public.external_transfer_lines
  (transfer_id, product_id, coalesce(batch_id, '00000000-0000-0000-0000-000000000000'::uuid));

create table if not exists public.external_transfer_returns (
  id uuid primary key default gen_random_uuid(),
  transfer_id uuid not null references public.external_transfers(id) on delete cascade,
  line_id uuid not null references public.external_transfer_lines(id) on delete cascade,
  business_id uuid not null,
  status text not null default 'pending' check (status in ('pending', 'checked_in')),
  qty integer not null check (qty > 0),
  condition text not null check (condition in ('good', 'damaged', 'expired', 'opened')),
  reason text not null, return_date date not null, expiry_date date,
  qty_restocked integer, qty_written_off integer, qty_not_received integer,
  check_note text,
  requested_by uuid, requested_by_name text, requested_at timestamptz not null default now(),
  checked_by uuid, checked_by_name text, checked_at timestamptz,
  check (status = 'pending' or qty_restocked + qty_written_off + qty_not_received = qty)
);
create index if not exists external_transfer_returns_transfer on public.external_transfer_returns (transfer_id, requested_at);

create table if not exists public.external_transfer_payments (
  id uuid primary key default gen_random_uuid(),
  transfer_id uuid not null references public.external_transfers(id) on delete cascade,
  business_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  method text not null, reference text, paid_on date not null, note text,
  recorded_by uuid, recorded_by_name text, created_at timestamptz not null default now(),
  voided_at timestamptz, voided_by uuid, voided_by_name text, void_reason text
);
create index if not exists external_transfer_payments_transfer on public.external_transfer_payments (transfer_id, created_at);

create table if not exists public.external_transfer_events (
  id bigint generated always as identity primary key,
  transfer_id uuid not null references public.external_transfers(id) on delete cascade,
  business_id uuid not null,
  line_id uuid, product_name text,
  kind text not null,
  from_state text, to_state text, qty integer check (qty > 0),
  amount numeric(14,2),
  note text, happened_on date,
  side text not null default 'sender' check (side in ('sender', 'receiver')),
  actor_id uuid, actor_name text, created_at timestamptz not null default now()
);
create index if not exists external_transfer_events_transfer on public.external_transfer_events (transfer_id, id);

create table if not exists public.external_transfer_requests (
  business_id uuid not null references public.businesses(id) on delete cascade,
  request_key text not null,
  action text not null, transfer_id uuid not null references public.external_transfers(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (business_id, request_key)
);

do $$ declare t text; begin
  foreach t in array array['external_businesses', 'external_transfers', 'external_transfer_lines', 'external_transfer_returns',
    'external_transfer_payments', 'external_transfer_events', 'external_transfer_requests'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;
end $$;

create or replace function public.external_transfer_events_append_only()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin raise exception 'external_transfer_events is append-only' using errcode = '42501'; end $$;
drop trigger if exists external_transfer_events_append_only on public.external_transfer_events;
create trigger external_transfer_events_append_only before update on public.external_transfer_events
  for each row execute function public.external_transfer_events_append_only();

-- ── Who may do what ──
create or replace function public.external_transfer_can(p_business_id uuid, p_what text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and p_business_id in (select public.current_business_ids()) and (
    public.is_business_owner(p_business_id)
    or exists (
      select 1 from public.staff s join public.roles r on r.business_id = s.business_id and r.name = s.role
       where s.business_id = p_business_id and s.status = 'active' and lower(s.email) = lower(btrim(auth.email()))
         and case p_what
           when 'manage' then r.permissions ->> 'canManageExternalTransfers' = 'true'
           when 'approve' then r.permissions ->> 'canApproveExternalTransfers' = 'true'
           when 'pay' then r.permissions ->> 'canRecordExternalPayments' = 'true'
           when 'view' then 'true' in (r.permissions ->> 'canViewExternalTransfers', r.permissions ->> 'canManageExternalTransfers',
                                       r.permissions ->> 'canApproveExternalTransfers', r.permissions ->> 'canRecordExternalPayments')
           else false end))
$$;

create or replace function public.external_transfer_need(p_business_id uuid, p_what text)
returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if coalesce(public.external_transfer_can(p_business_id, p_what), false) then return; end if;
  raise exception '%', case p_what
    when 'manage' then 'Your role cannot manage external stock transfers.'
    when 'approve' then 'Your role cannot approve external stock transfers. Ask the owner or someone who can.'
    when 'pay' then 'Your role cannot record payments for external stock transfers.'
    else 'Your role cannot see external stock transfers.' end using errcode = '42501';
end $$;

-- ── Internal helpers (no one outside these functions can call them) ──
create or replace function public.external_transfer_actor(p_business_id uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select a.staff_name from public.pos_actor(p_business_id) a limit 1), 'CareHub')
$$;

-- The transfer, locked, when it belongs to the sender. Anything else reads as not found.
create or replace function public.external_transfer_lock(p_business_id uuid, p_id uuid, p_what text)
returns public.external_transfers language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.external_transfers%rowtype;
begin
  perform public.external_transfer_need(p_business_id, p_what);
  select * into t from public.external_transfers where id = p_id and business_id = p_business_id for update;
  if not found then raise exception 'This transfer was not found.' using errcode = '22023'; end if;
  return t;
end $$;

-- True when this request was already carried out (the caller then changes nothing). Called with the transfer locked, so two copies
-- of one request cannot both pass.
create or replace function public.external_transfer_seen(p_business_id uuid, p_key text, p_action text, p_id uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.external_transfer_requests%rowtype;
begin
  if length(coalesce(p_key, '')) not between 8 and 200 then raise exception 'The request reference is missing. Reload the page and try again.' using errcode = '22023'; end if;
  select * into r from public.external_transfer_requests where business_id = p_business_id and request_key = p_key;
  if found then
    if r.action <> p_action or r.transfer_id <> p_id then
      raise exception 'This request reference was already used for something else. Reload the page and try again.' using errcode = '22023';
    end if;
    return true;
  end if;
  insert into public.external_transfer_requests (business_id, request_key, action, transfer_id) values (p_business_id, p_key, p_action, p_id);
  return false;
end $$;

create or replace function public.external_transfer_log(t public.external_transfers, p_kind text, p_side text default 'sender', p_line uuid default null,
  p_from text default null, p_to text default null, p_qty integer default null, p_amount numeric default null, p_note text default null,
  p_on date default null, p_actor text default null)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.external_transfer_events (transfer_id, business_id, line_id, product_name, kind, from_state, to_state, qty, amount, note, happened_on, side, actor_id, actor_name)
  values (t.id, t.business_id, p_line, (select product_name from public.external_transfer_lines where id = p_line), p_kind, p_from, p_to, p_qty, p_amount,
    nullif(btrim(p_note), ''), p_on, p_side, auth.uid(), coalesce(p_actor, public.external_transfer_actor(t.business_id)))
$$;

create or replace function public.external_transfer_audit(t public.external_transfers, p_action text, p_meta jsonb default '{}')
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(t.business_id) then 'owner' else 'staff' end, t.business_id, 'external_transfer.' || p_action,
    'external_transfer', t.id, jsonb_build_object('reference', t.reference, 'receiver', t.party_name, 'staff_name', public.external_transfer_actor(t.business_id)) || p_meta)
$$;

-- Amounts and status worked out from the lines and payments. The only place either is written after receipt.
create or replace function public.external_transfer_refresh(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.external_transfers%rowtype; v_open bigint; v_moved bigint; v_sold numeric; v_paid numeric;
begin
  select * into t from public.external_transfers where id = p_id for update;
  select coalesce(sum(qty_held + qty_return_pending + qty_disputed), 0), coalesce(sum(qty_sold + qty_returned), 0), coalesce(sum(qty_sold * settlement_price), 0)
    into v_open, v_moved, v_sold from public.external_transfer_lines where transfer_id = p_id;
  select coalesce(sum(amount), 0) into v_paid from public.external_transfer_payments where transfer_id = p_id and voided_at is null;
  if v_sold + t.amount_adjusted < 0 then raise exception 'The adjustments would make the amount due less than zero.' using errcode = '22023'; end if;
  update public.external_transfers set amount_due = v_sold + amount_adjusted, amount_paid = v_paid, updated_at = now(),
    status = case when status not in ('received', 'partially_reconciled', 'fully_reconciled') then status
                  when v_open = 0 then 'fully_reconciled' when v_moved > 0 then 'partially_reconciled' else 'received' end
   where id = p_id returning * into t;
  return jsonb_build_object('id', t.id, 'reference', t.reference, 'status', t.status, 'amount_due', t.amount_due, 'amount_paid', t.amount_paid);
end $$;

create or replace function public.external_transfer_day(p_text text, p_label text)
returns date language plpgsql stable set search_path = public, pg_temp as $$
declare d date;
begin
  begin d := coalesce(nullif(p_text, '')::date, (now() at time zone 'Africa/Lagos')::date);
  exception when others then raise exception '% is not a valid date.', p_label using errcode = '22023'; end;
  if d > (now() at time zone 'Africa/Lagos')::date then raise exception '% cannot be in the future.', p_label using errcode = '22023'; end if;
  return d;
end $$;

create or replace function public.external_transfer_int(p_text text, p_default integer)
returns integer language plpgsql immutable set search_path = public, pg_temp as $$
begin
  if nullif(p_text, '') is null then return p_default; end if;
  if p_text !~ '^\d{1,7}$' then raise exception 'Quantities must be whole numbers of 0 or more.' using errcode = '22023'; end if;
  return p_text::integer;
end $$;

-- The product a line's goods go back to: the one they came from, or the product it was merged into since.
create or replace function public.external_transfer_product(p_business_id uuid, p_product_id uuid)
returns uuid language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v uuid := p_product_id; v_next uuid; i integer;
begin
  for i in 1..10 loop
    if exists (select 1 from public.products where id = v and business_id = p_business_id) then return v; end if;
    if to_regclass('public.merged_products') is null then return null; end if;
    execute 'select keeper_id from public.merged_products where business_id = $1 and product_id = $2 and restored_at is null order by merged_at desc limit 1' into v_next using p_business_id, v;
    if v_next is null then return null; end if;
    v := v_next;
  end loop;
  return null;
end $$;

create or replace function public.external_transfer_restock(t public.external_transfers, l public.external_transfer_lines, p_qty integer, p_source text, p_key text, p_reason text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_product uuid := public.external_transfer_product(t.business_id, l.product_id);
begin
  if v_product is null then
    raise exception '% is no longer in Inventory. Bring it back from Recently deleted first, then try again.', l.product_name using errcode = '22023';
  end if;
  if l.batch_id is not null and not exists (select 1 from public.stock_batches where id = l.batch_id and business_id = t.business_id and product_id = v_product) then
    raise exception 'The batch of % is no longer in Inventory, so it cannot be put back.', l.product_name using errcode = '22023';
  end if;
  perform public.apply_stock_change(t.business_id, v_product, p_qty, 'transfer', l.batch_id, p_source, t.id::text, l.id::text, p_reason, p_key,
    public.external_transfer_actor(t.business_id));
end $$;

-- ── Writing a transfer ──
create or replace function public.save_external_transfer(p_business_id uuid, p_id uuid, p_data jsonb, p_request_key text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.external_transfers%rowtype; v_party public.external_businesses%rowtype; v_name text := btrim(coalesce(p_data -> 'party' ->> 'name', ''));
  e jsonb; v_prod public.products%rowtype; v_batch public.stock_batches%rowtype; v_qty integer; v_price numeric; n integer := 0; v_date date; v_new boolean := p_id is null;
  v_req public.external_transfer_requests%rowtype;
begin
  perform public.external_transfer_need(p_business_id, 'manage');
  if v_new then
    perform pg_advisory_xact_lock(hashtextextended('external_transfer:' || p_business_id || ':' || coalesce(p_request_key, ''), 0));
    select * into v_req from public.external_transfer_requests where business_id = p_business_id and request_key = p_request_key;
    if found then
      if v_req.action <> 'create' then raise exception 'This request reference was already used for something else. Reload the page and try again.' using errcode = '22023'; end if;
      return public.external_transfer_refresh(v_req.transfer_id);
    end if;
  else
    t := public.external_transfer_lock(p_business_id, p_id, 'manage');
    if public.external_transfer_seen(p_business_id, p_request_key, 'edit', p_id) then return public.external_transfer_refresh(p_id); end if;
    if t.status not in ('draft', 'pending_dispatch') then raise exception 'Only a transfer that has not left yet can be changed.' using errcode = '22023'; end if;
  end if;
  if v_name = '' then raise exception 'Enter the name of the receiving business.' using errcode = '22023'; end if;
  if length(v_name) > 200 then raise exception 'The business name is too long.' using errcode = '22023'; end if;
  if jsonb_typeof(p_data -> 'lines') is distinct from 'array' or jsonb_array_length(p_data -> 'lines') = 0 then raise exception 'Add at least one product.' using errcode = '22023'; end if;
  if jsonb_array_length(p_data -> 'lines') > 200 then raise exception 'A transfer can hold up to 200 products. Split it into two.' using errcode = '22023'; end if;
  begin v_date := coalesce(nullif(p_data ->> 'transfer_date', '')::date, (now() at time zone 'Africa/Lagos')::date);
  exception when others then raise exception 'The transfer date is not valid.' using errcode = '22023'; end;

  insert into public.external_businesses as b (business_id, name, address, contact_name, phone, email, created_by)
  values (p_business_id, v_name, nullif(btrim(p_data -> 'party' ->> 'address'), ''), nullif(btrim(p_data -> 'party' ->> 'contact_name'), ''),
          nullif(btrim(p_data -> 'party' ->> 'phone'), ''), nullif(btrim(p_data -> 'party' ->> 'email'), ''), auth.uid())
  on conflict (business_id, lower(btrim(name))) do update set address = coalesce(excluded.address, b.address), contact_name = coalesce(excluded.contact_name, b.contact_name),
    phone = coalesce(excluded.phone, b.phone), email = coalesce(excluded.email, b.email), updated_at = now()
  returning * into v_party;

  if v_new then
    insert into public.external_transfers (business_id, reference, party_id, party_name, transfer_date, created_by, created_by_name)
    values (p_business_id, 'EXT-' || to_char(now() at time zone 'Africa/Lagos', 'YYMMDD') || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 6)),
            v_party.id, v_party.name, v_date, auth.uid(), public.external_transfer_actor(p_business_id))
    returning * into t;
    insert into public.external_transfer_requests (business_id, request_key, action, transfer_id)
      select p_business_id, p_request_key, 'create', t.id where length(coalesce(p_request_key, '')) between 8 and 200;
    if not found then raise exception 'The request reference is missing. Reload the page and try again.' using errcode = '22023'; end if;
  end if;
  -- An edited transfer goes back to draft: what was submitted for dispatch is no longer what is written here.
  update public.external_transfers set status = 'draft', party_id = v_party.id, party_name = v_party.name,
    party_address = nullif(btrim(p_data -> 'party' ->> 'address'), ''), contact_name = nullif(btrim(p_data -> 'party' ->> 'contact_name'), ''),
    contact_phone = nullif(btrim(p_data -> 'party' ->> 'phone'), ''), contact_email = nullif(btrim(p_data -> 'party' ->> 'email'), ''),
    transfer_date = v_date, notes = nullif(btrim(p_data ->> 'notes'), '') where id = t.id returning * into t;

  delete from public.external_transfer_lines where transfer_id = t.id;
  for e in select * from jsonb_array_elements(p_data -> 'lines') loop
    n := n + 1; v_batch := null;
    begin select * into v_prod from public.products where id = (e ->> 'product_id')::uuid and business_id = p_business_id;
    exception when invalid_text_representation then v_prod.id := null; end;
    if v_prod.id is null then raise exception 'Product % on this transfer is not in your inventory.', n using errcode = '22023'; end if;
    if coalesce(v_prod.category, '') = 'Services' then raise exception '% is a service and cannot be transferred.', v_prod.name using errcode = '22023'; end if;
    v_qty := public.external_transfer_int(e ->> 'qty', 0);
    if v_qty < 1 or v_qty > 1000000 then raise exception 'Enter a quantity of 1 or more for %.', v_prod.name using errcode = '22023'; end if;
    if coalesce(e ->> 'settlement_price', '') !~ '^\d{1,10}(\.\d{1,2})?$' then raise exception 'Enter the agreed settlement price for %.', v_prod.name using errcode = '22023'; end if;
    v_price := (e ->> 'settlement_price')::numeric;
    if v_price > 1000000000 then raise exception 'The settlement price for % is too high.', v_prod.name using errcode = '22023'; end if;
    if v_prod.tracking_mode <> 'none' then
      begin select * into v_batch from public.stock_batches where id = (e ->> 'batch_id')::uuid and business_id = p_business_id and product_id = v_prod.id;
      exception when invalid_text_representation then v_batch.id := null; end;
      if v_batch.id is null then raise exception 'Choose the batch of % to send.', v_prod.name using errcode = '22023'; end if;
    end if;
    if exists (select 1 from public.external_transfer_lines where transfer_id = t.id and product_id = v_prod.id and batch_id is not distinct from v_batch.id) then
      raise exception '% is listed twice. Combine the quantities.', v_prod.name using errcode = '22023';
    end if;
    if v_qty > coalesce(case when v_batch.id is null then v_prod.stock else v_batch.quantity end, 0) then
      raise exception 'Only % of % available.', greatest(coalesce(case when v_batch.id is null then v_prod.stock else v_batch.quantity end, 0), 0), v_prod.name using errcode = '22023';
    end if;
    insert into public.external_transfer_lines (transfer_id, business_id, position, product_id, batch_id, batch_number, expiry_date, product_name, unit_cost, selling_price, settlement_price, qty)
    values (t.id, p_business_id, n, v_prod.id, v_batch.id, v_batch.batch_number, case when v_batch.id is null then nullif(to_jsonb(v_prod) ->> 'expiry_date', '')::date else v_batch.expiry_date end,
            v_prod.name, v_prod.cost_price, v_prod.price, v_price, v_qty);
  end loop;
  perform public.external_transfer_log(t, case when v_new then 'created' else 'edited' end, p_note => n || case when n = 1 then ' product' else ' products' end);
  return public.external_transfer_refresh(t.id);
end $$;

-- submit | dispatch | delivered | cancel
create or replace function public.move_external_transfer(p_business_id uuid, p_id uuid, p_action text, p_note text, p_request_key text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.external_transfers%rowtype; l public.external_transfer_lines%rowtype; v_have integer; v_name text; v_prev text;
begin
  if p_action is null or p_action not in ('submit', 'dispatch', 'delivered', 'cancel') then raise exception 'Unknown step.' using errcode = '22023'; end if;
  t := public.external_transfer_lock(p_business_id, p_id, case when p_action = 'dispatch' then 'approve' else 'manage' end);
  if p_action = 'cancel' and t.status in ('dispatched', 'awaiting_receipt') then perform public.external_transfer_need(p_business_id, 'approve'); end if;
  if public.external_transfer_seen(p_business_id, p_request_key, p_action, p_id) then return public.external_transfer_refresh(p_id); end if;
  v_prev := t.status;

  if p_action = 'submit' then
    if t.status <> 'draft' then raise exception 'Only a draft can be submitted.' using errcode = '22023'; end if;
    update public.external_transfers set status = 'pending_dispatch' where id = p_id;
    perform public.external_transfer_log(t, 'submitted', p_note => p_note);

  elsif p_action = 'dispatch' then
    if t.status not in ('draft', 'pending_dispatch') then raise exception 'This transfer has already left.' using errcode = '22023'; end if;
    -- Products are locked in one order, so two dispatches at once cannot block each other.
    for l in select * from public.external_transfer_lines where transfer_id = p_id order by product_id, batch_id loop
      select p.name, case when l.batch_id is null then p.stock else (select b.quantity from public.stock_batches b where b.id = l.batch_id and b.product_id = p.id) end
        into v_name, v_have from public.products p where p.id = l.product_id and p.business_id = p_business_id for update;
      if not found then raise exception '% is no longer in Inventory. Edit the transfer.', l.product_name using errcode = '22023'; end if;
      if coalesce(v_have, 0) < l.qty then
        raise exception 'Only % of % available, and this transfer sends %.', greatest(coalesce(v_have, 0), 0), v_name, l.qty using errcode = '22023';
      end if;
      perform public.apply_stock_change(p_business_id, l.product_id, -l.qty, 'transfer', l.batch_id, 'external_transfer_out', p_id::text, l.id::text,
        'Sent on consignment to ' || t.party_name || ' · ' || t.reference, 'external:' || l.id || ':out', public.external_transfer_actor(p_business_id));
      perform public.external_transfer_log(t, 'moved', p_line => l.id, p_from => 'available', p_to => 'in_transit', p_qty => l.qty);
    end loop;
    update public.external_transfers set status = 'dispatched' where id = p_id;
    perform public.external_transfer_log(t, 'dispatched', p_note => p_note);
    perform public.external_transfer_audit(t, 'dispatched');

  elsif p_action = 'delivered' then
    if t.status <> 'dispatched' then raise exception 'Only a dispatched transfer can be marked as delivered.' using errcode = '22023'; end if;
    update public.external_transfers set status = 'awaiting_receipt' where id = p_id;
    perform public.external_transfer_log(t, 'delivered', p_note => p_note);

  else
    if t.status not in ('draft', 'pending_dispatch', 'dispatched', 'awaiting_receipt') then
      raise exception 'A transfer that was received cannot be cancelled. Record a return instead.' using errcode = '22023';
    end if;
    if nullif(btrim(p_note), '') is null then raise exception 'Say why the transfer is cancelled.' using errcode = '22023'; end if;
    if t.status in ('dispatched', 'awaiting_receipt') then
      for l in select * from public.external_transfer_lines where transfer_id = p_id order by product_id, batch_id loop
        perform public.external_transfer_restock(t, l, l.qty, 'external_transfer_cancel', 'external:' || l.id || ':cancel', 'Transfer ' || t.reference || ' cancelled; stock back');
        perform public.external_transfer_log(t, 'moved', p_line => l.id, p_from => 'in_transit', p_to => 'available', p_qty => l.qty);
      end loop;
    end if;
    update public.external_transfers set status = 'cancelled', cancel_reason = btrim(p_note), invite_hash = null, invite_expires_at = null where id = p_id;
    perform public.external_transfer_log(t, 'cancelled', p_note => p_note);
    perform public.external_transfer_audit(t, 'cancelled', jsonb_build_object('reason', btrim(p_note), 'was', v_prev));
  end if;
  return public.external_transfer_refresh(p_id);
end $$;

-- Receipt, recorded by the sender or by the linked receiver (p_business_id says which business is acting).
-- p_data: { name, reference, date, note, lines: [{ line_id, received, damaged, missing, disputed }] }. A line left out arrived in full.
create or replace function public.acknowledge_external_transfer(p_business_id uuid, p_id uuid, p_data jsonb, p_request_key text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.external_transfers%rowtype; l public.external_transfer_lines%rowtype; e jsonb; v_side text; v_name text := btrim(coalesce(p_data ->> 'name', ''));
  v_got integer; v_bad integer; v_gone integer; v_dis integer; v_on date; v_off integer := 0; r jsonb;
begin
  perform public.external_transfer_need(p_business_id, 'manage');
  select * into t from public.external_transfers where id = p_id and p_business_id in (business_id, receiver_business_id) for update;
  if not found then raise exception 'This transfer was not found.' using errcode = '22023'; end if;
  v_side := case when t.business_id = p_business_id then 'sender' else 'receiver' end;
  if public.external_transfer_seen(p_business_id, p_request_key, 'acknowledge', p_id) then
    r := public.external_transfer_refresh(p_id); return case when v_side = 'sender' then r else jsonb_build_object('id', p_id, 'status', r ->> 'status') end;
  end if;
  if t.status not in ('dispatched', 'awaiting_receipt') then raise exception 'Only goods on the way can be acknowledged.' using errcode = '22023'; end if;
  if v_name = '' then raise exception 'Enter the name of the person who received the goods.' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p_data -> 'lines', '[]')) x
              where not exists (select 1 from public.external_transfer_lines el where el.transfer_id = p_id and el.id::text = x ->> 'line_id')) then
    raise exception 'A product in this receipt is not on the transfer. Reload the page.' using errcode = '22023';
  end if;
  v_on := public.external_transfer_day(p_data ->> 'date', 'The date received');
  for l in select * from public.external_transfer_lines where transfer_id = p_id order by position loop
    select x into e from jsonb_array_elements(coalesce(p_data -> 'lines', '[]')) x where x ->> 'line_id' = l.id::text limit 1;
    if not found then e := null; end if;
    v_bad := public.external_transfer_int(e ->> 'damaged', 0); v_gone := public.external_transfer_int(e ->> 'missing', 0); v_dis := public.external_transfer_int(e ->> 'disputed', 0);
    v_got := public.external_transfer_int(e ->> 'received', l.qty - v_bad - v_gone - v_dis);
    if v_got < 0 or v_got + v_bad + v_gone + v_dis <> l.qty then
      raise exception 'For %, received, damaged, missing and disputed must add up to %.', l.product_name, l.qty using errcode = '22023';
    end if;
    update public.external_transfer_lines set qty_received = v_got, qty_held = v_got, qty_damaged = v_bad, qty_missing = v_gone, qty_disputed = v_dis where id = l.id;
    v_off := v_off + v_bad + v_gone + v_dis;
    for e in select jsonb_build_object('s', s, 'q', q) from (values ('held', v_got), ('damaged', v_bad), ('missing', v_gone), ('disputed', v_dis)) x(s, q) where q > 0 loop
      perform public.external_transfer_log(t, 'moved', v_side, l.id, 'in_transit', e ->> 's', (e ->> 'q')::integer, p_on => v_on, p_actor => case when v_side = 'receiver' then v_name end);
    end loop;
  end loop;
  update public.external_transfers set status = 'received', received_by_name = v_name, receipt_reference = nullif(btrim(p_data ->> 'reference'), ''), received_on = v_on,
    receipt_note = nullif(btrim(p_data ->> 'note'), ''), receipt_side = v_side where id = p_id;
  perform public.external_transfer_log(t, 'acknowledged', v_side, p_note => p_data ->> 'note', p_on => v_on, p_actor => case when v_side = 'receiver' then v_name end);
  if v_side = 'receiver' and to_regclass('public.staff_notifications') is not null then
    insert into public.staff_notifications (business_id, staff_id, is_owner, kind, title, body, link)
    values (t.business_id, null, true, 'external_transfer_received', t.party_name || ' confirmed ' || t.reference,
      case when v_off = 0 then 'Everything arrived.' else v_off || ' unit(s) damaged, missing or disputed. Open the transfer to see which.' end, '/dashboard/stock?tab=external&transfer=' || t.id);
  end if;
  r := public.external_transfer_refresh(p_id);
  return case when v_side = 'sender' then r else jsonb_build_object('id', p_id, 'status', r ->> 'status') end;
end $$;

-- One change of state for some units, checked against what is there. Used by sales, corrections and returns.
create or replace function public.external_transfer_shift(t public.external_transfers, p_line uuid, p_from text, p_to text, p_qty integer, p_kind text, p_note text, p_on date)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare l public.external_transfer_lines%rowtype; v_have integer;
begin
  select * into l from public.external_transfer_lines where id = p_line and transfer_id = t.id for update;
  if not found then raise exception 'That product is not on this transfer. Reload the page.' using errcode = '22023'; end if;
  if coalesce(p_qty, 0) < 1 then raise exception 'Enter a quantity of 1 or more for %.', l.product_name using errcode = '22023'; end if;
  v_have := (to_jsonb(l) ->> ('qty_' || p_from))::integer;
  if v_have < p_qty then
    raise exception 'Only % of % % at %.', v_have, l.product_name,
      case p_from when 'held' then 'still held' when 'sold' then 'recorded as sold' when 'return_pending' then 'on the way back' else p_from end, t.party_name using errcode = '22023';
  end if;
  execute format('update public.external_transfer_lines set %I = %I - $1, %I = %I + $1 where id = $2', 'qty_' || p_from, 'qty_' || p_from, 'qty_' || p_to, 'qty_' || p_to) using p_qty, p_line;
  perform public.external_transfer_log(t, p_kind, p_line => p_line, p_from => p_from, p_to => p_to, p_qty => p_qty, p_note => p_note, p_on => p_on);
end $$;

create or replace function public.external_transfer_open_for_records(t public.external_transfers)
returns void language plpgsql immutable set search_path = public, pg_temp as $$
begin
  if t.status not in ('received', 'partially_reconciled', 'fully_reconciled') then raise exception 'Confirm receipt of this transfer first.' using errcode = '22023'; end if;
end $$;

create or replace function public.record_external_sales(p_business_id uuid, p_id uuid, p_lines jsonb, p_date text, p_note text, p_request_key text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.external_transfers%rowtype; e jsonb; v_on date;
begin
  t := public.external_transfer_lock(p_business_id, p_id, 'manage');
  if public.external_transfer_seen(p_business_id, p_request_key, 'sales', p_id) then return public.external_transfer_refresh(p_id); end if;
  perform public.external_transfer_open_for_records(t);
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'Enter how many units were sold.' using errcode = '22023'; end if;
  v_on := public.external_transfer_day(p_date, 'The sale date');
  for e in select * from jsonb_array_elements(p_lines) loop
    perform public.external_transfer_shift(t, (e ->> 'line_id')::uuid, 'held', 'sold', public.external_transfer_int(e ->> 'qty', 0), 'sold', p_note, v_on);
  end loop;
  return public.external_transfer_refresh(p_id);
end $$;

-- A documented correction: units found damaged or missing later, a dispute opened or settled, or a sale recorded by mistake.
create or replace function public.correct_external_quantity(p_business_id uuid, p_id uuid, p_line_id uuid, p_from text, p_to text, p_qty integer, p_reason text, p_request_key text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.external_transfers%rowtype;
begin
  t := public.external_transfer_lock(p_business_id, p_id, 'manage');
  if public.external_transfer_seen(p_business_id, p_request_key, 'correct', p_id) then return public.external_transfer_refresh(p_id); end if;
  perform public.external_transfer_open_for_records(t);
  if not coalesce((p_from = 'sold' and p_to = 'held') or (p_from in ('held', 'damaged', 'missing', 'disputed') and p_to in ('held', 'damaged', 'missing', 'disputed') and p_from <> p_to), false) then
    raise exception 'That correction is not possible.' using errcode = '22023';
  end if;
  if nullif(btrim(p_reason), '') is null then raise exception 'Give the reason for this correction.' using errcode = '22023'; end if;
  perform public.external_transfer_shift(t, p_line_id, p_from, p_to, p_qty, 'corrected', p_reason, null);
  perform public.external_transfer_audit(t, 'quantity_corrected', jsonb_build_object('line_id', p_line_id, 'from', p_from, 'to', p_to, 'qty', p_qty, 'reason', btrim(p_reason)));
  return public.external_transfer_refresh(p_id);
end $$;

-- ── Returns ──
create or replace function public.request_external_return(p_business_id uuid, p_id uuid, p_data jsonb, p_request_key text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.external_transfers%rowtype; v_line uuid := (p_data ->> 'line_id')::uuid; v_qty integer := public.external_transfer_int(p_data ->> 'qty', 0); v_on date; v_exp date;
begin
  t := public.external_transfer_lock(p_business_id, p_id, 'manage');
  if public.external_transfer_seen(p_business_id, p_request_key, 'return', p_id) then return public.external_transfer_refresh(p_id); end if;
  perform public.external_transfer_open_for_records(t);
  if coalesce(p_data ->> 'condition', '') not in ('good', 'damaged', 'expired', 'opened') then raise exception 'Choose the condition of the returned goods.' using errcode = '22023'; end if;
  if nullif(btrim(p_data ->> 'reason'), '') is null then raise exception 'Give the reason for the return.' using errcode = '22023'; end if;
  v_on := public.external_transfer_day(p_data ->> 'date', 'The return date');
  begin v_exp := nullif(p_data ->> 'expiry_date', '')::date; exception when others then raise exception 'The expiry date is not valid.' using errcode = '22023'; end;
  perform public.external_transfer_shift(t, v_line, 'held', 'return_pending', v_qty, 'return_started', p_data ->> 'reason', v_on);
  insert into public.external_transfer_returns (transfer_id, line_id, business_id, qty, condition, reason, return_date, expiry_date, requested_by, requested_by_name)
  select p_id, v_line, p_business_id, v_qty, p_data ->> 'condition', btrim(p_data ->> 'reason'), v_on, coalesce(v_exp, l.expiry_date), auth.uid(), public.external_transfer_actor(p_business_id)
    from public.external_transfer_lines l where l.id = v_line;
  return public.external_transfer_refresh(p_id);
end $$;

-- Checking goods in: some go back into available stock, some are written off, and any that did not come go back to "held".
create or replace function public.check_in_external_return(p_business_id uuid, p_return_id uuid, p_restocked integer, p_written_off integer, p_note text, p_request_key text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.external_transfers%rowtype; r public.external_transfer_returns%rowtype; l public.external_transfer_lines%rowtype; v_not integer; v_id uuid; v_on date := (now() at time zone 'Africa/Lagos')::date;
begin
  perform public.external_transfer_need(p_business_id, 'approve');
  select transfer_id into v_id from public.external_transfer_returns where id = p_return_id and business_id = p_business_id;
  if v_id is null then raise exception 'This return was not found.' using errcode = '22023'; end if;
  t := public.external_transfer_lock(p_business_id, v_id, 'approve');
  if public.external_transfer_seen(p_business_id, p_request_key, 'check_in', v_id) then return public.external_transfer_refresh(v_id); end if;
  select * into r from public.external_transfer_returns where id = p_return_id for update;
  if r.status <> 'pending' then raise exception 'This return was already checked in.' using errcode = '22023'; end if;
  v_not := r.qty - coalesce(p_restocked, 0) - coalesce(p_written_off, 0);
  if coalesce(p_restocked, 0) < 0 or coalesce(p_written_off, 0) < 0 or v_not < 0 then raise exception 'The quantities cannot be more than the % returned.', r.qty using errcode = '22023'; end if;
  if coalesce(p_restocked, 0) > 0 then
    if r.condition <> 'good' then raise exception 'Goods returned % cannot go back into available stock.', r.condition using errcode = '22023'; end if;
    if r.expiry_date is not null and r.expiry_date < v_on then raise exception 'These goods have expired, so they cannot go back into available stock.' using errcode = '22023'; end if;
    select * into l from public.external_transfer_lines where id = r.line_id;
    perform public.external_transfer_restock(t, l, p_restocked, 'external_transfer_return', 'external:' || r.id || ':return', 'Returned by ' || t.party_name || ' · ' || t.reference);
    perform public.external_transfer_shift(t, r.line_id, 'return_pending', 'returned', p_restocked, 'returned_to_stock', p_note, v_on);
  end if;
  if coalesce(p_written_off, 0) > 0 then perform public.external_transfer_shift(t, r.line_id, 'return_pending', 'returned', p_written_off, 'returned_written_off', p_note, v_on); end if;
  if v_not > 0 then perform public.external_transfer_shift(t, r.line_id, 'return_pending', 'held', v_not, 'return_not_received', p_note, v_on); end if;
  update public.external_transfer_returns set status = 'checked_in', qty_restocked = coalesce(p_restocked, 0), qty_written_off = coalesce(p_written_off, 0), qty_not_received = v_not,
    check_note = nullif(btrim(p_note), ''), checked_by = auth.uid(), checked_by_name = public.external_transfer_actor(p_business_id), checked_at = now() where id = p_return_id;
  perform public.external_transfer_audit(t, 'return_checked_in', jsonb_build_object('restocked', coalesce(p_restocked, 0), 'written_off', coalesce(p_written_off, 0), 'not_received', v_not));
  return public.external_transfer_refresh(v_id);
end $$;

-- ── Money ──
create or replace function public.record_external_payment(p_business_id uuid, p_id uuid, p_data jsonb, p_request_key text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.external_transfers%rowtype; v_amount numeric; v_on date;
begin
  t := public.external_transfer_lock(p_business_id, p_id, 'pay');
  if public.external_transfer_seen(p_business_id, p_request_key, 'payment', p_id) then return public.external_transfer_refresh(p_id); end if;
  perform public.external_transfer_open_for_records(t);
  if coalesce(p_data ->> 'amount', '') !~ '^\d{1,12}(\.\d{1,2})?$' or (p_data ->> 'amount')::numeric <= 0 then raise exception 'Enter an amount above 0, with up to 2 decimals.' using errcode = '22023'; end if;
  v_amount := (p_data ->> 'amount')::numeric;
  if v_amount > t.amount_due - t.amount_paid then
    raise exception 'Only ₦% is outstanding. Record the units sold first if more is owed.', to_char(greatest(t.amount_due - t.amount_paid, 0), 'FM999,999,999,990.00') using errcode = '22023';
  end if;
  if nullif(btrim(p_data ->> 'method'), '') is null then raise exception 'Choose how it was paid.' using errcode = '22023'; end if;
  v_on := public.external_transfer_day(p_data ->> 'date', 'The payment date');
  insert into public.external_transfer_payments (transfer_id, business_id, amount, method, reference, paid_on, note, recorded_by, recorded_by_name)
  values (p_id, p_business_id, v_amount, left(btrim(p_data ->> 'method'), 60), nullif(btrim(p_data ->> 'reference'), ''), v_on, nullif(btrim(p_data ->> 'note'), ''), auth.uid(), public.external_transfer_actor(p_business_id));
  perform public.external_transfer_log(t, 'payment', p_amount => v_amount, p_note => btrim(p_data ->> 'method'), p_on => v_on);
  perform public.external_transfer_audit(t, 'payment_recorded', jsonb_build_object('amount', v_amount));
  return public.external_transfer_refresh(p_id);
end $$;

create or replace function public.void_external_payment(p_business_id uuid, p_payment_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.external_transfers%rowtype; p public.external_transfer_payments%rowtype;
begin
  perform public.external_transfer_need(p_business_id, 'pay');
  select * into p from public.external_transfer_payments where id = p_payment_id and business_id = p_business_id;
  if not found then raise exception 'This payment was not found.' using errcode = '22023'; end if;
  t := public.external_transfer_lock(p_business_id, p.transfer_id, 'pay');
  if nullif(btrim(p_reason), '') is null then raise exception 'Give the reason for removing this payment.' using errcode = '22023'; end if;
  update public.external_transfer_payments set voided_at = now(), voided_by = auth.uid(), voided_by_name = public.external_transfer_actor(p_business_id), void_reason = btrim(p_reason)
   where id = p_payment_id and voided_at is null;
  if found then
    perform public.external_transfer_log(t, 'payment_voided', p_amount => -p.amount, p_note => p_reason);
    perform public.external_transfer_audit(t, 'payment_voided', jsonb_build_object('amount', p.amount, 'reason', btrim(p_reason)));
  end if;
  return public.external_transfer_refresh(p.transfer_id);
end $$;

-- More (+) or less (-) owed than units sold x settlement price: an agreed discount, or a charge for lost goods.
create or replace function public.adjust_external_amount(p_business_id uuid, p_id uuid, p_amount numeric, p_reason text, p_request_key text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.external_transfers%rowtype;
begin
  t := public.external_transfer_lock(p_business_id, p_id, 'approve');
  if public.external_transfer_seen(p_business_id, p_request_key, 'adjust', p_id) then return public.external_transfer_refresh(p_id); end if;
  perform public.external_transfer_open_for_records(t);
  if p_amount is null or p_amount = 0 or p_amount <> round(p_amount, 2) or abs(p_amount) > 1000000000 then raise exception 'Enter an amount other than 0, with up to 2 decimals.' using errcode = '22023'; end if;
  if nullif(btrim(p_reason), '') is null then raise exception 'Give the reason for this adjustment.' using errcode = '22023'; end if;
  update public.external_transfers set amount_adjusted = amount_adjusted + p_amount where id = p_id;
  perform public.external_transfer_log(t, 'amount_adjusted', p_amount => p_amount, p_note => p_reason);
  perform public.external_transfer_audit(t, 'amount_adjusted', jsonb_build_object('amount', p_amount, 'reason', btrim(p_reason)));
  return public.external_transfer_refresh(p_id);
end $$;

-- ── The receiving business, when it uses CareHub ──
-- A new code each time (the earlier one stops working); the code itself is returned once and never stored.
create or replace function public.invite_external_receiver(p_business_id uuid, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.external_transfers%rowtype; v_code text;
begin
  t := public.external_transfer_lock(p_business_id, p_id, 'manage');
  if t.status in ('draft', 'pending_dispatch', 'cancelled') then raise exception 'Dispatch the transfer before inviting the receiver.' using errcode = '22023'; end if;
  if t.receiver_business_id is not null then raise exception 'A CareHub business is already linked to this transfer.' using errcode = '22023'; end if;
  v_code := upper(substr(encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex'), 1, 16));
  update public.external_transfers set invite_hash = encode(sha256(convert_to(v_code, 'UTF8')), 'hex'), invite_expires_at = now() + interval '14 days' where id = p_id returning * into t;
  perform public.external_transfer_log(t, 'receiver_invited');
  return jsonb_build_object('code', regexp_replace(v_code, '(.{4})(?=.)', '\1-', 'g'), 'expires_at', t.invite_expires_at);
end $$;

create or replace function public.unlink_external_receiver(p_business_id uuid, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.external_transfers%rowtype;
begin
  t := public.external_transfer_lock(p_business_id, p_id, 'manage');
  update public.external_transfers set receiver_business_id = null, invite_hash = null, invite_expires_at = null where id = p_id;
  perform public.external_transfer_log(t, 'receiver_unlinked');
  return public.external_transfer_refresh(p_id);
end $$;

create or replace function public.claim_external_transfer(p_business_id uuid, p_code text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.external_transfers%rowtype; v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^0-9A-Za-z]', '', 'g')); v_name text;
begin
  perform public.external_transfer_need(p_business_id, 'manage');
  select * into t from public.external_transfers where length(v_code) = 16 and invite_hash = encode(sha256(convert_to(v_code, 'UTF8')), 'hex') and invite_expires_at > now() for update;
  if not found then raise exception 'This code is not valid or has expired. Ask the sender for a new one.' using errcode = '22023'; end if;
  if t.business_id = p_business_id then raise exception 'This is your own transfer. The receiving business enters the code.' using errcode = '22023'; end if;
  select coalesce(branch_name, name) into v_name from public.businesses where id = p_business_id;
  update public.external_transfers set receiver_business_id = p_business_id, invite_hash = null, invite_expires_at = null where id = t.id;
  perform public.external_transfer_log(t, 'receiver_linked', 'receiver', p_note => v_name, p_actor => v_name);
  return jsonb_build_object('id', t.id, 'reference', t.reference);
end $$;

-- What the receiving business sees: only the transfers linked to it, only what concerns it.
create or replace function public.get_incoming_external_transfers(p_business_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.external_transfer_need(p_business_id, 'view');
  return coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'reference', t.reference, 'status', t.status, 'transfer_date', t.transfer_date,
      'sender', (select b.name from public.businesses b where b.id = t.business_id), 'received_on', t.received_on, 'received_by_name', case when t.receipt_side = 'receiver' then t.received_by_name end,
      'amount_due', t.amount_due, 'amount_paid', t.amount_paid,
      'lines', (select jsonb_agg(jsonb_build_object('id', l.id, 'product_name', l.product_name, 'batch_number', l.batch_number, 'expiry_date', l.expiry_date, 'qty', l.qty,
                  'settlement_price', l.settlement_price, 'received', l.qty_received, 'held', l.qty_held, 'sold', l.qty_sold, 'returned', l.qty_returned, 'return_pending', l.qty_return_pending,
                  'damaged', l.qty_damaged, 'missing', l.qty_missing, 'disputed', l.qty_disputed) order by l.position) from public.external_transfer_lines l where l.transfer_id = t.id))
      order by t.created_at desc)
    from (select * from public.external_transfers where receiver_business_id = p_business_id and status <> 'cancelled' order by created_at desc limit 100) t), '[]'::jsonb);
end $$;

-- ── Reading, for the sender ──
create or replace function public.external_payment_status(p_due numeric, p_paid numeric)
returns text language sql immutable as $$
  select case when p_paid > p_due then 'overpaid' when p_due = 0 then 'nothing_due' when p_paid = 0 then 'unpaid' when p_paid < p_due then 'part_paid' else 'paid' end
$$;

-- p_filters: { search, product, status, payment, from, to }. One page, newest first, with the number of matches.
create or replace function public.get_external_transfers(p_business_id uuid, p_filters jsonb default '{}', p_limit integer default 20, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare f jsonb := coalesce(p_filters, '{}'); r jsonb;
  v_search text := '%' || replace(replace(replace(btrim(coalesce(f ->> 'search', '')), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_product text := '%' || replace(replace(replace(btrim(coalesce(f ->> 'product', '')), '\', '\\'), '%', '\%'), '_', '\_') || '%';
begin
  perform public.external_transfer_need(p_business_id, 'view');
  with hit as (
    select t.* from public.external_transfers t
     where t.business_id = p_business_id
       and (v_search = '%%' or t.reference ilike v_search or t.party_name ilike v_search)
       and (v_product = '%%' or exists (select 1 from public.external_transfer_lines l where l.transfer_id = t.id and l.product_name ilike v_product))
       and (nullif(f ->> 'status', '') is null or t.status = f ->> 'status')
       and (nullif(f ->> 'payment', '') is null or public.external_payment_status(t.amount_due, t.amount_paid) = f ->> 'payment')
       and (nullif(f ->> 'from', '') is null or t.transfer_date >= (f ->> 'from')::date)
       and (nullif(f ->> 'to', '') is null or t.transfer_date <= (f ->> 'to')::date)),
  page as (select * from hit order by created_at desc, id limit least(greatest(coalesce(p_limit, 20), 1), 10000) offset greatest(coalesce(p_offset, 0), 0))
  select jsonb_build_object('total', (select count(*) from hit), 'rows', coalesce((
    select jsonb_agg(jsonb_build_object('id', p.id, 'reference', p.reference, 'party_name', p.party_name, 'status', p.status, 'transfer_date', p.transfer_date,
      'amount_due', p.amount_due, 'amount_paid', p.amount_paid, 'payment_status', public.external_payment_status(p.amount_due, p.amount_paid),
      'products', s.n, 'units', s.q, 'remaining', s.open) order by p.created_at desc, p.id)
    from page p cross join lateral (select count(*) n, coalesce(sum(qty), 0) q, coalesce(sum(qty_held + qty_return_pending + qty_disputed), 0) open
      from public.external_transfer_lines l where l.transfer_id = p.id) s), '[]'::jsonb)) into r;
  return r;
end $$;

create or replace function public.get_external_transfer(p_business_id uuid, p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t public.external_transfers%rowtype; v_cost boolean;
begin
  perform public.external_transfer_need(p_business_id, 'view');
  select * into t from public.external_transfers where id = p_id and business_id = p_business_id;
  if not found then raise exception 'This transfer was not found.' using errcode = '22023'; end if;
  v_cost := coalesce(public.can_view_cost_price(p_business_id), false);
  return (to_jsonb(t) - 'invite_hash' - 'created_by' - 'receiver_business_id') || jsonb_build_object(
    'payment_status', public.external_payment_status(t.amount_due, t.amount_paid),
    'receiver_linked', (select coalesce(branch_name, name) from public.businesses where id = t.receiver_business_id),
    'can', jsonb_build_object('manage', public.external_transfer_can(p_business_id, 'manage'), 'approve', public.external_transfer_can(p_business_id, 'approve'), 'pay', public.external_transfer_can(p_business_id, 'pay')),
    'lines', coalesce((select jsonb_agg(case when v_cost then to_jsonb(l) else to_jsonb(l) - 'unit_cost' end order by l.position) from public.external_transfer_lines l where l.transfer_id = p_id), '[]'),
    'returns', coalesce((select jsonb_agg((to_jsonb(r) - 'requested_by' - 'checked_by') order by r.requested_at desc) from public.external_transfer_returns r where r.transfer_id = p_id), '[]'),
    'payments', coalesce((select jsonb_agg((to_jsonb(y) - 'recorded_by' - 'voided_by') order by y.created_at desc) from public.external_transfer_payments y where y.transfer_id = p_id), '[]'),
    'events', coalesce((select jsonb_agg((to_jsonb(v) - 'actor_id') order by v.id desc) from (select * from public.external_transfer_events where transfer_id = p_id order by id desc limit 500) v), '[]'));
end $$;

create or replace function public.external_transfer_summary(p_business_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.external_transfer_need(p_business_id, 'view');
  return (select jsonb_build_object('transfers', count(*) filter (where t.status <> 'cancelled'), 'pending', count(*) filter (where t.status in ('draft', 'pending_dispatch')),
      'in_transit', count(*) filter (where t.status in ('dispatched', 'awaiting_receipt')), 'in_transit_units', coalesce(sum(q.sent) filter (where t.status in ('dispatched', 'awaiting_receipt')), 0),
      'held_units', coalesce(sum(q.held), 0), 'sold_units', coalesce(sum(q.sold), 0), 'returned_units', coalesce(sum(q.returned), 0),
      'outstanding_units', coalesce(sum(q.held + q.pending + q.disputed), 0), 'receivable', coalesce(sum(greatest(t.amount_due - t.amount_paid, 0)), 0),
      'completed', count(*) filter (where t.status = 'fully_reconciled'))
    from public.external_transfers t
    left join (select transfer_id, sum(qty) sent, sum(qty_held) held, sum(qty_sold) sold, sum(qty_returned) returned, sum(qty_return_pending) pending, sum(qty_disputed) disputed
                 from public.external_transfer_lines where business_id = p_business_id group by transfer_id) q on q.transfer_id = t.id
    where t.business_id = p_business_id);
end $$;

create or replace function public.get_external_businesses(p_business_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.external_transfer_need(p_business_id, 'view');
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'address', address, 'contact_name', contact_name, 'phone', phone, 'email', email) order by lower(name))
    from public.external_businesses where business_id = p_business_id), '[]'::jsonb);
end $$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and (p.proname like 'external\_transfer%' or p.proname like '%\_external\_%' or p.proname = 'external_payment_status') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname in ('external_transfer_can', 'save_external_transfer', 'move_external_transfer', 'acknowledge_external_transfer', 'record_external_sales', 'correct_external_quantity',
      'request_external_return', 'check_in_external_return', 'record_external_payment', 'void_external_payment', 'adjust_external_amount', 'invite_external_receiver', 'unlink_external_receiver',
      'claim_external_transfer', 'get_incoming_external_transfers', 'get_external_transfers', 'get_external_transfer', 'external_transfer_summary', 'get_external_businesses') then
      execute format('grant execute on function %s to authenticated, service_role', f.sig);
    end if;
  end loop;
end $$;
