// My referrals (/care/referrals): basic referral navigation (prompt 8.3). A patient notes a referral (what it is for,
// who referred them, when), finds a provider who can deliver it through CareFind search, records where they went and
// how it ended. Signed-in only (RequireAuth).
//
// Privacy: everything here is private to the patient (care_referrals, RLS). CareFind does not send a referral or any
// note to a provider: this is navigation, not clinical referral exchange, which needs a consent model CareHub does
// not have yet. The page says so where the patient types.
import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ClipboardList, Search } from 'lucide-react'
import { useAuth } from '../../providers/AuthContext'
import { theme } from '../../styles/theme'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useHeaderIdentity } from '../../hooks/useHeaderIdentity'
import AppShell from '../../components/layout/AppShell.jsx'
import BottomNav from '../../components/BottomNav.jsx'
import { Button, CardSkeleton, ConfirmDialog, Empty, ErrorState, Input, Select, Textarea } from '../../components/ui'
import { businessPath } from '../../lib/seo/slugs.js'
import ListingPicker from './components/ListingPicker.jsx'
import {
  referralsRepository as defaultRepository, REFERRAL_STATUSES, REFERRAL_STATUS_LABEL, OPEN_STATUSES,
  findProviderPath, referralServiceName,
} from './repositories/referralsRepository.js'

const PRIVACY = 'Only you can see this. CareFind does not send it to any provider.'
const today = () => new Date().toISOString().slice(0, 10)
const blankForm = () => ({ serviceId: '', serviceText: '', referredBy: { businessId: null, name: '' }, referredOn: today(), privateNote: '' })
const formatDate = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '')

export default function Referrals({ repository = defaultRepository }) {
  const { user } = useAuth()
  const { myUsername, myAvatar, unreadNotifs } = useHeaderIdentity(user)
  const { isMobile } = useBreakpoint()
  const PageRegion = isMobile ? 'main' : 'div'
  const q = useQuery({ queryKey: ['careReferrals', user?.id], queryFn: () => repository.list(user.id), enabled: Boolean(user?.id) })
  const catalogue = useQuery({ queryKey: ['careReferralCatalogue'], queryFn: () => repository.catalogue(), staleTime: 3600000 })
  const [adding, setAdding] = useState(false)
  const [message, setMessage] = useState(null)
  const search = useCallback((text) => repository.searchListings(text), [repository])
  const rows = q.data?.referrals || []
  const open = rows.filter((r) => OPEN_STATUSES.has(r.status))
  const closed = rows.filter((r) => !OPEN_STATUSES.has(r.status))
  const done = (text) => { setMessage(text); q.refetch() }

  const body = (
    <PageRegion style={{ maxWidth: 720, margin: '0 auto', padding: isMobile ? '18px 14px 96px' : '24px 20px 48px', fontFamily: theme.fontFamily }}>
      <h1 style={{ fontSize: isMobile ? 22 : 26, margin: '0 0 4px', color: theme.navy }}>My referrals</h1>
      <p style={muted}>
        Keep track of a referral and find a provider who can see you for it. {PRIVACY}
      </p>
      <p style={muted}>If you need urgent care, do not wait: <Link to="/emergency">get emergency help</Link>.</p>
      <div role="status" aria-live="polite" style={{ minHeight: 4 }}>{message && <p style={{ ...muted, color: theme.tealDeep, fontWeight: 700 }}>{message}</p>}</div>

      {q.isLoading && <div aria-busy="true"><CardSkeleton /><CardSkeleton /></div>}
      {q.isError && <ErrorState message="Your referrals could not be loaded." onRetry={() => q.refetch()} />}
      {q.data?.unavailable && <p role="note" style={{ ...muted, marginTop: 12 }}>Keeping referrals is not switched on yet.</p>}

      {q.data && !q.data.unavailable && (
        <>
          {adding
            ? <ReferralForm repository={repository} catalogue={catalogue.data} search={search}
                onCancel={() => setAdding(false)} onSaved={() => { setAdding(false); done('Referral saved.') }} />
            : <div style={{ margin: '14px 0' }}><Button onClick={() => { setAdding(true); setMessage(null) }}>Add a referral</Button></div>}

          {rows.length === 0 && !adding && (
            <Empty icon={<ClipboardList size={40} color={theme.gray300} strokeWidth={1.5} />} cause="none"
              message="No referrals yet. If a doctor or facility referred you elsewhere, add it here to find a provider and keep track." />
          )}
          {open.length > 0 && <ReferralList title="In progress" rows={open} repository={repository} search={search} onChanged={done} />}
          {closed.length > 0 && <ReferralList title="Finished" rows={closed} repository={repository} search={search} onChanged={done} />}
        </>
      )}
    </PageRegion>
  )
  if (isMobile) return <>{body}<BottomNav /></>
  return <AppShell user={user} myUsername={myUsername} myAvatar={myAvatar} unreadNotifs={unreadNotifs}>{body}</AppShell>
}

function ReferralForm({ repository, catalogue, search, onCancel, onSaved }) {
  const [f, setF] = useState(blankForm)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const set = (k) => (v) => { setF((d) => ({ ...d, [k]: v })); setError(null) }
  const options = (catalogue || []).map((s) => ({ value: s.id, label: s.name }))

  async function submit(e) {
    e.preventDefault()
    if (!f.serviceId && f.serviceText.trim().length < 2) { setError('Say what you were referred for.'); return }
    if (f.referredOn > today()) { setError('The referral date cannot be in the future.'); return }
    setBusy(true)
    try {
      const r = await repository.create({
        serviceId: f.serviceId || null, serviceText: f.serviceText,
        referredByBusinessId: f.referredBy.businessId, referredByName: f.referredBy.name,
        referredOn: f.referredOn, privateNote: f.privateNote,
      })
      if (r.unavailable) { setError('Keeping referrals is not switched on yet.'); return }
      onSaved()
    } catch (err) {
      setError(err?.message || 'The referral could not be saved. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} aria-label="Add a referral" style={{ ...card, display: 'grid', gap: 12, margin: '14px 0' }}>
      <h2 style={{ margin: 0, fontSize: 17, color: theme.navy }}>Add a referral</h2>
      {options.length > 0 && (
        <Select label="Referred for" value={f.serviceId} onChange={set('serviceId')} options={options} placeholder="Choose a service, or type it below" />
      )}
      {!f.serviceId && (
        <Input label={options.length ? 'Or describe it' : 'Referred for'} value={f.serviceText} onChange={set('serviceText')} maxLength={200}
          placeholder="e.g. Ultrasound scan" />
      )}
      <ListingPicker label="Who referred you (optional)" helperText="A doctor, clinic or hospital. Type a name; pick a CareFind listing if it appears."
        value={f.referredBy} onChange={set('referredBy')} search={search} />
      <Input label="Date of referral" type="date" value={f.referredOn} onChange={set('referredOn')} max={today()} />
      <Textarea label="Private note (optional)" value={f.privateNote} onChange={set('privateNote')} maxLength={1000} rows={3}
        helperText={PRIVACY} />
      {error && <p role="alert" style={{ margin: 0, color: theme.danger, fontSize: 13 }}>{error}</p>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save referral'}</Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>
      </div>
    </form>
  )
}

function ReferralList({ title, rows, repository, search, onChanged }) {
  return (
    <section aria-label={title} style={{ marginTop: 18 }}>
      <h2 style={{ fontSize: 15, color: theme.textMid, margin: '0 0 8px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{title}</h2>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }}>
        {rows.map((r) => <li key={r.id}><ReferralCard referral={r} repository={repository} search={search} onChanged={onChanged} /></li>)}
      </ul>
    </section>
  )
}

function ReferralCard({ referral: r, repository, search, onChanged }) {
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [draft, setDraft] = useState(null)
  const service = referralServiceName(r)
  const referredBy = r.referredBy?.name || r.referred_by_name || (r.referred_by_business_id ? 'A listing no longer on CareFind' : null)
  const receivingName = r.receiving?.name || r.receiving_name || (r.receiving_business_id ? 'A listing no longer on CareFind' : null)

  const startEdit = () => {
    setDraft({
      status: r.status,
      receiving: { businessId: r.receiving_business_id || null, name: r.receiving?.name || r.receiving_name || '' },
      outcomeNote: r.outcome_note || '',
      privateNote: r.private_note || '',
    })
    setError(null)
    setEditing(true)
  }

  async function run(fn, doneText) {
    setBusy(true)
    setError(null)
    try {
      const res = await fn()
      if (res?.unavailable) { setError('Keeping referrals is not switched on yet.'); return }
      setEditing(false)
      onChanged(doneText)
    } catch (err) {
      setError(err?.message || 'That did not work. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const save = () => run(() => repository.update(r.id, {
    status: draft.status,
    receivingBusinessId: draft.receiving.businessId, receivingName: draft.receiving.name,
    outcomeNote: draft.outcomeNote, privateNote: draft.privateNote,
  }), 'Referral updated.')

  return (
    <article aria-label={`Referral for ${service}`} style={card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'baseline' }}>
        <h3 style={{ margin: 0, fontSize: 16, color: theme.navy }}>{service}</h3>
        <span style={pill}>{REFERRAL_STATUS_LABEL[r.status] || r.status}</span>
      </div>
      <p style={muted}>
        {formatDate(r.referred_on)}
        {referredBy && <> · Referred by {r.referredBy ? <Link to={businessPath(r.referredBy)}>{referredBy}</Link> : referredBy}</>}
      </p>
      {receivingName && (
        <p style={muted}>Going to: {r.receiving ? <Link to={businessPath(r.receiving)}>{receivingName}</Link> : receivingName}</p>
      )}
      {r.outcome_note && <p style={muted}>Outcome: {r.outcome_note}</p>}
      {r.private_note && <p style={{ ...muted, fontStyle: 'italic' }}>Note: {r.private_note}</p>}

      {!editing && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          {OPEN_STATUSES.has(r.status) && (
            <Link to={findProviderPath(r)} style={actionLink}><Search size={15} aria-hidden="true" /> Find a provider for {service}</Link>
          )}
          <Button size="sm" variant="secondary" onClick={startEdit}>Update</Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>Delete</Button>
        </div>
      )}

      {editing && draft && (
        <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
          <Select label="Status" value={draft.status} onChange={(v) => setDraft((d) => ({ ...d, status: v }))} options={REFERRAL_STATUSES} placeholder="Choose…" />
          <ListingPicker label="Where you are going (optional)" helperText="Type a name; pick a CareFind listing if it appears."
            value={draft.receiving} onChange={(v) => setDraft((d) => ({ ...d, receiving: v }))} search={search} />
          <Textarea label="Outcome (optional)" value={draft.outcomeNote} onChange={(v) => setDraft((d) => ({ ...d, outcomeNote: v }))} maxLength={1000} rows={2}
            helperText={PRIVACY} />
          <Textarea label="Private note (optional)" value={draft.privateNote} onChange={(v) => setDraft((d) => ({ ...d, privateNote: v }))} maxLength={1000} rows={2} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button size="sm" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={busy}>Cancel</Button>
          </div>
        </div>
      )}
      {error && <p role="alert" style={{ margin: '8px 0 0', color: theme.danger, fontSize: 13 }}>{error}</p>}
      <ConfirmDialog show={confirmDelete} onClose={() => setConfirmDelete(false)} busy={busy} title="Delete this referral?"
        consequence="It is removed from your list. This cannot be undone."
        onConfirm={() => run(() => repository.remove(r.id), 'Referral deleted.').finally(() => setConfirmDelete(false))} />
    </article>
  )
}

const muted = { margin: '4px 0 0', fontSize: 13, color: '#4B5B55', lineHeight: 1.5 }
const card = { padding: 14, border: `1px solid ${theme.border}`, borderRadius: 14, background: '#fff' }
const pill = { fontSize: 12, fontWeight: 700, color: theme.tealDeep, background: '#E8F5F1', borderRadius: 999, padding: '3px 10px' }
const actionLink = { display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 4px', color: theme.tealDeep, fontWeight: 700, textDecoration: 'none', fontSize: 13.5 }
