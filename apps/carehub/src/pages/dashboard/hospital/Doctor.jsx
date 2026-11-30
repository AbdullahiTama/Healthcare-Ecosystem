import { useState, useEffect } from 'react'
import { Stethoscope, AlertTriangle, Pill as PillIcon, Microscope, Scan, Send, MessageCircle, CheckCircle, Check, Plus, Search as SearchIcon } from 'lucide-react'
import { useAuth } from '../../../providers/AuthProvider'
import { getEncounters } from '../../../services/supabase'
import { hospitalRepository } from '../../../modules/hospital/repositories'
import { consultationPayload, consultationProblem, hospitalErrorMessage, chartResults, chartHistory, VISIT_STATUS_LABEL } from '../../../modules/hospital/services'
import { clinicalForms, clinicalContext, doctorQueueRows, structuredConsultation, structuredConsultationProblem } from '../../../modules/hospital/services/nursing'
import DoctorContext from '../../../modules/hospital/nursing/DoctorContext'
import PharmacyQueries from '../../../modules/hospital/pharmacy/PharmacyQueries'
import { fmt } from '../../../lib/utils'
import { theme } from '../../../styles/theme'
import { Card, SectionHead, Inp, Sel, Textarea, GhostBtn, TealBtn, Avatar, Loading, Empty, ErrorState, Pill, StatusBadge, DetailHeader, useToast, Toast } from '../../../components/ui'

const { tealDeep, tealMist, navy, gray600, gray500, gray400, gray100, border, danger, success, successBg, warning, warningBg, info, infoBg, bg } = theme

export default function Doctor({ brand, products }) {
  const { auth } = useAuth()
  const staffName = auth?.staff ? auth.staff.full_name : (auth?.brand?.owner || 'Doctor')
  const [patients, setPatients] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [selected, setSelected] = useState(null)
  const [triageData, setTriageData] = useState(null)
  const [messages, setMessages] = useState([])
  const [newMessage, setNewMessage] = useState('')
  // The chart: the patient's details from their client record, the latest triage and the thread, read in one
  // audited request (hospital_encounter_summary). 'error' is shown, never hidden: the allergy banner depends on it.
  const [chart, setChart] = useState({ status: 'idle', patient: null })
  // Addenda to earlier consultations (Phase 3): the draft per consultation and the one being saved.
  const [addendumDrafts, setAddendumDrafts] = useState({})
  const [addendumSaving, setAddendumSaving] = useState('')
  const [consult, setConsult] = useState({})
  const [meds, setMeds] = useState([])
  const [medSearch, setMedSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState(false)
  const [sentTo, setSentTo] = useState([])
  const [outcome, setOutcome] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  // Destinations — doctor can select multiple
  const [destinations, setDestinations] = useState({ pharmacy: false, lab: false, imaging: false })
  // Lab tests to order
  const [labTests, setLabTests] = useState([])
  const [labTestInput, setLabTestInput] = useState('')
  // Imaging requests
  const [imagingRequests, setImagingRequests] = useState([{ scan_type: '', body_part: '', clinical_info: '' }])
  const { msg, type, actionLabel, onAction, show: showToast } = useToast()
  const c = (k, v) => setConsult(p => ({ ...p, [k]: v }))
  // The hospital's active consultation templates (Hospital Setup › Clinical forms). A failed load leaves the core form.
  const [templates, setTemplates] = useState([])
  const template = templates.find(t => t.key === consult.templateKey) || null
  // A progress note on this visit (signed when saved; clinical_documents).
  const [progress, setProgress] = useState({ title: '', body: '' })
  const [progressSaving, setProgressSaving] = useState(false)
  useEffect(() => {
    if (!brand?.id) return undefined
    let live = true
    hospitalRepository.clinicalForms(brand.id)
      .then(raw => { if (live) setTemplates(clinicalForms(raw).templates) })
      .catch(e => { console.warn('[Doctor] templates not loaded; the core form is used', e?.message || e) })
    return () => { live = false }
  }, [brand?.id])

  useEffect(() => {
    const t = setTimeout(() => { load() }, 300)
    return () => clearTimeout(t)
  }, [brand?.id, searchTerm])

  async function load() {
    setLoading(true)
    try {
      // Global search: when the doctor searches, pull matching patients from
      // EVERY department; otherwise show the at_doctor queue as before.
      // Without a search: the doctor's queue (hospital_doctor_queue), escalated first, then priority and arrival.
      const q = searchTerm.trim()
      if (q) {
        const p = await getEncounters(brand.id, { query: q })
        setPatients(p || [])
      } else {
        const rows = doctorQueueRows(await hospitalRepository.doctorQueue(brand.id))
        setPatients(rows.map(r => ({ id: r.id, full_name: r.name, reg_no: r.regNo, phone: r.phone, department: r.department, assigned_doctor: r.doctor,
          status: 'at_doctor', priority: r.priority, priorityRank: r.priorityRank, concern: r.concern, escalations: r.escalations, escalationUrgency: r.escalationUrgency, emergency: r.emergency })))
      }
      setLoadError('')
    } catch (e) { setLoadError('Could not load the doctor queue. Check your connection and try again.') }
    setLoading(false)
  }

  async function openPatient(p) {
    setSelected(p); setConsult({}); setMeds([]); setDone(false); setSentTo([]); setOutcome(''); setProgress({ title: '', body: '' })
    setDestinations({ pharmacy: false, lab: false, imaging: false })
    setLabTests([]); setLabTestInput('')
    setImagingRequests([{ scan_type: '', body_part: '', clinical_info: '' }])
    await loadChart(p)
  }

  async function saveAddendum(consultationId) {
    const note = (addendumDrafts[consultationId] || '').trim()
    if (!note) { showToast('Enter the addendum.', { type: 'warning' }); return }
    setAddendumSaving(consultationId)
    try {
      await hospitalRepository.addAddendum({ consultationId, note })
      setAddendumDrafts(d => ({ ...d, [consultationId]: '' }))
      showToast('Addendum signed and added.')
      await loadChart(selected)
    } catch (e) {
      console.error('[Doctor] addendum not saved', e)
      showToast(hospitalErrorMessage(e, 'Could not add the addendum. Nothing was saved; please try again.'), { type: 'error' })
    }
    setAddendumSaving('')
  }

  async function saveProgressNote() {
    if (!progress.title.trim() || !progress.body.trim()) { showToast('Enter a title and the progress note.', { type: 'warning' }); return }
    setProgressSaving(true)
    try {
      await hospitalRepository.saveDocument({ patientId: selected.id, noteType: 'progress_note', title: progress.title.trim(), body: progress.body, sign: true })
      setProgress({ title: '', body: '' })
      showToast('Progress note signed. Later changes are added as an addendum or a correction in Patient Records.')
    } catch (e) {
      console.error('[Doctor] progress note not saved', e)
      showToast(hospitalErrorMessage(e, 'Could not save the progress note. Nothing was saved; please try again.'), { type: 'error' })
    }
    setProgressSaving(false)
  }

  async function loadChart(p) {
    setTriageData(null); setMessages([]); setChart({ status: 'loading', patient: null })
    try {
      const summary = await hospitalRepository.encounterSummary(p.id)
      setTriageData(summary?.triage || null)
      setMessages(Array.isArray(summary?.messages) ? summary.messages : [])
      const context = clinicalContext(summary)
      setChart({ status: 'ready', patient: summary?.patient || null, results: chartResults(summary), history: chartHistory(summary), context })
      // The presenting complaint starts from triage's; the doctor can change it.
      setConsult(prev => (prev.pc ? prev : { ...prev, pc: summary?.triage?.chief_complaint || '' }))
    } catch (e) {
      console.error('[Doctor] chart not loaded', e)
      setChart({ status: 'error', patient: null, message: hospitalErrorMessage(e, 'Could not load this patient\'s triage notes and allergies.') })
    }
  }

  const medicines = (products || []).filter(p => (p.cat || p.category) === 'Medicines' && (p.name.toLowerCase().includes(medSearch.toLowerCase()) || (p.generic_name || '').toLowerCase().includes(medSearch.toLowerCase())))
  const addMed = m => { setMeds(prev => [...prev, { ...m, strength: '', dosage_form: '', dose: '', freq: '', dur: '', route: 'Oral', quantity: '', instructions: '' }]); setMedSearch('') }
  const updMed = (i, k, v) => setMeds(prev => prev.map((m, j) => j === i ? { ...m, [k]: v } : m))

  // One request: the database saves the consultation, prescription, lab and imaging requests, the patient's next
  // status and the thread message together, or none of them (complete_hospital_consultation, CODE_AUDIT A36).
  async function sendToPharmacy() {
    const form = { consult, meds, labTests, imagingRequests, destinations }
    const problem = structuredConsultationProblem(consult, { template, triageComplaint: triageData?.chief_complaint }) || consultationProblem(form)
    if (problem) { showToast(problem, { type: 'warning' }); return }
    setSaving(true)
    try {
      const p = consultationPayload(form)
      p.consultation = { ...p.consultation, ...structuredConsultation(consult, template) }
      const result = await hospitalRepository.completeConsultation({ patientId: selected.id, ...p })
      setSentTo(result?.sent || [])
      setOutcome(result?.status || '')
      setDone(true)
      load()
    } catch (e) {
      console.error('[Doctor] consultation not saved', e)
      showToast(hospitalErrorMessage(e, 'Could not save the consultation. Nothing was sent; please try again.'), { type: 'error' })
    }
    setSaving(false)
  }

  if (selected && !done) return (
    <div>
<DetailHeader onBack={() => setSelected(null)} title='Doctor Consultation' sub={`${selected.full_name} · ${selected.reg_no}`} />
      <div style={{ display: 'flex', alignItems: 'center', gap: '7px', padding: '10px 14px', borderRadius: theme.radius.md, background: tealMist, border: `1px solid ${tealMist}`, fontSize: '12px', color: tealDeep, fontWeight: '600', marginBottom: '14px' }}>
        <Stethoscope size={14} /> Patient details are filled in from Reception and Triage
      </div>
      <Card style={{ padding: '14px', marginBottom: '14px', background: bg }}>
        <div style={{ fontSize: '12px', fontWeight: '700', color: gray600, marginBottom: '10px' }}>Patient Summary</div>
        {chart.status === 'loading' && <div role='status' style={{ fontSize: '12px', color: gray500, marginBottom: '8px' }}>Loading triage notes and allergies…</div>}
        {chart.status === 'error' && (
          <div role='alert' style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', padding: '8px 10px', marginBottom: '10px', borderRadius: theme.radius.sm, background: warningBg, border: `1px solid ${warning}`, fontSize: '12px', color: navy, fontWeight: '700' }}>
            <span><AlertTriangle size={12} aria-hidden='true' /> {chart.message} Allergies and vitals are not shown: do not assume there are none.</span>
            <GhostBtn onClick={() => loadChart(selected)}>Try again</GhostBtn>
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '8px', marginBottom: '10px' }}>
          {(() => { const pt = chart.patient || selected; return [['Name', pt.full_name], ['Reg No.', selected.reg_no], ['Gender', pt.gender || 'Not set'], ['DOB', pt.date_of_birth || 'Not set'], ['Department', selected.department || 'Not set'], ['Doctor', selected.assigned_doctor || 'Not set'], ['Insurance', pt.insurance || 'Not set']] })().map(([l, v]) => (
            <div key={l}><div style={{ fontSize: '10px', color: gray400, fontWeight: '700' }}>{l}</div><div style={{ fontSize: '12px', fontWeight: '600', color: navy }}>{v}</div></div>
          ))}
        </div>
      </Card>
      {chart.status === 'ready' && chart.context && (
        <DoctorContext ctx={chart.context} legacyAllergies={triageData?.allergies || ''} repository={hospitalRepository} toast={showToast} onChanged={() => loadChart(selected)} />
      )}
      {chart.status === 'ready' && chart.results && (chart.results.lab.length > 0 || chart.results.imaging.length > 0) && (
        <Card style={{ padding: '16px', marginBottom: '14px' }}>
          <section aria-labelledby='doctor-results-title'>
            <div id='doctor-results-title' style={{ fontSize: '15px', fontWeight: '800', marginBottom: '10px', color: navy }}>
              Results {chart.results.pending > 0 ? `(${chart.results.pending} still pending)` : ''}
            </div>
            {chart.results.lab.map(l => (
              <div key={l.id} style={{ padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, marginBottom: '8px' }}>
                <div style={{ fontSize: '13px', fontWeight: '700', color: navy }}>Lab: {l.tests.join(', ') || 'Tests'} <span style={{ fontWeight: '600', color: l.status === 'completed' ? success : warning }}>· {l.status === 'completed' ? 'Resulted' : 'Pending'}</span></div>
                {l.lines.length > 0 && (
                  <ul style={{ margin: '6px 0 0', paddingLeft: '18px', fontSize: '12px', color: navy }}>
                    {l.lines.map((r, i) => <li key={i}><strong>{r.test}</strong>: {r.result || 'No result entered'}{r.unit ? ' ' + r.unit : ''}</li>)}
                  </ul>
                )}
                {l.summary && <div style={{ fontSize: '12px', color: gray600, marginTop: '4px' }}>Summary: {l.summary}</div>}
                {l.by && <div style={{ fontSize: '11px', color: gray400, marginTop: '2px' }}>By {l.by}</div>}
              </div>
            ))}
            {chart.results.imaging.map(i => (
              <div key={i.id} style={{ padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, marginBottom: '8px' }}>
                <div style={{ fontSize: '13px', fontWeight: '700', color: navy }}>Imaging: {i.scan || 'Scan'} <span style={{ fontWeight: '600', color: i.status === 'completed' ? success : warning }}>· {i.status === 'completed' ? 'Reported' : 'Pending'}</span></div>
                {i.report && <div style={{ fontSize: '12px', color: navy, marginTop: '4px', whiteSpace: 'pre-wrap' }}>{i.report}</div>}
                {i.href && <a href={i.href} target='_blank' rel='noopener noreferrer' style={{ fontSize: '12px', color: tealDeep, fontWeight: '700' }}>View image or report</a>}
                {i.by && <div style={{ fontSize: '11px', color: gray400, marginTop: '2px' }}>By {i.by}</div>}
              </div>
            ))}
          </section>
        </Card>
      )}
      {chart.status === 'ready' && chart.history && chart.history.length > 0 && (
        <Card style={{ padding: '16px', marginBottom: '14px' }}>
          <section aria-labelledby='doctor-history-title'>
            <div id='doctor-history-title' style={{ fontSize: '15px', fontWeight: '800', marginBottom: '10px', color: navy }}>Patient record: earlier visits ({chart.history.length})</div>
            {chart.history.map(v => (
              <div key={v.id} style={{ padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, marginBottom: '8px' }}>
                <div style={{ fontSize: '12px', color: gray500, fontWeight: '700' }}>{v.date} · {v.regNo}{v.department ? ' · ' + v.department : ''} · {VISIT_STATUS_LABEL[v.status] || v.status}</div>
                {v.consultations.length === 0 && <div style={{ fontSize: '12px', color: gray400, marginTop: '4px' }}>No consultation recorded.</div>}
                {v.consultations.map(c => (
                  <div key={c.id} style={{ marginTop: '6px' }}>
                    <div style={{ fontSize: '13px', color: navy }}><strong>{c.diagnosis || 'No diagnosis recorded'}</strong>{c.disposition ? ' · ' + c.disposition : ''}</div>
                    {c.notes && <div style={{ fontSize: '12px', color: gray600, whiteSpace: 'pre-wrap' }}>{c.notes}</div>}
                    <div style={{ fontSize: '11px', color: gray400 }}>Signed {c.signedBy ? 'by ' + c.signedBy : ''}{c.signedAt ? ' · ' + c.signedAt : ''}</div>
                    {c.addenda.map(a => (
                      <div key={a.id} style={{ marginTop: '4px', padding: '6px 8px', borderLeft: `3px solid ${tealDeep}`, background: bg, fontSize: '12px', color: navy }}>
                        <div style={{ whiteSpace: 'pre-wrap' }}>Addendum: {a.note}</div>
                        <div style={{ fontSize: '11px', color: gray400 }}>{a.by}{a.at ? ' · ' + a.at : ''}</div>
                      </div>
                    ))}
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap', marginTop: '6px' }}>
                      <div style={{ flex: '1 1 220px' }}>
                        <Textarea id={`addendum-${c.id}`} label='Add an addendum (signed with your name; cannot be edited)' value={addendumDrafts[c.id] || ''}
                          onChange={val => setAddendumDrafts(d => ({ ...d, [c.id]: val }))} rows={2} placeholder='Correction or later finding…' />
                      </div>
                      <GhostBtn onClick={() => saveAddendum(c.id)} disabled={addendumSaving === c.id}>{addendumSaving === c.id ? 'Saving…' : 'Add addendum'}</GhostBtn>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </section>
        </Card>
      )}
      <Card style={{ padding: '20px', marginBottom: '14px' }}>
        <div style={{ fontSize: '15px', fontWeight: '800', marginBottom: '14px', color: navy }}>Clinical Assessment</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {templates.length > 0 && (
            <Sel id='dc-template' label='Specialty template' value={consult.templateKey} onChange={v => c('templateKey', v)} placeholder='No template (core consultation)'
              options={templates.map(t => ({ value: t.key, label: `${t.specialty}: ${t.name}` }))} />
          )}
          <Textarea id='dc-pc' label='Presenting Complaint *' value={consult.pc} onChange={v => c('pc', v)} rows={2} helperText='Starts from the presenting concern recorded at triage.' />
          <Textarea id='dc-hpi' label='History of Presenting Illness' value={consult.hpi} onChange={v => c('hpi', v)} placeholder='Onset, duration, severity, progression, associated symptoms...' rows={4} />
          <Textarea id='dc-ros' label='Review of Systems' value={consult.ros} onChange={v => c('ros', v)} rows={3} />
          <Textarea id='dc-exam' label='Examination' value={consult.exam} onChange={v => c('exam', v)} placeholder='General appearance, systemic examination...' rows={3} />
          {template && template.sections.map(sec => (
            <Textarea key={sec.key} id={`dc-sec-${sec.key}`} label={`${sec.label}${sec.required ? ' *' : ''}`} value={consult.sections?.[sec.key]} rows={2}
              onChange={v => setConsult(p => ({ ...p, sections: { ...(p.sections || {}), [sec.key]: v } }))} helperText={sec.hint || undefined} />
          ))}
          <Textarea id='dc-assessment' label='Assessment' value={consult.assessment} onChange={v => c('assessment', v)} rows={2} />
          <Inp id='dc-dx1' label='Primary Diagnosis *' value={consult.dx1} onChange={v => c('dx1', v)} placeholder='e.g. Hypertensive crisis, Malaria, Peptic Ulcer Disease' required />
          <Inp id='dc-dx2' label='Secondary Diagnosis (optional)' value={consult.dx2} onChange={v => c('dx2', v)} placeholder='Additional diagnosis...' />
          <Textarea id='dc-plan' label='Management Plan *' value={consult.plan} onChange={v => c('plan', v)} rows={3} />
          <Textarea id='dc-notes' label='Clinical Notes' value={consult.notes} onChange={v => c('notes', v)} placeholder='Additional observations...' rows={2} />
          <div style={{ fontSize: '12px', color: gray500 }}>Signed under your name ({staffName}) when sent. A signed consultation cannot be changed; add an addendum later.</div>
        </div>
      </Card>
      <Card style={{ padding: '20px', marginBottom: '14px' }}>
        <div style={{ fontSize: '15px', fontWeight: '800', marginBottom: '14px', color: navy }}>Prescription. Sends to Pharmacy</div>
        <div style={{ position: 'relative', marginBottom: '12px' }}>
          <input value={medSearch} onChange={e => setMedSearch(e.target.value)} placeholder='Search medicines from inventory...'
            style={{ width: '100%', padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', outline: 'none', boxSizing: 'border-box', color: navy }} />
          {medSearch && medicines.length > 0 && (
            <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.md, boxShadow: theme.elevation[3], zIndex: 10, marginTop: '4px', overflow: 'hidden' }}>
              {medicines.map(m => (
                <button key={m.id} onClick={() => addMed(m)} style={{ width: '100%', padding: '10px 14px', border: 'none', background: 'white', cursor: 'pointer', textAlign: 'left', borderBottom: `1px solid ${gray100}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div><div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '700', fontSize: '13px', color: navy }}><PillIcon size={13} color={tealDeep} /> {m.name}</div><div style={{ fontSize: '11px', color: gray500 }}>{m.generic_name || ''} · {m.stock} in stock</div></div>
                  <span style={{ color: tealDeep, fontWeight: '700', fontSize: '12px' }}>+ Add</span>
                </button>
              ))}
            </div>
          )}
        </div>
        {meds.length === 0 ? <div style={{ textAlign: 'center', padding: '14px', color: gray400, fontSize: '13px', border: `1px dashed ${border}`, borderRadius: theme.radius.md }}>Search and add medicines above</div>
          : meds.map((med, idx) => (
            <div key={idx} style={{ padding: '12px', borderRadius: theme.radius.md, border: `1px solid ${border}`, marginBottom: '10px', background: bg }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '700', fontSize: '13px', color: navy }}><PillIcon size={14} color={tealDeep} /> {med.name}</div>
                <button onClick={() => setMeds(prev => prev.filter((_, i) => i !== idx))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: danger, fontWeight: '700', fontSize: '12px' }}>Remove</button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px' }}>
                <Inp id={`med-${idx}-strength`} label='Strength' value={med.strength} onChange={v => updMed(idx, 'strength', v)} placeholder='e.g. 500mg' />
                <Inp id={`med-${idx}-form`} label='Dosage form' value={med.dosage_form} onChange={v => updMed(idx, 'dosage_form', v)} placeholder='e.g. Tablet' />
                <Inp id={`med-${idx}-dose`} label='Dose *' value={med.dose} onChange={v => updMed(idx, 'dose', v)} placeholder='e.g. 1 tablet' />
                <Inp id={`med-${idx}-freq`} label='Frequency *' value={med.freq} onChange={v => updMed(idx, 'freq', v)} placeholder='e.g. Twice daily' />
                <Inp id={`med-${idx}-dur`} label='Duration' value={med.dur} onChange={v => updMed(idx, 'dur', v)} placeholder='e.g. 5 days' />
                <Inp id={`med-${idx}-qty`} label='Quantity to supply *' value={med.quantity} onChange={v => updMed(idx, 'quantity', v)} placeholder='e.g. 10' />
                <Sel id={`med-${idx}-route`} label='Route' value={med.route} onChange={v => updMed(idx, 'route', v)} options={['Oral', 'IV', 'IM', 'SC', 'Topical', 'Inhalation', 'Sublingual', 'Rectal', 'Other']} />
              </div>
              <div style={{ marginTop: '8px' }}><Inp id={`med-${idx}-instructions`} label='Instructions' value={med.instructions} onChange={v => updMed(idx, 'instructions', v)} placeholder='e.g. Take after meals' /></div>
            </div>
          ))}
        <div style={{ fontSize: '12px', color: gray500, marginTop: '10px' }}>Lab tests and scans are requested under "Send Patient To" below.</div>
      </Card>
      <Card style={{ padding: '20px', marginBottom: '14px' }}>
        <div style={{ fontSize: '15px', fontWeight: '800', marginBottom: '14px', color: navy }}>Disposition & Follow-up</div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
          {['Discharge', 'Admit', 'Refer to Specialist', 'Emergency Transfer'].map(v => (
            <label key={v} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 12px', borderRadius: theme.radius.md, border: `1px solid ${consult.disposition === v ? tealDeep : border}`, background: consult.disposition === v ? tealMist : 'white', cursor: 'pointer', fontSize: '13px', color: navy }}>
              <input type='radio' checked={consult.disposition === v} onChange={() => c('disposition', v)} style={{ accentColor: tealDeep }} />{v}
            </label>
          ))}
        </div>
        {consult.disposition === 'Admit' && <Inp label='Ward / Bed' value={consult.ward} onChange={v => c('ward', v)} placeholder='e.g. Male Medical Ward, Bed 5' />}
        {consult.disposition === 'Refer to Specialist' && <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' }}>
          <Inp id='dc-ref-dest' label='Referral Destination *' value={consult.refDest} onChange={v => c('refDest', v)} placeholder='e.g. LUTH Cardiology' required />
          <Textarea label='Reason' value={consult.refReason} onChange={v => c('refReason', v)} rows={2} />
        </div>}
        <Textarea label='Patient Counselling & Instructions' value={consult.counselling} onChange={v => c('counselling', v)} placeholder='Diet, lifestyle, medication compliance...' rows={2} />
        <div style={{ marginTop: '12px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
          <Inp id='dc-fu-date' label='Follow-up Date' value={consult.fuDate} onChange={v => c('fuDate', v)} type='date' />
          <Inp id='dc-fu-clinic' label='Follow-up Clinic' value={consult.fuClinic} onChange={v => c('fuClinic', v)} placeholder='e.g. General OPD' />
          <Inp id='dc-fu-reason' label='Follow-up Reason' value={consult.fuReason} onChange={v => c('fuReason', v)} />
        </div>
        <div style={{ fontSize: '12px', color: gray500, marginTop: '6px' }}>A follow-up date books the follow-up with the consultation.</div>
      </Card>
      {/* Destination Selection */}
      <Card style={{ padding: '20px', marginBottom: '14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '15px', fontWeight: '800', marginBottom: '14px', color: navy }}><Send size={16} color={tealDeep} /> Send Patient To</div>
        <div style={{ fontSize: '12px', color: gray500, marginBottom: '12px' }}>Select all that apply. The patient is sent to each department you select.</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* Pharmacy */}
          <label style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '14px', borderRadius: theme.radius.md, border: `2px solid ${destinations.pharmacy ? tealDeep : border}`, background: destinations.pharmacy ? tealMist : 'white', cursor: 'pointer' }}>
            <input type='checkbox' checked={destinations.pharmacy} onChange={e => setDestinations(p => ({ ...p, pharmacy: e.target.checked }))} style={{ width: '18px', height: '18px', accentColor: tealDeep }} />
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}><PillIcon size={18} color={tealDeep} /><div><div style={{ fontWeight: '700', fontSize: '14px', color: navy }}>Pharmacy</div><div style={{ fontSize: '12px', color: gray500 }}>Send prescription for dispensing</div></div></div>
          </label>
          {/* Lab */}
          <label style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '14px', borderRadius: theme.radius.md, border: `2px solid ${destinations.lab ? warning : border}`, background: destinations.lab ? warningBg : 'white', cursor: 'pointer' }}>
            <input type='checkbox' checked={destinations.lab} onChange={e => setDestinations(p => ({ ...p, lab: e.target.checked }))} style={{ width: '18px', height: '18px', accentColor: warning }} />
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}><Microscope size={18} color={warning} /><div><div style={{ fontWeight: '700', fontSize: '14px', color: navy }}>Laboratory</div><div style={{ fontSize: '12px', color: gray500 }}>Send blood tests and investigations</div></div></div>
          </label>
          {/* Imaging */}
          <label style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '14px', borderRadius: theme.radius.md, border: `2px solid ${destinations.imaging ? info : border}`, background: destinations.imaging ? infoBg : 'white', cursor: 'pointer' }}>
            <input type='checkbox' checked={destinations.imaging} onChange={e => setDestinations(p => ({ ...p, imaging: e.target.checked }))} style={{ width: '18px', height: '18px', accentColor: info }} />
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}><Scan size={18} color={info} /><div><div style={{ fontWeight: '700', fontSize: '14px', color: navy }}>Imaging / Radiology</div><div style={{ fontSize: '12px', color: gray500 }}>Send X-ray, USS, CT scan requests</div></div></div>
          </label>
        </div>

        {/* Lab test entry */}
        {destinations.lab && (
          <div style={{ marginTop: '16px', padding: '14px', borderRadius: theme.radius.md, background: warningBg, border: `1px solid ${warning}` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '700', fontSize: '13px', marginBottom: '10px', color: navy }}><Microscope size={14} color={warning} /> Lab Tests to Order</div>
            <div style={{ display: 'flex', gap: '8px', marginBottom: '10px' }}>
              <input value={labTestInput} onChange={e => setLabTestInput(e.target.value)} placeholder='Type test name and press Add'
                style={{ flex: 1, padding: '8px 12px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, fontSize: '13px', outline: 'none', color: navy }}
                onKeyDown={e => { if (e.key === 'Enter' && labTestInput.trim()) { setLabTests(prev => [...prev, labTestInput.trim()]); setLabTestInput('') } }} />
              <button onClick={() => { if (labTestInput.trim()) { setLabTests(prev => [...prev, labTestInput.trim()]); setLabTestInput('') } }}
                style={{ padding: '8px 14px', borderRadius: theme.radius.sm, border: 'none', background: warning, color: 'white', fontWeight: '700', cursor: 'pointer', fontSize: '13px' }}>Add</button>
            </div>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '8px' }}>
              {['Malaria RDT', 'FBC', 'PCV', 'Blood Sugar', 'Widal', 'Urinalysis', 'LFT', 'KFT', 'HIV', 'HBsAg'].map(t => { const on = labTests.includes(t); return (
                <button key={t} onClick={() => !on && setLabTests(prev => [...prev, t])}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', padding: '4px 10px', borderRadius: theme.radius.sm, border: `1px solid ${on ? warning : border}`, background: on ? warningBg : 'white', color: on ? warning : gray600, fontWeight: '600', fontSize: '11px', cursor: 'pointer' }}>
                  {on ? <Check size={11} /> : <Plus size={11} />}{t}
                </button>
              )})}
            </div>
            {labTests.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {labTests.map((t, i) => (
                  <span key={i} style={{ display: 'flex', alignItems: 'center', gap: '4px', padding: '4px 10px', borderRadius: theme.radius.full, background: 'white', border: `1px solid ${warning}`, color: warning, fontSize: '12px', fontWeight: '600' }}>
                    {t}
                    <button onClick={() => setLabTests(prev => prev.filter((_, j) => j !== i))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: warning, fontWeight: '900', fontSize: '14px', lineHeight: 1 }}>×</button>
                  </span>
                ))}
              </div>
            )}
            <Sel label='Priority' value={consult.labPriority} onChange={v => setConsult(p => ({ ...p, labPriority: v }))} options={['routine', 'urgent', 'stat']} style={{ marginTop: '10px' }} />
          </div>
        )}

        {/* Imaging entry */}
        {destinations.imaging && (
          <div style={{ marginTop: '16px', padding: '14px', borderRadius: theme.radius.md, background: infoBg, border: `1px solid ${info}` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '700', fontSize: '13px', marginBottom: '10px', color: navy }}><Scan size={14} color={info} /> Imaging Requests</div>
            {imagingRequests.map((img, i) => (
              <div key={i} style={{ marginBottom: '12px', padding: '12px', borderRadius: theme.radius.sm, background: 'white', border: `1px solid ${border}` }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '8px' }}>
                  <Sel label='Scan Type' value={img.scan_type} onChange={v => setImagingRequests(prev => prev.map((x, j) => j === i ? { ...x, scan_type: v } : x))} options={['X-ray', 'Ultrasound (USS)', 'CT Scan', 'MRI', 'Echocardiogram', 'Mammogram', 'Other']} />
                  <Sel label='Body Part' value={img.body_part} onChange={v => setImagingRequests(prev => prev.map((x, j) => j === i ? { ...x, body_part: v } : x))} options={['Chest', 'Abdomen', 'Pelvis', 'Head', 'Spine', 'Upper Limb', 'Lower Limb', 'Neck', 'Heart', 'Other']} />
                </div>
                <Inp label='Clinical Information' value={img.clinical_info} onChange={v => setImagingRequests(prev => prev.map((x, j) => j === i ? { ...x, clinical_info: v } : x))} placeholder='Reason for scan...' />
                {imagingRequests.length > 1 && <button onClick={() => setImagingRequests(prev => prev.filter((_, j) => j !== i))} style={{ marginTop: '6px', background: 'none', border: 'none', color: danger, cursor: 'pointer', fontSize: '12px', fontWeight: '700' }}>Remove</button>}
              </div>
            ))}
            <button onClick={() => setImagingRequests(prev => [...prev, { scan_type: '', body_part: '', clinical_info: '' }])}
              style={{ padding: '7px 14px', borderRadius: theme.radius.sm, border: `1px dashed ${info}`, background: 'white', color: info, fontWeight: '700', fontSize: '12px', cursor: 'pointer' }}>+ Add Another Scan</button>
          </div>
        )}
      </Card>

      <Card style={{ padding: '20px', marginBottom: '14px' }}>
        <div style={{ fontSize: '15px', fontWeight: '800', marginBottom: '6px', color: navy }}>Progress note</div>
        <div style={{ fontSize: '12px', color: gray500, marginBottom: '10px' }}>For a patient you are already managing (for example after results). Signed when saved; separate from the consultation.</div>
        <div style={{ display: 'grid', gap: '10px' }} aria-busy={progressSaving}>
          <Inp id='dc-progress-title' label='Title' value={progress.title} onChange={v => setProgress(p => ({ ...p, title: v }))} placeholder='e.g. Review of results' />
          <Textarea id='dc-progress-body' label='Note' value={progress.body} onChange={v => setProgress(p => ({ ...p, body: v }))} rows={3} />
          <div><GhostBtn onClick={saveProgressNote} disabled={progressSaving}>{progressSaving ? 'Saving…' : 'Sign progress note'}</GhostBtn></div>
        </div>
      </Card>

      {/* Communication thread */}
      {messages.length > 0 && (
        <Card style={{ padding: '20px', marginBottom: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '15px', fontWeight: '800', marginBottom: '14px', color: navy }}><MessageCircle size={16} color={tealDeep} /> Patient Communications</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '200px', overflowY: 'auto' }}>
            {messages.map(m => { const isDoctor = m.sender_role === 'Doctor'; return (
              <div key={m.id} style={{ padding: '10px 14px', borderRadius: theme.radius.md, background: isDoctor ? infoBg : tealMist, border: `1px solid ${isDoctor ? infoBg : tealMist}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                  <span style={{ fontSize: '11px', fontWeight: '700', color: isDoctor ? info : tealDeep }}>{m.sender_name}, {m.sender_role} ({m.department})</span>
                  <span style={{ fontSize: '10px', color: gray400 }}>{m.created_at?.replace('T', ' ').slice(0, 16)}</span>
                </div>
                <div style={{ fontSize: '13px', color: navy }}>{m.message}</div>
              </div>
            )})}
          </div>
        </Card>
      )}

      <button onClick={sendToPharmacy} disabled={saving}
        style={{ width: '100%', padding: '14px', borderRadius: theme.radius.md, border: 'none', background: saving ? theme.gray200 : tealDeep, color: saving ? gray400 : 'white', fontWeight: '800', fontSize: '15px', cursor: saving ? 'not-allowed' : 'pointer' }}>
        {saving ? 'Saving...' : 'Save & Send to Selected Departments →'}
      </button>
      <Toast msg={msg} type={type} actionLabel={actionLabel} onAction={onAction} />
    </div>
  )

  if (done) return (
    <div style={{ textAlign: 'center', padding: '40px 20px' }}>
      <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '16px' }}><CheckCircle size={52} color={success} /></div>
      <div style={{ fontSize: '22px', fontWeight: '900', marginBottom: '8px', color: navy }}>Consultation Saved!</div>
      <div style={{ fontSize: '14px', color: gray500, marginBottom: '12px' }}>Patient: <strong>{selected.full_name}</strong></div>
      <div style={{ fontSize: '13px', color: gray600, marginBottom: '8px' }}>Doctor: <strong>{staffName}</strong></div>
      <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap', marginBottom: '24px' }}>
        {sentTo.includes('pharmacy') && <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 16px', borderRadius: theme.radius.full, background: tealMist, border: `1px solid ${tealMist}`, fontSize: '13px', color: tealDeep, fontWeight: '700' }}><PillIcon size={14} /> Prescription sent to Pharmacy</div>}
        {sentTo.includes('lab') && <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 16px', borderRadius: theme.radius.full, background: warningBg, border: `1px solid ${warning}`, fontSize: '13px', color: warning, fontWeight: '700' }}><Microscope size={14} /> Lab request sent</div>}
        {sentTo.includes('imaging') && <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 16px', borderRadius: theme.radius.full, background: infoBg, border: `1px solid ${info}`, fontSize: '13px', color: info, fontWeight: '700' }}><Scan size={14} /> Imaging request sent</div>}
        {outcome && <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 16px', borderRadius: theme.radius.full, background: successBg, border: `1px solid ${success}`, fontSize: '13px', color: success, fontWeight: '700' }}><CheckCircle size={14} /> Patient: {VISIT_STATUS_LABEL[outcome] || outcome}</div>}
      </div>
      <div><TealBtn onClick={() => { setSelected(null); setDone(false); setTriageData(null); setMessages([]); load() }}>Back to Patient List</TealBtn></div>
    </div>
  )

  return (
    <div>
      <SectionHead title='Doctor Consultation' sub='Patients waiting to see doctor' />
      <PharmacyQueries businessId={brand?.id} />
      <div style={{ position: 'relative', marginBottom: '16px' }}>
        <SearchIcon size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: gray400 }} />
        <input value={searchTerm} onChange={e => setSearchTerm(e.target.value)} placeholder='Search any patient across all departments by name, reg number or phone number.'
          style={{ width: '100%', padding: '11px 12px 11px 34px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', outline: 'none', boxSizing: 'border-box', color: navy, fontFamily: theme.fontFamily }} />
      </div>
      {loading ? <Loading /> : loadError ? <ErrorState message={loadError} onRetry={load} /> : patients.length === 0 ? (
        <Empty icon={<Stethoscope size={40} />} message={searchTerm.trim() ? 'No patients match your search' : 'No patients waiting for doctor'} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {patients.map(p => (
            <Card key={p.id} style={{ padding: '18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                <Avatar name={p.full_name} size={44} />
                <div>
                  <div style={{ fontWeight: '800', fontSize: '15px', color: navy }}>{p.full_name}</div>
                  <div style={{ fontSize: '12px', color: gray500, marginTop: '2px' }}>{p.reg_no} · {p.phone}</div>
                  <div style={{ fontSize: '12px', color: gray500, marginTop: '2px' }}>{p.department || 'General OPD'}{p.assigned_doctor ? ' · ' + p.assigned_doctor : ''}</div>
                  {p.concern && <div style={{ fontSize: '12px', color: navy, marginTop: '2px' }}>Concern: {p.concern}</div>}
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '4px' }}>
                    {p.escalations > 0 && <Pill label={`Escalated (${p.escalationUrgency || 'open'})`} type='red' />}
                    {p.emergency && <Pill label='Emergency' type='red' />}
                    {p.priority && <Pill label={`Priority: ${p.priority}`} type={p.priorityRank === 1 ? 'red' : 'amber'} />}
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <StatusBadge status={p.status} />
                <TealBtn onClick={() => openPatient(p)}>Open File</TealBtn>
              </div>
            </Card>
          ))}
        </div>
      )}
      <Toast msg={msg} type={type} actionLabel={actionLabel} onAction={onAction} />
    </div>
  )
}
