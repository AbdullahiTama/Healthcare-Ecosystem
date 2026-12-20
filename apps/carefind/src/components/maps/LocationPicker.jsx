import { useEffect, useRef, useState, useId } from 'react'
import { openMap } from '@care-ecosystem/design-system/components/maps/mapEngine'
import { geocoder as defaultGeocoder } from '../../services/geo/geocoder.js'
import { mapOptions } from '../../services/geo/tiles.js'
import { OSM_COPYRIGHT_URL } from '../../services/geo/config.js'

// Manual location selection: the patient chooses where distances and routes are measured from, without GPS.
// docs/architecture/CareFind-Geospatial-Services.md §3.
//
// Two ways, both by the patient's own action:
//   - a place search, sent only when the form is submitted (never per keystroke: the public Nominatim service forbids
//     autocomplete), through the geocoder adapter, which queues requests at one per second and caches answers;
//   - a point tapped on the map (for places search does not know). The search is the keyboard-accessible way.
// Places are OpenStreetMap geography, never facilities, and the screen says so.

const YOU_COLOR = '#2563eb'

export default function LocationPicker({ onChoose, onCancel, geocoder = defaultGeocoder, open = openMap }) {
  const inputId = useId()
  const [query, setQuery] = useState('')
  const [phase, setPhase] = useState('idle') // idle | searching | done | error
  const [results, setResults] = useState([])
  const [error, setError] = useState('')
  const [searched, setSearched] = useState('')
  const [mapPick, setMapPick] = useState(false)
  const abortRef = useRef(null)

  useEffect(() => () => abortRef.current?.abort(), [])

  async function submit(e) {
    e.preventDefault()
    const q = query.trim()
    if (phase === 'searching') return
    abortRef.current?.abort()
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    abortRef.current = controller
    setPhase('searching')
    setError('')
    try {
      const places = await geocoder.search(q, { signal: controller?.signal })
      if (controller?.signal.aborted) return
      setResults(places)
      setSearched(q)
      setPhase('done')
    } catch (err) {
      if (controller?.signal.aborted) return
      setResults([])
      setError(err?.message || 'The place search is not available right now.')
      setPhase('error')
    }
  }

  return (
    <div style={box}>
      <form role="search" aria-label="Choose a place" onSubmit={submit} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
          <label htmlFor={inputId} style={label}>Town, area or address</label>
          <input
            id={inputId}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. Yaba, Lagos"
            autoComplete="off"
            maxLength={200}
            style={input}
          />
        </div>
        <button type="submit" disabled={phase === 'searching'} aria-busy={phase === 'searching'} style={primary}>
          {phase === 'searching' ? 'Searching…' : 'Find place'}
        </button>
        {onCancel && <button type="button" onClick={onCancel} style={secondary}>Cancel</button>}
      </form>

      <div aria-live="polite">
        {phase === 'error' && <p role="alert" style={{ ...note, color: 'var(--red, #b91c1c)' }}>{error}</p>}
        {phase === 'done' && results.length === 0 && (
          <p style={note}>No places found for “{searched}”. Try a nearby town or area, or pick a point on the map.</p>
        )}
        {phase === 'done' && results.length > 0 && (
          <ul aria-label="Places found" style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'grid', gap: 6 }}>
            {results.map((p) => (
              <li key={`${p.osmType}-${p.osmId}-${p.lat}-${p.lng}`}>
                <button type="button" onClick={() => onChoose({ lat: p.lat, lng: p.lng, label: p.label })} style={resultButton}>
                  {p.label}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div style={{ marginTop: 8 }}>
        <button type="button" onClick={() => setMapPick((v) => !v)} aria-expanded={mapPick} style={linkButton}>
          {mapPick ? 'Hide the map' : 'Pick a point on the map instead'}
        </button>
        {mapPick && <MapPointPicker open={open} onChoose={onChoose} />}
      </div>

      <p style={{ ...note, fontSize: 11.5 }}>
        Places come from OpenStreetMap (<a href={OSM_COPYRIGHT_URL} target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>).
        A place in this list is not a registered health facility.
      </p>
    </div>
  )
}

function MapPointPicker({ open, onChoose }) {
  const boxRef = useRef(null)
  const handleRef = useRef(null)
  const [status, setStatus] = useState('loading') // loading | ready | failed
  const [point, setPoint] = useState(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const handle = await open(boxRef.current, mapOptions({ zoom: 6, center: { lat: 9.082, lng: 8.6753 }, scrollWheelZoom: false }))
        if (cancelled) { handle.destroy(); return }
        handleRef.current = handle
        handle.onMapClick((p) => setPoint(p))
        setStatus('ready')
      } catch (err) {
        console.error('[location-picker] map could not be loaded', err)
        if (!cancelled) setStatus('failed')
      }
    })()
    return () => {
      cancelled = true
      if (handleRef.current) { handleRef.current.destroy(); handleRef.current = null }
    }
  }, [open])

  useEffect(() => {
    const h = handleRef.current
    if (!h || status !== 'ready') return
    h.setMarkers(point ? [{ lat: point.lat, lng: point.lng, color: YOU_COLOR, radius: 8, fillOpacity: 1, title: 'Chosen point' }] : [])
  }, [point, status])

  if (status === 'failed') return <p role="status" style={note}>The map could not be loaded. Search for a place instead.</p>
  return (
    <div style={{ marginTop: 8 }}>
      <p style={note}>Tap the map where you are, then confirm.</p>
      <div ref={boxRef} role="region" aria-label="Map for choosing your location" aria-busy={status === 'loading'}
        style={{ height: 260, borderRadius: 10, overflow: 'hidden', border: '1px solid var(--hairline, #E7E4D9)' }} />
      <button
        type="button"
        disabled={!point}
        onClick={() => point && onChoose({ lat: point.lat, lng: point.lng, label: 'A point you chose on the map' })}
        style={{ ...primary, marginTop: 8 }}
      >
        Use this point
      </button>
    </div>
  )
}

const box = { marginTop: 8, padding: 12, borderRadius: 10, background: 'var(--panel, #fff)', border: '1px solid var(--hairline, #E7E4D9)', width: '100%', boxSizing: 'border-box' }
const label = { display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 4, color: 'var(--fg, #182722)' }
const input = { width: '100%', boxSizing: 'border-box', minHeight: 40, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border, #cbd5e1)', fontSize: 14 }
const primary = { minHeight: 40, padding: '8px 14px', borderRadius: 8, border: 'none', background: 'var(--teal, #0E6F5A)', color: '#fff', fontWeight: 700, fontSize: 13, cursor: 'pointer' }
const secondary = { ...primary, background: 'var(--panel, #fff)', color: 'var(--teal, #0E6F5A)', border: '1px solid var(--teal, #0E6F5A)' }
const linkButton = { background: 'none', border: 'none', padding: '6px 0', color: 'var(--teal, #0E6F5A)', fontWeight: 700, fontSize: 13, cursor: 'pointer', textDecoration: 'underline' }
const resultButton = { width: '100%', textAlign: 'left', minHeight: 40, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--hairline, #E7E4D9)', background: 'var(--bg, #fafaf7)', color: 'var(--fg, #182722)', fontSize: 13, cursor: 'pointer' }
const note = { margin: '8px 0 0', fontSize: 12.5, lineHeight: 1.45, color: 'var(--fg-muted, #4b5563)' }
