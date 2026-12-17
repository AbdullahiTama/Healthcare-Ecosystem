// Recruitment: vacancies, applicants and their pipeline. Readable only with canManageRecruitment (row level security);
// CVs are in the private hr-documents bucket under <business>/recruitment/ and open through a short signed link.
// Stage moves and notes go through hr_move_applicant / hr_add_applicant_note so the history is kept; hiring
// (hr_hire_applicant) also needs canManageEmployees and creates the employee record in onboarding.
import { useState } from 'react'
import { DataTable, GhostBtn, Inp, Modal, Pill, Sel, TealBtn, Textarea } from '../../../components/ui'
import { hrRepository, HR_FILE_TYPES } from '../repositories/hrRepository'
import { APPLICANT_STAGES, EMPLOYMENT_TYPES, VACANCY_STATUS, formatDate, hrErrorMessage, labelOf } from '../services/hrService'
import { Details, FormDialog, FormError, Grid, Muted, ResourceView, Section, useResource } from './common'
import { useDirectory } from './useDirectory'

const pairs = (list) => list.map(([value, label]) => ({ value, label }))
const SOURCES = [['referral', 'Referral'], ['walk_in', 'Walk-in'], ['website', 'Website'], ['job_board', 'Job board'], ['agency', 'Agency'], ['internal', 'Internal'], ['other', 'Other']]
const STAGE_TYPE = { applied: 'gray', screening: 'blue', interview: 'purple', offer: 'amber', hired: 'green', rejected: 'red', withdrawn: 'gray' }
const MOVABLE = APPLICANT_STAGES.filter(([k]) => k !== 'hired')
const newKey = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}`)

export default function RecruitmentPanel({ businessId, caps, showToast, today, repo = hrRepository }) {
  const dir = useDirectory(businessId, repo)
  const vacancies = useResource(() => repo.recruitment.vacancies(businessId), [businessId, repo])
  const [vacancyForm, setVacancyForm] = useState(null)
  const [selected, setSelected] = useState(null)

  async function saveVacancy() {
    const f = vacancyForm
    if (!f.title?.trim() || f.title.trim().length < 2) throw new Error('Enter the job title')
    const openings = Number(f.openings)
    if (!Number.isInteger(openings) || openings < 1) throw new Error('Openings must be a whole number of at least 1')
    const body = { title: f.title.trim(), department_id: f.department_id || null, employment_type: f.employment_type || 'full_time', location: f.location || null, openings,
      description: f.description || null, requirements: f.requirements || null, status: f.status || 'draft', closing_date: f.closing_date || null }
    await repo.recruitment.saveVacancy(businessId, body, f.id)
    showToast('Vacancy saved'); vacancies.reload()
  }

  return (
    <ResourceView resource={dir} loadingText='Loading…'>
      {(d) => (
        <>
          <Section title='Vacancies' description='Only people with the recruitment permission see vacancies and applicants.'
            actions={<TealBtn onClick={() => setVacancyForm({ title: '', department_id: '', employment_type: 'full_time', location: '', openings: '1', description: '', requirements: '', status: 'open', closing_date: '' })}>Add vacancy</TealBtn>}>
            <ResourceView resource={vacancies} loadingText='Loading vacancies…'>
              {(rows) => (
                <DataTable rows={rows || []} empty={<Muted>No vacancies yet.</Muted>} onRowClick={(v) => setSelected(v)} columns={[
                  { key: 'title', label: 'Vacancy', render: (v) => <strong>{v.title}</strong> },
                  { key: 'department_id', label: 'Department', render: (v) => d.department(v.department_id) || '—' },
                  { key: 'employment_type', label: 'Type', render: (v) => labelOf(EMPLOYMENT_TYPES, v.employment_type) },
                  { key: 'openings', label: 'Openings' },
                  { key: 'closing_date', label: 'Closes', render: (v) => formatDate(v.closing_date) || '—' },
                  { key: 'status', label: 'Status', render: (v) => <Pill label={labelOf(VACANCY_STATUS, v.status)} type={v.status === 'open' ? 'green' : v.status === 'filled' ? 'teal' : 'gray'} /> },
                ]} actions={(v) => (
                  <>
                    <TealBtn onClick={(e) => { e.stopPropagation?.(); setSelected(v) }} aria-label={`Applicants for ${v.title}`}>Applicants</TealBtn>
                    <GhostBtn onClick={(e) => { e.stopPropagation?.(); setVacancyForm({ ...v, openings: String(v.openings), department_id: v.department_id || '', closing_date: v.closing_date || '' }) }} aria-label={`Edit ${v.title}`}>Edit</GhostBtn>
                  </>
                )} />
              )}
            </ResourceView>
          </Section>

          {selected && <Applicants vacancy={selected} businessId={businessId} d={d} caps={caps} today={today} showToast={showToast} repo={repo} onClose={() => { setSelected(null); vacancies.reload() }} />}

          <FormDialog show={!!vacancyForm} title={vacancyForm?.id ? 'Edit vacancy' : 'Add a vacancy'} onClose={() => setVacancyForm(null)} onSubmit={saveVacancy} wide>
            {vacancyForm && (
              <div style={{ display: 'grid', gap: 12 }}>
                <Grid>
                  <Inp label='Job title' value={vacancyForm.title} onChange={(v) => setVacancyForm((f) => ({ ...f, title: v }))} />
                  <Sel label='Department' value={vacancyForm.department_id} onChange={(v) => setVacancyForm((f) => ({ ...f, department_id: v }))} options={d.departments.map((x) => ({ value: x.id, label: x.name }))} placeholder='None' />
                  <Sel label='Employment type' value={vacancyForm.employment_type} onChange={(v) => setVacancyForm((f) => ({ ...f, employment_type: v }))} options={pairs(EMPLOYMENT_TYPES)} />
                  <Inp label='Location' value={vacancyForm.location} onChange={(v) => setVacancyForm((f) => ({ ...f, location: v }))} />
                  <Inp label='Openings' type='number' value={vacancyForm.openings} onChange={(v) => setVacancyForm((f) => ({ ...f, openings: v }))} />
                  <Inp label='Closing date' type='date' value={vacancyForm.closing_date} onChange={(v) => setVacancyForm((f) => ({ ...f, closing_date: v }))} />
                  <Sel label='Status' value={vacancyForm.status} onChange={(v) => setVacancyForm((f) => ({ ...f, status: v }))} options={pairs(VACANCY_STATUS)} />
                </Grid>
                <Textarea label='Description' value={vacancyForm.description} onChange={(v) => setVacancyForm((f) => ({ ...f, description: v }))} rows={4} />
                <Textarea label='Requirements' value={vacancyForm.requirements} onChange={(v) => setVacancyForm((f) => ({ ...f, requirements: v }))} rows={3} />
              </div>
            )}
          </FormDialog>
        </>
      )}
    </ResourceView>
  )
}

function Applicants({ vacancy, businessId, d, caps, today, showToast, repo, onClose }) {
  const applicants = useResource(() => repo.recruitment.applicants(vacancy.id), [vacancy.id, repo])
  const templates = useResource(() => (caps.employees ? repo.onboarding.templates(businessId) : Promise.resolve([])), [businessId, caps.employees, repo])
  const [adding, setAdding] = useState(null)
  const [open, setOpen] = useState(null)

  async function add() {
    const f = adding
    if (!f.full_name?.trim() || f.full_name.trim().length < 2) throw new Error('Enter the applicant’s full name')
    let cvPath = null
    if (f.file) cvPath = await repo.recruitment.uploadCv(businessId, newKey(), f.file)
    await repo.recruitment.addApplicant(vacancy.id, { full_name: f.full_name.trim(), email: f.email || null, phone: f.phone || null, source: f.source || 'other', cv_path: cvPath })
    showToast('Applicant added'); applicants.reload()
  }

  return (
    <Modal show onClose={onClose} title={`Applicants · ${vacancy.title}`} wide size='lg'>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
        <TealBtn onClick={() => setAdding({ full_name: '', email: '', phone: '', source: 'other', file: null })}>Add applicant</TealBtn>
      </div>
      <ResourceView resource={applicants} loadingText='Loading applicants…'>
        {(rows) => (
          <DataTable rows={rows || []} empty={<Muted>No applicants yet.</Muted>} onRowClick={(a) => setOpen(a)} columns={[
            { key: 'full_name', label: 'Applicant', render: (a) => <strong>{a.full_name}</strong> },
            { key: 'source', label: 'Source', render: (a) => labelOf(SOURCES, a.source) },
            { key: 'stage', label: 'Stage', render: (a) => <Pill label={labelOf(APPLICANT_STAGES, a.stage)} type={STAGE_TYPE[a.stage]} /> },
            { key: 'created_at', label: 'Applied', render: (a) => formatDate(a.created_at) },
          ]} actions={(a) => <GhostBtn onClick={(e) => { e.stopPropagation?.(); setOpen(a) }} aria-label={`Open ${a.full_name}`}>Open</GhostBtn>} />
        )}
      </ResourceView>

      <FormDialog show={!!adding} title='Add an applicant' onClose={() => setAdding(null)} onSubmit={add}>
        {adding && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Grid>
              <Inp label='Full name' value={adding.full_name} onChange={(v) => setAdding((f) => ({ ...f, full_name: v }))} />
              <Inp label='Email' type='email' value={adding.email} onChange={(v) => setAdding((f) => ({ ...f, email: v }))} />
              <Inp label='Phone' type='tel' value={adding.phone} onChange={(v) => setAdding((f) => ({ ...f, phone: v }))} />
              <Sel label='Source' value={adding.source} onChange={(v) => setAdding((f) => ({ ...f, source: v }))} options={pairs(SOURCES)} />
            </Grid>
            <div>
              <label htmlFor='hr-cv-file' style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>CV (optional: PDF, JPEG, PNG or WebP, up to 10 MB)</label>
              <input id='hr-cv-file' type='file' accept={HR_FILE_TYPES.join(',')} onChange={(e) => setAdding((f) => ({ ...f, file: e.target.files?.[0] || null }))} />
            </div>
          </div>
        )}
      </FormDialog>

      {open && <ApplicantDetail key={open.id} applicant={open} vacancy={vacancy} d={d} caps={caps} today={today} templates={templates.data || []} showToast={showToast} repo={repo}
        onClose={() => setOpen(null)} onChanged={(next) => { applicants.reload(); if (next) setOpen(next) }} />}
    </Modal>
  )
}

function ApplicantDetail({ applicant: a, vacancy, d, caps, today, templates, showToast, repo, onClose, onChanged }) {
  const events = useResource(() => repo.recruitment.events(a.id), [a.id, a.stage, repo])
  const [dialog, setDialog] = useState(null)
  const [error, setError] = useState('')
  const closed = ['hired', 'rejected', 'withdrawn'].includes(a.stage)
  async function openCv() {
    setError('')
    try {
      const url = await repo.recruitment.openCv(a.cv_path)
      if (!window.open(url, '_blank', 'noopener,noreferrer')) window.location.assign(url)
    } catch (e) { setError(hrErrorMessage(e)) }
  }
  return (
    <Modal show onClose={onClose} title={a.full_name} wide>
      <Details items={[['Stage', <Pill key='s' label={labelOf(APPLICANT_STAGES, a.stage)} type={STAGE_TYPE[a.stage]} />], ['Email', a.email], ['Phone', a.phone],
        ['Source', labelOf(SOURCES, a.source)], ['Applied', formatDate(a.created_at)]]} />
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '14px 0' }}>
        {a.cv_path && <GhostBtn onClick={openCv}>Open CV</GhostBtn>}
        {!closed && <GhostBtn onClick={() => setDialog({ type: 'move', stage: a.stage, note: '' })}>Move stage</GhostBtn>}
        <GhostBtn onClick={() => setDialog({ type: 'note', kind: 'note', note: '', rating: '', interview_at: '' })}>Add note or interview</GhostBtn>
        {!closed && caps.employees && <TealBtn onClick={() => setDialog({ type: 'hire', start_date: today, job_title: vacancy.title, employment_type: vacancy.employment_type, department_id: vacancy.department_id || '', template_id: '' })}>Hire</TealBtn>}
      </div>
      <FormError message={error} />
      <h3 style={{ fontSize: 14, margin: '8px 0' }}>History</h3>
      <ResourceView resource={events} loadingText='Loading history…'>
        {(rows) => (
          <DataTable rows={rows || []} empty={<Muted>No history yet.</Muted>} columns={[
            { key: 'created_at', label: 'When', render: (x) => formatDate(x.created_at) },
            { key: 'kind', label: 'What', render: (x) => (x.kind === 'stage_change' || x.kind === 'decision' ? `${labelOf(APPLICANT_STAGES, x.from_stage)} → ${labelOf(APPLICANT_STAGES, x.to_stage)}` : x.kind === 'interview' ? `Interview${x.interview_at ? ` ${formatDate(x.interview_at)}` : ''}` : 'Note') },
            { key: 'note', label: 'Note', render: (x) => x.note || '—' },
            { key: 'rating', label: 'Rating', render: (x) => (x.rating ? `${x.rating}/5` : '—') },
          ]} />
        )}
      </ResourceView>

      <FormDialog show={dialog?.type === 'move'} title='Move to another stage' onClose={() => setDialog(null)}
        onSubmit={async () => {
          if (dialog.stage === 'rejected' && dialog.note.trim().length < 3) throw new Error('Record why the applicant is not taken forward')
          const next = await repo.recruitment.move(a.id, dialog.stage, dialog.note.trim())
          showToast('Stage updated'); onChanged(Array.isArray(next) ? next[0] : next)
        }}>
        {dialog?.type === 'move' && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Sel label='Stage' value={dialog.stage} onChange={(v) => setDialog((x) => ({ ...x, stage: v }))} options={pairs(MOVABLE)} />
            <Textarea label='Note' value={dialog.note} onChange={(v) => setDialog((x) => ({ ...x, note: v }))} helperText='Required when the applicant is not taken forward.' />
          </div>
        )}
      </FormDialog>

      <FormDialog show={dialog?.type === 'note'} title='Add a note or interview' onClose={() => setDialog(null)}
        onSubmit={async () => {
          if (dialog.note.trim().length < 2) throw new Error('Write the note')
          await repo.recruitment.note(a.id, dialog.kind, dialog.note.trim(), dialog.rating, dialog.interview_at ? new Date(dialog.interview_at).toISOString() : null)
          showToast('Saved'); events.reload()
        }}>
        {dialog?.type === 'note' && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Grid>
              <Sel label='Kind' value={dialog.kind} onChange={(v) => setDialog((x) => ({ ...x, kind: v || 'note' }))} options={[{ value: 'note', label: 'Note' }, { value: 'interview', label: 'Interview' }]} placeholder='Note' />
              {dialog.kind === 'interview' && <Inp label='Interview time' type='datetime-local' value={dialog.interview_at} onChange={(v) => setDialog((x) => ({ ...x, interview_at: v }))} />}
              <Sel label='Rating' value={dialog.rating} onChange={(v) => setDialog((x) => ({ ...x, rating: v }))} options={['1', '2', '3', '4', '5'].map((v) => ({ value: v, label: `${v} of 5` }))} placeholder='No rating' />
            </Grid>
            <Textarea label='Note' value={dialog.note} onChange={(v) => setDialog((x) => ({ ...x, note: v }))} />
          </div>
        )}
      </FormDialog>

      <FormDialog show={dialog?.type === 'hire'} title={`Hire ${a.full_name}`} submitLabel='Hire' onClose={() => setDialog(null)}
        onSubmit={async () => {
          if (!dialog.start_date) throw new Error('Choose the start date')
          await repo.recruitment.hire(a.id, dialog)
          showToast('Hired. Their employee record is in onboarding.'); onChanged(null); onClose()
        }}>
        {dialog?.type === 'hire' && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Grid>
              <Inp label='Start date' type='date' value={dialog.start_date} onChange={(v) => setDialog((x) => ({ ...x, start_date: v }))} />
              <Inp label='Job title' value={dialog.job_title} onChange={(v) => setDialog((x) => ({ ...x, job_title: v }))} />
              <Sel label='Employment type' value={dialog.employment_type} onChange={(v) => setDialog((x) => ({ ...x, employment_type: v }))} options={pairs(EMPLOYMENT_TYPES)} />
              <Sel label='Department' value={dialog.department_id} onChange={(v) => setDialog((x) => ({ ...x, department_id: v }))} options={d.departments.map((x) => ({ value: x.id, label: x.name }))} placeholder='None' />
              <Sel label='Onboarding checklist' value={dialog.template_id} onChange={(v) => setDialog((x) => ({ ...x, template_id: v }))} options={templates.filter((t) => t.active).map((t) => ({ value: t.id, label: t.name }))} placeholder='Start later' />
            </Grid>
            <Muted>Their email and phone become personal contact details on the employee record. Link or invite a CareHub login from the employee record or the Staff page.</Muted>
          </div>
        )}
      </FormDialog>
    </Modal>
  )
}
