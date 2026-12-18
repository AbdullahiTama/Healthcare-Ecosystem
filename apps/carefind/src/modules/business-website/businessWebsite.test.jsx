// The public business website served by CareFind: which host serves which site, the public RPCs it calls, the site shell
// (loading, not found, error, per-site cart), the home page (catalogue, add to cart, enquiries) and the website cart page.
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div data-testid="app-shell">{children}</div> }))
const auth = vi.hoisted(() => ({ user: null }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: auth.user, loading: false }) }))
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: false, isTablet: false }) }))
vi.mock('../../config/supabaseClient', () => ({ supabase: { rpc: vi.fn() } }))

import { resolveSiteHost } from './siteHost'
import { createSiteRepository, siteErrorMessage } from './siteRepository'
import SiteShell from './SiteShell'
import SiteHome from './SiteHome'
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
          <Route index element={<SiteHome />} />
          <Route path="cart" element={<Cart />} />
          <Route path="*" element={<Where />} />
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
            <Route index element={<SiteHome />} />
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

  it('sends a signed-out customer to sign in and back to the website checkout', async () => {
    localStorage.setItem(websiteCartKey('mercy'), JSON.stringify([{ ecommerce_product_id: 'l1', product_name: 'Vitamin C 1000mg', unit_price_kobo: 120000, quantity: 1 }]))
    render(
      <MemoryRouter initialEntries={['/site/mercy/cart']}>
        <Routes>
          <Route path="/site/:slug" element={<SiteShell repository={repo()} />}>
            <Route path="cart" element={<Cart />} />
          </Route>
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>,
    )
    fireEvent.click(await screen.findByRole('button', { name: /checkout/i }))
    expect(await screen.findByTestId('from')).toHaveProperty('textContent', '/site/mercy/checkout')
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
