// @vitest-environment node
// carehub_20270305_demand_edit_delete on PGlite, with the live shapes of out_of_stock, customer_requests, requisitions
// and requisition_items (read 2026-12-07: one FOR ALL tenant policy each, no triggers, out_of_stock's status default
// 'pending'), the live create_requisition (carehub_20260814) and member_can_delete (carehub_20270112),
// current_business_ids(), is_business_owner(), is_platform_admin(). Open records can be edited by members and deleted by
// the owner or a delete role, with an audit entry; fulfilled and sent records are kept as history.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const read = (name) => readFileSync(fileURLToPath(new URL('../../../../../supabase/migrations/' + name, import.meta.url)), 'utf8')
const CREATE_REQUISITION = read('carehub_20260814_requisition_preserve_requester.sql')
const MIGRATION = read('carehub_20270305_demand_edit_delete.sql')

const BIZ = 'a0000000-0000-4000-8000-000000000001'
const OTHER = 'b0000000-0000-4000-8000-000000000001'
const OWNER = 'owner@pharm.ng', MANAGER = 'manager@pharm.ng', CASHIER = 'cashier@pharm.ng', STRANGER = 'owner@other.ng'
const UID = { [OWNER]: '10000000-0000-4000-8000-000000000001', [MANAGER]: '10000000-0000-4000-8000-000000000002', [CASHIER]: '10000000-0000-4000-8000-000000000003', [STRANGER]: '10000000-0000-4000-8000-000000000004' }
const id = (prefix, n) => prefix + '0000000-0000-4000-8000-00000000000' + n
const O = (n) => id('0', n) // out_of_stock
const C = (n) => id('c', n) // customer_requests
const R = (n) => id('e', n) // requisitions
const PRODUCT = 'f0000000-0000-4000-8000-000000000001'
const CLIENT = 'f0000000-0000-4000-8000-000000000002'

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
const del = (kind, rid) => `select delete_demand_record('${kind}', '${rid}') r`
const lines = (items) => `'${JSON.stringify(items)}'::jsonb`

beforeEach(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub','')::uuid $$;
    create function auth.email() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'email' $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on all functions in schema auth to anon, authenticated, service_role;
    create table businesses (id uuid primary key, name text, email text, parent_business_id uuid, branch_depth_limit integer default 3, is_platform_admin boolean default false);
    create table staff (id uuid primary key default gen_random_uuid(), business_id uuid, full_name text, email text, role text, status text default 'active', auth_user_id uuid);
    create table roles (id uuid primary key default gen_random_uuid(), business_id uuid, name text, permissions jsonb default '{}');
    insert into businesses (id, name, email) values ('${BIZ}', 'Pharm', '${OWNER}'), ('${OTHER}', 'Other', '${STRANGER}');
    insert into staff (business_id, full_name, email, role, auth_user_id) values
      ('${BIZ}', 'Musa', '${MANAGER}', 'Manager', '${UID[MANAGER]}'), ('${BIZ}', 'Bisi', '${CASHIER}', 'Cashier', '${UID[CASHIER]}');
    insert into roles (business_id, name, permissions) values ('${BIZ}', 'Manager', '{"canDelete": true}'), ('${BIZ}', 'Cashier', '{}');
    grant select on staff to authenticated; -- create_requisition reads the requester's name as the caller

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
    CREATE OR REPLACE FUNCTION public.member_can_delete(p_business_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
      select auth.uid() is not null and (
        public.is_business_owner(p_business_id)
        or exists (
          select 1 from public.staff s
            join public.roles r on r.business_id = s.business_id and r.name = s.role
           where s.business_id = p_business_id and s.status = 'active'
             and lower(s.email) = lower(auth.email())
             and coalesce((r.permissions ->> 'canDelete')::boolean, false)))
    $function$;
    REVOKE ALL ON FUNCTION public.member_can_delete(uuid) FROM PUBLIC, anon, authenticated;

    create table products (id uuid primary key, business_id uuid, name text);
    create table clients (id uuid primary key, business_id uuid, full_name text);
    insert into products values ('${PRODUCT}', '${BIZ}', 'Amoxil 500mg');
    insert into clients values ('${CLIENT}', '${BIZ}', 'Ada');

    -- Live shapes, 2026-12-07.
    create table out_of_stock (id uuid primary key default gen_random_uuid(), business_id uuid not null, product_name text not null,
      quantity_needed text, note text, status text not null default 'pending', added_by text, created_at timestamptz default now(),
      resolved_at timestamptz, target_price numeric, supplier_notes text, product_id uuid references products(id) on delete set null,
      notes text, created_by text, fulfilled_at timestamptz);
    create table customer_requests (id uuid primary key default gen_random_uuid(), business_id uuid not null,
      client_id uuid references clients(id) on delete set null, client_name text, phone text, product_name text not null,
      quantity text, notes text, status text not null default 'open', created_at timestamptz not null default now());
    create table requisitions (id uuid primary key default gen_random_uuid(), business_id uuid not null, ref text, supplier_name text,
      supplier_contact text, note text, status text not null default 'draft', created_by text, created_at timestamptz default now());
    create table requisition_items (id uuid primary key default gen_random_uuid(), requisition_id uuid not null references requisitions(id) on delete cascade,
      product_name text not null, quantity text, unit text, note text, created_at timestamptz default now(), cost numeric default 0);

    alter table out_of_stock enable row level security;
    create policy "out_of_stock of own business" on out_of_stock for all
      using ((business_id in (select current_business_ids())) or is_platform_admin()) with check ((business_id in (select current_business_ids())) or is_platform_admin());
    alter table customer_requests enable row level security;
    create policy "customer_requests of own business" on customer_requests for all
      using ((business_id in (select current_business_ids())) or is_platform_admin()) with check ((business_id in (select current_business_ids())) or is_platform_admin());
    alter table requisitions enable row level security;
    create policy "requisitions of own business" on requisitions for all
      using ((business_id in (select current_business_ids())) or is_platform_admin()) with check ((business_id in (select current_business_ids())) or is_platform_admin());
    alter table requisition_items enable row level security;
    create policy "requisition_items via parent requisitions" on requisition_items for all
      using (is_platform_admin() or requisition_id in (select requisitions.id from requisitions where requisitions.business_id in (select current_business_ids())))
      with check (is_platform_admin() or requisition_id in (select requisitions.id from requisitions where requisitions.business_id in (select current_business_ids())));
    grant all on out_of_stock, customer_requests, requisitions, requisition_items, products, clients to anon, authenticated, service_role;

    create table audit_log (id uuid primary key default gen_random_uuid(), actor_id uuid not null, actor_type text not null default 'staff',
      branch_id uuid not null references businesses(id), action text not null, target_type text, target_id uuid, metadata jsonb default '{}',
      created_at timestamptz not null default now());
    alter table audit_log enable row level security;
    create policy "audit_log tenant visibility" on audit_log for select using (branch_id in (select current_business_ids()) or is_platform_admin());
    grant select on audit_log to authenticated;
  `)
  await db.exec(CREATE_REQUISITION)
  await db.exec(MIGRATION)
  await db.exec(`
    insert into out_of_stock (id, business_id, product_name, quantity_needed, product_id, created_by, status) values
      ('${O(1)}', '${BIZ}', 'Amoxil 500mg', '20 packs', '${PRODUCT}', 'Cashier', 'pending'),
      ('${O(2)}', '${BIZ}', 'Amoxil 500mg', '5 packs', '${PRODUCT}', 'Owner', 'fulfilled'),
      ('${O(9)}', '${OTHER}', 'Zinc', '1', null, 'Owner', 'pending');
    insert into customer_requests (id, business_id, client_id, client_name, product_name, quantity, status) values
      ('${C(1)}', '${BIZ}', '${CLIENT}', 'Ada', 'Vitamin C', '1 pack', 'open'),
      ('${C(2)}', '${BIZ}', '${CLIENT}', 'Ada', 'Zinc', '2', 'fulfilled');
    insert into requisitions (id, business_id, supplier_name, note, status, created_by) values
      ('${R(1)}', '${BIZ}', 'MedSupply', 'urgent', 'draft', 'Musa'),
      ('${R(2)}', '${BIZ}', 'MedSupply', null, 'sent', 'Musa'),
      ('${R(9)}', '${OTHER}', 'Elsewhere', null, 'draft', null);
    insert into requisition_items (requisition_id, product_name, quantity, cost, unit) values
      ('${R(1)}', 'Panadol', '10', 500, 'pack'), ('${R(1)}', 'Brufen', '2', null, 'unit'),
      ('${R(2)}', 'Septrin', '4', 300, 'pack'), ('${R(9)}', 'Other', '1', 1, 'unit');
  `)
})

describe('editing open records', () => {
  it('any member edits an open out-of-stock entry and customer request, and moves them on as before', async () => {
    const r = await scenario(CASHIER, [
      `update out_of_stock set product_name = 'Amoxil 250mg', quantity_needed = '30 packs', target_price = 900, notes = 'fix' where id = '${O(1)}' returning id`,
      `update customer_requests set client_name = 'Ada Obi', phone = '0801', quantity = '3' where id = '${C(1)}' returning id`,
      `update out_of_stock set status = 'fulfilled', fulfilled_at = now() where id = '${O(1)}' returning id`,
      `update customer_requests set status = 'fulfilled' where id = '${C(1)}' returning id`,
    ], [
      `select product_name, quantity_needed, target_price::float8 price, status from out_of_stock where id = '${O(1)}'`,
      `select client_name, phone, quantity, status from customer_requests where id = '${C(1)}'`,
    ])
    expect(r.error).toBeUndefined()
    expect(r.out.map((rows) => rows.length)).toEqual([1, 1, 1, 1])
    expect(r.seen[0]).toEqual([{ product_name: 'Amoxil 250mg', quantity_needed: '30 packs', price: 900, status: 'fulfilled' }])
    expect(r.seen[1]).toEqual([{ client_name: 'Ada Obi', phone: '0801', quantity: '3', status: 'fulfilled' }])
  })

  it('a draft requisition can be marked sent, and then its lines are frozen', async () => {
    const r = await scenario(CASHIER, [
      `update requisitions set status = 'sent' where id = '${R(1)}' returning id`,
    ], [`select status from requisitions where id = '${R(1)}'`])
    expect(r.error).toBeUndefined()
    expect(r.seen[0]).toEqual([{ status: 'sent' }])
    const after = await scenario(CASHIER, [
      `update requisitions set status = 'sent' where id = '${R(1)}'`,
      `delete from requisition_items where requisition_id = '${R(1)}'`,
    ])
    expect(after.error).toMatch(/DEMAND_LOCKED/)
  })

  it('who logged a record, when, and which business it belongs to never change', async () => {
    expect((await scenario(OWNER, `update out_of_stock set created_by = 'Owner' where id = '${O(1)}'`)).error).toMatch(/DEMAND_FIXED: created_by/)
    expect((await scenario(OWNER, `update customer_requests set created_at = now() - interval '1 day' where id = '${C(1)}'`)).error).toMatch(/DEMAND_FIXED: created_at/)
    expect((await scenario(OWNER, `update requisitions set created_by = 'Tama' where id = '${R(1)}'`)).error).toMatch(/DEMAND_FIXED: created_by/)
  })
})

describe('processed records are kept as history', () => {
  it.each([
    ['a fulfilled out-of-stock entry', `update out_of_stock set quantity_needed = '1' where id = '${O(2)}'`],
    ['a fulfilled out-of-stock entry, reopened', `update out_of_stock set status = 'pending' where id = '${O(2)}'`],
    ['a fulfilled customer request', `update customer_requests set product_name = 'Iron' where id = '${C(2)}'`],
    ['a fulfilled customer request, reopened', `update customer_requests set status = 'open' where id = '${C(2)}'`],
    ['a sent requisition', `update requisitions set supplier_name = 'Other' where id = '${R(2)}'`],
    ['a sent requisition, back to draft', `update requisitions set status = 'draft' where id = '${R(2)}'`],
    ['a line of a sent requisition', `update requisition_items set quantity = '40' where requisition_id = '${R(2)}'`],
    ['a line added to a sent requisition', `insert into requisition_items (requisition_id, product_name) values ('${R(2)}', 'Extra')`],
    ['a line removed from a sent requisition', `delete from requisition_items where requisition_id = '${R(2)}'`],
    ['a line moved into a sent requisition', `update requisition_items set requisition_id = '${R(2)}' where requisition_id = '${R(1)}'`],
  ])('refuses %s, even for the owner', async (_, sql) => {
    const r = await scenario(OWNER, sql)
    expect(r.error).toMatch(/DEMAND_LOCKED/)
  })

  it('links still follow merges and deletions: product and client ids on processed records', async () => {
    const r = await scenario(OWNER, [
      `update out_of_stock set product_id = null where id = '${O(2)}' returning id`,
      `update customer_requests set client_id = null where id = '${C(2)}' returning id`,
    ])
    expect(r.error).toBeUndefined()
    // The database's own cascades (ON DELETE SET NULL), run as the table owner.
    await db.exec(`delete from products where id = '${PRODUCT}'; delete from clients where id = '${CLIENT}'`)
    const rows = (await db.query(`select (select count(*)::int from out_of_stock where product_id is not null) p, (select count(*)::int from customer_requests where client_id is not null) c`)).rows
    expect(rows).toEqual([{ p: 0, c: 0 }])
  })

  it('functions running as their owner and the service role are not stopped', async () => {
    await db.exec(`update out_of_stock set status = 'pending' where id = '${O(2)}'`)
    expect((await db.query(`select status from out_of_stock where id = '${O(2)}'`)).rows).toEqual([{ status: 'pending' }])
  })
})

describe('delete_demand_record', () => {
  it('the owner deletes an open out-of-stock entry; the audit keeps the whole record', async () => {
    const r = await scenario(OWNER, del('out_of_stock', O(1)), [
      `select id from out_of_stock where business_id = '${BIZ}' order by id`,
      `select actor_id, actor_type, branch_id, action, target_type, target_id, metadata -> 'record' ->> 'product_name' name, metadata -> 'record' ->> 'quantity_needed' qty, metadata ? 'lines' has_lines from audit_log`,
    ])
    expect(r.error).toBeUndefined()
    expect(r.out[0][0].r).toEqual({ deleted: O(1), kind: 'out_of_stock' })
    expect(r.seen[0]).toEqual([{ id: O(2) }])
    expect(r.seen[1]).toEqual([{ actor_id: UID[OWNER], actor_type: 'owner', branch_id: BIZ, action: 'demand.out_of_stock.deleted', target_type: 'out_of_stock', target_id: O(1), name: 'Amoxil 500mg', qty: '20 packs', has_lines: false }])
  })

  it('a role allowed to delete deletes an open customer request', async () => {
    const r = await scenario(MANAGER, del('customer_request', C(1)), [
      `select count(*)::int n from customer_requests where id = '${C(1)}'`,
      `select actor_type, action, metadata -> 'record' ->> 'client_name' client from audit_log`,
    ])
    expect(r.error).toBeUndefined()
    expect(r.seen[0][0].n).toBe(0)
    expect(r.seen[1]).toEqual([{ actor_type: 'staff', action: 'demand.customer_request.deleted', client: 'Ada' }])
  })

  it('a draft requisition is deleted with its lines, and the audit keeps both', async () => {
    const r = await scenario(OWNER, del('requisition', R(1)), [
      `select count(*)::int n from requisition_items where requisition_id = '${R(1)}'`,
      `select metadata -> 'record' ->> 'supplier_name' supplier, jsonb_path_query_array(metadata -> 'lines', '$[*].product_name') names from audit_log`,
      `select count(*)::int n from requisition_items`,
    ])
    expect(r.error).toBeUndefined()
    expect(r.seen[0][0].n).toBe(0)
    // Both lines were inserted in one statement (same created_at), so their order in the audit is not meaningful.
    expect(r.seen[1].map(({ supplier, names }) => ({ supplier, names: [...names].sort() }))).toEqual([{ supplier: 'MedSupply', names: ['Brufen', 'Panadol'] }])
    expect(r.seen[2][0].n).toBe(2) // the sent requisition's line and the other business's
  })

  it('a member without the delete permission is refused, and nothing changes', async () => {
    for (const [kind, rid] of [['out_of_stock', O(1)], ['customer_request', C(1)], ['requisition', R(1)]]) {
      const r = await scenario(CASHIER, del(kind, rid))
      expect(r.error).toMatch(/DELETE_NOT_ALLOWED/)
    }
    const n = (await db.query(`select (select count(*) from out_of_stock) + (select count(*) from customer_requests) + (select count(*) from requisitions) + (select count(*) from audit_log) n`)).rows[0].n
    expect(Number(n)).toBe(8)
  })

  it('fulfilled and sent records cannot be deleted, even by the owner', async () => {
    expect((await scenario(OWNER, del('out_of_stock', O(2)))).error).toMatch(/DEMAND_LOCKED: this record is fulfilled/)
    expect((await scenario(OWNER, del('customer_request', C(2)))).error).toMatch(/DEMAND_LOCKED/)
    expect((await scenario(OWNER, del('requisition', R(2)))).error).toMatch(/DEMAND_LOCKED: this record is sent/)
  })

  it('another business\'s record and unknown ids read as not found; a bad kind and anon are refused', async () => {
    expect((await scenario(OWNER, del('out_of_stock', O(9)))).error).toMatch(/DEMAND_NOT_FOUND/)
    expect((await scenario(STRANGER, del('requisition', R(1)))).error).toMatch(/DEMAND_NOT_FOUND/)
    expect((await scenario(OWNER, del('customer_request', 'd0000000-0000-4000-8000-000000000001'))).error).toMatch(/DEMAND_NOT_FOUND/)
    expect((await scenario(OWNER, del('purchases', O(1)))).error).toMatch(/DEMAND_KIND/)
    expect((await scenario(null, del('out_of_stock', O(1)))).error).toMatch(/permission denied for function delete_demand_record/)
    expect((await db.query(`select count(*)::int n from out_of_stock where id in ('${O(1)}', '${O(9)}')`)).rows[0].n).toBe(2)
  })

  it('plain DELETE through the API is closed on the three tables, for everyone', async () => {
    for (const t of ['out_of_stock', 'customer_requests', 'requisitions']) {
      const r = await scenario(OWNER, `delete from ${t} where business_id = '${BIZ}'`)
      expect(r.error).toMatch(/permission denied/)
    }
    expect((await scenario(OWNER, `truncate requisition_items`)).error).toMatch(/permission denied/)
  })
})

describe('update_requisition', () => {
  const update = (rid, supplier, items, note = 'net 30') => `select update_requisition('${rid}', ${supplier === null ? 'null' : `'${supplier}'`}, '${note}', ${lines(items)}) r`

  it('replaces the supplier, note and lines of a draft in one go, with create_requisition\'s line rules', async () => {
    const r = await scenario(CASHIER, update(R(1), '  PharmaDirect ', [
      { product_name: ' Panadol Extra ', quantity: '12 packs', cost: 650, unit: 'pack' },
      { product_name: '', quantity: '3', cost: 1, unit: 'unit' },
      { product_name: 'Vitamin C', quantity: '', cost: '', unit: 'tin' },
    ]), [
      `select supplier_name, note, status, created_by from requisitions where id = '${R(1)}'`,
      `select product_name, quantity, cost::float8 cost, unit from requisition_items where requisition_id = '${R(1)}' order by product_name`,
    ])
    expect(r.error).toBeUndefined()
    expect(r.out[0][0].r).toBe(R(1))
    expect(r.seen[0]).toEqual([{ supplier_name: 'PharmaDirect', note: 'net 30', status: 'draft', created_by: 'Musa' }])
    expect(r.seen[1]).toEqual([
      { product_name: 'Panadol Extra', quantity: '12 packs', cost: 650, unit: 'pack' },
      { product_name: 'Vitamin C', quantity: null, cost: null, unit: 'tin' },
    ])
  })

  it('refuses a sent requisition, another business\'s, a blank supplier and no lines, changing nothing', async () => {
    const one = [{ product_name: 'Panadol', quantity: '1', cost: '', unit: 'unit' }]
    expect((await scenario(OWNER, update(R(2), 'X', one))).error).toMatch(/DEMAND_LOCKED/)
    expect((await scenario(OWNER, update(R(9), 'X', one))).error).toMatch(/DEMAND_NOT_FOUND/)
    expect((await scenario(OWNER, update(R(1), '  ', one))).error).toMatch(/DEMAND_SUPPLIER_REQUIRED/)
    expect((await scenario(OWNER, update(R(1), null, one))).error).toMatch(/DEMAND_SUPPLIER_REQUIRED/)
    expect((await scenario(OWNER, update(R(1), 'X', [{ product_name: ' ' }]))).error).toMatch(/DEMAND_LINES_REQUIRED/)
    expect((await scenario(null, update(R(1), 'X', one))).error).toMatch(/permission denied for function update_requisition/)
    const rows = (await db.query(`select r.supplier_name, count(i.*)::int n from requisitions r join requisition_items i on i.requisition_id = r.id where r.id in ('${R(1)}', '${R(2)}', '${R(9)}') group by r.id, r.supplier_name order by r.id`)).rows
    expect(rows).toEqual([{ supplier_name: 'MedSupply', n: 2 }, { supplier_name: 'MedSupply', n: 1 }, { supplier_name: 'Elsewhere', n: 1 }])
  })

  it('create_requisition still works with the guards in place', async () => {
    const r = await scenario(MANAGER, `select create_requisition('${BIZ}', 'NewCo', null, ${lines([{ product_name: 'Ors', quantity: '5', cost: '', unit: 'sachet' }])}) r`, [
      `select r.status, r.created_by, i.product_name from requisitions r join requisition_items i on i.requisition_id = r.id where r.supplier_name = 'NewCo'`,
    ])
    expect(r.error).toBeUndefined()
    expect(r.seen[0]).toEqual([{ status: 'draft', created_by: 'Musa', product_name: 'Ors' }])
  })
})
