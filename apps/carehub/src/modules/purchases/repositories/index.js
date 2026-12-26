import { sbFetch } from '../../../services/supabase'
import { pagedQuery } from '../../../lib/pagedQuery'
import { isMissingColumn, isMissingObject } from '../../../lib/dbErrors'
import { translateBulkDeleteError, groupDeletions } from '../../../lib/bulkDelete'

// The analytics filters every history/summary function takes, as RPC
// arguments. `from`/`to` are inclusive 'YYYY-MM-DD' supply dates; a supplier is
// its key (case and surrounding spaces ignored); a product is matched by id OR
// name, so lines saved before products were recorded on them still count.
function filterArgs(businessId, { from = null, to = null, search = '', supplierKey = '', productKey = '', productId = null } = {}) {
  return {
    p_business_id: businessId,
    p_from: from || null,
    p_to: to || null,
    p_search: String(search || '').trim() || null,
    p_supplier_key: String(supplierKey || '').trim() || null,
    p_product_key: String(productKey || '').trim() || null,
    p_product_id: productId || null,
  }
}

// bulk_edit_purchases refuses with "CODE: sentence"; the sentence is shown (code kept). A missing function (the
// update is not installed yet) gets code EDIT_UNAVAILABLE.
function translateBulkEditError(error) {
  const msg = String(error?.message || '')
  if (/PGRST20[25]|Could not find the function/i.test(msg)) {
    return Object.assign(new Error('Bulk edit needs the latest CareHub update, which is not installed yet.'), { code: 'EDIT_UNAVAILABLE' })
  }
  const m = msg.match(/\b(EDIT_[A-Z_]+): (.+)$/)
  if (!m) return error
  const text = m[2].trim()
  return Object.assign(new Error(text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? '' : '.')), { code: m[1] })
}

// ── Purchase repository ───────────────────────────────────────────────────────
// A deep module over the `purchases` table. The interface is small
// (getAll/create/update/getPage/getTotals); the implementation owns the
// PostgREST query shape and tenant scoping — every read and write is filtered
// by business_id so one organisation can never touch another's rows.
//
// Its only outside dependency is `request`, a function with sbFetch's shape:
// (path, options) => Promise<rows>. Production binds the real PostgREST-backed
// sbFetch (the default); tests bind an in-memory adapter. That injected
// transport is the seam — one interface, two adapters.
//
// Note this aggregate covers the purchase *record* only. Recording a purchase
// also replenishes inventory and may raise a debt; those belong to the product
// and debt aggregates, and Purchases.jsx composes the three rather than this
// repository reaching across into tables it does not own.
export function createPurchaseRepository(request = sbFetch) {
  return {
    // Paged past the server's 1000-row cap. `from`/`to` (ISO, optional)
    // restrict to purchases created in [from, to).
    async getAll(businessId, { from, to } = {}) {
      let q = `purchases?business_id=eq.${businessId}`
      if (from) q += `&created_at=gte.${from}`
      if (to) q += `&created_at=lt.${to}`
      return pagedQuery(request, `${q}&order=created_at.desc,id.asc&select=*`)
    },

    // Paginated purchase list — use for table display. `from`/`to` are an
    // inclusive supply-date range and `supplierKey` one supplier
    // (carehub_20261229); `month`/`year` are the older created-date filters.
    // `paymentStatus` ('paid' | 'partial' | 'unpaid', carehub_20270412) and `paidFrom` / `paidTo` (an inclusive range of
    // payment dates, carehub_20270420) are sent only when set, so a database without either migration still answers
    // every other call.
    async getPage(businessId, { search = '', month = '', year = '', from = '', to = '', supplierKey = '', paymentStatus = '', paidFrom = '', paidTo = '', offset = 0, limit = 50 } = {}) {
      const params = [`p_business_id=${businessId}`, `p_offset=${offset}`, `p_limit=${limit}`]
      if (search) params.push(`p_search=${encodeURIComponent(search)}`)
      if (month) params.push(`p_month=${month}`)
      if (year) params.push(`p_year=${year}`)
      if (from) params.push(`p_from=${from}`)
      if (to) params.push(`p_to=${to}`)
      if (supplierKey) params.push(`p_supplier_key=${encodeURIComponent(supplierKey)}`)
      if (paymentStatus) params.push(`p_payment_status=${encodeURIComponent(paymentStatus)}`)
      if (paidFrom) params.push(`p_paid_from=${paidFrom}`)
      if (paidTo) params.push(`p_paid_to=${paidTo}`)
      return request(`rpc/get_purchases_page?${params.join('&')}`)
    },

    // The purchase's lines as the edit screen needs them: each with its stable
    // id, the product it stocked, what it added to stock, the lowest quantity
    // it can be set to, and whether it is locked (get_purchase_for_edit).
    async getForEdit(purchaseId) {
      return request('rpc/get_purchase_for_edit', { method: 'POST', body: JSON.stringify({ p_purchase_id: purchaseId }) })
    },

    // Edits a purchase in one transaction (edit_purchase): the server checks
    // the "Edit purchases" permission, recomputes every total, moves stock by
    // the difference per line through the stock ledger, and keeps the debt,
    // the payment history and the audit log in step. Returns
    // { purchase, unchanged, products, stock_changes, created_products }.
    // `amountPaid` is null unless the user changed it (the server then keeps
    // the current figure, payments recorded meanwhile included).
    // `expectedEditCount` / `expectedAmountPaid` are what the screen loaded: if
    // either moved since, the server refuses instead of overwriting.
    // `applyPrices`: some line is marked apply_price (its product's selling prices change; carehub_20270223). Sent only
    // then, so a database without that migration refuses the edit (function not found) instead of saving it without
    // the prices.
    async edit(purchaseId, { supplier, supplyDate, dueDate = null, notes = '', items, amountPaid = null, reason, staffName = null, expectedEditCount = null, expectedAmountPaid = null, applyPrices = false }) {
      return request('rpc/edit_purchase', {
        method: 'POST',
        body: JSON.stringify({
          p_purchase_id: purchaseId,
          p_supplier_name: supplier,
          p_supply_date: supplyDate,
          p_due_date: dueDate || null,
          p_notes: notes || '',
          p_items: items,
          p_amount_paid: amountPaid,
          p_reason: reason,
          p_staff_name: staffName || null,
          p_expected_edit_count: expectedEditCount,
          p_expected_amount_paid: expectedAmountPaid,
          ...(applyPrices ? { p_apply_prices: true } : {}),
        }),
      })
    },

    // Records a purchase and receives every line into Inventory in ONE transaction (record_purchase,
    // carehub_20270410): products found or created, cost and (with "Edit prices") selling prices, batches, stock
    // ledger, the "we owe" debt and the audit row. Nothing is saved if any line is refused. `requestKey` identifies
    // this attempt: sending it again (a lost answer, a second tap) returns the purchase it already recorded
    // ({ replayed: true }) instead of recording it twice. Returns
    // { purchase, replayed, complete, lines, products, created_products, prices, prices_skipped, debt_id }.
    async record(businessId, { requestKey, supplier, supplyDate, dueDate = null, notes = '', amountPaid = 0, items }) {
      return request('rpc/record_purchase', {
        method: 'POST',
        body: JSON.stringify({
          p_business_id: businessId,
          p_request_key: requestKey,
          p_supplier_name: supplier,
          p_supply_date: supplyDate,
          p_due_date: dueDate || null,
          p_notes: notes || '',
          p_amount_paid: amountPaid,
          p_items: items,
        }),
      })
    },

    // ── Purchases saved before the goods arrive (purchase_orders, carehub_20270419) ──────────────────────────────
    // Saves a purchase WITHOUT receiving it: nothing reaches stock, spend or the supplier's balance until it is received.
    // A new one is idempotent on `requestKey`; a change sends `orderId` and the `expectedVersion` it was read at, and is
    // refused (40001) when someone changed it meanwhile. Returns the order with per-line ordered / received / outstanding.
    async saveOrder(businessId, { orderId = null, requestKey = null, supplier, expectedDate = null, dueDate = null, notes = '', items, expectedVersion = null }) {
      return request('rpc/save_purchase_order', {
        method: 'POST',
        body: JSON.stringify({
          p_business_id: businessId,
          p_order_id: orderId,
          p_request_key: requestKey,
          p_supplier_name: supplier,
          p_expected_date: expectedDate || null,
          p_due_date: dueDate || null,
          p_notes: notes || '',
          p_items: items,
          p_expected_version: expectedVersion,
        }),
      })
    },

    // Receives an order: everything outstanding (`lines` null) or [{ line_id, qty, batch?, expiry? }], through
    // record_purchase in one transaction. The same `requestKey` again returns the receipt already recorded.
    // Returns { order, receipt, replayed }.
    async receiveOrder(orderId, { requestKey, supplyDate = null, amountPaid = 0, lines = null }) {
      return request('rpc/receive_purchase_order', {
        method: 'POST',
        body: JSON.stringify({ p_order_id: orderId, p_request_key: requestKey, p_supply_date: supplyDate || null, p_amount_paid: amountPaid || 0, p_lines: lines }),
      })
    },

    // The rest of an order is no longer expected (reason 3–300 characters). What was received stays.
    async cancelOrder(orderId, reason) {
      return request('rpc/cancel_purchase_order', { method: 'POST', body: JSON.stringify({ p_order_id: orderId, p_reason: reason }) })
    },

    // A business's orders: 'open' (draft or partly received), 'all', or one status. Newest first, up to 200.
    async getOrders(businessId, status = 'open') {
      const r = await request('rpc/get_purchase_orders', { method: 'POST', body: JSON.stringify({ p_business_id: businessId, p_status: status }) })
      return Array.isArray(r) ? r : []
    },

    // Per line, whether the purchase's stock is in Inventory (get_purchase_inventory_sync): received, missing,
    // service, amount_only, dismissed or legacy, plus whether the caller may retry.
    async getInventorySync(purchaseId) {
      return request('rpc/get_purchase_inventory_sync', { method: 'POST', body: JSON.stringify({ p_purchase_id: purchaseId }) })
    },

    // Purchases of the business with lines whose stock never reached Inventory (recorded before the atomic
    // record_purchase), newest first: [{ purchase_id, supplier_name, supply_date, missing, lines, can_retry }].
    async getPendingInventorySync(businessId, { limit = 20 } = {}) {
      return request('rpc/list_purchases_needing_inventory_sync', { method: 'POST', body: JSON.stringify({ p_business_id: businessId, p_limit: limit }) })
    },

    // Retry Inventory Sync: receives the purchase's missing lines (all, or `lineIds`) with their original keys, so a
    // line already received is never received again. Each line succeeds or fails on its own:
    // { received: [...], failed: [{ line_id, name, reason }], lines, complete, products }.
    async retryInventorySync(purchaseId, { lineIds = null } = {}) {
      return request('rpc/sync_purchase_inventory', {
        method: 'POST',
        body: JSON.stringify({ p_purchase_id: purchaseId, p_line_ids: lineIds && lineIds.length ? lineIds : null }),
      })
    },

    // "This stock was already added by hand": the lines stop being offered for retry (kept on record, with the reason).
    async dismissInventorySync(purchaseId, { lineIds, reason }) {
      return request('rpc/dismiss_purchase_inventory_sync', {
        method: 'POST',
        body: JSON.stringify({ p_purchase_id: purchaseId, p_line_ids: lineIds, p_reason: reason }),
      })
    },

    // Who changed the purchase, when and why (audit_log, newest first).
    async getEditHistory(purchaseId, businessId) {
      return request(`audit_log?branch_id=eq.${businessId}&target_id=eq.${purchaseId}&action=eq.purchase.edited&order=created_at.desc&select=id,created_at,actor_type,metadata`)
    },

    // ── Purchase history and analytics (carehub_20261229) ────────────────────
    // Every purchase line across products and suppliers, newest first.
    async getHistory(businessId, filters = {}, { offset = 0, limit = 50 } = {}) {
      return request('rpc/get_purchase_history', {
        method: 'POST',
        body: JSON.stringify({ ...filterArgs(businessId, filters), p_offset: offset, p_limit: limit }),
      })
    },

    // One row of totals for the selection (spend, paid, outstanding, counts,
    // first/last purchase, payments made in the period).
    async getSummary(businessId, filters = {}) {
      const rows = await request('rpc/get_purchase_summary', { method: 'POST', body: JSON.stringify(filterArgs(businessId, filters)) })
      return (Array.isArray(rows) ? rows[0] : rows) || null
    },

    // Spending per supplier for the selection, biggest first.
    async getSupplierStats(businessId, filters = {}) {
      const { p_supplier_key: _ignored, ...args } = filterArgs(businessId, filters)
      return request('rpc/get_purchase_supplier_stats', { method: 'POST', body: JSON.stringify(args) })
    },

    // Per product: times bought, units, spend, average/lowest/highest cost,
    // last purchase and the price before it. `total_count` on each row.
    async getProductStats(businessId, filters = {}, { sort = 'spend', offset = 0, limit = 50 } = {}) {
      return request('rpc/get_purchase_product_stats', {
        method: 'POST',
        body: JSON.stringify({ ...filterArgs(businessId, filters), p_sort: sort, p_offset: offset, p_limit: limit }),
      })
    },

    // The figures above the Purchases list, for exactly the purchases the list shows: the same supply-date range,
    // supplier, search and payment status as getPage (carehub_20270131, 20270412). With no filters, all purchases. Returns
    // [{ purchase_count, total_amount, total_paid, total_owed }].
    // With carehub_20270420 also { paid_count, partial_count, unpaid_count, period_paid }, total_paid and total_owed from
    // the payments themselves, and the same paidFrom / paidTo as getPage.
    async getTotals(businessId, { from = '', to = '', supplierKey = '', search = '', paymentStatus = '', paidFrom = '', paidTo = '' } = {}) {
      const params = [`p_business_id=${businessId}`]
      if (from) params.push(`p_from=${from}`)
      if (to) params.push(`p_to=${to}`)
      if (supplierKey) params.push(`p_supplier_key=${encodeURIComponent(supplierKey)}`)
      if (search) params.push(`p_search=${encodeURIComponent(search)}`)
      if (paymentStatus) params.push(`p_payment_status=${encodeURIComponent(paymentStatus)}`)
      if (paidFrom) params.push(`p_paid_from=${paidFrom}`)
      if (paidTo) params.push(`p_paid_to=${paidTo}`)
      return request(`rpc/get_purchase_totals?${params.join('&')}`)
    },

    // Records a payment to the supplier against a purchase (full or part). The
    // database locks the purchase, refuses zero, negative, more-than-the-balance
    // or future-dated payments, updates amount_paid / balance / status
    // ('partial' | 'paid') and the linked debt, and writes a history row, in
    // one transaction (record_purchase_payment).
    // `reference` (transfer / cheque number) and `requestKey` need carehub_20270420: the same key again returns the
    // payment already recorded ({ replayed: true }) instead of a second one. A database without them answers "function
    // not found" for the longer call; the payment is then sent the previous way (without reference or key).
    async recordPayment(purchaseId, { amount, method = 'Transfer', paidOn = null, note = null, staffName = null, reference = null, requestKey = null }) {
      const base = { p_purchase_id: purchaseId, p_amount: amount, p_method: method, p_paid_on: paidOn || null, p_note: note, p_staff_name: staffName }
      const extra = { ...(reference ? { p_reference: reference } : {}), ...(requestKey ? { p_request_key: requestKey } : {}) }
      try {
        return await request('rpc/record_purchase_payment', { method: 'POST', body: JSON.stringify({ ...base, ...extra }) })
      } catch (e) {
        if (!Object.keys(extra).length || !isMissingObject(e)) throw e
        console.warn('[purchases] payment reference not deployed yet; recording without it')
        return request('rpc/record_purchase_payment', { method: 'POST', body: JSON.stringify(base) })
      }
    },

    // Marks a payment reversed or failed (a bounced cheque, a transfer that did not arrive) without overwriting it: a
    // reversal row is added, the purchase and its debt owe the amount again (reverse_purchase_payment,
    // carehub_20270420; Owner or Edit purchases). A supplier-account payment is reversed as a whole.
    async reversePayment(paymentId, { reason, outcome = 'reversed', requestKey = null, staffName = null }) {
      return request('rpc/reverse_purchase_payment', {
        method: 'POST',
        body: JSON.stringify({ p_payment_id: paymentId, p_reason: reason, p_outcome: outcome, p_request_key: requestKey, p_staff_name: staffName }),
      })
    },

    // Payments by the date the money moved (get_purchase_payment_activity, carehub_20270420): an inclusive range of
    // business dates, newest first, paged. → { available, rows, total, summary }; available: false before the migration.
    async getPaymentActivity(businessId, { from = null, to = null, supplierKey = null, method = null, search = null, limit = 50, offset = 0 } = {}) {
      try {
        const r = await request('rpc/get_purchase_payment_activity', {
          method: 'POST',
          body: JSON.stringify({ p_business_id: businessId, p_from: from || null, p_to: to || null, p_supplier_key: supplierKey || null,
            p_method: method || null, p_search: search || null, p_limit: limit, p_offset: offset }),
        })
        return { available: true, rows: r?.rows || [], total: Number(r?.total) || 0, summary: r?.summary || {} }
      } catch (e) {
        if (isMissingObject(e)) return { available: false, rows: [], total: 0, summary: {} }
        throw e
      }
    },

    // Payment history, newest first: for one purchase, or for every purchase
    // from one supplier (supplierKey = lower-cased, trimmed supplier name).
    async getPayments(businessId, { purchaseId, supplierKey } = {}) {
      let q = `purchase_payments?business_id=eq.${businessId}`
      if (purchaseId) q += `&purchase_id=eq.${purchaseId}`
      if (supplierKey) q += `&supplier_key=eq.${encodeURIComponent(supplierKey)}`
      return pagedQuery(request, `${q}&order=created_at.desc,id.asc&select=*`)
    },

    // Totals per supplier (get_supplier_balances): bought, paid, outstanding.
    async getSupplierBalances(businessId) {
      return request(`rpc/get_supplier_balances?p_business_id=${businessId}`)
    },

    // Supplier accounts (get_supplier_accounts, carehub_20270117): per supplier, its purchases plus its supply records
    // (hand-recorded or imported "we owe" debts without products), with supplied, paid and outstanding totals and a
    // count of items whose figures do not add up. Before the migration is applied, the purchase-only totals
    // (get_supplier_balances) in the same shape, with `available: false` (account payments and supply records are
    // then not offered). Returns { available, rows }.
    async getSupplierAccounts(businessId) {
      try {
        const rows = await request('rpc/get_supplier_accounts', { method: 'POST', body: JSON.stringify({ p_business_id: businessId }) })
        return { available: true, rows: rows || [] }
      } catch (e) {
        if (!isMissingObject(e)) throw e
        const rows = await request(`rpc/get_supplier_balances?p_business_id=${businessId}`)
        return {
          available: false,
          rows: (rows || []).map((r) => ({
            supplier_key: r.supplier_key, supplier_name: r.supplier_name, purchase_count: r.purchase_count, supply_count: 0,
            supplied_total: r.total_cost, paid_total: r.amount_paid, balance: r.balance, open_count: r.open_count, mismatch_count: 0,
            last_supply_at: r.last_purchase_at,
          })),
        }
      }
    },

    // ── Supplier list (table `suppliers`, carehub_20270119_supplier_directory) ──────────────────────────────────
    // Contact details per supplier, keyed like purchases (supplier_key = lower(btrim(name))). Before the migration is
    // applied the table is missing: { available: false, rows: [] }, and the screen offers no supplier-list import.
    async getSuppliers(businessId) {
      try {
        const rows = await pagedQuery(request, `suppliers?business_id=eq.${businessId}&order=name.asc,id.asc&select=id,name,supplier_key,contact_person,phone,email,address,notes,created_at,updated_at`)
        return { available: true, rows }
      } catch (e) {
        if (isMissingObject(e)) return { available: false, rows: [] }
        throw e
      }
    },

    // Adds suppliers; a name the business already has (any capitals or spacing) is skipped by the unique key, never
    // overwritten, so an import running alongside another add cannot duplicate one. In batches; a failed batch is
    // reported and the rest continue. Returns { added: [names], skipped: n, failed: [{ names, message }] }.
    async createSuppliers(businessId, records, batchSize = 200) {
      const added = []
      const failed = []
      let skipped = 0
      for (let i = 0; i < records.length; i += batchSize) {
        const batch = records.slice(i, i + batchSize).map((r) => ({ ...r, business_id: businessId }))
        try {
          const rows = await request('suppliers?on_conflict=business_id,supplier_key', {
            method: 'POST', body: JSON.stringify(batch), prefer: 'resolution=ignore-duplicates,return=representation',
          })
          const n = Array.isArray(rows) ? rows.length : 0
          added.push(...(rows || []).map((r) => r.name))
          skipped += batch.length - n
        } catch (e) {
          failed.push({ names: batch.map((r) => r.name), message: e?.message || 'Could not save' })
        }
      }
      return { added, skipped, failed }
    },

    // Saves changes to one supplier record (tenant-scoped). The database keeps the name's key fixed.
    // A phone given in Record Purchase or the purchase upload, put on the supplier's record (created for a supplier
    // that has none). A different phone already on file is never overwritten here (it is edited in Supplier summary).
    // Returns 'saved', 'kept' (a different phone is on file) or 'unavailable' (no suppliers table yet); null when
    // there is nothing to save.
    async saveSupplierPhone(businessId, supplierName, phone) {
      const name = String(supplierName || '').trim().replace(/\s+/g, ' ')
      const value = String(phone || '').trim()
      if (!name || !value) return null
      try {
        const rows = await request(`suppliers?business_id=eq.${businessId}&supplier_key=eq.${encodeURIComponent(name.toLowerCase())}&select=id,phone`)
        const row = Array.isArray(rows) ? rows[0] : null
        if (!row) {
          await request('suppliers?on_conflict=business_id,supplier_key', {
            method: 'POST', body: JSON.stringify([{ business_id: businessId, name, phone: value }]), prefer: 'resolution=ignore-duplicates,return=minimal',
          })
          return 'saved'
        }
        const onFile = String(row.phone || '').trim()
        if (!onFile) {
          await request(`suppliers?id=eq.${row.id}&business_id=eq.${businessId}`, { method: 'PATCH', body: JSON.stringify({ phone: value }), prefer: 'return=minimal' })
          return 'saved'
        }
        return onFile.replace(/\D/g, '') === value.replace(/\D/g, '') ? 'saved' : 'kept'
      } catch (e) {
        if (isMissingObject(e)) return 'unavailable'
        throw e
      }
    },

    async updateSupplier(businessId, id, changes) {
      const rows = await request(`suppliers?id=eq.${id}&business_id=eq.${businessId}`, {
        method: 'PATCH', body: JSON.stringify(changes), prefer: 'return=representation',
      })
      if (Array.isArray(rows) && rows.length === 0) throw new Error('This supplier could not be found. It may belong to another location.')
      return Array.isArray(rows) ? rows[0] : rows
    },

    // One supplier's supplies (purchases and supply records) and every payment to it (get_supplier_activity). Before
    // the migration: its purchases and purchase payments only. Returns { supplies, payments }.
    async getSupplierActivity(businessId, supplierKey) {
      try {
        const r = await request('rpc/get_supplier_activity', { method: 'POST', body: JSON.stringify({ p_business_id: businessId, p_supplier_key: supplierKey }) })
        const a = Array.isArray(r) ? r[0] : r
        return { supplies: a?.supplies || [], payments: a?.payments || [] }
      } catch (e) {
        if (!isMissingObject(e)) throw e
        const [purchases, payments] = await Promise.all([
          request('rpc/get_supplier_purchases', { method: 'POST', body: JSON.stringify({ p_business_id: businessId, p_supplier_key: supplierKey }) }),
          pagedQuery(request, `purchase_payments?business_id=eq.${businessId}&supplier_key=eq.${encodeURIComponent(supplierKey)}&order=created_at.desc,id.asc&select=*`),
        ])
        return {
          supplies: (purchases || []).map((p) => ({
            kind: 'purchase', id: p.id, party_name: p.supplier_name, date: p.supply_date, created_at: p.created_at,
            description: p.product_name || 'Purchase', lines: Array.isArray(p.items) ? p.items.length : null,
            amount: p.total_cost, paid: p.amount_paid, balance: Math.max(Number(p.balance) || 0, 0), due_date: p.due_date, status: p.status,
          })),
          payments: (payments || []).map((x) => ({ ...x, source: 'purchase', item_id: x.purchase_id })),
        }
      }
    },

    // One payment to a supplier, applied to its open purchases and supply records oldest first, all or nothing
    // (record_supplier_payment). Returns { allocation_id, amount, allocations: [{ kind, id, amount, balance }], balance }.
    async recordSupplierPayment(businessId, supplierKey, { amount, method = 'Transfer', paidOn = null, note = null, staffName = null }) {
      const r = await request('rpc/record_supplier_payment', {
        method: 'POST',
        body: JSON.stringify({ p_business_id: businessId, p_supplier_key: supplierKey, p_amount: amount, p_method: method, p_paid_on: paidOn || null, p_note: note || null, p_staff_name: staffName || null }),
      })
      return Array.isArray(r) ? r[0] : r
    },

    // The purchases from one supplier, matched by the same key as the totals
    // (case and surrounding spaces ignored), newest first.
    async getBySupplier(businessId, supplierKey) {
      return request('rpc/get_supplier_purchases', {
        method: 'POST',
        body: JSON.stringify({ p_business_id: businessId, p_supplier_key: supplierKey }),
      })
    },

    // Bulk edit (carehub_20270114): the same header changes (supplier_name, supply_date, due_date, notes) on many
    // purchases, each through edit_purchase on the server. Returns { updated, unchanged, rows, failed, skipped }.
    async bulkEdit(businessId, purchaseIds, changes, { reason, staffName = null } = {}) {
      try {
        const result = await request('rpc/bulk_edit_purchases', {
          method: 'POST',
          body: JSON.stringify({ p_business_id: businessId, p_purchase_ids: purchaseIds, p_changes: changes, p_reason: reason, p_staff_name: staffName || null }),
        })
        return Array.isArray(result) ? result[0] : result
      } catch (e) {
        throw translateBulkEditError(e)
      }
    },

    // Deletes purchases through delete_purchases: each purchase's stock is taken back through the ledger, then it is
    // copied (with its payments and debt) for restore and audited. A purchase whose stock cannot be taken back is kept.
    // Returns { deletion_id, deleted, kept: [{ id, name, reasons, product, ref }], not_found }.
    async deleteMany(businessId, purchaseIds) {
      try {
        const result = await request('rpc/delete_purchases', { method: 'POST', body: JSON.stringify({ p_business_id: businessId, p_purchase_ids: purchaseIds }) })
        return Array.isArray(result) ? result[0] : result
      } catch (e) {
        throw translateBulkDeleteError(e, 'purchase')
      }
    },

    // Puts a deletion's purchases back: same ids, lines, payments, debt, recorder; stock back into the same batch.
    // Returns { restored, skipped_already_back, skipped_stock, skipped: [{ id, name, product }] }.
    async restoreDeleted(businessId, deletionId) {
      try {
        const result = await request('rpc/restore_deleted_purchases', { method: 'POST', body: JSON.stringify({ p_business_id: businessId, p_deletion_id: deletionId }) })
        return Array.isArray(result) ? result[0] : result
      } catch (e) {
        throw translateBulkDeleteError(e, 'purchase')
      }
    },

    // Deletions of this business's purchases, newest first, one entry per deletion.
    async getDeletions(businessId) {
      try {
        const rows = await pagedQuery(request, `deleted_purchases?business_id=eq.${businessId}&order=deleted_at.desc,id.asc&select=id,deletion_id,supplier_name,deleted_at,deleted_by_name,restored_at`)
        return groupDeletions(rows, 'supplier_name')
      } catch (e) {
        throw translateBulkDeleteError(e, 'purchase')
      }
    },

    // Every purchase matching the list's filters (the getPage arguments: search,
    // from/to supply dates, supplierKey), page by page.
    async getAllPages(businessId, filters = {}, { pageSize = 500, onProgress } = {}) {
      const all = []
      for (;;) {
        const page = await this.getPage(businessId, { ...filters, offset: all.length, limit: pageSize })
        all.push(...(page || []))
        onProgress?.(all.length)
        if (!page || page.length < pageSize) break
      }
      return all
    },

    // Every purchase matching the list's filters (the getPage arguments), with
    // its invoice lines (`items`), for the export. get_purchases_page does not
    // return items, so they are read by id in chunks, scoped to the business.
    async getAllForExport(businessId, filters = {}, { pageSize = 500, onProgress } = {}) {
      const all = await this.getAllPages(businessId, filters, { pageSize, onProgress })
      const items = new Map()
      for (let i = 0; i < all.length; i += 100) {
        const ids = all.slice(i, i + 100).map(p => p.id)
        const rows = await request(`purchases?business_id=eq.${businessId}&id=in.(${ids.join(',')})&select=id,items`)
        for (const r of rows || []) items.set(String(r.id), r.items)
      }
      return all.map(p => ({ ...p, items: items.get(String(p.id)) ?? null }))
    },

    async getById(purchaseId, businessId) {
      const rows = await request(`purchases?id=eq.${purchaseId}&business_id=eq.${businessId}&select=*`)
      return (Array.isArray(rows) ? rows[0] : rows) || null
    },

    // `items` (the invoice lines) needs carehub_20261213; until that column
    // exists the purchase is saved without its lines rather than not at all.
    async create(businessId, purchase) {
      const send = (row) => request('purchases', {
        method: 'POST',
        body: JSON.stringify({ ...row, business_id: businessId }),
      })
      try {
        return await send(purchase)
      } catch (e) {
        if (!('items' in purchase) || !isMissingColumn(e, 'items')) throw e
        console.warn('[purchases] items column not deployed yet; saved without line items')
        const withoutItems = { ...purchase }
        delete withoutItems.items
        return send(withoutItems)
      }
    },

  }
}

export const purchaseRepository = createPurchaseRepository()
