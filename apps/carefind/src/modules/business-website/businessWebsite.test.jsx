// The public business website served by CareFind: which host serves which site, the public RPCs it calls, the site shell
// (loading, not found, error, per-site cart), the home page (catalogue, add to cart, enquiries) and the website cart page.
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div data-testid="app-shell">{children}</div> }))
const auth = vi.hoisted(() => ({ user: null }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: auth.user, loading: false }) }))
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: false, isTablet: false }) }))
vi.mock('../../config/supabaseClient', () => ({ supabase: { rpc: vi.fn() } }))

import { resolveSiteHost } from './siteHost'
import { createSiteRepository, siteErrorMessage } from './siteRepository'
import SiteShell from './SiteShell'
import SitePage, { sitePathOf } from './SitePage'
import { applyCatalogueQuery, startPages } from '@care-ecosystem/shared-website'
import Cart from '../shop/Cart'
import { websiteCartKey } from '../shop/cartRepository'
import { safeReturnPath } from '../account/Login'

const SITE = {
  id: 'w1', slug: 'mercy', template: 'pharmacy', published_at: '2026-12-01T10:00:00Z', commerce_enabled: true,
  business: { id: 'b1', name: 'Mercy Pharmacy', business_type: 'pharmacy', city: 'Lagos', state: 'Lagos' },
  content: {
    branding: { primaryColor: '#0e6f5a' }, about: { headline: 'Your neighbourhood pharmacy', tagline: 'Open late every day' },
    contact: { phone: '08031234567', address: '1 Allen Avenue', city: 'Ikeja', state: 'Lagos' },
    products: { show: true, title: 'Shop' }, enquiries: { enabled: true, appointments: false }, seo: { description: 'Mercy Pharmacy, Ikeja' },
  },
}
const ITEMS = [
  { listing_id: 'l1', name: 'Vitamin C 1000mg', price_kobo: 120000, category: 'Vitamins', availability: 'in_stock', max_order_qty: 5, images: ['https://img.example/vc.png'] },
  { listing_id: 'l2', name: 'Zinc 50mg', price_kobo: 90000, category: 'Minerals', availability: 'out_of_stock', max_order_qty: 0, images: [] },
]

function repo(overrides = {}) {
  return {
    getSite: vi.fn(async () => SITE),
    resolveHost: vi.fn(async () => 'mercy'),
    getCatalogue: vi.fn(async () => ({ total: 2, categories: ['Minerals', 'Vitamins'], items: ITEMS })),
    // the server query, emulated with the same rules the database applies (carehub_20270414 is tested on PGlite)
    queryCatalogue: vi.fn(async (slug, query, size) => applyCatalogueQuery(ITEMS, { page: 1, sort: 'featured', ...query }, size)),
    getProduct: vi.fn(async (slug, id) => ITEMS.find((i) => i.listing_id === id) || null),
    getReviews: vi.fn(async () => ({ count: 0, average: null, items: [] })),
    checkCart: vi.fn(async () => []),
    sendEnquiry: vi.fn(async () => 'enq1'),
    ...overrides,
  }
}

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>
}

function mountSite(repository, path = '/site/mercy') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/site/:slug" element={<SiteShell repository={repository} />}>
          <Route index element={<SitePage />} />
          <Route path="cart" element={<Cart />} />
          <Route path="checkout" element={<Where />} />
          <Route path="orders/*" element={<Where />} />
          <Route path="*" element={<SitePage />} />
        </Route>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('resolveSiteHost', () => {
  const opts = { baseDomain: 'sites.carefind.app', appHosts: ['staging.carefind.app'], customDomains: true }

  it('serves CareFind on its own hosts, previews and local development', () => {
    for (const h of ['carefind.app', 'www.carefind.app', 'staging.carefind.app', 'localhost', 'my-branch.vercel.app', '127.0.0.1', '']) {
      expect(resolveSiteHost(h, opts)).toEqual({ kind: 'carefind' })
    }
  })

  it('serves a site at the root of <slug>.<base domain>, ignoring case, port and a trailing dot', () => {
    expect(resolveSiteHost('Mercy.Sites.CareFind.app.', opts)).toEqual({ kind: 'subdomain', slug: 'mercy' })
    expect(resolveSiteHost('mercy-ikeja.sites.carefind.app:443', opts)).toEqual({ kind: 'subdomain', slug: 'mercy-ikeja' })
  })

  it('does not treat www, the base domain itself or a malformed label as a site', () => {
    expect(resolveSiteHost('www.sites.carefind.app', opts)).toEqual({ kind: 'carefind' })
    expect(resolveSiteHost('sites.carefind.app', opts)).toEqual({ kind: 'carefind' })
    expect(resolveSiteHost('-bad.sites.carefind.app', opts)).toEqual({ kind: 'carefind' })
    expect(resolveSiteHost('a.b.sites.carefind.app', opts)).toEqual({ kind: 'carefind' })
  })

  it('treats an unknown host as a custom domain only when custom domains are switched on', () => {
    expect(resolveSiteHost('www.mercypharmacy.ng', opts)).toEqual({ kind: 'custom', host: 'www.mercypharmacy.ng' })
    expect(resolveSiteHost('www.mercypharmacy.ng', { ...opts, customDomains: false })).toEqual({ kind: 'carefind' })
  })

  it('without a base domain configured, a subdomain-looking host is not a site', () => {
    expect(resolveSiteHost('mercy.sites.carefind.app', { baseDomain: '', customDomains: false })).toEqual({ kind: 'carefind' })
  })
})

describe('siteRepository', () => {
  it('calls only the public website RPCs, with the database argument names', async () => {
    const rpc = vi.fn(async () => ({ data: 'ok', error: null }))
    const r = createSiteRepository({ rpc })
    await r.getSite('mercy')
    await r.getCatalogue('mercy', { search: 'vit', limit: 12, offset: 24 })
    await r.checkCart('mercy', ['l1'])
    await r.sendEnquiry('mercy', { kind: 'general', name: 'Ada', email: '', phone: '0803', message: 'Do you deliver?' })
    expect(rpc.mock.calls).toEqual([
      ['website_public_site', { p_slug: 'mercy' }],
      ['website_public_catalogue', { p_slug: 'mercy', p_search: 'vit', p_category: null, p_limit: 12, p_offset: 24 }],
      ['website_cart_check', { p_slug: 'mercy', p_listing_ids: ['l1'] }],
      ['submit_website_enquiry', { p_slug: 'mercy', p_kind: 'general', p_name: 'Ada', p_email: null, p_phone: '0803', p_subject: null, p_message: 'Do you deliver?', p_preferred_date: null, p_preferred_time: null }],
    ])
  })

  it('asks the server for the shop listing with every filter, in kobo', async () => {
    const rpc = vi.fn(async () => ({ data: { total: 0, items: [], facets: null }, error: null }))
    await createSiteRepository({ rpc }).queryCatalogue('mercy', { q: 'vit', category: 'Vitamins', sub: 'Supplements', min: '500', max: '1000', availability: 'in_stock', sort: 'price_asc', page: 2 })
    expect(rpc).toHaveBeenCalledWith('website_public_catalogue_query', {
      p_slug: 'mercy', p_search: 'vit', p_category: 'Vitamins', p_subcategory: 'Supplements', p_min_kobo: 50000, p_max_kobo: 100000,
      p_availability: 'in_stock', p_sort: 'price_asc', p_limit: 24, p_offset: 24,
    })
  })

  it('before the catalogue-query migration, filters the older catalogue read in the browser', async () => {
    const rpc = vi.fn(async (name) => (name === 'website_public_catalogue_query'
      ? { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }
      : { data: { total: 2, categories: [], items: ITEMS }, error: null }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = await createSiteRepository({ rpc }).queryCatalogue('mercy', { availability: 'out_of_stock' })
    expect(r.total).toBe(1)
    expect(r.items.map((i) => i.name)).toEqual(['Zinc 50mg'])
    expect(rpc).toHaveBeenLastCalledWith('website_public_catalogue', expect.objectContaining({ p_limit: 200 }))
    warn.mockRestore()
  })

  it('throws the database error', async () => {
    const r = createSiteRepository({ rpc: async () => ({ data: null, error: { message: 'boom' } }) })
    await expect(r.getSite('mercy')).rejects.toEqual({ message: 'boom' })
  })

  it('explains rate limits and unavailable sites in plain words', () => {
    expect(siteErrorMessage({ code: '54000', message: 'Too many requests' })).toMatch(/try again later/i)
    expect(siteErrorMessage({ message: 'This website is not available' })).toBe('This website is not available right now.')
    expect(siteErrorMessage(null)).toMatch(/something went wrong/i)
  })
})

describe('Business website (public)', () => {
  beforeEach(() => { localStorage.clear(); auth.user = null; document.title = 'CareFind' })

  it('shows a loading state, then the site in its template with the business name as the page title', async () => {
    const r = repo()
    mountSite(r)
    expect(screen.getByRole('status').textContent).toMatch(/loading/i)
    expect(await screen.findByText('Your neighbourhood pharmacy')).toBeTruthy()
    expect(document.querySelector('[data-website-template="pharmacy"][data-mode="live"]')).toBeTruthy()
    // SiteShell sets the title in an effect after the render that shows the site. On a busy machine findByText can
    // see that render before the effect has run, so wait for the title rather than read it once.
    await waitFor(() => expect(document.title).toBe('Mercy Pharmacy'))
    expect(r.getSite).toHaveBeenCalledWith('mercy')
  })

  it('says the website was not found when it is not published', async () => {
    mountSite(repo({ getSite: vi.fn(async () => null) }))
    expect(await screen.findByRole('heading', { name: 'Website not found' })).toBeTruthy()
  })

  it('shows an error with a retry that loads the site again', async () => {
    const getSite = vi.fn().mockRejectedValueOnce(new Error('network down')).mockResolvedValue(SITE)
    mountSite(repo({ getSite }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Your neighbourhood pharmacy')).toBeTruthy()
    expect(getSite).toHaveBeenCalledTimes(2)
  })

  it('resolves a custom domain to its site', async () => {
    const r = repo()
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<SiteShell repository={r} host="www.mercypharmacy.ng" basePath="" />}>
            <Route index element={<SitePage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByText('Your neighbourhood pharmacy')).toBeTruthy()
    expect(r.resolveHost).toHaveBeenCalledWith('www.mercypharmacy.ng')
    expect(r.getSite).toHaveBeenCalledWith('mercy')
  })

  it('lists the website catalogue and adds to the website\'s own cart, leaving the CareFind cart alone', async () => {
    localStorage.setItem('carefind_cart', JSON.stringify([]))
    mountSite(repo())
    await screen.findByText('Vitamin C 1000mg')
    const add = screen.getAllByRole('button', { name: /add .*vitamin c 1000mg.* to cart|add to cart/i })[0]
    fireEvent.click(add)
    await waitFor(() => expect(JSON.parse(localStorage.getItem(websiteCartKey('mercy')) || '[]')).toHaveLength(1))
    const [line] = JSON.parse(localStorage.getItem(websiteCartKey('mercy')))
    expect(line).toMatchObject({ ecommerce_product_id: 'l1', product_name: 'Vitamin C 1000mg', unit_price_kobo: 120000, vendor_id: 'b1', image_url: 'https://img.example/vc.png' })
    expect(JSON.parse(localStorage.getItem('carefind_cart'))).toEqual([])
  })

  it('searches the catalogue on the server', async () => {
    const r = repo()
    mountSite(r)
    await screen.findByText('Vitamin C 1000mg')
    const box = screen.getByRole('search')
    fireEvent.change(within(box).getByRole('searchbox'), { target: { value: 'zinc' } })
    fireEvent.submit(box)
    await waitFor(() => expect(r.getCatalogue).toHaveBeenLastCalledWith('mercy', expect.objectContaining({ search: 'zinc', offset: 0 })))
  })

  it('shows the catalogue error with a retry', async () => {
    const getCatalogue = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ total: 2, categories: [], items: ITEMS })
    mountSite(repo({ getCatalogue }))
    await screen.findByText(/Products could not be loaded/)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Vitamin C 1000mg')).toBeTruthy()
  })

  it('sends an enquiry and reports a rate limit in plain words', async () => {
    const sendEnquiry = vi.fn().mockRejectedValueOnce({ code: '54000', message: 'Too many requests' }).mockResolvedValue('enq1')
    mountSite(repo({ sendEnquiry }))
    const form = (await screen.findAllByRole('form'))[0] || document.querySelector('form[aria-label]')
    fireEvent.change(within(form).getByLabelText(/name/i), { target: { value: 'Ada Obi' } })
    fireEvent.change(within(form).getByLabelText(/phone/i), { target: { value: '08031234567' } })
    fireEvent.change(within(form).getByLabelText(/message/i), { target: { value: 'Do you have insulin?' } })
    fireEvent.submit(form)
    expect(await screen.findByText(/try again later/i)).toBeTruthy()
    fireEvent.submit(form)
    await waitFor(() => expect(sendEnquiry).toHaveBeenCalledTimes(2))
    expect(sendEnquiry.mock.calls[1][0]).toBe('mercy')
    expect(sendEnquiry.mock.calls[1][1]).toMatchObject({ name: 'Ada Obi', message: 'Do you have insulin?' })
  })

  it('opens the cart page at the website\'s cart, framed by the business, without CareFind\'s app shell', async () => {
    localStorage.setItem(websiteCartKey('mercy'), JSON.stringify([{ ecommerce_product_id: 'l1', product_name: 'Vitamin C 1000mg', unit_price_kobo: 120000, quantity: 1 }]))
    mountSite(repo(), '/site/mercy/cart')
    expect(await screen.findByText('Vitamin C 1000mg')).toBeTruthy()
    expect(screen.queryByTestId('app-shell')).toBeNull()
    expect(screen.getByRole('link', { name: /back to mercy pharmacy/i }).getAttribute('href')).toBe('/site/mercy')
    expect(screen.getByRole('link', { name: /continue shopping/i }).getAttribute('href')).toBe('/site/mercy')
  })

  // carehub_20270415: a website sells to guests, so a signed-out customer goes straight to the (guest) checkout. The CareFind
  // Shop cart still sends them to sign in (Cart.test.jsx).
  it('takes a signed-out customer straight to the website checkout, without signing in', async () => {
    localStorage.setItem(websiteCartKey('mercy'), JSON.stringify([{ ecommerce_product_id: 'l1', product_name: 'Vitamin C 1000mg', unit_price_kobo: 120000, quantity: 1 }]))
    render(
      <MemoryRouter initialEntries={['/site/mercy/cart']}>
        <Routes>
          <Route path="/site/:slug" element={<SiteShell repository={repo()} />}>
            <Route path="cart" element={<Cart />} />
            <Route path="checkout" element={<Where />} />
          </Route>
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>,
    )
    fireEvent.click(await screen.findByRole('button', { name: /checkout/i }))
    expect(await screen.findByTestId('where')).toHaveProperty('textContent', '/site/mercy/checkout')
    expect(screen.queryByTestId('from')).toBeNull()
  })
})

// Multi-page sites (carehub_20270413): pages, the shop with filters in the address, products, redirects, not found.
describe('Business website pages (public)', () => {
  beforeEach(() => { localStorage.clear(); auth.user = null; document.title = 'CareFind' })
  const L1 = '11111111-1111-4111-8111-111111111111'
  const PAGED_ITEMS = [{ ...ITEMS[0], listing_id: L1 }, ITEMS[1]]
  function pagedSite() {
    const pages = startPages()
    pages[1] = { ...pages[1], seo: { title: 'Our story', description: 'Family-run since 1990' } }
    return { ...SITE, content: { ...SITE.content, pages, redirects: [{ from: 'about-us', to: 'about' }] } }
  }
  const pagedRepo = (over = {}) => repo({
    getSite: vi.fn(async () => pagedSite()),
    queryCatalogue: vi.fn(async (slug, query, size) => applyCatalogueQuery(PAGED_ITEMS, { page: 1, sort: 'featured', ...query }, size)),
    getProduct: vi.fn(async (slug, id) => PAGED_ITEMS.find((i) => i.listing_id === id) || null),
    ...over,
  })

  it('finds the path inside the site on CareFind and on the site’s own host', () => {
    expect(sitePathOf('/site/mercy', '/site/mercy')).toBe('/')
    expect(sitePathOf('/site/mercy/about/', '/site/mercy')).toBe('/about')
    expect(sitePathOf('/shop', '')).toBe('/shop')
  })

  it('shows the header navigation with real links and opens a page with its own title and description', async () => {
    mountSite(pagedRepo())
    const nav = await screen.findByRole('navigation', { name: 'Site' })
    expect(within(nav).getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')]))
      .toEqual([['Home', '/site/mercy'], ['Shop', '/site/mercy/shop'], ['About us', '/site/mercy/about'], ['Contact us', '/site/mercy/contact']])
    fireEvent.click(within(nav).getByRole('link', { name: 'About us' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'About us' })).toBeTruthy()
    await waitFor(() => expect(document.title).toBe('Our story | Mercy Pharmacy'))
    expect(document.querySelector('meta[name="description"]').getAttribute('content')).toBe('Family-run since 1990')
  })

  it('redirects a renamed page’s old address, and shows the site’s own not-found page for an unknown one', async () => {
    mountSite(pagedRepo(), '/site/mercy/about-us')
    expect(await screen.findByRole('heading', { level: 1, name: 'About us' })).toBeTruthy()
  })

  it('a page names its canonical address (CareFind’s /site address, or the verified custom domain) and its preview tags', async () => {
    mountSite(pagedRepo(), '/site/mercy/about?utm=x')
    expect(await screen.findByRole('heading', { level: 1, name: 'About us' })).toBeTruthy()
    await waitFor(() => expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('https://carefind.app/site/mercy/about'))
    expect(document.querySelector('meta[property="og:url"]').getAttribute('content')).toBe('https://carefind.app/site/mercy/about')
    expect(document.querySelector('meta[property="og:title"]').getAttribute('content')).toBe('Our story | Mercy Pharmacy')
    cleanup()
    mountSite(pagedRepo({ getSite: vi.fn(async () => ({ ...pagedSite(), custom_domain: 'www.mercy.ng' })) }), '/site/mercy/about')
    await waitFor(() => expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('https://www.mercy.ng/about'))
  })

  it('a product page carries product tags; an unknown page has no canonical', async () => {
    const item = PAGED_ITEMS[0]
    mountSite(pagedRepo(), `/site/mercy/products/x--${item.listing_id}`)
    await waitFor(() => expect(document.querySelector('meta[property="og:type"]')?.getAttribute('content')).toBe('product'))
    expect(document.querySelector('link[rel="canonical"]').getAttribute('href')).toMatch(new RegExp(`/site/mercy/products/.+--${item.listing_id}$`))
    expect(document.querySelector('meta[property="product:price:currency"]').getAttribute('content')).toBe('NGN')
    cleanup()
    mountSite(pagedRepo(), '/site/mercy/nothing-here')
    await waitFor(() => expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex'))
    expect(document.querySelector('link[rel="canonical"]')).toBeNull()
  })

  it('an unknown page is not found, marked noindex', async () => {
    mountSite(pagedRepo(), '/site/mercy/nothing-here')
    expect(await screen.findByText(/page could not be found|page not found/i)).toBeTruthy()
    await waitFor(() => expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex'))
  })

  it('the shop keeps its filters in the address and asks the server for them', async () => {
    const r = pagedRepo()
    mountSite(r, '/site/mercy/shop?category=Vitamins&sort=price_desc')
    expect(await screen.findByText('1 product')).toBeTruthy()
    expect(r.queryCatalogue).toHaveBeenLastCalledWith('mercy', expect.objectContaining({ category: 'Vitamins', sort: 'price_desc', page: 1 }))
    fireEvent.click(screen.getAllByRole('button', { name: /clear all/i })[0])
    expect(await screen.findByText('2 products')).toBeTruthy()
  })

  it('a category address resolves the category by its slug', async () => {
    const r = pagedRepo()
    mountSite(r, '/site/mercy/categories/vitamins')
    expect(await screen.findByText('1 product')).toBeTruthy()
    expect(r.queryCatalogue).toHaveBeenLastCalledWith('mercy', expect.objectContaining({ category: 'Vitamins' }))
  })

  it('opens a product page from its address, and Buy now adds it and goes to checkout', async () => {
    mountSite(pagedRepo(), `/site/mercy/products/vitamin-c-1000mg--${L1}`)
    expect(await screen.findByRole('heading', { level: 1, name: 'Vitamin C 1000mg' })).toBeTruthy()
    await waitFor(() => expect(document.title).toBe('Vitamin C 1000mg | Mercy Pharmacy'))
    fireEvent.click(screen.getByRole('button', { name: /buy vitamin c 1000mg now/i }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/site/mercy/checkout'))
    expect(JSON.parse(localStorage.getItem(websiteCartKey('mercy')))).toHaveLength(1)
  })
})

function LoginProbe() {
  return <output data-testid="from">{useLocation().state?.from}</output>
}

describe('safeReturnPath (sign-in return)', () => {
  it('returns only to a page inside the app', () => {
    expect(safeReturnPath('/site/mercy/checkout')).toBe('/site/mercy/checkout')
    expect(safeReturnPath('/orders/o1?reference=x')).toBe('/orders/o1?reference=x')
    expect(safeReturnPath('//evil.example/path')).toBeNull()
    expect(safeReturnPath('/\\evil.example')).toBeNull()
    expect(safeReturnPath('https://evil.example')).toBeNull()
    expect(safeReturnPath('/login')).toBeNull()
    expect(safeReturnPath('/reset-password?x=1')).toBeNull()
    expect(safeReturnPath(undefined)).toBeNull()
  })
})
