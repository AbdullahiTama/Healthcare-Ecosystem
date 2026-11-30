import { useState } from 'react'
import { AlertTriangle, Pill as PillIcon, Activity, Siren, ClipboardList } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Inp, TealBtn, GhostBtn, Pill } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { muted } from './shared'

// The doctor's clinical context (carehub_20270213): what bears on this consultation and nothing else. Allergies,
// current medicines, the latest observations against the previous ones, open escalations (acknowledged or resolved
// here), and active care plan items. Built from hospital_encounter_summary by services/nursing clinicalContext.

const { navy, gray500, border, danger, dangerBg } = theme
const box = { padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white' }
const head = { fontSize: '12px', fontWeight: 800, color: theme.gray600, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }

export default function DoctorContext({ ctx, legacyAllergies = '', repository, toast, onChanged }) {
  const [resolving, setResolving] = useState(null) // { id, text }
  const [busy, setBusy] = useState('')

  async function respond(id, action, resolution) {
    if (action === 'resolve' && !String(resolution || '').trim()) { toast('Enter what was done.', { type: 'warning' }); return }
    setBusy(id)
    try {
      await repository.respondEscalation({ escalationId: id, action, resolution: action === 'resolve' ? resolution.trim() : null })
      toast(action === 'resolve' ? 'Escalation resolved.' : 'Escalation acknowledged.')
      setResolving(null)
      await onChanged()
    } catch (e) {
      console.error('[Doctor] escalation response failed', e)
      toast(hospitalErrorMessage(e, 'Could not record the response. Please try again.'), { type: 'error' })
    }
    setBusy('')
  }

  const trend = (label) => ctx.previous?.vitals.find((v) => v.label === label)?.value
  return (
    <section aria-label='Clinical context' style={{ display: 'grid', gap: 10, marginBottom: 14 }}>
      {ctx.escalations.map((x) => (
        <div key={x.id} role='alert' style={{ ...box, background: dangerBg, border: `1px solid ${danger}` }}>
          <div style={{ fontSize: 13, fontWeight: 800, color: danger }}><Siren size={14} aria-hidden='true' /> Escalated ({x.urgency}): {x.reason}</div>
          <div style={muted}>{x.by} · {x.at} · {x.status === 'acknowledged' ? 'acknowledged' : 'waiting for you'}</div>
          {resolving?.id === x.id
            ? <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 6 }}>
                <div style={{ flex: '1 1 220px' }}><Inp id={`esc-res-${x.id}`} label='What was done *' value={resolving.text} onChange={(v) => setResolving({ id: x.id, text: v })} /></div>
                <TealBtn onClick={() => respond(x.id, 'resolve', resolving.text)} disabled={busy === x.id}>Resolve</TealBtn>
                <GhostBtn onClick={() => setResolving(null)}>Cancel</GhostBtn>
              </div>
            : <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                {x.status === 'open' && <GhostBtn onClick={() => respond(x.id, 'acknowledge')} disabled={busy === x.id}>Acknowledge</GhostBtn>}
                <GhostBtn onClick={() => setResolving({ id: x.id, text: '' })}>Resolve</GhostBtn>
              </div>}
        </div>
      ))}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
        <Card style={box}>
          <div style={head}><AlertTriangle size={13} aria-hidden='true' /> Allergies</div>
          {ctx.allergies.length || legacyAllergies
            ? <ul style={{ margin: 0, paddingLeft: 16, fontSize: 13, color: danger, fontWeight: 700 }}>
                {ctx.allergies.map((a) => <li key={a.id}>{a.substance}{a.detail ? ` (${a.detail})` : ''}</li>)}
                {legacyAllergies && <li>{legacyAllergies} (noted at triage)</li>}
              </ul>
            : <div style={muted}>None recorded. Ask the patient.</div>}
        </Card>
        <Card style={box}>
          <div style={head}><PillIcon size={13} aria-hidden='true' /> Current medicines</div>
          {ctx.medicines.length
            ? <ul style={{ margin: 0, paddingLeft: 16, fontSize: 13, color: navy }}>
                {ctx.medicines.map((m) => <li key={m.key}>{m.name}{m.detail ? ` · ${m.detail}` : ''} <span style={{ color: gray500 }}>({m.status} {m.at})</span></li>)}
              </ul>
            : <div style={muted}>No medicines prescribed here in the last 90 days.</div>}
        </Card>
        <Card style={box}>
          <div style={head}><Activity size={13} aria-hidden='true' /> Latest observations</div>
          {ctx.latest
            ? <>
                <div style={muted}>{ctx.latest.kind}{ctx.latest.priority ? ` · ${ctx.latest.priority}` : ''} · {ctx.latest.at} · {ctx.latest.by}</div>
                <ul style={{ margin: '4px 0 0', paddingLeft: 16, fontSize: 13, color: navy }}>
                  {[...ctx.latest.vitals, ...ctx.latest.observations].map((v) => (
                    <li key={v.label}>{v.label} <strong>{v.value}</strong>{trend(v.label) && trend(v.label) !== v.value ? <span style={{ color: gray500 }}> (was {trend(v.label)})</span> : ''}</li>
                  ))}
                  {ctx.latest.pain && <li>Pain <strong>{ctx.latest.pain}</strong></li>}
                </ul>
                {ctx.latest.amendments.length > 0 && <div style={{ ...muted, marginTop: 4 }}>{ctx.latest.amendments.length} amendment(s): see Patient Records.</div>}
              </>
            : <div style={muted}>Not triaged yet.</div>}
        </Card>
        {ctx.carePlan.length > 0 && (
          <Card style={box}>
            <div style={head}><ClipboardList size={13} aria-hidden='true' /> Care plan</div>
            <ul style={{ margin: 0, paddingLeft: 16, fontSize: 13, color: navy }}>{ctx.carePlan.map((i) => <li key={i.id}>{i.need}: {i.intervention}</li>)}</ul>
          </Card>
        )}
      </div>
      {ctx.encounterType === 'emergency' && <div><Pill label='Emergency visit' type='red' /></div>}
    </section>
  )
}
