// @vitest-environment node
// REAL concurrency on a real Postgres: many tills selling packs, cards and tablets of the same products at one instant.
// PGlite has a single connection, so productUnitSales.pglite.mjs can only sell one after another. Runs only with
// PG_CONCURRENCY_URL (a throw-away server), like the other *.pg.test.js suites, on that script's own fixture.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import pg from 'pg'
import { hasRealPostgres } from '../payments/fixtures/realPostgres.js'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 })
const TILLS = 12
let pool, conn, admin, name, H, F, U, n = 0

describe.skipIf(!hasRealPostgres)('selling in units under real concurrency', () => {
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: process.env.PG_CONCURRENCY_URL }); await admin.connect()
    name = `units_${Date.now().toString(36)}`; await admin.query(`create database ${name}`)
    const url = new URL(process.env.PG_CONCURRENCY_URL); url.pathname = `/${name}`
    pool = new pg.Pool({ connectionString: url.toString(), max: 40 }); pool.on('error', () => {})
    conn = await pool.connect()
    // Roles belong to the server, so another suite may have made them already.
    const roles = (sql) => sql.replace(/create role (\w+)([^;]*);/gi, (m) => `do $r$ begin ${m} exception when duplicate_object then null; end $r$;`)
    globalThis.dbTestsConnection = { exec: (sql) => conn.query(roles(sql)), query: (sql, params) => conn.query(sql, params) }
    H = await import('../../../../../scripts/db-tests/_harness.mjs')
    F = await import('../../../../../scripts/db-tests/_salesFixture.mjs')
    U = await import('../../../../../scripts/db-tests/_unitSalesFixture.mjs')
    expect(H.results.filter((r) => r.startsWith('FAIL'))).toEqual([])
  })
  afterAll(async () => {
    delete globalThis.dbTestsConnection
    conn?.release(); await pool?.end()
    if (admin) { await admin.query(`drop database if exists ${name} with (force)`); await admin.end() }
  })

  const total = (items) => Math.round(items.reduce((s, i) => s + i.unit.qty * i.unit.price, 0))
  // Every till on its own connection, each holding its sale open so that all of them overlap.
  async function together(carts) {
    const tills = await Promise.all(carts.map(() => pool.connect()))
    try {
      return await Promise.all(tills.map(async (c, i) => {
        try {
          await c.query('begin')
          await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(H.USERS.repA1)])
          await c.query('set local role authenticated')
          const r = await c.query("insert into sales (business_id, txn_no, items, subtotal, total, amount_paid, payment_method) values ($1, $2, $3, $4, $4, $4, 'Cash') returning id",
            [F.S.A, 'RACE-' + ++n, F.enc(carts[i]), total(carts[i])])
          await c.query('select pg_sleep(0.1)'); await c.query('commit')
          return { id: r.rows[0].id }
        } catch (e) { await c.query('rollback').catch(() => {}); return { error: `${e.code} ${e.message}` } }
      }))
    } finally { tills.forEach((c) => c.release()) }
  }
  const moved = async (product) => (await H.sup("select quantity, qty_before, qty_after, reason, source_id from stock_movements where product_id = $1 and movement_type = 'sale' order by created_at, qty_after desc", [product])).rows
  const failures = (r) => r.filter((x) => x.error)
  // The ledger is one unbroken chain from the opening stock to what is left.
  function unbroken(rows, from) {
    let at = from
    for (const m of [...rows].sort((a, b) => b.qty_before - a.qty_before)) { expect([m.qty_before, m.qty_after]).toEqual([at, at + m.quantity]); at = m.qty_after }
    return at
  }

  it('packs, cards and tablets of one product at once: every sale takes exactly its tablets', async () => {
    const id = await U.make('Ciprotab', 1000, 100, 90); const u = await U.T(U.LIST, id)
    const carts = Array.from({ length: TILLS }, (_, i) => [[U.unitLine(id, u.Pack, 2, 1700)], [U.unitLine(id, u.Card, 3, 950)], [U.unitLine(id, u.Tablet, 4, 100)]][i % 3])
    expect(failures(await together(carts))).toEqual([])
    const rows = await moved(id)
    expect(rows).toHaveLength(TILLS)
    expect(await F.stock(id)).toBe(1000 - 4 * (40 + 30 + 4))
    expect(unbroken(rows, 1000)).toBe(await F.stock(id))
  })

  it('the last packs: stock ends at nothing, never below, and the sales left short say so', async () => {
    const id = await U.make('Last packs', 50, 100, 90); const u = await U.T(U.LIST, id) // two and a half packs for twelve tills
    const done = await together(Array.from({ length: TILLS }, () => [U.unitLine(id, u.Pack, 1, 1700)]))
    expect(failures(done)).toEqual([])
    const rows = await moved(id)
    expect(unbroken(rows, 50)).toBe(0)
    expect(await F.stock(id)).toBe(0)
    expect(rows.map((m) => m.quantity).sort((a, b) => a - b)).toEqual([-20, -20, -10])
    expect(rows.filter((m) => /short by 10/.test(m.reason))).toHaveLength(1)
  })

  it('two products rung up in opposite orders: no till waits for ever and no movement is lost', async () => {
    const a = await U.make('First', 1000, 100, 90); const b = await U.make('Second', 1000, 100, 90)
    const [ua, ub] = [await U.T(U.LIST, a), await U.T(U.LIST, b)]
    const cart = (i) => { const c = [U.unitLine(a, ua.Card, 1, 950), U.unitLine(b, ub.Pack, 1, 1700)]; return i % 2 ? c.reverse() : c }
    expect(failures(await together(Array.from({ length: TILLS }, (_, i) => cart(i))))).toEqual([])
    expect([await F.stock(a), await F.stock(b)]).toEqual([1000 - TILLS * 10, 1000 - TILLS * 20])
    for (const p of [a, b]) { const rows = await moved(p); expect(rows).toHaveLength(TILLS); unbroken(rows, 1000) }
  })

  it('packaging changed while tills are selling: each sale is refused or kept whole, with the packaging it was sold in', async () => {
    const id = await U.make('Repacked', 1000, 100, 90); const u = await U.T(U.LIST, id)
    const [done] = await Promise.all([
      together(Array.from({ length: TILLS }, () => [U.unitLine(id, u.Pack, 1, 1700)])),
      (async () => {
        const c = await pool.connect()
        try {
          await c.query('begin'); await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(H.USERS.a)]); await c.query('set local role authenticated')
          await c.query('select * from save_product_units($1, $2::jsonb, true)', [id, JSON.stringify(U.LIST.map((x) => (x.label === 'Pack' ? { ...x, count: 3 } : x)))])
          await c.query('commit')
        } finally { c.release() }
      })(),
    ])
    const sold = done.filter((x) => x.id)
    expect(failures(done).every((x) => /Choose the unit again/.test(x.error)), JSON.stringify(failures(done))).toBe(true)
    expect(await F.stock(id)).toBe(1000 - sold.length * 20)
    for (const s of sold) { const items = (await F.sale(s.id)).items; expect((typeof items === 'string' ? JSON.parse(items) : items)[0].unit).toMatchObject({ factor: 20, pack: '2 Cards per Pack; 10 Tablets per Card' }) }
  })
})
