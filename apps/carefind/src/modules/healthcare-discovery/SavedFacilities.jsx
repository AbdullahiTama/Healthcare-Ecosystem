// Saved facilities (/care/saved): the places a patient kept for later, newest first, with a call and the profile.
// Signed-in only (RequireAuth). Loading, error, empty and "not switched on yet" states.
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Bookmark, Phone } from 'lucide-react'
import { useAuth } from '../../providers/AuthContext'
import { theme } from '../../styles/theme'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useHeaderIdentity } from '../../hooks/useHeaderIdentity'
import AppShell from '../../components/layout/AppShell.jsx'
import BottomNav from '../../components/BottomNav.jsx'
import { CardSkeleton, Empty, ErrorState } from '../../components/ui'
import { businessPath } from '../../lib/seo/slugs.js'
import { telLink } from '../utils/marketplace.js'
import { savedFacilitiesRepository } from './repositories/savedFacilitiesRepository.js'

export default function SavedFacilities() {
  const { user } = useAuth()
  const { myUsername, myAvatar, unreadNotifs } = useHeaderIdentity(user)
  const { isMobile } = useBreakpoint()
  const PageRegion = isMobile ? 'main' : 'div'
  const q = useQuery({
    queryKey: ['savedFacilities', user?.id],
    queryFn: () => savedFacilitiesRepository.list(user.id),
    enabled: Boolean(user?.id),
  })
  const rows = q.data?.facilities || []

  const body = (
    <PageRegion style={{ maxWidth: 720, margin: '0 auto', padding: isMobile ? '18px 14px 96px' : '24px 20px 48px', fontFamily: theme.fontFamily }}>
      <h1 style={{ fontSize: isMobile ? 22 : 26, margin: '0 0 4px', color: theme.navy }}>Saved facilities</h1>
      <p style={muted}>Only you can see this list. <Link to="/appointments">Your appointments</Link> and <Link to="/care/referrals">referrals</Link> are on their own pages.</p>
      {q.isLoading && <div aria-busy="true"><CardSkeleton /><CardSkeleton /></div>}
      {q.isError && <ErrorState message="Your saved facilities could not be loaded." onRetry={() => q.refetch()} />}
      {q.data?.unavailable && <p role="note" style={{ ...muted, marginTop: 12 }}>Saving facilities is not switched on yet.</p>}
      {q.data && !q.data.unavailable && rows.length === 0 && (
        <Empty icon={<Bookmark size={40} color={theme.gray300} strokeWidth={1.5} />} cause="none"
          message="Nothing saved yet. Use Save on a facility's page to keep it here." action="Find a service" onAction={() => { window.location.assign('/care') }} />
      )}
      {rows.length > 0 && (
        <ul aria-label="Saved facilities" style={{ listStyle: 'none', padding: 0, margin: '14px 0 0', display: 'grid', gap: 10 }}>
          {rows.map((b) => (
            <li key={b.id} style={{ padding: 14, border: `1px solid ${theme.border}`, borderRadius: 14, background: '#fff' }}>
              <h2 style={{ margin: 0, fontSize: 16 }}><Link to={businessPath(b)} style={{ color: theme.navy, textDecoration: 'none' }}>{b.name}</Link></h2>
              <p style={muted}>{[b.business_type, b.city, b.state].filter(Boolean).join(' · ')}</p>
              {b.phone && telLink(b.phone) && (
                <a href={telLink(b.phone)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, color: theme.tealDeep, fontWeight: 700, textDecoration: 'none' }}>
                  <Phone size={15} aria-hidden="true" /> Call
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </PageRegion>
  )
  if (isMobile) return <>{body}<BottomNav /></>
  return <AppShell user={user} myUsername={myUsername} myAvatar={myAvatar} unreadNotifs={unreadNotifs}>{body}</AppShell>
}

const muted = { margin: '2px 0 0', fontSize: 13, color: '#4B5B55', lineHeight: 1.5 }
