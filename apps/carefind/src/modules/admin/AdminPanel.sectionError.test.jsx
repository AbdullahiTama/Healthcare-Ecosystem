// A section that throws while rendering is contained: its error shows inside the console with Retry, and the menu
// stays usable. Only Supabase, the admin API and the section map are faked.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { renderWithQueryClient as render } from '../../test/renderWithQueryClient.jsx'

const navigateMock = vi.hoisted(() => vi.fn())
const supa = vi.hoisted(() => ({ auth: { getSession: vi.fn(), signOut: vi.fn(async () => ({ error: null })) } }))
const api = vi.hoisted(() => ({ callAdminAuth: vi.fn() }))
vi.mock('../../config/supabaseClient', () => ({ supabase: supa }))
vi.mock('./adminApi', async () => ({ ...(await vi.importActual('./adminApi')), callAdminAuth: api.callAdminAuth }))
vi.mock('react-router-dom', async () => ({ ...(await vi.importActual('react-router-dom')), useNavigate: () => navigateMock }))
vi.mock('../../lib/sentry', () => ({ captureError: vi.fn() }))
vi.mock('./sections/index.js', () => ({
  SECTIONS: {
    overview: () => { throw new Error('pools is undefined') },
    reports: () => <h1>Reports section</h1>,
  },
}))

import AdminPanel from './AdminPanel.jsx'

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  supa.auth.getSession.mockResolvedValue({ data: { session: { access_token: 't', user: { id: 'u1' } } }, error: null })
  api.callAdminAuth.mockImplementation(async (action) => {
    if (action === 'verify') return { admin: { id: 'a1', full_name: 'Ada Admin', role: 'moderator' }, permissions: { overview: true, reports: true } }
    if (action === 'get_dashboard_summary') return { metrics: {} }
    return { data: [] }
  })
})

describe('section errors', () => {
  it('keeps a failing section inside the console with Retry, and the menu still works', async () => {
    render(<MemoryRouter initialEntries={['/admin-panel?section=overview']}><AdminPanel /></MemoryRouter>)
    expect(await screen.findByText(/Dashboard hit an unexpected error and could not be shown\. pools is undefined/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /retry|try again/i })).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Admin sections' })
    fireEvent.click(within(nav).getByRole('link', { name: /Reports/ }))
    expect(await screen.findByRole('heading', { name: 'Reports section' })).toBeInTheDocument()
  })
})
