// Facilities a signed-in patient saved (saved_facilities, carefind_20270413): private to that patient by RLS
// (user_id = auth.uid()). Listings are read back through the public view carefind_businesses, so a listing that was
// unlisted or deleted simply drops out. Before the migration is applied every call reports { unavailable: true }
// (or false for isSaved) instead of failing.
import { supabase } from '../../../config/supabaseClient'

const MISSING = ['42P01', 'PGRST205', 'PGRST202', '42883']
const isMissing = (e) => MISSING.includes(String(e?.code))
const LISTING_COLUMNS = 'id, name, business_type, city, state, phone, whatsapp, latitude, longitude'

export function createSavedFacilitiesRepository({ client = supabase } = {}) {
  return {
    async isSaved(userId, businessId) {
      if (!userId || !businessId) return false
      const { data, error } = await client.from('saved_facilities').select('id').eq('user_id', userId).eq('business_id', businessId).limit(1)
      if (error) { if (isMissing(error)) return false; throw error }
      return (data || []).length > 0
    },

    async save(userId, businessId) {
      const { error } = await client.from('saved_facilities').insert({ user_id: userId, business_id: businessId })
      // 23505: already saved (unique per patient and facility) is success.
      if (error && String(error.code) !== '23505') { if (isMissing(error)) return { unavailable: true }; throw error }
      return { unavailable: false }
    },

    async unsave(userId, businessId) {
      const { error } = await client.from('saved_facilities').delete().eq('user_id', userId).eq('business_id', businessId)
      if (error) { if (isMissing(error)) return { unavailable: true }; throw error }
      return { unavailable: false }
    },

    /** -> { unavailable: true } | { unavailable: false, facilities: [{ ...listing, saved_at }] }, newest first. */
    async list(userId) {
      const { data, error } = await client.from('saved_facilities').select('business_id, created_at')
        .eq('user_id', userId).not('business_id', 'is', null).order('created_at', { ascending: false }).limit(100)
      if (error) { if (isMissing(error)) return { unavailable: true }; throw error }
      const ids = (data || []).map((r) => r.business_id)
      if (!ids.length) return { unavailable: false, facilities: [] }
      const { data: listings, error: e2 } = await client.from('carefind_businesses').select(LISTING_COLUMNS).in('id', ids)
      if (e2) throw e2
      const byId = new Map((listings || []).map((b) => [b.id, b]))
      return {
        unavailable: false,
        facilities: data.filter((r) => byId.has(r.business_id)).map((r) => ({ ...byId.get(r.business_id), saved_at: r.created_at })),
      }
    },
  }
}

export const savedFacilitiesRepository = createSavedFacilitiesRepository()
