import { describe, it, expect, vi, afterEach } from 'vitest'
import { validateTransferNotice } from './BankTransferNotice'

afterEach(() => { vi.useRealTimers() })

describe('validateTransferNotice', () => {
  const ok = { months: '1', amount: '15000', reference: 'TRF-123', paidOn: '2026-01-05' }
  it('accepts a complete notice', () => { expect(validateTransferNotice(ok)).toEqual({}) })
  it('needs a whole positive amount', () => {
    expect(validateTransferNotice({ ...ok, amount: '0' }).amount).toBeTruthy()
    expect(validateTransferNotice({ ...ok, amount: '10.5' }).amount).toBeTruthy()
  })
  it('needs a reference of 3–80 characters and a past date', () => {
    expect(validateTransferNotice({ ...ok, reference: 'ab' }).reference).toBeTruthy()
    expect(validateTransferNotice({ ...ok, paidOn: '' }).paidOn).toBeTruthy()
    expect(validateTransferNotice({ ...ok, paidOn: '2999-01-01' }).paidOn).toBeTruthy()
  })
  it('just after midnight in Lagos, today is accepted and tomorrow is not', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T23:20:00Z') })
    expect(validateTransferNotice({ ...ok, paidOn: '2027-01-01' })).toEqual({})
    expect(validateTransferNotice({ ...ok, paidOn: '2027-01-02' }).paidOn).toBeTruthy()
  })
})
