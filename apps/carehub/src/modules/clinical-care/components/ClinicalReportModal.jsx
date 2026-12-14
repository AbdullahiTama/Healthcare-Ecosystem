import { useEffect, useRef, useState } from 'react'
import { FileText } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Modal, TealBtn, GhostBtn, Inp } from '../../../components/ui'
import DocumentPreview from '../../../components/documents/DocumentPreview'
import { consultationRepository as defaultConsultations } from '../../consultation/repositories'
import {
  patientRepository as defaultPatients, vitalsRepository as defaultVitals, followUpRepository as defaultFollowUps,
  treatmentRepository as defaultTreatments, medicationRepository as defaultMedications, chronicRepository as defaultChronic,
  clinicalReportRepository as defaultReports,
} from '../repositories'
import { REPORT_SECTIONS, ALL_SECTIONS, reportChoiceErrors, loadReportData, buildClinicalReport, reportErrorMessage } from '../services/clinicalReport'

const { navy, gray600, border, danger, tealDeep, tealMist } = theme
const legend = { fontSize: 12, fontWeight: 800, color: navy, padding: 0, marginBottom: 8 }
const fieldset = { border: 'none', padding: 0, margin: 0 }

export const DEFAULT_REPORT_REPOS = {
  patients: defaultPatients, consultations: defaultConsultations, vitals: defaultVitals, followUps: defaultFollowUps,
  treatments: defaultTreatments, medications: defaultMedications, chronic: defaultChronic, reports: defaultReports,
}

// A patient's clinical report: choose the parts of the record and the period, then the whole report is shown and can
// be printed, saved as a PDF or shared. Producing it is recorded first (no audit row, no report), and each print, save
// or share after it is recorded too.
export default function ClinicalReportModal({ show, onClose, brand, patient, staffName = '', today, repos = DEFAULT_REPORT_REPOS, previewActions }) {
  const r = { ...DEFAULT_REPORT_REPOS, ...repos }
  const [choice, setChoice] = useState({ sections: ALL_SECTIONS, period: 'all', from: '', to: '' })
  const [errors, setErrors] = useState({})
  const [state, setState] = useState('choose') // choose | preparing | ready
  const [error, setError] = useState('')
  const [report, setReport] = useState(null)
  const live = useRef(true)

  useEffect(() => {
    live.current = true
    if (show) {
      setChoice({ sections: ALL_SECTIONS, period: 'all', from: '', to: '' })
      setErrors({}); setError(''); setState('choose'); setReport(null)
    }
    return () => { live.current = false }
  }, [show, patient?.id])

  if (!patient) return null
  const range = choice.period === 'range' ? { from: choice.from, to: choice.to } : { from: '', to: '' }
  const toggle = (key) => setChoice((c) => ({ ...c, sections: c.sections.includes(key) ? c.sections.filter((k) => k !== key) : [...c.sections, key] }))

  async function prepare() {
    const found = reportChoiceErrors({ sections: choice.sections, ...range }, today)
    if (choice.period === 'range' && !range.from && !range.to) found.from = 'Choose a start date, an end date or both.'
    setErrors(found)
    setError('')
    if (Object.keys(found).length) return
    setState('preparing')
    try {
      const data = await loadReportData({ clientId: patient.id, businessId: brand.id, sections: choice.sections }, r)
      const built = buildClinicalReport(data, { brand, choice: { sections: choice.sections, ...range }, today, preparedBy: staffName })
      const scope = { kind: 'patient', sections: built.sections, ...(range.from ? { from: range.from } : {}), ...(range.to ? { to: range.to } : {}) }
      await r.reports.log(patient.id, 'generated', { ...scope, records: built.records })
      if (!live.current) return
      setReport({ document: built.document, scope })
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: preparing the clinical report failed:', e?.message)
      if (!live.current) return
      setError(reportErrorMessage(e))
      setState('choose')
    }
  }

  if (state === 'ready' && report) {
    return (
      <DocumentPreview show={show} onClose={onClose} document={report.document} actions={previewActions}
        onAction={(step) => r.reports.log(patient.id, step, report.scope)} />
    )
  }

  const preparing = state === 'preparing'
  return (
    <Modal show={show} onClose={preparing ? () => {} : onClose} preventClose={preparing} title={'Clinical report: ' + (patient.full_name || '')} wide
      footer={
        <>
          <GhostBtn onClick={onClose} disabled={preparing} style={{ flex: 1, padding: 12 }}>Cancel</GhostBtn>
          <TealBtn onClick={prepare} disabled={preparing} aria-busy={preparing || undefined} style={{ flex: 1, padding: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
            <FileText size={14} aria-hidden='true' /> {preparing ? 'Preparing the report…' : 'Prepare report'}
          </TealBtn>
        </>
      }>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <p style={{ fontSize: 12.5, color: gray600, margin: 0, lineHeight: 1.55 }}>
          The report is shown in full first; then print it, save it as a PDF or share it. Producing, printing, saving and sharing it are recorded with your name.
        </p>
        <fieldset style={fieldset} aria-describedby={errors.sections ? 'report-sections-error' : undefined}>
          <legend style={legend}>Include</legend>
          <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <GhostBtn onClick={() => setChoice((c) => ({ ...c, sections: ALL_SECTIONS }))} disabled={preparing}>Select all</GhostBtn>
            <GhostBtn onClick={() => setChoice((c) => ({ ...c, sections: [] }))} disabled={preparing}>Clear</GhostBtn>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 8 }}>
            {REPORT_SECTIONS.map((s) => {
              const on = choice.sections.includes(s.key)
              return (
                <label key={s.key} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 12px', borderRadius: 10, border: `1px solid ${on ? tealDeep : border}`, background: on ? tealMist : 'white', cursor: 'pointer' }}>
                  <input type='checkbox' name='report-section' value={s.key} checked={on} onChange={() => toggle(s.key)} disabled={preparing} style={{ marginTop: 3, accentColor: tealDeep }} />
                  <span><span style={{ display: 'block', fontSize: 13, fontWeight: 700, color: navy }}>{s.label}</span><span style={{ fontSize: 12, color: gray600 }}>{s.description}</span></span>
                </label>
              )
            })}
          </div>
          {errors.sections && <div id='report-sections-error' role='alert' style={{ fontSize: 12, color: danger, marginTop: 6 }}>{errors.sections}</div>}
        </fieldset>
        <fieldset style={fieldset}>
          <legend style={legend}>Period</legend>
          <div role='radiogroup' aria-label='Period' style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13, color: navy }}>
            {[['all', 'The whole history'], ['range', 'Records within dates']].map(([value, label]) => (
              <label key={value} style={{ display: 'inline-flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                <input type='radio' name='report-period' value={value} checked={choice.period === value} disabled={preparing}
                  onChange={() => setChoice((c) => ({ ...c, period: value }))} style={{ accentColor: tealDeep }} />
                {label}
              </label>
            ))}
          </div>
          {choice.period === 'range' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, marginTop: 10 }}>
              <Inp id='report-from' label='From' type='date' max={today} value={choice.from} onChange={(v) => setChoice((c) => ({ ...c, from: v }))} error={errors.from} />
              <Inp id='report-to' label='To' type='date' value={choice.to} onChange={(v) => setChoice((c) => ({ ...c, to: v }))} error={errors.to} />
            </div>
          )}
          {choice.period === 'range' && (
            <div style={{ fontSize: 12, color: gray600, marginTop: 6 }}>Records are included by their own date. The patient summary always describes the patient now.</div>
          )}
        </fieldset>
        {preparing && <div role='status' style={{ fontSize: 12.5, color: gray600 }}>Reading the patient’s record…</div>}
        {error && <div role='alert' style={{ fontSize: 12.5, color: danger, fontWeight: 600 }}>{error}</div>}
      </div>
    </Modal>
  )
}
