// The business location rule for registration and Settings (Part C, item 12; CareFind-Location-and-Distance.md, C-e).
import { describe, it, expect } from 'vitest'
import { checkBusinessLocation, savedLocationText, LOCATION_ERRORS as E } from '../businessLocation.js'

describe('checkBusinessLocation', () => {
  it.each([
    ['', '', null, null],
    [null, undefined, null, null],
    ['6.4474', '3.4359', { lat: 6.4474, lng: 3.4359 }, null],
    [' 9.0765 ', ' 7.3986 ', { lat: 9.0765, lng: 7.3986 }, null],
    [6.6018, 3.3515, { lat: 6.6018, lng: 3.3515 }, null],
    ['51.5074', '-0.1278', { lat: 51.5074, lng: -0.1278 }, null], // outside Nigeria and not swapped: allowed
    ['6.4474', '', null, E.half],
    ['', '3.4359', null, E.half],
    ['six', '3.4', null, E.number],
    ['6.4,474', '3.4', null, E.number],
    ['91', '3.4', null, E.range],
    ['6.4', '-181', null, E.range],
    ['0', '0', null, E.zero],
    [0, 0, null, E.zero],
    ['3.4359', '6.4474', null, E.swapped], // Lagos typed the wrong way round: a point in the sea
    ['7.3986', '9.0765', { lat: 7.3986, lng: 9.0765 }, null], // both orders are in Nigeria: cannot tell, allowed
  ])('(%j, %j)', (lat, lng, value, error) => {
    expect(checkBusinessLocation(lat, lng)).toEqual({ value, error })
  })
})

describe('savedLocationText', () => {
  it('shows the saved pair, preferring latitude/longitude', () => {
    expect(savedLocationText({ latitude: 6.6018, longitude: 3.3515, lat: 0, lng: 0 })).toEqual({ latitude: '6.6018', longitude: '3.3515' })
    expect(savedLocationText({ latitude: null, longitude: null, lat: '6.5', lng: '3.4' })).toEqual({ latitude: '6.5', longitude: '3.4' })
  })

  it('shows the old (0, 0) placeholder, a half pair or nothing as not set', () => {
    expect(savedLocationText({ lat: 0, lng: 0 })).toEqual({ latitude: '', longitude: '' })
    expect(savedLocationText({ latitude: 6.5, longitude: null })).toEqual({ latitude: '', longitude: '' })
    expect(savedLocationText(null)).toEqual({ latitude: '', longitude: '' })
  })

  it('still shows a pair that looks swapped, so the owner is warned on save rather than losing it', () => {
    expect(savedLocationText({ latitude: 3.4359, longitude: 6.4474 })).toEqual({ latitude: '3.4359', longitude: '6.4474' })
  })
})
