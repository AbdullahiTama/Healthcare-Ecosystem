import { isValidElement, cloneElement } from 'react'
import { theme } from '../../theme'
import { Card } from './Card'

// StatCard (Stage 3 / Slice 7). KPI tile: a muted icon+label row, a large
// value, and an optional sub-figure. `tone` ('warning'|'danger') or the legacy
// `alert` bool colors the value so a figure the owner must not miss stands out.
// Promoted from CareHub (its dashboard/POS template); CareFind exported an
// unused, differently-laid-out StatCard which is now replaced by this one.
// `compact`: less padding and an h1-sized value, for a phone where six tiles sit two to a row. Off by default, so every
// existing tile is unchanged. A compact tile may shrink below its content's width (min-width 0) and its value may wrap,
// so it never pushes the grid wider than the screen.
export function StatCard({ icon, label, value, sub, alert, tone, onClick, compact = false }) {
  const valueColor = tone === 'danger' ? theme.danger : (tone === 'warning' || alert) ? theme.warning : theme.navy
  const iconNode = isValidElement(icon) ? cloneElement(icon, { size: 15, strokeWidth: 2 }) : icon
  return (
    <Card onClick={onClick} style={compact ? { padding: 12, minWidth: 0 } : { padding: 18 }}>
      <div style={{ display: 'flex', alignItems: compact ? 'flex-start' : 'center', gap: compact ? 6 : 7, color: theme.gray500, marginBottom: compact ? 6 : 10 }}>
        <span style={{ display: 'flex' }}>{iconNode}</span>
        <span style={{ fontSize: theme.type.metricLabel.size, fontWeight: theme.type.metricLabel.weight, lineHeight: theme.type.metricLabel.lineHeight, letterSpacing: theme.type.metricLabel.letterSpacing }}>{label}</span>
      </div>
      <div style={{ fontSize: compact ? theme.type.h1.size : theme.type.metric.size, fontWeight: theme.type.metric.weight, lineHeight: theme.type.metric.lineHeight, letterSpacing: theme.type.metric.letterSpacing, color: valueColor, overflowWrap: compact ? 'anywhere' : undefined }}>{value}</div>
      {sub && <div style={{ fontSize: compact ? 11 : 11.5, color: theme.gray400, marginTop: compact ? 4 : 5 }}>{sub}</div>}
    </Card>
  )
}

export default StatCard
