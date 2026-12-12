import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Save, Trash2, X } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Pill, Avatar, TealBtn, GhostBtn, RedBtn, ConfirmDialog, Modal } from '../../../components/ui'
import PharmacyForm from '../../consultation/PharmacyForm'
import { consultationRepository as defaultRepository } from '../../consultation/repositories'
import { saleRepository as defaultSales } from '../../pos/repositories'
import { invalidateSalesFigures } from '../../../hooks/queries'
import { genId } from '../../../lib/utils'
import { useConsultationAutosave } from '../useConsultationAutosave'
import { deviceBackup as defaultBackup } from '../services/deviceBackup'
import { isPending } from '../services/autosave'
import {
  missingForSigning, signingProblem, splitProducts, chargeLines, linesTotal, finalizeForSigning, consultationErrorMessage,
} from '../services/consultationForm'
import { formatDueDate } from '../services/followUps'
import SaveStatus from './SaveStatus'

const { navy, gray500, gray600, border, danger } = theme

const banner = (tone) => ({
  display: 'flex', gap: 10, alignItems: 'flex-start', padding: '12px 14px', borderRadius: theme.radius.md, marginBottom: 12, fontSize: 13, lineHeight: 1.5,
  background: tone === 'danger' ? theme.dangerBg : tone === 'warning' ? theme.warningBg : theme.infoBg,
  color: tone === 'danger' ? theme.danger : tone === 'warning' ? theme.warning : theme.info,
})

// One consultation draft, open for editing. It saves itself (useConsultationAutosave): there is no Save button to
// forget. "Save now" only sends what is pending at once. Completing signs it: the database checks the requirements,
// stamps the signer from the account and locks the record; dispensed items become one sale, created first and linked
// on signing.
//
// The parent (NewConsultation) loads the draft and passes what to open. A "Load the saved version" after a conflict
// asks the parent to reload (onReloadSaved), which remounts this editor with the database's draft.
export default function ConsultationEditor({
  brand, products = [], scope, draftId, client, profile,
  initialContent, initialRevision = 0, initialPending = false, initialConflict = false, restoredFromDevice = false,
  onReloadSaved, onLeave, onCompleted, onDiscarded, showToast = () => {},
  repository = defaultRepository, sales = defaultSales, backup = defaultBackup,
}) {
  const queryClient = useQueryClient()
  const [content, setContent] = useState(initialContent)
  const [problem, setProblem] = useState('') // why Complete could not go ahead
  const [confirmSign, setConfirmSign] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [busy, setBusy] = useState('') // '' | 'signing' | 'discarding' | 'leaving'
  const problemRef = useRef(null)

  const autosave = useConsultationAutosave({
    repository, backup, scope, businessId: brand?.id, draftId, client, content,
    initialRevision, initialPending, initialConflict,
  })
  const { status } = autosave

  // Returning to New Consultation reopens this draft where it was left, until it is completed, discarded or closed.
  useEffect(() => { backup.setOpen(scope, draftId) }, [backup, scope, draftId])

  useEffect(() => { if (problem) problemRef.current?.focus() }, [problem])

  const { services } = splitProducts(products)
  const lines = chargeLines(content, services)
  const allergies = profile && [profile.drug_allergies, profile.food_allergies, profile.other_allergies].filter(Boolean).join('; ')

  async function saveNow() {
    try {
      await autosave.flush()
      showToast('Draft saved.', { type: 'success' })
    } catch (e) {
      // The status pill and the banner already say what happened; the toast confirms the button did something.
      showToast(consultationErrorMessage(e, 'The draft could not be saved yet. It is kept on this device.'), { type: 'warning' })
    }
  }

  function startComplete() {
    setProblem('')
    const missing = missingForSigning(content, client)
    if (missing.length) { setProblem('Before completing, add: ' + missing.join(', ') + '.'); return }
    // Checked before anything is charged: the database refuses the same values when signing (CONSULT_INVALID).
    const invalid = signingProblem(content)
    if (invalid) { setProblem(invalid); return }
    if (content.data.charge?.enabled && !lines.length) {
      setProblem('Charging is turned on but there is nothing to charge. Choose a fee product, add dispensed products, or turn charging off.')
      return
    }
    setConfirmSign(true)
  }

  async function complete() {
    setConfirmSign(false)
    setBusy('signing')
    setProblem('')
    try {
      // 1. The database must hold what is on screen before it is signed.
      await autosave.flush()

      // 2. Dispensed items: one sale per consultation. The reference is derived from the consultation, so a retry
      //    after a dropped connection finds the sale already recorded instead of charging twice (sales.dispense_ref is
      //    unique per business). Fail-loud: never queued offline.
      let saleId = content.data.charge?.sale_id || null
      if (lines.length && !saleId) {
        const total = linesTotal(lines)
        const result = await sales.create(brand.id, {
          txn_no: genId('TXN'),
          dispense_ref: 'CONSULT-' + draftId,
          client_id: client.id,
          client_name: client.full_name,
          items: JSON.stringify(lines),
          subtotal: total, discount: 0, total,
          payment_method: 'Cash', amount_paid: total, balance: 0,
          is_credit: false, is_on_hold: false,
        }, { queueOffline: false })
        saleId = result?.sale?.id || null
        if (!saleId) throw new Error('The sale for the dispensed items was not recorded. Nothing was signed.')
        invalidateSalesFigures(queryClient)
      }

      // 3. The record as signed (patient name, charge summary, sale), saved, then signed at that revision.
      const final = finalizeForSigning(content, client, services, saleId)
      setContent(final)
      await autosave.flush(final)
      const signed = await repository.sign(draftId, autosave.getRevision(), saleId)

      autosave.finish('completed')
      backup.setOpen(scope, null)
      queryClient.invalidateQueries({ queryKey: ['clients', 'consults', client.id] })
      queryClient.invalidateQueries({ queryKey: ['clients', 'history', client.id] })
      const followUp = signed?.follow_up_id && final.data.assessment?.followup_date
        ? ' Follow-up due ' + formatDueDate({ due_date: final.data.assessment.followup_date }) + '.'
        : ''
      onCompleted?.(signed, 'Consultation completed and signed.' + (signed?.patient_no ? ' Patient ID ' + signed.patient_no + '.' : '') + followUp)
    } catch (e) {
      console.error('Clinical Care: completing a consultation failed:', e?.message)
      setProblem(consultationErrorMessage(e, e?.message && !/^Supabase error/.test(e.message)
        ? e.message
        : 'The consultation could not be completed. Your draft is saved; try again.'))
    }
    setBusy('')
  }

  async function discard() {
    setConfirmDiscard(false)
    setBusy('discarding')
    try {
      // Let a save already on its way land first, so it cannot recreate the draft after it is deleted.
      await autosave.flush().catch(() => null)
      // A draft that never reached the database (created offline) has nothing to delete there; one already gone
      // (discarded on another device) is what was asked for.
      if (autosave.getRevision() > 0) {
        await repository.discardDraft(draftId).catch((e) => { if (!/CONSULT_NOT_FOUND/.test(String(e?.message))) throw e })
      }
      autosave.finish('discarded')
      backup.setOpen(scope, null)
      onDiscarded?.('Draft discarded.')
    } catch (e) {
      console.error('Clinical Care: discarding a draft failed:', e?.message)
      setProblem(consultationErrorMessage(e, 'The draft could not be discarded. Check your connection and try again.'))
      setBusy('')
    }
  }

  async function leave() {
    setBusy('leaving')
    let saved = true
    try { await autosave.flush() } catch (e) { saved = false }
    backup.setOpen(scope, null)
    setBusy('')
    onLeave?.(saved
      ? 'Draft saved. Resume it any time from Your drafts.'
      : 'Your latest changes are kept on this device and will be saved when the connection is back. Resume the draft from Your drafts.')
  }

  function loadSaved() {
    // The device copy is the version being given up; the database draft is reopened.
    backup.remove(scope, draftId)
    onReloadSaved?.()
  }

  const locked = status === 'completed' || busy === 'signing' || busy === 'discarding'

  return (
    <div>
      <Card style={{ padding: 14, marginBottom: 14, position: 'sticky', top: 0, zIndex: 5 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <Avatar name={client?.full_name} size={42} />
          <div style={{ minWidth: 0, flex: '1 1 180px' }}>
            <div style={{ fontWeight: 800, fontSize: 15, color: navy }}>{client?.full_name}</div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 3 }}>
              {profile?.patient_no ? <Pill label={profile.patient_no} type='teal' /> : <Pill label='Patient ID on completion' type='gray' />}
              <span style={{ fontSize: 12, color: gray500 }}>{[client?.phone, client?.gender].filter(Boolean).join(' · ')}</span>
            </div>
          </div>
          <SaveStatus status={status} lastSavedAt={autosave.lastSavedAt} />
        </div>
        {(allergies || profile?.no_known_allergies) && (
          <div style={{ marginTop: 10, fontSize: 12.5, fontWeight: 700, color: allergies ? danger : theme.success }}>
            {allergies ? <><AlertTriangle size={13} aria-hidden='true' style={{ verticalAlign: '-2px' }} /> Allergies on record: {allergies}</> : 'No known allergies on record'}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
          <GhostBtn onClick={leave} disabled={!!busy}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><X size={14} aria-hidden='true' /> Close</span></GhostBtn>
          <GhostBtn onClick={saveNow} disabled={locked || status === 'saving' || status === 'conflict'}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Save size={14} aria-hidden='true' /> Save now</span></GhostBtn>
          <RedBtn onClick={() => setConfirmDiscard(true)} disabled={locked}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Trash2 size={14} aria-hidden='true' /> Discard</span></RedBtn>
          <TealBtn onClick={startComplete} disabled={locked || status === 'conflict'} style={{ marginLeft: 'auto' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><CheckCircle2 size={14} aria-hidden='true' /> {busy === 'signing' ? 'Completing…' : 'Complete and sign'}</span>
          </TealBtn>
        </div>
      </Card>

      {restoredFromDevice && status !== 'conflict' && (
        <div role='status' style={banner('info')}>Changes kept on this device were restored{isPending(status) ? ' and are being saved' : ' and saved'}.</div>
      )}
      {status === 'conflict' && (
        <div role='alert' style={banner('danger')}>
          <AlertTriangle size={16} aria-hidden='true' style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700 }}>This draft was changed on another tab or device.</div>
            <div style={{ color: gray600, marginTop: 2 }}>Your version is on screen and kept on this device. Choose which one to keep; the other is replaced.</div>
            <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              <GhostBtn onClick={loadSaved}>Load the saved version</GhostBtn>
              <TealBtn onClick={() => autosave.keepMine().catch(() => {})}>Keep my version</TealBtn>
            </div>
          </div>
        </div>
      )}
      {status === 'error' && (
        <div role='alert' style={banner('danger')}>
          <AlertTriangle size={16} aria-hidden='true' style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1 }}>
            <div>{autosave.error || 'The last save did not go through.'} Your changes are kept on this device.</div>
            <GhostBtn onClick={() => autosave.flush().catch(() => {})} style={{ marginTop: 8 }}>Try again</GhostBtn>
          </div>
        </div>
      )}
      {status === 'offline' && (
        <div role='status' style={banner('warning')}>No connection. Keep working: your changes are kept on this device and saved as soon as you are back online.</div>
      )}
      {status === 'completed' && !busy && (
        <div role='status' style={banner('info')}>This consultation has been completed and signed. It can no longer be edited here.</div>
      )}
      {problem && (
        <div role='alert' tabIndex={-1} ref={problemRef} style={banner('danger')}>
          <AlertTriangle size={16} aria-hidden='true' style={{ flexShrink: 0, marginTop: 2 }} />
          <div>{problem}</div>
        </div>
      )}

      <fieldset disabled={locked} style={{ border: 'none', margin: 0, padding: 0, minWidth: 0 }}>
        <PharmacyForm brand={brand} products={products} content={content} onChange={setContent} client={client} profile={profile} />
      </fieldset>

      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8, flexWrap: 'wrap', paddingTop: 12, borderTop: `1px solid ${border}` }}>
        <SaveStatus status={status} lastSavedAt={autosave.lastSavedAt} announce={false} />
        <TealBtn onClick={startComplete} disabled={locked || status === 'conflict'}>{busy === 'signing' ? 'Completing…' : 'Complete and sign'}</TealBtn>
      </div>

      <Modal show={confirmSign} onClose={() => setConfirmSign(false)} title='Complete and sign this consultation?' preventBackdropClose
        footer={
          <>
            <GhostBtn onClick={() => setConfirmSign(false)} style={{ flex: 1 }}>Keep editing</GhostBtn>
            <TealBtn onClick={complete} style={{ flex: 1 }}>Complete and sign</TealBtn>
          </>
        }>
        <div style={{ fontSize: 13, color: gray600, lineHeight: 1.6 }}>
          <p style={{ marginTop: 0 }}>The consultation is signed with your account and added to {client?.full_name}'s record. After that it cannot be changed: anything missed is added as an addendum or a correction.</p>
          {lines.length > 0 && !content.data.charge?.sale_id && (
            <p style={{ marginBottom: 0 }}>A sale of <strong>₦{linesTotal(lines).toLocaleString()}</strong> ({lines.length} item{lines.length > 1 ? 's' : ''}) is recorded and linked to it. Stock is updated as for any sale.</p>
          )}
        </div>
      </Modal>

      <ConfirmDialog show={confirmDiscard} onClose={() => setConfirmDiscard(false)} onConfirm={discard}
        title='Discard this draft?' confirmLabel='Discard draft'
        consequence={`Everything typed in this consultation for ${client?.full_name || 'this patient'} is deleted and cannot be recovered. Completed consultations are not affected.`} />
    </div>
  )
}
