// Bulk upload of purchase records from Excel (.xlsx) or CSV, and the template.
// Pure: reading the file, checking every row and grouping rows into purchases
// happen here; nothing touches the database. Each planned purchase is then
// recorded by recordPurchase.js, exactly like one typed into the form.
//
// One spreadsheet row is one purchase LINE (a product on a supplier invoice).
// Rows are grouped into purchases by "Purchase Ref" when it is filled in,
// otherwise by supplier + supply date. Columns are matched by their header
// (any order; common alternative names accepted), so the Excel export of
// purchases can be edited and uploaded again.
//
// A row without a quantity is still recorded (owner decision 2026-11-19): its amount (Line Total, else Unit Cost)
// counts in the purchase, no stock is added, and the preview says so; Edit Purchase can add the quantity later.
//
// Docs: docs/architecture/Purchases-Import-Export.md, docs/architecture/Purchases-Totals-Reconciliation.md

import { parseImportDate, parseImportNumber, readTableByHeader } from '../../lib/spreadsheetImport'
import { isValidPhone } from '../business-directory/services/normalize'
import { blankItem, findProductForEntry, itemProblems, findProductByBarcode } from './lineItems'
import { purchaseFigures } from './recordPurchase'
import { PRODUCT_CATS } from '../../config/constants'
import { cleanCategoryName, findCategory, mergeCategories, MAX_CATEGORY_LENGTH } from '../inventory/productCategories'

export const MAX_IMPORT_ROWS = 2000
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024
export const IMPORT_SHEET = 'Purchases'

// key: the field on the purchase form; level: 'line' (per row) or 'purchase'
// (shared by every row of one purchase; the first filled value is used and a
// different value on another row of the same purchase is an error).
export const IMPORT_COLUMNS = [
  { key: 'ref', header: 'Purchase Ref', level: 'purchase', required: false, note: 'Optional. Rows with the same ref are one purchase (e.g. the supplier invoice number). Without it, rows with the same supplier and supply date are one purchase.', aliases: ['purchase ref', 'ref', 'reference', 'invoice', 'invoice no', 'invoice number', 'purchase id'] },
  { key: 'supplier', header: 'Supplier', level: 'purchase', required: true, note: 'Supplier name.', aliases: ['supplier', 'supplier name', 'vendor', 'vendor name'] },
  { key: 'supplierPhone', header: 'Supplier Phone', level: 'purchase', required: false, note: "Optional. Put on the supplier's record when it has no phone (Purchases › Supplier summary).", aliases: ['supplier phone', 'phone', 'phone number', 'supplier contact', 'contact', 'telephone', 'mobile'] },
  { key: 'supplyDate', header: 'Supply Date', level: 'purchase', required: true, note: 'YYYY-MM-DD or DD/MM/YYYY. Not in the future.', aliases: ['supply date', 'date', 'purchase date', 'date supplied', 'delivery date'] },
  { key: 'name', header: 'Product Name', level: 'line', required: true, note: 'Matched to your Inventory by exact name or barcode; a new name creates a new product.', aliases: ['product name', 'product', 'item', 'item name', 'description'] },
  { key: 'qty', header: 'Quantity', level: 'line', required: false, note: 'Whole number above 0. If you do not know it, leave it blank and fill Line Total: the amount is recorded and no stock is added (add the quantity later in Edit Purchase).', aliases: ['quantity', 'qty', 'units'] },
  { key: 'cost', header: 'Unit Cost (NGN)', level: 'line', required: false, note: 'Cost of one unit, above 0. Needed with a quantity (or give Line Total instead).', aliases: ['unit cost ngn', 'unit cost', 'cost', 'cost price', 'cost price ngn', 'unit price'] },
  { key: 'lineTotal', header: 'Line Total (NGN)', level: 'line', required: false, note: 'Optional. What the whole line cost. Used when Quantity is blank; with a quantity and no unit cost, the unit cost is worked out from it.', aliases: ['line total ngn', 'line total', 'line amount', 'amount ngn', 'amount'] },
  { key: 'sell', header: 'Retail Price (NGN)', level: 'line', required: false, note: 'Optional. Sets the retail price of a new product; changes an existing product\'s retail price only if your role may edit prices.', aliases: ['retail price ngn', 'retail price', 'retail', 'selling price ngn', 'selling price', 'sell price', 'price'] },
  { key: 'wholesale', header: 'Wholesale Price (NGN)', level: 'line', required: false, note: 'Optional. Sets the wholesale price of a new product; changes an existing product\'s wholesale price only if your role may edit prices. A new product with neither price gets a retail price of unit cost + 50%.', aliases: ['wholesale price ngn', 'wholesale price', 'wholesale', 'ws price', 'w/s price', 'trade price'] },
  { key: 'batch', header: 'Batch No.', level: 'line', required: false, note: 'Needed for products tracked by batch.', aliases: ['batch no', 'batch', 'batch number', 'lot', 'lot number'] },
  { key: 'expiry', header: 'Expiry Date', level: 'line', required: false, note: 'YYYY-MM-DD or DD/MM/YYYY. Needed for products tracked by expiry.', aliases: ['expiry date', 'expiry', 'exp date', 'expiration date'] },
  { key: 'barcode', header: 'Barcode', level: 'line', required: false, note: 'Optional. Saved onto a product that has none.', aliases: ['barcode', 'ean', 'upc', 'gtin'] },
  { key: 'cat', header: 'Category', level: 'line', required: false, note: 'For new products: any category, e.g. ' + PRODUCT_CATS.join(', ') + ', or your own. Default Medicines.', aliases: ['category', 'product category'] },
  { key: 'amountPaid', header: 'Amount Paid (NGN)', level: 'purchase', required: false, note: 'What was paid for the whole purchase (blank = nothing paid). Any balance is added to Debts.', aliases: ['amount paid ngn', 'amount paid', 'paid'] },
  { key: 'dueDate', header: 'Due Date', level: 'purchase', required: false, note: 'When the balance is due.', aliases: ['due date', 'payment due', 'due'] },
  { key: 'notes', header: 'Notes', level: 'purchase', required: false, note: 'Optional.', aliases: ['notes', 'note', 'remarks', 'comment'] },
]
const PURCHASE_FIELDS = IMPORT_COLUMNS.filter(c => c.level === 'purchase' && c.key !== 'ref' && c.key !== 'supplier' && c.key !== 'supplyDate')
const LABEL = Object.fromEntries(IMPORT_COLUMNS.map(c => [c.key, c.header]))

// In IMPORT_COLUMNS order. The third row has no quantity: its Line Total is recorded, no stock is added.
const SAMPLE_ROWS = [
  ['INV-1042', 'Emzor Distributors', '08031234567', '2026-11-03', 'Paracetamol 500mg', '200', '45', '', '80', '65', 'B2311', '2028-06-30', '', 'Medicines', '5000', '2026-11-30', ''],
  ['INV-1042', 'Emzor Distributors', '', '2026-11-03', 'Amoxicillin 500mg', '50', '220', '', '350', '', 'AX77', '2027-12-31', '', 'Medicines', '', '', ''],
  ['INV-1042', 'Emzor Distributors', '', '2026-11-03', 'Cotton wool 500g', '', '', '3500', '', '', '', '', '', 'Medicines', '', '', ''],
]

function csvEscape(v) {
  const s = v == null ? '' : String(v)
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}

/** CSV template: the headers and two example rows (one purchase of two lines) to replace. */
export function buildTemplateCsv() {
  return '﻿' + [IMPORT_COLUMNS.map(c => c.header), ...SAMPLE_ROWS].map(r => r.map(csvEscape).join(',')).join('\r\n') + '\r\n'
}

/** Excel template: a Purchases sheet (headers + example rows) and an Instructions sheet. */
export async function buildTemplateXlsx() {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  wb.creator = 'CareHub'
  const ws = wb.addWorksheet(IMPORT_SHEET, { views: [{ state: 'frozen', ySplit: 1 }] })
  ws.columns = IMPORT_COLUMNS.map(c => ({ header: c.header + (c.required ? ' *' : ''), key: c.key, width: Math.max(14, c.header.length + 6), style: { numFmt: '@' } }))
  ws.getRow(1).font = { bold: true }
  SAMPLE_ROWS.forEach(r => ws.addRow(r))
  const ins = wb.addWorksheet('Instructions')
  ins.columns = [{ header: 'Column', key: 'c', width: 22 }, { header: 'Required', key: 'r', width: 10 }, { header: 'Notes', key: 'n', width: 90 }]
  ins.getRow(1).font = { bold: true }
  IMPORT_COLUMNS.forEach(c => ins.addRow({ c: c.header, r: c.required ? 'Yes' : 'No', n: c.note }))
  ins.addRow({})
  ins.addRow({ c: 'One row per product line. Replace the three example rows with your own before uploading.' })
  ins.addRow({ c: 'A row without a quantity is recorded as its Line Total, with no stock added; add the quantity later in Edit Purchase.' })
  ins.addRow({ c: 'Each purchase is recorded like one typed into Record Purchase: stock is added to Inventory and any balance goes to Debts.' })
  const buf = await wb.xlsx.writeBuffer()
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

// ── Values ────────────────────────────────────────────────────────────────────
// Shared with the other uploads (lib/spreadsheetImport.js); re-exported for callers of this module.
export { parseImportDate, parseImportNumber }

// ── Table ─────────────────────────────────────────────────────────────────────
/**
 * Rows of cells (the first non-empty row is the header) → { rows, missing, ignored }.
 * rows: [{ rowNumber, cells: { key: text } }]; rowNumber is the spreadsheet row.
 * Throws a user-facing error for an empty or oversized file.
 */
// What a line costs must be readable from the file: Quantity with Unit Cost, or Line Total. Each is optional on
// its own, but a file with none of the three cannot price anything.
export const AMOUNT_COLUMNS_MISSING = 'Quantity and Unit Cost (NGN), or Line Total (NGN)'

export function readPurchaseTable(rawRows) {
  try {
    const t = readTableByHeader(rawRows, IMPORT_COLUMNS, { maxRows: MAX_IMPORT_ROWS })
    const present = new Set(Object.keys(t.rows[0]?.cells || {}))
    if (!present.has('qty') && !present.has('cost') && !present.has('lineTotal')) return { ...t, missing: [...t.missing, AMOUNT_COLUMNS_MISSING] }
    return t
  } catch (e) {
    throw new Error(e.message === 'The file has headers but no rows.' ? 'The file has headers but no purchase rows.' : e.message)
  }
}

const supplierKey = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ')
const money = (n) => Math.round((Number(n) || 0) * 100) / 100

// The key two purchases are compared by to spot one already recorded.
export const duplicateKey = (supplier, supplyDate, total) => supplierKey(supplier) + '|' + String(supplyDate || '').slice(0, 10) + '|' + money(total).toFixed(2)

/**
 * Checks every row and groups them into purchases.
 *
 * ctx: { inventory, today ('YYYY-MM-DD'), restricted (an expired plan cannot
 *        create products), canReprice (the role may change selling prices: a
 *        different price on an existing product is then applied, and said so),
 *        canAddProducts (the role may create products: without it a purchase
 *        naming an item not in Inventory cannot be recorded), existingKeys (Set of duplicateKey for purchases already recorded in
 *        the file's date range) }
 *
 * Returns { purchases, summary }. Each purchase:
 *   { key, ref, rowNumbers, form, total, errors: [text], warnings: [text],
 *     duplicate (looks already recorded), newProducts: [name] }
 * A purchase with errors cannot be recorded; `form` is what recordPurchase takes.
 */
export function buildImportPlan(rows, { inventory = [], today, restricted = false, canReprice = false, canAddProducts = true, existingKeys = new Set(), categories = [] } = {}) {
  const groups = new Map()
  // The standard categories, the business's own and those its products use: an uploaded category matching one of
  // them (any capitalisation) takes its spelling.
  const knownCategories = mergeCategories(categories, inventory.map(p => p.category || p.cat).filter(Boolean))
  const order = []
  for (const { rowNumber, cells } of rows) {
    const rowErrors = []
    const at = (msg) => rowErrors.push(`Row ${rowNumber}: ${msg}`)
    const supplier = String(cells.supplier || '').trim()
    if (!supplier) at('Supplier is missing.')
    else if (supplier.length > 200) at('Supplier name is too long.')
    const supplyDate = parseImportDate(cells.supplyDate)
    if (supplyDate === '') at('Supply date is missing.')
    else if (supplyDate === null) at(`Supply date "${cells.supplyDate}" is not a date (use YYYY-MM-DD or DD/MM/YYYY).`)
    else if (today && supplyDate > today) at(`Supply date ${supplyDate} is in the future.`)

    const ref = String(cells.ref || '').trim()
    const key = ref ? 'ref:' + ref.toLowerCase() : 'sd:' + supplierKey(supplier) + '|' + (supplyDate || '')
    if (!groups.has(key)) {
      groups.set(key, { key, ref, supplier, supplyDate: supplyDate || '', rowNumbers: [], lines: [], purchaseValues: {}, errors: [], warnings: [] })
      order.push(key)
    }
    const g = groups.get(key)
    g.rowNumbers.push(rowNumber)
    if (ref && g.rowNumbers.length > 1) {
      if (supplier && g.supplier && supplierKey(supplier) !== supplierKey(g.supplier)) at(`Purchase Ref ${ref} has a different supplier on another row (${g.supplier}).`)
      if (supplyDate && g.supplyDate && supplyDate !== g.supplyDate) at(`Purchase Ref ${ref} has a different supply date on another row (${g.supplyDate}).`)
    }
    if (!g.supplier && supplier) g.supplier = supplier
    if (!g.supplyDate && supplyDate) g.supplyDate = supplyDate

    // Purchase-level values: the first filled one counts; a different one is a conflict.
    for (const { key: k } of PURCHASE_FIELDS) {
      const raw = String(cells[k] || '').trim()
      if (!raw) continue
      let val = raw
      if (k === 'amountPaid') {
        const n = parseImportNumber(raw)
        if (Number.isNaN(n) || n < 0) { at(`Amount paid "${raw}" is not a valid amount.`); continue }
        val = String(n)
      } else if (k === 'dueDate') {
        const d = parseImportDate(raw)
        if (!d) { at(`Due date "${raw}" is not a date (use YYYY-MM-DD or DD/MM/YYYY).`); continue }
        val = d
      } else if (k === 'notes' && raw.length > 1000) { at('Notes are too long (1,000 characters at most).'); continue
      } else if (k === 'supplierPhone' && (raw.length > 40 || !isValidPhone(raw))) { at(`Supplier phone "${raw}" is not a phone number.`); continue }
      if (g.purchaseValues[k] === undefined) g.purchaseValues[k] = val
      else if (g.purchaseValues[k] !== val) at(`${LABEL[k]} differs from another row of the same purchase (${g.purchaseValues[k]} and ${val}). Fill it in once, or the same on every row.`)
    }

    // The line, as the form keeps it (strings), then the form's own line rules.
    const qty = parseImportNumber(cells.qty)
    let cost = parseImportNumber(cells.cost)
    const lineTotal = parseImportNumber(cells.lineTotal)
    const sell = parseImportNumber(cells.sell)
    const wholesale = parseImportNumber(cells.wholesale)
    const expiry = parseImportDate(cells.expiry)
    if (Number.isNaN(qty)) at(`Quantity "${cells.qty}" is not a number.`)
    if (Number.isNaN(cost)) at(`Unit cost "${cells.cost}" is not a number.`)
    if (Number.isNaN(lineTotal) || (lineTotal !== '' && lineTotal < 0)) at(`Line total "${cells.lineTotal}" is not a valid amount.`)
    // No quantity: the line is recorded as its amount, with no stock (amount-only). The amount is the Line Total,
    // else the Unit Cost (the only figure given, read as what the line cost).
    const lineName = String(cells.name || '').trim()
    const noQty = qty === '' && !Number.isNaN(lineTotal) && !Number.isNaN(cost)
    let amount = ''
    if (noQty) {
      amount = lineTotal !== '' ? lineTotal : cost
      if (amount === '' || !(amount > 0)) at(`${lineName || 'This product'} has no quantity and no amount: fill Quantity and Unit Cost, or Line Total.`)
      else g.warnings.push(`Row ${rowNumber}: no quantity for ${lineName || 'this product'}, so ₦${money(amount).toLocaleString('en-NG', { minimumFractionDigits: 2 })} is recorded for it` +
        (lineTotal === '' ? ' (its Unit Cost, read as the line\'s amount)' : '') + ' and no stock is added. Add the quantity later in Edit Purchase.')
    } else if (qty !== '' && !Number.isNaN(qty) && qty > 0 && lineTotal !== '' && !Number.isNaN(lineTotal)) {
      if (cost === '') cost = lineTotal / qty
      else if (!Number.isNaN(cost) && Math.abs(qty * cost - lineTotal) > 1) g.warnings.push(`Row ${rowNumber}: Line Total ${money(lineTotal)} is not Quantity x Unit Cost (${money(qty * cost)}); Quantity x Unit Cost is used.`)
    }
    if (Number.isNaN(sell) || (sell !== '' && sell < 0)) at(`Retail price "${cells.sell}" is not a valid amount.`)
    if (Number.isNaN(wholesale) || (wholesale !== '' && wholesale < 0)) at(`Wholesale price "${cells.wholesale}" is not a valid amount.`)
    if (expiry === null) at(`Expiry date "${cells.expiry}" is not a date (use YYYY-MM-DD or DD/MM/YYYY).`)
    const name = String(cells.name || '').trim()
    const product = name ? findProductForEntry(inventory, name) : null
    const cat = String(cells.cat || '').trim()
    const line = {
      ...blankItem(),
      productId: product ? product.id : null,
      name: product ? product.name : name,
      qty: qty === '' || Number.isNaN(qty) ? '' : String(qty),
      cost: noQty || cost === '' || Number.isNaN(cost) ? '' : String(cost),
      ...(noQty ? { noQty: true, amount: amount === '' ? '' : String(amount) } : {}),
      sell: sell === '' || Number.isNaN(sell) ? '' : String(sell),
      wholesale: wholesale === '' || Number.isNaN(wholesale) ? '' : String(wholesale),
      batch: String(cells.batch || '').trim(),
      expiry: expiry || '',
      barcode: String(cells.barcode || '').trim(),
      // A new product keeps the category in the file (pharmacy feedback 2026-12: categories are not limited to the
      // standard list); an existing spelling of it (any capitalisation) is reused so lists do not fill with variants.
      cat: (product && (product.category || product.cat)) || (cat ? (findCategory(knownCategories, cat) || cleanCategoryName(cat).slice(0, MAX_CATEGORY_LENGTH)) : 'Medicines'),
    }
    if (!name) at('Product name is missing.')
    else {
      const problems = itemProblems(line, product, { barcodeOwner: findProductByBarcode(inventory, line.barcode) })
      // Unreadable numbers were already reported above.
      if (Number.isNaN(qty)) delete problems.qty
      if (Number.isNaN(cost)) delete problems.cost
      if (noQty) delete problems.amount   // reported above, naming the product
      for (const [field, msg] of Object.entries(problems)) at(`${LABEL[field] || field}: ${msg}.`)
    }
    // Recording applies a different selling price to an existing product (as the form does), so say so before.
    if (product && canReprice && Number(line.sell) > 0 && Number(line.sell) !== Number(product.price)) g.warnings.push(`Row ${rowNumber}: the retail price of ${product.name} will change from ${money(product.price)} to ${money(line.sell)}.`)
    if (product && canReprice && Number(line.wholesale) > 0 && Number(line.wholesale) !== Number(product.wholesale_price)) {
      g.warnings.push(`Row ${rowNumber}: the wholesale price of ${product.name} will ` + (Number(product.wholesale_price) > 0 ? `change from ${money(product.wholesale_price)} to ${money(line.wholesale)}.` : `be set to ${money(line.wholesale)}.`))
    }
    if (line.expiry && today && line.expiry < today) g.warnings.push(`Row ${rowNumber}: ${name || 'this product'} expired on ${line.expiry}.`)
    // An amount-only line stocks nothing, so it never creates a product.
    g.lines.push({ line, isNew: !product && !!name && !noQty })
    g.errors.push(...rowErrors)
  }

  const purchases = order.map((k) => {
    const g = groups.get(k)
    const form = {
      supplier: g.supplier,
      supplierPhone: g.purchaseValues.supplierPhone || '',
      supplyDate: g.supplyDate,
      dueDate: g.purchaseValues.dueDate || '',
      amountPaid: g.purchaseValues.amountPaid || '',
      notes: g.purchaseValues.notes || (g.ref ? 'Ref ' + g.ref : ''),
      items: g.lines.map(x => x.line),
    }
    const { total, paid } = purchaseFigures(form)
    const errors = [...g.errors]
    const warnings = [...g.warnings]
    if (paid > total + 0.005 && total > 0) errors.push(`Amount paid (${money(paid)}) is more than the purchase total (${money(total)}).`)
    if (form.dueDate && form.supplyDate && form.dueDate < form.supplyDate) warnings.push(`Due date ${form.dueDate} is before the supply date.`)
    // New product names, once each (two lines of one new product create it once).
    const newProducts = [...new Map(g.lines.filter(x => x.isNew).map(x => [x.line.name.toLowerCase(), x.line.name])).values()]
    if (restricted && newProducts.length) errors.push('Your plan has expired, so new products cannot be added: ' + newProducts.join(', ') + '. Use names of products you already stock, or renew.')
    else if (!canAddProducts && newProducts.length) errors.push('You are not allowed to add new products: ' + newProducts.join(', ') + '. Use names of products you already stock, or ask the Owner for the "Add products" permission.')
    const duplicate = !errors.length && existingKeys.has(duplicateKey(form.supplier, form.supplyDate, total))
    if (duplicate) warnings.push('A purchase from this supplier on this date with the same total is already recorded.')
    return { key: g.key, ref: g.ref, rowNumbers: g.rowNumbers, form, total: money(total), paid: money(paid), errors, warnings, duplicate, newProducts }
  })

  const ready = purchases.filter(p => !p.errors.length)
  return {
    purchases,
    summary: {
      rows: rows.length,
      purchases: purchases.length,
      ready: ready.length,
      withErrors: purchases.length - ready.length,
      duplicates: ready.filter(p => p.duplicate).length,
      total: money(ready.reduce((s, p) => s + p.total, 0)),
      newProducts: new Set(ready.flatMap(p => p.newProducts.map(n => n.toLowerCase()))).size,
    },
  }
}

/** The supply-date range the plan covers, for loading purchases to compare against. */
export function planDateRange(purchases) {
  const dates = purchases.map(p => p.form.supplyDate).filter(Boolean).sort()
  return dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null
}

/**
 * Records the chosen purchases one after another (each in one database transaction,
 * like the form: record_purchase). `record(form, inventory, requestKey)` records one and returns its result;
 * products created by one purchase are passed on to the next, so two purchases
 * of a new product create it once. Never throws: returns
 * { recorded: [{ purchase, result }], failed: [{ purchase, message }] }.
 */
export async function commitImportPlan(purchases, { inventory = [], record, mergeProducts, onProgress, shouldCancel, requestKeyFor } = {}) {
  const recorded = []
  const failed = []
  let known = inventory
  for (let i = 0; i < purchases.length; i++) {
    if (shouldCancel?.()) break
    const p = purchases[i]
    try {
      // Re-link lines to products created by an earlier purchase in this upload.
      const form = { ...p.form, items: p.form.items.map(l => (l.productId ? l : (() => { const m = findProductForEntry(known, l.name); return m ? { ...l, productId: m.id, name: m.name } : l })())) }
      // The same request key for the same purchase within one upload, so recording it again after a dropped
      // connection returns the purchase already saved instead of a second copy (record_purchase).
      const result = await record(form, known, requestKeyFor ? requestKeyFor(p) : undefined)
      if (result?.changedRows?.length && mergeProducts) known = mergeProducts(known, result.changedRows)
      recorded.push({ purchase: p, result })
    } catch (e) {
      failed.push({ purchase: p, message: String(e?.message || e).replace(/^Supabase error \(\d{3}\):\s*/, '') })
    }
    onProgress?.(i + 1, purchases.length)
  }
  return { recorded, failed }
}
