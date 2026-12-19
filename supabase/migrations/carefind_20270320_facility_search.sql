-- carefind_20270320_facility_search
--
-- CODE_AUDIT A148: CareFind's facility search ran in the browser. It filtered the public businesses rows, ordered them
-- by name, and sorted by distance only the rows it had already fetched, behind a "Near me" switch nothing ever turned
-- on. So "nearest pharmacy" was never answered across all facilities. This mirrors search_carefind_products
-- (carefind_20270207 / 20270209): one function ranks every matching facility on the server and pages through them.
--
-- search_carefind_businesses(p_query, p_place, p_types, p_bookable, p_lat, p_lng, p_limit, p_offset)
--   returns (id, distance_m, match_rank), best first; the caller then reads the rows it shows.
--   * Only public facilities: status 'active' and visible_on_carefind. It runs as the caller (SECURITY INVOKER), so the
--     public row policy on businesses applies as well; the explicit filter keeps a signed-in owner's hidden business
--     out of public results.
--   * p_query matches name, type, city, state and address (case-insensitive, LIKE wildcards escaped). Rank 0: name
--     starts with it; 1: name contains it; 2: matched elsewhere (or no query: 0).
--   * p_place keeps facilities whose city or state contains it. p_types keeps those business types (null/empty: all).
--     p_bookable keeps facilities that take online bookings.
--   * Distance only between valid coordinates (valid_coordinates, as products use): the patient's, sent only when they
--     chose to share their location, and the facility's saved latitude/longitude (lat/lng as the fallback the app
--     uses, lib/geo.js coordsFrom). A facility without a saved location gets no distance and sorts after those with
--     one, never a guessed distance.
--   * Order: name matches before other matches; then nearest; then rank, name, id (stable for paging).
--   * p_limit 1..100 (default 20); p_offset 0..10000.
--
-- Reversible: drop function public.search_carefind_businesses(text, text, text[], boolean, double precision,
-- double precision, integer, integer);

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
    from public.businesses b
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

revoke all on function public.search_carefind_businesses(text, text, text[], boolean, double precision, double precision, integer, integer) from public;
grant execute on function public.search_carefind_businesses(text, text, text[], boolean, double precision, double precision, integer, integer) to anon, authenticated, service_role;

comment on function public.search_carefind_businesses(text, text, text[], boolean, double precision, double precision, integer, integer) is
  'CareFind facility search, ranked on the server (match, then distance from the caller''s shared position, then name). Public facilities only; runs as the caller. CODE_AUDIT A148.';
