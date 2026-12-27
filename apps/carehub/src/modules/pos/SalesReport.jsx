import { BUSINESS_TZ } from '../../lib/businessDay'
import { useDeferredValue, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowLeft, Printer, FileSpreadsheet, SlidersHorizontal, Receipt, Wallet, Banknote, Repeat, CreditCard,
  RotateCcw, Scale, Clock, AlertTriangle, Tag, Hash, HandCoins, Info, Search, X,
} from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Pill, Empty, ErrorState, Loading, Sel, SearchSelect, Inp, StatCard, Toast, useToast } from '../../components/ui'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useSettings, useClients } from '../../hooks/queries'
import { clientsById, withCurrentClientNames } from '../../lib/clientNames'
import { fmt, todayDate } from '../../lib/utils'
import { auditRepository } from '../audit/repositories'
import {
  PERIODS, SALE_METHODS, ownMethods, ownSaleMethods, refundsByMethod, STATUSES, EMPTY_FILTERS, periodRange, reportView, isDeletionReversal,
  toReportRows, filterOptions, parseDbTime, cashierKey, shiftCashPosition,
} from './salesReport'
import { useBusinessToday } from '../../hooks/useBusinessToday'
import { exportSalesReportXlsx, salesReportDocument } from './salesReportExport'
import DocumentPreview from '../../components/documents/DocumentPreview'
import { usePlanGate } from '../../hooks/usePlanGate'
import { useAuthUserId, useSalesReportData, useInvalidateSalesReport } from './useSalesReportData'
import SaleDetailModal from './SaleDetailModal'
import { useAddCustomer } from './useAddCustomer'
import { saleCorrections } from '../../lib/permissions'
import { useProductCatalog } from '../inventory/hooks/useProductCatalog'
import { createSearchIndex, paymentMatches, looksLikeReceipt } from './transactionSearch'
import { saleRepository } from './repositories'
import ShiftControl from './ShiftControl'
import { paymentLineKey, methodName, correctionNote } from '../../lib/paymentLedger'
import { Pager, pageWindow } from '@care-ecosystem/design-system/components/ui'

const { navy, gray400, gray500, gray600, gray100, border, bg, tealDeep, tealMist, danger, success, warning, warningBg } = theme

const PAGE = 100
const LIVE_REFRESH_MS = 60_000
const STATUS_PILL = { Paid: 'green', 'Part-paid': 'amber', Unpaid: 'red' }
const KIND_LABEL = { sale: 'At the till', collection: 'Repayment', refund: 'Refund' }
const kindLabel = (p) => (isDeletionReversal(p) ? 'Sale deleted (reversed)' : KIND_LABEL[p.kind])
// A ledger line whose method was corrected, or that is one method's share of a split payment (lib/paymentLedger.js).
const lineNote = (p) => [correctionNote(p), Number(p.allocations) > 1 ? `part of a ${fmt(p.payment_amount)} payment` : '']
  .filter(Boolean).map((x) => ' · ' + x).join('')
const shortTime = (d) => (d ? d.toLocaleString('en-NG', { timeZone: BUSINESS_TZ, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')

// The till's Sales & Accounts report (route /dashboard/pos/report). A cashier
// reconciles what was sold against the money that came in, by period, and an
// owner or manager can do the same per staff member and per shift.
//
// Refunds, edits and deletions of completed sales are NOT done here: they are
// the Owner's, from Financial Reports (Reports.jsx), where they are audited.
//
// Who sees what: roles with canViewReports (Owner, Manager, custom roles
// granted it) see every cashier and get the cashier filter; everyone else sees
// only the sales and payments they handled. That is a screen rule — the
// database lets any member read the business's sales — recorded as a
// follow-up in docs/architecture/POS-Sales-Report.md.
// documentActions: the report preview's PDF and device actions (tests replace them).
export default function SalesReport({ brand, role, perms, staffName, documentActions }) {
  const navigate = useNavigate()
  const { isMobile } = useBreakpoint()
  const { msg: toastMsg, type: toastType, show: showToast } = useToast()
  const plan = usePlanGate(showToast)
  const userId = useAuthUserId()
  const { data: settings } = useSettings(brand?.id)
  const invalidate = useInvalidateSalesReport()

  const seeAll = role === 'Owner' || !!perms?.canViewReports
  // Refund / edit / delete a completed sale, each by its own switch (the database checks the same: can_correct_sales).
  const corrections = saleCorrections(perms, { isOwner: role === 'Owner' })
  // "Edit prices" decides whether a sale edit may change a line's price (edit_sale enforces the same rule).
  const canEditPrice = role === 'Owner' || !!perms?.canEditPrice
  const catalog = useProductCatalog(corrections.edit ? brand?.id : undefined)

  const [period, setPeriod] = useState('today')
  const [from, setFrom] = useState(todayDate())
  const [to, setTo] = useState(todayDate())
  const [filters, setFilters] = useState(EMPTY_FILTERS)
  const [showFilters, setShowFilters] = useState(false)
  const [tab, setTab] = useState('sales')
  // The page shown and its rows per page (Pager: 25, 50, 100, 200, a custom number or All; owner review 2026-12-01).
  const [listPage, setListPage] = useState(0)
  const [listSize, setListSize] = useState(PAGE)
  // [start, end) of the page shown in a list of n rows (a page past the end reads as the last page).
  const sliceOf = (n) => { const w = pageWindow(n, listPage, listSize); return [w.start, w.end] }
  const [openSaleId, setOpenSaleId] = useState(null)
  const [exporting, setExporting] = useState(false)
  // The report shown in full before it is printed, saved or shared (Part D).
  const [preview, setPreview] = useState(null)
  // Search: narrows the lists only (totals and exports keep covering the whole
  // period and filters). Deferred so typing stays smooth on a long list.
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  // Receipts found outside the period ("look up in all dates").
  const [lookup, setLookup] = useState({ status: 'idle', query: '', sales: [] })

  // Recomputed at business midnight, so "Today" on a page left open overnight moves on.
  const businessToday = useBusinessToday()
  const range = useMemo(() => periodRange(period, { from, to }), [period, from, to, businessToday])
  // Today's figures keep in step with the other tills and the dashboard.
  const { data: loaded, isLoading, isError, error, refetch, isFetching } = useSalesReportData(brand?.id, range,
    { refetchInterval: period === 'today' ? LIVE_REFRESH_MS : false })
  // Sales linked to a client show the client's current name (Edit Client) in the lists, the customer filter, search,
  // the export and the sale; each sale keeps client_name as recorded (lib/clientNames.js).
  const clientsQuery = useClients(brand?.id)
  const clientIndex = useMemo(() => clientsById(clientsQuery.data), [clientsQuery.data])
  // Edit sale can link the sale to a customer who is not on the list yet (the same add-customer as the POS till).
  const addCustomer = useAddCustomer(brand?.id, 'sales-edit')
  const data = useMemo(() => {
    if (!loaded || !clientIndex.size) return loaded
    const ids = Object.keys(loaded.salesById || {})
    const named = withCurrentClientNames(ids.map((id) => loaded.salesById[id]), clientIndex, 'client_name')
    return { ...loaded, sales: withCurrentClientNames(loaded.sales, clientIndex, 'client_name'), salesById: Object.fromEntries(ids.map((id, i) => [id, named[i]])) }
  }, [loaded, clientIndex])

  // A cashier's view is pinned to their own transactions.
  const effective = useMemo(() => (seeAll ? filters : { ...filters, cashier: userId || 'none' }), [seeAll, filters, userId])

  const view = useMemo(() => {
    if (!data) return null
    const { sales, payments, summary } = reportView(data, effective)
    const shiftsById = Object.fromEntries(data.shifts.map((s) => [s.id, s]))
    const rows = toReportRows(sales, { shiftsById }).sort((a, b) => (b.date?.getTime() || 0) - (a.date?.getTime() || 0))
    const options = filterOptions(data.sales.filter((s) => !seeAll ? cashierKey(s) === userId : true), data.payments, data.shifts)
    return {
      sales, payments, shiftsById, rows, options,
      summary,
      paymentRows: [...payments].sort((a, b) => (parseDbTime(b.received_at)?.getTime() || 0) - (parseDbTime(a.received_at)?.getTime() || 0)),
      // Every sale a row may point at: the period's sales and older sales paid in it.
      searchIndex: createSearchIndex(Object.values(data.salesById)),
    }
  }, [data, effective, seeAll, userId])

  const searching = deferredQuery.trim().length > 0
  const shown = useMemo(() => {
    if (!view) return null
    if (!searching) return { rows: view.rows, paymentRows: view.paymentRows }
    return {
      rows: view.rows.filter((r) => view.searchIndex.matchesId(r.saleId, deferredQuery)),
      paymentRows: view.paymentRows.filter((p) => paymentMatches(p, view.searchIndex, deferredQuery)),
    }
  }, [view, searching, deferredQuery])

  function changeQuery(v) {
    setQuery(v)
    setListPage(0)
    setLookup({ status: 'idle', query: '', sales: [] })
  }

  // A receipt that is not in the chosen period: find it by number in all dates.
  // A cashier's report stays pinned to their own sales here too.
  async function lookUpReceipt() {
    const q = query.trim()
    setLookup({ status: 'loading', query: q, sales: [] })
    try {
      const found = (await saleRepository.searchReceipts(brand.id, q)) || []
      setLookup({ status: 'done', query: q, sales: seeAll ? found : found.filter((s) => cashierKey(s) === userId) })
    } catch (e) {
      console.error('[sales report] receipt look-up failed:', e?.message)
      setLookup({ status: 'error', query: q, sales: [] })
    }
  }
  const lookupById = useMemo(() => Object.fromEntries(lookup.sales.map((s) => [s.id, s])), [lookup.sales])

  const setFilter = (k, v) => { setFilters((f) => ({ ...f, [k]: v })); setListPage(0) }
  const activeFilterCount = Object.entries(filters).filter(([k, v]) => v && (seeAll || k !== 'cashier')).length
  const periodLabel = period === 'custom'
    ? (range ? `${from} to ${to}` : 'Custom range')
    : PERIODS.find(([p]) => p === period)?.[1]

  const filtersLabel = () => {
    if (!view) return ''
    const o = view.options
    const name = (list, v) => list.find((x) => x.value === v)?.label || v
    const parts = []
    if (effective.customer) parts.push('Customer: ' + name(o.customers, effective.customer))
    if (effective.product) parts.push('Product: ' + name(o.products, effective.product))
    if (effective.method) parts.push('Method: ' + effective.method)
    if (effective.status) parts.push('Status: ' + effective.status)
    if (effective.cashier) parts.push('Cashier: ' + (seeAll ? name(o.cashiers, effective.cashier) : (staffName || 'me')))
    if (effective.shift) parts.push('Shift: ' + (effective.shift === 'none' ? 'No shift' : name(o.shifts, effective.shift)))
    return parts.join(' · ')
  }

  const exportInput = () => ({
    rows: view.rows,
    summary: view.summary,
    meta: { businessName: brand?.name || '', periodLabel, filtersLabel: filtersLabel(), generatedBy: staffName || (role === 'Owner' ? 'Owner' : role), generatedAt: new Date() },
  })

  function printReport() {
    try { setPreview(salesReportDocument(exportInput())) } catch (e) {
      console.error('[sales report] document failed:', e)
      showToast('Could not prepare the report. Please try again.', { type: 'error' })
    }
  }

  // The export audit record is written before the file is saved; a refusal
  // from the database (the role may not export) cancels the download.
  async function exportExcel() {
    if (!view.rows.length) { showToast('There are no sales to export for this period and these filters.', { type: 'warning' }); return }
    if (!plan.allow('exporting reports')) return
    setExporting(true)
    try {
      let audit = { status: 'failed' }
      const saved = await exportSalesReportXlsx(exportInput(), {
        beforeDownload: async () => {
          audit = await auditRepository.recordExport(brand.id, {
            exportType: 'sales_report.xlsx',
            rowCount: view.rows.length,
            filters: { period, from: range?.start.toISOString(), to: range?.end.toISOString(), ...Object.fromEntries(Object.entries(effective).filter(([, v]) => v)) },
          })
          return audit.status !== 'refused'
        },
      })
      if (!saved) showToast('Your role is not allowed to export data.', { type: 'error' })
      else if (audit.status !== 'recorded') {
        console.warn('[sales report] export audit record not saved:', audit.status)
        showToast(`Exported ${view.rows.length} sales, but the audit record could not be saved.`, { type: 'warning' })
      } else showToast(`Exported ${view.rows.length} sales.`, { type: 'success' })
    } catch (e) {
      console.error('sales report export failed:', e)
      showToast('Could not export: ' + e.message, { type: 'error' })
    } finally { setExporting(false) }
  }

  const btn = { display: 'flex', alignItems: 'center', gap: 6, padding: '8px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', color: navy, fontWeight: 700, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }
  const gutter = isMobile ? 16 : 24
  const selectedShift = effective.shift && effective.shift !== 'none' ? view?.shiftsById[effective.shift] : null

  // ── Body states ─────────────────────────────────────────────────────────────
  let body
  if (userId === undefined || (isLoading && range)) body = <Loading text='Loading sales…' />
  else if (!range) body = <Empty icon={<Clock size={40} strokeWidth={1.5} />} message='Choose a start and end date (the start must not be after the end).' />
  else if (!seeAll && !userId) body = <ErrorState message='We could not confirm who is signed in, so your sales cannot be shown. Sign out and in again.' />
  else if (isError) body = <ErrorState message={'Could not load the report: ' + String(error?.message || error).replace(/^Supabase error \(\d{3}\):\s*/, '')} onRetry={refetch} />
  else if (view) body = null

  return (
    <div style={{ background: bg, minHeight: '100%' }}>
      {/* Header */}
      <div style={{ background: 'white', borderBottom: `1px solid ${border}`, padding: `12px ${gutter}px`, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button onClick={() => navigate('/dashboard/pos')} style={{ ...btn, padding: 8 }} aria-label='Back to the POS'><ArrowLeft size={16} /></button>
        <div style={{ flex: 1, minWidth: 160 }}>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 900, color: navy }}>Sales &amp; Accounts</h1>
          <div style={{ fontSize: 12, color: gray500 }}>{periodLabel}{!seeAll ? ' · your transactions' : ''}{isFetching && !isLoading ? ' · updating…' : ''}</div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <ShiftControl brand={brand} userId={userId} showToast={showToast} onChange={invalidate} />
          <button onClick={printReport} disabled={!view} style={btn}><Printer size={14} aria-hidden='true' /> Print, save or share</button>
          {(role === 'Owner' || perms?.canExportReports) && (
            <button onClick={exportExcel} disabled={!view || exporting} aria-busy={exporting} style={{ ...btn, opacity: exporting ? 0.7 : 1, cursor: exporting ? 'wait' : 'pointer' }}>
              <FileSpreadsheet size={14} /> {exporting ? 'Exporting…' : 'Excel'}
            </button>
          )}
        </div>
      </div>

      {/* Filters */}
      <div style={{ padding: `14px ${gutter}px 0` }}>
        <div role='group' aria-label='Period' style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {PERIODS.map(([p, label]) => {
            const on = period === p
            return (
              <button key={p} onClick={() => { setPeriod(p); setListPage(0) }} aria-pressed={on}
                style={{ padding: '7px 14px', borderRadius: theme.radius.full, border: `1px solid ${on ? tealDeep : border}`, background: on ? tealDeep : 'white', color: on ? 'white' : gray600, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
                {label}
              </button>
            )
          })}
          <button onClick={() => setShowFilters((s) => !s)} aria-expanded={showFilters} style={{ ...btn, borderRadius: theme.radius.full, marginLeft: isMobile ? 0 : 'auto' }}>
            <SlidersHorizontal size={14} /> Filters{activeFilterCount ? ` (${activeFilterCount})` : ''}
          </button>
        </div>
        {period === 'custom' && (
          <div style={{ display: 'flex', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
            <Inp label='From' type='date' value={from} onChange={setFrom} style={{ minWidth: 150 }} />
            <Inp label='To' type='date' value={to} onChange={setTo} style={{ minWidth: 150 }} />
          </div>
        )}
        <div role='search' style={{ position: 'relative', marginTop: 12, maxWidth: isMobile ? 'none' : 560 }}>
          <Search size={15} color={gray400} aria-hidden='true' style={{ position: 'absolute', left: 12, top: 13 }} />
          <input type='search' value={query} onChange={(e) => changeQuery(e.target.value)} disabled={!view}
            aria-label='Search sales and receipts' aria-describedby='sales-search-hint'
            placeholder='Search receipt no., customer, product, amount, cashier…'
            style={{ width: '100%', boxSizing: 'border-box', minHeight: 42, padding: '10px 38px 10px 34px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13, outline: 'none', color: navy, background: 'white' }} />
          {query && (
            <button type='button' onClick={() => changeQuery('')} aria-label='Clear search'
              style={{ position: 'absolute', right: 6, top: 6, background: 'none', border: 'none', cursor: 'pointer', padding: 6, display: 'flex', color: gray400 }}><X size={15} /></button>
          )}
          <div id='sales-search-hint' style={{ fontSize: 11.5, color: gray500, marginTop: 5 }}>
            {searching && shown
              ? `${shown.rows.length} of ${view.rows.length} sales match · the totals and exports still cover the whole period and filters`
              : 'Words can be combined, e.g. “ada 1500”. Amounts work with or without ₦ and commas.'}
          </div>
        </div>
        {showFilters && view && (
          <Card style={{ marginTop: 10, padding: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
              <SearchSelect label='Customer' value={filters.customer} onChange={(v) => setFilter('customer', v)} options={view.options.customers} placeholder='All customers' />
              <SearchSelect label='Product' value={filters.product} onChange={(v) => setFilter('product', v)} options={view.options.products} placeholder='All products' />
              <Sel label='Payment method' value={filters.method} onChange={(v) => setFilter('method', v)} options={[...SALE_METHODS, ...ownSaleMethods(data?.sales)].map((m) => ({ value: m, label: methodName(m) }))} placeholder='All methods' />
              <Sel label='Payment status' value={filters.status} onChange={(v) => setFilter('status', v)} options={STATUSES.map((s) => ({ value: s, label: s === 'Refund' ? 'Has a refund' : s }))} placeholder='Any status' />
              {seeAll && <SearchSelect label='Cashier' value={filters.cashier} onChange={(v) => setFilter('cashier', v)} options={[...view.options.cashiers, { value: 'none', label: 'Not recorded' }]} placeholder='All staff' />}
              {data?.shiftsAvailable && <SearchSelect label='Shift' value={filters.shift} onChange={(v) => setFilter('shift', v)} options={[...view.options.shifts, { value: 'none', label: 'No shift' }]} placeholder='All shifts' />}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11.5, color: gray500, display: 'flex', alignItems: 'center', gap: 5 }}>
                <Info size={12} aria-hidden='true' /> Cashier and shift: sales follow who made the sale, money follows who received it.
              </span>
              {activeFilterCount > 0 && <button onClick={() => { setFilters(EMPTY_FILTERS); setListPage(0) }} style={{ background: 'none', border: 'none', color: tealDeep, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>Clear filters</button>}
            </div>
          </Card>
        )}
      </div>

      {body !== null && body !== undefined ? <div style={{ padding: gutter }}>{body}</div> : view && (
        <>
          {/* Key figures: stay in view while the list scrolls */}
          <div style={{ position: 'sticky', top: 0, zIndex: 5, background: bg, padding: `12px ${gutter}px`, borderBottom: `1px solid ${border}` }}>
            <div aria-label='Key figures' style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)', gap: 8 }}>
              <KeyFigure label='Total sales' value={fmt(view.summary.totalSales)} />
              <KeyFigure label='Net received' value={fmt(view.summary.netReceived)} color={success} />
              <KeyFigure label='Outstanding' value={fmt(view.summary.outstanding)} color={view.summary.outstanding > 0 ? danger : navy} />
              <KeyFigure label='Transactions' value={String(view.summary.transactions)} />
            </div>
          </div>

          <div style={{ padding: `14px ${gutter}px ${gutter}px`, display: 'flex', flexDirection: 'column', gap: 14 }}>
            {!seeAll && (
              <div role='status' style={{ display: 'flex', gap: 8, padding: 12, borderRadius: theme.radius.md, background: tealMist, color: navy, fontSize: 12.5, lineHeight: 1.5 }}>
                <Info size={16} style={{ flexShrink: 0, color: tealDeep }} aria-hidden='true' />
                <span>Showing only the sales and payments you handled. The dashboard and the owner&apos;s report show the whole business, so their totals are larger.</span>
              </div>
            )}
            {!data.ledgerAvailable && (
              <div role='status' style={{ display: 'flex', gap: 8, padding: 12, borderRadius: theme.radius.md, background: warningBg, color: warning, fontSize: 12.5, lineHeight: 1.5 }}>
                <AlertTriangle size={16} style={{ flexShrink: 0 }} aria-hidden='true' />
                <span>Money figures are estimated from the sales themselves: payment history, refunds and shifts become available once the accounting update is applied. Repayments made after a sale are counted on the sale&apos;s date until then.</span>
              </div>
            )}

            {/* Breakdown */}
            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(auto-fill, minmax(190px, 1fr))', gap: 10 }}>
              <StatCard icon={<Receipt />} label='Total sales' value={fmt(view.summary.totalSales)} sub={`${view.summary.transactions} transaction${view.summary.transactions === 1 ? '' : 's'}`} />
              <StatCard icon={<Wallet />} label='Payments received' value={fmt(view.summary.received.total)} sub={view.summary.collections ? `incl. ${fmt(view.summary.collections)} repayments` : 'at the till and repayments'} />
              <StatCard icon={<Banknote />} label='Cash' value={fmt(view.summary.received.Cash)} />
              <StatCard icon={<Repeat />} label='Bank Transfer' value={fmt(view.summary.received.Transfer)} />
              <StatCard icon={<CreditCard />} label='POS (Card)' value={fmt(view.summary.received.POS)} />
              {ownMethods(view.summary.received).map((m) => <StatCard key={m} icon={<Wallet />} label={m} value={fmt(view.summary.received[m])} />)}
              {view.summary.received.Unspecified > 0 && <StatCard icon={<Hash />} label='Method not recorded' value={fmt(view.summary.received.Unspecified)} sub='older credit deposits' />}
              <StatCard icon={<RotateCcw />} label='Refunds' value={fmt(view.summary.refunds.total)} sub={refundsByMethod(view.summary.refunds).map(([label, v]) => `${label} ${fmt(v)}`).join(' · ') || undefined} tone={view.summary.refunds.total > 0 ? 'warning' : undefined} />
              {view.summary.reversals.total > 0 && <StatCard icon={<RotateCcw />} label='Deleted sales reversed' value={fmt(view.summary.reversals.total)} sub='money taken off for sales the owner deleted' />}
              <StatCard icon={<Scale />} label='Net received' value={fmt(view.summary.netReceived)} sub={view.summary.reversals.total > 0 ? 'received less refunds and reversals' : 'received less refunds'} />
              <StatCard icon={<HandCoins />} label='Cash in hand' value={fmt(view.summary.cashInHand)} sub='cash received less cash paid back' />
              <StatCard icon={<Clock />} label='Credit given' value={fmt(view.summary.credit.amount)} sub={`${view.summary.credit.count} credit sale${view.summary.credit.count === 1 ? '' : 's'}`} />
              <StatCard icon={<AlertTriangle />} label='Outstanding' value={fmt(view.summary.outstanding)} tone={view.summary.outstanding > 0 ? 'danger' : undefined} sub='still owed on these sales' />
              <StatCard icon={<Tag />} label='Discounts' value={fmt(view.summary.discounts)} />
            </div>

            {selectedShift && (() => {
              const pos = shiftCashPosition(selectedShift, data.payments, data.shiftAdjustments)
              const d = pos.closed ? pos.difference : 0
              return (
                <Card style={{ padding: 14 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: navy, marginBottom: 8 }}>Shift · {selectedShift.staff_name}{pos.closed ? '' : ' (open)'}</div>
                  <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(4, 1fr)', gap: 10, fontSize: 13 }}>
                    <ShiftFact label='Opening cash' value={fmt(pos.openingFloat)} />
                    <ShiftFact label={pos.adjustmentCount ? 'Expected cash at close' : 'Expected cash'} value={fmt(pos.expected)} />
                    {pos.adjustmentCount > 0 && <ShiftFact label='Corrected after close' value={(pos.adjustment > 0 ? '+' : pos.adjustment < 0 ? '−' : '') + fmt(Math.abs(pos.adjustment))} />}
                    {pos.adjustmentCount > 0 && <ShiftFact label='Expected cash now' value={fmt(pos.expectedNow)} />}
                    <ShiftFact label='Counted cash' value={pos.closed ? fmt(pos.counted) : 'Not closed yet'} />
                    {pos.closed && <ShiftFact label={d === 0 ? 'Balanced' : d > 0 ? 'Over by' : 'Short by'} value={fmt(Math.abs(d))} color={d === 0 ? success : danger} />}
                  </div>
                  {pos.adjustmentCount > 0 && (
                    <div role='note' style={{ marginTop: 8, fontSize: 12.5, color: gray600, lineHeight: 1.5 }}>
                      {pos.adjustmentCount === 1 ? 'One payment method was' : `${pos.adjustmentCount} payment methods were`} corrected after this shift closed.
                      The figures recorded at close are kept{pos.differenceAtClose !== pos.difference ? ` (at close the drawer was ${pos.differenceAtClose === 0 ? 'balanced' : (pos.differenceAtClose > 0 ? 'over by ' : 'short by ') + fmt(Math.abs(pos.differenceAtClose))})` : ''}; the balance above includes the corrections.
                    </div>
                  )}
                  {selectedShift.close_note && <div style={{ marginTop: 8, fontSize: 12.5, color: gray600, fontStyle: 'italic' }}>Note: {selectedShift.close_note}</div>}
                </Card>
              )
            })()}

            {/* Sales / Payments */}
            <div role='tablist' aria-label='Report lists' style={{ display: 'flex', gap: 24, borderBottom: `1px solid ${border}` }}>
              {[['sales', 'Sales', shown.rows.length], ['payments', 'Payments', shown.paymentRows.length]].map(([v, label, count]) => {
                const on = tab === v
                if (v === 'payments' && !data.ledgerAvailable) return null
                return (
                  <button key={v} role='tab' aria-selected={on} onClick={() => { setTab(v); setListPage(0) }}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '10px 2px', marginBottom: -1, fontSize: 13, fontWeight: on ? 800 : 600, color: on ? tealDeep : gray600, borderBottom: on ? `2px solid ${tealDeep}` : '2px solid transparent', display: 'flex', alignItems: 'center', gap: 6 }}>
                    {label}<span style={{ background: on ? tealMist : gray100, color: on ? tealDeep : gray500, borderRadius: theme.radius.full, padding: '1px 7px', fontSize: 11, fontWeight: 800 }}>{count}</span>
                  </button>
                )
              })}
            </div>

            {tab === 'sales' || !data.ledgerAvailable ? (
              shown.rows.length === 0 ? (
                searching ? (
                  <SearchMiss query={deferredQuery} periodLabel={periodLabel} lookup={lookup} canLookUp={looksLikeReceipt(query)}
                    onLookUp={lookUpReceipt} isMobile={isMobile} onOpen={setOpenSaleId} shiftsById={view.shiftsById} btn={btn} />
                ) : (
                  <Empty icon={<Receipt size={40} strokeWidth={1.5} />}
                    message={data.sales.length === 0 ? (period === 'custom' ? 'No sales in this date range.' : `No sales ${periodLabel.toLowerCase()}.`) : 'No sales match these filters.'}
                    cause={data.sales.length === 0 ? 'none' : 'filtered'} />
                )
              ) : (
                <SalesList rows={shown.rows.slice(...sliceOf(shown.rows.length))} isMobile={isMobile} onOpen={setOpenSaleId} />
              )
            ) : shown.paymentRows.length === 0 ? (
              <Empty icon={<Wallet size={40} strokeWidth={1.5} />}
                message={searching ? `No payments match “${deferredQuery.trim()}”.` : 'No money was received or refunded in this period with these filters.'}
                cause={data.payments.length ? 'filtered' : 'none'} />
            ) : (
              <PaymentsList rows={shown.paymentRows.slice(...sliceOf(shown.paymentRows.length))} salesById={data.salesById} isMobile={isMobile} onOpen={setOpenSaleId} />
            )}

            {(tab === 'sales' ? shown.rows.length : shown.paymentRows.length) > 0 && (
              <Pager total={tab === 'sales' ? shown.rows.length : shown.paymentRows.length} page={listPage} size={listSize} onPageChange={setListPage} onSizeChange={(size, next) => { setListSize(size); setListPage(next) }} />
            )}
          </div>
        </>
      )}

      <SaleDetailModal show={!!openSaleId} sale={openSaleId ? (data?.salesById[openSaleId] || lookupById[openSaleId] || null) : null} onClose={() => setOpenSaleId(null)}
        shiftsById={view?.shiftsById} brand={brand} settings={settings} clients={clientsQuery.data || []} ledgerAvailable={!!data?.ledgerAvailable}
        clientsLoading={!!clientsQuery.isLoading} clientsError={!!clientsQuery.isError} onRetryClients={() => clientsQuery.refetch?.()} onCreateClient={addCustomer}
        canEditPrice={canEditPrice} corrections={corrections} products={catalog.products} onStockChanged={() => catalog.reload?.()}
        showToast={showToast} onChanged={invalidate} />
      {preview && <DocumentPreview show document={preview} actions={documentActions} onClose={() => setPreview(null)} />}
      <Toast msg={toastMsg} type={toastType} />
    </div>
  )
}

// Nothing in the period matches the search. A receipt-like query can be looked
// up by number in all dates (a customer back with last month's receipt).
function SearchMiss({ query, periodLabel, lookup, canLookUp, onLookUp, isMobile, onOpen, shiftsById, btn }) {
  const q = query.trim()
  const done = lookup.status === 'done' && lookup.query === q
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Empty icon={<Search size={40} strokeWidth={1.5} />} cause='filtered'
        message={`No sales match “${q}” ${periodLabel ? 'in ' + periodLabel.toLowerCase() : 'in this period'}${canLookUp ? '.' : '. Try fewer words, or another period.'}`} />
      {canLookUp && !done && (
        <button type='button' onClick={onLookUp} disabled={lookup.status === 'loading'} aria-busy={lookup.status === 'loading'} style={{ ...btn, alignSelf: 'center' }}>
          <Search size={14} /> {lookup.status === 'loading' ? 'Looking up…' : `Look up receipt “${q}” in all dates`}
        </button>
      )}
      {lookup.status === 'error' && lookup.query === q && (
        <div role='alert' style={{ textAlign: 'center', fontSize: 12.5, color: danger }}>The look-up failed. Check the connection and try again.</div>
      )}
      {done && (lookup.sales.length === 0 ? (
        <div role='status' style={{ textAlign: 'center', fontSize: 12.5, color: gray500 }}>No receipt containing “{q}” on any date.</div>
      ) : (
        <div>
          <div role='status' style={{ fontSize: 12.5, fontWeight: 800, color: navy, marginBottom: 8 }}>
            Found on other dates ({lookup.sales.length}{lookup.sales.length >= 20 ? ', newest 20' : ''})
          </div>
          <SalesList rows={toReportRows(lookup.sales, { shiftsById })} isMobile={isMobile} onOpen={onOpen} />
        </div>
      ))}
    </div>
  )
}

function KeyFigure({ label, value, color = navy }) {
  return (
    <div style={{ background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '8px 12px', minWidth: 0 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: gray500 }}>{label}</div>
      <div style={{ fontSize: 16, fontWeight: 900, color, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{value}</div>
    </div>
  )
}

function ShiftFact({ label, value, color = navy }) {
  return (
    <div>
      <div style={{ fontSize: 11, fontWeight: 700, color: gray400, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</div>
      <div style={{ fontWeight: 800, color, marginTop: 2 }}>{value}</div>
    </div>
  )
}

const th = { textAlign: 'left', padding: '10px 12px', fontSize: 11, fontWeight: 800, color: gray500, textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap', borderBottom: `1px solid ${border}`, background: 'white' }
const td = { padding: '10px 12px', fontSize: 12.5, color: navy, borderBottom: `1px solid ${gray100}`, verticalAlign: 'top' }
const num = { ...td, textAlign: 'right', whiteSpace: 'nowrap' }
const linkBtn = { background: 'none', border: 'none', padding: 0, color: tealDeep, fontWeight: 800, fontSize: 12.5, cursor: 'pointer', textAlign: 'left' }

function SalesList({ rows, isMobile, onOpen }) {
  if (isMobile) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {rows.map((r) => (
          <Card key={r.saleId} style={{ padding: 0 }}>
            <button onClick={() => onOpen(r.saleId)} aria-label={`Receipt ${r.receipt}, ${r.customer}, ${fmt(r.total)}`}
              style={{ display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none', padding: 14, cursor: 'pointer' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 800, fontSize: 14, color: navy }}>{r.customer}</div>
                  <div style={{ fontSize: 11.5, color: gray500, marginTop: 2 }}>{r.receipt} · {shortTime(r.date)}</div>
                </div>
                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div style={{ fontWeight: 900, fontSize: 15, color: navy }}>{fmt(r.total)}</div>
                  <Pill label={r.status} type={STATUS_PILL[r.status]} />
                </div>
              </div>
              <div style={{ fontSize: 12, color: gray600, marginTop: 8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.products || 'No items recorded'}</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', fontSize: 11.5, color: gray500, marginTop: 6 }}>
                <span>Paid <strong style={{ color: success }}>{fmt(r.paid)}</strong></span>
                {r.outstanding > 0 && <span>Owed <strong style={{ color: danger }}>{fmt(r.outstanding)}</strong></span>}
                {r.refunded > 0 && <span>Refunded <strong style={{ color: warning }}>{fmt(r.refunded)}</strong></span>}
                <span>{r.method}</span>
                <span>{r.cashier}</span>
              </div>
            </button>
          </Card>
        ))}
      </div>
    )
  }
  return (
    <Card style={{ padding: 0, overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 980 }}>
        <thead>
          <tr>
            <th style={th}>Date</th><th style={th}>Receipt</th><th style={th}>Customer</th><th style={th}>Products</th>
            <th style={{ ...th, textAlign: 'right' }}>Qty</th><th style={{ ...th, textAlign: 'right' }}>Total</th>
            <th style={{ ...th, textAlign: 'right' }}>Paid</th><th style={{ ...th, textAlign: 'right' }}>Outstanding</th>
            <th style={th}>Method</th><th style={th}>Status</th><th style={th}>Cashier</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.saleId}>
              <td style={{ ...td, whiteSpace: 'nowrap', color: gray600 }}>{shortTime(r.date)}</td>
              <td style={td}><button onClick={() => onOpen(r.saleId)} style={linkBtn}>{r.receipt}</button></td>
              <td style={td}>{r.customer}</td>
              <td style={{ ...td, maxWidth: 260 }}>{r.products || <span style={{ color: gray400 }}>None recorded</span>}</td>
              <td style={num}>{r.quantity}</td>
              <td style={{ ...num, fontWeight: 800 }}>{fmt(r.total)}</td>
              <td style={{ ...num, color: success }}>{fmt(r.paid)}</td>
              <td style={{ ...num, color: r.outstanding > 0 ? danger : gray400, fontWeight: r.outstanding > 0 ? 800 : 400 }}>{fmt(r.outstanding)}</td>
              <td style={td}>{r.method}</td>
              <td style={td}><span style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}><Pill label={r.status} type={STATUS_PILL[r.status]} />{r.refunded > 0 && <Pill label='Refund' type='gray' />}</span></td>
              <td style={td}>{r.cashier}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  )
}

function PaymentsList({ rows, salesById, isMobile, onOpen }) {
  const amount = (p) => <span style={{ fontWeight: 800, color: p.kind === 'refund' ? danger : success, whiteSpace: 'nowrap' }}>{p.kind === 'refund' ? '−' : ''}{fmt(p.amount)}</span>
  if (isMobile) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {rows.map((p) => (
          <Card key={paymentLineKey(p)} style={{ padding: 0 }}>
            <button onClick={() => salesById[p.sale_id] && onOpen(p.sale_id)} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, width: '100%', textAlign: 'left', background: 'none', border: 'none', padding: 12, cursor: 'pointer' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 13, color: navy }}>{kindLabel(p)} · {methodName(p.method)}{lineNote(p)}</div>
                <div style={{ fontSize: 11.5, color: gray500, marginTop: 2 }}>{salesById[p.sale_id]?.txn_no || 'Sale'} · {shortTime(parseDbTime(p.received_at))} · {p.staff_name || 'Not recorded'}</div>
              </div>
              {amount(p)}
            </button>
          </Card>
        ))}
      </div>
    )
  }
  return (
    <Card style={{ padding: 0, overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 720 }}>
        <thead>
          <tr><th style={th}>Time</th><th style={th}>Receipt</th><th style={th}>Customer</th><th style={th}>Type</th><th style={th}>Method</th><th style={th}>Received by</th><th style={{ ...th, textAlign: 'right' }}>Amount</th></tr>
        </thead>
        <tbody>
          {rows.map((p) => {
            const s = salesById[p.sale_id]
            return (
              <tr key={paymentLineKey(p)}>
                <td style={{ ...td, whiteSpace: 'nowrap', color: gray600 }}>{shortTime(parseDbTime(p.received_at))}</td>
                <td style={td}>{s ? <button onClick={() => onOpen(p.sale_id)} style={linkBtn}>{s.txn_no}</button> : <span style={{ color: gray400 }}>Not available</span>}</td>
                <td style={td}>{s?.client_name || 'Walk-in'}</td>
                <td style={td}>{kindLabel(p)}{p.kind === 'refund' && p.note ? <div style={{ fontSize: 11.5, color: gray500 }}>{p.note}</div> : null}</td>
                <td style={td}>{methodName(p.method)}{lineNote(p) ? <div style={{ fontSize: 11.5, color: gray500 }}>{lineNote(p).replace(/^ · /, '')}</div> : null}</td>
                <td style={td}>{p.staff_name || 'Not recorded'}</td>
                <td style={num}>{amount(p)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </Card>
  )
}
