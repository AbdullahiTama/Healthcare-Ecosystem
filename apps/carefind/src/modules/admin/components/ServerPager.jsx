// Previous / Next for a list the server pages (list_posts, list_user_profiles, list_businesses). The shared Pager
// offers 200 rows and "All", which these endpoints cap at 100, so a server-paged list uses a fixed page size and this
// control instead. `page` is one-based, as the server reads it. `total` is the server's exact count.
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { theme } from '../../../styles/theme'

const btn = (disabled) => ({
  minHeight: 44, minWidth: 44, padding: '6px 14px', borderRadius: theme.radius.sm, border: `1px solid ${theme.border}`,
  background: disabled ? theme.gray100 : 'white', color: disabled ? theme.gray400 : theme.navy, fontWeight: 700, fontSize: 12.5,
  cursor: disabled ? 'not-allowed' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4,
})

export default function ServerPager({ page, pageSize, total, shown, busy, onPageChange }) {
  if (total == null && page === 1 && shown < pageSize) return null
  const start = shown ? (page - 1) * pageSize + 1 : 0
  const end = (page - 1) * pageSize + shown
  const lastPage = total == null ? (shown < pageSize ? page : page + 1) : Math.max(1, Math.ceil(total / pageSize))
  if (lastPage <= 1 && page === 1) {
    return <p style={{ margin: '10px 4px', fontSize: 12, color: theme.gray500 }} aria-live="polite">{total ?? shown} in total</p>
  }
  const atFirst = page <= 1 || busy
  const atLast = page >= lastPage || busy
  return (
    <nav aria-label="Pagination" aria-busy={busy || undefined} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', padding: '12px 4px', fontSize: 12.5, color: theme.gray500 }}>
      <span aria-live="polite">{start.toLocaleString()} to {end.toLocaleString()}{total != null ? ` of ${total.toLocaleString()}` : ''}</span>
      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" style={btn(atFirst)} disabled={atFirst} onClick={() => onPageChange(page - 1)} aria-label="Previous page"><ChevronLeft size={14} aria-hidden="true" /> Previous</button>
        <button type="button" style={btn(atLast)} disabled={atLast} onClick={() => onPageChange(page + 1)} aria-label="Next page">Next <ChevronRight size={14} aria-hidden="true" /></button>
      </div>
    </nav>
  )
}
