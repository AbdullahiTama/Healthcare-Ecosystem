// Business websites (Part B): the shared content model and templates, the CareHub repository and service, and the
// editor page. The database side (permissions, publishing, public catalogue) is covered by
// apps/carefind/src/test/carehub-platform/businessWebsites.db.test.js.
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { mount, byRole, queryByRole, allByRole, byLabel, byText, allByText, hasText, click, type, waitFor } from '../../../test/dom'
import {
  WebsiteRenderer, normalizeContent, safeUrl, publishProblems, openState, whatsappHref, enquiryProblems, activePromotions, readableOn,
  starterContent, suggestTemplate, registerTemplate, getTemplate, WEBSITE_DESIGNS, TEMPLATE_KEYS, TEMPLATE_SECTIONS, applyDesign, designVars,
  filterDesigns, getDesign, normalizeDesign, sampleTextLeft,
} from '@care-ecosystem/shared-website'
import { previewCatalogue, slugFromName, slugProblem, websiteStatus, domainProblem, websiteErrorMessage, previousDesign, rememberPreviousDesign } from '../services/websiteService'
import Website from '../Website'
import { theme } from '../../../styles/theme'
import SitePreview, { previewFit } from '../components/SitePreview'

const ITEM = (o = {}) => ({ listing_id: 'l1', product_id: 'p1', name: 'Panadol 500mg', generic_name: 'Paracetamol', category: 'Pain relief', price_kobo: 55000, availability: 'in_stock', max_order_qty: 10, images: ['https://cdn.example/p.jpg'], ...o })
const CAT = { items: [ITEM(), ITEM({ listing_id: 'l2', name: 'Zinc', availability: 'out_of_stock', max_order_qty: 0, images: [] })], categories: ['Pain relief', 'Vitamins'], total: 2 }
const CONTENT = { about: { headline: 'Care you trust', description: 'Since 1999' }, contact: { phone: '08030000001', email: 'hi@kemi.ng' }, services: [{ title: 'BP checks' }] }

describe('content model', () => {
  it('accepts only https links and images', () => {
    expect(safeUrl('https://cdn.example/a.png')).toBe('https://cdn.example/a.png')
    for (const bad of ['javascript:alert(1)', 'data:image/png;base64,xx', 'http://cdn.example/a.png', 'https://user:pw@x.com/a', '//x.com/a', 'nonsense']) expect(safeUrl(bad)).toBe('')
    const c = normalizeContent({ branding: { logoUrl: 'javascript:alert(1)', primaryColor: 'red; background:url(x)' }, social: { instagram: 'javascript:x' } }, 'pharmacy')
    expect(c.branding.logoUrl).toBe('')
    expect(c.branding.primaryColor).toBe('#0e6f5a')
    expect(c.social.instagram).toBe('')
  })
  it('caps text and lists and drops unknown keys', () => {
    const c = normalizeContent({ about: { headline: 'x'.repeat(500) }, services: Array.from({ length: 40 }, (_, i) => ({ title: `S${i}` })), evil: { a: 1 } })
    expect(c.about.headline).toHaveLength(120)
    expect(c.services).toHaveLength(24)
    expect(c).not.toHaveProperty('evil')
  })
  it('mirrors the publish rules', () => {
    expect(publishProblems({})).toHaveLength(2)
    expect(publishProblems(CONTENT)).toEqual([])
  })
  it('suggests the industry template from the business type', () => {
    expect(suggestTemplate('pharmacy')).toBe('pharmacy')
    expect(suggestTemplate('clinic')).toBe('hospital')
    expect(suggestTemplate('manufacturer_importer')).toBe('manufacturer')
    expect(suggestTemplate('aesthetic')).toBe('cosmetics')
    expect(suggestTemplate('something-new')).toBe('general')
    expect(starterContent('hospital', { name: 'St Mary', phone: '0803' }).enquiries.appointments).toBe(true)
  })
  it('works out open now in Lagos time, including overnight hours', () => {
    const hours = { mon: { open: '08:00', close: '20:00' }, tue: { open: '22:00', close: '06:00' }, wed: { open: '08:00', close: '20:00' } }
    // Monday 2026-12-14 10:00 Lagos (09:00 UTC)
    expect(openState(hours, new Date('2026-12-14T09:00:00Z')).label).toBe('Open now · closes 20:00')
    // Monday 21:00 Lagos → closed, opens tomorrow 22:00
    expect(openState(hours, new Date('2026-12-14T20:00:00Z')).label).toBe('Closed · opens tomorrow 22:00')
    // Wednesday 03:00 Lagos → still open from Tuesday night
    expect(openState(hours, new Date('2026-12-16T02:00:00Z'))).toEqual({ open: true, label: 'Open now · closes 06:00' })
    expect(openState({})).toBeNull()
  })
  it('builds WhatsApp links from Nigerian numbers', () => {
    expect(whatsappHref('0803 000 0001')).toBe('https://wa.me/2348030000001')
    expect(whatsappHref('12')).toBe('')
  })
  it('validates enquiries before sending', () => {
    expect(enquiryProblems({})).toMatchObject({ name: expect.any(String), contact: expect.any(String), message: expect.any(String) })
    expect(enquiryProblems({ name: 'Ada', email: 'a@b.co', message: 'Hi' })).toEqual({})
  })
  it('shows promotions only within their dates', () => {
    const items = [{ title: 'Old', endsOn: '2026-01-01' }, { title: 'Now' }, { title: 'Soon', startsOn: '2027-06-01' }]
    expect(activePromotions(items, '2026-12-15').map((p) => p.title)).toEqual(['Now'])
  })
  it('picks readable text on the brand colour', () => {
    expect(readableOn('#0e6f5a')).toBe('#ffffff')
    expect(readableOn('#fde68a')).toBe('#111827')
  })
})

let view
afterEach(async () => { if (view) await view.unmount(); view = null })
const show = async (el) => { if (view) await view.unmount(); view = await mount(el); return view.host }

describe('templates', () => {
  const draw = (template, ctx = {}, content = CONTENT, catalogue = CAT) => show(<WebsiteRenderer template={template} content={content} business={{ name: 'Kemi Pharmacy' }} catalogue={catalogue} ctx={ctx} />)

  it.each(['manufacturer', 'pharmacy', 'hospital', 'cosmetics', 'general'])('%s renders its own layout with the business and products', async (template) => {
    const host = await draw(template, { mode: 'live', commerceEnabled: true })
    expect(host.querySelector(`[data-website-template="${template}"]`)).not.toBeNull()
    expect(byRole(host, 'heading', null, { level: 1 }).textContent).toBe('Care you trust')
    expect(allByText(host, 'Panadol 500mg').length).toBeGreaterThan(0)
  })

  it('the layouts differ: a trade table for manufacturers, an emergency line for hospitals, collections for cosmetics', async () => {
    let host = await draw('manufacturer', { commerceEnabled: true })
    expect(queryByRole(host, 'table')).not.toBeNull()
    expect(hasText(host, 'Request a quote')).toBe(true)
    host = await draw('hospital', {}, { ...CONTENT, emergency: { phone: '0700112' } })
    expect(byRole(host, 'region', 'Emergency').textContent).toMatch('0700112')
    expect(hasText(host, 'Request an appointment')).toBe(true)
    expect(queryByRole(host, 'table', null)?.querySelector('thead')).toBeFalsy()
    host = await draw('cosmetics', {}, { ...CONTENT, collections: [{ title: 'Glow', category: 'Skincare' }] })
    expect(byRole(host, 'button', 'Shop the Glow collection')).toBeTruthy()
    host = await draw('pharmacy')
    expect(byRole(host, 'heading', 'Opening hours')).toBeTruthy()
  })

  it('preview mode never orders or sends', async () => {
    const onAddToCart = vi.fn()
    const onEnquiry = vi.fn()
    const host = await draw('pharmacy', { mode: 'preview', commerceEnabled: true, onAddToCart, onEnquiry })
    const add = byRole(host, 'button', 'Add Panadol 500mg to cart')
    expect(add.disabled).toBe(true)
    await click(add)
    expect(onAddToCart).not.toHaveBeenCalled()
    expect(byRole(host, 'button', 'Send').disabled).toBe(true)
  })

  it('live mode adds to the cart; out of stock and not-approved stores cannot', async () => {
    const onAddToCart = vi.fn()
    let host = await draw('pharmacy', { mode: 'live', commerceEnabled: true, onAddToCart })
    await click(byRole(host, 'button', 'Add Panadol 500mg to cart'))
    expect(onAddToCart).toHaveBeenCalledWith(expect.objectContaining({ listing_id: 'l1' }), 1)
    expect(byRole(host, 'button', 'Add Zinc to cart').disabled).toBe(true)
    host = await draw('pharmacy', { mode: 'live', commerceEnabled: false, onAddToCart })
    expect(byRole(host, 'button', 'Add Panadol 500mg to cart').disabled).toBe(true)
  })

  it('cosmetics cards choose a quantity, capped at what may be ordered', async () => {
    const onAddToCart = vi.fn()
    const host = await draw('cosmetics', { mode: 'live', commerceEnabled: true, onAddToCart }, CONTENT, { items: [ITEM({ max_order_qty: 2 })], total: 1 })
    const plus = byRole(host, 'button', 'Increase quantity')
    await click(plus)
    expect(plus.disabled).toBe(true)
    await click(byRole(host, 'button', 'Add Panadol 500mg to cart'))
    expect(onAddToCart).toHaveBeenCalledWith(expect.anything(), 2)
  })

  it('sends a valid enquiry and shows field errors otherwise', async () => {
    const onEnquiry = vi.fn().mockResolvedValue(undefined)
    const host = await draw('general', { mode: 'live', onEnquiry })
    await click(byRole(host, 'button', 'Send'))
    expect(hasText(host, 'Enter your name.')).toBe(true)
    expect(onEnquiry).not.toHaveBeenCalled()
    await type(byLabel(host, 'Your name'), 'Ada Obi')
    await type(byLabel(host, 'Email'), 'ada@example.com')
    await type(byLabel(host, 'Message'), 'Do you deliver?')
    await click(byRole(host, 'button', 'Send'))
    await waitFor(() => expect(allByRole(host, 'status').some((s) => /message was sent/.test(s.textContent))).toBe(true))
    expect(onEnquiry).toHaveBeenCalledWith(expect.objectContaining({ kind: 'enquiry', name: 'Ada Obi', email: 'ada@example.com' }))
  })

  it('shows a refused enquiry (rate limit) to the visitor', async () => {
    const onEnquiry = vi.fn().mockRejectedValue(new Error('Too many requests. Please try again later or call the business.'))
    const host = await draw('general', { mode: 'live', onEnquiry })
    await type(byLabel(host, 'Your name'), 'Ada Obi')
    await type(byLabel(host, 'Phone'), '08030000001')
    await type(byLabel(host, 'Message'), 'Hello')
    await click(byRole(host, 'button', 'Send'))
    await waitFor(() => expect(byRole(host, 'alert').textContent).toMatch(/Too many requests/))
  })

  it('shows loading, error and empty product states', async () => {
    const onRetry = vi.fn()
    let host = await draw('pharmacy', {}, CONTENT, { loading: true })
    expect(hasText(host, 'Loading products…')).toBe(true)
    host = await draw('pharmacy', { onRetry }, CONTENT, { error: 'x', items: [] })
    await click(byRole(byRole(host, 'alert'), 'button', 'Try again'))
    expect(onRetry).toHaveBeenCalled()
    host = await draw('pharmacy', {}, CONTENT, { items: [], total: 0 })
    expect(hasText(host, 'No products are available online yet.')).toBe(true)
  })

  it('a malicious link in stored content never reaches the page', async () => {
    const host = await draw('cosmetics', {}, { ...CONTENT, social: { instagram: 'javascript:alert(1)' }, branding: { logoUrl: 'javascript:alert(1)', coverUrl: 'javascript:alert(1)' } })
    expect(host.innerHTML).not.toMatch(/javascript:/)
  })

  it('is extensible: a registered template renders, an unknown key falls back to general', async () => {
    registerTemplate('optical', { label: 'Optical', component: ({ business }) => <p>Optical site for {business.name}</p> })
    const host = await show(<WebsiteRenderer template='optical' content={{}} business={{ name: 'Eye Care' }} />)
    expect(hasText(host, 'Optical site for Eye Care')).toBe(true)
    expect(getTemplate('retired-template').key).toBe('general')
  })
})

describe('website service', () => {
  it('makes and checks web addresses', () => {
    expect(slugFromName('Kemi & Sons Pharmacy Ltd.')).toBe('kemi-and-sons-pharmacy-ltd')
    expect(slugFromName('Ẹ')).toBe('e-site')
    expect(slugProblem('kemi-pharmacy')).toBeNull()
    expect(slugProblem('admin')).toMatch(/reserved/)
    expect(slugProblem('-bad')).toMatch(/3 to 48/)
  })
  it('checks custom domains', () => {
    expect(domainProblem('www.kemi.ng')).toBeNull()
    expect(domainProblem('https://kemi.ng/')).toMatch(/no https/)
    expect(domainProblem('kemi.carefind.app')).toMatch(/you own/)
    expect(domainProblem('')).toBeNull()
  })
  it('describes the website status, including unpublished changes', () => {
    expect(websiteStatus(null).key).toBe('none')
    expect(websiteStatus({ status: 'draft', draft_revision: 1 }).label).toBe('Draft')
    expect(websiteStatus({ status: 'published', draft_revision: 3, published_revision: 3 })).toMatchObject({ label: 'Published', changes: false })
    expect(websiteStatus({ status: 'published', draft_revision: 4, published_revision: 3 }).changes).toBe(true)
  })
  it('builds the preview catalogue exactly like the public one', () => {
    const products = [
      { id: 'p1', name: 'Panadol', price: 500, stock: 80, reorder_level: 5 },
      { id: 'p2', name: 'Amoxil', price: 900, stock: 10, rx_status: 'prescription_only' },
      { id: 'p3', name: 'Zinc', price: 200, stock: 0 },
      { id: 'p4', name: 'Vit C', price: 1200, stock: 3, reorder_level: 5 },
    ]
    // product_publications rows as the repository's embed returns them
    const web = [{ channel: 'website', is_published: true, published_at: '2026-12-17T08:00:00Z' }]
    const live = (l) => ({ status: 'Active', product_publications: web, ...l })
    const listings = [
      live({ id: 'l1', product_id: 'p1', ecommerce_price_kobo: 55000, category: 'Pain' }),
      live({ id: 'l2', product_id: 'p2' }),
      live({ id: 'l3', product_id: 'p3' }),
      live({ id: 'l4', product_id: 'p4', category: 'Vitamins' }),
      live({ id: 'l5', product_id: 'p1', is_restricted: true }),
      live({ id: 'l6', product_id: 'p1', prescription_required: true }),
      // not on the website: paused, published on CareFind only, or taken off the website
      live({ id: 'l7', product_id: 'p1', status: 'Paused' }),
      live({ id: 'l8', product_id: 'p1', product_publications: [{ channel: 'carefind', is_published: true }] }),
      live({ id: 'l9', product_id: 'p1', product_publications: [{ channel: 'website', is_published: false }] }),
    ]
    const images = [{ ecommerce_product_id: 'l1', url: 'b', position: 2 }, { ecommerce_product_id: 'l1', url: 'a', position: 1 }]
    const c = previewCatalogue({ listings, images, products })
    expect(c.items.map((i) => i.name)).toEqual(['Panadol', 'Vit C', 'Zinc'])
    expect(c.items[0]).toMatchObject({ price_kobo: 55000, max_order_qty: 50, images: ['a', 'b'], availability: 'in_stock' })
    expect(c.items[1]).toMatchObject({ price_kobo: 120000, availability: 'low_stock', max_order_qty: 3 })
    expect(c.items[2]).toMatchObject({ availability: 'out_of_stock', max_order_qty: 0 })
    expect(JSON.stringify(c)).not.toMatch(/cost|supplier/)
    expect(previewCatalogue({ listings, images, products, search: 'vit' }).items.map((i) => i.name)).toEqual(['Vit C'])
    expect(previewCatalogue({ listings, images, products, vendorApproved: false }).items).toEqual([])
  })
  it('turns database errors into plain messages', () => {
    expect(websiteErrorMessage(new Error("Supabase error (400): You are not allowed to manage this business's website"))).toMatch(/do not have permission/)
    expect(websiteErrorMessage(new Error('Supabase error (409): That web address is already taken'))).toBe('That web address is already taken')
  })
})

describe('website repository', () => {
  // the editor tests below replace the factory; these use the real one
  let createWebsiteRepository
  beforeAll(async () => { ({ createWebsiteRepository } = await vi.importActual('../repositories/websiteRepository')) })
  it('saves, publishes and unpublishes through the RPCs only', async () => {
    const request = vi.fn().mockResolvedValue({ id: 'w1', draft_revision: 2 })
    const repo = createWebsiteRepository({ request })
    await repo.saveDraft({ businessId: 'b1', template: 'pharmacy', slug: 'kemi', content: { a: 1 }, baseRevision: 1 })
    expect(request).toHaveBeenLastCalledWith('rpc/save_website_draft', { method: 'POST', body: JSON.stringify({ p_business_id: 'b1', p_template: 'pharmacy', p_slug: 'kemi', p_draft: { a: 1 }, p_base_revision: 1 }) })
    await repo.publish('b1', 2)
    expect(request).toHaveBeenLastCalledWith('rpc/publish_website', expect.objectContaining({ body: JSON.stringify({ p_business_id: 'b1', p_revision: 2 }) }))
    await expect(repo.publish('b1', undefined)).rejects.toThrow(/Save the website/)
    await repo.unpublish('b1', '')
    expect(request).toHaveBeenLastCalledWith('rpc/unpublish_website', expect.objectContaining({ body: JSON.stringify({ p_business_id: 'b1', p_reason: null }) }))
    for (const [, opts] of request.mock.calls) expect(opts.method).toBe('POST')
  })
  it('reads the preview listings from product_publications: Active and published on the website channel', async () => {
    const request = vi.fn().mockResolvedValueOnce([{ id: 'l1' }]).mockResolvedValueOnce([{ ecommerce_product_id: 'l1', url: 'a', position: 0 }])
    const repo = createWebsiteRepository({ request })
    expect(await repo.getPublishedListings('b1')).toEqual({ listings: [{ id: 'l1' }], images: [{ ecommerce_product_id: 'l1', url: 'a', position: 0 }] })
    const url = request.mock.calls[0][0]
    expect(url).toMatch(/^ecommerce_products\?business_id=eq\.b1&status=eq\.Active&/)
    expect(url).toContain('product_publications!inner(channel,is_published,published_at)')
    expect(url).toContain('&product_publications.channel=eq.website&product_publications.is_published=eq.true')
    expect(url).not.toMatch(/publish_website|publication_changed_at/)
    // a database without the publication table: no listings, not an error; any other failure is reported
    const missing = createWebsiteRepository({ request: vi.fn().mockRejectedValue(new Error("Supabase error (400): Could not find a relationship between 'ecommerce_products' and 'product_publications' (PGRST200)")) })
    expect(await missing.getPublishedListings('b1')).toEqual({ listings: [], images: [] })
    const down = createWebsiteRepository({ request: vi.fn().mockRejectedValue(new Error('Supabase error (500): timeout')) })
    await expect(down.getPublishedListings('b1')).rejects.toThrow(/timeout/)
  })
  it('reports a missing migration as unavailable rather than failing', async () => {
    const repo = createWebsiteRepository({ request: vi.fn().mockRejectedValue(new Error('Supabase error (404): relation "public.business_websites" does not exist')) })
    expect(await repo.getWebsite('b1')).toEqual({ unavailable: true })
  })
  it('uploads images only into the business folder, and only images up to 5 MB', async () => {
    const upload = vi.fn().mockResolvedValue('https://sb/storage/v1/object/public/website-assets/b1/logo.png')
    const repo = createWebsiteRepository({ request: vi.fn(), upload })
    await repo.uploadAsset('b1', { type: 'image/png', size: 1000 }, 'logo')
    expect(upload.mock.calls[0][0]).toBe('website-assets')
    expect(upload.mock.calls[0][1]).toMatch(/^b1\/logo-\d+-[a-z0-9]+\.png$/)
    await expect(repo.uploadAsset('b1', { type: 'image/svg+xml', size: 10 })).rejects.toThrow(/JPEG, PNG/)
    await expect(repo.uploadAsset('b1', { type: 'image/png', size: 6 * 1024 * 1024 })).rejects.toThrow(/5 MB/)
  })
})

// ── The editor page ───────────────────────────────────────────────────────────

vi.mock('../repositories/websiteRepository', async (orig) => {
  const real = await orig()
  return { ...real, createWebsiteRepository: () => globalThis.__websiteRepo }
})
vi.mock('../../ecommerce/repositories', async (orig) => {
  const real = await orig()
  return { ...real, createEcommerceRepository: () => ({ getApplication: async () => ({ status: 'Approved' }) }) }
})

const BRAND = { id: 'b1', name: 'Kemi Pharmacy', business_type: 'pharmacy', phone: '08030000001' }
function fakeRepo(over = {}) {
  return {
    getTemplates: vi.fn().mockResolvedValue([{ key: 'pharmacy', label: 'Community Pharmacies' }, { key: 'hospital', label: 'Hospitals' }]),
    getWebsite: vi.fn().mockResolvedValue(null),
    getHistory: vi.fn().mockResolvedValue([]),
    getPublishedListings: vi.fn().mockResolvedValue({ listings: [], images: [] }),
    saveDraft: vi.fn().mockResolvedValue({ id: 'w1', slug: 'kemi-pharmacy', template: 'pharmacy', status: 'draft', draft_revision: 1, published_revision: null }),
    publish: vi.fn().mockResolvedValue({ status: 'published' }),
    unpublish: vi.fn(), requestDomain: vi.fn(), domains: { status: vi.fn().mockResolvedValue({ configured: false }), connect: vi.fn(), check: vi.fn(), disconnect: vi.fn() }, listEnquiries: vi.fn().mockResolvedValue([]), updateEnquiry: vi.fn(), uploadAsset: vi.fn(),
    ...over,
  }
}
const page = (props = {}, path = '/dashboard/website') => show(
  <MemoryRouter initialEntries={[path]}><Website brand={BRAND} role='Owner' perms={{}} products={[]} showToast={vi.fn()} {...props} /></MemoryRouter>,
)

describe('website editor', () => {
  it('refuses staff without the website permission', async () => {
    globalThis.__websiteRepo = fakeRepo()
    const host = await page({ role: 'Cashier', perms: { canManageWebsite: false } })
    expect(hasText(host, 'No access to the website builder')).toBe(true)
    expect(globalThis.__websiteRepo.getWebsite).not.toHaveBeenCalled()
  })

  it('starts a new site from the business details with the suggested template, and creates it', async () => {
    const repo = fakeRepo()
    globalThis.__websiteRepo = repo
    const host = await page()
    // A new website opens on the guided setup's first step: the template gallery, on the layout suggested for the
    // business type.
    await waitFor(() => expect(hasText(host, 'Step 1 of 5: Design')).toBe(true))
    expect(byRole(host, 'list', 'Website templates')).toBeTruthy()
    expect(hasText(host, 'Your template: Community Pharmacies (original look)')).toBe(true)
    await click(byRole(host, 'button', 'Create website'))
    await waitFor(() => expect(repo.saveDraft).toHaveBeenCalled())
    const arg = repo.saveDraft.mock.calls[0][0]
    expect(arg).toMatchObject({ businessId: 'b1', template: 'pharmacy', slug: 'kemi-pharmacy', baseRevision: null })
    expect(arg.content.about.headline).toBe('Kemi Pharmacy')
    expect(arg.content.contact.phone).toBe('08030000001')
  })

  it('a staff member with canManageWebsite may edit', async () => {
    globalThis.__websiteRepo = fakeRepo()
    const host = await page({ role: 'Store Lead', perms: { canManageWebsite: true } })
    await waitFor(() => byRole(host, 'button', 'Create website'))
  })

  it('shows a save conflict with a way to reload', async () => {
    const repo = fakeRepo({
      getWebsite: vi.fn().mockResolvedValue({ id: 'w1', slug: 'kemi', template: 'pharmacy', status: 'draft', draft: CONTENT, draft_revision: 3, published_revision: null }),
      saveDraft: vi.fn().mockRejectedValue(new Error('Supabase error (409): Someone else saved this website after you opened it. Reload to see their changes.')),
    })
    globalThis.__websiteRepo = repo
    const host = await page({}, '/dashboard/website?tab=design')
    await waitFor(() => byLabel(host, 'Headline'))
    await type(byLabel(host, 'Headline'), 'New headline')
    await click(byRole(host, 'button', 'Save changes'))
    await waitFor(() => expect(byRole(host, 'alert').textContent).toMatch(/Someone else saved/))
    expect(repo.saveDraft.mock.calls[0][0].baseRevision).toBe(3)
    expect(byRole(host, 'button', 'Reload the latest version')).toBeTruthy()
  })

  it('pads every editing card, so field groups never touch the card edge', async () => {
    globalThis.__websiteRepo = fakeRepo({ getWebsite: vi.fn().mockResolvedValue({ id: 'w1', slug: 'kemi', template: 'pharmacy', status: 'draft', draft: CONTENT, draft_revision: 1 }) })
    const pad = `${theme.layout.panelPadding.default}px`
    for (const [tab, field] of [['design', 'Headline'], ['content', 'Phone'], ['products', 'Section title'], ['publish', 'Address']]) {
      const host = await page({}, `/dashboard/website?tab=${tab}`)
      // the card holding the field group, or the collapsible section it sits in (Design and content)
      const input = await waitFor(() => byLabel(host, field))
      const card = (input.closest('details') || input.closest('fieldset')).parentElement
      expect([tab, card.style.padding]).toEqual([tab, pad])
    }
    const host = await page({}, '/dashboard/website?tab=publish')
    const history = await waitFor(() => byRole(host, 'heading', 'History'))
    expect(history.parentElement.style.padding).toBe(pad)
  })

  it('publishes the saved revision', async () => {
    const repo = fakeRepo({ getWebsite: vi.fn().mockResolvedValue({ id: 'w1', slug: 'kemi', template: 'pharmacy', status: 'draft', draft: CONTENT, draft_revision: 3, published_revision: null }) })
    globalThis.__websiteRepo = repo
    const host = await page({}, '/dashboard/website?tab=publish')
    await waitFor(() => expect(byRole(host, 'button', 'Publish website').disabled).toBe(false))
    await click(byRole(host, 'button', 'Publish website'))
    await waitFor(() => expect(repo.publish).toHaveBeenCalledWith('b1', 3))
  })

  it('needs changes saved, and a way to contact the business, before publishing', async () => {
    globalThis.__websiteRepo = fakeRepo({ getWebsite: vi.fn().mockResolvedValue({ id: 'w1', slug: 'kemi', template: 'pharmacy', status: 'draft', draft: { about: { headline: 'Hi' } }, draft_revision: 1 }) })
    const host = await page({}, '/dashboard/website?tab=publish')
    await waitFor(() => expect(byRole(host, 'button', 'Publish website').disabled).toBe(true))
    expect(hasText(host, /phone number, WhatsApp number or email/)).toBe(true)
  })

  it('previews the draft with ordering turned off', async () => {
    globalThis.__websiteRepo = fakeRepo({ getWebsite: vi.fn().mockResolvedValue({ id: 'w1', slug: 'kemi', template: 'pharmacy', status: 'draft', draft: CONTENT, draft_revision: 1 }) })
    const host = await page({}, '/dashboard/website?tab=preview')
    await waitFor(() => expect(hasText(host, /Ordering and enquiries are turned off here/)).toBe(true))
    // The site is drawn inside a frame, at the chosen device's width.
    const site = () => host.querySelector('iframe[title="Website preview"]')?.contentDocument?.body
    await waitFor(() => expect(site()?.querySelector('[data-mode="preview"]')).not.toBeNull())
    expect(byRole(site(), 'heading', 'Care you trust', { level: 1 })).toBeTruthy()
    await click(byRole(host, 'button', /Mobile/))
    expect(byRole(host, 'button', /Mobile/).getAttribute('aria-pressed')).toBe('true')
  })

  it('explains when the database update is missing, and shows load errors with retry', async () => {
    globalThis.__websiteRepo = fakeRepo({ getWebsite: vi.fn().mockResolvedValue({ unavailable: true }) })
    let host = await page()
    await waitFor(() => expect(hasText(host, 'Website builder is not available yet')).toBe(true))
    globalThis.__websiteRepo = fakeRepo({ getWebsite: vi.fn().mockRejectedValue(new Error('Supabase error (500): boom')) })
    host = await page()
    await waitFor(() => expect(hasText(host, 'boom')).toBe(true))
    expect(byRole(host, 'button', /Try again|Retry/)).toBeTruthy()
  })
})

describe('website templates', () => {
  it('every template is original data on a layout the database accepts, with a description and use cases', () => {
    expect(WEBSITE_DESIGNS.length).toBeGreaterThanOrEqual(8)
    const ids = new Set()
    for (const d of WEBSITE_DESIGNS) {
      expect(ids.has(d.id)).toBe(false)
      ids.add(d.id)
      expect(TEMPLATE_KEYS).toContain(d.layout)
      expect(d.name && d.description && d.useCases.length && d.version).toBeTruthy()
      expect(normalizeDesign({ preset: d.id, ...d.design })).toMatchObject(d.design)
    }
  })

  it('searches and filters by business and style', () => {
    expect(filterDesigns({ category: 'laboratory' }).map((d) => d.id)).toEqual(['diagnostic-lab'])
    expect(filterDesigns({ query: 'appointment' }).every((d) => /appointment/i.test([d.name, d.description, ...d.useCases].join(' ')))).toBe(true)
    expect(filterDesigns({ style: 'bold' }).every((d) => d.styles.includes('bold'))).toBe(true)
    expect(filterDesigns({ query: 'zzz-nothing' })).toEqual([])
  })

  it('keeps only known template ids and token values', () => {
    expect(normalizeDesign({ preset: 'nope', typography: 'comic-sans', shape: 'url(x)', header: 'brand' })).toEqual({ preset: '', version: 0, typography: '', shape: '', bands: '', hero: '', header: 'brand' })
    expect(normalizeContent({ design: { preset: 'family-clinic', version: 1, typography: 'friendly' } }).design.preset).toBe('family-clinic')
    // No design: no custom properties, so an existing site renders exactly as before.
    expect(designVars(normalizeDesign(null), { primaryColor: '#0e6f5a' })).toEqual({})
    expect(designVars({ typography: 'classic', shape: 'crisp', bands: 'tinted' }, { primaryColor: '#123456' })).toMatchObject({ '--site-radius': '4px', '--site-band': '#1234560f' })
  })

  it('applying keeps everything the business set, and fills only empty sections with sample text when asked', () => {
    const content = normalizeContent({ ...CONTENT, seo: { description: 'Best in Ikeja' }, hours: { mon: { open: '08:00', close: '18:00' } }, enquiries: { enabled: false } }, 'pharmacy')
    const design = getDesign('family-clinic')
    const sections = TEMPLATE_SECTIONS[design.layout]
    const plain = applyDesign({ template: 'pharmacy', content, design, sections })
    expect(plain.template).toBe('hospital')
    expect(plain.content.design).toMatchObject({ preset: 'family-clinic', hero: 'brand' })
    expect(plain.content.branding.primaryColor).toBe(design.colors.primaryColor)
    for (const key of ['about', 'contact', 'hours', 'seo', 'enquiries', 'services', 'social', 'products']) expect(plain.content[key]).toEqual(content[key])
    expect(plain.content.departments).toEqual([])
    const kept = applyDesign({ template: 'pharmacy', content, design, useColors: false, addSamples: true, sections })
    expect(kept.content.branding.primaryColor).toBe(content.branding.primaryColor)
    expect(kept.content.departments.length).toBeGreaterThan(0)
    expect(kept.content.about.headline).toBe('Care you trust')
    // Sample text has to be replaced before publishing.
    expect(sampleTextLeft(kept.content)).toContain('Departments')
    expect(publishProblems(kept.content).some((p) => /sample text/.test(p))).toBe(true)
  })

  it('renders a design with its tokens and the layout\'s full-colour banner', async () => {
    const host = await show(<WebsiteRenderer template='pharmacy' content={{ ...CONTENT, design: { preset: 'pharmacy-express', hero: 'brand', header: 'brand', shape: 'crisp', typography: 'modern' } }} business={{ name: 'Kemi Pharmacy' }} catalogue={CAT} ctx={{ mode: 'preview' }} />)
    const root = host.querySelector('[data-website-design="pharmacy-express"]')
    expect(root.style.getPropertyValue('--site-btn-radius')).toBe('6px')
    expect(byRole(host, 'heading', 'Care you trust', { level: 1 }).closest('section').style.background).not.toMatch(/gradient/)
  })

  it('a preview is laid out at the device width and scaled down when the space is narrower', () => {
    expect(previewFit(390, null)).toEqual({ layoutWidth: null, scale: 1 })            // not measured yet: as before
    expect(previewFit(768, 900)).toEqual({ layoutWidth: 768, scale: 1 })              // tablet fits
    expect(previewFit('100%', 1200)).toEqual({ layoutWidth: null, scale: 1 })         // desktop uses the space there is
    expect(previewFit('100%', 320)).toEqual({ layoutWidth: 1280, scale: 0.25 })       // a phone still sees the desktop layout
    expect(previewFit(390, 273).layoutWidth).toBe(390)
    expect(previewFit(390, 273).scale).toBeCloseTo(0.7)
  })

  it('says when a preview is scaled, and keeps the frame at the device width', async () => {
    vi.stubGlobal('ResizeObserver', class { constructor(cb) { this.cb = cb } observe() { this.cb([{ contentRect: { width: 320 } }]) } disconnect() {} })
    try {
      const host = await show(<SitePreview title='Site preview' template='pharmacy' content={CONTENT} business={{ name: 'Kemi Pharmacy' }} catalogue={CAT} />)
      await waitFor(() => expect(host.querySelector('[data-testid="preview-scale"]')).not.toBeNull())
      expect(host.querySelector('[data-testid="preview-scale"]').textContent).toBe('Shown 1280 px wide at 25% to fit this screen.')
      expect(host.querySelector('iframe[title="Site preview"]').parentElement.style.width).toBe('1280px')
      await click(byRole(host, 'button', 'Mobile'))
      await waitFor(() => expect(host.querySelector('[data-testid="preview-scale"]').textContent).toBe('Shown 390 px wide at 82% to fit this screen.'))
    } finally { vi.unstubAllGlobals() }
  })

  it('remembers the draft from before an apply on this device, per business', () => {
    const store = new Map()
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) }
    expect(previousDesign('b1', storage)).toBeNull()
    expect(rememberPreviousDesign('b1', { template: 'pharmacy', content: { about: {} }, label: 'Old' }, storage)).toBe(true)
    expect(previousDesign('b1', storage)).toMatchObject({ template: 'pharmacy', label: 'Old' })
    expect(previousDesign('b2', storage)).toBeNull()
    const full = { setItem: () => { throw new Error('QuotaExceededError') } }
    expect(rememberPreviousDesign('b1', { template: 'pharmacy', content: {} }, full)).toBe(false)
  })

  it('gallery: filters, previews with the business content, applies through a save and can be undone', async () => {
    localStorage.clear()
    const repo = fakeRepo({
      getWebsite: vi.fn().mockResolvedValue({ id: 'w1', slug: 'kemi', template: 'pharmacy', status: 'published', draft: { ...CONTENT, seo: { description: 'Best in Ikeja' } }, draft_revision: 3, published_revision: 3, custom_domain: 'kemi.ng' }),
      saveDraft: vi.fn()
        .mockResolvedValueOnce({ id: 'w1', slug: 'kemi', template: 'hospital', status: 'published', draft_revision: 4, published_revision: 3 })
        .mockResolvedValueOnce({ id: 'w1', slug: 'kemi', template: 'pharmacy', status: 'published', draft_revision: 5, published_revision: 3 }),
    })
    globalThis.__websiteRepo = repo
    const showToast = vi.fn()
    const host = await page({ showToast }, '/dashboard/website?tab=templates')
    await waitFor(() => byRole(host, 'list', 'Website templates'))
    // Templates for this kind of business come first.
    expect(allByRole(host, 'heading', null, { level: 3 }).map((h) => h.textContent)).toContain('Neighbourhood Pharmacy')
    await type(byLabel(host, 'Search templates'), 'zzz-nothing')
    await waitFor(() => expect(hasText(host, 'No templates match')).toBe(true))
    await click(byRole(host, 'button', 'Clear filters'))
    // Preview: the business's own headline, in the template.
    await click(byRole(host, 'button', 'Preview Family Clinic'))
    const frame = () => host.querySelector('iframe[title="Family Clinic preview"]')?.contentDocument?.body
    await waitFor(() => expect(frame()?.querySelector('[data-website-design="family-clinic"]')).not.toBeNull())
    expect(byRole(frame(), 'heading', 'Care you trust', { level: 1 })).toBeTruthy()
    await click(byRole(host, 'button', 'Use this template'))
    // The confirmation says what stays.
    await waitFor(() => expect(hasText(host, 'Your web address and custom domain')).toBe(true))
    expect(repo.saveDraft).not.toHaveBeenCalled()
    await click(byRole(host, 'button', 'Apply template'))
    await waitFor(() => expect(repo.saveDraft).toHaveBeenCalledTimes(1))
    const saved = repo.saveDraft.mock.calls[0][0]
    expect(saved).toMatchObject({ businessId: 'b1', template: 'hospital', slug: 'kemi', baseRevision: 3 })
    expect(saved.content.design.preset).toBe('family-clinic')
    expect(saved.content.seo.description).toBe('Best in Ikeja')
    expect(saved.content.contact.phone).toBe('08030000001')
    expect(repo.publish).not.toHaveBeenCalled()
    // Undo restores the previous draft with the newest revision.
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/Family Clinic/), expect.objectContaining({ actionLabel: 'Undo' })))
    await waitFor(() => byRole(host, 'button', 'Restore previous design'))
    const undo = showToast.mock.calls.find((c) => c[1]?.actionLabel === 'Undo')[1].onAction
    await undo()
    await waitFor(() => expect(repo.saveDraft).toHaveBeenCalledTimes(2))
    expect(repo.saveDraft.mock.calls[1][0]).toMatchObject({ template: 'pharmacy', baseRevision: 4 })
    expect(repo.saveDraft.mock.calls[1][0].content.design.preset).toBe('')
  })

  it('a failed apply says so in the dialog and changes nothing', async () => {
    localStorage.clear()
    const repo = fakeRepo({
      getWebsite: vi.fn().mockResolvedValue({ id: 'w1', slug: 'kemi', template: 'pharmacy', status: 'draft', draft: CONTENT, draft_revision: 3 }),
      saveDraft: vi.fn().mockRejectedValue(new Error('Supabase error (500): network down')),
    })
    globalThis.__websiteRepo = repo
    const host = await page({}, '/dashboard/website?tab=templates')
    await waitFor(() => byRole(host, 'button', 'Use Diagnostic Lab'))
    await click(byRole(host, 'button', 'Use Diagnostic Lab'))
    await click(byRole(host, 'button', 'Apply template'))
    await waitFor(() => expect(byRole(host, 'alert').textContent).toMatch(/network down/))
    expect(hasText(host, 'Your template: Community Pharmacies (original look)')).toBe(true)
    expect(queryByRole(host, 'button', 'Restore previous design')).toBeNull()
  })
})
