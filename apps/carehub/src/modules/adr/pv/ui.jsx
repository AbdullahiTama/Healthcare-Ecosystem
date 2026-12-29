import { Card, Pill } from '../../../components/ui'
import { refusalMessage } from '../../../lib/dbErrors'

// Small shared pieces of the PV panels. They sit in the dashboard, the PV Tracker and the admin console, so colours come
// from the CSS variables all three define.
export const muted = { fontSize: 12.5, color: 'var(--muted)', lineHeight: 1.6, margin: 0 }
export const strong = { fontSize: 13, fontWeight: 700, color: 'var(--fg)', margin: 0 }

export const fmtDay = (d) => (d ? new Date(d).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Not recorded')
export const fmtTime = (d) => (d ? new Date(d).toLocaleString('en-NG', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Not recorded')
export const failure = (e, fallback) => refusalMessage(e, fallback)

export function Panel({ title, sub, pill, children, id }) {
  return (
    <Card style={{ padding: '18px 20px', marginBottom: 16 }}>
      <section aria-label={title} id={id}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ fontSize: 14, fontWeight: 800, color: 'var(--fg)', margin: 0 }}>{title}</h3>
            {sub && <p style={{ ...muted, marginTop: 3 }}>{sub}</p>}
          </div>
          {pill && <Pill label={pill.label} type={pill.type} style={{ whiteSpace: 'normal' }} />}
        </div>
        {children}
      </section>
    </Card>
  )
}

export const Problem = ({ children }) => (children ? <p role="alert" style={{ ...muted, color: 'var(--red)', marginTop: 8 }}>{children}</p> : null)
// For screen readers only. The admin console has a class for this; the dashboard does not.
export const hidden = { position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, overflow: 'hidden', clip: 'rect(0,0,0,0)', whiteSpace: 'nowrap', border: 0 }
export const linkButton = { background: 'none', border: 'none', padding: 0, font: 'inherit', color: 'var(--teal)', fontWeight: 700, cursor: 'pointer', textDecoration: 'underline', textAlign: 'left', verticalAlign: 'top' }
