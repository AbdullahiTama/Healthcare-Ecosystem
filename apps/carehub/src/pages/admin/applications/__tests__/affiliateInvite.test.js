import { describe, it, expect, vi } from 'vitest'

vi.mock('../../../../lib/email', () => ({ emailAgentAffiliateInvite: vi.fn() }))
import { inviteToAffiliates, canInviteToAffiliates, INVITED } from '../affiliateInvite.js'

const legacy = { key: 'agent_applications:a1', source: 'agent_applications', id: 'a1', type: 'agent', name: 'Kemi', email: 'kemi@example.com', status: 'pending', reviewable: true }
const unified = { ...legacy, key: 'applications:u1', source: 'applications', id: 'u1' }
const svc = () => ({ reviewAgentApplication: vi.fn(async () => null), reviewApplication: vi.fn(async () => null) })

describe('canInviteToAffiliates', () => {
  it('accepts pending agent applications with an address only', () => {
    expect(canInviteToAffiliates(legacy)).toBe(true)
    expect(canInviteToAffiliates({ ...legacy, status: 'approved' })).toBe(false)
    expect(canInviteToAffiliates({ ...legacy, status: INVITED })).toBe(false)
    expect(canInviteToAffiliates({ ...legacy, email: null })).toBe(false)
    expect(canInviteToAffiliates({ ...legacy, type: 'ecommerce' })).toBe(false)
    expect(canInviteToAffiliates({ ...legacy, reviewable: false })).toBe(false)
    expect(canInviteToAffiliates(null)).toBe(false)
  })
})

describe('inviteToAffiliates', () => {
  it('queues the email first, then closes the legacy application as invited', async () => {
    const service = svc(); const email = vi.fn(async () => ({ success: true }))
    expect(await inviteToAffiliates(legacy, 'met at expo', { service, email })).toEqual({ ok: true })
    expect(email).toHaveBeenCalledWith({ agentName: 'Kemi', agentEmail: 'kemi@example.com' })
    expect(service.reviewAgentApplication).toHaveBeenCalledWith('a1', expect.objectContaining({ status: INVITED, review_notes: 'Invited to the affiliate programme. met at expo' }))
    expect(email.mock.invocationCallOrder[0]).toBeLessThan(service.reviewAgentApplication.mock.invocationCallOrder[0])
    expect(service.reviewApplication).not.toHaveBeenCalled()
  })

  it('updates the unified table for a unified agent application', async () => {
    const service = svc()
    await inviteToAffiliates(unified, '', { service, email: async () => ({ success: true }) })
    expect(service.reviewApplication).toHaveBeenCalledWith('u1', expect.objectContaining({ status: INVITED, review_notes: 'Invited to the affiliate programme.' }))
  })

  it('leaves the application unchanged when the email is refused or throws', async () => {
    const service = svc()
    expect(await inviteToAffiliates(legacy, '', { service, email: async () => ({ success: false, error: 'Forbidden' }) })).toEqual({ ok: false, stage: 'email', error: 'Forbidden' })
    expect((await inviteToAffiliates(legacy, '', { service, email: async () => { throw new Error('offline') } })).stage).toBe('email')
    expect(service.reviewAgentApplication).not.toHaveBeenCalled()
  })

  it('reports a failed status update separately', async () => {
    const service = { reviewAgentApplication: async () => { throw new Error('permission denied') } }
    expect(await inviteToAffiliates(legacy, '', { service, email: async () => ({ success: true }) })).toEqual({ ok: false, stage: 'status', error: 'permission denied' })
  })

  it('refuses ineligible applications without emailing', async () => {
    const email = vi.fn()
    expect((await inviteToAffiliates({ ...legacy, status: 'approved' }, '', { service: svc(), email })).stage).toBe('eligibility')
    expect(email).not.toHaveBeenCalled()
  })
})
