// The business website content model, shared by the CareHub editor and the CareFind public site.
//
// Content is typed by the business and served to the public, so everything here is defensive: every string is trimmed
// and capped, every list is capped, colours must be #rrggbb, and every link or image must be https (no javascript:,
// data: or http: URLs can reach an href or src). The database checks the shape again on save (size cap, revision,
// slug) and on publish (an about text and a contact), so the client rules are a convenience, never the only gate.
//
// Kept free of React so it can be unit tested and imported by non-UI code.
import { normalizeDesign, sampleTextLeft } from './designs.js'
import { normalizeNavigation, normalizePages, normalizeRedirects, pagesProblems } from './pages.js'

export const TEMPLATE_KEYS = ['manufacturer', 'pharmacy', 'hospital', 'cosmetics', 'general']

// Mirrors website_templates.sections (carehub_20270335). The editor shows a section's fields only when the chosen
// template has it; the templates render only these.
export const TEMPLATE_SECTIONS = {
  manufacturer: ['hero', 'about', 'portfolio', 'certifications', 'capabilities', 'distribution', 'products', 'promotions', 'testimonials', 'contact'],
  pharmacy: ['hero', 'hours', 'services', 'products', 'promotions', 'health_tips', 'testimonials', 'reviews', 'contact'],
  hospital: ['emergency', 'hero', 'departments', 'team', 'appointments', 'insurance', 'facilities', 'products', 'testimonials', 'reviews', 'contact'],
  cosmetics: ['hero', 'collections', 'products', 'concerns', 'promotions', 'testimonials', 'reviews', 'social', 'contact'],
  general: ['hero', 'about', 'services', 'products', 'promotions', 'testimonials', 'contact'],
}

export const SECTION_LABELS = {
  hero: 'Banner', about: 'About', hours: 'Opening hours', services: 'Services', products: 'Products', promotions: 'Promotions',
  health_tips: 'Health tips', testimonials: 'Testimonials', reviews: 'CareFind reviews', contact: 'Contact and location',
  emergency: 'Emergency line', departments: 'Departments and specialties', team: 'Care team', appointments: 'Appointment requests',
  insurance: 'Insurance and HMOs accepted', facilities: 'Facilities', portfolio: 'Product ranges', certifications: 'Certifications and registrations',
  capabilities: 'Capabilities', distribution: 'Distribution network', collections: 'Collections', concerns: 'Shop by concern', social: 'Social links',
}

// Which template a business type starts with. Anything unknown gets the general template.
const SUGGESTED = {
  pharmacy: 'pharmacy', hospital: 'hospital', clinic: 'hospital', laboratory: 'hospital', manufacturer_importer: 'manufacturer',
  wholesale: 'manufacturer', cosmetics: 'cosmetics', aesthetic: 'cosmetics', spa: 'cosmetics',
}
export const suggestTemplate = (businessType) => SUGGESTED[businessType] || 'general'

export const DEFAULT_COLORS = {
  manufacturer: { primaryColor: '#1e3a5f', accentColor: '#c2410c' },
  pharmacy: { primaryColor: '#0e6f5a', accentColor: '#d97706' },
  hospital: { primaryColor: '#1d4ed8', accentColor: '#dc2626' },
  cosmetics: { primaryColor: '#9d174d', accentColor: '#b45309' },
  general: { primaryColor: '#0e6f5a', accentColor: '#2563eb' },
}

export const DAYS = [
  ['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday'],
]

export const LIMITS = { short: 80, title: 120, text: 600, long: 2400, list: 24, tags: 40 }

const HEX = /^#[0-9a-f]{6}$/i
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

const str = (v, max = LIMITS.title) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const list = (v, fn, max = LIMITS.list) => (Array.isArray(v) ? v.map(fn).filter(Boolean).slice(0, max) : [])

export const safeColor = (v, fallback) => (typeof v === 'string' && HEX.test(v.trim()) ? v.trim().toLowerCase() : fallback)

// https only: an image or link a business types can never become a script URL, a data URL or a mixed-content request.
export function safeUrl(v) {
  if (typeof v !== 'string' || !v.trim()) return ''
  try {
    const u = new URL(v.trim())
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : ''
  } catch {
    return ''
  }
}

const phone = (v) => str(v, 32).replace(/[^\d+\s()-]/g, '')
export const telHref = (v) => {
  const d = String(v || '').replace(/[^\d+]/g, '')
  return d.length >= 7 ? `tel:${d}` : ''
}
// A Nigerian local number (0803...) becomes international (234803...) for wa.me.
export function whatsappHref(v) {
  let d = String(v || '').replace(/\D/g, '')
  if (d.length === 11 && d.startsWith('0')) d = `234${d.slice(1)}`
  return d.length >= 10 ? `https://wa.me/${d}` : ''
}
export const mailHref = (v) => (EMAIL.test(String(v || '').trim()) ? `mailto:${String(v).trim()}` : '')
export const mapHref = (contact) => {
  const own = safeUrl(contact?.mapUrl)
  if (own) return own
  const q = [contact?.address, contact?.city, contact?.state].filter(Boolean).join(', ')
  return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : ''
}

const item = (x) => {
  const title = str(x?.title)
  return title ? { title, description: str(x?.description, LIMITS.text), imageUrl: safeUrl(x?.imageUrl) } : null
}
const tag = (x) => str(typeof x === 'string' ? x : x?.title, LIMITS.short) || null

function hoursOf(v) {
  const out = {}
  for (const [key] of DAYS) {
    const d = v?.[key] || {}
    const open = TIME.test(d.open) ? d.open : ''
    const close = TIME.test(d.close) ? d.close : ''
    out[key] = { closed: !!d.closed || !open || !close, open, close }
  }
  out.note = str(v?.note, LIMITS.text)
  return out
}

// The cleaned content: what the editor saves and what both apps render. Unknown keys are dropped.
export function normalizeContent(raw, template = 'general') {
  const c = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const colors = DEFAULT_COLORS[template] || DEFAULT_COLORS.general
  return {
    branding: {
      primaryColor: safeColor(c.branding?.primaryColor, colors.primaryColor),
      accentColor: safeColor(c.branding?.accentColor, colors.accentColor),
      logoUrl: safeUrl(c.branding?.logoUrl),
      coverUrl: safeUrl(c.branding?.coverUrl),
      banners: list(c.branding?.banners, (b) => {
        const imageUrl = safeUrl(b?.imageUrl)
        return imageUrl ? { imageUrl, title: str(b?.title), subtitle: str(b?.subtitle, LIMITS.text) } : null
      }, 6),
    },
    about: {
      headline: str(c.about?.headline),
      tagline: str(c.about?.tagline, LIMITS.text),
      description: str(c.about?.description, LIMITS.long),
      established: str(c.about?.established, 4).replace(/\D/g, ''),
    },
    contact: {
      phone: phone(c.contact?.phone),
      whatsapp: phone(c.contact?.whatsapp),
      email: EMAIL.test(str(c.contact?.email)) ? str(c.contact?.email) : '',
      address: str(c.contact?.address, LIMITS.text),
      city: str(c.contact?.city, LIMITS.short),
      state: str(c.contact?.state, LIMITS.short),
      mapUrl: safeUrl(c.contact?.mapUrl),
    },
    hours: hoursOf(c.hours),
    services: list(c.services, item),
    products: { show: c.products?.show !== false, title: str(c.products?.title, LIMITS.short) },
    promotions: list(c.promotions, (p) => {
      const title = str(p?.title)
      if (!title) return null
      return { title, body: str(p?.body, LIMITS.text), startsOn: DATE.test(p?.startsOn) ? p.startsOn : '', endsOn: DATE.test(p?.endsOn) ? p.endsOn : '' }
    }, 6),
    testimonials: list(c.testimonials, (t) => {
      const quote = str(t?.quote, LIMITS.text)
      return quote ? { quote, author: str(t?.author, LIMITS.short) } : null
    }, 12),
    showReviews: c.showReviews === true,
    enquiries: { enabled: c.enquiries?.enabled !== false, appointments: c.enquiries?.appointments === true },
    emergency: { phone: phone(c.emergency?.phone), note: str(c.emergency?.note, LIMITS.text) },
    departments: list(c.departments, item),
    team: list(c.team, (m) => {
      const name = str(m?.name)
      return name ? { name, role: str(m?.role), imageUrl: safeUrl(m?.imageUrl) } : null
    }),
    insurance: list(c.insurance, tag, LIMITS.tags),
    facilities: list(c.facilities, tag, LIMITS.tags),
    portfolio: list(c.portfolio, item, 12),
    certifications: list(c.certifications, item, 12),
    capabilities: list(c.capabilities, item, 12),
    distribution: { regions: list(c.distribution?.regions, tag, LIMITS.tags), note: str(c.distribution?.note, LIMITS.text) },
    collections: list(c.collections, (x) => {
      const base = item(x)
      return base ? { ...base, category: str(x?.category, LIMITS.short) } : null
    }, 12),
    concerns: list(c.concerns, tag, LIMITS.tags),
    health_tips: list(c.health_tips, (t) => {
      const title = str(t?.title)
      return title ? { title, body: str(t?.body, LIMITS.text) } : null
    }, 6),
    social: {
      instagram: safeUrl(c.social?.instagram), facebook: safeUrl(c.social?.facebook),
      tiktok: safeUrl(c.social?.tiktok), x: safeUrl(c.social?.x), youtube: safeUrl(c.social?.youtube),
    },
    seo: { description: str(c.seo?.description, 160) },
    // The look chosen in the template gallery (designs.js): only known template ids and token values survive.
    design: normalizeDesign(c.design),
    // Multi-page websites (pages.js). null: a site from before pages, rendered as one home page with its template layout.
    pages: normalizePages(c.pages),
    navigation: normalizeNavigation(c.navigation),
    redirects: normalizeRedirects(c.redirects),
  }
}

// A starting draft for a business that has no website yet: its own name, contact details and template colours.
export function starterContent(template, business = {}) {
  return normalizeContent({
    about: { headline: business.name || '', description: business.description || '' },
    contact: {
      phone: business.phone, whatsapp: business.whatsapp, email: business.email,
      address: business.address, city: business.city, state: business.state,
    },
    hours: Object.fromEntries(DAYS.map(([k]) => [k, k === 'sun' ? { closed: true } : { open: '08:00', close: '20:00' }])),
    enquiries: { enabled: true, appointments: template === 'hospital' },
    showReviews: template !== 'manufacturer',
  }, template)
}

// The same rules publish_website enforces, shown before the owner presses Publish, plus one the editor adds: sample text
// from a template must be replaced first.
export function publishProblems(content) {
  const c = normalizeContent(content)
  const problems = []
  if (!c.about.headline && !c.about.description) problems.push('Add a headline or a description in About.')
  if (!c.contact.phone && !c.contact.email && !c.contact.whatsapp) problems.push('Add a phone number, WhatsApp number or email address.')
  const samples = sampleTextLeft(c)
  if (samples.length) problems.push(`Replace the sample text in ${samples.join(', ')} with your own before publishing.`)
  problems.push(...pagesProblems(c.pages))
  return problems
}

// Promotions within their dates (inclusive), in the business's timezone.
export function activePromotions(promotions, today = todayIn('Africa/Lagos')) {
  return (promotions || []).filter((p) => (!p.startsOn || p.startsOn <= today) && (!p.endsOn || p.endsOn >= today))
}

function partsIn(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(date).reduce((a, p) => ({ ...a, [p.type]: p.value }), {})
  return parts
}
export const todayIn = (timeZone, now = new Date()) => {
  const p = partsIn(now, timeZone)
  return `${p.year}-${p.month}-${p.day}`
}

// "Open now · closes 20:00" or "Closed · opens Tue 08:00", from the hours in the business's timezone (Lagos by default:
// a visitor abroad sees the shop's own hours). Overnight hours (22:00–06:00) are open across midnight.
export function openState(hours, now = new Date(), timeZone = 'Africa/Lagos') {
  const h = hoursOf(hours)
  if (DAYS.every(([k]) => h[k].closed)) return null
  const p = partsIn(now, timeZone)
  const idx = DAYS.findIndex(([k]) => k === p.weekday.toLowerCase().slice(0, 3))
  const minutes = Number(p.hour) * 60 + Number(p.minute)
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))
  const today = h[DAYS[idx][0]]
  const yesterday = h[DAYS[(idx + 6) % 7][0]]
  if (!yesterday.closed && toMin(yesterday.close) < toMin(yesterday.open) && minutes < toMin(yesterday.close)) {
    return { open: true, label: `Open now · closes ${yesterday.close}` }
  }
  if (!today.closed) {
    const o = toMin(today.open)
    const c = toMin(today.close)
    const overnight = c < o
    if (minutes >= o && (overnight || minutes < c)) return { open: true, label: `Open now · closes ${today.close}` }
    if (minutes < o) return { open: false, label: `Closed · opens today ${today.open}` }
  }
  for (let i = 1; i <= 7; i += 1) {
    const [key, name] = DAYS[(idx + i) % 7]
    if (!h[key].closed) return { open: false, label: `Closed · opens ${i === 1 ? 'tomorrow' : name} ${h[key].open}` }
  }
  return null
}

export const formatNaira = (kobo) => {
  const n = Number(kobo || 0) / 100
  return `₦${n.toLocaleString('en-NG', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`
}

export const AVAILABILITY_LABELS = { in_stock: 'In stock', low_stock: 'Only a few left', out_of_stock: 'Out of stock' }

// Black or white text, whichever reads on the business's colour (WCAG relative luminance).
export function readableOn(hex) {
  const c = safeColor(hex, '#0e6f5a').slice(1)
  const lum = [0, 2, 4].map((i) => {
    const v = parseInt(c.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  const L = 0.2126 * lum[0] + 0.7152 * lum[1] + 0.0722 * lum[2]
  return L > 0.4 ? '#111827' : '#ffffff'
}

// The enquiry kinds a template offers (website_enquiries.kind).
export function enquiryKinds(template, content) {
  const kinds = [['enquiry', 'General enquiry']]
  if (template === 'manufacturer') kinds.push(['quote', 'Request a quote'], ['distributor', 'Become a distributor'])
  if (template === 'hospital' || content?.enquiries?.appointments) kinds.unshift(['appointment', 'Appointment request'])
  return kinds
}

export const isAppointment = (kind) => kind === 'appointment'

// Checks an enquiry before it is sent (submit_website_enquiry checks again and rate-limits).
export function enquiryProblems(form) {
  const errors = {}
  if (!str(form?.name)) errors.name = 'Enter your name.'
  const email = str(form?.email)
  const ph = str(form?.phone)
  if (!email && !ph) errors.contact = 'Enter an email address or a phone number so the business can reply.'
  if (email && !EMAIL.test(email)) errors.email = 'Enter a valid email address.'
  if (ph && ph.replace(/\D/g, '').length < 7) errors.phone = 'Enter a valid phone number.'
  if (!str(form?.message, LIMITS.long)) errors.message = 'Enter a message.'
  if (form?.preferredDate && !DATE.test(form.preferredDate)) errors.preferredDate = 'Choose a valid date.'
  return errors
}
