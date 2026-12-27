import { useState, useEffect } from 'react'
import { ArrowLeft, Microscope, RefreshCw, AlertTriangle, TestTube } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Inp, Sel, Textarea, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState, useToast, Toast } from '../../../components/ui'
import { Pager } from '@care-ecosystem/design-system/components/ui'
import { hospitalRepository } from '../repositories'
import { hospitalErrorMessage } from '../services'
import {
  labWorklist, labLine, flagPreview, resultValues, commentsFrom, rangeLabel, pickRange, lifecycleFrom, nextSteps, criticalAlerts, specimenFrom,
  suggestedSpecimen, labRows, LAB_VIEWS, LAB_QUEUE_VIEWS, FLAG_LABEL, FLAG_TONE, LINE_STATUS_LABEL, LINE_STATUS_TONE, SPECIMEN_STATUS_LABEL,
} from '../services/results'
import { useLoad, Tabs, sectionTitle, muted, grid, localNow } from '../nursing/shared'
import PatientThread from './PatientThread'
import { ReportDocuments } from './ReportDocuments'
import { diagnosticsRepository } from '../../diagnostics/repository'
import DiagnosticFiles from '../../diagnostics/DiagnosticFiles'
import ReferralStatus from '../../diagnostics/ReferralStatus'
import { filterQueue, isLate, referralText, BILLING_LABEL, BILLING_TONE } from '../../diagnostics/service'
import { printSpecimenLabel } from '../../diagnostics/specimenLabel'

// The hospital laboratory (carehub_20270216): queues for pending orders, specimens, processing, validation and
// release; per request, the patient's context, specimen collection, receipt and rejection, result entry per component
// (the database works out the flag; it is shown before saving), validation by an authorised member, release, and
// amendments with a reason; open critical results with the record of contact. The steps a hospital uses are its own
// (Hospital Setup › Laboratory workflow). docs/architecture/Hospital-Laboratory.md

const { navy, border, gray500, danger } = theme
const fmtTime = (t) => String(t || '').replace('T', ' ').slice(0, 16)

export function FlagPill({ flag }) {
  if (!flag) return null
  return <Pill label={FLAG_LABEL[flag] || flag} type={FLAG_TONE[flag] || 'gray'} />
}

export default function LabWorkspace({ businessId, staffName, repository = hospitalRepository, diagnostics = diagnosticsRepository }) {
  const toast = useToast()
  const [filter, setFilter] = useState({ text: '', priority: '', billing: '' })
  const show = (m, o) => toast.show(m, o)
  const [view, setView] = useState('pending')
  const [opened, setOpened] = useState(null) // { id, extra }
  const [page, setPage] = useState({ at: 0, size: 25 })
  const [search, setSearch] = useState('') // the text once typing pauses
  // Critical results past the hospital's time are escalated whenever the laboratory opens its worklist.
  useEffect(() => {
    if (!businessId) return
    repository.escalateCriticalAlerts(businessId).catch((e) => console.warn('[Lab] escalation check failed', e?.message || e))
  }, [businessId, repository])
  useEffect(() => { const t = setTimeout(() => setSearch(filter.text.trim()), 300); return () => clearTimeout(t) }, [filter.text])
  // The database splits, narrows, counts and pages the queue (carehub_20270438). Before it, the last days' orders are read
  // whole and narrowed here.
  const all = page.size === 'all'
  const asked = JSON.stringify([businessId, view, search, filter.priority, filter.billing, page])
  const queue = useLoad(async () => ({ asked, ...((await diagnostics.labQueue({ businessId, view, text: search, priority: filter.priority, billing: filter.billing,
    limit: all ? null : page.size, offset: all ? 0 : page.at * page.size })) || { missing: true }) }), asked, { label: 'Lab', enabled: !!businessId })
  const inBrowser = !!queue.data?.missing
  const list = useLoad(() => repository.labWorklist(businessId), businessId, { label: 'Lab', enabled: !!businessId && inBrowser })
  // References, accession numbers, due times and payment (carehub_20270436). The queue works without them.
  const extras = useLoad(() => diagnostics.labExtras(businessId), businessId, { label: 'Lab', enabled: !!businessId && inBrowser })
  const extra = extras.data || {}
  const searching = !!(filter.text.trim() || filter.priority || filter.billing)
  const views = inBrowser ? LAB_VIEWS : LAB_QUEUE_VIEWS
  const shown = inBrowser ? list : { ...queue, status: queue.status === 'ready' && queue.data.asked !== asked ? 'loading' : queue.status }
  const rows = shown.status !== 'ready' ? [] : inBrowser ? filterQueue(labWorklist(list.data, view), extra, filter) : labRows(queue.data.rows)
  const total = inBrowser || shown.status !== 'ready' ? 0 : queue.data.total
  // The last request of the last page was dealt with: go to the page that is now the last.
  useEffect(() => { if (total > 0 && !all && page.at * page.size >= total) setPage((p) => ({ ...p, at: Math.ceil(total / p.size) - 1 })) }, [total, all, page])
  const first = () => setPage((p) => ({ ...p, at: 0 }))
  const setF = (k) => (v) => { setFilter((f) => ({ ...f, [k]: v })); first() }
  const reload = () => { queue.reload(); if (inBrowser) { list.reload(); extras.reload() } }
  const openRow = (r) => setOpened({ id: r.id, extra: r.extra })
  // A scanned label types the accession number and presses Enter: the request opens, whichever queue it is in.
  async function openScanned(e) {
    e.preventDefault()
    const q = filter.text.trim().toLowerCase()
    if (!q) return
    let found = rows
    if (inBrowser) found = [...Object.keys(extra).map((id) => ({ id, extra: extra[id] })), ...rows]
    else {
      try { found = labRows((await diagnostics.labQueue({ businessId, view: null, text: q, limit: 50 }))?.rows) } catch (err) {
        console.error('[Lab] search failed', err)
        show(hospitalErrorMessage(err, 'Could not search. Check your connection and try again.'), { type: 'error' })
        return
      }
    }
    const exact = found.find((r) => [r.extra.reference, ...(r.extra.accessions || [])].some((v) => String(v || '').toLowerCase() === q))
    const candidates = inBrowser ? rows : found
    if (exact) openRow(exact)
    else if (candidates.length === 1) openRow(candidates[0])
    else show(candidates.length ? 'More than one request matches; choose one.' : `No request matches${inBrowser ? ' in this queue' : ''}.`, { type: 'warning' })
  }
  const counts = inBrowser ? Object.fromEntries(LAB_VIEWS.map((v) => [v.key, labWorklist(list.data, v.key).length])) : queue.data?.counts
  const charges = inBrowser ? Object.values(extra).some((x) => x.billing && x.billing !== 'none') : queue.data?.charges

  if (opened) {
    return (
      <>
        <RequestView requestId={opened.id} extra={opened.extra} diagnostics={diagnostics} repository={repository} businessId={businessId} staffName={staffName} toast={show}
          onBack={() => { setOpened(null); reload() }} />
        <Toast msg={toast.msg} type={toast.type} />
      </>
    )
  }
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 900, color: navy, margin: 0 }}>Laboratory</h1>
          <div style={muted}>Tests ordered by doctors · signed in as <strong>{staffName}</strong></div>
        </div>
        <GhostBtn onClick={reload}><RefreshCw size={13} aria-hidden='true' /> Refresh</GhostBtn>
      </div>
      <CriticalPanel businessId={businessId} repository={repository} toast={show} />
      <Tabs tabs={views.map((v) => ({ ...v, count: counts ? counts[v.key] || 0 : null }))} value={view} onChange={(v) => { setView(v); first() }} label='Laboratory queues' idPrefix='lab' />
      <form onSubmit={openScanned} role='search' aria-label='Search this queue' style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 12 }}>
        <Inp id='lab-q' label='Search or scan a label' value={filter.text} onChange={setF('text')} placeholder='Name, visit, test or sample number' style={{ flex: '2 1 220px' }} />
        <Sel id='lab-priority' label='Priority' value={filter.priority} onChange={setF('priority')} placeholder='All' options={[{ value: 'urgent', label: 'Urgent' }, { value: 'routine', label: 'Routine' }]} style={{ flex: '1 1 120px' }} />
        {charges && (
          <Sel id='lab-billing' label='Payment' value={filter.billing} onChange={setF('billing')} placeholder='All' options={Object.entries(BILLING_LABEL).map(([value, label]) => ({ value, label }))} style={{ flex: '1 1 120px' }} />
        )}
      </form>
      <div role='tabpanel' id='lab-panel' aria-labelledby={`lab-tab-${view}`}>
        {shown.status === 'loading' && <Loading />}
        {shown.status === 'error' && <ErrorState message={shown.error} onRetry={reload} />}
        {shown.status === 'ready' && rows.length === 0 && <Empty icon={<Microscope size={40} />} message={searching ? 'No request in this queue matches your search.' : `Nothing in ${views.find((v) => v.key === view)?.label.toLowerCase()}`} cause={searching ? 'filtered' : 'none'} />}
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
          {rows.map((r) => (
            <li key={r.id}>
              <Card style={{ padding: '14px 16px', border: `1px solid ${r.priority === 'urgent' ? danger : border}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontWeight: 800, color: navy }}>{r.patientName} <span style={muted}>{r.regNo}</span></div>
                    <div style={muted}>Requested by {r.requestedBy || 'a doctor'}{r.department ? ` · ${r.department}` : ''} · {fmtTime(r.createdAt)}{r.extra.reference ? ` · ${r.extra.reference}` : ''}</div>
                    {referralText(r.extra) && <div style={muted}>Referred by {referralText(r.extra)}</div>}
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                      {r.items.map((i) => <Pill key={i.id} label={`${i.name}: ${LINE_STATUS_LABEL[i.status] || i.status}${i.critical ? ' (critical)' : ''}`} type={i.critical ? 'red' : LINE_STATUS_TONE[i.status] || 'gray'} />)}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    {isLate(r.extra) && <Pill label='Past its time' type='red' />}
                    {BILLING_LABEL[r.extra.billing] && <Pill label={BILLING_LABEL[r.extra.billing]} type={BILLING_TONE[r.extra.billing]} />}
                    {r.priority === 'urgent' && <Pill label='Urgent' type='red' />}
                    <TealBtn onClick={() => openRow(r)} aria-label={`Open the tests for ${r.patientName}`}>Open</TealBtn>
                  </div>
                </div>
              </Card>
            </li>
          ))}
        </ul>
        {rows.length > 0 && ['done', 'cancelled'].includes(view) && !inBrowser && <div style={{ ...muted, marginTop: 8 }}>The last 90 days. Earlier results are on the patient's record.</div>}
        <Pager total={total} page={page.at} size={page.size} onPageChange={(at) => setPage((p) => ({ ...p, at }))} onSizeChange={(size, at) => setPage({ size, at })} />
      </div>
      <Toast msg={toast.msg} type={toast.type} />
    </div>
  )
}

/** Open and escalated critical results, with the record of contact (the laboratory phones the clinician). */
export function CriticalPanel({ businessId, repository, toast, title = 'Critical results not yet acknowledged' }) {
  const load = useLoad(() => repository.criticalAlerts(businessId), businessId, { label: 'Critical', enabled: !!businessId })
  const [notes, setNotes] = useState({})
  const [busy, setBusy] = useState('')
  const alerts = criticalAlerts(load.data)
  if (load.status === 'error') return <div role='alert' style={{ ...muted, color: danger, margin: '10px 0' }}>Critical results could not be loaded. {load.error}</div>
  if (!alerts.length) return null
  async function contact(a) {
    const note = (notes[a.id] || '').trim()
    if (!note) { toast('Enter who was contacted and how.', { type: 'warning' }); return }
    setBusy(a.id)
    try {
      await repository.recordCriticalContact({ alertId: a.id, note })
      setNotes((n) => ({ ...n, [a.id]: '' }))
      toast('Contact recorded.')
      await load.reload()
    } catch (e) {
      console.error('[Critical] contact not recorded', e)
      toast(hospitalErrorMessage(e, 'Could not record it. Nothing was saved; please try again.'), { type: 'error' })
    }
    setBusy('')
  }
  return (
    <Card style={{ padding: '12px 16px', margin: '12px 0', border: `2px solid ${danger}` }} aria-label={title} role='region'>
      <div style={{ ...sectionTitle, display: 'flex', alignItems: 'center', gap: 6, color: danger }}><AlertTriangle size={16} aria-hidden='true' /> {title} ({alerts.length})</div>
      <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', display: 'grid', gap: 8 }}>
        {alerts.map((a) => (
          <li key={a.id} style={{ padding: '8px 10px', borderRadius: theme.radius.md, border: `1px solid ${border}` }} aria-busy={busy === a.id}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <strong style={{ color: navy }}>{a.patientName}</strong> <span style={muted}>{a.regNo}</span> · {a.test}
              {a.status === 'escalated' && <Pill label={`Escalated (level ${a.level})`} type='red' />}
              {a.overdue && <Pill label='Overdue' type='red' />}
              {a.mine && <Pill label='Your patient' type='purple' />}
            </div>
            <div style={muted}>For {a.notifyName || 'the requesting doctor'}{a.dueAt ? ` · acknowledge by ${fmtTime(a.dueAt)}` : ''}</div>
            {a.events.length > 0 && <div style={muted}>{a.events.map((e) => `${e.event}${e.note ? `: ${e.note}` : ''}${e.by ? ` (${e.by})` : ''}`).join(' · ')}</div>}
            <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap', marginTop: 4 }}>
              <div style={{ flex: '1 1 220px' }}><Inp id={`contact-${a.id}`} label='Contact made (who, how, when)' value={notes[a.id] || ''} onChange={(v) => setNotes((n) => ({ ...n, [a.id]: v }))} /></div>
              <GhostBtn onClick={() => contact(a)} disabled={busy === a.id}>Record contact</GhostBtn>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function RequestView({ requestId, extra, diagnostics, repository, businessId, staffName, toast, onBack }) {
  const load = useLoad(() => repository.labRequestDetail(requestId), requestId, { label: 'Lab' })
  const [selected, setSelected] = useState([])
  const [busy, setBusy] = useState(false)
  const [collect, setCollect] = useState(null) // { type, at, site }
  const [validationNote, setValidationNote] = useState('')
  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const d = load.data || {}
  const lc = lifecycleFrom(d.lifecycle)
  const patient = { sex: d.patient?.sex || null, ageYears: d.patient?.age_years != null ? Number(d.patient.age_years) : null }
  const lines = (d.items || []).map(labLine)
  const specimens = (d.specimens || []).map(specimenFrom)
  const detailed = lines.some((l) => l.files != null) // carehub_20270438: the site, the condition and files are kept
  const steps = Object.fromEntries(lines.map((l) => [l.id, nextSteps(l, lc)]))
  const pick = (action) => lines.filter((l) => selected.includes(l.id) && steps[l.id][action] && !(action === 'validate' && blockedFromValidating(l)))
  const blockedFromValidating = (l) => !d.can_validate || (lc.validatorMustDiffer && l.resultedById && l.resultedById === d.me)

  async function run(fn, done) {
    setBusy(true)
    try { const r = await fn(); toast(typeof done === 'function' ? done(r) : done); setSelected([]); setCollect(null); await load.reload() } catch (e) {
      console.error('[Lab] action failed', e)
      toast(hospitalErrorMessage(e, 'Could not save. Nothing was changed; please try again.'), { type: 'error' })
    }
    setBusy(false)
  }
  const ids = (action) => pick(action).map((l) => l.id)
  function startCollect() {
    setCollect({ type: suggestedSpecimen(pick('collect')), at: localNow(), site: '' })
  }
  function saveCollect() {
    if (!collect.type.trim()) { toast('Enter the specimen type.', { type: 'warning' }); return }
    run(() => repository.collectSpecimen({ itemIds: ids('collect'), specimenType: collect.type.trim(), collectedAt: new Date(collect.at).toISOString(), site: collect.site.trim() || null }),
      (r) => `Specimen ${r?.accession_no || ''} recorded. Label it with this number.`)
  }

  const workflow = [lc.requireAcceptance && 'acceptance', lc.requireSpecimen && 'a received specimen', lc.processingStep && 'processing',
    'validation', lc.releaseOnValidation ? 'release on validation' : 'release'].filter(Boolean).join(' → ')

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
        <GhostBtn onClick={onBack} aria-label='Back to the queues'><ArrowLeft size={16} aria-hidden='true' /></GhostBtn>
        <h1 style={{ fontSize: 18, fontWeight: 900, color: navy, margin: 0 }}>{d.patient?.full_name || 'Patient'} <span style={muted}>{d.patient?.reg_no}</span></h1>
        {d.request?.priority === 'urgent' && <Pill label='Urgent' type='red' />}
      </div>

      <Card style={{ padding: '12px 16px', marginBottom: 12 }} aria-label='Patient context'>
        <div style={grid(170)}>
          {[['Sex', patient.sex || 'Not recorded'], ['Age', patient.ageYears != null ? `${Math.floor(patient.ageYears)} years` : 'Not recorded'],
            ['Visit', [d.patient?.encounter_type, d.patient?.department].filter(Boolean).join(' · ') || '—'],
            ['Requested by', d.request?.requested_by || '—'], ['Requesting department', d.request?.department || '—'], ['Requested at', fmtTime(d.request?.created_at)]].map(([k, v]) => (
            <div key={k}><div style={{ fontSize: 11, color: gray500, fontWeight: 700 }}>{k}</div><div style={{ fontSize: 13, color: navy, fontWeight: 600 }}>{v}</div></div>
          ))}
        </div>
        {d.request?.notes && <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: theme.radius.sm, background: theme.warningBg, fontSize: 13 }}><strong>Doctor's notes:</strong> {d.request.notes}</div>}
        {(!patient.sex || patient.ageYears == null) && <div style={{ ...muted, marginTop: 6 }}>Ranges for a particular sex or age are not applied while the patient's {!patient.sex ? 'sex' : 'date of birth'} is not recorded.</div>}
        <div style={{ ...muted, marginTop: 6 }}>This hospital's workflow: {workflow}.{!d.can_validate ? ' Your role does not validate results here.' : ''}{lc.validatorMustDiffer ? ' Results are validated by someone other than the person who entered them.' : ''}</div>
      </Card>

      <ReferralStatus extra={extra} toast={toast} repository={diagnostics} />

      {specimens.length > 0 && <SpecimenPanel detailed={detailed} specimens={specimens} patientName={d.patient?.full_name} regNo={d.patient?.reg_no} repository={repository} toast={toast} onChanged={load.reload} />}

      <Card style={{ padding: '10px 16px', marginBottom: 12, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }} aria-label='Actions on the selected tests' aria-busy={busy}>
        <div style={{ ...muted, flex: '1 1 200px' }}>Select tests, then act on them together.</div>
        {pick('accept').length > 0 && <GhostBtn onClick={() => run(() => repository.acceptLabItems(ids('accept')), 'Accepted.')} disabled={busy}>Accept ({pick('accept').length})</GhostBtn>}
        {pick('collect').length > 0 && !collect && <GhostBtn onClick={startCollect} disabled={busy}><TestTube size={13} aria-hidden='true' /> Collect specimen ({pick('collect').length})</GhostBtn>}
        {pick('process').length > 0 && <GhostBtn onClick={() => run(() => repository.startLabProcessing(ids('process')), 'Processing started.')} disabled={busy}>Start processing ({pick('process').length})</GhostBtn>}
        {pick('validate').length > 0 && <TealBtn onClick={() => run(() => repository.validateLabResults(ids('validate'), validationNote.trim() || null),
          (r) => (r?.released ? (r.critical ? 'Validated and released. A critical result: the doctor has been alerted.' : 'Validated and released.') : 'Validated. Release when ready.'))} disabled={busy}>Validate ({pick('validate').length})</TealBtn>}
        {pick('release').length > 0 && <TealBtn onClick={() => run(() => repository.releaseLabResults(ids('release')),
          (r) => (r?.critical ? 'Released. A critical result: the doctor has been alerted.' : 'Released to the doctor.'))} disabled={busy}>Release ({pick('release').length})</TealBtn>}
        {pick('validate').length > 0 && <div style={{ flex: '1 1 100%' }}><Inp id='validation-note' label='Validation note (optional)' value={validationNote} onChange={setValidationNote} /></div>}
        {collect && (
          <div style={{ flex: '1 1 100%', display: 'grid', gap: 8 }}>
            <div style={grid(180)}>
              <Inp id='collect-type' label='Specimen type *' value={collect.type} onChange={(v) => setCollect((c) => ({ ...c, type: v }))} placeholder='e.g. Blood' />
              <Inp id='collect-at' label='Collected at' type='datetime-local' value={collect.at} onChange={(v) => setCollect((c) => ({ ...c, at: v }))} />
              {detailed && <Inp id='collect-site' label='Collected from' value={collect.site} onChange={(v) => setCollect((c) => ({ ...c, site: v }))} placeholder='e.g. Left arm; Ward 2' maxLength={120} />}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <TealBtn onClick={saveCollect} disabled={busy}>Record collection</TealBtn>
              <GhostBtn onClick={() => setCollect(null)} disabled={busy}>Back</GhostBtn>
            </div>
          </div>
        )}
      </Card>

      <div style={{ display: 'grid', gap: 12 }}>
        {lines.map((l) => (
          <LineCard key={l.id} line={l} steps={steps[l.id]} patient={patient} diagnostics={diagnostics} repository={repository} toast={toast} onChanged={load.reload}
            selected={selected.includes(l.id)} onSelect={(on) => setSelected((s) => (on ? [...s, l.id] : s.filter((x) => x !== l.id)))}
            validateBlocked={l.status === 'completed' && blockedFromValidating(l)} />
        ))}
      </div>

      {(d.events || []).length > 0 && (
        <details style={{ margin: '12px 0' }}>
          <summary style={{ fontSize: 13, color: navy, fontWeight: 700, cursor: 'pointer' }}>Order trail ({d.events.length})</summary>
          <ol style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12, color: gray500 }}>
            {d.events.map((e, i) => (
              <li key={i}>{fmtTime(e.at)} · {e.event === 'status' ? `${lines.find((l) => l.id === e.item_id)?.name || 'Test'}: ${e.from ? `${LINE_STATUS_LABEL[e.from] || e.from} → ` : ''}${LINE_STATUS_LABEL[e.to] || e.to}`
                : e.event.replace(/_/g, ' ')}{e.note ? ` (${e.note})` : ''}{e.by ? ` · ${e.by}` : ''}</li>
            ))}
          </ol>
        </details>
      )}
      {lines.some((l) => l.version > 0) && (
        <div style={{ marginTop: 12 }}>
          <LabDocuments requestId={requestId} patientId={d.patient?.encounter_id} repository={repository} toast={toast} />
        </div>
      )}
      <div style={{ marginTop: 12 }}>
        <PatientThread patientId={d.patient?.encounter_id} businessId={businessId} senderName={staffName} senderRole='Lab Technician' department='Laboratory' toast={toast} />
      </div>
    </div>
  )
}

/** The request's issued report documents (carehub_20270217); the laboratory can issue one for released results. */
function LabDocuments({ requestId, patientId, repository, toast }) {
  const load = useLoad(() => repository.issuedReports({ patientId }), `${requestId}/${patientId}`, { label: 'Lab', enabled: !!patientId })
  if (load.status === 'loading') return <div style={muted}>Loading report documents…</div>
  if (load.status === 'error') return <div role='alert' style={muted}>Report documents could not be loaded. {load.error}</div>
  const docs = (load.data || []).filter((x) => x.subject_id === requestId)
  return (
    <ReportDocuments docs={docs} repository={repository} toast={toast} canIssue={!docs.some((x) => !x.superseded)}
      onIssue={async () => { await repository.issueReport({ subjectType: 'lab_request', subjectId: requestId }); await load.reload() }} />
  )
}

function SpecimenPanel({ specimens, detailed, patientName, regNo, repository, toast, onChanged }) {
  const [rejecting, setRejecting] = useState(null) // { id, reason }
  const [receiving, setReceiving] = useState(null) // { id, condition }
  const [busy, setBusy] = useState(false)
  async function run(fn, done) {
    setBusy(true)
    try { await fn(); toast(done); setRejecting(null); setReceiving(null); await onChanged() } catch (e) {
      console.error('[Lab] specimen action failed', e)
      toast(hospitalErrorMessage(e, 'Could not save. Nothing was changed; please try again.'), { type: 'error' })
    }
    setBusy(false)
  }
  return (
    <Card style={{ padding: '12px 16px', marginBottom: 12 }} aria-label='Specimens' aria-busy={busy}>
      <div style={sectionTitle}>Specimens</div>
      <ul style={{ listStyle: 'none', padding: 0, margin: '6px 0 0', display: 'grid', gap: 6 }}>
        {specimens.map((s) => (
          <li key={s.id} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '6px 0', borderTop: `1px solid ${border}` }}>
            <strong style={{ color: navy }}>{s.accession}</strong> · {s.type}
            <Pill label={SPECIMEN_STATUS_LABEL[s.status] || s.status} type={s.status === 'received' ? 'green' : s.status === 'rejected' ? 'red' : 'amber'} />
            <span style={muted}>Collected {fmtTime(s.collectedAt)} by {s.collectedBy || '—'}{s.site ? ` from ${s.site}` : ''}{s.receivedAt ? ` · received ${fmtTime(s.receivedAt)} by ${s.receivedBy}` : ''}{s.condition ? ` · condition: ${s.condition}` : ''}
              {s.status === 'rejected' ? ` · rejected by ${s.rejectedBy}: ${s.rejectionReason}` : ''}</span>
            {s.status !== 'rejected' && <GhostBtn aria-label={`Print the label of ${s.accession}`} onClick={() => printSpecimenLabel({ accession: s.accession, type: s.type, collectedAt: fmtTime(s.collectedAt), patientName, regNo })
              .catch((e) => { console.error('[Lab] label not printed', e); toast('The label could not be prepared. Please try again.', { type: 'error' }) })}>Print label</GhostBtn>}
            {s.status === 'collected' && receiving?.id !== s.id && <GhostBtn onClick={() => (detailed ? (setRejecting(null), setReceiving({ id: s.id, condition: 'Good' })) : run(() => repository.receiveSpecimen(s.id), 'Specimen received.'))} disabled={busy}>Receive</GhostBtn>}
            {s.status !== 'rejected' && rejecting?.id !== s.id && <GhostBtn onClick={() => { setReceiving(null); setRejecting({ id: s.id, reason: '' }) }} disabled={busy}>Reject</GhostBtn>}
            {receiving?.id === s.id && (
              <div style={{ flex: '1 1 100%', display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 220px' }}><Inp id={`condition-${s.id}`} label='Condition of the sample' value={receiving.condition} onChange={(v) => setReceiving((r) => ({ ...r, condition: v }))} placeholder='e.g. Good; slightly haemolysed' maxLength={120} /></div>
                <TealBtn onClick={() => run(() => repository.receiveSpecimen(s.id, receiving.condition.trim() || null), 'Specimen received.')} disabled={busy}>Record receipt</TealBtn>
                <GhostBtn onClick={() => setReceiving(null)} disabled={busy}>Back</GhostBtn>
              </div>
            )}
            {rejecting?.id === s.id && (
              <div style={{ flex: '1 1 100%', display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 220px' }}><Inp id={`reject-${s.id}`} label='Reason for rejecting *' value={rejecting.reason} onChange={(v) => setRejecting((r) => ({ ...r, reason: v }))} placeholder='e.g. Haemolysed; unlabelled' /></div>
                <TealBtn onClick={() => (rejecting.reason.trim() ? run(() => repository.rejectSpecimen({ specimenId: s.id, reason: rejecting.reason.trim() }), 'Specimen rejected; its tests wait for a new sample.') : toast('Enter the reason for rejecting the specimen.', { type: 'warning' }))} disabled={busy}>Reject specimen</TealBtn>
                <GhostBtn onClick={() => setRejecting(null)} disabled={busy}>Back</GhostBtn>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  )
}

function LineCard({ line, steps, patient, diagnostics, repository, toast, onChanged, selected, onSelect, validateBlocked }) {
  const [mode, setMode] = useState(null) // 'enter' | 'cancel' | null
  const [form, setForm] = useState({})
  const [comments, setComments] = useState({})
  const [comment, setComment] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const def = line.definition
  const editing = mode === 'enter' || (mode === null && steps.enter && !line.latest)
  const needsReason = line.status !== 'collected' && line.status !== 'processing' && line.status !== 'requested' && line.status !== 'accepted'
  const selectable = steps.accept || steps.collect || steps.process || (steps.validate && !validateBlocked) || steps.release

  function startEdit() {
    const f = {}; const c = {}
    for (const v of line.latest?.values || []) { f[line.catalogued ? v.code : 'result'] = v.value; if (v.comment) c[line.catalogued ? v.code : 'result'] = v.comment }
    if (!line.catalogued && line.latest?.values?.[0]?.unit) f.unit = line.latest.values[0].unit
    setForm(f); setComments(c); setComment(line.latest?.comment || ''); setReason(''); setMode('enter')
  }
  async function save() {
    const { values, problem } = resultValues(line.catalogued ? def : null, form)
    if (problem) { toast(problem, { type: 'warning' }); return }
    if (needsReason && !reason.trim()) { toast(steps.amend ? 'Enter the reason for amending a released result.' : 'Enter the reason for changing the results entered.', { type: 'warning' }); return }
    setBusy(true)
    try {
      const cm = commentsFrom(line.catalogued ? def : null, comments)
      await repository.recordLabResults({ itemId: line.id, values, reason: needsReason ? reason.trim() : null, comment: comment.trim() || null, comments: Object.keys(cm).length ? cm : null })
      toast(steps.amend ? 'Amended. Validate and release it again; the doctor keeps the released result meanwhile.' : 'Saved as completed. It is released only after validation.')
      setMode(null)
      await onChanged()
    } catch (e) {
      console.error('[Lab] results not saved', e)
      toast(hospitalErrorMessage(e, 'Could not save the results. Nothing was saved; please try again.'), { type: 'error' })
    }
    setBusy(false)
  }
  async function cancel() {
    if (!reason.trim()) { toast('Enter why this test cannot be done.', { type: 'warning' }); return }
    setBusy(true)
    try {
      await repository.cancelLabItem({ itemId: line.id, reason: reason.trim() })
      toast('Recorded as not done; the doctor can see why.')
      setMode(null)
      await onChanged()
    } catch (e) {
      console.error('[Lab] cancel failed', e)
      toast(hospitalErrorMessage(e, 'Could not record it. Nothing was changed; please try again.'), { type: 'error' })
    }
    setBusy(false)
  }

  return (
    <Card style={{ padding: '14px 16px', border: `1px solid ${line.critical ? danger : border}` }} aria-busy={busy} aria-label={line.name}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minHeight: 44 }}>
          <input type='checkbox' checked={selected} disabled={!selectable} onChange={(e) => onSelect(e.target.checked)} aria-label={`Select ${line.name}`}
            style={{ width: 18, height: 18, accentColor: theme.tealDeep }} />
          <span style={sectionTitle}>{line.name}</span>
        </label>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {!line.catalogued && <Pill label='Not in the catalogue' type='gray' />}
          {line.pendingAmendment && <Pill label='Amendment waiting' type='purple' />}
          {line.critical && <Pill label='Critical' type='red' />}
          <Pill label={LINE_STATUS_LABEL[line.status] || line.status} type={LINE_STATUS_TONE[line.status] || 'gray'} />
        </div>
      </div>
      {line.specimen && <div style={muted}>Specimen {line.specimen.accession} · {line.specimen.type} · {SPECIMEN_STATUS_LABEL[line.specimen.status] || line.specimen.status}</div>}
      {line.status === 'cancelled' && <div style={muted}>Not done: {line.cancelReason} ({line.cancelledBy})</div>}
      {validateBlocked && <div style={muted}>Another member must validate this.</div>}

      {line.latest && !editing && <ValuesTable entry={line.latest} />}
      {line.latest && !editing && (
        <div style={muted}>Entered by {line.latest.by}{line.latest.reason ? ` · ${line.latest.reason}` : ''}{line.validatedBy && ['validated', 'released', 'reviewed'].includes(line.status) ? ` · validated by ${line.validatedBy}` : ''}
          {line.releasedBy && ['released', 'reviewed'].includes(line.status) ? ` · released by ${line.releasedBy}` : ''}{line.reviewedBy && line.status === 'reviewed' ? ` · reviewed by ${line.reviewedBy}` : ''}</div>
      )}
      {line.earlier.length > 0 && (
        <details style={{ marginTop: 6 }}>
          <summary style={{ fontSize: 12, color: gray500, cursor: 'pointer' }}>Earlier entries ({line.earlier.length})</summary>
          {line.earlier.map((e) => <div key={e.entryNo} style={{ marginTop: 6 }}><ValuesTable entry={e} /><div style={muted}>Entry {e.entryNo} by {e.by}{e.reason ? ` · ${e.reason}` : ''}</div></div>)}
        </details>
      )}

      {line.files != null && <DiagnosticFiles kind='lab' subjectId={line.id} title='Files' of={line.name} toast={toast} repository={diagnostics}
        canAdd={!['validated', 'released', 'reviewed', 'cancelled'].includes(line.status)} />}

      {editing && (
        <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
          {line.catalogued ? (
            <div style={grid(200)}>
              {(def?.components || []).map((c) => {
                const flag = flagPreview(c, form[c.code], patient)
                const range = c.kind === 'numeric' ? pickRange(c.ranges, patient.sex, patient.ageYears) : null
                const id = `res-${line.id}-${c.code}`
                return (
                  <div key={c.code}>
                    {c.kind === 'choice'
                      ? <Sel id={id} label={c.label} value={form[c.code] || ''} onChange={(v) => setForm((f) => ({ ...f, [c.code]: v }))} options={(c.choices || []).map((x) => x.value)} placeholder='Choose…' />
                      : c.kind === 'text'
                        ? <Textarea id={id} label={c.label} value={form[c.code] || ''} onChange={(v) => setForm((f) => ({ ...f, [c.code]: v }))} rows={2} />
                        : <Inp id={id} label={`${c.label}${c.unit ? ` (${c.unit})` : ''}`} value={form[c.code] || ''} onChange={(v) => setForm((f) => ({ ...f, [c.code]: v }))} inputMode='decimal'
                            helperText={range ? `Range: ${rangeLabel(range, c.unit)}` : 'No reference range applies: not flagged.'} />}
                    <div aria-live='polite' style={{ minHeight: 22, marginTop: 2 }}><FlagPill flag={flag} /></div>
                    <Inp id={`${id}-comment`} label={`Comment on ${c.label}`} value={comments[c.code] || ''} onChange={(v) => setComments((x) => ({ ...x, [c.code]: v }))} />
                  </div>
                )
              })}
            </div>
          ) : (
            <div style={grid(180)}>
              <Textarea id={`res-${line.id}-result`} label='Result *' value={form.result || ''} onChange={(v) => setForm((f) => ({ ...f, result: v }))} rows={2} />
              <Inp id={`res-${line.id}-unit`} label='Unit' value={form.unit || ''} onChange={(v) => setForm((f) => ({ ...f, unit: v }))} />
            </div>
          )}
          <Inp id={`res-${line.id}-comment`} label='Comment on the result' value={comment} onChange={setComment} />
          {needsReason && <Inp id={`res-${line.id}-reason`} label={steps.amend ? 'Reason for the amendment *' : 'Reason for the change *'} value={reason} onChange={setReason} />}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <TealBtn onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save results'}</TealBtn>
            {line.latest && <GhostBtn onClick={() => setMode(null)} disabled={busy}>Back</GhostBtn>}
            {steps.cancel && <GhostBtn onClick={() => { setReason(''); setMode('cancel') }} disabled={busy}>Cannot be done</GhostBtn>}
          </div>
        </div>
      )}

      {mode === 'cancel' && (
        <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
          <Inp id={`cancel-${line.id}`} label='Why this test cannot be done *' value={reason} onChange={setReason} placeholder='e.g. Test not offered; patient left' />
          <div style={{ display: 'flex', gap: 8 }}>
            <TealBtn onClick={cancel} disabled={busy}>Record as not done</TealBtn>
            <GhostBtn onClick={() => setMode(null)} disabled={busy}>Back</GhostBtn>
          </div>
        </div>
      )}

      {!editing && mode !== 'cancel' && line.status !== 'cancelled' && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          {steps.change && <GhostBtn onClick={startEdit}>Change results</GhostBtn>}
          {steps.amend && <GhostBtn onClick={startEdit}>Amend</GhostBtn>}
          {steps.cancel && <GhostBtn onClick={() => { setReason(''); setMode('cancel') }}>Cannot be done</GhostBtn>}
        </div>
      )}
    </Card>
  )
}

export function ValuesTable({ entry }) {
  return (
    <div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, marginTop: 8 }}>
        <thead><tr style={{ textAlign: 'left', color: gray500, fontSize: 11 }}><th scope='col'>Component</th><th scope='col'>Result</th><th scope='col'>Range applied</th><th scope='col'>Flag</th></tr></thead>
        <tbody>
          {entry.values.map((v) => (
            <tr key={v.code} style={{ borderTop: `1px solid ${border}` }}>
              <td style={{ padding: '4px 6px 4px 0' }}>{v.label}</td>
              <td style={{ padding: '4px 6px 4px 0', fontWeight: 700, color: navy }}>{v.value}{v.unit ? ` ${v.unit}` : ''}{v.comment ? <div style={{ fontWeight: 400, fontSize: 12, color: gray500 }}>{v.comment}</div> : null}</td>
              <td style={{ padding: '4px 6px 4px 0', color: gray500 }}>{v.kind === 'numeric' ? (rangeLabel(v.range, v.unit) || 'None') : '—'}</td>
              <td style={{ padding: '4px 0' }}><FlagPill flag={v.flag} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      {entry.comment && <div style={{ fontSize: 12, color: navy, marginTop: 4 }}><strong>Comment:</strong> {entry.comment}</div>}
    </div>
  )
}
