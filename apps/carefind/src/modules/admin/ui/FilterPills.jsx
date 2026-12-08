import { useId } from 'react'
import { theme } from '../../../styles/theme'

export function FilterPills({ options, value, onChange, label }) {
  return (
    <div role="group" aria-label={label} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {options.map(opt => {
        const key = typeof opt === 'string' ? opt : opt.value
        const label = typeof opt === 'string' ? opt : opt.label
        const active = value === key
        return (
          <button
            key={key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(key)}
            style={{
              minHeight: 44,
              padding: '6px 14px',
              borderRadius: theme.radius.full,
              fontSize: 12,
              fontWeight: 700,
              border: active ? `1px solid ${theme.tealDeep}` : `1px solid ${theme.border}`,
              background: active ? theme.tealMist : 'white',
              color: active ? theme.tealDeep : theme.gray600,
              cursor: 'pointer',
              fontFamily: theme.fontFamily,
              transition: `all ${theme.motion.fast}`,
              textTransform: 'capitalize',
            }}
          >
            {label}
          </button>
        )
      })}
    </div>
  )
}

export function DateRange({ from, to, onFrom, onTo }) {
  const id = useId()
  const inputStyle = {
    flex: 1,
    minHeight: 44,
    padding: '8px 12px',
    borderRadius: theme.radius.md,
    border: `1px solid ${theme.gray200}`,
    background: 'white',
    fontSize: 12,
    outline: 'none',
    boxSizing: 'border-box',
    fontFamily: theme.fontFamily,
  }
  return (
    <div style={{ display: 'flex', gap: 8 }}>
      <div style={{ flex: 1 }}>
        <label htmlFor={`${id}-from`} style={{ fontSize: 11, fontWeight: 700, color: theme.gray600, display: 'block', marginBottom: 4 }}>From</label>
        <input id={`${id}-from`} type="date" value={from || ''} onChange={(e) => onFrom(e.target.value)} style={inputStyle} />
      </div>
      <div style={{ flex: 1 }}>
        <label htmlFor={`${id}-to`} style={{ fontSize: 11, fontWeight: 700, color: theme.gray600, display: 'block', marginBottom: 4 }}>To</label>
        <input id={`${id}-to`} type="date" value={to || ''} onChange={(e) => onTo(e.target.value)} style={inputStyle} />
      </div>
    </div>
  )
}
