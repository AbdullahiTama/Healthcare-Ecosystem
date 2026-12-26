import { useState, useMemo, useRef, useEffect } from 'react'
import { Search, Plus, Minus, Package } from 'lucide-react'
import { stockValidationRepository, isCountRefusal } from './repositories'
import { isMissingObject } from '../../lib/dbErrors'
import { intentKey } from '../../lib/intentKey'
import { useAuth } from '../../providers/AuthProvider'
import { SessionUnavailableError } from '../../lib/sessionFetch'
import { theme } from '../../styles/theme'
import { Pill, Modal, GhostBtn, TealBtn, Empty, useToast, Toast } from '../../components/ui'
import { fmt } from '../../lib/utils'
import { findProductByBarcode } from '../../lib/barcodeScanner'
import { useProductUnits } from '../inventory/useProductUnits'
import { quantityText, breakdown } from '../../lib/productUnits'
import { useKeyboardScanner } from '../../hooks/useKeyboardScanner'
import { useCarefindStockCheck } from './useCarefindStockCheck'
import CarefindStockCheckBanner from './CarefindStockCheckBanner'

const REASONS = [
  'Physical stock discrepancy',
  'Damaged stock',
  'Expired stock',
  'Missing stock',
  'Excess stock found',
  'Returned stock',
  'Data correction',
  'Other',
]

// ── Pure helpers (exported for tests / parity verification) ────────────────
export function parseAdjustmentQty(val) {
  const parsed = parseInt(val, 10)
  const n = Number.isNaN(parsed) ? 0 : parsed
  return Math.max(0, Math.min(n, 10000))
}

// The stock as shown (negative included) and what the adjustment makes of it.
// The server applies the adjustment to the stock as it is when the count is
// saved, so a sale made meanwhile is kept; this is the preview of that.
export function previewStock(item) {
  const prev = parseInt(item.currentStock, 10) || 0
  // Typed in one of the product's packaging units when one was chosen (`unit`, lib/productUnits.js).
  const qty = parseAdjustmentQty(item.adjustmentQty) * (item.unit?.factor || 1)
  return { prev, qty, next: item.direction === '-' ? prev - qty : prev + qty }
}

// Only a removal can take stock below zero; adding to a negative stock is allowed.
export function removesTooMuch(item) {
  return item.direction === '-' && previewStock(item).next < 0
}

// Expiry dates (carehub_20270129_stock_count_expiry). A count can correct a product's expiry: the date is saved with
// the quantity, in one transaction, and the count history keeps the date before and after. Services have no expiry;
// a batch-tracked product's dates live on its batches, so neither shows the field.
export function toDateInput(value) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(value || ''))
  return m ? m[1] : ''
}

export function expiryEditable(product) {
  const cat = product?.cat || product?.category || ''
  return cat !== 'Services' && (product?.tracking_mode || 'none') === 'none'
}

// The date to save for this line, or null when the expiry is unchanged (or was emptied: clearing is done in
// Inventory, a count only sets a date).
export function expiryChange(item) {
  if (!expiryEditable(item.product)) return null
  const next = toDateInput(item.expiryDate)
  return next && next !== toDateInput(item.product.expiry_date) ? next : null
}

// Prices (carehub_20270221_stock_count_prices). A count can correct the selling (retail) price and, for people
// allowed to see cost prices, the cost price. Both need "Edit prices"; the database checks the same rule. The inputs
// hold text as typed; a blank field or a value equal to the product's current price is not a change.
const PRICE_RE = /^\d{1,10}(\.\d{1,2})?$/
export const MAX_PRICE = 1000000000

export function toPriceInput(value) {
  if (value == null || value === '') return ''
  const n = Number(value)
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : ''
}

// '' when the typed amount is acceptable (or blank), else the message to show under the field.
export function priceInputError(value) {
  const s = String(value ?? '').trim()
  if (s === '') return ''
  if (!PRICE_RE.test(s) || Number(s) > MAX_PRICE) return 'Enter an amount of 0 or more, with up to 2 decimals.'
  return ''
}

function changedAmount(input, current) {
  const s = String(input ?? '').trim()
  if (s === '' || priceInputError(s)) return null
  const next = Math.round(Number(s) * 100) / 100
  const now = Math.round((Number(current) || 0) * 100) / 100
  return next === now ? null : next
}

// The selling price to save for this line, or null when it is unchanged.
export function priceChange(item) {
  return changedAmount(item.price, item.product.price)
}

// The cost price to save, or null. A line opened by someone who cannot see costs has no costPrice at all.
export function costChange(item) {
  if (item.costPrice === undefined) return null
  return changedAmount(item.costPrice, item.product.cost_price)
}

export function linePriceProblem(item) {
  return priceInputError(item.price) || (item.costPrice === undefined ? '' : priceInputError(item.costPrice))
}

// A line counts as changed when it adjusts the quantity, corrects the expiry or corrects a price.
export function lineChanged(item) {
  return parseAdjustmentQty(item.adjustmentQty) > 0 || expiryChange(item) !== null || priceChange(item) !== null || costChange(item) !== null
}

// Today as YYYY-MM-DD in the device's time zone (an expiry is a calendar date).
function todayInput() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function formatExpiry(value) {
  const v = toDateInput(value)
  if (!v) return 'not set'
  const [y, m, d] = v.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' })
}

// withCost: the person counting may see cost prices, so the line carries the cost for correction.
export function worksheetLine(product, { withCost = false } = {}) {
  return {
    product, currentStock: product.stock, adjustmentQty: 0, direction: '+', reason: '', expiryDate: toDateInput(product.expiry_date),
    price: toPriceInput(product.price),
    ...(withCost ? { costPrice: toPriceInput(product.cost_price) } : {}),
  }
}

export function buildValidationItems(worksheet) {
  return worksheet.map(w => {
    const { prev, qty, next: newStock } = previewStock(w)
    const newExpiry = expiryChange(w)
    const newPrice = priceChange(w)
    const newCost = costChange(w)
    return {
      product_id: w.product.id,
      product_name: w.product.name,
      shelf_label: w.product.shelf_label || null,
      previous_stock: prev,
      adjustment_qty: qty,
      adjustment_direction: w.direction === '-' ? '-' : '+',
      new_stock: newStock,
      reason: w.reason || null,
      ...(w.unit && !w.unit.is_base && qty > 0 ? { entered: { unit_id: w.unit.id, qty: parseAdjustmentQty(w.adjustmentQty) } } : {}),
      unit_price: w.product.price,
      ...(newExpiry ? { new_expiry_date: newExpiry } : {}),
      ...(newPrice !== null ? { new_price: newPrice } : {}),
      ...(newCost !== null ? { new_cost_price: newCost } : {}),
    }
  })
}

export default function StockValidation({ brand, products, loadProducts, perms, role }) {
  const { auth } = useAuth()
  // Same rules as Inventory ▸ Edit: prices need "Edit prices"; the cost is shown only to roles that may see it.
  const canEditPrice = role === 'Owner' || !!perms?.canEditPrice
  const canSeeCost = role === 'Owner' || !!perms?.canViewCostPrice
  const { unitsOf } = useProductUnits(brand?.id)
  const newLine = (product) => worksheetLine(product, { withCost: canSeeCost })
  const { msg: toastMsg, type: toastType, show: showToast } = useToast()
  const [worksheet, setWorksheet] = useState([])
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('All')
  const [showSummary, setShowSummary] = useState(false)
  const [saving, setSaving] = useState(false)
  const [inlineError, setInlineError] = useState('')
  const rowRefs = useRef({})
  // One key per worksheet as saved: retrying the same worksheet is recognised by
  // the server; any change to the worksheet makes it a new count.
  const requestKey = useRef(null)
  // CareFind listings with no stock check in the last week (carefindStockCheck.js): the prompt above the count.
  const carefindCheck = useCarefindStockCheck(brand?.id)

  const categories = useMemo(() => {
    const cats = new Set(products.map(p => p.cat || p.category))
    return ['All', ...Array.from(cats).sort()]
  }, [products])

  const filteredProducts = useMemo(() => {
    return products.filter(p => {
      const pCat = p.cat || p.category || ''
      if (categoryFilter !== 'All' && pCat !== categoryFilter) return false
      if (search) {
        const q = search.toLowerCase()
        const inName = (p.name || '').toLowerCase().includes(q)
        const inGeneric = (p.generic_name || '').toLowerCase().includes(q)
        const inBarcode = (p.barcode || '').toLowerCase().includes(q)
        if (!inName && !inGeneric && !inBarcode) return false
      }
      return true
    })
  }, [products, categoryFilter, search])

  // `base`: the worksheet to add to (a scan passes the worksheet as it was
  // before the scanner's keys). Returns the product's row index.
  function addProduct(product, base = worksheet) {
    const alreadyExists = base.some(w => w.product.id === product.id)
    if (alreadyExists) {
      showToast('This product is already on the validation screen', { type: 'warning' })
      const rowIndex = base.findIndex(w => w.product.id === product.id)
      const rowEl = rowRefs.current[rowIndex]
      if (rowEl) {
        rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
        rowEl.style.transition = 'background 0.3s'
        rowEl.style.background = theme.warningBg
        setTimeout(() => { rowEl.style.background = '' }, 1500)
      }
      return rowIndex
    }
    requestKey.current = null
    setWorksheet([...base, newLine(product)])
    return base.length
  }

  // A USB scanner types into whichever field has focus and presses Enter. On
  // a count that is often a row's Adjustment quantity, which clamps to 10000:
  // a scanned code became a 10000 unit adjustment. A scan anywhere on this tab
  // is now a scan: the worksheet and search go back to how they were before
  // the first scanned key, and the product is added to the count (or its row
  // shown), with focus on its quantity for the counted number. While the
  // summary is open a scan changes nothing (its Enter must not press Save).
  const rootRef = useRef(null)
  const [focusRow, setFocusRow] = useState(null)
  useEffect(() => {
    if (focusRow == null) return
    document.getElementById(`adjustment-qty-${focusRow}`)?.focus()
    setFocusRow(null)
  }, [focusRow])
  useKeyboardScanner({
    ignore: (e) => {
      const t = e.target
      const root = rootRef.current
      if (!root || !t || t.tagName === 'TEXTAREA' || t.isContentEditable) return true
      return (t.tagName === 'INPUT' || t.tagName === 'SELECT') && !root.contains(t)
    },
    snapshot: () => ({ worksheet, search, requestKey: requestKey.current }),
    onScan: (code, snap) => {
      setWorksheet(snap.worksheet)
      setSearch(snap.search)
      requestKey.current = snap.requestKey
      if (showSummary) { showToast('Close the summary to add scanned products.', { type: 'warning' }); return }
      const match = findProductByBarcode(products, code)
      if (!match) {
        setSearch(code)
        showToast('No product has the barcode ' + code + '.', { type: 'warning' })
        return
      }
      const isNew = !snap.worksheet.some(w => w.product.id === match.id)
      setFocusRow(addProduct(match, snap.worksheet))
      if (isNew) showToast('Added: ' + match.name, { type: 'success' })
    },
  }, { window: true })

  // From the CareFind prompt: every listing that needs a check and is not on the count yet.
  function addProductsToCheck(list) {
    const newItems = list.filter(p => !worksheet.some(w => w.product.id === p.id)).map(newLine)
    if (newItems.length === 0) return
    requestKey.current = null
    setWorksheet([...worksheet, ...newItems])
    showToast(`Added ${newItems.length} product(s) to check`, { type: 'success' })
  }

  function addAllInCategory() {
    const newItems = filteredProducts.filter(p =>
      !worksheet.some(w => w.product.id === p.id)
    ).map(newLine)
    if (newItems.length === 0) {
      showToast('All products in this category are already on the worksheet', { type: 'info' })
      return
    }
    requestKey.current = null
    setWorksheet([...worksheet, ...newItems])
    showToast(`Added ${newItems.length} product(s)`, { type: 'success' })
  }

  function updateWorksheetItem(index, updates) {
    requestKey.current = null
    setWorksheet(worksheet.map((item, i) => i === index ? { ...item, ...updates } : item))
    if (inlineError) setInlineError('')
  }

  function adjustQty(index, delta) {
    const item = worksheet[index]
    const current = parseAdjustmentQty(item.adjustmentQty)
    const newQty = Math.max(0, Math.min(current + delta, 10000))
    updateWorksheetItem(index, { adjustmentQty: newQty })
  }

  async function confirmSave() {
    if (saving) return
    if (!brand?.id) {
      showToast('The business could not be loaded. Reload the page and try again.', { type: 'error' })
      return
    }

    if (worksheet.some(removesTooMuch)) {
      setInlineError('Cannot go below 0')
      showToast('Stock cannot go below zero. Check the adjustment quantities.', { type: 'error' })
      return
    }
    const badPrice = worksheet.find(linePriceProblem)
    if (badPrice) {
      setInlineError('Check the prices: ' + badPrice.product.name + ' has an amount that is not valid.')
      showToast('Check the prices before saving.', { type: 'error' })
      return
    }
    setInlineError('')
    // Every line counted is saved, including one that changes nothing: "checked, stock was right" is a record in its
    // own right (Stock History shows it as No change), and it is what confirms the stock figure on CareFind
    // (stock_validation_items -> product_stock_freshness, carefind_20270319). The server writes no stock movement for
    // a line without an adjustment. Unchanged lines used to be dropped here, so a count that found everything right
    // left no trace.
    const items = buildValidationItems(worksheet)
    const applyPrices = items.some(it => 'new_price' in it || 'new_cost_price' in it)
    if (!requestKey.current) requestKey.current = intentKey('stock-count:' + brand.id)

    // No session check here: the save goes through sbFetch, which renews a token the server refuses and retries
    // once, and never sends a signed-in user's request as anon (lib/sessionFetch.js). This used to check and refresh
    // the session itself, then save a second time after any error that looked auth-related.
    setSaving(true)
    try {
      await stockValidationRepository.saveSession(
        brand.id,
        {
          user_name: auth.staff?.full_name || 'Owner',
          products_checked: worksheet.length,
          products_adjusted: worksheet.filter(lineChanged).length,
        },
        items,
        auth.staff?.id || null,
        requestKey.current,
        { applyPrices }
      )
      requestKey.current = null
      showToast('Validation saved successfully', { type: 'success' })
      setWorksheet([])
      setShowSummary(false)
      setInlineError('')
      if (typeof loadProducts === 'function') loadProducts()
      carefindCheck.reload()
    } catch (error) {
      const msg = error?.message || String(error)
      if (isCountRefusal(error)) {
        // The server's own sentence, naming the product ("Panadol has 2 in stock now, so 5 cannot be removed. ...").
        console.warn('[StockValidation] count refused:', error.code, msg)
        setInlineError(msg)
        showToast(msg, { type: 'error' })
      } else if (applyPrices && isMissingObject(error)) {
        // The database does not have carehub_20270221 yet: nothing was saved.
        const m = 'Changing prices in a stock count becomes available once the latest database update is applied. Nothing was saved: remove the price changes and save again, or change prices in Inventory.'
        console.warn('[StockValidation] price changes not available yet:', msg)
        setInlineError(m)
        showToast(m, { type: 'error' })
      } else if (error instanceof SessionUnavailableError) {
        // The session could not be used (ended, or CareHub unreachable): nothing was saved, say why.
        showToast(error.message, { type: 'error' })
      } else {
        // Includes a genuine permission refusal: sbFetch already renewed the token, so it is not a session problem.
        showToast('Could not save validation: ' + msg, { type: 'error' })
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div ref={rootRef}>
      <CarefindStockCheckBanner check={carefindCheck} products={products} onCount={worksheet.map(w => w.product.id)} onAdd={addProductsToCheck} />
      <div style={{ marginBottom: '20px' }}>
        <div style={{ display: 'flex', gap: '10px', marginBottom: '16px', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: '200px', display: 'flex', alignItems: 'center', gap: 8, background: 'white', border: `1px solid ${theme.border}`, borderRadius: theme.radius.md, padding: '0 14px' }}>
            <Search size={15} color={theme.gray400} style={{ flexShrink: 0 }} />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder='Search name, generic name or barcode...' aria-label='Search products'
              style={{ flex: 1, padding: '10px 0', border: 'none', fontSize: '13px', outline: 'none', background: 'transparent', color: theme.navy, minWidth: 0 }} />
          </div>
          {categoryFilter !== 'All' && (
            <TealBtn onClick={addAllInCategory}>Add All in {categoryFilter}</TealBtn>
          )}
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '16px' }}>
          {categories.map(c => {
            const on = categoryFilter === c
            return (
              <button key={c} onClick={() => setCategoryFilter(c)}
                style={{ padding: '8px 14px', borderRadius: theme.radius.full, border: `1px solid ${on ? theme.tealDeep : theme.border}`, cursor: 'pointer', fontSize: '12px', fontWeight: '700', background: on ? theme.tealDeep : 'white', color: on ? 'white' : theme.gray600 }}>
                {c}
              </button>
            )
          })}
        </div>
        {filteredProducts.length > 0 && (
          <div style={{ maxHeight: '300px', overflowY: 'auto', border: `1px solid ${theme.border}`, borderRadius: theme.radius.md, background: 'white' }}>
            {filteredProducts.slice(0, 20).map(p => (
              <div key={p.id} onClick={() => addProduct(p)}
                style={{ padding: '12px', borderBottom: `1px solid ${theme.gray100}`, cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <div style={{ fontWeight: '700', fontSize: '13px', color: theme.navy }}>{p.name}</div>
                  {p.generic_name && <div style={{ fontSize: '12px', color: theme.gray500 }}>{p.generic_name}</div>}
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: '13px', fontWeight: '700' }}>{fmt(p.price)}</div>
                  <div style={{ fontSize: '12px', color: theme.gray500 }}>Stock: {p.stock}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {worksheet.length === 0 ? (
        <Empty icon={<Package size={80} />} message="Search or choose a category to start your stock validation" />
      ) : (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '20px' }}>
            {worksheet.map((item, index) => {
              const hasChange = parseAdjustmentQty(item.adjustmentQty) > 0
              const expiryChanged = expiryChange(item) !== null
              const newPrice = priceChange(item)
              const priceChanged = newPrice !== null || costChange(item) !== null
              const bg = hasChange ? (item.direction === '+' ? theme.successBg : theme.dangerBg) : (expiryChanged || priceChanged) ? theme.tealMist : 'white'
              const unitPrice = newPrice !== null ? newPrice : (Number(item.product.price) || 0)
              const canEditExpiry = expiryEditable(item.product)
              const shownExpiry = toDateInput(item.expiryDate)
              const expiryId = `expiry-date-${index}`
              const expiryNoteId = `expiry-note-${index}`
              const expired = shownExpiry && shownExpiry < todayInput()
              const { qty: qtyParsed, next: computedNewStock } = previewStock(item)
              const isNegative = removesTooMuch(item)
              const units = unitsOf(item.product.id)
              const baseLabel = units.find(u => u.is_base)?.label
              const errorId = `stock-validation-error-${index}`
              const showInlineError = isNegative || (inlineError && hasChange)
              return (
                <div key={item.product.id} ref={el => rowRefs.current[index] = el}
                  style={{ padding: '16px', borderRadius: theme.radius.lg, border: `1px solid ${isNegative ? theme.danger : theme.border}`, background: bg }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                    <div>
                      <div style={{ fontWeight: '800', fontSize: '15px', color: theme.navy }}>{item.product.name}</div>
                      {item.product.shelf_label && <div style={{ fontSize: '12px', color: theme.gray500, marginTop: '2px' }}>Shelf: {item.product.shelf_label}</div>}
                      <Pill label={item.product.cat || item.product.category} type="teal" />
                    </div>
                    <div style={{ fontSize: '14px', fontWeight: '700', color: theme.navy }}>Current Stock: {item.currentStock}{units.length > 1 && <div style={{ fontSize: '12px', fontWeight: 400, color: theme.gray500 }}>{breakdown(item.currentStock, units)}</div>}</div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px', flexWrap: 'wrap' }}>
                    <button onClick={() => adjustQty(index, -1)} aria-label="Decrease quantity"
                      style={{ width: '36px', height: '36px', borderRadius: theme.radius.md, border: `1px solid ${theme.border}`, background: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <Minus size={18} />
                    </button>
                    <input type="number" value={item.adjustmentQty}
                      onChange={e => {
                        const parsed = parseAdjustmentQty(e.target.value)
                        updateWorksheetItem(index, { adjustmentQty: parsed })
                      }}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                        }
                      }}
                      aria-label={`Adjustment quantity for ${item.product.name}`}
                      aria-describedby={showInlineError ? errorId : undefined}
                      id={`adjustment-qty-${index}`}
                      style={{ width: '80px', padding: '8px', borderRadius: theme.radius.md, border: `1px solid ${isNegative ? theme.danger : theme.border}`, fontSize: '16px', fontWeight: '700', textAlign: 'center' }} />
                    <button onClick={() => adjustQty(index, 1)} aria-label="Increase quantity"
                      style={{ width: '36px', height: '36px', borderRadius: theme.radius.md, border: `1px solid ${theme.border}`, background: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <Plus size={18} />
                    </button>
                    <select value={item.direction} onChange={e => updateWorksheetItem(index, { direction: e.target.value })}
                      aria-label={`Adjustment direction for ${item.product.name}`}
                      style={{ padding: '8px 12px', borderRadius: theme.radius.md, border: `1px solid ${theme.border}`, fontSize: '13px', fontWeight: '700' }}>
                      <option value="+">Add</option>
                      <option value="-">Remove</option>
                    </select>
                    {units.length > 1 && (
                      <select value={item.unit?.id || units.find(u => u.is_base)?.id} onChange={e => updateWorksheetItem(index, { unit: units.find(u => u.id === e.target.value) })}
                        aria-label={`Unit for ${item.product.name}`}
                        style={{ padding: '8px 12px', borderRadius: theme.radius.md, border: `1px solid ${theme.border}`, fontSize: '13px', fontWeight: '700' }}>
                        {units.map(u => <option key={u.id} value={u.id}>{u.label}</option>)}
                      </select>
                    )}
                    {item.unit && !item.unit.is_base && <span style={{ fontSize: '12px', color: theme.gray600 }}>{hasChange ? '= ' + quantityText(qtyParsed, baseLabel) + ' · ' : ''}{item.unit.pack}</span>}
                  </div>
                  {canEditExpiry && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px', flexWrap: 'wrap' }}>
                      <label htmlFor={expiryId} style={{ fontSize: '13px', fontWeight: '700', color: theme.navy }}>Expiry date</label>
                      <input id={expiryId} type="date" value={shownExpiry}
                        onChange={e => updateWorksheetItem(index, { expiryDate: e.target.value })}
                        onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }}
                        aria-label={`Expiry date for ${item.product.name}`}
                        aria-describedby={expiryNoteId}
                        style={{ padding: '8px', borderRadius: theme.radius.md, border: `1px solid ${expiryChanged ? theme.tealDeep : theme.border}`, fontSize: '14px', minWidth: 0 }} />
                      <span id={expiryNoteId} style={{ fontSize: '12px', fontWeight: '600', color: expired ? theme.danger : expiryChanged ? theme.tealDeep : theme.gray500 }}>
                        {expiryChanged
                          ? `Was ${formatExpiry(item.product.expiry_date)}${expired ? ' · this date has passed' : ''}`
                          : !shownExpiry ? 'Not set' : expired ? 'Expired' : ''}
                      </span>
                    </div>
                  )}
                  <PriceFields item={item} index={index} canEditPrice={canEditPrice}
                    onChange={(updates) => updateWorksheetItem(index, updates)} />
                  {isNegative && (
                    <div id={errorId} role="alert" style={{ color: theme.danger, fontSize: '12px', fontWeight: '700', marginBottom: '8px' }}>{inlineError || 'Cannot go below 0'}</div>
                  )}
                  {!isNegative && inlineError && hasChange && (
                    <div id={errorId} role="alert" style={{ color: theme.danger, fontSize: '12px', fontWeight: '700', marginBottom: '8px' }}>{inlineError}</div>
                  )}
                  <div style={{ display: 'flex', gap: '20px', marginBottom: '12px', fontSize: '13px', flexWrap: 'wrap' }}>
                    <div>Unit Price: <strong>{fmt(unitPrice)}</strong></div>
                    <div>Subtotal: <strong>{fmt(qtyParsed * unitPrice)}</strong></div>
                    <div aria-live="polite">New Stock: <strong style={{ color: computedNewStock < 0 ? theme.danger : theme.navy }}>{computedNewStock}</strong></div>
                  </div>
                  <select value={item.reason} onChange={e => updateWorksheetItem(index, { reason: e.target.value })}
                    aria-label={`Reason for ${item.product.name}`}
                    style={{ width: '100%', padding: '10px', borderRadius: theme.radius.md, border: `1px solid ${theme.border}`, fontSize: '13px' }}>
                    <option value="">Select reason...</option>
                    {REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>
              )
            })}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <TealBtn onClick={() => setShowSummary(true)} style={{ padding: '12px 24px', fontSize: '14px' }}>Save Validation</TealBtn>
          </div>
        </>
      )}

      <Modal show={showSummary} onClose={() => setShowSummary(false)} title="Validation Summary">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '12px' }}>
            <div style={{ padding: '12px', borderRadius: theme.radius.md, background: theme.gray50 }}>
              <div style={{ fontSize: '12px', color: theme.gray500 }}>Products checked</div>
              <div style={{ fontSize: '24px', fontWeight: '900', color: theme.navy }}>{worksheet.length}</div>
            </div>
            <div style={{ padding: '12px', borderRadius: theme.radius.md, background: theme.gray50 }}>
              <div style={{ fontSize: '12px', color: theme.gray500 }}>Products adjusted</div>
              <div style={{ fontSize: '24px', fontWeight: '900', color: theme.navy }}>{worksheet.filter(lineChanged).length}</div>
            </div>
            <div style={{ padding: '12px', borderRadius: theme.radius.md, background: theme.successBg }}>
              <div style={{ fontSize: '12px', color: theme.gray500 }}>Excess</div>
              <div style={{ fontSize: '24px', fontWeight: '900', color: theme.success }}>{worksheet.filter(w => w.direction === '+' && parseAdjustmentQty(w.adjustmentQty) > 0).length}</div>
            </div>
            <div style={{ padding: '12px', borderRadius: theme.radius.md, background: theme.dangerBg }}>
              <div style={{ fontSize: '12px', color: theme.gray500 }}>Shortage</div>
              <div style={{ fontSize: '24px', fontWeight: '900', color: theme.danger }}>{worksheet.filter(w => w.direction === '-' && parseAdjustmentQty(w.adjustmentQty) > 0).length}</div>
            </div>
            <div style={{ padding: '12px', borderRadius: theme.radius.md, background: theme.tealMist }}>
              <div style={{ fontSize: '12px', color: theme.gray500 }}>Expiry dates updated</div>
              <div style={{ fontSize: '24px', fontWeight: '900', color: theme.tealDeep }}>{worksheet.filter(w => expiryChange(w) !== null).length}</div>
            </div>
            <div style={{ padding: '12px', borderRadius: theme.radius.md, background: theme.tealMist }}>
              <div style={{ fontSize: '12px', color: theme.gray500 }}>Prices updated</div>
              <div style={{ fontSize: '24px', fontWeight: '900', color: theme.tealDeep }}>{worksheet.filter(w => priceChange(w) !== null || costChange(w) !== null).length}</div>
            </div>
          </div>
          {inlineError && (
            <div id="stock-validation-inline-error" role="alert" style={{ color: theme.danger, fontSize: '13px', fontWeight: '700', textAlign: 'center' }}>{inlineError}</div>
          )}
          <div style={{ display: 'flex', gap: '10px' }}>
            <GhostBtn onClick={() => setShowSummary(false)} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn>
            <TealBtn onClick={confirmSave} disabled={saving} aria-busy={saving || undefined} style={{ flex: 1, padding: '12px' }}>{saving ? 'Saving...' : 'Save Validation'}</TealBtn>
          </div>
        </div>
      </Modal>

      <Toast msg={toastMsg} type={toastType} />
    </div>
  )
}

// The selling price and (for roles that may see it) the cost price of one counted line. Read-only, with the reason,
// for roles without "Edit prices". A changed value shows what it was.
function PriceFields({ item, index, canEditPrice, onChange }) {
  const fields = [
    { key: 'price', id: `selling-price-${index}`, label: 'Selling price (₦)', current: item.product.price, changed: priceChange(item) !== null },
    ...(item.costPrice !== undefined
      ? [{ key: 'costPrice', id: `cost-price-${index}`, label: 'Cost price (₦)', current: item.product.cost_price, changed: costChange(item) !== null }]
      : []),
  ]
  const lockId = `price-lock-${index}`
  return (
    <div style={{ marginBottom: '12px' }}>
      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
        {fields.map(f => {
          const err = priceInputError(item[f.key])
          const noteId = f.id + '-note'
          return (
            <div key={f.key} style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 160px', minWidth: 0, maxWidth: '240px' }}>
              <label htmlFor={f.id} style={{ fontSize: '13px', fontWeight: '700', color: theme.navy }}>{f.label}</label>
              <input id={f.id} type="number" inputMode="decimal" min="0" step="0.01" value={item[f.key]}
                readOnly={!canEditPrice}
                onChange={e => onChange({ [f.key]: e.target.value })}
                onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }}
                aria-label={`${f.label.replace(' (₦)', '')} for ${item.product.name}`}
                aria-invalid={err ? true : undefined}
                aria-describedby={[err || f.changed ? noteId : '', !canEditPrice ? lockId : ''].filter(Boolean).join(' ') || undefined}
                style={{ padding: '8px', borderRadius: theme.radius.md, border: `1px solid ${err ? theme.danger : f.changed ? theme.tealDeep : theme.border}`,
                  fontSize: '14px', minWidth: 0, background: canEditPrice ? 'white' : theme.gray50, color: theme.navy }} />
              {(err || f.changed) && (
                <span id={noteId} role={err ? 'alert' : undefined} style={{ fontSize: '12px', fontWeight: '600', color: err ? theme.danger : theme.tealDeep }}>
                  {err || `Was ${fmt(Number(f.current) || 0)}`}
                </span>
              )}
            </div>
          )
        })}
      </div>
      {!canEditPrice && (
        <div id={lockId} style={{ fontSize: '12px', color: theme.gray500, marginTop: '6px' }}>Only roles allowed to edit prices can change them.</div>
      )}
    </div>
  )
}
