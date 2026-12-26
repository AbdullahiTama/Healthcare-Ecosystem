import { sbFetch, sbUpload } from '../../../services/supabase'
import { fetchWithSession } from '../../../lib/sessionFetch'

// ── Business website repository (carehub_20270335) ────────────────────────────
// Reads go through RLS (business members see their own website and history; enquiries only with
// canManageWebsite). Every write is an RPC that checks website_can_manage on the server: the
// business_websites row cannot be written directly, so hiding a button is never the only gate.
// `request` and `upload` are injected so the module tests run without a network.

export const ASSET_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']
export const ASSET_MAX_BYTES = 5 * 1024 * 1024

function isMissingRelation(e, name) {
  const msg = String(e?.message || '')
  return msg.includes(name) && /does not exist|could not find|PGRST20[025]|42P01|42883/i.test(msg)
}

// An RPC returning jsonb comes back as the object itself; a set-returning one as rows.
const single = (r) => (Array.isArray(r) ? r[0] ?? null : r ?? null)

const rpc = (request, name, body) => request(`rpc/${name}`, { method: 'POST', body: JSON.stringify(body) })

export function createWebsiteRepository({ request = sbFetch, upload = sbUpload } = {}) {
  async function getTemplates() {
    try {
      return await request('website_templates?is_active=eq.true&select=key,label,description,business_types,sections&order=sort.asc')
    } catch (e) {
      if (isMissingRelation(e, 'website_templates')) return []
      throw e
    }
  }

  // The business's website, or null when it has none yet. `unavailable` means the migration is not applied.
  async function getWebsite(businessId) {
    if (!businessId) throw new Error('Missing business')
    try {
      const rows = await request(`business_websites?business_id=eq.${businessId}&select=*`)
      return rows?.[0] || null
    } catch (e) {
      if (isMissingRelation(e, 'business_websites')) return { unavailable: true }
      throw e
    }
  }

  async function getHistory(websiteId, limit = 30) {
    if (!websiteId) return []
    try {
      return await request(`business_website_events?website_id=eq.${websiteId}&select=id,action,revision,detail,actor_email,created_at&order=created_at.desc&limit=${limit}`)
    } catch (e) {
      if (isMissingRelation(e, 'business_website_events')) return []
      throw e
    }
  }

  async function saveDraft({ businessId, template, slug, content, baseRevision = null }) {
    if (!businessId) throw new Error('Missing business')
    return single(await rpc(request, 'save_website_draft', {
      p_business_id: businessId, p_template: template, p_slug: slug, p_draft: content, p_base_revision: baseRevision,
    }))
  }

  async function publish(businessId, revision) {
    if (!Number.isInteger(revision)) throw new Error('Save the website before publishing')
    return single(await rpc(request, 'publish_website', { p_business_id: businessId, p_revision: revision }))
  }

  async function unpublish(businessId, reason = null) {
    return single(await rpc(request, 'unpublish_website', { p_business_id: businessId, p_reason: reason || null }))
  }

  async function requestDomain(businessId, domain) {
    return single(await rpc(request, 'request_website_domain', { p_business_id: businessId, p_domain: domain || '' }))
  }

  async function listEnquiries(businessId, { status = '', limit = 100 } = {}) {
    const filter = status ? `&status=eq.${encodeURIComponent(status)}` : ''
    try {
      return await request(`website_enquiries?business_id=eq.${businessId}${filter}&select=*&order=created_at.desc&limit=${limit}`)
    } catch (e) {
      if (isMissingRelation(e, 'website_enquiries')) return []
      throw e
    }
  }

  async function updateEnquiry(id, status, note = null) {
    await rpc(request, 'update_website_enquiry', { p_id: id, p_status: status, p_note: note || null })
  }

  // The listings on the website, with their images, for the editor's preview: Active and published on the website
  // channel (product_publications, the one publication record; the inner embed keeps only listings with that row).
  // The products themselves come from the catalogue already loaded by the dashboard, so nothing here duplicates the
  // product record. The public site decides again on the server (website_catalogue_rows).
  async function getPublishedListings(businessId) {
    try {
      const listings = await request(
        `ecommerce_products?business_id=eq.${businessId}&status=eq.Active`
        + '&select=id,product_id,status,description,category,ecommerce_price_kobo,prescription_required,is_restricted,warnings,active_at,created_at,'
        + 'product_publications!inner(channel,is_published,published_at)'
        + '&product_publications.channel=eq.website&product_publications.is_published=eq.true',
      )
      const ids = (listings || []).map((l) => l.id)
      const images = ids.length
        ? await request(`ecommerce_product_images?ecommerce_product_id=in.(${ids.join(',')})&select=ecommerce_product_id,url,position&order=position.asc`)
        : []
      return { listings: listings || [], images: images || [] }
    } catch (e) {
      if (isMissingRelation(e, 'product_publications') || isMissingRelation(e, 'ecommerce_products')) return { listings: [], images: [] }
      throw e
    }
  }

  async function uploadAsset(businessId, file, kind = 'image') {
    if (!file) throw new Error('Choose an image')
    if (!ASSET_TYPES.includes(file.type)) throw new Error('Use a JPEG, PNG, WebP or GIF image')
    if (file.size > ASSET_MAX_BYTES) throw new Error('Images must be 5 MB or smaller')
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[file.type]
    const safeKind = String(kind).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24) || 'image'
    // The storage policy only lets a website manager write under their own business id folder.
    const path = `${businessId}/${safeKind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
    return upload('website-assets', path, file, file.type, 'Image upload failed')
  }

  return { getTemplates, getWebsite, getHistory, saveDraft, publish, unpublish, requestDomain, listEnquiries, updateEnquiry, getPublishedListings, uploadAsset }
}

// ── Custom domains (carehub_20270416, api/_handlers/website-domain.js) ─────────────────────────────────────────────
// Through the CareHub API, never PostgREST: attaching a domain needs the hosting provider's token, which only the server
// holds. The server checks the user's right to manage the website as the user, then records the provider's answer.
// -> the server's view: { configured, state, domain: { name, status, check, checked_at, verified_at, attached } | null }
// Throws an Error carrying the server's readable message (and .status, .body).
export function createDomainClient({ sessionFetch = fetchWithSession } = {}) {
  async function call(action, businessId, domain) {
    let res
    try {
      res = await sessionFetch('/api/website-domain', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, business_id: businessId, ...(domain !== undefined ? { domain } : {}) }),
      })
    } catch (e) {
      throw Object.assign(new Error(e?.message || 'Network error. Check your connection and try again.'), { status: 0 })
    }
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw Object.assign(new Error(body?.error || 'Something went wrong. Please try again.'), { status: res.status, body })
    return body
  }
  return {
    status: (businessId) => call('status', businessId),
    connect: (businessId, domain) => call('connect', businessId, domain),
    check: (businessId) => call('check', businessId),
    disconnect: (businessId) => call('disconnect', businessId),
  }
}
