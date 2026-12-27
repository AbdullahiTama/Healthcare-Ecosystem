import { supabase } from '../_lib/supabase.js'
import { adapters } from '../_lib/sms/adapters.js'
import { report } from '../_lib/sms/worker.js'

// POST /api/webhooks/sms/<provider>: delivery reports. The provider's signature over the exact bytes is checked before anything is
// read; the database ignores an event it has already seen. A database failure answers 500 so the provider tries again.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  const key = (req.url || '').split('?')[0].replace(/\/+$/, '').split('/').pop()
  const adapter = Object.hasOwn(adapters, key) ? adapters[key] : null
  if (!adapter?.webhook) return res.status(404).json({ error: 'Unknown provider' })
  const { data: provider, error } = await supabase.from('sms_providers').select('key, webhook_secret_name').eq('key', key).maybeSingle()
  if (error || !provider) return res.status(error ? 500 : 404).json({ error: 'Unknown provider' })
  const { ok, events } = adapter.webhook({ rawBody: req.rawBody || Buffer.alloc(0), headers: req.headers, provider })
  if (!ok) {
    console.warn('[webhooks/sms] refused: signature or timestamp', { provider: key })
    await report(supabase, 'sms_count_problem', { p_kind: 'webhook_refused', p_provider: key, p_detail: null }) // a count by the hour, so a flood adds no rows
    return res.status(401).json({ error: 'Invalid signature' })
  }
  for (const e of events) {
    const { error: failed } = await supabase.rpc('sms_record_delivery', { p_provider: key, p_event_id: e.eventId, p_message_id: e.messageId, p_raw: e.raw, p_status: e.status, p_reason: e.reason, p_at: e.at, p_source: 'webhook' })
    if (failed) {
      console.error('[webhooks/sms] not recorded', { provider: key, message: failed.message })
      await report(supabase, 'sms_count_problem', { p_kind: 'webhook_not_recorded', p_provider: key, p_detail: failed.message })
      return res.status(500).json({ error: 'Not recorded' })
    }
  }
  return res.status(200).json({ received: true })
}
