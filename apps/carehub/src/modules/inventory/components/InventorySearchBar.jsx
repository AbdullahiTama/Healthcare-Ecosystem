import { useEffect, useId, useRef, useState } from 'react'
import { Search, Camera, SlidersHorizontal, X } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { STOCK_ALERTS } from '../inventoryFilters'

const { navy, gray400, gray500, gray600, border, tealDeep, tealMist, warning, warningBg, danger, dangerBg } = theme
const TONES = { warning: [warning, warningBg], danger: [danger, dangerBg] }

// Opening Inventory puts the cursor in the search box on a computer (a mouse or trackpad), not on a phone, where focus
// would open the keyboard over the list.
function prefersAutofocus() {
  try { return typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: fine)').matches } catch { return false }
}

// Search first (pharmacy feedback 2026-12, item 4): the search box is the first thing under the page title. Category and
// the four stock alerts (running low, out of stock, expired, expiring soon; inventoryFilters.js) live behind "Filters",
// closed by default, and what is applied shows as removable chips.
// `alerts`: the selected alert keys. `alertCounts`: { low, out, expired, expiring } within the search and category.
export default function InventorySearchBar({
  search, onSearch, onScan, categories = [], category, onCategory, alerts = [], alertCounts = {}, onToggleAlert, onClear,
}) {
  const uid = useId()
  const panelId = uid + '-filters'
  const inputRef = useRef(null)
  const active = (category && category !== 'All' ? 1 : 0) + alerts.length
  // Closed by default; alerts applied by a link (?stock=low, ?expiry=expired) still show as chips below the search box.
  const [open, setOpen] = useState(false)

  useEffect(() => { if (prefersAutofocus()) inputRef.current?.focus() }, [])

  const select = { width: '100%', padding: '9px 10px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', background: 'white', color: navy, minWidth: 0 }
  const label = { fontSize: '12px', fontWeight: 700, color: gray600 }
  const chip = (fg, bg) => ({ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: theme.radius.full, border: `1px solid ${fg}`, background: bg, color: fg, fontSize: '12px', fontWeight: 700, cursor: 'pointer' })

  return (
    <div style={{ marginBottom: '14px' }}>
      <div role='search' style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 240px', minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '0 14px' }}>
          <Search size={16} color={gray400} style={{ flexShrink: 0 }} aria-hidden='true' />
          <input ref={inputRef} type='search' value={search} onChange={e => onSearch(e.target.value)} placeholder='Search name, generic name or barcode...' aria-label='Search products'
            style={{ flex: 1, padding: '12px 0', border: 'none', fontSize: '14px', outline: 'none', background: 'transparent', color: navy, minWidth: 0 }} />
          {search && (
            <button type='button' onClick={() => { onSearch(''); inputRef.current?.focus() }} aria-label='Clear search'
              style={{ border: 'none', background: 'transparent', color: gray500, cursor: 'pointer', padding: 4, display: 'inline-flex' }}><X size={15} aria-hidden='true' /></button>
          )}
        </div>
        <button type='button' onClick={onScan} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '9px 14px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', color: gray600, fontWeight: 700, fontSize: '13px', cursor: 'pointer' }}>
          <Camera size={15} aria-hidden='true' /> Scan
        </button>
        <button type='button' onClick={() => setOpen(o => !o)} aria-expanded={open} aria-controls={panelId}
          style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '9px 14px', borderRadius: theme.radius.md, border: `1px solid ${active ? tealDeep : border}`, background: active ? tealMist : 'white', color: active ? tealDeep : gray600, fontWeight: 700, fontSize: '13px', cursor: 'pointer' }}>
          <SlidersHorizontal size={15} aria-hidden='true' /> Filters{active ? ` (${active})` : ''}
        </button>
      </div>

      {open && (
        <div id={panelId} style={{ marginTop: '10px', padding: '12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: theme.gray50,
          display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', alignItems: 'end' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
            <label htmlFor={uid + '-cat'} style={label}>Category</label>
            <select id={uid + '-cat'} value={category} onChange={e => onCategory(e.target.value)} style={select}>
              {categories.map(c => <option key={c} value={c}>{c === 'All' ? 'All categories' : c}</option>)}
            </select>
          </div>
          <div role='group' aria-labelledby={uid + '-alerts'} style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, gridColumn: '1 / -1' }}>
            <span id={uid + '-alerts'} style={label}>Stock alerts <span style={{ fontWeight: 400, color: gray500 }}>(select any; products matching one are shown)</span></span>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {STOCK_ALERTS.map(a => {
                const on = alerts.includes(a.key)
                const [fg, bg] = TONES[a.tone]
                const n = alertCounts[a.key] ?? 0
                return (
                  <button key={a.key} type='button' aria-pressed={on} onClick={() => onToggleAlert(a.key)}
                    aria-label={`${a.label}: ${n} product${n === 1 ? '' : 's'}`}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minHeight: 36, padding: '7px 12px', borderRadius: theme.radius.full,
                      border: `1px solid ${on ? fg : border}`, background: on ? bg : 'white', color: on ? fg : navy, fontSize: '12.5px', fontWeight: 700, cursor: 'pointer' }}>
                    <span aria-hidden='true'>{on ? '✓ ' : ''}{a.label}</span>
                    <span aria-hidden='true' style={{ minWidth: 22, padding: '1px 7px', borderRadius: theme.radius.full, background: n > 0 ? bg : theme.gray100, color: n > 0 ? fg : gray500, fontSize: '11.5px', textAlign: 'center' }}>{n.toLocaleString()}</span>
                  </button>
                )
              })}
            </div>
          </div>
          {active > 0 && (
            <button type='button' onClick={onClear} style={{ padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', color: navy, fontWeight: 700, fontSize: '12px', cursor: 'pointer' }}>
              Clear filters
            </button>
          )}
        </div>
      )}

      {active > 0 && (
        <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: '12px', color: gray500, fontWeight: 700 }}>Filtered by:</span>
          {category && category !== 'All' && (
            <button type='button' onClick={() => onCategory('All')} aria-label={`Remove filter: ${category}`} style={chip(tealDeep, tealMist)}>{category} ✕</button>
          )}
          {alerts.map(key => {
            const a = STOCK_ALERTS.find(x => x.key === key)
            if (!a) return null
            const [fg, bg] = TONES[a.tone]
            return (
              <button key={key} type='button' onClick={() => onToggleAlert(key)} aria-label={`Remove filter: ${a.label}`} style={chip(fg, bg)}>{a.label} ✕</button>
            )
          })}
        </div>
      )}
    </div>
  )
}
