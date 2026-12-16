// Whether a product's price may be shown on CareFind. Dependency-free so the screens (via modules/utils/marketplace.js)
// and the server-rendered pages for search engines (src/lib/seo) apply exactly the same rule.

// Prescription-only and controlled medicines are never priced or sold on
// CareFind: they show as available, and the buyer asks the pharmacist. The
// database (carefind_products) already sends them without a price; this keeps
// the screens consistent even if a price ever arrives.
export function isRxRestricted(product) {
  return !!product && (product.rx_restricted === true
    || product.rx_status === 'prescription_only' || product.rx_status === 'controlled')
}

// The single price rule for CareFind (docs/architecture/CareFind-Price-Visibility.md). A product shows its price
// only when:
// - it is not a prescription medicine;
// - its business has not turned off "Show product prices on CareFind" in CareHub Settings (businesses.show_prices,
//   default true);
// - a price actually exists.
// That business setting is the only control: the old per-product toggle (products.show_price) is no longer read
// (owner decision B-1, 2026-12-14). The public view carefind_products applies the same rule in the database: it sends
// no price for a business that hid its prices (carefind_20270208). Everything else renders noPriceLabel().
export function canShowPrice(product) {
  return !!product
    && !isRxRestricted(product)
    && product.businesses?.show_prices !== false
    && product.price != null
}

// The shop price in kobo of an online-shop item, or null when it may not show (and so may not be bought: decision B-2).
// `row` is a shop item: ecommerce_products with its product details on `products` (from carefind_products) and its
// seller on `businesses`. The shop price (ecommerce_price_kobo) overrides the product's own price, but only when the
// product's price may show at all: ecommerce_products is read straight from its table, so the rule is applied here.
export function shopPriceKobo(row) {
  if (!row) return null
  const product = row.products || row
  const businesses = row.businesses ?? product.businesses
  if (!canShowPrice({ ...product, businesses })) return null
  return row.ecommerce_price_kobo ?? Math.round(Number(product.price) * 100)
}

// What a product shows in place of a price.
export function noPriceLabel(product) {
  return isRxRestricted(product) ? 'Available: ask the pharmacist' : 'Ask for price'
}
