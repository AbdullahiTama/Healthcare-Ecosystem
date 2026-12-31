import { normalize } from '../../lib/productMatches'
import { amountOf, formBaseQty, qtyProblem, takesParts, toBase } from '../../lib/productUnits'

// Purchase line items — the pure rules behind Purchases.jsx's bulk stock entry,
// kept out of the component so they can be tested without rendering it.
//
// A line is { id, productId, name, qty, cost, sell, wholesale, batch, expiry, barcode, cat }. `sell` is the retail
// price and `wholesale` the wholesale price: both optional (lib/productPricing.js). An uploaded row without a
// quantity becomes an amount-only line: { ..., qty: '', cost: '', noQty: true, amount } (carehub_20270131). All
// inputs are kept as the strings the user typed; numbers are parsed at the
// edges (validation and save). `productId` links the line to an existing
// catalogue product once it has been picked, so the save restocks that exact
// row instead of re-guessing from the name.

let seq = 0
const lineId = () => 'l' + Date.now().toString(36) + (seq++).toString(36)

export const blankItem = () => ({ id: lineId(), productId: null, name: '', qty: '', cost: '', sell: '', wholesale: '', batch: '', expiry: '', barcode: '', cat: 'Medicines' })

// What a line costs: quantity x unit cost, or the amount of an amount-only line (recorded without a quantity).
export function lineAmount(item) {
  if (item?.noQty) return Number(item.amount) || 0
  return amountOf(item?.qty, item?.cost)
}

// A line the user has not touched at all. Ignored at save, never an error —
// the form always keeps a trailing empty line ready for the next product.
export function isBlankItem(item) {
  return !String(item.name || '').trim() && !item.qty && !item.cost && !item.sell && !item.wholesale && !item.batch && !item.expiry && !String(item.barcode || '').trim()
}

// The product a scanned or typed barcode belongs to (lib/barcodeScanner.js).
export { findProductByBarcode } from '../../lib/barcodeScanner'

// 8 to 14 digits: the EAN-8 / UPC-A / EAN-13 / GTIN-14 family. Live purchases
// show these typed into "Batch no.", so the form offers to move them.
export function looksLikeBarcode(value) {
  return /^\d{8,14}$/.test(String(value || '').trim())
}

// Resolve what was typed (or scanned) into the product field to an existing
// product: an exact, normalised name match, or an exact barcode match (a USB
// scanner types the code into the focused field). Deliberately NOT a generic
// name match: "Paracetamol" must not silently restock "Panadol".
export function findProductForEntry(products, text) {
  const raw = String(text || '').trim()
  if (!raw) return null
  const n = normalize(raw)
  return (products || []).find(p => (n && normalize(p.name) === n) || (p.barcode && String(p.barcode).trim() === raw)) || null
}

// Link a line to a product and bring its details in, so the user only edits
// what changed on this delivery. Quantity, batch and expiry are left as they
// are: they describe this delivery, not the product, and carrying an old
// expiry date forward on a medicine is a safety risk if nobody notices it.
export function applyProduct(item, product) {
  return {
    ...item,
    unit: null,
    productId: product.id,
    name: product.name,
    cost: Number(product.cost_price) > 0 ? String(product.cost_price) : '',
    sell: Number(product.price) > 0 ? String(product.price) : '',
    wholesale: Number(product.wholesale_price) > 0 ? String(product.wholesale_price) : '',
    // The product's own prices: not worked out here, not typed (autoPrices.js).
    sellAuto: undefined,
    wholesaleAuto: undefined,
    cat: product.category || product.cat || item.cat || 'Medicines',
    // An existing barcode is retrieved; one typed on the line is kept only for
    // a product that has none yet (it is saved onto the product).
    barcode: product.barcode ? String(product.barcode).trim() : (item.barcode || ''),
  }
}

// Field-level problems for one line, empty when the line can be saved.
// Quantities must be whole numbers, or in a unit that allows parts come to one: every stock column is integral, and a
// decimal used to truncate silently via parseInt. `product` is the catalogue
// product the line is linked to, if any: a product tracked by batch needs a
// batch number (and an expiry when tracked by expiry), which the stock ledger
// would otherwise refuse after the purchase record was already saved.
//
// `options` (all optional):
//   barcodeOwner  the catalogue product the line's barcode belongs to, if any;
//                 a barcode that belongs to another product cannot be saved;
//   minQty        when editing, the lowest quantity the line can keep (units
//                 already sold cannot be taken back), in stock units;
//   locked        when editing, the line's product and quantity cannot change.
export function itemProblems(item, product = null, { barcodeOwner = null, minQty = null, locked = false } = {}) {
  if (isBlankItem(item) && !item.noQty) return {}
  const problems = {}
  if (!String(item.name || '').trim()) problems.name = 'Enter the product name'
  // An amount-only line (uploaded without a quantity) adds no stock: it needs its amount, and nothing about units,
  // batches or expiry. Entering a quantity turns it back into a normal line (checked below).
  if (item.noQty && !String(item.qty ?? '').trim()) {
    if (!(Number(item.amount) > 0)) problems.amount = 'Enter the amount, or the quantity and unit cost'
    const code = String(item.barcode || '').trim()
    if (code.length > 64) problems.barcode = 'Too long'
    return problems
  }
  const qty = Number(item.qty)
  if (item.qty === '' || item.qty == null) problems.qty = 'Enter the quantity'
  else if (!(toBase(item.qty, item.unit) > 0)) problems.qty = takesParts(item.unit) && qty > 0 ? qtyProblem(item.qty, item.unit) : 'Whole number above 0'
  else if (!locked && minQty != null && formBaseQty(item) < minQty) problems.qty = 'Lowest is ' + minQty + (item.unit ? ' ' + item.unit.base : '') + ': the rest is already sold'
  else if (formBaseQty(item) > 2147483647) problems.qty = 'Too many'
  if (!(Number(item.cost) > 0)) problems.cost = 'Enter the unit cost'
  const code = String(item.barcode || '').trim()
  if (code && barcodeOwner && barcodeOwner.id !== item.productId) problems.barcode = 'Belongs to ' + barcodeOwner.name
  else if (code && product?.barcode && String(product.barcode).trim() !== code) problems.barcode = 'This product\'s barcode is ' + String(product.barcode).trim()
  if (code.length > 64) problems.barcode = 'Too long'
  const mode = product?.tracking_mode || 'none'
  if (mode !== 'none' && !String(item.batch || '').trim()) problems.batch = 'Batch number needed'
  if (mode === 'batch_expiry' && !item.expiry) problems.expiry = 'Expiry date needed'
  return problems
}

// Not blocking: an expiry already in the past is almost always a typo (wrong
// year), occasionally a genuinely expired delivery — either way worth a look.
export function isPastExpiry(item, today) {
  return !!item.expiry && item.expiry < today
}

// Group the saveable lines by product, so a new product is created once (two
// lines of one product must not hit the "create" branch twice and make a
// duplicate catalogue entry) and the product's cost and price are written
// once. Each line is still received on its own (`lines`): its own ledger
// movement and its own batch, so two batches of one medicine keep two expiry
// dates. `resolve(line)` returns the existing product for a line, or null.
export function groupLinesByProduct(lines, resolve) {
  const groups = new Map()
  for (const line of lines) {
    const existing = resolve(line)
    const name = existing ? existing.name : String(line.name).trim()
    const key = existing ? 'id:' + existing.id : 'name:' + normalize(name)
    const qty = Number(line.qty)
    const cost = Number(line.cost)
    const sell = Number(line.sell) > 0 ? Number(line.sell) : null
    const wholesale = Number(line.wholesale) > 0 ? Number(line.wholesale) : null
    if (!groups.has(key)) groups.set(key, { existing, name, qty: 0, cost, sell: null, wholesale: null, cat: line.cat || 'Medicines', barcode: null, lines: [] })
    const g = groups.get(key)
    g.qty += qty
    g.cost = cost
    if (sell) g.sell = sell
    if (wholesale) g.wholesale = wholesale
    if (!g.barcode && String(line.barcode || '').trim()) g.barcode = String(line.barcode).trim()
    g.lines.push({ id: line.id, qty, batch: String(line.batch || '').trim() || null, expiry: line.expiry || null })
  }
  return [...groups.values()]
}
