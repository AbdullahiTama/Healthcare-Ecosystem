import { useCallback, useEffect, useState } from 'react'
import { theme } from '../../styles/theme'
import { Modal, Pill, Loading, ErrorState, Inp, Sel, GhostBtn, TealBtn, RedBtn } from '../../components/ui'
import { todayDate, fmtDate } from '../../lib/utils'
import { externalTransferRepository as repo } from './repository'
import { STATUS, PAYMENT, CONDITIONS, CORRECTIONS, PAYMENT_METHODS, eventText, isOpen, naira, outstanding, sum } from './rules'
import { useAction } from './useAction'
import ReceiptForm from './ReceiptForm'

const { navy, gray500, gray600, border, tealDeep, danger } = theme
const h3 = { margin: '0 0 8px', fontSize: 14, color: navy }
const cell = { padding: '8px 10px', fontSize: 13, textAlign: 'right', whiteSpace: 'nowrap', borderTop: `1px solid ${border}` }
const time = (v) => new Date(v).toLocaleString('en-NG', { timeZone: 'Africa/Lagos', dateStyle: 'medium', timeStyle: 'short' })
const COLUMNS = [['qty', 'Sent'], ['qty_held', 'Held there'], ['qty_sold', 'Sold'], ['qty_returned', 'Returned'], ['qty_return_pending', 'Coming back'], ['qty_damaged', 'Damaged'], ['qty_missing', 'Missing'], ['qty_disputed', 'Disputed']]

// One transfer: where every unit is, what is owed, and the next steps the person may take. Every step is confirmed in a small form.
export default function TransferDetail({ brand, id, onClose, onChanged, onEdit }) {
  const [t, setT] = useState(null)
  const [failed, setFailed] = useState(false)
  const [step, setStep] = useState(null)
  const action = useAction()
  const load = useCallback(() => { setFailed(false); return repo.get(brand.id, id).then(setT).catch((e) => { console.error('[external transfers] open:', e?.message); setFailed(true) }) }, [brand.id, id])
  useEffect(() => { load() }, [load])

  // `stock`: this step changed our stock, so the product list is read again too.
  async function go(name, data, send, { done, stock = false } = {}) {
    const r = await action.run(name, data, send)
    if (!r) return null
    setStep(null); await load(); onChanged(done, { stock })
    return r
  }
  const open = (kind, extra) => { action.setError(''); setStep({ kind, ...extra }) }
  if (!t) return <Modal show onClose={onClose} title='External transfer' size='xl'>{failed ? <ErrorState message="We couldn't open this transfer. Check your connection and try again." onRetry={load} /> : <Loading text='Loading…' />}</Modal>

  const s = STATUS[t.status], pay = PAYMENT[t.payment_status], left = outstanding(t)
  const waiting = ['draft', 'pending_dispatch'].includes(t.status), moving = ['dispatched', 'awaiting_receipt'].includes(t.status), live = isOpen(t)
  const move = (a, note, done, stock) => go(a, { note }, (key) => repo.move(brand.id, id, a, note, key), { done, stock })
  const buttons = [
    waiting && t.can.approve && ['Approve and dispatch', () => open('dispatch'), true],
    t.status === 'draft' && t.can.manage && ['Submit for dispatch', () => move('submit', null, 'Submitted. Someone who can approve transfers dispatches it.'), !t.can.approve],
    waiting && t.can.manage && ['Edit', () => onEdit(t)],
    t.status === 'dispatched' && t.can.manage && ['Mark as delivered', () => move('delivered', null, 'Marked as delivered.')],
    moving && t.can.manage && ['Confirm receipt', () => open('receipt'), true],
    live && t.can.manage && sum(t.lines, 'qty_held') > 0 && ['Record sales', () => open('sales'), true],
    live && t.can.pay && left > 0 && ['Record payment', () => open('payment'), true],
    live && t.can.manage && sum(t.lines, 'qty_held') > 0 && ['Start a return', () => open('return')],
    live && t.can.manage && ['Correct a quantity', () => open('correct')],
    live && t.can.approve && ['Adjust amount', () => open('adjust')],
    !waiting && t.status !== 'cancelled' && t.can.manage && (t.receiver_linked ? ['End CareHub link', () => open('unlink')] : ['Invite receiver', () => go('invite', null, () => repo.invite(brand.id, id)).then((r) => r && setStep({ kind: 'code', ...r }))]),
    (waiting ? t.can.manage : moving && t.can.approve) && ['Cancel transfer', () => open('cancel')],
  ].filter(Boolean)

  return (
    <Modal show onClose={onClose} title={t.reference} size='xl'>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}><strong style={{ fontSize: 16, color: navy }}>{t.party_name}</strong><Pill label={s.label} type={s.pill} />{live && <Pill label={pay.label} type={pay.pill} />}</div>
          <div style={{ fontSize: 13, color: gray600, marginTop: 4 }}>{[fmtDate(t.transfer_date), t.party_address, t.contact_name, t.contact_phone, t.contact_email].filter(Boolean).join(' · ')}</div>
          {t.received_by_name && <div style={{ fontSize: 13, color: gray600, marginTop: 4 }}>Received by {t.received_by_name} on {fmtDate(t.received_on)}{t.receipt_reference ? ` (ref. ${t.receipt_reference})` : ''}, {t.receipt_side === 'receiver' ? 'confirmed by the receiver in CareHub' : 'written down by your business'}.{t.receipt_note ? ' ' + t.receipt_note : ''}</div>}
          {t.receiver_linked && <div style={{ fontSize: 13, color: gray600, marginTop: 4 }}>{t.receiver_linked} sees this transfer in its own CareHub, without your costs, notes or stock.</div>}
          {t.cancel_reason && <div style={{ fontSize: 13, color: danger, marginTop: 4 }}>Cancelled: {t.cancel_reason}</div>}
          {t.notes && <div style={{ fontSize: 13, color: gray600, marginTop: 4 }}>Notes: {t.notes}</div>}
        </div>

        {!step && buttons.length > 0 && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{buttons.map(([label, onClick, main]) => (main ? <TealBtn key={label} onClick={onClick} disabled={action.busy}>{label}</TealBtn> : <GhostBtn key={label} onClick={onClick} disabled={action.busy} style={{ minHeight: 44 }}>{label}</GhostBtn>))}</div>}
        {!step && action.error && <div role='alert' style={{ fontSize: 13, color: danger }}>{action.error}</div>}
        {step && (
          <section aria-label='Next step' style={{ padding: 14, borderRadius: theme.radius.md, border: `1px solid ${tealDeep}`, background: 'white' }}>
            {step.kind === 'receipt'
              ? <ReceiptForm lines={t.lines} busy={action.busy} error={action.error} onCancel={() => setStep(null)} onSubmit={(d) => go('receipt', d, (key) => repo.acknowledge(brand.id, id, d, key), { done: 'Receipt recorded.' })} />
              : step.kind === 'code' ? (
                <div role='status' style={{ fontSize: 13, color: gray600 }}>
                  Give this code to {t.party_name}. In their CareHub: Stock Management, External transfers, Enter a code. It works once, until {fmtDate(step.expires_at)}, and is not shown again.
                  <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: 1, color: navy, margin: '10px 0', overflowWrap: 'anywhere' }}>{step.code}</div>
                  <GhostBtn onClick={() => setStep(null)}>Done</GhostBtn>
                </div>)
              : <StepForm key={step.kind + (step.ret?.id || step.payment?.id || '')} t={t} step={step} left={left} action={action} onCancel={() => setStep(null)} brandId={brand.id} go={go} move={move} />}
          </section>
        )}

        <section aria-label='Products'>
          <h3 style={h3}>Products</h3>
          <div style={{ overflowX: 'auto', border: `1px solid ${border}`, borderRadius: theme.radius.md, background: 'white' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>{['Product', 'Settlement', ...(live ? COLUMNS : COLUMNS.slice(0, 1)).map((c) => c[1])].map((c, i) => <th key={c} scope='col' style={{ ...cell, borderTop: 'none', fontSize: 11.5, color: gray500, textAlign: i ? 'right' : 'left' }}>{c}</th>)}</tr></thead>
              <tbody>{t.lines.map((l) => (
                <tr key={l.id}>
                  <th scope='row' style={{ ...cell, textAlign: 'left', whiteSpace: 'normal', minWidth: 160, color: navy }}>{l.product_name}
                    <div style={{ fontWeight: 400, fontSize: 12, color: gray500 }}>{[l.batch_number && 'Batch ' + l.batch_number, l.expiry_date && 'Exp ' + fmtDate(l.expiry_date), l.unit_cost != null && 'Cost ' + naira(l.unit_cost), 'Sells at ' + naira(l.selling_price)].filter(Boolean).join(' · ')}</div></th>
                  <td style={cell}>{naira(l.settlement_price)}</td>
                  {(live ? COLUMNS : COLUMNS.slice(0, 1)).map(([k]) => <td key={k} style={{ ...cell, fontWeight: l[k] ? 700 : 400, color: l[k] ? navy : gray500 }}>{l[k]}</td>)}
                </tr>))}</tbody>
            </table>
          </div>
        </section>

        {live && (
          <section aria-label='Money'>
            <h3 style={h3}>Money</h3>
            <div style={{ display: 'flex', gap: '6px 24px', flexWrap: 'wrap', fontSize: 14, color: gray600 }}>
              <span>Due <strong style={{ color: navy }}>{naira(t.amount_due)}</strong></span><span>Paid <strong style={{ color: navy }}>{naira(t.amount_paid)}</strong></span>
              <span>{left < 0 ? 'Overpaid' : 'Outstanding'} <strong style={{ color: left > 0 ? danger : navy }}>{naira(Math.abs(left))}</strong></span>
              {Number(t.amount_adjusted) !== 0 && <span>Includes adjustments of {Number(t.amount_adjusted) < 0 ? '−' : ''}{naira(Math.abs(t.amount_adjusted))}</span>}
            </div>
            {t.payments.map((p) => (
              <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '8px 0', borderTop: `1px solid ${border}`, marginTop: 8, fontSize: 13, color: gray600 }}>
                <span style={{ textDecoration: p.voided_at ? 'line-through' : 'none' }}><strong style={{ color: navy }}>{naira(p.amount)}</strong> · {p.method} · {fmtDate(p.paid_on)}{p.reference ? ` · ${p.reference}` : ''} · {p.recorded_by_name}</span>
                {p.voided_at ? <span>Removed by {p.voided_by_name}: {p.void_reason}</span> : t.can.pay && !step && <GhostBtn onClick={() => open('void', { payment: p })} aria-label={`Remove payment of ${naira(p.amount)}`}>Remove</GhostBtn>}
              </div>))}
          </section>
        )}

        {t.returns.length > 0 && (
          <section aria-label='Returns'>
            <h3 style={h3}>Returns</h3>
            {t.returns.map((r) => (
              <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '8px 0', borderTop: `1px solid ${border}`, fontSize: 13, color: gray600 }}>
                <span><strong style={{ color: navy }}>{r.qty} × {t.lines.find((l) => l.id === r.line_id)?.product_name}</strong> · {fmtDate(r.return_date)} · {CONDITIONS.find((c) => c.value === r.condition)?.label}{r.expiry_date ? ` · exp ${fmtDate(r.expiry_date)}` : ''} · {r.reason} · {r.requested_by_name}
                  {r.status === 'checked_in' && <><br />Checked in by {r.checked_by_name}: {r.qty_restocked} back in stock, {r.qty_written_off} written off, {r.qty_not_received} did not arrive.</>}</span>
                {r.status === 'pending' && (t.can.approve && !step ? <TealBtn onClick={() => open('checkin', { ret: r })}>Check in</TealBtn> : <Pill label='Waiting to be checked in' type='amber' />)}
              </div>))}
          </section>
        )}

        <section aria-label='History'>
          <h3 style={h3}>History</h3>
          <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>{t.events.map((e) => (
            <li key={e.id} style={{ padding: '8px 0', borderTop: `1px solid ${border}`, fontSize: 13, color: navy }}>{eventText(e)}{e.note ? <span style={{ color: gray600 }}> · {e.note}</span> : null}
              <div style={{ fontSize: 12, color: gray500 }}>{time(e.created_at)} · {e.actor_name}{e.side === 'receiver' ? ' (receiving business)' : ''}{e.happened_on ? ` · for ${fmtDate(e.happened_on)}` : ''}</div></li>))}</ol>
        </section>
      </div>
    </Modal>
  )
}

const TITLES = { dispatch: 'Approve and dispatch', cancel: 'Cancel this transfer', sales: 'Units they have sold', payment: 'Payment received', return: 'Start a return', checkin: 'Check in the returned goods', correct: 'Correct a quantity', adjust: 'Adjust the amount due', void: 'Remove this payment', unlink: 'End the CareHub link' }

function StepForm({ t, step, left, action, onCancel, brandId, go, move }) {
  const k = step.kind
  const held = t.lines.filter((l) => l.qty_held > 0)
  const [f, setF] = useState({ date: todayDate(), note: '', reason: '', qty: '', sold: {}, amount: k === 'payment' ? String(left) : '', method: '', reference: '', line_id: held.length === 1 ? held[0].id : '', condition: '', expiry_date: '',
    change: '', direction: '-', restocked: step.ret ? String(step.ret.condition === 'good' ? step.ret.qty : 0) : '', writtenOff: step.ret ? String(step.ret.condition === 'good' ? 0 : step.ret.qty) : '' })
  const [problem, setProblem] = useState('')
  const put = (key) => (v) => setF((x) => ({ ...x, [key]: v }))
  const int = (v) => (String(v).trim() === '' ? 0 : /^\d+$/.test(String(v).trim()) ? Number(v) : NaN)
  const from = f.change.split('>')[0]
  const fixable = k === 'correct' && from ? t.lines.filter((l) => l['qty_' + from] > 0) : t.lines

  function submit(e) {
    e.preventDefault(); setProblem('')
    const fail = (m) => setProblem(m)
    if (['cancel', 'return', 'correct', 'adjust', 'void'].includes(k) && !f.reason.trim()) return fail('Give the reason.')
    if (k === 'dispatch') return move('dispatch', f.note, 'Dispatched. The units have left your available stock.', true)
    if (k === 'cancel') return move('cancel', f.reason, 'Transfer cancelled.', true)
    if (k === 'unlink') return go('unlink', null, () => repo.unlink(brandId, t.id), { done: 'Link ended.' })
    if (k === 'void') return go('void', { id: step.payment.id }, () => repo.voidPayment(brandId, step.payment.id, f.reason), { done: 'Payment removed.' })
    if (k === 'sales') {
      const lines = held.map((l) => ({ line_id: l.id, qty: int(f.sold[l.id] ?? ''), max: l.qty_held, name: l.product_name })).filter((l) => l.qty !== 0)
      const bad = lines.find((l) => !(l.qty <= l.max))
      if (bad) return fail(`${bad.name}: enter a whole number up to ${bad.max}.`)
      if (!lines.length) return fail('Enter how many units were sold.')
      const d = { lines: lines.map(({ line_id, qty }) => ({ line_id, qty })), date: f.date, note: f.note }
      return go('sales', d, (key) => repo.recordSales(brandId, t.id, d, key), { done: 'Sales recorded.' })
    }
    if (k === 'payment') {
      if (!/^\d+(\.\d{1,2})?$/.test(f.amount.trim()) || !(Number(f.amount) > 0)) return fail('Enter an amount above 0, with up to 2 decimals.')
      if (Number(f.amount) > left) return fail(`Only ${naira(left)} is outstanding.`)
      if (!f.method) return fail('Choose how it was paid.')
      const d = { amount: f.amount.trim(), method: f.method, reference: f.reference, date: f.date, note: f.note }
      return go('payment', d, (key) => repo.recordPayment(brandId, t.id, d, key), { done: 'Payment recorded.' })
    }
    if (k === 'adjust') {
      if (!/^\d+(\.\d{1,2})?$/.test(f.amount.trim()) || !(Number(f.amount) > 0)) return fail('Enter an amount above 0, with up to 2 decimals.')
      const d = { amount: Number(f.direction + f.amount.trim()), reason: f.reason }
      return go('adjust', d, (key) => repo.adjustAmount(brandId, t.id, d, key), { done: 'Amount adjusted.' })
    }
    if (k === 'checkin') {
      const a = int(f.restocked), b = int(f.writtenOff)
      if (!(a + b <= step.ret.qty)) return fail(`Enter whole numbers, up to ${step.ret.qty} in all.`)
      const d = { restocked: a, writtenOff: b, note: f.note }
      return go('checkin', { id: step.ret.id, d }, (key) => repo.checkInReturn(brandId, step.ret.id, d, key), { done: 'Return checked in.', stock: a > 0 })
    }
    if (k === 'correct' && !f.change) return fail('Choose what to correct.')
    const line = t.lines.find((l) => l.id === f.line_id), qty = int(f.qty), max = line?.['qty_' + (k === 'return' ? 'held' : from)] ?? 0
    if (!line) return fail('Choose the product.')
    if (!(qty >= 1 && qty <= max)) return fail(`Enter a whole number from 1 to ${max}.`)
    if (k === 'return') {
      if (!f.condition) return fail('Choose the condition.')
      const d = { line_id: line.id, qty, condition: f.condition, reason: f.reason, date: f.date, expiry_date: f.expiry_date }
      return go('return', d, (key) => repo.requestReturn(brandId, t.id, d, key), { done: 'Return started. Check the goods in when they arrive.' })
    }
    const d = { line_id: line.id, from, to: f.change.split('>')[1], qty, reason: f.reason }
    return go('correct', d, (key) => repo.correct(brandId, t.id, d, key), { done: 'Quantity corrected.' })
  }

  const product = (rows, key) => <Sel label='Product' required value={f.line_id} onChange={put('line_id')} options={rows.map((l) => ({ value: l.id, label: `${l.product_name}${l.batch_number ? ` (batch ${l.batch_number})` : ''}: ${l[key]}` }))} />
  const date = (label) => <Inp label={label} type='date' value={f.date} onChange={put('date')} />
  const reason = <Inp label='Reason' required value={f.reason} onChange={put('reason')} />
  const note = <Inp label='Note' value={f.note} onChange={put('note')} />
  const removing = ['cancel', 'void', 'unlink'].includes(k)
  return (
    <form onSubmit={submit} aria-label={TITLES[k]} noValidate>
      <h3 style={h3}>{TITLES[k]}</h3>
      {k === 'dispatch' && <p style={{ fontSize: 13, color: gray600, margin: '0 0 10px' }}>{sum(t.lines, 'qty')} units leave your available stock now. They are not counted as sold.</p>}
      {k === 'cancel' && !['draft', 'pending_dispatch'].includes(t.status) && <p style={{ fontSize: 13, color: gray600, margin: '0 0 10px' }}>All {sum(t.lines, 'qty')} units go back into your available stock. Do this only when you have them back.</p>}
      {k === 'unlink' && <p style={{ fontSize: 13, color: gray600, margin: '0 0 10px' }}>{t.receiver_linked} will no longer see this transfer.</p>}
      {k === 'checkin' && <p style={{ fontSize: 13, color: gray600, margin: '0 0 10px' }}>{step.ret.qty} units were sent back. Any you leave out are recorded as not arrived and stay with {t.party_name}.{step.ret.condition !== 'good' ? ' Goods that are not in good condition cannot go back into stock.' : ''}</p>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))', gap: 10, alignItems: 'start' }}>
        {k === 'dispatch' && note}
        {['cancel', 'void'].includes(k) && reason}
        {k === 'sales' && <>{held.map((l) => <Inp key={l.id} label={`${l.product_name} (${l.qty_held} held)`} type='number' min='0' placeholder='0' value={f.sold[l.id] ?? ''} onChange={(v) => setF((x) => ({ ...x, sold: { ...x.sold, [l.id]: v } }))} />)}{date('Date')}{note}</>}
        {k === 'payment' && <><Inp label='Amount (₦)' required type='number' min='0' step='0.01' value={f.amount} onChange={put('amount')} helperText={`${naira(left)} outstanding`} /><Sel label='Payment method' required value={f.method} onChange={put('method')} options={PAYMENT_METHODS} />{date('Date paid')}<Inp label='Reference' value={f.reference} onChange={put('reference')} /></>}
        {k === 'adjust' && <><Sel label='Change' value={f.direction} onChange={put('direction')} options={[{ value: '-', label: 'They owe less' }, { value: '+', label: 'They owe more' }]} /><Inp label='Amount (₦)' required type='number' min='0' step='0.01' value={f.amount} onChange={put('amount')} />{reason}</>}
        {k === 'return' && <>{product(held, 'qty_held')}<Inp label='Quantity' required type='number' min='1' value={f.qty} onChange={put('qty')} /><Sel label='Condition' required value={f.condition} onChange={put('condition')} options={CONDITIONS} />{date('Return date')}<Inp label='Expiry date on the goods' type='date' value={f.expiry_date} onChange={put('expiry_date')} />{reason}</>}
        {k === 'checkin' && <><Inp label='Back into available stock' type='number' min='0' readOnly={step.ret.condition !== 'good'} value={f.restocked} onChange={put('restocked')} /><Inp label='Written off' type='number' min='0' value={f.writtenOff} onChange={put('writtenOff')} />{note}</>}
        {k === 'correct' && <><Sel label='What happened' required value={f.change} onChange={(v) => setF((x) => ({ ...x, change: v, line_id: '' }))} options={CORRECTIONS} />{product(fixable, 'qty_' + (from || 'held'))}<Inp label='Quantity' required type='number' min='1' value={f.qty} onChange={put('qty')} />{reason}</>}
      </div>
      {(problem || action.error) && <div role='alert' style={{ fontSize: 13, color: danger, marginTop: 10 }}>{problem || action.error}</div>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
        <GhostBtn type='button' onClick={onCancel} style={{ minHeight: 44 }}>Back</GhostBtn>
        {removing ? <RedBtn type='submit' disabled={action.busy} style={{ minHeight: 44 }}>{action.busy ? 'Saving…' : TITLES[k]}</RedBtn> : <TealBtn type='submit' disabled={action.busy}>{action.busy ? 'Saving…' : k === 'dispatch' ? 'Dispatch now' : 'Save'}</TealBtn>}
      </div>
    </form>
  )
}
