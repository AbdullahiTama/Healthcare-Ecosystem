// Tells people when the queue needs them. Counts only: no report number, no case.
const WATCHED = { failed: 'failed', requires_attention: 'waiting for a person', unconfirmed: 'unconfirmed' }

export function createAlerts({ url, fetch = globalThis.fetch, log, stuckMs = 60 * 60 * 1000, now = () => Date.now() }) {
  let before = null
  let stuck = false
  async function send(text) {
    log.warn({ alert: text }, 'alert')
    if (!url) return
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: `CareFindHub NAFDAC worker: ${text}` }), signal: AbortSignal.timeout(10000) })
      if (!res.ok) log.error({ status: res.status }, 'the alert was not accepted')
    } catch (e) { log.error({ err: e }, 'the alert was not sent') }
  }
  return {
    send,
    // Once for each rise, not at every look. The first look after a start says what is already waiting.
    async watch(health) {
      const rises = Object.keys(WATCHED).filter((k) => health[k] > (before?.[k] ?? 0))
      before = health
      if (rises.length) await send(`submissions: ${rises.map((k) => `${health[k]} ${WATCHED[k]}`).join(', ')}`)
      const old = health.enabled && health.oldest_pending_at && now() - new Date(health.oldest_pending_at).getTime() > stuckMs
      if (old && !stuck) await send('a report has waited for more than an hour')
      stuck = !!old
    },
  }
}
