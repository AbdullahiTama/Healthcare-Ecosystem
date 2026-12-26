// carehub_20270430_dismissed_lines_count_as_received on the production purchase chain (CODE_AUDIT A173).
// A line marked "Already added by hand" (dismiss_purchase_inventory_sync, carehub_20270410) counts its quantity as
// received: Edit Purchase, bulk edit and delete never add that stock a second time, and a marked line that matched no
// product is kept as it is. Checks first that the functions the migration patches are the live ones (md5), that the
// migration fills or refuses existing marks, that only the anchored lines change, and that its ROLLBACK restores them.
// Run: npm i --no-save @electric-sql/pglite@0.5.8 && node scripts/db-tests/purchaseDismissedLines.pglite.mjs
import fs from 'node:fs'
import crypto from 'node:crypto'
import { ok, finish, as, sup, db, applyMigrations, expectError, migrationPath, A, B, product, prod } from './_purchaseChain.mjs'

const MIGRATION = 'carehub_20270430_dismissed_lines_count_as_received.sql'
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex')

// Live objects the stand-ins lack, for delete / restore: member_can_delete (carehub_20270112, applied) and clients.
// restore_deleted_purchases is carehub_20270114's here; the live one (carehub_20270420) puts stock back with the same
// statements, so what it restores is the same.
await db.exec('CREATE TABLE IF NOT EXISTS public.clients (id uuid PRIMARY KEY, business_id uuid, full_name text);')
await db.exec(fs.readFileSync(migrationPath('carehub_20270112_expense_bulk_delete.sql'), 'utf8').match(/create or replace function public\.member_can_delete[\s\S]*?\$\$;\nrevoke[^\n]*\n/)[0])

// ---- the functions it patches are the live ones (md5(prosrc) on production, 2026-12-26) ----------------------------
const LIVE = {
  'edit_purchase': '842c2d3548ecaf738998987fb06ad080',
  'get_purchase_for_edit': 'e25066bdcff982372dfad089a670b0a0',
  'purchase_line_received': 'f0325421fadea1bf0ec071c04c387ed2',
  'delete_purchases': 'a766ee7ecfe187601824bd2e5801146d',
  'bulk_edit_purchases': '8f7fcd72435276a549bff80784cc8e7f',
  'dismiss_purchase_inventory_sync': '7c76f086257d362f56cb975007616ef1',
}
const bodies = async () => Object.fromEntries((await sup(`select proname, prosrc from pg_proc where pronamespace = 'public'::regnamespace
   and proname = any($1)`, [Object.keys(LIVE)])).rows.map((r) => [r.proname, r.prosrc]))
const before = await bodies()
for (const [fn, want] of Object.entries(LIVE)) ok(`before: ${fn} is the live body (${want.slice(0, 8)})`, md5(before[fn] || '') === want, md5(before[fn] || ''))

// ---- fixtures ------------------------------------------------------------------------------------------------------
// A purchase as recorded before carehub_20270410 when some lines failed: every line in `items`, only `received` in the
// stock ledger (receive_stock with the original key), so the rest are 'missing'.
async function legacy(lines, received = [], supplier = 'Divine') {
  const items = lines.map((l) => ({ id: l.id, product_id: l.pid || null, name: l.name, qty: l.qty, cost: l.cost ?? 10, sell: null, wholesale: null,
    batch: null, expiry: l.expiry || null, barcode: null, cat: 'Medicines' }))
  const total = lines.reduce((s, l) => s + l.qty * (l.cost ?? 10), 0)
  const id = (await as('a', `insert into purchases (business_id, supplier_name, product_name, quantity, cost_price, total_cost, amount_paid, balance,
      supply_date, due_date, status, notes, items) values ($1,$2,'x',1,1,$3,0,$3,'2026-12-12','','pending','',$4) returning id`,
    [A, supplier, total, JSON.stringify(items)])).rows[0].id
  for (const l of lines.filter((x) => received.includes(x.id))) {
    await as('a', `select receive_stock($1,$2,$3,'purchase_receipt',$4,'purchase',$5,$6,'Purchase from ' || $7,null,null,'2026-12-12',$7)`,
      [A, l.pid, l.qty, 'purchase:' + id + ':' + l.id, id, l.id, supplier])
  }
  return id
}
const dismiss = async (pid, lineIds, who = 'a') =>
  (await as(who, 'select dismiss_purchase_inventory_sync($1, $2::text[], $3) r', [pid, lineIds, 'Added by hand in Inventory'])).rows[0].r
const forEdit = async (pid) => (await as('a', 'select get_purchase_for_edit($1) r', [pid])).rows[0].r
const line = async (pid, id) => (await forEdit(pid)).items.find((x) => x.id === id)
// What the Edit Purchase form sends: every line as loaded, after `change`.
async function save(pid, change = (items) => items, reason = 'Corrected the purchase') {
  const row = (await sup('select * from purchases where id = $1', [pid])).rows[0]
  const items = change((await forEdit(pid)).items.map((x) => ({ id: x.id, product_id: x.product_id, name: x.name, qty: x.qty, cost: x.cost,
    sell: x.sell ?? null, wholesale: x.wholesale ?? null, batch: x.batch, expiry: x.expiry, barcode: x.barcode ?? null, cat: x.cat })))
  return (await as('a', `select edit_purchase(p_purchase_id => $1, p_supplier_name => $2, p_supply_date => $3::date, p_due_date => null, p_notes => $4,
      p_items => $5::jsonb, p_amount_paid => null, p_reason => $6, p_staff_name => null, p_expected_edit_count => $7, p_expected_amount_paid => $8) r`,
    [pid, row.supplier_name, row.supply_date, row.notes || '', JSON.stringify(items), reason, row.edit_count || 0, Number(row.amount_paid)])).rows[0].r
}
const setLine = (id, patch) => (items) => items.map((x) => (x.id === id ? { ...x, ...patch } : x))
const stock = async (id) => (await prod(id)).stock
const moves = async (pid, lineId) => (await sup(`select movement_type t, source_type s, quantity q, product_id p from stock_movements
   where source_id = $1 and source_line_id = $2 order by created_at, id`, [pid, lineId])).rows
const syncState = async (pid) => Object.fromEntries((await as('a', 'select get_purchase_inventory_sync($1) r', [pid])).rows[0].r.lines.map((x) => [x.line_id, x.status]))
const dismissalProduct = async (pid, lineId) => (await sup('select product_id from purchase_inventory_sync_dismissals where purchase_id = $1 and line_id = $2', [pid, lineId])).rows[0]?.product_id
const hasColumn = async () => (await sup(`select count(*)::int n from information_schema.columns where table_schema = 'public'
   and table_name = 'purchase_inventory_sync_dismissals' and column_name = 'product_id'`)).rows[0].n === 1

// ---- marks made before the migration -------------------------------------------------------------------------------
const pre = { linked: await product('PRE LINKED', 5), gone: await product('PRE GONE', 4), recv: await product('PRE RECEIVED', 0) }
const prePid = await legacy([
  { id: 'b0', pid: pre.recv, name: 'PRE RECEIVED', qty: 1 },
  { id: 'b1', pid: pre.linked, name: 'PRE LINKED', qty: 5 },
  { id: 'b2', name: 'Pre Nameless', qty: 2 },
], ['b0'])
await dismiss(prePid, ['b1', 'b2'])
// A purchase whose marked line was then deleted with it (delete took nothing back for it before this fix).
const goneRecv = await product('GONE RECEIVED', 0)
const gonePid = await legacy([{ id: 'c0', pid: goneRecv, name: 'GONE RECEIVED', qty: 1 }, { id: 'c1', pid: pre.gone, name: 'PRE GONE', qty: 4 }], ['c0'])
await dismiss(gonePid, ['c1'])
const goneDel = (await as('a', 'select delete_purchases($1, array[$2]::uuid[]) r', [A, gonePid])).rows[0].r
ok('setup: before the fix, deleting a purchase took nothing back for its marked line', (await stock(pre.gone)) === 4 && goneDel.deleted === 1, JSON.stringify(goneDel))

// A mark whose line was edited afterwards (the bug): the migration refuses and changes nothing.
{
  const p = await product('EDITED AFTER', 6), r = await product('EDITED RECEIVED', 0)
  await db.exec('BEGIN')
  const pid = await legacy([{ id: 'e0', pid: r, name: 'EDITED RECEIVED', qty: 1 }, { id: 'e1', pid: p, name: 'EDITED AFTER', qty: 6 }], ['e0'])
  await dismiss(pid, ['e1'])
  await save(pid)
  const doubled = await stock(p)
  let err = null
  try { await db.exec(fs.readFileSync(migrationPath(MIGRATION), 'utf8')) } catch (e) { err = e }
  await db.exec('ROLLBACK')
  ok('before the fix: an Edit save after the mark added the stock again (6 -> 12)', doubled === 12, doubled)
  ok('the migration refuses when a marked line has stock movements since, naming the count', !!err && /1 purchase line\(s\) marked "Already added by hand" have stock movements since/.test(err.message), err && err.message)
  ok('... and changed nothing (no column, bodies as before)', !(await hasColumn()) && md5((await bodies()).edit_purchase) === LIVE.edit_purchase)
}

// ---- apply ---------------------------------------------------------------------------------------------------------
await applyMigrations([MIGRATION])
const after = await bodies()

ok('backfill: a line marked while linked gets its product', (await dismissalProduct(prePid, 'b1')) === pre.linked)
ok('backfill: a line marked while it matched no product stays without one', (await dismissalProduct(prePid, 'b2')) === null)
ok('backfill: a mark on a deleted purchase gets its product from the deleted copy', (await dismissalProduct(gonePid, 'c1')) === pre.gone)
await expectError('the marks stay append-only after the backfill', () => sup(`update purchase_inventory_sync_dismissals set quantity = 1 where purchase_id = $1`, [prePid]), 'permanent record')
{
  const f = await line(prePid, 'b1')
  ok('a line marked before the migration counts as received (5) with the same product and quantity', f.received === 5 && f.dismissed === true && !f.locked, JSON.stringify(f))
  const u = await line(prePid, 'b2')
  ok('a line marked before the migration that matched no product is locked', u.locked === true && u.dismissed === true, JSON.stringify(u))
}

// Only the anchored lines changed: putting each anchor back gives the live body again.
{
  const sql = fs.readFileSync(migrationPath(MIGRATION), 'utf8')
  const calls = [...sql.matchAll(/SELECT pg_temp\.carehub_20270430_patch\(\s*'public\.([a-z_]+)\([^']*\)'::regprocedure,\s*ARRAY\[([\s\S]*?)\]\);/g)]
  ok('the migration patches five functions', calls.map((c) => c[1]).join(',') === 'edit_purchase,get_purchase_for_edit,delete_purchases,bulk_edit_purchases,dismiss_purchase_inventory_sync', calls.map((c) => c[1]).join(','))
  for (const [, fn, arr] of calls) {
    const pairs = [...arr.matchAll(/\[\$a\$([\s\S]*?)\$a\$,\s*\$b\$([\s\S]*?)\$b\$\]/g)].map((m) => [m[1], m[2]])
    let back = after[fn]
    const once = pairs.every(([, b]) => back.split(b).length === 2)
    for (const [a, b] of pairs) back = back.replace(b, a)
    ok(`${fn}: only its ${pairs.length} anchored line(s) changed`, once && md5(back) === LIVE[fn] && after[fn].includes('carehub_20270430'), md5(back))
  }
  ok('purchase_line_received is the new body', md5(after.purchase_line_received) !== LIVE.purchase_line_received && after.purchase_line_received.includes('purchase_line_hand_added'))
  console.log('   post-apply md5s:', JSON.stringify(Object.fromEntries(Object.entries(after).map(([k, v]) => [k, md5(v)]))))
}
{
  const g = (await sup(`select p.proname, p.prosecdef, has_function_privilege('authenticated', p.oid, 'execute') auth, has_function_privilege('anon', p.oid, 'execute') anon
     from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any($1)`, [[...Object.keys(LIVE), 'purchase_line_hand_added']])).rows
  const by = Object.fromEntries(g.map((r) => [r.proname, r]))
  ok('the five patched functions keep SECURITY DEFINER and stay callable by signed-in users only',
    ['edit_purchase', 'get_purchase_for_edit', 'delete_purchases', 'bulk_edit_purchases', 'dismiss_purchase_inventory_sync'].every((f) => by[f].prosecdef && by[f].auth && !by[f].anon), JSON.stringify(by))
  ok('purchase_line_hand_added and purchase_line_received: not executable by anon or signed-in users',
    ['purchase_line_hand_added', 'purchase_line_received'].every((f) => !by[f].auth && !by[f].anon && !by[f].prosecdef), JSON.stringify(by))
  await expectError('a signed-in user cannot call purchase_line_hand_added', () => as('a', `select purchase_line_hand_added($1, $2, 'b1', $3)`, [A, prePid, pre.linked]), 'permission denied')
  ok('purchase_line_hand_added is scoped to the business', Number((await sup(`select purchase_line_hand_added($1, $2, 'b1', $3) n`, [B, prePid, pre.linked])).rows[0].n) === 0
    && Number((await sup(`select purchase_line_hand_added($1, $2, 'b1', $3) n`, [A, prePid, pre.linked])).rows[0].n) === 5)
}

// ---- 1. A marked line, same product: an edit never adds it again -----------------------------------------------------
{
  const R = await product('S1 RECEIVED', 0), K = await product('S1 7 KEYS', 0), C = await product('S1 CALAMINE', 8)
  const pid = await legacy([
    { id: 'k1', pid: R, name: 'S1 RECEIVED', qty: 5 },
    { id: 'k2', pid: K, name: 'S1 7 KEYS', qty: 2, expiry: '2028-10-01' },
    { id: 'k3', pid: C, name: 'S1 CALAMINE', qty: 6, expiry: '2029-09-01' },
  ], ['k1'])
  const d = await dismiss(pid, ['k3'])
  ok('S1 marking stores the product the line stocks', d.dismissed.length === 1 && (await dismissalProduct(pid, 'k3')) === C)
  const f = await line(pid, 'k3')
  ok('S1 the edit form: the marked line shows 6 received, dismissed, not locked, lowest quantity 1', f.received === 6 && f.dismissed && !f.locked && f.min_qty === 1, JSON.stringify(f))
  ok('S1 an unmarked missing line still shows 0 received', (await line(pid, 'k2')).received === 0 && (await line(pid, 'k2')).dismissed === false)
  await save(pid)
  ok('S1 saving the purchase leaves CALAMINE at 8: nothing added for the marked line', (await stock(C)) === 8 && (await moves(pid, 'k3')).length === 0, JSON.stringify(await moves(pid, 'k3')))
  ok('S1 the same save still completes the unmarked missing line (7 KEYS 0 -> 2), as before', (await stock(K)) === 2 && (await stock(R)) === 5)
  const s = await syncState(pid)
  ok('S1 the marked line is still "dismissed" and nothing is missing', s.k3 === 'dismissed' && !Object.values(s).includes('missing'), JSON.stringify(s))
  const again = await save(pid, setLine('k3', { cost: 12 }), 'New unit cost')
  ok('S1 a cost change on the marked line moves no stock', (await stock(C)) === 8 && (await moves(pid, 'k3')).length === 0, JSON.stringify(again).slice(0, 200))

  // Another quantity moves only the difference, both ways.
  await save(pid, setLine('k3', { qty: 8 }))
  ok('S1 raising the marked line from 6 to 8 adds 2 (8 -> 10)', (await stock(C)) === 10 && (await line(pid, 'k3')).received === 8)
  await save(pid, setLine('k3', { qty: 5 }))
  ok('S1 lowering it to 5 takes back 3 (10 -> 7)', (await stock(C)) === 7 && (await line(pid, 'k3')).received === 5)
  await expectError('S1 the lowest quantity still guards units sold since', async () => {
    await sup(`update products set stock = 1 where id = $1`, [C])
    try { await save(pid, setLine('k3', { qty: 1 })) } finally { await sup(`update products set stock = 7 where id = $1`, [C]) }
  }, 'only 1 in stock now')

  // Another product: the marked units leave the old one, the line is received into the new one; and back.
  const Q = await product('S1 CALAMINE LOTION 100ML', 0)
  await save(pid, setLine('k3', { product_id: Q, name: 'S1 CALAMINE LOTION 100ML' }))
  ok('S1 moving the line to another product takes its 5 off CALAMINE (7 -> 2) and receives 5 into the new one', (await stock(C)) === 2 && (await stock(Q)) === 5)
  ok('S1 ... and the form then shows 5 received on the new product', (await line(pid, 'k3')).received === 5 && (await line(pid, 'k3')).product_id === Q)
  await save(pid, setLine('k3', { product_id: C, name: 'S1 CALAMINE' }))
  ok('S1 moving it back: the new product 5 -> 0, CALAMINE 2 -> 7, 5 received', (await stock(Q)) === 0 && (await stock(C)) === 7 && (await line(pid, 'k3')).received === 5)
  const n = (await moves(pid, 'k3')).length
  await save(pid, setLine('k3', { cost: 13 }), 'Cost again')
  ok('S1 a later save moves nothing', (await stock(C)) === 7 && (await moves(pid, 'k3')).length === n)

  // A removed marked line gives its units back.
  await save(pid, (items) => items.filter((x) => x.id !== 'k3'), 'Line was entered twice')
  ok('S1 removing the marked line takes its 5 back (7 -> 2)', (await stock(C)) === 2)
}

// ---- 2. A marked line that matched no product: kept as it is ---------------------------------------------------------
{
  const R = await product('S2 RECEIVED', 0), syrup = await product('S2 MENTHODEX SYRUP', 3)
  const pid = await legacy([
    { id: 'u1', pid: R, name: 'S2 RECEIVED', qty: 4 },
    { id: 'u2', name: 'S2 Menthodex', qty: 3, expiry: '2029-05-08' },
  ], ['u1'])
  await dismiss(pid, ['u2'])
  ok('S2 the mark has no product', (await dismissalProduct(pid, 'u2')) === null)
  const f = await line(pid, 'u2')
  ok('S2 the edit form: locked, dismissed, 0 received', f.locked === true && f.dismissed === true && f.received === 0, JSON.stringify(f))
  await expectError('S2 picking a product for it is refused (its stock is somewhere nobody can identify)',
    () => save(pid, setLine('u2', { product_id: syrup, name: 'S2 MENTHODEX SYRUP' })), 'its product and quantity cannot be changed here')
  await expectError('S2 changing its quantity is refused', () => save(pid, setLine('u2', { qty: 4 })), 'its product and quantity cannot be changed here')
  await expectError('S2 removing it is refused', () => save(pid, (items) => items.filter((x) => x.id !== 'u2')), 'cannot be removed here')
  ok('S2 ... and none of that moved stock or created a product', (await stock(syrup)) === 3
    && Number((await sup(`select count(*) n from products where name = 'S2 Menthodex'`)).rows[0].n) === 0)
  await save(pid, setLine('u2', { cost: 15, expiry: '2029-06-01' }), 'Price and expiry')
  const item = (await sup('select items from purchases where id = $1', [pid])).rows[0].items.find((x) => x.id === 'u2')
  ok('S2 its price and dates can still change; it stays unlinked and adds nothing', item.cost === 15 && item.expiry === '2029-06-01' && item.product_id === null
    && (await stock(syrup)) === 3 && (await moves(pid, 'u2')).length === 0, JSON.stringify(item))
  const r = (await as('a', 'select sync_purchase_inventory($1) r', [pid])).rows[0].r
  ok('S2 Retry still skips the marked line', r.received.length === 0 && Number((await sup(`select count(*) n from products where name = 'S2 Menthodex'`)).rows[0].n) === 0)
  const del = (await as('a', 'select delete_purchases($1, array[$2]::uuid[]) r', [A, pid])).rows[0].r
  ok('S2 deleting the purchase keeps it, reason hand_added', del.deleted === 0 && del.kept?.[0]?.reasons?.[0] === 'hand_added' && (await stock(R)) === 4, JSON.stringify(del))
  const bulk = (await as('a', `select bulk_edit_purchases($1, array[$2]::uuid[], '{"notes": "Checked"}'::jsonb, 'Notes', null) r`, [A, pid])).rows[0].r
  const row = (await sup('select notes from purchases where id = $1', [pid])).rows[0]
  ok('S2 bulk edit no longer skips it, and moves no stock', row.notes === 'Checked' && (bulk.skipped || []).length === 0 && (await stock(syrup)) === 3 && (await stock(R)) === 4, JSON.stringify(bulk))
}

// ---- 3. Delete and restore a purchase with a marked line -------------------------------------------------------------
{
  const R = await product('S3 RECEIVED', 0), C = await product('S3 HAND ADDED', 6)
  const pid = await legacy([{ id: 'd1', pid: R, name: 'S3 RECEIVED', qty: 4 }, { id: 'd2', pid: C, name: 'S3 HAND ADDED', qty: 6 }], ['d1'])
  await dismiss(pid, ['d2'])
  const del = (await as('a', 'select delete_purchases($1, array[$2]::uuid[]) r', [A, pid])).rows[0].r
  ok('S3 deleting takes back the received line (4 -> 0) and the marked one (6 -> 0)', del.deleted === 1 && (await stock(R)) === 0 && (await stock(C)) === 0, JSON.stringify(del))
  const copy = (await sup('select deletion_id, stock from deleted_purchases where purchase_id = $1', [pid])).rows[0]
  ok('S3 the deleted copy records the 6 marked units', copy.stock.some((s) => s.line_id === 'd2' && s.qty === 6), JSON.stringify(copy.stock))
  const res = (await as('a', 'select restore_deleted_purchases($1, $2) r', [A, copy.deletion_id])).rows[0].r
  ok('S3 restoring puts both back (4 and 6)', (await stock(R)) === 4 && (await stock(C)) === 6, JSON.stringify(res))
  const f = await line(pid, 'd2')
  ok('S3 after the restore the marked line shows 6 received, and a save moves nothing', f.received === 6 && f.dismissed, JSON.stringify(f))
  await save(pid, setLine('d2', { cost: 11 }))
  ok('S3 ... CALAMINE-like stock still 6 after the save', (await stock(C)) === 6)
}

// ---- 4. Bulk edit ------------------------------------------------------------------------------------------------------
{
  const R = await product('S4 RECEIVED', 0), C = await product('S4 MARKED', 3), M = await product('S4 MISSING', 0)
  const marked = await legacy([{ id: 'm1', pid: R, name: 'S4 RECEIVED', qty: 2 }, { id: 'm2', pid: C, name: 'S4 MARKED', qty: 3 }], ['m1'])
  await dismiss(marked, ['m2'])
  const missing = await legacy([{ id: 'n1', pid: R, name: 'S4 RECEIVED', qty: 1 }, { id: 'n2', pid: M, name: 'S4 MISSING', qty: 5 }], ['n1'])
  const bulk = (await as('a', `select bulk_edit_purchases($1, array[$2, $3]::uuid[], '{"notes": "Quarter close"}'::jsonb, 'Notes', null) r`, [A, marked, missing])).rows[0].r
  const notes = Object.fromEntries((await sup('select id, notes from purchases where id = any($1)', [[marked, missing]])).rows.map((r) => [r.id, r.notes]))
  ok('S4 a purchase whose marked line is unchanged is bulk-edited, with no stock moved', notes[marked] === 'Quarter close' && (await stock(C)) === 3 && (await stock(R)) === 3, JSON.stringify(bulk))
  ok('S4 a purchase with an unmarked missing line is still skipped (stock_differs), as before',
    notes[missing] !== 'Quarter close' && (bulk.skipped || []).some((s) => s.id === missing && s.reason === 'stock_differs') && (await stock(M)) === 0, JSON.stringify(bulk.skipped))
}

// ---- 5. Rollback restores the live bodies; the migration applies again -----------------------------------------------
{
  const src = (f) => fs.readFileSync(migrationPath(f), 'utf8')
  const pick = (text, re, what) => { const m = text.match(re); if (!m) throw new Error('rollback source not found: ' + what); return m[0] }
  const e1229 = src('carehub_20261229_purchase_editing_and_analytics.sql'), e0114 = src('carehub_20270114_purchase_bulk_edit_delete.sql')
  await db.exec([
    pick(e1229, /CREATE OR REPLACE FUNCTION public\.get_purchase_for_edit\([\s\S]*?\nEND \$\$;/, 'get_purchase_for_edit'),
    pick(e1229, /CREATE OR REPLACE FUNCTION public\.purchase_line_received\([\s\S]*?\n\$\$;/, 'purchase_line_received'),
    pick(e0114, /create or replace function public\.delete_purchases\([\s\S]*?\nend \$\$;/, 'delete_purchases'),
    pick(e0114, /create or replace function public\.bulk_edit_purchases\([\s\S]*?\nend \$\$;/, 'bulk_edit_purchases'),
    pick(src('carehub_20270410_record_purchase_atomic.sql'), /CREATE OR REPLACE FUNCTION public\.dismiss_purchase_inventory_sync\([\s\S]*?\nEND \$\$;/, 'dismiss'),
    pick(src('carehub_20270223_purchase_edit_prices.sql'), /CREATE OR REPLACE FUNCTION public\.edit_purchase\([\s\S]*?\nEND \$\$;/, 'edit_purchase'),
    pick(src('carehub_20270304_add_products_permission.sql'), /do \$patch\$[\s\S]*?end \$patch\$;/, '20270304 patch'),
    'DROP FUNCTION public.purchase_line_hand_added(uuid, uuid, text, uuid);',
  ].join('\n'))
  const rolled = await bodies()
  ok('ROLLBACK: every function is the live body again', Object.entries(LIVE).every(([fn, want]) => md5(rolled[fn]) === want),
    JSON.stringify(Object.fromEntries(Object.entries(rolled).map(([k, v]) => [k, md5(v)]))))
  try { await db.exec(fs.readFileSync(migrationPath(MIGRATION), 'utf8')); ok('the migration applies again after the rollback (column kept)', true) }
  catch (e) { ok('the migration applies again after the rollback (column kept)', false, e.message) }
  const again = await bodies()
  ok('... giving the same bodies as the first time', Object.keys(LIVE).every((fn) => md5(again[fn]) === md5(after[fn])))
}

await finish()
