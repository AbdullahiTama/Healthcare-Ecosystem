// Refunds put returned items back into stock (carehub_20270301_refund_returns_stock):
// money and goods move in one transaction, returns are capped at what the sale
// still holds, retries do not double anything, and edits / deletes respect what
// refunds already returned. See _harness.mjs for scope and limits.
//   npm i --no-save @electric-sql/pglite
//   node scripts/db-tests/refundReturns.pglite.mjs
import { ok, expectError, finish, as, sup, db, applyMigrations } from './_harness.mjs'
import { S, prodA, prodB, prodSvc, batch, stock, batchQty, line, enc, mk, sale, net, audits } from './_salesFixture.mjs'

await applyMigrations(['carehub_20270301_refund_returns_stock.sql'])

const refund = (who, saleId, amount, returns, key = null, method = 'Cash', reason = 'items returned') =>
  as(who, `select public.refund_sale($1, $2, $3, $4, $5::jsonb, $6) r`,
    [saleId, amount, method, reason, returns === undefined ? null : JSON.stringify(returns), key]).then((x) => x.rows[0].r)
const moves = (saleId) => sup(`select * from stock_movements where source_type = 'sale_refund' and source_id = $1 order by created_at, id`, [String(saleId)]).then((x) => x.rows)
const refundRows = (saleId) => sup(`select * from sale_payments where sale_id = $1 and kind = 'refund' order by received_at, id`, [saleId]).then((x) => x.rows)
let seq = 0
const ring = (items, total, extra = {}) => mk('repA1', { txn: 'RR-' + (++seq), total, items: enc(items), ...extra })

// ---- compatibility ------------------------------------------------------------------------------
const old = await ring([line(prodA, 'Paracetamol', 100, 2)], 200)
const s0 = await stock(prodA)
await as('a', `select public.refund_sale(p_sale_id => $1, p_amount => 50, p_method => 'Cash', p_reason => 'old screen')`, [old])
ok('a screen sending the old four named arguments still refunds money, and moves no stock', (await net(old)) === 150 && (await stock(prodA)) === s0
  && (await moves(old)).length === 0)
ok('the four-argument signature is gone (one refund_sale, no ambiguous overloads)',
  (await sup(`select count(*)::int n from pg_proc where proname = 'refund_sale'`)).rows[0].n === 1)

// ---- a partial return -----------------------------------------------------------------------------
const base = await stock(prodA)
const s1 = await ring([line(prodA, 'Paracetamol', 500, 3), line(prodA, 'Paracetamol', 500, 2)], 2500)
ok('the sale took 5', (await stock(prodA)) === base - 5)
let r = await refund('a', s1, 1000, [{ product_id: prodA, qty: 2 }])
let m = await moves(s1)
const pay1 = (await refundRows(s1))[0]
ok('refund with 2 returned: stock goes up by exactly 2', (await stock(prodA)) === base - 3, await stock(prodA))
ok('one return_restock ledger row, linked to the sale and to the refund payment',
  m.length === 1 && m[0].movement_type === 'return_restock' && m[0].quantity === 2 && m[0].product_id === prodA
  && m[0].source_id === s1 && m[0].source_line_id === pay1.id && m[0].qty_after - m[0].qty_before === 2 && /Refund on sale RR-/.test(m[0].reason), JSON.stringify(m))
ok('the ledger row records who did it', m[0].actor_id === '00000000-0000-0000-0000-0000000000b1' && m[0].moved_by === 'a@x.test', JSON.stringify(m[0]))
ok('money, sale and audit agree, and the audit lists what came back', (await net(s1)) === 1500 && Number((await sale(s1)).refunded_amount) === 1000
  && (await audits(s1)).some((x) => x.action === 'sale.refunded' && x.metadata.payment_id === pay1.id
    && x.metadata.returned.length === 1 && x.metadata.returned[0].qty === 2 && x.metadata.returned[0].name === 'Paracetamol'))
ok('the result names the payment and the returned items', r.payment_id === pay1.id && r.returned[0].qty === 2 && r.replayed === false, JSON.stringify(r))

// ---- caps --------------------------------------------------------------------------------------
await expectError('cannot return more than the sale still holds (5 sold, 2 back -> at most 3)',
  () => refund('a', s1, 10, [{ product_id: prodA, qty: 4 }]), 'at most 3 can still be returned')
ok('...and the refused refund moved no money and no stock', (await net(s1)) === 1500 && (await stock(prodA)) === base - 3)
await refund('a', s1, 500, [{ product_id: prodA, qty: 1 }, { product_id: prodA, qty: 2 }])
ok('two lines for the same product are merged: 3 more returned, back to the starting stock', (await stock(prodA)) === base)
await expectError('nothing left to return', () => refund('a', s1, 10, [{ product_id: prodA, qty: 1 }]), 'at most 0')
await expectError('a product that was not on the sale', () => refund('a', s1, 10, [{ product_id: prodB, qty: 1 }]), 'was not sold on this transaction')
const otherProd = (await sup(`insert into products (business_id,name,stock,category) values ($1,'Foreign',5,'Drugs') returning id`, [S.B])).rows[0].id
await expectError('another business\'s product is refused', () => refund('a', s1, 10, [{ product_id: otherProd, qty: 1 }]), 'was not sold')
ok('...and it was not touched', (await stock(otherProd)) === 5)

const svcSale = await ring([line(prodSvc, 'Consult', 300, 1)], 300)
await expectError('a service has no stock to return', () => refund('a', svcSale, 100, [{ product_id: prodSvc, qty: 1 }]), 'is a service')
ok('...and the refused refund recorded no money', (await refundRows(svcSale)).length === 0)
for (const [label, bad] of [['a fractional quantity', [{ product_id: prodA, qty: 1.5 }]], ['a zero quantity', [{ product_id: prodA, qty: 0 }]],
  ['no product', [{ qty: 1 }]], ['not a list', { product_id: prodA, qty: 1 }], ['a bad id', [{ product_id: 'nope', qty: 1 }]]]) {
  await expectError('invalid returns are refused: ' + label, () => refund('a', s1, 10, bad), 'whole-number quantity')
}
const big = await ring([line(prodA, 'Paracetamol', 100, 2)], 200)
await expectError('the money cap still applies when items are returned, and nothing moves',
  () => refund('a', big, 500, [{ product_id: prodA, qty: 1 }]), 'exceeds what was paid')
ok('...stock unchanged after the refused over-refund', (await moves(big)).length === 0)

// ---- who --------------------------------------------------------------------------------------------
const before = await stock(prodA)
await expectError('a Manager cannot refund (or return stock)', () => refund('mgrA', big, 50, [{ product_id: prodA, qty: 1 }]), 'Only the Owner')
await expectError('a cashier cannot refund (or return stock)', () => refund('repA1', big, 50, [{ product_id: prodA, qty: 1 }]), 'Only the Owner')
await expectError('another business cannot see the sale', () => refund('b', big, 50, [{ product_id: prodA, qty: 1 }]), 'Sale not found')
ok('...stock unchanged', (await stock(prodA)) === before)
r = await refund('repA2', big, 100, [{ product_id: prodA, qty: 1 }])
ok('an Owner-role staff member can', (await stock(prodA)) === before + 1 && r.returned[0].qty === 1)

// ---- duplicates --------------------------------------------------------------------------------------
const dup = await ring([line(prodA, 'Paracetamol', 100, 4)], 400)
const d0 = await stock(prodA)
const KEY = 'refund-key-0001'
const first = await refund('a', dup, 200, [{ product_id: prodA, qty: 2 }], KEY)
const second = await refund('a', dup, 200, [{ product_id: prodA, qty: 2 }], KEY)
ok('the same request twice (double tap / retry) refunds and restocks once', (await refundRows(dup)).length === 1 && (await stock(prodA)) === d0 + 2
  && (await net(dup)) === 200 && Number((await sale(dup)).refunded_amount) === 200)
ok('the retry answers with the first refund, marked replayed', second.replayed === true && second.payment_id === first.payment_id
  && second.returned[0].qty === 2, JSON.stringify(second))
await expectError('a request key cannot be reused on another sale', () => refund('a', big, 10, null, KEY), 'already used for another transaction')
await expectError('a request key that is too short is refused', () => refund('a', dup, 10, null, 'short'), 'Invalid refund request key')
await refund('a', dup, 100, [{ product_id: prodA, qty: 1 }], 'refund-key-0002')
ok('a new request key is a new refund', (await refundRows(dup)).length === 2 && (await stock(prodA)) === d0 + 3)

// ---- batches ------------------------------------------------------------------------------------------
const b0 = await batchQty(), p0 = await stock(prodB)
const bs = await ring([line(prodB, 'Amoxil', 100, 3, { batch_id: batch })], 300)
ok('the batch line took 3 from the batch', (await batchQty()) === b0 - 3)
await refund('a', bs, 200, [{ product_id: prodB, qty: 2 }])
m = await moves(bs)
ok('returned units go back to the batch they came from, product and batch together', (await batchQty()) === b0 - 1 && (await stock(prodB)) === p0 - 1
  && m.length === 1 && m[0].batch_id === batch, JSON.stringify(m))

// ---- failure leaves nothing half done ------------------------------------------------------------------
// Batches disagree with stock (stock 10, batches 3): the sale falls back to a direct write, and returning to the
// batch would make the ledger refuse. The refund must then be refused as a whole.
const drift = (await sup(`insert into products (business_id,name,stock,category,tracking_mode) values ($1,'Drifted',10,'Drugs','batch_only') returning id`, [S.A])).rows[0].id
await sup(`insert into stock_batches (business_id,product_id,product_name,quantity) values ($1,$2,'Drifted',3)`, [S.A, drift])
const ds = await ring([line(drift, 'Drifted', 100, 2)], 200)
const dStock = await stock(drift)
await expectError('when stock cannot be restored the refund is refused, naming the product',
  () => refund('a', ds, 100, [{ product_id: drift, qty: 1 }]), 'Could not return Drifted to stock')
ok('...no money recorded, no stock moved, no audit row', (await refundRows(ds)).length === 0 && Number((await sale(ds)).refunded_amount || 0) === 0
  && (await stock(drift)) === dStock && (await audits(ds)).length === 0)
await refund('a', ds, 100)
ok('the same sale can still be refunded money-only', (await net(ds)) === 100)

const tracked = (await sup(`insert into products (business_id,name,stock,category,tracking_mode) values ($1,'NoBatch',0,'Drugs','batch_only') returning id`, [S.A])).rows[0].id
await db.exec(`alter table sales disable trigger sale_stock_ledger`)
const tsale = await ring([line(tracked, 'NoBatch', 100, 1)], 100)
await db.exec(`alter table sales enable trigger sale_stock_ledger`)
await expectError('a batch-tracked product with no batch at all: a clear sentence, nothing refunded',
  () => refund('a', tsale, 100, [{ product_id: tracked, qty: 1 }]), 'tracked by batch but has no batch')
ok('...and nothing recorded', (await refundRows(tsale)).length === 0)

// ---- edits and deletes after a return --------------------------------------------------------------------
const e0 = await stock(prodA)
const es = await ring([line(prodA, 'Paracetamol', 100, 5)], 500)
await refund('a', es, 200, [{ product_id: prodA, qty: 2 }])
ok('sold 5, returned 2: stock is 3 below where it started', (await stock(prodA)) === e0 - 3)
await expectError('an edit cannot keep fewer than were returned', () => as('a', `select public.edit_sale($1,$2::jsonb,0,null,'Walk-in','fix qty')`,
  [es, JSON.stringify([line(prodA, 'Paracetamol', 100, 1)])]), 'must keep at least 2')
await expectError('...nor drop the product entirely', () => as('a', `select public.edit_sale($1,$2::jsonb,0,null,'Walk-in','swap item')`,
  [es, JSON.stringify([line(prodB, 'Amoxil', 100, 1)])]), 'must keep at least 2')
ok('...and the refused edits moved nothing', (await stock(prodA)) === e0 - 3)
await as('a', `select public.edit_sale($1,$2::jsonb,0,null,'Walk-in','one fewer sold')`, [es, JSON.stringify([line(prodA, 'Paracetamol', 100, 4)])])
ok('an edit 5 -> 4 gives back 1 (sold 4, returned 2: stock 2 below start)', (await stock(prodA)) === e0 - 2, await stock(prodA))
await as('a', `select public.delete_sale($1,'entered twice')`, [es])
ok('deleting it gives back only what was not already returned: back to the start, never above', (await stock(prodA)) === e0, await stock(prodA))

// A sale from before the ledger (no ledger rows, created before the cutover): the old triggers moved its stock.
const pre0 = await stock(prodA)
await db.exec(`alter table sales disable trigger sale_stock_ledger;
  insert into sales (business_id, txn_no, items, total, amount_paid, created_at)
    values ('${S.A}', 'PRE-1', ${"'" + enc([line(prodA, 'Paracetamol', 100, 5)]) + "'"}::jsonb, 500, 500, now() - interval '400 days');
  alter table sales enable trigger sale_stock_ledger;
  update products set stock = stock - 5 where id = '${prodA}';`)
const pre = (await sup(`select id from sales where txn_no = 'PRE-1'`)).rows[0].id
await refund('a', pre, 200, [{ product_id: prodA, qty: 2 }])
ok('a pre-ledger sale: the 2 returned go back to product stock', (await stock(prodA)) === pre0 - 3)
await as('a', `select public.delete_sale($1,'old duplicate')`, [pre])
ok('deleting the pre-ledger sale gives back 3, not 5', (await stock(prodA)) === pre0, await stock(prodA))

// ---- held sales and grants -----------------------------------------------------------------------------
const held = await mk('repA1', { txn: 'RR-HOLD', total: 100, paid: 0, balance: 100, method: 'On Hold', hold: true, items: enc([line(prodA, 'Paracetamol', 100, 1)]) })
await as('repA1', `update sales set items = $2, total = 200, subtotal = 200, balance = 200 where id = $1`, [held, enc([line(prodA, 'Paracetamol', 100, 2)])])
ok('a cashier can still edit a held sale\'s items (the new guard skips held sales)', Number((await sale(held)).total) === 200)
const can = async (role, fn) => (await sup(`select has_function_privilege($1, $2, 'EXECUTE') x`, [role, fn])).rows[0].x
ok('signed-in users may call refund_sale; anon may not', await can('authenticated', 'public.refund_sale(uuid,numeric,text,text,jsonb,text)')
  && !(await can('anon', 'public.refund_sale(uuid,numeric,text,text,jsonb,text)')))
ok('nobody but the database can call the return helpers or the guard',
  !(await can('authenticated', 'public.sale_refund_restock(uuid,uuid,text,timestamp,jsonb,uuid,integer,uuid)'))
  && !(await can('authenticated', 'public.sale_refund_returned(uuid,uuid)'))
  && !(await can('authenticated', 'public.sales_guard_returned_items()'))
  && !(await can('authenticated', 'public.sale_apply_stock_delta(uuid,text,jsonb,jsonb)')))
ok('refund rows stay append-only', await sup(`update sale_payments set request_key = 'tampered-key' where sale_id = $1`, [dup]).then(() => false).catch(() => true))

finish()
