// FacilityDirections and LocationPicker against stand-ins for the map engine, the route endpoint and the geocoder.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import FacilityDirections from '../FacilityDirections.jsx'
import LocationPicker from '../LocationPicker.jsx'
import { GeocoderError } from '../../../services/geo/geocoder.js'

function engine() {
  const state = { markers: [], routes: [], fits: [], click: null, opts: null }
  const handle = {
    provider: 'leaflet',
    setMarkers: (m) => { state.markers = m },
    setRoute: (r) => { state.routes.push(r) },
    fitTo: (p) => { state.fits.push(p) },
    onMapClick: (fn) => { state.click = fn },
    onViewChange() {},
    destroy: vi.fn(),
  }
  return { state, open: vi.fn(async (_el, opts) => { state.opts = opts; return handle }) }
}

const ID = '3f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c'
const CLINIC = { kind: 'business', id: ID, name: 'Yaba Clinic', lat: 6.5095, lng: 3.3711 }
const HERE = { status: 'ready', source: 'device', coords: { lat: 6.6018, lng: 3.3515 } }
const LINE = [{ lat: 6.6018, lng: 3.3515 }, { lat: 6.5095, lng: 3.3711 }]
const GOOGLE = 'https://www.google.com/maps/dir/?api=1&destination=6.5095%2C3.3711'
// Stand-in for CareFind's route endpoint (TEST FIXTURE).
const endpoint = (body) => vi.fn(async () => ({ ok: true, json: async () => body }))
const OK = { available: true, mode: 'DRIVE', route: { distanceMeters: 12432, durationSeconds: 1510, geometry: LINE, provider: 'osrm', source: 'openstreetmap' }, external: GOOGLE }

describe('FacilityDirections', () => {
  it('shows the facility on a map, with the patient when known, and the handoff links', async () => {
    const e = engine()
    render(<FacilityDirections facility={CLINIC} location={HERE} open={e.open} fetchImpl={vi.fn()} />)
    await waitFor(() => expect(e.state.markers).toHaveLength(2))
    expect(e.state.markers.map((m) => m.title)).toEqual(['Yaba Clinic', 'Your location'])
    expect(e.state.opts).not.toHaveProperty('googleApiKey')
    expect(screen.getByRole('region', { name: 'Map showing Yaba Clinic' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Open directions in Google Maps/ })).toHaveAttribute('href', GOOGLE)
    expect(screen.getByRole('link', { name: /View on OpenStreetMap/ })).toHaveAttribute('href', expect.stringContaining('mlat=6.5095'))
  })

  it('nothing is calculated until asked; then the calculated distance and time are shown and the route drawn', async () => {
    const e = engine()
    const fetchImpl = endpoint(OK)
    render(<FacilityDirections facility={CLINIC} location={HERE} open={e.open} fetchImpl={fetchImpl} />)
    expect(fetchImpl).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Show travel time' }))
    expect(await screen.findByText('About 25 min · 12 km by road')).toBeInTheDocument()
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ origin: { lat: 6.602, lng: 3.352 }, facility: { kind: 'business', id: ID }, mode: 'DRIVE' })
    expect(screen.getByText(/Calculated by OSRM from OpenStreetMap road data/)).toBeInTheDocument()
    await waitFor(() => expect(e.state.routes.at(-1)).toEqual(LINE))
  })

  it('routing not switched on: says the route is unavailable, with no distance or time', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const fetchImpl = endpoint({ available: false, reason: 'not_configured', message: 'Travel time inside CareFind is not available yet. Open the directions in a navigation app instead.', external: GOOGLE })
    render(<FacilityDirections facility={CLINIC} location={HERE} open={engine().open} fetchImpl={fetchImpl} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show travel time' }))
    expect(await screen.findByText(/Route unavailable. Travel time inside CareFind is not available yet/)).toBeInTheDocument()
    expect(screen.queryByText(/by road/)).toBeNull()
    expect(screen.getByRole('link', { name: /Open directions in Google Maps/ })).toBeInTheDocument()
  })

  it('without the patient’s location: no route, and the location choices are offered', () => {
    const location = { status: 'idle', coords: null, request: vi.fn(), setManual: vi.fn() }
    const fetchImpl = vi.fn()
    render(<FacilityDirections facility={CLINIC} location={location} open={engine().open} fetchImpl={fetchImpl} />)
    expect(screen.queryByRole('button', { name: 'Show travel time' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Use my location' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Choose a place' })).toBeInTheDocument()
    expect(location.request).not.toHaveBeenCalled()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('a facility without a saved location: no map, no constructed links; the business’s own link if any', () => {
    const e = engine()
    render(<FacilityDirections facility={{ id: ID, name: 'No pin' }} location={HERE} mapsLink="https://maps.example/x" open={e.open} />)
    expect(e.open).not.toHaveBeenCalled()
    expect(screen.getByText(/has not saved its map location/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Google Maps/ })).toBeNull()
    expect(screen.getByRole('link', { name: /Map link provided by the facility/ })).toHaveAttribute('href', 'https://maps.example/x')
  })

  it('a map that cannot load leaves the links working', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<FacilityDirections facility={CLINIC} location={HERE} open={async () => { throw new Error('offline') }} />)
    expect(await screen.findByText(/The map could not be loaded. The navigation links below still work./)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Open directions in Google Maps/ })).toBeInTheDocument()
  })
})

describe('LocationPicker', () => {
  it('searches only on submit and lets the patient choose a place', async () => {
    const geocoder = { search: vi.fn(async () => [{ lat: 6.5095, lng: 3.3711, label: 'Yaba, Lagos', osmType: 'relation', osmId: 1 }]) }
    const onChoose = vi.fn()
    render(<LocationPicker geocoder={geocoder} onChoose={onChoose} open={engine().open} />)
    fireEvent.change(screen.getByLabelText('Town, area or address'), { target: { value: 'Yaba' } })
    expect(geocoder.search).not.toHaveBeenCalled() // typing alone sends nothing (no autocomplete)
    fireEvent.click(screen.getByRole('button', { name: 'Find place' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Yaba, Lagos' }))
    expect(onChoose).toHaveBeenCalledWith({ lat: 6.5095, lng: 3.3711, label: 'Yaba, Lagos' })
    expect(screen.getByText(/A place in this list is not a registered health facility/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '© OpenStreetMap contributors' })).toHaveAttribute('href', 'https://www.openstreetmap.org/copyright')
  })

  it('empty and failed searches say so', async () => {
    const geocoder = { search: vi.fn().mockResolvedValueOnce([]).mockRejectedValueOnce(new GeocoderError('rate_limited', 'The place search is busy. Wait a moment and try again.')) }
    render(<LocationPicker geocoder={geocoder} onChoose={vi.fn()} open={engine().open} />)
    fireEvent.change(screen.getByLabelText('Town, area or address'), { target: { value: 'Nowhere' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find place' }))
    expect(await screen.findByText(/No places found for “Nowhere”/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Find place' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The place search is busy')
  })

  it('a point tapped on the map can be used', async () => {
    const e = engine()
    const onChoose = vi.fn()
    render(<LocationPicker geocoder={{ search: vi.fn() }} onChoose={onChoose} open={e.open} />)
    fireEvent.click(screen.getByRole('button', { name: 'Pick a point on the map instead' }))
    await waitFor(() => expect(e.state.click).toBeTypeOf('function'))
    expect(screen.getByRole('button', { name: 'Use this point' })).toBeDisabled()
    e.state.click({ lat: 9.07, lng: 7.4 })
    fireEvent.click(await screen.findByRole('button', { name: 'Use this point' }))
    expect(onChoose).toHaveBeenCalledWith({ lat: 9.07, lng: 7.4, label: 'A point you chose on the map' })
  })
})
