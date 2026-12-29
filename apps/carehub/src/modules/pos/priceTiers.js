// Retail and wholesale prices in the POS cart (docs/architecture/Wholesale-and-Retail-Prices.md). Pure, so the rules
// are pinned by priceTiers.test.js; POS.jsx only calls them.
//
// Each cart line carries `price_tier` ('retail' | 'wholesale'): the catalogue price it was charged at. The sale's
// price mode decides the tier of lines as they are added; a line whose product has both prices can be switched on its
// own. A product with one price is always sold at that price, whatever the mode. The tier travels in the sale's items
// JSON, so receipts and reports can say which price was charged; the database's price guard accepts either catalogue
// price (carehub_20270205_wholesale_retail_prices).

// A product with packaging units (lib/productUnits.js) is sold in one of them: the line then carries `unit`, its `qty` is
// stock (base) units and its `price` the price per base unit, so stock, costs and reports need nothing special. What the
// cashier sees and changes is the unit's own quantity and price (lineQty, lineUnitPrice).

import { priceFor, hasBothPrices, wholesalePrice } from '../../lib/productPricing'
import { sellingUnits, unitPrices, lineUnitPrice, takesParts, toBase, tidyQty } from '../../lib/productUnits'

// The prices behind a line: its unit's own, or the product's (no unit, or the base unit).
const pricesOf = (line, product) => line?.unit?.prices || product || line
export const lineHasBothPrices = (line, product) => hasBothPrices(pricesOf(line, product))
export const linePriceFor = (line, tier, product) => priceFor(pricesOf(line, product), tier).price

// The line sold as `qty` of `unit`, at that unit's own price for `mode`.
export function withUnit(line, unit, product, { qty = 1, mode = line?.price_tier || 'retail' } = {}) {
  const prices = unitPrices(unit, product || line)
  const { tier, price } = priceFor(prices, mode)
  return {
    ...line, qty: toBase(qty, unit) ?? unit.factor, price: price / unit.factor, price_tier: tier,
    unit: { id: unit.id, label: unit.label, qty, factor: unit.factor, price, base: unit.base_label, pack: unit.pack, ...(unit.is_base ? {} : { prices }), ...(takesParts(unit) ? { part: true } : {}) },
  }
}

// Lines from a held sale or an older draft get their unit's current prices back (only the price charged is stored with a
// sale). Returns the same array when nothing changes.
export function refreshUnitPrices(cart, unitsOf) {
  let changed = false
  const next = cart.map((l) => {
    const u = l.unit && unitsOf(l.id).find((x) => x.id === l.unit.id)
    if (!u || u.is_base) return l
    const prices = unitPrices(u)
    if (l.unit.prices?.price === prices.price && l.unit.prices?.wholesale_price === prices.wholesale_price && !!l.unit.part === !!u.allow_part) return l
    changed = true
    return { ...l, unit: { ...l.unit, prices, part: !!u.allow_part } }
  })
  return changed ? next : cart
}

// The line at another quantity or price, both as the cashier counts them. A quantity its unit cannot have leaves the line as it is.
export function withQty(line, n) {
  if (!line.unit) return { ...line, qty: n }
  const qty = tidyQty(n)
  const base = toBase(qty, line.unit)
  return base == null ? line : { ...line, qty: base, unit: { ...line.unit, qty } }
}
export const withPrice = (line, n) => (line.unit ? { ...line, price: n / line.unit.factor, unit: { ...line.unit, price: n } } : { ...line, price: n })

// A new cart line for `product`, priced for `mode`. With units: the smallest one sold at that price, else the smallest sold.
export function newCartLine(product, mode = 'retail', units = []) {
  const sold = sellingUnits(units, product)
  if (sold.length) {
    const field = mode === 'wholesale' ? 'wholesale_price' : 'price'
    return withUnit({ ...product }, sold.find((u) => unitPrices(u, product)[field] != null) || sold[0], product, { mode })
  }
  const { tier, price } = priceFor(product, mode)
  return { ...product, qty: 1, price, price_tier: tier }
}

// ── One product on several lines ─────────────────────────────────────────────
// A product with units can be in the sale once per unit: a pack and a loose card. Each line is named by lineKey.
export const lineKey = (line) => (line.unit ? line.id + '|' + line.unit.id : line.id)

// The units a line can change to, or another line of the product can be added in: the ones on sale that no other line has.
export function freeUnits(lines, productId, units, product, except = null) {
  const used = new Set((lines || []).filter((l) => l.id === productId && l !== except).map((l) => l.unit?.id))
  return sellingUnits(units, product).filter((u) => !used.has(u.id))
}

// The next line of a product already in the sale: its smallest free unit sold at `mode`, else the smallest free. Null when none.
export function nextUnitLine(lines, product, units, mode = 'retail') {
  const has = (lines || []).filter((l) => l.id === product.id)
  if (!has.length || has.some((l) => !l.unit)) return null
  const free = freeUnits(lines, product.id, units, product)
  return free.length ? newCartLine(product, mode, free) : null
}

// The catalogue price a line stands for (its tier's price on the current product, else on the line itself): the
// baseline a one-off price override is compared with and falls back to.
export function catalogPriceOf(line, product) {
  return linePriceFor(line, line?.price_tier || 'retail', product)
}

// Whether the line's price was typed over its catalogue price (a one-off override). Overridden lines are never
// repriced by a mode change.
export const isOverridden = (line, product) => lineUnitPrice(line) !== catalogPriceOf(line, product)

// The line switched to `tier`, at that tier's catalogue price. Unchanged when the product does not have that price.
export function withTier(line, tier, product) {
  const next = priceFor(pricesOf(line, product), tier)
  if (next.tier !== tier) return line
  return { ...withPrice(line, next.price), price_tier: tier }
}

// The cart after the sale's mode changes: lines whose product has both prices, and whose price was not typed over,
// move to the mode's price. `productById` is a Map of the current catalogue.
export function applyPriceMode(cart, mode, productById) {
  return (cart || []).map(line => {
    const product = productById?.get(line.id) || line
    if (!lineHasBothPrices(line, product) || line.price_tier === mode || isOverridden(line, product)) return line
    return withTier(line, mode, product)
  })
}

// Whether anything can be sold wholesale: some product, or one of its packaging units, has a wholesale price. Without one the
// till's Wholesale button is shown but cannot be chosen.
export const catalogHasWholesale = (products, unitsOf = () => []) => (products || []).some(p =>
  wholesalePrice(p) != null || unitsOf(p.id).some(u => unitPrices(u, p).wholesale_price != null))

// Lines sold in a unit the product no longer has (its packaging was changed after the line was added, or while the sale
// was on hold). The database refuses them, so the till says so first. `ready`: the units have loaded.
export function staleUnitLines(cart, unitsOf, ready) {
  if (!ready) return []
  return (cart || []).filter((l) => l.unit && !unitsOf(l.id).some((u) => u.id === l.unit.id))
}
export const staleUnitMessage = (lines) => lines.length
  ? `The packaging of ${lines.map((l) => l.name).join(', ')} has changed. Remove ${lines.length === 1 ? 'it' : 'them'} from the sale and add ${lines.length === 1 ? 'it' : 'them'} again.` : ''
