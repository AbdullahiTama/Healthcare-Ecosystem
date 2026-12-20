// Healthcare data (docs/carefind/HFR_INTEGRATION.md): the Federal Health Facility Registry sync, registry records and
// their links to CareFind businesses, and the specific verification and insurance-network records that the public
// pages show. Needs the `healthcare_data` permission; every action is checked again and audited by the server.
//
// Registry records are kept apart from CareFind businesses. A link is made only by an admin, after review, and can be
// undone with a reason. Nothing here marks a facility "verified" in general: each record names what was checked.
import { useState } from 'react'
import { Link2, MapPin, RefreshCw, Unlink } from 'lucide-react'
import { Button, DataTable, Empty, Input, Loading, Modal, Pill, Select, StatCard, Textarea } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminFilterBar, AdminPageHeader, FilterPills, Notice, QueryError, RefreshButton, timeAgo, DetailList, DetailRow, DetailHeading } from '../ui'
import { useAdmin } from '../AdminContext.jsx'
import { useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'
import { useDebouncedValue } from '../hooks/useDebouncedValue.js'
import ServerPager from '../components/ServerPager.jsx'

const PAGE_SIZE = 25
const RUN_TONE = { succeeded: 'green', partial: 'amber', failed: 'red', running: 'blue', not_configured: 'gray' }
const RUN_LABEL = { succeeded: 'Succeeded', partial: 'Partial', failed: 'Failed', running: 'Running', not_configured: 'Not configured' }
const FACILITY_FILTERS = [
  { value: 'unlinked', label: 'Not linked' },
  { value: 'linked', label: 'Linked' },
  { value: 'missing_coordinates', label: 'No location' },
  { value: 'incomplete', label: 'Incomplete' },
  { value: 'missing_from_source', label: 'Gone from registry' },
  { value: 'all', label: 'All' },
]
export const VERIFICATION_OPTIONS = [
  { value: 'facility_identity', label: 'Facility identity checked' },
  { value: 'pharmacy_premises', label: 'Pharmacy premises licence checked' },
  { value: 'professional_credential', label: 'Professional credential checked' },
  { value: 'professional_licence', label: 'Professional licence checked' },
  { value: 'nhia_network_listing', label: 'NHIA network listing checked' },
  { value: 'service_availability', label: 'Service availability confirmed' },
  { value: 'provider_claim_approved', label: 'Ownership claim approved' },
]
const LISTING_SOURCES = [
  { value: 'official_list', label: 'Official scheme list' },
  { value: 'insurer_confirmed', label: 'Confirmed by the insurer' },
  { value: 'provider_reported', label: 'Reported by the provider (not checked)' },
]
const INVALIDATE = ['hfr_status', 'list_registry_facilities', 'list_match_candidates']
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const muted = { fontSize: 12, color: theme.textLight }
const fullDate = (iso) => (iso ? new Date(iso).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) : null)

function RunErrors({ run, onClose }) {
  const { data, isLoading, error, refetch } = useAdminQuery('list_sync_errors', { runId: run.id })
  const rows = data?.errors || []
  return (
    <Modal show onClose={onClose} wide title={`Sync problems · ${fullDate(run.started_at)}`} footer={<Button variant="ghost" onClick={onClose} style={{ flex: 1 }}>Close</Button>}>
      {run.error && <Notice tone="danger" title="The run stopped" style={{ marginBottom: 12 }}>{run.error}</Notice>}
      {isLoading && <Loading text="Loading the problems…" />}
      {error && <QueryError error={error} onRetry={refetch} />}
      {!isLoading && !error && !rows.length && <Empty cause="positive" message="No record-level problems were logged for this run." />}
      {!!rows.length && (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
          {rows.map((e) => (
            <li key={e.id} style={{ border: `1px solid ${theme.border}`, borderRadius: theme.radius.sm, padding: 10, fontSize: 13 }}>
              <strong>{e.stage === 'validate' ? 'Record refused' : e.stage === 'fetch' ? 'Registry request failed' : 'Not saved'}</strong>
              {e.external_id && <span style={muted}> · record {e.external_id}</span>}
              {e.page && <span style={muted}> · page {e.page}</span>}
              <div style={{ marginTop: 4 }}>{e.message}</div>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}

function SyncPanel() {
  const { canDo } = useAdmin()
  const { run, isPending } = useAdminMutation()
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('hfr_status', {}, { staleTime: 15_000 })
  const [showRun, setShowRun] = useState(null)
  const integration = data?.integration
  const running = (data?.runs || []).some((r) => r.status === 'running')

  async function sync(resume = false) {
    const result = await run('hfr_run_sync', resume ? { resume: true } : {}, { invalidate: INVALIDATE })
    if (result?.status === 'not_configured') return
    if (result) refetch()
  }

  if (isLoading) return <Loading text="Loading the registry status…" />
  if (error) return <QueryError error={error} onRetry={refetch} />
  if (!data) return null

  const columns = [
    { key: 'started_at', label: 'Started', render: (r) => <span title={fullDate(r.started_at)}>{timeAgo(r.started_at)}</span> },
    { key: 'status', label: 'Result', render: (r) => <Pill label={RUN_LABEL[r.status] || r.status} type={RUN_TONE[r.status] || 'gray'} /> },
    { key: 'trigger', label: 'By', render: (r) => (r.trigger === 'admin' ? 'An admin' : 'Schedule') },
    { key: 'counts', label: 'Records', render: (r) => (r.status === 'not_configured' ? <span style={muted}>No request made</span>
      : <span>{r.records_seen ?? 0} read · {r.inserted ?? 0} new · {r.updated ?? 0} changed · {r.rejected ?? 0} refused</span>) },
    { key: 'details', label: '', render: (r) => (r.status === 'not_configured' ? null
      : <Button variant="ghost" size="sm" onClick={() => setShowRun(r)}>Problems</Button>) },
  ]

  return (
    <section aria-labelledby="hfr-sync-heading" style={{ marginBottom: 28 }}>
      <h2 id="hfr-sync-heading" style={{ fontSize: 17, color: theme.navy, margin: '0 0 12px' }}>Federal Health Facility Registry</h2>
      {!integration?.configured && (
        <Notice tone="warning" title="The registry sync is not configured" style={{ marginBottom: 14 }}>
          No request is made to the registry until the following are in place on the server:
          <ul style={{ margin: '6px 0 0 18px' }}>{(integration?.reasons || []).map((r) => <li key={r}>{r}</li>)}</ul>
          The key is set as a server environment variable and is never shown here. See docs/carefind/HFR_INTEGRATION.md.
        </Notice>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 14 }}>
        <StatCard compact label="Registry records" value={data.counts.active} />
        <StatCard compact label="Linked to CareFind" value={data.counts.linked} />
        <StatCard compact label="Matches to review" value={data.counts.pendingMatches} alert={data.counts.pendingMatches > 0} />
        <StatCard compact label="No location" value={data.counts.missingCoordinates} />
        <StatCard compact label="Gone from registry" value={data.counts.missingFromSource} />
      </div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        {canDo('hfr_run_sync') && (
          <Button variant="primary" leftIcon={<RefreshCw size={15} />} disabled={running || isPending('hfr_run_sync')} onClick={() => sync(false)}>
            {running ? 'A sync is running…' : isPending('hfr_run_sync') ? 'Syncing…' : 'Start a full sync'}
          </Button>
        )}
        {canDo('hfr_run_sync') && data.canResume && !running && (
          <Button variant="outline" disabled={isPending('hfr_run_sync')} onClick={() => sync(true)}>Continue the stopped sync</Button>
        )}
        <span style={muted}>
          {data.lastSuccessfulRun ? `Last complete sync ${timeAgo(data.lastSuccessfulRun.finished_at)}.` : 'No complete sync yet.'}
          {' '}A sync that stops at its time limit can be continued; records are marked “gone from registry” only after a whole pass.
        </span>
        <RefreshButton busy={isFetching} onClick={() => refetch()} />
      </div>
      <DataTable rows={data.runs} columns={columns} empty={<Empty cause="none" message="No sync has been run yet." />} />
      {showRun && <RunErrors run={showRun} onClose={() => setShowRun(null)} />}
    </section>
  )
}

function MatchDialog({ facility, onClose }) {
  const { run, pending } = useAdminMutation()
  const [note, setNote] = useState('')
  const [manualId, setManualId] = useState('')
  const { data, isLoading, error, refetch } = useAdminQuery('suggest_registry_matches', { registryId: facility.id }, { staleTime: 0 })
  const candidates = data?.candidates || []

  async function link(businessId) {
    const ok = await run('link_registry_business', { registryId: facility.id, businessId, note: note.trim() }, { success: 'Linked. The business now shows that it matches an official registry record.', invalidate: INVALIDATE })
    if (ok) onClose()
  }

  return (
    <Modal show onClose={onClose} wide title={`Match “${facility.name}”`} footer={<Button variant="ghost" onClick={onClose} style={{ flex: 1 }}>Close</Button>}>
      <p style={{ fontSize: 13, margin: '0 0 12px' }}>
        Suggestions compare name, location, phone and area. A high score is a reason to check, not proof: open the business and
        confirm it is the same facility before linking.
      </p>
      <DetailList>
        <DetailRow label="Registry record">{facility.name}</DetailRow>
        <DetailRow label="Area">{[facility.lga, facility.state].filter(Boolean).join(', ')}</DetailRow>
        <DetailRow label="Address">{facility.address}</DetailRow>
        <DetailRow label="Phone">{facility.phone}</DetailRow>
      </DetailList>
      <Textarea label="Note for the audit log (optional)" value={note} onChange={setNote} maxLength={500} style={{ marginTop: 12 }} />
      <DetailHeading>Suggested businesses</DetailHeading>
      {isLoading && <Loading text="Looking for likely matches…" />}
      {error && <QueryError error={error} onRetry={refetch} />}
      {!isLoading && !error && !candidates.length && <Empty cause="none" message="No likely match among CareFind businesses in this state." />}
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
        {candidates.map((c) => (
          <li key={c.businessId} style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'space-between', border: `1px solid ${theme.border}`, borderRadius: theme.radius.sm, padding: 10 }}>
            <span>
              <a href={`/business/${c.businessId}`} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 700, color: theme.tealDeep }}>{c.name}</a>
              <span style={{ display: 'block', ...muted }}>Score {Math.round(c.score * 100)}% · {c.reasons.join(', ') || 'similar'}</span>
            </span>
            <Button variant="outline" size="sm" leftIcon={<Link2 size={14} />} disabled={Boolean(pending)} onClick={() => link(c.businessId)}>Link</Button>
          </li>
        ))}
      </ul>
      <DetailHeading>Or link a business by its id</DetailHeading>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <Input label="Business id" value={manualId} onChange={(v) => setManualId(v.trim())} style={{ flex: 1, minWidth: 240 }}
          error={manualId && !UUID_RE.test(manualId) ? 'Paste the business id from its admin page.' : undefined} />
        <Button variant="outline" disabled={!UUID_RE.test(manualId) || Boolean(pending)} onClick={() => link(manualId)}>Link</Button>
      </div>
    </Modal>
  )
}

function ReasonDialog({ title, intro, confirmLabel, action, payload, success, onClose, children, extraValid = true, extra = {} }) {
  const { run, pending } = useAdminMutation()
  const [note, setNote] = useState('')
  async function submit() {
    const ok = await run(action, { ...payload, ...extra, note: note.trim() }, { success, invalidate: INVALIDATE })
    if (ok) onClose()
  }
  return (
    <Modal show onClose={onClose} title={title} footer={(
      <>
        <Button variant="ghost" onClick={onClose} style={{ flex: 1 }}>Cancel</Button>
        <Button variant="primary" disabled={!note.trim() || !extraValid || Boolean(pending)} onClick={submit} style={{ flex: 1 }}>{pending ? 'Saving…' : confirmLabel}</Button>
      </>
    )}>
      <p style={{ fontSize: 13, marginTop: 0 }}>{intro}</p>
      {children}
      <Textarea label="Reason (kept in the audit log)" required value={note} onChange={setNote} maxLength={500} />
    </Modal>
  )
}

function CoordinatesDialog({ facility, onClose }) {
  const [lat, setLat] = useState(facility.latitude ?? '')
  const [lng, setLng] = useState(facility.longitude ?? '')
  const nLat = Number(lat)
  const nLng = Number(lng)
  const valid = lat !== '' && lng !== '' && Number.isFinite(nLat) && Number.isFinite(nLng) && Math.abs(nLat) <= 90 && Math.abs(nLng) <= 180 && !(nLat === 0 && nLng === 0)
  return (
    <ReasonDialog title="Correct the location" confirmLabel="Save location" action="correct_registry_coordinates" payload={{ registryId: facility.id }}
      extra={{ latitude: nLat, longitude: nLng }} extraValid={valid} success="Location corrected. Later syncs keep this correction." onClose={onClose}
      intro="Use a position you have checked (a site visit or the provider's confirmed pin). A corrected location is kept when the registry is synced again.">
      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <Input label="Latitude" value={String(lat)} onChange={setLat} inputMode="decimal" style={{ flex: 1 }} />
        <Input label="Longitude" value={String(lng)} onChange={setLng} inputMode="decimal" style={{ flex: 1 }} />
      </div>
      {!valid && (lat !== '' || lng !== '') && <p role="alert" style={{ color: theme.danger, fontSize: 12.5 }}>Enter a real latitude and longitude.</p>}
    </ReasonDialog>
  )
}

function FacilitiesPanel() {
  const { canDo } = useAdmin()
  const [filter, setFilter] = useState('unlinked')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [dialog, setDialog] = useState(null)
  const term = useDebouncedValue(search.trim())
  const params = { filter, search: term || undefined, page, pageSize: PAGE_SIZE }
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_registry_facilities', params, { keepPrevious: true })
  const rows = data?.facilities || []
  const reset = (fn) => (v) => { fn(v); setPage(1) }

  const columns = [
    { key: 'name', label: 'Registry record', render: (r) => (
      <span><strong>{r.name}</strong><span style={{ display: 'block', ...muted }}>{r.facility_type || 'Type not given'} · {r.external_id}</span></span>
    ) },
    { key: 'area', label: 'Area', render: (r) => [r.lga, r.state].filter(Boolean).join(', ') || <span style={muted}>Not given</span> },
    { key: 'location', label: 'Location', render: (r) => (r.latitude == null ? <Pill label="None" type="amber" /> : <span style={muted}>{r.coordinates_source === 'verified_manual' ? 'Corrected by an admin' : 'From the registry'}</span>) },
    { key: 'link', label: 'CareFind business', render: (r) => (r.business_id ? <a href={`/business/${r.business_id}`} target="_blank" rel="noopener noreferrer">{r.businesses?.name || 'Open'}</a>
      : r.listing_status === 'missing_from_source' ? <Pill label="Gone from registry" type="red" /> : <span style={muted}>Not linked</span>) },
    { key: 'actions', label: '', render: (r) => (
      <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
        {!r.business_id && canDo('link_registry_business') && <Button size="sm" variant="outline" leftIcon={<Link2 size={14} />} onClick={() => setDialog({ type: 'match', facility: r })}>Match</Button>}
        {r.business_id && canDo('unlink_registry_business') && <Button size="sm" variant="ghost" leftIcon={<Unlink size={14} />} onClick={() => setDialog({ type: 'unlink', facility: r })}>Unlink</Button>}
        {canDo('correct_registry_coordinates') && <Button size="sm" variant="ghost" leftIcon={<MapPin size={14} />} onClick={() => setDialog({ type: 'coords', facility: r })}>Location</Button>}
      </span>
    ) },
  ]

  return (
    <section aria-labelledby="registry-records-heading" style={{ marginBottom: 28 }}>
      <h2 id="registry-records-heading" style={{ fontSize: 17, color: theme.navy, margin: '0 0 12px' }}>Registry records</h2>
      <AdminFilterBar search={search} onSearch={reset(setSearch)} searchPlaceholder="Search by facility name" searchLabel="Search registry records">
        <FilterPills label="Registry record filter" value={filter} onChange={reset(setFilter)} options={FACILITY_FILTERS} />
      </AdminFilterBar>
      <DataTable rows={rows} columns={columns} loading={isLoading} onRetry={() => refetch()}
        error={error ? `Registry records could not be loaded. ${error.message}` : null}
        empty={<Empty cause={term || filter !== 'all' ? 'filtered' : 'none'} message={term || filter !== 'all' ? 'No registry records match these filters.' : 'No registry records yet. They appear after the first successful sync.'} />} />
      {!error && <ServerPager page={page} pageSize={PAGE_SIZE} total={data?.total ?? null} shown={rows.length} busy={isFetching} onPageChange={setPage} />}
      {dialog?.type === 'match' && <MatchDialog facility={dialog.facility} onClose={() => setDialog(null)} />}
      {dialog?.type === 'coords' && <CoordinatesDialog facility={dialog.facility} onClose={() => setDialog(null)} />}
      {dialog?.type === 'unlink' && (
        <ReasonDialog title="Unlink from the CareFind business" confirmLabel="Unlink" action="unlink_registry_business" payload={{ registryId: dialog.facility.id }}
          success="Unlinked. The business no longer shows a registry match." onClose={() => setDialog(null)}
          intro={`The business stops showing that it matches the official registry record “${dialog.facility.name}”, and the registry-match verification is revoked.`} />
      )}
    </section>
  )
}

function CandidatesPanel() {
  const { canDo } = useAdmin()
  const { run, pending } = useAdminMutation()
  const [page, setPage] = useState(1)
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_match_candidates', { page, pageSize: PAGE_SIZE }, { keepPrevious: true })
  const rows = data?.candidates || []
  const columns = [
    { key: 'registry', label: 'Registry record', render: (r) => <span><strong>{r.registry_facilities?.name}</strong><span style={{ display: 'block', ...muted }}>{[r.registry_facilities?.lga, r.registry_facilities?.state].filter(Boolean).join(', ')}</span></span> },
    { key: 'business', label: 'CareFind business', render: (r) => <a href={`/business/${r.business_id}`} target="_blank" rel="noopener noreferrer">{r.businesses?.name}</a> },
    { key: 'score', label: 'Why suggested', render: (r) => <span>{Math.round(Number(r.score) * 100)}%<span style={{ display: 'block', ...muted }}>{(r.reasons || []).join(', ')}</span></span> },
    { key: 'actions', label: '', render: (r) => canDo('link_registry_business') && (
      <span style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
        <Button size="sm" variant="outline" disabled={Boolean(pending)} onClick={() => run('link_registry_business', { registryId: r.registry_facility_id, businessId: r.business_id }, { success: 'Linked.', invalidate: INVALIDATE })}>Link</Button>
        <Button size="sm" variant="ghost" disabled={Boolean(pending)} onClick={() => run('reject_match_candidate', { candidateId: r.id }, { success: 'Marked as not the same facility.', invalidate: INVALIDATE })}>Not the same</Button>
      </span>
    ) },
  ]
  return (
    <section aria-labelledby="match-review-heading" style={{ marginBottom: 28 }}>
      <h2 id="match-review-heading" style={{ fontSize: 17, color: theme.navy, margin: '0 0 12px' }}>Matches to review</h2>
      <DataTable rows={rows} columns={columns} loading={isLoading} onRetry={() => refetch()}
        error={error ? `Suggested matches could not be loaded. ${error.message}` : null}
        empty={<Empty cause="positive" message="No suggested matches are waiting for review." />} />
      {!error && <ServerPager page={page} pageSize={PAGE_SIZE} total={data?.total ?? null} shown={rows.length} busy={isFetching} onPageChange={setPage} />}
    </section>
  )
}

function RecordsPanel() {
  const { canDo } = useAdmin()
  const { run, pending } = useAdminMutation()
  const [businessId, setBusinessId] = useState('')
  const [kind, setKind] = useState('facility_identity')
  const [source, setSource] = useState('')
  const [evidence, setEvidence] = useState('')
  const [expires, setExpires] = useState('')
  const [schemeId, setSchemeId] = useState('')
  const [listingSource, setListingSource] = useState('official_list')
  const [listingRef, setListingRef] = useState('')
  const [planName, setPlanName] = useState('')
  const validId = UUID_RE.test(businessId)
  const schemes = useAdminQuery('list_insurance_schemes', {}, { enabled: canDo('list_insurance_schemes') })
  const existing = useAdminQuery('list_facility_verifications', { businessId }, { enabled: validId && canDo('list_facility_verifications') })
  const [revoking, setRevoking] = useState(null)

  async function recordVerification() {
    const ok = await run('record_facility_verification', { businessId, kind, source: source.trim(), evidenceReference: evidence.trim(), expiresAt: expires || undefined },
      { success: 'Verification recorded.', invalidate: ['list_facility_verifications'] })
    if (ok) { setSource(''); setEvidence(''); setExpires('') }
  }
  async function recordListing() {
    const ok = await run('record_insurance_listing', { businessId, schemeId, source: listingSource, sourceReference: listingRef.trim(), planName: planName.trim() },
      { success: 'Insurance listing recorded.', invalidate: [] })
    if (ok) { setListingRef(''); setPlanName('') }
  }

  return (
    <section aria-labelledby="records-heading">
      <h2 id="records-heading" style={{ fontSize: 17, color: theme.navy, margin: '0 0 6px' }}>Verification and insurance records</h2>
      <p style={{ ...muted, fontSize: 13, margin: '0 0 12px' }}>
        Patients see exactly what each record says was checked, by whom and when. Record only what you checked against the named source.
      </p>
      <Input label="Business id" value={businessId} onChange={(v) => setBusinessId(v.trim())} style={{ maxWidth: 420, marginBottom: 14 }}
        error={businessId && !validId ? 'Paste the business id from its admin page.' : undefined} />

      {validId && existing.data && (
        <div style={{ marginBottom: 16 }}>
          <DetailHeading>Records for this business</DetailHeading>
          {!existing.data.verifications.length ? <Empty cause="none" message="No verification records yet." /> : (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
              {existing.data.verifications.map((v) => (
                <li key={v.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', fontSize: 13, border: `1px solid ${theme.border}`, borderRadius: theme.radius.sm, padding: 8 }}>
                  <span>
                    <strong>{VERIFICATION_OPTIONS.find((o) => o.value === v.kind)?.label || v.kind}</strong>
                    <span style={{ display: 'block', ...muted }}>{v.source} · {fullDate(v.verified_at)}{v.expires_at ? ` · until ${fullDate(v.expires_at)}` : ''}</span>
                  </span>
                  {v.status === 'revoked' ? <Pill label="Revoked" type="red" /> : canDo('revoke_facility_verification') && (
                    <Button size="sm" variant="ghost" onClick={() => setRevoking(v)}>Revoke</Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {existing.error && <QueryError error={existing.error} onRetry={existing.refetch} />}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 18 }}>
        {canDo('record_facility_verification') && (
          <fieldset style={{ border: `1px solid ${theme.border}`, borderRadius: theme.radius.md, padding: 14, display: 'grid', gap: 10 }}>
            <legend style={{ fontWeight: 700, padding: '0 6px' }}>Record a check</legend>
            <Select label="What was checked" value={kind} onChange={setKind} options={VERIFICATION_OPTIONS} />
            <Input label="Checked against" placeholder="e.g. PCN premises register" value={source} onChange={setSource} required />
            <Input label="Evidence reference" placeholder="Licence number, letter reference or case id" value={evidence} onChange={setEvidence} required />
            <Input label="Valid until (optional)" type="date" value={expires} onChange={setExpires} />
            <Button variant="primary" disabled={!validId || source.trim().length < 2 || !evidence.trim() || Boolean(pending)} onClick={recordVerification}>Record check</Button>
          </fieldset>
        )}
        {canDo('record_insurance_listing') && (
          <fieldset style={{ border: `1px solid ${theme.border}`, borderRadius: theme.radius.md, padding: 14, display: 'grid', gap: 10 }}>
            <legend style={{ fontWeight: 700, padding: '0 6px' }}>Record an insurance listing</legend>
            {schemes.error && <QueryError error={schemes.error} onRetry={schemes.refetch} />}
            <Select label="Scheme" value={schemeId} onChange={setSchemeId} placeholder="Choose a scheme"
              options={(schemes.data?.schemes || []).filter((s) => s.is_active).map((s) => ({ value: s.id, label: s.name }))} />
            <Input label="Plan (optional)" value={planName} onChange={setPlanName} />
            <Select label="Source" value={listingSource} onChange={setListingSource} options={LISTING_SOURCES} />
            <Input label={listingSource === 'provider_reported' ? 'Reference (optional)' : 'Which list or confirmation'} value={listingRef} onChange={setListingRef} />
            <Button variant="primary" disabled={!validId || !schemeId || (listingSource !== 'provider_reported' && !listingRef.trim()) || Boolean(pending)} onClick={recordListing}>Record listing</Button>
            <span style={muted}>A provider-reported listing is shown as “Provider says they accept”, never as confirmed.</span>
          </fieldset>
        )}
      </div>
      {revoking && (
        <ReasonDialog title="Revoke this record" confirmLabel="Revoke" action="revoke_facility_verification" payload={{ verificationId: revoking.id }}
          success="Record revoked. It no longer shows on the business." onClose={() => setRevoking(null)}
          intro="The record stays in the history but stops showing to patients." />
      )}
    </section>
  )
}

// Phase 12: how often CareFind led to care, and how much of what patients see is confirmed. Counts only.
const METRIC_PERIODS = [{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }]
export function MetricsPanel() {
  const [days, setDays] = useState('30')
  const { data, isLoading, error, refetch } = useAdminQuery('get_healthcare_access_metrics', { days: Number(days) }, { staleTime: 60_000 })
  const c = data?.metrics?.connections
  const q = data?.metrics?.data_quality
  return (
    <section aria-labelledby="hc-metrics" style={{ marginBottom: 24 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
        <h2 id="hc-metrics" style={{ fontSize: 16, margin: 0, color: theme.navy }}>Healthcare connections</h2>
        <FilterPills label="Period" options={METRIC_PERIODS} value={days} onChange={setDays} />
      </div>
      {isLoading && <Loading text="Loading the figures…" />}
      {error && <QueryError error={error} onRetry={refetch} />}
      {data?.unavailable && <Notice tone="info" title="Not available yet">These figures need the healthcare access migration (carefind_20270413).</Notice>}
      {c && q && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
            <StatCard compact label="Successful connections" value={c.successful_connections} />
            <StatCard compact label="Bookings requested" value={c.bookings_requested} />
            <StatCard compact label="Bookings cancelled" value={c.bookings_cancelled} />
            <StatCard compact label="Call taps" value={c.call_taps} />
            <StatCard compact label="WhatsApp taps" value={c.whatsapp_taps} />
          </div>
          <p style={{ ...muted, margin: '8px 0 14px' }}>
            A successful connection is a CareFind booking that the provider marked arrived, checked in or completed. Taps
            record that someone pressed Call or WhatsApp, not that anyone answered, and are not counted as connections.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
            <StatCard compact label="Public listings" value={q.listings} />
            <StatCard compact label="Listings with a confirmed location" value={q.listings_with_confirmed_location} />
            <StatCard compact label="Services listed" value={q.services_listed} />
            <StatCard compact label="Services in the catalogue" value={q.services_in_catalogue} />
            <StatCard compact label="Confirmed and current" value={q.services_confirmed_current} />
            <StatCard compact label="Confirmation expired" value={q.services_confirmation_expired} alert={q.services_confirmation_expired > 0} />
            <StatCard compact label="Services with a price" value={q.services_with_price} />
            <StatCard compact label="Current check records" value={q.verification_records_current} />
          </div>
        </>
      )}
    </section>
  )
}

export default function HealthcareDataSection() {
  const { canDo } = useAdmin()
  return (
    <div>
      <AdminPageHeader title="Healthcare data" subtitle="Official registry records, their links to CareFind businesses, and the specific checks patients are shown." />
      {canDo('get_healthcare_access_metrics') && <MetricsPanel />}
      {canDo('hfr_status') && <SyncPanel />}
      {canDo('list_match_candidates') && <CandidatesPanel />}
      {canDo('list_registry_facilities') && <FacilitiesPanel />}
      <RecordsPanel />
    </div>
  )
}
