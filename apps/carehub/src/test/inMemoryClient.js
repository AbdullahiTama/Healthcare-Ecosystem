// ── In-memory adapter for repository tests ────────────────────────────────────
// Repositories depend on a single injected transport `request(path, options)`
// with sbFetch's shape: (path, options) => Promise<rows>. Production binds the
// real PostgREST-backed sbFetch; tests bind this in-memory adapter. It is the
// second adapter that makes the transport a real seam — one interface, two
// adapters — and turns each repository's query shape and tenant scoping into
// the test surface.
//
// It understands exactly the PostgREST path shapes the repositories emit:
// `eq.` / `neq.` / `is.null`, the range operators `gte.` `lte.` `gt.` `lt.`,
// `in.(...)` lists, `ilike.` with `*` wildcards, flat `or=(a.eq.1,b.eq.2)`, `select`/`order`/`limit`/`offset`
// (ignored for matching; `limit`/`offset` ARE applied to GET results so
// offset-paging repositories behave like they do against real PostgREST), and
// the GET / POST / PATCH / DELETE verbs. It is intentionally NOT a full
// PostgREST — only what the repositories actually use.
//
// Anything else THROWS rather than being ignored. That matters: an earlier
// version silently skipped filters it did not recognise, so a repository query
// could add a tenant filter the adapter dropped on the floor, and the test
// asserting that filter would pass for the wrong reason.
//
// `order` is parsed but not applied: rows come back in insertion order. Tests
// that care which row a repository picks out of several matches should assert
// against the real ordering elsewhere, not rely on this adapter for it.
export function createInMemoryClient(seed = {}) {
  const db = {}
  for (const [table, rows] of Object.entries(seed)) db[table] = rows.map((r) => ({ ...r }))
  let autoId = 1000
  // Every GET that carries an offset param is logged per table, so tests can
  // assert the exact paging sequence a repository issued.
  const pageLog = {}

  const parse = (path) => {
    const [table, query = ''] = path.split('?')
    return { table, params: new URLSearchParams(query) }
  }

  // One `column=operator.value` condition. Returns null for an operator this
  // adapter does not implement, so the caller can fail loudly rather than
  // silently letting the row through — a filter this fake quietly ignores would
  // make every test using it look stronger than it is.
  // ISO timestamps and dates compare correctly as strings, which is all the
  // repositories use these for (today's sales, expiry cutoffs).
  // Numbers compare as numbers ("6.5" < "10.2"); everything else as strings.
  const compare = (a, b) => {
    const na = Number(a)
    const nb = Number(b)
    if (a !== '' && b !== '' && Number.isFinite(na) && Number.isFinite(nb)) return na < nb ? -1 : na > nb ? 1 : 0
    return a < b ? -1 : a > b ? 1 : 0
  }

  const condition = (row, key, val) => {
    if (val.startsWith('eq.')) return String(row[key]) === val.slice(3)
    if (val.startsWith('neq.')) return String(row[key]) !== val.slice(4)
    if (val.startsWith('is.null')) return row[key] === null || row[key] === undefined
    // ilike: case-insensitive, `*` is the wildcard (PostgREST's spelling of %).
    if (val.startsWith('ilike.')) {
      const pattern = val.slice(6).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
      return row[key] != null && new RegExp('^' + pattern + '$', 'i').test(String(row[key]))
    }
    if (val.startsWith('in.(')) return val.slice(4, -1).split(',').includes(String(row[key]))
    if (val.startsWith('gte.')) return row[key] != null && compare(String(row[key]), val.slice(4)) >= 0
    if (val.startsWith('lte.')) return row[key] != null && compare(String(row[key]), val.slice(4)) <= 0
    if (val.startsWith('gt.')) return row[key] != null && compare(String(row[key]), val.slice(3)) > 0
    if (val.startsWith('lt.')) return row[key] != null && compare(String(row[key]), val.slice(3)) < 0
    // PostgREST LIKE with * wildcards, case-insensitive. Only the forms the
    // repositories emit are supported: leading/trailing * around a literal.
    if (val.startsWith('ilike.')) {
      const pattern = val.slice(6)
      const parts = pattern.split('*')
      if (parts.length !== 3 || parts[0] !== '' || parts[2] !== '') {
        throw new Error(`inMemoryClient: unsupported ilike pattern "${pattern}" (only *literal*)`)
      }
      const needle = parts[1].toLowerCase()
      return row[key] != null && String(row[key]).toLowerCase().includes(needle)
    }
    return null
  }

  const matches = (row, params) => {
    for (const [key, val] of params.entries()) {
      if (key === 'select' || key === 'order' || key === 'limit' || key === 'offset') continue

      // `or=(a.eq.1,b.eq.2)` — the flat form the repositories emit. Nested
      // and()/or() is not supported; nothing here produces it.
      if (key === 'or') {
        const inner = val.replace(/^\(/, '').replace(/\)$/, '')
        const any = inner.split(',').some((clause) => {
          const [col, ...rest] = clause.split('.')
          const result = condition(row, col, rest.join('.'))
          if (result === null) throw new Error(`inMemoryClient: unsupported or() clause "${clause}"`)
          return result
        })
        if (!any) return false
        continue
      }

      const result = condition(row, key, val)
      if (result === null) throw new Error(`inMemoryClient: unsupported filter "${key}=${val}"`)
      if (!result) return false
    }
    return true
  }

  const request = async (path, options = {}) => {
    const method = options.method || 'GET'
    const { table, params } = parse(path)
    db[table] = db[table] || []
    if (method === 'GET') {
      const rows = db[table].filter((r) => matches(r, params))
      // offset/limit ARE applied here — that is what makes the pagedQuery
      // loop in repositories testable. Without them, a getAll that pages
      // until a short page would get every row on every call and never stop.
      const offset = params.get('offset') ? parseInt(params.get('offset'), 10) : 0
      const limit = params.get('limit') ? parseInt(params.get('limit'), 10) : rows.length
      if (params.get('offset')) (pageLog[table] = pageLog[table] || []).push(offset)
      return rows.slice(offset, offset + limit).map((r) => ({ ...r }))
    }
    if (method === 'POST') {
      const body = JSON.parse(options.body)
      const rows = (Array.isArray(body) ? body : [body]).map((r) => ({ id: r.id ?? ++autoId, ...r }))
      // Enforce UNIQUE(business_id, product_id) for ecommerce_products — mirrors DB constraint
      if (table === 'ecommerce_products') {
        for (const r of rows) {
          if (r.business_id != null && r.product_id != null) {
            const dup = db[table].find(x => String(x.business_id) === String(r.business_id) && String(x.product_id) === String(r.product_id))
            if (dup) {
              const err = new Error('duplicate key value violates unique constraint "ecommerce_products_business_id_product_id_key" (23505)')
              err.code = '23505'
              err.details = `Key (business_id, product_id)=(${r.business_id}, ${r.product_id}) already exists.`
              throw err
            }
          }
        }
      }
      // Primary-key conflicts, as PostgREST reports them: `?on_conflict=id` with
      // `Prefer: resolution=ignore-duplicates` skips the existing row (and, with
      // return=representation, returns only what was really inserted); without
      // it a duplicate id is a 23505 error. Only enforced for caller-supplied ids.
      const ignore = params.get('on_conflict') === 'id' && String(options.prefer || '').includes('resolution=ignore-duplicates')
      const fresh = []
      for (const r of rows) {
        const exists = r.id !== undefined && db[table].some((x) => String(x.id) === String(r.id)) || fresh.some((x) => String(x.id) === String(r.id))
        if (exists) {
          if (ignore) continue
          const err = new Error(`duplicate key value violates unique constraint "${table}_pkey" (23505)`)
          err.code = '23505'
          throw err
        }
        fresh.push(r)
      }
      db[table].push(...fresh.map((r) => ({ ...r })))
      return fresh
    }
    if (method === 'PATCH') {
      const patch = JSON.parse(options.body)
      const affected = db[table].filter((r) => matches(r, params))
      affected.forEach((r) => Object.assign(r, patch))
      return options.prefer === 'return=minimal' ? [] : affected.map((r) => ({ ...r }))
    }
    if (method === 'DELETE') {
      // As PostgREST: the deleted rows come back only with return=representation.
      const removed = db[table].filter((r) => matches(r, params))
      db[table] = db[table].filter((r) => !matches(r, params))
      return String(options.prefer || '').includes('return=representation') ? removed.map((r) => ({ ...r })) : []
    }
    throw new Error('unsupported method ' + method)
  }

  // Inspection helper for assertions — returns a copy of a table's rows.
  request.rows = (table) => (db[table] || []).map((r) => ({ ...r }))
  // Inspection helper — the offsets of every paged GET on a table, in order.
  request.pages = (table) => [...(pageLog[table] || [])]
  return request
}
