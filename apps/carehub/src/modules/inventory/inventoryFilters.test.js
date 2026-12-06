import { describe, it, expect } from 'vitest'
import {
  STOCK_ALERTS, matchesAlert, filterBySearchAndCategory, filterByAlerts, countStockAlerts, alertsFromParams, toggleAlert, alertLabel,
} from './inventoryFilters.js'

const NOW = Date.parse('2026-12-06T09:00:00Z')
const P = [
  { id: 'fine', name: 'Amoxil 500', generic_name: 'Amoxicillin', barcode: '6151100', category: 'Antibiotics', stock: 40, reorder_level: 5, expiry_date: '2027-12-01' },
  { id: 'low', name: 'Ferrous tonic', category: 'Blood tonics', stock: 2, reorder_level: 5 },
  { id: 'out', name: 'Vitamin C', category: 'Vitamins', stock: 0 },
  { id: 'neg', name: 'Zinc', category: 'Vitamins', stock: -3 },
  { id: 'expired', name: 'Old syrup', category: 'Syrups', stock: 6, expiry_date: '2026-11-01' },
  { id: 'soon', name: 'Eye drops', category: 'Drops', stock: 9, expiry_date: '2027-01-20' },  // 45 days
  { id: 'today', name: 'Insulin', category: 'Drops', stock: 9, expiry_date: '2026-12-06' },   // today: still in date
  { id: 'later', name: 'Antacid', category: 'Syrups', stock: 9, expiry_date: '2027-02-10' },  // 66 days: not soon
  { id: 'svc', name: 'Consultation', category: 'Services', stock: 999 },
]
const ids = (rows) => rows.map(p => p.id)

describe('stock alerts', () => {
  it('the four alerts, in order, with their labels', () => {
    expect(STOCK_ALERTS.map(a => a.key)).toEqual(['low', 'out', 'expired', 'expiring'])
    expect(STOCK_ALERTS.map(a => a.label)).toEqual(['Running low', 'Out of stock', 'Expired', 'Expiring within 60 days'])
    expect(alertLabel('expired')).toBe('Expired')
  })

  it('each alert matches its products (services are never out of stock or running low)', () => {
    const match = (key) => ids(P.filter(p => matchesAlert(p, key, NOW)))
    expect(match('low')).toEqual(['low'])
    expect(match('out')).toEqual(['out', 'neg'])
    expect(match('expired')).toEqual(['expired'])
    expect(match('expiring')).toEqual(['soon', 'today'])
    expect(match('nonsense')).toEqual([])
  })

  it('counts each alert', () => {
    expect(countStockAlerts(P, NOW)).toEqual({ low: 1, out: 2, expired: 1, expiring: 2 })
    expect(countStockAlerts([], NOW)).toEqual({ low: 0, out: 0, expired: 0, expiring: 0 })
  })

  it('several alerts show products matching any of them; none selected shows everything', () => {
    expect(ids(filterByAlerts(P, ['low', 'expiring'], NOW))).toEqual(['low', 'soon', 'today'])
    expect(ids(filterByAlerts(P, ['out', 'expired'], NOW))).toEqual(['out', 'neg', 'expired'])
    expect(filterByAlerts(P, [], NOW)).toBe(P)
  })

  it('toggling keeps the order of the alert list and ignores unknown keys', () => {
    expect(toggleAlert([], 'expired')).toEqual(['expired'])
    expect(toggleAlert(['expired'], 'low')).toEqual(['low', 'expired'])
    expect(toggleAlert(['low', 'expired'], 'low')).toEqual(['expired'])
    const same = ['low']
    expect(toggleAlert(same, 'bogus')).toBe(same)
  })

  it('links from the dashboard and notifications select their alerts', () => {
    expect(alertsFromParams(new URLSearchParams('stock=low'))).toEqual(['low'])
    expect(alertsFromParams(new URLSearchParams('tab=expiry&expiry=expired'))).toEqual(['expired'])
    expect(alertsFromParams(new URLSearchParams('stock=out&expiry=expiring'))).toEqual(['out', 'expiring'])
    expect(alertsFromParams(new URLSearchParams('stock=everything&expiry=whenever'))).toEqual([])
    expect(alertsFromParams(null)).toEqual([])
  })
})

describe('search and category', () => {
  it('searches name, generic name and barcode; category narrows', () => {
    expect(ids(filterBySearchAndCategory(P, { search: 'amoxicillin' }))).toEqual(['fine'])
    expect(ids(filterBySearchAndCategory(P, { search: '61511' }))).toEqual(['fine'])
    expect(ids(filterBySearchAndCategory(P, { search: 'SYRUP' }))).toEqual(['expired'])
    expect(ids(filterBySearchAndCategory(P, { category: 'Vitamins' }))).toEqual(['out', 'neg'])
    expect(ids(filterBySearchAndCategory(P, { category: 'Vitamins', search: 'zinc' }))).toEqual(['neg'])
    expect(filterBySearchAndCategory(P, {})).toHaveLength(P.length)
  })

  it('a whitespace-only search does not match every barcode', () => {
    const rows = [{ id: 'x', name: 'Paracetamol', barcode: '123' }]
    expect(filterBySearchAndCategory(rows, { search: ' ' })).toEqual([])
  })
})
