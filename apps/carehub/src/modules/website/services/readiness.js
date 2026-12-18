// Website readiness: what a business still has to do before its website can go live and take orders, read from what
// the database holds (the saved website row, the products published to the website channel, the Online Store
// application) and from the draft on screen. Pure, so the checklist, the setup wizard and the tests share one rule.
//
// Two kinds of item:
//   required    publish_website refuses without it (a saved draft, a valid web address, about text, a way to contact
//               the business). These mirror the database rules; the database still checks them on publish.
//   recommended the site works without it but sells or reads worse (logo, location, hours, products, SEO text).
// Each item names where it is fixed: a tab of the website builder or a page elsewhere in CareHub.
import { DEFAULT_COLORS, TEMPLATE_SECTIONS, normalizeContent, publishProblems } from '@care-ecosystem/shared-website'
import { slugProblem } from './websiteService'

export const COMMERCE_PRODUCTS_PATH = '/dashboard/ecommerce?section=products'
export const COMMERCE_SETTINGS_PATH = '/dashboard/ecommerce?section=settings'

// `website`   the saved business_websites row (null before the first save)
// `form`      { template, slug, content } on screen
// `dirty`     unsaved edits exist
// `websiteProductCount`  listings published on the website channel and Active (product_publications)
// `storeApproved`        the Online Store application is Approved (ecommerce_applications)
export function websiteReadiness({ website = null, form, dirty = false, websiteProductCount = 0, storeApproved = false }) {
  const template = form?.template || website?.template || 'general'
  const content = normalizeContent(form?.content ?? website?.draft, template)
  const sections = new Set(TEMPLATE_SECTIONS[template] || TEMPLATE_SECTIONS.general)
  const slug = form?.slug ?? website?.slug ?? ''
  const contentProblems = publishProblems(content)
  const hasAbout = !!(content.about.headline || content.about.description)
  const hasContact = !!(content.contact.phone || content.contact.email || content.contact.whatsapp)
  const hasLocation = !!(content.contact.address || content.contact.city)
  const hasHours = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].some((d) => !content.hours[d].closed)
  const published = website?.status === 'published'
  const domain = website?.custom_domain || ''
  const domainStatus = website?.custom_domain_status || 'none'

  const items = [
    {
      key: 'template', label: 'Choose a design', required: true, done: !!template,
      detail: 'A template laid out for your kind of business.', fix: { tab: 'design' },
    },
    {
      key: 'about', label: 'Describe your business', required: true, done: hasAbout,
      detail: hasAbout ? 'Your headline and description are in.' : 'Add a headline or a description.', fix: { tab: 'design', field: 'about' },
    },
    {
      key: 'contact', label: 'Add a way to contact you', required: true, done: hasContact,
      detail: hasContact ? 'Visitors can call, message or email you.' : 'Add a phone number, WhatsApp number or email address.', fix: { tab: 'design', field: 'contact' },
    },
    {
      key: 'address', label: 'Choose your web address', required: true, done: !slugProblem(slug),
      detail: slugProblem(slug) || `Your site will be at /site/${slug}.`, fix: { tab: 'publish' },
    },
    {
      key: 'saved', label: 'Save your website', required: true, done: !!website && !dirty,
      detail: !website ? 'Nothing is saved yet.' : dirty ? 'You have unsaved changes.' : 'Everything on screen is saved.', fix: { action: 'save' },
    },
    {
      key: 'logo', label: 'Add your logo', required: false, done: !!content.branding.logoUrl,
      detail: 'Shown in the header of every page.', fix: { tab: 'design', field: 'brand' },
    },
    {
      key: 'location', label: 'Add your address', required: false, done: hasLocation,
      detail: 'Helps nearby customers find and trust you.', fix: { tab: 'design', field: 'contact' },
    },
    ...(sections.has('hours') ? [{
      key: 'hours', label: 'Set your opening hours', required: false, done: hasHours,
      detail: hasHours ? 'Visitors see when you are open.' : 'Every day is marked closed.', fix: { tab: 'design', field: 'hours' },
    }] : []),
    {
      key: 'store', label: 'Get your Online Store approved', required: false, done: storeApproved,
      detail: storeApproved ? 'Customers can order and pay on your website.' : 'Until it is approved your website shows information only; no products can be ordered.',
      fix: { href: COMMERCE_SETTINGS_PATH },
    },
    {
      key: 'products', label: 'Publish products to your website', required: false, done: websiteProductCount > 0,
      detail: websiteProductCount > 0 ? `${websiteProductCount} product${websiteProductCount === 1 ? '' : 's'} on your website.` : 'No product is published to the website channel yet.',
      fix: { href: COMMERCE_PRODUCTS_PATH },
    },
    {
      key: 'seo', label: 'Write a search engine description', required: false, done: !!content.seo.description,
      detail: 'Up to 160 characters shown in search results.', fix: { tab: 'design', field: 'seo' },
    },
    {
      key: 'published', label: 'Publish your website', required: false, done: published,
      detail: published ? 'Your website is live.' : 'Publishing makes the saved version public.', fix: { tab: 'publish' },
    },
    ...(domain ? [{
      key: 'domain', label: 'Custom domain verified', required: false, done: domainStatus === 'verified',
      detail: domainStatus === 'verified' ? `${domain} is live.` : domainStatus === 'failed' ? `${domain} could not be verified. Check the DNS records.` : `${domain} is waiting for the platform team to verify it.`,
      fix: { tab: 'publish' },
    }] : []),
  ]

  const required = items.filter((i) => i.required)
  const missingRequired = required.filter((i) => !i.done)
  const done = items.filter((i) => i.done).length
  return {
    items,
    done,
    total: items.length,
    canPublish: missingRequired.length === 0 && contentProblems.length === 0,
    // the first thing standing between the owner and Publish, in the words publish_website would use
    blocker: missingRequired[0]?.detail || contentProblems[0] || null,
    missingRequired,
  }
}

// The steps of the guided setup, in order. Each step is done when its required items are.
export const SETUP_STEPS = [
  { key: 'design', label: 'Design', items: ['template'] },
  { key: 'business', label: 'Business information', items: ['about', 'contact'] },
  { key: 'products', label: 'Products and services', items: [] },
  { key: 'preview', label: 'Preview', items: [] },
  { key: 'publish', label: 'Publish', items: ['address', 'saved'] },
]

export function stepComplete(step, readiness) {
  return step.items.every((k) => readiness.items.find((i) => i.key === k)?.done)
}

// Templates in the order a business should see them: those made for its business type first (website_templates
// .business_types), then the one suggested by the shared content model, then the rest in the database's order.
export function orderTemplates(templates, businessType, suggested) {
  const rank = (t) => {
    if (businessType && Array.isArray(t.business_types) && t.business_types.includes(businessType)) return 0
    if (t.key === suggested) return 1
    return 2
  }
  return templates.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i).map(({ t }) => ({ ...t, recommended: rank(t) < 2 }))
}

// The content after switching template: everything typed is kept. The colours follow the new template only while they
// are still the old template's defaults (a business's own colours are never replaced), and a hospital template turns
// appointment requests on.
export function applyTemplateToContent(content, fromTemplate, toTemplate) {
  const was = DEFAULT_COLORS[fromTemplate]
  const untouched = content.branding.primaryColor === was?.primaryColor && content.branding.accentColor === was?.accentColor
  return {
    ...content,
    branding: untouched ? { ...content.branding, ...DEFAULT_COLORS[toTemplate] } : content.branding,
    enquiries: { ...content.enquiries, appointments: toTemplate === 'hospital' || content.enquiries.appointments },
  }
}

// What applying a template does to the content on screen, said before the owner applies it. Content is never
// deleted: a section the new template does not show is kept in the draft and comes back with a template that has it.
export function templateChangeSummary(fromTemplate, toTemplate) {
  const from = new Set(TEMPLATE_SECTIONS[fromTemplate] || TEMPLATE_SECTIONS.general)
  const to = new Set(TEMPLATE_SECTIONS[toTemplate] || TEMPLATE_SECTIONS.general)
  return {
    added: [...to].filter((s) => !from.has(s)),
    hidden: [...from].filter((s) => !to.has(s)),
  }
}
