import { UserCheck } from 'lucide-react'
import { GhostBtn } from '../../components/ui'
import { theme } from '../../styles/theme'
import { recipientRows } from './recipientDetails'

const { navy, gray600, gray500, border, danger, tealDeep, tealMist } = theme

// Who collected a sale's products, as recorded with that sale (recipientDetails.js): the fields entered, the drawn
// signature, and a reminder that the customer stays the account holder. Shown in a credit transaction's record and in
// a sale's details. Presentational: the caller reads the signature (useRecipientSignature) and says how that went.
//   recipient     { name, note, signature, signed } (recipientFromSale / withSignature); nothing is drawn for null
//   accountName   the customer the sale is on
//   signature     { loading, error, onRetry } while or after the signature image is read
export default function RecipientDetails({ recipient, accountName, signature = {} }) {
  if (!recipient) return null
  const waiting = recipient.signed && !recipient.signature
  return (
    <div data-testid='recipient-details' style={{ padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, color: tealDeep, marginBottom: 6 }}>
        <UserCheck size={14} aria-hidden='true' /> Recipient
      </div>
      <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {recipientRows(waiting && (signature.loading || signature.error) ? { ...recipient, signed: false } : recipient).map(([l, v]) => (
          <div key={l} style={{ display: 'flex', gap: 8, fontSize: 12.5, minWidth: 0 }}>
            <dt style={{ color: gray500, fontWeight: 700, flexShrink: 0 }}>{l}</dt>
            <dd style={{ margin: 0, color: navy, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{v}</dd>
          </div>
        ))}
      </dl>
      {recipient.signature ? (
        <figure style={{ margin: '8px 0 0' }}>
          <img src={recipient.signature} alt={'Signature of ' + (recipient.name || 'the recipient')}
            style={{ display: 'block', maxWidth: '100%', width: 260, height: 'auto', maxHeight: 110, objectFit: 'contain', objectPosition: 'left', background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.sm }} />
          <figcaption style={{ fontSize: 11, color: gray500, marginTop: 2 }}>Recipient&apos;s signature</figcaption>
        </figure>
      ) : waiting && signature.loading ? (
        <div role='status' style={{ fontSize: 12, color: gray500, marginTop: 6 }}>Loading the signature…</div>
      ) : waiting && signature.error ? (
        <div role='alert' style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, color: danger, marginTop: 6 }}>
          The signature on record could not be loaded.
          {signature.onRetry && <GhostBtn onClick={signature.onRetry} style={{ padding: '4px 10px', minHeight: 30 }}>Try again</GhostBtn>}
        </div>
      ) : null}
      <p style={{ fontSize: 11.5, color: gray600, margin: '6px 0 0', padding: '5px 8px', borderRadius: theme.radius.sm, background: tealMist }}>
        {(accountName || 'The customer') + ' is the account holder: this transaction and its balance are on their account.'}
      </p>
    </div>
  )
}
