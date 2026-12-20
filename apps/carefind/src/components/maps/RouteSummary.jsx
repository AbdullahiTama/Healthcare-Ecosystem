// Travel time and distance to a facility, on request (docs/carefind/GOOGLE_MAPS_INTEGRATION.md, "Routes").
// Nothing is calculated until the person asks, and only from a location they chose to share. Every figure shown is
// Google's answer for this trip; when there is none (no server key, no route, an error) the screen says so and offers
// Google Maps instead. No distance or time is ever estimated here.
import { useState } from 'react'
import { fetchRoute, formatDuration, formatRouteDistance, TRAVEL_MODES } from '../../lib/routeApi.js'

export default function RouteSummary({ facility, geo, fallbackHref, fetchImpl }) {
  const [mode, setMode] = useState('DRIVE')
  const [state, setState] = useState({ status: 'idle' }) // idle | loading | done
  const origin = geo?.coords || null

  async function calculate(nextMode = mode) {
    if (!origin) return
    setState({ status: 'loading' })
    const result = await fetchRoute({ origin, facility, mode: nextMode }, fetchImpl ? { fetchImpl } : undefined)
    setState({ status: 'done', result })
  }

  function choose(value) {
    setMode(value)
    if (state.status === 'done') calculate(value)
  }

  const result = state.status === 'done' ? state.result : null
  const external = result?.external || fallbackHref

  return (
    <section aria-label="Travel time" style={box}>
      <div role="radiogroup" aria-label="How you are travelling" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {TRAVEL_MODES.map((m) => (
          <button key={m.value} type="button" role="radio" aria-checked={mode === m.value} onClick={() => choose(m.value)}
            style={{ ...chip, ...(mode === m.value ? chipOn : null) }}>{m.label}</button>
        ))}
      </div>

      {!origin && (
        <p style={note}>
          {geo?.status === 'locating' ? 'Finding your location…' : 'Travel time needs your location.'}{' '}
          {geo?.status !== 'locating' && typeof geo?.request === 'function' && (
            <button type="button" onClick={() => geo.request()} style={linkButton}>Use my location</button>
          )}
        </p>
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
              About {formatDuration(result.route.durationSeconds)} · {formatRouteDistance(result.route.distanceMeters)}
            </p>
            <p style={note}>
              {result.mode === 'DRIVE' || result.mode === 'TWO_WHEELER' ? 'With traffic now, from Google Maps.' : 'From Google Maps.'}{' '}
              Times change; allow extra time in an emergency.
            </p>
            {result.caution && <p style={note}>{result.caution}</p>}
          </div>
        )}
        {result && !result.available && <p style={note}>{result.message}</p>}
      </div>

      {external && (
        <a href={external} target="_blank" rel="noopener noreferrer" style={{ ...primary, background: 'var(--panel, #fff)', color: 'var(--teal, #0E6F5A)', border: '1px solid var(--teal, #0E6F5A)', textDecoration: 'none' }}>
          Open directions in Google Maps
        </a>
      )}
    </section>
  )
}

const box = { display: 'grid', gap: 10, padding: 14, border: '1px solid var(--hairline, #E7E4D9)', borderRadius: 14, background: 'var(--panel, #fff)', marginBottom: 16 }
const chip = { minHeight: 44, padding: '6px 14px', borderRadius: 999, border: '1px solid var(--hairline, #E7E4D9)', background: '#fff', color: 'var(--fg, #182722)', fontWeight: 700, fontSize: 13, cursor: 'pointer' }
const chipOn = { borderColor: 'var(--teal, #0E6F5A)', background: 'var(--teal-mist, #E6F3EF)', color: 'var(--teal, #0E6F5A)' }
const primary = { minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '10px 16px', borderRadius: 12, border: 'none', background: 'var(--teal, #0E6F5A)', color: '#fff', fontWeight: 700, fontSize: 13.5, cursor: 'pointer', boxSizing: 'border-box' }
const note = { margin: '4px 0 0', fontSize: 12.5, color: 'var(--fg-muted, #4B5B55)', lineHeight: 1.45 }
const linkButton = { background: 'none', border: 'none', padding: 0, minHeight: 24, color: 'var(--teal, #0E6F5A)', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', fontSize: 12.5 }
