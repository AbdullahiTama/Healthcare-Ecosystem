-- =============================================================================================
-- carehub_20270431_pos_payment_methods
--
-- WHY: the till takes Cash, Transfer and POS only, fixed in constraints and functions. A business that takes USSD, mobile
-- money or cheques has to record them as something they are not.
--
-- WHAT
--   1. pos_payment_methods        a business's own methods, and where each method (the five built-in ones included) sits at
--                                 the till. NO ROWS = today's till: Cash, Transfer, POS, Split, Credit. Never deleted.
--      pos_payment_method_names   every name a method has had. A name belongs to one method of a business for good, so the
--                                 name stored on an old sale always leads to one method.
--   2. save_pos_payment_methods() saves the whole arrangement at once. Owner or manager.
--   3. sale_payments.method       accepts a business's own method, stored as its NAME at the time of the sale (the snapshot);
--                                 method_id points at the method. Renaming or switching off a method changes neither.
--   4. sales                      a signed-in sale may only name a method the business has; one switched off is refused,
--                                 except for a sale rung up before it was switched off (a till syncing after being offline).
--   5. corrections                edit_sale and correct_sale_payment accept the business's own methods.
--
-- UNCHANGED: every existing row; Cash, Transfer and POS; the cash a shift expects (it reads method = 'Cash'). Credit is never a
-- tender. Later repayments, refunds, expenses and supplier payments still use Cash, Transfer or POS.
--
-- SECURITY: members read their own business's methods (RLS); nobody writes the tables directly. Functions are SECURITY DEFINER
-- with a pinned search_path; helpers are not callable by app users.
-- ROLLBACK: only while no sale uses a custom method: drop the triggers, functions and tables made here, sale_payments.method_id,
-- and re-create pos_split_payments (20261210), sale_payment_normalize_allocations (20270411) and correct_sale_payment (20270429).
-- STATUS: APPLIED to production 2026-12-27 (version 20261227124347). Until it is, the till shows the five built-in methods and Settings says the update is needed.
-- =============================================================================================

-- 1. ------------------------------------------------------------------------------------------
create table if not exists public.pos_payment_methods (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  builtin text check (builtin in ('Cash', 'Transfer', 'POS', 'Split', 'Credit')),
  name text not null check (name = btrim(name) and length(name) between 1 and 40),
  icon text not null default 'wallet' check (icon ~ '^[a-z0-9-]{1,40}$'),
  is_active boolean not null default true,
  show_on_main boolean not null default false,
  show_in_more boolean not null default true,
  sort_order integer not null default 0,
  deactivated_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pos_payment_methods_builtin_name check (builtin is null or (name = builtin and is_active)),
  constraint pos_payment_methods_builtin_once unique (business_id, builtin)
);
create index if not exists pos_payment_methods_business on public.pos_payment_methods (business_id, sort_order);

create table if not exists public.pos_payment_method_names (
  business_id uuid not null references public.businesses(id) on delete cascade,
  name_key text not null,
  method_id uuid not null references public.pos_payment_methods(id) on delete cascade,
  name text not null,
  first_used_at timestamptz not null default now(),
  primary key (business_id, name_key),
  check (name_key = lower(name))
);
create index if not exists pos_payment_method_names_method on public.pos_payment_method_names (method_id);

alter table public.pos_payment_methods enable row level security;
alter table public.pos_payment_method_names enable row level security;
revoke all on public.pos_payment_methods, public.pos_payment_method_names from public, anon, authenticated;
grant select on public.pos_payment_methods, public.pos_payment_method_names to authenticated;
drop policy if exists "payment methods of own business" on public.pos_payment_methods;
create policy "payment methods of own business" on public.pos_payment_methods for select to authenticated
  using (business_id in (select public.current_business_ids()));
drop policy if exists "payment method names of own business" on public.pos_payment_method_names;
create policy "payment method names of own business" on public.pos_payment_method_names for select to authenticated
  using (business_id in (select public.current_business_ids()));

-- Words that already mean something on a sale or in a report.
create or replace function public.pos_payment_name_reserved(p_name text)
returns boolean language sql immutable set search_path = public, pg_temp as $$
  select lower(btrim(coalesce(p_name, ''))) in ('', 'cash', 'transfer', 'bank transfer', 'pos', 'pos (card)', 'split', 'split payment', 'credit',
    'on hold', 'none', 'nothing received', 'unspecified', 'not recorded', 'total')
$$;

create or replace function public.pos_payment_method_id(p_business_id uuid, p_name text)
returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select n.method_id from public.pos_payment_method_names n where n.business_id = p_business_id and n.name_key = lower(p_name)
$$;

-- 2. ------------------------------------------------------------------------------------------
-- p_methods: [{ id, builtin, name, icon, active, main, more }] in the order they appear. All five built-in methods and every
-- method the business already has must be there, so a stale screen can never drop one.
create or replace function public.save_pos_payment_methods(p_business_id uuid, p_methods jsonb)
returns setof public.pos_payment_methods
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  e jsonb;
  i integer := 0;
  v_builtin text;
  v_name text;
  v_id uuid;
  v_active boolean;
  v_owner uuid;
  v_row public.pos_payment_methods%rowtype;
begin
  if auth.uid() is null or not coalesce(public.is_business_manager(p_business_id), false) then
    raise exception 'Only the owner or a manager can change the payment methods' using errcode = '42501';
  end if;
  if p_methods is null or jsonb_typeof(p_methods) <> 'array' or jsonb_array_length(p_methods) > 500 then
    raise exception 'The payment methods must be a list' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('pos_payment_methods:' || p_business_id, 0));

  if (select count(distinct x ->> 'builtin') from jsonb_array_elements(p_methods) x where x ->> 'builtin' in ('Cash', 'Transfer', 'POS', 'Split', 'Credit')) <> 5
     or (select count(*) from jsonb_array_elements(p_methods) x where nullif(x ->> 'builtin', '') is not null) <> 5
     or exists (select 1 from public.pos_payment_methods m where m.business_id = p_business_id and m.builtin is null
                 and not exists (select 1 from jsonb_array_elements(p_methods) x where x ->> 'id' = m.id::text)) then
    raise exception 'The payment methods were changed on another screen. Reload and try again' using errcode = '22023';
  end if;
  if not exists (select 1 from jsonb_array_elements(p_methods) x
                  where coalesce((x ->> 'main')::boolean, false) and (nullif(x ->> 'builtin', '') is not null or coalesce((x ->> 'active')::boolean, true))) then
    raise exception 'Keep at least one payment method on the main POS screen' using errcode = '22023';
  end if;

  for e in select x from jsonb_array_elements(p_methods) with ordinality t(x, o) order by o loop
    i := i + 1;
    v_builtin := nullif(e ->> 'builtin', '');
    if v_builtin is not null then
      insert into public.pos_payment_methods (business_id, builtin, name, show_on_main, show_in_more, sort_order, created_by)
      values (p_business_id, v_builtin, v_builtin, coalesce((e ->> 'main')::boolean, false), true, i, auth.uid())
      on conflict (business_id, builtin) do update
        set show_on_main = excluded.show_on_main, sort_order = excluded.sort_order, updated_at = now();
      continue;
    end if;

    v_name := regexp_replace(btrim(coalesce(e ->> 'name', '')), '\s+', ' ', 'g');
    v_active := coalesce((e ->> 'active')::boolean, true);
    v_id := coalesce(nullif(e ->> 'id', '')::uuid, gen_random_uuid());
    if v_name = '' or length(v_name) > 40 then
      raise exception 'Give each payment method a name of up to 40 characters' using errcode = '22023';
    end if;
    if public.pos_payment_name_reserved(v_name) then
      raise exception '"%" is already used by CareHub. Choose another name', v_name using errcode = '22023';
    end if;
    select * into v_row from public.pos_payment_methods m where m.id = v_id;
    if found and (v_row.business_id <> p_business_id or v_row.builtin is not null) then
      raise exception 'Payment method not found' using errcode = '42501';
    end if;
    select n.method_id into v_owner from public.pos_payment_method_names n where n.business_id = p_business_id and n.name_key = lower(v_name);
    if found and v_owner <> v_id then
      raise exception '"%" is, or was, the name of another payment method. Edit that one, or choose another name', v_name using errcode = '23505';
    end if;

    insert into public.pos_payment_methods as m (id, business_id, name, icon, is_active, show_on_main, show_in_more, sort_order, deactivated_at, created_by)
    values (v_id, p_business_id, v_name, coalesce(nullif(e ->> 'icon', ''), 'wallet'), v_active, coalesce((e ->> 'main')::boolean, false),
            coalesce((e ->> 'more')::boolean, true), i, case when v_active then null else now() end, auth.uid())
    on conflict (id) do update
      set name = excluded.name, icon = excluded.icon, is_active = excluded.is_active, show_on_main = excluded.show_on_main,
          show_in_more = excluded.show_in_more, sort_order = excluded.sort_order, updated_at = now(),
          deactivated_at = case when excluded.is_active then null else coalesce(m.deactivated_at, now()) end;
    insert into public.pos_payment_method_names (business_id, name_key, method_id, name)
    values (p_business_id, lower(v_name), v_id, v_name)
    on conflict (business_id, name_key) do update set name = excluded.name;
  end loop;

  return query select * from public.pos_payment_methods m where m.business_id = p_business_id order by m.sort_order;
end $$;

-- 3. ------------------------------------------------------------------------------------------
alter table public.sale_payments add column if not exists method_id uuid references public.pos_payment_methods(id);
create index if not exists sale_payments_method on public.sale_payments (method_id) where method_id is not null;
alter table public.sale_payments drop constraint if exists sale_payments_method_check;
alter table public.sale_payments add constraint sale_payments_method_check
  check (method in ('Cash', 'Transfer', 'POS', 'Unspecified') or (method_id is not null and length(method) between 1 and 40));
comment on column public.sale_payments.method is
  'Cash, Transfer, POS, Unspecified, or the name the business''s own method had when the money was received (method_id). carehub_20270431.';

create or replace function public.sale_payments_link_method()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  new.method_id := null;
  if new.method not in ('Cash', 'Transfer', 'POS', 'Unspecified') then
    new.method_id := public.pos_payment_method_id(new.business_id, new.method);
    -- A name this business never had: say the method is not known rather than count it as something else.
    if new.method_id is null then new.method := 'Unspecified'; end if;
  end if;
  return new;
end $$;
drop trigger if exists sale_payments_link_method on public.sale_payments;
create trigger sale_payments_link_method before insert on public.sale_payments
  for each row execute function public.sale_payments_link_method();

-- As 20261210, reading every method named in the split. Cash stays last, because change is handed back in cash.
create or replace function public.pos_split_payments(p_split jsonb, p_method text, p_received numeric)
returns table (method text, amount numeric)
language plpgsql immutable set search_path to 'public', 'pg_temp' as $$
declare
  v_split jsonb := p_split;
  v_left numeric := round(coalesce(p_received, 0), 2);
  v_m text;
  v_amt numeric;
  v_any boolean := false;
begin
  if v_left <= 0 then return; end if;
  if jsonb_typeof(v_split) = 'string' then
    begin v_split := (v_split #>> '{}')::jsonb; exception when others then v_split := null; end;
  end if;

  if jsonb_typeof(v_split) = 'object' then
    for v_m in select k from jsonb_object_keys(v_split) k where k not in ('Split', 'Credit')
                order by case k when 'Transfer' then 1 when 'POS' then 2 when 'Cash' then 9 else 3 end, k loop
      begin v_amt := round(nullif(trim(v_split ->> v_m), '')::numeric, 2); exception when others then v_amt := null; end;
      if v_amt is not null and v_amt > 0 and v_left > 0 then
        method := v_m; amount := least(v_amt, v_left);
        v_left := v_left - amount; v_any := true;
        return next;
      end if;
    end loop;
    if v_any and v_left > 0 then
      method := 'Unspecified'; amount := v_left; return next;
    end if;
    if v_any then return; end if;
  end if;

  method := case when p_method is null or (public.pos_payment_name_reserved(p_method) and p_method not in ('Cash', 'Transfer', 'POS')) then 'Unspecified' else p_method end;
  amount := v_left;
  return next;
end $$;

-- 4. ------------------------------------------------------------------------------------------
create or replace function public.sales_check_payment_methods()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_split jsonb := new.payment_split;
  v_names text[] := '{}';
  v_name text;
  v_method public.pos_payment_methods%rowtype;
begin
  if auth.uid() is null or coalesce(new.is_on_hold, false) or (new.status is not null and new.status <> 'completed') then return new; end if;
  if new.payment_method is not null and new.payment_method not in ('Cash', 'Transfer', 'POS', 'Split', 'Credit', 'On Hold') then
    v_names := v_names || new.payment_method;
  end if;
  if jsonb_typeof(v_split) = 'string' then
    begin v_split := (v_split #>> '{}')::jsonb; exception when others then v_split := null; end;
  end if;
  if jsonb_typeof(v_split) = 'object' then
    v_names := v_names || array(select k from jsonb_object_keys(v_split) k where k not in ('Cash', 'Transfer', 'POS'));
  end if;
  foreach v_name in array v_names loop
    select m.* into v_method from public.pos_payment_methods m where m.id = public.pos_payment_method_id(new.business_id, v_name);
    if not found then
      raise exception '"%" is not a payment method of this business', v_name using errcode = '22023';
    end if;
    if not v_method.is_active and coalesce(new.created_at at time zone 'UTC', now()) >= v_method.deactivated_at then
      raise exception '"%" has been switched off. Choose another payment method', v_name using errcode = '22023';
    end if;
  end loop;
  return new;
end $$;
drop trigger if exists sales_check_payment_methods on public.sales;
create trigger sales_check_payment_methods before insert on public.sales
  for each row execute function public.sales_check_payment_methods();

-- 5. ------------------------------------------------------------------------------------------
create or replace function public.sale_payment_normalize_allocations(p_allocations jsonb, p_amount numeric, p_label text)
returns jsonb language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v_out jsonb := '[]'::jsonb;
  v_sum numeric := 0;
  v_m text;
  v_raw text;
  v_amt numeric;
begin
  if p_allocations is null or jsonb_typeof(p_allocations) <> 'array' or jsonb_array_length(p_allocations) = 0 then
    raise exception 'Choose how the % was paid', p_label using errcode = '22023';
  end if;
  -- Whether a method of its own belongs to the business is checked where the correction is stored.
  if exists (select 1 from jsonb_array_elements(p_allocations) e
              where jsonb_typeof(e) <> 'object' or length(coalesce(e ->> 'method', '')) > 40
                 or (public.pos_payment_name_reserved(e ->> 'method') and coalesce(e ->> 'method', '') not in ('Cash', 'Transfer', 'POS'))) then
    raise exception 'The % can be corrected to Cash, Transfer, POS, a method of this business or a split of them only', p_label using errcode = '22023';
  end if;
  if (select count(distinct e ->> 'method') from jsonb_array_elements(p_allocations) e) <> jsonb_array_length(p_allocations) then
    raise exception 'Each method can appear once in the split of the %', p_label using errcode = '22023';
  end if;
  for v_m, v_raw in select e ->> 'method', e ->> 'amount' from jsonb_array_elements(p_allocations) e
                     order by case e ->> 'method' when 'Cash' then 1 when 'Transfer' then 2 when 'POS' then 3 else 4 end, e ->> 'method' loop
    begin
      v_amt := v_raw::numeric;
    exception when others then
      v_amt := null;
    end;
    if v_amt is null or v_amt <= 0 or v_amt <> round(v_amt, 2) then
      raise exception 'Enter each amount in the split of the % as naira and kobo above zero', p_label using errcode = '22023';
    end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object('method', v_m, 'amount', v_amt));
    v_sum := v_sum + v_amt;
  end loop;
  if v_sum <> round(p_amount, 2) then
    raise exception 'The split of the % must add up to exactly %: the amount itself cannot change', p_label,
      to_char(round(p_amount, 2), 'FM999,999,999,990.00') using errcode = '22023';
  end if;
  return v_out;
end $$;

alter table public.sale_payment_method_corrections
  drop constraint if exists sale_payment_method_corrections_to_allocations_check,
  drop constraint if exists sale_payment_method_corrections_to_method_check;
alter table public.sale_payment_method_corrections
  add constraint sale_payment_method_corrections_to_allocations_check
    check (jsonb_typeof(to_allocations) = 'array' and jsonb_array_length(to_allocations) between 0 and 50),
  add constraint sale_payment_method_corrections_to_method_check
    check (length(to_method) between 1 and 40 and to_method not in ('Credit', 'Unspecified')
           and (to_method = 'None') = (jsonb_array_length(to_allocations) = 0)
           and (to_method = 'Split') = (jsonb_array_length(to_allocations) > 1));

create or replace function public.sale_payment_corrections_check_methods()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text;
begin
  for v_name in select e ->> 'method' from jsonb_array_elements(new.to_allocations) e where e ->> 'method' not in ('Cash', 'Transfer', 'POS') loop
    if public.pos_payment_method_id(new.business_id, v_name) is null then
      raise exception '"%" is not a payment method of this business', v_name using errcode = '22023';
    end if;
  end loop;
  return new;
end $$;
drop trigger if exists sale_payment_corrections_check_methods on public.sale_payment_method_corrections;
create trigger sale_payment_corrections_check_methods before insert on public.sale_payment_method_corrections
  for each row execute function public.sale_payment_corrections_check_methods();

-- correct_sale_payment: three conditions name the built-in methods. Each is replaced in the function as it stands, and the
-- migration stops if one is not found exactly once.
do $$
declare
  v_fn regprocedure := to_regprocedure('public.correct_sale_payment(uuid, text, jsonb, text, jsonb)');
  v_def text;
  v_pairs text[][] := array[
    array['IF p_method IS NULL OR p_method NOT IN (''Cash'', ''Transfer'', ''POS'', ''Split'', ''Credit'') THEN',
          'IF p_method IS NULL OR (p_method NOT IN (''Cash'', ''Transfer'', ''POS'', ''Split'', ''Credit'') AND public.pos_payment_method_id(v_sale.business_id, p_method) IS NULL) THEN'],
    array['IF p_method IN (''Cash'', ''Transfer'', ''POS'') AND (v_n <> 1',
          'IF p_method NOT IN (''Split'', ''Credit'') AND (v_n <> 1'],
    array['FROM unnest(ARRAY[''Cash'', ''Transfer'', ''POS'']) WITH ORDINALITY m(m, o) WHERE v_tos[i] ? m.m;',
          'FROM (SELECT k AS m, row_number() OVER (ORDER BY CASE k WHEN ''Cash'' THEN 1 WHEN ''Transfer'' THEN 2 WHEN ''POS'' THEN 3 ELSE 4 END, k) AS o FROM jsonb_object_keys(v_tos[i]) k) m;']];
  v_hits integer;
  i integer;
begin
  if v_fn is null then raise exception 'correct_sale_payment is missing: apply carehub_20270429 first'; end if;
  v_def := replace(pg_get_functiondef(v_fn), E'\r\n', E'\n');
  for i in 1 .. array_length(v_pairs, 1) loop
    continue when position(v_pairs[i][2] in v_def) > 0;
    v_hits := (length(v_def) - length(replace(v_def, v_pairs[i][1], ''))) / length(v_pairs[i][1]);
    if v_hits <> 1 then
      raise exception 'correct_sale_payment was expected to contain "%" once, found %: review it before applying', v_pairs[i][1], v_hits;
    end if;
    v_def := replace(v_def, v_pairs[i][1], v_pairs[i][2]);
  end loop;
  execute v_def;
end $$;

revoke all on function public.pos_payment_name_reserved(text) from public, anon, authenticated;
revoke all on function public.pos_payment_method_id(uuid, text) from public, anon, authenticated;
revoke all on function public.sale_payments_link_method() from public, anon, authenticated;
revoke all on function public.sales_check_payment_methods() from public, anon, authenticated;
revoke all on function public.sale_payment_corrections_check_methods() from public, anon, authenticated;
revoke all on function public.sale_payment_normalize_allocations(jsonb, numeric, text) from public, anon, authenticated;
revoke all on function public.save_pos_payment_methods(uuid, jsonb) from public, anon;
grant execute on function public.save_pos_payment_methods(uuid, jsonb) to authenticated;
