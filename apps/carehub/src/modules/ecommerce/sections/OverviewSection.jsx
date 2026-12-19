// Commerce > Overview: how the online store is doing, from the business's own orders and listings. Every figure is
// counted from real records (services/commerceMetrics.js says what each one counts); with no orders the figures are 0
// and the charts say there is nothing yet. Money confirmed through Paystack is the Payments section's.
import { useEffect, useMemo, useState } from 'react'
import { Banknote, ShoppingBag, Clock, Truck, Users, RotateCcw, Package, AlertTriangle, CheckCircle2 } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { SectionCard, MetricGrid, StatCard, ChartCard, Sparkline, BarList, ActivityList } from '../../../components/ui'
import PeriodFilter from '../../../components/PeriodFilter'
import { periodBounds, presetPeriod } from '../../../lib/datePeriods'
import { todayDate } from '../../../lib/utils'
import CommerceBadge from '../components/CommerceBadge'
import { ATTENTION_STATUSES, bestSellers, commerceAlerts, ordersByChannel, periodRange, salesSummary, salesTrend } from '../services/commerceMetrics'
import { formatNaira, stockState } from '../services/commerceStatus'
import { orderChannelLabel } from '../services/orderChannels'

const { gray600 } = theme

export default function OverviewSection({ brand, approved, listings, canOrders, canPublish, ordersRepo, onGoTo, onOpenOrder }) {
  const [period, setPeriod] = useState(() => presetPeriod('last_30', todayDate()))
  const bounds = periodBounds(period)
  const [state, setState] = useState({ status: canOrders ? 'loading' : 'skipped', orders: [], error: '' })

  async function load() {
    if (!canOrders) return
    setState((s) => ({ ...s, status: 'loading', error: '' }))
    try {
      const orders = await ordersRepo.listOrdersForPeriod(brand.id, periodRange(bounds))
      setState({ status: 'ready', orders: orders || [], error: '' })
    } catch (e) {
      console.error('[commerce] overview orders failed:', e)
      setState({ status: 'error', orders: [], error: 'Could not load orders for this period.' })
    }
  }
  useEffect(() => { load() }, [brand.id, bounds.from, bounds.to, canOrders])

  // what waits on the merchant, over the whole inbox (not just this period): one count per status
  const [counts, setCounts] = useState({})
  useEffect(() => {
    if (!canOrders) return
    let live = true
    Promise.all(Object.entries(ATTENTION_STATUSES).map(async ([key, status]) => {
      const { total } = await ordersRepo.listOrdersPage(brand.id, { status, page: 1, pageSize: 1 })
      return [key, total]
    }))
      .then((pairs) => { if (live) setCounts(Object.fromEntries(pairs)) })
      .catch((e) => console.error('[commerce] attention counts failed:', e))
    return () => { live = false }
  }, [brand.id, canOrders])

  const orders = state.orders
  const s = useMemo(() => salesSummary(orders), [orders])
  const trend = useMemo(() => salesTrend(orders, bounds), [orders, bounds.from, bounds.to])
  const channels = useMemo(() => ordersByChannel(orders), [orders])
  const best = useMemo(() => bestSellers(orders, 5), [orders])
  const alerts = commerceAlerts({ approved, counts, listings, canOrders, canPublish })
  const live = listings.filter((r) => r.ecommerce?.status === 'Active' && !r.ecommerce?.is_restricted)
  const soldOut = live.filter((r) => stockState(r.product).key === 'out').length
  const recent = [...orders].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 6)
  const loading = state.status === 'loading'
  const error = state.status === 'error' ? state.error : null

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <SectionCard title='Needs attention' sub='What is waiting for you, from your orders and products.'>
        <ActivityList label='Needs attention' items={alerts.map((a) => ({
          id: a.key, tone: a.tone, title: a.title, meta: a.meta, icon: <AlertTriangle size={14} aria-hidden />, onClick: () => onGoTo(a.section, a.filter),
        }))} emptyMessage='Nothing needs your attention right now.' />
      </SectionCard>

      {canOrders && (
        <SectionCard title='Sales' sub={`Orders placed ${bounds.label === 'All time' ? 'at any time' : `in ${bounds.label}`}. A sale counts once its payment is confirmed and it is not cancelled or returned.`}
          actions={<PeriodFilter value={period} onChange={setPeriod} label='Overview period' />}>
          <MetricGrid label='Sales figures' minColumn={170}>
            <StatCard compact icon={<Banknote />} label='Confirmed sales' value={loading ? '…' : formatNaira(s.confirmedKobo)} sub={`${s.confirmedCount} paid orders`} />
            <StatCard compact icon={<ShoppingBag />} label='Orders placed' value={loading ? '…' : String(s.placed)} sub={`${s.awaitingCount} awaiting payment`} onClick={() => onGoTo('orders', {})} />
            <StatCard compact icon={<Banknote />} label='Average order' value={loading ? '…' : s.averageKobo == null ? 'No sales yet' : formatNaira(s.averageKobo)} sub='Confirmed sales ÷ paid orders' />
            <StatCard compact icon={<Truck />} label='To fulfil' value={loading ? '…' : String(s.toFulfilCount)} sub='Paid, not delivered yet' tone={s.toFulfilCount ? 'warning' : undefined} onClick={() => onGoTo('orders', { status: 'open' })} />
            <StatCard compact icon={<RotateCcw />} label='Refunds' value={loading ? '…' : formatNaira(s.refundedKobo + s.refundingKobo)} sub={`${s.refundedCount} refunded · ${s.refundingCount} in progress`} />
            <StatCard compact icon={<Users />} label='Customers' value={loading ? '…' : String(s.customers)} sub='Who placed an order' />
          </MetricGrid>
        </SectionCard>
      )}

      {canOrders && (
        <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
          <ChartCard title='Sales trend' sub={`Confirmed sales per ${trend.unit}`} loading={loading} error={error} onRetry={load} empty={!trend.points.some((p) => p.kobo > 0)} emptyMessage='No confirmed sales in this period yet.' headingLevel={3}>
            <Sparkline data={trend.points.map((p) => p.kobo / 100)} height={72} label={`Confirmed sales per ${trend.unit}, ${bounds.label}: ${formatNaira(s.confirmedKobo)} in total`} format={(v) => formatNaira(Math.round(v * 100))} />
            <p style={{ margin: '8px 0 0', fontSize: 12, color: gray600 }}>{formatNaira(s.confirmedKobo)} from {s.confirmedCount} orders</p>
          </ChartCard>
          <ChartCard title='Orders by channel' sub='Where customers ordered' loading={loading} error={error} onRetry={load} empty={s.placed === 0} emptyMessage='No orders in this period yet.' headingLevel={3}>
            <BarList label='Confirmed sales by channel' items={channels.map((c) => ({ id: c.channel, label: c.label, value: c.confirmedKobo / 100, hint: `${c.orders} orders · ${c.confirmedCount} paid` }))} format={(v) => formatNaira(Math.round(v * 100))} />
          </ChartCard>
          <ChartCard title='Best sellers' sub='By confirmed sales' loading={loading} error={error} onRetry={load} empty={best.length === 0} emptyMessage='No confirmed sales in this period yet.' headingLevel={3}>
            <BarList label='Best sellers' items={best.map((b) => ({ id: b.productId || b.name, label: b.name, value: b.kobo / 100, hint: `${b.quantity} sold` }))} format={(v) => formatNaira(Math.round(v * 100))} />
          </ChartCard>
        </div>
      )}

      {canOrders && (
        <SectionCard title='Recent orders' sub='The latest orders in this period.' headingLevel={2}>
          <ActivityList label='Recent orders' items={recent.map((o) => ({
            id: o.id, title: `${o.order_ref} · ${o.customer_name || 'Customer'}`, meta: `${orderChannelLabel(o)} · ${new Date(o.created_at).toLocaleString()}`,
            badge: <CommerceBadge kind='payment' value={o.payment_status} />, value: formatNaira(o.total_kobo), icon: <ShoppingBag size={14} aria-hidden />, onClick: () => onOpenOrder(o.id),
          }))} emptyMessage={loading ? 'Loading…' : 'No orders in this period.'} />
        </SectionCard>
      )}

      {canPublish && (
        <SectionCard title='Products online' sub='Your listings across both channels, now.'>
          <MetricGrid label='Product figures' minColumn={160}>
            <StatCard compact icon={<CheckCircle2 />} label='Active listings' value={String(live.length)} sub={`${listings.filter((r) => r.ecommerce).length} listed in total`} onClick={() => onGoTo('products', { status: 'Active' })} />
            <StatCard compact icon={<Package />} label='On CareFind' value={String(live.filter((r) => ['carefind', 'both'].includes(r.publication)).length)} sub='Active and published' onClick={() => onGoTo('products', { channel: 'carefind' })} />
            <StatCard compact icon={<Package />} label='On your website' value={String(live.filter((r) => ['website', 'both'].includes(r.publication)).length)} sub='Active and published' onClick={() => onGoTo('products', { channel: 'website' })} />
            <StatCard compact icon={<Clock />} label='Out of stock' value={String(soldOut)} sub='Active listings customers cannot buy' tone={soldOut ? 'danger' : undefined} onClick={() => onGoTo('products', { stock: 'out' })} />
          </MetricGrid>
        </SectionCard>
      )}
    </div>
  )
}
