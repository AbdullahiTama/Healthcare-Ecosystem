import { useState, useEffect, useRef, useMemo } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ShoppingBag, Package, Image as ImageIcon, AlertTriangle, CheckCircle, Search, Upload, Trash2, ShieldCheck } from 'lucide-react'
import { createEcommerceRepository, mergeInventoryStatus } from './repositories'
import { createShopVendorRepository } from './shopVendorRepository'
import { sbFetch, sbUpload } from '../../services/supabase'
import { authClient } from '../../lib/authClient'
import { theme } from '../../styles/theme'
import { Card, SectionHead, DataTable, Empty, Pill, Inp, Textarea, Sel, TealBtn, GhostBtn, Loading, useToast, Toast } from '../../components/ui'
import { ORDER_CHANNELS, orderChannel, orderChannelLabel } from './services/orderChannels'
import { resolveEcommerceSegment, SEGMENT_RATES, SEGMENT_LABELS, SEGMENT_COMMISSION_LABELS, SEGMENT_CHECKBOX_LABELS, commissionExample } from '../../lib/ecommerceSegments'
import VendorTrackingPanel from './VendorTrackingPanel'
import QuoteDeliveryForm from './QuoteDeliveryForm'
import PublicationControl from './components/PublicationControl'
import { PUBLICATION_OPTIONS, publicationOf, publicationLabel, publicationBlockers, publicationWarnings, channelsOf, channelLabel, matchesPublicationFilter } from './services/publication'

const { tealDeep, tealMist, navy, gray600, gray500, gray400, border, danger, success, warning, bg } = theme

const ecommerceRepository = createEcommerceRepository({ request: sbFetch, upload: sbUpload })
const shopVendorRepository = createShopVendorRepository({ request: sbFetch })

// `products`/`catalog` are the dashboard's shared catalog
// (inventory/hooks/useProductCatalog.js); only the store's own listing rows are
// fetched here, and the two are combined in memory.
export default function Ecommerce({ brand, role, perms, products, catalog }) {
  const isOwner = role === 'Owner'
  // The seller application stays with the Owner. Publishing products follows "Add products" and running online orders
  // its own switch; the database reads the same switches (can_add_products, commerce_can_manage_orders).
  const canPublish = isOwner || !!perms?.canAddProducts
  const canOrders = isOwner || !!perms?.canManageCommerceOrders
  // /dashboard/ecommerce/orders/:orderId (the link in every shop order notification) opens that order's drawer
  const { orderId: routeOrderId } = useParams()
  const navigate = useNavigate()
  const [app, setApp] = useState(null)
  const [appLoading, setAppLoading] = useState(true)
  const [appError, setAppError] = useState('')
  const [termsAccepted, setTermsAccepted] = useState(false)
  const [sellerInfo, setSellerInfo] = useState({ contactName: '', contactPhone: '', contactEmail: '', businessDescription: '', accountNumber: '' })
  const [submittingApp, setSubmittingApp] = useState(false)
  const [terms, setTerms] = useState(null)
  const [termsLoading, setTermsLoading] = useState(true)
  const [termsError, setTermsError] = useState('')
  const termsRef = useRef(null)

  const [listings, setListings] = useState([])
  const [fallbackProducts, setFallbackProducts] = useState(null) // only when rendered without the shared catalog
  const sharedCatalog = Array.isArray(products) && !!catalog
  const catalogProducts = sharedCatalog ? products : (fallbackProducts || [])
  const inventory = useMemo(() => mergeInventoryStatus(catalogProducts, listings), [catalogProducts, listings])
  const [invLoading, setInvLoading] = useState(true)
  const [invError, setInvError] = useState('')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [channelFilter, setChannelFilter] = useState('all')
  const [publicationHistory, setPublicationHistory] = useState([])
  const [pausingId, setPausingId] = useState('')
  const [selected, setSelected] = useState(null)
  const [ecomForm, setEcomForm] = useState({ description: '', category: '', ecommerce_price: '', prescription_required: false, warnings: '', restrictions: '', is_restricted: false })
  const [images, setImages] = useState([])
  const [savingProduct, setSavingProduct] = useState(false)
  const [uploadingImage, setUploadingImage] = useState(false)
  const [orders, setOrders] = useState([])
  const [ordersLoading, setOrdersLoading] = useState(false)
  const [ordersError, setOrdersError] = useState('')
  const [orderSearch, setOrderSearch] = useState('')
  const [orderStatus, setOrderStatus] = useState('all')
  const [orderChannelFilter, setOrderChannelFilter] = useState('all')
  const [selectedOrder, setSelectedOrder] = useState(null)
  const [orderDetail, setOrderDetail] = useState(null)
  const [orderMsg, setOrderMsg] = useState('')
  // Pay at Pickup is paused (Shop-Flow-Review SD-2); the vendor's saved choice is only shown
  const [allowPayOnDelivery, setAllowPayOnDelivery] = useState(!!brand?.shop_allow_pay_on_delivery)

  const { msg, type, show: showToast } = useToast()

  useEffect(() => { setAllowPayOnDelivery(!!brand?.shop_allow_pay_on_delivery) }, [brand?.shop_allow_pay_on_delivery])

  const segment = resolveEcommerceSegment(brand?.business_type, brand?.ecommerce_segment)
  const segmentLabel = SEGMENT_LABELS[segment] || segment
  const commissionLabel = SEGMENT_COMMISSION_LABELS[segment] || ''
  const commissionRate = SEGMENT_RATES[segment]
  const example = commissionExample(segment)

  useEffect(() => { loadApp(); loadInventory(); loadOrders() }, [brand?.id])
  useEffect(() => { if (app?.status === 'Approved') loadOrders() }, [app?.status])
  useEffect(() => { loadTerms() }, [segment])

  async function loadTerms() {
    setTermsLoading(true); setTermsError('')
    try {
      const t = await ecommerceRepository.getTermsForSegment(segment)
      if (!t) setTermsError('No active Terms for this segment. Contact support.')
      setTerms(t || null)
    } catch (e) {
      setTermsError('Could not load Terms & Conditions')
    }
    setTermsLoading(false)
  }

  // statusFilter is passed when the filter has just changed: the state update has not reached this closure yet
  async function loadOrders(statusFilter = orderStatus, channelFilter = orderChannelFilter) {
    if (!brand?.id) return
    setOrdersLoading(true); setOrdersError('')
    try {
      const rows = await shopVendorRepository.listOrders(brand.id, {
        status: statusFilter !== 'all' ? statusFilter : undefined,
        search: orderSearch || undefined,
        channel: channelFilter !== 'all' ? channelFilter : undefined,
      })
      setOrders(rows || [])
    } catch (e) { setOrdersError('Could not load orders'); setOrders([]) }
    setOrdersLoading(false)
  }
  // Every order action: on success refresh the list and the open order; on failure (the server refuses a change that is not
  // allowed) tell the vendor why instead of failing silently.
  async function runOrderAction(action, successMessage) {
    try {
      await action()
      showToast(successMessage, { type: 'success' })
    } catch (e) {
      showToast(e.message || 'Could not update this order', { type: 'error' })
      return
    }
    loadOrders()
    try {
      const d = await shopVendorRepository.getOrder(orderDetail.id)
      setOrderDetail(d); setSelectedOrder(d)
    } catch { /* the list refresh above still shows the new status */ }
  }
  // Delivery outside the approved cities: the quote is added to the order total, then the customer is asked to pay. Called by the
  // quote form in the order drawer; a refusal is thrown back to the form, which shows the server's reason next to the amount.
  async function handleQuoteDelivery(deliveryKobo) {
    await shopVendorRepository.quoteDelivery(orderDetail.id, deliveryKobo)
    showToast(`Delivery quoted: ₦${(deliveryKobo / 100).toLocaleString()}. The customer has been asked to pay.`, { type: 'success' })
    loadOrders()
    try {
      const d = await shopVendorRepository.getOrder(orderDetail.id)
      if (d) { setOrderDetail(d); setSelectedOrder(d) }
    } catch { /* the list refresh above still shows the new status */ }
  }
  async function openOrder(o) {
    setSelectedOrder(o)
    try {
      const d = await shopVendorRepository.getOrder(o.id)
      if (!d) {
        // not this business's order (or no longer visible): say so instead of leaving the drawer loading
        setSelectedOrder(null); setOrderDetail(null)
        showToast('This order could not be found for your business', { type: 'error' })
        return
      }
      setOrderDetail(d); setSelectedOrder(d)
    } catch (e) {
      setSelectedOrder(null); setOrderDetail(null)
      showToast('Could not load this order. Please try again.', { type: 'error' })
    }
  }
  async function handleSendOrderMessage() {
    const text = orderMsg.trim()
    if (!text) return
    try {
      await shopVendorRepository.sendMessage(orderDetail.id, text)
    } catch (e) {
      showToast(e.message || 'Could not send the message', { type: 'error' })
      return
    }
    setOrderMsg('')
    try { setOrderDetail(await shopVendorRepository.getOrder(orderDetail.id)) } catch { /* the message is sent; it shows on the next open */ }
  }
  function closeOrder() {
    setSelectedOrder(null); setOrderDetail(null)
    if (routeOrderId) navigate('/dashboard/ecommerce', { replace: true })
  }
  useEffect(() => { if (routeOrderId) openOrder({ id: routeOrderId, order_ref: '' }) }, [routeOrderId])

  async function loadApp() {
    setAppLoading(true); setAppError('')
    try {
      const a = await ecommerceRepository.getApplication(brand.id)
      setApp(a)
      if (a?.seller_info) setSellerInfo(prev => ({ ...prev, ...a.seller_info }))
    } catch (e) { setAppError('Could not load application status') }
    setAppLoading(false)
  }

  async function loadInventory() {
    setInvLoading(true); setInvError('')
    try {
      if (sharedCatalog) {
        setListings((await ecommerceRepository.getListings(brand.id)) || [])
      } else {
        const rows = await ecommerceRepository.getInventoryWithStatus(brand.id)
        setFallbackProducts((rows || []).map(r => r.product))
        setListings((rows || []).map(r => r.ecommerce).filter(Boolean))
      }
    } catch (e) {
      console.error('[ecommerce] inventory load failed:', e)
      setInvError('Could not load inventory')
    }
    setInvLoading(false)
  }

  async function handleSubmitApp() {
    if (!termsAccepted) { showToast('You must accept the terms and conditions', { type: 'warning' }); return }
    if (!String(sellerInfo.contactName || '').trim() || !String(sellerInfo.contactPhone || '').trim()) { showToast('Contact name and phone are required', { type: 'warning' }); return }
    if (!String(sellerInfo.accountNumber || '').trim()) { showToast('Account number is required', { type: 'warning' }); return }
    if (!terms) { showToast('The terms have not loaded yet. Try again.', { type: 'warning' }); return }
    setSubmittingApp(true)
    try {
      let applicantUserId = null
      try {
        const { data } = await authClient.auth.getSession()
        applicantUserId = data?.session?.user?.id || null
      } catch {}
      const auditMetadata = {
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
        timestamp: new Date().toISOString(),
        segment,
        terms_version_id: terms.id,
      }
      await ecommerceRepository.submitApplication(brand.id, {
        terms_accepted: true,
        seller_info: sellerInfo,
        segment,
        terms_version_id: terms.id,
        applicant_user_id: applicantUserId,
        audit_metadata: auditMetadata,
        account_number: String(sellerInfo.accountNumber || '').trim(),
      })
      showToast('Application approved. Your Shop setup is now unlocked.', { type: 'success' })
      setTermsAccepted(false)
      await loadApp()
      await loadInventory()
    } catch (e) { showToast(e.message || 'Could not submit application', { type: 'error' }) }
    setSubmittingApp(false)
  }

  function scrollToTerms() {
    termsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  function handleSetupBlocked() {
    showToast('You need an online store before you can set up products. Review and accept the Terms and Conditions, then apply.', { type: 'warning' })
    scrollToTerms()
  }

  function openProduct(row) {
    if (app?.status !== 'Approved') {
      handleSetupBlocked()
      return
    }
    setSelected(row)
    const e = row.ecommerce
    setEcomForm({
      description: e?.description || '',
      category: e?.category || '',
      ecommerce_price: e?.ecommerce_price_kobo != null ? String(e.ecommerce_price_kobo / 100) : (row.product.price != null ? String(row.product.price) : ''),
      prescription_required: !!e?.prescription_required,
      warnings: e?.warnings || '',
      restrictions: e?.restrictions || '',
      is_restricted: !!e?.is_restricted,
    })
    setPublicationHistory([])
    if (e?.id) {
      ecommerceRepository.getImages(e.id).then(setImages).catch(() => setImages([]))
      ecommerceRepository.getPublicationHistory(e.id).then(setPublicationHistory).catch(() => setPublicationHistory([]))
    } else setImages([])
  }

  async function handleSaveProduct() {
    if (!selected) return
    if (app?.status !== 'Approved') { handleSetupBlocked(); return }
    if (!ecomForm.description || ecomForm.description.trim().length < 10) { showToast('Description must be at least 10 characters', { type: 'warning' }); return }
    if (!ecomForm.category) { showToast('Category is required', { type: 'warning' }); return }
    if (ecomForm.is_restricted) { showToast('A restricted product cannot be published. Clear the restricted flag or contact an administrator.', { type: 'warning' }); }
    setSavingProduct(true)
    try {
      const priceKobo = ecomForm.ecommerce_price ? Math.round(parseFloat(ecomForm.ecommerce_price) * 100) : null
      if (priceKobo != null && (isNaN(priceKobo) || priceKobo < 0)) throw new Error('Price must be non-negative')
      await ecommerceRepository.upsertEcommerceProduct(brand.id, selected.product.id, {
        description: ecomForm.description.trim(),
        category: ecomForm.category,
        ecommerce_price_kobo: priceKobo,
        prescription_required: !!ecomForm.prescription_required,
        warnings: ecomForm.warnings?.trim() || null,
        restrictions: ecomForm.restrictions?.trim() || null,
        is_restricted: !!ecomForm.is_restricted,
      })
      showToast('Product information saved', { type: 'success' })
      loadInventory()
      const updated = await ecommerceRepository.getEcommerceProduct(brand.id, selected.product.id)
      if (updated) {
        setSelected(prev => ({ ...prev, ecommerce: updated, status: updated.status }))
      }
    } catch (e) { showToast(e.message || 'Could not save', { type: 'error' }) }
    setSavingProduct(false)
  }

  async function handleImageUpload(e) {
    const file = e.target.files?.[0]
    if (!file || !selected) { if (e?.target) e.target.value = ''; return }
    if (app?.status !== 'Approved') { handleSetupBlocked(); e.target.value = ''; return }
    // Immediate client feedback for common validation before network
    if (file.size === 0) { showToast('Image is empty', { type: 'warning' }); e.target.value = ''; return }
    if (file.size > 5 * 1024 * 1024) { showToast('Image must be ≤ 5MB', { type: 'warning' }); e.target.value = ''; return }
    setUploadingImage(true)
    let ecom = selected.ecommerce
    if (!ecom) {
      try {
        await handleSaveProduct()
        ecom = await ecommerceRepository.getEcommerceProduct(brand.id, selected.product.id)
        if (!ecom) { showToast('Save the product details first. Add a description and a category, then try again.', { type: 'warning' }); e.target.value = ''; setUploadingImage(false); return }
        setSelected(prev => ({ ...prev, ecommerce: ecom }))
      } catch (err) { showToast(err.message || 'Save product before uploading images', { type: 'warning' }); e.target.value = ''; setUploadingImage(false); return }
    }
    try {
      await ecommerceRepository.addImage(ecom.id, file, file.type)
      const imgs = await ecommerceRepository.getImages(ecom.id)
      setImages(imgs || [])
      showToast('Image uploaded', { type: 'success' })
    } catch (err) { showToast(err.message || 'Upload failed', { type: 'error' }) }
    e.target.value = ''
    setUploadingImage(false)
  }

  async function handleDeleteImage(id) {
    try {
      await ecommerceRepository.deleteImage(id)
      setImages(prev => prev.filter(i => i.id !== id))
      if (selected?.ecommerce?.id) {
        try { await ecommerceRepository.updateImagePositionAfterDelete(selected.ecommerce.id) } catch {}
        const imgs = await ecommerceRepository.getImages(selected.ecommerce.id)
        setImages(imgs || [])
      }
      showToast('Image removed', { type: 'success' })
    } catch (e) { showToast(e.message || 'Could not delete image', { type: 'error' }) }
  }

  async function handleReorder(from, to) {
    if (to < 0 || to >= images.length) return
    const newOrder = [...images]
    const [moved] = newOrder.splice(from, 1)
    newOrder.splice(to, 0, moved)
    setImages(newOrder.map((img, idx) => ({ ...img, position: idx })))
    try {
      await ecommerceRepository.reorderImages(selected.ecommerce.id, newOrder.map(i => i.id))
      showToast('Order updated', { type: 'success' })
    } catch (e) { showToast('Could not reorder', { type: 'error' }); loadInventory() }
  }

  // Re-read one listing after a change, so the open panel, its history and the table show what the database now holds.
  // The change itself has already been saved, so a failed re-read is logged, not reported as a failed change.
  async function refreshListing(productId) {
    loadInventory()
    let updated = null
    try {
      updated = await ecommerceRepository.getEcommerceProduct(brand.id, productId)
    } catch (e) {
      console.error('[ecommerce] listing re-read failed:', e)
    }
    if (updated) {
      setSelected(prev => (prev && prev.product.id === productId ? { ...prev, ecommerce: updated, status: updated.status, publication: publicationOf(updated) } : prev))
      ecommerceRepository.getPublicationHistory(updated.id).then(setPublicationHistory).catch(() => {})
    }
    return updated
  }

  // Lifecycle. Activate (completeness checked first) puts the listing on the channels it is published on; Pause hides it
  // on every channel and keeps those choices. Both throw, so the panel can show the reason.
  async function handleActivate() {
    if (!selected) return
    if (!isApproved) { handleSetupBlocked(); return }
    await ecommerceRepository.activate(brand.id, selected.product.id)
    showToast('Product activated. Switch on the channels where customers should find it.', { type: 'success' })
    await refreshListing(selected.product.id)
  }

  async function handlePause(row = selected) {
    if (!row) return
    if (!isApproved) { handleSetupBlocked(); return }
    await ecommerceRepository.setStatus(brand.id, row.product.id, 'Paused')
    showToast('Product paused. It is hidden on every channel until you activate it again.', { type: 'success' })
    await refreshListing(row.product.id)
  }

  async function handlePauseRow(row) {
    setPausingId(row.product.id)
    try { await handlePause(row) } catch (e) { showToast(e.message || 'Could not pause', { type: 'error' }) }
    setPausingId('')
  }

  // One channel switch: one set_product_publication call. The database refuses what is not allowed and says why.
  async function handleToggle(channel, on) {
    const listing = selected?.ecommerce
    if (!listing?.id) throw new Error('Save the product details first.')
    await ecommerceRepository.setPublication(listing.id, channel, on)
    showToast(`${on ? 'Published on' : 'Taken off'} ${channelLabel(channel)}`, { type: 'success' })
    await refreshListing(listing.product_id)
  }

  const filtered = inventory.filter(row => {
    const matchesSearch = !search || row.product.name.toLowerCase().includes(search.toLowerCase()) || (row.product.generic_name || '').toLowerCase().includes(search.toLowerCase())
    const matchesStatus = statusFilter === 'all' || row.status === statusFilter
    return matchesSearch && matchesStatus && matchesPublicationFilter(row.publication, channelFilter)
  })

  const statusPillType = (s) => {
    if (s === 'Active') return 'green'
    if (s === 'Paused') return 'amber'
    if (s === 'Incomplete') return 'red'
    if (s === 'Out of Stock') return 'gray'
    if (s === 'Restricted') return 'red'
    return 'gray'
  }

  const isApproved = app?.status === 'Approved'
  const needsApplication = !app || ['Not Applied','Draft','Rejected','Suspended'].includes(app.status)

  if (!isOwner && !canPublish && !canOrders) return (
    <div style={{ padding: 32, textAlign: 'center', color: gray400 }}>
      <ShoppingBag size={40} style={{ margin: '0 auto 12px', display: 'block' }} />
      <div style={{ fontWeight: 700, color: gray600 }}>Only the business Owner, or a role with "Add products" or "Manage online orders", can run the online store</div>
    </div>
  )

  return (
    <div>
      <SectionHead title="Online Store" sub="One catalogue for every channel: set up each product once, then publish it on CareFind, your business website, both or neither" />

      {/* Application — segment-specific mandatory gate */}
      <Card style={{ padding: 20, marginBottom: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <Package size={18} color={tealDeep} />
          <div style={{ fontWeight: 800, color: navy }}>Seller Application</div>
          {app && <Pill label={app.status} type={isApproved ? 'green' : app.status === 'Submitted' || app.status === 'Under Review' ? 'amber' : app.status === 'Rejected' ? 'red' : 'gray'} />}
          <span style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 700, color: gray500, background: bg, border: `1px solid ${border}`, padding: '3px 8px', borderRadius: 20 }}>{segmentLabel} • {commissionLabel}</span>
        </div>
        {appLoading ? <Loading text="Loading application..." /> : appError ? (
          <div role="alert" style={{ padding: 10, borderRadius: 8, background: danger + '10', border: `1px solid ${danger}30`, color: danger, fontSize: 13 }}>{appError} <button onClick={loadApp} style={{ marginLeft: 8, background: 'none', border: `1px solid ${danger}`, color: danger, borderRadius: 6, padding: '2px 8px', cursor: 'pointer' }}>Retry</button></div>
        ) : isApproved ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ padding: 12, borderRadius: 8, background: success + '10', border: `1px solid ${success}40`, color: success, fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}><CheckCircle size={16} /> Approved. You can now activate products for Shop.</div>
            {app.segment && (
              <div style={{ padding: 10, borderRadius: 8, background: bg, border: `1px solid ${border}`, fontSize: 12, color: gray600 }}>
                <div style={{ fontWeight: 700, color: navy, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 6 }}><ShieldCheck size={14} color={tealDeep} /> Accepted Terms</div>
                <div>Segment: <b>{app.segment}</b> • Commission: <b>{app.accepted_commission_rate != null ? `${(app.accepted_commission_rate * 100).toFixed(app.accepted_commission_rate === 0.025 ? 1 : 0)}%` : (commissionRate*100)+ '%'}</b> {app.terms_version_id ? `• Version: ${app.terms_version_id.slice(0,8)}` : ''}</div>
                <div style={{ fontSize: 11, color: gray400, marginTop: 2 }}>Accepted: {app.acceptance_timestamp ? new Date(app.acceptance_timestamp).toLocaleString() : 'Not set'} • Approved: {app.approval_timestamp ? new Date(app.approval_timestamp).toLocaleString() : (app.submitted_at ? new Date(app.submitted_at).toLocaleString() : 'Not set')}</div>
              </div>
            )}
            <details style={{ border: `1px solid ${border}`, borderRadius: 8, background: '#fff', padding: 10 }}>
              <summary style={{ cursor: 'pointer', fontWeight: 700, color: navy, fontSize: 12 }}>View accepted Terms & Conditions ({segmentLabel})</summary>
              {termsLoading ? <Loading text="Loading terms..." /> : terms ? (
                <div style={{ marginTop: 8, maxHeight: 260, overflowY: 'auto', background: bg, border: `1px solid ${border}`, borderRadius: 8, padding: 12 }}>
                  <div style={{ fontWeight: 800, color: navy, fontSize: 13, marginBottom: 6 }}>{terms.title}</div>
                  <div style={{ fontSize: 11, color: gray500, marginBottom: 8 }}>Segment: <b>{segmentLabel}</b> • Commission: <b>{commissionLabel}</b> • Example: {example.label}</div>
                  <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 11, color: gray600, margin: 0, lineHeight: 1.5 }}>{terms.content}</pre>
                </div>
              ) : <div style={{ fontSize: 12, color: gray500 }}>Terms not available</div>}
            </details>
            <div style={{ marginTop: 10, padding: 12, borderRadius: 8, border: `1px solid ${border}`, background: bg }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontWeight: 800, color: navy, fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>Shop Payment Mode <Pill label="Paystack" type="teal" /></div>
                  {/* Pay at Pickup is paused: there is no way yet to record a cash payment, so such orders could never be accepted.
                      The vendor's saved choice is kept for when it returns. */}
                  <div style={{ fontSize: 11, color: gray500, marginTop: 2 }}>Customers pay online with Paystack before you prepare an order. Pay at Pickup is paused for now{allowPayOnDelivery ? '. Your choice to offer it is saved for when it returns' : ''}.</div>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 700, color: gray500, cursor: 'not-allowed', opacity: 0.6 }}>
                  <input type="checkbox" checked={allowPayOnDelivery} disabled aria-label="Allow pay at pickup (paused)" style={{ width: 18, height: 18 }} />
                  Allow Pay at Pickup (paused)
                </label>
              </div>
            </div>
          </div>
        ) : needsApplication && !isOwner ? (
          <div ref={termsRef} style={{ padding: 12, borderRadius: 8, background: bg, border: `1px solid ${border}`, fontSize: 13, color: gray600 }}>
            The online store has not been set up yet. Only the Owner can accept the terms and apply.
          </div>
        ) : needsApplication ? (
          <div ref={termsRef} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {app?.status === 'Rejected' && (
              <div role="alert" style={{ padding: 10, borderRadius: 8, background: danger + '10', border: `1px solid ${danger}30`, color: danger, fontSize: 12 }}>
                Rejected{app.rejection_reason ? `: ${app.rejection_reason}` : ''}. Review the terms and re-apply below.
              </div>
            )}
            {/* Full Terms — dedicated scrollable gate */}
            <div role="region" aria-label="Terms & Conditions" style={{ border: `1px solid ${border}`, borderRadius: 10, overflow: 'hidden', background: '#fff' }}>
              <div style={{ padding: '10px 14px', borderBottom: `1px solid ${border}`, background: bg, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <ShieldCheck size={16} color={tealDeep} />
                <span style={{ fontWeight: 800, color: navy, fontSize: 13 }}>{terms?.title || `${segmentLabel} Terms & Conditions`}</span>
                <span style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 800, color: navy, background: warning + '18', border: `1px solid ${warning}40`, padding: '2px 8px', borderRadius: 20 }}>{commissionLabel}</span>
              </div>
              {termsLoading ? <div style={{ padding: 16 }}><Loading text="Loading Terms & Conditions..." /></div> : termsError ? (
                <div role="alert" style={{ padding: 12, color: danger, fontSize: 12 }}>{termsError} <button onClick={loadTerms} style={{ marginLeft: 8, background: 'none', border: `1px solid ${danger}`, color: danger, borderRadius: 6, padding: '2px 8px', cursor: 'pointer' }}>Retry</button></div>
              ) : terms ? (
                <div style={{ padding: 14 }}>
                  <div style={{ padding: 10, borderRadius: 8, background: tealMist, border: `1px solid ${tealDeep}20`, fontSize: 12, color: navy, marginBottom: 10 }}>
                    <div style={{ fontWeight: 800, marginBottom: 4 }}>Commission Disclosure ({segmentLabel})</div>
                    <div>Commission: <b>{commissionLabel}</b>. Paid by the vendor and deducted from the vendor payout.</div>
                    <div style={{ marginTop: 4, fontSize: 11, color: gray600 }}>Example: {example.label}</div>
                    <div style={{ marginTop: 4, fontSize: 11, color: gray500 }}>Customer fulfilment and optional delivery fees are separate customer charges under the applicable pricing rules.</div>
                  </div>
                  <div style={{ maxHeight: 320, overflowY: 'auto', border: `1px solid ${border}`, borderRadius: 8, background: bg, padding: 12 }}>
                    <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 11, color: gray600, margin: 0, lineHeight: 1.6 }}>{terms.content}</pre>
                  </div>
                  <div style={{ fontSize: 11, color: gray400, marginTop: 8 }}>Scroll to read the complete terms. The commission above is disclosed before you agree.</div>
                </div>
              ) : <div style={{ padding: 12, fontSize: 12, color: gray500 }}>No Terms available for segment {segment}</div>}
            </div>
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', padding: '8px 4px' }}>
              <input type="checkbox" checked={termsAccepted} onChange={e => setTermsAccepted(e.target.checked)} aria-label="Accept terms and conditions" style={{ marginTop: 2 }} />
              <span style={{ fontSize: 12, fontWeight: 600, color: navy }}>{SEGMENT_CHECKBOX_LABELS[segment] || 'I have read and agree to the E-commerce Terms & Conditions.'}</span>
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <Inp label="Contact Name *" value={sellerInfo.contactName} onChange={v => setSellerInfo(p => ({ ...p, contactName: v }))} placeholder="Full name" />
              <Inp label="Contact Phone *" value={sellerInfo.contactPhone} onChange={v => setSellerInfo(p => ({ ...p, contactPhone: v }))} placeholder="080..." />
            </div>
            <Inp label="Contact Email" value={sellerInfo.contactEmail} onChange={v => setSellerInfo(p => ({ ...p, contactEmail: v }))} placeholder="seller@business.com" />
            <Inp label="Account Number *" value={sellerInfo.accountNumber} onChange={v => setSellerInfo(p => ({ ...p, accountNumber: v }))} placeholder="Your account number" />
            <Textarea label="Business Description" value={sellerInfo.businessDescription} onChange={v => setSellerInfo(p => ({ ...p, businessDescription: v }))} placeholder="What you sell, specialties..." rows={2} />
            <TealBtn onClick={handleSubmitApp} disabled={submittingApp || !termsAccepted || !terms} aria-disabled={!termsAccepted || !terms} style={{ alignSelf: 'flex-start', padding: '10px 20px', opacity: (!termsAccepted || !terms) ? 0.55 : 1 }}>{submittingApp ? 'Submitting...' : 'Apply'}</TealBtn>
            {!termsAccepted && <div style={{ fontSize: 11, color: warning }}>Check the box above to enable Apply.</div>}
            <div style={{ fontSize: 11, color: gray400 }}>Applying here approves your online store automatically. Products still require at least one image and explicit activation before Shop visibility.</div>
          </div>
        ) : app.status === 'Submitted' || app.status === 'Under Review' ? (
          <div style={{ padding: 12, borderRadius: 8, background: tealMist, border: `1px solid ${tealDeep}30`, color: navy, fontSize: 13 }}>
            Application <b>{app.status}</b> . Our team is reviewing your submission and you will be notified when it is approved. Product activation stays blocked until then.
          </div>
        ) : (
          <div style={{ padding: 12, borderRadius: 8, background: bg, border: `1px solid ${border}`, fontSize: 13 }}>Status: {app.status}</div>
        )}
      </Card>

      {/* Blocked setup banner when not Approved */}
      {!isApproved && !appLoading && (
        <Card style={{ padding: 14, marginBottom: 20, background: warning + '10', border: `1px solid ${warning}40` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: warning, fontWeight: 800, fontSize: 13 }}><AlertTriangle size={16} /> You need an online store first.</div>
          <div style={{ fontSize: 12, color: gray600, marginTop: 4 }}>You need an online store before you can set up products. Review and accept the Terms and Conditions, then apply.</div>
          <TealBtn onClick={scrollToTerms} style={{ marginTop: 8, padding: '8px 14px', fontSize: 12 }}>Apply for E-commerce</TealBtn>
        </Card>
      )}

      {/* Inventory */}
      {canPublish && <Card style={{ padding: 20, marginBottom: 20, opacity: isApproved ? 1 : 0.78 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
          <ShoppingBag size={18} color={tealDeep} />
          <div style={{ fontWeight: 800, color: navy }}>Inventory → Online Store</div>
          <span style={{ fontSize: 11, color: gray400, marginLeft: 8 }}>{filtered.length} products</span>
          {!isApproved && <span style={{ marginLeft: 8, fontSize: 10, fontWeight: 800, color: warning, background: warning + '14', border: `1px solid ${warning}30`, padding: '2px 6px', borderRadius: 20 }}>Locked until approved. Apply above.</span>}
        </div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 180, display: 'flex', alignItems: 'center', gap: 8, border: `1px solid ${border}`, borderRadius: 8, padding: '0 10px', background: '#fff' }}>
            <Search size={14} color={gray400} />
            <input aria-label="Search products" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search products..." style={{ flex: 1, border: 'none', outline: 'none', padding: '8px 0', fontSize: 13 }} />
          </div>
          <Sel value={statusFilter} onChange={setStatusFilter} options={[{ value: 'all', label: 'All statuses' }, { value: 'Active', label: 'Active' }, { value: 'Not Activated', label: 'Not Activated' }, { value: 'Incomplete', label: 'Incomplete' }, { value: 'Paused', label: 'Paused' }, { value: 'Out of Stock', label: 'Out of Stock' }, { value: 'Restricted', label: 'Restricted' }]} />
          <Sel value={channelFilter} onChange={setChannelFilter} aria-label="Published on" options={[{ value: 'all', label: 'All channels' }, ...PUBLICATION_OPTIONS.map(o => ({ value: o.value, label: o.label }))]} />
          <button onClick={() => { if (sharedCatalog) catalog.reload(); loadInventory() }} style={{ padding: '8px 12px', borderRadius: 8, border: `1px solid ${border}`, background: '#fff', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>Refresh</button>
        </div>
        <DataTable
          rows={filtered}
          pageSize={25}
          loading={invLoading || catalog?.status === 'loading'}
          error={invError || (catalog?.status === 'error' ? (catalog.error || "We couldn't load your products.") : '')}
          onRetry={() => { if (catalog?.status === 'error') catalog.reload(); loadInventory() }}
          empty={<Empty icon={<Package size={40} />} message="No inventory products yet. Add products in Inventory first." />}
          count={`${filtered.length} products`}
          columns={[
            { key: 'name', label: 'Product', render: r => (
              <div>
                <div style={{ fontWeight: 700, color: navy, fontSize: 13 }}>{r.product.name}</div>
                {r.product.generic_name && <div style={{ fontSize: 11, color: gray500, fontStyle: 'italic' }}>{r.product.generic_name}</div>}
                <div style={{ fontSize: 11, color: gray400 }}>Stock: {r.product.stock ?? 'Not set'} {r.product.stock === 0 && <span style={{ color: danger }}>(out of stock)</span>}</div>
              </div>
            )},
            { key: 'category', label: 'Category', render: r => <span style={{ fontSize: 12, color: gray600 }}>{r.ecommerce?.category || r.product.cat || r.product.category || 'Not set'}</span> },
            { key: 'price', label: 'Price', render: r => (
              <span style={{ fontWeight: 700, color: tealDeep, fontSize: 12 }}>
                {(() => {
                  const p = r.ecommerce?.ecommerce_price_kobo ?? (r.product.price != null ? Math.round(r.product.price * 100) : null)
                  return p != null ? `₦${(p/100).toLocaleString()}` : 'Not set'
                })()}
              </span>
            )},
            { key: 'status', label: 'Listing status', render: r => <Pill label={r.status} type={statusPillType(r.status)} /> },
            { key: 'publication', label: 'Published on', render: r => <Pill label={publicationLabel(r.publication)} type={r.publication === 'none' ? 'gray' : r.publication === 'both' ? 'green' : 'teal'} /> },
            { key: 'hint', label: 'Missing', render: r => {
              const missing = []
              if (!r.ecommerce?.description) missing.push('description')
              if (!r.ecommerce?.category) missing.push('category')
              if (!r.ecommerce) missing.push('setup')
              return missing.length ? <span style={{ fontSize: 11, color: warning }}>{missing.join(', ')}</span> : <span style={{ fontSize: 11, color: success }}>ready</span>
            }},
          ]}
          actions={r => (
            <div style={{ display: 'flex', gap: 6 }}>
              <TealBtn onClick={() => openProduct(r)} style={{ padding: '6px 10px', fontSize: 11 }}>{isApproved ? 'Setup' : 'Locked'}</TealBtn>
              {canPublish && r.ecommerce?.status === 'Active' ? <GhostBtn onClick={() => handlePauseRow(r)} disabled={pausingId === r.product.id} aria-busy={pausingId === r.product.id} aria-label={`Pause ${r.product.name}`} style={{ padding: '6px 10px', fontSize: 11 }}>{pausingId === r.product.id ? 'Pausing…' : 'Pause'}</GhostBtn> : null}
            </div>
          )}
        />
      </Card>}

      {/* Orders — vendor order inbox (A8/A9) */}
      {canOrders && <Card style={{ padding: 20, marginBottom: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap:'wrap' }}>
          <Package size={18} color={tealDeep} />
          <div style={{ fontWeight: 800, color: navy }}>Orders</div>
          <span style={{ fontSize: 11, color: gray400 }}>{orders.length} orders</span>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems:'center' }}>
            <div style={{ display: 'flex', alignItems:'center', gap: 6, border:`1px solid ${border}`, borderRadius: 8, padding: '0 10px', background:'#fff' }}>
              <Search size={14} color={gray400} />
              <input aria-label="Search orders" value={orderSearch} onChange={e=>setOrderSearch(e.target.value)} onKeyDown={e=>{ if(e.key==='Enter') loadOrders() }} placeholder="Order ref, customer, product..." style={{ border:'none', outline:'none', padding:'6px 0', fontSize: 12, minWidth: 140 }} />
            </div>
            <Sel aria-label="Sales channel" value={orderChannelFilter} onChange={v=>{ setOrderChannelFilter(v); loadOrders(orderStatus, v) }} options={[{ value: 'all', label: 'All channels' }, ...ORDER_CHANNELS]} />
            <Sel aria-label="Order status" value={orderStatus} onChange={v=>{ setOrderStatus(v); loadOrders(v) }} options={[{value:'all',label:'All'},{value:'pending_payment',label:'Pending Payment'},{value:'delivery_quote_pending',label:'Quote Pending'},{value:'paid',label:'Paid'},{value:'accepted',label:'Accepted'},{value:'processing',label:'Processing'},{value:'ready_for_pickup',label:'Ready for Pickup'},{value:'in_transit',label:'In Transit'},{value:'delivered',label:'Delivered'},{value:'cancelled',label:'Cancelled'}]} />
            <button onClick={() => loadOrders()} style={{ padding:'6px 10px', borderRadius:8, border:`1px solid ${border}`, background:'#fff', cursor:'pointer', fontSize:11, fontWeight:700 }}>Search</button>
          </div>
        </div>
        {ordersLoading ? <Loading text="Loading orders..." /> : ordersError ? (
          <div role="alert" style={{ padding:10, borderRadius:8, background:danger+'10', border:`1px solid ${danger}30`, color:danger, fontSize:12 }}>{ordersError} <button onClick={() => loadOrders()} style={{ marginLeft:8, background:'none', border:`1px solid ${danger}`, color:danger, borderRadius:6, padding:'2px 8px', cursor:'pointer' }}>Retry</button></div>
        ) : orders.length === 0 ? (
          <Empty icon={<ShoppingBag size={32} />} message={orderSearch||orderStatus!=='all'||orderChannelFilter!=='all' ? 'No orders match this filter' : 'No online orders yet. Activate products on CareFind or publish them on your business website.'} />
        ) : (
          <div style={{ display:'flex', flexDirection:'column', gap: 8 }}>
            {orders.map(o=>(
              <div key={o.id} role="button" tabIndex={0} aria-label={`Open order ${o.order_ref}`} onClick={()=>openOrder(o)} onKeyDown={e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); openOrder(o) } }} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:10, border:`1px solid ${border}`, borderRadius:8, background:'#fff', cursor:'pointer' }}>
                <div>
                  <div style={{ fontWeight:800, color:navy, fontSize:13, display:'flex', alignItems:'center', gap:6, flexWrap:'wrap' }}>{o.order_ref} <Pill label={orderChannelLabel(o)} type={orderChannel(o) === 'business_website' ? 'blue' : 'gray'} /></div>
                  <div style={{ fontSize:11, color:gray500 }}>{o.customer_name || o.customer_id?.slice(0,8)} · {new Date(o.created_at).toLocaleDateString()} · {o.delivery_preference==='pickup'?'Pickup':'Home'} {o.is_approved_city===false && <span style={{ color:warning }}>(quote pending)</span>}</div>
                  <div style={{ fontSize:11, color:gray500, marginTop:2 }}>{(o.shop_order_items||[]).slice(0,2).map(i=>`${i.product_name}×${i.quantity}`).join(', ')}{(o.shop_order_items||[]).length>2?'…':''}</div>
                </div>
                <div style={{ textAlign:'right' }}>
                  <Pill label={o.status} type={o.status==='paid'||o.status==='delivered'?'green':o.status==='pending_payment'||o.status==='delivery_quote_pending'?'amber':o.status==='cancelled'?'red':'gray'} />
                  <div style={{ fontWeight:800, color:tealDeep, fontSize:12, marginTop:4 }}>₦{(o.total_kobo/100).toLocaleString()}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>}

      {/* Order detail drawer (vendor ↔ CareFind communication A9) */}
      {selectedOrder && (
        <div role="dialog" aria-modal="true" aria-label={`Order ${selectedOrder.order_ref}`} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.45)', display:'flex', alignItems:'center', justifyContent:'center', zIndex:1000, padding:16, overflowY:'auto' }}>
          <Card style={{ maxWidth: 640, width:'100%', maxHeight:'90vh', overflowY:'auto', padding:20 }}>
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:10 }}>
              <div style={{ fontWeight:800, color:navy }}>{selectedOrder.order_ref} <span style={{ fontWeight:400, color:gray500, fontSize:11 }}>{selectedOrder.status}</span></div>
              <button onClick={closeOrder} aria-label="Close" style={{ background:'none', border:`1px solid ${border}`, borderRadius:6, padding:'4px 8px', cursor:'pointer' }}>×</button>
            </div>
            {orderDetail ? (
              <div style={{ display:'flex', flexDirection:'column', gap:12 }}>
                <div style={{ fontSize:12, color:gray600 }}>
                  <div><b>Ordered on:</b> {orderChannelLabel(orderDetail)}</div>
                  <div><b>Customer:</b> {orderDetail.customer_name || orderDetail.customer_id} · {orderDetail.delivery_phone || ''} {orderDetail.delivery_email || ''}</div>
                  <div><b>Address:</b> {orderDetail.delivery_address} {orderDetail.delivery_city?`, ${orderDetail.delivery_city}`:''} {orderDetail.delivery_state?`, ${orderDetail.delivery_state}`:''}</div>
                  <div><b>Preference:</b> {orderDetail.delivery_preference} {orderDetail.distance_km!=null?`· ${orderDetail.distance_km}km`:''} {orderDetail.is_approved_city===false?'(quote pending)':''}</div>
                  <div><b>Payment:</b> {orderDetail.payment_status} · Ref {orderDetail.payment_reference}</div>
                </div>
                <div style={{ borderTop:`1px solid ${border}`, paddingTop:10 }}>
                  <div style={{ fontWeight:700, color:navy, marginBottom:6, fontSize:13 }}>Items (price snapshot)</div>
                  {(orderDetail.items||[]).map(it=>(
                    <div key={it.id} style={{ display:'flex', justifyContent:'space-between', fontSize:12, padding:'4px 0', borderBottom:`1px solid ${bg}` }}>
                      <span>{it.product_name} ×{it.quantity}</span><span>₦{(it.unit_price_kobo/100).toLocaleString()} = ₦{(it.line_total_kobo/100).toLocaleString()}</span>
                    </div>
                  ))}
                  <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, marginTop:8 }}><span>Subtotal</span><span>₦{(orderDetail.subtotal_kobo/100).toLocaleString()}</span></div>
                  <div style={{ display:'flex', justifyContent:'space-between', fontSize:12 }}><span>Fulfilment</span><span>₦{(orderDetail.fulfilment_kobo/100).toLocaleString()}</span></div>
                  <div style={{ display:'flex', justifyContent:'space-between', fontSize:12 }}><span>Delivery</span><span>{orderDetail.delivery_kobo===0 && orderDetail.is_approved_city===false ? 'PENDING' : `₦${(orderDetail.delivery_kobo/100).toLocaleString()}`}</span></div>
                  <div style={{ display:'flex', justifyContent:'space-between', fontWeight:800, color:tealDeep, fontSize:13, borderTop:`1px solid ${border}`, paddingTop:6, marginTop:6 }}><span>Total</span><span>₦{(orderDetail.total_kobo/100).toLocaleString()}</span></div>
                  <div style={{ fontSize:11, color:gray400, marginTop:4 }}>Commission ₦{(orderDetail.commission_kobo/100).toLocaleString()} deducted from vendor payout (Fulfilment + Delivery paid by customer)</div>
                </div>
                <div style={{ borderTop:`1px solid ${border}`, paddingTop:10 }}>
                  <div style={{ fontWeight:700, color:navy, marginBottom:6, fontSize:13 }}>Status history (audit trail)</div>
                  {(orderDetail.history||[]).map(h=>(
                    <div key={h.id} style={{ fontSize:11, color:gray600, padding:'2px 0' }}>{new Date(h.created_at).toLocaleString()} · {h.from_status||'Not set'} → <b>{h.to_status}</b>{h.note ? ` · ${h.note}` : ''}</div>
                  ))}
                  <div style={{ display:'flex', gap:6, marginTop:8, flexWrap:'wrap' }}>
                    {orderDetail.status==='paid' && <TealBtn onClick={()=>runOrderAction(()=>shopVendorRepository.updateStatus(orderDetail.id,'accepted','Accepted by vendor'),'Order accepted')} style={{ padding:'6px 10px', fontSize:11 }}>Accept</TealBtn>}
                    {orderDetail.status==='accepted' && <TealBtn onClick={()=>runOrderAction(()=>shopVendorRepository.updateStatus(orderDetail.id,'processing'),'Marked as processing')} style={{ padding:'6px 10px', fontSize:11 }}>Processing</TealBtn>}
                    {orderDetail.status==='processing' && <TealBtn onClick={()=>runOrderAction(()=>shopVendorRepository.updateStatus(orderDetail.id,'ready_for_pickup'),'Marked ready for pickup')} style={{ padding:'6px 10px', fontSize:11 }}>Ready for Pickup</TealBtn>}
                    {/* a pickup order is finished when the customer collects it; only home delivery goes in transit */}
                    {orderDetail.status==='ready_for_pickup' && orderDetail.delivery_preference==='pickup' && <TealBtn onClick={()=>runOrderAction(()=>shopVendorRepository.updateStatus(orderDetail.id,'delivered','Collected by customer'),'Marked as collected')} style={{ padding:'6px 10px', fontSize:11 }}>Collected by Customer</TealBtn>}
                    {orderDetail.status==='ready_for_pickup' && orderDetail.delivery_preference!=='pickup' && <TealBtn onClick={()=>runOrderAction(()=>shopVendorRepository.updateStatus(orderDetail.id,'in_transit'),'Marked in transit')} style={{ padding:'6px 10px', fontSize:11 }}>In Transit</TealBtn>}
                    {orderDetail.status==='in_transit' && <TealBtn onClick={()=>runOrderAction(()=>shopVendorRepository.updateStatus(orderDetail.id,'delivered'),'Marked delivered')} style={{ padding:'6px 10px', fontSize:11 }}>Delivered</TealBtn>}
                    {orderDetail.status==='delivery_quote_pending' && <QuoteDeliveryForm key={orderDetail.id} order={orderDetail} onSubmit={handleQuoteDelivery} />}
                  </div>
                </div>
                <VendorTrackingPanel
                  order={orderDetail}
                  showToast={showToast}
                  onStatusUpdate={async () => {
                    loadOrders()
                    try {
                      const d = await shopVendorRepository.getOrder(orderDetail.id)
                      if (d) { setOrderDetail(d); setSelectedOrder(d) }
                    } catch { /* the list refresh above still shows the new status */ }
                  }}
                />
                <div style={{ borderTop:`1px solid ${border}`, paddingTop:10 }}>
                  <div style={{ fontWeight:700, color:navy, marginBottom:6, fontSize:13 }}>Order Communication (vendor ↔ CareFind)</div>
                  <div style={{ maxHeight:160, overflowY:'auto', border:`1px solid ${border}`, borderRadius:8, padding:8, background:bg, display:'flex', flexDirection:'column', gap:6 }}>
                    {(orderDetail.messages||[]).length===0 ? <div style={{ fontSize:11, color:gray400, textAlign:'center', padding:12 }}>No messages yet. Instructions from CareFind will appear here.</div> : orderDetail.messages.map(m=>(
                      <div key={m.id} style={{ fontSize:11, background: m.sender_role==='vendor' ? tealMist : '#fff', border:`1px solid ${border}`, borderRadius:6, padding:'6px 8px' }}><b style={{ color:navy }}>{m.sender_role}</b> · {new Date(m.created_at).toLocaleString()}<div style={{ color:gray600 }}>{m.message}</div></div>
                    ))}
                  </div>
                  <div style={{ display:'flex', gap:6, marginTop:6 }}>
                    <input aria-label="Message to CareFind about this order" value={orderMsg} onChange={e=>setOrderMsg(e.target.value)} placeholder="Reply with fulfilment info..." style={{ flex:1, border:`1px solid ${border}`, borderRadius:6, padding:'6px 8px', fontSize:12 }} />
                    <TealBtn onClick={handleSendOrderMessage} style={{ padding:'6px 12px', fontSize:11 }}>Send</TealBtn>
                  </div>
                </div>
              </div>
            ) : <Loading text="Loading order..." />}
          </Card>
        </div>
      )}

      {/* Product setup modal */}
      {selected && (
        <div role="dialog" aria-modal="true" aria-label={`Setup ${selected.product.name}`} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16, overflowY: 'auto' }}>
          <Card style={{ maxWidth: 560, width: '100%', maxHeight: '90vh', overflowY: 'auto', padding: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <div style={{ fontWeight: 800, color: navy }}>{selected.product.name}</div>
              <button onClick={() => setSelected(null)} aria-label="Close" style={{ background: 'none', border: `1px solid ${border}`, borderRadius: 6, padding: '4px 8px', cursor: 'pointer' }}>×</button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <Textarea label="Description *" value={ecomForm.description} onChange={v => setEcomForm(p => ({ ...p, description: v }))} placeholder="Brief product description (min 10 chars)" rows={2} />
              <Sel label="Category *" value={ecomForm.category} onChange={v => setEcomForm(p => ({ ...p, category: v }))} options={[{ value: '', label: 'Select category' }, { value: 'medicine', label: 'Medicine' }, { value: 'device', label: 'Medical Device' }, { value: 'cosmetics', label: 'Cosmetics' }, { value: 'wellness', label: 'Wellness' }, { value: 'other', label: 'Other' }]} />
              <Inp label="Online price (₦)" type="number" value={ecomForm.ecommerce_price} onChange={v => setEcomForm(p => ({ ...p, ecommerce_price: v }))} placeholder="Leave blank to use inventory price" />
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 600, color: navy }}>
                <input type="checkbox" checked={ecomForm.prescription_required} onChange={e => setEcomForm(p => ({ ...p, prescription_required: e.target.checked }))} />
                Prescription required
              </label>
              <Textarea label="Warnings / Usage Information" value={ecomForm.warnings} onChange={v => setEcomForm(p => ({ ...p, warnings: v }))} placeholder="Dosage guidance, contraindications, storage..." rows={2} />
              <Textarea label="Restrictions" value={ecomForm.restrictions} onChange={v => setEcomForm(p => ({ ...p, restrictions: v }))} placeholder="Age limit, prescription note, legal restriction..." rows={2} />
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 600, color: danger }}>
                <input type="checkbox" checked={ecomForm.is_restricted} onChange={e => setEcomForm(p => ({ ...p, is_restricted: e.target.checked }))} />
                Restricted / Blocked from Shop (admin/compliance)
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <TealBtn onClick={handleSaveProduct} disabled={savingProduct} style={{ flex: 1, padding: 10 }}>{savingProduct ? 'Saving...' : 'Save Product Info'}</TealBtn>
              </div>

              <div style={{ borderTop: `1px solid ${border}`, paddingTop: 12, marginTop: 8 }}>
                <div style={{ fontWeight: 700, color: navy, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}><ImageIcon size={14} /> Product Images * <span style={{ fontWeight: 400, color: gray500, fontSize: 11 }}>(at least 1 required)</span></div>
                {images.length === 0 ? (
                  <div style={{ padding: 12, borderRadius: 8, background: warning + '10', border: `1px solid ${warning}30`, color: warning, fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}><AlertTriangle size={14} /> No images yet. Upload at least one to activate.</div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(100px, 1fr))', gap: 8, marginBottom: 8 }}>
                    {images.map((img, idx) => (
                      <div key={img.id} style={{ position: 'relative', border: `1px solid ${border}`, borderRadius: 8, overflow: 'hidden', background: '#fff', display: 'flex', flexDirection: 'column' }}>
                        <div style={{ position: 'relative' }}>
                          <img src={img.url} alt={`Product image ${idx + 1}`} style={{ width: '100%', height: 80, objectFit: 'cover', display: 'block' }} />
                          <div style={{ position: 'absolute', top: 4, left: 4, background: 'rgba(0,0,0,0.6)', color: '#fff', fontSize: 10, padding: '2px 6px', borderRadius: 6 }}>{idx + 1}/{images.length}</div>
                          <button onClick={() => handleDeleteImage(img.id)} aria-label={`Delete image ${idx + 1}`} style={{ position: 'absolute', top: 4, right: 4, background: danger, color: '#fff', border: 'none', borderRadius: 6, padding: '2px 6px', cursor: 'pointer' }}><Trash2 size={10} /></button>
                        </div>
                        <div style={{ display: 'flex', gap: 4, padding: 4, borderTop: `1px solid ${border}`, background: '#fff' }}>
                          <button onClick={() => handleReorder(idx, idx - 1)} disabled={idx === 0} aria-label={`Move image ${idx + 1} up`} style={{ flex: 1, padding: '2px', fontSize: 10, border: `1px solid ${border}`, borderRadius: 4, background: idx === 0 ? bg : '#fff', cursor: idx === 0 ? 'not-allowed' : 'pointer', opacity: idx === 0 ? 0.5 : 1 }}>↑</button>
                          <button onClick={() => handleReorder(idx, idx + 1)} disabled={idx === images.length - 1} aria-label={`Move image ${idx + 1} down`} style={{ flex: 1, padding: '2px', fontSize: 10, border: `1px solid ${border}`, borderRadius: 4, background: idx === images.length - 1 ? bg : '#fff', cursor: idx === images.length - 1 ? 'not-allowed' : 'pointer', opacity: idx === images.length - 1 ? 0.5 : 1 }}>↓</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 12px', borderRadius: 8, border: `1px solid ${tealDeep}`, background: uploadingImage ? bg : tealMist, color: tealDeep, fontWeight: 700, fontSize: 12, cursor: uploadingImage ? 'wait' : 'pointer', opacity: uploadingImage ? 0.6 : 1 }}>
                  <Upload size={14} /> {uploadingImage ? 'Uploading…' : 'Add Image'}
                  <input type="file" accept="image/*" onChange={handleImageUpload} disabled={uploadingImage} style={{ display: 'none' }} aria-label="Upload product image" />
                </label>
                <div style={{ fontSize: 11, color: gray400, marginTop: 6 }}>{uploadingImage ? 'Uploading image, please wait…' : 'Supports JPEG/PNG/WebP/GIF, max 5MB. The first image is the cover. To change it, delete an image and upload it again.'}</div>
              </div>

              <PublicationControl
                status={selected.ecommerce?.status || null}
                restricted={!!selected.ecommerce?.is_restricted}
                channels={channelsOf(selected.ecommerce)}
                canPublish={canPublish}
                blockers={publicationBlockers({ approved: isApproved, listing: selected.ecommerce, imageCount: images.length })}
                warnings={publicationWarnings({ listing: selected.ecommerce, product: selected.product })}
                onToggle={handleToggle}
                onActivate={handleActivate}
                onPause={() => handlePause()}
                history={publicationHistory}
              />
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <GhostBtn onClick={() => setSelected(null)} style={{ flex: 1, padding: 10 }}>Close</GhostBtn>
              </div>
              {app?.status !== 'Approved' && <div style={{ fontSize: 11, color: danger, textAlign: 'center' }}>Your business must be approved before you can activate products. Please review and accept the applicable Terms & Conditions and apply for E-commerce access before setting up products.</div>}
            </div>
          </Card>
        </div>
      )}

      <Toast msg={msg} type={type} />
    </div>
  )
}
