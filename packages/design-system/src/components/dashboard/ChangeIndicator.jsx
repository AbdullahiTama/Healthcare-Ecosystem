import { ArrowUpRight, ArrowDownRight, Minus } from 'lucide-react'
import { theme } from '../../theme'

// ChangeIndicator — "↑ 12.4% vs previous 7 days" under a KPI.
//
// `change` is a percentage already worked out from real figures (null when
// there is nothing to compare with: no earlier value, or an earlier value of
// zero, which has no percentage). The direction is carried by the sign, the
// arrow and the words read to a screen reader ("up", "down"), never by colour
// alone. `higherIsBetter=false` flips the colour for figures such as refunds.
// Colours are the ones that pass 4.5:1 on a card: tealDeep (not `success`,
// which is too light for small text) and danger.
export function ChangeIndicator({ change, comparedTo = 'previous period', higherIsBetter = true, noneText, style }) {
  const base = {
    display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap',
    fontSize: theme.type.caption.size, fontWeight: 600, lineHeight: theme.type.caption.lineHeight,
    color: theme.gray600, ...style,
  }
  if (change == null || !Number.isFinite(Number(change))) {
    return <span style={base}>{noneText || `Nothing to compare with in the ${comparedTo}`}</span>
  }
  const value = Number(change)
  const flat = Math.abs(value) < 0.05
  const up = value > 0
  const good = flat ? null : up === higherIsBetter
  const color = good == null ? theme.gray600 : good ? theme.tealDeep : theme.danger
  const Icon = flat ? Minus : up ? ArrowUpRight : ArrowDownRight
  const amount = `${Math.abs(value).toLocaleString('en-NG', { maximumFractionDigits: 1 })}%`
  return (
    <span style={base}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, color, fontWeight: 800 }}>
        <Icon size={13} strokeWidth={2.5} aria-hidden="true" />
        {flat ? 'No change' : <><span style={theme.visuallyHidden}>{up ? 'up ' : 'down '}</span>{up ? '+' : '−'}{amount}</>}
      </span>
      <span>vs {comparedTo}</span>
    </span>
  )
}

export default ChangeIndicator
