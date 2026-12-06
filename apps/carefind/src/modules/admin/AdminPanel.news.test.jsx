import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { renderWithQueryClient as render } from '../../test/renderWithQueryClient.jsx'
import { MemoryRouter } from 'react-router-dom'

// --- hoisted mocks ---
const toastShow = vi.hoisted(() => vi.fn())
const navigateMock = vi.hoisted(() => vi.fn())

// supabase mock with queue for News and direct builder for AdminPanel
const supa = vi.hoisted(() => {
  const ctrl = {
    queue: [],
    fromCalls: [],
  }
  ctrl.push = (...results) => { ctrl.queue.push(...results); return ctrl }
  ctrl.reset = () => { ctrl.queue.length = 0; ctrl.fromCalls.length = 0; ctrl._fromImpl = null; ctrl._storageUpload = vi.fn(() => Promise.resolve({ error: null })) }
  ctrl._storageUpload = vi.fn(() => Promise.resolve({ error: null }))
  ctrl._fromImpl = null
  const query = () => {
    const q = {}
    q.select = vi.fn(() => q)
    q.eq = vi.fn(() => q)
    q.neq = vi.fn(() => q)
    q.order = vi.fn(() => q)
    q.limit = vi.fn(() => q)
    q.range = vi.fn(() => q)
    q.ilike = vi.fn(() => q)
    q.gte = vi.fn(() => q)
    q.lte = vi.fn(() => q)
    q.in = vi.fn(() => q)
    q.single = vi.fn(() => q)
    q.maybeSingle = vi.fn(() => q)
    q.insert = vi.fn(() => q)
    q.update = vi.fn(() => q)
    q.delete = vi.fn(() => q)
    q.then = (resolve) => resolve(ctrl.queue.shift() || { data: null, error: null })
    return q
  }
  ctrl.from = vi.fn((table) => {
    ctrl.fromCalls.push(table)
    if (ctrl._fromImpl) return ctrl._fromImpl(table)
    return query()
  })
  ctrl.fromMock = ctrl.from
  ctrl.storage = {
    from: vi.fn(() => ({
      upload: (...args) => ctrl._storageUpload(...args),
      getPublicUrl: vi.fn(() => ({ data: { publicUrl: 'https://cdn.test/hero.jpg' } })),
    })),
  }
  ctrl.auth = {
    getSession: vi.fn(() => Promise.resolve({
      data: { session: { user: { id: 'user-1' }, access_token: 'test-access-token' } },
      error: null,
    })),
  }
  ctrl.rpc = vi.fn(() => Promise.resolve({ data: null, error: null }))
  ctrl.channel = vi.fn(() => ({ on: vi.fn(() => ({ subscribe: vi.fn() })), subscribe: vi.fn(), unsubscribe: vi.fn() }))
  ctrl.removeChannel = vi.fn()
  return ctrl
})

const adminApi = vi.hoisted(() => {
  const m = { callAdminAuth: vi.fn() }
  return m
})

// mocks
vi.mock('../../config/supabaseClient', () => ({ supabase: supa }))
vi.mock('./adminApi', () => adminApi)
vi.mock('./repositories/contentRepository', () => ({ contentRepository: { getPosts: vi.fn().mockResolvedValue([]), getStories: vi.fn().mockResolvedValue([]) } }))
vi.mock('./repositories/usersRepository', () => ({ usersRepository: { getUsers: vi.fn().mockResolvedValue([]), getUserPosts: vi.fn().mockResolvedValue([]), getUserProfile: vi.fn().mockResolvedValue(null) } }))
vi.mock('./repositories/dashboardRepository', () => ({ dashboardRepository: { getTasks: vi.fn().mockResolvedValue([]), getProfessionalConsultations: vi.fn().mockResolvedValue([]) } }))
vi.mock('./repositories/commerceRepository', () => ({ commerceRepository: { getBusinesses: vi.fn().mockResolvedValue([]), getPromotions: vi.fn().mockResolvedValue([]), searchProducts: vi.fn().mockResolvedValue([]), getProductReviews: vi.fn().mockResolvedValue([]) } }))
vi.mock('./repositories/liveRepository', () => ({ liveRepository: { getLiveControl: vi.fn().mockResolvedValue({ items: [], comments: [], stats: { likes: 0, shares: 0, views: 0, gifts: 0 } }) } }))
vi.mock('./repositories/feedConfigRepository', () => ({ feedConfigRepository: { getExperiments: vi.fn().mockResolvedValue([]), getExperimentStats: vi.fn().mockResolvedValue([]), getProfileAdmin: vi.fn().mockResolvedValue(null), getFeedRankingConfig: vi.fn().mockResolvedValue(null), getCandidatePools: vi.fn().mockResolvedValue([]), getBusinessReviews: vi.fn().mockResolvedValue([]), getBusinessProducts: vi.fn().mockResolvedValue([]), setFeedRankingConfig: vi.fn().mockResolvedValue(null), setExperiment: vi.fn().mockResolvedValue(null) } }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: { id: 'user-1', email: 'test@test.com' } }) }))
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: true }) }))
vi.mock('../../hooks/useHeaderIdentity', () => ({ useHeaderIdentity: () => ({ myUsername: 'test', myAvatar: null, unreadNotifs: 0 }) }))
vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div>{children}</div> }))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
vi.mock('../../components/ui', () => ({
  Loading: () => <div>Loading</div>,
  ConfirmDialog: () => null,
  Toast: () => null,
  useToast: () => ({ msg: null, type: 'info', actionLabel: null, onAction: null, show: toastShow }),
  ErrorState: ({ message, onRetry }) => <div><span>{message}</span><button onClick={onRetry}>Retry</button></div>,
  CardSkeleton: () => <div>skel</div>,
}))
vi.mock('./FeedRankingConfig.jsx', () => ({ default: () => null }))
vi.mock('./DistributionExperiments.jsx', () => ({ default: () => null }))
vi.mock('../../components/VoiceRecorder.jsx', () => ({ default: () => null }))
vi.mock('../../components/SlideUploader.jsx', () => ({ default: () => null }))
vi.mock('../../components/VideoUploader.jsx', () => ({ default: () => null }))
vi.mock('../../components/VideoRecorder.jsx', () => ({ default: () => null }))
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom')
  return { ...actual, useNavigate: () => navigateMock }
})
vi.mock('../news-publishing/ArticleEditor.jsx', () => ({ default: ({ value }) => <div data-testid="article-editor">{value}</div> }))

import AdminPanel from './AdminPanel.jsx'

function setAdminSession(_legacyToken = 'valid-token', role = 'super_admin') {
  supa.auth.getSession.mockResolvedValue({
    data: { session: { user: { id: 'user-1' }, access_token: 'verified-test-session' } },
    error: null,
  })
  localStorage.setItem('admin_user', JSON.stringify({ id: 'admin-1', full_name: 'Admin', role }))
}

beforeEach(() => {
  supa.queue.length = 0
  supa.fromCalls.length = 0
  supa._storageUpload.mockReset()
  supa._storageUpload.mockResolvedValue({ error: null })
  supa._fromImpl = null
  supa.from.mockClear()
  supa.rpc.mockClear()
  supa.auth.getSession.mockClear()
  adminApi.callAdminAuth.mockReset()
  toastShow.mockClear()
  navigateMock.mockClear()
  localStorage.clear()
  // default adminApi behavior: return empty for most calls, override per test
  adminApi.callAdminAuth.mockImplementation(async (action, payload) => {
    if (action === 'verify') {
      return { admin: { id: 'admin-1', full_name: 'Admin', role: 'super_admin' }, permissions: {} }
    }
    if (action === 'list_verification_requests') return { data: [] }
    if (action === 'list_business_claims') return { data: [] }
    if (action === 'list_reports') return { data: [] }
    if (action === 'list_transactions') return { data: [] }
    if (action === 'list_teams') return { teams: [] }
    if (action === 'list_staff') return { staff: [] }
    if (action === 'list_withdrawal_requests') return { data: [] }
    if (action === 'list_task_submissions') return { data: [] }
    if (action === 'list_news') return { data: [], phones: {} }
    if (action === 'list_search_logs') return { data: [] }
    if (action === 'list_ecommerce_applications') return { data: [] }
    if (action === 'list_ecommerce_products_admin') return { data: [] }
    if (action === 'list_shop_orders_admin') return { data: [] }
    return { data: [] }
  })
  // default supabase queue for News loadNews: approved empty, myPending empty
  // will be overridden per test via supa.push
})

const panelApi = (overrides = {}) => async (action) => {
  if (action in overrides) {
    const v = overrides[action]
    if (v instanceof Error) throw v
    return typeof v === 'function' ? v() : v
  }
  if (action === 'verify') return { admin: { id: 'admin-1', full_name: 'Admin', role: 'super_admin' }, permissions: {} }
  if (action === 'list_teams') return { teams: [] }
  if (action === 'list_staff') return { staff: [] }
  return { data: [] }
}

function quietSupabase() {
  supa._fromImpl = (table) => {
    const q = {}
    for (const m of ['select', 'order', 'limit', 'range', 'eq', 'neq', 'ilike', 'gte', 'lte', 'in', 'single', 'maybeSingle']) q[m] = vi.fn(() => q)
    q.then = (resolve) => resolve(table === 'profiles' ? { data: [], count: 5, error: null } : { data: [], error: null })
    return q
  }
}

const verification = { id: 'v1', status: 'pending', full_name: 'A', profession: 'Doc', created_at: new Date().toISOString() }

// The News tab itself (queue, filters, review actions) is tested in tabs/NewsTab.test.jsx. These tests cover what the
// rest of the panel takes from News: the pending count in the bell.
describe('Admin panel and the News queue', () => {
  it('asks the server for the pending queue', async () => {
    adminApi.callAdminAuth.mockImplementation(panelApi())
    quietSupabase()
    setAdminSession()
    render(<MemoryRouter><AdminPanel /></MemoryRouter>)
    await waitFor(() => expect(adminApi.callAdminAuth).toHaveBeenCalledWith('list_news', expect.objectContaining({ status: 'pending' })))
  })

  it('counts pending stories in the bell', async () => {
    const pendingNews = [{ id: 'n1', status: 'pending', headline: 'H', created_at: new Date().toISOString(), profiles: {} }]
    adminApi.callAdminAuth.mockImplementation(panelApi({
      list_news: { data: pendingNews, counts: { pending: 1, approved: 0, rejected: 0 } },
      list_verification_requests: { data: [verification] },
    }))
    quietSupabase()
    setAdminSession('valid-token', 'super_admin')
    render(<MemoryRouter><AdminPanel /></MemoryRouter>)
    // pending verifications (1) + pending news (1)
    await waitFor(() => expect(screen.getByText('2')).toBeInTheDocument())
  })

  it('uses the server\'s count of the whole queue, not the length of one page', async () => {
    const page = [{ id: 'n1', status: 'pending', headline: 'H', created_at: new Date().toISOString(), profiles: {} }]
    adminApi.callAdminAuth.mockImplementation(panelApi({
      list_news: { data: page, counts: { pending: 73, approved: 0, rejected: 0 } },
      list_verification_requests: { data: [verification] },
    }))
    quietSupabase()
    setAdminSession('valid-token', 'super_admin')
    render(<MemoryRouter><AdminPanel /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('74')).toBeInTheDocument())
  })

  it('keeps the rest of the panel working when News cannot be loaded', async () => {
    adminApi.callAdminAuth.mockImplementation(panelApi({
      list_news: new Error('Your admin role does not include News.'),
      list_verification_requests: { data: [verification] },
    }))
    quietSupabase()
    setAdminSession('valid-token', 'super_admin')
    render(<MemoryRouter><AdminPanel /></MemoryRouter>)
    await waitFor(() => expect(adminApi.callAdminAuth).toHaveBeenCalledWith('list_news', expect.any(Object)))
    // The verification still counts (the bell and its tab both read 1); News adds nothing and nothing crashes.
    await waitFor(() => expect(screen.getAllByText('1').length).toBeGreaterThan(0))
    expect(screen.queryByText('2')).not.toBeInTheDocument()
    expect(screen.queryByText(/something went wrong/i)).not.toBeInTheDocument()
  })
})
