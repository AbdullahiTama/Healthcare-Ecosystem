import { useMemo, useState } from 'react'
import { BarChart2, Receipt, ShoppingBag, Wallet, ArrowRight } from 'lucide-react'
import { theme } from '../../styles/theme'
import { fmt } from '../../lib/utils'
import { ownMethods } from '../pos/salesReport'
import { useSalesReportData } from '../pos/useSalesReportData'
import { TREND_RANGES, trendWindows, salesTrend } from './salesTrend'
import { ChartCard, TrendChart, BarList, MetricGrid, StatCard, ChangeIndicator } from '../../components/ui'

const { tealDeep, tealMist, border, gray600, navy } = theme

// Money received by how it was paid: the payment ledger's own methods, in the
// order Sales & Accounts lists them. "Unspecified" only when it holds money.
const METHOD_ROWS = [['Cash', 'Cash'], ['Transfer', 'Transfer'], ['POS', 'Card (POS)'], ['Unspecified', 'Not recorded']]

// "Sales performance" on the dashboard: the last 7 or 30 complete days against
// the days just before them, for whoever may see the business's sales report.
// One read covers both periods (salesTrend.trendWindows); every figure is the
// Sales & Accounts arithmetic on those rows (salesTrend.js).
export default function SalesPerformance({ businessId, today, onOpenReport, isMobile }) {
  const [rangeKey, setRangeKey] = useState(TREND_RANGES[0].key)
  const range = TREND_RANGES.find((r) => r.key === rangeKey) || TREND_RANGES[0]
  const windows = useMemo(() => trendWindows(today, range.days), [today, range.days])
  const { data, isLoading, isError, refetch } = useSalesReportData(businessId, windows.range)
  const trend = useMemo(() => salesTrend(data, windows), [data, windows])

  const compared = `previous ${range.days} days`
  const loading = isLoading && !data
  const k = trend?.kpis
  // A failed read says so in words (never ₦0, never a bare dash); the charts below carry the Retry.
  const kpi = (key, render) => (loading ? '…'
    : isError || !k ? <span style={{ fontSize: theme.type.body.size, fontWeight: 700, color: gray600 }}>Couldn’t load</span>
    : render(k[key].value))
  const change = (key) => (loading || isError || !k ? null : <ChangeIndicator change={k[key].change} comparedTo={compared} noneText={`No sales in the ${compared}`} />)

  const methods = trend
    ? [...METHOD_ROWS.slice(0, 3), ...ownMethods(trend.received).map((m) => [m, m]), METHOD_ROWS[3]].map(([key, label]) => ({ id: key, label, value: trend.received[key] || 0 }))
      .filter((r) => r.id !== 'Unspecified' || r.value > 0)
    : []
  const receivedTotal = trend?.received.total || 0

  return (
    <section aria-labelledby='sales-performance-title' style={{ display: 'flex', flexDirection: 'column', gap: theme.layout.stackGap }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: theme.space[6], flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <h2 id='sales-performance-title' style={{ margin: 0, fontSize: theme.type.h2.size, fontWeight: theme.type.h2.weight, lineHeight: theme.type.h2.lineHeight, letterSpacing: theme.type.h2.letterSpacing, color: navy }}>
            Sales performance
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: theme.type.body.size, lineHeight: theme.type.body.lineHeight, color: gray600 }}>
            The last {range.days} full days, up to yesterday, compared with the {range.days} days before.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: theme.space[4], flexWrap: 'wrap' }}>
          <div role='group' aria-label='Sales performance period' style={{ display: 'flex', gap: theme.space[3] }}>
            {TREND_RANGES.map((r) => {
              const on = r.key === rangeKey
              return (
                <button key={r.key} type='button' aria-pressed={on} onClick={() => setRangeKey(r.key)}
                  style={{ minHeight: 32, padding: '5px 12px', borderRadius: theme.radius.full, border: `1px solid ${on ? tealDeep : border}`, background: on ? tealMist : 'white', color: on ? tealDeep : gray600, fontSize: theme.type.bodySm.size, fontWeight: 700, cursor: 'pointer' }}>
                  {r.label}
                </button>
              )
            })}
          </div>
          {onOpenReport && (
            <button type='button' onClick={onOpenReport}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 32, padding: '5px 4px', border: 'none', background: 'none', color: tealDeep, fontSize: theme.type.bodySm.size, fontWeight: 700, cursor: 'pointer' }}>
              Sales &amp; Accounts <ArrowRight size={14} aria-hidden='true' />
            </button>
          )}
        </div>
      </div>

      <MetricGrid label={`Sales, last ${range.days} days`} minColumn={160}>
        <StatCard icon={<BarChart2 />} label='Total sales' value={kpi('sales', fmt)} sub={change('sales')} />
        <StatCard icon={<Receipt />} label='Transactions' value={kpi('transactions', (v) => v.toLocaleString('en-NG'))} sub={change('transactions')} />
        <StatCard icon={<ShoppingBag />} label='Average sale' value={kpi('average', fmt)} sub={change('average')} />
        <StatCard icon={<Wallet />} label='Money received' value={kpi('received', fmt)}
          sub={loading || isError || !k ? null : (
            <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <ChangeIndicator change={k.received.change} comparedTo={compared} noneText={`Nothing received in the ${compared}`} />
              <span style={{ color: gray600 }}>After refunds{trend.estimated ? ' · estimated from sales' : ''}</span>
            </span>
          )} />
      </MetricGrid>

      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: theme.layout.stackGap, alignItems: 'start' }}>
        <ChartCard
          title='Daily sales'
          sub={`Total sales each day${trend?.refunds > 0 ? ` · ${fmt(trend.refunds)} refunded in this period, shown in Sales & Accounts` : ''}`}
          headingLevel={3}
          loading={loading}
          error={isError ? 'Sales for this period could not be loaded.' : null}
          onRetry={() => refetch()}
          empty={!!trend && trend.empty}
          emptyMessage={`No sales in the last ${range.days} days or the ${range.days} days before.`}
          style={{ gridColumn: isMobile ? undefined : '1 / -1', minWidth: 0 }}
        >
          {trend && (
            <TrendChart
              label={`Daily sales, last ${range.days} days`}
              current={trend.current}
              previous={trend.previous}
              currentLabel={`Last ${range.days} days`}
              previousLabel={`Previous ${range.days} days`}
              format={fmt}
              formatAxis={(v) => '₦' + new Intl.NumberFormat('en-NG', { notation: 'compact', maximumFractionDigits: 1 }).format(v)}
            />
          )}
        </ChartCard>

        <ChartCard
          title='Money received by method'
          sub={trend ? `${fmt(receivedTotal)} received in the last ${range.days} days, before refunds` : undefined}
          headingLevel={3}
          loading={loading}
          error={isError ? 'Payments for this period could not be loaded.' : null}
          onRetry={() => refetch()}
          empty={!!trend && receivedTotal === 0}
          emptyMessage={`No money received in the last ${range.days} days.`}
          minHeight={120}
          style={{ minWidth: 0 }}
        >
          <BarList label='Money received by payment method' items={methods.map((m) => ({ ...m, hint: receivedTotal > 0 ? `${Math.round((m.value / receivedTotal) * 100)}% of money received` : undefined }))} format={fmt} max={receivedTotal} />
        </ChartCard>

        <ChartCard
          title='Top products'
          sub='By sales value, with each sale’s discount shared across its items'
          headingLevel={3}
          loading={loading}
          error={isError ? 'Sales for this period could not be loaded.' : null}
          onRetry={() => refetch()}
          empty={!!trend && trend.topProducts.length === 0}
          emptyMessage={`No products sold in the last ${range.days} days.`}
          minHeight={120}
          style={{ minWidth: 0 }}
        >
          <BarList label={`Top products, last ${range.days} days`} items={(trend?.topProducts || []).map((p) => ({ ...p, hint: `${p.qty.toLocaleString('en-NG')} sold` }))} format={fmt} />
        </ChartCard>
      </div>
    </section>
  )
}
