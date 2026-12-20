// For providers (/for-providers): what a CareFind listing shows patients, how a provider states services, availability
// and prices, and what CareFind does and does not check. Every sentence describes what the product does today
// (docs/carefind/HEALTHCARE_DISCOVERY_DATA_MODEL.md); nothing here promises patients, rankings or a "verified" badge.
// The action is the existing claim flow (/claim-business, which asks the visitor to sign in first).
import { Link } from 'react-router-dom'
import { ClipboardCheck, Landmark, ListChecks, Tag } from 'lucide-react'
import { useAuth } from '../../providers/AuthContext'
import { theme } from '../../styles/theme'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useHeaderIdentity } from '../../hooks/useHeaderIdentity'
import AppShell from '../../components/layout/AppShell.jsx'
import BottomNav from '../../components/BottomNav.jsx'

const SECTIONS = [
  {
    icon: ListChecks,
    title: 'Say which services you offer, and confirm they are available',
    body: [
      'Add each service in CareHub, under Settings, Services, and pick it from CareFind\'s list (antenatal care, ultrasound, malaria test and so on). Patients who search for that service then find you.',
      'When you confirm a service is available, patients see "Available: confirmed by the provider" with the date. A confirmation lasts 90 days; after that patients are asked to call to check until you confirm again. Until you confirm, patients are asked to call first.',
    ],
  },
  {
    icon: Tag,
    title: 'Show prices the way you set them',
    body: [
      'A fixed price, a starting price, a range, a price after assessment, or "contact us". You can say what a price does not include. Patients see the date you last changed it.',
      'If you turn off "Show product prices on CareFind" in CareHub Settings, your service prices are hidden too and patients are asked to contact you.',
    ],
  },
  {
    icon: ClipboardCheck,
    title: 'What CareFind checks, and what it does not',
    body: [
      'A listing on its own is not a licence check. Where CareFind has checked something, such as the facility\'s identity or a pharmacy premises licence, your page says exactly what was checked, against what, and when. A check that has run out says so.',
      'CareFind does not inspect premises. Accessibility, insurance and availability are shown as your statements, in your words.',
    ],
  },
  {
    icon: Landmark,
    title: 'Official registry records',
    body: [
      'Facilities from the Federal Health Facility Registry can appear in search as "Official registry record", with no services listed. They are separate from CareFind listings. When a CareFind listing is matched to a registry record, the listing shows the match.',
    ],
  },
]

export default function ForProviders() {
  const { user } = useAuth()
  const { myUsername, myAvatar, unreadNotifs } = useHeaderIdentity(user)
  const { isMobile } = useBreakpoint()
  const PageRegion = isMobile ? 'main' : 'div'

  const body = (
    <PageRegion style={{ maxWidth: 720, margin: '0 auto', padding: isMobile ? '18px 14px 96px' : '28px 20px 48px', fontFamily: theme.fontFamily }}>
      <h1 style={{ fontSize: isMobile ? 24 : 30, margin: '0 0 8px', color: theme.navy }}>For healthcare providers</h1>
      <p style={{ ...text, fontSize: 15, marginBottom: 18 }}>
        Hospitals, clinics, pharmacies, laboratories and diagnostic centres can claim their CareFind listing and keep it
        accurate through CareHub. This page explains what patients see and where it comes from.
      </p>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 26 }}>
        <Link to="/claim-business" style={{ ...cta, background: theme.tealDeep, color: '#fff', borderColor: theme.tealDeep }}>Claim or add your listing</Link>
        <Link to="/care" style={cta}>See how patients search</Link>
      </div>

      {SECTIONS.map(({ icon: Icon, title, body: paragraphs }) => (
        <section key={title} aria-labelledby={`fp-${title}`} style={{ padding: '18px 0', borderTop: `1px solid ${theme.border}` }}>
          <h2 id={`fp-${title}`} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 18, margin: '0 0 8px', color: theme.navy }}>
            <Icon size={20} color={theme.tealDeep} aria-hidden="true" />{title}
          </h2>
          {paragraphs.map((p) => <p key={p} style={text}>{p}</p>)}
        </section>
      ))}

      <p style={{ ...text, borderTop: `1px solid ${theme.border}`, paddingTop: 18 }}>
        Claiming a listing needs a CareFind account, and the claim is reviewed before you can manage the listing.
      </p>
    </PageRegion>
  )

  if (isMobile) return <>{body}<BottomNav /></>
  return <AppShell user={user} myUsername={myUsername} myAvatar={myAvatar} unreadNotifs={unreadNotifs}>{body}</AppShell>
}

const text = { margin: '0 0 10px', fontSize: 14, lineHeight: 1.6, color: '#334155' }
const cta = { display: 'inline-flex', alignItems: 'center', minHeight: 44, padding: '0 16px', borderRadius: 10, border: `1px solid ${theme.border}`, color: theme.navy, fontWeight: 700, fontSize: 14, textDecoration: 'none' }
