-- ─────────────────────────────────────────────────────────────────────────────
-- A business's own product categories; a product's reorder level defaults to 1.
-- 2026-12-01. Docs: docs/architecture/Pharmacy-Feedback-2026-12.md (items 2 and 3).
-- Status: APPLIED to the live carehub project 2026-12-01 with owner approval (version 20261201201449). Probed live in a
-- rolled-back block: anon no access; authenticated SELECT/INSERT only; products.reorder_level default 1; staff of a test
-- business added a category and saw only it; the same name in capitals refused; inserting for another business refused
-- by RLS; that business's owner saw 0 of it. Nothing remained afterwards.
-- Tested first on PGlite (apps/carefind/src/test/inventory/businessProductCategories.db.test.js).
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- (2) Pharmacy feedback 2026-12: the category list offered when adding stock (Medicines, Skincare, Cosmetics, …)
--     does not describe pharmacy products ("Blood tonic"). products.category is already free text (uploads carry
--     categories such as BLOOD TONICS, ANTIMALARIA: 2026-12-01, live), but the screens offered only the fixed list,
--     and a category typed once was not remembered unless a product kept it.
-- (3) The reorder level was forced to 5 when left blank, and a typed 0 became 5 (the app's `parseInt(x) || 5`).
--     The app now keeps what is typed and uses 1 when nothing is; the column default follows (5 → 1), so a product
--     created by the database without a reorder level (an edit that creates a product, imports) gets 1 too.
--     Live 2026-12-01: 15,323 products, none null, none 0 (a 0 could never be saved), 10,116 at 5. Existing values are
--     not changed: a stored 5 cannot be told apart from a 5 someone chose.
--
-- WHAT
-- * business_product_categories (business_id, name): the categories a business has created. One per name per
--   business, ignoring case. Names are 1–60 characters, trimmed. The screens offer, de-duplicated ignoring case:
--   the standard list, the business's saved categories and the categories its products already use.
-- * The category text on a product is unchanged; nothing here renames or merges categories.
-- * ALTER products.reorder_level SET DEFAULT 1.
--
-- SECURITY
-- * RLS: a member of the business (current_business_ids: owner, its branches, active staff) or a platform admin may
--   read and add its categories. No UPDATE or DELETE grant (a category in use is not renamed or removed from here).
--   anon has no access. created_by is taken from auth.uid() by default and cannot be someone else's (policy check).
-- * A new category behaves like any category an upload brings today: category_code_for() maps an unknown name to
--   medicines_other and rx_status_for() to pharmacy_only, so a custom category never makes a product visible on
--   CareFind that a standard one would not.
-- * The default change touches no stored row.
--
-- ROLLBACK
--   DROP TABLE public.business_product_categories;   (the app falls back to the standard list and product categories)
--   ALTER TABLE public.products ALTER COLUMN reorder_level SET DEFAULT 5;
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.business_product_categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 60 AND name !~ '[[:cntrl:]]'),
  created_by  uuid DEFAULT auth.uid(),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS business_product_categories_name_uniq
  ON public.business_product_categories (business_id, lower(name));

COMMENT ON TABLE public.business_product_categories IS
  'Product categories a business created (Inventory, Purchases: Create new category). Offered with the standard list and the categories its products use. carehub_20270222.';

ALTER TABLE public.business_product_categories ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "categories of own business: read" ON public.business_product_categories;
CREATE POLICY "categories of own business: read" ON public.business_product_categories
  FOR SELECT TO authenticated
  USING (business_id IN (SELECT public.current_business_ids()) OR public.is_platform_admin());

DROP POLICY IF EXISTS "categories of own business: add" ON public.business_product_categories;
CREATE POLICY "categories of own business: add" ON public.business_product_categories
  FOR INSERT TO authenticated
  WITH CHECK ((business_id IN (SELECT public.current_business_ids()) OR public.is_platform_admin())
              AND created_by IS NOT DISTINCT FROM auth.uid());

REVOKE ALL ON public.business_product_categories FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.business_product_categories TO authenticated;
GRANT ALL ON public.business_product_categories TO service_role;

ALTER TABLE public.products ALTER COLUMN reorder_level SET DEFAULT 1;
