// Emergency help (/emergency). The first thing on the page is a real call to 112, Nigeria's emergency number.
// CareFind does not dispatch ambulances, contact anyone, or track a call: the page says so. It gives no medical advice;
// it helps people reach help and find the nearest place that lists emergency care.
import { Link } from 'react-router-dom'
import { Phone, Hospital, Baby } from 'lucide-react'
import { useAuth } from '../../providers/AuthContext'
import { theme } from '../../styles/theme'
import { useT } from '../../i18n/LanguageContext.jsx'
import LanguagePicker from '../../i18n/LanguagePicker.jsx'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useHeaderIdentity } from '../../hooks/useHeaderIdentity'
import AppShell from '../../components/layout/AppShell.jsx'
import BottomNav from '../../components/BottomNav.jsx'

export default function EmergencyHelp() {
  const { user } = useAuth()
  const { myUsername, myAvatar, unreadNotifs } = useHeaderIdentity(user)
  const { isMobile } = useBreakpoint()
  const PageRegion = isMobile ? 'main' : 'div'
  // Each message is wrapped in the lang it is actually in (an untranslated message stays English).
  const t = useT()

  const body = (
    // AppShell supplies <main> on larger screens; on a phone this page is the main landmark.
    <PageRegion style={{ maxWidth: 640, margin: '0 auto', padding: isMobile ? '18px 14px 96px' : '28px 20px 48px', fontFamily: theme.fontFamily }}>
      <h1 style={{ fontSize: isMobile ? 24 : 28, margin: '0 0 10px', color: '#7F1D1D' }}>{t('emergency.title')}</h1>
      <p style={{ fontSize: 15, lineHeight: 1.5, margin: '0 0 16px', color: theme.navy }}>{t('emergency.lead')}</p>
      <a href="tel:112" style={{ ...big, background: '#B91C1C', color: '#fff' }}>
        <Phone size={22} aria-hidden="true" /> {t('emergency.call')}
      </a>
      <p style={note}>{t('emergency.noDispatch')}</p>

      <h2 style={{ fontSize: 18, margin: '24px 0 10px', color: theme.navy }}>{t('emergency.findHeading')}</h2>
      <div style={{ display: 'grid', gap: 10 }}>
        <Link to="/care?service=emergency-department" style={big}>
          <Hospital size={20} aria-hidden="true" /> {t('emergency.departments')}
        </Link>
        <Link to="/care?service=emergency-obstetric-care" style={big}>
          <Baby size={20} aria-hidden="true" /> {t('emergency.obstetric')}
        </Link>
      </div>
      <p style={note}>{t('emergency.listingNote')}</p>
      <LanguagePicker style={{ marginTop: 20 }} />
    </PageRegion>
  )

  if (isMobile) return <>{body}<BottomNav /></>
  return <AppShell user={user} myUsername={myUsername} myAvatar={myAvatar} unreadNotifs={unreadNotifs}>{body}</AppShell>
}

const big = {
  display: 'flex', alignItems: 'center', gap: 10, minHeight: 56, padding: '12px 18px', borderRadius: 14,
  border: `1px solid ${theme.border}`, background: '#fff', color: theme.navy, fontSize: 16, fontWeight: 800,
  textDecoration: 'none', boxSizing: 'border-box',
}
const note = { fontSize: 13, color: '#4B5B55', lineHeight: 1.5, margin: '10px 0 0' }
