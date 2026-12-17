import { useState, useEffect, useCallback, useMemo } from 'react'
import { RefreshCw, FileText, Download, Search, Check, X, ChevronRight, Send } from 'lucide-react'
import { Card, GhostBtn, TealBtn, Sel, Textarea, Pill, Loading, Empty, ErrorState, ConfirmDialog, useToast, Toast } from '../../../components/ui'
import Sheet from '../../../components/ui/Sheet'
import { theme } from '../../../styles/theme'
import { fmtDate } from '../../../lib/utils'
import * as api from '../../../services/supabase'
import { toCsv, recordToCsv, downloadCsv, exportStamp, fileSlug } from '../../../lib/carefindhubExports'
import RecordFields from '../shared/RecordFields'
import { useAuditedExport } from '../shared/AuditedExport'
import { normalizeApplications, filterApplications, applicationSections, applicationRecordFields, typeLabel, APPLICATION_EXPORT_COLUMNS } from './applicationRecords'
import { INVITED, INVITED_LABEL, canInviteToAffiliates, inviteToAffiliates } from './affiliateInvite'

// Admin > Applications: ambassador (agent), online-store and team applications. Every application opens in full
// (applicant, location and selected areas, every answer on the form, review history) and can be exported.
// Approve / Reject keep their existing effects: an approved unified agent application creates the agent row, an
// approved unified online-store application enables the store. Online-store applications from the store flow are
// reviewed in CareFind Admin > Shop, where terms and commission are set, so they are view-only here (this screen used
// to show "approved" for them without changing anything).
// CareHub now recruits through the affiliate programme, so a pending agent application can instead be closed by
// inviting the applicant to it, one at a time or all at once (see affiliateInvite.js).

const STATUS_TONE = { approved: 'green', rejected: 'red', pending: 'amber', [INVITED]: 'blue' }
const statusLabel = (s) => (s === INVITED ? INVITED_LABEL : s)
const TYPES = ['all', 'agent', 'ecommerce', 'team']

async function loadAll(service) {
  const [unified, agentLegacy, ecommerce] = await Promise.all([
    service.getApplications().catch((e) => { console.error('[admin-applications] applications', e); return null }),
    service.getAgentApplications().catch((e) => { console.error('[admin-applications] agent_applications', e); return null }),
    service.sbFetch('ecommerce_applications?select=*&order=created_at.desc&limit=200').catch((e) => { console.error('[admin-applications] ecommerce_applications', e); return null }),
  ])
  const failed = [unified, agentLegacy, ecommerce].filter(r => r === null).length
  return { unified: unified || [], agentLegacy: agentLegacy || [], ecommerce: ecommerce || [], failed }
}

function ApplicationDetail({ app, onClose, onReview, onInvite, busy, requestExport }) {
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  useEffect(() => { setNotes(''); setError('') }, [app?.key])
  if (!app) return null

  const review = async (status) => {
    if (status === 'rejected' && notes.trim().length < 3) { setError('Say why the application is rejected (the applicant may ask).'); return }
    setError('')
    await onReview(app, status, notes.trim())
  }
  const exportOne = () => requestExport({
    exportType: 'admin.application.csv', label: `${typeLabel(app.type).toLowerCase()} application — ${app.name || app.id}`, rowCount: 1,
    run: () => downloadCsv(`application_${fileSlug(app.name)}_${exportStamp()}.csv`, recordToCsv(applicationRecordFields(app))),
  })

  return (
    <Sheet show onClose={onClose} title={app.name || 'Application'} footer={
      <div style={{ display: 'flex', gap: 8, width: '100%', flexWrap: 'wrap' }}>
        {canInviteToAffiliates(app) && (
          <TealBtn disabled={busy} onClick={() => onInvite(app, notes.trim())} style={{ flex: '1 1 100%' }}><Send size={14} aria-hidden="true" /> Invite to the affiliate programme</TealBtn>
        )}
        {app.reviewable && app.status === 'pending' && (
          <>
            <TealBtn disabled={busy} onClick={() => review('approved')} style={{ flex: '1 1 120px' }}><Check size={14} aria-hidden="true" /> Approve</TealBtn>
            <button type="button" disabled={busy} onClick={() => review('rejected')} style={{ flex: '1 1 120px', padding: 10, borderRadius: 12, border: 'none', background: 'var(--red-bg)', color: 'var(--red)', fontWeight: 700, cursor: busy ? 'not-allowed' : 'pointer' }}><X size={14} aria-hidden="true" /> Reject</button>
          </>
        )}
        <GhostBtn onClick={exportOne} style={{ flex: '1 1 120px' }}><Download size={13} style={{ marginRight: 6 }} aria-hidden="true" />Export</GhostBtn>
      </div>
    }>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Pill label={typeLabel(app.type)} type="teal" />
          <Pill label={statusLabel(app.status)} type={STATUS_TONE[app.status] || 'gray'} />
        </div>
        {canInviteToAffiliates(app) && (
          <div style={{ fontSize: 12, color: 'var(--muted)', padding: '10px 12px', background: 'var(--hairline)', borderRadius: 8 }}>
            CareHub now recruits through the affiliate programme. Inviting sends one email that links to the affiliate sign-up page and promises no approval, commission or earnings, then closes this application.
          </div>
        )}
        <RecordFields sections={applicationSections(app)} />
        {!app.reviewable && (
          <div style={{ fontSize: 12, color: 'var(--muted)', padding: '10px 12px', background: 'var(--hairline)', borderRadius: 8 }}>
            Online-store applications are reviewed in CareFind Admin › Shop, where the commission and terms are confirmed.
          </div>
        )}
        {app.reviewable && app.status === 'pending' && (
          <Textarea id="application-review-notes" label="Review notes" rows={3} value={notes} onChange={(v) => { setNotes(v); setError('') }}
            placeholder="Optional for approval; required when rejecting" error={error || undefined} helperText="Saved on the application." />
        )}
      </div>
    </Sheet>
  )
}

export default function ApplicationsPanel({ service = api, businesses = [], inviteEmail }) {
  const { msg, type, show: showToast } = useToast()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadWarning, setLoadWarning] = useState('')
  const [filters, setFilters] = useState({ type: 'all', status: '', search: '' })
  const [selectedKey, setSelectedKey] = useState(null)
  const [busy, setBusy] = useState(false)
  const [confirmInviteAll, setConfirmInviteAll] = useState(false)
  const [inviteProgress, setInviteProgress] = useState(null)
  const { requestExport, exportDialog } = useAuditedExport({ onExported: () => showToast('Export recorded and downloaded.', { type: 'info' }) })
  const businessNames = useMemo(() => new Map((businesses || []).map(b => [b.id, b.name])), [businesses])

  const load = useCallback(async () => {
    setLoading(true)
    const res = await loadAll(service)
    setData(res)
    setLoadWarning(res.failed === 3 ? 'Applications could not be loaded.' : res.failed ? 'Some application sources could not be loaded, so this list may be incomplete.' : '')
    setLoading(false)
  }, [service])
  useEffect(() => { load() }, [load])

  const apps = useMemo(() => (data ? normalizeApplications({ ...data, businessNames }) : []), [data, businessNames])
  const filtered = useMemo(() => filterApplications(apps, filters), [apps, filters])
  const selected = apps.find(a => a.key === selectedKey) || null
  const setFilter = (patch) => setFilters(f => ({ ...f, ...patch }))
  const invitable = useMemo(() => apps.filter(canInviteToAffiliates), [apps])
  const inviteDeps = { service, ...(inviteEmail ? { email: inviteEmail } : {}) }

  const handleInvite = async (app, notes) => {
    if (busy) return
    setBusy(true)
    const r = await inviteToAffiliates(app, notes, inviteDeps)
    if (r.ok) {
      showToast(`Invitation queued for ${app.name || app.email}. The application is closed as ${INVITED_LABEL}.`, { type: 'success' })
      setSelectedKey(null)
    } else {
      console.error('[admin-applications] affiliate invite', { application: app.key, stage: r.stage, error: r.error })
      showToast(r.stage === 'status'
        ? 'The invitation was queued, but the application could not be updated. Try again: the email will not be sent twice.'
        : 'The invitation could not be sent, so the application was left unchanged. ' + r.error, { type: r.stage === 'status' ? 'warning' : 'error' })
    }
    await load()
    setBusy(false)
  }

  // One at a time, so progress is visible and a failure names the applicant. Safe to run again.
  const inviteAll = async () => {
    const list = invitable
    setConfirmInviteAll(false)
    if (busy || !list.length) return
    setBusy(true)
    const failed = []
    for (let i = 0; i < list.length; i++) {
      setInviteProgress({ done: i, total: list.length })
      const r = await inviteToAffiliates(list[i], '', inviteDeps)
      if (!r.ok) {
        failed.push(list[i].name || list[i].email)
        console.error('[admin-applications] affiliate invite', { application: list[i].key, stage: r.stage, error: r.error })
      }
    }
    setInviteProgress(null)
    await load()
    setBusy(false)
    const okCount = list.length - failed.length
    if (!failed.length) showToast(`Invitations queued for all ${okCount} applicants.`, { type: 'success' })
    else showToast(`Invitations queued for ${okCount} of ${list.length}. Not done: ${failed.join(', ')}. Run it again to retry; nobody is emailed twice.`, { type: okCount ? 'warning' : 'error' })
  }

  const handleReview = async (app, status, notes) => {
    if (busy || !app.reviewable) return
    setBusy(true)
    const now = new Date().toISOString()
    try {
      if (app.source === 'agent_applications') {
        await service.reviewAgentApplication(app.id, { status, reviewed_at: now, review_notes: notes || null })
      } else {
        await service.reviewApplication(app.id, { status, reviewed_at: now, review_notes: notes || 'Reviewed in the admin console' })
        if (app.type === 'ecommerce' && status === 'approved' && app.reference) {
          await service.updateBusiness(app.reference, { ecommerce_enabled: true }).catch((e) => { console.error('[admin-applications] enable store', e); showToast('Approved, but the online store could not be enabled. Enable it from Businesses.', { type: 'warning' }) })
        }
        if (app.type === 'agent' && status === 'approved') {
          await service.addAgentRow({ name: app.name || 'Agent', contact_email: app.email, contact_phone: app.phone, status: 'approved_pending_onboarding', city: app.city || '', area: app.areas.join(', ') })
            .catch((e) => { console.error('[admin-applications] create agent', e); showToast('Approved, but the agent record could not be created. Add it under Team › Agents.', { type: 'warning' }) })
        }
      }
      showToast(`Application ${status}.`, { type: 'success' })
      setSelectedKey(null)
      await load()
    } catch (e) {
      console.error('[admin-applications] review failed', e)
      showToast(e?.message?.includes('42501') || /permission/i.test(e?.message || '') ? 'You do not have permission to review applications.' : (e?.message || 'The review could not be saved.'), { type: 'error' })
    }
    setBusy(false)
  }

  const exportList = () => requestExport({
    exportType: 'admin.applications.csv', label: 'applications', rowCount: filtered.length,
    run: () => downloadCsv(`applications_${filters.type}_${exportStamp()}.csv`, toCsv(APPLICATION_EXPORT_COLUMNS, filtered)),
  })

  if (loading && !data) return <Loading text="Loading applications…" />
  if (data && data.failed === 3) return <ErrorState message="Applications could not be loaded." onRetry={load} />

  const countOf = (t) => apps.filter(a => a.type === t).length
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div role="tablist" aria-label="Application type" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {TYPES.map(t => (
          <button key={t} type="button" role="tab" aria-selected={filters.type === t} onClick={() => setFilter({ type: t })}
            style={{ padding: '8px 14px', borderRadius: theme.radius.md, border: 'none', cursor: 'pointer', fontWeight: 700, fontSize: 13, background: filters.type === t ? 'var(--teal)' : 'var(--hairline)', color: filters.type === t ? 'white' : 'var(--muted)' }}>
            {t === 'all' ? `All (${apps.length})` : `${typeLabel(t)} (${countOf(t)})`}
          </button>
        ))}
      </div>
      <Card style={{ padding: 12, background: 'var(--panel)', border: '1px solid var(--border)', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: '1 1 360px', alignItems: 'flex-end' }}>
          <div style={{ position: 'relative', flex: '1 1 220px' }}>
            <Search size={14} aria-hidden="true" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--muted)' }} />
            <input value={filters.search} onChange={e => setFilter({ search: e.target.value })} placeholder="Name, email, phone, city or area" aria-label="Search applications"
              style={{ width: '100%', padding: '9px 12px 9px 30px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--panel)', color: 'var(--fg)', fontSize: 13, boxSizing: 'border-box' }} />
          </div>
          <Sel aria-label="Filter by status" value={filters.status} onChange={v => setFilter({ status: v })} placeholder="Any status" options={[{ value: 'pending', label: 'Pending' }, { value: 'approved', label: 'Approved' }, { value: 'rejected', label: 'Rejected' }, { value: INVITED, label: 'Invited to affiliates' }]} style={{ flex: '1 1 140px' }} />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <GhostBtn onClick={load} disabled={loading}><RefreshCw size={13} style={{ marginRight: 6 }} aria-hidden="true" />Refresh</GhostBtn>
          <GhostBtn onClick={exportList} disabled={filtered.length === 0}><Download size={13} style={{ marginRight: 6 }} aria-hidden="true" />Export</GhostBtn>
        </div>
      </Card>
      {invitable.length > 0 && (
        <Card style={{ padding: 12, background: 'var(--panel)', border: '1px solid var(--border)', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ fontSize: 13, color: 'var(--muted)', flex: '1 1 260px' }}>
            {invitable.length} agent application{invitable.length === 1 ? ' is' : 's are'} waiting. CareHub now recruits through the affiliate programme, so you can invite {invitable.length === 1 ? 'this applicant' : 'these applicants'} to join it instead.
          </div>
          <TealBtn disabled={busy} onClick={() => setConfirmInviteAll(true)} style={{ flex: '0 1 auto' }}>
            <Send size={13} aria-hidden="true" /> {inviteProgress ? `Inviting ${inviteProgress.done + 1} of ${inviteProgress.total}…` : `Invite all ${invitable.length} to affiliates`}
          </TealBtn>
          <span role="status" aria-live="polite" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
            {inviteProgress ? `Inviting ${inviteProgress.done + 1} of ${inviteProgress.total}` : ''}
          </span>
        </Card>
      )}
      {loadWarning && <div role="alert" style={{ fontSize: 12, color: 'var(--amber)', fontWeight: 600 }}>{loadWarning}</div>}

      {filtered.length === 0 ? (
        <Empty icon={<FileText size={28} />} message={apps.length ? 'No applications match these filters.' : 'No applications yet. Every application needs an explicit admin review; nothing is approved automatically.'} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {filtered.map(a => (
            <button key={a.key} type="button" onClick={() => setSelectedKey(a.key)} aria-label={`Open ${typeLabel(a.type)} application from ${a.name || 'an applicant'}`}
              style={{ textAlign: 'left', width: '100%', padding: 14, borderRadius: 12, border: '1px solid var(--border)', background: 'var(--panel)', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 800, fontSize: 14, color: 'var(--fg)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name || 'Unnamed applicant'}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>{typeLabel(a.type)} · {fmtDate(a.submittedAt)}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {[a.email, [a.city, a.state].filter(Boolean).join(', '), a.areas.length ? `${a.areas.length} area${a.areas.length === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ')}
                </div>
              </div>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <Pill label={statusLabel(a.status)} type={STATUS_TONE[a.status] || 'gray'} />
                <ChevronRight size={14} aria-hidden="true" style={{ color: 'var(--muted)' }} />
              </span>
            </button>
          ))}
        </div>
      )}

      <ApplicationDetail app={selected} onClose={() => setSelectedKey(null)} onReview={handleReview} onInvite={handleInvite} busy={busy} requestExport={requestExport} />
      <ConfirmDialog show={confirmInviteAll} onClose={() => setConfirmInviteAll(false)} onConfirm={inviteAll} danger={false}
        title="Invite these applicants to the affiliate programme?" confirmLabel={`Send ${invitable.length} invitation${invitable.length === 1 ? '' : 's'}`}
        consequence={
          <>
            <p style={{ margin: '0 0 8px' }}>Each applicant below gets one email. It thanks them, explains that CareHub no longer recruits territory agents, and links to the affiliate sign-up page. Their application is then closed as {INVITED_LABEL}.</p>
            <p style={{ margin: '0 0 8px' }}>The email promises no approval, commission rate or earnings. Anyone who signs up still applies and is reviewed under Affiliates.</p>
            <ul style={{ margin: 0, paddingLeft: 18, maxHeight: 180, overflowY: 'auto' }}>
              {invitable.map(a => <li key={a.key}>{a.name || 'Unnamed applicant'} · {a.email}</li>)}
            </ul>
          </>
        } />
      {exportDialog}
      <Toast msg={msg} type={type} />
    </div>
  )
}
