// Unpaid laboratory and imaging charges at the till: who sees the notice, and what is added to the sale.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
vi.mock('../../services/supabase', () => ({ sbFetch: vi.fn() }))
import UnpaidTests from './UnpaidTests'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const ROWS = [{ id: 'x', client_id: 'c1', description: 'FBC', price: 2500 }, { id: 'y', client_id: 'c1', description: 'ESR', price: 500 }, { id: 'z', client_id: 'c2', description: 'LFT', price: 9 }]
let host, root
afterEach(() => { act(() => root.unmount()); host.remove() })
async function mount(props) {
  const repository = { billing: vi.fn(async () => ROWS) }
  const onAdd = vi.fn()
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<UnpaidTests businessId='b' businessType='laboratory' customerId='c1' cart={[]} onAdd={onAdd} repository={repository} {...props} />) })
  return { repository, onAdd }
}
describe('unpaid tests at the POS', () => {
  it('adds the chosen customer\'s charges, once each', async () => {
    const { onAdd } = await mount()
    expect(host.textContent).toContain('2 tests are not paid: ₦3,000.')
    await act(async () => host.querySelector('button').click())
    expect(onAdd.mock.calls[0][0].map((l) => [l.charge_id, l.qty, l.price])).toEqual([['x', 1, 2500], ['y', 1, 500]])
  })
  it('leaves out what is in the sale already', async () => {
    await mount({ cart: [{ id: 'charge:x', charge_id: 'x' }] })
    expect(host.textContent).toContain('ESR is not paid: ₦500.')
  })
  it('asks nothing and shows nothing at a pharmacy, or without a customer', async () => {
    const a = await mount({ businessType: 'pharmacy' })
    expect(host.textContent).toBe(''); expect(a.repository.billing).not.toHaveBeenCalled()
    act(() => root.unmount()); host.remove()
    const b = await mount({ customerId: null })
    expect(host.textContent).toBe(''); expect(b.repository.billing).not.toHaveBeenCalled()
  })
})
