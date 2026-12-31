import { useMemo, useState } from 'react'
import { useQuery, keepPreviousData } from '@tanstack/react-query'
import { History } from 'lucide-react'
import { Modal, GhostBtn, Loading, Empty, ErrorState } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { enteredText } from '../../../lib/productUnits'
import { fmt, currentMonth } from '../../../lib/utils'
import { businessDate, businessDateTime } from '../../../lib/businessDay'
import { productRepository } from '../repositories'
import { saleRepository } from '../../pos/repositories'
import { profitRepository } from '../../reports/repositories'
import { periodRange, validatePeriod, periodLabel } from '../../reports/periodFilter'
import { productSalesMetrics, refundedSaleIds, returnsBySale } from '../../reports/profit'
import PriceHistory from '../../pricing/PriceHistory'
import { MOVEMENT_FILTERS, filterTypes, movementTypeLabel, summaryTiles, pageRange, ledgerStartNote } from '../movementHistory'

const { navy, gray600, gray500, gray400, gray50, border, danger, success, tealDeep } = theme
const PAGE_SIZE = 50
const PERIODS = [['all', 'All time'], ['day', 'Day'], ['month', 'Month'], ['year', 'Year'], ['custom', 'Custom range']]
const control = { padding: '7px 10px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '12.5px', color: navy, background: 'white' }
const th = { textAlign: 'left', padding: '8px 10px', fontSize: 11, fontWeight: 800, color: gray500, textTransform: 'uppercase', letterSpacing: '.03em', whiteSpace: 'nowrap', borderBottom: `1px solid ${border}` }
const td = { padding: '8px 10px', fontSize: 12.5, color: gray600, borderBottom: `1px solid ${border}`, verticalAlign: 'top' }
const num = (v) => (Number(v) || 0).toLocaleString('en-NG')

// Stock Management → Inventory → a product → Movement history (CAREHUB_PRODUCT_MOVEMENT_HISTORY.md).
// Every row is a stock_movements row the database wrote when the stock changed; nothing here is made up. The period is
// a [start, end) window of Lagos business days and the ledger is paged by the database. Sales figures (units sold,
// revenue, cost of sales, gross profit) come from the period's sales with the same rules as Financial Reports
// (profit.js), shown only to people who may see reports, and cost and profit only to people who may see cost prices.
export default function ProductMovementHistory({ brand, product, role, perms, onClose }) {
  const isOwner = role === 'Owner'
  const canSeeSales = isOwner || !!perms?.canViewReports
  const canSeeCost = isOwner || !!perms?.canViewCostPrice
  const [period, setPeriod] = useState('all')
  const [day, setDay] = useState(() => businessDate())
  const [month, setMonth] = useState(currentMonth())
  const [year, setYear] = useState(() => businessDate().slice(0, 4))
  const [from, setFrom] = useState(() => businessDate().slice(0, 8) + '01')
  const [to, setTo] = useState(() => businessDate())
  const [filter, setFilter] = useState('all')
  const [page, setPage] = useState(0)

  const selection = useMemo(() => ({
    period,
    ...(period === 'day' ? { day } : {}),
    ...(period === 'month' ? { month } : {}),
    ...(period === 'year' ? { year } : {}),
    ...(period === 'custom' ? { from, to } : {}),
  }), [period, day, month, year, from, to])
  const periodError = validatePeriod(selection)
  const range = periodError ? null : periodRange(selection)
  const key = [brand?.id, product?.id, JSON.stringify(selection)]
  const ready = !!brand?.id && !!product?.id && !periodError
  // Changing the period or the filter starts again at the first page.
  const choose = (fn) => (value) => { fn(value); setPage(0) }

  const summaryQuery = useQuery({
    queryKey: ['product-movement-summary', ...key],
    enabled: ready,
    queryFn: () => productRepository.getMovementSummary(brand.id, product.id, range),
  })
  const movementsQuery = useQuery({
    queryKey: ['product-movements', ...key, filter, page],
    enabled: ready,
    placeholderData: keepPreviousData,
    queryFn: () => productRepository.getMovements(brand.id, product.id, { ...range, types: filterTypes(filter), limit: PAGE_SIZE, offset: page * PAGE_SIZE }),
  })
  // Sales figures need the period's sales, so they are worked out for a chosen period only, never for all time.
  const salesQuery = useQuery({
    queryKey: ['product-sales-metrics', ...key, canSeeCost],
    enabled: ready && canSeeSales && period !== 'all',
    queryFn: async () => {
      const sales = await saleRepository.getSince(brand.id, range.from, { to: range.to })
      // What came back on refunded sales (members may read it; it carries no cost) keeps returned units out of "sold".
      const refunded = refundedSaleIds(sales)
      const [returned, recorded, currentCost] = await Promise.all([
        refunded.length ? profitRepository.getReturnLines(brand.id, refunded) : { rows: [] },
        canSeeCost ? profitRepository.getSaleCosts(brand.id, range.from, range.to) : { bySale: {} },
        canSeeCost ? profitRepository.getCurrentCosts(brand.id, [String(product.id)]) : {},
      ])
      return productSalesMetrics(sales, product.id, { recorded: recorded.bySale, currentCost, returns: returnsBySale(returned.rows) })
    },
  })

  const failed = summaryQuery.isError || movementsQuery.isError
  if (failed) console.error('[inventory] movement history failed:', (summaryQuery.error || movementsQuery.error)?.message)
  const unavailable = movementsQuery.data && movementsQuery.data.available === false
  const ledger = movementsQuery.data
  const rows = ledger?.rows || []
  const total = ledger?.total || 0
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const shown = periodLabel(selection)
  const startNote = ledgerStartNote(summaryQuery.data)

  return (
    <Modal show onClose={onClose} title={`Movement history: ${product?.name || ''}`} size='lg'
      footer={<GhostBtn onClick={onClose} style={{ flex: 1, padding: 12 }}>Close</GhostBtn>}>
      <ProductBatches product={product} />
      <PriceHistory businessId={brand?.id} product={product} />
      <div role='group' aria-label='Movement history filters' style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
        <label style={{ fontSize: 12, color: gray600, display: 'inline-flex', gap: 6, alignItems: 'center' }}>Period
          <select value={period} onChange={(e) => choose(setPeriod)(e.target.value)} style={control}>
            {PERIODS.map(([p, label]) => <option key={p} value={p}>{label}</option>)}
          </select>
        </label>
        {period === 'day' && <input type='date' aria-label='Day' value={day} max={businessDate()} onChange={(e) => choose(setDay)(e.target.value)} style={control} />}
        {period === 'month' && <input type='month' aria-label='Month' value={month} onChange={(e) => choose(setMonth)(e.target.value)} style={control} />}
        {period === 'year' && <input type='number' inputMode='numeric' aria-label='Year' value={year} min={2000} max={businessDate().slice(0, 4)} onChange={(e) => choose(setYear)(e.target.value)} style={{ ...control, width: 90 }} />}
        {period === 'custom' && (
          <>
            <label style={{ fontSize: 12, color: gray600, display: 'inline-flex', gap: 6, alignItems: 'center' }}>From
              <input type='date' value={from} max={businessDate()} onChange={(e) => choose(setFrom)(e.target.value)} style={control} />
            </label>
            <label style={{ fontSize: 12, color: gray600, display: 'inline-flex', gap: 6, alignItems: 'center' }}>To
              <input type='date' value={to} min={from || undefined} onChange={(e) => choose(setTo)(e.target.value)} style={control} />
            </label>
          </>
        )}
        <label style={{ fontSize: 12, color: gray600, display: 'inline-flex', gap: 6, alignItems: 'center' }}>Show
          <select value={filter} onChange={(e) => choose(setFilter)(e.target.value)} style={control}>
            {MOVEMENT_FILTERS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </select>
        </label>
      </div>
      <div aria-live='polite' style={{ fontSize: 12, marginBottom: 12, color: periodError ? danger : gray500 }}>
        {periodError ? <span role='alert'>{periodError}</span> : <>Showing <strong style={{ color: navy }}>{shown}</strong> · business days, Africa/Lagos</>}
      </div>

      {periodError ? (
        <Empty icon={<History size={32} />} message='Choose a valid period to see the movements.' />
      ) : summaryQuery.isLoading || (movementsQuery.isLoading && !ledger) ? (
        <Loading text='Loading movement history…' />
      ) : failed ? (
        <ErrorState message="We couldn't load this product's movement history." onRetry={() => { summaryQuery.refetch(); movementsQuery.refetch() }} />
      ) : unavailable ? (
        <Empty icon={<History size={32} />} message='Movement history will be available once the latest CareHub update is installed.' />
      ) : (
        <>
          <Summary summary={summaryQuery.data} />
          {canSeeSales && <SalesFigures period={period} query={salesQuery} canSeeCost={canSeeCost} />}
          {startNote && <div role='note' style={{ fontSize: 12, color: gray500, margin: '0 0 10px', lineHeight: 1.5 }}>{startNote}</div>}

          {rows.length === 0 ? (
            <Empty icon={<History size={32} />} message={filter === 'all' ? 'No stock movements in this period.' : 'No movements of this kind in this period.'} />
          ) : (
            <>
              <div style={{ overflowX: 'auto', border: `1px solid ${border}`, borderRadius: theme.radius.md }}>
                <table aria-label={`Stock movements of ${product?.name || 'this product'}`} style={{ width: '100%', borderCollapse: 'collapse', minWidth: 760 }}>
                  <thead style={{ background: gray50 }}>
                    <tr>
                      <th scope='col' style={th}>Date</th>
                      <th scope='col' style={th}>Type</th>
                      <th scope='col' style={th}>Reference</th>
                      <th scope='col' style={{ ...th, textAlign: 'right' }}>In</th>
                      <th scope='col' style={{ ...th, textAlign: 'right' }}>Out</th>
                      <th scope='col' style={{ ...th, textAlign: 'right' }}>Balance</th>
                      {ledger.costVisible && <th scope='col' style={{ ...th, textAlign: 'right' }}>Unit cost</th>}
                      <th scope='col' style={th}>Staff</th>
                      <th scope='col' style={th}>Branch</th>
                      <th scope='col' style={th}>Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((m) => (
                      <tr key={m.id}>
                        <td style={{ ...td, whiteSpace: 'nowrap' }}>{businessDateTime(m.created_at)}</td>
                        <td style={{ ...td, fontWeight: 700, color: navy, whiteSpace: 'nowrap' }}>{movementTypeLabel(m.type)}</td>
                        <td style={td}>{m.reference || '—'}{m.batch_number ? <div style={{ fontSize: 11, color: gray400 }}>Batch {m.batch_number}</div> : null}</td>
                        <td style={{ ...td, textAlign: 'right', color: Number(m.qty_in) ? success : gray400 }}>{Number(m.qty_in) ? '+' + num(m.qty_in) : '—'}</td>
                        <td style={{ ...td, textAlign: 'right', color: Number(m.qty_out) ? danger : gray400 }}>{Number(m.qty_out) ? '−' + num(m.qty_out) : '—'}</td>
                        <td style={{ ...td, textAlign: 'right', fontWeight: 700, color: navy }}>{m.balance_after == null ? '—' : num(m.balance_after)}</td>
                        {ledger.costVisible && <td style={{ ...td, textAlign: 'right' }}>{m.unit_cost == null ? '—' : fmt(m.unit_cost)}</td>}
                        <td style={td}>{m.staff || '—'}</td>
                        <td style={td}>{m.branch || '—'}</td>
                        <td style={{ ...td, maxWidth: 220, overflowWrap: 'anywhere' }}>{m.entered ? <strong style={{ color: navy, display: 'block' }}>Entered as {enteredText(m.entered)}</strong> : null}{m.notes || (m.entered ? '' : '—')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <nav aria-label='Movement pages' style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                <span style={{ fontSize: 12, color: gray500 }} aria-live='polite'>{pageRange({ offset: page * PAGE_SIZE, limit: PAGE_SIZE, total, shown: rows.length })}</span>
                <span style={{ display: 'inline-flex', gap: 6 }}>
                  <GhostBtn onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0 || movementsQuery.isFetching}>Previous</GhostBtn>
                  <GhostBtn onClick={() => setPage((p) => Math.min(pages - 1, p + 1))} disabled={page >= pages - 1 || movementsQuery.isFetching}>Next</GhostBtn>
                </span>
              </nav>
            </>
          )}
        </>
      )}
    </Modal>
  )
}

// The product's batches with the purchase each came from (get_product_batches, carehub_20270419): batch number,
// expiry, quantity on hand, supplier and the purchase that received it. Unit cost comes back only for people who may
// see cost prices (the database decides), so the column appears only when it has values.
export function ProductBatches({ product }) {
  const [open, setOpen] = useState(true)
  const query = useQuery({
    queryKey: ['product-batches', product?.id],
    enabled: !!product?.id,
    queryFn: () => productRepository.getBatches(product.id),
  })
  if (query.isError) console.error('[inventory] product batches failed:', query.error?.message)
  const box = { padding: '10px 12px', border: `1px solid ${border}`, borderRadius: theme.radius.md, marginBottom: 12, fontSize: 12.5, color: gray600 }
  if (query.data && query.data.available === false) return null
  const rows = query.data?.rows || []
  const withCost = rows.some((b) => b.unit_cost != null)
  const today = businessDate()
  return (
    <section aria-label={`Batches of ${product?.name || 'this product'}`} style={{ marginBottom: 14 }}>
      <button type='button' onClick={() => setOpen((v) => !v)} aria-expanded={open}
        style={{ border: 'none', background: 'none', padding: '4px 0', marginBottom: 6, cursor: 'pointer', fontSize: 13, fontWeight: 800, color: navy }}>
        {open ? '▾' : '▸'} Batches{query.data ? ` (${rows.length})` : ''}
      </button>
      {!open ? null : query.isLoading ? <div style={box} role='status'>Loading batches…</div> : query.isError ? (
        <div style={box} role='alert'>
          <span style={{ color: danger }}>Batches could not be loaded.</span>{' '}
          <button type='button' onClick={() => query.refetch()} style={{ border: 'none', background: 'none', color: tealDeep, fontWeight: 700, cursor: 'pointer', padding: 0 }}>Try again</button>
        </div>
      ) : rows.length === 0 ? (
        <div style={box}>No batches recorded for this product. Purchases with a batch number or expiry date create one when received.</div>
      ) : (
        <div style={{ overflowX: 'auto', border: `1px solid ${border}`, borderRadius: theme.radius.md }}>
          <table aria-label={`Batches of ${product?.name || 'this product'}`} style={{ width: '100%', borderCollapse: 'collapse', minWidth: 640 }}>
            <thead style={{ background: gray50 }}>
              <tr>
                <th scope='col' style={th}>Batch</th>
                <th scope='col' style={th}>Expiry</th>
                <th scope='col' style={{ ...th, textAlign: 'right' }}>On hand</th>
                <th scope='col' style={{ ...th, textAlign: 'right' }}>Received</th>
                {withCost && <th scope='col' style={{ ...th, textAlign: 'right' }}>Unit cost</th>}
                <th scope='col' style={th}>Supplier</th>
                <th scope='col' style={th}>From purchase</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => {
                const expired = b.expiry_date && b.expiry_date < today
                return (
                  <tr key={b.id}>
                    <td style={{ ...td, fontWeight: 700, color: navy }}>{b.batch_number || 'No batch number'}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap', color: expired ? danger : gray600 }}>{b.expiry_date ? b.expiry_date + (expired ? ' (expired)' : '') : 'Not recorded'}</td>
                    <td style={{ ...td, textAlign: 'right', fontWeight: 700, color: navy }}>{num(b.quantity)}</td>
                    <td style={{ ...td, textAlign: 'right' }}>{Number(b.received_qty) ? num(b.received_qty) : '—'}</td>
                    {withCost && <td style={{ ...td, textAlign: 'right' }}>{b.unit_cost == null ? '—' : fmt(b.unit_cost)}</td>}
                    <td style={td}>{b.supplier || b.purchase_supplier || '—'}</td>
                    <td style={td}>{b.purchase_id ? 'Purchase of ' + (b.purchase_supply_date || b.date_received || 'unknown date') : b.source_type ? 'Other stock entry' : 'Opening or earlier stock'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function Summary({ summary }) {
  const tiles = summaryTiles(summary)
  if (!tiles.length) return null
  return (
    <dl aria-label='Stock summary for the period' style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(118px, 1fr))', gap: 8, margin: '0 0 12px' }}>
      {tiles.map((t) => (
        <div key={t.key} title={t.hint || undefined} style={{ padding: '8px 10px', border: `1px solid ${border}`, borderRadius: theme.radius.md, background: 'white' }}>
          <dt style={{ fontSize: 11, color: gray500, fontWeight: 700 }}>{t.label}</dt>
          <dd style={{ margin: '2px 0 0', fontSize: 16, fontWeight: 900, color: navy }}>
            {t.value == null ? <span title='Not known from the stock history' style={{ color: gray400 }}>—</span> : (t.signed && t.value > 0 ? '+' : '') + num(t.value)}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function SalesFigures({ period, query, canSeeCost }) {
  const box = { padding: '10px 12px', border: `1px solid ${border}`, borderRadius: theme.radius.md, marginBottom: 12, fontSize: 12.5, color: gray600 }
  if (period === 'all') return <div style={box}>Choose a day, month, year or range to see this product&apos;s sales, revenue and profit.</div>
  if (query.isLoading) return <div style={box} role='status'>Working out sales…</div>
  if (query.isError) {
    return (
      <div style={box} role='alert'>
        <span style={{ color: danger }}>Sales figures could not be worked out.</span>{' '}
        <button type='button' onClick={() => query.refetch()} style={{ border: 'none', background: 'none', color: tealDeep, fontWeight: 700, cursor: 'pointer', padding: 0 }}>Try again</button>
      </div>
    )
  }
  const m = query.data
  if (!m) return null
  return (
    <section aria-label='Sales of this product in the period' style={box}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 18px' }}>
        <span>Units sold <strong style={{ color: navy }}>{num(m.qtySold)}</strong></span>
        <span>Revenue <strong style={{ color: navy }}>{fmt(m.revenue)}</strong></span>
        {canSeeCost && (m.costed ? (
          <>
            <span>Cost of sales <strong style={{ color: navy }}>{fmt(m.costOfSales)}</strong></span>
            <span>Gross profit <strong style={{ color: m.grossProfit < 0 ? danger : success }}>{fmt(m.grossProfit)}</strong></span>
          </>
        ) : m.saleCount > 0 ? <span>Cost and profit: no cost price recorded for these sales.</span> : null)}
      </div>
      {canSeeCost && m.costed && m.linesWithoutCost > 0 && (
        <div style={{ fontSize: 11.5, color: gray500, marginTop: 4 }}>{fmt(m.revenueWithoutCost)} of revenue has no cost price and is not in the profit.</div>
      )}
      {m.unitsReturned > 0 && <div style={{ fontSize: 11.5, color: gray500, marginTop: 4 }}>{num(m.unitsReturned)} unit{m.unitsReturned === 1 ? '' : 's'} returned by customers are not counted as sold.</div>}
      <div style={{ fontSize: 11, color: gray400, marginTop: 4 }}>Sales made in this period, after discounts and refunds (the same rules as Financial Reports).</div>
    </section>
  )
}
