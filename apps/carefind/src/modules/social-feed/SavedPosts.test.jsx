import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

// The Saved page's two lists: feed posts and News articles (Phase 4, B8).
vi.mock('../../config/supabaseClient', () => {
  const q = {}
  for (const m of ['select', 'eq', 'in', 'order']) q[m] = () => q
  q.then = (resolve) => resolve({ data: [], error: null })
  return { supabase: { from: () => q, rpc: () => Promise.resolve({ data: null, error: null }) } }
})
// One user object, as the real provider gives: the page reloads when the user changes.
const auth = vi.hoisted(() => ({ user: { id: 'u1' }, loading: false }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: true }) }))
vi.mock('../../hooks/useHeaderIdentity', () => ({ useHeaderIdentity: () => ({}) }))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
vi.mock('./repositories/storyRepository', () => ({ storyRepository: { getActiveStoriesByUsers: async () => [] } }))
vi.mock('../news-publishing/SavedArticles.jsx', () => ({ default: () => <p>Saved articles list</p> }))
import SavedPosts from './SavedPosts.jsx'

describe('Saved page tabs', () => {
  it('opens on posts, and the Articles tab shows the saved News stories', async () => {
    render(<MemoryRouter initialEntries={['/saved']}><SavedPosts /></MemoryRouter>)
    // the page finishes loading before the lists show
    await waitFor(() => expect(screen.getByText('No saved posts yet')).toBeInTheDocument())
    expect(screen.getByRole('tab', { name: 'Posts' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('tab', { name: 'Articles' }))
    expect(screen.getByRole('tab', { name: 'Articles' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'Articles' })).toHaveTextContent('Saved articles list')
  })

  it('?tab=articles (the profile’s “Saved articles” link) opens the Articles tab', async () => {
    render(<MemoryRouter initialEntries={['/saved?tab=articles']}><SavedPosts /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('Saved articles list')).toBeInTheDocument())
  })
})
