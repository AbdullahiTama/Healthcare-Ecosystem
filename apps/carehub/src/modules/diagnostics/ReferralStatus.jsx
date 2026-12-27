import { useState } from 'react'
import { Card, Inp, Sel, TealBtn, GhostBtn } from '../../components/ui'
import { sectionTitle, muted, grid } from '../hospital/nursing/shared'
import { REFERRAL_LABEL, referralProblem, referralText } from './service'
import { useAction, when } from './shared'

// Who referred the client and what became of the referral (carehub_20270438), for a laboratory request or an examination.
// It is a record: sending a client on, or declining, cancels nothing. Without a referral, or before the migration, only
// what is known is shown.
export default function ReferralStatus({ extra, toast, repository, onChanged }) {
  const [saved, setSaved] = useState(null)
  const [form, setForm] = useState(null) // { status, facility, note }
  const { busy, run } = useAction(toast, 'Referral')
  const x = { ...extra, ...saved }
  const text = referralText(x)
  if (!text) return null
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))

  async function save() {
    const problem = referralProblem(form)
    if (problem) { toast(problem, { type: 'warning' }); return }
    const r = await run(() => repository.setReferral({ requestId: x.request_id, status: form.status, facility: form.status === 'sent_on' ? form.facility.trim() : null, note: form.note.trim() || null }), 'Referral updated.')
    if (r) { setSaved(r); setForm(null); onChanged?.() }
  }
  return (
    <Card style={{ padding: '12px 16px', marginBottom: 12, display: 'grid', gap: 8 }} aria-label='Referral' aria-busy={busy}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ ...sectionTitle, fontSize: 14 }}>Referral</div>
          <div style={{ fontSize: 13 }}>{text}{x.referral_note ? ` · ${x.referral_note}` : ''}</div>
          {x.referral_status_at && <div style={muted}>Updated by {x.referral_status_by} · {when(x.referral_status_at)}{x.referral_status_note ? ` · ${x.referral_status_note}` : ''}</div>}
        </div>
        {x.request_id && !form && <GhostBtn onClick={() => setForm({ status: x.referral_status, facility: x.receiving_facility || '', note: '' })}>Update referral</GhostBtn>}
      </div>
      {form && (
        <>
          <div style={grid(200)}>
            <Sel id='ref-status' label='Status' value={form.status} onChange={set('status')} options={Object.entries(REFERRAL_LABEL).map(([value, label]) => ({ value, label }))} />
            {form.status === 'sent_on' && <Inp id='ref-facility' label='Receiving facility *' value={form.facility} onChange={set('facility')} />}
            <Inp id='ref-note' label={form.status === 'declined' ? 'Reason *' : 'Note (optional)'} value={form.note} onChange={set('note')} />
          </div>
          <div style={muted}>{['sent_on', 'declined'].includes(form.status) ? 'This records the referral only. Mark the test or examination as not done separately.' : ''}</div>
          <div style={{ display: 'flex', gap: 8 }}><TealBtn onClick={save} disabled={busy}>Save</TealBtn><GhostBtn onClick={() => setForm(null)} disabled={busy}>Back</GhostBtn></div>
        </>
      )}
    </Card>
  )
}
