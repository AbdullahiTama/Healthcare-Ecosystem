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

describe('productCoords', () => {
  it('prefers the product’s own coordinates (latitude/longitude)', () => {
    expect(productCoords({ latitude: 6.5, longitude: 3.3, businesses: { latitude: 1, longitude: 1 } }))
      .toEqual({ lat: 6.5, lng: 3.3 })
  })

  it('prefers the product’s own coordinates (lat/lng naming)', () => {
    expect(productCoords({ lat: 6.5, lng: 3.3, businesses: { lat: 1, lng: 1 } }))
      .toEqual({ lat: 6.5, lng: 3.3 })
  })

  it('falls back to the business coordinates (latitude/longitude)', () => {
    expect(productCoords({ latitude: null, longitude: null, businesses: { latitude: 9.0, longitude: 7.5 } }))
      .toEqual({ lat: 9.0, lng: 7.5 })
  })

  it('falls back to the business coordinates (lat/lng naming — live DB shape)', () => {
    expect(productCoords({ latitude: null, longitude: null, businesses: { lat: 9.0, lng: 7.5 } }))
      .toEqual({ lat: 9.0, lng: 7.5 })
  })

  it('returns null when neither product nor business has coordinates', () => {
    expect(productCoords({})).toBeNull()
    expect(productCoords(null)).toBeNull()
  })
})

describe('coordsFrom / businessCoords', () => {
  it('coalesces lat/lng into the canonical shape', () => {
    expect(coordsFrom({ lat: 6.1, lng: 3.4 })).toEqual({ lat: 6.1, lng: 3.4 })
    expect(coordsFrom({ latitude: 6.1, longitude: 3.4 })).toEqual({ lat: 6.1, lng: 3.4 })
    expect(coordsFrom({ lat: 6.1, lng: 3.4, latitude: 7.7, longitude: 4.5 })).toEqual({ lat: 7.7, lng: 4.5 })
  })

  it('prefers latitude/longitude over lat/lng when both are present', () => {
    expect(coordsFrom({ lat: 6.1, lng: 3.4, latitude: 9.9, longitude: 8.8 }))
      .toEqual({ lat: 9.9, lng: 8.8 })
  })

  it('returns null for rows without usable coordinates', () => {
    expect(coordsFrom({})).toBeNull()
    expect(coordsFrom(null)).toBeNull()
    expect(coordsFrom({ lat: null, lng: null })).toBeNull()
    expect(businessCoords({ lat: 6.5, lng: 3.4 })).toEqual({ lat: 6.5, lng: 3.4 })
    expect(businessCoords(null)).toBeNull()
  })
})

describe('haversineMeters', () => {
  it('returns ~0 for the same coordinates', () => {
    expect(haversineMeters(6.5, 3.4, 6.5, 3.4)).toBeLessThan(1)
  })

  it('approximates 1 arc-minute of latitude (~1852 m) between two close points', () => {
    const meters = haversineMeters(6, 3, 6.016667, 3)
    expect(meters).toBeGreaterThan(1700)
    expect(meters).toBeLessThan(2000)
  })

  it('returns a realistic distance for a Lagos–Abuja pair (~560 km)', () => {
    const km = haversineMeters(6.5244, 3.3792, 9.0765, 7.3986) / 1000
    expect(km).toBeGreaterThan(500)
    expect(km).toBeLessThan(650)
  })
})

describe('formatDistance', () => {
  it('formats sub-kilometre distances in metres without a space', () => {
    expect(formatDistance(820)).toBe('820m away')
    expect(formatDistance(0)).toBe('0m away')
  })

  it('formats kilometre distances to one decimal below 10 km without a space', () => {
    expect(formatDistance(2400)).toBe('2.4km away')
    expect(formatDistance(850)).toBe('850m away')
  })

  it('formats large distances as whole kilometres', () => {
    expect(formatDistance(15000)).toBe('15km away')
  })

  it('returns null for missing or invalid meters', () => {
    expect(formatDistance(null)).toBeNull()
    expect(formatDistance(undefined)).toBeNull()
    expect(formatDistance(NaN)).toBeNull()
    expect(formatDistance(Infinity)).toBeNull()
  })
})

describe('distanceLabel', () => {
  const product = { latitude: 6.5, longitude: 3.4 }
  const userAt = { lat: 6.5, lng: 3.4 }

  it('returns null without a product location or user location', () => {
    expect(distanceLabel(null, userAt)).toBeNull()
    expect(distanceLabel(product, null)).toBeNull()
    expect(distanceLabel(product, { lat: null, lng: null })).toBeNull()
  })

  it('produces a short distance label for nearby listings', () => {
    expect(distanceLabel(product, userAt)).toMatch(/m away|km away/)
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
