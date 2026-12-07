import { useState, useEffect } from 'react'
import {
  ClipboardList, PackageX, MessageSquare, FileText, Plus, Printer, CheckCircle, Search, X, Zap,
} from 'lucide-react'
import { demandRepository } from './repositories'
import { savedLines, badCostLines, lineTotal, requisitionTotal, toSavedLine, NO_COST } from './requisitionLines'
import {
  OUT_OF_STOCK, CUSTOMER_REQUEST, REQUISITION, isEditable, canDeleteDemand, lockedReason, isStaleRefusal, demandErrorMessage,
  normName, outOfStockForm, outOfStockFields, customerRequestForm, customerRequestFields, requisitionForm, deleteLabel,
} from './demandRecords'
import DemandRowActions from './components/DemandRowActions'
import { useClients } from '../../hooks/queries'
import ClientsLoadNote from '../clients/components/ClientsLoadNote'
import { fmt, nowStr } from '../../lib/utils'
import { theme } from '../../styles/theme'
import { Card, StatCard, SectionHead, Modal, ConfirmDialog, Pill, Inp, Textarea, GhostBtn, TealBtn, Loading, Empty, ErrorState, useToast, Toast } from '../../components/ui'

const { tealDeep, tealMist, navy, gray600, gray500, gray400, gray100, border, danger, success, bg } = theme

// Stable identity for list rows — index keys would remount inputs when rows
// are added/removed (and lose focus), so every generated row carries a _uid.
let uidSeed = 0
const uid = () => 'itm-' + Date.now().toString(36) + '-' + (++uidSeed)

const blankItem = () => ({ _uid: uid(), product_name: '', quantity: '', cost: '', unit: 'unit' })

const TABS = [
  ['out', PackageX, 'Out of Stock'],
  ['requests', MessageSquare, 'Customer Requests'],
  ['reqs', FileText, 'Requisitions'],
]

const parseQty = v => { const n = parseFloat(String(v).replace(/,/g, '')); return isFinite(n) ? n : 0 }

export default function Demand({ brand, role, perms, products }) {
  const [tab, setTab] = useState('out')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [outItems, setOutItems] = useState([])
  const [requests, setRequests] = useState([])
  const [requisitions, setRequisitions] = useState([])
  // Shared, cached client list (React Query): one download for every page that
  // picks a client, instead of each page fetching all clients and hiding failures.
  const clientsQuery = useClients(brand?.id)
  const clients = clientsQuery.data || []

  // Out-of-stock form (manual); editingOut is the record being edited, null when logging a new one.
  const [showOut, setShowOut] = useState(false)
  const [outForm, setOutForm] = useState({ product_name: '' })
  const [savingOut, setSavingOut] = useState(false)
  const [editingOut, setEditingOut] = useState(null)

  // Out-of-stock generation from inventory
  const [showGen, setShowGen] = useState(false)
  const [genRows, setGenRows] = useState([])
  const [savingGen, setSavingGen] = useState(false)

  // Customer request form
  const [showReq, setShowReq] = useState(false)
  const [reqForm, setReqForm] = useState({})
  const [savingReq, setSavingReq] = useState(false)
  const [editingReq, setEditingReq] = useState(null)

  // Requisition form
  const [showReqs, setShowReqs] = useState(false)
  const [reqsForm, setReqsForm] = useState({ items: [blankItem()] })
  const [savingReqs, setSavingReqs] = useState(false)
  const [editingReqs, setEditingReqs] = useState(null)

  // Delete confirmation: { kind, record } while asking.
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const canDelete = canDeleteDemand(role, perms)

  const { msg, type, actionLabel, onAction, show: showToast } = useToast()

  useEffect(() => { load() }, [brand?.id])

  async function load() {
    setLoading(true)
    try {
      const [o, r, q] = await Promise.all([
        demandRepository.getOutOfStock(brand.id),
        demandRepository.getCustomerRequests(brand.id),
        demandRepository.getRequisitions(brand.id),
      ])
      setOutItems(o || []); setRequests(r || []); setRequisitions(q || []); setLoadError('')
    } catch (e) { setLoadError('Could not load demand. Check your connection and try again.') }
    setLoading(false)
  }

  // A refused edit or delete: say why, and when the record changed meanwhile, close the form and show the list as it is.
  function refused(e, fallback, close) {
    showToast(demandErrorMessage(e, fallback), { type: 'error' })
    if (isStaleRefusal(e)) { close?.(); load() }
  }

  // ---- Out of stock ----
  function closeOut() { setShowOut(false); setOutForm({ product_name: '' }); setEditingOut(null) }

  function openEditOut(item) {
    setOutForm(outOfStockForm(item)); setEditingOut(item); setShowOut(true)
  }

  async function saveOut() {
    if (savingOut) return
    if (!outForm.product_name.trim()) { showToast('Enter the product name.', { type: 'warning' }); return }
    setSavingOut(true)
    try {
      const fields = outOfStockFields(outForm, products, editingOut)
      if (editingOut) {
        await demandRepository.updateOutOfStock(editingOut.id, fields)
        showToast(fields.product_name + ' updated.', { type: 'success' })
      } else {
        await demandRepository.addOutOfStock({ business_id: brand.id, ...fields, created_by: role || null })
        showToast('Logged in the out-of-stock book!', { type: 'success' })
      }
      closeOut(); load()
    } catch (e) { refused(e, e.message || 'Could not save. Please try again.', closeOut) }
    setSavingOut(false)
  }

  // Generate out-of-stock rows straight from inventory (stock <= 0), skipping
  // products that already have an open entry.
  function openGenerate() {
    const logged = new Set(
      outItems
        .filter(i => i.status !== 'fulfilled')
        .map(i => i.product_id || 'p:' + normName(i.product_name))
    )
    const rows = (products || [])
      .filter(p => (p.category || '') !== 'Services' && Number(p.stock) <= 0)
      .filter(p => !logged.has(p.id))
      .map(p => ({
        _uid: uid(), product_id: p.id, product_name: p.name || '',
        quantity_needed: '', target_price: '', supplier_notes: '', notes: '',
      }))
    if (rows.length === 0) { showToast('No new out-of-stock items in inventory.', { type: 'info' }); return }
    setGenRows(rows)
    setShowGen(true)
  }

  const setGenRow = (u, patch) => setGenRows(rows => rows.map(r => (r._uid === u ? { ...r, ...patch } : r)))

  async function saveGenerated() {
    const valid = genRows.filter(r => r.product_name.trim())
    if (valid.length === 0) { showToast('No valid items to log.', { type: 'warning' }); return }
    setSavingGen(true)
    let saved = 0
    for (const r of valid) {
      try {
        await demandRepository.addOutOfStock({
          business_id: brand.id,
          product_id: r.product_id || null,
          product_name: r.product_name.trim(),
          quantity_needed: r.quantity_needed || '',
          target_price: r.target_price ? parseFloat(r.target_price) : null,
          supplier_notes: r.supplier_notes || '',
          notes: r.notes || '',
          created_by: role || null,
        })
        saved++
      } catch (e) { showToast(e.message || 'Could not save items. Please try again.', { type: 'error' }) }
    }
    setSavingGen(false)
    setShowGen(false)
    load()
    if (saved > 0) showToast(saved + ' out-of-stock item(s) logged!', { type: 'success' })
  }

  async function fulfillOut(item) {
    try {
      await demandRepository.updateOutOfStock(item.id, { status: 'fulfilled', fulfilled_at: new Date().toISOString() })
      showToast(item.product_name + ' marked as fulfilled', { type: 'success' })
      load()
    } catch (e) { refused(e, 'Could not update. Please try again.') }
  }

  // ---- Customer requests ----
  function pickClient(name) {
    const c = clients.find(x => x.full_name === name)
    setReqForm(p => ({ ...p, client_name: name, client_id: c?.id || null, phone: c?.phone || p.phone || '' }))
  }

  function closeReq() { setShowReq(false); setReqForm({}); setEditingReq(null) }

  function openEditReq(r) {
    setReqForm(customerRequestForm(r)); setEditingReq(r); setShowReq(true)
  }

  async function saveReq() {
    if (savingReq) return
    if (!reqForm.product_name?.trim()) { showToast('Enter the product the customer asked for.', { type: 'warning' }); return }
    setSavingReq(true)
    try {
      const fields = customerRequestFields(reqForm)
      if (editingReq) {
        await demandRepository.updateCustomerRequest(editingReq.id, fields)
        showToast('Request updated.', { type: 'success' })
      } else {
        await demandRepository.addCustomerRequest({ business_id: brand.id, ...fields })
        showToast('Request logged! Fulfil it when stock arrives.', { type: 'success' })
      }
      closeReq(); load()
    } catch (e) { refused(e, 'Could not save. Please try again.', closeReq) }
    setSavingReq(false)
  }

  async function fulfillReq(r) {
    try {
      await demandRepository.updateCustomerRequest(r.id, { status: 'fulfilled' })
      showToast('Request marked as fulfilled!', { type: 'success' })
      load()
    } catch (e) { refused(e, 'Could not update. Please try again.') }
  }

  // ---- Requisitions ----
  // A line needs only a product name; its unit cost is optional (requisitionLines.js).
  const validReqItems = savedLines(reqsForm.items)
  const { total: reqTotal, missing: reqMissingCost } = requisitionTotal(reqsForm.items, parseQty)

  // Merge open out-of-stock entries + open customer requests into one list of
  // requisition lines, with duplicate products combined (quantities summed,
  // target price carried over when present). Editing happens in the modal.
  function openGenerateRequisition() {
    const map = new Map()
    const add = (name, qtyText, cost) => {
      const key = normName(name)
      if (!key) return
      const cur = map.get(key) || { product_name: name.trim(), quantity: 0, cost: '', unit: 'unit' }
      cur.quantity += parseQty(qtyText)
      if (cost) cur.cost = String(cost)
      map.set(key, cur)
    }
    outItems.filter(i => i.status !== 'fulfilled').forEach(i => add(i.product_name, i.quantity_needed, i.target_price))
    requests.filter(r => r.status !== 'fulfilled').forEach(r => add(r.product_name, r.quantity, ''))
    const items = [...map.values()].map(i => ({
      _uid: uid(), product_name: i.product_name,
      quantity: i.quantity > 0 ? String(i.quantity) : '',
      cost: i.cost, unit: i.unit,
    }))
    if (items.length === 0) { showToast('Nothing is open to order. Log an out of stock item or a customer request first.', { type: 'info' }); return }
    setReqsForm({ supplier: '', items, notes: '' })
    setShowReqs(true)
  }

  function closeReqs() { setShowReqs(false); setReqsForm({ items: [blankItem()] }); setEditingReqs(null) }

  function openEditReqs(r) {
    const form = requisitionForm(r, reqItemsOf(r), uid)
    setReqsForm(form.items.length ? form : { ...form, items: [blankItem()] }); setEditingReqs(r); setShowReqs(true)
  }

  async function saveReqs() {
    if (savingReqs) return
    if (!reqsForm.supplier?.trim()) { showToast('Enter the supplier name.', { type: 'warning' }); return }
    if (validReqItems.length === 0) { showToast('Add at least one item with a product name.', { type: 'warning' }); return }
    const badCost = badCostLines(reqsForm.items)
    if (badCost.length) { showToast('The cost of ' + badCost.join(', ') + ' is not a number. Correct it, or leave it blank.', { type: 'warning' }); return }
    setSavingReqs(true)
    try {
      const saved = { supplier_name: reqsForm.supplier.trim(), note: reqsForm.notes || '', items: validReqItems.map(toSavedLine) }
      if (editingReqs) {
        await demandRepository.editRequisition({ id: editingReqs.id, ...saved })
        showToast('Requisition updated.', { type: 'success' })
      } else {
        await demandRepository.addRequisition({ business_id: brand.id, ...saved })
        showToast('Requisition saved! Print or mark as sent when ready.', { type: 'success' })
      }
      closeReqs(); load()
    } catch (e) { refused(e, e.message || 'Could not save requisition. Please try again.', closeReqs) }
    setSavingReqs(false)
  }

  async function markSent(r) {
    try {
      await demandRepository.updateRequisition(r.id, { status: 'sent' })
      showToast('Requisition marked as sent to ' + r.supplier_name, { type: 'success' })
      load()
    } catch (e) { refused(e, 'Could not update. Please try again.') }
  }

  // ---- Delete (any of the three) ----
  async function confirmDelete() {
    if (!deleteTarget || deleting) return
    const { kind, record } = deleteTarget
    setDeleting(true)
    try {
      await demandRepository.deleteRecord(kind, record.id)
      showToast(kind === REQUISITION ? 'Requisition deleted.' : kind === CUSTOMER_REQUEST ? 'Request deleted.' : record.product_name + ' removed from the out-of-stock book.', { type: 'success' })
      load()
    } catch (e) { refused(e, 'Could not delete. Please try again.') }
    setDeleting(false)
    setDeleteTarget(null)
  }

  // `items` is an array from the normalized read; legacy string payloads
  // (pre-fix saves) are parsed defensively.
  const reqItemsOf = r => (Array.isArray(r?.items) ? r.items : (() => { try { return JSON.parse(r?.items || '[]') } catch (e) { return [] } })())
  const reqTotalOf = r => requisitionTotal(reqItemsOf(r), parseQty).total

  function printRequisition(r) {
    const items = reqItemsOf(r)
    const rows = items.map((i, idx) => (
      '<tr>' +
      '<td>' + (idx + 1) + '</td>' +
      '<td>' + (i.product_name || '') + '</td>' +
      '<td>' + (i.quantity || '') + ' ' + (i.unit || '') + '</td>' +
      '<td align="right">' + (lineTotal(i, parseQty) == null ? NO_COST : fmt(i.cost)) + '</td>' +
      '<td align="right">' + (lineTotal(i, parseQty) == null ? NO_COST : fmt(lineTotal(i, parseQty))) + '</td>' +
      '</tr>'
    )).join('')
    const w = window.open('', '_blank', 'width=760,height=600')
    w.document.write(
      '<html><head><title>Requisition ' + r.supplier_name + '</title>' +
      '<style>body{font-family:Arial,Helvetica,sans-serif;padding:32px;color:#0f172a}' +
      'h1{font-size:22px;margin:0}h2{font-size:16px;color:#555;font-weight:600;margin:4px 0 0}' +
      '.meta{margin:20px 0;font-size:13px;color:#555}' +
      'table{width:100%;border-collapse:collapse;margin-top:8px;font-size:13px}' +
      'th{background:#f1f5f9;text-align:left;padding:9px 10px;font-size:11px;text-transform:uppercase;letter-spacing:0.4px;color:#64748b}' +
      'td{padding:8px 10px;border-bottom:1px solid #e2e8f0}' +
      '.total{font-size:14px;font-weight:700;margin-top:14px}' +
      '.notes{margin-top:18px;font-size:12px;color:#555}' +
      '.print{margin-top:26px;text-align:right}' +
      '</style></head><body>' +
      '<h1>Requisition</h1><h2>' + (brand?.name || '') + '</h2>' +
      '<div class="meta">Supplier: <strong>' + (r.supplier_name || '') + '</strong><br/>Date: ' + (r.created_at ? new Date(r.created_at).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) : nowStr()) + '<br/>Status: ' + r.status + '</div>' +
      '<table><thead><tr><th>#</th><th>Product</th><th>Quantity</th><th align="right">Unit Cost</th><th align="right">Total</th></tr></thead><tbody>' +
      rows +
      '</tbody></table>' +
      '<div class="total">Grand Total: ' + fmt(reqTotalOf(r)) + '</div>' +
      (r.note ? '<div class="notes">Notes: ' + r.note + '</div>' : '') +
      '<div class="print"><em>Generated by CareHub</em></div>' +
      '<script>window.onload = function(){ window.print() }</script>' +
      '</body></html>'
    )
    w.document.close()
    setTimeout(() => { w.focus(); w.print() }, 500)
  }

  const deleteText = deleteTarget ? deleteLabel(deleteTarget.kind, deleteTarget.record, deleteTarget.kind === REQUISITION ? reqItemsOf(deleteTarget.record).length : 0) : null

  const openOut = outItems.filter(i => i.status !== 'fulfilled').length
  const openReq = requests.filter(r => r.status !== 'fulfilled').length
  const draftReqs = requisitions.filter(r => r.status !== 'sent').length
  const totalOrdered = requisitions.reduce((s, r) => s + reqTotalOf(r), 0)

  const sectionBtn = tab === 'reqs' ? '+ New Requisition' : tab === 'requests' ? '+ Log Request' : '+ Log Item'
  const sectionExtra = tab === 'out'
    ? { label: 'Generate Out-of-Stock', icon: <Zap size={13} />, onClick: openGenerate }
    : tab === 'reqs'
      ? { label: 'Generate Requisition', icon: <Zap size={13} />, onClick: openGenerateRequisition }
      : null

  return (
    <div>
      <SectionHead title='Demand' sub='Out-of-stock book, customer requests and supplier requisitions' btn={sectionBtn} extraBtn={sectionExtra} onBtn={() => { if (tab === 'reqs') setShowReqs(true); else if (tab === 'requests') setShowReq(true); else setShowOut(true) }} />

      <div style={{ display: 'flex', gap: '8px', marginBottom: '20px', flexWrap: 'wrap' }}>
        {TABS.map(([key, Icon, label]) => {
          const on = tab === key
          return (
            <button key={key} onClick={() => setTab(key)}
              style={{ display: 'flex', alignItems: 'center', gap: '7px', padding: '8px 16px', borderRadius: theme.radius.full, border: `1px solid ${on ? tealDeep : border}`, cursor: 'pointer', fontSize: '13px', fontWeight: '700', background: on ? tealDeep : 'white', color: on ? 'white' : gray600 }}>
              <Icon size={15} /> {label}
            </button>
          )
        })}
      </div>

      {tab === 'out' && (
        <div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: '12px', marginBottom: '20px' }}>
            <StatCard icon={<PackageX />} label='Open Items' value={openOut} alert={openOut > 0} />
            <StatCard icon={<CheckCircle />} label='Fulfilled' value={outItems.length - openOut} />
          </div>
          {loading ? <Loading /> : loadError ? <ErrorState message={loadError} onRetry={load} /> : outItems.length === 0 ? (
            <Empty icon={<PackageX size={40} />} message='No out-of-stock items logged' action='+ Log Item' onAction={() => setShowOut(true)} />
          ) : (
            <Card>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ borderBottom: `1px solid ${border}`, background: theme.gray50 }}>
                      {['Product', 'Qty Needed', 'Target Price', 'Notes', 'Logged By', 'Logged', 'Status', 'Action'].map(h => (
                        <th key={h} style={{ padding: '12px 14px', textAlign: 'left', fontSize: '11px', fontWeight: '700', color: gray400, textTransform: 'uppercase', whiteSpace: 'nowrap' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {outItems.map(i => (
                      <tr key={i.id} style={{ borderBottom: `1px solid ${gray100}`, background: i.status !== 'fulfilled' ? '#fff8f3' : 'white' }}>
                        <td style={{ padding: '12px 14px', fontWeight: '700', fontSize: '13px', color: navy }}>{i.product_name}</td>
                        <td style={{ padding: '12px 14px', fontSize: '12px', color: gray600 }}>{i.quantity_needed || 'Not set'}</td>
                        <td style={{ padding: '12px 14px', fontSize: '12px', color: gray600 }}>{i.target_price ? fmt(i.target_price) : 'Not set'}</td>
                        <td style={{ padding: '12px 14px', fontSize: '12px', color: gray500, maxWidth: '160px' }}>{i.supplier_notes || i.notes || 'Not set'}</td>
                        <td style={{ padding: '12px 14px', fontSize: '12px', color: gray500 }}>{i.created_by || 'Not set'}</td>
                        <td style={{ padding: '12px 14px', fontSize: '12px', color: gray400 }}>{i.created_at?.slice(0, 10) || 'Not set'}</td>
                        <td style={{ padding: '12px 14px' }}><Pill label={i.status} type={i.status === 'fulfilled' ? 'green' : 'red'} /></td>
                        <td style={{ padding: '12px 14px' }}>
                          <DemandRowActions name={i.product_name} editable={isEditable(OUT_OF_STOCK, i)} canDelete={canDelete}
                            busy={deleting} lockedReason={lockedReason(OUT_OF_STOCK, i)}
                            onEdit={() => openEditOut(i)} onDelete={() => setDeleteTarget({ kind: OUT_OF_STOCK, record: i })}>
                            {i.status !== 'fulfilled' && <button onClick={() => fulfillOut(i)} style={{ padding: '6px 12px', borderRadius: theme.radius.sm, border: 'none', background: tealDeep, color: 'white', fontWeight: '700', fontSize: '11px', cursor: 'pointer', whiteSpace: 'nowrap' }}>Fulfilled</button>}
                          </DemandRowActions>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      )}

      {tab === 'requests' && (
        <div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: '12px', marginBottom: '20px' }}>
            <StatCard icon={<MessageSquare />} label='Open Requests' value={openReq} alert={openReq > 0} />
            <StatCard icon={<CheckCircle />} label='Fulfilled' value={requests.length - openReq} />
          </div>
          {loading ? <Loading /> : loadError ? <ErrorState message={loadError} onRetry={load} /> : requests.length === 0 ? (
            <Empty icon={<MessageSquare size={40} />} message='No customer requests yet' action='+ Log Request' onAction={() => setShowReq(true)} />
          ) : (
            <Card>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ borderBottom: `1px solid ${border}`, background: theme.gray50 }}>
                      {['Product', 'Customer', 'Phone', 'Qty', 'Notes', 'Status', 'Logged', 'Action'].map(h => (
                        <th key={h} style={{ padding: '12px 14px', textAlign: 'left', fontSize: '11px', fontWeight: '700', color: gray400, textTransform: 'uppercase', whiteSpace: 'nowrap' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {requests.map(r => (
                      <tr key={r.id} style={{ borderBottom: `1px solid ${gray100}`, background: r.status !== 'fulfilled' ? '#fff8f3' : 'white' }}>
                        <td style={{ padding: '12px 14px', fontWeight: '700', fontSize: '13px', color: navy }}>{r.product_name}</td>
                        <td style={{ padding: '12px 14px', fontSize: '13px', color: gray600 }}>{r.client_name || 'Walk-in'}</td>
                        <td style={{ padding: '12px 14px', fontSize: '12px', color: gray500 }}>{r.phone || 'Not set'}</td>
                        <td style={{ padding: '12px 14px', fontSize: '12px', color: gray500 }}>{r.quantity || 'Not set'}</td>
                        <td style={{ padding: '12px 14px', fontSize: '12px', color: gray500, maxWidth: '160px' }}>{r.notes || 'Not set'}</td>
                        <td style={{ padding: '12px 14px' }}><Pill label={r.status} type={r.status === 'fulfilled' ? 'green' : 'amber'} /></td>
                        <td style={{ padding: '12px 14px', fontSize: '12px', color: gray400 }}>{r.created_at?.slice(0, 10) || 'Not set'}</td>
                        <td style={{ padding: '12px 14px' }}>
                          <DemandRowActions name={'the request for ' + r.product_name} editable={isEditable(CUSTOMER_REQUEST, r)} canDelete={canDelete}
                            busy={deleting} lockedReason={lockedReason(CUSTOMER_REQUEST, r)}
                            onEdit={() => openEditReq(r)} onDelete={() => setDeleteTarget({ kind: CUSTOMER_REQUEST, record: r })}>
                            {r.status !== 'fulfilled' && <button onClick={() => fulfillReq(r)} style={{ padding: '6px 12px', borderRadius: theme.radius.sm, border: 'none', background: tealDeep, color: 'white', fontWeight: '700', fontSize: '11px', cursor: 'pointer', whiteSpace: 'nowrap' }}>Fulfilled</button>}
                          </DemandRowActions>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      )}

      {tab === 'reqs' && (
        <div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: '12px', marginBottom: '20px' }}>
            <StatCard icon={<FileText />} label='Drafts' value={draftReqs} />
            <StatCard icon={<CheckCircle />} label='Sent to Supplier' value={requisitions.length - draftReqs} />
            <StatCard icon={<ClipboardList />} label='Total Ordered' value={fmt(totalOrdered)} />
          </div>
          {loading ? <Loading /> : loadError ? <ErrorState message={loadError} onRetry={load} /> : requisitions.length === 0 ? (
            <Empty icon={<FileText size={40} />} message='No requisitions yet' action='+ New Requisition' onAction={() => setShowReqs(true)} />
          ) : (
            <Card>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ borderBottom: `1px solid ${border}`, background: theme.gray50 }}>
                      {['Supplier', 'Items', 'Total', 'Status', 'Created', 'Actions'].map(h => (
                        <th key={h} style={{ padding: '12px 14px', textAlign: 'left', fontSize: '11px', fontWeight: '700', color: gray400, textTransform: 'uppercase', whiteSpace: 'nowrap' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {requisitions.map(r => {
                      const items = reqItemsOf(r)
                      return (
                        <tr key={r.id} style={{ borderBottom: `1px solid ${gray100}` }}>
                          <td style={{ padding: '12px 14px', fontWeight: '700', fontSize: '13px', color: navy }}>
                            {r.supplier_name}
                            <div style={{ fontWeight: '400', fontSize: '11px', color: gray400, marginTop: '2px' }}>{items.map(i => i.product_name).join(', ')}</div>
                          </td>
                          <td style={{ padding: '12px 14px', fontSize: '13px', color: gray600 }}>{items.length} item(s)</td>
                          <td style={{ padding: '12px 14px', fontSize: '13px', fontWeight: '700', color: navy }}>{fmt(reqTotalOf(r))}</td>
                          <td style={{ padding: '12px 14px' }}><Pill label={r.status} type={r.status === 'sent' ? 'green' : 'amber'} /></td>
                          <td style={{ padding: '12px 14px', fontSize: '12px', color: gray400 }}>{r.created_at?.slice(0, 10) || 'Not set'}</td>
                          <td style={{ padding: '12px 14px' }}>
                            <DemandRowActions name={'the requisition to ' + r.supplier_name} editable={isEditable(REQUISITION, r)} canDelete={canDelete}
                              busy={deleting} lockedReason={lockedReason(REQUISITION, r)}
                              onEdit={() => openEditReqs(r)} onDelete={() => setDeleteTarget({ kind: REQUISITION, record: r })}>
                              <button onClick={() => printRequisition(r)} title='Print or save as PDF' style={{ display: 'flex', alignItems: 'center', gap: '5px', padding: '6px 12px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: gray600, fontWeight: '700', fontSize: '11px', cursor: 'pointer' }}><Printer size={12} /> PDF</button>
                              {r.status !== 'sent' && <button onClick={() => markSent(r)} style={{ padding: '6px 12px', borderRadius: theme.radius.sm, border: 'none', background: tealDeep, color: 'white', fontWeight: '700', fontSize: '11px', cursor: 'pointer' }}>Mark sent</button>}
                            </DemandRowActions>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* Log out-of-stock item */}
      <Modal show={showOut} onClose={closeOut} title={editingOut ? 'Edit Out-of-Stock Item' : 'Log Out-of-Stock Item'}
        footer={<><GhostBtn onClick={closeOut} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn><TealBtn onClick={saveOut} disabled={savingOut} style={{ flex: 1, padding: '12px' }}>{savingOut ? 'Saving...' : editingOut ? 'Save Changes' : 'Log Item'}</TealBtn></>}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div>
            <div style={{ fontSize: '11px', fontWeight: '700', color: gray600, marginBottom: '6px' }}>Product Name *</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '0 14px' }}>
              <Search size={15} color={gray400} style={{ flexShrink: 0 }} />
              <input list='demand-products' value={outForm.product_name} onChange={e => setOutForm(p => ({ ...p, product_name: e.target.value }))} placeholder='Start typing or pick from your inventory...'
                style={{ flex: 1, padding: '10px 0', border: 'none', fontSize: '13px', outline: 'none', background: 'transparent', color: navy, minWidth: 0 }} />
              <datalist id='demand-products'>
                {products.map(p => <option key={p.id} value={p.name} />)}
              </datalist>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <Inp label='Quantity Needed' value={outForm.quantity_needed} onChange={v => setOutForm(p => ({ ...p, quantity_needed: v }))} placeholder='e.g. 20 packs' />
            <Inp label='Target Price (₦, optional)' value={outForm.target_price} onChange={v => setOutForm(p => ({ ...p, target_price: v }))} type='number' placeholder='0' />
          </div>
          <Textarea label='Supplier Notes (optional)' value={outForm.supplier_notes} onChange={v => setOutForm(p => ({ ...p, supplier_notes: v }))} placeholder='Preferred supplier, brand, size...' rows={2} />
          <Textarea label='Notes (optional)' value={outForm.notes} onChange={v => setOutForm(p => ({ ...p, notes: v }))} placeholder='Why it is out, when it ran out...' rows={2} />
        </div>
      </Modal>

      {/* Generate out-of-stock from inventory */}
      <Modal show={showGen} onClose={() => setShowGen(false)} title={'Generate Out-of-Stock (' + genRows.length + ' item' + (genRows.length === 1 ? '' : 's') + ')'} wide
        footer={<><GhostBtn onClick={() => setShowGen(false)} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn><TealBtn onClick={saveGenerated} style={{ flex: 1, padding: '12px' }}>{savingGen ? 'Logging...' : 'Log All Items'}</TealBtn></>}>
        <div style={{ padding: '10px 14px', borderRadius: theme.radius.md, background: bg, fontSize: '12px', color: gray600, marginBottom: '14px' }}>
          Pulled from inventory where stock is 0. Products with an open entry are skipped. Edit any row before logging.
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxHeight: '46vh', overflowY: 'auto' }}>
          {genRows.map(r => (
            <div key={r._uid} style={{ padding: '12px', borderRadius: theme.radius.md, border: `1px solid ${gray100}`, background: bg }}>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: '11px', fontWeight: '700', color: gray500, marginBottom: '4px' }}>Product</div>
                  <input value={r.product_name} onChange={e => setGenRow(r._uid, { product_name: e.target.value })} placeholder='Product name'
                    style={{ width: '100%', boxSizing: 'border-box', padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', outline: 'none', color: navy, background: 'white' }} />
                </div>
                <button onClick={() => setGenRows(rows => rows.filter(x => x._uid !== r._uid))} aria-label={'Remove ' + (r.product_name || 'item')}
                  style={{ width: '34px', height: '34px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: theme.radius.md, border: 'none', background: 'transparent', color: gray400, cursor: 'pointer', marginTop: '18px' }}>
                  <X size={16} />
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginTop: '8px' }}>
                <input value={r.quantity_needed} onChange={e => setGenRow(r._uid, { quantity_needed: e.target.value })} placeholder='Quantity needed e.g. 20 packs' aria-label='Quantity needed'
                  style={{ padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', outline: 'none', color: navy, background: 'white' }} />
                <input value={r.target_price} onChange={e => setGenRow(r._uid, { target_price: e.target.value })} placeholder='Target price (₦)' aria-label='Target price'
                  style={{ padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', outline: 'none', color: navy, background: 'white' }} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginTop: '8px' }}>
                <input value={r.supplier_notes} onChange={e => setGenRow(r._uid, { supplier_notes: e.target.value })} placeholder='Supplier notes' aria-label='Supplier notes'
                  style={{ padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', outline: 'none', color: navy, background: 'white' }} />
                <input value={r.notes} onChange={e => setGenRow(r._uid, { notes: e.target.value })} placeholder='Notes' aria-label='Notes'
                  style={{ padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', outline: 'none', color: navy, background: 'white' }} />
              </div>
            </div>
          ))}
        </div>
      </Modal>

      {/* Log customer request */}
      <Modal show={showReq} onClose={closeReq} title={editingReq ? 'Edit Customer Request' : 'Log Customer Request'}
        footer={<><GhostBtn onClick={closeReq} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn><TealBtn onClick={saveReq} disabled={savingReq} style={{ flex: 1, padding: '12px' }}>{savingReq ? 'Saving...' : editingReq ? 'Save Changes' : 'Log Request'}</TealBtn></>}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div>
            <div style={{ fontSize: '11px', fontWeight: '700', color: gray600, marginBottom: '6px' }}>Customer</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '0 14px' }}>
              <Search size={15} color={gray400} style={{ flexShrink: 0 }} />
              <input list='demand-clients' value={reqForm.client_name || ''} onChange={e => pickClient(e.target.value)} placeholder='Pick a saved client or type a name...'
                style={{ flex: 1, padding: '10px 0', border: 'none', fontSize: '13px', outline: 'none', background: 'transparent', color: navy, minWidth: 0 }} />
              <datalist id='demand-clients'>
                {clients.map(c => <option key={c.id} value={c.full_name} />)}
              </datalist>
              <ClientsLoadNote query={clientsQuery} />
            </div>
          </div>
          <Inp label='Product Requested *' value={reqForm.product_name} onChange={v => setReqForm(p => ({ ...p, product_name: v }))} placeholder='e.g. Augmentin 625mg' required />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <Inp label='Phone' value={reqForm.phone} onChange={v => setReqForm(p => ({ ...p, phone: v }))} placeholder='08012345678' />
            <Inp label='Quantity' value={reqForm.quantity} onChange={v => setReqForm(p => ({ ...p, quantity: v }))} placeholder='e.g. 1 pack' />
          </div>
          <Textarea label='Notes (optional)' value={reqForm.notes} onChange={v => setReqForm(p => ({ ...p, notes: v }))} placeholder='When they need it, how they asked...' rows={2} />
        </div>
      </Modal>

      {/* New requisition */}
      <Modal show={showReqs} onClose={closeReqs} title={editingReqs ? 'Edit Requisition' : 'New Requisition'} wide
        footer={<><GhostBtn onClick={closeReqs} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn><TealBtn onClick={saveReqs} disabled={savingReqs} style={{ flex: 1, padding: '12px' }}>{savingReqs ? 'Saving...' : editingReqs ? 'Save Changes' : 'Save Requisition'}</TealBtn></>}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <Inp label='Supplier Name *' value={reqsForm.supplier} onChange={v => setReqsForm(p => ({ ...p, supplier: v }))} placeholder='e.g. MedSupply Ltd' required />
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
              <span style={{ fontSize: '12px', fontWeight: '700', color: gray500 }}>ITEMS TO ORDER *</span>
              <button onClick={() => setReqsForm(p => ({ ...p, items: [...p.items, blankItem()] }))} style={{ display: 'flex', alignItems: 'center', gap: '4px', padding: '5px 10px', borderRadius: theme.radius.sm, border: 'none', background: tealMist, color: tealDeep, fontWeight: '700', fontSize: '11px', cursor: 'pointer' }}><Plus size={13} /> Add item</button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxHeight: '40vh', overflowY: 'auto' }}>
              {reqsForm.items.map(item => {
                const sub = lineTotal(item, parseQty) || 0
                return (
                  <div key={item._uid} style={{ padding: '12px', borderRadius: theme.radius.md, border: `1px solid ${gray100}`, background: bg }}>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <input value={item.product_name} onChange={e => setReqsForm(p => ({ ...p, items: p.items.map(it => it._uid === item._uid ? { ...it, product_name: e.target.value } : it) }))} placeholder='Product name e.g. Paracetamol 500mg'
                        style={{ flex: 1, minWidth: 0, padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', outline: 'none', color: navy, background: 'white' }} />
                      <input value={item.quantity} onChange={e => setReqsForm(p => ({ ...p, items: p.items.map(it => it._uid === item._uid ? { ...it, quantity: e.target.value } : it) }))} placeholder='Qty'
                        aria-label='Quantity'
                        style={{ width: '64px', padding: '9px 10px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', outline: 'none', color: navy, background: 'white' }} />
                      <input value={item.cost} onChange={e => setReqsForm(p => ({ ...p, items: p.items.map(it => it._uid === item._uid ? { ...it, cost: e.target.value } : it) }))} placeholder='Cost ₦ (optional)' inputMode='decimal'
                        aria-label='Unit cost (optional)'
                        style={{ width: '96px', padding: '9px 10px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', outline: 'none', color: navy, background: 'white' }} />
                      <button onClick={() => setReqsForm(p => ({ ...p, items: p.items.filter(it => it._uid !== item._uid) }))} aria-label={'Remove ' + (item.product_name || 'item')}
                        style={{ width: '34px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: theme.radius.md, border: 'none', background: 'transparent', color: gray400, cursor: 'pointer' }}>
                        <X size={16} />
                      </button>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginTop: '8px' }}>
                      <input value={item.unit} onChange={e => setReqsForm(p => ({ ...p, items: p.items.map(it => it._uid === item._uid ? { ...it, unit: e.target.value } : it) }))} placeholder='unit'
                        aria-label='Unit label'
                        style={{ width: '110px', padding: '6px 10px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, fontSize: '12px', outline: 'none', background: 'white', color: navy }} />
                      <span style={{ fontSize: '12px', fontWeight: '700', color: sub > 0 ? tealDeep : gray400 }}>{sub > 0 ? 'Subtotal: ' + fmt(sub) : 'No cost entered'}</span>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
          <div style={{ padding: '10px 14px', borderRadius: theme.radius.md, background: bg, display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
            <span style={{ color: gray500 }}>Total{reqMissingCost > 0 ? ` (${reqMissingCost} item${reqMissingCost === 1 ? '' : 's'} without a cost)` : ''}</span>
            <span style={{ fontWeight: '900', color: navy }}>{fmt(reqTotal)}</span>
          </div>
          <Textarea label='Notes (optional)' value={reqsForm.notes} onChange={v => setReqsForm(p => ({ ...p, notes: v }))} placeholder='Delivery date, terms...' rows={2} />
        </div>
      </Modal>

      <ConfirmDialog show={!!deleteTarget} onClose={() => { if (!deleting) setDeleteTarget(null) }} onConfirm={confirmDelete}
        title={deleteText?.title || ''} consequence={deleteText?.consequence || ''} confirmLabel={deleting ? 'Deleting...' : 'Delete'} />

      <Toast msg={msg} type={type} actionLabel={actionLabel} onAction={onAction} />
    </div>
  )
}
