// CareFind admin console. This component owns three things only:
//   1. the session: who is signed in and what their role allows, as the server's `verify` reports it;
//   2. which section is open, kept in the URL (?section=users) so a view survives a refresh and can be linked;
//   3. the frame (sidebar, top bar, command palette) around the open section.
// Each section owns its own data and state (./sections).
//
// Session outcomes are kept distinct: signed out or not an admin (401/403) goes back to sign-in; anything else (the
// service is down, the permission lookup failed) shows an error with Retry instead of silently signing out or
// pretending the admin has no access.
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Lock } from 'lucide-react'
import { supabase } from '../../config/supabaseClient'
import '../../styles/tokens.css'
import { Button, ErrorState, Loading } from '../../components/ui'
import { theme } from '../../styles/theme'
import ErrorBoundary from '../../components/ErrorBoundary.jsx'
import { callAdminAuth } from './adminApi'
import { AdminProvider } from './AdminContext.jsx'
import AdminLayout from './AdminLayout.jsx'
import CommandPalette from './CommandPalette.jsx'
import useCommandPalette from './useCommandPalette.js'
import { findNavItem, firstAllowedSection, parseSectionKey, visibleNavGroups } from './navigation.js'
import { canAccess, normalizePermissions } from './lib/adminAccess.js'
import { attentionItems, sectionBadges, unavailableAttention } from './lib/dashboardMetrics.js'
import { useAdminQuery } from './hooks/useAdminQuery.js'
import { SECTIONS } from './sections/index.js'

// Keys an earlier version stored. They are no longer read; they are removed so a stale or edited copy cannot linger.
function clearLegacyAdminStorage() {
  try {
    localStorage.removeItem('admin_user')
    localStorage.removeItem('admin_permissions')
    localStorage.removeItem('admin_token')
  } catch { /* storage unavailable */ }
}

function useAdminSession() {
  const navigate = useNavigate()
  const [state, setState] = useState({ status: 'loading', admin: null, permissions: null, error: null })

  const verify = useCallback(async () => {
    setState((s) => ({ ...s, status: 'loading', error: null }))
    clearLegacyAdminStorage()
    const { data, error } = await supabase.auth.getSession()
    if (error || !data?.session) { navigate('/login', { replace: true }); return }
    try {
      const verified = await callAdminAuth('verify')
      if (!verified?.admin?.id) throw Object.assign(new Error('The admin service did not confirm your account.'), { status: 500 })
      // The server already reduces the map to known keys set to true; the client checks the shape again and treats a
      // malformed answer as a failure rather than as "no permissions".
      const permissions = normalizePermissions(verified.permissions)
      setState({ status: 'ready', admin: verified.admin, permissions, error: null })
    } catch (err) {
      if (err?.status === 401 || err?.status === 403) {
        try { await supabase.auth.signOut() } catch { /* access is denied either way */ }
        navigate('/login', { replace: true, state: { reason: err.status === 403 ? 'not_admin' : 'expired' } })
        return
      }
      setState({ status: 'error', admin: null, permissions: null, error: err })
    }
  }, [navigate])

  useEffect(() => { verify() }, [verify])
  return { ...state, retry: verify }
}

function NoAccess({ sectionLabel, fallbackKey, onOpen }) {
  const fallback = fallbackKey ? findNavItem(fallbackKey) : null
  return (
    <div role="alert" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', padding: '72px 20px', gap: 12 }}>
      <Lock size={36} strokeWidth={1.75} color={theme.gray400} aria-hidden="true" />
      <h1 style={{ margin: 0, fontSize: 18, color: theme.textDark }}>You do not have access to {sectionLabel || 'this section'}</h1>
      <p style={{ margin: 0, maxWidth: 420, fontSize: 14, color: theme.textMid }}>Your admin role does not include it. A super admin can change your role in Teams &amp; roles.</p>
      {fallback && <Button onClick={() => onOpen(fallback.key)}>Go to {fallback.label}</Button>}
    </div>
  )
}

function Console({ admin, permissions, onSignOut }) {
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const { open: paletteOpen, setOpen: setPaletteOpen, recentTabs, addToRecent } = useCommandPalette()

  const groups = useMemo(() => visibleNavGroups(permissions), [permissions])
  const fallbackKey = useMemo(() => firstAllowedSection(permissions), [permissions])
  const requested = parseSectionKey(params.get('section'))
  const activeKey = requested || fallbackKey
  const activeItem = activeKey ? findNavItem(activeKey) : null
  const allowed = Boolean(activeKey) && canAccess(permissions, activeKey)

  const openSection = useCallback((key) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('section', key)
      // Section-specific parameters (filters, selected row) do not carry over to another section.
      for (const k of [...next.keys()]) if (k !== 'section') next.delete(k)
      return next
    })
    addToRecent(key)
  }, [setParams, addToRecent])

  // Move focus to the new section's main area, so keyboard and screen-reader users land on the content they chose.
  const firstRender = useRef(true)
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return }
    document.getElementById('ds-main-content')?.focus({ preventScroll: true })
  }, [activeKey])

  useEffect(() => {
    document.title = activeItem ? `${activeItem.label} · CareFind Admin` : 'CareFind Admin'
  }, [activeItem])

  const summary = useAdminQuery('get_dashboard_summary', {}, { refetchInterval: 60_000, staleTime: 30_000 })
  const metrics = summary.data?.metrics
  const attention = {
    items: attentionItems(metrics),
    unavailable: unavailableAttention(metrics),
    loading: summary.isLoading,
    error: summary.error,
    onRetry: () => summary.refetch(),
  }

  if (!groups.length) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
        <div role="alert" style={{ textAlign: 'center', maxWidth: 420 }}>
          <Lock size={36} strokeWidth={1.75} color={theme.gray400} aria-hidden="true" />
          <h1 style={{ fontSize: 18, color: theme.textDark }}>Your role does not include any admin sections</h1>
          <p style={{ fontSize: 14, color: theme.textMid }}>Ask a super admin to give your role access, then sign in again.</p>
          <Button onClick={onSignOut}>Sign out</Button>
        </div>
      </div>
    )
  }

  const Section = allowed ? SECTIONS[activeKey] : null

  return (
    <AdminLayout
      groups={groups}
      activeKey={activeKey}
      groupLabel={activeItem?.group}
      sectionLabel={activeItem?.label || 'Admin'}
      onSelect={openSection}
      admin={admin}
      onSignOut={onSignOut}
      onOpenPalette={() => setPaletteOpen(true)}
      attention={attention}
      badges={sectionBadges(metrics)}
    >
      {!allowed && <NoAccess sectionLabel={activeItem?.label} fallbackKey={fallbackKey} onOpen={openSection} />}
      {allowed && !Section && <ErrorState message="This section is not available in this version of the console." />}
      {Section && (
        // A section that fails to render shows its error here, inside the console, so the menu still works; the
        // boundary logs it and reports it to Sentry.
        <ErrorBoundary
          key={activeKey}
          name={`admin:${activeKey}`}
          fallback={(err, reset) => <ErrorState message={`${activeItem.label} hit an unexpected error and could not be shown. ${err?.message || ''}`.trim()} onRetry={reset} />}
        >
          <Suspense fallback={<Loading text={`Loading ${activeItem.label}…`} />}>
            <Section key={activeKey} onOpenSection={openSection} />
          </Suspense>
        </ErrorBoundary>
      )}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={openSection}
        onSignOut={onSignOut}
        onRefresh={() => qc.invalidateQueries({ queryKey: ['admin'] })}
        permissions={permissions}
        recent={recentTabs}
      />
    </AdminLayout>
  )
}

export default function AdminPanel() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const session = useAdminSession()
  const signingOut = useRef(false)

  const signOut = useCallback(async (reason) => {
    if (signingOut.current) return
    signingOut.current = true
    try { await callAdminAuth('logout') } catch { /* the local sign-out below still ends the session here */ }
    try { await supabase.auth.signOut() } catch { /* nothing more to do locally */ }
    qc.removeQueries({ queryKey: ['admin'] })
    clearLegacyAdminStorage()
    navigate('/login', { replace: true, state: reason ? { reason } : undefined })
    signingOut.current = false
  }, [navigate, qc])

  // A read that comes back 401 means the session ended mid-use (expired, or signed out elsewhere).
  useEffect(() => {
    if (session.status !== 'ready') return undefined
    return qc.getQueryCache().subscribe((event) => {
      const key = event?.query?.queryKey
      if (event?.type === 'updated' && key?.[0] === 'admin' && event.query.state.error?.status === 401) signOut('expired')
    })
  }, [qc, session.status, signOut])

  if (session.status === 'loading') return <Loading fullScreen text="Checking your admin access…" />

  if (session.status === 'error') {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 20, gap: 12 }}>
        <ErrorState message={`Your admin access could not be checked. ${session.error?.message || ''}`.trim()} onRetry={session.retry} />
        <Button variant="ghost" onClick={() => signOut()}>Sign out</Button>
      </div>
    )
  }

  return (
    <AdminProvider admin={session.admin} permissions={session.permissions} onSignOut={() => signOut()}>
      <Console admin={session.admin} permissions={session.permissions} onSignOut={() => signOut()} />
    </AdminProvider>
  )
}
