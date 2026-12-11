import { vi } from 'vitest'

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
      return { id, status: 'signed', revision: row.revision, signed_by_name: 'Pharm. Ade', patient_no: 'PT-00001' }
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
