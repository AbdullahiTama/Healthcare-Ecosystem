import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { renderWithQueryClient as render } from '../../test/renderWithQueryClient.jsx'
import { MemoryRouter } from 'react-router-dom'
import News from './News.jsx'
import { newsRepository } from './repositories'
import { NewsImageError } from './newsImageUpload.js'

// Hoisted supabase mock with queue, similar to newsArticle.test.jsx
const h = vi.hoisted(() => {
  const ctrl = { queue: [] }
  ctrl.push = (...results) => { ctrl.queue.push(...results); return ctrl }
  const query = () => {
    const q = {}
    q.select = vi.fn(() => q)
    q.eq = vi.fn(() => q)
    q.neq = vi.fn(() => q)
    q.order = vi.fn(() => q)
    q.limit = vi.fn(() => q)
    q.maybeSingle = vi.fn(() => q)
    q.single = vi.fn(() => q)
    q.insert = vi.fn(() => q)
    q.delete = vi.fn(() => q)
    q.update = vi.fn(() => q)
    q.then = (resolve) => resolve(ctrl.queue.shift() || { data: null, error: null })
    return q
  }
  ctrl.from = vi.fn(() => query())
  ctrl.rpc = vi.fn(() => Promise.resolve({ data: null, error: null }))
  ctrl.storage = { from: vi.fn(() => ({ upload: vi.fn(() => Promise.resolve({ error: null })), getPublicUrl: vi.fn(() => ({ data: { publicUrl: 'http://example.com/img.jpg' } })) })) }
  return { ctrl }
})

vi.mock('../../config/supabaseClient', () => ({ supabase: h.ctrl }))
vi.mock('./repositories', () => {
  const shift = () => {
    const r = h.ctrl.queue.shift()
    if (!r) return Promise.resolve(null)
    if (r.error) return Promise.reject(r.error)
    return Promise.resolve(r.data)
  }
  return {
    newsRepository: {
      markNewsSeen: () => shift(),
      getApprovedNews: () => shift(),
      getPendingNewsByAuthor: () => shift(),
      getArticleById: () => shift(),
      getMoreApprovedNews: () => shift(),
      insertArticle: () => shift(),
      getReactionsByNewsId: () => shift(),
      getReactionForUser: () => shift(),
      addReaction: () => shift(),
      removeReaction: () => shift(),
      getCommentsByNewsId: () => shift(),
      addComment: () => shift(),
      deleteComment: () => shift(),
      getRepostsByNewsId: () => shift(),
      addRepost: () => shift(),
      removeRepost: () => shift(),
      getSavedNewsForUser: () => shift(),
      addSavedNews: () => shift(),
      removeSavedNews: () => shift(),
    },
  }
})
const auth = vi.hoisted(() => ({ user: null }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: auth.user }) }))
const toastShow = vi.hoisted(() => vi.fn())
vi.mock('../../components/ui', () => ({
  CardSkeleton: () => <div>CardSkeleton</div>,
  ErrorState: ({ message }) => <div>{message}</div>,
  Toast: () => null,
  useToast: () => ({ msg: '', type: 'info', actionLabel: null, onAction: null, show: toastShow }),
}))
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: true }) }))
vi.mock('../../hooks/useHeaderIdentity', () => ({ useHeaderIdentity: () => ({ myUsername: '', myAvatar: null, unreadNotifs: 0 }) }))
vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div>{children}</div> }))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
vi.mock('./ArticleEditor.jsx', () => ({
  default: ({ value, readOnly, onChange }) => (readOnly
    ? <div data-testid="article-preview">{`read:${value}`}</div>
    : <textarea data-testid="article-editor" aria-label="Article body" value={value} onChange={(e) => onChange(e.target.value)} />),
}))
const upload = vi.hoisted(() => ({ fn: null }))
vi.mock('./newsImageUpload.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, uploadNewsImage: (...args) => upload.fn(...args) }
})

const renderNews = () =>
  render(
    <MemoryRouter>
      <News />
    </MemoryRouter>
  )

beforeEach(() => {
  h.ctrl.queue.length = 0
  h.ctrl.from.mockClear()
  h.ctrl.rpc.mockClear()
  toastShow.mockClear()
  auth.user = null
})

describe('News preview engagement', () => {
  it('renders engagement row in preview without scrolling (visible without open article)', async () => {
    auth.user = { id: 'u1' }
    // loadNews: approved articles [] + my pending []
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push({ data: null, error: null }) // profiles update (markNewsSeen)
    renderNews()
    // Wait for initial load
    await waitFor(() => expect(screen.queryByText('CardSkeleton')).not.toBeInTheDocument())
    // Open composer
    const submitBtn = screen.getByRole('button', { name: /submit a news story/i })
    fireEvent.click(submitBtn)
    // Toggle preview — there are two Preview buttons (header and form); pick the first
    const previewBtn = screen.getAllByRole('button', { name: /preview/i })[0]
    fireEvent.click(previewBtn)
    const engRow = document.querySelector('.cf-eng-row')
    expect(engRow).toBeInTheDocument()
    // Check that Like/Comment/Share/Repost are present
    expect(screen.getByRole('button', { name: /like this article/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /comments on this article/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /share this article/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /repost this article/i })).toBeInTheDocument()
    // Style check: padding 4px 18px, margin 8px 0, borderTop/Bottom
    expect(engRow.getAttribute('style')).toMatch(/padding/)
    // Check disabled with tooltip
    expect(screen.getByRole('button', { name: /like this article/i })).toBeDisabled()
    expect(screen.getByRole('button', { name: /like this article/i }).getAttribute('title')).toBe('Publish to enable engagement')
    expect(screen.getByRole('button', { name: /repost this article/i })).toBeDisabled()
  })

  it('preview engagement buttons are disabled with Publish to enable tooltip (draft news_id null case)', async () => {
    auth.user = { id: 'u1' }
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push({ data: null, error: null })
    renderNews()
    await waitFor(() => expect(screen.queryByText('CardSkeleton')).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /submit a news story/i }))
    fireEvent.click(screen.getAllByRole('button', { name: /preview/i })[0])
    const buttons = ['Like this article', 'Comments on this article', 'Share this article', 'Repost this article']
    for (const name of buttons) {
      const btn = screen.getByRole('button', { name: new RegExp(name, 'i') })
      expect(btn).toBeDisabled()
      expect(btn.getAttribute('title')).toBe('Publish to enable engagement')
    }
  })

  it('preview engagement row uses same cf-eng-row structure as article (has cf-eng-group and cf-eng-item)', async () => {
    auth.user = { id: 'u1' }
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push({ data: null, error: null })
    renderNews()
    await waitFor(() => expect(screen.queryByText('CardSkeleton')).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /submit a news story/i }))
    fireEvent.click(screen.getAllByRole('button', { name: /preview/i })[0])
    const row = document.querySelector('.cf-eng-row')
    expect(row).toBeInTheDocument()
    expect(row.querySelectorAll('.cf-eng-group').length).toBeGreaterThanOrEqual(1)
    expect(row.querySelectorAll('.cf-eng-item').length).toBeGreaterThanOrEqual(4)
    // Check expected inline style values per spec
    const style = row.getAttribute('style') || ''
    expect(style).toContain('4px 18px')
    expect(style).toContain('8px 0')
  })
})

// The real repository contract: insertArticle resolves with nothing and throws on failure (newsRepository.js).
// News.jsx used to read `{ error }` from it, which threw after a successful insert (CODE_AUDIT A73).
describe('News submission', () => {
  async function openComposer() {
    auth.user = { id: 'u1' }
    h.ctrl.push({ data: [], error: null }, { data: [], error: null }, { data: null, error: null })
    const view = renderNews()
    await waitFor(() => expect(screen.queryByText('CardSkeleton')).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /submit a news story/i }))
    return view
  }
  function fillRequired() {
    fireEvent.change(screen.getByPlaceholderText('A clear, strong headline'), { target: { value: 'Measles cases rise in Kano' } })
    fireEvent.change(screen.getByTestId('article-editor'), { target: { value: 'Clinics report more cases this month than last.' } })
    fireEvent.change(screen.getByPlaceholderText('e.g. 08012345678'), { target: { value: '08012345678' } })
    fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'writer@example.com' } })
  }
  const submitButton = () => screen.getByRole('button', { name: /^(submit|submitting…)$/i })
  const pickHero = (container, file) => fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } })

  beforeEach(() => {
    vi.restoreAllMocks()
    upload.fn = vi.fn(async () => 'https://cdn.test/news-images/u1/1-a.jpg')
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:preview')
  })

  it('confirms a saved submission and releases the button when the repository resolves with nothing', async () => {
    const insert = vi.spyOn(newsRepository, 'insertArticle').mockResolvedValue(undefined)
    await openComposer()
    fillRequired()
    fireEvent.click(submitButton())
    expect(await screen.findByText(/Submitted! Your news is under review/)).toBeInTheDocument()
    expect(insert).toHaveBeenCalledTimes(1)
    expect(insert.mock.calls[0][0]).toMatchObject({ headline: 'Measles cases rise in Kano', author_id: 'u1', status: 'pending', hero_image_url: null })
    await waitFor(() => expect(submitButton()).toHaveTextContent(/^Submit$/))
    expect(submitButton()).not.toBeDisabled()
  })

  it('shows the reason and keeps the writing when the insert is refused', async () => {
    vi.spyOn(newsRepository, 'insertArticle').mockRejectedValue(new Error('new row violates row-level security policy'))
    await openComposer()
    fillRequired()
    fireEvent.click(submitButton())
    expect(await screen.findByText(/Could not submit: new row violates row-level security policy/)).toBeInTheDocument()
    await waitFor(() => expect(submitButton()).not.toBeDisabled())
    expect(screen.getByPlaceholderText('A clear, strong headline')).toHaveValue('Measles cases rise in Kano')
  })

  it('uploads the hero image through the guarded helper and stores its URL', async () => {
    const insert = vi.spyOn(newsRepository, 'insertArticle').mockResolvedValue(undefined)
    const { container } = await openComposer()
    fillRequired()
    const photo = new File(['x'], 'photo.png', { type: 'image/png' })
    pickHero(container, photo)
    fireEvent.click(submitButton())
    await screen.findByText(/Submitted!/)
    expect(upload.fn).toHaveBeenCalledWith(photo, 'u1')
    expect(insert.mock.calls[0][0].hero_image_url).toBe('https://cdn.test/news-images/u1/1-a.jpg')
  })

  it('refuses a non-image at once, without a preview', async () => {
    const { container } = await openComposer()
    pickHero(container, new File(['<html>'], 'page.html', { type: 'text/html' }))
    expect(screen.getByRole('status')).toHaveTextContent(/Choose an image file/)
    expect(screen.queryByAltText('hero')).not.toBeInTheDocument()
  })

  it('stops before saving when the hero image cannot be used, so the writer can replace it', async () => {
    const insert = vi.spyOn(newsRepository, 'insertArticle').mockResolvedValue(undefined)
    upload.fn = vi.fn(async () => { throw new NewsImageError('This image is larger than 5 MB. Choose a smaller image.') })
    const { container } = await openComposer()
    fillRequired()
    pickHero(container, new File(['x'], 'huge.jpg', { type: 'image/jpeg' }))
    fireEvent.click(submitButton())
    expect(await screen.findByText(/larger than 5 MB/)).toBeInTheDocument()
    expect(insert).not.toHaveBeenCalled()
    await waitFor(() => expect(submitButton()).not.toBeDisabled())
  })

  it('still submits without the image when storage refuses it, and says so', async () => {
    const insert = vi.spyOn(newsRepository, 'insertArticle').mockResolvedValue(undefined)
    upload.fn = vi.fn(async () => { throw new Error('network down') })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { container } = await openComposer()
    fillRequired()
    pickHero(container, new File(['x'], 'photo.jpg', { type: 'image/jpeg' }))
    fireEvent.click(submitButton())
    await screen.findByText(/Submitted!/)
    expect(toastShow).toHaveBeenCalledWith('Hero image upload failed, submitting without image.', { type: 'warning' })
    expect(insert.mock.calls[0][0].hero_image_url).toBeNull()
  })
})
