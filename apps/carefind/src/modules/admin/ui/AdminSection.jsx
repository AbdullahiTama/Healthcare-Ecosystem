import { theme } from '../../../styles/theme'

export default function AdminSection({ title, subtitle, children, action, style = {} }) {
  return (
    <div style={{ background: theme.cardBg, border: `1px solid ${theme.border}`, borderRadius: theme.radius.lg, padding: theme.space[6], marginBottom: theme.space[6], ...style }}>
      {(title || action) && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: theme.space[4], marginBottom: title ? theme.space[5] : 0 }}>
          {title && (
            <div>
              <h2 style={{ margin: 0, fontSize: theme.type.h3.size, fontWeight: theme.type.h3.weight, color: theme.textDark }}>{title}</h2>
              {subtitle && <div style={{ fontSize: theme.type.bodySm.size, color: theme.textLight, marginTop: 2 }}>{subtitle}</div>}
            </div>
          )}
          {action}
        </div>
      )}
      {children}
    </div>
  )
}
