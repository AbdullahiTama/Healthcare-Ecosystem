// The definition of the made-up form, and the server that shows it.
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'

const html = readFileSync(new URL('./form.html', import.meta.url))
const s = (selector, kind = 'text', options) => ({ selector, kind, options })
export const FORM = {
  version: 'synthetic', verified: true, landmarks: ['#adr-form', '#story', '#history', '#send'],
  fields: {
    'patient.initials': s('#initials'), 'patient.sex': { label: 'Sex', kind: 'choice' }, 'patient.pregnant': s('#preg', 'check'), 'patient.country': s('#country', 'choice'), 'patient.weightKg': s('#weight'),
    'patient.dateOfBirth': s('#dob', 'date'), 'patient.age': s('#age'), 'patient.ageUnit': s('#ageUnit', 'choice'), description: s('#story'), history: s('#history'), comments: s('#comments'),
    'reporter.profession': s('#profession', 'choice'), 'reporter.givenName': s('#given'), 'reporter.familyName': s('#family'), 'reporter.healthFacility': s('#facility'),
    'reporter.email': s('#mail'), 'reporter.telephone': s('#phone'), 'reporter.emailReceipt': s('#receipt', 'check'),
  },
  repeats: {
    reactions: { item: '.reaction', add: '#add-reaction', fields: {
      reaction: s('.text'), startDate: s('.start', 'date'), endDate: s('.end', 'date'), durationValue: s('.n'), durationUnit: s('.unit', 'choice'), outcome: s('.outcome', 'choice'),
      serious: s('', 'radio', { Yes: '.yes', No: '.no' }), criteria: s('', 'checks', { Death: '.death', 'Life threatening': '.life' }) } },
    medicines: { item: '.medicine', add: '#add-medicine', fields: {
      name: s('.name'), suspected: s('.cause', 'check'), producer: s('.producer'), batch: s('.batch'), dosage: s('.dosage'), route: s('.route', 'choice'), startDate: s('.start', 'date'),
      endDate: s('.end', 'date'), durationValue: s('.n'), durationUnit: s('.unit', 'choice'), reason: s('.reason'), actionTaken: s('.action', 'choice') } },
  },
  dateFormat: (iso) => iso.split('-').reverse().join('/'), barriers: [], submit: '#send', errors: '.error',
  confirmation: { selector: '#done', text: /Your report was received/, reference: /Reference: ([A-Z]+-\d+)/ },
}
export async function serveForm() {
  const seen = { pressed: 0 }
  const server = createServer((req, res) => {
    if (req.url === '/pressed') { seen.pressed += 1; res.end(); return }
    const mode = new URL(req.url, 'http://x').searchParams.get('mode')
    if (mode === 'denied') { res.writeHead(403).end(); return }
    if (mode === 'down') { res.writeHead(503).end(); return }
    if (mode === 'hangs') return
    res.setHeader('Content-Type', 'text/html'); res.end(html)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { seen, url: (mode = 'ok') => `http://127.0.0.1:${server.address().port}/?mode=${mode}`, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)) } }
}

const no = { seriousness_death: false, seriousness_life_threatening: false, seriousness_hospitalization: false, seriousness_disability: false, seriousness_congenital_anomaly: false, seriousness_other_medically_important: false, seriousness_unknown: [] }
// A made-up report. SECRET_* mark what must never reach a log or a stored diagnostic.
export const REPORT = {
  report: { patient_identifier: 'SECRET_INITIALS', patient_gender: 'female', patient_pregnant: false, reaction_country: 'GH', patient_age: 6, patient_age_unit: 'month', patient_dob: '2025-07-01', patient_weight_kg: 7.4, case_narrative_summary: 'SECRET_STORY\nsecond line',
    patient_medical_history: 'Asthma', additional_comments: 'None', reporter_qualification: 'pharmacist', reporter_given_name: 'SECRET_GIVEN', reporter_family_name: 'Tester', reporter_facility_name: 'Test Clinic', reporter_email: 'secret@example.org',
    reporter_phone: '+234 800 000 0000', reporter_email_receipt: true },
  products: [{ product_brand_name: 'Testcillin', manufacturer: 'Lab', batch_lot_number: 'B1', dose: '5 ml', route: 'Oral', start_date: '2026-01-01', stop_date: '2026-01-05', duration_value: 4, duration_unit: 'day', indication: 'Fever', action_taken: 'stopped' }],
  meds: [{ name: 'Othermol', dose: '1' }],
  reactions: [{ reaction_description: 'Rash', onset_date: '2026-01-02', outcome: 'recovered', ...no, seriousness_death: true }, { reaction_description: 'Itch', onset_date: '2026-01-03', ...no }],
}
