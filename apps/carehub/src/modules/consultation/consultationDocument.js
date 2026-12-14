// ── A pharmacy consultation as a document ─────────────────────────────────────
// The one list of what a pharmacy consultation record shows, as document blocks (lib/documents/model.js). Drawn by
// the consultation's own preview (Print, Save PDF, Share), by the patient's clinical report, and by the legacy print
// (consultationPrint.printPharmacyConsultation), so a consultation reads the same wherever it is printed.
import { CONSULTATION_TYPE_LABEL, bmi } from '../clinical-care/services/consultationForm.js'
import { consultationVitalsText } from '../clinical-care/services/vitals.js'
import { brandHeader, documentDate, pdfFileName } from '../../lib/documents/model.js'

const yesNo = (v) => (v === 'yes' ? 'Yes' : v === 'no' ? 'No' : '')
const money = (n) => 'NGN ' + Number(n || 0).toLocaleString('en-NG')

export const parseConsultationData = (c) => {
  try { return typeof c?.data === 'string' ? JSON.parse(c.data) : (c?.data || {}) } catch (e) { return {} }
}

export const recommendedProducts = (c) => {
  if (Array.isArray(c?.recommended_products)) return c.recommended_products
  try { return JSON.parse(c?.recommended_products || '[]') } catch (e) { return [] }
}

// Addenda and corrections made after signing, each with who made it and when (the record above stays as signed).
export function amendmentBlocks(amendments = []) {
  if (!amendments.length) return []
  return [{
    type: 'fields',
    title: 'Addenda and corrections after signing',
    rows: amendments.map((a) => [
      [a.kind === 'correction' ? 'Correction' : 'Addendum', a.author_name, documentDate(a.created_at)].filter(Boolean).join(' · '),
      a.body + (a.kind === 'correction' && a.reason ? ' (Reason: ' + a.reason + ')' : ''),
    ]),
  }]
}

// The record's blocks, in the order of the form. `amendments` follow the signature.
export function pharmacyConsultationBlocks(c, { amendments = [] } = {}) {
  const d = parseConsultationData(c)
  const g = (k) => d[k] || {}
  const ci = g('client_info'), ty = g('type_of_consultation'), pc = g('presenting_complaint'),
    mr = g('med_review'), cr = g('chronic_review'), mh = g('medical_history'), al = g('allergies'),
    fe = g('female'), vt = g('vitals'), as = g('assessment'),
    co = g('consent'), ph = g('pharmacist'), ch = g('charge')
  const prods = recommendedProducts(c)
  const medRows = Array.isArray(mr.rows) ? mr.rows.filter((r) => r && (r.drug || r.dose || r.frequency)) : []
  const body = bmi(ci.weight, ci.height)
  const vitals = consultationVitalsText(vt)
  const signedBy = c.signed_by_name || c.provider_name || ''

  return [
    { type: 'fields', title: 'Patient information', rows: [
      ['Full name', ci.full_name], ['Date of birth', ci.dob], ['Age', ci.age], ['Sex', ci.gender],
      ['Phone', ci.phone], ['Email', ci.email], ['Address', ci.address], ['Occupation', ci.occupation],
      ['Weight (kg)', ci.weight], ['Height (cm)', ci.height], ['BMI', body ? body.value + ' (' + body.band + ')' : ''],
      ['Blood group', ci.blood_group],
    ] },
    { type: 'fields', title: 'Type of consultation', rows: [
      ['Type', (ty.selected || []).map((k) => CONSULTATION_TYPE_LABEL[k] || k)], ['Service provided', ty.other_text],
    ] },
    { type: 'fields', title: 'Presenting complaint', rows: [
      ['Symptom(s) described', pc.symptom], ['Duration', pc.duration], ['Severity', pc.severity],
      ['Associated symptoms', pc.associated], ['Self-treatment already tried', pc.self_treatment], ['Red-flag check', pc.red_flags],
    ] },
    { type: 'table', title: 'Current medications', head: ['Drug', 'Dose', 'Frequency', 'Prescriber', 'Indication', 'Start', 'Adherence'],
      rows: medRows.map((r) => [r.drug, r.dose, r.frequency, r.prescriber, r.indication, r.start_date, r.adherence]) },
    { type: 'fields', title: 'Medication review notes', rows: [
      ['Medication-related problems', mr.issues], ['Drug interaction / duplication check', mr.interactions],
    ] },
    { type: 'fields', title: 'Chronic disease review', rows: [
      ['Conditions reviewed', cr.conditions], ['Control', cr.control], ['Monitoring results', cr.readings],
      ['Adherence', cr.adherence], ['Lifestyle advice', cr.lifestyle], ['Care plan', cr.plan],
    ] },
    { type: 'fields', title: 'Medical and surgical history', rows: [
      ['Conditions', mh.selected], ['Other', mh.other], ['Surgical history', mh.surgical],
    ] },
    { type: 'fields', title: 'Allergies', rows: [
      ['No known allergies', al.none_on_file ? 'Yes' : ''], ['Drug allergies', al.drug_allergies],
      ['Food allergies', al.food_allergies], ['Other allergies', al.other_allergies],
    ] },
    { type: 'fields', title: 'Pregnancy and breastfeeding', rows: [
      [fe.breastfeeding === undefined ? 'Pregnant / breastfeeding' : 'Pregnant', yesNo(fe.pregnant)], ['Breastfeeding', yesNo(fe.breastfeeding)],
    ] },
    { type: 'fields', title: 'Vital signs', rows: [
      ['Blood pressure', vitals.bp], ['Blood glucose', vitals.glucose], ['Temperature', vt.temp], ['Pulse', vt.pulse],
      ['Respiratory rate', vt.resp_rate], ['Oxygen saturation', vt.spo2 ? vt.spo2 + (String(vt.spo2).includes('%') ? '' : '%') : ''],
    ] },
    { type: 'fields', title: 'Assessment and plan', rows: [
      ['Assessment / problem identified', as.problem], ['Recommendation type', as.recommendation_type],
      ['Treatment provided', as.treatment_provided], ['Counselling points given', as.counseling],
      ['Referral', as.referral_yesno === 'yes' ? ['Yes', as.referral_to && 'to ' + as.referral_to, as.referral_reason].filter(Boolean).join(': ') : yesNo(as.referral_yesno)],
      ['Follow-up', as.followup_yesno === 'yes' ? ['Yes', as.followup_date, as.followup_plan].filter(Boolean).join(': ') : yesNo(as.followup_yesno)],
    ] },
    prods.length
      ? { type: 'table', title: 'Products recommended / dispensed', head: ['Product', 'Qty', 'Source'],
          rows: prods.map((p) => [p.name, p.qty, p.source === 'dispensed' ? 'Dispensed' : 'Recommended']) }
      : { type: 'text', text: 'Products recommended / dispensed: none recorded.', tone: 'muted' },
    ch.enabled ? { type: 'fields', title: 'Charges', rows: [
      ['Consultation fee', ch.fee_product_name ? ch.fee_product_name + ' · ' + money(ch.fee_amount) : ''],
      ['Sale total', ch.sale_total ? money(ch.sale_total) : ''],
    ] } : null,
    { type: 'fields', title: 'Consent', rows: [
      ['The patient consented to this consultation and counselling and confirmed the information above is accurate.', co.agreed ? 'Yes' : ''],
      ['Pharmacist licence (PCN)', ph.license],
    ] },
    { type: 'signatures', items: [
      { label: 'Patient', image: co.signature, name: ci.full_name || c.client_name, date: co.date },
      { label: 'Pharmacist', image: ph.signature, name: ph.name, date: c.consultation_date },
    ] },
    signedBy ? { type: 'text', text: 'Completed and signed by ' + signedBy + (c.signed_at ? ' on ' + documentDate(c.signed_at) : '') + '.' } : null,
    ...amendmentBlocks(amendments),
  ].filter(Boolean)
}

// One consultation as its own document.
export function pharmacyConsultationDocument(c, brand, { amendments = [], patientNo = '', generatedAt = new Date().toISOString() } = {}) {
  return {
    title: 'Pharmacy Consultation Record',
    fileName: pdfFileName('consultation', patientNo || c.client_name, c.consultation_date),
    brand: brandHeader(brand),
    subject: [['Patient', c.client_name], ['Patient ID', patientNo], ['Date', c.consultation_date || 'Not recorded'], ['Pharmacist', c.provider_name || 'Not recorded']],
    generatedAt,
    blocks: pharmacyConsultationBlocks(c, { amendments }),
  }
}
