// Anonymous privileges on staff, roles and businesses (carehub_20270324_core_tables_anon_grants, CODE_AUDIT A128).
// Proves (1) before the migration the anon role can do what production grants it today (TRUNCATE roles, LOCK staff;
// PostgREST issues neither, so this is defence in depth),
// (2) afterwards anon holds no table privilege on the three tables and only its column SELECT on businesses,
// unchanged, while authenticated, service_role and the owner keep theirs, (3) what anonymous visitors use still works
// (the public business listing) and what already failed for them fails the same way (staff_directory),
// (4) the migration re-runs cleanly and refuses, changing nothing, when its postcondition does not hold.
// Starts from production's privileges (read 2026-12-16): Supabase's default ALL for the API roles, then anon's
// table SELECT and INSERT on businesses replaced by column SELECT, as carehub_20260808 and carehub_20260813 did.
//   node scripts/db-tests/coreTablesAnonGrants.pglite.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'

const MIG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'migrations') + '/'
const FILE = 'carehub_20270324_core_tables_anon_grants.sql'
const read = (f) => fs.readFileSync(MIG + f, 'utf8')

const results = []
const ok = (name, cond, extra) => { results.push(!!cond); console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond || extra === undefined ? '' : '  -> ' + extra}`) }
const expectError = async (name, fn, text) => {
  try { await fn(); ok(name, false, 'expected an error, got none') } catch (e) { ok(name, !text || String(e.message).includes(text), e.message) }
}
const fnFrom = (file, name) => {
  const raw = read(file)
  const m = new RegExp(`create\\s+or\\s+replace\\s+function\\s+public\\.${name}\\s*\\(`, 'i').exec(raw)
  const rest = raw.slice(m.index)
  const q = /\bas\s+(\$[A-Za-z_0-9]*\$)/i.exec(rest)
  const end = rest.indexOf(q[1], q.index + q[0].length) + q[1].length
  return rest.slice(0, rest.indexOf(';', end) + 1)
}

const db = new PGlite()
await db.exec(`
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
  CREATE FUNCTION auth.email() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email' $$;
  GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
  GRANT EXECUTE ON FUNCTION auth.uid(), auth.email() TO anon, authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
`)

// ---- 0. precondition: without the tables it refuses ---------------------------------------------------------------
await expectError('refuses to run before the tables exist', () => db.exec(read(FILE)), 'missing public.staff, public.roles or public.businesses')

// The real chain for the access rules (as staffBusinessAccess.pglite.mjs builds it).
await db.exec(read('carehub_20260727_baseline_businesses_staff_roles.sql'))
await db.exec(`ALTER TABLE businesses ADD COLUMN IF NOT EXISTS branch_depth_limit integer DEFAULT 5;
  ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS owns_login boolean NOT NULL DEFAULT false;`)
await db.exec(fnFrom('carehub_20261219_staff_offboarding_and_scope.sql', 'current_business_ids'))
await db.exec(read('carehub_20270322_roles_guard_capture.sql'))
await db.exec(read('carehub_20270314_staff_reactivation.sql'))
await db.exec(read('carehub_20270323_staff_business_access_capture.sql'))

// Production's anon column SELECT on businesses (42 columns, read 2026-12-16); those the baseline table has are granted
// here the way carehub_20260808 grants them.
const LIVE_ANON_COLS = ['id', 'name', 'owner', 'email', 'phone', 'whatsapp', 'address', 'state', 'city', 'business_type', 'hours',
  'maps_link', 'lat', 'lng', 'website', 'status', 'visible_on_carefind', 'created_at', 'parent_business_id', 'branch_name', 'plan',
  'cover_url', 'enterprise_type', 'plan_expires_at', 'location_label', 'show_price_on_carefind', 'logo_url', 'description', 'latitude',
  'longitude', 'booking_enabled', 'booking_type', 'booking_slots', 'referring_agent_id', 'referral_code_used', 'show_prices',
  'online_consultation_fee', 'physical_consultation_fee', 'branch_depth_limit', 'consultation_medium', 'consultation_medium_link', 'updated_at']
ok('the production list has 42 columns and no secret one', LIVE_ANON_COLS.length === 42 && !LIVE_ANON_COLS.some((c) => ['is_platform_admin', 'paystack_subaccount_code', 'password'].includes(c)))
const have = (await db.query(`select attname from pg_attribute where attrelid = 'public.businesses'::regclass and attnum > 0 and not attisdropped`)).rows.map((r) => r.attname)
const grantCols = LIVE_ANON_COLS.filter((c) => have.includes(c))
await db.exec(`REVOKE SELECT, INSERT ON public.businesses FROM anon; GRANT SELECT (${grantCols.join(', ')}) ON public.businesses TO anon;`)
// staff_directory, as in production (carefind_20260905 made it security_invoker); anon holds everything on it.
await db.exec(`CREATE VIEW public.staff_directory WITH (security_invoker = true) AS
  SELECT s.id AS staff_id, s.business_id, s.full_name, s.public_title, s.role, b.name AS business_name
  FROM staff s JOIN businesses b ON b.id = s.business_id WHERE s.show_on_carefind = true AND s.status = 'active'::text;`)

// The production ACLs this starts from.
const acl = async () => Object.fromEntries((await db.query(`select relname, relacl::text a from pg_class
  where oid in ('public.staff'::regclass, 'public.roles'::regclass, 'public.businesses'::regclass)`)).rows.map((r) => [r.relname, r.a]))
const colAcl = async () => (await db.query(`select string_agg(attname || '=' || coalesce(attacl::text, ''), ';' order by attnum) a
  from pg_attribute where attrelid = 'public.businesses'::regclass and attnum > 0`)).rows[0].a
const before = await acl()
const colsBefore = await colAcl()
const entry = (a, role) => (a.match(new RegExp(`(?:^|[{,])${role}=([a-zA-Z]*)/`)) || [])[1] ?? null
ok('starting point = production: anon holds everything on staff and roles', entry(before.staff, 'anon') === 'arwdDxtm' && entry(before.roles, 'anon') === 'arwdDxtm', JSON.stringify(before))
ok('starting point = production: anon holds wdDxtm at table level on businesses', entry(before.businesses, 'anon') === 'wdDxtm', before.businesses)

// ---- 1. the exposure, before the migration ------------------------------------------------------------------------
const USERS = { a: 'a@x.test', cash: 'cash@a.test' }
const as = async (who, sql, params) => {
  await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claims', '${who === 'anon' ? '' : JSON.stringify({ sub: '00000000-0000-0000-0000-000000000001', email: USERS[who] })}', false);`)
  await db.exec(who === 'anon' ? 'SET ROLE anon' : 'SET ROLE authenticated')
  try { return await db.query(sql, params) } finally { await db.exec('RESET ROLE') }
}
const A = (await db.query(`insert into businesses (name, owner, email, status, visible_on_carefind) values ('A', 'Owner A', 'a@x.test', 'active', true) returning id`)).rows[0].id
await db.query(`insert into businesses (name, owner, email, status, visible_on_carefind) values ('Hidden', 'Owner H', 'h@x.test', 'active', false)`)
await db.query(`insert into roles (business_id, name, permissions) values ($1, 'Cashier', '{"nav": ["pos"]}')`, [A])
await db.query(`insert into staff (business_id, full_name, email, role, status, show_on_carefind) values ($1, 'Cash', 'cash@a.test', 'Cashier', 'active', true)`, [A])
const roleCount = async () => (await db.query('select count(*)::int n from roles')).rows[0].n

await db.exec('BEGIN')
await as('anon', 'TRUNCATE public.roles')
ok('before: anon can empty roles with TRUNCATE (row-level security does not apply)', (await roleCount()) === 0)
await db.exec('ROLLBACK')
ok('(rolled back)', (await roleCount()) === 1)
// LOCK needs a transaction block; the block is always rolled back.
const lockAsAnon = async () => {
  try { await db.exec(`BEGIN; SET LOCAL ROLE anon; LOCK TABLE public.staff IN ACCESS EXCLUSIVE MODE;`) } finally { await db.exec('ROLLBACK; RESET ROLE') }
}
let locked = true
try { await lockAsAnon() } catch { locked = false }
ok('before: anon can take an exclusive lock on staff', locked)

// ---- 2. apply ------------------------------------------------------------------------------------------------------
for (const pass of ['applies', 're-runs cleanly']) {
  try { await db.exec(read(FILE)); ok(`migration ${pass}`, true) } catch (e) { ok(`migration ${pass}`, false, e.message) }
}
const after = await acl()
for (const t of ['staff', 'roles', 'businesses']) {
  ok(`${t}: anon and PUBLIC have no table privilege left`, entry(after[t], 'anon') === null && !/(?:^|[{,])=/.test(after[t]), after[t])
  for (const r of ['postgres', 'authenticated', 'service_role']) {
    ok(`${t}: ${r} keeps exactly what it had`, entry(after[t], r) === entry(before[t], r) && entry(after[t], r) !== null, `${entry(before[t], r)} -> ${entry(after[t], r)}`)
  }
}
ok('businesses: every column ACL is unchanged (anon keeps its column SELECT)', (await colAcl()) === colsBefore)
for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) {
  const any = (await db.query(`select bool_or(has_table_privilege('anon', t, $1)) x from unnest(array['public.staff', 'public.roles', 'public.businesses']) t`, [p])).rows[0].x
  ok(`anon has no table ${p} on any of the three`, any === false)
}
ok('anon has no column privilege on staff or roles', (await db.query(`select bool_or(has_any_column_privilege('anon', t, p)) x
  from unnest(array['public.staff', 'public.roles']) t, unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p`)).rows[0].x === false)

// ---- 3. behaviour ---------------------------------------------------------------------------------------------------
await expectError('anon can no longer TRUNCATE roles', () => as('anon', 'TRUNCATE public.roles'), 'permission denied for table roles')
ok('...and the roles are still there', (await roleCount()) === 1)
await expectError('anon can no longer lock staff', lockAsAnon, 'permission denied for table staff')
await expectError('anon cannot read staff', () => as('anon', 'select id from public.staff'), 'permission denied for table staff')
await expectError('anon cannot read roles', () => as('anon', 'select id from public.roles'), 'permission denied for table roles')
await expectError('anon cannot insert a role', () => as('anon', `insert into public.roles (business_id, name) values ($1, 'X')`, [A]), 'permission denied for table roles')
await expectError('anon cannot update a business', () => as('anon', `update public.businesses set name = 'X'`), 'permission denied for table businesses')
await expectError('anon cannot delete a business', () => as('anon', 'delete from public.businesses'), 'permission denied for table businesses')
await expectError('anon cannot TRUNCATE businesses', () => as('anon', 'TRUNCATE public.businesses CASCADE'), 'permission denied for table businesses')
const listing = await as('anon', 'select id, name, city, status, visible_on_carefind from public.businesses order by name')
ok('the public business listing still works for anon, and shows only listed businesses', listing.rows.map((r) => r.name).join() === 'A')
await expectError('anon still cannot read a hidden business column', () => as('anon', 'select paystack_subaccount_code from public.businesses'), 'permission denied')
await expectError('anon still cannot read is_platform_admin', () => as('anon', 'select is_platform_admin from public.businesses'), 'permission denied')
await expectError('staff_directory still fails for anon (before: permission denied for is_platform_admin)', () => as('anon', 'select staff_id from public.staff_directory'), 'permission denied')
ok('staff_directory still works for a signed-in staff member', (await as('cash', 'select full_name from public.staff_directory')).rows.map((r) => r.full_name).join() === 'Cash')
ok('an owner still reads and edits their business', (await as('a', `update public.businesses set city = 'Kano' where id = $1 returning city`, [A])).rows[0]?.city === 'Kano')
ok('a staff member still reads their roles', (await as('cash', 'select name from public.roles')).rows.map((r) => r.name).join() === 'Cashier')

// ---- 4. the postcondition stops a migration that would leave anon a privilege -----------------------------------------
// A column grant goes with the table-level REVOKE (PostgreSQL revokes the column privileges of the same kind too).
await db.exec('GRANT UPDATE (name) ON public.businesses TO anon; GRANT REFERENCES (id) ON public.staff TO anon;')
await db.exec(read(FILE))
ok('a column UPDATE or REFERENCES given to anon is removed too', (await db.query(`select has_any_column_privilege('anon', 'public.businesses', 'UPDATE')
  or has_any_column_privilege('anon', 'public.staff', 'REFERENCES') x`)).rows[0].x === false)
// The one thing the REVOKEs leave alone is anon's SELECT on businesses. A table-wide SELECT (every column, the hidden
// ones included) makes the file fail as a whole.
await db.exec('GRANT SELECT ON public.businesses TO anon; GRANT TRUNCATE ON public.roles TO anon;')
await expectError('refuses when anon holds SELECT on the whole businesses table', () => db.exec(read(FILE)), 'anon still holds SELECT on public.businesses')
ok('...and changes nothing (the TRUNCATE granted alongside is still there)', (await db.query(`select has_table_privilege('anon', 'public.roles', 'TRUNCATE') x`)).rows[0].x === true)
// Put production's column grants back (revoking the table SELECT also clears the column SELECTs), then re-run.
await db.exec(`REVOKE SELECT ON public.businesses FROM anon; GRANT SELECT (${grantCols.join(', ')}) ON public.businesses TO anon;`)
await db.exec(read(FILE))
ok('...and once the cause is gone it applies and removes the rest', (await db.query(`select has_table_privilege('anon', 'public.roles', 'TRUNCATE') x`)).rows[0].x === false)
ok('...leaving the column ACLs as they were at the start', (await colAcl()) === colsBefore)

const failed = results.filter((r) => !r).length
console.log(`\n${results.length - failed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
