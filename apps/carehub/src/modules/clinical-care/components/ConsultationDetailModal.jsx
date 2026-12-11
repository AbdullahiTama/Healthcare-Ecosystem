import { useCallback, useEffect, useState } from 'react'
import { FileDown, Lock, PlusCircle } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Modal, Pill, TealBtn, GhostBtn, Avatar, Loading, Sel, Textarea } from '../../../components/ui'
import { PharmacyDetail, SkincareDetail, parseConsultationData } from '../../consultation/ConsultationDetailParts'
import { printConsultation, printPharmacyConsultation } from '../../consultation/consultationPrint'
import { consultationRepository as defaultRepository } from '../../consultation/repositories'
import { consultationErrorMessage } from '../services/consultationForm'

const { navy, gray500, gray600, border, bg, danger } = theme
const when = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '')

// A completed consultation, read-only. A signed record is never edited (the database refuses it); what was missed or
// wrong is added after it as an addendum or a correction (with its reason), each recorded with who made it and when,
// and shown and printed after the record.
export default function ConsultationDetailModal({ consultation, brand, patientNo = '', onClose, repository = defaultRepository }) {
  const c = consultation
  const [amendments, setAmendments] = useState([])
  const [state, setState] = useState('loading') // loading | ready | error
  const [adding, setAdding] = useState(false)

  const load = useCallback(async () => {
    if (!c?.id) return
    setState('loading')
    try {
      setAmendments((await repository.getAmendments([c.id])) || [])
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: amendments load failed:', e?.message)
      setState('error')
    }
  }, [c?.id, repository])

  useEffect(() => { setAdding(false); load() }, [load])

  if (!c) return null
  const d = parseConsultationData(c)
  const recProducts = Array.isArray(c.recommended_products) ? c.recommended_products : []
  const isPharmacy = c.consultation_type === 'pharmacy'
  const print = () => (isPharmacy ? printPharmacyConsultation(c, brand, { amendments, patientNo }) : printConsultation(c, brand))

  return (
    <Modal show={!!c} onClose={onClose} title={'Consultation: ' + (c.client_name || '')} wide
      footer={
        <>
          <GhostBtn onClick={() => setAdding(true)} disabled={adding} style={{ flex: 1, padding: 12 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><PlusCircle size={14} aria-hidden='true' /> Addendum or correction</span>
          </GhostBtn>
          <TealBtn onClick={print} style={{ flex: 1, padding: 12 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><FileDown size={14} aria-hidden='true' /> Print / PDF</span>
          </TealBtn>
        </>
      }>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14, padding: 14, borderRadius: theme.radius.lg, background: bg, flexWrap: 'wrap' }}>
        <Avatar name={c.client_name} size={46} />
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 800, fontSize: 15, color: navy }}>{c.client_name}</div>
          <div style={{ fontSize: 12, color: gray500 }}>{[c.consultation_date, c.provider_name].filter(Boolean).join(' · ')}</div>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {patientNo && <Pill label={patientNo} type='teal' />}
          <Pill label={isPharmacy ? 'Pharmacy' : 'Skincare'} type={isPharmacy ? 'blue' : 'green'} />
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14, fontSize: 12, color: gray600 }}>
        <Lock size={13} aria-hidden='true' />
        <span>
          Signed{c.signed_by_name ? ' by ' + c.signed_by_name : ''}{c.signed_at ? ' on ' + when(c.signed_at) : ''}. A signed consultation cannot be changed; add an addendum or a correction instead.
        </span>
      </div>

      {isPharmacy ? <PharmacyDetail d={d} recProducts={recProducts} /> : <SkincareDetail d={d} recProducts={recProducts} />}

      <section aria-labelledby='amendments-title' style={{ marginTop: 18 }}>
        <h3 id='amendments-title' style={{ fontSize: 11, fontWeight: 800, color: gray500, textTransform: 'uppercase', letterSpacing: '0.5px', margin: '0 0 8px' }}>Addenda and corrections</h3>
        {state === 'loading' && <Loading text='Loading addenda...' />}
        {state === 'error' && (
          <div role='alert' style={{ fontSize: 13, color: danger }}>
            Addenda could not be loaded. <button type='button' onClick={load} style={{ background: 'none', border: 'none', color: theme.tealDeep, fontWeight: 700, cursor: 'pointer', padding: 0 }}>Try again</button>
          </div>
        )}
        {state === 'ready' && amendments.length === 0 && !adding && <div style={{ fontSize: 12.5, color: gray500 }}>None. The record stands as signed.</div>}
        {state === 'ready' && amendments.length > 0 && (
          <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {amendments.map((a) => (
              <li key={a.id} style={{ padding: 12, borderRadius: theme.radius.md, border: `1px solid ${border}`, background: theme.cardBg }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 4 }}>
                  <Pill label={a.kind === 'correction' ? 'Correction' : 'Addendum'} type={a.kind === 'correction' ? 'amber' : 'blue'} />
                  <span style={{ fontSize: 12, color: gray500 }}>{[a.author_name, when(a.created_at)].filter(Boolean).join(' · ')}</span>
                </div>
                <div style={{ fontSize: 13, color: navy, whiteSpace: 'pre-wrap' }}>{a.body}</div>
                {a.kind === 'correction' && a.reason && <div style={{ fontSize: 12, color: gray600, marginTop: 4 }}>Reason: {a.reason}</div>}
              </li>
            ))}
          </ol>
        )}
        {adding && (
          <AmendmentForm repository={repository} consultationId={c.id} onCancel={() => setAdding(false)}
            onSaved={(row) => { setAdding(false); setAmendments((list) => [...list, row]) }} />
        )}
      </section>
    </Modal>
  )
}

function AmendmentForm({ repository, consultationId, onCancel, onSaved }) {
  const [kind, setKind] = useState('addendum')
  const [body, setBody] = useState('')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function save() {
    if (!body.trim()) { setError(kind === 'correction' ? 'Write the correction.' : 'Write the addendum.'); return }
    if (kind === 'correction' && !reason.trim()) { setError('A correction needs a reason.'); return }
    setSaving(true)
    setError('')
    try {
      const row = await repository.amend(consultationId, kind, body.trim(), kind === 'correction' ? reason.trim() : '')
      onSaved(Array.isArray(row) ? row[0] : row)
    } catch (e) {
      console.error('Clinical Care: amendment failed:', e?.message)
      setError(consultationErrorMessage(e, 'The addendum could not be saved. Check your connection and try again.'))
      setSaving(false)
    }
  }

  return (
    <div role='group' aria-label='New addendum or correction' style={{ marginTop: 12, padding: 14, borderRadius: theme.radius.md, border: `1px solid ${border}`, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <Sel label='Type' value={kind} onChange={(v) => setKind(v || 'addendum')} placeholder='Choose...'
        options={[{ value: 'addendum', label: 'Addendum: information added after signing' }, { value: 'correction', label: 'Correction: something recorded was wrong' }]} />
      <Textarea label={kind === 'correction' ? 'Correction' : 'Addendum'} required value={body} onChange={setBody} rows={4} id='amendment-body' />
      {kind === 'correction' && <Textarea label='Reason for the correction' required value={reason} onChange={setReason} rows={2} id='amendment-reason' />}
      <div style={{ fontSize: 12, color: gray500 }}>Saved with your name and the time. It cannot be edited or deleted afterwards.</div>
      {error && <div role='alert' style={{ fontSize: 13, color: danger }}>{error}</div>}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <GhostBtn onClick={onCancel} disabled={saving} style={{ padding: '10px 16px' }}>Cancel</GhostBtn>
        <TealBtn onClick={save} disabled={saving} style={{ padding: '10px 16px' }}>{saving ? 'Saving…' : 'Save'}</TealBtn>
      </div>
    </div>
  )
}
