import { useState } from 'react'
import { FileDown } from 'lucide-react'
import { GhostBtn, Loading, ErrorState } from '../../../components/ui'
import DocumentPreview from '../../../components/documents/DocumentPreview'
import { theme } from '../../../styles/theme'
import { fmt } from '../../../lib/utils'
import { businessDateOf, businessDateTime } from '../../../lib/businessDay'
import { useRecipientSignature, useSaleRecord } from '../../../hooks/queries'
import { recipientFromSale, withSignature } from '../../pos/recipientDetails'
import RecipientDetails from '../../pos/RecipientDetails'
import { creditTransactionDocument, creditTransactionLabel, transactionAmounts } from '../creditTransactionDocument'

const { navy, gray500, danger, success } = theme

// The rest of one credit transaction, opened under a customer's account (ReceivableAccountProfile): when and by whom
// it was made, how it stands, who collected the products (recorded with this transaction, apart from the account
// holder), and Print, Save PDF or Share of the whole record. A credit sale's row and recipient signature are read
// here, when the transaction is opened; a hand-recorded debt has neither.
//   payments         this transaction's payments (paymentHistory rows)
//   documentActions  DocumentPreview's PDF and device actions (tests replace them)
export default function CreditTransactionRecord({ brand, account, transaction: t, payments = [], documentActions }) {
  const isSale = t.kind === 'credit_sale' && !!t.sale_id
  const record = useSaleRecord(brand?.id, t.sale_id, { enabled: isSale })
  // The record as it was when Print, save or share was chosen: one document, so its PDF is made once.
  const [printDoc, setPrintDoc] = useState(null)
  const sale = record.data || null
  const signatureQuery = useRecipientSignature(brand?.id, sale, { enabled: isSale })
  const signature = signatureQuery.data || ''
  const recipient = withSignature(recipientFromSale(sale), signature)
  const a = transactionAmounts(t, sale)
  const label = creditTransactionLabel(t)
  const openRecord = () => {
    // Payments oldest first on the record, as they happened.
    setPrintDoc(creditTransactionDocument({ brand, account, transaction: t, sale, signature, payments: [...payments].reverse() }))
    console.info('[debts] credit transaction record opened', { kind: t.kind, recipient: !!recipient, signed: !!signature })
  }

  if (isSale && record.isLoading) return <Loading text='Loading transaction details…' />
  if (isSale && record.isError) {
    return <ErrorState message="We couldn't load this transaction's details." onRetry={() => record.refetch()} />
  }

  const when = sale?.created_at || t.date
  const facts = [
    ['Date and time', businessDateTime(when) || businessDateOf(when)],
    ['Cashier / staff', sale?.staff_name],
    ['Payment method', sale?.payment_method],
    ['Payment status', a.status],
    ['Total', a.total == null ? '' : fmt(a.total)],
    ['Amount paid', fmt(a.paid ?? 0)],
    ['Outstanding', fmt(a.balance)],
  ].filter(([, v]) => v)

  return (
    <section aria-label={'Details of ' + label} data-testid='credit-transaction-record' style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '6px 12px', margin: 0 }}>
        {facts.map(([l, v]) => (
          <div key={l} style={{ minWidth: 0 }}>
            <dt style={{ fontSize: 11, fontWeight: 700, color: gray500 }}>{l}</dt>
            <dd style={{ margin: '1px 0 0', fontSize: 12.5, fontWeight: 700, overflowWrap: 'anywhere', color: l === 'Outstanding' ? (Number(a.balance) > 0 ? danger : success) : navy }}>{v}</dd>
          </div>
        ))}
      </dl>

      {/* Who collected the products: recorded with this transaction, never assumed for one recorded without. */}
      {recipient ? (
        <RecipientDetails recipient={recipient} accountName={account?.name}
          signature={{ loading: signatureQuery.isLoading, error: signatureQuery.isError, onRetry: () => signatureQuery.refetch() }} />
      ) : isSale && (
        <p style={{ fontSize: 12, color: gray500, margin: 0 }}>No recipient details were recorded with this sale.</p>
      )}

      <div>
        {/* Waits for a signature on record, so the printed record carries it. */}
        <GhostBtn onClick={openRecord} aria-label={'Print, save or share ' + label} disabled={signatureQuery.isLoading}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 12px', minHeight: 36 }}>
          <FileDown size={14} aria-hidden='true' /> Print, save or share
        </GhostBtn>
      </div>
      {printDoc && <DocumentPreview show document={printDoc} actions={documentActions} onClose={() => setPrintDoc(null)} />}
    </section>
  )
}
