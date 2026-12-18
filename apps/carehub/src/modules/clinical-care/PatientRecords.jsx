import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { AlertTriangle, ArrowLeft, ClipboardPlus, FileText, IdCard, Pencil } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Pill, Avatar, Loading, Empty, ErrorState, TealBtn, GhostBtn, Modal, Sel, Inp, Textarea, Toggle } from '../../components/ui'
import { Chips } from '../consultation/formParts'
import { consultationRepository as defaultRepository } from '../consultation/repositories'
import { patientRepository as defaultPatients, vitalsRepository as defaultVitals, followUpRepository as defaultFollowUps, treatmentRepository as defaultTreatments, medicationRepository as defaultMedications, chronicRepository as defaultChronic, clinicalReportRepository as defaultReports } from './repositories'
import { BLOOD_GROUPS, MEDICAL_OPTIONS, CONSULTATION_TYPE_LABEL, consultationErrorMessage } from './services/consultationForm'
import PatientSearch from './components/PatientSearch'
import ConsultationDetailModal from './components/ConsultationDetailModal'
import RouteNotice from './components/RouteNotice'
import { VitalsCard, FollowUpsCard, TreatmentsCard } from './components/PatientClinicalCards'
import PatientMedications from './components/PatientMedications'
import PatientChronic from './components/PatientChronic'
import ClinicalReportModal from './components/ClinicalReportModal'
import { todayDate } from '../../lib/utils'

const { navy, gray500, gray600, border, danger } = theme
const h2 = { fontSize: 15, fontWeight: 800, color: navy, margin: 0 }
const when = (v) => (v ? new Date(v).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '')

function ageFrom(dob) {
  if (!dob) return ''
  const b = new Date(dob)
  if (Number.isNaN(b.getTime())) return ''
  const now = new Date()
  let age = now.getFullYear() - b.getFullYear()
  if (now.getMonth() < b.getMonth() || (now.getMonth() === b.getMonth() && now.getDate() < b.getDate())) age -= 1
  return age >= 0 ? age + ' years' : ''
}

// Patient Records: one permanent clinical record per patient. Find them by name, phone or Patient ID; their record
// shows who they are, their clinical baseline (allergies first) and every consultation in date order, with the
// pharmacist's own drafts for them marked as drafts.
export default function PatientRecords({ brand, staffId = null, staffName = '', showToast = () => {}, repository = defaultRepository, patients = defaultPatients, vitals = defaultVitals, followUps = defaultFollowUps, treatments = defaultTreatments, medications = defaultMedications, chronic = defaultChronic, reports = defaultReports, previewActions }) {
  const [params, setParams] = useSearchParams()
  const patientId = params.get('patient')
  if (patientId) {
    return <PatientRecord key={patientId} brand={brand} clientId={patientId} consultationId={params.get('consultation')}
      repository={repository} patients={patients} vitals={vitals} followUps={followUps} treatments={treatments} medications={medications} chronic={chronic} reports={reports} previewActions={previewActions} staffId={staffId} staffName={staffName} showToast={showToast}
      onBack={() => setParams({})} onCloseConsultation={() => setParams({ patient: patientId }, { replace: true })} />
  }
  return (
    <Card style={{ padding: 18 }}>
      <h2 style={{ ...h2, marginBottom: 4 }}>Patient records</h2>
      <p style={{ fontSize: 12.5, color: gray500, margin: '0 0 12px' }}>Each patient has one record, whatever the visit. Search before adding someone new.</p>
      <PatientSearch businessId={brand?.id} patients={patients} actionLabel='Open the record of' autoFocus onSelect={(p) => setParams({ patient: p.id })} />
    </Card>
  )
}

function PatientRecord({ brand, clientId, consultationId, repository, patients, vitals, followUps, treatments, medications, chronic, reports, previewActions, staffId, staffName, showToast, onBack, onCloseConsultation }) {
  const navigate = useNavigate()
  const [state, setState] = useState('loading') // loading | ready | missing | error
  const [client, setClient] = useState(null)
  const [profile, setProfile] = useState(null)
  const [history, setHistory] = useState([])
  const [open, setOpen] = useState(null)
  const [editing, setEditing] = useState(false)
  const [assigning, setAssigning] = useState(false)
  const [reporting, setReporting] = useState(false)
  // Counts follow-ups saved from a programme's page, so the Follow-ups card and the chronic care links reload.
  const [followUpsSaved, setFollowUpsSaved] = useState(0)

  const load = useCallback(async () => {
    setState('loading')
    try {
      const [c, p, rows] = await Promise.all([
        patients.getPatient(clientId, brand.id),
        patients.getProfile(clientId),
        repository.getPatientConsultations(clientId, brand.id),
      ])
      if (!c || c.merged_into_client_id) { setState('missing'); return }
      setClient(c)
      setProfile(p)
      setHistory(rows || [])
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: patient record load failed:', e?.message)
      setState('error')
    }
  }, [clientId, brand?.id, patients, repository])

  useEffect(() => { load() }, [load])

  // ?consultation=<id> opens that consultation (after completing one, or from a link).
  useEffect(() => {
    if (state !== 'ready' || !consultationId) return
    const row = history.find((r) => r.id === consultationId && r.status === 'signed')
    if (row) setOpen(row)
  }, [state, consultationId, history])

  async function assignId() {
    setAssigning(true)
    try {
      const p = await patients.ensureProfile(clientId)
      setProfile(p)
      showToast('Patient ID ' + (p?.patient_no || '') + ' assigned.', { type: 'success' })
    } catch (e) {
      console.error('Clinical Care: assigning a Patient ID failed:', e?.message)
      showToast(consultationErrorMessage(e, 'The Patient ID could not be assigned. Check your connection and try again.'), { type: 'error' })
    }
    setAssigning(false)
  }

  if (state === 'loading') return <Loading text='Opening the patient record...' />
  if (state === 'error') return <ErrorState message='The patient record could not be loaded. Check your connection and try again.' onRetry={load} />
  if (state === 'missing') {
    return <Empty icon={<FileText size={40} color={theme.gray300} strokeWidth={1.5} />} title='Patient not found'
      description='They may have been merged into another record or removed.' action='Back to search' onAction={onBack} />
  }

  const allergyText = profile && [profile.drug_allergies && 'Drugs: ' + profile.drug_allergies, profile.food_allergies && 'Food: ' + profile.food_allergies, profile.other_allergies && 'Other: ' + profile.other_allergies].filter(Boolean).join(' · ')
  const conditions = [...(profile?.medical_conditions || []).filter((c) => c !== 'Other' && c !== 'None'), profile?.medical_other].filter(Boolean)
  const drafts = history.filter((r) => r.status === 'draft')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <RouteNotice />
      <div>
        <GhostBtn onClick={onBack}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><ArrowLeft size={14} aria-hidden='true' /> All patients</span></GhostBtn>
      </div>

      <Card style={{ padding: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <Avatar name={client.full_name} size={52} />
          <div style={{ flex: '1 1 200px', minWidth: 0 }}>
            <h2 style={{ ...h2, fontSize: 18 }}>{client.full_name}</h2>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 4 }}>
              {profile?.patient_no
                ? <Pill label={'Patient ID ' + profile.patient_no} type='teal' />
                : <>
                    <Pill label='No Patient ID yet' type='gray' />
                    <GhostBtn onClick={assignId} disabled={assigning}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><IdCard size={14} aria-hidden='true' /> {assigning ? 'Assigning…' : 'Assign Patient ID'}</span></GhostBtn>
                  </>}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <GhostBtn onClick={() => setReporting(true)}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><FileText size={14} aria-hidden='true' /> Clinical report</span>
            </GhostBtn>
            <TealBtn onClick={() => navigate('/dashboard/consultation/new?client=' + client.id)}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><ClipboardPlus size={14} aria-hidden='true' /> New consultation</span>
            </TealBtn>
          </div>
        </div>
        <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px 16px', margin: '16px 0 0' }}>
          {[
            ['Phone', client.phone], ['Email', client.email], ['Sex', client.gender],
            ['Date of birth', client.date_of_birth ? client.date_of_birth + (ageFrom(client.date_of_birth) ? ' (' + ageFrom(client.date_of_birth) + ')' : '') : ''],
            ['Address', client.address], ['Next of kin', [client.next_of_kin_name, client.next_of_kin_phone].filter(Boolean).join(' · ')],
          ].map(([k, v]) => (
            <div key={k}>
              <dt style={{ fontSize: 11, fontWeight: 700, color: gray500, textTransform: 'uppercase', letterSpacing: '0.4px' }}>{k}</dt>
              <dd style={{ margin: '2px 0 0', fontSize: 13, color: v ? navy : gray500 }}>{v || 'Not recorded'}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <div role='note' aria-label='Allergies' style={{
        display: 'flex', gap: 10, alignItems: 'flex-start', padding: '12px 14px', borderRadius: theme.radius.md, fontSize: 13,
        background: allergyText ? theme.dangerBg : profile?.no_known_allergies ? theme.successBg : theme.warningBg,
        color: allergyText ? danger : profile?.no_known_allergies ? theme.success : theme.warning,
      }}>
        <AlertTriangle size={16} aria-hidden='true' style={{ flexShrink: 0, marginTop: 1 }} />
        <div><strong>Allergies: </strong>{allergyText || (profile?.no_known_allergies ? 'No known allergies' : 'Not recorded yet. Ask the patient and record it.')}</div>
      </div>

      <Card style={{ padding: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <h2 style={h2}>Clinical profile</h2>
          <GhostBtn onClick={() => setEditing(true)} style={{ marginLeft: 'auto' }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Pencil size={13} aria-hidden='true' /> Edit</span></GhostBtn>
        </div>
        <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px 16px', margin: 0 }}>
          {[
            ['Blood group', profile?.blood_group], ['Medical conditions', conditions.join(', ')],
            ['Surgical history', profile?.surgical_history], ['Notes', profile?.notes],
          ].map(([k, v]) => (
            <div key={k}>
              <dt style={{ fontSize: 11, fontWeight: 700, color: gray500, textTransform: 'uppercase', letterSpacing: '0.4px' }}>{k}</dt>
              <dd style={{ margin: '2px 0 0', fontSize: 13, color: v ? navy : gray500, whiteSpace: 'pre-wrap' }}>{v || 'Not recorded'}</dd>
            </div>
          ))}
        </dl>
        {profile?.updated_by_name && <div style={{ fontSize: 11.5, color: gray500, marginTop: 10 }}>Last updated by {profile.updated_by_name}{profile.updated_at ? ' on ' + when(profile.updated_at) : ''}.</div>}
        <div style={{ fontSize: 11.5, color: gray500, marginTop: 6 }}>Completed consultations add to this profile; they never erase an allergy already recorded.</div>
      </Card>

      <Card style={{ padding: 18 }}>
        <h2 style={{ ...h2, marginBottom: 10 }}>Chronic care</h2>
        <PatientChronic brand={brand} client={client} today={todayDate()} chronic={chronic} vitals={vitals} medications={medications} followUps={followUps} treatments={treatments}
          linksKey={followUpsSaved} showToast={showToast}
          onChanged={() => patients.getProfile(clientId).then(setProfile).catch((e) => console.warn('Clinical Care: profile failed to refresh:', e?.message))} />
      </Card>
      <Card style={{ padding: 18 }}>
        <h2 style={{ ...h2, marginBottom: 10 }}>Medications</h2>
        <PatientMedications brand={brand} client={client} today={todayDate()} medications={medications} consultations={repository} treatments={treatments} showToast={showToast} />
      </Card>
      <VitalsCard brand={brand} client={client} vitals={vitals} />
      <TreatmentsCard brand={brand} client={client} treatments={treatments} patients={patients} consultations={repository} followUps={followUps} staffId={staffId} showToast={showToast}
        onFollowUpsChanged={() => setFollowUpsSaved((n) => n + 1)} />
      <FollowUpsCard brand={brand} client={client} followUps={followUps} patients={patients} consultations={repository} treatments={treatments} showToast={showToast} refreshKey={followUpsSaved} />

      <Card style={{ padding: 18 }}>
        <h2 style={{ ...h2, marginBottom: 10 }}>Clinical history</h2>
        {history.length === 0 ? (
          <Empty icon={<FileText size={36} color={theme.gray300} strokeWidth={1.5} />} title='No consultations yet'
            description='Consultations completed for this patient appear here, newest first.' action='Start the first consultation'
            onAction={() => navigate('/dashboard/consultation/new?client=' + client.id)} />
        ) : (
          <ol aria-label='Consultations, newest first' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {history.map((r) => {
              const types = (r.data?.type_of_consultation?.selected || []).map((k) => CONSULTATION_TYPE_LABEL[k]).filter(Boolean)
              const isDraft = r.status === 'draft'
              return (
                <li key={r.id}>
                  <button type='button' onClick={() => (isDraft ? navigate('/dashboard/consultation/new?draft=' + r.id) : setOpen(r))}
                    aria-label={(isDraft ? 'Resume your draft from ' : 'Open the consultation of ') + (r.consultation_date || 'an unknown date')}
                    style={{ width: '100%', textAlign: 'left', display: 'flex', gap: 12, alignItems: 'center', padding: '12px 14px', border: `1px solid ${border}`, borderRadius: theme.radius.md, background: theme.cardBg, cursor: 'pointer', flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 92, fontWeight: 800, fontSize: 13, color: navy }}>{r.consultation_date || 'No date'}</div>
                    <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                      <div style={{ fontSize: 13, color: navy, fontWeight: 700 }}>{types.join(', ') || (r.consultation_type === 'pharmacy' ? 'Pharmacy consultation' : 'Consultation')}</div>
                      <div style={{ fontSize: 12, color: gray600 }}>
                        {[r.data?.assessment?.problem, isDraft ? 'last changed ' + when(r.updated_at) : (r.signed_by_name || r.provider_name) && 'by ' + (r.signed_by_name || r.provider_name)].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    {isDraft ? <Pill label='Your draft' type='amber' /> : <Pill label='Signed' type='green' />}
                  </button>
                </li>
              )
            })}
          </ol>
        )}
        {drafts.length > 0 && <div style={{ fontSize: 11.5, color: gray500, marginTop: 10 }}>Drafts are visible only to the pharmacist who started them.</div>}
      </Card>

      {open && (
        <ConsultationDetailModal consultation={open} brand={brand} patientNo={profile?.patient_no || ''} repository={repository} reports={reports}
          previewActions={previewActions} onClose={() => { setOpen(null); if (consultationId) onCloseConsultation() }} />
      )}
      {reporting && (
        <ClinicalReportModal show brand={brand} patient={client} staffName={staffName} today={todayDate()} previewActions={previewActions}
          repos={{ patients, consultations: repository, vitals, followUps, treatments, medications, chronic, reports }} onClose={() => setReporting(false)} />
      )}
      <ProfileEditor show={editing} profile={profile} client={client} patients={patients}
        onClose={() => setEditing(false)}
        onSaved={(p) => { setProfile(p); setEditing(false); showToast('Clinical profile saved.' + (!profile?.patient_no && p?.patient_no ? ' Patient ID ' + p.patient_no + ' assigned.' : ''), { type: 'success' }) }} />
    </div>
  )
}

const PROFILE_CONDITIONS = MEDICAL_OPTIONS.filter((o) => o !== 'None' && o !== 'Other')

function ProfileEditor({ show, profile, client, patients, onClose, onSaved }) {
  const blank = { blood_group: '', medical_conditions: [], medical_other: '', surgical_history: '', no_known_allergies: false, drug_allergies: '', food_allergies: '', other_allergies: '', notes: '' }
  const [form, setForm] = useState(blank)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!show) return
    setForm({ ...blank, ...Object.fromEntries(Object.keys(blank).map((k) => [k, profile?.[k] ?? blank[k]])) })
    setError('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show, profile])

  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const anyAllergy = !!(form.drug_allergies.trim() || form.food_allergies.trim() || form.other_allergies.trim())

  async function save() {
    if (form.no_known_allergies && anyAllergy) { setError('"No known allergies" cannot be ticked while an allergy is recorded. Clear one of them.'); return }
    setSaving(true)
    setError('')
    try {
      const p = await patients.updateProfile(client.id, { ...form, medical_conditions: form.medical_conditions || [] })
      onSaved(p)
    } catch (e) {
      console.error('Clinical Care: profile save failed:', e?.message)
      setError(consultationErrorMessage(e, 'The profile could not be saved. Check your connection and try again.'))
    }
    setSaving(false)
  }

  return (
    <Modal show={show} onClose={onClose} title={'Clinical profile: ' + (client?.full_name || '')} wide preventBackdropClose
      footer={
        <>
          <GhostBtn onClick={onClose} disabled={saving} style={{ flex: 1 }}>Cancel</GhostBtn>
          <TealBtn onClick={save} disabled={saving} style={{ flex: 1 }}>{saving ? 'Saving…' : 'Save profile'}</TealBtn>
        </>
      }>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Sel label='Blood group' value={form.blood_group} onChange={set('blood_group')} options={BLOOD_GROUPS} />
        <div>
          <div style={{ fontSize: 12, fontWeight: 700, color: gray600, marginBottom: 6 }}>Medical conditions</div>
          <Chips options={PROFILE_CONDITIONS} selected={form.medical_conditions}
            onToggle={(o) => setForm((f) => ({ ...f, medical_conditions: f.medical_conditions.includes(o) ? f.medical_conditions.filter((x) => x !== o) : [...f.medical_conditions, o] }))} />
        </div>
        <Inp label='Other conditions' value={form.medical_other} onChange={set('medical_other')} />
        <Textarea label='Surgical history' value={form.surgical_history} onChange={set('surgical_history')} rows={2} id='profile-surgical' />
        <Toggle label='No known allergies' desc='Only when the patient confirms they have none.' value={form.no_known_allergies} onChange={set('no_known_allergies')} />
        <Inp label='Drug allergies' value={form.drug_allergies} onChange={set('drug_allergies')} id='profile-drug-allergies' />
        <Inp label='Food allergies' value={form.food_allergies} onChange={set('food_allergies')} id='profile-food-allergies' />
        <Inp label='Other allergies' value={form.other_allergies} onChange={set('other_allergies')} id='profile-other-allergies' />
        <Textarea label='Notes' value={form.notes} onChange={set('notes')} rows={3} id='profile-notes' />
        <div style={{ fontSize: 12, color: gray500 }}>Saved with your name and the time. Changes are recorded in the audit trail (which fields changed, not their values).</div>
        {error && <div role='alert' style={{ fontSize: 13, color: danger }}>{error}</div>}
      </div>
    </Modal>
  )
}
