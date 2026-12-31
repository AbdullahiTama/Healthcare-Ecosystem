// The loop: look at the queue, take one report, finish it, look again. Never two at once.
import { LEASE_SECONDS } from './config.js'
import { runJob } from './job.js'
import { whyNotReady } from './readiness.js'

const FAILURES_TO_ALERT = 5
const NOT_INSTALLED_MS = 10 * 60 * 1000

export function createWorker({ config, database, form, launch, log, alerts, ready = whyNotReady, run = runJob, notInstalledMs = NOT_INSTALLED_MS, now = () => Date.now() }) {
  const state = { startedAt: now(), lastLookAt: null, lastGoodLookAt: null, busy: false, failures: 0, queue: null, blockedBy: [], stopping: false }
  let wake = () => {}
  const pause = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); wake = () => { clearTimeout(t); resolve() } })

  // One look. Returns whether a report was handled, so the next look follows at once.
  async function look() {
    state.lastLookAt = now()
    const reasons = ready({ config, form })
    if (reasons.join() !== state.blockedBy.join() || state.lastGoodLookAt === null) {
      if (reasons.length) log.warn({ reasons }, 'nothing will be submitted')
      else log.info('ready to submit')
    }
    state.blockedBy = reasons
    state.queue = await database.health()
    await alerts.watch(state.queue)
    state.lastGoodLookAt = now()
    if (reasons.length || state.stopping) return false
    const job = await database.claim(config.workerName, LEASE_SECONDS)
    if (!job) return false
    state.busy = true
    try { await run(job, { database, launch, form, config, log }) } finally { state.busy = false }
    return true
  }

  return {
    state, look,
    async start() {
      while (!state.stopping) {
        let more = false
        let wait = null
        try {
          more = await look()
          state.failures = 0
        } catch (e) {
          state.failures += 1
          if (e?.missing) wait = notInstalledMs
          log.error({ err: e, failures: state.failures }, 'the queue could not be read')
          if (state.failures === FAILURES_TO_ALERT) await alerts.send('the queue cannot be read')
        }
        if (!more && !state.stopping) await pause(wait ?? config.pollMs * Math.min(2 ** Math.max(state.failures - 1, 0), 8))
      }
    },
    // Lets the report in hand finish. One that is cut off is settled by the database when its claim runs out.
    stop() { state.stopping = true; wake() },
    // Alive: the queue was read lately, or a report is being handled.
    healthy: () => state.busy || now() - (state.lastGoodLookAt ?? state.startedAt) < Math.max(config.pollMs * 10, 120000),
  }
}
