// The worker's settings, read once and checked before anything starts. A message names the setting, never its value.
import { NAFDAC_FORM_URL } from '@care-ecosystem/shared-pharmacovigilance'

export const LEASE_SECONDS = 600
export const MODES = ['disabled', 'live']

export function readConfig(env = process.env) {
  const problems = []
  const need = (key) => { const v = (env[key] || '').trim(); if (!v) problems.push(`${key} is not set`); return v }
  const number = (key, fallback, min, max) => {
    const v = env[key] === undefined || env[key] === '' ? fallback : Number(env[key])
    if (!Number.isInteger(v) || v < min || v > max) problems.push(`${key} must be a whole number from ${min} to ${max}`)
    return v
  }
  const url = (key, v) => {
    try {
      const u = new URL(v)
      if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) problems.push(`${key} must use https`)
      return u.href.replace(/\/$/, '')
    } catch { if (v) problems.push(`${key} is not an address`); return '' }
  }
  const mode = (env.NAFDAC_SUBMISSION_MODE || 'disabled').trim()
  if (!MODES.includes(mode)) problems.push(`NAFDAC_SUBMISSION_MODE must be one of ${MODES.join(', ')}`)
  const headless = (env.PLAYWRIGHT_HEADLESS || 'true').trim().toLowerCase()
  if (!['true', 'false'].includes(headless)) problems.push('PLAYWRIGHT_HEADLESS must be true or false')
  const config = {
    supabaseUrl: url('SUPABASE_URL', need('SUPABASE_URL')),
    serviceKey: need('SUPABASE_SERVICE_ROLE_KEY'),
    formUrl: url('NAFDAC_FORM_URL', (env.NAFDAC_FORM_URL || NAFDAC_FORM_URL).trim()),
    mode,
    headless: headless === 'true',
    pollMs: number('WORKER_POLL_INTERVAL', 30, 5, 3600) * 1000,
    maxAttempts: number('WORKER_MAX_ATTEMPTS', 3, 1, 10),
    // Ends well before the claim does, so another worker can never hold the same report while this one is still at it.
    jobTimeoutMs: number('WORKER_JOB_TIMEOUT', 240, 30, 480) * 1000,
    workerName: (env.WORKER_NAME || 'nafdac-worker').trim(),
    healthPort: number('HEALTH_PORT', 8080, 0, 65535),
    alertUrl: env.ALERT_WEBHOOK_URL?.trim() ? url('ALERT_WEBHOOK_URL', env.ALERT_WEBHOOK_URL.trim()) : '',
    logLevel: (env.LOG_LEVEL || 'info').trim(),
  }
  if (problems.length) throw new Error(`The worker cannot start: ${problems.join('; ')}`)
  return config
}
