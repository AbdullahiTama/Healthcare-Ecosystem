// Public reads and enquiries for business websites (carehub_20270335 / _20270336). Every function here is a SECURITY
// DEFINER RPC that serves only PUBLISHED sites and only products that are Active and published on the website channel
// (product_publications), without cost, supplier or exact stock; nothing is read from the tables directly, so the site
// can be served to signed-out visitors.
import { supabase } from '../../config/supabaseClient'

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
