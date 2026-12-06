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
