// Every public page of a business website except the cart, checkout and orders: its pages ("/", "/about", custom
// pages), the shop ("/shop", "/categories/<category>") and product details ("/products/<name>--<id>"), resolved by the
// shared resolveSitePath so the public site and CareHub's preview agree on every address. Draft pages never arrive
// here (website_public_site strips them on the server), a renamed page's old address redirects, an unknown address
// shows the site's own "page not found".
//
// Data: the published site from SiteShell; products only through the public RPCs (website_public_catalogue_query for
// the shop and product grids, website_public_catalogue for a template's own home-page catalogue, website_public_product
// for a product page). Ordering goes to the site's own cart and CareFind's checkout.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom'
import {
  ProductView, ShopView, SiteRenderer, categoryFromSlug, categorySlug, parseCatalogueQuery, productPathSegment, resolveSitePath,
  serializeCatalogueQuery, siteBrand, normalizeContent,
} from '@care-ecosystem/shared-website'
import { useCart } from '../shop/CartProvider'
import { siteErrorMessage } from './siteRepository'
import { useSiteMeta } from './siteMeta'

const PAGE = 24

// The path inside the site ("/about") from the browser's path ("/site/mercy/about" or "/about" on its own host).
export function sitePathOf(pathname, basePath) {
  const base = (basePath || '').replace(/\/+$/, '')
  const rest = base && pathname.startsWith(base) ? pathname.slice(base.length) : pathname
  return `/${rest.replace(/^\/+/, '').replace(/\/+$/, '')}`
}

// A template's own home-page catalogue (search, categories, load more), as before pages existed.
function useTemplateCatalogue(site, repository, enabled) {
  const [query, setQuery] = useState({ search: '', category: '' })
  const [catalogue, setCatalogue] = useState({ loading: enabled, items: [], categories: [], total: 0 })
  const request = useRef(0)
  const items = useRef([])
  const load = useCallback(async (append = false) => {
    const id = ++request.current
    setCatalogue((c) => ({ ...c, loading: !append, loadingMore: append, error: null }))
    try {
      const data = await repository.getCatalogue(site.slug, { ...query, limit: PAGE, offset: append ? items.current.length : 0 })
      if (id !== request.current) return
      items.current = append ? [...items.current, ...(data?.items || [])] : data?.items || []
      setCatalogue({ loading: false, loadingMore: false, error: null, total: data?.total || 0, categories: data?.categories || [], items: items.current, ...query })
    } catch (err) {
      console.error('[website] catalogue failed', err)
      if (id === request.current) setCatalogue((c) => ({ ...c, loading: false, loadingMore: false, error: siteErrorMessage(err) }))
    }
  }, [repository, site.slug, query])
  useEffect(() => { if (enabled) load(false) }, [enabled, load])
  return {
    catalogue,
    onSearch: (search) => setQuery((q) => ({ ...q, search })),
    onCategory: (category) => setQuery((q) => ({ ...q, category })),
    onLoadMore: () => load(true),
    onRetry: () => load(false),
  }
}

// The shop listing for a query, from the server (filters, sort, page and count all server-side).
function useShopResult(site, repository, query, enabled) {
  const [result, setResult] = useState({ loading: true, error: '', items: [], total: 0, facets: null })
  const [attempt, setAttempt] = useState(0)
  const key = JSON.stringify(query)
  useEffect(() => {
    if (!enabled) return undefined
    let live = true
    setResult((r) => ({ ...r, loading: true, error: '' }))
    repository.queryCatalogue(site.slug, JSON.parse(key))
      .then((data) => { if (live) setResult({ loading: false, error: '', items: data?.items || [], total: data?.total || 0, facets: data?.facets || null }) })
      .catch((err) => {
        console.error('[website] shop query failed', err)
        if (live) setResult((r) => ({ ...r, loading: false, error: siteErrorMessage(err) }))
      })
    return () => { live = false }
  }, [repository, site.slug, key, enabled, attempt])
  return { result, retry: () => setAttempt((n) => n + 1) }
}

function useSiteCategories(site, repository, enabled) {
  const [state, setState] = useState({ list: null, error: '' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled || state.list) return undefined
    let live = true
    repository.queryCatalogue(site.slug, {}, 1)
      .then((data) => { if (live) setState({ list: data?.facets?.categories || [], error: '' }) })
      .catch((err) => {
        console.error('[website] categories failed', err)
        if (live) setState({ list: null, error: siteErrorMessage(err) })
      })
    return () => { live = false }
  }, [repository, site.slug, enabled, state.list, attempt])
  return { ...state, retry: () => setAttempt((n) => n + 1) }
}

function useProduct(site, repository, listingId, enabled) {
  const [state, setState] = useState({ loading: true, error: '', item: null })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled) return undefined
    let live = true
    if (!listingId) { setState({ loading: false, error: '', item: null }); return undefined }
    setState({ loading: true, error: '', item: null })
    repository.getProduct(site.slug, listingId)
      .then((item) => { if (live) setState({ loading: false, error: '', item: item || null }) })
      .catch((err) => {
        console.error('[website] product failed', err)
        if (live) setState({ loading: false, error: siteErrorMessage(err), item: null })
      })
    return () => { live = false }
  }, [repository, site.slug, listingId, enabled, attempt])
  return { state, retry: () => setAttempt((n) => n + 1) }
}

export default function SitePage() {
  const { site, repository, channel, basePath = '' } = useOutletContext()
  const { addItem, count } = useCart()
  const navigate = useNavigate()
  const location = useLocation()
  const [params] = useSearchParams()
  const content = useMemo(() => normalizeContent(site.content, site.template), [site.content, site.template])
  const brand = siteBrand(content)
  const path = sitePathOf(location.pathname, basePath)
  const route = resolveSitePath(content, path)

  const href = useCallback((to) => {
    const [p, rest = ''] = String(to).split(/(?=[?#])/)
    const full = `${basePath.replace(/\/+$/, '')}${p === '/' ? '' : p}` || '/'
    return `${full}${rest}`
  }, [basePath])

  const usesTemplate = route.kind === 'page' && route.page.sections.some((s) => s.type === 'template_home' && !s.hidden)
  const template = useTemplateCatalogue(site, repository, usesTemplate)
  const isShop = route.kind === 'shop' || route.kind === 'category'
  // A category address names the category by its slug; the real name comes from the site's live categories.
  const categories = useSiteCategories(site, repository, route.kind === 'category')
  const category = route.kind === 'category' ? (categories.list ? categoryFromSlug(route.slug, categories.list) : null) : ''
  const query = useMemo(() => {
    const q = parseCatalogueQuery(params)
    return route.kind === 'category' ? { ...q, category: category || '' } : q
  }, [params, route.kind, category])
  const unknownCategory = route.kind === 'category' && !!categories.list && !category
  const shop = useShopResult(site, repository, query, isShop && category !== null && !unknownCategory)
  const product = useProduct(site, repository, route.kind === 'product' ? route.listingId : '', route.kind === 'product')

  const [reviews, setReviews] = useState(null)
  useEffect(() => {
    if (!content.showReviews || !usesTemplate) return
    repository.getReviews(site.slug).then(setReviews).catch((err) => console.warn('[website] reviews unavailable', err?.message))
  }, [repository, site.slug, content.showReviews, usesTemplate])

  const addToCart = (item, quantity) => addItem({
    ecommerce_product_id: item.listing_id, product_name: item.name, unit_price_kobo: item.price_kobo, quantity,
    image_url: item.images?.[0] || null, vendor_id: site.business.id, vendor_business_id: site.business.id, sale_type: item.sale_type || null,
  })
  const loadProducts = useCallback(async ({ category: c = '', sort = 'featured', limit = PAGE } = {}) => {
    const data = await repository.queryCatalogue(site.slug, { category: c, sort, page: 1 }, limit)
    return { items: data?.items || [], categories: data?.facets?.categories || [], total: data?.total || 0 }
  }, [repository, site.slug])

  const ctx = {
    mode: 'live',
    commerceEnabled: !!site.commerce_enabled,
    cartCount: count,
    currentPath: path,
    href,
    navigate: (to) => navigate(href(to)),
    loadProducts,
    productHref: (item) => `/products/${productPathSegment(item)}`,
    onOpenCart: () => navigate(channel.paths.cart),
    onAddToCart: addToCart,
    onBuyNow: (item, quantity) => { addToCart(item, quantity); navigate(channel.paths.checkout) },
    onSearch: template.onSearch,
    onCategory: template.onCategory,
    onLoadMore: template.onLoadMore,
    onRetry: template.onRetry,
    onEnquiry: async (form) => {
      try {
        await repository.sendEnquiry(site.slug, form)
      } catch (err) {
        throw new Error(siteErrorMessage(err))
      }
    },
  }

  const productTitle = route.kind === 'product' ? product.state.item?.name : ''
  useSiteMeta({
    site,
    content,
    title: route.kind === 'page' ? (route.page.seo.title || (route.page.isHome ? '' : route.page.title))
      : isShop ? (category || 'Shop') : route.kind === 'product' ? productTitle : route.kind === 'notfound' ? 'Page not found' : '',
    description: route.kind === 'page' ? route.page.seo.description : route.kind === 'product' ? product.state.item?.description : '',
    noindex: route.kind === 'notfound' || unknownCategory || (route.kind === 'product' && !product.state.loading && !product.state.item),
    // The canonical address: the page's own path (a renamed product slug or filters in the query never make a copy).
    path: route.kind === 'page' ? (route.page.isHome ? '/' : `/${route.page.slug}`)
      : route.kind === 'product' ? (product.state.item ? `/products/${productPathSegment(product.state.item)}` : null)
        : isShop ? path.split('?')[0] : null,
    image: route.kind === 'product' ? product.state.item?.images?.[0] : null,
    product: route.kind === 'product' && product.state.item ? { price_kobo: product.state.item.price_kobo, availability: product.state.item.availability } : null,
  })

  if (route.kind === 'redirect') return <Navigate to={href(route.to)} replace />
  // cart, checkout and order addresses have their own routes; reaching one here means a malformed address
  if (['cart', 'checkout', 'order'].includes(route.kind)) return <Navigate to={href('/')} replace />

  const shell = { template: site.template, content, business: site.business, ctx }
  if (route.kind === 'page') {
    return <SiteRenderer {...shell} page={route.page} catalogue={template.catalogue} reviews={reviews} />
  }
  if (unknownCategory) return <SiteRenderer {...shell} page={null} />
  if (isShop) {
    const result = categories.error ? { loading: false, error: categories.error, items: [], total: 0, facets: null } : shop.result
    const onQuery = (next) => {
      // staying in the category keeps its address; choosing another category (or none) goes to /shop
      const inCategory = route.kind === 'category' && next.category === category
      const qs = serializeCatalogueQuery(inCategory ? { ...next, category: '' } : next)
      const at = inCategory ? `/categories/${categorySlug(category)}` : '/shop'
      navigate(href(qs ? `${at}?${qs}` : at))
    }
    return (
      <SiteRenderer {...shell}>
        <ShopView title={category || 'Shop'} query={query} onQuery={onQuery} result={result} ctx={ctx} brand={brand} retry={categories.error ? categories.retry : shop.retry} />
      </SiteRenderer>
    )
  }
  if (route.kind === 'product') {
    return (
      <SiteRenderer {...shell}>
        {product.state.loading || product.state.error || product.state.item
          ? <ProductView state={product.state} ctx={ctx} brand={brand} retry={product.retry} />
          : null}
      </SiteRenderer>
    )
  }
  return <SiteRenderer {...shell} page={null} />
}
