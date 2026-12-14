// The eight sections of Clinical Care, in the order the pharmacy works through them. One module in the main menu
// (`consultation`, labelled "Clinical Care" for pharmacies); each section is a tab under /dashboard/consultation/<slug>.
// Docs: docs/architecture/Pharmacy-Clinical-Care.md.
export const CLINICAL_SECTIONS = [
  { slug: 'patients', label: 'Patient Records',
    description: 'Find a patient by name, phone number or Patient ID and see their complete clinical history.' },
  { slug: 'new', label: 'New Consultation',
    description: 'Record a consultation. It saves automatically as you type and can be resumed at any time.' },
  { slug: 'vitals', label: 'Vital Signs Monitoring',
    description: 'Readings for patients who come only to check them, with those from consultations and follow-ups: blood pressure, glucose, weight, BMI and more, with trends and graphs.' },
  { slug: 'follow-ups', label: 'Follow-ups and Appointments',
    description: 'Upcoming, overdue, missed and completed follow-ups, linked to the consultation that set them, with attendance, findings and outcomes.' },
  { slug: 'treatments', label: 'Treatment and Procedures',
    description: 'Treatment and procedure programmes of any length, with a record of every session: what was done, the staff member who attended, and the status.' },
  { slug: 'medications', label: 'Medication Management',
    description: 'Each patient’s medicines, current and previous, with every change and its reason; reconciliation, adverse drug reactions, drug-related problems, interactions and interventions.' },
  { slug: 'chronic', label: 'Chronic Disease Management',
    description: 'Hypertension, diabetes, asthma, heart disease and other long-term conditions: the care plan and targets, reviews, and progress over time.' },
  { slug: 'reports', label: 'Clinical Reports',
    description: 'A patient’s complete clinical history, chosen parts or a period as a report to print, save as a PDF or share; and every completed consultation, searchable by patient, type and date.' },
]

export const DEFAULT_SECTION = 'patients'

export const sectionBySlug = (slug) => CLINICAL_SECTIONS.find((s) => s.slug === slug) || null
