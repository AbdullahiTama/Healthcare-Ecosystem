// The sale detail window (Sales & Accounts, Debts, the till's Recent list) with the recipient recorded on a sale:
// shown apart from the customer, the signature read only for a sale that has one, and nothing for a sale without.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const h = vi.hoisted(() => ({ signature: null }))
vi.mock('./repositories', () => ({
  paymentRepository: { getForSale: vi.fn(async () => []), getReturnLines: vi.fn(async () => ({ rows: [] })) },
  saleRepository: {
    history: vi.fn(async () => []),
    getRecipientSignature: vi.fn(async () => { if (h.signature instanceof Error) throw h.signature; return h.signature }),
  },
}))

import SaleDetailModal from './SaleDetailModal'
import { saleRepository } from './repositories'

const brand = { id: 'biz-1', name: 'Tama Pharmacy' }
const base = {
  id: 's1', txn_no: 'TXN-104', created_at: '2026-12-10T09:30:00Z', client_name: 'Ibrahim Musa', client_id: null, staff_name: 'Hauwa',
  payment_method: 'Credit', status: 'completed', items: JSON.stringify([{ id: 'p1', name: 'Amoxicillin', qty: 2, price: 1500 }]),
  subtotal: 3000, discount: 0, total: 3000, amount_paid: 1000, balance: 2000,
}
let host, root
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)) }) }
const details = () => document.body.querySelector('[data-testid="recipient-details"]')
async function mount(sale) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<SaleDetailModal show sale={sale} brand={brand} readOnly ledgerAvailable={false} onClose={() => {}} showToast={() => {}} />) })
  await settle()
}

beforeEach(() => { vi.clearAllMocks(); h.signature = SIG; vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.restoreAllMocks() })

describe('the recipient on a sale', () => {
  it('shows who collected the products, their note and signature, apart from the customer', async () => {
    await mount({ ...base, recipient_name: 'Tama Sani', recipient_note: 'For his father', recipient_signed: true })
    expect(saleRepository.getRecipientSignature).toHaveBeenCalledWith('biz-1', 's1')
    expect(details().textContent).toContain('Tama Sani')
    expect(details().textContent).toContain('For his father')
    expect(details().textContent).toContain('Ibrahim Musa')
    expect(details().querySelector('img').getAttribute('src')).toBe(SIG)
  })

  it('shows nothing, and reads nothing, for a sale recorded without recipient details', async () => {
    await mount(base)
    expect(details()).toBeNull()
    expect(saleRepository.getRecipientSignature).not.toHaveBeenCalled()
  })

  it('shows the name without reading a signature when none was given', async () => {
    await mount({ ...base, recipient_name: 'Tama Sani', recipient_note: null, recipient_signed: false })
    expect(details().textContent).toContain('Tama Sani')
    expect(details().querySelector('img')).toBeNull()
    expect(saleRepository.getRecipientSignature).not.toHaveBeenCalled()
  })

  it('says when the signature could not be read, and tries again', async () => {
    h.signature = new Error('offline')
    await mount({ ...base, recipient_name: 'Tama Sani', recipient_signed: true })
    expect(details().querySelector('[role="alert"]')).not.toBeNull()
    h.signature = SIG
    await act(async () => { [...details().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Try again').click() })
    await settle()
    expect(saleRepository.getRecipientSignature).toHaveBeenCalledTimes(2)
    expect(details().querySelector('img').getAttribute('src')).toBe(SIG)
  })
})
