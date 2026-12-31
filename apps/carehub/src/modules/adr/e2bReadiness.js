import { assessSeriousness, isMeaningful } from '@care-ecosystem/shared-pharmacovigilance'

// ── E2B(R3) readiness ─────────────────────────────────────────────────────────
// What stands between our data and a valid ICH E2B(R3) message, element by element. It builds no message.
//
// The official structure (the ICSR implementation guide, its HL7 schemas, code lists and a national profile) is not in
// this repository. Element numbers below are written from general knowledge of the guide and must be checked against the
// official package before anyone builds on them.

// Each choice is separate, so another country or receiver is a configuration and not a rewrite. null = not known:
// NAFDAC has confirmed none of these to us, and nothing is guessed in their place.
export const E2B_PROFILE = {
  ichVersion: 'E2B(R3)',
  destinationCountry: 'NG',
  nationalProfile: null,
  receiverIdentifier: null,
  senderIdentifier: null,
  senderType: null,
  codeSystems: { meddraVersion: null, whodrugVersion: null, idmp: null, doseForm: null, route: null, units: null },
  schema: null,
  destinationRules: null,
}

const some = (rows, key) => (rows || []).some((r) => isMeaningful(r?.[key]))

// kind: 'data' we hold it as the standard needs it; 'text' we hold words where the standard wants a code or a structure;
// 'setup' it depends on an identifier, a licence or an agreement; 'absent' we do not collect it.
const ELEMENTS = [
  { id: 'N.1 / N.2', label: 'Batch and message headers: sender and receiver identifiers', kind: 'setup', needs: 'Identifiers agreed with NAFDAC' },
  { id: 'C.1.1', label: 'Sender’s case identifier', kind: 'text', has: (b) => isMeaningful(b.report.report_number), needs: 'The country and organisation prefix the standard asks for' },
  { id: 'C.1.2', label: 'Date the message was made', kind: 'data', has: () => true },
  { id: 'C.1.3', label: 'Type of report', kind: 'data', has: () => true },
  { id: 'C.1.4 / C.1.5', label: 'First received and most recent information dates', kind: 'text', has: (b) => isMeaningful(b.report.created_at), needs: 'The date the sender received the report, which can differ from the date it was typed' },
  { id: 'C.1.7', label: 'Meets local criteria for an expedited report', kind: 'setup', needs: 'NAFDAC’s confirmed criteria' },
  { id: 'C.1.8.1', label: 'Worldwide unique case identifier', kind: 'setup', needs: 'The agreed identifier format' },
  { id: 'C.2.r', label: 'Primary source and qualification', kind: 'data', has: (b) => isMeaningful(b.report.reporter_qualification) },
  { id: 'C.3', label: 'Sender’s type, organisation and responsible person', kind: 'setup', needs: 'The registered sender' },
  { id: 'D.1 / D.2', label: 'Patient initials, birth date or age', kind: 'data', has: (b) => some([b.report], 'patient_identifier') || some([b.report], 'patient_age') || some([b.report], 'patient_dob') },
  { id: 'D.5', label: 'Sex', kind: 'data', has: (b) => ['male', 'female'].includes(b.report.patient_gender) },
  { id: 'D.7', label: 'Medical history', kind: 'text', has: (b) => isMeaningful(b.report.patient_medical_history), needs: 'MedDRA coding of each condition' },
  { id: 'E.i.1', label: 'Reaction as reported, with its language', kind: 'text', has: (b) => some(b.reactions, 'reaction_description'), needs: 'The language it was written in' },
  { id: 'E.i.2.1', label: 'Reaction coded in MedDRA', kind: 'setup', has: (b) => (b.codings || []).some((c) => c.dictionary === 'meddra'), needs: 'A MedDRA licence and a coded term' },
  { id: 'E.i.3.2', label: 'Seriousness criteria for each reaction', kind: 'data', has: (b) => assessSeriousness(b.reactions).serious !== null },
  { id: 'E.i.4 / E.i.5', label: 'Reaction start and end', kind: 'data', has: (b) => some(b.reactions, 'onset_date') },
  { id: 'E.i.7', label: 'Outcome', kind: 'data', has: (b) => some(b.reactions, 'outcome') },
  { id: 'F.r', label: 'Tests and procedures', kind: 'absent', needs: 'Structured results: only free notes are held' },
  { id: 'G.k.2', label: 'Medicine identified (name, substance, identifiers)', kind: 'text', has: (b) => some(b.products, 'product_brand_name'), needs: 'Coded substances or product identifiers' },
  { id: 'G.k.4.r', label: 'Dose, form and route', kind: 'text', has: (b) => some(b.products, 'dose') || some(b.products, 'route'), needs: 'Amount, unit, form and route as codes: we hold words' },
  { id: 'G.k.7.r', label: 'Reason for use, coded', kind: 'text', has: (b) => some(b.products, 'indication'), needs: 'MedDRA coding' },
  { id: 'G.k.8', label: 'Action taken with the medicine', kind: 'text', has: (b) => some(b.products, 'action_taken') || some(b.reactions, 'action_taken'), needs: 'The code of the action for each medicine: older reports hold it for each reaction' },
  { id: 'G.k.9.i', label: 'Assessment of each medicine against each reaction', kind: 'text', has: (b) => some(b.reactions, 'causality_assessment'), needs: 'One assessment for each medicine and reaction, with source and method' },
  { id: 'H.1', label: 'Case narrative', kind: 'data', has: (b) => isMeaningful(b.report.case_narrative_summary) },
]

// state: 'ready' | 'missing' (this report lacks it) | 'partial' (held, not in the form needed) | 'blocked' | 'not_collected'.
export function e2bReadiness({ report = {}, products = [], reactions = [], codings = [] }) {
  const bundle = { report, products, reactions, codings }
  const elements = ELEMENTS.map((e) => {
    const has = e.has ? !!e.has(bundle) : false
    const state = e.kind === 'absent' ? 'not_collected' : e.kind === 'setup' ? (has ? 'ready' : 'blocked') : !has ? 'missing' : e.kind === 'text' ? 'partial' : 'ready'
    return { id: e.id, label: e.label, state, needs: state === 'ready' ? null : e.needs || 'Add it to the report' }
  })
  return { elements, conformant: false, ready: elements.filter((e) => e.state === 'ready').length, total: elements.length }
}

// A validated export needs all three: the flag, a complete profile, and a validator that runs the official schema.
// No validator exists here, so switching the flag on changes nothing by itself.
export function validatedExportStatus({ flags, profile = E2B_PROFILE, validator = null } = {}) {
  const missing = []
  if (!flags?.e2b_r3_validated_export_enabled) missing.push('The validated export is switched off')
  if (!profile.schema || !profile.nationalProfile) missing.push('The official schema and NAFDAC’s national profile are not loaded')
  if (!profile.receiverIdentifier || !profile.senderIdentifier) missing.push('Sender and receiver identifiers are not agreed')
  if (!profile.codeSystems.meddraVersion) missing.push('No licensed MedDRA version is set')
  if (typeof validator !== 'function') missing.push('No validator is installed')
  return { available: missing.length === 0, missing }
}
