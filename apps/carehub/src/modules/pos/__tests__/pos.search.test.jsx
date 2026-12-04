import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// The POS search must stay reachable during a sale: pinned on mobile,
// focused on desktop, keyboard-driven (Enter adds, "/" and F2 jump back).
vi.mock('../repositories', () => ({
  saleRepository: { getToday: async () => [], getAll: async () => [], create: vi.fn(), update: vi.fn() },
}))
vi.mock('../../debts/repositories', () => ({ debtRepository: {} }))
vi.mock('../../settings/repositories', () => ({ settingsRepository: { get: async () => ({}) } }))
vi.mock('../../../services/supabase', () => ({ getClients: async () => [], getLatestConsultation: async () => null }))

let width = 1280
vi.mock('../../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: width < 768 }) }))

import POS from '../POS'

const PRODUCTS = [
  { id: 'p1', name: 'Panadol Extra', generic_name: 'Paracetamol', cat: 'Analgesics', price: 500, stock: 10, barcode: '111' },
  { id: 'p2', name: 'Amoxil', generic_name: 'Amoxicillin', cat: 'Antibiotics', price: 1200, stock: 3, barcode: '222' },
  { id: 'p3', name: 'Amoxil Syrup', cat: 'Antibiotics', price: 900, stock: 0, barcode: '333' },
]

let host, root
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  width = 1280
})

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
const render = async () => {
  await act(async () => { root.render(<POS brand={{ id: 'b1' }} products={PRODUCTS} setProducts={() => {}} role='owner' perms={{}} />) })
  await flush()
}
const searchInput = () => host.querySelector('input[aria-label="Search products"]')
const type = async (value) => {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(searchInput(), value)
    searchInput().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const key = async (target, k) => {
  await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })) })
}
const cartText = () => host.textContent.split('Current sale')[1] || ''

describe('POS product search accessibility', () => {
  it('focuses the search box when the Sell view opens on desktop', async () => {
    await render()
    expect(document.activeElement).toBe(searchInput())
  })

  it('Enter adds the best match, then clears the box and keeps focus for the next product', async () => {
    await render()
    await type('amox')
    await key(searchInput(), 'Enter')
    expect(cartText()).toContain('Amoxil')
    expect(searchInput().value).toBe('')
    expect(document.activeElement).toBe(searchInput())
  })

  it('a scanned barcode (code + Enter) adds the exact product', async () => {
    await render()
    await type('111')
    await key(searchInput(), 'Enter')
    expect(cartText()).toContain('Panadol Extra')
  })

  it('does not add an out-of-stock match and keeps the query', async () => {
    await render()
    await type('333')
    await key(searchInput(), 'Enter')
    expect(cartText()).toContain('Cart is empty')
    expect(host.textContent).toContain('Amoxil Syrup is out of stock.')
    expect(searchInput().value).toBe('333')
  })

  it('returns focus to search after a product tile is tapped', async () => {
    await render()
    const tile = [...host.querySelectorAll('button')].find(b => b.textContent.includes('Panadol Extra'))
    await act(async () => { tile.focus(); tile.click() })
    expect(cartText()).toContain('Panadol Extra')
    expect(document.activeElement).toBe(searchInput())
  })

  it('"/" and F2 jump back to search from anywhere outside a text field', async () => {
    await render()
    const tab = [...host.querySelectorAll('button')].find(b => b.textContent === 'All')
    tab.focus()
    await key(tab, '/')
    expect(document.activeElement).toBe(searchInput())
    const discount = host.querySelector('input[placeholder="Discount"]')
    discount.focus()
    await key(discount, '/') // typing "/" in a field must stay a character
    expect(document.activeElement).toBe(discount)
    await key(discount, 'F2')
    expect(document.activeElement).toBe(searchInput())
  })

  it('Escape and the clear button empty the search', async () => {
    await render()
    await type('pan')
    await key(searchInput(), 'Escape')
    expect(searchInput().value).toBe('')
    await type('pan')
    const clear = host.querySelector('button[aria-label="Clear search"]')
    await act(async () => { clear.click() })
    expect(searchInput().value).toBe('')
  })

  it('pins the search bar at the top of the page on mobile, above products and cart', async () => {
    width = 375
    await render()
    const bar = host.querySelector('[role="search"]')
    expect(bar.style.position).toBe('sticky')
    expect(bar.style.top).toBe('0px')
    // Direct child of the POS root, so stickiness spans the whole scroll
    // (products AND cart), not just the products panel.
    const posRoot = bar.parentElement
    expect([...posRoot.children].indexOf(bar)).toBe(0)
    expect(posRoot.textContent).toContain('Current sale')
    // No auto-focus on mobile — it would pop the keyboard over the cart.
    expect(document.activeElement).not.toBe(searchInput())
  })
})
