import { describe, it, expect } from 'vitest'
import { isSellable, matchesQuery, filterProducts, pickQuickAddMatch } from '../productSearch.js'

const P = [
  { id: '1', name: 'Panadol Extra', generic_name: 'Paracetamol', cat: 'Analgesics', stock: 10, barcode: '6151100011' },
  { id: '2', name: 'Panadol Night', generic_name: 'Paracetamol', cat: 'Analgesics', stock: 0, barcode: '6151100022' },
  { id: '3', name: 'Amoxil', generic_name: 'Amoxicillin', cat: 'Antibiotics', stock: 4, barcode: '6151100033' },
  { id: '4', name: 'Consultation', cat: 'Services', stock: 0 },
  { id: '5', name: 'Amoxil Syrup', generic_name: 'Amoxicillin', cat: 'Antibiotics', stock: 0 },
]

describe('isSellable', () => {
  it('sells stock goods only while in stock, services always', () => {
    expect(isSellable(P[0])).toBe(true)
    expect(isSellable(P[1])).toBe(false)
    expect(isSellable(P[3])).toBe(true)
  })
})

describe('matchesQuery / filterProducts', () => {
  it('matches brand name, generic name and barcode, case-insensitively', () => {
    expect(matchesQuery(P[0], 'PANA')).toBe(true)
    expect(matchesQuery(P[2], 'amoxici')).toBe(true)
    expect(matchesQuery(P[2], '1100033')).toBe(true)
    expect(matchesQuery(P[2], 'panadol')).toBe(false)
  })
  it('treats an empty or whitespace query as match-all', () => {
    expect(filterProducts(P, { query: '   ' })).toHaveLength(P.length)
  })
  it('narrows by category and query together', () => {
    expect(filterProducts(P, { category: 'Antibiotics', query: 'amox' }).map(p => p.id)).toEqual(['3', '5'])
    expect(filterProducts(P, { category: 'Analgesics', query: 'amox' })).toEqual([])
  })
})

describe('pickQuickAddMatch', () => {
  it('returns nothing for an empty query', () => {
    expect(pickQuickAddMatch(P, { query: '' })).toEqual({})
  })
  it('resolves an exact barcode even when another category pill is active', () => {
    expect(pickQuickAddMatch(P, { category: 'Analgesics', query: '6151100033' })).toEqual({ product: P[2] })
  })
  it('prefers an exact name over the first partial match', () => {
    expect(pickQuickAddMatch(P, { query: 'amoxil syrup' })).toEqual({ outOfStock: P[4] })
    expect(pickQuickAddMatch(P, { query: 'AMOXIL' })).toEqual({ product: P[2] })
  })
  it('falls back to the first sellable product in the filtered grid', () => {
    expect(pickQuickAddMatch(P, { query: 'paracetamol' })).toEqual({ product: P[0] })
  })
  it('reports out-of-stock when only unavailable products match', () => {
    expect(pickQuickAddMatch(P, { query: 'night' })).toEqual({ outOfStock: P[1] })
    expect(pickQuickAddMatch(P, { query: '6151100022' })).toEqual({ outOfStock: P[1] })
  })
  it('returns nothing when no product matches', () => {
    expect(pickQuickAddMatch(P, { query: 'ibuprofen' })).toEqual({})
  })
})
