# Purchase expiry in Inventory, purchase payment filter, debt payment dates

**Reported by:** the business (reminder 2026-12-20, three items previously reported and still open):

1. Expiry dates entered on a purchase did not reach Inventory.
2. Purchases had no Paid / Unpaid / Partially paid filter.
3. The Debts date filter read the date the goods were received (the debt's recording date) instead of the date a
   payment was made, including the latest payment of a part-paid debt.

Migration: `supabase/migrations/carehub_20270412_purchase_expiry_and_payment_filters.sql` (**applied to production
2026-12-20**, version `20261220095022`, owner's go-ahead; live checks below). Tests: `apps/carefind/src/test/purchases/purchaseExpiryPaymentFilters.db.test.js` (13 checks on PGlite)
and the CareHub Vitest suites listed below. CODE_AUDIT A157.

The app changes are safe before the migration is applied: each feature detects the missing database function and says
so on screen instead of showing wrong results.

## 1. Expiry from a purchase reaches Inventory

### Root cause (checked against the live database, read-only, 2026-12-20)

Inventory's Expiry column, the expiry alerts and the expiry reports read `products.expiry_date`. A purchase line's
expiry was written only to that line's `stock_batches` row (by `receive_stock`, `record_purchase`,
`sync_purchase_inventory` and `edit_purchase`). Nothing copied it to the product. Live: 343 products have a purchase
batch with an expiry, and 130 of them have no expiry on the product.

### The fix

The rule lives in the database, so it applies to every path that receives purchase stock: the Record Purchase form,
the bulk upload, Retry inventory sync, and Edit Purchase. It also applies before and after `carehub_20270410`.

* **Trigger on `stock_movements` (after insert).** It acts on a `purchase_receipt` movement whose batch has an expiry.
  It runs in the same transaction as the receipt:
  * if the product has no expiry, or had no stock before this receipt (`qty_before <= 0`), the product takes the
    batch's expiry;
  * otherwise the product keeps the **earlier** of the two dates. This way, stock on hand that expires first stays
    visible: a newer batch with a later date never hides it. Once the old stock is sold out, the product takes the
    new date at its next receipt.
  * Services, batches without an expiry and other movement types change nothing.
* **Trigger on `stock_batches` (after update of `expiry_date`).** When Edit Purchase corrects a batch's expiry, the
  product follows, but only if it still shows the batch's old date.
* **Backfill.** A product with **no** expiry that has a purchase batch with one gets the expiry of its most recent
  such receipt. A product that already has an expiry (set by hand or by a stock count) is not changed.
* **The screen.** With `record_purchase` installed, the products it returns already carry the new expiry. On the
  older path, the product's expiry is read back after its lines are received. Either way, Inventory shows the new
  date without a reload.

A product holds one expiry date. For pharmacies, the soonest expiry of stock on hand is the date that matters. Each
batch keeps its own expiry in `stock_batches`.

## 2. Purchases: payment status filter

The Purchases list is paged by the database (`get_purchases_page`), so the filter is applied there.
`get_purchase_totals` applies the same filter, so the cards above the list describe the purchases listed.

* `purchase_payment_status(balance, amount_paid, status)` returns `paid`, `partial` or `unpaid`. It uses the same rule
  as the status pill (`SupplierPayments.purchaseStatus`):
  * **paid**: nothing left, or closed as paid;
  * **partial**: something paid, or marked partial;
  * **unpaid**: neither.
* Both functions gain `p_payment_status`. When it is `NULL` or empty, they return every purchase, exactly as before. An
  unknown value is refused.
* **Purchases ▸ Payment status** select: *All payment statuses*, *Paid*, *Partially paid*, *Unpaid*. The choice is
  part of the totals label, the empty state and the export (its scope, and `payment_status` in the export audit
  record).
* **Before the migration**, the database answers "function not found" when a status is sent. The status is then
  dropped and the select is turned off with a note. The date and supplier filters are kept.

## 3. Debts: filter by the date paid

### Root cause

`filterDebts` compared the period with `debts.created_at`, the day the debt was recorded. The debts row has no payment
date. A debt's payments are kept in the ledger of what the debt came from:

| Debt source | Payments ledger | Matched by | Date used |
|---|---|---|---|
| Recorded by hand or imported | `debt_payments` | `debt_id` | `paid_on` |
| Purchase | `purchase_payments` | `debts.source_ref` = purchase id | `paid_on` |
| Credit sale | `sale_payments` | the sale whose `txn_no` = `debts.source_ref` | Lagos day of `received_at` |

Live: every debt with `amount_paid > 0` has at least one ledger row.

### The fix

* `get_debt_payment_dates(business_ids[])` is SECURITY INVOKER, so RLS on debts, sales and the three ledgers decides
  what is returned. For each debt with a payment it returns `last_paid_on`, `first_paid_on` and `payment_count`.
  Refunds and purchase-payment corrections do not count as payments. Payments made at recording time
  (`at_recording`, `at_purchase`, the sale's deposit) do count.
* The Debts page attaches `last_paid_on` to each debt. A new **Filter dates by** choice controls the period filter:
  * **Date paid (latest payment)**, the default: a debt is in the period of its most recent payment. A part-paid debt
    therefore moves to the period of its latest instalment, and a debt never paid is in no payment period.
  * **Date recorded**: the previous behaviour.
* A **Last paid** column shows the date the filter uses, or *No payment yet*. The filter summary names the date it
  used, for example "paid Dec 2026" or "recorded Oct 2026".
* **Before the migration**, or if the dates fail to load, the list still loads. The period filter then uses the date
  recorded, and a note says why.

## Security

* No access is widened. `get_debt_payment_dates` is an invoker function, granted to `authenticated` and
  `service_role` only. The purchase functions keep their SECURITY DEFINER membership check and their grants.
* The two trigger functions are SECURITY DEFINER with a pinned `search_path`, and no API role can execute them. They
  change only `products.expiry_date` of the product the movement or batch belongs to, in the same business. Members
  could already edit that column in Inventory ▸ Edit. No price, cost or stock column is touched, so the price and stock
  guards are unaffected. A failure inside them is logged as a warning and never blocks the stock write.

## Tests

* PGlite, `purchaseExpiryPaymentFilters.db.test.js`, 13 checks:
  * **Expiry:** each rule above, the correction trigger, the backfill, and that no API role can execute the triggers.
  * **Payment status:** the three statuses in the list and the totals; unchanged behaviour without a status; an
    unknown status is refused; another business and anon are refused.
  * **Payment dates:** one debt from each ledger; refunds and corrections ignored; the Lagos day boundary; RLS.
* CareHub:
  * `debtFilters.test.js`: payment-date basis, recorded basis, and the wording of the filter summary;
  * `Debts.filterTotals.test.jsx`: a month by date paid, the switch back to date recorded, the Last paid column, and
    the fallback before the migration;
  * `Purchases.reconcile.test.jsx`: the payment filter narrows the list and the figures; the fallback before the
    migration keeps the other filters.

## Applied (2026-12-20)

Applied with the owner's go-ahead. The migration does not depend on `carehub_20270410` or `carehub_20270411`.

* **Backfill.** 128 products received their expiry from purchases (3,453 -> 3,581 with an expiry). Two products still
  have a batch expiry but none on the product: their batches did not come from a purchase receipt, so this rule does
  not cover them. On the owner's request they were then set from their only batch, which holds all their stock (one
  date is already past, so that product shows EXPIRED). The VERIFY count is now 0.
* **Probes** as the owner of the business with the most purchases, each rolled back:
  * the payment filter splits its 105 purchases into 88 paid, 3 partial and 14 unpaid;
  * all 657 of its debts with a payment have a payment date, and other businesses' debts return nothing;
  * a real `receive_stock` with a sooner batch moved the product's expiry to that date, and a later batch left it.
    No probe rows remain.
* **Grants.** `purchase_payment_status` is executable by `anon` through Supabase's default grant on new functions. It
  is a pure function of its arguments and reads no table.

## Later changes (applied 2026-12-26)

* `carehub_20270419_purchase_orders_receiving` (CODE_AUDIT A162, version 20261226195219) receives purchase orders through `record_purchase`;
  the expiry triggers above apply to those receipts unchanged. It adds no expiry rule of its own.
* `carehub_20270420_purchase_payment_tracking` (CODE_AUDIT A163, version 20261226195729) replaces `get_purchases_page` and
  `get_purchase_totals` with supersets (the same parameters, plus a payment-date range) that read the payment status
  from the payment transactions, so a reversed or failed payment stops counting. The Payment status select stays as
  it is. See [Purchase-Payment-Tracking.md](Purchase-Payment-Tracking.md).

## Rollback

Roll back `carehub_20270420` first (its header): it replaced this migration's `get_purchases_page` and
`get_purchase_totals`, so the DROP statements in this migration's ROLLBACK block find nothing while it is in place.
Then follow that ROLLBACK block. Expiry dates already copied to products stay: they are the dates entered on
purchases.
