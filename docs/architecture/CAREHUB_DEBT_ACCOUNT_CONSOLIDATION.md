# Consolidated receivable and payable accounts

Business feedback 2026-12 (Al-Jazeera Pharmacy and Cosmetics), items 1 and 2:
one row per customer (and per supplier) with the real balance, a profile with
every transaction and payment, and **one payment applied to the transactions
the person chooses**.

Migration: `supabase/migrations/carehub_20270320_account_payments.sql`
(**applied 2026-12-16**, version `20261216150225`; live probe in the migration header). Builds on
[Debt-Accounts-and-POS-Stock-Limits.md](Debt-Accounts-and-POS-Stock-Limits.md),
[Partial-Payments.md](Partial-Payments.md) and
[Supplier-Directory.md](Supplier-Directory.md) (supplier accounts,
`carehub_20270117`).

## Receivables ▸ By customer

Receivables has a view switch **By customer** / **All debts** (remembered in
`localStorage` key `carehub.receivables.view`; the familiar debt list stays the
default).

**By customer** (`debts/components/ReceivableAccounts.jsx`) lists one row per
account: customer, total credit, paid, outstanding, number of transactions,
last activity and **Open**. Search by name or phone; show *All accounts* /
*Owing* / *Settled*; sort by *Highest outstanding*, *Lowest outstanding*,
*Most recent activity*, *Name (A–Z)*. A totals line sums what is shown.
Records linked to no customer profile carry a *No profile* pill.

### Customer identity — never merged by name

`receivable_account_key(client_id, name)`:

* linked to a customer profile (`debts.client_id`, else the credit sale's
  `client_id`) → `client:<uuid>`;
* linked to none → `name:<lower(trim(name))>`, grouped **only among unlinked
  records**.

Two profiles that share a name are always two accounts. An unlinked record is
never folded into a profile because the name matches. (Linking an unlinked
debt to a profile is the existing *Link to client* flow.)

### Profile (`ReceivableAccountProfile.jsx`)

Totals; every transaction (credit sale or hand-recorded debt) with date,
reference, amount, discount, paid, balance, status, and — expanded — its items
(product, quantity, unit price, discount, line total); and the payment history
with date, method, amount, the transaction it went to, **balance of that
transaction after the payment**, staff, reference / note. Loading, error,
empty and *not installed* (migration missing) states.

## Recording one payment across chosen transactions

`AccountPaymentForm.jsx` (shared by receivables and payables): an optional
lump sum with **Share oldest first**, or a tick and an amount per open item;
method, date, reference and note. The form validates before sending
(`validateAccountPayment`): each amount > 0 and ≤ that item's balance, items
distinct, at least one, total shown. All money arithmetic in the app is in
integer kobo (`toKobo` / `fromKobo`); the database is the authority.

`record_account_payment(business, direction, party_key, allocations, method,
paid_on, reference, note, request_key)` — SECURITY DEFINER, pinned
`search_path`, EXECUTE `authenticated` only:

* **atomic** — one transaction; any refusal writes nothing;
* **ownership** — every item must belong to that business and that party key
  (customer key or supplier key); otherwise refused;
* **no over-allocation** — each amount > 0 and ≤ the item's outstanding
  balance **read after the item is locked**;
* **concurrency** — locks sales, then debts, then purchases, each in id order
  (`record_sale_payment` locks a sale then its debt, so the orders agree and
  cannot deadlock); a transaction advisory lock on (business, request key)
  serialises duplicate submissions;
* **idempotent** — `request_key` (8–100 chars, unique per business): a retry
  returns the first payment with `replayed: true`. The form keeps its key when
  a request fails (so a retry is the same payment) and renews it after success;
* **ledgers** — each allocation goes through the function that already owns
  that item: credit sales `record_sale_payment` (till and debt move as for a
  single payment), hand debts `record_debt_payment`, purchases
  `record_purchase_payment`. `debt_payments` / `purchase_payments` rows carry
  `allocation_id`; `sale_payments` is append-only without that column, so its
  row id is kept in the allocation;
* **staff** from `pos_actor`, never from the client; audited as
  `account.payment_recorded`.

Returns `{payment_id, amount, allocations[{kind, id, amount, balance_after,
payment_row_id}], replayed}`. The toast reads *"Payment recorded: ₦X across N
transactions."* (or *"Already recorded: …"* for a replay).

Methods: Cash, Transfer, POS, Cheque, Other. A payment that touches a credit
sale is limited to Cash / Transfer / POS and dated today, because the till
ledger records when money was entered and a backdated till entry would
misstate the day's cash; the form narrows the choice automatically.

## Payables ▸ supplier accounts

The existing supplier accounts gain:

* a manual "we owe" record linked to a customer (a client opening balance) is
  never a supplier's record, in the list, the profile or a payment
  (`client_id IS NULL`, carehub_20270120's rule, which was applied live in place
  and so was missing from the 20270117 file; found before applying and kept);
* **Last paid** in the list (`get_supplier_accounts.last_payment_at`);
* in the profile, each purchase can **Show products**: product, quantity, unit
  cost, line total (`get_supplier_activity` returns `items`);
* **Pay chosen items** opens the same form (direction payable). The single
  per-purchase payment and the oldest-first supplier payment work exactly as
  before;
* payment history shows the reference, and a shared payment reads *"one payment
  applied to N chosen items"* or *"… items, oldest first"* (`chosen_items`
  tells the two apart).

## Security implications

* No access widened: who may pay an item is who could already pay it (a member
  of the business). Platform admins are not included.
* Read functions (`get_receivable_accounts`, `get_receivable_activity`,
  `get_supplier_*`) are SECURITY INVOKER, so RLS on debts, sales, payments,
  purchases and clients decides what each member sees. No new broad query.
* `account_payments`: RLS select for members; no INSERT / UPDATE / DELETE for API
  roles; UPDATE refused for everyone.
* Money is `numeric(14,2)` in the database and integer kobo in the app.

## Tests

* `apps/carefind/src/test/debts/accountPayments.db.test.js` — 13 tests on PGlite:
  totals, two same-name profiles stay apart, unlinked grouping, multi-item
  receivable payment writes the right ledger rows, over-allocation / foreign
  item / another business refused with nothing written, replay, supplier
  chosen items vs oldest first (`chosen_items`).
* `debts/accountPayments.test.js`, `debts/components/ReceivableAccounts.test.jsx`,
  `debts/repositories/index.test.js`, `purchases/SupplierAccounts.chosenItems.test.jsx`,
  `purchases/supplierAccounts.test.js`.

## Limits

* *Balance after* is per transaction (computed by the server at payment time).
  There is no account-level running balance: payments recorded before this
  feature were never tied to one account payment, and reconstructing one would
  be invention.
* Credit-sale allocations must be dated today (see above).
* Unlinked records group by exact (trimmed, case-folded) name; spelling
  variants stay separate until linked to a profile.
* Until the migration is applied, *By customer* shows a *not installed* notice
  and every existing payment flow continues unchanged.
