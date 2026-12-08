// A boxed message inside an admin screen: a warning the admin should act on (a pending database update, a conflict,
// settings that do nothing), an error, or plain information. Colour is never the only signal: every notice has a title.
import { theme } from '../../../styles/theme'

const TONES = {
  info: { background: theme.infoBg, border: theme.info, color: theme.textDark },
  warning: { background: theme.amberBg, border: theme.amberBorder, color: theme.amberDeep },
  danger: { background: theme.dangerBg, border: theme.danger, color: theme.danger },
}

export default function Notice({ tone = 'info', title, children, action, style = {} }) {
  const t = TONES[tone] || TONES.info
  return (
    <div
      role={tone === 'info' ? 'status' : 'alert'}
      style={{ display: 'flex', gap: 12, alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', padding: 12, borderRadius: theme.radius.md, background: t.background, border: `1px solid ${t.border}`, ...style }}
    >
      <div style={{ minWidth: 0, flex: '1 1 260px' }}>
        {title && <div style={{ fontSize: 13, fontWeight: 700, color: t.color }}>{title}</div>}
        {children && <div style={{ fontSize: 12.5, color: theme.textMid, marginTop: title ? 2 : 0, lineHeight: 1.5 }}>{children}</div>}
      </div>
      {action && <div style={{ flexShrink: 0 }}>{action}</div>}
    </div>
  )
}
