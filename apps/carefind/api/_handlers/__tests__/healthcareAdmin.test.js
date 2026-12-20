// Healthcare admin actions (reached through POST /api/admin-auth): identity, permission and validation checks before anything touches the database.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ admin: null, adminStatus: null, decision: { ok: true }, rpc: vi.fn(), insert: vi.fn() }))
vi.mock('../../_lib/requireAdmin.js', () => ({
  requireAdmin: async () => ({ admin: h.admin, status: h.adminStatus, error: h.adminStatus ? 'no' : null }),
}))
vi.mock('../../_lib/adminAuthorization.js', () => ({ authorizeAdminAction: async () => h.decision }))

import handler, { HEALTHCARE_ADMIN_ACTIONS } from '../healthcare-admin.js'
import { ADMIN_ACTIONS } from '../../../src/modules/admin/lib/adminAccess.js'

const ENV = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'srv' }
const res = () => { const r = { statusCode: null, body: null, headersSent: false }; r.status = (c) => { r.statusCode = c; return r }; r.json = (b) => { r.body = b; return r }; return r }
const db = () => ({ rpc: h.rpc, from: () => ({ insert: h.insert }) })
const call = async (body, extra = {}) => { const r = res(); await handler({ method: 'POST', headers: {}, body }, r, { env: ENV, createDb: db, ...extra }); return r }
const ID = '3f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c'
const ID2 = '4f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c'

beforeEach(() => {
  h.admin = { id: 'admin-1', role: 'moderator' }
  h.adminStatus = null
  h.decision = { ok: true }
  h.rpc.mockReset().mockResolvedValue({ data: null, error: null })
  h.insert.mockReset().mockResolvedValue({ error: null })
})

describe('healthcare-admin', () => {
  it('every action is in the shared permission map under healthcare_data', () => {
    for (const a of HEALTHCARE_ADMIN_ACTIONS) expect(ADMIN_ACTIONS[a]?.anyOf).toContain('healthcare_data')
  })
  it('refuses unknown actions and non-POST requests', async () => {
    expect((await call({ action: 'drop_everything' })).statusCode).toBe(400)
    const r = res(); await handler({ method: 'GET', body: {} }, r, { env: ENV, createDb: db }); expect(r.statusCode).toBe(405)
  })
  it('refuses a signed-out caller and a caller without the permission', async () => {
    h.adminStatus = 401
    expect((await call({ action: 'hfr_run_sync' })).statusCode).toBe(401)
    h.adminStatus = null
    h.decision = { ok: false, status: 403, error: 'Your admin role does not allow this action.' }
    const r = await call({ action: 'hfr_run_sync' })
    expect(r.statusCode).toBe(403)
    expect(h.rpc).not.toHaveBeenCalled()
  })
  it('starts a sync as the verified admin, never as the admin named in the body', async () => {
    const sync = vi.fn().mockResolvedValue({ status: 'not_configured', runId: 'r1', reasons: ['HFR_API_KEY is not set on the server.'] })
    const r = await call({ action: 'hfr_run_sync', adminId: 'someone-else' }, { sync })
    expect(r.statusCode).toBe(200)
    expect(r.body.status).toBe('not_configured')
    expect(sync.mock.calls[0][0]).toMatchObject({ trigger: 'admin', adminId: 'admin-1' })
  })
  it('answers 409 when a sync is already running', async () => {
    const sync = vi.fn().mockRejectedValue(Object.assign(new Error('sync_already_running'), { code: 'P0001' }))
    expect((await call({ action: 'hfr_run_sync' }, { sync })).statusCode).toBe(409)
  })
  it('links through the audited database function with the session admin', async () => {
    const r = await call({ action: 'link_registry_business', registryId: ID, businessId: ID2, note: 'Same address' })
    expect(r.statusCode).toBe(200)
    expect(h.rpc).toHaveBeenCalledWith('registry_link_business', { p_registry_id: ID, p_business_id: ID2, p_admin_id: 'admin-1', p_note: 'Same address' })
  })
  it('reports metrics for a clamped period, and "not available yet" before the migration', async () => {
    h.rpc.mockResolvedValueOnce({ data: { connections: { successful_connections: 3 } }, error: null })
    let r = await call({ action: 'get_healthcare_access_metrics', days: 9999 })
    expect(h.rpc).toHaveBeenCalledWith('healthcare_access_metrics', { p_days: 365 })
    expect(r.statusCode).toBe(200)
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } })
    r = await call({ action: 'get_healthcare_access_metrics' })
    expect(r.statusCode).toBe(200)
    expect(r.body).toEqual({ days: 30, metrics: null, unavailable: true })
  })
  it('maps a conflicting link to 409 without leaking database text', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "registry_facilities_business_once"' } })
    const r = await call({ action: 'link_registry_business', registryId: ID, businessId: ID2 })
    expect(r.statusCode).toBe(409)
    expect(r.body.error).not.toMatch(/constraint/)
  })
  it('requires a reason to unlink and real ids everywhere', async () => {
    expect((await call({ action: 'unlink_registry_business', registryId: ID })).statusCode).toBe(400)
    expect((await call({ action: 'link_registry_business', registryId: 'x', businessId: ID2 })).statusCode).toBe(400)
  })
  it('requires evidence for a verification record, and an official source for a network listing', async () => {
    expect((await call({ action: 'record_facility_verification', businessId: ID, kind: 'pharmacy_premises', source: 'PCN' })).statusCode).toBe(400)
    expect((await call({ action: 'record_facility_verification', businessId: ID, kind: 'anything', source: 'PCN', evidenceReference: 'x' })).statusCode).toBe(400)
    expect((await call({ action: 'record_insurance_listing', businessId: ID, schemeId: ID2, source: 'official_list' })).statusCode).toBe(400)
  })
})
