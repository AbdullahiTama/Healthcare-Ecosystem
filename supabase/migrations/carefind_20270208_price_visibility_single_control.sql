-- ─────────────────────────────────────────────────────────────────────────────
-- carefind_20270208_price_visibility_single_control (applied and probed live 2026-12-14)
-- Platform update Part B (item 11): docs/architecture/CareFind-Price-Visibility.md.
--
-- WHY
-- CareHub → Settings → "Show product prices on CareFind" (businesses.show_prices) must alone decide whether a business's
-- prices show on CareFind. The public view carefind_products applied neither that setting (the price still reached
-- every visitor and only some screens hid it) and it passed through the per-product products.show_price toggle,
-- which hid prices while the setting was ON (338 products at one business, live 2026-12-14). Owner decision B-1
-- (2026-12-14): the business setting is the only control; the per-product toggle is retired.
--
-- WHAT
-- carefind_products, the live definition (carefind_20270206) with two columns changed, nothing else:
--   price      NULL when the product is prescription-restricted (as before) OR its business has show_prices = false.
--   show_price true exactly when the price may show: not prescription-restricted AND the business's show_prices is not
--              false. products.show_price is no longer read. A product with no business (a personal seller) has no
--              setting and shows its price, as before.
-- Same columns, same order, same types, same rows (the WHERE clause is unchanged), so CREATE OR REPLACE VIEW keeps the
-- owner and the grants, and every reader keeps working.
--
-- SECURITY IMPLICATIONS
-- * Narrows what is public: prices of businesses that hid them no longer leave the database through this view, for
--   visitors signed in or not. Nothing new becomes readable: the view already runs as its owner and reads products;
--   the join to businesses reads only show_prices, which the public business read already exposes.
-- * Not covered here, unchanged: a signed-in user can still read products.price directly through the products policy
--   "public can view listed products", and ecommerce_products.ecommerce_price_kobo is public for an active shop item.
--   CareFind's screens read neither for display without the shared rule (apps/carefind/src/lib/priceVisibility.js).
--   A seller's hidden price is a display preference, not a secret.
-- * products.show_price stays in the table (unread here) so this change can be reversed.
--
-- DEPLOYMENT
-- Either order works. The app also applies the setting itself (it reads businesses.show_prices with each product), so
-- the old app with this migration and the new app without it both show prices correctly.
--
-- ROLLBACK
-- Re-run the view definition from carefind_20270206_guest_shop_read.sql (CREATE OR REPLACE VIEW).
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE VIEW public.carefind_products AS
 SELECT p.id,
    p.business_id,
    p.owner_id,
    p.name,
    p.generic_name,
    p.category,
    p.emoji,
    p.image_url,
    p.description,
    p.whatsapp,
    p.sale_type,
    p.price_unit,
    p.min_purchase,
    p.seller_location,
    p.latitude,
    p.longitude,
    p.stock,
    p.list_on_carefind,
    p.created_at,
    p.rx_status,
    is_rx_restricted(p.rx_status) AS rx_restricted,
        CASE
            WHEN is_rx_restricted(p.rx_status) OR b.show_prices = false THEN NULL::numeric
            ELSE p.price
        END AS price,
    (NOT is_rx_restricted(p.rx_status) AND b.show_prices IS DISTINCT FROM false) AS show_price,
    p.updated_at,
    p.reorder_level
   FROM products p
     LEFT JOIN businesses b ON b.id = p.business_id
  WHERE p.list_on_carefind = true AND NOT is_carefind_unpriced(p.rx_status, p.price);

COMMENT ON VIEW public.carefind_products IS
  'Listed CareFind products, without cost. price is NULL and show_price false for prescription-restricted products and for businesses whose "Show product prices on CareFind" (businesses.show_prices) is off: that setting is the only price control (carefind_20270208).';
