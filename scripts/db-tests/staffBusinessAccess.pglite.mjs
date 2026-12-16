// Access rules on staff and businesses captured from production (carehub_20270323_staff_business_access_capture,
// CODE_AUDIT A128): the trigger guard_staff_writes, five policies, is_platform_admin() and staff_email_conflict().
// Proves (1) the migration equals production (function bodies by md5, settings, grants, policy text, trigger text),
// (2) it refuses to run without what it needs and re-runs cleanly, (3) the guard and the policies behave.
// Builds the real chain from repository files on its own database (the shared _harness.mjs makes its own simplified
// businesses/staff): the baseline, the two later columns these rules read, current_business_ids from
// carehub_20261219, carehub_20270322 (roles guard helpers), carehub_20270314 (guard function), then this migration.
//   node scripts/db-tests/staffBusinessAccess.pglite.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'

const MIG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'migrations') + '/'
const FILE = 'carehub_20270323_staff_business_access_capture.sql'
const read = (f) => fs.readFileSync(MIG + f, 'utf8')

const results = []
const ok = (name, cond, extra) => { results.push(!!cond); console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond || extra === undefined ? '' : '  -> ' + extra}`) }
const expectError = async (name, fn, text) => {
  try { await fn(); ok(name, false, 'expected an error, got none') } catch (e) { ok(name, !text || String(e.message).includes(text) || e.code === text, e.message) }
}
// One CREATE FUNCTION statement, as written in a migration file.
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
  -- Supabase's defaults: API roles get every privilege on new tables and EXECUTE on new functions.
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
`)
await db.exec(read('carehub_20260727_baseline_businesses_staff_roles.sql'))
// The two later columns these rules read, as their migrations add them (definitions checked against production by
// coreTablesBaseline.pglite.mjs).
await db.exec(`ALTER TABLE businesses ADD COLUMN IF NOT EXISTS branch_depth_limit integer DEFAULT 5;
  ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS owns_login boolean NOT NULL DEFAULT false;`)
await db.exec(fnFrom('carehub_20261219_staff_offboarding_and_scope.sql', 'current_business_ids'))

// ---- 0. preconditions: without guard_staff_writes() it refuses and changes nothing ------------------------------
await expectError('refuses to run without guard_staff_writes()', () => db.exec(read(FILE)), 'missing public.guard_staff_writes()')
ok('...and creates nothing', (await db.query(`select count(*)::int n from pg_proc where proname in ('is_platform_admin', 'staff_email_conflict')`)).rows[0].n === 0)

await db.exec(read('carehub_20270322_roles_guard_capture.sql'))
await db.exec(read('carehub_20270314_staff_reactivation.sql'))
for (const pass of ['applies', 're-runs cleanly']) {
  try { await db.exec(read(FILE)); ok(`migration ${pass}`, true) } catch (e) { ok(`migration ${pass}`, false, e.message) }
}

// ---- 1. identical to production (read 2026-12-16) ----------------------------------------------------------------
const LIVE_FN = {
  is_platform_admin: { md5: 'c369f6dcbdfef67352acf3441b7299fe', definer: true, vol: 's', cfg: '{search_path=public}', exec: ['authenticated', 'service_role'] },
  staff_email_conflict: { md5: '1bfe149dec8e6a3958bcaa5bde981738', definer: true, vol: 's', cfg: '{"search_path=public, pg_temp"}', exec: ['service_role'] },
}
for (const [name, want] of Object.entries(LIVE_FN)) {
  const f = (await db.query(`select md5(prosrc) m, prosecdef d, provolatile v, proconfig::text cfg, oid::regprocedure::text sig,
      pg_get_function_arguments(oid) args from pg_proc where proname = $1 and pronamespace = 'public'::regnamespace`, [name])).rows
  ok(`${name}: exactly one definition, body identical to production`, f.length === 1 && f[0].m === want.md5, f.map((x) => x.m).join())
  ok(`${name}: security definer, volatility and search_path as in production`, f[0].d === want.definer && f[0].v === want.vol && f[0].cfg === want.cfg, `${f[0].d} ${f[0].v} ${f[0].cfg}`)
  const can = {}
  for (const r of ['anon', 'authenticated', 'service_role']) can[r] = (await db.query(`select has_function_privilege($1, $2, 'execute') x`, [r, f[0].sig])).rows[0].x
  const pub = (await db.query(`select exists (select 1 from aclexplode((select proacl from pg_proc where oid = $1::regprocedure)) a where a.grantee = 0) x`, [f[0].sig])).rows[0].x
  ok(`${name}: executable by ${want.exec.join(' and ')} only, as in production`,
    !pub && Object.entries(can).every(([r, x]) => x === want.exec.includes(r)), JSON.stringify({ ...can, public: pub }))
}
ok('staff_email_conflict keeps its default for the ignored staff id', (await db.query(`select pg_get_function_arguments('public.staff_email_conflict(uuid,text,uuid)'::regprocedure) a`)).rows[0].a === 'p_business_id uuid, p_email text, p_ignore_staff_id uuid DEFAULT NULL::uuid')
const LIVE_POL = {
  'businesses|own business row': ['*', '{authenticated}', '((lower(email) = lower(( SELECT auth.email() AS email))) OR is_platform_admin())', '((lower(email) = lower(( SELECT auth.email() AS email))) OR is_platform_admin())'],
  'businesses|authenticated view own business': ['r', '{authenticated}', '((lower(email) = lower(( SELECT auth.email() AS email))) OR is_platform_admin())', null],
  'businesses|public can view active visible businesses': ['r', '{public}', "((status = 'active'::text) AND (visible_on_carefind = true))", null],
  'staff|staff of own business': ['*', '{public}', '((business_id IN ( SELECT current_business_ids() AS current_business_ids)) OR is_platform_admin())', '((business_id IN ( SELECT current_business_ids() AS current_business_ids)) OR is_platform_admin())'],
  'staff|authenticated staff view own business': ['r', '{authenticated}', '((lower(email) = lower(( SELECT auth.email() AS email))) OR (business_id IN ( SELECT current_business_ids() AS current_business_ids)) OR is_platform_admin())', null],
}
const pols = (await db.query(`select c.relname || '|' || p.polname k, p.polcmd::text cmd, p.polpermissive perm,
    array(select coalesce(r.rolname, 'public') from unnest(p.polroles) x left join pg_roles r on r.oid = x)::text roles,
    pg_get_expr(p.polqual, p.polrelid) q, pg_get_expr(p.polwithcheck, p.polrelid) wc
  from pg_policy p join pg_class c on c.oid = p.polrelid where c.relname in ('businesses', 'staff') order by 1`)).rows
ok('exactly the five policies (no duplicates on re-run)', pols.map((p) => p.k).join() === Object.keys(LIVE_POL).sort().join(), pols.map((p) => p.k).join())
for (const p of pols) {
  const [cmd, roles, q, wc] = LIVE_POL[p.k] || []
  ok(`policy ${p.k.replace('|', ' / ')}: command, roles, USING and WITH CHECK as in production`,
    p.perm && p.cmd === cmd && p.roles === roles && p.q === q && p.wc === wc, JSON.stringify(p))
}
const trg = (await db.query(`select pg_get_triggerdef(oid) d from pg_trigger where tgrelid = 'public.staff'::regclass and not tgisinternal`)).rows
ok('the staff guard trigger is defined as in production',
  trg.length === 1 && trg[0].d === 'CREATE TRIGGER guard_staff_writes BEFORE INSERT OR DELETE OR UPDATE ON public.staff FOR EACH ROW EXECUTE FUNCTION guard_staff_writes()', trg.map((t) => t.d).join(' | '))

// An existing policy of the same name is left as it is (production: never replaced).
await db.exec(`ALTER POLICY "public can view active visible businesses" ON public.businesses USING (status = 'active'); ${read(FILE)}`)
ok('a policy that already exists is never replaced', (await db.query(`select pg_get_expr(polqual, polrelid) q from pg_policy where polname = 'public can view active visible businesses'`)).rows[0].q === "(status = 'active'::text)")
await db.exec(`ALTER POLICY "public can view active visible businesses" ON public.businesses USING ((status = 'active'::text) AND (visible_on_carefind = true))`)

// ---- 2. behaviour, through the API roles ---------------------------------------------------------------------------
const USERS = {
  admin: 'admin@x.test', a: 'a@x.test', b: 'b@x.test', mgr: 'mgr@a.test', cash: 'cash@a.test', cash2: 'cash2@a.test', repB: 'rep@b.test', nobody: 'nobody@z.test',
}
const as = async (who, sql, params) => {
  await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claims', '${who === 'anon' ? '' : JSON.stringify({ sub: '00000000-0000-0000-0000-000000000001', email: USERS[who] })}', false);`)
  await db.exec(who === 'anon' ? 'SET ROLE anon' : 'SET ROLE authenticated')
  try { return await db.query(sql, params) } finally { await db.exec('RESET ROLE') }
}
const sup = (sql, params) => db.query(sql, params)
const A = (await sup(`insert into businesses (name, owner, email, status, visible_on_carefind) values ('A', 'Owner A', 'a@x.test', 'active', true) returning id`)).rows[0].id
const B = (await sup(`insert into businesses (name, owner, email, status, visible_on_carefind) values ('B', 'Owner B', 'b@x.test', 'active', false) returning id`)).rows[0].id
await sup(`insert into businesses (name, owner, email, is_platform_admin) values ('Platform', 'Admin', 'admin@x.test', true)`)
await sup(`insert into roles (business_id, name, permissions) values ($1, 'Manager', '{"canManageStaff": true}'), ($1, 'Cashier', '{"nav": ["pos"]}')`, [A])
const staff = async (biz, email, role, status = 'active') => (await sup(`insert into staff (business_id, full_name, email, role, status) values ($1, $2, $2, $3, $4) returning id`, [biz, email, role, status])).rows[0].id
const MGR = await staff(A, USERS.mgr, 'Manager')
const CASH = await staff(A, USERS.cash, 'Cashier')
const CASH2 = await staff(A, USERS.cash2, 'Cashier')
const REPB = await staff(B, USERS.repB, 'Cashier')

// Policies.
ok('anonymous visitors see only active, listed businesses', (await as('anon', 'select name from businesses order by name')).rows.map((r) => r.name).join() === 'A')
ok('an owner sees their own business row', (await as('a', 'select name from businesses order by name')).rows.map((r) => r.name).join() === 'A')
ok('a platform admin sees every business', (await as('admin', 'select count(*)::int n from businesses')).rows[0].n === 3)
ok('a staff member sees their colleagues, not another business\'s staff', (await as('cash', 'select email from staff order by email')).rows.map((r) => r.email).join() === 'cash2@a.test,cash@a.test,mgr@a.test')
ok('another business sees none of them', (await as('repB', 'select email from staff')).rows.map((r) => r.email).join() === 'rep@b.test')
ok('an owner sees their staff', (await as('a', 'select count(*)::int n from staff')).rows[0].n === 3)
ok('anonymous sees no staff', (await as('anon', 'select count(*)::int n from staff').then((r) => r.rows[0].n, () => 0)) === 0)
await expectError('anonymous cannot call is_platform_admin()', () => as('anon', 'select public.is_platform_admin()'), 'permission denied')
await expectError('a signed-in user cannot call staff_email_conflict() (no email oracle)', () => as('cash', `select public.staff_email_conflict($1, 'a@x.test')`, [A]), 'permission denied')

// The guard.
await expectError('a cashier cannot change a colleague\'s role', () => as('cash', `update staff set role = 'Manager' where id = $1`, [CASH2]), 'You do not have permission to manage staff')
await expectError('a cashier cannot change their own role', () => as('cash', `update staff set role = 'Manager' where id = $1`, [CASH]), 'You do not have permission to manage staff')
await expectError('nobody adds staff through the API, even the owner', () => as('a', `insert into staff (business_id, full_name, email) values ($1, 'X', 'x@a.test')`, [A]), 'added by invitation')
await expectError('nobody deletes staff through the API, even the owner', () => as('a', 'delete from staff where id = $1', [CASH2]), 'removed with "Remove"')
ok('a staff manager can change a cashier\'s phone and deactivate them', (await as('mgr', `update staff set phone = '0801', status = 'inactive' where id = $1 returning id`, [CASH2])).rows.length === 1)
await expectError('a staff manager cannot give a role that manages staff', () => as('mgr', `update staff set role = 'Manager' where id = $1`, [CASH]), 'Only the business owner can assign a role that manages staff')
await expectError('a staff manager cannot change their own membership', () => as('mgr', `update staff set phone = '1' where id = $1`, [MGR]), 'You cannot change or remove your own staff membership')
await expectError('a staff member\'s email cannot be edited', () => as('a', `update staff set email = 'new@a.test' where id = $1`, [CASH]), 'cannot be edited')
// The guard checks the business the row would belong to, which A's owner does not manage.
await expectError('a staff member cannot be moved to another business', () => as('a', 'update staff set business_id = $2 where id = $1', [CASH, B]), 'You do not have permission to manage staff')
await expectError('"Owner" cannot be assigned to staff', () => as('a', `update staff set role = 'Owner' where id = $1`, [CASH]), '"Owner" is the business account')
ok('the owner can give a role that manages staff', (await as('a', `update staff set role = 'Manager' where id = $1 returning id`, [CASH])).rows.length === 1)
await expectError('...but a staff manager cannot then change that person', () => as('mgr', `update staff set phone = '2' where id = $1`, [CASH]), 'Only the business owner can change a staff member who manages staff')
// Reactivation, through staff_reactivation_conflict -> staff_email_conflict.
ok('a manager can reactivate a staff member whose email is free', (await as('mgr', `update staff set status = 'active' where id = $1 returning id`, [CASH2])).rows.length === 1)
await sup(`update staff set status = 'inactive' where id = $1`, [CASH2])
await sup(`insert into businesses (name, owner, email) values ('Taken', 'X', 'cash2@a.test')`)
await expectError('reactivation is refused when the email has since become a business login', () => as('mgr', `update staff set status = 'active' where id = $1`, [CASH2]), 'business owner\'s CareHub login')
const inv = await staff(A, 'inv@a.test', 'Cashier', 'invited')
await expectError('an invitation cannot be made active by anyone but the invitee', () => as('a', `update staff set status = 'active' where id = $1`, [inv]), 'only when the invitee accepts')
ok('server-side code (service role, migrations) passes the guard', (await sup(`update staff set role = 'Manager', status = 'active' where id = $1 returning id`, [inv])).rows.length === 1)

const failed = results.filter((r) => !r).length
console.log(`\n${results.length - failed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
