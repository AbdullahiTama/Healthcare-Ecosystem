// Sending a "Request this product" form (Part E, item 15; docs/architecture/CareFind-Product-Requests.md) to
// POST /api/product-request. The server validates again, applies the rate limits and keeps the photo in a private
// bucket. A signed-in shopper's token is sent so the request is linked to their account; a guest sends none.
import { supabase } from '../../config/supabaseClient'
import { captureError } from '../../lib/sentry'
import { resizeImage } from '../../utils/imageResize'
import { PHOTO_MAX_BYTES, PHOTO_TYPES } from '../../lib/productRequest.js'

// Large phone photos are shrunk before sending: 1280 px on the long side is enough to recognise a pack or a label.
const PHOTO_MAX_SIDE = 1280
const PHOTO_QUALITY = 0.85

// -> { blob } | { error }. The photo is optional, so an error here is shown next to the field and never blocks sending
// without it.
export async function preparePhoto(file) {
  if (!file) return { error: 'Choose a photo.' }
  if (!PHOTO_TYPES[file.type]) return { error: 'Choose a JPEG, PNG or WebP photo.' }
  const blob = await resizeImage(file, PHOTO_MAX_SIDE, PHOTO_QUALITY)
  if (!blob || blob.size > PHOTO_MAX_BYTES) return { error: 'This photo is too large. Choose one under 3 MB.' }
  return { blob }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error || new Error('The photo could not be read.'))
    reader.readAsDataURL(blob)
  })
}

async function accessToken() {
  try {
    const { data } = await supabase.auth.getSession()
    return data?.session?.access_token || null
  } catch {
    return null // a guest, or a session that could not be read: the request is sent without an account
  }
}

// -> { ok: true, reference, photoSaved } | { ok: false, error, fields? }
export async function submitProductRequest(values, { photo = null, website = '' } = {}) {
  let photoPayload = null
  if (photo) {
    try {
      photoPayload = { data: await blobToDataUrl(photo) }
    } catch {
      return { ok: false, error: 'The photo could not be read.', fields: { photo: 'The photo could not be read. Choose it again, or remove it to send without one.' } }
    }
  }

  const token = await accessToken()
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`

  let response
  try {
    response = await fetch('/api/product-request', {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...values, photo: photoPayload, website }),
    })
  } catch (err) {
    captureError(err, { area: 'product-request', step: 'network' })
    return { ok: false, error: 'Your request could not be sent. Check your connection and try again.' }
  }

  const body = await response.json().catch(() => ({}))
  if (response.ok) return { ok: true, reference: body.reference, photoSaved: Boolean(body.photoSaved) }
  if (response.status >= 500) captureError(new Error(`product-request ${response.status}`), { area: 'product-request' })
  if (response.status === 413) {
    return { ok: false, error: 'The photo is too large to send.', fields: { photo: 'This photo is too large. Remove it or choose a smaller one.' } }
  }
  return {
    ok: false,
    error: body.error || 'Your request could not be sent. Please try again.',
    fields: body.fields && typeof body.fields === 'object' ? body.fields : undefined,
  }
}
