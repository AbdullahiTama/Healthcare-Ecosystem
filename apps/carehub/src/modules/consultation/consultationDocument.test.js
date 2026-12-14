// The consultation records as documents (pharmacy and skincare): what they show, in what order, and that typed text
// and signatures can never become markup. Replaces the tests of the old print window (consultationPrint.js).
import { describe, it, expect } from 'vitest'
import { pharmacyConsultationDocument, skincareConsultationDocument } from './consultationDocument'
import { renderDocumentHtml } from '../../lib/documents/html'
import { drawableBlocks } from '../../lib/documents/model'

const html = (doc) => renderDocumentHtml(doc)

describe('pharmacy consultation document', () => {
  it('shows the Patient ID, the clinical fields, the signer and the addenda after the signed record', () => {
    const out = html(pharmacyConsultationDocument({
      client_name: 'Jane', consultation_date: '2026-12-01', provider_name: 'Pharm. Ade',
      signed_by_name: 'Ade Bello', signed_at: '2026-12-01T10:00:00Z',
      data: {
        client_info: { full_name: 'Jane', gender: 'Female', weight: '70', height: '170' },
        type_of_consultation: { selected: ['chronic_disease', 'new_symptom_otc'] },
        chronic_review: { conditions: ['Diabetes'], control: 'Poorly controlled' },
        medical_history: { surgical: 'Appendicectomy 2010' },
        female: { pregnant: 'no', breastfeeding: 'yes' },
        vitals: { resp_rate: '18', spo2: '97' },
        assessment: { treatment_provided: 'Wound dressing', referral_yesno: 'yes', referral_to: 'General Hospital', referral_reason: 'HbA1c' },
      },
    }, { name: 'Pharm' }, { patientNo: 'PT-00012', amendments: [{ kind: 'correction', body: 'BP was 150/95', reason: 'Typed wrongly', author_name: 'Ade Bello', created_at: '2026-12-02T09:00:00Z' }] }))
    expect(out).toContain('<title>Pharmacy Consultation Record · Jane</title>')
    for (const t of ['Patient ID: <b>PT-00012</b>', 'Chronic disease review', 'Acute symptoms / minor ailment', 'Poorly controlled', 'Appendicectomy 2010',
      '24.2 (Healthy weight)', '97%', 'Yes: to General Hospital: HbA1c', 'Completed and signed by Ade Bello', 'Addenda and corrections after signing',
      'BP was 150/95', 'Reason: Typed wrongly']) expect(out).toContain(t)
    expect(out.indexOf('Completed and signed by')).toBeLessThan(out.indexOf('Addenda and corrections'))
  })

  it('never places a signature that is not a drawn image', () => {
    const out = html(pharmacyConsultationDocument({ client_name: 'Jane', data: { consent: { agreed: true, signature: 'x" onerror="alert(1)' }, pharmacist: { name: 'A', signature: 'javascript:alert(1)' } } }, { name: 'Pharm' }))
    expect(out).not.toContain('onerror="alert(1)')
    expect(out).not.toContain('javascript:alert')
  })
})

describe('skincare consultation document', () => {
  const C = {
    client_name: 'Ayo', consultation_date: '2026-01-01', provider_name: 'Tola',
    recommended_products: JSON.stringify([{ name: 'Sunscreen SPF 50' }, { name: '<b>Retinol</b>' }]),
    data: JSON.stringify({
      client_info: { full_name: 'Ayo', phone: '0801' },
      skin_concerns: { selected: ['Acne', 'Melasma'] },
      skin_history: { had_facial: 'yes', facial_date: 'March' },
      lifestyle: { smoker: 'no', water: '' },
      consent: { agreed: true, signature: 'data:image/png;base64,iVBORw0KGgo=' },
      assessment: { fitzpatrick: 'IV', therapist_name: 'Tola' },
    }),
  }

  it('shows the form in its order, leaves out what was not recorded, and names the file after the client and date', () => {
    const doc = skincareConsultationDocument(C, { name: 'Glow Clinic', address: '2 Allen' })
    expect(doc.title).toBe('Skin & Aesthetic Consultation')
    expect(doc.fileName).toBe('skincare-consultation-ayo-2026-01-01.pdf')
    expect(doc.subject).toEqual([['Client', 'Ayo'], ['Date', '2026-01-01'], ['Therapist', 'Tola']])
    const titles = drawableBlocks(doc.blocks).map((b) => b.title || b.type)
    expect(titles).toEqual(['Client information', 'Skin concerns', 'Skin history', 'Lifestyle', 'Therapist assessment', 'Products recommended', 'Consent', 'signatures'])
    const out = html(doc)
    for (const t of ['Glow Clinic', 'Acne, Melasma', 'Yes (March)', 'Smoker', 'IV', 'Sunscreen SPF 50', '&lt;b&gt;Retinol&lt;/b&gt;', 'data:image/png;base64,iVBORw0KGgo=']) expect(out).toContain(t)
    expect(out).not.toContain('Water intake')
    expect(out).not.toContain('<b>Retinol')
  })

  it('says when no products were recommended; unreadable data is an empty record, not a failure', () => {
    const doc = skincareConsultationDocument({ client_name: '<img src=x onerror=alert(1)>', data: 'not-json{' }, { name: 'P' })
    const out = html(doc)
    expect(out).toContain('Products recommended: none recorded.')
    expect(out).toContain('Date: <b>Not recorded</b>')
    expect(out).not.toContain('<img src=x')
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
})
