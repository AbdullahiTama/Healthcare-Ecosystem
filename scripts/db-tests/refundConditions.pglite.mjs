// Refund accounting (carehub_20270319_refund_return_conditions): each returned item has a condition and a fate;
// saleable goods are restocked through the ledger, damaged / expired goods are recorded as written off and never
// re-enter stock; the historical unit cost and the share of the refund are recorded; existing refund returns are
// backfilled from the ledger only; "Process refunds" is a permission of its own. See _harness.mjs for scope and limits.
//   node scripts/db-tests/refundConditions.pglite.mjs
import { ok, expectError, finish, as, sup, db, applyMigrations } from './_harness.mjs'
import { S, prodA, prodB, prodSvc, stock, line, enc, mk, sale, net, audits } from './_salesFixture.mjs'

// ---- live-shaped pieces: product cost, the cost-price permission, sale_costs, roles RLS ----------------------
await db.exec(`
  ALTER TABLE public.products ADD COLUMN IF NOT EXISTS cost_price numeric, ADD COLUMN IF NOT EXISTS price numeric,
    ADD COLUMN IF NOT EXISTS wholesale_price numeric;
  CREATE OR REPLACE FUNCTION public.can_view_cost_price(p_business_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT public.is_business_owner(p_business_id) OR EXISTS (
      SELECT 1 FROM staff s JOIN roles r ON r.business_id = s.business_id AND r.name = s.role
       WHERE s.business_id = p_business_id AND s.status = 'active' AND lower(s.email) = lower(auth.email())
         AND (r.permissions ->> 'canViewCostPrice') = 'true') $$;
  GRANT EXECUTE ON FUNCTION public.can_view_cost_price(uuid) TO authenticated;
  CREATE OR REPLACE FUNCTION public.can_edit_prices(p_business_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT public.is_business_owner(p_business_id) $$;
  CREATE OR REPLACE FUNCTION public.can_manage_staff_as(p_email text, p_business_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT EXISTS (SELECT 1 FROM businesses b WHERE b.id = p_business_id AND lower(b.email) = lower(trim(p_email))) $$;
`)
await sup(`update products set cost_price = 700 where id = $1`, [prodA])
await sup(`update products set cost_price = 150 where id = $1`, [prodB])
await applyMigrations(['carehub_20270226_sale_costs.sql', 'carehub_20270301_refund_returns_stock.sql'], { rerun: false })

const refund = (who, saleId, amount, returns, key = null, method = 'Cash', reason = 'items returned') =>
  as(who, `select public.refund_sale($1, $2, $3, $4, $5::jsonb, $6) r`,
    [saleId, amount, method, reason, returns === undefined ? null : JSON.stringify(returns), key]).then((x) => x.rows[0].r)
const lines = (saleId) => sup(`select * from sale_return_lines where sale_id = $1 order by created_at, product_name, condition`, [saleId]).then((x) => x.rows)
const moves = (saleId) => sup(`select * from stock_movements where source_type = 'sale_refund' and source_id = $1`, [String(saleId)]).then((x) => x.rows)
let seq = 0
const ring = (items, total, extra = {}) => mk('repA1', { txn: 'RC-' + (++seq), total, items: enc(items), ...extra })

// ---- a refund made BEFORE this migration (restocked through the ledger) -------------------------------------
const pre = await ring([line(prodA, 'Paracetamol', 1000, 3)], 3000)
await refund('a', pre, 1000, [{ product_id: prodA, qty: 1 }])
const preMoneyOnly = await ring([line(prodA, 'Paracetamol', 1000, 1)], 1000)
await refund('a', preMoneyOnly, 400, [])

await applyMigrations(['carehub_20270318_sales_correction_permissions.sql', 'carehub_20270319_refund_return_conditions.sql'])

// ---- backfill: from the ledger only, nothing invented -------------------------------------------------------
const bf = await lines(pre)
ok('the earlier refund return is backfilled once (also after re-running the migration)', bf.length === 1, JSON.stringify(bf))
ok('...as saleable / restocked, with its ledger rows, staff and the cost recorded when it was sold',
  bf[0].condition === 'saleable' && bf[0].disposition === 'restocked' && bf[0].backfilled === true && bf[0].qty === 1
  && bf[0].stock_movement_ids.length === 1 && Number(bf[0].unit_cost) === 700 && bf[0].cost_basis === 'sold', JSON.stringify(bf[0]))
ok('...and its money split is left unknown (NULL), not invented', bf[0].refund_amount === null)
ok('a money-only refund gets no return line', (await lines(preMoneyOnly)).length === 0)

// ---- 1. full refund, saleable return: restocked, cost recorded --------------------------------------------
const s1 = await ring([line(prodA, 'Paracetamol', 5000, 1)], 5000)
let base = await stock(prodA)
let r = await refund('a', s1, 5000, [{ product_id: prodA, qty: 1, condition: 'saleable' }])
let l = await lines(s1)
ok('saleable: stock goes back up by 1', (await stock(prodA)) === base + 1)
ok('saleable: one line, restocked, linked to its ledger row, cost 700, whole refund',
  l.length === 1 && l[0].disposition === 'restocked' && l[0].stock_movement_ids.length === 1 && Number(l[0].unit_cost) === 700
  && Number(l[0].refund_amount) === 5000 && l[0].refund_payment_id === r.payment_id && l[0].staff_name, JSON.stringify(l))
ok('the result lists the condition and disposition', r.returned[0].condition === 'saleable' && r.returned[0].disposition === 'restocked', JSON.stringify(r))

// ---- 2. damaged return: no stock movement, written off -----------------------------------------------------
const s2 = await ring([line(prodA, 'Paracetamol', 5000, 1)], 5000)
base = await stock(prodA)
r = await refund('a', s2, 5000, [{ product_id: prodA, qty: 1, condition: 'damaged' }])
l = await lines(s2)
ok('damaged: stock does NOT change', (await stock(prodA)) === base)
ok('damaged: no ledger row for the refund', (await moves(s2)).length === 0)
ok('damaged: one line, written off, cost still recorded', l.length === 1 && l[0].condition === 'damaged' && l[0].disposition === 'written_off'
  && l[0].stock_movement_ids.length === 0 && Number(l[0].unit_cost) === 700, JSON.stringify(l))

// ---- 3. expired return ------------------------------------------------------------------------------------------
const s3 = await ring([line(prodA, 'Paracetamol', 5000, 2)], 10000)
base = await stock(prodA)
await refund('a', s3, 5000, [{ product_id: prodA, qty: 1, condition: 'EXPIRED' }])
ok('expired (any letter case): no stock change, written off', (await stock(prodA)) === base && (await lines(s3))[0].condition === 'expired')

// ---- 4. refund with no return: money only -------------------------------------------------------------------
const s4 = await ring([line(prodA, 'Paracetamol', 5000, 1)], 5000)
base = await stock(prodA)
await refund('a', s4, 1000, null)
ok('no return: money moves, stock and return lines do not', (await net(s4)) === 4000 && (await stock(prodA)) === base && (await lines(s4)).length === 0)

// ---- 5-6. partial and multiple refunds; mixed conditions; the cap covers every condition ---------------------
const s5 = await ring([line(prodA, 'Paracetamol', 1000, 5), line(prodB, 'Amoxil', 500, 2)], 6000)
base = await stock(prodA)
const baseB = await stock(prodB)
r = await refund('a', s5, 2500, [{ product_id: prodA, qty: 1 }, { product_id: prodA, qty: 1, condition: 'damaged' }, { product_id: prodB, qty: 1 }])
l = (await lines(s5)).filter((x) => x.refund_payment_id === r.payment_id)
ok('mixed refund: one line per product and condition', l.length === 3, JSON.stringify(l))
ok('mixed refund: only the saleable units are restocked', (await stock(prodA)) === base + 1 && (await stock(prodB)) === baseB + 1)
const shares = l.map((x) => Number(x.refund_amount))
ok('the refund money is shared by selling value and adds up exactly', shares.reduce((a, b) => a + b, 0) === 2500
  && shares.includes(1000) && shares.includes(500), JSON.stringify(shares))
await refund('a', s5, 1000, [{ product_id: prodA, qty: 1, condition: 'expired' }])
await expectError('the cap counts damaged and expired returns too (5 sold, 3 back -> at most 2)',
  () => refund('a', s5, 10, [{ product_id: prodA, qty: 3 }]), 'at most 2 can still be returned')
await refund('a', s5, 1500, [{ product_id: prodA, qty: 2 }])
await expectError('nothing left to return', () => refund('a', s5, 10, [{ product_id: prodA, qty: 1, condition: 'damaged' }]), 'at most 0')
ok('after three refunds: 3 restocked, 2 written off for Paracetamol',
  (await lines(s5)).filter((x) => x.product_id === prodA).reduce((t, x) => t + (x.disposition === 'restocked' ? x.qty : 0), 0) === 3
  && (await lines(s5)).filter((x) => x.product_id === prodA).reduce((t, x) => t + (x.disposition === 'written_off' ? x.qty : 0), 0) === 2)
await expectError('an unknown condition is refused', () => refund('a', s4, 10, [{ product_id: prodA, qty: 1, condition: 'broken' }]), 'saleable, damaged or expired')
const svc = await ring([line(prodSvc, 'Consult', 300, 1)], 300)
await expectError('a service cannot be returned damaged either', () => refund('a', svc, 100, [{ product_id: prodSvc, qty: 1, condition: 'damaged' }]), 'is a service')
ok('...and nothing was recorded for it', (await lines(svc)).length === 0 && (await net(svc)) === 300)

// ---- 7. idempotency ---------------------------------------------------------------------------------------------
const s7 = await ring([line(prodA, 'Paracetamol', 1000, 2)], 2000)
base = await stock(prodA)
const k = 'refund-key-0001'
const first = await refund('a', s7, 1000, [{ product_id: prodA, qty: 1, condition: 'damaged' }], k)
const again = await refund('a', s7, 1000, [{ product_id: prodA, qty: 1, condition: 'damaged' }], k)
ok('a retry with the same key replays: one payment, one line, same answer', again.replayed === true && again.payment_id === first.payment_id
  && (await lines(s7)).length === 1 && (await net(s7)) === 1000 && again.returned[0].condition === 'damaged', JSON.stringify(again))

// ---- 8. historical cost: today's cost does not rewrite the record ----------------------------------------------
await sup(`update products set cost_price = 999 where id = $1`, [prodA])
const s8 = await ring([line(prodA, 'Paracetamol', 1000, 1)], 1000) // costed at 999 when sold
const s1again = await refund('a', s7, 1000, [{ product_id: prodA, qty: 1 }])
ok('a return on an older sale is costed at its sale-time cost (700), not today\'s (999)',
  Number((await lines(s7)).find((x) => x.refund_payment_id === s1again.payment_id).unit_cost) === 700)
await refund('a', s8, 1000, [{ product_id: prodA, qty: 1 }])
ok('a newer sale carries its own sale-time cost (999)', Number((await lines(s8))[0].unit_cost) === 999)
await sup(`update products set cost_price = 700 where id = $1`, [prodA])

// ---- 9. delete / edit after a written-off return ----------------------------------------------------------------
const s9 = await ring([line(prodA, 'Paracetamol', 1000, 5)], 5000)
base = await stock(prodA)
await refund('a', s9, 2000, [{ product_id: prodA, qty: 2, condition: 'damaged' }])
await expectError('an edit cannot drop below what was returned (damaged counts)',
  () => as('a', `select public.edit_sale($1, $2::jsonb, 0, null, 'Walk-in', 'fix qty')`, [s9, JSON.stringify([line(prodA, 'Paracetamol', 1000, 1)])]), 'must keep at least 2')
await as('a', `select public.delete_sale($1, 'rung up by mistake')`, [s9])
ok('deleting gives back only the 3 units still out, not the 2 written off', (await stock(prodA)) === base + 5 - 2, `${base} -> ${await stock(prodA)}`)
const s9b = await ring([line(prodA, 'Paracetamol', 1000, 5)], 5000)
base = await stock(prodA)
await refund('a', s9b, 1000, [{ product_id: prodA, qty: 1, condition: 'expired' }, { product_id: prodA, qty: 1 }])
ok('expired + saleable on one refund: stock +1', (await stock(prodA)) === base + 1)
await as('a', `select public.delete_sale($1, 'rung up by mistake')`, [s9b])
ok('...then delete: +3 more (5 sold - 1 restocked - 1 expired)', (await stock(prodA)) === base + 1 + 3, `${base} -> ${await stock(prodA)}`)

// ---- 10. permissions -------------------------------------------------------------------------------------------
const s10 = await ring([line(prodA, 'Paracetamol', 1000, 2)], 2000)
await expectError('a cashier without "Process refunds" is refused', () => refund('repA1', s10, 100, [{ product_id: prodA, qty: 1 }]), 'Only the Owner')
await expectError('a manager without it is refused', () => refund('mgrA', s10, 100, null), 'Only the Owner')
await sup(`insert into roles (business_id, name, permissions) values ($1, 'Sales Rep', '{"canProcessRefunds": true}')`, [S.A])
r = await refund('repA1', s10, 1000, [{ product_id: prodA, qty: 1, condition: 'damaged' }])
const ra = (await audits(s10)).find((x) => x.action === 'sale.refunded')
ok('a cashier with "Process refunds" refunds; the line and the audit name them',
  (await lines(s10))[0].staff_name === 'Rep One' && ra.actor_type === 'staff' && ra.metadata.staff_name === 'Rep One'
  && ra.metadata.returned[0].condition === 'damaged', JSON.stringify(ra))
await expectError('"Process refunds" does not allow deleting', () => as('repA1', `select public.delete_sale($1, 'not allowed')`, [s10]), 'Only the Owner')
await expectError('another business cannot refund (not found)', () => refund('b', s10, 10, null), 'Sale not found')

// ---- 11. who sees what ----------------------------------------------------------------------------------------
await expectError('a member cannot read unit_cost', () => as('repA1', `select unit_cost from sale_return_lines limit 1`), '42501')
const seen = await as('repA1', `select id, condition, qty from sale_return_lines where sale_id = $1`, [s10])
ok('...but can read the return lines of their business', seen.rows.length === 1)
ok('another business reads none', (await as('b', `select id from sale_return_lines`)).rows.length === 0)
await expectError('nobody can insert a return line directly', () => as('a', `insert into sale_return_lines (business_id, sale_id, refund_payment_id, product_id, qty, condition, disposition)
  values ($1, $2, $3, $4, 1, 'saleable', 'restocked')`, [S.A, s10, r.payment_id, prodA]), '42501')
await expectError('return lines are append-only, even for the table owner', () => sup(`update sale_return_lines set qty = 9`), 'permanent record')
await expectError('API roles cannot delete them', () => as('a', `delete from sale_return_lines where sale_id = $1`, [s10]), '42501')

// ---- 12. the old screens -----------------------------------------------------------------------------------------
const s12 = await ring([line(prodA, 'Paracetamol', 100, 2)], 200)
await as('a', `select public.refund_sale(p_sale_id => $1, p_amount => 50, p_method => 'Cash', p_reason => 'old screen')`, [s12])
ok('four named arguments still refund money only', (await net(s12)) === 150 && (await lines(s12)).length === 0)
base = await stock(prodA)
await refund('a', s12, 50, [{ product_id: prodA, qty: 1 }])
ok('a return without a condition is saleable and restocked, as before', (await stock(prodA)) === base + 1 && (await lines(s12))[0].condition === 'saleable')
ok('one refund_sale only', (await sup(`select count(*)::int n from pg_proc where proname = 'refund_sale'`)).rows[0].n === 1)
ok('helpers are not executable by API roles', (await sup(`select bool_or(has_function_privilege('authenticated', p.oid, 'execute')) x from pg_proc p
  where proname in ('sale_return_unit_cost','sale_refund_written_off','sale_refund_returned','sale_apply_stock_delta')`)).rows[0].x === false)
void sale
finish()
