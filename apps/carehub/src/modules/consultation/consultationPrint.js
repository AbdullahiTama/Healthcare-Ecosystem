// Branded PDF exports for consultation forms (skincare + pharmacy) — the same
// window.open + document.write + window.print pattern as Demand.jsx's
// printRequisition, upgraded with the business logo + name header and HTML
// escaping (the requisition printer does not escape; user-entered text must
// never be injected raw).

import { esc } from '../../lib/escape.js'
import { renderDocumentHtml } from '../../lib/documents/html.js'
import { pharmacyConsultationDocument, parseConsultationData, recommendedProducts } from './consultationDocument.js'
export { esc }

// Printed value coercion for the consultation sheet. An absent value renders
// as EMPTY so the row can be dropped entirely rather than printing a blank or
// a placeholder glyph next to a real clinical label.
export const EMPTY = ' '

export const t = (v) => {
  if (Array.isArray(v)) return v.filter(Boolean).map(esc).join(', ')
  if (v === undefined || v === null) return EMPTY
  return v ? esc(v) : EMPTY
}

export const row = (label, value, valTag = '') => {
  const v = t(value)
  if (v === EMPTY) return ''
  return '<tr><td class="k">' + esc(label) + '</td><td ' + valTag + '>' + v + '</td></tr>'
}

export const section = (title, pairs) => {
  const body = pairs.map(([l, v, tag]) => row(l, v, tag)).join('')
  if (!body) return ''
  return '<div class="sec"><h3>' + esc(title) + '</h3><table>' + body + '</table></div>'
}

// Signatures are stored in the record's data, which its author can write. Only a drawn image (a PNG or JPEG data URL)
// is ever placed in the page; anything else is left out rather than injected into the print window.
export const isImageDataUrl = (v) => typeof v === 'string' && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(v)

export const sig = (dataUrl, name, date) => {
  if (!isImageDataUrl(dataUrl)) return ''
  return '<div class="sig"><img src="' + dataUrl + '" alt="signature" />' +
    '<div>' + esc(name || '') + (date ? '<br>' + esc(date) : '') + '</div></div>'
}

// Business logo + name/address/phone header row, shared by both templates.
export const brandHeader = (brand) => {
  const logo = brand?.logo_url
    ? '<img src="' + esc(brand.logo_url) + '" alt="' + esc(brand.name || '') + '" style="height:44px;max-width:180px;object-fit:contain" onerror="this.style.display=\'none\'" />'
    : ''
  return '<div class="head">' + logo +
    '<div class="txt"><h1>' + esc(brand?.name || '') + '</h1>' +
    '<p>' + [brand?.address, brand?.city + (brand?.state ? ', ' + brand?.state : ''), brand?.phone].filter(Boolean).map(esc).join(' · ') + '</p></div>' +
    '</div>'
}

export const openPrintWindow = (html) => {
  const w = window.open('', '_blank', 'width=760,height=600')
  w.document.write(html)
  w.document.close()
  setTimeout(() => { w.focus(); w.print() }, 500)
}

const STYLE =
  'body{font-family:Arial,Helvetica,sans-serif;padding:32px;color:#0f172a;max-width:760px;margin:0 auto}' +
  '.head{display:flex;align-items:center;gap:14px;border-bottom:2px solid #0f766e;padding-bottom:14px}' +
  '.head .txt h1{font-size:20px;margin:0}' +
  '.head .txt p{margin:2px 0 0;font-size:12px;color:#555}' +
  'h2{font-size:15px;margin:18px 0 4px;color:#0f766e;text-transform:uppercase;letter-spacing:0.4px}' +
  '.meta{font-size:13px;color:#555;margin:14px 0}' +
  '.sec{margin-top:14px;page-break-inside:avoid}' +
  '.sec h3{font-size:11px;text-transform:uppercase;letter-spacing:0.5px;color:#64748b;background:#f1f5f9;padding:7px 10px;margin:0;border-radius:6px}' +
  'table{width:100%;border-collapse:collapse;font-size:13px}' +
  'td{padding:6px 10px;border-bottom:1px solid #e2e8f0;vertical-align:top}' +
  'td.k{width:42%;color:#64748b;font-weight:700}' +
  '.prods{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}' +
  '.prod{background:#f1f5f9;border-radius:8px;padding:6px 10px;font-size:12px}' +
  '.none{margin:8px 0 0;font-size:12px;color:#94a3b8;font-style:italic}' +
  '.sig{margin-top:18px}' +
  '.sig img{height:60px;border-bottom:1px solid #94a3b8;display:block}' +
  '.sig div{font-size:11px;color:#64748b;margin-top:4px}' +
  '.sigs{display:flex;gap:48px;margin-top:24px;flex-wrap:wrap}' +
  '.sigs .col{flex:1;min-width:220px}' +
  '.foot{margin-top:28px;font-size:11px;color:#94a3b8;border-top:1px solid #e2e8f0;padding-top:10px}' +
  '@media print{body{padding:16px}}'

// ── SKINCARE & AESTHETIC ─────────────────────────────────────────────────────

export function printConsultation(c, brand) {
  const d = parseConsultationData(c)
  const g = (k) => d[k] || {}
  const ci = g('client_info'), ec = g('emergency_contact'), sc = g('skin_concerns'),
    sh = g('skin_history'), rt = g('routine'), mh = g('medical_history'),
    al = g('allergies'), ls = g('lifestyle'), fe = g('female'),
    co = g('consent'), as = g('assessment')

  const prods = recommendedProducts(c)

  const html =
    '<html><head><title>Consultation record for ' + esc(c.client_name || '') + '</title>' +
    '<style>' + STYLE + '</style></head><body>' +
    brandHeader(brand) +
    '<h2>Skin &amp; Aesthetic Consultation Form</h2>' +
    '<div class="meta">Client: <strong>' + esc(c.client_name || '') + '</strong> · Date: ' + esc(c.consultation_date || 'Not recorded') + ' · Therapist: ' + esc(c.provider_name || 'Not recorded') + '</div>' +

    section('Client Information', [
      ['Full Name', ci.full_name], ['Date of Birth', ci.dob], ['Age', ci.age],
      ['Phone', ci.phone], ['Email', ci.email], ['Address', ci.address],
      ['Occupation', ci.occupation], ['Date', ci.date],
    ]) +
    section('Emergency Contact', [
      ['Name', ec.name], ['Relationship', ec.relationship], ['Phone', ec.phone],
    ]) +
    section('Skin Concerns', [
      ['Concerns', sc.selected], ['Other', sc.other],
    ]) +
    section('Skin History', [
      ['Skin Type', sh.skin_type], ['Current Symptoms', sh.symptoms],
      ['Had a Facial Before?', sh.had_facial ? (sh.had_facial === 'yes' ? 'Yes' + (sh.facial_date ? ' (' + t(sh.facial_date) + ')' : '') : 'No') : ''],
      ['Past Treatments', sh.past_treatments], ['Other Treatments', sh.other_treatment],
    ]) +
    section('Current Skincare Routine', [
      ['Cleanser', rt.cleanser], ['Toner', rt.toner], ['Serum', rt.serum],
      ['Moisturizer', rt.moisturizer], ['Sunscreen', rt.sunscreen],
      ['Exfoliant', rt.exfoliant], ['Other Products', rt.other],
    ]) +
    section('Medical History', [
      ['Conditions', mh.selected], ['Other', mh.other],
    ]) +
    section('Allergies', [
      ['Allergies', al.selected], ['Specify', al.specify],
    ]) +
    section('Lifestyle', [
      ['Water Intake', ls.water], ['Sleep', ls.sleep], ['Stress Level', ls.stress],
      ['Smoker', ls.smoker === 'yes' ? 'Yes' : ls.smoker === 'no' ? 'No' : ''],
      ['Sunscreen Use', ls.sunscreen_frequency],
    ]) +
    section('For Female Clients', [
      ['Pregnant / Breastfeeding', fe.pregnant === 'yes' ? 'Yes' : fe.pregnant === 'no' ? 'No' : ''],
      ['On Hormonal Contraceptives', fe.contraceptives === 'yes' ? 'Yes' : fe.contraceptives === 'no' ? 'No' : ''],
    ]) +
    section('Therapist Assessment', [
      ['Skin Type', as.skin_type], ['Skin Condition', as.skin_condition],
      ['Fitzpatrick Skin Type', as.fitzpatrick], ['Treatment Recommended', as.treatment_recommended],
      ['Homecare Plan', as.homecare_plan],
      ['Facial / Other Care Recommendations', as.facial_care_recommendations],
      ['Instructions', as.instructions],
    ]) +

    '<div class="sec"><h3>Products Recommended</h3>' +
    (prods.length
      ? '<div class="prods">' + prods.map(p => '<span class="prod">' + t(p.name) + '</span>').join('') + '</div>'
      : '<p class="none">None recorded</p>') +
    '</div>' +

    '<div class="sec"><h3>Consent</h3><table>' +
    row('I consent to the consultation and treatment plan and confirm the information above is accurate.', co.agreed ? 'Yes' : '', '') +
    '</table></div>' +
    '<div class="sigs">' +
    '<div class="col"><div class="sec" style="margin-top:0"><h3>Client Signature</h3></div>' + sig(co.signature, ci.full_name, co.date) + '</div>' +
    '<div class="col"><div class="sec" style="margin-top:0"><h3>Therapist Signature</h3></div>' + sig(as.therapist_signature, as.therapist_name, c.consultation_date) + '</div>' +
    '</div>' +

    '<div class="foot">Generated by CareHub · ' + new Date().toLocaleDateString('en-NG', { dateStyle: 'medium' }) + '</div>' +
    '<script>window.onload = function(){ window.print() }</script>' +
    '</body></html>'

  openPrintWindow(html)
}

// ── PHARMACY (community pharmacy) ────────────────────────────────────────────

// The legacy print of the Consultations module: the same record as the Clinical Care preview
// (consultationDocument.js), printed straight away. Clinical Care shows the record first and offers Print, Save PDF
// and Share (components/documents/DocumentPreview.jsx); the other print templates move there in Part D.
// `options.amendments`: the record's addenda and corrections; `options.patientNo`: the patient's Patient ID.
export function printPharmacyConsultation(c, brand, { amendments = [], patientNo = '' } = {}) {
  openPrintWindow(renderDocumentHtml(pharmacyConsultationDocument(c, brand, { amendments, patientNo })))
}
