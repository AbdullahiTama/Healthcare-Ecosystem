// After a sale is corrected (edit, payment-method correction, refund, delete) every screen that shows its money,
// customer, debt, stock or staff activity is refreshed.
import { describe, it, expect, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./repositories', () => ({ saleRepository: {}, paymentRepository: {}, shiftRepository: {} }))
vi.mock('../../lib/authClient', () => ({ authClient: { auth: {} } }))

import { useInvalidateSalesReport, SALE_CORRECTION_PREFIXES } from './useSalesReportData'

describe('useInvalidateSalesReport', () => {
  it('refreshes sales, reports, customers, debts, stock movements and staff activity', async () => {
    const qc = new QueryClient()
    const spy = vi.spyOn(qc, 'invalidateQueries')
    let invalidate
    function Probe() { invalidate = useInvalidateSalesReport(); return null }
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => { root.render(<QueryClientProvider client={qc}><Probe /></QueryClientProvider>) })
    invalidate()
    const keys = spy.mock.calls.map((c) => c[0].queryKey[0])
    for (const k of ['sales', 'salesReport', 'reports', 'ownerActivity', 'clients', 'debts', 'product-movements', 'product-movement-summary', 'staffActivity']) {
      expect(keys, k).toContain(k)
    }
    expect(SALE_CORRECTION_PREFIXES).toContain('staffActivity')
    act(() => root.unmount())
  })
})
