// /support-desk: the support team's workspace for staff who are not platform
// admins (support agents and read-only supervisors). Platform admins use the
// same SupportDesk inside the admin console's Ops tab. Access is enforced by
// the support_* RPCs and RLS; this page only decides what to render.
import { useEffect, useState } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { authClient } from '../../lib/authClient'
import { signInOutageMessage } from '@care-ecosystem/shared-email/signInError'
import { Logo, GhostBtn, TealBtn, Input, Card, Loading } from '../../components/ui'
import { theme } from '../../styles/theme'
import SupportDesk from '../../modules/support/SupportDesk'

const { navy, gray600, border } = theme

function SignIn({ onSignedIn }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  async function submit(e) {
    e.preventDefault()
    if (!email.trim() || !password) { setErr('Enter your email and password.'); return }
    setBusy(true); setErr('')
    const { data, error } = await authClient.auth.signInWithPassword({ email: email.trim(), password })
    setBusy(false)
    if (error || !data?.session) { setErr(signInOutageMessage(error) || 'Email or password is incorrect.'); return }
    onSignedIn(data.session)
  }
  return (
    <Card style={{ maxWidth: 420, margin: '48px auto', padding: 24 }}>
      <h1 style={{ fontSize: 20, color: navy, margin: '0 0 6px' }}>Support team sign in</h1>
      <p style={{ fontSize: 13, color: gray600, margin: '0 0 18px' }}>For CareHub support staff. Customers can contact support from their dashboard under Help &amp; Support.</p>
      <form onSubmit={submit} noValidate>
        <Input label="Email" id="sd-email" type="email" value={email} onChange={setEmail} autoComplete="email" />
        <Input label="Password" id="sd-password" type="password" value={password} onChange={setPassword} autoComplete="current-password" />
        {err && <div role="alert" style={{ color: 'var(--red, #b42318)', fontSize: 13, margin: '8px 0' }}>{err}</div>}
        <TealBtn type="submit" disabled={busy} style={{ width: '100%', marginTop: 8 }}>{busy ? 'Signing in…' : 'Sign in'}</TealBtn>
      </form>
      <div style={{ marginTop: 12, fontSize: 13 }}><Link to='/forgot-password?portal=support-desk'>Forgot your password?</Link></div>
    </Card>
  )
}

export default function SupportDeskPage() {
  const navigate = useNavigate()
  const [session, setSession] = useState(undefined)
  useEffect(() => {
    let live = true
    authClient.auth.getSession().then(({ data }) => { if (live) setSession(data?.session || null) }).catch(() => live && setSession(null))
    return () => { live = false }
  }, [])
  async function signOut() {
    try { await authClient.auth.signOut({ scope: 'local' }) } catch (e) { console.warn('[support-desk] sign-out failed', e?.message) }
    setSession(null)
  }
  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg, #f8f6f0)' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 20px', borderBottom: `1px solid ${border}`, background: '#fff' }}>
        <Logo size={30} />
        <strong style={{ color: navy, fontSize: 15 }}>CareHub Support Desk</strong>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          {session && <GhostBtn onClick={signOut}>Sign out</GhostBtn>}
          {!session && session !== undefined && <GhostBtn onClick={() => navigate('/')}>Home</GhostBtn>}
        </span>
      </header>
      <main style={{ padding: 'clamp(12px, 3vw, 24px)', maxWidth: 1280, margin: '0 auto' }}>
        {session === undefined && <Loading text="Checking your session…" />}
        {session === null && <SignIn onSignedIn={setSession} />}
        {session && <SupportDesk isPlatformAdmin={false} />}
      </main>
    </div>
  )
}
