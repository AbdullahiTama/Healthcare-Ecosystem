// Product movement history (carehub_20270321_product_movement_history): direct stock edits are journaled exactly once,
// ledger changes are not journaled twice, the history pages newest first within a half-open period, shows staff names
// (never emails), references and the balance after each movement, hides unit cost from those who may not see cost
// prices, and the summary adds up. See _harness.mjs for scope and limits.
//   node scripts/db-tests/productMovementHistory.pglite.mjs
import { ok, expectError, finish, as, sup, db, applyMigrations } from './_harness.mjs'
import { S, prodA, prodB, prodSvc, stock, line, enc, mk } from './_salesFixture.mjs'

await db.exec(`
  ALTER TABLE public.products ADD COLUMN IF NOT EXISTS cost_price numeric;
  CREATE TABLE IF NOT EXISTS public.purchases (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid, supplier_name text, items jsonb);
  CREATE OR REPLACE FUNCTION public.can_view_cost_price(p_business_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT public.is_business_owner(p_business_id) $$;
  GRANT EXECUTE ON FUNCTION public.can_view_cost_price(uuid) TO authenticated;
  GRANT SELECT ON public.stock_movements TO authenticated;
`)
await sup(`update products set cost_price = 40 where id = $1`, [prodA])
await applyMigrations(['carehub_20270226_sale_costs.sql'], { rerun: false })
await applyMigrations(['carehub_20270321_product_movement_history.sql'])

const movements = (pid) => sup(`select * from stock_movements where product_id = $1 order by created_at, id`, [pid]).then((r) => r.rows)
const history = (who, pid, opts = {}) => as(who, `select public.get_product_movements($1, $2, $3, $4, $5, $6, $7) h`,
  [S.A, pid, opts.from ?? null, opts.to ?? null, opts.types ?? null, opts.limit ?? 50, opts.offset ?? 0]).then((r) => r.rows[0].h)
const summary = (who, pid, opts = {}) => as(who, `select public.get_product_movement_summary($1, $2, $3, $4) s`,
  [S.A, pid, opts.from ?? null, opts.to ?? null]).then((r) => r.rows[0].s)

// ---- direct edits are journaled once ------------------------------------------------------------------------
const before = (await movements(prodA)).length
const s0 = await stock(prodA)
await as('a', `update products set stock = $2 where id = $1`, [prodA, s0 - 3])
let m = await movements(prodA)
const edit = m.at(-1)
ok('an Inventory edit writes exactly one ledger row', m.length === before + 1)
ok('...an adjustment of -3, before / after, source direct_edit, by the signed-in person',
  edit.movement_type === 'adjustment' && edit.quantity === -3 && edit.qty_before === s0 && edit.qty_after === s0 - 3
  && edit.source_type === 'direct_edit' && edit.actor_id === '00000000-0000-0000-0000-0000000000b1', JSON.stringify(edit))
await as('a', `update products set name = 'Paracetamol 500' where id = $1`, [prodA])
ok('an edit that does not touch stock writes nothing', (await movements(prodA)).length === before + 1)
await as('a', `update products set stock = stock where id = $1`, [prodA])
ok('setting the same figure writes nothing', (await movements(prodA)).length === before + 1)
const svcBefore = (await movements(prodSvc)).length
await as('a', `update products set stock = 5 where id = $1`, [prodSvc])
ok('a Service has no stock history', (await movements(prodSvc)).length === svcBefore)
await sup(`update products set stock = stock + 1 where id = $1`, [prodA])
ok('a change by the database owner (a migration, the service role) is not journaled as a person\'s edit', (await movements(prodA)).length === before + 1)
await sup(`update products set stock = stock - 1 where id = $1`, [prodA])

// ---- ledger changes are not journaled twice ----------------------------------------------------------------------
const n0 = (await movements(prodA)).length
const saleId = await mk('repA1', { txn: 'MH-1', total: 200, items: enc([line(prodA, 'Paracetamol', 100, 2)]) })
m = await movements(prodA)
ok('a sale through the ledger writes its own row and no direct_edit row',
  m.length === n0 + 1 && m.at(-1).movement_type === 'sale' && m.at(-1).quantity === -2, JSON.stringify(m.at(-1)))

// ---- the helper cannot be called to invent a movement -----------------------------------------------------------
await expectError('stock_direct_edit_movement refuses a direct call', () => as('a', `select public.stock_direct_edit_movement($1, $2, 1, 99)`, [S.A, prodA]), 'runs only from the products trigger')

// ---- the history ---------------------------------------------------------------------------------------------------
await sup(`update stock_movements set created_at = '2026-01-15T10:00:00Z' where id = $1`, [edit.id])
const h = await history('a', prodA)
ok('newest first, with a total', h.total === (await movements(prodA)).length && h.rows[0].type === 'sale', JSON.stringify(h.rows[0]))
const saleRow = h.rows.find((r) => r.type === 'sale')
ok('a sale row names the sale, the staff member and the balance after', saleRow.reference === 'Sale MH-1' && saleRow.staff === 'Rep One'
  && saleRow.qty_out === 2 && saleRow.qty_in === 0 && saleRow.balance_after === saleRow.qty_before - 2 && saleRow.sale_id === saleId, JSON.stringify(saleRow))
ok('the owner sees the sale-time unit cost', Number(saleRow.unit_cost) === 40 && h.cost_visible === true, JSON.stringify(saleRow))
const editRow = h.rows.find((r) => r.source_type === 'direct_edit')
ok('a direct edit reads as an Inventory edit by the owner (name, not email)', editRow.reference === 'Inventory edit' && editRow.staff === 'Ada Owner', JSON.stringify(editRow))
ok('no email anywhere in the history', !JSON.stringify(h).includes('@'))
const staffView = await history('repA1', prodA)
ok('a member who may not see cost prices gets no unit cost', staffView.cost_visible === false && staffView.rows.every((r) => r.unit_cost === null))
await expectError('another business: Product not found', () => history('b', prodA), 'Product not found')
await expectError('a product of another business through your own business id: Product not found',
  () => as('b', `select public.get_product_movements($1, $2)`, [S.B, prodA]), 'Product not found')

// paging and filters
const p1 = await history('a', prodA, { limit: 1, offset: 0 })
const p2 = await history('a', prodA, { limit: 1, offset: 1 })
ok('server-side pages of the asked size, no overlap', p1.rows.length === 1 && p2.rows.length === 1 && p1.rows[0].id !== p2.rows[0].id && p1.total === h.total)
const onlySales = await history('a', prodA, { types: ['sale'] })
ok('a type filter', onlySales.rows.every((r) => r.type === 'sale') && onlySales.total === onlySales.rows.length && onlySales.total >= 1)
const jan = await history('a', prodA, { from: '2026-01-15T00:00:00Z', to: '2026-01-16T00:00:00Z' })
ok('a period is half-open [from, to): the edit dated 15 Jan is in, nothing else', jan.total === 1 && jan.rows[0].id === edit.id, JSON.stringify(jan))
const janEnd = await history('a', prodA, { from: '2026-01-14T00:00:00Z', to: '2026-01-15T10:00:00Z' })
ok('...and a movement exactly at the end bound is out', janEnd.total === 0)
await expectError('an end before the start is refused', () => history('a', prodA, { from: '2026-02-01T00:00:00Z', to: '2026-01-01T00:00:00Z' }), 'must be after its start')
ok('limits are capped at 200', (await history('a', prodA, { limit: 5000 })).limit === 200)

// ---- the summary ----------------------------------------------------------------------------------------------------
const sm = await summary('a', prodA)
const all = await movements(prodA)
ok('summary: current stock and movement count', sm.current_stock === (await stock(prodA)) && sm.movement_count === all.length, JSON.stringify(sm))
ok('summary: sold and adjustments from the ledger', sm.sold === 2 && sm.adjustments === -3, JSON.stringify(sm))
ok('summary: the buckets add up to the net change', sm.received - sm.sold + sm.returned + sm.adjustments - sm.written_off + sm.transfer_in
  - sm.transfer_out - sm.dispensed + sm.other === sm.net_change && sm.net_change === all.reduce((t, x) => t + x.quantity, 0))
ok('summary: closing stock is the last balance on the ledger', sm.closing_stock === all.at(-1).qty_after)
const smJan = await summary('a', prodA, { from: '2026-01-15T00:00:00Z', to: '2026-01-16T00:00:00Z' })
ok('summary for a period: opening and closing from that period\'s movements', smJan.movement_count === 1 && smJan.opening_stock === s0 && smJan.closing_stock === s0 - 3, JSON.stringify(smJan))
const empty = await summary('a', prodB, { from: '2020-01-01T00:00:00Z', to: '2020-01-02T00:00:00Z' })
ok('a period with no movements: zeros and no invented opening / closing stock', empty.movement_count === 0 && empty.opening_stock === null && empty.closing_stock === null, JSON.stringify(empty))
await expectError('summary for another business: Product not found', () => summary('b', prodA), 'Product not found')

finish()
