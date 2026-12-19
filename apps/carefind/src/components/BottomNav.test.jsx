import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import BottomNav from './BottomNav.jsx'

const supabaseMock = vi.hoisted(() => {
  const q = {
    select: vi.fn(() => q),
    eq: vi.fn(() => q),
    gt: vi.fn(() => q),
    maybeSingle: vi.fn(() => q),
    then: (resolve) => resolve({ data: null, error: null }),
  }
  return { from: vi.fn(() => q) }
})
vi.mock('../config/supabaseClient', () => ({ supabase: supabaseMock }))
vi.mock('../modules/shop/CartProvider', () => ({
  useCart: vi.fn(() => ({ count: 0, total: 0, items: [], addItem: vi.fn(), removeItem: vi.fn() })),
}))

function renderNav(initialPath) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <BottomNav />
    </MemoryRouter>
  )
}

describe('BottomNav: the five primary destinations (programme doc §7)', () => {
  beforeEach(() => {
    supabaseMock.from.mockClear()
  })

  it('renders Home, Discover, Appointments, Community and Account, in that order, and nothing else', () => {
    renderNav('/feed')
    const nav = screen.getByRole('navigation', { name: 'Primary' })
    const links = Array.from(nav.querySelectorAll('a')).map((a) => [a.textContent, a.getAttribute('href')])
    expect(links).toEqual([['Home', '/'], ['Discover', '/search'], ['Appointments', '/appointments'], ['Community', '/feed'], ['Account', '/profile']])
    expect(nav.querySelectorAll('button')).toHaveLength(0)
  })

  it.each([
    ['/', 'Home'],
    ['/search?tab=shop', 'Discover'],
    ['/drug/amoxicillin', 'Discover'],
    ['/business/abc', 'Discover'],
    ['/appointments', 'Appointments'],
    ['/feed', 'Community'],
    ['/news/123', 'Community'],
    ['/post/9', 'Community'],
    ['/profile', 'Account'],
    ['/wallet', 'Account'],
    ['/saved', 'Account'],
    ['/orders/1', 'Account'],
  ])('on %s the current destination is %s, and only that one', (path, current) => {
    renderNav(path)
    const nav = screen.getByRole('navigation', { name: 'Primary' })
    const marked = Array.from(nav.querySelectorAll('[aria-current="page"]')).map((a) => a.textContent)
    expect(marked).toEqual([current])
    expect(screen.getByRole('link', { name: current }).style.color).toBe('var(--teal-deep)')
  })

  it('a screen outside the five marks none (no false "you are here")', () => {
    renderNav('/claim-business')
    expect(screen.getByRole('navigation', { name: 'Primary' }).querySelectorAll('[aria-current="page"]')).toHaveLength(0)
  })

  it('renders all five icons at one size so no destination looks heavier', () => {
    renderNav('/feed')
    const sizes = Array.from(screen.getByRole('navigation', { name: 'Primary' }).querySelectorAll('svg'))
      .map((svg) => svg.getAttribute('width'))
    expect(sizes).toHaveLength(5)
    expect(new Set(sizes)).toEqual(new Set(['20']))
  })

  it('pins one UI font on the nav and has every label inherit it', () => {
    renderNav('/news')
    const nav = screen.getByRole('navigation', { name: 'Primary' })
    expect(nav.style.fontFamily).toBe('var(--font-family)')
    for (const name of ['Home', 'Discover', 'Appointments', 'Community', 'Account']) {
      expect(screen.getByRole('link', { name }).style.fontFamily).toBe('inherit')
    }
  })
})
