// Referrals a signed-in patient recorded (care_referrals, carefind_20270414). Basic referral navigation (prompt 8.3):
// the patient notes who referred them and for what, then finds and records a provider who can deliver it.
//
// Privacy: the record is the patient's own. RLS limits every row to user_id = auth.uid(), the database sets user_id
// itself on insert, and nothing here sends a referral, a note or any health information to a provider. CareHub has no
// consent model for sharing referrals between providers yet, so this is navigation only, not clinical referral
// exchange. The providers named are the patient's statement, never a claim that the provider offers the service.
//
// Before the migration is applied every call reports { unavailable: true } instead of failing.
import { supabase } from '../../../config/supabaseClient'

const MISSING = ['42P01', 'PGRST205', 'PGRST202', '42883', 'PGRST200']
const isMissing = (e) => MISSING.includes(String(e?.code))

export const REFERRAL_STATUSES = [
  { value: 'finding_provider', label: 'Finding a provider' },
  { value: 'provider_chosen', label: 'Provider chosen' },
  { value: 'appointment_booked', label: 'Appointment booked' },
  { value: 'attended', label: 'Attended' },
  { value: 'no_longer_needed', label: 'No longer needed' },
]
export const REFERRAL_STATUS_LABEL = Object.fromEntries(REFERRAL_STATUSES.map((s) => [s.value, s.label]))
export const OPEN_STATUSES = new Set(['finding_provider', 'provider_chosen', 'appointment_booked'])

const COLUMNS = 'id, service_id, service_text, referred_by_business_id, referred_by_name, referred_on, receiving_business_id, '
  + 'receiving_registry_id, receiving_name, status, outcome_note, private_note, created_at, updated_at'
const LISTING_COLUMNS = 'id, name, business_type, city, state, phone'

const clean = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

/** Where to look for a provider: the catalogue service when there is one, else a text search for what was written. */
export function findProviderPath(referral) {
  if (referral?.service?.slug) return `/care?service=${encodeURIComponent(referral.service.slug)}`
  const text = clean(referral?.service_text, 200)
  return text ? `/care?q=${encodeURIComponent(text)}` : '/care'
}

/** What the referral is for, as the patient will read it. */
export const referralServiceName = (r) => r?.service?.name || r?.service_text || 'Service not named'

/**
 * The fields the form may write, and nothing else. A receiving provider is a CareFind listing or a typed name, never
 * both, so choosing one clears the other (the database also refuses two linked receivers).
 */
export function referralFields(input = {}) {
  const out = {}
  if ('serviceId' in input || 'serviceText' in input) {
    out.service_id = input.serviceId || null
    out.service_text = out.service_id ? null : clean(input.serviceText, 200)
  }
  if ('referredByBusinessId' in input || 'referredByName' in input) {
    out.referred_by_business_id = input.referredByBusinessId || null
    out.referred_by_name = out.referred_by_business_id ? null : clean(input.referredByName, 200)
  }
  if ('referredOn' in input && input.referredOn) out.referred_on = input.referredOn
  if ('receivingBusinessId' in input || 'receivingName' in input) {
    out.receiving_business_id = input.receivingBusinessId || null
    out.receiving_registry_id = null
    out.receiving_name = out.receiving_business_id ? null : clean(input.receivingName, 200)
  }
  if ('status' in input && REFERRAL_STATUS_LABEL[input.status]) out.status = input.status
  if ('outcomeNote' in input) out.outcome_note = clean(input.outcomeNote, 1000)
  if ('privateNote' in input) out.private_note = clean(input.privateNote, 1000)
  return out
}

export function createReferralsRepository({ client = supabase } = {}) {
  return {
    /** -> { unavailable: true } | { unavailable: false, referrals: [...] }, newest referral date first. */
    async list(userId) {
      if (!userId) throw new Error('Sign in to see your referrals.')
      const { data, error } = await client.from('care_referrals').select(COLUMNS)
        .eq('user_id', userId).order('referred_on', { ascending: false }).order('created_at', { ascending: false }).limit(200)
      if (error) { if (isMissing(error)) return { unavailable: true }; throw error }
      const rows = data || []
      const serviceIds = [...new Set(rows.map((r) => r.service_id).filter(Boolean))]
      const businessIds = [...new Set(rows.flatMap((r) => [r.referred_by_business_id, r.receiving_business_id]).filter(Boolean))]
      const [services, listings] = await Promise.all([
        serviceIds.length ? client.from('healthcare_service_catalogue').select('id, slug, name').in('id', serviceIds) : { data: [] },
        businessIds.length ? client.from('carefind_businesses').select(LISTING_COLUMNS).in('id', businessIds) : { data: [] },
      ])
      // A listing that was unlisted since is shown by the name the patient saw, or as "no longer listed"; a failed
      // lookup only loses the names, never the patient's own records.
      const svc = new Map((services.data || []).map((s) => [s.id, s]))
      const biz = new Map((listings.data || []).map((b) => [b.id, b]))
      return {
        unavailable: false,
        referrals: rows.map((r) => ({
          ...r,
          service: svc.get(r.service_id) || null,
          referredBy: biz.get(r.referred_by_business_id) || null,
          receiving: biz.get(r.receiving_business_id) || null,
        })),
      }
    },

    async create(input) {
      const row = referralFields(input)
      if (!row.service_id && !row.service_text) throw new Error('Say what you were referred for.')
      const { data, error } = await client.from('care_referrals').insert(row).select('id').single()
      if (error) {
        if (isMissing(error)) return { unavailable: true }
        if (String(error.code) === '54000') throw new Error('You have reached the limit of 200 referrals. Delete old ones to add more.')
        throw error
      }
      return { unavailable: false, id: data.id }
    },

    async update(id, input) {
      const row = referralFields(input)
      if (!Object.keys(row).length) return { unavailable: false }
      const { error } = await client.from('care_referrals').update(row).eq('id', id)
      if (error) { if (isMissing(error)) return { unavailable: true }; throw error }
      return { unavailable: false }
    },

    async remove(id) {
      const { error } = await client.from('care_referrals').delete().eq('id', id)
      if (error) { if (isMissing(error)) return { unavailable: true }; throw error }
      return { unavailable: false }
    },

    /** CareFind listings whose name matches, for choosing who referred you or where you are going. */
    async searchListings(text) {
      const term = clean(text, 80)
      if (!term || term.length < 2) return []
      const { data, error } = await client.from('carefind_businesses').select(LISTING_COLUMNS)
        .ilike('name', `%${term.replace(/[%_\\,()]/g, ' ')}%`).order('name', { ascending: true }).limit(8)
      if (error) throw error
      return data || []
    },

    /** The service catalogue for the "referred for" choice, or null before the catalogue exists. */
    async catalogue() {
      const { data, error } = await client.from('healthcare_service_catalogue')
        .select('id, slug, name, category').eq('is_active', true).order('sort_order', { ascending: true })
      if (error) { if (isMissing(error)) return null; throw error }
      return data || []
    },
  }
}

export const referralsRepository = createReferralsRepository()
