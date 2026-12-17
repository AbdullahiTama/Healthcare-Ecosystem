-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270332_product_publications_capture
-- Brings into the repository, unchanged, the migration applied to production on 2026-12-14 as
-- carehub_20261214_product_publications (version 20261214223912). No branch of the repository had it (CODE_AUDIT A129).
-- What it holds: the channel publication model. product_publications (one row per listing and channel, carefind or
-- website) is the single authority for where a listing is published; set_product_publication(uuid, text, boolean) is
-- its only writer (refusing the website channel until carehub_20270334); the CareFind read policy on
-- ecommerce_products requires a published carefind row; tenant-scoped e-commerce image storage paths; an order-inbox
-- index. Its own comments below are the author's, unchanged.
-- Docs:  docs/architecture/Product-Publication-and-Business-Websites.md (section 1)
-- Tests: apps/carefind/src/test/carehub-platform/productPublication.db.test.js (PGlite)
--
-- Status: LIVE in production since 2026-12-14 (version 20261214223912); do not apply it there again. Any other database built
-- from this repository applies it in order, like every other migration.
-- Provenance: everything after the marker line below is byte-identical to the statements production recorded for
-- version 20261214223912 in supabase_migrations.schema_migrations (md5 6e303c8950d0c92b3604e5864394d4cb, 16,807 bytes), read on 2026-12-17.
-- ─────────────────────────────────────────────────────────────────────────────
-- ── live text (byte-identical to production; do not edit below this line) ──────────────────────────────────
-- Phase 1: channel publication model + e-commerce storage path hardening.
--
-- product_publications is the single authority for "which channel is this ecommerce product
-- published on". It is deliberately separate from:
--   * ecommerce_products.status / is_restricted (sellability lifecycle), and
--   * products.list_on_carefind (legacy business-directory listing, not Shop/website publication).
--
-- Phase 1 enables only the CareFind channel. Website publication is represented in the model so
-- Phase 2 does not need a schema rewrite, but the RPC rejects the website channel until business
-- websites and website checkout ship.
--
-- This repository change does not apply the migration to production; deployment uses the normal
-- Supabase migration pipeline. Local tests execute it against an isolated PGlite database.

-- ── 1. Keys needed by the publication model and capability helper ────────────
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'public.ecommerce_products'::regclass
       AND conname = 'ecommerce_products_id_business_id_key'
  ) THEN
    ALTER TABLE public.ecommerce_products
      ADD CONSTRAINT ecommerce_products_id_business_id_key UNIQUE (id, business_id);
  END IF;

  -- can_add_products() resolves staff.role by name within a business. Production has 25 roles
  -- and 25 distinct (business_id, name) pairs at 2026-12-14, so this closes the ambiguity
  -- without a data rewrite and prevents a future duplicate from widening access.
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'public.roles'::regclass
       AND conname = 'roles_business_id_name_key'
  ) THEN
    ALTER TABLE public.roles
      ADD CONSTRAINT roles_business_id_name_key UNIQUE (business_id, name);
  END IF;
END $$;

-- ── 2. Table ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.product_publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  ecommerce_product_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('carefind', 'website')),
  is_published boolean NOT NULL DEFAULT false,
  published_at timestamptz,
  unpublished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_publications_product_fk
    FOREIGN KEY (ecommerce_product_id, business_id)
    REFERENCES public.ecommerce_products(id, business_id)
    ON DELETE CASCADE,
  CONSTRAINT product_publications_product_channel_key
    UNIQUE (ecommerce_product_id, channel)
);

CREATE INDEX IF NOT EXISTS product_publications_business_channel_idx
  ON public.product_publications (business_id, channel)
  WHERE is_published;

COMMENT ON TABLE public.product_publications IS
  'Channel publication intent for ecommerce_products. Rows persist when a product is paused or restricted; the read predicate decides effective visibility.';

-- ── 3. Publishability guard (defence in depth behind the RPC) ─────────────────
CREATE OR REPLACE FUNCTION public.product_publications_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_product record;
BEGIN
  IF NEW.is_published THEN
    SELECT id, business_id, status, is_restricted
      INTO v_product
      FROM public.ecommerce_products
     WHERE id = NEW.ecommerce_product_id;

    IF v_product.id IS NULL OR v_product.business_id <> NEW.business_id THEN
      RAISE EXCEPTION 'Ecommerce product not found for this business' USING ERRCODE = '23514';
    END IF;
    IF v_product.status <> 'Active' THEN
      RAISE EXCEPTION 'Only Active products can be published' USING ERRCODE = '23514';
    END IF;
    IF v_product.is_restricted THEN
      RAISE EXCEPTION 'Restricted products cannot be published' USING ERRCODE = '23514';
    END IF;
    IF NOT public.is_ecommerce_vendor_approved(NEW.business_id) THEN
      RAISE EXCEPTION 'Business must be an approved e-commerce vendor before publishing' USING ERRCODE = '23514';
    END IF;
    IF NOT public.is_ecommerce_product_complete(NEW.ecommerce_product_id) THEN
      RAISE EXCEPTION 'Product setup is incomplete: description, category and at least one image are required' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.is_published THEN
      NEW.published_at := COALESCE(NEW.published_at, now());
      NEW.unpublished_at := NULL;
    ELSE
      NEW.unpublished_at := COALESCE(NEW.unpublished_at, now());
    END IF;
  ELSIF OLD.is_published IS DISTINCT FROM NEW.is_published THEN
    IF NEW.is_published THEN
      NEW.published_at := now();
      NEW.unpublished_at := NULL;
    ELSE
      NEW.unpublished_at := now();
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_product_publications_guard ON public.product_publications;
CREATE TRIGGER trg_product_publications_guard
  BEFORE INSERT OR UPDATE ON public.product_publications
  FOR EACH ROW EXECUTE FUNCTION public.product_publications_guard();

-- ── 4. Backfill CareFind publication for currently publicly visible products ──
-- Mirrors the pre-migration catalogue predicate (Active, not restricted, approved vendor,
-- complete setup), but not stock/prescription checks: publication intent persists for
-- out-of-stock or prescription products, while the read policy continues to hide them.
-- Production measurement at 2026-12-14: 13 Active/approved/complete products -> 13 rows;
-- effective public visibility stays at 8 (5 hidden by sellability/prescription).
INSERT INTO public.product_publications (business_id, ecommerce_product_id, channel, is_published, published_at)
SELECT ep.business_id,
       ep.id,
       'carefind',
       true,
       COALESCE(ep.active_at, now())
  FROM public.ecommerce_products ep
 WHERE ep.status = 'Active'
   AND ep.is_restricted = false
   AND public.is_ecommerce_vendor_approved(ep.business_id)
   AND public.is_ecommerce_product_complete(ep.id)
ON CONFLICT (ecommerce_product_id, channel) DO NOTHING;

-- ── 5. Authorization: reuse the established capability helper ────────────────
-- Production already has public.can_add_products(uuid) (2027 staff-reactivation ledger) and
-- public.is_business_owner(uuid). The latter is used by dozens of clinical/tenant functions,
-- including hospital_can_configure, so this migration must not replace it. Phase 1 therefore
-- reuses can_add_products for the only capability it needs; a generic has_capability() will be
-- introduced only when Phase 2 defines its complete capability registry.
DO $$
BEGIN
  IF to_regprocedure('public.can_add_products(uuid)') IS NULL THEN
    RAISE EXCEPTION 'public.can_add_products(uuid) is required by set_product_publication; baseline the 2027 helper before applying this migration';
  END IF;

  IF to_regprocedure('public.is_business_owner(uuid)') IS NULL THEN
    RAISE EXCEPTION 'public.is_business_owner(uuid) is required for publication audit attribution; baseline the 2027 helper before applying this migration';
  END IF;
END $$;

-- ── 6. RLS: public read of published rows, tenant read of all own rows ───────
-- No INSERT/UPDATE/DELETE policy or grant: writes go only through set_product_publication().
ALTER TABLE public.product_publications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.product_publications FROM anon, authenticated;
GRANT SELECT ON TABLE public.product_publications TO anon, authenticated;
GRANT ALL ON TABLE public.product_publications TO service_role;

DROP POLICY IF EXISTS product_publications_public_read ON public.product_publications;
CREATE POLICY product_publications_public_read
  ON public.product_publications
  FOR SELECT
  TO PUBLIC
  USING (is_published = true);

DROP POLICY IF EXISTS product_publications_tenant_read ON public.product_publications;
CREATE POLICY product_publications_tenant_read
  ON public.product_publications
  FOR SELECT
  TO authenticated
  USING (
    business_id IN (SELECT public.current_business_ids())
    OR public.is_platform_admin()
  );

-- ── 7. CareFind Shop public read requires CareFind publication ────────────────
-- Recreates the live production predicate (which includes prescription_required and
-- ecommerce_product_sellable) plus the channel gate. Keep in sync with
-- apps/carefind/src/modules/shop/shopRepository.js.
DROP POLICY IF EXISTS "ecommerce_products public read" ON public.ecommerce_products;
CREATE POLICY "ecommerce_products public read"
  ON public.ecommerce_products
  FOR SELECT
  TO PUBLIC
  USING (
    status = 'Active'
    AND is_restricted = false
    AND public.is_ecommerce_vendor_approved(business_id)
    AND COALESCE(prescription_required, false) = false
    AND public.ecommerce_product_sellable(product_id)
    AND EXISTS (
      SELECT 1
        FROM public.product_publications pp
       WHERE pp.ecommerce_product_id = ecommerce_products.id
         AND pp.business_id = ecommerce_products.business_id
         AND pp.channel = 'carefind'
         AND pp.is_published = true
    )
  );

-- ── 8. Publication toggle RPC (authorization + validation + audit) ────────────
CREATE OR REPLACE FUNCTION public.set_product_publication(
  p_ecommerce_product_id uuid,
  p_channel text,
  p_is_published boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_product record;
  v_existing public.product_publications%ROWTYPE;
  v_row public.product_publications%ROWTYPE;
  v_is_owner boolean := false;
  v_is_admin boolean := false;
  v_actor_type text := 'staff';
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_channel IS NULL OR p_channel NOT IN ('carefind', 'website') THEN
    RAISE EXCEPTION 'Invalid publication channel' USING ERRCODE = '22023';
  END IF;

  -- Phase 1 feature gate: website publishing is not live until Phase 2.
  IF p_channel = 'website' THEN
    RAISE EXCEPTION 'Website publishing is not available yet' USING ERRCODE = '0A000';
  END IF;

  IF p_is_published IS NULL THEN
    RAISE EXCEPTION 'is_published is required' USING ERRCODE = '22023';
  END IF;

  SELECT id, business_id, status, is_restricted
    INTO v_product
    FROM public.ecommerce_products
   WHERE id = p_ecommerce_product_id;
  IF v_product.id IS NULL THEN
    RAISE EXCEPTION 'E-commerce product not found' USING ERRCODE = 'P0002';
  END IF;

  v_is_admin := public.is_platform_admin();
  v_is_owner := public.is_business_owner(v_product.business_id);

  IF NOT public.can_add_products(v_product.business_id) THEN
    RAISE EXCEPTION 'Not authorized to manage product publication' USING ERRCODE = '42501';
  END IF;

  IF p_is_published THEN
    IF v_product.status <> 'Active' THEN
      RAISE EXCEPTION 'Activate this product before publishing it' USING ERRCODE = '23514';
    END IF;
    IF v_product.is_restricted THEN
      RAISE EXCEPTION 'Restricted products cannot be published' USING ERRCODE = '23514';
    END IF;
    IF NOT public.is_ecommerce_vendor_approved(v_product.business_id) THEN
      RAISE EXCEPTION 'Online store approval is required before publishing' USING ERRCODE = '23514';
    END IF;
    IF NOT public.is_ecommerce_product_complete(p_ecommerce_product_id) THEN
      RAISE EXCEPTION 'Complete the product description, category and at least one image before publishing' USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT * INTO v_existing
    FROM public.product_publications
   WHERE ecommerce_product_id = p_ecommerce_product_id
     AND channel = p_channel;

  -- Idempotent no-op: do not churn timestamps or write a duplicate audit event.
  IF v_existing.id IS NOT NULL AND v_existing.is_published = p_is_published THEN
    RETURN jsonb_build_object(
      'id', v_existing.id,
      'business_id', v_existing.business_id,
      'ecommerce_product_id', v_existing.ecommerce_product_id,
      'channel', v_existing.channel,
      'is_published', v_existing.is_published,
      'published_at', v_existing.published_at,
      'unpublished_at', v_existing.unpublished_at,
      'updated_at', v_existing.updated_at
    );
  END IF;

  IF v_existing.id IS NULL THEN
    INSERT INTO public.product_publications (business_id, ecommerce_product_id, channel, is_published)
    VALUES (v_product.business_id, p_ecommerce_product_id, p_channel, p_is_published)
    RETURNING * INTO v_row;
  ELSE
    UPDATE public.product_publications
       SET is_published = p_is_published
     WHERE id = v_existing.id
    RETURNING * INTO v_row;
  END IF;

  v_actor_type := CASE
    WHEN v_is_admin THEN 'platform'
    WHEN v_is_owner THEN 'owner'
    ELSE 'staff'
  END;

  INSERT INTO public.audit_log (actor_id, actor_type, branch_id, action, target_type, target_id, metadata)
  VALUES (
    auth.uid(),
    v_actor_type,
    v_product.business_id,
    CASE WHEN p_is_published THEN 'product.publication.published' ELSE 'product.publication.unpublished' END,
    'product_publication',
    v_row.id,
    jsonb_build_object(
      'ecommerce_product_id', p_ecommerce_product_id,
      'channel', p_channel,
      'is_published', p_is_published,
      'previous_is_published', v_existing.is_published
    )
  );

  RETURN jsonb_build_object(
    'id', v_row.id,
    'business_id', v_row.business_id,
    'ecommerce_product_id', v_row.ecommerce_product_id,
    'channel', v_row.channel,
    'is_published', v_row.is_published,
    'published_at', v_row.published_at,
    'unpublished_at', v_row.unpublished_at,
    'updated_at', v_row.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_product_publication(uuid, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_product_publication(uuid, text, boolean) TO authenticated;

-- ── 9. E-commerce image storage policies: tenant-scoped paths ─────────────────
-- New uploads go to ecommerce/<business_id>/<ecommerce_product_id>/<file> (repository updated).
-- Legacy objects at ecommerce/<ecommerce_product_id>/<file> stay deletable/updatable by their
-- owning tenant via the product-id branch. Public read policy is unchanged (bucket is public).
CREATE OR REPLACE FUNCTION public.can_manage_ecommerce_image(p_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    COALESCE((storage.foldername(p_name))[1] = 'ecommerce', false)
    AND EXISTS (
      SELECT 1
        FROM public.ecommerce_products ep
       WHERE ep.business_id IN (SELECT public.current_business_ids())
         AND public.is_ecommerce_vendor_approved(ep.business_id)
         AND (
           ep.business_id::text = (storage.foldername(p_name))[2]
           OR ep.id::text = (storage.foldername(p_name))[2]
         )
    );
$$;

REVOKE ALL ON FUNCTION public.can_manage_ecommerce_image(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_manage_ecommerce_image(text) TO authenticated;

DROP POLICY IF EXISTS "ecommerce-images upload" ON storage.objects;
DROP POLICY IF EXISTS "ecommerce-images authenticated upload" ON storage.objects;
DROP POLICY IF EXISTS "ecommerce-images authenticated update" ON storage.objects;
DROP POLICY IF EXISTS "ecommerce-images authenticated delete" ON storage.objects;
DROP POLICY IF EXISTS "ecommerce-images vendor insert" ON storage.objects;
DROP POLICY IF EXISTS "ecommerce-images vendor update" ON storage.objects;
DROP POLICY IF EXISTS "ecommerce-images vendor delete" ON storage.objects;

CREATE POLICY "ecommerce-images vendor insert"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (bucket_id = 'ecommerce-images' AND public.can_manage_ecommerce_image(name));

CREATE POLICY "ecommerce-images vendor update"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (bucket_id = 'ecommerce-images' AND public.can_manage_ecommerce_image(name))
  WITH CHECK (bucket_id = 'ecommerce-images' AND public.can_manage_ecommerce_image(name));

CREATE POLICY "ecommerce-images vendor delete"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (bucket_id = 'ecommerce-images' AND public.can_manage_ecommerce_image(name));

-- ── 10. Bounded order-inbox pagination index ──────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_shop_orders_vendor_created
  ON public.shop_orders (vendor_business_id, created_at DESC, id DESC);
