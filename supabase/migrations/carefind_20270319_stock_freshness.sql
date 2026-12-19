-- carefind_20270319_stock_freshness
--
-- CODE_AUDIT A147: CareFind showed "In stock" from a stock figure that could be months old. products.updated_at is
-- no help: it moves only when stock crosses zero (seo_touch_products). This records, per product, when its stock was
-- last touched by a stock process, and gives the public view that date so CareFind can say how fresh a figure is.
--
-- Source of truth stays CareHub's stock records, nothing new is entered by hand:
--   * stock_movements      every sale, purchase receipt, stock count, direct edit, restock, return, opening figure;
--   * stock_validation_items  every product checked in a stock validation, including a check that changed nothing
--                         (the strongest "someone looked at the shelf" signal, and the one stock_movements misses).
-- System bookkeeping that says nothing about the shelf is not counted: product deletion write-offs, product
-- merge/unmerge corrections, operating-model switches.
--
-- Shape:
--   * public.product_stock_freshness(product_id, stock_checked_at): one row per product. No foreign key, so a
--     movement written while its product is being deleted can never fail on it; orphans are harmless (the view joins).
--     RLS on and no grants to anon/authenticated: it is read only through the definer view carefind_products.
--   * AFTER INSERT triggers on both source tables keep it current. The trigger function never raises: a freshness
--     bookkeeping failure must never block a sale or a stock count (it logs a WARNING instead).
--   * Backfill from the existing history.
--   * carefind_products gains one column at the end, stock_checked_at. Its definition is otherwise the live one,
--     unchanged (read 2026-12-19); visibility rules are untouched (A146 is a separate owner decision).
--
-- Reversible: see the DOWN block at the end.

begin;

create table if not exists public.product_stock_freshness (
  product_id        uuid primary key,
  stock_checked_at  timestamptz not null
);
alter table public.product_stock_freshness enable row level security;
revoke all on public.product_stock_freshness from public, anon, authenticated;
grant select on public.product_stock_freshness to service_role;

comment on table public.product_stock_freshness is
  'When each product''s stock was last touched by a stock process (stock_movements, stock_validation_items). Maintained by triggers; read through carefind_products. CODE_AUDIT A147.';

-- Which stock_movements count as evidence about the stock on hand.
create or replace function public.stock_freshness_counts(p_source_type text)
returns boolean
language sql
immutable
set search_path to 'public', 'pg_temp'
as $$
  select coalesce(p_source_type, '') not in ('product_deleted', 'product_merge', 'product_unmerge', 'operating_model_switch')
$$;
revoke all on function public.stock_freshness_counts(text) from public, anon, authenticated;

create or replace function public.touch_product_stock_freshness()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  -- Everything sits inside one guard: nothing here may ever block the stock write that fired it.
  begin
    if new.product_id is null then return null; end if;
    -- Nested, not "and": PL/pgSQL does not promise to skip the second operand, and stock_validation_items has no
    -- source_type (reading it there raises).
    if tg_table_name = 'stock_movements' then
      if not public.stock_freshness_counts(new.source_type) then return null; end if;
    end if;
    insert into public.product_stock_freshness as f (product_id, stock_checked_at)
    values (new.product_id, coalesce(new.created_at, now()))
    on conflict (product_id) do update set stock_checked_at = excluded.stock_checked_at
      where f.stock_checked_at < excluded.stock_checked_at;
  exception when others then
    raise warning 'product_stock_freshness not updated: %', sqlerrm;
  end;
  return null;
end
$$;
revoke all on function public.touch_product_stock_freshness() from public, anon, authenticated;

drop trigger if exists stock_movements_touch_freshness on public.stock_movements;
create trigger stock_movements_touch_freshness after insert on public.stock_movements
  for each row execute function public.touch_product_stock_freshness();

drop trigger if exists stock_validation_items_touch_freshness on public.stock_validation_items;
create trigger stock_validation_items_touch_freshness after insert on public.stock_validation_items
  for each row execute function public.touch_product_stock_freshness();

-- Backfill (idempotent: only ever moves a date forward).
insert into public.product_stock_freshness as f (product_id, stock_checked_at)
select product_id, max(t) from (
  select product_id, max(created_at) t from public.stock_movements
   where product_id is not null and created_at is not null and public.stock_freshness_counts(source_type)
   group by product_id
  union all
  select product_id, max(created_at) from public.stock_validation_items
   where product_id is not null and created_at is not null
   group by product_id
) ev
group by product_id
on conflict (product_id) do update set stock_checked_at = excluded.stock_checked_at
  where f.stock_checked_at < excluded.stock_checked_at;

-- The live definition (2026-12-19) with stock_checked_at appended. CREATE OR REPLACE keeps the grants and the owner.
create or replace view public.carefind_products as
 select p.id,
    p.business_id,
    p.owner_id,
    p.name,
    p.generic_name,
    p.category,
    p.emoji,
    p.image_url,
    p.description,
    p.whatsapp,
    p.sale_type,
    p.price_unit,
    p.min_purchase,
    p.seller_location,
    p.latitude,
    p.longitude,
    p.stock,
    p.list_on_carefind,
    p.created_at,
    p.rx_status,
    is_rx_restricted(p.rx_status) as rx_restricted,
        case
            when (is_rx_restricted(p.rx_status) or (b.show_prices = false)) then null::numeric
            else p.price
        end as price,
    ((not is_rx_restricted(p.rx_status)) and (b.show_prices is distinct from false)) as show_price,
    p.updated_at,
    p.reorder_level,
    f.stock_checked_at
   from products p
     left join businesses b on b.id = p.business_id
     left join product_stock_freshness f on f.product_id = p.id
  where ((p.list_on_carefind = true) and (not is_carefind_unpriced(p.rx_status, p.price)));

comment on column public.carefind_products.stock_checked_at is
  'When this product''s stock was last touched by a CareHub stock process; null when never. CareFind words availability from it (lib/stockAvailability.js).';

commit;

-- Check (expected: table locked, every listed product with history has a date, view column present):
--   select relrowsecurity from pg_class where oid = 'public.product_stock_freshness'::regclass;          -- true
--   select has_table_privilege('anon', 'public.product_stock_freshness', 'select');                      -- false
--   select count(*) filter (where stock_checked_at is not null), count(*) from public.carefind_products;
--
-- DOWN. Nothing depends on carefind_products (pg_depend, 2026-12-19), so the view can be recreated without the column.
-- CREATE OR REPLACE cannot drop a column, hence drop + create + the same grants it has live.
--   begin;
--   drop view public.carefind_products;
--   create view public.carefind_products as
--     <the select above without "f.stock_checked_at" and without "left join product_stock_freshness f ...">;
--   grant select on public.carefind_products to anon, authenticated;
--   grant all on public.carefind_products to service_role;
--   drop trigger stock_movements_touch_freshness on public.stock_movements;
--   drop trigger stock_validation_items_touch_freshness on public.stock_validation_items;
--   drop function public.touch_product_stock_freshness();
--   drop function public.stock_freshness_counts(text);
--   drop table public.product_stock_freshness;
--   commit;
