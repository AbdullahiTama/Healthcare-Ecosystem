// Hospital Model: pure rules of the hospital pharmacy and the medication record (carehub_20270214; no data access).
// The database checks the same rules; these only explain them before sending.
// docs/architecture/Hospital-Pharmacy.md
import { asList } from './index'

const str = (v) => (v == null ? '' : String(v)).trim()
const when = (v) => String(v || '').slice(0, 16).replace('T', ' ')

export const RX_STATUS = {
  pending: { label: 'To review', pill: 'amber' },
  verified: { label: 'Verified: to dispense', pill: 'blue' },
  partially_dispensed: { label: 'Partly dispensed', pill: 'blue' },
  clarification_requested: { label: 'Waiting for the prescriber', pill: 'purple' },
  rejected: { label: 'Rejected', pill: 'red' },
  cancelled: { label: 'Cancelled', pill: 'gray' },
  dispensed: { label: 'Dispensed', pill: 'green' },
}
export const rxStatusLabel = (s) => RX_STATUS[s]?.label || str(s).replace(/_/g, ' ')

/** Views of the pharmacy workspace. */
export const PHARMACY_VIEWS = [
  { key: 'review', label: 'To review', test: (r) => r.status === 'pending' },
  { key: 'dispense', label: 'To dispense', test: (r) => r.status === 'verified' || r.status === 'partially_dispensed' },
  { key: 'waiting', label: 'Waiting for the prescriber', test: (r) => r.status === 'clarification_requested' || r.status === 'rejected' },
  { key: 'closed', label: 'Recently closed', test: (r) => r.status === 'dispensed' || r.status === 'cancelled' },
]

/** hospital_pharmacy_queue rows for display. */
export function pharmacyQueueRows(raw) {
  return asList(raw).map((r) => ({
    id: r?.prescription_id, patientId: r?.patient_id, clientId: r?.client_id, patient: str(r?.patient_name) || 'Patient', regNo: str(r?.reg_no),
    encounterStatus: str(r?.encounter_status), ward: r?.setting === 'ward', prescriber: str(r?.prescriber), prescriberRole: str(r?.prescriber_role),
    signedAt: when(r?.signed_at), status: str(r?.status), statusLabel: rxStatusLabel(r?.status), pill: RX_STATUS[r?.status]?.pill || 'gray',
    items: Number(r?.items) || 0, itemsOpen: Number(r?.items_open) || 0, allergies: Number(r?.allergies) || 0,
    reviewedBy: str(r?.reviewed_by_name), lastNote: str(r?.last_review_note), closedAt: when(r?.closed_at),
  }))
}

/** hospital_prescription_detail for display. Bad input reads as empty. */
export function prescriptionDetail(raw) {
  const d = raw && typeof raw === 'object' ? raw : {}
  const rx = d.prescription || {}
  return {
    id: rx.id, status: str(rx.status), statusLabel: rxStatusLabel(rx.status), ward: rx.setting === 'ward', notes: str(rx.notes),
    prescriber: [rx.prescriber, rx.prescriber_role].map(str).filter(Boolean).join(', '), signedAt: when(rx.signed_at),
    consultationId: rx.consultation_id || null, replaces: rx.replaces_prescription_id || null, replacedBy: rx.replaced_by || null,
    reviewedBy: str(rx.reviewed_by_name), reviewedAt: when(rx.reviewed_at), dispensedBy: str(rx.dispensed_by), dispensedAt: when(rx.dispensed_at),
    patient: { clientId: d.patient?.client_id || null, name: str(d.patient?.full_name), dob: str(d.patient?.date_of_birth), gender: str(d.patient?.gender) },
    encounter: { id: d.encounter?.id || null, regNo: str(d.encounter?.reg_no), status: str(d.encounter?.status), type: str(d.encounter?.encounter_type),
      department: str(d.encounter?.department) },
    allergies: asList(d.allergies).map((a) => [a?.substance, a?.reaction, a?.severity].map(str).filter(Boolean).join(' · ')),
    items: asList(d.items).map((i) => ({
      id: i?.id, lineNo: i?.line_no, name: str(i?.medicine_name), productId: i?.product_id || null,
      fields: { strength: str(i?.strength), dosage_form: str(i?.dosage_form), dose: str(i?.dose), route: str(i?.route), frequency: str(i?.frequency),
        duration: str(i?.duration) },
      detail: [i?.strength, i?.dosage_form].map(str).filter(Boolean).join(' '),
      sig: [i?.dose, i?.route, i?.frequency, i?.duration && `for ${str(i.duration)}`].map(str).filter(Boolean).join(' · '),
      instructions: str(i?.instructions), quantity: i?.quantity ?? null, dispensed: Number(i?.dispensed) || 0,
      outstanding: i?.outstanding ?? null, unavailable: i?.unavailable === true,
      open: i?.outstanding == null || Number(i?.outstanding) > 0,
      product: i?.product ? { id: i.product.id, name: str(i.product.name), stock: Number(i.product.stock) || 0, tracked: i.product.tracking_mode && i.product.tracking_mode !== 'none',
        batches: asList(i.product.batches).map((b) => ({ id: b?.id, label: `${str(b?.batch_number) || 'Batch'} · ${b?.quantity} left${b?.expiry_date ? ` · exp ${b.expiry_date}` : ''}`, quantity: Number(b?.quantity) || 0 })) } : null,
    })),
    reviews: asList(d.reviews).map((v) => ({ id: v?.id, action: str(v?.action).replace(/_/g, ' '), note: str(v?.note),
      by: [v?.by_name, v?.by_role].map(str).filter(Boolean).join(', '), at: when(v?.created_at) })),
    dispensing: asList(d.dispensing).map((e) => ({ id: e?.id, kind: str(e?.kind), medicine: str(e?.medicine_name), quantity: e?.quantity ?? null,
      reason: str(e?.reason), note: str(e?.note), by: [e?.dispensed_by_name, e?.dispensed_role].map(str).filter(Boolean).join(', '), at: when(e?.created_at),
      stock: e?.movement ? `stock ${e.movement.qty_before} → ${e.movement.qty_after}` : (e?.kind === 'dispensed' ? 'not taken from stock' : '') })),
  }
}

/**
 * The dispensing lines to send from the pharmacist's form ({ [itemId]: { quantity, unavailable, reason, productId,
 * batchId, note } }), only for items they filled in; '' or the reason it cannot be sent (mirrors
 * dispense_prescription_items).
 */
export function dispenseLines(detail, form = {}) {
  const lines = []
  for (const item of detail.items) {
    const f = form[item.id]
    if (!f || !item.open) continue
    if (f.unavailable) {
      if (!str(f.reason)) return { problem: `Enter why ${item.name} cannot be supplied.`, lines: [] }
      lines.push({ item_id: item.id, unavailable: true, reason: str(f.reason) })
      continue
    }
    if (!str(f.quantity)) continue
    if (!/^[0-9]{1,6}$/.test(str(f.quantity)) || +f.quantity < 1) return { problem: `Enter how many of ${item.name} to dispense, as a whole number.`, lines: [] }
    if (item.outstanding != null && +f.quantity > item.outstanding) return { problem: `Only ${item.outstanding} of ${item.name} is still to be dispensed.`, lines: [] }
    if (item.product?.tracked && !f.batchId) return { problem: `Choose the batch of ${item.product.name} to dispense from.`, lines: [] }
    const line = { item_id: item.id, quantity: Number(f.quantity) }
    if (f.batchId) line.batch_id = f.batchId
    if (str(f.note)) line.note = str(f.note)
    lines.push(line)
  }
  if (!lines.length) return { problem: 'Enter a quantity to dispense, or record a medicine as unavailable.', lines: [] }
  return { problem: '', lines }
}

/** hospital_patient_medications for display: one row per prescribed medicine. */
export function medicationRows(raw) {
  return asList(raw).map((m) => ({
    id: m?.item_id, prescriptionId: m?.prescription_id, regNo: str(m?.reg_no), at: when(m?.signed_at), prescriber: str(m?.prescriber),
    name: str(m?.medicine_name), detail: [m?.strength, m?.dosage_form].map(str).filter(Boolean).join(' '),
    sig: [m?.dose, m?.route, m?.frequency, m?.duration && `for ${str(m.duration)}`].map(str).filter(Boolean).join(' · '),
    quantity: m?.quantity ?? null, dispensed: Number(m?.dispensed) || 0, unavailable: m?.unavailable === true, outstanding: m?.outstanding ?? null,
    status: rxStatusLabel(m?.prescription_status), ward: m?.setting === 'ward', lastDispensedAt: when(m?.last_dispensed_at),
  }))
}
