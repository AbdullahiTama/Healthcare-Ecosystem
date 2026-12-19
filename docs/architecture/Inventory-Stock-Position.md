# Inventory stock position: six indicators, stock alerts under Filters

2026-12-06. CODE_AUDIT A92. App only, no database change.

The Inventory page shows the business's stock quantity and financial position as six indicators, always on screen
under the search box. The four stock-condition alerts (running low, out of stock, expired, expiring soon) are chosen
under **Filters**. This supersedes the "Show summary" panel of [Pharmacy-Feedback-2026-12.md](Pharmacy-Feedback-2026-12.md) §4;
the search box still comes first.

## 1. The six indicators

| Indicator | Definition |
|---|---|
| Total Products | Every product in the list shown (services and out-of-stock included). Sub-line: how many are listed on CareFind |
| Total Stock Quantity | Available units (§2) |
| Total Stock Value (Cost Price) | Σ available units × cost price |
| Potential Sales Value | Σ available units × current selling price: the retail price, or the wholesale price when it is the only one (`referencePrice`, [Wholesale-and-Retail-Prices.md](Wholesale-and-Retail-Prices.md)) |
| Expected Gross Profit | Potential Sales Value − Total Stock Value |
| Expected Profit Margin (%) | Expected Gross Profit ÷ Potential Sales Value × 100, 2 decimals; "—" when there is no available stock. Markup on cost is shown under it, labelled ([Markup-and-Margin.md](Markup-and-Margin.md)) |

One definition, in `apps/carehub/src/modules/inventory/inventoryStats.js` (`computeInventoryStats`). Money is summed
in naira and rounded to the kobo once, so thousands of lines do not drift.

This is profit still to be earned on stock on the shelf. Realised profit comes from sales ([Total-Profit.md](Total-Profit.md)).

### Qualified figures

- An available product with **no cost price** adds nothing to stock value, so profit and margin read high. The stock
  value tile turns amber and says "N products with no cost price" (live 2026-12-06: 1,748 stocked products).
- An available product with **no selling price** adds nothing to potential sales: amber, "N products with no selling
  price" (live: 704).

## 2. Available stock

Counted only when it could be sold today. Not available, and left out of every quantity and money figure:

| Excluded | Why | Live 2026-12-06 |
|---|---|---|
| Services | Sentinel stock of 999, no cost | n/a |
| Stock at or below 0 | A negative figure is a counting gap, not stock. **Defect fixed:** it used to be multiplied in and *reduce* the stock value (10 units and −4 units at ₦1,000 read ₦6,000 instead of ₦10,000) | 413 products below zero |
| Expired products | `daysToExpiry < 0` ([lib/expiry.js](../../apps/carehub/src/lib/expiry.js)), the rule the expiry notifications and the Expiry breakdown use; a product expiring today is still in date | 59 with stock |
| Products on a moderation hold | `products.is_quarantined` (platform admins) | 0 |

What was left out is stated under the tiles: expired units and products (with their value at cost, for roles that see
costs) and a **Show expired** link that selects the Expired alert; held units; products below zero, "count as 0:
correct them with a stock count".

**Batches.** Inventory values at product level (one stock figure and one expiry date per product). `stock_batches`
carries per-batch quantities and expiry (live: 79 batches in 6 businesses, 1 expired with quantity), but Inventory does
not load them. Valuing per batch is a follow-up (CODE_AUDIT A92).

## 3. The figures follow the list

The indicators are worked out from the products the list shows, after search, category and stock alerts. With
anything applied the line above them says "12 of 60 products, as filtered"; otherwise "All 60 products". So the figures
are always the figures for what is on screen (the same rule Purchases follows, A44).

They follow the rows as they change. `products.stock` is kept by the stock ledger in the database; the page recomputes
whenever the shared catalog (`useProductCatalog`) changes:

| Event | How the catalog learns of it |
|---|---|
| POS sale | The POS decrements the rows after the sale is saved (the `sale_stock_movement` trigger is authoritative) |
| Purchase recorded, edited, deleted, uploaded | Purchases applies the returned rows (`upsertProducts`) |
| Restock, edit, upload, delete in Inventory | Inventory applies the returned rows |
| Stock count (Stock Validation), transfer | The screen reloads the catalog |
| Owner edits or deletes a sale (Financial Reports) | **New:** `SaleDetailModal` calls `onStockChanged` after an edit or delete; Reports reloads the catalog. Before, `edit_sale` / `delete_sale` moved stock in the database but Inventory showed the old figures until the next refresh |
| Refund that returns items | `refund_sale` puts the returned units back in the same transaction as the money (carehub_20270301_refund_returns_stock, CODE_AUDIT A77). `SaleDetailModal` calls `onStockChanged` when the answer lists returned items, and Reports reloads the catalog |
| Money-only refund | No stock moves, so the catalog is not reloaded (it is megabytes for a large pharmacy) |
| Another device | Window focus refreshes the catalog at most every 5 minutes, and on reconnect (unchanged) |

## 4. Stock alerts under Filters

`apps/carehub/src/modules/inventory/inventoryFilters.js` holds the rules (pure, tested); `InventorySearchBar.jsx`
shows them.

| Alert | Matches |
|---|---|
| Running low | In stock and at or under its reorder level (`isLowStock`, [lib/reorderLevel.js](../../apps/carehub/src/lib/reorderLevel.js)) |
| Out of stock | A stock product at 0 or below |
| Expired | Expiry date passed (with or without stock, as in the notifications) |
| Expiring within 60 days | 0–60 days to expiry (`EXPIRY_SOON_DAYS`) |

- **Filters** (closed by default) holds Category and the four alerts as toggle buttons (`aria-pressed`), each with
  its count. Counts are taken after search and category, so a count says how many products selecting it would show.
- Any number of alerts can be selected; a product is shown when it matches **any** of them (running low or expiring
  soon is the reorder list). Search and category still narrow. The two selects (Stock, Expiry) they replace could not
  combine low and out, or expired and expiring.
- Selected alerts show as removable chips under the search box; "Filters (N)" counts what is applied.
- Links still work: `?stock=low|out` (dashboard attention items) and `?expiry=expiring|expired` (notifications) select
  the alert.
- The export audit record (`record_export_audit`, a small free-form JSON object) now stores `alerts: [...]` instead of
  `stock` and `expiry`.

The "N running low · N out of stock" line and the low-stock name list behind "Show summary" are gone: the alerts and the
filtered list replace them.

## 5. Layout and accessibility

- Search box, then **Stock position** (a `section` named by its `h2`), then the list.
- Six tiles: 6 across at 1280 and 1366 wide, 3 on a tablet (`repeat(auto-fit, minmax(min(100%, 155px), 1fr))`).
- **Phone layout (2026-12-06):** below the tablet breakpoint (`useBreakpoint().isMobile`) the tiles are compact
  (`StatCard compact`: 12px padding, 21px values, 11px notes) and always **two to a row** (`repeat(2, minmax(0, 1fr))`,
  8px gap). Before, a narrow phone (320px) fell to one column: six full-size tiles stacked 717px tall, more than a
  screen before the list; on an iPhone 13 the tiles took 419px with values from 16px to 28px side by side. Now: 365px
  at 320 wide, 324px on an iPhone 13, values 17–21px. Tablets and laptops are unchanged.
- Money figures are sized to their tile with container units (font = tile width ÷ figure length, from 14px up to 26px,
  or 21px in a compact phone tile), so ₦7,608,949,921 stays on one line in a laptop tile and ₦1,012,977,028 in a 320px
  phone tile; a browser without container units wraps instead of overflowing.
- Measured in Chromium (Playwright, 60 products with values up to billions) at 1366×900, 1280×800, iPad Mini and
  iPhone 13, as Owner and as Cashier: no horizontal overflow, no figure outside its tile. The phone layout was measured
  again at 320 wide (iPhone SE) and on iPhone 13: two columns, every value on one line, nothing outside its tile.
- States: the catalog skeleton while loading and the error card on failure (no tiles); a business with no products sees
  the "No products yet" empty state, not six zeros; a filter matching nothing shows zeros for "0 of N products" above
  "No products match".

## 6. Stock list rows, header actions and the phone card (2026-12-17)

Owner brief (CareHub interface programme, Phase 4): a professional stock table with SKU, unit, quantity, reorder level,
cost, price, stock value where it can be derived, status, last updated and actions; a compact toolbar; status in text,
not colour alone; a compact phone layout. The six figures above and the nine-column limit (pharmacy feedback
2026-12, item 5) are kept: the new details sit inside the existing columns.

- **Product**: name, then generic name and shelf, then **SKU {barcode}** when the product has one.
- **Cost Price** (only for those allowed to see costs): cost, markup, then **Value ₦X** = available quantity × cost
  price, the summary's own rule (`availableQuantity` in `inventoryStats.js`: no expired, held or negative stock), so a
  row's value and Total Stock Value always agree. Held stock shows no value.
- **Stock**: quantity; status as a labelled pill (In Stock, Low Stock, Out of Stock, Service), plus **On hold** for
  quarantined stock; **Reorder at N**; **Updated 17 Dec** (the business day in Lagos of `updated_at`; the year is shown
  only when it is not this year; the full timestamp is the tooltip).
- **Expiry**: unchanged wording, now one shared `ExpiryText` used by the table and the phone card.
- **Header** (`SectionHead`): the everyday actions stay in view (**Upload CSV**, **Export Excel**, **Add product**, and
  **Clean up N duplicates** when there are any); the occasional ones move under **More** (`ActionMenu`: Download CSV
  template, Recently deleted, Recently merged, Delete all & re-upload). Each keeps its permission check. The menu is a
  real menu button: arrow keys, Home / End, Escape back to the button, closes on a click outside.
- **Row actions** are one shared builder for the table and the card; the buttons name their product for screen readers
  ("Add stock to Panadol Extra", "Edit Panadol Extra", "Delete Panadol Extra").
- **Phone** (`InventoryRowCard`, DataTable's `mobileCard`): name, category, SKU and shelf; stock with its status in
  words; price, wholesale, cost (if allowed), reorder level and expiry; then the same actions. Selection keeps its
  checkbox.
- **Width.** The table needs 1238 px (HEAD: 1218 px; +15 px is the header sort control, now a real button that does
  not wrap). On screens narrower than that it scrolls sideways *inside the table*, with **Actions pinned** to the
  right edge so Edit and Delete stay in view, as before. On a 1440 / 1366 laptop the CareFind and Expiry columns
  are reached by that sideways scroll, as they already were at HEAD. Fitting them without the scroll would mean hiding
  History or Delete behind a menu, which the owner decided against; it is left as it is (CODE_AUDIT.md A133).

## Security implications

- **No new access.** Cost prices reach the rows only through `product_costs()` ([Cost-Price-Access.md](Cost-Price-Access.md)).
- For roles without "See cost prices", Total Stock Value, Expected Gross Profit and Expected Profit Margin show
  **Restricted** ("Needs 'See cost prices'"); nothing is worked out from costs even if a row carried one, and the
  expired note leaves out the value at cost. Potential Sales Value is shown to everyone: selling prices are already on
  every screen and on CareFind.
- The saved offline copy never holds costs. While it is shown (catalog `stale`, no row with a cost) the three figures
  say **Not available** instead of reading as free stock (stock value ₦0, margin 100%).
- Reloading the catalog after a sale correction reads the same rows with the same permissions as any catalog load.

## Tests

| What | Where |
|---|---|
| The six formulas, wholesale-only pricing, negative margin, kobo rounding, missing cost / price counts, exclusions (below zero, expired, today still in date, held, services, bad date), availability reasons | `apps/carehub/src/modules/inventory/inventoryStats.test.js` |
| Alert rules, counts, OR across alerts, toggling, links, search and category | `apps/carehub/src/modules/inventory/inventoryFilters.test.js` |
| Six figures on screen at once from available stock; the note and Show expired; figures follow filters and rows (sale, purchase at a new cost, count correcting a negative); missing-price warnings; `?stock=out`; loading, error and empty states | `apps/carehub/src/modules/inventory/Inventory.summary.test.jsx` |
| Search first, then figures, then list; Filters holds category and the four alerts with counts; selecting, combining and removing alerts; counts follow the category | `apps/carehub/src/modules/inventory/Inventory.layout.test.jsx` |
| Restricted figures without "See cost prices" (no cost, profit, margin or markup value on the page); values for the Owner and permitted staff; Not available on the offline copy | `apps/carehub/src/modules/inventory/Inventory.cost.test.jsx` |
| Phone: compact tiles two to a row with the same figures; tablet / laptop keep full-size tiles (the figure size cap uses container units, which jsdom does not parse: measured in Chromium) | `apps/carehub/src/modules/inventory/Inventory.summary.test.jsx` (on a phone) |
| Catalog reloaded after an Owner edit, a delete, and a refund that returned items; not after a money-only refund | `apps/carehub/src/modules/reports/Reports.transactions.test.jsx` |
| Running low follows the reorder level | `apps/carehub/src/lib/reorderLevel.test.js` |
| Row details within nine columns (SKU, Reorder at, Value at cost of sellable units only, Updated on the Lagos day, year only when not this year, On hold); header actions in view and the rest under More; the phone card | `apps/carehub/src/modules/inventory/Inventory.layout.test.jsx` (Phase 4 block) |
| More menu items (template, recently deleted / merged, delete all) open their dialogs with the same permissions | `Inventory.bulk.test.jsx`, `Inventory.stock.test.jsx`, `Inventory.states.test.jsx` |

## Manual test plan (phone, tablet, laptop)

Sign in as the Owner, then as a Cashier (no "See cost prices").

1. Open Inventory: the search box first, then **Stock position** with six tiles, without opening anything. Check the
   figures against a few products: Stock Value = Σ stock × cost, Potential Sales = Σ stock × price, Profit = the
   difference, Margin = Profit ÷ Potential Sales.
2. A product with an expiry date in the past and stock: its units are not in Total Stock Quantity; the note says
   "N expired units in N products … not counted" ▸ Show expired lists them.
3. A product with negative stock: counted as 0; the note asks for a stock count. Correct it in Stock Validation ▸
   back in Inventory the note is gone and the quantity includes it.
4. Filters ▸ Stock alerts: each shows a count. Select Running low: the list and all six figures change to those
   products, the line says "N of M products, as filtered". Add Expiring within 60 days: both kinds are listed. Remove
   one chip, then Clear filters.
5. Sell 2 units of a product at the POS ▸ Inventory: quantity and values have dropped. Record a purchase ▸ they rise.
6. Financial Reports ▸ open a sale ▸ Edit a quantity (or Delete) ▸ Inventory reflects the returned stock at once.
   Refund with items marked as returned: Inventory shows them back in stock at once. A money-only refund changes no
   stock.
7. As the Cashier: the three cost tiles say Restricted; no cost figure anywhere; Potential Sales Value is shown.
8. Phone (also a 320px-wide one): compact tiles, two per row, figures on one line; tablet three; laptop six. Go offline and reload: the cost tiles say
   Not available while the saved copy is shown.
9. Dashboard ▸ "running low" attention item opens Inventory with the Running low chip applied.
