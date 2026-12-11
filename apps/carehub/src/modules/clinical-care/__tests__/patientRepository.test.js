import { describe, it, expect } from 'vitest'
import { createPatientRepository, cleanSearchTerm, patientNoDigits } from '../repositories/index.js'

// A transport that records each path and answers by table.
function recording(answers = {}) {
  const calls = []
  const request = async (path, opts = {}) => {
    calls.push({ path, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : undefined })
    const table = path.split('?')[0]
    const answer = answers[table]
    return typeof answer === 'function' ? answer(path) : answer ?? []
  }
  return { calls, request }
}

describe('patient search terms', () => {
  it('drops characters that would change a PostgREST filter', () => {
    expect(cleanSearchTerm('Obi (Jr), "Ada"*%:\\')).toBe('Obi Jr Ada')
    expect(cleanSearchTerm('  Ada   Obi ')).toBe('Ada Obi')
  })

  it('reads a Patient ID in any of the ways it is typed', () => {
    expect(patientNoDigits('PT-00012')).toBe('12')
    expect(patientNoDigits('pt12')).toBe('12')
    expect(patientNoDigits('00012')).toBe('12')
    expect(patientNoDigits('Ada')).toBeNull()
  })
})

describe('patientRepository', () => {
  it('searches by name or phone within the business, leaving merged duplicates out', async () => {
    const { calls, request } = recording({ clients: [{ id: 'c1', full_name: 'Ada Obi', phone: '0803', profile: [{ patient_no: 'PT-00001' }] }] })
    const repo = createPatientRepository({ request })
    const rows = await repo.search('biz', 'Ada')
    expect(rows).toEqual([{ id: 'c1', full_name: 'Ada Obi', phone: '0803', patient_no: 'PT-00001' }])
    expect(calls).toHaveLength(1)
    expect(calls[0].path).toContain('clients?business_id=eq.biz&merged_into_client_id=is.null')
    expect(calls[0].path).toContain('&or=(full_name.ilike.*Ada*,phone.ilike.*Ada*)')
  })

  it('also searches Patient IDs when the term is one, and lists each patient once', async () => {
    const { calls, request } = recording({
      clients: [{ id: 'c1', full_name: 'Ada Obi', phone: '00012345', profile: null }],
      pharmacy_patient_profiles: [
        { patient_no: 'PT-00012', client: { id: 'c1', full_name: 'Ada Obi', phone: '00012345', merged_into_client_id: null } },
        { patient_no: 'PT-00120', client: { id: 'c9', full_name: 'Merged Away', merged_into_client_id: 'c1' } },
      ],
    })
    const rows = await createPatientRepository({ request }).search('biz', 'PT-00012')
    expect(rows).toEqual([{ id: 'c1', full_name: 'Ada Obi', phone: '00012345', patient_no: 'PT-00012' }])
    expect(calls.find((c) => c.path.startsWith('pharmacy_patient_profiles')).path).toContain('business_id=eq.biz&patient_no=ilike.*12*')
  })

  it('does not search on a single letter', async () => {
    const { calls, request } = recording()
    expect(await createPatientRepository({ request }).search('biz', 'A')).toEqual([])
    expect(calls).toHaveLength(0)
  })

  it('reads a patient within the business, and their profile or null', async () => {
    const { calls, request } = recording({ clients: [{ id: 'c1' }], pharmacy_patient_profiles: [] })
    const repo = createPatientRepository({ request })
    expect(await repo.getPatient('c1', 'biz')).toEqual({ id: 'c1' })
    expect(calls[0].path).toContain('clients?id=eq.c1&business_id=eq.biz')
    expect(await repo.getProfile('c1')).toBeNull()
  })

  it('writes the profile only through the database functions', async () => {
    const { calls, request } = recording({ 'rpc/ensure_pharmacy_patient_profile': { patient_no: 'PT-00003' }, 'rpc/update_pharmacy_patient_profile': { blood_group: 'O+' } })
    const repo = createPatientRepository({ request })
    expect(await repo.ensureProfile('c1')).toEqual({ patient_no: 'PT-00003' })
    await repo.updateProfile('c1', { blood_group: 'O+' })
    expect(calls).toEqual([
      { path: 'rpc/ensure_pharmacy_patient_profile', method: 'POST', body: { p_client_id: 'c1' } },
      { path: 'rpc/update_pharmacy_patient_profile', method: 'POST', body: { p_client_id: 'c1', p_profile: { blood_group: 'O+' } } },
    ])
  })
})
