// The last step: exactly what will be sent, to how many, at what cost. Confirming sends back what was shown; the server works it all
// out again and refuses if anything changed.
import { useState } from 'react'
import { GhostBtn, Input, Modal, TealBtn } from '../../../components/ui'
import { Details, FormError } from '../../hr/components/common'
import { formatKobo, zonedToUtc } from '../services/labels'
import { MessageText, Notice } from './shared'

const n = (v) => Number(v || 0).toLocaleString()

export default function ReviewDialog({ quote: q, campaignId, repo, tz, promo, onClose, onRequote, onSent, onRecharge }) {
  const [later, setLater] = useState(false)
  const [at, setAt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [stale, setStale] = useState(false)
  const c = q.counts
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
    <Modal show wide title='Review your campaign' onClose={busy ? () => {} : onClose} preventClose={busy}
      footer={(
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <GhostBtn onClick={onClose} disabled={busy}>Back to editing</GhostBtn>
          {stale ? <TealBtn onClick={refresh} disabled={busy}>{busy ? 'Checking…' : 'Show the new summary'}</TealBtn>
            : <TealBtn onClick={confirm} disabled={busy || !!q.blocked}>{busy ? 'Confirming…' : `${later ? 'Schedule' : 'Send'} to ${n(q.recipients)} for ${formatKobo(q.cost_kobo)}`}</TealBtn>}
        </div>
      )}>
      {q.blocked && <Notice tone='warning' action={q.blocked === 'insufficient_balance' && onRecharge ? 'Recharge' : undefined} onAction={onRecharge}>{q.blocked_text}</Notice>}
      <Details items={[
        ['People matched', n(c.matched)], ['Will receive it', n(q.recipients)], ['No permission', n(c.no_consent)], ['Opted out', n(c.suppressed)], ['Repeated numbers', n(c.duplicate)], ['Missing or invalid number', n(c.missing_phone + c.invalid_phone)],
        ['SMS parts', n(q.segments)], ['Total cost', q.cost_kobo == null ? 'Price not set' : formatKobo(q.cost_kobo)], ['Balance now', formatKobo(q.available_kobo)], after != null && ['Balance after', after < 0 ? `Short by ${formatKobo(-after)}` : formatKobo(after)],
      ]} />
      {q.encodings.ucs2 > 0 && <p style={{ fontSize: 12.5 }}>{n(q.encodings.ucs2)} messages contain special characters, which use more SMS parts.</p>}
      {q.needs_correction_count > 0 && (
        <div style={{ marginTop: 14 }}>
          <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>{n(q.needs_correction_count)} cannot be completed</h3>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>{q.needs_correction.map((r) => <li key={r.id}>{r.name || r.phone}: {r.reason}</li>)}</ul>
        </div>
      )}
      <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>What people will read</h3>
      <div style={{ display: 'grid', gap: 8 }}>
        {q.examples.map((m) => <div key={m.phone}><MessageText>{m.body}</MessageText><small>{m.name || 'No name'}: {m.characters} characters, {m.segments} part{m.segments === 1 ? '' : 's'}, {formatKobo(m.cost_kobo)}</small></div>)}
      </div>
      <fieldset style={{ border: 0, padding: 0, margin: '16px 0 0', display: 'grid', gap: 8, fontSize: 13.5 }}>
        <legend style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>When to send</legend>
        <label><input type='radio' name='sms-when' checked={!later} onChange={() => setLater(false)} /> Send now</label>
        <label><input type='radio' name='sms-when' checked={later} onChange={() => setLater(true)} /> Schedule for later</label>
        {later && <Input label={`Date and time (${tz.replace(/_/g, ' ')})`} type='datetime-local' value={at} onChange={setAt} required style={{ maxWidth: 280 }} />}
      </fieldset>
      {promo && <p style={{ fontSize: 12.5 }}>Marketing messages go out only between {promo.promo_start} and {promo.promo_end}. Anything left waits until the next day.</p>}
      <p style={{ fontSize: 12.5 }}>The cost is held from your SMS balance now. You are charged only for messages the provider accepts, and the rest comes back.</p>
      <FormError message={error} />
    </Modal>
  )
}
