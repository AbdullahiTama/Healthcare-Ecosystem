import { useEffect, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Modal, Inp, Textarea, TealBtn, GhostBtn } from '../../../components/ui'
import { newUuid } from '../../../lib/uuid'
import {
  emptyEntry, readingsFromEntry, bmiValue, flagFor, ageInYears, parseNumber, toDateTimeInput, dateTimeInputError, vitalsErrorMessage,
} from '../services/vitals'
import VitalsEntry, { FlagBadge } from './VitalsEntry'

const { navy, gray500, danger } = theme
const COMMON = ['blood_pressure', 'blood_glucose', 'weight', 'height', 'pulse', 'temperature', 'respiratory_rate', 'oxygen_saturation']
const MORE = ['waist', 'hba1c', 'cholesterol_total', 'other']

// Record readings: a monitoring visit with no consultation. The session id is chosen when the form opens, so a save
// retried after a dropped connection records once; the database stamps the staff member from the signed-in account.
// lastHeight (cm, or null): the patient's latest height, so the BMI shows when only the weight is measured.
export default function RecordVitalsModal({ show, patient, vitals, lastHeight = null, onClose, onSaved }) {
  const [entry, setEntry] = useState(emptyEntry)
  const [measuredAt, setMeasuredAt] = useState('')
  const [notes, setNotes] = useState('')
  const [more, setMore] = useState(false)
  const [sessionId, setSessionId] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!show) return
    setEntry(emptyEntry())
    setMeasuredAt(toDateTimeInput(new Date()))
    setNotes('')
    setMore(false)
    setSessionId(newUuid())
    setAttempted(false)
    setError('')
  }, [show])

  const { readings, errors } = readingsFromEntry(entry)
  const timeError = attempted ? dateTimeInputError(measuredAt) : null
  const height = parseNumber(entry.height) ?? lastHeight
  const bodyMass = parseNumber(entry.weight) !== null && height ? bmiValue(entry.weight, height) : null
  const bodyFlag = bodyMass !== null ? flagFor({ measure: 'bmi', value: bodyMass }, { ageYears: ageInYears(patient?.date_of_birth) }) : null

  async function save() {
    setAttempted(true)
    setError('')
    if (Object.keys(errors).length) { setError('Correct the readings marked below.'); setMore((m) => m || MORE.some((k) => errors[k])); return }
    if (!readings.length) { setError('Enter at least one reading.'); return }
    if (dateTimeInputError(measuredAt)) return
    if (notes.length > 2000) { setError('Notes are limited to 2,000 characters.'); return }
    setSaving(true)
    try {
      const session = await vitals.record({ sessionId, clientId: patient.id, measuredAt: new Date(measuredAt).toISOString(), readings, notes: notes.trim() })
      onSaved(session)
    } catch (e) {
      console.error('Clinical Care: recording vital signs failed:', e?.message)
      setError(vitalsErrorMessage(e))
    }
    setSaving(false)
  }

  return (
    <Modal show={show} onClose={onClose} title={'Record readings: ' + (patient?.full_name || '')} wide preventBackdropClose
      footer={
        <>
          <GhostBtn onClick={onClose} disabled={saving} style={{ flex: 1 }}>Cancel</GhostBtn>
          <TealBtn onClick={save} disabled={saving} style={{ flex: 1 }}>{saving ? 'Saving…' : 'Save readings'}</TealBtn>
        </>
      }>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Inp id='vitals-measured-at' label='Date and time measured' type='datetime-local' required value={measuredAt} onChange={setMeasuredAt}
          max={toDateTimeInput(new Date())} error={timeError || undefined} />
        <VitalsEntry entry={entry} onField={(k, v) => setEntry((e) => ({ ...e, [k]: v }))} measures={more ? [...COMMON, ...MORE] : COMMON}
          errors={errors} revealAll={attempted} idPrefix='record-vitals' />
        {bodyMass !== null && (
          <div aria-live='polite' style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12.5, color: navy }}>
            <span>BMI <strong>{bodyMass}</strong> kg/m²</span><FlagBadge flag={bodyFlag} />
            {parseNumber(entry.height) === null && <span style={{ color: gray500 }}>using the last height recorded, {lastHeight} cm</span>}
          </div>
        )}
        <div>
          <GhostBtn onClick={() => setMore((m) => !m)} aria-expanded={more}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {more ? <ChevronUp size={14} aria-hidden='true' /> : <ChevronDown size={14} aria-hidden='true' />}
              {more ? 'Fewer measurements' : 'More: waist, HbA1c, cholesterol, other'}
            </span>
          </GhostBtn>
        </div>
        <Textarea id='vitals-notes' label='Notes (optional)' value={notes} onChange={setNotes} rows={2} placeholder='e.g. measured after a 10-minute rest; patient took medication this morning' />
        <div style={{ fontSize: 12, color: gray500 }}>Saved with your name and the time. A reading cannot be changed later; a wrong one can be marked as entered in error.</div>
        {error && <div role='alert' style={{ fontSize: 13, color: danger }}>{error}</div>}
      </div>
    </Modal>
  )
}
