// Multi-page websites: the pages a business builds, the sections on each page, its navigation and redirects.
//
// Pages live inside the same draft / published content document as everything else (business_websites.draft and
// .published, carehub_20270335), so they inherit what that document already guarantees: a save is revision-checked,
// publishing copies exactly the draft revision that was previewed, the public reads only the published snapshot, and
// changing the template never touches the content. The database checks the page structure again on every write
// (website_pages_problem, carehub_20270413) and the public read leaves out every page that is not published.
//
// A section is DATA from an approved registry (SECTION_TYPES): a type, a hidden flag and typed props. Nothing a business
// types can become markup, a script, a style or an unsafe URL: text is rendered as text, images and external links must
// be https, internal links must be a site path, and every list and string is capped.
//
// A website saved before pages existed has no `pages`: it renders as one home page holding its template's layout
// (sitePages), exactly as it looked before.
//
// Kept free of React so the editor, the server checks' tests and the public site share it.
import { safeUrl, telHref, mailHref } from './content.js'

export const PAGE_LIMITS = { pages: 30, sections: 30, items: 24, title: 80, seoTitle: 70, seoDescription: 160, heading: 120, text: 600, body: 6000, redirects: 50 }

// Paths the site itself uses. A page cannot take one of these as its address (the database refuses them too).
export const RESERVED_PAGE_SLUGS = [
  'shop', 'products', 'product', 'categories', 'category', 'cart', 'checkout', 'orders', 'order', 'order-success',
  'login', 'reset-password', 'verify-email', 'api', 'site', 'search', 'account', 'sitemap.xml', 'robots.txt', 'assets', 'static',
]
export const PAGE_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/
const ID = /^[a-z0-9_-]{1,40}$/

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const multiline = (v, max) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().slice(0, max) : '')
const int = (v, min, max, fallback) => {
  const n = Number.parseInt(v, 10)
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback
}
const oneOf = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback)
const list = (v, fn, max = PAGE_LIMITS.items) => (Array.isArray(v) ? v.map(fn).filter(Boolean).slice(0, max) : [])

export function newId(prefix = 'x') {
  const rand = globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12) : Math.random().toString(36).slice(2, 14)
  return `${prefix}_${rand}`
}

// A page address from its title: "Delivery & Returns" → "delivery-and-returns".
export function pageSlugFrom(title) {
  return String(title || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/g, '')
}

// A link a section may point to: a path on this site ("/about", "/shop?category=wellness", "/#shop"), an https page,
// a phone number or an email address. Anything else becomes no link.
const INTERNAL = /^\/[a-z0-9\-/]*(\?[a-z0-9=&%+._-]*)?(#[a-z0-9_-]*)?$/i
export function safeLink(v) {
  const s = str(v, 300)
  if (!s) return ''
  if (s.startsWith('/')) return INTERNAL.test(s) && !s.startsWith('//') ? s : ''
  if (s.startsWith('#')) return /^#[a-z0-9_-]{1,40}$/i.test(s) ? s : ''
  if (/^tel:/i.test(s)) return telHref(s.slice(4))
  if (/^mailto:/i.test(s)) return mailHref(s.slice(7))
  return safeUrl(s)
}
export const isInternalLink = (href) => typeof href === 'string' && (href.startsWith('/') || href.startsWith('#'))

// ── The section registry ──────────────────────────────────────────────────────────────────────────────────────────
// fields drive the CareHub editor: text | textarea | link | image | select | number | toggle | list (of sub-fields).
// normalize(props) is the only way props reach a renderer.

const textF = (key, label, max = PAGE_LIMITS.heading, extra = {}) => ({ key, label, kind: 'text', max, ...extra })
const areaF = (key, label, max = PAGE_LIMITS.text, extra = {}) => ({ key, label, kind: 'textarea', max, ...extra })
const linkF = (key, label) => ({ key, label, kind: 'link' })
const imageF = (key, label) => ({ key, label, kind: 'image' })

export const PRODUCT_SORTS = [
  ['featured', 'Recommended'], ['newest', 'Newest'], ['oldest', 'Oldest'], ['price_asc', 'Price: low to high'],
  ['price_desc', 'Price: high to low'], ['name_asc', 'Name: A to Z'], ['name_desc', 'Name: Z to A'],
]
const SORT_KEYS = PRODUCT_SORTS.map(([k]) => k)

const titled = (items, sub) => list(items, (x) => {
  const out = {}
  for (const [k, kind, max] of sub) {
    if (kind === 'image') out[k] = safeUrl(x?.[k])
    else if (kind === 'textarea') out[k] = multiline(x?.[k], max)
    else out[k] = str(x?.[k], max)
  }
  return Object.values(out).some(Boolean) && out[sub[0][0]] ? out : null
})

export const SECTION_TYPES = {
  template_home: {
    label: 'Template layout', group: 'Layout',
    description: 'Your template\'s full home page: banner, services, shop, reviews and contact, from your Design and content.',
    fields: [],
    normalize: () => ({}),
  },
  hero: {
    label: 'Hero banner', group: 'Introduce',
    description: 'A large heading with supporting text, an image and up to two buttons.',
    fields: [textF('heading', 'Heading'), areaF('text', 'Supporting text'), imageF('imageUrl', 'Background image'),
      textF('primaryLabel', 'Main button text', 40), linkF('primaryHref', 'Main button destination'),
      textF('secondaryLabel', 'Second button text (optional)', 40), linkF('secondaryHref', 'Second button destination')],
    normalize: (p) => ({
      heading: str(p.heading, PAGE_LIMITS.heading), text: multiline(p.text, PAGE_LIMITS.text), imageUrl: safeUrl(p.imageUrl),
      primaryLabel: str(p.primaryLabel, 40), primaryHref: safeLink(p.primaryHref), secondaryLabel: str(p.secondaryLabel, 40), secondaryHref: safeLink(p.secondaryHref),
    }),
  },
  about: {
    label: 'Business introduction', group: 'Introduce',
    description: 'Your headline, description and the year you started, from Design and content.',
    fields: [textF('heading', 'Heading (optional)')],
    normalize: (p) => ({ heading: str(p.heading, PAGE_LIMITS.heading) }),
  },
  text: {
    label: 'Text', group: 'Content',
    description: 'A heading and paragraphs of text: policies, service details or anything else.',
    fields: [textF('heading', 'Heading'), areaF('body', 'Text (leave a blank line between paragraphs)', PAGE_LIMITS.body, { rows: 10 })],
    normalize: (p) => ({ heading: str(p.heading, PAGE_LIMITS.heading), body: multiline(p.body, PAGE_LIMITS.body) }),
  },
  text_image: {
    label: 'Text and image', group: 'Content',
    description: 'Text beside a picture, with an optional link.',
    fields: [textF('heading', 'Heading'), areaF('body', 'Text', 2000, { rows: 6 }), imageF('imageUrl', 'Image'),
      { key: 'imagePosition', label: 'Image position', kind: 'select', options: [['right', 'Right of the text'], ['left', 'Left of the text']] },
      textF('linkLabel', 'Link text (optional)', 40), linkF('linkHref', 'Link destination')],
    normalize: (p) => ({
      heading: str(p.heading, PAGE_LIMITS.heading), body: multiline(p.body, 2000), imageUrl: safeUrl(p.imageUrl),
      imagePosition: oneOf(p.imagePosition, ['left', 'right'], 'right'), linkLabel: str(p.linkLabel, 40), linkHref: safeLink(p.linkHref),
    }),
  },
  product_grid: {
    label: 'Product grid', group: 'Shop',
    description: 'Products from your online catalogue, from one category or all of them.',
    fields: [textF('heading', 'Section heading'), { key: 'category', label: 'Category (leave empty for all)', kind: 'category' },
      { key: 'limit', label: 'Number of products', kind: 'number', min: 1, max: 24 },
      { key: 'sort', label: 'Order', kind: 'select', options: PRODUCT_SORTS },
      { key: 'columns', label: 'Products per row on large screens', kind: 'select', options: [['4', '4'], ['3', '3'], ['2', '2']] },
      { key: 'style', label: 'Display style', kind: 'select', options: [['cards', 'Cards'], ['compact', 'Compact']] }],
    normalize: (p) => ({
      heading: str(p.heading, PAGE_LIMITS.heading), category: str(p.category, 80), limit: int(p.limit, 1, 24, 8),
      sort: oneOf(p.sort, SORT_KEYS, 'featured'), columns: oneOf(String(p.columns ?? '4'), ['2', '3', '4'], '4'), style: oneOf(p.style, ['cards', 'compact'], 'cards'),
    }),
  },
  categories: {
    label: 'Product categories', group: 'Shop',
    description: 'A tile for each category in your online catalogue, linking to the shop.',
    fields: [textF('heading', 'Section heading')],
    normalize: (p) => ({ heading: str(p.heading, PAGE_LIMITS.heading) }),
  },
  promo_banner: {
    label: 'Promotional banner', group: 'Shop',
    description: 'A coloured strip for an offer, with a button.',
    fields: [textF('heading', 'Heading'), areaF('text', 'Text'), textF('buttonLabel', 'Button text', 40), linkF('buttonHref', 'Button destination'),
      { key: 'tone', label: 'Colour', kind: 'select', options: [['accent', 'Accent colour'], ['primary', 'Brand colour']] }],
    normalize: (p) => ({ heading: str(p.heading, PAGE_LIMITS.heading), text: multiline(p.text, PAGE_LIMITS.text), buttonLabel: str(p.buttonLabel, 40), buttonHref: safeLink(p.buttonHref), tone: oneOf(p.tone, ['accent', 'primary'], 'accent') }),
  },
  features: {
    label: 'Benefits or features', group: 'Content',
    description: 'A grid of short points: why choose you, your services, what is included.',
    fields: [textF('heading', 'Section heading'), areaF('intro', 'Introduction (optional)'),
      { key: 'items', label: 'Points', kind: 'list', itemLabel: 'point', fields: [textF('title', 'Title'), areaF('description', 'Description')] }],
    normalize: (p) => ({ heading: str(p.heading, PAGE_LIMITS.heading), intro: multiline(p.intro, PAGE_LIMITS.text), items: titled(p.items, [['title', 'text', PAGE_LIMITS.heading], ['description', 'textarea', PAGE_LIMITS.text]]) }),
  },
  gallery: {
    label: 'Image gallery', group: 'Content',
    description: 'Photos of your premises, products or team.',
    fields: [textF('heading', 'Section heading'), { key: 'images', label: 'Images', kind: 'list', itemLabel: 'image', fields: [imageF('url', 'Image'), textF('caption', 'Caption (also read aloud to screen reader users)')] }],
    normalize: (p) => ({ heading: str(p.heading, PAGE_LIMITS.heading), images: titled(p.images, [['url', 'image'], ['caption', 'text', PAGE_LIMITS.heading]]) }),
  },
  testimonials: {
    label: 'Testimonials', group: 'Trust',
    description: 'Quotes from customers. Only publish quotes you have permission to use.',
    fields: [textF('heading', 'Section heading'), { key: 'items', label: 'Quotes', kind: 'list', itemLabel: 'quote', fields: [areaF('quote', 'Quote'), textF('author', 'Name', 80)] }],
    normalize: (p) => ({ heading: str(p.heading, PAGE_LIMITS.heading), items: titled(p.items, [['quote', 'textarea', PAGE_LIMITS.text], ['author', 'text', 80]]) }),
  },
  faq: {
    label: 'Frequently asked questions', group: 'Trust',
    description: 'Questions and answers that open one at a time.',
    fields: [textF('heading', 'Section heading'), { key: 'items', label: 'Questions', kind: 'list', itemLabel: 'question', fields: [textF('question', 'Question', 200), areaF('answer', 'Answer', 1500)] }],
    normalize: (p) => ({ heading: str(p.heading, PAGE_LIMITS.heading), items: titled(p.items, [['question', 'text', 200], ['answer', 'textarea', 1500]]) }),
  },
  contact_details: {
    label: 'Contact details', group: 'Contact',
    description: 'Call, WhatsApp and email buttons and your address, from Design and content.',
    fields: [textF('heading', 'Section heading')],
    normalize: (p) => ({ heading: str(p.heading, PAGE_LIMITS.heading) }),
  },
  contact_form: {
    label: 'Contact form', group: 'Contact',
    description: 'A form that sends enquiries (and appointment requests, if turned on) to your Enquiries inbox.',
    fields: [textF('heading', 'Form title')],
    normalize: (p) => ({ heading: str(p.heading, PAGE_LIMITS.heading) }),
  },
  hours: {
    label: 'Operating hours', group: 'Contact',
    description: 'Your opening hours and whether you are open now, from Design and content.',
    fields: [textF('heading', 'Section heading')],
    normalize: (p) => ({ heading: str(p.heading, PAGE_LIMITS.heading) }),
  },
  location: {
    label: 'Location and directions', group: 'Contact',
    description: 'Your address with a directions link, and optional extra notes (parking, landmarks, other branches).',
    fields: [textF('heading', 'Section heading'), areaF('note', 'Extra notes (optional)', 1500)],
    normalize: (p) => ({ heading: str(p.heading, PAGE_LIMITS.heading), note: multiline(p.note, 1500) }),
  },
  cta: {
    label: 'Call to action', group: 'Introduce',
    description: 'A short message with one clear button.',
    fields: [textF('heading', 'Heading'), areaF('text', 'Text'), textF('buttonLabel', 'Button text', 40), linkF('buttonHref', 'Button destination')],
    normalize: (p) => ({ heading: str(p.heading, PAGE_LIMITS.heading), text: multiline(p.text, PAGE_LIMITS.text), buttonLabel: str(p.buttonLabel, 40), buttonHref: safeLink(p.buttonHref) }),
  },
}
export const SECTION_TYPE_KEYS = Object.keys(SECTION_TYPES)

export function normalizeSection(raw) {
  const type = raw?.type
  const def = SECTION_TYPES[type]
  if (!def) return null
  const props = raw?.props && typeof raw.props === 'object' && !Array.isArray(raw.props) ? raw.props : {}
  return { id: ID.test(raw?.id || '') ? raw.id : newId('s'), type, hidden: raw?.hidden === true, props: def.normalize(props) }
}

export function newSection(type, props = {}) {
  return normalizeSection({ id: newId('s'), type, props })
}

export function normalizePage(raw) {
  if (!raw || typeof raw !== 'object') return null
  const title = str(raw.title, PAGE_LIMITS.title)
  if (!title) return null
  const slug = str(raw.slug, 48).toLowerCase()
  return {
    id: ID.test(raw.id || '') ? raw.id : newId('p'),
    title,
    slug,
    isHome: raw.isHome === true,
    status: raw.status === 'draft' ? 'draft' : 'published',
    showInNav: raw.showInNav !== false,
    showInFooter: raw.showInFooter === true,
    seo: { title: str(raw.seo?.title, PAGE_LIMITS.seoTitle), description: str(raw.seo?.description, PAGE_LIMITS.seoDescription) },
    sections: list(raw.sections, normalizeSection, PAGE_LIMITS.sections),
  }
}

// null means "this website has not been turned into pages": sitePages() supplies the single legacy home page.
export function normalizePages(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null
  return list(raw, normalizePage, PAGE_LIMITS.pages)
}

export function normalizeNavigation(raw) {
  const n = raw && typeof raw === 'object' ? raw : {}
  return { showShop: n.showShop !== false, shopLabel: str(n.shopLabel, 30) || 'Shop', footerShop: n.footerShop !== false }
}

export function normalizeRedirects(raw) {
  return list(raw, (r) => {
    const from = str(r?.from, 48).toLowerCase()
    const to = str(r?.to, 48).toLowerCase()
    return PAGE_SLUG_PATTERN.test(from) && (to === '' || PAGE_SLUG_PATTERN.test(to)) && from !== to ? { from, to } : null
  }, PAGE_LIMITS.redirects)
}

// The one home page a site without pages renders: its template's full layout.
export const LEGACY_HOME = Object.freeze({
  id: 'home', title: 'Home', slug: 'home', isHome: true, status: 'published', showInNav: true, showInFooter: false,
  seo: { title: '', description: '' }, sections: [{ id: 's_template', type: 'template_home', hidden: false, props: {} }],
})

export const sitePages = (content) => (content?.pages?.length ? content.pages : [LEGACY_HOME])
export const homePage = (pages) => pages.find((p) => p.isHome) || pages[0] || null

// Problems that stop a save (the database raises the same ones). Returns plain sentences.
export function pagesProblems(pages) {
  if (!pages) return []
  const problems = []
  if (pages.length > PAGE_LIMITS.pages) problems.push(`A website can have at most ${PAGE_LIMITS.pages} pages.`)
  const homes = pages.filter((p) => p.isHome)
  if (homes.length !== 1) problems.push('Choose exactly one home page.')
  else if (homes[0].status !== 'published') problems.push('The home page must be live. Make another page the home page before hiding this one.')
  const seen = new Map()
  for (const p of pages) {
    if (!PAGE_SLUG_PATTERN.test(p.slug)) problems.push(`"${p.title}": the address must be lowercase letters, numbers or hyphens (up to 48).`)
    else if (RESERVED_PAGE_SLUGS.includes(p.slug)) problems.push(`"${p.title}": /${p.slug} is used by the website itself. Choose another address.`)
    else if (seen.has(p.slug)) problems.push(`"${p.title}" and "${seen.get(p.slug)}" have the same address /${p.slug}.`)
    seen.set(p.slug, p.title)
    if (p.sections.length > PAGE_LIMITS.sections) problems.push(`"${p.title}" has more than ${PAGE_LIMITS.sections} sections.`)
  }
  return problems
}

// What a visitor can open: published pages only, in navigation order.
export const livePages = (pages) => pages.filter((p) => p.status === 'published')

// Where a page lives on the site: the home page at "/", every other page at "/<slug>".
export const pagePath = (page) => (page?.isHome ? '/' : `/${page?.slug || ''}`)

// Finds the page for a path segment ('' for the home page), following a redirect from a renamed page.
export function resolvePage(content, slug, { includeDrafts = false } = {}) {
  const pages = sitePages(content)
  const visible = includeDrafts ? pages : livePages(pages)
  const s = String(slug || '').toLowerCase()
  if (!s) return { page: homePage(visible) }
  const page = visible.find((p) => p.slug === s)
  if (page) return page.isHome ? { redirect: '' } : { page }
  const redirect = (content?.redirects || []).find((r) => r.from === s)
  if (redirect && (redirect.to === '' || visible.some((p) => p.slug === redirect.to))) return { redirect: redirect.to }
  return { page: null }
}

// Header and footer links, in page order. The shop is a built-in page with its own switch.
export function navigationLinks(content, where = 'header') {
  const nav = normalizeNavigation(content?.navigation)
  const pages = livePages(sitePages(content))
  const links = pages.filter((p) => (where === 'header' ? p.showInNav : p.showInFooter)).map((p) => ({ key: p.id, label: p.title, href: pagePath(p) }))
  const shop = where === 'header' ? nav.showShop : nav.footerShop
  if (shop && content?.products?.show !== false) {
    const at = links.length && pages[0]?.isHome && links[0].href === '/' ? 1 : 0
    links.splice(at, 0, { key: 'shop', label: nav.shopLabel, href: '/shop' })
  }
  return links
}

// ── Editing helpers (pure; the editor saves the result through save_website_draft) ─────────────────────────────────

const page = (title, slug, sections, extra = {}) => ({ id: newId('p'), title, slug, isHome: false, status: 'published', showInNav: true, showInFooter: false, seo: { title: '', description: '' }, sections: sections.map((s) => newSection(s.type, s.props)), ...extra })

// Page suggestions. Each one is a starting point the owner edits; none is compulsory.
export const SUGGESTED_PAGES = [
  { key: 'about', title: 'About us', make: () => page('About us', 'about', [{ type: 'about', props: { heading: 'About us' } }, { type: 'features', props: { heading: 'Why choose us' } }, { type: 'testimonials', props: { heading: 'What our customers say' } }]) },
  { key: 'contact', title: 'Contact us', make: () => page('Contact us', 'contact', [{ type: 'contact_details', props: { heading: 'Contact us' } }, { type: 'hours', props: { heading: 'Opening hours' } }, { type: 'contact_form', props: { heading: 'Send us a message' } }, { type: 'location', props: { heading: 'Find us' } }]) },
  { key: 'categories', title: 'Categories', make: () => page('Categories', 'shop-by-category', [{ type: 'categories', props: { heading: 'Shop by category' } }, { type: 'product_grid', props: { heading: 'New arrivals', sort: 'newest', limit: 8 } }]) },
  { key: 'faq', title: 'Frequently asked questions', make: () => page('FAQ', 'faq', [{ type: 'faq', props: { heading: 'Frequently asked questions' } }], { showInNav: false, showInFooter: true }) },
  { key: 'delivery', title: 'Delivery and returns policy', make: () => page('Delivery and returns', 'delivery-and-returns', [{ type: 'text', props: { heading: 'Delivery and returns' } }], { showInNav: false, showInFooter: true }) },
  { key: 'privacy', title: 'Privacy policy', make: () => page('Privacy policy', 'privacy', [{ type: 'text', props: { heading: 'Privacy policy' } }], { showInNav: false, showInFooter: true }) },
  { key: 'terms', title: 'Terms and conditions', make: () => page('Terms and conditions', 'terms', [{ type: 'text', props: { heading: 'Terms and conditions' } }], { showInNav: false, showInFooter: true }) },
  { key: 'services', title: 'Our services', make: () => page('Our services', 'services', [{ type: 'features', props: { heading: 'Our services' } }, { type: 'cta', props: { heading: 'Have a question?', buttonLabel: 'Contact us', buttonHref: '/contact' } }]) },
  { key: 'promotions', title: 'Promotions', make: () => page('Promotions', 'promotions', [{ type: 'promo_banner', props: { heading: 'This month\'s offers' } }, { type: 'product_grid', props: { heading: 'On offer', limit: 12 } }]) },
  { key: 'locations', title: 'Branch locations', make: () => page('Our branches', 'branches', [{ type: 'location', props: { heading: 'Our branches' } }, { type: 'hours', props: { heading: 'Opening hours' } }]) },
]

// Turns a single-page website into pages: the current home page (its template layout, unchanged) plus About and Contact.
export function startPages() {
  const home = { ...structuredClone(LEGACY_HOME), id: newId('p'), sections: [newSection('template_home')] }
  return [home, SUGGESTED_PAGES[0].make(), SUGGESTED_PAGES[1].make()]
}

export function customPage(title, pages) {
  const base = pageSlugFrom(title) || 'page'
  return page(title, uniqueSlug(base, pages), [{ type: 'text', props: { heading: title } }])
}

export function uniqueSlug(base, pages, exceptId = null) {
  const taken = new Set((pages || []).filter((p) => p.id !== exceptId).map((p) => p.slug).concat(RESERVED_PAGE_SLUGS))
  let slug = (base || 'page').slice(0, 44)
  for (let i = 2; taken.has(slug); i += 1) slug = `${base.slice(0, 44)}-${i}`
  return slug
}

export const moveItem = (items, index, delta) => {
  const to = index + delta
  if (to < 0 || to >= items.length) return items
  const next = [...items]
  const [x] = next.splice(index, 1)
  next.splice(to, 0, x)
  return next
}

export function duplicateSection(sections, index) {
  const copy = { ...structuredClone(sections[index]), id: newId('s') }
  return [...sections.slice(0, index + 1), copy, ...sections.slice(index + 1)]
}

export function setHomePage(pages, id) {
  return pages.map((p) => ({ ...p, isHome: p.id === id, status: p.id === id ? 'published' : p.status }))
}

// Deleting the home page is refused: another page must become the home page first.
export function deletePage(pages, id) {
  const target = pages.find((p) => p.id === id)
  if (!target) return { pages }
  if (target.isHome) return { pages, error: 'This is your home page. Make another page the home page before deleting it.' }
  return { pages: pages.filter((p) => p.id !== id) }
}

// Renaming the address of a page that is live adds a redirect from the old address, so shared links keep working.
export function renamePageSlug(content, id, nextSlug) {
  const pages = content.pages || []
  const target = pages.find((p) => p.id === id)
  if (!target || target.slug === nextSlug) return content
  const redirects = (content.redirects || []).filter((r) => r.from !== nextSlug)
  const withRedirect = target.status === 'published' && PAGE_SLUG_PATTERN.test(target.slug)
    ? [...redirects.filter((r) => r.from !== target.slug), { from: target.slug, to: target.isHome ? '' : nextSlug }]
    : redirects
  // earlier redirects that pointed at the old address now point at the new one
  const repointed = withRedirect.map((r) => (r.to === target.slug ? { ...r, to: nextSlug } : r)).filter((r) => r.from !== r.to)
  return { ...content, pages: pages.map((p) => (p.id === id ? { ...p, slug: nextSlug } : p)), redirects: repointed.slice(-PAGE_LIMITS.redirects) }
}
