// Sales corrections become three independent permissions (carehub_20270318_sales_correction_permissions):
// "Process refunds", "Edit sales", "Delete sales" are checked in the database, independent of report / finance
// switches; the Owner keeps full authority; nobody gains a permission when the migration is applied; and, through the
// LIVE roles guard (guard_role_writes, not in the repository, captured from production 2026-12-16 and installed below),
// only people who may manage staff can change a role's switches. See _harness.mjs for scope and limits.
//   node scripts/db-tests/salesPermissions.pglite.mjs
import { ok, expectError, finish, as, sup, db, applyMigrations, USERS } from './_harness.mjs'
import { S, prodA, prodB, line, enc, mk, sale, audits } from './_salesFixture.mjs'

// ---- live-shaped pieces this migration relies on ------------------------------------------------
await db.exec(`
  ALTER TABLE public.products ADD COLUMN IF NOT EXISTS price numeric, ADD COLUMN IF NOT EXISTS wholesale_price numeric;
  -- roles: live policy before this migration (carehub_20260802): any member may read and write.
  ALTER TABLE public.roles ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
  ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "roles of own business" ON public.roles FOR ALL
    USING (business_id IN (SELECT current_business_ids())) WITH CHECK (business_id IN (SELECT current_business_ids()));
  GRANT ALL ON public.roles TO authenticated;
  -- Live can_edit_prices rule (carehub_20270221): owner level, Owner-role staff, or a custom role with canEditPrice.
  CREATE OR REPLACE FUNCTION public.can_edit_prices(p_business_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT public.is_platform_admin() OR public.is_business_owner(p_business_id) OR EXISTS (
      SELECT 1 FROM staff s JOIN roles r ON r.business_id = s.business_id AND r.name = s.role
       WHERE s.business_id = p_business_id AND s.status = 'active' AND lower(s.email) = lower(auth.email())
         AND (r.permissions ->> 'canEditPrice') = 'true') $$;
  GRANT EXECUTE ON FUNCTION public.can_edit_prices(uuid) TO authenticated;
  -- Live definitions of can_manage_staff_as and its helpers (as in staffNotificationAccess.db.test.js, 2026-12-01).
  CREATE OR REPLACE FUNCTION is_platform_admin_email(p_email text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
    SELECT coalesce((SELECT bool_or(is_platform_admin) FROM public.businesses WHERE lower(email) = lower(trim(p_email))), false) $$;
  CREATE OR REPLACE FUNCTION is_business_owner_email(p_email text, p_business_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
    WITH RECURSIVE chain AS (
      SELECT b.id, b.parent_business_id, b.email, 0 AS depth FROM public.businesses b WHERE b.id = p_business_id
      UNION ALL
      SELECT p.id, p.parent_business_id, p.email, c.depth + 1 FROM public.businesses p JOIN chain c ON p.id = c.parent_business_id WHERE c.depth < 10)
    SELECT coalesce(p_email, '') <> '' AND EXISTS (SELECT 1 FROM chain WHERE lower(email) = lower(trim(p_email))) $$;
  CREATE OR REPLACE FUNCTION is_staff_owner_level(p_email text, p_business_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
    SELECT public.is_platform_admin_email(p_email) OR public.is_business_owner_email(p_email, p_business_id) $$;
  CREATE OR REPLACE FUNCTION role_grants_staff_management(p_business_id uuid, p_role text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
    SELECT coalesce((SELECT (r.permissions ->> 'canManageStaff') = 'true' FROM public.roles r WHERE r.business_id = p_business_id AND r.name = p_role LIMIT 1), false) $$;
  CREATE OR REPLACE FUNCTION can_manage_staff_as(p_email text, p_business_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
    SELECT public.is_staff_owner_level(p_email, p_business_id)
        OR EXISTS (SELECT 1 FROM public.staff s WHERE s.business_id = p_business_id AND lower(s.email) = lower(trim(p_email))
                     AND s.status = 'active' AND public.role_grants_staff_management(s.business_id, s.role)) $$;
  -- Live trigger on roles (guard_role_writes), captured from production on 2026-12-16; not in the repository.
  CREATE OR REPLACE FUNCTION public.guard_role_writes() RETURNS trigger LANGUAGE plpgsql AS $$
  declare
    v_actor text := lower(coalesce(auth.email(), ''));
    v_biz uuid := coalesce(new.business_id, old.business_id);
    v_owner_level boolean;
  begin
    if current_user not in ('authenticated', 'anon') then
      if tg_op = 'DELETE' then return old; end if;
      return new;
    end if;
    if not public.can_manage_staff_as(v_actor, v_biz) then
      raise exception 'You do not have permission to manage roles for this business.' using errcode = '42501';
    end if;
    v_owner_level := public.is_staff_owner_level(v_actor, v_biz);
    if tg_op in ('UPDATE', 'DELETE') then
      if tg_op = 'UPDATE' and new.business_id is distinct from old.business_id then
        raise exception 'A role cannot be moved to another business.' using errcode = '42501';
      end if;
      if not v_owner_level and (old.permissions ->> 'canManageStaff') = 'true' then
        raise exception 'Only the business owner can change a role that manages staff.' using errcode = '42501';
      end if;
    end if;
    if tg_op = 'DELETE' then
      return old;
    end if;
    if lower(trim(coalesce(new.name, ''))) in ('', 'owner') then
      raise exception '"Owner" is reserved for the business account — pick a different role name.' using errcode = '42501';
    end if;
    if not v_owner_level and (new.permissions ->> 'canManageStaff') = 'true' then
      raise exception 'Only the business owner can grant "Manage staff".' using errcode = '42501';
    end if;
    return new;
  end $$;
  CREATE TRIGGER guard_role_writes BEFORE INSERT OR DELETE OR UPDATE ON public.roles FOR EACH ROW EXECUTE FUNCTION public.guard_role_writes();
`)
await sup(`update products set price = 100, wholesale_price = 90 where id = $1`, [prodA])
await sup(`update products set price = 250 where id = $1`, [prodB])

// Production order: the refund-with-returns migration, then this one.
await applyMigrations(['carehub_20270301_refund_returns_stock.sql'], { rerun: false })

// A custom role for the cashier (repA1, 'Sales Rep') and the manager ('Regional Manager') BEFORE the migration,
// with report and finance switches on: they must not imply any sales correction.
const salesRepRole = (await sup(`insert into roles (business_id, name, permissions) values ($1, 'Sales Rep', $2) returning id`,
  [S.A, JSON.stringify({ nav: ['pos'], canViewReports: true, canViewFinance: true, canViewCostPrice: true })])).rows[0].id
const mgrRole = (await sup(`insert into roles (business_id, name, permissions) values ($1, 'Regional Manager', $2) returning id`,
  [S.A, JSON.stringify({ nav: ['pos', 'staff'], canManageStaff: true })])).rows[0].id

await applyMigrations(['carehub_20270318_sales_correction_permissions.sql'])

const setPerms = (id, perms) => sup(`update roles set permissions = permissions || $2::jsonb where id = $1`, [id, JSON.stringify(perms)])
const can = (who, action, biz = S.A) => as(who, `select public.can_correct_sales($1, $2) c`, [biz, action]).then((r) => r.rows[0].c)
const editSale = (who, id, items, discount = 0, reason = 'wrong quantity') =>
  as(who, `select public.edit_sale($1, $2::jsonb, $3, null, 'Walk-in', $4) r`, [id, JSON.stringify(items), discount, reason]).then((r) => r.rows[0].r)
const deleteSale = (who, id, reason = 'rung up twice') => as(who, `select public.delete_sale($1, $2) r`, [id, reason]).then((r) => r.rows[0].r)
let seq = 0
const ring = (items, total) => mk('repA1', { txn: 'SP-' + (++seq), total, items: enc(items) })

// ---- nobody gains anything when the migration is applied ------------------------------------------
for (const action of ['refund', 'edit', 'delete']) {
  ok(`the business owner may ${action}`, (await can('a', action)) === true)
  ok(`an Owner-role staff member may ${action}`, (await can('repA2', action)) === true)
  ok(`a cashier with reports, finance and cost switches may NOT ${action}`, (await can('repA1', action)) === false)
  ok(`a manager who manages staff may NOT ${action}`, (await can('mgrA', action)) === false)
  ok(`another business's owner may NOT ${action} here`, (await can('b', action)) === false)
}
ok('an unknown action is false even for the owner', (await can('a', 'approve')) === false)
ok('the platform admin is not a sales owner', (await can('admin', 'edit')) === false)
await expectError('anon cannot call can_correct_sales', () => as('anon', `select public.can_correct_sales($1,'edit')`, [S.A]), '42501')

// ---- each switch is independent --------------------------------------------------------------------
await setPerms(salesRepRole, { canEditSales: true })
ok('"Edit sales" grants edit only', (await can('repA1', 'edit')) === true && (await can('repA1', 'refund')) === false && (await can('repA1', 'delete')) === false)
await setPerms(salesRepRole, { canEditSales: false, canProcessRefunds: true })
ok('"Process refunds" grants refund only', (await can('repA1', 'refund')) === true && (await can('repA1', 'edit')) === false && (await can('repA1', 'delete')) === false)
await setPerms(salesRepRole, { canProcessRefunds: false, canDeleteSales: true })
ok('"Delete sales" grants delete only', (await can('repA1', 'delete')) === true && (await can('repA1', 'edit')) === false && (await can('repA1', 'refund')) === false)
await setPerms(salesRepRole, { canDeleteSales: 'yes' })
ok('only a real true counts (a string "yes" does not)', (await can('repA1', 'delete')) === false)
await setPerms(salesRepRole, { canDeleteSales: false })
await sup(`update staff set status = 'suspended' where id = $1`, [S.repA1])
await setPerms(salesRepRole, { canEditSales: true })
ok('a suspended staff member with the switch may not edit', (await can('repA1', 'edit')) === false)
await sup(`update staff set status = 'active' where id = $1`, [S.repA1])

// ---- edit_sale ---------------------------------------------------------------------------------------
const e1 = await ring([line(prodA, 'Paracetamol', 100, 3)], 300)
await setPerms(salesRepRole, { canEditSales: false })
await expectError('a cashier without "Edit sales" cannot edit', () => editSale('repA1', e1, [line(prodA, 'Paracetamol', 100, 2)]), 'Only the Owner')
ok('...and the sale is unchanged', Number((await sale(e1)).total) === 300)
await setPerms(salesRepRole, { canEditSales: true })
const r1 = await editSale('repA1', e1, [line(prodA, 'Paracetamol', 100, 2)])
ok('with "Edit sales" the cashier can change a quantity', Number(r1.total) === 200 && Number((await sale(e1)).total) === 200, JSON.stringify(r1))
const a1 = (await audits(e1)).find((x) => x.action === 'sale.edited')
ok('the audit row names the staff member, not "owner"', a1 && a1.actor_type === 'staff' && a1.metadata.staff_name === 'Rep One' && a1.metadata.staff_id === S.repA1, JSON.stringify(a1))
await expectError('"Edit sales" does not let the cashier change a price', () => editSale('repA1', e1, [line(prodA, 'Paracetamol', 60, 2)]), 'Edit prices')
ok('...and the refused edit changed nothing', Number((await sale(e1)).total) === 200)
const r2 = await editSale('repA1', e1, [line(prodA, 'Paracetamol', 100, 2), line(prodB, 'Amoxil', 250, 1)])
ok('adding a product at its current price is allowed', Number(r2.total) === 450, JSON.stringify(r2))
const r3 = await editSale('repA1', e1, [line(prodA, 'Paracetamol', 90, 2), line(prodB, 'Amoxil', 250, 1)])
ok('switching a line to the product\'s wholesale price is allowed', Number(r3.total) === 430, JSON.stringify(r3))
await expectError('adding a product at a made-up price is refused', () => editSale('repA1', e1, [line(prodA, 'Paracetamol', 90, 2), line(prodB, 'Amoxil', 1, 1)]), 'Edit prices')
await expectError('a free-text line at a new price is refused', () => editSale('repA1', e1, [line(prodA, 'Paracetamol', 90, 2), { name: 'Bag', price: 50, qty: 1 }]), 'Edit prices')
await setPerms(salesRepRole, { canEditPrice: true })
const r4 = await editSale('repA1', e1, [line(prodA, 'Paracetamol', 60, 2)])
ok('with "Edit prices" as well, the cashier can change a price', Number(r4.total) === 120, JSON.stringify(r4))
await setPerms(salesRepRole, { canEditPrice: false })
const r5 = await editSale('a', e1, [line(prodA, 'Paracetamol', 55, 2)])
const ownerAudit = (await audits(e1)).filter((x) => x.action === 'sale.edited').at(-1)
ok('the Owner edits prices freely and is audited as owner', Number(r5.total) === 110 && ownerAudit.actor_type === 'owner', JSON.stringify(ownerAudit))
await expectError('another business cannot edit (not found, no existence leak)', () => editSale('b', e1, [line(prodA, 'Paracetamol', 55, 1)]), 'Sale not found')

// ---- delete_sale -------------------------------------------------------------------------------------
const d1 = await ring([line(prodA, 'Paracetamol', 100, 1)], 100)
await expectError('"Edit sales" does not allow deleting', () => deleteSale('repA1', d1), 'Only the Owner')
await expectError('a manager cannot delete', () => deleteSale('mgrA', d1), 'Only the Owner')
ok('...the sale still stands', (await sale(d1)).status !== 'deleted')
await setPerms(salesRepRole, { canDeleteSales: true })
const dr = await deleteSale('repA1', d1)
const d1row = await sale(d1)
const da = (await audits(d1)).find((x) => x.action === 'sale.deleted')
ok('with "Delete sales" the cashier deletes: a soft delete, row kept', d1row && d1row.status === 'deleted' && Number(dr.reversed) === 100, JSON.stringify(d1row))
ok('the deletion is audited with the staff member', da && da.actor_type === 'staff' && da.metadata.staff_name === 'Rep One', JSON.stringify(da))
await expectError('a deleted sale cannot be deleted again', () => deleteSale('repA1', d1), 'Only a completed sale')

// ---- roles: the live guard decides who may hand out the switches (this migration does not touch it) ----------
const roleRow = () => sup(`select permissions from roles where id = $1`, [salesRepRole]).then((r) => r.rows[0].permissions)
const NO_ROLES = 'You do not have permission to manage roles'
await expectError('a cashier cannot grant their own role "Process refunds"',
  () => as('repA1', `update roles set permissions = permissions || '{"canProcessRefunds": true}' where id = $1`, [salesRepRole]), NO_ROLES)
ok('...and the role is unchanged', (await roleRow()).canProcessRefunds !== true)
await expectError('a cashier cannot create a role', () => as('repA1', `insert into roles (business_id, name, permissions) values ($1, 'Boss', '{"canDeleteSales": true}')`, [S.A]), NO_ROLES)
await expectError('a cashier cannot delete a role', () => as('repA1', `delete from roles where id = $1`, [mgrRole]), NO_ROLES)
await as('mgrA', `update roles set permissions = permissions || '{"canProcessRefunds": true}' where id = $1`, [salesRepRole])
ok('a staff manager ("Manage staff") can give a role "Process refunds"', (await roleRow()).canProcessRefunds === true)
await expectError('a staff manager cannot grant "Manage staff"',
  () => as('mgrA', `update roles set permissions = permissions || '{"canManageStaff": true}' where id = $1`, [salesRepRole]), 'Only the business owner')
await as('a', `update roles set permissions = permissions || '{"canProcessRefunds": false}' where id = $1`, [salesRepRole])
ok('the owner can change a role', (await roleRow()).canProcessRefunds === false)
await expectError('a role cannot be moved to another business', () => as('a', `update roles set business_id = $2 where id = $1`, [salesRepRole, S.B]))
ok('...and it stays in its business', (await sup(`select business_id from roles where id = $1`, [salesRepRole])).rows[0].business_id === S.A)
const other = await as('b', `update roles set permissions = '{}' where id = $1 returning id`, [salesRepRole])
ok('another business\'s owner does not even see the role', other.rows.length === 0 && (await roleRow()).canProcessRefunds === false)
ok('this migration adds no roles trigger of its own (only the live guard is there)',
  (await sup(`select string_agg(tgname::text, ',') t from pg_trigger where tgrelid = 'public.roles'::regclass and not tgisinternal`)).rows[0].t === 'guard_role_writes')

void USERS
finish()
