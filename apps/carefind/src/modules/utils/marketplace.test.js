import { describe, it, expect } from 'vitest'
import {
  canShowPrice,
  shopPriceKobo,
  noPriceLabel,
  isRxRestricted,
  coordsFrom,
  businessCoords,
  productCoords,
  haversineMeters,
  formatDistance,
  distanceLabel,
  validCoords,
  distanceMeters,
  saleTypeColor,
  SALE_TYPES,
  unitsForSaleType,
  isUnitValidForSaleType,
  whatsappLink,
  telLink,
} from './marketplace.js'

describe('canShowPrice', () => {
  it('shows a price when the seller has not hidden it and a price exists', () => {
    expect(canShowPrice({ price: 500 })).toBe(true)
    expect(canShowPrice({ price: 0, show_price: true })).toBe(true)
  })

  // Owner decision B-1 (docs/architecture/CareFind-Price-Visibility.md): the business setting is the only control.
  // The retired per-product toggle no longer hides a price while the setting is ON.
  it('ignores the retired per-product toggle (show_price)', () => {
    expect(canShowPrice({ price: 500, show_price: false })).toBe(true)
    expect(canShowPrice({ price: 500, show_price: false, businesses: { show_prices: true } })).toBe(true)
    expect(canShowPrice({ price: 500, show_price: true, businesses: { show_prices: false } })).toBe(false)
  })

  it('hides the price when the owning business hides all its prices', () => {
    expect(canShowPrice({ price: 500, businesses: { show_prices: false } })).toBe(false)
    expect(canShowPrice({ price: 500, businesses: { show_prices: true } })).toBe(true)
    expect(canShowPrice({ price: 500, businesses: null })).toBe(true)
  })

  it('hides the price when there is none, regardless of the toggle', () => {
    expect(canShowPrice({ show_price: true })).toBeFalsy()
    expect(canShowPrice(null)).toBeFalsy()
    expect(canShowPrice(undefined)).toBeFalsy()
  })
})

describe('shopPriceKobo (online-shop items)', () => {
  const item = (over = {}) => ({ ecommerce_price_kobo: 65000, products: { name: 'Vitamin C', price: 600 }, businesses: { show_prices: true }, ...over })

  it('uses the shop price, else the product price, when the seller shows prices', () => {
    expect(shopPriceKobo(item())).toBe(65000)
    expect(shopPriceKobo(item({ ecommerce_price_kobo: null }))).toBe(60000)
  })

  it('hides every price, the shop price included, when the seller turned prices off', () => {
    expect(shopPriceKobo(item({ businesses: { show_prices: false } }))).toBeNull()
  })

  it('hides the price when the public view sent none (the database applies the same setting)', () => {
    expect(shopPriceKobo(item({ businesses: null, products: { name: 'Vitamin C', price: null } }))).toBeNull()
  })

  it('never prices a prescription medicine', () => {
    expect(shopPriceKobo(item({ products: { name: 'Amoxil', price: 1500, rx_status: 'prescription_only' } }))).toBeNull()
  })

  it('works on a plain product with its business (the listing cards)', () => {
    expect(shopPriceKobo({ price: 500, businesses: { show_prices: true } })).toBe(50000)
    expect(shopPriceKobo({ price: 500, businesses: { show_prices: false } })).toBeNull()
    expect(shopPriceKobo(null)).toBeNull()
  })
})

describe('productCoords (a business product is where its business is)', () => {
  it('uses the business location for a business product, never a copy on the product', () => {
    expect(productCoords({ business_id: 'b1', latitude: 6.5, longitude: 3.3, businesses: { latitude: 9.0, longitude: 7.5 } }))
      .toEqual({ lat: 9.0, lng: 7.5 })
    expect(productCoords({ lat: 6.5, lng: 3.3, businesses: { lat: 9.0, lng: 7.5 } })).toEqual({ lat: 9.0, lng: 7.5 })
  })

  it('has no location when the business has none (or is hidden), even if the product carries coordinates', () => {
    expect(productCoords({ business_id: 'b1', latitude: 6.5, longitude: 3.3, businesses: null })).toBeNull()
    expect(productCoords({ business_id: 'b1', latitude: 6.5, longitude: 3.3, businesses: { lat: 0, lng: 0 } })).toBeNull()
  })

  it('uses its own location for a personal listing (no business)', () => {
    expect(productCoords({ business_id: null, latitude: 6.5, longitude: 3.3 })).toEqual({ lat: 6.5, lng: 3.3 })
    expect(productCoords({ business_id: null, latitude: 0, longitude: 0 })).toBeNull()
  })

  it('returns null for nothing', () => {
    expect(productCoords({})).toBeNull()
    expect(productCoords(null)).toBeNull()
  })
})

describe('validCoords: the same rule as the database valid_coordinates()', () => {
  it.each([
    [6.5, 3.4, { lat: 6.5, lng: 3.4 }],
    ['6.5244', '3.3792', { lat: 6.5244, lng: 3.3792 }], // Postgres numeric arrives as a string
    [0, 3.4, { lat: 0, lng: 3.4 }], // on the equator: a real place
    [-33.86, 151.21, { lat: -33.86, lng: 151.21 }],
    [0, 0, null], // the old registration placeholder
    ['0', '0', null],
    [null, 3.4, null],
    [6.5, undefined, null],
    ['', '', null],
    ['abc', 3.4, null],
    [NaN, 3.4, null],
    [Infinity, 3.4, null],
    [90.0001, 3.4, null],
    [6.5, -180.5, null],
  ])('(%s, %s)', (lat, lng, expected) => {
    expect(validCoords(lat, lng)).toEqual(expected)
  })
})

describe('coordsFrom / businessCoords', () => {
  it('reads either naming convention into one shape', () => {
    expect(coordsFrom({ lat: 6.1, lng: 3.4 })).toEqual({ lat: 6.1, lng: 3.4 })
    expect(coordsFrom({ latitude: 6.1, longitude: 3.4 })).toEqual({ lat: 6.1, lng: 3.4 })
    expect(coordsFrom({ lat: '6.1', lng: '3.4' })).toEqual({ lat: 6.1, lng: 3.4 })
  })

  it('prefers a valid latitude/longitude, and skips a (0, 0) pair for the other', () => {
    expect(coordsFrom({ lat: 6.1, lng: 3.4, latitude: 9.9, longitude: 8.8 })).toEqual({ lat: 9.9, lng: 8.8 })
    // The live split pharmacies before carefind_20270209: (0, 0) in lat/lng, the real place in latitude/longitude.
    expect(coordsFrom({ lat: 0, lng: 0, latitude: 6.6018, longitude: 3.3515 })).toEqual({ lat: 6.6018, lng: 3.3515 })
    expect(coordsFrom({ lat: 6.5, lng: 3.4, latitude: 0, longitude: 0 })).toEqual({ lat: 6.5, lng: 3.4 })
  })

  it('returns null for rows without a usable location', () => {
    expect(coordsFrom({})).toBeNull()
    expect(coordsFrom(null)).toBeNull()
    expect(coordsFrom({ lat: null, lng: null })).toBeNull()
    expect(coordsFrom({ lat: 0, lng: 0 })).toBeNull()
    expect(coordsFrom({ lat: 6.5, lng: null })).toBeNull()
    expect(businessCoords({ lat: 6.5, lng: 3.4 })).toEqual({ lat: 6.5, lng: 3.4 })
    expect(businessCoords(null)).toBeNull()
  })
})

describe('haversineMeters against an independent reference', () => {
  // Reference: PostGIS ST_Distance on geography (WGS 84 ellipsoid), measured on the live database 2026-12-14.
  // Haversine uses a sphere (radius 6,371 km). The ellipsoid's north-south radius of curvature near 6.5° N is about
  // 6,337 km, so short north-south distances in Nigeria read up to about 0.55% long (54 m at 10 km, under 1 m at
  // 100 m): below phone GPS accuracy and the 0.1 km display. The bound is that measured error, not a looser one.
  it.each([
    ['Yaba, 100 m north', [6.5095, 3.3711, 6.5104, 3.3711], 99.5],
    ['Yaba to Ikeja', [6.5095, 3.3711, 6.6018, 3.3515], 10435.0],
    ['Yaba to Lekki', [6.5095, 3.3711, 6.4474, 3.5440], 20320.7],
    ['Lagos to Abuja', [6.5244, 3.3792, 9.0765, 7.3986], 525514.8],
    ['Lagos to Kano', [6.5244, 3.3792, 12.0022, 8.5920], 833584.3],
  ])('%s', (_name, [a, b, c, d], reference) => {
    const m = haversineMeters(a, b, c, d)
    expect(Math.abs(m - reference) / reference).toBeLessThan(0.006)
  })

  it('is symmetric and zero for the same point', () => {
    expect(haversineMeters(6.5, 3.4, 6.5, 3.4)).toBe(0)
    expect(haversineMeters(6.5244, 3.3792, 9.0765, 7.3986)).toBe(haversineMeters(9.0765, 7.3986, 6.5244, 3.3792))
  })

  it('stays finite for antipodal points (rounding cannot push asin past 1)', () => {
    expect(Number.isFinite(haversineMeters(0, 0.0001, 0, -179.9999))).toBe(true)
  })
})

describe('distanceMeters', () => {
  it('is null unless both sides are a usable location: never a default distance', () => {
    const yaba = { lat: 6.5095, lng: 3.3711 }
    expect(distanceMeters(null, yaba)).toBeNull()
    expect(distanceMeters(yaba, null)).toBeNull()
    expect(distanceMeters({ lat: 0, lng: 0 }, yaba)).toBeNull()
    expect(distanceMeters(yaba, { lat: 0, lng: 0 })).toBeNull()
    expect(distanceMeters(yaba, { lat: 6.6018, lng: 3.3515 })).toBeCloseTo(haversineMeters(6.5095, 3.3711, 6.6018, 3.3515), 6)
  })
})

describe('formatDistance (kilometres)', () => {
  it.each([
    [0, 'Under 0.1 km away'],
    [99, 'Under 0.1 km away'],
    [100, '0.1 km away'],
    [820, '0.8 km away'],
    [2449, '2.4 km away'],
    [2450, '2.5 km away'],
    [9949, '9.9 km away'],
    [9950, '10 km away'],
    [15000, '15 km away'],
    [525514.8, '526 km away'],
    [1234567, '1,235 km away'],
  ])('%s m is "%s"', (m, label) => {
    expect(formatDistance(m)).toBe(label)
  })

  it('returns null for missing or invalid metres', () => {
    for (const v of [null, undefined, NaN, Infinity, -1, '500']) expect(formatDistance(v)).toBeNull()
  })
})

describe('distanceLabel', () => {
  const personal = { business_id: null, latitude: 6.5104, longitude: 3.3711 }
  const userAt = { lat: 6.5095, lng: 3.3711 }

  it('returns null without a product location or user location', () => {
    expect(distanceLabel(null, userAt)).toBeNull()
    expect(distanceLabel(personal, null)).toBeNull()
    expect(distanceLabel(personal, { lat: null, lng: null })).toBeNull()
    expect(distanceLabel(personal, { lat: 0, lng: 0 })).toBeNull()
  })

  it('labels in kilometres from the right location', () => {
    expect(distanceLabel(personal, userAt)).toBe('0.1 km away')
    expect(distanceLabel({ business_id: 'b', businesses: { lat: 6.6018, lng: 3.3515 } }, userAt)).toBe('10 km away')
  })
})

describe('sale type rules (shared with CareHub)', () => {
  it('exposes the three supported sale types', () => {
    expect(SALE_TYPES).toEqual(['retail', 'wholesale', 'distributor'])
  })

  it('validates the shared unit matrix', () => {
    expect(unitsForSaleType('retail')).toContain('piece')
    expect(isUnitValidForSaleType('carton', 'distributor')).toBe(true)
    expect(isUnitValidForSaleType('piece', 'wholesale')).toBe(false)
  })
})

describe('saleTypeColor', () => {
  it('marks wholesale/distributor with the purple badge and retail teal', () => {
    expect(saleTypeColor('wholesale')).toBe('#7c3aed')
    expect(saleTypeColor('distributor')).toBe('#7c3aed')
    expect(saleTypeColor('retail')).toBe('#0E6F5A')
  })
})

describe('whatsappLink', () => {
  it('returns null without a contact', () => {
    expect(whatsappLink(null, 'hi')).toBeNull()
    expect(whatsappLink('', 'hi')).toBeNull()
  })

  it('rewrites Nigerian 080 numbers to +234', () => {
    const link = whatsappLink('08012345678', 'Hello')
    expect(link).toMatch(/^https:\/\/wa\.me\/2348012345678\?text=/)
    expect(decodeURIComponent(link)).toContain('?text=Hello')
  })

  it('rewrites bare digits without a country code', () => {
    expect(whatsappLink('1234567890', 'hi')).toContain('wa.me/2341234567890')
  })

  it('leaves an already-international number alone', () => {
    expect(whatsappLink('+2348012345678', 'hi')).toContain('wa.me/2348012345678')
    expect(whatsappLink('2348012345678', 'hi')).toContain('wa.me/2348012345678')
  })

  it('encodes the message', () => {
    const link = whatsappLink('08012345678', 'Hi "Pharmacy", price?')
    expect(decodeURIComponent(link)).toContain('Hi "Pharmacy", price?')
  })
})

describe('telLink', () => {
  it('returns null without a contact', () => {
    expect(telLink(null)).toBeNull()
    expect(telLink('')).toBeNull()
    expect(telLink('   ')).toBeNull()
  })

  it('rewrites Nigerian 080 numbers to +234 tel links', () => {
    expect(telLink('08012345678')).toBe('tel:+2348012345678')
  })

  it('rewrites bare digits without a country code', () => {
    expect(telLink('1234567890')).toBe('tel:+2341234567890')
  })

  it('leaves an already-international number alone', () => {
    expect(telLink('+2348012345678')).toBe('tel:+2348012345678')
    expect(telLink('2348012345678')).toBe('tel:+2348012345678')
  })

  it('strips formatting characters from the dial string', () => {
    expect(telLink('+234 (801) 234-5678')).toBe('tel:+2348012345678')
  })
})
describe('prescription medicines (carehub_20261221)', () => {
  it('a prescription-only or controlled medicine never shows a price, even if one arrives', () => {
    expect(canShowPrice({ price: 1200, rx_restricted: true })).toBe(false)
    expect(canShowPrice({ price: 1200, rx_status: 'prescription_only' })).toBe(false)
    expect(canShowPrice({ price: 1200, rx_status: 'controlled' })).toBe(false)
    expect(canShowPrice({ price: 1200, rx_status: 'pharmacy_only' })).toBe(true)
  })

  it('says "Available: ask the pharmacist" for them, and "Ask for price" otherwise', () => {
    expect(noPriceLabel({ rx_restricted: true, price: null })).toBe('Available: ask the pharmacist')
    expect(noPriceLabel({ show_price: false, price: 500 })).toBe('Ask for price')
    expect(isRxRestricted(null)).toBe(false)
  })
})
