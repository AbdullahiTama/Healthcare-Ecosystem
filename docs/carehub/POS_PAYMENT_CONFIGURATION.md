# POS payment methods

**Migration:** `supabase/migrations/carehub_20270431_pos_payment_methods.sql` (applied to production 2026-12-27).
Until it is applied the till works as before with its five methods, and Settings says the update is needed.

## What a business can do
Settings → POS Settings → Payment methods (Owner). A role with **Manage payment methods** (Staff → Roles, off by default)
opens the same card from the till: More (+) → Payment method settings, `/dashboard/pos/payment-methods`. Nothing has to be set up before selling.

- The default till is Cash, Transfer, POS, Split, Credit, in that order, with no rows stored.
- Add any number of methods (USSD, mobile money, HMO...), each with a name and one of a fixed list of icons.
- Choose per method: main screen, under More (+), or switched off. Reorder with the arrows. Restore default puts the five
  built-in methods back on the main screen and the business's own under More.
- Built-in methods can move under More but are never switched off or renamed.

## Data
| Table | Holds |
|---|---|
| `pos_payment_methods` | One row per method per business: name, icon key, active, main, more, order. No rows means the default till. |
| `pos_payment_method_names` | Every name a method has ever had. A name belongs to one method for good. |
| `sale_payments.method_id` | The ledger row's link to the method (set by the database from the name). |

Indexes and foreign keys are in the migration. A method that appears in the ledger cannot be deleted (foreign key).

## History never changes
A sale stores the method's **name on the day** (`sales.payment_method`, `payment_split`, `sale_payments.method`). Renaming,
moving or switching off a method touches none of these. A renamed method therefore appears in reports under each name it had
at the time; both names lead to one `method_id`.

## Rules the database enforces
- `save_pos_payment_methods(business, methods)` saves the whole arrangement in one transaction. Only the Owner, or a role
  with `canManagePaymentMethods` (`can_manage_payment_methods`, `carehub_20270450`, **not applied yet**). Until it is applied
  the database still goes by the role's name: Owner, or a name containing "manager".
  A screen that is out of date (it would drop a method) is refused.
- Names are unique per business, ignoring case, and cannot be one CareHub uses (Cash, Credit, Total...).
- A new sale naming an unknown or switched-off method is refused. A sale made offline **before** the method was switched off
  still syncs.
- A split must add up to what was collected. What is unpaid is customer credit, never a tender.
- The two tables are read-only for signed-in users (row level security by business; writes only through the function).

## Later credit repayments
**Migration:** `carehub_20270442_credit_repayment_methods.sql` (applied to production 2026-12-27). Where it is
missing, the repayment screens offer the methods they always did: the app checks for the new column and hides the business's own methods.

When a customer repays credit, every screen that records it offers the business's own active methods after Cash, Transfer and POS:
POS → Credit (one visit or the whole account), a sale's Record repayment, Debts → Mark paid, a debt recorded by hand, and one
payment over a customer's account.

- `credit_payment_method()` checks the name after the caller's access to the business is checked. Unknown, another business's or
  switched-off methods are refused and nothing is recorded.
- `debt_payments.method_id` and `account_payments.method_id` link to the method; `method` keeps its name on the day. An old name on
  an open screen records the method's current name.
- A payment sent again after a lost answer (same request key) returns its first answer, even if the method was switched off since.
- Cheque and Other keep their meaning on debts recorded by hand. A credit sale takes them only when the business has a method of
  that name.
- Money paid out keeps the fixed methods, in the database as well as on screen.

## Refunds
**Migration:** `carehub_20270443_refund_methods.sql` (applied to production 2026-12-27). Where it is missing, a refund offers Cash, Transfer and POS.

A sale's refund offers the business's own active methods after Cash, Transfer and POS (`refund_payment_methods()`, asked each time
a refund is opened). Cash stays the first choice. The method is a person's choice and need not be the one the customer paid by.

- `refund_sale` checks the method after the caller's right to refund this sale. Unknown, another business's or switched-off methods
  are refused and nothing is recorded. Money for a method that is now switched off goes back by another one.
- A refund sent again after a lost answer returns its first answer, even if the method was switched off since.
- Only a Cash refund comes out of a shift's expected cash.
- `delete_sale` never reverses more than the sale still holds. Before, deleting a sale paid by one method and refunded by another
  took the refunded money off twice. No sale in production was affected when this was written (checked 2026-12-27).

## Money paid out
**Migration:** `carehub_20270444_payout_methods.sql` (applied to production 2026-12-27). Where it is missing, these screens offer their fixed methods.

Expenses and their later payments, purchase and supplier payments, debts the business owes and salaries offer the business's own
active methods beside the fixed ones (`usePayoutMethods`). The name is checked by `credit_payment_method()` after the caller's right
to record the payment, so nobody gains access by it. Unknown, another business's and switched-off methods are refused.

- Each payment row keeps the method's name and a link to it (`method_id`). Renaming or switching a method off changes no past payment.
- An own method is never counted as Cash. Reports and filters list it by its name.

## Money and reports
Every tender is its own ledger line, so Sales & Accounts, Financial Reports, the dashboard, exports and receipts list a
custom method by name. Refunds are listed by method too, in Sales & Accounts and its exports. It is never counted as Cash: cash in hand and a shift's expected cash read Cash lines only.

## Screens and code
`modules/pos/paymentMethods.js` (rules, icons), `usePaymentMethods.js` (with a copy kept on the device for offline tills),
`PaymentMethodPicker.jsx` (chips, More, split), `modules/settings/PosSettings.jsx`. Repayments: `useRepaymentMethods`
(`usePaymentMethods.js`), `repaymentMethods` (`paymentMethods.js`), `MethodRadios.jsx`. Refunds: `useRefundMethods`
(`usePaymentMethods.js`), `SaleDetailModal.jsx`, `refundsByMethod` (`salesReport.js`).

## Tests
- `scripts/db-tests/posPaymentMethods.pglite.mjs`, and `correctSalePayment.pglite.mjs`, which now runs with this migration.
- Who may change them: `scripts/db-tests/paymentMethodsPermission.pglite.mjs`, `BusinessDashboard.roles.test.jsx`, `Staff.roles.test.jsx`.
- `modules/pos/paymentMethods.test.js`, `POS.customPayment.test.jsx`, `settings/__tests__/PosSettings.test.jsx`.
- Repayments: `scripts/db-tests/creditRepaymentMethods.pglite.mjs`, `modules/pos/creditRepaymentMethods.test.jsx`.
- Money paid out: `scripts/db-tests/payoutMethods.pglite.mjs`, and its part of `creditRepaymentMethods.test.jsx`.
- Refunds: `scripts/db-tests/refundMethods.pglite.mjs`, and the refund part of `creditRepaymentMethods.test.jsx`.

## Limits
- Debts imported from a file use the fixed methods only.
- The debt import file accepts Cash, Transfer, POS, Cheque and Other only.
- The Settings page stays the Owner's; a role with the switch gets the payment methods card only.
- Anyone who may edit roles (Manage staff) can turn the switch on, as with the other switches.
- Each location (branch) has its own arrangement.
