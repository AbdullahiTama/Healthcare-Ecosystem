// POST /api/product-request: a shopper asks CareFind to find a product it does not list (Part E, item 15;
// docs/architecture/CareFind-Product-Requests.md, E-b).
//
// Guests may submit (the requirement asks for name and contact details); a signed-in caller is recorded from the
// verified session, never from the body. The service role is the only way in: guests cannot write to the table or the
// photo bucket. Order matters: the request (and its rate limits, held in the database) comes first, so a refused
// caller never writes to storage; a photo that cannot be stored does not lose the request.
//
// Body: { productName, details?, searchQuery?, requesterName, phone?, email?, location?, photo?: { data: base64 }, website? }
//   website is a honeypot: people never fill it (it is hidden); a value means an automated sender, answered as if sent.
// Answer: 201 { id, reference, photoSaved }; 400 { error, fields }; 429 { error }; 500 { error }.
import { createClient } from '@supabase/supabase-js'
import { createHmac } from 'node:crypto'
import { verifyUser } from '../_lib/verifyUser.js'
import { validateProductRequest, sniffImageType, referenceFor, PHOTO_MAX_BYTES, PHOTO_TYPES } from '../../src/lib/productRequest.js'

const BUCKET = 'product-request-photos'

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

// A keyed hash of the caller's network address, only to count requests; the address itself is never stored.
function networkHash(req) {
  const h = req.headers || {}
  const ip = String(h['x-vercel-forwarded-for'] || h['x-real-ip'] || h['x-forwarded-for'] || '').split(',')[0].trim()
  if (!ip) return null
  const key = `carefind.product-requests:${process.env.SUPABASE_SERVICE_ROLE_KEY || ''}`
  return createHmac('sha256', key).update(ip).digest('hex')
}

// The photo as bytes and its type, or an error sentence. null when none was sent.
function decodePhoto(photo) {
  if (photo == null) return { none: true }
  const data = typeof photo === 'object' ? photo.data : null
  if (typeof data !== 'string' || !data) return { error: 'The photo could not be read. Choose it again, or send the request without it.' }
  const base64 = data.replace(/^data:[^;,]+;base64,/, '')
  // Decoded size from the base64 length, checked before decoding anything large.
  if (Math.floor((base64.length * 3) / 4) > PHOTO_MAX_BYTES + 3) return { error: 'The photo is too large. Choose one under 3 MB.' }
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length > PHOTO_MAX_BYTES) return { error: 'The photo is too large. Choose one under 3 MB.' }
  const type = sniffImageType(bytes)
  if (!type) return { error: 'The photo must be a JPEG, PNG or WebP image.' }
  return { bytes, type }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}

  const { errors, values } = validateProductRequest(body)
  const photo = decodePhoto(body.photo)
  if (photo.error) errors.photo = photo.error
  if (Object.keys(errors).length) {
    return res.status(400).json({ error: 'Some details need attention.', fields: errors })
  }

  // Honeypot: answer as if accepted, store nothing.
  if (typeof body.website === 'string' && body.website.trim()) {
    return res.status(201).json({ id: null, reference: 'PR-RECEIVED', photoSaved: false })
  }

  const user = await verifyUser(supabase, req).catch(() => null)

  const { data: id, error } = await supabase.rpc('submit_product_request', {
    p_product_name: values.productName,
    p_details: values.details,
    p_search_query: values.searchQuery,
    p_requester_name: values.requesterName,
    p_phone: values.phone,
    p_email: values.email,
    p_location: values.location,
    p_ip_hash: networkHash(req),
    p_user_id: user?.id || null,
  })
  if (error) {
    // The function's own sentences (rate limits, invalid input) are written for people; anything else is not shown.
    if (error.code === 'P0001') return res.status(429).json({ error: error.message })
    if (error.code === '22023') return res.status(400).json({ error: error.message })
    console.error('[product-request] submit failed:', error.code || '', error.message)
    return res.status(500).json({ error: 'Your request could not be sent. Please try again.' })
  }

  let photoSaved = false
  if (photo.bytes) {
    const path = `${id}/photo.${PHOTO_TYPES[photo.type]}`
    const { error: uploadError } = await supabase.storage.from(BUCKET).upload(path, photo.bytes, { contentType: photo.type, upsert: false })
    if (uploadError) {
      console.error('[product-request] photo upload failed:', uploadError.message)
    } else {
      const { error: linkError } = await supabase.from('product_requests').update({ photo_path: path }).eq('id', id).is('photo_path', null)
      if (linkError) {
        console.error('[product-request] photo link failed:', linkError.message)
        await supabase.storage.from(BUCKET).remove([path]).catch(() => {})
      } else {
        photoSaved = true
      }
    }
  }

  return res.status(201).json({ id, reference: referenceFor(id), photoSaved })
}
