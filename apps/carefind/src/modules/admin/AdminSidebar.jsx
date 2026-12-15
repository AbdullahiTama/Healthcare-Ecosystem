// Admin navigation. Desktop: a rail that collapses to icons (with a tooltip on hover and focus). Phone and tablet: a
// drawer opened from the top bar, which traps focus, closes on Escape or the backdrop, and hands focus back to the
// button that opened it.
//
// It renders only the groups and items the caller passes, which AdminPanel builds with visibleNavGroups(): an item the
// admin's role does not grant is never in the list, so it is not hidden by CSS but absent.
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, LogOut, PanelLeftClose, PanelLeftOpen, Search, X } from 'lucide-react'
import BrandLogo from '../../components/BrandLogo.jsx'
import { theme } from '../../styles/theme'
import { SR_ONLY } from './ui'

export const SIDEBAR_WIDTH = 248
export const SIDEBAR_COLLAPSED_WIDTH = 72
const GROUPS_KEY = 'carefind_admin_closed_groups'

function readClosedGroups() {
  try { return new Set(JSON.parse(localStorage.getItem(GROUPS_KEY) || '[]')) } catch { return new Set() }
}

const focusRing = `
.cf-admin-nav a:focus-visible, .cf-admin-nav button:focus-visible { outline: 2px solid ${theme.tealDeep}; outline-offset: 2px; }
.cf-admin-nav a:hover { background: ${theme.hairline}; }
.cf-admin-nav a[aria-current="page"]:hover { background: ${theme.tealDeep}; }
@media (prefers-reduced-motion: reduce) { .cf-admin-nav, .cf-admin-nav * { transition: none !important; } }`

function NavLink({ item, active, collapsed, badge, onSelect }) {
  // The tooltip is fixed-positioned from the link's rectangle: the rail scrolls and clips its overflow.
  const [tip, setTip] = useState(null)
  const showTip = (e) => { if (collapsed) { const r = e.currentTarget.getBoundingClientRect(); setTip({ top: r.top + r.height / 2, left: r.right + 8 }) } }
  const hideTip = () => setTip(null)
  const Icon = item.icon
  const label = badge ? `${item.label}, ${badge} need attention` : item.label
  return (
    <li style={{ position: 'relative', listStyle: 'none' }}>
      <a
        href={`/admin-panel?section=${item.key}`}
        aria-current={active ? 'page' : undefined}
        aria-label={collapsed ? label : undefined}
        onClick={(e) => {
          // A modified click (new tab or window) keeps the browser's behaviour; a plain click navigates in place.
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
          e.preventDefault()
          onSelect(item.key)
        }}
        onMouseEnter={showTip}
        onMouseLeave={hideTip}
        onFocus={showTip}
        onBlur={hideTip}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          minHeight: 44,
          padding: collapsed ? 0 : '0 12px',
          justifyContent: collapsed ? 'center' : 'flex-start',
          borderRadius: 10,
          textDecoration: 'none',
          fontSize: 13.5,
          fontWeight: active ? 700 : 600,
          background: active ? theme.tealDeep : 'transparent',
          color: active ? 'white' : theme.textMid,
          transition: 'background 140ms ease-out',
        }}
      >
        <Icon size={18} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0 }} />
        {!collapsed && <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.label}</span>}
        {!collapsed && badge > 0 && (
          <span aria-hidden="true" style={{ minWidth: 22, height: 20, padding: '0 6px', borderRadius: 10, background: active ? 'white' : theme.danger, color: active ? theme.tealDeep : 'white', fontSize: 11, fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
            {badge > 99 ? '99+' : badge}
          </span>
        )}
        {!collapsed && badge > 0 && <span style={SR_ONLY}>, {badge} need attention</span>}
        {collapsed && badge > 0 && <span aria-hidden="true" style={{ position: 'absolute', top: 6, right: 12, width: 9, height: 9, borderRadius: '50%', background: theme.danger, border: '2px solid white' }} />}
      </a>
      {collapsed && tip && (
        <span role="tooltip" style={{ position: 'fixed', left: tip.left, top: tip.top, transform: 'translateY(-50%)', zIndex: 50, whiteSpace: 'nowrap', padding: '6px 10px', borderRadius: 8, background: theme.navy, color: 'white', fontSize: 12, fontWeight: 600, boxShadow: theme.elevation?.[2], pointerEvents: 'none' }}>
          {label}
        </span>
      )}
    </li>
  )
}

function SidebarBody({ groups, activeKey, collapsed, badges, onSelect, onToggleCollapse, onOpenPalette, admin, onSignOut, onClose, mobile }) {
  const [closedGroups, setClosedGroups] = useState(readClosedGroups)
  const toggleGroup = (id) => setClosedGroups((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    try { localStorage.setItem(GROUPS_KEY, JSON.stringify([...next])) } catch { /* preference only */ }
    return next
  })
  const iconButton = { width: 44, height: 44, borderRadius: 10, border: `1px solid ${theme.border}`, background: theme.cardBg, color: theme.textMid, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0 }

  return (
    <div className="cf-admin-nav" style={{ display: 'flex', flexDirection: 'column', height: '100%', width: collapsed ? SIDEBAR_COLLAPSED_WIDTH : SIDEBAR_WIDTH, maxWidth: mobile ? '86vw' : undefined, background: theme.cardBg, borderRight: `1px solid ${theme.border}`, boxSizing: 'border-box', transition: 'width 200ms cubic-bezier(0.16,1,0.3,1)' }}>
      <style>{focusRing}</style>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: collapsed ? 'center' : 'space-between', gap: 8, padding: collapsed ? '14px 8px' : '14px 14px', borderBottom: `1px solid ${theme.border}`, flexDirection: collapsed ? 'column' : 'row' }}>
        <BrandLogo variant={collapsed ? 'mark' : 'full'} height={collapsed ? 28 : 32} surface="plain" />
        {mobile ? (
          <button type="button" onClick={onClose} aria-label="Close navigation" style={iconButton}><X size={18} aria-hidden="true" /></button>
        ) : (
          <button type="button" onClick={onToggleCollapse} aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'} aria-expanded={!collapsed} style={iconButton}>
            {collapsed ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
          </button>
        )}
      </div>

      <div style={{ padding: collapsed ? '10px 14px' : '10px 12px' }}>
        <button type="button" onClick={onOpenPalette} aria-label="Search sections (Ctrl+K)" style={{ ...iconButton, width: '100%', gap: 8, justifyContent: collapsed ? 'center' : 'flex-start', padding: collapsed ? 0 : '0 12px', fontSize: 13, fontWeight: 600, color: theme.textLight }}>
          <Search size={16} aria-hidden="true" />
          {!collapsed && <span style={{ flex: 1, textAlign: 'left' }}>Search</span>}
          {!collapsed && <kbd style={{ fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 4, background: theme.hairline, color: theme.textLight, fontFamily: 'inherit' }}>Ctrl K</kbd>}
        </button>
      </div>

      <nav aria-label="Admin sections" style={{ flex: 1, overflowY: 'auto', overflowX: 'visible', padding: collapsed ? '4px 14px 12px' : '4px 12px 12px' }}>
        {groups.map((group, index) => {
          const open = collapsed || !closedGroups.has(group.id)
          const listId = `cf-admin-group-${group.id}`
          const groupBadge = group.items.reduce((sum, item) => sum + (badges?.[item.key] || 0), 0)
          return (
            <div key={group.id} style={{ marginTop: index === 0 ? 0 : 6 }}>
              {collapsed ? (
                index > 0 && <div role="separator" style={{ height: 1, background: theme.border, margin: '8px 4px' }} />
              ) : (
                <button type="button" onClick={() => toggleGroup(group.id)} aria-expanded={open} aria-controls={listId} style={{ width: '100%', minHeight: 44, display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px 0 12px', border: 'none', background: 'none', cursor: 'pointer', color: theme.textLight, fontSize: 11, fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', borderRadius: 8 }}>
                  <span style={{ flex: 1, textAlign: 'left' }}>{group.label}</span>
                  {!open && groupBadge > 0 && <span style={{ color: theme.danger, fontSize: 11 }}>{groupBadge > 99 ? '99+' : groupBadge}<span style={SR_ONLY}> need attention</span></span>}
                  <ChevronDown size={14} aria-hidden="true" style={{ transform: open ? 'none' : 'rotate(-90deg)', transition: 'transform 140ms' }} />
                </button>
              )}
              {open && (
                <ul id={listId} style={{ margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {group.items.map((item) => (
                    <NavLink key={item.key} item={item} active={activeKey === item.key} collapsed={collapsed} badge={badges?.[item.key] || 0} onSelect={onSelect} />
                  ))}
                </ul>
              )}
            </div>
          )
        })}
      </nav>

      <div style={{ borderTop: `1px solid ${theme.border}`, padding: collapsed ? '10px 14px' : '10px 12px', display: 'flex', alignItems: 'center', gap: 10, flexDirection: collapsed ? 'column' : 'row' }}>
        {!collapsed && (
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: theme.textDark, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{admin?.full_name || admin?.email || 'Admin'}</div>
            <div style={{ fontSize: 11.5, color: theme.textLight, textTransform: 'capitalize' }}>{(admin?.role || 'admin').replace(/_/g, ' ')}</div>
          </div>
        )}
        <button type="button" onClick={onSignOut} aria-label="Sign out" style={iconButton}><LogOut size={16} aria-hidden="true" /></button>
      </div>
    </div>
  )
}

export default function AdminSidebar({ mobile, open, onClose, returnFocusRef, ...props }) {
  const drawerRef = useRef(null)

  // Drawer: focus the current section on open, keep Tab inside, close on Escape, and return focus on close.
  useEffect(() => {
    if (!mobile || !open) return undefined
    const node = drawerRef.current
    const returnTo = returnFocusRef?.current
    const focusables = () => [...node.querySelectorAll('a[href], button:not([disabled])')]
    ;(node.querySelector('a[aria-current="page"]') || focusables()[0])?.focus()
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return }
      if (e.key !== 'Tab') return
      const list = focusables()
      if (!list.length) return
      const first = list[0]
      const last = list[list.length - 1]
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    const { overflow } = document.body.style
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = overflow
      returnTo?.focus?.()
    }
  }, [mobile, open, onClose, returnFocusRef])

  if (mobile) {
    if (!open) return null
    return (
      <div style={{ position: 'fixed', inset: 0, zIndex: 300 }}>
        <div onClick={onClose} aria-hidden="true" style={{ position: 'absolute', inset: 0, background: theme.overlay }} />
        <div ref={drawerRef} role="dialog" aria-modal="true" aria-label="Navigation" style={{ position: 'absolute', top: 0, left: 0, bottom: 0 }}>
          <SidebarBody {...props} collapsed={false} mobile onClose={onClose} onSelect={(key) => { props.onSelect(key); onClose() }} />
        </div>
      </div>
    )
  }

  return <SidebarBody {...props} mobile={false} />
}
