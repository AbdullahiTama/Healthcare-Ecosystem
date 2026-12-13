// Shared PGlite harness for the Clinical Care database tests: the live shapes the migrations were written against
// (read 2026-12-11), the people and patients of the scenarios, and the helpers that run SQL as one of them.
// Used by pharmacyClinicalCare.db.test.js (carehub_20270307) and pharmacyVitalsFollowUps.db.test.js (carehub_20270309).
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const migration = (file) => readFileSync(fileURLToPath(new URL('../../../../../supabase/migrations/' + file, import.meta.url)), 'utf8')

export const BIZ = 'a0000000-0000-4000-8000-000000000001'
export const OTHER = 'b0000000-0000-4000-8000-000000000001'
export const OWNER = 'owner@pharm.ng', PHARMACIST = 'amina@pharm.ng', CASHIER = 'bisi@pharm.ng', STRANGER = 'owner@other.ng', ADMIN = 'admin@carehub.ng'
export const UID = {
  [OWNER]: '10000000-0000-4000-8000-000000000001', [PHARMACIST]: '10000000-0000-4000-8000-000000000002',
  [CASHIER]: '10000000-0000-4000-8000-000000000003', [STRANGER]: '10000000-0000-4000-8000-000000000004',
  [ADMIN]: '10000000-0000-4000-8000-000000000005',
}
export const ADA = 'c0000000-0000-4000-8000-000000000001'
export const BAYO = 'c0000000-0000-4000-8000-000000000002'
export const FOREIGN = 'c0000000-0000-4000-8000-000000000009' // a patient of the other business
export const LEGACY = 'd0000000-0000-4000-8000-000000000001' // a consultation saved before the migration
export const DRAFT = 'e0000000-0000-4000-8000-000000000001'
export const ADR_REPORT = 'ad000000-0000-4000-8000-000000000001' // an ADR report of the pharmacy
export const FOREIGN_ADR_REPORT = 'ad000000-0000-4000-8000-000000000009' // one of the other business
export const DRAFT2 = 'e0000000-0000-4000-8000-000000000002'
export const SALE = 'f0000000-0000-4000-8000-000000000001'
export const FOREIGN_SALE = 'f0000000-0000-4000-8000-000000000009'


export const json = (v) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`
export const COMPLETE = {
  type_of_consultation: { selected: ['new_symptom_otc'] },
  client_info: { blood_group: 'O+' },
  medical_history: { selected: ['Asthma'], other: '', surgical: 'Appendectomy 2019' },
  allergies: { none_on_file: false, drug_allergies: 'Penicillin: rash', food_allergies: '', other_allergies: '' },
  consent: { agreed: true },
  pharmacist: { name: 'Amina Bello', license: 'PCN/1234' },
}
export const save = (id, client, data, base, extra = {}) => `select save_consultation_draft('${id}', '${extra.business || BIZ}', '${client}',
  ${extra.date ? `'${extra.date}'` : 'null'}, 'pharmacy', ${extra.provider ? `'${extra.provider}'` : `'Amina Bello'`}, '[]'::jsonb,
  ${json(data)}, ${base === null ? 'null' : base}) r`
export const sign = (id, revision, sale = null) => `select sign_consultation_form('${id}', ${revision}, ${sale ? `'${sale}'` : 'null'}) r`

// A fresh database with the live shapes, then the given migrations in order. Returns { db, scenario, as, fails }.
export async function startDatabase(migrations = []) {
  const db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub','')::uuid $$;
    create function auth.email() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'email' $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on all functions in schema auth to anon, authenticated, service_role;
    create table businesses (id uuid primary key, name text, email text, owner_name text, parent_business_id uuid, branch_depth_limit integer default 3, is_platform_admin boolean default false);
    create table staff (id uuid primary key default gen_random_uuid(), business_id uuid, full_name text, email text, role text, status text default 'active', auth_user_id uuid, created_at timestamp default now());
    create table roles (id uuid primary key default gen_random_uuid(), business_id uuid, name text, permissions jsonb default '{}');
    insert into businesses (id, name, email, owner_name) values ('${BIZ}', 'Pharm', '${OWNER}', 'Pharm. Kemi Ade'), ('${OTHER}', 'Other', '${STRANGER}', 'Other Owner');
    insert into businesses (id, name, email, is_platform_admin) values ('a0000000-0000-4000-8000-0000000000ad', 'CareHub', '${ADMIN}', true);
    insert into staff (business_id, full_name, email, role, auth_user_id) values
      ('${BIZ}', 'Amina Bello', '${PHARMACIST}', 'Pharmacist', '${UID[PHARMACIST]}'), ('${BIZ}', 'Bisi', '${CASHIER}', 'Cashier', '${UID[CASHIER]}');
    insert into roles (business_id, name, permissions) values ('${BIZ}', 'Pharmacist', '{}'), ('${BIZ}', 'Cashier', '{}');

    CREATE OR REPLACE FUNCTION public.current_business_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
      WITH RECURSIVE visible AS (
        SELECT b.id, b.parent_business_id, b.branch_depth_limit, 0 AS depth FROM businesses b WHERE lower(b.email) = lower(auth.email())
        UNION ALL
        SELECT child.id, child.parent_business_id, child.branch_depth_limit, visible.depth + 1
        FROM businesses child INNER JOIN visible ON child.parent_business_id = visible.id WHERE visible.depth < visible.branch_depth_limit
      )
      SELECT id FROM visible
      UNION
      SELECT b.id FROM businesses b INNER JOIN staff s ON s.business_id = b.id WHERE lower(s.email) = lower(auth.email()) AND s.status = 'active'
    $function$;
    CREATE OR REPLACE FUNCTION public.is_business_owner(bid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
      WITH RECURSIVE ancestry AS (
        SELECT b.id, b.parent_business_id, b.email, 0 AS depth FROM public.businesses b WHERE b.id = bid
        UNION ALL
        SELECT p.id, p.parent_business_id, p.email, a.depth + 1 FROM public.businesses p JOIN ancestry a ON p.id = a.parent_business_id WHERE a.depth < 10
      )
      SELECT auth.uid() IS NOT NULL
         AND bid IN (SELECT public.current_business_ids())
         AND (
           EXISTS (SELECT 1 FROM ancestry a WHERE lower(a.email) = lower(auth.email()))
           OR EXISTS (SELECT 1 FROM public.staff s WHERE s.business_id = bid AND s.status = 'active' AND s.role = 'Owner' AND lower(s.email) = lower(auth.email()))
         )
    $function$;
    REVOKE ALL ON FUNCTION public.is_business_owner(uuid) FROM PUBLIC, anon, authenticated;
    CREATE OR REPLACE FUNCTION public.is_platform_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
      SELECT COALESCE((SELECT is_platform_admin FROM businesses WHERE lower(email) = lower(auth.email())), false)
    $function$;
    CREATE OR REPLACE FUNCTION public.can_delete_clients(p_business_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
      select auth.uid() is not null and (
        public.is_business_owner(p_business_id)
        or exists (
          select 1 from public.staff s
            join public.roles r on r.business_id = s.business_id and r.name = s.role
           where s.business_id = p_business_id and s.status = 'active'
             and lower(s.email) = lower(auth.email())
             and coalesce((r.permissions ->> 'canDelete')::boolean, false)))
    $function$;
    REVOKE ALL ON FUNCTION public.can_delete_clients(uuid) FROM PUBLIC, anon, authenticated;

    -- Live clients (2026-12-11): FOR ALL tenant policy, every privilege to the API roles.
    create table clients (id uuid primary key default gen_random_uuid(), business_id uuid, full_name text not null, phone text, email text, address text,
      date_of_birth text, gender text, notes text, total_spend numeric default 0, visit_count integer default 0, created_at timestamp default now(),
      global_client_id uuid references clients(id) on delete set null, merged_into_client_id uuid);
    alter table clients enable row level security;
    create policy "clients of own business" on clients for all using ((business_id in (select current_business_ids())) or is_platform_admin());
    insert into clients (id, business_id, full_name, phone) values
      ('${ADA}', '${BIZ}', 'Ada Obi', '0801'), ('${BAYO}', '${BIZ}', 'Bayo', '0802'), ('${FOREIGN}', '${OTHER}', 'Other patient', '0809');

    create table audit_log (id uuid primary key default gen_random_uuid(), actor_id uuid, actor_type text default 'staff', branch_id uuid, action text,
      target_type text, target_id uuid, metadata jsonb default '{}', created_at timestamptz default now());
    alter table audit_log enable row level security;
    create table sales (id uuid primary key default gen_random_uuid(), business_id uuid, txn_no text, client_id uuid references clients(id), dispense_ref text);
    insert into sales (id, business_id, client_id) values ('${SALE}', '${BIZ}', '${ADA}'), ('${FOREIGN_SALE}', '${OTHER}', '${FOREIGN}');
    create table appointments (id uuid primary key default gen_random_uuid(), client_id uuid references clients(id));
    create table debts (id uuid primary key default gen_random_uuid(), client_id uuid references clients(id) on delete set null);
    create table customer_requests (id uuid primary key default gen_random_uuid(), client_id uuid references clients(id) on delete set null);
    create table skincare_consultations (id uuid primary key default gen_random_uuid(), client_id uuid references clients(id));
    create table client_visits (id uuid primary key default gen_random_uuid(), global_client_id uuid references clients(id) on delete cascade);
    create table encounters (id uuid primary key default gen_random_uuid(), client_id uuid references clients(id));
    create table deleted_clients (id uuid primary key default gen_random_uuid(), deletion_id uuid, business_id uuid, client_id uuid, client_name text,
      client jsonb, deleted_by uuid, deleted_by_name text, deleted_at timestamptz default now(), restored_at timestamptz, restored_by uuid);

    -- Live consultation_forms (2026-12-11).
    create table consultation_forms (
      id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id), client_id uuid not null references clients(id),
      client_name text not null default '', consultation_date date not null default current_date, consultation_type text not null default 'skincare',
      provider_name text not null default '', recommended_products jsonb not null default '[]', sale_id uuid, data jsonb not null default '{}',
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    alter table consultation_forms enable row level security;
    create policy "consultation forms of own business" on consultation_forms for all
      using (business_id in (select current_business_ids()) or is_platform_admin())
      with check (business_id in (select current_business_ids()) or is_platform_admin());
    insert into consultation_forms (id, business_id, client_id, client_name, consultation_type, provider_name, created_at)
      values ('${LEGACY}', '${BIZ}', '${ADA}', 'Ada Obi', 'pharmacy', 'Old Pharmacist', '2026-11-01 10:00+00');

    -- Live adr_reports (2026-12-13), the columns A4.1 reads: a report belongs to a business.
    create table adr_reports (report_id uuid primary key default gen_random_uuid(), business_id uuid, report_number text);
    insert into adr_reports (report_id, business_id, report_number) values ('${ADR_REPORT}', '${BIZ}', 'ADR-0001'), ('${FOREIGN_ADR_REPORT}', '${OTHER}', 'ADR-0009');

    grant all on clients, consultation_forms, sales, audit_log to anon, authenticated, service_role;
  `)
  for (const m of migrations) await db.exec(m)

  // Runs the statements as the user (or anon) inside a transaction that is rolled back, then the checks as the table
  // owner. Returns the rows, or the first error's message.
  async function scenario(email, sql, checks = []) {
    await db.exec('begin')
    try {
      if (email) await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: UID[email], email, role: 'authenticated' })])
      await db.exec(`set local role ${email ? 'authenticated' : 'anon'}`)
      const out = []
      for (const s of [].concat(sql)) out.push((await db.query(s)).rows)
      await db.exec('reset role')
      const seen = []
      for (const c of checks) seen.push((await db.query(c)).rows)
      return { out, seen }
    } catch (e) {
      return { error: e.message }
    } finally {
      await db.exec('rollback')
    }
  }
  // The same, committed: for multi-step flows.
  async function as(email, sql) {
    await db.query('select set_config($1,$2,false)', ['request.jwt.claims', email ? JSON.stringify({ sub: UID[email], email, role: 'authenticated' }) : ''])
    await db.exec(`set role ${email ? 'authenticated' : 'anon'}`)
    try {
      return (await db.query(sql)).rows
    } finally {
      await db.exec('reset role')
    }
  }
  async function fails(email, sql) {
    try {
      await as(email, sql)
    } catch (e) {
      return e.message
    }
    throw new Error('expected a refusal: ' + sql)
  }

  return { db, scenario, as, fails }
}
