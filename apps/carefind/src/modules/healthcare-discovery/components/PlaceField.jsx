// "Where": a text field with Google place suggestions (Places API (New), lib/placesAutocomplete.js).
//
// ARIA combobox (list autocomplete): arrow keys move through suggestions, Enter chooses, Escape closes. Typing and
// pressing Search without choosing works exactly as before (a state name), so the field never depends on Google.
// Suggestions are debounced, start at three characters, and show "Google Maps" attribution while they are on screen.
import { useEffect, useId, useRef, useState } from 'react'
import { theme } from '../../../styles/theme'
import { DEBOUNCE_MS, MIN_CHARS, createPlacesSession, loadPlacesLibrary } from '../../../lib/placesAutocomplete.js'

export default function PlaceField({ value, onChange, onPick, coords = null, style, loadLibrary = loadPlacesLibrary }) {
  const id = useId()
  const listId = `${id}-list`
  const [lib, setLib] = useState(null)
  const [items, setItems] = useState([])
  const [active, setActive] = useState(-1)
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState(null)
  const session = useRef(null)
  const typed = useRef(false)

  // Load Google only once the person starts typing: a visit that never uses the field costs nothing.
  useEffect(() => {
    if (lib || !typed.current || String(value || '').trim().length < MIN_CHARS) return undefined
    let cancelled = false
    loadLibrary().then((l) => { if (!cancelled && l) setLib(l) })
    return () => { cancelled = true }
  }, [value, lib, loadLibrary])

  useEffect(() => {
    if (lib && !session.current) session.current = createPlacesSession(lib, { coords })
  }, [lib, coords])

  useEffect(() => {
    const text = String(value || '').trim()
    if (!session.current || !typed.current || text.length < MIN_CHARS) { setItems([]); setOpen(false); return undefined }
    let cancelled = false
    const t = setTimeout(() => {
      session.current.suggest(text)
        .then((rows) => { if (!cancelled) { setItems(rows); setActive(-1); setOpen(rows.length > 0) } })
        .catch((e) => { if (!cancelled) { console.warn('[places] suggestions failed:', e?.message); setItems([]); setOpen(false) } })
    }, DEBOUNCE_MS)
    return () => { cancelled = true; clearTimeout(t) }
  }, [value, lib])

  async function choose(item) {
    setOpen(false)
    setItems([])
    typed.current = false
    onChange(item.main)
    try {
      const picked = await session.current.choose(item)
      setStatus(null)
      onPick(picked)
    } catch (e) {
      console.warn('[places] place details failed:', e?.message)
      setStatus('That place could not be looked up. Press Search to look for it by name.')
    }
  }

  function onKeyDown(e) {
    if (!open || !items.length) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % items.length) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i <= 0 ? items.length - 1 : i - 1)) }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(items[active]) }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false) }
  }

  return (
    <div style={{ position: 'relative', flex: 1 }}>
      <label htmlFor={id} style={labelStyle}>Where (state, town or area)</label>
      <input id={id} value={value} maxLength={80} placeholder="e.g. Ikeja or Kano" autoComplete="off" style={style}
        role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={listId}
        aria-activedescendant={open && active >= 0 ? `${id}-opt-${active}` : undefined}
        onChange={(e) => { typed.current = true; setStatus(null); onChange(e.target.value) }}
        onKeyDown={onKeyDown} onBlur={() => setTimeout(() => setOpen(false), 150)} />
      <ul id={listId} role="listbox" aria-label="Place suggestions" hidden={!open}
        style={{ position: 'absolute', zIndex: 10, left: 0, right: 0, margin: '4px 0 0', padding: 0, listStyle: 'none', background: '#fff', border: `1px solid ${theme.border}`, borderRadius: 10, boxShadow: '0 6px 18px rgba(0,0,0,0.12)' }}>
        {items.map((item, i) => (
          <li key={item.id || i} id={`${id}-opt-${i}`} role="option" aria-selected={i === active}
            onMouseDown={(e) => { e.preventDefault(); choose(item) }}
            style={{ padding: '10px 12px', minHeight: 44, boxSizing: 'border-box', cursor: 'pointer', background: i === active ? '#E8F5F1' : '#fff', borderBottom: `1px solid ${theme.border}` }}>
            <span style={{ display: 'block', fontSize: 14, fontWeight: 700, color: theme.navy }}>{item.main}</span>
            {item.secondary && <span style={{ display: 'block', fontSize: 12, color: '#4B5B55' }}>{item.secondary}</span>}
          </li>
        ))}
        {open && <li role="presentation" style={{ padding: '6px 12px', fontSize: 11, color: '#5F6368', textAlign: 'right' }}>Suggestions from Google Maps</li>}
      </ul>
      {status && <p role="status" style={{ margin: '4px 0 0', fontSize: 12, color: '#9A3412' }}>{status}</p>}
    </div>
  )
}

const labelStyle = { display: 'block', fontSize: 12.5, fontWeight: 700, color: theme.navy, marginBottom: 4 }
