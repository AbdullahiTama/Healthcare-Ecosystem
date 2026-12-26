import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, within } from '@testing-library/react'
import { renderWithQueryClient as render } from '../../test/renderWithQueryClient.jsx'
import { MemoryRouter } from 'react-router-dom'

// CODE_AUDIT A155: "My Businesses & Positions" lists the signed-in user's businesses from my_carefind_businesses.
// It used to filter businesses.owner_id (a column that does not exist), so the request failed and the screen said
// "You don't manage any businesses" to everyone. Now: owned, team and claimed businesses show (hidden ones labelled),
// a failure says so with Try again, and the empty message appears only when the list really is empty.

const mockSupabase = vi.hoisted(() => {
  const tables = {}
  // Any builder method (eq/gt/in/order/…) chains and stays awaitable.
  const makeQuery = (table) => new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (resolve) => resolve({ data: tables[table] || [], error: null })
      if (prop === 'single' || prop === 'maybeSingle') return () => Promise.resolve({ data: null, error: null })
      return () => makeQuery(table)
    },
  })
  return {
    tables,
    from: vi.fn((table) => makeQuery(table)),
    rpc: vi.fn(() => Promise.resolve({ data: null, error: null })),
    storage: { from: () => ({ upload: vi.fn(), getPublicUrl: () => ({ data: { publicUrl: '' } }) }) },
  }
})

// A STABLE user identity: Profile's load effect keys on [user], so a fresh
// object per render would re-enter setLoading(true) forever and unmount the
// content under test.
const { authUser } = vi.hoisted(() => ({ authUser: { id: 'user-1', email: 'me@carefind.app' } }))
vi.mock('../../config/supabaseClient', () => ({ supabase: mockSupabase }))
vi.mock('../../providers/AuthContext', () => ({
  useAuth: () => ({ user: authUser, signOut: vi.fn() }),
}))
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: true }) }))
vi.mock('../../hooks/useHeaderIdentity', () => ({
  useHeaderIdentity: () => ({ myUsername: 'me', myAvatar: null, unreadNotifs: 0 }),
}))
vi.mock('../subscriptions-monetization/subscriptions.js', () => ({
  MAX_PRICE_COINS: 100000,
  coinsToNaira: () => 0,
  loadActiveCreatorIds: async () => [],
}))
// Heavy children that have nothing to do with what these tests assert.
vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div>{children}</div> }))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
vi.mock('./ProductUpload.jsx', () => ({ default: () => null }))
vi.mock('../social-feed/FollowersSheet.jsx', () => ({ default: () => null }))
vi.mock('../social-feed/components/StoryViewer.jsx', () => ({ default: () => null }))
vi.mock('../social-feed/Stories.jsx', () => ({ default: () => null }))

import Profile from './Profile.jsx'
import { LanguageProvider } from '../../i18n/LanguageContext.jsx'


const answer = { businesses: { data: [], error: null } }

// The section sits in the collapsed "Account, wallet & businesses" panel: open it as a person would.
async function renderProfile() {
  render(
    <MemoryRouter>
      <Profile />
    </MemoryRouter>
  )
  fireEvent.click(await screen.findByRole('button', { name: /Account, wallet & businesses/ }))
}

describe('Profile: my businesses (A155)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.keys(mockSupabase.tables).forEach((k) => delete mockSupabase.tables[k])
    answer.businesses = { data: [], error: null }
    mockSupabase.rpc.mockImplementation((fn) => Promise.resolve(fn === 'my_carefind_businesses' ? answer.businesses : { data: null, error: null }))
  })

  it('lists the businesses the user owns, works for or claimed, and labels a hidden one', async () => {
    answer.businesses = { data: [
      { id: 'b1', name: 'Ada Pharmacy', business_type: 'pharmacy', cover_url: null, visible_on_carefind: true, status: 'active', relation: 'owner' },
      { id: 'b2', name: 'Ada Hidden Clinic', business_type: 'clinic', cover_url: null, visible_on_carefind: false, status: 'active', relation: 'owner' },
    ], error: null }
    await renderProfile()
    expect(await screen.findByText('Ada Pharmacy')).toBeInTheDocument()
    const hidden = screen.getByText('Ada Hidden Clinic').parentElement
    expect(within(hidden).getByText(/Hidden from CareFind/)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Post as' })).toHaveLength(2)
    expect(screen.queryByText(/You don't manage any businesses/)).not.toBeInTheDocument()
    expect(mockSupabase.rpc).toHaveBeenCalledWith('my_carefind_businesses')
    expect(mockSupabase.from).not.toHaveBeenCalledWith('businesses')
  })

  it('says plainly when the user has none', async () => {
    await renderProfile()
    expect(await screen.findByText("You don't manage any businesses or positions yet.")).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows the care links and the language picker on the account page', async () => {
    await renderProfile()
    const care = screen.getByRole('navigation', { name: 'Your care' })
    expect(within(care).getByRole('link', { name: /Find a service/ })).toHaveAttribute('href', '/care')
    expect(within(care).getByRole('link', { name: /Referrals/ })).toHaveAttribute('href', '/care/referrals')
    expect(screen.getByLabelText('Language')).toHaveValue('en')
  })

  it('says the list could not load, with Try again, instead of "none"', async () => {
    answer.businesses = { data: null, error: { message: 'network down' } }
    await renderProfile()
    const alert = await screen.findByRole('alert', {}, { timeout: 4000 })
    expect(alert).toHaveTextContent('We couldn’t load your businesses.')
    expect(screen.queryByText(/You don't manage any businesses/)).not.toBeInTheDocument()
    answer.businesses = { data: [{ id: 'b1', name: 'Back Pharmacy', business_type: 'pharmacy', visible_on_carefind: true, relation: 'owner' }], error: null }
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Back Pharmacy')).toBeInTheDocument()
  })

  // The Account page follows the chosen language; business names (what people wrote) stay as written.
  it('in Igbo, translates the account page and leaves business names as written', async () => {
    localStorage.clear()
    answer.businesses = { data: [
      { id: 'b2', name: 'Ada Hidden Clinic', business_type: 'clinic', cover_url: null, visible_on_carefind: false, status: 'active', relation: 'owner' },
    ], error: null }
    render(
      <LanguageProvider initial="ig">
        <MemoryRouter>
          <Profile />
        </MemoryRouter>
      </LanguageProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: /Akaụntụ, obere akpa ego na azụmahịa/ }))
    expect(await screen.findByText('Ada Hidden Clinic')).toBeInTheDocument()
    expect(screen.getByText('Azụmahịa m na ọkwa m')).toBeInTheDocument()
    expect(screen.getByText(/Ezoro ezo na CareFind/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dee dịka' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Akụkụ profaịlụ' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Pụọ/ })).toBeInTheDocument()
    localStorage.clear()
  })
})
