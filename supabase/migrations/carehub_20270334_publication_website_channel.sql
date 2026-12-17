-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270334_publication_website_channel
-- Opens the website channel of the live publication model (carehub_20270332, live as
-- carehub_20261214_product_publications): set_product_publication(uuid, text, boolean) stops refusing
-- p_channel = 'website'. Replaces the earlier, never-applied carehub_20270325_product_publication, whose separate
-- design (a publish_website column, a second set_product_publication, its own events table and permission) would have
-- given production two publication authorities (CODE_AUDIT A129).
-- Docs:  docs/architecture/Product-Publication-and-Business-Websites.md (section 1)
-- Tests: apps/carefind/src/test/carehub-platform/productPublication.db.test.js (PGlite)
--
-- Status: APPLIED 2026-12-17 (version 20261217082159), owner's go-ahead ("Apply 34 to 36"). Applied text md5
--   519943a3cf39e0842216cdab773ca345 (this file at f2d622e, before this status line changed), fetched by the database
--   from GitHub and checked by md5 before running. Dry-run first (all three, rolled back). Probes: carehub_20270336.
--   Other databases: apply after carehub_20270333_publication_function_grants_capture and before carehub_20270335.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHAT
--   The function below is the live one (carehub_20270332, section 8) with exactly one change: the four-line Phase 1
--   gate that refused the website channel ("Website publishing is not available yet", 0A000) is removed. Same
--   signature, same SECURITY DEFINER and search_path, same checks (signed in, can_add_products, Active, not
--   restricted, approved store, complete listing), same idempotent no-op, same audit_log row. So:
--   * product_publications stays the single authority; a website row is published exactly as a CareFind row is;
--   * nothing new is stored on ecommerce_products, and status keeps its live meaning: the listing's lifecycle for
--     every channel (publishing needs Active; a Paused or restricted listing keeps its rows but every public read
--     hides it);
--   * the website catalogue (carehub_20270335) and website orders (carehub_20270336) read the website row.
--
-- SECURITY
--   No read or grant widens. Writing a website row needs what a CareFind row needs (can_add_products: the owner, a
--   platform admin, or a role with "Add products"). The public read policy of product_publications already shows
--   published rows of either channel (carehub_20270332): a published website row reveals only that the listing is
--   on that business's website, which its published site shows anyway. EXECUTE stays authenticated only.
--
-- ROLLBACK
--   Re-run section 8 of carehub_20270332 (the live body with the gate). Unpublish the website rows first: once the gate
--   is back they can no longer be changed, and the website catalogue would keep showing them.
-- ─────────────────────────────────────────────────────────────────────────────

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

REVOKE ALL ON FUNCTION public.set_product_publication(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_product_publication(uuid, text, boolean) TO authenticated;
COMMENT ON FUNCTION public.set_product_publication(uuid, text, boolean) IS
  'The only writer of product_publications: publish or unpublish one listing on one channel (carefind or website). Checks can_add_products, Active, not restricted, approved store, complete listing; audited in audit_log. carehub_20261214, website channel opened by carehub_20270334.';
