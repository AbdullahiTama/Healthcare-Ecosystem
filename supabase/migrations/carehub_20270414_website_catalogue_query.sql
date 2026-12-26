-- ─────────────────────────────────────────────────────────────────────────────
-- Business websites: filtered, sorted and paginated shop listing, on the server.
-- 2026-12-21. Docs: docs/website-builder/WEBSITE_BUILDER_IMPLEMENTATION.md (Product filters)
-- Status: APPLIED to production 2026-12-21 with the owner's go-ahead (version 20261221221303, verified).
--   Tested on PGlite: apps/carefind/src/test/carehub-platform/websiteCatalogueQuery.db.test.js
-- Apply after carehub_20270413_website_pages (needs carehub_20270335_business_websites).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHAT
--   website_public_catalogue_query(slug, search, category, subcategory, min_kobo, max_kobo, availability, sort, limit,
--   offset) → { total, items, facets } for a PUBLISHED site, NULL otherwise.
--     * rows: exactly website_catalogue_rows (carehub_20270335): the listings the business published on its website,
--       Active, unrestricted, not prescription-only, from an approved store; price as checkout charges it.
--     * search: name, generic name, description, category or subcategory, case-insensitive; LIKE wildcards in what
--       the visitor typed are matched literally. Trimmed, 100 characters at most.
--     * category: the listing's online category. subcategory: the product's inventory category (products.category),
--       only together with a category, matching the editor and the shop UI. There is no brand column anywhere in the
--       catalogue, so there is no brand filter (documented; the UI never offers a filter that cannot match).
--     * min_kobo / max_kobo: inclusive; a reversed range is swapped.
--     * availability: 'in_stock' (in stock or low stock) | 'out_of_stock'; anything else is no filter.
--     * sort: featured (in stock first, then name) | newest | oldest (published on the website) | price_asc |
--       price_desc | name_asc | name_desc; anything else is featured. Every order ends with the listing id, so pages
--       never repeat or skip a product.
--     * limit 1..60 (default 24), offset 0..10000.
--     * total: the count with every filter applied (what pagination needs).
--     * facets: what the filter panel may offer, from all of the site's rows: categories, the subcategories of the
--       chosen category, the price range, and in/out of stock counts.
--   Items carry the same fields as website_public_catalogue plus subcategory; never cost price, supplier or stock
--   beyond the capped orderable quantity.
--
-- SECURITY IMPLICATIONS
--   SECURITY DEFINER, granted to anon like the other public website reads, and exposes nothing they do not: it reads
--   only through website_catalogue_rows for a published site. All inputs are parameters (no dynamic SQL).
--
-- ROLLBACK
--   DROP FUNCTION public.website_public_catalogue_query(text, text, text, text, integer, integer, text, text, integer, integer);
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.website_public_catalogue_query(
  p_slug text,
  p_search text DEFAULT NULL,
  p_category text DEFAULT NULL,
  p_subcategory text DEFAULT NULL,
  p_min_kobo integer DEFAULT NULL,
  p_max_kobo integer DEFAULT NULL,
  p_availability text DEFAULT NULL,
  p_sort text DEFAULT 'featured',
  p_limit integer DEFAULT 24,
  p_offset integer DEFAULT 0)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH args AS (
    SELECT
      NULLIF(btrim(left(COALESCE(p_search, ''), 100)), '') AS search,
      NULLIF(btrim(COALESCE(p_category, '')), '') AS category,
      NULLIF(btrim(COALESCE(p_subcategory, '')), '') AS subcategory,
      LEAST(p_min_kobo, p_max_kobo) AS lo_both, GREATEST(p_min_kobo, p_max_kobo) AS hi_both,
      CASE WHEN p_availability IN ('in_stock', 'out_of_stock') THEN p_availability END AS availability,
      CASE WHEN p_sort IN ('featured', 'newest', 'oldest', 'price_asc', 'price_desc', 'name_asc', 'name_desc') THEN p_sort ELSE 'featured' END AS sort,
      LEAST(GREATEST(COALESCE(p_limit, 24), 1), 60) AS lim,
      LEAST(GREATEST(COALESCE(p_offset, 0), 0), 10000) AS off
  ), bounds AS (
    -- a reversed range is swapped; one bound alone is used as given
    SELECT a.*,
           CASE WHEN p_min_kobo IS NOT NULL AND p_max_kobo IS NOT NULL THEN a.lo_both ELSE p_min_kobo END AS lo,
           CASE WHEN p_min_kobo IS NOT NULL AND p_max_kobo IS NOT NULL THEN a.hi_both ELSE p_max_kobo END AS hi,
           '%' || replace(replace(replace(a.search, '\', '\\'), '%', '\%'), '_', '\_') || '%' AS pattern
      FROM args a
  ), site AS (
    SELECT w.business_id FROM public.business_websites w WHERE w.slug = lower(btrim(p_slug)) AND w.status = 'published'
  ), base AS (
    SELECT r.*, NULLIF(btrim(pr.category), '') AS subcategory
      FROM site
      CROSS JOIN LATERAL public.website_catalogue_rows(site.business_id) r
      JOIN public.products pr ON pr.id = r.product_id
  ), filtered AS (
    SELECT b.* FROM base b, bounds f
     WHERE (f.search IS NULL OR b.name ILIKE f.pattern OR b.generic_name ILIKE f.pattern OR b.description ILIKE f.pattern
            OR b.category ILIKE f.pattern OR b.subcategory ILIKE f.pattern)
       AND (f.category IS NULL OR b.category = f.category)
       AND (f.category IS NULL OR f.subcategory IS NULL OR b.subcategory = f.subcategory)
       AND (f.lo IS NULL OR b.price_kobo >= f.lo)
       AND (f.hi IS NULL OR b.price_kobo <= f.hi)
       AND (f.availability IS NULL
            OR (f.availability = 'in_stock' AND b.availability <> 'out_of_stock')
            OR (f.availability = 'out_of_stock' AND b.availability = 'out_of_stock'))
  ), page AS (
    SELECT x.* FROM filtered x, bounds f
     ORDER BY
       CASE WHEN f.sort = 'featured' THEN (x.availability = 'out_of_stock') END,
       CASE WHEN f.sort = 'price_asc' THEN x.price_kobo END ASC,
       CASE WHEN f.sort = 'price_desc' THEN x.price_kobo END DESC,
       CASE WHEN f.sort = 'newest' THEN x.published_at END DESC NULLS LAST,
       CASE WHEN f.sort = 'oldest' THEN x.published_at END ASC NULLS LAST,
       CASE WHEN f.sort = 'name_desc' THEN lower(x.name) END DESC,
       lower(x.name) ASC,
       x.listing_id
     LIMIT (SELECT lim FROM bounds) OFFSET (SELECT off FROM bounds)
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM filtered),
    'items', COALESCE((SELECT jsonb_agg(to_jsonb(p) - 'prescription_required') FROM page p), '[]'::jsonb),
    'facets', jsonb_build_object(
      'categories', COALESCE((SELECT jsonb_agg(c ORDER BY lower(c)) FROM (SELECT DISTINCT category c FROM base WHERE category IS NOT NULL) s), '[]'::jsonb),
      'subcategories', COALESCE((
        SELECT jsonb_agg(c ORDER BY lower(c)) FROM (
          SELECT DISTINCT b.subcategory c FROM base b, bounds f
           WHERE f.category IS NOT NULL AND b.category = f.category AND b.subcategory IS NOT NULL AND b.subcategory <> b.category) s), '[]'::jsonb),
      'price', (SELECT CASE WHEN count(*) > 0 THEN jsonb_build_object('min', min(price_kobo), 'max', max(price_kobo)) END FROM base),
      'availability', jsonb_build_object(
        'in_stock', (SELECT count(*) FROM base WHERE availability <> 'out_of_stock'),
        'out_of_stock', (SELECT count(*) FROM base WHERE availability = 'out_of_stock'))
    )
  )
  WHERE EXISTS (SELECT 1 FROM site)
$$;
REVOKE ALL ON FUNCTION public.website_public_catalogue_query(text, text, text, text, integer, integer, text, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.website_public_catalogue_query(text, text, text, text, integer, integer, text, text, integer, integer) TO anon, authenticated, service_role;
