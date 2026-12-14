import { useEffect, useState } from 'react'
import { theme } from '../../styles/theme'
import { Modal, Loading, GhostBtn } from '../../components/ui'
import DocumentPreview from '../../components/documents/DocumentPreview'
import { prepareReceipt } from './receiptDocument'

const { danger } = theme

// A receipt or invoice shown in full, then Print (the thermal printer first), Save PDF or Share (Part D). Used
// wherever a receipt is opened: after a sale, the recent and held sales, a sale's details, the QR lookup.
//   receipt   the receipt shape (receiptPrint.js: saleToReceipt, heldSaleToInvoice, or the sale just made); null hides
//   actions   DocumentPreview's PDF and device actions (tests replace them); prepare: tests replace it too
export default function ReceiptPreview({ receipt, business, settings, onClose, actions, prepare = prepareReceipt }) {
  const [doc, setDoc] = useState(null)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    setDoc(null)
    setError(false)
    if (!receipt) return undefined
    let live = true
    prepare({ receipt, business: business || {}, settings: settings || {} })
      .then((d) => { if (live) setDoc(d) })
      .catch((e) => {
        console.error('Receipts: the receipt could not be prepared:', e?.message)
        if (live) setError(true)
      })
    return () => { live = false }
    // business and settings are read when the receipt is opened; a change while it is open does not rebuild it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt, attempt, prepare])

  if (!receipt) return null
  if (doc) return <DocumentPreview show prepared={doc} onClose={onClose} actions={actions} />
  const title = (receipt.kind === 'invoice' ? 'Invoice ' : 'Receipt ') + (receipt.id || '')
  return (
    <Modal show onClose={onClose} title={title}>
      {error ? (
        <div role='alert' style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 13, color: danger }}>
          The receipt could not be prepared.
          <GhostBtn onClick={() => setAttempt((n) => n + 1)}>Try again</GhostBtn>
        </div>
      ) : (
        <div role='status' aria-label='Preparing the receipt'><Loading /></div>
      )}
    </Modal>
  )
}
