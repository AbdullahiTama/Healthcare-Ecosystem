import { ChevronDown, SlidersHorizontal } from 'lucide-react'
import { theme } from '../styles/theme'
import { useT, useText } from '../i18n/LanguageContext.jsx'

export default function FilterFAB({ onClick, activeCount = 0 }) {
  const t = useT()
  const text = useText()
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={activeCount > 0 ? text('ui.filter.activeCount', { count: activeCount }) : text('ui.filter.open')}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        minHeight: 44,
        padding: '0 16px',
        borderRadius: 12,
        border: `1px solid ${activeCount > 0 ? theme.tealDeep : theme.border}`,
        background: activeCount > 0 ? theme.tealMist : '#fff',
        color: activeCount > 0 ? theme.tealDeep : theme.textMid,
        fontWeight: 700,
        fontSize: 13,
        cursor: 'pointer',
        flexShrink: 0,
        position: 'relative',
      }}
    >
      <SlidersHorizontal size={14} aria-hidden="true" />
      {t('ui.common.filters')}
      {activeCount > 0 && (
        <span style={{
          minWidth: 18,
          height: 18,
          borderRadius: 999,
          background: theme.tealDeep,
          color: '#fff',
          fontSize: 10,
          fontWeight: 800,
          display: 'grid',
          placeItems: 'center',
          padding: '0 4px',
        }}>{activeCount}</span>
      )}
      <ChevronDown size={14} aria-hidden="true" />
    </button>
  )
}
