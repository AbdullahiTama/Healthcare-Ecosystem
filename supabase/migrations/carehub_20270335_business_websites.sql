-- ─────────────────────────────────────────────────────────────────────────────
-- Business websites: a branded public website per business, built from its CareHub account.
-- 2026-12-15; reworked 2026-12-17 onto the live publication model. Docs: docs/architecture/Product-Publication-and-Business-Websites.md
-- Status: APPLIED 2026-12-17 (version 20261217082225), owner's go-ahead. Applied text md5
--   68c37c918a761cd04a54112a60333b9c (this file at f2d622e, before this status line changed). Probes: carehub_20270336.
--   Tested on PGlite: apps/carefind/src/test/carehub-platform/businessWebsites.db.test.js
-- Apply after carehub_20270334_publication_website_channel. (Was carehub_20270326; renumbered 2026-12-17.)
-- Which products a site shows comes from product_publications (carehub_20270332, live): a listing is on a business's
-- website when its 'website' row is published and the listing is Active, unrestricted and not prescription-only.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHAT
--   * website_templates: the template registry (manufacturer, pharmacy, hospital, cosmetics, general). A template is a
--     row here plus a layout in packages/shared-website; adding a category is adding both. Read by everyone.
--   * business_websites: one per business. The editor saves a DRAFT (content jsonb, a revision number for conflict
--     detection); PUBLISH copies the draft revision the person previewed into the published snapshot, which is all the
--     public ever reads. Unpublish takes the site down without losing the draft or the snapshot. A slug gives the public
--     address (/site/<slug> on CareFind; <slug>.<base domain> where the deployment has a wildcard domain). A custom
--     domain can be requested; it is served only after the platform verifies it (manual: DNS and the Vercel domain are
--     platform steps).
--   * business_website_events: the audit trail (created, published, unpublished, template, address and domain changes).
--   * website_enquiries: enquiries, appointment requests, quote and distributor requests sent from a published site.
--     Rate limited per email and per site. The business is told in its notifications.
--   * Public reads go through SECURITY DEFINER functions that return only published content and website-published
--     products: website_public_site, website_public_catalogue, website_public_product, website_public_reviews,
--     website_resolve_host. They never return cost price, supplier, stock-ledger or any other business record; stock is
--     shown as availability with an orderable quantity capped at 50.
--   * Storage bucket website-assets (public read, images only, 5 MB) for logos, covers and banners, written only under
--     the business's own folder by someone who may manage its website.
--
-- PERMISSIONS
--   website_can_manage(business): the owner level or a role granting canManageWebsite. Enquiries (customer contact
--   details) are readable only by them, not by every staff member.
--
-- SECURITY IMPLICATIONS
--   * Writes to business_websites, its events and enquiries are function-only (no INSERT/UPDATE/DELETE for API roles).
--   * Website content is stored as data and rendered as text by the shared templates (React escaping); URLs are limited
--     to https and colours to #rrggbb by the renderer, and the draft is capped at 256 KB here.
--   * The public functions are granted to anon: they expose only what the business published.
--   * A custom domain is never served before a platform admin marks it verified (website_resolve_host).
--
-- ROLLBACK
--   DROP FUNCTION the functions below; DROP TABLE public.website_enquiries, public.business_website_events,
--   public.business_websites, public.website_templates; delete the website-assets bucket policies (and bucket, once
--   emptied).
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Templates ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.website_templates (
  key text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{1,30}$'),
  label text NOT NULL,
  description text NOT NULL DEFAULT '',
  business_types text[] NOT NULL DEFAULT '{}',
  sections text[] NOT NULL DEFAULT '{}',
  sort integer NOT NULL DEFAULT 100,
  is_active boolean NOT NULL DEFAULT true
);
ALTER TABLE public.website_templates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "website templates: everyone reads" ON public.website_templates;
CREATE POLICY "website templates: everyone reads" ON public.website_templates FOR SELECT TO anon, authenticated USING (true);
REVOKE ALL ON public.website_templates FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.website_templates TO anon, authenticated;
GRANT ALL ON public.website_templates TO service_role;

INSERT INTO public.website_templates (key, label, description, business_types, sections, sort) VALUES
  ('manufacturer', 'Manufacturers and Importers',
   'A corporate site: product portfolio by range, certifications and registrations, distribution network and partner enquiries.',
   ARRAY['manufacturer_importer', 'wholesale'],
   ARRAY['hero', 'about', 'portfolio', 'certifications', 'capabilities', 'distribution', 'products', 'promotions', 'testimonials', 'contact'], 10),
  ('pharmacy', 'Community Pharmacies',
   'A neighbourhood pharmacy: open-now hours, services, the online shop, health tips and directions.',
   ARRAY['pharmacy', 'wellness', 'optical', 'dental'],
   ARRAY['hero', 'hours', 'services', 'products', 'promotions', 'health_tips', 'testimonials', 'reviews', 'contact'], 20),
  ('hospital', 'Hospitals and Healthcare Facilities',
   'A facility site: emergency line, departments and specialties, the care team, insurance accepted and appointment requests.',
   ARRAY['hospital', 'clinic', 'laboratory'],
   ARRAY['emergency', 'hero', 'departments', 'team', 'appointments', 'insurance', 'facilities', 'products', 'testimonials', 'reviews', 'contact'], 30),
  ('cosmetics', 'Cosmetics Brands and Beauty Businesses',
   'A brand site: lookbook hero, collections, bestsellers with large imagery, skin and hair concerns, testimonials and social links.',
   ARRAY['cosmetics', 'skincare', 'aesthetic', 'spa', 'haircare'],
   ARRAY['hero', 'collections', 'products', 'concerns', 'promotions', 'testimonials', 'reviews', 'social', 'contact'], 40),
  ('general', 'General Healthcare Business',
   'A simple site for any other healthcare business: about, services, products and contact.',
   ARRAY['other'],
   ARRAY['hero', 'about', 'services', 'products', 'promotions', 'testimonials', 'contact'], 90)
ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description,
  business_types = EXCLUDED.business_types, sections = EXCLUDED.sections, sort = EXCLUDED.sort;

-- 2. Websites ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.business_websites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL UNIQUE REFERENCES public.businesses(id) ON DELETE CASCADE,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{1,46}[a-z0-9])$'),
  template text NOT NULL REFERENCES public.website_templates(key),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'unpublished')),
  draft jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(draft) = 'object'),
  draft_revision integer NOT NULL DEFAULT 1,
  published jsonb CHECK (published IS NULL OR jsonb_typeof(published) = 'object'),
  published_template text REFERENCES public.website_templates(key),
  published_revision integer,
  published_at timestamptz,
  published_by uuid,
  unpublished_at timestamptz,
  custom_domain text UNIQUE CHECK (custom_domain IS NULL OR custom_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$'),
  custom_domain_status text NOT NULL DEFAULT 'none' CHECK (custom_domain_status IN ('none', 'pending', 'verified', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
CREATE INDEX IF NOT EXISTS idx_business_websites_published ON public.business_websites (slug) WHERE status = 'published';

CREATE TABLE IF NOT EXISTS public.business_website_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  website_id uuid NOT NULL REFERENCES public.business_websites(id) ON DELETE CASCADE,
  business_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('created', 'published', 'unpublished', 'template_changed', 'address_changed',
                                         'domain_requested', 'domain_status_changed', 'domain_removed')),
  revision integer,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_id uuid,
  actor_email text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_website_events_site ON public.business_website_events (website_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.website_enquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  website_id uuid NOT NULL REFERENCES public.business_websites(id) ON DELETE CASCADE,
  business_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('enquiry', 'appointment', 'quote', 'distributor')),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 120),
  email text CHECK (email IS NULL OR (char_length(email) <= 200 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  phone text CHECK (phone IS NULL OR char_length(phone) <= 30),
  subject text CHECK (subject IS NULL OR char_length(subject) <= 200),
  message text NOT NULL CHECK (char_length(btrim(message)) BETWEEN 2 AND 4000),
  preferred_date date,
  preferred_time text CHECK (preferred_time IS NULL OR char_length(preferred_time) <= 40),
  customer_id uuid,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_progress', 'responded', 'closed', 'spam')),
  response_note text CHECK (response_note IS NULL OR char_length(response_note) <= 2000),
  handled_by uuid,
  handled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_website_enquiries_business ON public.website_enquiries (business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_website_enquiries_rate ON public.website_enquiries (website_id, lower(email), created_at);

-- 3. Who may manage a website ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.website_can_manage(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_business_id IN (SELECT public.current_business_ids())
     AND (
       public.is_business_owner(p_business_id)
       OR EXISTS (
         SELECT 1
           FROM public.staff s
           JOIN public.roles r ON r.business_id = s.business_id AND r.name = s.role
          WHERE s.business_id = p_business_id
            AND s.status = 'active'
            AND lower(s.email) = lower(btrim(auth.email()))
            AND COALESCE((r.permissions ->> 'canManageWebsite')::boolean, false)
       )
     )
$$;
REVOKE ALL ON FUNCTION public.website_can_manage(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.website_can_manage(uuid) TO authenticated, service_role;

-- 4. Row security: reads only; every write goes through the functions below ───
ALTER TABLE public.business_websites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_website_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.website_enquiries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "business websites: business members read" ON public.business_websites;
CREATE POLICY "business websites: business members read" ON public.business_websites FOR SELECT TO authenticated
  USING (business_id IN (SELECT public.current_business_ids()) OR public.is_platform_admin());
DROP POLICY IF EXISTS "website events: business members read" ON public.business_website_events;
CREATE POLICY "website events: business members read" ON public.business_website_events FOR SELECT TO authenticated
  USING (business_id IN (SELECT public.current_business_ids()) OR public.is_platform_admin());
DROP POLICY IF EXISTS "website enquiries: website managers read" ON public.website_enquiries;
CREATE POLICY "website enquiries: website managers read" ON public.website_enquiries FOR SELECT TO authenticated
  USING (public.website_can_manage(business_id));

REVOKE ALL ON public.business_websites, public.business_website_events, public.website_enquiries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.business_websites, public.business_website_events, public.website_enquiries TO authenticated;
GRANT ALL ON public.business_websites, public.business_website_events, public.website_enquiries TO service_role;

-- 5. Editing, publishing ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.website_slug_is_reserved(p_slug text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT lower(p_slug) = ANY (ARRAY['admin', 'api', 'app', 'www', 'mail', 'carefind', 'carehub', 'shop', 'store', 'orders',
    'order', 'site', 'sites', 'login', 'signin', 'signup', 'register', 'dashboard', 'support', 'help', 'static', 'assets',
    'cdn', 'media', 'auth', 'account', 'wallet', 'pay', 'payments', 'checkout', 'cart', 'news', 'live', 'admin-panel'])
$$;

CREATE OR REPLACE FUNCTION public.website_log(p_website uuid, p_business uuid, p_action text, p_revision integer, p_detail jsonb)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO public.business_website_events (website_id, business_id, action, revision, detail, actor_id, actor_email)
  VALUES (p_website, p_business, p_action, p_revision, COALESCE(p_detail, '{}'::jsonb), auth.uid(), auth.email())
$$;
REVOKE ALL ON FUNCTION public.website_log(uuid, uuid, text, integer, jsonb) FROM PUBLIC, anon, authenticated;

-- Saves the editor's draft (creating the website the first time). p_base_revision is the draft revision the editor
-- loaded: a different current revision means someone else saved in between, and nothing is overwritten.
CREATE OR REPLACE FUNCTION public.save_website_draft(
  p_business_id uuid, p_template text, p_slug text, p_draft jsonb, p_base_revision integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  w public.business_websites%ROWTYPE;
  v_slug text := lower(btrim(COALESCE(p_slug, '')));
BEGIN
  IF NOT public.website_can_manage(p_business_id) THEN
    RAISE EXCEPTION 'You are not allowed to manage this business''s website' USING ERRCODE = '42501';
  END IF;
  IF p_draft IS NULL OR jsonb_typeof(p_draft) <> 'object' THEN
    RAISE EXCEPTION 'The website content is not valid' USING ERRCODE = '22023';
  END IF;
  IF octet_length(p_draft::text) > 262144 THEN
    RAISE EXCEPTION 'The website content is too large (256 KB at most). Use image links rather than pasting images.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.website_templates WHERE key = p_template AND is_active) THEN
    RAISE EXCEPTION 'Choose one of the available templates' USING ERRCODE = '22023';
  END IF;
  IF v_slug !~ '^[a-z0-9]([a-z0-9-]{1,46}[a-z0-9])$' THEN
    RAISE EXCEPTION 'The web address must be 3 to 48 lowercase letters, numbers or hyphens, starting and ending with a letter or number' USING ERRCODE = '22023';
  END IF;
  IF public.website_slug_is_reserved(v_slug) THEN
    RAISE EXCEPTION 'That web address is reserved. Choose another.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.business_websites WHERE slug = v_slug AND business_id <> p_business_id) THEN
    RAISE EXCEPTION 'That web address is already taken. Choose another.' USING ERRCODE = '23505';
  END IF;

  SELECT * INTO w FROM public.business_websites WHERE business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.business_websites (business_id, slug, template, draft, draft_revision, updated_by)
    VALUES (p_business_id, v_slug, p_template, p_draft, 1, auth.uid())
    RETURNING * INTO w;
    PERFORM public.website_log(w.id, p_business_id, 'created', 1, jsonb_build_object('slug', v_slug, 'template', p_template));
  ELSE
    IF p_base_revision IS NOT NULL AND p_base_revision <> w.draft_revision THEN
      RAISE EXCEPTION 'Someone else saved this website since you opened it (revision %). Reload to see their changes.', w.draft_revision
        USING ERRCODE = '40001';
    END IF;
    IF w.template <> p_template THEN
      PERFORM public.website_log(w.id, p_business_id, 'template_changed', w.draft_revision + 1, jsonb_build_object('from', w.template, 'to', p_template));
    END IF;
    IF w.slug <> v_slug THEN
      PERFORM public.website_log(w.id, p_business_id, 'address_changed', w.draft_revision + 1, jsonb_build_object('from', w.slug, 'to', v_slug));
    END IF;
    UPDATE public.business_websites
       SET template = p_template, slug = v_slug, draft = p_draft, draft_revision = w.draft_revision + 1,
           updated_at = now(), updated_by = auth.uid()
     WHERE id = w.id
     RETURNING * INTO w;
  END IF;
  RETURN jsonb_build_object('id', w.id, 'slug', w.slug, 'template', w.template, 'status', w.status,
    'draft_revision', w.draft_revision, 'published_revision', w.published_revision);
END;
$$;
REVOKE ALL ON FUNCTION public.save_website_draft(uuid, text, text, jsonb, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_website_draft(uuid, text, text, jsonb, integer) TO authenticated, service_role;

-- Publishes exactly the draft revision the person previewed (a later save must be previewed first).
CREATE OR REPLACE FUNCTION public.publish_website(p_business_id uuid, p_revision integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  w public.business_websites%ROWTYPE;
BEGIN
  IF NOT public.website_can_manage(p_business_id) THEN
    RAISE EXCEPTION 'You are not allowed to manage this business''s website' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO w FROM public.business_websites WHERE business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Save the website before publishing it' USING ERRCODE = 'P0002'; END IF;
  IF p_revision IS DISTINCT FROM w.draft_revision THEN
    RAISE EXCEPTION 'The website changed since this preview (revision %). Preview it again, then publish.', w.draft_revision USING ERRCODE = '40001';
  END IF;
  IF COALESCE(btrim(w.draft #>> '{about,headline}'), '') = '' AND COALESCE(btrim(w.draft #>> '{about,description}'), '') = '' THEN
    RAISE EXCEPTION 'Add a headline or a description in About before publishing' USING ERRCODE = '23514';
  END IF;
  IF COALESCE(btrim(w.draft #>> '{contact,phone}'), '') = '' AND COALESCE(btrim(w.draft #>> '{contact,email}'), '') = ''
     AND COALESCE(btrim(w.draft #>> '{contact,whatsapp}'), '') = '' THEN
    RAISE EXCEPTION 'Add at least one way to contact you (phone, WhatsApp or email) before publishing' USING ERRCODE = '23514';
  END IF;
  UPDATE public.business_websites
     SET status = 'published', published = w.draft, published_template = w.template, published_revision = w.draft_revision,
         published_at = now(), published_by = auth.uid(), unpublished_at = NULL, updated_at = now()
   WHERE id = w.id;
  PERFORM public.website_log(w.id, p_business_id, 'published', w.draft_revision, jsonb_build_object('template', w.template, 'slug', w.slug));
  RETURN jsonb_build_object('id', w.id, 'slug', w.slug, 'status', 'published', 'published_revision', w.draft_revision);
END;
$$;
REVOKE ALL ON FUNCTION public.publish_website(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_website(uuid, integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.unpublish_website(p_business_id uuid, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  w public.business_websites%ROWTYPE;
BEGIN
  IF NOT public.website_can_manage(p_business_id) THEN
    RAISE EXCEPTION 'You are not allowed to manage this business''s website' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO w FROM public.business_websites WHERE business_id = p_business_id FOR UPDATE;
  IF NOT FOUND OR w.status <> 'published' THEN RAISE EXCEPTION 'The website is not published' USING ERRCODE = 'P0002'; END IF;
  UPDATE public.business_websites SET status = 'unpublished', unpublished_at = now(), updated_at = now() WHERE id = w.id;
  PERFORM public.website_log(w.id, p_business_id, 'unpublished', w.published_revision, jsonb_build_object('reason', left(p_reason, 500)));
  RETURN jsonb_build_object('id', w.id, 'status', 'unpublished');
END;
$$;
REVOKE ALL ON FUNCTION public.unpublish_website(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unpublish_website(uuid, text) TO authenticated, service_role;

-- A custom domain is requested here and served only once a platform admin has verified the DNS and the hosting.
CREATE OR REPLACE FUNCTION public.request_website_domain(p_business_id uuid, p_domain text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  w public.business_websites%ROWTYPE;
  v_domain text := lower(btrim(COALESCE(p_domain, '')));
BEGIN
  IF NOT public.website_can_manage(p_business_id) THEN
    RAISE EXCEPTION 'You are not allowed to manage this business''s website' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO w FROM public.business_websites WHERE business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Save the website first' USING ERRCODE = 'P0002'; END IF;
  IF v_domain = '' THEN
    UPDATE public.business_websites SET custom_domain = NULL, custom_domain_status = 'none', updated_at = now() WHERE id = w.id;
    PERFORM public.website_log(w.id, p_business_id, 'domain_removed', NULL, jsonb_build_object('domain', w.custom_domain));
    RETURN jsonb_build_object('custom_domain', NULL, 'custom_domain_status', 'none');
  END IF;
  IF v_domain !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$' OR v_domain ~ '(carefind|carehub|vercel)\.' THEN
    RAISE EXCEPTION 'Enter a domain you own, such as www.example.com' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.business_websites WHERE custom_domain = v_domain AND id <> w.id) THEN
    RAISE EXCEPTION 'That domain is already used by another website' USING ERRCODE = '23505';
  END IF;
  UPDATE public.business_websites SET custom_domain = v_domain, custom_domain_status = 'pending', updated_at = now() WHERE id = w.id;
  PERFORM public.website_log(w.id, p_business_id, 'domain_requested', NULL, jsonb_build_object('domain', v_domain));
  RETURN jsonb_build_object('custom_domain', v_domain, 'custom_domain_status', 'pending');
END;
$$;
REVOKE ALL ON FUNCTION public.request_website_domain(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_website_domain(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_website_domain_status(p_website_id uuid, p_status text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  w public.business_websites%ROWTYPE;
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Platform admins only' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('pending', 'verified', 'failed') THEN RAISE EXCEPTION 'Invalid domain status' USING ERRCODE = '22023'; END IF;
  SELECT * INTO w FROM public.business_websites WHERE id = p_website_id FOR UPDATE;
  IF NOT FOUND OR w.custom_domain IS NULL THEN RAISE EXCEPTION 'No domain requested for this website' USING ERRCODE = 'P0002'; END IF;
  UPDATE public.business_websites SET custom_domain_status = p_status, updated_at = now() WHERE id = w.id;
  PERFORM public.website_log(w.id, w.business_id, 'domain_status_changed', NULL,
    jsonb_build_object('domain', w.custom_domain, 'from', w.custom_domain_status, 'to', p_status));
END;
$$;
REVOKE ALL ON FUNCTION public.set_website_domain_status(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_website_domain_status(uuid, text) TO authenticated, service_role;

-- 6. Public reads (published content and website-published products only) ─────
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
    'content', w.published,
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

-- A verified custom domain resolves to its website's slug; anything else resolves to nothing.
CREATE OR REPLACE FUNCTION public.website_resolve_host(p_host text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT w.slug FROM public.business_websites w
   WHERE w.custom_domain = lower(btrim(split_part(p_host, ':', 1)))
     AND w.custom_domain_status = 'verified' AND w.status = 'published'
$$;
REVOKE ALL ON FUNCTION public.website_resolve_host(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.website_resolve_host(text) TO anon, authenticated, service_role;

-- The public rows of the website catalogue: the central catalogue's listings that the business published on its website
-- (a published 'website' row in product_publications, the single authority), read with the same lifecycle rule as the
-- CareFind policy: Active and unrestricted (a Paused listing keeps its row but leaves every channel), from an approved
-- store; never prescription-only. price_kobo is what create_shop_order charges (the online price, else the inventory
-- price), so the cart never disagrees with checkout. Nothing about cost, supplier or exact stock beyond 50 leaves here.
CREATE OR REPLACE FUNCTION public.website_catalogue_rows(p_business_id uuid)
RETURNS TABLE (
  listing_id uuid, product_id uuid, name text, generic_name text, description text, category text, sale_type text,
  price_kobo integer, availability text, max_order_qty integer, images text[], published_at timestamptz,
  prescription_required boolean, warnings text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT ep.id, p.id, p.name, p.generic_name, ep.description, ep.category, p.sale_type,
         COALESCE(ep.ecommerce_price_kobo, (p.price * 100)::int),
         CASE WHEN COALESCE(p.stock, 0) <= 0 THEN 'out_of_stock'
              WHEN p.reorder_level IS NOT NULL AND p.stock <= p.reorder_level THEN 'low_stock'
              ELSE 'in_stock' END,
         GREATEST(LEAST(COALESCE(p.stock, 0), 50), 0),
         COALESCE((SELECT array_agg(i.url ORDER BY i.position) FROM public.ecommerce_product_images i WHERE i.ecommerce_product_id = ep.id), ARRAY[]::text[]),
         pp.published_at,
         COALESCE(ep.prescription_required, false),
         ep.warnings
    FROM public.ecommerce_products ep
    JOIN public.products p ON p.id = ep.product_id AND p.business_id = ep.business_id
    JOIN public.product_publications pp
      ON pp.ecommerce_product_id = ep.id AND pp.business_id = ep.business_id
     AND pp.channel = 'website' AND pp.is_published
   WHERE ep.business_id = p_business_id
     AND ep.status = 'Active'
     AND NOT COALESCE(ep.is_restricted, false)
     AND NOT COALESCE(ep.prescription_required, false)
     AND NOT public.is_rx_restricted(p.rx_status)
     AND public.is_ecommerce_vendor_approved(ep.business_id)
$$;
REVOKE ALL ON FUNCTION public.website_catalogue_rows(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.website_public_catalogue(
  p_slug text, p_search text DEFAULT NULL, p_category text DEFAULT NULL, p_limit integer DEFAULT 60, p_offset integer DEFAULT 0)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH site AS (
    SELECT w.business_id FROM public.business_websites w WHERE w.slug = lower(btrim(p_slug)) AND w.status = 'published'
  ), rows AS (
    SELECT r.* FROM site, public.website_catalogue_rows(site.business_id) r
     WHERE (p_search IS NULL OR btrim(p_search) = ''
            OR r.name ILIKE '%' || btrim(p_search) || '%' OR r.generic_name ILIKE '%' || btrim(p_search) || '%'
            OR r.category ILIKE '%' || btrim(p_search) || '%')
       AND (p_category IS NULL OR btrim(p_category) = '' OR r.category = p_category)
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM rows),
    'categories', COALESCE((SELECT jsonb_agg(DISTINCT c.category) FROM site, public.website_catalogue_rows(site.business_id) c WHERE c.category IS NOT NULL), '[]'::jsonb),
    'items', COALESCE((
      SELECT jsonb_agg(to_jsonb(x) - 'prescription_required') FROM (
        SELECT * FROM rows ORDER BY (availability = 'out_of_stock'), name
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 60), 1), 200) OFFSET GREATEST(COALESCE(p_offset, 0), 0)
      ) x), '[]'::jsonb)
  )
  WHERE EXISTS (SELECT 1 FROM site)
$$;
REVOKE ALL ON FUNCTION public.website_public_catalogue(text, text, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.website_public_catalogue(text, text, text, integer, integer) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.website_public_product(p_slug text, p_listing_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT to_jsonb(r) - 'prescription_required'
    FROM public.business_websites w, public.website_catalogue_rows(w.business_id) r
   WHERE w.slug = lower(btrim(p_slug)) AND w.status = 'published' AND r.listing_id = p_listing_id
$$;
REVOKE ALL ON FUNCTION public.website_public_product(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.website_public_product(text, uuid) TO anon, authenticated, service_role;

-- The business's CareFind reviews, for a published site that shows them: rating, comment and date only.
CREATE OR REPLACE FUNCTION public.website_public_reviews(p_slug text, p_limit integer DEFAULT 6)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_business uuid;
  v_out jsonb;
BEGIN
  SELECT w.business_id INTO v_business FROM public.business_websites w
   WHERE w.slug = lower(btrim(p_slug)) AND w.status = 'published' AND COALESCE((w.published ->> 'showReviews')::boolean, false);
  IF v_business IS NULL OR to_regclass('public.reviews') IS NULL THEN RETURN jsonb_build_object('count', 0, 'average', NULL, 'items', '[]'::jsonb); END IF;
  EXECUTE $q$
    SELECT jsonb_build_object(
      'count', (SELECT count(*) FROM public.reviews WHERE business_id = $1),
      'average', (SELECT round(avg(rating)::numeric, 1) FROM public.reviews WHERE business_id = $1),
      'items', COALESCE((SELECT jsonb_agg(jsonb_build_object('rating', r.rating, 'comment', left(r.comment, 600), 'created_at', r.created_at))
                           FROM (SELECT rating, comment, created_at FROM public.reviews
                                  WHERE business_id = $1 AND comment IS NOT NULL AND btrim(comment) <> ''
                                  ORDER BY created_at DESC LIMIT $2) r), '[]'::jsonb))
  $q$ INTO v_out USING v_business, LEAST(GREATEST(COALESCE(p_limit, 6), 1), 20);
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION public.website_public_reviews(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.website_public_reviews(text, integer) TO anon, authenticated, service_role;

-- 7. Enquiries and appointment requests ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.submit_website_enquiry(
  p_slug text, p_kind text, p_name text, p_email text, p_phone text, p_subject text, p_message text,
  p_preferred_date date DEFAULT NULL, p_preferred_time text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  w public.business_websites%ROWTYPE;
  v_id uuid;
  v_email text := NULLIF(lower(btrim(COALESCE(p_email, ''))), '');
  v_phone text := NULLIF(btrim(COALESCE(p_phone, '')), '');
  v_kind text := COALESCE(NULLIF(btrim(p_kind), ''), 'enquiry');
BEGIN
  SELECT * INTO w FROM public.business_websites WHERE slug = lower(btrim(p_slug)) AND status = 'published';
  IF NOT FOUND THEN RAISE EXCEPTION 'This website is not available' USING ERRCODE = 'P0002'; END IF;
  IF v_kind NOT IN ('enquiry', 'appointment', 'quote', 'distributor') THEN RAISE EXCEPTION 'Unknown request type' USING ERRCODE = '22023'; END IF;
  IF v_email IS NULL AND v_phone IS NULL THEN RAISE EXCEPTION 'Give an email address or a phone number so the business can reply' USING ERRCODE = '22023'; END IF;
  IF v_kind = 'appointment' AND p_preferred_date IS NOT NULL AND p_preferred_date < current_date THEN
    RAISE EXCEPTION 'Choose a date from today onwards' USING ERRCODE = '22023';
  END IF;
  -- at most 5 requests a day from one email or phone to one site, and 60 an hour to one site
  IF (SELECT count(*) FROM public.website_enquiries e WHERE e.website_id = w.id AND e.created_at > now() - interval '1 day'
        AND ((v_email IS NOT NULL AND lower(e.email) = v_email) OR (v_phone IS NOT NULL AND e.phone = v_phone))) >= 5
     OR (SELECT count(*) FROM public.website_enquiries e WHERE e.website_id = w.id AND e.created_at > now() - interval '1 hour') >= 60 THEN
    RAISE EXCEPTION 'Too many requests. Please try again later or call the business.' USING ERRCODE = '54000';
  END IF;
  INSERT INTO public.website_enquiries (website_id, business_id, kind, name, email, phone, subject, message, preferred_date, preferred_time, customer_id)
  VALUES (w.id, w.business_id, v_kind, btrim(p_name), v_email, v_phone, NULLIF(btrim(COALESCE(p_subject, '')), ''), btrim(p_message),
          p_preferred_date, NULLIF(btrim(COALESCE(p_preferred_time, '')), ''), auth.uid())
  RETURNING id INTO v_id;
  INSERT INTO public.staff_notifications (business_id, staff_id, is_owner, kind, title, body, link)
  VALUES (w.business_id, NULL, true, 'website_enquiry',
    left(CASE v_kind WHEN 'appointment' THEN 'Appointment request from ' WHEN 'quote' THEN 'Quote request from '
                     WHEN 'distributor' THEN 'Distributor enquiry from ' ELSE 'Website enquiry from ' END || btrim(p_name), 200),
    left(btrim(p_message), 500), '/dashboard/website?tab=enquiries');
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.submit_website_enquiry(text, text, text, text, text, text, text, date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_website_enquiry(text, text, text, text, text, text, text, date, text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.update_website_enquiry(p_id uuid, p_status text, p_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  e public.website_enquiries%ROWTYPE;
BEGIN
  SELECT * INTO e FROM public.website_enquiries WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT public.website_can_manage(e.business_id) THEN
    RAISE EXCEPTION 'Enquiry not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_status NOT IN ('new', 'in_progress', 'responded', 'closed', 'spam') THEN RAISE EXCEPTION 'Invalid status' USING ERRCODE = '22023'; END IF;
  UPDATE public.website_enquiries
     SET status = p_status, response_note = COALESCE(NULLIF(btrim(COALESCE(p_note, '')), ''), response_note),
         handled_by = auth.uid(), handled_at = now()
   WHERE id = e.id;
END;
$$;
REVOKE ALL ON FUNCTION public.update_website_enquiry(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_website_enquiry(uuid, text, text) TO authenticated, service_role;

-- 8. Storage for logos, covers and banners (skipped where there is no storage schema, e.g. PGlite) ───────────────────
DO $storage$
BEGIN
  IF to_regclass('storage.buckets') IS NULL OR to_regclass('storage.objects') IS NULL THEN
    RAISE NOTICE 'No storage schema: website-assets bucket not created';
    RETURN;
  END IF;
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('website-assets', 'website-assets', true, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
  ON CONFLICT (id) DO UPDATE SET public = true, file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  EXECUTE 'DROP POLICY IF EXISTS "website assets: managers upload" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "website assets: managers update" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "website assets: managers delete" ON storage.objects';
  -- the first folder of the object name is the business id; only its website managers write there
  EXECUTE $p$CREATE POLICY "website assets: managers upload" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'website-assets' AND (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
                AND public.website_can_manage(((storage.foldername(name))[1])::uuid))$p$;
  EXECUTE $p$CREATE POLICY "website assets: managers update" ON storage.objects FOR UPDATE TO authenticated
    USING (bucket_id = 'website-assets' AND (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
           AND public.website_can_manage(((storage.foldername(name))[1])::uuid))$p$;
  EXECUTE $p$CREATE POLICY "website assets: managers delete" ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'website-assets' AND (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
           AND public.website_can_manage(((storage.foldername(name))[1])::uuid))$p$;
END
$storage$;
