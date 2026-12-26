import { sbFetch } from '../../../services/supabase'
import { pagedQuery } from '../../../lib/pagedQuery'
import { translateBulkDeleteError, groupDeletions } from '../../../lib/bulkDelete'
import { PRODUCT_COLUMNS, fetchProductCosts, withCosts, withSentCost } from '../productColumns'
import { groupMerges } from '../mergeReview'
import { isLowStock } from '../../../lib/reorderLevel'
import { isMissingObject } from '../../../lib/dbErrors'

// ── Product repository ────────────────────────────────────────────────────────
// A deep module over the `products` / `stock_batches` tables. Its interface is
// small (getAll/getById/create/update/delete/deleteBulk/…); the implementation
// owns two things callers must never re-derive: the PostgREST query shape and
// tenant scoping — every read and write is filtered by business_id so one
// organisation can never touch another's rows.
//
// The repository's only outside dependency is `request`, a function with
// sbFetch's shape: (path, options) => Promise<rows>. Production binds the real
// PostgREST-backed sbFetch (the default below); tests bind an in-memory adapter.
// That injected transport is the seam — one interface, two adapters.
const MERGE_REFUSALS = {
  MERGE_NOT_ALLOWED: 'Only the owner, or a role allowed to delete products, can merge duplicates.',
  MERGE_NOT_FOUND: 'Some of these products changed or were removed since the list loaded. Refresh and try again.',
  MERGE_LISTING_CONFLICT: 'More than one of these products has a shop listing. Remove the extra listing, then merge.',
  MERGE_TRACKED_UNSUPPORTED: 'Products tracked by batch cannot be merged here yet.',
  MERGE_INVALID: 'A service cannot be merged with a stocked product.',
  INSUFFICIENT_STOCK: 'Their combined stock would be below zero. Count the stock and correct it first.',
  E_COMMERCE_NOT_APPROVED: 'A shop listing cannot be moved until online shop access is approved.',
  // carehub_20270302: the database applies the duplicate rule itself and refuses a second barcode.
  MERGE_NOT_SAME: 'These are different products (the brand name, strength or generic name differs), so they were not merged.',
  MERGE_BARCODE_CONFLICT: 'These products have different barcodes, so they are different products and were not merged.',
  RESTORE_NOT_FOUND: 'That merge was not found. Refresh and try again.',
}

export function translateMergeError(error) {
  const code = Object.keys(MERGE_REFUSALS).find((c) => (error?.message || '').includes(c))
  if (!code) return error
  const friendly = new Error(MERGE_REFUSALS[code])
  friendly.code = code
  return friendly
}

const RECEIVE_REFUSALS = {
  BATCH_REQUIRED: 'This product is tracked by batch. Enter its batch number.',
  EXPIRY_REQUIRED: 'This product is tracked by batch and expiry. Enter the expiry date.',
  PRODUCT_NOT_FOUND: 'This product no longer exists in your inventory.',
  RECEIVE_INVALID: 'Enter a whole number of units above 0.',
}

// Same contract as translateMergeError: only the function's own refusal codes
// become sentences (with `.code` kept); anything else is rethrown untouched.
export function translateReceiveError(error) {
  const code = Object.keys(RECEIVE_REFUSALS).find((c) => (error?.message || '').includes(c))
  if (!code) return error
  const friendly = new Error(RECEIVE_REFUSALS[code])
  friendly.code = code
  return friendly
}

// The database's guards on a product write (carehub_20270224 prices, carehub_20270303 stock, carehub_20270304 adding
// products) refuse with a code and a sentence written for the person: the sentence is shown without the transport
// prefix, with `.code` kept. Anything else is rethrown untouched.
const PRODUCT_WRITE_REFUSALS = ['STOCK_FORBIDDEN', 'PRICE_FORBIDDEN', 'PRODUCT_CREATE_FORBIDDEN']
export function translateProductWriteError(error) {
  const message = error?.message || ''
  const code = PRODUCT_WRITE_REFUSALS.find((c) => message.includes(c + ':'))
  if (!code) return error
  const friendly = new Error(message.slice(message.indexOf(code + ':') + code.length + 1).trim())
  friendly.code = code
  return friendly
}

// Refusal sentences are shared with Clients (lib/bulkDelete.js).
export function translateDeleteError(error) {
  return translateBulkDeleteError(error, 'product')
}

export function createProductRepository(request = sbFetch) {
  return {
    // PostgREST clamps every response to db-max-rows (1000 on this project —
    // proven live 2026-08-11: a `limit=50000` request for products came back
    // `Content-Range: 0-999/12276`, so 11,276 rows were unreachable through a
    // single query, which is why uploaded products past 1000 never appeared).
    // A raised limit cannot help; the rows are fetched by offset-paging until
    // the last short page. `id.asc` pins the order so pages cannot shift rows.
    // The UI paginates the returned array for rendering. `onProgress(count)`
    // reports rows loaded so far, page by page.
    // Costs are merged in from product_costs() for people allowed to see them (productColumns.js); the two reads run
    // side by side.
    async getAll(businessId, { onProgress } = {}) {
      const [rows, costs] = await Promise.all([
        pagedQuery(request, `products?business_id=eq.${businessId}&order=name.asc,id.asc&select=${PRODUCT_COLUMNS}`, { onPage: onProgress }),
        fetchProductCosts(request, businessId),
      ])
      return withCosts(rows, costs)
    },

    // Counts for a summary card (e.g. one per branch on Locations) without the
    // full rows: only the three columns the counts need, paged. About 20x less
    // data than getAll for a large catalog.
    async getStockSummary(businessId) {
      const rows = await pagedQuery(request, `products?business_id=eq.${businessId}&order=id.asc&select=id,stock,reorder_level,category`)
      const lowStock = rows.filter(isLowStock).length
      return { productCount: rows.length, lowStock }
    },

    async getById(productId, businessId) {
      const results = await request(`products?id=eq.${productId}&business_id=eq.${businessId}&select=${PRODUCT_COLUMNS}`)
      const row = results[0] || null
      return row ? withCosts([row], await fetchProductCosts(request, businessId, [row.id]))[0] : null
    },

    // Type-ahead lookup for consultation forms: matches the brand name OR the
    // generic name, case-insensitively. The query is URL-encoded before it is
    // interpolated so a product name containing a comma cannot break the
    // or=() clause structure. Selects only what pickers render — an earlier
    // service-layer version selected a nonexistent `sku` column, which made
    // every search fail with PGRST204 (swallowed by the caller's catch).
    async search(businessId, query, limit = 30) {
      const q = encodeURIComponent(query.trim())
      if (!q) return []
      return request(
        `products?business_id=eq.${businessId}` +
        `&or=(name.ilike.*${q}*,generic_name.ilike.*${q}*)` +
        `&order=name.asc,id.asc&select=id,name,generic_name,price,category&limit=${limit}`,
      )
    },

    // Writes read back named columns (the whole row would include cost_price, which cannot be read); a cost that was
    // sent is put back on the returned row.
    async create(businessId, product) {
      const body = { ...product, business_id: businessId }
      const rows = await request(`products?select=${PRODUCT_COLUMNS}`, {
        method: 'POST',
        body: JSON.stringify(body),
        prefer: 'return=representation',
      }).catch((e) => { throw translateProductWriteError(e) })
      return Array.isArray(rows) ? withSentCost(rows, body) : rows
    },

    // Bulk upload: many products in one request, every row stamped with this business. Returns the saved rows in
    // the order sent. One bad row (or going over the plan's product limit) refuses the whole request; the caller
    // (lib/spreadsheetImport.js saveInBatches) then saves that batch row by row to find it.
    async createMany(businessId, list) {
      const body = (list || []).map(p => ({ ...p, business_id: businessId }))
      const rows = await request(`products?select=${PRODUCT_COLUMNS}`, {
        method: 'POST',
        body: JSON.stringify(body),
        prefer: 'return=representation',
      }).catch((e) => { throw translateProductWriteError(e) })
      return Array.isArray(rows) ? withSentCost(rows, body) : rows
    },

    // Record Purchase: the product's cost becomes the unit cost of a line of the purchase just recorded
    // (set_product_cost_from_purchase, carehub_20270224). Staff may record purchases without "Edit prices", and the
    // database refuses their direct cost writes, so the cost goes through this checked path.
    async setCostFromPurchase(purchaseId, productId, cost) {
      return request('rpc/set_product_cost_from_purchase', {
        method: 'POST',
        body: JSON.stringify({ p_purchase_id: purchaseId, p_product_id: productId, p_cost: cost }),
      })
    },

    // Returns the saved row (or null when nothing matched — wrong tenant or a
    // deleted product) so callers can update their local list from what the
    // database actually stored instead of re-downloading the catalog.
    async update(productId, businessId, updates) {
      const rows = await request(`products?id=eq.${productId}&business_id=eq.${businessId}&select=${PRODUCT_COLUMNS}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
        prefer: 'return=representation',
      }).catch((e) => { throw translateProductWriteError(e) })
      return Array.isArray(rows) ? withSentCost(rows, updates)[0] || null : rows || null
    },

    // The same changes for many products in one request per 100 (bulk edit). Tenant-scoped like update(); returns
    // the saved rows so the page applies what the database stored.
    async updateMany(businessId, productIds, updates) {
      const ids = [...new Set((productIds || []).map(String))]
      const rows = []
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100)
        const saved = await request(`products?business_id=eq.${businessId}&id=in.(${chunk.join(',')})&select=${PRODUCT_COLUMNS}`, {
          method: 'PATCH',
          body: JSON.stringify(updates),
          prefer: 'return=representation',
        })
        rows.push(...(Array.isArray(saved) ? withSentCost(saved, updates) : []))
      }
      return rows
    },

    // Deletes products through delete_products (carehub_20270109): the named products, or every product with
    // `all` (Owner only, `confirm` = 'DELETE ALL PRODUCTS'). Products tied to orders, batches, reviews, a shop
    // listing or stock counts are kept and returned with their reasons; stock on hand is written off in the ledger;
    // a copy of each deleted product is kept for restore. Returns { deletion_id, deleted, kept: [{ id, name,
    // reasons }], not_found }. Refusal codes become sentences (with `.code`); anything else is rethrown as is.
    async deleteProducts(businessId, { ids = null, all = false, confirm = null } = {}) {
      try {
        const result = await request('rpc/delete_products', {
          method: 'POST',
          body: JSON.stringify({ p_business_id: businessId, p_product_ids: all ? null : ids, p_all: !!all, p_confirm: confirm }),
        })
        return Array.isArray(result) ? result[0] : result
      } catch (e) {
        throw translateDeleteError(e)
      }
    },

    // Puts a deletion's products back (restore_deleted_products). Returns { restored, skipped_already_back,
    // skipped_name_taken }.
    async restoreDeleted(businessId, deletionId) {
      try {
        const result = await request('rpc/restore_deleted_products', {
          method: 'POST',
          body: JSON.stringify({ p_business_id: businessId, p_deletion_id: deletionId }),
        })
        return Array.isArray(result) ? result[0] : result
      } catch (e) {
        throw translateDeleteError(e)
      }
    },

    // Bulk deletions of this business, newest first, one entry per deletion: { deletion_id, deleted_at, by, all,
    // count, restored, names (first few) }.
    async getDeletions(businessId) {
      const rows = await pagedQuery(request,
        `deleted_products?business_id=eq.${businessId}&order=deleted_at.desc,id.asc&select=id,deletion_id,product_name,deleted_at,deleted_by_name,deleted_all,restored_at`)
      return groupDeletions(rows, 'product_name')
    },

    // NOTE: a plain `delete` (DELETE on products) used to live here, as a fallback for single deletes before
    // delete_products was installed. It left no copy, no ledger write-off and no record, and any member could call
    // it whatever their role; carehub_20270302 revokes DELETE on products from the API roles, so it was removed
    // (CODE_AUDIT A93). Every product deletion goes through deleteProducts().

    // NOTE: a `deleteBulk` used to live here for the duplicate cleanup. A bare
    // DELETE of duplicate products cascaded their reviews, shop listing and
    // stock-count history away and failed on any with batches or orders, so
    // the cleanup now merges through mergeDuplicates() and deleteBulk had no
    // callers left. Removed rather than kept as a trap.

    // Adds received units through receive_stock (carehub_20261223), which
    // writes them through the stock ledger (apply_stock_change) in one
    // transaction: the product is locked, a tracked product must name a batch
    // (and expiry), the batch is created when given, and a stock_movements row
    // records who added what, from where. Returns { stock, batch_id,
    // movement_id, replayed, skipped }.
    //
    // `idempotencyKey` is required and must identify the user's intent, not
    // the request: the same key replayed (a retry after a network failure, a
    // second tap) returns the first result and adds nothing. This replaces
    // increment_product_stock, which wrote products.stock directly and left
    // no ledger row.
    //
    // SECURITY INVOKER: products/stock RLS is the tenant boundary, the same
    // authority the old RPC had.
    async receiveStock(businessId, productId, qty, {
      movementType, idempotencyKey, sourceType = null, sourceId = null, sourceLineId = null,
      reason = null, batchNumber = null, expiryDate = null, dateReceived = null, supplier = null, entered = null,
    }) {
      try {
        const result = await request(entered ? 'rpc/receive_stock_in_unit' : 'rpc/receive_stock', {
          method: 'POST',
          body: JSON.stringify({
            p_business_id: businessId,
            p_product_id: productId,
            // Typed in a packaging unit: the database works out the stock units itself and keeps what was typed.
            ...(entered ? { p_entered: entered } : { p_qty: qty }),
            p_movement_type: movementType,
            p_idempotency_key: idempotencyKey,
            p_source_type: sourceType,
            p_source_id: sourceId,
            p_source_line_id: sourceLineId,
            p_reason: reason,
            p_batch_number: batchNumber || null,
            p_expiry_date: expiryDate || null,
            p_date_received: dateReceived || null,
            p_supplier: supplier || null,
          }),
        })
        return Array.isArray(result) ? result[0] : result
      } catch (e) {
        throw translateReceiveError(e)
      }
    },

    // Merges duplicates into one keeper via merge_duplicate_products
    // (carehub_20261220, made safe by carehub_20270302), in ONE database
    // transaction: the database checks they are the same product (brand,
    // strength, generic name) with at most one barcode, moves each duplicate's
    // CURRENT stock into the keeper through the stock ledger, repoints every
    // row pointing at a duplicate, keeps a copy of each duplicate (undo:
    // restoreMerge) and deletes the duplicates. Returns { merge_id, keeper_id,
    // merged, units_moved, barcode_set, stock }.
    //
    // The function's refusals carry a code; only those are translated into a
    // sentence for the toast (the error keeps `.code`). Anything unrecognised,
    // a network failure above all, is rethrown untouched, as lib/dbErrors.js
    // asks: a transport error must never be flattened into a confident, wrong
    // reason.
    async mergeDuplicates(businessId, keeperId, duplicateIds) {
      try {
        const result = await request('rpc/merge_duplicate_products', {
          method: 'POST',
          body: JSON.stringify({
            p_business_id: businessId,
            p_keeper_id: keeperId,
            p_duplicate_ids: duplicateIds,
          }),
        })
        return Array.isArray(result) ? result[0] : result
      } catch (e) {
        throw translateMergeError(e)
      }
    },

    // Merges of this business, newest first, one entry per merge (mergeReview.groupMerges): { merge_id, merged_at,
    // by, keeper_name, count, restored, products: [{ name, barcode, units_moved, restored }] }. Reads only the
    // columns members may read (the copies themselves hold cost prices and stay in the database).
    // Product Movement History (carehub_20270321, CAREHUB_PRODUCT_MOVEMENT_HISTORY.md). One page of a product's stock
    // ledger, newest first, for [from, to) (ISO instants, either may be null) and the movement types asked (none: all).
    // → { rows, total, limit, offset, cost_visible }. The database checks membership, names staff (never an email) and
    // returns unit_cost only to people who may see cost prices. `available: false` before the migration is applied.
    async getMovements(businessId, productId, { from = null, to = null, types = null, limit = 50, offset = 0 } = {}) {
      try {
        const page = await request('rpc/get_product_movements', {
          method: 'POST',
          body: JSON.stringify({
            p_business_id: businessId, p_product_id: productId, p_from: from, p_to: to,
            p_types: types && types.length ? types : null, p_limit: limit, p_offset: offset,
          }),
        })
        return { available: true, rows: page?.rows || [], total: Number(page?.total) || 0, limit: page?.limit ?? limit, offset: page?.offset ?? offset, costVisible: !!page?.cost_visible }
      } catch (e) {
        if (isMissingObject(e)) return { available: false, rows: [], total: 0, limit, offset, costVisible: false }
        throw e
      }
    },

    // A product's batches with the purchase each came from (get_product_batches, carehub_20270419): batch number,
    // expiry, quantity, supplier, date received, the purchase and how much it received; unit_cost only for people who
    // may see cost prices (the database decides). `available: false` before the migration is applied.
    async getBatches(productId) {
      try {
        const rows = await request('rpc/get_product_batches', { method: 'POST', body: JSON.stringify({ p_product_id: productId }) })
        return { available: true, rows: Array.isArray(rows) ? rows : [] }
      } catch (e) {
        if (isMissingObject(e)) return { available: false, rows: [] }
        throw e
      }
    },

    // The same product's totals for the period: current, opening and closing stock (from the ledger; null where the
    // ledger has nothing before the period), received, sold, returned, adjustments, written off, transfers, dispensed,
    // damaged / expired returns. null before the migration is applied.
    async getMovementSummary(businessId, productId, { from = null, to = null } = {}) {
      try {
        return await request('rpc/get_product_movement_summary', {
          method: 'POST',
          body: JSON.stringify({ p_business_id: businessId, p_product_id: productId, p_from: from, p_to: to }),
        })
      } catch (e) {
        if (isMissingObject(e)) return null
        throw e
      }
    },

    async getMerges(businessId) {
      const rows = await pagedQuery(request,
        `merged_products?business_id=eq.${businessId}&order=merged_at.desc,id.asc` +
        '&select=id,merge_id,keeper_name,product_name,product_barcode,units_moved,merged_by_name,merged_at,restored_at')
      return groupMerges(rows)
    },

    // Undoes a merge (restore_merged_products): the merged products come back under their original ids with their
    // barcodes, records and as much of their stock as the kept product still holds. Returns { restored,
    // skipped_already_back, skipped_plan_limit, units_returned, units_not_returned }.
    async restoreMerge(businessId, mergeId) {
      try {
        const result = await request('rpc/restore_merged_products', {
          method: 'POST',
          body: JSON.stringify({ p_business_id: businessId, p_merge_id: mergeId }),
        })
        return Array.isArray(result) ? result[0] : result
      } catch (e) {
        throw translateMergeError(e)
      }
    },

    // NOTE: `getStockBatches`/`addStockBatch` used to live here too. They had
    // zero callers and zero test coverage, and they reached into
    // `stock_batches` — a table the stock module owns — with a different
    // ordering (expiry_date vs created_at) than the functions the app actually
    // used. Removed when `stock` adopted the seam; batches belong to
    // modules/stock/repositories.

    // NOTE: a previous `updateStock` issued an unscoped PATCH with a
    // `{ stock: { increment } }` body PostgREST does not honour — it was dead
    // and would have corrupted every row's stock. Removed. Stock changes go
    // through update() with a read-modify-written value. A truly atomic
    // increment needs a Postgres RPC (out of scope for this pilot).
  }
}

export const productRepository = createProductRepository()

// This file now holds only the product aggregate. The expense, purchase and
// debt repositories that used to sit here — misplaced, and in the latter two
// cases never imported by anything — have moved to the modules that own those
// aggregates: modules/expenses, modules/purchases and modules/debts.