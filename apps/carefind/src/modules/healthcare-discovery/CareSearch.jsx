// Find a service (/care): which facilities offer a service, how sure that is, what it costs and how to get there
// (docs/carefind/HEALTHCARE_ACCESS_IMPLEMENTATION_PROGRESS.md, Phase 4; data: search_care_facilities).
//
// Ranking is the server's: the service listed by the provider, then confirmed and current, then a facility type that
// usually offers it, then distance, insurance, a shown price and verification records. This screen keeps that order
// and says, for every result, who said what and when. It never turns "this type of facility often offers it" into
// "offers it", and an official registry record is shown as exactly that, with no services.
//
// URL: ?service=<catalogue slug>&q=&place=&confirmed=1&bookable=1&access=wheelchair_access&view=map (all linkable).
// A place chosen from Google's suggestions adds at=<lat,lng> (rounded to about 100 m) and area=<its address>: results
// are then ordered by distance from that place, ahead of the device's own position.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { MapPin, Phone, MessageCircle, Stethoscope, Landmark } from 'lucide-react'
import { useAuth } from '../../providers/AuthContext'
import { theme } from '../../styles/theme'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useHeaderIdentity } from '../../hooks/useHeaderIdentity'
import { useGeolocation } from '../../hooks/useGeolocation'
import AppShell from '../../components/layout/AppShell.jsx'
import BottomNav from '../../components/BottomNav.jsx'
import LocationNotice from '../../components/LocationNotice'
import { CardSkeleton, Empty, ErrorState } from '../../components/ui'
import ResultsMap from '../business-discovery/components/ResultsMap.jsx'
import { businessPath } from '../../lib/seo/slugs.js'
import { formatDistance } from '../../lib/geo.js'
import { telLink, whatsappLink } from '../utils/marketplace.js'
import { ACCESS_TEXT, CARE_SERVICES, availabilityLabel, parseServiceSlug, priceLabel, serviceMatchLabel, serviceName } from '../../lib/careLabels.js'
import { careSearchRepository, CARE_PAGE_SIZE } from './repositories/careSearchRepository.js'
import { comparePath, compareSelection, MAX_COMPARE } from '../../lib/facilityComparison.js'
import PlaceField from './components/PlaceField.jsx'

// Ways in for the needs patients most often start from (Phase 9): pregnancy and newborn care, long-term conditions,
// and tests. Each link is a plain service search; nothing here gives clinical advice.
const NEED_GROUPS = [
  { group: 'maternal_newborn', title: 'Pregnancy, birth and newborn care' },
  { group: 'chronic', title: 'Long-term conditions' },
  { group: 'diagnostics', title: 'Tests and scans' },
]

const TONE_COLOR = { confirmed: '#0E6F5A', paused: '#9A3412', unknown: '#4B5B55', none: '#4B5B55' }

const useCompareIds = () => useSyncExternalStore(compareSelection.subscribe, compareSelection.get, compareSelection.get)

// Choose up to three CareFind listings to compare (registry records have no services or prices to compare).
function CompareToggle({ row }) {
  const ids = useCompareIds()
  const chosen = ids.includes(row.id)
  const full = !chosen && ids.length >= MAX_COMPARE
  return (
    <button type="button" aria-pressed={chosen} onClick={() => compareSelection.toggle(row.id)} disabled={full}
      title={full ? `You can compare up to ${MAX_COMPARE} providers` : undefined}
      style={{ ...action, background: chosen ? '#E8F5F1' : action.background, opacity: full ? 0.55 : 1, cursor: full ? 'not-allowed' : 'pointer' }}>
      {chosen ? 'Chosen to compare' : 'Compare'}
    </button>
  )
}

export function CompareBar({ serviceSlug }) {
  const ids = useCompareIds()
  if (!ids.length) return null
  return (
    <div role="region" aria-label="Providers to compare" style={{ position: 'sticky', bottom: 72, zIndex: 5, marginTop: 12, padding: '10px 12px', borderRadius: 14, background: theme.navy, color: '#fff', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={{ flex: 1, fontSize: 13.5 }} aria-live="polite">{ids.length} of {MAX_COMPARE} chosen to compare</span>
      <button type="button" onClick={() => compareSelection.clear()} style={{ background: 'none', border: 'none', color: '#fff', textDecoration: 'underline', minHeight: 44, cursor: 'pointer', fontFamily: 'inherit' }}>Clear</button>
      {ids.length >= 2
        ? <Link to={comparePath(ids, serviceSlug)} style={{ ...action, background: '#fff', color: theme.navy }}>Compare now</Link>
        : <span style={{ fontSize: 12.5 }}>Choose one more</span>}
    </div>
  )
}

export function ResultCard({ row, serviceSlug, serviceText }) {
  const service = serviceSlug ? (row.matched_services || []).find((s) => s.slug === serviceSlug) : null
  const availability = service ? availabilityLabel({ availability_status: service.availability, availability_confirmed_at: service.availability_confirmed_at }) : null
  const matchNote = serviceSlug ? serviceMatchLabel(row, serviceText) : (row.kind === 'registry' ? 'Official registry record: services are not listed.' : null)
  const distance = formatDistance(row.distance_m)
  const place = [row.lga, row.city, row.state].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ')
  const tel = row.phone ? telLink(row.phone) : null
  const wa = row.whatsapp ? whatsappLink(row.whatsapp, `Hello, I found ${row.name} on CareFind${serviceText ? ` and would like to ask about ${serviceText}` : ''}.`) : null
  const title = row.kind === 'business'
    ? <Link to={businessPath(row)} style={{ color: theme.navy, textDecoration: 'none' }}>{row.name}</Link>
    : row.name

  return (
    <li style={card}>
      <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: theme.navy }}>{title}</h3>
      <p style={muted}>
        {[row.facility_type, place].filter(Boolean).join(' · ')}{distance ? ` · ${distance}` : ''}
      </p>
      {row.kind === 'registry' && (
        <p style={{ ...badge, background: '#F1F5F9' }}>
          <Landmark size={13} aria-hidden="true" /> Official registry record
          {row.registry_synced_at ? ` · listed by the Federal Health Facility Registry as of ${new Date(row.registry_synced_at).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}
        </p>
      )}
      {row.kind === 'business' && row.registry_matched && (
        <p style={{ ...badge, background: '#ECFDF5' }}><Landmark size={13} aria-hidden="true" /> Matches an official registry record</p>
      )}
      {service && (
        <div style={{ marginTop: 8 }}>
          <p style={{ margin: 0, fontSize: 13.5, fontWeight: 700, color: TONE_COLOR[availability.tone] }}>{service.name}: {availability.text}</p>
          <p style={{ ...muted, marginTop: 2 }}>{priceLabel(service)}</p>
        </div>
      )}
      {matchNote && <p style={{ ...muted, marginTop: 8 }}>{matchNote}</p>}
      {row.insurance_listed && <p style={{ ...muted, marginTop: 4 }}>Has an insurance listing: see the facility page for which scheme and its source.</p>}
      {row.accessibility_features?.length > 0 && (
        <p style={{ ...muted, marginTop: 4 }}>Accessibility (provider says): {row.accessibility_features.map((f) => ACCESS_TEXT[f] || f).join(', ')}</p>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        {tel && <a href={tel} style={action}><Phone size={15} aria-hidden="true" />Call</a>}
        {wa && <a href={wa} target="_blank" rel="noopener noreferrer" style={action}><MessageCircle size={15} aria-hidden="true" />WhatsApp</a>}
        {row.latitude != null && row.longitude != null && (
          <a href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${row.latitude},${row.longitude}`)}`} target="_blank" rel="noopener noreferrer" style={action}>
            <MapPin size={15} aria-hidden="true" />Directions
          </a>
        )}
        {row.kind === 'business' && <CompareToggle row={row} />}
        {row.kind === 'business' && row.booking_enabled && <Link to={businessPath(row)} style={{ ...action, background: theme.tealDeep, color: '#fff', borderColor: theme.tealDeep }}>Book</Link>}
      </div>
    </li>
  )
}

export default function CareSearch() {
  const { user } = useAuth()
  const { myUsername, myAvatar, unreadNotifs } = useHeaderIdentity(user)
  const { isMobile } = useBreakpoint()
  const PageRegion = isMobile ? 'main' : 'div'
  const geo = useGeolocation()
  const [params, setParams] = useSearchParams()
  const service = parseServiceSlug(params.get('service'))
  const place = params.get('place') || ''
  const q = params.get('q') || ''
  const confirmedOnly = params.get('confirmed') === '1'
  const bookableOnly = params.get('bookable') === '1'
  const wheelchair = params.get('access') === 'wheelchair_access'
  const view = params.get('view') === 'map' ? 'map' : 'list'
  const [placeDraft, setPlaceDraft] = useState(() => params.get('area') || place)
  const [limit, setLimit] = useState(CARE_PAGE_SIZE)
  useEffect(() => { setPlaceDraft(params.get('area') || place) }, [place]) // eslint-disable-line react-hooks/exhaustive-deps

  const setParam = (key, value) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
    setLimit(CARE_PAGE_SIZE)
  }

  const catalogue = useQuery({ queryKey: ['careCatalogue'], queryFn: () => careSearchRepository.catalogue(), staleTime: 3600_000 })
  const services = useMemo(() => {
    const live = catalogue.data
    if (!live) return CARE_SERVICES
    const known = new Set(live.map((s) => s.slug))
    return CARE_SERVICES.filter((s) => known.has(s.slug))
  }, [catalogue.data])
  const serviceText = service ? (serviceName(service, catalogue.data) || service.replace(/-/g, ' ')) : ''

  const chosenAt = parseAt(params.get('at'))
  const area = params.get('area') || ''
  const deviceNear = geo.coords ? { lat: Math.round(geo.coords.lat * 1000) / 1000, lng: Math.round(geo.coords.lng * 1000) / 1000 } : null
  const near = chosenAt || deviceNear
  const searchArgs = { service, q, place, coords: near, confirmedOnly, bookableOnly, accessibility: wheelchair ? ['wheelchair_access'] : [], limit }
  const result = useQuery({
    queryKey: ['careSearch', searchArgs],
    queryFn: () => careSearchRepository.search(searchArgs),
    // Keep the rows on screen while "Show more" loads; any other change shows its own loading state.
    placeholderData: (prev, prevQuery) => {
      const { limit: _prevLimit, ...before } = prevQuery?.queryKey?.[1] || {}
      const { limit: _limit, ...now } = searchArgs
      return prev && JSON.stringify(before) === JSON.stringify(now) ? prev : undefined
    },
    enabled: Boolean(service || q || place),
  })
  const rows = result.data?.rows || []
  const total = result.data?.total || 0
  const asked = Boolean(service || q || place)

  const body = (
    // AppShell supplies <main> on larger screens; on a phone this page is the main landmark.
    <PageRegion style={{ maxWidth: 760, margin: '0 auto', padding: isMobile ? '16px 14px 96px' : '24px 20px 48px', fontFamily: theme.fontFamily }}>
      <h1 style={{ fontSize: isMobile ? 22 : 26, margin: '0 0 4px', color: theme.navy }}>Find a service</h1>
      <p style={{ ...muted, fontSize: 14, marginBottom: 14 }}>
        Who offers it, whether the provider has confirmed it, what it costs, and how to get there. Call before you go:
        availability can change. Referred elsewhere? <Link to="/care/referrals" style={{ color: theme.tealDeep, fontWeight: 700 }}>Keep track of your referrals</Link>.
      </p>

      <p style={{ ...muted, margin: '0 0 12px', padding: 10, borderRadius: 10, background: '#FEF2F2', color: '#7F1D1D' }}>
        In an emergency, call <a href="tel:112" style={{ color: '#7F1D1D', fontWeight: 800 }}>112</a> or go to the nearest emergency department.
        {' '}<Link to="/emergency" style={{ color: '#7F1D1D', fontWeight: 700 }}>Emergency help</Link>
      </p>

      <form role="search" aria-label="Find a service" onSubmit={(e) => {
        e.preventDefault()
        const n = new URLSearchParams(params)
        const text = placeDraft.trim()
        if (text) n.set('place', text); else n.delete('place')
        // Searching typed text drops a previously chosen place's position.
        if (text !== area) { n.delete('at'); n.delete('area') }
        setParams(n, { replace: true })
        setLimit(CARE_PAGE_SIZE)
      }}
        style={{ display: 'grid', gap: 10, marginBottom: 12 }}>
        <label style={label}>
          Service
          <select value={service} onChange={(e) => setParam('service', e.target.value)} style={field}>
            <option value="">Choose a service</option>
            {services.map((s) => <option key={s.slug} value={s.slug}>{s.name}</option>)}
            {service && !services.some((s) => s.slug === service) && <option value={service}>{serviceText}</option>}
          </select>
        </label>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
          <PlaceField value={placeDraft} onChange={setPlaceDraft} coords={deviceNear} style={{ ...field, width: '100%', boxSizing: 'border-box' }}
            onPick={(picked) => {
              const n = new URLSearchParams(params)
              if (picked.state) n.set('place', picked.state); else n.delete('place')
              if (picked.coords) n.set('at', `${picked.coords.lat},${picked.coords.lng}`); else n.delete('at')
              n.set('area', picked.label)
              setPlaceDraft(picked.label)
              setParams(n, { replace: true })
              setLimit(CARE_PAGE_SIZE)
            }} />
          <button type="submit" style={{ ...action, background: theme.tealDeep, color: '#fff', borderColor: theme.tealDeep, minHeight: 46 }}>Search</button>
        </div>
      </form>

      <div role="group" aria-label="Filters" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        <Toggle on={confirmedOnly} onClick={() => setParam('confirmed', confirmedOnly ? '' : '1')}>Confirmed by the provider</Toggle>
        <Toggle on={bookableOnly} onClick={() => setParam('bookable', bookableOnly ? '' : '1')}>Book online</Toggle>
        <Toggle on={wheelchair} onClick={() => setParam('access', wheelchair ? '' : 'wheelchair_access')}>Wheelchair access</Toggle>
        <span style={{ flex: 1 }} />
        <Toggle on={view === 'list'} onClick={() => setParam('view', '')}>List</Toggle>
        <Toggle on={view === 'map'} onClick={() => setParam('view', 'map')}>Map</Toggle>
      </div>

      <LocationNotice location={geo} />

      <div role="status" aria-live="polite" style={{ ...muted, margin: '6px 0 10px' }}>
        {asked && result.data && !result.data.unavailable && !result.isFetching && (total
          ? `${total.toLocaleString('en-NG')} result${total === 1 ? '' : 's'}${serviceText ? ` for ${serviceText}` : ''}${place ? ` in ${place}` : ''}. Best match first${near ? `, then nearest${chosenAt && area ? ` to ${area}` : ''}` : ''}.`
          : '')}
      </div>

      {!asked && (
        <>
          <Empty icon={<Stethoscope size={40} color={theme.gray300} strokeWidth={1.5} />} cause="none"
            message="Choose a service, or type a place, to see who offers it." />
          {NEED_GROUPS.map((g) => (
            <section key={g.group} aria-labelledby={`need-${g.group}`} style={{ marginTop: 16 }}>
              <h2 id={`need-${g.group}`} style={{ fontSize: 15, margin: '0 0 8px', color: theme.navy }}>{g.title}</h2>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {services.filter((sv) => sv.group === g.group).map((sv) => (
                  <li key={sv.slug}><Link to={`/care?service=${sv.slug}`} style={{ ...chip, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>{sv.name}</Link></li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
      {asked && result.isLoading && <div aria-busy="true"><CardSkeleton /><CardSkeleton /><CardSkeleton /></div>}
      {asked && result.isError && <ErrorState message="The search could not be completed. Check your connection and try again." onRetry={() => result.refetch()} />}
      {asked && result.data?.unavailable && (
        <div role="note" style={{ ...card, listStyle: 'none' }}>
          <p style={{ margin: 0, fontWeight: 700, color: theme.navy }}>Service search is not switched on yet.</p>
          <p style={muted}>
            Until providers can state which services they offer, CareFind cannot say who offers {serviceText || 'a service'}.
            You can still <Link to={`/search?tab=businesses${place ? `&state=${encodeURIComponent(place)}` : ''}`}>browse facilities</Link> and call to ask.
          </p>
        </div>
      )}
      {asked && result.data && !result.data.unavailable && rows.length === 0 && (
        <Empty cause={confirmedOnly || bookableOnly || wheelchair ? 'filtered' : 'none'}
          message={`No facilities found${serviceText ? ` for ${serviceText}` : ''}${place ? ` in ${place}` : ''}${confirmedOnly || bookableOnly || wheelchair ? ' with these filters' : ''}.`}
          action={confirmedOnly || bookableOnly || wheelchair ? 'Clear filters' : undefined}
          onAction={() => { const n = new URLSearchParams(params); ['confirmed', 'bookable', 'access'].forEach((k) => n.delete(k)); setParams(n, { replace: true }) }} />
      )}

      {rows.length > 0 && view === 'map' && (
        <div style={{ height: 420, marginBottom: 12 }}>
          <ResultsMap businesses={rows.filter((r) => r.kind === 'business')} isLoading={false} error={null} center={deviceNear || undefined} />
          <p style={muted}>The map shows CareFind listings with a saved location. Registry records and listings without a location are in the list.</p>
        </div>
      )}
      {rows.length > 0 && (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }} aria-label="Results">
          {rows.map((r) => <ResultCard key={`${r.kind}-${r.id}`} row={r} serviceSlug={service} serviceText={serviceText} />)}
        </ul>
      )}
      <CompareBar serviceSlug={service} />
      {rows.length > 0 && rows.length < total && (
        <button type="button" onClick={() => setLimit((n) => Math.min(n + CARE_PAGE_SIZE, 50))} disabled={result.isFetching || limit >= 50}
          style={{ ...action, width: '100%', justifyContent: 'center', marginTop: 12 }}>
          {result.isFetching ? 'Loading…' : limit >= 50 ? 'Narrow the search to see more' : 'Show more'}
        </button>
      )}
    </PageRegion>
  )

  if (isMobile) return <>{body}<BottomNav /></>
  return <AppShell user={user} myUsername={myUsername} myAvatar={myAvatar} unreadNotifs={unreadNotifs}>{body}</AppShell>
}

function Toggle({ on, onClick, children }) {
  return <button type="button" aria-pressed={on} onClick={onClick} style={{ ...chip, ...(on ? chipOn : null) }}>{children}</button>
}

const muted = { margin: '2px 0 0', fontSize: 12.5, color: '#4B5B55', lineHeight: 1.45 }
const card = { padding: 14, border: `1px solid ${theme.border}`, borderRadius: 14, background: '#fff' }
const badge = { display: 'inline-flex', alignItems: 'center', gap: 5, margin: '8px 0 0', padding: '3px 8px', borderRadius: 8, fontSize: 12, fontWeight: 700, color: theme.navy }
// at=<lat,lng> from a chosen place, or null. Only Nigeria-sized values are accepted.
export function parseAt(value) {
  const m = /^(-?\d{1,2}(?:\.\d{1,6})?),(-?\d{1,3}(?:\.\d{1,6})?)$/.exec(String(value || ''))
  if (!m) return null
  const lat = Number(m[1]); const lng = Number(m[2])
  return lat >= 3 && lat <= 15 && lng >= 2 && lng <= 16 ? { lat, lng } : null
}

const action = { display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 14px', borderRadius: 10, border: `1px solid ${theme.border}`, background: '#fff', color: theme.navy, fontWeight: 700, fontSize: 13, textDecoration: 'none', cursor: 'pointer', fontFamily: 'inherit' }
const chip = { minHeight: 44, padding: '6px 14px', borderRadius: 999, border: `1px solid ${theme.border}`, background: '#fff', color: theme.gray600, fontWeight: 700, fontSize: 12.5, cursor: 'pointer', fontFamily: 'inherit' }
const chipOn = { borderColor: theme.tealDeep, background: theme.tealMist, color: theme.tealDeep }
const label = { display: 'grid', gap: 4, fontSize: 13, fontWeight: 700, color: theme.navy }
const field = { minHeight: 46, padding: '0 12px', borderRadius: 10, border: `1px solid ${theme.border}`, fontSize: 15, fontFamily: 'inherit', background: '#fff' }
