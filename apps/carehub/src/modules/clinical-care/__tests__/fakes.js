import { vi } from 'vitest'
import { planSlots } from '../services/treatments.js'

// Stand-ins for the Clinical Care repositories, with the database's rules that the screens depend on: drafts keep a
// revision and refuse a stale one (save_consultation_draft), signing needs the current revision, a signed record is
// fixed, and addenda are appended.

export function fakeConsultations({ rows = [], amendments = [] } = {}) {
  const db = { rows: rows.map((r) => ({ ...r })), amendments: [...amendments] }
  const find = (id) => db.rows.find((r) => r.id === id)
  const repo = {
    db,
    getById: vi.fn(async (id) => (find(id) ? { ...find(id) } : null)),
    listMyDrafts: vi.fn(async () => db.rows.filter((r) => r.status === 'draft').map((r) => ({
      id: r.id, client_id: r.client_id, client_name: r.client_name, consultation_date: r.consultation_date, revision: r.revision,
      updated_at: r.updated_at, types: r.data?.type_of_consultation,
    }))),
    getPatientConsultations: vi.fn(async (clientId) => db.rows.filter((r) => r.client_id === clientId)),
    getAll: vi.fn(async () => db.rows.filter((r) => r.status === 'signed')),
    saveDraft: vi.fn(async (args) => {
      const row = find(args.id)
      if (row?.status === 'signed') throw new Error('Supabase error (400): CONSULT_SIGNED: completed')
      if (row && args.baseRevision !== null && args.baseRevision !== row.revision) throw new Error('Supabase error (409): DRAFT_CONFLICT: changed')
      if (!row && args.baseRevision) throw new Error('Supabase error (409): DRAFT_CONFLICT: changed')
      const next = {
        ...(row || { id: args.id, status: 'draft', revision: 0, client_id: args.clientId, business_id: args.businessId, client_name: 'Ada Obi' }),
        consultation_date: args.consultation_date, provider_name: args.provider_name, recommended_products: args.recommended_products, data: args.data,
        updated_at: '2026-12-11T10:00:00Z',
      }
      next.revision += 1
      if (row) Object.assign(row, next)
      else db.rows.push(next)
      return { id: next.id, revision: next.revision, status: 'draft', created: !row }
    }),
    sign: vi.fn(async (id, revision, saleId) => {
      const row = find(id)
      if (!row) throw new Error('Supabase error (404): CONSULT_NOT_FOUND: gone')
      if (row.revision !== revision) throw new Error('Supabase error (409): DRAFT_CONFLICT: changed')
      Object.assign(row, { status: 'signed', revision: row.revision + 1, sale_id: saleId, signed_by_name: 'Pharm. Ade', signed_at: '2026-12-11T10:05:00Z' })
      return { id, status: 'signed', revision: row.revision, signed_by_name: 'Pharm. Ade', patient_no: 'PT-00001', follow_up_id: row.data?.assessment?.followup_yesno === 'yes' ? 'fu-new' : null }
    }),
    discardDraft: vi.fn(async (id) => {
      const i = db.rows.findIndex((r) => r.id === id && r.status === 'draft')
      if (i < 0) throw new Error('Supabase error (404): CONSULT_NOT_FOUND: gone')
      return db.rows.splice(i, 1)[0]
    }),
    getAmendments: vi.fn(async (ids) => db.amendments.filter((a) => ids.includes(a.consultation_id))),
    amend: vi.fn(async (id, kind, body, reason) => {
      const row = { id: 'a' + (db.amendments.length + 1), consultation_id: id, kind, body, reason, author_name: 'Pharm. Ade', created_at: '2026-12-12T09:00:00Z' }
      db.amendments.push(row)
      return row
    }),
  }
  return repo
}

export function fakePatients({ patients = [], profiles = {} } = {}) {
  const state = { patients: [...patients], profiles: { ...profiles }, next: 1 }
  return {
    state,
    search: vi.fn(async (businessId, q) => {
      const term = String(q).toLowerCase()
      return state.patients
        .filter((p) => p.full_name.toLowerCase().includes(term) || String(p.phone || '').includes(term) || String(state.profiles[p.id]?.patient_no || '').toLowerCase() === term)
        .map((p) => ({ ...p, patient_no: state.profiles[p.id]?.patient_no || null }))
    }),
    getPatient: vi.fn(async (id) => state.patients.find((p) => p.id === id) || null),
    getProfile: vi.fn(async (id) => state.profiles[id] || null),
    ensureProfile: vi.fn(async (id) => {
      state.profiles[id] = state.profiles[id] || { client_id: id, patient_no: 'PT-0000' + state.next++, medical_conditions: [] }
      return state.profiles[id]
    }),
    updateProfile: vi.fn(async (id, fields) => {
      state.profiles[id] = { ...(state.profiles[id] || { client_id: id, patient_no: 'PT-0000' + state.next++ }), ...fields, updated_by_name: 'Pharm. Ade' }
      return state.profiles[id]
    }),
  }
}

// A consultation that can be signed: a type, the pharmacist's name and licence, and consent.
export function completeData(overrides = {}) {
  return {
    client_info: { full_name: 'Ada Obi', gender: 'Female' },
    type_of_consultation: { selected: ['otc_request'], other_text: '' },
    assessment: { problem: 'Mild headache', products: [] },
    charge: { enabled: false, fee_product_id: '', dispense_ref: '', sale_id: null },
    consent: { agreed: true, date: '2026-12-11', signature: '' },
    pharmacist: { name: 'Pharm. Ade', license: 'PCN/123', signature: '' },
    ...overrides,
  }
}

// Vital signs as carehub_20270309 keeps them: a session per visit with its readings; a replayed session id answers
// as recorded; readings are never changed, only marked entered in error once, with a reason.
export function fakeVitals({ sessions = [], patients = [] } = {}) {
  const db = { sessions: sessions.map((s) => ({ ...s, readings: (s.readings || []).map((r) => ({ session_id: s.id, measured_at: s.measured_at, ...r })) })), next: 1 }
  const withClient = (s) => ({ ...s, client: patients.find((p) => p.id === s.client_id) || null })
  return {
    db,
    listForPatient: vi.fn(async (clientId) => db.sessions.filter((s) => s.client_id === clientId)
      .sort((a, b) => new Date(b.measured_at) - new Date(a.measured_at)).map((s) => ({ ...s, readings: s.readings.map((r) => ({ ...r })) }))),
    recent: vi.fn(async () => db.sessions.map(withClient)),
    record: vi.fn(async ({ sessionId, clientId, measuredAt, readings, notes }) => {
      const existing = db.sessions.find((s) => s.id === sessionId)
      if (existing) return { ...existing, replayed: true }
      const session = {
        id: sessionId, client_id: clientId, business_id: 'biz', measured_at: measuredAt, source: 'reading', notes: notes || '', recorded_by_name: 'Pharm. Ade',
        readings: readings.map((r) => ({ id: 'r' + db.next++, session_id: sessionId, client_id: clientId, measured_at: measuredAt, label: '', unit: '', context: '', value2: null, ...r, value: Number(r.value), ...(r.value2 ? { value2: Number(r.value2) } : {}), voided_at: null })),
      }
      db.sessions.push(session)
      return { ...session, replayed: false }
    }),
    voidReading: vi.fn(async (id, reason) => {
      const r = db.sessions.flatMap((s) => s.readings).find((x) => x.id === id)
      if (!r) throw new Error('Supabase error (404): VITALS_NOT_FOUND: that reading was not found')
      if (r.voided_at) throw new Error('Supabase error (409): VITALS_VOIDED: already')
      Object.assign(r, { voided_at: '2026-12-12T10:30:00Z', voided_by_name: 'Pharm. Ade', void_reason: reason })
      return { ...r }
    }),
  }
}

// Follow-ups as carehub_20270309 keeps them: only a scheduled one moves, closes or is cancelled; a missed one can still
// be attended; missed only once due; the next follow-up is linked to the one it continues.
export function fakeFollowUps({ rows = [], patients = [], today = '2026-12-12' } = {}) {
  const db = { rows: rows.map((r) => ({ reschedule_count: 0, condition: '', findings: '', progress: '', outcome: '', note: '', due_time: null, created_at: '2026-12-01T09:00:00Z', ...r })) }
  const find = (id) => db.rows.find((r) => r.id === id)
  const withClient = (r) => ({ ...r, client: patients.find((p) => p.id === r.client_id) || null })
  const insert = (id, clientId, d) => {
    const row = { id, client_id: clientId, status: 'scheduled', reschedule_count: 0, condition: '', findings: '', progress: '', outcome: '', note: '', due_time: null, created_by_name: 'Pharm. Ade', created_at: today + 'T10:00:00Z', previous_follow_up_id: null, consultation_id: null, ...d }
    db.rows.push(row)
    return row
  }
  return {
    db,
    listForBusiness: vi.fn(async () => db.rows.map(withClient)),
    listForPatient: vi.fn(async (clientId) => db.rows.filter((r) => r.client_id === clientId).map(withClient)),
    schedule: vi.fn(async (id, clientId, details) => (find(id) ? { ...find(id), replayed: true } : { ...insert(id, clientId, details), replayed: false })),
    reschedule: vi.fn(async (id, date, time) => {
      const r = find(id)
      if (r.status !== 'scheduled') throw new Error('Supabase error (409): FOLLOWUP_CLOSED: only a scheduled follow-up can be moved')
      Object.assign(r, { due_date: date, due_time: time || null, reschedule_count: r.reschedule_count + 1 })
      return { ...r, replayed: false }
    }),
    recordOutcome: vi.fn(async (id, kind, details, { readings = null, next = null } = {}) => {
      const r = find(id)
      if (kind === 'attended' && !['scheduled', 'missed'].includes(r.status)) throw new Error('Supabase error (409): FOLLOWUP_CLOSED: closed')
      if (kind === 'missed' && r.status !== 'scheduled') throw new Error('Supabase error (409): FOLLOWUP_CLOSED: closed')
      if (kind === 'missed' && r.due_date > today) throw new Error('Supabase error (409): FOLLOWUP_NOT_DUE: not due')
      Object.assign(r, kind === 'attended'
        ? { status: 'attended', attended_at: details.attended_at, findings: details.findings, progress: details.progress, outcome: details.outcome, closed_by_name: 'Pharm. Ade' }
        : { status: 'missed', missed_at: today + 'T10:00:00Z', note: details.note, closed_by_name: 'Pharm. Ade' })
      if (next) { const { id: nextId, ...d } = next; insert(nextId, r.client_id, { ...d, previous_follow_up_id: r.id, consultation_id: r.consultation_id }) }
      return { ...r, replayed: false, next_follow_up_id: next?.id || null, vital_session_id: readings ? 'session' : null }
    }),
    cancel: vi.fn(async (id, reason) => {
      const r = find(id)
      if (r.status !== 'scheduled') throw new Error('Supabase error (409): FOLLOWUP_CLOSED: closed')
      Object.assign(r, { status: 'cancelled', cancelled_at: today + 'T10:00:00Z', note: reason, closed_by_name: 'Pharm. Ade' })
      return { ...r, replayed: false }
    }),
  }
}

// Treatment programmes as carehub_20270310 keeps them: a finite every-N-days programme is planned in full; Completed
// needs the confirmation and the attending staff member (named from the staff list); missed and withheld only once
// due; a recorded session never changes; a change needs the current revision.
export function fakeTreatments({ rows = [], patients = [], staff = [], today = '2026-12-12' } = {}) {
  const db = { rows: rows.map((r) => ({ sessions: [], changes: [], notes: [], revision: 1, status: 'active', times: [], kind: 'treatment', medication: '', dose: '', route: '', instructions: '', prescriber: '', condition: '', ...r })) }
  const find = (id) => db.rows.find((r) => r.id === id)
  const withClient = (r) => ({ ...r, client: patients.find((p) => p.id === r.client_id) || null })
  const err = (code, text) => new Error(`Supabase error (400): ${code}: ${text}`)
  return {
    db,
    listForBusiness: vi.fn(async () => db.rows.map(withClient)),
    listForPatient: vi.fn(async (clientId) => db.rows.filter((r) => r.client_id === clientId).map(withClient)),
    listStaff: vi.fn(async () => staff),
    create: vi.fn(async (id, clientId, d) => {
      if (find(id)) return { ...find(id), replayed: true }
      const total = d.ongoing ? null : d.total_sessions ?? null
      const slots = d.schedule === 'manual' ? [{ planned_date: d.start_date, planned_time: d.times?.[0] || null }] : planSlots(d.start_date, d.interval_days, d.times, total ?? 1)
      const row = { id, client_id: clientId, status: 'active', revision: 1, kind: d.kind, title: d.title, medication: d.medication || '', dose: d.dose || '', route: d.route || '',
        schedule: d.schedule, interval_days: d.interval_days ?? null, times: d.times || [], start_date: d.start_date, total_sessions: total, instructions: d.instructions || '',
        prescriber: d.prescriber || '', condition: d.condition || '', created_by_name: 'Pharm. Ade', changes: [{ id: id + '-c1', action: 'created', revision: 1 }], notes: [],
        sessions: slots.map((s, i) => ({ id: `${id}-s${i + 1}`, sequence: i + 1, origin: 'plan', status: 'scheduled', ...s })) }
      row.expected_end_date = total === null ? null : slots[slots.length - 1].planned_date
      db.rows.push(row)
      return { ...row, replayed: false }
    }),
    recordSession: vi.fn(async (sessionId, status, d) => {
      const p = db.rows.find((r) => r.sessions.some((s) => s.id === sessionId))
      const s = p.sessions.find((x) => x.id === sessionId)
      if (s.status !== 'scheduled') throw err('TREATMENT_SESSION_CLOSED', 'this session has already been recorded')
      if (status === 'completed' && !d.confirmed_performed) throw err('TREATMENT_UNCONFIRMED', 'confirm')
      if (['missed', 'withheld'].includes(status) && s.planned_date > today) throw err('TREATMENT_NOT_DUE', 'not due')
      const who = d.attending?.owner ? { attending_name: 'Kemi Ade', attending_is_owner: true } : d.attending ? { attending_name: staff.find((x) => x.id === d.attending.staff_id)?.full_name, attending_staff_id: d.attending.staff_id } : {}
      Object.assign(s, { status, ...d, ...who, recorded_by_name: 'Pharm. Ade', recorded_at: today + 'T10:00:00Z' })
      if (d.new_date) p.sessions.push({ id: d.replacement_id, sequence: p.sessions.length + 1, origin: 'replacement', status: 'scheduled', planned_date: d.new_date, planned_time: d.new_time || null })
      return { session: s, programme: { ...p }, replayed: false }
    }),
    scheduleSession: vi.fn(async (id, programmeId, date, time) => {
      const p = find(programmeId)
      const session = { id, sequence: p.sessions.length + 1, origin: 'added', status: 'scheduled', planned_date: date, planned_time: time || null }
      p.sessions.push(session)
      return { session, programme: { ...p }, replayed: false }
    }),
    change: vi.fn(async (programmeId, revision, action, details, reason) => {
      const p = find(programmeId)
      if (revision !== p.revision) throw err('TREATMENT_STALE', 'changed since you opened it')
      p.revision += 1
      if (action === 'discontinue' || action === 'complete') {
        Object.assign(p, { status: action === 'complete' ? 'completed' : 'discontinued', outcome: reason, closed_by_name: 'Pharm. Ade', closed_at: today + 'T10:00:00Z' })
        p.sessions.filter((s) => s.status === 'scheduled').forEach((s) => Object.assign(s, { status: 'cancelled', reason: action === 'complete' ? 'Programme completed' : 'Programme discontinued' }))
      }
      if (action === 'extend' && details.add_sessions) p.total_sessions += details.add_sessions
      if (action === 'modify') Object.assign(p, details)
      p.changes.push({ id: `${programmeId}-c${p.revision}`, action: { modify: 'modified', extend: 'extended', discontinue: 'discontinued', complete: 'completed' }[action], revision: p.revision, reason, after: details, before: {} })
      return { ...p }
    }),
    addNote: vi.fn(async (id, sessionId, kind, body, reason) => {
      const p = db.rows.find((r) => r.sessions.some((s) => s.id === sessionId))
      const n = { id, session_id: sessionId, kind, body, reason, author_name: 'Pharm. Ade', created_at: today + 'T10:00:00Z' }
      p.notes.push(n)
      return { ...n, replayed: false }
    }),
  }
}
