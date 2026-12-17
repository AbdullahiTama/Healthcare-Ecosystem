// Renders a business website: the CareHub editor's preview (a draft, mode 'preview') and the CareFind public site
// (the published snapshot, mode 'live'). Content is normalised again here, so whatever is stored, only https links,
// valid colours and capped text reach the page.
//
// ctx: {
//   mode: 'preview' | 'live'          preview disables ordering and enquiries
//   commerceEnabled: boolean          the business may sell online (approved vendor)
//   timeZone: string                  for open-now (default Africa/Lagos)
//   onAddToCart(item, qty), onOpenCart(), cartCount
//   onSearch(text), onCategory(category), onLoadMore(), onRetry()
//   onEnquiry({ kind, name, email, phone, subject, message, preferredDate, preferredTime }) → Promise
//   productHref(item) → string        optional link to a product page
// }
import { useMemo } from 'react'
import './builtins.js'
import { getTemplate } from './registry.js'
import { normalizeContent } from './content.js'
import { designVars } from './designs.js'

const EMPTY_CATALOGUE = { items: [], categories: [], total: 0 }

export default function WebsiteRenderer({ template, content, business, catalogue = EMPTY_CATALOGUE, reviews = null, ctx = {} }) {
  const def = getTemplate(template)
  const clean = useMemo(() => normalizeContent(content, template), [content, template])
  if (!def) return null
  const Component = def.component
  const fullCtx = { mode: 'live', timeZone: 'Africa/Lagos', ...ctx }
  // The template gallery's design tokens become CSS custom properties on the site's root; the layouts read them with
  // their own values as fallbacks, so a site without a design looks exactly as it did. Headings take the heading
  // font through one scoped rule (inline styles cannot reach every heading); it is written only when a font is set.
  const vars = designVars(clean.design, clean.branding)
  return (
    <div data-website-template={def.key} data-mode={fullCtx.mode} data-website-design={clean.design.preset || undefined} style={vars}>
      {vars['--site-heading-font'] && <style>{'[data-website-template] :is(h1,h2,h3){font-family:var(--site-heading-font)}'}</style>}
      <a href='#site-main' style={{ position: 'absolute', left: -9999, top: 0 }} onFocus={(e) => { e.currentTarget.style.left = '8px' }} onBlur={(e) => { e.currentTarget.style.left = '-9999px' }}>Skip to content</a>
      <Component template={def.key} content={clean} business={business || { name: '' }} catalogue={catalogue || EMPTY_CATALOGUE} reviews={reviews} ctx={fullCtx} />
    </div>
  )
}
