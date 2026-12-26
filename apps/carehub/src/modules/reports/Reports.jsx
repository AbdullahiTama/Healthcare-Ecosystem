import { useDeferredValue, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Download, CheckCircle, AlertTriangle, Search, X, ChevronRight } from 'lucide-react'
// Reports owns no table of its own — it is a read-only projection over three
// aggregates that belong to other modules. So it gets no repository of its
// own; it composes theirs. Adding a `reportRepository` here would be an
// abstraction over nothing, and it would put a fourth copy of these queries in
// the codebase.
import { saleRepository, paymentRepository } from '../pos/repositories'
import { expenseRepository } from '../expenses/repositories'
import { expenseDate, sumByCategory, expensePaid, expenseBalance, expensePaymentStatus } from '../expenses/expenseRules'
// Paid / still-to-pay totals: the same function the Expenses page uses, so the two pages always agree.
import { expenseTotals, EXPENSE_PAYMENT_STATUSES } from '../expenses/expenseFilters'
import { purchaseRepository } from '../purchases/repositories'
import { adrReportRepository } from '../adr/repositories'
// Personnel cost: one total from Payroll, answered only to the people allowed to see it (personnelCosts.js).
import { payrollRepository } from '../hr/repositories/payrollRepository'
import { personnelState, reportExpenses, legacyPersonnelExpenses } from './personnelCosts'
import { inPeriod, periodRange, periodDates, validatePeriod, periodLabel, periodSlug } from './periodFilter'
import { computeProfit, productIdsOf, refundedSaleIds, returnsBySale } from './profit'
import { formatPct } from '../../lib/pricingMath'
import { profitRepository } from './repositories'
import { businessDate, businessDateOf } from '../../lib/businessDay'
import { addDays, datesBetween } from '../../lib/datePeriods'
import { createSearchIndex } from '../pos/transactionSearch'
import { ownMethods, isCompletedSale, saleNet, saleRefunded, saleReceived, paymentStatus, methodLabel } from '../pos/salesReport'
import { linesBySale, salesMissingLines, saleTenders, tenderBreakdown, TENDERS, CREDIT_LABEL } from './tenderBreakdown'
import { methodName } from '../../lib/paymentLedger'
import SaleDetailModal from '../pos/SaleDetailModal'
import { useAddCustomer } from '../pos/useAddCustomer'
import { useInvalidateSalesReport } from '../pos/useSalesReportData'
import { useProductCatalog } from '../inventory/hooks/useProductCatalog'
import { saleCorrections } from '../../lib/permissions'
import { useSettings, useClients } from '../../hooks/queries'
import { clientsById, withCurrentClientNames } from '../../lib/clientNames'
import { fmt, currentMonth } from '../../lib/utils'
import { theme } from '../../styles/theme'
import { usePlanGate } from '../../hooks/usePlanGate'
import { Card, StatCard, Loading, TealBtn, Pill, useToast, Toast, SectionCard, BarList, TrendChart } from '../../components/ui'
import { Pager, pageWindow } from '@care-ecosystem/design-system/components/ui'

const { tealDeep, navy, gray600, gray500, gray400, gray100, gray50, border, danger, success, warning, bg } = theme

const PAGE = 50
const STATUS_PILL = { Paid: 'green', 'Part-paid': 'amber', Unpaid: 'red' }
// Same periods and words as Sales & Accounts; weeks run Monday to Sunday. Day, Month and Year each pick one on a
// calendar; Custom range takes two dates, both included (periodFilter.js, CAREHUB_FINANCIAL_REPORT_DATE_FILTERS.md).
const REPORT_PERIODS = [['today', 'Today'], ['week', 'This week'], ['day', 'Day'], ['month', 'Month'], ['year', 'Year'], ['custom', 'Custom range'], ['all', 'All time']]
const pickerStyle = { padding: '8px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', outline: 'none', color: navy, background: 'white' }

export default function Reports({ brand, role, perms, embedded = false }) {
  const [period, setPeriod] = useState('month')
  const [customMonth, setCustomMonth] = useState(currentMonth())
  const [pickedDay, setPickedDay] = useState(() => businessDate())
  const [pickedYear, setPickedYear] = useState(() => businessDate().slice(0, 4))
  const [rangeFrom, setRangeFrom] = useState(() => businessDate().slice(0, 8) + '01')
  const [rangeTo, setRangeTo] = useState(() => businessDate())
  // The chosen period, as one value: only the parts the period uses, so a change elsewhere does not reload.
  const selection = useMemo(() => ({
    period,
    ...(period === 'month' ? { month: customMonth } : {}),
    ...(period === 'day' ? { day: pickedDay } : {}),
    ...(period === 'year' ? { year: pickedYear } : {}),
    ...(period === 'custom' ? { from: rangeFrom, to: rangeTo } : {}),
  }), [period, customMonth, pickedDay, pickedYear, rangeFrom, rangeTo])
  // An unfinished or impossible choice reads nothing (it is never shown as all time) and says what to fix.
  const periodError = validatePeriod(selection)
  const selectionKey = JSON.stringify(selection)
  const [query, setQuery] = useState('')
  // The page shown and its rows per page (Pager: 25, 50, 100, 200, a custom number or All; owner review 2026-12-01).
  const [listPage, setListPage] = useState(0)
  const [listSize, setListSize] = useState(PAGE)
  // [start, end) of the page shown in a list of n rows (a page past the end reads as the last page).
  const sliceOf = (n) => { const w = pageWindow(n, listPage, listSize); return [w.start, w.end] }
  const [openSaleId, setOpenSaleId] = useState(null)
  const { msg, type: toastType, show: showToast } = useToast()
  const plan = usePlanGate(showToast)
  // Refunding, editing and deleting a completed sale: the Owner, or a role given "Process refunds", "Edit sales" or
  // "Delete sales" (each on its own). This only decides what is offered; the database enforces it (can_correct_sales).
  const corrections = saleCorrections(perms, { isOwner: role === 'Owner' })
  // "Edit prices" decides whether a sale edit may change a line's price (edit_sale enforces the same rule).
  const canEditPrice = role === 'Owner' || !!perms?.canEditPrice
  // Profit rests on cost prices: the Owner and roles allowed to see them (the database answers no one else).
  const canSeeProfit = role === 'Owner' || !!perms?.canViewCostPrice
  const { data: settings } = useSettings(brand?.id)
  const clientsQuery = useClients(brand?.id)
  // Edit sale can link the sale to a customer who is not on the list yet (the same add-customer as the POS till).
  const addCustomer = useAddCustomer(brand?.id, 'sales-edit')
  const catalog = useProductCatalog(corrections.edit ? brand?.id : undefined)
  const invalidate = useInvalidateSalesReport()
  // Only the selected period is read from the server (sales and purchases are
  // filtered by date there, and every read pages past the 1000-row cap), so a
  // business with years of history does not download all of it to show one
  // month. Outstanding credit is all-time by definition, so it comes from the
  // open-sales read. React Query caches each period, and an answer for a
  // period the user has already left is never shown.
  const reportQuery = useQuery({
    queryKey: ['reports', brand?.id, selectionKey],
    enabled: !!brand?.id && !periodError,
    staleTime: 60_000,
    queryFn: async () => {
      // Every dataset is read for the same [from, to) window: sales, purchases and ADR reports by time, expenses by
      // their date. Unpaid expenses are any date by definition, so they have their own read.
      const { from, to } = periodRange(selection)
      const dates = periodDates(selection)
      const [sales, expenses, unpaidExpenses, purchases, adrReports, openSales] = await Promise.all([
        saleRepository.getSince(brand.id, from, { to }),
        expenseRepository.getInPeriod(brand.id, { fromDate: dates.from, toDate: dates.to }),
        expenseRepository.getUnpaid(brand.id),
        purchaseRepository.getAll(brand.id, { from, to }),
        adrReportRepository.getReports(brand.id, from ? { from, to } : {}),
        saleRepository.getOpen(brand.id),
      ]).catch((e) => { console.error('[Reports] load failed:', e?.message); throw e })
      return { sales: sales || [], expenses: expenses || [], unpaidExpenses: unpaidExpenses || [], purchases: purchases || [], adrReports: adrReports || [], openSales: openSales || [] }
    },
  })
  // The cost of what was sold, for Total Profit (Total-Profit.md): the database's record of each sale's costs
  // (sale_costs), today's costs for lines it does not cover, and what came back on refunded sales (sale_return_lines):
  // saleable returns take their cost back off the cost of sales. Read only for people who may see costs.
  const profitQuery = useQuery({
    queryKey: ['reports-profit', brand?.id, selectionKey, reportQuery.dataUpdatedAt],
    enabled: !!brand?.id && canSeeProfit && !periodError && !!reportQuery.data,
    staleTime: 60_000,
    queryFn: async () => {
      const { from, to } = periodRange(selection)
      const ids = productIdsOf(reportQuery.data?.sales || [])
      const refunded = refundedSaleIds(reportQuery.data?.sales || [])
      const [recorded, currentCost, returned] = await Promise.all([
        profitRepository.getSaleCosts(brand.id, from, to),
        ids.length ? profitRepository.getCurrentCosts(brand.id, ids) : {},
        refunded.length ? profitRepository.getReturnLines(brand.id, refunded) : { available: true, rows: [] },
      ]).catch((e) => { console.error('[Reports] profit sources failed:', e?.message); throw e })
      return { recorded: recorded.bySale, recordedAvailable: recorded.available, currentCost, returns: returnsBySale(returned.rows), returnsAvailable: returned.available }
    },
  })
  // How the period's sales were paid, from the payment ledger: the payments received in the period, and those of sales
  // paid off after it ended. Without a ledger (or if it cannot be read) each sale's own method and split are used.
  const tendersQuery = useQuery({
    queryKey: ['reports-tenders', brand?.id, selectionKey, reportQuery.dataUpdatedAt],
    enabled: !!brand?.id && !periodError && !!reportQuery.data,
    staleTime: 60_000,
    queryFn: async () => {
      try {
        const { from, to } = periodRange(selection)
        const { rows } = await paymentRepository.getRange(brand.id, from || '1970-01-01T00:00:00.000Z', to || '9999-12-31T00:00:00.000Z')
        const bySale = linesBySale(rows)
        const missing = salesMissingLines((reportQuery.data?.sales || []).filter(isCompletedSale), bySale)
        const later = missing.length ? await paymentRepository.getForSales(brand.id, missing) : []
        for (const id of missing) delete bySale[id]
        // Grouped payments back to one line per method.
        return { ...bySale, ...linesBySale(later.flatMap((p) => p.allocations.map((a) => ({ ...p, method: a.method, amount: a.amount })))) }
      } catch (e) { console.error('[Reports] payment lines failed:', e?.message); throw e }
    },
  })
  // Salaries, allowances and bonuses paid in the period (by payment date), from Payroll. The database decides who gets a
  // number; everyone else is told it is left out (personnelCosts.js). Same [from, to) window as the expenses.
  const personnelQuery = useQuery({
    queryKey: ['reports-personnel', brand?.id, selectionKey],
    enabled: !!brand?.id && !periodError,
    staleTime: 60_000,
    queryFn: async () => {
      const dates = periodDates(selection)
      try {
        return await payrollRepository.personnelCosts(brand.id, { from: dates.from, before: dates.to })
      } catch (e) { console.error('[Reports] personnel cost failed:', e?.message); throw e }
    },
  })
  const loading = !periodError && reportQuery.isLoading
  // Do not present a failed read as a month with no spending.
  const loadError = reportQuery.isError ? (reportQuery.error?.message || 'Could not load reports.') : null
  const load = () => reportQuery.refetch()
  const { sales = [], expenses = [], unpaidExpenses: unpaidRows = [], purchases = [], adrReports = [], openSales = [] } = reportQuery.data || {}
  const shownPeriod = periodLabel(selection)

  const inRange = (item, dateOf) => inPeriod(item, { ...selection, dateOf })

  // Held, resumed and deleted rows are not sales.
  // Linked sales show their client's current name (Edit Client) in the list, search and CSV; client_name is kept as
  // recorded (lib/clientNames.js).
  const clientIndex = useMemo(() => clientsById(clientsQuery.data), [clientsQuery.data])
  const fSales = useMemo(() => withCurrentClientNames(sales.filter(s => inRange(s)).filter(isCompletedSale), clientIndex, 'client_name'), [reportQuery.data, selectionKey, clientIndex])
  // Expenses belong to the date the user recorded (same rule as the Expenses page and the database).
  const fExpenses = expenses.filter(x => inRange(x, expenseDate))
  const fPurchases = purchases.filter(p => inRange(p))
  const fAdrReports = adrReports.filter(r => inRange(r))
  // The search narrows the transaction list (and its CSV rows) within the chosen
  // period; the summary cards above always describe the whole period.
  // Indexed once per period; the deferred query keeps typing smooth on long lists.
  const searchIndex = useMemo(() => createSearchIndex(fSales), [fSales])
  const deferredQuery = useDeferredValue(query)
  const searched = useMemo(() => searchIndex.search(deferredQuery), [searchIndex, deferredQuery])
  const openSale = openSaleId ? fSales.find(s => s.id === openSaleId) : null

  // Revenue is net of refunds, so a refund or an Owner edit shows here at once.
  const totalRevenue = fSales.reduce((s, x) => s + saleNet(x), 0)
  const totalRefunded = fSales.reduce((s, x) => s + saleRefunded(x), 0)
  // Expenses count when they are incurred (logged), paid or not, so profit is unchanged by payment status. What has
  // been paid and what is still owed are shown alongside.
  const periodExpenses = expenseTotals(fExpenses)
  // Operating expenses (the Expenses page) plus personnel cost when this person may see it, counted once: pay is no
  // longer recorded as an expense (carehub_20270421).
  const personnel = personnelState(personnelQuery)
  const expenseView = reportExpenses(periodExpenses.total, personnel)
  const totalExpenses = expenseView.total
  const legacyPay = legacyPersonnelExpenses(fExpenses)
  // Like credit outstanding, the bills still to pay are every open expense, whatever its date.
  const unpaidExpenses = expenseTotals(unpaidRows.filter(e => expensePaymentStatus(e) !== 'paid'))
  const totalPurchases = fPurchases.reduce((s, x) => s + (x.total_cost || 0), 0)
  // Total Profit: what the sales earned over the cost of what was sold (profit.js). Total Sales is a different figure:
  // what the sales are worth. Net profit is Total Profit less the period's expenses. Stock bought (purchases) is not a
  // cost until it sells, so it is shown on its own, not taken off (it used to be: revenue − expenses − purchases).
  const profit = useMemo(() => (profitQuery.data ? computeProfit(fSales, profitQuery.data) : null), [fSales, profitQuery.data])
  // Net profit waits for the personnel figure when it may still be added, so it never changes under the reader's eyes.
  const netProfit = profit && personnel.state !== 'loading' ? Math.round((profit.totalProfit - totalExpenses) * 100) / 100 : null
  const netLabel = expenseView.excluded && personnel.state !== 'loading' ? 'Net profit before personnel costs' : 'Net profit'
  const netBasis = expenseView.included ? 'Total profit − expenses (operating and personnel)' : expenseView.excluded ? 'Total profit − operating expenses' : 'Total profit − expenses'
  const creditBalance = openSales.filter(s => s.is_credit && (s.balance || 0) > 0).reduce((s, x) => s + (x.balance || 0), 0)

  // Revenue by the money that paid for it; what is still owed is its own line (tenderBreakdown.js).
  const saleLines = tendersQuery.data || {}
  const byTender = useMemo(() => tenderBreakdown(fSales, tendersQuery.data || {}), [fSales, tendersQuery.data])

  // A column per method money came in by, the business's own included.
  const tenderKeys = useMemo(() => [...TENDERS, ...ownMethods(Object.fromEntries(byTender.lines.filter(l => l.id !== 'credit').map(l => [l.id, l.value])))], [byTender])

  const byExpCat = sumByCategory(fExpenses)

  // Revenue after refunds per business day of the period (days with no sale count as zero), or per month when the
  // period is longer than about three months (a year, all time), where a daily line would be unreadable.
  const salesSeries = useMemo(() => {
    const daily = {}
    fSales.forEach(s => { const d = businessDateOf(s.created_at); if (d) daily[d] = (daily[d] || 0) + saleNet(s) })
    const seen = Object.keys(daily).sort()
    const bounds = periodDates(selection)
    const today = businessDate()
    const from = bounds.from || seen[0]
    // periodDates' `to` is the first date after the period; a period still running stops at today.
    const last = bounds.to ? addDays(bounds.to, -1) : seen[seen.length - 1]
    const to = last && last > today ? today : last
    const days = from && to ? datesBetween(from, to) : []
    const round = (v) => Math.round(v * 100) / 100
    if (days.length > 0 && days.length <= 92) return { byMonth: false, points: days.map(date => ({ date, value: round(daily[date] || 0) })) }
    const months = {}
    seen.forEach(d => { months[d.slice(0, 7)] = (months[d.slice(0, 7)] || 0) + daily[d] })
    return {
      byMonth: true,
      points: Object.keys(months).sort().map(m => ({ date: m, value: round(months[m]), label: new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-NG', { month: 'long', year: 'numeric', timeZone: 'UTC' }) })),
    }
  }, [fSales, selection])

  function exportCSV() {
    if (!plan.allow('exporting reports')) return
    const rows = [
      ['CareHub Financial Report'],
      ['Business', brand?.name || '', 'Period', shownPeriod],
      ['Generated', new Date().toLocaleDateString('en-NG')],
      [],
      ['SUMMARY'],
      ['Total Sales', totalRevenue],
      ...(profit ? [
        ['Cost of Sales', profit.costOfSales],
        ['Total Profit', profit.totalProfit],
        ['Markup on Cost (%)', profit.markupPct ?? ''],
        ['Profit Margin on Sales (%)', profit.marginPct ?? ''],
        ['Sales Without a Cost Price (not in profit)', profit.salesWithoutCost],
      ] : []),
      // Personnel cost appears only for people the database gave it to; for anyone else the labels say it is left out.
      ...(expenseView.included ? [
        ['Operating Expenses', expenseView.operating],
        ['Personnel Expenses (salaries, allowances and bonuses paid)', expenseView.personnel],
        ['Total Expenses (operating + personnel)', totalExpenses],
      ] : [[expenseView.excluded ? 'Total Expenses (operating only; personnel costs not included)' : 'Total Expenses', totalExpenses]]),
      ['Expenses Paid', periodExpenses.paid],
      ['Expenses Still To Pay (this period)', periodExpenses.outstanding],
      ['Stock Purchased (not a cost until sold)', totalPurchases],
      ...(netProfit != null ? [[expenseView.excluded ? 'Net Profit before personnel costs (Total Profit - Operating Expenses)' : 'Net Profit (Total Profit - Expenses)', netProfit]] : []),
      ['Credit Outstanding', creditBalance],
      ['Unpaid Expenses (any date)', unpaidExpenses.outstanding],
      [],
      ['REVENUE BY PAYMENT METHOD'],
      ...byTender.lines.map(l => [l.label, l.value]),
      ['Total', byTender.total],
      [],
      ['SALES DETAIL'],
      ['Date', 'Transaction No', 'Client', 'Total', 'Refunded', 'Net', 'Payment Method', 'Credit?', 'Paid', ...tenderKeys.map(m => (m === 'Unspecified' ? 'Method Not Recorded' : `Kept: ${methodName(m)}`)), CREDIT_LABEL],
      ...searched.map(s => [businessDateOf(s.created_at), s.txn_no || '', s.client_name || 'Walk-in', s.total || 0, saleRefunded(s), saleNet(s), methodLabel(s), s.is_credit ? 'Yes' : 'No', saleReceived(s),
        ...((t) => [...tenderKeys.map(m => t[m] || 0), t.credit])(saleTenders(s, saleLines[s.id]))]),
      [],
      ['EXPENSES DETAIL'],
      ['Date', 'Category', 'Description', 'Amount', 'Paid', 'Still To Pay', 'Status', 'Staff'],
      ...fExpenses.map(e => [businessDateOf(e.date || e.created_at), e.category || '', e.description || '', e.amount || 0, expensePaid(e), expenseBalance(e),
        EXPENSE_PAYMENT_STATUSES.find(([k]) => k === expensePaymentStatus(e))[1], e.staff_name || '']),
      [],
      ['PURCHASES DETAIL'],
      ['Date', 'Supplier', 'Product', 'Total Cost', 'Paid', 'Balance', 'Status'],
      ...fPurchases.map(p => [p.supply_date || '', p.supplier_name || '', p.product_name || '', p.total_cost || 0, p.amount_paid || 0, p.balance || 0, p.status || '']),
      [],
      ['ADR REPORTS DETAIL'],
      ['Report No', 'Module', 'Status', 'Created', 'Reporter'],
      ...fAdrReports.map(r => [
        r.report_number || 'Not set',
        r.module_type || 'Not set',
        r.status || 'Not set',
        r.created_at ? new Date(r.created_at).toLocaleDateString('en-NG') : 'Not set',
        r.reporter_name || 'Not set',
      ]),
    ]
    const csv = rows.map(r => (Array.isArray(r) ? r : [r]).map(c => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a'); a.href = url; a.download = 'CareHub_Report_' + periodSlug(selection) + '.csv'; a.click()
    URL.revokeObjectURL(url)
    showToast('Report exported!')
  }

  return (
    <div>
      {(!embedded || perms?.canExportReports) && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: embedded ? 'flex-end' : 'space-between', marginBottom: '20px', flexWrap: 'wrap', gap: '10px' }}>
          {!embedded && <div><div style={{ fontSize: '20px', fontWeight: '900', color: navy }}>Financial Reports</div><div style={{ fontSize: '13px', color: gray500, marginTop: '3px' }}>Full breakdown of revenue, expenses and profit</div></div>}
          {perms?.canExportReports && (
            <button onClick={exportCSV} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '10px 18px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', color: navy, fontWeight: '700', fontSize: '13px', cursor: 'pointer' }}>
              <Download size={15} /> Export to Excel / CSV
            </button>
          )}
        </div>
      )}

      <div role='group' aria-label='Report period' style={{ display: 'flex', gap: '8px', marginBottom: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
        {REPORT_PERIODS.map(([p, label]) => { const on = period === p; return (
          <button key={p} type='button' onClick={() => { setPeriod(p); setListPage(0) }} aria-pressed={on}
            style={{ padding: '8px 14px', borderRadius: theme.radius.full, border: `1px solid ${on ? tealDeep : border}`, cursor: 'pointer', fontSize: '12px', fontWeight: '700', background: on ? tealDeep : 'white', color: on ? 'white' : gray600 }}>
            {label}
          </button>
        )})}
        {period === 'month' && (
          <input type='month' aria-label='Month' value={customMonth} max={businessDate().slice(0, 7)} onChange={e => { setCustomMonth(e.target.value); setListPage(0) }} style={pickerStyle} />
        )}
        {period === 'day' && (
          <input type='date' aria-label='Day' value={pickedDay} max={businessDate()} onChange={e => { setPickedDay(e.target.value); setListPage(0) }} style={pickerStyle} />
        )}
        {period === 'year' && (
          <input type='number' inputMode='numeric' aria-label='Year' value={pickedYear} min={2000} max={businessDate().slice(0, 4)} step={1}
            onChange={e => { setPickedYear(e.target.value); setListPage(0) }} style={{ ...pickerStyle, width: 100 }} />
        )}
        {period === 'custom' && (
          <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: '12px', color: gray600, display: 'inline-flex', gap: 6, alignItems: 'center' }}>From
              <input type='date' value={rangeFrom} max={businessDate()} onChange={e => { setRangeFrom(e.target.value); setListPage(0) }} style={pickerStyle} />
            </label>
            <label style={{ fontSize: '12px', color: gray600, display: 'inline-flex', gap: 6, alignItems: 'center' }}>To
              <input type='date' value={rangeTo} min={rangeFrom || undefined} onChange={e => { setRangeTo(e.target.value); setListPage(0) }} style={pickerStyle} />
            </label>
          </span>
        )}
      </div>
      {/* The period every figure below describes (business days, Africa/Lagos), or what to fix. */}
      <div aria-live='polite' style={{ fontSize: '12.5px', marginBottom: '20px', color: periodError ? danger : gray500 }}>
        {periodError ? <span role='alert'>{periodError}</span> : <>Showing <strong style={{ color: navy }}>{shownPeriod}</strong></>}
      </div>

      <div role='search' style={{ position: 'relative', marginBottom: '20px', maxWidth: 520 }}>
        <Search size={15} color={gray400} aria-hidden='true' style={{ position: 'absolute', left: 12, top: 12 }} />
        <input type='search' value={query} onChange={e => { setQuery(e.target.value); setListPage(0) }}
          aria-label='Search transactions' placeholder='Search customer, receipt no., amount, product, cashier…'
          style={{ width: '100%', boxSizing: 'border-box', padding: '10px 36px 10px 34px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', outline: 'none', color: navy, background: 'white' }} />
        {query && (
          <button onClick={() => { setQuery(''); setListPage(0) }} aria-label='Clear search'
            style={{ position: 'absolute', right: 6, top: 6, background: 'none', border: 'none', cursor: 'pointer', padding: 6, display: 'flex', color: gray400 }}><X size={15} /></button>
        )}
      </div>

      {periodError ? (
        <Card style={{ padding: '24px', textAlign: 'center', color: gray500, fontSize: '13px' }}>Choose a valid period to see the report.</Card>
      ) : loading ? <Loading /> : loadError ? (
        <Card style={{ padding: '24px', textAlign: 'center' }} role='alert'>
          <div style={{ fontWeight: '800', color: navy, marginBottom: '4px' }}>Reports could not be loaded</div>
          <div style={{ fontSize: '13px', color: gray500, marginBottom: '14px' }}>Figures are not shown because they could not be read, so they are not shown as zero.</div>
          <TealBtn onClick={load}>Try again</TealBtn>
        </Card>
      ) : (
        <>
          {/* Summary cards: two columns wherever half the width is at least 280 px (as before on a laptop and tablet), one
              on a phone, where two columns of large figures ran off the screen. */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, max(280px, calc(50% - 7px))), 1fr))', gap: '14px', marginBottom: '20px' }}>
            <Card style={{ padding: '20px', borderLeft: `4px solid ${success}` }}>
              <div style={{ fontSize: '12px', color: gray500, fontWeight: '600', marginBottom: '4px' }}>Total sales</div>
              <div style={{ fontSize: '28px', fontWeight: '900', color: success }}>{fmt(totalRevenue)}</div>
              <div style={{ fontSize: '12px', color: gray400, marginTop: '4px' }}>{fSales.length} transactions · after discounts{totalRefunded > 0 ? ` and ${fmt(totalRefunded)} refunded` : ''}</div>
            </Card>
            <ProfitCard canSee={canSeeProfit} query={profitQuery} profit={profit} />
            <Card style={{ padding: '20px', borderLeft: `4px solid ${danger}` }}>
              <div style={{ fontSize: '12px', color: gray500, fontWeight: '600', marginBottom: '4px' }}>Total expenses</div>
              <div style={{ fontSize: '28px', fontWeight: '900', color: danger }}>{fmt(totalExpenses)}</div>
              <div style={{ fontSize: '12px', color: gray400, marginTop: '4px' }}>
                {personnel.state === 'shown' && <>Operating {fmt(expenseView.operating)} + personnel {fmt(expenseView.personnel)} · </>}
                {personnel.state === 'hidden' && <>Operating expenses only: personnel costs are shown to the owner and payroll · </>}
                {personnel.state === 'loading' && <>Checking personnel costs… · </>}
                {personnel.state === 'error' && <>Personnel costs could not be loaded and are not included (<button type='button' onClick={() => personnelQuery.refetch()} style={{ background: 'none', border: 'none', padding: 0, color: tealDeep, fontWeight: '700', fontSize: '12px', cursor: 'pointer', textDecoration: 'underline' }}>try again</button>) · </>}
                Stock purchased: {fmt(totalPurchases)} (a cost only once it sells)
              </div>
            </Card>
            {personnel.state === 'shown' && (
              <Card style={{ padding: '20px', borderLeft: `4px solid ${danger}` }}>
                <div style={{ fontSize: '12px', color: gray500, fontWeight: '600', marginBottom: '4px' }}>Personnel expenses</div>
                <div style={{ fontSize: '28px', fontWeight: '900', color: danger }}>{fmt(personnel.paid)}</div>
                <div style={{ fontSize: '12px', color: gray400, marginTop: '4px' }}>
                  Salaries, allowances and bonuses paid in this period ({personnel.count} payment{personnel.count !== 1 ? 's' : ''}, by date paid), from HR, Payroll{personnel.pending > 0 ? ` · ${fmt(personnel.pending)} pending, not counted` : ''}
                </div>
              </Card>
            )}
            {canSeeProfit && (
              <Card style={{ padding: '20px', borderLeft: `4px solid ${netProfit == null || netProfit >= 0 ? tealDeep : danger}` }}>
                <div style={{ fontSize: '12px', color: gray500, fontWeight: '600', marginBottom: '4px' }}>{netLabel}</div>
                <div style={{ fontSize: '28px', fontWeight: '900', color: netProfit == null || netProfit >= 0 ? tealDeep : danger }}>{netProfit == null ? '…' : fmt(netProfit)}</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px', color: gray400, marginTop: '4px' }}>
                  {netProfit == null ? netBasis : netProfit >= 0 ? <><CheckCircle size={12} /> {netBasis}</> : <><AlertTriangle size={12} /> Loss: {netBasis.charAt(0).toLowerCase() + netBasis.slice(1)}</>}
                </div>
              </Card>
            )}
            <Card style={{ padding: '20px', borderLeft: `4px solid ${warning}` }}>
              <div style={{ fontSize: '12px', color: gray500, fontWeight: '600', marginBottom: '4px' }}>Credit outstanding</div>
              <div style={{ fontSize: '28px', fontWeight: '900', color: warning }}>{fmt(creditBalance)}</div>
              <div style={{ fontSize: '12px', color: gray400, marginTop: '4px' }}>All open credit sales, any date</div>
            </Card>
            <Card style={{ padding: '20px', borderLeft: `4px solid ${danger}` }}>
              <div style={{ fontSize: '12px', color: gray500, fontWeight: '600', marginBottom: '4px' }}>Expenses still to pay</div>
              <div style={{ fontSize: '28px', fontWeight: '900', color: unpaidExpenses.outstanding > 0 ? danger : gray500 }}>{fmt(unpaidExpenses.outstanding)}</div>
              <div style={{ fontSize: '12px', color: gray400, marginTop: '4px' }}>
                {unpaidExpenses.count} expense{unpaidExpenses.count !== 1 ? 's' : ''} not fully paid, any date{periodExpenses.outstanding > 0 ? ` · ${fmt(periodExpenses.outstanding)} from this period` : ''}
              </div>
            </Card>
            <Card style={{ padding: '20px', borderLeft: `4px solid ${warning}` }}>
              <div style={{ fontSize: '12px', color: gray500, fontWeight: '600', marginBottom: '4px' }}>Total ADR Reports</div>
              <div style={{ fontSize: '28px', fontWeight: '900', color: warning }}>{fAdrReports.length} reports</div>
              <div style={{ fontSize: '12px', color: gray400, marginTop: '4px' }}>ADR reports</div>
            </Card>
          </div>
          {/* Pay recorded as an expense before Payroll kept salary payments: the same pay may now be in both. */}
          {personnel.state === 'shown' && personnel.paid > 0 && legacyPay.count > 0 && (
            <div role='status' style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', padding: '12px 14px', marginBottom: '20px', borderRadius: theme.radius.md, background: theme.warningBg, border: `1px solid ${warning}`, color: navy, fontSize: '12.5px' }}>
              <AlertTriangle size={14} color={warning} aria-hidden='true' style={{ flexShrink: 0, marginTop: 2 }} />
              <span>This period also has {legacyPay.count} expense{legacyPay.count !== 1 ? 's' : ''} recorded under a pay category in Expenses ({fmt(legacyPay.total)}). Pay is now recorded in HR, Payroll: if they are the same payments, they are counted twice here. Check them and move them to the right category in Expenses.</span>
            </div>
          )}

          {/* Revenue by method */}
          {fSales.length > 0 && (
            <SectionCard title='Revenue by payment method' sub={`${fmt(totalRevenue)} after refunds · ${shownPeriod}`} headingLevel={3} style={{ marginBottom: '20px' }}>
              {tendersQuery.isLoading ? <Loading text='Adding up the payments…' /> : (
                <>
                  <BarList label='Revenue by payment method' format={fmt} max={totalRevenue}
                    items={byTender.lines.map((l) => ({ ...l, hint: totalRevenue > 0 ? `${Math.round((l.value / totalRevenue) * 100)}% of revenue` : undefined }))} />
                  <div style={{ fontSize: '12px', color: gray500, marginTop: '10px', lineHeight: 1.5 }}>
                    Money received, by the method it came in. A split sale counts under each of its methods. {CREDIT_LABEL} is what customers still owe on this period&apos;s sales, not a payment.
                  </div>
                  {tendersQuery.isError && (
                    <div role='alert' style={{ fontSize: '12px', color: warning, marginTop: '6px' }}>
                      The payment records could not be read, so this uses the method saved on each sale and later repayments may sit under the wrong method. <button type='button' onClick={() => tendersQuery.refetch()} style={{ background: 'none', border: 'none', padding: 0, color: tealDeep, fontWeight: '700', fontSize: '12px', cursor: 'pointer', textDecoration: 'underline' }}>Try again</button>
                    </div>
                  )}
                </>
              )}
            </SectionCard>
          )}

          {/* Expense breakdown */}
          {Object.keys(byExpCat).length > 0 && (
            <SectionCard title='Expense breakdown' headingLevel={3} style={{ marginBottom: '20px' }}>
              {/* What the period's expenses cost, how much of it is paid and how much is still owed. */}
              <div role='group' aria-label='Expense payment status for this period' style={{ display: 'flex', gap: '6px 18px', flexWrap: 'wrap', fontSize: '12.5px', color: gray600, marginBottom: '14px' }}>
                <span>Total <strong style={{ color: navy }}>{fmt(periodExpenses.total)}</strong></span>
                <span>Paid <strong style={{ color: success }}>{fmt(periodExpenses.paid)}</strong></span>
                <span>Still to pay <strong style={{ color: periodExpenses.outstanding > 0 ? danger : gray500 }}>{fmt(periodExpenses.outstanding)}</strong>{periodExpenses.open > 0 ? ` (${periodExpenses.open} expense${periodExpenses.open !== 1 ? 's' : ''})` : ''}</span>
              </div>
              <BarList label='Expenses by category' tone='danger' format={fmt} max={totalExpenses}
                items={Object.entries(byExpCat).sort((a, b) => b[1] - a[1]).map(([cat, amt]) => ({ id: cat, label: cat, value: amt }))} />
            </SectionCard>
          )}

          {/* Sales over the period: a day-by-day line for up to three months, months as bars beyond that. */}
          {fSales.length > 0 && (
            <SectionCard title={salesSeries.byMonth ? 'Sales by month' : 'Daily sales'} sub={`Revenue after refunds · ${shownPeriod}`} headingLevel={3} style={{ marginBottom: '20px' }}>
              {salesSeries.byMonth ? (
                <BarList label='Sales by month' format={fmt} items={salesSeries.points.map((p) => ({ id: p.date, label: p.label, value: p.value }))} />
              ) : (
                <TrendChart label={`Daily sales, ${shownPeriod}`} current={salesSeries.points} currentLabel='Revenue after refunds'
                  format={fmt} formatAxis={(v) => '₦' + new Intl.NumberFormat('en-NG', { notation: 'compact', maximumFractionDigits: 1 }).format(v)} />
              )}
            </SectionCard>
          )}

          {/* Transactions: every completed sale in the period, searchable. Opening one
              shows it in full; the Owner can edit, refund or delete it there. */}
          <Card style={{ marginBottom: '20px' }}>
            <div style={{ padding: '16px 20px', borderBottom: `1px solid ${border}`, fontWeight: '800', fontSize: '15px', color: navy, display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <span>Transactions</span>
              <span style={{ fontSize: 12, fontWeight: 600, color: gray500 }} aria-live='polite'>
                {query.trim() ? `${searched.length} of ${fSales.length} match` : `${fSales.length} in this period`}
              </span>
            </div>
            {fSales.length === 0 ? (
              <div style={{ padding: '32px', textAlign: 'center', color: gray400, fontSize: '13px' }}>No transactions in this period</div>
            ) : searched.length === 0 ? (
              <div style={{ padding: '32px', textAlign: 'center', color: gray400, fontSize: '13px' }}>
                No transactions match &ldquo;{query.trim()}&rdquo;. <button onClick={() => setQuery('')} style={{ background: 'none', border: 'none', color: tealDeep, fontWeight: 700, cursor: 'pointer', fontSize: 13 }}>Clear search</button>
              </div>
            ) : searched.slice(...sliceOf(searched.length)).map(s => {
              const refunded = saleRefunded(s)
              return (
                <button key={s.id} onClick={() => setOpenSaleId(s.id)} aria-label={`Open ${s.txn_no}, ${s.client_name || 'Walk-in'}, ${fmt(s.total || 0)}`}
                  style={{ display: 'flex', width: '100%', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 20px', border: 'none', borderBottom: `1px solid ${gray100}`, background: 'white', cursor: 'pointer', textAlign: 'left' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '13px', fontWeight: '700', color: navy }}>{s.client_name || 'Walk-in'}</div>
                    <div style={{ fontSize: '11px', color: gray400 }}>{s.txn_no} · {businessDateOf(s.created_at)} · {methodLabel(s)}</div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontSize: '14px', fontWeight: '900', color: tealDeep }}>{fmt(s.total || 0)}</div>
                      <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                        {s.is_credit && <Pill label={paymentStatus(s)} type={STATUS_PILL[paymentStatus(s)]} />}
                        {refunded > 0 && <Pill label={`Refunded ${fmt(refunded)}`} type='gray' />}
                        {s.edited_at && <Pill label='Edited' type='blue' />}
                      </div>
                    </div>
                    <ChevronRight size={14} color={gray400} aria-hidden='true' />
                  </div>
                </button>
              )
            })}
            <Pager total={searched.length} page={listPage} size={listSize} inside onPageChange={setListPage} onSizeChange={(size, next) => { setListSize(size); setListPage(next) }} />
          </Card>
        </>
      )}

      <SaleDetailModal show={!!openSale} sale={openSale} onClose={() => setOpenSaleId(null)} brand={brand} settings={settings}
        corrections={corrections} ledgerAvailable products={catalog.products} clients={clientsQuery.data || []} showToast={showToast} onChanged={invalidate}
        clientsLoading={!!clientsQuery.isLoading} clientsError={!!clientsQuery.isError} onRetryClients={() => clientsQuery.refetch?.()} onCreateClient={addCustomer}
        canEditPrice={canEditPrice} onStockChanged={() => catalog.reload?.()} />
      <Toast msg={msg} type={toastType} />
    </div>
  )
}

// Total Profit (Total-Profit.md): its value, margin and cost of sales; what it leaves out (sales without a cost price)
// and what is estimated (no cost recorded when sold, today's cost used) are said under it, never hidden.
function ProfitCard({ canSee, query, profit }) {
  const head = <div style={{ fontSize: '12px', color: gray500, fontWeight: '600', marginBottom: '4px' }}>Total profit</div>
  if (!canSee) {
    return (
      <Card style={{ padding: '20px', borderLeft: `4px solid ${border}` }}>
        {head}
        <div style={{ fontSize: '13px', color: gray500, marginTop: '6px', lineHeight: 1.5 }}>Shown to the Owner and roles allowed to see cost prices.</div>
      </Card>
    )
  }
  if (query.isError) {
    return (
      <Card style={{ padding: '20px', borderLeft: `4px solid ${danger}` }} role='alert'>
        {head}
        <div style={{ fontSize: '13px', color: gray600, margin: '6px 0 10px' }}>Profit could not be worked out.</div>
        <TealBtn onClick={() => query.refetch()} style={{ padding: '6px 12px' }}>Try again</TealBtn>
      </Card>
    )
  }
  if (!profit) {
    return (
      <Card style={{ padding: '20px', borderLeft: `4px solid ${border}` }} aria-busy='true'>
        {head}
        <div role='status' style={{ fontSize: '13px', color: gray500, marginTop: '6px' }}>Working out profit…</div>
      </Card>
    )
  }
  const loss = profit.totalProfit < 0
  return (
    <Card style={{ padding: '20px', borderLeft: `4px solid ${loss ? danger : tealDeep}` }}>
      {head}
      <div style={{ fontSize: '28px', fontWeight: '900', color: loss ? danger : tealDeep }}>{fmt(profit.totalProfit)}</div>
      <div style={{ fontSize: '12px', color: gray400, marginTop: '4px' }}>
        Cost of sales {fmt(profit.costOfSales)}{profit.markupPct != null ? ` · ${formatPct(profit.markupPct)} markup · ${formatPct(profit.marginPct)} margin` : ''}
      </div>
      {profit.salesWithoutCost > 0 && (
        <div style={{ display: 'flex', gap: 4, alignItems: 'flex-start', fontSize: '11.5px', color: warning, marginTop: '6px', lineHeight: 1.45 }}>
          <AlertTriangle size={12} aria-hidden='true' style={{ flexShrink: 0, marginTop: 2 }} />
          <span>{fmt(profit.salesWithoutCost)} of sales ({profit.linesWithoutCost} item{profit.linesWithoutCost === 1 ? '' : 's'}) have no cost price and are not in this figure.</span>
        </div>
      )}
      {profit.estimatedLines > 0 && (
        <div style={{ fontSize: '11.5px', color: gray500, marginTop: '4px', lineHeight: 1.45 }}>
          {profit.estimatedLines} item{profit.estimatedLines === 1 ? ' uses' : 's use'} today&apos;s cost price: no cost was recorded when {profit.estimatedLines === 1 ? 'it was' : 'they were'} sold.
        </div>
      )}
      {(profit.costReversed > 0 || profit.writtenOffCost > 0) && (
        <div style={{ fontSize: '11.5px', color: gray500, marginTop: '4px', lineHeight: 1.45 }}>
          {profit.costReversed > 0 && <>Returned to stock: {fmt(profit.costReversed)} taken off the cost of sales. </>}
          {profit.writtenOffCost > 0 && <>Written off (damaged or expired returns): {fmt(profit.writtenOffCost)} kept as a cost.</>}
        </div>
      )}
    </Card>
  )
}
