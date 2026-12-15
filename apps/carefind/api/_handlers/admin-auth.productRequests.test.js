// @vitest-environment node
// Part E: the admin actions for shopper product requests. requireAdmin is mocked (authentication is covered in
// admin-auth.rbac.test.js); under test here: validation, the permission each action needs, that the storage path never
// reaches the browser, the five-minute signed photo link, and that every view and change is audited with the acting admin.
const h = vi.hoisted(() => ({ createClient: vi.fn(), admin: null, permissions: null }))
vi.mock('@supabase/supabase-js', () => ({ createClient: h.createClient }))
vi.mock('../_lib/emailService.js', () => ({ processBatch: vi.fn() }))
vi.mock('../_lib/requireAdmin.js', () => ({ requireAdmin: async () => ({ admin: h.admin }) }))

import handler from './admin-auth.js'

const ID = '0b6f6c1e-3c8b-4a43-9d3f-6f1f2a9e7c11'
let db

function makeDb() {
  const calls = []
  const results = {}
  const audits = []
  const signed = []
  const queue = (table, ...items) => { results[table] = [...(results[table] || []), ...items] }
  const next = (table) => (results[table] || []).shift() || { data: null, error: null }
  const from = (table) => {
    const call = { table, ops: [] }
    calls.push(call)
    const builder = new Proxy({}, {
      get(_, prop) {
        if (prop === 'then') return (resolve, reject) => Promise.resolve(next(table)).then(resolve, reject)
        if (prop === 'maybeSingle') return async () => next(table)
        if (prop === 'insert' && table === 'admin_audit_log') return async (row) => { audits.push(row); return { error: null } }
        return (...args) => { call.ops.push([prop, ...args]); return builder }
      },
    })
    return builder
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: 'auth-1' } }, error: null }) },
    rpc: vi.fn(async () => ({ data: h.permissions, error: null })),
    from,
    storage: {
      from: (bucket) => ({
        createSignedUrl: async (path, ttl) => { signed.push({ bucket, path, ttl }); return { data: { signedUrl: `https://signed.test/${path}` }, error: null } },
      }),
    },
  }
  return { client, calls, queue, audits, signed }
}

const call = async (body) => {
  const res = { statusCode: null, body: null, status(c) { this.statusCode = c; return this }, json(v) { this.body = v; return this } }
  await handler({ method: 'POST', headers: { authorization: 'Bearer t' }, body }, res)
  return res
}
const opsOf = (table) => db.calls.filter((c) => c.table === table).map((c) => c.ops)

beforeEach(() => {
  vi.stubEnv('SUPABASE_URL', 'https://supabase.test')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-test-key')
  h.admin = { id: 'admin-1', role: 'super_admin', is_active: true }
  h.permissions = null
  db = makeDb()
  h.createClient.mockReturnValue(db.client)
})
afterEach(() => vi.unstubAllEnvs())

describe('list_product_requests', () => {
  it('lists newest first, hides the storage path and reports how many are new', async () => {
    db.queue('product_requests',
      { data: [{ id: ID, product_name: 'Amlodipine 10mg', photo_path: `${ID}/photo.jpg`, handler: { full_name: 'Ada' }, status: 'new' }], error: null, count: 1 },
      { count: 4, error: null })
    const r = await call({ action: 'list_product_requests' })
    expect(r.statusCode).toBe(200)
    expect(r.body).toMatchObject({ count: 1, newCount: 4 })
    expect(r.body.data[0]).toMatchObject({ id: ID, has_photo: true, handled_by_name: 'Ada' })
    expect(JSON.stringify(r.body)).not.toContain('photo.jpg')
    expect(opsOf('product_requests')[0]).toContainEqual(['order', 'created_at', { ascending: false }])
  })

  it('filters by status and searches with a sanitised term', async () => {
    db.queue('product_requests', { data: [], error: null, count: 0 }, { count: 0, error: null })
    await call({ action: 'list_product_requests', status: 'found', search: 'insulin),id.eq.x%' })
    const ops = opsOf('product_requests')[0]
    expect(ops).toContainEqual(['eq', 'status', 'found'])
    const or = ops.find(([op]) => op === 'or')
    expect(or[1]).toContain('product_name.ilike.%insulinideqx%')
    expect(or[1]).not.toMatch(/[()]/)
  })

  it('refuses an unknown status and hides a database error', async () => {
    expect((await call({ action: 'list_product_requests', status: 'deleted' })).statusCode).toBe(400)
    db.queue('product_requests', { data: null, error: { message: 'relation product_requests secret detail' } }, { count: 0 })
    const r = await call({ action: 'list_product_requests' })
    expect(r.statusCode).toBe(500)
    expect(JSON.stringify(r.body)).not.toMatch(/secret detail/)
  })
})

describe('product_request_photo_url', () => {
  it('signs a five-minute link to the private bucket and audits the view', async () => {
    db.queue('product_requests', { data: { id: ID, photo_path: `${ID}/photo.webp` }, error: null })
    const r = await call({ action: 'product_request_photo_url', id: ID })
    expect(r).toMatchObject({ statusCode: 200, body: { expiresIn: 300 } })
    expect(db.signed).toEqual([{ bucket: 'product-request-photos', path: `${ID}/photo.webp`, ttl: 300 }])
    expect(db.audits).toEqual([expect.objectContaining({ actor_admin_id: 'admin-1', action: 'product_request.view_photo', target_table: 'product_requests', target_id: ID })])
  })

  it('refuses a bad id, a request without a photo and a path outside the request folder', async () => {
    expect((await call({ action: 'product_request_photo_url', id: 'x' })).statusCode).toBe(400)
    db.queue('product_requests', { data: { id: ID, photo_path: null }, error: null })
    expect((await call({ action: 'product_request_photo_url', id: ID })).statusCode).toBe(404)
    db.queue('product_requests', { data: { id: ID, photo_path: '11111111-1111-1111-1111-111111111111/photo.jpg' }, error: null })
    expect((await call({ action: 'product_request_photo_url', id: ID })).statusCode).toBe(400)
    expect(db.signed).toEqual([])
    expect(db.audits).toEqual([])
  })
})

describe('update_product_request', () => {
  it('records the status, the note and the acting admin, and audits before and after', async () => {
    db.queue('product_requests',
      { data: { id: ID, status: 'new', admin_note: null }, error: null },
      { data: { id: ID, status: 'found', admin_note: 'Stocked at Ikeja branch', handled_at: 'now' }, error: null })
    const r = await call({ action: 'update_product_request', id: ID, status: 'found', note: '  Stocked at Ikeja branch ' })
    expect(r).toMatchObject({ statusCode: 200, body: { audited: true, data: { status: 'found' } } })
    const update = opsOf('product_requests')[1].find(([op]) => op === 'update')[1]
    expect(update).toMatchObject({ status: 'found', admin_note: 'Stocked at Ikeja branch', handled_by: 'admin-1' })
    expect(typeof update.handled_at).toBe('string')
    expect(db.audits).toEqual([expect.objectContaining({
      action: 'product_request.update', actor_admin_id: 'admin-1', target_id: ID,
      before: { status: 'new', admin_note: null }, after: { status: 'found', admin_note: 'Stocked at Ikeja branch' },
    })])
  })

  it('leaves the note alone when none is sent', async () => {
    db.queue('product_requests', { data: { id: ID, status: 'new', admin_note: 'kept' }, error: null }, { data: { id: ID, status: 'in_progress', admin_note: 'kept' }, error: null })
    await call({ action: 'update_product_request', id: ID, status: 'in_progress' })
    const update = opsOf('product_requests')[1].find(([op]) => op === 'update')[1]
    expect(update).not.toHaveProperty('admin_note')
  })

  it('validates the id, status and note, and answers 404 for a missing request', async () => {
    expect((await call({ action: 'update_product_request', id: 'x', status: 'found' })).statusCode).toBe(400)
    expect((await call({ action: 'update_product_request', id: ID, status: 'deleted' })).statusCode).toBe(400)
    expect((await call({ action: 'update_product_request', id: ID, status: 'found', note: 'x'.repeat(2001) })).statusCode).toBe(400)
    expect((await call({ action: 'update_product_request', id: ID, status: 'found', note: { a: 1 } })).statusCode).toBe(400)
    db.queue('product_requests', { data: null, error: null })
    expect((await call({ action: 'update_product_request', id: ID, status: 'found' })).statusCode).toBe(404)
    expect(db.audits).toEqual([])
  })
})

describe('permission', () => {
  it.each(['list_product_requests', 'product_request_photo_url', 'update_product_request'])('%s needs product_requests', async (action) => {
    h.admin = { id: 'admin-2', role: 'moderator', role_id: 'role-1', is_active: true }
    h.permissions = { claims: true, searches: true }
    const r = await call({ action, id: ID, status: 'found' })
    expect(r.statusCode).toBe(403)
    expect(db.calls.filter((c) => c.table === 'product_requests')).toEqual([])
  })
})

describe('dashboard', () => {
  it('counts new requests only for an admin holding product_requests', async () => {
    const r = await call({ action: 'get_dashboard_summary' })
    expect(r.body.metrics).toHaveProperty('new_product_requests')
    expect(opsOf('product_requests')[0]).toContainEqual(['eq', 'status', 'new'])
  })
})
