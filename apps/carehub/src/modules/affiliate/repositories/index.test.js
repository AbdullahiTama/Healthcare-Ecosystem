import { describe, it, expect, vi } from 'vitest'
import { createAffiliateRepository } from './index.js'

const build = () => {
  const request = vi.fn(async () => ({ ok: true }))
  const publicFetch = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }))
  const sessionFetch = vi.fn(async () => ({ ok: true, json: async () => ({ already_processed: false }) }))
  return { request, publicFetch, sessionFetch, repo: createAffiliateRepository({ request, publicFetch, sessionFetch }) }
}

describe('affiliateRepository', () => {
  it('calls database functions only, with named arguments', async () => {
    const { request, repo } = build()
    await repo.apply({ full_name: 'Ada' })
    await repo.setRate('a1', 40, 'Top performer')
    await repo.markPayoutPaid('p1', { method: 'bank_transfer', reference: 'TRF-1', paidOn: '2026-12-01' })
    expect(request.mock.calls.map((c) => c[0])).toEqual(['rpc/affiliate_apply', 'rpc/admin_affiliate_set_rate', 'rpc/admin_affiliate_mark_payout_paid'])
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ p_affiliate_id: 'a1', p_rate: 40, p_reason: 'Top performer' })
    expect(JSON.parse(request.mock.calls[2][1].body)).toMatchObject({ p_payout_id: 'p1', p_reference: 'TRF-1', p_paid_on: '2026-12-01', p_note: null })
    for (const [, opts] of request.mock.calls) expect(opts.method).toBe('POST')
  })

  it('signs with the fingerprint of what was shown, never a rate', async () => {
    const { request, repo } = build()
    await repo.signAgreement({ fingerprint: 'f1', fullName: 'Ada Eze', signatureType: 'typed', signature: 'Ada Eze' })
    expect(request.mock.calls[0][0]).toBe('rpc/affiliate_sign_agreement')
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ p_fingerprint: 'f1', p_full_name: 'Ada Eze', p_signature_type: 'typed', p_signature: 'Ada Eze' })
  })

  it('never sends a commission amount or rate with a referral click', async () => {
    const { publicFetch, repo } = build()
    await repo.trackReferral('AFABC12345', '/register', 'https://youtube.com')
    const [url, opts] = publicFetch.mock.calls[0]
    expect(url).toBe('/api/affiliate-referrals')
    expect(JSON.parse(opts.body)).toEqual({ code: 'AFABC12345', path: '/register', referrer: 'https://youtube.com' })
  })

  it('confirms a manual payment through the authenticated API and surfaces its error', async () => {
    const { sessionFetch, repo } = build()
    await repo.confirmManualPayment({ business_id: 'b1', amount: 5000 })
    expect(sessionFetch.mock.calls[0][0]).toBe('/api/manual-plan-payments')
    sessionFetch.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: 'explain why', expectedAmount: 5000 }) })
    await expect(repo.confirmManualPayment({})).rejects.toMatchObject({ message: 'explain why', status: 400, data: { expectedAmount: 5000 } })
  })

  it('passes null for empty admin filters', async () => {
    const { request, repo } = build()
    await repo.commissions({ status: '', search: '' })
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ p_status: null, p_affiliate_id: null, p_from: null, p_to: null, p_search: null, p_limit: 500 })
  })
})
