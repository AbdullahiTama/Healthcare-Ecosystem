// @vitest-environment node
// REAL concurrency on a real Postgres: one machine booked by many people at the same instant, and one test paid at many
// tills. PGlite has a single connection, so it can never show a race. Runs only with PG_CONCURRENCY_URL (a throw-away
// server), like the other *.pg.test.js suites. The hospital fixture is used as it is, on a pg connection.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import pg from 'pg'
import { hasRealPostgres } from '../payments/fixtures/realPostgres.js'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 })
const shared = vi.hoisted(() => ({ pool: null, conn: null }))
vi.mock('@electric-sql/pglite', () => ({
  PGlite: class {
    exec(sql) { return shared.conn.query(sql) }
    query(sql, params) { return shared.conn.query(sql, params) }
  },
}))

const N = 9 // the fixture has ids for nine clients
let t, admin, name, F, scanner, xray
const DAY = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10)

// `count` people, each on their own connection, holding their transaction open so that every one of them overlaps.
async function together(count, who, work) {
  const clients = await Promise.all(Array.from({ length: count }, () => shared.pool.connect()))
  try {
    return await Promise.all(clients.map(async (c, i) => {
      try {
        await c.query('begin')
        await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: F.USERS[who], email: who, role: 'authenticated' })])
        await c.query('set local role authenticated')
        const r = await c.query(...work(i))
        await c.query('select pg_sleep(0.2)'); await c.query('commit')
        return { rows: r.rows }
      } catch (e) { await c.query('rollback').catch(() => {}); return { error: e.message } }
    }))
  } finally { clients.forEach((c) => c.release()) }
}

describe.skipIf(!hasRealPostgres)('diagnostics under real concurrency', () => {
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: process.env.PG_CONCURRENCY_URL }); await admin.connect()
    name = `diag_${Date.now().toString(36)}`; await admin.query(`create database ${name}`)
    const url = new URL(process.env.PG_CONCURRENCY_URL); url.pathname = `/${name}`
    shared.pool = new pg.Pool({ connectionString: url.toString(), max: 40 }); shared.pool.on('error', () => {})
    shared.conn = await shared.pool.connect()
    // The fixture creates the roles itself; they belong to the server, so another suite may have made them already.
    const query = shared.conn.query.bind(shared.conn)
    shared.conn.query = (sql, p) => query(typeof sql === 'string' ? sql.replace(/create role (\w+)([^;]*);/gi, (m, r) => `do $r$ begin ${m} exception when duplicate_object then null; end $r$;`) : sql, p)
    F = { ...(await import('./hospitalFixture')), ...(await import('./diagnosticsFixture')) }
    const { read } = await import('../debts/debtsFixture')
    const { STORAGE } = await import('./storageFixture')
    t = await F.createDiagnosticsDb([STORAGE, read('carehub_20270437_imaging_operations.sql'), read('carehub_20270438_diagnostic_details.sql')])
    for (let n = 1; n <= N; n++) await t.db.exec(`insert into clients (id, business_id, full_name, phone) values ('${F.CL(n)}', '${F.BIZ}', 'Client ${n}', '0803000${1000 + n}') on conflict (id) do nothing`)
    xray = await t.service({ kind: 'imaging', code: 'chest_xray', name: 'Chest X-ray', modality: 'X-ray', price: 8000, duration_minutes: 20 })
    scanner = await t.one(F.OWNER, `select (save_diagnostic_equipment('${F.BIZ}', ${F.j({ kind: 'imaging', name: 'X-ray 1' })})).id`)
  })
  afterAll(async () => {
    shared.conn?.release(); await shared.pool?.end()
    if (admin) { await admin.query(`drop database if exists ${name} with (force)`); await admin.end() }
  })

  const request = async (n) => (await t.one(F.RECEPTION, `select create_diagnostic_request('${F.BIZ}', '${F.CL(n)}', null, array['${xray}']::uuid[], '{}')`)).imaging_request_ids[0]

  it('one machine, one time, many bookings at once: exactly one succeeds', async () => {
    const ids = []; for (let n = 1; n <= N; n++) ids.push(await request(n))
    const r = await together(N, F.RADIOGRAPHER, (i) => ['select schedule_imaging($1, $2::timestamptz, null, null, $3::uuid, null)', [ids[i], `${DAY}T10:${String(i).padStart(2, '0')}:00+01:00`, scanner]])
    expect(r.filter((x) => !x.error), JSON.stringify(r.map((x) => x.error))).toHaveLength(1)
    expect(r.filter((x) => x.error).every((x) => /already booked/.test(x.error))).toBe(true)
    expect((await t.db.query(`select count(*)::int n from appointments where source = 'imaging' and status <> 'cancelled'`)).rows[0].n).toBe(1)
  })

  it('one test, many tills at once: exactly one sale takes the payment', async () => {
    const id = await request(1)
    const charge = (await t.db.query(`select id from diagnostic_charges where imaging_request_id = '${id}'`)).rows[0].id
    const items = JSON.stringify([{ id: 'charge:' + charge, name: 'Chest X-ray', qty: 1, price: 8000, charge_id: charge }])
    const r = await together(N, F.OWNER, (i) => ["insert into sales (business_id, txn_no, items, status, total) values ($1, $2, $3::jsonb, 'completed', 8000) returning id", [F.BIZ, 'RACE-' + i, items]])
    expect(r.filter((x) => !x.error), JSON.stringify(r.map((x) => x.error))).toHaveLength(1)
    expect(r.filter((x) => x.error).every((x) => /already paid/.test(x.error))).toBe(true)
    expect((await t.db.query(`select status, sale_id from diagnostic_charges where id = '${charge}'`)).rows[0]).toEqual({ status: 'billed', sale_id: r.find((x) => !x.error).rows[0].id })
  })
})
