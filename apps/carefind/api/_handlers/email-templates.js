// /api/email-templates: custom email templates (email_templates) and read-only previews of the system templates in
// @care-ecosystem/shared-email.
//
// Every action requires an active admin whose role includes email_templates (requireAdminPermission resolves the
// caller from the verified session and the central admin_users/role tables; nothing in the request body is trusted).
// Writes take only the fields in EMAIL_TEMPLATE_EDITABLE, validated by the same rules the editor uses. An update must
// say which version it was made against (expectedUpdatedAt) so a stale editor cannot overwrite a newer save. A write or
// test send that changes nothing or finds nothing says so (404/409) instead of reporting success, and every create,
// update, delete and test send is recorded in admin_audit_log. Database errors are logged here and reported to the
// browser as a generic message.
import { createClient } from '@supabase/supabase-js'
import { requireAdminPermission } from '../_lib/adminAuthorization.js'
import {
  EMAIL_TEMPLATE_LIMITS,
  auditSnapshot,
  isEmailAddress,
  validateEmailTemplate,
} from '../../src/modules/admin/lib/emailTemplateRules.js'

let _shared = null
async function shared() {
  if (!_shared) _shared = await import('@care-ecosystem/shared-email')
  return _shared
}

let _sendEmail = null
async function getSendEmail() {
  if (!_sendEmail) {
    const mod = await import('../_lib/email.js')
    _sendEmail = mod.sendEmail
  }
  return _sendEmail
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v)
const SYSTEM_KEY_RE = /^[A-Za-z0-9_-]{1,80}$/
const LIST_COLUMNS = 'id, name, slug, subject, category, is_active, created_at, updated_at'
const sameInstant = (a, b) => {
  const x = Date.parse(a)
  const y = Date.parse(b)
  return Number.isFinite(x) && Number.isFinite(y) && x === y
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(500).json({ error: 'Server misconfigured' })
  }

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const { action } = body

  async function requireAdmin() {
    // An active admin whose role includes Email templates.
    const result = await requireAdminPermission(req, sb, 'email_templates')
    if (result.status) {
      return { error: res.status(result.status).json({ error: result.error }) }
    }
    return { adminId: result.admin.id }
  }

  function dbFailure(what, error) {
    console.error(`[email-templates] ${what} failed:`, error?.message || error)
    return res.status(500).json({ error: `The template could not be ${what}. Try again.` })
  }

  async function audit(adminId, auditAction, targetId, { before = null, after = null } = {}) {
    try {
      const { error } = await sb.from('admin_audit_log').insert({
        actor_admin_id: adminId,
        action: auditAction,
        target_table: 'email_templates',
        target_id: String(targetId),
        before,
        after,
      })
      if (error) {
        console.error(`[email-templates] audit ${auditAction} failed:`, error.message)
        return false
      }
      return true
    } catch (err) {
      console.error(`[email-templates] audit ${auditAction} threw:`, err?.message || err)
      return false
    }
  }

  // The saved template an id or slug names, or a response already sent.
  async function findTemplate(columns) {
    const { id, slug } = body
    if (id !== undefined && id !== null && id !== '') {
      if (!isUuid(id)) return { sent: res.status(400).json({ error: 'A valid template id is required.' }) }
    } else if (slug !== undefined && slug !== null && slug !== '') {
      if (typeof slug !== 'string' || slug.length > EMAIL_TEMPLATE_LIMITS.slug) return { sent: res.status(400).json({ error: 'A valid template slug is required.' }) }
    } else {
      return { none: true }
    }
    let query = sb.from('email_templates').select(columns)
    query = isUuid(id) ? query.eq('id', id) : query.eq('slug', slug)
    const { data, error } = await query.maybeSingle()
    if (error) return { sent: dbFailure('loaded', error) }
    if (!data) return { sent: res.status(404).json({ error: 'Template not found.' }) }
    return { tpl: data }
  }

  async function sendTest(adminId, { to, subject, html, auditAfter }) {
    if (!isEmailAddress(to)) return res.status(400).json({ error: 'Enter a valid email address to send the test to.' })
    const sendEmail = await getSendEmail()
    const result = await sendEmail({ to: to.trim(), subject, html })
    if (!result?.success) {
      console.error('[email-templates] test send failed:', result?.error)
      return res.status(502).json({ success: false, error: `The test email was not sent: ${result?.error || 'the email service did not accept it'}.` })
    }
    const audited = await audit(adminId, 'email_template.test_send', auditAfter.target, { after: { to: to.trim(), subject, ...auditAfter.details } })
    return res.status(200).json({ success: true, audited })
  }

  if (action === 'list_system') {
    const auth = await requireAdmin()
    if (auth.error) return
    const { TEMPLATE_META } = await shared()
    return res.status(200).json({ data: TEMPLATE_META })
  }

  if (action === 'preview_system' || action === 'send_test_system') {
    const auth = await requireAdmin()
    if (auth.error) return
    const { TEMPLATE_REGISTRY, SAMPLES, TEMPLATE_META } = await shared()
    const { key } = body
    if (typeof key !== 'string' || !SYSTEM_KEY_RE.test(key)) return res.status(400).json({ error: 'A system template key is required.' })
    const fn = Object.prototype.hasOwnProperty.call(TEMPLATE_REGISTRY, key) ? TEMPLATE_REGISTRY[key] : null
    if (!fn) return res.status(404).json({ error: `Unknown system template: ${key}` })
    // System templates are previewed with their own sample data only; a caller cannot inject values into them.
    const payload = { ...(SAMPLES[key] || {}) }
    const meta = TEMPLATE_META.find(t => t.key === key)
    let html
    try {
      html = fn(payload)
    } catch (e) {
      console.error(`[email-templates] system template ${key} failed to render:`, e?.message || e)
      return res.status(500).json({ error: 'The system template could not be rendered.' })
    }
    if (action === 'preview_system') return res.status(200).json({ html, sampleVariables: payload, meta })
    return sendTest(auth.adminId, { to: body.to, subject: meta ? `[TEST] ${meta.label}` : `[TEST] ${key}`, html, auditAfter: { target: `system:${key}`, details: { system_template: key } } })
  }

  if (action === 'list') {
    const auth = await requireAdmin()
    if (auth.error) return
    const { data, error } = await sb
      .from('email_templates')
      .select(LIST_COLUMNS)
      .order('updated_at', { ascending: false })
    if (error) return dbFailure('listed', error)
    return res.status(200).json({ data: data || [] })
  }

  if (action === 'get') {
    const auth = await requireAdmin()
    if (auth.error) return
    const found = await findTemplate('*')
    if (found.sent) return
    if (found.none) return res.status(400).json({ error: 'id or slug required' })
    return res.status(200).json({ data: found.tpl })
  }

  if (action === 'create') {
    const auth = await requireAdmin()
    if (auth.error) return
    const v = validateEmailTemplate(body)
    if (!v.ok) return res.status(400).json({ error: v.error, field: v.field })
    const { data, error } = await sb
      .from('email_templates')
      .insert({ ...v.row, is_active: v.row.is_active ?? true, created_by: auth.adminId })
      .select()
      .maybeSingle()
    if (error?.code === '23505') return res.status(409).json({ error: 'A template with this slug already exists. Choose another slug.', field: 'slug', code: 'duplicate_slug' })
    if (error) return dbFailure('created', error)
    if (!data) return dbFailure('created', 'no row returned')
    const audited = await audit(auth.adminId, 'email_template.create', data.id, { after: auditSnapshot(data) })
    return res.status(200).json({ data, audited })
  }

  if (action === 'update') {
    const auth = await requireAdmin()
    if (auth.error) return
    const { id, expectedUpdatedAt } = body
    if (!isUuid(id)) return res.status(400).json({ error: 'A valid template id is required.' })
    if (typeof expectedUpdatedAt !== 'string' || !Number.isFinite(Date.parse(expectedUpdatedAt))) {
      return res.status(400).json({ error: 'expectedUpdatedAt is required: reload the template and try again.' })
    }
    const v = validateEmailTemplate(body, { partial: true })
    if (!v.ok) return res.status(400).json({ error: v.error, field: v.field })

    const { data: current, error: readError } = await sb.from('email_templates').select('*').eq('id', id).maybeSingle()
    if (readError) return dbFailure('loaded', readError)
    if (!current) return res.status(404).json({ error: 'Template not found. It may have been deleted.' })
    if (!sameInstant(current.updated_at, expectedUpdatedAt)) {
      return res.status(409).json({ error: 'This template was changed since you opened it. Load the latest version and make your change again.', code: 'stale', current })
    }

    const changed = Object.fromEntries(Object.entries(v.row).filter(([k, val]) => JSON.stringify(current[k]) !== JSON.stringify(val)))
    if (Object.keys(changed).length === 0) return res.status(200).json({ data: current, unchanged: true })

    const { data, error } = await sb
      .from('email_templates')
      .update({ ...changed, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('updated_at', current.updated_at)
      .select()
      .maybeSingle()
    if (error?.code === '23505') return res.status(409).json({ error: 'A template with this slug already exists. Choose another slug.', field: 'slug', code: 'duplicate_slug' })
    if (error) return dbFailure('saved', error)
    if (!data) return res.status(409).json({ error: 'This template was changed while you were saving. Load the latest version and make your change again.', code: 'stale' })
    const before = auditSnapshot(Object.fromEntries(Object.keys(changed).map((k) => [k, current[k]])))
    const audited = await audit(auth.adminId, 'email_template.update', id, { before, after: auditSnapshot(changed) })
    return res.status(200).json({ data, audited })
  }

  if (action === 'delete') {
    const auth = await requireAdmin()
    if (auth.error) return
    const { id } = body
    if (!isUuid(id)) return res.status(400).json({ error: 'A valid template id is required.' })
    const { data: current, error: readError } = await sb.from('email_templates').select('id, name, slug, subject, category, is_active').eq('id', id).maybeSingle()
    if (readError) return dbFailure('loaded', readError)
    if (!current) return res.status(404).json({ error: 'Template not found. It may already have been deleted.' })
    const { data: gone, error } = await sb.from('email_templates').delete().eq('id', id).select('id')
    if (error) return dbFailure('deleted', error)
    if (!gone?.length) return res.status(404).json({ error: 'Template not found. It may already have been deleted.' })
    const audited = await audit(auth.adminId, 'email_template.delete', id, { before: auditSnapshot(current) })
    return res.status(200).json({ success: true, audited })
  }

  if (action === 'preview' || action === 'send_test') {
    const auth = await requireAdmin()
    if (auth.error) return
    // The editor sends its unsaved draft (html_body, variables, subject): that is what is previewed or sent. A saved
    // template (id or slug) is used only for what the request leaves out.
    const draft = {}
    if (body.html_body !== undefined) draft.html_body = body.html_body
    if (body.variables !== undefined) draft.variables = body.variables
    if (body.subject !== undefined) draft.subject = body.subject
    const v = validateEmailTemplate(draft, { partial: true })
    if (Object.keys(draft).length && !v.ok) return res.status(400).json({ error: v.error, field: v.field })

    let saved = null
    if (draft.html_body === undefined || draft.variables === undefined || (action === 'send_test' && draft.subject === undefined)) {
      const found = await findTemplate('id, html_body, variables, subject')
      if (found.sent) return
      saved = found.tpl || null
    }
    const templateHtml = draft.html_body ?? saved?.html_body
    const varDefs = draft.variables ?? saved?.variables ?? []
    if (!templateHtml) return res.status(400).json({ error: 'No template HTML provided' })

    const { generateSampleVariables, renderEmailTemplate } = await shared()
    const sampleVars = generateSampleVariables(varDefs)
    const rendered = renderEmailTemplate(templateHtml, sampleVars)
    if (action === 'preview') return res.status(200).json({ html: rendered, sampleVariables: sampleVars })

    const subject = (draft.subject ?? saved?.subject ?? 'Test Email').trim()
    const target = saved?.id || (isUuid(body.id) ? body.id : 'draft')
    return sendTest(auth.adminId, { to: body.to, subject: `[TEST] ${subject}`, html: rendered, auditAfter: { target, details: { template_id: isUuid(target) ? target : null, unsaved_draft: draft.html_body !== undefined } } })
  }

  return res.status(400).json({ error: 'Unknown action' })
}
