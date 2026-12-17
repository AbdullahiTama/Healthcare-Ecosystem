// Clocking in and out for the signed-in employee, their timesheet and their correction requests.
// The time of a clocking is the server's (attendance_clock): the phone sends only its position, if allowed, and its
// own clock for information. A clocking away from the workplace is recorded and flagged, never refused or moved.
// Whether location is required, and whether phones may clock at all, is the business's rule, applied by the database.
import { useState } from 'react'
import { Card, DataTable, GhostBtn, Pill, TealBtn, RedBtn } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { VERIFICATION_LABELS, formatDate, formatTime, hrErrorMessage, labelOf } from '../../hr/services/hrService'
import { FormError, Muted, ResourceView, Section, StatusPill, useResource } from '../../hr/components/common'
import { attendanceRepository } from '../../attendance/repositories/attendanceRepository'
import { Timesheet } from '../../attendance/components/timesheet'
import { CORRECTION_STATUS, EVENT_TYPES, currentPosition, describeCorrection } from '../../attendance/services/attendanceService'

const STATE = { out: ['Not clocked in', 'gray'], in: ['Clocked in', 'green'], break: ['On a break', 'amber'] }
const ACTIONS = {
  out: [['clock_in', 'Clock in', 'primary']],
  in: [['break_start', 'Start break', 'ghost'], ['clock_out', 'Clock out', 'danger']],
  break: [['break_end', 'End break', 'primary'], ['clock_out', 'Clock out', 'danger']],
}
const coarsePointer = () => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches

export function ClockCard({ status: s, onClocked, showToast = () => {}, repo = attendanceRepository, locate = currentPosition }) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const tz = s.timezone || 'Africa/Lagos'
  const canClock = s.allow_mobile !== false && ['active', 'onboarding'].includes(s.status)

  async function clock(type) {
    if (busy) return
    setBusy(type); setError('')
    try {
      const position = await locate()
      if (!position && s.require_location) {
        setError('Your location is needed to clock in here. Allow location access in your browser and try again.')
        return
      }
      const ev = await repo.clock(type, { position, method: coarsePointer() ? 'mobile' : 'web' })
      const check = VERIFICATION_LABELS[ev?.verification]
      showToast(`${labelOf(EVENT_TYPES, type)} recorded at ${formatTime(ev?.occurred_at || new Date().toISOString(), tz)}${check ? ` · ${check}` : ''}`,
        { type: ev?.verification === 'location_outside' ? 'warning' : 'success' })
      onClocked?.()
    } catch (e) {
      console.error('[my-hr] clocking failed', e)
      setError(hrErrorMessage(e))
    } finally {
      setBusy('')
    }
  }

  return (
    <Card style={{ padding: theme.layout.panelPadding.default, marginBottom: theme.layout.stackGap }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', alignItems: 'center' }}>
        <div>
          <div style={{ fontSize: 12, fontWeight: 700, color: theme.gray500, textTransform: 'uppercase' }}>{formatDate(s.today)}</div>
          <div aria-live='polite' style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
            <StatusPill map={STATE} value={s.state} />
            {s.since && s.state !== 'out' && <Muted>since {formatTime(s.since, tz)}</Muted>}
          </div>
          <div style={{ marginTop: 6, fontSize: 13.5 }}>
            {s.shift ? <>Today’s shift: <strong>{s.shift.name}</strong>, {String(s.shift.start_time).slice(0, 5)}–{String(s.shift.end_time).slice(0, 5)}</> : <Muted>No shift scheduled today.</Muted>}
          </div>
        </div>
        {canClock && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {(ACTIONS[s.state] || ACTIONS.out).map(([type, label, variant]) => {
              const Btn = variant === 'danger' ? RedBtn : variant === 'ghost' ? GhostBtn : TealBtn
              return <Btn key={type} onClick={() => clock(type)} disabled={!!busy} style={{ minHeight: 48, minWidth: 120 }}>{busy === type ? 'Recording…' : label}</Btn>
            })}
          </div>
        )}
      </div>
      {!canClock && (
        <p style={{ margin: '12px 0 0', fontSize: 13 }}>
          {s.allow_mobile === false ? 'Clocking from a phone or computer is turned off for this business. Use the clocking terminal.' : 'Clocking is not available while your employment is not active.'}
        </p>
      )}
      {canClock && <p style={{ margin: '10px 0 0', fontSize: 12.5, color: theme.gray500 }}>
        The time recorded is CareHub’s, not your phone’s. {s.require_location ? 'Your location is checked against your workplace.' : 'If you allow it, your location is checked against your workplace.'}
      </p>}
      <FormError message={error} />
      {(s.events || []).length > 0 && (
        <ul aria-label='Today’s clockings' style={{ listStyle: 'none', padding: 0, margin: '12px 0 0', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {s.events.map((e) => (
            <li key={e.id}><Pill label={`${labelOf(EVENT_TYPES, e.event_type)} ${formatTime(e.occurred_at, tz)}`} type={e.verification === 'location_outside' ? 'amber' : 'gray'} /></li>
          ))}
        </ul>
      )}
    </Card>
  )
}

export function MyCorrections({ employeeId, tz, showToast = () => {}, repo = attendanceRepository, refreshKey = 0 }) {
  const list = useResource(() => repo.myCorrections(employeeId), [employeeId, repo, refreshKey])
  const [busy, setBusy] = useState('')
  async function withdraw(c) {
    setBusy(c.id)
    try { await repo.cancelCorrection(c.id); showToast('Request withdrawn.'); list.reload() } catch (e) { console.error('[my-hr] withdraw', e); showToast(hrErrorMessage(e), { type: 'error' }) } finally { setBusy('') }
  }
  return (
    <Section title='My correction requests'>
      <ResourceView resource={list} loadingText='Loading requests…'>
        {(rows) => (
          <DataTable rows={rows || []} pageSize={10} empty={<Muted>No requests. If a clocking is missing or wrong, open the day in your timesheet and request a correction.</Muted>} columns={[
            { key: 'work_date', label: 'Day', render: (c) => formatDate(c.work_date) },
            { key: 'kind', label: 'Change', render: (c) => describeCorrection(c, tz, formatTime) },
            { key: 'status', label: 'Status', render: (c) => <StatusPill map={CORRECTION_STATUS} value={c.status} /> },
            { key: 'decision_note', label: 'Note', render: (c) => c.decision_note || '—' },
          ]} actions={(c) => (c.status === 'pending' ? <GhostBtn onClick={() => withdraw(c)} disabled={busy === c.id}>{busy === c.id ? 'Withdrawing…' : 'Withdraw'}</GhostBtn> : null)} />
        )}
      </ResourceView>
    </Section>
  )
}

export default function MyAttendance({ status, onClocked, showToast, repo = attendanceRepository }) {
  const [refreshKey, setRefreshKey] = useState(0)
  const tz = status.timezone || 'Africa/Lagos'
  return (
    <>
      <ClockCard status={status} onClocked={onClocked} showToast={showToast} repo={repo} />
      {/* Re-read after each clocking (the number of today's entries changes). */}
      <Timesheet key={(status.events || []).length} businessId={status.business_id} tz={tz} today={status.today} employeeId={status.employee_id} canRequest selfMode repo={repo}
        title='My timesheet' showToast={showToast} onRequested={() => setRefreshKey((k) => k + 1)} />
      <MyCorrections employeeId={status.employee_id} tz={tz} showToast={showToast} repo={repo} refreshKey={refreshKey} />
    </>
  )
}
