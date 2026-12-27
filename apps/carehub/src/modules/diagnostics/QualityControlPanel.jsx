import { useState } from 'react'
import { Plus, ShieldCheck } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Inp, Sel, Textarea, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState, Modal } from '../../components/ui'
import { useLoad, Check, muted, grid } from '../hospital/nursing/shared'
import { qcState, limitsText, QC_LABEL, QC_TONE } from './service'
import { useAction, listStyle, when, Note } from './shared'

const BLANK = { id: '', service_id: '', equipment_id: '', name: '', lot_no: '', expiry_date: '', unit: '', low: '', high: '', valid_hours: '', required: false, active: true }
const formOf = (c) => Object.fromEntries(Object.keys(BLANK).map((k) => [k, typeof BLANK[k] === 'boolean' ? !!c[k] : c[k] != null ? String(c[k]) : '']))

// The laboratory's own controls and limits. The database holds back a release while a required control has no passing,
// recent run.
export default function QualityControlPanel({ businessId, services, canConfigure, repository, toast }) {
  const load = useLoad(async () => {
    const [controls, runs, equipment] = await Promise.all([repository.controls(businessId), repository.runs(businessId), repository.equipment(businessId, 'lab')])
    return { controls: controls || [], runs: runs || [], equipment: equipment || [] }
  }, businessId, { label: 'QualityControl' })
  const [form, setForm] = useState(null)
  const [entry, setEntry] = useState(null) // { control, value, passed, note }
  const [open, setOpen] = useState(null)
  const { busy, run } = useAction(toast)
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const { controls, runs, equipment } = load.data
  const testName = (id) => services.find((s) => s.id === id)?.name || 'Test'

  async function save() {
    if (!form.name.trim() || !form.service_id) { toast('Enter the control\'s name and choose its test.', { type: 'warning' }); return }
    if (await run(() => repository.saveControl(businessId, form), 'Saved.') !== undefined) { setForm(null); load.reload() }
  }
  const measured = (c) => c.low != null || c.high != null
  async function record() {
    const { control, value, passed, note } = entry
    if (measured(control) && (value === '' || !Number.isFinite(Number(value)))) { toast('Enter the value measured.', { type: 'warning' }); return }
    if (!measured(control) && !passed) { toast('Say whether the control passed.', { type: 'warning' }); return }
    const r = await run(() => repository.recordRun({ controlId: control.id, value: value === '' ? null : Number(value), passed: measured(control) ? null : passed === 'yes', note: note.trim() || null }),
      (x) => ((Array.isArray(x) ? x[0] : x)?.passed ? 'Recorded: passed.' : 'Recorded: failed.'))
    if (r !== undefined) { setEntry(null); load.reload() }
  }

  return (
    <div>
      {canConfigure && <div style={{ marginBottom: 12 }}><TealBtn onClick={() => setForm(BLANK)}><Plus size={14} aria-hidden='true' /> New control</TealBtn></div>}
      {!controls.length && <Empty icon={<ShieldCheck size={40} />} message={canConfigure ? 'Add the controls your laboratory runs, with your own limits.' : 'No controls are set up yet.'} />}
      <ul style={listStyle} aria-label='Quality controls'>
        {controls.map((c) => {
          const { state, last } = qcState(c, runs)
          return (
            <li key={c.id}>
              <Card style={{ padding: '14px 16px', display: 'grid', gap: 6, border: `1px solid ${c.required && !['ok', 'off'].includes(state) ? theme.danger : theme.border}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div>
                    <strong style={{ color: theme.navy }}>{testName(c.service_id)}: {c.name}</strong> <Pill label={QC_LABEL[state]} type={QC_TONE[state]} /> {c.required && <Pill label='Needed to release' type='purple' />}
                    <div style={muted}>{[limitsText(c), c.lot_no && `lot ${c.lot_no}`, c.expiry_date && `expires ${c.expiry_date}`, c.valid_hours && `run every ${c.valid_hours} h`,
                      equipment.find((e) => e.id === c.equipment_id)?.name].filter(Boolean).join(' · ')}</div>
                    {last && <div style={muted}>Last run {when(last.run_at)}: {last.value != null ? `${Number(last.value)}, ` : ''}{last.passed ? 'passed' : 'failed'} · {last.by_name}{last.note ? ` · ${last.note}` : ''}</div>}
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {c.active && <TealBtn onClick={() => setEntry({ control: c, value: '', passed: '', note: '' })} aria-label={`Record a run of ${c.name}`}>Record run</TealBtn>}
                    <GhostBtn onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id} aria-label={`Runs of ${c.name}`}>Runs</GhostBtn>
                    {canConfigure && <GhostBtn onClick={() => setForm(formOf(c))} aria-label={`Edit ${c.name}`}>Edit</GhostBtn>}
                  </div>
                </div>
                {open === c.id && (
                  <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: theme.navy }}>
                    {runs.filter((r) => r.control_id === c.id).slice(0, 50).map((r) => (
                      <li key={r.id}>{when(r.run_at)} · {r.value != null ? `${Number(r.value)} (limits ${limitsText(r)}) · ` : ''}{r.passed ? 'passed' : 'failed'}{r.lot_no ? ` · lot ${r.lot_no}` : ''}{r.note ? ` · ${r.note}` : ''} · {r.by_name}</li>
                    ))}
                    {!runs.some((r) => r.control_id === c.id) && <li style={muted}>No run in the last 90 days.</li>}
                  </ol>
                )}
              </Card>
            </li>
          )
        })}
      </ul>
      <Note>Runs cannot be changed or deleted. A control marked "needed to release" holds back that test's results until its last run passed and is recent.</Note>

      <Modal show={!!form} onClose={() => { if (!busy) setForm(null) }} title={form?.id ? 'Edit control' : 'New control'}
        footer={<><GhostBtn onClick={() => setForm(null)} disabled={busy}>Cancel</GhostBtn><TealBtn onClick={save} disabled={busy}>Save</TealBtn></>}>
        {form && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Sel id='qc-test' label='Test *' value={form.service_id} onChange={set('service_id')} options={services.map((s) => ({ value: s.id, label: s.name }))} />
            <Inp id='qc-name' label='Control *' value={form.name} onChange={set('name')} placeholder='e.g. Level 1' />
            <div style={grid(130)}>
              <Inp id='qc-low' label='Lower limit' type='number' step='any' value={form.low} onChange={set('low')} />
              <Inp id='qc-high' label='Upper limit' type='number' step='any' value={form.high} onChange={set('high')} />
              <Inp id='qc-unit' label='Unit' value={form.unit} onChange={set('unit')} />
              <Inp id='qc-hours' label='Run every (hours)' type='number' min='1' value={form.valid_hours} onChange={set('valid_hours')} />
              <Inp id='qc-lot' label='Lot number' value={form.lot_no} onChange={set('lot_no')} />
              <Inp id='qc-exp' label='Expires' type='date' value={form.expiry_date} onChange={set('expiry_date')} />
            </div>
            <div style={muted}>Take the limits from the control's insert or your laboratory's procedure. Without limits, the person says whether it passed.</div>
            <Sel id='qc-eq' label='Equipment' value={form.equipment_id} onChange={set('equipment_id')} options={equipment.map((e) => ({ value: e.id, label: e.name }))} />
            <Check id='qc-req' label='Needed to release this test' checked={form.required} onChange={set('required')} />
            <Check id='qc-act' label='In use' checked={form.active} onChange={set('active')} />
          </div>
        )}
      </Modal>
      <Modal show={!!entry} onClose={() => { if (!busy) setEntry(null) }} title={`Run: ${entry?.control.name || ''}`}
        footer={<><GhostBtn onClick={() => setEntry(null)} disabled={busy}>Cancel</GhostBtn><TealBtn onClick={record} disabled={busy}>Record</TealBtn></>}>
        {entry && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Inp id='run-value' label={`Value${measured(entry.control) ? ' *' : ''}${entry.control.unit ? ` (${entry.control.unit})` : ''}`} type='number' step='any' value={entry.value} onChange={(v) => setEntry((e) => ({ ...e, value: v }))}
              helperText={`Limits: ${limitsText(entry.control)}`} />
            {!measured(entry.control) && <Sel id='run-pass' label='Passed? *' value={entry.passed} onChange={(v) => setEntry((e) => ({ ...e, passed: v }))} options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} />}
            <Textarea id='run-note' label='What was done (needed when it failed)' rows={2} value={entry.note} onChange={(v) => setEntry((e) => ({ ...e, note: v }))} />
          </div>
        )}
      </Modal>
    </div>
  )
}
