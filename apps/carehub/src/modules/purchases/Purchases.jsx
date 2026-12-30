import { useState, useEffect, useRef, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Truck, CreditCard, Hourglass, Search, History, CheckCircle, Pencil, Trash2, RotateCcw, Upload, Download, Receipt } from 'lucide-react'
import { purchaseRepository } from './repositories'
import { useQueryParamAction } from '../../hooks/useQueryParamAction'
// Recording a purchase composes three aggregates (the purchase record, inventory
// replenishment through the stock ledger, and the debt raised by any shortfall):
// recordPurchase.js, shared with the bulk upload.
import { fmt, fmtDate, todayDate } from '../../lib/utils'
import { blankItem, isBlankItem } from './lineItems'
import { usePersistentDraft } from '../../hooks/usePersistentDraft'
import { useAuth } from '../../providers/AuthProvider'
import { upsertProducts } from '../inventory/productListState'
import { PurchasePaymentModal, purchaseStatus, purchaseMoney, PURCHASE_PAYMENT_FILTERS } from './SupplierPayments'
import PaymentActivity from './PaymentActivity'
import SupplierAccounts from './SupplierAccounts'
import PurchaseDetailModal from './PurchaseDetail'
import BulkPriceUpdateModal from '../pricing/BulkPriceUpdateModal'
import EditPurchaseModal from './EditPurchase'
import PurchaseHistory from './PurchaseHistory'
import PurchaseForm, { formLineProblems } from './PurchaseForm'
import PurchaseOrders from './PurchaseOrders'
import { orderItemsFromForm, orderRequestKey } from './purchaseOrders'
import { businessDate } from '../../lib/businessDay'
import { useProductCategories } from '../inventory/hooks/useProductCategories'
import { useSupplierDirectory, useProductInsights, invalidateAfterPurchaseStock } from './hooks'
import { PendingInventorySync, InventorySyncLines, RecordedPurchaseSummary } from './components/InventorySync'
import { useSuppliers, keys as queryKeys } from '../../hooks/queries'
import { recordPurchase, resolveExistingProduct, newPurchaseRequestKey, purchaseResultNotes } from './recordPurchase'
import { usePlanGate } from '../../hooks/usePlanGate'
import { restrictedMessage } from '../../lib/planStatus'
import { isMissingObject, refusalMessage } from '../../lib/dbErrors'
import { periodBounds, ALL_TIME, PAYMENT_PRESETS, PRESETS } from '../../lib/datePeriods'
import PeriodFilter from '../../components/PeriodFilter'
import SelectionBar from '../../components/SelectionBar'
import BulkDeleteModal from '../../components/BulkDeleteModal'
import RecentlyDeletedModal from '../../components/RecentlyDeletedModal'
import PurchaseBulkEditModal from './components/PurchaseBulkEditModal'
import PurchaseImportModal from './components/PurchaseImportModal'
import PurchaseExportModal from './components/PurchaseExportModal'
import { duplicateKey } from './purchaseImport'
import { exportPurchases } from './purchaseExport'
import { auditRepository } from '../audit/repositories'
import { runPurchaseBulkEdit, purchaseKeptText, purchaseLabel } from './purchaseBulkEdit'
import { fetchPurchasePage, purchaseListTotal } from './listPaging'
import { Pager } from '@care-ecosystem/design-system/components/ui'
import { theme } from '../../styles/theme'
import { Card, StatCard, SectionHead, Modal, ConfirmDialog, Pill, GhostBtn, TealBtn, RedBtn, Loading, Empty, ErrorState, useToast, Toast } from '../../components/ui'

const { tealDeep, tealMist, navy, gray600, gray500, gray400, gray100, gray50, border, danger, warning, warningBg, success } = theme

// The list's default rows per page; the Pager under it offers 25, 50, 100, 200, a custom number and All.
const PAGE_SIZE = 50

export const EMPTY_TOTALS = { purchase_count: 0, total_amount: 0, total_paid: 0, total_owed: 0 }

// Which date the period on the list applies to: when the goods were supplied, or when a payment was made
// (carehub_20270420).
export const DATE_BASES = [['supply', 'Supply date'], ['payment', 'Payment date']]
// The purchases' own total. A database without total_amount (before carehub_20270131) gives paid + owed, which is
// the same figure: every purchase stores balance = total - paid.
export const totalAmount = (t) => Number(t?.total_amount ?? (Number(t?.total_paid) || 0) + (Number(t?.total_owed) || 0)) || 0

// A restore that could not put some purchases back (a product or batch they stocked was deleted since).
function describePurchaseRestore(r) {
  if (!r?.skipped_stock) return ''
  const names = (r.skipped || []).map(x => x.name + (x.product ? ' (' + x.product + ')' : '')).join(', ')
  return `${r.skipped_stock} not restored because a product or batch they stocked is gone${names ? ': ' + names : ''}.`
}

const blankForm = () => ({ supplier: '', supplierPhone: '', supplyDate: todayDate(), dueDate: '', amountPaid: '', notes: '', items: [blankItem()] })
// The draft holds the form AND whether it was open, so a tab the browser
// discarded in the background reopens exactly where the user left it. `requestKey` identifies this purchase to the
// database until it is saved: Save pressed again after a lost answer returns the purchase already recorded instead of
// recording it twice (record_purchase). `recordedAs` is set only by the previous recording path (a database without
// record_purchase) when the purchase was saved but some stock did not reach Inventory: the draft is then kept, locked
// to that purchase, so it can be retried and never recorded a second time.
const blankDraft = () => ({ open: false, form: blankForm(), requestKey: newPurchaseRequestKey(), recordedAs: null })
const formHasContent = (form) => !!(String(form.supplier || '').trim() || form.amountPaid || form.dueDate || String(form.notes || '').trim() || form.items.some(i => !isBlankItem(i)))

// `products`/`setProducts`/`catalog` are the dashboard's shared catalog
// (inventory/hooks/useProductCatalog.js). Purchased items are matched against
// it, and the stock and products a purchase changes are written back into it,
// so Inventory and POS show the new stock at once without a re-download.
export default function Purchases({ brand, role, perms, products = [], setProducts, catalog, staffName }) {
  const { auth } = useAuth() || {}
  const [purchases, setPurchases] = useState([])
  // 'purchases' (the list), 'orders' (saved before delivery, carehub_20270419), 'history' (every purchase line, with
  // spending analytics) or 'suppliers' (totals and payment history per supplier).
  const [view, setView] = useState('purchases')
  // The purchase whose Edit dialog is open.
  const [editing, setEditing] = useState(null)
  // The purchase whose "Record payment" dialog is open.
  const [paying, setPaying] = useState(null)
  const [repricing, setRepricing] = useState(null)
  // The purchase opened as a supplier invoice (PurchaseDetailModal).
  const [viewing, setViewing] = useState(null)
  // Opened from the Owner's activity feed: ?purchase=<id> shows that invoice,
  // ?view=suppliers the supplier balances.
  useQueryParamAction('purchase', async (id) => {
    try {
      const p = await purchaseRepository.getById(id, brand.id)
      if (p) setViewing(p)
    } catch (e) { console.error('[purchases] could not open purchase', id, e?.message) }
  }, !!brand?.id)
  useQueryParamAction('view', (v) => { if (v === 'suppliers') setView('suppliers') })
  const inventory = products
  // Matching a purchase against a half-loaded catalog would create duplicates.
  const inventoryStatus = catalog?.status || 'ready'
  const catalogLoading = inventoryStatus === 'loading' || inventoryStatus === 'error'
  const [loading, setLoading] = useState(true)
  // A failed load used to be swallowed and shown as "No purchases recorded"
  // with zero totals, which hid a broken get_purchases_page for every business.
  const [loadError, setLoadError] = useState('')
  // The page of the list shown and its rows per page (Pager), the number of purchases in the list for the range, and
  // a page being fetched while the current rows stay on screen. Replaces "Load more", which only ever added 50.
  const [listPage, setListPage] = useState(0)
  const [listSize, setListSize] = useState(PAGE_SIZE)
  const [listTotal, setListTotal] = useState(0)
  const [pageLoading, setPageLoading] = useState(false)
  // Only the latest request may fill the list: a slow page must not land over a newer one.
  const loadSeq = useRef(0)
  const [search, setSearch] = useState('')
  const [period, setPeriod] = useState(ALL_TIME)
  const [supplierFilter, setSupplierFilter] = useState('')
  // Paid / Partially paid / Unpaid ('' = every purchase), applied by the database (carehub_20270412).
  const [paymentFilter, setPaymentFilter] = useState('')
  // Set when the database predates the payment filter: the select is turned off and says why.
  const [paymentFilterUnavailable, setPaymentFilterUnavailable] = useState(false)
  // Whether the period is by supply date or by payment date (carehub_20270420). A database without it cannot filter
  // by payment date: the choice goes back to supply date and says so.
  const [dateBasis, setDateBasis] = useState('supply')
  const [paidDateUnavailable, setPaidDateUnavailable] = useState(false)
  const paidDateUnavailableRef = useRef(false)
  // Set when the database predates the date / supplier filters and the list
  // was loaded without them (carehub_20261229 not applied yet).
  const [filtersUnavailable, setFiltersUnavailable] = useState(false)
  const [totals, setTotals] = useState(EMPTY_TOTALS)
  // 'list': the figures describe the purchases listed (same period, supplier, search). 'all': the database predates
  // filtered totals (carehub_20270131 not applied), so they are all purchases and say so.
  const [totalsScope, setTotalsScope] = useState('list')
  const [saving, setSaving] = useState(false)
  // What the last purchase recorded added to Inventory, shown above the list until closed.
  const [lastRecorded, setLastRecorded] = useState(null)
  const [showErrors, setShowErrors] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const formRef = useRef(null)
  const { msg, type, actionLabel, onAction, show: showToast } = useToast()
  const plan = usePlanGate(showToast)
  const directory = useSupplierDirectory(brand?.id)
  // Phones on file per supplier (Supplier summary's records), shown beside Record Purchase's optional phone field.
  const supplierRecords = useSuppliers(brand?.id)
  const supplierPhones = useMemo(() => new Map((supplierRecords.data?.rows || []).filter(s => String(s.phone || '').trim()).map(s => [s.supplier_key, s.phone])), [supplierRecords.data])
  // The Owner always; another role only when granted "Edit purchases". The
  // database checks again (can_edit_purchases), so this only decides what is
  // offered.
  const canEditPurchases = role === 'Owner' || !!perms?.canEditPurchases
  // Deleting takes stock back and removes payments and the debt with the purchase: the Owner, or a role allowed both
  // to delete and to edit purchases (delete_purchases checks the same).
  const canDeletePurchases = canEditPurchases && (role === 'Owner' || !!perms?.canDelete)
  // Exports carry costs: the Owner, or a role allowed to export (record_export_audit checks the same and refuses
  // anyone else before the file is saved).
  const canExport = role === 'Owner' || !!perms?.canExportReports
  const [showImport, setShowImport] = useState(false)
  const [showExport, setShowExport] = useState(false)

  // The Record Purchase form is kept on this device as it is typed, scoped per
  // business AND per staff member: on a shared till one person's half-entered
  // delivery is never shown to (or saved by) someone else.
  const draftKey = brand?.id ? 'purchase_' + brand.id + '_' + (auth?.staff?.id || 'owner') : null
  const [draft, setDraft, { clear: clearDraft, restoredAt }] = usePersistentDraft(draftKey, blankDraft, {
    isEmpty: d => !d.open && !formHasContent(d.form),
  })
  const form = draft.form
  const showAdd = draft.open
  const recordedAs = draft.recordedAs || null
  const hasDraft = formHasContent(form)
  // Earlier purchases of each product, fetched once while the form is open.
  const insights = useProductInsights(brand?.id, showAdd)
  const productCategories = useProductCategories(brand?.id, inventory)
  const canReprice = !!perms?.canEditPrice
  // A line for an item not yet in Inventory creates the product: "Add products" (the database refuses it otherwise,
  // carehub_20270304). Checked before anything is saved, like an expired plan.
  const canAddProducts = role === 'Owner' || !!perms?.canAddProducts

  const setForm = (updater) => setDraft(d => ({ ...d, form: typeof updater === 'function' ? updater(d.form) : updater }))

  const { from: periodFrom, to: periodTo, label: periodLabel } = periodBounds(period)
  const byPayment = dateBasis === 'payment' && !paidDateUnavailable
  // The period in a sentence ("week of 14 Dec 2026 to 20 Dec 2026").
  const periodWords = periodLabel.replace(/^[A-Z]/, (c) => c.toLowerCase())
  // What the figures above the list cover, in words; the same selection as the list and History & analytics.
  const paymentLabel = paymentFilterUnavailable ? '' : (PURCHASE_PAYMENT_FILTERS.find(([k]) => k === paymentFilter) || [])[1] || ''
  const totalsLabel = totalsScope === 'all'
    ? 'All purchases'
    : [byPayment ? (period.mode === 'all' ? 'With any payment' : 'Paid ' + periodWords) : periodLabel,
        supplierFilter ? (directory.suppliers.find(s => s.key === supplierFilter)?.name || supplierFilter) : '', paymentLabel, search ? '"' + search + '"' : ''].filter(Boolean).join(' · ')
  // A new search, period or supplier starts again from the first page with the full loading state; a new page or
  // rows per page keeps the rows on screen until the next ones arrive. Marks are for the rows shown, so they are
  // cleared with the page (a purchase marked on another page is never edited or deleted unseen).
  const filterKey = [brand?.id, periodFrom, periodTo, supplierFilter, paymentFilter, search, byPayment ? 'paid' : 'supplied'].join('|')
  const lastFilterKey = useRef(null)
  const freshList = useRef(false)
  useEffect(() => {
    if (lastFilterKey.current !== filterKey) {
      lastFilterKey.current = filterKey
      freshList.current = true
      if (listPage !== 0) { setListPage(0); return }
    }
    const fresh = freshList.current
    freshList.current = false
    setMarked(new Set())
    load({ keepRows: !fresh })
  }, [filterKey, listPage, listSize])

  function openForm() { setDraft(d => ({ ...d, open: true })) }

  // Closing never throws work away: the draft stays on this device until it
  // is saved or explicitly discarded.
  function closeForm() {
    setDraft(d => ({ ...d, open: false }))
    if (hasDraft) showToast('Draft kept on this device. Resume it anytime.', { type: 'info' })
  }

  function discardDraft() {
    setConfirmDiscard(false)
    setShowErrors(false)
    clearDraft()
    showToast('Draft discarded.', { type: 'info' })
  }

  const filtersUnavailableRef = useRef(false)
  const paymentUnavailableRef = useRef(false)
  // The list's selection as getPage takes it. By payment date, a purchase is listed when at least one valid payment is
  // dated in the period, whenever it was supplied; by supply date, when it was supplied in the period.
  const pageFilters = () => {
    const payment = paymentFilter && !paymentUnavailableRef.current ? { paymentStatus: paymentFilter } : {}
    if (filtersUnavailableRef.current) return { search, ...payment }
    const base = { search, supplierKey: supplierFilter, ...payment }
    // "All time" by payment date: any payment up to today (none can be dated later), so a purchase never paid is not listed.
    if (dateBasis === 'payment' && !paidDateUnavailableRef.current) return { ...base, paidFrom: periodFrom, paidTo: periodTo || (periodFrom ? null : businessDate()) }
    return { ...base, from: periodFrom, to: periodTo }
  }

  // A database without the payment filter (carehub_20270412 not applied) answers "function not found" when a status
  // is sent. The status is then dropped (never the date and supplier filters) and the select says why, rather than
  // listing every purchase under a "Paid" heading.
  // `sent` are the filters the failed call carried (the list and the totals are asked together, so both can fail).
  function paymentFilterMissing(e, sent) {
    if (!isMissingObject(e) || !sent?.paymentStatus) return false
    if (!paymentUnavailableRef.current) console.warn('[purchases] payment status filter not deployed yet; listing without it')
    paymentUnavailableRef.current = true
    setPaymentFilterUnavailable(true)
    setPaymentFilter('')
    return true
  }
  // The same for the payment-date period (carehub_20270420): checked first, because a database with the status filter
  // but without payment dates answers "function not found" for the paid-on parameters alone. The period then applies
  // to the supply date again and says why.
  function paidDateMissing(e, sent) {
    if (!isMissingObject(e) || !(sent?.paidFrom || sent?.paidTo)) return false
    if (!paidDateUnavailableRef.current) console.warn('[purchases] payment-date filter not deployed yet; filtering by supply date')
    paidDateUnavailableRef.current = true
    setPaidDateUnavailable(true)
    setDateBasis('supply')
    return true
  }

  // The list for the period and supplier chosen. A database without the
  // filters (migration not applied yet) answers "function not found": the list
  // is then loaded unfiltered and the filters say why they do nothing.
  async function fetchPage({ offset, limit }) {
    const sent = pageFilters()
    try {
      return await purchaseRepository.getPage(brand.id, { ...sent, offset, limit })
    } catch (e) {
      if (paidDateMissing(e, sent) || paymentFilterMissing(e, sent)) return fetchPage({ offset, limit })
      if (!isMissingObject(e) || filtersUnavailableRef.current) throw e
      console.warn('[purchases] date and supplier filters not deployed yet; listing without them')
      filtersUnavailableRef.current = true
      setFiltersUnavailable(true)
      return purchaseRepository.getPage(brand.id, { search, offset, limit })
    }
  }

  // The figures above the list, for the same selection as the list. A database without filtered totals
  // (carehub_20270131 not applied) answers "function not found" for the filtered call: the all-time figures are
  // shown instead, labelled as such, rather than figures that silently disagree with the list.
  async function fetchTotals() {
    const f = pageFilters()
    const filtered = !!(f.search || f.from || f.to || f.supplierKey || f.paymentStatus || f.paidFrom || f.paidTo)
    try {
      const rows = await purchaseRepository.getTotals(brand.id, f)
      setTotalsScope('list')
      return rows
    } catch (e) {
      if (paidDateMissing(e, f) || paymentFilterMissing(e, f)) return fetchTotals()
      if (!filtered || !isMissingObject(e)) throw e
      console.warn('[purchases] filtered totals not deployed yet; showing all purchases')
      setTotalsScope('all')
      return purchaseRepository.getTotals(brand.id)
    }
  }

  // `keepRows`: a page change keeps the current rows on screen (dimmed) instead of the full loading state.
  async function load({ keepRows = false } = {}) {
    if (!brand?.id) return
    const seq = ++loadSeq.current
    if (keepRows) setPageLoading(true)
    else { setLoading(true); setPurchases([]) }
    setLoadError('')
    try {
      const [page, totalData] = await Promise.all([
        fetchPurchasePage(fetchPage, { page: listPage, size: listSize }),
        fetchTotals(),
      ])
      if (seq !== loadSeq.current) return
      const counted = totalData?.[0]?.purchase_count
      // The page asked for no longer exists (its last purchases were deleted): show the one before it.
      if (page.rows.length === 0 && listPage > 0) {
        setListPage(p => Math.max(0, p - 1))
        return
      }
      setPurchases(page.rows)
      setListTotal(purchaseListTotal({ rows: page.rows, start: page.start, size: listSize, counted }))
      setTotals(totalData?.[0] || EMPTY_TOTALS)
    } catch (e) {
      if (seq !== loadSeq.current) return
      console.error('[purchases] load failed:', e)
      setLoadError(e?.message?.startsWith('Session expired') ? e.message : "We couldn't load your purchases. Check your connection and try again.")
    } finally {
      if (seq === loadSeq.current) { setLoading(false); setPageLoading(false) }
    }
  }

  // ── Bulk actions: mark purchases, edit their headers together, delete them (stock taken back; restorable) ─────
  const [marked, setMarked] = useState(() => new Set())
  const [showBulkEdit, setShowBulkEdit] = useState(false)
  const [showBulkDelete, setShowBulkDelete] = useState(false)
  const [showDeleted, setShowDeleted] = useState(false)
  const canMark = canEditPurchases
  const markedPurchases = purchases.filter(p => marked.has(p.id))
  const allShownMarked = purchases.length > 0 && purchases.every(p => marked.has(p.id))
  const toggleMarked = (id) => setMarked(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })
  useEffect(() => { setMarked(new Set()) }, [brand?.id])
  const queryClient = useQueryClient()
  // What a single edit refreshes (useEditPurchase): supplier totals and history, Debts, Reports.
  const refreshRelated = () => { for (const prefix of ['purchases', 'debts', 'reports']) queryClient.invalidateQueries({ queryKey: [prefix] }) }
  const supplierNames = useMemo(() => (directory.suppliers || []).map(s => s.name).filter(Boolean), [directory.suppliers])

  async function runPurchaseUpdates(groups, onProgress, reason) {
    const labels = Object.fromEntries(purchases.map(p => [p.id, purchaseLabel(p)]))
    const r = await runPurchaseBulkEdit(groups, (ids, updates) => purchaseRepository.bulkEdit(brand.id, ids, updates, { reason, staffName }), { onProgress, labels })
    if (r.saved.length) {
      const byId = new Map(r.saved.map(x => [String(x.id), x]))
      const pick = (x) => ({ supplier_name: x.supplier_name, supply_date: x.supply_date, due_date: x.due_date, notes: x.notes, edit_count: x.edit_count, edited_at: x.edited_at })
      setPurchases(prev => prev.map(x => (byId.has(String(x.id)) ? { ...x, ...pick(byId.get(String(x.id))) } : x)))
      refreshRelated()
    }
    if (r.failed.length) console.error('[purchases] bulk edit: some updates failed', r.failed.map(f => f.message))
    else console.info('[purchases] bulk edit saved', { purchases: r.saved.length, notes: r.notes.length })
    return r
  }
  async function deleteMarked() {
    const r = await purchaseRepository.deleteMany(brand.id, markedPurchases.map(p => p.id))
    console.info('[purchases] deleted', { deleted: r.deleted, kept: (r.kept || []).length })
    setMarked(new Set())
    if (r.deleted > 0) { load(); catalog?.reload?.(); refreshRelated() }
    return r
  }
  async function restoreDeletion(deletionId) {
    try {
      const r = await purchaseRepository.restoreDeleted(brand.id, deletionId)
      load(); catalog?.reload?.(); refreshRelated()
      showToast(`${r.restored} purchase${r.restored === 1 ? '' : 's'} restored, stock put back.${describePurchaseRestore(r) ? ' ' + describePurchaseRestore(r) : ''}`, { type: r.skipped_stock ? 'warning' : 'success' })
      return r
    } catch (e) {
      showToast(e?.message || 'Could not restore. Please try again.', { type: 'error' })
      throw e
    }
  }

  // ── Bulk upload (purchaseImport.js) and export (purchaseExport.js) ──────────────────────────────────────────
  // Purchases already recorded in the file's supply dates, to spot a file uploaded twice.
  async function loadExistingKeys({ from, to }) {
    const rows = await purchaseRepository.getAllPages(brand.id, { from, to })
    return new Set(rows.map(p => duplicateKey(p.supplier_name, p.supply_date || String(p.created_at || '').slice(0, 10), p.total_cost)))
  }
  function onImportDone(r) {
    const changed = r.recorded.flatMap(x => x.result?.changedRows || [])
    if (changed.length && setProducts) setProducts(prev => upsertProducts(prev, changed))
    if (r.recorded.length) { load(); invalidateAfterPurchaseStock(queryClient) }
  }
  // A retry or dismissal of stock that did not reach Inventory: the products as stored now go into the shared
  // catalogue, and the list reloads.
  function onInventorySynced(r) {
    const rows = Array.isArray(r?.products) ? r.products : []
    if (rows.length && setProducts) setProducts(prev => upsertProducts(prev, rows))
    load()
  }
  async function exportList(format) {
    if (!plan.allow('exporting')) return false
    let purchasesToExport
    try {
      purchasesToExport = await purchaseRepository.getAllForExport(brand.id, pageFilters())
    } catch (e) {
      console.error('[purchases] export: load failed:', e)
      showToast('Could not load the purchases to export. Check your connection and try again.', { type: 'error' })
      return false
    }
    if (!purchasesToExport.length) { showToast('There are no purchases to export for these filters.', { type: 'warning' }); return false }
    let audit = { status: 'failed' }
    try {
      const saved = await exportPurchases(format, purchasesToExport, {
        beforeDownload: async (rowCount) => {
          audit = await auditRepository.recordExport(brand.id, {
            exportType: 'purchases.' + format,
            rowCount,
            // The search term itself is not stored, only that one was applied.
            filters: { from: periodFrom || null, to: periodTo || null, date_basis: byPayment ? 'payment' : 'supply', supplier: supplierFilter || null,
              payment_status: (!paymentUnavailableRef.current && paymentFilter) || null, search_applied: !!search.trim(), purchases: purchasesToExport.length },
          })
          return audit.status !== 'refused'
        },
      })
      const n = purchasesToExport.length + ' purchase' + (purchasesToExport.length === 1 ? '' : 's')
      if (!saved) showToast('Your role is not allowed to export data.', { type: 'error' })
      else if (audit.status !== 'recorded') {
        console.warn('[purchases] export audit record not saved:', audit.status)
        showToast(`Exported ${n}, but the audit record could not be saved.`, { type: 'warning' })
      } else showToast(`Exported ${n}.`, { type: 'success' })
      return saved
    } catch (e) {
      console.error('[purchases] export failed:', e)
      showToast('Could not export: ' + (e?.message || 'unknown error'), { type: 'error' })
      return false
    }
  }
  const exportScope = (() => {
    const parts = []
    if (supplierFilter) parts.push('from ' + (directory.suppliers.find(x => x.key === supplierFilter)?.name || 'this supplier'))
    if (paymentLabel) parts.push('that are ' + paymentLabel.toLowerCase())
    if (period.mode !== 'all' && !filtersUnavailable) parts.push(byPayment ? 'with a payment dated ' + periodWords : 'for ' + periodLabel.toLowerCase())
    else if (byPayment) parts.push('with any payment')
    if (search.trim()) parts.push('matching "' + search.trim() + '"')
    return parts.length ? 'the purchases ' + parts.join(' ') : 'all your purchases'
  })()

  // Every line the user has started. A started line that is incomplete blocks
  // the save (lineItems.itemProblems): it used to be dropped silently with a
  // "success" toast. Fully blank lines are ignored.
  const startedItems = form.items.filter(i => !isBlankItem(i))
  const problemLines = formLineProblems(form, inventory)

  const resolveExisting = (line) => resolveExistingProduct(inventory, line)

  async function save() {
    if (saving) return
    if (!String(form.supplier || '').trim()) { setShowErrors(true); showToast('Please enter the supplier name.', { type: 'warning' }); return }
    if (catalogLoading) { showToast('Your products are still loading. Try again in a moment so items match your existing products.', { type: 'warning' }); return }
    if (startedItems.length === 0) { showToast('Enter at least one item with a name, quantity and unit cost.', { type: 'warning' }); return }
    if (problemLines.length > 0) {
      setShowErrors(true)
      const nums = problemLines.map(x => x.idx + 1)
      showToast((nums.length === 1 ? 'Line ' : 'Lines ') + nums.join(', ') + (nums.length === 1 ? ' needs' : ' need') + ' attention: see the highlighted fields.', { type: 'warning' })
      const first = problemLines[0]
      formRef.current?.focusLine(form.items[first.idx].id, Object.keys(first.problems)[0])
      return
    }
    // An expired (restricted) plan still records purchases that restock products already in stock, but cannot create
    // new products (the database refuses them); say which lines before anything is saved, not halfway through.
    if (plan.restricted) {
      const newNames = [...new Set(startedItems.filter(i => !resolveExisting(i)).map(i => i.name.trim()))]
      if (newNames.length) {
        showToast(restrictedMessage('adding new products') + ' Remove or rename these lines to match products you already stock: ' + newNames.join(', ') + '.', { type: 'warning' })
        return
      }
    }
    if (!canAddProducts) {
      const newNames = [...new Set(startedItems.filter(i => !resolveExisting(i)).map(i => i.name.trim()))]
      if (newNames.length) {
        setShowErrors(true)
        showToast('You are not allowed to add new products, so ' + (newNames.length === 1 ? 'this item is' : 'these items are') + ' not in your Inventory: ' + newNames.join(', ') + '. Use the name of a product you already stock, or ask the Owner to add it (or for the "Add products" permission). Nothing was saved.', { type: 'warning', duration: 10000 })
        return
      }
    }
    setSaving(true)
    // The same reference for every attempt at this purchase, kept with the draft (on this device) until it is saved.
    const requestKey = draft.requestKey || newPurchaseRequestKey()
    if (!draft.requestKey) setDraft(d => ({ ...d, requestKey }))
    const supplier = String(form.supplier || '').trim()
    try {
      const r = await recordPurchase({ businessId: brand.id, form, inventory, canReprice, requestKey })
      // One update to the shared catalogue with the rows the database returned, then everything that shows stock,
      // purchases, debts or reports refreshes.
      if (r.changedRows.length > 0 && setProducts) setProducts(prev => upsertProducts(prev, r.changedRows))
      invalidateAfterPurchaseStock(queryClient)
      if (r.phone === 'saved' || r.phone === 'kept') queryClient.invalidateQueries({ queryKey: queryKeys.suppliers(brand.id) })
      const notes = purchaseResultNotes(r)
      if (!r.complete) {
        // Only the previous path (a database without record_purchase) saves a purchase whose stock did not all
        // arrive. Nothing is cleared: the draft is locked to that purchase, with Retry, so it is never recorded twice.
        setDraft(d => ({ ...d, recordedAs: { purchaseId: r.purchaseId, supplier, failed: r.failedLines || [] } }))
        showToast('Purchase saved, but stock for ' + (r.failedLines || []).map(f => f.name).join(', ') + ' did not reach Inventory. Do not record it again: use Retry inventory sync on the form.', { type: 'warning', duration: 12000 })
      } else {
        setLastRecorded({ ...r, supplier, notes })
        const warn = r.debtFailed || r.costFailed?.length > 0 || r.pricesSkipped?.length > 0 || r.phone === 'failed' || r.phone === 'unavailable'
        showToast((r.replayed ? 'This purchase was already recorded. ' : 'Purchase recorded: ') + r.received.length + ' line' + (r.received.length === 1 ? '' : 's') + ' added to Inventory.' + (notes.length ? ' ' + notes.join(' ') : ''),
          { type: warn ? 'warning' : 'success', duration: warn ? 10000 : 6000 })
        setShowErrors(false)
        clearDraft()
      }
      load()
    } catch (e) {
      // Nothing was recorded (the database saves all of it or none of it): the entries stay, with the same reference.
      console.error('[purchases] save failed:', e)
      showToast((e?.message || 'Could not save the purchase. Please try again.') + ' Your entries are kept.', { type: 'error', duration: 10000 })
    }
    setSaving(false)
  }

  // "Save as draft (not received)": the purchase is kept in the database as awaiting delivery (save_purchase_order).
  // Nothing reaches stock, spend or the supplier's balance until it is received under Awaiting delivery. The same
  // checks as Save Purchase run first, so a draft can be received later without surprises.
  const [savingOrder, setSavingOrder] = useState(false)
  async function saveAsOrder() {
    if (saving || savingOrder) return
    if (!String(form.supplier || '').trim()) { setShowErrors(true); showToast('Please enter the supplier name.', { type: 'warning' }); return }
    if (catalogLoading) { showToast('Your products are still loading. Try again in a moment so items match your existing products.', { type: 'warning' }); return }
    if (startedItems.length === 0) { showToast('Enter at least one item with a name, quantity and unit cost.', { type: 'warning' }); return }
    if (problemLines.length > 0) {
      setShowErrors(true)
      const nums = problemLines.map(x => x.idx + 1)
      showToast((nums.length === 1 ? 'Line ' : 'Lines ') + nums.join(', ') + (nums.length === 1 ? ' needs' : ' need') + ' attention: see the highlighted fields.', { type: 'warning' })
      return
    }
    // A payment belongs to a received purchase (it reduces what is owed on it): it is entered when the goods arrive.
    if ((parseFloat(form.amountPaid) || 0) > 0) {
      setShowErrors(true)
      showToast('A purchase not yet received has nothing owed on it. Clear "Amount paid" and enter it when you receive the delivery.', { type: 'warning', duration: 9000 })
      return
    }
    let items
    try { items = orderItemsFromForm(form, inventory, canReprice) } catch (e) { showToast(e.message, { type: 'warning', duration: 9000 }); return }
    setSavingOrder(true)
    const requestKey = draft.requestKey || newPurchaseRequestKey()
    if (!draft.requestKey) setDraft(d => ({ ...d, requestKey }))
    try {
      const expected = form.supplyDate && form.supplyDate > businessDate() ? form.supplyDate : null
      const o = await purchaseRepository.saveOrder(brand.id, { requestKey: orderRequestKey(requestKey), supplier: String(form.supplier).trim(), expectedDate: expected, dueDate: form.dueDate || null, notes: form.notes || '', items })
      console.info('[purchases] saved as awaiting delivery', { order: o?.id, lines: items.length, replayed: !!o?.replayed })
      showToast('Saved as awaiting delivery. Nothing was added to stock: receive it under Awaiting delivery when the goods arrive.', { type: 'success', duration: 8000 })
      setShowErrors(false)
      clearDraft()
      queryClient.invalidateQueries({ queryKey: ['purchase-orders', brand.id] })
      setView('orders')
    } catch (e) {
      console.error('[purchases] save as draft failed:', e)
      const msg = isMissingObject(e)
        ? 'Saving before delivery becomes available once the latest CareHub database update is applied. Your entries are kept on this device.'
        : refusalMessage(e, 'Could not save the draft. Please try again.') + ' Your entries are kept.'
      showToast(msg, { type: 'error', duration: 10000 })
    }
    setSavingOrder(false)
  }
  // A delivery received under Awaiting delivery: the products it changed go into the shared catalogue, and everything
  // that shows stock, purchases, debts or reports refreshes.
  function onOrderReceived(answer) {
    const rows = Array.isArray(answer?.receipt?.products) ? answer.receipt.products : []
    if (rows.length && setProducts) setProducts(prev => upsertProducts(prev, rows))
    invalidateAfterPurchaseStock(queryClient)
    load()
  }

  const draftLines = startedItems.length
  const draftSummary = draftLines + ' item' + (draftLines === 1 ? '' : 's') + (String(form.supplier || '').trim() ? ' from ' + form.supplier.trim() : '')

  return (
    <div>
      <SectionHead title='Purchases' sub='Record supplier purchases and the payments you make on them' btn={hasDraft ? 'Resume draft' : '+ Record Purchase'} onBtn={openForm}
        extraBtns={[
          { label: 'Upload', icon: <Upload size={14} aria-hidden='true' />, onClick: () => setShowImport(true), disabled: catalogLoading, title: catalogLoading ? 'Wait for your products to load' : 'Upload purchases from Excel or CSV' },
          ...(canExport ? [{ label: 'Export', icon: <Download size={14} aria-hidden='true' />, onClick: () => setShowExport(true), title: 'Export purchases to Excel or CSV' }] : []),
          ...(canDeletePurchases ? [{ label: 'Recently deleted', icon: <RotateCcw size={14} aria-hidden='true' />, onClick: () => setShowDeleted(true) }] : []),
        ]} />

      <RecordedPurchaseSummary result={lastRecorded} onView={lastRecorded?.purchaseId ? () => setViewing({ id: lastRecorded.purchaseId }) : undefined} onClose={() => setLastRecorded(null)} />
      <PendingInventorySync brandId={brand?.id} onChanged={onInventorySynced} showToast={showToast} onOpenPurchase={(id) => setViewing({ id })} />

      {hasDraft && !showAdd && (
        <div role='status' style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', padding: '12px 16px', marginBottom: '16px', borderRadius: theme.radius.md, background: warningBg, border: `1px solid ${warning}` }}>
          <History size={18} color={warning} style={{ flexShrink: 0 }} aria-hidden='true' />
          <div style={{ flex: 1, minWidth: '180px' }}>
            <div style={{ fontSize: '13px', fontWeight: '800', color: theme.amberText }}>Unsaved purchase draft</div>
            <div style={{ fontSize: '12px', color: gray600, marginTop: '2px' }}>{draftSummary}. Kept on this device until you save or discard it.</div>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <GhostBtn onClick={() => setConfirmDiscard(true)}>Discard</GhostBtn>
            <TealBtn onClick={openForm}>Resume</TealBtn>
          </div>
        </div>
      )}

      {view !== 'payments' && (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: '12px', marginBottom: '20px' }}>
        <StatCard icon={<Truck />} label='Total Purchases' value={totals.purchase_count || 0} sub={totalsLabel} />
        <StatCard icon={<Receipt />} label='Total Amount' value={fmt(totalAmount(totals))} sub='Paid + balance owed' />
        <StatCard icon={<CreditCard />} label='Total Paid' value={fmt(Number(totals.total_paid) || 0)} sub='All payments on these purchases' />
        <StatCard icon={<Hourglass />} label='Balance Owed' value={fmt(Number(totals.total_owed) || 0)} alert={(Number(totals.total_owed) || 0) > 0} />
        {byPayment && period.mode !== 'all' && totals.period_paid != null && (
          <StatCard icon={<CreditCard />} label='Paid in period' value={fmt(Number(totals.period_paid) || 0)} sub={'Instalments dated ' + periodWords} />
        )}
      </div>
      )}

      <div role='tablist' aria-label='Purchases views' style={{ display: 'flex', gap: 24, borderBottom: `1px solid ${border}`, marginBottom: 16 }}>
        {[['purchases', 'Purchases'], ['orders', 'Awaiting delivery'], ['payments', 'Payment activity'], ['history', 'History & analytics'], ['suppliers', 'Supplier summary']].map(([v, label]) => {
          const on = view === v
          return (
            <button key={v} type='button' role='tab' aria-selected={on} onClick={() => setView(v)}
              style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '10px 2px', marginBottom: -1, fontSize: 13, fontWeight: on ? 800 : 600, color: on ? tealDeep : gray600, borderBottom: on ? `2px solid ${tealDeep}` : '2px solid transparent' }}>
              {label}
            </button>
          )
        })}
      </div>

      {view === 'orders' ? (
        <PurchaseOrders brand={brand} role={role} perms={perms} showToast={showToast} onReceived={onOrderReceived} onRecordNew={openForm} />
      ) : view === 'payments' ? (
        <PaymentActivity brand={brand} suppliers={directory.suppliers} canReverse={canEditPurchases} staffName={staffName} showToast={showToast}
          onOpenPurchase={(id) => setViewing({ id })} />
      ) : view === 'suppliers' ? (
        <SupplierAccounts brand={brand} role={role} perms={perms} staffName={staffName} showToast={showToast} onPaid={load} />
      ) : view === 'history' ? (
        <PurchaseHistory brand={brand} suppliers={directory.suppliers} onOpenPurchase={(id) => setViewing({ id })}
          period={period} onPeriodChange={setPeriod} supplierKey={supplierFilter} onSupplierChange={setSupplierFilter} />
      ) : (<>
      <div style={{ display: 'flex', gap: '12px', marginBottom: '16px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ flex: '1 1 220px', display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '0 14px' }}>
            <Search size={15} color={gray400} style={{ flexShrink: 0 }} aria-hidden='true' />
            <input type='search' value={search} onChange={e => setSearch(e.target.value)} placeholder='Search supplier or product...' aria-label='Search purchases by supplier or product'
              style={{ flex: 1, padding: '10px 0', border: 'none', fontSize: '13px', outline: 'none', background: 'transparent', color: navy, minWidth: 0 }} />
          </div>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 700, color: gray600 }}>
            Supplier
            <select value={supplierFilter} onChange={e => setSupplierFilter(e.target.value)} disabled={filtersUnavailable}
              style={{ padding: '9px 12px', minHeight: 40, borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', fontWeight: 400, outline: 'none', background: 'white', color: navy }}>
              <option value=''>All suppliers</option>
              {directory.suppliers.map(s => <option key={s.key} value={s.key}>{s.name}</option>)}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 700, color: gray600 }}>
            Payment status
            <select value={paymentFilter} onChange={e => setPaymentFilter(e.target.value)} disabled={paymentFilterUnavailable}
              aria-describedby={paymentFilterUnavailable ? 'purchase-payment-filter-note' : undefined}
              style={{ padding: '9px 12px', minHeight: 40, borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', fontWeight: 400, outline: 'none', background: 'white', color: navy }}>
              <option value=''>All payment statuses</option>
              {/* With carehub_20270420 the figures carry how many purchases of the selection have each status. */}
              {PURCHASE_PAYMENT_FILTERS.map(([k, label]) => {
                const n = totals[k + '_count']
                return <option key={k} value={k}>{label}{n != null ? ` (${Number(n) || 0})` : ''}</option>
              })}
            </select>
          </label>
        </div>
        <div style={{ flex: '2 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {!filtersUnavailable && (
            <div role='radiogroup' aria-label='Filter the period by' style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: gray600 }}>Period by</span>
              {DATE_BASES.map(([v, text]) => {
                const on = (byPayment ? 'payment' : 'supply') === v
                return (
                  <button key={v} type='button' role='radio' aria-checked={on} disabled={v === 'payment' && paidDateUnavailable}
                    aria-describedby={v === 'payment' && paidDateUnavailable ? 'purchase-paid-date-note' : undefined} onClick={() => setDateBasis(v)}
                    style={{ padding: '5px 12px', minHeight: 30, borderRadius: theme.radius.full, border: `1px solid ${on ? tealDeep : border}`, background: on ? tealMist : 'white', color: on ? tealDeep : gray600, fontSize: 12, fontWeight: 700, cursor: v === 'payment' && paidDateUnavailable ? 'not-allowed' : 'pointer' }}>
                    {text}
                  </button>
                )
              })}
            </div>
          )}
          <PeriodFilter value={period} onChange={setPeriod} label={byPayment ? 'Payment date' : 'Supply date'}
            presets={byPayment ? PAYMENT_PRESETS : PRESETS} today={byPayment ? businessDate() : undefined} />
        </div>
      </div>
      {byPayment && (
        <div role='status' style={{ fontSize: 12, color: gray500, marginBottom: 12 }}>
          Purchases with at least one payment dated {period.mode === 'all' ? 'at any time' : periodWords}, whenever they were supplied. See each instalment under Payment activity.
        </div>
      )}
      {filtersUnavailable && (
        <div role='status' style={{ fontSize: 12, color: gray500, marginBottom: 12 }}>Filtering by date and supplier becomes available once the latest database update is applied. All purchases are listed.</div>
      )}
      {paymentFilterUnavailable && (
        <div id='purchase-payment-filter-note' role='status' style={{ fontSize: 12, color: gray500, marginBottom: 12 }}>Filtering by payment status becomes available once the latest database update is applied. Purchases of every payment status are listed.</div>
      )}
      {!filtersUnavailable && paidDateUnavailable && (
        <div id='purchase-paid-date-note' role='status' style={{ fontSize: 12, color: gray500, marginBottom: 12 }}>Filtering by payment date becomes available once the latest database update is applied. The period applies to the supply date.</div>
      )}

      {loading ? <Loading /> : loadError ? <ErrorState message={loadError} onRetry={load} /> : purchases.length === 0 ? (
        ((search || supplierFilter || period.mode !== 'all' || byPayment) && !filtersUnavailable) || !!paymentLabel
          ? <Empty icon={<Search size={40} />} cause='filtered' title='No purchases match'
              description={(byPayment ? 'No purchase has a payment dated ' + (period.mode === 'all' ? 'at any time' : periodWords) : 'Nothing for ' + periodLabel.toLowerCase().replace(/^all time$/, 'any date'))
                + (supplierFilter ? ' from this supplier' : '') + (paymentLabel ? ' that is ' + paymentLabel.toLowerCase() : '') + (search ? ' matching "' + search + '"' : '') + '.'
                + (byPayment && paymentFilter === 'unpaid' ? ' Unpaid purchases have no payments: choose Supply date to see what is owed.' : '')}
              action='Clear filters' onAction={() => { setSearch(''); setSupplierFilter(''); setPaymentFilter(''); setPeriod(ALL_TIME); setDateBasis('supply') }} />
          : <Empty icon={<Truck size={40} />} message='No purchases recorded' action={hasDraft ? 'Resume draft' : '+ Record Purchase'} onAction={openForm} />
      ) : (
        <>
        {canMark && (
          <SelectionBar count={markedPurchases.length} shownCount={purchases.length} allShownSelected={allShownMarked}
            onSelectAll={() => setMarked(prev => new Set([...prev, ...purchases.map(p => p.id)]))} onClear={() => setMarked(new Set())}>
            <TealBtn onClick={() => setShowBulkEdit(true)} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 14px' }}><Pencil size={13} aria-hidden='true' /> Edit selected</TealBtn>
            {canDeletePurchases && <RedBtn onClick={() => setShowBulkDelete(true)} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 14px' }}><Trash2 size={13} aria-hidden='true' /> Delete selected</RedBtn>}
          </SelectionBar>
        )}
        <Card>
          <div aria-busy={pageLoading || undefined} style={{ overflowX: 'auto', opacity: pageLoading ? 0.6 : 1, transition: 'opacity 120ms' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${border}`, background: gray50 }}>
                  {canMark && <th style={{ padding: '12px 0 12px 12px', width: 30 }}><span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0,0,0,0)' }}>Select</span></th>}
                  {['Supplier', 'Product', 'Qty', 'Unit Cost', 'Total', 'Paid', ...(byPayment && period.mode !== 'all' ? ['Paid in period'] : []), 'Balance', 'Supply Date', 'Due Date', 'Expiry Date', 'Status', 'Action'].map(h => (
                    <th key={h} style={{ padding: '12px 12px', textAlign: 'left', fontSize: '10px', fontWeight: '700', color: gray400, textTransform: 'uppercase', whiteSpace: 'nowrap' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {purchases.map(p => (
                  // The whole row opens the purchase as an invoice; the supplier
                  // name is its keyboard-reachable button.
                  <tr key={p.id} onClick={() => setViewing(p)} style={{ borderBottom: `1px solid ${gray100}`, cursor: 'pointer', background: marked.has(p.id) ? tealMist : undefined }}>
                    {canMark && (
                      <td style={{ padding: '12px 0 12px 12px' }} onClick={(e) => e.stopPropagation()}>
                        <input type='checkbox' checked={marked.has(p.id)} onChange={() => toggleMarked(p.id)}
                          aria-label={`Select purchase from ${p.supplier_name}${p.supply_date ? ', ' + p.supply_date : ''}, ${fmt(p.total_cost || 0)}`} style={{ width: 18, height: 18, cursor: 'pointer', accentColor: tealDeep }} />
                      </td>
                    )}
                    <td style={{ padding: '12px 12px', fontWeight: '700', fontSize: '13px', color: navy }}>
                      <button type='button' onClick={(e) => { e.stopPropagation(); setViewing(p) }} aria-label={`View purchase from ${p.supplier_name}`}
                        style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', fontWeight: 700, color: navy, cursor: 'pointer', textAlign: 'left', textDecoration: 'underline', textDecorationColor: gray100, textUnderlineOffset: 3 }}>
                        {p.supplier_name}
                      </button>
                    </td>
                    <td style={{ padding: '12px 12px', fontSize: '13px', color: gray600, maxWidth: '260px' }}>
                      {p.product_name || 'Not set'}
                      {Number(p.edit_count) > 0 && <span style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 800, color: gray500, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Edited</span>}
                    </td>
                    <td style={{ padding: '12px 12px', fontSize: '13px', color: navy }}>{p.quantity || 'Not set'}</td>
                    <td style={{ padding: '12px 12px', fontSize: '13px', color: navy }}>{p.cost_price ? fmt(p.cost_price) : 'Not set'}</td>
                    <td style={{ padding: '12px 12px', fontSize: '13px', fontWeight: '700', color: navy }}>{fmt(p.total_cost || 0)}</td>
                    <td style={{ padding: '12px 12px', fontSize: '13px', color: success }}>{fmt(purchaseMoney(p).paid)}</td>
                    {byPayment && period.mode !== 'all' && <td style={{ padding: '12px 12px', fontSize: '13px', color: navy }}>{fmt(Number(p.period_paid) || 0)}</td>}
                    <td style={{ padding: '12px 12px', fontSize: '13px', fontWeight: '900', color: purchaseMoney(p).balance > 0 ? danger : success }}>{fmt(purchaseMoney(p).balance)}</td>
                    <td style={{ padding: '12px 12px', fontSize: '12px', color: gray500 }}>{p.supply_date || 'Not set'}</td>
                    <td style={{ padding: '12px 12px', fontSize: '12px', color: gray400 }}>{p.due_date || 'Not set'}</td>
                    <td style={{ padding: '12px 12px', fontSize: '12px', color: gray500 }}>{fmtDate(p.expiry)}</td>
                    <td style={{ padding: '12px 12px' }}>{(() => { const st = purchaseStatus(p); return <Pill label={st.label} type={st.type} /> })()}</td>
                    <td style={{ padding: '12px 12px' }}>
                      <div style={{ display: 'flex', gap: 6 }}>
                      {canEditPurchases && (
                        <button type='button' onClick={(e) => { e.stopPropagation(); setEditing(p) }} aria-label={`Edit purchase from ${p.supplier_name}`}
                          style={{ padding: '6px 10px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: tealDeep, fontWeight: '700', fontSize: '11px', cursor: 'pointer', whiteSpace: 'nowrap', minHeight: 32, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <Pencil size={12} aria-hidden='true' /> Edit
                        </button>
                      )}
                      {purchaseMoney(p).balance > 0 ? (
                        <button type='button' onClick={(e) => { e.stopPropagation(); setPaying(p) }} aria-label={`Record payment to ${p.supplier_name}`} style={{ padding: '6px 12px', borderRadius: theme.radius.sm, border: 'none', background: tealDeep, color: 'white', fontWeight: '700', fontSize: '11px', cursor: 'pointer', whiteSpace: 'nowrap', minHeight: 32 }}>Record payment</button>
                      ) : (
                        <button type='button' onClick={(e) => { e.stopPropagation(); setPaying(p) }} aria-label={`Payment history for ${p.supplier_name}`} style={{ padding: '6px 12px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: gray600, fontWeight: '700', fontSize: '11px', cursor: 'pointer', whiteSpace: 'nowrap', minHeight: 32 }}>History</button>
                      )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager total={listTotal} page={listPage} size={listSize} inside busy={pageLoading}
            onPageChange={setListPage} onSizeChange={(size, next) => { setListSize(size); setListPage(next) }} />
        </Card>
        </>
      )}

      </>)}

      {showImport && (
        <PurchaseImportModal show onClose={() => setShowImport(false)} inventory={inventory} catalogReady={!catalogLoading}
          restricted={!!plan.restricted} canReprice={canReprice} canAddProducts={canAddProducts} loadExistingKeys={loadExistingKeys}
          record={(f, known, requestKey) => recordPurchase({ businessId: brand.id, form: f, inventory: known, canReprice, requestKey })}
          mergeProducts={upsertProducts} onDone={onImportDone} />
      )}
      {showExport && <PurchaseExportModal show onClose={() => setShowExport(false)} scope={exportScope} onExport={exportList} />}
      {showBulkEdit && <PurchaseBulkEditModal purchases={markedPurchases} suppliers={supplierNames} runUpdates={runPurchaseUpdates} onClose={() => setShowBulkEdit(false)} />}
      {showBulkDelete && (
        <BulkDeleteModal noun='purchase' count={markedPurchases.length} names={markedPurchases.map(p => `${purchaseLabel(p)} (${fmt(p.total_cost || 0)})`)}
          notes={[
            <>Each purchase's <strong>stock is taken back</strong> out of Inventory, and its supplier payments and its "we owe" debt are removed with it. Products it created stay in Inventory.</>,
            <>A purchase whose units were already <strong>sold or moved</strong> is <strong>kept</strong>, and you will see which and why: lower its quantities with Edit purchase instead.</>,
            <>You can <strong>restore</strong> deleted purchases afterwards from Recently deleted; their stock goes back too.</>,
          ]}
          reasonText={purchaseKeptText} keptHeading='because their stock cannot be taken back'
          describeRestore={describePurchaseRestore}
          onDelete={deleteMarked} onRestore={restoreDeletion} onClose={() => setShowBulkDelete(false)} />
      )}
      {showDeleted && (
        <RecentlyDeletedModal noun='purchase' loadDeletions={() => purchaseRepository.getDeletions(brand.id)}
          onRestore={(id) => restoreDeletion(id)} describeSkips={(r) => (r.skipped_stock ? `; ${r.skipped_stock} not restored because a product or batch they stocked is gone` : '')}
          onClose={() => setShowDeleted(false)} />
      )}

      {viewing && !paying && !editing && <PurchaseDetailModal brand={brand} purchase={viewing} onClose={() => setViewing(null)} onPay={(p) => { setViewing(null); setPaying(p) }}
        onEdit={canEditPurchases ? (p) => { setViewing(null); setEditing(p) } : undefined} onReprice={canReprice && perms?.canViewCostPrice ? (p) => { setViewing(null); setRepricing(p) } : undefined}
        onInventorySynced={onInventorySynced} showToast={showToast} />}
      {/* Bulk price update for one purchase's products only. */}
      {repricing && <BulkPriceUpdateModal brand={brand} purchase={repricing} onClose={() => setRepricing(null)} onApplied={() => catalog?.reload?.()} />}
      {editing && <EditPurchaseModal brand={brand} purchase={editing} inventory={inventory} inventoryStatus={inventoryStatus} catalog={catalog} setProducts={setProducts}
        staffName={staffName} showToast={showToast} onClose={() => setEditing(null)} onSaved={load} canReprice={canReprice} />}
      {paying && <PurchasePaymentModal brand={brand} purchase={paying} staffName={staffName} showToast={showToast} onPaid={load} onClose={() => setPaying(null)} canReverse={canEditPurchases} />}

      {/* A tap outside the sheet or Escape must never cost a long entry, so the
          backdrop does not close it; Close keeps the draft, Discard is explicit. */}
      <Modal show={showAdd} onClose={closeForm} title='Record Purchase' size='full' preventBackdropClose
        footer={recordedAs ? <>
          <GhostBtn onClick={closeForm} style={{ flex: 1, padding: '12px' }}>Close</GhostBtn>
          <TealBtn onClick={() => { clearDraft(); setShowErrors(false) }} style={{ flex: 2, padding: '12px' }}>Start a new purchase</TealBtn>
        </> : <>
          <GhostBtn onClick={closeForm} style={{ flex: 1, padding: '12px' }}>Close</GhostBtn>
          <GhostBtn onClick={saveAsOrder} disabled={saving || savingOrder || catalogLoading} aria-busy={savingOrder}
            title='Keep it as awaiting delivery: nothing is added to stock until you receive it'
            style={{ flex: 1.4, padding: '12px', opacity: savingOrder ? 0.7 : 1, cursor: savingOrder ? 'wait' : 'pointer' }}>
            {savingOrder ? 'Saving...' : 'Save as draft (not received)'}
          </GhostBtn>
          <TealBtn onClick={save} disabled={saving || savingOrder || catalogLoading} aria-busy={saving} title={catalogLoading ? 'Available once your products have loaded' : undefined}
            style={{ flex: 2, padding: '12px', opacity: saving ? 0.7 : 1, cursor: saving ? 'wait' : 'pointer' }}>
            {saving ? 'Saving...' : catalogLoading ? 'Loading products…' : 'Save Purchase' + (draftLines > 0 ? ' (' + draftLines + ')' : '')}
          </TealBtn>
        </>}>
        {recordedAs ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div role='alert' style={{ padding: '12px 14px', borderRadius: theme.radius.md, background: warningBg, border: `1px solid ${warning}`, fontSize: 13, color: navy, lineHeight: 1.5 }}>
              <strong>Saved as a purchase from {recordedAs.supplier || 'this supplier'}, but some stock did not reach Inventory.</strong> Do not record this purchase again.
              Retry adds only the lines below (lines already in stock are never added twice).
            </div>
            <InventorySyncLines purchaseId={recordedAs.purchaseId}
              lines={(recordedAs.failed || []).map(f => ({ line_id: f.lineId, name: f.name, qty: f.qty, reason: f.reason }))}
              showToast={showToast}
              onChanged={(r) => {
                onInventorySynced(r)
                if (r?.complete || (Array.isArray(r?.dismissed) && r.dismissed.length)) {
                  setLastRecorded({ purchaseId: recordedAs.purchaseId, supplier: recordedAs.supplier, received: (r.received || []).map(x => ({ lineId: x.line_id, name: x.name, qty: x.qty, batch: x.batch, expiry: x.expiry })), notes: [] })
                  clearDraft()
                }
              }} />
          </div>
        ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', fontSize: '11.5px', color: gray500 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <CheckCircle size={13} color={success} aria-hidden='true' />
              {restoredAt && hasDraft
                ? 'Picked up where you left off (draft from ' + new Date(restoredAt).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) + ')'
                : 'Saved on this device as you type'}
            </span>
            {hasDraft && (
              <button onClick={() => setConfirmDiscard(true)} style={{ border: 'none', background: 'transparent', color: danger, fontWeight: '700', fontSize: '11.5px', cursor: 'pointer', padding: '4px 0' }}>Discard draft</button>
            )}
          </div>

          <PurchaseForm ref={formRef} form={form} setForm={setForm} inventory={inventory} inventoryStatus={inventoryStatus} catalog={catalog}
            canReprice={canReprice} showErrors={showErrors} brandId={brand?.id} insights={insights}
            suppliers={directory.suppliers} suppliersStatus={directory.isLoading ? 'loading' : directory.isError ? 'error' : 'ready'}
            supplierPhones={supplierPhones}
            categories={productCategories.categories} onCreateCategory={productCategories.create} />
        </div>
        )}
      </Modal>

      <ConfirmDialog show={confirmDiscard} onClose={() => setConfirmDiscard(false)} onConfirm={discardDraft}
        title='Discard this purchase draft?'
        consequence={'This clears ' + (draftLines > 0 ? draftSummary : 'everything entered in this draft') + ' from this device. Nothing has been saved to your records yet, and this cannot be undone.'}
        confirmLabel='Discard' />

      <Toast msg={msg} type={type} actionLabel={actionLabel} onAction={onAction} />
    </div>
  )
}
