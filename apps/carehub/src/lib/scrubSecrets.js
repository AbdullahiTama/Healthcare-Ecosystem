// One-time tokens and session tokens travel in URLs (an emailed link, an auth callback). Anything sent to error
// monitoring goes through here first, so a URL is reported without the secret in it.
const SECRET_IN_URL = /\b(token_hash|access_token|refresh_token|provider_token|token|code)(=|%3D)[^&#\s"'<>\\]+/gi
export const scrubText = (s) => s.replace(SECRET_IN_URL, '$1$2[removed]')

// Every string inside `value` (event, breadcrumb, replay frame), changed in place. Cycles and depth are bounded.
export function scrubSecrets(value, seen = new WeakSet(), depth = 0) {
  if (typeof value === 'string') return scrubText(value)
  if (!value || typeof value !== 'object' || seen.has(value) || depth > 12) return value
  seen.add(value)
  for (const k of Object.keys(value)) {
    const next = scrubSecrets(value[k], seen, depth + 1)
    if (next !== value[k]) { try { value[k] = next } catch { /* read-only: left as it is */ } }
  }
  return value
}
