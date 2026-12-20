// Travel time and distance to a facility, on request (docs/architecture/CareFind-Geospatial-Services.md §6).
// Nothing is calculated until the person asks, and only from a location they shared or a place they chose. Every
// figure shown is the routing engine's own calculation for this trip (OSRM or Valhalla over OpenStreetMap roads); when
// there is none (routing not switched on, a way of travelling it does not serve, no road route, an error) the panel
// says the route is unavailable and offers the navigation handoff instead. No distance or time is ever estimated here.
import { useEffect, useRef, useState } from 'react'
import { fetchRoute, formatDuration, formatRouteDistance, TRAVEL_MODES } from '../../lib/routeApi.js'
import { openStreetMapUrl } from '../../services/geo/navigation.js'
import LocationNotice from '../LocationNotice.jsx'

const PROVIDER_NAMES = { osrm: 'OSRM', valhalla: 'Valhalla' }

/**
 * @param {{ kind: 'business'|'registry', id: string }} facility  routed to by id; the server holds its location
 * @param {object} geo  useGeolocation() result (coords, status, request, setManual, source, label)
 * @param {{lat:number,lng:number}|null} destination  the facility's validated location, for the OpenStreetMap link
 * @param {string|null} fallbackHref  navigation handoff shown before any answer (built from validated coordinates)
 * @param {(route: object|null) => void} onRoute  told of each calculated route (or null), e.g. to draw it on a map
 */
export default function RouteSummary({ facility, geo, destination = null, fallbackHref = null, onRoute, fetchImpl }) {
  const [mode, setMode] = useState('DRIVE')
  const [state, setState] = useState({ status: 'idle' }) // idle | loading | done
  const requestRef = useRef(0)
  const origin = geo?.coords || null

  // A new starting point or facility makes an earlier answer stale.
  const originKey = origin ? `${origin.lat},${origin.lng}` : ''
  useEffect(() => {
    requestRef.current++
    setState({ status: 'idle' })
    onRoute?.(null)
  }, [originKey, facility?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  async function calculate(nextMode = mode) {
    if (!origin) return
    const id = ++requestRef.current
    setState({ status: 'loading' })
    const result = await fetchRoute({ origin, facility, mode: nextMode }, fetchImpl ? { fetchImpl } : undefined)
    if (id !== requestRef.current) return
    if (!result.available) console.info('[route] unavailable:', result.reason) // the reason only, never positions
    setState({ status: 'done', result })
    onRoute?.(result.available ? result.route : null)
  }

  function choose(value) {
    setMode(value)
    if (state.status === 'done') calculate(value)
  }

  const result = state.status === 'done' ? state.result : null
  const external = result?.external || fallbackHref
  const osmUrl = openStreetMapUrl(destination)
  const provider = PROVIDER_NAMES[result?.route?.provider] || 'open-source routing software'

  return (
    <section aria-label="Travel time" style={box}>
      <div role="radiogroup" aria-label="How you are travelling" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {TRAVEL_MODES.map((m) => (
          <button key={m.value} type="button" role="radio" aria-checked={mode === m.value} onClick={() => choose(m.value)}
            style={{ ...chip, ...(mode === m.value ? chipOn : null) }}>{m.label}</button>
        ))}
      </div>

      {!origin && (
        <>
          <p style={note}>Travel time needs a starting point: your location, or a place you choose.</p>
          <LocationNotice location={geo} />
        </>
      )}
      {origin && state.status !== 'loading' && (
        <button type="button" onClick={() => calculate()} style={primary}>
          {result ? 'Recalculate' : 'Show travel time'}
        </button>
      )}

      <div role="status" aria-live="polite">
        {state.status === 'loading' && <p style={note}>Calculating the route…</p>}
        {result?.available && (
          <div style={{ marginTop: 8 }}>
            <p style={{ margin: 0, fontSize: 16, fontWeight: 800, color: 'var(--fg, #182722)' }}>
              About {formatDuration(result.route.durationSeconds)} · {formatRouteDistance(result.route.distanceMeters)} by road
            </p>
            <p style={note}>
              Calculated by {provider} from OpenStreetMap road data
              {geo?.source === 'manual' ? ', starting from the place you chose' : ''}. It does not include traffic;
              allow extra time, especially in an emergency.
            </p>
            {result.caution && <p style={note}>{result.caution}</p>}
          </div>
        )}
        {result && !result.available && <p style={note}>Route unavailable. {result.message}</p>}
      </div>

      {(external || osmUrl) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {external && (
            <a href={external} target="_blank" rel="noopener noreferrer" style={secondary}>
              Open directions in Google Maps <span style={srOnly}>(opens outside CareFind)</span>
            </a>
          )}
          {osmUrl && (
            <a href={osmUrl} target="_blank" rel="noopener noreferrer" style={secondary}>
              View on OpenStreetMap <span style={srOnly}>(opens outside CareFind)</span>
            </a>
          )}
        </div>
      )}
    </section>
  )
}

const box = { display: 'grid', gap: 10, padding: 14, border: '1px solid var(--hairline, #E7E4D9)', borderRadius: 14, background: 'var(--panel, #fff)', marginBottom: 16 }
const chip = { minHeight: 44, padding: '6px 14px', borderRadius: 999, border: '1px solid var(--hairline, #E7E4D9)', background: '#fff', color: 'var(--fg, #182722)', fontWeight: 700, fontSize: 13, cursor: 'pointer' }
const chipOn = { borderColor: 'var(--teal, #0E6F5A)', background: 'var(--teal-mist, #E6F3EF)', color: 'var(--teal, #0E6F5A)' }
const primary = { minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '10px 16px', borderRadius: 12, border: 'none', background: 'var(--teal, #0E6F5A)', color: '#fff', fontWeight: 700, fontSize: 13.5, cursor: 'pointer', boxSizing: 'border-box' }
const secondary = { ...primary, flex: '1 1 160px', background: 'var(--panel, #fff)', color: 'var(--teal, #0E6F5A)', border: '1px solid var(--teal, #0E6F5A)', textDecoration: 'none', textAlign: 'center' }
const note = { margin: '4px 0 0', fontSize: 12.5, color: 'var(--fg-muted, #4B5B55)', lineHeight: 1.45 }
const srOnly = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 }
