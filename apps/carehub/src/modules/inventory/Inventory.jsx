import { useState, useEffect, useMemo, useRef, lazy, Suspense } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Download, Upload, AlertTriangle, Package, Search,
  ArrowRight, Clipboard, Plus, Loader2, Trash2, RotateCcw, Pencil, GitMerge, MoreHorizontal, Percent, SlidersHorizontal, MoreVertical, History,
} from 'lucide-react'
import { productRepository } from './repositories'
import { inventoryProductPayload, productFormProblem } from './productPayload'
import { buildInventoryTemplateCsv } from './csvImport'
import { downloadBlob } from '../business-directory/services/exportService'
import { computeInventoryStats, availableQuantity, unavailableReason } from './inventoryStats'
import { businessDate, businessDateOf } from '../../lib/businessDay'
import { filterBySearchAndCategory, filterByAlerts, countStockAlerts, alertsFromParams, toggleAlert } from './inventoryFilters'
import { exportInventoryXlsx } from './inventoryExport'
import { auditRepository } from '../audit/repositories'
import { fmt, todayDate } from '../../lib/utils'
import { parseOptionalPrice, priceSummary, retailPrice, wholesalePrice, referencePrice } from '../../lib/productPricing'
import CategoryField from './components/CategoryField'
import InventorySearchBar from './components/InventorySearchBar'
import InventorySummary from './components/InventorySummary'
import { isLowStock, parseReorderLevel, reorderLevelOf } from '../../lib/reorderLevel'
import { useProductCategories } from './hooks/useProductCategories'
import { SALE_TYPES, SALE_TYPE_LABELS, unitLabel, unitsForSaleType, isUnitValidForSaleType } from '@care-ecosystem/shared-marketplace'
import { findAllDuplicateGroups, createDuplicateIndex, productIdentity } from '../../lib/productMatches'
import { intentKey } from '../../lib/intentKey'
import { findProductByBarcode } from '../../lib/barcodeScanner'
import { useKeyboardScanner, useDialogKeyboardScanner as useScansInDialog } from '../../hooks/useKeyboardScanner'
import { upsertProducts, removeProducts } from './productListState'
import { CatalogStatusBanner, CatalogSkeleton } from './components/CatalogStatus'
import BulkEditModal from './components/BulkEditModal'
import UnitQuantity from './components/UnitQuantity'
import ProductUnitsModal from './components/ProductUnitsModal'
import { useProductUnits } from './useProductUnits'
import { blankEntry, entryBase, entryPayload, entryUnit, baseUnit, enteredText, breakdown, quantityText } from '../../lib/productUnits'
import InventoryImportModal from './components/InventoryImportModal'
import SelectionBar from '../../components/SelectionBar'
import DeleteProductsModal from './components/DeleteProductsModal'
import RecentlyDeletedModal from '../../components/RecentlyDeletedModal'
import RecentlyMergedModal from './components/RecentlyMergedModal'
import { hasBarcodeConflict, describeForReview, describeRestore } from './mergeReview'
import { runBulkUpdates, keptReasonText } from './bulkEdit'
import { theme } from '../../styles/theme'
import { Card, SectionHead, Modal, ConfirmDialog, Pill, Inp, Sel, Textarea, Toggle, GhostBtn, TealBtn, RedBtn, Loading, Empty, ErrorState, DataTable, useToast, Toast, Button, ActionMenu } from '../../components/ui'
import { planLimitsFor, productCapMessage } from '../../lib/planLimits'
import { usePlanGate } from '../../hooks/usePlanGate'
import { markupPct, formatPct } from '../../lib/pricingMath'

const { tealDeep, tealMist, navy, gray600, gray500, gray400, gray300, border, danger, dangerBg, warning, warningBg, success, successBg, bg } = theme

// One lucide icon per product row/tile — Clipboard for services, Package for
// stock goods — replacing the per-product emoji.
const productIcon = (p) => ((p.cat || p.category) === 'Services' ? Clipboard : Package)

// Loaded when first opened: it reads sales and costs for its figures, which the inventory list itself never needs.
const BulkPriceUpdateModal = lazy(() => import('../pricing/BulkPriceUpdateModal'))
const MarkupDefaultsModal = lazy(() => import('../pricing/MarkupDefaultsModal'))
const ProductMovementHistory = lazy(() => import('./components/ProductMovementHistory'))

export default function Inventory({ brand, products, setProducts, role, perms, loadProducts, catalog }) {
  // Cost price, margin and profit: the Owner or staff with "See cost prices" (CODE_AUDIT A25, step 1: screens).
  const canSeeCost = role === 'Owner' || !!perms?.canViewCostPrice
  // Catalog load state from BusinessDashboard (hooks/useProductCatalog.js).
  // Rendered without it (tests, older callers) the list is treated as loaded.
  const catalogState = catalog || { status: 'ready', refreshing: false, stale: false, loadedCount: 0, error: null, reload: loadProducts }
  const catalogLoading = catalogState.status === 'loading'
  const catalogFailed = catalogState.status === 'error'
  // Import, export, duplicate cleanup and the plan cap all need the whole list;
  // they wait until it has loaded.
  const catalogReady = catalogState.status === 'ready'
  const waitTitle = catalogReady ? undefined : 'Available once your products have loaded'
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [catFilter, setCatFilter] = useState('All')
  const [showAdd, setShowAdd] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [showRestock, setShowRestock] = useState(null)
  // The product whose stock ledger is open (Movement history, CAREHUB_PRODUCT_MOVEMENT_HISTORY.md).
  const [historyItem, setHistoryItem] = useState(null)
  const [unitsItem, setUnitsItem] = useState(null)
  const productUnits = useProductUnits(brand?.id)
  const canSetUnits = productUnits.status === 'ready' && (perms?.canEditStock || perms?.canEditPrice)
  const [showUpload, setShowUpload] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [duplicateWarning, setDuplicateWarning] = useState(null)
  const [showCleanup, setShowCleanup] = useState(false)
  const [cleaningUp, setCleaningUp] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [exporting, setExporting] = useState(false)
  // Bulk actions: the marked products (ids), and which bulk dialog is open.
  const [selected, setSelected] = useState(() => new Set())
  const [showBulkEdit, setShowBulkEdit] = useState(false)
  const [deleteMode, setDeleteMode] = useState(null) // 'selected' | 'all' | null
  const [showDeleted, setShowDeleted] = useState(false)
  const [showMerged, setShowMerged] = useState(false)
  const [pricing, setPricing] = useState(null) // 'bulk' | 'defaults' | null
  // Duplicate groups ticked for merging, by the id of the product each keeps. Nothing is ticked when the dialog
  // opens: each group is a decision (CODE_AUDIT A93: one "Merge all" merged 14 groups of different products).
  const [mergeChoice, setMergeChoice] = useState(() => new Set())
  const { msg: toastMsg, type: toastType, actionLabel: toastActionLabel, onAction: toastOnAction, show: showToast } = useToast()
  const plan = usePlanGate(showToast)
  // Standard, created and in-use categories, and "Create new category" (carehub_20270222).
  const productCategories = useProductCategories(brand?.id, products)

  // Both walk the whole catalog, so they are recomputed only when it changes,
  // not on every keystroke in the search box.
  const duplicateGroups = useMemo(() => findAllDuplicateGroups(products), [products])
  const totalDuplicateItems = duplicateGroups.reduce((s, g) => s + (g.length - 1), 0)

  // Built once per catalog change; the add form, CSV preview and CSV import
  // all check duplicates against it instead of scanning the catalog per row.
  const duplicateIndex = useMemo(() => createDuplicateIndex(products), [products])

  const cats = useMemo(() => ['All', ...Array.from(new Set(products.map(p => p.cat || p.category)))], [products])

  // Stock alerts (inventoryFilters.js): running low, out of stock, expired, expiring soon, chosen under Filters. The
  // dashboard's alerts and the expiry notifications link here with ?stock=low|out and ?expiry=expiring|expired, so a
  // tap opens the affected list.
  const [searchParams] = useSearchParams()
  const [alerts, setAlerts] = useState(() => alertsFromParams(searchParams))
  const onToggleAlert = (key) => setAlerts(prev => toggleAlert(prev, key))

  // Search and category first; the alert counts are taken from that list, so each says how many products selecting
  // it would show. Then the alerts narrow it to the list on screen.
  const searched = useMemo(() => filterBySearchAndCategory(products, { search, category: catFilter }), [products, search, catFilter])
  const alertCounts = useMemo(() => countStockAlerts(searched), [searched])
  const filtered = useMemo(() => filterByAlerts(searched, alerts), [searched, alerts])

  // Pagination — 50 rows per page. DataTable does the slicing (and never shows
  // an empty page that no longer exists).
  function clearFilters() {
    setSearch('')
    setCatFilter('All')
    setAlerts([])
  }

  const PAGE_SIZE = 50
  const [page, setPage] = useState(0)
  // Back to the first page only when the search or filters change. Not when rows are added or deleted: after a delete
  // the user stays on the page they were on (DataTable shows the last page if that one no longer exists).
  useEffect(() => { setPage(0) }, [search, catFilter, alerts])
  // The six stock-position indicators (Inventory-Stock-Position.md): one pass in inventoryStats.js over the products
  // the list shows, recomputed whenever the rows or the filters change, so the figures follow sales, purchases,
  // counts and restocks as the shared catalog receives them, and always describe what is on screen.
  const stats = useMemo(() => computeInventoryStats(filtered), [filtered])
  // Cost-based figures: hidden from roles without "See cost prices"; not available while the saved offline copy is shown
  // (it never holds costs, so stock value would read as 0 and margin as 100%).
  const costState = !canSeeCost ? 'restricted'
    : (catalogState.stale && !products.some(p => p && p.cost_price != null)) ? 'unavailable' : 'shown'

  // Exports the filtered list (all pages), so what the user sees is what they get.
  // The export is recorded in the audit log before the file is saved. A refusal
  // from the database (the role may not export) cancels the download; a missing
  // record for any other reason still delivers the file but says so.
  // `list` defaults to the filtered list; the delete dialog passes the products about to be deleted (a backup in the
  // upload template's column order). Resolves to true when the file was saved.
  async function exportExcel(list = filtered) {
    const rowsToExport = Array.isArray(list) ? list : filtered
    if (rowsToExport.length === 0) { showToast('There are no products to export.', { type: 'warning' }); return false }
    if (!plan.allow('exporting')) return false
    setExporting(true)
    let saved = false
    try {
      let audit = { status: 'failed' }
      saved = await exportInventoryXlsx(rowsToExport, {
        includeCost: canSeeCost,
        beforeDownload: async () => {
          audit = await auditRepository.recordExport(brand.id, {
            exportType: 'inventory.xlsx',
            rowCount: rowsToExport.length,
            // The search term itself is not stored, only that one was applied.
            filters: { category: catFilter === 'All' ? null : catFilter, alerts: alerts.length ? alerts : null, search_applied: !!search.trim() },
          })
          return audit.status !== 'refused'
        },
      })
      if (!saved) {
        showToast('Your role is not allowed to export data.', { type: 'error' })
      } else if (audit.status === 'recorded') {
        showToast(`Exported ${rowsToExport.length} product${rowsToExport.length !== 1 ? 's' : ''} to Excel.`, { type: 'success' })
      } else {
        console.warn('[inventory] export audit record not saved:', audit.status)
        showToast(`Exported ${rowsToExport.length} product${rowsToExport.length !== 1 ? 's' : ''}, but the audit record could not be saved.`, { type: 'warning' })
      }
    } catch (e) {
      console.error('inventory export failed:', e)
      showToast('Could not export: ' + e.message, { type: 'error' })
      saved = false
    }
    setExporting(false)
    return !!saved
  }

  // After a save the page applies the row the server returned to the list it
  // already holds (productListState.js) instead of re-downloading the whole
  // catalog. BusinessDashboard refreshes the offline cache from the new list.
  const applySaved = (result) => setProducts(prev => upsertProducts(prev, result))
  const applyRemoved = (ids) => setProducts(prev => removeProducts(prev, ids))

  async function saveProduct(data, isEdit) {
    try {
      // One payload rule for every product form (productPayload.js): no cost from someone who cannot see costs, no
      // prices on an edit by someone without "Edit prices", stock only when the form sent it.
      const productData = inventoryProductPayload(data, { canSeeCost, canEditPrice: !!perms?.canEditPrice, isEdit })

      if (!isEdit) {
        if (!plan.allow('adding products')) return
        // Enforce the plan's product cap (lib/planLimits.js, shared with Commerce's Add product)
        const capMessage = productCapMessage(brand?.plan, products.length)
        if (capMessage) {
          showToast(capMessage, { type: 'warning' })
          return
        }
        // Potential duplicate: the same brand name, generic name and strength (lib/productMatches.js); only when the
        // name is specific enough (more than 3 chars). The warning offers to update that product or add this one anyway.
        const name = (productData.name || '').trim()
        const generic = (productData.generic_name || '').trim()
        if (name.length > 3) {
          const dupe = duplicateIndex.find(name, generic)
          if (dupe) {
            setDuplicateWarning({ existing: dupe, incoming: productData, key: intentKey('add-existing:' + dupe.id) })
            return
          }
        }
      }

      if (isEdit) {
        const saved = await productRepository.update(data.id, brand.id, productData)
        if (!saved) throw new Error('This product no longer exists. Refresh the page to see the latest list.')
        applySaved(saved)
        showToast('Product updated!', { type: 'success' })
      } else {
        const created = await productRepository.create(brand.id, productData)
        applySaved(created)
        showToast('Product added!', { type: 'success' })
      }
    } catch (e) {
      console.error('saveProduct error:', e)
      showToast(e.message || 'Could not save product. Please try again.', { type: 'error' })
    }
  }

  // "Add as a separate product" on the duplicate warning: the cashier knows it is a different product (the rule
  // only flags a POTENTIAL duplicate), so it is created as entered. Nothing is ever blocked by the rule.
  const [addingAnyway, setAddingAnyway] = useState(false)
  async function addAnywayFromDuplicate() {
    if (!duplicateWarning || addingAnyway) return
    setAddingAnyway(true)
    try {
      const created = await productRepository.create(brand.id, duplicateWarning.incoming)
      console.info('[inventory] added despite a potential duplicate', { existing: duplicateWarning.existing.id, created: created?.id })
      applySaved(created)
      showToast('Product added!', { type: 'success' })
      setDuplicateWarning(null)
      setShowAdd(false)
      setEditItem(null)
    } catch (e) {
      console.error('addAnywayFromDuplicate error:', e)
      showToast(e.message || 'Could not save product. Please try again.', { type: 'error' })
    } finally {
      setAddingAnyway(false)
    }
  }

  // The incoming units are added in the database through the stock ledger (receive_stock),
  // The incoming units are added in the database (increment_product_stock),
  // not written as existing.stock + incoming.stock: `existing` comes from the
  // page's product list, which goes stale as POS sells, so an absolute write
  // erased every sale made since it loaded. Fields are updated first so a
  // failure there adds no stock and a retry cannot double count it. Prices
  // change only for roles allowed to edit prices: this updates an existing
  // product, so Add Product's "new products may be priced" rule does not apply.
  async function updateExistingFromDuplicate() {
    if (!duplicateWarning) return
    try {
      const { existing, incoming } = duplicateWarning
      const updates = {
        reorder_level: incoming.reorder_level,
        category: incoming.category,
        barcode: incoming.barcode || existing.barcode,
        list_on_carefind: incoming.list_on_carefind,
      }
      // Prices: only those entered on the new product replace the existing ones (both are optional).
      if (perms?.canEditPrice) {
        if (retailPrice(incoming) != null) updates.price = incoming.price
        if (wholesalePrice(incoming) != null) updates.wholesale_price = incoming.wholesale_price
        if (canSeeCost) updates.cost_price = incoming.cost_price
      }
      const saved = await productRepository.update(existing.id, brand.id, updates)
      if (!saved) throw new Error('product not found')
      // Units are added only by someone allowed to set stock (the form's stock field is read-only for anyone else).
      const added = incoming.category === 'Services' || !perms?.canEditStock ? 0 : (parseInt(incoming.stock) || 0)
      let newStock = null
      if (added > 0) {
        try {
          // Through the stock ledger, keyed to this warning: pressing the
          // button again after a failure cannot add the units twice.
          const result = await productRepository.receiveStock(brand.id, existing.id, added, {
            movementType: 'adjustment',
            idempotencyKey: duplicateWarning.key,
            sourceType: 'inventory_add_existing',
            reason: 'Added through Add Product',
          })
          newStock = result?.stock ?? null
        } catch (e) {
          applySaved(saved)
          if (e.code === 'BATCH_REQUIRED' || e.code === 'EXPIRY_REQUIRED') {
            showToast('Details updated, but no stock was added: this product is tracked by batch. Add its stock with + Stock or Purchases so the batch is recorded.', { type: 'warning', duration: 9000 })
            setDuplicateWarning(null)
            setShowAdd(false)
            setEditItem(null)
            return
          }
          throw e
        }
      }
      applySaved({ ...saved, ...(newStock != null ? { stock: newStock } : {}) })
      showToast('Existing product updated' + (added > 0 ? ': ' + added + ' units added, now ' + newStock + ' in stock' : '') + '.', { type: 'success' })
      setDuplicateWarning(null)
      setShowAdd(false)
      setEditItem(null)
    } catch (e) {
      console.error('updateExistingFromDuplicate error:', e)
      showToast('Could not update the product. Check its stock before trying again.', { type: 'error' })
    }
  }

  // Each ticked group is merged by merge_duplicate_products in ONE database
  // transaction: the database checks the products are the same (brand,
  // strength, generic name) with at most one barcode, the duplicates' CURRENT
  // stock moves into the kept product through the stock ledger, everything
  // that pointed at a duplicate is repointed, a copy of each duplicate is kept
  // (Recently merged › Undo), then the duplicates are deleted. Groups run one
  // at a time, so a group the database refuses leaves the others to merge.
  // A group with two barcodes cannot be ticked (the database would refuse it).
  function openCleanup() {
    setMergeChoice(new Set())
    setShowCleanup(true)
  }
  function toggleMergeChoice(keeperId) {
    setMergeChoice(prev => { const n = new Set(prev); if (n.has(keeperId)) n.delete(keeperId); else n.add(keeperId); return n })
  }
  const chosenGroups = useMemo(
    () => duplicateGroups.filter(g => mergeChoice.has(keeperOf(g).id) && !hasBarcodeConflict(g)),
    [duplicateGroups, mergeChoice],
  )

  async function mergeChosenDuplicates() {
    if (!perms?.canDelete || chosenGroups.length === 0) return
    setCleaningUp(true)
    let mergedGroups = 0
    let removed = 0
    const refused = []
    for (let gi = 0; gi < chosenGroups.length; gi++) {
      const group = chosenGroups[gi]
      const keeper = keeperOf(group)
      const others = group.filter(p => p.id !== keeper.id).map(p => p.id)
      try {
        const result = await productRepository.mergeDuplicates(brand.id, keeper.id, others)
        const kept = { id: keeper.id }
        if (result?.stock != null) kept.stock = result.stock
        if (result?.barcode_set) kept.barcode = result.barcode_set
        if (Object.keys(kept).length > 1) applySaved(kept)
        applyRemoved(others)
        mergedGroups++
        removed += others.length
      } catch (e) {
        console.error('[inventory] merge refused for', keeper.name, e)
        refused.push(keeper.name + ': ' + (e.code ? e.message : 'could not confirm the merge'))
      }
      showToast('Merging duplicates... ' + (gi + 1) + ' / ' + chosenGroups.length, { type: 'info' })
    }
    // After any failure, reload so the list shows what the database really
    // holds (a network error can land after the merge committed).
    if (refused.length > 0 && loadProducts) loadProducts()
    const undoHint = mergedGroups > 0 ? { actionLabel: 'Recently merged', onAction: () => setShowMerged(true) } : {}
    if (refused.length === 0) {
      showToast('Merged ' + mergedGroups + ' duplicate group(s). Removed ' + removed + ' duplicate item(s); their stock, batches and records now sit on the product kept. To undo, open Recently merged.', { type: 'success', duration: 12000, ...undoHint })
    } else {
      showToast('Merged ' + mergedGroups + ' of ' + chosenGroups.length + ' group(s). Not merged: ' + refused.slice(0, 3).join(' · ') + (refused.length > 3 ? ' · and ' + (refused.length - 3) + ' more' : ''), { type: 'warning', duration: 12000, ...undoHint })
    }
    setCleaningUp(false)
    setShowCleanup(false)
  }

  // Undoes a merge, then reloads the list so the products come back with their original ids and barcodes.
  async function restoreMerge(mergeId) {
    const r = await productRepository.restoreMerge(brand.id, mergeId)
    await (catalogState.reload || loadProducts)?.()
    showToast(describeRestore(r), { type: r.units_not_returned || r.skipped_plan_limit ? 'warning' : 'success', duration: 12000 })
    return r
  }

  function askDelete(product) { setDeleteTarget(product) }
  // One product goes through delete_products too, so a product linked to orders, batches, reviews, a shop listing
  // or stock counts is kept with the reason (a plain delete would silently remove reviews and listings, or fail),
  // and the deletion can be undone. There is no plain-delete fallback any more: it left no copy and no record, and
  // the database refuses it (carehub_20270302, CODE_AUDIT A93).
  async function handleDelete() {
    const target = deleteTarget
    setDeleteTarget(null)
    if (!target) return
    try {
      const r = await productRepository.deleteProducts(brand.id, { ids: [target.id] })
      if (r.deleted > 0) {
        applyRemoved([target.id])
        setSelected(prev => { const n = new Set(prev); n.delete(target.id); return n })
        showToast('Product deleted.', { type: 'success', actionLabel: 'Undo', onAction: () => restoreDeletion(r.deletion_id) })
      } else if (r.kept?.length) {
        showToast(`"${target.name}" was kept: it is ${keptReasonText(r.kept[0].reasons)}.`, { type: 'warning' })
      } else {
        applyRemoved([target.id])
        showToast('That product was already deleted.', { type: 'info' })
      }
    } catch (e) {
      console.error('handleDelete error:', e)
      if (e?.code === 'DELETE_UNAVAILABLE') {
        showToast('Deleting products needs the latest CareHub update. Refresh the page and try again.', { type: 'error' })
        return
      }
      showToast(e?.code ? e.message : 'Could not delete product. Please try again.', { type: 'error' })
    }
  }

  // ── Bulk actions ────────────────────────────────────────────────────────────
  const canBulkEdit = !!(perms?.canEditStock || perms?.canEditPrice)
  const canBulkDelete = !!perms?.canDelete
  const canSelect = catalogReady && (canBulkEdit || canBulkDelete)
  const isOwner = role === 'Owner'
  const selectedProducts = useMemo(() => products.filter(p => selected.has(p.id)), [products, selected])
  const allShownSelected = filtered.length > 0 && filtered.every(p => selected.has(p.id))
  function toggleSelected(id) {
    setSelected(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })
  }
  function selectAllShown() { setSelected(prev => new Set([...prev, ...filtered.map(p => p.id)])) }
  function clearSelection() { setSelected(new Set()) }

  async function runUpdates(groups, onProgress) {
    const r = await runBulkUpdates(groups, (ids, updates) => productRepository.updateMany(brand.id, ids, updates), { onProgress })
    if (r.saved.length) applySaved(r.saved)
    if (r.failed.length) console.error('[inventory] bulk edit: some updates failed', r.failed.map(f => f.message))
    else console.info('[inventory] bulk edit saved', { products: r.saved.length })
    return r
  }

  // Deletes the marked products, or all of them; the local list drops exactly what the database deleted.
  async function runDelete(mode) {
    const all = mode === 'all'
    const ids = all ? products.map(p => p.id) : selectedProducts.map(p => p.id)
    const r = await productRepository.deleteProducts(brand.id, all ? { all: true, confirm: 'DELETE ALL PRODUCTS' } : { ids })
    const keptIds = new Set((r.kept || []).map(k => String(k.id)))
    applyRemoved(ids.filter(id => !keptIds.has(String(id))))
    clearSelection()
    console.info('[inventory] products deleted', { mode, deleted: r.deleted, kept: r.kept?.length || 0 })
    return r
  }

  // Restores a deletion, then reloads the list so the restored products (with their saved ids) appear.
  async function restoreDeletion(deletionId) {
    try {
      const r = await productRepository.restoreDeleted(brand.id, deletionId)
      await (catalogState.reload || loadProducts)?.()
      showToast(`${r.restored} product${r.restored === 1 ? '' : 's'} restored.` + (r.skipped_name_taken ? ` ${r.skipped_name_taken} skipped: the name is in use now.` : '') +
        (r.skipped_plan_limit ? ` ${r.skipped_plan_limit} not restored: your plan's product limit is reached.` : ''), { type: r.skipped_plan_limit ? 'warning' : 'success' })
      return r
    } catch (e) {
      showToast(e?.message || 'Could not restore. Please try again.', { type: 'error' })
      throw e
    }
  }

  // Restock goes through the stock ledger (receive_stock): added inside the
  // database, never as a total computed here, so a sale on a till at the same
  // moment is not overwritten, and journalled with who added it. `key` is
  // fixed for the life of the dialog, so pressing Add Stock again after a
  // failure replays the first request instead of adding twice. Returns true
  // when the dialog should close and false when the user should retry.
  async function handleRestock(product, amount, { key, batch, expiry, entered = null, enteredAs = '' }) {
    try {
      const result = await productRepository.receiveStock(brand.id, product.id, amount, {
        movementType: 'adjustment',
        idempotencyKey: key,
        sourceType: 'inventory_restock',
        reason: 'Restock from Inventory',
        batchNumber: batch,
        expiryDate: expiry,
        ...(entered ? { entered } : {}),
      })
      if (result?.stock != null) applySaved({ id: product.id, stock: result.stock })
      showToast((enteredAs || amount + ' units') + ' added to ' + product.name + (result?.stock != null ? ': now ' + result.stock + ' in stock' : ''), { type: 'success' })
      return true
    } catch (e) {
      console.error('handleRestock error:', e)
      if (e.code === 'PRODUCT_NOT_FOUND') {
        applyRemoved([product.id])
        showToast(e.message, { type: 'error' })
        return true
      }
      if (e.code) {
        showToast(e.message, { type: 'warning' })
        return false
      }
      // A network failure can land after the database applied the change. The
      // key makes a retry safe, so say so instead of asking for a manual check.
      if (loadProducts) loadProducts()
      showToast('Could not confirm the stock was added. Press Add Stock again: it will not be added twice.', { type: 'error' })
      return false
    }
  }

  async function toggleCareFind(product) {
    try {
      const saved = await productRepository.update(product.id, brand.id, { list_on_carefind: !product.list_on_carefind })
      if (!saved) throw new Error('product not found')
      applySaved(saved)
    } catch (e) {
      console.error('toggleCareFind error:', e)
      showToast('Could not change the CareFind listing. Please try again.', { type: 'error' })
    }
  }

  function downloadTemplate() {
    downloadBlob(buildInventoryTemplateCsv(), 'CareHub_Inventory_Template.csv', 'text/csv;charset=utf-8')
    showToast('Template downloaded! Fill it in with Excel or Google Sheets, then upload it as .xlsx or .csv.', { type: 'success' })
  }

  function startScan() {
    if ('BarcodeDetector' in window) {
      setScanning(true)
      navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(stream => {
        const video = document.getElementById('inv-cam')
        if (video) { video.srcObject = stream; video.play() }
        const detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a'] })
        let found = false
        const interval = setInterval(async () => {
          if (found || !video) return
          try {
            const codes = await detector.detect(video)
            if (codes.length > 0) {
              found = true; clearInterval(interval)
              stream.getTracks().forEach(t => t.stop())
              setScanning(false)
              const code = codes[0].rawValue
              openScanned(code)
            }
          } catch (e) {}
        }, 300)
        setTimeout(() => { if (!found) { clearInterval(interval); stream.getTracks().forEach(t => t.stop()); setScanning(false) } }, 15000)
      }).catch(() => { setScanning(false); showToast('Camera access denied. Check your browser permissions and try again.', { type: 'error' }) })
    } else {
      const code = prompt('Enter barcode:')
      if (code) openScanned(code)
    }
  }

  // Every way a barcode reaches the list (camera, the fallback prompt, a USB
  // scanner) does the same: open the product it belongs to, or search for it.
  function openScanned(code) {
    const match = findProductByBarcode(products, code)
    if (match) { setEditItem(match); showToast('Found: ' + match.name, { type: 'success' }); return }
    setSearch(String(code).trim())
    showToast('No product has the barcode ' + String(code).trim() + '.', { type: 'info' })
  }

  // A USB scanner types into whichever field has focus and presses Enter. On
  // the list (no dialog open) a scan opens its product wherever focus is,
  // instead of piling digits into the search box or pressing a focused button.
  // The dialogs handle their own scans (ProductModal, RestockModal); fields
  // outside Inventory are left alone.
  const inventoryRoot = useRef(null)
  const dialogOpen = showAdd || !!editItem || !!showRestock || !!historyItem || showUpload || showCleanup || !!duplicateWarning || !!deleteTarget || showBulkEdit || !!deleteMode || showDeleted || showMerged || !!pricing
  useKeyboardScanner({
    ignore: (e) => {
      const t = e.target
      if (!inventoryRoot.current || !t || t.tagName === 'TEXTAREA' || t.isContentEditable) return true
      if (t.closest?.('[role="dialog"], [aria-modal="true"]')) return true
      return (t.tagName === 'INPUT' || t.tagName === 'SELECT') && !inventoryRoot.current.contains(t)
    },
    snapshot: () => ({ search }),
    onScan: (code, snap) => { setSearch(snap.search); openScanned(code) },
  }, { window: true, enabled: catalogReady && !scanning && !dialogOpen })

  // The occasional actions, under "More" (each still behind its own permission).
  const moreActions = [
    // The preview shows costs, so a bulk update needs both permissions (the database checks again).
    ...(perms?.canEditPrice && canSeeCost ? [{ label: 'Bulk price update', icon: <Percent size={15} />, onClick: () => setPricing('bulk') }] : []),
    ...(perms?.canEditPrice ? [{ label: 'Default markups', icon: <SlidersHorizontal size={15} />, onClick: () => setPricing('defaults') }, { separator: true }] : []),
    { label: 'Download CSV template', icon: <Download size={15} />, onClick: downloadTemplate },
    ...(canBulkDelete ? [
      { label: 'Recently deleted', icon: <RotateCcw size={15} />, onClick: () => setShowDeleted(true) },
      { label: 'Recently merged', icon: <GitMerge size={15} />, onClick: () => setShowMerged(true) },
    ] : []),
    ...(isOwner && canBulkDelete && catalogReady && products.length > 0 ? [
      { separator: true },
      { label: 'Delete all & re-upload', icon: <Trash2 size={15} />, danger: true, onClick: () => setDeleteMode('all') },
    ] : []),
  ]

  // The row's three-dot menu, shared by the table's pinned last column and the phone card. Each entry follows the same
  // permission its button always had; the database checks each again.
  const rowActions = (p) => {
    const stocked = (p.cat || p.category || '') !== 'Services'
    const items = [
      { label: 'Edit product', icon: <Pencil size={16} />, onClick: () => setEditItem(p) },
      ...(stocked && perms?.canEditStock ? [{ label: 'Add stock', icon: <Plus size={16} />, onClick: () => setShowRestock(p) }] : []),
      ...(stocked ? [{ label: 'View stock history', icon: <History size={16} />, onClick: () => setHistoryItem(p) }] : []),
      ...(perms?.canDelete ? [{ separator: true }, { label: 'Delete product', icon: <Trash2 size={16} />, danger: true, onClick: () => askDelete(p) }] : []),
    ]
    return (
      <ActionMenu floating items={items} triggerLabel={'Actions for ' + p.name} menuLabel={'Actions for ' + p.name}
        triggerStyle={{ width: 40, height: 40, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', color: navy }}
        openTriggerStyle={{ background: tealMist, borderColor: tealDeep }}>
        <MoreVertical size={18} aria-hidden='true' />
      </ActionMenu>
    )
  }

  return (
    <>
    <style>{`.spin{animation:spin 0.8s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}`}</style>
    <div ref={inventoryRoot}>
      {/* The page heading and one row of actions: the everyday ones on the row (upload, export, add), the occasional
          ones (template, recently deleted / merged, delete all) under "More", so the row stays one line on a laptop. */}
      <SectionHead title='Inventory' sub='Manage products, stock and CareFind listings' actions={<>
        {perms?.canDelete && catalogReady && totalDuplicateItems > 0 && (
          <button onClick={openCleanup} style={{ display: 'flex', alignItems: 'center', gap: '6px', minHeight: 40, padding: '8px 14px', borderRadius: theme.radius.md, border: `1px solid ${warning}`, background: warningBg, color: theme.amberText, fontWeight: '700', fontSize: '12px', cursor: 'pointer' }}>
            <AlertTriangle size={14} aria-hidden='true' /> Clean up {totalDuplicateItems} duplicate{totalDuplicateItems > 1 ? 's' : ''}
          </button>
        )}
        {/* An upload creates products with opening stock: "Add products" and "Edit stock" (the database refuses
            either without its permission: carehub_20270304, carehub_20270303). */}
        {perms?.canAddProducts && perms?.canEditStock && (
          <Button variant='ghost' size='sm' onClick={() => setShowUpload(true)} disabled={!catalogReady} title={waitTitle} leftIcon={<Upload size={14} aria-hidden='true' />}>Upload CSV</Button>
        )}
        {perms?.canExportReports && (
          <Button variant='ghost' size='sm' onClick={() => exportExcel()} disabled={exporting || !catalogReady} title={waitTitle} aria-busy={exporting}
            leftIcon={exporting ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}>
            {exporting ? 'Exporting…' : 'Export Excel'}
          </Button>
        )}
        <ActionMenu items={moreActions} triggerLabel='More inventory actions' menuLabel='More inventory actions'
          triggerStyle={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 40, padding: '8px 14px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: navy, fontWeight: 700, fontSize: 12 }}
          openTriggerStyle={{ background: tealMist, borderColor: tealDeep }}>
          <MoreHorizontal size={15} aria-hidden='true' /> More
        </ActionMenu>
        {/* Opening stock in the form needs "Edit stock" too: without it the field is read-only and the product starts at 0. */}
        {perms?.canAddProducts && <TealBtn onClick={() => plan.allow('adding products') && setShowAdd(true)} disabled={!catalogReady} title={waitTitle} style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Plus size={15} aria-hidden='true' /> Add product</TealBtn>}
      </>} />

      <CatalogStatusBanner catalog={catalogState} />

      {catalogLoading ? <CatalogSkeleton loadedCount={catalogState.loadedCount} /> : catalogFailed ? (
        <Card><ErrorState message={catalogState.error || "We couldn't load your products."} onRetry={catalogState.reload} /></Card>
      ) : (<>

      {/* Search first (pharmacy feedback 2026-12, item 4), then the six stock-position indicators, always visible
          (Inventory-Stock-Position.md). Category and the stock alerts sit behind "Filters". */}
      <InventorySearchBar
        search={search} onSearch={setSearch} onScan={startScan}
        categories={cats} category={catFilter} onCategory={setCatFilter}
        alerts={alerts} alertCounts={alertCounts} onToggleAlert={onToggleAlert}
        onClear={clearFilters} />

      {products.length > 0 && (
        <InventorySummary stats={stats} costState={costState} shownCount={filtered.length} totalCount={products.length}
          onShowExpired={alerts.length === 1 && alerts[0] === 'expired' ? undefined : () => setAlerts(['expired'])} />
      )}

      {scanning && (
        <div style={{ marginBottom: '16px', borderRadius: theme.radius.lg, overflow: 'hidden', border: `2px solid ${tealDeep}`, position: 'relative', background: 'black' }}>
          <video id='inv-cam' style={{ width: '100%', maxHeight: '240px', objectFit: 'cover', display: 'block' }} autoPlay playsInline muted />
          <button onClick={() => { setScanning(false); const v = document.getElementById('inv-cam'); if (v?.srcObject) { v.srcObject.getTracks().forEach(t => t.stop()); v.srcObject = null } }}
            style={{ position: 'absolute', top: '8px', right: '8px', padding: '6px 14px', borderRadius: '8px', border: 'none', background: danger, color: 'white', fontWeight: '700', cursor: 'pointer' }}>Stop</button>
        </div>
      )}

      {products.length === 0 ? (
        <Empty icon={<Package size={56} strokeWidth={1.5} />} title='No products yet' description={perms?.canAddProducts ? 'Add your first product, or upload a CSV to add many at once.' : 'Products added by your team will appear here.'} action={perms?.canAddProducts ? '+ Add product' : undefined} onAction={() => plan.allow('adding products') && setShowAdd(true)} />
      ) : filtered.length === 0 ? (
        <Empty icon={<Search size={48} strokeWidth={1.5} />} cause='filtered' title='No products match' description='Try a different search, or clear the filters.' action='Clear filters' onAction={clearFilters} />
      ) : (
        <>
        {canSelect && (
          <SelectionBar count={selected.size} shownCount={filtered.length} allShownSelected={allShownSelected} onSelectAll={selectAllShown} onClear={clearSelection}>
            {canBulkEdit && <TealBtn onClick={() => setShowBulkEdit(true)} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 14px' }}><Pencil size={13} aria-hidden='true' /> Edit selected</TealBtn>}
            {canBulkDelete && <RedBtn onClick={() => setDeleteMode('selected')} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 14px' }}><Trash2 size={13} aria-hidden='true' /> Delete selected</RedBtn>}
          </SelectionBar>
        )}
        <DataTable
          rows={filtered}
          page={page}
          setPage={setPage}
          pageSize={PAGE_SIZE}
          total={filtered.length}
          count={`${filtered.length} product${filtered.length !== 1 ? 's' : ''}`}
          onRetry={loadProducts}
          columns={[
            ...(canSelect ? [{
              key: 'select', label: 'Select',
              render: p => (
                <input type='checkbox' checked={selected.has(p.id)} onChange={() => toggleSelected(p.id)} onClick={e => e.stopPropagation()}
                  aria-label={'Select ' + p.name} style={{ width: 18, height: 18, cursor: 'pointer', accentColor: tealDeep }} />
              ),
            }] : []),
            // Desktop fit (pharmacy feedback 2026-12, item 5): related values share a column (generic name and shelf under
            // the product, wholesale under retail, margin under cost, status with stock), so the table fits a laptop
            // and Edit / Delete stay in view (the Actions column is also pinned to the right edge by DataTable).
            {
              key: 'name', label: 'Product', sortable: true,
              render: p => {
                const Icon = productIcon(p)
                const generic = p.generic_name || p.genericName
                return (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 180 }}>
                    <div style={{ width: 30, height: 30, borderRadius: theme.radius.full, background: tealMist, color: tealDeep, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><Icon size={15} aria-hidden='true' /></div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: '700', fontSize: '13px', color: navy, textTransform: 'uppercase', overflowWrap: 'anywhere' }}>{p.name}</div>
                      {(generic || p.shelf_label) && (
                        <div style={{ fontSize: '11.5px', color: gray500, marginTop: 2 }}>
                          {[generic, p.shelf_label ? 'Shelf ' + p.shelf_label : null].filter(Boolean).join(' · ')}
                        </div>
                      )}
                      {p.barcode && <div style={{ fontSize: '11px', color: gray600, marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>SKU {p.barcode}</div>}
                    </div>
                  </div>
                )
              },
            },
            {
              key: 'cat', label: 'Category', sortable: true,
              sortValue: p => p.cat || p.category || '',
              render: p => <Pill label={p.cat || p.category || ''} type='teal' />,
            },
            {
              key: 'price', label: 'Price', sortable: true, align: 'right',
              sortValue: p => retailPrice(p) ?? wholesalePrice(p),
              render: p => (
                <div style={{ whiteSpace: 'nowrap' }}>
                  {retailPrice(p) != null
                    ? <div style={{ fontSize: '13px', fontWeight: '700', color: navy }}>{fmt(p.price)}</div>
                    : <div style={{ fontSize: '12px', color: gray400 }}>Retail not set</div>}
                  {wholesalePrice(p) != null && <div style={{ fontSize: '11.5px', color: gray500, marginTop: 2 }}>Wholesale {fmt(p.wholesale_price)}</div>}
                </div>
              ),
            },
            ...(canSeeCost ? [{
              key: 'cost_price', label: 'Cost Price', sortable: true, align: 'right',
              render: p => {
                // Markup on cost (lib/pricingMath.js, Markup-and-Margin.md): (selling price − cost) ÷ cost, on the retail
                // price, or the wholesale price when that is the only one.
                const markup = markupPct(referencePrice(p), p.cost_price)
                return (
                  <div style={{ whiteSpace: 'nowrap' }}>
                    <div style={{ fontSize: '13px', color: gray500 }}>{p.cost_price ? fmt(p.cost_price) : 'Not set'}</div>
                    {markup !== null && <div style={{ fontSize: '11.5px', fontWeight: '700', marginTop: 2, color: markup < 0 ? danger : success }}>{formatPct(markup)} markup</div>}
                    {/* Value at cost of the units that can be sold (the summary's rule: no expired, held or negative stock). */}
                    {p.cost_price > 0 && availableQuantity(p) > 0 && <div style={{ fontSize: '11.5px', color: gray600, marginTop: 2 }}>Value {fmt(Math.round(availableQuantity(p) * p.cost_price * 100) / 100)}</div>}
                  </div>
                )
              },
            }] : []),
            {
              key: 'stock', label: 'Stock', sortable: true, align: 'right',
              render: p => {
                const cat = p.cat || p.category || ''
                const service = cat === 'Services'
                const low = isLowStock(p)
                const out = !service && p.stock <= 0
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                    <span style={{ fontSize: '14px', fontWeight: '900', color: out ? danger : low ? warning : navy }}>{service ? '∞' : p.stock}</span>
                    {service ? <Pill label='Service' type='blue' /> : out ? <Pill label='Out of Stock' type='red' /> : low ? <Pill label='Low Stock' type='amber' /> : <Pill label='In Stock' type='green' />}
                    {!service && unavailableReason(p) === 'quarantined' && <Pill label='On hold' type='gray' />}
                    {!service && <span style={{ fontSize: '11px', color: gray600, whiteSpace: 'nowrap' }}>Reorder at {reorderLevelOf(p)}</span>}
                    {p.updated_at && <span style={{ fontSize: '11px', color: gray500, whiteSpace: 'nowrap' }} title={'Last updated ' + String(p.updated_at)}>Updated {shortDay(p.updated_at)}</span>}
                  </div>
                )
              },
            },
            {
              key: 'carefind', label: 'CareFind', align: 'center',
              render: p => (
                <button onClick={() => toggleCareFind(p)} aria-label='Toggle CareFind listing' aria-pressed={p.list_on_carefind !== false}
                  style={{ width: '36px', height: '20px', borderRadius: '10px', border: 'none', cursor: 'pointer', position: 'relative', background: p.list_on_carefind !== false ? tealDeep : theme.gray200 }}>
                  <div style={{ position: 'absolute', top: '2px', left: p.list_on_carefind !== false ? '18px' : '2px', width: '16px', height: '16px', borderRadius: '50%', background: 'white', transition: 'left 0.2s' }} />
                </button>
              ),
            },
            {
              key: 'expiry_date', label: 'Expiry', sortable: true,
              sortValue: p => p.expiry_date || '',
              render: p => <ExpiryText p={p} />,
            },
          ]}
          rowStyle={p => {
            const cat = p.cat || p.category || ''
            const low = isLowStock(p)
            const out = cat !== 'Services' && p.stock <= 0
            return { background: out ? dangerBg : low ? warningBg : 'white' }
          }}
          actions={p => rowActions(p)}
          mobileCard={p => <InventoryRowCard p={p} canSelect={canSelect} selected={selected.has(p.id)} onToggle={() => toggleSelected(p.id)} canSeeCost={canSeeCost} actions={rowActions(p)} />}
        />
        </>
      )}
      </>)}

      {showBulkEdit && (
        <BulkEditModal products={selectedProducts} perms={perms} categories={productCategories.categories}
          runUpdates={runUpdates} onClose={() => setShowBulkEdit(false)} />
      )}
      {deleteMode && (
        <DeleteProductsModal mode={deleteMode} count={deleteMode === 'all' ? products.length : selectedProducts.length}
          canBackup={!!perms?.canExportReports}
          onBackup={() => exportExcel(deleteMode === 'all' ? products : selectedProducts)}
          onDelete={() => runDelete(deleteMode)}
          onRestore={restoreDeletion}
          onUpload={() => { setDeleteMode(null); setShowUpload(true) }}
          onClose={() => setDeleteMode(null)} />
      )}
      {showDeleted && (
        <RecentlyDeletedModal loadDeletions={() => productRepository.getDeletions(brand.id)} onRestore={restoreDeletion} onClose={() => setShowDeleted(false)} />
      )}
      {showMerged && (
        <RecentlyMergedModal loadMerges={() => productRepository.getMerges(brand.id)} onRestore={restoreMerge} onClose={() => setShowMerged(false)} />
      )}

      {pricing && (
        <Suspense fallback={<Loading text='Opening…' />}>
          {pricing === 'bulk'
            ? <BulkPriceUpdateModal brand={brand} onClose={() => setPricing(null)} onApplied={() => catalogState.reload?.()} />
            : <MarkupDefaultsModal brand={brand} showToast={showToast} onClose={() => setPricing(null)} />}
        </Suspense>
      )}

      {historyItem && (
        <Suspense fallback={<Loading text='Opening movement history…' />}>
          <ProductMovementHistory brand={brand} product={historyItem} role={role} perms={perms} onClose={() => setHistoryItem(null)} />
        </Suspense>
      )}

      {/* Add/Edit Product Modal */}
      {(showAdd || editItem) && (
        <ProductModal
          product={editItem}
          units={editItem ? productUnits.unitsOf(editItem.id) : []}
          onUnits={canSetUnits && editItem ? () => setUnitsItem(editItem) : null}
          unitsAvailable={productUnits.status === 'ready'}
          products={products}
          perms={perms}
          showToast={showToast}
          categories={productCategories.categories}
          onCreateCategory={productCategories.create}
          onSave={async (data) => { await saveProduct(data, !!editItem); setShowAdd(false); setEditItem(null) }}
          onClose={() => { setShowAdd(false); setEditItem(null) }}
        />
      )}

      {unitsItem && (
        <ProductUnitsModal product={unitsItem} units={productUnits.unitsOf(unitsItem.id)} names={productUnits.names} canEditPrice={!!perms?.canEditPrice} showToast={showToast}
          onSaved={(saved) => { productUnits.setUnitsOf(unitsItem.id, saved); setUnitsItem(null) }} onClose={() => setUnitsItem(null)} />
      )}

      {/* Restock Modal */}
      {showRestock && (
        <RestockModal
          product={showRestock}
          units={productUnits.unitsOf(showRestock.id)}
          showToast={showToast}
          onRestock={async (qty, details) => { if (await handleRestock(showRestock, qty, details)) setShowRestock(null) }}
          onClose={() => setShowRestock(null)}
        />
      )}

      {/* Upload Modal: every row is accounted for (docs/architecture/Bulk-Uploads-and-Debt-Linking.md) */}
      <InventoryImportModal
        show={showUpload}
        onClose={() => setShowUpload(false)}
        existing={products}
        remaining={Math.max(0, planLimitsFor(brand?.plan).maxProducts - products.length)}
        catalogReady={catalogReady}
        businessId={brand.id}
        allow={plan.allow}
        onSaved={applySaved}
      />

      {/* Clean Up Duplicates Modal — review each group, tick the ones to merge */}
      <Modal show={showCleanup} onClose={() => setShowCleanup(false)} title='Clean Up Duplicate Products'>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ padding: '14px', borderRadius: '12px', background: warningBg, border: `1px solid ${warning}`, fontSize: '13px', color: theme.amberText, lineHeight: '1.7' }}>
            Found <strong>{duplicateGroups.length}</strong> possible group(s) of duplicates: same brand name, generic name and strength. Check each group, then tick the ones that really are the same product. Merging keeps one product per group, adds the others' current stock to it and moves their batches, orders, reviews and shop listing to it. A merge can be undone from <strong>Recently merged</strong>. Products with different barcodes are different products and cannot be merged.
          </div>

          <div role='group' aria-label='Duplicate groups' style={{ maxHeight: '360px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {duplicateGroups.map((group, gi) => {
              const keeper = keeperOf(group)
              const conflict = hasBarcodeConflict(group)
              const chosen = mergeChoice.has(keeper.id) && !conflict
              const boxId = 'merge-group-' + keeper.id
              return (
                <div key={keeper.id} style={{ padding: '12px', borderRadius: '10px', border: `1px solid ${conflict ? danger : chosen ? tealDeep : warning}`, background: conflict ? dangerBg : warningBg }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                    <input id={boxId} type='checkbox' checked={chosen} disabled={conflict || cleaningUp} onChange={() => toggleMergeChoice(keeper.id)}
                      aria-describedby={conflict ? boxId + '-why' : undefined} style={{ width: 18, height: 18, accentColor: tealDeep, cursor: conflict ? 'not-allowed' : 'pointer' }} />
                    <label htmlFor={boxId} style={{ fontSize: '12px', fontWeight: '700', color: conflict ? danger : navy, cursor: conflict ? 'not-allowed' : 'pointer' }}>
                      Group {gi + 1}: merge {group.length} into {keeper.name}
                    </label>
                  </div>
                  {conflict && (
                    <div id={boxId + '-why'} style={{ fontSize: '12px', color: danger, fontWeight: 600, marginBottom: 6 }}>
                      Different barcodes: these are different products and cannot be merged.
                    </div>
                  )}
                  {group.map(p => {
                    const info = describeForReview(p)
                    return (
                      <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, padding: '6px 8px', borderRadius: '6px', background: theme.gray50, marginBottom: '4px', fontSize: '12px' }}>
                        <div style={{ minWidth: 0 }}>
                          {p.id === keeper.id && <Pill label='Kept' type='teal' style={{ marginRight: 6 }} />}
                          <span style={{ fontWeight: '600' }}>{p.name}</span>
                          {(p.generic_name || p.genericName) && <span style={{ color: gray500 }}> · {p.generic_name || p.genericName}</span>}
                          <span style={{ color: gray500 }}> · {info.strength ? 'strength ' + info.strength : 'no strength'} · {info.barcode ? 'barcode ' + info.barcode : 'no barcode'}</span>
                        </div>
                        <span style={{ color: gray500, fontWeight: '600' }}>{p.stock} units · {priceSummary(p)}</span>
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </div>

          <div style={{ display: 'flex', gap: '10px' }}>
            <GhostBtn onClick={() => setShowCleanup(false)} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn>
            <button onClick={mergeChosenDuplicates} disabled={cleaningUp || chosenGroups.length === 0}
              style={{ flex: 1, padding: '12px', borderRadius: theme.radius.md, border: 'none', background: cleaningUp || chosenGroups.length === 0 ? theme.gray200 : tealDeep, color: cleaningUp || chosenGroups.length === 0 ? gray400 : 'white', fontWeight: '800', fontSize: '14px', cursor: cleaningUp || chosenGroups.length === 0 ? 'not-allowed' : 'pointer' }}>
              {cleaningUp ? 'Merging...' : chosenGroups.length === 0 ? 'Tick the groups to merge' : 'Merge ' + chosenGroups.length + ' group(s)'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Duplicate Product Warning */}
      <Modal show={!!duplicateWarning} onClose={() => setDuplicateWarning(null)} title='Product Already Exists'>
        {duplicateWarning && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '14px', borderRadius: '12px', background: warningBg, border: `1px solid ${warning}`, fontSize: '13px', color: theme.amberText, lineHeight: '1.7' }}>
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>A product with the same brand name, generic name and strength may already be in your inventory. Update it, or add this one as a separate product if it is different.</span>
            </div>

            <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
              <div style={{ flex: 1, padding: '12px', borderRadius: '10px', border: `1px solid ${border}`, background: bg }}>
                <div style={{ fontSize: '10px', fontWeight: '700', color: gray400, marginBottom: '6px' }}>Already in your inventory</div>
                <div style={{ fontWeight: '700', fontSize: '14px' }}>{duplicateWarning.existing.name}</div>
                {(duplicateWarning.existing.generic_name || duplicateWarning.existing.genericName) && (
                  <div style={{ fontSize: '12px', color: gray500, marginTop: '2px' }}>{duplicateWarning.existing.generic_name || duplicateWarning.existing.genericName}</div>
                )}
                <div style={{ fontSize: '12px', color: gray500, marginTop: '2px' }}>Strength: {productIdentity(duplicateWarning.existing).strength || 'not stated'}</div>
                <div style={{ fontSize: '13px', fontWeight: '700', color: tealDeep, marginTop: '6px' }}>{priceSummary(duplicateWarning.existing)}</div>
                <div style={{ fontSize: '12px', color: gray500 }}>{duplicateWarning.existing.stock} in stock</div>
              </div>
              <ArrowRight size={18} color={gray300} />
              <div style={{ flex: 1, padding: '12px', borderRadius: '10px', border: `1px solid ${theme.border}`, background: theme.gray50 }}>
                <div style={{ fontSize: '10px', fontWeight: '700', color: tealDeep, marginBottom: '6px' }}>YOU'RE ADDING</div>
                <div style={{ fontWeight: '700', fontSize: '14px' }}>{duplicateWarning.incoming.name}</div>
                {duplicateWarning.incoming.generic_name && (
                  <div style={{ fontSize: '12px', color: theme.textFaint, marginTop: '2px' }}>{duplicateWarning.incoming.generic_name}</div>
                )}
                <div style={{ fontSize: '12px', color: theme.textFaint, marginTop: '2px' }}>Strength: {productIdentity(duplicateWarning.incoming).strength || 'not stated'}</div>
                <div style={{ fontSize: '13px', fontWeight: '700', color: tealDeep, marginTop: '6px' }}>{priceSummary(duplicateWarning.incoming)}</div>
                <div style={{ fontSize: '12px', color: theme.textFaint }}>+{duplicateWarning.incoming.stock} units</div>
              </div>
            </div>

            <div style={{ padding: '10px 14px', borderRadius: '10px', background: theme.gray50, fontSize: '12px', color: theme.gray600 }}>
              Updating will add {duplicateWarning.incoming.stock || 0} units to the existing product's stock{perms?.canEditPrice ? ' and apply the new price you entered' : '. Prices stay as they are: only roles with price permission can change them'}.
            </div>

            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <GhostBtn onClick={() => setDuplicateWarning(null)} style={{ flex: '1 1 120px', padding: '12px' }}>Cancel</GhostBtn>
              <GhostBtn onClick={addAnywayFromDuplicate} disabled={addingAnyway} style={{ flex: '1 1 160px', padding: '12px' }}>{addingAnyway ? 'Adding...' : 'Add as a separate product'}</GhostBtn>
              <TealBtn onClick={updateExistingFromDuplicate} style={{ flex: '1 1 160px', padding: '12px' }}>Update Existing Product</TealBtn>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog show={!!deleteTarget} onClose={() => setDeleteTarget(null)} onConfirm={handleDelete}
        title='Delete this product?'
        consequence={`This removes "${deleteTarget?.name || 'this product'}" and its stock from your inventory. You can bring it back from More, Recently deleted.`}
        confirmLabel='Delete' />

      <Toast msg={toastMsg} type={toastType} actionLabel={toastActionLabel} onAction={toastOnAction} />
    </div>
    </>
  )
}

// Which product a duplicate group keeps: the one with a cost price, then a
// barcode, then the most stock (the rule the cleanup has always used, shown in
// the dialog so the owner sees it before merging). Its id also identifies the
// group for the ticks.
// "12 Dec 2026": the business day of a stored time (lib/businessDay.js), formatted as a calendar date.
function shortDay(value, today = businessDate()) {
  const d = businessDateOf(value)
  if (!d) return ''
  // The year only when it is not this business year: "6 Dec" keeps the Stock column narrow, "6 Dec 2025" stays unambiguous.
  const year = d.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }
  return new Date(d + 'T00:00:00Z').toLocaleDateString('en-NG', { day: 'numeric', month: 'short', ...year, timeZone: 'UTC' })
}

// A product's expiry in words: Not set, EXPIRED, "N days left" (60 days or fewer) or "Exp Mon YYYY".
function ExpiryText({ p }) {
  if (!p.expiry_date) return <span style={{ color: gray500 }}>Not set</span>
  const days = Math.ceil((new Date(p.expiry_date) - new Date()) / (1000 * 60 * 60 * 24))
  if (days < 0) return <span style={{ color: danger, fontWeight: '700' }}>EXPIRED</span>
  if (days <= 60) return <span style={{ color: theme.amberText, fontWeight: '700' }}>{days} days left</span>
  return <span style={{ color: navy, fontWeight: '700' }}>Exp {new Date(p.expiry_date).toLocaleDateString('en-NG', { month: 'short', year: 'numeric' })}</span>
}

// One product on a phone: name, category and SKU; stock with its status in words; prices, reorder level and expiry;
// then the same actions as the table row. Selection keeps its checkbox.
function InventoryRowCard({ p, canSelect, selected, onToggle, canSeeCost, actions }) {
  const cat = p.cat || p.category || ''
  const service = cat === 'Services'
  const low = isLowStock(p)
  const out = !service && p.stock <= 0
  const [label, type] = service ? ['Service', 'blue'] : out ? ['Out of Stock', 'red'] : low ? ['Low Stock', 'amber'] : ['In Stock', 'green']
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        {canSelect && (
          <input type='checkbox' checked={selected} onChange={onToggle} onClick={e => e.stopPropagation()} aria-label={'Select ' + p.name}
            style={{ width: 20, height: 20, marginTop: 2, cursor: 'pointer', accentColor: tealDeep, flexShrink: 0 }} />
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 13.5, color: navy, overflowWrap: 'anywhere' }}>{p.name}</div>
          <div style={{ fontSize: 11.5, color: gray600, marginTop: 2 }}>
            {[cat, p.barcode ? 'SKU ' + p.barcode : null, p.shelf_label ? 'Shelf ' + p.shelf_label : null].filter(Boolean).join(' · ')}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4, flexShrink: 0 }}>
          <span style={{ fontSize: 16, fontWeight: 900, color: out ? danger : low ? warning : navy }}>{service ? '∞' : p.stock}</span>
          <Pill label={label} type={type} />
        </div>
        {actions}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', fontSize: 12, color: gray600 }}>
        <span>Price <strong style={{ color: navy }}>{retailPrice(p) != null ? fmt(p.price) : 'Not set'}</strong></span>
        {wholesalePrice(p) != null && <span>Wholesale <strong style={{ color: navy }}>{fmt(p.wholesale_price)}</strong></span>}
        {canSeeCost && <span>Cost <strong style={{ color: navy }}>{p.cost_price ? fmt(p.cost_price) : 'Not set'}</strong></span>}
        {!service && <span>Reorder at {reorderLevelOf(p)}</span>}
        {!service && <span>Expiry <ExpiryText p={p} /></span>}
      </div>
    </div>
  )
}

function keeperOf(group) {
  return [...group].sort((a, b) => {
    const aScore = (a.cost_price > 0 ? 2 : 0) + (a.barcode ? 1 : 0)
    const bScore = (b.cost_price > 0 ? 2 : 0) + (b.barcode ? 1 : 0)
    if (aScore !== bScore) return bScore - aScore
    return (b.stock || 0) - (a.stock || 0)
  })[0]
}

function ProductModal({ product, units = [], onUnits = null, unitsAvailable = false, products = [], perms, onSave, onClose, showToast, categories = [], onCreateCategory }) {
  const [form, setForm] = useState(product ? { ...product, cat: product.cat || product.category, expiry_date: product.expiry_date } : { emoji: '💊', cat: 'Medicines', list_on_carefind: true, show_price: true, sale_type: 'retail', price_unit: 'piece', min_purchase: '', expiry_date: '' })
  const [saving, setSaving] = useState(false)
  const f = (k, v) => setForm(p => ({ ...p, [k]: v }))
  const isEdit = !!product
  // A USB scan anywhere in this dialog is the product's barcode: whatever it
  // typed into Stock, a price or any other field is undone, the code goes into
  // Barcode, and the scanner's Enter does not press Save.
  const scanArea = useRef(null)
  useScansInDialog(scanArea, {
    snapshot: () => form,
    onScan: (code, before) => {
      setForm(() => ({ ...before, barcode: code }))
      const owner = findProductByBarcode(products, code)
      if (owner && owner.id !== product?.id) showToast('Barcode ' + code + ' already belongs to ' + owner.name + '.', { type: 'warning' })
      else showToast('Scanned ' + code + ' into Barcode.', { type: 'info' })
    },
  })
  const canEditPrice = !isEdit || perms?.canEditPrice
  // Cost price and margin are shown to the Owner or staff with "See cost prices"; for anyone else the field is not
  // shown and the product's cost is saved unchanged (it is still in `form`).
  const canSeeCost = !!perms?.canViewCostPrice

  const isService = (form.cat || form.category) === 'Services'
  const hasSaleFields = !isService

  const setSaleType = (t) => {
    const currentUnit = form.price_unit
    f('sale_type', t)
    if (!isUnitValidForSaleType(currentUnit, t)) f('price_unit', '')
  }

  const save = async () => {
    // Retail and wholesale prices are both optional; a price that is entered must be a number, 0 or more
    // (productFormProblem, shared with Commerce's Add product).
    const problem = productFormProblem(form)
    if (problem) { showToast(problem, { type: /not valid for/.test(problem) ? 'error' : 'warning' }); return }
    // The reorder level is the user's: 0 stays 0, blank is 1 (lib/reorderLevel.js).
    const reorderLevel = parseReorderLevel(form.reorder_level)
    setSaving(true)
    const { sale_type: _st, price_unit: _pu, min_purchase: _mp, show_price: _sp, expiry_date: _ed, ...restForm } = form
    const saleData = hasSaleFields
      ? {
          sale_type: form.sale_type || 'retail',
          price_unit: form.price_unit || null,
          min_purchase: form.min_purchase ? Number(form.min_purchase) : null,
        }
      : {}
    // On an edit, stock is only sent when the user changed it. The form was
    // filled from the page's product list, which goes stale as POS sells, so
    // sending it back unchanged reset stock to that old figure on every price
    // or name edit. A changed value is a deliberate count correction.
    const { stock: _stock, ...withoutStock } = restForm
    const stockTouched = !isEdit || String(form.stock ?? '') !== String(product.stock ?? '')
    const stockData = isService ? { stock: 999 } : stockTouched ? { stock: parseInt(form.stock) || 0 } : {}
    await onSave({ ...withoutStock, ...saleData, ...stockData, price: parseOptionalPrice(form.price) || 0, wholesale_price: parseOptionalPrice(form.wholesale_price) || null, cost_price: parseFloat(form.cost_price) || 0, reorder_level: reorderLevel, category: form.cat || form.category || 'Medicines', expiry_date: form.expiry_date || null })
    setSaving(false)
  }

  return (
    <Modal show title={isEdit ? 'Edit Product' : 'Add New Product'} onClose={onClose}
      footer={<><GhostBtn onClick={onClose} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn><TealBtn onClick={save} style={{ flex: 1, padding: '12px' }}>{saving ? 'Saving...' : isEdit ? 'Save Changes' : 'Add Product'}</TealBtn></>}>
      <div ref={scanArea} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <Inp label='Product Name *' value={form.name} onChange={v => f('name', v)} placeholder='e.g. Amoxicillin 500mg' required />
        <Inp label='Generic / Common Name' value={form.generic_name} onChange={v => f('generic_name', v)} placeholder='e.g. Amoxicillin' />
        <CategoryField id='product-category' label='Category' value={form.cat} onChange={v => f('cat', v)} categories={categories} onCreate={onCreateCategory} />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '12px' }}>
          <Inp label='Retail Price (₦)' value={form.price || ''} onChange={v => f('price', v)} type='number' placeholder='Optional' readOnly={!canEditPrice} />
          <Inp label='Wholesale Price (₦)' value={form.wholesale_price ?? ''} onChange={v => f('wholesale_price', v)} type='number' placeholder='Optional' readOnly={!canEditPrice} />
          {canSeeCost && <Inp label='Cost Price (₦)' value={form.cost_price} onChange={v => f('cost_price', v)} type='number' placeholder='0' readOnly={!canEditPrice} />}
        </div>
        <div style={{ fontSize: '12px', color: gray500, marginTop: '-6px' }}>
          Enter a retail price, a wholesale price, or both. The POS offers only the prices you enter.
          {!(Number(form.price) > 0) && !(Number(form.wholesale_price) > 0) && ' With neither, the product sells at ₦0 until a price is added.'}
        </div>
        {canSeeCost && Number(form.cost_price) > 0 && [['Retail', form.price], ['Wholesale', form.wholesale_price]].filter(([, v]) => Number(v) > 0).map(([label, v]) => (
          <div key={label} style={{ padding: '8px 12px', borderRadius: '8px', background: successBg, fontSize: '12px', color: success, fontWeight: '600' }}>
            {label} margin: {Math.round(((Number(v) - Number(form.cost_price)) / Number(v)) * 100)}%
          </div>
        ))}
        {!canEditPrice && <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 12px', borderRadius: '8px', background: warningBg, fontSize: '12px', color: warning }}><AlertTriangle size={13} /> Only the Owner can edit prices</div>}
        <Inp label='Barcode (optional)' value={form.barcode} onChange={v => f('barcode', v)} placeholder='Scan or type barcode' />
        <Inp label='Shelf Label' value={form.shelf_label} onChange={v => f('shelf_label', v)} placeholder='e.g. A-03, Rack B Shelf 3' />
        {isEdit && !form.expiry_date && form.cat !== 'Services' && (
          <div role="status" style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '12px 14px', borderRadius: '10px', background: warningBg, border: `1px solid ${warning}`, fontSize: '13px', color: warning, lineHeight: 1.6 }}>
            <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>No expiry date set. Add one to turn on expiry alerts and reports.</span>
          </div>
        )}
        {form.cat !== 'Services' && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <Inp label='Stock Quantity' value={form.stock} onChange={v => f('stock', v)} type='number' placeholder='0' readOnly={!perms?.canEditStock} />
            <Inp label='Reorder Level' value={form.reorder_level ?? ''} onChange={v => f('reorder_level', v)} type='number' min='0' step='1' placeholder='1' helperText='Low-stock alert at this quantity. 0 turns it off; blank uses 1.' />
            <Inp label='Expiry Date' value={form.expiry_date} onChange={v => f('expiry_date', v)} type='date' />
          </div>
        )}
        {/* Units and packaging (docs/carehub/PRODUCT_UNITS_AND_CONVERSIONS.md): saved on their own, in one step. */}
        {!isService && unitsAvailable && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', padding: '12px 14px', borderRadius: theme.radius.md, border: `1px solid ${border}` }}>
            <div style={{ flex: '1 1 200px', minWidth: 0 }}>
              <div style={{ fontSize: '12px', fontWeight: 700, color: gray600 }}>Units and packaging</div>
              <div style={{ fontSize: '12px', color: gray500, marginTop: 2, lineHeight: 1.5 }}>
                {!isEdit ? 'Save the product, then open it with Edit to add cartons, packs or cards.'
                  : units.length > 1 ? (units.reduce((a, b) => (b.factor > a.factor ? b : a)).pack)
                    : units.length === 1 ? 'Counted in ' + units[0].label : 'Counted in single units. Add cartons, packs or cards if you buy or sell in them.'}
              </div>
            </div>
            {onUnits && <GhostBtn onClick={onUnits}>{units.length ? 'Change units' : 'Set up units'}</GhostBtn>}
          </div>
        )}
        {!isService && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <Sel
              label='Sale Type'
              value={form.sale_type || 'retail'}
              onChange={setSaleType}
              options={SALE_TYPES.map(t => ({ value: t, label: SALE_TYPE_LABELS[t] || t }))}
              placeholder='Retail'
            />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <Sel
                label='Price is per'
                value={form.price_unit || ''}
                onChange={v => f('price_unit', v)}
                options={unitsForSaleType(form.sale_type || 'retail').map(u => ({ value: u, label: unitLabel(u) }))}
                placeholder='Choose unit'
              />
              <Inp
                label='Min purchase'
                value={form.min_purchase}
                onChange={v => f('min_purchase', v)}
                type='number'
                min='0'
                placeholder={form.price_unit ? `In ${form.price_unit}s` : '0'}
              />
            </div>
          </div>
        )}
        <Toggle label='List on CareFind' desc='Show this product publicly on CareFind so patients can search for it' value={form.list_on_carefind !== false} onChange={v => f('list_on_carefind', v)} />
        {!isService && form.list_on_carefind !== false && (
          // Prices on CareFind follow one business-wide setting (docs/architecture/CareFind-Price-Visibility.md);
          // the per-product toggle was retired because it overrode it.
          <p style={{ fontSize: 12, color: theme.textMid, margin: '4px 0 0' }}>Whether buyers see the price on CareFind is set for all products in Settings → "Show product prices on CareFind".</p>
        )}
      </div>
    </Modal>
  )
}

function RestockModal({ product, units: packaging = [], onRestock, onClose, showToast }) {
  const [entry, setEntry] = useState(() => blankEntry())
  const [batch, setBatch] = useState('')
  const [expiry, setExpiry] = useState('')
  const [saving, setSaving] = useState(false)
  const [key] = useState(() => intentKey('restock:' + product.id))
  // This dialog has no barcode field: a scan into Units (or onto a button) is
  // undone, never added as stock. Batch numbers may be scanned from a label,
  // so the Batch field is left alone.
  const scanArea = useRef(null)
  useScansInDialog(scanArea, {
    ignore: (e) => e.target?.id === 'restock-batch',
    snapshot: () => ({ entry, expiry }),
    onScan: (code, before) => {
      setEntry(before.entry)
      setExpiry(before.expiry)
      showToast('Scanned ' + code + ' was not added. Type the number of units to add.', { type: 'warning' })
    },
  })
  // A product tracked by batch must be received into a named batch (and an
  // expiry when tracked by expiry); the stock ledger refuses it otherwise.
  const tracking = product.tracking_mode || 'none'
  // Whole numbers only: stock is integral, and parseInt used to turn 2.5 into
  // 2 without a word.
  const units = entryBase(packaging, entry)
  const valid = units > 0
  const unitName = baseUnit(packaging)?.label
  const say = (n) => (unitName ? quantityText(n, unitName) : n + ' units')
  const handle = async () => {
    // Every press is a real increment, so a second tap while the first is in
    // flight must not add the stock twice.
    if (saving) return
    if (!valid) { showToast('Enter a whole number of units above 0 (e.g. 2, not 2.5).', { type: 'warning' }); return }
    if (tracking !== 'none' && !batch.trim()) { showToast('This product is tracked by batch. Enter its batch number.', { type: 'warning' }); return }
    if (tracking === 'batch_expiry' && !expiry) { showToast('This product is tracked by batch and expiry. Enter the expiry date.', { type: 'warning' }); return }
    setSaving(true)
    const entered = entryPayload(packaging, entry)
    const u = entryUnit(packaging, entry)
    await onRestock(units, {
      key, batch: batch.trim() || null, expiry: expiry || null,
      ...(entered ? { entered, enteredAs: `${enteredText({ label: u.label, qty: entered.qty, loose: entered.loose, base: u.base_label })} (${say(units)})` } : {}),
    })
    setSaving(false)
  }
  return (
    <Modal show title='Restock Product' onClose={onClose}
      footer={<><GhostBtn onClick={onClose} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn><TealBtn onClick={handle} disabled={saving} aria-busy={saving} style={{ flex: 1, padding: '12px', opacity: saving ? 0.7 : 1, cursor: saving ? 'wait' : 'pointer' }}>{saving ? 'Saving...' : '+ Add Stock'}</TealBtn></>}>
      <div ref={scanArea} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <div style={{ padding: '12px', borderRadius: '10px', background: bg, display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
          <span style={{ color: gray500 }}>Current stock</span><span style={{ fontWeight: '700', textAlign: 'right' }}>{say(product.stock)}{packaging.length > 1 && product.stock > 0 && <span style={{ display: 'block', fontSize: '11.5px', fontWeight: 400, color: gray500 }}>{breakdown(product.stock, packaging)}</span>}</span>
        </div>
        <UnitQuantity label={packaging.length > 1 ? 'Quantity to Add' : 'Units to Add'} id='restock-units' units={packaging} entry={entry} onChange={setEntry} min='1' placeholder='e.g. 100' required />
        {valid && <div style={{ fontSize: '12px', color: success, fontWeight: '700' }}>Expected new total: {say((product.stock || 0) + units)}</div>}
        {tracking !== 'none' && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px' }}>
            <Inp label='Batch number' id='restock-batch' value={batch} onChange={setBatch} placeholder='e.g. INS-0412' required />
            <Inp label='Expiry date' id='restock-expiry' value={expiry} onChange={setExpiry} type='date' required={tracking === 'batch_expiry'} />
          </div>
        )}
        {/* The old "Note" field was never saved anywhere. Deliveries with a
            supplier, cost, batch or expiry belong in Purchases, which keeps them. */}
        <div style={{ fontSize: '12px', color: gray500, lineHeight: 1.5 }}>Receiving a supplier delivery? Record it in Purchases to keep the supplier, cost, batch and expiry with the stock.</div>
        {product.list_on_carefind !== false && <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '10px', borderRadius: '8px', background: theme.gray50, fontSize: '12px', color: tealDeep }}><Search size={13} /> After restocking this product will show as available on CareFind</div>}
      </div>
    </Modal>
  )
}
