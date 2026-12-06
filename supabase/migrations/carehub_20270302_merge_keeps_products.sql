-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270302_merge_keeps_products
-- Merging duplicate products keeps a copy and can be undone; different products,
-- different barcodes and plain deletes are refused. CODE_AUDIT A93.
-- Docs:  docs/architecture/Inventory-Duplicate-Merge.md
--        docs/audits/2026-12-06-products-disappearing-after-duplicate-merge.md
-- Tests: apps/carefind/src/test/inventory/mergeKeepsProducts.db.test.js (PGlite, with the live stock ledger,
--        current_business_ids(), is_business_owner() and the live products foreign keys)
--
-- Status: APPLIED 2026-12-06 as version 20261206171452, with the owner's go-ahead (statements unchanged; the 8 live
-- function bodies match this file by md5).
-- Pre-checks on the day: merge_duplicate_products was still carehub_20261220's (pg_get_functiondef md5
-- 51dd4ca5a4cb7cf34dac5285705d9b38); only delete_products and merge_duplicate_products delete from products; every
-- column used exists live (audit_log's NOT NULL actor_id / branch_id are filled as in delete_products).
-- After: anon and authenticated hold INSERT, UPDATE, REFERENCES, TRIGGER on products (no DELETE, TRUNCATE);
-- deleted_products and merged_products readable without the copy column; merged_products RLS on.
-- Live probe on the QA test pharmacy (one DO block that raised at the end; afterwards 15,334 products, 0 copies,
-- 0 audit rows, 0 new movements, the kept product's stock 119 as before):
--   owner merges Paracetamol 500mg into Paracetamol 1000mg:       refused MERGE_NOT_SAME
--   owner merges a copy with another barcode:                      refused MERGE_BARCODE_CONFLICT
--   owner, plain DELETE on products / reads deleted_products.product: refused 42501 / 42501
--   owner merges a true duplicate (5 in stock):                    merged, 5 units moved, 1 history row visible
--   cashier undoes it:                                             refused MERGE_NOT_ALLOWED
--   owner undoes it:                                               restored 1, 5 units back, own price and cost back;
--                                                                  audit inventory.products_merged, inventory.merge_restored
--   other businesses' products:                                    unchanged
-- Security advisors after: only authenticated_security_definer_function_executable for the two functions (intended).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY (investigated 2026-12-06, read-only, on the live database)
-- A pharmacy's products, barcodes included, vanished from POS search and scanning and had to be registered again.
-- They had been deleted: 18 by Inventory's "Clean up duplicates" on 2026-11-30, which merged different brands,
-- strengths and forms (grouped by name OR generic name before the A68 app fix); 18 more by plain DELETEs that left
-- no record. merge_duplicate_products:
--   1. hard-deleted the duplicates and kept no copy (bulk delete keeps one in deleted_products), so name, barcode,
--      prices and settings were lost and nothing could be undone;
--   2. neither carried the duplicate's barcode to the kept product nor treated two barcodes as two products;
--   3. accepted whatever group the screen sent: nothing on the server said the products were the same;
--   4. wrote nothing at all for a duplicate with no stock;
--   5. keyed its stock movements by the duplicate's id alone ('merge:<id>:out'), so merging a product a second time
--      (possible once a merge can be undone) would replay the first movement, move nothing, and delete the stock.
-- And the products policy "products of own business" is FOR ALL: any member of a business, in any role, can DELETE
-- products through the API, unrecorded, unrestorable, without canDelete. anon and authenticated also hold TRUNCATE.
-- Found alongside: deleted_products.product (the full row, cost_price included) is readable by every member, which
-- bypasses the cost-price guard (carehub_20270203): 584 costs, 4 businesses, on 2026-12-06. The app never reads it.
--
-- WHAT
-- 1. product_strength(text), product_identity(name, generic_name): the duplicate rule of the app
--    (apps/carehub/src/lib/productMatches.js, parseStrength / stripStrength / productIdentity) in SQL, so the
--    database applies the same rule. A parity test runs the same names through both.
-- 2. public.merged_products: a copy of each merged duplicate (the full row as JSON), the rows repointed from it to the
--    kept product, the reviews removed, the units moved and what happened to the kept product's barcode, grouped by
--    merge_id, with who merged and when. Read by members of the business without the copy itself (it holds cost
--    prices); written only by the functions below.
-- 3. merge_duplicate_products(business, keeper, duplicates), same signature and result plus merge_id and
--    barcode_set. Everything it did before, and:
--      * refuses a group whose products are not the same by the rule above (MERGE_NOT_SAME): brand name and strength
--        must match, and generic names must match where they are filled in;
--      * refuses a group with more than one barcode (MERGE_BARCODE_CONFLICT); when only a duplicate has one, the
--        kept product takes it, so the barcode keeps scanning;
--      * copies each duplicate, and the ids of every row it repoints, into merged_products before deleting it,
--        whether or not it had stock; one audit_log row per merge;
--      * keys its stock movements by merge: 'merge:<merge_id>:<duplicate>:out|in'.
-- 4. restore_merged_products(business, merge_id): undoes a merge. Each duplicate comes back under its ORIGINAL id
--    (so past sales lines and its ledger history refer to it again), the rows recorded as repointed go back to it,
--    removed reviews return, the barcode the kept product took is put back as it was, and its units move back
--    through the ledger as far as the kept product still holds them (it may have sold them since: the shortfall is
--    reported, to be counted, never forced below zero). A copy without a selling price comes back without stock (its
--    units stay on the kept product, reported as units_unpriced), so it cannot be sold at no price. Only the columns
--    the copy holds are written; the others take the table's defaults. A duplicate whose id is back already is
--    skipped; the plan's product limit is respected as in restore_deleted_products. Same people as merging.
--    Audit-logged.
-- 5. Plain DELETE and TRUNCATE on products are revoked from anon and authenticated. delete_products (restorable,
--    canDelete, SECURITY DEFINER) and merge_duplicate_products remain the ways to remove a product; foreign-key
--    cascades (a business deleted by the platform) are unaffected (referential actions do not check the caller's
--    table privileges).
-- 6. deleted_products: SELECT becomes column-level, without `product`.
--
-- SECURITY IMPLICATIONS
--   * Narrows access only: removes a delete path that bypassed canDelete and left no record; removes TRUNCATE (not
--     reachable through PostgREST, removed as defence in depth); closes cost prices in deleted_products.
--   * merge_duplicate_products and restore_merged_products are SECURITY DEFINER with search_path public, pg_temp,
--     check the caller first (owner, or active staff whose role grants canDelete) and touch only the named
--     business. EXECUTE: authenticated only.
--   * merged_products: RLS on; authenticated may SELECT their own business's rows, columns without the copy, the
--     repointed ids or the removed reviews; no client writes; anon nothing.
--   * product_strength / product_identity are IMMUTABLE helpers with no data access; EXECUTE revoked from clients.
--
-- ROLLBACK
--   grant delete, truncate on public.products to anon, authenticated;     -- restores the old (unsafe) grants
--   grant select on public.deleted_products to authenticated;
--   re-run supabase/migrations/carehub_20261220_merge_duplicate_products.sql (the previous merge);
--   drop function public.restore_merged_products(uuid, uuid);
--   drop table public.merged_products;     -- only after restoring anything still needed from it
--   drop function public.product_identity(text, text); drop function public.product_strength(text);

-- ── 1. The duplicate rule in SQL ─────────────────────────────────────────────────────────────────────────────────
-- Mirrors productMatches.js. STRENGTH_RE there:
--   (?<![\w.])NUM\s*UNIT(?![a-z])(?:\s*\/\s*NUM?\s*PERUNIT)?   flags gi
-- NUM = (\d+(?:[.,]\d+)*), UNIT = (mg|mcg|µg|ug|g|kg|ml|l|iu|units?|%|mmol|meq),
-- PERUNIT = (ml|l|g|mg|tab|tablet|dose|actuation|puff). Mass is canonical in mg, volume in ml, unit(s) as iu.
create or replace function public.product_strength_pattern()
returns text language sql immutable parallel safe set search_path = public, pg_temp as $$
  select '(?<![[:alnum:]_.])([0-9]+(?:[.,][0-9]+)*)[[:space:]]*(mg|mcg|µg|ug|g|kg|ml|l|iu|units?|%|mmol|meq)(?![a-z])'
      || '(?:[[:space:]]*/[[:space:]]*([0-9]+(?:[.,][0-9]+)*)?[[:space:]]*(ml|l|g|mg|tab|tablet|dose|actuation|puff))?'
$$;

-- "500" → 500; "10,000" → 10000 (thousands); "0,5" → 0.5 (decimal comma); anything else that is not a number → NULL.
create or replace function public.product_strength_number(p_text text)
returns numeric language sql immutable parallel safe set search_path = public, pg_temp as $$
  select case
    when p_text ~ '^[0-9]{1,3}(,[0-9]{3})+$' then replace(p_text, ',', '')::numeric
    when regexp_replace(p_text, ',', '.') ~ '^[0-9]+(\.[0-9]+)?$' then regexp_replace(p_text, ',', '.')::numeric
    else null
  end
$$;

-- canonicalAmount(): up to 6 decimals, no trailing zeros, unit made comparable. A number JavaScript reads as NaN is
-- written 'NaN', as the app writes it.
create or replace function public.product_strength_amount(p_num text, p_unit text)
returns text language sql immutable parallel safe set search_path = public, pg_temp as $$
  with u as (select lower(p_unit) u, public.product_strength_number(p_num) n),
  c as (
    select case
      when u in ('mg', 'mcg', 'µg', 'ug', 'g', 'kg') then n * case u when 'mg' then 1 when 'g' then 1000 when 'kg' then 1000000 else 0.001 end
      when u in ('ml', 'l') then n * case u when 'l' then 1000 else 1 end
      else n end v,
      case when u in ('mg', 'mcg', 'µg', 'ug', 'g', 'kg') then 'mg' when u in ('ml', 'l') then 'ml'
           when u in ('unit', 'units') then 'iu' else u end unit
    from u)
  select case when v is null then 'NaN' else trim_scale(round(round(v * 1000000) / 1000000, 6))::text end || unit from c
$$;

-- parseStrength(): every strength in the text, canonical, joined with '+'. '' when there is none.
create or replace function public.product_strength(p_text text)
returns text language sql immutable parallel safe set search_path = public, pg_temp as $$
  select coalesce(string_agg(
           public.product_strength_amount(m[1], m[2])
           || case when m[4] is not null
                   then '/' || public.product_strength_amount(coalesce(m[3], '1'), case when lower(m[4]) = 'tablet' then 'tab' else m[4] end)
                   else '' end,
           '+' order by ord), '')
    from regexp_matches(coalesce(p_text, ''), public.product_strength_pattern(), 'gi') with ordinality as t(m, ord)
$$;

-- normalize() of productMatches.js: lower, trim, drop everything but letters, digits, underscore and spaces, collapse
-- spaces (in that order, so a trailing space left by removed punctuation stays, as in the app).
create or replace function public.product_match_normalize(p_text text)
returns text language sql immutable parallel safe set search_path = public, pg_temp as $$
  select regexp_replace(
           regexp_replace(regexp_replace(lower(coalesce(p_text, '')), '^[[:space:]]+|[[:space:]]+$', '', 'g'),
                          '[^a-z0-9_[:space:]]', '', 'g'),
           '[[:space:]]+', ' ', 'g')
$$;

-- productIdentity(): { brand, generic, strength }. Products have no strength column: the strength is read from the
-- name, else the generic name.
create or replace function public.product_identity(p_name text, p_generic text)
returns jsonb language sql immutable parallel safe set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'brand', coalesce(nullif(public.product_match_normalize(regexp_replace(coalesce(p_name, ''), public.product_strength_pattern(), ' ', 'gi')), ''),
                      public.product_match_normalize(p_name)),
    'generic', public.product_match_normalize(regexp_replace(coalesce(p_generic, ''), public.product_strength_pattern(), ' ', 'gi')),
    'strength', coalesce(nullif(public.product_strength(p_name), ''), public.product_strength(p_generic)))
$$;

revoke all on function public.product_strength_pattern() from public, anon, authenticated;
revoke all on function public.product_strength_number(text) from public, anon, authenticated;
revoke all on function public.product_strength_amount(text, text) from public, anon, authenticated;
revoke all on function public.product_strength(text) from public, anon, authenticated;
revoke all on function public.product_match_normalize(text) from public, anon, authenticated;
revoke all on function public.product_identity(text, text) from public, anon, authenticated;

-- ── 2. Copies of merged products ─────────────────────────────────────────────────────────────────────────────────
create table if not exists public.merged_products (
  id                    uuid primary key default gen_random_uuid(),
  merge_id              uuid not null,
  business_id           uuid not null,
  keeper_id             uuid not null,
  keeper_name           text,
  product_id            uuid not null,
  product_name          text,
  product_barcode       text,
  product               jsonb not null,                 -- the full row before the merge (holds cost_price: not readable by clients)
  units_moved           integer not null default 0,     -- stock moved into the kept product (negative when it was below zero)
  repointed             jsonb not null default '{}',    -- { table: [row ids moved to the kept product] }
  removed_reviews       jsonb not null default '[]',    -- reviews removed by the one-review-per-customer rule (full rows)
  keeper_barcode_before text,                           -- the kept product's barcode before the merge
  keeper_barcode_set    text,                           -- the barcode the kept product took from this merge, if any
  merged_by             uuid,
  merged_by_name        text,
  merged_at             timestamptz not null default now(),
  restored_at           timestamptz,
  restored_by           uuid,
  units_returned        integer
);
create index if not exists merged_products_merge_idx on public.merged_products (business_id, merge_id);
create index if not exists merged_products_recent_idx on public.merged_products (business_id, merged_at desc);

alter table public.merged_products enable row level security;
drop policy if exists "merged products of own business" on public.merged_products;
create policy "merged products of own business" on public.merged_products for select to authenticated
  using (business_id in (select public.current_business_ids()) or public.is_platform_admin());

revoke all on public.merged_products from public, anon, authenticated;
grant select (id, merge_id, business_id, keeper_id, keeper_name, product_id, product_name, product_barcode, units_moved,
              merged_by_name, merged_at, restored_at, units_returned)
  on public.merged_products to authenticated;
grant all on public.merged_products to service_role;

-- ── 3. Merge duplicates: same products only, one barcode, a copy kept ──────────────────────────────────────────
create or replace function public.merge_duplicate_products(p_business_id uuid, p_keeper_id uuid, p_duplicate_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_merge_id       uuid := gen_random_uuid();
  v_owner          boolean;
  v_actor_name     text;
  v_dups           uuid[];
  v_locked         int;
  v_keeper         public.products;
  v_dup            public.products;
  v_kid            jsonb;
  v_id             jsonb;
  v_generics       int;
  v_barcodes       text[];
  v_keeper_barcode text;
  v_barcode_set    text;
  v_stock          integer;
  v_moved          bigint := 0;
  v_removed        jsonb;
  v_first          boolean := true;
  v_repointed      jsonb;
  v_ids            jsonb;
begin
  if auth.uid() is null then
    raise exception 'MERGE_NOT_ALLOWED: sign in to merge products' using errcode = '42501';
  end if;
  v_owner := public.is_business_owner(p_business_id);
  if not (v_owner or exists (
      select 1 from public.staff s
        join public.roles r on r.business_id = s.business_id and r.name = s.role
       where s.business_id = p_business_id and s.status = 'active'
         and lower(s.email) = lower(auth.email())
         and coalesce((r.permissions ->> 'canDelete')::boolean, false))) then
    raise exception 'MERGE_NOT_ALLOWED: only the owner, or a role allowed to delete products, can merge duplicates'
      using errcode = '42501';
  end if;

  select array_agg(distinct d) into v_dups
    from unnest(coalesce(p_duplicate_ids, '{}'::uuid[])) as d
   where d is not null and d <> p_keeper_id;
  if v_dups is null or cardinality(v_dups) = 0 then
    raise exception 'MERGE_INVALID: name at least one duplicate other than the product being kept' using errcode = 'check_violation';
  end if;

  -- Lock every product in the group in a stable order (two merges cannot deadlock).
  select count(*) into v_locked from (
    select id from public.products
     where business_id = p_business_id and id = any (v_dups || p_keeper_id)
     order by id
     for update) l;
  if v_locked <> cardinality(v_dups) + 1 then
    raise exception 'MERGE_NOT_FOUND: one or more of these products no longer exist in this business' using errcode = 'no_data_found';
  end if;

  select * into v_keeper from public.products where id = p_keeper_id;
  if exists (select 1 from public.products where id = any (v_dups || p_keeper_id) and tracking_mode <> 'none') then
    raise exception 'MERGE_TRACKED_UNSUPPORTED: batch-tracked products cannot be merged here yet' using errcode = 'check_violation';
  end if;
  -- A Service carries no stock; merging one with a stocked product would take units out and put them nowhere.
  if (select count(distinct (coalesce(category, '') = 'Services')) from public.products where id = any (v_dups || p_keeper_id)) > 1 then
    raise exception 'MERGE_INVALID: a service cannot be merged with a stocked product' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.ecommerce_products where business_id = p_business_id and product_id = p_keeper_id)
     and exists (select 1 from public.ecommerce_products where business_id = p_business_id and product_id = any (v_dups)) then
    raise exception 'MERGE_LISTING_CONFLICT: more than one of these products has a shop listing; remove the extra listing first' using errcode = 'check_violation';
  end if;
  if (select count(*) from public.ecommerce_products where business_id = p_business_id and product_id = any (v_dups)) > 1 then
    raise exception 'MERGE_LISTING_CONFLICT: more than one of these products has a shop listing; remove the extra listing first' using errcode = 'check_violation';
  end if;

  -- Same product: brand name and strength match the kept product's, and the generic names agree where filled in.
  v_kid := public.product_identity(v_keeper.name, v_keeper.generic_name);
  if coalesce(v_kid ->> 'brand', '') = '' then
    raise exception 'MERGE_NOT_SAME: "%" has no name to compare', v_keeper.name using errcode = 'check_violation';
  end if;
  for v_dup in select * from public.products where id = any (v_dups) order by id loop
    v_id := public.product_identity(v_dup.name, v_dup.generic_name);
    if (v_id ->> 'brand') is distinct from (v_kid ->> 'brand') or (v_id ->> 'strength') is distinct from (v_kid ->> 'strength') then
      raise exception 'MERGE_NOT_SAME: "%" and "%" are different products (the brand name or strength differs)', v_dup.name, v_keeper.name
        using errcode = 'check_violation';
    end if;
  end loop;
  select count(distinct g) into v_generics
    from (select public.product_identity(name, generic_name) ->> 'generic' g from public.products where id = any (v_dups || p_keeper_id)) x
   where g <> '';
  if v_generics > 1 then
    raise exception 'MERGE_NOT_SAME: these products have different generic names' using errcode = 'check_violation';
  end if;

  -- One barcode at most: a barcode identifies one product. The kept product takes a duplicate's barcode if it has none.
  select array_agg(distinct btrim(barcode) order by btrim(barcode)) into v_barcodes
    from public.products where id = any (v_dups || p_keeper_id) and coalesce(btrim(barcode), '') <> '';
  if coalesce(cardinality(v_barcodes), 0) > 1 then
    raise exception 'MERGE_BARCODE_CONFLICT: these products have different barcodes (%), so they are different products', array_to_string(v_barcodes, ', ')
      using errcode = 'check_violation';
  end if;
  v_keeper_barcode := nullif(btrim(coalesce(v_keeper.barcode, '')), '');
  if v_keeper_barcode is null and coalesce(cardinality(v_barcodes), 0) = 1 then
    v_barcode_set := v_barcodes[1];
  end if;

  select coalesce(nullif(s.full_name, ''), auth.email()) into v_actor_name
    from (select 1) one left join public.staff s
      on s.business_id = p_business_id and s.status = 'active' and lower(s.email) = lower(auth.email());

  -- Reviews: one per customer per product. Where a customer reviewed two products of the group, the most recent
  -- review stays; the others are removed here and kept in the copy (restored on undo).
  with ranked as (
    select id, row_number() over (partition by user_id order by created_at desc nulls last, id desc) rn
      from public.product_reviews
     where product_id = any (v_dups || p_keeper_id) and user_id is not null),
  gone as (
    delete from public.product_reviews pr using ranked where pr.id = ranked.id and ranked.rn > 1 returning pr.*)
  select coalesce(jsonb_agg(to_jsonb(gone)), '[]'::jsonb) into v_removed from gone;

  -- Each duplicate: move its stock through the ledger, repoint what refers to it (recording the ids), keep a copy.
  -- Positive stocks first, so the kept product is never taken below zero on the way to a non-negative total.
  for v_dup in
    select * from public.products where id = any (v_dups) order by (coalesce(stock, 0) < 0), id
  loop
    v_stock := case when coalesce(v_dup.category, '') = 'Services' then 0 else coalesce(v_dup.stock, 0) end;
    if v_stock <> 0 then
      perform public.apply_stock_change(
        p_business_id, v_dup.id, -v_stock, 'correction', null,
        'product_merge', p_keeper_id::text, v_merge_id::text,
        'Merged into ' || v_keeper.name, 'merge:' || v_merge_id || ':' || v_dup.id || ':out', null);
      perform public.apply_stock_change(
        p_business_id, p_keeper_id, v_stock, 'correction', null,
        'product_merge', v_dup.id::text, v_merge_id::text,
        'Merged from ' || v_dup.name, 'merge:' || v_merge_id || ':' || v_dup.id || ':in', null);
      v_moved := v_moved + v_stock;
    end if;

    v_repointed := '{}'::jsonb;
    with u as (update public.product_reviews set product_id = p_keeper_id where product_id = v_dup.id returning id)
      select coalesce(jsonb_agg(id), '[]'::jsonb) into v_ids from u;
    v_repointed := v_repointed || jsonb_build_object('product_reviews', v_ids);
    with u as (update public.ecommerce_products set product_id = p_keeper_id where business_id = p_business_id and product_id = v_dup.id returning id)
      select coalesce(jsonb_agg(id), '[]'::jsonb) into v_ids from u;
    v_repointed := v_repointed || jsonb_build_object('ecommerce_products', v_ids);
    with u as (update public.stock_batches set product_id = p_keeper_id where business_id = p_business_id and product_id = v_dup.id returning id)
      select coalesce(jsonb_agg(id), '[]'::jsonb) into v_ids from u;
    v_repointed := v_repointed || jsonb_build_object('stock_batches', v_ids);
    with u as (update public.out_of_stock set product_id = p_keeper_id where business_id = p_business_id and product_id = v_dup.id returning id)
      select coalesce(jsonb_agg(id), '[]'::jsonb) into v_ids from u;
    v_repointed := v_repointed || jsonb_build_object('out_of_stock', v_ids);
    with u as (update public.order_items set product_id = p_keeper_id where product_id = v_dup.id returning id)
      select coalesce(jsonb_agg(id), '[]'::jsonb) into v_ids from u;
    v_repointed := v_repointed || jsonb_build_object('order_items', v_ids);
    with u as (update public.shop_order_items set product_id = p_keeper_id where product_id = v_dup.id returning id)
      select coalesce(jsonb_agg(id), '[]'::jsonb) into v_ids from u;
    v_repointed := v_repointed || jsonb_build_object('shop_order_items', v_ids);
    with u as (update public.stock_validation_items set product_id = p_keeper_id where product_id = v_dup.id returning id)
      select coalesce(jsonb_agg(id), '[]'::jsonb) into v_ids from u;
    v_repointed := v_repointed || jsonb_build_object('stock_validation_items', v_ids);
    with u as (update public.stock_transfer_lines set from_product_id = p_keeper_id where from_product_id = v_dup.id returning id)
      select coalesce(jsonb_agg(id), '[]'::jsonb) into v_ids from u;
    v_repointed := v_repointed || jsonb_build_object('stock_transfer_lines_from', v_ids);
    with u as (update public.stock_transfer_lines set to_product_id = p_keeper_id where to_product_id = v_dup.id returning id)
      select coalesce(jsonb_agg(id), '[]'::jsonb) into v_ids from u;
    v_repointed := v_repointed || jsonb_build_object('stock_transfer_lines_to', v_ids);

    -- The copy is the row as it was before the merge. Removed reviews are kept with the duplicate they belonged to;
    -- the kept product's own removed reviews go with the first copy.
    insert into public.merged_products (merge_id, business_id, keeper_id, keeper_name, product_id, product_name, product_barcode,
                                        product, units_moved, repointed, removed_reviews, keeper_barcode_before, keeper_barcode_set,
                                        merged_by, merged_by_name)
    values (v_merge_id, p_business_id, p_keeper_id, v_keeper.name, v_dup.id, v_dup.name, nullif(btrim(coalesce(v_dup.barcode, '')), ''),
            to_jsonb(v_dup), v_stock, v_repointed,
            coalesce((select jsonb_agg(r) from jsonb_array_elements(v_removed) r
                       where (r ->> 'product_id')::uuid = v_dup.id or (v_first and (r ->> 'product_id')::uuid = p_keeper_id)), '[]'::jsonb),
            v_keeper.barcode, v_barcode_set, auth.uid(), v_actor_name);
    v_first := false;
  end loop;

  delete from public.products where business_id = p_business_id and id = any (v_dups);

  if v_barcode_set is not null then
    update public.products set barcode = v_barcode_set where id = p_keeper_id;
  end if;

  insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  values (auth.uid(), case when v_owner then 'owner' else 'staff' end, p_business_id, 'inventory.products_merged', 'merge', v_merge_id,
          jsonb_build_object('keeper_id', p_keeper_id, 'keeper_name', v_keeper.name, 'merged', cardinality(v_dups),
                             'units_moved', v_moved, 'barcode_set', v_barcode_set));

  return jsonb_build_object(
    'merge_id',    v_merge_id,
    'keeper_id',   p_keeper_id,
    'merged',      cardinality(v_dups),
    'units_moved', v_moved,
    'barcode_set', v_barcode_set,
    'stock',       (select stock from public.products where id = p_keeper_id));
end $$;

comment on function public.merge_duplicate_products(uuid, uuid, uuid[]) is
  'Merges duplicates into one kept product in one transaction. Refuses products that are not the same by the app''s '
  'rule (brand, strength, generic: MERGE_NOT_SAME) or carry different barcodes (MERGE_BARCODE_CONFLICT). Moves stock '
  'through apply_stock_change, repoints referencing rows, keeps a copy of each duplicate in merged_products (undo: '
  'restore_merged_products), then deletes the duplicates. Owner, or a role with canDelete. SECURITY DEFINER.';

revoke all on function public.merge_duplicate_products(uuid, uuid, uuid[]) from public, anon;
grant execute on function public.merge_duplicate_products(uuid, uuid, uuid[]) to authenticated;

-- ── 4. Undo a merge ──────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.restore_merged_products(p_business_id uuid, p_merge_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner         boolean;
  v_keeper_id     uuid;
  v_keeper        public.products;
  r               public.merged_products;
  v_cols          text;
  v_kstock        integer;
  v_back          integer;
  v_restored      int := 0;
  v_skipped_back  int := 0;
  v_skipped_limit int := 0;
  v_units_back    bigint := 0;
  v_units_short   bigint := 0;
  v_units_unpriced bigint := 0;
  v_limit         integer;
  v_count         integer;
  v_barcode_set   text;
  v_barcode_prev  text;
begin
  if auth.uid() is null then
    raise exception 'MERGE_NOT_ALLOWED: sign in to undo a merge' using errcode = '42501';
  end if;
  v_owner := public.is_business_owner(p_business_id);
  if not (v_owner or exists (
      select 1 from public.staff s
        join public.roles r2 on r2.business_id = s.business_id and r2.name = s.role
       where s.business_id = p_business_id and s.status = 'active'
         and lower(s.email) = lower(auth.email())
         and coalesce((r2.permissions ->> 'canDelete')::boolean, false))) then
    raise exception 'MERGE_NOT_ALLOWED: only the owner, or a role allowed to delete products, can undo a merge' using errcode = '42501';
  end if;

  select m.keeper_id into v_keeper_id from public.merged_products m
   where m.business_id = p_business_id and m.merge_id = p_merge_id limit 1;
  if v_keeper_id is null then
    raise exception 'RESTORE_NOT_FOUND: that merge was not found' using errcode = 'P0002';
  end if;
  -- The kept product may have been deleted since; its rows are then gone with it and only the copies come back.
  select * into v_keeper from public.products where id = v_keeper_id and business_id = p_business_id for update;

  -- The plan's product limit, as in restore_deleted_products: an expired plan does not stop putting back what was there.
  select public.plan_limit(b.plan, 'products') into v_limit from public.businesses b where b.id = p_business_id;
  select count(*) into v_count from public.products where business_id = p_business_id;

  for r in
    select * from public.merged_products m
     where m.business_id = p_business_id and m.merge_id = p_merge_id and m.restored_at is null
     order by m.product_name, m.id
     for update
  loop
    if exists (select 1 from public.products where id = r.product_id) then
      v_skipped_back := v_skipped_back + 1;
      continue;
    end if;
    if v_limit is not null and v_count >= v_limit then
      v_skipped_limit := v_skipped_limit + 1;
      continue;
    end if;

    -- The product as it was, under its original id, at no stock: its units come back through the ledger below.
    -- Only the columns the copy holds are written, so a column it lacks (a copy rebuilt from older records, or a
    -- column added to products since) takes the table's default instead of NULL.
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into v_cols
      from pg_attribute a
     where a.attrelid = 'public.products'::regclass and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
       and a.attname <> 'stock' and r.product ? a.attname;
    execute format('insert into public.products (%1$s, stock) select %1$s, 0 from jsonb_populate_record(null::public.products, $1)', v_cols)
      using r.product;
    v_count := v_count + 1;

    -- Rows recorded as repointed go back, where they still point at the kept product.
    update public.product_reviews set product_id = r.product_id
     where product_id = r.keeper_id and id in (select (jsonb_array_elements_text(r.repointed -> 'product_reviews'))::uuid);
    update public.ecommerce_products set product_id = r.product_id
     where business_id = p_business_id and product_id = r.keeper_id and id in (select (jsonb_array_elements_text(r.repointed -> 'ecommerce_products'))::uuid);
    update public.stock_batches set product_id = r.product_id
     where business_id = p_business_id and product_id = r.keeper_id and id in (select (jsonb_array_elements_text(r.repointed -> 'stock_batches'))::uuid);
    update public.out_of_stock set product_id = r.product_id
     where business_id = p_business_id and product_id = r.keeper_id and id in (select (jsonb_array_elements_text(r.repointed -> 'out_of_stock'))::uuid);
    update public.order_items set product_id = r.product_id
     where product_id = r.keeper_id and id in (select (jsonb_array_elements_text(r.repointed -> 'order_items'))::uuid);
    update public.shop_order_items set product_id = r.product_id
     where product_id = r.keeper_id and id in (select (jsonb_array_elements_text(r.repointed -> 'shop_order_items'))::uuid);
    update public.stock_validation_items set product_id = r.product_id
     where product_id = r.keeper_id and id in (select (jsonb_array_elements_text(r.repointed -> 'stock_validation_items'))::uuid);
    update public.stock_transfer_lines set from_product_id = r.product_id
     where from_product_id = r.keeper_id and id in (select (jsonb_array_elements_text(r.repointed -> 'stock_transfer_lines_from'))::uuid);
    update public.stock_transfer_lines set to_product_id = r.product_id
     where to_product_id = r.keeper_id and id in (select (jsonb_array_elements_text(r.repointed -> 'stock_transfer_lines_to'))::uuid);

    -- Reviews removed by the merge come back (one per customer per product still holds).
    insert into public.product_reviews
    select (jsonb_populate_record(null::public.product_reviews, x)).*
      from jsonb_array_elements(r.removed_reviews) x
    on conflict do nothing;

    -- Units back through the ledger, as far as the kept product still holds them. A duplicate that was below zero
    -- comes back at zero (its debt stays with the kept product): the ledger never takes a product below zero.
    -- A copy without a selling price (rebuilt from records that never showed one) comes back without stock, so it
    -- cannot be sold at no price: its units stay on the kept product until it is priced and counted.
    v_back := 0;
    if r.units_moved > 0 and v_keeper.id is not null and (r.product ->> 'price') is null then
      v_units_unpriced := v_units_unpriced + r.units_moved;
    elsif r.units_moved > 0 and v_keeper.id is not null then
      select stock into v_kstock from public.products where id = v_keeper.id;
      v_back := least(r.units_moved, greatest(coalesce(v_kstock, 0), 0));
      if v_back > 0 then
        perform public.apply_stock_change(
          p_business_id, v_keeper.id, -v_back, 'correction', null,
          'product_unmerge', r.product_id::text, p_merge_id::text,
          'Merge undone: back to ' || r.product_name, 'unmerge:' || r.id || ':out', null);
        perform public.apply_stock_change(
          p_business_id, r.product_id, v_back, 'correction', null,
          'product_unmerge', v_keeper.id::text, p_merge_id::text,
          'Merge undone: back from ' || v_keeper.name, 'unmerge:' || r.id || ':in', null);
      end if;
      v_units_back := v_units_back + v_back;
      v_units_short := v_units_short + (r.units_moved - v_back);
    end if;

    if r.keeper_barcode_set is not null then
      v_barcode_set := r.keeper_barcode_set;
      v_barcode_prev := r.keeper_barcode_before;
    end if;

    update public.merged_products set restored_at = now(), restored_by = auth.uid(), units_returned = v_back where id = r.id;
    v_restored := v_restored + 1;
  end loop;

  -- The barcode the kept product took from this merge goes back to what it was, unless it has been changed since.
  if v_barcode_set is not null and v_keeper.id is not null then
    update public.products set barcode = v_barcode_prev
     where id = v_keeper.id and btrim(coalesce(barcode, '')) = v_barcode_set;
  end if;

  if v_restored > 0 then
    insert into public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
    values (auth.uid(), case when v_owner then 'owner' else 'staff' end, p_business_id, 'inventory.merge_restored', 'merge', p_merge_id,
            jsonb_build_object('restored', v_restored, 'skipped_already_back', v_skipped_back, 'skipped_plan_limit', v_skipped_limit,
                               'units_returned', v_units_back, 'units_not_returned', v_units_short, 'units_unpriced', v_units_unpriced));
  end if;

  return jsonb_build_object('restored', v_restored, 'skipped_already_back', v_skipped_back, 'skipped_plan_limit', v_skipped_limit,
                            'units_returned', v_units_back, 'units_not_returned', v_units_short, 'units_unpriced', v_units_unpriced);
end $$;

comment on function public.restore_merged_products(uuid, uuid) is
  'Undoes a merge from merged_products: each duplicate back under its original id, repointed rows and removed reviews '
  'back, the kept product''s barcode as it was, units back through the ledger as far as the kept product still holds '
  'them (the rest reported as units_not_returned). Owner, or a role with canDelete. SECURITY DEFINER.';

revoke all on function public.restore_merged_products(uuid, uuid) from public, anon;
grant execute on function public.restore_merged_products(uuid, uuid) to authenticated;

-- ── 5. No plain DELETE (or TRUNCATE) of products from the API ───────────────────────────────────────────────────
revoke delete, truncate on public.products from anon, authenticated;

-- ── 6. deleted_products without the copy (it holds cost prices) ─────────────────────────────────────────────────
revoke select on public.deleted_products from authenticated;
grant select (id, deletion_id, business_id, product_id, product_name, deleted_by, deleted_by_name, deleted_all, deleted_at,
              restored_at, restored_by)
  on public.deleted_products to authenticated;
