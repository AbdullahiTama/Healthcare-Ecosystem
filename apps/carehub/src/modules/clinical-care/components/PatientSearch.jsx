import { useEffect, useId, useRef, useState } from 'react'
import { Search, UserPlus, ChevronRight } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { theme } from '../../../styles/theme'
import { Inp, Sel, TealBtn, GhostBtn, Pill, Avatar, Loading } from '../../../components/ui'
import { patientRepository as defaultPatients, cleanSearchTerm, patientNoDigits } from '../repositories'
import { clientRepository as defaultClients, isDuplicateError } from '../../clients/repositories'
import { validateClientEdit, phoneDigits } from '../../clients/clientEdit'
import { CLIENT_GENDERS } from '../../clients/clientBulkEdit'
import { keys } from '../../../hooks/queries'

const { navy, gray500, gray400, border, danger } = theme
const SEARCH_DELAY_MS = 300

// Finds a patient by name, phone number or Patient ID, or adds a new one. One identity per person per business: the
// database refuses a second client with the same phone number (clients_phone_unique_per_business), and the add form
// shows people already registered under a similar name before a new record is made.
export default function PatientSearch({ businessId, onSelect, actionLabel = 'Open', autoFocus = false, patients = defaultPatients, clients = defaultClients }) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [state, setState] = useState('idle') // idle | loading | done | error
  const [adding, setAdding] = useState(false)
  const listId = useId()
  const seq = useRef(0)

  const term = cleanSearchTerm(query)
  const searchable = term.length >= 2 || !!patientNoDigits(term)

  useEffect(() => {
    if (!businessId || !searchable) { setResults([]); setState('idle'); return undefined }
    const mine = ++seq.current
    setState('loading')
    const t = setTimeout(() => {
      patients.search(businessId, term)
        .then((rows) => { if (seq.current === mine) { setResults(rows || []); setState('done') } })
        .catch((e) => {
          console.error('Clinical Care: patient search failed:', e?.message)
          if (seq.current === mine) { setResults([]); setState('error') }
        })
    }, SEARCH_DELAY_MS)
    return () => clearTimeout(t)
  }, [businessId, term, searchable, patients])

  if (adding) {
    return <AddPatient businessId={businessId} initialName={/\d/.test(term) ? '' : term} initialPhone={/\d{5,}/.test(term) ? term : ''}
      patients={patients} clients={clients} onCancel={() => setAdding(false)}
      onAdded={(p) => { setAdding(false); onSelect(p) }} onUseExisting={(p) => { setAdding(false); onSelect(p) }} />
  }

  return (
    <div>
      <label htmlFor={listId + '-q'} style={{ display: 'block', fontSize: 12, fontWeight: 700, color: theme.gray600, marginBottom: 6 }}>Find a patient</label>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220, display: 'flex', alignItems: 'center', gap: 8, background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '0 14px' }}>
          <Search size={15} color={gray400} aria-hidden='true' style={{ flexShrink: 0 }} />
          <input id={listId + '-q'} value={query} onChange={(e) => setQuery(e.target.value)} autoFocus={autoFocus} autoComplete='off'
            placeholder='Name, phone number or Patient ID (PT-00012)' aria-describedby={listId + '-hint'} aria-controls={listId}
            style={{ flex: 1, padding: '12px 0', border: 'none', fontSize: 13, outline: 'none', background: 'transparent', color: navy, minWidth: 0 }} />
        </div>
        <GhostBtn onClick={() => setAdding(true)} style={{ padding: '10px 14px' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><UserPlus size={14} aria-hidden='true' /> New patient</span>
        </GhostBtn>
      </div>
      <div id={listId + '-hint'} style={{ fontSize: 11.5, color: gray500, marginTop: 6 }}>Type at least two letters, a phone number or a Patient ID.</div>

      <div id={listId} aria-live='polite' style={{ marginTop: 12 }}>
        {state === 'loading' && <Loading text='Searching patients...' />}
        {state === 'error' && <div role='alert' style={{ fontSize: 13, color: danger, padding: '8px 0' }}>Patients could not be searched. Check your connection and try again.</div>}
        {state === 'done' && results.length === 0 && (
          <div style={{ fontSize: 13, color: gray500, padding: '8px 0' }}>
            No patient matches “{term}”. <button type='button' onClick={() => setAdding(true)} style={{ background: 'none', border: 'none', padding: 0, color: theme.tealDeep, fontWeight: 700, cursor: 'pointer', fontSize: 13 }}>Add them as a new patient</button>
          </div>
        )}
        {state === 'done' && results.length > 0 && (
          <ul aria-label='Matching patients' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {results.map((p) => (
              <li key={p.id}>
                <PatientRow patient={p} actionLabel={actionLabel} onClick={() => onSelect(p)} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

export function PatientRow({ patient, actionLabel = 'Open', onClick }) {
  return (
    <button type='button' onClick={onClick} aria-label={`${actionLabel} ${patient.full_name}${patient.patient_no ? ', ' + patient.patient_no : ''}`}
      style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '10px 12px', border: `1px solid ${border}`, borderRadius: theme.radius.md, background: theme.cardBg, cursor: 'pointer', textAlign: 'left' }}>
      <Avatar name={patient.full_name} size={36} />
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontWeight: 800, fontSize: 14, color: navy }}>{patient.full_name}</span>
        <span style={{ display: 'block', fontSize: 12, color: gray500 }}>{[patient.phone, patient.gender, patient.date_of_birth].filter(Boolean).join(' · ') || 'No contact details'}</span>
      </span>
      {patient.patient_no ? <Pill label={patient.patient_no} type='teal' /> : <Pill label='No Patient ID yet' type='gray' />}
      <ChevronRight size={16} color={gray400} aria-hidden='true' />
    </button>
  )
}

function AddPatient({ businessId, initialName, initialPhone, patients, clients, onCancel, onAdded, onUseExisting }) {
  const queryClient = useQueryClient()
  const [form, setForm] = useState({ full_name: initialName || '', phone: initialPhone || '', gender: '', date_of_birth: '' })
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState('')
  const [similar, setSimilar] = useState([])
  const set = (k) => (v) => { setForm((f) => ({ ...f, [k]: v })); setErrors((e) => ({ ...e, [k]: undefined })) }

  // People already registered under a similar name or the same phone: offered before a second record is made.
  const name = cleanSearchTerm(form.full_name)
  const digits = phoneDigits(form.phone)
  useEffect(() => {
    const terms = [name.length >= 3 ? name : '', digits.length >= 7 ? digits : ''].filter(Boolean)
    if (!terms.length) { setSimilar([]); return undefined }
    let live = true
    const t = setTimeout(() => {
      Promise.all(terms.map((q) => patients.search(businessId, q, 5).catch(() => [])))
        .then((lists) => {
          if (!live) return
          const seen = new Map()
          lists.flat().forEach((p) => seen.set(p.id, p))
          setSimilar([...seen.values()].slice(0, 5))
        })
    }, SEARCH_DELAY_MS)
    return () => { live = false; clearTimeout(t) }
  }, [businessId, name, digits, patients])

  async function save() {
    const today = new Date().toISOString().slice(0, 10)
    const found = validateClientEdit({ ...form, email: '', address: '', notes: '' }, { clients: similar, today })
    setErrors(found)
    if (Object.keys(found).length) return
    setSaving(true)
    setFailure('')
    try {
      const rows = await clients.create(businessId, {
        full_name: form.full_name.trim().replace(/\s+/g, ' '),
        phone: form.phone.trim(),
        gender: form.gender || null,
        date_of_birth: form.date_of_birth || null,
        total_spend: 0,
        visit_count: 0,
      })
      const created = Array.isArray(rows) ? rows[0] : rows
      if (!created?.id) throw new Error('The new patient was not returned.')
      queryClient.setQueryData(keys.clients(businessId), (prev) => (Array.isArray(prev) ? [...prev, created] : prev))
      onAdded({ ...created, patient_no: null })
    } catch (e) {
      console.error('Clinical Care: add patient failed:', e?.message)
      setFailure(isDuplicateError(e)
        ? 'A patient with this phone number is already registered. Search for them by phone number instead.'
        : 'The patient could not be added. Check your connection and try again.')
    }
    setSaving(false)
  }

  return (
    <div role='group' aria-labelledby='add-patient-title'>
      <h3 id='add-patient-title' style={{ fontSize: 15, fontWeight: 800, color: navy, margin: '0 0 4px' }}>New patient</h3>
      <p style={{ fontSize: 12.5, color: gray500, margin: '0 0 12px' }}>The patient is added to Clients. A Patient ID is assigned when their first consultation is completed.</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
        <Inp label='Full name' required value={form.full_name} onChange={set('full_name')} error={errors.full_name} />
        <Inp label='Phone number' required type='tel' value={form.phone} onChange={set('phone')} error={errors.phone} />
        <Sel label='Sex' value={form.gender} onChange={set('gender')} options={CLIENT_GENDERS} />
        <Inp label='Date of birth' type='date' value={form.date_of_birth} onChange={set('date_of_birth')} error={errors.date_of_birth} />
      </div>

      {similar.length > 0 && (
        <div style={{ marginTop: 12, padding: 12, borderRadius: theme.radius.md, background: theme.warningBg }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: theme.warning, marginBottom: 8 }}>Already registered? Use the existing record to keep one history per patient.</div>
          <ul aria-label='Possible existing patients' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {similar.map((p) => <li key={p.id}><PatientRow patient={p} actionLabel='Use' onClick={() => onUseExisting(p)} /></li>)}
          </ul>
        </div>
      )}

      {failure && <div role='alert' style={{ marginTop: 12, fontSize: 13, color: danger }}>{failure}</div>}
      <div style={{ display: 'flex', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
        <GhostBtn onClick={onCancel} disabled={saving} style={{ padding: '10px 16px' }}>Back to search</GhostBtn>
        <TealBtn onClick={save} disabled={saving} style={{ padding: '10px 16px' }}>{saving ? 'Adding…' : 'Add patient'}</TealBtn>
      </div>
    </div>
  )
}
