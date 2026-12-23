// The affiliate's side of the CareHub Affiliate Terms and Conditions (carehub_20270417): the commission rate, the terms,
// the signature form, and the signed copies. The rate and terms shown are what the database offers this affiliate;
// signing sends back the fingerprint of exactly that, so nothing can be signed that was not on screen.
import { useMemo, useState } from 'react'
import { FileText, Percent, PenLine } from 'lucide-react'
import { Card, TealBtn, GhostBtn, Empty, Input } from '../../components/ui/index'
import DocumentPreview from '../../components/documents/DocumentPreview'
import SignaturePad from '../consultation/SignaturePad'
import { theme } from '../../styles/theme'
import { affiliateRepository } from './repositories'
import { formatRate, formatDate, readableError } from './services/affiliate'
import { agreementDocument, agreementNotice, formatSignedAt, isSigned, parseTerms, programmeRows, validateSignature } from './services/agreement'
import Banner from './Banner'

const { navy, gray600, gray500, tealDeep, fontDisplay } = theme
const h2 = { fontFamily: fontDisplay, fontSize: 19, color: navy, margin: 0 }

export function RateCard({ data, style }) {
  return (
    <Card style={{ padding: 20, marginBottom: 16, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 16, ...style }}>
      <Percent size={22} color={tealDeep} aria-hidden='true' />
      <div>
        <div style={{ fontSize: 13, fontWeight: 700, color: gray600 }}>Your commission rate</div>
        <div style={{ fontFamily: fontDisplay, fontSize: 34, fontWeight: 700, color: navy, lineHeight: 1.1 }}>{formatRate(data.rate_percent)}</div>
      </div>
      <p style={{ flex: '1 1 260px', margin: 0, fontSize: 13, lineHeight: 1.5, color: gray600 }}>
        {data.rate_is_override ? 'This is an individual rate CareHub set for you.' : 'This is the current CareHub programme rate.'}{' '}
        You earn it on every eligible, completed payment. If CareHub changes it, the new rate shows here and applies to later payments only.
      </p>
    </Card>
  )
}

export function Terms({ text }) {
  return parseTerms(text).map((b, i) => b.type === 'heading'
    ? <h3 key={i} style={{ fontSize: 15, color: navy, margin: '18px 0 4px' }}>{b.text}</h3>
    : <p key={i} style={{ margin: '0 0 10px', whiteSpace: 'pre-line' }}>{b.text}</p>)
}

// The terms in full, on the page rather than in a small scrolling box, so they are easy to read on a phone.
export function TermsReader({ offer, children }) {
  return (
    <Card style={{ padding: 'clamp(18px, 4vw, 28px)', marginBottom: 16 }}>
      <h2 style={h2}>{offer.title}</h2>
      <p style={{ fontSize: 12.5, color: gray500, margin: '4px 0 16px' }}>Version {offer.version}, published {formatDate(offer.published_at)}</p>
      <div style={{ fontSize: 14.5, lineHeight: 1.65, color: gray600, maxWidth: '68ch' }}><Terms text={offer.text} /></div>
      <h3 style={{ fontSize: 15, color: navy, margin: '20px 0 8px' }}>Programme details at a glance</h3>
      <dl style={{ margin: 0, fontSize: 13.5, maxWidth: '68ch' }}>
        {programmeRows(offer.rate_percent, offer.programme).map(([label, value]) => (
          <div key={label} style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 16px', padding: '8px 0', borderTop: `1px solid ${theme.gray200}` }}>
            <dt style={{ flex: '0 0 150px', color: gray500 }}>{label}</dt>
            <dd style={{ flex: '1 1 220px', margin: 0, color: navy, fontWeight: 600 }}>{value}</dd>
          </div>
        ))}
      </dl>
      {children}
    </Card>
  )
}

function SignatureForm({ data, onSigned, onStale }) {
  const { offer } = data.agreement
  const [fullName, setFullName] = useState(data.affiliate.full_name || '')
  const [type, setType] = useState('typed')
  const [typed, setTyped] = useState('')
  const [drawn, setDrawn] = useState('')
  const [errors, setErrors] = useState({})
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const signature = type === 'typed' ? typed : drawn

  const submit = async (e) => {
    e.preventDefault()
    if (busy) return
    const found = validateSignature({ fullName, signatureType: type, signature })
    setErrors(found); setFailure('')
    if (Object.keys(found).length) return
    setBusy(true)
    try {
      onSigned(await affiliateRepository.signAgreement({ fingerprint: offer.fingerprint, fullName, signatureType: type, signature }))
    } catch (err) {
      console.error('[affiliate] signing failed', err?.message)
      setFailure(readableError(err))
      onStale() // the rate or terms may have changed: show the current ones under the message
    }
    setBusy(false)
  }

  return (
    <form onSubmit={submit} noValidate aria-labelledby='aff-sign' style={{ marginTop: 24, paddingTop: 20, borderTop: `1px solid ${theme.gray200}`, display: 'grid', gap: 16, maxWidth: 520 }}>
      <h3 id='aff-sign' style={{ ...h2, fontSize: 17 }}>Sign the agreement</h3>
      <Input label='Full name' id='aff-sign-name' value={fullName} onChange={setFullName} required error={errors.fullName} maxLength={120} autoComplete='name' />
      <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
        <legend style={{ fontSize: 11, fontWeight: 700, color: gray600, marginBottom: 6 }}>How would you like to sign?</legend>
        <div style={{ display: 'flex', gap: 20 }}>
          {[['typed', 'Type it'], ['drawn', 'Draw it']].map(([value, label]) => (
            <label key={value} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minHeight: 44, fontSize: 14, cursor: 'pointer' }}>
              <input type='radio' name='aff-signature-type' value={value} checked={type === value} onChange={() => { setType(value); setErrors({}) }} /> {label}
            </label>
          ))}
        </div>
      </fieldset>
      {type === 'typed'
        ? <Input label='Electronic signature' id='aff-sign-typed' value={typed} onChange={setTyped} required error={errors.signature} maxLength={120} autoComplete='off' helperText='Type your full name again. It has the same effect as signing by hand.' />
        : (
          <div>
            <SignaturePad label='Electronic signature. Sign with a finger or the mouse.' value={drawn} onChange={setDrawn} clearLabel='Clear signature' />
            {errors.signature && <div role='alert' style={{ color: theme.danger, fontSize: 11, marginTop: 6 }}>{errors.signature}</div>}
          </div>
        )}
      <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55, color: gray600 }}>
        By choosing Accept and Sign, you confirm that you have read and understood these terms and agree to take part in the programme under them,
        at a commission rate of <strong style={{ color: navy }}>{formatRate(offer.rate_percent)}</strong>. We keep a copy with the date and time, and you can download yours.
      </p>
      {failure && <Banner tone='danger'>{failure}</Banner>}
      <div><TealBtn type='submit' disabled={busy}><PenLine size={15} aria-hidden='true' /> {busy ? 'Signing…' : 'Accept and Sign'}</TealBtn></div>
    </form>
  )
}

// Approved, not signed yet: the last step before the referral link and dashboard open.
export function AgreementOnboarding({ data, onSigned, onStale }) {
  return (
    <>
      <Banner tone='success'>Your application is approved. Read and sign the affiliate agreement to activate your referral link.</Banner>
      <RateCard data={data} />
      <TermsReader offer={data.agreement.offer}><SignatureForm data={data} onSigned={onSigned} onStale={onStale} /></TermsReader>
    </>
  )
}

export function AgreementNotice({ data, onReview }) {
  const kind = agreementNotice(data)
  if (!kind) return null
  const { offer, signed } = data.agreement
  const text = {
    must_sign_first: 'CareHub now has official affiliate terms. Please read and sign them. Your link keeps working in the meantime.',
    must_sign_update: `The affiliate terms were updated on ${formatDate(offer.published_at)}. Please read and sign them again. Your link keeps working in the meantime.`,
    rate_changed: `Your commission rate is now ${formatRate(data.rate_percent)}. It was ${formatRate(signed[0]?.rate_percent)} when you signed on ${formatDate(signed[0]?.accepted_at)}. The new rate applies to later payments; commissions already recorded do not change.`,
    terms_updated: `The affiliate terms were updated on ${formatDate(offer.published_at)}. You do not need to sign again.`,
  }[kind]
  return (
    <Banner tone={kind.startsWith('must_sign') ? 'warn' : 'info'}>
      {text}{kind !== 'must_sign_first' && kind !== 'rate_changed' && offer.change_summary ? ` What changed: ${offer.change_summary}` : ''}
      <div style={{ marginTop: 8 }}><GhostBtn onClick={onReview}>{kind.startsWith('must_sign') ? 'Review and sign' : 'View the agreement'}</GhostBtn></div>
    </Banner>
  )
}

// The Agreement tab: the current terms (with the signature form when they are not signed as they stand) and signed copies.
export function AgreementSection({ data, onSigned, onStale, onOpen }) {
  const { offer, signed } = data.agreement
  const canSign = data.affiliate.status === 'active' && !isSigned(data.agreement)
  return (
    <>
      <Card style={{ padding: 20, marginBottom: 16 }}>
        <h2 style={{ ...h2, marginBottom: 8 }}>Your signed agreements</h2>
        {signed.length === 0 ? <Empty title='Nothing signed yet' description='Your signed copy appears here, ready to download as a PDF.' /> : <SignedList signed={signed} onOpen={onOpen} />}
      </Card>
      <TermsReader offer={offer}>{canSign && <SignatureForm data={data} onSigned={onSigned} onStale={onStale} />}</TermsReader>
    </>
  )
}

export function SignedList({ signed, onOpen }) {
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {signed.map((g) => (
        <li key={g.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '10px 0', borderTop: `1px solid ${theme.gray200}`, fontSize: 13.5 }}>
          <span style={{ color: navy }}>
            <strong>Version {g.terms_version} at {formatRate(g.rate_percent)}</strong>
            <span style={{ display: 'block', color: gray600, fontSize: 12.5 }}>Signed by {g.signer_name}, {formatSignedAt(g.accepted_at)}</span>
          </span>
          <GhostBtn onClick={() => onOpen(g.id)} aria-label={`View or download the agreement signed ${formatDate(g.accepted_at)}`}><FileText size={14} aria-hidden='true' /> View or download</GhostBtn>
        </li>
      ))}
    </ul>
  )
}

// A signed agreement in full, with Save PDF, Share and Print.
export function AgreementPreview({ agreement, onClose }) {
  const model = useMemo(() => (agreement ? agreementDocument(agreement) : null), [agreement])
  return <DocumentPreview show={!!model} document={model} onClose={onClose} />
}
