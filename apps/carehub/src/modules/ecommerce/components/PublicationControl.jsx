import { useEffect, useState } from 'react'
import { Globe, Store, EyeOff, Layers } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { TealBtn } from '../../../components/ui'
import { PUBLICATION_OPTIONS, publicationLabel, publicationWarningText } from '../services/publication'

const { tealDeep, tealMist, navy, gray500, gray400, border, danger, warning, bg } = theme
const ICONS = { none: EyeOff, carefind: Store, website: Globe, both: Layers }

// The one publication control for a product: exactly four choices, saved together through set_product_publication.
// `value` is the listing's current state; `onSave(channels)` resolves to the database's answer (with warnings) or throws
// the database's refusal. Switching off a channel is always possible; switching one on shows what is missing first.
export default function PublicationControl({ value = 'none', blockers = [], canPublish = true, onSave, history = [] }) {
  const [choice, setChoice] = useState(value)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [warnings, setWarnings] = useState([])
  useEffect(() => { setChoice(value) }, [value])

  const turningOn = choice !== 'none' && choice !== value
  const blocked = turningOn && blockers.length > 0
  const unchanged = choice === value

  async function save() {
    setSaving(true); setError(''); setWarnings([])
    try {
      const res = await onSave(choice)
      setWarnings(publicationWarningText(res?.warnings))
    } catch (e) {
      setError(e?.message || 'Could not change where this product is published')
    }
    setSaving(false)
  }

  return (
    <div style={{ borderTop: `1px solid ${border}`, paddingTop: 12, marginTop: 8 }}>
      <fieldset style={{ border: 'none', padding: 0, margin: 0 }} disabled={!canPublish || saving}>
        <legend style={{ fontWeight: 700, color: navy, fontSize: 13, marginBottom: 4 }}>Where is this product published?</legend>
        <div style={{ fontSize: 11, color: gray500, marginBottom: 8 }}>
          One product, one stock count, the same images and description everywhere. Changing this never changes stock or sales.
          Now: <b>{publicationLabel(value)}</b>.
        </div>
        <div role="radiogroup" aria-label="Publication channels" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
          {PUBLICATION_OPTIONS.map((o) => {
            const Icon = ICONS[o.value]
            const selected = choice === o.value
            return (
              <label key={o.value} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: 10, borderRadius: 8, cursor: canPublish ? 'pointer' : 'not-allowed', border: `1px solid ${selected ? tealDeep : border}`, background: selected ? tealMist : '#fff' }}>
                <input type="radio" name="publication" value={o.value} checked={selected} onChange={() => setChoice(o.value)} style={{ marginTop: 2 }} />
                <span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, color: navy, fontSize: 12 }}><Icon size={13} aria-hidden="true" /> {o.label}</span>
                  <span style={{ display: 'block', fontSize: 11, color: gray500, marginTop: 2 }}>{o.hint}</span>
                </span>
              </label>
            )
          })}
        </div>
      </fieldset>
      {!canPublish && <div style={{ fontSize: 11, color: gray500, marginTop: 6 }}>Only the Owner or a role with "Publish products" can change this.</div>}
      {blocked && (
        <div role="status" style={{ marginTop: 8, padding: 10, borderRadius: 8, background: warning + '12', border: `1px solid ${warning}40`, fontSize: 12, color: navy }}>
          <b>Before publishing:</b>
          <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
        </div>
      )}
      {error && <div role="alert" style={{ marginTop: 8, padding: 10, borderRadius: 8, background: danger + '10', border: `1px solid ${danger}30`, color: danger, fontSize: 12 }}>{error}</div>}
      {warnings.length > 0 && (
        <div role="status" style={{ marginTop: 8, padding: 10, borderRadius: 8, background: bg, border: `1px solid ${border}`, fontSize: 12, color: gray500 }}>
          Published. {warnings.join(' ')}
        </div>
      )}
      <TealBtn onClick={save} disabled={!canPublish || saving || unchanged || blocked} aria-busy={saving} style={{ marginTop: 10, padding: '8px 14px', fontSize: 12 }}>
        {saving ? 'Saving…' : 'Save publication'}
      </TealBtn>
      {history.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12, fontWeight: 700, color: navy }}>Publication history</summary>
          <ul style={{ listStyle: 'none', padding: 0, margin: '6px 0 0' }}>
            {history.map((h) => (
              <li key={h.id} style={{ fontSize: 11, color: gray500, padding: '2px 0' }}>
                {new Date(h.created_at).toLocaleString()} · {publicationLabel(h.from_channels)} → <b>{publicationLabel(h.to_channels)}</b>
                {h.actor_email ? ` · ${h.actor_email}` : ''}{h.reason ? ` · ${h.reason}` : ''}
                <span style={{ color: gray400 }}> ({h.source.replace('_', ' ')})</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
