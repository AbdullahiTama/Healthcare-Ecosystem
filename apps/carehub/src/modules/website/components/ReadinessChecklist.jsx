// The website readiness checklist (services/readiness.js): what is done, what is missing, and a link to the place each
// missing item is fixed. Required items are the ones publish_website checks; the rest are recommended.
import { Link } from 'react-router-dom'
import { CheckCircle2, Circle, AlertCircle } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { GhostBtn, Pill } from '../../../components/ui'

const { gray600, gray500, border, success, warning } = theme
const srOnly = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0,0,0,0)', whiteSpace: 'nowrap', border: 0 }

export default function ReadinessChecklist({ readiness, onGoTo, onSave, saving, compact = false }) {
  const items = compact ? readiness.items.filter((i) => !i.done) : readiness.items
  return (
    <div>
      <p style={{ margin: '0 0 10px', fontSize: 13, color: gray600 }} role='status'>
        <strong>{readiness.done} of {readiness.total}</strong> done.{' '}
        {readiness.canPublish ? 'Everything required for publishing is in place.' : `Before you can publish: ${readiness.blocker}`}
      </p>
      {items.length === 0 ? <p style={{ margin: 0, fontSize: 13, color: success }}>Nothing left to do.</p> : (
        <ul aria-label='Website readiness' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 0 }}>
          {items.map((item) => {
            const Icon = item.done ? CheckCircle2 : item.required ? AlertCircle : Circle
            const color = item.done ? success : item.required ? warning : gray500
            return (
              <li key={item.key} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 0', borderTop: `1px solid ${border}` }}>
                <Icon size={18} color={color} aria-hidden style={{ flex: 'none', marginTop: 1 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 13, fontWeight: 700 }}>{item.label}</span>
                    <span style={srOnly}>{item.done ? '(done)' : '(to do)'}</span>
                    {!item.done && <Pill label={item.required ? 'Required' : 'Recommended'} type={item.required ? 'amber' : 'gray'} />}
                  </div>
                  <div style={{ fontSize: 12, color: gray600, marginTop: 2 }}>{item.detail}</div>
                </div>
                {!item.done && <FixLink item={item} onGoTo={onGoTo} onSave={onSave} saving={saving} />}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function FixLink({ item, onGoTo, onSave, saving }) {
  const { fix } = item
  if (fix.href) return <Link to={fix.href} style={{ fontSize: 13, fontWeight: 700, flex: 'none' }}>Open</Link>
  if (fix.action === 'save') return onSave ? <GhostBtn type='button' onClick={onSave} disabled={saving}>{saving ? 'Saving…' : 'Save now'}</GhostBtn> : null
  if (fix.tab && onGoTo) return <GhostBtn type='button' onClick={() => onGoTo(fix.tab, fix.field)} aria-label={`Fix: ${item.label}`}>Fix</GhostBtn>
  return null
}
