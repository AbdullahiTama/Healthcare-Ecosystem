import { CheckCircle, Circle } from 'lucide-react'
import { QUALITY_LABELS, assessIcsrQuality, seriousnessLabel } from '@care-ecosystem/shared-pharmacovigilance'
import { Panel, hidden, linkButton, muted, strong } from './ui'

// How complete a report is, from the shared rules. audience 'reporter': plain requests, each a way to its field.
// 'reviewer': the same result with the rule version, the destination's own list and seriousness.
export default function Completeness({ report, products, reactions, audience = 'reporter', reporterIdentifiable, onField }) {
  const q = assessIcsrQuality({ report, products, reactions }, { reporterIdentifiable })
  const label = QUALITY_LABELS[q.overall]
  const reviewer = audience === 'reviewer'
  const item = (x) => {
    const text = reviewer ? x.label || x.message : x.message || x.label
    return <li key={`${x.field}-${x.code || x.label}`}>{onField ? <button type="button" style={linkButton} onClick={() => onField(x.field)}>{text}</button> : text}</li>
  }
  const group = (title, list) => list.length > 0 && (
    <div>
      <p style={strong}>{title}</p>
      <ul style={{ ...muted, paddingLeft: 18, marginTop: 4 }}>{list.map(item)}</ul>
    </div>
  )
  return (
    <Panel title="Completeness" pill={{ label: label.label, type: label.tone }}
      sub={reviewer ? 'The four elements of a valid case, then what is still missing.' : 'A valid safety report needs four things. The rest helps reviewers understand the case, and you can add it later.'}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
          {q.minimum.map((m) => (
            <li key={m.id} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, color: 'var(--fg)' }}>
              {m.met ? <CheckCircle size={15} color="var(--green)" aria-hidden="true" /> : <Circle size={15} color="var(--red)" aria-hidden="true" />}
              <span>{m.label}<span style={hidden}>{m.met ? ': present' : ': missing'}</span></span>
            </li>
          ))}
        </ul>
        {group(reviewer ? 'Missing for a valid case' : 'Needed', q.missingMinimum)}
        {group('Missing clinical information', q.missingClinical)}
        {group(reviewer ? 'Missing product information' : 'From the medicine’s pack, if you have it', q.missingRegulatory)}
        {q.warnings.length > 0 && (
          <div>
            <p style={strong}>Please check</p>
            <ul style={{ ...muted, paddingLeft: 18, marginTop: 4 }}>{q.warnings.map((w, i) => <li key={i}>{onField ? <button type="button" style={linkButton} onClick={() => onField(w.field)}>{w.message}</button> : w.message}</li>)}</ul>
          </div>
        )}
        {reviewer && (
          <p style={muted}>
            {seriousnessLabel(q.seriousness.serious)}{q.seriousness.met.length ? `: ${q.seriousness.met.map((c) => c.label).join(', ')}` : ''}.{' '}
            {q.destination.ready ? 'Holds what NAFDAC’s published guidance asks reporters for.' : `NAFDAC’s published guidance also asks for: ${q.destination.missing.map((m) => m.label).join(', ')}.`}{' '}
            Rules: {q.ruleVersion}.
          </p>
        )}
      </div>
    </Panel>
  )
}
