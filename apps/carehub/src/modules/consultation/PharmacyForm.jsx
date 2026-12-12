import { theme } from '../../styles/theme'
import { Inp, Sel, Textarea, Toggle, TealBtn } from '../../components/ui'
import SignaturePad from './SignaturePad'
import { Chips, Pills, YesNo, SectionCard, ProductSearchPicker } from './formParts'
import VitalsEntry from '../clinical-care/components/VitalsEntry'
import { CONSULTATION_ENTRY_MEASURES, consultationVitalsErrors } from '../clinical-care/services/vitals'
import {
  CONSULTATION_TYPES, CONSULTATION_TYPE_LABEL, SEVERITY_OPTIONS, RED_FLAG_OPTIONS, ADHERENCE_OPTIONS, ISSUE_OPTIONS,
  MEDICAL_OPTIONS, CHRONIC_CONDITIONS, CONTROL_OPTIONS, RECOMMENDATION_TYPES, BLOOD_GROUPS,
  emptyMedicationRow, visibleSections, asksPregnancy, bmi, splitProducts, chargeLines, linesTotal,
} from '../clinical-care/services/consultationForm'

const { navy, gray600, gray500, gray400, border, bg, danger } = theme

const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }
const fieldLabel = { fontSize: 12, fontWeight: 700, color: gray600, marginBottom: 6 }
const required = <span aria-hidden="true" style={{ color: danger }}> *</span>

// The pharmacy consultation form: a controlled form over the stored shape (services/consultationForm.js).
// `content` = { consultation_date, data }; `onChange(updater)` receives a function of the current content. The
// Clinical Care editor owns the state, the patient and the saving; this component only draws the sections the
// selected consultation types call for.
export default function PharmacyForm({ brand, products = [], content, onChange, client, profile }) {
  const d = content.data
  const set = (section, key, value) => onChange((c) => ({ ...c, data: { ...c.data, [section]: { ...c.data[section], [key]: value } } }))
  const toggle = (section, key, option) => onChange((c) => {
    const cur = c.data[section][key] || []
    return { ...c, data: { ...c.data, [section]: { ...c.data[section], [key]: cur.includes(option) ? cur.filter((x) => x !== option) : [...cur, option] } } }
  })
  const setRows = (fn) => onChange((c) => ({ ...c, data: { ...c.data, med_review: { ...c.data.med_review, rows: fn(c.data.med_review.rows || []) } } }))
  const setProducts = (fn) => onChange((c) => ({ ...c, data: { ...c.data, assessment: { ...c.data.assessment, products: fn(c.data.assessment.products || []) } } }))

  const types = d.type_of_consultation.selected || []
  const show = visibleSections(types)
  const { services, stock } = splitProducts(products)
  const lines = chargeLines(content, services)
  const bodyMass = bmi(d.client_info.weight, d.client_info.height)
  const fromProfile = !!profile && (profile.drug_allergies || profile.food_allergies || profile.other_allergies || profile.no_known_allergies)
  // Once the dispense sale is recorded (while completing), its items and charge are fixed, so the signed record and
  // the sale always match. Only a failed completion can leave a draft in this state; completing again links that sale.
  const saleLocked = !!d.charge?.sale_id

  const toggleProduct = (prod) => setProducts((cur) => (cur.find((x) => x.id === prod.id)
    ? cur.filter((x) => x.id !== prod.id)
    : [...cur, { id: prod.id, name: prod.name, price: prod.price || 0, qty: 1 }]))

  return (
    <div>
      <SectionCard title={<>Type of consultation{required}</>} hint='Select one or more. The sections below follow your selection.'>
        <Chips options={CONSULTATION_TYPES.map((t) => t.key)} selected={types} onToggle={(o) => toggle('type_of_consultation', 'selected', o)}
          customLabel={(k) => CONSULTATION_TYPE_LABEL[k]} />
        {show.otherService && (
          <Inp label='Service provided' value={d.type_of_consultation.other_text} onChange={(v) => set('type_of_consultation', 'other_text', v)} placeholder='e.g. blood pressure screening, family planning counselling' />
        )}
        <Inp label='Consultation date' type='date' value={content.consultation_date} onChange={(v) => onChange((c) => ({ ...c, consultation_date: v }))} />
      </SectionCard>

      <SectionCard title='Patient information' hint={`Recorded on this consultation. ${client ? client.full_name + "'s contact details are kept in Clients." : ''}`}>
        <div style={grid}>
          <Inp label='Date of birth' type='date' value={d.client_info.dob} onChange={(v) => set('client_info', 'dob', v)} />
          <Inp label='Age' type='number' value={d.client_info.age} onChange={(v) => set('client_info', 'age', v)} />
          <Sel label='Sex' value={d.client_info.gender} onChange={(v) => set('client_info', 'gender', v)} options={['Female', 'Male']} />
          <Inp label='Phone' value={d.client_info.phone} onChange={(v) => set('client_info', 'phone', v)} placeholder='08012345678' />
          <Inp label='Email' value={d.client_info.email} onChange={(v) => set('client_info', 'email', v)} placeholder='patient@email.com' />
          <Inp label='Occupation' value={d.client_info.occupation} onChange={(v) => set('client_info', 'occupation', v)} />
          <Inp label='Weight (kg)' value={d.client_info.weight} onChange={(v) => set('client_info', 'weight', v)} placeholder='e.g. 62' inputMode='decimal' />
          <Inp label='Height (cm)' value={d.client_info.height} onChange={(v) => set('client_info', 'height', v)} placeholder='e.g. 165' inputMode='decimal' />
          <Sel label='Blood group' value={d.client_info.blood_group} onChange={(v) => set('client_info', 'blood_group', v)} options={BLOOD_GROUPS} />
        </div>
        {bodyMass && <div style={{ fontSize: 12.5, color: navy }} aria-live='polite'>BMI <strong>{bodyMass.value}</strong> · {bodyMass.band}</div>}
        <Inp label='Address' value={d.client_info.address} onChange={(v) => set('client_info', 'address', v)} placeholder='Home address' />
      </SectionCard>

      {show.presenting && (
        <SectionCard title='Presenting complaint' hint='Acute symptoms, minor ailments and OTC requests'>
          <Textarea label='Symptoms described by the patient' value={d.presenting_complaint.symptom} onChange={(v) => set('presenting_complaint', 'symptom', v)} rows={3} placeholder='e.g. headache and mild fever for 2 days' />
          <div style={grid}>
            <Inp label='Duration' value={d.presenting_complaint.duration} onChange={(v) => set('presenting_complaint', 'duration', v)} placeholder='e.g. 3 days' />
            <div>
              <div style={fieldLabel}>Severity</div>
              <Pills options={SEVERITY_OPTIONS} value={d.presenting_complaint.severity} onChange={(v) => set('presenting_complaint', 'severity', v)} />
            </div>
          </div>
          <Inp label='Associated symptoms' value={d.presenting_complaint.associated} onChange={(v) => set('presenting_complaint', 'associated', v)} />
          <Inp label='Self-treatment already tried' value={d.presenting_complaint.self_treatment} onChange={(v) => set('presenting_complaint', 'self_treatment', v)} placeholder='e.g. paracetamol 1g twice daily' />
          <div>
            <div style={fieldLabel}>Red flags</div>
            <Chips options={RED_FLAG_OPTIONS} selected={d.presenting_complaint.red_flags || []} onToggle={(o) => toggle('presenting_complaint', 'red_flags', o)} />
          </div>
        </SectionCard>
      )}

      <SectionCard title='Current medications' hint='Everything the patient takes, prescribed or not. One row per medicine.'>
        {(d.med_review.rows || []).map((r, i) => (
          <div key={r.id || i} style={{ padding: 14, borderRadius: 12, border: `1px solid ${border}`, background: bg }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <div style={{ fontWeight: 800, fontSize: 12, color: navy }}>Medication {i + 1}</div>
              <button type='button' onClick={() => setRows((rows) => rows.filter((_, idx) => idx !== i))} aria-label={'Remove medication ' + (i + 1)}
                style={{ border: 'none', background: 'none', color: danger, cursor: 'pointer', fontSize: 12, fontWeight: 700, minHeight: 32 }}>Remove</button>
            </div>
            <div style={grid}>
              <Inp id={'med-'+i+'-drug'} label='Drug name and strength' value={r.drug} onChange={(v) => setRows((rows) => rows.map((x, idx) => idx === i ? { ...x, drug: v } : x))} placeholder='e.g. Metformin 500mg' />
              <Inp id={'med-'+i+'-dose'} label='Dose' value={r.dose} onChange={(v) => setRows((rows) => rows.map((x, idx) => idx === i ? { ...x, dose: v } : x))} placeholder='e.g. 1 tablet' />
              <Inp id={'med-'+i+'-frequency'} label='Frequency' value={r.frequency} onChange={(v) => setRows((rows) => rows.map((x, idx) => idx === i ? { ...x, frequency: v } : x))} placeholder='e.g. twice daily' />
              <Inp id={'med-'+i+'-prescriber'} label='Prescriber (if any)' value={r.prescriber} onChange={(v) => setRows((rows) => rows.map((x, idx) => idx === i ? { ...x, prescriber: v } : x))} placeholder='e.g. Dr. Sani' />
              {show.medicationReview && <>
                <Inp id={'med-'+i+'-indication'} label='Indication' value={r.indication} onChange={(v) => setRows((rows) => rows.map((x, idx) => idx === i ? { ...x, indication: v } : x))} placeholder='e.g. type 2 diabetes' />
                <Inp id={'med-'+i+'-start-date'} label='Started' type='date' value={r.start_date} onChange={(v) => setRows((rows) => rows.map((x, idx) => idx === i ? { ...x, start_date: v } : x))} />
              </>}
            </div>
            {show.medicationReview && (
              <div style={{ marginTop: 10 }}>
                <div style={fieldLabel}>Adherence</div>
                <Pills options={ADHERENCE_OPTIONS} value={r.adherence} onChange={(v) => setRows((rows) => rows.map((x, idx) => idx === i ? { ...x, adherence: v } : x))} />
              </div>
            )}
          </div>
        ))}
        <TealBtn onClick={() => setRows((rows) => [...rows, emptyMedicationRow()])} style={{ alignSelf: 'flex-start', padding: '8px 16px', fontSize: 12.5 }}>+ Add medication</TealBtn>
        {show.medicationReview && (
          <div>
            <div style={fieldLabel}>Medication-related problems</div>
            <Chips options={ISSUE_OPTIONS} selected={d.med_review.issues || []} onToggle={(o) => toggle('med_review', 'issues', o)} />
          </div>
        )}
        <Textarea label='Potential interactions and duplications' value={d.med_review.interactions} onChange={(v) => set('med_review', 'interactions', v)} rows={2} placeholder='Interactions, duplications or dose adjustments the pharmacist identified' />
      </SectionCard>

      {show.chronic && (
        <SectionCard title='Chronic disease review' hint='The long-term condition(s) reviewed at this visit'>
          <div>
            <div style={fieldLabel}>Conditions reviewed</div>
            <Chips options={CHRONIC_CONDITIONS} selected={d.chronic_review.conditions || []} onToggle={(o) => toggle('chronic_review', 'conditions', o)} />
          </div>
          <div>
            <div style={fieldLabel}>Control</div>
            <Pills options={CONTROL_OPTIONS} value={d.chronic_review.control} onChange={(v) => set('chronic_review', 'control', v)} />
          </div>
          <Textarea label='Monitoring results' value={d.chronic_review.readings} onChange={(v) => set('chronic_review', 'readings', v)} rows={2} placeholder='e.g. BP 150/95 today; home readings 140s; FBS 7.8 mmol/L' />
          <div>
            <div style={fieldLabel}>Medication adherence</div>
            <Pills options={ADHERENCE_OPTIONS} value={d.chronic_review.adherence} onChange={(v) => set('chronic_review', 'adherence', v)} />
          </div>
          <Textarea label='Lifestyle and self-care advice' value={d.chronic_review.lifestyle} onChange={(v) => set('chronic_review', 'lifestyle', v)} rows={2} />
          <Textarea label='Care plan and targets' value={d.chronic_review.plan} onChange={(v) => set('chronic_review', 'plan', v)} rows={2} placeholder='e.g. target BP below 140/90; recheck in 2 weeks' />
        </SectionCard>
      )}

      <SectionCard title='Medical and surgical history' hint='Select all that apply'>
        <Chips options={MEDICAL_OPTIONS} selected={d.medical_history.selected || []} onToggle={(o) => toggle('medical_history', 'selected', o)} />
        {(d.medical_history.selected || []).includes('Other') && (
          <Inp label='Other condition' value={d.medical_history.other} onChange={(v) => set('medical_history', 'other', v)} />
        )}
        <Textarea label='Surgical history' value={d.medical_history.surgical || ''} onChange={(v) => set('medical_history', 'surgical', v)} rows={2} placeholder='Operations and when, e.g. appendectomy 2019' />
      </SectionCard>

      <SectionCard title='Allergies' hint={fromProfile ? "Filled in from the patient's profile. Check them with the patient." : undefined}>
        <Toggle label='No known allergies' value={!!d.allergies.none_on_file} onChange={(v) => set('allergies', 'none_on_file', v)} />
        {!d.allergies.none_on_file && (
          <>
            <Inp label='Drug allergies' value={d.allergies.drug_allergies} onChange={(v) => set('allergies', 'drug_allergies', v)} placeholder='Drug and reaction, e.g. penicillin: rash' />
            <Inp label='Food allergies' value={d.allergies.food_allergies} onChange={(v) => set('allergies', 'food_allergies', v)} placeholder='e.g. peanuts' />
            <Inp label='Other allergies' value={d.allergies.other_allergies} onChange={(v) => set('allergies', 'other_allergies', v)} placeholder='e.g. latex' />
          </>
        )}
      </SectionCard>

      {asksPregnancy(d.client_info.gender) && (
        <SectionCard title='Pregnancy and breastfeeding' hint='Where appropriate'>
          <div style={grid}>
            <div><div style={fieldLabel}>Pregnant?</div><YesNo value={d.female.pregnant} onChange={(v) => set('female', 'pregnant', v)} /></div>
            <div><div style={fieldLabel}>Breastfeeding?</div><YesNo value={d.female.breastfeeding} onChange={(v) => set('female', 'breastfeeding', v)} /></div>
          </div>
        </SectionCard>
      )}

      <SectionCard title='Vital signs' hint="Optional. The readings taken at this visit; on completion they join the patient's vital-signs history and trends (weight and height above are included).">
        <VitalsEntry entry={d.vitals} onField={(k, v) => set('vitals', k, v)} measures={CONSULTATION_ENTRY_MEASURES}
          errors={consultationVitalsErrors(d)} idPrefix='consult-vitals' />
        {String(d.vitals.bp || '').trim() && (
          <div role='note' style={{ fontSize: 12, color: gray600, lineHeight: 1.6 }}>
            Blood pressure written before this update: <strong>{d.vitals.bp}</strong>. It stays on the consultation as written. Enter the numbers above if it was measured again.
          </div>
        )}
      </SectionCard>

      <SectionCard title='Assessment and plan'>
        <Textarea label="Pharmacist's assessment" value={d.assessment.problem} onChange={(v) => set('assessment', 'problem', v)} rows={3} placeholder='e.g. mild viral URTI, suitable for OTC symptomatic relief' />
        <Sel label='Recommendation' value={d.assessment.recommendation_type} onChange={(v) => set('assessment', 'recommendation_type', v)} options={RECOMMENDATION_TYPES} />
        <div>
          <div style={fieldLabel}>Products recommended or dispensed</div>
          {saleLocked ? (
            <div style={{ fontSize: 12, color: gray500 }}>The sale for these products has been recorded, so they can no longer be changed. Complete the consultation to link it.</div>
          ) : stock.length === 0 ? (
            <div style={{ fontSize: 12, color: gray400 }}>No products in your catalog yet. Add them in Inventory.</div>
          ) : (
            <ProductSearchPicker businessId={brand.id} selectedIds={(d.assessment.products || []).map((p) => p.id)} onToggle={toggleProduct} placeholder='Search products to dispense or recommend...' />
          )}
        </div>
        {(d.assessment.products || []).length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {d.assessment.products.map((p) => (
              <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', borderRadius: 10, border: `1px solid ${border}`, background: bg, flexWrap: 'wrap' }}>
                <span style={{ flex: 1, minWidth: 140, fontWeight: 700, fontSize: 12.5, color: navy }}>{p.name}</span>
                <span style={{ fontSize: 11, color: gray500 }}>₦{Number(p.price || 0).toLocaleString()}</span>
                <Inp label='' type='number' value={p.qty} readOnly={saleLocked} onChange={(v) => setProducts((cur) => cur.map((x) => x.id === p.id ? { ...x, qty: Math.max(1, parseInt(v, 10) || 1) } : x))} style={{ width: 70 }} aria-label={'Quantity of ' + p.name} />
                {!saleLocked && <button type='button' onClick={() => toggleProduct(p)} aria-label={'Remove ' + p.name} style={{ border: 'none', background: 'none', color: danger, cursor: 'pointer', fontSize: 18, lineHeight: 1, minWidth: 32, minHeight: 32 }}>×</button>}
              </div>
            ))}
          </div>
        )}
        <Textarea label='Treatment or procedure provided' value={d.assessment.treatment_provided || ''} onChange={(v) => set('assessment', 'treatment_provided', v)} rows={2} placeholder='e.g. wound dressing, nebulisation, injection administered' />
        <Textarea label='Counselling given' value={d.assessment.counseling} onChange={(v) => set('assessment', 'counseling', v)} rows={2} placeholder='How to take it, what to avoid, warning signs to watch' />
        <div>
          <div style={fieldLabel}>Referral?</div>
          <YesNo value={d.assessment.referral_yesno} onChange={(v) => set('assessment', 'referral_yesno', v)} />
          {d.assessment.referral_yesno === 'yes' && (
            <div style={{ ...grid, marginTop: 10 }}>
              <Inp label='Referred to' value={d.assessment.referral_to || ''} onChange={(v) => set('assessment', 'referral_to', v)} placeholder='e.g. General Hospital, Dr. Sani' />
              <Inp label='Reason for referral' value={d.assessment.referral_reason} onChange={(v) => set('assessment', 'referral_reason', v)} placeholder='e.g. fever for over 3 days' />
            </div>
          )}
        </div>
        <div>
          <div style={fieldLabel}>Follow-up?</div>
          <YesNo value={d.assessment.followup_yesno} onChange={(v) => set('assessment', 'followup_yesno', v)} />
          {d.assessment.followup_yesno === 'yes' && (
            <>
              <div style={{ ...grid, marginTop: 10 }}>
                <Inp label='Follow-up date' type='date' required value={d.assessment.followup_date} min={content.consultation_date || undefined} onChange={(v) => set('assessment', 'followup_date', v)} />
                <Inp label='Follow-up plan' value={d.assessment.followup_plan || ''} onChange={(v) => set('assessment', 'followup_plan', v)} placeholder='e.g. recheck BP, review response' />
              </div>
              <div style={{ fontSize: 11.5, color: gray500, marginTop: 6 }}>On completion the follow-up is added to Follow-ups and Appointments, where attendance and the outcome are recorded.</div>
            </>
          )}
        </div>
      </SectionCard>

      <SectionCard title='Charges and dispensing' hint='Optional. Turn on only when the pharmacy charges for this consultation.'>
        {saleLocked ? (
          <div role='note' style={{ fontSize: 12.5, color: gray600, lineHeight: 1.6 }}>
            A sale of ₦{linesTotal(lines).toLocaleString()} has been recorded for this consultation. Complete the consultation to link it to the record.
          </div>
        ) : <Toggle label='Charge for this consultation' value={!!d.charge.enabled} onChange={(v) => set('charge', 'enabled', v)} />}
        {d.charge.enabled && !saleLocked && (
          <>
            <Sel label='Consultation fee (Services product)' value={d.charge.fee_product_id} onChange={(v) => set('charge', 'fee_product_id', v)}
              options={services.map((p) => ({ value: p.id, label: p.name + ' (₦' + Number(p.price || 0).toLocaleString() + ')' }))} />
            {services.length === 0 && (
              <div style={{ fontSize: 12, color: gray500 }}>No Services products yet. Create one in Inventory, for example "Consultation Fee", to charge a fee. Dispensed products can still be charged without one.</div>
            )}
            <div style={{ fontSize: 12, color: gray500, lineHeight: 1.6 }}>
              {lines.length
                ? `When you complete the consultation, a sale of ₦${linesTotal(lines).toLocaleString()} (${lines.length} item${lines.length > 1 ? 's' : ''}) is recorded and linked to it.`
                : 'Choose a fee product or add dispensed products to charge.'}
            </div>
          </>
        )}
      </SectionCard>

      <SectionCard title={<>Consent{required}</>}>
        <div style={{ fontSize: 13, color: gray600, lineHeight: 1.6, padding: 12, borderRadius: 10, background: bg }}>
          I consent to this pharmacy consultation and counselling and confirm that the information I have provided is accurate to the best of my knowledge.
        </div>
        <Toggle label='The patient agrees to the statement above' value={!!d.consent.agreed} onChange={(v) => set('consent', 'agreed', v)} />
        {d.consent.agreed && (
          <SignaturePad label='Patient signature (optional). Sign with a finger or the mouse.' height={130}
            value={d.consent.signature || ''} onChange={(v) => set('consent', 'signature', v)} />
        )}
        <Inp label='Consent date' type='date' value={d.consent.date} onChange={(v) => set('consent', 'date', v)} />
      </SectionCard>

      <SectionCard title='Pharmacist' hint='The pharmacist conducting the consultation. Completing it also records your signed-in account.'>
        <div style={grid}>
          <Inp label='Pharmacist name' required value={d.pharmacist.name} onChange={(v) => set('pharmacist', 'name', v)} placeholder='Your name' />
          <Inp label='PCN licence number' required value={d.pharmacist.license} onChange={(v) => set('pharmacist', 'license', v)} placeholder='e.g. PCN/1234' />
        </div>
        <SignaturePad label='Pharmacist signature (optional)' height={130} value={d.pharmacist.signature || ''} onChange={(v) => set('pharmacist', 'signature', v)} />
      </SectionCard>
    </div>
  )
}
