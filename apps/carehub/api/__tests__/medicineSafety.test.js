import { describe, it, expect, vi, afterEach } from 'vitest'
import { createMedicineSafetyHandler } from '../_handlers/medicine-safety.js'
import { createVigiAccessProvider } from '../_lib/vigiAccess.js'

const call = async ({ flags = {}, env = {}, token = 't', user = { id: 'u' }, method = 'GET', flagError = null } = {}) => {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, status(c) { this.code = c; return this }, json(b) { this.body = b; return this } }
  const clientFor = () => ({ auth: { getUser: async () => ({ data: { user }, error: null }) }, rpc: async () => ({ data: flags, error: flagError }) })
  await createMedicineSafetyHandler({ clientFor, env })({ method, headers: token ? { authorization: `Bearer ${token}` } : {} }, res)
  return res
}
const KEYS = { VIGIACCESS_API_BASE_URL: 'https://example.invalid', VIGIACCESS_API_KEY: 'secret-key' }
afterEach(() => vi.unstubAllGlobals())

describe('/api/medicine-safety', () => {
  it('needs a signed-in user and a GET', async () => {
    expect((await call({ token: '' })).code).toBe(401)
    expect((await call({ user: null })).code).toBe(401)
    expect((await call({ method: 'POST' })).code).toBe(405)
  })
  it('answers with a state only, makes no request out, and never shows the key', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch)
    const on = { vigiaccess_api_enabled: true }
    expect((await call({ env: KEYS })).body).toEqual({ state: 'disabled' })
    expect((await call({ flags: on })).body).toEqual({ state: 'not_configured' })
    expect((await call({ flags: on, env: KEYS })).body).toEqual({ state: 'contract_unavailable' })
    expect((await call({ flags: null, flagError: { code: 'PGRST202' }, env: KEYS })).body).toEqual({ state: 'disabled' })
    expect(fetch).not.toHaveBeenCalled()
  })
  it('a search is refused in every state', async () => {
    for (const o of [{}, { enabled: true, env: {} }, { enabled: true, env: KEYS }]) await expect(createVigiAccessProvider({ env: {}, ...o }).search('x')).rejects.toThrow(/not available/)
  })
})
