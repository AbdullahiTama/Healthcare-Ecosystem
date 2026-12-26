# Plan: purchase receiving, supplier payments, payroll in financial reports, ADR delivery status (2026-12-19)

Owner brief: "CareHub additional development updates" (four areas). This plan records what already existed, what was
missing, and what is built. Each area has its own migration, tests and architecture note.

**Reconciled 2026-12-24 with `main`.** While this was built, `carehub_20270412_purchase_expiry_and_payment_filters`
(CODE_AUDIT A157) was applied to production: it carries a purchase's expiry to the product and adds a Payment status
filter. This work was then renumbered (migrations 20270419–20270422, audit A162–A166) and changed to build on it:
step 3 below (an expiry trigger) was dropped in favour of 20270412's live triggers, and the payment migration replaces
20270412's list functions with supersets instead of adding a second status filter. The architecture notes describe
what was built; this plan is kept as written for the record.

## What already existed (read before planning)

| Area | Already in place | Gap against the brief |
|---|---|---|
| Purchase → Inventory | `record_purchase` (`carehub_20270410`, written, **not applied**): one transaction, request-key replay, batch per line with supplier and source purchase/line, `purchase_receipt` ledger movement keyed `purchase:<id>:<line>`; `edit_purchase` moves stock by the difference, never re-posts, audited with a reason | (1) No way to save a purchase **without receiving it**: recording = receiving. (2) The purchase's expiry is written to the batch only; Inventory's Expiry column reads `products.expiry_date`, so for untracked products (every live product) the date never appears. (3) Nothing shows a purchase's batches from the purchase, or a product's batches with the purchase they came from and their cost. |
| ADR routing | Registered-company picker, typed name, "I don't know"; registered selections routed at submission into the company's PV Tracker; typed names go to the reviewer queue; per-recipient alert log (`adr_notification_log`, sent/failed), alert idempotent per recipient | (1) The reporter's chip says "sent to the company" whenever the route is routed, even when every alert failed. (2) No contact can be given for a typed company; nothing says "awaiting recipient verification". (3) Reviewers cannot see or retry failed alerts. (4) Wording: "Company not listed? Enter company manually." |
| HR and Expenses | Payroll runs (calculate, approve, paid with one reference), confidential to `canManagePayroll`; Expenses with payment status | (1) No per-employee payment record (date, method, reference, pending / paid / failed / reversed). (2) Financial Reports count no personnel cost. (3) Expenses offers a **Salary** category: anyone with Expenses access can record and read an individual salary, and it would double-count against payroll. |
| Supplier payments | `purchase_payments` (one row per payment, append-only), `record_purchase_payment`, supplier and account payments, `purchases.status` kept by the payment functions | (1) No Paid / Partially paid / Unpaid filter. (2) No payment-date filter: lists and totals use the supply date only. (3) No reversal of a wrong or failed payment. (4) No payment reference field, no retry protection on Record payment. (5) Default payment date is the database's UTC day (wrong between 00:00 and 01:00 Lagos). |

## Decisions

1. **Drafts are purchase orders, not purchases.** A new table `purchase_orders` holds a saved, unreceived purchase.
   Every existing reader (totals, supplier accounts, debts, reports, edit, delete, analytics) treats a `purchases` row
   as goods received and money owed; a draft in that table would have needed every one of them to learn to skip it,
   and one missed reader would count unreceived stock as spend. Receiving an order (all or part) records a normal
   purchase through `record_purchase`, so stock posting stays in one function. Statuses: `draft`,
   `partially_received`, `received`, `cancelled`. No "confirmed" step: there is no approval workflow to confirm against.
2. **Partial receipts** are each one purchase linked to the order (`purchases.order_id`); the purchase line id is the
   order line id, so cumulative received per line is read from the purchases themselves (edits and deletions of a
   receipt are reflected automatically). Receiving more than outstanding is refused; the order's quantity can be
   raised first by the Owner or a role with Edit purchases (audited).
3. **Expiry reaches the product.** A trigger on `stock_movements` (purchase receipts into a batch with an expiry) sets
   `products.expiry_date`: to the batch's date when the product had no stock before the receipt or no date; otherwise
   to the earlier of the two (earliest expiry on hand). A batch expiry corrected by Edit purchase moves the product's
   date when it came from that batch. A line without an expiry leaves the product unchanged (never an invented date).
4. **Batch cost is not stored on the batch.** Costs are protected by "See cost prices" (A25); a cost column on
   `stock_batches` would be readable by every member. The batch's cost is read from its purchase line by a function
   that returns it only to `can_view_cost_price`.
5. **Supplier payment status is derived** from the payment ledger: valid payments (not reversed, not failed) plus
   edit corrections, compared with the purchase total. `purchases.status` is still written, now including by reversal.
6. **Reversal, not deletion.** A reversal row (negative, kind `reversal`) is inserted and the original is marked
   `reversed` or `failed`; the purchase, its debt and status move back in the same transaction. Payments that are one
   leg of a supplier/account payment spread over several items are refused (reversing one leg would leave the
   account payment wrong); recorded as a limitation.
7. **Payment-date reporting** reads `purchase_payments.paid_on` (the payment's own date), with Lagos "today". A
   payment counts in a period when it is valid and its date is in the period; corrections are shown separately as
   adjustments.
8. **Personnel expenses** come from HR payment records with status `paid`, on their payment date. Marking a pay run
   paid writes one payment per employee for whatever is still unpaid, so the existing flow feeds the reports and a
   payment recorded by hand is never counted twice. Financial Reports show one line, "Personnel expenses", to the
   Owner, payroll holders and a new switch "See personnel cost totals" (`canViewPersonnelCosts`, owner-granted only,
   like payroll). Everyone else sees the report without personnel costs, labelled so; never a total they could
   subtract from.
9. **No new Salary expenses.** The database refuses a new expense (or a change of category) to Salary; old ones stay
   as recorded and are labelled. Salary is recorded in HR ▸ Payroll.
10. **No salary disbursement.** Paystack in this repository pays CareFind withdrawals; nothing supports bulk payroll
    transfers with approval and reconciliation. Payments are recorded, not sent. Requirements documented.
11. **ADR delivery status is read from the alert log**: delivered only when at least one alert to the company was
    written; "routed, alert failed" otherwise; typed companies "awaiting recipient verification". A contact email for
    a typed company is stored for reviewers only and never used to send the case anywhere.

## Migrations (all new; all applied 2026-12-26)

> Applied with the owner's approval in the order 20270410, 20270419, 20270420, 20270421, 20270422 (versions
> 20261226194915, …195219, …195729, …200014, …200326). Results: CODE_AUDIT A162–A166. The tables below are the plan as
> written.

| File | Area |
|---|---|
| `carehub_20270419_purchase_orders_receiving.sql` | orders, receive, cancel, expiry trigger, batch traceability reads (needs 20270410) |
| `carehub_20270420_purchase_payment_tracking.sql` | payment columns, idempotent record, reversal, derived status, list/totals filters, activity reads |
| `carehub_20270421_personnel_payments_reporting.sql` | `hr_salary_payments`, record / status / list, mark-paid writes payments, personnel summary, Salary expense guard, permission switch |
| `carehub_20270422_adr_route_delivery.sql` | candidate contact, delivery status read, alert retry, delivery-problem list |

## Tests

* PGlite suites (CareFind Vitest, real migrations): `purchaseOrdersReceiving.db.test.js`,
  `purchasePaymentTracking.db.test.js`, `personnelPayments.db.test.js`, `adrRouteDelivery.db.test.js`, covering the
  brief's test lists A–D.
* CareHub Vitest: services (status, filters, period bounds, report figures) and components (forms, filters, states).
* Existing suites for purchases, ADR, HR, expenses and reports re-run.

## Review of this plan (against CLAUDE.md)

* Existing code improved, not replaced: `record_purchase`, `apply_stock_change`, `edit_purchase`, the alert log,
  `hr_can`, the HR guards and audit trigger, `PeriodFilter` are reused.
* Business logic in SQL functions and services; presentation in components.
* Security: every new function checks membership and the right permission in the database; new tables have RLS and
  no client write grants; confidential pay is read only through payroll-checked functions.
* Loading, error, empty states, responsive layout and accessibility on every new screen; docs and CODE_AUDIT updated.
