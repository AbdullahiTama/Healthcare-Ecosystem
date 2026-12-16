// The website itself: the published content in its template, the website's products from the central catalogue
// (search, categories, more), CareFind reviews when the business shows them, ordering into the site's cart, enquiries.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useOutletContext } from 'react-router-dom'
import { WebsiteRenderer } from '@care-ecosystem/shared-website'
import { useCart } from '../shop/CartProvider'
import { siteErrorMessage } from './siteRepository'

const PAGE = 24

export default function SiteHome() {
  const { site, repository, channel } = useOutletContext()
  const { addItem, count } = useCart()
  const navigate = useNavigate()
  const [query, setQuery] = useState({ search: '', category: '' })
  const [catalogue, setCatalogue] = useState({ loading: true, items: [], categories: [], total: 0 })
  const [reviews, setReviews] = useState(null)
  const request = useRef(0)

  const load = useCallback(async (append = false) => {
    const id = ++request.current
    setCatalogue((c) => ({ ...c, loading: !append, loadingMore: append, error: null }))
    try {
      const offset = append ? catalogue.items.length : 0
      const data = await repository.getCatalogue(site.slug, { ...query, limit: PAGE, offset })
      if (id !== request.current) return
      setCatalogue({
        loading: false, loadingMore: false, error: null, total: data?.total || 0, categories: data?.categories || [],
        items: append ? [...catalogue.items, ...(data?.items || [])] : data?.items || [], ...query,
      })
    } catch (err) {
      console.error('[website] catalogue failed', err)
      if (id === request.current) setCatalogue((c) => ({ ...c, loading: false, loadingMore: false, error: siteErrorMessage(err) }))
    }
  }, [repository, site.slug, query, catalogue.items])

  useEffect(() => { load(false) }, [query]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!site.content?.showReviews) return
    repository.getReviews(site.slug).then(setReviews).catch((err) => console.warn('[website] reviews unavailable', err?.message))
  }, [repository, site.slug, site.content?.showReviews])

  const ctx = {
    mode: 'live',
    commerceEnabled: !!site.commerce_enabled,
    cartCount: count,
    onOpenCart: () => navigate(channel.paths.cart),
    onAddToCart: (item, quantity) => addItem({
      ecommerce_product_id: item.listing_id, product_name: item.name, unit_price_kobo: item.price_kobo, quantity,
      image_url: item.images?.[0] || null, vendor_id: site.business.id, vendor_business_id: site.business.id, sale_type: item.sale_type || null,
    }),
    onSearch: (search) => setQuery((q) => ({ ...q, search })),
    onCategory: (category) => setQuery((q) => ({ ...q, category })),
    onLoadMore: () => load(true),
    onRetry: () => load(false),
    onEnquiry: async (form) => {
      try {
        await repository.sendEnquiry(site.slug, form)
      } catch (err) {
        throw new Error(siteErrorMessage(err))
      }
    },
  }

  return <WebsiteRenderer template={site.template} content={site.content} business={site.business} catalogue={catalogue} reviews={reviews} ctx={ctx} />
}
