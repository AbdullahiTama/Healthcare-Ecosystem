-- carehub_20270456_pricing_defaults_and_bulk_update  (Faizal Pharmacy feedback, features 3A to 3H)
--
-- WHY: a new product's price was always cost + 50% (retail only), there was no way to reprice Inventory after costs
-- moved, and nothing recorded whether a price was typed by a person or worked out.
--
-- WHAT
--   1. business_markup_defaults   retail and wholesale markup % per business (blank = not set). Changed only through
--                                 set_markup_defaults() by people with "Edit prices"; each change is in audit_log.
--   2. products.retail_price_origin / wholesale_price_origin   manual | auto | bulk; NULL = not recorded (every price
--                                 that exists today). Written only by a trigger; a value sent by a client is ignored.
--   3. product_price_history      append-only: every later change of retail, wholesale or cost, with who, when and how.
--   4. bulk_price_updates         one row per confirmed bulk update.
--   5. preview_bulk_price_update / apply_bulk_price_update   the same rows shown, then written in one transaction. The
--                                 apply is refused if anything it covers changed since the preview, and a repeated
--                                 request returns the first result.
--   6. record_purchase, edit_purchase and sync_purchase_inventory use the defaults for a new product without a price
--                                 (retail 50% while no default is set, as today; wholesale only when a default is set)
--                                 and record which entered prices were automatic.
-- Formula: cost × (1 + markup ÷ 100), 2 decimals, then up to the next whole naira (the rule new products already used).
--
-- SECURITY: bulk updates need "Edit prices" AND "View cost price" (the preview shows costs). History and bulk operations
-- have no table grants; their readers leave out cost and markup for people who may not see costs.
-- EXISTING DATA: no price changes. Origins of existing prices stay NULL: they are never guessed.
-- ORDER: after carehub_20270432. The app works without it (50% rule, no bulk update).
-- ROLLBACK: drop the triggers, functions, tables and two columns; re-run the function bodies of carehub_20270410, 20270430
--   and 20270432.
-- STATUS: APPLIED 2026-12-31 (version 20261231193704) at the owner's request, after a rolled-back trial on live data. Live function bodies md5-match this file. Tested by scripts/db-tests/pricing.pglite.mjs.

create table if not exists public.business_markup_defaults (
  business_id uuid primary key references public.businesses(id) on delete cascade,
  retail_pct numeric(7,2) check (retail_pct between 0 and 1000),
  wholesale_pct numeric(7,2) check (wholesale_pct between 0 and 1000),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
create table if not exists public.bulk_price_updates (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  request_key text not null check (length(request_key) between 8 and 100),
  tier text not null check (tier in ('retail', 'wholesale')),
  markup_pct numeric(7,2) not null,
  scope text not null check (scope in ('all', 'purchase')),
  purchase_id uuid,
  exclude_manual boolean not null,
  updated_count integer not null,
  counts jsonb not null default '{}',
  actor_id uuid not null,
  actor_name text,
  created_at timestamptz not null default now(),
  unique (business_id, request_key)
);
create index if not exists bulk_price_updates_recent on public.bulk_price_updates (business_id, created_at desc);
create table if not exists public.product_price_history (
  id bigint generated always as identity primary key,
  business_id uuid not null references public.businesses(id) on delete cascade,
  product_id uuid not null,          -- no foreign key: the history outlives a deleted product
  product_name text,
  tier text not null check (tier in ('retail', 'wholesale', 'cost')),
  old_price numeric,
  new_price numeric,
  origin text check (origin in ('manual', 'auto', 'bulk')),
  markup_pct numeric(7,2),
  source text not null default 'inventory',
  bulk_update_id uuid references public.bulk_price_updates(id) on delete set null,
  actor_id uuid,
  actor_name text,
  created_at timestamptz not null default now()
);
create index if not exists product_price_history_product on public.product_price_history (business_id, product_id, id desc);
create index if not exists product_price_history_bulk on public.product_price_history (bulk_update_id) where bulk_update_id is not null;

alter table public.business_markup_defaults enable row level security;
alter table public.bulk_price_updates enable row level security;
alter table public.product_price_history enable row level security;
revoke all on public.business_markup_defaults, public.bulk_price_updates, public.product_price_history from public, anon, authenticated;

alter table public.products add column if not exists retail_price_origin text;
alter table public.products add column if not exists wholesale_price_origin text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'products_price_origin_check' and conrelid = 'public.products'::regclass) then
    alter table public.products add constraint products_price_origin_check check (
      (retail_price_origin is null or retail_price_origin in ('manual', 'auto', 'bulk'))
      and (wholesale_price_origin is null or wholesale_price_origin in ('manual', 'auto', 'bulk')));
  end if;
end $$;

-- ── How a price was set ──
-- Functions that write a worked-out price say so with a transaction-local setting; everything else is a person's price.
create or replace function public.products_price_origin()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare
  v_api boolean := current_user in ('authenticated', 'anon');
  v_r text := coalesce(nullif(current_setting('carehub.retail_origin', true), ''), 'manual');
  v_w text := coalesce(nullif(current_setting('carehub.wholesale_origin', true), ''), 'manual');
begin
  if tg_op = 'INSERT' then
    -- A function restoring a deleted product brings its origin back; a client's own value is ignored.
    if v_api or new.retail_price_origin is null then new.retail_price_origin := v_r; end if;
    if v_api or new.wholesale_price_origin is null then new.wholesale_price_origin := v_w; end if;
  else
    new.retail_price_origin := case when new.price is distinct from old.price then v_r else old.retail_price_origin end;
    new.wholesale_price_origin := case when new.wholesale_price is distinct from old.wholesale_price then v_w else old.wholesale_price_origin end;
  end if;
  if coalesce(new.price, 0) <= 0 then new.retail_price_origin := null; end if;
  if coalesce(new.wholesale_price, 0) <= 0 then new.wholesale_price_origin := null; end if;
  return new;
end $$;
drop trigger if exists products_price_origin on public.products;
create trigger products_price_origin before insert or update of price, wholesale_price, retail_price_origin, wholesale_price_origin
  on public.products for each row execute function public.products_price_origin();

create or replace function public.products_price_history()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor text := nullif(current_setting('carehub.price_actor', true), '');
  v_bulk uuid := nullif(current_setting('carehub.bulk_price_id', true), '')::uuid;
  v_pct numeric := nullif(current_setting('carehub.price_pct', true), '')::numeric;
  v_source text := case when current_setting('carehub.catalog_push', true) = 'on' then 'catalogue'
                        else coalesce(nullif(current_setting('carehub.price_source', true), ''), 'inventory') end;
begin
  if new.business_id is null then return null; end if;
  if v_actor is null and auth.uid() is not null then
    select a.staff_name into v_actor from public.pos_actor(new.business_id) a limit 1;
  end if;
  insert into public.product_price_history (business_id, product_id, product_name, tier, old_price, new_price, origin, markup_pct, source, bulk_update_id, actor_id, actor_name)
  select new.business_id, new.id, new.name, x.tier, x.o, x.n, x.origin, case when x.origin = 'bulk' then v_pct end,
         v_source, case when x.origin = 'bulk' then v_bulk end, auth.uid(), v_actor
    from (values ('retail', old.price, new.price, new.retail_price_origin),
                 ('wholesale', old.wholesale_price, new.wholesale_price, new.wholesale_price_origin),
                 ('cost', old.cost_price, new.cost_price, null)) x(tier, o, n, origin)
   where x.o is distinct from x.n;
  return null;
end $$;
drop trigger if exists products_price_history on public.products;
create trigger products_price_history after update on public.products for each row
  when (old.price is distinct from new.price or old.wholesale_price is distinct from new.wholesale_price or old.cost_price is distinct from new.cost_price)
  execute function public.products_price_history();

create or replace function public.product_price_history_append_only()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'Price history cannot be changed.' using errcode = '42501';
end $$;
drop trigger if exists product_price_history_append_only on public.product_price_history;
create trigger product_price_history_append_only before update of business_id, product_id, tier, old_price, new_price, origin, actor_id, actor_name, created_at
  on public.product_price_history for each row execute function public.product_price_history_append_only();

-- ── Defaults ──
create or replace function public.auto_selling_price(p_business_id uuid, p_tier text, p_cost numeric)
returns numeric language sql stable security definer set search_path = public, pg_temp as $$
  select case when p_cost > 0 and x.pct is not null then ceil(round(p_cost * (1 + x.pct / 100), 2)) end
    from (select case p_tier when 'retail' then coalesce((select retail_pct from public.business_markup_defaults where business_id = p_business_id), 50)
                             when 'wholesale' then (select wholesale_pct from public.business_markup_defaults where business_id = p_business_id) end) x(pct)
$$;

create or replace function public.get_markup_defaults(p_business_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_row public.business_markup_defaults%rowtype; v_edit boolean;
begin
  if auth.uid() is null or p_business_id is null or p_business_id not in (select public.current_business_ids()) then
    raise exception 'You can only read the pricing of a business you belong to.' using errcode = '42501';
  end if;
  v_edit := coalesce(public.can_edit_prices(p_business_id), false);
  -- A price and its markup give the cost away, so the figures go only to people who set prices, see costs or add products.
  if not (v_edit or coalesce(public.can_view_cost_price(p_business_id), false) or coalesce(public.can_add_products(p_business_id), false)) then
    return jsonb_build_object('retail_pct', null, 'wholesale_pct', null, 'can_edit', false);
  end if;
  select * into v_row from public.business_markup_defaults where business_id = p_business_id;
  return jsonb_build_object('retail_pct', v_row.retail_pct, 'wholesale_pct', v_row.wholesale_pct, 'can_edit', v_edit, 'updated_at', v_row.updated_at);
end $$;

create or replace function public.set_markup_defaults(p_business_id uuid, p_retail_pct numeric, p_wholesale_pct numeric)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old public.business_markup_defaults%rowtype;
begin
  if auth.uid() is null or not coalesce(public.can_edit_prices(p_business_id), false) then
    raise exception 'You are not allowed to change the default markups. Ask the Owner for the "Edit prices" permission.' using errcode = '42501';
  end if;
  if coalesce(p_retail_pct, 0) not between 0 and 1000 or coalesce(p_wholesale_pct, 0) not between 0 and 1000 then
    raise exception 'Enter a markup from 0 to 1000%%, or leave it blank.' using errcode = '22023';
  end if;
  select * into v_old from public.business_markup_defaults where business_id = p_business_id for update;
  insert into public.business_markup_defaults (business_id, retail_pct, wholesale_pct, updated_by)
  values (p_business_id, round(p_retail_pct, 2), round(p_wholesale_pct, 2), auth.uid())
  on conflict (business_id) do update set retail_pct = excluded.retail_pct, wholesale_pct = excluded.wholesale_pct, updated_by = excluded.updated_by, updated_at = now();
  if v_old.retail_pct is distinct from round(p_retail_pct, 2) or v_old.wholesale_pct is distinct from round(p_wholesale_pct, 2) then
    insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
    values (auth.uid(), case when public.is_business_owner(p_business_id) then 'owner' else 'staff' end, p_business_id, 'pricing.defaults_changed', 'business', p_business_id,
      jsonb_build_object('retail_from', v_old.retail_pct, 'retail_to', round(p_retail_pct, 2), 'wholesale_from', v_old.wholesale_pct, 'wholesale_to', round(p_wholesale_pct, 2)));
  end if;
  return public.get_markup_defaults(p_business_id);
end $$;

-- { product_id: { retail, wholesale } } for the products asked about (up to 500), so a purchase keeps hand-set prices.
create or replace function public.product_price_origins(p_business_id uuid, p_product_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or p_business_id is null or p_business_id not in (select public.current_business_ids()) then
    raise exception 'You can only read the pricing of a business you belong to.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_object_agg(id, jsonb_build_object('retail', retail_price_origin, 'wholesale', wholesale_price_origin))
    from public.products where business_id = p_business_id and id = any (p_product_ids[1:500])), '{}'::jsonb);
end $$;

-- ── Bulk update ──
create or replace function public.bulk_price_rows(p_business_id uuid, p_tier text, p_pct numeric, p_scope text, p_purchase_id uuid, p_exclude_manual boolean)
returns table (id uuid, name text, cost numeric, old_price numeric, new_price numeric, origin text, status text)
language sql stable security definer set search_path = public, pg_temp as $$
  select x.id, x.name, x.cost, x.old_price, case when x.cost > 0 and x.new_price <= 1000000000 then x.new_price end, x.origin,
         case when x.category = 'Services' then 'service'
              when x.cost is null or x.cost <= 0 or x.new_price > 1000000000 then 'missing_cost'
              when p_exclude_manual and coalesce(x.old_price, 0) > 0 and x.origin is null then 'unknown'
              when p_exclude_manual and x.origin = 'manual' then 'manual'
              when x.new_price = x.old_price then 'unchanged'
              else 'update' end
    from (select p.id, p.name, p.category, p.cost_price cost,
                 case when p_tier = 'retail' then p.price else p.wholesale_price end old_price,
                 ceil(round(p.cost_price * (1 + p_pct / 100), 2)) new_price,
                 case when p_tier = 'retail' then p.retail_price_origin else p.wholesale_price_origin end origin
            from public.products p
           where p.business_id = p_business_id
             and (p_scope = 'all' or p.id::text in (select i ->> 'product_id' from public.purchases u, jsonb_array_elements(u.items) i
                                                     where u.id = p_purchase_id and u.business_id = p_business_id))) x
$$;

create or replace function public.bulk_price_check(p_business_id uuid, p_tier text, p_pct numeric, p_scope text, p_purchase_id uuid)
returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not coalesce(public.can_edit_prices(p_business_id), false) or not coalesce(public.can_view_cost_price(p_business_id), false) then
    raise exception 'A bulk price update needs the "Edit prices" and "View cost price" permissions. Ask the Owner.' using errcode = '42501';
  end if;
  if p_tier is null or p_tier not in ('retail', 'wholesale') then raise exception 'Choose retail or wholesale.' using errcode = '22023'; end if;
  if p_pct is null or p_pct not between 0 and 1000 then raise exception 'Enter a markup from 0 to 1000%%.' using errcode = '22023'; end if;
  if p_scope is null or p_scope not in ('all', 'purchase') then raise exception 'Choose which products to update.' using errcode = '22023'; end if;
  if p_scope = 'purchase' and not exists (select 1 from public.purchases where id = p_purchase_id and business_id = p_business_id) then
    raise exception 'That purchase could not be found.' using errcode = '22023';
  end if;
end $$;

create or replace function public.preview_bulk_price_update(p_business_id uuid, p_tier text, p_pct numeric, p_scope text, p_purchase_id uuid, p_exclude_manual boolean)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb;
begin
  p_pct := round(p_pct, 2);
  perform public.bulk_price_check(p_business_id, p_tier, p_pct, p_scope, p_purchase_id);
  select jsonb_build_object(
      'fingerprint', md5(coalesce(string_agg(concat_ws('|', r.id, r.cost, r.old_price, r.new_price, r.status), ',' order by r.id), '')),
      'total', count(*),
      'counts', jsonb_build_object('update', count(*) filter (where r.status = 'update'), 'missing_cost', count(*) filter (where r.status = 'missing_cost'),
        'manual', count(*) filter (where r.status = 'manual'), 'unknown', count(*) filter (where r.status = 'unknown'),
        'unchanged', count(*) filter (where r.status = 'unchanged'), 'service', count(*) filter (where r.status = 'service')),
      'manual_prices', count(*) filter (where r.origin = 'manual' and r.status not in ('service', 'missing_cost')),
      'unknown_prices', count(*) filter (where r.origin is null and coalesce(r.old_price, 0) > 0 and r.status not in ('service', 'missing_cost')),
      'rows', coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'cost', r.cost, 'old', r.old_price, 'new', r.new_price, 'origin', r.origin, 'status', r.status)
                                 order by r.name, r.id) filter (where r.status <> 'service'), '[]'::jsonb))
    into v from public.bulk_price_rows(p_business_id, p_tier, p_pct, p_scope, p_purchase_id, coalesce(p_exclude_manual, true)) r;
  return v || jsonb_build_object('tier', p_tier, 'pct', p_pct, 'scope', p_scope, 'purchase_id', p_purchase_id, 'exclude_manual', coalesce(p_exclude_manual, true));
end $$;

create or replace function public.apply_bulk_price_update(p_business_id uuid, p_request_key text, p_tier text, p_pct numeric, p_scope text, p_purchase_id uuid,
  p_exclude_manual boolean, p_fingerprint text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_op public.bulk_price_updates%rowtype;
  v_id uuid := gen_random_uuid();
  v_preview jsonb;
  v_ids uuid[];
  v_new numeric[];
  v_n integer;
  v_actor text;
begin
  p_pct := round(p_pct, 2);
  perform public.bulk_price_check(p_business_id, p_tier, p_pct, p_scope, p_purchase_id);
  if p_request_key is null or length(p_request_key) not between 8 and 100 then
    raise exception 'This update is missing its request reference. Preview it again.' using errcode = '22023';
  end if;
  -- One bulk update per business at a time; the same request again returns what it did.
  perform pg_advisory_xact_lock(hashtextextended('bulk_price:' || p_business_id::text, 0));
  select * into v_op from public.bulk_price_updates where business_id = p_business_id and request_key = p_request_key;
  if found then
    return jsonb_build_object('id', v_op.id, 'updated', v_op.updated_count, 'counts', v_op.counts, 'replayed', true);
  end if;
  perform 1 from public.products where business_id = p_business_id order by id for update;
  v_preview := public.preview_bulk_price_update(p_business_id, p_tier, p_pct, p_scope, p_purchase_id, p_exclude_manual);
  if p_fingerprint is null or v_preview ->> 'fingerprint' <> p_fingerprint then
    raise exception 'PRICES_CHANGED: Some costs or prices changed since you previewed this update. Nothing was changed. Preview it again.' using errcode = 'P0001';
  end if;
  select array_agg((r ->> 'id')::uuid), array_agg((r ->> 'new')::numeric) into v_ids, v_new
    from jsonb_array_elements(v_preview -> 'rows') r where r ->> 'status' = 'update';
  v_n := coalesce(cardinality(v_ids), 0);
  if v_n = 0 then raise exception 'There is nothing to update with these choices.' using errcode = '22023'; end if;

  select a.staff_name into v_actor from public.pos_actor(p_business_id) a limit 1;
  insert into public.bulk_price_updates (id, business_id, request_key, tier, markup_pct, scope, purchase_id, exclude_manual, updated_count, counts, actor_id, actor_name)
  values (v_id, p_business_id, p_request_key, p_tier, p_pct, p_scope, case when p_scope = 'purchase' then p_purchase_id end, coalesce(p_exclude_manual, true), v_n, v_preview -> 'counts', auth.uid(), v_actor);

  perform set_config('carehub.' || p_tier || '_origin', 'bulk', true), set_config('carehub.price_source', 'bulk', true),
          set_config('carehub.bulk_price_id', v_id::text, true), set_config('carehub.price_pct', p_pct::text, true), set_config('carehub.price_actor', coalesce(v_actor, ''), true);
  if p_tier = 'retail' then
    update public.products p set price = u.n from unnest(v_ids, v_new) u(id, n) where p.id = u.id and p.business_id = p_business_id;
  else
    update public.products p set wholesale_price = u.n from unnest(v_ids, v_new) u(id, n) where p.id = u.id and p.business_id = p_business_id;
  end if;
  perform set_config('carehub.' || p_tier || '_origin', '', true), set_config('carehub.price_source', '', true),
          set_config('carehub.bulk_price_id', '', true), set_config('carehub.price_pct', '', true), set_config('carehub.price_actor', '', true);

  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when public.is_business_owner(p_business_id) then 'owner' else 'staff' end, p_business_id, 'pricing.bulk_update', 'bulk_price_update', v_id,
    jsonb_build_object('tier', p_tier, 'markup_pct', p_pct, 'scope', p_scope, 'purchase_id', p_purchase_id, 'exclude_manual', coalesce(p_exclude_manual, true),
                       'updated', v_n, 'counts', v_preview -> 'counts', 'staff_name', v_actor));
  return jsonb_build_object('id', v_id, 'updated', v_n, 'counts', v_preview -> 'counts', 'replayed', false);
end $$;

-- ── Reading the history ──
create or replace function public.get_product_price_history(p_business_id uuid, p_product_id uuid, p_limit integer default 20, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_cost boolean;
begin
  if auth.uid() is null or p_business_id is null or p_business_id not in (select public.current_business_ids()) then
    raise exception 'You can only read the price history of a business you belong to.' using errcode = '42501';
  end if;
  v_cost := coalesce(public.can_view_cost_price(p_business_id), false);
  return jsonb_build_object(
    'retail_origin', (select retail_price_origin from public.products where id = p_product_id and business_id = p_business_id),
    'wholesale_origin', (select wholesale_price_origin from public.products where id = p_product_id and business_id = p_business_id),
    'total', (select count(*) from public.product_price_history h where h.business_id = p_business_id and h.product_id = p_product_id and (v_cost or h.tier <> 'cost')),
    'rows', coalesce((select jsonb_agg(to_jsonb(x) order by x.id desc) from (
        select h.id, h.created_at, h.tier, h.old_price, h.new_price, h.origin, h.source, case when v_cost then h.markup_pct end markup_pct, h.actor_name, h.bulk_update_id
          from public.product_price_history h
         where h.business_id = p_business_id and h.product_id = p_product_id and (v_cost or h.tier <> 'cost')
         order by h.id desc limit least(greatest(coalesce(p_limit, 20), 1), 100) offset greatest(coalesce(p_offset, 0), 0)) x), '[]'::jsonb));
end $$;

create or replace function public.get_bulk_price_updates(p_business_id uuid, p_limit integer default 10)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not coalesce(public.can_edit_prices(p_business_id), false) or not coalesce(public.can_view_cost_price(p_business_id), false) then
    raise exception 'You are not allowed to see bulk price updates.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
    select id, tier, markup_pct, scope, purchase_id, exclude_manual, updated_count, counts, actor_name, created_at
      from public.bulk_price_updates where business_id = p_business_id order by created_at desc limit least(greatest(coalesce(p_limit, 10), 1), 50)) x), '[]'::jsonb);
end $$;

-- ── Purchases ──
-- Says how the prices of one purchase line came about, for products_price_origin. "Automatic" needs both the form's flag
-- and a price that is in fact the automatic one.
create or replace function public.set_purchase_price_origin(p_business_id uuid, p_line jsonb, p_cost numeric)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_sell numeric := public.purchase_num(p_line ->> 'sell'); v_whole numeric := public.purchase_num(p_line ->> 'wholesale');
begin
  perform set_config('carehub.price_source', 'purchase', true),
    set_config('carehub.retail_origin', case when coalesce(v_sell, 0) <= 0
      or (p_line ->> 'sell_auto' = 'true' and v_sell = public.auto_selling_price(p_business_id, 'retail', p_cost)) then 'auto' else 'manual' end, true),
    set_config('carehub.wholesale_origin', case when coalesce(v_whole, 0) <= 0
      or (p_line ->> 'wholesale_auto' = 'true' and v_whole = public.auto_selling_price(p_business_id, 'wholesale', p_cost)) then 'auto' else 'manual' end, true);
end $$;

do $$
declare
  f record; d text; r text[]; n integer;
begin
  for f in select p.oid, p.proname::text fn from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
            where ns.nspname = 'public' and p.proname in ('record_purchase', 'edit_purchase', 'sync_purchase_inventory') loop
    d := replace(pg_get_functiondef(f.oid), E'\r\n', E'\n');
    if position('set_purchase_price_origin' in d) > 0 then continue; end if;
    foreach r slice 1 in array case f.fn
      when 'record_purchase' then array[
        [$a$'apply_price', coalesce(e ->> 'apply_price', '') = 'true', 'batch', v_batch,$a$,
         $a$'apply_price', coalesce(e ->> 'apply_price', '') = 'true', 'sell_auto', coalesce(e ->> 'sell_auto', '') = 'true', 'wholesale_auto', coalesce(e ->> 'wholesale_auto', '') = 'true', 'batch', v_batch,$a$],
        [$a$v_apply := (l ->> 'apply_price')::boolean;$a$, $a$v_apply := (l ->> 'apply_price')::boolean;
    PERFORM public.set_purchase_price_origin(v_biz, l, v_cost);$a$],
        [$a$ceil(round(v_cost * 1.5, 2)) ELSE 0 END), v_whole, v_cost,$a$,
         $a$public.auto_selling_price(v_biz, 'retail', v_cost) ELSE 0 END), coalesce(v_whole, CASE WHEN v_sell IS NULL THEN public.auto_selling_price(v_biz, 'wholesale', v_cost) END), v_cost,$a$]]
      when 'edit_purchase' then array[
        [$a$v_apply := v_can_price AND coalesce(e ->> 'apply_price', '') = 'true';$a$, $a$v_apply := v_can_price AND coalesce(e ->> 'apply_price', '') = 'true';
    PERFORM public.set_purchase_price_origin(v_biz, e, v_cost);$a$],
        [$a$ceil(v_cost * 1.5) ELSE 0 END), v_whole, v_cost,$a$,
         $a$public.auto_selling_price(v_biz, 'retail', v_cost) ELSE 0 END), coalesce(v_whole, CASE WHEN v_sell IS NULL THEN public.auto_selling_price(v_biz, 'wholesale', v_cost) END), v_cost,$a$]]
      else array[
        [$a$v_whole := CASE WHEN public.purchase_num(e ->> 'wholesale') > 0 THEN round(public.purchase_num(e ->> 'wholesale'), 2) END;$a$,
         $a$v_whole := CASE WHEN public.purchase_num(e ->> 'wholesale') > 0 THEN round(public.purchase_num(e ->> 'wholesale'), 2) END;
      PERFORM public.set_purchase_price_origin(v_p.business_id, e, v_cost);$a$],
        [$a$ceil(round(v_cost * 1.5, 2)) ELSE 0 END), v_whole, v_cost,$a$,
         $a$public.auto_selling_price(v_p.business_id, 'retail', v_cost) ELSE 0 END), coalesce(v_whole, CASE WHEN v_sell IS NULL THEN public.auto_selling_price(v_p.business_id, 'wholesale', v_cost) END), v_cost,$a$]]
      end loop
      n := (length(d) - length(replace(d, r[1], ''))) / length(r[1]);
      if n <> 1 then raise exception '%: expected one "%", found %', f.fn, r[1], n; end if;
      d := replace(d, r[1], r[2]);
    end loop;
    execute d;
  end loop;
end $$;

revoke all on function public.products_price_origin(), public.products_price_history(), public.product_price_history_append_only(),
  public.auto_selling_price(uuid, text, numeric), public.bulk_price_rows(uuid, text, numeric, text, uuid, boolean),
  public.bulk_price_check(uuid, text, numeric, text, uuid), public.set_purchase_price_origin(uuid, jsonb, numeric) from public, anon, authenticated;
revoke all on function public.get_markup_defaults(uuid), public.set_markup_defaults(uuid, numeric, numeric), public.product_price_origins(uuid, uuid[]),
  public.preview_bulk_price_update(uuid, text, numeric, text, uuid, boolean), public.apply_bulk_price_update(uuid, text, text, numeric, text, uuid, boolean, text),
  public.get_product_price_history(uuid, uuid, integer, integer), public.get_bulk_price_updates(uuid, integer) from public, anon;
grant execute on function public.get_markup_defaults(uuid), public.set_markup_defaults(uuid, numeric, numeric), public.product_price_origins(uuid, uuid[]),
  public.preview_bulk_price_update(uuid, text, numeric, text, uuid, boolean), public.apply_bulk_price_update(uuid, text, text, numeric, text, uuid, boolean, text),
  public.get_product_price_history(uuid, uuid, integer, integer), public.get_bulk_price_updates(uuid, integer) to authenticated;
