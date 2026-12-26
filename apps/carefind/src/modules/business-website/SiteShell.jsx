// A business website on CareFind: loads the published site (by /site/<slug>, a subdomain or a verified custom domain),
// then serves its pages with the site's own cart and order links. Ordering, payment and the customer's account are
// CareFind's (one account, one checkout, one payment engine); the site only brands them.
import { Suspense, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { Link, Outlet, useLocation, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { readableOn, safeUrl } from '@care-ecosystem/shared-website'
import { CartProvider } from '../shop/CartProvider'
import { createCartRepository, websiteCartKey } from '../shop/cartRepository'
import { ShopChannelProvider, websiteShop } from '../shop/shopChannel'
import { siteRepository as defaultRepo, siteErrorMessage } from './siteRepository'

const CAREFIND_URL = import.meta.env.VITE_CAREFIND_URL || 'https://carefind.app'
const page = { minHeight: '60vh', display: 'grid', placeItems: 'center', padding: 24, textAlign: 'center', fontFamily: 'system-ui, sans-serif' }

export default function SiteShell({ slug: slugProp, host, basePath: baseProp, repository = defaultRepo }) {
  const params = useParams()
  const location = useLocation()
  const [state, setState] = useState({ status: 'loading', site: null, error: '' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    setState({ status: 'loading', site: null, error: '' })
    ;(async () => {
      try {
        const slug = slugProp || params.slug || (host ? await repository.resolveHost(host) : null)
        const site = slug ? await repository.getSite(slug) : null
        if (!live) return
        setState(site ? { status: 'ready', site, error: '' } : { status: 'missing', site: null, error: '' })
      } catch (err) {
        console.error('[website] site load failed', err)
        if (live) setState({ status: 'error', site: null, error: siteErrorMessage(err) })
      }
    })()
    return () => { live = false }
  }, [slugProp, params.slug, host, repository, attempt])

  const site = state.site
  const basePath = baseProp ?? `/site/${params.slug || ''}`
  // Keyed on the slug alone: a fresh copy of the same site keeps the same cart and checkout channel.
  const slug = site?.slug || ''
  const cart = useMemo(() => (slug ? createCartRepository(websiteCartKey(slug)) : null), [slug])
  const channel = useMemo(() => (slug ? websiteShop({ slug, basePath, checkStock: (ids) => repository.checkCart(slug, ids) }) : null), [slug, basePath, repository])

  // The page title and description are the business's, not CareFind's. A layout effect, so a page's own title
  // (SitePage, an ordinary effect) is applied after it and wins.
  useLayoutEffect(() => {
    if (!site) return undefined
    const previous = document.title
    document.title = site.business.name
    const meta = document.querySelector('meta[name="description"]')
    const before = meta?.getAttribute('content')
    const description = site.content?.seo?.description || site.content?.about?.tagline
    if (meta && description) meta.setAttribute('content', description)
    return () => { document.title = previous; if (meta && before != null) meta.setAttribute('content', before) }
  }, [site])

  if (state.status === 'loading') return <div role="status" style={page}>Loading…</div>
  if (state.status === 'error') {
    return (
      <div role="alert" style={page}>
        <div><h1 style={{ fontSize: 22 }}>This website could not be loaded</h1><p>{state.error}</p>
          <button type="button" onClick={() => setAttempt((n) => n + 1)} style={{ minHeight: 44, padding: '0 20px', borderRadius: 999, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer' }}>Try again</button></div>
      </div>
    )
  }
  if (state.status === 'missing') {
    return (
      <div style={page}>
        <div><h1 style={{ fontSize: 22 }}>Website not found</h1><p>This website does not exist or is not published at the moment.</p>
          <a href={CAREFIND_URL}>Go to CareFind</a></div>
      </div>
    )
  }

  // Cart, checkout and orders are CareFind's own pages framed by the business; every other address is a site page
  // with the site's own header and footer.
  const inner = location.pathname.slice(basePath.replace(/\/+$/, '').length).split('/').filter(Boolean)[0] || ''
  const framed = ['cart', 'checkout', 'orders', 'order-success'].includes(inner)
  return (
    <ShopChannelProvider value={channel}>
      <CartProvider repository={cart}>
        {framed && <SiteBar site={site} home={channel.paths.shop} />}
        <Suspense fallback={<div role="status" style={page}>Loading…</div>}>
          <Outlet context={{ site, repository, channel, basePath }} />
        </Suspense>
      </CartProvider>
    </ShopChannelProvider>
  )
}

// Cart, checkout and order pages keep the business's name and colour above CareFind's shop pages.
function SiteBar({ site, home }) {
  const primary = /^#[0-9a-f]{6}$/i.test(site.content?.branding?.primaryColor || '') ? site.content.branding.primaryColor : '#0e6f5a'
  const logo = safeUrl(site.content?.branding?.logoUrl)
  return (
    <header style={{ background: primary, color: readableOn(primary) }}>
      <div style={{ maxWidth: 800, margin: '0 auto', padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 10 }}>
        <Link to={home} style={{ color: 'inherit', display: 'inline-flex', alignItems: 'center', gap: 8, textDecoration: 'none', minHeight: 44 }}>
          <ArrowLeft size={18} aria-hidden="true" />
          {logo ? <img src={logo} alt="" style={{ height: 28, width: 'auto' }} /> : null}
          <span style={{ fontWeight: 700 }}>Back to {site.business.name}</span>
        </Link>
        <span style={{ marginLeft: 'auto', fontSize: 12, opacity: 0.85 }}>Secure checkout by CareFind</span>
      </div>
    </header>
  )
}
