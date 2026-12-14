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

// Medicines and clinical medication records as carehub_20270311 keeps them: a change needs the current revision and
// is kept with what it was and became; a stopped medicine is final; drug-related problems and interventions are open
// until their outcome is recorded, once; notes sit beside a record.
export function fakeMedications({ medications = [], entries = [], patients = [], adrReports = [], today = '2026-12-12' } = {}) {
  const db = {
    medications: medications.map((m) => ({ status: 'active', revision: 1, source: 'reported', changes: [], strength: '', dose: '', frequency: '', route: '', duration: '', prescriber: '', indication: '', ...m })),
    entries: entries.map((e) => ({ status: ['drp', 'intervention'].includes(e.kind) ? 'open' : 'recorded', medication_ids: [], details: {}, notes: [], entry_date: today, created_at: today + 'T09:00:00Z', ...e })),
  }
  const err = (code, text) => new Error(`Supabase error (400): ${code}: ${text}`)
  const withClient = (e) => ({ ...e, client: patients.find((p) => p.id === e.client_id) || null })
  const KEYS = ['strength', 'dose', 'frequency', 'route', 'duration', 'prescriber', 'indication']
  return {
    db,
    listForPatient: vi.fn(async (clientId) => ({
      medications: db.medications.filter((m) => m.client_id === clientId).map((m) => ({ ...m, changes: [...m.changes] })),
      entries: db.entries.filter((e) => e.client_id === clientId).map((e) => ({ ...e, notes: [...e.notes] })),
    })),
    listOpenEntries: vi.fn(async () => db.entries.filter((e) => e.status === 'open').map(withClient)),
    listAdrReports: vi.fn(async () => adrReports),
    start: vi.fn(async (id, clientId, d) => {
      const found = db.medications.find((m) => m.id === id)
      if (found) return { ...found, replayed: true }
      if (d.consultation_row_id && db.medications.some((m) => m.consultation_id === d.consultation_id && m.consultation_row_id === d.consultation_row_id)) {
        throw err('MEDICATION_LINK', 'this consultation medicine is already on the list')
      }
      const m = { id, client_id: clientId, status: 'active', revision: 1, ...Object.fromEntries(KEYS.map((k) => [k, ''])), ...d,
        created_by_name: 'Pharm. Ade', changes: [{ id: id + '-c1', action: 'started', revision: 1, effective_date: d.start_date, author_name: 'Pharm. Ade', created_at: today + 'T10:00:00Z' }] }
      db.medications.push(m)
      return { ...m, replayed: false }
    }),
    change: vi.fn(async (id, revision, action, details, reason) => {
      const m = db.medications.find((x) => x.id === id)
      if (!m) throw err('MEDICATION_NOT_FOUND', 'not found')
      if (m.status !== 'active') throw err('MEDICATION_STOPPED', 'stopped')
      if (revision !== m.revision) throw err('MEDICATION_STALE', 'changed since you opened it')
      m.revision += 1
      if (action === 'stop') {
        Object.assign(m, { status: 'stopped', stop_date: details.stop_date || today, stop_reason: reason })
        m.changes.push({ id: `${id}-c${m.revision}`, action: 'stopped', revision: m.revision, effective_date: m.stop_date, reason, author_name: 'Pharm. Ade', created_at: today + 'T10:00:00Z' })
      } else {
        const before = {}, after = {}
        for (const k of KEYS) if (k in details) { before[k] = m[k]; after[k] = details[k]; m[k] = details[k] }
        m.changes.push({ id: `${id}-c${m.revision}`, action: 'modified', revision: m.revision, effective_date: details.effective_date || today, before, after, reason, author_name: 'Pharm. Ade', created_at: today + 'T10:00:00Z' })
      }
      return { ...m }
    }),
    record: vi.fn(async (id, clientId, kind, d) => {
      const found = db.entries.find((e) => e.id === id)
      if (found) return { ...found, replayed: true }
      const { summary, entry_date, medication_ids, consultation_id, programme_id, adr_report_id, ...details } = d
      const e = { id, client_id: clientId, kind, summary, entry_date: entry_date || today, medication_ids: medication_ids || [], consultation_id: consultation_id || null,
        programme_id: programme_id || null, adr_report_id: adr_report_id || null, details, status: ['drp', 'intervention'].includes(kind) ? 'open' : 'recorded',
        notes: [], author_name: 'Pharm. Ade', created_at: today + 'T10:00:00Z' }
      db.entries.push(e)
      return { ...e, replayed: false }
    }),
    close: vi.fn(async (entryId, outcome, detail) => {
      const e = db.entries.find((x) => x.id === entryId)
      if (e.status !== 'open') throw err('MEDICATION_ENTRY_CLOSED', 'already recorded')
      Object.assign(e, { status: 'closed', outcome, outcome_detail: detail, outcome_by_name: 'Pharm. Ade', outcome_at: today + 'T11:00:00Z' })
      return { ...e, replayed: false }
    }),
    addNote: vi.fn(async (id, entryId, kind, body, reason) => {
      const n = { id, entry_id: entryId, kind, body, reason, author_name: 'Pharm. Ade', created_at: today + 'T12:00:00Z' }
      db.entries.find((e) => e.id === entryId).notes.push(n)
      return { ...n, replayed: false }
    }),
  }
}

// Chronic disease management (carehub_20270312) in memory. vitals: a fakeVitals whose sessions receive the readings
// saved with a condition or a review, as the database writes them as vital signs.
export function fakeChronic({ conditions = [], patients = [], vitals = null, today = '2026-12-14' } = {}) {
  const db = {
    conditions: conditions.map((c) => ({ condition_label: '', diagnosed_date: null, diagnosed_by: '', baseline_notes: '', baseline_session_id: null, status: 'active',
      targets: {}, monitoring: '', goals: '', review_interval_days: 30, last_review_date: null, last_control: '', revision: 1, created_by_name: 'Pharm. Ade',
      created_at: today + 'T09:00:00Z', updated_at: today + 'T09:00:00Z', changes: [{ id: c.id + '-c1', action: 'created', revision: 1, author_name: 'Pharm. Ade', created_at: today + 'T09:00:00Z' }],
      reviews: [], ...c })),
  }
  const err = (code, text) => new Error(`Supabase error (400): ${code}: ${text}`)
  const withClient = (c) => ({ ...c, client: patients.find((p) => p.id === c.client_id) || null })
  const copy = (c) => ({ ...c, changes: [...c.changes], reviews: c.reviews.map((r) => ({ ...r, notes: [...r.notes] })) })
  const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
  const saveReadings = (clientId, d) => {
    if (!d.readings?.length) return null
    if (vitals) {
      vitals.db.sessions.push({ id: d.vital_session_id, client_id: clientId, measured_at: today + 'T10:00:00Z', source: 'reading', notes: 'Recorded at a chronic care visit',
        readings: d.readings.map((r, i) => ({ id: `${d.vital_session_id}-${i}`, session_id: d.vital_session_id, measured_at: today + 'T10:00:00Z', label: '', unit: '', context: '', value2: null,
          ...r, value: Number(r.value), ...(r.value2 ? { value2: Number(r.value2) } : {}), voided_at: null })) })
    }
    return d.vital_session_id
  }
  const PLAN = ['condition_label', 'diagnosed_date', 'diagnosed_by', 'targets', 'monitoring', 'review_interval_days', 'next_review_date', 'goals']
  return {
    db,
    listForPatient: vi.fn(async (clientId) => db.conditions.filter((c) => c.client_id === clientId).map(copy)),
    listDue: vi.fn(async (_biz, until) => db.conditions.filter((c) => c.status !== 'resolved' && c.next_review_date <= until).map(withClient)),
    record: vi.fn(async (id, clientId, d) => {
      const found = db.conditions.find((c) => c.id === id)
      if (found) return { ...copy(found), replayed: true }
      if (db.conditions.some((c) => c.client_id === clientId && c.status !== 'resolved' && c.condition === d.condition
        && (c.condition_label || '').toLowerCase() === (d.condition_label || '').toLowerCase())) throw err('CHRONIC_DUPLICATE', 'already on the list')
      const { readings: _r, vital_session_id: _s, ...rest } = d
      const c = { id, client_id: clientId, condition_label: '', diagnosed_date: null, diagnosed_by: '', baseline_notes: '', targets: {}, monitoring: '', goals: '', ...rest,
        status: 'active', revision: 1, last_review_date: null, last_control: '', next_review_date: d.next_review_date || addDays(today, d.review_interval_days),
        baseline_session_id: saveReadings(clientId, d), created_by_name: 'Pharm. Ade', created_at: today + 'T10:00:00Z', updated_at: today + 'T10:00:00Z',
        changes: [{ id: id + '-c1', action: 'created', revision: 1, author_name: 'Pharm. Ade', created_at: today + 'T10:00:00Z' }], reviews: [] }
      db.conditions.push(c)
      return { ...copy(c), replayed: false }
    }),
    change: vi.fn(async (id, revision, action, details, reason) => {
      const c = db.conditions.find((x) => x.id === id)
      if (!c) throw err('CHRONIC_NOT_FOUND', 'not found')
      if (revision !== c.revision) throw err('CHRONIC_STALE', 'changed since you opened it')
      if (action === 'plan' && c.status === 'resolved') throw err('CHRONIC_RESOLVED', 'resolved')
      const before = {}, after = {}
      for (const k of action === 'plan' ? PLAN : ['status']) if (k in details) { before[k] = c[k]; after[k] = details[k]; c[k] = details[k] }
      c.revision += 1
      c.changes.push({ id: `${id}-c${c.revision}`, action: action === 'plan' ? 'plan_changed' : 'status_changed', revision: c.revision, before, after, reason,
        author_name: 'Pharm. Ade', created_at: today + 'T11:00:00Z' })
      return copy(c)
    }),
    review: vi.fn(async (id, conditionId, d) => {
      const c = db.conditions.find((x) => x.id === conditionId)
      const found = c?.reviews.find((r) => r.id === id)
      if (found) return { ...found, replayed: true }
      if (c.status === 'resolved') throw err('CHRONIC_RESOLVED', 'resolved')
      const { readings: _r, vital_session_id: _s, ...rest } = d
      const r = { id, condition_id: conditionId, client_id: c.client_id, review_date: today, adherence: '', symptoms: '', lifestyle: '', education: '', interventions: '',
        medication_entry_ids: [], referral_to: '', referral_reason: '', outcome: '', ...rest, vital_session_id: saveReadings(c.client_id, d),
        next_review_date: d.next_review_date || addDays(d.review_date || today, c.review_interval_days), notes: [], author_name: 'Pharm. Ade', created_at: today + 'T12:00:00Z' }
      c.reviews.push(r)
      if (!c.last_review_date || r.review_date >= c.last_review_date) Object.assign(c, { last_review_date: r.review_date, last_control: r.control, next_review_date: r.next_review_date })
      return { ...r, replayed: false }
    }),
    addNote: vi.fn(async (id, reviewId, kind, body, reason) => {
      const r = db.conditions.flatMap((c) => c.reviews).find((x) => x.id === reviewId)
      const n = { id, review_id: reviewId, kind, body, reason, author_name: 'Pharm. Ade', created_at: today + 'T13:00:00Z' }
      r.notes.push(n)
      return { ...n, replayed: false }
    }),
  }
}

// The audit of clinical reports (log_clinical_report): every call recorded, and a failure can be switched on to
// show that no report is shown when its production could not be recorded.
export function fakeReports({ fail = null } = {}) {
  const state = { fail, logged: [] }
  return {
    state,
    log: vi.fn(async (clientId, action, scope) => {
      if (state.fail) throw new Error(state.fail)
      state.logged.push({ clientId, action, scope })
      return { logged: true, action }
    }),
  }
}

// The PDF and device actions of DocumentPreview: no real PDF, file picker, share sheet or window.
export function fakePreviewActions({ canShare = true, save = 'saved', share = 'shared', print = 'opened' } = {}) {
  return {
    createPdf: vi.fn(async () => new Blob(['%PDF-1.7'], { type: 'application/pdf' })),
    save: vi.fn(async () => save),
    share: vi.fn(async () => share),
    print: vi.fn(() => print),
    canShare: vi.fn(() => canShare),
  }
}
