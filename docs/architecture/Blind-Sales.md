# Blind Sales

A role switch (Staff › Roles › Edit › Actions › **Blind Sales**) for people who sell but must not see how much the business sells.
Stored as `roles.permissions.blindSales`. Only an explicit `true` counts. The Owner is never blind.

| | With Blind Sales |
|---|---|
| Closed | Sales & Accounts, Financial Reports, Overview, Sales velocity, sales figures on the dashboard, Locations and a product's history |
| Open | Product search, selling, holding and resuming, credit sales and repayments, the receipt of a sale just made, their own shift |

It wins over "View reports" and "Export reports". Roles are re-read when the person comes back to the app, as for every switch; the
database applies a change to the next request.

## How the database enforces it (carehub_20270455)
Restrictive row policies on `sales`, `sale_payments`, `sale_payment_method_corrections`, `sale_return_lines`,
`sale_recipient_signatures`, `sale_costs`, `pos_shifts` and `audit_log`. A blind person may read held sales, credit sales with money
still owed, and their own sales for ten minutes after recording them (the receipt). Everything else returns no rows, however it is
asked for. Closing a shift stores the expected cash for the owner and does not send it to them.

## Limits
- A receipt older than ten minutes is reprinted by someone who can see sales. A refund starts from a sale, so the same applies.
- During those ten minutes a person can see their own latest sales. They rang them up, so this tells them nothing new.
- A product's stock history still shows quantities sold (an Inventory right, no money).
- Debts and Clients have their own menu rights. A client's total spent stays on the client record.

Tests: `scripts/db-tests/blindSales.pglite.mjs`, `modules/pos/blindSales.test.jsx`, `BusinessDashboard.roles.test.jsx`.
