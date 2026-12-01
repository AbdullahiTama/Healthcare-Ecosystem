// Recording one purchase: the purchase record, inventory replenishment through
// the stock ledger, and the "we owe" debt raised by any shortfall.
//
// Used by the Record Purchase form and by the bulk upload (purchaseImport.js),
// so a purchase from a spreadsheet is recorded exactly like one typed in.
// Validation belongs to the caller (formLineProblems, buildImportPlan): this
// service assumes the form's started lines are saveable.
//
// Each aggregate is owned by its module's repository (purchases, products,
// debts); they are passed in so tests can bind in-memory adapters.

import { purchaseRepository } from './repositories'
import { productRepository } from '../inventory/repositories'
import { debtRepository } from '../debts/repositories'
import { todayDate } from '../../lib/utils'
import { findByProductName } from '../../lib/productMatches'
import { priceForMarkup } from '../../lib/pricingMath'
import { purchaseExpirySummary } from './expirySummary'
import { isBlankItem, findProductByBarcode, groupLinesByProduct, lineAmount } from './lineItems'
import { purchaseItemsFromForm, isAmountOnly } from './purchaseInvoice'
import { DEFAULT_REORDER_LEVEL } from '../../lib/reorderLevel'
import { isMissingObject } from '../../lib/dbErrors'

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
  return { lines, stocked, total, stockedTotal, paid, balance: Math.max(0, total - paid), qty: stocked.reduce((s, i) => s + Number(i.qty), 0) }
}

/**
 * Records `form` ({ supplier, supplierPhone, supplyDate, dueDate, amountPaid, notes, items }).
 * Throws only when the purchase record itself could not be saved (nothing was
 * recorded). After that, stock and debt problems are reported, not thrown, so a
 * caller never retries a purchase that already exists.
 *
 * Returns { purchaseId, total, paid, balance, created, updated, syncFailed,
 * changedRows, debtFailed, phone ('saved' | 'kept' | 'unavailable' | 'failed' | null), newProductsAutoPriced }.
 */
export async function recordPurchase({ businessId, form, inventory = [], canReprice = false, repos = DEFAULT_REPOS }) {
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
      } catch (e) {
        syncFailed.push(name + (e?.code ? ' (' + e.message + ')' : ''))
        console.error('[purchases] stock receipt failed for:', name, e?.message)
      }
    }
    changedRows.push({ ...row, ...(stock != null ? { stock } : {}) })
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

  // The supplier's phone (optional) is kept on the supplier's record (suppliers, Supplier summary), never on the
  // purchase. A failure is reported, not thrown: the purchase is already recorded.
  let phone = null
  const supplierPhone = String(form.supplierPhone || '').trim()
  if (supplierPhone && purchases.saveSupplierPhone) {
    try {
      phone = await purchases.saveSupplierPhone(businessId, supplier, supplierPhone)
    } catch (e) {
      phone = 'failed'
      console.error('[purchases] the supplier phone could not be saved:', supplier, e?.message)
    }
  }

  return {
    purchaseId, total, paid, balance, created, updated, syncFailed, costFailed, changedRows, debtFailed, phone,
    newProductsAutoPriced: created > 0 && !lines.some(i => !i.productId && (Number(i.sell) > 0 || Number(i.wholesale) > 0)),
  }
}
