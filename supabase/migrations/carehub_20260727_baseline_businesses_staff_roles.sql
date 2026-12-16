-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20260727_baseline_businesses_staff_roles
-- Baseline of the three core CareHub tables, businesses, staff and roles: the parts of their live definition that no
-- migration creates. Follow-up to A121 (CODE_AUDIT A128).
-- Docs:  docs/architecture/Core-Tables-Baseline.md
-- Tests: scripts/db-tests/coreTablesBaseline.pglite.mjs (PGlite)
--
-- Status: APPLIED 2026-12-16 (version 20261216213002), owner's go-ahead. Probe: one fingerprint over the three tables'
-- columns, constraints (with OIDs and validation state), indexes (with OIDs), RLS flags, ACLs, policies and triggers,
-- and one per table over every row, were identical before and after applying. No change in production, as intended.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY
-- * businesses, staff and roles were created before the migrations folder existed (in the dashboard). Every tenant
--   check in the system hangs off them, yet no file in the repository creates them: 30 of the 55 columns of
--   businesses, 16 of the 17 of staff and all 5 of roles, their keys, and five indexes exist only in production.
--
-- WHY THIS SEQUENCE NUMBER (20260727)
-- * A baseline has to come before everything that alters it. The earliest migration is 20260728 and the first one
--   that touches these tables is 20260801, so 20260727 sorts first when the migrations are ordered by their 8-digit
--   sequence (the date part of the name, across the carefind_ and carehub_ prefixes). The file was written on
--   2026-12-16; the number is an order, not a claim about when the tables were created.
--
-- WHAT (read from production 2026-12-16; types, defaults, NOT NULL, constraint and index definitions as
-- pg_get_constraintdef / pg_get_indexdef print them)
-- * Only what no migration creates. Columns, constraints, indexes, policies and triggers that a migration in this
--   folder adds are left to that migration (for example businesses.latitude to carefind_20260801,
--   businesses_status_check to carefind_20260906, staff.owns_login to carehub_20261219), so nothing is stated twice.
-- * businesses: 30 columns; primary key; UNIQUE (email); parent_business_id -> businesses(id).
--   email is stated nullable, as it is live: carehub_20261212 made it so (it was NOT NULL before) and added
--   businesses_main_has_email in the same step; replaying 20261212 after this file is a no-op on the column.
-- * staff: 16 columns; primary key; UNIQUE (email); business_id -> businesses(id) ON DELETE CASCADE;
--   staff_status_check (active / inactive / invited), NOT VALID as it is live.
-- * roles: 5 columns; primary key; UNIQUE (business_id, name). No foreign key on business_id: there is none live.
-- * Five indexes that exist only in production (pg_get_indexdef text).
-- * Row level security enabled and forced on businesses and staff, as live (enabling it on roles is
--   carehub_20260802_roles_rls's). postgres and service_role have BYPASSRLS, so FORCE does not affect migrations or
--   server code.
--
-- NOT HERE (recorded in docs/architecture/Core-Tables-Baseline.md and CODE_AUDIT A128)
-- * Policies and triggers: they call functions created by later migrations or by sql/phase2_rls_pilot.sql, so they
--   cannot come first. Three are in no migration at all: the trigger guard_staff_writes on staff (its function is in
--   carehub_20261219 / carehub_20270314; the CREATE TRIGGER only in a retired draft), and the policies
--   "authenticated view own business" (businesses) and "authenticated staff view own business" (staff).
-- * Grants: staff and roles have Supabase's default table grants; businesses' anon grants are set by
--   carehub_20260808 and carehub_20260813.
-- * The plaintext password columns that carehub_20260813 drops. Their type is no longer recorded anywhere, so they
--   are not invented here; a replay from an empty database also needs the rest of the pre-migration schema
--   (sql/phase2_rls_pilot.sql and other tables created in the dashboard), which this file does not attempt.
-- * Column order: on a database built from the migrations, the columns added later come after these; production
--   interleaves them. Nothing in the code depends on column order.
--
-- SECURITY
-- * In production: no change (no-op). On an empty database: creates the three tables with RLS enabled and forced
--   and no policy, so API roles can read and write nothing until the later migrations add the policies. Nothing is
--   widened anywhere.
-- * Not reproduced, deliberately (unchanged in production, reported in A128): anon holds every table privilege,
--   TRUNCATE included, on staff and roles. PostgREST cannot issue TRUNCATE and RLS blocks the rest, but it should
--   be narrowed in a migration of its own, as carehub_20270124 did for the hospital tables.
--
-- ROLLBACK
--   Nothing to roll back in production. On an empty database: DROP TABLE public.staff, public.roles,
--   public.businesses (in that order).
--
-- PROBE AFTER APPLYING (read only): the column, constraint and index lists of the three tables, and relrowsecurity /
-- relforcerowsecurity, must equal what they were before applying (the test holds the expected values).
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.businesses (
  id                     uuid NOT NULL DEFAULT gen_random_uuid(),
  name                   text NOT NULL,
  owner                  text NOT NULL,
  email                  text,
  phone                  text,
  whatsapp               text,
  address                text,
  state                  text,
  city                   text,
  business_type          text DEFAULT 'skincare'::text,
  hours                  text,
  maps_link              text,
  lat                    double precision,
  lng                    double precision,
  website                text,
  status                 text DEFAULT 'pending'::text,
  visible_on_carefind    boolean DEFAULT true,
  created_at             timestamp without time zone DEFAULT now(),
  parent_business_id     uuid,
  branch_name            text,
  plan                   text DEFAULT 'basic'::text,
  cover_url              text,
  enterprise_type        text,
  is_platform_admin      boolean DEFAULT false,
  plan_expires_at        timestamp with time zone DEFAULT (now() + '30 days'::interval),
  location_label         text,
  show_price_on_carefind boolean DEFAULT true,
  logo_url               text,
  description            text,
  paystack_subaccount_code text,
  CONSTRAINT businesses_pkey PRIMARY KEY (id),
  CONSTRAINT businesses_email_key UNIQUE (email),
  CONSTRAINT businesses_parent_business_id_fkey FOREIGN KEY (parent_business_id) REFERENCES public.businesses(id)
);

CREATE TABLE IF NOT EXISTS public.staff (
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  business_id       uuid,
  full_name         text NOT NULL,
  email             text NOT NULL,
  role              text DEFAULT 'Cashier'::text,
  phone             text,
  status            text DEFAULT 'active'::text,
  created_at        timestamp without time zone DEFAULT now(),
  show_on_carefind  boolean DEFAULT false,
  public_title      text,
  auth_user_id      uuid,
  invited_at        timestamp with time zone,
  invited_by_email  text,
  invite_token_hash text,
  invite_expires_at timestamp with time zone,
  accepted_at       timestamp with time zone,
  CONSTRAINT staff_pkey PRIMARY KEY (id),
  CONSTRAINT staff_email_key UNIQUE (email),
  CONSTRAINT staff_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.roles (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  name        text NOT NULL,
  permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamp with time zone DEFAULT now(),
  CONSTRAINT roles_pkey PRIMARY KEY (id),
  CONSTRAINT roles_business_id_name_key UNIQUE (business_id, name)
);

-- staff_status_check is NOT VALID live (rows older than it were never checked); it can only be added, not declared,
-- as NOT VALID, so it is added once, when missing.
DO $baseline$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.staff'::regclass AND conname = 'staff_status_check') THEN
    ALTER TABLE public.staff ADD CONSTRAINT staff_status_check
      CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text, 'invited'::text]))) NOT VALID;
  END IF;
END
$baseline$;

CREATE INDEX IF NOT EXISTS idx_businesses_parent_business_id_fk ON public.businesses USING btree (parent_business_id);
CREATE INDEX IF NOT EXISTS idx_businesses_paystack_subaccount ON public.businesses USING btree (paystack_subaccount_code)
  WHERE (paystack_subaccount_code IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_staff_business_id_fk ON public.staff USING btree (business_id);
CREATE UNIQUE INDEX IF NOT EXISTS staff_business_email_key ON public.staff USING btree (business_id, lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS staff_invite_token_hash_key ON public.staff USING btree (invite_token_hash)
  WHERE (invite_token_hash IS NOT NULL);

ALTER TABLE public.businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.businesses FORCE ROW LEVEL SECURITY;
ALTER TABLE public.staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff FORCE ROW LEVEL SECURITY;
