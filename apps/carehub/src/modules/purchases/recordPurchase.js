// Recording one purchase: the purchase record, inventory replenishment through
// the stock ledger, and the "we owe" debt raised by any shortfall.
//
// Used by the Record Purchase form and by the bulk upload (purchaseImport.js),
// so a purchase from a spreadsheet is recorded exactly like one typed in.
// Validation belongs to the caller (formLineProblems, buildImportPlan): this
// service assumes the form's started lines are saveable.
//
// The recording itself is ONE database transaction, record_purchase
// (carehub_20270410): the purchase, every product it finds or creates, costs and
// permitted price changes, batches, the stock ledger, the debt and the audit row
// are saved together or not at all. Before it, this file assembled the purchase
// from a dozen separate requests; any one failing left a saved purchase whose
// stock never reached Inventory. That path is kept below only for a database
// without the migration (recordPurchaseLegacy) and can be removed once it is
// applied everywhere.
//
// Each aggregate is owned by its module's repository (purchases, products,
// debts); they are passed in so tests can bind in-memory adapters.

import { purchaseRepository } from './repositories'
import { productRepository } from '../inventory/repositories'
import { debtRepository } from '../debts/repositories'
import { todayDate, fmt } from '../../lib/utils'
import { findByProductName } from '../../lib/productMatches'
import { priceForMarkup } from '../../lib/pricingMath'
import { purchaseExpirySummary } from './expirySummary'
import { isBlankItem, findProductByBarcode, groupLinesByProduct, lineAmount } from './lineItems'
import { purchaseItemsFromForm, isAmountOnly } from './purchaseInvoice'
import { formBaseQty } from '../../lib/productUnits'
import { DEFAULT_REORDER_LEVEL } from '../../lib/reorderLevel'
import { isMissingObject, refusalMessage } from '../../lib/dbErrors'

// Markup applied to newly created products from a purchase so they are
// immediately sellable. Existing products keep their own selling price.
// 50% markup on cost (lib/pricingMath.js): ₦1,000 cost → ₦1,500.
export const NEW_PRODUCT_MARKUP_PCT = 50
export const NEW_PRODUCT_MARKUP = 1 + NEW_PRODUCT_MARKUP_PCT / 100

const DEFAULT_REPOS = { purchaseRepository, productRepository, debtRepository }

// The catalogue product a line restocks: the one it was linked to, else an
// exact (normalised) name match. Never a fuzzy match.
export function resolveExistingProduct(inventory, line) {
  return (line.productId && (inventory || []).find(p => p.id === line.productId)) || findByProductName(inventory || [], line.name)
}

// Totals as the purchase record stores them. Overpaying a supplier never
// stores a negative balance.
// An amount-only line (uploaded without a quantity) counts its amount and no units; `stocked` are the lines that
// add stock, `stockedTotal` what they cost (the purchase's average unit cost is worked out from them).
export function purchaseFigures(form) {
  const lines = (form.items || []).filter(i => i.noQty || !isBlankItem(i))
  const stocked = lines.filter(i => !isAmountOnly(i))
  const total = lines.reduce((s, i) => s + lineAmount(isAmountOnly(i) ? i : { ...i, noQty: false }), 0)
  const stockedTotal = stocked.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.cost) || 0), 0)
  const paid = parseFloat(form.amountPaid) || 0
  return { lines, stocked, total, stockedTotal, paid, balance: Math.max(0, total - paid), qty: stocked.reduce((s, i) => s + formBaseQty(i), 0) }
}

// A fresh reference for one purchase being recorded. The form keeps it until the purchase is saved, so pressing
// Save again after a lost answer replays the same purchase instead of recording a second one.
export function newPurchaseRequestKey() {
  const c = globalThis.crypto
  return 'pr-' + (c?.randomUUID ? c.randomUUID() : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 14))
}

// The lines as record_purchase takes them: each linked to the catalogue product it restocks (the one picked, else
// an exact name match), and marked apply_price only when the person may reprice and entered a retail or wholesale
// price different from the product's (the same rule as before; the database checks "Edit prices" again).
export function recordItemsFromForm(lines, inventory = [], canReprice = false) {
  const items = purchaseItemsFromForm(lines)
  return items.map((item, i) => {
    if (item.no_qty) return item
    const existing = resolveExistingProduct(inventory, lines[i])
    if (!existing) return { ...item, product_id: null }
    const applyPrice = !!canReprice && (
      (item.sell != null && item.sell !== Number(existing.price)) ||
      (item.wholesale != null && item.wholesale !== Number(existing.wholesale_price)))
    return { ...item, product_id: existing.id, ...(applyPrice ? { apply_price: true } : {}) }
  })
}

// A failure worth sending again with the same request key: the connection dropped or the server was briefly
// unavailable. A refusal (4xx: a validation or permission sentence) is final; a session that expired needs sign-in.
export function isTransientError(e) {
  const m = String(e?.message || '')
  if (m.startsWith('Session expired')) return false
  const status = m.match(/^Supabase error \((\d{3})\)/)
  if (status) return Number(status[1]) >= 500 || status[1] === '408' || status[1] === '429'
  // fetch rejects with a TypeError whose wording depends on the browser ("Failed to fetch", "Load failed",
  // "NetworkError when attempting to fetch resource"). Any other TypeError is a programming error, not a lost answer.
  return /network|fetch|load failed|timed? ?out|aborted/i.test(m)
}

const RETRY_DELAYS_MS = [700, 2000]
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// The answer of record_purchase as the screens use it (the same shape the previous path returned, plus the lines).
export function resultFromRecord(answer, { lines }) {
  const r = Array.isArray(answer) ? answer[0] : answer
  const p = r?.purchase || {}
  const lineResults = Array.isArray(r?.lines) ? r.lines : []
  const created = Number(r?.created_products) || 0
  return {
    purchaseId: p.id || '',
    total: Number(p.total_cost) || 0,
    paid: Number(p.amount_paid) || 0,
    balance: Number(p.balance) || 0,
    created,
    updated: Number(r?.updated_products) || 0,
    // Lines whose stock is not in Inventory. record_purchase is all-or-nothing, so a fresh answer never has any.
    syncFailed: lineResults.filter(l => l.status === 'missing').map(l => l.name),
    failedLines: lineResults.filter(l => l.status === 'missing').map(l => ({ lineId: l.line_id, name: l.name, qty: Number(l.qty) || 0, reason: '' })),
    costFailed: [],
    changedRows: Array.isArray(r?.products) ? r.products : [],
    debtFailed: false,
    received: lineResults.filter(l => l.status === 'received').map(l => ({
      lineId: l.line_id, productId: l.product_id, name: l.name, qty: Number(l.qty) || 0,
      batch: l.batch || null, expiry: l.expiry || null, batchId: l.batch_id || null, createdProduct: !!l.created_product,
    })),
    services: lineResults.filter(l => l.status === 'service').map(l => l.name),
    amountOnly: lineResults.filter(l => l.status === 'amount_only').map(l => l.name),
    pricesSkipped: (Array.isArray(r?.prices_skipped) ? r.prices_skipped : []).map(x => x.name),
    replayed: !!r?.replayed,
    complete: r?.complete !== false,
    atomic: true,
    newProductsAutoPriced: created > 0 && !lines.some(i => !i.productId && (Number(i.sell) > 0 || Number(i.wholesale) > 0)),
  }
}

/**
 * Records `form` ({ supplier, supplierPhone, supplyDate, dueDate, amountPaid, notes, items }) in one transaction.
 * `requestKey` (newPurchaseRequestKey) identifies the attempt: the caller keeps it until the purchase is saved.
 *
 * Throws when nothing was recorded: error.message is the sentence to show, error.uncertain is true when the
 * connection failed and the purchase may or may not have been saved (pressing Save again with the same key is safe:
 * it returns the purchase if it was). A dropped connection is retried here with the same key first.
 *
 * Returns { purchaseId, total, paid, balance, created, updated, syncFailed, costFailed, changedRows, debtFailed,
 * received, services, amountOnly, pricesSkipped, replayed, complete, atomic,
 * phone ('saved' | 'kept' | 'unavailable' | 'failed' | null), newProductsAutoPriced }.
 */
export async function recordPurchase({ businessId, form, inventory = [], canReprice = false, requestKey = null, repos = DEFAULT_REPOS, retryDelays = RETRY_DELAYS_MS }) {
  const { purchaseRepository: purchases } = repos
  const { lines, total } = purchaseFigures(form)
  if (!lines.length) throw new Error('A purchase needs at least one item.')
  const supplier = String(form.supplier || '').trim()
  const key = requestKey || newPurchaseRequestKey()
  const payload = {
    requestKey: key,
    supplier,
    supplyDate: form.supplyDate || todayDate(),
    dueDate: form.dueDate || null,
    notes: form.notes || '',
    amountPaid: parseFloat(form.amountPaid) || 0,
    items: recordItemsFromForm(lines, inventory, canReprice),
  }

  if (typeof purchases.record !== 'function') {
    // A repository without the one-transaction operation (an adapter that predates it).
    return recordPurchaseLegacy({ businessId, form, inventory, canReprice, repos })
  }

  let answer = null
  for (let attempt = 0; ; attempt++) {
    try {
      answer = await purchases.record(businessId, payload)
      break
    } catch (e) {
      if (isMissingObject(e)) {
        // The database does not have record_purchase yet: the previous, browser-assembled path.
        console.warn('[purchases] record_purchase is not installed; recording the previous way')
        return recordPurchaseLegacy({ businessId, form, inventory, canReprice, repos })
      }
      if (isTransientError(e) && attempt < retryDelays.length) {
        console.warn('[purchases] record_purchase did not answer; sending the same request again', { attempt: attempt + 1, message: e?.message })
        await wait(retryDelays[attempt])
        continue
      }
      console.error('[purchases] record_purchase failed:', e?.message)
      const transient = isTransientError(e)
      const err = new Error(transient
        ? 'Could not reach CareHub to record this purchase. Check your connection and press Save again: the same purchase will not be recorded twice.'
        : refusalMessage(e, 'The purchase could not be recorded. Nothing was saved; please try again.'))
      err.uncertain = transient
      err.cause = e
      throw err
    }
  }
  const result = resultFromRecord(answer, { lines })
  if (!result.purchaseId) throw new Error('The purchase could not be recorded. Nothing was saved; please try again.')
  if (Math.abs(result.total - total) > 0.01) console.warn('[purchases] the recorded total differs from the form', { form: total, recorded: result.total })
  console.info('[purchases] recorded', { purchaseId: result.purchaseId, lines: lines.length, received: result.received.length, created: result.created, replayed: result.replayed })
  result.phone = await saveSupplierPhone(purchases, businessId, supplier, form.supplierPhone)
  return result
}

// What the person is told after a purchase is recorded, besides the lines received (one sentence each).
export function purchaseResultNotes(r) {
  const notes = []
  if (r.created > 0) {
    notes.push(r.created + ' new product' + (r.created === 1 ? '' : 's') + ' added to Inventory' +
      (r.newProductsAutoPriced ? ', priced at a ' + NEW_PRODUCT_MARKUP_PCT + '% markup on cost (adjust in Inventory anytime).' : '.'))
  }
  if (r.services?.length) notes.push('Services carry no stock: ' + r.services.join(', ') + '.')
  if (r.amountOnly?.length) notes.push('Recorded as an amount only, with no stock added: ' + r.amountOnly.join(', ') + '. Add the quantity with Edit.')
  if (r.pricesSkipped?.length) notes.push('Selling price not changed for ' + r.pricesSkipped.join(', ') + ': your role cannot change prices.')
  if (r.costFailed?.length) notes.push('Stock added, but the new cost was not saved for: ' + r.costFailed.join(', ') + '. Correct it with Edit.')
  if (r.balance > 0) notes.push(r.debtFailed ? 'The ' + fmt(r.balance) + ' balance could not be added to Debts: add it there.' : 'Debt of ' + fmt(r.balance) + ' added to Debts.')
  if (r.phone === 'kept') notes.push('A different phone is already on file for this supplier, so it was kept: change it in Supplier summary.')
  if (r.phone === 'failed' || r.phone === 'unavailable') notes.push("The supplier's phone could not be saved: add it in Supplier summary.")
  return notes
}

// The supplier's phone (optional) is kept on the supplier's record (suppliers, Supplier summary), never on the
// purchase. A failure is reported, not thrown: the purchase is already recorded.
async function saveSupplierPhone(purchases, businessId, supplier, rawPhone) {
  const supplierPhone = String(rawPhone || '').trim()
  if (!supplierPhone || !purchases.saveSupplierPhone) return null
  try {
    return await purchases.saveSupplierPhone(businessId, supplier, supplierPhone)
  } catch (e) {
    console.error('[purchases] the supplier phone could not be saved:', supplier, e?.message)
    return 'failed'
  }
}

/**
 * The previous path, for a database without record_purchase (carehub_20270410 not applied): the purchase record
 * first, then products, stock and debt as separate requests. Stock and debt problems are reported, not thrown, so a
 * caller never records the same purchase twice; `complete` is false when a line did not reach Inventory.
 */
export async function recordPurchaseLegacy({ businessId, form, inventory = [], canReprice = false, repos = DEFAULT_REPOS }) {
  const { purchaseRepository: purchases, productRepository: products, debtRepository: debts } = repos
  const { lines, stocked, total, stockedTotal, paid, balance, qty } = purchaseFigures(form)
  if (!lines.length) throw new Error('A purchase needs at least one item.')
  const productNames = lines.map(i => String(i.name).trim())
  const supplier = String(form.supplier || '').trim()
  const supplyDate = form.supplyDate || todayDate()
  const { expiry, batch } = purchaseExpirySummary(lines)

  const purchase = await purchases.create(businessId, {
    supplier_name: supplier,
    product_name: productNames.join(', '),
    quantity: qty,
    cost_price: qty > 0 ? stockedTotal / qty : 0,
    total_cost: total,
    amount_paid: paid,
    balance,
    supply_date: supplyDate,
    due_date: form.dueDate || '',
    status: paid >= total ? 'paid' : 'pending',
    notes: form.notes || '',
    expiry,
    batch,
    // Each line's quantity and price, for the invoice view.
    items: purchaseItemsFromForm(lines),
  })
  const purchaseId = (Array.isArray(purchase) ? purchase[0] : purchase)?.id || ''

  // INVENTORY SYNC, through the stock ledger. Lines are grouped by product so a
  // new product is created once and its cost and price written once; then
  // every line is received on its own through receive_stock (one ledger
  // movement and batch per line), keyed by purchase + line so a retried
  // request can never add the stock twice.
  let created = 0
  let updated = 0
  const syncFailed = []
  const failedLines = []
  const received = []
  const changedRows = []
  // Products whose cost could not be set from this purchase (their stock was still received).
  const costFailed = []
  const keyBase = purchaseId || ('unsaved-' + Date.now().toString(36))
  // Only lines with a quantity reach Inventory: an amount-only line has no units to receive.
  for (const group of groupLinesByProduct(stocked, l => resolveExistingProduct(inventory, l))) {
    const { existing, name, cost, sell, wholesale, cat, barcode, lines: groupLines } = group
    // A barcode entered on the line is saved onto a product that has none,
    // unless another product already uses it (validation blocks that).
    const owner = barcode ? findProductByBarcode(inventory, barcode) : null
    const newBarcode = barcode && !owner ? barcode : null
    let row = null
    try {
      if (existing) {
        // A changed selling price is an explicit repricing intent, honoured
        // only for roles allowed to edit prices (the same rule as Inventory).
        // Retail and wholesale prices are each optional: only a price entered on the line can change the product's.
        const updates = {}
        if (canReprice && sell && sell !== Number(existing.price)) updates.price = sell
        if (canReprice && wholesale && wholesale !== Number(existing.wholesale_price)) updates.wholesale_price = wholesale
        if (newBarcode && !String(existing.barcode || '').trim()) updates.barcode = newBarcode
        row = Object.keys(updates).length
          ? ((await products.update(existing.id, businessId, updates)) || { id: existing.id, ...updates })
          : { ...existing }
        // The new unit cost becomes the product's cost through the purchase just recorded
        // (set_product_cost_from_purchase, carehub_20270224): the database refuses direct cost writes from staff
        // without "Edit prices", and this path checks the purchase has that line. Before that migration, the direct
        // write is used as before. The person recording typed this cost, so their list shows it.
        try {
          if (!purchaseId) throw new Error('the purchase has no id')
          try {
            await products.setCostFromPurchase(purchaseId, existing.id, cost)
          } catch (e) {
            if (!isMissingObject(e)) throw e
            await products.update(existing.id, businessId, { cost_price: cost })
          }
          row = { ...row, cost_price: cost }
        } catch (e) {
          costFailed.push(name)
          console.error('[purchases] cost not set for:', name, e?.message)
        }
        updated++
      } else {
        // Created empty, then received like any other line, so the units are
        // journalled as this purchase rather than as opening stock. A new
        // product is priced at what was entered: retail, wholesale or both.
        // Only when neither was entered does it get the automatic retail
        // markup, so it is sellable at once (as before).
        const createdRow = await products.create(businessId, {
          name,
          category: cat,
          price: sell || (wholesale ? 0 : Math.ceil(priceForMarkup(cost, NEW_PRODUCT_MARKUP_PCT))),
          wholesale_price: wholesale || null,
          cost_price: cost,
          stock: 0,
          reorder_level: DEFAULT_REORDER_LEVEL,
          list_on_carefind: true,
          ...(newBarcode ? { barcode: newBarcode } : {}),
        })
        row = Array.isArray(createdRow) ? createdRow[0] : createdRow
        if (!row?.id) throw new Error('the product could not be created')
        created++
      }
    } catch (e) {
      syncFailed.push(name)
      for (const line of groupLines) failedLines.push({ lineId: line.id, name, qty: line.qty, reason: e?.message || 'the product could not be saved' })
      console.error('[purchases] inventory sync failed for:', name, e?.message)
      continue
    }
    let stock = null
    for (const line of groupLines) {
      try {
        const result = await products.receiveStock(businessId, row.id, line.qty, {
          movementType: 'purchase_receipt',
          idempotencyKey: 'purchase:' + keyBase + ':' + line.id,
          sourceType: 'purchase',
          sourceId: purchaseId || null,
          sourceLineId: line.id,
          reason: 'Purchase from ' + supplier,
          batchNumber: line.batch,
          expiryDate: line.expiry,
          dateReceived: supplyDate,
          supplier,
        })
        if (result?.stock != null) stock = result.stock
        received.push({ lineId: line.id, productId: row.id, name, qty: line.qty, batch: line.batch, expiry: line.expiry, batchId: result?.batch_id || null, createdProduct: !existing })
      } catch (e) {
        syncFailed.push(name + (e?.code ? ' (' + e.message + ')' : ''))
        failedLines.push({ lineId: line.id, name, qty: line.qty, reason: e?.message || 'the stock could not be added' })
        console.error('[purchases] stock receipt failed for:', name, e?.message)
      }
    }
    // A line's expiry reaches the product in the database (carehub_20270412's receipt trigger: the batch's date, or
    // the earlier date while older stock remains). The product's expiry is read back so Inventory shows it at once.
    let expiry = {}
    if (groupLines.some(l => l.expiry) && typeof products.getById === 'function') {
      try {
        const fresh = await products.getById(row.id, businessId)
        if (fresh && 'expiry_date' in fresh) expiry = { expiry_date: fresh.expiry_date }
      } catch (e) {
        console.warn('[purchases] could not read back the expiry of', name, e?.message)
      }
    }
    changedRows.push({ ...row, ...(stock != null ? { stock } : {}), ...expiry })
  }

  // A balance raises a "We owe" debt. The purchase already exists, so a failure
  // here is reported (the debt can be added in Debts) rather than thrown.
  let debtFailed = false
  if (balance > 0) {
    try {
      const debt = await debts.recordUnderpayment({
        businessId,
        direction: 'we_owe',
        partyName: supplier,
        amount: total,
        amountPaid: paid,
        dueDate: form.dueDate || '',
        description: 'Purchase: ' + (productNames[0] || 'Stock') + (productNames.length > 1 ? ' +' + (productNames.length - 1) + ' more' : '') + ': Due: ' + (form.dueDate || 'Not set'),
        source: 'purchase',
        sourceRef: purchaseId,
      })
      if (debt?.failed) throw new Error(debt.message)
    } catch (e) {
      debtFailed = true
      console.error('[purchases] debt for the balance could not be recorded:', purchaseId, e?.message)
    }
  }

  const phone = await saveSupplierPhone(purchases, businessId, supplier, form.supplierPhone)

  return {
    purchaseId, total, paid, balance, created, updated, syncFailed, failedLines, costFailed, changedRows, debtFailed, phone,
    received, services: [], amountOnly: [], pricesSkipped: [], replayed: false, complete: syncFailed.length === 0, atomic: false,
    newProductsAutoPriced: created > 0 && !lines.some(i => !i.productId && (Number(i.sell) > 0 || Number(i.wholesale) > 0)),
  }
}
