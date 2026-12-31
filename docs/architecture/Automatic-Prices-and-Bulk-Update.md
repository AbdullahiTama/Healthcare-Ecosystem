# Automatic selling prices and bulk price update

Migration: `carehub_20270456`. App: `modules/pricing`, `modules/purchases/autoPrices.js`.

**Formula, everywhere:** cost × (1 + markup ÷ 100), 2 decimals, then up to the next whole naira
(`autoSellingPrice` in `lib/pricingMath.js`, `auto_selling_price` in the database).

## Default markups
Inventory › More › Default markups. Retail and wholesale are separate; blank means not set. Needs "Edit prices". Changing them
moves no existing price. While retail is blank, new products keep the old rule (cost + 50%).

## On a purchase
| Line | When a cost is typed |
|---|---|
| New product | Retail filled in; wholesale too when it has a default |
| Existing product | Filled in only if the cost changed, that tier has a default and the person may edit prices |
| Existing product, price set by hand | Kept, with the automatic price offered ("Use ₦…") |

Typing in one price never changes the other. Correcting an already recorded line's cost never reprices it.

## How a price was set
`products.retail_price_origin` / `wholesale_price_origin`: `manual`, `auto`, `bulk`, or NULL for prices from before this migration.
A trigger writes them; a value sent by a client is ignored, and "automatic" is accepted only if the price equals the automatic
one. The app reads them through functions, never as product columns.

Every later change of retail, wholesale or cost goes to `product_price_history` (append-only), shown in a product's Movement
history under **Price changes**.

## Bulk price update
Inventory › More › Bulk price update, or **Update prices** on a recorded purchase. Needs "Edit prices" and "View cost price".
1. Choose retail or wholesale, a markup, and all of Inventory or one purchase.
2. Preview: cost, existing and new price, how many will change and why the rest are left out.
3. Confirm. All prices change in one transaction or none do.

- **Moved since the preview:** refused; preview again.
- **Confirmed twice, or a lost answer:** the request reference makes it run once.
- **Exclude manually adjusted prices** (on by default) also keeps prices whose origin was never recorded. On the first run that is
  every existing price, so untick it for a first full repricing.
- **Size:** one set-based statement. 3,500 products took under half a second in the test database, so no batching is used:
  batches would lose the all-or-nothing guarantee.

## Limits
- "Current purchase only" means a recorded purchase. Lines still being typed are priced by the default markups.
- A purchase saved as "not received" does not keep the automatic flag, so its prices are recorded as set by hand.

Tests: `scripts/db-tests/pricing.pglite.mjs`, `autoPrices.test.js`, `pricing.test.jsx`.
