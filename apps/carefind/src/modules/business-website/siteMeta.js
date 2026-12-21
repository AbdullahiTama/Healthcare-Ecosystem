// The browser title and description of a business website page. Runs after SiteShell's own (layout) title, so the
// page's title wins while the page is open, and on leaving the page the title it found is put back.
// noindex marks addresses search engines must not keep (an unknown page or product).
import { useEffect } from 'react'

function setMeta(name, value) {
  let el = document.querySelector(`meta[name="${name}"]`)
  const before = el ? el.getAttribute('content') : null
  const created = !el
  if (value == null) return () => {}
  if (!el) {
    el = document.createElement('meta')
    el.setAttribute('name', name)
    document.head.appendChild(el)
  }
  el.setAttribute('content', value)
  return () => { if (created) el.remove(); else el.setAttribute('content', before) }
}

export function pageTitle(title, businessName) {
  const t = String(title || '').trim()
  return t && t !== businessName ? `${t} | ${businessName}` : businessName
}

export function useSiteMeta({ site, content, title, description, noindex = false }) {
  const name = site?.business?.name || ''
  const full = pageTitle(title, name)
  const desc = String(description || '').trim() || content?.seo?.description || content?.about?.tagline || ''
  useEffect(() => {
    if (!name) return undefined
    const previous = document.title
    document.title = full
    const undoDesc = setMeta('description', desc || null)
    const undoRobots = setMeta('robots', noindex ? 'noindex' : null)
    return () => { document.title = previous; undoDesc(); undoRobots() }
  }, [name, full, desc, noindex])
}
