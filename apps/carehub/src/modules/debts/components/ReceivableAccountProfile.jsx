import { useState } from 'react'
import { Modal, GhostBtn, TealBtn, Loading, ErrorState, Empty, Pill } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { fmt } from '../../../lib/utils'
import { businessDateOf, businessDateTime } from '../../../lib/businessDay'
import { useReceivableActivity } from '../../../hooks/queries'
import { openTransactions, transactionLines, paymentHistory } from '../accountPayments'
import AccountPaymentForm from './AccountPaymentForm'
import CreditTransactionRecord from './CreditTransactionRecord'

const { navy, gray600, gray500, gray400, border, success, danger, gray50 } = theme
const th = { textAlign: 'left', padding: '6px 8px', fontSize: 11, fontWeight: 800, color: gray500, textTransform: 'uppercase', whiteSpace: 'nowrap', borderBottom: `1px solid ${border}` }
const td = { padding: '6px 8px', fontSize: 12.5, color: gray600, borderBottom: `1px solid ${border}`, verticalAlign: 'top' }
const right = { textAlign: 'right' }
const money = (v) => (v == null ? '—' : fmt(v))

const txnLabel = (t) => (t.kind === 'credit_sale' ? `Sale ${t.txn_no || ''}`.trim() : t.description || 'Debt')

// One customer's account (CAREHUB_DEBT_ACCOUNT_CONSOLIDATION.md): every credit sale and debt with its products,
// quantities, prices and discounts; every payment with the method, staff, reference and the transaction's balance after
// it; and Record Payment over the transactions the person chooses. An opened transaction shows its full record (when,
// cashier, status, the recipient recorded with it) with Print, Save PDF and Share (CreditTransactionRecord).
//   brand: the business (the printed record's header); documentActions: tests replace DocumentPreview's actions
export default function ReceivableAccountProfile({ brandId, brand, account, onClose, showToast, documentActions }) {
  const activity = useReceivableActivity(brandId, account.account_key)
  const [paying, setPaying] = useState(false)
  const [openTxn, setOpenTxn] = useState(null)
  const data = activity.data
  const transactions = data?.transactions || []
  const open = openTransactions(transactions).map((t) => ({ ...t, label: txnLabel(t) }))
  const payments = paymentHistory(data?.payments, transactions)

  return (
    <>
      <Modal show={!paying} onClose={onClose} size='lg' title={account.name || 'Customer account'}
        footer={
          <div style={{ display: 'flex', gap: 8, width: '100%' }}>
            <GhostBtn onClick={onClose} style={{ flex: 1, padding: 12 }}>Close</GhostBtn>
            <TealBtn onClick={() => setPaying(true)} disabled={!data || open.length === 0} style={{ flex: 2, padding: 12 }}>Record payment</TealBtn>
          </div>
        }>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', alignItems: 'center', fontSize: 12.5, color: gray600, marginBottom: 10 }}>
          {account.phone && <span>{account.phone}</span>}
          {account.linked ? <Pill label='Customer profile' type='green' /> : <Pill label='No customer profile: grouped by exact name' type='amber' />}
        </div>
        <dl aria-label='Account totals' style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8, margin: '0 0 14px' }}>
          {[['Total credit', account.credit_total], ['Paid', account.paid_total], ['Outstanding', account.outstanding]].map(([l, v]) => (
            <div key={l} style={{ padding: '8px 10px', border: `1px solid ${border}`, borderRadius: theme.radius.md }}>
              <dt style={{ fontSize: 11, color: gray500, fontWeight: 700 }}>{l}</dt>
              <dd style={{ margin: '2px 0 0', fontSize: 16, fontWeight: 900, color: l === 'Outstanding' && Number(v) > 0 ? danger : navy }}>{fmt(v)}</dd>
            </div>
          ))}
        </dl>

        {activity.isLoading ? <Loading text='Loading account…' /> : activity.isError ? (
          <ErrorState message="We couldn't load this account." onRetry={() => activity.refetch()} />
        ) : (
          <>
            <h3 style={{ fontSize: 13, fontWeight: 900, color: navy, margin: '0 0 6px' }}>Transactions ({transactions.length})</h3>
            {transactions.length === 0 ? <Empty message='No transactions on this account.' /> : (
              <ul aria-label='Transactions' style={{ listStyle: 'none', margin: '0 0 16px', padding: 0, border: `1px solid ${border}`, borderRadius: theme.radius.md }}>
                {transactions.map((t) => {
                  const lines = transactionLines(t)
                  const expanded = openTxn === t.id
                  return (
                    <li key={t.id} style={{ borderTop: `1px solid ${border}` }}>
                      <button type='button' aria-expanded={expanded} onClick={() => setOpenTxn(expanded ? null : t.id)}
                        style={{ display: 'flex', width: '100%', gap: 10, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', padding: '9px 10px', background: expanded ? gray50 : 'white', border: 'none', cursor: 'pointer', textAlign: 'left' }}>
                        <span style={{ minWidth: 0, flex: '1 1 200px' }}>
                          <span style={{ display: 'block', fontWeight: 800, fontSize: 13, color: navy }}>{txnLabel(t)}</span>
                          <span style={{ display: 'block', fontSize: 11.5, color: gray500 }}>{businessDateOf(t.date) || '—'}{lines.length ? ` · ${lines.length} item${lines.length === 1 ? '' : 's'}` : ''}{t.due_date ? ` · due ${t.due_date}` : ''}</span>
                        </span>
                        <span style={{ fontSize: 12.5, color: gray600 }}>
                          {fmt(t.amount)} · paid {fmt(t.paid)} · <strong style={{ color: Number(t.balance) > 0 ? danger : success }}>{Number(t.balance) > 0 ? `${fmt(t.balance)} owed` : 'settled'}</strong>
                        </span>
                      </button>
                      {expanded && (
                        <div style={{ padding: '0 10px 10px', overflowX: 'auto' }}>
                          {lines.length === 0 ? <p style={{ fontSize: 12, color: gray500, margin: '6px 0' }}>{t.kind === 'credit_sale' ? 'The sale has no item lines recorded.' : 'A hand-recorded debt has no products.'}</p> : (
                            <table aria-label={`Items of ${txnLabel(t)}`} style={{ width: '100%', borderCollapse: 'collapse', minWidth: 460 }}>
                              <thead><tr><th scope='col' style={th}>Product</th><th scope='col' style={{ ...th, ...right }}>Qty</th><th scope='col' style={{ ...th, ...right }}>Price</th><th scope='col' style={{ ...th, ...right }}>Discount</th><th scope='col' style={{ ...th, ...right }}>Total</th></tr></thead>
                              <tbody>
                                {lines.map((l, i) => (
                                  <tr key={i}><td style={td}>{l.name}</td><td style={{ ...td, ...right }}>{l.qtyText ?? l.qty ?? '—'}</td><td style={{ ...td, ...right }}>{money(l.unitPrice)}</td><td style={{ ...td, ...right }}>{l.discount ? fmt(l.discount) : '—'}</td><td style={{ ...td, ...right }}>{money(l.total)}</td></tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                          {t.kind === 'credit_sale' && (
                            <div style={{ fontSize: 11.5, color: gray500, marginTop: 6 }}>
                              {t.subtotal != null && <>Subtotal {fmt(t.subtotal)} · </>}Discount {fmt(t.discount || 0)}{Number(t.refunded) > 0 ? ` · Refunded ${fmt(t.refunded)}` : ''} · On credit {fmt(t.amount)}
                            </div>
                          )}
                          <CreditTransactionRecord brand={brand || { id: brandId }} account={account} transaction={t} documentActions={documentActions}
                            payments={payments.filter((p) => String(p.debt_id) === String(t.id))} />
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}

            <h3 style={{ fontSize: 13, fontWeight: 900, color: navy, margin: '0 0 6px' }}>Payments ({payments.length})</h3>
            {payments.length === 0 ? <Empty message='No payments recorded on this account yet.' /> : (
              <div style={{ overflowX: 'auto', border: `1px solid ${border}`, borderRadius: theme.radius.md }}>
                <table aria-label='Payments' style={{ width: '100%', borderCollapse: 'collapse', minWidth: 640 }}>
                  <thead><tr>
                    <th scope='col' style={th}>Date</th><th scope='col' style={th}>For</th><th scope='col' style={{ ...th, ...right }}>Amount</th>
                    <th scope='col' style={th}>Method</th><th scope='col' style={th}>Staff</th><th scope='col' style={{ ...th, ...right }}>Balance after</th><th scope='col' style={th}>Reference / note</th>
                  </tr></thead>
                  <tbody>
                    {payments.map((p) => (
                      <tr key={`${p.source}-${p.id}-${p.method}`}>
                        <td style={{ ...td, whiteSpace: 'nowrap' }}>{p.paid_on || businessDateTime(p.at)}</td>
                        <td style={td}>{p.for}{p.kind && p.kind !== 'collection' && p.kind !== 'payment' ? <span style={{ color: gray400 }}> ({p.kind})</span> : null}</td>
                        <td style={{ ...td, ...right, fontWeight: 700, color: navy }}>{fmt(p.amount)}</td>
                        <td style={td}>{p.method || '—'}</td>
                        <td style={td}>{p.staff_name || '—'}</td>
                        <td style={{ ...td, ...right }}>{money(p.balance_after)}</td>
                        <td style={{ ...td, maxWidth: 220, overflowWrap: 'anywhere' }}>{[p.reference, p.note].filter(Boolean).join(' · ') || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p style={{ fontSize: 11, color: gray400, marginTop: 8 }}>Balance after: what was still owed on that transaction once the payment was in.</p>
          </>
        )}
      </Modal>
      {paying && (
        <AccountPaymentForm brandId={brandId} direction='receivable' partyKey={account.account_key} partyName={account.name} open={open}
          onClose={() => setPaying(false)}
          onPaid={(r) => {
            setPaying(false)
            showToast?.(`${r?.replayed ? 'Already recorded' : 'Payment recorded'}: ${fmt(r?.amount)} across ${r?.allocations?.length || 0} transaction${r?.allocations?.length === 1 ? '' : 's'}.`)
          }} />
      )}
    </>
  )
}
