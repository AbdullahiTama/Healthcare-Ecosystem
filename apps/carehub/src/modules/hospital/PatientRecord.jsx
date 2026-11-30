import { Fragment, useState, useEffect, useCallback, useRef } from 'react'
import { Search as SearchIcon, UserCheck, Clock, ClipboardList, FileText, AlertTriangle, Users, FolderOpen, ArrowLeft, Pill as PillIcon, Microscope } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, SectionHead, Inp, Sel, Textarea, TealBtn, GhostBtn, Loading, Empty, ErrorState, Pill, useToast, Toast } from '../../components/ui'
import { hospitalRepository } from './repositories'
import { hospitalErrorMessage, clinicianOptions, VISIT_STATUS_LABEL } from './services'
import {
  timelineEntries, timelineKinds, TIMELINE_KIND, encounterRows, documentRows, documentProblem, amendmentProblem, NOTE_TYPES,
  allergyRows, SEVERITIES, CRITICALITIES, ALLERGY_STATUS_LABEL, duplicateRows, recordSections,
} from './services/record'
import { medicationRows } from './services/pharmacy'
import { labLine, scanFrom } from './services/results'
import { ValuesTable } from './results/LabWorkspace'
import { ReportView } from './results/ImagingWorkspace'
import { VisitDocuments } from './results/ResultsReview'

// Patient Records (Hospital Model: patient and encounter foundation, carehub_20270212). Find a patient, confirm who
// they are, then their longitudinal record at this hospital: a clinical context panel, the typed timeline, their
// visits with routing, signed clinical documents with amendments, allergies, and (for reception and the owner) the
// review of possible duplicate records. Each part is offered only to the modules that may read it, and the database
// filters again. docs/architecture/Hospital-Patient-and-Encounter-Foundation.md

const { navy, gray500, gray400, gray600, border, tealDeep, tealMist, danger, dangerBg, warning } = theme
const panelText = { fontSize: '12px', color: gray500 }
const heading = { fontSize: '15px', fontWeight: 800, color: navy }

/** Loads with fn() whenever key changes: { status: loading | error | ready, data, error, reload }. */
function useLoad(fn, key, enabled = true) {
  const [state, setState] = useState({ status: enabled ? 'loading' : 'ready', data: null, error: '' })
  const fnRef = useRef(fn)
  fnRef.current = fn
  const reload = useCallback(async () => {
    if (!enabled) return
    setState((s) => ({ ...s, status: s.data ? s.status : 'loading' }))
    try {
      setState({ status: 'ready', data: await fnRef.current(), error: '' })
    } catch (e) {
      console.error('[PatientRecord] load failed', e)
      setState({ status: 'error', data: null, error: hospitalErrorMessage(e, 'Could not load this part of the record. Check your connection and try again.') })
    }
  }, [enabled])
  useEffect(() => { reload() }, [key, reload])
  return { ...state, reload }
}

export default function PatientRecord({ brand, role, modules = [], repository = hospitalRepository }) {
  const businessId = brand?.id
  const sections = recordSections(modules, { isOwner: role === 'Owner' })
  const toast = useToast()
  const [candidate, setCandidate] = useState(null) // a search result awaiting identity confirmation
  const [patient, setPatient] = useState(null) // the confirmed patient

  if (!businessId) return <Empty icon={<FolderOpen size={40} />} message='Choose a hospital first.' />
  if (!sections.timeline) return <Empty icon={<FolderOpen size={40} />} message='Patient records are for the hospital’s clinical staff.' />

  return (
    <div>
      <SectionHead title='Patient Records' sub='Find a patient, confirm who they are, and see their record at this hospital.' />
      {patient
        ? <RecordView key={patient.client_id} patient={patient} businessId={businessId} sections={sections} repository={repository} toast={toast.show}
            onClose={() => { setPatient(null); setCandidate(null) }} />
        : candidate
          ? <IdentityConfirm candidate={candidate} onConfirm={() => setPatient(candidate)} onBack={() => setCandidate(null)} />
          : <PatientSearch businessId={businessId} repository={repository} onPick={setCandidate} />}
      <Toast msg={toast.msg} type={toast.type} actionLabel={toast.actionLabel} onAction={toast.onAction} />
    </div>
  )
}

function PatientSearch({ businessId, repository, onPick }) {
  const [query, setQuery] = useState('')
  const [state, setState] = useState({ status: 'idle', rows: [], error: '' })
  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) { setState({ status: 'idle', rows: [], error: '' }); return undefined }
    let live = true
    setState((s) => ({ ...s, status: 'searching' }))
    const t = setTimeout(async () => {
      try {
        const rows = await repository.searchPatients(businessId, q)
        if (live) setState({ status: 'done', rows: rows || [], error: '' })
      } catch (e) {
        console.error('[PatientRecord] search failed', e)
        if (live) setState({ status: 'error', rows: [], error: hospitalErrorMessage(e, 'Could not search patients. Check your connection and try again.') })
      }
    }, 300)
    return () => { live = false; clearTimeout(t) }
  }, [query, businessId, repository])

  return (
    <Card style={{ padding: '16px 20px' }}>
      <label htmlFor='record-search' style={{ display: 'block', ...heading, fontSize: '13px', marginBottom: '6px' }}>Find a patient</label>
      <div style={{ position: 'relative' }}>
        <SearchIcon size={15} aria-hidden='true' style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: gray400 }} />
        <input id='record-search' type='search' value={query} onChange={(e) => setQuery(e.target.value)} placeholder='Name, phone number or registration number' autoComplete='off'
          style={{ width: '100%', minHeight: '44px', padding: '10px 12px 10px 34px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '14px', boxSizing: 'border-box', color: navy, fontFamily: theme.fontFamily }} />
      </div>
      <div aria-live='polite' style={{ marginTop: '10px' }}>
        {state.status === 'idle' && <div style={panelText}>Type at least two letters or four digits.</div>}
        {state.status === 'searching' && <div style={panelText}>Searching…</div>}
        {state.status === 'error' && <div role='alert' style={{ fontSize: '12px', color: danger }}>{state.error}</div>}
        {state.status === 'done' && state.rows.length === 0 && <div style={panelText}>No patient of this hospital matches.</div>}
        {state.status === 'done' && state.rows.length > 0 && (
          <ul aria-label='Matching patients' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {state.rows.map((p) => (
              <li key={p.client_id}>
                <button type='button' onClick={() => onPick(p)}
                  style={{ width: '100%', minHeight: '44px', textAlign: 'left', padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', cursor: 'pointer', fontFamily: theme.fontFamily }}>
                  <span style={{ fontWeight: 700, fontSize: '13px', color: navy }}>{p.full_name}</span>
                  <span style={{ fontSize: '12px', color: gray500 }}>
                    {' · '}{[p.phone, p.date_of_birth && 'DOB ' + p.date_of_birth, p.last_reg_no, `${p.visits || 0} visit${p.visits === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}
                  </span>
                  {p.open_status && <span style={{ marginLeft: 8 }}><Pill label={VISIT_STATUS_LABEL[p.open_status] || p.open_status} type='teal' /></span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  )
}

function IdentityConfirm({ candidate, onConfirm, onBack }) {
  const rows = [
    ['Full name', candidate.full_name], ['Date of birth', candidate.date_of_birth || 'Not recorded'], ['Gender', candidate.gender || 'Not recorded'],
    ['Phone', candidate.phone || 'Not recorded'], ['Last registration no.', candidate.last_reg_no || 'None'],
    ['Last visit', candidate.last_visit ? String(candidate.last_visit).slice(0, 10) : 'None'],
  ]
  return (
    <Card style={{ padding: '16px 20px' }}>
      <div style={heading}>Confirm the patient’s identity</div>
      <div style={{ ...panelText, margin: '4px 0 12px' }}>Check at least two of these with the patient (for example name and date of birth) before opening the record.</div>
      <dl style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, max-content) 1fr', gap: '6px 16px', margin: 0, fontSize: '13px' }}>
        {rows.map(([k, v]) => (<Fragment key={k}><dt style={{ color: gray500 }}>{k}</dt><dd style={{ margin: 0, color: navy, fontWeight: 600 }}>{v}</dd></Fragment>))}
      </dl>
      <div style={{ display: 'flex', gap: '10px', marginTop: '16px', flexWrap: 'wrap' }}>
        <TealBtn onClick={onConfirm}><UserCheck size={14} aria-hidden='true' /> Identity confirmed: open record</TealBtn>
        <GhostBtn onClick={onBack}>Not this patient</GhostBtn>
      </div>
    </Card>
  )
}

const TABS = [
  { key: 'timeline', label: 'Timeline', icon: Clock, needs: 'timeline' },
  { key: 'visits', label: 'Visits', icon: ClipboardList, needs: 'encounters' },
  { key: 'documents', label: 'Documents', icon: FileText, needs: 'documents' },
  { key: 'allergies', label: 'Allergies', icon: AlertTriangle, needs: 'allergies' },
  { key: 'medications', label: 'Medicines', icon: PillIcon, needs: 'medications' },
  { key: 'results', label: 'Results', icon: Microscope, needs: 'results' },
  { key: 'duplicates', label: 'Possible duplicates', icon: Users, needs: 'duplicates' },
]

function RecordView({ patient, businessId, sections, repository, toast, onClose }) {
  const tabs = TABS.filter((t) => sections[t.needs])
  const [tab, setTab] = useState(tabs[0]?.key)
  const tabRefs = useRef({})
  const clientId = patient.client_id
  const visits = useLoad(async () => encounterRows(await repository.patientEncounters(clientId)), clientId)
  const allergies = useLoad(async () => allergyRows(await repository.patientAllergies(clientId)), clientId, sections.allergies)
  const openVisit = (visits.data || []).find((v) => v.open) || null

  function onTabKey(e, i) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length].key
    setTab(next)
    tabRefs.current[next]?.focus()
  }

  return (
    <div>
      <GhostBtn onClick={onClose}><ArrowLeft size={14} aria-hidden='true' /> Find another patient</GhostBtn>
      <ContextPanel patient={patient} visits={visits} openVisit={openVisit} allergies={allergies} showAllergies={sections.allergies} />
      <div role='tablist' aria-label='Patient record sections' style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '16px 0' }}>
        {tabs.map((t, i) => {
          const Icon = t.icon
          const active = tab === t.key
          return (
            <button key={t.key} type='button' role='tab' id={`pr-tab-${t.key}`} aria-selected={active} aria-controls={`pr-panel-${t.key}`}
              tabIndex={active ? 0 : -1} ref={(el) => { tabRefs.current[t.key] = el }} onClick={() => setTab(t.key)} onKeyDown={(e) => onTabKey(e, i)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', minHeight: '44px', padding: '8px 14px', borderRadius: theme.radius.md,
                border: `1px solid ${active ? tealDeep : border}`, background: active ? tealMist : 'white', color: active ? tealDeep : navy,
                fontWeight: 700, fontSize: '13px', cursor: 'pointer', fontFamily: theme.fontFamily }}>
              <Icon size={15} aria-hidden='true' /> {t.label}
            </button>
          )
        })}
      </div>
      <div role='tabpanel' id={`pr-panel-${tab}`} aria-labelledby={`pr-tab-${tab}`}>
        {tab === 'timeline' && <TimelineTab clientId={clientId} repository={repository} />}
        {tab === 'visits' && <VisitsTab visits={visits} businessId={businessId} canRoute={sections.route} repository={repository} toast={toast} />}
        {tab === 'documents' && <DocumentsTab clientId={clientId} visits={visits.data || []} canWrite={sections.writeDocuments} repository={repository} toast={toast} />}
        {tab === 'allergies' && <AllergiesTab allergies={allergies} visit={openVisit || (visits.data || [])[0]} canWrite={sections.writeAllergies} repository={repository} toast={toast} />}
        {tab === 'medications' && <MedicationsTab clientId={clientId} repository={repository} />}
        {tab === 'results' && <ResultsTab clientId={clientId} repository={repository} toast={toast} />}
        {tab === 'duplicates' && <DuplicatesTab patient={patient} businessId={businessId} canMerge={sections.merge} repository={repository} toast={toast} />}
      </div>
    </div>
  )
}

function ContextPanel({ patient, visits, openVisit, allergies, showAllergies }) {
  const active = (allergies.data || []).filter((a) => a.status === 'active')
  return (
    <Card style={{ padding: '16px 20px', marginTop: '12px' }} aria-label='Clinical context'>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: '18px', fontWeight: 900, color: navy }}>{patient.full_name}</div>
          <div style={panelText}>{[patient.gender, patient.date_of_birth && 'DOB ' + patient.date_of_birth, patient.phone].filter(Boolean).join(' · ') || 'No details recorded'}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          {visits.status === 'loading' && <div style={panelText}>Loading visits…</div>}
          {visits.status === 'error' && <div role='alert' style={{ fontSize: '12px', color: danger }}>{visits.error}</div>}
          {visits.status === 'ready' && (openVisit
            ? <div>
                <Pill label={`${openVisit.type}: ${VISIT_STATUS_LABEL[openVisit.status] || openVisit.status}`} type='teal' />
                <div style={{ ...panelText, marginTop: 4 }}>{[openVisit.regNo, openVisit.department, openVisit.attending].filter(Boolean).join(' · ')}</div>
              </div>
            : <div style={panelText}>No open visit</div>)}
        </div>
      </div>
      {showAllergies && (
        <div style={{ marginTop: '12px', padding: '8px 12px', borderRadius: theme.radius.md, background: active.length ? dangerBg : 'transparent', border: `1px solid ${active.length ? danger : border}` }}>
          {allergies.status === 'loading' && <span style={panelText}>Loading allergies…</span>}
          {allergies.status === 'error' && <span role='alert' style={{ fontSize: '12px', color: danger }}>Allergies could not be loaded: check before prescribing.</span>}
          {allergies.status === 'ready' && (active.length
            ? <span style={{ fontSize: '13px', color: danger, fontWeight: 700 }}><AlertTriangle size={14} aria-hidden='true' /> Allergies: {active.map((a) => a.substance + (a.severity ? ` (${a.severity})` : '')).join(', ')}</span>
            : <span style={panelText}>No allergies recorded</span>)}
        </div>
      )}
    </Card>
  )
}

function TimelineTab({ clientId, repository }) {
  const load = useLoad(async () => timelineEntries(await repository.patientTimeline(clientId)), clientId)
  const [kind, setKind] = useState('')
  if (load.status === 'loading') return <Loading text='Loading the timeline…' />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const entries = load.data || []
  if (!entries.length) return <Empty icon={<Clock size={40} />} message='Nothing recorded for this patient yet.' />
  const shown = kind ? entries.filter((e) => e.kind === kind) : entries
  return (
    <Card style={{ padding: '16px 20px' }}>
      <div style={{ maxWidth: 260, marginBottom: 12 }}>
        <Sel id='timeline-kind' label='Show' value={kind} onChange={setKind} placeholder='Everything'
          options={timelineKinds(entries).map((k) => ({ value: k, label: TIMELINE_KIND[k].label }))} />
      </div>
      <ol aria-label='Patient timeline' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {shown.map((e) => (
          <li key={e.key} style={{ display: 'grid', gridTemplateColumns: 'minmax(110px, max-content) 1fr', gap: '10px', paddingBottom: '10px', borderBottom: `1px solid ${border}` }}>
            <div>
              <time style={{ fontSize: '12px', color: gray500 }}>{e.at}</time>
              <div style={{ marginTop: 4 }}><Pill label={e.label} type={e.pill} /></div>
            </div>
            <div>
              <div style={{ fontSize: '13px', fontWeight: 700, color: navy }}>{e.title}</div>
              {e.detail && <div style={{ fontSize: '12px', color: gray600, whiteSpace: 'pre-wrap' }}>{e.detail}</div>}
              {e.author && <div style={{ fontSize: '11px', color: gray500 }}>By {e.author}</div>}
            </div>
          </li>
        ))}
      </ol>
    </Card>
  )
}

function VisitsTab({ visits, businessId, canRoute, repository, toast }) {
  const [selected, setSelected] = useState(null)
  if (visits.status === 'loading') return <Loading text='Loading visits…' />
  if (visits.status === 'error') return <ErrorState message={visits.error} onRetry={visits.reload} />
  const rows = visits.data || []
  if (!rows.length) return <Empty icon={<ClipboardList size={40} />} message='No visits at this hospital yet.' />
  const detail = rows.find((v) => v.id === selected)
  if (detail) return <VisitDetail visit={detail} businessId={businessId} canRoute={canRoute} repository={repository} toast={toast} onBack={() => setSelected(null)} onRouted={visits.reload} />
  return (
    <ul aria-label='Visits' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
      {rows.map((v) => (
        <li key={v.id}>
          <button type='button' onClick={() => setSelected(v.id)}
            style={{ width: '100%', minHeight: '44px', textAlign: 'left', padding: '12px 14px', borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', cursor: 'pointer', fontFamily: theme.fontFamily }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '13px', fontWeight: 700, color: navy }}>{v.type} · {v.regNo}</span>
              <Pill label={v.open ? (VISIT_STATUS_LABEL[v.status] || v.status) : `Closed: ${VISIT_STATUS_LABEL[v.status] || v.status}`} type={v.open ? 'teal' : 'gray'} />
            </div>
            <div style={panelText}>{[v.startedAt, v.department, v.attending, v.source].filter(Boolean).join(' · ')}</div>
          </button>
        </li>
      ))}
    </ul>
  )
}

function VisitDetail({ visit, businessId, canRoute, repository, toast, onBack, onRouted }) {
  const units = useLoad(() => repository.visitUnits(businessId), businessId, canRoute && visit.open)
  const clinicians = useLoad(() => repository.clinicians(businessId), businessId, canRoute && visit.open)
  const [route, setRoute] = useState({ unitId: '', staffId: '', reason: '' })
  const [saving, setSaving] = useState(false)

  async function submitRoute() {
    if (!route.unitId && !route.staffId) { toast('Choose a department or a clinician.', { type: 'warning' }); return }
    if (!route.reason.trim()) { toast('Enter the reason for routing the visit.', { type: 'warning' }); return }
    setSaving(true)
    try {
      await repository.routeEncounter({ patientId: visit.id, unitId: route.unitId || null, attendingStaffId: route.staffId || null, reason: route.reason.trim() })
      toast('Visit routed.')
      setRoute({ unitId: '', staffId: '', reason: '' })
      await onRouted()
    } catch (e) {
      console.error('[PatientRecord] routing failed', e)
      toast(hospitalErrorMessage(e, 'Could not route the visit. Nothing was changed; please try again.'), { type: 'error' })
    }
    setSaving(false)
  }

  const facts = [
    ['Kind of visit', visit.type], ['Arrived by', visit.source + (visit.referralSource ? ` (${visit.referralSource})` : '')],
    ['Department', visit.department || 'Not set'], ['Attending', visit.attending || 'Not assigned'],
    ['Status', VISIT_STATUS_LABEL[visit.status] || visit.status], ['Started', visit.startedAt], ['Closed', visit.closedAt || 'Open'],
  ]
  return (
    <div style={{ display: 'grid', gap: '12px' }}>
      <div><GhostBtn onClick={onBack}><ArrowLeft size={14} aria-hidden='true' /> All visits</GhostBtn></div>
      <Card style={{ padding: '16px 20px' }}>
        <div style={heading}>Visit {visit.regNo}</div>
        <dl style={{ display: 'grid', gridTemplateColumns: 'minmax(110px, max-content) 1fr', gap: '6px 16px', margin: '10px 0 0', fontSize: '13px' }}>
          {facts.map(([k, v]) => (<Fragment key={k}><dt style={{ color: gray500 }}>{k}</dt><dd style={{ margin: 0, color: navy }}>{v}</dd></Fragment>))}
        </dl>
      </Card>
      <Card style={{ padding: '16px 20px' }}>
        <div style={heading}>Routing</div>
        {visit.routes.length === 0
          ? <div style={{ ...panelText, marginTop: 6 }}>Not routed since registration.</div>
          : (
            <ol style={{ margin: '8px 0 0', paddingLeft: '18px', fontSize: '13px', color: navy }}>
              {visit.routes.map((r, i) => (
                <li key={i}>{r.at}: {r.from || 'No department'} → {r.to || 'No department'}. {r.reason} <span style={{ color: gray500 }}>({r.by})</span></li>
              ))}
            </ol>
          )}
        {canRoute && visit.open && (
          <div style={{ marginTop: '14px', display: 'grid', gap: '10px' }} aria-busy={saving}>
            {(units.status === 'error' || clinicians.status === 'error') && <div role='alert' style={{ fontSize: '12px', color: danger }}>Departments or clinicians could not be loaded.</div>}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
              <Sel id='route-unit' label='Route to department' value={route.unitId} onChange={(v) => setRoute((r) => ({ ...r, unitId: v }))}
                options={(units.data || []).filter((u) => u.id !== visit.unitId).map((u) => ({ value: u.id, label: u.name }))} placeholder='Keep the department' />
              <Sel id='route-clinician' label='Attending clinician' value={route.staffId} onChange={(v) => setRoute((r) => ({ ...r, staffId: v }))}
                options={clinicianOptions(clinicians.data || [])} placeholder='Keep the clinician' />
            </div>
            <Inp id='route-reason' label='Reason *' value={route.reason} onChange={(v) => setRoute((r) => ({ ...r, reason: v }))} placeholder='Why the visit moves' required />
            <div><TealBtn onClick={submitRoute} disabled={saving}>{saving ? 'Routing…' : 'Route visit'}</TealBtn></div>
          </div>
        )}
      </Card>
    </div>
  )
}

function DocumentsTab({ clientId, visits, canWrite, repository, toast }) {
  const load = useLoad(async () => documentRows(await repository.patientDocuments(clientId)), clientId)
  const openVisits = visits.filter((v) => v.open)
  const [form, setForm] = useState(null) // { documentId, visitId, noteType, title, body }
  const [saving, setSaving] = useState(false)

  async function save(sign) {
    const problem = documentProblem(form)
    if (problem) { toast(problem, { type: 'warning' }); return }
    setSaving(true)
    try {
      await repository.saveDocument({ patientId: form.visitId, documentId: form.documentId || null, noteType: form.noteType, title: form.title.trim(), body: form.body, sign })
      toast(sign ? 'Document signed. It can no longer be edited; add an addendum or a correction if needed.' : 'Draft saved.')
      setForm(null)
      await load.reload()
    } catch (e) {
      console.error('[PatientRecord] document save failed', e)
      toast(hospitalErrorMessage(e, 'Could not save the document. Nothing was saved; please try again.'), { type: 'error' })
    }
    setSaving(false)
  }

  if (load.status === 'loading') return <Loading text='Loading documents…' />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const docs = load.data || []
  return (
    <div style={{ display: 'grid', gap: '12px' }}>
      {canWrite && !form && (
        openVisits.length
          ? <div><TealBtn onClick={() => setForm({ documentId: null, visitId: openVisits[0].id, noteType: 'clinical_note', title: '', body: '' })}><FileText size={14} aria-hidden='true' /> New document</TealBtn></div>
          : <div style={panelText}>A new document is written on an open visit; this patient has none.</div>
      )}
      {form && (
        <Card style={{ padding: '16px 20px', display: 'grid', gap: '10px' }} aria-busy={saving}>
          <div style={heading}>{form.documentId ? 'Edit draft' : 'New document'}</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
            {!form.documentId && (
              <Sel id='doc-visit' label='Visit' value={form.visitId} onChange={(v) => setForm((f) => ({ ...f, visitId: v }))} placeholder='Choose the visit'
                options={openVisits.map((v) => ({ value: v.id, label: `${v.regNo} · ${v.type}` }))} />
            )}
            <Sel id='doc-type' label='Kind of document' value={form.noteType} onChange={(v) => setForm((f) => ({ ...f, noteType: v }))} options={NOTE_TYPES} placeholder='Choose…' />
          </div>
          <Inp id='doc-title' label='Title *' value={form.title} onChange={(v) => setForm((f) => ({ ...f, title: v }))} required />
          <Textarea id='doc-body' label='Text *' rows={8} value={form.body} onChange={(v) => setForm((f) => ({ ...f, body: v }))} required
            helperText='Once signed, the text cannot be changed: later changes are added as an addendum or a correction.' />
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <GhostBtn onClick={() => save(false)} disabled={saving}>Save draft</GhostBtn>
            <TealBtn onClick={() => save(true)} disabled={saving}>{saving ? 'Saving…' : 'Sign'}</TealBtn>
            <GhostBtn onClick={() => setForm(null)} disabled={saving}>Cancel</GhostBtn>
          </div>
        </Card>
      )}
      {!docs.length && !form && <Empty icon={<FileText size={40} />} message='No clinical documents yet.' />}
      {docs.map((d) => (
        <DocumentCard key={d.id} doc={d} canWrite={canWrite} repository={repository} toast={toast} onChanged={load.reload}
          onEdit={() => setForm({ documentId: d.id, visitId: d.encounterId, noteType: d.noteType, title: d.title, body: d.body })} />
      ))}
    </div>
  )
}

function DocumentCard({ doc, canWrite, repository, toast, onChanged, onEdit }) {
  const [amend, setAmend] = useState(null) // { kind, body, reason }
  const [saving, setSaving] = useState(false)

  async function submit() {
    const problem = amendmentProblem(amend)
    if (problem) { toast(problem, { type: 'warning' }); return }
    setSaving(true)
    try {
      await repository.amendDocument({ documentId: doc.id, kind: amend.kind, body: amend.body, reason: amend.reason.trim() || null })
      toast(amend.kind === 'correction' ? 'Correction added. The original stays as signed.' : 'Addendum added.')
      setAmend(null)
      await onChanged()
    } catch (e) {
      console.error('[PatientRecord] amendment failed', e)
      toast(hospitalErrorMessage(e, 'Could not add the amendment. Nothing was saved; please try again.'), { type: 'error' })
    }
    setSaving(false)
  }

  return (
    <Card style={{ padding: '16px 20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
        <div>
          <div style={heading}>{doc.title}</div>
          <div style={panelText}>{doc.typeLabel} · {doc.author} · {doc.createdAt}</div>
        </div>
        <Pill label={doc.signed ? `Signed by ${doc.signedBy} ${doc.signedAt}` : 'Draft (only you see it)'} type={doc.signed ? 'green' : 'amber'} />
      </div>
      <div style={{ marginTop: '10px', fontSize: '13px', color: navy, whiteSpace: 'pre-wrap' }}>{doc.body}</div>
      {doc.amendments.length > 0 && (
        <ol aria-label='Amendments' style={{ listStyle: 'none', margin: '12px 0 0', padding: 0, display: 'grid', gap: '8px' }}>
          {doc.amendments.map((a) => (
            <li key={a.id} style={{ padding: '8px 12px', borderLeft: `3px solid ${a.kind === 'correction' ? warning : tealDeep}`, background: theme.gray50 }}>
              <div style={{ fontSize: '12px', fontWeight: 700, color: navy }}>{a.kind === 'correction' ? 'Correction' : 'Addendum'} · {a.author} · {a.at}</div>
              {a.reason && <div style={{ fontSize: '12px', color: gray600 }}>Reason: {a.reason}</div>}
              <div style={{ fontSize: '13px', color: navy, whiteSpace: 'pre-wrap' }}>{a.body}</div>
            </li>
          ))}
        </ol>
      )}
      {canWrite && !doc.signed && doc.mine && <div style={{ marginTop: 10 }}><GhostBtn onClick={onEdit}>Edit draft</GhostBtn></div>}
      {canWrite && doc.signed && !amend && (
        <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
          <GhostBtn onClick={() => setAmend({ kind: 'addendum', body: '', reason: '' })}>Add addendum</GhostBtn>
          <GhostBtn onClick={() => setAmend({ kind: 'correction', body: '', reason: '' })}>Add correction</GhostBtn>
        </div>
      )}
      {amend && (
        <div style={{ marginTop: '12px', display: 'grid', gap: '8px' }} aria-busy={saving}>
          <Textarea id={`amend-body-${doc.id}`} label={amend.kind === 'correction' ? 'Correction *' : 'Addendum *'} rows={4} value={amend.body}
            onChange={(v) => setAmend((a) => ({ ...a, body: v }))} required />
          {amend.kind === 'correction' && (
            <Inp id={`amend-reason-${doc.id}`} label='Reason for the correction *' value={amend.reason} onChange={(v) => setAmend((a) => ({ ...a, reason: v }))} required />
          )}
          <div style={{ display: 'flex', gap: '8px' }}>
            <TealBtn onClick={submit} disabled={saving}>{saving ? 'Saving…' : 'Add and sign'}</TealBtn>
            <GhostBtn onClick={() => setAmend(null)} disabled={saving}>Cancel</GhostBtn>
          </div>
        </div>
      )}
    </Card>
  )
}

function AllergiesTab({ allergies, visit, canWrite, repository, toast }) {
  const [form, setForm] = useState({ substance: '', reaction: '', severity: '', criticality: '' })
  const [change, setChange] = useState(null) // { id, status, reason }
  const [saving, setSaving] = useState(false)

  async function run(fn, done, fallback) {
    setSaving(true)
    try { await fn(); toast(done); await allergies.reload(); return true } catch (e) {
      console.error('[PatientRecord] allergy change failed', e)
      toast(hospitalErrorMessage(e, fallback), { type: 'error' })
      return false
    } finally { setSaving(false) }
  }

  async function record() {
    if (!form.substance.trim()) { toast('Enter the substance the patient reacts to.', { type: 'warning' }); return }
    const ok = await run(() => repository.recordAllergy({ patientId: visit.id, substance: form.substance.trim(), reaction: form.reaction.trim() || null,
      severity: form.severity || null, criticality: form.criticality || null }), 'Allergy recorded.', 'Could not record the allergy. Nothing was saved; please try again.')
    if (ok) setForm({ substance: '', reaction: '', severity: '', criticality: '' })
  }

  async function saveChange() {
    if (!change.reason.trim()) { toast('Enter the reason for changing the allergy.', { type: 'warning' }); return }
    const ok = await run(() => repository.setAllergyStatus({ allergyId: change.id, status: change.status, reason: change.reason.trim() }),
      'Allergy updated.', 'Could not change the allergy. Nothing was changed; please try again.')
    if (ok) setChange(null)
  }

  if (allergies.status === 'loading') return <Loading text='Loading allergies…' />
  if (allergies.status === 'error') return <ErrorState message={allergies.error} onRetry={allergies.reload} />
  const rows = allergies.data || []
  return (
    <div style={{ display: 'grid', gap: '12px' }}>
      {canWrite && visit && (
        <Card style={{ padding: '16px 20px', display: 'grid', gap: '10px' }} aria-busy={saving}>
          <div style={heading}>Record an allergy or adverse reaction</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
            <Inp id='allergy-substance' label='Substance *' value={form.substance} onChange={(v) => setForm((f) => ({ ...f, substance: v }))} placeholder='e.g. Penicillin' required />
            <Inp id='allergy-reaction' label='Reaction' value={form.reaction} onChange={(v) => setForm((f) => ({ ...f, reaction: v }))} placeholder='e.g. Rash' />
            <Sel id='allergy-severity' label='Severity' value={form.severity} onChange={(v) => setForm((f) => ({ ...f, severity: v }))} options={SEVERITIES} placeholder='Not known' />
            <Sel id='allergy-criticality' label='Risk of a serious reaction' value={form.criticality} onChange={(v) => setForm((f) => ({ ...f, criticality: v }))} options={CRITICALITIES} placeholder='Not known' />
          </div>
          <div><TealBtn onClick={record} disabled={saving}>{saving ? 'Saving…' : 'Record allergy'}</TealBtn></div>
        </Card>
      )}
      {!rows.length && <Empty icon={<AlertTriangle size={40} />} message='No allergies recorded. Ask the patient and record any.' />}
      {rows.map((a) => (
        <Card key={a.id} style={{ padding: '12px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: '14px', fontWeight: 800, color: a.status === 'active' ? danger : gray500, textDecoration: a.status === 'entered_in_error' ? 'line-through' : 'none' }}>{a.substance}</div>
              <div style={panelText}>{[a.reaction, a.severity && `severity ${a.severity}`, a.criticality && `risk ${a.criticality.replace(/_/g, ' ')}`].filter(Boolean).join(' · ') || 'No details'}</div>
              <div style={{ fontSize: '11px', color: gray500 }}>Recorded by {a.by || 'unknown'} · {a.at}{a.statusReason ? ` · ${a.statusReason}` : ''}</div>
            </div>
            <Pill label={ALLERGY_STATUS_LABEL[a.status] || a.status} type={a.status === 'active' ? 'red' : 'gray'} />
          </div>
          {canWrite && change?.id !== a.id && (
            <div style={{ marginTop: 8 }}><GhostBtn onClick={() => setChange({ id: a.id, status: a.status === 'active' ? 'inactive' : 'active', reason: '' })}>Change status</GhostBtn></div>
          )}
          {change?.id === a.id && (
            <div style={{ marginTop: 8, display: 'grid', gap: 8 }}>
              <Sel id={`allergy-status-${a.id}`} label='New status' value={change.status} onChange={(v) => setChange((c) => ({ ...c, status: v }))}
                options={Object.entries(ALLERGY_STATUS_LABEL).map(([value, label]) => ({ value, label }))} placeholder='Choose…' />
              <Inp id={`allergy-reason-${a.id}`} label='Reason *' value={change.reason} onChange={(v) => setChange((c) => ({ ...c, reason: v }))} required />
              <div style={{ display: 'flex', gap: 8 }}>
                <TealBtn onClick={saveChange} disabled={saving}>Save</TealBtn>
                <GhostBtn onClick={() => setChange(null)} disabled={saving}>Cancel</GhostBtn>
              </div>
            </div>
          )}
        </Card>
      ))}
    </div>
  )
}

function DuplicatesTab({ patient, businessId, canMerge, repository, toast }) {
  const load = useLoad(async () => duplicateRows(await repository.possibleDuplicates({
    businessId, fullName: patient.full_name, dateOfBirth: patient.date_of_birth, phone: patient.phone, excludeClientId: patient.client_id,
  })), patient.client_id)
  const [decide, setDecide] = useState(null) // { clientId, decision, reason }
  const [saving, setSaving] = useState(false)

  async function submit() {
    if (!decide.reason.trim()) { toast('Enter the reason for this decision.', { type: 'warning' }); return }
    setSaving(true)
    try {
      await repository.resolveDuplicate({ businessId, keepClientId: patient.client_id, otherClientId: decide.clientId, decision: decide.decision, reason: decide.reason.trim() })
      toast(decide.decision === 'merged' ? 'Records merged into this patient. The other record’s visits now appear here.' : 'Recorded as different people.')
      setDecide(null)
      await load.reload()
    } catch (e) {
      console.error('[PatientRecord] duplicate review failed', e)
      toast(hospitalErrorMessage(e, 'Could not record the decision. Nothing was changed; please try again.'), { type: 'error' })
    }
    setSaving(false)
  }

  if (load.status === 'loading') return <Loading text='Looking for possible duplicates…' />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const rows = load.data || []
  if (!rows.length) return <Empty icon={<Users size={40} />} message='No other record looks like this patient.' />
  return (
    <div style={{ display: 'grid', gap: '12px' }}>
      <div style={panelText}>
        These records share details with {patient.full_name}. Nothing is merged automatically: check with the patient, then record whether they are different
        people{canMerge ? ' or merge one into this record' : ' (only the owner can merge records)'}.
      </div>
      {rows.map((d) => (
        <Card key={d.clientId} style={{ padding: '12px 16px' }}>
          <div style={{ fontSize: '14px', fontWeight: 800, color: navy }}>{d.fullName}</div>
          <div style={panelText}>{[d.phone, d.dateOfBirth && 'DOB ' + d.dateOfBirth, d.gender, d.lastVisit && 'last visit ' + d.lastVisit].filter(Boolean).join(' · ')}</div>
          <div style={{ fontSize: '12px', color: gray600 }}>Why: {d.reasons.join('; ')}</div>
          {decide?.clientId !== d.clientId && (
            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <GhostBtn onClick={() => setDecide({ clientId: d.clientId, decision: 'distinct', reason: '' })}>Different people</GhostBtn>
              {canMerge && <GhostBtn onClick={() => setDecide({ clientId: d.clientId, decision: 'merged', reason: '' })}>Same person: merge into this record</GhostBtn>}
            </div>
          )}
          {decide?.clientId === d.clientId && (
            <div style={{ marginTop: 8, display: 'grid', gap: 8 }} aria-busy={saving}>
              {decide.decision === 'merged' && (
                <div role='alert' style={{ fontSize: '12px', color: danger }}>
                  Merging moves that record’s visits and allergies to {patient.full_name}. It cannot be undone from this screen.
                </div>
              )}
              <Inp id={`dup-reason-${d.clientId}`} label='Reason *' value={decide.reason} onChange={(v) => setDecide((x) => ({ ...x, reason: v }))}
                placeholder={decide.decision === 'merged' ? 'e.g. Same NIN confirmed with the patient' : 'e.g. Different date of birth confirmed'} required />
              <div style={{ display: 'flex', gap: 8 }}>
                <TealBtn onClick={submit} disabled={saving}>{saving ? 'Saving…' : decide.decision === 'merged' ? 'Merge records' : 'Record as different'}</TealBtn>
                <GhostBtn onClick={() => setDecide(null)} disabled={saving}>Cancel</GhostBtn>
              </div>
            </div>
          )}
        </Card>
      ))}
    </div>
  )
}

/** The patient's medication record: each prescribed medicine, who prescribed it, and what the pharmacy supplied. */
function MedicationsTab({ clientId, repository }) {
  const load = useLoad(async () => medicationRows(await repository.patientMedications(clientId)), clientId)
  if (load.status === 'loading') return <Loading text='Loading medicines…' />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const rows = load.data || []
  if (!rows.length) return <Empty icon={<PillIcon size={40} />} message='No medicines prescribed at this hospital.' />
  return (
    <ul aria-label='Medicines' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '8px' }}>
      {rows.map((m) => (
        <li key={m.id}>
          <Card style={{ padding: '12px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ fontWeight: 800, color: navy }}>{m.name}{m.detail ? ` ${m.detail}` : ''} {m.ward && <Pill label='Ward' type='purple' />}</div>
              <Pill label={m.status} type={m.status === 'Dispensed' ? 'green' : 'gray'} />
            </div>
            {m.sig && <div style={{ fontSize: 13, color: navy }}>{m.sig}</div>}
            <div style={panelText}>
              {[m.quantity != null ? `prescribed ${m.quantity}` : null, `dispensed ${m.dispensed}`, m.unavailable ? 'rest unavailable' : m.outstanding ? `${m.outstanding} to supply` : null,
                `${m.prescriber} · ${m.at}`, m.regNo].filter(Boolean).join(' · ')}
            </div>
          </Card>
        </li>
      ))}
    </ul>
  )
}

/** Released lab results and imaging reports across the patient's visits (carehub_20270216; doctors), newest first, and
 * the issued report documents (carehub_20270217), viewable and printable exactly as issued. */
function ResultsTab({ clientId, repository, toast }) {
  const load = useLoad(async () => {
    const raw = await repository.patientResults(clientId)
    return { lab: (raw?.lab || []).map(labLine), imaging: (raw?.imaging || []).map(scanFrom) }
  }, clientId)
  if (load.status === 'loading') return <Loading text='Loading results…' />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const { lab = [], imaging = [] } = load.data || {}
  if (!lab.length && !imaging.length) return <Empty icon={<Microscope size={40} />} message='No released results at this hospital.' />
  return (
    <div style={{ display: 'grid', gap: '8px' }}>
      <VisitDocuments clientId={clientId} repository={repository} toast={toast} title='Report documents (all visits)' />
      {lab.length > 0 && (
        <ul aria-label='Lab results' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '8px' }}>
          {lab.map((l) => (
            <li key={l.id}>
              <Card style={{ padding: '12px 16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ fontWeight: 800, color: navy }}>{l.name} {l.critical && <Pill label='Critical' type='red' />} {l.version > 1 && <Pill label='Amended' type='purple' />}</div>
                  <Pill label={l.status === 'reviewed' ? 'Reviewed' : 'Released'} type='green' />
                </div>
                {l.latest && <ValuesTable entry={l.latest} />}
                <div style={panelText}>{[l.regNo, `released ${String(l.releasedAt).slice(0, 16).replace('T', ' ')} by ${l.releasedBy || 'the laboratory'}`, l.validatedBy ? `validated by ${l.validatedBy}` : '', l.reviewedBy ? `reviewed by ${l.reviewedBy}` : ''].filter(Boolean).join(' · ')}</div>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {imaging.length > 0 && (
        <ul aria-label='Imaging reports' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '8px' }}>
          {imaging.map((s) => (
            <li key={s.id}>
              <div style={{ fontWeight: 800, color: navy, marginBottom: 4 }}>{s.name}{s.version > 1 ? ' (amended)' : ''}</div>
              {s.latest && <ReportView report={s.latest} />}
              <div style={panelText}>{[s.accessionNo, s.verifiedBy ? `verified by ${s.verifiedBy}` : '', s.releasedAt ? `released ${String(s.releasedAt).slice(0, 16).replace('T', ' ')}` : ''].filter(Boolean).join(' · ')}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
