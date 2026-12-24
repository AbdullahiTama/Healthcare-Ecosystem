// carehub_20270419_purchase_orders_receiving on the production purchase chain (stand-ins, the ledger snapshot, every
// purchase migration through carehub_20270410, and the expiry triggers of carehub_20270412, applied live). Owner brief
// 2026-12-19, "A. Purchase and Inventory Tests" 1–10, plus partial receipts, over-receipt, cancel, permissions, tenancy
// and grants.
// Run: npm i --no-save @electric-sql/pglite@0.5.8 && node scripts/db-tests/purchaseOrdersReceiving.pglite.mjs
import fs from 'node:fs'
import { ok, finish, as, sup, db, applyMigrations, expectError, migrationPath, USERS, A, B, product, prod, count, key, record } from './_purchaseChain.mjs'

// Live columns the stand-ins lack: products.expiry_date (Inventory's Expiry column) and businesses.timezone with
// hr_business_tz / hr_today exactly as carehub_20270328_hr_employees (applied) defines them.
await db.exec(`ALTER TABLE public.products ADD COLUMN IF NOT EXISTS expiry_date date;
               ALTER TABLE public.businesses ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Africa/Lagos';`)
{
  const hr = fs.readFileSync(migrationPath('carehub_20270328_hr_employees.sql'), 'utf8')
  await db.exec(hr.match(/CREATE OR REPLACE FUNCTION public\.hr_business_tz[\s\S]*?\n\$\$;/)[0])
  await db.exec(hr.match(/CREATE OR REPLACE FUNCTION public\.hr_today[\s\S]*?\n\$\$;/)[0])
}
// delete_purchases (carehub_20270114) is on the chain; it needs member_can_delete exactly as carehub_20270112 defines it.
await db.exec(fs.readFileSync(migrationPath('carehub_20270112_expense_bulk_delete.sql'), 'utf8').match(/create or replace function public\.member_can_delete[\s\S]*?\$\$;\nrevoke[^\n]*\n/)[0])
// The expiry rule is carehub_20270412's (applied 2026-12-20): its two trigger functions and triggers, exactly as in the
// file. Its payment-filter part needs tables this chain does not stand in for, and is tested by its own suite.
{
  const exp = fs.readFileSync(migrationPath('carehub_20270412_purchase_expiry_and_payment_filters.sql'), 'utf8')
  await db.exec(exp.match(/-- ── 1\. Expiry from purchases reaches Inventory[\s\S]*?(?=\n-- Backfill:)/)[0])
}
await applyMigrations(['carehub_20270419_purchase_orders_receiving.sql'])

let oseq = 0
const okey = () => 'order-' + (++oseq).toString().padStart(6, '0') + '-key'
async function save(who, { biz = A, order = null, requestKey = okey(), supplier = 'MedSupply', expected = null, due = null, notes = '', items, version = null }) {
  return (await as(who, `select save_purchase_order($1, $2, $3, $4, $5::date, $6::date, $7, $8::jsonb, $9) r`,
    [biz, order, requestKey, supplier, expected, due, notes, JSON.stringify(items), version])).rows[0].r
}
async function receive(who, orderId, { requestKey = key(), date = '2026-12-15', paid = 0, lines = null } = {}) {
  return (await as(who, `select receive_purchase_order($1, $2, $3::date, $4, $5::jsonb) r`,
    [orderId, requestKey, date, paid, lines ? JSON.stringify(lines) : null])).rows[0].r
}
const orderRow = async (id) => (await sup('select * from purchase_orders where id = $1', [id])).rows[0]
const stockOf = async (id) => (await prod(id)).stock
const expiryOf = async (id) => (await sup('select expiry_date::text e from products where id = $1', [id])).rows[0].e
const line = (o, id) => o.lines.find((x) => x.id === id)

// ═══ A1–A2: a draft with every detail saves no stock ════════════════════════════════════════════════════════
const amox = await product('Amoxicillin 500mg caps', 10, { cost: 40, price: 70 })
const draftItems = [
  { id: 'L1', product_id: amox, name: 'Amoxicillin 500mg caps', qty: 50, cost: 42, batch: 'AMX-2401', expiry: '2027-06-30', cat: 'Medicines' },
  { id: 'L2', product_id: null, name: 'Vitamin C 1000mg', qty: 20, cost: 15, sell: 30, batch: 'VC-77', expiry: '2027-03-31', cat: 'Supplements' },
]
const stockBefore = await stockOf(amox)
const movesBefore = await count('select count(*) n from stock_movements where business_id = $1', [A])
const batchesBefore = await count('select count(*) n from stock_batches where business_id = $1', [A])
const purchasesBefore = await count('select count(*) n from purchases where business_id = $1', [A])
const draftKey = okey()
const d1 = await save('a', { requestKey: draftKey, supplier: 'MedSupply Ltd', expected: '2026-12-20', due: '2027-01-15', notes: 'Invoice INV-77', items: draftItems })
ok('A1 a draft keeps every line detail (product, name, qty, cost, batch, expiry)', d1.status === 'draft' && d1.lines.length === 2
  && line(d1, 'L1').product_id === amox && line(d1, 'L1').batch === 'AMX-2401' && line(d1, 'L1').expiry === '2027-06-30'
  && Number(line(d1, 'L1').cost) === 42 && line(d1, 'L2').name === 'Vitamin C 1000mg' && line(d1, 'L2').product_id === null, JSON.stringify(d1.lines))
ok('A1 the draft reports what is still to receive', d1.ordered_units === 70 && d1.received_units === 0 && d1.outstanding_units === 70 && Number(d1.total_cost) === 2400,
  JSON.stringify({ o: d1.ordered_units, r: d1.received_units, t: d1.total_cost }))
ok('A2 saving a draft does not change stock', (await stockOf(amox)) === stockBefore)
ok('A2 saving a draft writes no ledger movement, batch, purchase or new product',
  (await count('select count(*) n from stock_movements where business_id = $1', [A])) === movesBefore
  && (await count('select count(*) n from stock_batches where business_id = $1', [A])) === batchesBefore
  && (await count('select count(*) n from purchases where business_id = $1', [A])) === purchasesBefore
  && (await count(`select count(*) n from products where business_id = $1 and name = 'Vitamin C 1000mg'`, [A])) === 0)
ok('A2 saving a draft creates no supplier debt', (await count(`select count(*) n from debts where business_id = $1 and party_name = 'MedSupply Ltd'`, [A])) === 0)
ok('A2 the draft is audited', (await count(`select count(*) n from audit_log where action = 'purchase_order.saved' and target_id = $1`, [d1.id])) === 1)
const d1again = await save('a', { requestKey: draftKey, supplier: 'MedSupply Ltd', items: draftItems })
ok('A2 saving the same draft twice (retry) keeps one draft', d1again.replayed === true && d1again.id === d1.id
  && (await count('select count(*) n from purchase_orders where business_id = $1', [A])) === 1)

// ═══ A6: editing a draft (not received) updates it ═══════════════════════════════════════════════════════════
const edited = await save('a', { order: d1.id, supplier: 'MedSupply Ltd', expected: '2026-12-21', due: '2027-01-15', notes: 'Invoice INV-77 (revised)',
  version: d1.version, items: [{ ...draftItems[0], qty: 60, cost: 41, expiry: '2027-07-31' }, draftItems[1]] })
ok('A6 editing a draft changes its pending lines and details', line(edited, 'L1').qty === 60 && Number(line(edited, 'L1').cost) === 41
  && line(edited, 'L1').expiry === '2027-07-31' && edited.notes === 'Invoice INV-77 (revised)' && edited.expected_date === '2026-12-21'
  && edited.version === d1.version + 1 && edited.outstanding_units === 80, JSON.stringify(edited))
ok('A6 editing a draft still does not change stock', (await stockOf(amox)) === stockBefore)
await expectError('A6 an edit based on an old version is refused, not overwritten', () =>
  save('a', { order: d1.id, supplier: 'MedSupply Ltd', version: d1.version, items: draftItems }), '40001')
await expectError('A6 a Sales Rep who did not save the draft cannot change it', () =>
  save('repA1', { order: d1.id, supplier: 'MedSupply Ltd', items: draftItems }), '42501')
await expectError('A6 a line for a product of another business is refused', async () => {
  const foreign = await product('Foreign stock', 5, { biz: B })
  await save('a', { order: d1.id, supplier: 'MedSupply Ltd', items: [{ ...draftItems[0], product_id: foreign }] })
}, '22023')
await expectError('A6 a quantity that is not a whole number is refused', () =>
  save('a', { supplier: 'X', items: [{ id: 'Z', name: 'Thing', qty: 1.5, cost: 2 }] }), '22023')

// ═══ A3–A5: receive part, then the rest ══════════════════════════════════════════════════════════════════════
const r1 = await receive('a', d1.id, { lines: [{ line_id: 'L1', qty: 25 }] })
const afterR1 = await orderRow(d1.id)
ok('A3 receiving part of a draft adds exactly the delivered quantity', (await stockOf(amox)) === stockBefore + 25, await stockOf(amox))
ok('A3 the order is now partly received, line by line', afterR1.status === 'partially_received' && line(r1.order, 'L1').received === 25
  && line(r1.order, 'L1').outstanding === 35 && line(r1.order, 'L2').received === 0, JSON.stringify(r1.order.lines))
const receipt1 = (await sup('select * from purchases where id = $1', [r1.receipt.purchase.id])).rows[0]
ok('A3 the receipt is a purchase linked to the order, with the order\'s supplier and line id', receipt1.order_id === d1.id
  && receipt1.supplier_name === 'MedSupply Ltd' && receipt1.items.length === 1 && receipt1.items[0].id === 'L1' && receipt1.items[0].qty === 25
  && Number(receipt1.total_cost) === 25 * 41, JSON.stringify(receipt1))
const b1 = (await sup(`select * from stock_batches where business_id = $1 and source_id = $2`, [A, receipt1.id])).rows
ok('A4 the receipt made one batch with the purchase\'s batch number, expiry, supplier and source', b1.length === 1
  && b1[0].batch_number === 'AMX-2401' && b1[0].expiry_date?.toISOString().slice(0, 10) === '2027-07-31' && b1[0].supplier_source === 'MedSupply Ltd'
  && b1[0].quantity === 25 && b1[0].source_type === 'purchase' && b1[0].source_line_id === 'L1' && b1[0].product_id === amox, JSON.stringify(b1))
const mv1 = (await sup(`select * from stock_movements where business_id = $1 and source_id = $2`, [A, receipt1.id])).rows
ok('A4 one purchase_receipt movement, traceable to the purchase and line', mv1.length === 1 && mv1[0].movement_type === 'purchase_receipt'
  && mv1[0].quantity === 25 && mv1[0].source_line_id === 'L1' && mv1[0].batch_id === b1[0].id, JSON.stringify(mv1))
ok('A5 the expiry entered on the purchase is on the product in Inventory (the product had none)', (await expiryOf(amox)) === '2027-07-31', await expiryOf(amox))
ok('A3 receiving is audited with the lines delivered', (await count(`select count(*) n from audit_log where action = 'purchase_order.received' and target_id = $1`, [d1.id])) === 1)

await expectError('A3 receiving more than is outstanding is refused', () => receive('a', d1.id, { lines: [{ line_id: 'L1', qty: 36 }] }), '22023')
ok('A3 the refused delivery changed nothing', (await stockOf(amox)) === stockBefore + 25 && (await orderRow(d1.id)).status === 'partially_received')
await expectError('A3 a line listed twice in one delivery is refused', () =>
  receive('a', d1.id, { lines: [{ line_id: 'L1', qty: 1 }, { line_id: 'L1', qty: 1 }] }), '22023')
await expectError('A3 a line that is not on the order is refused', () => receive('a', d1.id, { lines: [{ line_id: 'NOPE', qty: 1 }] }), '22023')
await expectError('A3 a delivery of nothing is refused', () => receive('a', d1.id, { lines: [{ line_id: 'L1', qty: 0 }] }), '22023')

// A8: a lost answer — the same delivery sent again — receives nothing twice.
const rk = key()
const r2 = await receive('a', d1.id, { requestKey: rk, lines: [{ line_id: 'L1', qty: 35, batch: 'AMX-2402', expiry: '2027-09-30' }, { line_id: 'L2', qty: 20 }] })
const stockAfterR2 = await stockOf(amox)
const r2again = await receive('a', d1.id, { requestKey: rk, lines: [{ line_id: 'L1', qty: 35 }, { line_id: 'L2', qty: 20 }] })
ok('A8 retrying the same delivery returns the receipt already recorded', r2again.replayed === true && r2again.receipt.purchase.id === r2.receipt.purchase.id)
ok('A8 the retry added no stock and no second purchase', (await stockOf(amox)) === stockAfterR2 && stockAfterR2 === stockBefore + 60
  && (await count('select count(*) n from purchases where order_id = $1', [d1.id])) === 2, await stockOf(amox))
ok('A8 the retry wrote no second movement', (await count(`select count(*) n from stock_movements where business_id = $1 and source_id = $2`, [A, r2.receipt.purchase.id])) === 2)
const full = await orderRow(d1.id)
ok('A3 the order is received once everything is in', full.status === 'received' && r2.order.outstanding_units === 0, full.status)
await expectError('A8 receiving a fully received order again (new key) is refused', () => receive('a', d1.id), '22023')
ok('A8 ...and adds nothing', (await stockOf(amox)) === stockBefore + 60)

// The new product on L2 was created by the receipt (the receiver may add products: Owner) and is now on the order.
const vitc = (await sup(`select id, expiry_date::text e, stock from products where business_id = $1 and name = 'Vitamin C 1000mg'`, [A])).rows
ok('A1 a product entered on the purchase is linked to Inventory once received (created, stocked, with its expiry)',
  vitc.length === 1 && vitc[0].stock === 20 && vitc[0].e === '2027-03-31', JSON.stringify(vitc))
ok('A1 the order line now points at that product', (await orderRow(d1.id)).items.find((x) => x.id === 'L2').product_id === vitc[0].id)

// A5 (second batch): the delivery's own batch and expiry; the product keeps the earliest expiry on hand.
const b2 = (await sup(`select batch_number, expiry_date::text e, quantity from stock_batches where business_id = $1 and source_id = $2 and source_line_id = 'L1'`,
  [A, r2.receipt.purchase.id])).rows
ok('A9 the second delivery is its own batch with its own number and expiry', b2.length === 1 && b2[0].batch_number === 'AMX-2402' && b2[0].e === '2027-09-30' && b2[0].quantity === 35, JSON.stringify(b2))
ok('A5 the product keeps the earliest expiry on hand (2027-07-31, not the later batch)', (await expiryOf(amox)) === '2027-07-31', await expiryOf(amox))

// ═══ A7: editing an already received purchase moves stock by the difference only ══════════════════════════
{
  const pid = r2.receipt.purchase.id
  const forEdit = (await as('a', 'select get_purchase_for_edit($1) r', [pid])).rows[0].r
  const row = (await sup('select * from purchases where id = $1', [pid])).rows[0]
  const items = forEdit.items.map((x) => ({ id: x.id, product_id: x.product_id, name: x.name, qty: x.id === 'L1' ? 30 : x.qty, cost: x.cost,
    sell: x.sell ?? null, wholesale: x.wholesale ?? null, batch: x.batch, expiry: x.expiry, barcode: x.barcode ?? null, cat: x.cat }))
  const before = await stockOf(amox)
  const batchCount = await count('select count(*) n from stock_batches where product_id = $1', [amox])
  await as('a', `select edit_purchase(p_purchase_id => $1, p_supplier_name => $2, p_supply_date => $3::date, p_due_date => null, p_notes => '',
      p_items => $4::jsonb, p_amount_paid => null, p_reason => 'five were damaged and returned', p_staff_name => null,
      p_expected_edit_count => $5, p_expected_amount_paid => $6) r`,
    [pid, row.supplier_name, row.supply_date, JSON.stringify(items), row.edit_count || 0, Number(row.amount_paid)])
  ok('A7 editing a received purchase 35 -> 30 takes back exactly 5', (await stockOf(amox)) === before - 5, await stockOf(amox))
  ok('A7 the edit creates no new batch', (await count('select count(*) n from stock_batches where product_id = $1', [amox])) === batchCount)
  ok('A7 the original receipt movement is kept; the difference is a separate movement',
    (await count(`select count(*) n from stock_movements where source_id = $1 and source_line_id = 'L1' and movement_type = 'purchase_receipt' and quantity = 35`, [pid])) === 1
    && (await count(`select count(*) n from stock_movements where source_id = $1 and source_line_id = 'L1' and quantity = -5`, [pid])) === 1)
  ok('A7 who, when and why are in the audit trail', (await count(`select count(*) n from audit_log where action = 'purchase.edited' and target_id = $1
      and metadata::text like '%damaged%'`, [pid])) === 1)
  const reopened = await orderRow(d1.id)
  ok('A7 the order follows its receipts: 5 of L1 are outstanding again, so it is partly received', reopened.status === 'partially_received', reopened.status)
  const lines = (await as('a', 'select get_purchase_orders($1, $2) r', [A, 'open'])).rows[0].r.find((x) => x.id === d1.id)
  ok('A7 ...and shows 55 of 60 received', line(lines, 'L1').received === 55 && line(lines, 'L1').outstanding === 5, JSON.stringify(lines?.lines))
}

// ═══ A9–A10: one product, two suppliers, two batches ════════════════════════════════════════════════════════
const para = await product('Paracetamol 500mg tabs', 0, { cost: 5, price: 10 })
const oa = await save('a', { supplier: 'Alpha Pharma', items: [{ id: 'P1', product_id: para, name: 'Paracetamol 500mg tabs', qty: 100, cost: 5.5, batch: 'ALP-1', expiry: '2027-12-31' }] })
const ob = await save('a', { supplier: 'Beta Distributors', items: [{ id: 'P1', product_id: para, name: 'Paracetamol 500mg tabs', qty: 40, cost: 6.25, batch: 'BET-9', expiry: '2027-05-31' }] })
await receive('a', oa.id)
ok('A5 a product with no stock takes the received batch\'s expiry', (await expiryOf(para)) === '2027-12-31')
await receive('a', ob.id)
const paraBatches = (await as('a', 'select get_product_batches($1) r', [para])).rows[0].r
ok('A9 the product has two batches, one per supplier', paraBatches.length === 2, JSON.stringify(paraBatches))
const alpha = paraBatches.find((x) => x.supplier === 'Alpha Pharma'), beta = paraBatches.find((x) => x.supplier === 'Beta Distributors')
ok('A10 each batch keeps its own batch number, expiry and quantity', alpha?.batch_number === 'ALP-1' && alpha.expiry_date === '2027-12-31' && alpha.quantity === 100
  && beta?.batch_number === 'BET-9' && beta.expiry_date === '2027-05-31' && beta.quantity === 40, JSON.stringify(paraBatches))
ok('A10 each batch keeps its own unit cost from its purchase (for people who may see costs)', Number(alpha.unit_cost) === 5.5 && Number(beta.unit_cost) === 6.25)
ok('A10 each batch names the purchase it came from', alpha.purchase_supplier === 'Alpha Pharma' && beta.purchase_supplier === 'Beta Distributors'
  && alpha.purchase_id !== beta.purchase_id && alpha.received_qty === 100 && beta.received_qty === 40)
ok('A10 batches are listed soonest expiry first', paraBatches[0].batch_number === 'BET-9')
ok('A5 the product shows the earliest expiry on hand (Beta\'s 2027-05-31), the Alpha batch keeps 2027-12-31', (await expiryOf(para)) === '2027-05-31'
  && (await sup(`select expiry_date::text e from stock_batches where batch_number = 'ALP-1'`)).rows[0].e === '2027-12-31')
ok('A10 stock is the sum of both receipts', (await stockOf(para)) === 140)

// Cost confidentiality (CODE_AUDIT A25): Price Clerk may not see cost prices.
const clerkView = (await as('clerkA', 'select get_product_batches($1) r', [para])).rows[0].r
ok('A10 people who may not see cost prices get the batches without unit cost', clerkView.length === 2 && clerkView.every((x) => x.unit_cost === null), JSON.stringify(clerkView))

// ═══ Expiry is never invented; corrections follow ══════════════════════════════════════════════════════════
{
  const gauze = await product('Gauze roll', 3)
  await sup(`update products set expiry_date = '2028-01-01' where id = $1`, [gauze])
  const o = await save('a', { supplier: 'Alpha Pharma', items: [{ id: 'G1', product_id: gauze, name: 'Gauze roll', qty: 10, cost: 3 }] })
  const g = await receive('a', o.id)
  ok('A5 a purchase without an expiry leaves the product\'s date alone (no date invented)', (await expiryOf(gauze)) === '2028-01-01')
  ok('A5 ...the stock is received and no batch with a made-up date is created', (await stockOf(gauze)) === 13
    && (await count(`select count(*) n from stock_batches where product_id = $1 and expiry_date is not null`, [gauze])) === 0
    && (await count(`select count(*) n from stock_movements where source_id = $1 and movement_type = 'purchase_receipt'`, [g.receipt.purchase.id])) === 1)
  const neo = await product('No-date item', 0)
  const o2 = await save('a', { supplier: 'Alpha Pharma', items: [{ id: 'N1', product_id: neo, name: 'No-date item', qty: 4, cost: 3 }] })
  await receive('a', o2.id)
  ok('A5 a product with no date stays without one when the purchase had none', (await expiryOf(neo)) === null)
}
{
  // A later batch with an earlier date on a product that has stock: the product moves to the earlier date.
  const ib = await product('Ibuprofen 200mg', 0)
  const o1 = await save('a', { supplier: 'Alpha Pharma', items: [{ id: 'I1', product_id: ib, name: 'Ibuprofen 200mg', qty: 10, cost: 3, batch: 'IB-1', expiry: '2027-10-31' }] })
  await receive('a', o1.id)
  const o2 = await save('a', { supplier: 'Beta Distributors', items: [{ id: 'I1', product_id: ib, name: 'Ibuprofen 200mg', qty: 10, cost: 3, batch: 'IB-2', expiry: '2028-10-31' }] })
  await receive('a', o2.id)
  ok('A5 a later-dated batch does not push the product\'s date past stock still on hand', (await expiryOf(ib)) === '2027-10-31')
  // Correcting a batch expiry (Edit purchase) moves the product when it still shows the old date (carehub_20270412's
  // rule, live; on a receipt from an order exactly as on a purchase recorded directly).
  await sup(`update stock_batches set expiry_date = '2027-11-30' where product_id = $1 and batch_number = 'IB-1'`, [ib])
  ok('A6 correcting the batch the product\'s date came from moves the product\'s date', (await expiryOf(ib)) === '2027-11-30')
  await sup(`update stock_batches set expiry_date = '2028-12-31' where product_id = $1 and batch_number = 'IB-2'`, [ib])
  ok('A6 correcting another batch leaves the product\'s date alone', (await expiryOf(ib)) === '2027-11-30', await expiryOf(ib))
  const ibBatches = (await sup(`select batch_number, expiry_date::text e from stock_batches where product_id = $1 order by batch_number`, [ib])).rows
  ok('A6 each batch keeps its own corrected expiry', ibBatches.map((x) => x.batch_number + ' ' + x.e).join(', ') === 'IB-1 2027-11-30, IB-2 2028-12-31', JSON.stringify(ibBatches))
  ok('the receiving migration adds no expiry trigger of its own (one receipt trigger, one correction trigger)',
    (await count(`select count(*) n from pg_trigger where tgrelid = 'public.stock_movements'::regclass and not tgisinternal and tgname like '%expiry%'`)) === 1
    && (await count(`select count(*) n from pg_trigger where tgrelid = 'public.stock_batches'::regclass and not tgisinternal and tgname like '%expiry%'`)) === 1)
}

// ═══ Partial receipts: authorised raise, cancel, deletion reopens ═════════════════════════════════════════
{
  const sy = await product('Syringes 5ml', 0)
  const o = await save('a', { supplier: 'Gamma Med', items: [{ id: 'S1', product_id: sy, name: 'Syringes 5ml', qty: 10, cost: 2 }, { id: 'S2', name: 'Cotton wool 100g', qty: 5, cost: 4 }] })
  const r = await receive('a', o.id, { lines: [{ line_id: 'S1', qty: 6 }] })
  await expectError('partly received: a line cannot go below what was received', () =>
    save('a', { order: o.id, supplier: 'Gamma Med', items: [{ id: 'S1', product_id: sy, name: 'Syringes 5ml', qty: 5, cost: 2 }, { id: 'S2', name: 'Cotton wool 100g', qty: 5, cost: 4 }] }), '22023')
  await expectError('partly received: a received line cannot be removed', () =>
    save('a', { order: o.id, supplier: 'Gamma Med', items: [{ id: 'S2', name: 'Cotton wool 100g', qty: 5, cost: 4 }] }), '22023')
  // The draft's author is a Sales Rep: once partly received, only Owner / Edit purchases may change it.
  const repOrder = await save('repA1', { supplier: 'Gamma Med', items: [{ id: 'R1', product_id: sy, name: 'Syringes 5ml', qty: 4, cost: 2 }] })
  const repEdit = await save('repA1', { order: repOrder.id, supplier: 'Gamma Med', items: [{ id: 'R1', product_id: sy, name: 'Syringes 5ml', qty: 3, cost: 2 }] })
  ok('the person who saved a draft may change it', line(repEdit, 'R1').qty === 3 && repEdit.can_manage === true)
  await receive('repA1', repOrder.id, { lines: [{ line_id: 'R1', qty: 1 }] })
  await expectError('a partly received order is changed only by the Owner or Edit purchases (the Rep author is refused)', () =>
    save('repA1', { order: repOrder.id, supplier: 'Gamma Med', items: [{ id: 'R1', product_id: sy, name: 'Syringes 5ml', qty: 8, cost: 2 }] }), '42501')
  const raised = await save('mgrA', { order: repOrder.id, supplier: 'Gamma Med', items: [{ id: 'R1', product_id: sy, name: 'Syringes 5ml', qty: 8, cost: 2 }] })
  ok('the authorised raise (Edit purchases) lets more be received than first ordered', line(raised, 'R1').outstanding === 7)
  const before = await stockOf(sy)
  await receive('mgrA', repOrder.id, { lines: [{ line_id: 'R1', qty: 7 }] })
  ok('...and the extra is received once', (await stockOf(sy)) === before + 7 && (await orderRow(repOrder.id)).status === 'received')

  // Cancel the rest of an order.
  await expectError('a Sales Rep cannot cancel someone else\'s order', () => as('repA2', 'select cancel_purchase_order($1, $2)', [o.id, 'not coming']), '42501')
  await expectError('a reason is required to cancel', () => as('a', 'select cancel_purchase_order($1, $2)', [o.id, ' ']), '22023')
  const stockBeforeCancel = await stockOf(sy)
  const cancelled = (await as('a', 'select cancel_purchase_order($1, $2) r', [o.id, 'Supplier out of stock'])).rows[0].r
  ok('cancelling keeps what was received and the receipt', cancelled.status === 'cancelled' && (await stockOf(sy)) === stockBeforeCancel
    && (await count('select count(*) n from purchases where order_id = $1', [o.id])) === 1 && cancelled.cancel_reason === 'Supplier out of stock')
  await expectError('nothing more can be received on a cancelled order', () => receive('a', o.id), '22023')
  await expectError('a cancelled order cannot be changed', () => save('a', { order: o.id, supplier: 'Gamma Med', items: [{ id: 'S1', product_id: sy, name: 'Syringes 5ml', qty: 10, cost: 2 }] }), '22023')
  ok('cancelling is audited with the reason', (await count(`select count(*) n from audit_log where action = 'purchase_order.cancelled' and target_id = $1
     and metadata ->> 'reason' = 'Supplier out of stock'`, [o.id])) === 1)

  // Deleting a receipt (Purchases → Delete) takes its stock back and reopens the order.
  const del = await save('a', { supplier: 'Gamma Med', items: [{ id: 'D1', product_id: sy, name: 'Syringes 5ml', qty: 5, cost: 2 }] })
  const dr = await receive('a', del.id)
  ok('received before deletion', (await orderRow(del.id)).status === 'received')
  await as('a', 'select delete_purchases($1, $2::uuid[])', [A, [dr.receipt.purchase.id]])
  ok('deleting the receipt reopens the order as a draft', (await orderRow(del.id)).status === 'draft', (await orderRow(del.id)).status)
  void r
}

// ═══ Who may receive (record_purchase's own rules still apply) ═════════════════════════════════════════════
{
  const o = await save('repA1', { supplier: 'Delta', items: [{ id: 'X1', name: 'Brand new product by rep', qty: 3, cost: 9 }] })
  await expectError('a person who may not add products cannot receive a line that would create one', () => receive('repA1', o.id), '42501')
  ok('...and nothing was received', (await orderRow(o.id)).status === 'draft'
    && (await count(`select count(*) n from products where name = 'Brand new product by rep'`)) === 0)
}

// ═══ Tenancy, anonymous, grants ════════════════════════════════════════════════════════════════════════════
await expectError('another business cannot read A\'s orders', () => as('b', 'select get_purchase_orders($1)', [A]), '42501')
await expectError('another business cannot receive A\'s order', () => receive('b', d1.id), 'P0002')
await expectError('another business cannot cancel A\'s order', () => as('b', 'select cancel_purchase_order($1, $2)', [d1.id, 'no reason']), 'P0002')
await expectError('another business cannot change A\'s order', () => save('b', { biz: A, order: d1.id, items: draftItems }), '42501')
await expectError('another business cannot read A\'s product batches', () => as('b', 'select get_product_batches($1)', [para]), 'P0002')
ok('another business sees none of A\'s orders through the table', (await as('b', 'select count(*)::int n from purchase_orders')).rows[0].n === 0)
await expectError('anonymous cannot save orders', () => save('anon', { items: draftItems }), '42501')
await expectError('anonymous cannot read product batches', () => as('anon', 'select get_product_batches($1)', [para]), '42501')
await expectError('a member cannot write orders directly (insert)', () =>
  as('a', `insert into purchase_orders (business_id, request_key, supplier_name, items) values ($1, 'direct-write-1', 'X', '[]')`, [A]), '42501')
await expectError('a member cannot write orders directly (update)', () => as('a', `update purchase_orders set status = 'received' where id = $1`, [ob.id]), '42501')
await expectError('a member cannot call the helpers', () => as('a', 'select purchase_order_items($1, $2::jsonb)', [A, '[]']), '42501')
for (const fn of ['save_purchase_order(uuid, uuid, text, text, date, date, text, jsonb, integer)', 'receive_purchase_order(uuid, text, date, numeric, jsonb)',
  'cancel_purchase_order(uuid, text)', 'get_purchase_orders(uuid, text)', 'get_product_batches(uuid)']) {
  const r = (await sup(`select has_function_privilege('anon', 'public.${fn}', 'EXECUTE') a, has_function_privilege('authenticated', 'public.${fn}', 'EXECUTE') u,
      (select prosecdef from pg_proc where oid = 'public.${fn}'::regprocedure) d`)).rows[0]
  ok('grants: ' + fn.split('(')[0] + ' is definer, signed-in only', !r.a && r.u && r.d, JSON.stringify(r))
}
for (const fn of ['purchases_order_status()',
  'purchase_order_derived_status(public.purchase_orders)', 'purchase_order_result(public.purchase_orders)']) {
  ok('grants: ' + fn.split('(')[0] + ' is not callable by API roles',
    !(await sup(`select has_function_privilege('authenticated', 'public.${fn}', 'EXECUTE') x`)).rows[0].x)
}
ok('the receipt date defaults to today in the business\'s time zone', (await sup(`select hr_today($1) = (now() at time zone 'Africa/Lagos')::date x`, [A])).rows[0].x)
void USERS
finish()
