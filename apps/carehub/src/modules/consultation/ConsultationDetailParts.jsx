import { Children } from 'react'
import { theme } from '../../styles/theme'
import { Pill } from '../../components/ui'
import { CONSULTATION_TYPE_LABEL, bmi } from '../clinical-care/services/consultationForm'
import { consultationVitalsText } from '../clinical-care/services/vitals'

// Read-only views of a stored consultation, shared by the Consultations page (skincare and other verticals) and
// Clinical Care (pharmacy). Every field is optional: a section with nothing filled in is not drawn, so consultations
// saved before a field existed read cleanly.

const { tealDeep, navy, gray500, gray400, bg } = theme

export const parseConsultationData = (r) => {
  try { return typeof r?.data === 'string' ? JSON.parse(r.data) : (r?.data || {}) } catch (e) { return {} }
}

const yesNo = (v) => (v === 'yes' ? 'Yes' : v === 'no' ? 'No' : '')

export function DRow({ label, value }) {
  if (value === '' || value === null || value === undefined) return null
  const v = Array.isArray(value) ? value.filter(Boolean).join(', ') : String(value)
  if (!v) return null
  return (
    <div style={{ display: 'flex', gap: 12, padding: '7px 0', borderBottom: `1px solid ${theme.gray100}`, fontSize: 13, flexWrap: 'wrap' }}>
      <span style={{ width: 170, flexShrink: 0, color: gray500, fontWeight: 700 }}>{label}</span>
      <span style={{ color: navy, flex: 1, minWidth: 160, whiteSpace: 'pre-wrap' }}>{v}</span>
    </div>
  )
}

export function DSec({ title, children }) {
  const kids = Children.toArray(children).filter(Boolean)
  if (!kids.length) return null
  return (
    <section style={{ marginBottom: 16 }} aria-label={title}>
      <h3 style={{ fontSize: 11, fontWeight: 800, color: tealDeep, textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 4px' }}>{title}</h3>
      {kids}
    </section>
  )
}

export function ProductSection({ recProducts }) {
  if (!recProducts?.length) return null
  return (
    <DSec title='Products'>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '6px 0' }}>
        {recProducts.map((p, i) => (
          <Pill key={p.id || i} label={p.name + (p.qty > 1 ? ' ×' + p.qty : '') + (p.source === 'dispensed' ? ' (dispensed)' : '')} type={p.source === 'dispensed' ? 'blue' : 'purple'} />
        ))}
      </div>
    </DSec>
  )
}

function Signature({ src, alt }) {
  return src ? <img src={src} alt={alt} style={{ height: 64, maxWidth: '100%', borderBottom: `1px solid ${gray400}`, marginTop: 8 }} /> : null
}

export function SkincareDetail({ d, recProducts }) {
  const g = (k) => d[k] || {}
  const ci = g('client_info'), ec = g('emergency_contact'), sc = g('skin_concerns'),
    sh = g('skin_history'), rt = g('routine'), mh = g('medical_history'),
    al = g('allergies'), ls = g('lifestyle'), fe = g('female'),
    co = g('consent'), as = g('assessment')
  return (
    <>
      <DSec title='Client Information'>
        <DRow label='Full Name' value={ci.full_name} />
        <DRow label='Date of Birth' value={ci.dob} />
        <DRow label='Age' value={ci.age} />
        <DRow label='Phone' value={ci.phone} />
        <DRow label='Email' value={ci.email} />
        <DRow label='Address' value={ci.address} />
        <DRow label='Occupation' value={ci.occupation} />
      </DSec>
      <DSec title='Emergency Contact'>
        <DRow label='Name' value={ec.name} />
        <DRow label='Relationship' value={ec.relationship} />
        <DRow label='Phone' value={ec.phone} />
      </DSec>
      <DSec title='Skin Concerns'>
        <DRow label='Concerns' value={sc.selected} />
        <DRow label='Other' value={sc.other} />
      </DSec>
      <DSec title='Skin History'>
        <DRow label='Skin Type' value={sh.skin_type} />
        <DRow label='Current Symptoms' value={sh.symptoms} />
        <DRow label='Had a Facial Before?' value={sh.had_facial ? (sh.had_facial === 'yes' ? 'Yes' + (sh.facial_date ? ' (' + sh.facial_date + ')' : '') : 'No') : ''} />
        <DRow label='Past Treatments' value={sh.past_treatments} />
        <DRow label='Other' value={sh.other_treatment} />
      </DSec>
      <DSec title='Current Skincare Routine'>
        <DRow label='Cleanser' value={rt.cleanser} />
        <DRow label='Toner' value={rt.toner} />
        <DRow label='Serum' value={rt.serum} />
        <DRow label='Moisturizer' value={rt.moisturizer} />
        <DRow label='Sunscreen' value={rt.sunscreen} />
        <DRow label='Exfoliant' value={rt.exfoliant} />
        <DRow label='Other' value={rt.other} />
      </DSec>
      <DSec title='Medical History'>
        <DRow label='Conditions' value={mh.selected} />
        <DRow label='Other' value={mh.other} />
      </DSec>
      <DSec title='Allergies'>
        <DRow label='Allergies' value={al.selected} />
        <DRow label='Specify' value={al.specify} />
      </DSec>
      <DSec title='Lifestyle'>
        <DRow label='Water Intake' value={ls.water} />
        <DRow label='Sleep' value={ls.sleep} />
        <DRow label='Stress Level' value={ls.stress} />
        <DRow label='Smoker' value={yesNo(ls.smoker)} />
        <DRow label='Sunscreen Use' value={ls.sunscreen_frequency} />
      </DSec>
      <DSec title='For Female Clients'>
        <DRow label='Pregnant / Breastfeeding' value={yesNo(fe.pregnant)} />
        <DRow label='Hormonal Contraceptives' value={yesNo(fe.contraceptives)} />
      </DSec>
      <DSec title='Therapist Assessment'>
        <DRow label='Skin Type' value={as.skin_type} />
        <DRow label='Skin Condition' value={as.skin_condition} />
        <DRow label='Fitzpatrick' value={as.fitzpatrick} />
        <DRow label='Treatment Recommended' value={as.treatment_recommended} />
        <DRow label='Homecare Plan' value={as.homecare_plan} />
        <DRow label='Facial / Other Care Recommendations' value={as.facial_care_recommendations} />
        <DRow label='Instructions' value={as.instructions} />
      </DSec>
      <ProductSection recProducts={recProducts} />
      <DSec title='Consent'>
        <DRow label='Consent Given' value={co.agreed ? 'Yes' : ''} />
        <DRow label='Date' value={co.date} />
        <Signature src={co.signature} alt='Client signature' />
      </DSec>
      {as.therapist_signature && (
        <DSec title='Therapist Signature'>
          <Signature src={as.therapist_signature} alt='Therapist signature' />
        </DSec>
      )}
    </>
  )
}

export function PharmacyDetail({ d, recProducts }) {
  const g = (k) => d[k] || {}
  const ci = g('client_info'), ty = g('type_of_consultation'), pc = g('presenting_complaint'),
    mr = g('med_review'), cr = g('chronic_review'), mh = g('medical_history'), al = g('allergies'),
    fe = g('female'), vt = g('vitals'), as = g('assessment'),
    co = g('consent'), ph = g('pharmacist'), ch = g('charge')
  const medRows = Array.isArray(mr.rows) ? mr.rows.filter((r) => r && (r.drug || r.dose || r.frequency)) : []
  const types = ty.selected || []
  const bodyMass = bmi(ci.weight, ci.height)
  // Before 2026-12 one question covered both ("Pregnant / breastfeeding?"); newer consultations ask each.
  const pregnancyLabel = fe.breastfeeding === undefined ? 'Pregnant / breastfeeding' : 'Pregnant'
  return (
    <>
      <DSec title='Patient Information'>
        <DRow label='Full Name' value={ci.full_name} />
        <DRow label='Date of Birth' value={ci.dob} />
        <DRow label='Age' value={ci.age} />
        <DRow label='Sex' value={ci.gender} />
        <DRow label='Phone' value={ci.phone} />
        <DRow label='Email' value={ci.email} />
        <DRow label='Address' value={ci.address} />
        <DRow label='Occupation' value={ci.occupation} />
        <DRow label='Weight (kg)' value={ci.weight} />
        <DRow label='Height (cm)' value={ci.height} />
        <DRow label='BMI' value={bodyMass ? `${bodyMass.value} (${bodyMass.band})` : ''} />
        <DRow label='Blood Group' value={ci.blood_group} />
      </DSec>

      <DSec title='Type of Consultation'>
        {types.length > 0 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '6px 0' }}>
            {types.map((k) => <Pill key={k} label={CONSULTATION_TYPE_LABEL[k] || k} type='teal' />)}
          </div>
        )}
        <DRow label='Service provided' value={ty.other_text} />
      </DSec>

      <DSec title='Presenting Complaint'>
        <DRow label='Symptoms' value={pc.symptom} />
        <DRow label='Duration' value={pc.duration} />
        <DRow label='Severity' value={pc.severity} />
        <DRow label='Associated symptoms' value={pc.associated} />
        <DRow label='Self-treatment tried' value={pc.self_treatment} />
        <DRow label='Red flags' value={pc.red_flags} />
      </DSec>

      <DSec title='Current Medications'>
        {medRows.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 0' }}>
            {medRows.map((r, i) => (
              <div key={r.id || i} style={{ padding: 12, borderRadius: 10, border: `1px solid ${theme.gray100}`, background: bg, fontSize: 12.5 }}>
                <div style={{ fontWeight: 800, color: navy }}>{r.drug || 'Not named'}{r.dose ? ' · ' + r.dose : ''}{r.frequency ? ' · ' + r.frequency : ''}</div>
                <div style={{ color: gray500, marginTop: 3 }}>
                  {[r.prescriber && 'Prescriber: ' + r.prescriber, r.indication, r.start_date && 'since ' + r.start_date, r.adherence && 'Adherence: ' + r.adherence].filter(Boolean).join(' · ')}
                </div>
              </div>
            ))}
          </div>
        )}
        <DRow label='Medication-related problems' value={mr.issues} />
        <DRow label='Interactions / duplications' value={mr.interactions} />
      </DSec>

      <DSec title='Chronic Disease Review'>
        <DRow label='Conditions reviewed' value={cr.conditions} />
        <DRow label='Control' value={cr.control} />
        <DRow label='Monitoring results' value={cr.readings} />
        <DRow label='Adherence' value={cr.adherence} />
        <DRow label='Lifestyle advice' value={cr.lifestyle} />
        <DRow label='Care plan' value={cr.plan} />
      </DSec>

      <DSec title='Medical and Surgical History'>
        <DRow label='Conditions' value={mh.selected} />
        <DRow label='Other' value={mh.other} />
        <DRow label='Surgical history' value={mh.surgical} />
      </DSec>

      <DSec title='Allergies'>
        <DRow label='No known allergies' value={al.none_on_file ? 'Yes' : ''} />
        <DRow label='Drug allergies' value={al.drug_allergies} />
        <DRow label='Food allergies' value={al.food_allergies} />
        <DRow label='Other allergies' value={al.other_allergies} />
      </DSec>

      <DSec title='Pregnancy and Breastfeeding'>
        <DRow label={pregnancyLabel} value={yesNo(fe.pregnant)} />
        <DRow label='Breastfeeding' value={yesNo(fe.breastfeeding)} />
      </DSec>

      <DSec title='Vital Signs'>
        <DRow label='Blood Pressure' value={consultationVitalsText(vt).bp} />
        <DRow label='Blood Glucose' value={consultationVitalsText(vt).glucose} />
        <DRow label='Temperature' value={vt.temp} />
        <DRow label='Pulse' value={vt.pulse} />
        <DRow label='Respiratory Rate' value={vt.resp_rate} />
        <DRow label='Oxygen Saturation' value={vt.spo2 ? vt.spo2 + (String(vt.spo2).includes('%') ? '' : '%') : ''} />
      </DSec>

      <DSec title='Assessment and Plan'>
        <DRow label='Assessment' value={as.problem} />
        <DRow label='Recommendation' value={as.recommendation_type} />
        <DRow label='Treatment provided' value={as.treatment_provided} />
        <DRow label='Counselling' value={as.counseling} />
        <DRow label='Referral' value={as.referral_yesno === 'yes' ? ['Yes', as.referral_to && 'to ' + as.referral_to, as.referral_reason].filter(Boolean).join(': ') : yesNo(as.referral_yesno)} />
        <DRow label='Follow-up' value={as.followup_yesno === 'yes' ? ['Yes', as.followup_date, as.followup_plan].filter(Boolean).join(': ') : yesNo(as.followup_yesno)} />
      </DSec>

      <ProductSection recProducts={recProducts} />

      {ch.enabled && (
        <DSec title='Charges'>
          <DRow label='Consultation fee' value={ch.fee_product_name ? ch.fee_product_name + ' · ₦' + Number(ch.fee_amount || 0).toLocaleString() : ''} />
          <DRow label='Sale total' value={ch.sale_total ? '₦' + Number(ch.sale_total).toLocaleString() : ''} />
          <DRow label='Linked sale' value={ch.sale_id ? 'Recorded' : ''} />
        </DSec>
      )}

      <DSec title='Consent'>
        <DRow label='Consent given' value={co.agreed ? 'Yes' : ''} />
        <DRow label='Date' value={co.date} />
        <Signature src={co.signature} alt='Patient signature' />
      </DSec>

      <DSec title='Pharmacist'>
        <DRow label='Name' value={ph.name} />
        <DRow label='PCN licence' value={ph.license} />
        <Signature src={ph.signature} alt='Pharmacist signature' />
      </DSec>
    </>
  )
}
