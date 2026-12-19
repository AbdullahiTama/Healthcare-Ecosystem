# Sales correction permissions: refunds, edits and deletions

Business feedback 2026-12 (Al-Jazeera Pharmacy and Cosmetics), item 4: the Owner
wants to let chosen staff process refunds, edit sales or delete sales, each on
its own, without handing over the business.

Migration: `supabase/migrations/carehub_20270318_sales_correction_permissions.sql`
(**applied 2026-12-16**, version `20261216145205`; live probe in the migration header). `refund_sale` itself is replaced in
`carehub_20270319_refund_return_conditions.sql` (see
[CAREHUB_REFUND_ACCOUNTING.md](CAREHUB_REFUND_ACCOUNTING.md)).
Builds on [Sales-Corrections.md](Sales-Corrections.md) (Owner-only corrections,
reasons, audit rows, soft delete).

## The model

Three independent switches on a custom role (`roles.permissions` JSON):

| Switch (Staff ▸ Roles) | Key | Lets the holder |
|---|---|---|
| Process refunds | `canProcessRefunds` | call `refund_sale` (money back, items returned) |
| Edit sales | `canEditSales` | call `edit_sale` (quantities, lines, discount, customer, notes and, since `carehub_20270407`, the **payment method** of each payment) |
| Delete sales | `canDeleteSales` | call `delete_sale` (soft delete: `sales.deleted_at`, stock given back) |

None implies another. Holding "Edit sales" does **not** let a person change a
price: a non-Owner editor without "Edit prices" (`can_edit_prices`) is refused
any line whose price differs from the price recorded on the sale (or, for a
product added by the edit, its current retail / wholesale price).

**Payment-method corrections (`carehub_20270407`, drafted, not applied)** need nothing beyond "Edit sales": they move
no money, stock or revenue (amounts never change), so no new switch was added. They are subject to every check above
(membership first, `can_correct_sales(…, 'edit')`, completed sales only) and are recorded in the append-only
`sale_payment_method_corrections` with the reason, user, staff and server time. `sale_payments` stays append-only and
no role, the Owner included, can update or delete a payment row or a correction. In the form, prices are read-only for
a person without "Edit prices" (`role === 'Owner' || perms.canEditPrice`); the database refuses a changed price
regardless. See [Sales-Corrections.md](Sales-Corrections.md#complete-sale-editing-and-payment-method-corrections-carehub_20270407).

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

## Who may hand out the switches: the roles guard

Database-enforced role switches are only as strong as the guard on the `roles`
table. Its RLS policy (*roles of own business*, `FOR ALL`) lets every member
write, but production also has a trigger, **`guard_role_writes`**. Until
2026-12-16 it existed only in production; it and the five helpers it calls are now
in the repository, unchanged, as `carehub_20270322_roles_guard_capture` (A121).
For any request made as an API role it:

* refuses the write unless the caller may manage staff at that business
  (`can_manage_staff_as`: the owner, an owner of a parent business, a platform
  admin, or active staff whose role grants "Manage staff");
* lets only owner-level people grant "Manage staff" or change a role that has it;
* refuses moving a role to another business, and reserves the name "Owner".

So a cashier cannot grant themselves "Process refunds" (checked live, rolled
back). This feature relies on that guard and does not change it. An earlier
draft of the migration added a second, weaker guard (`guard_roles_write`); it was
removed before applying because the live one already covers it.

### The capture migration (`carehub_20270322_roles_guard_capture`)

Recreates, character for character, the production definitions of
`is_platform_admin_email`, `is_business_owner_email`, `is_staff_owner_level`,
`role_grants_staff_management`, `can_manage_staff_as` and `guard_role_writes`, with
the same settings (definer helpers, `search_path = public, pg_temp`), the same
grants (helpers executable by `authenticated` and `service_role` only) and the same
trigger. Applied to production 2026-12-16 (version 20261216152641) it changed
nothing, as the probe confirmed; on a database rebuilt from the repository it
installs the guard. It refuses to run, naming what is missing, if the
baseline `roles`, `staff` or `businesses` columns or `auth.email()` are absent
(those tables predate the migrations folder).

Proof that it matches production: `scripts/db-tests/rolesGuard.pglite.mjs` compares
each function body's md5, security mode, volatility and `search_path` with
fingerprints taken from production on 2026-12-16, plus grants and the trigger text,
then tests every rule (55 checks). Mutation-checked: removing the "Manage staff"
rule fails 3 checks; leaving `anon` able to call a helper fails 1.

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

* `scripts/db-tests/rolesGuard.pglite.mjs` — 55 checks: the capture migration
  equals production, refuses to run without the baseline tables, and every rule of
  the guard (cashier, staff manager, owner, parent-business owner, platform admin,
  deactivated manager, another business, anonymous, server-side writes).
* `scripts/db-tests/salesPermissions.pglite.mjs` — 66 checks on real Postgres:
  the table above for each action (platform admin refused), each action
  refused / accepted per switch, price change refused without "Edit prices",
  audit actor fields, no grants to existing roles, and the role switches under
  `guard_role_writes` (loaded from `carehub_20270322_roles_guard_capture`): a cashier cannot grant, create or delete; a staff
  manager can give "Process refunds" but not "Manage staff"; the Owner can;
  another business does not see the role; the migration adds no roles trigger.
* Live probe after applying (rolled back): see the migration header.
* `apps/carehub/src/lib/permissions.saleCorrections.test.js` — 7 tests: Owner, each switch alone, only a real `true`, no derivation from neighbouring switches, preset roles get none.
* Sales report / Reports component suites — buttons per permission.
* `scripts/db-tests/salePaymentCorrections.pglite.mjs` (group G) — the new `edit_sale` for: the Owner; staff with
  "Edit sales" (corrects a method); staff with "Edit sales" but not "Edit prices" (method corrected, price refused);
  staff without "Edit sales"; a member of another business ("Sale not found"); unauthenticated; a platform admin
  (refused, as before); `sale_payments` and the corrections table not writable by any API role; the view follows RLS;
  helpers not callable. `salesPermissions` was also re-run with `carehub_20270407` applied on top: all 66 checks pass.

## Security implications

* The only widening is deliberate delegation by the Owner (or a staff manager).
* Who may hand out the switches is decided by `guard_role_writes`, unchanged by
  this migration (in the repository since `carehub_20270322_roles_guard_capture`).
* Definer functions keep membership checks first ("Sale not found" for anyone
  else, so existence does not leak), pinned `search_path`, and
  `REVOKE … FROM public, anon` / `GRANT EXECUTE … TO authenticated`.

## Rollback

See the migration header: re-run the Owner-only `edit_sale` / `delete_sale` from `carehub_20261216`, drop
`can_correct_sales` after `carehub_20270319` is rolled back.
