// Triage.jsx
import { useState, useEffect } from 'react'
import { Activity, AlertTriangle, CheckCircle, Bell, Search as SearchIcon } from 'lucide-react'
import { getEncounters } from '../../../services/supabase'
import { hospitalRepository } from '../../../modules/hospital/repositories'
import { triageVitals, hospitalErrorMessage } from '../../../modules/hospital/services'
import { theme } from '../../../styles/theme'
import { Card, SectionHead, Inp, Textarea, TealBtn, Avatar, Loading, Empty, ErrorState, StatusBadge, DetailHeader, useToast, Toast } from '../../../components/ui'

const { tealDeep, tealMist, navy, gray500, gray400, border, danger, dangerBg, success, warning, warningBg } = theme

export default function Triage({ brand }) {
  const [patients, setPatients] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [selected, setSelected] = useState(null)
  const [form, setForm] = useState({})
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const { msg, type, actionLabel, onAction, show: showToast } = useToast()
  const f = (k, v) => setForm(p => ({ ...p, [k]: v }))

  useEffect(() => {
    const t = setTimeout(() => { load() }, 300)
    return () => clearTimeout(t)
  }, [brand?.id, searchTerm])

  async function load() {
    setLoading(true)
    try {
      // Global search: searching pulls matching patients from every
      // department; otherwise the at_triage queue as before.
      const q = searchTerm.trim()
      const p = await getEncounters(brand.id, { status: q ? undefined : 'at_triage', query: q })
      setPatients(p || []); setLoadError('')
    } catch (e) { setLoadError('Could not load triage queue. Check your connection and try again.') }
    setLoading(false)
  }

  // One request: the database records the vitals (with the nurse's name from the session) and sends the patient to
  // the doctor, or does neither (record_hospital_triage, Hospital Model Phase 1).
  async function sendToDoctor() {
    if (!selected) return
    setSaving(true)
    try {
      await hospitalRepository.recordTriage({ patientId: selected.id, vitals: triageVitals(form) })
      setDone(true); load()
    } catch (e) {
      console.error('[Triage] vitals not saved', e)
      showToast(hospitalErrorMessage(e, 'Could not save triage vitals. Nothing was saved; please try again.'), { type: 'error' })
    }
    setSaving(false)
  }

  if (selected && !done) return (
    <div>
<DetailHeader onBack={() => setSelected(null)} title={`Triage: ${selected.full_name}`} sub={`${selected.reg_no} · ${selected.department || 'General OPD'}`} />
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '10px 14px', borderRadius: theme.radius.md, background: warningBg, border: `1px solid ${warning}`, fontSize: '12px', color: warning, fontWeight: '600', marginBottom: '16px' }}>
        <Activity size={14} /> Nurse Module. Vitals saved here go straight to the Doctor
      </div>
      <Card style={{ padding: '16px', marginBottom: '14px', background: tealMist, border: `1px solid ${tealMist}` }}>
        <div style={{ fontSize: '12px', fontWeight: '700', color: tealDeep, marginBottom: '8px' }}>Patient Info, from Reception</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px' }}>
          {[['Name', selected.full_name], ['Phone', selected.phone], ['DOB', selected.date_of_birth || 'Not set'], ['Gender', selected.gender || 'Not set'], ['Department', selected.department || 'Not set'], ['Doctor', selected.assigned_doctor || 'Not set'], ['Insurance', selected.insurance || 'Not set'], ['Payment', selected.pay_status || 'Not set']].map(([l, v]) => (
            <div key={l}><div style={{ fontSize: '10px', color: gray500, fontWeight: '700' }}>{l}</div><div style={{ fontSize: '12px', fontWeight: '600', color: navy }}>{v}</div></div>
          ))}
        </div>
      </Card>
      <Card style={{ padding: '20px', marginBottom: '16px' }}>
        <div style={{ fontSize: '15px', fontWeight: '800', marginBottom: '16px', color: navy }}>Vital Signs</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px' }}>
          <Inp label='Weight (kg)' value={form.weight} onChange={v => f('weight', v)} placeholder='e.g. 68' />
          <Inp label='Height (cm)' value={form.height} onChange={v => f('height', v)} placeholder='e.g. 170' />
          <Inp label='Blood Pressure' value={form.bp} onChange={v => f('bp', v)} placeholder='e.g. 120/80 mmHg' />
          <Inp label='Pulse (bpm)' value={form.pulse} onChange={v => f('pulse', v)} placeholder='e.g. 72' />
          <Inp label='Temperature (°C)' value={form.temp} onChange={v => f('temp', v)} placeholder='e.g. 37.2' />
          <Inp label='Respiratory Rate' value={form.rr} onChange={v => f('rr', v)} placeholder='e.g. 16/min' />
          <Inp label='Oxygen Saturation' value={form.spo2} onChange={v => f('spo2', v)} placeholder='e.g. 98%' />
          <Inp label='Blood Sugar (optional)' value={form.bs} onChange={v => f('bs', v)} placeholder='e.g. 5.6 mmol/L' />
        </div>
        <div style={{ marginTop: '14px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <Textarea label='Chief Complaint' value={form.complaint} onChange={v => f('complaint', v)} placeholder="Patient's main complaint in brief..." rows={2} />
          <Textarea label='Allergies (if any)' value={form.allergies} onChange={v => f('allergies', v)} placeholder='Known allergies...' rows={2} />
          {form.allergies && <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 12px', borderRadius: theme.radius.sm, background: dangerBg, border: `1px solid ${danger}`, fontSize: '12px', color: danger, fontWeight: '700' }}><AlertTriangle size={13} /> ALLERGY ALERT: {form.allergies}</div>}
        </div>
      </Card>
      <button onClick={sendToDoctor} disabled={saving}
        style={{ width: '100%', padding: '14px', borderRadius: theme.radius.md, border: 'none', background: saving ? theme.gray200 : tealDeep, color: saving ? gray400 : 'white', fontWeight: '800', fontSize: '15px', cursor: saving ? 'not-allowed' : 'pointer' }}>
        {saving ? 'Saving...' : 'Save Vitals & Send to Doctor →'}
      </button>
      <Toast msg={msg} type={type} actionLabel={actionLabel} onAction={onAction} />
    </div>
  )

  if (done) return (
    <div style={{ textAlign: 'center', padding: '40px 20px' }}>
      <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '16px' }}><CheckCircle size={48} color={success} /></div>
      <div style={{ fontSize: '22px', fontWeight: '900', marginBottom: '8px', color: navy }}>Triage Complete!</div>
      <div style={{ fontSize: '14px', color: gray500, marginBottom: '12px' }}>Vitals saved for <strong>{selected.full_name}</strong></div>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '8px 16px', borderRadius: theme.radius.full, background: tealMist, border: `1px solid ${tealMist}`, fontSize: '13px', color: tealDeep, fontWeight: '700', marginBottom: '24px' }}>
        <Bell size={14} /> Patient sent to Doctor. The doctor can now see the full file.
      </div>
      <div><TealBtn onClick={() => { setSelected(null); setDone(false); setForm({}); load() }}>Back to Patient List</TealBtn></div>
    </div>
  )

  return (
    <div>
      <SectionHead title='Triage' sub='Patients waiting for nurse assessment' />
      <div style={{ position: 'relative', marginBottom: '16px' }}>
        <SearchIcon size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: gray400 }} />
        <input value={searchTerm} onChange={e => setSearchTerm(e.target.value)} placeholder='Search any patient across all departments by name, reg number or phone number.'
          style={{ width: '100%', padding: '11px 12px 11px 34px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: '13px', outline: 'none', boxSizing: 'border-box', color: navy, fontFamily: theme.fontFamily }} />
      </div>
      {loading ? <Loading /> : loadError ? <ErrorState message={loadError} onRetry={load} /> : patients.length === 0 ? (
        <Empty icon={<Activity size={40} />} message={searchTerm.trim() ? 'No patients match your search' : 'No patients at triage right now'} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {patients.map(p => (
            <Card key={p.id} style={{ padding: '18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                <Avatar name={p.full_name} size={44} />
                <div>
                  <div style={{ fontWeight: '800', fontSize: '15px', color: navy }}>{p.full_name}</div>
                  <div style={{ fontSize: '12px', color: gray500, marginTop: '2px' }}>{p.reg_no} · {p.phone}</div>
                  <div style={{ fontSize: '12px', color: gray500, marginTop: '2px' }}>{p.department || 'General OPD'}</div>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                <StatusBadge status={p.status} />
                {/* Search finds patients anywhere in the hospital; only those waiting for triage can be triaged. */}
                {p.status === 'at_triage'
                  ? <TealBtn onClick={() => { setSelected(p); setForm({}); setDone(false) }} aria-label={`Start triage for ${p.full_name}`}>Start Triage</TealBtn>
                  : <span style={{ fontSize: '12px', color: gray500 }}>Not waiting for triage</span>}
              </div>
            </Card>
          ))}
        </div>
      )}
      <Toast msg={msg} type={type} actionLabel={actionLabel} onAction={onAction} />
    </div>
  )
}
