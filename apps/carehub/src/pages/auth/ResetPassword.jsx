import { useState, useEffect, useRef } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ChevronLeft, AlertTriangle, CheckCircle } from 'lucide-react'
import { authClient } from '../../lib/authClient'
import { Card, TealBtn, Logo } from '../../components/ui/index'
import { theme } from '../../styles/theme'
import { signInPathFor, portalKey } from '../../lib/authPortal'
import { readEmailedLink, keepEmailedLinkInFragment, checkEmailedLink, resendAffiliateLink, linkProblem, sendOutcome } from '../../lib/emailedLink'
import { useCountdown } from '../../lib/useCountdown'
import Banner from '../../modules/affiliate/Banner'
import { isAuthUnavailable } from '@care-ecosystem/shared-email/signInError'

const { tealDeep, fontDisplay, bg, navy, gray600, gray400, border } = theme

// An affiliate link that cannot be used: send a new one to the address it was sent to, without asking for it again.
function ResendAffiliateLink({ link }) {
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState(null)
  const [wait, setWait] = useCountdown()
  const resend = async () => {
    setBusy(true); setOutcome(null)
    let result
    try { result = sendOutcome(await resendAffiliateLink(link)) } catch {
      result = { tone: 'danger', text: 'Could not reach CareHub. Check your connection and try again.', wait: 0 }
    }
    setOutcome(result); setWait(result.wait); setBusy(false)
  }
  return (
    <div style={{ textAlign: 'left' }}>
      {outcome && <Banner tone={outcome.tone}>{outcome.text}</Banner>}
      {link ? (
        <TealBtn onClick={resend} disabled={busy || wait > 0} style={{ width: '100%', padding: 15, borderRadius: theme.radius.full, fontWeight: 800, ...(busy || wait > 0 ? {} : { background: tealDeep }) }}>
          {busy ? 'Sending…' : wait > 0 ? `Send again in ${wait}s` : 'Send me a new link'}
        </TealBtn>
      ) : null}
      <div style={{ marginTop: 12, textAlign: 'center' }}>
        <Link to="/affiliate" style={{ fontSize: 13, color: tealDeep, fontWeight: 700, textDecoration: 'none' }}>{link ? 'Use a different email address' : 'Get a new link'}</Link>
      </div>
    </div>
  )
}

export default function ResetPassword() {
  const navigate = useNavigate()
  // ?welcome=1 is set by the registration email: a new owner choosing their
  // first password. Copy differs; the session/updateUser logic is identical.
  const [searchParams] = useSearchParams()
  const welcome = searchParams.get('welcome') === '1'
  // Affiliate and support-desk links (?portal=…) return the person to their
  // own sign-in page rather than the business sign-in (lib/authPortal).
  const signInPath = signInPathFor(searchParams)
  const portal = portalKey(searchParams)
  const [pass, setPass] = useState('')
  const [confirm, setConfirm] = useState('')
  const [show, setShow] = useState(false)
  const [err, setErr] = useState('')
  const [success, setSuccess] = useState(false)
  const [loading, setLoading] = useState(false)
  const [sessionReady, setSessionReady] = useState(null) // null loading, true ready, false the link cannot be used
  const [problem, setProblem] = useState({ status: 'unknown' }) // why, when sessionReady is false
  const [checking, setChecking] = useState(true)
  // Welcome variant only: whether the link really confirmed the address. A session alone does not prove it, and
  // telling an owner "Email verified" when it is not leaves them unable to sign in with no idea why.
  const [confirmChecked, setConfirmChecked] = useState(!welcome)
  const [unconfirmed, setUnconfirmed] = useState(false)
  // CareHub's emailed links carry ?token_hash=&type= (shared-email tokenHashLink). The token is single-use, so it is
  // verified only when the person submits a new password: a mail scanner that opens the link cannot use it up.
  // It is kept in the URL fragment until then, so a reload does not lose it (lib/emailedLink).
  const [otp] = useState(() => (typeof window === 'undefined' ? null : readEmailedLink()))
  const verified = useRef(false)
  useEffect(() => { if (otp) keepEmailedLinkInFragment(otp) }, [otp])

  useEffect(() => {
    let cancelled = false
    async function init() {
      setChecking(true)
      if (otp) {
        // Asked first so nobody chooses a password for a link that cannot work. If the answer is not available the form
        // is shown anyway: Supabase decides on submit (handleSubmit), where the confirmed-email check happens too.
        const link = await checkEmailedLink(otp)
        if (cancelled) return
        if (link && ['expired', 'superseded', 'used'].includes(link.status)) {
          setProblem(link)
          setSessionReady(false)
          setChecking(false)
          return
        }
        setSessionReady(true)
        setConfirmChecked(true)
        setChecking(false)
        return
      }
      const url = new URL(window.location.href)
      const hash = new URLSearchParams(url.hash.replace(/^#/, ''))
      const code = url.searchParams.get('code') || hash.get('code')
      if (hash.get('error_code') || hash.get('error')) {
        // Supabase sends otp_expired / access_denied here for a used or expired link.
        console.warn('[reset] link error', hash.get('error_code') || hash.get('error'))
        if (!cancelled) { setSessionReady(false); setChecking(false) }
        return
      }
      if (hash.get('access_token') && hash.get('refresh_token')) {
        // A link minted before token-hash links (Supabase's own verify URL) returns the session in the hash, which
        // the PKCE client does not read by itself. Adopt it, then clear the tokens from the address bar.
        try {
          const { error } = await authClient.auth.setSession({ access_token: hash.get('access_token'), refresh_token: hash.get('refresh_token') })
          if (error) console.warn('[reset] setSession error', error.message)
        } catch (e) {
          console.warn('[reset] setSession threw', e.message)
        }
        window.history.replaceState(window.history.state, '', url.pathname + url.search)
      } else if (code) {
        try {
          const { error } = await authClient.auth.exchangeCodeForSession(window.location.href)
          if (error) console.warn('[reset] exchangeCode error', error.message)
        } catch (e) {
          console.warn('[reset] exchange threw', e.message)
        }
      }
      try {
        const { data } = await authClient.auth.getSession()
        if (cancelled) return
        if (!data?.session) setProblem({ status: 'missing' })
        setSessionReady(!!data?.session)
      } catch (e) {
        if (!cancelled) { setProblem({ status: 'missing' }); setSessionReady(false) }
      }
      setChecking(false)
    }
    init()
    // Also listen for auth state change (recovery event)
    const { data: sub } = authClient.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY' && session) setSessionReady(true)
    })
    return () => {
      cancelled = true
      try { sub?.subscription?.unsubscribe() } catch (e) {}
    }
  }, [])

  // Runs once the session is ready, whichever path made it ready (initial check or the PASSWORD_RECOVERY event).
  // A failed or throwing lookup means "unknown", and unknown never blocks the owner: the form is shown as before.
  useEffect(() => {
    if (!welcome || sessionReady !== true || otp) return
    let cancelled = false
    ;(async () => {
      try {
        const { data, error } = await authClient.auth.getUser()
        if (!cancelled && !error && data?.user && !data.user.email_confirmed_at) {
          console.warn('[reset] welcome link did not confirm the email')
          setUnconfirmed(true)
        }
      } catch { /* status unknown: proceed */ }
      if (!cancelled) setConfirmChecked(true)
    })()
    return () => { cancelled = true }
  }, [welcome, sessionReady])

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!pass || pass.length < 6) { setErr('Password must be at least 6 characters.'); return }
    if (pass !== confirm) { setErr('Passwords do not match.'); return }
    setLoading(true); setErr('')
    try {
      if (otp && !verified.current) {
        const { data, error } = await authClient.auth.verifyOtp({ token_hash: otp.tokenHash, type: otp.type })
        if (error || !data?.session) {
          console.warn('[reset] verifyOtp failed', error?.code || error?.message)
          // Not an answer about the link (offline, timeout, Supabase down, too many tries): keep the form and the link.
          if (isAuthUnavailable(error) || error?.status === 429) {
            setErr(error.status === 429 ? 'Too many attempts. Wait a minute and try again.' : 'Could not reach CareHub. Your link has not been used. Check your connection and try again.')
            setLoading(false)
            return
          }
          const link = await checkEmailedLink(otp)
          if (link?.status === 'valid') console.error('[reset] Supabase refused a link issued under 60 minutes ago: check the Auth e-mail OTP expiry')
          setProblem(link && link.status !== 'valid' ? link : { status: 'unknown' })
          setSessionReady(false)
          setLoading(false)
          return
        }
        verified.current = true
        keepEmailedLinkInFragment(null) // spent; the session it opened carries on from here
        if (welcome && !data.user?.email_confirmed_at) {
          setUnconfirmed(true)
          setLoading(false)
          return
        }
      }
      const { error } = await authClient.auth.updateUser({ password: pass })
      if (error) {
        setErr(error.message || 'Could not update password. Link may have expired.')
        setLoading(false)
        return
      }
      setSuccess(true)
      // A password change does not invalidate existing sessions on its own.
      // Sign out globally so the recovery session (and any stolen/old tokens)
      // die immediately; the user signs in fresh with the new password.
      try { await authClient.auth.signOut({ scope: 'global' }) } catch (e) { console.warn('[reset] global sign-out failed', e?.message) }
      setTimeout(() => navigate(welcome && portal === 'affiliate' ? `${signInPath}&verified=1` : signInPath, { replace: true }), 1500)
    } catch (e2) {
      setErr('Connection error. Please try again.')
    }
    setLoading(false)
  }

  const fieldStyle = {
    width: '100%', padding: '13px 14px', borderRadius: theme.radius.lg, border: `1px solid ${border}`,
    fontSize: 14, outline: 'none', boxSizing: 'border-box', background: bg, color: navy, fontFamily: theme.fontFamily,
  }

  if (checking || (welcome && sessionReady === true && !confirmChecked)) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: bg, padding: 20 }}>
        <Card style={{ padding: 32, borderRadius: theme.radius.xl, textAlign: 'center' }}>
          <div style={{ fontSize: 14, color: gray600 }}>Checking your link…</div>
        </Card>
      </div>
    )
  }

  if (sessionReady === false) {
    const [problemTitle, problemText] = linkProblem(problem.status, problem)
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: bg, padding: 20 }}>
        <div style={{ width: '100%', maxWidth: 440 }}>
          <Card style={{ padding: 32, borderRadius: theme.radius.xl, border: 'none', boxShadow: theme.elevation[3], textAlign: 'center' }}>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 16 }}><AlertTriangle size={48} color={theme.danger} /></div>
            <h1 style={{ fontFamily: fontDisplay, fontSize: 22, fontWeight: 700, color: navy, margin: '0 0 8px' }}>{problemTitle}</h1>
            <p role="alert" style={{ fontSize: 13, color: gray600, lineHeight: 1.7, margin: '0 0 20px' }}>{problemText}</p>
            {welcome && portal === 'affiliate' ? (
              <ResendAffiliateLink link={otp} />
            ) : (
              <Link to={portal ? `/forgot-password?portal=${portal}` : '/forgot-password'} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '100%', padding: 15, borderRadius: theme.radius.full, background: tealDeep, color: 'white', fontWeight: 800, fontSize: 14, textDecoration: 'none', boxSizing: 'border-box' }}>Request new link</Link>
            )}
            <div style={{ marginTop: 12 }}><Link to={signInPath} style={{ fontSize: 13, color: gray600, textDecoration: 'none' }}>Back to sign in</Link></div>
          </Card>
        </div>
      </div>
    )
  }

  if (welcome && unconfirmed) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: bg, padding: 20 }}>
        <div style={{ width: '100%', maxWidth: 440 }}>
          <Card style={{ padding: 32, borderRadius: theme.radius.xl, border: 'none', boxShadow: theme.elevation[3], textAlign: 'center' }}>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 16 }}><AlertTriangle size={48} color={theme.danger} aria-hidden="true" /></div>
            <h1 style={{ fontFamily: fontDisplay, fontSize: 22, fontWeight: 700, color: navy, margin: '0 0 8px' }}>We could not verify your email</h1>
            <p role="alert" style={{ fontSize: 13, color: gray600, lineHeight: 1.7, margin: '0 0 20px' }}>Open the link in your most recent email, or request a new one from the sign-in page.</p>
            <Link to={signInPath} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '100%', padding: 15, borderRadius: theme.radius.full, background: tealDeep, color: 'white', fontWeight: 800, fontSize: 14, textDecoration: 'none', boxSizing: 'border-box' }}>Go to sign in</Link>
          </Card>
        </div>
      </div>
    )
  }

  if (success) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: bg, padding: 20 }}>
        <Card style={{ padding: 32, borderRadius: theme.radius.xl, textAlign: 'center', maxWidth: 440, width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 16 }}><CheckCircle size={48} color={theme.success} /></div>
          <div style={{ fontSize: 18, fontWeight: 700, color: navy }}>{welcome ? 'Password saved. Taking you to sign in…' : 'Password updated!'}</div>
          {!welcome && <div style={{ fontSize: 13, color: gray600, marginTop: 8 }}>Redirecting you to sign in…</div>}
        </Card>
      </div>
    )
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: bg, padding: 20 }}>
      <div style={{ width: '100%', maxWidth: 440 }}>
        <div style={{ textAlign: 'center', marginBottom: 28 }}>
          <Link to={signInPath} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginBottom: 20, color: gray400, fontSize: 13, fontWeight: 600, textDecoration: 'none' }}>
            <ChevronLeft size={15} /> Back to sign in
          </Link>
          <div style={{ margin: '0 auto 16px', display: 'flex', justifyContent: 'center' }}><Logo size={64} /></div>
          <div style={{ fontFamily: fontDisplay, fontSize: 30, fontWeight: 700, color: navy }}>{welcome ? (otp ? 'Finish setting up' : 'Email verified') : 'Set new password'}</div>
          <div style={{ fontSize: 14, color: gray600, marginTop: 6 }}>{welcome ? (otp ? 'Choose a password to verify your email and finish creating your account.' : 'Choose a password to finish creating your account.') : 'Choose a strong password'}</div>
        </div>

        <Card style={{ padding: 32, borderRadius: theme.radius.xl, border: 'none', boxShadow: theme.elevation[3] }}>
          {err && <div role="alert" style={{ display: 'flex', alignItems: 'flex-start', gap: 6, padding: '12px 14px', borderRadius: 10, background: theme.dangerBg, border: `1px solid ${theme.dangerBorder}`, color: theme.danger, fontSize: 13, marginBottom: 16, lineHeight: 1.5 }}><AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} /><span>{err}</span></div>}
          <form onSubmit={handleSubmit} noValidate>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div>
                <label htmlFor="new-pass" style={{ fontSize: 13, fontWeight: 700, color: navy, marginBottom: 8, display: 'block' }}>New password <span style={{ color: theme.danger }}>*</span></label>
                <div style={{ position: 'relative' }}>
                  <input id="new-pass" value={pass} onChange={e => setPass(e.target.value)} type={show ? 'text' : 'password'} placeholder="••••••••" required style={{ ...fieldStyle, padding: '13px 52px 13px 14px' }} />
                  <button type="button" onClick={() => setShow(!show)} style={{ position: 'absolute', right: 14, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, color: gray400 }}>{show ? 'Hide' : 'Show'}</button>
                </div>
              </div>
              <div>
                <label htmlFor="confirm-pass" style={{ fontSize: 13, fontWeight: 700, color: navy, marginBottom: 8, display: 'block' }}>Confirm password <span style={{ color: theme.danger }}>*</span></label>
                <input id="confirm-pass" value={confirm} onChange={e => setConfirm(e.target.value)} type="password" placeholder="••••••••" required style={fieldStyle} />
                {pass && confirm && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 6, fontSize: 12, fontWeight: 700, color: pass === confirm ? theme.success : theme.danger }}>
                    {pass === confirm ? '✓ Passwords match' : '✗ Passwords do not match'}
                  </div>
                )}
              </div>
              <TealBtn type="submit" disabled={loading} style={{ padding: '16px', borderRadius: theme.radius.full, fontSize: 15, fontWeight: 800, boxShadow: theme.elevation[2], ...(loading ? {} : { background: tealDeep }) }}>
                {loading ? (welcome ? 'Saving…' : 'Updating…') : (welcome ? 'Save password' : 'Update password')}
              </TealBtn>
            </div>
          </form>
        </Card>
      </div>
    </div>
  )
}
