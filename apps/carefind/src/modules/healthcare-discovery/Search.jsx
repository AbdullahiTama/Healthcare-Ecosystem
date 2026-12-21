import { useEffect, useState, useRef, useCallback } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../../config/supabaseClient'
import Shop from '../shop/Shop'
import { useAuth } from '../../providers/AuthContext'
import {
  BadgeCheck, ChevronRight, MapPin, Pill as PillIcon, Search as SearchIcon, SearchX, ShoppingBag,
  Sparkles, Star, Stethoscope,
} from 'lucide-react'
import { theme } from '../../styles/theme'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useHeaderIdentity } from '../../hooks/useHeaderIdentity'
import { useGeolocation } from '../../hooks/useGeolocation'
import LocationNotice from '../../components/LocationNotice'
import AppShell from '../../components/layout/AppShell.jsx'
import BottomNav from '../../components/BottomNav.jsx'
import { Avatar, Card, Empty, Toast, useToast } from '../../components/ui'
import StoryAvatar from '../../components/StoryAvatar.jsx'
import StoryViewer from '../social-feed/components/StoryViewer.jsx'
import { markStoriesViewed } from '../social-feed/storyViews.js'
import { canShowPrice, noPriceLabel, SALE_TYPE_LABELS, businessCoords, distanceMeters, formatDistance, distanceLabel } from '../utils/marketplace.js'
import { recordContactLead } from '../utils/contactLeads.js'
import MarketplaceTabs from '../marketplace/MarketplaceTabs.jsx'
import BrandLogo, { HEADER_LOGO_HEIGHT } from '../../components/BrandLogo.jsx'
import { useCart } from '../shop/CartProvider'
import FilterSheet, { filterSheetActiveCount } from '../../components/FilterSheet.jsx'
import FilterFAB from '../../components/FilterFAB.jsx'
import ProductGrid from '../marketplace/ProductGrid.jsx'
import ProductResultCard from './components/ProductResultCard.jsx'
import FacilityCard from './components/FacilityCard.jsx'
import ResultsMap from '../business-discovery/components/ResultsMap.jsx'
import ProductRequestForm, { ProductRequestPrompt } from '../product-requests/ProductRequestForm.jsx'
import { useFeatured, useSearchResults } from '../../hooks/queries'
import { healthcareRepository } from './repositories'
import { replaceUrlParams } from '../../utils/urlParams.js'
import { NG_STATES } from '../../lib/ngStates.js'
import { FACILITY_TYPES, FACILITY_PAGE_SIZE, parseFacilityType, noFacilitiesMessage } from './facilityTypes.js'
import { useT, useText } from '../../i18n/LanguageContext.jsx'

// Bare /search opens medicine search, not the storefront (programme doc §7, J16): Discover is for finding care first;
// the Shop stays one tab away (/search?tab=shop).
export const DEFAULT_TAB = 'products'

// The × on an active filter chip: a 24px target (WCAG 2.2 target size) inside the small chip.
const CHIP_REMOVE = { display: 'inline-grid', placeItems: 'center', minWidth: 24, minHeight: 24, margin: '-4px -6px -4px 0', background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: theme.tealDeep, fontSize: 15, lineHeight: 1 }

function Search() {
  const { user } = useAuth()
  const { isMobile } = useBreakpoint()
  const { myUsername, myAvatar, unreadNotifs } = useHeaderIdentity(user)
  const geo = useGeolocation()
  const t = useT()
  const text = useText()
  const userCoords = geo.coords
  const { count: cartCount } = useCart()

  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  // Seed both the input and the executed query from ?q= so a search is
  // linkable and bookmarkable — the marketing landing page's category tiles
  // deep-link here (/search?tab=businesses&q=pharmacy), and a shared URL now
  // reproduces the same result set instead of an empty page. `q` is a text
  // match: healthcareRepository.searchBusinesses already ilike-matches it
  // against name, business_type, city and state.
  const [query, setQuery] = useState(() => searchParams.get('q') || '')
  const [searchQuery, setSearchQuery] = useState(() => searchParams.get('q') || '')
  const [tab, setTab] = useState(() => {
    const t = searchParams.get('tab')
    if (t && ['shop','products','businesses','professionals'].includes(t)) return t
    return DEFAULT_TAB
  })
  // Location, facility type and "accepts booking" are linkable (?state=, ?type=, ?bookable=1) so the home page's task
  // tiles and a shared URL open the same search.
  const [stateFilter, setStateFilter] = useState(() => searchParams.get('state') || '')
  const [facilityType, setFacilityType] = useState(() => parseFacilityType(searchParams.get('type')))
  const [bookableOnly, setBookableOnly] = useState(() => searchParams.get('bookable') === '1')
  const [facilityLimit, setFacilityLimit] = useState(FACILITY_PAGE_SIZE)
  // Facilities tab: a list or the same results on a map (Leaflet, OpenStreetMap tiles; CareFind-Geospatial-Services.md).
  const [facilityView, setFacilityView] = useState('list')
  const [specialtyFilter, setSpecialtyFilter] = useState('')
  const [storyViewer, setStoryViewer] = useState(null)
  const trackRef = useRef(null)
  const toast = useToast()

  // Filter sheet state
  const [filterOpen, setFilterOpen] = useState(false)
  const [saleType, setSaleType] = useState('all')
  const [priceMin, setPriceMin] = useState('')
  const [priceMax, setPriceMax] = useState('')
  const [filterCategory, setFilterCategory] = useState('all')
  const [showRxOnly, setShowRxOnly] = useState(false)
  const [confirmedOnly, setConfirmedOnly] = useState(false)
  const [sort, setSort] = useState('popular')
  // "Request this product" (Part E): offered on the Products tab when a search finds nothing, and after the results.
  const [requestOpen, setRequestOpen] = useState(false)
  // The Shop tab fetches its own catalogue (useSearchResults is disabled for it), so its categories come from Shop.
  const [shopCategories, setShopCategories] = useState(['all'])

  const { data: featuredData } = useFeatured()
  const featured = featuredData?.items || []
  const featuredType = featuredData?.type || 'promo'

  const { data: searchResults, isLoading: loading, isError: searchFailed, isFetching, refetch } = useSearchResults({
    searchQuery, tab, stateFilter, saleType, specialtyFilter, userId: user?.id, userCoords,
    facilityType, bookableOnly, facilityLimit,
  })
  const hasMoreBusinesses = !!searchResults?.hasMoreBusinesses
  const products = searchResults?.products || []
  const businesses = searchResults?.businesses || []
  const professionals = searchResults?.professionals || []
  const proStories = searchResults?.proStories || []
  const proViewed = searchResults?.proViewed || new Set()
  const filterCategories = searchResults?.filterCategories || ['all']

  // Both lists arrive ranked on the server: products by relevance, availability and distance (search_carefind_products),
  // facilities by name match and then distance (search_carefind_businesses, A148). The screen keeps that order, so
  // "Show more" only appends and nothing jumps.
  const nearestFirst = !!userCoords

  // Distance label for a facility row, resolved from the user's geolocation
  // when both coordinates exist. Passed to <FacilityCard> so the card itself
  // stays free of geolocation concerns.
  const facilityDistance = useCallback((b) => {
    return formatDistance(distanceMeters(userCoords, businessCoords(b)))
  }, [userCoords])

  // Booking from a result row: bookable facilities jump to the booking card on
  // their profile; the rest register booking interest once per session so the
  // business is told someone tried to book.
  const handleBook = useCallback((b) => {
    if (b.booking_enabled) {
      navigate(`/business/${b.id}#booking`)
      return
    }
    toast.show(text('ui.search.notAccepting'))
    try {
      const key = `booking_interest_${b.id}`
      if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(key)) return
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(key, '1')
      fetch('/api/booking-interest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ business_id: b.id }),
      }).catch(() => {})
    } catch (e) { /* storage unavailable — interest signal is best-effort */ }
  }, [navigate, toast, text])

  // Recent searches
  const RECENT_KEY = 'carefind_recent_searches'
  const [recentSearches, setRecentSearches] = useState(() => {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') } catch { return [] }
  })
  const [showRecent, setShowRecent] = useState(false)
  const searchInputRef = useRef(null)
  const recentRef = useRef(null)

  const addRecentSearch = useCallback((term) => {
    if (!term.trim()) return
    setRecentSearches(prev => {
      const next = [term.trim(), ...prev.filter(s => s.toLowerCase() !== term.trim().toLowerCase())].slice(0, 8)
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)) } catch {}
      return next
    })
  }, [])

  const removeRecentSearch = useCallback((term) => {
    setRecentSearches(prev => {
      const next = prev.filter(s => s !== term)
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)) } catch {}
      return next
    })
  }, [])

  // Close recent dropdown on outside click
  useEffect(() => {
    if (!showRecent) return
    const handler = (e) => {
      if (recentRef.current && !recentRef.current.contains(e.target) &&
          searchInputRef.current && !searchInputRef.current.contains(e.target)) {
        setShowRecent(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [showRecent])

  // Featured rail scroll is CSS-only (cf-marquee-track) — no JS RAF loop.
  // Keeps the compositor on transform (GPU) and respects prefers-reduced-motion.

  // Mirror the active tab into ?tab= so a tab is linkable and survives a reload.
  // A missing ?tab= means the default tab (DEFAULT_TAB), so only write when the URL
  // genuinely disagrees. Through replaceUrlParams, never setSearchParams — see
  // utils/urlParams.js: on bare /search the router version looped forever
  // (default tab, no ?tab=, "differs" every time, each replace remounted the
  // page) and wiped the typed query on every tab switch.
  useEffect(() => {
    if ((new URLSearchParams(window.location.search).get('tab') || DEFAULT_TAB) === tab) return
    replaceUrlParams((params) => {
      if (tab === DEFAULT_TAB) params.delete('tab')
      else params.set('tab', tab)
    })
  }, [tab])

  useEffect(() => {
    const t = searchParams.get('tab')
    if (t && ['products','businesses','professionals','shop'].includes(t) && t !== tab) setTab(t)
  }, [])

  function runSearch(e) {
    if (e) e.preventDefault()
    setShowRecent(false)
    const q = query.trim()
    if (q) addRecentSearch(q)
    setSearchQuery(q)
    setFacilityLimit(FACILITY_PAGE_SIZE)
    // Keep ?q= and ?state= in the URL so the result set is shareable and survives a reload.
    replaceUrlParams((params) => {
      if (q) params.set('q', q)
      else params.delete('q')
      const place = stateFilter.trim()
      if (place) params.set('state', place)
      else params.delete('state')
    })
  }

  function chooseFacilityType(key) {
    setFacilityType(key)
    setFacilityLimit(FACILITY_PAGE_SIZE)
    replaceUrlParams((params) => {
      if (key) params.set('type', key)
      else params.delete('type')
    })
  }

  function toggleBookableOnly() {
    const next = !bookableOnly
    setBookableOnly(next)
    setFacilityLimit(FACILITY_PAGE_SIZE)
    replaceUrlParams((params) => {
      if (next) params.set('bookable', '1')
      else params.delete('bookable')
    })
  }

  // Which filters this tab applies (components/FilterSheet.jsx): MED Market all of them, medicine search the sale type,
  // Facilities and Professionals none (their own controls are on the page), so no Filters button there. Values set on
  // another tab are kept but neither counted nor shown here.
  const filterScope = tab === 'shop' ? 'shop' : tab === 'products' ? 'products' : null
  const activeFilterCount = filterScope
    ? filterSheetActiveCount(filterScope, { saleType, priceMin, priceMax, category: filterCategory, showRxOnly, confirmedOnly, sort })
    : 0

  const bodyContent = (
    <div style={isMobile ? { fontFamily: theme.fontFamily, maxWidth: 480, margin: '0 auto', padding: '0 16px', paddingBottom: 'calc(100px + env(safe-area-inset-bottom))', background: theme.bg, minHeight: '100vh', overflowX: 'hidden', boxSizing: 'border-box' } : { fontFamily: theme.fontFamily }}>
      <style>{`
        .mm-card { transition: transform 140ms cubic-bezier(0.16,1,0.3,1); }
        .mm-card:active { transform: scale(0.96); }
        .hide-scrollbar::-webkit-scrollbar { display:none; height:0; }
        .hide-scrollbar { scrollbar-width:none; -ms-overflow-style:none; }
        @media (prefers-reduced-motion: reduce) {
          .mm-card { transition: none; }
          .mm-card:active { transform: none; }
        }
        @media (hover: hover) and (pointer: fine) {
          .mm-card:hover { transform: translateY(-1px); }
          .mm-card:active { transform: scale(0.96); }
        }
      `}</style>

      {/* 1 — CareFind Header */}
      {isMobile && (
        <div style={{
          background: theme.heroGradient,
          margin: '0 -16px',
          padding: '14px 16px 14px',
          borderRadius: '0 0 24px 24px',
          color: '#fff',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Link to="/feed" aria-label="CareFind home" style={{ textDecoration: 'none', flexShrink: 0, lineHeight: 0 }}>
              <BrandLogo height={HEADER_LOGO_HEIGHT} />
            </Link>
            <div style={{ flex: 1 }} />
            <Link to="/cart" style={{
              width: 36, height: 36, borderRadius: theme.radius.md,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              background: 'rgba(255,255,255,0.1)', color: '#fff',
              textDecoration: 'none', position: 'relative',
            }}>
              <ShoppingBag size={18} aria-hidden="true" />
              {cartCount > 0 && (
                <span style={{
                  position: 'absolute', top: -4, right: -4,
                  minWidth: 16, height: 16, padding: '0 4px',
                  borderRadius: theme.radius.sm, background: theme.danger,
                  color: '#fff', fontSize: 9, fontWeight: 900,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  boxSizing: 'border-box', border: '1.5px solid rgba(14,111,90,0.7)',
                }}>{cartCount > 99 ? '99+' : cartCount}</span>
              )}
            </Link>
            <Link to={user ? '/profile' : '/login'} style={{ textDecoration: 'none' }}>
              <Avatar name={myUsername} src={myAvatar} size={36} style={{ border: '2px solid rgba(255,255,255,0.28)' }} />
            </Link>
          </div>
        </div>
      )}

      {/* Looking for a particular service (antenatal care, a scan, a test)? That search has prices, checks and Compare. */}
      <p style={{ margin: '12px 0 0', fontSize: 13.5, color: theme.textMid }}>
        {t('ui.search.needService')}{' '}
        <Link to="/care" style={{ color: theme.tealDeep, fontWeight: 800 }}>{t('ui.nav.findService')}</Link>
        {' '}{t('ui.search.andCompare')}
      </p>

      {/* 2 — Tab Navigation (not sticky — flows naturally) */}
      <div style={{ padding: '12px 0 8px' }}>
        <MarketplaceTabs activeTab={tab} onChange={setTab} />
      </div>

      {/* 3 — Search card: query + Search, then location + Filters (one row on desktop — see .cf-search-card) */}
      <div className="cf-search-card-wrap" style={{ padding: '0 0 12px', position: 'relative' }}>
        <form onSubmit={runSearch} role="search" aria-label={text('ui.search.formLabel')} className={'cf-search-card' + (filterScope ? '' : ' cf-search-card--nofilt')}>
          <div className="cf-search-card__q" style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <SearchIcon size={18} color={theme.textMid} aria-hidden="true" style={{ position: 'absolute', left: 12, pointerEvents: 'none' }} />
            <input
              ref={searchInputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => { if (recentSearches.length > 0) setShowRecent(true) }}
              placeholder={text('ui.search.placeholder')}
              aria-label={text('ui.search.queryLabel')}
              aria-expanded={showRecent && recentSearches.length > 0}
              aria-haspopup="listbox"
              style={{
                width: '100%',
                minHeight: 44,
                padding: '11px 12px 11px 38px',
                fontSize: 16,
                border: `1px solid ${theme.border}`,
                borderRadius: 12,
                boxSizing: 'border-box',
                fontFamily: theme.fontFamily,
                background: '#fff',
                // No `outline: 'none'` here: an inline style outranks the
                // stylesheet, so it would suppress the global 2px teal
                // :focus-visible ring (styles/global.css:137) and leave this
                // input with no focus indicator at all. ACCESSIBILITY.md:16.
                WebkitTextSizeAdjust: '100%',
              }}
            />
          </div>

          <div className="cf-search-card__loc" style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <MapPin size={16} color={theme.textMid} aria-hidden="true" style={{ position: 'absolute', left: 12, pointerEvents: 'none' }} />
            <input
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value)}
              placeholder={text('ui.search.placePlaceholder')}
              aria-label={text('ui.search.placeLabel')}
              list="carefind-locations"
              style={{
                width: '100%',
                minHeight: 44,
                padding: '9px 12px 9px 36px',
                fontSize: 14,
                border: `1px solid ${theme.border}`,
                borderRadius: 12,
                boxSizing: 'border-box',
                fontFamily: theme.fontFamily,
                background: '#fff',
              }}
            />
            <datalist id="carefind-locations">
              {NG_STATES.map(s => <option key={s} value={s} />)}
            </datalist>
          </div>

          <button
            type="submit"
            aria-label={text('ui.common.search')}
            className="cf-search-card__go"
            style={{
              minHeight: 44,
              padding: '0 22px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              background: theme.tealGradient,
              color: '#fff',
              border: 'none',
              borderRadius: 12,
              fontWeight: 800,
              fontSize: 14,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              boxSizing: 'border-box',
              WebkitTapHighlightColor: 'transparent',
            }}
          >
            <SearchIcon size={16} aria-hidden="true" />
            {t('ui.common.search')}
          </button>

          {filterScope && (
            <div className="cf-search-card__filt">
              <FilterFAB onClick={() => setFilterOpen(true)} activeCount={activeFilterCount} />
            </div>
          )}
        </form>
        {/* Recent searches dropdown */}
        {showRecent && recentSearches.length > 0 && (
          <div ref={recentRef} role="listbox" aria-label={text('ui.search.recentSearches')} style={{
            position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50,
            background: '#fff', border: `1px solid ${theme.border}`, borderRadius: 12,
            boxShadow: '0 8px 24px rgba(0,0,0,0.12)', marginTop: -8, overflow: 'hidden',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px 6px', borderBottom: `1px solid ${theme.border}` }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: theme.textLight, textTransform: 'uppercase', letterSpacing: 0.5 }}>{t('ui.search.recent')}</span>
              <button onClick={() => {
                setRecentSearches([])
                try { localStorage.removeItem(RECENT_KEY) } catch { /* storage unavailable: nothing to clear */ }
                setShowRecent(false)
              }} style={{ fontSize: 11, color: theme.danger, background: 'none', border: 'none', cursor: 'pointer', fontWeight: 600 }}>{t('ui.common.clearAll')}</button>
            </div>
            {recentSearches.map((term, i) => (
              <div key={i} role="option" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', cursor: 'pointer', borderBottom: i < recentSearches.length - 1 ? `1px solid ${theme.border}` : 'none' }}
                onMouseDown={(e) => { e.preventDefault(); setQuery(term); setShowRecent(false); searchInputRef.current?.blur() }}>
                <SearchIcon size={14} color={theme.textLight} />
                <span style={{ flex: 1, fontSize: 14, color: theme.navy }}>{term}</span>
                <button onClick={(e) => { e.stopPropagation(); removeRecentSearch(term) }} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4, color: theme.textLight }} aria-label={text('ui.search.removeRecent', { term })}>✕</button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Facility type and booking filters — facilities tab only */}
      {tab === 'businesses' && (
        <div role="group" aria-label={text('ui.search.facilityType')} className="hide-scrollbar" style={{ display: 'flex', gap: 8, overflowX: 'auto', padding: '0 0 12px' }}>
          {[{ key: '' }, ...FACILITY_TYPES].map(({ key }) => {
            const active = facilityType === key
            return (
              <button
                key={key || 'all'}
                type="button"
                aria-pressed={active}
                onClick={() => chooseFacilityType(key)}
                style={{
                  flex: '0 0 auto', minHeight: 40, padding: '0 14px', borderRadius: 999, cursor: 'pointer',
                  border: `1px solid ${active ? theme.tealDeep : theme.border}`,
                  background: active ? theme.tealMist : '#fff', color: active ? theme.tealDeep : theme.textMid,
                  fontFamily: 'inherit', fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap',
                }}
              >
                {key ? t(`ui.facility.${key}`) : t('ui.search.allFacilities')}
              </button>
            )
          })}
          <button
            type="button"
            aria-pressed={bookableOnly}
            onClick={toggleBookableOnly}
            style={{
              flex: '0 0 auto', minHeight: 40, padding: '0 14px', borderRadius: 999, cursor: 'pointer',
              border: `1px solid ${bookableOnly ? theme.tealDeep : theme.border}`,
              background: bookableOnly ? theme.tealMist : '#fff', color: bookableOnly ? theme.tealDeep : theme.textMid,
              fontFamily: 'inherit', fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap',
            }}
          >
            {t('ui.search.acceptsBooking')}
          </button>
        </div>
      )}

      {/* Specialty filter — professionals tab only */}
      {tab === 'professionals' && (
        <div style={{ padding: '0 0 12px' }}>
          <input value={specialtyFilter} onChange={(e) => setSpecialtyFilter(e.target.value)} placeholder={text('ui.search.specialtyPlaceholder')} aria-label={text('ui.search.specialtyLabel')}
            style={{ width: '100%', minHeight: 40, padding: '9px 12px', fontSize: 13, border: `1px solid ${theme.border}`, borderRadius: 10, boxSizing: 'border-box', fontFamily: theme.fontFamily, background: '#fff' }} />
        </div>
      )}

      {/* Active filter chips */}
      {activeFilterCount > 0 && (
        <div style={{ padding: '0 0 12px', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: theme.textMid }}>{t('ui.search.active')}</span>
          {saleType !== 'all' && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 10px', borderRadius: 999, background: theme.tealMist, color: theme.tealDeep, fontSize: 11, fontWeight: 700 }}>
              {saleType} <button type="button" aria-label={text('ui.search.removeFilter', { name: saleType })} onClick={() => setSaleType('all')} style={CHIP_REMOVE}>×</button>
            </span>
          )}
          {filterScope === 'shop' && priceMin && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 10px', borderRadius: 999, background: theme.tealMist, color: theme.tealDeep, fontSize: 11, fontWeight: 700 }}>
              {t('ui.search.min', { amount: `₦${priceMin}` })} <button type="button" aria-label={text('ui.search.removeFilter', { name: text('ui.search.minPrice') })} onClick={() => setPriceMin('')} style={CHIP_REMOVE}>×</button>
            </span>
          )}
          {filterScope === 'shop' && priceMax && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 10px', borderRadius: 999, background: theme.tealMist, color: theme.tealDeep, fontSize: 11, fontWeight: 700 }}>
              {t('ui.search.max', { amount: `₦${priceMax}` })} <button type="button" aria-label={text('ui.search.removeFilter', { name: text('ui.search.maxPrice') })} onClick={() => setPriceMax('')} style={CHIP_REMOVE}>×</button>
            </span>
          )}
          {filterScope === 'shop' && showRxOnly && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 10px', borderRadius: 999, background: theme.tealMist, color: theme.tealDeep, fontSize: 11, fontWeight: 700 }}>
              {t('ui.search.rxOnly')} <button type="button" aria-label={text('ui.search.removeFilter', { name: text('ui.search.rxOnly') })} onClick={() => setShowRxOnly(false)} style={CHIP_REMOVE}>×</button>
            </span>
          )}
          {filterScope === 'shop' && confirmedOnly && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 10px', borderRadius: 999, background: theme.tealMist, color: theme.tealDeep, fontSize: 11, fontWeight: 700 }}>
              {t('ui.search.stockConfirmed')} <button type="button" aria-label={text('ui.search.removeFilter', { name: text('ui.search.stockConfirmed') })} onClick={() => setConfirmedOnly(false)} style={CHIP_REMOVE}>×</button>
            </span>
          )}
          <button onClick={() => { setSaleType('all'); setPriceMin(''); setPriceMax(''); setFilterCategory('all'); setShowRxOnly(false); setConfirmedOnly(false); setSort('popular') }}
            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: theme.tealDeep, fontSize: 11, fontWeight: 700, textDecoration: 'underline' }}>
            Clear all
          </button>
        </div>
      )}

      {/* 5 — Featured/Trending Rail (products tab only, static) */}
      {tab === 'products' && !query.trim() && featured.length > 0 && (
        <div style={{ padding: '0 0 16px' }}>
          <p style={{ margin: '0 0 10px 0', fontSize: 15, fontWeight: 800, color: theme.navy }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Sparkles size={16} color={theme.tealDeep} aria-hidden="true" /> {featuredType === 'promo' ? t('ui.search.featured') : t('ui.search.trending')}
            </span>
          </p>
          <div style={{ overflow: 'hidden', width: '100%', maskImage: 'linear-gradient(90deg, transparent 0%, black 4%, black 96%, transparent 100%)', WebkitMaskImage: 'linear-gradient(90deg, transparent 0%, black 4%, black 96%, transparent 100%)' }}>
            <div className="cf-marquee-track" ref={trackRef} aria-hidden="true">
              {[...featured, ...featured].map((p, i) => (
                featuredType === 'promo' ? (
                  <Link key={i} className="mm-card" to={p.link_url || '/search'} style={{ textDecoration: 'none', color: 'inherit', flexShrink: 0, width: 200 }}>
                    <Card style={{ overflow: 'hidden' }}>
                      <div style={{ height: 110, background: p.image_url ? `url(${p.image_url})` : theme.navy, backgroundSize: 'cover', backgroundPosition: 'center', display: 'flex', alignItems: 'flex-start', padding: 8 }}>
                        <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.06em', color: '#fff', background: theme.tealDeep, padding: '3px 10px', borderRadius: 20, textTransform: 'uppercase' }}>{t('ui.search.promo')}</span>
                      </div>
                      <div style={{ padding: '10px 12px 12px' }}>
                        <p style={{ margin: 0, fontSize: 13, fontWeight: 700, color: theme.navy, lineHeight: 1.3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{p.title}</p>
                      </div>
                    </Card>
                  </Link>
                ) : (
                  <Link key={i} className="mm-card" to={`/drug/${encodeURIComponent(p.name)}`} style={{ textDecoration: 'none', color: 'inherit', flexShrink: 0, width: 140 }}>
                    <Card style={{ padding: 12, textAlign: 'center' }}>
                      <div style={{
                        width: 48, height: 48, borderRadius: theme.radius.md, margin: '0 auto 8px',
                        background: theme.tealMist, color: theme.tealDeep,
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                      }}><PillIcon size={22} aria-hidden="true" /></div>
                      <p style={{ margin: '0 0 3px 0', fontSize: 13, fontWeight: 700, color: theme.navy, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</p>
                      {canShowPrice(p)
                        ? <p style={{ margin: '0 0 2px 0', fontSize: 12, fontWeight: 700, color: theme.tealDeep }}>₦{Number(p.price).toLocaleString()}</p>
                        : <p style={{ margin: '0 0 2px 0', fontSize: 11, fontWeight: 700, color: theme.textMid }}>{noPriceLabel(p)}</p>}
                      <p style={{ margin: 0, fontSize: 11, color: theme.textMid, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.businesses?.name || ''}</p>
                    </Card>
                  </Link>
                )
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 6 — Marketplace Content */}
      <div style={{ paddingBottom: 16 }}>
        {/* Why distances are missing or approximate (no distance is ever shown without the user's position). */}
        {tab !== 'professionals' && <LocationNotice location={geo} />}

        {/* A failed search says so: "nothing found" would be a false answer. */}
        {searchFailed && tab !== 'shop' && !loading && (
          <div role="alert" style={{ padding: '28px 16px', textAlign: 'center', background: '#fff', border: `1px solid ${theme.border}`, borderRadius: 14 }}>
            <div style={{ fontSize: 15, fontWeight: 800, color: theme.navy, marginBottom: 4 }}>{t('ui.search.loadError')}</div>
            <div style={{ fontSize: 13, color: theme.textMid, marginBottom: 14 }}>{t('ui.search.loadErrorBody')}</div>
            <button type="button" onClick={() => refetch()} disabled={isFetching} style={{ minHeight: 44, padding: '0 20px', borderRadius: 12, border: 'none', background: theme.tealDeep, color: '#fff', fontWeight: 800, fontSize: 14, cursor: isFetching ? 'wait' : 'pointer', fontFamily: 'inherit' }}>
              {isFetching ? t('ui.common.tryingAgain') : t('ui.common.tryAgain')}
            </button>
          </div>
        )}

        {/* Loading states */}
        {loading && tab !== 'shop' && (
          <ProductGrid rows={[]} loading={true} skeletonType={tab === 'products' ? 'grid' : 'list'} variant={tab === 'products' ? 'products' : 'shop'} />
        )}

        {/* Shop tab — delegates to Shop component */}
        {!loading && tab === 'shop' && (
          <Shop
            segment={saleType}
            query={query}
            embedded
            filters={{ priceMin, priceMax, category: filterCategory, showRxOnly, confirmedOnly, sort }}
            onCategoriesChange={setShopCategories}
            userCoords={userCoords}
          />
        )}

        {/* Products tab — original CareFind healthcare product cards */}
        {!loading && !searchFailed && tab === 'products' && products.length === 0 && (query.trim() || stateFilter) && (
          <>
            <Empty icon={<SearchX size={44} color={theme.gray300} strokeWidth={1.5} />} cause="filtered" message={<><div style={{ fontSize: 14, fontWeight: 700, color: theme.navy, marginBottom: 4 }}>{t('ui.search.noProducts')}</div><div style={{ fontSize: 12, color: theme.textMid }}>{t('ui.search.noProductsHint')}</div></>} />
            <ProductRequestPrompt onRequest={() => setRequestOpen(true)} />
          </>
        )}
        {!loading && tab === 'products' && products.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {products.map((p, idx) => (
              <ProductResultCard
                key={p.id}
                product={p}
                index={idx}
                distance={distanceLabel(p, userCoords)}
                onContact={recordContactLead}
              />
            ))}
            <ProductRequestPrompt compact onRequest={() => setRequestOpen(true)} />
          </div>
        )}
        {requestOpen && <ProductRequestForm show onClose={() => setRequestOpen(false)} searchQuery={searchQuery} user={user} />}

        {/* Businesses tab */}
        {!loading && !searchFailed && tab === 'businesses' && businesses.length === 0 && (
          <Empty icon={<SearchX size={44} color={theme.gray300} strokeWidth={1.5} />} cause="filtered" message={<><div style={{ fontSize: 14, fontWeight: 700, color: theme.navy, marginBottom: 4 }}>{noFacilitiesMessage({ type: facilityType, location: stateFilter.trim(), bookableOnly }, text)}</div><div style={{ fontSize: 12, color: theme.textMid }}>{facilityType || bookableOnly || stateFilter.trim() || searchQuery ? t('ui.search.fewerFilters') : t('ui.search.listingsAppear')}</div></>} />
        )}
        {!loading && tab === 'businesses' && businesses.length > 0 && (
          <div role="group" aria-label={text('ui.search.showAs')} style={{ display: 'flex', gap: 6, margin: '0 0 12px' }}>
            {[['list', text('ui.common.list')], ['map', text('ui.common.map')]].map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={facilityView === value}
                onClick={() => setFacilityView(value)}
                style={{
                  minHeight: 44, padding: '8px 16px', borderRadius: 999, cursor: 'pointer', fontWeight: 700, fontSize: 13, fontFamily: 'inherit',
                  border: `1px solid ${facilityView === value ? theme.tealDeep : theme.border}`,
                  background: facilityView === value ? theme.tealDeep : '#fff',
                  color: facilityView === value ? '#fff' : theme.tealDeep,
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {!loading && tab === 'businesses' && businesses.length > 0 && facilityView === 'map' && (
          <ResultsMap businesses={businesses} center={userCoords} />
        )}
        {!loading && tab === 'businesses' && businesses.length > 0 && facilityView === 'list' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {nearestFirst && (
              <p style={{ margin: 0, fontSize: 12, color: theme.textMid }}>{t('ui.search.closestFirst')}</p>
            )}
            {businesses.map((b) => (
              <FacilityCard
                key={b.id}
                business={b}
                distance={facilityDistance(b)}
                onBook={() => handleBook(b)}
              />
            ))}
            {hasMoreBusinesses && (
              <button
                type="button"
                onClick={() => setFacilityLimit((n) => n + FACILITY_PAGE_SIZE)}
                disabled={isFetching}
                style={{ minHeight: 44, borderRadius: 12, border: `1px solid ${theme.border}`, background: '#fff', color: theme.tealDeep, fontWeight: 800, fontSize: 14, cursor: isFetching ? 'wait' : 'pointer', fontFamily: 'inherit' }}
              >
                {isFetching ? t('ui.common.loadingMore') : t('ui.search.moreFacilities')}
              </button>
            )}
          </div>
        )}

        {/* Professionals tab */}
        {!loading && !searchFailed && tab === 'professionals' && professionals.length === 0 && (
          <Empty icon={<SearchX size={44} color={theme.gray300} strokeWidth={1.5} />} cause="filtered" message={<><div style={{ fontSize: 14, fontWeight: 700, color: theme.navy, marginBottom: 4 }}>{t('ui.search.noProfessionals')}</div><div style={{ fontSize: 12, color: theme.textMid }}>{t('ui.search.noProfessionalsHint')}</div></>} />
        )}
        {!loading && tab === 'professionals' && professionals.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {professionals.map((pr) => (
              <Link key={pr.id} to={`/u/${pr.id}`} style={{ textDecoration: 'none', color: 'inherit', display: 'flex', gap: 12, padding: 16, border: `1px solid ${theme.border}`, borderRadius: 14, background: '#fff', alignItems: 'center' }}>
                <StoryAvatar userId={pr.id} stories={proStories} viewedIds={proViewed} size={48} src={pr.avatar_url} name={pr.full_name || pr.display_name} onClick={async (e) => { e.preventDefault(); const data = await healthcareRepository.getStoriesByUser(pr.id); if (data?.length) setStoryViewer({ stories: data, index: 0, userId: pr.id }) }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ margin: '0 0 2px 0', display: 'flex', alignItems: 'center', gap: 5, fontSize: 15, fontWeight: 800, color: theme.navy }}>{pr.full_name || pr.display_name}<BadgeCheck size={14} color={theme.tealDeep} aria-label={text('ui.common.verified')} /></p>
                  <p style={{ margin: 0, fontSize: 13, color: theme.textMid }}>{pr.verification_label || pr.specialty}{pr.location ? ` · ${pr.location}` : ''}</p>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>

      {isMobile && <BottomNav />}
      <Toast msg={toast.msg} />

      {/* Filter Bottom Sheet */}
      <FilterSheet
        open={filterOpen && !!filterScope}
        scope={filterScope || 'shop'}
        onClose={() => setFilterOpen(false)}
        saleType={saleType}
        onSaleTypeChange={setSaleType}
        priceMin={priceMin}
        onPriceMinChange={setPriceMin}
        priceMax={priceMax}
        onPriceMaxChange={setPriceMax}
        category={filterCategory}
        onCategoryChange={setFilterCategory}
        categories={tab === 'shop' ? shopCategories : filterCategories}
        showRxOnly={showRxOnly}
        onShowRxOnlyChange={setShowRxOnly}
        confirmedOnly={confirmedOnly}
        onConfirmedOnlyChange={tab === 'shop' ? setConfirmedOnly : undefined}
        sort={sort}
        onSortChange={setSort}
        onClear={() => { setSaleType('all'); setPriceMin(''); setPriceMax(''); setFilterCategory('all'); setShowRxOnly(false); setConfirmedOnly(false); setSort('popular') }}
      />
    </div>
  )

  if (isMobile) return bodyContent

  return (
    <AppShell user={user} myUsername={myUsername} myAvatar={myAvatar} unreadNotifs={unreadNotifs}>
      {bodyContent}
    </AppShell>
  )
}

export default Search
