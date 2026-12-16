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
})
