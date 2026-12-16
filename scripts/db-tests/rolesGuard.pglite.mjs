// The guard on the `roles` table (carehub_20270322_roles_guard_capture, CODE_AUDIT A121): guard_role_writes and the
// five helpers it calls, captured unchanged from production on 2026-12-16. Proves (1) the migration is the production
// definition (body md5, settings, grants, trigger text), (2) it refuses to run on a database without the baseline
// tables, and (3) the guard's rules. See _harness.mjs for scope and limits.
//   node scripts/db-tests/rolesGuard.pglite.mjs
import fs from 'node:fs'
import { ok, expectError, finish, as, sup, db, applyMigrations, migrationPath, seedStaff, USERS } from './_harness.mjs'

const MIGRATION = 'carehub_20270322_roles_guard_capture.sql'

// ---- preconditions: no roles table yet -> refuses, naming what is missing, and creates nothing ------------------
await expectError('refuses to run without the baseline roles table', () => db.exec(fs.readFileSync(migrationPath(MIGRATION), 'utf8')), 'missing roles.business_id, roles.name, roles.permissions')
ok('...and creates nothing', (await sup(`select count(*)::int n from pg_proc where proname = 'can_manage_staff_as'`)).rows[0].n === 0)

// ---- the live shape of roles: its only policy lets every member read and write (carehub_20260802) ---------------
await db.exec(`
  CREATE TABLE public.roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, name text, permissions jsonb);
  ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "roles of own business" ON public.roles FOR ALL
    USING (business_id IN (SELECT current_business_ids())) WITH CHECK (business_id IN (SELECT current_business_ids()));
  GRANT ALL ON public.roles TO authenticated;
  -- Supabase grants EXECUTE on new functions to anon/authenticated/service_role by default; reproduce that so the
  -- migration's REVOKE is what removes anon.
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
`)
await applyMigrations([MIGRATION])

// ---- 1. identical to production ------------------------------------------------------------------------------
// Fingerprints taken from production (szdybxmgmhndoytqanfb) on 2026-12-16, before this migration existed.
const LIVE = {
  can_manage_staff_as: ['184a0fac5ca59c4b1daff038da8c45c2', true, 's'],
  guard_role_writes: ['4cae6ea42fbd4dccff74960f07558393', false, 'v'],
  is_business_owner_email: ['2c03941dba43ed4db3c98fbad88ababe', true, 's'],
  is_platform_admin_email: ['92ea4b87fbb4fd3b0b758c6e50aeb325', true, 's'],
  is_staff_owner_level: ['c9223a742c3b8c34cd8e066119a2f63d', true, 's'],
  role_grants_staff_management: ['16114b064b56ef82b8838b06891e04b7', true, 's'],
}
const fns = (await sup(`select proname, md5(prosrc) m, prosecdef, provolatile, proconfig::text cfg, p.oid::regprocedure::text sig
  from pg_proc p where pronamespace = 'public'::regnamespace and proname = any($1)`, [Object.keys(LIVE)])).rows
ok('all six functions exist exactly once', fns.length === 6, fns.map((f) => f.sig).join())
for (const f of fns) {
  const [md5, definer, vol] = LIVE[f.proname]
  ok(`${f.proname}: body identical to production`, f.m === md5, f.m)
  ok(`${f.proname}: ${definer ? 'SECURITY DEFINER' : 'invoker'}, volatility and pinned search_path as in production`,
    f.prosecdef === definer && f.provolatile === vol && f.cfg === '{"search_path=public, pg_temp"}', `${f.prosecdef} ${f.provolatile} ${f.cfg}`)
}
const HELPERS = ['is_platform_admin_email(text)', 'is_business_owner_email(text,uuid)', 'is_staff_owner_level(text,uuid)',
  'role_grants_staff_management(uuid,text)', 'can_manage_staff_as(text,uuid)']
for (const h of HELPERS) {
  const g = (await sup(`select has_function_privilege('anon', $1, 'execute') anon, has_function_privilege('authenticated', $1, 'execute') auth,
    has_function_privilege('service_role', $1, 'execute') svc,
    exists (select 1 from aclexplode((select proacl from pg_proc where oid = $1::regprocedure)) a where a.grantee = 0) pub`, ['public.' + h])).rows[0]
  ok(`${h}: executable by authenticated and service_role only (not anon, not PUBLIC)`, g.auth && g.svc && !g.anon && !g.pub, JSON.stringify(g))
}
const trg = (await sup(`select tgname, pg_get_triggerdef(oid) d from pg_trigger where tgrelid = 'public.roles'::regclass and not tgisinternal`)).rows
ok('one trigger on roles, defined as in production',
  trg.length === 1 && trg[0].d === 'CREATE TRIGGER guard_role_writes BEFORE INSERT OR DELETE OR UPDATE ON public.roles FOR EACH ROW EXECUTE FUNCTION guard_role_writes()', trg.map((t) => t.d).join(' | '))
await expectError('the trigger function cannot be called directly', () => as('repA1', 'select public.guard_role_writes()'), 'trigger')

// ---- 2. the guard's rules -------------------------------------------------------------------------------------
const S = await seedStaff()
const branch = (await sup(`insert into businesses (email, name, parent_business_id) values ('branch@a.test', 'A Branch', $1) returning id`, [S.A])).rows[0].id
const role = (who, name, perms, biz = S.A) =>
  as(who, 'insert into roles (business_id, name, permissions) values ($1, $2, $3) returning id', [biz, name, JSON.stringify(perms)]).then((r) => r.rows[0]?.id)

// The owner sets up a staff-manager role for the manager; the reps have a plain role.
const mgrRole = await role('a', 'Regional Manager', { canManageStaff: true, nav: ['staff'] })
ok('the owner can create a role that manages staff', !!mgrRole)
const repRole = await role('a', 'Sales Rep', { nav: ['pos'] })
ok('the owner can create a plain role', !!repRole)

// A member who may not manage staff.
await expectError('a cashier cannot create a role', () => role('repA1', 'Self Made', { canProcessRefunds: true }), 'You do not have permission to manage roles')
await expectError('a cashier cannot give their own role a switch', () => as('repA1', `update roles set permissions = permissions || '{"canProcessRefunds": true}' where id = $1`, [repRole]), 'You do not have permission to manage roles')
await expectError('a cashier cannot delete a role', () => as('repA1', 'delete from roles where id = $1', [repRole]), 'You do not have permission to manage roles')
ok('...and the role is unchanged', (await sup('select permissions from roles where id = $1', [repRole])).rows[0].permissions.canProcessRefunds === undefined)

// A staff manager who is not owner level.
const refundRole = await role('mgrA', 'Senior Cashier', { canProcessRefunds: true })
ok('a staff manager can create a role with ordinary switches', !!refundRole)
ok('a staff manager can change a plain role', (await as('mgrA', `update roles set permissions = permissions || '{"canEditSales": true}' where id = $1 returning id`, [repRole])).rows.length === 1)
await expectError('a staff manager cannot grant "Manage staff" on a new role', () => role('mgrA', 'Deputy', { canManageStaff: true }), 'Only the business owner can grant "Manage staff"')
await expectError('a staff manager cannot grant "Manage staff" on an existing role', () => as('mgrA', `update roles set permissions = permissions || '{"canManageStaff": true}' where id = $1`, [repRole]), 'Only the business owner can grant "Manage staff"')
await expectError('a staff manager cannot change a role that manages staff (even their own)', () => as('mgrA', `update roles set permissions = permissions || '{"canDeleteSales": true}' where id = $1`, [mgrRole]), 'Only the business owner can change a role that manages staff')
await expectError('a staff manager cannot delete a role that manages staff', () => as('mgrA', 'delete from roles where id = $1', [mgrRole]), 'Only the business owner can change a role that manages staff')
ok('a staff manager can delete a plain role', (await as('mgrA', 'delete from roles where id = $1 returning id', [refundRole])).rows.length === 1)

// Names and businesses.
for (const n of ['Owner', ' owner ', 'OWNER', '']) {
  await expectError(`the name ${JSON.stringify(n)} is refused, even for the owner`, () => role('a', n, {}), '"Owner" is reserved')
}
await expectError('a role cannot be handed to a business the actor does not manage', () => as('a', 'update roles set business_id = $2 where id = $1', [repRole, S.B]), 'You do not have permission to manage roles')
// The owner of A also owns its branch, so this reaches the guard's own "move" rule (made visible to the branch
// through a membership row so RLS lets the UPDATE through).
await sup(`insert into staff (business_id, email, role, full_name) values ($1, 'a@x.test', 'Owner', 'Owner of A')`, [branch])
await expectError('a role cannot be moved to another business, even between businesses the actor owns', () => as('a', 'update roles set business_id = $2 where id = $1', [repRole, branch]), 'A role cannot be moved to another business')
await sup(`delete from staff where business_id = $1 and email = 'a@x.test'`, [branch])
await expectError('another business\'s owner cannot create a role here', () => role('b', 'Planted', { canManageStaff: true }), '42501')
ok('another business\'s owner cannot see or change this business\'s roles', (await as('b', `update roles set name = 'X' where business_id = $1 returning id`, [S.A])).rows.length === 0)
await expectError('a signed-in stranger cannot create a role', () => role('outsider', 'Planted', {}), '42501')
await expectError('anonymous cannot write roles', () => role('anon', 'Planted', {}), '42501')

// Who counts as owner level / staff manager.
// (Reaching a branch's rows through the API also needs the roles RLS policy; the guard only ranks the actor.)
ok('the owner of a parent business is owner level for its branch', (await sup('select public.is_staff_owner_level($1, $2) v', [USERS.a.email, branch])).rows[0].v === true)
ok('...but the owner of a branch is not owner level for the parent', (await sup(`select public.is_staff_owner_level('branch@a.test', $1) v`, [S.A])).rows[0].v === false)
// (A platform admin still needs the roles RLS policy to reach a business's rows; the guard only ranks them.)
ok('a platform admin is owner level for the guard', (await sup('select public.is_staff_owner_level($1, $2) v', [USERS.admin.email, S.A])).rows[0].v === true)
ok('owner-level checks ignore case and surrounding spaces in the email', (await sup('select public.can_manage_staff_as($1, $2) v', ['  A@X.TEST ', S.A])).rows[0].v === true)
ok('an empty email is never an owner', (await sup(`select public.is_business_owner_email('', $1) v`, [S.A])).rows[0].v === false)
await sup(`update staff set status = 'inactive' where id = $1`, [S.mgrA])
await expectError('a staff manager who has been deactivated can no longer change roles', () => role('mgrA', 'After Leaving', {}), 'You do not have permission to manage roles')
await sup(`update staff set status = 'active' where id = $1`, [S.mgrA])
ok('a staff member of another business with a managing role there is not a manager here',
  (await sup(`select public.can_manage_staff_as($1, $2) v`, [USERS.repB1.email, S.A])).rows[0].v === false)

// Server-side writes (service role, migrations) are not the guard's business.
ok('server-side writes pass the guard', (await sup(`insert into roles (business_id, name, permissions) values ($1, 'Seeded', '{"canManageStaff": true}') returning id`, [S.A])).rows.length === 1)

finish()
