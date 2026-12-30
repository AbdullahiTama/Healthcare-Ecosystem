// Default markups, price origins, price history and the bulk price update (carehub_20270456).
// Run: node scripts/db-tests/pricing.pglite.mjs
import { ok, finish, as, sup, applyMigrations, A, B, product, record } from './_purchaseChain.mjs'

await applyMigrations(['carehub_20270456_pricing_defaults_and_bulk_update.sql'])
const expectError = async (name, who, sql, p, re) => { let m = 'no error'; try { await as(who, sql, p) } catch (e) { m = e.message } ok(name, re.test(m), m) }
const q = async (who, sql, p = []) => (await as(who, sql, p)).rows
const one = async (who, sql, p) => Object.values((await q(who, sql, p))[0])[0]
const row = async (id) => (await sup('select price::float8 p, wholesale_price::float8 w, cost_price::float8 c, retail_price_origin ro, wholesale_price_origin wo from products where id=$1', [id])).rows[0]
const byName = async (n, biz = A) => (await sup('select id from products where business_id=$1 and name=$2', [biz, n])).rows[0]?.id
const line = (name, cost, x = {}) => ({ id: 'l' + Math.random().toString(36).slice(2), name, qty: 5, cost, ...x })
const setDef = (who, r, w, biz = A) => one(who, 'select set_markup_defaults($1,$2,$3)', [biz, r, w])
const preview = (who, a = {}) => one(who, 'select preview_bulk_price_update($1,$2,$3,$4,$5,$6)', [a.biz || A, a.tier || 'retail', a.pct ?? 40, a.scope || 'all', a.purchase || null, a.exclude ?? false])
const apply = (who, a, fp, key) => one(who, 'select apply_bulk_price_update($1,$2,$3,$4,$5,$6,$7,$8)', [a.biz || A, key, a.tier || 'retail', a.pct ?? 40, a.scope || 'all', a.purchase || null, a.exclude ?? false, fp])

// ---- no default yet: today's rule ----
await record('a', { items: [line('First', 101)] })
let r = await row(await byName('First'))
ok('no default: new product at cost + 50%, up to the naira, no wholesale', r.p === 152 && r.w === null && r.ro === 'auto' && r.wo === null, JSON.stringify(r))

// ---- defaults ----
const d = await setDef('a', 40, 20)
ok('owner sets both markups', Number(d.retail_pct) === 40 && Number(d.wholesale_pct) === 20 && d.can_edit === true)
await expectError('a sales rep cannot set them', 'repA1', 'select set_markup_defaults($1,1,1)', [A], /Edit prices/)
await expectError('another business cannot set them', 'b', 'select set_markup_defaults($1,1,1)', [A], /not allowed/)
await expectError('another business cannot read them', 'b', 'select get_markup_defaults($1)', [A], /belong/)
await expectError('a markup below 0 is refused', 'a', 'select set_markup_defaults($1,-1,1)', [A], /0 to 1000/)
ok('a rep is not told the markup (it gives the cost away)', (await one('repA1', 'select get_markup_defaults($1)', [A])).retail_pct === null)
ok('the change is audited', (await sup(`select count(*)::int n from audit_log where action='pricing.defaults_changed'`)).rows[0].n === 1)

await record('a', { items: [line('Second', 333.33)] })
r = await row(await byName('Second'))
ok('defaults price a new product: 333.33 → 467 retail, 400 wholesale', r.p === 467 && r.w === 400 && r.ro === 'auto' && r.wo === 'auto', JSON.stringify(r))
await record('a', { items: [line('Third', 100, { sell: 140, sell_auto: true, wholesale: 130 })] })
r = await row(await byName('Third'))
ok('an automatic retail and a typed wholesale are told apart', r.p === 140 && r.w === 130 && r.ro === 'auto' && r.wo === 'manual', JSON.stringify(r))
await record('a', { items: [line('Fourth', 100, { sell: 199, sell_auto: true })] })
r = await row(await byName('Fourth'))
ok('a price that is not the automatic one is by hand, whatever the client says', r.ro === 'manual' && r.w === null)

const third = await byName('Third')
await record('a', { items: [line('Third', 200, { product_id: third, sell: 280, sell_auto: true, wholesale: 130, apply_price: true })] })
r = await row(third)
ok('restock: new retail automatic, wholesale untouched and still by hand', r.p === 280 && r.w === 130 && r.c === 200 && r.ro === 'auto' && r.wo === 'manual', JSON.stringify(r))

// ---- editing by hand ----
await q('a', 'update products set price = 300 where id=$1', [third])
r = await row(third)
ok('a price typed in Inventory is by hand; the other tier is not affected', r.p === 300 && r.ro === 'manual' && r.w === 130)
await q('a', `update products set retail_price_origin = 'auto' where id=$1`, [third])
ok('a client cannot relabel a price', (await row(third)).ro === 'manual')
await q('a', 'update products set stock = stock where id=$1', [third])
ok('other edits keep the origin', (await row(third)).ro === 'manual')
let h = await one('a', 'select get_product_price_history($1,$2)', [A, third])
ok('history: newest first with old, new, how and where from', h.rows[0].tier === 'retail' && Number(h.rows[0].old_price) === 280 && Number(h.rows[0].new_price) === 300
  && h.rows[0].origin === 'manual' && h.rows[0].source === 'inventory' && h.rows.some((x) => x.tier === 'cost' && x.source === 'purchase'), JSON.stringify(h.rows))
h = await one('clerkA', 'select get_product_price_history($1,$2)', [A, third])
ok('someone who cannot see costs gets no cost rows', h.rows.length > 0 && h.rows.every((x) => x.tier !== 'cost' && x.markup_pct === null))
await expectError('another business cannot read the history', 'b', 'select get_product_price_history($1,$2)', [A, third], /belong/)
await expectError('the history table is closed', 'a', 'select * from product_price_history', [], /permission denied/)
let refused = false; try { await sup('update product_price_history set new_price = 1') } catch { refused = true }
ok('not even by the server role', refused)

// ---- bulk ----
await sup('delete from products where business_id = $1', [A])
await sup(`alter table products disable trigger products_price_origin`)
const old = await product('Old', 5, { price: 150, cost: 100 })
await sup(`alter table products enable trigger products_price_origin`)
const auto = await product('Auto', 5, { price: 120, cost: 100 })
await sup(`select set_config('carehub.retail_origin','auto',false)`); await sup('update products set price = 125 where id=$1', [auto]); await sup(`select set_config('carehub.retail_origin','',false)`)
const hand = await product('Hand', 5, { price: 500, cost: 100, wholesale: 90 })
const none = await product('No cost', 5, { price: 80, cost: 0 })
const svc = await product('Consult', 0, { price: 80, cost: 10, category: 'Services' })
const same = await product('Same', 5, { price: 140, cost: 100 })
const other = await product('Theirs', 5, { price: 10, cost: 100, biz: B })
let p = await preview('a')
ok('preview without the exclusion', p.counts.update === 3 && p.counts.missing_cost === 1 && p.counts.service === 1 && p.counts.unchanged === 1 && p.manual_prices === 2 && p.unknown_prices === 1, JSON.stringify(p.counts) + p.manual_prices)
ok('preview rows carry cost, existing and new price', p.rows.find((x) => x.name === 'Old').new === 140 && Number(p.rows.find((x) => x.name === 'Old').old) === 150)
ok('nothing of another business', !p.rows.some((x) => x.name === 'Theirs'))
ok('a preview changes nothing', (await row(old)).p === 150)
const ex = await preview('a', { exclude: true })
ok('excluding hand-set prices keeps them, and prices of unknown origin', ex.counts.update === 1 && ex.counts.manual === 2 && ex.counts.unknown === 1, JSON.stringify(ex.counts))

for (const [who, re] of [['repA1', /Edit prices/], ['clerkA', /View cost price/], ['b', /Edit prices/], ['outsider', /Edit prices/]]) {
  await expectError(who + ' cannot preview', who, 'select preview_bulk_price_update($1,$2,$3,$4,null,false)', [A, 'retail', 40, 'all'], re)
  await expectError(who + ' cannot apply', who, 'select apply_bulk_price_update($1,$2,$3,$4,$5,null,false,$6)', [A, 'key-00000001', 'retail', 40, 'all', p.fingerprint], re)
}
const bad = async (name, a, fp, key, re) => { let m = ''; try { await apply('a', a, fp, key) } catch (e) { m = e.message } ok(name, re.test(m), m) }
await bad('no fingerprint: refused', {}, null, 'key-00000001', /Preview it again/)
await sup('update products set cost_price = 101 where id=$1', [old])
await bad('a cost that moved since the preview: refused', {}, p.fingerprint, 'key-00000001', /PRICES_CHANGED/)
ok('and nothing was changed', (await row(hand)).p === 500 && (await row(old)).p === 150)
await bad('a negative markup is refused', { pct: -5 }, 'x', 'key-00000001', /0 to 1000/)

p = await preview('a')
const done = await apply('a', {}, p.fingerprint, 'key-00000001')
r = await row(hand)
ok('applied to every eligible product', done.updated === 3 && r.p === 140 && r.ro === 'bulk' && (await row(old)).p === 142 && (await row(none)).p === 80 && (await row(svc)).p === 80, JSON.stringify(done))
ok('wholesale is untouched', r.w === 90 && r.wo === 'manual')
ok('another business is untouched', (await row(other)).p === 10)
const again = await apply('a', {}, p.fingerprint, 'key-00000001')
ok('the same confirmation twice runs once', again.replayed === true && again.id === done.id && (await sup('select count(*)::int n from bulk_price_updates')).rows[0].n === 1)
h = await one('a', 'select get_product_price_history($1,$2)', [A, hand])
ok('the bulk update is in the product history', h.rows[0].origin === 'bulk' && Number(h.rows[0].markup_pct) === 40 && h.rows[0].bulk_update_id === done.id && Number(h.rows[0].old_price) === 500)
ok('and in the audit log, with the user', (await sup(`select count(*)::int n from audit_log where action='pricing.bulk_update' and actor_id is not null`)).rows[0].n === 1)
ok('default markups are not changed', Number((await one('a', 'select get_markup_defaults($1)', [A])).retail_pct) === 40)
ok('listed for the owner', (await one('a', 'select get_bulk_price_updates($1)', [A])).length === 1)
await bad('nothing left to update', {}, (await preview('a')).fingerprint, 'key-00000002', /nothing to update/)
p = await preview('a', { tier: 'wholesale', pct: 10 })
await apply('a', { tier: 'wholesale', pct: 10 }, p.fingerprint, 'key-00000003')
r = await row(hand)
ok('wholesale on its own', r.w === 110 && r.p === 140 && r.wo === 'bulk')

// ---- one purchase only ----
const rec = await record('a', { items: [line('Same', 100, { product_id: same }), line('Fresh', 50)] })
const pid = rec.purchase.id
p = await preview('a', { pct: 70, scope: 'purchase', purchase: pid })
ok('purchase scope: only its products', p.total === 2 && p.rows.map((x) => x.name).sort().join() === 'Fresh,Same')
await apply('a', { pct: 70, scope: 'purchase', purchase: pid }, p.fingerprint, 'key-00000004')
ok('only those changed', (await row(same)).p === 170 && (await row(hand)).p === 140)
await expectError("another business's purchase is not found", 'b', 'select preview_bulk_price_update($1,$2,$3,$4,$5,false)', [B, 'retail', 40, 'purchase', pid], /could not be found/)

// ---- size ----
await sup(`update businesses set plan = 'enterprise' where id = $1`, [A]).catch(() => {})
await sup('alter table products disable trigger products_enforce_plan')
await sup(`insert into products (business_id, name, stock, price, cost_price, category) select $1, 'Bulk ' || g, 1, 10, g, 'Medicines' from generate_series(1, 3500) g`, [A])
const t0 = Date.now(); p = await preview('a', { pct: 25 }); const t1 = Date.now()
const big = await apply('a', { pct: 25 }, p.fingerprint, 'key-00000005'); const t2 = Date.now()
ok(`3,500 products in one transaction (preview ${t1 - t0} ms, apply ${t2 - t1} ms)`, big.updated > 3400 && t2 - t1 < 8000)
finish()
