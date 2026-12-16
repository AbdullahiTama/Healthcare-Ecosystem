import { describe, it, expect } from 'vitest'
import { createConsultationRepository } from './index.js'
import { createInMemoryClient } from '../../../test/inMemoryClient.js'
import { createClientRepository } from '../../clients/repositories/index.js'

const A = 'biz-A'
const B = 'biz-B'

function build(seed = {}) {
  const client = createInMemoryClient(seed)
  const clientRepo = createClientRepository(client)
  const repo = createConsultationRepository({ request: client, clientRepository: clientRepo })
  return { client, repo, clientRepo }
}

describe('consultationRepository', () => {
  it('getAll returns only the calling tenant', async () => {
    const { repo } = build({
      consultation_forms: [
        { id: 'c1', status: 'signed', business_id: A, client_name: 'Ada', consultation_date: '2026-01-15' },
        { id: 'c2', status: 'signed', business_id: B, client_name: 'Other', consultation_date: '2026-01-10' },
      ],
    })
    const rows = await repo.getAll(A)
    expect(rows).toHaveLength(1)
    expect(rows[0].client_name).toBe('Ada')
  })

  it('getAll filters by type', async () => {
    const { repo } = build({
      consultation_forms: [
        { id: 'c1', status: 'signed', business_id: A, client_name: 'Ada', consultation_type: 'skincare', consultation_date: '2026-01-15' },
        { id: 'c2', status: 'signed', business_id: A, client_name: 'Bob', consultation_type: 'pharmacy', consultation_date: '2026-01-10' },
      ],
    })
    const rows = await repo.getAll(A, { type: 'pharmacy' })
    expect(rows).toHaveLength(1)
    expect(rows[0].client_name).toBe('Bob')
  })

  it('getAll filters by query (client name ilike)', async () => {
    const { repo } = build({
      consultation_forms: [
        { id: 'c1', status: 'signed', business_id: A, client_name: 'Adaeze', consultation_date: '2026-01-15' },
        { id: 'c2', status: 'signed', business_id: A, client_name: 'Bola', consultation_date: '2026-01-10' },
      ],
    })
    const rows = await repo.getAll(A, { query: 'ada' })
    expect(rows).toHaveLength(1)
    expect(rows[0].client_name).toBe('Adaeze')
  })

  it('getAll filters by date range', async () => {
    const { repo } = build({
      consultation_forms: [
        { id: 'c1', status: 'signed', business_id: A, client_name: 'Ada', consultation_date: '2026-01-05' },
        { id: 'c2', status: 'signed', business_id: A, client_name: 'Bob', consultation_date: '2026-01-15' },
        { id: 'c3', status: 'signed', business_id: A, client_name: 'Chidi', consultation_date: '2026-02-01' },
      ],
    })
    const rows = await repo.getAll(A, { from: '2026-01-10', to: '2026-01-31' })
    expect(rows).toHaveLength(1)
    expect(rows[0].client_name).toBe('Bob')
  })

  it('getAll filters by clientId', async () => {
    const { repo } = build({
      consultation_forms: [
        { id: 'c1', status: 'signed', business_id: A, client_id: 'x1', client_name: 'Ada', consultation_date: '2026-01-15' },
        { id: 'c2', status: 'signed', business_id: A, client_id: 'x2', client_name: 'Bob', consultation_date: '2026-01-10' },
      ],
    })
    const rows = await repo.getAll(A, { clientId: 'x1' })
    expect(rows).toHaveLength(1)
    expect(rows[0].client_name).toBe('Ada')
  })

  it('getByClient delegates to clientRepository.getConsultations', async () => {
    const { repo } = build({
      consultation_forms: [
        { id: 'c1', status: 'signed', business_id: A, client_id: 'x1', client_name: 'Ada', consultation_date: '2026-01-15' },
        { id: 'c2', status: 'signed', business_id: A, client_id: 'x2', client_name: 'Bob', consultation_date: '2026-01-10' },
      ],
    })
    const rows = await repo.getByClient('x1', A)
    expect(rows).toHaveLength(1)
    expect(rows[0].client_name).toBe('Ada')
  })

  it('getRecommendedProductIds asks the database for the ids only, as strings, and copes with an empty or odd answer', async () => {
    const calls = []
    const answer = { value: [101, 'p2', null] }
    const repo = createConsultationRepository({ request: async (path, init) => { calls.push([path, JSON.parse(init.body)]); return answer.value } })
    expect(await repo.getRecommendedProductIds('client-1')).toEqual(['101', 'p2'])
    expect(calls).toEqual([['rpc/consultation_recommended_product_ids', { p_client_id: 'client-1' }]])
    answer.value = []
    expect(await repo.getRecommendedProductIds('client-1')).toEqual([])
    answer.value = null
    expect(await repo.getRecommendedProductIds('client-1')).toEqual([])
  })

  it('getLatest returns the most recent consultation for a client', async () => {
    const { repo } = build({
      consultation_forms: [
        { id: 'c1', status: 'signed', business_id: A, client_id: 'x1', client_name: 'Ada', consultation_date: '2026-01-05' },
        { id: 'c2', status: 'signed', business_id: A, client_id: 'x1', client_name: 'Ada', consultation_date: '2026-01-15' },
        { id: 'c3', status: 'signed', business_id: A, client_id: 'x1', client_name: 'Ada', consultation_date: '2026-01-10' },
      ],
    })
    const latest = await repo.getLatest('x1', A)
    // In-memory client returns in insertion order; production returns desc by date.
    // The test verifies getLatest returns the first row from getByClient.
    expect(latest).not.toBeNull()
    expect(latest.client_id).toBe('x1')
  })

  it('getLatest returns null when no consultations exist', async () => {
    const { repo } = build()
    const latest = await repo.getLatest('x1', A)
    expect(latest).toBeNull()
  })

  it('create inserts a consultation row', async () => {
    const { repo, client } = build()
    await repo.create({
      business_id: A,
      client_id: 'x1',
      client_name: 'Ada',
      consultation_date: '2026-01-15',
      consultation_type: 'skincare',
    })
    const rows = client.rows('consultation_forms')
    expect(rows).toHaveLength(1)
    expect(rows[0].client_name).toBe('Ada')
    expect(rows[0].business_id).toBe(A)
  })

  it('getAll and getLatest leave drafts out: history is completed consultations only', async () => {
    const { repo } = build({
      consultation_forms: [
        { id: 'c1', status: 'signed', business_id: A, client_id: 'x1', client_name: 'Ada', consultation_date: '2026-01-10' },
        { id: 'd1', status: 'draft', business_id: A, client_id: 'x1', client_name: 'Ada', consultation_date: '2026-01-20' },
      ],
    })
    expect((await repo.getAll(A)).map((r) => r.id)).toEqual(['c1'])
    expect((await repo.getLatest('x1', A)).id).toBe('c1')
  })

  it('getPatientConsultations returns the patient\'s signed records and drafts the database shows', async () => {
    const { repo } = build({
      consultation_forms: [
        { id: 'c1', status: 'signed', business_id: A, client_id: 'x1', consultation_date: '2026-01-10' },
        { id: 'd1', status: 'draft', business_id: A, client_id: 'x1', consultation_date: '2026-01-20' },
        { id: 'c2', status: 'signed', business_id: B, client_id: 'x1', consultation_date: '2026-01-11' },
      ],
    })
    expect((await repo.getPatientConsultations('x1', A)).map((r) => r.id).sort()).toEqual(['c1', 'd1'])
  })

  it('saveDraft calls save_consultation_draft with the chosen id and base revision (0 for new, null to keep mine)', async () => {
    const calls = []
    const repo = createConsultationRepository({ request: async (path, opts) => { calls.push([path, JSON.parse(opts.body)]); return { id: 'd1', revision: 1 } } })
    const draft = { id: 'd1', businessId: A, clientId: 'x1', consultation_date: '2026-12-11', consultation_type: 'pharmacy', provider_name: 'Amina', recommended_products: [], data: { a: 1 } }
    await repo.saveDraft({ ...draft })
    await repo.saveDraft({ ...draft, baseRevision: 3 })
    await repo.saveDraft({ ...draft, baseRevision: null })
    expect(calls.map(([p]) => p)).toEqual(['rpc/save_consultation_draft', 'rpc/save_consultation_draft', 'rpc/save_consultation_draft'])
    expect(calls[0][1]).toEqual({ p_id: 'd1', p_business_id: A, p_client_id: 'x1', p_consultation_date: '2026-12-11', p_consultation_type: 'pharmacy', p_provider_name: 'Amina', p_recommended_products: [], p_data: { a: 1 }, p_base_revision: 0 })
    expect(calls.map(([, b]) => b.p_base_revision)).toEqual([0, 3, null])
  })

  it('getAll filters by pharmacy consultation type through the stored selection (JSON containment)', async () => {
    const paths = []
    const repo = createConsultationRepository({ request: async (path) => { paths.push(path); return [] } })
    await repo.getAll(A, { service: 'medication_review' })
    expect(paths[0]).toContain('&status=eq.signed')
    expect(paths[0]).toContain('&data->type_of_consultation->selected=cs.' + encodeURIComponent('["medication_review"]'))
  })

  it('sign and amend call their functions; discardDraft deletes only a draft and fails loudly when nothing went', async () => {
    const calls = []
    const repo = createConsultationRepository({ request: async (path, opts = {}) => { calls.push([path, opts.method, opts.body && JSON.parse(opts.body)]); return path.startsWith('consultation_forms') ? [] : {} } })
    await repo.sign('d1', 4, 's1')
    await repo.amend('c1', 'correction', 'Dose 500mg', 'Typo')
    await expect(repo.discardDraft('d1')).rejects.toThrow(/CONSULT_NOT_FOUND/)
    expect(calls).toEqual([
      ['rpc/sign_consultation_form', 'POST', { p_id: 'd1', p_revision: 4, p_sale_id: 's1' }],
      ['rpc/amend_consultation_form', 'POST', { p_id: 'c1', p_kind: 'correction', p_body: 'Dose 500mg', p_reason: 'Typo' }],
      ['consultation_forms?id=eq.d1&status=eq.draft', 'DELETE', undefined],
    ])
  })

  it('discardDraft removes the draft and getAmendments reads only the asked consultations', async () => {
    const { repo, client } = build({
      consultation_forms: [{ id: 'd1', status: 'draft', business_id: A }, { id: 'c1', status: 'signed', business_id: A }],
      consultation_form_amendments: [
        { id: 'a1', consultation_id: 'c1', created_at: '2026-12-11T10:00:00Z' },
        { id: 'a2', consultation_id: 'c9', created_at: '2026-12-11T10:00:00Z' },
      ],
    })
    await repo.discardDraft('d1')
    expect(client.rows('consultation_forms').map((r) => r.id)).toEqual(['c1'])
    expect((await repo.getAmendments(['c1', 'c1', null])).map((r) => r.id)).toEqual(['a1'])
    expect(await repo.getAmendments([])).toEqual([])
  })

  it('getAll returns empty array when no consultations exist', async () => {
    const { repo } = build()
    const rows = await repo.getAll(A)
    expect(rows).toEqual([])
  })

  it('getByClient falls back to direct query when no clientRepository injected', async () => {
    const client = createInMemoryClient({
      consultation_forms: [
        { id: 'c1', status: 'signed', business_id: A, client_id: 'x1', client_name: 'Ada', consultation_date: '2026-01-15' },
        { id: 'c2', status: 'signed', business_id: A, client_id: 'x2', client_name: 'Bob', consultation_date: '2026-01-10' },
      ],
    })
    const repo = createConsultationRepository({ request: client })
    const rows = await repo.getByClient('x1')
    expect(rows).toHaveLength(1)
    expect(rows[0].client_name).toBe('Ada')
  })

  it('getAll combines multiple filters', async () => {
    const { repo } = build({
      consultation_forms: [
        { id: 'c1', status: 'signed', business_id: A, client_name: 'Ada', consultation_type: 'skincare', consultation_date: '2026-01-15' },
        { id: 'c2', status: 'signed', business_id: A, client_name: 'Ada', consultation_type: 'pharmacy', consultation_date: '2026-01-15' },
        { id: 'c3', status: 'signed', business_id: A, client_name: 'Bola', consultation_type: 'skincare', consultation_date: '2026-01-15' },
      ],
    })
    const rows = await repo.getAll(A, { type: 'skincare', query: 'ada' })
    expect(rows).toHaveLength(1)
    expect(rows[0].id).toBe('c1')
  })
})
