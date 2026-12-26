-- ─────────────────────────────────────────────────────────────────────────────
-- Business websites: multiple pages, page sections and navigation.
-- 2026-12-21. Docs: docs/website-builder/WEBSITE_BUILDER_IMPLEMENTATION.md
-- Status: APPLIED to production 2026-12-21 with the owner's go-ahead (version 20261221221126, verified).
--   Tested on PGlite: apps/carefind/src/test/carehub-platform/websitePages.db.test.js
-- Apply after carehub_20270412 (needs carehub_20270335_business_websites).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHAT
--   A website's pages live in its content document (business_websites.draft / .published), next to the branding,
--   contact and template content they share:
--     content.pages       [{ id, title, slug, isHome, status 'published'|'draft', showInNav, showInFooter,
--                            seo { title, description }, sections [{ id, type, hidden, props }] }]
--     content.navigation  { showShop, shopLabel, footerShop }
--     content.redirects   [{ from, to }]: an old page address that now points at the page's new address
--   Keeping pages in the document means a page edit uses the existing draft → preview → publish workflow with its
--   revision check, the published snapshot stays one consistent unit, and changing the template keeps every page
--   (the content does not belong to a template). A website saved before pages existed has no content.pages and keeps
--   rendering as one home page built from its template, so the one published website is unaffected.
--
--   1. website_page_slug_reserved(slug): addresses the site itself uses (/shop, /cart, /checkout, …); a page may not
--      take one. Same list as RESERVED_PAGE_SLUGS in packages/shared-website/src/pages.js.
--   2. website_pages_problem(content): the first structural problem with content.pages / .redirects / .navigation, or
--      NULL. The same rules as pagesProblems() in the editor: at most 30 pages and 30 sections a page, a title on every
--      page, valid, unique and unreserved addresses, exactly one home page and that page live, at most 50 redirects.
--      Also refuses any string in the pages, navigation or redirects that starts with a script-capable URL scheme
--      (javascript:, vbscript:, data:, file:), ignoring the whitespace and control characters browsers ignore.
--   3. A trigger on business_websites runs it on every insert and every change of the draft, so save_website_draft (and
--      anything else that writes a draft) cannot store a broken or unsafe page structure; publish copies a draft that
--      has already passed.
--   4. website_public_site(slug) now returns the published pages only: draft pages and hidden sections are removed on
--      the server, so a draft page's text never reaches a visitor (not only hidden by the renderer).
--
-- SECURITY IMPLICATIONS
--   * No new grants. The trigger function is not callable by clients. website_pages_problem is IMMUTABLE and reads
--     only its argument (granted to authenticated for the editor's own checks; it reveals nothing).
--   * Page content is data. Section types come from the shared registry (SECTION_TYPES) and render as text through
--     React; there is no HTML or script field. Unknown section types are ignored by the renderer, so the database checks
--     only the shape of a type name and does not need changing when a section type is added.
--   * Draft pages and hidden sections never leave the database through the public function.
--
-- ROLLBACK
--   DROP TRIGGER business_websites_pages_check ON public.business_websites;
--   DROP FUNCTION public.business_websites_pages_check(), public.website_pages_problem(jsonb),
--     public.website_page_slug_reserved(text);
--   Re-create website_public_site from carehub_20270335 (section 6).
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Reserved page addresses ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.website_page_slug_reserved(p_slug text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT lower(p_slug) = ANY (ARRAY['shop', 'products', 'product', 'categories', 'category', 'cart', 'checkout', 'orders',
    'order', 'order-success', 'login', 'reset-password', 'verify-email', 'api', 'site', 'search', 'account', 'sitemap.xml',
    'robots.txt', 'assets', 'static'])
$$;
REVOKE ALL ON FUNCTION public.website_page_slug_reserved(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.website_page_slug_reserved(text) TO anon, authenticated, service_role;

-- 2. The page structure check ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.website_pages_problem(p_content jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_pages jsonb := p_content -> 'pages';
  v_redirects jsonb := p_content -> 'redirects';
  v_nav jsonb := p_content -> 'navigation';
  p jsonb;
  s jsonb;
  r jsonb;
  v_title text;
  v_slug text;
  v_slugs text[] := '{}';
  v_homes integer := 0;
  v_home_status text;
BEGIN
  IF p_content IS NULL OR jsonb_typeof(p_content) <> 'object' THEN
    RETURN 'The website content is not valid';
  END IF;

  IF v_nav IS NOT NULL AND jsonb_typeof(v_nav) NOT IN ('object', 'null') THEN
    RETURN 'The navigation settings are not valid';
  END IF;

  IF v_pages IS NOT NULL AND jsonb_typeof(v_pages) <> 'null' THEN
    IF jsonb_typeof(v_pages) <> 'array' THEN RETURN 'The pages are not valid'; END IF;
    IF jsonb_array_length(v_pages) > 30 THEN RETURN 'A website can have at most 30 pages.'; END IF;
    FOR p IN SELECT value FROM jsonb_array_elements(v_pages) LOOP
      IF jsonb_typeof(p) <> 'object' THEN RETURN 'The pages are not valid'; END IF;
      v_title := btrim(COALESCE(p ->> 'title', ''));
      IF v_title = '' OR char_length(v_title) > 80 THEN
        RETURN 'Every page needs a title of up to 80 characters.';
      END IF;
      v_slug := COALESCE(p ->> 'slug', '');
      IF v_slug !~ '^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$' THEN
        RETURN format('"%s": the address must be lowercase letters, numbers or hyphens (up to 48).', v_title);
      END IF;
      IF public.website_page_slug_reserved(v_slug) THEN
        RETURN format('"%s": /%s is used by the website itself. Choose another address.', v_title, v_slug);
      END IF;
      IF v_slug = ANY (v_slugs) THEN
        RETURN format('Two pages have the same address /%s.', v_slug);
      END IF;
      v_slugs := v_slugs || v_slug;
      IF p ? 'status' AND COALESCE(p ->> 'status', '') NOT IN ('published', 'draft') THEN
        RETURN format('"%s": the page status is not valid.', v_title);
      END IF;
      IF p -> 'isHome' = 'true'::jsonb THEN
        v_homes := v_homes + 1;
        v_home_status := COALESCE(p ->> 'status', 'published');
      END IF;
      IF p ? 'sections' AND jsonb_typeof(p -> 'sections') <> 'null' THEN
        IF jsonb_typeof(p -> 'sections') <> 'array' THEN RETURN format('"%s": the sections are not valid.', v_title); END IF;
        IF jsonb_array_length(p -> 'sections') > 30 THEN RETURN format('"%s" has more than 30 sections.', v_title); END IF;
        FOR s IN SELECT value FROM jsonb_array_elements(p -> 'sections') LOOP
          IF jsonb_typeof(s) <> 'object' OR COALESCE(s ->> 'type', '') !~ '^[a-z][a-z0-9_]{1,39}$' THEN
            RETURN format('"%s": a section is not valid.', v_title);
          END IF;
          IF s ? 'props' AND jsonb_typeof(s -> 'props') NOT IN ('object', 'null') THEN
            RETURN format('"%s": a section is not valid.', v_title);
          END IF;
        END LOOP;
      END IF;
    END LOOP;
    IF jsonb_array_length(v_pages) > 0 THEN
      IF v_homes <> 1 THEN RETURN 'Choose exactly one home page.'; END IF;
      IF v_home_status = 'draft' THEN
        RETURN 'The home page must be live. Make another page the home page before hiding this one.';
      END IF;
    END IF;
  END IF;

  IF v_redirects IS NOT NULL AND jsonb_typeof(v_redirects) <> 'null' THEN
    IF jsonb_typeof(v_redirects) <> 'array' OR jsonb_array_length(v_redirects) > 50 THEN
      RETURN 'The page redirects are not valid (50 at most).';
    END IF;
    FOR r IN SELECT value FROM jsonb_array_elements(v_redirects) LOOP
      IF jsonb_typeof(r) <> 'object'
         OR COALESCE(r ->> 'from', '') !~ '^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$'
         OR COALESCE(r ->> 'to', '') !~ '^([a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?)?$'
         OR r ->> 'from' = r ->> 'to' THEN
        RETURN 'The page redirects are not valid.';
      END IF;
    END LOOP;
  END IF;

  -- A link the renderer would refuse anyway (safeLink allows internal paths, https, tel and mailto only): refuse it
  -- here too, with browsers' leniency (they drop whitespace and control characters inside a scheme).
  IF EXISTS (
    SELECT 1
      FROM jsonb_path_query(jsonb_build_array(v_pages, v_nav, v_redirects), 'strict $.**') AS v
     WHERE jsonb_typeof(v) = 'string'
       AND regexp_replace(lower(v #>> '{}'), '[[:space:][:cntrl:]]', '', 'g') ~ '^(javascript|vbscript|data|file):'
  ) THEN
    RETURN 'A page contains a link that is not allowed. Use a page address, an https link, a phone number or an email.';
  END IF;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.website_pages_problem(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.website_pages_problem(jsonb) TO authenticated, service_role;

-- 3. Every draft write is checked ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.business_websites_pages_check()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_problem text;
BEGIN
  IF TG_OP = 'INSERT' OR NEW.draft IS DISTINCT FROM OLD.draft THEN
    v_problem := public.website_pages_problem(NEW.draft);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.business_websites_pages_check() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS business_websites_pages_check ON public.business_websites;
CREATE TRIGGER business_websites_pages_check
  BEFORE INSERT OR UPDATE OF draft ON public.business_websites
  FOR EACH ROW EXECUTE FUNCTION public.business_websites_pages_check();

-- 4. The public site: published pages only ──────────────────────────────────
-- Same result as carehub_20270335 for a site without pages. With pages: draft pages are removed, and hidden sections
-- are removed from the pages that remain.
CREATE OR REPLACE FUNCTION public.website_public_content(p_content jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN jsonb_typeof(p_content -> 'pages') = 'array' THEN jsonb_set(p_content, '{pages}', COALESCE((
      SELECT jsonb_agg(
               CASE WHEN jsonb_typeof(pg -> 'sections') = 'array' THEN jsonb_set(pg, '{sections}', COALESCE((
                 SELECT jsonb_agg(sec ORDER BY so)
                   FROM jsonb_array_elements(pg -> 'sections') WITH ORDINALITY AS x(sec, so)
                  WHERE COALESCE(sec -> 'hidden', 'false'::jsonb) <> 'true'::jsonb), '[]'::jsonb))
                    ELSE pg END
               ORDER BY po)
        FROM jsonb_array_elements(p_content -> 'pages') WITH ORDINALITY AS y(pg, po)
       WHERE COALESCE(pg ->> 'status', 'published') <> 'draft'), '[]'::jsonb))
    ELSE p_content
  END
$$;
REVOKE ALL ON FUNCTION public.website_public_content(jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.website_public_site(p_slug text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', w.id,
    'slug', w.slug,
    'template', w.published_template,
    'content', public.website_public_content(w.published),
    'published_at', w.published_at,
    'business', jsonb_build_object('id', b.id, 'name', b.name, 'business_type', b.business_type, 'city', b.city, 'state', b.state),
    'commerce_enabled', public.is_ecommerce_vendor_approved(b.id)
  )
  FROM public.business_websites w
  JOIN public.businesses b ON b.id = w.business_id
  WHERE w.slug = lower(btrim(p_slug)) AND w.status = 'published'
$$;
REVOKE ALL ON FUNCTION public.website_public_site(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.website_public_site(text) TO anon, authenticated, service_role;
