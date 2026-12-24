// Reference/lookup data used across the app (business taxonomy, states,
// category lists). Moved out of lib/utils.js, which now holds only generic
// helpers and design tokens.
export const BUSINESS_TYPES = [
  { id: 'pharmacy',      icon: '💊', name: 'Pharmacies' },
  { id: 'hospital',      icon: '🏥', name: 'Hospitals' },
  { id: 'clinic',        icon: '🩺', name: 'Clinics & Medical Centres' },
  { id: 'laboratory',    icon: '🧪', name: 'Laboratories' },
  { id: 'aesthetic',     icon: '✨', name: 'Aesthetic Clinics' },
  { id: 'spa',           icon: '🌿', name: 'Spas & Wellness Centres' },
  { id: 'cosmetics',     icon: '💄', name: 'Cosmetics & Beauty' },
  { id: 'haircare',      icon: '💇', name: 'Hair-Care & Salons' },
  // Pharmaceutical importers and manufacturers choose an operating model (Centralised or Decentralised) on the form;
  // see docs/architecture/Importer-Operating-Models.md. Back on the sign-up list since 2026-11-07 (it was dropped in
  // the 2026-09-02 landing redesign, which left importers no way to register).
  { id: 'manufacturer_importer', icon: '🏭', name: 'Manufacturer / Importer' },
  // Back on the sign-up list since 2026-11-07, like Manufacturer / Importer. Wholesalers get the enterprise modules
  // but no operating-model choice: that is for importers and manufacturers.
  { id: 'wholesale', icon: '📦', name: 'Wholesale / Distributor' },
  { id: 'other',         icon: '🏥', name: 'Other Healthcare' },
]

import { NIGERIA_STATES } from '../lib/nigeriaGeo.js'
// Single source for Nigerian states — derive from nigeriaGeo's 37-state master.
// Legacy name NIG_STATES kept for backwards-compat; NG_STATES alias for CareFind parity.
export const NIG_STATES = NIGERIA_STATES.map(s => s.name)
export const NG_STATES = NIG_STATES

// Categories for new expenses. Salaries, wages, allowances and bonuses are not among them: they are recorded in Human
// Resources ▸ Payroll ▸ Salary payments, which only payroll holders can see, and counted once in Financial Reports as
// personnel expenses (carehub_20270421 refuses new personnel expenses). Older "Salary" expenses stay listed and
// filterable: the Expenses page adds the categories its records already use to its filter.
export const EXPENSE_CATS = ['Rent','Utilities','Supplies','Equipment','Transport','Marketing','Maintenance','Insurance','Tax','Other']
export const PERSONNEL_EXPENSE_HINT = 'Salaries, allowances and bonuses are recorded in Human Resources, Payroll, Salary payments, so they stay confidential and are counted once.'

export const PRODUCT_CATS = ['Medicines','Skincare','Cosmetics','Services','Consumables','Equipment','Tools','Other']

export const PRODUCT_EMOJIS = ['💊','🧴','☀️','🫧','✨','💆','💎','🩺','🩸','🧤','📦','🌿','🔧','💉','🩹','🫀','🧬','🏥']
