// Admin console › Manual payments: review bank-transfer notices from businesses, confirm money that arrived, and
// reverse a confirmed plan payment (refund or chargeback).
//
// Confirmation goes through POST /api/manual-plan-payments, which verifies the admin's session, looks up the
// plan's list price on the server and calls confirm_manual_plan_payment. That function renews the plan through
// renew_business_plan, the same path as online payments, so referral-agent and affiliate commissions follow from
// the confirmed amount exactly once. Each confirmation carries a fresh idempotency key: a double click or a retry
// after a dropped connection cannot record the payment twice.
import { useCallback, useState, useEffect } from 'react'
import { RefreshCw } from 'lucide-react'
import { Card, Pill, DataTable, Loading, ErrorState, Empty, Input, Select, TealBtn, GhostBtn, Toast, useToast } from '../../../components/ui/index'
import { theme } from '../../../styles/theme'
import { affiliateRepository } from '../repositories'
import { meta, formatNaira, formatDate, readableError, COMMISSION_STATUS } from '../services/affiliate'
import ActionDialog from './ActionDialog'

const { navy, gray500, gray600 } = theme
const NOTICE_STATUS = {
  submitted: { label: 'Awaiting review', tone: 'amber' },
  confirmed: { label: 'Confirmed', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'red' },
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const today = () => new Date().toISOString().slice(0, 10)
const newKey = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : null)

export default function ManualPaymentsAdmin() {
  const [status, setStatus] = useState('submitted')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [state, setState] = useState({ rows: [], error: '', loading: true })
  const [dialog, setDialog] = useState(null)
  const { msg, type, show } = useToast()

  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: '' }))
    try {
      const rows = await affiliateRepository.manualPayments({ status, search: query })
      setState({ rows: Array.isArray(rows) ? rows : [], error: '', loading: false })
    } catch (e) {
      console.warn('[manual-payments] load failed', e?.message)
      setState({ rows: [], error: readableError(e), loading: false })
    }
  }, [status, query])
  useEffect(() => { load() }, [load])

  const after = (message) => { show(message, { type: 'success' }); load() }

  function confirm(row) {
    // One key per dialog: resubmitting the same dialog (e.g. after a timeout) is recognised as the same request.
    const idempotencyKey = newKey()
    setDialog({
      title: `Confirm payment from ${row.business_name}`,
      confirmLabel: 'Confirm payment',
      intro: `Only confirm money you can see in the bank account. The plan renews and any commission is calculated from the amount you enter. The customer reported ${row.claimed_amount ? formatNaira(row.claimed_amount) : 'no amount'} for ${row.claimed_months || '?'} month(s), reference ${row.bank_reference}.`,
      fields: [
        { name: 'months', label: 'Months paid for', type: 'select', required: true, options: [{ value: '1', label: '1 month' }, { value: '12', label: '12 months' }], initial: String(row.claimed_months || 1) },
        { name: 'amount', label: 'Amount received (₦, whole naira)', type: 'number', required: true, initial: row.claimed_amount ? String(row.claimed_amount) : '' },
        { name: 'paidOn', label: 'Date received', type: 'date', required: true, initial: row.paid_on || today() },
        { name: 'overrideReason', label: 'Why the amount differs from the list price (if it does)', type: 'textarea' },
        { name: 'note', label: 'Internal note (optional)', type: 'textarea' },
      ],
      onSubmit: async (v) => {
        if (!idempotencyKey) throw new Error('This browser cannot create a request key. Use an up-to-date browser.')
        const amount = Number(v.amount)
        if (!Number.isInteger(amount) || amount <= 0) throw new Error('Enter the amount in whole naira.')
        try {
          const res = await affiliateRepository.confirmManualPayment({
            business_id: row.business_id, submission_id: row.id, months: Number(v.months), amount,
            bank_reference: row.bank_reference, paid_on: v.paidOn, override_reason: v.overrideReason?.trim() || null,
            note: v.note?.trim() || null, idempotency_key: idempotencyKey,
          })
          after(res?.already_processed ? 'Already confirmed earlier; nothing was recorded twice' : 'Payment confirmed and plan renewed')
        } catch (e) {
          const expected = e?.data?.expectedAmount
          throw new Error(`${readableError(e)}${expected ? ` List price: ${formatNaira(expected)}.` : ''}`)
        }
      },
    })
  }

  function reject(row) {
    setDialog({
      title: 'Reject payment notice', danger: true, confirmLabel: 'Reject notice',
      intro: 'Use this when the money did not arrive or the reference does not match. Nothing is renewed.',
      fields: [{ name: 'reason', label: 'Reason (shown to the business)', type: 'textarea', required: true, minLength: 3 }],
      onSubmit: async (v) => {
        try { await affiliateRepository.rejectManualPayment(row.id, v.reason.trim()) } catch (e) { throw new Error(readableError(e)) }
        after('Notice rejected')
      },
    })
  }

  function reverse(paymentId, label) {
    setDialog({
      title: `Reverse ${label}`, danger: true, confirmLabel: 'Reverse payment',
      intro: 'For a refund or chargeback. The payment is marked reversed. An unpaid affiliate commission is reversed; one already paid out gets a clawback against the next payout. Referral-agent commissions are flagged for review. The plan dates are not changed automatically.',
      fields: [
        ...(paymentId ? [] : [{ name: 'paymentId', label: 'Plan payment ID', required: true, helperText: 'The plan payment record ID (a UUID) from the business billing history.' }]),
        { name: 'reason', label: 'Reason', type: 'textarea', required: true, minLength: 3 },
        { name: 'refundReference', label: 'Refund reference (optional)' },
      ],
      onSubmit: async (v) => {
        const id = paymentId || String(v.paymentId || '').trim()
        if (!UUID_RE.test(id)) throw new Error('Enter a valid plan payment ID.')
        let res
        try { res = await affiliateRepository.reversePlanPayment(id, v.reason.trim(), v.refundReference?.trim() || null) } catch (e) { throw new Error(readableError(e)) }
        const aff = res?.affiliate?.affiliate
        after(aff === 'clawback' ? 'Payment reversed; a clawback was recorded for the affiliate' : 'Payment reversed')
      },
    })
  }

  const columns = [
    { key: 'created_at', label: 'Reported', render: (r) => formatDate(r.submitted_at || r.created_at) },
    { key: 'business_name', label: 'Business', render: (r) => <span><strong style={{ color: navy }}>{r.business_name}</strong><span style={{ display: 'block', fontSize: 11.5, color: gray500 }}>{r.plan || 'no plan'}{r.plan_expires_at ? ` · expires ${formatDate(r.plan_expires_at)}` : ''}</span></span> },
    { key: 'bank_reference', label: 'Bank reference', render: (r) => <code style={{ fontSize: 11.5 }}>{r.bank_reference}</code> },
    { key: 'claimed_amount', label: 'Amount', render: (r) => r.status === 'confirmed' ? <span>{formatNaira(r.confirmed_amount)}{r.expected_amount && r.expected_amount !== r.confirmed_amount ? <span style={{ display: 'block', fontSize: 11, color: gray500 }}>list {formatNaira(r.expected_amount)}</span> : null}</span> : (r.claimed_amount ? `${formatNaira(r.claimed_amount)} (reported)` : '—') },
    { key: 'paid_on', label: 'Paid on', render: (r) => formatDate(r.paid_on) },
    { key: 'referral', label: 'Referral', render: (r) => (
      <span style={{ fontSize: 12 }}>
        {r.referring_agent && <span style={{ display: 'block' }}>Agent: {r.referring_agent}{r.agent_commission ? ` · ${formatNaira(r.agent_commission.amount)}` : ''}</span>}
        {r.affiliate_attribution && <span style={{ display: 'block' }}>Affiliate: {r.affiliate_attribution.affiliate}{r.affiliate_attribution.review_status === 'flagged' ? ' (flagged)' : ''}{r.affiliate_commission ? ` · ${formatNaira(r.affiliate_commission.amount)} ${meta(COMMISSION_STATUS, r.affiliate_commission.status).label.toLowerCase()}` : ''}</span>}
        {!r.referring_agent && !r.affiliate_attribution && <span style={{ color: gray500 }}>None</span>}
      </span>
    ) },
    { key: 'status', label: 'Status', render: (r) => <span><Pill label={meta(NOTICE_STATUS, r.status).label} type={meta(NOTICE_STATUS, r.status).tone} />{r.plan_payment_status && r.plan_payment_status !== 'success' && <Pill label={r.plan_payment_status} type="red" style={{ marginLeft: 4 }} />}{r.receipt_number && <span style={{ display: 'block', fontSize: 11, color: gray500 }}>Receipt {r.receipt_number}</span>}{r.rejection_reason && <span style={{ display: 'block', fontSize: 11, color: gray500 }}>{r.rejection_reason}</span>}</span> },
    { key: 'actions', label: '', render: (r) => (
      <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {r.status === 'submitted' && <TealBtn onClick={() => confirm(r)}>Confirm</TealBtn>}
        {r.status === 'submitted' && <GhostBtn onClick={() => reject(r)}>Reject</GhostBtn>}
        {r.status === 'confirmed' && r.plan_payment_id && r.plan_payment_status === 'success' && <GhostBtn onClick={() => reverse(r.plan_payment_id, `payment ${r.bank_reference}`)}>Reverse</GhostBtn>}
      </span>
    ) },
  ]

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 22, color: navy }}>Manual payments</h1>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: gray600 }}>Bank transfers reported by businesses. Confirm only money that has arrived; confirmation renews the plan and settles commissions exactly like an online payment.</p>
      </div>
      <Card style={{ padding: 16 }}>
        <form onSubmit={(e) => { e.preventDefault(); setQuery(search.trim()) }} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', marginBottom: 12 }}>
          <Select label="Status" id="mp-status" value={status} onChange={setStatus} placeholder="All" options={Object.entries(NOTICE_STATUS).map(([value, m]) => ({ value, label: m.label }))} style={{ minWidth: 170 }} />
          <Input label="Search" id="mp-search" value={search} onChange={setSearch} placeholder="Bank reference or business" style={{ flex: '1 1 220px' }} />
          <TealBtn type="submit">Search</TealBtn>
          <GhostBtn type="button" onClick={load} aria-label="Refresh payments"><RefreshCw size={14} /></GhostBtn>
          <GhostBtn type="button" onClick={() => reverse(null, 'a plan payment')} style={{ marginLeft: 'auto' }}>Reverse another payment…</GhostBtn>
        </form>
        {state.loading ? <Loading text="Loading payments…" />
          : state.error ? <ErrorState message={state.error} onRetry={load} />
          : <DataTable rows={state.rows} columns={columns} pageSize={25}
              empty={<Empty title={status === 'submitted' ? 'No transfers waiting' : 'Nothing matches'} description={status === 'submitted' ? 'Businesses report bank transfers from Settings › Billing. They appear here for review.' : 'Try another status or search.'} />} />}
      </Card>
      <ActionDialog open={!!dialog} {...(dialog || {})} onClose={() => setDialog(null)} />
      <Toast msg={msg} type={type} />
    </div>
  )
}
