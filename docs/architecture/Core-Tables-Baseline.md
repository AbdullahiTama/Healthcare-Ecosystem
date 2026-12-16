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

* **Policies and triggers.** They call functions that later migrations (or `sql/phase2_rls_pilot.sql`) create, so they
  cannot come first. Three exist in no migration at all:
  * the trigger **`guard_staff_writes`** on `staff`: its function is in `carehub_20261219` and `carehub_20270314`, but
    the `CREATE TRIGGER` is only in a retired draft (`docs/architecture/retired-migrations/carehub_20261126_staff_privilege_guard.sql`);
  * the policy **"authenticated view own business"** on `businesses`;
  * the policy **"authenticated staff view own business"** on `staff`.

  They work in production. Capturing them, with `is_platform_admin()` (defined only in `sql/phase2_rls_pilot.sql`),
  is the recommended next step, done like A121: a late migration that recreates them unchanged and is a no-op live.
* **Grants.** `staff` and `roles` carry Supabase's default table grants; `businesses`' anon grants are set by
  `carehub_20260808` and `carehub_20260813`. Nothing to add.
* **Weaknesses are recorded, not repaired:** `anon` holds every table privilege, TRUNCATE included, on `staff` and
  `roles` (and DELETE, UPDATE, TRUNCATE on `businesses`). PostgREST cannot issue TRUNCATE and RLS blocks the rest, so
  this is defence in depth, but it should be narrowed in its own migration, as `carehub_20270124` did for the hospital
  tables.
* **A full rebuild from an empty database.** The plaintext `password` columns that `carehub_20260813` drops are not
  recreated (their type is no longer recorded, so they are not invented), and the rest of the pre-migration schema
  (`sql/phase2_rls_pilot.sql`, other dashboard-made tables) is out of scope.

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

The shared harness (`scripts/db-tests/_harness.mjs`) still creates its own simplified `businesses` and `staff`.
Moving it onto this baseline is possible but would touch all 30 database scripts; it is left as a follow-up.

## Applying

Applied 2026-12-16 as version 20261216213002. Probe: one md5 over the three tables' columns, constraints (with OIDs
and validation state), indexes (with OIDs), RLS flags, ACLs, policies and triggers, and one md5 per table over every
row, were taken before and after: all identical. Rollback: nothing in production. On an empty database:
`DROP TABLE public.staff, public.roles, public.businesses`.
