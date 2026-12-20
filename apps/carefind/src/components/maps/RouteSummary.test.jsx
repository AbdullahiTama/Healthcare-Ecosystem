// RouteSummary: nothing is asked or calculated until the person chooses; real answers only; honest fallbacks.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import RouteSummary from './RouteSummary.jsx'
import { formatDuration, formatRouteDistance, fetchRoute } from '../../lib/routeApi.js'

const FACILITY = { kind: 'business', id: '3f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c' }
const ready = { status: 'ready', coords: { lat: 6.509512, lng: 3.371133 }, request: vi.fn() }
const answer = (body, ok = true) => vi.fn(async () => ({ ok, json: async () => body }))

describe('RouteSummary', () => {
  it('without a location, asks nothing by itself and offers "Use my location"', () => {
    const geo = { status: 'idle', coords: null, request: vi.fn() }
    const fetchImpl = vi.fn()
    render(<RouteSummary facility={FACILITY} geo={geo} fetchImpl={fetchImpl} />)
    expect(geo.request).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }))
    expect(geo.request).toHaveBeenCalledTimes(1)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('shows Google\'s time and distance, sending a rounded origin and the facility id only', async () => {
    const fetchImpl = answer({ available: true, mode: 'DRIVE', route: { distanceMeters: 12345, durationSeconds: 1260 }, external: 'https://www.google.com/maps/dir/?api=1&destination=1%2C1' })
    render(<RouteSummary facility={FACILITY} geo={ready} fetchImpl={fetchImpl} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show travel time' }))
    await waitFor(() => expect(screen.getByText(/About 21 min · 12 km/)).toBeInTheDocument())
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ origin: { lat: 6.51, lng: 3.371 }, facility: FACILITY, mode: 'DRIVE' })
    expect(screen.getByRole('link', { name: 'Open directions in Google Maps' })).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('changing the way of travelling recalculates for that mode', async () => {
    const fetchImpl = answer({ available: false, reason: 'no_route', message: 'No public transport route was found for this trip.', external: 'https://www.google.com/maps/dir/?api=1' })
    render(<RouteSummary facility={FACILITY} geo={ready} fetchImpl={fetchImpl} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show travel time' }))
    await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('radio', { name: 'Public transport' }))
    await waitFor(() => expect(screen.getByText('No public transport route was found for this trip.')).toBeInTheDocument())
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body).mode).toBe('TRANSIT')
  })

  it('without a server key: no number is shown, the Google Maps link is', async () => {
    const fetchImpl = answer({ available: false, reason: 'not_configured', message: 'In-app route calculation is not available. Open the directions in Google Maps instead.', external: 'https://www.google.com/maps/dir/?api=1&destination=6.6%2C3.3' })
    render(<RouteSummary facility={FACILITY} geo={ready} fetchImpl={fetchImpl} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show travel time' }))
    await waitFor(() => expect(screen.getByText(/Open the directions in Google Maps instead/)).toBeInTheDocument())
    expect(screen.queryByText(/About \d/)).toBeNull()
    expect(screen.getByRole('link', { name: 'Open directions in Google Maps' })).toBeInTheDocument()
  })
})

describe('routeApi', () => {
  it('formats durations and distances', () => {
    expect(formatDuration(1260)).toBe('21 min')
    expect(formatDuration(5400)).toBe('1 h 30 min')
    expect(formatDuration(3600)).toBe('1 h')
    expect(formatRouteDistance(850)).toBe('850 m')
    expect(formatRouteDistance(2345)).toBe('2.3 km')
    expect(formatDuration(NaN)).toBeNull()
  })
  it('a network failure is reported, never thrown', async () => {
    const r = await fetchRoute({ origin: { lat: 6.5, lng: 3.3 }, facility: FACILITY }, { fetchImpl: vi.fn().mockRejectedValue(new Error('offline')) })
    expect(r).toMatchObject({ available: false, reason: 'offline' })
  })
})
