// Which site, if any, a hostname serves. CareFind's own hosts serve the normal app (with business websites under
// /site/<slug>); <slug>.<VITE_WEBSITE_BASE_DOMAIN> serves that site at the root; any other host is treated as a custom
// domain and resolved through website_resolve_host, which answers only for a VERIFIED domain of a PUBLISHED site.
// Custom domains are off unless VITE_WEBSITE_CUSTOM_DOMAINS=on, so an unlisted staging or preview host can never be
// mistaken for a business's domain and lose the CareFind app.
const DEFAULT_APP_HOSTS = ['carefind.app', 'www.carefind.app', 'localhost', '127.0.0.1']

export function resolveSiteHost(hostname, {
  baseDomain = import.meta.env.VITE_WEBSITE_BASE_DOMAIN || '',
  appHosts = String(import.meta.env.VITE_CAREFIND_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
  customDomains = import.meta.env.VITE_WEBSITE_CUSTOM_DOMAINS === 'on',
} = {}) {
  const host = String(hostname || '').toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '')
  const base = String(baseDomain).toLowerCase().replace(/^\.+|\.+$/g, '')
  const app = new Set([...DEFAULT_APP_HOSTS, ...appHosts])
  if (!host || app.has(host) || host.endsWith('.vercel.app') || host.endsWith('.localhost') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return { kind: 'carefind' }
  if (base && host.endsWith(`.${base}`)) {
    const slug = host.slice(0, -(base.length + 1))
    return slug !== 'www' && /^[a-z0-9]([a-z0-9-]{1,46}[a-z0-9])$/.test(slug) ? { kind: 'subdomain', slug } : { kind: 'carefind' }
  }
  if (base && host === base) return { kind: 'carefind' }
  return customDomains ? { kind: 'custom', host } : { kind: 'carefind' }
}
