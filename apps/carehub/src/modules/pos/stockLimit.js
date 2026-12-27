// Stock limits at the POS: a cart line can never ask for more units than the product has on hand.
//
// Pure functions over the catalogue the till already holds (`products`, refreshed after every sale). The database
// deliberately never refuses a till sale for stock (carehub_20261224_sale_stock_ledger: "a sale is never lost", an
// offline sale must sync), and records a shortfall as "short by N" instead; so the till is where overselling is
// stopped. See docs/architecture/Debt-Accounts-and-POS-Stock-Limits.md §1.

import { quantityText, mostIn, toBase, tidyQty } from '../../lib/productUnits'

const isService = (p) => (p?.cat || p?.category) === 'Services'

// Units that can be sold now: services are not stocked (no limit); a negative stock (from before the ledger's floor)
// means none. Returns Infinity for "no limit".
export function availableStock(product) {
  if (!product || isService(product)) return Infinity
  const n = Math.floor(Number(product.stock))
  return Number.isFinite(n) ? Math.max(n, 0) : 0
}

// The quantity a line may have when `requested` units are asked for:
//   { qty, available, limited }  qty = min(requested, available); limited = the request was cut down.
// A request of 0 or less stays as asked (the caller removes the line).
export function limitQty(product, requested) {
  const want = Math.floor(Number(requested) || 0)
  const available = availableStock(product)
  if (want <= 0 || want <= available) return { qty: want, available, limited: false }
  return { qty: available, available, limited: true }
}

// Lines in the cart that ask for more than is on hand now (stock can fall after a line was added: another till sold
// it, or a held sale was resumed). The current stock is read from the catalogue, never from the copy stored on the
// line when it was added. A product on several lines (a pack and a loose card) is counted once, all its lines together.
// Returns [{ id, name, qty, available }].
export function cartStockProblems(cart, productById) {
  const wanted = new Map()
  for (const line of cart || []) {
    const w = wanted.get(line.id)
    if (w) w.qty += Number(line.qty) || 0
    else wanted.set(line.id, { id: line.id, name: line.name || productById?.get(line.id)?.name, qty: Number(line.qty), available: availableStock(productById?.get(line.id) || line) })
  }
  return [...wanted.values()].filter((w) => w.qty > w.available)
}

// Stock units of a line's product that its other lines in the cart already take.
export const takenBeside = (cart, line) => (cart || []).reduce((n, l) => (l !== line && l.id === line?.id ? n + (Number(l.qty) || 0) : n), 0)

// The cart brought down to the stock on hand, line by line; a line with nothing left goes.
export function fitToStock(cart, productById, withQty) {
  const kept = []
  for (const line of cart || []) {
    const { qty } = limitLineQty(productById?.get(line.id) || line, line, line.unit ? line.unit.qty : line.qty, takenBeside(kept, line))
    if (qty > 0) kept.push(withQty(line, qty))
  }
  return kept
}

// The message for a request that was cut down (or refused when nothing is left).
export function stockLimitMessage(name, available, requested) {
  if (available <= 0) return `${name} is out of stock.`
  const asked = requested != null ? ` You asked for ${requested}, so the quantity is set to ${available}.` : ` The sale already has all ${available}.`
  return `Only ${available} ${name} in stock.${asked}`
}

// The message for a cart that cannot be charged as it is.
export function cartStockMessage(problems) {
  if (!problems.length) return ''
  const list = problems.map((p) => `${p.name} (${p.qty} in sale, ${p.available} in stock)`).join('; ')
  return `Not enough stock for ${problems.length === 1 ? 'this item' : 'these items'}: ${list}. Reduce the quantity before charging.`
}

// The same limit for a line sold in a unit: `requested` and `qty` count that unit, `available` stock units. A pack is sold
// only when a whole one is in stock, unless its unit allows parts. `taken`: stock units the product's other lines have.
export function limitLineQty(product, line, requested, taken = 0) {
  const want = tidyQty(requested)
  const available = Math.max(availableStock(product) - taken, 0)
  const base = line?.unit ? toBase(want, line.unit) ?? Math.floor(want * line.unit.factor) : Math.floor(want)
  if (base <= 0 || base <= available) return { qty: line?.unit ? want : base, available, limited: false }
  return { qty: mostIn(available, line?.unit), available, limited: true }
}

export function lineLimitMessage(name, line, available, qty, taken = 0) {
  const u = line.unit
  const left = quantityText(available, u.base)
  if (taken > 0) {
    if (qty <= 0) return `The rest of ${name} in stock is already in this sale: not enough left for 1 ${u.label}.`
    return `Only ${left} of ${name} left beside what is already in this sale: up to ${quantityText(qty, u.label)}.`
  }
  if (qty <= 0) return available <= 0 ? `${name} is out of stock.` : `Only ${left} of ${name} in stock: not enough for 1 ${u.label}.`
  return `Only ${left} of ${name} in stock: up to ${quantityText(qty, u.label)}.`
}
