import { sbFetch, sbFetchWithCount } from '../../../services/supabase'
import { isDuplicateError, isMissingObject } from '../../../lib/dbErrors'
import { pagedQuery } from '../../../lib/pagedQuery'
import { businessPeriod } from '../../../lib/businessDay'
import { newUuid } from '../../../lib/uuid'
import { withoutLineCosts } from '../saleLines'
import { createLedgerReader, groupPaymentLines, LEDGER_VIEW } from '../../../lib/paymentLedger'
import { isMissingRecipientColumns, withoutRecipientColumns } from '../recipientDetails'

// The held sale being saved is no longer on hold: it was charged (on this or
// another till) since it was opened, so there is nothing left to save onto.
// Thrown by updateHeld so the till can say so and keep the cart, instead of
// reporting "updated" while the edits went nowhere.
export class HeldSaleClosedError extends Error {
  constructor() {
    super('This held sale was already completed, so the changes could not be saved onto it.')
    this.name = 'HeldSaleClosedError'
  }
}

// "This exact row already exists": a sale replayed from the offline queue whose
// first attempt had in fact landed (the connection dropped before the answer
// came back). Matched on Postgres' duplicate-key wording only, NOT on HTTP 409
// alone: PostgREST also answers 409 for a foreign-key violation (a sale naming
// a customer that was since removed), and that sale has NOT been recorded — it
// must stay queued and be reported, never dropped as if it had synced.
function isAlreadyRecorded(e) {
  return !!(e && typeof e.message === 'string' && /duplicate key value violates unique constraint/i.test(e.message))
}

// Ids per `id=in.(...)` request: keeps the URL well under proxy limits.
const ID_CHUNK = 100

// ── Fail-loud dispensing ──────────────────────────────────────────────────────
// A till may park an unsent sale and replay it later. Dispensing must NOT:
// medication is handed over once, in the real world, and a sale that silently
// queues on a dead connection is a sale that may never land — or replay twice.
// Callers that record a dispense pass `{ queueOffline: false }` and `create`
// throws instead of parking, so the pharmacist is told the truth immediately.
const NO_QUEUE_OFFLINE_MSG = 'Dispensing requires a connection. The sale was not recorded and nothing was queued.'

// ── Offline sale queue ────────────────────────────────────────────────────────
// The counter has to keep selling when the network drops, so an unsent sale is
// parked in localStorage and replayed later. This is the sale aggregate's second
// persistence mechanism, so it is modelled as its own small store rather than
// hidden inside the repository: one interface (all/push/replace), a localStorage
// adapter for production and an in-memory one for tests.
//
// The storage key is unchanged from the previous services/supabase.js
// implementation — sales already queued on a device must survive this refactor.
const OFFLINE_KEY = 'carehub_v1_offline_sales'

function readQueue() {
  try { return JSON.parse(localStorage.getItem(OFFLINE_KEY) || '[]') } catch (e) { return [] }
}

// No `this` anywhere in here: callers routinely detach these methods.
export const localOfflineQueue = {
  all: readQueue,

  push(sale) {
    try {
      const queue = readQueue()
      // Date.now() alone collided for sales queued in the same millisecond,
      // which matters now that syncing removes entries by id.
      queue.push({ ...sale, _offline_id: `${Date.now()}-${Math.floor(Math.random() * 100000)}` })
      localStorage.setItem(OFFLINE_KEY, JSON.stringify(queue))
    } catch (e) {}
  },

  replace(sales) {
    try {
      if (sales.length) localStorage.setItem(OFFLINE_KEY, JSON.stringify(sales))
      else localStorage.removeItem(OFFLINE_KEY)
    } catch (e) {}
  },
}

// An in-memory queue with the same interface — the second adapter that makes
// the store a real seam, and what the tests bind.
export function createMemoryOfflineQueue(initial = []) {
  let queue = initial.map((s) => ({ ...s }))
  return {
    all: () => queue.map((s) => ({ ...s })),
    push: (sale) => { queue.push({ ...sale, _offline_id: `${Date.now()}-${queue.length}` }) },
    replace: (sales) => { queue = sales.map((s) => ({ ...s })) },
  }
}

// Distinguishes a server REJECTION from a transient failure. sbFetch throws
// `Supabase error (403): ...` when PostgREST answers with an HTTP error; a
// 4xx (RLS violation, the guard_sale_item_prices price guard, a malformed
// payload) means "this sale will never be accepted as-is", while a 5xx or a
// network failure is worth retrying. The offline queue exists for transient
// failures — a permanently-rejected sale must surface to the cashier instead
// of parking in the queue and retrying forever.
export function isServerRejection(e) {
  const m = e && typeof e.message === 'string' && e.message.match(/Supabase error \(([45]\d{2})\)/)
  return !!(m && Number(m[1]) < 500)
}

const rpc = (request, name, body) => request(`rpc/${name}`, { method: 'POST', body: JSON.stringify(body) })

// ── Sale repository ───────────────────────────────────────────────────────────
// A deep module over the `sales` table plus the offline queue that backs it.
// Callers issue one intent — "record this sale" — and never decide for
// themselves whether it goes to PostgREST or to the queue, nor re-derive the
// tenant filter on a write.
//
// Three collaborators are injected so the aggregate is the test surface:
//   request  — the transport, sbFetch's shape: (path, options) => Promise<rows>
//   offline  — the queue store above (all/push/replace)
//   isOnline — connectivity, so both branches of create() are reachable in tests
// Production binds the real ones (defaults); tests bind in-memory adapters.
// A completed sale: not on hold, and not a held/deleted/resumed/converted shell.
// PostgREST form of salesReport.isCompletedSale — Recent sales and the
// dashboard must apply it (`is_on_hold=false` alone let deleted and resumed
// holds show up as sales).
const COMPLETED = 'is_on_hold=eq.false&or=(status.is.null,status.eq.completed)'
// A live held sale: still on hold and not already completed (converted).
// Filtered here, not in the query, because `status=neq.x` drops NULL rows.
const isLiveHold = (s) => s.is_on_hold === true && (s.status == null || s.status === 'held')

function newestFirst(a, b) {
  return String(b.created_at || '').localeCompare(String(a.created_at || ''))
}

export function createSaleRepository({
  request = sbFetch,
  requestWithCount = sbFetchWithCount,
  offline = localOfflineQueue,
  isOnline = () => navigator.onLine,
} = {}) {
  let syncing = null

  return {
    // ── Targeted reads ────────────────────────────────────────────────────────
    // Screens must not download a business's whole sales history: it grows
    // with every sale, and a single PostgREST request is clamped to 1000 rows
    // (db-max-rows), so "all sales" silently lost older rows past that point.
    // Each read below asks only for what a screen shows, and pages past the cap.

    // Sales still needing action: on hold, or on credit with a balance owed.
    // Two paged queries merged (PostgREST's flat or() cannot express "held OR
    // (credit AND balance > 0)"), newest first.
    async getOpen(businessId) {
      const [held, credit] = await Promise.all([
        pagedQuery(request, `sales?business_id=eq.${businessId}&is_on_hold=eq.true&order=created_at.desc,id.asc&select=*`),
        pagedQuery(request, `sales?business_id=eq.${businessId}&is_credit=eq.true&balance=gt.0&${COMPLETED}&order=created_at.desc,id.asc&select=*`),
      ])
      const byId = new Map()
      for (const s of [...held.filter(isLiveHold), ...credit]) byId.set(String(s.id), s)
      return [...byId.values()].sort(newestFirst)
    },

    // Every sale created in [from, to) (ISO date-times; `to` optional), paged.
    async getSince(businessId, from, { to } = {}) {
      let q = `sales?business_id=eq.${businessId}`
      if (from) q += `&created_at=gte.${from}`
      if (to) q += `&created_at=lt.${to}`
      return pagedQuery(request, `${q}&order=created_at.desc,id.asc&select=*`)
    },

    // How many sales a business has, counted by the database (no rows sent).
    async count(businessId) {
      const res = await requestWithCount(`sales?business_id=eq.${businessId}&${COMPLETED}&select=id`, { head: true })
      return res && Number.isFinite(res.total) ? res.total : 0
    },

    // The latest completed (not held) sales, for a "recent sales" list.
    async getRecent(businessId, limit = 50) {
      return request(`sales?business_id=eq.${businessId}&${COMPLETED}&order=created_at.desc,id.asc&select=*&limit=${limit}`)
    },

    // Unpaged and capped at 1000 rows by the server: only for small, filtered
    // reads (e.g. `{ date }`). Prefer the targeted reads above.
    async getAll(businessId, filters = {}) {
      let query = `sales?business_id=eq.${businessId}&order=created_at.desc&select=*`
      if (filters.date) query += `&created_at=gte.${filters.date}T00:00:00`
      if (filters.onHold !== undefined) query += `&is_on_hold=eq.${filters.onHold}`
      if (filters.completed) query += `&${COMPLETED}`
      if (filters.isCredit !== undefined) query += `&is_credit=eq.${filters.isCredit}`
      return request(query)
    },

    // Every row created in [fromIso, toIso), paged past the server's row cap.
    // Held and deleted rows come back too: the Sales & Accounts report decides
    // what counts as a sale (salesReport.isCompletedSale), one rule in one place.
    async getRange(businessId, fromIso, toIso) {
      return pagedQuery(request,
        `sales?business_id=eq.${businessId}&created_at=gte.${fromIso}&created_at=lt.${toIso}&order=created_at.asc,id.asc&select=*`)
    },

    // Sales by id, for payments received in a period against sales made
    // before it (a repayment today on last month's credit sale).
    async getByIds(businessId, ids) {
      const unique = [...new Set(ids || [])].filter(Boolean)
      const rows = []
      for (let i = 0; i < unique.length; i += ID_CHUNK) {
        const chunk = unique.slice(i, i + ID_CHUNK)
        rows.push(...((await request(`sales?business_id=eq.${businessId}&id=in.(${chunk.join(',')})&select=*`)) || []))
      }
      return rows
    },

    // Today's completed sales, on the business day (lib/businessDay.js) — the
    // same window as Sales & Accounts' "Today". Held sales are excluded
    // because they are not takings yet. Paged past the server's row cap.
    async getToday(businessId, { now = new Date() } = {}) {
      const { start, end } = businessPeriod('today', { now })
      return pagedQuery(request,
        `sales?business_id=eq.${businessId}&created_at=gte.${start.toISOString()}&created_at=lt.${end.toISOString()}&${COMPLETED}&order=created_at.desc,id.asc&select=*`)
    },

    // Completed sales whose receipt number contains `fragment`, newest first, at
    // most `limit`: the "look up this receipt in all dates" search of Sales &
    // Accounts. Only letters, digits and dashes are sent, so the fragment can
    // never change the shape of the query.
    async searchReceipts(businessId, fragment, limit = 20) {
      const clean = String(fragment || '').replace(/[^A-Za-z0-9-]/g, '')
      if (clean.length < 3) return []
      return request(`sales?business_id=eq.${businessId}&txn_no=ilike.*${encodeURIComponent(clean)}*&${COMPLETED}&order=created_at.desc,id.asc&limit=${limit}&select=*`)
    },

    // Single sale by id, tenant-scoped so a receipt link can never resolve to
    // another business's sale. Powers the /receipt/:id lookup page (the target
    // of the printed QR code). The QR encodes the human-facing txn_no, not the
    // internal row id, so the lookup is by txn_no.
    async getById(businessId, saleId) {
      const rows = await request(`sales?txn_no=eq.${saleId}&business_id=eq.${businessId}&select=*`)
      return Array.isArray(rows) ? rows[0] : rows
    },

    // The recipient signature recorded with one sale (a PNG data URL), or '' when it has none. Kept out of the sales
    // row (carehub_20270408), so it is read only when one transaction is opened, printed or shared; the row policy
    // limits it to members of the business. saleId is the row id (sales.id), not the receipt number.
    async getRecipientSignature(businessId, saleId) {
      if (!businessId || !saleId) return ''
      const rows = await request(`sale_recipient_signatures?business_id=eq.${businessId}&sale_id=eq.${saleId}&select=signature`)
      return (Array.isArray(rows) ? rows[0]?.signature : rows?.signature) || ''
    },

    // Records a sale, choosing its own destination. Returns { queued } so the
    // page can tell the cashier what happened without knowing how it decided:
    //   queued: false            — written to the database
    //   queued: true, 'offline'  — no connection, parked for later replay
    //   queued: true, 'error'    — the write failed, parked rather than lost
    //
    // A server REJECTION (4xx — e.g. the guard_sale_item_prices trigger
    // refusing an unauthorized price override) is neither of those: the
    // database refused this sale, so it must not be parked for replay (it
    // would be refused again forever) nor silently dropped. It is rethrown so
    // the page can show the real reason to the cashier. Only transient
    // failures (network, 5xx) park the sale.
    //
    // options.queueOffline (default true) — false switches to FAIL-LOUD mode
    // for dispensing: the offline queue is never touched, and any failure —
    // offline, network, 5xx — is thrown so the caller cannot mistake a
    // non-recorded dispense for a queued one. A dispensed sale carrying
    // `dispense_ref` is idempotent: if the write already landed (duplicate
    // key on the dispense_ref guard), the existing sale is returned as
    // `{ replayed: true }` instead of erroring, so a retry after an ambiguous
    // network drop can never double-dispense or double-decrement stock.
    //
    // Every sale is given its row id HERE, before the first attempt, and keeps
    // it in the offline queue. A POST whose answer was lost (it committed, but
    // the connection dropped first) is parked and replayed with the same id,
    // and the database refuses the replay as a duplicate instead of recording
    // the sale — or the held sale — a second time. See replayQueue.
    async create(businessId, sale, options = {}) {
      const queueOffline = options.queueOffline !== false
      // Lines are saved without cost prices (saleLines.js, CODE_AUDIT A69).
      const row = { id: newUuid(), ...sale, ...('items' in sale ? { items: withoutLineCosts(sale.items) } : {}), business_id: businessId }
      if (!isOnline()) {
        if (!queueOffline) throw new Error(NO_QUEUE_OFFLINE_MSG)
        offline.push(row)
        return { queued: true, reason: 'offline' }
      }
      try {
        const rows = await request('sales', { method: 'POST', body: JSON.stringify(row) })
        return { queued: false, sale: Array.isArray(rows) ? rows[0] : rows }
      } catch (e) {
        // An ambiguous network drop can leave the first attempt committed. A
        // dispense_ref duplicate means "this exact sale already exists" — treat
        // the retry as success-with-existing, never as a fresh error.
        if (isDuplicateError(e) && row.dispense_ref) {
          const existing = await request(
            `sales?business_id=eq.${businessId}&dispense_ref=eq.${row.dispense_ref}&select=*`
          )
          const sale = Array.isArray(existing) ? existing[0] : null
          if (sale) return { queued: false, sale, replayed: true }
        }
        if (isServerRejection(e)) throw e
        // Fail-loud: never park — this sale must reach the server or the
        // caller is told it did not.
        if (!queueOffline) throw e
        // A till sale is money that already changed hands — never drop it
        // because the write failed.
        offline.push(row)
        return { queued: true, reason: 'error' }
      }
    },

    // Tenant-scoped: the previous services/supabase.js `updateSale` filtered on
    // id alone. Every caller passes an id from a business-scoped list, so this
    // is defence in depth rather than a live-leak fix.
    async update(saleId, businessId, updates) {
      return request(`sales?id=eq.${saleId}&business_id=eq.${businessId}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
        prefer: 'return=minimal',
      })
    },

    // Re-saves a HELD sale's contents (products, customer, note) in place. The
    // database refuses any attempt to change its hold status from here: a held
    // sale only ends by being completed (create with `resumed_from`).
    //
    // The updated row is asked back so "nothing matched" is visible: the filter
    // keeps to rows still on hold, and a held sale charged since it was opened
    // matches none. PostgREST answers that with an empty list, not an error, so
    // without this check the till said "Held sale updated." while the edits
    // were discarded. It now throws HeldSaleClosedError instead.
    async updateHeld(saleId, businessId, { items, subtotal, discount, total, clientId, clientName, notes }) {
      const rows = await request(`sales?id=eq.${saleId}&business_id=eq.${businessId}&is_on_hold=eq.true&select=id`, {
        method: 'PATCH',
        body: JSON.stringify({
          items: JSON.stringify(withoutLineCosts(items)), subtotal, discount, total, balance: total,
          ...(clientId !== undefined ? { client_id: clientId } : {}),
          client_name: clientName, notes,
        }),
        prefer: 'return=representation',
      })
      if (Array.isArray(rows) && rows.length === 0) throw new HeldSaleClosedError()
      return Array.isArray(rows) ? rows[0] : rows
    },

    // ── Owner corrections (Financial Reports) ─────────────────────────────────
    // Edit and delete go through database functions that check the caller is the
    // Owner, move the sale, payments ledger, stock, debt and audit trail in one
    // transaction, and recompute every total on the server. Nothing here can
    // PATCH a completed sale — the database refuses that for signed-in clients.
    //
    // `paymentMethods` ([{ payment_id, method } | { payment_id, allocations: [{ method, amount }] }, each with
    // `expected`: the method the person saw]) corrects how individual payments were paid, through append-only
    // corrections (carehub_20270411): amounts never change. `notes`: undefined/null keeps the note, '' clears it.
    // Both are sent only when given, so an edit without them is the same call an older database accepts.
    async correct(saleId, { items, discount, clientId, clientName, reason, paymentMethods, notes }) {
      const body = {
        p_sale_id: saleId, p_items: withoutLineCosts(items), p_discount: discount,
        p_client_id: clientId || null, p_client_name: clientName, p_reason: reason,
      }
      if (Array.isArray(paymentMethods) && paymentMethods.length) body.p_payment_methods = paymentMethods
      if (typeof notes === 'string') body.p_notes = notes
      return rpc(request, 'edit_sale', body)
    },

    // How a completed sale was paid at the till, including how much was received (correct_sale_payment,
    // carehub_20270429): the sale, its payments, the customer's credit and the audit row move in one transaction.
    // `method`: the stored value (Cash | Transfer | POS | Split | Credit). `allocations`: [{ method, amount }] received at
    // the till, [] for nothing. `expected`: { method, amount_paid, balance } as the person saw them; a sale changed since
    // is refused. Returns the stored record: { payment_method, payment_split, amount_paid, balance, is_credit, ... }.
    async correctPayment(saleId, { method, allocations, reason, expected }) {
      return rpc(request, 'correct_sale_payment', {
        p_sale_id: saleId, p_method: method, p_allocations: allocations, p_reason: reason, p_expected: expected || null,
      })
    },

    async remove(saleId, reason) {
      return rpc(request, 'delete_sale', { p_sale_id: saleId, p_reason: reason })
    },

    // The audit trail for one sale, newest first (audit_log is readable by the
    // business's own members).
    async history(businessId, saleId) {
      return request(`audit_log?branch_id=eq.${businessId}&target_type=eq.sale&target_id=eq.${saleId}&order=created_at.desc&select=id,action,actor_type,metadata,created_at`)
    },

    queuedSales() {
      return offline.all()
    },

    // Replays queued sales and returns how many landed. Called on dashboard
    // mount and from the manual Sync button. Returns { synced, rejected }:
    //   synced    — how many reached the database
    //   rejected  — [{ txn_no, error }] for sales the SERVER refused (4xx).
    //   withoutRecipient — [txn_no] of sales recorded WITHOUT the recipient details they were rung up with, because
    //               the database update that stores those (carehub_20270408) is not applied yet. The sale itself —
    //               money, stock, the customer's credit — matters more than who collected it, and would otherwise be
    //               refused on every sync; the cashier is told which sales lost their recipient details.
    // A server-refused sale would fail every retry, but it is never dropped —
    // it stays in the queue and is reported so the cashier can resolve it
    // (re-record at the authorized price, or grant the permission).
    //
    // Only the sales that actually synced are removed. The previous
    // implementation cleared the whole queue whenever at least one succeeded,
    // so a partial failure — three of five accepted, two rejected — destroyed
    // the two that never reached the database. Failures stay queued and are
    // retried on the next sync.
    //
    // Single flight: sync also runs when the counter comes back from idle or
    // regains its connection (lib/resume.js), which can coincide with mount
    // or the Sync button. Two overlapping runs would each POST the same queued
    // sales, and `sales` has no unique key on txn_no, so the sale would be
    // recorded twice (double revenue, double stock decrement). An overlapping
    // call joins the run in progress instead.
    syncQueued(businessId) {
      if (!syncing) syncing = replayQueue(businessId).finally(() => { syncing = null })
      return syncing
    },
  }

  // Entries parked by push() carry an _offline_id; anything queued before
  // ids existed is identified by its stored content, which reads back
  // identically from the same storage.
  function queueKey(sale) {
    return sale._offline_id || JSON.stringify(sale)
  }

  async function replayQueue(businessId) {
    if (!isOnline()) return { synced: 0, rejected: [], withoutRecipient: [] }
    const queue = offline.all()
    if (!queue.length) return { synced: 0, rejected: [], withoutRecipient: [] }

    const syncedIds = new Set()
    const rejected = []
    const withoutRecipient = []
    const post = (row) => request('sales', { method: 'POST', body: JSON.stringify(row) })
    for (const sale of queue) {
      try {
        // A sale is posted under the location it was rung up at (queued sales carry it): the owner may have
        // switched location since. Only a sale queued by an older version without one takes the current location.
        const { _offline_id, ...data } = sale
        const row = { ...data, business_id: data.business_id || businessId }
        try {
          await post(row)
        } catch (e) {
          // Rung up offline with recipient details before the database could store them: recorded without them.
          const plain = isMissingRecipientColumns(e) ? withoutRecipientColumns(row) : null
          if (!plain) throw e
          await post(plain)
          withoutRecipient.push(sale.txn_no)
          console.warn('[pos] queued sale recorded without its recipient details (carehub_20270408 not applied)', { txn_no: sale.txn_no })
        }
        syncedIds.add(queueKey(sale))
      } catch (e) {
        // Its first attempt landed after all (create gave it its id before
        // that attempt): already recorded, so it leaves the queue rather than
        // being posted again. Only sales queued with an id can be told apart
        // this way; an older entry without one keeps the previous behaviour.
        if (sale.id && isAlreadyRecorded(e)) {
          console.info('[pos] queued sale was already recorded; removing it from the queue', { txn_no: sale.txn_no })
          syncedIds.add(queueKey(sale))
          continue
        }
        if (isServerRejection(e)) rejected.push({ txn_no: sale.txn_no, error: e.message })
      }
    }
    // Remove what landed from the queue as it is NOW, not as it was read:
    // the till keeps selling during a sync, and a sale parked meanwhile must
    // not be overwritten by the snapshot taken before it existed.
    if (syncedIds.size > 0) offline.replace(offline.all().filter((s) => !syncedIds.has(queueKey(s))))
    return { synced: syncedIds.size, rejected, withoutRecipient }
  }
}

export const saleRepository = createSaleRepository()

// ── Accounting: payments ledger and shifts ───────────────────────────────────
// Both are written only by database functions that stamp the actor from the
// caller's session (carehub_20261210_pos_accounting.sql); clients read their
// own business's rows and call the functions. Nothing here can name a cashier.

// An object the client expects that the database does not have yet: the
// accounting migration is not applied. Callers degrade (the report shows its
// "not available yet" notice) instead of failing.
// (One rule for the whole app: lib/dbErrors.js.)
export { isMissingObject }

// Every read goes through the effective ledger (lib/paymentLedger.js): sale_payment_lines gives each payment's
// method after any correction, falling back to sale_payments where that view is not deployed yet. Money figures
// read LINES (one per payment and method); lists read PAYMENTS (groupPaymentLines, one per payment).
const ledgerOrder = (isView) => (isView ? 'received_at.asc,id.asc,allocation.asc' : 'received_at.asc,id.asc')

export function createPaymentRepository({ request = sbFetch } = {}) {
  const readLedger = createLedgerReader()
  return {
    // Ledger LINES received in [fromIso, toIso). { available: false } when the
    // ledger is not deployed; any other failure is the caller's to show.
    async getRange(businessId, fromIso, toIso) {
      try {
        const rows = await readLedger((table, isView) => pagedQuery(request,
          `${table}?business_id=eq.${businessId}&received_at=gte.${fromIso}&received_at=lt.${toIso}&order=${ledgerOrder(isView)}&select=*`))
        return { available: true, rows }
      } catch (e) {
        if (isMissingObject(e)) return { available: false, rows: [] }
        throw e
      }
    },

    // Whether this database can correct the amount received (carehub_20270429): only then does the ledger view name the
    // amount first recorded. Any other failure is the caller's.
    async canCorrectAmounts(businessId) {
      try {
        await request(`${LEDGER_VIEW}?business_id=eq.${businessId}&select=original_amount&limit=1`)
        return true
      } catch (e) {
        if (isMissingObject(e) || /original_amount/.test(String(e?.message || ''))) return false
        throw e
      }
    },

    // One sale's PAYMENTS, oldest first, each with its effective method and `allocations`.
    async getForSale(businessId, saleId) {
      const rows = await readLedger((table, isView) => request(`${table}?business_id=eq.${businessId}&sale_id=eq.${saleId}&order=${ledgerOrder(isView)}&select=*`))
      return groupPaymentLines(rows || [])
    },

    // The PAYMENTS of several sales (a customer's credit account), oldest first, 100 sale ids per request.
    async getForSales(businessId, saleIds) {
      const ids = [...new Set((saleIds || []).map(String).filter((id) => /^[0-9a-f-]{36}$/i.test(id)))]
      const rows = []
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100).join(',')
        rows.push(...(await readLedger((table, isView) => pagedQuery(request, `${table}?business_id=eq.${businessId}&sale_id=in.(${chunk})&order=${ledgerOrder(isView)}&select=*`))))
      }
      return groupPaymentLines(rows).sort((a, b) => String(a.received_at || '').localeCompare(String(b.received_at || '')))
    },

    // One payment on a customer's credit account, applied to the given open credit sales oldest first, each through
    // record_sale_payment (cashier, shift, sale and debt), all or nothing (record_customer_payment, carehub_20270117).
    // Returns { amount, allocations: [{ sale_id, txn_no, amount, balance }], balance }.
    async recordAccountPayment(businessId, saleIds, amount, method) {
      return rpc(request, 'record_customer_payment', { p_business_id: businessId, p_sale_ids: saleIds, p_amount: amount, p_method: method })
    },

    // Everything taken or refunded during one shift: the close-shift preview
    // of expected cash. The server recomputes it on close; this is a preview.
    // LINES, so a payment corrected off Cash is not counted as cash.
    async getForShift(businessId, shiftId) {
      return readLedger((table, isView) => pagedQuery(request, `${table}?business_id=eq.${businessId}&shift_id=eq.${shiftId}&order=${ledgerOrder(isView)}&select=*`))
    },

    // A credit collection: the ledger row, the sale and its debt move together
    // in one transaction. The server clamps to what is outstanding and returns
    // { applied, amount_paid, balance }.
    async recordCollection(saleId, amount, method) {
      return rpc(request, 'record_sale_payment', { p_sale_id: saleId, p_amount: amount, p_method: method })
    },

    // Owner only, enforced by the database. `returns` ([{ product_id, qty }])
    // puts those items back into stock in the same transaction as the money
    // (carehub_20270301_refund_returns_stock); without it the refund is money
    // only. `requestKey` (one per refund attempt) makes a retry or a double tap
    // return the first refund instead of recording a second. Returns
    // { payment_id, refunded, refunded_total, returned: [{ product_id, name, qty }], replayed }.
    async refund(saleId, amount, method, reason, { returns = [], requestKey = null } = {}) {
      const body = { p_sale_id: saleId, p_amount: amount, p_method: method, p_reason: reason }
      if (returns.length) body.p_returns = returns
      if (requestKey) body.p_request_key = requestKey
      return rpc(request, 'refund_sale', body)
    },

    // Units earlier refunds put back into stock for one sale: the stock ledger
    // rows refund_sale wrote (return_restock, source sale_refund). The refund
    // form subtracts them so an item can never be returned twice.
    async getReturned(businessId, saleId) {
      return request(`stock_movements?business_id=eq.${businessId}&source_type=eq.sale_refund&source_id=eq.${saleId}&movement_type=eq.return_restock&select=product_id,quantity,source_line_id,created_at&order=created_at.asc`)
    },

    // Items returned on this sale's refunds with their condition (carehub_20270319). { conditionsSupported: false }
    // with the restock movements when that table is not deployed yet: the refund form then offers no condition,
    // because the older refund_sale would put every returned item back into stock.
    async getReturnLines(businessId, saleId) {
      try {
        const rows = await request(`sale_return_lines?business_id=eq.${businessId}&sale_id=eq.${saleId}&select=product_id,product_name,qty,condition,disposition,refund_payment_id,created_at&order=created_at.asc`)
        return { conditionsSupported: true, rows: rows || [] }
      } catch (e) {
        if (!isMissingObject(e)) throw e
        return { conditionsSupported: false, rows: (await this.getReturned(businessId, saleId)) || [] }
      }
    },
  }
}

export function createShiftRepository({ request = sbFetch } = {}) {
  return {
    // The caller's own open shift in this business, if any.
    async getOpen(businessId, userId) {
      if (!userId) return { available: true, shift: null }
      try {
        const rows = await request(`pos_shifts?business_id=eq.${businessId}&opened_by=eq.${userId}&closed_at=is.null&select=*`)
        return { available: true, shift: (rows || [])[0] || null }
      } catch (e) {
        if (isMissingObject(e)) return { available: false, shift: null }
        throw e
      }
    },

    // Shifts that overlap [fromIso, toIso): opened before the end, and either
    // still open or closed after the start.
    async getRange(businessId, fromIso, toIso) {
      try {
        const rows = await request(
          `pos_shifts?business_id=eq.${businessId}&opened_at=lt.${toIso}&or=(closed_at.gte.${fromIso},closed_at.is.null)&order=opened_at.desc&select=*`)
        return { available: true, rows: rows || [] }
      } catch (e) {
        if (isMissingObject(e)) return { available: false, rows: [] }
        throw e
      }
    },

    async open(businessId, openingFloat) {
      return rpc(request, 'open_pos_shift', { p_business_id: businessId, p_opening_float: openingFloat })
    },

    // The server computes expected cash and returns { expected_cash,
    // counted_cash, difference }.
    async close(shiftId, countedCash, note) {
      return rpc(request, 'close_pos_shift', { p_shift_id: shiftId, p_counted_cash: countedCash, p_note: note || null })
    },

    // Payment-method corrections made AFTER these shifts closed (carehub_20270411): a closed shift keeps the expected
    // and counted cash of its close, and each such correction is a post-close adjustment shown beside it
    // (cash_delta: the change to that shift's expected cash). [] where corrections are not deployed yet.
    async getPostCloseAdjustments(businessId, shiftIds) {
      const ids = [...new Set((shiftIds || []).map(String).filter((id) => /^[0-9a-f-]{36}$/i.test(id)))]
      const rows = []
      try {
        for (let i = 0; i < ids.length; i += 100) {
          rows.push(...(await pagedQuery(request, `sale_payment_method_corrections?business_id=eq.${businessId}&shift_id=in.(${ids.slice(i, i + 100).join(',')})&after_shift_close=eq.true&order=created_at.asc,id.asc&select=id,sale_id,payment_id,payment_kind,payment_amount,from_method,to_method,cash_delta,shift_id,reason,staff_name,created_at`)))
        }
      } catch (e) {
        if (isMissingObject(e)) return []
        throw e
      }
      return rows
    },
  }
}

export const paymentRepository = createPaymentRepository()
export const shiftRepository = createShiftRepository()
