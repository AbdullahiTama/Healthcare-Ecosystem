// External stock transfers / consignment (carehub_20270457). Run: node scripts/db-tests/externalTransfers.pglite.mjs
import { ok, finish, as, sup, db, applyMigrations, A, B, product, prod, USERS } from './_purchaseChain.mjs'

await db.exec(`create table if not exists public.staff_notifications (id uuid primary key default gen_random_uuid(), business_id uuid, staff_id uuid, is_owner boolean, kind text, title text, body text, link text)`)
await db.exec(`create table if not exists public.merged_products (id uuid primary key default gen_random_uuid(), business_id uuid, keeper_id uuid, product_id uuid, merged_at timestamptz default now(), restored_at timestamptz)`)
await db.exec('alter table public.businesses add column if not exists branch_name text')
await applyMigrations(['carehub_20270457_external_stock_transfers.sql'])

const call = async (who, fn, ...p) => (await as(who, `select ${fn}(${p.map((_, i) => '$' + (i + 1)).join(',')}) r`, p.map((v) => (v && typeof v === 'object' ? JSON.stringify(v) : v)))).rows[0].r
const no = async (name, re, who, fn, ...p) => { let m = 'no error'; try { await call(who, fn, ...p) } catch (e) { m = e.message } ok(name, re.test(m), m) }
let n = 0; const K = () => 'key-000' + ++n
const role = async (biz, email, name, perms) => { USERS[name] = { sub: `00000000-0000-0000-0000-0000000001${String(++n).padStart(2, '0')}`, email }
  await sup(`insert into staff (business_id,email,role,full_name,status) values ($1,$2,$3,$3,'active')`, [biz, email, name]); await sup('insert into roles (business_id,name,permissions) values ($1,$2,$3)', [biz, name, JSON.stringify(perms)]) }
await role(A, 'm@a.test', 'Stock', { canManageExternalTransfers: true })
await role(A, 'p@a.test', 'Accounts', { canRecordExternalPayments: true })
await role(A, 'v@a.test', 'Viewer', { canViewExternalTransfers: true, canViewCostPrice: false })
const amox = await product('Amoxil', 50, { price: 800, cost: 400 }), para = await product('Para', 20, { price: 100, cost: 60 }), foreign = await product('Foreign', 9, { biz: B }), svc = await product('Consult', 9, { category: 'Services' })
const party = { name: 'Zenith Stores', address: '1 Market Rd', contact_name: 'Bisi', phone: '080' }
const data = (lines, x = {}) => ({ party, transfer_date: '2026-12-01', notes: 'SECRET NOTE', lines, ...x })
const L = (id, qty, p) => ({ product_id: id, qty, settlement_price: String(p) })
const save = (who, d, id = null, biz = A, key = K()) => call(who, 'save_external_transfer', biz, id, d, key)
const move = (who, id, a, note = null, key = K(), biz = A) => call(who, 'move_external_transfer', biz, id, a, note, key)
const get = (id, who = 'a', biz = A) => call(who, 'get_external_transfer', biz, id)
const stock = async (id) => (await prod(id)).stock
// Transferred = sold + returned + remaining + documented discrepancies, and the counters equal the movement log.
async function conserved(id, label) {
  const t = await get(id)
  const good = t.lines.every((l) => l.qty === l.qty_sold + l.qty_returned + (l.qty_held + l.qty_return_pending) + (l.qty_damaged + l.qty_missing + l.qty_disputed))
  const net = {}; for (const e of t.events.filter((x) => x.qty)) { const k = (s) => e.line_id + s; net[k(e.from_state)] = (net[k(e.from_state)] || 0) - e.qty; net[k(e.to_state)] = (net[k(e.to_state)] || 0) + e.qty }
  const logged = t.lines.every((l) => ['held', 'sold', 'returned', 'return_pending', 'damaged', 'missing', 'disputed'].every((s) => (net[l.id + s] || 0) === l['qty_' + s]) && !net[l.id + 'in_transit'])
  ok('conserved, and the log adds up: ' + label, good && logged, JSON.stringify(t.lines))
}

// ---- creating ----
await no('a rep without the permission cannot create', /Your role cannot manage/, 'repA1', 'save_external_transfer', A, null, data([L(amox, 1, 1)]), K())
await no('nor read', /cannot see/, 'repA1', 'get_external_transfers', A, {}, 20, 0)
await no('a viewer cannot create', /cannot manage/, 'Viewer', 'save_external_transfer', A, null, data([L(amox, 1, 1)]), K())
await no('more than available is refused', /Only 50 of Amoxil available/, 'a', 'save_external_transfer', A, null, data([L(amox, 51, 600)]), K())
await no("another business's product is refused", /not in your inventory/, 'a', 'save_external_transfer', A, null, data([L(foreign, 1, 600)]), K())
await no('a service is refused', /is a service/, 'a', 'save_external_transfer', A, null, data([L(svc, 1, 600)]), K())
await no('a product listed twice is refused', /listed twice/, 'a', 'save_external_transfer', A, null, data([L(amox, 1, 1), L(amox, 1, 1)]), K())
await no('a missing settlement price is refused', /settlement price/, 'a', 'save_external_transfer', A, null, data([{ product_id: amox, qty: 1 }]), K())
await no('no receiver is refused', /name of the receiving/, 'a', 'save_external_transfer', A, null, data([L(amox, 1, 1)], { party: {} }), K())
const k1 = K(); let t = await save('Stock', data([L(amox, 12, 600), L(para, 10, 80.5)]), null, A, k1)
ok('created as a draft with its own reference; stock untouched', t.status === 'draft' && /^EXT-\d{6}-[0-9A-F]{6}$/.test(t.reference) && await stock(amox) === 50, JSON.stringify(t))
ok('the same request twice creates one transfer', (await save('Stock', data([L(amox, 12, 600)]), null, A, k1)).id === t.id && (await sup('select count(*)::int n from external_transfers')).rows[0].n === 1)
await save('Stock', data([L(amox, 12, 600), L(para, 10, 80.5)]), t.id)
ok('editing keeps one receiver record', (await call('a', 'get_external_businesses', A)).length === 1)

// ---- dispatch ----
await move('Stock', t.id, 'submit')
await no('managing is not approving: dispatch refused', /cannot approve/, 'Stock', 'move_external_transfer', A, t.id, 'dispatch', null, K())
await no('nothing can be recorded before receipt', /Confirm receipt/, 'a', 'record_external_sales', A, t.id, [], null, null, K())
const k2 = K(); await move('a', t.id, 'dispatch', null, k2); await move('a', t.id, 'dispatch', null, k2)
ok('stock left once, however often the request arrives', await stock(amox) === 38 && await stock(para) === 10)
await no('a second dispatch is refused', /already left/, 'a', 'move_external_transfer', A, t.id, 'dispatch', null, K())
const mv = (await sup(`select * from stock_movements where source_type='external_transfer_out' and source_id=$1 order by quantity`, [t.id])).rows
ok('in the stock ledger as a transfer, traceable to the document', mv.length === 2 && mv[0].quantity === -12 && mv[0].movement_type === 'transfer' && mv[0].reason.includes(t.reference))
await no('a transfer on its way cannot be edited', /not left yet/, 'a', 'save_external_transfer', A, t.id, data([L(amox, 1, 1)]), K())

// ---- receiver on CareHub ----
await no('another business cannot open it', /not found/, 'b', 'get_external_transfer', B, t.id)
await no('nor through the sender\'s id', /cannot see/, 'b', 'get_external_transfer', A, t.id)
const inv = await call('a', 'invite_external_receiver', A, t.id)
ok('the code is stored only as a hash', /^(\w{4}-){3}\w{4}$/.test(inv.code) && !(await sup('select row_to_json(x)::text j from external_transfers x')).rows.some((r) => r.j.includes(inv.code.replaceAll('-', ''))))
await no('a wrong code is refused', /not valid/, 'b', 'claim_external_transfer', B, 'AAAA-BBBB-CCCC-DDDD')
await no('the sender cannot claim it', /your own transfer/, 'a', 'claim_external_transfer', A, inv.code)
await call('b', 'claim_external_transfer', B, inv.code.toLowerCase())
await no('a code works once', /not valid/, 'b', 'claim_external_transfer', B, inv.code)
const inbox = await call('b', 'get_incoming_external_transfers', B), seen = JSON.stringify(inbox)
ok('the receiver sees products, quantities and settlement prices', inbox.length === 1 && inbox[0].lines[0].qty === 12 && Number(inbox[0].lines[0].settlement_price) === 600)
ok('and no cost, selling price, note, product id, contact or staff name', !/cost|selling|SECRET|product_id|contact|Stock"|created_by/.test(seen) && !seen.includes(amox), seen)
await no('linking does not open the sender\'s own view', /not found/, 'b', 'get_external_transfer', B, t.id)
await no('nor let the receiver record sales', /not found/, 'b', 'record_external_sales', B, t.id, [], null, null, K())

// ---- receipt ----
let full = await get(t.id); const [la, lp] = full.lines.map((l) => l.id)
ok('cost is shown to the owner, not to someone without cost access', full.lines[0].unit_cost === 400 && !JSON.stringify(await get(t.id, 'Viewer')).includes('unit_cost'))
const ack = (lines, x = {}) => ({ name: 'Bisi', reference: 'GRN-1', lines, ...x })
await no('quantities must add up', /must add up to 10/, 'b', 'acknowledge_external_transfer', B, t.id, ack([{ line_id: lp, received: 9 }]), K())
await no('a name is required', /name of the person/, 'b', 'acknowledge_external_transfer', B, t.id, {}, K())
await no('not in the future', /cannot be in the future/, 'b', 'acknowledge_external_transfer', B, t.id, ack([], { date: '2099-01-01' }), K())
const k3 = K(); const a1 = await call('b', 'acknowledge_external_transfer', B, t.id, ack([{ line_id: lp, received: 7, damaged: 1, missing: 1, disputed: 1 }]), k3)
ok('the receiver is told the status only', a1.status === 'received' && !('amount_due' in a1), JSON.stringify(a1))
full = await get(t.id)
ok('receipt keeps who, when, their reference and that the receiver confirmed it', full.received_by_name === 'Bisi' && full.receipt_reference === 'GRN-1' && full.receipt_side === 'receiver' && full.lines[1].qty_received === 7)
ok('the sender is notified once', (await sup(`select count(*)::int n from staff_notifications where business_id=$1 and kind='external_transfer_received'`, [A])).rows[0].n === 1)
await conserved(t.id, 'after receipt')
await no('a received transfer cannot be cancelled', /Record a return/, 'a', 'move_external_transfer', A, t.id, 'cancel', 'x', K())

// ---- sales and money: 12 x 600 = 7,200, paid 5,000, 2,200 left ----
await no('cannot sell more than is held', /Only 7 of Para still held/, 'Stock', 'record_external_sales', A, t.id, [{ line_id: lp, qty: 8 }], null, null, K())
const k4 = K(); await call('Stock', 'record_external_sales', A, t.id, [{ line_id: la, qty: 12 }], '2026-12-10', null, k4)
let r = await call('Stock', 'record_external_sales', A, t.id, [{ line_id: la, qty: 12 }], '2026-12-10', null, k4)
ok('12 × ₦600 = ₦7,200 due, once', Number(r.amount_due) === 7200 && r.status === 'partially_reconciled', JSON.stringify(r))
await no('managing stock is not recording payments', /cannot record payments/, 'Stock', 'record_external_payment', A, t.id, { amount: '1', method: 'Cash' }, K())
r = await call('Accounts', 'record_external_payment', A, t.id, { amount: '5000', method: 'Transfer', date: '2026-12-11' }, K())
ok('₦5,000 paid leaves ₦2,200', Number(r.amount_due) - Number(r.amount_paid) === 2200)
await no('more than outstanding is refused', /Only ₦2,200.00 is outstanding/, 'Accounts', 'record_external_payment', A, t.id, { amount: '2200.01', method: 'Cash' }, K())
await no('three decimals are refused', /2 decimals/, 'Accounts', 'record_external_payment', A, t.id, { amount: '1.005', method: 'Cash' }, K())
await call('Accounts', 'record_external_payment', A, t.id, { amount: '2200', method: 'Cash' }, K())
const pay = (await get(t.id)).payments.find((p) => Number(p.amount) === 2200)
await no('voiding needs a reason', /reason/, 'Accounts', 'void_external_payment', A, pay.id, '')
r = await call('Accounts', 'void_external_payment', A, pay.id, 'Bounced'); await call('Accounts', 'void_external_payment', A, pay.id, 'Bounced')
ok('a voided payment is owed again and stays on record', Number(r.amount_paid) === 5000 && (await get(t.id)).payments.length === 2 && (await get(t.id)).events.filter((e) => e.kind === 'payment_voided').length === 1)
r = await call('Stock', 'record_external_sales', A, t.id, [{ line_id: lp, qty: 3 }], null, null, K())
ok('decimals are exact: + 3 × 80.50', Number(r.amount_due) === 7441.5)
await no('an adjustment needs approval rights', /cannot approve/, 'Stock', 'adjust_external_amount', A, t.id, -41.5, 'Discount', K())
r = await call('a', 'adjust_external_amount', A, t.id, -41.5, 'Discount', K()); ok('an agreed discount', Number(r.amount_due) === 7400)
await no('never below zero', /less than zero/, 'a', 'adjust_external_amount', A, t.id, -99999, 'x', K())
ok('nothing was written to sales or debts', (await sup('select count(*)::int n from debts')).rows[0].n === 0)

// ---- corrections ----
await no('a correction needs a reason', /reason/, 'Stock', 'correct_external_quantity', A, t.id, lp, 'sold', 'held', 1, ' ', K())
await no('sales cannot be made by correction', /not possible/, 'Stock', 'correct_external_quantity', A, t.id, lp, 'held', 'sold', 1, 'x', K())
await no('nor units returned', /not possible/, 'Stock', 'correct_external_quantity', A, t.id, lp, 'held', 'returned', 1, 'x', K())
r = await call('Stock', 'correct_external_quantity', A, t.id, lp, 'sold', 'held', 1, 'Counted twice', K()); ok('a wrong sale is undone with its amount', Number(r.amount_due) === 7319.5)
await call('Stock', 'correct_external_quantity', A, t.id, lp, 'disputed', 'held', 1, 'Found on the van', K())
await conserved(t.id, 'after corrections')

// ---- returns: held 6 of Para ----
await no('cannot return more than is held', /Only 6 of Para/, 'Stock', 'request_external_return', A, t.id, { line_id: lp, qty: 7, condition: 'good', reason: 'x' }, K())
await call('Stock', 'request_external_return', A, t.id, { line_id: lp, qty: 4, condition: 'good', reason: 'Slow' }, K())
ok('available stock waits for the check', await stock(para) === 10)
await no('units on the way back cannot be sold', /Only 2 of Para/, 'Stock', 'record_external_sales', A, t.id, [{ line_id: lp, qty: 3 }], null, null, K())
const ret = (await get(t.id)).returns[0]
await no('the person who asks cannot check it in without approval rights', /cannot approve/, 'Stock', 'check_in_external_return', A, ret.id, 4, 0, null, K())
const k5 = K(); await call('a', 'check_in_external_return', A, ret.id, 2, 1, null, k5); await call('a', 'check_in_external_return', A, ret.id, 2, 1, null, k5)
ok('2 back on the shelf, 1 written off, 1 never came', await stock(para) === 12 && (await get(t.id)).lines[1].qty_returned === 3 && (await get(t.id)).lines[1].qty_held === 3)
await conserved(t.id, 'after a return')
await call('Stock', 'request_external_return', A, t.id, { line_id: lp, qty: 1, condition: 'damaged', reason: 'Torn' }, K())
let rid = (await get(t.id)).returns.find((x) => x.status === 'pending').id
await no('damaged goods cannot go back on the shelf', /damaged cannot/, 'a', 'check_in_external_return', A, rid, 1, 0, null, K()); await call('a', 'check_in_external_return', A, rid, 0, 1, null, K())
await call('Stock', 'request_external_return', A, t.id, { line_id: lp, qty: 1, condition: 'good', reason: 'x', expiry_date: '2020-01-01' }, K())
rid = (await get(t.id)).returns.find((x) => x.status === 'pending').id
await no('nor expired goods', /expired/, 'a', 'check_in_external_return', A, rid, 1, 0, null, K()); await call('a', 'check_in_external_return', A, rid, 0, 1, null, K())
const keeper = await product('Para keeper', 5); await sup('insert into merged_products (business_id,keeper_id,product_id) values ($1,$2,$3)', [A, keeper, para]); await sup('delete from products where id=$1', [para])
await call('Stock', 'request_external_return', A, t.id, { line_id: lp, qty: 1, condition: 'good', reason: 'x' }, K())
rid = (await get(t.id)).returns.find((x) => x.status === 'pending').id; r = await call('a', 'check_in_external_return', A, rid, 1, 0, null, K())
ok('goods of a merged product go to the product it became', await stock(keeper) === 6)
ok('fully reconciled once nothing is left out there', r.status === 'fully_reconciled', JSON.stringify(r)); await conserved(t.id, 'at the end')

// ---- cancelling, batches ----
const batched = await product('Insulin', 0, { mode: 'batch_expiry' }); await sup(`select set_config('carehub.stock_authority','on',false)`)
const bid = (await sup(`insert into stock_batches (business_id,product_id,product_name,batch_number,quantity,expiry_date) values ($1,$2,'Insulin','B1',8,'2030-01-01') returning id`, [A, batched])).rows[0].id
await sup('update products set stock=8 where id=$1', [batched]); await sup(`select set_config('carehub.stock_authority','',false)`)
await no('a batch-tracked product needs its batch', /Choose the batch/, 'a', 'save_external_transfer', A, null, data([L(batched, 1, 5)]), K())
const t2 = await save('a', data([{ ...L(batched, 5, 5), batch_id: bid }])); await move('a', t2.id, 'dispatch')
const bq = async () => (await sup('select quantity from stock_batches where id=$1', [bid])).rows[0].quantity
ok('the batch and the product move together', await bq() === 3 && await stock(batched) === 3)
await no('cancelling needs a reason', /why/, 'a', 'move_external_transfer', A, t2.id, 'cancel', '', K())
await no('and approval rights once it has left', /cannot approve/, 'Stock', 'move_external_transfer', A, t2.id, 'cancel', 'x', K())
await move('a', t2.id, 'cancel', 'Truck broke down'); ok('cancelled: everything back', await bq() === 8 && await stock(batched) === 8)
const t3 = await save('a', data([L(amox, 38, 1)])); await sup('update products set stock=5 where id=$1', [amox]).catch(() => {})
await no('stock sold since the draft: dispatch refused, nothing moves', /Only 5 of Amoxil/, 'a', 'move_external_transfer', A, t3.id, 'dispatch', null, K())

// ---- lists, summary, isolation, closed tables ----
const list = (f, who = 'a') => call(who, 'get_external_transfers', A, f, 20, 0)
ok('filters: status, business, product, payment, date', (await list({ status: 'cancelled' })).total === 1 && (await list({ search: 'zenith' })).total === 3 && (await list({ product: 'insul' })).total === 1
  && (await list({ payment: 'part_paid' })).total === 1 && (await list({ from: '2026-12-02' })).total === 0 && (await list({ search: '%' })).total === 0)
const s = await call('Viewer', 'external_transfer_summary', A)
ok('summary', s.transfers === 2 && s.pending === 1 && s.sold_units === 14 && s.returned_units === 6 && s.completed === 1 && Number(s.receivable) === 2319.5, JSON.stringify(s))
await no('the other business gets no summary of this one', /cannot see/, 'b', 'external_transfer_summary', A)
await call('a', 'unlink_external_receiver', A, t.id); ok('the sender can end the link', (await call('b', 'get_incoming_external_transfers', B)).length === 0)
for (const x of ['external_businesses', 'external_transfers', 'external_transfer_lines', 'external_transfer_returns', 'external_transfer_payments', 'external_transfer_events', 'external_transfer_requests']) {
  let m = ''; try { await as('a', `select * from ${x}`) } catch (e) { m = e.message } ok('closed table: ' + x, /permission denied/.test(m), m)
}
let m = ''; try { await sup('update external_transfer_events set qty = 1') } catch (e) { m = e.message } ok('the log cannot be rewritten', /append-only/.test(m))
await no('internal helpers cannot be called', /permission denied/, 'a', 'external_transfer_refresh', t.id)
finish()
