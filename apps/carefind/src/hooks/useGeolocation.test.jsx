// useGeolocation: one shared watcher, permission and GPS failures, retry, movement threshold and accuracy (Part C, C-b).
// navigator.geolocation is a stand-in whose callbacks the test fires by hand.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useGeolocation, resetGeolocationForTests, requestLocation, MOVE_THRESHOLD_M } from './useGeolocation.js'

function fakeGeolocation() {
  const calls = { current: [], watch: [] }
  const geo = {
    getCurrentPosition: vi.fn((ok, fail, opts) => calls.current.push({ ok, fail, opts })),
    watchPosition: vi.fn((ok, fail, opts) => { calls.watch.push({ ok, fail, opts }); return calls.watch.length }),
    clearWatch: vi.fn(),
  }
  return { geo, calls }
}
const pos = (latitude, longitude, accuracy = 20) => ({ coords: { latitude, longitude, accuracy } })
const YABA = [6.5095, 3.3711]

let fake
let original
beforeEach(() => {
  resetGeolocationForTests()
  original = Object.getOwnPropertyDescriptor(globalThis.navigator, 'geolocation')
  fake = fakeGeolocation()
  Object.defineProperty(globalThis.navigator, 'geolocation', { value: fake.geo, configurable: true })
  sessionStorage.clear()
  // The tests below describe the watcher once the person has chosen to share their location; "opt-in" covers before.
  requestLocation()
})
afterEach(() => {
  resetGeolocationForTests()
  if (original) Object.defineProperty(globalThis.navigator, 'geolocation', original)
  else delete globalThis.navigator.geolocation
})

describe('useGeolocation', () => {
  it('asks once with high accuracy and a fix at most 60 s old, then watches', () => {
    const { result } = renderHook(() => useGeolocation())
    expect(result.current.status).toBe('locating')
    expect(result.current.asking).toBe(true)
    expect(result.current.coords).toBeNull()
    expect(fake.calls.current[0].opts).toMatchObject({ enableHighAccuracy: true, maximumAge: 60000 })

    act(() => fake.calls.current[0].ok(pos(...YABA, 12)))
    expect(result.current).toMatchObject({ status: 'ready', coords: { lat: 6.5095, lng: 3.3711 }, accuracy: 12, error: null, asking: false })
    expect(fake.geo.watchPosition).toHaveBeenCalledTimes(1)
  })

  it('does not reuse a position from an earlier visit, and removes the old session cache', () => {
    sessionStorage.setItem('carefind_user_location', JSON.stringify({ lat: 9.07, lng: 7.39 }))
    const { result } = renderHook(() => useGeolocation())
    expect(result.current.coords).toBeNull()
    expect(sessionStorage.getItem('carefind_user_location')).toBeNull()
  })

  it('denied permission: no position, status denied, nothing watched', () => {
    const { result } = renderHook(() => useGeolocation())
    act(() => fake.calls.current[0].fail({ code: 1 }))
    expect(result.current).toMatchObject({ status: 'denied', error: 'denied', coords: null, asking: false })
    expect(fake.geo.watchPosition).not.toHaveBeenCalled()
  })

  it('GPS off (position unavailable): status unavailable', () => {
    const { result } = renderHook(() => useGeolocation())
    act(() => fake.calls.current[0].fail({ code: 2 }))
    expect(result.current).toMatchObject({ status: 'unavailable', error: 'unavailable', coords: null })
  })

  it('a timeout is retried once with a longer wait; a second failure is unavailable', () => {
    const { result } = renderHook(() => useGeolocation())
    act(() => fake.calls.current[0].fail({ code: 3 }))
    expect(result.current.status).toBe('locating')
    expect(fake.calls.current).toHaveLength(2)
    expect(fake.calls.current[1].opts.timeout).toBeGreaterThan(fake.calls.current[0].opts.timeout)
    act(() => fake.calls.current[1].fail({ code: 3 }))
    expect(result.current.status).toBe('unavailable')
    expect(fake.calls.current).toHaveLength(2)
  })

  it('a timeout followed by a fix on retry is ready', () => {
    const { result } = renderHook(() => useGeolocation())
    act(() => fake.calls.current[0].fail({ code: 3 }))
    act(() => fake.calls.current[1].ok(pos(...YABA, 900)))
    expect(result.current).toMatchObject({ status: 'ready', accuracy: 900 })
  })

  it('retry() asks again after a failure', () => {
    const { result } = renderHook(() => useGeolocation())
    act(() => fake.calls.current[0].fail({ code: 1 }))
    act(() => result.current.retry())
    expect(result.current.status).toBe('locating')
    act(() => fake.calls.current[1].ok(pos(...YABA)))
    expect(result.current.status).toBe('ready')
  })

  it('a (0, 0) or out-of-range device position is not used', () => {
    const { result } = renderHook(() => useGeolocation())
    act(() => fake.calls.current[0].ok(pos(0, 0)))
    expect(result.current).toMatchObject({ status: 'unavailable', coords: null })
  })

  it(`updates when the user moves ${MOVE_THRESHOLD_M} m or more, or accuracy improves; ignores jitter`, () => {
    const { result } = renderHook(() => useGeolocation())
    act(() => fake.calls.current[0].ok(pos(...YABA, 30)))
    const watch = fake.calls.watch[0]

    act(() => watch.ok(pos(6.5096, 3.3711, 30))) // about 11 m: jitter
    expect(result.current.coords).toEqual({ lat: 6.5095, lng: 3.3711 })

    act(() => watch.ok(pos(6.5096, 3.3711, 8))) // same place, better fix
    expect(result.current.coords).toEqual({ lat: 6.5096, lng: 3.3711 })
    expect(result.current.accuracy).toBe(8)

    act(() => watch.ok(pos(6.5100, 3.3711, 15))) // about 44 m: moved
    expect(result.current.coords).toEqual({ lat: 6.51, lng: 3.3711 })
  })

  it('keeps the last position through a passing watch timeout, hides it when permission is withdrawn', () => {
    const { result } = renderHook(() => useGeolocation())
    act(() => fake.calls.current[0].ok(pos(...YABA)))
    act(() => fake.calls.watch[0].fail({ code: 3 }))
    expect(result.current.status).toBe('ready')
    act(() => fake.calls.watch[0].fail({ code: 1 }))
    expect(result.current).toMatchObject({ status: 'denied', coords: null })
    expect(fake.geo.clearWatch).toHaveBeenCalled()
  })

  it('two screens share one request and one watch; the watch stops when both leave', () => {
    const a = renderHook(() => useGeolocation())
    const b = renderHook(() => useGeolocation())
    expect(fake.geo.getCurrentPosition).toHaveBeenCalledTimes(1)
    act(() => fake.calls.current[0].ok(pos(...YABA)))
    expect(a.result.current.coords).toEqual(b.result.current.coords)
    expect(fake.geo.watchPosition).toHaveBeenCalledTimes(1)

    a.unmount()
    expect(fake.geo.clearWatch).not.toHaveBeenCalled()
    b.unmount()
    expect(fake.geo.clearWatch).toHaveBeenCalledWith(1)
  })

  it('a late answer from a stopped request is ignored', () => {
    const first = renderHook(() => useGeolocation())
    const late = fake.calls.current[0]
    first.unmount()
    const { result } = renderHook(() => useGeolocation())
    act(() => late.ok(pos(9.07, 7.39)))
    expect(result.current.status).toBe('locating')
    expect(result.current.coords).toBeNull()
  })

  it('unsupported browser', () => {
    delete globalThis.navigator.geolocation
    Object.defineProperty(globalThis.navigator, 'geolocation', { value: undefined, configurable: true })
    const { result } = renderHook(() => useGeolocation())
    expect(result.current).toMatchObject({ status: 'unsupported', error: 'unsupported', coords: null, asking: false })
  })
})

describe('opt-in', () => {
  let permissions
  beforeEach(() => {
    resetGeolocationForTests() // forget the choice made in the outer beforeEach
    permissions = Object.getOwnPropertyDescriptor(globalThis.navigator, 'permissions')
  })
  afterEach(() => {
    if (permissions) Object.defineProperty(globalThis.navigator, 'permissions', permissions)
    else delete globalThis.navigator.permissions
  })
  const withPermission = (state) => Object.defineProperty(globalThis.navigator, 'permissions', {
    value: { query: vi.fn(async () => ({ state })) }, configurable: true,
  })

  it('opening a screen asks nothing; "Use my location" asks', async () => {
    withPermission('prompt')
    const { result } = renderHook(() => useGeolocation())
    await act(async () => {})
    expect(result.current).toMatchObject({ status: 'idle', asking: false, coords: null })
    expect(fake.geo.getCurrentPosition).not.toHaveBeenCalled()
    act(() => result.current.request())
    expect(result.current.status).toBe('locating')
    act(() => fake.calls.current[0].ok(pos(...YABA)))
    expect(result.current.coords).toEqual({ lat: 6.5095, lng: 3.3711 })
  })

  it('starts without a prompt when the site already holds the permission', async () => {
    withPermission('granted')
    const { result } = renderHook(() => useGeolocation())
    await act(async () => {})
    expect(result.current.status).toBe('locating')
    expect(fake.geo.getCurrentPosition).toHaveBeenCalledTimes(1)
  })

  it('a browser without the Permissions API is not asked either', async () => {
    Object.defineProperty(globalThis.navigator, 'permissions', { value: undefined, configurable: true })
    const { result } = renderHook(() => useGeolocation())
    await act(async () => {})
    expect(result.current.status).toBe('idle')
    expect(fake.geo.getCurrentPosition).not.toHaveBeenCalled()
  })

  it('a seller form that pins a place may ask on open', () => {
    const { result } = renderHook(() => useGeolocation({ ask: true }))
    expect(result.current.status).toBe('locating')
  })
})
