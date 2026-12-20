// The shared map engine as CareFind uses it: Leaflet only (no Google key), the configured tile layer with its
// attribution, the route line and map-click selection. Leaflet is a stand-in that records what the engine asks for.
import { describe, it, expect, vi } from 'vitest'
import { openMap, createLeafletEngine, DEFAULT_TILES } from '@care-ecosystem/design-system/components/maps/mapEngine'
import { mapOptions } from '../../../services/geo/tiles.js'

function fakeLeaflet() {
  const rec = { tiles: [], polylines: [], handlers: {}, markers: 0 }
  const layer = () => ({ addTo() { return this }, remove: vi.fn(), clearLayers() {}, bindPopup() {}, on() {} })
  const map = {
    on: (ev, fn) => { rec.handlers[ev] = fn },
    off: (ev) => { delete rec.handlers[ev] },
    fitBounds: vi.fn(), setView: vi.fn(), remove: vi.fn(),
    getBounds: () => ({ getSouth: () => 0, getWest: () => 0, getNorth: () => 1, getEast: () => 1 }),
    getZoom: () => 11,
  }
  const L = {
    map: vi.fn(() => map),
    tileLayer: (url, opts) => { rec.tiles.push({ url, opts }); return layer() },
    layerGroup: () => layer(),
    circleMarker: () => { rec.markers++; return layer() },
    polyline: (pts, opts) => { const l = layer(); rec.polylines.push({ pts, opts, l }); return l },
  }
  return { L, rec, map }
}

describe('map engine with Leaflet', () => {
  it('CareFind map options never carry a Google key and always carry the tile layer and attribution', () => {
    const o = mapOptions({ zoom: 12 })
    expect(o).not.toHaveProperty('googleApiKey')
    expect(o.tiles.url).toBe('https://tile.openstreetmap.org/{z}/{x}/{y}.png')
    expect(o.tiles.attribution).toContain('© OpenStreetMap contributors')
    expect(typeof o.loadLeaflet).toBe('function')
  })

  it('opens Leaflet without trying Google when no key is given, with the configured tiles', async () => {
    const { L, rec } = fakeLeaflet()
    const loadGoogle = vi.fn()
    const tiles = { url: 'https://tiles.example/{z}/{x}/{y}.png', attribution: '© OSM contributors, Example Tiles', maxZoom: 18 }
    const h = await openMap(document.createElement('div'), { loadLeaflet: async () => ({ default: L }), loadGoogle, tiles })
    expect(h.provider).toBe('leaflet')
    expect(loadGoogle).not.toHaveBeenCalled()
    expect(rec.tiles).toEqual([{ url: tiles.url, opts: { maxZoom: 18, attribution: tiles.attribution } }])
  })

  it('defaults to OpenStreetMap tiles with the OSM attribution', () => {
    const { L, rec } = fakeLeaflet()
    createLeafletEngine(L, document.createElement('div'))
    expect(rec.tiles[0].url).toBe(DEFAULT_TILES.url)
    expect(rec.tiles[0].opts.attribution).toContain('openstreetmap.org/copyright')
  })

  it('draws, replaces and removes a route line', async () => {
    const { L, rec } = fakeLeaflet()
    const h = await openMap(document.createElement('div'), { loadLeaflet: async () => L })
    h.setRoute([{ lat: 6.5, lng: 3.3 }, { lat: 6.6, lng: 3.4 }])
    expect(rec.polylines[0].pts).toEqual([[6.5, 3.3], [6.6, 3.4]])
    h.setRoute([{ lat: 6.5, lng: 3.3 }, { lat: 6.7, lng: 3.5 }])
    expect(rec.polylines[0].l.remove).toHaveBeenCalled()
    h.setRoute(null)
    expect(rec.polylines[1].l.remove).toHaveBeenCalled()
    h.setRoute([{ lat: 6.5, lng: 3.3 }]) // one point is not a line
    expect(rec.polylines).toHaveLength(2)
  })

  it('reports map clicks as { lat, lng } and stops when cleared', async () => {
    const { L, rec } = fakeLeaflet()
    const h = await openMap(document.createElement('div'), { loadLeaflet: async () => L })
    const fn = vi.fn()
    h.onMapClick(fn)
    rec.handlers.click({ latlng: { lat: 6.45, lng: 3.39 } })
    expect(fn).toHaveBeenCalledWith({ lat: 6.45, lng: 3.39 })
    h.onMapClick(null)
    expect(rec.handlers.click).toBeUndefined()
  })
})
