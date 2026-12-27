import { useState } from 'react'
import { Plus, Tag } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Inp, Textarea, TealBtn, GhostBtn, Pill, Empty, Modal } from '../../components/ui'
import { fmt } from '../../lib/utils'
import { codeFrom } from '../hospital/services/nursing'
import { Check, useLoad, muted, grid } from '../hospital/nursing/shared'
import ClinicalFormsSetup from '../hospital/ClinicalFormsSetup'
import { KINDS, missingStarters, serviceForm, serviceProblem } from './service'
import { useAction, listStyle, rowStyle, Note } from './shared'

// What the laboratory or imaging sells: name, price, preparation and time. Units and reference ranges are the approved
// clinical definition (Hospital Setup's editor, shown below for the laboratory), joined by the code.

export default function ServicesPanel({ kind, businessId, services, canConfigure, details = false, repository, hospitalRepository, toast, onChanged }) {
  const K = KINDS[kind]
  const [form, setForm] = useState(null)
  const [find, setFind] = useState('')
  const [definitions, setDefinitions] = useState(false)
  const { busy, run } = useAction(toast)
  const machines = useLoad(() => repository.equipment(businessId, 'imaging'), businessId, { label: 'Diagnostics', enabled: details && kind === 'imaging' })
  const machineNames = (s) => (machines.data || []).filter((m) => s.equipment_ids?.includes(m.id)).map((m) => m.name).join(', ')
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const shown = services.filter((s) => [s.name, s.category, s.code].some((v) => String(v || '').toLowerCase().includes(find.trim().toLowerCase())))
  const starters = kind === 'lab' ? missingStarters(services) : []

  async function save() {
    const problem = serviceProblem(form)
    if (problem) { toast(problem, { type: 'warning' }); return }
    const ok = await run(() => repository.saveService(businessId, { ...form, code: form.code || codeFrom(form.name, 60) }), 'Saved.')
    if (ok !== undefined) { setForm(null); onChanged() }
  }
  async function addStarters() {
    const ok = await run(async () => { for (const t of starters) await repository.saveService(businessId, { kind: 'lab', ...t }) }, 'Common tests added. Set their prices before taking requests.')
    if (ok !== undefined || starters.length) onChanged()
  }

  return (
    <div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 12 }}>
        <Inp id={`svc-find-${kind}`} label={`Find a ${K.one}`} value={find} onChange={setFind} style={{ flex: '1 1 200px' }} />
        {canConfigure && starters.length > 0 && <GhostBtn onClick={addStarters} disabled={busy}>Add {starters.length} common tests</GhostBtn>}
        {canConfigure && <TealBtn onClick={() => setForm(serviceForm(null, kind))}><Plus size={14} aria-hidden='true' /> New {K.one}</TealBtn>}
      </div>
      {!canConfigure && <Note>Only the owner or a hospital administrator can change {K.many} and prices.</Note>}
      {shown.length === 0 && <Empty icon={<Tag size={40} />} message={services.length ? `No ${K.one} matches your search.` : `No ${K.many} here yet.`} cause={services.length ? 'filtered' : 'none'} />}
      <ul style={listStyle} aria-label={K.title}>
        {shown.map((s) => (
          <li key={s.id}>
            <Card style={{ ...rowStyle, opacity: s.active ? 1 : 0.65 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 800, color: theme.navy }}>{s.name}</div>
                <div style={muted}>{[s.category, s.specimen, s.modality, s.body_part, s.turnaround_hours && `ready in ${s.turnaround_hours} h`, s.duration_minutes && `${s.duration_minutes} min`, machineNames(s) && `on ${machineNames(s)}`].filter(Boolean).join(' · ')}</div>
                {s.description && <div style={{ ...muted, overflowWrap: 'anywhere' }}>{s.description}</div>}
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                {!s.active && <Pill label='Not offered' />}
                {s.price != null ? <strong style={{ color: theme.navy }}>{fmt(s.price)}</strong> : <Pill label='No price' type='amber' />}
                {canConfigure && <GhostBtn onClick={() => setForm(serviceForm(s, kind))} aria-label={`Edit ${s.name}`}>Edit</GhostBtn>}
              </div>
            </Card>
          </li>
        ))}
      </ul>
      {canConfigure && (
        <div style={{ marginTop: 20 }}>
          <GhostBtn onClick={() => setDefinitions((d) => !d)} aria-expanded={definitions}>{definitions ? 'Hide' : 'Show'} {kind === 'lab' ? 'units, reference ranges and workflow' : 'clinical definitions and workflow'}</GhostBtn>
          {definitions && <div style={{ marginTop: 12 }}><ClinicalFormsSetup only={kind} businessId={businessId} repository={hospitalRepository} toast={toast} /></div>}
        </div>
      )}

      <Modal show={!!form} onClose={() => { if (!busy) setForm(null) }} title={form?.id ? `Edit ${K.one}` : `New ${K.one}`}
        footer={<><GhostBtn onClick={() => setForm(null)} disabled={busy}>Cancel</GhostBtn><TealBtn onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</TealBtn></>}>
        {form && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Inp id='svc-name' label='Name *' value={form.name} onChange={set('name')} />
            <div style={grid(150)}>
              <Inp id='svc-price' label='Price (₦)' type='number' min='0' value={form.price} onChange={set('price')} helperText='Empty or 0: no charge is made' />
              <Inp id='svc-category' label='Category' value={form.category} onChange={set('category')} />
              {kind === 'lab' && <Inp id='svc-specimen' label='Specimen' value={form.specimen} onChange={set('specimen')} />}
              {kind === 'lab' && <Inp id='svc-turnaround' label='Ready in (hours)' type='number' min='1' value={form.turnaround_hours} onChange={set('turnaround_hours')} />}
              {kind === 'imaging' && <Inp id='svc-modality' label='Modality' value={form.modality} onChange={set('modality')} placeholder='e.g. Ultrasound' />}
              {kind === 'imaging' && <Inp id='svc-body' label='Body part' value={form.body_part} onChange={set('body_part')} />}
              {kind === 'imaging' && <Inp id='svc-duration' label='Length (minutes)' type='number' min='5' value={form.duration_minutes} onChange={set('duration_minutes')} />}
            </div>
            {details && <Textarea id='svc-description' label='Description' value={form.description} onChange={set('description')} rows={2} placeholder={kind === 'lab' ? 'What the test shows' : 'What the scan shows'} />}
            {details && kind === 'imaging' && (
              <div role='group' aria-label='Machines that can do it'>
                <div style={{ fontSize: 13, fontWeight: 700, color: theme.navy }}>Machines that can do it</div>
                <div style={muted}>{machines.status === 'error' ? 'The machines could not be loaded; what was chosen before is kept.' : machines.data?.length ? 'None chosen: any machine can be booked.' : 'Add machines under Equipment first.'}</div>
                {(machines.data || []).filter((m) => m.status !== 'retired' || form.equipment_ids.includes(m.id)).map((m) => <Check key={m.id} id={`svc-machine-${m.id}`} label={m.name} checked={form.equipment_ids.includes(m.id)}
                  onChange={(on) => setForm((f) => ({ ...f, equipment_ids: on ? [...f.equipment_ids, m.id] : f.equipment_ids.filter((x) => x !== m.id) }))} />)}
              </div>
            )}
            <Textarea id='svc-prep' label='Preparation for the client' value={form.preparation} onChange={set('preparation')} rows={2} placeholder='e.g. Fast for 8 hours' />
            <Check id='svc-active' label='Offered now' checked={form.active} onChange={set('active')} />
          </div>
        )}
      </Modal>
    </div>
  )
}
