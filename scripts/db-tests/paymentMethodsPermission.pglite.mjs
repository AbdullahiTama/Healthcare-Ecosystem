// "Manage payment methods" (carehub_20270450): the Owner, or a custom role with the switch, whatever the role is called.
//   node scripts/db-tests/paymentMethodsPermission.pglite.mjs
import { ok, expectError, finish, as, sup, applyMigrations, USERS } from './_harness.mjs'
import { S } from './_salesFixture.mjs'
import './_salePaymentsFixture.mjs'

const BUILTIN = ['Cash', 'Transfer', 'POS', 'Split', 'Credit'].map((b) => ({ builtin: b, main: true }))
const save = (who, biz = S.A) => as(who, 'select * from public.save_pos_payment_methods($1, $2::jsonb)', [biz, JSON.stringify(BUILTIN)]).then((r) => r.rows)
const may = (who, biz = S.A) => as(who, 'select public.can_manage_payment_methods($1) r', [biz]).then((r) => r.rows[0].r)
const roleOf = async (who) => (await sup('select role from staff where email = $1', [USERS[who].email])).rows[0].role
const grant = async (role, permissions) => {
  await sup('delete from roles where business_id = $1 and name = $2', [S.A, role])
  await sup('insert into roles (business_id, name, permissions) values ($1, $2, $3::jsonb)', [S.A, role, JSON.stringify(permissions)])
}

ok('before: a manager may save by the name of the role', (await save('mgrA')).length === 5)
// Applied twice by the harness: the second run must change nothing.
await applyMigrations(['carehub_20270450_payment_methods_permission.sql'])

const manager = await roleOf('mgrA')
const cashier = await roleOf('repA1')
ok('the Owner saves', await may('a') && (await save('a')).length === 5)
await expectError('the name "manager" is no longer enough', () => save('mgrA'), '42501')
await expectError('and the refusal names the switch', () => save('mgrA'), 'Manage payment methods')
await grant(manager, { canManagePaymentMethods: true })
ok('a manager with the switch saves', await may('mgrA') && (await save('mgrA')).length === 5)
await expectError('a cashier without it is refused', () => save('repA1'), '42501')
await grant(cashier, { canManagePaymentMethods: true })
ok('any role with the switch saves', (await save('repA1')).length === 5)
for (const v of [false, null, 'yes', 1]) {
  await grant(cashier, { canManagePaymentMethods: v })
  ok(`the value ${JSON.stringify(v)} grants nothing`, !(await may('repA1')))
}
await grant(cashier, { canViewSettings: true, canManageStaff: true, canEditPrice: true })
await expectError('no other switch implies it', () => save('repA1'), '42501')
await grant(cashier, { canManagePaymentMethods: true })
await expectError('not in another business', () => save('repA1', S.B), '42501')
await expectError('nor may another owner', () => save('b'), '42501')
await sup(`update staff set status = 'inactive' where business_id = $1 and role = $2`, [S.A, cashier])
await expectError('nor inactive staff', () => save('repA1'), '42501')
const anon = (await sup(`select has_function_privilege('anon', 'public.can_manage_payment_methods(uuid)', 'execute') a, has_function_privilege('anon', 'public.save_pos_payment_methods(uuid, jsonb)', 'execute') b`)).rows[0]
ok('neither function is open to anonymous callers', !anon.a && !anon.b)
finish()
