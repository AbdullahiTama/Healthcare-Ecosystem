// Product units: the one place the app turns an entered quantity into stock units and back
// (docs/carehub/PRODUCT_UNITS_AND_CONVERSIONS.md, carehub_20270432).
//
// products.stock counts BASE units. A product may have larger units, each worth a whole number of base units
// (`factor`). Quantities are whole, except of a unit that allows parts (`allow_part`, carehub_20270445): up to 3 decimals, and
// only when they come to a whole number of base units (2.5 kg is 2,500 g; a third of a pack of 20 is refused). Parts are
// worked out in thousandths, as whole numbers, so nothing is ever rounded into or out of stock. The database checks again.
//
// A product without units is not affected by anything here: helpers given no unit return the plain figure.
//
// `unit` on a sale or purchase line is a snapshot { id, label, qty, factor, price | cost, base, pack, base_qty,
// line_total }. On such a line `qty` is base units and `price` / `cost` is per base unit; use the line* helpers to show it.

export const STANDARD_UNITS = ['Carton', 'Box', 'Pack', 'Card', 'Strip', 'Bottle', 'Sachet', 'Tablet', 'Capsule', 'Piece',
  'Kilogram', 'Gram', 'Litre', 'Millilitre', 'Metre', 'Centimetre']
export const MAX_FACTOR = 1000000

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
const clean = (v) => String(v ?? '').trim().replace(/\s+/g, ' ')
const key = (v) => clean(v).toLowerCase()
const money = (n) => Math.round((n + Number.EPSILON) * 100) / 100
const PARTS = 1000
// A quantity without the noise of decimal arithmetic: 2.3 - 1 is 1.3.
export const tidyQty = (n) => Math.round(num(n) * PARTS) / PARTS

export function unitPlural(label, n) {
  if (Number(n) === 1) return label
  if (/(s|x|z|ch|sh)$/i.test(label)) return label + 'es'
  if (/[^aeiou]y$/i.test(label)) return label.slice(0, -1) + 'ies'
  return label + 's'
}

export const quantityText = (qty, label) => `${num(qty).toLocaleString('en-NG')} ${unitPlural(label, qty)}`

// ── Conversion ───────────────────────────────────────────────────────────────

// Whether a unit (from the catalogue, or as kept on a line) can be entered in parts. A line already recorded in parts can.
export const takesParts = (unit) => !!(unit?.allow_part || unit?.part || (unit?.qty != null && num(unit.qty) % 1 !== 0))

// A saved line with whether its unit allows parts today (a stored line does not say).
export const withParts = (line, units) => (line?.unit && !line.unit.part && (units || []).some((u) => u.id === line.unit.id && u.allow_part)
  ? { ...line, unit: { ...line.unit, part: true } } : line)

// Base units in `qty` of `unit`; null when it is not a quantity of 0 or more, or does not come to a whole number of base units.
export function toBase(qty, unit) {
  const text = clean(qty)
  const n = Number(text)
  if (text === '' || !Number.isFinite(n) || n < 0) return null
  const factor = unit?.factor || 1
  if (Number.isInteger(n)) return n * factor
  if (!takesParts(unit) || !/^\d*\.\d+$/.test(text) || !/^\d*\.\d{1,3}0*$/.test(text)) return null
  const thousandths = Math.round(n * PARTS) * factor
  return thousandths % PARTS === 0 ? thousandths / PARTS : null
}

// The most of `unit` that `base` units make: whole ones, or with parts to 3 decimals.
export function mostIn(base, unit) {
  const factor = unit?.factor || 1
  if (!takesParts(unit)) return Math.floor(base / factor)
  let step = factor
  for (let r = PARTS, d; r; d = step % r, step = r, r = d) { /* step ends as the greatest common divisor */ }
  step = factor / step
  return Math.floor(base / step) * step / factor
}

// Why a quantity cannot be used, for the person typing it; '' when it can.
export function qtyProblem(qty, unit) {
  if (toBase(qty, unit) != null) return ''
  if (!takesParts(unit)) return 'Enter a whole number.'
  return `Enter a quantity that comes to a whole number of ${unitPlural(unit.base_label || unit.base || 'the smallest unit', 2)}, with up to 3 decimals.`
}

// A stock figure in the largest units that fit: 1,234 tablets -> "1 Carton, 1 Pack, 1 Card, 4 Tablets".
export function breakdown(baseQty, units) {
  const list = [...(units || [])].sort((a, b) => b.factor - a.factor)
  const base = list.find((u) => u.is_base)
  let left = Math.trunc(num(baseQty))
  if (!base || list.length < 2 || left < 0) return ''
  const parts = []
  for (const u of list) {
    const n = Math.floor(left / u.factor)
    if (n > 0) parts.push(quantityText(n, u.label))
    left -= n * u.factor
  }
  return parts.join(', ') || quantityText(0, base.label)
}

// ── Choosing a unit ──────────────────────────────────────────────────────────

export const baseUnit = (units) => (units || []).find((u) => u.is_base) || null

const positive = (v) => (num(v) > 0 ? num(v) : null)

// What a unit sells for: the product's own prices for the base unit, otherwise only the prices entered on the unit.
// Never worked out from another price.
export function unitPrices(unit, product) {
  if (!unit || unit.is_base) return { price: positive(product?.price), wholesale_price: positive(product?.wholesale_price) }
  return {
    price: unit.for_retail || unit.for_dispensing ? positive(unit.retail_price) : null,
    wholesale_price: unit.for_wholesale ? positive(unit.wholesale_price) : null,
  }
}

// Units a product can be sold in, smallest first.
export function sellingUnits(units, product) {
  return (units || []).filter((u) => {
    if (!(u.for_retail || u.for_dispensing || u.for_wholesale)) return false
    const p = unitPrices(u, product)
    return p.price != null || p.wholesale_price != null
  }).sort((a, b) => a.factor - b.factor)
}

// Units a delivery can be entered in: the ones marked for purchasing, and always the base unit.
export const purchaseUnits = (units) => (units || []).filter((u) => u.is_base || u.for_purchase).sort((a, b) => b.factor - a.factor)

// ── Lines that carry a unit ──────────────────────────────────────────────────

// Quantity × price to the kobo, half a kobo up, as the database rounds it (2.5 × 333.33 is 833.33, which decimals make 833.32).
export function amountOf(qty, price) {
  const [q, p] = [Math.round(num(qty) * PARTS), Math.round(num(price) * 100)]
  const exact = q * p
  return Math.abs(num(price) * 100 - p) < 1e-6 && Number.isSafeInteger(exact) ? Math.round(exact / PARTS) / 100 : money(num(qty) * num(price))
}

const hasUnit = (line) => !!line?.unit && typeof line.unit === 'object' && num(line.unit.qty) > 0 && !!line.unit.label

export const lineQty = (line) => (hasUnit(line) ? num(line.unit.qty) : num(line?.qty))
export const lineUnitPrice = (line) => (hasUnit(line) ? num(line.unit.price) : num(line?.price))
export const lineTotal = (line) => (hasUnit(line) ? amountOf(line.unit.qty, line.unit.price) : num(line?.price) * num(line?.qty))

// "2 Packs", or "2" without a unit.
export const lineQtyText = (line) => (hasUnit(line) ? quantityText(line.unit.qty, line.unit.label) : String(line?.qty ?? ''))
// "2 Cards per Pack; 10 Tablets per Card"; '' for the base unit or no unit.
export const linePackText = (line) => (hasUnit(line) ? line.unit.pack || '' : '')
// "2 Packs (2 Cards per Pack; 10 Tablets per Card)"
export const lineUnitText = (line) => lineQtyText(line) + (linePackText(line) ? ` (${linePackText(line)})` : '')

// ── Entering stock ───────────────────────────────────────────────────────────
// What a stock screen holds while a quantity is typed: { qty, unitId, loose }. `loose` is extra stock units beside whole
// larger ones ("3 cards and 4 tablets"). Without units only `qty` is used.

export const blankEntry = (qty = '') => ({ qty: String(qty), unitId: '', loose: '' })
export const entryUnit = (units, entry) => (units || []).find((u) => u.id === entry?.unitId) || baseUnit(units)

// Stock units typed, or null when it is not a whole number of 0 or more.
export function entryBase(units, entry) {
  const u = entryUnit(units, entry)
  const loose = u && !u.is_base ? clean(entry.loose) : ''
  const whole = clean(entry?.qty) === '' && loose !== '' ? 0 : toBase(entry?.qty, u)
  const extra = loose === '' ? 0 : toBase(loose, null)
  return whole == null || extra == null ? null : whole + extra
}

// What the database keeps of it; null when it was typed in stock units.
export function entryPayload(units, entry) {
  const u = entryUnit(units, entry)
  if (!u || u.is_base) return null
  return { unit_id: u.id, qty: num(entry.qty), ...(num(entry.loose) > 0 ? { loose: num(entry.loose) } : {}) }
}

// "2 Cards, 4 Tablets" for a stored `entered`; '' when nothing was entered in a unit.
export const enteredText = (e) => (e?.label ? [num(e.qty) > 0 || !num(e.loose) ? quantityText(e.qty, e.label) : '', num(e.loose) > 0 ? quantityText(e.loose, e.base) : ''].filter(Boolean).join(', ') : '')

// ── Purchase lines ───────────────────────────────────────────────────────────
// A form line's `qty` and `cost` are what the person typed, for the `unit` { id, label, factor, base, pack } chosen on it
// (no unit: the stock unit). They become stock units only when sent: `qty` base units, `cost` per base unit, and the
// unit's own figures beside them, from which the database works out the exact total.

export const formUnit = (u) => (!u || u.is_base ? null : { id: u.id, label: u.label, factor: u.factor, base: u.base_label ?? u.base, pack: u.pack, ...(takesParts(u) ? { part: true } : {}) })
export const unitFactor = (line) => num(line?.unit?.factor) || 1
export const formBaseQty = (line) => toBase(line?.qty, { factor: unitFactor(line), part: true }) ?? num(line?.qty) * unitFactor(line)
const perBase = (cost, factor) => Math.round((num(cost) / factor) * 1e10) / 1e10

export function purchaseUnitFields(line) {
  const factor = unitFactor(line)
  if (!line?.unit) return { qty: num(line?.qty), cost: num(line?.cost) }
  const cost = money(num(line.cost))
  return { qty: formBaseQty(line), cost: perBase(cost, factor), unit: { id: line.unit.id, label: line.unit.label, qty: num(line.qty), factor, cost } }
}

// A saved line back in the form as it was bought: { qty, cost, unit? }.
export const formUnitFields = (saved) => (hasUnit(saved)
  ? { qty: String(saved.unit.qty), cost: String(saved.unit.cost), unit: { id: saved.unit.id, label: saved.unit.label, factor: num(saved.unit.factor) || 1, base: saved.unit.base, pack: saved.unit.pack, ...(takesParts(saved.unit) ? { part: true } : {}) } }
  : null)

// The units offered on a purchase line; the one it was bought in stays listed after the packaging changes.
export function purchaseChoices(units, line) {
  const now = purchaseUnits(units)
  if (!line?.unit || now.some((u) => u.id === line.unit.id)) return now
  return [{ ...line.unit, label: line.unit.label, base_label: line.unit.base, asBought: true }, ...now]
}

// ── The packaging editor ─────────────────────────────────────────────────────

let seq = 0
export const blankUnitRow = (over = {}) => ({
  key: 'u' + ++seq, label: '', base: false, of: '', count: '', purchase: false, wholesale: false, retail: false, dispensing: false, part: false,
  retail_price: '', wholesale_price: '', ...over,
})

const text = (v) => (v == null ? '' : String(v))

export const rowsFromUnits = (units) => [...(units || [])].sort((a, b) => a.factor - b.factor).map((u) => blankUnitRow({
  label: u.label, base: !!u.is_base, of: u.contains_label || '', count: text(u.contains_count), purchase: !!u.for_purchase, wholesale: !!u.for_wholesale,
  retail: !!u.for_retail, dispensing: !!u.for_dispensing, part: !!u.allow_part, retail_price: text(u.retail_price), wholesale_price: text(u.wholesale_price),
}))

// Checks the rows as the database will: { factors: { rowKey: n }, problems: { rowKey: { field: message } }, ok }.
export function checkUnitRows(rows) {
  const problems = {}
  const say = (row, field, message) => { problems[row.key] = { [field]: message, ...problems[row.key] } }
  const byName = new Map()
  for (const r of rows) {
    const k = key(r.label)
    if (!k) say(r, 'label', 'Name this unit')
    else if (byName.has(k)) say(r, 'label', 'Already listed')
    else byName.set(k, r)
    if (r.base) continue
    const n = Number(r.count)
    if (clean(r.count) === '' || !Number.isInteger(n) || n <= 0) say(r, 'count', 'Whole number above 0')
    if (!key(r.of)) say(r, 'of', 'Choose what it contains')
    else if (key(r.of) === k) say(r, 'of', 'It cannot contain itself')
    if ((r.retail || r.dispensing) && !(Number(r.retail_price) > 0)) say(r, 'retail_price', 'Enter its price')
    if (r.wholesale && !(Number(r.wholesale_price) > 0)) say(r, 'wholesale_price', 'Enter its price')
  }
  const factors = {}
  const resolve = (row, seen) => {
    if (row.base) return 1
    if (factors[row.key]) return factors[row.key]
    if (seen.has(row.key)) return 0
    const inner = byName.get(key(row.of))
    const f = inner ? resolve(inner, new Set([...seen, row.key])) * num(row.count) : 0
    return Number.isInteger(f) && f > 0 ? f : 0
  }
  for (const r of rows) {
    factors[r.key] = resolve(r, new Set())
    if (r.base || problems[r.key]?.count || problems[r.key]?.of) continue
    if (!byName.has(key(r.of))) say(r, 'of', 'Not one of these units')
    else if (!factors[r.key]) say(r, 'of', 'These units go round in a circle')
    else if (factors[r.key] > MAX_FACTOR) say(r, 'count', 'More than 1,000,000 in one')
  }
  return { factors, problems, ok: Object.keys(problems).length === 0 && (rows.length === 0 || rows.filter((r) => r.base).length === 1) }
}

export const unitRowsPayload = (rows) => rows.map((r) => (r.base
  ? { label: clean(r.label), base: true, purchase: r.purchase, wholesale: r.wholesale, retail: r.retail, dispensing: r.dispensing }
  : { label: clean(r.label), of: clean(r.of), count: Number(r.count), purchase: r.purchase, wholesale: r.wholesale, retail: r.retail, dispensing: r.dispensing, part: !!r.part,
      retail_price: positive(r.retail_price), wholesale_price: positive(r.wholesale_price) }))
