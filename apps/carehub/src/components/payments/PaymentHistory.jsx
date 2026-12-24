import { Loading, ErrorState } from '../ui'
import { fmt } from '../../lib/utils'
import { theme } from '../../styles/theme'
import { paymentMethodText, correctionNote } from '../../lib/paymentLedger'

const KIND_LABEL = {
  // purchase_payments
  at_purchase: 'Paid with the purchase',
  before_history: 'Paid before payment history was kept',
  // debt_payments / expense_payments
  at_recording: 'Paid when recorded',
  // sale_payments (the POS ledger): 'collection' is a normal repayment
  sale: 'Paid at the sale',
  refund: 'Refund',
  // purchase_payments (carehub_20270420): the row that takes a reversed or failed payment back out
  reversal: 'Reversal',
}

// A supplier payment later marked reversed or failed (carehub_20270420) stays in the history, struck through and
// labelled, so the record of what happened is never lost.
const VOID_LABEL = { reversed: 'Reversed', failed: 'Failed' }

// Supplier payments carry the date paid; the POS ledger carries received_at.
const dateOf = (p) => p.paid_on || String(p.received_at || p.created_at || '').slice(0, 10)

// Ledger rows copied from sales made before the ledger existed are marked.
const kindLabel = (p) => [KIND_LABEL[p.kind], p.backfilled ? 'from earlier records' : null].filter(Boolean).join(', ')

// A list of recorded payments, newest first: purchase_payments rows (with the
// balance left after each) or sale_payments ledger rows (refunds included).
// `unavailable`: the history table is not deployed yet (its migration is not
// applied), which is not an error the user can retry. `renderAction(payment)` adds a control to a row (Reverse on a
// supplier payment); it returns null where none applies.
export default function PaymentHistory({ payments, loading, error, unavailable = false, onRetry, showSupplier = false, emptyText = 'No payments recorded yet.', renderAction }) {
  if (unavailable) return <div style={{ fontSize: 13, color: theme.gray500, padding: '8px 0' }}>Payment history becomes available once the latest database update is applied.</div>
  if (loading) return <Loading text='Loading payments…' />
  if (error) return <ErrorState message="We couldn't load the payment history." onRetry={onRetry} />
  if (!payments || payments.length === 0) return <div style={{ fontSize: 13, color: theme.gray500, padding: '8px 0' }}>{emptyText}</div>
  return (
    <ul aria-label='Payment history' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
      {payments.map((p) => {
        const label = kindLabel(p)
        const refund = p.kind === 'refund'
        const negative = refund || (p.kind === 'reversal' && Number(p.amount) < 0)
        const voided = VOID_LABEL[p.status]
        const action = renderAction?.(p)
        return (
          <li key={p.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', padding: '8px 10px', borderRadius: theme.radius.md, background: theme.gray50 || '#F7F5EF', fontSize: 13 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 800, color: negative ? theme.danger : theme.navy }}>
                <span style={voided ? { textDecoration: 'line-through' } : undefined}>{negative ? '−' : ''}{fmt(Math.abs(Number(p.amount) || 0))}</span>
                {voided && <span style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 800, color: theme.danger, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{voided}</span>}
                {' '}<span style={{ fontWeight: 600, color: theme.gray500 }}>· {p.allocations ? paymentMethodText(p) : p.method}</span>{correctionNote(p) ? <span style={{ fontWeight: 600, fontSize: 12, color: theme.gray500 }}> ({correctionNote(p)})</span> : null}</div>
              <div style={{ fontSize: 12, color: theme.gray500 }}>
                {dateOf(p)}{showSupplier && p.supplier_name ? ' · ' + p.supplier_name : ''}{p.staff_name ? ' · by ' + p.staff_name : ''}
                {label ? ' · ' + label : ''}
                {p.reference ? ' · Ref ' + p.reference : ''}
              </div>
              {p.note && <div style={{ fontSize: 12, color: theme.gray600, marginTop: 2 }}>{p.note}</div>}
              {p.reversal_reason && <div style={{ fontSize: 12, color: theme.gray600, marginTop: 2 }}>{voided || 'Reversed'}: {p.reversal_reason}</div>}
              {action && <div style={{ marginTop: 6 }}>{action}</div>}
            </div>
            {p.balance_after != null && (
              <div style={{ textAlign: 'right', fontSize: 12, color: theme.gray500, alignSelf: 'center' }}>
                Balance after<br /><strong style={{ color: Number(p.balance_after) > 0 ? theme.danger : theme.success }}>{fmt(p.balance_after)}</strong>
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}
