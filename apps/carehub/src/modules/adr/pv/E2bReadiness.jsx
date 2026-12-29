import { e2bReadiness, validatedExportStatus } from '../e2bReadiness'
import { Panel, muted, strong } from './ui'

const STATES = { ready: 'Ready', partial: 'Held as text', missing: 'Missing in this report', blocked: 'Waiting on others', not_collected: 'Not collected' }

export default function E2bReadiness({ report, products, reactions, codings }) {
  const r = e2bReadiness({ report, products, reactions, codings })
  const exportState = validatedExportStatus()
  return (
    <Panel title="E2B(R3) readiness" sub="What a standard message would need. The XML download is a preparation file: it is not valid E2B(R3), and NAFDAC has not approved it.">
      <p style={strong}>{r.ready} of {r.total} groups of elements are held in the form the standard needs</p>
      <details style={{ marginTop: 8 }}>
        <summary style={{ ...strong, cursor: 'pointer' }}>See each one</summary>
        <ul style={{ ...muted, paddingLeft: 18, marginTop: 6 }}>
          {r.elements.map((e) => <li key={e.id}><strong style={{ color: 'var(--fg)' }}>{e.label}</strong> ({e.id}): {STATES[e.state]}{e.needs ? `. Needs: ${e.needs}` : ''}</li>)}
        </ul>
        <p style={{ ...strong, marginTop: 8 }}>Before a validated export can exist</p>
        <ul style={{ ...muted, paddingLeft: 18, marginTop: 4 }}>{exportState.missing.map((m) => <li key={m}>{m}</li>)}</ul>
      </details>
    </Panel>
  )
}
