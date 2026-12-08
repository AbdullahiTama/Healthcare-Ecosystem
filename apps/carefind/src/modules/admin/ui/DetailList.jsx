// The label / value rows and section headings used inside every admin detail drawer (orders, users, businesses,
// posts). Wrap rows in <DetailList> so they form one description list for assistive technology.
import { theme } from '../../../styles/theme'

const NOT_SET = <span style={{ color: theme.textLight, fontWeight: 400 }}>Not set</span>
const isBlank = (v) => v === null || v === undefined || v === '' || v === false

export function DetailList({ children, style }) {
  return <dl style={{ margin: 0, ...style }}>{children}</dl>
}

export function DetailRow({ label, children }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, padding: '8px 0', borderBottom: `1px solid ${theme.hairline || theme.border}`, fontSize: 13 }}>
      <dt style={{ color: theme.textLight, flexShrink: 0 }}>{label}</dt>
      <dd style={{ margin: 0, color: theme.textDark, fontWeight: 600, textAlign: 'right', overflowWrap: 'anywhere', minWidth: 0 }}>{isBlank(children) ? NOT_SET : children}</dd>
    </div>
  )
}

export function DetailHeading({ children, id }) {
  return <h3 id={id} style={{ margin: '20px 0 8px', fontSize: 12, fontWeight: 800, color: theme.textLight, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{children}</h3>
}
