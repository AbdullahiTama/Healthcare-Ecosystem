// The command palette lists exactly the sections the sidebar lists for the same permissions, and works from the
// keyboard: arrows move, Enter opens, Escape closes. It uses the real navigation model, so a section added to the
// sidebar is covered here without editing a mock.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import CommandPalette, { scoreItem } from '../CommandPalette'
import { NAV_ITEMS, visibleNavGroups } from '../navigation.js'
import { fullAccess } from '../lib/adminAccess.js'

Element.prototype.scrollIntoView = vi.fn()

const props = (over = {}) => ({
  open: true,
  onClose: vi.fn(),
  onNavigate: vi.fn(),
  onSignOut: vi.fn(),
  onRefresh: vi.fn(),
  permissions: fullAccess(),
  ...over,
})

const optionLabels = () => screen.getAllByRole('option').map((o) => o.textContent)

describe('CommandPalette', () => {
  beforeEach(() => vi.clearAllMocks())

  it('renders nothing when closed', () => {
    render(<CommandPalette {...props({ open: false })} />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('is a labelled dialog with a combobox search box', () => {
    render(<CommandPalette {...props()} />)
    expect(screen.getByRole('dialog', { name: 'Go to a section' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: /search sections and actions/i })).toBeInTheDocument()
  })

  it('lists every section the permissions allow, plus the actions', () => {
    render(<CommandPalette {...props()} />)
    const labels = optionLabels().join('|')
    for (const item of NAV_ITEMS) expect(labels).toContain(item.label)
    expect(labels).toContain('Sign out')
  })

  it('lists exactly the sidebar sections for a restricted role', () => {
    const permissions = { reports: true, users: true }
    render(<CommandPalette {...props({ permissions })} />)
    const sidebar = visibleNavGroups(permissions).flatMap((g) => g.items.map((i) => i.label))
    const sections = optionLabels().filter((l) => !/Refresh data|Sign out/.test(l))
    expect(sections.length).toBe(sidebar.length)
    for (const label of sidebar) expect(sections.join('|')).toContain(label)
    expect(sections.join('|')).not.toContain('Withdrawals')
  })

  it('filters as you type and opens the chosen section with Enter', () => {
    const p = props()
    render(<CommandPalette {...p} />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'withdraw' } })
    expect(optionLabels()[0]).toContain('Withdrawals')
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
    expect(p.onNavigate).toHaveBeenCalledWith('withdrawals')
    expect(p.onClose).toHaveBeenCalled()
  })

  it('moves the active option with the arrow keys', () => {
    render(<CommandPalette {...props()} />)
    const box = screen.getByRole('combobox')
    const first = box.getAttribute('aria-activedescendant')
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(box.getAttribute('aria-activedescendant')).not.toBe(first)
    fireEvent.keyDown(box, { key: 'Home' })
    expect(box.getAttribute('aria-activedescendant')).toBe(first)
  })

  it('says so when nothing matches', () => {
    render(<CommandPalette {...props()} />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zzzzqqq' } })
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    expect(screen.getByText(/No section or action matches/)).toBeInTheDocument()
  })

  it('Escape closes it', () => {
    const p = props()
    render(<CommandPalette {...p} />)
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' })
    expect(p.onClose).toHaveBeenCalled()
  })

  it('runs Sign out from the actions', () => {
    const p = props()
    render(<CommandPalette {...p} />)
    fireEvent.click(screen.getAllByRole('option').find((o) => o.textContent.includes('Sign out')))
    expect(p.onSignOut).toHaveBeenCalled()
  })

  it('puts recent sections first', () => {
    render(<CommandPalette {...props({ recent: ['audit_log'] })} />)
    expect(optionLabels()[0]).toContain('Audit log')
  })
})

describe('scoreItem', () => {
  const item = { label: 'Withdrawals', keywords: ['payouts'], group: 'Finance' }
  it('ranks exact, prefix, substring, keyword and group matches in that order', () => {
    expect(scoreItem('withdrawals', item)).toBeGreaterThan(scoreItem('with', item))
    expect(scoreItem('with', item)).toBeGreaterThan(scoreItem('draw', item))
    expect(scoreItem('draw', item)).toBeGreaterThan(scoreItem('payouts', item))
    expect(scoreItem('payouts', item)).toBeGreaterThan(scoreItem('finance', item))
    expect(scoreItem('xyz', item)).toBe(0)
  })
})
