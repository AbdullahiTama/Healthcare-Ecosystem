// The profit repository's reads (Total-Profit.md, CAREHUB_REFUND_ACCOUNTING.md), through an injected transport.
import { describe, it, expect, vi } from 'vitest'
import { createProfitRepository } from './index'

describe('profitRepository.getReturnLines', () => {
  it('asks nothing when no sale was refunded', async () => {
    const request = vi.fn()
    expect(await createProfitRepository(request).getReturnLines('biz', [])).toEqual({ available: true, rows: [] })
    expect(request).not.toHaveBeenCalled()
  })

  it('reads only the columns members may see (never unit_cost), scoped to the business and the sales', async () => {
    const request = vi.fn(async () => [{ sale_id: 's1', product_id: 'p', qty: 1, condition: 'saleable' }])
    const r = await createProfitRepository(request).getReturnLines('biz', ['s1', 's1', 's2'])
    expect(r).toEqual({ available: true, rows: [{ sale_id: 's1', product_id: 'p', qty: 1, condition: 'saleable' }] })
    const url = request.mock.calls[0][0]
    expect(url).toContain('sale_return_lines?business_id=eq.biz&sale_id=in.(s1,s2)')
    expect(url).toContain('select=sale_id,product_id,qty,condition')
    expect(url).not.toContain('unit_cost')
  })

  it('asks in batches so the URL stays short', async () => {
    const request = vi.fn(async () => [])
    await createProfitRepository(request).getReturnLines('biz', Array.from({ length: 170 }, (_, i) => `s${i}`))
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('before the migration: not available, and profit keeps refunds as money only', async () => {
    const request = vi.fn(async () => { throw new Error('relation "public.sale_return_lines" does not exist') })
    expect(await createProfitRepository(request).getReturnLines('biz', ['s1'])).toEqual({ available: false, rows: [] })
  })

  it('any other failure is not hidden', async () => {
    const request = vi.fn(async () => { throw new Error('permission denied for table sale_return_lines') })
    await expect(createProfitRepository(request).getReturnLines('biz', ['s1'])).rejects.toThrow('permission denied')
  })
})
