import { useId, useState } from 'react'
import { ChevronDown, ChevronUp, AlertTriangle } from 'lucide-react'
import { theme } from '../../../styles/theme'

const { navy, gray500, gray600, border, warning, warningBg, danger } = theme

// The low-stock names shown before "View all".
export const LOW_STOCK_PREVIEW = 8
const STORAGE_KEY = 'carehub.inventory.summaryOpen'

// A per-viewer convenience: whether this person last left the summary open. Never required (private windows, blocked
// storage): the page works the same without it.
function readOpen() {
  try { return window.localStorage.getItem(STORAGE_KEY) === '1' } catch { return false }
}
function writeOpen(open) {
  try { window.localStorage.setItem(STORAGE_KEY, open ? '1' : '0') } catch { /* storage unavailable: nothing to keep */ }
}

// One line of counts above the product list, with the figures and the low-stock names behind "Show summary"
// (pharmacy feedback 2026-12, item 4: the cards and the full low-stock list used to come before the search box).
// `children`: the summary cards. `onShowLow` / `onShowOut`: filter the list to those products.
export default function InventorySummary({ productCount, lowStock = [], outCount = 0, onShowLow, onShowOut, children }) {
  const uid = useId()
  const panelId = uid + '-summary'
  const [open, setOpen] = useState(readOpen)
  const [allNames, setAllNames] = useState(false)
  const toggle = () => setOpen(o => { writeOpen(!o); return !o })

  const linkBtn = (color) => ({ border: 'none', background: 'transparent', padding: 0, color, fontWeight: 700, fontSize: '12.5px', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 2 })
  const names = allNames ? lowStock : lowStock.slice(0, LOW_STOCK_PREVIEW)

  return (
    <div style={{ marginBottom: '14px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px 16px', flexWrap: 'wrap', padding: '10px 14px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', fontSize: '12.5px', color: gray600 }}>
        <span><strong style={{ color: navy }}>{productCount.toLocaleString()}</strong> product{productCount === 1 ? '' : 's'}</span>
        {lowStock.length > 0
          ? <button type='button' onClick={onShowLow} style={linkBtn(warning)}>{lowStock.length} running low</button>
          : <span>None running low</span>}
        {outCount > 0 && <button type='button' onClick={onShowOut} style={linkBtn(danger)}>{outCount} out of stock</button>}
        <button type='button' onClick={toggle} aria-expanded={open} aria-controls={panelId}
          style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 10px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', color: navy, fontWeight: 700, fontSize: '12px', cursor: 'pointer' }}>
          {open ? <ChevronUp size={14} aria-hidden='true' /> : <ChevronDown size={14} aria-hidden='true' />} {open ? 'Hide summary' : 'Show summary'}
        </button>
      </div>

      {open && (
        <div id={panelId} style={{ marginTop: '12px' }}>
          {children}
          {lowStock.length > 0 && (
            <div style={{ padding: '12px 16px', borderRadius: theme.radius.lg, background: warningBg, border: `1px solid ${warning}`, display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
              <AlertTriangle size={18} color={warning} style={{ flexShrink: 0 }} aria-hidden='true' />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, color: warning, fontSize: '13px' }}>{lowStock.length} item(s) running low</div>
                <div style={{ fontSize: '12px', color: gray500, marginTop: '4px', overflowWrap: 'anywhere' }}>
                  {names.map(p => p.name).join(' · ')}
                  {lowStock.length > LOW_STOCK_PREVIEW && (
                    <> {' '}
                      <button type='button' onClick={() => setAllNames(a => !a)} style={linkBtn(warning)}>
                        {allNames ? 'Show fewer' : `View ${lowStock.length - LOW_STOCK_PREVIEW} more`}
                      </button>
                    </>
                  )}
                </div>
                <button type='button' onClick={onShowLow} style={{ ...linkBtn(warning), marginTop: 6 }}>Show only these in the list</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
