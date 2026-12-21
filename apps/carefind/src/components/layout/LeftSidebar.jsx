import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Newspaper, Wallet, Bookmark, Bell, Plus, HeartPulse, MapPin, ClipboardList } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Avatar } from '../ui'
import { CREATE_PATH, logCreateTap } from '../../modules/social-feed/createSelector.js'
import { PRIMARY_DESTINATIONS, careActive } from '../navigation/primaryDestinations.js'
import LanguagePicker from '../../i18n/LanguagePicker.jsx'
import { useT, useText } from '../../i18n/LanguageContext.jsx'

// The same five destinations as the phone's bottom bar (programme doc §7), with the same rule for which is current.
// Account is the profile link at the foot of the sidebar; Health news sits under Community.
const NAV_PRIMARY = PRIMARY_DESTINATIONS.filter((d) => d.key !== 'account').map((d) => ({ ...d, labelKey: `ui.nav.${d.key}` }))
// The care pages: finding a service (and comparing providers from its results), saved places and referrals.
const NAV_CARE = [
  { to: '/care', labelKey: 'ui.nav.findService', Icon: HeartPulse },
  { to: '/care/saved', labelKey: 'ui.nav.savedPlaces', Icon: MapPin },
  { to: '/care/referrals', labelKey: 'ui.nav.referrals', Icon: ClipboardList },
]
const NAV_COMMUNITY = [
  { to: '/news', labelKey: 'ui.nav.healthNews', Icon: Newspaper },
]

const NAV_PERSONAL = [
  { to: '/wallet', labelKey: 'ui.nav.wallet', Icon: Wallet },
  { to: '/saved', labelKey: 'ui.nav.saved', Icon: Bookmark },
  { to: '/notifications', labelKey: 'ui.nav.notifications', Icon: Bell },
]

function NavRow({ item, active, collapsed, badge }) {
  const t = useT()
  const cls = [
    'cf-nav-row',
    active ? 'cf-nav-row--active' : '',
  ].filter(Boolean).join(' ')

  return (
    <Link
      to={item.to}
      className={cls}
      style={{
        display: 'flex', alignItems: 'center', gap: 12,
        padding: collapsed ? '12px 0' : '10px 14px',
        justifyContent: collapsed ? 'center' : 'flex-start',
        borderRadius: theme.radius.md,
        textDecoration: 'none',
        color: active ? theme.tealDeep : theme.gray600,
        background: active ? theme.tealMist : 'transparent',
        fontWeight: active ? 800 : 600,
        fontSize: 14,
        position: 'relative',
        minHeight: 44,
        boxSizing: 'border-box',
      }}
    >
      <item.Icon size={21} strokeWidth={active ? 2.4 : 2} color={active ? theme.tealDeep : theme.gray500} style={{ flexShrink: 0 }} aria-hidden="true" />
      {!collapsed && t(item.labelKey)}
      {badge > 0 && (
        <span className="cf-notif-badge" style={{
          position: collapsed ? 'absolute' : 'static', top: collapsed ? 4 : undefined, right: collapsed ? 4 : undefined,
          marginLeft: collapsed ? 0 : 'auto',
          minWidth: 18, height: 18, padding: '0 5px', borderRadius: 9,
          background: theme.danger, color: '#fff', fontSize: 10, fontWeight: 900,
          display: 'flex', alignItems: 'center', justifyContent: 'center', boxSizing: 'border-box',
        }}>{badge > 99 ? '99+' : badge}</span>
      )}
      {collapsed && <span className="cf-collapsed-tooltip">{t(item.labelKey)}</span>}
    </Link>
  )
}

function NavSectionLabel({ children }) {
  return <div className="cf-nav-section-label">{children}</div>
}

export default function LeftSidebar({ user, myUsername, myAvatar, unreadNotifs, onCompose, collapsed = false }) {
  const location = useLocation()
  const navigate = useNavigate()
  const t = useT()
  const text = useText()

  function handleCompose() {
    if (onCompose) {
      logCreateTap({ source: 'left-sidebar', route: 'in-place', path: location.pathname })
      onCompose()
      return
    }
    logCreateTap({ source: 'left-sidebar', route: 'navigate', path: location.pathname })
    navigate(CREATE_PATH)
  }

  return (
    <nav
      aria-label="Primary"
      className="cf-left-sidebar"
      style={{
        width: collapsed ? 72 : 240,
        flexShrink: 0,
        position: 'sticky',
        top: 64,
        height: 'calc(100vh - 64px)',
        overflowY: 'auto',
        display: 'flex',
        flexDirection: 'column',
        padding: collapsed ? '16px 8px' : '20px 12px',
        background: theme.cardBg,
        boxSizing: 'border-box',
        gap: 2,
      }}
    >
      {user && (
        <button
          onClick={handleCompose}
          className="cf-create-btn"
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
            minHeight: 44, marginBottom: 12, padding: collapsed ? 0 : '11px 20px',
            border: 'none', color: '#fff', fontWeight: 800, fontSize: 14, cursor: 'pointer',
          }}
          aria-label={text('ui.nav.createPost')}
        >
          <Plus size={19} strokeWidth={2.6} aria-hidden="true" />{!collapsed && t('ui.nav.create')}
        </button>
      )}

      {!collapsed && <NavSectionLabel>{t('ui.nav.navigate')}</NavSectionLabel>}
      {NAV_PRIMARY.map((item) => (
        <NavRow
          key={item.to}
          item={item}
          collapsed={collapsed}
          active={item.key === 'community' ? item.match(location.pathname) && !location.pathname.startsWith('/news') : item.match(location.pathname)}
          badge={0}
        />
      ))}
      {NAV_COMMUNITY.map((item) => (
        <NavRow key={item.to} item={item} collapsed={collapsed} active={location.pathname.startsWith(item.to)} badge={0} />
      ))}

      {!collapsed && <div style={{ height: 8 }} />}
      {!collapsed && <NavSectionLabel>{t('ui.nav.care')}</NavSectionLabel>}
      {NAV_CARE.map((item) => (
        <NavRow key={item.to} item={item} collapsed={collapsed} active={careActive(item.to, location.pathname)} badge={0} />
      ))}

      {!collapsed && <div style={{ height: 8 }} />}
      {!collapsed && <NavSectionLabel>{t('ui.nav.personal')}</NavSectionLabel>}
      {NAV_PERSONAL.map((item) => (
        <NavRow
          key={item.to}
          item={item}
          collapsed={collapsed}
          active={location.pathname.startsWith(item.to)}
          badge={item.to === '/notifications' ? unreadNotifs : 0}
        />
      ))}

      {/* The same choice as on Emergency help (one LanguageProvider); too narrow to show when the sidebar is collapsed. */}
      {!collapsed && <LanguagePicker compact style={{ margin: '16px 14px 0' }} />}

      <div style={{ marginTop: 'auto', paddingTop: 12, borderTop: `1px solid ${theme.hairline}` }}>
        <Link
          to={user ? '/profile' : '/login'}
          className="cf-profile-link"
          style={{
            display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none',
            padding: collapsed ? '10px 0' : '10px 12px',
            justifyContent: collapsed ? 'center' : 'flex-start',
          }}
        >
          <Avatar name={myUsername} src={myAvatar} size={34} />
          {!collapsed && (
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: theme.navy, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {user ? (myUsername || t('ui.nav.myProfile')) : t('ui.nav.logIn')}
              </span>
              {user && (
                <span style={{ fontSize: 11, fontWeight: 500, color: theme.gray500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  View profile
                </span>
              )}
            </div>
          )}
          {collapsed && <span className="cf-collapsed-tooltip">{user ? (myUsername || t('ui.nav.myProfile')) : t('ui.nav.logIn')}</span>}
        </Link>
      </div>
    </nav>
  )
}
