// An employee's documents, training and formal records, shown to HR (mode 'hr') and to the employee (mode 'self').
// What each person sees is decided by row level security: confidential documents only with HR administration,
// warnings only with HR administration or when shared with the employee. Files are in a private bucket and open
// through a five-minute signed link; nothing here is ever deleted, only archived or withdrawn.
import { useState } from 'react'
import { DataTable, GhostBtn, Inp, Pill, Sel, TealBtn, Textarea, Toggle } from '../../../components/ui'
import { hrRepository, fileProblem, HR_FILE_TYPES } from '../repositories/hrRepository'
import {
  ACTION_KINDS, CONFIDENTIAL_CATEGORIES, DOCUMENT_CATEGORIES, PRAISE_KINDS, SELF_DOCUMENT_CATEGORIES, formatDate, hrErrorMessage, labelOf, reasonProblem,
} from '../services/hrService'
import { FormDialog, Grid, ResourceView, Section, Muted, useResource } from './common'

const TRAINING_KINDS = [['course', 'Course'], ['certification', 'Certification'], ['licence', 'Licence']]
const options = (pairs) => pairs.map(([value, label]) => ({ value, label }))

// Expired, expiring within 30 days, or nothing.
export function expiryPill(date, today) {
  if (!date) return null
  if (date < today) return <Pill label='Expired' type='red' />
  const soon = new Date(`${today}T12:00:00Z`); soon.setUTCDate(soon.getUTCDate() + 30)
  if (date <= soon.toISOString().slice(0, 10)) return <Pill label='Expires soon' type='amber' />
  return null
}

async function openFile(open, doc, onError) {
  try {
    const url = await open(doc)
    const win = window.open(url, '_blank', 'noopener,noreferrer')
    if (!win) window.location.assign(url)
  } catch (e) {
    console.error('[hr] open file failed', e)
    onError(hrErrorMessage(e))
  }
}

export function DocumentsSection({ businessId, employee, mode = 'hr', caps = {}, today, showToast = () => {}, repo = hrRepository }) {
  const docs = useResource(() => repo.documents.list(employee.id), [employee.id, repo])
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({})
  const [archive, setArchive] = useState(null)
  const self = mode === 'self'
  const canAdd = self || caps.employees
  const categories = DOCUMENT_CATEGORIES.filter(([k]) => (self ? SELF_DOCUMENT_CATEGORIES.includes(k) : caps.administer || !CONFIDENTIAL_CATEGORIES.includes(k)))

  const start = () => { setForm({ file: null, category: self ? 'certificate' : 'contract', title: '', expires_on: '', shared: true }); setAdding(true) }
  async function upload() {
    const problem = fileProblem(form.file) || (!form.title?.trim() ? 'Give the document a title' : '')
    if (problem) throw new Error(problem)
    await repo.documents.add({ businessId, employeeId: employee.id, file: form.file, category: form.category, title: form.title, expiresOn: form.expires_on, shared: self ? true : form.shared })
    showToast('Document uploaded')
    docs.reload()
  }

  return (
    <Section title='Documents' description={self ? 'Documents your employer has shared with you, and those you have added. Medical documents you add are seen only by HR administration.' : 'Contracts, identity, certificates and other records. Medical, disciplinary and payroll documents are confidential to HR administration.'}
      actions={canAdd && <TealBtn onClick={start}>Upload document</TealBtn>}>
      <ResourceView resource={docs} loadingText='Loading documents…'>
        {(rows) => (
          <DataTable rows={rows || []} empty={<Muted>No documents yet.</Muted>} columns={[
            { key: 'title', label: 'Document', render: (d) => <span>{d.title} {d.confidential && <Pill label='Confidential' type='purple' />}</span> },
            { key: 'category', label: 'Type', render: (d) => labelOf(DOCUMENT_CATEGORIES, d.category) },
            { key: 'expires_on', label: 'Expires', render: (d) => (d.expires_on ? <span>{formatDate(d.expires_on)} {expiryPill(d.expires_on, today)}</span> : '—') },
            { key: 'uploaded_at', label: 'Added', render: (d) => formatDate(d.uploaded_at) },
            ...(self ? [] : [{ key: 'shared_with_employee', label: 'Employee sees it', render: (d) => (d.shared_with_employee ? 'Yes' : 'No') }]),
          ]}
          actions={(d) => (
            <>
              <GhostBtn onClick={() => openFile(repo.documents.open, d, (m) => showToast(m, { type: 'error' }))} aria-label={`Open ${d.title}`}>Open</GhostBtn>
              {!self && caps.employees && (!d.confidential || caps.administer) && <GhostBtn onClick={() => setArchive(d)} aria-label={`Archive ${d.title}`}>Archive</GhostBtn>}
            </>
          )} />
        )}
      </ResourceView>

      <FormDialog show={adding} title='Upload a document' onClose={() => setAdding(false)} onSubmit={upload} submitLabel='Upload'>
        <div style={{ display: 'grid', gap: 12 }}>
          <div>
            <label htmlFor='hr-doc-file' style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>File (PDF, JPEG, PNG or WebP, up to 10 MB)</label>
            <input id='hr-doc-file' type='file' accept={HR_FILE_TYPES.join(',')} onChange={(e) => setForm((f) => ({ ...f, file: e.target.files?.[0] || null, title: f.title || (e.target.files?.[0]?.name || '').replace(/\.[^.]+$/, '') }))} />
          </div>
          <Grid>
            <Sel label='Type' value={form.category} onChange={(v) => setForm((f) => ({ ...f, category: v }))} options={options(categories)} />
            <Inp label='Title' value={form.title} onChange={(v) => setForm((f) => ({ ...f, title: v }))} />
            <Inp label='Expiry date' type='date' value={form.expires_on} onChange={(v) => setForm((f) => ({ ...f, expires_on: v }))} helperText='For licences, certificates and permits: a reminder is sent before it expires.' />
          </Grid>
          {!self && <Toggle label='Share with the employee' desc='They can open it from My HR.' value={form.shared} onChange={(v) => setForm((f) => ({ ...f, shared: v }))} />}
          {CONFIDENTIAL_CATEGORIES.includes(form.category) && <Muted>This document will be confidential: only HR administration can open it.</Muted>}
        </div>
      </FormDialog>

      <FormDialog show={!!archive} title='Archive this document?' danger submitLabel='Archive' onClose={() => setArchive(null)}
        onSubmit={async () => { await repo.documents.archive(archive.id); showToast('Document archived'); docs.reload() }}>
        <p style={{ margin: 0, fontSize: 13.5 }}>“{archive?.title}” will no longer be listed. The file and its record are kept for the audit trail.</p>
      </FormDialog>
    </Section>
  )
}

export function TrainingSection({ employee, mode = 'hr', caps = {}, today, showToast = () => {}, repo = hrRepository }) {
  const records = useResource(() => repo.training.list(`employee_id=eq.${employee.id}`), [employee.id, repo])
  const [form, setForm] = useState(null)
  const self = mode === 'self'
  const canAdd = self || caps.employees

  async function save() {
    if (!form.title?.trim() || form.title.trim().length < 2) throw new Error('Enter the course or certificate')
    if (form.completed_on && form.expires_on && form.expires_on < form.completed_on) throw new Error('The expiry date is before the completion date')
    await repo.training.add(employee.id, {
      kind: form.kind, title: form.title.trim(), provider: form.provider || null, reference: form.reference || null,
      completed_on: form.completed_on || null, expires_on: form.expires_on || null, notes: form.notes || null, verified: !self && !!form.verified,
    })
    showToast(self ? 'Added. HR will verify it.' : 'Training recorded')
    records.reload()
  }
  async function verify(r) {
    try { await repo.training.update(r.id, { verified: true }); showToast('Verified'); records.reload() } catch (e) { showToast(hrErrorMessage(e), { type: 'error' }) }
  }

  return (
    <Section title='Training and certifications' description={self ? 'Add courses and certificates you complete. HR verifies them.' : 'Courses, certifications and licences, with expiry reminders.'}
      actions={canAdd && <TealBtn onClick={() => setForm({ kind: 'course', title: '', provider: '', reference: '', completed_on: '', expires_on: '', notes: '', verified: true })}>Add training</TealBtn>}>
      <ResourceView resource={records} loadingText='Loading training…'>
        {(rows) => (
          <DataTable rows={rows || []} empty={<Muted>No training recorded yet.</Muted>} columns={[
            { key: 'title', label: 'Training', render: (r) => <span>{r.title}{r.provider ? <Muted> · {r.provider}</Muted> : null}</span> },
            { key: 'kind', label: 'Kind', render: (r) => labelOf(TRAINING_KINDS, r.kind) },
            { key: 'completed_on', label: 'Completed', render: (r) => formatDate(r.completed_on) || '—' },
            { key: 'expires_on', label: 'Expires', render: (r) => (r.expires_on ? <span>{formatDate(r.expires_on)} {expiryPill(r.expires_on, today)}</span> : '—') },
            { key: 'verified', label: 'Verified', render: (r) => <Pill label={r.verified ? 'Verified' : 'Not verified'} type={r.verified ? 'green' : 'amber'} /> },
          ]}
          actions={!self && caps.employees ? (r) => (!r.verified ? <GhostBtn onClick={() => verify(r)} aria-label={`Verify ${r.title}`}>Verify</GhostBtn> : null) : undefined} />
        )}
      </ResourceView>
      <FormDialog show={!!form} title='Add training' onClose={() => setForm(null)} onSubmit={save}>
        {form && (
          <Grid>
            <Sel label='Kind' value={form.kind} onChange={(v) => setForm((f) => ({ ...f, kind: v }))} options={options(TRAINING_KINDS)} />
            <Inp label='Course or certificate' value={form.title} onChange={(v) => setForm((f) => ({ ...f, title: v }))} />
            <Inp label='Provider' value={form.provider} onChange={(v) => setForm((f) => ({ ...f, provider: v }))} />
            <Inp label='Certificate or licence number' value={form.reference} onChange={(v) => setForm((f) => ({ ...f, reference: v }))} />
            <Inp label='Completed on' type='date' value={form.completed_on} onChange={(v) => setForm((f) => ({ ...f, completed_on: v }))} />
            <Inp label='Expires on' type='date' value={form.expires_on} onChange={(v) => setForm((f) => ({ ...f, expires_on: v }))} />
            {!self && <Toggle label='Verified' desc='You have seen the certificate.' value={form.verified} onChange={(v) => setForm((f) => ({ ...f, verified: v }))} />}
          </Grid>
        )}
      </FormDialog>
    </Section>
  )
}

// Recognition and formal HR actions. Recording: recognition by HR administration, performance or the line manager;
// warnings and improvement plans by HR administration only (hr_record_action). The employee may respond.
export function ActionsSection({ employee, mode = 'hr', caps = {}, lineManager = false, showToast = () => {}, repo = hrRepository, today }) {
  const actions = useResource(() => repo.actions.list(`employee_id=eq.${employee.id}`), [employee.id, repo])
  const [form, setForm] = useState(null)
  const [withdraw, setWithdraw] = useState(null)
  const [respond, setRespond] = useState(null)
  const self = mode === 'self'
  const kinds = ACTION_KINDS.filter(([k]) => caps.administer || PRAISE_KINDS.includes(k))
  const canRecord = !self && (caps.administer || caps.performance || lineManager)

  async function record() {
    if (!form.title?.trim() || form.title.trim().length < 3) throw new Error('Give it a title')
    if (!form.details?.trim() || form.details.trim().length < 3) throw new Error('Describe what happened')
    await repo.actions.record(employee.id, form)
    showToast('Recorded')
    actions.reload()
  }

  return (
    <Section title={self ? 'Recognition and HR records' : 'Recognition and formal actions'}
      description={self ? 'Recognition you have received and formal records your employer has shared with you. You can add your response.' : 'Commendations, warnings and improvement plans. Withdrawn records stay in the history.'}
      actions={canRecord && <TealBtn onClick={() => setForm({ kind: kinds[0]?.[0] || 'recognition', title: '', details: '', effective_date: today, expires_on: '', shared: true })}>Record</TealBtn>}>
      <ResourceView resource={actions} loadingText='Loading records…'>
        {(rows) => (
          <DataTable rows={rows || []} empty={<Muted>Nothing recorded.</Muted>} columns={[
            { key: 'kind', label: 'Kind', render: (a) => <Pill label={labelOf(ACTION_KINDS, a.kind)} type={PRAISE_KINDS.includes(a.kind) ? 'green' : 'amber'} /> },
            { key: 'title', label: 'Title', render: (a) => <span>{a.title}<br /><Muted>{a.details}</Muted></span> },
            { key: 'effective_date', label: 'Date', render: (a) => formatDate(a.effective_date) },
            { key: 'status', label: 'Status', render: (a) => (a.status === 'withdrawn' ? <Pill label='Withdrawn' type='gray' /> : a.acknowledged_at ? <Pill label='Acknowledged' type='teal' /> : <Pill label='Active' type='blue' />) },
            { key: 'employee_response', label: 'Response', render: (a) => a.employee_response || '—' },
          ]}
          actions={(a) => (
            <>
              {self && a.status === 'active' && !a.acknowledged_at && <GhostBtn onClick={() => setRespond({ action: a, text: '' })}>Acknowledge</GhostBtn>}
              {!self && caps.administer && a.status === 'active' && <GhostBtn onClick={() => setWithdraw({ action: a, reason: '' })}>Withdraw</GhostBtn>}
            </>
          )} />
        )}
      </ResourceView>

      <FormDialog show={!!form} title='Record recognition or an HR action' onClose={() => setForm(null)} onSubmit={record} wide>
        {form && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Grid>
              <Sel label='Kind' value={form.kind} onChange={(v) => setForm((f) => ({ ...f, kind: v }))} options={options(kinds)} />
              <Inp label='Title' value={form.title} onChange={(v) => setForm((f) => ({ ...f, title: v }))} />
              <Inp label='Effective date' type='date' value={form.effective_date} onChange={(v) => setForm((f) => ({ ...f, effective_date: v }))} />
              {!PRAISE_KINDS.includes(form.kind) && <Inp label='Expires on' type='date' value={form.expires_on} onChange={(v) => setForm((f) => ({ ...f, expires_on: v }))} helperText='When a warning stops counting, if your policy says so.' />}
            </Grid>
            <Textarea label='Details' value={form.details} onChange={(v) => setForm((f) => ({ ...f, details: v }))} rows={4} />
            <Toggle label='Share with the employee' desc='They are notified and can respond.' value={form.shared} onChange={(v) => setForm((f) => ({ ...f, shared: v }))} />
          </div>
        )}
      </FormDialog>

      <FormDialog show={!!withdraw} title='Withdraw this record?' danger submitLabel='Withdraw' onClose={() => setWithdraw(null)}
        onSubmit={async () => {
          const p = reasonProblem(withdraw.reason)
          if (p) throw new Error(p)
          await repo.actions.withdraw(withdraw.action.id, withdraw.reason.trim()); showToast('Withdrawn'); actions.reload()
        }}>
        {withdraw && <Textarea label='Reason' value={withdraw.reason} onChange={(v) => setWithdraw((w) => ({ ...w, reason: v }))} helperText='Kept with the record.' />}
      </FormDialog>

      <FormDialog show={!!respond} title='Acknowledge' submitLabel='Acknowledge' onClose={() => setRespond(null)}
        onSubmit={async () => { await repo.actions.respond(respond.action.id, respond.text.trim() || null); showToast('Thank you. Your response is recorded.'); actions.reload() }}>
        {respond && (
          <>
            <p style={{ marginTop: 0, fontSize: 13.5 }}>{respond.action.title}</p>
            <Textarea label='Your response (optional)' value={respond.text} onChange={(v) => setRespond((r) => ({ ...r, text: v }))} />
          </>
        )}
      </FormDialog>
    </Section>
  )
}
