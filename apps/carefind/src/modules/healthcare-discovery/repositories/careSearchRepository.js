// Care search: services, their availability and price, insurance listings, accessibility and official registry
// records, ranked on the server by search_care_facilities (carefind_20270413; docs/carefind/HEALTHCARE_DISCOVERY_DATA_MODEL.md).
//
// Until that migration is applied the function and the catalogue do not exist. Then the result says so
// ({ unavailable: true }) and the screen explains it; nothing is approximated from other tables, because a facility
// type is not evidence that a service is offered.
import { supabase } from '../../../config/supabaseClient'

export const CARE_PAGE_SIZE = 20
const MISSING = ['PGRST202', '42883', '42P01', 'PGRST205']
export const isMissing = (error) => MISSING.includes(String(error?.code))

const clean = (v, max = 80) => String(v ?? '').replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max)

export function createCareSearchRepository({ client = supabase } = {}) {
  return {
    /**
     * @returns {Promise<{ unavailable: true } | { unavailable: false, rows: object[], total: number }>}
     */
    async search({ service = '', q = '', place = '', coords = null, confirmedOnly = false, bookableOnly = false,
      accessibility = [], scheme = '', includeRegistry = true, limit = CARE_PAGE_SIZE, offset = 0 } = {}) {
      const located = coords && Number.isFinite(Number(coords.lat)) && Number.isFinite(Number(coords.lng))
      const { data, error } = await client.rpc('search_care_facilities', {
        p_query: clean(q) || null,
        p_service_slugs: service ? [service] : null,
        p_state: clean(place) || null,
        p_lat: located ? Math.round(Number(coords.lat) * 1000) / 1000 : null,
        p_lng: located ? Math.round(Number(coords.lng) * 1000) / 1000 : null,
        p_confirmed_only: !!confirmedOnly,
        p_bookable_only: !!bookableOnly,
        p_accessibility: accessibility.length ? accessibility : null,
        p_scheme_slug: scheme || null,
        p_include_registry: !!includeRegistry,
        p_limit: limit,
        p_offset: offset,
      })
      if (error && isMissing(error)) {
        console.warn('[care-search] search_care_facilities is not installed yet (carefind_20270413)')
        return { unavailable: true }
      }
      if (error) throw error
      const rows = data || []
      return { unavailable: false, rows, total: rows.length ? Number(rows[0].total_count) || rows.length : 0 }
    },

    // The service catalogue, or null when it cannot be read yet (the screen then uses its built-in names).
    async catalogue() {
      const { data, error } = await client.from('healthcare_service_catalogue')
        .select('slug, name, category').eq('is_active', true).order('sort_order', { ascending: true })
      if (error && isMissing(error)) return null
      if (error) throw error
      return data || []
    },
  }
}

export const careSearchRepository = createCareSearchRepository()
