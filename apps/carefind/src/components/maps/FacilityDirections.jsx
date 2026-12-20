import { useEffect, useRef, useState, useId } from 'react'
import { openMap } from '@care-ecosystem/design-system/components/maps/mapEngine'
import { mapOptions } from '../../services/geo/tiles.js'
import { googleDirectionsUrl } from '../../services/geo/navigation.js'
import { validCoords } from '../../lib/geo.js'
import RouteSummary from './RouteSummary.jsx'

// A facility's map preview and directions (docs/architecture/CareFind-Geospatial-Services.md §6).
//
//   - The map (Leaflet, OpenStreetMap tiles, attribution shown) has the facility at its saved, validated location and,
//     when known, the patient's starting point.
//   - RouteSummary asks CareFind's route endpoint for a road route on request; when one is calculated its line is
//     drawn here. Figures are the routing engine's own; when there is none, the panel says the route is unavailable.
//   - The patient can always hand over to a navigation app: a Google Maps directions link (no API key, nothing about
//     the patient in it) built from the validated facility coordinates, and an OpenStreetMap link.

const FACILITY_COLOR = '#0E6F5A'
const YOU_COLOR = '#2563eb'

/**
 * @param {{ kind?: 'business'|'registry', id: string, name: string, lat: number, lng: number }} facility
 * @param {object} location  useGeolocation() result
 * @param {string|null} mapsLink  a map link the facility typed, shown only when it has no saved location
 */
export default function FacilityDirections({ facility, location, mapsLink = null, open = openMap, fetchImpl }) {
  const headingId = useId()
  const destination = facility ? validCoords(facility.lat, facility.lng) : null
  const from = location?.coords ? validCoords(location.coords.lat, location.coords.lng) : null
  const [routeLine, setRouteLine] = useState(null)

  return (
    <section aria-labelledby={headingId} style={sectionStyle}>
      <h2 id={headingId} style={headingStyle}>Map and directions</h2>

      {!destination ? (
        <>
          <p style={textStyle}>This facility has not saved its map location on CareFind, so a map and directions are not available here.</p>
          {mapsLink && (
            <a href={mapsLink} target="_blank" rel="noopener noreferrer" style={secondaryLink}>
              Map link provided by the facility <span style={srOnly}>(opens outside CareFind)</span>
            </a>
          )}
        </>
      ) : (
        <>
          <FacilityMap name={facility.name} destination={destination} from={from} routeLine={routeLine} open={open} />
          <p style={{ ...textStyle, fontSize: 11.5, margin: '6px 0 10px' }}>Location saved by the facility on CareHub.</p>
          <RouteSummary
            facility={{ kind: facility.kind === 'registry' ? 'registry' : 'business', id: facility.id }}
            geo={location}
            destination={destination}
            fallbackHref={googleDirectionsUrl(destination)}
            onRoute={(route) => setRouteLine(route?.geometry?.length > 1 ? route.geometry : null)}
            fetchImpl={fetchImpl}
          />
        </>
      )}
    </section>
  )
}

function FacilityMap({ name, destination, from, routeLine, open }) {
  const boxRef = useRef(null)
  const handleRef = useRef(null)
  const [status, setStatus] = useState('loading') // loading | ready | failed

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const handle = await open(boxRef.current, mapOptions({ center: destination, zoom: 15, scrollWheelZoom: false }))
        if (cancelled) { handle.destroy(); return }
        handleRef.current = handle
        setStatus('ready')
      } catch (err) {
        console.error('[facility-map] map could not be loaded', err)
        if (!cancelled) setStatus('failed')
      }
    })()
    return () => {
      cancelled = true
      if (handleRef.current) { handleRef.current.destroy(); handleRef.current = null }
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps -- the first view only; later changes are drawn below

  useEffect(() => {
    const h = handleRef.current
    if (!h || status !== 'ready') return
    const markers = [{ ...destination, color: FACILITY_COLOR, radius: 9, fillOpacity: 0.9, title: name, popup: textNode(name) }]
    if (from) markers.push({ ...from, color: YOU_COLOR, radius: 7, fillOpacity: 1, title: 'Your location', popup: textNode('Your location') })
    const points = routeLine && routeLine.length > 1 ? routeLine : from ? [destination, from] : [destination]
    try {
      h.setMarkers(markers)
      h.setRoute(routeLine && routeLine.length > 1 ? routeLine : null)
      h.fitTo(points, { padding: 30, maxZoom: 16, singleZoom: 15 })
    } catch (err) {
      // A drawing failure loses the map only; the profile and the navigation links keep working.
      console.error('[facility-map] drawing failed', err)
      setStatus('failed')
    }
  }, [status, destination?.lat, destination?.lng, from?.lat, from?.lng, routeLine, name]) // eslint-disable-line react-hooks/exhaustive-deps

  if (status === 'failed') {
    return <p role="status" style={textStyle}>The map could not be loaded. The navigation links below still work.</p>
  }
  return (
    <div ref={boxRef} role="region" aria-label={`Map showing ${name || 'the facility'}`} aria-busy={status === 'loading'}
      style={{ height: 220, borderRadius: 12, overflow: 'hidden', border: '1px solid var(--hairline, #E7E4D9)', background: 'var(--bg, #f8fafc)' }} />
  )
}

// Popups are DOM text nodes, never HTML: facility names are typed by people.
function textNode(text) {
  const el = document.createElement('strong')
  el.textContent = text || ''
  return el
}

const sectionStyle = { margin: '0 0 24px', padding: 14, borderRadius: 14, border: '1px solid var(--hairline, #E7E4D9)', background: 'var(--panel, #fff)' }
const headingStyle = { fontSize: 11, fontWeight: 800, color: 'var(--teal-deep, #0E6F5A)', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 10px' }
const textStyle = { margin: '6px 0 0', fontSize: 12.5, lineHeight: 1.45, color: 'var(--fg-muted, #4b5563)' }
const secondaryLink = { flex: '1 1 160px', minHeight: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '10px 14px', borderRadius: 12, border: '1px solid var(--teal-deep, #0E6F5A)', color: 'var(--teal-deep, #0E6F5A)', background: 'var(--panel, #fff)', textDecoration: 'none', fontWeight: 700, fontSize: 13, boxSizing: 'border-box', textAlign: 'center' }
const srOnly = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 }
