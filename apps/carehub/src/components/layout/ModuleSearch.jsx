import { useEffect, useId, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { theme } from '../../styles/theme'

const { tealDeep, tealMist, border, gray600, gray500, gray400, navy } = theme

const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

// The modules whose name (or section) holds every word typed. Names that start with the text come first; otherwise the
// menu's own order is kept. `groups` is the sidebar's resolved list, so nothing the person cannot open can appear.
export function searchModules(groups, query) {
  const words = fold(query).split(' ').filter(Boolean)
  if (!words.length) return []
  const rows = groups.flatMap((g) => g.items.map(([id, Icon, label]) => ({ id, Icon, label, group: g.label })))
  const hits = rows.filter((r) => words.every((w) => fold(`${r.label} ${r.group}`).includes(w)))
  const q = words.join(' ')
  const rank = (r) => (fold(r.label).startsWith(q) ? 0 : fold(r.label).includes(q) ? 1 : 2)
  return hits.map((r, i) => [r, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([r]) => r)
}

export function ModuleSearchButton({ open, onClick, buttonRef, controls, compact = false }) {
  return (
    <button ref={buttonRef} type='button' onClick={onClick} aria-label={open ? 'Close module search' : 'Search modules'} title='Search modules'
      aria-expanded={open} aria-controls={open ? controls : undefined}
      style={{ flexShrink: 0, width: compact ? '100%' : 34, height: 34, display: 'flex', alignItems: 'center', justifyContent: 'center', border: 'none',
        borderRadius: theme.radius.md, cursor: 'pointer', background: open ? tealMist : 'transparent', color: open ? tealDeep : gray600 }}>
      {open ? <X size={15} aria-hidden='true' /> : <Search size={15} aria-hidden='true' />}
    </button>
  )
}

// The field and its results. `onClose(restoreFocus)` puts the sidebar back as it was.
export function ModuleSearchPanel({ id, groups, onPick, onClose }) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef(null)
  const listId = useId()
  useEffect(() => { input.current?.focus() }, [])
  const typed = query.trim().length > 0
  const results = searchModules(groups, query)
  const current = Math.min(active, Math.max(results.length - 1, 0))

  function onKeyDown(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() }
    else if (e.key === 'ArrowDown' && results.length) { e.preventDefault(); setActive((current + 1) % results.length) }
    else if (e.key === 'ArrowUp' && results.length) { e.preventDefault(); setActive((current - 1 + results.length) % results.length) }
    else if (e.key === 'Enter' && results[current]) { e.preventDefault(); onPick(results[current].id) }
  }

  return (
    <div id={id} role='search' style={{ marginTop: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, border: `1px solid ${border}`, borderRadius: theme.radius.md, background: 'white', padding: '0 8px' }}>
        <Search size={14} aria-hidden='true' style={{ color: gray400, flexShrink: 0 }} />
        <input ref={input} type='text' role='combobox' aria-label='Search modules' aria-autocomplete='list' aria-expanded={typed} aria-controls={listId}
          aria-activedescendant={typed && results.length ? `${listId}-${current}` : undefined}
          placeholder='Search modules' autoComplete='off' value={query}
          onChange={(e) => { setQuery(e.target.value); setActive(0) }} onKeyDown={onKeyDown}
          style={{ flex: 1, minWidth: 0, border: 'none', background: 'transparent', padding: '9px 0', fontSize: 13, color: navy }} />
        {query && (
          <button type='button' aria-label='Clear search' onClick={() => { setQuery(''); setActive(0); input.current?.focus() }}
            style={{ display: 'flex', background: 'none', border: 'none', color: gray400, cursor: 'pointer', padding: 4 }}>
            <X size={13} aria-hidden='true' />
          </button>
        )}
      </div>
      <div role='status' style={{ fontSize: 11, color: gray500, padding: typed ? '6px 10px 2px' : 0 }}>
        {typed ? (results.length ? `${results.length} module${results.length === 1 ? '' : 's'} found` : 'No module matches. Check the spelling, or ask the owner if you need access.') : ''}
      </div>
      <div role='listbox' id={listId} aria-label='Modules found'>
        {results.map((r, i) => (
          <button key={r.id} id={`${listId}-${i}`} type='button' role='option' aria-selected={i === current} onClick={() => onPick(r.id)}
            style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '9px 10px', borderRadius: 10, border: 'none', cursor: 'pointer',
              fontWeight: 600, fontSize: 12, textAlign: 'left', background: i === current ? tealMist : 'transparent', color: i === current ? tealDeep : gray600 }}>
            <r.Icon size={16} strokeWidth={2} aria-hidden='true' style={{ flexShrink: 0 }} />{r.label}
          </button>
        ))}
      </div>
    </div>
  )
}
