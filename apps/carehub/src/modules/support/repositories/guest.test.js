import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createGuestRepository, guestChats, guestProfile, GUEST_KEEP, GUEST_STORE_KEY } from './guest.js'

const TOKEN = 'a'.repeat(43)
const ok = (data) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) })
const err = (status, error) => Promise.resolve({ ok: false, status, json: () => Promise.resolve({ error }) })

beforeEach(() => window.localStorage.clear())

describe('guest repository', () => {
  it('starts a chat through the API and remembers its key and the visitor on this device only', async () => {
    const fetchImpl = vi.fn(() => ok({ token: TOKEN, id: 'g1', reference: 'SUP-2026-000001', subject: 'Hi there', live_key: 'k' }))
    const repo = createGuestRepository({ fetchImpl })
    expect(await repo.start({ name: 'Ada', email: 'ada@x.test', category: 'payments', message: 'Hi there' })).toEqual({ id: 'g1', reference: 'SUP-2026-000001', subject: 'Hi there', live_key: 'k' })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('/api/support-guest')
    expect(JSON.parse(init.body)).toMatchObject({ action: 'start', name: 'Ada', email: 'ada@x.test', website: '' })
    expect(guestChats()[0]).toMatchObject({ token: TOKEN, id: 'g1', status: 'open' })
    expect(guestProfile()).toEqual({ name: 'Ada', email: 'ada@x.test' })
    const listed = await repo.list()
    expect(listed[0]).toMatchObject({ id: 'g1', subject: 'Hi there', live_key: 'k' })
    expect(listed[0].token).toBeUndefined()   // the key never leaves the repository
  })

  it('reads and replies with the stored key, and updates what the list shows', async () => {
    window.localStorage.setItem(GUEST_STORE_KEY, JSON.stringify([{ token: TOKEN, id: 'g1', subject: 'Hi', created_at: 'x' }]))
    const fetchImpl = vi.fn(() => ok({ ticket: { status: 'awaiting_customer', last_activity_at: 'y', live_key: 'k' }, messages: [{ author_kind: 'support' }] }))
    const repo = createGuestRepository({ fetchImpl })
    await repo.conversation('g1')
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ action: 'conversation', token: TOKEN })
    expect((await repo.list())[0]).toMatchObject({ status: 'awaiting_customer', last_author: 'support', last_activity_at: 'y' })
    await repo.reply('g1', 'Thanks')
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({ action: 'reply', token: TOKEN, message: 'Thanks' })
  })

  it('forgets a conversation the server no longer knows, and reports API errors', async () => {
    window.localStorage.setItem(GUEST_STORE_KEY, JSON.stringify([{ token: TOKEN, id: 'g1', subject: 'Hi' }]))
    const repo = createGuestRepository({ fetchImpl: () => err(404, 'Conversation not found.') })
    await expect(repo.conversation('g1')).rejects.toThrow('Conversation not found.')
    expect(guestChats()).toEqual([])
    await expect(createGuestRepository({ fetchImpl: () => err(429, 'Too many requests. Please wait a moment.') }).start({})).rejects.toThrow(/Too many/)
    await expect(repo.reply('nope', 'x')).rejects.toThrow('Conversation not found.')
  })

  it(`keeps at most ${GUEST_KEEP} conversations`, async () => {
    let n = 0
    const repo = createGuestRepository({ fetchImpl: () => ok({ token: TOKEN, id: `g${++n}`, reference: 'r', subject: 's' }) })
    for (let i = 0; i < GUEST_KEEP + 3; i++) await repo.start({ name: 'A', email: 'a@x.test', category: 'c', message: 'm' })
    expect(guestChats()).toHaveLength(GUEST_KEEP)
    expect(guestChats()[0].id).toBe(`g${GUEST_KEEP + 3}`)
  })

  // carehub_20270406
  it('sends files through a one-time upload link from the API, then replies with them', async () => {
    window.localStorage.setItem(GUEST_STORE_KEY, JSON.stringify([{ token: TOKEN, id: 'g1', subject: 'Hi', created_at: 'x' }]))
    const fetchImpl = vi.fn((url, init) => {
      if (url === '/api/support-guest') {
        const body = JSON.parse(init.body)
        if (body.action === 'upload') return ok({ path: 'g1/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg', signed_url: 'https://storage.test/upload/sign/x?token=t' })
        if (body.action === 'file') return ok({ url: 'https://storage.test/sign/x?token=r', name: 'a.jpg', type: 'image/jpeg' })
        return ok({ status: 'awaiting_support', message_id: 'm9' })
      }
      return Promise.resolve({ ok: true, status: 200 })
    })
    const repo = createGuestRepository({ fetchImpl })
    const pic = new File(['jpg'], 'photo.jpg', { type: 'image/jpeg' })
    await repo.reply('g1', '', [pic])
    const calls = fetchImpl.mock.calls
    expect(JSON.parse(calls[0][1].body)).toEqual({ action: 'upload', token: TOKEN, type: 'image/jpeg' })
    expect(calls[1][0]).toBe('https://storage.test/upload/sign/x?token=t')
    expect(calls[1][1]).toMatchObject({ method: 'PUT', body: pic, headers: { 'Content-Type': 'image/jpeg', 'x-upsert': 'false' } })
    expect(JSON.parse(calls[2][1].body)).toEqual({ action: 'reply', token: TOKEN, message: '', files: [{ path: 'g1/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg', name: 'photo.jpg' }] })

    expect(await repo.fileUrl('g1', { id: 'f1' })).toBe('https://storage.test/sign/x?token=r')
    expect(JSON.parse(calls[3][1].body)).toEqual({ action: 'file', token: TOKEN, id: 'f1' })
  })

  it('a failed upload is reported and nothing is sent', async () => {
    window.localStorage.setItem(GUEST_STORE_KEY, JSON.stringify([{ token: TOKEN, id: 'g1', subject: 'Hi', created_at: 'x' }]))
    const fetchImpl = vi.fn((url) => (url === '/api/support-guest' ? ok({ path: 'g1/p.pdf', signed_url: 'https://storage.test/u' }) : Promise.resolve({ ok: false, status: 413 })))
    const repo = createGuestRepository({ fetchImpl })
    await expect(repo.reply('g1', 'x', [new File(['%PDF'], 'big.pdf', { type: 'application/pdf' })])).rejects.toMatchObject({ status: 413 })
    expect(fetchImpl).toHaveBeenCalledTimes(2)   // the slot and the upload; no reply
  })
})
