import { supabase } from '../_lib/supabase.js'
import { report, runSmsWorker } from '../_lib/sms/worker.js'

// Sends queued SMS campaigns. Called every minute by the database (sms_tick, carehub_20270425), because the hosting plan's own cron
// runs once a day. It spends businesses' SMS balances, so like the other cron endpoints it fails closed on CRON_SECRET.
export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  const expected = process.env.CRON_SECRET
  if (!expected) {
    console.error('[cron/sms-worker] CRON_SECRET is not set - refusing to run')
    return res.status(500).json({ error: 'Server misconfigured: CRON_SECRET not set' })
  }
  if ((req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim() !== expected) return res.status(401).json({ error: 'Unauthorized' })
  try {
    return res.status(200).json(await runSmsWorker(supabase))
  } catch (e) {
    console.error('[cron/sms-worker] failed:', e.message)
    await report(supabase, 'sms_worker_heartbeat', { p_phase: 'failed', p_result: { error: String(e.message).slice(0, 200) } })
    return res.status(500).json({ error: 'The SMS worker failed' })
  }
}
