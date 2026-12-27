# Sales corrections: held sales, Recent sales and Owner-only edit / refund / delete

> **Update 2026-12-19 (applied 2026-12-25, version 20261225093556):** a completed sale can now be edited completely, including **how each
> payment was made** (Cash, Transfer, POS or a split), without rewriting any payment. See
> [Complete sale editing and payment-method corrections](#complete-sale-editing-and-payment-method-corrections-carehub_20270411)
> below. Migration `carehub_20270411_sale_payment_method_corrections.sql`.

> **Update 2026-12-16 (live, migrations applied 2026-12-16):** edit, refund and delete are no longer Owner-only. Each is an independent role switch ("Edit sales", "Process refunds", "Delete sales") checked by `can_correct_sales` in the database; no existing role receives them. The `roles` table is now writable only by the Owner and staff managers. See [CAREHUB_SALES_PERMISSION_MODEL.md](CAREHUB_SALES_PERMISSION_MODEL.md).

Migration: `supabase/migrations/carehub_20261216_sales_owner_corrections.sql`
(**drafted, NOT applied**). Tests: `scripts/db-tests/salesCorrections.pglite.mjs`
(66 real-Postgres checks) plus the vitest suites listed at the end.

Stock: since `carehub_20261224_sale_stock_ledger` (2026-10-30), sales, edits and deletes
move stock through the stock ledger; edits and deletes give back only what the ledger
recorded for that sale. See `docs/architecture/Stock-Ledger.md`.

## What went wrong on 2026-10-27

Deleting (or resuming) a held sale did `UPDATE sales SET is_on_hold = false,
status = 'deleted' | 'resumed'`. The dashboard's *Sales today*, the POS *Recent*
list and the client history filtered on `is_on_hold = false` alone, so those rows
were counted as completed sales. Live at the time: 30 `deleted` and 5 `resumed`
rows. The Sales & Accounts report was already immune (`isCompletedSale`).

## The rules now

| Where | Who | What |
|---|---|---|
| POS ▸ Held | any seller | **Open & edit** (add/remove products, customer, note), save with **Hold**, or complete by charging. **No Delete**, for anyone. |
| POS ▸ Recent | any seller | **Reprint** only. No refund, edit, delete or repayment. |
| Financial Reports ▸ Transactions | search: anyone with the report; **Edit / Refund / Delete: the Owner only** | |
| Sales & Accounts (`/pos/report`) | | view, reprint, record repayments. No refund (moved to Financial Reports). |

"Owner" means the business login (or the owner of a parent business) or an active
staff row whose role is exactly `Owner` (`is_business_owner()`). Managers are not
owners. The screen only decides what is *offered*; the database enforces it.

## Held sales never become sales until completed

* A held sale is a `sales` row with `is_on_hold = true`. Opening it loads the cart
  and leaves the row untouched. Saving edits PATCHes its contents in place
  (`saleRepository.updateHeld`).
* Completing inserts a **new** completed sale carrying `resumed_from = <held id>`.
  An AFTER INSERT trigger (`sales_close_resumed_hold`) marks the held row
  `status = 'converted'` in the same transaction. The existing INSERT triggers
  then take stock and write the payments ledger exactly once; the same held sale
  cannot be completed twice (the second insert is rejected).
* Clients can no longer release, relabel or DELETE a held sale
  (`sales_guard_direct_update` / `_delete`). A held row never reaches the ledger,
  stock, debts or any total.
* Every read that means "sales" now uses the completed predicate
  (`is_on_hold = false AND status IS NULL OR 'completed'`): *Sales today*, Recent,
  credit/open sales, the sales count, Financial Reports.

## Owner corrections (Financial Reports ▸ Transactions ▸ open a transaction)

Each is one database function, one transaction, reason required (3–300 chars), and
writes an `audit_log` row (`sale.edited` / `sale.refunded` / `sale.deleted`,
`actor_type = 'owner'`, before/after snapshot). The detail view shows the history.

| | Sale row | Payments ledger (`sale_payments`, append-only) | Stock | Customer debt |
|---|---|---|---|---|
| **Edit** `edit_sale` | items, subtotal, discount, total, balance, credit flag, customer, notes, `payment_method`/`payment_split`, `edited_at` recomputed **on the server** | rows never change (money that moved is a fact); a corrected **method** is appended to `sale_payment_method_corrections` (since 20270411) | per-product and per-batch difference applied; batch changes journaled | updated, created or settled to match the new balance |
| **Refund** `refund_sale` | `refunded_amount` += amount | `refund` row (method, shift, who, `request_key`) | items the Owner marks as returned go back to stock (`return_restock`, linked to the refund); none marked = money only. See [Refund-Stock-Returns.md](Refund-Stock-Returns.md) | unchanged |
| **Delete** `delete_sale` | `status = 'deleted'`, balance 0, `deleted_at` (row kept for the audit) | reversing `refund` rows per method for what is still held, never more in total than the sale holds (20270443) | whole sale returned, less what refunds already returned | removed |

Edit rules: at least one line; whole-number quantities above zero; non-negative
prices; discount ≤ subtotal; paid amount is capped at the old total (the cash
path stores cash tendered), so a **higher** total leaves a balance (credit) and a
**lower** one shows *refund due*. The refund cap is the ledger's net balance, so
an overpayment created by an edit can be refunded. `sales.items` keeps the app's
double-encoded shape (a JSON string) because screens `JSON.parse` it.

## Complete sale editing and payment-method corrections (carehub_20270411)

**Reported by:** Al-Jazeera Pharmacy and Cosmetics (2026-12). A sale keyed as *Cash* that the customer paid by
transfer could not be put right: `sale_payments` is append-only, so Cash in hand, the shift's expected cash and every
by-method figure stayed wrong. The only workaround (a fake refund plus a new payment) inflates refunds and moves money
between days and shifts that never moved.

Migration: `supabase/migrations/carehub_20270411_sale_payment_method_corrections.sql` (**applied
2026-12-25**; do not re-run after `carehub_20270429`). Tests: `scripts/db-tests/salePaymentCorrections.pglite.mjs` (136 checks; the fixture applies the live `carehub_20270408_sale_recipient_details` first, in production order) and the Vitest suites
in the test plan below.

### Where

*Sales & Accounts* and *Financial Reports* ▸ open a completed sale ▸ **Edit** (the shared `SaleDetailModal`). POS ▸
Recent stays Reprint-only. Who may edit: the Owner, or a role with **Edit sales** (`can_correct_sales(…, 'edit')`);
changing a line's price also needs **Edit prices**. Platform admins are not included.

### The form (`SaleEditForm.jsx`), five sections, one save

| Section | Editable | Shown, never editable |
|---|---|---|
| Transaction & customer | link / change / add a customer record (`CustomerPicker`, shared with the POS till), the name on the sale (renaming keeps the link), **Make walk-in**, notes (500 chars; clear to remove) | receipt number, date and time, cashier, shift, the customer's phone (kept on their record) |
| Products | add, remove, quantity; price only with *Edit prices* (inputs read-only otherwise) | |
| Discount & totals | discount; a **before / after** table (subtotal, discount, total, received, balance owed, refund due) | the database recomputes every figure on save |
| Payment | each payment's method: Cash, Transfer, POS, or **Split across methods** (amounts per method, must add up exactly, kobo precision) | the payment's amount, time, who received it, its shift (and whether that shift has closed) |
| Reason | required, 3–300 characters, recorded with the user, staff name and server time | audit history |

Everything is saved by **one** call to `edit_sale`, in one transaction: sale, payments' methods, stock, the customer's
debt, the audit row. On a refusal the form stays open with the database's sentence and nothing is half-saved. A double
tap sends once (in-flight guard). A dropped connection asks for Save again; a retry is harmless (see below). The edit
fields sit in a plain container and the `<form id="sale-edit-form">` the footer button submits is empty, so the picker's
own "Add a new customer" form is never nested and Enter in an amount field never saves a financial edit.

### The correction model

* `sale_payments` is **untouched**: its append-only trigger, grants and RLS are exactly as before. No payment row is
  ever updated, and no API role gains INSERT/UPDATE/DELETE on any ledger.
* `sale_payment_method_corrections` (new, append-only): one row per correction of one payment, with the allocation
  before and after (`[{method, amount}]`, adding up to the payment's amount), reason, auth user, staff id and name,
  owner/staff, server time, the payment's shift, `after_shift_close` and `cash_delta`. `seq` is unique per payment, so a
  payment can be corrected again and the latest correction is unambiguous. UPDATE is refused for everyone; DELETE only
  as the cascade of deleting the sale, payment or business.
* A payment's **effective** allocation is its latest correction's, else its own method and amount. Amounts never
  change: a correction only moves money between methods. Credit is not a method (it is money *not* received) and
  "not recorded" can be corrected but never chosen.
* `sale_payment_lines` (new view, `security_invoker`): one row per payment and effective method. `method` is the
  effective method, `amount` its share, plus `payment_amount`, `original_method`, `method_corrected`, `correction_id`,
  `corrected_at`, `allocation`, `allocations`. An uncorrected payment is exactly its `sale_payments` row.
* `sales.payment_method` / `payment_split` (the receipt's and reports' summary) are set from the effective lines when a
  till payment is corrected; a Credit sale stays *Credit* (its split is the deposit's methods). Moving a Cash sale off
  Cash caps `amount_paid` at the total (no change is given on a transfer or card), so the receipt never shows change
  for a transfer.
* `p_payment_methods` sends only the payments whose method changes, each with `expected` (the method the person saw):
  a correction made on a stale screen is refused ("changed by someone else since this sale was opened"). A target equal
  to the current allocation records nothing, so replaying a request after a lost answer is a no-op. Nothing changed at
  all → nothing written, `{ unchanged: true }`.
* A **method-only** correction changes no money, stock or revenue: the `items` UPDATE (and its `UPDATE OF items`
  triggers) runs only when products or discount change.

### One resolution everywhere

| Reader | Reads |
|---|---|
| Sales & Accounts by-method totals, Cash in hand, payments list, CSV/XLSX/PDF export | `sale_payment_lines` (lines; sums are real money per method) |
| Payment history, client account statement, credit collections, receivable profile | grouped lines (`lib/paymentLedger.groupPaymentLines`): one row per payment, "Cash ₦900 + Transfer ₦600", "corrected from Cash" |
| Receipts, method filter, Reports method column | `sales.payment_method` / `payment_split` (kept in step by `edit_sale`) |
| Open shift preview (`ShiftControl`), `close_pos_shift` | effective Cash |
| Closed shift | expected and counted cash **as at close**, plus "Corrected after close" (sum of `cash_delta` of its post-close corrections) and "Expected cash now"; over/short is re-read against it. Nothing in the closed shift is rewritten |
| `delete_sale` | reverses what is held per effective method (a sale corrected to Transfer is not reversed out of the cash drawer) |
| `staff_activity`, `get_receivable_activity` | the view (one table reference replaced in place; the migration refuses if it is not found exactly once, and skips a function that does not exist) |

Before the migration is applied the view does not exist and no correction can exist either, so the app reads
`sale_payments` instead (once per reader, remembered) and behaves exactly as before; the Payment section of the form
then says the correction "needs the latest database update" if one is attempted.

After a save the modal re-reads the sale's payments and history at once, and every screen that shows the sale's money,
customer, debt, stock or staff activity is refreshed (`useInvalidateSalesReport`: `sales`, `salesReport`, `reports`,
`ownerActivity`, `clients`, `debts`, `product-movements`, `product-movement-summary`, `staffActivity`).

### Security

* `edit_sale`: SECURITY DEFINER, pinned `search_path`; signed in → member of the sale's business ("Sale not found"
  otherwise) → `can_correct_sales(…, 'edit')` → completed sales only → row lock → "Edit prices" for any changed price
  (a product the edit adds at its current retail or wholesale price needs none) → a newly linked customer must belong to the business → each
  corrected payment must be on this sale. EXECUTE for `authenticated` only (revoked from `PUBLIC`, `anon`).
* The corrections table: RLS SELECT for members; `authenticated` has SELECT only; `service_role` SELECT and INSERT.
  The view is `security_invoker`, so a caller sees only what `sale_payments`' RLS lets them see; `anon` cannot read it.
* Helpers (`sale_payment_normalize_allocations`, `…_current_allocations`, `…_method_summary`, `…_cash_amount`,
  `sale_lines_signature`, `sale_line_totals`): EXECUTE revoked from `PUBLIC`, `anon`, `authenticated`.
* The VERIFY block at the end of the migration raises on the first failure (RLS, grants, append-only triggers, view
  mode, old signature gone, helpers not executable, every reader on the view).

### Rollout

1. Done: `carehub_20270411_sale_payment_method_corrections.sql` was applied 2026-12-25 (version 20261225093556) and
   `carehub_20270410_record_purchase_atomic.sql` 2026-12-26 (version 20261226194915), as tracked migrations; the
   VERIFY block runs as part of the file. Re-read `proacl` for `edit_sale` (Supabase
   re-grants `anon` on new functions in some setups) and confirm `anon` has no EXECUTE.
2. Deploy the app. The new app works against the old database (it reads `sale_payments` and sends the old six
   arguments when nothing new is changed); the old app works against the new database (the first six arguments are
   unchanged). Either order is safe; corrections are possible once both are live.
3. Correct the reported sales from *Sales & Accounts* ▸ open the sale ▸ Edit ▸ Payment, with a reason.

### Correcting the amount received (carehub_20270429)

This section corrects the *method* only. Changing how much was received (Cash to Credit, a part-paid split, settling a
credit sale) is **Edit Payment Method**: [FINANCIAL_PAYMENT_CORRECTIONS.md](../development/FINANCIAL_PAYMENT_CORRECTIONS.md).

### Known limits

* A correction of a payment whose shift has closed does not reopen or rewrite the shift: it is shown as a post-close
  adjustment beside it (by design).
* `refund_sale` still refunds by a chosen method and caps by the net amount, not per method.
* Lines added in an edit still have no batch attribution.

## Data consistency

After any correction the client invalidates `sales`, `salesReport`, `reports`
(and so the dashboard, Recent, Sales & Accounts and Financial Reports). Revenue
everywhere is **net of refunds** (`saleNet`): Financial Reports, *Sales today*,
the multi-branch overview. Deleted sales are not transactions in any of them.

## Security notes

* `edit_sale`, `delete_sale`, `refund_sale`: SECURITY DEFINER, `search_path`
  pinned, membership via `current_business_ids()`, then `is_business_owner()`;
  EXECUTE revoked from `PUBLIC`/`anon`. The helpers are not callable by clients.
* The guard triggers use `current_user`, so definer functions and the service
  role pass; a signed-in client PATCHing money columns of a completed sale, or
  DELETEing any sale, gets `42501`.
* `refund_sale` used to admit managers; it is now Owner-only (the request).

## Rollout

1. Apply `carehub_20261216_sales_owner_corrections.sql` as a tracked migration,
   then re-read `proacl` for the new functions (Supabase re-grants `anon`).
2. Deploy the app. **Order matters the other way too:** the new app calls
   `edit_sale`/`delete_sale` and sends `resumed_from`; without the migration those
   fail loudly (the Owner sees the server message) and resumed sales cannot
   complete. Ship them together.
3. Optional data repair (not done automatically): 5 live `resumed` rows are held
   carts that were opened and never charged. They are correctly excluded from
   totals now but are no longer listed under Held. Restore any the shop still
   wants with a one-off `UPDATE ... SET is_on_hold = true, status = NULL`.

## Known limits / follow-ups

* `carehub_20261211_sales_write_hardening` was in fact applied as drafted
  (2026-10-27), so editing held contents has been refused in production since.
  The reconciliation described here is
  `supabase/migrations/carehub_20270101_held_sale_edit_grants.sql` (grants the
  held-content columns including `client_id`, drops `status`/`is_on_hold`),
  applied 2026-11-02 (version `20261102135828`). See [POS-Drafts-and-Held-Sale-Reliability.md](POS-Drafts-and-Held-Sale-Reliability.md).
* ~~Refund stays money-only~~: since `carehub_20270301_refund_returns_stock` (applied 2026-12-04)
  a refund can return items to stock in the same transaction, and an edit cannot keep
  fewer of a product than were returned. See [Refund-Stock-Returns.md](Refund-Stock-Returns.md).
* Lines added in an edit have no batch attribution (product stock only).
* ~~Changing the customer name on an edit detaches the sale from the customer
  record~~: since 20270411 the link is kept while the caller sends it; "Make walk-in" removes it explicitly.
* Sales & Accounts (`/pos/report`) no longer offers refunds; repayments remain.
* `planning/ROADMAP.md`, `planning/CODE_AUDIT.md` and `docs/PROJECT_OVERVIEW.md`,
  named in the engineering instructions, do not exist in the repository.

## Test plan

* Payment-method corrections and complete editing (20270411):
  * DB: `node scripts/db-tests/salePaymentCorrections.pglite.mjs`: D1–D11 (method-only correction and cash moved,
    replayed request, stale screen, second correction, splits, till split rows, payment of another sale, several
    payments incl. a refund in one edit, a deposit with no recorded method, append-only and cascade), E1–E7 (a full
    edit of products, discount, customer, note and method together; another business's customer; note kept/cleared;
    nothing changed writes nothing; overpayment; the six-argument call; a bad line refuses everything), F1–F6 (open
    and closed shifts, delete_sale per effective method, account statement, staff activity, lines add up), G (owner; staff with and without
    *Edit sales*; *Edit sales* without *Edit prices*; unrelated member; unauthenticated; platform admin; the ledger and
    the corrections table cannot be modified), and the migration applying where `staff_activity` /
    `get_receivable_activity` do not exist.
  * Regression: `salesPermissions` and `refundConditions` were re-run with this migration applied on top of theirs
    (temporary copies; every existing assertion passed against the new `edit_sale`).
  * App: `paymentCorrections.test.js`, `lib/paymentLedger.test.js`, `saleEdit.test.js`, `salesReport.test.js`
    (`shiftCashPosition`), `SaleEditForm.test.jsx`, `Reports.transactions.test.jsx`, `repositories/accounting.test.js`,
    `repositories/index.test.js`, `clients/repositories/index.test.js`, `useSalesReportData.invalidate.test.jsx`.
  * Manual, after applying: as Owner, open a Cash sale ▸ Edit ▸ Payment ▸ Transfer ▸ reason ▸ Save; confirm Cash in
    hand falls and Transfer rises by the amount, the receipt says Transfer with no change, the history lists the
    correction with your name. Repeat with a Split, then on a sale whose shift has closed (the shift shows "Corrected
    after close"). As staff with *Edit sales* but not *Edit prices*: prices are locked, a method correction saves.
    As staff without *Edit sales*: no Edit button.

* DB: `node scripts/db-tests/salesCorrections.pglite.mjs`
  (needs `npm i --no-save @electric-sql/pglite`); `posAccounting` and `exportAudit`
  still pass.
* App (`apps/carehub`, `npx vitest run`): `POS.held.test.jsx` (no Delete; open
  leaves the row alone; re-hold updates the same row; completion sends
  `resumed_from`; Recent is Reprint-only), `Reports.transactions.test.jsx`
  (completed-only list, net revenue, search, full detail, Owner vs Manager),
  `transactionSearch.test.js`, `saleEdit.test.js`, `repositories/index.test.js`.
* Manual, after applying the migration, as Owner and as a Manager/cashier: hold a
  sale ▸ Held ▸ Open & edit ▸ add a product ▸ Hold; reopen ▸ charge ▸ confirm one
  sale, stock down once, Held empty, dashboard +1. In Financial Reports search by
  name/receipt/amount, open a sale, edit quantity, refund, delete; confirm the
  dashboard, *Sales & Accounts*, Debts and stock agree and the history lists each
  step. Repeat as a Manager: details open, no Edit/Refund/Delete.
