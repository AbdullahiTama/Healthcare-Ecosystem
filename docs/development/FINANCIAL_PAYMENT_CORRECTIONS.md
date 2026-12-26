# Editing how a completed sale was paid

Financial Reports (and Sales & Accounts) → open a transaction → **Edit Payment Method**. Database: `correct_sale_payment`,
migration `carehub_20270429_correct_sale_payment.sql`, which needs `carehub_20270411` first. Both were **applied to
production on 2026-12-25**. On a database without them the form says the update is needed and changes nothing.

## Methods

Stored values are unchanged; only the wording on screen and in exports is new.

| Shown | Stored | What is entered |
|---|---|---|
| Cash | `Cash` | Amount received |
| Bank Transfer | `Transfer` | Amount received |
| POS (Card) | `POS` | Amount received |
| Split Payment | `Split` | Amount by each of the three |
| Credit | `Credit` | Deposit, if any, and how it was paid |

## The money

    paid = received at the till + collected later        outstanding = total − paid

- An amount received is zero or more, to the kobo. Paid never exceeds the total, nor falls below what was refunded.
- The outstanding balance is **customer credit**. It is never a payment and never appears inside a split.
- ₦35,000 sale with Cash ₦10,000, Bank Transfer ₦15,000 and POS ₦5,000: paid ₦30,000, the customer owes ₦5,000.
- Part payment is allowed with any method, as at the till. A sale that will owe more than before must name a customer.
- Money collected later is its own record, on its own day. It is kept and counted; it cannot also be entered as till money.

## What one save does

In one transaction, or not at all: checks the caller, locks the sale, refuses a stale screen, records the correction,
updates the sale's method, split, paid, balance and credit flag, updates **the sale's one debt**, and writes the audit row.

| Debt before → after | Result |
|---|---|
| none → owed | created, linked to the sale (`source='credit_sale'`, `source_ref` = transaction number) |
| owed → owed | the same debt, larger or smaller; due date kept |
| owed → nothing | the same debt marked paid; never deleted |
| paid → owed | the same debt reopened |

Never changed: products, prices, discount, total, date, transaction number, customer, stock. Repeating a request that already
went through changes nothing and writes nothing.

## How it is recorded

`sale_payments` is a permanent ledger and stays one: no payment row is edited. A correction is a new row in
`sale_payment_method_corrections`, and the view `sale_payment_lines` gives the payments as they now stand. A payment
corrected to "nothing received" has no line. A credit sale that was in fact paid gets its payment recorded with the sale's
own time and shift.

A shift that is still open closes on the corrected cash. A closed shift keeps the figures it closed with; the correction is
shown beside them as an adjustment.

`refund_sale`, `edit_sale`, `get_debt_payment_dates` and `get_receivable_accounts` now read the amounts in effect, so a refund
is limited to money really received. `carehub_20270411` must not be re-run after `20270429` (it stops with an error).

## Who can

The Owner, or a role with **Edit sales**, in the sale's own business. Seeing Financial Reports is not enough. The database
enforces this; the button is only hidden to match. Another business's staff are told "Sale not found".

Audit action `sale.payment_corrected`: transaction number, business, method, split, paid, balance and credit status before and
after, what happened to the debt, who, their role, when and why. It is shown under the transaction's Change history.

## Financial Reports

**Revenue by payment method** used to put a sale's whole total under one method, so a split was "Split", and unpaid credit
looked like income by "Credit". It now adds up real tenders from the ledger (`modules/reports/tenderBreakdown.js`):

- each part of a split under its own method; later repayments under the method they came by;
- what is still owed as **Credit outstanding**, separate from the payments;
- refunds off the method they went back by. For every sale the parts equal its revenue, so **total revenue is unchanged**.

`payment_split` is read as an object, a JSON string or nothing. A payment with no recorded method shows as "Not recorded";
past sales are not reclassified by guesswork. The CSV has the same breakdown and one column per tender.

## Tests

`scripts/db-tests/correctSalePayment.pglite.mjs` runs the real migrations (acceptance tests A–F, repayments, refunds, shifts,
permissions, other tenants, rollback). In the app: `paymentEdit.test.js`, `SalePaymentForm.test.jsx`, `tenderBreakdown.test.js`,
`Reports.transactions.test.jsx`.
