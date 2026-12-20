// Server-side HFR configuration. Nothing here is ever sent to the browser: the key is read from process.env on the
// server only, and status() reports whether it is set, never its value.
import { HFR_SCHEMA, validateSchema } from './schema.js'

// The documented REST v1 base URL (project brief; docs/carefind/HFR_INTEGRATION.md).
export const DEFAULT_HFR_BASE_URL = 'https://backend.hfr.fmohconnect.gov.ng/api/v1'

// Only HTTPS on the official registry host may receive the key, so a mistyped or hostile base URL cannot leak it.
const ALLOWED_HOSTS = new Set(['backend.hfr.fmohconnect.gov.ng'])

export function hfrConfig(env = process.env, schema = HFR_SCHEMA) {
  const apiKey = typeof env.HFR_API_KEY === 'string' ? env.HFR_API_KEY.trim() : ''
  const rawBase = (env.HFR_API_BASE_URL || DEFAULT_HFR_BASE_URL).trim().replace(/\/+$/, '')
  let baseUrl = null
  let baseError = null
  try {
    const u = new URL(rawBase)
    if (u.protocol !== 'https:' || !ALLOWED_HOSTS.has(u.hostname)) baseError = 'HFR_API_BASE_URL must be https on the official registry host.'
    else baseUrl = rawBase
  } catch {
    baseError = 'HFR_API_BASE_URL is not a valid URL.'
  }
  const schemaCheck = validateSchema(schema)
  const reasons = []
  if (!apiKey) reasons.push('HFR_API_KEY is not set on the server.')
  if (baseError) reasons.push(baseError)
  if (!schemaCheck.ok) reasons.push(schemaCheck.reason)
  return { apiKey, baseUrl, schema: schemaCheck.ok ? schema : null, ready: reasons.length === 0, reasons }
}

// What an admin screen may see: no key, no internals.
export function publicStatus(config) {
  return {
    configured: config.ready,
    apiKeySet: Boolean(config.apiKey),
    schemaConfirmed: Boolean(config.schema),
    baseUrl: config.baseUrl,
    reasons: config.reasons,
  }
}
