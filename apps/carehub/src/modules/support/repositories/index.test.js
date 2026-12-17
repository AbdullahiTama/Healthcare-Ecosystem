import { describe, it, expect, vi } from 'vitest'
import { createSupportRepository } from './index.js'

describe('supportRepository', () => {
  it('uses database functions only, never the support tables', async () => {
    const request = vi.fn(async () => ({}))
    const repo = createSupportRepository({ request })
    await repo.create({ category: 'payments', subject: 'Charged twice', message: 'Help' })
    await repo.reply('t1', 'More detail')
    await repo.staffReply('t1', 'Note', { internal: true })
    await repo.inbox({ view: 'unassigned', search: '' })
    await repo.assign('t1', null)
    for (const [path, opts] of request.mock.calls) {
      expect(path.startsWith('rpc/')).toBe(true)
      expect(opts.method).toBe('POST')
    }
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ p_business_id: null, p_category: 'payments', p_subject: 'Charged twice', p_message: 'Help' })
    expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({ p_ticket_id: 't1', p_message: 'Note', p_internal: true, p_next_status: null })
    expect(JSON.parse(request.mock.calls[3][1].body)).toEqual({ p_view: 'unassigned', p_status: null, p_category: null, p_search: null, p_limit: 200 })
    expect(JSON.parse(request.mock.calls[4][1].body)).toEqual({ p_ticket_id: 't1', p_assignee: null })
  })

  it('adds support staff through the authenticated API, never a direct database write', async () => {
    const request = vi.fn()
    const sessionFetch = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, confirmed: false, emailSent: true }) }))
    const repo = createSupportRepository({ request, sessionFetch })
    const result = await repo.inviteStaff({ email: 'new@example.com', role: 'support_agent', displayName: 'Ada' })
    expect(result).toEqual({ ok: true, confirmed: false, emailSent: true })
    expect(request).not.toHaveBeenCalled()
    const [url, opts] = sessionFetch.mock.calls[0]
    expect(url).toBe('/api/support-staff-invite')
    expect(opts.method).toBe('POST')
    expect(JSON.parse(opts.body)).toEqual({ email: 'new@example.com', role: 'support_agent', display_name: 'Ada' })
  })

  it('surfaces the server message when an invitation is refused', async () => {
    const sessionFetch = vi.fn(async () => ({ ok: false, status: 403, json: async () => ({ error: 'Only platform administrators can do this.' }) }))
    const repo = createSupportRepository({ request: vi.fn(), sessionFetch })
    await expect(repo.inviteStaff({ email: 'x@example.com', role: 'support_agent' })).rejects.toMatchObject({ status: 403, message: 'Only platform administrators can do this.' })
  })
})
