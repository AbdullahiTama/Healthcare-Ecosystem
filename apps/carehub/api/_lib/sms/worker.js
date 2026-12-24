// One run of the SMS queue: claim, send, record, until the time is up or nothing is left. The queue itself is in the database
// (carehub_20270425), so a run that is cut off anywhere is picked up by the next one without sending twice.
import { adapters as realAdapters, liveSendingAllowed } from './adapters.js'

const rpcOf = (db) => async (name, args) => {
  const { data, error } = await db.rpc(name, args)
  if (error) throw new Error(`${name}: ${error.message}`)
  return data
}

export async function runSmsWorker(db, { adapters = realAdapters, env = process.env, now = () => Date.now(), budgetMs = 35_000, log = console, worker = `w-${Math.random().toString(36).slice(2, 10)}` } = {}) {
  const rpc = rpcOf(db)
  const started = now(), result = { batches: 0, accepted: 0, polled: 0, errors: 0 }
  while (now() - started < budgetMs) {
    const batches = await rpc('sms_claim_batches', { p_worker: worker, p_limit: 2, p_allow_live: liveSendingAllowed(env) })
    if (!batches?.length) break
    await Promise.all(batches.map(async (b) => {
      try {
        if (!(await rpc('sms_begin_batch', { p_batch: b.batch_id, p_token: b.token }))) return
        const adapter = adapters[b.provider.key]
        const results = adapter
          ? await adapter.send({ provider: b.provider, route: b.route, sender: b.sender, recipients: b.recipients, env })
          : b.recipients.map((r) => ({ recipient_id: r.id, outcome: 'retry', error: 'no_adapter' }))
        const done = await rpc('sms_finish_batch', { p_batch: b.batch_id, p_token: b.token, p_results: results })
        result.batches++; result.accepted += done?.accepted || 0
        log.info?.('[sms-worker] batch', { batch: b.batch_id, provider: b.provider.key, recipients: b.recipients.length, accepted: done?.accepted || 0 })
      } catch (e) {
        // Left as it is: the lease expires and the database decides what is safe to repeat.
        result.errors++; log.error?.('[sms-worker] batch failed', { batch: b.batch_id, message: e.message })
      }
    }))
  }
  await rpc('sms_match_reports', {}).catch((e) => { result.errors++; log.error?.('[sms-worker] matching reports failed', { message: e.message }) })
  if (now() - started < budgetMs) {
    // Delivery reports normally arrive by webhook; asking covers the ones that never did.
    const due = await rpc('sms_poll_due', { p_limit: 20 })
    const { data: providers, error } = due?.length ? await db.from('sms_providers').select('key, status, base_url, secret_name') : { data: [] }
    if (error) throw new Error(`sms_providers: ${error.message}`)
    for (const m of due || []) {
      if (now() - started >= budgetMs) break
      const provider = providers.find((p) => p.key === m.provider_key), adapter = adapters[m.provider_key]
      if (!adapter?.status || (provider.status === 'live' && !liveSendingAllowed(env))) continue
      try {
        const s = await adapter.status({ provider, messageId: m.provider_message_id, env })
        if (!s) continue
        await rpc('sms_record_delivery', { p_provider: m.provider_key, p_event_id: `poll:${m.provider_message_id}:${s.raw}`, p_message_id: m.provider_message_id, p_raw: s.raw, p_status: s.status, p_reason: s.reason, p_at: new Date(now()).toISOString(), p_source: 'poll' })
        result.polled++
      } catch (e) { result.errors++; log.warn?.('[sms-worker] status check failed', { message: e.message }) }
    }
  }
  return result
}
