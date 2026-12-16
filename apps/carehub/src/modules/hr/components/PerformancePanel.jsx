// HR's performance view (canManagePerformance): review cycles and their appraisals, objectives across the business,
// and feedback for one person at a time.
import { useState } from 'react'
import { DataTable, GhostBtn, Inp, Pill, Sel, TealBtn } from '../../../components/ui'
import { hrRepository } from '../repositories/hrRepository'
import { formatDate, hrErrorMessage } from '../services/hrService'
import { FormDialog, Grid, Muted, ResourceView, Section, TabBar, TabPanel, useResource } from './common'
import { useDirectory } from './useDirectory'
import { AppraisalDialog, AppraisalsTable, FeedbackSection, ObjectivesSection } from './performance'

const CYCLE_STATUS = { draft: ['Draft', 'gray'], active: ['In progress', 'green'], closed: ['Closed', 'gray'] }

export default function PerformancePanel({ businessId, showToast, repo = hrRepository }) {
  const dir = useDirectory(businessId, repo)
  const cycles = useResource(() => repo.performance.cycles(businessId), [businessId, repo])
  const [view, setView] = useState('reviews')
  return (
    <ResourceView resource={dir} loadingText='Loading…'>
      {(d) => (
        <ResourceView resource={cycles} loadingText='Loading reviews…'>
          {(cycleRows) => {
            const list = cycleRows || []
            const cycleName = (id) => list.find((c) => c.id === id)?.name || ''
            return (
              <>
                <TabBar label='Performance' idPrefix='perf' value={view} onChange={setView}
                  tabs={[{ key: 'reviews', label: 'Reviews' }, { key: 'objectives', label: 'Objectives' }, { key: 'feedback', label: 'Feedback' }]} />
                <TabPanel id={view} idPrefix='perf'>
                  {view === 'reviews' && <Reviews businessId={businessId} d={d} cycles={list} reloadCycles={cycles.reload} cycleName={cycleName} showToast={showToast} repo={repo} />}
                  {view === 'objectives' && <ObjectivesSection filter={`business_id=eq.${businessId}`} employees={d.options()} name={d.name} cycles={list} showToast={showToast} repo={repo} />}
                  {view === 'feedback' && <FeedbackFor d={d} showToast={showToast} repo={repo} />}
                </TabPanel>
              </>
            )
          }}
        </ResourceView>
      )}
    </ResourceView>
  )
}

function Reviews({ businessId, d, cycles, reloadCycles, cycleName, showToast, repo }) {
  const [cycleId, setCycleId] = useState(cycles.find((c) => c.status === 'active')?.id || cycles[0]?.id || '')
  const appraisals = useResource(() => (cycleId ? repo.performance.appraisals(`cycle_id=eq.${cycleId}`) : Promise.resolve([])), [cycleId, repo])
  const [form, setForm] = useState(null)
  const [open, setOpen] = useState(null)
  const cycle = cycles.find((c) => c.id === cycleId)
  async function startReviews() {
    try {
      const n = await repo.performance.startAppraisals(cycleId)
      showToast(Number(n) ? `${n} reviews started. Everyone is asked for a self review.` : 'Everyone already has a review in this cycle')
      appraisals.reload()
    } catch (e) { showToast(hrErrorMessage(e), { type: 'error' }) }
  }
  return (
    <>
      <Section title='Review cycles' description='A cycle is a review period, for example “2026 annual review”. Start it, then start the reviews: each employee is asked for a self review, then their line manager completes it.'
        actions={<TealBtn onClick={() => setForm({ name: '', start_date: '', end_date: '', status: 'draft' })}>New cycle</TealBtn>}>
        <DataTable rows={cycles} empty={<Muted>No review cycles yet.</Muted>} onRowClick={(c) => setCycleId(c.id)} columns={[
          { key: 'name', label: 'Cycle', render: (c) => <span style={{ fontWeight: c.id === cycleId ? 700 : 400 }}>{c.name}</span> },
          { key: 'start_date', label: 'Period', render: (c) => `${formatDate(c.start_date)} – ${formatDate(c.end_date)}` },
          { key: 'status', label: 'Status', render: (c) => <Pill label={CYCLE_STATUS[c.status]?.[0]} type={CYCLE_STATUS[c.status]?.[1]} /> },
        ]} actions={(c) => (
          <>
            <GhostBtn onClick={(e) => { e.stopPropagation?.(); setCycleId(c.id) }} aria-label={`Show reviews for ${c.name}`}>Reviews</GhostBtn>
            <GhostBtn onClick={(e) => { e.stopPropagation?.(); setForm({ ...c }) }} aria-label={`Edit ${c.name}`}>Edit</GhostBtn>
          </>
        )} />
      </Section>
      {cycle && (
        <Section title={`Reviews · ${cycle.name}`} actions={cycle.status === 'active' && <TealBtn onClick={startReviews}>Start reviews for everyone</TealBtn>}>
          {cycle.status !== 'active' && <p style={{ marginTop: 0 }}><Muted>Set the cycle to “In progress” to start reviews.</Muted></p>}
          <ResourceView resource={appraisals} loadingText='Loading reviews…'>
            {(rows) => <AppraisalsTable rows={rows || []} name={d.name} cycleName={cycleName} onOpen={setOpen} />}
          </ResourceView>
        </Section>
      )}
      {open && <AppraisalDialog key={open.id} appraisal={open} name={d.name} cycleName={cycleName} mode='review' repo={repo} onClose={() => setOpen(null)} onDone={(m) => { showToast(m); appraisals.reload() }} />}
      <FormDialog show={!!form} title={form?.id ? 'Edit review cycle' : 'New review cycle'} onClose={() => setForm(null)}
        onSubmit={async () => {
          if (!form.name?.trim() || form.name.trim().length < 2) throw new Error('Name the cycle')
          if (!form.start_date || !form.end_date || form.end_date < form.start_date) throw new Error('Choose a start and an end date')
          await repo.performance.saveCycle(businessId, { name: form.name.trim(), start_date: form.start_date, end_date: form.end_date, status: form.status }, form.id)
          showToast('Saved'); reloadCycles()
        }}>
        {form && (
          <Grid>
            <Inp label='Name' value={form.name} onChange={(v) => setForm((f) => ({ ...f, name: v }))} />
            <Inp label='Start' type='date' value={form.start_date} onChange={(v) => setForm((f) => ({ ...f, start_date: v }))} />
            <Inp label='End' type='date' value={form.end_date} onChange={(v) => setForm((f) => ({ ...f, end_date: v }))} />
            <Sel label='Status' value={form.status} onChange={(v) => setForm((f) => ({ ...f, status: v || 'draft' }))} options={Object.entries(CYCLE_STATUS).map(([value, [label]]) => ({ value, label }))} placeholder='Draft' />
          </Grid>
        )}
      </FormDialog>
    </>
  )
}

function FeedbackFor({ d, showToast, repo }) {
  const [employeeId, setEmployeeId] = useState('')
  return (
    <>
      <div style={{ maxWidth: 360, marginBottom: 12 }}><Sel label='Employee' value={employeeId} onChange={setEmployeeId} options={d.options()} placeholder='Choose an employee' /></div>
      {employeeId ? <FeedbackSection key={employeeId} employeeId={employeeId} canGive showToast={showToast} repo={repo} /> : <Muted>Choose an employee to see and give feedback.</Muted>}
    </>
  )
}
