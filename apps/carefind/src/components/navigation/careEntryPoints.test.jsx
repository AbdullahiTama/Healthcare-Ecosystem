// The care pages (find a service, compare, saved places, referrals, emergency) must be reachable from the app's own
// navigation, not only by typing a service word into the home search.
import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import LeftSidebar from '../layout/LeftSidebar.jsx'
import { careActive } from './primaryDestinations.js'
import { HOME_TASKS } from '../../modules/marketing/landing/data/landingContent.js'

describe('care entry points', () => {
  it('the desktop sidebar links to the care pages', () => {
    render(<MemoryRouter initialEntries={['/care/referrals']}><LeftSidebar user={null} /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: 'Primary' })
    expect(within(nav).getByRole('link', { name: /Find a health service/ })).toHaveAttribute('href', '/care')
    expect(within(nav).getByRole('link', { name: /Saved places/ })).toHaveAttribute('href', '/care/saved')
    expect(within(nav).getByRole('link', { name: /Referrals/ })).toHaveAttribute('href', '/care/referrals')
  })

  it('marks only the care page you are on', () => {
    expect(careActive('/care', '/care')).toBe(true)
    expect(careActive('/care', '/care/compare')).toBe(true)
    expect(careActive('/care', '/care/referrals')).toBe(false)
    expect(careActive('/care', '/care/saved')).toBe(false)
    expect(careActive('/care/referrals', '/care/referrals')).toBe(true)
    expect(careActive('/care/saved', '/care/savedx')).toBe(false)
  })

  it('the home page offers the care tasks as tiles', () => {
    const byId = Object.fromEntries(HOME_TASKS.map((t) => [t.id, t.to]))
    expect(byId.service).toBe('/care')
    expect(byId.compare).toBe('/care')
    expect(byId.referrals).toBe('/care/referrals')
    expect(byId.emergency).toBe('/emergency')
    expect(HOME_TASKS.length % 4).toBe(0) // the tile grid stays even on desktop (four across)
  })
})
