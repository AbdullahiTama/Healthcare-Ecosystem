// The care pages (find a service, compare, saved places, referrals, emergency) must be reachable from the app's own
// navigation, not only by typing a service word into the home search.
import { describe, it, expect } from 'vitest'
import { render, screen, within, fireEvent, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import LeftSidebar from '../layout/LeftSidebar.jsx'
import { careActive } from './primaryDestinations.js'
import { LanguageProvider } from '../../i18n/LanguageContext.jsx'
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

describe('language picker in the sidebar', () => {
  it('shows the picker when expanded and hides it when collapsed', () => {
    localStorage.clear()
    render(<LanguageProvider><MemoryRouter><LeftSidebar user={null} /></MemoryRouter></LanguageProvider>)
    const select = screen.getByLabelText('Language')
    fireEvent.change(select, { target: { value: 'yo' } })
    expect(localStorage.getItem('carefind_language')).toBe('yo')
    expect(screen.getByRole('status')).toHaveTextContent('Apá kan péré ti CareFind ló wà ní Yorùbá báyìí.')
    cleanup()
    render(<LanguageProvider><MemoryRouter><LeftSidebar user={null} collapsed /></MemoryRouter></LanguageProvider>)
    expect(screen.queryByLabelText('Language')).toBeNull()
    localStorage.clear()
  })
})

describe('interface text in the chosen language', () => {
  it('the home page and sidebar switch to Hausa; safety text stays English until reviewed', async () => {
    const { default: HomeTasks } = await import('../../modules/marketing/landing/sections/HomeTasks.jsx')
    localStorage.clear()
    render(<LanguageProvider initial="ha"><MemoryRouter><HomeTasks /><LeftSidebar user={null} /></MemoryRouter></LanguageProvider>)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Yaya za mu taimake ka yau?')
    expect(screen.getByLabelText('Me kake buƙata?')).toHaveAttribute('placeholder', 'Magani, kantin magani, asibitin shan magani ko likita')
    expect(screen.getAllByRole('link', { name: /Gida/ }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: /Nemi sabis na lafiya/ }).length).toBeGreaterThan(0)
    const note = screen.getByRole('note')
    expect(note).toHaveTextContent('In an emergency, go to the nearest hospital or call 112.')
    expect(within(note).getByText(/In an emergency/)).toHaveAttribute('lang', 'en')
    expect(screen.getByText('Call 112, then find an emergency department or emergency obstetric care.')).toHaveAttribute('lang', 'en')
    localStorage.clear()
  })
})
