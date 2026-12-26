// Public reads and enquiries for business websites (carehub_20270335 / _20270336). Every function here is a SECURITY
// DEFINER RPC that serves only PUBLISHED sites and only products that are Active and published on the website channel
// (product_publications), without cost, supplier or exact stock; nothing is read from the tables directly, so the site
// can be served to signed-out visitors.
import { applyCatalogueQuery, catalogueRpcArgs, CATALOGUE_PAGE_SIZE } from '@care-ecosystem/shared-website'
import { supabase } from '../../config/supabaseClient'

// PostgREST's "no such function": the database has not had carehub_20270414 applied yet.
const missingFunction = (e) => e?.code === 'PGRST202' || e?.code === '42883'

export function createSiteRepository(client = supabase) {
  async function rpc(name, args) {
    const { data, error } = await client.rpc(name, args)
    if (error) throw error
    return data
  }
  return {
    getSite: (slug) => rpc('website_public_site', { p_slug: slug }),
    resolveHost: (host) => rpc('website_resolve_host', { p_host: host }),
    getCatalogue: (slug, { search = '', category = '', limit = 24, offset = 0 } = {}) =>
      rpc('website_public_catalogue', { p_slug: slug, p_search: search || null, p_category: category || null, p_limit: limit, p_offset: offset }),
    // The shop: filters, sort, page and count on the server (carehub_20270414). Until that migration is applied the
    // older catalogue read is used and the same rules run here over at most its 200 rows (logged once per call).
    queryCatalogue: async (slug, query = {}, pageSize = CATALOGUE_PAGE_SIZE) => {
      try {
        return await rpc('website_public_catalogue_query', catalogueRpcArgs(slug, query, pageSize))
      } catch (e) {
        if (!missingFunction(e)) throw e
        console.warn('[website] website_public_catalogue_query is not available; filtering the first 200 products in the browser')
        const all = await rpc('website_public_catalogue', { p_slug: slug, p_search: null, p_category: null, p_limit: 200, p_offset: 0 })
        return all ? applyCatalogueQuery(all.items || [], { page: 1, sort: 'featured', ...query }, pageSize) : null
      }
    },
    getProduct: (slug, listingId) => rpc('website_public_product', { p_slug: slug, p_listing_id: listingId }),
    getReviews: (slug, limit = 6) => rpc('website_public_reviews', { p_slug: slug, p_limit: limit }),
    checkCart: async (slug, listingIds) => (await rpc('website_cart_check', { p_slug: slug, p_listing_ids: listingIds })) || [],
    sendEnquiry: (slug, f) => rpc('submit_website_enquiry', {
      p_slug: slug, p_kind: f.kind, p_name: f.name, p_email: f.email || null, p_phone: f.phone || null, p_subject: f.subject || null,
      p_message: f.message, p_preferred_date: f.preferredDate || null, p_preferred_time: f.preferredTime || null,
    }),
  }
}

export const siteRepository = createSiteRepository()

// The database's refusals, in words a visitor can act on.
export function siteErrorMessage(err) {
  const msg = String(err?.message || '')
  if (err?.code === '54000' || /Too many requests/i.test(msg)) return 'Too many requests. Please try again later or call the business.'
  if (/not available/i.test(msg)) return 'This website is not available right now.'
  return msg || 'Something went wrong. Please try again.'
}
