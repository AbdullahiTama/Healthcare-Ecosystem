# External stock transfers (consignment)

Goods given to an independent business to sell. Stock Management › External transfers. Migration `carehub_20270457`, app
`modules/external-transfers`. Transfers between a business's own branches (`stock_transfers`) are separate and unchanged.

## Steps
draft → pending dispatch → dispatched → awaiting receipt → received → partially reconciled → fully reconciled, or cancelled before
receipt. Someone who can approve may dispatch a draft directly. Editing a submitted transfer makes it a draft again. The last three
statuses are worked out from the quantities. Payment has its own status.

## Where every unit is
Each line counts units held there, sold, returned, coming back, damaged, missing and disputed. After receipt a database CHECK keeps
**sent = sold + returned + remaining (held + coming back) + damaged + missing + disputed**. `external_transfer_events` is append-only
and records each movement; the tests rebuild the counters from it.

Our stock changes at three points only, always through `apply_stock_change`: dispatch (−), cancelling goods on the way (+), and
checking in a return (+). Damaged, opened or expired returns cannot go back into stock. Nothing is written to `sales`.

## Money
Due = units sold × the line's settlement price + adjustments, in `numeric(14,2)`. A payment cannot be more than is outstanding. A
wrong payment is removed with a reason and stays on record. Undoing a sale after payment can show "Overpaid".

## Permissions (Owner has all; no preset role has any)
| Switch | Allows |
|---|---|
| View external transfers | Reading. Included in the other three |
| Manage external transfers | Drafts, receipts, sales, starting returns, corrections, inviting the receiver |
| Approve external transfers | Dispatch, cancelling after dispatch, checking returns in, adjusting the amount |
| Record external transfer payments | Payments |

Costs need "View cost price". The tables have no grants; every call is a function that checks business and permission.

## The receiving business
By default a name and contact details, and the sender writes down the receipt. If it uses CareHub, the sender can give it a one-time
code (stored hashed, 14 days, one transfer). It then sees that transfer's products, quantities, settlement prices and amounts, and
can confirm receipt itself. It never sees costs, selling prices, stock, notes or staff names. The sender can end the link.

## Limits
- Amounts are not yet part of Financial Reports or Debts.
- The receiver's own inventory is not changed: the goods still belong to the sender. Only the sender records sales.
- Units on a draft are not reserved; stock is checked again at dispatch.

Tests: `scripts/db-tests/externalTransfers.pglite.mjs`, `externalTransfers.test.jsx`.
