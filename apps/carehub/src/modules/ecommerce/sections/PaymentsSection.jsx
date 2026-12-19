// Commerce > Payments: where the merchant sees money for online orders, without CareHub becoming a second payment
// processor. Every figure is read from the records the payment, refund and payout engines already keep (through the
// read-only functions of carehub_20270409); nothing here can change a payment. Paystack confirms payments, the
// settlement engine applies them, the refund engine refunds them, and payouts leave from the business wallet.
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Banknote, CreditCard, Clock, XCircle, RotateCcw, Percent, Wallet, Send, ShieldCheck } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { SectionCard, MetricGrid, StatCard, DataTable, Empty, ErrorState, FilterBar, SearchBar, Sel, GhostBtn, Loading } from '../../../components/ui'
import { Pager, ALL_ROWS } from '@care-ecosystem/design-system/components/ui'
import PeriodFilter from '../../../components/PeriodFilter'
import { periodBounds, presetPeriod } from '../../../lib/datePeriods'
import { todayDate } from '../../../lib/utils'
import CommerceBadge from '../components/CommerceBadge'
import { ORDER_CHANNELS, orderChannelLabel } from '../services/orderChannels'
import { PAYMENT_STATUSES, RECONCILIATION_KINDS, formatNaira } from '../services/commerceStatus'
import { periodRange } from '../services/commerceMetrics'
import { MIGRATION } from '../repositories/commercePayments'

const { gray600, gray500, navy, border, tealDeep, danger, warning } = theme

export const PAYMENT_VIEWS = [['transactions', 'Transactions'], ['refunds', 'Refunds and returns'], ['payouts', 'Payouts'], ['reconciliation', 'Reconciliation']]
const SEVERITY_TONE = { critical: 'red', warning: 'amber', info: 'blue' }

function Unavailable() {
  return (
    <div role='status' style={{ padding: 14, borderRadius: 10, background: theme.infoBg, fontSize: 13, color: navy }}>
      <strong>The payments view is not switched on yet.</strong> It needs a database update ({MIGRATION}). Until then, each order still shows whether it is paid, in Orders.
    </div>
  )
}

function useAsync(fn, deps) {
  const [s, set] = useState({ status: 'loading', data: null, error: '' })
  const run = async () => {
    set((p) => ({ ...p, status: 'loading', error: '' }))
    try {
      const res = await fn()
      set(res && res.available === false ? { status: 'unavailable', data: null, error: '' } : { status: 'ready', data: res?.data ?? res, error: '' })
    } catch (e) {
      set({ status: 'error', data: null, error: e.message || 'Could not load this.' })
    }
  }
  useEffect(() => { run() }, deps)
  return [s, run]
}

function Summary({ s }) {
  const o = s.orders || {}; const c = s.collected || {}; const r = s.refunds || {}; const cr = s.credits || {}; const p = s.payouts || {}; const late = s.late_payments || {}
  return (
    <MetricGrid label='Payment figures' minColumn={180}>
      <StatCard compact icon={<Banknote />} label='Confirmed sales' value={formatNaira(o.confirmed_kobo)} sub={`${o.confirmed_count || 0} paid orders, not cancelled or returned`} />
      <StatCard compact icon={<CreditCard />} label='Collected through Paystack' value={formatNaira(c.kobo)} sub={`${c.count || 0} payments settled · Paystack fees ${formatNaira(c.provider_fee_kobo)}`} />
      <StatCard compact icon={<Clock />} label='Awaiting payment' value={formatNaira(o.pending_kobo)} sub={`${o.pending_count || 0} orders not paid yet`} tone={o.pending_count ? 'warning' : undefined} />
      <StatCard compact icon={<XCircle />} label='Failed payments' value={String(o.failed_count || 0)} sub={late.count ? `${late.count} late payments refunded` : 'Orders whose payment failed'} />
      <StatCard compact icon={<RotateCcw />} label='Refunded' value={formatNaira(r.completed_kobo)} sub={`${r.completed_count || 0} completed · ${r.open_count || 0} in progress${r.failed_count ? ` · ${r.failed_count} failed` : ''}`} tone={r.failed_count ? 'danger' : undefined} />
      <StatCard compact icon={<Percent />} label='Commission' value={formatNaira(cr.commission_kobo)} sub='Deducted from your share of paid orders' />
      <StatCard compact icon={<Wallet />} label='Your net proceeds' value={formatNaira(cr.net_kobo)} sub={`${formatNaira(cr.held_kobo)} held until delivery · ${formatNaira(cr.released_kobo)} in your wallet`} />
      <StatCard compact icon={<Send />} label='Payouts to your bank' value={formatNaira(p.completed_kobo)} sub={`${p.in_progress_count || 0} in progress · from your wallet, all earnings`} />
    </MetricGrid>
  )
}

function Transactions({ brand, repo, range, onOpenOrder }) {
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [paymentStatus, setPaymentStatus] = useState('')
  const [channel, setChannel] = useState('')
  const [page, setPage] = useState(0)
  const [size, setSize] = useState(25)
  useEffect(() => { const t = setTimeout(() => { setQuery(search.trim()); setPage(0) }, 350); return () => clearTimeout(t) }, [search])
  const [s, reload] = useAsync(() => repo.ledger(brand.id, { ...range, channel, paymentStatus, search: query, page: page + 1, pageSize: size }),
    [brand.id, range.from?.getTime(), range.to?.getTime(), channel, paymentStatus, query, page, size])
  if (s.status === 'unavailable') return <Unavailable />
  const rows = (s.data?.rows || []).map((r) => ({ ...r, id: `${r.source}-${r.id}` }))
  const total = s.data?.total || 0
  return (
    <>
      <FilterBar label='Transaction filters'>
        <SearchBar label='Search payments' value={search} onChange={setSearch} placeholder='Order ref, payment ref or customer' />
        <Sel id='payments-status' aria-label='Order payment status' value={paymentStatus} onChange={(v) => { setPaymentStatus(v); setPage(0) }} placeholder='Any payment status' options={Object.entries(PAYMENT_STATUSES).map(([value, x]) => ({ value, label: x.label }))} />
        <Sel id='payments-channel' aria-label='Payment sales channel' value={channel} onChange={(v) => { setChannel(v); setPage(0) }} placeholder='All channels' options={ORDER_CHANNELS} />
      </FilterBar>
      <div style={{ marginTop: 10 }}>
        <DataTable rows={rows} loading={s.status === 'loading' && rows.length === 0} error={s.status === 'error' ? s.error : ''} onRetry={reload} total={total}
          count={`${total} payment${total === 1 ? '' : 's'}`}
          empty={<Empty title='No payments in this period' description='Payments appear here when customers pay for online orders.' />}
          columns={[
            { key: 'reference', label: 'Payment', render: (r) => <span style={{ fontSize: 12 }}><strong>{r.reference}</strong><span style={{ display: 'block', color: gray500 }}>{new Date(r.created_at).toLocaleString()}</span></span> },
            { key: 'order', label: 'Order', render: (r) => (
              <GhostBtn type='button' onClick={() => onOpenOrder(r.order_id)} aria-label={`Open order ${r.order_ref}`}>{r.order_ref}</GhostBtn>
            ) },
            { key: 'channel', label: 'Channel', render: (r) => <span style={{ fontSize: 12 }}>{orderChannelLabel(r)}</span> },
            { key: 'amount', label: 'Amount', align: 'right', render: (r) => <span style={{ fontWeight: 800, fontSize: 12 }}>{formatNaira(r.amount_kobo)}</span> },
            { key: 'status', label: 'Payment attempt', render: (r) => <CommerceBadge kind={r.source === 'intent' ? 'intent' : 'attempt'} value={r.status} /> },
            { key: 'orderPayment', label: 'Order', render: (r) => <CommerceBadge kind='payment' value={r.order_payment_status} /> },
          ]} />
        <Pager total={total} page={page} size={size} busy={s.status === 'loading'} onPageChange={setPage} onSizeChange={(next, p) => { setSize(next === ALL_ROWS ? 200 : next); setPage(next === ALL_ROWS ? 0 : p) }} />
      </div>
    </>
  )
}

function Refunds({ brand, ordersRepo, range, onOpenOrder }) {
  const [s, reload] = useAsync(() => ordersRepo.listOrdersPage(brand.id, { status: ['refund_requested', 'refunded', 'cancelled', 'disputed'], ...range, pageSize: 100 }),
    [brand.id, range.from?.getTime(), range.to?.getTime()])
  // a cancelled order that was never paid has nothing to refund
  const rows = (s.data?.rows || []).filter((o) => o.status !== 'cancelled' || ['paid', 'refunded'].includes(o.payment_status))
  return (
    <>
      <p style={{ margin: '0 0 10px', fontSize: 12, color: gray600 }}>Orders that were cancelled after payment, returned or disputed in this period. Open an order to see its refund and return, and to decide a return (owner only). Refunds are paid by the refund engine through Paystack; they cannot be marked done by hand.</p>
      <DataTable rows={rows} loading={s.status === 'loading'} error={s.status === 'error' ? s.error : ''} onRetry={reload} pageSize={25}
        empty={<Empty title='No refunds or returns in this period' description='Cancelled paid orders and returns appear here.' />}
        columns={[
          { key: 'order', label: 'Order', render: (o) => <GhostBtn type='button' onClick={() => onOpenOrder(o.id)} aria-label={`Open order ${o.order_ref}`}>{o.order_ref}</GhostBtn> },
          { key: 'customer', label: 'Customer', render: (o) => <span style={{ fontSize: 12 }}>{o.customer_name || 'Customer'}</span> },
          { key: 'placed', label: 'Placed', render: (o) => <span style={{ fontSize: 12 }}>{new Date(o.created_at).toLocaleDateString()}</span> },
          { key: 'payment', label: 'Payment', render: (o) => <CommerceBadge kind='payment' value={o.payment_status} /> },
          { key: 'fulfilment', label: 'Order', render: (o) => <CommerceBadge kind='fulfilment' value={o.status} /> },
          { key: 'total', label: 'Total', align: 'right', render: (o) => <span style={{ fontWeight: 800, fontSize: 12 }}>{formatNaira(o.total_kobo)}</span> },
        ]} />
    </>
  )
}

function Payouts({ brand, walletRepo, isOwner }) {
  const [s, reload] = useAsync(async () => {
    const [wallet, payouts] = await Promise.all([walletRepo.getWallet(brand.id), walletRepo.getWithdrawals(brand.id, { columns: 'id,amount,status,bank_name,created_at,updated_at' })])
    return { wallet: Array.isArray(wallet) ? wallet[0] || null : wallet, payouts: payouts || [] }
  }, [brand.id])
  if (s.status === 'loading') return <Loading text='Loading payouts…' />
  if (s.status === 'error') return <ErrorState message={s.error} onRetry={reload} />
  const w = s.data.wallet || { available_balance: 0, held_balance: 0 }
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <MetricGrid label='Business wallet' minColumn={180}>
        <StatCard compact icon={<Wallet />} label='Available to withdraw' value={formatNaira(w.available_balance)} sub='Your released share of delivered orders and other earnings' />
        <StatCard compact icon={<Clock />} label='Held' value={formatNaira(w.held_balance)} sub='Released after delivery and the return window' />
      </MetricGrid>
      <p style={{ margin: 0, fontSize: 12, color: gray600 }}>{isOwner ? <>Withdraw to your bank from <Link to='/dashboard/wallet' style={{ color: tealDeep, fontWeight: 700 }}>Wallet</Link>. Payouts are sent by Paystack; bank details are never shown here.</> : 'The business owner withdraws to the bank from Wallet.'}</p>
      <DataTable rows={s.data.payouts} pageSize={25}
        empty={<Empty title='No payouts yet' description='Withdrawals from the business wallet appear here.' />}
        columns={[
          { key: 'created_at', label: 'Requested', render: (p) => <span style={{ fontSize: 12 }}>{new Date(p.created_at).toLocaleString()}</span> },
          { key: 'bank', label: 'Bank', render: (p) => <span style={{ fontSize: 12 }}>{p.bank_name || 'Bank account'}</span> },
          { key: 'amount', label: 'Amount', align: 'right', render: (p) => <span style={{ fontWeight: 800, fontSize: 12 }}>{formatNaira(p.amount)}</span> },
          { key: 'status', label: 'Status', render: (p) => <CommerceBadge kind='payout' value={p.status} /> },
        ]} />
    </div>
  )
}

function Reconciliation({ brand, repo, onOpenOrder }) {
  const [s, reload] = useAsync(() => repo.reconciliation(brand.id), [brand.id])
  if (s.status === 'unavailable') return <Unavailable />
  if (s.status === 'loading') return <Loading text='Checking your payment records…' />
  if (s.status === 'error') return <ErrorState message={s.error} onRetry={reload} />
  const findings = s.data?.findings || []
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <p style={{ margin: 0, fontSize: 12, color: gray600 }}>Orders, payments, refunds and your share checked against each other, with the platform's own reconciliation. Checked {new Date(s.data.checked_at).toLocaleString()}. Read-only: corrections are made by the payment engines and CareHub support.</p>
        <GhostBtn type='button' onClick={reload}>Check again</GhostBtn>
      </div>
      {findings.length === 0 ? (
        <p role='status' style={{ margin: 0, padding: 12, borderRadius: 10, background: theme.successBg, color: theme.success, fontSize: 13, display: 'flex', gap: 8, alignItems: 'center' }}><ShieldCheck size={16} aria-hidden /> Everything matches. No open issues.</p>
      ) : (
        <ul aria-label='Reconciliation findings' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
          {findings.map((f, i) => {
            const k = RECONCILIATION_KINDS[f.kind]
            return (
              <li key={`${f.kind}-${f.order_id}-${i}`} style={{ border: `1px solid ${border}`, borderLeft: `4px solid ${f.severity === 'critical' ? danger : f.severity === 'warning' ? warning : theme.info}`, borderRadius: 10, padding: 10, display: 'grid', gap: 4 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 13, color: navy }}>{k?.title || f.kind.replace(/_/g, ' ')}</strong>
                  <CommerceBadge kind='severity' value={f.severity} label={f.severity === 'critical' ? 'Needs attention' : f.severity === 'warning' ? 'Check' : 'For information'} tone={SEVERITY_TONE[f.severity]} />
                  {f.source === 'platform' && <span style={{ fontSize: 11, color: gray500 }}>Found by CareHub's reconciliation</span>}
                  {f.order_id && <GhostBtn type='button' onClick={() => onOpenOrder(f.order_id)} aria-label={`Open order ${f.order_ref}`}>Order {f.order_ref}</GhostBtn>}
                </div>
                <span style={{ fontSize: 12, color: gray600 }}>{f.detail}</span>
                {k?.next && <span style={{ fontSize: 12, color: navy }}>{k.next}</span>}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export default function PaymentsSection({ brand, isOwner, paymentsRepo, ordersRepo, walletRepo, onOpenOrder }) {
  const [view, setView] = useState('transactions')
  const [period, setPeriod] = useState(() => presetPeriod('last_30', todayDate()))
  const bounds = periodBounds(period)
  const range = useMemo(() => periodRange(bounds), [bounds.from, bounds.to])
  const [summary, reloadSummary] = useAsync(() => paymentsRepo.summary(brand.id, range), [brand.id, range])

  return (
    <SectionCard title='Payments' sub='Money for your online orders, as Paystack and CareHub recorded it. Payments are confirmed automatically and cannot be marked as paid by hand.'
      actions={<GhostBtn type='button' onClick={reloadSummary}>Refresh</GhostBtn>}>
      <div style={{ display: 'grid', gap: 14 }}>
        <PeriodFilter value={period} onChange={setPeriod} label='Payments period' />
        {summary.status === 'loading' ? <Loading text='Adding up payments…' /> : summary.status === 'error' ? <ErrorState message={summary.error} onRetry={reloadSummary} />
          : summary.status === 'unavailable' ? <Unavailable /> : <Summary s={summary.data || {}} />}
        <div role='tablist' aria-label='Payments views' style={{ display: 'flex', gap: 4, overflowX: 'auto', borderBottom: `1px solid ${border}` }}>
          {PAYMENT_VIEWS.map(([k, label]) => (
            <button key={k} type='button' role='tab' id={`payments-tab-${k}`} aria-selected={view === k} aria-controls={`payments-panel-${k}`} onClick={() => setView(k)}
              style={{ flex: 'none', padding: '10px 12px', border: 0, background: 'none', cursor: 'pointer', fontWeight: view === k ? 700 : 500, color: view === k ? tealDeep : gray600, borderBottom: `2px solid ${view === k ? tealDeep : 'transparent'}`, minHeight: 44 }}>
              {label}
            </button>
          ))}
        </div>
        <div role='tabpanel' id={`payments-panel-${view}`} aria-labelledby={`payments-tab-${view}`}>
          {view === 'transactions' && <Transactions brand={brand} repo={paymentsRepo} range={range} onOpenOrder={onOpenOrder} />}
          {view === 'refunds' && <Refunds brand={brand} ordersRepo={ordersRepo} range={range} onOpenOrder={onOpenOrder} />}
          {view === 'payouts' && <Payouts brand={brand} walletRepo={walletRepo} isOwner={isOwner} />}
          {view === 'reconciliation' && <Reconciliation brand={brand} repo={paymentsRepo} onOpenOrder={onOpenOrder} />}
        </div>
      </div>
    </SectionCard>
  )
}
