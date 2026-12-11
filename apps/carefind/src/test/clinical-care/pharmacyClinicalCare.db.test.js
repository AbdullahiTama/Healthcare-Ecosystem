// @vitest-environment node
// carehub_20270307_pharmacy_clinical_care on PGlite, with the live shapes read 2026-12-11: consultation_forms (one
// FOR ALL tenant policy, no triggers, every privilege to anon and authenticated), clients (FOR ALL tenant policy,
// merged_into_client_id), businesses (owner_name), staff, roles, sales, audit_log, deleted_clients, the live
// current_business_ids(), is_business_owner(), is_platform_admin(), can_delete_clients() and delete_clients().
//
// What it proves: consultations are saved as server-side drafts private to their author, a stale save never
// overwrites newer work, a replayed save is harmless, signing needs the required fields and stamps the signer from
// the account, a signed consultation cannot be changed or deleted by anyone through the API, amendments are kept
// append-only, each patient gets one profile with a readable Patient ID, and a patient with a profile is kept by
// delete_clients.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const MIGRATION = readFileSync(fileURLToPath(new URL('../../../../../supabase/migrations/carehub_20270307_pharmacy_clinical_care.sql', import.meta.url)), 'utf8')

const BIZ = 'a0000000-0000-4000-8000-000000000001'
const OTHER = 'b0000000-0000-4000-8000-000000000001'
const OWNER = 'owner@pharm.ng', PHARMACIST = 'amina@pharm.ng', CASHIER = 'bisi@pharm.ng', STRANGER = 'owner@other.ng', ADMIN = 'admin@carehub.ng'
const UID = {
  [OWNER]: '10000000-0000-4000-8000-000000000001', [PHARMACIST]: '10000000-0000-4000-8000-000000000002',
  [CASHIER]: '10000000-0000-4000-8000-000000000003', [STRANGER]: '10000000-0000-4000-8000-000000000004',
  [ADMIN]: '10000000-0000-4000-8000-000000000005',
}
const ADA = 'c0000000-0000-4000-8000-000000000001'
const BAYO = 'c0000000-0000-4000-8000-000000000002'
const FOREIGN = 'c0000000-0000-4000-8000-000000000009' // a patient of the other business
const LEGACY = 'd0000000-0000-4000-8000-000000000001' // a consultation saved before the migration
const DRAFT = 'e0000000-0000-4000-8000-000000000001'
const DRAFT2 = 'e0000000-0000-4000-8000-000000000002'
const SALE = 'f0000000-0000-4000-8000-000000000001'
const FOREIGN_SALE = 'f0000000-0000-4000-8000-000000000009'

let db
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

const json = (v) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`
const COMPLETE = {
  type_of_consultation: { selected: ['new_symptom_otc'] },
  client_info: { blood_group: 'O+' },
  medical_history: { selected: ['Asthma'], other: '', surgical: 'Appendectomy 2019' },
  allergies: { none_on_file: false, drug_allergies: 'Penicillin: rash', food_allergies: '', other_allergies: '' },
  consent: { agreed: true },
  pharmacist: { name: 'Amina Bello', license: 'PCN/1234' },
}
const save = (id, client, data, base, extra = {}) => `select save_consultation_draft('${id}', '${extra.business || BIZ}', '${client}',
  ${extra.date ? `'${extra.date}'` : 'null'}, 'pharmacy', ${extra.provider ? `'${extra.provider}'` : `'Amina Bello'`}, '[]'::jsonb,
  ${json(data)}, ${base === null ? 'null' : base}) r`
const sign = (id, revision, sale = null) => `select sign_consultation_form('${id}', ${revision}, ${sale ? `'${sale}'` : 'null'}) r`

beforeEach(async () => {
  db = new PGlite()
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

    grant all on clients, consultation_forms, sales, audit_log to anon, authenticated, service_role;
  `)
  await db.exec(MIGRATION)
})

describe('existing consultations', () => {
  it('become signed records, stamped from what was saved, and stay readable by members', async () => {
    const r = await scenario(CASHIER, `select status, revision, signed_at, signed_by_name, signed_by_user_id from consultation_forms where id = '${LEGACY}'`)
    expect(r.out[0]).toEqual([{ status: 'signed', revision: 1, signed_at: new Date('2026-11-01T10:00:00Z'), signed_by_name: 'Old Pharmacist', signed_by_user_id: null }])
  })

  it('can no longer be changed or deleted through the API, even by the owner', async () => {
    expect((await scenario(OWNER, `update consultation_forms set provider_name = 'x' where id = '${LEGACY}' returning id`)).out[0]).toEqual([])
    expect((await scenario(OWNER, `delete from consultation_forms where id = '${LEGACY}' returning id`)).out[0]).toEqual([])
    const r = await scenario(OWNER, [], [`select provider_name from consultation_forms where id = '${LEGACY}'`])
    expect(r.seen[0]).toEqual([{ provider_name: 'Old Pharmacist' }])
  })

  it('a plain insert without a status (the skincare form) is still a completed form, signed by the account', async () => {
    const r = await scenario(PHARMACIST,
      `insert into consultation_forms (business_id, client_id, client_name, consultation_type, created_by_name, signed_by_name)
       values ('${BIZ}', '${BAYO}', 'Bayo', 'skincare', 'Forged', 'Forged') returning status, created_by_name, signed_by_name, signed_by_user_id, signed_at is not null as stamped`)
    expect(r.out[0]).toEqual([{ status: 'signed', created_by_name: 'Amina Bello', signed_by_name: 'Amina Bello', signed_by_user_id: UID[PHARMACIST], stamped: true }])
  })

  it('refuses a consultation for a patient of another business', async () => {
    const r = await scenario(PHARMACIST, `insert into consultation_forms (business_id, client_id) values ('${BIZ}', '${FOREIGN}')`)
    expect(r.error).toMatch(/CONSULT_CLIENT/)
  })
})

describe('drafts', () => {
  it('are created with the id the app chose and saved progressively, revision by revision', async () => {
    expect((await as(PHARMACIST, save(DRAFT, ADA, { step: 1 }, 0)))[0].r).toMatchObject({ id: DRAFT, revision: 1, status: 'draft', created: true })
    expect((await as(PHARMACIST, save(DRAFT, ADA, { step: 2 }, 1)))[0].r).toMatchObject({ revision: 2, created: false })
    const row = (await db.query(`select status, data, client_name, created_by_user_id, created_by_name from consultation_forms where id = '${DRAFT}'`)).rows[0]
    expect(row).toEqual({ status: 'draft', data: { step: 2 }, client_name: 'Ada Obi', created_by_user_id: UID[PHARMACIST], created_by_name: 'Amina Bello' })
  })

  it('are private to their author: other staff and the owner neither see nor overwrite them', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, { mine: true }, 0))
    expect(await as(CASHIER, `select id from consultation_forms where id = '${DRAFT}'`)).toEqual([])
    expect(await as(OWNER, `select id from consultation_forms where id = '${DRAFT}'`)).toEqual([])
    expect(await fails(CASHIER, save(DRAFT, ADA, { theirs: true }, null))).toMatch(/CONSULT_NOT_FOUND/)
    expect(await as(CASHIER, `update consultation_forms set data = '{}' where id = '${DRAFT}' returning id`)).toEqual([])
    expect(await as(OWNER, `delete from consultation_forms where id = '${DRAFT}' returning id`)).toEqual([])
    expect((await db.query(`select data from consultation_forms where id = '${DRAFT}'`)).rows[0].data).toEqual({ mine: true })
  })

  it('a stale save is refused as a conflict and never overwrites newer work', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, { v: 1 }, 0))
    await as(PHARMACIST, save(DRAFT, ADA, { v: 2, from: 'tablet' }, 1))
    expect(await fails(PHARMACIST, save(DRAFT, ADA, { v: 2, from: 'phone' }, 1))).toMatch(/DRAFT_CONFLICT.*revision 2/)
    expect((await db.query(`select data from consultation_forms where id = '${DRAFT}'`)).rows[0].data).toEqual({ v: 2, from: 'tablet' })
  })

  it('a replayed save whose first answer was lost is answered as success, not a conflict', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, { v: 1 }, 0))
    await as(PHARMACIST, save(DRAFT, ADA, { v: 2 }, 1))
    expect((await as(PHARMACIST, save(DRAFT, ADA, { v: 2 }, 1)))[0].r).toMatchObject({ revision: 2 })
    // and a replay of the very first save (base 0) after it landed
    expect((await as(PHARMACIST, save(DRAFT2, BAYO, { first: true }, 0)))[0].r).toMatchObject({ revision: 1, created: true })
    expect((await as(PHARMACIST, save(DRAFT2, BAYO, { first: true }, 0)))[0].r).toMatchObject({ revision: 1, created: false })
  })

  it('"keep mine" (no base revision) overwrites deliberately', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, { v: 1 }, 0))
    await as(PHARMACIST, save(DRAFT, ADA, { v: 2 }, 1))
    expect((await as(PHARMACIST, save(DRAFT, ADA, { v: 'mine' }, null)))[0].r).toMatchObject({ revision: 3 })
  })

  it('refuse a patient of another business, a missing patient, a bad shape and anon', async () => {
    expect(await fails(PHARMACIST, save(DRAFT, FOREIGN, {}, 0))).toMatch(/CONSULT_CLIENT/)
    expect(await fails(STRANGER, save(DRAFT, ADA, {}, 0))).toMatch(/CONSULT_CLIENT/)
    expect(await fails(PHARMACIST, `select save_consultation_draft('${DRAFT}', '${BIZ}', '${ADA}', null, 'pharmacy', '', '[]', '[]'::jsonb, 0)`)).toMatch(/CONSULT_INVALID/)
    expect(await fails(null, save(DRAFT, ADA, {}, 0))).toMatch(/permission denied/)
  })

  it('refuse a draft id that belongs to another business or another author', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, { mine: true }, 0))
    expect(await fails(STRANGER, save(DRAFT, FOREIGN, {}, 0, { business: OTHER }))).toMatch(/CONSULT_NOT_FOUND/)
    expect(await fails(OWNER, save(DRAFT, ADA, {}, 0))).toMatch(/CONSULT_NOT_FOUND/)
  })

  it('cannot be marked signed, stamped or moved to another business by a direct update', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    expect(await fails(PHARMACIST, `update consultation_forms set status = 'signed' where id = '${DRAFT}'`)).toMatch(/CONSULT_SIGN_PATH/)
    expect(await fails(PHARMACIST, `update consultation_forms set signed_by_name = 'Dr X' where id = '${DRAFT}'`)).toMatch(/CONSULT_SIGN_PATH/)
    expect(await fails(PHARMACIST, `update consultation_forms set created_by_name = 'Someone' where id = '${DRAFT}'`)).toMatch(/CONSULT_FIXED/)
    expect(await fails(PHARMACIST, `update consultation_forms set client_id = '${FOREIGN}' where id = '${DRAFT}'`)).toMatch(/CONSULT_CLIENT/)
  })

  it('can be discarded by their author only', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, { v: 1 }, 0))
    expect(await as(CASHIER, `delete from consultation_forms where id = '${DRAFT}' returning id`)).toEqual([])
    expect(await as(PHARMACIST, `delete from consultation_forms where id = '${DRAFT}' returning id`)).toEqual([{ id: DRAFT }])
  })

  it('cannot be saved over once signed', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    await as(PHARMACIST, sign(DRAFT, 1))
    expect(await fails(PHARMACIST, save(DRAFT, ADA, { v: 'late' }, 2))).toMatch(/CONSULT_SIGNED/)
  })

  it('refuse more than 2 MB', async () => {
    const big = { notes: 'x'.repeat(2100000) }
    expect(await fails(PHARMACIST, save(DRAFT, ADA, big, 0))).toMatch(/CONSULT_TOO_LARGE/)
  })
})

describe('signing', () => {
  it('lists what is missing', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, { type_of_consultation: { selected: [] } }, 0))
    expect(await fails(PHARMACIST, sign(DRAFT, 1))).toMatch(/CONSULT_INCOMPLETE: type of consultation, pharmacist name, licence number, patient consent/)
  })

  it('needs the revision on screen: what is signed is what was seen', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    await as(PHARMACIST, save(DRAFT, ADA, { ...COMPLETE, extra: 1 }, 1))
    expect(await fails(PHARMACIST, sign(DRAFT, 1))).toMatch(/DRAFT_CONFLICT/)
  })

  it('stamps the signer from the account, links the sale, creates the profile and writes the audit trail', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    const r = (await as(PHARMACIST, sign(DRAFT, 1, SALE)))[0].r
    expect(r).toMatchObject({ status: 'signed', revision: 2, signed_by_name: 'Amina Bello', sale_id: SALE, patient_no: 'PT-00001' })
    const row = (await db.query(`select status, signed_by_user_id, sale_id from consultation_forms where id = '${DRAFT}'`)).rows[0]
    expect(row).toEqual({ status: 'signed', signed_by_user_id: UID[PHARMACIST], sale_id: SALE })
    const profile = (await db.query(`select patient_no, blood_group, medical_conditions, surgical_history, drug_allergies, no_known_allergies from pharmacy_patient_profiles where client_id = '${ADA}'`)).rows[0]
    expect(profile).toEqual({ patient_no: 'PT-00001', blood_group: 'O+', medical_conditions: ['Asthma'], surgical_history: 'Appendectomy 2019', drug_allergies: 'Penicillin: rash', no_known_allergies: false })
    const audit = (await db.query(`select action, actor_id, actor_type, target_id from audit_log`)).rows
    expect(audit).toEqual([{ action: 'consultation.signed', actor_id: UID[PHARMACIST], actor_type: 'staff', target_id: DRAFT }])
    // now every member can read it
    expect(await as(CASHIER, `select id from consultation_forms where id = '${DRAFT}'`)).toEqual([{ id: DRAFT }])
  })

  it('the owner (no staff row) is stamped with the owner name', async () => {
    await as(OWNER, save(DRAFT, ADA, COMPLETE, 0))
    expect((await as(OWNER, sign(DRAFT, 1)))[0].r).toMatchObject({ signed_by_name: 'Pharm. Kemi Ade' })
  })

  it('refuses another member signing my draft, a sale of another business, and a second signature', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    expect(await fails(CASHIER, sign(DRAFT, 1))).toMatch(/CONSULT_NOT_FOUND/)
    expect(await fails(STRANGER, sign(DRAFT, 1))).toMatch(/CONSULT_NOT_FOUND/)
    expect(await fails(PHARMACIST, sign(DRAFT, 1, FOREIGN_SALE))).toMatch(/CONSULT_SALE/)
    await as(PHARMACIST, sign(DRAFT, 1))
    expect(await fails(PHARMACIST, sign(DRAFT, 2))).toMatch(/CONSULT_SIGNED/)
  })

  it('makes the consultation fixed for everyone through the API', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    await as(PHARMACIST, sign(DRAFT, 1))
    expect(await as(PHARMACIST, `update consultation_forms set data = '{}' where id = '${DRAFT}' returning id`)).toEqual([])
    expect(await as(PHARMACIST, `delete from consultation_forms where id = '${DRAFT}' returning id`)).toEqual([])
    expect(await as(OWNER, `update consultation_forms set provider_name = 'x' where id = '${DRAFT}' returning id`)).toEqual([])
    expect((await db.query(`select data->'pharmacist'->>'name' n from consultation_forms where id = '${DRAFT}'`)).rows[0].n).toBe('Amina Bello')
  })

  it('a later consultation updates the baseline it filled in, and never erases a recorded allergy', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    await as(PHARMACIST, sign(DRAFT, 1))
    const later = { ...COMPLETE, client_info: { blood_group: '' }, medical_history: { selected: [] }, allergies: { none_on_file: true } }
    await as(PHARMACIST, save(DRAFT2, ADA, later, 0))
    await as(PHARMACIST, sign(DRAFT2, 1))
    const profile = (await db.query(`select patient_no, blood_group, medical_conditions, drug_allergies, no_known_allergies from pharmacy_patient_profiles where client_id = '${ADA}'`)).rows[0]
    expect(profile).toEqual({ patient_no: 'PT-00001', blood_group: 'O+', medical_conditions: ['Asthma'], drug_allergies: 'Penicillin: rash', no_known_allergies: false })
  })

  it('"no known allergies" is recorded when nothing is on file', async () => {
    await as(PHARMACIST, save(DRAFT, BAYO, { ...COMPLETE, allergies: { none_on_file: true, drug_allergies: 'stale text' } }, 0))
    await as(PHARMACIST, sign(DRAFT, 1))
    const profile = (await db.query(`select no_known_allergies, drug_allergies from pharmacy_patient_profiles where client_id = '${BAYO}'`)).rows[0]
    expect(profile).toEqual({ no_known_allergies: true, drug_allergies: '' })
  })
})

describe('amendments', () => {
  beforeEach(async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    await as(PHARMACIST, sign(DRAFT, 1))
  })

  it('a correction needs a reason; an addendum does not; both are kept with author and audited', async () => {
    expect(await fails(CASHIER, `select amend_consultation_form('${DRAFT}', 'correction', 'Dose was 500mg', '')`)).toMatch(/CONSULT_REASON/)
    await as(CASHIER, `select amend_consultation_form('${DRAFT}', 'correction', 'Dose was 500mg', 'Typo in dose')`)
    await as(OWNER, `select amend_consultation_form('${DRAFT}', 'addendum', 'Patient called back: better', '')`)
    const rows = await as(PHARMACIST, `select kind, body, reason, author_name, author_user_id from consultation_form_amendments order by created_at, kind desc`)
    expect(rows).toEqual([
      { kind: 'correction', body: 'Dose was 500mg', reason: 'Typo in dose', author_name: 'Bisi', author_user_id: UID[CASHIER] },
      { kind: 'addendum', body: 'Patient called back: better', reason: '', author_name: 'Pharm. Kemi Ade', author_user_id: UID[OWNER] },
    ])
    const audit = (await db.query(`select action from audit_log where action = 'consultation.amended'`)).rows
    expect(audit).toHaveLength(2)
  })

  it('are append-only for everyone, the table owner included', async () => {
    await as(PHARMACIST, `select amend_consultation_form('${DRAFT}', 'addendum', 'Note', '')`)
    expect(await fails(PHARMACIST, `update consultation_form_amendments set body = 'changed'`)).toMatch(/permission denied/)
    expect(await fails(PHARMACIST, `insert into consultation_form_amendments (consultation_id, business_id, kind, body) values ('${DRAFT}', '${BIZ}', 'addendum', 'x')`)).toMatch(/permission denied/)
    await expect(db.query(`update consultation_form_amendments set body = 'changed'`)).rejects.toThrow(/AMENDMENT_FIXED/)
    await expect(db.query(`delete from consultation_form_amendments`)).rejects.toThrow(/AMENDMENT_FIXED/)
  })

  it('refuse a draft, another business, a bad kind and anon', async () => {
    await as(PHARMACIST, save(DRAFT2, BAYO, { v: 1 }, 0))
    expect(await fails(PHARMACIST, `select amend_consultation_form('${DRAFT2}', 'addendum', 'x', '')`)).toMatch(/CONSULT_NOT_SIGNED/)
    expect(await fails(STRANGER, `select amend_consultation_form('${DRAFT}', 'addendum', 'x', '')`)).toMatch(/CONSULT_NOT_FOUND/)
    expect(await fails(PHARMACIST, `select amend_consultation_form('${DRAFT}', 'rewrite', 'x', 'y')`)).toMatch(/CONSULT_INVALID/)
    expect(await fails(null, `select amend_consultation_form('${DRAFT}', 'addendum', 'x', '')`)).toMatch(/permission denied/)
    expect(await as(STRANGER, `select id from consultation_form_amendments`)).toEqual([])
  })
})

describe('patient profiles', () => {
  it('give each patient one Patient ID, numbered per business and never reassigned', async () => {
    const a = (await as(CASHIER, `select ensure_pharmacy_patient_profile('${ADA}') p`))[0].p
    const again = (await as(PHARMACIST, `select ensure_pharmacy_patient_profile('${ADA}') p`))[0].p
    const b = (await as(PHARMACIST, `select ensure_pharmacy_patient_profile('${BAYO}') p`))[0].p
    const other = (await as(STRANGER, `select ensure_pharmacy_patient_profile('${FOREIGN}') p`))[0].p
    expect([a.patient_no, again.patient_no, b.patient_no, other.patient_no]).toEqual(['PT-00001', 'PT-00001', 'PT-00002', 'PT-00001'])
    expect(await fails(STRANGER, `select ensure_pharmacy_patient_profile('${ADA}')`)).toMatch(/CONSULT_CLIENT/)
    expect(await as(STRANGER, `select client_id from pharmacy_patient_profiles where client_id = '${ADA}'`)).toEqual([])
  })

  it('update only the baseline fields given, audit field names (not values), and refuse anything else', async () => {
    const p = (await as(PHARMACIST, `select update_pharmacy_patient_profile('${ADA}', ${json({ blood_group: 'A+', medical_conditions: ['Diabetes', ' '], notes: 'Lives alone' })}) p`))[0].p
    expect(p).toMatchObject({ patient_no: 'PT-00001', blood_group: 'A+', medical_conditions: ['Diabetes'], notes: 'Lives alone', updated_by_name: 'Amina Bello' })
    expect((await db.query(`select metadata from audit_log where action = 'patient_profile.updated'`)).rows).toEqual([{ metadata: { fields: ['blood_group', 'medical_conditions', 'notes'] } }])
    expect(await fails(PHARMACIST, `select update_pharmacy_patient_profile('${ADA}', ${json({ patient_no: 'PT-99999' })})`)).toMatch(/CONSULT_INVALID/)
    expect(await fails(PHARMACIST, `select update_pharmacy_patient_profile('${ADA}', ${json({ drug_allergies: 'Sulfa', no_known_allergies: true })})`)).toMatch(/no known allergies/)
    expect(await fails(PHARMACIST, `update pharmacy_patient_profiles set blood_group = 'B+'`)).toMatch(/permission denied/)
    expect(await fails(PHARMACIST, `insert into pharmacy_patient_profiles (client_id, business_id, patient_no) values ('${BAYO}', '${BIZ}', 'PT-00009')`)).toMatch(/permission denied/)
  })

  it('are invisible to anon', async () => {
    await as(PHARMACIST, `select ensure_pharmacy_patient_profile('${ADA}')`)
    expect(await fails(null, `select * from pharmacy_patient_profiles`)).toMatch(/permission denied/)
    expect(await fails(null, `select * from consultation_forms`)).toMatch(/permission denied/)
  })

  it('keep the patient when the client list is cleaned up (delete_clients reason "clinical")', async () => {
    await as(PHARMACIST, `select ensure_pharmacy_patient_profile('${BAYO}')`)
    const r = (await as(OWNER, `select delete_clients('${BIZ}', array['${BAYO}']::uuid[]) r`))[0].r
    expect(r).toMatchObject({ deleted: 0, kept: [{ id: BAYO, name: 'Bayo', reasons: ['clinical'] }] })
  })
})

describe('platform admin and grants', () => {
  it('a platform admin reads signed consultations only, and cannot write', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    expect(await as(ADMIN, `select id from consultation_forms order by id`)).toEqual([{ id: LEGACY }])
    expect(await as(ADMIN, `update consultation_forms set provider_name = 'x' returning id`)).toEqual([])
  })

  it('applying the migration twice changes nothing', async () => {
    await as(PHARMACIST, save(DRAFT, ADA, COMPLETE, 0))
    await db.exec(MIGRATION)
    expect((await db.query(`select status, revision from consultation_forms where id = '${DRAFT}'`)).rows[0]).toEqual({ status: 'draft', revision: 1 })
    expect((await db.query(`select count(*)::int n from pg_policies where tablename = 'consultation_forms'`)).rows[0].n).toBe(4)
  })
})
