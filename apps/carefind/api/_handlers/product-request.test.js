// POST /api/product-request (Part E, item 15; docs/architecture/CareFind-Product-Requests.md, E-b).
const h = vi.hoisted(() => ({
  verifyUser: vi.fn(),
  rpc: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
  update: vi.fn(),
}))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: (...a) => h.rpc(...a),
    from: () => ({ update: (v) => ({ eq: (c, id) => ({ is: (col, val) => h.update(v, id, col, val) }) }) }),
    storage: { from: (bucket) => ({ upload: (...a) => h.upload(bucket, ...a), remove: (...a) => h.remove(bucket, ...a) }) },
  }),
}))
vi.mock('../_lib/verifyUser.js', () => ({ verifyUser: (...a) => h.verifyUser(...a) }))

import handler from './product-request.js'
import { referenceFor } from '../../src/lib/productRequest.js'

const ID = '3f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c'
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60)]).toString('base64')
const res = () => { const r = { statusCode: null, body: null }; r.status = (c) => { r.statusCode = c; return r }; r.json = (b) => { r.body = b; return r }; return r }
const valid = { productName: 'Augmentin 625mg', requesterName: 'Ada Obi', phone: '0803 123 4567', searchQuery: 'augmentin' }
const call = async (body = valid, { method = 'POST', headers = { 'x-real-ip': '102.89.1.2' } } = {}) => {
  const r = res(); await handler({ method, headers, body }, r); return r
}

beforeEach(() => {
  h.verifyUser.mockReset().mockResolvedValue(null)
  h.rpc.mockReset().mockResolvedValue({ data: ID, error: null })
  h.upload.mockReset().mockResolvedValue({ error: null })
  h.remove.mockReset().mockResolvedValue({ error: null })
  h.update.mockReset().mockResolvedValue({ error: null })
})

describe('product-request endpoint', () => {
  it('a guest request is stored with tidy values, a keyed network hash and no user', async () => {
    const r = await call()
    expect(r.statusCode).toBe(201)
    expect(r.body).toEqual({ id: ID, reference: referenceFor(ID), photoSaved: false })
    expect(referenceFor(ID)).toBe('PR-3F2A9C1E')
    const [name, args] = h.rpc.mock.calls[0]
    expect(name).toBe('submit_product_request')
    expect(args).toMatchObject({ p_product_name: 'Augmentin 625mg', p_requester_name: 'Ada Obi', p_phone: '08031234567', p_email: null, p_search_query: 'augmentin', p_user_id: null })
    expect(args.p_ip_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(args.p_ip_hash).not.toContain('102.89')
    expect(h.upload).not.toHaveBeenCalled()
  })

  it('the signed-in user comes from the verified session, never from the body', async () => {
    h.verifyUser.mockResolvedValue({ id: 'u-1' })
    await call({ ...valid, user_id: 'someone-else', p_user_id: 'someone-else' })
    expect(h.rpc.mock.calls[0][1].p_user_id).toBe('u-1')
  })

  it('refuses another method and invalid fields with field messages, without touching the database', async () => {
    expect((await call(valid, { method: 'GET' })).statusCode).toBe(405)
    const r = await call({ productName: 'x', requesterName: '', phone: '12', email: 'nope' })
    expect(r.statusCode).toBe(400)
    expect(Object.keys(r.body.fields).sort()).toEqual(['email', 'phone', 'productName', 'requesterName'])
    const none = await call({ productName: 'Ventolin', requesterName: 'Bola' })
    expect(none.body.fields.phone).toMatch(/phone number or an email/)
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('stores a real image under the request own folder and links it', async () => {
    const r = await call({ ...valid, photo: { data: `data:image/jpeg;base64,${JPEG}` } })
    expect(r.body.photoSaved).toBe(true)
    const [bucket, path, bytes, opts] = h.upload.mock.calls[0]
    expect(bucket).toBe('product-request-photos')
    expect(path).toBe(`${ID}/photo.jpg`)
    expect(Buffer.isBuffer(bytes)).toBe(true)
    expect(opts).toMatchObject({ contentType: 'image/jpeg', upsert: false })
    expect(h.update).toHaveBeenCalledWith({ photo_path: `${ID}/photo.jpg` }, ID, 'photo_path', null)
  })

  it('judges the photo by its bytes: a renamed text file or an oversized image is refused before anything is stored', async () => {
    const fake = Buffer.from('<html>not an image at all</html>').toString('base64')
    expect((await call({ ...valid, photo: { data: `data:image/jpeg;base64,${fake}` } })).body.fields.photo).toMatch(/JPEG, PNG or WebP/)
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(3 * 1024 * 1024 + 10)]).toString('base64')
    expect((await call({ ...valid, photo: { data: big } })).body.fields.photo).toMatch(/under 3 MB/)
    expect(h.rpc).not.toHaveBeenCalled()
    expect(h.upload).not.toHaveBeenCalled()
  })

  it('a photo that cannot be stored does not lose the request; one that cannot be linked is removed', async () => {
    h.upload.mockResolvedValue({ error: { message: 'storage down' } })
    const r = await call({ ...valid, photo: { data: JPEG } })
    expect(r.statusCode).toBe(201)
    expect(r.body.photoSaved).toBe(false)

    h.upload.mockResolvedValue({ error: null })
    h.update.mockResolvedValue({ error: { message: 'x' } })
    const r2 = await call({ ...valid, photo: { data: JPEG } })
    expect(r2.body.photoSaved).toBe(false)
    expect(h.remove).toHaveBeenCalledWith('product-request-photos', [`${ID}/photo.jpg`])
  })

  it('a rate limit is a 429 with the database sentence; a refused caller writes nothing to storage', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'You have sent several requests in the last hour. Please try again later.' } })
    const r = await call({ ...valid, photo: { data: JPEG } })
    expect(r.statusCode).toBe(429)
    expect(r.body.error).toMatch(/last hour/)
    expect(h.upload).not.toHaveBeenCalled()
  })

  it('a database failure is a plain sentence, never database text', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: '42P01', message: 'relation "product_requests" does not exist' } })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const r = await call()
    expect(r.statusCode).toBe(500)
    expect(r.body.error).toBe('Your request could not be sent. Please try again.')
    spy.mockRestore()
  })

  it('the hidden honeypot field answers as sent and stores nothing', async () => {
    const r = await call({ ...valid, website: 'http://spam.example' })
    expect(r.statusCode).toBe(201)
    expect(h.rpc).not.toHaveBeenCalled()
  })
})
