import { supabase } from '../../../config/supabaseClient'

const PROFILE_COLUMNS = 'id, name, address, city, state, business_type, whatsapp, phone, website, hours, maps_link, cover_url, logo_url, description, booking_enabled, booking_type, booking_slots, status, visible_on_carefind, latitude, longitude, lat, lng, online_consultation_fee, physical_consultation_fee, show_prices'
// carefind_20270413 not applied yet: the view, table or column does not exist.
const MISSING = ['PGRST202', 'PGRST205', '42P01', '42883', '42703', 'PGRST204']
const isMissing = (error) => MISSING.includes(String(error?.code))
const SERVICE_COLUMNS = 'id, name, description, duration_minutes, service_slug, availability_status, availability_confirmed_at, price_type, price_kobo, price_min_kobo, price_max_kobo, price_conditions, price_includes_all_components, price_updated_at'

export function createBusinessProfileRepository({ client = supabase } = {}) {
  return {
    // A facility profile is read from the public listing (carefind_businesses, CODE_AUDIT A154). If it is not listed,
    // the table is asked with the same public columns: row policies then return it only to its own people (an owner
    // previewing a hidden or suspended profile), and nothing to anyone else.
    async getBusinessById(id) {
      const read = (source) => client.from(source).select(PROFILE_COLUMNS).eq('id', id).maybeSingle()
      const listed = await read('carefind_businesses')
      if (listed.error) throw listed.error
      if (listed.data) return listed.data
      const own = await read('businesses')
      if (own.error) throw own.error
      return own.data
    },

    async getBusinessProducts(businessId) {
      const { data, error } = await client
        .from('carefind_products')
        .select('id, name, generic_name, price, show_price, rx_restricted, stock, reorder_level, stock_checked_at, emoji, image_url, price_unit, sale_type, min_purchase, list_on_carefind, latitude, longitude, businesses:carefind_businesses(show_prices, latitude, longitude, lat, lng)')
        .eq('business_id', businessId)
      if (error) throw error
      return data || []
    },

    // The services the booking dialog offers, with the stored price it books at (the server checks it again). Not for
    // display: it ignores the business's "show prices" choice, as booking always has.
    async getBookableServices(businessId) {
      const { data, error } = await client
        .from('business_services')
        .select('id, name, price_kobo, duration_minutes, is_active')
        .eq('business_id', businessId)
        .eq('is_active', true)
      if (error) throw error
      return (data || []).filter((s) => s.is_active !== false)
    },

    // Services with the provider's availability statement and the price in its own shape (carefind_facility_services:
    // public listings only, prices hidden when the business hides them). Before that view exists, the table is read and
    // each service gets the honest defaults: availability not confirmed, and a price only where one is stored and the
    // business shows prices (`showPrices`); otherwise "contact the provider". A missing price is never "free".
    async getBusinessServices(businessId, { showPrices = true } = {}) {
      const view = await client.from('carefind_facility_services').select(SERVICE_COLUMNS).eq('business_id', businessId).order('name')
      if (!view.error) return view.data || []
      if (!isMissing(view.error)) throw view.error
      const { data, error } = await client
        .from('business_services')
        .select('id, name, price_kobo, duration_minutes, is_active')
        .eq('business_id', businessId)
        .eq('is_active', true)
      if (error) throw error
      return (data || []).filter((s) => s.is_active !== false).map((s) => ({
        ...s,
        price_kobo: showPrices ? s.price_kobo : null,
        price_type: showPrices && s.price_kobo != null ? 'fixed' : 'contact_provider',
        availability_status: 'awaiting_confirmation',
      }))
    },

    // What has been checked, insurance listings and accessibility, each from its own record. null for a part whose
    // table is not there yet (the page then leaves that part out rather than saying "none").
    async getFacilityRecords(businessId) {
      const [verifications, insurance, access] = await Promise.all([
        client.from('carefind_facility_verifications').select('kind, source, verified_at, expires_at, status').eq('business_id', businessId),
        client.from('facility_insurance_listings').select('id, plan_name, listing_status, source, verified_at, insurance_schemes(name, website)')
          .eq('business_id', businessId).neq('listing_status', 'listing_ended'),
        client.from('facility_accessibility_features').select('feature, status, confirmed_at').eq('business_id', businessId),
      ])
      const pick = (r) => {
        if (!r.error) return r.data || []
        if (isMissing(r.error)) return null
        throw r.error
      }
      const checks = pick(verifications)
      return {
        verifications: checks && checks.map((v) => ({ ...v, expired: v.status === 'expired' })),
        insurance: pick(insurance),
        accessibility: pick(access),
      }
    },

    async getBusinessReviews(businessId) {
      const { data, error } = await client
        .from('reviews')
        .select('id, rating, comment, created_at, user_id')
        .eq('business_id', businessId)
        .order('created_at', { ascending: false })
      if (error) throw error
      return data || []
    },

    async getReviewerProfiles(userIds) {
      if (!userIds.length) return {}
      const { data, error } = await client
        .from('profiles')
        .select('id, full_name, display_name, is_verified, specialty, verification_label')
        .in('id', userIds)
      if (error) throw error
      const map = {}
      ;(data || []).forEach((pr) => { map[pr.id] = pr })
      return map
    },

    async createReview(businessId, userId, rating, comment) {
      const { error } = await client
        .from('reviews')
        .insert({ business_id: businessId, user_id: userId, rating, comment })
      if (error) throw error
    },

    // Open 'HH:MM' times of a service on a day (carefind_service_open_times, CODE_AUDIT A119): visitors cannot read
    // service_availability itself. Returned as slot rows so the booking form treats them like its other slots.
    async getServiceAvailability(businessId, serviceId, date) {
      const { data, error } = await client.rpc('carefind_service_open_times', {
        p_business_id: businessId,
        p_service_id: serviceId,
        p_date: date,
      })
      if (error) throw error
      return (Array.isArray(data) ? data : []).map((time) => ({ time, status: 'available', is_booked: false }))
    },
  }
}

export const businessProfileRepository = createBusinessProfileRepository()
