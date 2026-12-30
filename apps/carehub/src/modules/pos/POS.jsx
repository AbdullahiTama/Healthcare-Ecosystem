import { businessDateTime } from '../../lib/businessDay'
import { useState, useEffect, useRef, useMemo, useCallback, useDeferredValue, memo, Component } from 'react'
import { buildProductIndex, searchProducts, findByBarcode as findBarcodeIn, isService } from './productSearch'
import { registerSwitchBlocker } from '../../lib/locationSwitch'
import { useNavigate, useLocation } from 'react-router-dom'
import {
  Pause, Camera, Clock, ShoppingCart,
  Minus, Plus, Printer, Trash2, Play, CheckCircle,
  Search, Package, PackageX, Clipboard, ReceiptText, ChevronRight, UserPlus, UserCheck, CloudOff, Eye, EyeOff, SlidersHorizontal,
} from 'lucide-react'
import { saleRepository, HeldSaleClosedError } from './repositories'
import { usePersistentDraft } from '../../hooks/usePersistentDraft'
import { useScrollAreaHeight } from '../../hooks/useScrollAreaHeight'
import { MOBILE_MENU_TOP, MOBILE_MENU_LEFT, MOBILE_MENU_SIZE } from '../../components/layout/shellConstants'
import { useAuth } from '../../providers/AuthProvider'
import { blankPosDraft, isPosDraftEmpty, normalizePosDraft, posDraftKey, heldSaleRef, customerRef } from './posDraft'
// Credit sales raise and settle debts. That aggregate belongs to the debts
// module, so its repository is used here rather than a second copy of the
// query shape living in POS.
import { debtRepository } from '../debts/repositories'
// Cross-aggregate reads: clients and consultations adopted the repository seam.
import { clientRepository } from '../clients/repositories'
import { consultationRepository } from '../consultation/repositories'
import { fmt, genId, todayDate, nowStr } from '../../lib/utils'
import { clientsById, withCurrentClientNames } from '../../lib/clientNames'
import { saleToReceipt, heldSaleToInvoice } from './receiptPrint'
import ReceiptPreview from './ReceiptPreview'
import { theme } from '../../styles/theme'
import { Card, Modal, ConfirmDialog, Pill, GhostBtn, TealBtn, DarkBtn, Inp, Sel, Avatar, Toast, useToast, Empty, ErrorState, Loading, Skeleton } from '../../components/ui'
import { CatalogStatusBanner, loadingLabel } from '../inventory/components/CatalogStatus'
import CreditCollections from './CreditCollections'
import { limitLineQty, lineLimitMessage, cartStockProblems, stockLimitMessage, cartStockMessage, takenBeside, fitToStock } from './stockLimit'
import PartQuantity from './PartQuantity'
import CustomerPicker from './CustomerPicker'
import UnpaidTests from './UnpaidTests'
import { planPayment, CREDIT_NEEDS_CUSTOMER } from './paymentPlan'
import { usePaymentMethods } from './usePaymentMethods'
import { PaymentMethodPicker, SplitAmounts } from './PaymentMethodPicker'
import NewCustomerForm from './NewCustomerForm'
import SaleDetailModal from './SaleDetailModal'
import RecipientDetailsModal from './RecipientDetailsModal'
import { hasRecipient, recipientColumns, recipientForReceipt, recipientSummary, isMissingRecipientColumns, RECIPIENT_NOT_READY } from './recipientDetails'
import { creditCustomerFor } from './customerPick'
import { unitCost, markupPct, saleCostSummary, readShowCost, writeShowCost } from './costView'
import { formatPct } from '../../lib/pricingMath'
import { priceOptions, priceFor, priceSummary, TIER_LABELS } from '../../lib/productPricing'
import { refreshUnitPrices, newCartLine, lineKey, freeUnits, nextUnitLine, catalogPriceOf, withTier, withUnit, withQty, withPrice, lineHasBothPrices, linePriceFor, staleUnitLines, staleUnitMessage, applyPriceMode, catalogHasWholesale } from './priceTiers'
import { lineQty, lineUnitPrice, lineTotal, lineQtyText, takesParts, tidyQty } from '../../lib/productUnits'
import { useProductUnits } from '../inventory/useProductUnits'
import { startCameraScan } from '../../lib/barcodeScanner'
import { useKeyboardScanner } from '../../hooks/useKeyboardScanner'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useOpenSales, useRecentSales, useSettings, useClients, useInvalidateSales, useUpsertOpenSale } from '../../hooks/queries'
import { useAddCustomer, cleanServerError } from './useAddCustomer'
import { isLowStock, reorderLevelOf } from '../../lib/reorderLevel'

const { tealDeep, tealMist, bg, navy, gray600, gray500, gray400, gray100, border, danger, dangerBg, warning, warningBg, success } = theme

// One icon per product tile — a Clipboard for services, a Package for stock
// goods. Replaces the per-product emoji so the counter grid reads as one clean
// system (matches the dashboard template's icon-tile treatment).
const productIcon = (p) => ((p.cat || p.category) === 'Services' ? Clipboard : Package)
// Product cards drawn at a time; "Show more" draws the next page.
export const GRID_PAGE = 60
// The least height the list of products in the sale keeps beside the products (docs/architecture/
// POS-Cart-Layout-and-Recipient-Details.md). On a short screen the payment details scroll inside their own area instead;
// before, they never shrank, took the whole panel and squeezed the list to nothing at 100% zoom on a laptop.
export const CART_LIST_MIN_HEIGHT = 'clamp(150px, 34%, 280px)'

// Strips the transport prefix off a server error so the cashier sees the
// actual reason ("Price override not allowed: ...") instead of the raw
// "Supabase error (403): ..." wrapper.

// Said when a scanned or searched product cannot be sold for lack of stock. The
// selling price is included so the cashier can still answer "how much is it?".
export const outOfStockMessage = (p) => p.name + ' is out of stock. Selling price: ' + priceSummary(p) + '.'

const qtyBox = { width: 42, textAlign: 'center', padding: '6px 0', border: 'none', borderLeft: `1px solid ${border}`, borderRight: `1px solid ${border}`, fontSize: 13, fontWeight: 700, outline: 'none', color: navy }
const lastLineOf = (lines, id) => lines.filter(c => c.id === id).at(-1)

// Catches any crash inside the POS page and shows the real error message on
// screen (in red) instead of a blank white page — added because there's no
// way to open a browser console on mobile, so a silent crash was impossible
// to diagnose. Purely a safety net: it doesn't change any POS behavior when
// nothing is broken.
class POSErrorBoundary extends Component {
  constructor(props) { super(props); this.state = { error: null } }
  static getDerivedStateFromError(error) { return { error } }
  componentDidCatch(error, info) { console.error('POS crashed:', error, info) }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 20, fontFamily: 'monospace' }}>
          <div style={{ fontWeight: 800, fontSize: 16, color: theme.danger, marginBottom: 10 }}>
            The POS page crashed. Screenshot this and send it to support:
          </div>
          <div style={{ padding: 12, background: theme.dangerBg, border: `1px solid ${theme.border}`, borderRadius: theme.radius.md, color: theme.danger, fontSize: 13, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {String(this.state.error?.message || this.state.error)}
            {this.state.error?.stack ? '\n\n' + this.state.error.stack : ''}
          </div>
          <button onClick={() => this.setState({ error: null })}
            style={{ marginTop: 14, padding: '10px 16px', borderRadius: theme.radius.md, border: 'none', background: theme.tealDeep, color: 'white', fontWeight: 700 }}>
            Try again
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

export default function POS(props) {
  return <POSErrorBoundary><POSInner {...props} /></POSErrorBoundary>
}

// A mouse or trackpad (not a touch screen): only then does the POS move focus to the search box by itself, so the
// on-screen keyboard never opens over the grid on a phone or tablet.
// On a phone the shell's floating menu button sits over the top-left corner of the page. The POS draws its own
// header there (the sticky search row on Sell, the tabs on Held, Recent and Credit), so those start to its right;
// before, the button covered the Sell tab and a cashier on Held could not get back to the till.
const MENU_INSET = MOBILE_MENU_LEFT + MOBILE_MENU_SIZE + 8

const hasFinePointer = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: fine)')?.matches)

// One product on the POS grid. Memoised: typing in the search box redraws only
// the cards whose product or cart quantity changed, not every card.
// `showCost`: the user may see costs and has turned them on (cost and margin under the price).
// `mode`: the sale's price mode ('retail' | 'wholesale'). Only the prices the product has are shown; with both, the one
// the next unit will be added at is the large one (docs/architecture/Wholesale-and-Retail-Prices.md).
const ProductCard = memo(function ProductCard({ p, qty, onAdd, showCost = false, mode = 'retail' }) {
  const service = isService(p)
  const low = isLowStock(p)
  const Icon = productIcon(p)
  // The product's own picture when it has one (http(s) only); the category icon when it has none or it fails to load.
  const [imageFailed, setImageFailed] = useState(false)
  const image = !imageFailed && /^https?:\/\//i.test(String(p.image_url || '')) ? p.image_url : null
  // Stock in words as well as colour: "Service", "3 left · Low", "12 in stock".
  const badge = service ? { t: 'Service', bg: tealMist, fg: tealDeep }
    : low ? { t: p.stock + ' left · Low', bg: warningBg, fg: theme.amberText }
    : { t: p.stock + ' in stock', bg: gray100, fg: gray600 }
  const sku = p.barcode ? String(p.barcode) : ''
  return (
    // The whole card adds the product (a larger target for mouse and touch). The Add button stays the keyboard and
    // screen-reader control; its click stops here so one tap never adds twice. No role on the card: a button inside
    // a role="button" would be a nested interactive control.
    <div data-testid='pos-product-card' onClick={() => onAdd(p)} className={`pos-product${qty > 0 ? ' is-in-sale' : ''}`}
      style={{ background: 'white', border: `1px solid ${qty > 0 ? tealDeep : border}`, borderRadius: theme.radius.lg, padding: 10, display: 'flex', flexDirection: 'column', gap: 8, boxShadow: qty > 0 ? '0 2px 10px rgba(15,118,110,0.15)' : 'none', cursor: 'pointer', minWidth: 0 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6 }}>
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <div style={{ width: 40, height: 40, borderRadius: theme.radius.md, background: tealMist, color: tealDeep, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
            {image
              ? <img src={image} alt='' loading='lazy' decoding='async' referrerPolicy='no-referrer' onError={() => setImageFailed(true)} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
              : <Icon size={18} aria-hidden='true' />}
          </div>
          {qty > 0 && <div aria-hidden='true' style={{ position: 'absolute', top: -7, right: -7, minWidth: 18, height: 18, padding: '0 4px', borderRadius: theme.radius.full, background: tealDeep, color: 'white', fontSize: 10, fontWeight: 900, display: 'flex', alignItems: 'center', justifyContent: 'center', boxSizing: 'border-box' }}>{qty}</div>}
        </div>
        <span style={{ padding: '2px 7px', borderRadius: theme.radius.full, background: badge.bg, color: badge.fg, fontSize: 10.5, fontWeight: 700, lineHeight: 1.4, whiteSpace: 'nowrap' }}>{badge.t}</span>
      </div>
      <div style={{ minWidth: 0 }}>
        <div title={p.name} style={{ fontSize: 12.5, fontWeight: 700, color: navy, lineHeight: 1.3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' }}>{p.name}</div>
        {sku && <div style={{ fontSize: 10.5, fontWeight: 600, color: gray600, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><span style={{ color: gray500 }}>SKU</span> {sku}</div>}
        <ProductPrices p={p} mode={mode} />
        {showCost && !service && <CostLine price={priceFor(p, mode).price} cost={unitCost(p)} />}
      </div>
      <button type='button' onClick={e => { e.stopPropagation(); onAdd(p) }} aria-label={`Add ${p.name}${qty > 0 ? ` (${qty} in sale)` : ''}`}
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 34, padding: '6px 0', borderRadius: theme.radius.sm, border: `1px solid ${qty > 0 ? tealDeep : border}`, background: qty > 0 ? tealMist : 'white', color: qty > 0 ? tealDeep : navy, fontWeight: 700, fontSize: 12, cursor: 'pointer', marginTop: 'auto' }}>
        <Plus size={14} aria-hidden='true' /> Add
      </button>
    </div>
  )
})

// The product's prices on its POS card: one figure as before for a retail-only product; otherwise each price that is
// set, labelled, the one that applies to the sale's mode first and largest.
function ProductPrices({ p, mode }) {
  const options = priceOptions(p)
  if (options.length === 1 && options[0].tier === 'retail') {
    return <div style={{ fontSize: 14, fontWeight: 900, color: navy, marginTop: 4 }}>{fmt(options[0].price)}</div>
  }
  const active = priceFor(p, mode).tier
  const ordered = [...options].sort((a, b) => (a.tier === active ? -1 : b.tier === active ? 1 : 0))
  return (
    <div style={{ marginTop: 4 }}>
      {ordered.map((o, i) => (
        <div key={o.tier} style={i === 0 ? { fontSize: 14, fontWeight: 900, color: navy } : { fontSize: 11.5, fontWeight: 600, color: gray500, marginTop: 1 }}>
          {fmt(o.price)} <span style={{ fontSize: 10.5, fontWeight: 700, color: i === 0 ? tealDeep : gray500 }}>{o.label}</span>
        </div>
      ))}
    </div>
  )
}

// Cost and markup of one unit, in a band under the price so it reads at a glance. Markup is on cost
// (lib/pricingMath.js): ₦1,350 cost sold at ₦1,800 is 33.33%. "No cost set" when none is recorded (never a 100% figure).
function CostLine({ price, cost }) {
  const m = markupPct(price, cost)
  return (
    <div data-testid='pos-cost' style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 6, padding: '4px 8px', borderRadius: theme.radius.sm, background: cost == null ? warningBg : bg, fontSize: 11.5 }}>
      {cost == null
        ? <span style={{ color: warning, fontWeight: 700 }}>No cost set</span>
        : <>
            <span style={{ color: gray600 }}>Cost <strong style={{ color: navy, fontWeight: 800 }}>{fmt(cost)}</strong></span>
            {m != null && <span style={{ color: m < 0 ? danger : success, fontWeight: 800 }} title='Markup: (selling price − cost) ÷ cost'>Markup {formatPct(m)}</span>}
          </>}
    </div>
  )
}

// receiptActions: DocumentPreview's PDF and device actions for the receipt preview (tests replace them).
function POSInner({ brand, products, setProducts, role, perms, catalog, receiptActions }) {
  // Catalog load state from BusinessDashboard (inventory/hooks/useProductCatalog.js).
  const catalogStatus = catalog?.status || 'ready'
  const [view, setView] = useState('pos') // pos | held | recent | credit
  // The sale in progress — cart, customer, discount, payment inputs, hold note
  // and the held sale open for editing — is one draft kept on this device
  // (posDraft.js), so leaving the POS, a reload onto a new build or a phone
  // discarding the backgrounded tab never loses it. Scoped per location and
  // per staff member. It is cleared once the sale is charged or held.
  const { auth } = useAuth() || {}
  const draftKey = posDraftKey(brand?.id, auth?.staff?.id)
  const [rawDraft, setDraft, { clear: clearDraft, restoredAt }] = usePersistentDraft(draftKey, blankPosDraft, { isEmpty: isPosDraftEmpty })
  const draft = useMemo(() => normalizePosDraft(rawDraft), [rawDraft])
  // One field of the draft; accepts a value or an updater, like a useState setter.
  const setField = useCallback((name, next) => {
    setDraft(d => {
      const cur = normalizePosDraft(d)
      return { ...cur, [name]: typeof next === 'function' ? next(cur[name]) : next }
    })
  }, [setDraft])
  const { cart, client, method, cash, disc, discPct, splitAmounts, creditAmountPaid, creditMethod, holdNote, resumedSale, recipient } = draft
  const setCart = useCallback(v => setField('cart', v), [setField])
  const setClient = useCallback(v => setField('client', v), [setField])
  const setMethod = useCallback(v => setField('method', v), [setField])
  const setCash = useCallback(v => setField('cash', v), [setField])
  const setDisc = useCallback(v => setField('disc', v), [setField])
  const setDiscPct = useCallback(v => setField('discPct', v), [setField])
  const setSplitAmounts = useCallback(v => setField('splitAmounts', v), [setField])
  const setCreditAmountPaid = useCallback(v => setField('creditAmountPaid', v), [setField])
  const setCreditMethod = useCallback(v => setField('creditMethod', v), [setField])
  const setHoldNote = useCallback(v => setField('holdNote', v), [setField])
  const setResumedSale = useCallback(v => setField('resumedSale', v ? heldSaleRef(v) : null), [setField])
  // Who collects the products, when it is not the account holder (optional; recipientDetails.js). Entered in a dialog
  // so the till keeps its room; recorded with the sale when it is charged.
  const setRecipient = useCallback(v => setField('recipient', v), [setField])
  const [showRecipient, setShowRecipient] = useState(false)
  // "Picked up where you left off": shown once for a restored sale, until the
  // cashier dismisses it or the sale is finished.
  const [restoreSeen, setRestoreSeen] = useState(false)
  const showRestored = !!restoredAt && cart.length > 0 && !restoreSeen
  // Products belong to this location. The cart is kept for this location when switching (each location has its own
  // draft), but the cashier is still told it is there before the screen changes.
  useEffect(() => {
    const n = cart.length
    if (n === 0) return undefined
    return registerSwitchBlocker(() => 'Your POS cart has ' + n + (n === 1 ? ' item' : ' items') + '. It stays saved for this location and will be here when you switch back.')
  }, [cart.length])
  // The sale opened from the Recent list (SaleDetailModal).
  const [detailSale, setDetailSale] = useState(null)
  const [filter, setFilter] = useState('All')
  // `search` is the text in the box; `gridQuery` is the search the grid shows. They move together while the cashier
  // types, and part when a product is added: the box is cleared for the next item but the results stay on screen
  // until another search is typed (docs/architecture/POS-Barcode-Scanning.md, "Search results stay after a pick").
  const [search, setSearch] = useState('')
  const [gridQuery, setGridQuery] = useState('')
  const searchFor = useCallback(text => { setSearch(text); setGridQuery(text) }, [])
  const clearSearchBox = useCallback(() => setSearch(''), [])
  const [stockFilter, setStockFilter] = useState('All')
  const [expiryFilter, setExpiryFilter] = useState('All')
  const [sortBy, setSortBy] = useState('name_asc')
  const [receipt, setReceipt] = useState(null)
  const [scanning, setScanning] = useState(false)
  const stopScanRef = useRef(null)
  // Out-of-stock products are hidden from the sellable grid; the badge under
  // the category pills opens a bottom sheet listing them so staff can see what
  // is unavailable without clogging the counter (mobile-focused issue #5).
  const [showOutOfStock, setShowOutOfStock] = useState(false)
  // Split amounts, the credit deposit and how it was paid (creditMethod: without
  // it the deposit could not be placed in the cash / transfer / POS totals of
  // the Sales & Accounts report) and the hold note are all part of the draft.
  const [showHoldModal, setShowHoldModal] = useState(false)
  // `resumedSale` (in the draft): the held sale open in the current cart, if
  // any. Its row stays ON HOLD (and listed under Held) while it is edited; it
  // is never released, deleted or counted as a sale. Holding again saves onto
  // it (updateHeld); charging the cart sends `resumed_from`, and the database
  // converts the held row in the same transaction as the new sale.
  // A held sale chosen while another sale is in the cart, waiting for the
  // cashier to confirm the cart may be replaced.
  const [pendingResume, setPendingResume] = useState(null)
  // The receipt or invoice open in the preview (Print, Save PDF, Share): nothing prints before it is chosen there.
  const [preview, setPreview] = useState(null)
  const [charging, setCharging] = useState(false)
  // Holding is guarded twice: `holding` drives the buttons, and the ref stops a
  // second tap that arrives before React has re-rendered them as disabled.
  // Without it, a double tap on "Hold sale" (or "Hold sale" then "Hold & print
  // invoice") wrote the same held sale two or three times — live data showed
  // identical held sales created 0–1.5 seconds apart.
  const [holding, setHolding] = useState(false)
  const holdingRef = useRef(false)
  const { msg: toastMsg, type: toastType, actionLabel: toastActionLabel, onAction: toastOnAction, show: showToast } = useToast()
  const { isMobile } = useBreakpoint()
  const navigate = useNavigate()
  // The till's payment methods: the five built-in ones until the business arranges its own (Settings → POS Settings).
  const methodChips = usePaymentMethods(brand?.id)
  const { tenders } = methodChips
  // Cost price at a glance (POS-Cost-Visibility.md): the Owner, or a role granted "See cost prices at the POS".
  // Shown by default; hiding it (a screen the customer can see) is remembered per business and staff member on this
  // device. Display only.
  const canViewCost = role === 'Owner' || !!perms?.canViewCostPrice
  const costScope = (brand?.id || '') + ':' + (auth?.staff?.id || 'owner')
  const [costOn, setCostOn] = useState(() => readShowCost(costScope))
  useEffect(() => { setCostOn(readShowCost(costScope)) }, [costScope])
  const showCost = canViewCost && costOn
  const toggleCost = () => setCostOn(on => { writeShowCost(costScope, !on); console.info('[pos] cost view', !on ? 'shown' : 'hidden'); return !on })

  // React Query hooks
  const { data: settings } = useSettings(brand?.id)
  const clientsQuery = useClients(brand?.id)
  const clients = clientsQuery.data || []
  // The draft keeps only the picked customer's id and name; their full record
  // (phone, for telling two namesakes apart) comes from the clients list.
  const pickedClient = draft.pickedClient
    ? (clients.find(c => String(c.id) === String(draft.pickedClient.id)) || draft.pickedClient)
    : null
  // Adding a customer at the till (credit sale picker, "Add customer"): shared with the sales edit form.
  const addCustomer = useAddCustomer(brand?.id, 'pos')
  // Held and unpaid credit sales, and the latest completed sales for the
  // Recent tab — targeted reads instead of the whole sales history.
  const { data: openSales = [], isLoading: loadingOpen, isError: openError, refetch: refetchOpen } = useOpenSales(brand?.id)
  const recentQuery = useRecentSales(brand?.id, 50)
  const invalidateSales = useInvalidateSales(brand?.id)
  const loadingSales = loadingOpen

  // Linked sales show their client's current name (lib/clientNames.js); the saved client_name is not rewritten.
  const byClientId = useMemo(() => clientsById(clients), [clients])
  const heldSales = withCurrentClientNames(openSales.filter(s => s.is_on_hold), byClientId, 'client_name')
  const creditSales = openSales.filter(s => s.is_credit && s.balance > 0)
  const showHeldNow = useUpsertOpenSale(brand?.id)
  // Held sales saved on this device but not yet in the database (offline, or the connection failed): they are in the
  // offline queue, not the server's list, so they are shown from the queue until they sync. Without this a hold made
  // offline vanished from Held Sales until it synced. Re-read after every hold, when the server list changes and
  // when the connection returns.
  const [queueTick, setQueueTick] = useState(0)
  useEffect(() => {
    const bump = () => setQueueTick(t => t + 1)
    window.addEventListener('online', bump)
    return () => window.removeEventListener('online', bump)
  }, [])
  const queuedHeld = useMemo(() => {
    const onServer = new Set(heldSales.map(s => String(s.id)))
    return saleRepository.queuedSales()
      .filter(q => q.is_on_hold && String(q.business_id || brand?.id) === String(brand?.id) && !onServer.has(String(q.id)))
      .map(q => ({ ...q, _queued: true, created_at: q.created_at || null }))
  }, [queueTick, openSales, brand?.id])
  const allHeld = [...queuedHeld, ...heldSales]
  // "Add customer" beside the sale's customer box, for any sale (not only credit).
  const [showAddCustomer, setShowAddCustomer] = useState(false)

  // A restored draft can point at a held sale that was charged since (on this
  // or another till). Holding would then find nothing to save onto, and
  // charging would be refused ("This held sale was already completed"). Once
  // the held list has loaded and that sale is not in it, the cart is kept as a
  // new sale and the cashier is told why.
  const resumedId = resumedSale?.id
  const heldLoaded = !loadingOpen && !openError
  const resumedStillHeld = !resumedId || heldSales.some(s => String(s.id) === String(resumedId))
  useEffect(() => {
    if (!resumedId || !heldLoaded || resumedStillHeld) return
    console.info('[pos] open held sale is no longer on hold; keeping the cart as a new sale', { id: resumedId })
    setResumedSale(null)
    showToast('That held sale was already completed. Your cart is kept as a new sale.', { type: 'info' })
  }, [resumedId, heldLoaded, resumedStillHeld])

  // Product search (productSearch.js). The catalogue is prepared once per
  // change, not per key press. The search box itself updates at once; the
  // grid follows the deferred value, so typing and deleting stay instant while
  // a long list redraws in the background. The box accepts typed text AND
  // barcode scans ("Search products or scan..."), so a barcode matches too.
  const productIndex = useMemo(() => buildProductIndex(products), [products])
  const cats = productIndex.categories
  const deferredQuery = useDeferredValue(gridQuery)
  const { sellable, outOfStock } = useMemo(
    () => searchProducts(productIndex, { query: deferredQuery, category: filter, stockFilter, expiryFilter, sortBy }),
    [productIndex, deferredQuery, filter, stockFilter, expiryFilter, sortBy])
  const gridStale = gridQuery !== deferredQuery
  // The box was cleared after a pick while the grid still shows that search's results.
  const heldQuery = !search && gridQuery.trim() ? gridQuery.trim() : ''
  // At most a page of cards is drawn: a short query matching most of the
  // catalogue must not build thousands of cards on one key press.
  const [gridLimit, setGridLimit] = useState(GRID_PAGE)
  useEffect(() => { setGridLimit(GRID_PAGE) }, [deferredQuery, filter, stockFilter, expiryFilter, sortBy])
  // Stock level and expiry are used less than search, category and sort, so they sit in a "Filters" popover that
  // closes on Escape (back to its button) or a click outside it.
  const [filtersOpen, setFiltersOpen] = useState(false)
  const filtersRef = useRef(null)
  const filtersBtnRef = useRef(null)
  const activeFilters = (stockFilter !== 'All' ? 1 : 0) + (expiryFilter !== 'All' ? 1 : 0)
  useEffect(() => {
    if (!filtersOpen) return undefined
    const onDown = (e) => { if (filtersRef.current && !filtersRef.current.contains(e.target)) setFiltersOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') { setFiltersOpen(false); filtersBtnRef.current?.focus() } }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [filtersOpen])
  // On a phone the cart sits below the products: the sticky total bar jumps to it.
  const cartPanelRef = useRef(null)
  const cartHeadingRef = useRef(null)
  // One barcode rule for every scan entry point (camera, hardware scanner,
  // fallback prompt): trim only — a stray space from a scanner or a saved
  // label must not break the lookup.
  const findByBarcode = code => findBarcodeIn(productIndex, code)

  // The search box advertises Ctrl+K; nothing implemented it. The box is always on screen (pinned on a desktop,
  // sticky on a phone), so focusing never needs to scroll the page.
  const productSearchRef = useRef(null)
  const focusProductSearch = () => {
    const el = productSearchRef.current
    if (!el) return
    el.focus({ preventScroll: true })
    el.select?.()
  }
  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault()
        focusProductSearch()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Cart operations
  // Stable (functional update), so the memoised product cards are not redrawn
  // on every key press.
  // Never more than is on hand (stockLimit.js): adding one more of a product whose units are all in the sale is
  // refused with the quantity available. The check reads the cart as rendered (cartRef) so the toast is shown once,
  // outside the state updater; the updater applies the same limit, so two quick taps can never pass it either.
  // Returns true when a unit was added.
  const cartRef = useRef(cart)
  cartRef.current = cart
  // Retail or wholesale (priceTiers.js): the price new lines are added at. Always shown; Wholesale can be chosen once
  // some product has a wholesale price. Every new sale starts at retail. A ref, so `add` stays stable for the memoised cards.
  const [priceMode, setPriceMode] = useState('retail')
  const priceModeRef = useRef(priceMode)
  priceModeRef.current = priceMode
  // `baseCart`: the cart the add applies to when it is not the one on screen (a scan first puts the sale back as it
  // was before the scanner typed into a field).
  const productUnits = useProductUnits(brand?.id)
  const hasWholesale = useMemo(() => catalogHasWholesale(products, productUnits.unitsOf), [products, productUnits.unitsOf])
  // Said only once the catalogue is known: a till still loading has no wholesale price yet either.
  const noWholesaleKnown = !hasWholesale && products.length > 0 && productUnits.status !== 'loading'
  const unitsOfRef = useRef(productUnits.unitsOf)
  unitsOfRef.current = productUnits.unitsOf
  // Written only when a price changed: every write makes a new cart, so an unconditional one would never settle.
  useEffect(() => {
    if (productUnits.status === 'ready' && refreshUnitPrices(cart, productUnits.unitsOf) !== cart) setCart(c => refreshUnitPrices(c, productUnits.unitsOf))
  }, [productUnits.status, productUnits.unitsOf, cart, setCart])
  const limitMessage = (product, line, available, qty, asked, taken) => line?.unit
    ? lineLimitMessage(product.name, line, available, qty, taken) : stockLimitMessage(product.name, available, asked)
  const add = useCallback((p, baseCart) => {
    // A product on several lines (a pack and a loose card): one more goes to the line added last.
    const lines = baseCart || cartRef.current
    const line = lastLineOf(lines, p.id)
    const fresh = line || newCartLine(p, priceModeRef.current, unitsOfRef.current(p.id))
    const inCart = line ? lineQty(line) : 0
    const taken = takenBeside(lines, fresh)
    const { limited, available, qty } = limitLineQty(p, fresh, inCart + 1, taken)
    // Half a kilo left of a product sold by the kilo is added as half a kilo.
    if (limited && (line || qty <= 0)) {
      console.info('[pos] add refused: stock limit', { product: p.id, available, inCart })
      showToast(limitMessage(p, fresh, available, qty, undefined, taken), { type: 'warning' })
      return false
    }
    setCart(cart => {
      const last = lastLineOf(cart, p.id)
      return last ? cart.map(c => c === last ? withQty(c, limitLineQty(p, c, lineQty(c) + 1, takenBeside(cart, c)).qty) : c) : [...cart, limited ? withQty(fresh, qty) : fresh]
    })
    return true
  }, [setCart, showToast])
  // Picking a product from the grid: the box is cleared, so the cashier never deletes the text by hand before the
  // next item, but the results stay exactly as they were (no refresh, no jump back to the full list): the next of
  // several products from the same search is one tap away. A new search replaces them. Kept when the add is refused
  // (stock limit), so the product searched for stays on screen next to the warning. With a mouse or keyboard, focus
  // goes back to the search box for the next item; not on touch screens, where focusing would open the on-screen
  // keyboard over the grid. Stable, like `add`, so the memoised cards are not redrawn.
  const pickProduct = useCallback((p) => {
    if (!add(p)) return
    clearSearchBox()
    if (hasFinePointer()) productSearchRef.current?.focus({ preventScroll: true })
  }, [add, clearSearchBox])
  const qtyInCart = useMemo(() => cart.reduce((n, c) => ({ ...n, [c.id]: tidyQty((n[c.id] || 0) + lineQty(c)) }), {}), [cart])
  // Hardware scanners type the code into the focused field and press Enter.
  // When the whole query is a registered barcode, treat it as a scan and add
  // the product exactly like the camera path does; anything else stays a plain
  // text search (Enter never adds an arbitrary name match).
  const onSearchKeyDown = e => {
    if (e.key !== 'Enter') return
    const code = search.trim()
    if (!code) return
    const match = findByBarcode(code)
    if (!match) return
    e.preventDefault()
    if (!isService(match) && match.stock <= 0) { showToast(outOfStockMessage(match), { type: 'warning' }); return }
    if (add(match)) showToast('Added: ' + match.name, { type: 'success' })
    clearSearchBox()
  }

  // A USB scanner types into whichever field has focus. At the till that is
  // often Cash received, Discount, or a cart line's quantity or price, so a
  // scan wrote a 13 digit code into the sale; with a button focused (a product
  // card, Charge), the scanner's Enter pressed it. Every scan on the Sell tab
  // is now taken as a scan, wherever focus is: the sale goes back to how it
  // was before the first scanned key, and the code is looked up exactly like a
  // camera scan (docs/architecture/POS-Barcode-Scanning.md). Open dialogs,
  // free text and fields outside the POS are left alone.
  const posRootRef = useRef(null)
  // The search bar must stay on screen while products are added and the sale is charged (owner review,
  // docs/architecture/POS-Search-Always-Visible.md). On a desktop the Sell view is sized to the shell's visible
  // content area, so only the product grid and the cart scroll, inside their own panels, and the search header never
  // moves. `height: 100%` alone resolved to `auto` there (the shell's <main> has no height), so the whole page
  // scrolled and took the search bar with it. On a phone the search row is sticky instead (below).
  const onSellView = !receipt && view === 'pos'
  const sellHeight = useScrollAreaHeight(posRootRef, onSellView && !isMobile)
  // Ready to type when the till opens, when the cashier comes back to Sell, and at the start of the next sale (the
  // receipt's New sale). With a mouse or keyboard only: on a touch screen focusing would open the on-screen keyboard.
  useEffect(() => {
    if (onSellView && hasFinePointer()) productSearchRef.current?.focus({ preventScroll: true })
  }, [onSellView])
  const ignoreScanKey = (e) => {
    const t = e.target
    const root = posRootRef.current
    if (!root || !t || t.tagName === 'TEXTAREA' || t.isContentEditable) return true
    if (t.closest?.('[role="dialog"], [aria-modal="true"]')) return true
    const editable = t.tagName === 'INPUT' || t.tagName === 'SELECT'
    return editable && !root.contains(t)
  }
  const onScannedCode = (code, snap) => {
    setDraft(() => snap.draft)
    setFilter(snap.filter); setStockFilter(snap.stockFilter); setExpiryFilter(snap.expiryFilter); setSortBy(snap.sortBy)
    const match = findByBarcode(code)
    if (!match) {
      searchFor(code)
      showToast('No product has the barcode ' + code + '.', { type: 'warning' })
      return
    }
    // The grid goes back to what it showed before the scanner typed; the box keeps earlier text unless the scan was
    // typed into it.
    setSearch(snap.inSearch ? '' : snap.search)
    setGridQuery(snap.gridQuery)
    if (!isService(match) && match.stock <= 0) { showToast(outOfStockMessage(match), { type: 'warning' }); return }
    if (add(match, normalizePosDraft(snap.draft).cart)) showToast('Added: ' + match.name, { type: 'success' })
  }
  useKeyboardScanner({
    ignore: ignoreScanKey,
    snapshot: (e) => ({ draft: rawDraft, search, gridQuery, filter, stockFilter, expiryFilter, sortBy, inSearch: e.target === productSearchRef.current }),
    onScan: onScannedCode,
  }, { window: true, enabled: view === 'pos' && !receipt })

  // A line is named by its key (priceTiers.lineKey): a product with units can be on one line per unit.
  const rmv = key => setCart(cart.filter(c => lineKey(c) !== key))
  // A typed or stepped quantity above the stock on hand is cut down to what is available, with an alert saying so.
  // Lowering a quantity is always allowed (a line resumed from a held sale may be above the stock now).
  const setQty = (key, v) => {
    const line = cart.find(c => lineKey(c) === key)
    if (!line) return
    const id = line.id
    const n = takesParts(line.unit) ? tidyQty(v) : parseInt(v) || 0
    if (n <= 0) { rmv(key); return }
    const taken = takenBeside(cart, line)
    if (line?.charge_id) { if (n > 1) showToast(line.name + ' is charged once.', { type: 'warning' }); return }
    const product = productById.get(id) || line
    const { qty, limited, available } = limitLineQty(product, line, n, taken)
    if (limited && n > lineQty(line)) {
      console.info('[pos] quantity limited to stock', { product: id, requested: n, available })
      showToast(limitMessage({ name: product?.name || line?.name || 'This product' }, line, available, qty, n, taken), { type: 'warning' })
      if (qty <= 0) return
      setCart(cart.map(c => c === line ? withQty(c, qty) : c))
      return
    }
    setCart(cart.map(c => c === line ? withQty(c, n) : c))
  }
  // Brings every line down to the stock on hand (lines with none left are removed).
  const fitCartToStock = () => {
    setCart(fitToStock(cart, productById, withQty))
  }
  // One-off unit-price override for a single sale — the vendor can charge a
  // different price for a particular customer without touching the catalog
  // price (which stays in the product's own record). Clearing the field or
  // typing an invalid value falls back to the catalog price, so a line can
  // never be silently zeroed. The override travels into the sale's items JSON,
  // so receipts, reports and debts all reflect what was actually charged.
  // The fallback is the catalogue price of the line's tier (retail or wholesale).
  const setPrice = (key, v) => {
    const n = parseFloat(v)
    const line = cart.find(c => lineKey(c) === key)
    if (line?.charge_id) { showToast('The price of ' + line.name + ' is set in the price list. Give a discount on the sale instead.', { type: 'warning' }); return }
    const fallback = line ? catalogPriceOf(line, products.find(p => p.id === line.id)) : 0
    setCart(cart.map(c => c === line ? withPrice(c, isNaN(n) || n <= 0 ? fallback : n) : c))
  }
  // The unit a line is sold in (a product with packaging units): one of it, or as many as before when that still fits,
  // at that unit's own price for the line's tier.
  const setLineUnit = (key, unitId) => {
    const line = cart.find(c => lineKey(c) === key)
    const product = productById.get(line?.id)
    const unit = productUnits.unitsOf(line?.id).find(u => u.id === unitId)
    if (!product || !line || !unit) return
    const next = withUnit(line, unit, product)
    const taken = takenBeside(cart, line)
    // Parts do not carry over to a unit sold whole.
    const wanted = takesParts(next.unit) ? lineQty(line) : Math.max(Math.floor(lineQty(line)), 1)
    const { qty, available } = limitLineQty(product, next, wanted, taken)
    if (qty <= 0) { showToast(limitMessage(product, next, available, qty, undefined, taken), { type: 'warning' }); return }
    setCart(cart.map(c => c === line ? withQty(next, qty) : c))
  }
  // The same product again in another unit: a pack and a loose card in one sale, each at its own price.
  const addOtherUnit = (line) => {
    const product = productById.get(line.id)
    const next = product && nextUnitLine(cart, product, productUnits.unitsOf(line.id), priceMode)
    if (!next) return
    const taken = takenBeside(cart, next)
    const { qty, available } = limitLineQty(product, next, 1, taken)
    if (qty <= 0) { showToast(limitMessage(product, next, available, qty, undefined, taken), { type: 'warning' }); return }
    setCart(cart.flatMap(c => c === line ? [c, withQty(next, qty)] : [c]))
    console.info('[pos] another unit added', { product: line.id, unit: next.unit.label })
  }
  // One line to its retail or wholesale price (a product with both).
  const setLineTier = (key, tier) => {
    setCart(cart.map(c => lineKey(c) === key ? withTier(c, tier, products.find(p => p.id === c.id)) : c))
  }
  // The sale's mode: new lines use it, and lines with both prices that were not typed over follow it.
  const changePriceMode = (mode) => {
    if (mode === priceMode) return
    setPriceMode(mode)
    setCart(applyPriceMode(cart, mode, new Map(products.map(p => [p.id, p]))))
    console.info('[pos] price mode', mode)
  }

  const sub = cart.reduce((s, c) => s + lineTotal(c), 0)
  const discAmt = disc ? (discPct ? Math.round(sub * parseFloat(disc) / 100) : parseFloat(disc) || 0) : 0
  const total = Math.max(0, sub - discAmt)
  // Units in the sale (2 × Amoxil + 1 × Panadol is 3), for the cart's count and the phone's total bar.
  const cartUnits = tidyQty(cart.reduce((n, c) => n + lineQty(c), 0))
  // The catalogue's current cost of each cart line (the line itself may predate a cost change).
  const productById = useMemo(() => new Map(products.map(p => [p.id, p])), [products])
  // Lines asking for more than is on hand now (stock fell after they were added, or a held sale was resumed).
  const stockProblems = useMemo(() => cartStockProblems(cart, productById), [cart, productById])
  const shortById = useMemo(() => new Map(stockProblems.map(p => [p.id, p])), [stockProblems])
  const staleUnits = staleUnitLines(cart, productUnits.unitsOf, productUnits.status === 'ready')
  // Charging is refused while a line is above the stock on hand; the alert says which and how many are available.
  const refuseOverStock = () => {
    if (staleUnits.length) {
      showToast(staleUnitMessage(staleUnits), { type: 'error', duration: 7000 })
      return true
    }
    if (!stockProblems.length) return false
    console.info('[pos] charge refused: stock limit', stockProblems)
    showToast(cartStockMessage(stockProblems), { type: 'error', duration: 7000 })
    return true
  }
  const lineCost = (item) => unitCost(productById.get(item.id) || item)
  const costSummary = showCost ? saleCostSummary(cart, lineCost, total) : null
  // What the payment entered means for the sale (paymentPlan.js): amount received, balance owed, change, and whether
  // it is a credit sale (anything left owing, or Credit chosen). `cash` holds the amount received for Cash, Transfer
  // and POS (the draft field kept its name).
  const payPlan = planPayment({ method, total, received: cash, splitAmounts, creditPaid: creditAmountPaid, creditMethod, tenders })

  // When the typed client name matches a saved client, the sale and any debt
  // it creates get linked to that client's record (customer database).
  // A customer picked in CustomerPicker wins over a name match, so two
  // customers with the same name are never confused.
  // The customer record a sale is linked to: the one picked, or the single client whose name matches what was typed
  // (case and spacing ignored). Two clients with the same name are never guessed between. The link is what counts
  // the sale in the client's visits and total spent.
  function resolveClientId(name) {
    return creditCustomerFor(pickedClient, name, clients)?.id || null
  }

  // The customer a credit sale would be recorded against, or null (blocked).
  const creditCustomer = creditCustomerFor(pickedClient, client, clients)

  function pickCustomer(c) {
    setDraft(d => ({ ...normalizePosDraft(d), pickedClient: customerRef(c), client: c ? c.full_name : 'Walk-in' }))
  }

  // "Take payment" in the laboratory or imaging opens the till with that client chosen. A sale already in the cart is kept.
  const location = useLocation()
  const askedCustomer = location.state?.customer
  useEffect(() => {
    if (!askedCustomer?.id) return
    navigate(location.pathname, { replace: true, state: null })
    if (cart.length) { showToast('Finish or hold the sale in the cart first, then choose ' + askedCustomer.full_name + '.', { type: 'warning', duration: 7000 }); return }
    pickCustomer(askedCustomer)
  }, [askedCustomer?.id])

  // Tags each cart line with whether it was recommended on this client's most
  // recent consultation (source: 'recommended') or sold as a walk-in ('walk-in').
  // Fail-safe: any error (offline, no client, no consultation) → all walk-in.
  async function tagItems(clientId) {
    const recIds = new Set()
    if (clientId) {
      try {
        // Product ids only: a cashier may not read the consultation itself (CODE_AUDIT A106).
        (await consultationRepository.getRecommendedProductIds(clientId)).forEach(id => recIds.add(String(id)))
      } catch (e) {}
    }
    return cart.map(i => ({ ...i, source: recIds.has(String(i.id)) ? 'recommended' : 'walk-in' }))
  }

  // The repository decides whether the sale reaches the database or the offline
  // queue; the page only reports what happened. A queued-on-error sale stays
  // silent, exactly as before — the cashier is told nothing failed because
  // nothing was lost. But when the SERVER rejects the sale (e.g. the
  // guard_sale_item_prices trigger refuses an unauthorized price override),
  // the repository rethrows: the sale must not be parked in the offline queue
  // (it would never sync) nor silently swallowed — the cashier sees the real
  // reason and can act on it.
  async function saveSale(saleData) {
    let result
    try {
      result = await saleRepository.create(brand.id, saleData)
    } catch (e) {
      if (isMissingRecipientColumns(e)) {
        console.error('[pos] recipient details refused: the sales recipient columns are missing (carehub_20270408 not applied)')
        showToast(RECIPIENT_NOT_READY, { type: 'error', duration: 9000 })
      } else showToast(cleanServerError(e), { type: 'error' })
      throw e
    }
    if (result.queued && result.reason === 'offline') {
      showToast('Sale saved on this device. It will sync when you reconnect.', { type: 'info' })
    }
    return result
  }

  // One way to charge, whatever the method (paymentPlan.js): full payment, a part payment (any method, the balance
  // becomes the customer's debt) or a credit sale (pay later, with an optional deposit). Anything left owing needs the
  // customer's record: the database refuses a credit sale without one (sales_require_credit_customer), and the debt is
  // linked to it, so Debts and Credit › Record payment follow it from there.
  async function charge() {
    if (!cart.length) return
    if (charging) return
    if (refuseOverStock()) return
    const plan = payPlan
    if (plan.problems.length) { showToast(plan.problems[0], { type: 'warning' }); return }
    const customer = plan.isCredit ? creditCustomer : null
    if (plan.isCredit && !customer) { showToast(CREDIT_NEEDS_CUSTOMER, { type: 'warning' }); return }
    setCharging(true)
    try {
    const txnNo = genId('TXN')
    const clientName = customer ? customer.full_name : (client || 'Walk-in')
    const clientId = customer ? customer.id : resolveClientId(clientName)
    const items = await tagItems(clientId)

    const saleData = {
      txn_no: txnNo,
      client_id: clientId,
      client_name: clientName,
      items: JSON.stringify(items),
      subtotal: sub,
      discount: discAmt,
      total,
      payment_method: plan.paymentMethod,
      payment_split: plan.paymentSplit ? JSON.stringify(plan.paymentSplit) : null,
      amount_paid: plan.amountPaid,
      balance: plan.balance,
      is_credit: plan.isCredit,
      is_on_hold: false,
      ...(resumedSale ? { resumed_from: resumedSale.id } : {}),
      // Who collected the products, when entered (only filled fields are sent). The customer above stays the account
      // holder: the sale, its debt and the customer's balance are theirs.
      ...recipientColumns(recipient),
    }

    const receiptData = {
      id: txnNo,
      client: clientName,
      items,
      subtotal: sub,
      disc: discAmt,
      total,
      method: plan.paymentMethod,
      // Cash given and change only when the cash covered the sale; a part payment shows paid and owed instead.
      cashGiven: method === 'Cash' && plan.balance === 0 && plan.amountPaid > total ? plan.amountPaid : 0,
      splitAmounts: method === 'Split' ? { ...plan.paymentSplit } : null,
      balance: plan.balance,
      amtPaid: plan.received,
      date: new Date().toISOString(),
      recipient: recipientForReceipt(recipient),
    }

    // The sale must be recorded BEFORE the UI advances: if the server rejects
    // it (guard_sale_item_prices — an unauthorized price override), saveSale
    // throws, so the receipt never shows, product state never decrements and
    // no debt is created for a sale that did not happen. saveSale has already told the cashier why, so the refusal
    // ends here instead of escaping the click as an unhandled rejection.
    try {
      await saveSale(saleData)
    } catch (e) {
      return
    }
    console.info('[pos] sale charged', { method: plan.paymentMethod, received: plan.received, balance: plan.balance, credit: plan.isCredit, recipient: hasRecipient(recipient) })
    setReceipt(receiptData)
    // Display only: the authoritative decrement is the sale_stock_movement trigger. Services carry no stock.
    setProducts(prev => prev.map(p => {
      const sold = cart.reduce((n, c) => c.id === p.id ? n + c.qty : n, 0)
      return sold && (p.cat || p.category) !== 'Services' ? { ...p, stock: Math.max(0, p.stock - sold) } : p
    }))
    // Recorded: the draft goes at once, so a reload on the receipt screen can
    // never bring back a cart that was already charged. (`cart` below is this
    // call's own copy.)
    clearDraft()

    // The balance owed appears in Debts as "Owes us", linked to the customer's record.
    if (plan.balance > 0 && brand?.id) {
      await debtRepository.recordUnderpayment({
        businessId: brand.id,
        direction: 'owes_us',
        clientId,
        partyName: clientName,
        amount: total,
        amountPaid: plan.received,
        description: (plan.paymentMethod === 'Credit' ? 'Credit sale' : 'Part payment (' + plan.paymentMethod + ')')
          + ' · TXN: ' + txnNo + ' | Items: ' + cart.map(i => i.name + ' x' + lineQtyText(i)).join(', '),
        source: 'credit_sale',
        sourceRef: txnNo,
      })
      showToast('Sale saved. ' + fmt(plan.balance) + ' owed by ' + clientName + ' is in Debts.', { type: 'success' })
    }

    invalidateSales()
    } finally { setCharging(false) }
  }

  // Holds the cart. With `withInvoice`, shows the customer's invoice once the held sale is saved, to print, save as a
  // PDF or share.
  async function holdSale(withInvoice = false) {
    if (!cart.length) return
    if (holdingRef.current) return
    holdingRef.current = true
    setHolding(true)
    try {
      await holdCart(withInvoice)
    } finally {
      holdingRef.current = false
      setHolding(false)
    }
  }

  async function holdCart(withInvoice) {
    const txnNo = genId('HLD')
    const clientName = client || 'Walk-in'
    const clientId = resolveClientId(clientName)
    const editing = resumedSale
    // A held sale is validated at insert like any other: if the server
    // rejects it (price guard), saveSale already toasted the reason — keep the
    // cart and the modal intact instead of clearing them.
    try {
      if (editing) {
        // Editing a held sale: save the changes onto the same held row.
        const notes = holdNote || editing.notes || ''
        await saleRepository.updateHeld(editing.id, brand.id, {
          items: cart, subtotal: sub, discount: discAmt, total,
          clientId, clientName, notes,
        })
        const before = heldSales.find(s => String(s.id) === String(editing.id)) || editing
        showHeldNow({ ...before, items: JSON.stringify(cart), subtotal: sub, discount: discAmt, total, balance: total, client_id: clientId, client_name: clientName, notes })
      } else {
        const result = await saveSale({
        txn_no: txnNo,
        client_id: clientId,
        client_name: clientName,
        items: JSON.stringify(cart),
        subtotal: sub,
        discount: discAmt,
        total,
        payment_method: 'On Hold',
        amount_paid: 0,
        balance: total,
        is_credit: false,
        is_on_hold: true,
        notes: holdNote,
      })
        // In Held Sales at once: the saved row from the database, or (offline) the queued copy.
        if (result?.sale) showHeldNow(result.sale)
        else if (result?.queued) console.info('[pos] held sale queued on this device', { txn_no: txnNo, reason: result.reason })
        setQueueTick(t => t + 1)
      }
    } catch (e) {
      if (editing) reportHeldSaveFailure(e, editing)
      return
    }
    if (withInvoice) {
      setPreview({
        kind: 'invoice', id: editing ? editing.txn_no : txnNo, client: clientName, items: cart,
        subtotal: sub, disc: discAmt, total, amtPaid: 0, balance: total, date: new Date().toISOString(),
        note: holdNote || editing?.notes || '',
      })
    }
    showToast(editing ? 'Held sale updated.' : 'Sale held. Resume it from Held Sales.', { type: 'success' })
    setShowHoldModal(false)
    clearDraft()
    invalidateSales()
  }

  // Saving an edited held sale failed. The cart (the draft) is always kept, so
  // nothing typed is lost; the message says what to do next.
  function reportHeldSaveFailure(e, editing) {
    if (e instanceof HeldSaleClosedError) {
      // Charged since it was opened: nothing to save onto. The cart becomes a
      // new sale, so Hold now creates a new held sale (not a second copy of a
      // live one) and Charge records it normally.
      console.info('[pos] held sale closed before the edit was saved', { id: editing.id })
      setResumedSale(null)
      setShowHoldModal(false)
      showToast('That held sale was already completed, so the changes were not saved onto it. Your cart is kept: hold or charge it as a new sale.', { type: 'warning' })
      invalidateSales()
      return
    }
    console.error('[pos] saving the held sale failed:', e)
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false
    showToast(offline
      ? 'You are offline, so the held sale was not updated. Your changes are kept on this device: hold again when you are back online.'
      : 'Could not save the changes to this held sale. Your changes are kept: please try again.', { type: 'error' })
  }

  // Opening a held sale loads it into the cart for editing. The held row is
  // left exactly as it is: nothing is released, deleted or recorded as a sale
  // until the cart is charged. A different sale already in the cart is never
  // silently replaced: the cashier confirms first (and can hold it instead).
  function resumeHeld(sale) {
    const sameSale = resumedSale && String(resumedSale.id) === String(sale.id)
    if (cart.length > 0 && !sameSale) { setPendingResume(sale); return }
    openHeld(sale)
  }

  function openHeld(sale) {
    setPendingResume(null)
    if (resumedSale && String(resumedSale.id) === String(sale.id)) { setView('pos'); return }
    let items = []
    try { items = JSON.parse(sale.items || '[]') } catch (e) {}
    // The customer is re-picked by the client record the held sale is linked to, under their current name, so a client
    // renamed since (Edit Client) or sharing a name with another stays linked when the sale is charged. Before this
    // the name alone was restored and matched by spelling at checkout.
    const linked = sale.client_id != null ? clients.find((c) => String(c.id) === String(sale.client_id)) : null
    const picked = linked || (sale.client_id != null ? { id: sale.client_id, full_name: sale.client_name || '' } : null)
    setDraft({
      ...blankPosDraft(),
      cart: items,
      pickedClient: customerRef(picked),
      client: picked?.full_name || sale.client_name || 'Walk-in',
      disc: Number(sale.discount) > 0 ? String(sale.discount) : '',
      holdNote: sale.notes || '',
      resumedSale: heldSaleRef(sale),
    })
    setRestoreSeen(true)
    setView('pos')
  }

  function newSale() { setReceipt(null); clearDraft(); setRestoreSeen(false); setPriceMode('retail') }

  // The receipt preview, in every view that can open a receipt or an invoice.
  const receiptPreview = <ReceiptPreview receipt={preview} business={brand} settings={settings} actions={receiptActions} onClose={() => setPreview(null)} />

  function startScan() {
    if ('BarcodeDetector' in window) {
      setScanning(true)
      stopScanRef.current = startCameraScan({
        getVideo: () => document.getElementById('pos-cam'),
        onEnd: () => setScanning(false),
        onError: () => showToast('Camera access denied. Check your browser permissions and try again.', { type: 'error' }),
        onCode: (code) => {
          const match = findByBarcode(code) || products.find(p => (p.name || '').toLowerCase().includes(code.toLowerCase()))
          if (match) {
            if (!isService(match) && match.stock <= 0) { showToast(outOfStockMessage(match), { type: 'warning' }); return }
            if (add(match)) { showToast('Added: ' + match.name, { type: 'success' }); clearSearchBox() }
          }
          else { searchFor(code) }
        },
      })
    } else {
      const code = prompt('Enter barcode number:')
      if (code) {
        const m = findByBarcode(code) || products.find(p => (p.name || '').toLowerCase().includes(code.toLowerCase()))
        if (m) {
          if (!isService(m) && m.stock <= 0) { showToast(outOfStockMessage(m), { type: 'warning' }); return }
          if (add(m)) { showToast('Added: ' + m.name, { type: 'success' }); clearSearchBox() }
        } else searchFor(code)
      }
    }
  }

  // Sell / Held / Recent / Credit tabs — the counter's top-level switch,
  // shared across all four POS views so the active section is always visible
  // (the dashboard template's tabbed treatment). A plain function, not a
  // component, so it never remounts.
  const viewHeaderPadding = isMobile ? `${MOBILE_MENU_TOP}px 16px 0 ${MENU_INSET}px` : '8px 24px 0'
  const tabBar = (active) => {
    const tabs = [['pos', 'Sell', null], ['held', 'Held', allHeld.length], ['recent', 'Recent', null], ['credit', 'Credit', creditSales.length]]
    return (
      <div role="tablist" aria-label="POS views" style={{ display: 'flex', gap: 24, borderBottom: `1px solid ${border}` }}>
        {tabs.map(([v, label, count]) => {
          const on = active === v
          return (
            <button key={v} role="tab" aria-selected={on} onClick={() => setView(v)}
              style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '10px 2px', marginBottom: -1, fontSize: 13, fontWeight: on ? 800 : 600, color: on ? tealDeep : gray600, borderBottom: on ? `2px solid ${tealDeep}` : '2px solid transparent', display: 'flex', alignItems: 'center', gap: 6 }}>
              {label}{count > 0 && <span style={{ background: on ? tealMist : gray100, color: on ? tealDeep : gray500, borderRadius: theme.radius.full, padding: '1px 7px', fontSize: 11, fontWeight: 800 }}>{count}</span>}
            </button>
          )
        })}
      </div>
    )
  }

  // ── RECEIPT VIEW ────────────────────────────────────────────────────────────
  if (receipt) return (
    <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: bg, padding: '20px' }}>
      <Card style={{ width: '100%', maxWidth: '380px', overflow: 'hidden' }}>
        <div style={{ padding: '24px', textAlign: 'center', borderBottom: `1px solid ${border}` }}>
          <div style={{ fontSize: 44, marginBottom: 8, color: tealDeep, display: 'flex', justifyContent: 'center' }}><CheckCircle /></div>
          <div style={{ fontSize: '20px', fontWeight: '900' }}>Sale complete!</div>
          <div style={{ fontSize: '12px', color: gray400, marginTop: '4px' }}>#{receipt.id}</div>
        </div>
        <div style={{ padding: '20px' }}>
          {receipt.items.map((it, i) => (
            <div key={i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '8px' }}>
              <span>{it.emoji || '💊'} {it.name} <span style={{ color: gray400 }}>×{lineQtyText(it)}</span></span>
              <span style={{ fontWeight: '700' }}>{fmt(lineTotal(it))}</span>
            </div>
          ))}
          <div style={{ borderTop: `1px dashed ${border}`, marginTop: '12px', paddingTop: '12px' }}>
            {receipt.disc > 0 && <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: success, marginBottom: '4px' }}><span>Discount</span><span>-{fmt(receipt.disc)}</span></div>}
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '22px', fontWeight: '900' }}><span>TOTAL</span><span style={{ color: tealDeep }}>{fmt(receipt.total)}</span></div>
            {receipt.method === 'Cash' && receipt.cashGiven > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', fontWeight: '700', color: success, marginTop: '6px' }}><span>Change</span><span>{fmt(receipt.cashGiven - receipt.total)}</span></div>
            )}
            {(receipt.method === 'Credit' || receipt.balance > 0) && (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: warning, marginTop: '4px' }}><span>Paid Now</span><span>{fmt(receipt.amtPaid)}</span></div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: danger, fontWeight: '700' }}><span>Balance Owed</span><span>{fmt(receipt.balance)}</span></div>
              </>
            )}
            {receipt.recipient && (
              <div data-testid='pos-receipt-recipient' style={{ marginTop: '8px', fontSize: '12.5px', color: gray600 }}>
                {receipt.recipient.name ? <>Received by <strong style={{ color: navy }}>{receipt.recipient.name}</strong></> : 'Recipient details recorded'}
                {receipt.recipient.signature ? ' · signed' : ''}
              </div>
            )}
            {receipt.method === 'Split' && receipt.splitAmounts && (
              <div style={{ marginTop: '6px', padding: '8px', borderRadius: theme.radius.md, background: bg, fontSize: '12px' }}>
                {Object.entries(receipt.splitAmounts).filter(([, v]) => parseFloat(v) > 0).map(([k, v]) => (
                  <div key={k} style={{ display: 'flex', justifyContent: 'space-between' }}><span>{k}</span><span style={{ fontWeight: '700' }}>{fmt(parseFloat(v))}</span></div>
                ))}
              </div>
            )}
          </div>
        </div>
        <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <button onClick={() => setPreview(receipt)}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '12px', borderRadius: theme.radius.md, border: 'none', background: tealDeep, color: 'white', fontWeight: '800', fontSize: '14px', cursor: 'pointer' }}>
            <ReceiptText size={15} aria-hidden='true' /> View receipt
          </button>
          <button onClick={newSale} style={{ padding: '12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', color: gray600, fontWeight: '700', cursor: 'pointer' }}>
            + New sale
          </button>
        </div>
      </Card>
      {receiptPreview}
      <Toast msg={toastMsg} type={toastType} actionLabel={toastActionLabel} onAction={toastOnAction} />
    </div>
  )

  // ── HELD SALES VIEW ──────────────────────────────────────────────────────────
  if (view === 'held') return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: bg }}>
      <div style={{ background: 'white', padding: viewHeaderPadding, flexShrink: 0 }}>{tabBar('held')}</div>
      <div style={{ flex: 1, overflowY: 'auto', padding: '20px' }}>
        {openError && (
          // A failed read must never read as "no held sales": the held sales are still saved.
          <div style={{ marginBottom: 12 }}>
            <ErrorState message="We couldn't load held sales. They are still saved; check your connection and try again." onRetry={() => refetchOpen()} />
          </div>
        )}
        {loadingSales && allHeld.length === 0 ? (
          <Loading text="Loading held sales…" />
        ) : allHeld.length === 0 ? (
          !openError && <Empty icon={<Pause size={40} strokeWidth={1.5} />} message="No held sales" />
        ) : allHeld.map(s => {
          let items = []; try { items = JSON.parse(s.items || '[]') } catch (e) {}
          return (
            <Card key={s.id || s._offline_id} style={{ padding: '16px', marginBottom: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontWeight: '800', fontSize: '15px' }}>{s.client_name || 'Walk-in'}</div>
                  <div style={{ fontSize: '12px', color: gray500, marginTop: '2px' }}>{items.length} item(s) · {fmt(s.total)}</div>
                  <div style={{ fontSize: '11px', color: gray400, marginTop: '2px' }}>{s._queued ? s.txn_no : businessDateTime(s.created_at)}</div>
                  {s._queued && (
                    <div role='status' style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginTop: 6, fontSize: '11.5px', fontWeight: 700, color: theme.warning, background: theme.warningBg, borderRadius: theme.radius.sm, padding: '3px 8px' }}>
                      <CloudOff size={12} aria-hidden='true' /> Saved on this device. It will sync when you are back online.
                    </div>
                  )}
                  {s.notes && <div style={{ fontSize: '12px', color: gray600, marginTop: '4px', fontStyle: 'italic' }}>Note: {s.notes}</div>}
                  <div style={{ marginTop: '8px', display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                    {items.map((it, i) => <span key={i} style={{ fontSize: '11px', padding: '2px 8px', borderRadius: theme.radius.sm, background: tealMist, color: tealDeep, fontWeight: '600' }}>{it.name} ×{lineQtyText(it)}</span>)}
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'flex-end' }}>
                  {s._queued
                    ? <span style={{ fontSize: '11.5px', color: gray500, maxWidth: 180, textAlign: 'right' }}>Can be opened once it has synced.</span>
                    : <TealBtn onClick={() => resumeHeld(s)} style={{ padding: '8px 16px', display: 'flex', alignItems: 'center', gap: 6 }}><Play size={13} /> Open &amp; edit</TealBtn>}
                  <GhostBtn onClick={() => setPreview(heldSaleToInvoice(s))} aria-label={'Invoice for ' + (s.client_name || 'Walk-in') + ', ' + fmt(s.total)}
                    style={{ padding: '8px 14px', display: 'flex', alignItems: 'center', gap: 6 }}><Printer size={13} aria-hidden='true' /> Invoice</GhostBtn>
                </div>
              </div>
            </Card>
          )
        })}
      </div>
      <ConfirmDialog show={!!pendingResume} onClose={() => setPendingResume(null)} onConfirm={() => openHeld(pendingResume)}
        title='Replace the current sale?'
        consequence={'The current sale has ' + cart.length + (cart.length === 1 ? ' product' : ' products') + (resumedSale ? ' (unsaved changes to held sale ' + resumedSale.txn_no + ')' : '') + '. Opening this held sale clears it from the cart. To keep it, cancel and hold it first.'}
        confirmLabel='Open held sale' danger={false} />
      {receiptPreview}
      <Toast msg={toastMsg} type={toastType} actionLabel={toastActionLabel} onAction={toastOnAction} />
    </div>
  )

  // ── RECENT SALES VIEW ────────────────────────────────────────────────────────
  if (view === 'recent') return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: bg }}>
      <div style={{ background: 'white', padding: viewHeaderPadding, flexShrink: 0 }}>{tabBar('recent')}</div>
      <div style={{ flex: 1, overflowY: 'auto', padding: '20px' }}>
        {recentQuery.isLoading ? (
          <Loading text="Loading recent sales…" />
        ) : recentQuery.isError ? (
          <ErrorState message="We couldn't load recent sales." onRetry={() => recentQuery.refetch()} />
        ) : (() => {
          const recent = withCurrentClientNames(recentQuery.data || [], byClientId, 'client_name')
          if (recent.length === 0) return <Empty icon={<Clipboard size={40} strokeWidth={1.5} />} message={perms?.blindSales ? 'Sales you make appear here for 10 minutes, so you can print the receipt again.' : 'No sales yet'} />
          return recent.slice(0, 50).map(s => {
            let items = []; try { items = JSON.parse(s.items || '[]') } catch (e) {}
          return (
            <Card key={s.id} style={{ padding: '14px', marginBottom: '10px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                {/* The whole summary opens the sale in full: items, prices,
                    payments and the receipt. */}
                <button type='button' onClick={() => setDetailSale(s)} aria-label={`View sale ${s.txn_no} for ${s.client_name || 'Walk-in'}`}
                  style={{ flex: '1 1 200px', minWidth: 0, textAlign: 'left', background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: navy }}>
                  <div style={{ fontWeight: '700', fontSize: '14px', display: 'flex', alignItems: 'center', gap: 4 }}>{s.client_name || 'Walk-in'} <ChevronRight size={14} color={gray400} aria-hidden='true' /></div>
                  <div style={{ fontSize: '12px', color: gray500, marginTop: '2px' }}>{s.txn_no} · {items.length} item(s) · {s.payment_method}</div>
                  <div style={{ fontSize: '11px', color: theme.gray500, marginTop: '2px' }}>{businessDateTime(s.created_at)}</div>
                </button>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '16px', fontWeight: '900', color: tealDeep }}>{fmt(s.total)}</div>
                    {s.is_credit && <Pill label='Credit' type='amber' />}
                  </div>
                  <button onClick={() => setPreview(saleToReceipt(s))} aria-label={'Receipt ' + s.txn_no + ': view, print, save or share'} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', color: gray600, fontWeight: '600', fontSize: '12px', cursor: 'pointer' }}>
                    <Printer size={12} aria-hidden='true' /> Reprint
                  </button>
                </div>
              </div>
            </Card>
          )
        })
        })()}
      </div>
      <SaleDetailModal show={!!detailSale} sale={detailSale} onClose={() => setDetailSale(null)} brand={brand} settings={settings}
        readOnly ledgerAvailable clients={clients} showToast={showToast} receiptActions={receiptActions} />
      {receiptPreview}
      <Toast msg={toastMsg} type={toastType} actionLabel={toastActionLabel} onAction={toastOnAction} />
    </div>
  )

  // ── CREDIT SALES VIEW ────────────────────────────────────────────────────────
  if (view === 'credit') return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: bg }}>
      <div style={{ background: 'white', padding: viewHeaderPadding, flexShrink: 0 }}>{tabBar('credit')}</div>
      <div style={{ flex: 1, overflowY: 'auto', padding: '20px' }}>
        <CreditCollections brand={brand} creditSales={creditSales} clients={clients} role={role} perms={perms} loading={loadingOpen} error={openError} onRetry={() => refetchOpen()} showToast={showToast} />
      </div>
      {receiptPreview}
      <Toast msg={toastMsg} type={toastType} actionLabel={toastActionLabel} onAction={toastOnAction} />
    </div>
  )

  // ── MAIN POS VIEW (Sell tab) ──────────────────────────────────────────────
  const needsCustomer = payPlan.isCredit && !creditCustomer
  const chargeLabel = !cart.length ? 'Add products'
    : needsCustomer ? 'Select a customer'
    : method === 'Credit' ? 'Record credit sale'
    : payPlan.balance > 0 ? 'Record part payment · ' + fmt(payPlan.received)
    : 'Charge ' + fmt(total)
  const creditBlocked = needsCustomer || payPlan.problems.length > 0

  // Search + scan + report (+ cost). One element, placed by layout: at the top of the products panel on a desktop
  // (the panel never scrolls), and on a phone as the first, sticky row of the till, so it stays pinned over the
  // product grid, the cart and Charge alike. Inset on the left to clear the shell's floating menu button there.
  const searchRow = (
    <div style={{ display: 'flex', gap: 8 }}>
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 8, background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '0 12px', minWidth: 0 }}>
        <Search size={15} color={gray400} style={{ flexShrink: 0 }} />
        <input ref={productSearchRef} value={search} onChange={e => searchFor(e.target.value)} onKeyDown={onSearchKeyDown} placeholder={isMobile ? 'Search or scan...' : 'Search products or scan...'} aria-label='Search products'
          style={{ flex: 1, border: 'none', outline: 'none', padding: '12px 0', fontSize: 13, background: 'transparent', color: navy, minWidth: 0 }} />
        {!isMobile && <span aria-hidden='true' style={{ color: gray400, fontSize: 11, padding: '0 8px' }}>Ctrl+K</span>}
      </div>
      <button onClick={startScan} title='Scan barcode' aria-label='Scan barcode'
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 42, borderRadius: theme.radius.md, border: `1px solid ${border}`, background: tealDeep, color: 'white', cursor: 'pointer', flexShrink: 0 }}>
        <Camera size={17} />
      </button>
      {/* Sales & Accounts report. White, so the scan button stays the
          primary action on the counter. A role that sells blind gets its shift here instead: no figures. */}
      <button onClick={() => navigate(perms?.blindSales ? '/dashboard/pos/shift' : '/dashboard/pos/report')}
        title={perms?.blindSales ? 'Your shift' : 'Sales & Accounts report'} aria-label={perms?.blindSales ? 'Your shift' : 'Sales and accounts report'}
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 42, borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', color: tealDeep, cursor: 'pointer', flexShrink: 0 }}>
        {perms?.blindSales ? <Clock size={17} /> : <ReceiptText size={17} />}
      </button>
      {canViewCost && (
        <button type='button' onClick={toggleCost} aria-pressed={showCost} title={showCost ? 'Hide cost prices (e.g. when a customer can see the screen)' : 'Show cost prices'} aria-label={showCost ? 'Hide cost prices' : 'Show cost prices'}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '0 12px', minWidth: 42, borderRadius: theme.radius.md, border: `1px solid ${showCost ? tealDeep : border}`, background: showCost ? tealMist : 'white', color: tealDeep, fontWeight: 700, fontSize: 12, cursor: 'pointer', flexShrink: 0, whiteSpace: 'nowrap' }}>
          {showCost ? <Eye size={16} aria-hidden='true' /> : <EyeOff size={16} aria-hidden='true' />}
          {/* Icon only on a phone, so the pinned search row leaves the box room to type; the label stays in aria-label. */}
          {!isMobile && <span style={showCost ? undefined : { textDecoration: 'line-through' }}>Cost</span>}
        </button>
      )}
    </div>
  )

  return (
    <div ref={posRootRef} style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', height: isMobile ? 'auto' : (sellHeight ?? '100%'), minHeight: isMobile ? 'auto' : undefined, overflow: isMobile ? 'visible' : 'hidden', background: bg }}>
      {isMobile && (
        <div data-testid='pos-search-bar' style={{ position: 'sticky', top: 0, zIndex: 15, background: bg, padding: `${MOBILE_MENU_TOP}px 16px 10px ${MENU_INSET}px`, borderBottom: `1px solid ${border}`, flexShrink: 0 }}>
          {searchRow}
        </div>
      )}

      {/* Products panel */}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: isMobile ? 'visible' : 'hidden' }}>
        {/* Tabs first, then one toolbar: search, scan, report and cost (on a phone that row is the sticky bar above),
            then categories, sort, the less-used filters in a popover, and the out-of-stock list. Kept to two short rows
            so the products start high on the screen. */}
        <div style={{ padding: isMobile ? '4px 16px 0' : '4px 20px 0', flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {tabBar('pos')}
          {!isMobile && searchRow}

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
            {/* Category chips: one line that scrolls sideways, so a long list never pushes the products down. */}
            <div role='group' aria-label='Category' style={{ display: 'flex', gap: 6, overflowX: 'auto', flex: '1 1 220px', minWidth: 0, paddingBottom: 2, scrollbarWidth: 'thin' }}>
              {cats.map(c => {
                const on = filter === c
                return (
                  <button key={c} type='button' onClick={() => setFilter(c)} aria-pressed={on}
                    style={{ flexShrink: 0, minHeight: 32, padding: '5px 12px', borderRadius: theme.radius.full, border: `1px solid ${on ? tealDeep : border}`, background: on ? tealDeep : 'white', color: on ? 'white' : gray600, fontWeight: 700, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    {c}
                  </button>
                )
              })}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, marginLeft: 'auto' }}>
              <select aria-label='Sort products' value={sortBy} onChange={e => setSortBy(e.target.value)}
                style={{ minHeight: 32, padding: '5px 8px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 12, fontWeight: 600, color: navy, background: 'white', cursor: 'pointer' }}>
                <option value='name_asc'>Name A-Z</option>
                <option value='name_desc'>Name Z-A</option>
                <option value='price_asc'>Price low-high</option>
                <option value='price_desc'>Price high-low</option>
              </select>

              <div ref={filtersRef} style={{ position: 'relative' }}>
                <button ref={filtersBtnRef} type='button' onClick={() => setFiltersOpen(o => !o)} aria-expanded={filtersOpen} aria-controls='pos-more-filters'
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 32, padding: '5px 10px', borderRadius: theme.radius.md, border: `1px solid ${activeFilters ? tealDeep : border}`, background: activeFilters ? tealMist : 'white', color: activeFilters ? tealDeep : gray600, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
                  <SlidersHorizontal size={14} aria-hidden='true' /> Filters
                  {activeFilters > 0 && <span style={{ minWidth: 18, height: 18, padding: '0 5px', borderRadius: theme.radius.full, background: tealDeep, color: 'white', fontSize: 10.5, fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', boxSizing: 'border-box' }}>{activeFilters}<span style={theme.visuallyHidden}> on</span></span>}
                </button>
                {filtersOpen && (
                  <div id='pos-more-filters' role='group' aria-label='More filters'
                    style={{ position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 20, width: 240, maxWidth: 'calc(100vw - 32px)', background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.lg, boxShadow: theme.elevation[2], padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, fontWeight: 700, color: gray600 }}>
                      Stock level
                      <select value={stockFilter} onChange={e => setStockFilter(e.target.value)}
                        style={{ minHeight: 36, padding: '6px 10px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 12.5, color: navy, background: 'white' }}>
                        <option value='All'>All stock levels</option>
                        <option value='low'>Low stock</option>
                        <option value='out'>Out of stock</option>
                      </select>
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, fontWeight: 700, color: gray600 }}>
                      Expiry
                      <select value={expiryFilter} onChange={e => setExpiryFilter(e.target.value)}
                        style={{ minHeight: 36, padding: '6px 10px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 12.5, color: navy, background: 'white' }}>
                        <option value='All'>Any expiry</option>
                        <option value='expiring'>Expiring soon</option>
                        <option value='expired'>Expired</option>
                      </select>
                    </label>
                    {activeFilters > 0 && (
                      <button type='button' onClick={() => { setStockFilter('All'); setExpiryFilter('All') }}
                        style={{ alignSelf: 'flex-start', minHeight: 32, padding: '4px 0', border: 'none', background: 'none', color: tealDeep, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
                        Clear filters
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Out-of-stock badge: opens the sheet listing the products hidden from the grid. */}
              {outOfStock.length > 0 && (
                <button type='button' onClick={() => setShowOutOfStock(true)}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 32, padding: '5px 10px', borderRadius: theme.radius.md, border: `1px solid ${dangerBg}`, background: dangerBg, color: danger, fontWeight: 700, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                  <PackageX size={13} aria-hidden='true' /> Out of Stock ({outOfStock.length})
                </button>
              )}
            </div>
          </div>

          {/* Results kept from the last search after a pick: say so, and offer the full list. */}
          {heldQuery && (
            <div role='status' aria-live='polite' style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, color: gray600 }}>
              <span>Showing results for <strong style={{ color: navy }}>"{heldQuery}"</strong></span>
              <button type='button' onClick={() => searchFor('')}
                style={{ padding: '4px 10px', borderRadius: theme.radius.full, border: `1px solid ${border}`, background: 'white', color: tealDeep, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
                Show all products
              </button>
            </div>
          )}
        </div>

        {scanning && (
          <div style={{ margin: isMobile ? '12px 16px 0' : '12px 20px 0', borderRadius: theme.radius.lg, overflow: 'hidden', border: `2px solid ${tealDeep}`, position: 'relative', background: 'black', flexShrink: 0 }}>
            <video id='pos-cam' style={{ width: '100%', maxHeight: 180, objectFit: 'cover', display: 'block' }} autoPlay playsInline muted />
            <button onClick={() => { stopScanRef.current?.(); setScanning(false); const v = document.getElementById('pos-cam'); if (v?.srcObject) { v.srcObject.getTracks().forEach(t => t.stop()); v.srcObject = null } }}
              style={{ position: 'absolute', top: 8, right: 8, padding: '4px 10px', borderRadius: theme.radius.md, border: 'none', background: danger, color: 'white', fontWeight: 700, fontSize: 11, cursor: 'pointer' }}>Stop</button>
          </div>
        )}

        {catalog && <div style={{ padding: isMobile ? '12px 16px 0' : '12px 20px 0' }}><CatalogStatusBanner catalog={catalog} /></div>}

        {/* Product grid — only sellable items; out-of-stock live in the sheet */}
        <div aria-busy={gridStale} style={{ flex: 1, overflowY: isMobile ? 'visible' : 'auto', padding: isMobile ? '12px 16px' : '12px 20px', display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(140px,1fr))', gap: 10, alignContent: 'start', opacity: gridStale ? 0.75 : 1, transition: 'opacity 120ms' }}>
          {catalogStatus === 'loading' ? (
            <>
              <div role="status" aria-live="polite" style={{ gridColumn: '1 / -1', fontSize: 13, fontWeight: 700, color: gray500 }}>{loadingLabel(catalog?.loadedCount || 0)}</div>
              {Array.from({ length: 8 }, (_, i) => (
                <Card key={i} aria-hidden="true" style={{ padding: 14 }}>
                  <Skeleton width={32} height={32} radius={theme.radius.md} style={{ marginBottom: 10 }} />
                  <Skeleton width="80%" height={12} style={{ marginBottom: 6 }} />
                  <Skeleton width="45%" height={14} />
                </Card>
              ))}
            </>
          ) : catalogStatus === 'error' ? (
            <div style={{ gridColumn: '1 / -1' }}>
              <ErrorState message={catalog?.error || "We couldn't load your products."} onRetry={catalog?.reload} />
            </div>
          ) : products.length === 0 ? (
            <div style={{ gridColumn: '1 / -1' }}>
              <Empty icon={<Search size={40} strokeWidth={1.5} />} title='No products to sell yet' description='Add products in Inventory and they will appear here.' />
            </div>
          ) : sellable.length === 0 ? (
            <div style={{ gridColumn: '1 / -1' }}>
              <Empty icon={<Search size={40} strokeWidth={1.5} />} message={outOfStock.length > 0 ? 'All matching products are out of stock.' : 'No products match your search.'} cause="filtered" />
            </div>
          ) : (
            <>
              {sellable.slice(0, gridLimit).map(p => <ProductCard key={p.id} p={p} qty={qtyInCart[p.id] || 0} onAdd={pickProduct} showCost={showCost} mode={priceMode} />)}
              {sellable.length > gridLimit && (
                <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, flexWrap: 'wrap', padding: '6px 0 4px', fontSize: 12, color: gray500 }}>
                  <span>Showing {gridLimit.toLocaleString()} of {sellable.length.toLocaleString()} products. Type more of the name to narrow the list.</span>
                  <button type='button' onClick={() => setGridLimit(l => l + GRID_PAGE)}
                    style={{ padding: '7px 14px', borderRadius: theme.radius.full, border: `1px solid ${border}`, background: 'white', color: tealDeep, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
                    Show {Math.min(GRID_PAGE, sellable.length - gridLimit)} more
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* On a phone the cart is below the products: the sale's total stays in view, and one tap goes to it. */}
        {isMobile && cart.length > 0 && (
          <div data-testid='pos-mobile-total' style={{ position: 'sticky', bottom: 0, zIndex: 10, display: 'flex', alignItems: 'center', gap: 12, padding: '10px 16px', background: 'white', borderTop: `1px solid ${border}`, boxShadow: '0 -4px 16px rgba(15,23,42,0.08)' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: gray600 }}>{cartUnits} item{cartUnits === 1 ? '' : 's'} in this sale</div>
              <div style={{ fontSize: 18, fontWeight: 900, color: navy }}>{fmt(total)}</div>
            </div>
            <button type='button' onClick={() => { cartPanelRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }); cartHeadingRef.current?.focus({ preventScroll: true }) }}
              style={{ minHeight: 44, padding: '0 18px', borderRadius: theme.radius.md, border: 'none', background: tealDeep, color: 'white', fontWeight: 800, fontSize: 13, cursor: 'pointer', flexShrink: 0 }}>
              Review and pay
            </button>
          </div>
        )}
      </div>

      {/* Cart panel — "Current sale": 32% of the till (300-420 px) beside the products; a column the height of the till (docs/architecture/POS-Cart-Layout-and-Recipient-Details.md):
          the heading, customer and recipient at the top; the products in the sale in their own scroll area, which keeps
          at least CART_LIST_MIN_HEIGHT; the payment details below it, scrolling inside their own area on a short
          screen; and the total with Hold and Charge pinned at the bottom. Before, the payment details never shrank, so
          at 100% zoom on a laptop they took the whole panel and the products in the sale were squeezed out of view. */}
      <section ref={cartPanelRef} aria-labelledby='pos-current-sale' data-testid='pos-cart-panel'
        style={{ width: isMobile ? 'auto' : '32%', minWidth: isMobile ? undefined : 300, maxWidth: isMobile ? undefined : 420, flexShrink: 0, minHeight: 0, background: 'white', borderLeft: isMobile ? 'none' : `1px solid ${border}`, borderTop: isMobile ? `1px solid ${border}` : 'none', display: 'flex', flexDirection: 'column', ...(isMobile ? {} : { height: '100%' }) }}>
        {/* Heading, customer, recipient */}
        <div style={{ padding: '12px 14px', borderBottom: `1px solid ${border}`, display: 'flex', flexDirection: 'column', gap: 8, flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <h2 id='pos-current-sale' style={{ margin: 0, fontSize: 16, fontWeight: 800, color: navy, display: 'flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>
              <span aria-hidden='true' style={{ width: 30, height: 30, borderRadius: theme.radius.md, background: tealMist, color: tealDeep, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><ShoppingCart size={17} /></span>
              <span ref={cartHeadingRef} tabIndex={-1} style={{ outline: 'none' }}>Current Sale</span>
              {cart.length > 0 && (
                <span style={{ position: 'relative', fontSize: 11, fontWeight: 800, color: tealDeep, background: tealMist, borderRadius: theme.radius.full, padding: '2px 8px', flexShrink: 0 }}>
                  {cartUnits}<span style={theme.visuallyHidden}>{cartUnits === 1 ? ' unit' : ' units'} in this sale</span>
                </span>
              )}
            </h2>
            <div style={{ flex: '1 1 150px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, minWidth: 0 }}>
              <input list='pos-clients' value={client} onChange={e => setClient(e.target.value)} placeholder='Walk-in' aria-label='Customer for this sale'
                style={{ flex: '1 1 140px', width: 140, minWidth: 0, padding: '8px 12px', borderRadius: theme.radius.full, border: `1px solid ${border}`, fontSize: 12.5, outline: 'none', boxSizing: 'border-box', background: bg, color: navy }} />
              <datalist id='pos-clients'>
                {clients.map(c => <option key={c.id} value={c.full_name} />)}
              </datalist>
              <button type='button' onClick={() => setShowAddCustomer(true)} aria-label='New customer for this sale' title='New customer for this sale'
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 36, height: 36, flexShrink: 0, borderRadius: theme.radius.full, border: `1px solid ${border}`, background: 'white', color: tealDeep, cursor: 'pointer' }}>
                <UserPlus size={16} aria-hidden='true' />
              </button>
            </div>
          </div>
          {/* Who collected the products, when it is not the account holder (optional; recorded with the sale). The
              fields live in a dialog, so the till keeps its room for the products and payment. */}
          {hasRecipient(recipient) ? (
            <div role='status' data-testid='pos-recipient-summary' style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '5px 6px 5px 10px', borderRadius: theme.radius.md, background: tealMist, color: tealDeep, fontSize: 12, fontWeight: 700, minWidth: 0 }}>
              <UserCheck size={14} aria-hidden='true' style={{ flexShrink: 0 }} />
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{recipientSummary(recipient)}</span>
              <button type='button' onClick={() => setShowRecipient(true)} aria-label='Edit recipient details'
                style={{ marginLeft: 'auto', flexShrink: 0, minHeight: 28, padding: '2px 8px', background: 'white', border: `1px solid ${tealDeep}`, borderRadius: theme.radius.sm, color: tealDeep, fontWeight: 800, fontSize: 11.5, cursor: 'pointer' }}>
                Edit
              </button>
            </div>
          ) : (
            <button type='button' onClick={() => setShowRecipient(true)} data-testid='pos-add-recipient'
              style={{ alignSelf: 'flex-start', display: 'flex', alignItems: 'center', gap: 5, minHeight: 30, padding: '4px 10px', borderRadius: theme.radius.md, border: `1px dashed ${border}`, background: 'white', color: tealDeep, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
              <Plus size={13} aria-hidden='true' /> Add Recipient Details (Optional)
            </button>
          )}
        </div>

        <UnpaidTests businessId={brand?.id} businessType={brand?.business_type} customerId={creditCustomer?.id} cart={cart}
          onAdd={lines => setCart(c => [...c, ...lines.filter(l => !c.some(x => x.id === l.id))])} />

        <div role='group' aria-label='Price for this sale' style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 14px', borderBottom: `1px solid ${border}`, flexShrink: 0, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: gray600 }}>Price</span>
          <div style={{ display: 'inline-flex', border: `1px solid ${border}`, borderRadius: theme.radius.full, overflow: 'hidden' }}>
            {['retail', 'wholesale'].map(mode => {
              const on = priceMode === mode
              const off = mode === 'wholesale' && !hasWholesale
              return (
                <button key={mode} type='button' onClick={() => changePriceMode(mode)} aria-pressed={on} disabled={off} aria-describedby={off ? 'pos-price-mode-hint' : undefined}
                  style={{ minHeight: 32, padding: '5px 14px', border: 'none', background: on ? tealDeep : off ? gray100 : 'white', color: on ? 'white' : off ? gray500 : gray600, fontWeight: 700, fontSize: 12, cursor: off ? 'not-allowed' : 'pointer' }}>
                  {TIER_LABELS[mode]}
                </button>
              )
            })}
          </div>
          <span id='pos-price-mode-hint' style={{ fontSize: 11, color: gray500 }}>
            {hasWholesale ? 'Products with one price always sell at it.' : noWholesaleKnown ? 'Add wholesale prices in Inventory to use this.' : ''}
          </span>
        </div>

        {showRestored && (
          <div role='status' style={{ padding: '6px 14px', background: tealMist, color: tealDeep, fontSize: 12, fontWeight: 600, lineHeight: 1.45, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexShrink: 0 }}>
            <span>Picked up where you left off: this sale was kept on this device{restoredAt ? ' (' + new Date(restoredAt).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) + ')' : ''}.</span>
            <button onClick={() => setRestoreSeen(true)} aria-label='Dismiss restored sale notice' style={{ background: 'none', border: 'none', color: tealDeep, fontWeight: 800, fontSize: 12, cursor: 'pointer', textDecoration: 'underline', flexShrink: 0, minHeight: 28 }}>OK</button>
          </div>
        )}

        {resumedSale && (
          <div role='status' style={{ padding: '6px 14px', background: warningBg, color: warning, fontSize: 12, fontWeight: 600, lineHeight: 1.45, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexShrink: 0 }}>
            <span>Editing held sale {resumedSale.txn_no}. Add or remove products, then <strong>Hold</strong> to save it or charge to complete it. It is not a sale until charged.</span>
            <button onClick={newSale} style={{ background: 'none', border: 'none', color: warning, fontWeight: 800, fontSize: 12, cursor: 'pointer', textDecoration: 'underline', flexShrink: 0, minHeight: 28 }}>Close</button>
          </div>
        )}

        {/* The products in the sale: their own scroll area, so every line can be reached and checked before charging. */}
        <div data-testid='pos-cart-list'
          style={{ overflowY: 'auto', padding: '8px 12px', ...(isMobile ? { flex: '0 0 auto', maxHeight: 360 } : { flex: '1 1 0', minHeight: CART_LIST_MIN_HEIGHT }) }}>
          {cart.length === 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', minHeight: 120 }}>
              <Empty icon={<Package size={44} strokeWidth={1.75} />} message="Your cart is empty" />
            </div>
          ) : (
            <ul aria-label='Products in this sale' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
              {cart.map(item => {
                // The catalog price this line was added at (its retail or wholesale
                // price) — the baseline shown next to a one-off override
                // (item.price !== catalogPrice).
                const lineProduct = productById.get(item.id)
                const catalogPrice = catalogPriceOf(item, lineProduct)
                const tier = item.price_tier || 'retail'
                const canSwitchTier = lineHasBothPrices(item, lineProduct)
                const key = lineKey(item)
                const productLines = cart.filter(c => c.id === item.id)
                const unitChoices = freeUnits(cart, item.id, productUnits.unitsOf(item.id), lineProduct || item, item)
                const canAddUnit = !!lineProduct && productLines.at(-1) === item && !!nextUnitLine(cart, lineProduct, productUnits.unitsOf(item.id), priceMode)
                // What the line's controls are called: with its unit when the product is on more than one line.
                const called = productLines.length > 1 && item.unit ? item.name + ', ' + item.unit.label : item.name
                const partsStep = takesParts(item.unit)
                const shownPrice = lineUnitPrice(item)
                const shownQty = lineQty(item)
                const stale = staleUnits.includes(item)
                const short = shortById.get(item.id)
                return (
                  <li key={item.id + '#' + productLines.indexOf(item)} className="pos-cart-item" style={{ position: 'relative', padding: '9px 10px', borderRadius: theme.radius.md, border: `1px solid ${short ? danger : gray100}` }}>
                    {/* Name and line total */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <div style={{ minWidth: 0, fontSize: 13, fontWeight: 700, color: navy, lineHeight: 1.3, overflowWrap: 'anywhere' }}>{item.name}</div>
                      <div data-testid='pos-line-total' style={{ fontWeight: 800, fontSize: 13, color: navy, flexShrink: 0, whiteSpace: 'nowrap' }}>
                        <span style={theme.visuallyHidden}>Line total </span>{fmt(lineTotal(item))}
                      </div>
                    </div>
                    {canSwitchTier ? (
                      <div role='group' aria-label={'Price for ' + called} style={{ display: 'inline-flex', gap: 4, marginTop: 4 }}>
                        {['retail', 'wholesale'].map(t => (
                          <button key={t} type='button' onClick={() => setLineTier(key, t)} aria-pressed={tier === t}
                            aria-label={TIER_LABELS[t] + ' price for ' + called + ': ' + fmt(linePriceFor(item, t, lineProduct))}
                            style={{ minHeight: 28, padding: '3px 9px', borderRadius: theme.radius.full, border: `1px solid ${tier === t ? tealDeep : border}`, background: tier === t ? tealMist : 'white', color: tier === t ? tealDeep : gray500, fontSize: 10.5, fontWeight: 700, cursor: 'pointer' }}>
                            {TIER_LABELS[t]}
                          </button>
                        ))}
                      </div>
                    ) : tier === 'wholesale' && (
                      <div style={{ fontSize: 10.5, fontWeight: 700, color: tealDeep, marginTop: 2 }}>Wholesale</div>
                    )}
                    {showCost && (() => {
                      const c = lineCost(item)
                      const profit = c == null ? null : (item.price - c) * item.qty
                      return (
                        <div style={{ fontSize: 11, fontWeight: 600, color: gray500, marginTop: 2 }} data-testid='pos-line-cost'>
                          {c == null ? 'No cost set' : <>Cost {fmt(c * (item.unit?.factor || 1))} each · <span style={{ color: profit < 0 ? danger : success, fontWeight: 800 }}>{profit < 0 ? 'loss ' + fmt(-profit) : 'profit ' + fmt(profit)}</span></>}
                        </div>
                      )
                    })()}
                    {stale && (
                      <div role='alert' style={{ fontSize: 11.5, fontWeight: 700, color: danger, marginTop: 4 }}>
                        The packaging of this product has changed. Remove it and add it again.
                      </div>
                    )}
                    {(item.unit || unitChoices.length > 0) && !stale && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                        {unitChoices.length > 1 || !item.unit ? (
                          <select value={item.unit?.id || ''} onChange={e => setLineUnit(key, e.target.value)} aria-label={'Unit for ' + called}
                            style={{ minHeight: 32, padding: '4px 8px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, fontSize: 12, fontWeight: 700, color: navy, background: 'white', maxWidth: '100%' }}>
                            {!item.unit && <option value='' disabled>Choose a unit</option>}
                            {unitChoices.map(u => <option key={u.id} value={u.id}>{u.label}</option>)}
                          </select>
                        ) : <span style={{ fontSize: 12, fontWeight: 700, color: navy }}>{item.unit.label}</span>}
                        {item.unit?.pack && <span style={{ fontSize: 11, color: gray500 }}>{item.unit.pack}</span>}
                        {canAddUnit && (
                          <button type='button' onClick={() => addOtherUnit(item)} aria-label={'Add another unit of ' + item.name}
                            style={{ marginLeft: 'auto', minHeight: 32, padding: '4px 8px', borderRadius: theme.radius.sm, border: `1px dashed ${border}`, background: 'white', color: tealDeep, fontSize: 11.5, fontWeight: 700, cursor: 'pointer' }}>
                            Add another unit
                          </button>
                        )}
                      </div>
                    )}
                    {short && (
                      <div role='alert' data-testid='pos-line-stock' style={{ fontSize: 11.5, fontWeight: 700, color: danger, marginTop: 4 }}>
                        {short.available > 0 ? `Only ${short.available} in stock` : 'Out of stock'}: reduce the quantity to sell.
                      </div>
                    )}
                    {/* Unit price, then the quantity and remove controls */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                      {perms?.canEditPrice ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <input type='number' min='0' step='any' value={shownPrice} onChange={e => setPrice(key, e.target.value)}
                            aria-label={'Unit price for ' + called}
                            style={{ width: 84, padding: '5px 6px', borderRadius: theme.radius.sm, border: `1px solid ${shownPrice !== catalogPrice ? tealDeep : border}`, fontSize: 11.5, fontWeight: 700, outline: 'none', color: navy, background: shownPrice !== catalogPrice ? tealMist : 'white', textAlign: 'right', boxSizing: 'border-box' }} />
                          {shownPrice !== catalogPrice && <span style={{ fontSize: 10.5, color: gray400, whiteSpace: 'nowrap' }}>was {fmt(catalogPrice)}</span>}
                        </div>
                      ) : (
                        <div style={{ fontSize: 12, color: gray500, whiteSpace: 'nowrap' }}>{fmt(shownPrice)} {item.unit ? 'per ' + item.unit.label : 'each'}</div>
                      )}
                      <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4 }}>
                        <div style={{ display: 'flex', alignItems: 'center', border: `1px solid ${border}`, borderRadius: theme.radius.md, overflow: 'hidden' }}>
                          <button type='button' onClick={() => setQty(key, tidyQty(shownQty - 1))} aria-label={'Decrease quantity of ' + called} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 32, height: 32, background: 'white', border: 'none', cursor: 'pointer', color: gray600 }}><Minus size={13} aria-hidden='true' /></button>
                          {partsStep
                            ? <PartQuantity value={shownQty} unit={item.unit} onCommit={n => setQty(key, n)} onProblem={m => showToast(m, { type: 'warning' })} aria-label={'Quantity of ' + called} style={{ ...qtyBox, width: 58 }} />
                            : <input type='number' inputMode='numeric' min='1' value={shownQty} onChange={e => setQty(key, e.target.value)} aria-label={'Quantity of ' + called} style={qtyBox} />}
                          <button type='button' onClick={() => setQty(key, tidyQty(shownQty + 1))} aria-label={'Increase quantity of ' + called} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 32, height: 32, background: 'white', border: 'none', cursor: 'pointer', color: tealDeep }}><Plus size={13} aria-hidden='true' /></button>
                        </div>
                        <button type='button' onClick={() => rmv(key)} aria-label={'Remove ' + called + ' from the sale'} title='Remove from the sale'
                          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 32, height: 32, color: gray500, background: 'none', border: 'none', borderRadius: theme.radius.sm, cursor: 'pointer' }}><Trash2 size={15} aria-hidden='true' /></button>
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        {/* Payment details: discount, summary, method and what was received. Scrolls inside its own area on a short
            screen so it can never push the products above out of view. */}
        <div data-testid='pos-checkout'
          style={{ borderTop: `1px solid ${border}`, padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto', minHeight: 0, ...(isMobile ? { flex: '0 0 auto' } : { flex: '0 1 auto' }) }}>
          {/* Discount */}
          <div style={{ display: 'flex', gap: 6 }}>
            <div role='group' aria-label='Discount type' style={{ display: 'flex', borderRadius: theme.radius.md, border: `1px solid ${border}`, overflow: 'hidden' }}>
              <button type='button' onClick={() => setDiscPct(false)} aria-pressed={!discPct} aria-label='Discount in naira' style={{ padding: '0 11px', border: 'none', cursor: 'pointer', fontWeight: 800, fontSize: 12, background: !discPct ? tealDeep : 'white', color: !discPct ? 'white' : gray500 }}>₦</button>
              <button type='button' onClick={() => setDiscPct(true)} aria-pressed={discPct} aria-label='Discount in percent' style={{ padding: '0 11px', border: 'none', cursor: 'pointer', fontWeight: 800, fontSize: 12, background: discPct ? tealDeep : 'white', color: discPct ? 'white' : gray500 }}>%</button>
            </div>
            <input value={disc} onChange={e => setDisc(e.target.value)} placeholder='Discount' aria-label={discPct ? 'Discount (percent)' : 'Discount (naira)'} inputMode='decimal'
              style={{ flex: 1, minWidth: 0, padding: '8px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 12.5, outline: 'none', background: bg, color: navy, boxSizing: 'border-box' }} />
          </div>

          {/* Summary (the total itself is in the pinned bar below) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, color: gray600 }}><span>Subtotal</span><span>{fmt(sub)}</span></div>
            {discAmt > 0 && <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, color: danger }}><span>Discount applied</span><span>{fmt(discAmt)} off</span></div>}
            {costSummary && cart.length > 0 && (
              <div role='status' data-testid='pos-sale-cost' style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 12, color: gray600, padding: '5px 8px', marginTop: 3, borderRadius: theme.radius.sm, background: bg }}>
                {costSummary.profit == null ? <span>No cost set for these products</span> : (
                  <>
                    <span>Est. profit{costSummary.missing ? ' (' + costSummary.missing + ' without cost)' : ''}</span>
                    <span style={{ fontWeight: 800, color: costSummary.profit < 0 ? danger : success }}>
                      {fmt(costSummary.profit)}{costSummary.markupPct != null ? ' · ' + formatPct(costSummary.markupPct) + ' markup' : ''}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Payment method chips */}
          <PaymentMethodPicker main={methodChips.main} more={methodChips.more} value={method} onChange={setMethod}
            onManage={role === 'Owner' ? () => navigate('/dashboard/settings#pos-settings')
              : perms?.canManagePaymentMethods ? () => navigate('/dashboard/pos/payment-methods') : undefined} />

          {/* Method-specific inputs */}
          {tenders.includes(method) && (
            <div>
              <label htmlFor='pos-amount-received' style={{ display: 'block', fontSize: 11.5, fontWeight: 700, color: gray600, marginBottom: 4 }}>Amount received</label>
              <input id='pos-amount-received' type='number' inputMode='decimal' min='0' value={cash} onChange={e => setCash(e.target.value)}
                placeholder={'Full amount: ' + fmt(total)} aria-describedby='pos-amount-received-note'
                style={{ width: '100%', padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${payPlan.problems.length && cash !== '' ? danger : border}`, fontSize: 12.5, outline: 'none', boxSizing: 'border-box', background: bg, color: navy }} />
              <div id='pos-amount-received-note' aria-live='polite' style={{ fontSize: 11.5, fontWeight: 700, marginTop: cash === '' ? 0 : 5 }}>
                {cash === '' ? null
                  : payPlan.problems.length ? <span role='alert' style={{ color: danger }}>{payPlan.problems[0]}</span>
                  : payPlan.balance > 0 ? <span style={{ color: danger }}>Balance outstanding: {fmt(payPlan.balance)}</span>
                  : payPlan.change > 0 ? <span style={{ color: theme.success }}>Change: {fmt(payPlan.change)}</span>
                  : <span style={{ color: theme.success }}>Paid in full</span>}
              </div>
            </div>
          )}
          {method === 'Split' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <SplitAmounts tenders={tenders} amounts={splitAmounts} onChange={setSplitAmounts} />
              <div aria-live='polite' style={{ fontSize: 11.5, fontWeight: 700, color: payPlan.problems.length || payPlan.balance > 0 ? danger : theme.success, textAlign: 'right' }}>
                {payPlan.problems.length ? payPlan.problems[0] : payPlan.balance > 0 ? 'Balance outstanding: ' + fmt(payPlan.balance) : 'Balanced'}
              </div>
            </div>
          )}
          {method === 'Credit' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <input type='number' aria-label='Amount paid now' value={creditAmountPaid} onChange={e => setCreditAmountPaid(e.target.value)} placeholder='Amount paid now (₦)'
                style={{ width: '100%', padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 12.5, outline: 'none', boxSizing: 'border-box', background: bg, color: navy }} />
              {creditAmountPaid !== '' && <div aria-live='polite' style={{ fontSize: 11.5, fontWeight: 700, color: danger }}>{payPlan.problems.length ? <span role='alert'>{payPlan.problems[0]}</span> : 'Balance owed: ' + fmt(payPlan.balance)}</div>}
              {parseFloat(creditAmountPaid) > 0 && (
                <div role='radiogroup' aria-label='Deposit paid by' style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                  {tenders.map(m => (
                    <button key={m} type='button' role='radio' aria-checked={creditMethod === m} onClick={() => setCreditMethod(m)}
                      style={{ flex: '1 1 70px', minWidth: 0, padding: '7px 4px', overflowWrap: 'anywhere', borderRadius: theme.radius.md, fontSize: 11.5, fontWeight: 700, cursor: 'pointer', border: `1px solid ${creditMethod === m ? tealDeep : border}`, background: creditMethod === m ? tealMist : 'white', color: creditMethod === m ? tealDeep : gray600 }}>
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Anything left owing (Credit, or a part payment by any method) is the customer's debt: name them (an existing
              customer, or a new one with a name and, optionally, a phone number). */}
          {payPlan.isCredit && cart.length > 0 && (
            <div data-testid='pos-credit-customer' style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '10px', borderRadius: theme.radius.md, border: `1px solid ${creditCustomer ? border : warning}`, background: creditCustomer ? 'white' : warningBg }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: navy }}>
                {fmt(payPlan.balance)} owed{method !== 'Credit' ? ' after this part payment' : ''}. {creditCustomer ? 'Recorded against ' + creditCustomer.full_name + '.' : 'Who is it owed by?'}
              </div>
              <CustomerPicker clients={clients} loading={clientsQuery.isLoading} error={clientsQuery.isError} onRetry={() => clientsQuery.refetch()}
                selected={creditCustomer} onSelect={pickCustomer} onCreate={addCustomer} />
            </div>
          )}

          {stockProblems.length > 0 && (
            <div role='alert' data-testid='pos-stock-banner' style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '10px 12px', borderRadius: theme.radius.md, background: dangerBg, border: `1px solid ${danger}`, fontSize: 12.5, color: navy }}>
              <span style={{ flex: '1 1 200px' }}>{cartStockMessage(stockProblems)}</span>
              <button type='button' onClick={fitCartToStock} style={{ padding: '6px 12px', borderRadius: theme.radius.sm, border: 'none', background: danger, color: 'white', fontWeight: 700, fontSize: 12, cursor: 'pointer', minHeight: 32 }}>
                Set to available stock
              </button>
            </div>
          )}
        </div>

        {/* Total, Hold and Charge: always on screen at the foot of the panel (sticky on a phone). */}
        <div data-testid='pos-checkout-actions'
          style={{ flexShrink: 0, borderTop: `1px solid ${border}`, padding: '10px 14px 12px', background: 'white', display: 'flex', flexDirection: 'column', gap: 8, boxShadow: '0 -6px 14px rgba(15, 23, 42, 0.05)', ...(isMobile ? { position: 'sticky', bottom: 0, zIndex: 5 } : {}) }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
            <span style={{ fontSize: 14, fontWeight: 800, color: navy }}>Total</span>
            <span data-testid='pos-total' style={{ fontSize: 21, fontWeight: 900, color: navy }}>{fmt(total)}</span>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type='button' onClick={() => setShowHoldModal(true)} disabled={!cart.length} className="pos-hold"
              style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '12px 16px', borderRadius: theme.radius.md, fontWeight: 700, fontSize: 13, opacity: cart.length ? 1 : 0.5, flexShrink: 0 }}>
              <Pause size={14} aria-hidden='true' /> Hold
            </button>
            {/* Every method goes through charge(): paymentPlan.js decides what is paid and what is owed, so a credit
                sale can never be stored as paid in full. */}
            <button type='button' onClick={charge} disabled={!cart.length || charging || creditBlocked} className="pos-charge"
              style={{ flex: 1, minWidth: 0, padding: '12px 6px', borderRadius: theme.radius.md, border: 'none', fontWeight: 800, fontSize: 14, opacity: charging || creditBlocked ? 0.6 : 1, cursor: charging || creditBlocked ? 'not-allowed' : 'pointer' }}>
              {charging ? 'Processing...' : chargeLabel}
            </button>
          </div>
        </div>
      </section>

      {/* Add a customer without leaving the sale: saved to the Client List and selected for this sale. */}
      <Modal show={showAddCustomer} onClose={() => setShowAddCustomer(false)} title='Add customer'>
        {showAddCustomer && (
          <NewCustomerForm compact={false} title={null}
            initialName={client && client !== 'Walk-in' && !creditCustomerFor(pickedClient, client, clients) ? client : ''}
            onCreate={addCustomer} onCancel={() => setShowAddCustomer(false)}
            onCreated={(c) => { pickCustomer(c); setShowAddCustomer(false); showToast(c.full_name + ' added to your clients and selected for this sale.', { type: 'success' }) }} />
        )}
      </Modal>

      {/* Recipient details: who collects the products (optional). */}
      <RecipientDetailsModal show={showRecipient} value={recipient} customerName={creditCustomer?.full_name || client}
        onClose={() => setShowRecipient(false)}
        onSave={(details) => {
          setRecipient(details)
          setShowRecipient(false)
          const added = hasRecipient(details)
          console.info('[pos] recipient details', added ? 'saved' : 'removed', added ? { name: !!details.name.trim(), note: !!details.note.trim(), signature: !!details.signature } : {})
          showToast(added ? 'Recipient details added to this sale.' : 'Recipient details removed from this sale.', { type: 'success' })
        }} />

      {/* Hold modal */}
      <Modal show={showHoldModal} onClose={() => { if (!holding) setShowHoldModal(false) }} title={resumedSale ? 'Save held sale' : 'Hold sale'}
        footer={<><GhostBtn onClick={() => setShowHoldModal(false)} disabled={holding} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn>
          <GhostBtn onClick={() => holdSale(true)} disabled={holding} aria-busy={holding || undefined} style={{ flex: 1, padding: '12px', opacity: holding ? 0.6 : 1 }}>Hold &amp; show invoice</GhostBtn>
          <TealBtn onClick={() => holdSale()} disabled={holding} aria-busy={holding || undefined} style={{ flex: 1, padding: '12px', opacity: holding ? 0.6 : 1 }}>{holding ? 'Saving…' : resumedSale ? 'Save changes' : 'Hold sale'}</TealBtn></>}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ padding: '12px', borderRadius: theme.radius.md, background: bg, fontSize: '13px', color: gray600 }}>
            Cart total: <strong>{fmt(total)}</strong> · {cart.length} item(s) for <strong>{client || 'Walk-in'}</strong>
          </div>
          <Inp label='Note (optional)' value={holdNote} onChange={setHoldNote} placeholder='e.g. Customer coming back in 30 minutes' />
          {hasRecipient(recipient) && (
            <div role='note' style={{ padding: '10px 12px', borderRadius: theme.radius.md, background: warningBg, color: warning, fontSize: '12.5px', fontWeight: 600, lineHeight: 1.5 }}>
              The recipient details are not kept with a held sale: they are recorded when the products are collected and the sale is charged. Add them again then.
            </div>
          )}
          <div style={{ fontSize: '12px', color: gray500 }}>An invoice shows the customer what is due. It is not a receipt: the sale is recorded, with its payment, only when it is charged.</div>
        </div>
      </Modal>

      {/* Out-of-stock sheet — read-only list of products hidden from the grid */}
      <Modal show={showOutOfStock} onClose={() => setShowOutOfStock(false)} title={'Out of stock (' + outOfStock.length + ')'} sheet={isMobile}
        footer={<GhostBtn onClick={() => setShowOutOfStock(false)} style={{ flex: 1 }}>Close</GhostBtn>}>
        <div style={{ fontSize: '12.5px', color: gray500, marginBottom: '12px' }}>
          These products were hidden from the counter. Restock them from Inventory.
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {outOfStock.length === 0 ? (
            <Empty icon={<PackageX size={40} strokeWidth={1.5} />} message="No out-of-stock products" />
          ) : outOfStock.map(p => (
            <div key={p.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', padding: '12px 14px', borderRadius: theme.radius.md, border: `1px solid ${gray100}`, background: 'white' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: '13px', fontWeight: 700, color: navy, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</div>
                <div style={{ fontSize: '11.5px', color: gray400, marginTop: 2 }}>{p.cat || p.category || 'Product'}{' · reorder at ' + reorderLevelOf(p)} · <span style={{ color: navy, fontWeight: 700 }}>Selling price {priceSummary(p)}</span></div>
              </div>
              <Pill label='Out of stock' type='red' />
            </div>
          ))}
        </div>
      </Modal>

      {receiptPreview}
      <Toast msg={toastMsg} type={toastType} actionLabel={toastActionLabel} onAction={toastOnAction} />
    </div>
  )
}


