// Commerce > Orders: one inbox for every online order, whichever storefront it came from (shop_orders is one order
// system; source_channel only says where the customer ordered). Filters and paging run in the database under RLS.
// Payment and fulfilment are shown as separate statuses; an order opens in the order drawer.
import { useEffect, useMemo, useRef, useState } from 'react'
import { ShoppingBag } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { SectionCard, DataTable, Empty, FilterBar, SearchBar, Sel, GhostBtn } from '../../../components/ui'
import { Pager, ALL_ROWS } from '@care-ecosystem/design-system/components/ui'
import PeriodFilter from '../../../components/PeriodFilter'
import { periodBounds } from '../../../lib/datePeriods'
import CommerceBadge from '../components/CommerceBadge'
import OrderDrawer from '../components/OrderDrawer'
import { ORDER_CHANNELS, orderChannel, orderChannelLabel } from '../services/orderChannels'
import { FULFILMENT_STAGES, PAYMENT_STATUSES, fulfilmentLabel, formatNaira } from '../services/commerceStatus'
import { periodRange } from '../services/commerceMetrics'

const { navy, gray500, gray600 } = theme

// "Open" is every paid order not handed over yet; the rest are single statuses.
const OPEN = ['paid', 'accepted', 'processing', 'packed', 'ready_for_pickup', 'at_pickup_station', 'in_transit']
export const ORDER_STATUS_FILTERS = [
  { value: 'open', label: 'Open (paid, not delivered)' },
  ...['paid', 'pending_payment', 'delivery_quote_pending', 'accepted', 'processing', 'ready_for_pickup', 'in_transit', 'delivered', 'cancelled', 'refund_requested', 'refunded', 'disputed']
    .map((s) => ({ value: s, label: s === 'pending_payment' ? 'Awaiting payment' : FULFILMENT_STAGES[s].label })),
]
const statusQuery = (v) => (v === 'all' ? undefined : v === 'open' ? OPEN : v)

export default function OrdersSection({ brand, ordersRepo, paymentsRepo, showToast, openOrderId, onOpenOrder, onCloseOrder, initialFilter = {}, onOrdersChanged }) {
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState(initialFilter.status || 'all')
  const [paymentStatus, setPaymentStatus] = useState('all')
  const [channel, setChannel] = useState('all')
  const [period, setPeriod] = useState({ mode: 'all' })
  const [page, setPage] = useState(0)
  const [size, setSize] = useState(25)
  const [list, setList] = useState({ status: 'loading', rows: [], total: 0, error: '' })
  const [detail, setDetail] = useState(null)
  const [openRow, setOpenRow] = useState(null)
  const live = useRef(0)

  // the search waits for typing to pause, so each keystroke is not a request
  useEffect(() => {
    const t = setTimeout(() => { setQuery(search.trim()); setPage(0) }, 350)
    return () => clearTimeout(t)
  }, [search])

  const bounds = periodBounds(period)
  const filters = useMemo(() => {
    const range = periodRange(bounds)
    const f = { status: statusQuery(status), search: query || undefined }
    if (paymentStatus !== 'all') f.paymentStatus = paymentStatus
    if (channel !== 'all') f.channel = channel
    if (range.from) f.from = range.from
    if (range.to) f.to = range.to
    return f
  }, [status, query, paymentStatus, channel, bounds.from, bounds.to])

  async function load() {
    const ticket = ++live.current
    setList((l) => ({ ...l, status: 'loading', error: '' }))
    try {
      const { rows, total } = await ordersRepo.listOrdersPage(brand.id, { ...filters, page: page + 1, pageSize: size })
      if (ticket === live.current) setList({ status: 'ready', rows, total, error: '' })
    } catch (e) {
      console.error('[commerce] orders load failed:', e)
      if (ticket === live.current) setList({ status: 'error', rows: [], total: 0, error: 'Could not load orders.' })
    }
  }
  useEffect(() => { load() }, [brand.id, filters, page, size])

  // the open order: from the URL (a notification link) or a row
  async function readOrder(id) {
    try {
      const d = await ordersRepo.getOrder(id)
      if (!d) {
        showToast('This order could not be found for your business', { type: 'error' })
        onCloseOrder()
        return null
      }
      setDetail(d)
      return d
    } catch (e) {
      showToast('Could not load this order. Please try again.', { type: 'error' })
      onCloseOrder()
      return null
    }
  }
  useEffect(() => {
    setDetail(null)
    if (openOrderId) readOrder(openOrderId)
  }, [openOrderId])

  async function refreshOpen() {
    await Promise.all([load(), openOrderId ? readOrder(openOrderId) : null])
    onOrdersChanged?.()
  }
  async function quote(deliveryKobo) {
    await ordersRepo.quoteDelivery(openOrderId, deliveryKobo)
    showToast(`Delivery quoted: ${formatNaira(deliveryKobo)}. The customer has been asked to pay.`, { type: 'success' })
    await refreshOpen()
  }

  const filtered = status !== 'all' || paymentStatus !== 'all' || channel !== 'all' || !!query || period.mode !== 'all'
  const clear = () => { setStatus('all'); setPaymentStatus('all'); setChannel('all'); setSearch(''); setQuery(''); setPeriod({ mode: 'all' }); setPage(0) }
  const pick = (setter) => (v) => { setter(v || 'all'); setPage(0) }

  return (
    <SectionCard title='Orders' sub='Every online order, from CareFind and your website. Customers pay online before you prepare an order.'>
      <FilterBar label='Order filters' right={filtered ? <GhostBtn type='button' onClick={clear}>Clear filters</GhostBtn> : null}>
        <SearchBar label='Search orders' value={search} onChange={setSearch} placeholder='Order ref, customer, phone or payment ref' />
        <Sel id='orders-status' aria-label='Order status' value={status === 'all' ? '' : status} onChange={pick(setStatus)} placeholder='All statuses' options={ORDER_STATUS_FILTERS} />
        <Sel id='orders-payment' aria-label='Payment status' value={paymentStatus === 'all' ? '' : paymentStatus} onChange={pick(setPaymentStatus)} placeholder='Any payment' options={Object.entries(PAYMENT_STATUSES).map(([value, s]) => ({ value, label: s.label }))} />
        <Sel id='orders-channel' aria-label='Sales channel' value={channel === 'all' ? '' : channel} onChange={pick(setChannel)} placeholder='All channels' options={ORDER_CHANNELS} />
      </FilterBar>
      <div style={{ margin: '10px 0' }}><PeriodFilter value={period} onChange={(p) => { setPeriod(p); setPage(0) }} label='Order date' /></div>

      <DataTable
        rows={list.rows}
        loading={list.status === 'loading' && list.rows.length === 0}
        error={list.status === 'error' ? list.error : ''}
        onRetry={load}
        total={list.total}
        count={`${list.total} order${list.total === 1 ? '' : 's'}${bounds.from || bounds.to ? ` · ${bounds.label}` : ''}`}
        empty={filtered
          ? <Empty icon={<ShoppingBag size={32} />} title='No orders match these filters' description='Clear a filter or choose another period.' action='Clear filters' onAction={clear} cause='filtered' />
          : <Empty icon={<ShoppingBag size={32} />} title='No online orders yet' description='Orders appear here when customers buy your products on CareFind or on your website.' />}
        columns={[
          { key: 'order', label: 'Order', render: (o) => (
            <button type='button' onClick={() => { setOpenRow(o); onOpenOrder(o.id) }} aria-label={`Open order ${o.order_ref}`}
              style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left', color: navy, font: 'inherit' }}>
              <span style={{ fontWeight: 800, fontSize: 13, textDecoration: 'underline' }}>{o.order_ref}</span>
              <span style={{ display: 'block', fontSize: 11, color: orderChannel(o) === 'business_website' ? theme.info : gray600 }}>{orderChannelLabel(o)}</span>
            </button>
          ) },
          { key: 'customer', label: 'Customer', render: (o) => (
            <span style={{ fontSize: 12 }}>{o.customer_name || 'Customer'}<span style={{ display: 'block', color: gray500 }}>{o.delivery_preference === 'pickup' ? 'Pickup' : 'Home delivery'}</span></span>
          ) },
          { key: 'placed', label: 'Placed', render: (o) => <time dateTime={o.created_at} style={{ fontSize: 12 }}>{new Date(o.created_at).toLocaleDateString()}</time> },
          { key: 'items', label: 'Items', render: (o) => {
            const items = o.shop_order_items || []
            return <span style={{ fontSize: 12, color: gray600 }}>{items.slice(0, 2).map((i) => `${i.product_name} × ${i.quantity}`).join(', ')}{items.length > 2 ? ` and ${items.length - 2} more` : ''}</span>
          } },
          { key: 'payment', label: 'Payment', render: (o) => <CommerceBadge kind='payment' value={o.payment_status} /> },
          { key: 'fulfilment', label: 'Fulfilment', render: (o) => <CommerceBadge kind='fulfilment' value={o.status} label={fulfilmentLabel(o)} /> },
          { key: 'total', label: 'Total', align: 'right', render: (o) => <span style={{ fontWeight: 800, fontSize: 12 }}>{formatNaira(o.total_kobo)}</span> },
        ]}
      />
      <Pager total={list.total} page={page} size={size} busy={list.status === 'loading'}
        onPageChange={setPage} onSizeChange={(next, p) => { setSize(next === ALL_ROWS ? 100 : next); setPage(next === ALL_ROWS ? 0 : p) }} />
      {size === 100 && list.total > 100 && <p style={{ margin: '6px 0 0', fontSize: 12, color: gray500 }}>Orders are shown up to 100 at a time.</p>}

      {openOrderId && (
        <OrderDrawer order={detail || openRow || { id: openOrderId, order_ref: '' }} detail={detail} ordersRepo={ordersRepo} paymentsRepo={paymentsRepo}
          showToast={showToast} onClose={() => { setOpenRow(null); onCloseOrder() }} onChanged={refreshOpen} onQuote={quote} />
      )}
    </SectionCard>
  )
}
