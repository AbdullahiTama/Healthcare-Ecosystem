// Which products the Inventory list shows: search, category and the four stock alerts
// (docs/architecture/Inventory-Stock-Position.md). Pure: no I/O, no React. The six indicators are worked out from the
// list this returns, so the figures always describe the products on screen.
//
// Stock alerts (Filters ▸ Stock alerts). Any number can be selected; a product is shown when it matches ANY selected
// alert ("running low or expiring soon" is the list a pharmacist reorders from). Search and category still narrow it.
//   low       Running low: in stock, at or under its reorder level (lib/reorderLevel.js)
//   out       Out of stock: a stock product at 0 or below
//   expired   Expired: its expiry date has passed (lib/expiry.js)
//   expiring  Expiring soon: expires within EXPIRY_SOON_DAYS (60), today included
import { isLowStock } from '../../lib/reorderLevel'
import { daysToExpiry, EXPIRY_SOON_DAYS } from '../../lib/expiry'
import { isStockItem } from './inventoryStats'
import { businessDateOf } from '../../lib/businessDay'

export const STOCK_ALERTS = [
  { key: 'low', label: 'Running low', tone: 'warning' },
  { key: 'out', label: 'Out of stock', tone: 'danger' },
  { key: 'expired', label: 'Expired', tone: 'danger' },
  { key: 'expiring', label: `Expiring within ${EXPIRY_SOON_DAYS} days`, tone: 'warning' },
]
export const STOCK_ALERT_KEYS = STOCK_ALERTS.map(a => a.key)
export const alertLabel = (key) => STOCK_ALERTS.find(a => a.key === key)?.label || key

export function matchesAlert(p, key, now = Date.now()) {
  switch (key) {
    case 'low': return isLowStock(p)
    case 'out': return isStockItem(p) && !((Number(p.stock) || 0) > 0)
    case 'expired': { const d = daysToExpiry(p, now); return d !== null && d < 0 }
    case 'expiring': { const d = daysToExpiry(p, now); return d !== null && d >= 0 && d <= EXPIRY_SOON_DAYS }
    default: return false
  }
}

// Search (name, generic name, barcode) and category: the products the alerts then narrow, and the base their counts
// are taken from, so a count says how many products selecting that alert would show.
export function filterBySearchAndCategory(products = [], { search = '', category = 'All' } = {}) {
  const q = String(search || '').toLowerCase()
  const code = q.trim()
  return products.filter(p => {
    const pCat = p.cat || p.category || ''
    if (category && category !== 'All' && pCat !== category) return false
    if (!q) return true
    const generic = String(p.generic_name || p.genericName || '').toLowerCase()
    return String(p.name || '').toLowerCase().includes(q) || generic.includes(q) || (!!code && String(p.barcode || '').toLowerCase().includes(code))
  })
}

export function filterByAlerts(products = [], alerts = [], now = Date.now()) {
  if (!alerts.length) return products
  return products.filter(p => alerts.some(key => matchesAlert(p, key, now)))
}

// { low, out, expired, expiring }: how many of `products` match each alert.
export function countStockAlerts(products = [], now = Date.now()) {
  const counts = { low: 0, out: 0, expired: 0, expiring: 0 }
  for (const p of products) {
    if (!p) continue
    for (const key of STOCK_ALERT_KEYS) if (matchesAlert(p, key, now)) counts[key]++
  }
  return counts
}

// Alerts selected by a link: the dashboard and notifications open Inventory with ?stock=low|out and
// ?expiry=expiring|expired. Unknown values are ignored.
export function alertsFromParams(params) {
  const out = []
  const stock = params?.get?.('stock')
  const expiry = params?.get?.('expiry')
  if (stock === 'low' || stock === 'out') out.push(stock)
  if (expiry === 'expiring' || expiry === 'expired') out.push(expiry)
  return out
}

// Adds or removes `key`, keeping the order of STOCK_ALERTS so chips and audit records are stable.
export function toggleAlert(alerts = [], key) {
  if (!STOCK_ALERT_KEYS.includes(key)) return alerts
  const next = new Set(alerts)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return STOCK_ALERT_KEYS.filter(k => next.has(k))
}

// ── Date filter and the combined filter (Stock Validation) ──
// `dateField`: which date; `dateMode`: '' (any), 'day' (from) or 'range' (from to, either end may be open).
export const DATE_FIELDS = [
  { key: 'expiry', label: 'Expiry date', of: (p) => String(p.expiry_date || '').slice(0, 10) },
  { key: 'updated', label: 'Last changed', of: (p) => (p.updated_at ? businessDateOf(p.updated_at) : '') },
]
export const NO_PRODUCT_FILTERS = Object.freeze({ category: 'All', alerts: [], dateField: 'expiry', dateMode: '', from: '', to: '' })

const dateIsSet = (f) => (f.dateMode === 'day' && !!f.from) || (f.dateMode === 'range' && !!(f.from || f.to))

export function dateFilterError(f) {
  if (f.dateMode === 'day' && !f.from) return 'Choose the date.'
  if (f.dateMode === 'range' && !f.from && !f.to) return 'Choose at least one of the two dates.'
  if (f.dateMode === 'range' && f.from && f.to && f.from > f.to) return 'The first date is after the second.'
  return ''
}

export function filterByDate(products = [], f = NO_PRODUCT_FILTERS) {
  if (!dateIsSet(f)) return products
  const of = (DATE_FIELDS.find((d) => d.key === f.dateField) || DATE_FIELDS[0]).of
  const from = f.from || ''
  const to = f.dateMode === 'day' ? f.from : f.to || '9999-12-31'
  return products.filter((p) => { const d = of(p); return !!d && d >= from && d <= to })
}

/** Every filter together; a product must pass all of them (of the stock alerts, any one). */
export function filterProducts(products, { search = '', ...f }, now = Date.now()) {
  return filterByAlerts(filterByDate(filterBySearchAndCategory(products, { search, category: f.category }), f), f.alerts, now)
}

/** What is applied: [{ key, label, without }], `without` being the filters with that one removed. */
export function activeFilterChips(f) {
  const chips = []
  if (f.category !== 'All') chips.push({ key: 'category', label: f.category || 'No category', without: { ...f, category: 'All' } })
  for (const key of f.alerts) chips.push({ key, label: alertLabel(key), without: { ...f, alerts: f.alerts.filter((a) => a !== key) } })
  if (dateIsSet(f)) {
    const name = (DATE_FIELDS.find((d) => d.key === f.dateField) || DATE_FIELDS[0]).label
    const when = f.dateMode === 'day' ? f.from : f.from && f.to ? `${f.from} to ${f.to}` : f.from ? `from ${f.from}` : `up to ${f.to}`
    chips.push({ key: 'date', label: `${name}: ${when}`, without: { ...f, dateMode: '', from: '', to: '' } })
  }
  return chips
}
