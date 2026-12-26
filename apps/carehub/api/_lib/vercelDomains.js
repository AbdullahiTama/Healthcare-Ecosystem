// Vercel REST API: the project domains that serve business websites (website builder, Phase 5).
//
// Server only. VERCEL_TOKEN never leaves this module: it is not logged, not returned and not stored. VERCEL_PROJECT_ID is
// the Vercel project that SERVES the websites (the CareFind deployment, whose HostSiteApp answers custom hosts);
// VERCEL_TEAM_ID is the team that owns it (unset for a personal account). Without a token and a project id the
// integration reports itself as not configured, and nothing is attached.
//
// Endpoints (official REST API; paths and shapes as in @vercel/sdk 1.28.79's generated models):
//   POST   /v10/projects/{id}/domains                 { name } -> { name, apexName, verified, verification[] }
//   GET    /v9/projects/{id}/domains/{domain}         -> the same shape
//   POST   /v9/projects/{id}/domains/{domain}/verify  -> the same shape when verified; 4xx with error otherwise
//   GET    /v6/domains/{domain}/config?projectIdOrName -> { misconfigured, configuredBy, recommendedIPv4[], recommendedCNAME[] }
//   DELETE /v9/projects/{id}/domains/{domain}
// Errors come back as { error: { code, message } }.

const API = 'https://api.vercel.com'
const TIMEOUT_MS = 10000

export function vercelConfig(env = process.env) {
  const token = String(env.VERCEL_TOKEN || '').trim()
  const projectId = String(env.VERCEL_PROJECT_ID || '').trim()
  const teamId = String(env.VERCEL_TEAM_ID || '').trim()
  return { configured: !!(token && projectId), token, projectId, teamId }
}

export class VercelError extends Error {
  constructor(status, code, message) {
    super(message || `Vercel answered ${status}`)
    this.status = status
    this.code = code || ''
  }
}

export function createVercelDomains({ env = process.env, fetchImpl = (...a) => fetch(...a) } = {}) {
  const cfg = vercelConfig(env)

  async function call(method, path, { body, query = {} } = {}) {
    if (!cfg.configured) throw new VercelError(503, 'not_configured', 'Custom domains are not configured on this platform yet')
    const qs = new URLSearchParams({ ...query, ...(cfg.teamId ? { teamId: cfg.teamId } : {}) }).toString()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    let res
    try {
      res = await fetchImpl(`${API}${path}${qs ? `?${qs}` : ''}`, {
        method,
        headers: { Authorization: `Bearer ${cfg.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      })
    } catch (e) {
      throw new VercelError(0, 'network', e?.name === 'AbortError' ? 'The hosting provider did not answer in time' : 'Could not reach the hosting provider')
    } finally {
      clearTimeout(timer)
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new VercelError(res.status, data?.error?.code, data?.error?.message)
    return data
  }

  const project = () => `/projects/${encodeURIComponent(cfg.projectId)}`
  const d = (domain) => encodeURIComponent(domain)

  return {
    configured: cfg.configured,
    addDomain: (domain) => call('POST', `/v10${project()}/domains`, { body: { name: domain } }),
    getDomain: (domain) => call('GET', `/v9${project()}/domains/${d(domain)}`),
    verifyDomain: (domain) => call('POST', `/v9${project()}/domains/${d(domain)}/verify`),
    getConfig: (domain) => call('GET', `/v6/domains/${d(domain)}/config`, { query: { projectIdOrName: cfg.projectId } }),
    removeDomain: (domain) => call('DELETE', `/v9${project()}/domains/${d(domain)}`),
  }
}

// The records that point a domain at the project, from the provider's recommendations (rank 1 preferred). An apex
// domain gets A records; a subdomain gets a CNAME. Nothing is hard-coded: with no recommendation, no record is shown.
export function pointingRecords(domain, apexName, config) {
  const isApex = !apexName || domain === apexName
  const name = isApex ? '@' : domain.slice(0, -(apexName.length + 1))
  const byRank = (list) => [...(Array.isArray(list) ? list : [])].sort((a, b) => (a?.rank ?? 99) - (b?.rank ?? 99))
  if (isApex) {
    const best = byRank(config?.recommendedIPv4)[0]
    const values = Array.isArray(best?.value) ? best.value : []
    return values.slice(0, 1).map((value) => ({ type: 'A', name, value: String(value) }))
  }
  const best = byRank(config?.recommendedCNAME)[0]
  return best?.value ? [{ type: 'CNAME', name, value: String(best.value).replace(/\.$/, '') }] : []
}
