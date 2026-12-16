// Attendance setup for those who manage attendance: the rules, workplaces, shifts, who works which shift (patterns
// and one-day roster changes) and registered terminals. Nothing is deleted: locations, shifts and terminals are
// switched off, patterns are ended, roster changes are cancelled, so past timesheets keep meaning what they meant.
// Row level security (canManageAttendance) and attendance_setup_guard check every write.
import { useState } from 'react'
import { DataTable, GhostBtn, Inp, Pill, Sel, TealBtn, Toggle } from '../../../components/ui'
import { addDays, formatDate, hrErrorMessage } from '../../hr/services/hrService'
import { theme } from '../../../styles/theme'
import { FormDialog, FormError, Grid, Muted, ResourceView, Section, useResource } from '../../hr/components/common'
import { attendanceRepository } from '../repositories/attendanceRepository'
import { WEEKDAYS, currentPosition, locationProblems, shiftHours, shiftProblems } from '../services/attendanceService'

const active = (v) => <Pill label={v ? 'In use' : 'Switched off'} type={v ? 'green' : 'gray'} />

export default function SetupPanel({ businessId, today, directory, showToast = () => {}, repo = attendanceRepository }) {
  const data = useResource(async () => {
    const [settings, locations, shifts] = await Promise.all([repo.settings(businessId), repo.locations(businessId), repo.shifts(businessId)])
    return { settings, locations: locations || [], shifts: shifts || [] }
  }, [businessId, repo])
  return (
    <ResourceView resource={data} loadingText='Loading attendance setup…'>
      {(d) => (
        <>
          <Rules businessId={businessId} settings={d.settings} repo={repo} showToast={showToast} onSaved={data.reload} />
          <Locations businessId={businessId} rows={d.locations} repo={repo} showToast={showToast} onSaved={data.reload} />
          <Shifts businessId={businessId} rows={d.shifts} repo={repo} showToast={showToast} onSaved={data.reload} />
          <Patterns businessId={businessId} today={today} directory={directory} shifts={d.shifts} locations={d.locations} repo={repo} showToast={showToast} />
          <Roster businessId={businessId} today={today} directory={directory} shifts={d.shifts} repo={repo} showToast={showToast} />
          <Terminals businessId={businessId} locations={d.locations} repo={repo} showToast={showToast} />
        </>
      )}
    </ResourceView>
  )
}

function Rules({ businessId, settings, repo, showToast, onSaved }) {
  const initial = { allow_mobile: true, require_location: false, default_grace_minutes: 10, overtime_after_minutes: 0, max_session_hours: 16, ...(settings || {}) }
  const [f, setF] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }))
  const bad = !(Number(f.default_grace_minutes) >= 0 && Number(f.default_grace_minutes) <= 240) || !(Number(f.overtime_after_minutes) >= 0 && Number(f.overtime_after_minutes) <= 600)
    || !(Number(f.max_session_hours) >= 4 && Number(f.max_session_hours) <= 36)
  async function save() {
    if (bad) { setError('Check the numbers: grace 0–240 minutes, overtime after 0–600 minutes, longest session 4–36 hours.'); return }
    setBusy(true); setError('')
    try { await repo.saveSettings(businessId, f); showToast('Attendance rules saved.'); onSaved() } catch (e) { console.error('[attendance] rules', e); setError(hrErrorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <Section title='Rules' description='How clocking works for everyone in this business. Shifts can set their own grace period.'
      actions={<TealBtn onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save rules'}</TealBtn>}>
      <Toggle label='Clock in from a phone or computer' desc='Off: only terminals record clockings.' value={!!f.allow_mobile} onChange={set('allow_mobile')} />
      <Toggle label='Require the location when clocking from a phone' desc='Clockings without a position are refused. Clockings away from the workplace are recorded and flagged, not refused.' value={!!f.require_location} onChange={set('require_location')} />
      <div style={{ marginTop: 12 }}>
        <Grid min={180}>
          <Inp label='Grace before counting late (min)' type='number' min={0} max={240} value={String(f.default_grace_minutes)} onChange={set('default_grace_minutes')} />
          <Inp label='Overtime after the shift (min)' type='number' min={0} max={600} value={String(f.overtime_after_minutes)} onChange={set('overtime_after_minutes')} helperText='Minutes beyond the shift before overtime counts.' />
          <Inp label='Longest session (hours)' type='number' min={4} max={36} value={String(f.max_session_hours)} onChange={set('max_session_hours')} helperText='A clock-in left open longer is shown as a missing clock-out.' />
        </Grid>
      </div>
      <FormError message={error} />
    </Section>
  )
}

function Locations({ businessId, rows, repo, showToast, onSaved }) {
  const [edit, setEdit] = useState(null)
  const [problems, setProblems] = useState({})
  const [locating, setLocating] = useState('')
  const set = (k) => (v) => setEdit((x) => ({ ...x, [k]: v }))
  async function here() {
    setLocating('Finding your position…')
    const p = await currentPosition()
    if (!p) { setLocating('Your position is not available. Enter it by hand or allow location access.'); return }
    setEdit((x) => ({ ...x, latitude: p.latitude.toFixed(6), longitude: p.longitude.toFixed(6) }))
    setLocating(`Position set (accurate to about ${Math.round(p.accuracy)} m).`)
  }
  return (
    <Section title='Workplaces' description='Where people clock in. With a position and radius, phone clockings are checked against it.'
      actions={<GhostBtn onClick={() => { setProblems({}); setLocating(''); setEdit({ name: '', address: '', latitude: '', longitude: '', radius_m: 150, active: true }) }}>Add workplace</GhostBtn>}>
      <DataTable rows={rows} empty={<Muted>No workplaces yet. Clockings are recorded without a location check.</Muted>} columns={[
        { key: 'name', label: 'Name' }, { key: 'address', label: 'Address', render: (l) => l.address || '—' },
        { key: 'latitude', label: 'Location check', render: (l) => (l.latitude == null ? <Muted>No position</Muted> : `Within ${l.radius_m} m`) },
        { key: 'active', label: 'Status', render: (l) => active(l.active) },
      ]} actions={(l) => <GhostBtn onClick={() => { setProblems({}); setLocating(''); setEdit({ ...l, latitude: l.latitude ?? '', longitude: l.longitude ?? '' }) }}>Edit</GhostBtn>} />
      <FormDialog show={!!edit} title={edit?.id ? 'Edit workplace' : 'Add workplace'} onClose={() => setEdit(null)}
        onSubmit={async () => {
          const p = locationProblems(edit); setProblems(p)
          if (Object.keys(p).length) return false
          await repo.saveLocation(businessId, edit, edit.id); showToast('Workplace saved.'); onSaved(); return true
        }}>
        {edit && (
          <>
            <Grid>
              <Inp label='Name' value={edit.name} onChange={set('name')} error={problems.name} />
              <Inp label='Address' value={edit.address || ''} onChange={set('address')} />
              <Inp label='Latitude' value={String(edit.latitude ?? '')} onChange={set('latitude')} error={problems.latitude} inputMode='decimal' />
              <Inp label='Longitude' value={String(edit.longitude ?? '')} onChange={set('longitude')} error={problems.longitude} inputMode='decimal' />
              <Inp label='Radius (metres)' type='number' min={25} max={5000} value={String(edit.radius_m)} onChange={set('radius_m')} error={problems.radius_m} />
            </Grid>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
              <GhostBtn type='button' onClick={here}>Use my current position</GhostBtn>
              {locating && <span role='status' style={{ fontSize: 12.5 }}>{locating}</span>}
            </div>
            {edit.id && <Toggle label='In use' desc='Switched off: no longer offered; past clockings keep it.' value={edit.active !== false} onChange={set('active')} />}
          </>
        )}
      </FormDialog>
    </Section>
  )
}

function Shifts({ businessId, rows, repo, showToast, onSaved }) {
  const [edit, setEdit] = useState(null)
  const [problems, setProblems] = useState({})
  const set = (k) => (v) => setEdit((x) => ({ ...x, [k]: v }))
  const toggleDay = (n) => setEdit((x) => ({ ...x, working_days: x.working_days.includes(n) ? x.working_days.filter((d) => d !== n) : [...x.working_days, n].sort() }))
  return (
    <Section title='Shifts' description='Working hours. A shift that ends before it starts runs overnight into the next day.'
      actions={<GhostBtn onClick={() => { setProblems({}); setEdit({ name: '', start_time: '08:00', end_time: '17:00', unpaid_break_minutes: 60, grace_minutes: '', working_days: [1, 2, 3, 4, 5], active: true }) }}>Add shift</GhostBtn>}>
      <DataTable rows={rows} empty={<Muted>No shifts yet. Without a shift, time is recorded but lateness and absence are not worked out.</Muted>} columns={[
        { key: 'name', label: 'Shift' }, { key: 'start_time', label: 'Hours', render: shiftHours },
        { key: 'working_days', label: 'Days', render: (s) => WEEKDAYS.filter(([n]) => (s.working_days || []).includes(n)).map(([, l]) => l).join(' ') },
        { key: 'unpaid_break_minutes', label: 'Unpaid break', render: (s) => `${s.unpaid_break_minutes} min` },
        { key: 'active', label: 'Status', render: (s) => active(s.active) },
      ]} actions={(s) => <GhostBtn onClick={() => { setProblems({}); setEdit({ ...s, start_time: String(s.start_time).slice(0, 5), end_time: String(s.end_time).slice(0, 5), grace_minutes: s.grace_minutes ?? '' }) }}>Edit</GhostBtn>} />
      <FormDialog show={!!edit} title={edit?.id ? 'Edit shift' : 'Add shift'} onClose={() => setEdit(null)}
        onSubmit={async () => {
          const p = shiftProblems(edit); setProblems(p)
          if (Object.keys(p).length) return false
          await repo.saveShift(businessId, edit, edit.id); showToast('Shift saved.'); onSaved(); return true
        }}>
        {edit && (
          <>
            {edit.id && <p style={{ marginTop: 0, fontSize: 13 }}>Changing the hours changes how past days on this shift are worked out. To change hours from a date, add a new shift and move people to it.</p>}
            <Grid>
              <Inp label='Name' value={edit.name} onChange={set('name')} error={problems.name} />
              <Inp label='Starts' type='time' value={edit.start_time} onChange={set('start_time')} error={problems.start_time} />
              <Inp label='Ends' type='time' value={edit.end_time} onChange={set('end_time')} error={problems.end_time} />
              <Inp label='Unpaid break (min)' type='number' min={0} max={240} value={String(edit.unpaid_break_minutes)} onChange={set('unpaid_break_minutes')} error={problems.unpaid_break_minutes} />
              <Inp label='Grace (min)' type='number' min={0} max={240} value={String(edit.grace_minutes ?? '')} onChange={set('grace_minutes')} error={problems.grace_minutes} helperText='Empty: the business rule.' />
            </Grid>
            <fieldset style={{ border: 0, padding: 0, margin: '12px 0 0' }}>
              <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Working days</legend>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {WEEKDAYS.map(([n, l]) => (
                  <label key={n} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 44, padding: '0 8px', fontSize: 13 }}>
                    <input type='checkbox' checked={edit.working_days.includes(n)} onChange={() => toggleDay(n)} /> {l}
                  </label>
                ))}
              </div>
              {problems.working_days && <div role='alert' style={{ fontSize: 12, color: theme.danger }}>{problems.working_days}</div>}
            </fieldset>
            {edit.id && <Toggle label='In use' desc='Switched off: not offered for new patterns; people already on it keep it until moved.' value={edit.active !== false} onChange={set('active')} />}
          </>
        )}
      </FormDialog>
    </Section>
  )
}

function Patterns({ businessId, today, directory, shifts, locations, repo, showToast }) {
  const list = useResource(() => repo.schedules(businessId), [businessId, repo])
  const [assign, setAssign] = useState(null)
  const [ending, setEnding] = useState(null)
  const [problems, setProblems] = useState({})
  const shiftName = (id) => shifts.find((s) => s.id === id)?.name || '—'
  const placeName = (id) => locations.find((l) => l.id === id)?.name || 'Any'
  const current = (list.data || []).filter((s) => !s.effective_to || s.effective_to >= today)
  return (
    <Section title='Who works which shift' description='A pattern applies from a date until it is ended or replaced. Starting a new one ends the previous one the day before.'
      actions={<GhostBtn onClick={() => { setProblems({}); setAssign({ employee_id: '', shift_id: '', location_id: '', from: today }) }} disabled={!shifts.some((s) => s.active)}>Assign a shift</GhostBtn>}>
      <ResourceView resource={list} loadingText='Loading shift patterns…'>
        {() => (
          <DataTable rows={current} pageSize={25} empty={<Muted>Nobody has a shift pattern yet.</Muted>} columns={[
            { key: 'employee_id', label: 'Employee', render: (s) => directory.name(s.employee_id) },
            { key: 'shift_id', label: 'Shift', render: (s) => shiftName(s.shift_id) },
            { key: 'location_id', label: 'Workplace', render: (s) => placeName(s.location_id) },
            { key: 'effective_from', label: 'From', render: (s) => formatDate(s.effective_from) },
            { key: 'effective_to', label: 'Until', render: (s) => (s.effective_to ? formatDate(s.effective_to) : 'Ongoing') },
          ]} actions={(s) => (!s.effective_to ? <GhostBtn onClick={() => setEnding({ ...s, to: today })}>End</GhostBtn> : null)} />
        )}
      </ResourceView>
      <FormDialog show={!!assign} title='Assign a shift' onClose={() => setAssign(null)} submitLabel='Assign'
        onSubmit={async () => {
          const p = {}
          if (!assign.employee_id) p.employee_id = 'Choose the employee'
          if (!assign.shift_id) p.shift_id = 'Choose the shift'
          if (!assign.from) p.from = 'Choose the first day'
          setProblems(p)
          if (Object.keys(p).length) return false
          await repo.assignSchedule(assign.employee_id, assign.shift_id, assign.location_id, assign.from)
          showToast('Shift assigned.'); list.reload(); return true
        }}>
        {assign && (
          <Grid>
            <Sel label='Employee' value={assign.employee_id} onChange={(v) => setAssign((a) => ({ ...a, employee_id: v }))} options={directory.options()} placeholder='Choose…' error={problems.employee_id} />
            <Sel label='Shift' value={assign.shift_id} onChange={(v) => setAssign((a) => ({ ...a, shift_id: v }))} options={shifts.filter((s) => s.active).map((s) => ({ value: s.id, label: `${s.name} · ${shiftHours(s)}` }))} placeholder='Choose…' error={problems.shift_id} />
            <Sel label='Workplace' value={assign.location_id} onChange={(v) => setAssign((a) => ({ ...a, location_id: v }))} options={locations.filter((l) => l.active).map((l) => ({ value: l.id, label: l.name }))} placeholder='Any workplace' />
            <Inp label='From' type='date' value={assign.from} onChange={(v) => setAssign((a) => ({ ...a, from: v }))} error={problems.from} />
          </Grid>
        )}
      </FormDialog>
      <FormDialog show={!!ending} title='End shift pattern' onClose={() => setEnding(null)} submitLabel='End pattern'
        onSubmit={async () => {
          if (!ending.to || ending.to < ending.effective_from) throw new Error('The last day cannot be before the pattern started')
          await repo.endSchedule(ending.id, ending.to); showToast('Shift pattern ended.'); list.reload(); return true
        }}>
        {ending && (
          <>
            <p style={{ marginTop: 0 }}>{directory.name(ending.employee_id)} on {shiftName(ending.shift_id)}, from {formatDate(ending.effective_from)}.</p>
            <Inp label='Last day' type='date' value={ending.to} min={ending.effective_from} onChange={(v) => setEnding((x) => ({ ...x, to: v }))} />
          </>
        )}
      </FormDialog>
    </Section>
  )
}

function Roster({ businessId, today, directory, shifts, repo, showToast }) {
  const [range, setRange] = useState({ from: today, to: addDays(today, 13) })
  const list = useResource(() => (range.from && range.to && range.from <= range.to ? repo.roster(businessId, range.from, range.to) : Promise.resolve([])), [businessId, range.from, range.to, repo])
  const [add, setAdd] = useState(null)
  const [problems, setProblems] = useState({})
  const [busy, setBusy] = useState('')
  async function cancel(r) {
    setBusy(r.id)
    try { await repo.cancelRoster(r.id); showToast('Roster change cancelled. The usual pattern applies.'); list.reload() } catch (e) { console.error('[attendance] roster cancel', e); showToast(hrErrorMessage(e), { type: 'error' }) } finally { setBusy('') }
  }
  return (
    <Section title='Roster changes' description='One-day changes to the usual pattern: a different shift, or a day off. The employee is notified.'
      actions={<GhostBtn onClick={() => { setProblems({}); setAdd({ employee_id: '', date: today, shift_id: '', note: '' }) }}>Add a change</GhostBtn>}>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <Inp label='From' type='date' value={range.from} onChange={(v) => setRange((r) => ({ ...r, from: v }))} />
        <Inp label='To' type='date' value={range.to} onChange={(v) => setRange((r) => ({ ...r, to: v }))} />
      </div>
      <ResourceView resource={list} loadingText='Loading roster…'>
        {(rows) => (
          <DataTable rows={rows || []} pageSize={25} empty={<Muted>No changes in this period.</Muted>} columns={[
            { key: 'work_date', label: 'Day', render: (r) => formatDate(r.work_date) },
            { key: 'employee_id', label: 'Employee', render: (r) => directory.name(r.employee_id) },
            { key: 'shift_id', label: 'Works', render: (r) => (r.shift_id ? shifts.find((s) => s.id === r.shift_id)?.name || 'Shift' : <Pill label='Day off' type='gray' />) },
            { key: 'note', label: 'Note', render: (r) => r.note || '—' },
          ]} actions={(r) => <GhostBtn onClick={() => cancel(r)} disabled={busy === r.id}>{busy === r.id ? 'Cancelling…' : 'Cancel'}</GhostBtn>} />
        )}
      </ResourceView>
      <FormDialog show={!!add} title='Add a roster change' onClose={() => setAdd(null)} submitLabel='Add'
        onSubmit={async () => {
          const p = {}
          if (!add.employee_id) p.employee_id = 'Choose the employee'
          if (!add.date) p.date = 'Choose the day'
          setProblems(p)
          if (Object.keys(p).length) return false
          await repo.addRoster(add.employee_id, add.date, add.shift_id, add.note.trim()); showToast('Roster change added.'); list.reload(); return true
        }}>
        {add && (
          <Grid>
            <Sel label='Employee' value={add.employee_id} onChange={(v) => setAdd((a) => ({ ...a, employee_id: v }))} options={directory.options()} placeholder='Choose…' error={problems.employee_id} />
            <Inp label='Day' type='date' value={add.date} onChange={(v) => setAdd((a) => ({ ...a, date: v }))} error={problems.date} />
            <Sel label='Works' value={add.shift_id} onChange={(v) => setAdd((a) => ({ ...a, shift_id: v }))} options={shifts.filter((s) => s.active).map((s) => ({ value: s.id, label: `${s.name} · ${shiftHours(s)}` }))} placeholder='Day off' />
            <Inp label='Note' value={add.note} onChange={(v) => setAdd((a) => ({ ...a, note: v }))} />
          </Grid>
        )}
      </FormDialog>
    </Section>
  )
}

function Terminals({ businessId, locations, repo, showToast }) {
  const list = useResource(() => repo.devices(businessId), [businessId, repo])
  const [edit, setEdit] = useState(null)
  const [problems, setProblems] = useState({})
  const set = (k) => (v) => setEdit((x) => ({ ...x, [k]: v }))
  return (
    <Section title='Clocking terminals'
      description='Register a fingerprint, card or kiosk terminal so its clockings can be accepted. Terminals send clockings server to server through the CareHub terminal integration, matched by employee number; nothing connects to hardware from this screen, and a terminal that is not registered here is refused.'
      actions={<GhostBtn onClick={() => { setProblems({}); setEdit({ name: '', kind: 'terminal', external_ref: '', location_id: '', active: true }) }}>Register terminal</GhostBtn>}>
      <ResourceView resource={list} loadingText='Loading terminals…'>
        {(rows) => (
          <DataTable rows={rows || []} empty={<Muted>No terminals registered. People clock in from their phones.</Muted>} columns={[
            { key: 'name', label: 'Name' }, { key: 'kind', label: 'Type', render: (t) => (t.kind === 'kiosk' ? 'Shared kiosk' : 'Terminal') },
            { key: 'external_ref', label: 'Serial / ID' },
            { key: 'location_id', label: 'Workplace', render: (t) => locations.find((l) => l.id === t.location_id)?.name || '—' },
            { key: 'active', label: 'Status', render: (t) => active(t.active) },
          ]} actions={(t) => <GhostBtn onClick={() => { setProblems({}); setEdit({ ...t, location_id: t.location_id || '' }) }}>Edit</GhostBtn>} />
        )}
      </ResourceView>
      <FormDialog show={!!edit} title={edit?.id ? 'Edit terminal' : 'Register terminal'} onClose={() => setEdit(null)}
        onSubmit={async () => {
          const p = {}
          if (!edit.name.trim()) p.name = 'Name the terminal'
          if (!edit.external_ref.trim()) p.external_ref = "Enter the terminal's serial number or ID"
          setProblems(p)
          if (Object.keys(p).length) return false
          await repo.saveDevice(businessId, edit, edit.id); showToast('Terminal saved.'); list.reload(); return true
        }}>
        {edit && (
          <>
            <Grid>
              <Inp label='Name' value={edit.name} onChange={set('name')} error={problems.name} />
              <Sel label='Type' value={edit.kind} onChange={(v) => set('kind')(v || 'terminal')} options={[{ value: 'terminal', label: 'Terminal' }, { value: 'kiosk', label: 'Shared kiosk' }]} placeholder='Terminal' />
              <Inp label='Serial number or ID' value={edit.external_ref} onChange={set('external_ref')} error={problems.external_ref} />
              <Sel label='Workplace' value={edit.location_id} onChange={set('location_id')} options={locations.map((l) => ({ value: l.id, label: l.name }))} placeholder='None' />
            </Grid>
            {edit.id && <Toggle label='In use' desc='Switched off: its clockings are refused.' value={edit.active !== false} onChange={set('active')} />}
          </>
        )}
      </FormDialog>
    </Section>
  )
}
