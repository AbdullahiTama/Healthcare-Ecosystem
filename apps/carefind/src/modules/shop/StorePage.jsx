// A seller's store on CareFind (/store/:businessId): who the seller is and everything it sells on the CareFind Shop,
// with a link to its business website when it has published one. Shown only for an eligible merchant: a business that
// is publicly listed on CareFind (active, not hidden, not deleted: the marketplace's own rule) and whose online store
// is approved. Products are the ones a customer can buy (Active, published on CareFind, not prescription, in stock),
// read through the same public path as the Shop; the cart, checkout and payment are the Shop's own.
//
// The website is linked only through its public addresses: /site/<slug>, or its custom domain once that is verified
// (website_public_link, carehub_20270409). Nothing on this page reads cost, supplier or exact stock.
import { useCallback, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, BadgeCheck, ExternalLink, Globe, MapPin, Store } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, CardSkeleton, Empty, ErrorState, Input, Toast, useToast } from '../../components/ui'
import AppShell from '../../components/layout/AppShell.jsx'
import BottomNav from '../../components/BottomNav.jsx'
import { useAuth } from '../../providers/AuthContext'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useSeo } from '../../lib/seo/useSeo.js'
import { NOINDEX, businessType, isPublicBusiness } from '../../lib/seo/pages.js'
import { businessPath, idFromParam } from '../../lib/seo/slugs.js'
import { businessProfileRepository } from '../business-profiles-reviews/repositories'
import ProductGrid from '../marketplace/ProductGrid'
import { createShopRepository } from './shopRepository'
import { useCart } from './CartProvider'
import { useWishlist } from './WishlistProvider'
import { storePath } from './storePath.js'

const shopRepository = createShopRepository()

// Where the business's website is reached: its verified custom domain, else its CareFind address. Never anything else.
export function websiteHref(link) {
  if (!link?.slug && !link?.custom_domain) return null
  if (link.custom_domain) return { href: `https://${link.custom_domain}`, label: link.custom_domain, external: true }
  return { href: link.path || `/site/${encodeURIComponent(link.slug)}`, label: 'Visit website', external: false }
}

// The products a buyer types into the store's search, matched as the Shop matches them (name, generic name, category).
export function matchesStoreSearch(row, query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return true
  const p = row.products || {}
  return [p.name, p.generic_name, row.category].some((v) => String(v || '').toLowerCase().includes(q))
}

async function loadStore(businessId) {
  const business = await businessProfileRepository.getBusinessById(businessId)
  if (!isPublicBusiness(business)) return { business: null, eligible: false, website: null }
  const { approved, website } = await shopRepository.getStoreStatus(businessId)
  return { business, eligible: approved, website: approved ? website : null }
}

function StoreHeader({ business, website, productCount }) {
  const { isMobile } = useBreakpoint()
  const type = businessType(business.business_type).label
  const place = [business.city, business.state].filter(Boolean).join(', ')
  const site = websiteHref(website)
  // as the product page's seller buttons (contactButton): 44 high, 12 round, 13 bold
  const linkStyle = { display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '10px 12px', borderRadius: 12, fontSize: 13, fontWeight: 700, textDecoration: 'none', boxSizing: 'border-box' }
  return (
    <Card style={{ padding: 16, marginBottom: 16 }}>
      <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', flexWrap: isMobile ? 'wrap' : 'nowrap' }}>
        <div style={{ width: 64, height: 64, borderRadius: 14, background: theme.tealMist, color: theme.tealDeep, display: 'grid', placeItems: 'center', overflow: 'hidden', flexShrink: 0, border: `1px solid ${theme.border}` }}>
          {business.logo_url
            ? <img src={business.logo_url} alt={`${business.name} logo`} width={64} height={64} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            : <Store size={28} aria-hidden="true" />}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 style={{ margin: 0, fontSize: isMobile ? 20 : 24, fontWeight: 900, letterSpacing: '-0.02em', lineHeight: 1.15, color: theme.navy }}>{business.name}</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: theme.textMid, display: 'flex', flexWrap: 'wrap', gap: '4px 12px', alignItems: 'center' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#166534', fontWeight: 700 }}>
              <BadgeCheck size={14} aria-hidden="true" /> Approved seller on CareFind
            </span>
            <span>{type}</span>
            {place && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><MapPin size={13} aria-hidden="true" /> {place}</span>}
          </p>
          {business.description && <p style={{ margin: '8px 0 0', fontSize: 13, color: theme.textMid, lineHeight: 1.5 }}>{business.description}</p>}
          <p style={{ margin: '8px 0 0', fontSize: 12.5, color: theme.textLight }}>{productCount === 1 ? '1 product' : `${productCount} products`} on the CareFind Shop</p>
        </div>
      </div>
      <nav aria-label={`More from ${business.name}`} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
        <Link to={businessPath(business)} style={{ ...linkStyle, background: theme.tealMist, color: theme.tealDeep }}>Business profile and reviews</Link>
        {site && (site.external
          ? <a href={site.href} target="_blank" rel="noopener noreferrer" aria-label={`Website: ${site.label} (opens in a new tab)`} style={{ ...linkStyle, background: '#fff', color: theme.tealDeep, border: `1px solid ${theme.border}` }}><Globe size={15} aria-hidden="true" /> {site.label} <ExternalLink size={13} aria-hidden="true" /></a>
          : <Link to={site.href} style={{ ...linkStyle, background: '#fff', color: theme.tealDeep, border: `1px solid ${theme.border}` }}><Globe size={15} aria-hidden="true" /> {site.label}</Link>)}
      </nav>
    </Card>
  )
}

function StoreContent() {
  const { businessId: param } = useParams()
  const businessId = idFromParam(param)
  const { addItem } = useCart()
  const { has: hasWishlist, toggle: toggleWishlist } = useWishlist()
  const { msg: toastMsg, type: toastType, show: showToast } = useToast()
  const [query, setQuery] = useState('')

  const store = useQuery({ queryKey: ['carefind-store', businessId], queryFn: () => loadStore(businessId), enabled: !!businessId, staleTime: 60 * 1000 })
  const eligible = !!store.data?.eligible
  const products = useQuery({
    queryKey: ['carefind-store-products', businessId],
    queryFn: () => shopRepository.getStoreProducts(businessId),
    enabled: eligible,
    staleTime: 30 * 1000,
  })
  if (store.error) console.error('[store] could not load the store', store.error)
  if (products.error) console.error('[store] could not load the store products', products.error)

  const business = store.data?.business
  const rows = useMemo(() => (products.data || []).filter((r) => matchesStoreSearch(r, query)), [products.data, query])
  useSeo({
    title: business ? `${business.name} on the CareFind Shop` : 'Store',
    description: business ? `Health products from ${business.name}${business.city ? ` in ${business.city}` : ''}, delivered or ready for pickup through the CareFind Shop.` : undefined,
    path: businessId ? storePath(businessId) : undefined,
    // the business's profile is its indexed page; the store lists what changes by the minute
    robots: NOINDEX,
    ready: !store.isLoading,
  })

  const handleAddToCart = useCallback((item) => {
    addItem(item)
    showToast('Added to cart!', { type: 'success', duration: 2000 })
  }, [addItem, showToast])

  const back = (
    <Link to="/search?tab=shop" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, color: theme.tealDeep, textDecoration: 'none', fontSize: 13, fontWeight: 700 }}>
      <ArrowLeft size={14} aria-hidden="true" /> Back to Shop
    </Link>
  )

  if (!businessId || (!store.isLoading && !store.error && !eligible)) {
    return (
      <div style={{ maxWidth: 720, margin: '0 auto', padding: 16 }}>
        {back}
        <Card style={{ marginTop: 8 }}>
          <Empty
            icon={<Store size={40} strokeWidth={1.5} color={theme.gray300} />}
            title="This store is not available"
            description={business
              ? `${business.name} does not sell on the CareFind Shop right now.`
              : 'The seller may have closed their store or the link may be wrong.'}
          />
          {business && (
            <p style={{ margin: '0 0 24px', textAlign: 'center' }}>
              <Link to={businessPath(business)} style={{ color: theme.tealDeep, fontWeight: 700, fontSize: 13 }}>See {business.name}&apos;s profile</Link>
            </p>
          )}
        </Card>
      </div>
    )
  }

  return (
    <div style={{ maxWidth: 1100, margin: '0 auto', padding: 16 }}>
      <Toast msg={toastMsg} type={toastType} />
      {back}
      {store.isLoading ? (
        <div role="status" aria-label="Loading the store" style={{ margin: '8px 0 16px' }}><CardSkeleton /></div>
      ) : store.error ? (
        <Card style={{ marginTop: 8 }}><ErrorState message="We couldn't load this store. Please try again." onRetry={() => store.refetch()} /></Card>
      ) : (
        <>
          <div style={{ marginTop: 8 }}>
            <StoreHeader business={business} website={store.data.website} productCount={(products.data || []).length} />
          </div>
          <section aria-labelledby="store-products-heading">
            <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', margin: '4px 0 12px' }}>
              <div style={{ minWidth: 0 }}>
                <h2 id="store-products-heading" style={{ margin: 0, fontSize: 20, fontWeight: 900, letterSpacing: '-0.02em', color: theme.navy }}>Products</h2>
                <p style={{ margin: '2px 0 0 0', fontSize: 13, color: theme.textMid }}>
                  {query.trim() ? `${rows.length} ${rows.length === 1 ? 'product' : 'products'} found` : 'Ordered and paid for through CareFind. Prescription medicines are not sold online.'}
                </p>
              </div>
              {(products.data || []).length > 0 && (
                <Input type="search" value={query} onChange={setQuery} placeholder="Search this store" aria-label="Search this store" style={{ flex: '1 1 220px', maxWidth: 320 }} />
              )}
            </div>
            <ProductGrid
              gridId="store-product-grid"
              rows={rows}
              loading={products.isLoading}
              error={products.error ? 'Could not load this store\'s products' : ''}
              onRetry={() => products.refetch()}
              onAddToCart={handleAddToCart}
              onToggleWishlist={toggleWishlist}
              hasWishlist={hasWishlist}
              ratings={{}}
              variant="shop"
              emptyTitle={query.trim() ? `No products found for "${query.trim()}"` : 'No products on the CareFind Shop right now'}
              emptyHint={query.trim() ? 'Try a different search term.' : `Check back soon, or contact ${business.name} from their profile.`}
            />
          </section>
        </>
      )}
    </div>
  )
}

// Like the other shop pages: inside the site shell, and on a phone the content with the bottom navigation.
export default function StorePage() {
  const { user } = useAuth()
  const { isMobile } = useBreakpoint()
  if (isMobile) {
    return (
      <>
        <StoreContent />
        <BottomNav />
      </>
    )
  }
  return (
    <AppShell user={user}>
      <StoreContent />
    </AppShell>
  )
}
