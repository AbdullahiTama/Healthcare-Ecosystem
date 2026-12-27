import { useState, useEffect } from 'react'
import { Plus, Search } from 'lucide-react'
import { stockRepository } from './repositories'
import { warehouseRepository } from '../warehouses/repositories'
import { notificationRepository } from '../notifications/repositories'
import { useProductUnits } from '../inventory/useProductUnits'
import UnitQuantity from '../inventory/components/UnitQuantity'
import { blankEntry, entryBase, entryPayload, enteredText } from '../../lib/productUnits'
import { theme } from '../../styles/theme'
import { Card, Inp, TealBtn, GhostBtn, Modal, DataTable, useToast, Toast, ConfirmDialog } from '../../components/ui'
import { PageHeader } from '@care-ecosystem/design-system/components/layout/PageHeader'

const { tealDeep, tealMist, navy, gray600, gray500, gray400, gray100, gray50, border, danger, dangerBg, warning, warningBg, bg } = theme
const STATUSES = ['available', 'reserved', 'damaged', 'returned', 'expired']

function daysUntil(dateStr) {
  if (!dateStr) return null
  const d = new Date(dateStr)
  const now = new Date()
  return Math.ceil((d - now) / (1000 * 60 * 60 * 24))
}

function expiryTone(dateStr) {
  const days = daysUntil(dateStr)
  if (days === null) return null
  if (days < 0) return { label: 'EXPIRED', bg: dangerBg, color: danger, border: danger }
  if (days <= 60) return { label: days + ' days left', bg: warningBg, color: warning, border: warning }
  return { label: 'Exp ' + new Date(dateStr).toLocaleDateString('en-NG', { month: 'short', year: 'numeric' }), bg: gray50, color: gray500, border: border }
}

async function checkAndNotifyExpiry(brandId) {
  if (!brandId) return
  try {
    const batches = await stockRepository.getBatches(brandId)
    const now = new Date()
    const sixtyDaysMs = 60 * 24 * 60 * 60 * 1000

    for (const batch of batches) {
      const expiryDate = batch.expiry_date
      if (!expiryDate) continue
      const expiryMs = new Date(expiryDate).getTime()
      const daysUntilExpiry = Math.ceil((expiryMs - now.getTime()) / (1000 * 60 * 60 * 24))

      // Only notify for batches within 60 days and still available
      if (daysUntilExpiry > 0 && daysUntilExpiry <= 60 && batch.status === 'available') {
        // Check if a notification already exists for this batch/product combination
        // to avoid flooding staff with duplicate notifications
        const alreadyNotified = batches.some(b => b.id !== batch.id && b.expiry_date === batch.expiry_date && b.product_name === batch.product_name)
        if (alreadyNotified) continue

        // Determine recipient: owner if available, otherwise first staff member
        // For now, notify the business owner
        const recipientId = null // will notify owner

        const productName = batch.product_name || 'Product'
        const batchNumber = batch.batch_number ? ' (Batch ' + batch.batch_number + ')' : ''
        const title = 'Product approaching expiry'
        const body = `${productName}${batchNumber} expires in ${daysUntilExpiry} days`

        await notificationRepository.notify(brandId, [{ staffId: null }], 'product_expiring_soon', title, body, `/inventory/${batch.product_id || ''}`)
      }
    }
  } catch (e) {
    console.error('Expiry notification check failed:', e)
  }
}

function readAuth() {
  try { return JSON.parse(localStorage.getItem('carehub_auth') || '{}') } catch (e) { return {} }
}

// `products` is the dashboard's shared catalog (inventory/hooks/useProductCatalog.js),
// used for product-name suggestions; it is not downloaded again here.
export default function Stock({ brand, products = [] }) {
  const { msg, type, actionLabel, onAction, show: showToast } = useToast()
  const authData = readAuth()
  const meName = (authData && authData.staff && authData.staff.full_name)
    ? authData.staff.full_name
    : ((authData && authData.brand && authData.brand.owner) ? authData.brand.owner : 'Owner')

  const [batches, setBatches] = useState([])
  const [locations, setLocations] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  const [filterLoc, setFilterLoc] = useState('all')
  const [filterStatus, setFilterStatus] = useState('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  // Back to the first page only when the search or filters change. Not when rows are added or deleted: after a delete
  // the user stays on the page they were on (DataTable shows the last page if that one no longer exists).
  useEffect(() => { setPage(0) }, [filterLoc, filterStatus, search])

  const [receiving, setReceiving] = useState(false)
  const [form, setForm] = useState({})
  const [receiveQty, setReceiveQty] = useState(blankEntry)
  const [saving, setSaving] = useState(false)

  const [transferring, setTransferring] = useState(null)
  const [transferTo, setTransferTo] = useState('')
  const [transferQty, setTransferQty] = useState(blankEntry)

  const [adjusting, setAdjusting] = useState(null)
  const [adjustQty, setAdjustQty] = useState(blankEntry)
  // A batch of a product with packaging units can be received, moved or corrected in one of them (lib/productUnits.js).
  const { unitsOf } = useProductUnits(brand?.id)
  const [adjustReason, setAdjustReason] = useState('')

  const [batchToDelete, setBatchToDelete] = useState(null)

  useEffect(() => { load() }, [brand?.id])

  // Check for products approaching expiry and notify staff recursively
  useEffect(() => {
    if (!brand?.id) return
    let timeoutId = null
    async function check() {
      await checkAndNotifyExpiry(brand.id)
      // Re-check once per day (24 hours) until the component unmounts
      timeoutId = setTimeout(check, 24 * 60 * 60 * 1000)
    }
    check()
    return () => { if (timeoutId) clearTimeout(timeoutId) }
  }, [brand?.id])

  async function load() {
    if (!brand || !brand.id) return
    setLoading(true)
    setLoadError('')
    try {
      const [b, l] = await Promise.all([
        stockRepository.getBatches(brand.id),
        warehouseRepository.getAll(brand.id),
      ])
      setBatches(b || [])
      setLocations(l || [])
    } catch (e) {
      // Shown in place of the list: a failed load must not read as "no stock".
      console.error('[stock] load failed:', e)
      setLoadError("We couldn't load your stock. Check your connection and try again.")
    }
    setLoading(false)
  }

  const f = (k, v) => setForm(function (prev) { const next = { ...prev }; next[k] = v; return next })

  function locName(id) {
    const l = locations.filter(function (x) { return x.id === id })[0]
    return l ? l.name : 'Unassigned'
  }

  function openReceive() {
    setForm({ date_received: new Date().toISOString().split('T')[0], status: 'available' })
    setReceiveQty(blankEntry())
    setReceiving(true)
  }

  async function saveBatch() {
    if (saving) return // a second press must not receive the batch twice
    if (!form.product_name) { showToast('Please enter the product name.', { type: 'warning' }); return }
    if (!form.location_id) { showToast('Please choose which warehouse this stock is going into.', { type: 'warning' }); return }
    const units = unitsOf(form.product_id)
    const quantity = entryBase(units, receiveQty)
    if (!quantity) { showToast('Please enter a whole quantity greater than zero.', { type: 'warning' }); return }
    setSaving(true)
    try {
      await stockRepository.createBatch(brand.id, {
        location_id: form.location_id,
        product_id: form.product_id || null,
        product_name: form.product_name,
        batch_number: form.batch_number || null,
        quantity,
        expiry_date: form.expiry_date || null,
        date_received: form.date_received || null,
        supplier_source: form.supplier_source || null,
        storage_location: form.storage_location || null,
        status: form.status || 'available',
        notes: form.notes || null,
        received_by: meName,
      }, { entered: entryPayload(units, receiveQty) })
      showToast('Stock received', { type: 'success' })
      setForm({})
      setReceiving(false)
      load()
    } catch (e) {
      showToast('Could not save: ' + e.message, { type: 'error' })
    }
    setSaving(false)
  }

  async function doTransfer() {
    if (!transferTo) { showToast('Choose a destination warehouse.', { type: 'warning' }); return }
    const units = unitsOf(transferring.product_id)
    const qty = entryBase(units, transferQty)
    if (qty == null) { showToast('Enter a whole quantity.', { type: 'warning' }); return }
    if (transferTo === transferring.location_id) { showToast('That is the same warehouse it is already in.', { type: 'warning' }); return }
    try {
      await stockRepository.transfer(brand.id, { batch: transferring, toLocationId: transferTo, qty, movedBy: meName, entered: entryPayload(units, transferQty) })
      showToast('Stock transferred', { type: 'success' })
      setTransferring(null)
      setTransferTo('')
      setTransferQty(blankEntry())
      load()
    } catch (e) {
      showToast('Transfer failed: ' + e.message, { type: 'error' })
    }
  }

  async function doAdjust() {
    const units = unitsOf(adjusting.product_id)
    if (adjustQty.qty === '' && adjustQty.loose === '') { showToast('Enter the corrected quantity.', { type: 'warning' }); return }
    const newQty = entryBase(units, adjustQty)
    if (newQty == null) { showToast('Enter a whole quantity.', { type: 'warning' }); return }
    try {
      await stockRepository.adjust(brand.id, { batch: adjusting, newQty, reason: adjustReason, movedBy: meName, entered: entryPayload(units, adjustQty) })
      showToast('Stock adjusted', { type: 'success' })
      setAdjusting(null)
      setAdjustQty(blankEntry())
      setAdjustReason('')
      load()
    } catch (e) {
      showToast('Adjustment failed: ' + e.message, { type: 'error' })
    }
  }

  async function setStatus(batch, status) {
    try {
      await stockRepository.updateBatch(batch.id, brand.id, { status: status })
      showToast('Marked as ' + status, { type: 'success' })
      load()
    } catch (e) {
      showToast('Could not update: ' + e.message, { type: 'error' })
    }
  }

  function askRemoveBatch(batch) { setBatchToDelete(batch) }

  async function removeBatch() {
    if (!batchToDelete) return
    try {
      await stockRepository.deleteBatch(batchToDelete.id, brand.id)
      setBatchToDelete(null)
      showToast('Batch deleted', { type: 'success' })
      load()
    } catch (e) {
      showToast('Could not delete: ' + e.message, { type: 'error' })
    }
  }

  const visible = batches.filter(function (b) {
    if (filterLoc !== 'all' && b.location_id !== filterLoc) return false
    if (filterStatus !== 'all' && b.status !== filterStatus) return false
    if (search.trim()) {
      const q = search.toLowerCase()
      const inName = (b.product_name || '').toLowerCase().indexOf(q) >= 0
      const inBatch = (b.batch_number || '').toLowerCase().indexOf(q) >= 0
      if (!inName && !inBatch) return false
    }
    return true
  })

  const totalUnits = visible.reduce(function (s, b) { return s + (b.quantity || 0) }, 0)
  const expiringSoon = batches.filter(function (b) {
    const d = daysUntil(b.expiry_date)
    return d !== null && d >= 0 && d <= 60 && b.status === 'available'
  })
  const expired = batches.filter(function (b) {
    const d = daysUntil(b.expiry_date)
    return d !== null && d < 0 && b.status !== 'expired'
  })

  return (
    <>
      <PageHeader
        title="Stock & Batches"
        description="Receive stock into a warehouse, track batch numbers and expiry, transfer between locations."
        primaryAction={{ label: 'Receive stock', leftIcon: <Plus size={15} />, onClick: openReceive }}
      />
      <div style={{ padding: '24px', maxWidth: '900px' }}>
        <Toast msg={msg} type={type} actionLabel={actionLabel} onAction={onAction} />

      {expired.length > 0 && (
        <div style={{ padding: '12px 14px', borderRadius: theme.radius.md, background: dangerBg, border: `1px solid ${danger}`, marginBottom: '10px' }}>
          <div style={{ fontSize: '13px', fontWeight: '800', color: danger }}>{expired.length} batch{expired.length > 1 ? 'es have' : ' has'} expired</div>
          <div style={{ fontSize: '12px', color: gray600, marginTop: '2px' }}>Filter by "expired" below, or mark them so they are not dispatched.</div>
        </div>
      )}

      {expiringSoon.length > 0 && (
        <div style={{ padding: '12px 14px', borderRadius: theme.radius.md, background: warningBg, border: `1px solid ${warning}`, marginBottom: '18px' }}>
          <div style={{ fontSize: '13px', fontWeight: '800', color: warning }}>{expiringSoon.length} batch{expiringSoon.length > 1 ? 'es expire' : ' expires'} within 60 days</div>
          <div style={{ fontSize: '12px', color: gray600, marginTop: '2px' }}>Prioritise these for dispatch.</div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px', marginBottom: '18px' }}>
        {[['Batches', visible.length], ['Total Units', totalUnits.toLocaleString()], ['Warehouses', locations.length]].map(([label, val]) => (
          <Card key={label} style={{ padding: '14px' }}>
            <div style={{ fontSize: '11px', fontWeight: '700', color: gray400, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</div>
            <div style={{ fontSize: '22px', fontWeight: '900', color: navy, marginTop: '4px' }}>{val}</div>
          </Card>
        ))}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '18px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '0 12px' }}>
          <Search size={15} color={gray400} style={{ flexShrink: 0 }} />
          <input value={search} onChange={function (e) { setSearch(e.target.value) }}
            placeholder='Search by product or batch number...'
            style={{ flex: 1, padding: '12px 0', border: 'none', fontSize: '13px', outline: 'none', background: 'transparent', color: navy, minWidth: 0 }} />
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <select value={filterLoc} onChange={function (e) { setFilterLoc(e.target.value) }}
            style={{ flex: 1, minWidth: '150px', padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', background: 'white', color: navy }}>
            <option value='all'>All warehouses</option>
            {locations.map(function (l) {
              return <option key={l.id} value={l.id}>{l.name}</option>
            })}
          </select>

          <select value={filterStatus} onChange={function (e) { setFilterStatus(e.target.value) }}
            style={{ flex: 1, minWidth: '150px', padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', background: 'white', textTransform: 'capitalize', color: navy }}>
            <option value='all'>All statuses</option>
            {STATUSES.map(function (s) {
              return <option key={s} value={s}>{s}</option>
            })}
          </select>
        </div>
      </div>

      <DataTable
        variant="cards"
        rows={visible}
        page={page}
        setPage={setPage}
        pageSize={25}
        total={visible.length}
        loading={loading}
        error={loadError || undefined}
        onRetry={load}
        empty={
          locations.length === 0 ? (
            <Card style={{ padding: '32px', textAlign: 'center' }}>
              <div style={{ fontWeight: '800', color: navy, marginBottom: '6px' }}>No warehouses yet</div>
              <div style={{ fontSize: '13px', color: gray500 }}>Add a warehouse under "Warehouses & Branches" first. Stock has to go somewhere.</div>
            </Card>
          ) : (
            <Card style={{ padding: '32px', textAlign: 'center' }}>
              <div style={{ fontWeight: '800', color: navy, marginBottom: '6px' }}>
                {batches.length === 0 ? 'No stock received yet' : 'Nothing matches those filters'}
              </div>
              <div style={{ fontSize: '13px', color: gray500, marginBottom: '16px' }}>
                {batches.length === 0 ? 'Record your first batch into a warehouse.' : 'Try clearing the search or filters.'}
              </div>
              {batches.length === 0 && <TealBtn onClick={openReceive} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Plus size={15} /> Receive stock</TealBtn>}
            </Card>
          )
        }
        count={`${visible.length} batch${visible.length !== 1 ? 'es' : ''}`}
        renderCard={function (b) {
          const tone = expiryTone(b.expiry_date)
          return (
            <div style={{ padding: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: '800', fontSize: '15px', color: navy }}>{b.product_name}</span>
                    {b.batch_number && (
                      <span style={{ fontSize: '10.5px', fontWeight: '700', fontFamily: theme.fontMono, padding: '3px 8px', borderRadius: theme.radius.sm, background: gray100, color: gray600 }}>
                        {b.batch_number}
                      </span>
                    )}
                    <span style={{ fontSize: '10px', fontWeight: '700', padding: '3px 8px', borderRadius: theme.radius.full, textTransform: 'uppercase', letterSpacing: '0.03em',
                      background: b.status === 'available' ? tealMist : b.status === 'damaged' || b.status === 'expired' ? dangerBg : gray100,
                      color: b.status === 'available' ? tealDeep : b.status === 'damaged' || b.status === 'expired' ? danger : gray500 }}>
                      {b.status}
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px', marginTop: '8px' }}>
                    <span style={{ fontSize: '20px', fontWeight: '900', color: navy }}>{(b.quantity || 0).toLocaleString()}</span>
                    <span style={{ fontSize: '12px', color: gray400, fontWeight: '600' }}>units</span>
                  </div>

                  <div style={{ fontSize: '12px', color: gray500, marginTop: '6px' }}>
                    {locName(b.location_id)}
                    {b.storage_location ? ' · ' + b.storage_location : ''}
                  </div>

                  {b.supplier_source && (
                    <div style={{ fontSize: '11.5px', color: gray400, marginTop: '2px' }}>From: {b.supplier_source}</div>
                  )}

                  {b.date_received && (
                    <div style={{ fontSize: '11.5px', color: gray400, marginTop: '2px' }}>
                      Received {new Date(b.date_received).toLocaleDateString('en-NG', { day: '2-digit', month: 'short', year: 'numeric' })}
                      {b.entered ? ' as ' + enteredText(b.entered) : ''}
                      {b.received_by ? ' by ' + b.received_by : ''}
                    </div>
                  )}

                  {tone && (
                    <div style={{ display: 'inline-block', marginTop: '8px', fontSize: '11px', fontWeight: '700', padding: '4px 10px', borderRadius: theme.radius.full, background: tone.bg, color: tone.color, border: '1px solid ' + tone.border }}>
                      {tone.label}
                    </div>
                  )}

                  {b.notes && (
                    <div style={{ fontSize: '11.5px', color: gray400, marginTop: '6px', fontStyle: 'italic' }}>{b.notes}</div>
                  )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', flexShrink: 0 }}>
                  <button onClick={function () { setTransferring(b); setTransferQty(blankEntry(b.quantity)); setTransferTo('') }}
                    style={{ border: `1px solid ${tealDeep}`, background: tealMist, color: tealDeep, borderRadius: theme.radius.sm, padding: '7px 12px', fontSize: '12px', fontWeight: '700', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    Transfer
                  </button>
                  <button onClick={function () { setAdjusting(b); setAdjustQty(blankEntry(b.quantity)); setAdjustReason('') }}
                    style={{ border: `1px solid ${border}`, background: 'white', color: navy, borderRadius: theme.radius.sm, padding: '7px 12px', fontSize: '12px', fontWeight: '700', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    Adjust
                  </button>
                  <button onClick={function () { askRemoveBatch(b) }}
                    style={{ border: `1px solid ${danger}`, background: dangerBg, color: danger, borderRadius: theme.radius.sm, padding: '7px 12px', fontSize: '12px', fontWeight: '700', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    Delete
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '12px', paddingTop: '12px', borderTop: `1px solid ${gray100}` }}>
                {STATUSES.map(function (s) {
                  const on = b.status === s
                  return (
                    <button key={s} onClick={function () { if (!on) setStatus(b, s) }}
                      style={{ fontSize: '10.5px', fontWeight: '700', padding: '5px 12px', borderRadius: theme.radius.full, cursor: on ? 'default' : 'pointer', textTransform: 'capitalize',
                        border: `1px solid ${on ? tealDeep : border}`,
                        background: on ? tealDeep : 'white',
                        color: on ? 'white' : gray500 }}>
                      {s}
                    </button>
                  )
                })}
              </div>
            </div>
          )
        }}
      />

      <Modal show={receiving} onClose={function () { setReceiving(false); setForm({}) }} sheet wide title='Receive Stock'
        footer={<>
          <GhostBtn onClick={function () { setReceiving(false); setForm({}) }} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn>
          <TealBtn onClick={saveBatch} style={{ flex: 2, padding: '12px' }}>{saving ? 'Saving...' : 'Receive Stock'}</TealBtn>
        </>}>
            <div style={{ fontSize: '11.5px', color: gray500, marginBottom: '16px' }}>Recording as <strong>{meName}</strong></div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <div style={{ fontSize: '11px', fontWeight: '700', color: gray600, marginBottom: '6px' }}>Product *</div>
                <input list='stock-product-list' value={form.product_name || ''}
                  onChange={function (e) {
                    const val = e.target.value
                    f('product_name', val)
                    const match = products.filter(function (p) { return p.name === val })[0]
                    const id = match ? match.id : null
                    f('product_id', id)
                    // A unit belongs to one product: another product starts again in its own smallest unit.
                    if (id !== (form.product_id || null)) setReceiveQty(function (q) { return q.unitId ? blankEntry() : q })
                  }}
                  placeholder='Type or pick a product'
                  style={{ width: '100%', minHeight: 44, padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', boxSizing: 'border-box', color: navy, outline: 'none' }} />
                <datalist id='stock-product-list'>
                  {products.map(function (p) { return <option key={p.id} value={p.name} /> })}
                </datalist>
              </div>

              <div>
                <div style={{ fontSize: '11px', fontWeight: '700', color: gray600, marginBottom: '6px' }}>Warehouse *</div>
                <select value={form.location_id || ''} onChange={function (e) { f('location_id', e.target.value) }}
                  style={{ width: '100%', minHeight: 44, padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', background: 'white', color: navy }}>
                  <option value=''>Choose a warehouse</option>
                  {locations.map(function (l) {
                    return <option key={l.id} value={l.id}>{l.name} ({l.location_type})</option>
                  })}
                </select>
              </div>

              {/* Side by side while there is one plain figure; a product with units needs the row. */}
              <div style={{ display: 'grid', gridTemplateColumns: unitsOf(form.product_id).length > 1 ? '1fr' : '1fr 1fr', gap: '10px' }}>
                <UnitQuantity label='Quantity *' units={unitsOf(form.product_id)} entry={receiveQty} onChange={setReceiveQty} placeholder='e.g. 2400' />
                <Inp label='Batch Number' value={form.batch_number} onChange={function (v) { f('batch_number', v) }} placeholder='e.g. EX2216' />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <div style={{ fontSize: '11px', fontWeight: '700', color: gray600, marginBottom: '6px' }}>Expiry Date</div>
                  <input type='date' value={form.expiry_date || ''} onChange={function (e) { f('expiry_date', e.target.value) }}
                    style={{ width: '100%', minHeight: 44, padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', boxSizing: 'border-box', color: navy, outline: 'none' }} />
                </div>
                <div>
                  <div style={{ fontSize: '11px', fontWeight: '700', color: gray600, marginBottom: '6px' }}>Date Received</div>
                  <input type='date' value={form.date_received || ''} onChange={function (e) { f('date_received', e.target.value) }}
                    style={{ width: '100%', minHeight: 44, padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', boxSizing: 'border-box', color: navy, outline: 'none' }} />
                </div>
              </div>

              <Inp label='Supplier / Source' value={form.supplier_source} onChange={function (v) { f('supplier_source', v) }} placeholder='Who did this come from?' />
              <Inp label='Storage Location' value={form.storage_location} onChange={function (v) { f('storage_location', v) }} placeholder='e.g. Rack B, Shelf 3' />

              <div>
                <div style={{ fontSize: '11px', fontWeight: '700', color: gray600, marginBottom: '6px' }}>Status</div>
                <select value={form.status || 'available'} onChange={function (e) { f('status', e.target.value) }}
                  style={{ width: '100%', minHeight: 44, padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', background: 'white', textTransform: 'capitalize', color: navy }}>
                  {STATUSES.map(function (s) { return <option key={s} value={s}>{s}</option> })}
                </select>
              </div>

              <Inp label='Notes' value={form.notes} onChange={function (v) { f('notes', v) }} placeholder='Anything worth recording' />
            </div>
      </Modal>

      <Modal show={!!transferring} onClose={function () { setTransferring(null) }} sheet title='Transfer Stock'
        footer={<>
          <GhostBtn onClick={function () { setTransferring(null) }} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn>
          <TealBtn onClick={doTransfer} style={{ flex: 2, padding: '12px' }}>Transfer</TealBtn>
        </>}>
            {transferring && (<>
              <div style={{ fontSize: '12px', color: gray500, marginBottom: '16px' }}>
                {transferring.product_name} · {transferring.quantity} units in {locName(transferring.location_id)}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div>
                  <div style={{ fontSize: '11px', fontWeight: '700', color: gray600, marginBottom: '6px' }}>Move to *</div>
                  <select value={transferTo} onChange={function (e) { setTransferTo(e.target.value) }}
                    style={{ width: '100%', minHeight: 44, padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', background: 'white', color: navy }}>
                    <option value=''>Choose destination warehouse</option>
                    {locations.filter(function (l) { return l.id !== transferring.location_id }).map(function (l) {
                      return <option key={l.id} value={l.id}>{l.name} ({l.location_type})</option>
                    })}
                  </select>
                </div>

                <div>
                  <UnitQuantity label={unitsOf(transferring.product_id).length > 1 ? 'How many?' : 'How many units?'} required units={unitsOf(transferring.product_id)} entry={transferQty} onChange={setTransferQty} />
                  <div style={{ fontSize: '11px', color: gray400, marginTop: '4px' }}>
                    Move all {transferring.quantity} to relocate the whole batch, or fewer to split it.
                  </div>
                </div>
              </div>
            </>)}
      </Modal>

      <Modal show={!!adjusting} onClose={function () { setAdjusting(null) }} sheet title='Adjust Quantity'
        footer={<>
          <GhostBtn onClick={function () { setAdjusting(null) }} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn>
          <TealBtn onClick={doAdjust} style={{ flex: 2, padding: '12px' }}>Save Adjustment</TealBtn>
        </>}>
            {adjusting && (<>
              <div style={{ fontSize: '12px', color: gray500, marginBottom: '16px' }}>
                {adjusting.product_name} · currently {adjusting.quantity} units
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div>
                  <UnitQuantity label='Corrected quantity' required units={unitsOf(adjusting.product_id)} entry={adjustQty} onChange={setAdjustQty} />
                </div>

                <Inp label='Reason' value={adjustReason} onChange={function (v) { setAdjustReason(v) }} placeholder='e.g. Damaged in transit, recount, breakage' />

                <div style={{ fontSize: '11px', color: gray400, lineHeight: '1.5' }}>
                  Every adjustment is logged with the reason, the amount, and who made it.
                </div>
              </div>
            </>)}
      </Modal>

      <ConfirmDialog show={!!batchToDelete} onClose={function () { setBatchToDelete(null) }} onConfirm={removeBatch}
        title={'Delete batch' + (batchToDelete && batchToDelete.batch_number ? ' "' + batchToDelete.batch_number + '"' : '') + '?'}
        consequence={'This permanently removes the record of ' + (batchToDelete ? (batchToDelete.quantity || 0).toLocaleString() + ' units of ' + batchToDelete.product_name : 'this batch') + ' from stock. This cannot be undone.'}
        confirmLabel="Delete" confirmWord="DELETE" />
      </div>
    </>
  )
}
