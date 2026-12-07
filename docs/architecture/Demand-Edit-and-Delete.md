# Demand: editing and deleting records

Pharmacy feedback, 2026-12-07: "users are unable to edit or delete previously prepared records under Demand". Demand
(`apps/carehub/src/modules/demand`) has three lists: **Out of Stock** (`out_of_stock`), **Customer Requests**
(`customer_requests`) and **Requisitions** (`requisitions` with its lines in `requisition_items`). Each could only be
created and moved on (Fulfilled, Mark sent). CODE_AUDIT A94.

## The rule

| List | Open (can be edited and deleted) | Processed (kept as history) |
|---|---|---|
| Out of Stock | `pending` (the live default), `open` | `fulfilled`, anything else |
| Customer Requests | `open`, `pending` | `fulfilled`, anything else |
| Requisitions | `draft` | `sent`, anything else |

- **Edit**: any member who can open Demand may edit an open record, as they may create one. The edit opens the same
  form used to log the record, filled in, with **Save Changes**.
- **Delete**: the Owner, or a role allowed to delete (`perms.canDelete`, `member_can_delete()` in the database), the
  same rule as every other Delete in CareHub. A confirmation names the record and says it cannot be undone.
- **Processed records** show a lock ("Fulfilled: kept as history, so it can no longer be edited or deleted." /
  "Sent to the supplier: …") instead of Edit and Delete. They cannot be edited, reopened, or deleted by anyone through
  the app or the API. A sent requisition's lines cannot change either.

The rule lives in two places that must stay in step: `demandRecords.js` (`EDITABLE_STATUSES`) and
`carehub_20270305_demand_edit_delete.sql`. A test pins each copy to the same statuses.

## Database (`supabase/migrations/carehub_20270305_demand_edit_delete.sql`)

Applied 2026-12-07 (version 20261207202144) and probed live; evidence in the migration header.

- `guard_demand_record` (BEFORE UPDATE on the three tables, API roles only): `id`, `business_id`, `created_at`,
  `created_by` and the legacy `added_by` never change; a processed record refuses every change except its links,
  `product_id` and `client_id`, which merging duplicate products and deleting a product or client still update.
  Refusals: `DEMAND_FIXED` (42501), `DEMAND_LOCKED` (55000).
- `guard_requisition_lines` (BEFORE INSERT, UPDATE, DELETE on `requisition_items`, API roles only): lines change only
  while their requisition is a draft.
- `delete_demand_record(kind, id)` (SECURITY DEFINER): kind is `out_of_stock`, `customer_request` or `requisition`.
  Checks the caller's business, then `member_can_delete`, then that the record is open; writes one `audit_log` row
  (`demand.<kind>.deleted`) holding the whole record, and a requisition's lines; deletes (lines cascade). Another
  business's record, or one already gone, is `DEMAND_NOT_FOUND`.
- `update_requisition(id, supplier, note, lines)` (SECURITY INVOKER, like `create_requisition`): updates a draft's
  supplier and note and replaces its lines in one transaction, with `create_requisition`'s line rules.
- Plain `DELETE` on the three tables is revoked from `anon` and `authenticated` (TRUNCATE on all four), so
  `delete_demand_record` is the only way to delete.

### Security implications

Access is only narrowed. Before this change the single `FOR ALL` policy on each table let any member, in any role,
change or delete any row through the API, fulfilled or sent included, without a trace. Now processed records are
frozen, deleting needs the delete permission, and each deletion is audited. Editing open records stays open to members,
as creating them always was. No secret, policy or authentication path changes.

## App

| File | Role |
|---|---|
| `demandRecords.js` | Pure rules: which records are open, who may delete, lock reasons, the fields each form saves, refusal messages, delete confirmation wording |
| `repositories/index.js` | `editRequisition` (`rpc/update_requisition`), `deleteRecord` (`rpc/delete_demand_record`); updates now return the row and throw `DEMAND_NOT_FOUND` when none matched |
| `components/DemandRowActions.jsx` | The row's own action (Fulfilled, Mark sent, PDF), then Edit / Delete, or the lock |
| `Demand.jsx` | Edit mode for the three existing forms, the delete confirmation, refusals |

- An out-of-stock entry keeps its inventory product link when its name is unchanged (the product may have been renamed
  since); a changed name links to the inventory product of that name, or none.
- When the database refuses because the record was fulfilled, sent or deleted meanwhile, the page says so, closes the
  form and reloads the list.
- States: the lists keep their loading, error (with Retry) and empty states; Save and Delete are disabled while
  working; buttons carry accessible names ("Edit Amoxil 500mg", "Delete the requisition to MedSupply"); the lock has
  its reason as its accessible name; the actions wrap on narrow screens.

## Test plan

Automated:

- `apps/carefind/src/test/demand/demandEditDelete.db.test.js` (PGlite, live table shapes): members edit open records
  and move them on; provenance never changes; ten ways to change a processed record or a sent requisition's lines are
  refused, even for the owner; links still follow merges and deletions; owner and delete role delete with an audit
  row (requisition lines included); members without the permission, processed records, other businesses, unknown ids,
  bad kinds and anon are refused; plain DELETE and TRUNCATE are closed; `update_requisition` replaces a draft and
  refuses the rest; `create_requisition` still works. Mutation checked (6 of 6 caught).
- `apps/carehub/src/modules/demand/demandRecords.test.js`, `repositories/index.test.js`,
  `Demand.editDelete.test.jsx` (the page: Edit / Delete / lock, confirmation and cancel, no Delete without the
  permission, each edit saves to its record, a stale refusal reloads).

Manual, after the migration is applied (Owner, then a staff role without Delete):

1. Out of Stock: edit a pending item's quantity and price; delete another (confirm, then Cancel once first). Fulfil one
   and check it shows Locked.
2. Customer Requests: edit a request's customer and quantity; delete one; a fulfilled request shows Locked.
3. Requisitions: edit a draft's supplier and lines (add and remove a line), print it; mark it sent and check Edit and
   Delete are gone.
4. As the staff role: Edit is offered, Delete is not.
5. Phone width: the actions wrap and every button can be reached.

## Deployment order

Apply the migration first, then deploy the app. If the app goes first, Edit on a requisition and every Delete fail
with "Editing and deleting demand records is not available yet" (nothing is changed); out-of-stock and request edits
work but without the database lock.
