// saveCompanySelection (services.js): what the ADR form does when a product's company is saved. The selection is
// checked, created, and a company entered by hand gets its reviewer-only contact (carehub_20270422). Nothing is
// reported as saved that was not, and an empty contact field never erases a contact given before.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { saveCompanySelection } from './services.js'

const REPORT = '11111111-1111-4111-8111-111111111111'
const PRODUCT = '22222222-2222-4222-8222-222222222222'
const ACME = '33333333-3333-4333-8333-333333333333'
const sel = (over) => ({ kind: 'unknown', businessId: '', businessName: '', candidateName: '', candidateEmail: '', ...over })
function repo(over = {}) {
  return {
    createProductRoute: vi.fn(async ({ kind }) => ({ route_id: 'rt1', selection_kind: kind, status: 'pending' })),
    setCandidateContact: vi.fn(async () => ({ route_id: 'rt1', contact_provided: true })),
    ...over,
  }
}
const save = (repository, selection) => saveCompanySelection({ repository, reportId: REPORT, productId: PRODUCT, selection })

let warn
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => warn.mockRestore())

describe('saveCompanySelection', () => {
  it('a registered company: created with its id only, and told when it is sent', async () => {
    const r = repo()
    const out = await save(r, sel({ kind: 'verified', businessId: ACME, businessName: 'Acme Pharma Ltd', candidateEmail: 'ignored@x.com' }))
    expect(r.createProductRoute).toHaveBeenCalledWith({ reportId: REPORT, productId: PRODUCT, kind: 'verified', businessId: ACME, candidateName: null })
    expect(r.setCandidateContact).not.toHaveBeenCalled()
    expect(out).toMatchObject({ ok: true, type: 'success', message: 'Company saved. The report goes to Acme Pharma Ltd when you submit it' })
  })

  it('a company entered by hand: the name exactly as typed, then its contact for the reviewer', async () => {
    const r = repo()
    const out = await save(r, sel({ kind: 'unverified_candidate', candidateName: '  Acme  Pharm (Nig.) ', candidateEmail: ' pv@acme.com ' }))
    expect(r.createProductRoute).toHaveBeenCalledWith({ reportId: REPORT, productId: PRODUCT, kind: 'unverified_candidate', businessId: null, candidateName: '  Acme  Pharm (Nig.) ' })
    expect(r.setCandidateContact).toHaveBeenCalledWith('rt1', 'pv@acme.com')
    expect(out).toMatchObject({ ok: true, type: 'success', message: 'Company saved. A CareHub reviewer confirms the company before anyone receives the report.' })
  })

  it('an empty contact sends nothing, so a contact given before is kept', async () => {
    const r = repo()
    expect((await save(r, sel({ kind: 'unverified_candidate', candidateName: 'Acme Pharm' }))).ok).toBe(true)
    expect(r.setCandidateContact).not.toHaveBeenCalled()
  })

  it('refuses an invalid contact or selection before anything is created', async () => {
    const r = repo()
    expect(await save(r, sel({ kind: 'unverified_candidate', candidateName: 'Acme', candidateEmail: 'pv@acme' }))).toEqual({ ok: false, error: 'Enter the company’s e-mail address, for example safety@company.com' })
    expect(await save(r, sel({ kind: 'unverified_candidate', candidateName: '  ' }))).toMatchObject({ ok: false, error: expect.stringMatching(/company name/) })
    expect(await save(r, sel({ kind: 'verified', businessId: 'not-a-uuid' }))).toMatchObject({ ok: false })
    expect(r.createProductRoute).not.toHaveBeenCalled()
  })

  it('a failed save says so and saves no contact', async () => {
    const r = repo({ createProductRoute: vi.fn(async () => { throw new Error('network down') }) })
    expect(await save(r, sel({ kind: 'unverified_candidate', candidateName: 'Acme', candidateEmail: 'pv@acme.com' })))
      .toEqual({ ok: false, error: 'Could not save the company selection. Check the values and try again' })
    expect(r.setCandidateContact).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('[adr] company selection not saved', 'network down')
  })

  it('the company is saved but its contact is not: a warning that says which', async () => {
    const missing = repo({ setCandidateContact: vi.fn(async () => { throw new Error('Could not find the function public.set_adr_route_candidate_contact') }) })
    expect(await save(missing, sel({ kind: 'unverified_candidate', candidateName: 'Acme', candidateEmail: 'pv@acme.com' })))
      .toMatchObject({ ok: true, type: 'warning', message: expect.stringMatching(/The contact e-mail is not kept yet on this system\.$/) })
    const refused = repo({ setCandidateContact: vi.fn(async () => { throw new Error('A contact can be given only for a company entered by hand that is still awaiting verification') }) })
    expect(await save(refused, sel({ kind: 'unverified_candidate', candidateName: 'Acme', candidateEmail: 'pv@acme.com' })))
      .toMatchObject({ ok: true, type: 'warning', message: expect.stringMatching(/The contact e-mail could not be saved; try again\.$/) })
  })

  it('"I don\'t know" carries no company', async () => {
    const r = repo()
    expect(await save(r, sel({ kind: 'unknown', candidateName: 'left over' }))).toMatchObject({ ok: true, message: 'Company selection saved' })
    expect(r.createProductRoute).toHaveBeenCalledWith({ reportId: REPORT, productId: PRODUCT, kind: 'unknown', businessId: null, candidateName: null })
  })
})
