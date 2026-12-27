// Rules of the laboratory and imaging operations screens, without React. docs/carehub/LABORATORY_OPERATIONS.md

export const KINDS = {
  lab: { one: 'test', many: 'tests', title: 'Tests and prices', prefix: 'lab_test.' },
  imaging: { one: 'scan', many: 'scans', title: 'Scans and prices', prefix: 'imaging.' },
}

// Names only: prices, units and reference ranges are the laboratory's own and are never suggested.
export const STARTER_TESTS = [
  { code: 'fbc', name: 'Full Blood Count (FBC)', category: 'Haematology', specimen: 'Blood (EDTA)' },
  { code: 'esr', name: 'Erythrocyte Sedimentation Rate (ESR)', category: 'Haematology', specimen: 'Blood (EDTA)' },
  { code: 'lft', name: 'Liver Function Test (LFT)', category: 'Chemistry', specimen: 'Blood (serum)' },
  { code: 'kft', name: 'Kidney Function Test (KFT)', category: 'Chemistry', specimen: 'Blood (serum)' },
  { code: 'lipid_profile', name: 'Lipid Profile', category: 'Chemistry', specimen: 'Blood (serum)' },
  { code: 'thyroid', name: 'Thyroid Function Test', category: 'Chemistry', specimen: 'Blood (serum)' },
  { code: 'culture', name: 'Culture and Sensitivity', category: 'Microbiology', specimen: '' },
  { code: 'serology', name: 'Serology', category: 'Serology', specimen: 'Blood (serum)' },
  { code: 'malaria', name: 'Malaria Parasite Test', category: 'Parasitology', specimen: 'Blood' },
  { code: 'urinalysis', name: 'Urinalysis', category: 'Microbiology', specimen: 'Urine' },
]
export const missingStarters = (services) => STARTER_TESTS.filter((t) => !(services || []).some((s) => s.code === t.code || same(s.name, t.name)))

const str = (v) => String(v ?? '').trim()
const same = (a, b) => str(a).toLowerCase() === str(b).toLowerCase()

export const serviceForm = (s, kind) => ({ id: s?.id || '', kind, code: s?.code || '', name: s?.name || '', category: s?.category || '', specimen: s?.specimen || '',
  modality: s?.modality || '', body_part: s?.body_part || '', preparation: s?.preparation || '', price: s?.price != null ? String(Number(s.price)) : '',
  turnaround_hours: s?.turnaround_hours != null ? String(s.turnaround_hours) : '', duration_minutes: s?.duration_minutes != null ? String(s.duration_minutes) : '', active: s?.active !== false })

export function serviceProblem(f) {
  if (!str(f.name)) return 'Enter the name.'
  if (str(f.price) && !(Number(f.price) >= 0)) return 'Enter the price as a number.'
  if (str(f.turnaround_hours) && !/^[1-9]\d*$/.test(str(f.turnaround_hours))) return 'Enter the turnaround in whole hours.'
  if (str(f.duration_minutes) && !(Number(f.duration_minutes) >= 5 && Number(f.duration_minutes) <= 480)) return 'Enter a length of 5 to 480 minutes.'
  return ''
}

/** 'overdue', 'soon' (within 30 days) or '' for a yyyy-mm-dd date. */
export function dueState(date, today = new Date().toISOString().slice(0, 10)) {
  if (!date) return ''
  if (date < today) return 'overdue'
  return (Date.parse(date) - Date.parse(today)) / 864e5 <= 30 ? 'soon' : ''
}
export const EQUIPMENT_STATUS = { in_service: 'In service', maintenance: 'Under maintenance', out_of_service: 'Out of service', retired: 'Retired' }
export const EQUIPMENT_TONE = { in_service: 'green', maintenance: 'amber', out_of_service: 'red', retired: 'gray' }
export const EVENT_LABEL = { maintenance: 'Maintenance', calibration: 'Calibration', fault: 'Fault', status: 'Status change', note: 'Note' }

/** Where a control stands: { state: ok | none | failed | old | expired | off, last }. The database applies the same rule at release. */
export function qcState(control, runs, now = Date.now()) {
  const last = (runs || []).filter((r) => r.control_id === control.id).sort((a, b) => Date.parse(b.run_at) - Date.parse(a.run_at))[0] || null
  if (!control.active) return { state: 'off', last }
  if (control.expiry_date && control.expiry_date < new Date(now).toISOString().slice(0, 10)) return { state: 'expired', last }
  if (!last) return { state: 'none', last }
  if (!last.passed) return { state: 'failed', last }
  if (control.valid_hours && now - Date.parse(last.run_at) > control.valid_hours * 36e5) return { state: 'old', last }
  return { state: 'ok', last }
}
export const QC_LABEL = { ok: 'Passed', none: 'Not run yet', failed: 'Failed', old: 'Run again', expired: 'Control expired', off: 'Off' }
export const QC_TONE = { ok: 'green', none: 'amber', failed: 'red', old: 'amber', expired: 'red', off: 'gray' }
export const limitsText = (c) => {
  const u = c.unit ? ` ${c.unit}` : ''
  if (c.low != null && c.high != null) return `${Number(c.low)} to ${Number(c.high)}${u}`
  if (c.low != null) return `at least ${Number(c.low)}${u}`
  if (c.high != null) return `at most ${Number(c.high)}${u}`
  return 'judged by the person'
}

/** The stock ledger's reason in plain words. */
export function shortageText(problem) {
  const p = str(problem)
  if (/INSUFFICIENT_STOCK/.test(p)) return 'Not enough in stock.'
  if (/BATCH/.test(p)) return 'No batch in date holds enough.'
  return p ? 'The stock could not be taken.' : 'Not taken yet.'
}

export const BILLING_LABEL = { unpaid: 'Not paid', part: 'Partly paid', credit: 'On credit', paid: 'Paid' }
export const BILLING_TONE = { unpaid: 'amber', part: 'amber', credit: 'purple', paid: 'green' }

/** Lab queue rows (labWorklist) with their extras, narrowed by text (name, visit, reference, accession, test), priority and payment. */
export function filterQueue(rows, extras = {}, { text = '', priority = '', billing = '' } = {}) {
  const q = str(text).toLowerCase()
  return rows.map((r) => ({ ...r, extra: extras[r.id] || {} })).filter((r) => {
    if (priority && r.priority !== priority) return false
    if (billing && (r.extra.billing || 'none') !== billing) return false
    if (!q) return true
    return [r.patientName, r.regNo, r.extra.reference, ...(r.extra.accessions || []), ...r.items.map((i) => i.name)].some((v) => str(v).toLowerCase().includes(q))
  })
}
export const isLate = (extra, now = Date.now()) => !!extra?.due_at && Date.parse(extra.due_at) < now

/** Unpaid charges per client, newest first: [{ clientId, name, regNo, charges, total }]. */
export function chargesByClient(charges) {
  const map = new Map()
  for (const c of charges || []) {
    const key = c.client_id || c.reg_no
    const g = map.get(key) || { clientId: c.client_id, name: c.client_name || 'Client', regNo: c.reg_no, charges: [], total: 0 }
    g.charges.push(c)
    g.total += Number(c.price) || 0
    map.set(key, g)
  }
  return [...map.values()]
}

/** The sale line that pays a charge. Its id is not a product id, so no stock moves; charge_id is what the database links. */
export const chargeLine = (c) => ({ id: 'charge:' + c.id, charge_id: c.id, name: c.description, qty: 1, price: Number(c.price), price_tier: 'retail', category: 'Services', cat: 'Services' })

/** What became of a paid charge: its sale can be refunded or still owed. */
export function chargeState(c) {
  if (c.status !== 'billed') return { unbilled: 'Not paid', waived: 'Waived', cancelled: 'Cancelled' }[c.status] || c.status
  if (Number(c.refunded) > 0) return 'Sale refunded (all or part)'
  return Number(c.sale_balance) > 0 ? 'On credit' : 'Paid'
}
