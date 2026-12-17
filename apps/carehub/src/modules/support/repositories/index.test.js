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

  // carehub_20270406
  it('uploads files into the conversation\'s folder with the user\'s session, then attaches them; without files the old call is unchanged', async () => {
    const request = vi.fn(async () => ({}))
    const upload = vi.fn(async () => 'ignored')
    const repo = createSupportRepository({ request, upload })
    await repo.reply('11111111-1111-4111-8111-111111111111', 'Plain')
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ p_ticket_id: '11111111-1111-4111-8111-111111111111', p_message: 'Plain' })
    expect(upload).not.toHaveBeenCalled()

    const pic = new File(['png'], 'screen shot.png', { type: 'image/png' })
    await repo.reply('11111111-1111-4111-8111-111111111111', '', [pic])
    const [bucket, path, file, type] = upload.mock.calls[0]
    expect(bucket).toBe('support-files')
    expect(path).toMatch(/^11111111-1111-4111-8111-111111111111\/[0-9a-f-]{36}\.png$/)
    expect(file).toBe(pic)
    expect(type).toBe('image/png')
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ p_ticket_id: '11111111-1111-4111-8111-111111111111', p_message: '', p_files: [{ path, name: 'screen shot.png' }] })

    // a retried send does not upload the same file twice
    await repo.reply('11111111-1111-4111-8111-111111111111', '', [pic])
    expect(upload).toHaveBeenCalledTimes(1)
  })

  it('staff replies and notes carry files; routing settings go through their functions', async () => {
    const request = vi.fn(async () => ({}))
    const upload = vi.fn(async () => 'ignored')
    const repo = createSupportRepository({ request, upload })
    const pdf = new File(['%PDF'], 'invoice.pdf', { type: 'application/pdf' })
    await repo.staffReply('t1', 'See attached', { internal: true, files: [pdf] })
    const body = JSON.parse(request.mock.calls[0][1].body)
    expect(request.mock.calls[0][0]).toBe('rpc/support_staff_reply')
    expect(body).toMatchObject({ p_ticket_id: 't1', p_message: 'See attached', p_internal: true, p_next_status: null })
    expect(body.p_files).toEqual([{ path: expect.stringMatching(/^t1\/[0-9a-f-]{36}\.pdf$/), name: 'invoice.pdf' }])
    await repo.routingInfo()
    await repo.setRouting(false, '3')
    expect(request.mock.calls[1][0]).toBe('rpc/support_routing_info')
    expect(request.mock.calls[2][0]).toBe('rpc/admin_support_set_routing')
    expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({ p_auto_assign: false, p_chats_per_agent: 3 })
  })

  it('opens files through short-lived signed links, cached briefly', async () => {
    const signUrl = vi.fn(async (bucket, path, expires) => `https://s.test/${bucket}/${path}?e=${expires}`)
    const repo = createSupportRepository({ request: vi.fn(), signUrl })
    const a = { id: 'a1', path: 't9/abc.png' }
    expect(await repo.fileUrl(a)).toBe('https://s.test/support-files/t9/abc.png?e=300')
    await repo.fileUrl(a)
    expect(signUrl).toHaveBeenCalledTimes(1)
  })
})
