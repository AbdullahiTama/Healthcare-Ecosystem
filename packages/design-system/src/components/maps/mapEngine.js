// Map engine shared by CareHub and CareFind.
//
// One small interface over two providers, so a screen draws its map once:
//   - Leaflet with a configurable tile layer (OpenStreetMap by default). CareFind uses only this: its maps must not
//     depend on a paid API (docs/architecture/CareFind-Geospatial-Services.md).
//   - Google Maps (Maps JavaScript API), used only when an app passes a browser key (CareHub may); Leaflet is then
//     the fallback when Google fails to load or rejects the key (gm_authFailure).
//
// handle = await openMap(element, options)
//   handle.provider                        'google' | 'leaflet' (changes to 'leaflet' if Google rejects the key;
//                                          'none' if the fallback then cannot load either)
//   handle.setMarkers(markers)              replaces every marker
//   handle.fitTo(points, { padding, maxZoom, singleZoom })
//   handle.onViewChange(fn)                 fn({ south, west, north, east }, zoom) when ready and after every move
//   handle.setRoute(points | null)          draws (or removes) one route line through [{ lat, lng }, ...]
//   handle.onMapClick(fn | null)            fn({ lat, lng }) when the map itself is clicked or tapped
//   handle.destroy()
//
// options.tiles (Leaflet only): { url, attribution, maxZoom, subdomains }. Defaults to the public OpenStreetMap tile
// server, which suits a low-volume pilot only; production points this at its own or a contracted tile service. The
// attribution is required whenever OpenStreetMap data or tiles are shown.
//
// marker: { lat, lng, color, radius, fillOpacity, title, popup, onClick }
//   popup is a DOM node (never an HTML string): names and addresses are typed by people, and an HTML string would
//   run a planted <img onerror> in the viewer's session.
//
// Advanced Markers: when the app gives a Map ID (googleMapId, created in Google Cloud for this site), Google draws pins
// with AdvancedMarkerElement from the 'marker' library: real DOM, keyboard-focusable, named by their title. Without a
// Map ID, or if the library cannot load, the classic Marker is used, so a missing ID never breaks a map. Google has
// deprecated the classic Marker (no removal date announced at the time of writing), which is why the Map ID is worth
// setting. CareFind and CareHub read it from VITE_GOOGLE_MAPS_MAP_ID; a Map ID is not a secret.
//
// No dependencies: the app passes its own Leaflet loader (this package has no node_modules), and the Google script is
// injected from maps.googleapis.com only when a key is given.

const DEFAULT_CENTER = { lat: 6.5244, lng: 3.3792 } // Lagos
const ROUTE_COLOR = '#1d4ed8'
export const OSM_ATTRIBUTION =
  '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>'
export const DEFAULT_TILES = Object.freeze({
  url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  attribution: OSM_ATTRIBUTION,
  maxZoom: 19,
})
const GOOGLE_TIMEOUT_MS = 12000
const CALLBACK = '__careEcosystemGoogleMapsReady'

// Leaflet is a CommonJS bundle: depending on the bundler, import('leaflet') yields the library under .default or its
// functions directly.
export function resolveLeaflet(mod) {
  return mod && mod.default && typeof mod.default.map === 'function' ? mod.default : mod
}

// ── Google script loading ──────────────────────────────────────────────────────
let googlePromise = null
let googlePromiseKey = null
const authFailureListeners = new Set()

function installAuthFailureHook(win) {
  if (win.__careEcosystemAuthHook) return
  win.__careEcosystemAuthHook = true
  const previous = win.gm_authFailure
  // Google calls this global once when it rejects the key. It is the only signal; the map otherwise shows a grey
  // "Oops! Something went wrong" panel.
  win.gm_authFailure = function () {
    if (typeof previous === 'function') { try { previous() } catch (e) { /* keep notifying */ } }
    googlePromise = null
    authFailureListeners.forEach((fn) => { try { fn() } catch (e) { console.error('[maps] fallback failed', e) } })
  }
}

/** Loads the Maps JavaScript API once per page. Resolves to window.google.maps; rejects on error or timeout. */
export function loadGoogleMaps(apiKey, { win = typeof window !== 'undefined' ? window : null, timeoutMs = GOOGLE_TIMEOUT_MS } = {}) {
  if (!win || !apiKey) return Promise.reject(new Error('Google Maps is not configured'))
  if (win.google && win.google.maps && typeof win.google.maps.Map === 'function') return Promise.resolve(win.google.maps)
  if (googlePromise && googlePromiseKey === apiKey) return googlePromise
  installAuthFailureHook(win)
  googlePromiseKey = apiKey
  googlePromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { fail(new Error('Google Maps took too long to load')) }, timeoutMs)
    function fail(err) {
      clearTimeout(timer)
      googlePromise = null
      reject(err)
    }
    win[CALLBACK] = () => {
      clearTimeout(timer)
      if (win.google && win.google.maps && typeof win.google.maps.Map === 'function') resolve(win.google.maps)
      else fail(new Error('Google Maps loaded without its library'))
    }
    const script = win.document.createElement('script')
    script.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(apiKey) +
      '&v=weekly&loading=async&callback=' + CALLBACK
    script.async = true
    script.defer = true
    script.onerror = () => fail(new Error('Google Maps could not be downloaded'))
    win.document.head.appendChild(script)
  })
  return googlePromise
}

/** Test seam: forget the cached script promise. */
export function resetGoogleMapsLoader() { googlePromise = null; googlePromiseKey = null }

// ── Google engine ──────────────────────────────────────────────────────────────
/** The pin drawn by an Advanced Marker: a circle in the marker's colour, like the classic one. */
export function advancedPin(doc, spec) {
  const size = 2 * (spec.radius || 7)
  const pin = doc.createElement('div')
  pin.style.cssText = `position:relative;width:${size}px;height:${size}px;border-radius:50%;box-sizing:border-box;` +
    `border:2px solid ${spec.color};transform:translateY(50%)`
  const fill = doc.createElement('div')
  fill.style.cssText = `position:absolute;inset:0;border-radius:50%;background:${spec.color};` +
    `opacity:${spec.fillOpacity == null ? 0.8 : spec.fillOpacity}`
  pin.appendChild(fill)
  return pin
}

export function createGoogleEngine(gm, el, { center = DEFAULT_CENTER, zoom = 11, zoomControl = true, scrollWheelZoom = true, mapId, AdvancedMarker } = {}) {
  const advanced = Boolean(mapId && AdvancedMarker)
  const map = new gm.Map(el, {
    center, zoom,
    ...(advanced ? { mapId } : {}),
    zoomControl,
    mapTypeControl: false,
    streetViewControl: false,
    fullscreenControl: false,
    clickableIcons: false,
    // Without wheel zoom a page that scrolls past the map keeps scrolling; two fingers / ctrl+wheel zoom the map.
    gestureHandling: scrollWheelZoom ? 'auto' : 'cooperative',
  })
  const info = new gm.InfoWindow()
  let markers = []
  let viewListener = null
  let route = null
  let clickListener = null

  const removeMarker = (m) => { if (advanced) m.map = null; else m.setMap(null) }

  function addAdvanced(spec) {
    const marker = new AdvancedMarker({
      map,
      position: { lat: spec.lat, lng: spec.lng },
      title: spec.title || '',
      content: advancedPin(el.ownerDocument || document, spec),
      gmpClickable: Boolean(spec.popup || spec.onClick),
    })
    marker.addListener('gmp-click', () => {
      if (spec.popup) { info.setContent(spec.popup); info.open({ anchor: marker, map }) }
      if (spec.onClick) spec.onClick()
    })
    return marker
  }

  return {
    provider: 'google',
    markerKind: advanced ? 'advanced' : 'classic',
    setMarkers(list) {
      markers.forEach(removeMarker)
      info.close()
      markers = (list || []).map((spec) => {
        if (advanced) return addAdvanced(spec)
        const marker = new gm.Marker({
          map,
          position: { lat: spec.lat, lng: spec.lng },
          title: spec.title || '',
          icon: {
            path: gm.SymbolPath.CIRCLE,
            scale: spec.radius || 7,
            fillColor: spec.color,
            fillOpacity: spec.fillOpacity == null ? 0.8 : spec.fillOpacity,
            strokeColor: spec.color,
            strokeWeight: 2,
          },
        })
        marker.addListener('click', () => {
          if (spec.popup) { info.setContent(spec.popup); info.open({ anchor: marker, map }) }
          if (spec.onClick) spec.onClick()
        })
        return marker
      })
    },
    fitTo(points, { padding = 30, maxZoom = 16, singleZoom = 15 } = {}) {
      if (!points || !points.length) return
      if (points.length === 1) { map.setCenter(points[0]); map.setZoom(singleZoom); return }
      const bounds = new gm.LatLngBounds()
      points.forEach((p) => bounds.extend(p))
      map.fitBounds(bounds, padding)
      gm.event.addListenerOnce(map, 'idle', () => { if (map.getZoom() > maxZoom) map.setZoom(maxZoom) })
    },
    onViewChange(fn) {
      if (viewListener) viewListener.remove()
      const report = () => {
        const b = map.getBounds()
        if (!b) return
        const sw = b.getSouthWest()
        const ne = b.getNorthEast()
        fn({ south: sw.lat(), west: sw.lng(), north: ne.lat(), east: ne.lng() }, map.getZoom())
      }
      // 'idle' fires once the map has settled: after the first render and after every pan or zoom.
      viewListener = map.addListener('idle', report)
      report()
    },
    setRoute(points) {
      if (route) { route.setMap(null); route = null }
      if (!points || points.length < 2) return
      route = new gm.Polyline({ map, path: points, strokeColor: ROUTE_COLOR, strokeOpacity: 0.85, strokeWeight: 5 })
    },
    onMapClick(fn) {
      if (clickListener) { clickListener.remove(); clickListener = null }
      if (fn) clickListener = map.addListener('click', (e) => fn({ lat: e.latLng.lat(), lng: e.latLng.lng() }))
    },
    destroy() {
      markers.forEach(removeMarker)
      markers = []
      info.close()
      if (route) route.setMap(null)
      if (clickListener) clickListener.remove()
      if (viewListener) viewListener.remove()
      gm.event.clearInstanceListeners(map)
      el.innerHTML = ''
    },
  }
}

// ── Leaflet engine (OpenStreetMap tiles) ───────────────────────────────────────
export function createLeafletEngine(L, el, { center = DEFAULT_CENTER, zoom = 11, zoomControl = true, scrollWheelZoom = true, tiles } = {}) {
  const map = L.map(el, { center: [center.lat, center.lng], zoom, zoomControl, scrollWheelZoom })
  const t = { ...DEFAULT_TILES, ...(tiles || {}) }
  const tileOptions = { maxZoom: t.maxZoom, attribution: t.attribution || OSM_ATTRIBUTION }
  if (t.subdomains) tileOptions.subdomains = t.subdomains
  L.tileLayer(t.url, tileOptions).addTo(map)
  const layer = L.layerGroup().addTo(map)
  let viewHandler = null
  let route = null
  let clickHandler = null

  return {
    provider: 'leaflet',
    setMarkers(list) {
      layer.clearLayers()
      ;(list || []).forEach((spec) => {
        const m = L.circleMarker([spec.lat, spec.lng], {
          radius: spec.radius || 7, color: spec.color, weight: 2, fillColor: spec.color,
          fillOpacity: spec.fillOpacity == null ? 0.8 : spec.fillOpacity,
        })
        if (spec.popup) m.bindPopup(spec.popup)
        m.on('click', () => { if (spec.onClick) spec.onClick() })
        m.addTo(layer)
      })
    },
    fitTo(points, { padding = 30, maxZoom = 16, singleZoom = 15 } = {}) {
      if (!points || !points.length) return
      if (points.length === 1) { map.setView([points[0].lat, points[0].lng], singleZoom); return }
      map.fitBounds(points.map((p) => [p.lat, p.lng]), { padding: [padding, padding], maxZoom })
    },
    onViewChange(fn) {
      if (viewHandler) map.off('moveend', viewHandler)
      viewHandler = () => {
        const b = map.getBounds()
        fn({ south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() }, map.getZoom())
      }
      map.on('moveend', viewHandler)
      viewHandler()
    },
    setRoute(points) {
      if (route) { route.remove(); route = null }
      if (!points || points.length < 2) return
      route = L.polyline(points.map((p) => [p.lat, p.lng]), { color: ROUTE_COLOR, weight: 5, opacity: 0.85 }).addTo(map)
    },
    onMapClick(fn) {
      if (clickHandler) { map.off('click', clickHandler); clickHandler = null }
      if (fn) {
        clickHandler = (e) => fn({ lat: e.latlng.lat, lng: e.latlng.lng })
        map.on('click', clickHandler)
      }
    },
    destroy() { map.remove() },
  }
}

// The Advanced Marker class for a Map ID, or nothing (classic markers) when there is no ID or the library fails.
export async function advancedMarkerOptions(gm, mapId) {
  if (!mapId || typeof gm.importLibrary !== 'function') return {}
  try {
    const lib = await gm.importLibrary('marker')
    return lib && typeof lib.AdvancedMarkerElement === 'function' ? { mapId, AdvancedMarker: lib.AdvancedMarkerElement } : {}
  } catch (e) {
    console.warn('[maps] Advanced Markers unavailable, using classic markers:', e && e.message)
    return {}
  }
}

// ── openMap: pick the provider, fall back when Google is unavailable ───────────
/**
 * @param {HTMLElement} el
 * @param {{ googleApiKey?: string, googleMapId?: string, loadLeaflet: () => Promise<any>, center?, zoom?, zoomControl?, scrollWheelZoom?,
 *           tiles?: { url: string, attribution: string, maxZoom?: number, subdomains?: string },
 *           win?: Window, loadGoogle?: typeof loadGoogleMaps }} options
 */
export async function openMap(el, options) {
  const { googleApiKey, googleMapId, loadLeaflet, win = typeof window !== 'undefined' ? window : null, loadGoogle = loadGoogleMaps, ...mapOptions } = options
  const toLeaflet = async () => createLeafletEngine(resolveLeaflet(await loadLeaflet()), el, mapOptions)

  let engine = null
  if (googleApiKey) {
    try {
      const gm = await loadGoogle(googleApiKey, { win })
      engine = createGoogleEngine(gm, el, { ...mapOptions, ...(await advancedMarkerOptions(gm, googleMapId)) })
    } catch (e) {
      console.warn('[maps] Google Maps unavailable, using OpenStreetMap:', e && e.message)
    }
  }
  if (!engine) engine = await toLeaflet()

  // Remember what the screen asked for, so a late switch to Leaflet redraws the same map.
  const last = { markers: null, fit: null, view: null, route: null, click: null }
  let destroyed = false
  const handle = {
    provider: engine.provider,
    setMarkers(m) { last.markers = m; engine.setMarkers(m) },
    fitTo(points, opts) { last.fit = [points, opts]; engine.fitTo(points, opts) },
    onViewChange(fn) { last.view = fn; engine.onViewChange(fn) },
    setRoute(points) { last.route = points; engine.setRoute(points) },
    onMapClick(fn) { last.click = fn; engine.onMapClick(fn) },
    destroy() {
      destroyed = true
      authFailureListeners.delete(onAuthFailure)
      engine.destroy()
    },
  }

  async function onAuthFailure() {
    authFailureListeners.delete(onAuthFailure)
    if (destroyed || engine.provider !== 'google') return
    console.warn('[maps] Google rejected the API key (check its allowed websites, enabled APIs and billing); using OpenStreetMap')
    engine.destroy()
    try {
      engine = await toLeaflet()
    } catch (e) {
      // Nothing left to draw with: leave the empty map rather than throw out of Google's callback.
      console.error('[maps] OpenStreetMap fallback could not be loaded', e)
      engine = { provider: 'none', setMarkers() {}, fitTo() {}, onViewChange() {}, setRoute() {}, onMapClick() {}, destroy() {} }
    }
    handle.provider = engine.provider
    if (destroyed) { engine.destroy(); return }
    if (last.markers) engine.setMarkers(last.markers)
    if (last.fit) engine.fitTo(last.fit[0], last.fit[1])
    if (last.view) engine.onViewChange(last.view)
    if (last.route) engine.setRoute(last.route)
    if (last.click) engine.onMapClick(last.click)
  }
  if (engine.provider === 'google') authFailureListeners.add(onAuthFailure)

  return handle
}

/** Test seam: simulate Google calling gm_authFailure. */
export function notifyGoogleAuthFailure() {
  authFailureListeners.forEach((fn) => fn())
}
