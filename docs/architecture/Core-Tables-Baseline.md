# Core tables baseline: businesses, staff, roles

Status: applied to production 2026-12-16 (version 20261216213002); it changed nothing there, as the probe confirmed.
Audit item: A128 in [planning/CODE_AUDIT.md](../../planning/CODE_AUDIT.md). Follows A121
([CAREHUB_SALES_PERMISSION_MODEL.md](CAREHUB_SALES_PERMISSION_MODEL.md)).

## Why

`businesses`, `staff` and `roles` carry every tenant check in CareHub and CareFind, but they were created in the
Supabase dashboard before `supabase/migrations/` existed. Until this migration, no file in the repository created
them. Read from production on 2026-12-16:

| Table | Live columns | Created by no migration | Keys and indexes only in production |
|---|---|---|---|
| `businesses` | 55 | 30 | primary key, `UNIQUE (email)`, parent foreign key, 2 indexes |
| `staff` | 17 | 16 (all but `owns_login`) | primary key, `UNIQUE (email)`, business foreign key (cascade), `staff_status_check` (NOT VALID), 3 indexes |
| `roles` | 5 | 5 | primary key, `UNIQUE (business_id, name)` |

Every other column, constraint and index on these tables is created by a named migration (for example
`businesses.latitude` by `carefind_20260801`, `businesses_status_check` by `carefind_20260906`, `staff.owns_login` by
`carehub_20261219`). The test lists the source of each live column.

## What the migration does

`supabase/migrations/carehub_20260727_baseline_businesses_staff_roles.sql` creates **only what no migration creates**,
copying the production definitions as Postgres prints them:

* the three tables with those columns (types, defaults, NOT NULL), primary keys, unique keys and foreign keys;
* `staff_status_check`, added `NOT VALID` exactly as it is live (older rows were never checked against it);
* five indexes that exist only in production;
* row level security enabled **and forced** on `businesses` and `staff`, as live (`roles` is enabled by
  `carehub_20260802_roles_rls`). `postgres` and `service_role` have BYPASSRLS, so forcing does not affect
  migrations or server code.

In production every statement is a no-op: `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, a guarded
`ADD CONSTRAINT`, and RLS flags that are already set.

### Sequence number

A baseline must come before everything that alters it. The earliest migration is 20260728 and the first to touch these
tables is 20260801, so the file is numbered **20260727**, which sorts first when migrations are ordered by their
8-digit sequence across the `carefind_` and `carehub_` prefixes. The number is an order, not a claim about when the
tables were made (the file was written 2026-12-16).

### Choices

* **`businesses.email` is stated nullable**, as it is live. `carehub_20261212` dropped its NOT NULL and added
  `businesses_main_has_email` in the same step; replaying that migration after the baseline leaves the column as it is.
* **No foreign key on `roles.business_id`**: production has none. Deleting a business cascades to its staff but leaves
  its roles. This is stated, not fixed.
* **Column order** differs on a database built from migrations: later columns come after the baseline's, while
  production interleaves them (for example `paystack_subaccount_code`). Nothing depends on column order.

## What it does not do

* **Policies and triggers.** They call functions that later migrations create, so they cannot come first. The ones
  that no migration created are captured by a second, late migration: see *Access rules captured* below.
* **Grants.** `staff` and `roles` carry Supabase's default table grants; `businesses`' anon grants are set by
  `carehub_20260808` and `carehub_20260813`. Nothing to add.
* **Weaknesses are recorded, not repaired:** `anon` holds every table privilege, TRUNCATE included, on `staff` and
  `roles` (and DELETE, UPDATE, TRUNCATE on `businesses`). PostgREST cannot issue TRUNCATE and RLS blocks the rest, so
  this is defence in depth. It is narrowed in its own migration: see *Anonymous access* below.
* **A full rebuild from an empty database.** The plaintext `password` columns that `carehub_20260813` drops are not
  recreated (their type is no longer recorded, so they are not invented), and the rest of the pre-migration schema
  (`sql/phase2_rls_pilot.sql`, other dashboard-made tables) is out of scope.

## Access rules captured (`carehub_20270323_staff_business_access_capture`)

Applied 2026-12-16 as version 20261216214557. Probe: one fingerprint over the five functions involved, all eight
policies and sixteen triggers on the three tables (with OIDs), and the tables' RLS flags and grants, plus the staff
rows, identical before and after.

Compared on 2026-12-16 with every migration (function bodies by exact md5, or with line endings and comments
ignored where production stores `\r\n`):

| On production | In the repository before | Now |
|---|---|---|
| Trigger `guard_staff_writes` on `staff` (BEFORE INSERT/UPDATE/DELETE) | Function only (`carehub_20261219`, body `carehub_20270314`, exact); the `CREATE TRIGGER` was in C21 (`sql/20261009_staff_invitations_and_role_governance.sql`), applied 2026-10-09 and never committed | Restated (`CREATE OR REPLACE TRIGGER`) |
| `staff_email_conflict(uuid, text, uuid)`, reached by the guard through `staff_reactivation_conflict` | Nowhere (C21) | Restated exactly; EXECUTE for `service_role` only (no email oracle, A109) |
| `is_platform_admin()` | Only `sql/phase2_rls_pilot.sql`, not a migration | Restated exactly; EXECUTE for `authenticated`, `service_role` |
| Policy "own business row" on `businesses` | Only `sql/phase2_rls_pilot.sql`, and production has since changed it (`TO authenticated`, `(select auth.email())`) | Production's version, if missing |
| Policy "staff of own business" on `staff` | Only `sql/phase2_rls_pilot.sql` | If missing |
| Policies "authenticated view own business", "authenticated staff view own business", "public can view active visible businesses" | Nowhere (the last only in a comment) | If missing |

Everything else on these tables was already in migrations, exactly: `guard_staff_writes`' body,
`staff_reactivation_conflict`, `caller_owns_business`, `is_business_owner`, and, ignoring line endings,
`current_business_ids`, `guard_business_email_not_staff`, `is_business_manager`; the policies "members read their own
business", "owner manages own branches" and "roles of own business".

Policies are added only when a policy of that name is missing, never replaced; in production all five exist, so
nothing changes. The file refuses to run without the tables, `auth.email()`, `current_business_ids()` and
`guard_staff_writes()`.

Kept as they are (to be fixed separately): "staff of own business" and "roles of own business" are FOR ALL to every
member, so the triggers are the real write boundary; `is_platform_admin()` pins `search_path = public` without
`pg_temp` (a SECURITY DEFINER owned by `postgres` that names only `businesses`).

Test: `scripts/db-tests/staffBusinessAccess.pglite.mjs` (44 checks) builds the real chain from repository files (the
baseline, `current_business_ids` from `carehub_20261219`, `carehub_20270322`, `carehub_20270314`, then this
migration) and checks function bodies by md5, settings and grants, the five policies' text and the trigger text against
production; that it refuses without its prerequisites, re-runs cleanly and never replaces an existing policy; and the
behaviour: what anonymous visitors, owners, staff, another business and a platform admin can see; cashiers cannot
change roles; nobody adds or deletes staff through the API; a staff manager cannot grant "Manage staff", change their
own membership, or change someone who manages staff; emails, logins and businesses cannot be edited; "Owner" cannot be
assigned; reactivation is refused when the email has become a business login; an invitation cannot be activated by
the business; server code passes. The policy, trigger and grant strings were confirmed against production on
2026-12-16. Mutation checks: narrowing the trigger to UPDATE, opening `staff_email_conflict` to `authenticated`, or
widening the public policy each fail it.

Still only in production after this: `create_staff_invitation` (C21; executable by `service_role` only). C21's
`accept_staff_invitation` and `mint_confirmed_auth_user` are in later migrations, but their bodies have not been
compared with production.

## Anonymous access (`carehub_20270324_core_tables_anon_grants`)

Supabase's default privileges gave the `anon` role everything on new tables. Production on 2026-12-16:

| Table | anon before | anon after |
|---|---|---|
| `staff` | SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN | nothing |
| `roles` | the same | nothing |
| `businesses` | UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN, plus column SELECT on 42 public columns | column SELECT on the same 42 columns only |

`authenticated`, `service_role` and `postgres` are not touched. Nothing else changes: no policy, function or trigger.

**Why it is safe to remove.** It is defence in depth: PostgREST issues no TRUNCATE or LOCK, and the policies refuse anon's
writes. Row-level security does not cover TRUNCATE, though, and `roles` has no foreign key or TRUNCATE trigger to
stop it, so the table privileges are the only barrier if anon ever reaches SQL by another path. Nothing anonymous
uses them (checked 2026-12-16):

* CareFind reads `businesses` as anon through its public columns. The definer view `carefind_products` and the
  function `search_carefind_products` use only those. The columns are kept.
* No anonymous code reads `staff` or `roles`. `staff_directory` reads `staff` with the caller's rights and already
  fails for anon ("permission denied for function is_platform_admin", from the `staff` policy). CareFind queries it
  only for a signed-in user (`ClaimStaffPosition`). After the change it fails for anon with "permission denied for
  table staff" instead. The `staff_claims` policies are in the same position.
* Server code that reads `staff` (`api/_handlers/auth-email.js`) uses the service role.
* Foreign-key checks run with the table owner's rights, so anon never needs REFERENCES.

**Why SELECT on `businesses` is not revoked:** in PostgreSQL, revoking a table privilege also revokes it from every
column, which would take away the column grants CareFind needs. The migration ends with a postcondition. It fails,
and with it the whole file, unless anon is left with no table privilege on any of the three tables, no column
privilege on `staff` or `roles`, no column privilege but SELECT on `businesses`, and still SELECT on the listed
business columns.

**Applied** 2026-12-16 as version 20261216215621. Probe: the three tables' ACLs lost only their anon entries. The
column ACLs and policies were identical before and after (md5 per table), and `businesses` still has 42 columns
readable by anon. As anon, in a rolled-back transaction, the public business listing reads, while `roles`, `staff`
and a hidden business column are refused.

**Not done here:** `authenticated` (every signed-in user, CareFind patients included) also holds TRUNCATE,
REFERENCES, TRIGGER and MAINTAIN on the three tables. Narrowing that needs its own check of signed-in flows (A128).

## Tests

`scripts/db-tests/coreTablesBaseline.pglite.mjs` runs on its own PGlite database (203 checks):

1. **Empty database:** the baseline creates exactly the expected columns, constraints, indexes and RLS flags, each
   character for character equal to production (2026-12-16), and no policy or trigger; it re-runs cleanly and changes
   nothing the second time.
2. **Coverage:** every one of the 77 live columns is created in exactly one place. Each baseline column is added by no
   migration; each other column is added by the migration the test names. No baseline constraint or index is also
   created by a migration.
3. **Production:** on tables already in their full live shape, with rows (including one older than
   `staff_status_check` that it would reject), applying the baseline changes no column, constraint, index, RLS flag
   or row.
4. **Behaviour:** defaults; unique business and staff emails (including case within a business); the staff status
   check; unique invitation tokens and role names per business; a branch needs an existing parent and blocks its
   parent's deletion; deleting a business deletes its staff but not its roles; with RLS forced and no policy an API
   role reads and writes nothing.

The expected values were compared again with production after writing the test: 77 columns, 9 constraints,
11 indexes, 0 differences. Mutation checks: changing a default, dropping `NOT VALID`, copying a migration's column into
the baseline, or dropping FORCE on `staff` each fail the test.

`scripts/db-tests/coreTablesAnonGrants.pglite.mjs` (52 checks) starts from production's privileges and the real
chain for the access rules. It shows the anon role can TRUNCATE `roles` and LOCK `staff` before the migration. After
it, anon holds no table privilege, and every column ACL of `businesses` and every privilege of the other roles is
unchanged. The public business listing still works for anon and hidden columns stay hidden. `staff_directory` still
fails for anon and works for staff. Owners and staff keep their reads and writes. The file re-runs cleanly. When anon
holds SELECT on the whole `businesses` table, the postcondition refuses and nothing changes. Mutation checks: leaving
out MAINTAIN, leaving out `roles`, revoking SELECT on `businesses`, or dropping the postcondition along with most of
the REVOKE each fail the test.

The shared harness (`scripts/db-tests/_harness.mjs`) still creates its own simplified `businesses` and `staff`.
Moving it onto this baseline is possible but would touch all 30 database scripts; it is left as a follow-up.

## Applying

Applied 2026-12-16 as version 20261216213002. Probe: one md5 over the three tables' columns, constraints (with OIDs
and validation state), indexes (with OIDs), RLS flags, ACLs, policies and triggers, and one md5 per table over every
row, were taken before and after: all identical. Rollback: nothing in production. On an empty database:
`DROP TABLE public.staff, public.roles, public.businesses`.
