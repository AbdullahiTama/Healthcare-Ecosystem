import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { PackageCheck, PackageOpen, Pencil, XCircle } from 'lucide-react'
import { purchaseRepository } from './repositories'
import { orderStatus, receiveLines, initialReceiveEntries, newReceiptKey, editedOrderItems, orderEditProblems, outstandingIn, orderLineCost } from './purchaseOrders'
import { fmt, fmtDate } from '../../lib/utils'
import { lineQty, lineUnitText } from '../../lib/productUnits'
import { businessDate } from '../../lib/businessDay'
import { isMissingObject, refusalMessage } from '../../lib/dbErrors'
import { theme } from '../../styles/theme'
import { Card, Modal, Pill, GhostBtn, TealBtn, RedBtn, Loading, Empty, ErrorState, Inp, Textarea } from '../../components/ui'

const { navy, gray600, gray500, gray400, gray100, gray50, border, danger, tealDeep, warning, warningBg } = theme
const th = { padding: '8px 10px', textAlign: 'left', fontSize: '10px', fontWeight: '700', color: gray400, textTransform: 'uppercase', whiteSpace: 'nowrap', borderBottom: `1px solid ${border}` }
const td = { padding: '8px 10px', fontSize: '12.5px', color: gray600, borderBottom: `1px solid ${gray100}`, verticalAlign: 'top' }
const cell = { width: '100%', minWidth: 70, padding: '7px 9px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, fontSize: '12.5px', color: navy, background: 'white', boxSizing: 'border-box' }
const rowBtn = { padding: '6px 10px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: tealDeep, fontWeight: '700', fontSize: '11px', cursor: 'pointer', whiteSpace: 'nowrap', minHeight: 32, display: 'inline-flex', alignItems: 'center', gap: 4 }
const SCOPES = [['open', 'Awaiting delivery'], ['received', 'Received'], ['cancelled', 'Cancelled'], ['all', 'All']]

export const ordersKey = (brandId, scope) => ['purchase-orders', brandId, scope]

// Purchases → Awaiting delivery: purchases saved before the goods arrived (carehub_20270419). Nothing here is stock,
// spend or a supplier balance until it is received; receiving records the purchase and adds the stock in one step.
// `onReceived(answer)` gets receive_purchase_order's answer so the page can update the shared catalogue and its list.
export default function PurchaseOrders({ brand, role, perms, showToast, onReceived, onRecordNew }) {
  const queryClient = useQueryClient()
  const [scope, setScope] = useState('open')
  const [receiving, setReceiving] = useState(null)
  const [editing, setEditing] = useState(null)
  const [cancelling, setCancelling] = useState(null)
  const canEditPurchases = role === 'Owner' || !!perms?.canEditPurchases
  const query = useQuery({
    queryKey: ordersKey(brand?.id, scope),
    enabled: !!brand?.id,
    queryFn: async () => {
      try { return { available: true, rows: await purchaseRepository.getOrders(brand.id, scope) } }
      catch (e) { if (isMissingObject(e)) return { available: false, rows: [] }; throw e }
    },
  })
  if (query.isError) console.error('[purchases] orders failed to load:', query.error?.message)
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['purchase-orders', brand?.id] })
  const rows = query.data?.rows || []

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <p style={{ margin: 0, fontSize: 12.5, color: gray600, maxWidth: 640, lineHeight: 1.5 }}>
          Purchases saved before the goods arrive. Nothing here is in stock or owed to the supplier yet: receive each delivery when it comes in, in full or in parts.
        </p>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: gray600 }}>
          Show
          <select value={scope} onChange={(e) => setScope(e.target.value)}
            style={{ padding: '8px 10px', minHeight: 36, borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13, fontWeight: 400, background: 'white', color: navy }}>
            {SCOPES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
        </label>
      </div>

      {query.isLoading ? <Loading text='Loading purchases awaiting delivery…' /> : query.isError ? (
        <ErrorState message="We couldn't load the purchases awaiting delivery. Check your connection and try again." onRetry={() => query.refetch()} />
      ) : query.data?.available === false ? (
        <Empty icon={<PackageOpen size={40} />} message='Saving purchases before delivery becomes available once the latest CareHub database update is applied.' />
      ) : rows.length === 0 ? (
        scope === 'open'
          ? <Empty icon={<PackageOpen size={40} />} title='Nothing awaiting delivery' description='In Record Purchase, use "Save as draft (not received)" for goods ordered or invoiced but not yet delivered.' action='+ Record Purchase' onAction={onRecordNew} />
          : <Empty icon={<PackageOpen size={40} />} cause='filtered' message='No purchases with this status.' action='Show awaiting delivery' onAction={() => setScope('open')} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {rows.map((o) => (
            <OrderCard key={o.id} order={o} canEditPurchases={canEditPurchases}
              onReceive={() => setReceiving(o)} onEdit={() => setEditing(o)} onCancel={() => setCancelling(o)} />
          ))}
        </div>
      )}

      {receiving && <ReceiveOrderModal order={receiving} showToast={showToast} onClose={() => setReceiving(null)}
        onDone={(answer) => { setReceiving(null); refresh(); onReceived?.(answer) }} />}
      {editing && <EditOrderModal brand={brand} order={editing} showToast={showToast} onClose={() => setEditing(null)}
        onDone={() => { setEditing(null); refresh() }} onConflict={() => { setEditing(null); refresh() }} />}
      {cancelling && <CancelOrderModal order={cancelling} showToast={showToast} onClose={() => setCancelling(null)}
        onDone={() => { setCancelling(null); refresh() }} />}
    </div>
  )
}

function OrderCard({ order: o, canEditPurchases, onReceive, onEdit, onCancel }) {
  const st = orderStatus(o)
  const open = o.status === 'draft' || o.status === 'partially_received'
  // A partly received purchase is changed only by the Owner or Edit purchases (save_purchase_order checks the same).
  const canChange = open && o.can_manage && (o.status === 'draft' || canEditPurchases)
  return (
    <Card>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: navy }}>{o.supplier_name}</h3>
            <Pill label={st.label} type={st.type} />
          </div>
          <div style={{ fontSize: 12, color: gray500, marginTop: 4 }}>
            Saved {fmtDate(o.created_at)}{o.created_by_name ? ' by ' + o.created_by_name : ''}
            {o.expected_date ? ' · expected ' + fmtDate(o.expected_date) : ''}
            {o.due_date ? ' · payment due ' + fmtDate(o.due_date) : ''}
          </div>
          {o.notes && <div style={{ fontSize: 12, color: gray600, marginTop: 4 }}>{o.notes}</div>}
          {o.status === 'cancelled' && o.cancel_reason && <div style={{ fontSize: 12, color: gray600, marginTop: 4 }}>Cancelled: {o.cancel_reason}</div>}
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: 14, fontWeight: 900, color: navy }}>{fmt(o.total_cost || 0)}</div>
          <div style={{ fontSize: 11.5, color: gray500 }}>{o.received_units} of {o.ordered_units} units received</div>
        </div>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table aria-label={`Items from ${o.supplier_name}`} style={{ width: '100%', borderCollapse: 'collapse', minWidth: 560 }}>
          <thead style={{ background: gray50 }}>
            <tr>{['Item', 'Batch', 'Expiry', 'Ordered', 'Received', 'Still to receive'].map((h) => <th key={h} scope='col' style={th}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {(o.lines || []).map((l) => (
              <tr key={l.id}>
                <td style={{ ...td, color: navy, fontWeight: 700 }}>{l.name}{!l.product_id && <span style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 800, color: gray500, textTransform: 'uppercase' }}>New product</span>}</td>
                <td style={td}>{l.batch || 'Not set'}</td>
                <td style={td}>{l.expiry ? fmtDate(l.expiry) : 'Not set'}</td>
                <td style={td}>{l.ordered}{l.unit && <div style={{ fontSize: 11, color: gray500 }}>{lineUnitText(l)}</div>}</td>
                <td style={td}>{l.received}</td>
                <td style={{ ...td, fontWeight: 800, color: open && l.outstanding > 0 ? navy : gray500 }}>{open ? l.outstanding : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(o.receipts || []).length > 0 && (
        <div style={{ fontSize: 11.5, color: gray500, marginTop: 8 }}>
          {o.receipts.length} deliver{o.receipts.length === 1 ? 'y' : 'ies'} received: {o.receipts.map((r) => (r.supply_date || fmtDate(r.created_at)) + ' (' + fmt(r.total_cost || 0) + ')').join(', ')}
        </div>
      )}
      {open && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <TealBtn onClick={onReceive} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }} aria-label={`Receive delivery from ${o.supplier_name}`}>
            <PackageCheck size={14} aria-hidden='true' /> Receive delivery
          </TealBtn>
          {canChange && <button type='button' onClick={onEdit} style={rowBtn} aria-label={`Edit purchase from ${o.supplier_name}`}><Pencil size={12} aria-hidden='true' /> Edit</button>}
          {o.can_manage && <button type='button' onClick={onCancel} style={{ ...rowBtn, color: danger }} aria-label={`Cancel the rest of the purchase from ${o.supplier_name}`}><XCircle size={12} aria-hidden='true' /> Cancel rest</button>}
        </div>
      )}
    </Card>
  )
}

// What came in: per line the quantity, batch and expiry on the delivery, the supply date and anything paid. One
// reference per dialog, so Receive pressed again after a lost answer returns the receipt already recorded.
export function ReceiveOrderModal({ order, showToast, onClose, onDone }) {
  const [entries, setEntries] = useState(() => initialReceiveEntries(order))
  const [supplyDate, setSupplyDate] = useState(() => businessDate())
  const [paid, setPaid] = useState('')
  const [requestKey] = useState(newReceiptKey)
  const [saving, setSaving] = useState(false)
  const [showErrors, setShowErrors] = useState(false)
  const check = receiveLines(order, entries)
  const offered = (order.lines || []).filter((l) => (Number(l.outstanding) || 0) > 0)
  const set = (id, k, v) => setEntries((prev) => ({ ...prev, [id]: { ...prev[id], [k]: v } }))
  const today = businessDate()
  const dateError = !supplyDate ? 'Enter the date the goods arrived.' : supplyDate > today ? 'The date cannot be in the future.' : ''
  const paidNum = paid === '' ? 0 : Number(paid)
  const paidError = paid !== '' && !(paidNum >= 0) ? 'Enter an amount of 0 or more.' : ''

  async function submit() {
    if (saving) return
    if (check.problem || dateError || paidError) { setShowErrors(true); showToast(check.problem || dateError || paidError, { type: 'warning' }); return }
    setSaving(true)
    try {
      const answer = await purchaseRepository.receiveOrder(order.id, { requestKey, supplyDate, amountPaid: paidNum, lines: check.lines })
      const units = check.lines.reduce((s, l) => s + l.qty, 0)
      console.info('[purchases] order received', { order: order.id, purchase: answer?.receipt?.purchase?.id, units, replayed: !!answer?.replayed })
      showToast(answer?.replayed
        ? 'This delivery was already recorded. Nothing was added twice.'
        : `${units} unit${units === 1 ? '' : 's'} received into Inventory from ${order.supplier_name}.` + (answer?.order?.status === 'received' ? ' Everything on this purchase has now arrived.' : ''),
        { type: 'success', duration: 7000 })
      onDone(answer)
    } catch (e) {
      console.error('[purchases] receive failed:', e?.message)
      showToast(refusalMessage(e, 'The delivery could not be received. Nothing was added; please try again.'), { type: 'error', duration: 10000 })
      setSaving(false)
    }
  }

  return (
    <Modal show onClose={onClose} title={`Receive delivery: ${order.supplier_name}`} wide preventBackdropClose
      footer={<>
        <GhostBtn onClick={onClose} style={{ flex: 1, padding: '12px' }}>Close</GhostBtn>
        <TealBtn onClick={submit} disabled={saving} aria-busy={saving} style={{ flex: 2, padding: '12px', opacity: saving ? 0.7 : 1, cursor: saving ? 'wait' : 'pointer' }}>
          {saving ? 'Receiving...' : 'Receive into Inventory'}
        </TealBtn>
      </>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ fontSize: 12.5, color: gray600, lineHeight: 1.5 }}>
          Enter what actually arrived. The batch and expiry entered here go onto the stock batch and the product in Inventory; leave the expiry empty if the delivery has none.
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
          <Inp id='receive-supply-date' label='Date received' type='date' value={supplyDate} onChange={setSupplyDate} max={today} required error={showErrors ? dateError : undefined} />
          <Inp id='receive-amount-paid' label='Paid to the supplier now (₦)' type='number' min='0' value={paid} onChange={setPaid} placeholder='0' error={showErrors ? paidError : undefined}
            helperText='Anything not paid is added to what you owe this supplier.' />
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table aria-label='Quantities delivered' style={{ width: '100%', borderCollapse: 'collapse', minWidth: 620 }}>
            <thead style={{ background: gray50 }}>
              <tr>{['Item', 'Still to receive', 'Received now', 'Batch', 'Expiry'].map((h) => <th key={h} scope='col' style={th}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {offered.map((l) => {
                const e = entries[l.id] || {}
                const err = showErrors ? check.errors[l.id] : undefined
                const errId = `receive-${l.id}-error`
                return (
                  <tr key={l.id}>
                    <td style={{ ...td, color: navy, fontWeight: 700 }}>{l.name}</td>
                    <td style={td}>{outstandingIn(l, e)}</td>
                    <td style={td}>
                      <input value={e.qty ?? ''} onChange={(ev) => set(l.id, 'qty', ev.target.value)} inputMode='numeric' aria-label={`Quantity of ${l.name} received now`}
                        aria-invalid={!!err} aria-describedby={err ? errId : undefined} style={{ ...cell, borderColor: err ? danger : border, maxWidth: 110 }} />
                      {l.unit?.factor > 1 && (
                        <select value={e.loose ? 'base' : 'unit'} aria-label={`Unit of ${l.name} received`} style={{ ...cell, maxWidth: 110, marginTop: 4 }}
                          onChange={(ev) => setEntries((prev) => ({ ...prev, [l.id]: { ...prev[l.id], loose: ev.target.value === 'base', qty: '' } }))}>
                          <option value='unit'>{l.unit.label}</option>
                          <option value='base'>{l.unit.base}</option>
                        </select>
                      )}
                      {err && <div id={errId} role='alert' style={{ color: danger, fontSize: 11, marginTop: 4 }}>{err}</div>}
                    </td>
                    <td style={td}><input value={e.batch ?? ''} onChange={(ev) => set(l.id, 'batch', ev.target.value)} maxLength={100} aria-label={`Batch number of ${l.name}`} style={cell} /></td>
                    <td style={td}><input type='date' value={e.expiry ?? ''} onChange={(ev) => set(l.id, 'expiry', ev.target.value)} aria-label={`Expiry date of ${l.name}`} style={cell} /></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {(order.lines || []).some((l) => !l.product_id) && (
          <div role='note' style={{ padding: '10px 12px', borderRadius: theme.radius.md, background: warningBg, border: `1px solid ${warning}`, fontSize: 12, color: navy }}>
            Items marked as new are added to Inventory as they are received. That needs the &quot;Add products&quot; permission.
          </div>
        )}
      </div>
    </Modal>
  )
}

// Change what is expected: supplier, dates, notes and per line quantity, cost, batch and expiry (a line not yet received
// can be removed). Sent with the version it was read at, so someone else's change meanwhile is never overwritten.
export function EditOrderModal({ brand, order, showToast, onClose, onDone, onConflict }) {
  const [supplier, setSupplier] = useState(order.supplier_name || '')
  const [expected, setExpected] = useState(order.expected_date || '')
  const [due, setDue] = useState(order.due_date || '')
  const [notes, setNotes] = useState(order.notes || '')
  const [edits, setEdits] = useState({})
  const [saving, setSaving] = useState(false)
  const [showErrors, setShowErrors] = useState(false)
  const problems = useMemo(() => orderEditProblems(order, edits), [order, edits])
  const set = (id, k, v) => setEdits((prev) => ({ ...prev, [id]: { ...prev[id], [k]: v } }))
  const supplierError = !supplier.trim() ? 'Enter the supplier name.' : ''

  async function submit() {
    if (saving) return
    const firstProblem = supplierError || Object.values(problems.errors)[0] || (problems.empty ? 'Keep at least one item, or cancel the purchase instead.' : '')
    if (firstProblem) { setShowErrors(true); showToast(firstProblem, { type: 'warning' }); return }
    setSaving(true)
    try {
      await purchaseRepository.saveOrder(brand.id, {
        orderId: order.id, supplier: supplier.trim(), expectedDate: expected || null, dueDate: due || null, notes, items: editedOrderItems(order, edits), expectedVersion: order.version,
      })
      console.info('[purchases] order saved', { order: order.id })
      showToast('Purchase awaiting delivery updated. Nothing was added to stock.', { type: 'success' })
      onDone()
    } catch (e) {
      console.error('[purchases] order save failed:', e?.message)
      const conflict = /changed this draft meanwhile/i.test(String(e?.message || ''))
      showToast(refusalMessage(e, 'The changes could not be saved. Please try again.'), { type: 'error', duration: 10000 })
      setSaving(false)
      if (conflict) onConflict?.()
    }
  }

  return (
    <Modal show onClose={onClose} title={`Edit purchase awaiting delivery: ${order.supplier_name}`} wide preventBackdropClose
      footer={<>
        <GhostBtn onClick={onClose} style={{ flex: 1, padding: '12px' }}>Close</GhostBtn>
        <TealBtn onClick={submit} disabled={saving} aria-busy={saving} style={{ flex: 2, padding: '12px', opacity: saving ? 0.7 : 1, cursor: saving ? 'wait' : 'pointer' }}>
          {saving ? 'Saving...' : 'Save changes'}
        </TealBtn>
      </>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
          <Inp id='order-supplier' label='Supplier' value={supplier} onChange={setSupplier} required maxLength={200} error={showErrors ? supplierError : undefined} />
          <Inp id='order-expected' label='Expected delivery' type='date' value={expected} onChange={setExpected} />
          <Inp id='order-due' label='Payment due' type='date' value={due} onChange={setDue} />
        </div>
        <Textarea id='order-notes' label='Notes' value={notes} onChange={setNotes} rows={2} maxLength={1000} />
        <div style={{ overflowX: 'auto' }}>
          <table aria-label='Items expected' style={{ width: '100%', borderCollapse: 'collapse', minWidth: 700 }}>
            <thead style={{ background: gray50 }}>
              <tr>{['Item', 'Received', 'Quantity', 'Unit cost (₦)', 'Batch', 'Expiry', ''].map((h, i) => <th key={i} scope='col' style={th}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {(order.lines || []).map((l) => {
                const e = edits[l.id] || {}
                const err = showErrors ? problems.errors[l.id] : undefined
                const errId = `order-${l.id}-error`
                const removed = !!e.removed
                return (
                  <tr key={l.id} style={{ opacity: removed ? 0.5 : 1 }}>
                    <td style={{ ...td, color: navy, fontWeight: 700 }}>
                      {l.name}
                      {l.unit && <div style={{ fontSize: 11, color: gray500, fontWeight: 400 }}>Quantity and cost per {l.unit.label}{l.unit.pack ? ` (${l.unit.pack})` : ''}</div>}
                      {err && <div id={errId} role='alert' style={{ color: danger, fontSize: 11, marginTop: 4, fontWeight: 400 }}>{err}</div>}
                    </td>
                    <td style={td}>{l.received}</td>
                    <td style={td}><input value={e.qty ?? String(lineQty(l))} onChange={(ev) => set(l.id, 'qty', ev.target.value)} inputMode='numeric' disabled={removed}
                      aria-label={`Quantity of ${l.name}`} aria-invalid={!!err} aria-describedby={err ? errId : undefined} style={{ ...cell, borderColor: err ? danger : border, maxWidth: 100 }} /></td>
                    <td style={td}><input value={e.cost ?? String(orderLineCost(l))} onChange={(ev) => set(l.id, 'cost', ev.target.value)} inputMode='decimal' disabled={removed}
                      aria-label={`Unit cost of ${l.name}`} style={{ ...cell, maxWidth: 120 }} /></td>
                    <td style={td}><input value={e.batch ?? (l.batch || '')} onChange={(ev) => set(l.id, 'batch', ev.target.value)} maxLength={100} disabled={removed}
                      aria-label={`Batch number of ${l.name}`} style={cell} /></td>
                    <td style={td}><input type='date' value={e.expiry ?? (l.expiry || '')} onChange={(ev) => set(l.id, 'expiry', ev.target.value)} disabled={removed}
                      aria-label={`Expiry date of ${l.name}`} style={cell} /></td>
                    <td style={td}>
                      {(Number(l.received) || 0) === 0 && (
                        <button type='button' onClick={() => set(l.id, 'removed', !removed)} style={{ ...rowBtn, color: removed ? tealDeep : danger }}
                          aria-label={removed ? `Keep ${l.name}` : `Remove ${l.name}`}>{removed ? 'Keep' : 'Remove'}</button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <div style={{ fontSize: 11.5, color: gray500 }}>A quantity can be raised above what was first ordered to receive more. Lines already received keep at least what came in.</div>
      </div>
    </Modal>
  )
}

export function CancelOrderModal({ order, showToast, onClose, onDone }) {
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [showErrors, setShowErrors] = useState(false)
  const reasonError = reason.trim().length < 3 || reason.trim().length > 300 ? 'Say why it is cancelled (3 to 300 characters).' : ''
  const received = Number(order.received_units) || 0
  async function submit() {
    if (saving) return
    if (reasonError) { setShowErrors(true); return }
    setSaving(true)
    try {
      await purchaseRepository.cancelOrder(order.id, reason.trim())
      console.info('[purchases] order cancelled', { order: order.id })
      showToast('The rest of the purchase from ' + order.supplier_name + ' is cancelled.' + (received ? ' What was received stays in Inventory.' : ''), { type: 'success' })
      onDone()
    } catch (e) {
      console.error('[purchases] order cancel failed:', e?.message)
      showToast(refusalMessage(e, 'The purchase could not be cancelled. Please try again.'), { type: 'error', duration: 10000 })
      setSaving(false)
    }
  }
  return (
    <Modal show onClose={onClose} title={`Cancel purchase from ${order.supplier_name}?`}
      footer={<>
        <GhostBtn onClick={onClose} style={{ flex: 1, padding: '12px' }}>Keep it</GhostBtn>
        <RedBtn onClick={submit} disabled={saving} aria-busy={saving} style={{ flex: 2, padding: '12px', opacity: saving ? 0.7 : 1 }}>
          {saving ? 'Cancelling...' : 'Cancel the rest'}
        </RedBtn>
      </>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 13, color: gray600, lineHeight: 1.5 }}>
          {received
            ? `${received} of ${order.ordered_units} units were received and stay in Inventory with their purchase. The ${order.outstanding_units} still to come will no longer be expected.`
            : 'Nothing has been received on it, so nothing changes in Inventory or what you owe.'}
        </div>
        <Textarea id='order-cancel-reason' label='Reason' required value={reason} onChange={setReason} rows={2} maxLength={300}
          placeholder='e.g. Supplier is out of stock' error={showErrors ? reasonError : undefined} />
        <div style={{ fontSize: 11.5, color: gray500 }}>The reason and who cancelled it are kept in the audit log.</div>
      </div>
    </Modal>
  )
}
