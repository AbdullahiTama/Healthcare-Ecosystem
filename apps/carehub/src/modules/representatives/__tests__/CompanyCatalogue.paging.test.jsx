// My Company Account › Company catalogue pages with the shared Pager. The database gives no count
// (rep_company_catalog, at most 100 per call), so the pager is open-ended: "51 to 100", Next while there is more.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const PRODUCTS = Array.from({ length: 130 }, (_, i) => ({ id: 'p' + i, name: 'Product ' + String(i).padStart(3, '0'), price: 100 }))
const repo = vi.hoisted(() => ({ companyCatalog: vi.fn() }))
vi.mock('../repositories', () => ({ representativesRepository: repo }))

import { CompanyCatalogue } from '../MyCompanyAccount.jsx'

let host, root
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
const nav = () => host.querySelector('nav[aria-label="Pagination"]')

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  repo.companyCatalog.mockReset().mockImplementation(async (search, offset, limit) => ({ products: PRODUCTS.filter((p) => !search || p.name.includes(search)).slice(offset, offset + Math.min(limit, 100)) }))
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => { root.render(<CompanyCatalogue companyName='Zenith' />) })
  await act(async () => { vi.advanceTimersByTime(300) })
  await settle()
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers() })

describe('Company catalogue pages', () => {
  it('opens on 50 products with Next, and no total it cannot know', async () => {
    expect(host.querySelectorAll('tbody tr')).toHaveLength(50)
    expect(nav().textContent).toContain('1 to 50')
    expect(nav().textContent).not.toContain(' of ')
    expect(host.textContent).not.toContain('Show more')
    await act(async () => { nav().querySelector('button[aria-label="Next page"]').click() })
    await settle()
    expect(repo.companyCatalog).toHaveBeenCalledWith('', 50, 50)
    expect(nav().textContent).toContain('51 to 100')
  })

  it('the last page offers no Next', async () => {
    for (let i = 0; i < 2; i++) { await act(async () => { nav().querySelector('button[aria-label="Next page"]').click() }); await settle() }
    expect(nav().textContent).toContain('101 to 130')
    expect(nav().querySelector('button[aria-label="Next page"]').disabled).toBe(true)
  })

  it('All reads every product in chunks of at most 100', async () => {
    const sel = nav().querySelector('select')
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'all'); sel.dispatchEvent(new Event('change', { bubbles: true })) })
    await settle()
    expect(host.querySelectorAll('tbody tr')).toHaveLength(130)
    expect(nav().textContent).toContain('All 130 shown')
    expect(repo.companyCatalog.mock.calls.every(([, , limit]) => limit <= 100)).toBe(true)
  })

  it('a search starts again from the first page', async () => {
    await act(async () => { nav().querySelector('button[aria-label="Next page"]').click() })
    await settle()
    const input = host.querySelector('#catalogue-search')
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Product 12'); input.dispatchEvent(new Event('input', { bubbles: true })) })
    await act(async () => { vi.advanceTimersByTime(300) })
    await settle()
    expect(repo.companyCatalog).toHaveBeenLastCalledWith('Product 12', 0, 50)
  })
})
