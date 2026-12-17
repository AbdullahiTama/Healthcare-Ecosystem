import { useEffect, useState } from 'react'
import { theme } from '../../styles/theme'
import { Modal, Loading, GhostBtn } from '../../components/ui'
import DocumentPreview from '../../components/documents/DocumentPreview'
import { prepareReceipt } from './receiptDocument'
import { saleRepository } from './repositories'
import { withSignature } from './recipientDetails'

const { danger } = theme
// Read when needed, so a page whose tests replace the repository still renders.
const readSignature = (businessId, saleId) => saleRepository.getRecipientSignature(businessId, saleId)

// A receipt or invoice shown in full, then Print (the thermal printer first), Save PDF or Share (Part D). Used
// wherever a receipt is opened: after a sale, the recent and held sales, a sale's details, the QR lookup.
//   receipt   the receipt shape (receiptPrint.js: saleToReceipt, heldSaleToInvoice, or the sale just made); null hides
//   actions   DocumentPreview's PDF and device actions (tests replace them); prepare and loadSignature: tests replace
//             them too
// A past sale's recipient signature is not on its row (carehub_20270408): when the receipt says one is on record, it is
// read here first, so every receipt opened again (Recent, a sale's details, the QR lookup) prints it. If it cannot be
// read, the receipt is still shown and says the signature is on record.
export default function ReceiptPreview({ receipt, business, settings, onClose, actions, prepare = prepareReceipt, loadSignature = readSignature }) {
  const [doc, setDoc] = useState(null)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    setDoc(null)
    setError(false)
    if (!receipt) return undefined
    let live = true
    const needsSignature = receipt.recipient?.signed === true && !receipt.recipient.signature && receipt.saleId && business?.id
    const ready = needsSignature
      ? Promise.resolve().then(() => loadSignature(business.id, receipt.saleId))
        .then((signature) => ({ ...receipt, recipient: withSignature(receipt.recipient, signature) }))
        .catch((e) => {
          console.error('Receipts: the recipient signature could not be read:', e?.message)
          return receipt
        })
      : Promise.resolve(receipt)
    ready
      .then((r) => prepare({ receipt: r, business: business || {}, settings: settings || {} }))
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
