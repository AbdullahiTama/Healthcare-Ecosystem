-- ─────────────────────────────────────────────────────────────────────────────
-- carefind_20270322_public_business_listing — CODE_AUDIT A154, ADR-Business-Private-Fields option B, step 1
-- APPLIED to production 2026-12-19; both searches returned identical results before and after (anon, 4 probes).
--
-- WHY
-- The row policy "public can view active visible businesses" applies to every role, so any signed-in account can read
-- a listed business's private fields (owner, email, plan, plan_expires_at, referring_agent_id, referral_code_used,
-- consultation_medium_link). Column grants cannot fix that for `authenticated` (owners, members and admins need those
-- columns on their own rows, and seven policies read `email`). Option B narrows rows instead: everyone reads public
-- listings through this view, and a later step limits that policy to anon.
--
-- WHAT (additive: nothing that works today stops working)
-- 1. View public.carefind_businesses: active, listed, not soft-deleted businesses, public columns only. Owner-rights
--    view (like carefind_products), so it does not depend on the caller's row policies; security_barrier, so a
--    caller's filter cannot leak rows the view excludes. SELECT for anon, authenticated, service_role.
-- 2. search_carefind_businesses and search_carefind_products read business rows from the view instead of the table.
--    Same results today (the view's rows are exactly what the public policy allows); after the policy is narrowed they
--    keep working for signed-in callers.
-- PostgREST embeds through the view (e.g. carefind_products?select=*,businesses:carefind_businesses(name)) were
-- checked against a local PostgREST 12.2.3 before the app moved to them.
--
-- SECURITY
-- Exposes no row the public policy does not already show, and no column anon cannot already read except
-- shop_allow_pay_on_delivery (the seller's "pay on delivery" checkout option, which buyers are shown anyway). The view is
-- intentionally not security_invoker: it must keep serving listings once signed-in callers lose the public row
-- policy. Its WHERE clause is the whole access rule; keep it in step with that policy.
--
-- ROLLBACK
--   Re-run the two functions from carefind_20270320_facility_search.sql and carefind_20270209_business_coordinates.sql
--   (or replace carefind_businesses with businesses in them), then DROP VIEW public.carefind_businesses.
--   Only after the apps no longer read the view.
-- ─────────────────────────────────────────────────────────────────────────────

create or replace view public.carefind_businesses
with (security_barrier = true)
as
  select id, name, business_type, address, city, state, location_label, phone, whatsapp, website, hours, maps_link,
    cover_url, logo_url, description, latitude, longitude, lat, lng, booking_enabled, booking_type, booking_slots,
    consultation_medium, online_consultation_fee, physical_consultation_fee, show_prices, show_price_on_carefind,
    shop_allow_pay_on_delivery, status, visible_on_carefind, created_at, updated_at
    from public.businesses
   where status = 'active'
     and visible_on_carefind = true
     and deleted_at is null;

comment on view public.carefind_businesses is
  'Public facility listings: active, listed, not deleted; public columns only. CODE_AUDIT A154. Read this, not businesses, for anything a patient sees.';

revoke all on public.carefind_businesses from public, anon, authenticated;
grant select on public.carefind_businesses to anon, authenticated, service_role;

create or replace function public.search_carefind_businesses(
  p_query text default null,
  p_place text default null,
  p_types text[] default null,
  p_bookable boolean default false,
  p_lat double precision default null,
  p_lng double precision default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (id uuid, distance_m double precision, match_rank integer)
language sql
stable
security invoker
set search_path to 'public', 'pg_temp'
as $$
  with params as (
    select
      nullif(lower(btrim(coalesce(p_query, ''))), '') as q,
      nullif(lower(btrim(coalesce(p_place, ''))), '') as place,
      case when p_types is null or cardinality(p_types) = 0 then null
           else (select array_agg(lower(btrim(t))) from unnest(p_types) t where btrim(coalesce(t, '')) <> '') end as types,
      coalesce(p_bookable, false) as bookable,
      case when public.valid_coordinates(p_lat, p_lng) then p_lat end as ulat,
      case when public.valid_coordinates(p_lat, p_lng) then p_lng end as ulng,
      least(greatest(coalesce(p_limit, 20), 1), 100) as lim,
      least(greatest(coalesce(p_offset, 0), 0), 10000) as off
  ),
  pattern as (
    select p.*,
      replace(replace(replace(p.q, '\', '\\'), '%', '\%'), '_', '\_') as qesc,
      replace(replace(replace(p.place, '\', '\\'), '%', '\%'), '_', '\_') as pesc
    from params p
  ),
  matched as (
    select
      b.id,
      b.name,
      case
        when pt.q is null then 0
        when lower(coalesce(b.name, '')) like pt.qesc || '%' then 0
        when lower(coalesce(b.name, '')) like '%' || pt.qesc || '%' then 1
        else 2
      end as tier,
      case when public.valid_coordinates(b.latitude, b.longitude) then b.latitude
           when public.valid_coordinates(b.lat, b.lng) then b.lat end as plat,
      case when public.valid_coordinates(b.latitude, b.longitude) then b.longitude
           when public.valid_coordinates(b.lat, b.lng) then b.lng end as plng,
      pt.ulat, pt.ulng
    from public.carefind_businesses b
    cross join pattern pt
    where b.status = 'active'
      and b.visible_on_carefind = true
      and (pt.q is null
           or lower(coalesce(b.name, '')) like '%' || pt.qesc || '%'
           or lower(coalesce(b.business_type, '')) like '%' || pt.qesc || '%'
           or lower(coalesce(b.city, '')) like '%' || pt.qesc || '%'
           or lower(coalesce(b.state, '')) like '%' || pt.qesc || '%'
           or lower(coalesce(b.address, '')) like '%' || pt.qesc || '%')
      and (pt.place is null
           or lower(coalesce(b.city, '')) like '%' || pt.pesc || '%'
           or lower(coalesce(b.state, '')) like '%' || pt.pesc || '%')
      and (pt.types is null or lower(coalesce(b.business_type, '')) = any (pt.types))
      and (not pt.bookable or b.booking_enabled = true)
  ),
  measured as (
    select m.*,
      case when m.ulat is not null and m.plat is not null then
        2 * 6371000 * asin(least(1, sqrt(
          power(sin(radians(m.plat - m.ulat) / 2), 2)
          + cos(radians(m.ulat)) * cos(radians(m.plat)) * power(sin(radians(m.plng - m.ulng) / 2), 2)
        )))
      end as dist
    from matched m
  )
  select ms.id, ms.dist as distance_m, ms.tier as match_rank
    from measured ms
   order by
     case when ms.tier <= 1 then 0 else 1 end,
     ms.dist asc nulls last,
     ms.tier,
     lower(coalesce(ms.name, '')),
     ms.id
   limit (select lim from params)
  offset (select off from params)
$$;

create or replace function public.search_carefind_products(p_query text default null::text, p_lat double precision default null::double precision, p_lng double precision default null::double precision, p_sale_type text default null::text, p_limit integer default 100)
 returns table(id uuid, distance_m double precision, match_rank integer)
 language sql
 stable
 set search_path to 'public', 'pg_temp'
as $function$
  WITH params AS (
    SELECT
      nullif(lower(btrim(coalesce(p_query, ''))), '') AS q,
      CASE WHEN public.valid_coordinates(p_lat, p_lng) THEN p_lat END AS ulat,
      CASE WHEN public.valid_coordinates(p_lat, p_lng) THEN p_lng END AS ulng,
      nullif(nullif(lower(btrim(coalesce(p_sale_type, ''))), ''), 'all') AS sale_type,
      least(greatest(coalesce(p_limit, 100), 1), 200) AS lim
  ),
  pattern AS (
    SELECT q, ulat, ulng, sale_type, lim,
           replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') AS esc
      FROM params
  ),
  located AS (
    SELECT cp.*,
      CASE WHEN cp.business_id IS NOT NULL THEN b.latitude ELSE cp.latitude END::double precision AS loc_lat,
      CASE WHEN cp.business_id IS NOT NULL THEN b.longitude ELSE cp.longitude END::double precision AS loc_lng
    FROM public.carefind_products cp
    LEFT JOIN public.carefind_businesses b ON b.id = cp.business_id
  ),
  matched AS (
    SELECT
      l.id,
      l.created_at,
      l.stock,
      CASE
        WHEN pt.q IS NULL THEN 0
        WHEN lower(coalesce(l.name, '')) LIKE pt.esc || '%' OR lower(coalesce(l.generic_name, '')) LIKE pt.esc || '%' THEN 0
        WHEN lower(coalesce(l.name, '')) LIKE '%' || pt.esc || '%' OR lower(coalesce(l.generic_name, '')) LIKE '%' || pt.esc || '%' THEN 1
        ELSE 2
      END AS tier,
      CASE WHEN public.valid_coordinates(l.loc_lat, l.loc_lng) THEN l.loc_lat END AS plat,
      CASE WHEN public.valid_coordinates(l.loc_lat, l.loc_lng) THEN l.loc_lng END AS plng,
      pt.ulat, pt.ulng, pt.lim
    FROM located l
    CROSS JOIN pattern pt
    WHERE (pt.q IS NULL
           OR lower(coalesce(l.name, '')) LIKE '%' || pt.esc || '%'
           OR lower(coalesce(l.generic_name, '')) LIKE '%' || pt.esc || '%'
           OR lower(coalesce(l.category, '')) LIKE '%' || pt.esc || '%')
      AND (pt.sale_type IS NULL OR lower(coalesce(l.sale_type, '')) = pt.sale_type)
  ),
  measured AS (
    SELECT m.*,
      CASE WHEN m.ulat IS NOT NULL AND m.plat IS NOT NULL THEN
        2 * 6371000 * asin(least(1, sqrt(
          power(sin(radians(m.plat - m.ulat) / 2), 2)
          + cos(radians(m.ulat)) * cos(radians(m.plat)) * power(sin(radians(m.plng - m.ulng) / 2), 2)
        )))
      END AS dist
    FROM matched m
  )
  SELECT ms.id, ms.dist AS distance_m, ms.tier AS match_rank
    FROM measured ms
   ORDER BY
     CASE WHEN ms.tier <= 1 THEN 0 ELSE 1 END,
     CASE WHEN ms.stock IS NOT NULL AND ms.stock <= 0 THEN 1 ELSE 0 END,
     ms.dist ASC NULLS LAST,
     ms.tier,
     ms.created_at DESC NULLS LAST,
     ms.id
   LIMIT (SELECT lim FROM params)
$function$;

revoke all on function public.search_carefind_products(text, double precision, double precision, text, integer) from public;
grant execute on function public.search_carefind_products(text, double precision, double precision, text, integer) to anon, authenticated, service_role;
revoke all on function public.search_carefind_businesses(text, text, text[], boolean, double precision, double precision, integer, integer) from public;
grant execute on function public.search_carefind_businesses(text, text, text[], boolean, double precision, double precision, integer, integer) to anon, authenticated, service_role;
