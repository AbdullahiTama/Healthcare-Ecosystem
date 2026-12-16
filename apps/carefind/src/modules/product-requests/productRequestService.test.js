// The request to POST /api/product-request: the signed-in shopper's token when there is one, none for a guest, the
// photo as a data URL, and plain sentences for every failure (network, rate limit, field errors, too large).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const h = vi.hoisted(() => ({ getSession: vi.fn(), captureError: vi.fn(), resizeImage: vi.fn() }))
vi.mock('../../config/supabaseClient', () => ({ supabase: { auth: { getSession: h.getSession } } }))
vi.mock('../../lib/sentry', () => ({ captureError: h.captureError }))
vi.mock('../../utils/imageResize', () => ({ resizeImage: h.resizeImage }))

import { preparePhoto, submitProductRequest } from './productRequestService.js'

const VALUES = { productName: 'Zinnat 500mg', requesterName: 'Bisi Ade', phone: '08031234567' }
const reply = (status, body) => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) })
let fetchMock

beforeEach(() => {
  vi.clearAllMocks()
  fetchMock = vi.fn(() => reply(201, { id: 'x', reference: 'PR-1', photoSaved: false }))
  vi.stubGlobal('fetch', fetchMock)
  h.getSession.mockResolvedValue({ data: { session: null } })
})
afterEach(() => vi.unstubAllGlobals())

describe('submitProductRequest', () => {
  it('sends a guest request without a token', async () => {
    expect(await submitProductRequest(VALUES)).toEqual({ ok: true, reference: 'PR-1', photoSaved: false })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/product-request')
    expect(init.headers).not.toHaveProperty('Authorization')
    expect(JSON.parse(init.body)).toEqual({ ...VALUES, photo: null, website: '' })
  })

  it('sends the signed-in shopper\'s token and the photo as a data URL', async () => {
    h.getSession.mockResolvedValue({ data: { session: { access_token: 'tok' } } })
    await submitProductRequest(VALUES, { photo: new Blob(['abc'], { type: 'image/jpeg' }) })
    const init = fetchMock.mock.calls[0][1]
    expect(init.headers.Authorization).toBe('Bearer tok')
    expect(JSON.parse(init.body).photo.data).toMatch(/^data:image\/jpeg;base64,/)
  })

  it('still sends when the session cannot be read', async () => {
    h.getSession.mockRejectedValue(new Error('storage blocked'))
    expect((await submitProductRequest(VALUES)).ok).toBe(true)
  })

  it('reports a network failure plainly and logs it', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const r = await submitProductRequest(VALUES)
    expect(r).toEqual({ ok: false, error: 'Your request could not be sent. Check your connection and try again.' })
    expect(h.captureError).toHaveBeenCalled()
  })

  it('passes on the server\'s sentence and field errors', async () => {
    fetchMock.mockReturnValueOnce(reply(429, { error: 'You have sent several requests in the last hour.' }))
    expect(await submitProductRequest(VALUES)).toEqual({ ok: false, error: 'You have sent several requests in the last hour.', fields: undefined })
    fetchMock.mockReturnValueOnce(reply(400, { error: 'Some details need attention.', fields: { phone: 'Bad' } }))
    expect((await submitProductRequest(VALUES)).fields).toEqual({ phone: 'Bad' })
    expect(h.captureError).not.toHaveBeenCalled()
  })

  it('logs a server failure, and treats a body that is too large as a photo problem', async () => {
    fetchMock.mockReturnValueOnce(Promise.resolve({ ok: false, status: 500, json: () => Promise.reject(new Error('not json')) }))
    expect((await submitProductRequest(VALUES)).error).toBe('Your request could not be sent. Please try again.')
    expect(h.captureError).toHaveBeenCalledTimes(1)
    fetchMock.mockReturnValueOnce(reply(413, {}))
    expect((await submitProductRequest(VALUES)).fields).toHaveProperty('photo')
  })
})

describe('preparePhoto', () => {
  it('accepts JPEG, PNG and WebP, shrinking to 1280 px', async () => {
    const out = new Blob(['small'], { type: 'image/jpeg' })
    h.resizeImage.mockResolvedValue(out)
    const file = new File(['x'], 'p.png', { type: 'image/png' })
    expect(await preparePhoto(file)).toEqual({ blob: out })
    expect(h.resizeImage).toHaveBeenCalledWith(file, 1280, 0.85)
  })

  it('refuses another type, and a photo still over 3 MB', async () => {
    expect((await preparePhoto(new File(['x'], 'a.pdf', { type: 'application/pdf' }))).error).toMatch(/JPEG, PNG or WebP/)
    h.resizeImage.mockResolvedValue({ size: 3 * 1024 * 1024 + 1 })
    expect((await preparePhoto(new File(['x'], 'p.jpg', { type: 'image/jpeg' }))).error).toMatch(/under 3 MB/)
  })
})
