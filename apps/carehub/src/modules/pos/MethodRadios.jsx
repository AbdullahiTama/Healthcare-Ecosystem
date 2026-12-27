import { theme } from '../../styles/theme'

const { tealDeep, tealMist, border, gray600 } = theme

// How one payment was made: one button per method, three to a row before it wraps (a business can have many of its own).
export default function MethodRadios({ label, methods, value, onChange }) {
  return (
    <div role='radiogroup' aria-label={label} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {methods.map((m) => {
        const on = value === m
        return (
          <button key={m} type='button' role='radio' aria-checked={on} onClick={() => onChange(m)}
            style={{ flex: '1 1 84px', minWidth: 0, padding: '10px 6px', borderRadius: theme.radius.md, fontWeight: 700, fontSize: 13, cursor: 'pointer', overflowWrap: 'anywhere',
              border: `1px solid ${on ? tealDeep : border}`, background: on ? tealMist : 'white', color: on ? tealDeep : gray600 }}>{m}</button>
        )
      })}
    </div>
  )
}
