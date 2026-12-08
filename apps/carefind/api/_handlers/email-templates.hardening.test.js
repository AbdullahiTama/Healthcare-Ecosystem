// /api/email-templates through the real requireAdminPermission and the shared Supabase fake: permission, ids,
// validation, stale edits, no false success, audit entries, generic database errors, and test sends.
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@supabase/supabase-js', async () => {
  const { harness } = await import('./__tests__/adminAuthHarness.js')
  return { createClient: () => harness.client }
})
const mail = vi.hoisted(() => ({ sendEmail: vi.fn() }))
vi.mock('../_lib/email.js', () => ({ sendEmail: mail.sendEmail }))

import { harness, callAdmin, writesTo, tablesTouched, opArgs, hasOp, ADMIN_ID } from './__tests__/adminAuthHarness.js'
import handler from './email-templates.js'

const ID = 'e0000000-0000-4000-8000-000000000001'
const T0 = '2026-12-01T10:00:00.000Z'
const TPL = { id: ID, name: 'Order shipped', slug: 'order_shipped', subject: 'Your order is on its way', html_body: '<p>Hi {{name}}</p>', variables: [{ name: 'name', example: 'Ada' }], category: 'order', is_active: true, created_at: T0, updated_at: T0 }
const VALID = { name: 'Welcome', slug: 'welcome', subject: 'Welcome to CareFind', html_body: '<p>Hello {{name}}</p>', variables: [{ name: 'name' }], category: 'general' }
const call = (action, body) => callAdmin(handler, action, body)
const auditRows = () => writesTo('admin_audit_log').map((c) => opArgs(c, 'insert')[0][0])

// email_templates scripted by operation: the read returns `row`, an update/delete returns `written`.
function templates({ row = TPL, written, insertError, updateError, insertRow } = {}) {
  harness.tables.email_templates = (ops, terminal) => {
    if (hasOp(ops, 'insert')) return insertError ? { data: null, error: insertError } : { data: insertRow ?? { ...TPL, ...opArgs({ ops }, 'insert')[0][0], id: ID }, error: null }
    if (ops.some(([m]) => m === 'update')) return updateError ? { data: null, error: updateError } : { data: written === undefined ? { ...row, ...opArgs({ ops }, 'update')[0][0] } : written, error: null }
    if (ops.some(([m]) => m === 'delete')) return { data: written === undefined ? [{ id: ID }] : written, error: null }
    return terminal === 'maybeSingle' ? { data: row, error: null } : { data: row ? [row] : [], error: null }
  }
}

beforeEach(() => {
  harness.reset()
  mail.sendEmail.mockReset()
  mail.sendEmail.mockResolvedValue({ success: true, data: { id: 'msg_1' } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('permission', () => {
  it('refuses a role without email_templates before touching templates, whatever the body claims', async () => {
    harness.asRole({ posts: true })
    templates()
    const r = await call('delete', { id: ID, permissions: { email_templates: true }, role: 'super_admin' })
    expect(r.statusCode).toBe(403)
    expect(tablesTouched()).not.toContain('email_templates')
    expect(writesTo('admin_audit_log')).toEqual([])
  })

  it('denies when the permission lookup fails', async () => {
    harness.asRole({ email_templates: true })
    harness.permsThrows = true
    templates()
    const r = await call('list')
    expect(r.statusCode).toBe(500)
    expect(tablesTouched()).not.toContain('email_templates')
  })

  it('allows a role that holds email_templates', async () => {
    harness.asRole({ email_templates: true })
    templates()
    const r = await call('list')
    expect(r.statusCode).toBe(200)
    expect(r.body.data).toEqual([TPL])
  })

  it('refuses an unknown action', async () => {
    const r = await call('drop_all')
    expect(r.statusCode).toBe(400)
  })
})

describe('reading', () => {
  it('reports a failed list as an error with a generic message, never as an empty list', async () => {
    harness.tables.email_templates = { data: null, error: { message: 'relation "email_templates" does not exist' } }
    const r = await call('list')
    expect(r.statusCode).toBe(500)
    expect(r.body.error).not.toMatch(/relation/)
    expect(r.body.data).toBeUndefined()
  })

  it('returns the full template for editing, and 404 for a missing one', async () => {
    templates()
    expect((await call('get', { id: ID })).body.data.html_body).toBe(TPL.html_body)
    templates({ row: null })
    expect((await call('get', { id: ID })).statusCode).toBe(404)
  })

  it('refuses a malformed id before querying', async () => {
    templates()
    for (const action of ['get', 'update', 'delete']) {
      const r = await call(action, { id: "1' or '1'='1", expectedUpdatedAt: T0, name: 'x' })
      expect(r.statusCode).toBe(400)
    }
    expect(tablesTouched()).not.toContain('email_templates')
  })
})

describe('create', () => {
  it('saves only whitelisted fields, sets the creator from the session and audits', async () => {
    templates()
    const r = await call('create', { ...VALID, id: 'f0000000-0000-4000-8000-000000000000', created_by: 'someone-else', created_at: '2000-01-01' })
    expect(r.statusCode).toBe(200)
    const inserted = opArgs(writesTo('email_templates')[0], 'insert')[0][0]
    expect(inserted).toEqual({ ...VALID, is_active: true, created_by: ADMIN_ID })
    expect(r.body.audited).toBe(true)
    expect(auditRows()[0]).toMatchObject({ actor_admin_id: ADMIN_ID, action: 'email_template.create', target_table: 'email_templates', target_id: ID })
    expect(auditRows()[0].after).toMatchObject({ name: 'Welcome', slug: 'welcome', html_body_length: VALID.html_body.length })
  })

  it('refuses invalid input with the field named, and writes nothing', async () => {
    templates()
    const cases = [
      [{ ...VALID, name: '' }, 'name'],
      [{ ...VALID, slug: 'Bad Slug!' }, 'slug'],
      [{ ...VALID, slug: 42 }, 'slug'],
      [{ ...VALID, subject: 'x'.repeat(201) }, 'subject'],
      [{ ...VALID, category: 'phishing' }, 'category'],
      [{ ...VALID, variables: [{ name: 'a', onload: 'x' }] }, 'variables'],
      [{ ...VALID, variables: 'name' }, 'variables'],
    ]
    for (const [input, field] of cases) {
      const r = await call('create', input)
      expect(r.statusCode).toBe(400)
      expect(r.body.field).toBe(field)
    }
    expect(writesTo('email_templates')).toEqual([])
  })

  it('reports a duplicate slug as a conflict, not a database message', async () => {
    templates({ insertError: { code: '23505', message: 'duplicate key value violates unique constraint "email_templates_slug_key"' } })
    const r = await call('create', VALID)
    expect(r.statusCode).toBe(409)
    expect(r.body.code).toBe('duplicate_slug')
    expect(r.body.error).not.toMatch(/constraint/)
    expect(writesTo('admin_audit_log')).toEqual([])
  })
})

describe('update', () => {
  it('requires the version the editor loaded', async () => {
    templates()
    const r = await call('update', { id: ID, name: 'Renamed' })
    expect(r.statusCode).toBe(400)
    expect(writesTo('email_templates')).toEqual([])
  })

  it('refuses a stale edit with the current template and writes nothing', async () => {
    templates({ row: { ...TPL, updated_at: '2026-12-02T09:00:00.000Z', subject: 'Changed by someone else' } })
    const r = await call('update', { id: ID, expectedUpdatedAt: T0, subject: 'Mine' })
    expect(r.statusCode).toBe(409)
    expect(r.body.code).toBe('stale')
    expect(r.body.current.subject).toBe('Changed by someone else')
    expect(writesTo('email_templates')).toEqual([])
  })

  it('writes only the changed fields, guarded by the version, and audits before and after', async () => {
    templates()
    const r = await call('update', { id: ID, expectedUpdatedAt: T0, name: 'Order shipped', subject: 'Shipped!', html_body: '<p>New</p>', created_by: 'x', slug: 'order_shipped' })
    expect(r.statusCode).toBe(200)
    const w = writesTo('email_templates')[0]
    const patch = opArgs(w, 'update')[0][0]
    expect(Object.keys(patch).sort()).toEqual(['html_body', 'subject', 'updated_at'])
    expect(hasOp(w.ops, 'eq', 'id', ID)).toBe(true)
    expect(hasOp(w.ops, 'eq', 'updated_at', T0)).toBe(true)
    const a = auditRows()[0]
    expect(a.action).toBe('email_template.update')
    expect(a.before).toEqual({ subject: TPL.subject, html_body_length: TPL.html_body.length })
    expect(a.after).toEqual({ subject: 'Shipped!', html_body_length: 10 })
  })

  it('accepts the same instant written differently', async () => {
    templates()
    const r = await call('update', { id: ID, expectedUpdatedAt: '2026-12-01T10:00:00+00:00', is_active: false })
    expect(r.statusCode).toBe(200)
  })

  it('reports a write that matched no row as a conflict, not success', async () => {
    templates({ written: null })
    const r = await call('update', { id: ID, expectedUpdatedAt: T0, is_active: false })
    expect(r.statusCode).toBe(409)
    expect(writesTo('admin_audit_log')).toEqual([])
  })

  it('says nothing changed instead of writing', async () => {
    templates()
    const r = await call('update', { id: ID, expectedUpdatedAt: T0, name: TPL.name })
    expect(r.body.unchanged).toBe(true)
    expect(writesTo('email_templates')).toEqual([])
  })

  it('returns 404 for a template that no longer exists', async () => {
    templates({ row: null })
    const r = await call('update', { id: ID, expectedUpdatedAt: T0, name: 'x' })
    expect(r.statusCode).toBe(404)
  })

  it('hides a database error behind a generic message', async () => {
    templates({ updateError: { message: 'permission denied for table email_templates' } })
    const r = await call('update', { id: ID, expectedUpdatedAt: T0, name: 'New name' })
    expect(r.statusCode).toBe(500)
    expect(r.body.error).not.toMatch(/permission denied/)
  })
})

describe('delete', () => {
  it('deletes, audits what was removed, and reports success', async () => {
    templates()
    const r = await call('delete', { id: ID })
    expect(r.statusCode).toBe(200)
    expect(auditRows()[0]).toMatchObject({ action: 'email_template.delete', target_id: ID, before: { name: TPL.name, slug: TPL.slug } })
  })

  it('returns 404, not success, for a template that is already gone', async () => {
    templates({ row: null })
    expect((await call('delete', { id: ID })).statusCode).toBe(404)
    templates({ written: [] })
    expect((await call('delete', { id: ID })).statusCode).toBe(404)
    expect(writesTo('admin_audit_log')).toEqual([])
  })
})

describe('preview and test send', () => {
  it('previews the unsaved draft, not the saved template', async () => {
    templates()
    const r = await call('preview', { id: ID, html_body: '<p>Draft {{name}}</p>', variables: [{ name: 'name', example: 'Bola' }] })
    expect(r.statusCode).toBe(200)
    expect(r.body.html).toContain('Draft')
    expect(r.body.html).toContain('Bola')
    expect(tablesTouched()).not.toContain('email_templates')
  })

  it('refuses a malformed recipient and sends nothing', async () => {
    templates()
    for (const to of ['', 'not-an-email', 'a@b', 'x@y.com, z@w.com']) {
      const r = await call('send_test', { id: ID, to })
      expect(r.statusCode).toBe(400)
    }
    expect(mail.sendEmail).not.toHaveBeenCalled()
  })

  it('sends, marks the subject as a test and records who sent what to whom', async () => {
    templates()
    const r = await call('send_test', { id: ID, to: 'qa@example.com', html_body: '<p>Draft</p>', variables: [], subject: 'Draft subject' })
    expect(r.statusCode).toBe(200)
    expect(r.body.success).toBe(true)
    expect(mail.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'qa@example.com', subject: '[TEST] Draft subject' }))
    expect(auditRows()[0]).toMatchObject({ action: 'email_template.test_send', target_id: ID })
    expect(auditRows()[0].after).toMatchObject({ to: 'qa@example.com', unsaved_draft: true })
  })

  it('reports a failed send as a failure, not a 200', async () => {
    templates()
    mail.sendEmail.mockResolvedValue({ success: false, error: 'RESEND_API_KEY not configured' })
    const r = await call('send_test', { id: ID, to: 'qa@example.com' })
    expect(r.statusCode).toBe(502)
    expect(r.body.success).toBe(false)
    expect(writesTo('admin_audit_log')).toEqual([])
  })

  it('previews a system template with its own sample data only', async () => {
    const { TEMPLATE_META, SAMPLES } = await import('@care-ecosystem/shared-email')
    const key = TEMPLATE_META[0].key
    const r = await call('preview_system', { key, payload: { injected: 'caller value' } })
    expect(r.statusCode).toBe(200)
    expect(r.body.sampleVariables).toEqual({ ...(SAMPLES[key] || {}) })
    expect(r.body.html).not.toContain('caller value')
    expect((await call('preview_system', { key: '__proto__' })).statusCode).toBe(404)
    expect((await call('preview_system', { key: '../etc' })).statusCode).toBe(400)
  })
})
