// Choose the co-authors of a story from real CareFind members. Shows the lead writer (not removable), the
// co-authors chosen so far (each removable), and a search box that finds members by name.
//
// Accessibility: the search box is a combobox (WAI-ARIA 1.2 pattern) with a listbox of results; arrow keys move,
// Enter adds, Escape closes. Additions, removals and search states are announced in a polite live region; after a
// removal the focus returns to the search box.
//
// The list is only a proposal: the database checks it again when it is saved (_news_apply_contributors: real
// members only, no duplicates, not the lead writer, 10 at most).
//
// Props:
//   value      [{ id, name, avatarUrl, isVerified, label }]  co-authors in byline order
//   onChange   (next) => void
//   lead       { id, name, avatarUrl }                       the lead writer
//   leadLabel  text after the lead writer's name, e.g. "(you)"
//   search     async (query) => [{ id, name, avatarUrl, isVerified, label }]
//   hint       help text under the label
//   disabled
import { useEffect, useId, useRef, useState } from 'react'
import { BadgeCheck, Search, X } from 'lucide-react'
import { theme } from '../../styles/theme'
import { AuthorAvatar } from './Byline.jsx'
import { MAX_CONTRIBUTORS } from '../../lib/newsAuthors.js'
import { useT, useText } from '../../i18n/LanguageContext.jsx'

const MIN_QUERY = 2
const DEBOUNCE_MS = 250

const chip = { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 10, background: '#fff', border: `1px solid ${theme.border}` }
const tag = (lead) => ({ fontSize: 10.5, fontWeight: 800, padding: '2px 7px', borderRadius: 10, background: lead ? theme.tealMist : theme.bg, color: lead ? theme.tealDeep : theme.textMid, whiteSpace: 'nowrap' })

export default function ContributorPicker({ value = [], onChange, lead, leadLabel = '', search, hint, disabled = false }) {
  const t = useT()
  const text = useText()
  const ids = { label: useId(), hint: useId(), input: useId(), list: useId(), status: useId() }
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [state, setState] = useState('idle') // idle | loading | done | error
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [announcement, setAnnouncement] = useState('')
  const [retryKey, setRetryKey] = useState(0)
  const inputRef = useRef(null)
  const requestRef = useRef(0)
  const searchRef = useRef(search)
  searchRef.current = search // the latest search function, without re-running the effect when a parent re-renders

  const full = value.length >= MAX_CONTRIBUTORS
  const term = query.trim()
  const taken = new Set([lead?.id, ...value.map((v) => v.id)].filter(Boolean))
  const options = results.filter((r) => !taken.has(r.id))

  // Debounced search; a slower, older response never replaces a newer one.
  useEffect(() => {
    if (term.length < MIN_QUERY || disabled || full) {
      setResults([]); setState('idle'); setActive(-1)
      return undefined
    }
    const request = ++requestRef.current
    setState('loading')
    const t = setTimeout(async () => {
      try {
        const rows = await searchRef.current(term)
        if (request !== requestRef.current) return
        setResults(Array.isArray(rows) ? rows : [])
        setState('done')
        setActive(-1)
      } catch (err) {
        if (request !== requestRef.current) return
        console.error('[news] co-author search failed:', err)
        setResults([]); setState('error')
      }
    }, DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [term, disabled, full, retryKey])

  function add(item) {
    if (!item || taken.has(item.id) || full) return
    onChange([...value, item])
    setAnnouncement(`${item.name} added as a co-author.`)
    setQuery(''); setResults([]); setOpen(false); setActive(-1)
    inputRef.current?.focus()
  }

  function remove(item) {
    onChange(value.filter((v) => v.id !== item.id))
    setAnnouncement(`${item.name} removed.`)
    inputRef.current?.focus()
  }

  function onKeyDown(e) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      if (options.length) setActive((i) => (i + 1) % options.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (options.length) setActive((i) => (i <= 0 ? options.length - 1 : i - 1))
    } else if (e.key === 'Enter') {
      if (open && active >= 0 && options[active]) { e.preventDefault(); add(options[active]) }
    } else if (e.key === 'Escape') {
      if (open) { e.preventDefault(); setOpen(false); setActive(-1) }
    }
  }

  const showList = open && state === 'done' && options.length > 0
  let statusText = ''
  if (full) statusText = text('ui.authors.full', { max: MAX_CONTRIBUTORS })
  else if (state === 'loading') statusText = text('ui.authors.searching')
  else if (state === 'done' && !options.length) statusText = results.length ? text('ui.authors.allCredited') : text('ui.authors.noMatch', { term })
  else if (state === 'done') statusText = text(options.length === 1 ? 'ui.authors.foundOne' : 'ui.authors.foundMany', { count: options.length })
  else if (term.length > 0 && term.length < MIN_QUERY) statusText = text('ui.authors.typeMore', { min: MIN_QUERY })

  return (
    <div role="group" aria-labelledby={ids.label} aria-describedby={hint ? ids.hint : undefined} style={{ background: theme.bg, borderRadius: 12, padding: 12 }}>
      <p id={ids.label} style={{ margin: '0 0 4px', fontSize: 12.5, fontWeight: 800, color: theme.navy }}>{t('ui.authors.title')}</p>
      {hint && <p id={ids.hint} style={{ margin: '0 0 10px', fontSize: 11, color: theme.textLight, lineHeight: 1.45 }}>{hint}</p>}

      <ul aria-label={text('ui.authors.credited')} style={{ listStyle: 'none', margin: '0 0 10px', padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {lead && (
          <li style={chip}>
            <AuthorAvatar author={lead} size={28} />
            <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 700, color: theme.navy, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {lead.name}{leadLabel ? ` ${leadLabel}` : ''}
            </span>
            <span style={tag(true)}>{t('ui.authors.lead')}</span>
          </li>
        )}
        {value.map((c) => (
          <li key={c.id} style={chip}>
            <AuthorAvatar author={c} size={28} />
            <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, color: theme.navy, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {c.name}
              {c.isVerified && <BadgeCheck size={13} color={theme.tealDeep} aria-label={text('ui.common.verified')} style={{ marginLeft: 4, verticalAlign: '-2px' }} />}
            </span>
            <span style={tag(false)}>{t('ui.authors.coAuthor')}</span>
            <button
              type="button"
              onClick={() => remove(c)}
              disabled={disabled}
              aria-label={text('ui.authors.remove', { name: c.name })}
              style={{ width: 36, height: 36, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', background: 'none', color: theme.gray500, cursor: disabled ? 'not-allowed' : 'pointer', borderRadius: 8, flexShrink: 0 }}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>

      <label htmlFor={ids.input} style={{ display: 'block', fontSize: 12, fontWeight: 700, color: theme.navy, marginBottom: 5 }}>{t('ui.authors.add')}</label>
      <div style={{ position: 'relative' }}>
        <Search size={14} aria-hidden="true" style={{ position: 'absolute', left: 11, top: 14, color: theme.textLight }} />
        <input
          ref={inputRef}
          id={ids.input}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showList}
          aria-controls={ids.list}
          aria-activedescendant={showList && active >= 0 ? `${ids.list}-${active}` : undefined}
          aria-describedby={ids.status}
          autoComplete="off"
          value={query}
          maxLength={80}
          disabled={disabled || full}
          placeholder={full ? text('ui.authors.limit') : text('ui.authors.searchHint')}
          onChange={(e) => { setQuery(e.target.value); setOpen(true) }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={onKeyDown}
          style={{ width: '100%', boxSizing: 'border-box', minHeight: 44, padding: '10px 12px 10px 32px', fontSize: 14, border: `1px solid ${theme.border}`, borderRadius: 10, background: disabled || full ? theme.gray100 : '#fff', fontFamily: 'inherit' }}
        />
        <ul
          id={ids.list}
          role="listbox"
          aria-label={text('ui.authors.members')}
          hidden={!showList}
          style={{ display: showList ? 'block' : 'none', position: 'absolute', zIndex: 5, left: 0, right: 0, top: 'calc(100% + 4px)', margin: 0, padding: 4, listStyle: 'none', background: '#fff', border: `1px solid ${theme.border}`, borderRadius: 10, boxShadow: '0 8px 24px rgba(15,23,42,0.12)', maxHeight: 280, overflowY: 'auto' }}
        >
          {options.map((o, i) => (
            <li
              key={o.id}
              id={`${ids.list}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => add(o)}
              onMouseEnter={() => setActive(i)}
              style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', minHeight: 44, borderRadius: 8, cursor: 'pointer', background: i === active ? theme.tealMist : 'transparent' }}
            >
              <AuthorAvatar author={o} size={30} />
              <span style={{ minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 13.5, fontWeight: 700, color: theme.navy }}>
                  {o.name}
                  {o.isVerified && <BadgeCheck size={13} color={theme.tealDeep} aria-label={text('ui.common.verified')} style={{ marginLeft: 4, verticalAlign: '-2px' }} />}
                </span>
                {o.label && <span style={{ display: 'block', fontSize: 11.5, color: theme.textLight }}>{o.label}</span>}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div id={ids.status} role="status" aria-live="polite" style={{ marginTop: 6, fontSize: 11.5, color: state === 'error' ? theme.danger : theme.textLight, minHeight: 16 }}>
        {state === 'error' ? t('ui.authors.searchFailed') : statusText}
        <span style={{ position: 'absolute', left: -9999 }}>{announcement}</span>
      </div>
      {state === 'error' && (
        <button type="button" onClick={() => setRetryKey((k) => k + 1)} style={{ marginTop: 4, minHeight: 32, padding: '0 10px', borderRadius: 8, border: `1px solid ${theme.border}`, background: '#fff', color: theme.tealDeep, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
          {t('ui.common.tryAgain')}
        </button>
      )}
    </div>
  )
}
