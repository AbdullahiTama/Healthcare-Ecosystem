// Recording a purchase receives every line into Inventory in one transaction, or saves nothing; older purchases
// whose lines failed can be retried or dismissed (carehub_20270410_record_purchase_atomic), on top of the live
// purchase, ledger, price, stock and product guards. Shapes as purchaseEditPrices.pglite.mjs.
//   node scripts/db-tests/purchaseInventorySync.pglite.mjs
import { ok, finish, as, sup, db, expectError, USERS, A, B, product, prod, count, key, record, extract } from './_purchaseChain.mjs'
const amox = await product('Amoxicillin 500mg', 10, { cost: 80, price: 150, wholesale: 120 })
const para = await product('Paracetamol 500mg', 0, { cost: 20, price: 40 })
const insulin = await product('Insulin Glargine', 0, { cost: 9000, price: 12000, mode: 'batch_expiry' })
const consult = await product('Consultation', 0, { cost: 1, price: 2000, category: 'Services' })

// ═══ A. Purchase sync: one purchase, every kind of line ══════════════════════════════════════════════════════
const R1 = await record('a', {
  supplier: '  Emzor Distributors ', due: '2026-12-31', paid: 5000, notes: 'Invoice 778',
  items: [
    { id: 'L1', product_id: amox, name: 'Amoxicillin 500mg', qty: 20, cost: 85, sell: 150, batch: 'AMX-1', expiry: '2027-08-31' },
    { id: 'L2', name: '  paracetamol   500MG ', qty: 100, cost: 21 },                                   // exact name, different case/spaces
    { id: 'L3', name: 'Vitamin C 1000mg', qty: 30, cost: 50, cat: 'Supplements', barcode: '6151100000017' }, // new, no price: markup
    { id: 'L4', name: 'Zinc Tablets', qty: 12, cost: 40, sell: 90, wholesale: 70, batch: 'ZN-9', expiry: '2028-01-31' }, // new, priced
    { id: 'L5', name: 'vitamin c 1000MG', qty: 10, cost: 50, batch: 'VC-2', expiry: '2027-12-31' },   // same new product again
    { id: 'L6', product_id: insulin, name: 'Insulin Glargine', qty: 5, cost: 9500, batch: 'INS-77', expiry: '2027-06-30' },
    { id: 'L7', product_id: consult, name: 'Consultation', qty: 1, cost: 1 },
    { id: 'L8', name: 'Freight', no_qty: true, amount: 1500 },
  ],
})
const pid1 = R1.purchase.id
const p1 = (await sup('select * from purchases where id = $1', [pid1])).rows[0]
const vitc = (await sup(`select id from products where business_id = $1 and name = 'Vitamin C 1000mg'`, [A])).rows
const zinc = (await sup(`select id from products where business_id = $1 and name = 'Zinc Tablets'`, [A])).rows
ok('A1 record_purchase returns the purchase, not replayed, complete', !!pid1 && R1.replayed === false && R1.complete === true, JSON.stringify(R1).slice(0, 300))
ok('A1 header totals: 20*85+100*21+30*50+12*40+10*50+5*9500+1*1+1500', Number(p1.total_cost) === 1700 + 2100 + 1500 + 480 + 500 + 47500 + 1 + 1500, p1.total_cost)
ok('A1 paid, balance, status pending, supplier trimmed, notes, due date', Number(p1.amount_paid) === 5000 && Number(p1.balance) === Number(p1.total_cost) - 5000
  && p1.status === 'pending' && p1.supplier_name === 'Emzor Distributors' && p1.notes === 'Invoice 778' && p1.due_date === '2026-12-31', JSON.stringify(p1))
ok('A1 recorded_by stamped from the login (owner)', p1.recorded_by === USERS.a.sub)
ok('A1 items keep every line with product_id, batch_id and ledger_base 0', p1.items.length === 8 && p1.items.filter((x) => !x.no_qty).every((x) => x.product_id && x.ledger_base === 0), JSON.stringify(p1.items))
ok('A1 a name match stocks the existing product (no duplicate)', (await count(`select count(*) n from products where business_id = $1 and lower(name) like 'paracetamol%'`, [A])) === 1
  && p1.items[1].product_id === para && p1.items[1].name === 'Paracetamol 500mg')
ok('A1 a new product is created once for two lines of the same name', vitc.length === 1 && p1.items[2].product_id === vitc[0].id && p1.items[4].product_id === vitc[0].id)
ok('A1 stock: amox 10+20, para 0+100, vit C 30+10, zinc 12, insulin 5, service none',
  (await prod(amox)).stock === 30 && (await prod(para)).stock === 100 && (await prod(vitc[0].id)).stock === 40 && (await prod(zinc[0].id)).stock === 12
  && (await prod(insulin)).stock === 5 && (await prod(consult)).stock === 0)
ok('A1 new product without a price gets the 50% markup; category and barcode kept', (await prod(vitc[0].id)).price === 75 && (await prod(vitc[0].id)).category === 'Supplements'
  && (await prod(vitc[0].id)).barcode === '6151100000017' && (await prod(vitc[0].id)).cost === 50)
ok('A1 new product with prices keeps them (retail and wholesale)', (await prod(zinc[0].id)).price === 90 && (await prod(zinc[0].id)).wholesale === 70)
ok('A1 existing product cost follows the purchase; its price is untouched without apply_price', (await prod(amox)).cost === 85 && (await prod(amox)).price === 150 && (await prod(para)).cost === 21)
{
  const m = (await sup(`select * from stock_movements where source_id = $1 order by source_line_id`, [pid1])).rows
  ok('A2 one purchase_receipt movement per stocked line (service and amount-only none)', m.length === 6 && m.every((x) => x.movement_type === 'purchase_receipt'), m.length)
  const l1 = m.find((x) => x.source_line_id === 'L1')
  ok('A2 movement: qty, before/after, source purchase/<id>/<line>, key, reason, actor from login', l1.quantity === 20 && l1.qty_before === 10 && l1.qty_after === 30
    && l1.source_type === 'purchase' && l1.idempotency_key === 'purchase:' + pid1 + ':L1' && l1.reason === 'Purchase from Emzor Distributors'
    && l1.actor_id === USERS.a.sub && l1.moved_by === 'a@x.test', JSON.stringify(l1))
  ok('A2 the line results carry the movement and batch ids', R1.lines.find((x) => x.line_id === 'L1').movement_id === l1.id && R1.lines.find((x) => x.line_id === 'L1').batch_id === l1.batch_id)
  ok('A2 statuses: received x6, service, amount_only', R1.lines.filter((x) => x.status === 'received').length === 6 && R1.lines.find((x) => x.line_id === 'L7').status === 'service'
    && R1.lines.find((x) => x.line_id === 'L8').status === 'amount_only')
}
{
  const d = (await sup(`select * from debts where source = 'purchase' and source_ref = $1`, [pid1])).rows
  ok('A3 one "we owe" debt for the balance', d.length === 1 && d[0].direction === 'we_owe' && Number(d[0].balance) === Number(p1.balance) && d[0].due_date === '2026-12-31'
    && d[0].party_name === 'Emzor Distributors' && d[0].description.startsWith('Purchase: Amoxicillin 500mg +7 more'), JSON.stringify(d))
  const pay = (await sup(`select * from purchase_payments where purchase_id = $1`, [pid1])).rows
  ok('A3 the amount paid at purchase is in the payment history once', pay.length === 1 && Number(pay[0].amount) === 5000 && pay[0].kind === 'at_purchase')
  const au = (await sup(`select * from audit_log where action = 'purchase.recorded' and target_id = $1`, [pid1])).rows
  ok('A3 one audit row: owner, staff/lines/products created', au.length === 1 && au[0].actor_type === 'owner' && au[0].metadata.products_created === 2 && au[0].metadata.lines.length === 8)
  ok('A3 result returns every product it stocks, with cost for the owner', R1.products.length === 6 && R1.products.every((x) => 'cost_price' in x))
}

// ═══ C. Batch integrity ═══════════════════════════════════════════════════════════════════════════════════════
{
  const b = (await sup(`select * from stock_batches where source_id = $1 order by source_line_id`, [pid1])).rows
  ok('C1 one batch per line with a batch or expiry (L1, L4, L5, L6)', b.length === 4 && b.map((x) => x.source_line_id).join() === 'L1,L4,L5,L6', b.map((x) => x.source_line_id).join())
  const ins = b.find((x) => x.source_line_id === 'L6')
  ok('C1 batch: product, number, expiry, quantity, received = supply date, supplier, received_by, source', ins.product_id === insulin && ins.batch_number === 'INS-77'
    && String(ins.expiry_date.toISOString()).startsWith('2027-06-30') && ins.quantity === 5 && String(ins.date_received.toISOString()).startsWith('2026-12-10')
    && ins.supplier_source === 'Emzor Distributors' && ins.received_by === 'a@x.test' && ins.source_type === 'purchase', JSON.stringify(ins))
  ok('C1 the movement points at the batch', (await count(`select count(*) n from stock_movements where batch_id = $1 and source_line_id = 'L6'`, [ins.id])) === 1)
  ok('C2 a tracked product\'s stock equals its batches', (await count(`select sum(quantity) n from stock_batches where product_id = $1`, [insulin])) === (await prod(insulin)).stock)
  ok('C2 vitamin C: two lines, one with a batch (10), stock 40', (await count(`select sum(quantity) n from stock_batches where product_id = $1`, [vitc[0].id])) === 10)
  ok('C3 items remember the batch of each line', p1.items[5].batch_id === ins.id)
}

// ═══ B. Retries and failures ═════════════════════════════════════════════════════════════════════════════════
{
  const rk = key()
  const first = await record('a', { requestKey: rk, items: [{ id: 'X1', product_id: para, name: 'Paracetamol 500mg', qty: 7, cost: 21 }] })
  const before = (await prod(para)).stock
  const again = await record('a', { requestKey: rk, items: [{ id: 'X1', product_id: para, name: 'Paracetamol 500mg', qty: 7, cost: 21 }] })
  ok('B1 the same request key replays: same purchase, replayed, nothing added', again.replayed === true && again.purchase.id === first.purchase.id && (await prod(para)).stock === before)
  ok('B1 one purchase and one debt for that key', (await count(`select count(*) n from purchases where request_key = $1`, [rk])) === 1
    && (await count(`select count(*) n from debts where source_ref = $1`, [first.purchase.id])) === 1)
  ok('B1 replay answer has the lines and products', again.lines.length === 1 && again.lines[0].status === 'received' && again.products.length === 1)
  await expectError('B1 a request key from business A cannot be replayed into business B (not a member)', () => record('b', { requestKey: rk, biz: A, items: [{ id: 'X', name: 'x', qty: 1, cost: 1 }] }), '42501')
}
{
  const purchasesBefore = await count(`select count(*) n from purchases where business_id = $1`, [A])
  const productsBefore = await count(`select count(*) n from products where business_id = $1`, [A])
  const amoxBefore = (await prod(amox)).stock
  await expectError('B2 a tracked product without its batch refuses the whole purchase, naming the line', () => record('a', { items: [
    { id: 'Y1', product_id: amox, name: 'Amoxicillin 500mg', qty: 5, cost: 85 },
    { id: 'Y2', name: 'Brand New Syrup', qty: 5, cost: 300 },
    { id: 'Y3', product_id: insulin, name: 'Insulin Glargine', qty: 2, cost: 9500, batch: 'INS-78' },
  ] }), 'Line 3 (Insulin Glargine): this product is tracked by batch and expiry; enter the expiry date')
  ok('B2 nothing was saved: no purchase, no new product, no stock', (await count(`select count(*) n from purchases where business_id = $1`, [A])) === purchasesBefore
    && (await count(`select count(*) n from products where business_id = $1`, [A])) === productsBefore && (await prod(amox)).stock === amoxBefore)
  await expectError('B3 a quantity that is not whole refuses the purchase', () => record('a', { items: [{ id: 'Z1', product_id: amox, name: 'Amox', qty: 1.5, cost: 1 }] }), 'whole number')
  await expectError('B3 two lines with the same id refuse the purchase', () => record('a', { items: [{ id: 'D', product_id: amox, name: 'A', qty: 1, cost: 1 }, { id: 'D', product_id: amox, name: 'A', qty: 1, cost: 1 }] }), 'reference')
  await expectError('B3 a missing request key is refused', () => record('a', { requestKey: '', items: [{ id: 'K', product_id: amox, name: 'A', qty: 1, cost: 1 }] }), 'request reference')
  await expectError('B3 a future supply date is refused', () => record('a', { date: '2099-01-01', items: [{ id: 'F', product_id: amox, name: 'A', qty: 1, cost: 1 }] }), 'not in the future')
  // Two products with one name: refused, never guessed.
  await product('Ibuprofen 400mg', 0)
  await product('IBUPROFEN 400MG', 0)
  await expectError('B4 a name two products share is refused (pick one)', () => record('a', { items: [{ id: 'I1', name: 'ibuprofen 400mg', qty: 3, cost: 10 }] }), 'more than one product')
}

// ═══ G. Permissions ══════════════════════════════════════════════════════════════════════════════════════════
{
  await expectError('G1 a Sales Rep (no "Add products") cannot create a product through a purchase', () => record('repA1', { items: [
    { id: 'G1a', product_id: para, name: 'Paracetamol 500mg', qty: 1, cost: 21 },
    { id: 'G1b', name: 'Unknown Cream', qty: 2, cost: 100 },
  ] }), 'not allowed to add products')
  ok('G1 ... and nothing of that purchase was saved', (await count(`select count(*) n from products where name = 'Unknown Cream'`)) === 0)
  const r = await record('repA1', { items: [{ id: 'G2', product_id: para, name: 'Paracetamol 500mg', qty: 2, cost: 21, sell: 999, apply_price: true }] })
  ok('G2 a Sales Rep records a purchase of existing products (any member may)', r.complete && r.lines[0].status === 'received')
  ok('G2 ... a price they entered is not applied without "Edit prices", and is reported', (await prod(para)).price === 40 && r.prices_skipped.length === 1 && r.prices_skipped[0].product_id === para)
  ok('G2 ... and they do not see cost prices in the answer', r.products.every((x) => !('cost_price' in x)))
  ok('G2 ... audit says staff', (await sup(`select actor_type from audit_log where target_id = $1`, [r.purchase.id])).rows[0].actor_type === 'staff')
  const c = await record('clerkA', { items: [{ id: 'G3', product_id: amox, name: 'Amoxicillin 500mg', qty: 1, cost: 85, sell: 160, wholesale: 125, apply_price: true }] })
  ok('G3 a role with "Edit prices" changes retail and wholesale through a purchase', (await prod(amox)).price === 160 && (await prod(amox)).wholesale === 125 && c.prices.length === 1)
  const c2 = await record('clerkA', { items: [{ id: 'G3b', product_id: amox, name: 'Amoxicillin 500mg', qty: 1, cost: 85, sell: 999 }] })
  ok('G3 ... but never without apply_price (a pre-filled price is not a change)', (await prod(amox)).price === 160 && c2.prices.length === 0)
  const bu = await record('buyerA', { items: [{ id: 'G4', name: 'Buyer Product', qty: 4, cost: 10 }] })
  ok('G4 a role with "Add products" creates the product', bu.created_products === 1 && (await count(`select count(*) n from products where name = 'Buyer Product' and stock = 4`)) === 1)
  await expectError('G5 a member of another business cannot record into A', () => record('repB1', { biz: A, items: [{ id: 'G5', product_id: para, name: 'P', qty: 1, cost: 1 }] }), '42501')
  await expectError('G5 an outsider cannot record a purchase', () => record('outsider', { biz: A, items: [{ id: 'G5b', product_id: para, name: 'P', qty: 1, cost: 1 }] }), '42501')
  await expectError('G5 anon cannot call record_purchase', () => record('anon', { biz: A, items: [{ id: 'G5c', product_id: para, name: 'P', qty: 1, cost: 1 }] }), 'permission denied')
  await expectError('G6 a product of business B cannot be received into A', async () => {
    const bProd = await product('B Only', 0, { biz: B })
    return record('a', { items: [{ id: 'G6', product_id: bProd, name: 'B Only', qty: 3, cost: 10 }] })
  }, 'no longer in Inventory')
  await expectError('G6 business B cannot use its own key to receive A\'s product', () => record('b', { biz: B, items: [{ id: 'G6b', product_id: para, name: 'Paracetamol 500mg', qty: 3, cost: 10 }] }), 'no longer in Inventory')
  await expectError('G7 the platform admin (not a member) cannot record into A', () => record('admin', { biz: A, items: [{ id: 'G7', product_id: para, name: 'P', qty: 1, cost: 1 }] }), '42501')
}
{
  // Plan: expired (restricted) refuses new products but not restocking; the product limit is enforced.
  // Enforcement started long ago, so a plan that expired 60 days ago is past its grace week.
  await sup(`create or replace function public.plan_enforcement_started_at() returns timestamptz language sql immutable as $$ select timestamptz '2026-01-01' $$`)
  await sup(`update businesses set plan = 'basic', plan_expires_at = now() - interval '60 days' where id = $1`, [A])
  await expectError('G8 an expired plan refuses new products in a purchase', () => record('a', { items: [{ id: 'P1', name: 'Plan Test Product', qty: 1, cost: 10 }] }), 'plan has expired')
  const rs = await record('a', { items: [{ id: 'P2', product_id: para, name: 'Paracetamol 500mg', qty: 1, cost: 21 }] })
  ok('G8 ... restocking existing products still works', rs.complete)
  await sup(`update businesses set plan = 'basic', plan_expires_at = now() + interval '60 days' where id = $1`, [A])
  const n = await count(`select count(*) n from products where business_id = $1`, [A])
  await sup(`create or replace function public.plan_limit(p_plan text, p_what text) returns integer language sql immutable as $$ select case when p_what = 'products' then ${n} end $$`)
  await expectError('G8 the plan\'s product limit is enforced inside the function', () => record('a', { items: [{ id: 'P3', name: 'One Too Many', qty: 1, cost: 10 }] }), 'over your plan')
  ok('G8 ... and nothing was saved', (await count(`select count(*) n from products where name = 'One Too Many'`)) === 0)
  await db.exec(extract('carehub_20261214_plan_enforcement.sql', /create or replace function public\.plan_limit[\s\S]*?\n\$\$;/))
}

// ═══ B (older purchases). Retry and dismiss ═══════════════════════════════════════════════════════════════
// A purchase recorded the old way (browser): the header, then one receipt that landed and two that did not.
async function legacy(who, { lines, received, createdAt = null }) {
  const items = lines.map((l) => ({ id: l.id, product_id: l.pid || null, name: l.name, qty: l.qty, cost: l.cost, sell: null, wholesale: null, batch: l.batch || null, expiry: l.expiry || null, barcode: null, cat: 'Medicines' }))
  const total = lines.reduce((s, l) => s + l.qty * l.cost, 0)
  const row = (await as(who, `insert into purchases (business_id, supplier_name, product_name, quantity, cost_price, total_cost, amount_paid, balance, supply_date, due_date, status, notes, items)
      values ($1,'OldSupplier','x',1,1,$2,0,$2,'2026-12-01','','pending','',$3) returning id`, [A, total, JSON.stringify(items)])).rows[0]
  if (createdAt) await sup(`update purchases set created_at = $2 where id = $1`, [row.id, createdAt])
  for (const l of lines.filter((x) => received.includes(x.id))) {
    await as(who, `select receive_stock($1,$2,$3,'purchase_receipt',$4,'purchase',$5,$6,'Purchase from OldSupplier',null,null,'2026-12-01','OldSupplier')`,
      [A, l.pid, l.qty, 'purchase:' + row.id + ':' + l.id, row.id, l.id])
  }
  return row.id
}
const ceftri = await product('Ceftriaxone 1g', 0, { cost: 500 })
const old1 = await legacy('repA1', { lines: [
  { id: 'o1', pid: para, name: 'Paracetamol 500mg', qty: 10, cost: 20 },
  { id: 'o2', pid: ceftri, name: 'Ceftriaxone 1g', qty: 6, cost: 500 },
  { id: 'o3', pid: insulin, name: 'Insulin Glargine', qty: 3, cost: 9000 },   // tracked, no batch: cannot be received
], received: ['o1'] })
{
  const s = (await as('a', 'select get_purchase_inventory_sync($1) r', [old1])).rows[0].r
  ok('B5 the sync state shows o1 received and o2/o3 missing', s.missing === 2 && s.lines.find((x) => x.line_id === 'o1').status === 'received'
    && s.lines.find((x) => x.line_id === 'o2').status === 'missing' && s.complete === false && s.can_retry === true, JSON.stringify(s))
  const list = (await as('a', 'select list_purchases_needing_inventory_sync($1) r', [A])).rows[0].r
  ok('B5 the business list offers that purchase with its 2 missing lines', list.some((x) => x.purchase_id === old1 && Number(x.missing) === 2), JSON.stringify(list))
  ok('B5 purchases recorded by record_purchase are never listed', !list.some((x) => x.purchase_id === pid1))
  await expectError('B6 another member who did not record it, without edit purchases/stock, cannot retry', () => as('repA2', 'select sync_purchase_inventory($1)', [old1]), 'not allowed')
  await expectError('B6 another business cannot read the sync state', () => as('b', 'select get_purchase_inventory_sync($1)', [old1]), 'Purchase not found')
  await expectError('B6 another business cannot retry it', () => as('b', 'select sync_purchase_inventory($1)', [old1]), 'Purchase not found')
  const ceftriBefore = (await prod(ceftri)).stock
  const paraBefore = (await prod(para)).stock
  const r = (await as('repA1', 'select sync_purchase_inventory($1) r', [old1])).rows[0].r
  ok('B7 the person who recorded it may retry: o2 received, o3 failed with a reason, o1 untouched', r.received.length === 1 && r.received[0].line_id === 'o2'
    && r.failed.length === 1 && r.failed[0].line_id === 'o3' && /batch/.test(r.failed[0].reason), JSON.stringify(r))
  ok('B7 stock: ceftriaxone +6, paracetamol unchanged (never received twice)', (await prod(ceftri)).stock === ceftriBefore + 6 && (await prod(para)).stock === paraBefore)
  const m = (await sup(`select * from stock_movements where source_id = $1 and source_line_id = 'o2'`, [old1])).rows
  ok('B7 the retry used the original key purchase:<id>:<line>', m.length === 1 && m[0].idempotency_key === 'purchase:' + old1 + ':o2' && m[0].actor_id === USERS.repA1.sub)
  const r2 = (await as('a', 'select sync_purchase_inventory($1) r', [old1])).rows[0].r
  ok('B8 a second retry receives nothing again (o3 still fails)', r2.received.length === 0 && r2.failed.length === 1 && (await prod(ceftri)).stock === ceftriBefore + 6)
  ok('B8 every retry is audited', (await count(`select count(*) n from audit_log where action = 'purchase.inventory_synced' and target_id = $1`, [old1])) === 2)
  await expectError('B9 dismiss needs a reason', () => as('a', `select dismiss_purchase_inventory_sync($1, array['o3'], '')`, [old1]), 'Say why')
  const d = (await as('a', `select dismiss_purchase_inventory_sync($1, array['o3','o1'], 'Added by hand in Inventory on 2 Dec') r`, [old1])).rows[0].r
  ok('B9 dismiss records only missing lines (o3, not o1)', d.dismissed.length === 1 && d.dismissed[0].line_id === 'o3' && d.lines.find((x) => x.line_id === 'o3').status === 'dismissed')
  const list2 = (await as('a', 'select list_purchases_needing_inventory_sync($1) r', [A])).rows[0].r
  ok('B9 the purchase leaves the list once nothing is missing', !list2.some((x) => x.purchase_id === old1))
  await expectError('B10 dismissals cannot be changed by the API (no grant)', () => as('a', `update purchase_inventory_sync_dismissals set reason = 'x'`), 'permission denied')
  await expectError('B10 dismissals cannot be removed, even by the table owner (append-only trigger)', () => sup(`delete from purchase_inventory_sync_dismissals`), 'permanent record')
  ok('B10 members read their business\'s dismissals', (await as('a', 'select count(*) n from purchase_inventory_sync_dismissals')).rows[0].n === 1)
  ok('B10 other businesses do not', Number((await as('b', 'select count(*) n from purchase_inventory_sync_dismissals')).rows[0].n) === 0)
}
{
  // Before the cutoff and with no receipt at all: its stock may have gone straight onto the product, so never offered.
  const pre = await legacy('a', { lines: [{ id: 'q1', pid: para, name: 'Paracetamol 500mg', qty: 4, cost: 20 }], received: [], createdAt: '2026-11-01 10:00' })
  const s = (await as('a', 'select get_purchase_inventory_sync($1) r', [pre])).rows[0].r
  ok('B11 a pre-cutoff purchase with no receipts is "legacy", not missing', s.lines[0].status === 'legacy' && s.missing === 0)
  // An all-failed purchase after the cutoff is offered (nothing landed at all).
  const allFailed = await legacy('a', { lines: [{ id: 'w1', pid: ceftri, name: 'Ceftriaxone 1g', qty: 2, cost: 500 }], received: [] })
  ok('B11 a recent purchase where every line failed is offered', (await as('a', 'select get_purchase_inventory_sync($1) r', [allFailed])).rows[0].r.missing === 1)
  // Edit Purchase also completes a missing line: afterwards it is "received" and the retry adds nothing.
  ok('B12 mgrA (edit purchases) may retry', (await as('mgrA', 'select get_purchase_inventory_sync($1) r', [allFailed])).rows[0].r.can_retry === true)
}

// ═══ E. A purchase recorded in one transaction is edited by the existing Edit Purchase ═══════════════════════
// record_purchase writes items with product_id, batch_id and ledger_base 0 and receipts keyed by purchase and line,
// so edit_purchase (carehub_20270223) must see every unit as received and move stock by the difference only.
{
  const before = (await prod(para)).stock
  const RE = await record('a', { supplier: 'Edit Check Ltd', items: [
    { id: 'E1', product_id: para, name: 'Paracetamol 500mg', qty: 10, cost: 20 },
    { id: 'E2', product_id: insulin, name: 'Insulin Glargine', qty: 2, cost: 9500, batch: 'INS-E2', expiry: '2027-09-30' },
  ] })
  const pe = RE.purchase.id
  const forEdit = (await as('a', 'select get_purchase_for_edit($1) r', [pe])).rows[0].r
  const e1 = forEdit.items.find((x) => x.id === 'E1')
  const e2 = forEdit.items.find((x) => x.id === 'E2')
  ok('E1 Edit Purchase sees every unit of a recorded line as received, and nothing locked',
    e1?.received === 10 && e2?.received === 2 && !e1.locked && !e2.locked && forEdit.can_edit === true, JSON.stringify(forEdit.items))
  const row = (await sup('select * from purchases where id = $1', [pe])).rows[0]
  const items = forEdit.items.map((x) => ({ id: x.id, product_id: x.product_id, name: x.name, qty: x.id === 'E1' ? 6 : x.qty, cost: x.cost, sell: x.sell ?? null,
    wholesale: x.wholesale ?? null, batch: x.batch, expiry: x.expiry, barcode: x.barcode ?? null, cat: x.cat }))
  await as('a', `select edit_purchase(p_purchase_id => $1, p_supplier_name => $2, p_supply_date => $3::date, p_due_date => null, p_notes => '',
      p_items => $4::jsonb, p_amount_paid => null, p_reason => 'four were not delivered', p_staff_name => null,
      p_expected_edit_count => $5, p_expected_amount_paid => $6) r`,
    [pe, row.supplier_name, row.supply_date, JSON.stringify(items), row.edit_count || 0, Number(row.amount_paid)])
  ok('E2 editing 10 -> 6 takes back exactly 4 (stock = before + 6)', (await prod(para)).stock === before + 6, (await prod(para)).stock)
  const again = (await as('a', 'select get_purchase_for_edit($1) r', [pe])).rows[0].r
  ok('E2 the line now shows 6 received; the batch line is untouched', again.items.find((x) => x.id === 'E1')?.received === 6
    && again.items.find((x) => x.id === 'E2')?.received === 2, JSON.stringify(again.items))
  ok('E3 the edited purchase is not offered for inventory sync', (await as('a', 'select get_purchase_inventory_sync($1) r', [pe])).rows[0].r.missing === 0)
}

// ═══ ACLs ════════════════════════════════════════════════════════════════════════════════════════════════════
{
  const acl = (await sup(`select p.proname, p.prosecdef, p.proconfig::text cfg, coalesce(p.proacl::text, '') acl from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('record_purchase','get_purchase_inventory_sync','list_purchases_needing_inventory_sync','sync_purchase_inventory',
       'dismiss_purchase_inventory_sync','purchase_line_sync_state','purchase_record_result','purchase_sync_allowed','purchase_sync_cutoff')`)).rows
  const api = acl.filter((x) => !x.proname.startsWith('purchase_'))
  ok('ACL the five API functions: SECURITY DEFINER, search_path pinned, authenticated only', api.length === 5 && api.every((x) => x.prosecdef && /search_path=public, pg_temp/.test(x.cfg)
    && /authenticated=X/.test(x.acl) && !/anon=/.test(x.acl) && !/(^|[{,])=X/.test(x.acl)), JSON.stringify(api))
  const helpers = acl.filter((x) => x.proname.startsWith('purchase_'))
  ok('ACL helpers are not executable by API roles', helpers.length === 4 && helpers.every((x) => !/authenticated=|anon=|(^|[{,])=X/.test(x.acl)), JSON.stringify(helpers))
  await expectError('ACL authenticated cannot call the state helper directly', () => as('a', `select purchase_line_sync_state(p) from purchases p limit 1`), 'permission denied')
}
finish()
