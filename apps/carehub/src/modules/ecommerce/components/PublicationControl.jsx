import { useState } from 'react'
import { Globe, Store } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { TealBtn, GhostBtn } from '../../../components/ui'
import { CHANNELS, publicationWarningText, historyEntry } from '../services/publication'

const { tealDeep, tealMist, navy, gray500, gray400, border, danger, warning, bg } = theme
const ICONS = { carefind: Store, website: Globe }

// Where a product is published, on the live model: its lifecycle (Activate / Pause, ecommerce_products.status) and one
// switch per channel (CareFind Shop, your website). Each switch is one set_product_publication call, so each change is
// saved on its own and either happens or is refused with the database's reason; nothing is half-saved.
//   status     the listing's status ('Active', 'Paused', 'Not Activated', ...); null when there is no listing yet
//   channels   { carefind, website }: the channels the listing is published on (kept while it is paused)
//   blockers   what stops a channel from being switched on (Activate first, missing image, ...): shown, and the switch
//              stays off; switching off is always possible
//   onToggle(channel, on) / onActivate() / onPause(): resolve, or throw the database's refusal
export default function PublicationControl({
  status = null, restricted = false, channels = { carefind: false, website: false }, blockers = [], warnings = [],
  canPublish = true, onToggle, onActivate, onPause, history = [],
}) {
  const [busy, setBusy] = useState('') // '' | channel key | 'lifecycle'
  const [error, setError] = useState('')
  const active = status === 'Active'
  const anyOn = channels.carefind || channels.website
  // blockers other than "Activate first", which the lifecycle row explains on its own
  const setupBlockers = blockers.filter((b) => !/^Activate this product/.test(b))

  async function run(key, fn) {
    setBusy(key); setError('')
    try {
      await fn()
    } catch (e) {
      setError(e?.message || 'That change could not be saved')
    }
    setBusy('')
  }

  return (
    <div style={{ borderTop: `1px solid ${border}`, paddingTop: 12, marginTop: 8 }}>
      <div style={{ fontWeight: 700, color: navy, fontSize: 13, marginBottom: 4 }}>Where is this product published?</div>
      <div style={{ fontSize: 11, color: gray500, marginBottom: 10 }}>
        One product, one stock count, the same images and description everywhere. Changing this never changes stock or sales.
      </div>

      {/* Lifecycle: a product is on no channel until it is Active; pausing hides it everywhere and keeps the choices. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: 10, borderRadius: 8, background: bg, border: `1px solid ${border}`, marginBottom: 10 }}>
        <div style={{ flex: 1, minWidth: 180, fontSize: 12, color: navy }}>
          {restricted ? <><b>Restricted.</b> This product cannot be sold online.</>
            : active ? <><b>Active.</b> Customers can find it on the channels switched on below.</>
              : status === 'Paused' ? <><b>Paused.</b> Hidden on every channel. Your choices below are kept for when you activate it again.</>
                : <><b>Not active yet.</b> Activate it to publish it on a channel.</>}
        </div>
        {canPublish && !restricted && (active
          ? <GhostBtn onClick={() => run('lifecycle', onPause)} disabled={!!busy} aria-busy={busy === 'lifecycle'} style={{ padding: '6px 12px', fontSize: 12 }}>{busy === 'lifecycle' ? 'Pausing…' : 'Pause'}</GhostBtn>
          : <TealBtn onClick={() => run('lifecycle', onActivate)} disabled={!!busy || setupBlockers.length > 0} aria-busy={busy === 'lifecycle'} style={{ padding: '6px 12px', fontSize: 12 }}>{busy === 'lifecycle' ? 'Activating…' : 'Activate'}</TealBtn>)}
      </div>

      <div role="group" aria-label="Publication channels" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8 }}>
        {CHANNELS.map((c) => {
          const Icon = ICONS[c.key]
          const on = !!channels[c.key]
          const refused = !on && blockers.length > 0
          const disabled = !canPublish || !!busy || refused
          return (
            <button
              key={c.key}
              type="button"
              role="switch"
              aria-checked={on}
              aria-busy={busy === c.key}
              disabled={disabled}
              onClick={() => run(c.key, () => onToggle(c.key, !on))}
              style={{
                display: 'flex', gap: 10, alignItems: 'flex-start', textAlign: 'left', padding: 10, borderRadius: 8,
                cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled && !on ? 0.7 : 1,
                border: `1px solid ${on ? tealDeep : border}`, background: on ? tealMist : '#fff',
              }}
            >
              <span aria-hidden="true" style={{ marginTop: 1, width: 30, height: 16, borderRadius: 8, background: on ? tealDeep : gray400, position: 'relative', flexShrink: 0 }}>
                <span style={{ position: 'absolute', top: 2, left: on ? 16 : 2, width: 12, height: 12, borderRadius: 6, background: '#fff' }} />
              </span>
              <span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, color: navy, fontSize: 12 }}>
                  <Icon size={13} aria-hidden="true" /> {c.label}
                </span>
                <span style={{ display: 'block', fontSize: 11, color: gray500, marginTop: 2 }}>
                  {busy === c.key ? 'Saving…' : on ? (active ? 'Published' : 'Published, but hidden while the product is not active') : c.hint}
                </span>
              </span>
            </button>
          )
        })}
      </div>

      {!canPublish && <div style={{ fontSize: 11, color: gray500, marginTop: 6 }}>Only the Owner or a role with "Add products" can change this.</div>}
      {canPublish && setupBlockers.length > 0 && (
        <div role="status" style={{ marginTop: 8, padding: 10, borderRadius: 8, background: warning + '12', border: `1px solid ${warning}40`, fontSize: 12, color: navy }}>
          <b>Before publishing:</b>
          <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>{setupBlockers.map((b) => <li key={b}>{b}</li>)}</ul>
        </div>
      )}
      {active && !anyOn && (
        <div role="status" style={{ marginTop: 8, padding: 10, borderRadius: 8, background: warning + '12', border: `1px solid ${warning}40`, fontSize: 12, color: navy }}>
          Active, but not published on any channel: customers cannot see it yet.
        </div>
      )}
      {error && <div role="alert" style={{ marginTop: 8, padding: 10, borderRadius: 8, background: danger + '10', border: `1px solid ${danger}30`, color: danger, fontSize: 12 }}>{error}</div>}
      {active && anyOn && warnings.length > 0 && (
        <div role="status" style={{ marginTop: 8, padding: 10, borderRadius: 8, background: bg, border: `1px solid ${border}`, fontSize: 12, color: gray500 }}>
          {publicationWarningText(warnings).join(' ')}
        </div>
      )}
      {history.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12, fontWeight: 700, color: navy }}>Publication history</summary>
          <ul style={{ listStyle: 'none', padding: 0, margin: '6px 0 0' }}>
            {history.map(historyEntry).map((h) => (
              <li key={h.id} style={{ fontSize: 11, color: gray500, padding: '2px 0' }}>
                {h.at ? new Date(h.at).toLocaleString() : ''} · <b>{h.text}</b> · by {h.by}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
