import { useId, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { theme } from '../../styles/theme'
import { GhostBtn, TealBtn } from '../../components/ui'
import { STOCK_ALERTS, DATE_FIELDS, NO_PRODUCT_FILTERS, activeFilterChips, dateFilterError, toggleAlert } from '../inventory/inventoryFilters'

const { navy, gray500, gray600, border, tealDeep, tealMist, danger } = theme
const field = { width: '100%', minHeight: 40, padding: '8px 10px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13, background: 'white', color: navy, boxSizing: 'border-box', minWidth: 0 }
const label = { display: 'block', fontSize: 12, fontWeight: 700, color: gray600, marginBottom: 4 }

// Filters of the Stock Validation product list: closed at first, chosen in the panel, used when Apply is pressed. What is
// applied stays visible as chips, each removable. The rules are Inventory's (inventoryFilters.js).
export default function StockValidationFilters({ categories, value, onChange }) {
  const uid = useId()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value)
  const chips = activeFilterChips(value)
  const error = dateFilterError(draft)
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }))
  const toggle = () => { setDraft(value); setOpen((o) => !o) }
  const use = (next) => { setDraft(next); onChange(next) }
  const apply = (e) => { e.preventDefault(); if (error) return; onChange(draft); setOpen(false) }

  return (
    <div style={{ marginBottom: 12 }}>
      <button type='button' onClick={toggle} aria-expanded={open} aria-controls={uid}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 40, padding: '8px 14px', borderRadius: theme.radius.md, border: `1px solid ${chips.length ? tealDeep : border}`, background: chips.length ? tealMist : 'white', color: chips.length ? tealDeep : gray600, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
        <SlidersHorizontal size={15} aria-hidden='true' /> Filters{chips.length ? ` (${chips.length})` : ''}
      </button>

      {open && (
        <form id={uid} onSubmit={apply} aria-label='Product filters' style={{ marginTop: 10, padding: 12, borderRadius: theme.radius.md, border: `1px solid ${border}`, background: theme.gray50, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))', gap: 12, alignItems: 'start' }}>
          <div>
            <label htmlFor={uid + 'cat'} style={label}>Category</label>
            <select id={uid + 'cat'} value={draft.category} onChange={(e) => set({ category: e.target.value })} style={field}>
              {categories.map((c) => <option key={c || 'none'} value={c}>{c === 'All' ? 'All categories' : c || 'No category'}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor={uid + 'df'} style={label}>Date to use</label>
            <select id={uid + 'df'} value={draft.dateField} onChange={(e) => set({ dateField: e.target.value })} style={field}>
              {DATE_FIELDS.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor={uid + 'dm'} style={label}>When</label>
            <select id={uid + 'dm'} value={draft.dateMode} onChange={(e) => set({ dateMode: e.target.value })} style={field}>
              <option value=''>Any date</option><option value='day'>On one date</option><option value='range'>Between two dates</option>
            </select>
          </div>
          {draft.dateMode && (
            <div>
              <label htmlFor={uid + 'from'} style={label}>{draft.dateMode === 'day' ? 'Date' : 'From'}</label>
              <input id={uid + 'from'} type='date' value={draft.from} onChange={(e) => set({ from: e.target.value })} aria-invalid={!!error} aria-describedby={error ? uid + 'err' : undefined} style={field} />
            </div>
          )}
          {draft.dateMode === 'range' && (
            <div>
              <label htmlFor={uid + 'to'} style={label}>To</label>
              <input id={uid + 'to'} type='date' value={draft.to} onChange={(e) => set({ to: e.target.value })} aria-invalid={!!error} aria-describedby={error ? uid + 'err' : undefined} style={field} />
            </div>
          )}
          {error && <div id={uid + 'err'} role='alert' style={{ gridColumn: '1 / -1', fontSize: 12, color: danger }}>{error}</div>}
          <div role='group' aria-labelledby={uid + 'st'} style={{ gridColumn: '1 / -1' }}>
            <span id={uid + 'st'} style={label}>Stock <span style={{ fontWeight: 400, color: gray500 }}>(products matching any you select)</span></span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {STOCK_ALERTS.map((a) => {
                const on = draft.alerts.includes(a.key)
                return (
                  <button key={a.key} type='button' aria-pressed={on} onClick={() => set({ alerts: toggleAlert(draft.alerts, a.key) })}
                    style={{ minHeight: 36, padding: '7px 12px', borderRadius: theme.radius.full, border: `1px solid ${on ? tealDeep : border}`, background: on ? tealMist : 'white', color: on ? tealDeep : navy, fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>{on ? '✓ ' : ''}{a.label}</button>
                )
              })}
            </div>
          </div>
          <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <GhostBtn type='button' onClick={() => { use(NO_PRODUCT_FILTERS); setOpen(false) }}>Reset</GhostBtn>
            <TealBtn type='submit' disabled={!!error}>Apply filters</TealBtn>
          </div>
        </form>
      )}

      {chips.length > 0 && (
        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: gray500, fontWeight: 700 }}>Filtered by:</span>
          {chips.map((c) => (
            <button key={c.key} type='button' onClick={() => use(c.without)} aria-label={`Remove filter: ${c.label}`}
              style={{ minHeight: 32, padding: '6px 12px', borderRadius: theme.radius.full, border: `1px solid ${tealDeep}`, background: tealMist, color: tealDeep, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>{c.label} ✕</button>
          ))}
          <button type='button' onClick={() => use(NO_PRODUCT_FILTERS)} style={{ border: 'none', background: 'none', color: gray600, fontSize: 12, fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', padding: 6 }}>Clear all</button>
        </div>
      )}
    </div>
  )
}
