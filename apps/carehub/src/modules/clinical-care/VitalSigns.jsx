import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Activity, ArrowLeft, FileText, Plus } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Pill, Avatar, Loading, Empty, ErrorState, TealBtn, GhostBtn, RedBtn, Modal, Textarea } from '../../components/ui'
import { patientRepository as defaultPatients, vitalsRepository as defaultVitals, embeddedPatientNo as patientNo } from './repositories'
import {
  measureByKey, formatReading, flagFor, ageInYears, flattenSessions, seriesFor, latestBySeries, chartUnit, inPeriod, changeSince,
  inUnit, vitalsErrorMessage,
} from './services/vitals'
import PatientSearch from './components/PatientSearch'
import RecordVitalsModal from './components/RecordVitalsModal'
import TrendChart from './components/TrendChart'
import { FlagBadge } from './components/VitalsEntry'

const { navy, gray500, gray600, border, danger } = theme
const h2 = { fontSize: 15, fontWeight: 800, color: navy, margin: 0 }
const BASE = '/dashboard/consultation'
const when = (v) => (v ? new Date(v).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '')
const day = (v) => (v ? new Date(v).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : '')
export const SOURCE_LABEL = { reading: 'Monitoring visit', consultation: 'Consultation', follow_up: 'Follow-up visit' }
const PERIODS = [{ key: '3m', label: '3 months' }, { key: '12m', label: '12 months' }, { key: 'all', label: 'All' }]
const HISTORY_PAGE = 20

// Vital Signs Monitoring: for patients who come only to check their readings, with no consultation. Find the patient
// (or pick a recent visit), record readings, and follow each measure over time. Docs: Pharmacy-Clinical-Care.md §9.
export default function VitalSigns({ brand, showToast = () => {}, patients = defaultPatients, vitals = defaultVitals }) {
  const [params, setParams] = useSearchParams()
  const patientId = params.get('patient')
  if (patientId) {
    return <PatientVitals key={patientId} brand={brand} clientId={patientId} patients={patients} vitals={vitals} showToast={showToast}
      record={params.get('record') === '1'} onBack={() => setParams({})} />
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Card style={{ padding: 18 }}>
        <h2 style={{ ...h2, marginBottom: 4 }}>Vital signs monitoring</h2>
        <p style={{ fontSize: 12.5, color: gray500, margin: '0 0 12px' }}>For patients who come to check their blood pressure, glucose, weight or other readings. No consultation is needed.</p>
        <PatientSearch businessId={brand?.id} patients={patients} actionLabel='Check the readings of' autoFocus onSelect={(p) => setParams({ patient: p.id })} />
      </Card>
      <RecentVisits brand={brand} vitals={vitals} onOpen={(clientId) => setParams({ patient: clientId })} />
    </div>
  )
}

function RecentVisits({ brand, vitals, onOpen }) {
  const [state, setState] = useState('loading')
  const [rows, setRows] = useState([])
  const load = useCallback(async () => {
    setState('loading')
    try {
      setRows((await vitals.recent(brand.id)) || [])
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: recent vital-signs visits failed to load:', e?.message)
      setState('error')
    }
  }, [brand?.id, vitals])
  useEffect(() => { load() }, [load])

  return (
    <Card style={{ padding: 18 }}>
      <h2 style={{ ...h2, marginBottom: 10 }}>Recent visits</h2>
      {state === 'loading' && <Loading text='Loading recent visits...' />}
      {state === 'error' && <ErrorState message='Recent visits could not be loaded. Check your connection and try again.' onRetry={load} />}
      {state === 'ready' && rows.length === 0 && (
        <Empty icon={<Activity size={36} color={theme.gray300} strokeWidth={1.5} />} title='No readings recorded yet'
          description='Find a patient above to record their first readings. Readings taken in consultations appear here too.' />
      )}
      {state === 'ready' && rows.length > 0 && (
        <ul aria-label='Recent visits, newest first' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rows.map((s) => {
            const valid = (s.readings || []).filter((r) => !r.voided_at)
            const name = s.client?.full_name || 'Patient'
            return (
              <li key={s.id}>
                <button type='button' onClick={() => onOpen(s.client_id)} aria-label={`Open the readings of ${name}, ${when(s.measured_at)}`}
                  style={{ width: '100%', textAlign: 'left', display: 'flex', gap: 12, alignItems: 'center', padding: '10px 12px', border: `1px solid ${border}`, borderRadius: theme.radius.md, background: theme.cardBg, cursor: 'pointer', flexWrap: 'wrap' }}>
                  <Avatar name={name} size={34} />
                  <span style={{ flex: '1 1 220px', minWidth: 0 }}>
                    <span style={{ display: 'block', fontWeight: 800, fontSize: 13.5, color: navy }}>{name}{patientNo(s.client) ? ' · ' + patientNo(s.client) : ''}</span>
                    <span style={{ display: 'block', fontSize: 12, color: gray600 }}>
                      {valid.slice(0, 3).map((r) => (r.measure === 'other' ? r.label + ' ' : '') + formatReading(r)).join(' · ')}{valid.length > 3 ? ` · +${valid.length - 3} more` : ''}
                    </span>
                  </span>
                  <span style={{ fontSize: 12, color: gray500, textAlign: 'right' }}>
                    <span style={{ display: 'block' }}>{when(s.measured_at)}</span>
                    <span style={{ display: 'block' }}>{SOURCE_LABEL[s.source] || ''}{s.recorded_by_name ? ' · ' + s.recorded_by_name : ''}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

function PatientVitals({ brand, clientId, patients, vitals, showToast, record, onBack }) {
  const navigate = useNavigate()
  const [, setParams] = useSearchParams()
  const [state, setState] = useState('loading') // loading | ready | missing | error
  const [client, setClient] = useState(null)
  const [profile, setProfile] = useState(null)
  const [sessions, setSessions] = useState([])
  const [selected, setSelected] = useState(null)
  const [period, setPeriod] = useState('all')
  const [recording, setRecording] = useState(false)
  const [voiding, setVoiding] = useState(null)
  const [shown, setShown] = useState(HISTORY_PAGE)

  const load = useCallback(async () => {
    setState('loading')
    try {
      const [c, p, rows] = await Promise.all([patients.getPatient(clientId, brand.id), patients.getProfile(clientId), vitals.listForPatient(clientId, brand.id)])
      if (!c || c.merged_into_client_id) { setState('missing'); return }
      setClient(c)
      setProfile(p)
      setSessions(rows || [])
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: vital signs failed to load:', e?.message)
      setState('error')
    }
  }, [clientId, brand?.id, patients, vitals])
  useEffect(() => { load() }, [load])

  // ?record=1 (from the patient record) opens the form once the patient is loaded.
  useEffect(() => {
    if (state === 'ready' && record) {
      setRecording(true)
      setParams({ patient: clientId }, { replace: true })
    }
  }, [state, record, clientId, setParams])

  const readings = useMemo(() => flattenSessions(sessions), [sessions])
  const tiles = useMemo(() => latestBySeries(readings), [readings])
  const age = ageInYears(client?.date_of_birth)
  const who = { ageYears: age, sex: client?.gender || '' }
  const current = tiles.find((t) => t.key === selected) || tiles[0] || null
  const lastHeight = seriesFor(readings, 'height').pop()?.value ?? null

  function saved(session) {
    setRecording(false)
    setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)].sort((a, b) => new Date(b.measured_at) - new Date(a.measured_at)))
    if (!profile?.patient_no) patients.getProfile(clientId).then(setProfile).catch((e) => console.warn('Clinical Care: Patient ID lookup failed:', e?.message))
    showToast(session?.replayed ? 'These readings were already saved.' : 'Readings saved.', { type: 'success' })
  }
  function voided(row) {
    setVoiding(null)
    setSessions((prev) => prev.map((s) => (s.id === row.session_id ? { ...s, readings: s.readings.map((r) => (r.id === row.id ? row : r)) } : s)))
    showToast('Reading marked as entered in error. It stays in the history and leaves the trends.', { type: 'success' })
  }

  if (state === 'loading') return <Loading text='Loading vital signs...' />
  if (state === 'error') return <ErrorState message='The vital signs could not be loaded. Check your connection and try again.' onRetry={load} />
  if (state === 'missing') {
    return <Empty icon={<FileText size={40} color={theme.gray300} strokeWidth={1.5} />} title='Patient not found'
      description='They may have been merged into another record or removed.' action='Back to search' onAction={onBack} />
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <GhostBtn onClick={onBack}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><ArrowLeft size={14} aria-hidden='true' /> All patients</span></GhostBtn>
      </div>

      <Card style={{ padding: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <Avatar name={client.full_name} size={48} />
          <div style={{ flex: '1 1 200px', minWidth: 0 }}>
            <h2 style={{ ...h2, fontSize: 17 }}>{client.full_name}</h2>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 4, fontSize: 12.5, color: gray600 }}>
              {profile?.patient_no ? <Pill label={'Patient ID ' + profile.patient_no} type='teal' /> : <Pill label='No Patient ID yet' type='gray' />}
              {[client.gender, age !== null ? age + ' years' : ''].filter(Boolean).join(' · ')}
            </div>
          </div>
          <GhostBtn onClick={() => navigate(`${BASE}/patients?patient=${client.id}`)}>Patient record</GhostBtn>
          <TealBtn onClick={() => setRecording(true)}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Plus size={14} aria-hidden='true' /> Record readings</span></TealBtn>
        </div>
        {age !== null && age < 18 && (
          <div role='note' style={{ marginTop: 12, fontSize: 12.5, color: gray600, lineHeight: 1.6 }}>
            Adult reference ranges are not applied to blood pressure, pulse, respiratory rate, BMI, waist or cholesterol for patients under 18, so those readings are not flagged.
          </div>
        )}
      </Card>

      {tiles.length === 0 ? (
        <Card style={{ padding: 18 }}>
          <Empty icon={<Activity size={36} color={theme.gray300} strokeWidth={1.5} />} title='No readings yet'
            description='Readings recorded here, in consultations and at follow-up visits appear together, with their trends.' action='Record the first readings' onAction={() => setRecording(true)} />
        </Card>
      ) : (
        <>
          <section aria-label='Latest readings'>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 10 }}>
              {tiles.map((t) => {
                const on = current?.key === t.key
                const change = changeSince(t.latest, t.previous)
                return (
                  <li key={t.key}>
                    <button type='button' aria-pressed={on} onClick={() => setSelected(t.key)}
                      style={{ width: '100%', height: '100%', textAlign: 'left', padding: '12px 14px', borderRadius: theme.radius.md, cursor: 'pointer', background: on ? theme.tealMist : theme.cardBg, border: `1px solid ${on ? theme.tealDeep : border}` }}>
                      <span style={{ display: 'block', fontSize: 11, fontWeight: 700, color: gray600, textTransform: 'uppercase', letterSpacing: '0.4px' }}>{t.label}</span>
                      <span style={{ display: 'block', fontSize: 18, fontWeight: 800, color: navy, margin: '4px 0' }}>{formatReading(t.latest)}</span>
                      <FlagBadge flag={flagFor(t.latest, who)} />
                      <span style={{ display: 'block', fontSize: 11.5, color: gray500, marginTop: 6 }}>
                        {day(t.latest.measured_at)}{change ? ` · ${change} since ${day(t.previous.measured_at)}` : ''}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
          {current && <TrendPanel tile={current} readings={readings} period={period} setPeriod={setPeriod} who={who} />}
        </>
      )}

      {sessions.length > 0 && (
        <Card style={{ padding: 18 }}>
          <h2 style={{ ...h2, marginBottom: 10 }}>All visits</h2>
          <ol aria-label='Visits with readings, newest first' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
            {sessions.slice(0, shown).map((s) => (
              <li key={s.id} style={{ border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '10px 12px', background: theme.cardBg }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline', marginBottom: 6 }}>
                  <strong style={{ fontSize: 13, color: navy }}>{when(s.measured_at)}</strong>
                  <span style={{ fontSize: 12, color: gray600 }}>{SOURCE_LABEL[s.source]}{s.recorded_by_name ? ' · by ' + s.recorded_by_name : ''}</span>
                  {s.consultation_id && (
                    <button type='button' onClick={() => navigate(`${BASE}/patients?patient=${client.id}&consultation=${s.consultation_id}`)}
                      style={{ marginLeft: 'auto', background: 'none', border: 'none', padding: 0, color: theme.tealDeep, fontWeight: 700, fontSize: 12, cursor: 'pointer', minHeight: 32 }}>
                      Open the consultation
                    </button>
                  )}
                </div>
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {(s.readings || []).map((r) => {
                    const label = r.measure === 'other' ? r.label : measureByKey(r.measure)?.label
                    return (
                      <li key={r.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12.5, color: navy }}>
                        {r.voided_at ? (
                          <>
                            <span style={{ textDecoration: 'line-through', color: gray500 }}>{label}: {formatReading(r)}</span>
                            <span style={{ fontSize: 11.5, color: gray600 }}>Entered in error: {r.void_reason}{r.voided_by_name ? ' (' + r.voided_by_name + ', ' + when(r.voided_at) + ')' : ''}</span>
                          </>
                        ) : (
                          <>
                            <span>{label}: <strong>{formatReading(r)}</strong></span>
                            <FlagBadge flag={flagFor(r, who)} />
                            <button type='button' onClick={() => setVoiding(r)} aria-label={`Mark ${label} ${formatReading(r)} of ${when(s.measured_at)} as entered in error`}
                              style={{ marginLeft: 'auto', background: 'none', border: 'none', padding: '4px 0', color: gray600, fontSize: 11.5, cursor: 'pointer', textDecoration: 'underline', minHeight: 32 }}>
                              Entered in error?
                            </button>
                          </>
                        )}
                      </li>
                    )
                  })}
                </ul>
                {s.notes && <div style={{ fontSize: 12, color: gray600, marginTop: 6, whiteSpace: 'pre-wrap' }}>Notes: {s.notes}</div>}
              </li>
            ))}
          </ol>
          {sessions.length > shown && (
            <div style={{ marginTop: 10 }}><GhostBtn onClick={() => setShown((n) => n + HISTORY_PAGE)}>Show older visits ({sessions.length - shown} more)</GhostBtn></div>
          )}
        </Card>
      )}

      <RecordVitalsModal show={recording} patient={client} vitals={vitals} lastHeight={lastHeight} onClose={() => setRecording(false)} onSaved={saved} />
      <VoidReadingModal reading={voiding} vitals={vitals} onClose={() => setVoiding(null)} onVoided={voided} />
    </div>
  )
}

function TrendPanel({ tile, readings, period, setPeriod, who }) {
  const all = seriesFor(readings, tile.key)
  const series = inPeriod(all, period)
  const unit = chartUnit(all)
  const bmi = tile.key === 'bmi'
  return (
    <Card style={{ padding: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
        <h2 style={h2}>{tile.label} over time</h2>
        <div role='group' aria-label='Period' style={{ display: 'flex', gap: 4, marginLeft: 'auto' }}>
          {PERIODS.map((p) => (
            <button key={p.key} type='button' aria-pressed={period === p.key} onClick={() => setPeriod(p.key)}
              style={{ minHeight: 36, padding: '6px 10px', borderRadius: theme.radius.md, fontSize: 12, fontWeight: 700, cursor: 'pointer', border: `1px solid ${period === p.key ? theme.tealDeep : border}`, background: period === p.key ? theme.tealMist : 'white', color: period === p.key ? theme.tealDeep : gray600 }}>
              {p.label}
            </button>
          ))}
        </div>
      </div>
      {series.length === 0 ? (
        <div style={{ fontSize: 13, color: gray500, padding: '16px 0' }}>No readings in this period. Choose a longer one.</div>
      ) : (
        <>
          <TrendChart measure={tile.key} label={tile.label} series={series} unit={measureByKey(tile.key)?.units ? unit : ''} ageYears={who.ageYears} sex={who.sex} />
          {series.length === 1 && <div style={{ fontSize: 12, color: gray500, marginTop: 4 }}>One reading in this period. The trend shows from the second.</div>}
          {bmi && <div style={{ fontSize: 12, color: gray500, marginTop: 4 }}>Calculated from each weight and the latest height at or before it.</div>}
          <details style={{ marginTop: 10 }}>
            <summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 700, color: theme.tealDeep, minHeight: 32, display: 'flex', alignItems: 'center' }}>Show the readings as a table</summary>
            <div style={{ overflowX: 'auto', marginTop: 8 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                <caption style={{ textAlign: 'left', fontSize: 12, color: gray500, paddingBottom: 6 }}>{tile.label}, newest first</caption>
                <thead>
                  <tr>{['Date and time', 'Reading', 'Flag', 'Recorded by'].map((hd) => <th key={hd} scope='col' style={{ textAlign: 'left', padding: '6px 8px', borderBottom: `1px solid ${border}`, color: gray600, fontSize: 11.5 }}>{hd}</th>)}</tr>
                </thead>
                <tbody>
                  {[...series].reverse().map((r) => {
                    const shown = unit && measureByKey(r.measure)?.units && unit !== r.unit ? { ...r, value: inUnit(r, unit), unit } : r
                    return (
                      <tr key={r.id}>
                        <td style={{ padding: '6px 8px', borderBottom: `1px solid ${border}`, whiteSpace: 'nowrap' }}>{when(r.measured_at)}</td>
                        <td style={{ padding: '6px 8px', borderBottom: `1px solid ${border}` }}>{formatReading(shown)}{shown !== r ? ` (entered as ${formatReading(r)})` : ''}</td>
                        <td style={{ padding: '6px 8px', borderBottom: `1px solid ${border}` }}><FlagBadge flag={flagFor(r, who)} /></td>
                        <td style={{ padding: '6px 8px', borderBottom: `1px solid ${border}` }}>{r.recorded_by_name || ''}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
      <div style={{ fontSize: 11.5, color: gray500, marginTop: 10 }}>Flags compare a reading with adult reference ranges. They inform; they do not diagnose.</div>
    </Card>
  )
}

function VoidReadingModal({ reading, vitals, onClose, onVoided }) {
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { setReason(''); setError('') }, [reading])

  async function save() {
    const why = reason.trim()
    if (!why) { setError('Say why the reading is wrong.'); return }
    if (why.length > 500) { setError('Up to 500 characters.'); return }
    setSaving(true)
    setError('')
    try {
      onVoided(await vitals.voidReading(reading.id, why))
    } catch (e) {
      console.error('Clinical Care: marking a reading entered in error failed:', e?.message)
      setError(vitalsErrorMessage(e, 'The reading could not be marked. Check your connection and try again.'))
    }
    setSaving(false)
  }

  const label = reading ? (reading.measure === 'other' ? reading.label : measureByKey(reading.measure)?.label) : ''
  return (
    <Modal show={!!reading} onClose={onClose} title='Mark a reading as entered in error' preventBackdropClose
      footer={
        <>
          <GhostBtn onClick={onClose} disabled={saving} style={{ flex: 1 }}>Cancel</GhostBtn>
          <RedBtn onClick={save} disabled={saving} style={{ flex: 1 }}>{saving ? 'Saving…' : 'Mark as entered in error'}</RedBtn>
        </>
      }>
      {reading && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13, color: navy }}>{label}: <strong>{formatReading(reading)}</strong>, {when(reading.measured_at)}</div>
          <div style={{ fontSize: 12.5, color: gray600, lineHeight: 1.6 }}>The reading stays in the history, struck through, with your name and the reason. It leaves the trends and flags. This cannot be undone; record the correct value as a new reading.</div>
          <Textarea id='void-reason' label='Reason' required value={reason} onChange={setReason} rows={2} placeholder='e.g. recorded for the wrong patient; typing error, 150 was 105' />
          {error && <div role='alert' style={{ fontSize: 13, color: danger }}>{error}</div>}
        </div>
      )}
    </Modal>
  )
}
