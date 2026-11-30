import { useState } from 'react'
import { Pill as PillIcon, AlertTriangle, ArrowLeft, CheckCircle, HelpCircle, XCircle, History } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, SectionHead, Inp, Sel, Textarea, TealBtn, GhostBtn, Loading, Empty, ErrorState, Pill, useToast, Toast } from '../../../components/ui'
import { hospitalRepository } from '../repositories'
import { hospitalErrorMessage, VISIT_STATUS_LABEL } from '../services'
import { pharmacyQueueRows, PHARMACY_VIEWS, prescriptionDetail, dispenseLines } from '../services/pharmacy'
import { useLoad, Tabs, Check, sectionTitle, muted, grid } from '../nursing/shared'

// The hospital pharmacy (Hospital Model: prescription and hospital pharmacy, carehub_20270214). The queue of
// prescriptions to review, to dispense and waiting for the prescriber; for one prescription: the patient, visit,
// prescriber and allergies, each medicine with what is still to supply and the stock on hand, the review (verify, ask
// the prescriber, reject), dispensing (a quantity from stock, from a batch where the product is batch-tracked, or
// unavailable with a reason), and the full trace of reviews and dispensing events with their stock movements.
// Nothing is kept only on screen; the database decides who may do what and keeps every event.
// docs/architecture/Hospital-Pharmacy.md

const { navy, gray500, gray600, border, danger, dangerBg, success, tealDeep } = theme

export default function PharmacyWorkspace({ brand, repository = hospitalRepository }) {
  const businessId = brand?.id
  const toast = useToast()
  const queue = useLoad(async () => pharmacyQueueRows(await repository.pharmacyQueue(businessId)), businessId, { label: 'Pharmacy' })
  const [view, setView] = useState('review')
  const [openId, setOpenId] = useState(null)
  if (!businessId) return <Empty icon={<PillIcon size={40} />} message='Choose a hospital first.' />
  const rows = queue.data || []

  if (openId) {
    return (
      <>
        <PrescriptionView id={openId} repository={repository} toast={toast.show} onBack={() => { setOpenId(null); queue.reload() }} />
        <Toast msg={toast.msg} type={toast.type} actionLabel={toast.actionLabel} onAction={toast.onAction} />
      </>
    )
  }

  const current = PHARMACY_VIEWS.find((v) => v.key === view) || PHARMACY_VIEWS[0]
  const shown = rows.filter(current.test)
  return (
    <div>
      <SectionHead title='Pharmacy' sub='Prescriptions from doctors: review, dispense, and follow up with the prescriber.' />
      <Tabs idPrefix='ph' label='Pharmacy queue views' value={view} onChange={setView}
        tabs={PHARMACY_VIEWS.map((v) => ({ key: v.key, label: v.label, count: rows.filter(v.test).length }))} />
      <div role='tabpanel' id='ph-panel' aria-labelledby={`ph-tab-${view}`}>
        {queue.status === 'loading' && <Loading text='Loading prescriptions…' />}
        {queue.status === 'error' && <ErrorState message={queue.error} onRetry={queue.reload} />}
        {queue.status === 'ready' && shown.length === 0 && <Empty icon={<PillIcon size={40} />} message='No prescriptions here right now.' />}
        {queue.status === 'ready' && shown.length > 0 && (
          <ul aria-label='Prescriptions' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {shown.map((r) => (
              <li key={r.id}>
                <Card style={{ padding: '14px 16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                    <div>
                      <div style={{ fontSize: 15, fontWeight: 800, color: navy }}>{r.patient} {r.ward && <Pill label='Ward' type='purple' />}</div>
                      <div style={muted}>{[r.regNo, `prescribed by ${r.prescriber}`, r.signedAt, `${r.items} medicine${r.items === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                        <Pill label={r.statusLabel} type={r.pill} />
                        {r.itemsOpen > 0 && r.status !== 'pending' && <Pill label={`${r.itemsOpen} still to supply`} type='amber' />}
                        {r.allergies > 0 && <Pill label={`${r.allergies} allerg${r.allergies === 1 ? 'y' : 'ies'}`} type='red' />}
                      </div>
                      {r.lastNote && (r.status === 'clarification_requested' || r.status === 'rejected') && <div style={{ fontSize: 12, color: gray600, marginTop: 4 }}>Note: {r.lastNote}</div>}
                    </div>
                    <TealBtn onClick={() => setOpenId(r.id)} aria-label={`Open the prescription for ${r.patient}`}>Open</TealBtn>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Toast msg={toast.msg} type={toast.type} actionLabel={toast.actionLabel} onAction={toast.onAction} />
    </div>
  )
}

function PrescriptionView({ id, repository, toast, onBack }) {
  const load = useLoad(async () => prescriptionDetail(await repository.prescriptionDetail(id)), id, { label: 'Pharmacy' })
  const [review, setReview] = useState(null) // { action: 'clarify' | 'reject', note }
  const [form, setForm] = useState({}) // { [itemId]: { quantity, unavailable, reason, batchId, note } }
  const [busy, setBusy] = useState(false)

  if (load.status === 'loading') return <Loading text='Loading the prescription…' />
  if (load.status === 'error') return <div><GhostBtn onClick={onBack}><ArrowLeft size={14} aria-hidden='true' /> Back</GhostBtn><ErrorState message={load.error} onRetry={load.reload} /></div>
  const d = load.data
  const canReview = d.status === 'pending'
  const canAsk = ['pending', 'verified'].includes(d.status)
  const canReject = ['pending', 'verified', 'clarification_requested'].includes(d.status)
  const canDispense = ['verified', 'partially_dispensed'].includes(d.status)
  const set = (itemId, patch) => setForm((f) => ({ ...f, [itemId]: { ...(f[itemId] || {}), ...patch } }))

  async function run(fn, done) {
    setBusy(true)
    try { await fn(); toast(done); setReview(null); setForm({}); await load.reload() } catch (e) {
      console.error('[Pharmacy] action failed', e)
      toast(hospitalErrorMessage(e, 'Could not save. Nothing was changed; please try again.'), { type: 'error' })
    }
    setBusy(false)
  }
  function submitReview() {
    if (!review.note.trim()) { toast(review.action === 'reject' ? 'Enter the reason for rejecting it.' : 'Enter the question for the prescriber.', { type: 'warning' }); return }
    run(() => repository.reviewPrescription({ prescriptionId: d.id, action: review.action, note: review.note.trim() }),
      review.action === 'reject' ? 'Prescription rejected. The prescriber has the reason.' : 'Question sent to the prescriber.')
  }
  function submitDispense() {
    const { problem, lines } = dispenseLines(d, form)
    if (problem) { toast(problem, { type: 'warning' }); return }
    run(() => repository.dispenseItems({ prescriptionId: d.id, lines }), 'Dispensing recorded.')
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div><GhostBtn onClick={onBack}><ArrowLeft size={14} aria-hidden='true' /> Back to the queue</GhostBtn></div>
      <Card style={{ padding: '14px 16px' }} aria-label='Prescription'>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 18, fontWeight: 900, color: navy }}>{d.patient.name} {d.ward && <Pill label='Ward supply' type='purple' />}</div>
            <div style={muted}>{[d.patient.gender, d.patient.dob && `DOB ${d.patient.dob}`, d.encounter.regNo, VISIT_STATUS_LABEL[d.encounter.status] || d.encounter.status].filter(Boolean).join(' · ')}</div>
            <div style={muted}>Prescribed by {d.prescriber || 'unknown'} · signed {d.signedAt}{d.replaces ? ' · replaces an earlier prescription' : ''}</div>
          </div>
          <Pill label={d.statusLabel} type={d.status === 'dispensed' ? 'green' : d.status === 'rejected' ? 'red' : 'amber'} />
        </div>
        <div role={d.allergies.length ? 'alert' : undefined} style={{ marginTop: 8, padding: '8px 12px', borderRadius: theme.radius.md, background: d.allergies.length ? dangerBg : 'transparent', border: `1px solid ${d.allergies.length ? danger : border}`, fontSize: 13, fontWeight: 700, color: d.allergies.length ? danger : gray500 }}>
          {d.allergies.length ? <><AlertTriangle size={13} aria-hidden='true' /> Allergies: {d.allergies.join('; ')}</> : 'No allergies recorded for this patient'}
        </div>
        {d.notes && <div style={{ fontSize: 13, color: gray600, marginTop: 6 }}>Prescriber's notes: {d.notes}</div>}
      </Card>

      <Card style={{ padding: '14px 16px' }}>
        <div style={sectionTitle}>Medicines</div>
        <ol aria-label='Medicines' style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'grid', gap: 10 }}>
          {d.items.map((i) => (
            <li key={i.id} style={{ padding: '10px 12px', borderRadius: theme.radius.md, border: `1px solid ${border}` }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ fontWeight: 800, color: navy }}><PillIcon size={14} color={tealDeep} aria-hidden='true' /> {i.name}{i.detail ? ` ${i.detail}` : ''}</div>
                <div style={muted}>
                  {i.quantity != null ? `Prescribed ${i.quantity}` : 'Quantity not stated'} · dispensed {i.dispensed}
                  {i.unavailable ? ' · unavailable' : i.outstanding != null ? ` · ${i.outstanding} to supply` : ''}
                </div>
              </div>
              {i.sig && <div style={{ fontSize: 13, color: navy }}>{i.sig}</div>}
              {i.instructions && <div style={{ fontSize: 12, color: gray600 }}>{i.instructions}</div>}
              {i.product && <div style={{ fontSize: 12, color: i.product.stock > 0 ? success : danger }}>Stock: {i.product.name}, {i.product.stock} on hand</div>}
              {!i.product && <div style={{ fontSize: 12, color: gray500 }}>Not linked to a stock item: supplying it records the event without taking stock.</div>}
              {canDispense && i.open && (
                <div style={{ ...grid(160), marginTop: 8, alignItems: 'end' }}>
                  {!form[i.id]?.unavailable && <Inp id={`qty-${i.id}`} label='Quantity to dispense' value={form[i.id]?.quantity} onChange={(v) => set(i.id, { quantity: v })}
                    placeholder={i.outstanding != null ? `up to ${i.outstanding}` : ''} />}
                  {!form[i.id]?.unavailable && i.product?.tracked && <Sel id={`batch-${i.id}`} label='Batch' value={form[i.id]?.batchId} onChange={(v) => set(i.id, { batchId: v })}
                    options={i.product.batches.map((b) => ({ value: b.id, label: b.label }))} placeholder='Choose the batch' />}
                  <Check id={`unavail-${i.id}`} label='Cannot be supplied' checked={form[i.id]?.unavailable} onChange={(v) => set(i.id, { unavailable: v })} />
                  {form[i.id]?.unavailable && <Inp id={`reason-${i.id}`} label='Reason *' value={form[i.id]?.reason} onChange={(v) => set(i.id, { reason: v })} placeholder='e.g. out of stock' />}
                </div>
              )}
            </li>
          ))}
        </ol>
        {canDispense && <div style={{ marginTop: 12 }}><TealBtn onClick={submitDispense} disabled={busy}>{busy ? 'Saving…' : 'Record dispensing'}</TealBtn></div>}
        {canDispense && <div style={{ ...muted, marginTop: 6 }}>Less than the prescribed quantity is a partial supply; the rest stays to supply until dispensed or recorded unavailable.</div>}
      </Card>

      {(canReview || canAsk || canReject) && (
        <Card style={{ padding: '14px 16px' }} aria-busy={busy}>
          <div style={sectionTitle}>Pharmacist review</div>
          {!review && (
            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              {canReview && <TealBtn onClick={() => run(() => repository.reviewPrescription({ prescriptionId: d.id, action: 'verify' }), 'Verified. It can now be dispensed.')} disabled={busy}><CheckCircle size={14} aria-hidden='true' /> Verify</TealBtn>}
              {canAsk && <GhostBtn onClick={() => setReview({ action: 'clarify', note: '' })}><HelpCircle size={14} aria-hidden='true' /> Ask the prescriber</GhostBtn>}
              {canReject && <GhostBtn onClick={() => setReview({ action: 'reject', note: '' })}><XCircle size={14} aria-hidden='true' /> Reject</GhostBtn>}
            </div>
          )}
          {review && (
            <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
              <Textarea id='rx-review-note' label={review.action === 'reject' ? 'Reason for rejecting *' : 'Question for the prescriber *'} rows={2} value={review.note} onChange={(v) => setReview((r) => ({ ...r, note: v }))} />
              <div style={{ display: 'flex', gap: 8 }}>
                <TealBtn onClick={submitReview} disabled={busy}>{review.action === 'reject' ? 'Reject prescription' : 'Send question'}</TealBtn>
                <GhostBtn onClick={() => setReview(null)} disabled={busy}>Cancel</GhostBtn>
              </div>
            </div>
          )}
        </Card>
      )}

      <Card style={{ padding: '14px 16px' }}>
        <div style={sectionTitle}><History size={15} aria-hidden='true' /> Record of this prescription</div>
        <ol aria-label='Prescription record' style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 13, color: navy, display: 'grid', gap: 4 }}>
          <li>Prescribed and signed by {d.prescriber || 'unknown'} · {d.signedAt}</li>
          {[...d.reviews.map((v) => ({ at: v.at, key: v.id, text: `${v.action[0].toUpperCase()}${v.action.slice(1)} by ${v.by}${v.note ? `: ${v.note}` : ''}` })),
            ...d.dispensing.map((e) => ({ at: e.at, key: e.id, text: e.kind === 'unavailable'
              ? `${e.medicine}: recorded unavailable by ${e.by} (${e.reason})`
              : `${e.medicine}: ${e.quantity ?? 'all'} dispensed by ${e.by}${e.stock ? ` · ${e.stock}` : ''}${e.note ? ` · ${e.note}` : ''}` }))]
            .sort((a, b) => a.at.localeCompare(b.at))
            .map((x) => <li key={x.key}><span style={{ color: gray500 }}>{x.at}</span> {x.text}</li>)}
        </ol>
      </Card>
    </div>
  )
}
