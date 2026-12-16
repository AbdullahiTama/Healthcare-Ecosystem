// Timesheets, the detail of one day and the correction request, shared by the Attendance page (managers and
// approvers), My HR (the employee) and My HR's team view (line managers). Every figure comes from the database's day
// calculation; rows the caller may not see are never returned (attendance_day_summary and row level security).
// A wrong or missing entry is never edited here: it is corrected by a request that someone else approves, and the
// original entry stays on record, marked as replaced.
import { useEffect, useMemo, useState } from 'react'
import { DataTable, GhostBtn, Inp, Modal, Pill, Sel, StatCard, TealBtn, Textarea, Toggle } from '../../../components/ui'
import { downloadCsv } from '../../../lib/carefindhubExports'
import { ATTENDANCE_STATUS, VERIFICATION_LABELS, addDays, formatDate, formatMinutes, formatTime, labelOf, timesheetCsv, viewRange } from '../../hr/services/hrService'
import { Details, FormDialog, FormError, Grid, Muted, ResourceView, Section, StatusPill, useResource } from '../../hr/components/common'
import { attendanceRepository } from '../repositories/attendanceRepository'
import {
  CORRECTION_KINDS, CORRECTION_STATUS, EVENT_TYPES, METHOD_LABELS, correctionProblems, describeCorrection, exceptionLabels, filterDays, summariseDays, zonedInstant,
} from '../services/attendanceService'

const VIEWS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month']]
const STATUS_OPTIONS = Object.entries(ATTENDANCE_STATUS).map(([value, [label]]) => ({ value, label }))

function shiftAnchor(view, iso, step) {
  if (view === 'day') return addDays(iso, step)
  if (view === 'week') return addDays(iso, 7 * step)
  const [y, m] = iso.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + step, 1))
  return d.toISOString().slice(0, 10)
}

function rangeLabel(view, { from, to }) {
  if (view === 'day') return formatDate(from)
  if (view === 'month') return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${from}T12:00:00Z`))
  return `${formatDate(from)} – ${formatDate(to)}`
}

// The window of entries that can belong to a work day: from its midnight to midday the next day (a night shift ends
// in the morning), stretched to the day's last clock-out when that is later.
function dayWindow(row, tz) {
  const from = zonedInstant(row.work_date, '00:00', tz)
  let to = zonedInstant(addDays(row.work_date, 1), '12:00', tz)
  if (row.last_out && new Date(row.last_out) >= new Date(to)) to = new Date(new Date(row.last_out).getTime() + 60000).toISOString()
  return { from, to }
}

// ── Timesheet ───────────────────────────────────────────────────────────────────────────────────────────────────
// mode 'range' (day/week/month with arrows), 'today' (one day with totals) or 'exceptions' (a date range, only the
// days that need attention). employeeId limits it to one person (My HR); directory adds names and filters.
export function Timesheet({ businessId, tz, today, mode = 'range', employeeId = null, directory = null, canRequest = false, selfMode = false, repo = attendanceRepository, title, onRequested, showToast = () => {} }) {
  const [view, setView] = useState(employeeId ? 'week' : 'day')
  const [anchor, setAnchor] = useState(today)
  const [custom, setCustom] = useState({ from: addDays(today, -6), to: today })
  const [filters, setFilters] = useState({ employee: '', department: '', status: '', exceptionsOnly: mode === 'exceptions' })
  const [open, setOpen] = useState(null)
  const [requestFor, setRequestFor] = useState(null)
  const range = mode === 'today' ? { from: today, to: today } : mode === 'exceptions' ? custom : viewRange(view, anchor)
  const validRange = range.from && range.to && range.from <= range.to
  const days = useResource(() => (validRange ? repo.days(businessId, range.from, range.to, employeeId) : Promise.resolve([])),
    [businessId, range.from, range.to, employeeId, repo, validRange])
  const rows = useMemo(() => filterDays(days.data || [], filters).map((r) => ({ ...r, id: `${r.employee_id}:${r.work_date}` })), [days.data, filters])
  const totals = summariseDays(rows)
  const multiDay = range.from !== range.to
  const setF = (k) => (v) => setFilters((f) => ({ ...f, [k]: v }))

  const columns = [
    !employeeId && { key: 'employee_name', label: 'Employee', sortable: true },
    multiDay && { key: 'work_date', label: 'Date', sortable: true, render: (r) => formatDate(r.work_date) },
    { key: 'shift_name', label: 'Shift', render: (r) => r.shift_name || <Muted>None</Muted> },
    { key: 'status', label: 'Status', render: (r) => <StatusPill map={ATTENDANCE_STATUS} value={r.status} /> },
    { key: 'first_in', label: 'In', render: (r) => formatTime(r.first_in, tz) || '—' },
    { key: 'last_out', label: 'Out', render: (r) => formatTime(r.last_out, tz) || '—' },
    { key: 'worked_minutes', label: 'Worked', sortable: true, render: (r) => formatMinutes(r.worked_minutes) },
    { key: 'late_minutes', label: 'Late', render: (r) => (Number(r.late_minutes) > 0 ? `${r.late_minutes} min` : '—') },
    { key: 'early_departure_minutes', label: 'Left early', render: (r) => (Number(r.early_departure_minutes) > 0 ? `${r.early_departure_minutes} min` : '—') },
    { key: 'overtime_minutes', label: 'Overtime', render: (r) => (Number(r.overtime_minutes) > 0 ? formatMinutes(r.overtime_minutes) : '—') },
    { key: 'exceptions', label: 'Needs attention', render: (r) => (exceptionLabels(r).length ? <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{exceptionLabels(r).map((x) => <Pill key={x} label={x} type='amber' />)}</span> : '—') },
  ].filter(Boolean)

  const exportName = `timesheet-${range.from}${multiDay ? `-to-${range.to}` : ''}.csv`
  return (
    <Section title={title || (mode === 'today' ? `Today, ${formatDate(today)}` : mode === 'exceptions' ? 'Days that need attention' : 'Timesheets')}
      description={mode === 'exceptions' ? 'Missing clock-ins or clock-outs, unexplained absences, lateness and early departures. Nothing here is fixed automatically: request a correction and someone else approves it.' : undefined}
      actions={rows.length > 0 && <GhostBtn onClick={() => downloadCsv(exportName, timesheetCsv(rows, tz))}>Export CSV</GhostBtn>}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
        {mode === 'range' && (
          <>
            <div role='group' aria-label='Period' style={{ display: 'flex', gap: 4 }}>
              {VIEWS.map(([k, label]) => (
                <GhostBtn key={k} type='button' aria-pressed={view === k} onClick={() => setView(k)} style={view === k ? { fontWeight: 800 } : undefined}>{label}</GhostBtn>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <GhostBtn type='button' aria-label='Previous period' onClick={() => setAnchor((a) => shiftAnchor(view, a, -1))}>‹</GhostBtn>
              <span aria-live='polite' style={{ minWidth: 150, textAlign: 'center', fontWeight: 700, fontSize: 13.5 }}>{rangeLabel(view, range)}</span>
              <GhostBtn type='button' aria-label='Next period' onClick={() => setAnchor((a) => shiftAnchor(view, a, 1))} disabled={range.to >= today}>›</GhostBtn>
              {anchor !== today && <GhostBtn type='button' onClick={() => setAnchor(today)}>Today</GhostBtn>}
            </div>
          </>
        )}
        {mode === 'exceptions' && (
          <>
            <Inp label='From' type='date' value={custom.from} max={today} onChange={(v) => setCustom((c) => ({ ...c, from: v }))} />
            <Inp label='To' type='date' value={custom.to} max={today} onChange={(v) => setCustom((c) => ({ ...c, to: v }))} />
          </>
        )}
        {directory && !employeeId && (
          <>
            <Sel label='Employee' value={filters.employee} onChange={setF('employee')} options={directory.options(directory.employees)} placeholder='Everyone' />
            {directory.departments.length > 0 && <Sel label='Department' value={filters.department} onChange={setF('department')} options={directory.departments.map((d) => ({ value: d.id, label: d.name }))} placeholder='All departments' />}
          </>
        )}
        {mode !== 'exceptions' && <Sel label='Status' value={filters.status} onChange={setF('status')} options={STATUS_OPTIONS} placeholder='Any status' />}
        {mode === 'range' && <div style={{ minWidth: 220 }}><Toggle label='Only days that need attention' value={filters.exceptionsOnly} onChange={setF('exceptionsOnly')} /></div>}
      </div>
      {!validRange && <FormError message='The end date is before the start date.' />}
      <ResourceView resource={days} loadingText='Working out attendance…'>
        {() => (
          <>
            {(mode === 'today' || multiDay) && rows.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <Grid min={140}>
                  {mode === 'today' && <StatCard compact label='Present' value={totals.present} />}
                  {mode === 'today' && <StatCard compact label='Absent' value={totals.absent} alert={totals.absent > 0} />}
                  {mode === 'today' && <StatCard compact label='On leave' value={totals.on_leave} />}
                  <StatCard compact label='Late arrivals' value={totals.late} />
                  <StatCard compact label='Incomplete' value={totals.incomplete} alert={totals.incomplete > 0} />
                  {mode !== 'today' && <StatCard compact label='Hours worked' value={formatMinutes(totals.worked)} />}
                  {mode !== 'today' && <StatCard compact label='Overtime' value={formatMinutes(totals.overtime)} />}
                </Grid>
              </div>
            )}
            <DataTable rows={rows} columns={columns} pageSize={mode === 'today' ? 50 : 25} onRowClick={(r) => setOpen(r)}
              actions={canRequest ? (r) => <GhostBtn type='button' onClick={(e) => { e?.stopPropagation?.(); setRequestFor(r) }}>Correct</GhostBtn> : undefined}
              empty={<Muted>{mode === 'exceptions' ? 'Nothing needs attention in this period.' : employeeId ? 'No shifts or clockings in this period.' : 'No one was scheduled or clocked in during this period.'}</Muted>} />
          </>
        )}
      </ResourceView>
      {open && (
        <DayDetail row={open} tz={tz} canRequest={canRequest} repo={repo} onClose={() => setOpen(null)}
          onRequest={() => { setRequestFor(open); setOpen(null) }} />
      )}
      <CorrectionDialog show={!!requestFor} onClose={() => setRequestFor(null)} employeeId={requestFor?.employee_id} employeeName={requestFor?.employee_name}
        workDate={requestFor?.work_date} today={today} tz={tz} repo={repo} selfMode={selfMode}
        onDone={() => { showToast('Correction sent for approval. The original entry stays on record until it is decided.'); onRequested?.() }} />
    </Section>
  )
}

// ── One day ─────────────────────────────────────────────────────────────────────────────────────────────────────
export function DayDetail({ row, tz, canRequest, repo = attendanceRepository, onClose, onRequest }) {
  const detail = useResource(async () => {
    const { from, to } = dayWindow(row, tz)
    const [events, corrections] = await Promise.all([repo.events(row.employee_id, from, to), repo.myCorrections(row.employee_id)])
    const replaced = new Set(((await repo.supersessions((events || []).map((e) => e.id))) || []).map((s) => s.event_id))
    return { events: (events || []).map((e) => ({ ...e, replaced: replaced.has(e.id) })), corrections: (corrections || []).filter((c) => c.work_date === row.work_date) }
  }, [row.employee_id, row.work_date, tz, repo])
  return (
    <Modal show onClose={onClose} title={`${row.employee_name} · ${formatDate(row.work_date)}`} wide
      footer={(
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <GhostBtn type='button' onClick={onClose}>Close</GhostBtn>
          {canRequest && <TealBtn type='button' onClick={onRequest}>Request a correction</TealBtn>}
        </div>
      )}>
      <Details items={[
        ['Status', <StatusPill key='s' map={ATTENDANCE_STATUS} value={row.status} />],
        ['Shift', row.shift_name ? `${row.shift_name}${row.scheduled_start ? ` · ${formatTime(row.scheduled_start, tz)}–${formatTime(row.scheduled_end, tz)}` : ''}` : 'None'],
        ['Worked', formatMinutes(row.worked_minutes)], ['Breaks', formatMinutes(row.break_minutes)],
        ['Late', `${row.late_minutes || 0} min`], ['Left early', `${row.early_departure_minutes || 0} min`], ['Overtime', formatMinutes(row.overtime_minutes)],
        exceptionLabels(row).length > 0 && ['Needs attention', exceptionLabels(row).join(', ')],
      ]} />
      <h3 style={{ fontSize: 14, margin: '18px 0 8px' }}>Clockings</h3>
      <ResourceView resource={detail} loadingText='Loading clockings…'>
        {(d) => (
          <>
            <DataTable rows={d.events} empty={<Muted>No clockings for this day.</Muted>} columns={[
              { key: 'occurred_at', label: 'Time', render: (e) => <span style={e.replaced ? { textDecoration: 'line-through' } : undefined}>{formatDate(e.occurred_at)} {formatTime(e.occurred_at, tz)}</span> },
              { key: 'event_type', label: 'Entry', render: (e) => labelOf(EVENT_TYPES, e.event_type) },
              { key: 'method', label: 'How', render: (e) => METHOD_LABELS[e.method] || e.method },
              { key: 'verification', label: 'Check', render: (e) => VERIFICATION_LABELS[e.verification] || e.verification },
              { key: 'replaced', label: '', render: (e) => (e.replaced ? <Pill label='Replaced by a correction' type='gray' /> : null) },
            ]} />
            {d.corrections.length > 0 && (
              <>
                <h3 style={{ fontSize: 14, margin: '18px 0 8px' }}>Corrections</h3>
                <DataTable rows={d.corrections} columns={[
                  { key: 'kind', label: 'Change', render: (c) => describeCorrection(c, tz, formatTime) },
                  { key: 'reason', label: 'Reason' },
                  { key: 'status', label: 'Status', render: (c) => <StatusPill map={CORRECTION_STATUS} value={c.status} /> },
                  { key: 'decision_note', label: 'Note', render: (c) => c.decision_note || '—' },
                ]} />
              </>
            )}
          </>
        )}
      </ResourceView>
    </Modal>
  )
}

// ── Correction request ──────────────────────────────────────────────────────────────────────────────────────────
// employees: options to choose from (Attendance page); otherwise the employee is fixed. The entries offered for a
// change or removal are the day's live entries (an entry already replaced cannot be corrected twice).
export function CorrectionDialog({ show, onClose, employeeId = '', employeeName = '', employees = null, workDate = '', today, tz, repo = attendanceRepository, onDone, selfMode = false }) {
  const blank = () => ({ employee_id: employeeId || '', work_date: workDate || today, kind: 'add', event_type: '', target_event_id: '', event_date: workDate || today, time: '', reason: '' })
  const [f, setF] = useState(blank)
  const [problems, setProblems] = useState({})
  const [events, setEvents] = useState({ status: 'idle', rows: [] })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (show) { setF(blank()); setProblems({}) } }, [show, employeeId, workDate])

  const needsEvents = show && f.employee_id && f.work_date && f.kind !== 'add'
  useEffect(() => {
    if (!needsEvents) return undefined
    let live = true
    setEvents({ status: 'loading', rows: [] })
    const { from, to } = dayWindow({ work_date: f.work_date }, tz)
    ;(async () => {
      try {
        const rows = (await repo.events(f.employee_id, from, to)) || []
        const replaced = new Set(((await repo.supersessions(rows.map((e) => e.id))) || []).map((s) => s.event_id))
        if (live) setEvents({ status: 'ready', rows: rows.filter((e) => !replaced.has(e.id)) })
      } catch (e) {
        console.error('[attendance] entries failed', e)
        if (live) setEvents({ status: 'error', rows: [] })
      }
    })()
    return () => { live = false }
  }, [needsEvents, f.employee_id, f.work_date, tz, repo])

  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v, ...(k === 'work_date' ? { event_date: v, target_event_id: '' } : {}), ...(k === 'kind' ? { target_event_id: '' } : {}) }))
  const target = events.rows.find((e) => e.id === f.target_event_id)

  async function submit() {
    const instant = f.kind === 'remove' ? null : zonedInstant(f.event_date, f.time, tz)
    const p = correctionProblems({ ...f, instant })
    setProblems(p)
    if (Object.keys(p).length) return false
    await repo.requestCorrection({ ...f, time: instant, reason: f.reason.trim() })
    onDone?.()
    return true
  }

  return (
    <FormDialog show={show} onClose={onClose} onSubmit={submit} title='Request an attendance correction' submitLabel='Send for approval'>
      <p style={{ marginTop: 0, fontSize: 13 }}>
        {selfMode ? 'Your manager or an attendance approver reviews the request.' : 'Someone with attendance approval reviews the request; you cannot approve your own.'} The original entry stays on record.
      </p>
      <Grid>
        {employees ? (
          <Sel label='Employee' value={f.employee_id} onChange={set('employee_id')} options={employees} placeholder='Choose…' error={problems.employee_id} />
        ) : (
          <Inp label='Employee' value={employeeName || 'You'} onChange={() => {}} readOnly />
        )}
        <Inp label='Work day' type='date' value={f.work_date} max={today} onChange={set('work_date')} error={problems.work_date} />
        <Sel label='What is wrong' value={f.kind} onChange={(v) => set('kind')(v || 'add')} options={CORRECTION_KINDS.map(([value, label]) => ({ value, label }))} placeholder='Choose…' error={problems.kind} />
        {f.kind === 'add' && (
          <Sel label='Entry to add' value={f.event_type} onChange={set('event_type')} options={EVENT_TYPES.map(([value, label]) => ({ value, label }))} placeholder='Choose…' error={problems.event_type} />
        )}
        {f.kind !== 'add' && (
          <Sel label='Entry' value={f.target_event_id} onChange={set('target_event_id')} placeholder={events.status === 'loading' ? 'Loading entries…' : 'Choose…'}
            error={problems.target_event_id || (events.status === 'error' ? 'The entries could not be loaded' : events.status === 'ready' && events.rows.length === 0 ? 'No entries on this day' : '')}
            options={events.rows.map((e) => ({ value: e.id, label: `${labelOf(EVENT_TYPES, e.event_type)} · ${formatDate(e.occurred_at)} ${formatTime(e.occurred_at, tz)}` }))} />
        )}
        {f.kind !== 'remove' && (
          <>
            <Inp label={f.kind === 'change' ? 'Correct date' : 'Date'} type='date' value={f.event_date} max={today} onChange={set('event_date')}
              helperText='For a night shift, the clock-out is usually the next day.' />
            <Inp label={f.kind === 'change' ? 'Correct time' : 'Time'} type='time' value={f.time} onChange={set('time')} error={problems.time}
              helperText={target ? `Recorded: ${formatTime(target.occurred_at, tz)}` : `Workplace time (${tz}).`} />
          </>
        )}
      </Grid>
      <div style={{ marginTop: 12 }}>
        <Textarea label='Reason' value={f.reason} onChange={set('reason')} rows={3} error={problems.reason} helperText='For example: forgot to clock out; the phone had no signal.' />
      </div>
    </FormDialog>
  )
}
