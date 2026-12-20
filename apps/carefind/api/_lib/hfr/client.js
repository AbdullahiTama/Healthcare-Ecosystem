// HTTP client for the HFR REST API: the documented X-API-Key header, a timeout per request, retries with exponential
// backoff for rate limits (429), server errors (5xx) and network failures, and Retry-After when the registry sends it.
// Never logs or returns the key, and never includes the response body of an error in a message (it could echo input).

export class HfrRequestError extends Error {
  constructor(message, { status = 0, retryable = false } = {}) {
    super(message)
    this.name = 'HfrRequestError'
    this.status = status
    this.retryable = retryable
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function retryDelayMs(attempt, retryAfterHeader, { baseMs = 500, maxMs = 30000, random = Math.random } = {}) {
  // A missing header (null/empty) must not read as "retry immediately": Number(null) is 0.
  const raw = retryAfterHeader == null ? '' : String(retryAfterHeader).trim()
  const seconds = raw === '' ? NaN : Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, maxMs)
  const exp = Math.min(baseMs * 2 ** attempt, maxMs)
  return Math.round(exp / 2 + random() * (exp / 2)) // jitter: half fixed, half random
}

// Builds the request URL from a path (or an absolute "next" URL on the same origin) and query parameters.
export function buildUrl(baseUrl, pathOrUrl, query = {}) {
  const base = new URL(baseUrl + '/')
  const url = /^https?:\/\//i.test(pathOrUrl) ? new URL(pathOrUrl) : new URL(baseUrl + pathOrUrl)
  if (url.origin !== base.origin) throw new HfrRequestError('Refused a registry URL on another host.')
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v))
  }
  return url.toString()
}

export function createHfrClient({ apiKey, baseUrl, fetchImpl = globalThis.fetch, sleep = defaultSleep,
  timeoutMs = 20000, maxRetries = 4, minIntervalMs = 0, now = () => Date.now() } = {}) {
  if (!apiKey) throw new HfrRequestError('HFR is not configured (no API key).')
  let lastRequestAt = 0

  async function getJson(pathOrUrl, query) {
    const url = buildUrl(baseUrl, pathOrUrl, query)
    for (let attempt = 0; ; attempt++) {
      // Stay under the documented rate limit.
      const wait = lastRequestAt + minIntervalMs - now()
      if (wait > 0) await sleep(wait)
      lastRequestAt = now()

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      let res
      try {
        res = await fetchImpl(url, { method: 'GET', headers: { 'X-API-Key': apiKey, Accept: 'application/json' }, signal: controller.signal })
      } catch (err) {
        clearTimeout(timer)
        const msg = err?.name === 'AbortError' ? `The registry did not answer within ${Math.round(timeoutMs / 1000)} s.` : 'Could not reach the registry.'
        if (attempt < maxRetries) { await sleep(retryDelayMs(attempt)); continue }
        throw new HfrRequestError(msg, { retryable: true })
      }
      clearTimeout(timer)

      if (res.ok) {
        try {
          return await res.json()
        } catch {
          throw new HfrRequestError('The registry answered with something that is not JSON.', { status: res.status })
        }
      }
      const retryable = res.status === 429 || res.status >= 500
      if (retryable && attempt < maxRetries) {
        await sleep(retryDelayMs(attempt, res.headers?.get?.('retry-after')))
        continue
      }
      const reason = res.status === 401 || res.status === 403
        ? 'The registry refused the API key (check HFR_API_KEY and that the key is approved).'
        : res.status === 404 ? 'The registry endpoint was not found (check the path in api/_lib/hfr/schema.js).'
          : res.status === 429 ? 'The registry rate limit was reached; try again later.'
            : `The registry answered ${res.status}.`
      throw new HfrRequestError(reason, { status: res.status, retryable })
    }
  }

  return { getJson }
}
