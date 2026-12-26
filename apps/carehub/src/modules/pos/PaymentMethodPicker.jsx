import { useState } from 'react'
import { Plus, Settings as SettingsIcon } from 'lucide-react'
import { theme } from '../../styles/theme'
import { iconFor, BUILTIN_METHODS } from './paymentMethods'

const { border, gray500, gray600, navy, bg } = theme
const chipStyle = { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, padding: '7px 2px', borderRadius: theme.radius.md, cursor: 'pointer', fontWeight: 700, minWidth: 0 }
const cut = { maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', boxSizing: 'border-box' }

// The till's payment chips: the methods the business keeps on the main screen, and More (+) for the rest. The rest open in
// place, under the main ones, because the payment details scroll in their own area and would cut a floating menu.
export function PaymentMethodPicker({ main, more, value, onChange, onManage }) {
  const [open, setOpen] = useState(false)
  // The chosen method is always on screen, even when it lives under More.
  const chosenInMore = more.find((m) => m.name === value)
  const chip = (m) => {
    const Icon = iconFor(m)
    const on = value === m.name
    return (
      <button key={m.name} type='button' onClick={() => onChange(m.name)} aria-pressed={on} title={m.builtin ? undefined : m.name} className={`pos-pay-chip${on ? ' is-active' : ''}`} style={chipStyle}>
        <Icon size={15} aria-hidden='true' /><span style={{ fontSize: 10, ...(m.builtin ? null : { ...cut, padding: '0 2px' }) }}>{m.name}</span>
      </button>
    )
  }
  const grid = (n) => ({ display: 'grid', gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))`, gap: 6 })
  const shown = open ? more : chosenInMore ? [chosenInMore] : []
  return (
    <div role='group' aria-label='Payment method' style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', gap: 6 }}>
        <div style={{ ...grid(Math.min(main.length, 5) || 1), flex: 1, minWidth: 0 }}>{main.map(chip)}</div>
        {(more.length > 0 || onManage) && (
          <button type='button' onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls='pos-more-methods' aria-label='More payment methods' title='More payment methods'
            className='pos-pay-chip' style={{ ...chipStyle, justifyContent: 'center', width: 36, flexShrink: 0, alignSelf: 'flex-start', minHeight: 44 }}>
            <Plus size={16} aria-hidden='true' style={{ transform: open ? 'rotate(45deg)' : 'none' }} />
          </button>
        )}
      </div>
      <div id='pos-more-methods' hidden={!open && !shown.length} style={{ display: open || shown.length ? 'flex' : 'none', flexDirection: 'column', gap: 6 }}>
        {shown.length > 0 && <div style={grid(4)}>{shown.map(chip)}</div>}
        {open && more.length === 0 && <div style={{ fontSize: 11.5, color: gray500 }}>No other payment methods yet. Add your own, such as USSD or a mobile wallet.</div>}
        {open && onManage && (
          <button type='button' onClick={onManage} style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 5, minHeight: 32, padding: '4px 2px', border: 'none', background: 'none', color: theme.tealDeep, fontSize: 11.5, fontWeight: 700, cursor: 'pointer' }}>
            <SettingsIcon size={13} aria-hidden='true' /> Payment method settings
          </button>
        )}
      </div>
    </div>
  )
}

// One amount per method of a split payment: Cash, Transfer, POS, then the business's own methods the cashier adds.
export function SplitAmounts({ tenders, amounts, onChange }) {
  const builtin = tenders.filter((m) => BUILTIN_METHODS.includes(m))
  // A method that was switched off while its amount was typed stays, so the amount can be cleared.
  const added = Object.keys(amounts).filter((m) => !BUILTIN_METHODS.includes(m) && (tenders.includes(m) || amounts[m]))
  const rest = tenders.filter((m) => !builtin.includes(m) && !added.includes(m))
  const width = added.length ? 96 : 58
  return (
    <>
      {[...builtin, ...added].map((m) => (
        <div key={m} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span title={m} style={{ fontSize: 11.5, fontWeight: 600, width, flexShrink: 0, color: gray600, ...cut }}>{m}</span>
          <input type='number' value={amounts[m] ?? ''} onChange={(e) => onChange({ ...amounts, [m]: e.target.value })} aria-label={m + ' amount'}
            placeholder='0' style={{ flex: 1, minWidth: 0, padding: '8px 10px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 12.5, outline: 'none', background: bg, color: navy }} />
        </div>
      ))}
      {rest.length > 0 && (
        <select aria-label='Add another payment method to the split' value='' onChange={(e) => { if (e.target.value) onChange({ ...amounts, [e.target.value]: '' }) }}
          style={{ padding: '8px 10px', minHeight: 36, borderRadius: theme.radius.md, border: `1px dashed ${border}`, fontSize: 12, background: 'white', color: gray600 }}>
          <option value=''>+ Add another method</option>
          {rest.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      )}
    </>
  )
}
