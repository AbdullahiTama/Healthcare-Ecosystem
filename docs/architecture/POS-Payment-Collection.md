# POS Payment Collection: Amount Received, Part Payments and Credit Sales

Owner review 2026-12-01, item 7: the till must take full payments, part payments and credit sales; record the amount
actually received and the method (Cash, Bank Transfer, POS); require the customer's name for anything owed (phone
optional); and keep Debt Management in step as later payments come in.

App only. No database change: the payments ledger, the credit-customer rule and the debt sync already exist and
were checked against the migrations (below).

## Before

| Method | What happened |
|---|---|
| Cash | "Cash received" with Change / Short. Short still charged: the sale became a credit sale and a debt was recorded against "Walk-in · TXN…" with no customer. Since `carehub_20261213` the database refuses a completed credit sale without a customer, so this ended in "Select the customer for this credit sale." at the till. |
| Transfer, POS | No amount asked: always recorded as paid in full. |
| Split | Refused unless the amounts covered the total. |
| Credit | Customer picker, "Amount paid now" and its method; a separate charge function (`chargeCredit`), with a comment warning that routing Credit through `charge()` would record it as paid in full. |

## Now

`modules/pos/paymentPlan.js` decides, for every method, what the sale records; `charge()` saves exactly that, for every
method (the separate credit function is gone, and with it the risk the comment described).

| Entered | Recorded |
|---|---|
| **Amount received** blank (Cash, Transfer, POS) | the full amount, paid (one tap, as before) |
| Cash more than the total | paid; change shown and on the receipt; `amount_paid` is the cash tendered (reports count `least(amount_paid, total)`) |
| Transfer / POS more than the total | refused before charging: no change is given |
| **Less than the total** (Cash, Transfer, POS, or a Split that falls short) | a **part payment**: `amount_paid` = what was received, `balance` = what is owed, `is_credit` = true, `payment_method` = the method used (Split keeps its amounts) |
| **Credit** | pay later; optional deposit now and the method it was paid by (`payment_split`); a deposit of the whole amount is refused (choose a payment method instead) |

Whenever something is owed (part payment or Credit):

- The panel says "₦X owed (after this part payment). Who is it owed by?" and shows the customer picker: search
  existing customers by name or phone, or **Add a new customer** with the **name required** and the **phone optional**.
- The charge button reads **Select a customer** (disabled) until one is chosen, then **Record part payment · ₦received**
  or **Record credit sale**.
- The sale and its debt carry the customer's `client_id`. The debt (`source = 'credit_sale'`, `source_ref` = the
  transaction number) reads "Part payment (Transfer) · TXN…" or "Credit sale · TXN…", with the items.
- The receipt (screen, browser print and thermal printer) shows **Paid Now** and **Balance Owed**.

Input checks: text or negative amounts are refused with a sentence; thousands separators are accepted; amounts are
kobo-exact.

## Debt Management (unchanged, verified)

- **Later payments:** Credit › Record payment (applied to the customer's oldest visits first) and Pay this visit go
  through `record_sale_payment` (`carehub_20261210_pos_accounting`), which in one transaction lowers the sale's
  `balance`, updates the debt with `source = 'credit_sale'` and the sale's `txn_no`, and appends a `sale_payments`
  row (method, cashier, shift). The new path writes debts with exactly that source and reference.
- **Records kept:** the original transaction (the sale row with its total), every payment (`sale_payments`, append
  only, including the amount received at the sale, posted by the insert trigger through `pos_split_payments`), and
  the remaining debt (`sales.balance`, `debts.balance`).
- **Customer required:** `sales_require_credit_customer` (`carehub_20261213`) still refuses a credit sale without a
  customer of the same business, whatever the app sends.

## Security

No access changes. Payments are recorded by the existing database functions and triggers; the till only decides what
it asks for. A part payment can no longer create a debt with no customer.

## Tests

| File | What |
|---|---|
| `pos/paymentPlan.test.js` (14) | Full payment by each method; cash change and tendered amount; Transfer / POS over the total refused; split full and short; part payment by each method; nothing received; kobo; credit with no deposit, with a deposit and its method, deposit of the whole amount refused; text, negative and separators |
| `pos/POS.payment.test.jsx` (10) | The Amount received field (label, "Full amount" placeholder) for Cash, Transfer, POS; blank charges in full with no debt; cash change; POS over the total blocked; a part payment shows the balance and asks for the customer; recorded with paid, balance, method, customer and the debt, receipt with Paid Now / Balance Owed; a short cash payment needs a customer (no Walk-in debt); a short split; a credit deposit by POS; a new customer with a name only; a full deposit refused |
| Existing `POS.credit.test.jsx`, `CreditCollections.test.jsx`, `POS.barcode.test.jsx` and the rest of the POS suite | Unchanged behaviour (the scanner test now finds the Amount received field by its id) |

## Manual check

1. Add ₦10,000 of products. Transfer, leave Amount received blank: Charge ₦10,000; no debt.
2. Cash, type 12,000: "Change: ₦2,000"; the receipt shows the change.
3. POS, type 12,000: refused ("no change is given on a POS payment").
4. Transfer, type 6,000: "Balance outstanding: ₦4,000"; the customer box appears; pick a customer: "Record part
   payment · ₦6,000". Charge. Debts shows ₦4,000 owed by that customer; Credit lists them.
5. Credit › Record payment ₦4,000 for that customer: the sale and the debt read paid; the payment is in the ledger.
6. Credit with no customer: "Add a new customer", type only a name, save: the sale records against the new customer.
