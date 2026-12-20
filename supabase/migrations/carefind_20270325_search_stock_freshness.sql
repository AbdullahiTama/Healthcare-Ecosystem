-- CareFind medicine search: stock freshness in the ranking (CODE_AUDIT A147 follow-up, programme doc §10.7).
--
-- Before: within the name-match group, in stock (or unknown) came before out of stock, then distance. A figure last
-- confirmed months ago ranked the same as one confirmed this morning, so the nearest result could be a listing whose
-- stock nobody has checked.
-- After: within the name-match group, three availability tiers, then distance as before:
--   0  confirmed in stock: stock > 0 and stock_checked_at within the last 7 days (lib/stockAvailability.js,
--      STOCK_FRESH_DAYS), or a listing with no business (no CareHub stock process to confirm it; unchanged)
--   1  a business listing whose stock is unknown, never confirmed, or last confirmed more than 7 days ago
--   2  out of stock (stock <= 0), as before
-- This is the rule "Where to buy" already uses (rankSellers, `confirmed`); lib/nearbyRanking.js rankProducts applies
-- the same one when this function is missing.
--
-- Nothing else changes: same signature, result columns, filters, match tiers, limit, reads businesses through the
-- carefind_businesses view (carefind_20270322). No data is changed. The order moves; when a search
-- matches more rows than the limit, which rows make the cut moves with it (confirmed listings are kept first).
-- Security: stable SQL function with the caller's rights, as before; stock_checked_at is already a public column of
-- carefind_products. Grants restated below.
-- Rollback: re-run the search_carefind_products definition in carefind_20270322_public_business_listing.sql.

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
        WHEN l.stock IS NOT NULL AND l.stock <= 0 THEN 2
        WHEN l.business_id IS NOT NULL
             AND NOT coalesce(l.stock > 0 AND l.stock_checked_at >= now() - interval '7 days', false) THEN 1
        ELSE 0
      END AS availability,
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
     ms.availability,
     ms.dist ASC NULLS LAST,
     ms.tier,
     ms.created_at DESC NULLS LAST,
     ms.id
   LIMIT (SELECT lim FROM params)
$function$;

revoke all on function public.search_carefind_products(text, double precision, double precision, text, integer) from public;
grant execute on function public.search_carefind_products(text, double precision, double precision, text, integer) to anon, authenticated, service_role;
