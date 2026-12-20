// Place suggestions (prompt 3.5) against a stub of the Places library: Nigeria only, location bias, debounce, three
// characters, one session token reused for the details call and then replaced, three detail fields only, and a plain
// text field whenever Google is unavailable. Not exercised against Google itself: that needs a key with Places API
// (New) enabled (docs/carefind/GOOGLE_MAPS_INTEGRATION.md).
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import {
  DETAIL_FIELDS, createPlacesSession, loadPlacesLibrary, normaliseState, placeSelection,
} from '../../lib/placesAutocomplete.js'
import PlaceField from '../../modules/healthcare-discovery/components/PlaceField.jsx'
import { parseAt } from '../../modules/healthcare-discovery/CareSearch.jsx'

function stubPlaces({ suggestions, details, failDetails = false } = {}) {
  const tokens = []
  const requests = []
  const fetched = []
  class AutocompleteSessionToken { constructor() { tokens.push(this) } }
  const prediction = (main, secondary, id) => ({
    placeId: id, mainText: { toString: () => main }, secondaryText: { toString: () => secondary }, text: { toString: () => `${main}, ${secondary}` },
    toPlace: () => ({
      ...details,
      fetchFields: vi.fn(async (opts) => { fetched.push(opts); if (failDetails) throw new Error('denied') }),
    }),
  })
  const lib = {
    AutocompleteSessionToken,
    AutocompleteSuggestion: {
      fetchAutocompleteSuggestions: vi.fn(async (req) => {
        requests.push(req)
        return { suggestions: (suggestions || [['Ikeja', 'Lagos, Nigeria', 'p1']]).map(([m, s, id]) => ({ placePrediction: prediction(m, s, id) })) }
      }),
    },
  }
  return { lib, tokens, requests, fetched }
}

const IKEJA = {
  formattedAddress: 'Ikeja, Lagos, Nigeria',
  location: { lat: () => 6.60184, lng: () => 3.35149 },
  addressComponents: [
    { longText: 'Ikeja', types: ['locality', 'political'] },
    { longText: 'Lagos', types: ['administrative_area_level_1', 'political'] },
    { longText: 'Nigeria', types: ['country', 'political'] },
  ],
}

describe('places helpers', () => {
  it('turns Google\'s state names into the ones CareFind stores', () => {
    expect(normaliseState('Lagos')).toBe('Lagos')
    expect(normaliseState('Kano State')).toBe('Kano')
    expect(normaliseState('Federal Capital Territory')).toBe('FCT')
    expect(normaliseState('')).toBe('')
  })

  it('keeps the state, a rounded position and the address of a chosen place', () => {
    expect(placeSelection(IKEJA)).toEqual({ state: 'Lagos', coords: { lat: 6.602, lng: 3.351 }, label: 'Ikeja, Lagos, Nigeria' })
    expect(placeSelection({ formattedAddress: 'Somewhere' })).toEqual({ state: '', coords: null, label: 'Somewhere' })
  })

  it('accepts only a Nigeria-sized position from the page address', () => {
    expect(parseAt('6.602,3.351')).toEqual({ lat: 6.602, lng: 3.351 })
    expect(parseAt('51.5,-0.12')).toBeNull()
    expect(parseAt('6.6;3.3')).toBeNull()
    expect(parseAt(null)).toBeNull()
  })

  it('is unavailable without a key, without the library, or when Google refuses', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await loadPlacesLibrary({ apiKey: '' })).toBeNull()
    expect(await loadPlacesLibrary({ apiKey: 'k', load: async () => ({}) })).toBeNull()
    expect(await loadPlacesLibrary({ apiKey: 'k', load: async () => { throw new Error('RefererNotAllowed') } })).toBeNull()
    const { lib } = stubPlaces()
    expect(await loadPlacesLibrary({ apiKey: 'k', load: async () => ({ importLibrary: async (n) => (n === 'places' ? lib : null) }) })).toBe(lib)
    warn.mockRestore()
  })
})

describe('places session', () => {
  it('asks for Nigeria only, biased to the patient, and nothing under three characters', async () => {
    const { lib, requests } = stubPlaces()
    const session = createPlacesSession(lib, { coords: { lat: 6.5, lng: 3.4 } })
    expect(await session.suggest('Ik')).toEqual([])
    expect(requests).toHaveLength(0)
    const [first] = await session.suggest('Ikej')
    expect(first).toMatchObject({ id: 'p1', main: 'Ikeja', secondary: 'Lagos, Nigeria' })
    expect(requests[0]).toMatchObject({ input: 'Ikej', includedRegionCodes: ['ng'], locationBias: { center: { lat: 6.5, lng: 3.4 }, radius: 50000 } })
    expect(createPlacesSession(lib)).toBeTruthy()
  })

  it('reuses one token for the suggestions and the details call, asks three fields, then starts a new session', async () => {
    const { lib, tokens, requests, fetched } = stubPlaces({ details: IKEJA })
    const session = createPlacesSession(lib)
    await session.suggest('Ikej')
    const [item] = await session.suggest('Ikeja')
    expect(requests[0].sessionToken).toBe(requests[1].sessionToken)
    expect(await session.choose(item)).toMatchObject({ state: 'Lagos' })
    expect(fetched).toEqual([{ fields: DETAIL_FIELDS }])
    expect(DETAIL_FIELDS).toEqual(['location', 'formattedAddress', 'addressComponents'])
    await session.suggest('Kano')
    expect(requests[2].sessionToken).not.toBe(requests[0].sessionToken)
    expect(tokens).toHaveLength(2)
  })
})

describe('PlaceField', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); cleanup() })

  function Harness({ loadLibrary, onPick }) {
    const [v, setV] = React.useState('')
    return <PlaceField value={v} onChange={setV} onPick={onPick} loadLibrary={loadLibrary} />
  }
  const flush = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

  it('suggests after a pause, chooses with the keyboard, and shows Google attribution', async () => {
    const { lib, requests } = stubPlaces({ details: IKEJA })
    const onPick = vi.fn()
    render(<Harness loadLibrary={async () => lib} onPick={onPick} />)
    const input = screen.getByRole('combobox', { name: /Where/ })
    fireEvent.change(input, { target: { value: 'Ikej' } })
    await flush()
    await flush(100)
    expect(requests).toHaveLength(0) // still within the pause
    await flush(300)
    expect(requests).toHaveLength(1)
    expect(input).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Suggestions from Google Maps')).toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input.getAttribute('aria-activedescendant')).toMatch(/opt-0$/)
    fireEvent.keyDown(input, { key: 'Enter' })
    await flush()
    expect(onPick).toHaveBeenCalledWith({ state: 'Lagos', coords: { lat: 6.602, lng: 3.351 }, label: 'Ikeja, Lagos, Nigeria' })
    expect(input).toHaveAttribute('aria-expanded', 'false')
  })

  it('stays a plain text field when Google is unavailable', async () => {
    const onPick = vi.fn()
    render(<Harness loadLibrary={async () => null} onPick={onPick} />)
    const input = screen.getByRole('combobox', { name: /Where/ })
    fireEvent.change(input, { target: { value: 'Kano' } })
    await flush(400)
    expect(input).toHaveValue('Kano')
    expect(input).toHaveAttribute('aria-expanded', 'false')
    expect(onPick).not.toHaveBeenCalled()
  })

  it('says so when the place cannot be looked up, and does not apply it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { lib } = stubPlaces({ details: IKEJA, failDetails: true })
    const onPick = vi.fn()
    render(<Harness loadLibrary={async () => lib} onPick={onPick} />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Ikeja' } })
    await flush(); await flush(400)
    fireEvent.mouseDown(screen.getByRole('option', { name: /Ikeja/ }))
    await flush()
    expect(onPick).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('could not be looked up')
    warn.mockRestore()
  })
})

