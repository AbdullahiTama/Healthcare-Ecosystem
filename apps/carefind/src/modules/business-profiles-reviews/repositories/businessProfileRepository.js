import { supabase } from '../../../config/supabaseClient'

const PROFILE_COLUMNS = 'id, name, address, city, state, business_type, whatsapp, phone, website, hours, maps_link, cover_url, logo_url, description, booking_enabled, booking_type, booking_slots, status, visible_on_carefind, latitude, longitude, lat, lng, online_consultation_fee, physical_consultation_fee'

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

    async getBusinessServices(businessId) {
      const { data, error } = await client
        .from('business_services')
        .select('id, name, price_kobo, duration_minutes, is_active')
        .eq('business_id', businessId)
        .eq('is_active', true)
      if (error) throw error
      return (data || []).filter((s) => s.is_active !== false)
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
