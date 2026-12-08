// Ctrl/Cmd+K: jump to a section or run a shell action. It lists exactly the sections the sidebar lists (both come from
// visibleNavGroups over the verified permission map), so the palette can never open a section the sidebar hides.
// Accessible as a modal dialog with a combobox and listbox: arrow keys move, Enter selects, Escape closes, and focus
// returns to what was focused before it opened.
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { LogOut, RotateCcw, Search } from 'lucide-react'
import { theme } from '../../styles/theme'
import { visibleNavGroups } from './navigation.js'
import { SR_ONLY } from './ui'

const ACTIONS = [
  { key: 'action:refresh', label: 'Refresh data', icon: RotateCcw, group: 'Actions', type: 'action', run: 'onRefresh', keywords: ['reload', 'sync'] },
  { key: 'action:signout', label: 'Sign out', icon: LogOut, group: 'Actions', type: 'action', run: 'onSignOut', keywords: ['logout'] },
]

export function scoreItem(query, item) {
  const q = query.trim().toLowerCase()
  if (!q) return 1
  const label = item.label.toLowerCase()
  if (label === q) return 100
  if (label.startsWith(q)) return 80
  if (label.includes(q)) return 60
  if ((item.keywords || []).some((k) => k.includes(q))) return 40
  if ((item.group || '').toLowerCase().includes(q)) return 20
  let i = 0
  for (const ch of label) if (ch === q[i]) i += 1
  return i === q.length ? 10 : 0
}

export default function CommandPalette({ open, onClose, onNavigate, onSignOut, onRefresh, permissions, recent = [] }) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const returnFocusRef = useRef(null)
  const listId = useId()
  const titleId = useId()

  const sections = useMemo(() => visibleNavGroups(permissions).flatMap((g) => g.items.map((item) => ({ ...item, group: g.label, type: 'section' }))), [permissions])

  const results = useMemo(() => {
    const q = query.trim()
    if (!q) {
      const recentItems = recent.map((key) => sections.find((s) => s.key === key)).filter(Boolean).map((s) => ({ ...s, group: 'Recent' }))
      const recentKeys = new Set(recentItems.map((r) => r.key))
      return [...recentItems, ...sections.filter((s) => !recentKeys.has(s.key)), ...ACTIONS]
    }
    return [...sections, ...ACTIONS]
      .map((item) => ({ item, score: scoreItem(q, item) }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((r) => r.item)
  }, [query, sections, recent])

  useEffect(() => {
    if (!open) return undefined
    returnFocusRef.current = document.activeElement
    setQuery('')
    setActive(0)
    const t = setTimeout(() => inputRef.current?.focus(), 0)
    return () => {
      clearTimeout(t)
      returnFocusRef.current?.focus?.()
    }
  }, [open])

  useEffect(() => { setActive(0) }, [query])
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active])

  if (!open) return null

  function select(item) {
    onClose()
    if (item.type === 'section') onNavigate(item.key)
    else if (item.run === 'onSignOut') onSignOut()
    else if (item.run === 'onRefresh') onRefresh()
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') { e.preventDefault(); onClose() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(i + 1, results.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)) }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0) }
    else if (e.key === 'End') { e.preventDefault(); setActive(results.length - 1) }
    else if (e.key === 'Enter' && results[active]) { e.preventDefault(); select(results[active]) }
    else if (e.key === 'Tab') e.preventDefault() // focus stays on the search box; the list is driven by the arrows
  }

  let lastGroup = null
  const optionId = (i) => `${listId}-opt-${i}`

  return (
    <div onMouseDown={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: 'min(15vh, 120px)', background: theme.overlay }}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
        style={{ width: 'min(560px, calc(100vw - 24px))', maxHeight: 'min(480px, 80vh)', display: 'flex', flexDirection: 'column', background: theme.cardBg, borderRadius: 14, boxShadow: theme.elevation?.[4], overflow: 'hidden' }}
      >
        <h2 id={titleId} style={SR_ONLY}>Go to a section</h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '0 16px', borderBottom: `1px solid ${theme.border}` }}>
          <Search size={18} aria-hidden="true" color={theme.textLight} />
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={results[active] ? optionId(active) : undefined}
            aria-autocomplete="list"
            aria-label="Search sections and actions"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to…"
            style={{ flex: 1, minHeight: 52, border: 'none', outline: 'none', background: 'transparent', fontSize: 15, color: theme.textDark, fontFamily: 'inherit' }}
          />
          <kbd style={{ fontSize: 10, fontWeight: 700, padding: '3px 7px', borderRadius: 4, background: theme.hairline, color: theme.textLight, fontFamily: 'inherit' }}>Esc</kbd>
        </div>
        <ul ref={listRef} id={listId} role="listbox" aria-label="Results" style={{ listStyle: 'none', margin: 0, padding: '6px 0', overflowY: 'auto', flex: 1 }}>
          {results.length === 0 && <li role="presentation" style={{ padding: '28px 16px', textAlign: 'center', color: theme.textLight, fontSize: 13 }}>No section or action matches “{query}”.</li>}
          {results.map((item, i) => {
            const header = item.group !== lastGroup ? item.group : null
            lastGroup = item.group
            const Icon = item.icon
            const isActive = i === active
            return [
              header && <li key={`h-${header}-${i}`} role="presentation" style={{ padding: '10px 16px 4px', fontSize: 10.5, fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', color: theme.textLight }}>{header}</li>,
              <li
                key={item.key + (item.group === 'Recent' ? ':recent' : '')}
                id={optionId(i)}
                role="option"
                aria-selected={isActive}
                data-index={i}
                onClick={() => select(item)}
                onMouseMove={() => setActive(i)}
                style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, padding: '0 16px', cursor: 'pointer', background: isActive ? theme.tealMist : 'transparent', color: isActive ? theme.tealDeep : theme.textDark, fontSize: 13.5, fontWeight: 600 }}
              >
                <Icon size={16} aria-hidden="true" />
                <span style={{ flex: 1 }}>{item.label}</span>
                {item.type === 'section' && item.group === 'Recent' && <span style={{ fontSize: 11, color: theme.textLight }}>Recent</span>}
              </li>,
            ]
          })}
        </ul>
        <div aria-hidden="true" style={{ display: 'flex', gap: 16, justifyContent: 'center', padding: '8px 16px', borderTop: `1px solid ${theme.border}`, fontSize: 11, color: theme.textLight }}>
          <span>↑↓ move</span><span>↵ open</span><span>Esc close</span>
        </div>
      </div>
    </div>
  )
}
