import { useId, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { theme } from '../../theme'
import { PAGE_SIZE_OPTIONS, ALL_ROWS, isAllRows, parsePageSize, pageWindow, pageAfterResize, pageSizeChoice } from './pageSize'

// The foot of a paged list: the range shown, Rows per page (25, 50, 100, 200, Custom, All) and Previous / Next.
// Owner review 2026-12-01, item 2. DataTable renders it under every paged table; screens with their own table
// (Purchases, Expenses) render it under theirs, so every list pages the same way.
//
// Controlled: `page` (zero-based) and `size` (a number, or 'all') belong to the caller.
//   total            rows in the whole list (all pages)
//   onPageChange(p)  Previous / Next
//   onSizeChange(size, page)  a new size, and the page that keeps the first row on screen (pageAfterResize)
//   inside           drawn inside a Card (a top border), not under a card list
//   busy             a page is loading: the buttons wait
//   Open-ended lists (the server gives no count): pass total={null}, `shownCount` (rows on this page) and `hasMore`
//   (the server has rows after this page). The range reads "51 to 100" and Next is offered while `hasMore`.
//
// Shown while there is more than one page, or more rows than the smallest size (so a size that now fits everything
// can still be changed back); Previous / Next only while there is more than one page.
export function Pager({ total, page, size, onPageChange, onSizeChange, inside = false, busy = false, shownCount = 0, hasMore = false }) {
  const id = useId()
  // The custom size being typed (null while the field is closed) and why it was refused.
  const [customText, setCustomText] = useState(null)
  const [customError, setCustomError] = useState('')

  const openEnded = total == null
  const win = openEnded
    ? { page, start: isAllRows(size) ? 0 : page * size, end: (isAllRows(size) ? 0 : page * size) + shownCount, pageCount: hasMore ? page + 2 : page + 1 }
    : pageWindow(total, page, size)
  const known = openEnded ? win.end : total
  if (!(win.pageCount > 1 || known > PAGE_SIZE_OPTIONS[0])) return null

  const apply = (next) => {
    setCustomText(null)
    setCustomError('')
    onSizeChange(next, pageAfterResize(win.page, size, next, known))
  }
  const onSelect = (value) => {
    if (value === 'custom') {
      setCustomText(isAllRows(size) ? '' : String(size))
      setCustomError('')
      return
    }
    apply(value === ALL_ROWS ? ALL_ROWS : Number(value))
  }
  const submitCustom = () => {
    const r = parsePageSize(customText)
    if (!r.ok) { setCustomError(r.error); return }
    apply(r.value)
  }
  const cancelCustom = () => { setCustomText(null); setCustomError('') }

  const button = (disabled) => ({ minHeight: 40, minWidth: 44, padding: '6px 12px', borderRadius: theme.radius.sm, border: `1px solid ${theme.border}`, background: disabled ? theme.gray100 : 'white', color: disabled ? theme.gray400 : theme.navy, fontWeight: 700, fontSize: 12, cursor: disabled ? 'not-allowed' : 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4 })
  const range = isAllRows(size)
    ? `All ${known.toLocaleString()} shown${known > 2000 ? '. A list this long can take a moment to draw.' : ''}`
    : `${(win.start + 1).toLocaleString()} to ${win.end.toLocaleString()}${openEnded ? '' : ` of ${total.toLocaleString()}`}`
  const choice = pageSizeChoice(size)
  const atFirst = win.page === 0 || busy
  const atLast = win.page >= win.pageCount - 1 || busy

  return (
    <nav aria-label="Pagination" aria-busy={busy || undefined} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', ...(inside ? { padding: '12px 14px', borderTop: `1px solid ${theme.border}` } : { padding: '12px 4px' }), fontSize: 12, color: theme.gray500 }}>
      <span aria-live="polite">{range}</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <label htmlFor={id + '-size'} style={{ fontWeight: 600 }}>Rows per page</label>
          <select id={id + '-size'} value={customText != null ? 'custom' : choice} onChange={e => onSelect(e.target.value)}
            style={{ minHeight: 40, padding: '6px 10px', borderRadius: theme.radius.sm, border: `1px solid ${theme.border}`, background: 'white', color: theme.navy, fontWeight: 700, fontSize: 12 }}>
            {PAGE_SIZE_OPTIONS.map(n => <option key={n} value={String(n)}>{n}</option>)}
            <option value="custom">{choice === 'custom' && customText == null ? `Custom (${size})` : 'Custom'}</option>
            <option value={ALL_ROWS}>All</option>
          </select>
          {/* Choosing Custom again while it is selected fires no change, so a custom size gets its own button. */}
          {customText == null && choice === 'custom' && (
            <button type="button" onClick={() => onSelect('custom')} aria-label="Change custom rows per page" style={button(false)}>Change</button>
          )}
          {customText != null && (
            <>
              <input type="text" inputMode="numeric" autoFocus value={customText} aria-label="Custom number of rows per page"
                aria-invalid={customError ? 'true' : undefined} aria-describedby={customError ? id + '-error' : undefined}
                onChange={e => { setCustomText(e.target.value); setCustomError('') }}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submitCustom() } else if (e.key === 'Escape') { e.preventDefault(); cancelCustom() } }}
                style={{ width: 76, minHeight: 40, padding: '6px 10px', borderRadius: theme.radius.sm, border: `1px solid ${customError ? theme.danger : theme.border}`, color: theme.navy, fontSize: 12, boxSizing: 'border-box' }} />
              <button type="button" onClick={submitCustom} style={button(false)}>Apply</button>
              <button type="button" onClick={cancelCustom} style={button(false)}>Cancel</button>
              {customError && <span id={id + '-error'} role="alert" style={{ flexBasis: '100%', color: theme.danger, fontWeight: 600 }}>{customError}</span>}
            </>
          )}
        </div>
        {win.pageCount > 1 && (
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" onClick={() => onPageChange(Math.max(0, win.page - 1))} disabled={atFirst} aria-label="Previous page" style={button(atFirst)}><ChevronLeft size={13} aria-hidden="true" /> {inside ? 'Previous' : 'Prev'}</button>
            <button type="button" onClick={() => onPageChange(Math.min(win.pageCount - 1, win.page + 1))} disabled={atLast} aria-label="Next page" style={button(atLast)}>Next <ChevronRight size={13} aria-hidden="true" /></button>
          </div>
        )}
      </div>
    </nav>
  )
}

export default Pager
