// @vitest-environment node
// carehub_20270225_staff_notification_access on PGlite (owner review 2026-12-01, item 3; CODE_AUDIT A67).
// staff_notifications carries its live columns, grants and the one live FOR ALL policy (read 2026-12-01);
// current_business_ids, is_platform_admin, can_manage_staff_as and its helpers are the live definitions.
// Before: a business notification (is_owner) is readable only by the business's own email. After: also by a staff
// member granted its category, read-only, with their own read mark; grants set only by whoever manages staff.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const repoFile = (rel) => readFileSync(fileURLToPath(new URL('../../../../../' + rel, import.meta.url)), 'utf8')
const MIGRATION = repoFile('supabase/migrations/carehub_20270225_staff_notification_access.sql')

const BIZ = 'a0000000-0000-4000-8000-000000000001'
const RIVAL = 'b0000000-0000-4000-8000-000000000001'
const USERS = { owner: 'owner@pharm.ng', cashier: 'cashier@pharm.ng', manager: 'hr@pharm.ng', manager2: 'hr2@pharm.ng', pharmacist: 'rx@pharm.ng', rival: 'owner@rival.ng', rivalStaff: 'till@rival.ng' }
const uid = (k) => `10000000-0000-4000-8000-${String(Object.keys(USERS).indexOf(k) + 1).padStart(12, '0')}`
const STAFF = { cashier: 'd0000000-0000-4000-8000-000000000001', manager: 'd0000000-0000-4000-8000-000000000002', manager2: 'd0000000-0000-4000-8000-000000000003', pharmacist: 'd0000000-0000-4000-8000-000000000004', rivalStaff: 'd0000000-0000-4000-8000-000000000009' }
const N = { low: 'e0000000-0000-4000-8000-000000000001', order: 'e0000000-0000-4000-8000-000000000002', adr: 'e0000000-0000-4000-8000-000000000003', mine: 'e0000000-0000-4000-8000-000000000004', rival: 'e0000000-0000-4000-8000-000000000005' }

let db
async function as(who, sql, params, { keep = false } = {}) {
  if (!keep) await db.exec('begin')
  try {
    if (who) {
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: uid(who), email: USERS[who], role: 'authenticated' })])
      await db.exec('set local role authenticated')
    } else {
      await db.exec('set local role anon')
    }
    return { rows: (await db.query(sql, params)).rows }
  } catch (e) {
    return { error: e.message, code: e.code }
  } finally {
    if (!keep) await db.exec('rollback')
    else await db.exec('reset role')
  }
}
// Several statements as one user in one rolled-back transaction.
async function session(steps) {
  await db.exec('begin')
  const out = []
  try {
    for (const [who, sql, params] of steps) {
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: uid(who), email: USERS[who], role: 'authenticated' })])
      await db.exec('set local role authenticated')
      try { out.push({ rows: (await db.query(sql, params)).rows }) } catch (e) { out.push({ error: e.message, code: e.code }); throw e }
      await db.exec('reset role')
    }
  } catch (e) { /* recorded */ } finally { await db.exec('rollback') }
  return out
}
const ids = (r) => (r.rows || []).map((x) => x.id).sort()
const grant = (cats, staff = STAFF.cashier) => ['owner', 'select set_staff_notification_access($1, $2::text[]) r', [staff, cats]]

const BASE = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub','')::uuid $$;
  create function auth.email() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'email' $$;
  grant usage on schema public, auth to anon, authenticated, service_role;
  grant execute on all functions in schema auth to anon, authenticated, service_role;

  create table businesses (id uuid primary key, name text, email text, parent_business_id uuid, branch_depth_limit integer default 3, is_platform_admin boolean default false);
  create table staff (id uuid primary key default gen_random_uuid(), business_id uuid references businesses(id), full_name text, email text, role text, status text default 'active');
  create table roles (id uuid primary key default gen_random_uuid(), business_id uuid, name text, permissions jsonb);
  grant select on businesses, staff, roles to authenticated;

  -- Live definitions (2026-12-01).
  create function current_business_ids() returns setof uuid language sql stable security definer set search_path to 'public' as $$
    WITH RECURSIVE visible AS (
      SELECT b.id, b.parent_business_id, b.branch_depth_limit, 0 AS depth FROM businesses b WHERE lower(b.email) = lower(auth.email())
      UNION ALL
      SELECT child.id, child.parent_business_id, child.branch_depth_limit, visible.depth + 1 FROM businesses child
        INNER JOIN visible ON child.parent_business_id = visible.id WHERE visible.depth < visible.branch_depth_limit)
    SELECT id FROM visible
    UNION
    SELECT b.id FROM businesses b INNER JOIN staff s ON s.business_id = b.id WHERE lower(s.email) = lower(auth.email()) AND s.status = 'active' $$;
  create function is_platform_admin() returns boolean language sql stable security definer set search_path = public as $$
    select coalesce((select is_platform_admin from businesses where lower(email) = lower(auth.email()) limit 1), false) $$;
  create function is_platform_admin_email(p_email text) returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
    select coalesce((select bool_or(is_platform_admin) from public.businesses where lower(email) = lower(trim(p_email))), false) $$;
  create function is_business_owner_email(p_email text, p_business_id uuid) returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
    with recursive chain as (
      select b.id, b.parent_business_id, b.email, 0 as depth from public.businesses b where b.id = p_business_id
      union all
      select p.id, p.parent_business_id, p.email, c.depth + 1 from public.businesses p join chain c on p.id = c.parent_business_id where c.depth < 10)
    select coalesce(p_email, '') <> '' and exists (select 1 from chain where lower(email) = lower(trim(p_email))) $$;
  create function is_staff_owner_level(p_email text, p_business_id uuid) returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
    select public.is_platform_admin_email(p_email) or public.is_business_owner_email(p_email, p_business_id) $$;
  create function role_grants_staff_management(p_business_id uuid, p_role text) returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
    select coalesce((select (r.permissions ->> 'canManageStaff') = 'true' from public.roles r where r.business_id = p_business_id and r.name = p_role limit 1), false) $$;
  create function can_manage_staff_as(p_email text, p_business_id uuid) returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
    select public.is_staff_owner_level(p_email, p_business_id)
        or exists (select 1 from public.staff s where s.business_id = p_business_id and lower(s.email) = lower(trim(p_email))
                     and s.status = 'active' and public.role_grants_staff_management(s.business_id, s.role)) $$;

  create table audit_log (id uuid primary key default gen_random_uuid(), actor_id uuid not null, actor_type text not null default 'staff' check (actor_type in ('owner','staff','system')),
    branch_id uuid not null, action text not null, target_type text, target_id uuid, metadata jsonb default '{}', created_at timestamptz not null default now());
  grant select on audit_log to authenticated;
  alter table audit_log enable row level security;

  -- staff_notifications: live columns, grants and policy.
  create table staff_notifications (id uuid primary key default gen_random_uuid(), business_id uuid, staff_id uuid, is_owner boolean default false,
    kind text not null, title text not null, body text, link text, read_at timestamptz, created_at timestamptz default now());
  grant all on staff_notifications to anon, authenticated;
  alter table staff_notifications enable row level security;
  create policy "staff_notifications for own business and own recipient" on staff_notifications for all to public
    using (is_platform_admin() OR ((business_id IN ( SELECT current_business_ids() AS current_business_ids)) AND (((is_owner = true) AND (EXISTS ( SELECT 1 FROM businesses WHERE ((businesses.id = staff_notifications.business_id) AND (lower(businesses.email) = lower(( SELECT auth.email() AS email))))))) OR (staff_id IN ( SELECT staff.id FROM staff WHERE ((lower(staff.email) = lower(( SELECT auth.email() AS email))) AND (staff.status = 'active'::text)))))))
    with check (is_platform_admin() OR ((business_id IN ( SELECT current_business_ids() AS current_business_ids)) AND (((is_owner = true) AND (EXISTS ( SELECT 1 FROM businesses WHERE ((businesses.id = staff_notifications.business_id) AND (lower(businesses.email) = lower(( SELECT auth.email() AS email))))))) OR (staff_id IN ( SELECT staff.id FROM staff WHERE ((lower(staff.email) = lower(( SELECT auth.email() AS email))) AND (staff.status = 'active'::text)))))));

  insert into businesses (id, name, email) values ('${BIZ}', 'Ada Pharmacy', '${USERS.owner}'), ('${RIVAL}', 'Rival', '${USERS.rival}');
  insert into roles (business_id, name, permissions) values ('${BIZ}', 'HR', '{"canManageStaff": true}');
  insert into staff (id, business_id, full_name, email, role) values
    ('${STAFF.cashier}', '${BIZ}', 'Chi Cashier', '${USERS.cashier}', 'Cashier'),
    ('${STAFF.manager}', '${BIZ}', 'Hauwa HR', '${USERS.manager}', 'HR'),
    ('${STAFF.manager2}', '${BIZ}', 'Hassan HR', '${USERS.manager2}', 'HR'),
    ('${STAFF.pharmacist}', '${BIZ}', 'Remi Rx', '${USERS.pharmacist}', 'Pharmacist'),
    ('${STAFF.rivalStaff}', '${RIVAL}', 'Tolu Till', '${USERS.rivalStaff}', 'Cashier');
  insert into staff_notifications (id, business_id, staff_id, is_owner, kind, title) values
    ('${N.low}', '${BIZ}', null, true, 'low_stock', '3 products running low'),
    ('${N.order}', '${BIZ}', null, true, 'shop_order_paid', 'Order paid'),
    ('${N.adr}', '${BIZ}', null, true, 'adr_case_routed', 'ADR case routed'),
    ('${N.mine}', '${BIZ}', '${STAFF.cashier}', false, 'activity_comment', 'Comment for you'),
    ('${N.rival}', '${RIVAL}', null, true, 'low_stock', 'Rival low stock');
`

describe('before the migration', () => {
  it('a staff member cannot read the business notifications at all', async () => {
    const p = new PGlite()
    db = p
    await db.exec(BASE)
    expect(ids(await as('cashier', 'select id from staff_notifications'))).toEqual([N.mine])
    expect(ids(await as('owner', 'select id from staff_notifications'))).toEqual([N.low, N.order, N.adr].sort())
    await p.close()
  })
})

describe('after carehub_20270225', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.exec(BASE)
    await db.exec(MIGRATION)
  })

  it('nothing widens until an owner grants it', async () => {
    expect(ids(await as('cashier', 'select id from staff_notifications'))).toEqual([N.mine])
    const r = await as('cashier', 'select id, scope from my_notifications($1)', [BIZ])
    expect(r.rows).toEqual([{ id: N.mine, scope: 'personal' }])
    expect(ids(await as('owner', 'select id from staff_notifications'))).toEqual([N.low, N.order, N.adr].sort())
  })

  it('a granted category becomes readable, and only that category', async () => {
    const out = await session([grant(['inventory']), ['cashier', 'select id from staff_notifications'], ['cashier', 'select id, scope, read_at from my_notifications($1)', [BIZ]]])
    expect(out[0].rows[0].r).toEqual({ staff_id: STAFF.cashier, categories: ['inventory'] })
    expect(ids(out[1])).toEqual([N.low, N.mine].sort())
    expect(out[2].rows.find((x) => x.id === N.low)).toEqual({ id: N.low, scope: 'business', read_at: null })
  })

  it('several categories; revoking takes effect on the next read', async () => {
    const out = await session([grant(['inventory', 'orders', 'safety']), ['cashier', 'select id from staff_notifications'], grant([]), ['cashier', 'select id from staff_notifications']])
    expect(ids(out[1])).toEqual([N.low, N.order, N.adr, N.mine].sort())
    expect(ids(out[3])).toEqual([N.mine])
  })

  it('a granted staff member can neither edit nor delete business notifications', async () => {
    const out = await session([
      grant(['inventory']),
      ['cashier', `update staff_notifications set read_at = now(), title = 'x' where id = $1 returning id`, [N.low]],
      ['cashier', 'delete from staff_notifications where id = $1 returning id', [N.low]],
      ['cashier', `insert into staff_notifications (business_id, is_owner, kind, title) values ($1, true, 'low_stock', 'fake') returning id`, [BIZ]],
    ])
    expect(out[1].rows).toEqual([])
    expect(out[2].rows).toEqual([])
    expect(out[3].code).toBe('42501')
  })

  it('marking read records the staff member\'s own mark; the owner\'s stays unread', async () => {
    const out = await session([
      grant(['inventory']),
      ['cashier', 'select mark_notifications_read($1) n', [BIZ]],
      ['cashier', 'select id, read_at from my_notifications($1)', [BIZ]],
      ['owner', 'select id, read_at from my_notifications($1)', [BIZ]],
    ])
    expect(out[1].rows[0].n).toBe(2)   // their own comment, and their mark on the low-stock alert
    expect(out[2].rows.every((x) => x.read_at)).toBe(true)
    expect(out[3].rows.find((x) => x.id === N.low).read_at).toBeNull()
  })

  it('the owner marking read still uses read_at on the business row', async () => {
    const out = await session([['owner', 'select mark_notifications_read($1, $2::uuid[]) n', [BIZ, [N.low]]], ['owner', 'select id, read_at from my_notifications($1)', [BIZ]]])
    expect(out[0].rows[0].n).toBe(1)
    expect(out[1].rows.find((x) => x.id === N.low).read_at).not.toBeNull()
    expect(out[1].rows.find((x) => x.id === N.order).read_at).toBeNull()
  })

  it('a role that manages staff can grant; nobody changes their own; only the owner changes another staff manager', async () => {
    const r1 = await as('manager', 'select set_staff_notification_access($1, $2::text[]) r', [STAFF.cashier, ['inventory']])
    expect(r1.rows[0].r.categories).toEqual(['inventory'])
    const self = await as('manager', 'select set_staff_notification_access($1, $2::text[]) r', [STAFF.manager, ['orders']])
    expect(self.code).toBe('42501')
    expect(self.error).toMatch(/your own/)
    const peer = await as('manager', 'select set_staff_notification_access($1, $2::text[]) r', [STAFF.manager2, ['orders']])
    expect(peer.code).toBe('42501')
    expect(peer.error).toMatch(/Only the business owner/)
    const owner = await as('owner', 'select set_staff_notification_access($1, $2::text[]) r', [STAFF.manager2, ['orders']])
    expect(owner.rows[0].r.categories).toEqual(['orders'])
  })

  it('staff without the permission, another business and anon cannot set grants', async () => {
    expect((await as('cashier', 'select set_staff_notification_access($1, $2::text[])', [STAFF.pharmacist, ['inventory']])).code).toBe('42501')
    expect((await as('rival', 'select set_staff_notification_access($1, $2::text[])', [STAFF.cashier, ['inventory']])).code).toBe('42501')
    expect((await as(null, 'select set_staff_notification_access($1, $2::text[])', [STAFF.cashier, ['inventory']])).code).toBe('42501')
    expect((await as('cashier', `insert into staff_notification_access (staff_id, business_id, categories) values ($1, $2, '{general}')`, [STAFF.cashier, BIZ])).code).toBe('42501')
  })

  it('refuses an unknown category and keeps categories unique and sorted', async () => {
    const bad = await as('owner', 'select set_staff_notification_access($1, $2::text[])', [STAFF.cashier, ['inventory', 'payroll']])
    expect(bad.code).toBe('22023')
    const ok = await as('owner', 'select set_staff_notification_access($1, $2::text[]) r', [STAFF.cashier, ['orders', 'inventory', 'orders']])
    expect(ok.rows[0].r.categories).toEqual(['inventory', 'orders'])
  })

  it('every change is audited with the categories before and after; an unchanged save is not', async () => {
    await db.exec('begin')
    for (const cats of [['inventory'], ['inventory', 'orders'], ['orders', 'inventory']]) {
      const r = await as('owner', 'select set_staff_notification_access($1, $2::text[])', [STAFF.cashier, cats], { keep: true })
      expect(r.error).toBeUndefined()
    }
    // Read as the database owner: who may read audit_log is its own policy, not this migration's.
    const audit = await db.query(`select action, actor_type, target_id, metadata from audit_log where action = 'staff.notification_access_changed' order by jsonb_array_length(metadata->'after')`)
    await db.exec('rollback')
    expect(audit.rows).toHaveLength(2)
    expect(audit.rows.map((r) => r.metadata.after)).toEqual([['inventory'], ['inventory', 'orders']])
    expect(audit.rows[1]).toMatchObject({ actor_type: 'owner', target_id: STAFF.cashier, metadata: { before: ['inventory'], after: ['inventory', 'orders'], name: 'Chi Cashier' } })
  })

  it('who can see a grant: the staff member and staff managers, not colleagues', async () => {
    const out = await session([grant(['inventory']),
      ['cashier', 'select staff_id from staff_notification_access'],
      ['manager', 'select staff_id from staff_notification_access'],
      ['pharmacist', 'select staff_id from staff_notification_access'],
      ['rival', 'select staff_id from staff_notification_access']])
    expect(out[1].rows).toEqual([{ staff_id: STAFF.cashier }])
    expect(out[2].rows).toEqual([{ staff_id: STAFF.cashier }])
    expect(out[3].rows).toEqual([])
    expect(out[4].rows).toEqual([])
  })

  it('another business stays out of reach, granted or not', async () => {
    const out = await session([grant(['inventory']), ['rivalStaff', 'select id from staff_notifications'], ['cashier', 'select id from my_notifications($1)', [RIVAL]]])
    expect(out[1].rows).toEqual([])
    expect(out[2].rows).toEqual([])
  })

  it('an inactive staff member loses their grant\'s effect', async () => {
    await db.exec('begin')
    await db.exec(`update staff set status = 'inactive' where id = '${STAFF.cashier}'`)
    await db.exec(`insert into staff_notification_access (staff_id, business_id, categories) values ('${STAFF.cashier}', '${BIZ}', '{inventory}')`)
    const r = await as('cashier', 'select id from staff_notifications', [], { keep: true })
    await db.exec('rollback')
    expect(r.rows).toEqual([])
  })

  it('removing a staff member removes their grant and read marks', async () => {
    await db.exec('begin')
    await db.exec(`insert into staff_notification_access (staff_id, business_id, categories) values ('${STAFF.pharmacist}', '${BIZ}', '{inventory}')`)
    await db.exec(`insert into staff_notification_reads (notification_id, staff_id) values ('${N.low}', '${STAFF.pharmacist}')`)
    await db.exec(`delete from staff where id = '${STAFF.pharmacist}'`)
    const left = await db.query(`select (select count(*) from staff_notification_access where staff_id = '${STAFF.pharmacist}')::int a, (select count(*) from staff_notification_reads where staff_id = '${STAFF.pharmacist}')::int r`)
    await db.exec('rollback')
    expect(left.rows[0]).toEqual({ a: 0, r: 0 })
  })

  it('grants: anon has none on staff_notifications; authenticated cannot TRUNCATE', async () => {
    expect((await as(null, 'select id from staff_notifications')).code).toBe('42501')
    expect((await as('owner', 'truncate staff_notifications')).code).toBe('42501')
  })

  it('can be applied again (idempotent)', async () => {
    await db.exec(MIGRATION)
    const pols = await db.query(`select policyname, cmd from pg_policies where tablename = 'staff_notifications' order by cmd`)
    expect(pols.rows.map((r) => r.cmd)).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE'])
  })

  it('refuses to run over a policy it does not know', async () => {
    await db.exec('begin')
    await db.exec(`create policy "someone else's" on staff_notifications for select using (true)`)
    let err
    try { await db.exec(MIGRATION) } catch (e) { err = e.message }
    await db.exec('rollback').catch(() => {})
    expect(err).toMatch(/does not expect/)
  })
})

// Faizal Pharmacy feedback, feature 8: inventory and expiring products are separate categories.
describe('after carehub_20270458', () => {
  const SPLIT = repoFile('supabase/migrations/carehub_20270458_expiry_notifications.sql')
  const access = async () => Object.fromEntries((await db.query('select staff_id, categories from staff_notification_access')).rows.map((r) => [r.staff_id, r.categories]))
  const counts = async (who, biz = BIZ) => (await as(who, 'select my_notification_counts($1) c', [biz])).rows[0].c
  const EXPIRED = 'e0000000-0000-4000-8000-0000000000a1'
  const alert = (kind, title, body) => ['owner', `insert into staff_notifications (business_id, is_owner, kind, title, body) values ($1, true, $2, $3, $4)`, [BIZ, kind, title, body]]

  beforeAll(async () => {
    await db.exec(`delete from staff_notification_access; delete from staff_notification_reads; update staff_notifications set read_at = null;
      insert into staff_notification_access (staff_id, business_id, categories) values ('${STAFF.cashier}', '${BIZ}', '{inventory}'), ('${STAFF.pharmacist}', '${BIZ}', '{orders}');
      insert into staff_notifications (id, business_id, is_owner, kind, title, body) values ('${EXPIRED}', '${BIZ}', true, 'product_expired', '1 product has expired', 'Old syrup')`)
    await db.exec(SPLIT)
  })

  it('whoever had inventory also gets expiry; others are unchanged; running it again adds nothing back', async () => {
    expect(await access()).toEqual({ [STAFF.cashier]: ['expiry', 'inventory'], [STAFF.pharmacist]: ['orders'] })
    await db.exec(`update staff_notification_access set categories = '{inventory}' where staff_id = '${STAFF.cashier}'`)
    await db.exec(SPLIT)
    expect((await access())[STAFF.cashier]).toEqual(['inventory'])
    expect((await counts('cashier')).expiry).toBeUndefined()
    expect(ids(await as('cashier', `select id from staff_notifications where kind = 'product_expired'`))).toEqual([])
    await db.exec(`update staff_notification_access set categories = '{expiry,inventory}' where staff_id = '${STAFF.cashier}'`)
  })

  it('existing notifications are in the right list, each with its own count', async () => {
    expect(await counts('owner')).toEqual({ inventory: 1, expiry: 1, orders: 1, safety: 1 })
    expect(await counts('cashier')).toEqual({ inventory: 1, expiry: 1, general: 1 })
    expect((await as('owner', `select id, category from my_notification_feed($1, 'expiry')`, [BIZ])).rows).toEqual([{ id: EXPIRED, category: 'expiry' }])
    expect(ids(await as('owner', `select id from my_notification_feed($1, 'inventory')`, [BIZ]))).toEqual([N.low])
    expect((await as('owner', `select id from my_notification_feed($1, null, 2, 2)`, [BIZ])).rows).toHaveLength(2)
  })

  it('reading one category leaves the other unread, and a staff mark leaves the owner unread', async () => {
    const out = await session([
      ['cashier', `select mark_notification_category_read($1, 'expiry') n`, [BIZ]], ['cashier', 'select my_notification_counts($1) c', [BIZ]], ['owner', 'select my_notification_counts($1) c', [BIZ]],
      ['owner', `select mark_notification_category_read($1, 'inventory') n`, [BIZ]], ['owner', 'select my_notification_counts($1) c', [BIZ]], ['owner', `select mark_notification_category_read($1, 'inventory') n`, [BIZ]],
    ])
    expect(out.map((o) => o.rows[0].n ?? o.rows[0].c)).toEqual([1, { inventory: 1, general: 1 }, { inventory: 1, expiry: 1, orders: 1, safety: 1 }, 1, { expiry: 1, orders: 1, safety: 1 }, 0])
  })

  it('counts everything unread, not only the latest page', async () => {
    await db.exec('begin')
    await db.exec(`insert into staff_notifications (business_id, is_owner, kind, title) select '${BIZ}', true, 'low_stock', 'n' || g from generate_series(1, 120) g`)
    expect((await as('owner', 'select my_notification_counts($1) c', [BIZ], { keep: true })).rows[0].c.inventory).toBe(121)
    expect((await as('owner', `select id from my_notification_feed($1, 'inventory')`, [BIZ], { keep: true })).rows).toHaveLength(50)
    await db.exec('rollback')
  })

  it('another business, anon and the internal function stay closed', async () => {
    expect(await counts('rival')).toEqual({})
    expect((await as('rival', 'select id from my_notification_feed($1)', [BIZ])).rows).toEqual([])
    expect((await as('rival', `select mark_notification_category_read($1, 'expiry')`, [BIZ])).code).toBe('42501')
    expect((await as(null, 'select my_notification_counts($1)', [BIZ])).code).toBe('42501')
    expect((await as('owner', 'select * from notifications_of_caller($1)', [BIZ])).code).toBe('42501')
  })

  it('an owner can grant one without the other', async () => {
    const out = await session([grant(['expiry'], STAFF.pharmacist), ['pharmacist', 'select my_notification_counts($1) c', [BIZ]]])
    expect(out[1].rows[0].c).toEqual({ expiry: 1 })
    expect((await as(...grant(['expired']))).code).toBe('22023')
  })

  it('the same alert on the same day is stored once; a changed one, another day and other kinds are stored', async () => {
    const out = await session([
      alert('low_stock', '2 products running low', 'A, B'), alert('low_stock', '2 products running low', 'A, B'), alert('low_stock', '3 products running low', 'A, B, C'),
      alert('product_expired', '1 product has expired', 'New'), alert('shop_order', 'Order', 'x'), alert('shop_order', 'Order', 'x'),
      ['owner', `select kind, count(*)::int n from staff_notifications where body is not null and id <> '${EXPIRED}' group by kind order by kind`],
    ])
    expect(out.at(-1).rows).toEqual([{ kind: 'low_stock', n: 2 }, { kind: 'product_expired', n: 1 }, { kind: 'shop_order', n: 2 }])
    await db.exec('begin')
    await db.exec(`update staff_notifications set created_at = now() - interval '1 day' where id = '${EXPIRED}'; insert into staff_notifications (business_id, is_owner, kind, title, body) values ('${BIZ}', true, 'product_expired', '1 product has expired', 'Old syrup')`)
    expect((await db.query(`select count(*)::int n from staff_notifications where kind = 'product_expired'`)).rows[0].n).toBe(2)
    await db.exec('rollback')
  })
})
