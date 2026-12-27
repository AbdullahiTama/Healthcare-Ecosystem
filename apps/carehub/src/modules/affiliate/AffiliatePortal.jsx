// /affiliate: the CareHub affiliate programme portal (carehub_20270401).
//
// One page, driven by who is looking:
//   * signed out: sign in, or join (POST /api/affiliate-signup e-mails a verify-and-choose-a-password link);
//   * signed in without an affiliate record: the application form (affiliate_apply needs a confirmed e-mail);
//   * pending / not approved / suspended / deactivated: an honest status, with what happens next;
//   * active, agreement not signed yet (carehub_20270417): the commission rate, the terms and the signature form;
//   * active: the commission rate, the referral link and code, performance, referrals, commissions, payouts, payout details, the signed agreement and support.
// Every figure comes from affiliate_my_dashboard(); nothing is calculated here.
//
// This is NOT the territory referral-agent programme (/agent), which has its own sign-in and ledger.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Copy, Share2, LogOut, Link2, Users, MousePointerClick, Wallet, LifeBuoy } from 'lucide-react'
import { authClient } from '../../lib/authClient'
import { Card, TealBtn, GhostBtn, Logo, Loading, ErrorState, Empty, StatCard, Pill, DataTable, Input, Select, Textarea, Toast, useToast } from '../../components/ui/index'
import { theme } from '../../styles/theme'
import { affiliateRepository } from './repositories'
import Banner from './Banner'
import { sendOutcome } from '../../lib/emailedLink'
import { useCountdown } from '../../lib/useCountdown'
import { AgreementNotice, AgreementOnboarding, AgreementPreview, AgreementSection, RateCard, TermsReader } from './Agreement'
import {
  AFFILIATE_STATUS, COMMISSION_STATUS, PAYOUT_STATUS, ATTRIBUTION_STATUS, REASON_LABELS, CHANNELS,
  meta, formatNaira, formatDate, formatRate, referralLink, readableError, validateApplication, validatePayoutDetails,
} from './services/affiliate'
import CustomerSupport from '../support/CustomerSupport'
import SupportLauncher from '../support/SupportLauncher'
import { signInOutageMessage } from '@care-ecosystem/shared-email/signInError'

const { navy, gray600, gray500, bg, tealDeep, fontDisplay } = theme

function Shell({ children, onSignOut, email }) {
  return (
    <div style={{ minHeight: '100vh', background: bg }}>
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '14px clamp(14px, 4vw, 32px)', borderBottom: `1px solid ${theme.gray200}`, background: 'white' }}>
        <Link to='/' style={{ display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none', color: navy }}>
          <Logo size={30} />
          <span style={{ fontFamily: fontDisplay, fontWeight: 700, fontSize: 18 }}>CareHub Affiliates</span>
        </Link>
        {onSignOut && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <span style={{ fontSize: 13, color: gray600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '40vw' }}>{email}</span>
            <GhostBtn onClick={onSignOut} aria-label='Sign out'><LogOut size={15} /> Sign out</GhostBtn>
          </div>
        )}
      </header>
      <main style={{ maxWidth: 1080, margin: '0 auto', padding: 'clamp(16px, 4vw, 32px)' }}>{children}</main>
    </div>
  )
}

// After asking for a verification link: what happened to the e-mail, what to do next, and a resend that waits.
function VerificationSent({ outcome, email, resend, onChangeEmail }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [wait, setWait] = useCountdown()
  useEffect(() => { setWait(outcome.wait) }, [outcome, setWait])
  const again = async () => {
    setBusy(true); setError('')
    try { await resend(email) } catch (err) {
      setError(err.status === 429 ? err.message : 'Could not reach CareHub. Check your connection and try again.')
    }
    setBusy(false)
  }
  return (
    <>
      {error ? <Banner tone='danger'>{error}</Banner> : <Banner tone={outcome.tone}>{outcome.text}</Banner>}
      <p style={{ fontSize: 13, color: gray600, lineHeight: 1.6, margin: '0 0 14px', overflowWrap: 'anywhere' }}>
        Address: <strong>{email}</strong>. The link verifies your email and lets you choose a password. Then sign in here to apply.
      </p>
      <TealBtn onClick={again} disabled={busy || wait > 0} style={{ width: '100%' }}>
        {busy ? 'Sending…' : wait > 0 ? `Resend in ${wait}s` : 'Resend verification link'}
      </TealBtn>
      <GhostBtn onClick={onChangeEmail} style={{ width: '100%', marginTop: 8 }}>Use a different email address</GhostBtn>
    </>
  )
}

// ── Signed out ──────────────────────────────────────────────────────────────────────────────────────────────────────
function SignedOut() {
  // ?mode=signin&verified=1: arriving from the emailed link, with a password just chosen (pages/auth/ResetPassword).
  const [params] = useSearchParams()
  const verified = params.get('verified') === '1'
  const [mode, setMode] = useState(verified || params.get('mode') === 'signin' ? 'signin' : 'join')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [outcome, setOutcome] = useState(null) // what happened to the last verification e-mail

  const sendLink = async (address) => setOutcome(sendOutcome(await affiliateRepository.signup(address)))

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    const address = email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) { setError('Enter a valid email address.'); return }
    setBusy(true)
    try {
      if (mode === 'join') {
        await sendLink(address)
      } else {
        if (!password) { setError('Enter your password.'); setBusy(false); return }
        const { data, error: signInError } = await authClient.auth.signInWithPassword({ email: address, password })
        if (signInError?.code === 'email_not_confirmed') setError('Your email is not verified yet. Choose Join and we will send you a verification link.')
        else if (signInError || !data?.session) setError(signInOutageMessage(signInError) || 'Incorrect email or password. If you have not chosen a password yet, open the link in your verification email first.')
      }
    } catch (err) {
      setError(err.status === 429 ? err.message : 'Could not reach CareHub. Check your connection and try again.')
    }
    setBusy(false)
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 24, alignItems: 'start' }}>
      <section aria-labelledby='aff-intro'>
        <h1 id='aff-intro' style={{ fontFamily: fontDisplay, fontSize: 'clamp(26px, 4vw, 34px)', color: navy, margin: '8px 0 12px' }}>Earn by introducing businesses to CareHub</h1>
        <p style={{ color: gray600, fontSize: 15, lineHeight: 1.6 }}>
          Share your personal referral link. When a business registers through it and pays for a CareHub plan, you earn a commission on its plan payments during the commission period.
        </p>
        <ul style={{ color: gray600, fontSize: 14, lineHeight: 1.8, paddingLeft: 18 }}>
          <li>Every application is reviewed by the CareHub team before a link is issued.</li>
          <li>Commissions are recorded only from payments CareHub has verified.</li>
          <li>Approved commissions are paid out to your verified payout account.</li>
        </ul>
      </section>
      <Card style={{ padding: 28 }}>
        <div role='tablist' aria-label='Join or sign in' style={{ display: 'flex', gap: 6, marginBottom: 18 }}>
          {[['join', 'Join'], ['signin', 'Sign in']].map(([key, label]) => (
            <button key={key} role='tab' aria-selected={mode === key} onClick={() => { setMode(key); setError(''); setOutcome(null) }}
              style={{ flex: 1, padding: '10px 12px', borderRadius: 999, border: `1px solid ${mode === key ? tealDeep : theme.gray200}`, background: mode === key ? theme.tealMist : 'white', color: mode === key ? tealDeep : gray600, fontWeight: 700, cursor: 'pointer' }}>
              {label}
            </button>
          ))}
        </div>
        {outcome ? (
          <VerificationSent outcome={outcome} email={email.trim().toLowerCase()} resend={sendLink} onChangeEmail={() => setOutcome(null)} />
        ) : (
          <form onSubmit={submit} noValidate>
            {verified && mode === 'signin' && !error && <Banner tone='success'>Your email is verified and your password is saved. Sign in to continue your application.</Banner>}
            {error && <Banner tone='danger'>{error}</Banner>}
            <Input label='Email address' id='aff-email' type='email' value={email} onChange={setEmail} required autoComplete='email' />
            {mode === 'signin' && (
              <Input label='Password' id='aff-password' type='password' value={password} onChange={setPassword} required autoComplete='current-password' style={{ marginTop: 12 }} />
            )}
            <TealBtn type='submit' disabled={busy} style={{ width: '100%', marginTop: 16 }}>
              {busy ? 'Please wait…' : mode === 'join' ? 'Send my verification link' : 'Sign in'}
            </TealBtn>
            {mode === 'signin' && <div style={{ marginTop: 12, fontSize: 13 }}><Link to='/forgot-password?portal=affiliate'>Forgot your password?</Link></div>}
          </form>
        )}
      </Card>
    </div>
  )
}

// Signed in, but the address is not verified: the application needs that first.
function VerifyFirst({ email }) {
  const [outcome, setOutcome] = useState({ tone: 'warn', text: 'Verify your email address before you apply. Open the newest link we sent you, or ask for a new one.', wait: 0 })
  return <VerificationSent outcome={outcome} email={email} resend={async (a) => setOutcome(sendOutcome(await affiliateRepository.signup(a)))} onChangeEmail={() => authClient.auth.signOut({ scope: 'local' })} />
}

// ── Application ─────────────────────────────────────────────────────────────────────────────────────────────────────
const emptyApplication = { full_name: '', phone: '', country: 'Nigeria', promotional_channels: [], profile_urls: [''], audience_description: '' }

function ApplicationForm({ initial, onDone, reapply }) {
  const [form, setForm] = useState(() => ({ ...emptyApplication, ...(initial || {}), profile_urls: initial?.profile_urls?.length ? initial.profile_urls : [''] }))
  const [errors, setErrors] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }))
  const toggleChannel = (value) => setForm((f) => ({
    ...f, promotional_channels: f.promotional_channels.includes(value) ? f.promotional_channels.filter((c) => c !== value) : [...f.promotional_channels, value],
  }))

  const submit = async (e) => {
    e.preventDefault()
    const payload = { ...form, profile_urls: form.profile_urls.map((u) => u.trim()).filter(Boolean) }
    const found = validateApplication(payload)
    setErrors(found)
    if (Object.keys(found).length) return
    setBusy(true); setError('')
    try {
      await affiliateRepository.apply(payload)
      onDone()
    } catch (err) {
      setError(readableError(err))
    }
    setBusy(false)
  }

  return (
    <Card style={{ padding: 'clamp(18px, 4vw, 28px)', maxWidth: 720 }}>
      <h1 style={{ fontFamily: fontDisplay, fontSize: 24, color: navy, marginTop: 0 }}>{reapply ? 'Apply again' : 'Apply to the affiliate programme'}</h1>
      <p style={{ color: gray600, fontSize: 14 }}>Tell us how you plan to introduce businesses to CareHub. We review every application.</p>
      {error && <Banner tone='danger'>{error}</Banner>}
      <form onSubmit={submit} noValidate style={{ display: 'grid', gap: 14 }}>
        <Input label='Full name' id='aff-name' value={form.full_name} onChange={set('full_name')} required error={errors.full_name} maxLength={120} />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14 }}>
          <Input label='Phone (optional)' id='aff-phone' value={form.phone} onChange={set('phone')} maxLength={40} />
          <Input label='Country' id='aff-country' value={form.country} onChange={set('country')} maxLength={80} />
        </div>
        <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
          <legend style={{ fontSize: 11, fontWeight: 700, color: theme.gray600, marginBottom: 8 }}>How will you promote CareHub? <span aria-hidden='true' style={{ color: theme.danger }}>*</span></legend>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {CHANNELS.map((c) => (
              <label key={c.value} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 12px', borderRadius: 999, border: `1px solid ${form.promotional_channels.includes(c.value) ? tealDeep : theme.gray200}`, background: form.promotional_channels.includes(c.value) ? theme.tealMist : 'white', fontSize: 13, cursor: 'pointer' }}>
                <input type='checkbox' checked={form.promotional_channels.includes(c.value)} onChange={() => toggleChannel(c.value)} /> {c.label}
              </label>
            ))}
          </div>
          {errors.promotional_channels && <div role='alert' style={{ color: theme.danger, fontSize: 11, marginTop: 6 }}>{errors.promotional_channels}</div>}
        </fieldset>
        <div>
          {form.profile_urls.map((url, i) => (
            <Input key={i} label={i === 0 ? 'Links to your channels (optional)' : undefined} id={`aff-url-${i}`} aria-label={`Link ${i + 1}`} value={url} placeholder='https://'
              onChange={(v) => setForm((f) => ({ ...f, profile_urls: f.profile_urls.map((u, j) => (j === i ? v : u)) }))} style={{ marginTop: i ? 8 : 0 }} />
          ))}
          {errors.profile_urls && <div role='alert' style={{ color: theme.danger, fontSize: 11, marginTop: 6 }}>{errors.profile_urls}</div>}
          {form.profile_urls.length < 10 && (
            <GhostBtn type='button' onClick={() => setForm((f) => ({ ...f, profile_urls: [...f.profile_urls, ''] }))} style={{ marginTop: 8 }}>Add another link</GhostBtn>
          )}
        </div>
        <Textarea label='Who is your audience? (optional)' id='aff-audience' value={form.audience_description} onChange={set('audience_description')} rows={4} maxLength={1000} error={errors.audience_description} />
        <TealBtn type='submit' disabled={busy}>{busy ? 'Submitting…' : 'Submit application'}</TealBtn>
      </form>
    </Card>
  )
}

// ── Active dashboard ────────────────────────────────────────────────────────────────────────────────────────────────
function ReferralLinkCard({ code, onCopied }) {
  const link = referralLink(code)
  const copy = async (text, what) => {
    try { await navigator.clipboard.writeText(text); onCopied(`${what} copied`) } catch { onCopied('Copy failed: select and copy it manually') }
  }
  const share = async () => {
    if (navigator.share) {
      try { await navigator.share({ title: 'CareHub', text: 'Run your pharmacy or clinic on CareHub:', url: link }) } catch { /* cancelled */ }
    } else copy(link, 'Link')
  }
  if (!code) return <Banner tone='warn'>Your referral code is being issued. Refresh in a moment.</Banner>
  return (
    <Card style={{ padding: 20, marginBottom: 16 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: gray500, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Your referral link</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginTop: 8 }}>
        <code style={{ flex: '1 1 260px', padding: '10px 12px', background: theme.gray50, borderRadius: 8, fontSize: 14, wordBreak: 'break-all', color: navy }}>{link}</code>
        <TealBtn onClick={() => copy(link, 'Link')}><Copy size={15} aria-hidden='true' /> Copy link</TealBtn>
        <GhostBtn onClick={share}><Share2 size={15} aria-hidden='true' /> Share</GhostBtn>
      </div>
      <div style={{ marginTop: 10, fontSize: 13, color: gray600 }}>
        Code: <strong>{code}</strong> <GhostBtn onClick={() => copy(code, 'Code')} aria-label='Copy referral code'><Copy size={13} aria-hidden='true' /></GhostBtn>
        <span style={{ display: 'block', marginTop: 4 }}>A business can also type this code when it registers, if it did not arrive through your link.</span>
      </div>
    </Card>
  )
}

function PayoutDetailsForm({ affiliate, onSaved }) {
  const [method, setMethod] = useState(affiliate.payout_method || 'bank_transfer')
  const [details, setDetails] = useState(() => ({ bank_name: '', account_name: '', account_number: '', provider: '', phone: '', notes: '', ...(affiliate.payout_details || {}) }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k) => (v) => setDetails((d) => ({ ...d, [k]: v }))
  const save = async (e) => {
    e.preventDefault()
    const problem = validatePayoutDetails(method, details)
    if (problem) { setError(problem); return }
    setBusy(true); setError('')
    try { await affiliateRepository.setPayoutDetails(method, details); onSaved() } catch (err) { setError(readableError(err)) }
    setBusy(false)
  }
  return (
    <Card style={{ padding: 20, maxWidth: 620 }}>
      {affiliate.payout_details_verified
        ? <Banner tone='success'>These payout details are verified. Changing them sends them for verification again before the next payout.</Banner>
        : <Banner tone='info'>Payouts are sent only to details the CareHub team has verified.</Banner>}
      {error && <Banner tone='danger'>{error}</Banner>}
      <form onSubmit={save} noValidate style={{ display: 'grid', gap: 12 }}>
        <Select label='Payout method' id='aff-method' value={method} onChange={setMethod}
          options={[{ value: 'bank_transfer', label: 'Bank transfer' }, { value: 'mobile_money', label: 'Mobile money' }, { value: 'other', label: 'Other' }]} />
        {method === 'bank_transfer' && (<>
          <Input label='Bank name' id='aff-bank' value={details.bank_name} onChange={set('bank_name')} maxLength={200} />
          <Input label='Account name' id='aff-acct-name' value={details.account_name} onChange={set('account_name')} maxLength={200} />
          <Input label='Account number' id='aff-acct-no' value={details.account_number} onChange={set('account_number')} inputMode='numeric' maxLength={10} />
        </>)}
        {method === 'mobile_money' && (<>
          <Input label='Provider' id='aff-provider' value={details.provider} onChange={set('provider')} maxLength={200} />
          <Input label='Phone number' id='aff-mm-phone' value={details.phone} onChange={set('phone')} maxLength={200} />
        </>)}
        <Textarea label='Notes (optional)' id='aff-notes' value={details.notes} onChange={set('notes')} rows={2} maxLength={200} />
        <TealBtn type='submit' disabled={busy}>{busy ? 'Saving…' : 'Save payout details'}</TealBtn>
      </form>
    </Card>
  )
}

const TABS = [['referrals', 'Referrals'], ['commissions', 'Commissions'], ['payouts', 'Payouts'], ['payout', 'Payout details'], ['agreement', 'Agreement'], ['support', 'Help & support']]

function Dashboard({ data, reload, notify, onSigned, onOpenAgreement }) {
  const [tab, setTab] = useState('referrals')
  const a = data.affiliate
  const s = data.stats
  // Absent until carehub_20270417 is applied: the dashboard then works as before, without the agreement.
  const tabs = data.agreement ? TABS : TABS.filter(([key]) => key !== 'agreement')
  const commissionColumns = useMemo(() => [
    { key: 'created_at', label: 'Date', render: (r) => formatDate(r.created_at) },
    { key: 'business_name', label: 'Business' },
    { key: 'entry_type', label: 'Type', render: (r) => (r.entry_type === 'clawback' ? 'Adjustment (reversed payment)' : 'Commission') },
    { key: 'base_amount', label: 'Payment', render: (r) => formatNaira(r.base_amount) },
    { key: 'rate_percent', label: 'Rate', render: (r) => formatRate(r.rate_percent) },
    { key: 'amount', label: 'Commission', render: (r) => formatNaira(r.amount) },
    { key: 'status', label: 'Status', render: (r) => <span><Pill label={meta(COMMISSION_STATUS, r.status).label} type={meta(COMMISSION_STATUS, r.status).tone} />{r.status_reason && REASON_LABELS[r.status_reason] ? <span style={{ display: 'block', fontSize: 11, color: gray500, marginTop: 3 }}>{REASON_LABELS[r.status_reason]}</span> : null}</span> },
  ], [])
  const referralColumns = useMemo(() => [
    { key: 'attributed_at', label: 'Registered', render: (r) => formatDate(r.attributed_at) },
    { key: 'business_name', label: 'Business' },
    { key: 'source', label: 'How', render: (r) => (r.source === 'link' ? 'Your link' : 'Typed your code') },
    { key: 'converted', label: 'Paid plan', render: (r) => (r.converted ? 'Yes' : 'Not yet') },
    { key: 'eligible_payments', label: 'Eligible payments' },
    { key: 'attribution_status', label: 'Status', render: (r) => <Pill label={meta(ATTRIBUTION_STATUS, r.attribution_status).label} type={meta(ATTRIBUTION_STATUS, r.attribution_status).tone} /> },
    { key: 'eligible_until', label: 'Earns until', render: (r) => (r.eligible_until ? formatDate(r.eligible_until) : 'No limit') },
  ], [])
  const payoutColumns = useMemo(() => [
    { key: 'created_at', label: 'Created', render: (r) => formatDate(r.created_at) },
    { key: 'amount', label: 'Amount', render: (r) => formatNaira(r.amount) },
    { key: 'status', label: 'Status', render: (r) => <Pill label={meta(PAYOUT_STATUS, r.status).label} type={meta(PAYOUT_STATUS, r.status).tone} /> },
    { key: 'paid_on', label: 'Paid on', render: (r) => formatDate(r.paid_on) },
    { key: 'payment_reference', label: 'Reference', render: (r) => r.payment_reference || '—' },
  ], [])

  return (
    <>
      {a.status === 'suspended' && <Banner tone='danger'>Your affiliate account is suspended{a.status_reason ? `: ${a.status_reason}` : ''}. Your link is paused and new commissions are held for review. Contact support if you have questions.</Banner>}
      {a.status === 'deactivated' && <Banner tone='warn'>Your affiliate account is closed{a.status_reason ? `: ${a.status_reason}` : ''}. Your history stays available here.</Banner>}
      {a.status === 'active' && <AgreementNotice data={data} onReview={() => setTab('agreement')} />}
      <RateCard data={data} />
      {a.status === 'active' && <ReferralLinkCard code={data.code} onCopied={notify} />}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, marginBottom: 16 }}>
        <StatCard icon={<MousePointerClick size={18} />} label='Link visits' value={s.clicks} />
        <StatCard icon={<Users size={18} />} label='Registrations' value={s.registrations} sub={`${s.conversions} became paying`} />
        <StatCard icon={<Link2 size={18} />} label='Eligible payments' value={s.eligible_payments} sub={formatNaira(s.eligible_payment_value)} />
        <StatCard icon={<Wallet size={18} />} label='Total earned' value={formatNaira(s.earned)} />
        <StatCard label='Pending' value={formatNaira(s.pending)} sub='Awaiting review' />
        <StatCard label='Approved' value={formatNaira(s.approved)} sub='Due in a payout' />
        <StatCard label='Paid' value={formatNaira(s.paid)} />
        {Number(s.clawback_outstanding) > 0 && <StatCard label='Adjustments due' value={formatNaira(s.clawback_outstanding)} sub='Deducted from your next payout' alert />}
      </div>
      <p style={{ fontSize: 12, color: gray500, marginTop: -4 }}>
        Attribution lasts {data.programme.attribution_window_days} days from a link visit; commission applies to plan payments for{' '}
        {data.programme.commission_duration_months ? `${data.programme.commission_duration_months} months` : 'as long as the business stays'} after registration.
        Minimum payout {formatNaira(data.programme.min_payout_amount)}, paid {data.programme.payout_schedule}.
      </p>
      <div role='tablist' aria-label='Affiliate sections' style={{ display: 'flex', gap: 6, overflowX: 'auto', margin: '18px 0 12px' }}>
        {tabs.map(([key, label]) => (
          <button key={key} role='tab' aria-selected={tab === key} onClick={() => setTab(key)}
            style={{ padding: '8px 14px', borderRadius: 999, whiteSpace: 'nowrap', border: `1px solid ${tab === key ? tealDeep : theme.gray200}`, background: tab === key ? theme.tealMist : 'white', color: tab === key ? tealDeep : gray600, fontWeight: 700, cursor: 'pointer' }}>
            {label}
          </button>
        ))}
      </div>
      <div role='tabpanel'>
        {tab === 'referrals' && <DataTable rows={data.referrals} columns={referralColumns} pageSize={25}
          empty={<Empty title='No referrals yet' description='Businesses that register through your link or code appear here.' />} />}
        {tab === 'commissions' && <DataTable rows={data.commissions} columns={commissionColumns} pageSize={25}
          empty={<Empty title='No commissions yet' description='A commission is recorded when a referred business pays for a plan and CareHub verifies the payment.' />} />}
        {tab === 'payouts' && <DataTable rows={data.payouts} columns={payoutColumns} pageSize={25}
          empty={<Empty title='No payouts yet' description='Approved commissions are paid out on the programme schedule.' />} />}
        {tab === 'payout' && <PayoutDetailsForm affiliate={a} onSaved={() => { notify('Payout details saved'); reload() }} />}
        {tab === 'agreement' && data.agreement && <AgreementSection data={data} onSigned={onSigned} onStale={reload} onOpen={onOpenAgreement} />}
        {tab === 'support' && <CustomerSupport businessId={null} embedded />}
      </div>
    </>
  )
}

// ── Page ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export default function AffiliatePortal() {
  const [session, setSession] = useState(undefined)
  const [state, setState] = useState({ loading: true, error: null, data: null })
  const toast = useToast()

  useEffect(() => {
    let alive = true
    authClient.auth.getSession().then(({ data }) => { if (alive) setSession(data?.session || null) }).catch(() => alive && setSession(null))
    const { data: { subscription } } = authClient.auth.onAuthStateChange((_event, next) => setSession(next || null))
    return () => { alive = false; subscription.unsubscribe() }
  }, [])

  // The signed agreement open in the preview (view, save as PDF, share, print).
  const [agreement, setAgreement] = useState(null)

  // quiet: a background refresh keeps what is on screen if it fails.
  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const data = await affiliateRepository.myDashboard()
      setState({ loading: false, error: null, data: data && typeof data === 'object' && !Array.isArray(data) ? data : null })
    } catch (err) {
      console.error('[affiliate] dashboard load failed', err?.message)
      if (!quiet) setState({ loading: false, error: readableError(err), data: null })
    }
  }, [])

  useEffect(() => { if (session) load() }, [session, load])

  // A rate or terms change made by CareHub shows when the affiliate comes back to the page, without a reload.
  useEffect(() => {
    if (!session) return undefined
    const refresh = () => { if (document.visibilityState === 'visible') load({ quiet: true }) }
    document.addEventListener('visibilitychange', refresh)
    return () => document.removeEventListener('visibilitychange', refresh)
  }, [session, load])

  const signed = (doc) => {
    toast.show('Agreement signed', { type: 'success' })
    setAgreement(doc)
    load({ quiet: true })
  }
  const openAgreement = async (id) => {
    try { setAgreement(await affiliateRepository.agreement(id)) } catch (err) {
      console.error('[affiliate] agreement load failed', err?.message)
      toast.show(readableError(err), { type: 'error' })
    }
  }

  const signOut = async () => {
    try { await authClient.auth.signOut({ scope: 'local' }) } catch { /* the listener below still resets the page */ }
    setSession(null)
  }

  if (session === undefined) return <Shell><Loading text='Loading…' /></Shell>
  if (!session) return <Shell><SignedOut /><SupportLauncher mode='guest' /></Shell>

  const email = session.user?.email
  const confirmed = !!session.user?.email_confirmed_at
  let body
  if (state.loading && !state.data) body = <Loading text='Loading your affiliate account…' />
  else if (state.error) body = <ErrorState message={state.error} onRetry={() => load()} />
  else if (!state.data) {
    body = confirmed
      ? <ApplicationForm onDone={() => load()} />
      : <Card style={{ padding: 28, maxWidth: 480 }}><VerifyFirst email={email} /></Card>
  } else {
    const a = state.data.affiliate
    const status = meta(AFFILIATE_STATUS, a.status)
    // Approved but never signed: signing is the last step before the link and dashboard open.
    const onboarding = a.status === 'active' && state.data.agreement?.may_refer === false
    body = (
      <>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginBottom: 16 }}>
          <h1 style={{ fontFamily: fontDisplay, fontSize: 'clamp(22px, 3vw, 28px)', color: navy, margin: 0 }}>Hello, {a.full_name}</h1>
          <Pill label={status.label} type={status.tone} />
        </div>
        {a.status === 'pending' && (<>
          <Card style={{ padding: 22 }}>
            <Banner tone='info'>Your application was received on {formatDate(a.applied_at)} and is waiting for review. Once it is approved, you sign the affiliate agreement here and your referral link is activated.</Banner>
            <div style={{ fontSize: 14, color: gray600 }}>Need to ask something? <LifeBuoy size={14} aria-hidden='true' /> Use Help & support below.</div>
            <div style={{ marginTop: 16 }}><CustomerSupport businessId={null} embedded /></div>
          </Card>
          <RateCard data={state.data} style={{ marginTop: 16 }} />
          {state.data.agreement && <TermsReader offer={state.data.agreement.offer} />}
        </>)}
        {a.status === 'rejected' && (<>
          <Banner tone='danger'>Your application was not approved{a.status_reason ? `: ${a.status_reason}` : '.'} You can update it and apply again.</Banner>
          <ApplicationForm initial={a} onDone={() => load()} reapply />
        </>)}
        {onboarding && <AgreementOnboarding data={state.data} onSigned={signed} onStale={() => load({ quiet: true })} />}
        {!onboarding && ['active', 'suspended', 'deactivated'].includes(a.status) && (
          <Dashboard data={state.data} reload={() => load({ quiet: true })} notify={(m) => toast.show(m, { type: 'success' })} onSigned={signed} onOpenAgreement={openAgreement} />
        )}
      </>
    )
  }

  return (
    <Shell onSignOut={signOut} email={email}>
      {body}
      {/* Affiliates also have the full Help & Support tab; the floating chat is the quick way in from any view. */}
      <SupportLauncher businessId={null} />
      <AgreementPreview agreement={agreement} onClose={() => setAgreement(null)} />
      <Toast msg={toast.msg} type={toast.type} />
    </Shell>
  )
}
