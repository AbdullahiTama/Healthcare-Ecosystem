const { supabase, fetchMock } = vi.hoisted(() => ({
  supabase: {
    auth: {
      getSession: vi.fn(),
    },
  },
  fetchMock: vi.fn(),
}))

vi.mock('../../config/supabaseClient', () => ({ supabase }))

import { callAdminAuth } from './adminApi'

describe('callAdminAuth', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { access_token: 'signed-supabase-access-token' } },
      error: null,
    })
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends the current Supabase access token only in Authorization', async () => {
    await callAdminAuth('list_staff', {
      token: 'forged-client-token',
      role: 'super_admin',
    })

    const [url, request] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/admin-auth')
    expect(request.headers.Authorization).toBe('Bearer signed-supabase-access-token')
    expect(JSON.parse(request.body)).toEqual({
      action: 'list_staff',
      role: 'super_admin',
    })
  })

  it('does not send a request without a current Supabase session', async () => {
    supabase.auth.getSession.mockResolvedValue({
      data: { session: null },
      error: null,
    })

    await expect(callAdminAuth('verify')).rejects.toThrow(/session has expired/i)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('callAdminAuth errors', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 't' } }, error: null })
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the HTTP status and server code on a refused request', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'Has money history', code: 'has_financial_history' }) })
    await expect(callAdminAuth('delete_user', { userId: 'u' })).rejects.toMatchObject({
      name: 'AdminApiError', status: 409, code: 'has_financial_history', message: 'Has money history',
    })
  })

  it('reports a missing session as a 401', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
    await expect(callAdminAuth('verify')).rejects.toMatchObject({ status: 401 })
  })

  it('reports a network failure without a status', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(callAdminAuth('verify')).rejects.toMatchObject({ status: 0, message: expect.stringMatching(/could not reach/i) })
  })

  it('survives a non-JSON error body', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 502, json: async () => { throw new SyntaxError('bad') } })
    await expect(callAdminAuth('verify')).rejects.toMatchObject({ status: 502, message: 'Request failed (502)' })
  })
})
