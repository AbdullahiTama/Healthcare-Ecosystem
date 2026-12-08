// The admin top bar: where you are (group › section), what needs attention (the bell), who you are, and sign out.
// On phones and tablets it also holds the button that opens the navigation drawer.
import { forwardRef, useEffect, useId, useRef, useState } from 'react'
import { AlertTriangle, Bell, LogOut, Menu } from 'lucide-react'
import { theme } from '../../styles/theme'

const iconButton = {
  position: 'relative', width: 44, height: 44, borderRadius: 10, border: `1px solid ${theme.border}`, background: theme.cardBg,
  color: theme.textMid, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0,
}

function AttentionBell({ items, unavailable, loading, error, onRetry, onOpenSection }) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef(null)
  const panelRef = useRef(null)
  const panelId = useId()
  const total = items.reduce((sum, item) => sum + item.count, 0)
  const incomplete = Boolean(error) || unavailable.length > 0

  useEffect(() => {
    if (!open) return undefined
    panelRef.current?.querySelector('a, button')?.focus()
    const onKey = (e) => { if (e.key === 'Escape') { setOpen(false); buttonRef.current?.focus() } }
    const onDown = (e) => {
      if (!panelRef.current?.contains(e.target) && !buttonRef.current?.contains(e.target)) setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown) }
  }, [open])

  const label = loading ? 'Attention: loading'
    : `Attention: ${total} item${total === 1 ? '' : 's'}${incomplete ? ', some counts unavailable' : ''}`

  return (
    <div style={{ position: 'relative' }}>
      <button ref={buttonRef} type="button" aria-label={label} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((v) => !v)} style={iconButton}>
        <Bell size={18} aria-hidden="true" />
        {total > 0 && (
          <span aria-hidden="true" style={{ position: 'absolute', top: 4, right: 4, minWidth: 18, height: 18, padding: '0 4px', borderRadius: 9, background: theme.danger, color: 'white', fontSize: 10, fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
            {total > 99 ? '99+' : total}
          </span>
        )}
        {total === 0 && incomplete && <span aria-hidden="true" style={{ position: 'absolute', top: 6, right: 6, width: 8, height: 8, borderRadius: '50%', background: theme.warning }} />}
      </button>
      {open && (
        <div ref={panelRef} id={panelId} role="region" aria-label="Needs attention" style={{ position: 'absolute', right: 0, top: 52, zIndex: 200, width: 320, maxWidth: 'calc(100vw - 24px)', background: theme.cardBg, border: `1px solid ${theme.border}`, borderRadius: 12, boxShadow: theme.elevation?.[3], padding: 8 }}>
          <div style={{ padding: '8px 10px', fontSize: 12, fontWeight: 800, color: theme.textLight, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Needs attention</div>
          {loading && <div style={{ padding: '10px', fontSize: 13, color: theme.textLight }}>Loading…</div>}
          {!loading && error && (
            <div style={{ padding: 10, fontSize: 13, color: theme.textMid }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8 }}><AlertTriangle size={14} aria-hidden="true" color={theme.warning} /> The counts could not be loaded.</div>
              <button type="button" onClick={onRetry} style={{ minHeight: 44, padding: '0 14px', borderRadius: 8, border: `1px solid ${theme.border}`, background: theme.cardBg, cursor: 'pointer', fontWeight: 700 }}>Retry</button>
            </div>
          )}
          {!loading && !error && items.length === 0 && (
            <div style={{ padding: 10, fontSize: 13, color: theme.textMid }}>{unavailable.length ? 'Nothing else is waiting, but some counts could not be read.' : 'Nothing is waiting for you.'}</div>
          )}
          {!loading && items.length > 0 && (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {items.map((item) => (
                <li key={item.key}>
                  <a
                    href={`/admin-panel?section=${item.section}`}
                    onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); setOpen(false); onOpenSection(item.section) }}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, padding: '0 10px', borderRadius: 8, textDecoration: 'none', color: theme.textDark, fontSize: 13.5, fontWeight: 600 }}
                  >
                    <span style={{ flex: 1 }}>{item.label}</span>
                    <span style={{ fontWeight: 800, color: item.tone === 'danger' ? theme.danger : theme.warning }}>{item.count}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
          {!loading && !error && unavailable.length > 0 && items.length > 0 && (
            <div style={{ padding: '6px 10px', fontSize: 12, color: theme.textLight }}>Some counts could not be read.</div>
          )}
        </div>
      )}
    </div>
  )
}

const AdminTopBar = forwardRef(function AdminTopBar({ mobile, groupLabel, sectionLabel, onOpenMenu, admin, onSignOut, attention }, menuButtonRef) {
  return (
    <header style={{ height: 60, display: 'flex', alignItems: 'center', gap: 12, padding: mobile ? '0 12px' : '0 24px', background: theme.cardBg, borderBottom: `1px solid ${theme.border}`, boxSizing: 'border-box' }}>
      {mobile && (
        <button ref={menuButtonRef} type="button" onClick={onOpenMenu} aria-label="Open navigation" style={iconButton}>
          <Menu size={20} aria-hidden="true" />
        </button>
      )}
      <nav aria-label="Breadcrumb" style={{ flex: 1, minWidth: 0 }}>
        <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, minWidth: 0 }}>
          {groupLabel && !mobile && <li style={{ color: theme.textLight, whiteSpace: 'nowrap' }}>{groupLabel}<span aria-hidden="true" style={{ margin: '0 0 0 6px' }}>›</span></li>}
          <li aria-current="page" style={{ fontWeight: 700, color: theme.textDark, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sectionLabel}</li>
        </ol>
      </nav>
      <AttentionBell {...attention} />
      {!mobile && (
        <div style={{ textAlign: 'right', minWidth: 0, maxWidth: 220 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: theme.textDark, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{admin?.full_name || admin?.email}</div>
          <div style={{ fontSize: 11.5, color: theme.textLight, textTransform: 'capitalize' }}>{(admin?.role || '').replace(/_/g, ' ')}</div>
        </div>
      )}
      <button type="button" onClick={onSignOut} aria-label="Sign out" style={{ ...iconButton, width: mobile ? 44 : 'auto', padding: mobile ? 0 : '0 14px', gap: 8, fontWeight: 700, fontSize: 13 }}>
        <LogOut size={16} aria-hidden="true" />
        {!mobile && <span>Sign out</span>}
      </button>
    </header>
  )
})

export default AdminTopBar
