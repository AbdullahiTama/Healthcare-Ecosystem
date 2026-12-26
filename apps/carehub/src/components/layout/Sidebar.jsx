import { useId, useRef, useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useAuth } from '../../providers/AuthProvider'
import { getNavGroups, modulePath, isModuleActive, businessTypeOf } from '../../lib/permissions'
import { businessName } from '../../lib/utils'
import { theme } from '../../styles/theme'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import NotificationBell from './NotificationBell'
import { ModuleSearchButton, ModuleSearchPanel } from './ModuleSearch'
import { Logo, Avatar } from '../ui'
import { X, LogOut, LifeBuoy } from 'lucide-react'

const { tealDeep, tealMist, border, gray600, gray400, navy } = theme

// Collapse behavior (docs/design/NAVIGATION.md):
//  - Laptop/Desktop/Large Desktop: persistent full sidebar (icon + label), unchanged.
//  - Tablet: icon-only rail — labels hidden, tooltips via title attr. CareHub's
//    screens skew toward dense tables (Inventory, Billing, queues), which is
//    exactly the case NAVIGATION.md calls out for a rail over a drawer: the
//    content area needs the reclaimed width more than the labels are needed.
//  - Mobile: off-canvas drawer only, closed by default, opened via TopBar's
//    hamburger (RESPONSIVENESS.md — CareHub does not persist a nav rail at
//    a width with no room to spare).
export default function Sidebar({ brand, role, customRoles = {}, navContext = {}, mobileOpen, onClose }) {
  const navigate = useNavigate()
  const location = useLocation()
  const { auth, logout } = useAuth()
  const { isMobile, isTablet } = useBreakpoint()
  const userName = auth?.staff?.full_name || brand?.owner || 'Owner'
  const bType = businessTypeOf(brand)
  const navGroups = getNavGroups(role, bType, customRoles, navContext)
  const collapsed = isTablet
  // Module search: closed, the sidebar is exactly as before; open, the field and its results sit above the menu.
  const [searching, setSearching] = useState(false)
  const searchButton = useRef(null)
  const searchId = useId()
  const closeSearch = () => { setSearching(false); searchButton.current?.focus() }
  const searchPanel = searching && (
    <ModuleSearchPanel id={searchId} groups={navGroups} onClose={closeSearch} onPick={(id) => { setSearching(false); go(id) }} />
  )

  function go(id) {
    // Report modules deep-link to their hub tab (modulePath); everything else
    // resolves to /dashboard/:id.
    navigate(modulePath(id))
    if (isMobile) onClose?.()
  }

  const content = (
    <div style={{ width: isMobile ? '100%' : collapsed ? '64px' : '210px', flexShrink: 0, background: theme.gray50, borderRight: `1px solid ${border}`, display: 'flex', flexDirection: 'column', overflowY: 'auto', height: '100%', boxSizing: 'border-box' }}>
      {/* Brand header */}
      <div style={{ padding: collapsed ? '16px 8px' : '16px 14px', borderBottom: `1px solid ${border}` }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', justifyContent: collapsed ? 'center' : 'flex-start' }}>
          <Logo size={36} />
          {!collapsed && (
            <div style={{ minWidth: 0 }}>
              <div style={{ color: navy, fontWeight: '800', fontSize: '13px', lineHeight: '1.3' }}>
                CareHub
              </div>
              <div style={{ color: tealDeep, fontSize: '10.5px', marginTop: '2px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {brand?.name || businessName(bType)}
              </div>
            </div>
          )}
          {isMobile && (
            <button onClick={onClose} aria-label="Close menu" style={{ marginLeft: 'auto', background: 'none', border: 'none', color: gray400, cursor: 'pointer', padding: '4px 6px', display: 'flex' }}>
              <X size={18} />
            </button>
          )}
        </div>
      </div>

      {/* Nav items — grouped into workflow sections (docs/design/NAVIGATION.md,
          INFORMATION-ARCHITECTURE.md). Collapsed rail hides labels AND section
          headers, separating groups with a hairline instead. */}
      <nav style={{ flex: 1, padding: collapsed ? '8px 6px' : '8px' }}>
        {!collapsed && (
          <div style={{ marginBottom: '6px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <div style={{ flex: 1, minWidth: 0 }}><NotificationBell brand={brand} /></div>
              <ModuleSearchButton open={searching} controls={searchId} buttonRef={searchButton} onClick={() => (searching ? closeSearch() : setSearching(true))} />
            </div>
            {searchPanel}
          </div>
        )}
        {collapsed && (
          <div style={{ marginBottom: 6 }}>
            <ModuleSearchButton compact open={searching} controls={searchId} buttonRef={searchButton} onClick={() => (searching ? closeSearch() : setSearching(true))} />
            {/* The 64px rail has no room for a field: it opens beside the rail. */}
            {searching && (
              <div style={{ position: 'fixed', top: 12, left: 72, width: 280, maxHeight: 'calc(100vh - 24px)', overflowY: 'auto', zIndex: 120, background: 'white',
                border: `1px solid ${border}`, borderRadius: theme.radius.lg, boxShadow: '0 8px 28px rgba(15,23,42,0.18)', padding: '6px 10px 10px', boxSizing: 'border-box' }}>
                {searchPanel}
              </div>
            )}
          </div>
        )}

        {navGroups.map((group) => (
          <div key={group.id}>
            {collapsed ? (
              group.id !== 'overview' && (
                <div style={{ borderTop: `1px solid ${border}`, margin: '6px 10px 6px', paddingTop: 6 }} />
              )
            ) : (
              <div style={{ padding: '12px 10px 4px', fontSize: '10px', fontWeight: 800, letterSpacing: '0.04em', textTransform: 'uppercase', color: gray400 }}>
                {group.label}
              </div>
            )}

            {group.items.map(([id, Icon, label]) => {
              const active = isModuleActive(id, location.pathname)
              return (
                <button key={id} onClick={() => go(id)} title={collapsed ? label : undefined}
                  style={{
                    width: '100%', display: 'flex', alignItems: 'center', gap: '8px',
                    padding: collapsed ? '10px 0' : '9px 10px', justifyContent: collapsed ? 'center' : 'flex-start',
                    borderRadius: '10px', border: 'none', cursor: 'pointer', fontWeight: '600', fontSize: '12px',
                    marginBottom: '1px', textAlign: 'left', boxSizing: 'border-box',
                    background: active ? tealMist : 'transparent', color: active ? tealDeep : gray600,
                  }}>
                  <Icon size={16} strokeWidth={2} style={{ flexShrink: 0 }} />
                  {!collapsed && label}
                  {!collapsed && id === 'carefind' && (brand?.visible_on_carefind || brand?.visibleOnCareFind) && (
                    <span style={{ marginLeft: 'auto', width: '6px', height: '6px', borderRadius: '50%', background: tealDeep }} />
                  )}
                </button>
              )
            })}
          </div>
        ))}
        {/* Help & Support is open to every signed-in member of the business
            (not a permissioned module): anyone may need to reach CareHub. */}
        {(() => {
          const active = location.pathname.startsWith('/dashboard/support')
          return (
            <div style={collapsed ? { borderTop: `1px solid ${border}`, margin: '6px 4px 0', paddingTop: 6 } : { marginTop: 8 }}>
              <button onClick={() => { navigate('/dashboard/support'); if (isMobile) onClose?.() }} title={collapsed ? 'Help & Support' : undefined}
                aria-current={active ? 'page' : undefined}
                style={{
                  width: '100%', display: 'flex', alignItems: 'center', gap: '8px',
                  padding: collapsed ? '10px 0' : '9px 10px', justifyContent: collapsed ? 'center' : 'flex-start',
                  borderRadius: '10px', border: 'none', cursor: 'pointer', fontWeight: '600', fontSize: '12px',
                  textAlign: 'left', boxSizing: 'border-box',
                  background: active ? tealMist : 'transparent', color: active ? tealDeep : gray600,
                }}>
                <LifeBuoy size={16} strokeWidth={2} style={{ flexShrink: 0 }} />
                {!collapsed && 'Help & Support'}
              </button>
            </div>
          )
        })()}
      </nav>

      {/* Footer — signed-in identity (avatar + name + role) with Sign Out,
          matching the dashboard template. Collapsed rail shows just the avatar
          and a sign-out icon, both with tooltips. */}
      <div style={{ padding: collapsed ? '10px 6px' : '10px 12px', borderTop: `1px solid ${border}` }}>
        {collapsed ? (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
            <Avatar name={userName} size={30} />
            <button onClick={logout} title='Sign Out' aria-label='Sign Out' style={{ display: 'flex', background: 'none', border: 'none', cursor: 'pointer', color: gray400 }}>
              <LogOut size={15} />
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Avatar name={userName} size={34} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: '12.5px', fontWeight: '800', color: navy, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{userName}</div>
              <div style={{ fontSize: '10.5px', color: gray400 }}>{role || 'Owner'}</div>
            </div>
            <button onClick={logout} title='Sign Out' aria-label='Sign Out' style={{ display: 'flex', background: 'none', border: 'none', cursor: 'pointer', color: gray400, flexShrink: 0, padding: 4 }}>
              <LogOut size={15} />
            </button>
          </div>
        )}
      </div>
    </div>
  )

  if (!isMobile) return content

  // Mobile: off-canvas drawer over a backdrop, closed unless mobileOpen.
  if (!mobileOpen) return null
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 200, display: 'flex' }}>
      <button onClick={onClose} aria-label="Close navigation" style={{ position: 'absolute', inset: 0, background: 'rgba(15,23,42,0.5)', border: 'none', cursor: 'pointer', width: '100%' }} />
      <div style={{ position: 'relative', height: '100%', width: '240px', maxWidth: '80vw' }}>
        {content}
      </div>
    </div>
  )
}
