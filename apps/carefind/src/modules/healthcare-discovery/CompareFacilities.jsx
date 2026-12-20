// Compare providers (/care/compare?ids=a,b,c[&service=slug]): up to three CareFind listings side by side (prompt 6.2).
// Public: the same public listing data as each facility's page, read through the same repository.
//
// No score, ranking or "best" marker (lib/facilityComparison.js explains why). Missing information says "Not stated".
// Distance is shown only after the patient chooses to share their location, and the position stays in the browser.
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Columns3, MapPin, Phone } from 'lucide-react'
import { useAuth } from '../../providers/AuthContext'
import { theme } from '../../styles/theme'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useHeaderIdentity } from '../../hooks/useHeaderIdentity'
import { useGeolocation } from '../../hooks/useGeolocation'
import AppShell from '../../components/layout/AppShell.jsx'
import BottomNav from '../../components/BottomNav.jsx'
import { Button, CardSkeleton, Empty, ErrorState } from '../../components/ui'
import { businessPath } from '../../lib/seo/slugs.js'
import { telLink } from '../utils/marketplace.js'
import { buildComparison, compareSelection, parseCompareIds, NOT_STATED } from '../../lib/facilityComparison.js'
import { businessProfileRepository } from '../business-profiles-reviews/repositories/businessProfileRepository.js'
import { careSearchRepository } from './repositories/careSearchRepository.js'

const TONE_COLOR = { confirmed: '#0E6F5A', paused: '#9A3412', unknown: '#4B5B55', none: '#4B5B55' }

/** One facility's public facts. A failure loses that column only, never the whole comparison. */
export async function loadFacility(id, repository = businessProfileRepository) {
  try {
    const business = await repository.getBusinessById(id)
    if (!business) return { id, business: null }
    const [services, records] = await Promise.all([
      repository.getBusinessServices(id, { showPrices: business.show_prices !== false }).catch(() => null),
      repository.getFacilityRecords(id).catch(() => null),
    ])
    return { id, business, services, records }
  } catch {
    return { id, error: true }
  }
}

export default function CompareFacilities({ repository = businessProfileRepository, catalogueRepository = careSearchRepository }) {
  const { user } = useAuth()
  const { myUsername, myAvatar, unreadNotifs } = useHeaderIdentity(user)
  const { isMobile } = useBreakpoint()
  const geo = useGeolocation()
  const [params, setParams] = useSearchParams()
  const ids = parseCompareIds(params.get('ids'))
  const serviceSlug = params.get('service') || null
  const PageRegion = isMobile ? 'main' : 'div'

  const q = useQuery({
    queryKey: ['compareFacilities', ids.join(',')],
    queryFn: () => Promise.all(ids.map((id) => loadFacility(id, repository))),
    enabled: ids.length > 0,
  })
  const catalogue = useQuery({ queryKey: ['careCatalogue'], queryFn: () => catalogueRepository.catalogue(), enabled: Boolean(serviceSlug), staleTime: 3600000 })
  const serviceName = (catalogue.data || []).find((s) => s.slug === serviceSlug)?.name || null
  const columns = q.data ? buildComparison(q.data, { serviceSlug, serviceName, coords: geo.coords }) : []
  const loaded = columns.filter((c) => !c.missing)

  const remove = (id) => {
    const next = ids.filter((x) => x !== id)
    if (compareSelection.get().includes(id)) compareSelection.toggle(id)
    setParams(next.length ? { ids: next.join(','), ...(serviceSlug ? { service: serviceSlug } : {}) } : {}, { replace: true })
  }

  const body = (
    <PageRegion style={{ maxWidth: 1000, margin: '0 auto', padding: isMobile ? '18px 14px 96px' : '24px 20px 48px', fontFamily: theme.fontFamily }}>
      <h1 style={{ fontSize: isMobile ? 22 : 26, margin: '0 0 4px', color: theme.navy }}>Compare providers</h1>
      <p style={muted}>
        Side by side, in the provider&apos;s own words or from a record. CareFind does not score or rank providers: the
        information is often incomplete, so check what matters to you by calling before you go.
      </p>

      {ids.length === 0 && (
        <Empty icon={<Columns3 size={40} color={theme.gray300} strokeWidth={1.5} />} cause="none"
          message="Nothing to compare yet. In Find a service, choose Compare on up to three providers."
          action="Find a service" onAction={() => window.location.assign('/care')} />
      )}
      {q.isLoading && <div aria-busy="true" style={{ marginTop: 12 }}><CardSkeleton /><CardSkeleton /></div>}
      {q.isError && <ErrorState message="The comparison could not be loaded." onRetry={() => q.refetch()} />}

      {q.data && (
        <>
          {!geo.coords && loaded.some((c) => c.business && (c.business.latitude != null || c.business.lat != null)) && (
            <p style={{ ...muted, marginTop: 10 }}>
              <Button size="sm" variant="secondary" onClick={geo.request} disabled={geo.asking}>
                <MapPin size={14} aria-hidden="true" /> {geo.asking ? 'Finding you…' : 'Show distance from me'}
              </Button>
              {geo.error && <span role="status" style={{ marginLeft: 8 }}>{geo.error}</span>}
            </p>
          )}
          <div style={{ overflowX: 'auto', marginTop: 14, border: `1px solid ${theme.border}`, borderRadius: 14, background: '#fff' }}
            role="region" aria-label="Comparison table" tabIndex={0}>
            <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 160 + columns.length * 220, fontSize: 13.5 }}>
              <caption style={{ position: 'absolute', left: -9999 }}>Comparison of {columns.length} providers</caption>
              <thead>
                <tr>
                  <td style={{ ...cell, ...rowHead }} />
                  {columns.map((c) => (
                    <th key={c.id} scope="col" style={{ ...cell, textAlign: 'left', verticalAlign: 'top' }}>
                      {c.missing
                        ? <span style={{ color: theme.textMid }}>{c.name}</span>
                        : <Link to={businessPath(c.business)} style={{ color: theme.navy, fontSize: 15, fontWeight: 800, textDecoration: 'none' }}>{c.name}</Link>}
                      <div>
                        <button type="button" onClick={() => remove(c.id)} style={linkBtn} aria-label={`Remove ${c.name} from the comparison`}>Remove</button>
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <Row label="Type and place" columns={columns} render={(c) => c.place} />
                {geo.coords && (
                  <Row label={geo.source === 'manual' && geo.label ? `Distance from ${geo.label}` : 'Distance from you'} columns={columns}
                    render={(c) => c.distance || 'Location not confirmed'} />
                )}
                {serviceSlug && (
                  <Row label={serviceName || 'The service you searched for'} columns={columns} render={(c) => (
                    <>
                      <span style={{ color: TONE_COLOR[c.service.tone] || theme.navy, fontWeight: 700 }}>{c.service.text}</span>
                      {c.service.price && <span style={{ display: 'block', marginTop: 2 }}>{c.service.price}</span>}
                    </>
                  )} />
                )}
                <Row label="Consultation fee (in person)" columns={columns} render={(c) => c.feeInPerson} />
                <Row label="Consultation fee (online)" columns={columns} render={(c) => c.feeOnline} />
                <Row label="Opening hours" columns={columns} render={(c) => c.hours} />
                <Row label="Insurance" columns={columns} render={(c) => <Lines value={c.insurance} />} />
                <Row label="What has been checked" columns={columns} render={(c) => <Lines value={c.checks} />} />
                <Row label="Accessibility" columns={columns} render={(c) => <Lines value={c.accessibility} />} />
                <Row label="Contact" columns={columns} render={(c) => (
                  <span style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    {c.phone && telLink(c.phone)
                      ? <a href={telLink(c.phone)} style={actionLink}><Phone size={14} aria-hidden="true" /> Call</a>
                      : NOT_STATED}
                    {c.bookable && <Link to={businessPath(c.business)} style={actionLink}>Book</Link>}
                  </span>
                )} />
              </tbody>
            </table>
          </div>
          {ids.length < 3 && <p style={{ ...muted, marginTop: 10 }}><Link to={serviceSlug ? `/care?service=${encodeURIComponent(serviceSlug)}` : '/care'}>Add another provider</Link> (up to three).</p>}
        </>
      )}
    </PageRegion>
  )
  if (isMobile) return <>{body}<BottomNav /></>
  return <AppShell user={user} myUsername={myUsername} myAvatar={myAvatar} unreadNotifs={unreadNotifs}>{body}</AppShell>
}

function Row({ label, columns, render }) {
  return (
    <tr>
      <th scope="row" style={{ ...cell, ...rowHead }}>{label}</th>
      {columns.map((c) => <td key={c.id} style={{ ...cell, verticalAlign: 'top' }}>{c.missing ? '' : render(c)}</td>)}
    </tr>
  )
}

function Lines({ value }) {
  if (!Array.isArray(value)) return value
  if (value.length === 1) return value[0]
  return <ul style={{ margin: 0, paddingLeft: 16 }}>{value.map((v) => <li key={v}>{v}</li>)}</ul>
}

const muted = { margin: '4px 0 0', fontSize: 13, color: '#4B5B55', lineHeight: 1.5 }
const cell = { padding: '10px 12px', borderBottom: `1px solid ${theme.border}`, color: theme.navy, lineHeight: 1.45 }
const rowHead = { textAlign: 'left', fontSize: 12, fontWeight: 800, color: theme.tealDeep, textTransform: 'uppercase', letterSpacing: '0.04em', position: 'sticky', left: 0, background: '#F8FBFA', width: 150, minWidth: 130 }
const linkBtn = { background: 'none', border: 'none', padding: '6px 0', minHeight: 32, color: theme.tealDeep, textDecoration: 'underline', cursor: 'pointer', fontSize: 12.5, fontFamily: 'inherit' }
const actionLink = { display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 44, color: theme.tealDeep, fontWeight: 700, textDecoration: 'none' }
