// The guided website setup and the management view: the readiness rules (services/readiness.js), the template order
// and template switch, the five-step wizard for a business with no website, and the overview for one that has a
// website. The database still decides on save and publish (businessWebsites.db.test.js on PGlite).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { mount, byRole, queryByRole, byLabel, hasText, click, type, waitFor } from '../../../test/dom'
import { starterContent, DEFAULT_COLORS } from '@care-ecosystem/shared-website'
import { websiteReadiness, orderTemplates, templateChangeSummary, applyTemplateToContent, SETUP_STEPS, stepComplete } from '../services/readiness'
import Website from '../Website'

const CONTENT = { about: { headline: 'Care you trust', description: 'Since 1999' }, contact: { phone: '08030000001', city: 'Lagos' } }
const SITE = (o = {}) => ({ id: 'w1', slug: 'kemi', template: 'pharmacy', status: 'draft', draft: CONTENT, draft_revision: 2, published_revision: null, custom_domain: null, custom_domain_status: 'none', ...o })

describe('website readiness', () => {
  it('needs a saved draft, a web address, an about text and a contact before publishing', () => {
    const empty = websiteReadiness({ website: null, form: { template: 'pharmacy', slug: 'kemi', content: {} } })
    expect(empty.canPublish).toBe(false)
    expect(empty.missingRequired.map((i) => i.key)).toEqual(['about', 'contact', 'saved'])
    const ready = websiteReadiness({ website: SITE(), form: { template: 'pharmacy', slug: 'kemi', content: CONTENT } })
    expect(ready.canPublish).toBe(true)
    expect(ready.blocker).toBeNull()
    // unsaved edits block publishing, as publish_website takes the saved revision
    expect(websiteReadiness({ website: SITE(), form: { template: 'pharmacy', slug: 'kemi', content: CONTENT }, dirty: true }).blocker).toMatch(/unsaved/)
    expect(websiteReadiness({ website: SITE(), form: { template: 'pharmacy', slug: 'admin', content: CONTENT } }).canPublish).toBe(false)
  })

  it('reads products, store approval, publication and the domain from what the database holds', () => {
    const r = (o) => websiteReadiness({ website: SITE(o.site), form: { template: 'pharmacy', slug: 'kemi', content: CONTENT }, ...o })
    const item = (res, key) => res.items.find((i) => i.key === key)
    expect(item(r({ websiteProductCount: 0 }), 'products').done).toBe(false)
    expect(item(r({ websiteProductCount: 3 }), 'products').detail).toBe('3 products on your website.')
    expect(item(r({ storeApproved: false }), 'store').fix.href).toBe('/dashboard/ecommerce?section=settings')
    expect(item(r({ site: { status: 'published', published_revision: 2 } }), 'published').done).toBe(true)
    expect(item(r({}), 'domain')).toBeUndefined()
    expect(item(r({ site: { custom_domain: 'kemi.ng', custom_domain_status: 'pending' } }), 'domain').done).toBe(false)
    expect(item(r({ site: { custom_domain: 'kemi.ng', custom_domain_status: 'verified' } }), 'domain').done).toBe(true)
    // the hours item only for templates that show opening hours
    expect(item(websiteReadiness({ form: { template: 'manufacturer', slug: 'kemi', content: CONTENT } }), 'hours')).toBeUndefined()
  })

  it('a wizard step is complete when its required items are', () => {
    const res = websiteReadiness({ website: null, form: { template: 'pharmacy', slug: 'kemi', content: CONTENT } })
    expect(SETUP_STEPS.map((s) => s.key)).toEqual(['design', 'business', 'products', 'preview', 'publish'])
    expect(stepComplete(SETUP_STEPS[1], res)).toBe(true)
    expect(stepComplete(SETUP_STEPS[4], res)).toBe(false)
  })
})

describe('templates', () => {
  const TEMPLATES = [
    { key: 'manufacturer', label: 'Manufacturers', business_types: ['manufacturer_importer'] },
    { key: 'pharmacy', label: 'Community Pharmacies', business_types: ['pharmacy'] },
    { key: 'general', label: 'General', business_types: [] },
  ]
  it('puts the templates made for the business type first and marks them', () => {
    const list = orderTemplates(TEMPLATES, 'pharmacy', 'pharmacy')
    expect(list.map((t) => t.key)).toEqual(['pharmacy', 'manufacturer', 'general'])
    expect(list.map((t) => t.recommended)).toEqual([true, false, false])
    expect(orderTemplates(TEMPLATES, 'spa', 'cosmetics').map((t) => t.key)).toEqual(['manufacturer', 'pharmacy', 'general'])
  })
  it('switching keeps every field and the business own colours', () => {
    const start = starterContent('pharmacy', { name: 'Kemi' })
    const next = applyTemplateToContent(start, 'pharmacy', 'hospital')
    expect(next.about).toEqual(start.about)
    expect(next.branding.primaryColor).toBe(DEFAULT_COLORS.hospital.primaryColor)
    expect(next.enquiries.appointments).toBe(true)
    const own = { ...start, branding: { ...start.branding, primaryColor: '#123456' } }
    expect(applyTemplateToContent(own, 'pharmacy', 'hospital').branding.primaryColor).toBe('#123456')
    const { added, hidden } = templateChangeSummary('pharmacy', 'hospital')
    expect(added).toContain('departments')
    expect(hidden).toContain('hours')
  })
})

// ── The page ─────────────────────────────────────────────────────────────────

vi.mock('../repositories/websiteRepository', async (orig) => {
  const real = await orig()
  return { ...real, createWebsiteRepository: () => globalThis.__websiteSetupRepo }
})
vi.mock('../../ecommerce/repositories', async (orig) => {
  const real = await orig()
  return { ...real, createEcommerceRepository: () => globalThis.__websiteSetupEcommerce }
})

const BRAND = { id: 'b1', name: 'Kemi Pharmacy', business_type: 'pharmacy', phone: '08030000001', city: 'Lagos', address: '1 Allen Avenue' }
function fakeRepo(over = {}) {
  return {
    getTemplates: vi.fn().mockResolvedValue([
      { key: 'hospital', label: 'Hospitals', business_types: ['hospital'], sections: ['hero', 'departments', 'contact'] },
      { key: 'pharmacy', label: 'Community Pharmacies', business_types: ['pharmacy'], sections: ['hero', 'hours', 'services', 'products', 'contact'] },
    ]),
    getWebsite: vi.fn().mockResolvedValue(null),
    getHistory: vi.fn().mockResolvedValue([]),
    getPublishedListings: vi.fn().mockResolvedValue({ listings: [], images: [] }),
    saveDraft: vi.fn().mockResolvedValue({ id: 'w1', slug: 'kemi-pharmacy', template: 'pharmacy', status: 'draft', draft_revision: 1, published_revision: null }),
    publish: vi.fn().mockResolvedValue({ status: 'published' }),
    unpublish: vi.fn(), requestDomain: vi.fn(), listEnquiries: vi.fn().mockResolvedValue([{ id: 'e1' }, { id: 'e2' }]), updateEnquiry: vi.fn(), uploadAsset: vi.fn(),
    ...over,
  }
}
const ECOMMERCE = (over = {}) => ({
  getApplication: vi.fn().mockResolvedValue({ status: 'Approved' }),
  getListings: vi.fn().mockResolvedValue([{ id: 'l1', product_id: 'p1', status: 'Active', product_publications: [{ channel: 'website', is_published: true }] }]),
  ...over,
})

let view
afterEach(async () => { if (view) await view.unmount(); view = null })
const page = async (path = '/dashboard/website', props = {}) => {
  view = await mount(<MemoryRouter initialEntries={[path]}><Website brand={BRAND} role='Owner' perms={{}} products={[{ id: 'p1', name: 'Panadol', stock: 20, price: 500 }]} showToast={vi.fn()} {...props} /></MemoryRouter>)
  return view.host
}
const stepButton = (host, label) => [...host.querySelectorAll('nav[aria-label="Website setup steps"] button')].find((b) => b.textContent.includes(label))

describe('guided setup (no website yet)', () => {
  it('walks five steps from the business profile, and publishing needs a saved draft', async () => {
    const repo = fakeRepo()
    globalThis.__websiteSetupRepo = repo
    globalThis.__websiteSetupEcommerce = ECOMMERCE()
    const host = await page()
    await waitFor(() => expect(hasText(host, 'Set up your website in five steps')).toBe(true))
    // step 1: the suggested template is chosen and listed first
    expect(byRole(host, 'radio', /Community Pharmacies/).checked).toBe(true)
    expect(host.querySelectorAll('input[type="radio"]')[0].value).toBe('pharmacy')
    expect(queryByRole(host, 'tablist')).toBeNull()

    // step 2: prefilled from the business profile
    await click(byRole(host, 'button', /Next: Business information/))
    expect(byLabel(host, 'Headline').value).toBe('Kemi Pharmacy')
    expect(byLabel(host, 'Phone').value).toBe('08030000001')
    expect(byLabel(host, 'City').value).toBe('Lagos')

    // step 3: the listed products with their channels
    await click(stepButton(host, 'Products and services'))
    await waitFor(() => expect(hasText(host, 'Panadol')).toBe(true))
    expect(globalThis.__websiteSetupEcommerce.getListings).toHaveBeenCalledWith('b1')

    // step 5: nothing is saved yet, so Publish is off
    await click(stepButton(host, 'Publish'))
    expect(byRole(host, 'button', 'Publish website').disabled).toBe(true)
    await click(byRole(host, 'button', 'Save as draft'))
    await waitFor(() => expect(repo.saveDraft).toHaveBeenCalled())
    await waitFor(() => expect(byRole(host, 'button', 'Publish website').disabled).toBe(false))
    await click(byRole(host, 'button', 'Publish website'))
    await waitFor(() => expect(repo.publish).toHaveBeenCalledWith('b1', 1))
  })

  it('previews at desktop, tablet and phone width with ordering off', async () => {
    globalThis.__websiteSetupRepo = fakeRepo()
    globalThis.__websiteSetupEcommerce = ECOMMERCE()
    const host = await page()
    await waitFor(() => stepButton(host, 'Preview'))
    await click(stepButton(host, 'Preview'))
    expect(host.querySelector('[data-mode="preview"]')).not.toBeNull()
    await click(byRole(host, 'button', /Tablet/))
    expect(host.querySelector('[data-device]').getAttribute('data-device')).toBe('tablet')
    expect(host.querySelector('[data-device]').style.width).toBe('768px')
    await click(byRole(host, 'button', /Mobile/))
    expect(host.querySelector('[data-device]').style.width).toBe('390px')
  })
})

describe('management view (website exists)', () => {
  it('opens on the overview with the readiness checklist and new enquiries', async () => {
    globalThis.__websiteSetupRepo = fakeRepo({ getWebsite: vi.fn().mockResolvedValue(SITE()) })
    globalThis.__websiteSetupEcommerce = ECOMMERCE()
    const host = await page()
    await waitFor(() => expect(byRole(host, 'tab', 'Overview').getAttribute('aria-selected')).toBe('true'))
    expect(host.querySelector('ul[aria-label="Website readiness"]')).not.toBeNull()
    await waitFor(() => expect(hasText(host, 'New enquiries')).toBe(true))
    await waitFor(() => expect(host.textContent).toMatch(/New enquiries2/))
    // a Fix link takes the owner to the place it is fixed
    await click(byRole(host, 'button', 'Fix: Add your logo'))
    expect(byRole(host, 'tab', 'Design and content').getAttribute('aria-selected')).toBe('true')
  })

  it('an old ?tab=content link opens Design and content', async () => {
    globalThis.__websiteSetupRepo = fakeRepo({ getWebsite: vi.fn().mockResolvedValue(SITE()) })
    globalThis.__websiteSetupEcommerce = ECOMMERCE()
    const host = await page('/dashboard/website?tab=content')
    await waitFor(() => expect(byRole(host, 'tab', 'Design and content').getAttribute('aria-selected')).toBe('true'))
    expect(byLabel(host, 'Headline').value).toBe('Care you trust')
  })

  it('previews another template with the business content before applying it, and keeps the content', async () => {
    globalThis.__websiteSetupRepo = fakeRepo({ getWebsite: vi.fn().mockResolvedValue(SITE()) })
    globalThis.__websiteSetupEcommerce = ECOMMERCE()
    const host = await page('/dashboard/website?tab=design')
    await waitFor(() => byRole(host, 'radio', /Hospitals/))
    await click(byRole(host, 'radio', /Hospitals/))
    const dialog = await waitFor(() => byRole(host, 'dialog'))
    expect(dialog.textContent).toMatch(/Your text, images, contact details and products are kept/)
    expect(byRole(host, 'radio', /Community Pharmacies/).checked).toBe(true)
    await click(byRole(host, 'button', 'Use this template'))
    expect(byRole(host, 'radio', /Hospitals/).checked).toBe(true)
    expect(byLabel(host, 'Headline').value).toBe('Care you trust')
    expect(hasText(host, 'Unsaved changes')).toBe(true)
  })

  it('a staff member without the website permission sees nothing and loads nothing', async () => {
    const repo = fakeRepo()
    globalThis.__websiteSetupRepo = repo
    globalThis.__websiteSetupEcommerce = ECOMMERCE()
    const host = await page('/dashboard/website', { role: 'Cashier', perms: {} })
    expect(hasText(host, 'No access to the website builder')).toBe(true)
    expect(repo.getWebsite).not.toHaveBeenCalled()
  })

  it('typing a headline marks the draft unsaved and saving sends the base revision', async () => {
    const repo = fakeRepo({ getWebsite: vi.fn().mockResolvedValue(SITE()) })
    globalThis.__websiteSetupRepo = repo
    globalThis.__websiteSetupEcommerce = ECOMMERCE()
    const host = await page('/dashboard/website?tab=design')
    await waitFor(() => byLabel(host, 'Headline'))
    await type(byLabel(host, 'Headline'), 'Open late')
    await click(byRole(host, 'button', 'Save changes'))
    await waitFor(() => expect(repo.saveDraft).toHaveBeenCalled())
    expect(repo.saveDraft.mock.calls[0][0]).toMatchObject({ baseRevision: 2, template: 'pharmacy' })
  })
})
