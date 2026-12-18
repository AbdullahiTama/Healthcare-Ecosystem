// The Online Store: the business's commerce centre. One page, seven sections (?section=): Overview, Products, Orders,
// Payments, Storefront, Activity and Settings. Each section is its own component under ./sections; this page decides who
// sees which section, loads what several sections share (the seller application and the store's listings), and keeps
// the open order in the URL so a notification link (/dashboard/ecommerce/orders/:orderId) still opens it.
//
// Who sees what (the database checks every action again; hiding a section is never the only gate):
//   Products, Storefront          the Owner, or a role with "Add products" (can_add_products)
//   Orders, Payments, Activity    the Owner, or a role with "Manage online orders" (commerce_can_manage_orders)
//   Settings                      everyone with access; only the Owner can apply (submit_ecommerce_application)
//
// `products`/`catalog` are the dashboard's shared catalogue (inventory/hooks/useProductCatalog.js); only the store's own
// listing rows are fetched here, and the two are combined in memory, so stock is never read twice.
import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ShoppingBag, AlertTriangle } from 'lucide-react'
import { createEcommerceRepository, mergeInventoryStatus } from './repositories'
import { createShopVendorRepository } from './shopVendorRepository'
import { createCommercePaymentsRepository } from './repositories/commercePayments'
import { createWalletRepository } from '../wallet/repositories'
import { createWebsiteRepository } from '../website/repositories/websiteRepository'
import { sbFetch, sbUpload } from '../../services/supabase'
import { theme } from '../../styles/theme'
import { Card, TealBtn, useToast, Toast } from '../../components/ui'
import OverviewSection from './sections/OverviewSection'
import ProductsSection from './sections/ProductsSection'
import OrdersSection from './sections/OrdersSection'
import PaymentsSection from './sections/PaymentsSection'
import StorefrontSection from './sections/StorefrontSection'
import ActivitySection from './sections/ActivitySection'
import SettingsSection from './sections/SettingsSection'

const { tealDeep, gray600, gray400, border, warning } = theme

const ecommerceRepository = createEcommerceRepository({ request: sbFetch, upload: sbUpload })
const shopVendorRepository = createShopVendorRepository({ request: sbFetch })
const paymentsRepository = createCommercePaymentsRepository({ request: sbFetch })
const walletRepository = createWalletRepository({ request: sbFetch })
const websiteRepository = createWebsiteRepository()
// One empty catalogue, so the rows memo below does not recompute on every render before the inventory loads.
const NO_PRODUCTS = []

// [key, label, who may open it]
export const SECTIONS = [
  ['overview', 'Overview', () => true],
  ['products', 'Products', (a) => a.canPublish],
  ['orders', 'Orders', (a) => a.canOrders],
  ['payments', 'Payments', (a) => a.canOrders],
  ['storefront', 'Storefront', (a) => a.canPublish],
  ['activity', 'Activity', (a) => a.canOrders],
  ['settings', 'Settings', () => true],
]
// What a person may do here, from their role. The same switches the database reads.
export function commerceAccess(role, perms) {
  const isOwner = role === 'Owner'
  return {
    isOwner,
    canPublish: isOwner || !!perms?.canAddProducts,
    canOrders: isOwner || !!perms?.canManageCommerceOrders,
    canManageWebsite: isOwner || !!perms?.canManageWebsite,
  }
}

export default function Ecommerce({ brand, role, perms, products, catalog }) {
  const access = commerceAccess(role, perms)
  const { isOwner, canPublish, canOrders } = access
  const sections = SECTIONS.filter(([, , allowed]) => allowed(access))
  const { orderId: routeOrderId } = useParams()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const asked = routeOrderId ? 'orders' : params.get('section')
  const section = sections.some(([k]) => k === asked) ? asked : 'overview'
  const openOrderId = canOrders ? (routeOrderId || params.get('order') || null) : null
  // a filter handed over from another section (e.g. Overview's "To fulfil"), for that section only; the key remounts it
  const [handoff, setHandoff] = useState({ key: 0, section: '', filter: {} })

  const [app, setApp] = useState(null)
  const [appLoading, setAppLoading] = useState(true)
  const [appError, setAppError] = useState('')
  const [listings, setListings] = useState([])
  const [fallbackProducts, setFallbackProducts] = useState(null) // only when rendered without the shared catalogue
  const sharedCatalog = Array.isArray(products) && !!catalog
  const catalogProducts = sharedCatalog ? products : (fallbackProducts || NO_PRODUCTS)
  const rows = useMemo(() => mergeInventoryStatus(catalogProducts, listings), [catalogProducts, listings])
  const [invLoading, setInvLoading] = useState(true)
  const [invError, setInvError] = useState('')

  const { msg, type, show: showToast } = useToast()
  const approved = app?.status === 'Approved'
  // Owners always see cost and edit stock; staff by their role's switches (as in Inventory)
  const effectivePerms = useMemo(() => ({
    ...perms,
    canEditStock: isOwner || !!perms?.canEditStock,
    canViewCostPrice: isOwner || !!perms?.canViewCostPrice,
  }), [perms, isOwner])

  useEffect(() => { if (brand?.id && (canPublish || canOrders)) { loadApp(); loadInventory() } }, [brand?.id, canPublish, canOrders])

  async function loadApp() {
    setAppLoading(true); setAppError('')
    try {
      setApp(await ecommerceRepository.getApplication(brand.id))
    } catch (e) {
      console.error('[commerce] application load failed:', e)
      setAppError('Could not load application status')
    }
    setAppLoading(false)
  }

  async function loadInventory() {
    setInvLoading(true); setInvError('')
    try {
      if (sharedCatalog) {
        setListings((await ecommerceRepository.getListings(brand.id)) || [])
      } else {
        const r = await ecommerceRepository.getInventoryWithStatus(brand.id)
        setFallbackProducts((r || []).map((x) => x.product))
        setListings((r || []).map((x) => x.ecommerce).filter(Boolean))
      }
    } catch (e) {
      console.error('[commerce] inventory load failed:', e)
      setInvError('Could not load inventory')
    }
    setInvLoading(false)
  }
  // after a product or listing change: the shared catalogue (stock, new products) and the listings
  function refreshProducts() {
    if (sharedCatalog) catalog.reload?.()
    loadInventory()
  }

  function setSection(key, extra = {}) {
    setParams(() => {
      const n = new URLSearchParams()
      n.set('section', key)
      Object.entries(extra).forEach(([k, v]) => { if (v) n.set(k, v) })
      return n
    }, { replace: false })
  }
  function goTo(key, filter = {}) {
    if (Object.keys(filter).length) setHandoff((h) => ({ key: h.key + 1, section: key, filter }))
    else setHandoff((h) => ({ ...h, section: '', filter: {} }))
    if (routeOrderId) navigate(`/dashboard/ecommerce?section=${key}`)
    else setSection(key)
  }
  function openOrder(id) {
    if (routeOrderId) navigate(`/dashboard/ecommerce?section=orders&order=${encodeURIComponent(id)}`)
    else setSection('orders', { order: id })
  }
  function closeOrder() {
    if (routeOrderId) navigate('/dashboard/ecommerce?section=orders', { replace: true })
    else setSection('orders')
  }

  if (!canPublish && !canOrders) return (
    <div style={{ padding: 32, textAlign: 'center', color: gray400 }}>
      <ShoppingBag size={40} style={{ margin: '0 auto 12px', display: 'block' }} aria-hidden />
      <div style={{ fontWeight: 700, color: gray600 }}>Only the business Owner, or a role with "Add products" or "Manage online orders", can run the online store</div>
    </div>
  )

  const filter = handoff.section === section ? handoff.filter : {}
  const needsStore = !approved && !appLoading && !appError && section !== 'settings' && section !== 'orders' && section !== 'payments'

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <Card>
        <p style={{ margin: 0, fontSize: 13, color: gray600 }}>One catalogue for every channel: set up each product once, then sell it on CareFind, your business website, or both. Orders and payments from both arrive here.</p>
        <div role='tablist' aria-label='Online Store sections' style={{ display: 'flex', gap: 4, marginTop: 12, overflowX: 'auto', borderBottom: `1px solid ${border}` }}>
          {sections.map(([k, label]) => (
            <button key={k} role='tab' id={`commerce-tab-${k}`} aria-selected={section === k} aria-controls={`commerce-panel-${k}`} type='button' onClick={() => goTo(k)}
              style={{ flex: 'none', minHeight: 44, padding: '10px 14px', border: 0, background: 'none', cursor: 'pointer', fontWeight: section === k ? 700 : 500, color: section === k ? tealDeep : gray600, borderBottom: `2px solid ${section === k ? tealDeep : 'transparent'}` }}>
              {label}
            </button>
          ))}
        </div>
      </Card>

      {needsStore && (
        <Card style={{ background: warning + '10', border: `1px solid ${warning}40` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: warning, fontWeight: 800, fontSize: 13 }}><AlertTriangle size={16} aria-hidden /> You need an online store first.</div>
          <div style={{ fontSize: 12, color: gray600, marginTop: 4 }}>You need an online store before you can set up products. Review and accept the Terms and Conditions, then apply.</div>
          <TealBtn type='button' onClick={() => goTo('settings')} style={{ marginTop: 8, padding: '8px 14px', fontSize: 12 }}>{isOwner ? 'Apply for E-commerce' : 'See the application'}</TealBtn>
        </Card>
      )}

      <div role='tabpanel' id={`commerce-panel-${section}`} aria-labelledby={`commerce-tab-${section}`}>
        {section === 'overview' && (
          <OverviewSection brand={brand} approved={approved} listings={rows} canOrders={canOrders} canPublish={canPublish}
            ordersRepo={shopVendorRepository} onGoTo={goTo} onOpenOrder={openOrder} />
        )}
        {section === 'products' && (
          <ProductsSection key={handoff.key} brand={brand} rows={rows} products={catalogProducts}
            loading={invLoading || catalog?.status === 'loading'}
            error={invError || (catalog?.status === 'error' ? (catalog.error || "We couldn't load your products.") : '')}
            onRetry={refreshProducts} onChanged={refreshProducts} approved={approved} perms={effectivePerms} canPublish={canPublish}
            repo={ecommerceRepository} showToast={showToast} initialFilter={filter} />
        )}
        {section === 'orders' && (
          <OrdersSection key={handoff.key} brand={brand} ordersRepo={shopVendorRepository} paymentsRepo={paymentsRepository} showToast={showToast}
            openOrderId={openOrderId} onOpenOrder={openOrder} onCloseOrder={closeOrder} initialFilter={filter} />
        )}
        {section === 'payments' && (
          <PaymentsSection brand={brand} isOwner={isOwner} paymentsRepo={paymentsRepository} ordersRepo={shopVendorRepository}
            walletRepo={walletRepository} onOpenOrder={openOrder} />
        )}
        {section === 'storefront' && (
          <StorefrontSection brand={brand} approved={approved} listings={rows} canManageWebsite={access.canManageWebsite}
            websiteRepo={websiteRepository} onGoTo={goTo} />
        )}
        {section === 'activity' && <ActivitySection brand={brand} paymentsRepo={paymentsRepository} onOpenOrder={openOrder} />}
        {section === 'settings' && (
          <SettingsSection brand={brand} isOwner={isOwner} app={app} appLoading={appLoading} appError={appError} onRetryApp={loadApp}
            onApplied={async () => { await loadApp(); await loadInventory() }} repo={ecommerceRepository} showToast={showToast} />
        )}
      </div>

      <Toast msg={msg} type={type} />
    </div>
  )
}
