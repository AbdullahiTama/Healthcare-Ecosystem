// The last step: exactly what will be sent, to how many, at what cost. Confirming sends back what was shown; the server works it all
// out again and refuses if anything changed.
import { useState } from 'react'
import { GhostBtn, Input, Modal, TealBtn } from '../../../components/ui'
import { Details, FormError } from '../../hr/components/common'
import { formatKobo, nobodyReason, zonedToUtc } from '../services/labels'
import { MessageText, Notice } from './shared'

const n = (v) => Number(v || 0).toLocaleString()

export default function ReviewDialog({ quote: q, later, sender, campaignId, repo, tz, promo, onClose, onRequote, onSent, onRecharge, onPermission, unified = false }) {
  const [at, setAt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [stale, setStale] = useState(false)
  const nobody = q.blocked === 'no_recipients', canRecord = nobody && !!onPermission && q.counts.no_consent > 0
  const c = q.counts, [first, ...others] = q.examples
  const left = [[c.no_consent, 'without permission'], [c.suppressed, 'opted out'], [c.duplicate, 'repeated numbers'], [c.missing_phone + c.invalid_phone, 'with no valid number']].filter(([k]) => k > 0).map(([k, t]) => `${n(k)} ${t}`)
  const after = q.cost_kobo == null ? null : q.available_kobo - q.cost_kobo

  async function confirm() {
    if (busy) return
    const scheduledAt = later ? zonedToUtc(at, tz) : null
    if (later && !scheduledAt) { setError('Choose the date and time.'); return }
    setBusy(true); setError('')
    try {
      onSent(await repo.confirm(campaignId, { version: q.version, cost_kobo: q.cost_kobo, recipients: q.recipients, scheduledAt }))
    } catch (e) {
      // The first try went through and only its answer was lost.
      if (e.code === 'already_confirmed') { onSent({ repeated: true }); return }
      setStale(['quote_changed', 'audience_changed'].includes(e.code)); setError(e.message)
    } finally { setBusy(false) }
  }
  async function refresh() {
    setBusy(true); setError('')
    try { await onRequote(); setStale(false) } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  return (
    <Modal show title={nobody ? 'Nobody can receive this yet' : later ? 'Schedule this message' : 'Send this message?'} onClose={busy ? () => {} : onClose} preventClose={busy}
      footer={(
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <GhostBtn onClick={onClose} disabled={busy}>Back to editing</GhostBtn>
          {nobody ? null : stale ? <TealBtn onClick={refresh} disabled={busy}>{busy ? 'Checking…' : 'Show the new summary'}</TealBtn>
            : <TealBtn onClick={confirm} disabled={busy || !!q.blocked}>{busy ? 'Working…' : `${later ? 'Schedule' : 'Send'} to ${n(q.recipients)} for ${formatKobo(q.cost_kobo)}`}</TealBtn>}
        </div>
      )}>
      {nobody && <Notice tone='warning' action={canRecord ? 'Record permission' : undefined} onAction={onPermission}>{nobodyReason(q.counts, canRecord)}</Notice>}
      {q.blocked && !nobody && <Notice tone='warning' action={q.blocked === 'insufficient_balance' && onRecharge ? (unified ? 'Add Money' : 'Buy credit') : undefined} onAction={onRecharge}>{q.blocked_text}</Notice>}
      {!nobody && <>
      {later && <Input label={`Date and time (${tz.replace(/_/g, ' ')})`} type='datetime-local' value={at} onChange={setAt} required style={{ maxWidth: 280, marginBottom: 14 }} />}
      <Details items={[
        ['Recipients', n(q.recipients)], sender && ['From', sender], ['SMS parts', n(q.segments)], ['Total cost', q.cost_kobo == null ? 'Price not set' : formatKobo(q.cost_kobo)], [unified ? 'Business Wallet balance' : 'Balance now', formatKobo(q.available_kobo)], after != null && ['Balance after', after < 0 ? `Short by ${formatKobo(-after)}` : formatKobo(after)],
      ]} />
      {left.length > 0 && <p style={{ fontSize: 12.5 }}>Left out: {left.join(', ')}.</p>}
      {q.needs_correction_count > 0 && (
        <div style={{ marginTop: 14 }}>
          <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>{n(q.needs_correction_count)} cannot be completed</h3>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>{q.needs_correction.map((r) => <li key={r.id}>{r.name || r.phone}: {r.reason}</li>)}</ul>
        </div>
      )}
      {first && <><h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>What people will read</h3><Example m={first} /></>}
      {others.length > 0 && <details style={{ marginTop: 10 }}><summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 700 }}>See it for other people</summary><div style={{ display: 'grid', gap: 8, marginTop: 8 }}>{others.map((m) => <Example key={m.phone} m={m} />)}</div></details>}
      {promo && <p style={{ fontSize: 12.5 }}>Messages like this go out only between {promo.promo_start} and {promo.promo_end}. Anything left waits until the next day.</p>}
      <p style={{ fontSize: 12.5 }}>The cost is held from your {unified ? 'Business Wallet' : 'SMS balance'} now. You pay only for messages the SMS provider accepts, and the rest comes back.</p>
      </>}
      <FormError message={error} />
    </Modal>
  )
}

const Example = ({ m }) => <div><MessageText>{m.body}</MessageText><small>{m.name || 'No name'}: {n(m.characters)} characters, {m.segments} part{m.segments === 1 ? '' : 's'}, {formatKobo(m.cost_kobo)}</small></div>
