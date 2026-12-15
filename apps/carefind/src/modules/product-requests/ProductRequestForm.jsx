// "Request this product" (Part E, item 15): a shopper whose CareFind product search found nothing tells the CareFind
// team what they need. Name, a phone number or email, the product and optional details, area and photo. The photo never
// blocks sending: a photo that cannot be used is reported next to its field and can be removed. On a failure the form
// keeps everything typed so the shopper can try again. The same rules run on the server and in the database.
// Mount it only while it is open: each opening starts a fresh form with the latest search as the product name.
import { useEffect, useId, useRef, useState } from 'react'
import { CheckCircle2, ImagePlus, X } from 'lucide-react'
import { Button, Input, Modal, Textarea } from '../../components/ui'
import { theme } from '../../styles/theme'
import { LIMITS, validateProductRequest } from '../../lib/productRequest.js'
import { preparePhoto, submitProductRequest } from './productRequestService.js'

const FIELD_ORDER = ['productName', 'details', 'requesterName', 'phone', 'email', 'location', 'photo']

const HIDDEN = { position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }

function initialValues(searchQuery, user) {
  const meta = user?.user_metadata || {}
  return {
    productName: String(searchQuery || '').trim().slice(0, LIMITS.productName.max),
    details: '',
    requesterName: String(meta.full_name || meta.name || '').slice(0, LIMITS.requesterName.max),
    phone: String(meta.phone || user?.phone || ''),
    email: String(user?.email || ''),
    location: '',
  }
}

export default function ProductRequestForm({ show, onClose, searchQuery = '', user = null }) {
  const uid = useId()
  const ids = Object.fromEntries(FIELD_ORDER.map((f) => [f, `${uid}-${f}`]))
  const [values, setValues] = useState(() => initialValues(searchQuery, user))
  const [errors, setErrors] = useState({})
  const [photo, setPhoto] = useState(null) // { blob, url, name }
  const [photoBusy, setPhotoBusy] = useState(false)
  const [website, setWebsite] = useState('') // honeypot: people never see or fill it
  const [status, setStatus] = useState('idle') // idle | sending | sent
  const [failure, setFailure] = useState(null)
  const [result, setResult] = useState(null)
  const fileRef = useRef(null)

  // The preview URL belongs to this form; release it when the photo changes or the form closes.
  useEffect(() => () => { if (photo?.url) URL.revokeObjectURL(photo.url) }, [photo])

  // Typing in a field clears its message. The "phone or email" message sits on the phone field, so typing an email
  // clears it too; everything is checked again on Send.
  const set = (field) => (value) => {
    setValues((v) => ({ ...v, [field]: value }))
    setErrors((current) => {
      const cleared = field === 'email' ? [field, 'phone'] : [field]
      if (!cleared.some((f) => current[f])) return current
      const next = { ...current }
      cleared.forEach((f) => { delete next[f] })
      return next
    })
  }

  async function choosePhoto(event) {
    const file = event.target.files?.[0]
    event.target.value = '' // choosing the same file again still fires a change
    if (!file) return
    setPhotoBusy(true)
    const prepared = await preparePhoto(file)
    setPhotoBusy(false)
    if (prepared.error) {
      setErrors((e) => ({ ...e, photo: prepared.error }))
      return
    }
    setErrors(({ photo: _drop, ...rest }) => rest)
    setPhoto({ blob: prepared.blob, url: URL.createObjectURL(prepared.blob), name: file.name })
  }

  function removePhoto() {
    setPhoto(null)
    setErrors(({ photo: _drop, ...rest }) => rest)
    fileRef.current?.focus()
  }

  function focusFirst(fieldErrors) {
    const first = FIELD_ORDER.find((f) => fieldErrors[f])
    if (first) document.getElementById(first === 'photo' ? `${uid}-photo-input` : ids[first])?.focus()
  }

  async function submit(event) {
    event.preventDefault()
    if (status === 'sending') return
    const { errors: found, values: tidy } = validateProductRequest({ ...values, searchQuery })
    if (Object.keys(found).length) {
      // A photo problem stays on screen but never blocks: an unusable photo is never attached.
      setErrors((current) => ({ ...found, ...(current.photo ? { photo: current.photo } : {}) }))
      setFailure(null)
      focusFirst(found)
      return
    }
    setStatus('sending')
    setFailure(null)
    let sent = await submitProductRequest(tidy, { photo: photo?.blob || null, website })
    // The server refused only the photo: send the request without it rather than make the shopper start again.
    if (!sent.ok && photo && sent.fields && Object.keys(sent.fields).every((f) => f === 'photo')) {
      sent = await submitProductRequest(tidy, { photo: null, website })
      if (sent.ok) sent = { ...sent, photoSaved: false }
    }
    if (sent.ok) {
      setResult(sent)
      setStatus('sent')
      return
    }
    setStatus('idle')
    setFailure(sent.error)
    if (sent.fields) {
      setErrors(sent.fields)
      focusFirst(sent.fields)
    }
  }

  const sending = status === 'sending'

  if (status === 'sent') {
    return (
      <Modal show={show} onClose={onClose} title="Request sent" footer={<Button variant="primary" onClick={onClose} style={{ flex: 1 }}>Done</Button>}>
        <div role="status" style={{ textAlign: 'center', padding: '8px 0 4px' }}>
          <CheckCircle2 size={44} color={theme.success || theme.teal} aria-hidden="true" style={{ marginBottom: 10 }} />
          <p style={{ margin: '0 0 8px', fontSize: 15, fontWeight: 700, color: theme.navy }}>Thank you. The CareFind team has your request.</p>
          <p style={{ margin: '0 0 12px', fontSize: 13, color: theme.textMid, lineHeight: 1.6 }}>
            We will look for this product and contact you on the phone number or email you gave.
          </p>
          {result?.reference && (
            <p style={{ margin: 0, fontSize: 13, color: theme.textMid }}>
              Your reference: <strong style={{ color: theme.navy, letterSpacing: '0.04em' }}>{result.reference}</strong>
            </p>
          )}
          {photo && !result?.photoSaved && (
            <p style={{ margin: '12px 0 0', fontSize: 12.5, color: theme.textMid }}>
              Your photo could not be saved, but your request was sent without it.
            </p>
          )}
        </div>
      </Modal>
    )
  }

  return (
    <Modal
      show={show}
      onClose={onClose}
      preventClose={sending}
      title="Request this product"
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={sending} style={{ flex: 1 }}>Cancel</Button>
          <Button variant="primary" type="submit" form={`${uid}-form`} disabled={sending || photoBusy} style={{ flex: 1 }}>
            {sending ? 'Sending…' : 'Send request'}
          </Button>
        </>
      )}
    >
      <form id={`${uid}-form`} onSubmit={submit} noValidate aria-busy={sending} style={{ display: 'grid', gap: 12 }}>
        <p style={{ margin: 0, fontSize: 13, color: theme.textMid, lineHeight: 1.6 }}>
          Tell us what you are looking for. The CareFind team will search for it and contact you.
        </p>

        {failure && (
          <div role="alert" style={{ padding: '10px 12px', borderRadius: theme.radius?.sm || 8, background: theme.dangerLight || '#FEF2F2', color: theme.danger, fontSize: 13 }}>
            {failure}
          </div>
        )}

        <Input id={ids.productName} label="Product name" required value={values.productName} onChange={set('productName')} maxLength={LIMITS.productName.max} autoComplete="off" error={errors.productName} disabled={sending} />
        <Textarea id={ids.details} label="Details (optional)" value={values.details} onChange={set('details')} rows={3} maxLength={LIMITS.details.max} placeholder="Strength, pack size, brand or anything that helps" error={errors.details} disabled={sending} />
        <Input id={ids.requesterName} label="Your name" required value={values.requesterName} onChange={set('requesterName')} maxLength={LIMITS.requesterName.max} autoComplete="name" error={errors.requesterName} disabled={sending} />
        <Input id={ids.phone} label="Phone number" type="tel" value={values.phone} onChange={set('phone')} inputMode="tel" autoComplete="tel" placeholder="08031234567" error={errors.phone} helperText={errors.phone ? undefined : 'A phone number or an email address is needed so we can reach you.'} disabled={sending} />
        <Input id={ids.email} label="Email (optional if you gave a phone number)" type="email" value={values.email} onChange={set('email')} maxLength={LIMITS.email.max} autoComplete="email" error={errors.email} disabled={sending} />
        <Input id={ids.location} label="Your area (optional)" value={values.location} onChange={set('location')} maxLength={LIMITS.location.max} autoComplete="address-level2" placeholder="For example Ikeja, Lagos" error={errors.location} disabled={sending} />

        <div>
          <span id={`${uid}-photo-label`} style={{ display: 'block', fontSize: 13, fontWeight: 600, color: theme.navy, marginBottom: 6 }}>Photo (optional)</span>
          <input
            ref={fileRef}
            id={`${uid}-photo-input`}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={choosePhoto}
            disabled={sending || photoBusy}
            aria-labelledby={`${uid}-photo-label`}
            aria-describedby={errors.photo ? `${ids.photo}-error` : `${ids.photo}-help`}
            aria-invalid={Boolean(errors.photo)}
            style={HIDDEN}
          />
          {photo ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <img src={photo.url} alt="The photo you chose" style={{ width: 72, height: 72, objectFit: 'cover', borderRadius: 8, border: `1px solid ${theme.border}` }} />
              <Button variant="ghost" leftIcon={<X size={15} />} onClick={removePhoto} disabled={sending}>Remove photo</Button>
            </div>
          ) : (
            <Button variant="outline" leftIcon={<ImagePlus size={16} />} onClick={() => fileRef.current?.click()} disabled={sending || photoBusy}>
              {photoBusy ? 'Preparing photo…' : 'Add a photo'}
            </Button>
          )}
          {errors.photo
            ? <p id={`${ids.photo}-error`} role="alert" style={{ margin: '6px 0 0', fontSize: 12.5, color: theme.danger }}>{errors.photo} You can also send the request without a photo.</p>
            : <p id={`${ids.photo}-help`} style={{ margin: '6px 0 0', fontSize: 12, color: theme.textLight }}>A picture of the pack or label helps. JPEG, PNG or WebP.</p>}
        </div>

        <div style={HIDDEN} aria-hidden="true">
          <label htmlFor={`${uid}-website`}>Website</label>
          <input id={`${uid}-website`} name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
        </div>
      </form>
    </Modal>
  )
}

// The invitation shown on the Products tab: in the empty state, and after the last result (compact).
export function ProductRequestPrompt({ onRequest, compact = false }) {
  if (compact) {
    return (
      <div style={{ textAlign: 'center', padding: '16px 0 4px', fontSize: 13, color: theme.textMid }}>
        Can&apos;t find this product?{' '}
        <button type="button" onClick={onRequest} style={{ background: 'none', border: 'none', padding: '10px 4px', minHeight: 44, color: theme.tealDeep || theme.teal, fontWeight: 700, fontSize: 13, cursor: 'pointer', textDecoration: 'underline' }}>
          Request it
        </button>
      </div>
    )
  }
  return (
    <div style={{ margin: '0 auto', maxWidth: 420, textAlign: 'center', padding: '16px', border: `1px solid ${theme.border}`, borderRadius: 12, background: 'white' }}>
      <p style={{ margin: '0 0 4px', fontSize: 14, fontWeight: 700, color: theme.navy }}>Can&apos;t find this product?</p>
      <p style={{ margin: '0 0 12px', fontSize: 12.5, color: theme.textMid, lineHeight: 1.5 }}>Tell us what you need and the CareFind team will look for it.</p>
      <Button variant="primary" onClick={onRequest}>Request this product</Button>
    </div>
  )
}
