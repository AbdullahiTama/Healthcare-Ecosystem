import { useEffect, useMemo, useState } from 'react'
import { Search, Wallet, CreditCard, Undo2, Receipt } from 'lucide-react'
import { Card, StatCard, Modal, Pill, Loading, Empty, ErrorState } from '../../components/ui'
import { Pager } from '@care-ecosystem/design-system/components/ui'
import PeriodFilter from '../../components/PeriodFilter'
import { usePurchasePaymentActivity } from '../../hooks/queries'
import { PAYMENT_PRESETS, periodBounds, presetPeriod } from '../../lib/datePeriods'
import { businessDate } from '../../lib/businessDay'
import { fmt } from '../../lib/utils'
import { repaymentMethods } from '../pos/paymentMethods'
import { usePayoutMethods } from '../pos/usePaymentMethods'
import { theme } from '../../styles/theme'
import { SUPPLIER_METHODS, ReversePaymentForm, canBeReversed, purchaseStatus } from './SupplierPayments'

// Payment activity: supplier payments by the date the money moved (get_purchase_payment_activity, carehub_20270420),
// as opposed to the Purchases list, which is by the date the goods were supplied. A purchase supplied months ago
// appears here in the period it was paid, as that instalment only; an unpaid purchase never appears here.

const { navy, gray50, gray100, gray400, gray500, gray600, border, danger, success } = theme
const PAGE_SIZE = 50
const MAX_ROWS = 500   // the most the server returns in one page ("All")

// How a row reads: a valid payment, one later reversed or failed (kept, not counted), or the reversal / correction
// entries that adjust a purchase's paid figure.
export function paymentRowState(r) {
  if (r.kind === 'reversal') return { label: 'Reversal', type: 'gray' }
  if (r.kind === 'correction') return { label: 'Correction', type: 'gray' }
  if (r.status === 'reversed') return { label: 'Reversed', type: 'red' }
  if (r.status === 'failed') return { label: 'Failed', type: 'red' }
  return { label: 'Counted', type: 'green' }
}

export default function PaymentActivity({ brand, suppliers = [], canReverse = false, staffName, showToast, onOpenPurchase }) {
  const today = businessDate()
  const [period, setPeriod] = useState(() => presetPeriod('this_month', today))
  const [supplierKey, setSupplierKey] = useState('')
  const [method, setMethod] = useState('')
  const [searchText, setSearchText] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [size, setSize] = useState(PAGE_SIZE)
  const [reversing, setReversing] = useState(null)

  // Typing waits a moment before asking the server.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchText.trim()), 300)
    return () => clearTimeout(t)
  }, [searchText])

  const { from, to, label } = periodBounds(period)
  const limit = size === 'all' ? MAX_ROWS : size
  const filters = useMemo(() => ({ from, to, supplierKey, method, search, limit, offset: size === 'all' ? 0 : page * size }),
    [from, to, supplierKey, method, search, limit, size, page])
  // A new selection starts again at the first page.
  useEffect(() => { setPage(0) }, [from, to, supplierKey, method, search])

  const q = usePurchasePaymentActivity(brand?.id, filters)
  const data = q.data
  const rows = data?.rows || []
  const s = data?.summary || {}
  // The usual methods, the business's own, and any other name payments on the page carry (a method since renamed or removed).
  const ownMethods = usePayoutMethods(brand?.id)
  const methods = [...new Set([...repaymentMethods(SUPPLIER_METHODS, ownMethods), ...rows.map((r) => r.method), method])].filter(Boolean)
  const when = label === 'All time' ? 'any time' : label.replace(/^[A-Z]/, (c) => c.toLowerCase())
  const basis = `Payments dated ${when}`
  const filtered = !!(supplierKey || method || search)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <p style={{ margin: 0, fontSize: 13, color: gray600 }}>
        Every supplier payment by the date it was made. A purchase supplied earlier shows here in the period it was paid, as that instalment only.
      </p>

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ flex: '1 1 220px', display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '0 14px' }}>
            <Search size={15} color={gray400} style={{ flexShrink: 0 }} aria-hidden='true' />
            <input type='search' value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder='Search supplier, product or reference...'
              aria-label='Search payments by supplier, product or reference'
              style={{ flex: 1, padding: '10px 0', border: 'none', fontSize: 13, outline: 'none', background: 'transparent', color: navy, minWidth: 0 }} />
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <label style={{ flex: '1 1 140px', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 700, color: gray600 }}>
              Supplier
              <select value={supplierKey} onChange={(e) => setSupplierKey(e.target.value)}
                style={{ padding: '9px 12px', minHeight: 40, borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13, fontWeight: 400, outline: 'none', background: 'white', color: navy }}>
                <option value=''>All suppliers</option>
                {suppliers.map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}
              </select>
            </label>
            <label style={{ flex: '1 1 120px', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 700, color: gray600 }}>
              Paid by
              <select value={method} onChange={(e) => setMethod(e.target.value)}
                style={{ padding: '9px 12px', minHeight: 40, borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13, fontWeight: 400, outline: 'none', background: 'white', color: navy }}>
                <option value=''>Any method</option>
                {methods.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
          </div>
        </div>
        <div style={{ flex: '2 1 320px', minWidth: 0 }}>
          <PeriodFilter value={period} onChange={setPeriod} label='Payment date' presets={PAYMENT_PRESETS} today={today} />
        </div>
      </div>

      {q.isLoading ? <Loading text='Loading payments…' />
        : q.isError ? <ErrorState message="We couldn't load the supplier payments. Check your connection and try again." onRetry={() => q.refetch()} />
        : data && !data.available ? (
          <Empty icon={<Wallet size={40} />} title='Payment activity is not available yet'
            description='Supplier payments by payment date become available once the latest database update is applied.' />
        ) : (<>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 12 }}>
            <StatCard icon={<CreditCard />} label='Paid to suppliers' value={fmt(Number(s.paid_total) || 0)} sub={basis} />
            <StatCard icon={<Receipt />} label='Payments counted' value={Number(s.payments_count) || 0}
              sub={`${Number(s.purchases_paid) || 0} purchase${Number(s.purchases_paid) === 1 ? '' : 's'} paid towards`} />
            <StatCard icon={<Undo2 />} label='Reversed or failed' value={fmt(Number(s.reversed_total) || 0)} alert={(Number(s.reversed_total) || 0) > 0}
              sub={`${Number(s.reversed_count) || 0} payment${Number(s.reversed_count) === 1 ? '' : 's'} not counted`} />
          </div>
          {Array.isArray(s.by_method) && s.by_method.length > 0 && (
            <div aria-label='Paid by method' style={{ fontSize: 12, color: gray500 }}>
              By method: {s.by_method.map((m) => `${m.method} ${fmt(Number(m.total) || 0)}`).join(' · ')}
            </div>
          )}

          {rows.length === 0 ? (
            <Empty icon={<Search size={40} />} cause={filtered ? 'filtered' : 'none'} title='No supplier payments'
              description={`Nothing paid to suppliers ${label === 'All time' ? 'yet' : 'dated ' + when}${filtered ? ' for this selection' : ''}. Unpaid purchases are listed under Purchases.`} />
          ) : (
            <Card>
              <div aria-busy={q.isFetching || undefined} style={{ overflowX: 'auto', opacity: q.isFetching && !q.isLoading ? 0.7 : 1 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <caption style={theme.visuallyHidden}>Supplier payments, {basis.toLowerCase()}</caption>
                  <thead>
                    <tr style={{ borderBottom: `1px solid ${border}`, background: gray50 }}>
                      {['Date paid', 'Supplier', 'Purchase', 'Amount', 'Paid by', 'Reference', 'Recorded by', 'Payment', 'Purchase now', ...(canReverse ? ['Action'] : [])].map((h) => (
                        <th key={h} scope='col' style={{ padding: '12px 12px', textAlign: 'left', fontSize: 10, fontWeight: 700, color: gray400, textTransform: 'uppercase', whiteSpace: 'nowrap' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const st = paymentRowState(r)
                      const now = purchaseStatus({ payment_status: r.purchase_payment_status })
                      const amount = Number(r.amount) || 0
                      const voided = r.status === 'reversed' || r.status === 'failed'
                      return (
                        <tr key={r.id} style={{ borderBottom: `1px solid ${gray100}` }}>
                          <td style={{ padding: '12px 12px', fontSize: 12, color: navy, whiteSpace: 'nowrap' }}>{r.paid_on}</td>
                          <td style={{ padding: '12px 12px', fontSize: 13, fontWeight: 700, color: navy }}>{r.supplier_name}</td>
                          <td style={{ padding: '12px 12px', fontSize: 12.5, color: gray600, maxWidth: 240 }}>
                            {onOpenPurchase ? (
                              <button type='button' onClick={() => onOpenPurchase(r.purchase_id)} aria-label={`Open the purchase from ${r.supplier_name}${r.purchase_date ? ', supplied ' + r.purchase_date : ''}`}
                                style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', color: navy, cursor: 'pointer', textAlign: 'left', textDecoration: 'underline', textDecorationColor: gray100, textUnderlineOffset: 3 }}>
                                {r.product_name || 'Purchase'}
                              </button>
                            ) : (r.product_name || 'Purchase')}
                            {r.purchase_date && <div style={{ fontSize: 11.5, color: gray500 }}>Supplied {r.purchase_date}</div>}
                          </td>
                          <td style={{ padding: '12px 12px', fontSize: 13, fontWeight: 800, color: amount < 0 ? danger : navy, whiteSpace: 'nowrap', textDecoration: voided ? 'line-through' : undefined }}>
                            {amount < 0 ? '−' + fmt(Math.abs(amount)) : fmt(amount)}
                          </td>
                          <td style={{ padding: '12px 12px', fontSize: 12.5, color: gray600 }}>{r.method || '—'}</td>
                          <td style={{ padding: '12px 12px', fontSize: 12.5, color: gray600 }}>{r.reference || '—'}</td>
                          <td style={{ padding: '12px 12px', fontSize: 12.5, color: gray600 }}>{r.staff_name || '—'}</td>
                          <td style={{ padding: '12px 12px' }}>
                            <Pill label={st.label} type={st.type} />
                            {r.reversal_reason && <div style={{ fontSize: 11.5, color: gray500, marginTop: 4, maxWidth: 200 }}>{r.reversal_reason}</div>}
                          </td>
                          <td style={{ padding: '12px 12px', fontSize: 12, whiteSpace: 'nowrap' }}>
                            <Pill label={now.label} type={now.type} />
                            <div style={{ fontSize: 11.5, color: Number(r.purchase_outstanding) > 0 ? danger : success, marginTop: 4 }}>
                              {Number(r.purchase_outstanding) > 0 ? fmt(Number(r.purchase_outstanding)) + ' owed' : 'Nothing owed'}
                            </div>
                          </td>
                          {canReverse && (
                            <td style={{ padding: '12px 12px' }}>
                              {canBeReversed(r) && (
                                <button type='button' onClick={() => setReversing(r)} aria-label={`Reverse or mark failed: ${fmt(amount)} to ${r.supplier_name} on ${r.paid_on}`}
                                  style={{ padding: '6px 10px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: danger, fontWeight: 700, fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap', minHeight: 32 }}>
                                  Reverse…
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              <Pager total={Number(data?.total) || 0} page={page} size={size} inside busy={q.isFetching}
                onPageChange={setPage} onSizeChange={(next, p) => { setSize(next); setPage(p) }} />
              {size === 'all' && Number(data?.total) > MAX_ROWS && (
                <div role='status' style={{ padding: '8px 12px', fontSize: 12, color: gray500 }}>Showing the newest {MAX_ROWS}. Choose a shorter period to see the rest.</div>
              )}
            </Card>
          )}
        </>)}

      {reversing && (
        <Modal show onClose={() => setReversing(null)} title={`Payment to ${reversing.supplier_name}`}>
          <ReversePaymentForm payment={reversing} supplierName={reversing.supplier_name} staffName={staffName} showToast={showToast}
            onDone={() => setReversing(null)} onCancel={() => setReversing(null)} />
        </Modal>
      )}
    </div>
  )
}
