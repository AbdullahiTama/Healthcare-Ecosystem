# Sales correction permissions: refunds, edits and deletions

Business feedback 2026-12 (Al-Jazeera Pharmacy and Cosmetics), item 4: the Owner
wants to let chosen staff process refunds, edit sales or delete sales, each on
its own, without handing over the business.

Migration: `supabase/migrations/carehub_20270318_sales_correction_permissions.sql`
(**NOT APPLIED**, needs the owner's go-ahead). `refund_sale` itself is replaced in
`carehub_20270319_refund_return_conditions.sql` (see
[CAREHUB_REFUND_ACCOUNTING.md](CAREHUB_REFUND_ACCOUNTING.md)).
Builds on [Sales-Corrections.md](Sales-Corrections.md) (Owner-only corrections,
reasons, audit rows, soft delete).

## The model

Three independent switches on a custom role (`roles.permissions` JSON):

| Switch (Staff ▸ Roles) | Key | Lets the holder |
|---|---|---|
| Process refunds | `canProcessRefunds` | call `refund_sale` (money back, items returned) |
| Edit sales | `canEditSales` | call `edit_sale` (quantities, lines, customer) |
| Delete sales | `canDeleteSales` | call `delete_sale` (soft delete: `sales.deleted_at`, stock given back) |

None implies another. Holding "Edit sales" does **not** let a person change a
price: a non-Owner editor without "Edit prices" (`can_edit_prices`) is refused
any line whose price differs from the price recorded on the sale (or, for a
product added by the edit, its current retail / wholesale price).

### Who may act — `can_correct_sales(business, action)`

| Caller | refund | edit | delete |
|---|---|---|---|
| Owner (owner of the business or a parent business, or active staff whose role is Owner) | yes | yes | yes |
| Active staff, custom role with the switch `true` | per switch | per switch | per switch |
| Preset roles with no `roles` row (Manager, Cashier, Pharmacist …) | no | no | no |
| Inactive staff, members of another business, anonymous | no | no | no |
| Platform admin (not a member) | no | no | no |

`can_correct_sales` is `SECURITY DEFINER`, `search_path = public, pg_temp`,
identifies the caller only from `auth.uid()` / `auth.email()`, and is
executable by `authenticated` only. The app reads it (and the role JSON through
`saleCorrections()` in `lib/permissions.js`) to decide which buttons to offer;
**the database functions are the boundary** — hiding a button is not the
security.

### No one gains anything when this is applied

The keys did not exist, so no role carries them. Existing staff keep exactly
the access they had (none of the three) until the Owner switches them on.

## Closing the role self-grant hole

Before this migration the `roles` table had a single policy, *roles of own
business* `FOR ALL`, so any member could `PATCH` their own role's JSON through
the API and grant themselves any switch the database honours
(`canEditPurchases`, `canViewCostPrice`, …). Adding database-enforced refund /
edit / delete switches on top of that would have been theatre.

`guard_roles_write` (BEFORE INSERT / UPDATE / DELETE on `roles`, for requests made
as an API role) now allows the write only for:

* a platform admin;
* the Owner (`is_business_owner`);
* a person who may manage staff at that business (`can_manage_staff_as`).

It asks `can_manage_roles(business)` (definer, answers only for the caller). The
trigger function is `SECURITY INVOKER` (it must see the API role) and not
executable by API roles. Creating a location still copies the parent's roles as
its owner, which passes. **Dependency:** `can_manage_staff_as(text, uuid)` is a
live helper (C21) whose definition is not in this repository; the PGlite test
stubs it.

## Audit trail

`edit_sale`, `delete_sale` and `refund_sale` write their `audit_log` row with
`actor_type` `owner` or `staff`, `staff_id` and `staff_name` from `pos_actor`
(never from the client). Reasons stay mandatory. `audit_log` stays append-only.
Deletion stays a soft delete.

## Interface

* **Staff ▸ role editor:** three switches — *Process refunds*, *Edit sales*,
  *Delete sales* — under the sales group, with a short hint that each is
  independent and that the Owner always has them.
* **Financial Reports ▸ Transactions ▸ sale**, **Sales report**: Refund / Edit /
  Delete each appear only when `saleCorrections(perms, { isOwner })` says so.
  A refusal from the database (`42501`, *"Only the Owner, or staff whose role
  has the … permission …"*) is shown as the error, never swallowed.

## Tests

* `scripts/db-tests/salesPermissions.pglite.mjs` — 66 checks on real Postgres:
  the table above for each action (platform admin refused), each action
  refused / accepted per switch, price change refused without "Edit prices",
  audit actor fields, the roles guard (plain staff refused and the role
  unchanged; staff manager, Owner and Owner-role staff accepted; another
  business does not see the role; definer functions not blocked; API roles
  cannot execute the trigger function), no grants to existing roles. The
  platform-admin write path of the guard is not exercised (no admin fixture).
* `apps/carehub/src/lib/permissions.saleCorrections.test.js` — 7 tests: Owner, each switch alone, only a real `true`, no derivation from neighbouring switches, preset roles get none.
* Sales report / Reports component suites — buttons per permission.

## Security implications

* The only widening is deliberate delegation by the Owner (or a staff manager).
* The roles guard **narrows** writes that were previously open to every member.
  A screen or script that let ordinary staff edit roles would now be refused —
  none exists in the app (the role editor is shown only to staff managers).
* Definer functions keep membership checks first ("Sale not found" for anyone
  else, so existence does not leak), pinned `search_path`, and
  `REVOKE … FROM public, anon` / `GRANT EXECUTE … TO authenticated`.

## Rollback

See the migration header: drop the trigger and `can_manage_roles`, re-run the
Owner-only `edit_sale` / `delete_sale` from `carehub_20261216`, drop
`can_correct_sales` after `carehub_20270319` is rolled back.
