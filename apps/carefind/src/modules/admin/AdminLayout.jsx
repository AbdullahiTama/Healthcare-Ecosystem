// The admin console frame, composed on the design system's DashboardShell (skip link, <main> landmark, scroll
// containment). Desktop (>= 1024px): a persistent sidebar that can collapse to icons. Below that: a drawer opened from
// the top bar. Content is allowed to 1440px so tables have room on a wide monitor.
import { useCallback, useEffect, useRef, useState } from 'react'
import { DashboardShell } from '../../components/ui'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import AdminSidebar, { SIDEBAR_COLLAPSED_WIDTH, SIDEBAR_WIDTH } from './AdminSidebar.jsx'
import AdminTopBar from './AdminTopBar.jsx'

const COLLAPSE_KEY = 'carefind_sidebar_collapsed'

export default function AdminLayout({ children, groups, activeKey, groupLabel, sectionLabel, onSelect, admin, onSignOut, onOpenPalette, attention, badges }) {
  const { isMobileOrTablet: compact } = useBreakpoint()
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(COLLAPSE_KEY) === 'true' } catch { return false }
  })
  const [drawerOpen, setDrawerOpen] = useState(false)
  const menuButtonRef = useRef(null)

  useEffect(() => {
    try { localStorage.setItem(COLLAPSE_KEY, String(collapsed)) } catch { /* preference only */ }
  }, [collapsed])
  useEffect(() => { if (!compact) setDrawerOpen(false) }, [compact])
  const closeDrawer = useCallback(() => setDrawerOpen(false), [])

  const sidebarProps = { groups, activeKey, badges, onSelect, admin, onSignOut, onOpenPalette }

  // Below 1024px there is no rail: the drawer is fixed-position, so it is rendered beside the shell rather than in its
  // nav slot (the shell would otherwise reserve rail width for it on tablets).
  return (
    <>
      {/* The section area takes focus after navigation so screen readers land on it; it is not a control, so no ring. */}
      <style>{'#ds-main-content:focus { outline: none; }'}</style>
      <DashboardShell
        collapsed={collapsed}
        navWidth={SIDEBAR_WIDTH}
        navCollapsedWidth={SIDEBAR_COLLAPSED_WIDTH}
        contentMaxWidth={1440}
        nav={compact ? null : <AdminSidebar {...sidebarProps} mobile={false} collapsed={collapsed} onToggleCollapse={() => setCollapsed((v) => !v)} />}
        topbar={
          <AdminTopBar
            ref={menuButtonRef}
            mobile={compact}
            groupLabel={groupLabel}
            sectionLabel={sectionLabel}
            onOpenMenu={() => setDrawerOpen(true)}
            admin={admin}
            onSignOut={onSignOut}
            attention={{ ...attention, onOpenSection: onSelect }}
          />
        }
      >
        {children}
      </DashboardShell>
      {compact && <AdminSidebar {...sidebarProps} mobile open={drawerOpen} onClose={closeDrawer} returnFocusRef={menuButtonRef} />}
    </>
  )
}
