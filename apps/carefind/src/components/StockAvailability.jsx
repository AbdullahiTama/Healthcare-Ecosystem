import { theme } from '../styles/theme'
import { stockAvailability } from '../lib/stockAvailability'

// The availability badge and its date line, from the one rule in lib/stockAvailability.js (CODE_AUDIT A147).
// Text/background pairs chosen for AA contrast at 11px. Colour always comes with words.
export const STOCK_TONES = {
  success: { color: '#166534', background: '#dcfce7' },
  warning: { color: theme.amberText, background: '#fef3c7' },
  neutral: { color: '#374151', background: '#e5e7eb' },
}

export default function StockAvailability({ product, now, align = 'left', showDetail = true }) {
  const a = stockAvailability(product, now)
  if (!a) return null
  const tone = STOCK_TONES[a.tone]
  return (
    <span data-stock={a.key} style={{ display: 'inline-flex', flexDirection: 'column', alignItems: align === 'right' ? 'flex-end' : 'flex-start', gap: 2 }}>
      <span style={{ padding: '3px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700, lineHeight: 1.3, color: tone.color, background: tone.background, whiteSpace: 'nowrap' }}>
        {a.label}
      </span>
      {showDetail && a.detail && <span style={{ fontSize: 11, color: theme.textMid }}>{a.detail}</span>}
    </span>
  )
}
