// The end-to-end harness for the hospital screens (laboratory.e2e and radiology.e2e): the real screens, through the
// real hospital repositories, to the real SQL functions, policies and triggers of the migrations on an in-memory
// Postgres (PGlite, the CareFind hospital fixture), signed in as the real roles. Only the transport is replaced: a
// PostgREST-style rpc call becomes a SQL call as the signed-in user. Tests run in the node environment (PGlite needs
// it) with a DOM made here.
import { JSDOM } from 'jsdom'
import { createHospitalDb, USERS } from '../../../../../carefind/src/test/hospital/hospitalFixture.js'

/** A DOM on globalThis, so React renders as in jsdom. Call before importing React and the screens. */
export function installDom() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  for (const k of Object.getOwnPropertyNames(dom.window)) {
    if (!(k in globalThis)) { try { globalThis[k] = dom.window[k] } catch { /* read-only global */ } }
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
}

/**
 * The database at a migration step, a transport for the repositories and a SQL helper, sharing who is signed in.
 * users: email -> auth user id (the fixture's USERS by default, extended by the caller).
 */
export async function createE2E({ upTo = 'radiology', users = USERS, setup = null, database = null } = {}) {
  const db = database || await createHospitalDb({ upTo })
  if (setup) await db.exec(setup)
  let user = null
  const claims = (email) => JSON.stringify({ sub: users[email], email, role: 'authenticated' })

  /** PostgREST-style rpc calls become SQL calls as the signed-in user, typed from pg_proc; errors read as sbFetch's. */
  async function transport(path, options = {}) {
    const m = /^rpc\/([a-z_]+)$/.exec(path)
    if (!m && !options.method && path.includes('?')) return readTable(path)
    if (!m) throw new Error(`Supabase error (404): only rpc calls are routed in this test (${path})`)
    const fn = m[1]
    const args = options.body ? JSON.parse(options.body) : {}
    const meta = (await db.query(`select p.proargnames n, (select array_agg(format_type(t, null) order by o) from unnest(p.proargtypes) with ordinality u(t, o)) ty, p.proretset set
                                    from pg_proc p join pg_namespace s on s.oid = p.pronamespace and s.nspname = 'public' where p.proname = $1 order by p.pronargs desc limit 1`, [fn])).rows[0]
    if (!meta) throw new Error(`Supabase error (404): no function ${fn}`)
    const names = meta.n || []
    const types = meta.ty || []
    const parts = []; const params = []
    for (const [k, v] of Object.entries(args)) {
      const i = names.indexOf(k)
      if (i < 0) throw new Error(`Supabase error (400): ${fn} has no argument ${k}`)
      const t = types[i]
      params.push(v == null ? null : t === 'jsonb' ? JSON.stringify(v) : Array.isArray(v) ? `{${v.join(',')}}` : String(v))
      parts.push(`${k} => $${params.length}::${t}`)
    }
    await db.exec('begin')
    try {
      if (user) await db.query('select set_config($1,$2,true)', ['request.jwt.claims', claims(user)])
      await db.exec(`set local role ${user ? 'authenticated' : 'anon'}`)
      const res = await db.query(`select * from public.${fn}(${parts.join(', ')})`, params)
      await db.exec('commit')
      return meta.set ? res.rows : res.rows[0]?.[fn]
    } catch (e) {
      await db.exec('rollback')
      throw new Error(`Supabase error (400): ${e.message}`)
    }
  }

  /** A PostgREST read with eq/gte filters, order, limit and one embedded product, as the signed-in user (RLS applies). */
  async function readTable(path) {
    const [table, query] = path.split('?')
    const params = []; const where = []; let order = ''; let limit = ''; let cols = 't.*'
    for (const [k, v] of new URLSearchParams(query)) {
      if (k === 'select') { if (v !== '*') cols = v.replace(/product:products\(name,stock\)/, "(select json_build_object('name', p.name, 'stock', p.stock) from products p where p.id = t.product_id) as product") }
      else if (k === 'order') order = ' order by ' + v.replace(/\./g, ' ')
      else if (k === 'limit') limit = ' limit ' + Number(v)
      else { const [, op, value] = /^(eq|gte)\.(.*)$/.exec(v); params.push(value); where.push(`t.${k}::text ${op === 'eq' ? '=' : '>='} $${params.length}`) }
    }
    await db.exec('begin')
    try {
      if (user) await db.query('select set_config($1,$2,true)', ['request.jwt.claims', claims(user)])
      await db.exec(`set local role ${user ? 'authenticated' : 'anon'}`)
      const r = await db.query(`select ${cols} from public.${table} t where ${where.join(' and ') || 'true'}${order}${limit}`, params)
      await db.exec('commit')
      return JSON.parse(JSON.stringify(r.rows)).map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, /(_date|_due|_on)$/.test(k) && v ? v.slice(0, 10) : v])))
    } catch (e) { await db.exec('rollback'); throw new Error(`Supabase error (400): ${e.message}`) }
  }

  /** One SQL statement as a signed-in member (who then stays signed in), committed. */
  async function sqlAs(email, text) {
    user = email
    await db.exec('begin')
    try {
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', claims(email)])
      await db.exec('set local role authenticated')
      const r = await db.query(text)
      await db.exec('commit')
      return r.rows
    } catch (e) { await db.exec('rollback'); throw e }
  }

  // One connection: requests a screen sends together are answered one after another, each in its own transaction.
  let last = Promise.resolve()
  const queued = (fn) => (...args) => { const next = last.then(() => fn(...args)); last = next.catch(() => {}); return next }
  return { db, transport: queued(transport), sqlAs: queued(sqlAs), signIn: (email) => { user = email } }
}

/** DOM helpers bound to React's act. */
export function screenHelpers(act, createRoot) {
  const state = { host: null, root: null }
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  return {
    state,
    settle,
    async until(check, what) {
      for (let i = 0; i < 100; i++) { if (check()) return; await settle() }
      throw new Error(`Timed out waiting for ${what}. Screen: ${state.host?.textContent.slice(0, 600)}`)
    },
    button: (text, scope = document) => [...scope.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text)),
    card: (name) => state.host.querySelector(`[aria-label="${name}"]`),
    async click(el) { await act(async () => { el.click() }); await settle() },
    async type(el, value) {
      const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
      await act(async () => {
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
        el.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
    },
    async mount(element) {
      state.host = document.createElement('div'); document.body.appendChild(state.host); state.root = createRoot(state.host)
      await act(async () => { state.root.render(element) })
      await settle()
    },
    unmount() {
      if (state.root) act(() => state.root.unmount())
      state.host?.remove()
      state.root = null
    },
  }
}
