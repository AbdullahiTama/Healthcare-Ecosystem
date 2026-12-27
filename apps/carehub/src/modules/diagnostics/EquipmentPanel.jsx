import { useState } from 'react'
import { Plus, Wrench } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Inp, Sel, Textarea, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState, Modal } from '../../components/ui'
import { todayDate } from '../../lib/utils'
import { useLoad, muted, grid } from '../hospital/nursing/shared'
import { dueState, EQUIPMENT_STATUS, EQUIPMENT_TONE, EVENT_LABEL } from './service'
import { useAction, listStyle, Note } from './shared'
import DiagnosticFiles from './DiagnosticFiles'

const BLANK = { id: '', name: '', manufacturer: '', model: '', serial_no: '', installed_on: '', service_provider: '', location: '', modality: '', maintenance_due: '', calibration_due: '', notes: '' }
const FIELDS = Object.keys(BLANK)

export default function EquipmentPanel({ kind, businessId, canConfigure, details = false, repository, toast }) {
  const load = useLoad(() => repository.equipment(businessId, kind), `${businessId}/${kind}`, { label: 'Equipment' })
  const [form, setForm] = useState(null)
  const [entry, setEntry] = useState(null) // { equipment, event, done_on, next_due, status, note }
  const [open, setOpen] = useState(null)
  const { busy, run } = useAction(toast)
  const today = todayDate()
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const setE = (k) => (v) => setEntry((f) => ({ ...f, [k]: v }))

  async function save() {
    if (!form.name.trim()) { toast('Enter the equipment\'s name.', { type: 'warning' }); return }
    if (await run(() => repository.saveEquipment(businessId, { ...form, kind }), 'Saved.') !== undefined) { setForm(null); load.reload() }
  }
  async function record() {
    const { equipment, ...e } = entry
    if ((e.event === 'fault' || e.event === 'note') && !e.note.trim()) { toast('Enter a note.', { type: 'warning' }); return }
    if (e.event === 'status' && !e.status) { toast('Choose the new status.', { type: 'warning' }); return }
    if (await run(() => repository.recordEquipmentEvent(equipment.id, e), 'Recorded.') !== undefined) { setEntry(null); setOpen(null); load.reload() }
  }
  const due = (label, date) => date && <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>{label} {date}
    {dueState(date, today) === 'overdue' && <Pill label={`${label} overdue`} type='red' />}{dueState(date, today) === 'soon' && <Pill label='Due soon' type='amber' />}</span>

  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  return (
    <div>
      {canConfigure && <div style={{ marginBottom: 12 }}><TealBtn onClick={() => setForm(BLANK)}><Plus size={14} aria-hidden='true' /> New equipment</TealBtn></div>}
      {!load.data.length && <Empty icon={<Wrench size={40} />} message={canConfigure ? 'Add your equipment to follow its maintenance and calibration.' : 'No equipment is listed yet.'} />}
      <ul style={listStyle} aria-label='Equipment'>
        {load.data.map((q) => (
          <li key={q.id}>
            <Card style={{ padding: '14px 16px', display: 'grid', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div><strong style={{ color: theme.navy }}>{q.name}</strong> <Pill label={EQUIPMENT_STATUS[q.status]} type={EQUIPMENT_TONE[q.status]} />
                  <div style={muted}>{[q.manufacturer, q.model, q.serial_no && `serial ${q.serial_no}`, q.location, q.modality, q.installed_on && `installed ${q.installed_on}`, q.service_provider && `serviced by ${q.service_provider}`].filter(Boolean).join(' · ')}</div></div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <GhostBtn onClick={() => setEntry({ equipment: q, event: 'maintenance', done_on: today, next_due: '', status: '', note: '' })} aria-label={`Record work on ${q.name}`}>Record</GhostBtn>
                  <GhostBtn onClick={() => setOpen(open === q.id ? null : q.id)} aria-expanded={open === q.id} aria-label={details ? `History and documents of ${q.name}` : `History of ${q.name}`}>{details ? 'History and documents' : 'History'}</GhostBtn>
                  {canConfigure && <GhostBtn onClick={() => setForm(Object.fromEntries(FIELDS.map((k) => [k, q[k] || ''])))} aria-label={`Edit ${q.name}`}>Edit</GhostBtn>}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12.5, color: theme.navy }}>{due('Maintenance', q.maintenance_due)}{due('Calibration', q.calibration_due)}</div>
              {open === q.id && <History equipmentId={q.id} repository={repository} />}
              {open === q.id && details && <DiagnosticFiles kind='equipment' subjectId={q.id} title='Documents' of={q.name} canAdd toast={toast} repository={repository} />}
            </Card>
          </li>
        ))}
      </ul>
      <Note>An overdue date is a reminder; it does not stop work. {kind === 'imaging' ? 'Equipment that is not in service cannot be booked.' : ''}</Note>

      <Modal show={!!form} onClose={() => { if (!busy) setForm(null) }} title={form?.id ? 'Edit equipment' : 'New equipment'}
        footer={<><GhostBtn onClick={() => setForm(null)} disabled={busy}>Cancel</GhostBtn><TealBtn onClick={save} disabled={busy}>Save</TealBtn></>}>
        {form && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Inp id='eq-name' label='Name *' value={form.name} onChange={set('name')} />
            <div style={grid(160)}>
              {details && <Inp id='eq-manufacturer' label='Manufacturer' value={form.manufacturer} onChange={set('manufacturer')} />}
              <Inp id='eq-model' label='Model' value={form.model} onChange={set('model')} />
              <Inp id='eq-serial' label='Serial number' value={form.serial_no} onChange={set('serial_no')} />
              <Inp id='eq-location' label='Location' value={form.location} onChange={set('location')} />
              {kind === 'imaging' && <Inp id='eq-modality' label='Modality' value={form.modality} onChange={set('modality')} />}
              {details && <Inp id='eq-installed' label='Installed on' type='date' max={today} value={form.installed_on} onChange={set('installed_on')} />}
              {details && <Inp id='eq-provider' label='Service provider' value={form.service_provider} onChange={set('service_provider')} placeholder='Who maintains it' />}
              <Inp id='eq-maint' label='Next maintenance' type='date' value={form.maintenance_due} onChange={set('maintenance_due')} />
              <Inp id='eq-cal' label='Next calibration' type='date' value={form.calibration_due} onChange={set('calibration_due')} />
            </div>
            <Textarea id='eq-notes' label='Notes' rows={2} value={form.notes} onChange={set('notes')} />
          </div>
        )}
      </Modal>
      <Modal show={!!entry} onClose={() => { if (!busy) setEntry(null) }} title={`Record: ${entry?.equipment.name || ''}`}
        footer={<><GhostBtn onClick={() => setEntry(null)} disabled={busy}>Cancel</GhostBtn><TealBtn onClick={record} disabled={busy}>Record</TealBtn></>}>
        {entry && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Sel id='ev-kind' label='What *' value={entry.event} onChange={setE('event')} options={Object.entries(EVENT_LABEL).map(([value, label]) => ({ value, label }))} />
            <div style={grid(160)}>
              <Inp id='ev-on' label='Date' type='date' value={entry.done_on} onChange={setE('done_on')} />
              {['maintenance', 'calibration'].includes(entry.event) && <Inp id='ev-next' label='Next one due' type='date' value={entry.next_due} onChange={setE('next_due')} />}
              <Sel id='ev-status' label='Status now' value={entry.status} onChange={setE('status')} placeholder='No change' options={Object.entries(EQUIPMENT_STATUS).map(([value, label]) => ({ value, label }))} />
            </div>
            <Textarea id='ev-note' label='Note' rows={2} value={entry.note} onChange={setE('note')} />
          </div>
        )}
      </Modal>
    </div>
  )
}

function History({ equipmentId, repository }) {
  const load = useLoad(() => repository.equipmentEvents(equipmentId), equipmentId, { label: 'Equipment' })
  if (load.status === 'loading') return <div style={muted}>Loading history…</div>
  if (load.status === 'error') return <div role='alert' style={muted}>{load.error}</div>
  if (!load.data.length) return <div style={muted}>Nothing recorded yet.</div>
  return (
    <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: theme.navy }}>
      {load.data.map((e) => <li key={e.id}>{e.done_on} · {EVENT_LABEL[e.event]}{e.to_status !== e.from_status ? ` · now ${EQUIPMENT_STATUS[e.to_status]?.toLowerCase()}` : ''}{e.next_due ? ` · next ${e.next_due}` : ''}{e.note ? ` · ${e.note}` : ''} · {e.by_name || 'CareHub'}</li>)}
    </ol>
  )
}
