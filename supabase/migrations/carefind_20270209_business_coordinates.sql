-- ─────────────────────────────────────────────────────────────────────────────
-- carefind_20270209_business_coordinates
-- Platform update Part C (item 12): docs/architecture/CareFind-Location-and-Distance.md (C-a).
--
-- WHY (live, 2026-12-14)
-- * 25 of 41 businesses had the placeholder (0, 0) as their location: CareHub registration saved `parseFloat(x) || 0`
--   when no location was given, and every reader took (0, 0), a point at sea south of Ghana, as a real place. Every
--   distance to those businesses was invented (about 800 km from Lagos for a pharmacy in Lagos).
-- * businesses has two coordinate pairs: registration writes lat/lng, CareHub Settings writes latitude/longitude, and
--   readers disagree on which they read. Two pharmacies (1,643 and 1,814 listed products) had their correct location
--   in latitude/longitude and (0, 0) in lat/lng, so they were right in search and at sea in the shop.
-- * search_carefind_products preferred a product's own coordinates over its business's saved location.
--
-- WHAT
-- 1. valid_coordinates(lat, lng): both present and finite, in range, and not (0, 0).
-- 2. Trigger businesses_sync_coordinates (BEFORE INSERT OR UPDATE): takes the pair the write changed
--    (latitude/longitude first when both did; on insert, or when neither changed, a valid latitude/longitude else
--    lat/lng), keeps it only if valid, and writes it to BOTH pairs. Every reader then sees one real location or none.
-- 3. Backfill with the same rule: valid latitude/longitude, else valid lat/lng, else none (NULL).
-- 4. search_carefind_products: a business product is measured from its business's location; only a listing with no
--    business (a personal seller) uses its own. An invalid pair counts as no location, so no distance is computed.
--    Everything else is the live definition (carefind_20270207), verbatim.
--
-- SECURITY IMPLICATIONS
-- * Who may write businesses is unchanged: the trigger runs after the existing guards (triggers fire in name order;
--   the guards are a_guard_business_insert, businesses_branch_*, businesses_guard_*, guard_*), changes only the four
--   coordinate columns, and is not SECURITY DEFINER.
-- * Business locations were already public on CareFind. The user's position is still only a parameter of the search
--   function (SECURITY INVOKER) and is never stored.
--
-- DATA EFFECT
-- 23 businesses lose the placeholder (0, 0) and have no location until the owner sets one in CareHub Settings
-- (CareFind then shows no distance, as the requirement asks, instead of an invented one). 2 businesses get their saved
-- latitude/longitude in lat/lng too. 7 businesses with valid lat/lng get it in latitude/longitude too; 9 with none stay without one. Nothing else.
--
-- ROLLBACK
--   DROP TRIGGER businesses_sync_coordinates ON public.businesses;
--   DROP FUNCTION public.businesses_sync_coordinates(); (valid_coordinates can stay; it is used by the search function)
--   Recreate search_carefind_products from carefind_20270207_nearby_product_search.sql.
--   The backfill is not reversed: the only values it removed were (0, 0) placeholders.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.valid_coordinates(p_lat double precision, p_lng double precision)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT p_lat IS NOT NULL AND p_lng IS NOT NULL
     AND p_lat BETWEEN -90 AND 90 AND p_lng BETWEEN -180 AND 180   -- also false for NaN and infinities
     AND NOT (p_lat = 0 AND p_lng = 0)
$$;

COMMENT ON FUNCTION public.valid_coordinates(double precision, double precision) IS
  'True for a usable location: both present, in range, and not the (0, 0) placeholder. carefind_20270209.';

REVOKE ALL ON FUNCTION public.valid_coordinates(double precision, double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.valid_coordinates(double precision, double precision) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.businesses_sync_coordinates()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_lat double precision;
  v_lng double precision;
  v_new_changed boolean;
  v_old_changed boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_new_changed := NEW.latitude IS DISTINCT FROM OLD.latitude OR NEW.longitude IS DISTINCT FROM OLD.longitude;
    v_old_changed := NEW.lat IS DISTINCT FROM OLD.lat OR NEW.lng IS DISTINCT FROM OLD.lng;
  ELSE
    v_new_changed := false;
    v_old_changed := false;
  END IF;

  IF v_new_changed THEN
    -- The write set latitude/longitude (CareHub Settings): it is the owner's decision, even to clear it.
    v_lat := NEW.latitude; v_lng := NEW.longitude;
  ELSIF v_old_changed THEN
    v_lat := NEW.lat; v_lng := NEW.lng;
  ELSIF public.valid_coordinates(NEW.latitude, NEW.longitude) THEN
    v_lat := NEW.latitude; v_lng := NEW.longitude;
  ELSE
    v_lat := NEW.lat; v_lng := NEW.lng;
  END IF;

  IF NOT public.valid_coordinates(v_lat, v_lng) THEN
    v_lat := NULL; v_lng := NULL;
  END IF;

  NEW.latitude := v_lat; NEW.longitude := v_lng;
  NEW.lat := v_lat;      NEW.lng := v_lng;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.businesses_sync_coordinates() IS
  'Keeps one valid business location in both coordinate pairs (latitude/longitude and lat/lng), or none. carefind_20270209.';

DROP TRIGGER IF EXISTS businesses_sync_coordinates ON public.businesses;
CREATE TRIGGER businesses_sync_coordinates
  BEFORE INSERT OR UPDATE ON public.businesses
  FOR EACH ROW EXECUTE FUNCTION public.businesses_sync_coordinates();

-- Backfill: only rows whose pairs are not already one valid location (or both empty) are touched.
UPDATE public.businesses b
   SET latitude  = s.la, longitude = s.lo, lat = s.la, lng = s.lo
  FROM (
    SELECT id,
           CASE WHEN public.valid_coordinates(latitude, longitude) THEN latitude
                WHEN public.valid_coordinates(lat, lng) THEN lat END AS la,
           CASE WHEN public.valid_coordinates(latitude, longitude) THEN longitude
                WHEN public.valid_coordinates(lat, lng) THEN lng END AS lo
      FROM public.businesses
  ) s
 WHERE s.id = b.id
   AND (b.latitude IS DISTINCT FROM s.la OR b.longitude IS DISTINCT FROM s.lo
        OR b.lat IS DISTINCT FROM s.la OR b.lng IS DISTINCT FROM s.lo);

-- Live definition (carefind_20270207), with the location precedence and validity changed (marked CHANGED).
CREATE OR REPLACE FUNCTION public.search_carefind_products(p_query text DEFAULT NULL::text, p_lat double precision DEFAULT NULL::double precision, p_lng double precision DEFAULT NULL::double precision, p_sale_type text DEFAULT NULL::text, p_limit integer DEFAULT 100)
 RETURNS TABLE(id uuid, distance_m double precision, match_rank integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH params AS (
    SELECT
      nullif(lower(btrim(coalesce(p_query, ''))), '') AS q,
      -- CHANGED: the user's position must be a valid location too.
      CASE WHEN public.valid_coordinates(p_lat, p_lng) THEN p_lat END AS ulat,
      CASE WHEN public.valid_coordinates(p_lat, p_lng) THEN p_lng END AS ulng,
      nullif(nullif(lower(btrim(coalesce(p_sale_type, ''))), ''), 'all') AS sale_type,
      least(greatest(coalesce(p_limit, 100), 1), 200) AS lim
  ),
  pattern AS (
    -- Escape LIKE wildcards so the query is matched literally.
    SELECT q, ulat, ulng, sale_type, lim,
           replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') AS esc
      FROM params
  ),
  located AS (
    -- CHANGED: a business product is where its business is; only a listing with no business uses its own location.
    SELECT cp.*,
      CASE WHEN cp.business_id IS NOT NULL THEN b.latitude ELSE cp.latitude END::double precision AS loc_lat,
      CASE WHEN cp.business_id IS NOT NULL THEN b.longitude ELSE cp.longitude END::double precision AS loc_lng
    FROM public.carefind_products cp
    LEFT JOIN public.businesses b ON b.id = cp.business_id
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
      -- CHANGED: an invalid pair, (0, 0) included, is no location.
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
