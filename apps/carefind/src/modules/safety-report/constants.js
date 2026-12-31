// ── Safety Report constants (CareFind public ADR journey, Phase 2) ─────────
// Client-side twins of the server rules. Authority: supabase migration
// `carehub_20261103_adr_public_access.sql` (submit_adr_public_report) and the
// Phase 1 routing contract (apps/carehub/src/modules/adr/routing.js).
// Twin values must stay identical to those files; the RPC re-validates all.

export const WELCOME_HEADING = 'Report a suspected side effect'

export const PUBLIC_COMPANY_LABEL =
  'Company Responsible for Marketing the Product'
export const MANUAL_COMPANY_LABEL = 'Company not listed? Enter company manually.'

export const ADDITIONAL_INFO_LABEL = 'Additional Information (Optional)'

export const STEPS = {
  WELCOME: 'welcome',
  REPORTER: 'reporter',
  PATIENT: 'patient',
  PRODUCTS: 'products',
  REACTIONS: 'reactions',
  ADDITIONAL: 'additional',
  REVIEW: 'review',
  SUCCESS: 'success',
}

export const STEP_ORDER = [
  STEPS.REPORTER,
  STEPS.PATIENT,
  STEPS.PRODUCTS,
  STEPS.REACTIONS,
  STEPS.ADDITIONAL,
  STEPS.REVIEW,
]

export const STEP_LABELS = {
  [STEPS.REPORTER]: 'About you',
  [STEPS.PATIENT]: 'About the person affected',
  [STEPS.PRODUCTS]: 'Medicine or product',
  [STEPS.REACTIONS]: 'What happened',
  [STEPS.ADDITIONAL]: 'Additional information',
  [STEPS.REVIEW]: 'Review and submit',
}

export const GENDERS = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'unknown', label: 'Unknown' },
]

export const AGE_GROUPS = [
  { value: 'neonate', label: 'Newborn (0 to 28 days)' },
  { value: 'infant', label: 'Infant (under 1 year)' },
  { value: 'child', label: 'Child (1 to 11 years)' },
  { value: 'adolescent', label: 'Adolescent (12 to 17 years)' },
  { value: 'adult', label: 'Adult (18 to 64 years)' },
  { value: 'elderly', label: 'Elderly (65 years and above)' },
]

// The value is what gets recorded on the case. The label is only what the
// reporter reads, so this wording can be plain English without touching the
// stored severity.
export const SEVERITIES = [
  { value: 'mild', label: 'Mild. It did not interfere with daily activities.' },
  { value: 'moderate', label: 'Moderate. It interfered with daily activities.' },
  { value: 'severe', label: 'Severe. It prevented daily activities.' },
]

export const OUTCOMES = [
  { value: 'recovered', label: 'Recovered' },
  { value: 'recovering', label: 'Still recovering' },
  { value: 'not_recovered', label: 'Not recovered' },
  { value: 'recovered_with_sequelae', label: 'Recovered with lasting effects' },
  { value: 'fatal', label: 'Fatal' },
  { value: 'unknown', label: 'Unknown' },
]

// What each criterion means, in plain language. The names are the shared ones (SERIOUSNESS_LABELS).
export const SERIOUSNESS_HELP = {
  life_threatening: 'The person was at immediate risk of death.',
  death: 'The reaction led to death.',
  hospitalization: 'Admitted to hospital, or stayed longer, because of the reaction.',
  disability: 'A significant, lasting loss of function.',
  congenital_anomaly: 'Only if the reaction involves pregnancy or a newborn.',
  other_medically_important: 'A health professional judged it serious even if none of the above apply.',
}

export const SERIOUSNESS_KEYS = Object.keys(SERIOUSNESS_HELP)

export const COMPANY_KINDS = {
  VERIFIED: 'verified',
  UNKNOWN: 'unknown',
  UNVERIFIED_CANDIDATE: 'unverified_candidate',
}
