import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, ArrowDown, ArrowUpDown } from 'lucide-react'
import { theme } from '../../theme'
import { useBreakpoint } from './useBreakpoint'
import { Card } from './Card'
import { CardSkeleton } from './State'
import { Empty } from './State'
import { ErrorState } from './State'
import { pageWindow } from './pageSize'
import { Pager } from './Pager'

// The single place the ecosystem decides what an absent cell says. Both apps
// import this rather than writing their own placeholder, so a table rendered in
// CareHub and the same table rendered in CareFind read identically.
// Clinical and regulatory screens use "Not recorded" instead, because there the
// absence of a value is itself the finding.
export const NOT_SET = 'Not set'

// DataTable (Stage 3 / Slice 6). Promoted from CareHub's table/card list into
// the shared package so CareFind can use the same table. One column model
// renders as either a desktop <table> (with an automatic mobile → card-list
// transform) or a rich card list (`variant="cards"`).
//
// States: `loading` → skeleton rows; `error` → ErrorState with retry; empty →
// shared Empty (or the caller's `empty`). Sorting: mark columns `sortable`,
// with optional `sortValue(row)` for computed values; nulls always sort last.
// `actions(row)`: optional trailing column of per-row controls. On the desktop table it is pinned to the right edge
// (position: sticky), so Edit / Delete stay in view when a wide table scrolls sideways on a laptop
// (pharmacy feedback 2026-12: users had to scroll horizontally to reach them).
// `onRowClick`/`rowStyle`: row interaction (rowStyle can tint rows, e.g. the
// Inventory low-stock / Appointments "today" highlights).
// Pagination: pass `pageSize` (the table's default rows per page) to page the
// rows. `page` / `setPage` make the page controlled, so the caller decides when
// it goes back to the first one (on a filter change, not on a delete); without
// them the table keeps its own page and goes back to the first when the number
// of rows changes. `total` sets the default count line ("N items"); the page
// range always counts the rows given. Previous / Next are shown at every width, the phone card list included.
// A `page` beyond the last page (rows were deleted from it) shows the last
// page, and the buttons move from the page shown, so a caller can keep its page
// across a delete instead of resetting to the first one.
// Rows per page (owner review 2026-12-01): every paged table offers 25, 50,
// 100, 200, a custom whole number and All (Pager.jsx, pageSize.js). The choice starts at
// `pageSize` and lives in the table; `onPageSizeChange(size)` reports it (a
// number, or 'all'). Changing it keeps the first row on screen.
// `mobileCard(row)` (table variant only): the mobile card-list transform;
// defaults to a label/value card built from the columns.
// `renderCard(row)` (cards variant only): the rich card body.
//
// The row hover is handled by an injected `.ds-data-row` rule (inline styles
// cannot express :hover); it replaces CareHub's app-scoped `.ch-data-row`.
const DATA_ROW_STYLES = `
.ds-data-row td { transition: background 0.12s ease; }
.ds-data-row:hover td { background: ${theme.gray50}; }
.ds-actions-cell { position: sticky; right: 0; z-index: 1; background: var(--ds-row-bg, white); box-shadow: -8px 0 8px -8px rgba(15, 23, 42, 0.18); white-space: nowrap; }
th.ds-actions-cell { background: ${theme.gray50}; }
.ds-sort-btn:focus { outline: none; }
.ds-sort-btn:focus-visible { outline: 2px solid ${theme.tealDeep}; outline-offset: 2px; border-radius: 4px; }
.ds-sort-btn:hover { color: ${theme.textMid}; }`
if (typeof document !== 'undefined' && !document.getElementById('ds-data-row-styles')) {
  const style = document.createElement('style')
  style.id = 'ds-data-row-styles'
  style.textContent = DATA_ROW_STYLES
  document.head.appendChild(style)
}

// Header and card labels use gray600 (about 5.6:1 on the header tint): the earlier gray400 was about 2.4:1, too faint
// for 11px text to meet WCAG 2.2 AA.
const thStyle = {
  padding: '12px 14px', fontSize: theme.type.caption.size, fontWeight: 700, color: theme.gray600,
  letterSpacing: theme.type.caption.letterSpacing, textTransform: 'uppercase', whiteSpace: 'nowrap',
}
const cellStyle = { padding: '12px 14px' }
const labelStyle = { fontSize: theme.type.caption.size, fontWeight: 700, color: theme.gray600, textTransform: 'uppercase' }
const valueStyle = { fontSize: 13, color: theme.navy, textAlign: 'right' }

export function DataTable({ rows = [], columns = [], actions, onRowClick, rowStyle, count, empty, loading, error, onRetry, page, setPage, pageSize, onPageSizeChange, total, variant = 'table', renderCard, mobileCard }) {
  const { isMobile } = useBreakpoint()
  const topRef = useRef(null)
  const [sortKey, setSortKey] = useState(null)
  const [sortDir, setSortDir] = useState('asc')

  // Rows per page: starts at the caller's default; a new default from the caller replaces the choice.
  const [size, setSize] = useState(pageSize)
  useEffect(() => { setSize(pageSize) }, [pageSize])
  // The page: the caller's when controlled, otherwise the table's own, back to the first when the row count changes.
  const controlled = page != null && setPage != null
  const [ownPage, setOwnPage] = useState(0)
  useEffect(() => { if (!controlled) setOwnPage(0) }, [rows.length, controlled])
  const currentPage = controlled ? page : ownPage
  const changePage = controlled ? setPage : setOwnPage

  const sortable = columns.some(c => c.sortable)
  const sorted = useMemo(() => {
    if (!sortKey) return rows
    const col = columns.find(c => c.key === sortKey)
    if (!col) return rows
    const get = col.sortValue || (r => r[col.key])
    const dir = sortDir === 'desc' ? -1 : 1
    return [...rows].sort((a, b) => {
      const av = get(a); const bv = get(b)
      if (av == null && bv == null) return 0
      if (av == null) return 1
      if (bv == null) return -1
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir
      return String(av).localeCompare(String(bv)) * dir
    })
  }, [rows, columns, sortKey, sortDir])

  const hasPagination = pageSize != null
  const win = hasPagination ? pageWindow(sorted.length, currentPage, size) : null
  const visible = hasPagination ? sorted.slice(win.start, win.end) : sorted
  const shown = total != null ? total : rows.length

  if (loading) return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: theme.space[6] }}>
      {[0, 1, 2].map(i => <CardSkeleton key={i} />)}
    </div>
  )
  if (error) return <ErrorState message={error} onRetry={onRetry} />
  if (rows.length === 0) return empty || <Empty message="Nothing here yet" />

  const toggleSort = (col) => {
    if (!col.sortable) return
    if (sortKey !== col.key) { setSortKey(col.key); setSortDir('asc'); return }
    setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))
  }

  const sortBar = sortable && variant === 'cards' && (
    <div role="group" aria-label="Sort" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: theme.space[6] }}>
      {columns.filter(c => c.sortable).map(c => {
        const active = sortKey === c.key
        return (
          <button key={c.key} onClick={() => toggleSort(c)} aria-pressed={active}
            style={{ padding: '6px 12px', borderRadius: theme.radius.full, border: active ? `1px solid ${theme.tealDeep}` : `1px solid ${theme.border}`, background: active ? theme.tealMist : 'white', color: active ? theme.tealDeep : theme.gray600, fontSize: 11.5, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            {c.label}
            {active && (sortDir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
          </button>
        )
      })}
    </div>
  )

  const countLine = (count || shown) != null && (
    <div style={{ fontSize: 12, color: theme.gray500, marginBottom: theme.space[6], fontWeight: 600 }}>{count || `${shown} item${shown !== 1 ? 's' : ''}`}</div>
  )

  const defaultCardBody = (row) => (
    <div>
      {columns.map(c => (
        <div key={c.key} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '6px 0', borderBottom: `1px solid ${theme.gray100}` }}>
          <span style={labelStyle}>{c.label}</span>
          <span style={valueStyle}>{c.render ? c.render(row) : String(row[c.key] ?? NOT_SET)}</span>
        </div>
      ))}
    </div>
  )

  const actionsRow = (row) => actions && (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: theme.space[6] }}>{actions(row)}</div>
  )

  // Moves from the page shown (Pager reads the safe page), never from a stale `page` beyond the
  // end. On a phone the list is long and the buttons are at its foot, so the
  // new page is brought into view from its top.
  const goTo = (p) => {
    changePage(p)
    if (isMobile) topRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
  }
  const onSizeChange = (next, nextPage) => {
    setSize(next)
    changePage(nextPage)
    onPageSizeChange?.(next)
  }
  const pagination = (inside) => hasPagination && (
    <Pager total={sorted.length} page={win.page} size={size} onPageChange={goTo} onSizeChange={onSizeChange} inside={inside} />
  )

  // ── CARDS VARIANT (rich card lists: Orders, Stock, Clients) ────────────────
  if (variant === 'cards') {
    return (
      <div ref={topRef}>
        {countLine}
        {sortBar}
        <div style={{ display: 'flex', flexDirection: 'column', gap: theme.space[6] }}>
          {visible.map(row => (
            <Card key={row.id} onClick={onRowClick ? () => onRowClick(row) : undefined} style={{ padding: 0, overflow: 'hidden', ...(rowStyle ? rowStyle(row) : {}) }}>
              {renderCard ? renderCard(row) : (
                <div style={{ padding: theme.space[8] }}>
                  {defaultCardBody(row)}
                  {actionsRow(row)}
                </div>
              )}
            </Card>
          ))}
        </div>
        {pagination(false)}
      </div>
    )
  }

  // ── TABLE VARIANT ──────────────────────────────────────────────────────────
  // Mobile → card-list transform: at phone width the same column model renders
  // as stacked cards (or the caller's `mobileCard`) instead of a horizontal-
  // scroll table, matching the mobile-first pattern for long lists.
  // The phone list pages like the table: before, it showed only the first page
  // and no Previous / Next at all, so the rest of a long list was unreachable.
  if (isMobile) {
    return (
      <div ref={topRef} style={{ display: 'flex', flexDirection: 'column', gap: theme.space[6] }}>
        {countLine}
        {visible.map(row => (
          <Card key={row.id} onClick={onRowClick ? () => onRowClick(row) : undefined} style={{ padding: theme.space[8], ...(rowStyle ? rowStyle(row) : {}) }}>
            {mobileCard ? mobileCard(row) : (
              <div>
                {defaultCardBody(row)}
                {actionsRow(row)}
              </div>
            )}
          </Card>
        ))}
        {pagination(false)}
      </div>
    )
  }

  return (
    <div ref={topRef}>
      {countLine}
      <Card style={{ padding: 0, overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ borderBottom: `1px solid ${theme.border}`, background: theme.gray50 }}>
                {columns.map(c => {
                  const active = c.sortable && sortKey === c.key
                  // A sortable header is a real button inside the cell, so it is reachable with Tab and works with
                  // Enter/Space; the cell carries aria-sort so a screen reader announces the current order.
                  return (
                    <th key={c.key}
                      aria-sort={c.sortable ? (active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none') : undefined}
                      style={{ ...thStyle, textAlign: c.align || 'left' }}>
                      {c.sortable ? (
                        <button type="button" className="ds-sort-btn" onClick={() => toggleSort(c)}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: 0, border: 'none', background: 'none', font: 'inherit', color: 'inherit', textTransform: 'inherit', letterSpacing: 'inherit', cursor: 'pointer' }}>
                          {c.label}
                          {active
                            ? (sortDir === 'asc' ? <ArrowUp size={11} aria-hidden="true" /> : <ArrowDown size={11} aria-hidden="true" />)
                            : <ArrowUpDown size={11} aria-hidden="true" style={{ opacity: 0.45 }} />}
                        </button>
                      ) : c.label}
                    </th>
                  )
                })}
                {actions && <th className="ds-actions-cell" style={{ ...thStyle, textAlign: 'left' }}>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {visible.map(row => {
                const extra = rowStyle ? rowStyle(row) : {}
                return (
                  <tr key={row.id} className="ds-data-row" onClick={onRowClick ? () => onRowClick(row) : undefined}
                    style={{ borderBottom: `1px solid ${theme.gray100}`, cursor: onRowClick ? 'pointer' : 'default', transition: 'background 0.12s ease', ...extra }}>
                    {columns.map(c => (
                      <td key={c.key} style={{ ...cellStyle, textAlign: c.align || 'left' }}>{c.render ? c.render(row) : String(row[c.key] ?? NOT_SET)}</td>
                    ))}
                    {/* The pinned cell paints its own background (it covers cells scrolled under it): the row's tint. */}
                    {actions && <td className="ds-actions-cell" style={{ ...cellStyle, '--ds-row-bg': extra.background || 'white' }}>{actions(row)}</td>}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {pagination(true)}
      </Card>
    </div>
  )
}

export default DataTable
