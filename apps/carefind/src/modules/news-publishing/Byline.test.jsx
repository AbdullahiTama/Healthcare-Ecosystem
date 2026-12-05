// The byline: compact header, profile links, the lead writer told apart from co-authors in the "All authors" list.
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import Byline from './Byline.jsx'
import { articleAuthors } from '../../lib/newsAuthors.js'
import { accessibleText as text } from '../../test/accessibleText.js'

const J = '10000000-0000-4000-8000-000000000001'
const people = (n) => articleAuthors({
  author_id: J,
  profiles: { full_name: 'Joseph Bello', avatar_url: 'https://cdn.example.org/j.jpg', is_verified: true, verification_label: 'Pharmacist' },
  news_contributors: ['Daniel Okafor', 'Mary Eze', 'Chidi Nwosu', 'Hauwa Bello'].slice(0, n - 1).map((name, i) => ({
    user_id: `2000000${i}-0000-4000-8000-00000000000${i}`, position: i + 1, display_name: name, profiles: { full_name: name, avatar_url: i === 0 ? 'javascript:alert(1)' : null },
  })),
})
const show = (authors, props = {}) => render(<MemoryRouter><Byline authors={authors} date="5 December 2026" {...props} /></MemoryRouter>)

describe('Byline', () => {
  it('a single author looks as before: name, verification, date, no author list', () => {
    show(people(1))
    expect(text(screen.getByText(/^By/))).toBe('By Joseph BelloPharmacist')
    expect(screen.getByText('5 December 2026')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /All authors/ })).toBeNull()
    expect(screen.getByRole('link', { name: 'Joseph Bello' })).toHaveAttribute('href', `/u/joseph-bello-pharmacist-${J}`)
  })

  it('three authors read "By Joseph, Daniel and Mary", each linked to their profile', () => {
    show(people(3))
    expect(text(screen.getByText(/^By/))).toBe('By Joseph Bello, Daniel Okafor and Mary Eze')
    expect(screen.getAllByRole('link').map((a) => a.textContent).slice(0, 3)).toEqual(['Joseph Bello', 'Daniel Okafor', 'Mary Eze'])
  })

  it('more than three: three names in the header, the rest counted; everyone in the list with their role', () => {
    show(people(5))
    expect(text(screen.getByText(/^By/))).toBe('By Joseph Bello, Daniel Okafor, Mary Eze and 2 others')
    const toggle = screen.getByRole('button', { name: 'All authors (5)' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const list = screen.getByRole('list', { name: 'Authors of this story' })
    const rows = within(list).getAllByRole('listitem').map(text)
    expect(rows).toEqual([
      'Joseph BelloPharmacistLead writer', 'Daniel OkaforCo-author', 'Mary EzeCo-author', 'Chidi NwosuCo-author', 'Hauwa BelloCo-author',
    ])
    fireEvent.click(toggle)
    expect(list).not.toBeVisible()
  })

  it('draws https photos only, and no links where the byline must not link (preview)', () => {
    const { container } = show(people(2), { linkProfiles: false })
    const imgs = [...container.querySelectorAll('img')].map((i) => i.getAttribute('src'))
    expect(imgs).toEqual(['https://cdn.example.org/j.jpg', 'https://cdn.example.org/j.jpg'])
    expect(container.innerHTML).not.toContain('javascript:')
    expect(screen.queryAllByRole('link')).toHaveLength(0)
  })
})
