# CareFind price visibility: one setting

2026-12-14. Platform update, Part B (item 11). CODE_AUDIT A110. Status: **released 2026-12-14.** Code on `main`;
migration `carefind_20270208` applied and probed live the same day (below). Owner decisions B-1 and B-2 taken on
2026-12-14.

## Requirement

CareHub → Settings → "Show product prices on CareFind" (`businesses.show_prices`) must alone decide whether a
business's prices show on CareFind:

- **ON:** every applicable price shows.
- **OFF:** every price is hidden.

The rule holds on every surface (search, medication pages, the business profile, the shop and product pages, search-engine
pages) and on web, Android and iOS. Conflicting display conditions that override it are removed. A change takes effect
without users refreshing anything by hand.

The Android and iOS apps are the CareFind web app installed from `public/manifest.json`. They run the same code, so a fix
in `apps/carefind` covers all three.

## Root causes (live data, 2026-12-14)

| # | Cause | Effect | Scale |
|---|---|---|---|
| 1 | **Per-product override.** `products.show_price` is set by a toggle in CareHub Inventory ("Show price on CareFind"), CareFind ProductUpload and the CareFind BusinessDashboard. `canShowPrice` requires it as well as the business setting. | The setting is ON, yet some prices stay hidden. | 338 products hidden, all at 1 business whose setting is ON |
| 2 | **Shop surfaces skip the rule.** `marketplace/ProductCard` (shop variant), `shop/ProductDetail` (price and "You may also like"), `shop/Wishlist`, and the price filter and sort in `shop/Shop` show `ecommerce_price_kobo` or `products.price` without `canShowPrice`. | The setting is OFF, yet the price still shows. | 13 active shop items; none at a business with the setting off today, so this has not happened yet |
| 3 | **The database does not apply the setting.** The public view `carefind_products` nulls the price for prescription medicines only. | With the setting OFF, the price still reaches the browser (in the network response, and to anyone reading the API) even where the screen hides it. | 3 businesses OFF |
| 4 | **A legacy column.** `businesses.show_price_on_carefind` is still selected by the CareFind admin hub and used as a fallback in the CareHub admin record. The Settings toggle no longer writes it. | Admin screens can show a value that differs from the real setting. | 5 businesses differ |

Not causes:

- The social feed and the landing previews show no prices.
- CareFind keeps no client-side cache of prices: no sessionStorage, no localStorage, and React Query `staleTime` is 30 s.

## Plan

### B-a: one rule, owned by the database

Migration `carefind_20270208_price_visibility_single_control` (re-runnable). The view `carefind_products`:

- returns `price = NULL` and `show_price = false` when the product is prescription-only **or** its business has
  `show_prices = false`;
- returns `show_price = true` otherwise, so the per-product flag stops reaching the screens (decision B-1).

The view already reads `products` as its owner. The join to `businesses` reads only `show_prices`, which the app already
reads publicly, so it widens nothing.

Security effect: prices of businesses that turned the setting off stop leaving the database for anonymous and
signed-in visitors. Today they are only hidden on screen.

### B-b: one helper on every surface

`lib/priceVisibility.js` stays the single rule. It drops `show_price`, keeps the business setting and the prescription
rule, and gains `shopPriceKobo(row)`, which returns null unless `canShowPrice` allows it.

These screens move onto it:

- ProductCard;
- ProductDetail, including the recommendations;
- Wishlist;
- the price filter and sort in Shop.

An unpriced shop item shows "Ask for price" (decision B-2). Search, DrugProfile, BusinessProfile and the SEO pages
already use the helper.

### B-c: remove the conflicting controls

The per-product "Show price" toggles come out of:

- CareHub Inventory (the editor; `show_price` is no longer written);
- CareFind ProductUpload;
- CareFind BusinessDashboard (togglePriceVisibility).

Each place says instead that prices follow the business setting in Settings. The column stays in the database, unread,
so the change can be reversed. Dropping it is a later cleanup.

The legacy `show_price_on_carefind` is replaced by `show_prices` in the CareFind admin hub and the CareHub admin record.

### B-d: takes effect without a manual refresh

- **CareHub:** after Settings saves, the business in memory is updated, so screens that read it show the new value at once.
- **CareFind:** visitors read through the view on every load, so the next search or page shows the new state. Open
  screens refetch when the tab regains focus.
- Realtime push to every open visitor is not planned. `businesses` is not on the realtime publication, and adding it
  would broadcast business rows.

### Tests

- Unit tests for the rule: ON shows all prices, OFF hides all, the prescription rule, and `shopPriceKobo`.
- Component tests on each shop surface, with the setting ON and OFF.
- PGlite test of the view: setting ON or OFF × per-product flag × prescription.
- Mutation checks: re-add the `show_price` condition; remove the guard from one shop surface. Each must fail a test.

## Owner decisions (2026-12-14)

- **B-1 (per-product toggle): retired.** The business setting is the only control. Keeping the toggle as a "hide this
  product only" option would still break "ON shows all prices", and it is what hid 338 prices.
- **B-2 (shop items when prices are OFF): listed, not sold.** The item stays in the shop with "Ask for price" and the
  seller's contact buttons. Add to cart is not offered, because an item cannot be bought without a price.

## As built (2026-12-14)

### The rule: `apps/carefind/src/lib/priceVisibility.js`

- `canShowPrice(product)` shows the price only when all of these hold: the product is not a prescription medicine,
  `businesses.show_prices` is not false, and a price exists. `products.show_price` is no longer read.
- `shopPriceKobo(row)` gives the price of a shop item, or null:
  - it applies `canShowPrice` to the item's product (from `carefind_products`) and to its seller (`businesses`);
  - it is needed because `ecommerce_products.ecommerce_price_kobo` is read straight from its table;
  - a product whose price the view withheld is hidden even when the seller row is missing.

### The database: migration `carefind_20270208`

- `carefind_products` returns `price = NULL` and `show_price = false` for a business whose setting is OFF. Other than
  that, it keeps the same columns, rows and grants.
- PGlite test `src/test/shop/priceVisibility.db.test.js`:
  - reproduces the report first, then checks ON, OFF, the retired toggle, prescriptions and personal sellers;
  - checks that a change takes effect at once, and that the columns and grants are unchanged.
- Deployment works in either order: the app applies the setting itself as well.

### CareFind surfaces

| Surface | Change |
|---|---|
| Shop cards (`marketplace/ProductCard`, shop variant) | Price through `shopPriceKobo`. When hidden: "Ask for price", plus Call and WhatsApp for the seller in place of Add to cart. |
| Shop product page (`shop/ProductDetail`) | Same. When hidden: the quantity and Add to cart give way to "Call seller" and "WhatsApp seller", or "View the seller" if there is no contact. The recommendations strip shows no price (A111). |
| Wishlist | Price through `shopPriceKobo`. No Add button when hidden. |
| Shop price filter and sort | A hidden-price item is left out of a price range and goes last in a price sort. |
| Shop reads (`shopRepository`) | The seller embed carries `show_prices`, `phone` and `whatsapp`. The product details carry `whatsapp`. |
| Search, medication pages, business profile, SEO pages | Already used `canShowPrice`; they now follow the single rule. |
| Business dashboard (claimed businesses) | The per-product "Price shown" button is removed. One line states the business setting and where to change it. Prices preview with that setting. |
| Admin hub | Selects `show_prices` in place of the legacy `show_price_on_carefind`. |

### CareHub

- Inventory: the per-product "Show price on CareFind" toggle is removed and `show_price` is no longer written. A line
  points to Settings.
- Settings: after a save, the saved fields are put on the signed-in business, in memory and in the stored session. They
  then read back at once, and a second save cannot revert them. `saveBusinessProfile` returns exactly the fields it
  wrote.
- Admin business record: "Shows prices" reads `show_prices` only.

### "Without a manual refresh"

- **CareHub:** Settings now updates the session.
- **CareFind:** every product read goes through the view or the shared rule, so the next load of any screen follows
  the new setting.
- **Open CareFind screens:** they keep what they loaded. React Query refetches stale data (30 s) on the next navigation
  to the screen. No live push is planned, for the reason in B-d.

### Web, Android and iOS

All three run `apps/carefind` (the installed app comes from `public/manifest.json`). There is no separate mobile code
to change.

### Tests

- Unit tests:
  - the rule and `shopPriceKobo`;
  - the Settings repository returns the fields it wrote.
- Component tests:
  - ProductCard, ProductDetail and Wishlist, with the setting ON and OFF;
  - Shop sort and filter with a hidden-price item;
  - Settings puts a saved setting on the session.
- PGlite test of the view.
- Mutation checks, each caught:
  - re-adding `show_price` to the rule (2 tests failed);
  - `shopPriceKobo` ignoring the rule (11);
  - ProductCard reading `ecommerce_price_kobo` directly (3);
  - ProductDetail (2);
  - Wishlist (1);
  - Settings not updating the session (1).
- Updated tests whose fixtures had a shop product with no `price`: real rows always carry one, and a missing price now
  means "hidden".
- The SEO test now expects a product with the retired toggle off to show its price.

### Live probe (2026-12-14, after applying `carefind_20270208`)

| Check | Before | After |
|---|---|---|
| Rows in `carefind_products` | 14,455 | 14,455 (unchanged) |
| Prices sent for businesses whose setting is OFF | 5,836 | **0** |
| Products at businesses whose setting is ON, priced and shown although their retired toggle is off | 0 | 336 (2 of the 338 are not in the view: unlisted or prescription) |
| Prescription medicines with a price | 0 | 0 |
| Personal sellers' listings priced (no business setting) | 6 | 6 |
| Columns, in order; SELECT grants for anon and authenticated | — | unchanged |
| Anonymous read of the view | — | 14,455 rows, 7,630 priced (= 13,466 − 5,836) |
| `search_carefind_products` as anon (reads the view) | — | returns results |

### Left open (CODE_AUDIT)

- **A111:** the recommendations function fails on every call, so the strip never shows.
- **A112:** checkout did not check the setting for an item already in a cart. Fixed and applied live 2026-12-15 by
  `carefind_20270316_booking_credit_status_and_checkout_price_setting`: `create_shop_order` refuses the order
  (`SELLER_PRICES_HIDDEN`) and checkout tells the customer to contact the seller.
- **A113:** personal sellers' "Ask for price" listings never appear.
- `products.show_price` stays in the table, unread. Dropping it is a later cleanup.
