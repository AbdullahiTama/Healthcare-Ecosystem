// Custom email templates (/api/email-templates) and read-only previews of the system templates.
//
// A failed load shows its own error and Retry instead of an empty list. Editing loads the full template first (the
// list carries only its summary) and saves against the version it loaded, so a stale editor cannot overwrite a newer
// save. Previews render in a sandboxed frame: template HTML is written by staff and must never run script in the admin
// console. Validation uses the same rules as the server (lib/emailTemplateRules.js).
import { useState, useEffect, useCallback } from 'react'
import { theme } from '../../../styles/theme'
import { Card, Button, Empty, Input, Select, Modal } from '@care-ecosystem/design-system/components/ui'
import { AdminPageHeader, AdminSection, Notice, QueryError, RefreshButton, timeAgo } from '../ui'
import { EMAIL_TEMPLATE_CATEGORIES as CATEGORIES, isEmailAddress, slugify, validateEmailTemplate } from '../lib/emailTemplateRules.js'
import {
  Mail, Plus, Trash2, Edit3, Eye, Send, ArrowLeft, Loader2,
  ToggleLeft, ToggleRight, Check, AlertCircle,
} from 'lucide-react'
import { ConfirmDialog } from '../../../components/ui'
import { getAdminAuthorizationHeader } from '../adminApi'

const CATEGORY_COLORS = {
  general: { bg: theme.gray100, text: theme.gray600 },
  order: { bg: theme.infoBg, text: theme.info },
  auth: { bg: theme.purpleBg, text: theme.purple },
  notification: { bg: theme.warningBg, text: theme.warning },
  marketing: { bg: theme.successBg, text: theme.success },
}

const EMPTY_FORM = {
  name: '', slug: '', subject: '', html_body: '', category: 'general',
  variables: '[]', is_active: true,
}

async function callEmailTemplates(action, payload = {}) {
  const res = await fetch('/api/email-templates', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...await getAdminAuthorizationHeader(),
    },
    body: JSON.stringify({ action, ...payload }),
  })
  let data = null
  try { data = await res.json() } catch { data = null }
  if (!res.ok) {
    throw Object.assign(new Error(data?.error || `The server could not complete the request (${res.status}).`), { status: res.status, code: data?.code, field: data?.field, current: data?.current })
  }
  return data || {}
}

// A sandbox with no permissions: no script, no forms, no same-origin access to the admin console.
const PREVIEW_SANDBOX = ''
const FORM_GRID = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: theme.space[5] }

export default function EmailTemplatesTab({ showToast }) {
  const [templates, setTemplates] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [systemError, setSystemError] = useState(null)
  const [opening, setOpening] = useState(null)
  const [fieldError, setFieldError] = useState(null)
  const [conflict, setConflict] = useState(null)
  const [editing, setEditing] = useState(null)
  const [form, setForm] = useState({ ...EMPTY_FORM })
  const [saving, setSaving] = useState(false)
  const [previewHtml, setPreviewHtml] = useState(null)
  const [previewVars, setPreviewVars] = useState(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [testEmailModal, setTestEmailModal] = useState(false)
  const [testEmail, setTestEmail] = useState('')
  const [testSending, setTestSending] = useState(false)
  const [deleteConfirm, setDeleteConfirm] = useState(null)
  const [jsonError, setJsonError] = useState('')
  const [slugManual, setSlugManual] = useState(false)
  const [systemTemplates, setSystemTemplates] = useState([])
  const [systemLoading, setSystemLoading] = useState(true)
  const [systemPreviewHtml, setSystemPreviewHtml] = useState(null)
  const [systemPreviewVars, setSystemPreviewVars] = useState(null)
  const [systemPreviewKey, setSystemPreviewKey] = useState(null)
  const [systemTestModal, setSystemTestModal] = useState(false)
  const [systemTestEmail, setSystemTestEmail] = useState('')
  const [systemTestSending, setSystemTestSending] = useState(false)
  const [systemTestKey, setSystemTestKey] = useState(null)

  const loadTemplates = useCallback(async () => {
    setLoadError(null)
    try {
      const { data } = await callEmailTemplates('list')
      setTemplates(data || [])
    } catch (err) {
      console.error('[admin] email templates failed to load:', err)
      setLoadError(err)
    } finally {
      setLoading(false)
    }
  }, [])

  const loadSystemTemplates = useCallback(async () => {
    setSystemError(null)
    try {
      const { data } = await callEmailTemplates('list_system')
      setSystemTemplates(data || [])
    } catch (err) {
      console.error('[admin] system email templates failed to load:', err)
      setSystemError(err)
    } finally {
      setSystemLoading(false)
    }
  }, [])

  useEffect(() => { loadTemplates() }, [loadTemplates])
  useEffect(() => { loadSystemTemplates() }, [loadSystemTemplates])

  const [refreshing, setRefreshing] = useState(false)
  async function refreshAll() {
    setRefreshing(true)
    try { await Promise.all([loadTemplates(), loadSystemTemplates()]) } finally { setRefreshing(false) }
  }

  function startCreate() {
    setEditing({ isNew: true })
    setForm({ ...EMPTY_FORM })
    setSlugManual(false)
    setJsonError('')
    setFieldError(null)
    setConflict(null)
  }

  function fillForm(tpl) {
    setEditing(tpl)
    setFieldError(null)
    setConflict(null)
    setForm({
      name: tpl.name || '',
      slug: tpl.slug || '',
      subject: tpl.subject || '',
      html_body: tpl.html_body || '',
      category: tpl.category || 'general',
      variables: JSON.stringify(tpl.variables || [], null, 2),
      is_active: tpl.is_active ?? true,
    })
    setSlugManual(true)
    setJsonError('')
  }

  // The list holds only a summary, so the full template (body, variables, version) is loaded before editing.
  async function startEdit(tpl) {
    setOpening(tpl.id)
    try {
      const { data } = await callEmailTemplates('get', { id: tpl.id })
      fillForm(data)
    } catch (err) {
      showToast(`The template could not be opened: ${err.message}`, { type: 'error' })
      if (err.status === 404) loadTemplates()
    } finally {
      setOpening(null)
    }
  }

  async function loadLatest() {
    if (!editing?.id) return
    await startEdit(editing)
  }

  function cancelEdit() {
    setEditing(null)
    setForm({ ...EMPTY_FORM })
    setJsonError('')
    setFieldError(null)
    setConflict(null)
  }

  function updateField(field, value) {
    setForm(prev => {
      const next = { ...prev, [field]: value }
      if (field === 'name' && !slugManual) {
        next.slug = slugify(value)
      }
      return next
    })
  }

  async function saveTemplate() {
    let parsedVars = []
    try {
      parsedVars = JSON.parse(form.variables || '[]')
    } catch (err) {
      setJsonError(`Variables are not valid JSON: ${err.message}`)
      return
    }
    const fields = {
      name: form.name,
      slug: form.slug,
      subject: form.subject,
      html_body: form.html_body,
      variables: parsedVars,
      category: form.category,
      ...(editing?.isNew ? {} : { is_active: form.is_active }),
    }
    const v = validateEmailTemplate(fields)
    if (!v.ok) {
      if (v.field === 'variables') setJsonError(v.error)
      else setFieldError({ field: v.field, message: v.error })
      return
    }
    setFieldError(null)
    setConflict(null)
    setSaving(true)
    try {
      if (editing?.isNew) {
        await callEmailTemplates('create', v.row)
        showToast('Template created', { type: 'success' })
      } else {
        const res = await callEmailTemplates('update', { id: editing.id, expectedUpdatedAt: editing.updated_at, ...v.row })
        showToast(res.unchanged ? 'No changes to save' : 'Template saved', { type: res.unchanged ? 'info' : 'success' })
      }
      cancelEdit()
      loadTemplates()
    } catch (err) {
      if (err.status === 409 && err.code === 'stale') setConflict(err.message)
      else if (err.field && err.field !== 'variables') setFieldError({ field: err.field, message: err.message })
      else if (err.field === 'variables') setJsonError(err.message)
      else showToast(`The template was not saved: ${err.message}`, { type: 'error' })
    } finally {
      setSaving(false)
    }
  }

  const [toggling, setToggling] = useState(null)
  async function toggleActive(tpl) {
    setToggling(tpl.id)
    try {
      await callEmailTemplates('update', { id: tpl.id, expectedUpdatedAt: tpl.updated_at, is_active: !tpl.is_active })
      showToast(tpl.is_active ? 'Template turned off' : 'Template turned on', { type: 'success' })
    } catch (err) {
      showToast(err.status === 409 ? 'This template was changed by someone else. The list has been refreshed; try again.' : `The template was not changed: ${err.message}`, { type: 'error' })
    } finally {
      setToggling(null)
      loadTemplates()
    }
  }

  function requestDelete(tpl) {
    setDeleteConfirm(tpl)
  }

  async function confirmDelete() {
    if (!deleteConfirm) return
    try {
      await callEmailTemplates('delete', { id: deleteConfirm.id })
      showToast('Template deleted', { type: 'success' })
    } catch (err) {
      showToast(`The template was not deleted: ${err.message}`, { type: 'error' })
    } finally {
      setDeleteConfirm(null)
      loadTemplates()
    }
  }

  async function showPreview() {
    setPreviewLoading(true)
    try {
      let parsedVars = []
      try { parsedVars = JSON.parse(form.variables || '[]') } catch { parsedVars = [] }
      const payload = { html_body: form.html_body, variables: parsedVars }
      const { html, sampleVariables } = await callEmailTemplates('preview', payload)
      setPreviewHtml(html)
      setPreviewVars(sampleVariables)
    } catch (err) {
      showToast(`Preview failed: ${err.message}`, { type: 'error' })
    } finally {
      setPreviewLoading(false)
    }
  }

  function openTestModal() {
    setTestEmail('')
    setTestEmailModal(true)
  }

  async function sendTest() {
    if (!isEmailAddress(testEmail)) {
      showToast('Enter a valid email address.', { type: 'warning' })
      return
    }
    setTestSending(true)
    try {
      let parsedVars = []
      try { parsedVars = JSON.parse(form.variables || '[]') } catch { parsedVars = [] }
      const payload = { html_body: form.html_body, variables: parsedVars, subject: form.subject.trim() || 'Test Email', to: testEmail.trim(), ...(editing?.isNew ? {} : { id: editing.id }) }
      const result = await callEmailTemplates('send_test', payload)
      if (result.success) {
        showToast(`Test email sent to ${testEmail}`, { type: 'success' })
        setTestEmailModal(false)
      } else {
        showToast(`Send failed: ${result.error}`, { type: 'error' })
      }
    } catch (err) {
      showToast(`Send failed: ${err.message}`, { type: 'error' })
    } finally {
      setTestSending(false)
    }
  }

  async function previewSystem(key) {
    setSystemPreviewKey(key)
    try {
      const { html, sampleVariables } = await callEmailTemplates('preview_system', { key })
      setSystemPreviewHtml(html)
      setSystemPreviewVars(sampleVariables)
    } catch (err) {
      showToast(`Preview failed: ${err.message}`, { type: 'error' })
    }
  }

  function openSystemTest(key) {
    setSystemTestKey(key)
    setSystemTestEmail('')
    setSystemTestModal(true)
  }

  async function sendSystemTest() {
    if (!systemTestKey) return
    if (!isEmailAddress(systemTestEmail)) {
      showToast('Enter a valid email address.', { type: 'warning' })
      return
    }
    setSystemTestSending(true)
    try {
      const result = await callEmailTemplates('send_test_system', { key: systemTestKey, to: systemTestEmail.trim() })
      if (result.success) {
        showToast(`Test email sent to ${systemTestEmail}`, { type: 'success' })
        setSystemTestModal(false)
      } else {
        showToast(`Send failed: ${result.error}`, { type: 'error' })
      }
    } catch (err) {
      showToast(`Send failed: ${err.message}`, { type: 'error' })
    } finally {
      setSystemTestSending(false)
    }
  }

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: 60 }}>
        <Loader2 size={24} style={{ animation: 'spin 1s linear infinite', color: theme.tealDeep }} />
      </div>
    )
  }

  if (editing) {
    return (
      <div>
        <button
          onClick={cancelEdit}
          style={{
            display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none',
            cursor: 'pointer', color: theme.tealDeep, fontWeight: 700, fontSize: theme.type.bodySm.size,
            padding: '0 0 12px 0',
          }}
        >
          <ArrowLeft size={16} /> Back to templates
        </button>

        <AdminPageHeader
          title={editing.isNew ? 'New Template' : 'Edit Template'}
          subtitle={editing.isNew ? 'Create a new email template' : `Editing: ${editing.name}`}
        >
          <Button variant="ghost" size="sm" leftIcon={<Eye size={14} />} onClick={showPreview} disabled={previewLoading || !form.html_body.trim()}>
            {previewLoading ? 'Rendering...' : 'Preview'}
          </Button>
          <Button variant="ghost" size="sm" leftIcon={<Send size={14} />} onClick={openTestModal} disabled={!form.html_body.trim()}>
            Send Test
          </Button>
        </AdminPageHeader>

        {conflict && (
          <Notice tone="warning" title="Someone else saved this template" action={<Button variant="secondary" size="sm" onClick={loadLatest}>Load the latest version</Button>} style={{ marginBottom: theme.space[4] }}>
            {conflict} Loading the latest version replaces your unsaved changes.
          </Notice>
        )}

        <AdminSection title="Template Details">
          <div style={{ display: 'flex', flexDirection: 'column', gap: theme.space[5] }}>
            <div style={FORM_GRID}>
              <Input label="Template Name" value={form.name} onChange={v => updateField('name', v)} placeholder="e.g. Order Confirmation" error={fieldError?.field === 'name' ? fieldError.message : undefined} />
              <Input
                label="Slug"
                value={form.slug}
                onChange={v => { setSlugManual(true); updateField('slug', v) }}
                placeholder="e.g. order_confirmation"
                helperText="Unique identifier, created automatically from the name."
                error={fieldError?.field === 'slug' ? fieldError.message : undefined}
              />
            </div>
            <div style={FORM_GRID}>
              <Input label="Subject Line" value={form.subject} onChange={v => updateField('subject', v)} placeholder="e.g. Your order #{{order_ref}} is confirmed" error={fieldError?.field === 'subject' ? fieldError.message : undefined} />
              <Select label="Category" value={form.category} onChange={v => updateField('category', v)} options={CATEGORIES} error={fieldError?.field === 'category' ? fieldError.message : undefined} />
            </div>
          </div>
        </AdminSection>

        <AdminSection title="HTML Body" subtitle="Use {{variable_name}} for substitution, {{{raw_html}}} for unescaped content">
          <div style={{ position: 'relative' }}>
            <textarea
              aria-label="HTML body"
              aria-invalid={fieldError?.field === 'html_body' || undefined}
              aria-describedby={fieldError?.field === 'html_body' ? 'tpl-html-error' : undefined}
              value={form.html_body}
              onChange={e => updateField('html_body', e.target.value)}
              placeholder="<div style='font-family: sans-serif;'>\n  <h1>Hello {{name}}</h1>\n  <p>Your order {{order_ref}} is confirmed.</p>\n</div>"
              style={{
                width: '100%', minHeight: 320, padding: 14, fontSize: 12.5, lineHeight: 1.6,
                fontFamily: theme.fontMono, border: `1px solid ${theme.border}`, borderRadius: theme.radius.md,
                background: theme.bg, color: theme.textDark, resize: 'vertical', boxSizing: 'border-box',
                outline: 'none',
              }}
              spellCheck={false}
            />
            {fieldError?.field === 'html_body' && (
              <div id="tpl-html-error" role="alert" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, color: theme.danger, fontSize: theme.type.bodySm.size }}>
                <AlertCircle size={14} aria-hidden="true" /> {fieldError.message}
              </div>
            )}
          </div>
        </AdminSection>

        <AdminSection title="Variables" subtitle="JSON array of {name, description, example} objects">
          <textarea
            aria-label="Variables (JSON)"
            aria-invalid={Boolean(jsonError) || undefined}
            aria-describedby={jsonError ? 'tpl-vars-error' : undefined}
            value={form.variables}
            onChange={e => { updateField('variables', e.target.value); setJsonError('') }}
            placeholder={'[\n  { "name": "order_ref", "description": "Order reference number", "example": "CF-2026-001" },\n  { "name": "customer_name", "description": "Customer full name", "example": "John Doe" }\n]'}
            style={{
              width: '100%', minHeight: 160, padding: 14, fontSize: 12.5, lineHeight: 1.6,
              fontFamily: theme.fontMono, border: `1px solid ${jsonError ? theme.danger : theme.border}`,
              borderRadius: theme.radius.md, background: theme.bg, color: theme.textDark,
              resize: 'vertical', boxSizing: 'border-box', outline: 'none',
            }}
            spellCheck={false}
          />
          {jsonError && (
            <div id="tpl-vars-error" role="alert" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, color: theme.danger, fontSize: theme.type.bodySm.size }}>
              <AlertCircle size={14} aria-hidden="true" /> {jsonError}
            </div>
          )}
        </AdminSection>

        {!editing.isNew && (
          <AdminSection title="Status">
            <button
              type="button"
              aria-pressed={form.is_active}
              onClick={() => updateField('is_active', !form.is_active)}
              style={{
                display: 'flex', alignItems: 'center', gap: 10, background: 'none', border: 'none',
                cursor: 'pointer', padding: 0,
              }}
            >
              {form.is_active
                ? <ToggleRight size={28} color={theme.success} />
                : <ToggleLeft size={28} color={theme.gray400} />
              }
              <span style={{
                fontSize: theme.type.body.size, fontWeight: 700,
                color: form.is_active ? theme.success : theme.gray500,
              }}>
                {form.is_active ? 'Active' : 'Inactive'}
              </span>
            </button>
          </AdminSection>
        )}

        <div style={{ display: 'flex', gap: theme.space[4], justifyContent: 'flex-end', paddingTop: theme.space[4] }}>
          <Button variant="ghost" size="md" onClick={cancelEdit}>Cancel</Button>
          <Button variant="primary" size="md" onClick={saveTemplate} loading={saving} leftIcon={saving ? <Loader2 size={16} /> : <Check size={16} />}>
            {editing.isNew ? 'Create Template' : 'Save Changes'}
          </Button>
        </div>

        <Modal show={!!previewHtml} onClose={() => setPreviewHtml(null)} title="Email Preview" size="lg">
          {previewVars && (
            <div style={{
              background: theme.gray100, borderRadius: theme.radius.sm, padding: theme.space[4],
              marginBottom: theme.space[4], fontSize: theme.type.bodySm.size, color: theme.textMid,
            }}>
              <strong>Sample variables used:</strong> {JSON.stringify(previewVars)}
            </div>
          )}
          <div style={{ border: `1px solid ${theme.border}`, borderRadius: theme.radius.md, overflow: 'hidden' }}>
            <iframe
              sandbox={PREVIEW_SANDBOX}
              srcDoc={previewHtml || ''}
              title="Email preview"
              style={{ width: '100%', height: 500, border: 'none' }}
            />
          </div>
        </Modal>

        <Modal show={testEmailModal} onClose={() => setTestEmailModal(false)} title="Send Test Email">
          <div style={{ display: 'flex', flexDirection: 'column', gap: theme.space[4] }}>
            <Input label="Recipient Email" value={testEmail} onChange={setTestEmail} placeholder="admin@example.com" type="email" />
            <p style={{ margin: 0, fontSize: theme.type.bodySm.size, color: theme.textLight }}>
              The template will be rendered with sample variable values.
            </p>
            <Button variant="primary" size="md" fullWidth onClick={sendTest} loading={testSending} leftIcon={testSending ? <Loader2 size={16} /> : <Send size={16} />}>
              Send Test Email
            </Button>
          </div>
        </Modal>
      </div>
    )
  }

  return (
    <div>
      <AdminPageHeader
        title="Email Templates"
        subtitle={loadError ? 'Custom templates are unavailable right now' : `${templates.length} custom template${templates.length !== 1 ? 's' : ''}`}
      >
        <RefreshButton busy={refreshing} onClick={refreshAll} />
        <Button variant="primary" size="md" leftIcon={<Plus size={16} />} onClick={startCreate}>
          New Template
        </Button>
      </AdminPageHeader>

      {systemError && (
        <AdminSection title="System Templates">
          <QueryError error={systemError} onRetry={loadSystemTemplates} prefix="System templates could not be loaded." />
        </AdminSection>
      )}

      {systemTemplates.length > 0 && (
        <AdminSection>
          <div style={{ display: 'flex', alignItems: 'center', gap: theme.space[3], marginBottom: theme.space[4] }}>
            <span style={{ fontWeight: 800, fontSize: theme.type.body.size, color: theme.textDark }}>System Templates</span>
            <span style={{
              fontSize: theme.type.micro.size, fontWeight: 700, padding: '2px 8px',
              borderRadius: theme.radius.full, background: theme.gray100, color: theme.gray500,
            }}>View only</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: theme.space[3] }}>
            {systemTemplates.map(tpl => {
              const isPreviewing = systemPreviewKey === tpl.key
              return (
                <Card key={tpl.key} style={{ padding: theme.space[5] }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: theme.space[4], flexWrap: 'wrap' }}>
                    <div style={{
                      width: 40, height: 40, borderRadius: theme.radius.md, flexShrink: 0,
                      background: theme.tealMist, display: 'flex', alignItems: 'center', justifyContent: 'center',
                    }}>
                      <Mail size={18} color={theme.tealDeep} />
                    </div>
                    <div style={{ flex: '1 1 180px', minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: theme.space[3], marginBottom: 2, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 800, fontSize: theme.type.body.size, color: theme.textDark }}>
                          {tpl.label}
                        </span>
                        <span style={{
                          fontSize: theme.type.micro.size, fontWeight: 700, padding: '2px 8px',
                          borderRadius: theme.radius.full, background: theme.gray100, color: theme.gray500,
                        }}>
                          {tpl.category}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: theme.space[3] }}>
                        <span style={{
                          fontSize: theme.type.caption.size, color: theme.textLight,
                          fontFamily: theme.fontMono,
                        }}>
                          {tpl.key}
                        </span>
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: theme.space[2], flexWrap: 'wrap', marginLeft: 'auto' }}>
                      <Button variant="ghost" size="sm" onClick={() => isPreviewing ? null : previewSystem(tpl.key)} leftIcon={<Eye size={14} />}>
                        Preview
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => openSystemTest(tpl.key)} leftIcon={<Send size={14} />}>
                        Test
                      </Button>
                    </div>
                  </div>
                </Card>
              )
            })}
          </div>
        </AdminSection>
      )}

      {systemLoading ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 60 }}>
          <Loader2 size={24} style={{ animation: 'spin 1s linear infinite', color: theme.tealDeep }} />
        </div>
      ) : null}

      {loadError ? (
        <AdminSection title="Custom Templates">
          <QueryError error={loadError} onRetry={loadTemplates} prefix="Custom templates could not be loaded." />
        </AdminSection>
      ) : templates.length === 0 ? (
        <AdminSection>
          <Empty
            icon={<Mail size={40} strokeWidth={1.5} />}
            message="No email templates yet"
            cause="none"
          />
          <div style={{ textAlign: 'center', marginTop: theme.space[6] }}>
            <Button variant="primary" size="md" leftIcon={<Plus size={16} />} onClick={startCreate}>
              Create your first template
            </Button>
          </div>
        </AdminSection>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: theme.space[3] }}>
          {templates.map(tpl => {
            const catColor = CATEGORY_COLORS[tpl.category] || CATEGORY_COLORS.general
            return (
              <Card key={tpl.id} style={{ padding: theme.space[5] }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: theme.space[4], flexWrap: 'wrap' }}>
                  <div style={{
                    width: 40, height: 40, borderRadius: theme.radius.md, flexShrink: 0,
                    background: theme.tealMist, display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}>
                    <Mail size={18} color={theme.tealDeep} />
                  </div>
                  <div style={{ flex: '1 1 180px', minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: theme.space[3], marginBottom: 2, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 800, fontSize: theme.type.body.size, color: theme.textDark }}>
                        {tpl.name}
                      </span>
                      <span style={{
                        fontSize: theme.type.micro.size, fontWeight: 700, padding: '2px 8px',
                        borderRadius: theme.radius.full, background: catColor.bg, color: catColor.text,
                        textTransform: 'uppercase', letterSpacing: '0.03em',
                      }}>
                        {tpl.category}
                      </span>
                      <span style={{
                        fontSize: theme.type.micro.size, fontWeight: 700, padding: '2px 8px',
                        borderRadius: theme.radius.full,
                        background: tpl.is_active ? theme.successBg : theme.gray100,
                        color: tpl.is_active ? theme.success : theme.gray500,
                      }}>
                        {tpl.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: theme.space[3] }}>
                      <span style={{
                        fontSize: theme.type.caption.size, color: theme.textLight,
                        fontFamily: theme.fontMono,
                      }}>
                        {tpl.slug}
                      </span>
                      <span style={{ fontSize: theme.type.caption.size, color: theme.textMuted }}>
                        Updated {timeAgo(tpl.updated_at)}
                      </span>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: theme.space[2], flexWrap: 'wrap', marginLeft: 'auto' }}>
                    <Button variant="ghost" size="sm" onClick={() => toggleActive(tpl)} disabled={toggling === tpl.id} title={tpl.is_active ? 'Turn off' : 'Turn on'} aria-label={`${tpl.is_active ? 'Turn off' : 'Turn on'} template ${tpl.name}`}>
                      {tpl.is_active
                        ? <ToggleRight size={18} color={theme.success} />
                        : <ToggleLeft size={18} color={theme.gray400} />
                      }
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => startEdit(tpl)} disabled={opening === tpl.id} leftIcon={<Edit3 size={14} />} aria-label={`Edit template ${tpl.name}`}>
                      {opening === tpl.id ? 'Opening…' : 'Edit'}
                    </Button>
                    <Button variant="danger" size="sm" onClick={() => requestDelete(tpl)} leftIcon={<Trash2 size={14} />} aria-label={`Delete template ${tpl.name}`}>
                      Delete
                    </Button>
                  </div>
                </div>
              </Card>
            )
          })}
        </div>
      )}

      {systemPreviewHtml && (
        <Modal show={!!systemPreviewHtml} onClose={() => { setSystemPreviewHtml(null); setSystemPreviewKey(null) }} title={`Preview: ${systemPreviewKey}`} size="lg">
          {systemPreviewVars && (
            <div style={{
              background: theme.gray100, borderRadius: theme.radius.sm, padding: theme.space[4],
              marginBottom: theme.space[4], fontSize: theme.type.bodySm.size, color: theme.textMid,
            }}>
              <strong>Sample variables used:</strong> {JSON.stringify(systemPreviewVars)}
            </div>
          )}
          <div style={{ border: `1px solid ${theme.border}`, borderRadius: theme.radius.md, overflow: 'hidden' }}>
            <iframe
              sandbox={PREVIEW_SANDBOX}
              srcDoc={systemPreviewHtml || ''}
              title="System template preview"
              style={{ width: '100%', height: 500, border: 'none' }}
            />
          </div>
        </Modal>
      )}

      <Modal show={systemTestModal} onClose={() => setSystemTestModal(false)} title="Send Test Email (System Template)">
        <div style={{ display: 'flex', flexDirection: 'column', gap: theme.space[4] }}>
          <Input label="Recipient Email" value={systemTestEmail} onChange={setSystemTestEmail} placeholder="admin@example.com" type="email" />
          <p style={{ margin: 0, fontSize: theme.type.bodySm.size, color: theme.textLight }}>
            The system template will be rendered with sample variable values.
          </p>
          <Button variant="primary" size="md" fullWidth onClick={sendSystemTest} loading={systemTestSending} leftIcon={systemTestSending ? <Loader2 size={16} /> : <Send size={16} />}>
            Send Test Email
          </Button>
        </div>
      </Modal>

      <ConfirmDialog
        show={!!deleteConfirm}
        onClose={() => setDeleteConfirm(null)}
        onConfirm={confirmDelete}
        title="Delete this email template?"
        consequence={`This permanently removes the "${deleteConfirm?.name}" template. Emails using this template will fall back to hardcoded defaults. This cannot be undone.`}
        confirmLabel="Delete Template"
      />
    </div>
  )
}
