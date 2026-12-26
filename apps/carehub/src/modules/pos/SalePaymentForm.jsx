import { useEffect, useRef, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Inp, Loading, GhostBtn } from '../../components/ui'
import { fmt } from '../../lib/utils'
import { BUSINESS_TZ } from '../../lib/businessDay'
import { isMissingObject, refusalMessage } from '../../lib/dbErrors'
import { methodName } from '../../lib/paymentLedger'
import { usePaymentMethods } from './usePaymentMethods'
import { paymentRepository, saleRepository } from './repositories'
import { parseDbTime } from './salesReport'
import {
  paymentChoices, currentPayment, draftPayment, choosePaymentMethod, planPaymentEdit, tendersFor, creditSentence, paymentEditPayload, reasonProblem,
} from './paymentEdit'

const { navy, gray500, gray600, gray100, border, bg, danger, success, warning, tealDeep, tealMist } = theme
const when = (v) => parseDbTime(v)?.toLocaleString('en-NG', { timeZone: BUSINESS_TZ, dateStyle: 'medium', timeStyle: 'short' }) || ''
const isNetworkError = (e) => e instanceof TypeError && /fetch|network|load failed/i.test(String(e?.message || ''))
const UPDATE_NEEDED = 'Editing how a sale was paid needs the latest database update, which has not been applied yet. Nothing was changed.'

// Edit Payment Method: how a completed sale was paid at the till, including how much was received. Two steps: the form
// with its live reconciliation, then a confirmation of exactly what changes. Saved by ONE call (correct_sale_payment,
// carehub_20270429) that checks who may edit and moves the sale, its payments, the customer's credit and the audit row
// together, or changes nothing. Products, prices, total, date, receipt number and customer are shown, never editable here.
//
// `payments`: paymentRepository.getForSale rows, null while loading, 'error'. `step`/`setStep` ('form' | 'confirm') and
// `busy`/`setBusy` belong to the modal, whose footer holds the submit button (form={formId}). `ready(false)` while there
// is nothing to submit. On failure everything typed stays.
export default function SalePaymentForm({ sale, payments, businessId, customerName, onReloadPayments, step, setStep, busy, setBusy, onReady, onSaved, formId = 'sale-payment-form' }) {
  const loaded = Array.isArray(payments)
  const now = currentPayment(sale, loaded ? payments : [])
  // Every method the business has, switched-off ones included: a sale made with one can still be corrected to it.
  const { methods } = usePaymentMethods(businessId)
  const own = methods.filter((m) => !m.builtin).map((m) => m.name)
  const [draft, setDraft] = useState(() => (loaded ? draftPayment(sale, payments, own) : null))
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [supported, setSupported] = useState(null) // null while asking; false: the update is not applied
  const inFlight = useRef(false)
  const alertRef = useRef(null)
  const confirmRef = useRef(null)

  // Drafted once, when the payments arrive; never over what the person typed.
  useEffect(() => { if (Array.isArray(payments)) setDraft((d) => d || draftPayment(sale, payments, own)) }, [payments]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let live = true
    paymentRepository.canCorrectAmounts(businessId)
      .then((ok) => { if (live) setSupported(ok) })
      // Not known (a dropped connection): the form opens and the save itself answers.
      .catch((e) => { console.warn('[payment edit] could not check the database version:', e?.message); if (live) setSupported(true) })
    return () => { live = false }
  }, [businessId])
  // The methods can arrive after the draft.
  useEffect(() => { setDraft((d) => (d ? { ...d, tenders: tendersFor(now, own), split: { ...Object.fromEntries(own.map((m) => [m, ''])), ...d.split } } : d)) }, [own.join('\n'), loaded]) // eslint-disable-line react-hooks/exhaustive-deps
  const usable = !!draft && supported === true
  useEffect(() => { onReady?.(usable) }, [usable]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (error) alertRef.current?.focus() }, [error])
  useEffect(() => { if (step === 'confirm') confirmRef.current?.focus() }, [step])

  if (supported === false) return <div role='status' style={{ fontSize: 13, color: gray600, lineHeight: 1.6 }}>{UPDATE_NEEDED}</div>
  if (payments === 'error') {
    return (
      <div role='alert' style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'flex-start', fontSize: 13, color: danger }}>
        The payments on this sale could not be loaded, so they cannot be edited right now.
        <GhostBtn onClick={onReloadPayments}>Try again</GhostBtn>
      </div>
    )
  }
  if (!draft || supported === null) return <Loading text='Loading payments…' />

  const plan = planPaymentEdit(draft, now, { hasCustomer: !!sale.client_id })
  const change = (patch) => { setDraft((d) => ({ ...d, ...patch })); setError('') }
  const owed = creditSentence(plan.credit, sale.client_id ? customerName : '')

  async function submit(e) {
    e?.preventDefault?.()
    if (inFlight.current || busy) return // a double tap never sends twice
    const problem = plan.problems[0] || (!plan.changed ? 'Nothing has been changed yet.' : reasonProblem(reason))
    if (problem) { setError(problem); setStep('form'); return }
    if (step !== 'confirm') { setError(''); setStep('confirm'); return }
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      onSaved?.(await saleRepository.correctPayment(sale.id, paymentEditPayload(plan, now, reason)))
    } catch (err) {
      console.warn('[payment edit] not saved:', String(err?.message || err))
      setStep('form')
      setError(isMissingObject(err) ? UPDATE_NEEDED
        : isNetworkError(err) ? 'We could not confirm the change because the connection dropped. Save again: a change that already went through is not made twice.'
          : refusalMessage(err, 'The payment was not changed. Please try again.'))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const summary = <Reconciliation now={now} plan={plan} />
  const creditNote = owed && (
    <div role='status' style={{ display: 'flex', gap: 8, padding: 12, borderRadius: theme.radius.md, background: theme.warningBg, border: `1px solid ${warning}`, fontSize: 13, color: navy, lineHeight: 1.5 }}>
      <AlertTriangle size={15} color={warning} aria-hidden='true' style={{ flexShrink: 0, marginTop: 2 }} /><span>{owed}</span>
    </div>
  )

  return (
    <div aria-busy={busy} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <form id={formId} onSubmit={submit} noValidate aria-label='Save the payment method' />
      {error && <div ref={alertRef} tabIndex={-1} role='alert' style={{ padding: 12, borderRadius: theme.radius.md, background: theme.dangerBg, color: danger, fontSize: 13, lineHeight: 1.5 }}>{error}</div>}

      {step === 'confirm' ? (
        <>
          <h3 ref={confirmRef} tabIndex={-1} style={{ margin: 0, fontSize: 15, fontWeight: 800, color: navy, outline: 'none' }}>
            Change {sale.txn_no} from {methodName(now.method)} to {methodName(plan.method)}?
          </h3>
          {creditNote}
          {summary}
          <div style={{ fontSize: 13, color: gray600 }}>Reason: {reason.trim()}</div>
          <div style={{ fontSize: 12.5, color: gray500, lineHeight: 1.5 }}>The products, prices, total, date, receipt number and stock stay as they are. The change is recorded in the audit trail with your name.</div>
        </>
      ) : (
        <>
          <dl style={{ margin: 0, padding: 12, borderRadius: theme.radius.md, background: bg, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 }}>
            <Fact label='Transaction no.' value={sale.txn_no || 'Not recorded'} />
            <Fact label='Customer' value={customerName || 'Walk-in'} />
            <Fact label='Date' value={when(sale.created_at)} />
            <Fact label='Total' value={fmt(now.total)} />
            <Fact label='Current method' value={methodName(now.method)} />
            <Fact label='Amount paid' value={fmt(now.paid)} />
            <Fact label='Outstanding' value={fmt(now.balance)} />
            {(now.method === 'Split' || Object.values(now.till).filter((v) => v > 0).length > 1) && (
              <Fact label='Current split' value={Object.entries(now.till).filter(([, v]) => v > 0).map(([m, v]) => `${methodName(m)} ${fmt(v)}`).join(' + ') || 'Not recorded'} />
            )}
            {now.collected > 0 && <Fact label='Collected later' value={`${fmt(now.collected)} (kept as recorded)`} />}
          </dl>

          <div role='radiogroup' aria-labelledby='sale-payment-method' style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div id='sale-payment-method' style={{ fontSize: 12, fontWeight: 800, color: navy }}>How was it paid?</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8 }}>
              {paymentChoices(draft.tenders).map(({ value, label }) => {
                const on = draft.method === value
                return (
                  <label key={value} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', minHeight: 40, borderRadius: theme.radius.md, cursor: 'pointer', fontSize: 13, fontWeight: 700,
                    border: `1px solid ${on ? tealDeep : border}`, background: on ? tealMist : 'white', color: on ? tealDeep : gray600 }}>
                    <input type='radio' name='sale-payment-method' value={value} checked={on} disabled={busy}
                      onChange={() => { setDraft((d) => choosePaymentMethod(d, value, now)); setError('') }} />
                    {label}
                  </label>
                )
              })}
            </div>
          </div>

          {draft.tenders.includes(draft.method) && (
            <Inp id='sale-payment-received' label={`Amount received by ${methodName(draft.method)} (₦)`} type='number' min='0' step='0.01' inputMode='decimal' value={draft.received}
              onChange={(v) => change({ received: v })} required helperText='Enter less than the total for a part payment: the rest becomes customer credit.' />
          )}
          {draft.method === 'Split' && (
            <div role='group' aria-label='Amount received by each method' style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 10 }}>
              {draft.tenders.map((m) => (
                <Inp key={m} id={`sale-payment-split-${m}`} label={`${methodName(m)} (₦)`} type='number' min='0' step='0.01' inputMode='decimal' value={draft.split[m]}
                  onChange={(v) => change({ split: { ...draft.split, [m]: v } })} />
              ))}
              <div style={{ gridColumn: '1 / -1', fontSize: 12, color: gray500 }}>Enter only money received. Anything left becomes customer credit.</div>
            </div>
          )}
          {draft.method === 'Credit' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, alignItems: 'start' }}>
              <Inp id='sale-payment-deposit' label='Deposit paid at the till (₦)' type='number' min='0' step='0.01' inputMode='decimal' value={draft.deposit} placeholder='0'
                onChange={(v) => change({ deposit: v })} helperText='Leave empty if nothing was paid.' />
              {Number(draft.deposit) > 0 && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11.5, fontWeight: 800, color: navy }}>Deposit paid by
                  <select value={draft.depositMethod} onChange={(e) => change({ depositMethod: e.target.value })}
                    style={{ padding: '9px 10px', minHeight: 40, borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13, color: navy, background: 'white' }}>
                    {draft.tenders.map((m) => <option key={m} value={m}>{methodName(m)}</option>)}
                  </select>
                </label>
              )}
            </div>
          )}

          {summary}
          {plan.problems[0] && !error && <div style={{ fontSize: 12.5, color: danger }}>{plan.problems[0]}</div>}
          {!plan.problems.length && creditNote}

          <Inp id='sale-payment-reason' label='Reason for the change' value={reason} onChange={(v) => { setReason(v); setError('') }} required maxLength={300}
            placeholder='e.g. Customer paid by transfer, not cash' helperText='Required. Recorded in the audit trail with your name and the time.' />
        </>
      )}
    </div>
  )
}

// Before and after, always adding up: received by method + collected later = paid; paid + outstanding = total.
function Reconciliation({ now, plan }) {
  const rows = [
    ...Object.keys(plan.tenders).map((m) => [methodName(m), now.till[m] || 0, plan.tenders[m]]),
    ['Method not recorded', now.till.Unspecified, 0],
    ['Collected later', now.collected, now.collected],
  ].filter(([, b, a]) => b > 0 || a > 0)
  const cell = { textAlign: 'right', padding: '6px 0', whiteSpace: 'nowrap' }
  const line = (label, before, after, { strong = false, color = navy } = {}) => (
    <tr key={label} style={{ borderTop: `1px solid ${gray100}` }}>
      <th scope='row' style={{ textAlign: 'left', padding: '6px 0', color: strong ? navy : gray600, fontWeight: strong ? 800 : 600 }}>{label}</th>
      <td style={{ ...cell, color: gray500 }}>{fmt(before)}</td>
      <td style={{ ...cell, color, fontWeight: strong || before !== after ? 900 : 700 }}>{fmt(after)}</td>
    </tr>
  )
  const status = plan.balance > 0 ? (plan.paid > 0 ? 'Part-paid, on credit' : 'Unpaid, on credit') : 'Paid in full'
  return (
    <div aria-live='polite'>
      <table aria-label='Payment before and after' style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead><tr>
          {['', 'Now', 'After'].map((h) => <th key={h} scope='col' style={{ textAlign: h ? 'right' : 'left', padding: '6px 0', fontSize: 11, fontWeight: 700, color: gray500 }}>{h || 'Received'}</th>)}
        </tr></thead>
        <tbody>
          {rows.map(([label, b, a]) => line(label, b, a))}
          {line('Total paid', now.paid, plan.paid, { strong: true, color: success })}
          {line('Outstanding (customer credit)', now.balance, plan.balance, { strong: true, color: plan.balance > 0 ? danger : navy })}
          {line('Sale total', now.total, now.total, { strong: true })}
        </tbody>
      </table>
      <div style={{ fontSize: 12.5, color: gray600, marginTop: 4 }}>Status after the change: <strong style={{ color: navy }}>{status}</strong></div>
    </div>
  )
}

function Fact({ label, value }) {
  return (
    <div style={{ minWidth: 0 }}>
      <dt style={{ fontSize: 11.5, fontWeight: 700, color: gray500 }}>{label}</dt>
      <dd style={{ margin: '2px 0 0', fontSize: 13, fontWeight: 700, color: navy, overflowWrap: 'anywhere' }}>{value}</dd>
    </div>
  )
}
