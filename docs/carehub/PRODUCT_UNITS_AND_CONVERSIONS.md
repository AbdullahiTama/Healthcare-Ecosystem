# Product units and conversions

**Migration:** `supabase/migrations/carehub_20270432_product_units.sql` (applied to production 2026-12-27).
Until it is applied no unit controls appear and every screen works as before.
`carehub_20270439_receive_batch_in_unit.sql` (**not applied yet**) adds receiving a warehouse batch in a unit; until it is, the
batch is received in smallest units without what was typed.

## The rule
`products.stock` counts the **smallest unit**. A larger unit is a whole number of a smaller one, so each unit is worth a
whole number of smallest units (its *factor*). Units are optional: a product without them is untouched. CareHub never
guesses a hierarchy.

| Ciprotab | Holds | Factor |
|---|---|---|
| Tablet | | 1 |
| Card | 10 Tablets | 10 |
| Pack | 2 Cards | 20 |
| Box | 5 Packs | 100 |
| Carton | 10 Boxes | 1,000 |

One conversion rule, in two places that are tested against the same figures: `product_unit_entry()` in the database (the
authority) and `apps/carehub/src/lib/productUnits.js` (what the screen shows).

## Setting up
Inventory → Edit product → **Units and packaging**. Names come from a standard list (Carton, Box, Pack, Card, Strip, Bottle,
Sachet, Tablet, Capsule, Piece) plus any the business has typed; a name is kept once per business, ignoring case.

- For each unit: how many of which smaller unit, where it is used (buying, wholesale, retail, dispensing) and its **own price**.
- No price is worked out from another. A larger unit can be sold only when its price has been entered; the smallest unit
  uses the product's retail and wholesale prices.
- The first time units are set on a product that has stock, a person confirms what that figure is counted in. The figure is
  never multiplied.
- Refused: zero, negative or fractional contents, a unit containing itself, circles, duplicates, a missing smaller unit, more
  than 1,000,000 in one.

## Where units work
| Screen | What is typed | What is stored |
|---|---|---|
| Purchases (record, edit, awaiting delivery) | Quantity and cost per unit bought | Smallest units, plus the unit, its quantity, cost and packaging; the line total is exact |
| Restock, warehouse batch adjust and transfer | Quantity in a unit, plus loose ones | Smallest units; `entered` on the stock movement |
| Stock → Receive Stock | Quantity in a unit, plus loose ones | Smallest units; `entered` on the batch, shown as "Received … as 5 Packs" |
| Stock count | The adjustment in a unit | Smallest units; `entered` on the count line and movement |
| Branch transfer | Quantity in a unit | Smallest units; `entered` on the transfer line |
| POS and Edit sale | Unit, quantity, price of that unit | Smallest units; the unit sold on the sale line |

Choosing a different unit on a purchase clears the cost: a carton's cost comes from the invoice.
At the till a new line starts in the smallest unit sold at the current price (retail or wholesale). A line can never ask for
more whole units than are in stock.

Receipts (print, PDF, thermal) read "2 Packs × ₦800" with "(2 Cards per Pack; 10 Tablets per Card)" beneath.

## History never changes
A row of `product_units` is a version. Changing what a carton holds creates a new version and switches the old one off. Sales,
purchases and movements also carry a copy of the unit's name and packaging, so they read as they did on the day.
A held sale or open cart that uses a switched-off unit is stopped at the till with a message.

## Data
| Table | Purpose |
|---|---|
| `business_units` | A business's own unit names |
| `product_units` | Versions of a product's units: factor, contents, uses, prices |
| `entered` (jsonb) on `stock_movements`, `stock_validation_items`, `stock_transfer_lines` | What was typed |

Sale and purchase lines carry `unit` inside `items`. On such a line `qty` is smallest units and `price` / `cost` is per
smallest unit, so reports, cost of goods, refunds and stock needed no change.

## Security
- Both tables are readable by the business's own members and writable by nobody directly.
- `save_product_units` needs Edit stock, Edit prices or a manager; changing a unit's price needs Edit prices. It is audited
  (`product.units_changed`).
- The price guard on sales accepts a unit line only at that unit's own listed price, unless the person has Edit prices. Without
  this a card could have been sold at a tablet's wholesale rate.
- The `*_in_unit` functions run as the caller and pass through the existing stock functions, whose checks are unchanged.

## Tests
- `scripts/db-tests/productUnits.pglite.mjs`, `scripts/db-tests/productUnitSales.pglite.mjs`
- `apps/carefind/src/test/stock/unitSales.pg.test.js`: twelve tills at once on a real PostgreSQL (needs `PG_CONCURRENCY_URL`). Packs,
  cards and tablets of one product, the last packs, two products in opposite orders, packaging changed during sales
- `apps/carehub/src/lib/productUnits.test.js`, `modules/pos/unitCart.test.js`, `modules/pos/POS.units.test.jsx`,
  `modules/purchases/__tests__/purchaseUnits.test.jsx`, `modules/stock/stockUnits.test.js`,
  `modules/stock/Stock.receive.test.jsx`,
  `modules/inventory/__tests__/ProductUnitsModal.test.jsx`

## Limits
- One line per product in a sale. A pack and two loose tablets are sold as 22 tablets, or as two sales.
- Units need a connection: if they cannot be loaded the till sells the product in its smallest unit.
- Bulk upload and export of purchases use smallest units.
- Refunds, returns and the change history of a sale count smallest units.
- Existing rule, unchanged: a sale already made offline is never refused for lack of stock; the shortfall is recorded.
- Stock is whole smallest units: half a tablet cannot be sold or counted.
