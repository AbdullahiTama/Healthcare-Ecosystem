// HR's leave view: requests to review, all requests, who is away, and (HR administration) leave types, public holidays
// and yearly entitlements. Approvers never see sickness requests: row level security returns them only to HR
// administration and the employee.
import { useMemo, useState } from 'react'
import { DataTable, GhostBtn, Inp, Pill, Sel, TealBtn, Textarea, Toggle } from '../../../components/ui'
import { hrRepository } from '../repositories/hrRepository'
import { LEAVE_STATUS, addDays, formatDate, reasonProblem } from '../services/hrService'
import { FormDialog, Grid, Muted, ResourceView, Section, TabBar, TabPanel, useResource } from './common'
import { useDirectory } from './useDirectory'
import { LeaveDecisionDialog, LeaveRequestDialog, LeaveTable } from './leave'

const STATUS_OPTIONS = Object.entries(LEAVE_STATUS).map(([value, [label]]) => ({ value, label }))

export default function LeavePanel({ businessId, caps, showToast, today, repo = hrRepository }) {
  const views = [{ key: 'requests', label: 'Requests' }, { key: 'away', label: 'Who is away' }, caps.administer && { key: 'setup', label: 'Leave setup' }].filter(Boolean)
  const [view, setView] = useState('requests')
  const dir = useDirectory(businessId, repo)
  const types = useResource(() => repo.leave.types(businessId), [businessId, repo])
  return (
    <>
      <TabBar label='Leave' tabs={views} value={view} onChange={setView} idPrefix='leave' />
      <TabPanel id={view} idPrefix='leave'>
        <ResourceView resource={dir} loadingText='Loading…'>
          {(d) => (
            <ResourceView resource={types} loadingText='Loading leave types…'>
              {(list) => (
                <>
                  {view === 'requests' && <Requests businessId={businessId} caps={caps} d={d} types={list || []} showToast={showToast} today={today} repo={repo} />}
                  {view === 'away' && <Away businessId={businessId} today={today} repo={repo} />}
                  {view === 'setup' && <Setup businessId={businessId} d={d} types={list || []} reloadTypes={types.reload} showToast={showToast} today={today} repo={repo} />}
                </>
              )}
            </ResourceView>
          )}
        </ResourceView>
      </TabPanel>
    </>
  )
}

function Requests({ businessId, caps, d, types, showToast, today, repo }) {
  const [filter, setFilter] = useState({ status: 'pending', from: addDays(today, -90), to: addDays(today, 180) })
  const requests = useResource(() => repo.leave.requests(businessId, filter), [businessId, filter.status, filter.from, filter.to, repo])
  const [recording, setRecording] = useState(false)
  const [decide, setDecide] = useState(null)
  const [cancel, setCancel] = useState(null)
  const typeById = useMemo(() => new Map(types.map((t) => [t.id, t])), [types])
  const typeName = (id) => typeById.get(id)?.name || 'Leave'
  const done = (msg) => { showToast(msg); requests.reload() }
  return (
    <Section title='Leave requests' description='Approving checks the balance again and needs the supporting document where the leave type requires one.'
      actions={caps.employees && <TealBtn onClick={() => setRecording(true)}>Record leave</TealBtn>}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))', gap: 10, marginBottom: 12 }}>
        <Sel label='Status' value={filter.status} onChange={(v) => setFilter((f) => ({ ...f, status: v }))} options={STATUS_OPTIONS} placeholder='All' />
        <Inp label='From' type='date' value={filter.from} onChange={(v) => setFilter((f) => ({ ...f, from: v }))} />
        <Inp label='To' type='date' value={filter.to} onChange={(v) => setFilter((f) => ({ ...f, to: v }))} />
      </div>
      <ResourceView resource={requests} loadingText='Loading requests…'>
        {(rows) => (
          <LeaveTable rows={rows || []} name={d.name} typeName={typeName} empty={filter.status === 'pending' ? 'Nothing waiting for a decision.' : 'No requests in this period.'}
            onDecide={(r) => setDecide(r)} onCancel={caps.administer || caps.leave ? (r) => setCancel({ r, reason: '' }) : null} />
        )}
      </ResourceView>

      <LeaveRequestDialog show={recording} onClose={() => setRecording(false)} types={types} employees={d.options()} repo={repo} onDone={() => done('Leave recorded and sent for approval')} />
      {decide && (
        <LeaveDecisionDialog key={decide.id} request={decide} name={d.name} type={typeById.get(decide.leave_type_id)} canAttach={caps.employees} repo={repo}
          onClose={() => setDecide(null)} onDone={done} />
      )}
      <FormDialog show={!!cancel} title='Cancel this leave?' danger submitLabel='Cancel leave' onClose={() => setCancel(null)}
        onSubmit={async () => {
          if (cancel.r.status === 'approved') { const p = reasonProblem(cancel.reason); if (p) throw new Error(p) }
          await repo.leave.cancel(cancel.r.id, cancel.reason.trim() || null)
          done('Leave cancelled')
        }}>
        {cancel && (
          <>
            <p style={{ marginTop: 0, fontSize: 13.5 }}>{d.name(cancel.r.employee_id)}: {typeName(cancel.r.leave_type_id)}, {formatDate(cancel.r.start_date)} – {formatDate(cancel.r.end_date)}. The days go back to their balance and they are told.</p>
            <Textarea label={cancel.r.status === 'approved' ? 'Reason' : 'Reason (optional)'} value={cancel.reason} onChange={(v) => setCancel((c) => ({ ...c, reason: v }))} />
          </>
        )}
      </FormDialog>
    </Section>
  )
}

export function Away({ businessId, today, repo = hrRepository }) {
  const [from, setFrom] = useState(today)
  const to = addDays(from, 27)
  const away = useResource(() => repo.leave.absence(businessId, from, to), [businessId, from, repo])
  return (
    <Section title='Who is away' description='Approved and waiting leave over the next four weeks. Sickness shows as “On leave” unless you are HR administration.'>
      <div style={{ maxWidth: 220, marginBottom: 12 }}><Inp label='From' type='date' value={from} onChange={(v) => setFrom(v || today)} /></div>
      <ResourceView resource={away} loadingText='Loading…'>
        {(rows) => (
          <DataTable rows={(rows || []).map((r, i) => ({ ...r, id: `${r.employee_id}-${r.start_date}-${i}` }))} empty={<Muted>Nobody is away between {formatDate(from)} and {formatDate(to)}.</Muted>} columns={[
            { key: 'employee_name', label: 'Employee' },
            { key: 'label', label: 'Leave' },
            { key: 'start_date', label: 'Dates', render: (r) => `${formatDate(r.start_date)} – ${formatDate(r.end_date)}` },
            { key: 'status', label: 'Status', render: (r) => <Pill label={LEAVE_STATUS[r.status]?.[0] || r.status} type={LEAVE_STATUS[r.status]?.[1] || 'gray'} /> },
          ]} />
        )}
      </ResourceView>
    </Section>
  )
}

const blankType = { name: '', paid: true, is_sickness: false, requires_document: false, counts_against_balance: true, unit: 'working_days', active: true }

function Setup({ businessId, d, types, reloadTypes, showToast, today, repo }) {
  const year = Number(today.slice(0, 4))
  const [y, setY] = useState(year)
  const holidays = useResource(() => repo.leave.holidays(businessId, y), [businessId, y, repo])
  const entitlements = useResource(() => repo.leave.entitlements(businessId, y), [businessId, y, repo])
  const [typeForm, setTypeForm] = useState(null)
  const [holiday, setHoliday] = useState(null)
  const [ent, setEnt] = useState(null)
  const typeName = (id) => types.find((t) => t.id === id)?.name || ''
  const yearOptions = [year - 1, year, year + 1].map((v) => ({ value: String(v), label: String(v) }))

  return (
    <>
      <Section title='Leave types' description='Annual leave, sickness, maternity and any others your policy has. Entitlements and rules are yours to set: nothing is assumed.'
        actions={<TealBtn onClick={() => setTypeForm({ ...blankType })}>Add leave type</TealBtn>}>
        <DataTable rows={types} empty={<Muted>No leave types yet. Add your first, for example Annual leave.</Muted>} columns={[
          { key: 'name', label: 'Leave type' },
          { key: 'paid', label: 'Pay', render: (t) => (t.paid ? 'Paid' : 'Unpaid') },
          { key: 'unit', label: 'Counted in', render: (t) => (t.unit === 'calendar_days' ? 'Calendar days' : 'Working days') },
          { key: 'counts_against_balance', label: 'Balance', render: (t) => (t.counts_against_balance ? 'Uses entitlement' : 'Not limited') },
          { key: 'flags', label: 'Rules', render: (t) => <span>{t.is_sickness && <Pill label='Sickness (private)' type='purple' />} {t.requires_document && <Pill label='Document needed' type='blue' />}</span> },
          { key: 'active', label: 'Status', render: (t) => <Pill label={t.active ? 'In use' : 'Switched off'} type={t.active ? 'green' : 'gray'} /> },
        ]} actions={(t) => <GhostBtn onClick={() => setTypeForm({ ...t })} aria-label={`Edit ${t.name}`}>Edit</GhostBtn>} />
      </Section>

      <div style={{ maxWidth: 160, marginBottom: 12 }}><Sel label='Year' value={String(y)} onChange={(v) => setY(Number(v) || year)} options={yearOptions} placeholder={String(year)} /></div>

      <Section title={`Entitlements ${y}`} description='Days each employee may take of each limited leave type this year.'
        actions={<TealBtn onClick={() => setEnt({ employee_id: '', leave_type_id: '', days: '', note: '' })}>Set entitlement</TealBtn>}>
        <ResourceView resource={entitlements} loadingText='Loading entitlements…'>
          {(rows) => (
            <DataTable rows={rows || []} pageSize={25} empty={<Muted>No entitlements set for {y}.</Muted>} columns={[
              { key: 'employee_id', label: 'Employee', sortable: true, sortValue: (r) => d.name(r.employee_id), render: (r) => d.name(r.employee_id) },
              { key: 'leave_type_id', label: 'Leave', render: (r) => typeName(r.leave_type_id) },
              { key: 'days', label: 'Days', render: (r) => Number(r.days) },
              { key: 'note', label: 'Note', render: (r) => r.note || '—' },
            ]} actions={(r) => <GhostBtn onClick={() => setEnt({ employee_id: r.employee_id, leave_type_id: r.leave_type_id, days: String(Number(r.days)), note: r.note || '' })}>Change</GhostBtn>} />
          )}
        </ResourceView>
      </Section>

      <Section title={`Public holidays ${y}`} description='Not counted as working days for leave or payroll. Add the holidays your business observes.'
        actions={<TealBtn onClick={() => setHoliday({ date: '', name: '' })}>Add holiday</TealBtn>}>
        <ResourceView resource={holidays} loadingText='Loading holidays…'>
          {(rows) => (
            <DataTable rows={rows || []} empty={<Muted>No holidays added for {y}.</Muted>} columns={[
              { key: 'holiday_date', label: 'Date', render: (h) => formatDate(h.holiday_date) },
              { key: 'name', label: 'Holiday' },
            ]} />
          )}
        </ResourceView>
      </Section>

      <FormDialog show={!!typeForm} title={typeForm?.id ? 'Edit leave type' : 'Add a leave type'} onClose={() => setTypeForm(null)}
        onSubmit={async () => {
          const f = typeForm
          if (!f.name?.trim() || f.name.trim().length < 2) throw new Error('Enter a name')
          const body = { name: f.name.trim(), paid: f.paid, is_sickness: f.is_sickness, requires_document: f.requires_document, counts_against_balance: f.counts_against_balance, unit: f.unit, active: f.active }
          if (f.id) await repo.leave.updateType(f.id, body)
          else await repo.leave.addType(businessId, body)
          showToast('Saved'); reloadTypes()
        }}>
        {typeForm && (
          <div style={{ display: 'grid', gap: 4 }}>
            <Grid>
              <Inp label='Name' value={typeForm.name} onChange={(v) => setTypeForm((f) => ({ ...f, name: v }))} />
              <Sel label='Counted in' value={typeForm.unit} onChange={(v) => setTypeForm((f) => ({ ...f, unit: v || 'working_days' }))}
                options={[{ value: 'working_days', label: 'Working days' }, { value: 'calendar_days', label: 'Calendar days' }]} placeholder='Working days' />
            </Grid>
            <Toggle label='Paid' value={typeForm.paid} onChange={(v) => setTypeForm((f) => ({ ...f, paid: v }))} />
            <Toggle label='Uses an entitlement' desc='Requests are refused when the balance would go below zero.' value={typeForm.counts_against_balance} onChange={(v) => setTypeForm((f) => ({ ...f, counts_against_balance: v }))} />
            <Toggle label='Needs a supporting document' desc='For example a medical certificate.' value={typeForm.requires_document} onChange={(v) => setTypeForm((f) => ({ ...f, requires_document: v }))} />
            <Toggle label='Sickness (private)' desc='Only the employee and HR administration see these requests. Cannot be changed once used.' value={typeForm.is_sickness} onChange={(v) => setTypeForm((f) => ({ ...f, is_sickness: v }))} />
            <Toggle label='In use' value={typeForm.active} onChange={(v) => setTypeForm((f) => ({ ...f, active: v }))} />
          </div>
        )}
      </FormDialog>

      <FormDialog show={!!ent} title='Set an entitlement' onClose={() => setEnt(null)}
        onSubmit={async () => {
          if (!ent.employee_id || !ent.leave_type_id) throw new Error('Choose the employee and the leave type')
          const days = Number(ent.days)
          if (ent.days === '' || !Number.isFinite(days) || days < 0 || days > 366) throw new Error('Enter the number of days (0 to 366)')
          await repo.leave.setEntitlement(ent.employee_id, ent.leave_type_id, y, days, ent.note)
          showToast('Entitlement saved'); entitlements.reload()
        }}>
        {ent && (
          <Grid>
            <Sel label='Employee' value={ent.employee_id} onChange={(v) => setEnt((x) => ({ ...x, employee_id: v }))} options={d.options()} placeholder='Choose…' />
            <Sel label='Leave type' value={ent.leave_type_id} onChange={(v) => setEnt((x) => ({ ...x, leave_type_id: v }))} options={types.filter((t) => t.counts_against_balance && t.active).map((t) => ({ value: t.id, label: t.name }))} placeholder='Choose…' />
            <Inp label={`Days in ${y}`} type='number' value={ent.days} onChange={(v) => setEnt((x) => ({ ...x, days: v }))} />
            <Inp label='Note' value={ent.note} onChange={(v) => setEnt((x) => ({ ...x, note: v }))} />
          </Grid>
        )}
      </FormDialog>

      <FormDialog show={!!holiday} title='Add a public holiday' onClose={() => setHoliday(null)}
        onSubmit={async () => {
          if (!holiday.date || !holiday.name.trim()) throw new Error('Enter the date and the name')
          await repo.leave.addHoliday(businessId, holiday.date, holiday.name)
          showToast('Holiday added'); holidays.reload()
        }}>
        {holiday && (
          <Grid>
            <Inp label='Date' type='date' value={holiday.date} onChange={(v) => setHoliday((h) => ({ ...h, date: v }))} />
            <Inp label='Name' value={holiday.name} onChange={(v) => setHoliday((h) => ({ ...h, name: v }))} />
          </Grid>
        )}
      </FormDialog>
    </>
  )
}
