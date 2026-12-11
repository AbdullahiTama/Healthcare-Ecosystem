// The eight sections of Clinical Care, in the order the pharmacy works through them. One module in the main menu
// (`consultation`, labelled "Clinical Care" for pharmacies); each section is a tab under /dashboard/consultation/<slug>.
//
// `ready` marks what is built. The rest are delivered in the phases of docs/architecture/Pharmacy-Clinical-Care.md and
// show what they will hold, and where the same information is recorded today, rather than an empty page.
export const CLINICAL_SECTIONS = [
  { slug: 'patients', label: 'Patient Records', ready: true,
    description: 'Find a patient by name, phone number or Patient ID and see their complete clinical history.' },
  { slug: 'new', label: 'New Consultation', ready: true,
    description: 'Record a consultation. It saves automatically as you type and can be resumed at any time.' },
  { slug: 'vitals', label: 'Vital Signs Monitoring', ready: false, phase: 'A2',
    description: 'Blood pressure, blood glucose, weight, BMI, temperature, pulse and SpO2 over time, with trends and graphs.',
    today: 'Vital signs are recorded in each consultation (Vital signs section) and kept in the patient\'s record.' },
  { slug: 'follow-ups', label: 'Follow-ups and Appointments', ready: false, phase: 'A2',
    description: 'Upcoming, overdue, missed and completed follow-ups, linked to the consultation that set them.',
    today: 'Follow-up dates are recorded in each consultation (Assessment and plan) and print on the consultation.' },
  { slug: 'treatments', label: 'Treatment and Procedures', ready: false, phase: 'A3',
    description: 'Treatment programmes with a record for every session: the staff member who attended, the outcome and the status.',
    today: 'A treatment or service provided can be recorded in a consultation (Assessment and plan).' },
  { slug: 'medications', label: 'Medication Management', ready: false, phase: 'A4',
    description: 'Medication history, reconciliation, adverse drug reactions, drug-related problems and interventions.',
    today: 'Current medications are recorded in each consultation; adverse reactions are reported in Pharmacovigilance (ADR).' },
  { slug: 'chronic', label: 'Chronic Disease Management', ready: false, phase: 'A4',
    description: 'Long-term care plans and targets for hypertension, diabetes, asthma and other chronic conditions.',
    today: 'Choose "Chronic disease review" in a new consultation to record control, readings and the plan.' },
  { slug: 'reports', label: 'Clinical Reports', ready: true,
    description: 'Every completed consultation, searchable by patient, type and date, with print and PDF export.' },
]

export const DEFAULT_SECTION = 'patients'

export const sectionBySlug = (slug) => CLINICAL_SECTIONS.find((s) => s.slug === slug) || null
