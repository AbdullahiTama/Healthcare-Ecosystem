import { createClient } from '@supabase/supabase-js'
import { verifyUser } from '../_lib/verifyUser.js'

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
)

// The signed-in patient's own CareFind bookings (CODE_AUDIT A149).
//
// GET /api/my-appointments   Authorization: Bearer <session token>
//
// Why a server endpoint and not an RLS policy: `appointments` is CareHub's table, and its rows carry the business's
// working fields (notes, staff, clinical links, references). A patient read policy would expose every column of their
// rows to the browser. Here the account comes only from the verified token, rows are filtered by it, and only the
// fields the Appointments screen shows leave the server.
//
// Only bookings that name the account appear: those made while signed in since this change. Older bookings and
// anonymous ones stay reachable through the facility page's phone lookup.
export const PATIENT_FIELDS = [
  'id', 'business_id', 'service', 'date', 'time', 'starts_at', 'status', 'booking_type', 'payment_status',
  'payment_channel', 'fee_amount', 'created_at', 'confirmed_at', 'cancelled_at', 'completed_at', 'refunded_at',
  'consultation_medium', 'consultation_medium_link',
]
const BUSINESS_FIELDS = 'id, name, city, state, business_type, phone'
export const MAX_APPOINTMENTS = 100

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

  const user = await verifyUser(supabase, req).catch(() => null)
  if (!user) return res.status(401).json({ error: 'Sign in to see your appointments' })

  const { data: rows, error } = await supabase
    .from('appointments')
    .select(PATIENT_FIELDS.join(', '))
    .eq('patient_user_id', user.id)
    .order('date', { ascending: false })
    .order('time', { ascending: false })
    .limit(MAX_APPOINTMENTS)

  if (error) {
    console.error('[my-appointments] read failed:', { code: error.code })
    return res.status(500).json({ error: 'Could not load your appointments' })
  }

  const appointments = rows || []
  const businessIds = [...new Set(appointments.map((a) => a.business_id).filter(Boolean))]
  let businesses = {}
  if (businessIds.length) {
    const { data: bizRows, error: bizErr } = await supabase.from('businesses').select(BUSINESS_FIELDS).in('id', businessIds)
    // A missing name is shown as "Healthcare facility"; the bookings themselves are still the answer.
    if (bizErr) console.error('[my-appointments] business names failed:', { code: bizErr.code })
    businesses = Object.fromEntries((bizRows || []).map((b) => [b.id, b]))
  }

  return res.status(200).json({
    appointments: appointments.map((a) => ({ ...a, business: businesses[a.business_id] || null })),
    limit: MAX_APPOINTMENTS,
  })
}
