import { useState } from 'react'
import { Pill as PillIcon } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Input, Select, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { shortTime, instantFromLocal } from '../services/radiology'
import { MAR_OUTCOMES, MAR_TONE, label, chartableReason, administrationProblem } from '../services/extended'
import { useLoad, sectionTitle, muted, grid } from '../nursing/shared'

// The medication administration record of a stay (carehub_20270220): each ward prescription item as the doctor
// prescribed it and the pharmacy supplied it, with every dose charted. Charting never changes the prescription or
// stock; a wrong entry is marked entered in error, never edited. The pharmacy reads it; nursing and doctors chart.

export default function MedicationChart({ admissionId, repository, notify }) {
  const chart = useLoad(() => repository.medicationChart(admissionId), admissionId, { label: 'Medication chart' })
  const [open, setOpen] = useState('')
  if (chart.status === 'loading') return <Loading />
  if (chart.status === 'error') return <ErrorState message={chart.error} onRetry={chart.reload} />
  const items = chart.data?.items || []
  return (
    <Card style={{ padding: 16 }}>
      <h2 style={{ ...sectionTitle, margin: 0 }}>Medication chart</h2>
      <div style={muted}>Ward prescriptions only. Prescribing stays with the doctor and supply with the pharmacy.</div>
      {items.length === 0 && <Empty icon={<PillIcon size={36} />} message='No ward prescriptions for this stay.' />}
      <ul style={{ listStyle: 'none', margin: '10px 0 0', padding: 0, display: 'grid', gap: 10 }}>
        {items.map((it) => (
          <li key={it.item_id} style={{ border: `1px solid ${theme.border}`, borderRadius: 10, padding: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ color: theme.navy }}>{it.medicine_name}{it.strength ? ` ${it.strength}` : ''}</strong>
              <Pill label={`Prescription ${String(it.prescription_status).replace(/_/g, ' ')}`} type={['dispensed', 'partially_dispensed'].includes(it.prescription_status) ? 'green' : 'amber'} />
            </div>
            <div style={muted}>{[it.dose, it.route, it.frequency, it.duration].filter(Boolean).join(' · ')}{it.instructions ? ` · ${it.instructions}` : ''} · supplied {it.supplied}{it.quantity ? ` of ${it.quantity}` : ''} · by {it.prescriber}</div>
            {chart.data?.can_chart && (
              chartableReason(it)
                ? <div style={{ ...muted, color: theme.warning }}>{chartableReason(it)}</div>
                : open === it.item_id
                  ? <ChartForm item={it} repository={repository} onCancel={() => setOpen('')} onDone={() => { setOpen(''); notify('Dose charted.'); chart.reload() }} />
                  : <GhostBtn onClick={() => setOpen(it.item_id)}>Chart a dose</GhostBtn>
            )}
            {it.administrations.length > 0 && (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, marginTop: 6 }}>
                <caption style={{ ...muted, textAlign: 'left' }}>Doses charted</caption>
                <thead><tr style={{ textAlign: 'left', color: theme.gray500 }}><th scope='col'>Time</th><th scope='col'>Outcome</th><th scope='col'>Detail</th><th scope='col'>By</th><th scope='col'><span className='sr-only'>Actions</span></th></tr></thead>
                <tbody>
                  {it.administrations.map((m) => (
                    <tr key={m.id} style={{ borderTop: `1px solid ${theme.border}`, textDecoration: m.voided ? 'line-through' : 'none', color: m.voided ? theme.gray500 : theme.navy }}>
                      <td>{shortTime(m.administered_at)}{m.scheduled_for ? ` (due ${shortTime(m.scheduled_for)})` : ''}</td>
                      <td><Pill label={label(MAR_OUTCOMES, m.outcome)} type={MAR_TONE[m.outcome] || 'gray'} /></td>
                      <td>{[m.dose_given, m.route, m.reason].filter(Boolean).join(' · ')}{m.voided ? ` · entered in error: ${m.void_reason}` : ''}</td>
                      <td>{m.by}</td>
                      <td>{!m.voided && chart.data?.can_chart && <VoidButton administration={m} repository={repository} notify={notify} onDone={chart.reload} />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </li>
        ))}
      </ul>
    </Card>
  )
}

function ChartForm({ item, repository, onCancel, onDone }) {
  const [f, setF] = useState({ outcome: 'given', administeredAt: '', scheduledFor: '', dose: item.dose || '', route: item.route || '', reason: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k) => (v) => setF({ ...f, [k]: v })
  async function submit(e) {
    e.preventDefault()
    const problem = administrationProblem(f, item)
    if (problem) { setError(problem); return }
    setBusy(true)
    setError('')
    try {
      await repository.recordAdministration({ itemId: item.item_id, details: { outcome: f.outcome, administered_at: instantFromLocal(f.administeredAt) || null,
        scheduled_for: instantFromLocal(f.scheduledFor) || null, dose_given: f.dose || null, route: f.route || null, reason: f.reason || null } })
      onDone()
    } catch (err) {
      console.error('[MAR] chart failed', err)
      setError(hospitalErrorMessage(err, 'Could not chart the dose. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} aria-label={`Chart a dose of ${item.medicine_name}`} style={{ display: 'grid', gap: 8, marginTop: 8 }}>
      <div style={grid(160)}>
        <Select id={`mar-outcome-${item.item_id}`} label='Outcome' value={f.outcome} onChange={set('outcome')} options={MAR_OUTCOMES} />
        <Input id={`mar-at-${item.item_id}`} label='Time (blank = now)' type='datetime-local' value={f.administeredAt} onChange={set('administeredAt')} />
        <Input id={`mar-due-${item.item_id}`} label='Scheduled dose (optional)' type='datetime-local' value={f.scheduledFor} onChange={set('scheduledFor')} />
        <Input id={`mar-dose-${item.item_id}`} label='Dose given' value={f.dose} onChange={set('dose')} />
        <Input id={`mar-route-${item.item_id}`} label='Route' value={f.route} onChange={set('route')} />
      </div>
      {f.outcome !== 'given' && <Input id={`mar-reason-${item.item_id}`} label='Reason' value={f.reason} onChange={set('reason')} />}
      {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <TealBtn type='submit' disabled={busy}>Chart</TealBtn>
        <GhostBtn onClick={onCancel}>Cancel</GhostBtn>
      </div>
    </form>
  )
}

function VoidButton({ administration, repository, notify, onDone }) {
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(e) {
    e.preventDefault()
    if (!reason.trim()) return
    setBusy(true)
    try {
      await repository.voidAdministration({ administrationId: administration.id, reason: reason.trim() })
      notify('Marked entered in error.')
      onDone()
    } catch (err) {
      console.error('[MAR] void failed', err)
      notify(hospitalErrorMessage(err, 'Could not mark it. Try again.'), { type: 'error' })
    } finally {
      setBusy(false)
    }
  }
  if (!asking) return <GhostBtn onClick={() => setAsking(true)}>Entered in error</GhostBtn>
  return (
    <form onSubmit={submit} aria-label='Entered in error' style={{ display: 'flex', gap: 6, alignItems: 'flex-end', flexWrap: 'wrap' }}>
      <Input id={`void-${administration.id}`} label='Reason' value={reason} onChange={setReason} />
      <TealBtn type='submit' disabled={busy || !reason.trim()}>Mark</TealBtn>
      <GhostBtn onClick={() => setAsking(false)}>Cancel</GhostBtn>
    </form>
  )
}
