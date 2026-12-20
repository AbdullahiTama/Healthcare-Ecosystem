import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import NewsArticle from './NewsArticle.jsx'
import { accessibleText } from '../../test/accessibleText.js'

// The article page against a mocked repository. Every engagement change goes through the database functions of
// carefind_20270305_news_engagement.sql (news_engage, add_news_comment, ...), whose rules are tested on PGlite in
// src/test/news/newsEngagement.db.test.js; here the page must call them, show their answers and recover from refusals.
const repo = vi.hoisted(() => ({
  getArticleById: vi.fn(),
  getMoreApprovedNews: vi.fn(),
  leaveByline: vi.fn(),
  recordView: vi.fn(),
  getEngagement: vi.fn(),
  engage: vi.fn(),
  recordShare: vi.fn(),
  getComments: vi.fn(),
  addComment: vi.fn(),
  deleteComment: vi.fn(),
  getReviewer: vi.fn(),
  reportArticle: vi.fn(),
}))
vi.mock('./repositories', () => ({ newsRepository: repo }))
vi.mock('../../config/supabaseClient', () => ({ supabase: { from: vi.fn(), rpc: vi.fn() } }))

const auth = vi.hoisted(() => ({ user: null }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: auth.user }) }))
const notifyMock = vi.hoisted(() => vi.fn())
vi.mock('../../services/notify.js', () => ({ notify: notifyMock }))
const toastShow = vi.hoisted(() => vi.fn())
vi.mock('../../components/ui', () => ({
  ConfirmDialog: ({ show, title, consequence, confirmLabel, onConfirm, onClose }) => (show ? (
    <div role="alertdialog" aria-label={title}><p>{consequence}</p><button onClick={onClose}>Cancel</button><button onClick={onConfirm}>{confirmLabel}</button></div>
  ) : null),
  Loading: () => <div>Loading article…</div>,
  Modal: ({ show, title, children }) => (show ? <div role="dialog" aria-label={title}>{children}</div> : null),
  Toast: () => null,
  useToast: () => ({ msg: null, type: 'info', actionLabel: null, onAction: null, show: toastShow }),
}))
const shareMocks = vi.hoisted(() => ({ shareOrCopy: vi.fn() }))
vi.mock('../../utils/share.js', async (importOriginal) => ({ ...(await importOriginal()), ...shareMocks }))
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: true }) }))
vi.mock('../../hooks/useHeaderIdentity', () => ({ useHeaderIdentity: () => ({ myUsername: '', myAvatar: null, unreadNotifs: 0 }) }))
vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div>{children}</div> }))
vi.mock('../../components/layout/SidebarSection.jsx', () => ({
  StickySidebar: ({ children }) => <div>{children}</div>,
  SidebarSection: () => null,
}))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
vi.mock('./ArticleBody.jsx', () => ({ default: ({ value }) => <div data-testid="article-body">{value}</div> }))
const gift = vi.hoisted(() => ({ props: null }))
vi.mock('../subscriptions-monetization/GiftPanel.jsx', () => ({
  default: (props) => { gift.props = props; return <div role="dialog" aria-label="Send a gift" /> },
}))
vi.mock('../../components/SupportPrompt.jsx', () => ({ default: () => null }))

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

const renderArticle = (path = '/news/art-1') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/news/:id" element={<NewsArticle />} />
        <Route path="/login" element={<p>Login page</p>} />
      </Routes>
    </MemoryRouter>
  )

const article = {
  id: 'art-1',
  headline: 'Test headline on malaria',
  subtitle: 'A short subtitle',
  body: '<p>Simple practical steps reduce malaria risk.</p>',
  hero_image_url: null,
  published_at: '2026-08-01T00:00:00Z',
  created_at: '2026-08-01T00:00:00Z',
  status: 'approved',
  author_id: 'u1',
  view_count: 5,
  like_count: 2,
  comment_count: 0,
  share_count: 1,
  repost_count: 0,
  gift_count: 0,
  profiles: { full_name: 'Dr Ada', display_name: 'ada', is_verified: true, verification_label: 'Verified Doctor' },
}

const state = (over = {}) => ({
  like_count: 2, comment_count: 0, share_count: 1, repost_count: 0, view_count: 6, gift_count: 0,
  liked: false, bookmarked: false, reposted: false, ...over,
})
const dbError = (message, code = 'P0001') => Object.assign(new Error(message), { code })
// One page of comments as newsRepository.getComments returns it (A87).
const commentPage = (rows, hasMore = false, cursor = null) => ({ rows, hasMore, cursor })
const comment = (over) => ({
  news_id: 'art-1', parent_id: null, deleted_at: null, created_at: '2026-08-02T10:00:00Z', user_id: 'u9',
  profiles: { full_name: 'Grace Bello' }, ...over,
})

async function open(path, story = article) {
  repo.getArticleById.mockResolvedValue(story)
  renderArticle(path)
  await screen.findByText('Test headline on malaria')
}

beforeEach(() => {
  vi.clearAllMocks()
  repo.getMoreApprovedNews.mockResolvedValue([])
  repo.recordView.mockResolvedValue({ counted: true, view_count: 6 })
  repo.getEngagement.mockResolvedValue(state())
  repo.getComments.mockResolvedValue(commentPage([]))
  repo.recordShare.mockResolvedValue({ counted: true, share_count: 2 })
  shareMocks.shareOrCopy.mockResolvedValue('copied')
  auth.user = null
  gift.props = null
  window.scrollTo = vi.fn()
  window.localStorage.clear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('NewsArticle route /news/:id', () => {
  it('shows a loading state, then renders a valid published article', async () => {
    repo.getArticleById.mockResolvedValue(article)
    renderArticle()

    expect(screen.getByText('Loading article…')).toBeInTheDocument()
    expect(await screen.findByText('Test headline on malaria')).toBeInTheDocument()
    expect(screen.getByText('A short subtitle')).toBeInTheDocument()
    expect(accessibleText(screen.getByText(/^By/))).toBe('By Dr AdaVerified Doctor')
    expect(screen.getByRole('link', { name: 'Dr Ada' })).toHaveAttribute('href', '/u/dr-ada-verified-doctor-u1')
    expect(screen.getByTestId('article-body').textContent).toContain('malaria')
    expect(screen.getAllByRole('button', { name: /share this article/i })).toHaveLength(2)
  })

  it('renders a proper not-found state for an unknown or unpublished article id', async () => {
    repo.getArticleById.mockResolvedValue(null)
    renderArticle('/news/no-such-id')

    expect(await screen.findByText('Article not available')).toBeInTheDocument()
    expect(screen.getByText(/may have been removed or is still under review/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /back to news/i })).toBeInTheDocument()
    expect(repo.recordView).not.toHaveBeenCalled()
  })

  it('renders a meaningful error state with a retry button when the fetch fails', async () => {
    repo.getArticleById.mockRejectedValueOnce(new Error('network down')).mockResolvedValueOnce(article)
    renderArticle()

    expect(await screen.findByText("Couldn't open this article")).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /retry/i }))
    expect(await screen.findByText('Test headline on malaria')).toBeInTheDocument()
  })

  it('does not crash when optional fields (subtitle, hero image, counts) are missing', async () => {
    const { like_count, comment_count, share_count, repost_count, gift_count, ...bare } = article
    void like_count; void comment_count; void share_count; void repost_count; void gift_count
    await open(undefined, { ...bare, subtitle: null, hero_image_url: null, view_count: null })
    expect(screen.getByRole('button', { name: 'Like this article' })).toBeInTheDocument()
  })

  it('a signed-out reader is not shown a pending story', async () => {
    repo.getArticleById.mockResolvedValue({ ...article, status: 'pending' })
    renderArticle()
    expect(await screen.findByText('Article not available')).toBeInTheDocument()
    expect(screen.getByText(/still under review/i)).toBeInTheDocument()
  })

  it('the writer previewing their own pending story sees no engagement row, share or gift', async () => {
    auth.user = { id: 'u1' }
    await open(undefined, { ...article, status: 'pending' })
    expect(screen.getByText('Under review')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /like this article/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /share this article/i })).toBeNull()
    expect(repo.recordView).not.toHaveBeenCalled()
    expect(repo.getEngagement).not.toHaveBeenCalled()
  })

  it('renders comment bodies through markdown instead of raw content', async () => {
    repo.getComments.mockResolvedValue(commentPage([comment({ id: 'c1', content: 'Some **bold text** and a [link](https://x.test)' })]))
    await open('/news/art-1?comments=1')
    const bold = await screen.findByText('bold text')
    expect(bold.tagName).toBe('STRONG')
    expect(screen.getByRole('link', { name: /link/i })).toHaveAttribute('href', 'https://x.test')
    expect(screen.queryByText('**bold text**')).not.toBeInTheDocument()
  })
})

describe('NewsArticle: views', () => {
  it('a signed-out reader is counted by a browser key that stays the same across visits', async () => {
    await open()
    await waitFor(() => expect(repo.recordView).toHaveBeenCalledTimes(1))
    const [id, key] = repo.recordView.mock.calls[0]
    expect(id).toBe('art-1')
    expect(key).toMatch(UUID)
    expect(window.localStorage.getItem('cf_reader_key')).toBe(key)
    expect(repo.getEngagement).not.toHaveBeenCalled()
    // the database's answer is what the row shows
    expect(await screen.findByText('6 views')).toBeInTheDocument()
  })

  it('a signed-in reader is counted by their account: no browser key is sent', async () => {
    auth.user = { id: 'reader-1' }
    await open()
    await waitFor(() => expect(repo.recordView).toHaveBeenCalledWith('art-1', null))
  })

  it('a failed view count never blanks the page', async () => {
    repo.recordView.mockRejectedValue(new Error('offline'))
    await open()
    await waitFor(() => expect(console.error).toHaveBeenCalledWith('[news] could not record the view:', expect.any(Error)))
    expect(screen.getByText('Test headline on malaria')).toBeInTheDocument()
    expect(screen.getByText('5 views')).toBeInTheDocument()
  })
})

describe('NewsArticle: the engagement row', () => {
  it('has seven items in the agreed order, each with a name that carries its count', async () => {
    repo.getEngagement.mockResolvedValue(state({ like_count: 3, comment_count: 1, share_count: 1200, repost_count: 1, gift_count: 2 }))
    auth.user = { id: 'reader-1' }
    await open()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Like this article, 3 likes' })).toBeInTheDocument())
    const row = document.querySelector('.cf-eng-row')
    const names = [...row.querySelectorAll('.cf-eng-item, .cf-eng-meta')].map((el) => el.getAttribute('aria-label') || accessibleText(el))
    expect(names).toEqual([
      'Like this article, 3 likes',
      'Comments, 1 comment',
      'Share this article, 1.2k shares',
      'Repost to the community feed, 1 repost',
      '6 views',
      'Send a gift to the author, 2 gifts',
      'Save this article',
    ])
  })

  it('a like shows at once, then the database answer; no notification is sent from the browser', async () => {
    auth.user = { id: 'reader-1' }
    let answer
    repo.engage.mockReturnValue(new Promise((r) => { answer = r }))
    await open()
    await waitFor(() => expect(repo.getEngagement).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Like this article, 2 likes' }))
    const pressed = screen.getByRole('button', { name: 'Unlike this article, 3 likes' })
    expect(pressed).toHaveAttribute('aria-pressed', 'true')
    expect(repo.engage).toHaveBeenCalledWith('art-1', 'like', true)
    answer(state({ like_count: 9, liked: true }))
    expect(await screen.findByRole('button', { name: 'Unlike this article, 9 likes' })).toBeInTheDocument()
    expect(notifyMock).not.toHaveBeenCalled()
  })

  it('a refused like is undone and the database message shown (throttle); other errors get plain words', async () => {
    auth.user = { id: 'reader-1' }
    await open()
    await waitFor(() => expect(repo.getEngagement).toHaveBeenCalled())
    repo.engage.mockRejectedValueOnce(dbError('You are doing that very often. Please wait a minute.'))
    fireEvent.click(screen.getByRole('button', { name: 'Like this article, 2 likes' }))
    expect(await screen.findByText('You are doing that very often. Please wait a minute.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Like this article, 2 likes' })).toHaveAttribute('aria-pressed', 'false')

    repo.engage.mockRejectedValueOnce(dbError('permission denied for table news_reactions', '42501'))
    fireEvent.click(screen.getByRole('button', { name: 'Like this article, 2 likes' }))
    expect(await screen.findByText('Could not update your like. Please try again.')).toBeInTheDocument()
    expect(screen.queryByText(/permission denied/)).toBeNull()
  })

  it('a second tap while the first is in flight is ignored', async () => {
    auth.user = { id: 'reader-1' }
    let answer
    repo.engage.mockReturnValue(new Promise((r) => { answer = r }))
    await open()
    await waitFor(() => expect(repo.getEngagement).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: /like this article/i }))
    fireEvent.click(screen.getByRole('button', { name: /unlike this article/i }))
    expect(repo.engage).toHaveBeenCalledTimes(1)
    answer(state({ like_count: 3, liked: true }))
    await screen.findByRole('button', { name: 'Unlike this article, 3 likes' })
  })

  it('signed-out readers are sent to log in when they like, repost or save', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: /repost to the community feed/i }))
    expect(await screen.findByText('Login page')).toBeInTheDocument()
    expect(repo.engage).not.toHaveBeenCalled()
  })

  it('reposts to the community feed and undoes it', async () => {
    auth.user = { id: 'reader-1' }
    await open()
    await waitFor(() => expect(repo.getEngagement).toHaveBeenCalled())
    repo.engage.mockResolvedValueOnce(state({ repost_count: 1, reposted: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Repost to the community feed' }))
    expect(await screen.findByText('Reposted to the community feed')).toBeInTheDocument()
    expect(repo.engage).toHaveBeenCalledWith('art-1', 'repost', true)
    repo.engage.mockResolvedValueOnce(state({ repost_count: 0, reposted: false }))
    fireEvent.click(screen.getByRole('button', { name: 'Undo repost, 1 repost' }))
    expect(await screen.findByText('Repost removed')).toBeInTheDocument()
    expect(repo.engage).toHaveBeenLastCalledWith('art-1', 'repost', false)
  })

  it('shows the reader’s saved state and removes the bookmark', async () => {
    auth.user = { id: 'reader-1' }
    repo.getEngagement.mockResolvedValue(state({ bookmarked: true }))
    await open()
    const saved = await screen.findByRole('button', { name: 'Remove from saved articles' })
    expect(saved).toHaveAttribute('aria-pressed', 'true')
    repo.engage.mockResolvedValueOnce(state({ bookmarked: false }))
    fireEvent.click(saved)
    expect(await screen.findByText('Removed from your saved articles')).toBeInTheDocument()
    expect(repo.engage).toHaveBeenCalledWith('art-1', 'bookmark', false)
  })
})

describe('NewsArticle: shares', () => {
  it('opens the share sheet; WhatsApp gets the article link and the share is counted once it happened', async () => {
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null)
    auth.user = { id: 'reader-1' }
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Share this article, 1 share' }))
    const sheet = screen.getByRole('dialog', { name: 'Share' })
    expect(repo.recordShare).not.toHaveBeenCalled()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Share on WhatsApp' }))
    const url = decodeURIComponent(opened.mock.calls[0][0])
    expect(url).toMatch(/^https:\/\/wa\.me\/\?text=/)
    expect(url).toContain('/news/test-headline-on-malaria-art-1')
    await waitFor(() => expect(repo.recordShare).toHaveBeenCalledWith('art-1', 'whatsapp', null))
    expect(await screen.findByRole('button', { name: 'Share this article, 2 shares' })).toBeInTheDocument()
    opened.mockRestore()
  })

  it('the top bar opens the same sheet; X is recorded as x, and a signed-out share sends the browser key', async () => {
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null)
    await open()
    fireEvent.click(screen.getAllByRole('button', { name: /share this article/i })[0])
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Share' })).getByRole('button', { name: 'Share on X' }))
    await waitFor(() => expect(repo.recordShare).toHaveBeenCalledWith('art-1', 'x', expect.stringMatching(UUID)))
    opened.mockRestore()
  })

  it('a share sheet closed without sharing records nothing', async () => {
    shareMocks.shareOrCopy.mockResolvedValue('dismissed')
    await open()
    fireEvent.click(screen.getAllByRole('button', { name: /share this article/i })[1])
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Share' })).getByRole('button', { name: 'Share' }))
    await waitFor(() => expect(shareMocks.shareOrCopy).toHaveBeenCalled())
    expect(shareMocks.shareOrCopy.mock.calls[0][0].url).toContain('/news/test-headline-on-malaria-art-1')
    expect(shareMocks.shareOrCopy.mock.calls[0][0]).not.toHaveProperty('files')
    expect(repo.recordShare).not.toHaveBeenCalled()
  })

  it('a copied link is recorded as a copy and confirmed to the reader', async () => {
    await open()
    fireEvent.click(screen.getAllByRole('button', { name: /share this article/i })[1])
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Share' })).getByRole('button', { name: 'Share' }))
    expect(await screen.findByText('Link copied. Paste it anywhere to share.')).toBeInTheDocument()
    await waitFor(() => expect(repo.recordShare).toHaveBeenCalledWith('art-1', 'copy', expect.stringMatching(UUID)))
  })
})

describe('NewsArticle: comment paging (A87)', () => {
  const threadsIn = (top) => within(top).getAllByRole('listitem').filter((li) => li.parentElement === top)
  const CURSOR = { created_at: '2026-08-02T10:01:00Z', id: 'c2' }

  it('shows the first page with "Show more comments"; the next page continues after the cursor, without repeats', async () => {
    repo.getComments
      .mockResolvedValueOnce(commentPage([
        comment({ id: 'c1', content: 'One', created_at: '2026-08-02T10:00:00Z' }),
        comment({ id: 'c2', content: 'Two', created_at: '2026-08-02T10:01:00Z' }),
        comment({ id: 'r1', parent_id: 'c1', content: 'Reply to one', created_at: '2026-08-02T10:05:00Z' }),
      ], true, CURSOR))
      .mockResolvedValueOnce(commentPage([
        comment({ id: 'c2', content: 'Two', created_at: '2026-08-02T10:01:00Z' }),   // already shown: not repeated
        comment({ id: 'c3', content: 'Three', created_at: '2026-08-02T10:02:00Z' }),
      ], false, { created_at: '2026-08-02T10:02:00Z', id: 'c3' }))
    await open('/news/art-1?comments=1')
    const top = await screen.findByRole('list', { name: 'Comments' })
    expect(threadsIn(top)).toHaveLength(2)
    expect(repo.getComments).toHaveBeenCalledWith('art-1')
    fireEvent.click(screen.getByRole('button', { name: 'Show more comments' }))
    await waitFor(() => expect(threadsIn(screen.getByRole('list', { name: 'Comments' }))).toHaveLength(3))
    expect(repo.getComments).toHaveBeenLastCalledWith('art-1', { after: CURSOR })
    expect(threadsIn(screen.getByRole('list', { name: 'Comments' })).map((li) => li.querySelector('div > div')?.textContent || li.textContent)
      .join('|')).toMatch(/One.*\|.*Two.*\|.*Three/)
    expect(screen.getByText('Reply to one')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show more comments' })).toBeNull()
    expect(screen.getByText('1 more comment loaded.')).toBeInTheDocument()
  })

  it('each further page continues from the one before it (the cursor moves on)', async () => {
    const at = (id, m) => ({ created_at: `2026-08-02T10:0${m}:00Z`, id })
    repo.getComments
      .mockResolvedValueOnce(commentPage([comment({ id: 'c1', content: 'One', created_at: at('c1', 0).created_at })], true, at('c1', 0)))
      .mockResolvedValueOnce(commentPage([comment({ id: 'c2', content: 'Two', created_at: at('c2', 1).created_at })], true, at('c2', 1)))
      .mockResolvedValueOnce(commentPage([comment({ id: 'c3', content: 'Three', created_at: at('c3', 2).created_at })], false, at('c3', 2)))
    await open('/news/art-1?comments=1')
    await screen.findByText('One')
    fireEvent.click(screen.getByRole('button', { name: 'Show more comments' }))
    await screen.findByText('Two')
    expect(repo.getComments).toHaveBeenLastCalledWith('art-1', { after: at('c1', 0) })
    fireEvent.click(screen.getByRole('button', { name: 'Show more comments' }))
    await screen.findByText('Three')
    expect(repo.getComments).toHaveBeenLastCalledWith('art-1', { after: at('c2', 1) })
    expect(screen.queryByRole('button', { name: 'Show more comments' })).toBeNull()
  })

  it('a comment posted before the next page loads stays, and the older ones arrive above it', async () => {
    auth.user = { id: 'reader-1' }
    repo.getComments
      .mockResolvedValueOnce(commentPage([comment({ id: 'c1', content: 'Oldest', created_at: '2026-08-02T10:00:00Z' })], true, { created_at: '2026-08-02T10:00:00Z', id: 'c1' }))
      .mockResolvedValueOnce(commentPage([comment({ id: 'c2', content: 'Middle', created_at: '2026-08-02T11:00:00Z' })], false, { created_at: '2026-08-02T11:00:00Z', id: 'c2' }))
    repo.addComment.mockResolvedValue(comment({ id: 'mine', content: 'My new comment', user_id: 'reader-1', created_at: '2026-08-03T09:00:00Z' }))
    await open('/news/art-1?comments=1')
    await screen.findByText('Oldest')
    fireEvent.change(screen.getByLabelText('Add a comment'), { target: { value: 'My new comment' } })
    fireEvent.click(screen.getByRole('button', { name: /^Post/ }))
    await screen.findByText('My new comment')
    fireEvent.click(screen.getByRole('button', { name: 'Show more comments' }))
    await screen.findByText('Middle')
    // The cursor is the last comment loaded from the server, not the one posted here.
    expect(repo.getComments).toHaveBeenLastCalledWith('art-1', { after: { created_at: '2026-08-02T10:00:00Z', id: 'c1' } })
    const text = screen.getByRole('list', { name: 'Comments' }).textContent
    expect(text.indexOf('Oldest')).toBeLessThan(text.indexOf('Middle'))
    expect(text.indexOf('Middle')).toBeLessThan(text.indexOf('My new comment'))
  })

  it('a failed next page says so and keeps the button; trying again works', async () => {
    repo.getComments
      .mockResolvedValueOnce(commentPage([comment({ id: 'c1', content: 'One' })], true, CURSOR))
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(commentPage([comment({ id: 'c3', content: 'Three', created_at: '2026-08-02T10:02:00Z' })], false, null))
    await open('/news/art-1?comments=1')
    await screen.findByText('One')
    fireEvent.click(screen.getByRole('button', { name: 'Show more comments' }))
    expect(await screen.findByText('More comments could not be loaded. Try again.')).toBeInTheDocument()
    expect(screen.getByText('One')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show more comments' }))
    expect(await screen.findByText('Three')).toBeInTheDocument()
    expect(screen.queryByText('More comments could not be loaded. Try again.')).toBeNull()
  })

  it('while the next page loads, the button is busy and a second tap sends nothing', async () => {
    let resolve
    repo.getComments
      .mockResolvedValueOnce(commentPage([comment({ id: 'c1', content: 'One' })], true, CURSOR))
      .mockReturnValueOnce(new Promise((r) => { resolve = r }))
    await open('/news/art-1?comments=1')
    await screen.findByText('One')
    fireEvent.click(screen.getByRole('button', { name: 'Show more comments' }))
    const busy = await screen.findByRole('button', { name: 'Loading comments…' })
    expect(busy).toBeDisabled()
    expect(busy).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(busy)
    expect(repo.getComments).toHaveBeenCalledTimes(2)
    resolve(commentPage([], false, CURSOR))
    await waitFor(() => expect(screen.queryByRole('button', { name: /Loading comments|Show more comments/ })).toBeNull())
  })
})

describe('NewsArticle: comments and replies', () => {
  it('opens from the list link (?comments=1): loading, then the empty state', async () => {
    let resolve
    repo.getComments.mockReturnValue(new Promise((r) => { resolve = r }))
    await open('/news/art-1?comments=1')
    expect(screen.getByText('Loading comments…')).toBeInTheDocument()
    resolve(commentPage([]))
    expect(await screen.findByText('Be the first to comment.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Log in to comment' })).toBeInTheDocument()
  })

  it('opens and closes with the comments button', async () => {
    await open()
    const btn = screen.getByRole('button', { name: 'Comments' })
    expect(btn).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(btn)
    expect(btn).toHaveAttribute('aria-expanded', 'true')
    expect(await screen.findByRole('heading', { name: 'Comments' })).toBeInTheDocument()
  })

  it('a load failure says so and offers to try again', async () => {
    repo.getComments.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(commentPage([comment({ id: 'c1', content: 'Back again' })]))
    await open('/news/art-1?comments=1')
    expect(await screen.findByText(/Comments could not be loaded/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Back again')).toBeInTheDocument()
  })

  it('nests replies under their comment and keeps a removed comment that has replies as a placeholder', async () => {
    repo.getComments.mockResolvedValue(commentPage([
      comment({ id: 'c1', content: 'First thought', created_at: '2026-08-02T10:00:00Z' }),
      comment({ id: 'c2', content: '', deleted_at: '2026-08-02T12:00:00Z', created_at: '2026-08-02T11:00:00Z' }),
      comment({ id: 'r1', parent_id: 'c1', content: 'A reply', created_at: '2026-08-02T10:30:00Z', profiles: { full_name: 'Musa Ali' } }),
      comment({ id: 'r2', parent_id: 'c2', content: 'Reply to removed', created_at: '2026-08-02T11:30:00Z' }),
      comment({ id: 'c3', content: '', deleted_at: '2026-08-02T13:00:00Z', created_at: '2026-08-02T12:30:00Z' }),
    ]))
    await open('/news/art-1?comments=1')
    const top = await screen.findByRole('list', { name: 'Comments' })
    const threads = within(top).getAllByRole('listitem').filter((li) => li.parentElement === top)
    expect(threads).toHaveLength(2)
    expect(within(threads[0]).getByRole('list', { name: 'Replies to Grace Bello' })).toHaveTextContent('A reply')
    expect(threads[1]).toHaveTextContent('This comment was removed.')
    expect(within(threads[1]).getByRole('list', { name: 'Replies to a removed comment' })).toHaveTextContent('Reply to removed')
  })

  it('posts a comment through the database, shows it and counts it; no notification from the browser', async () => {
    auth.user = { id: 'reader-1' }
    repo.addComment.mockResolvedValue(comment({ id: 'c9', content: 'Useful, thank you', user_id: 'reader-1', profiles: { full_name: 'Reader One' } }))
    await open('/news/art-1?comments=1')
    await screen.findByText('Be the first to comment.')
    fireEvent.change(screen.getByRole('textbox', { name: 'Add a comment' }), { target: { value: '  Useful, thank you  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    expect(await screen.findByText('Useful, thank you')).toBeInTheDocument()
    expect(repo.addComment).toHaveBeenCalledWith('art-1', 'Useful, thank you', null)
    expect(screen.getByRole('textbox', { name: 'Add a comment' })).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Comments, 1 comment' })).toBeInTheDocument()
    expect(notifyMock).not.toHaveBeenCalled()
  })

  it('a refused comment keeps the draft and shows the database reason', async () => {
    auth.user = { id: 'reader-1' }
    repo.addComment.mockRejectedValue(dbError('You are commenting very quickly. Please wait a minute.'))
    await open('/news/art-1?comments=1')
    await screen.findByText('Be the first to comment.')
    fireEvent.change(screen.getByRole('textbox', { name: 'Add a comment' }), { target: { value: 'Hello' } })
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() => expect(toastShow).toHaveBeenCalledWith('You are commenting very quickly. Please wait a minute.', { type: 'error' }))
    expect(screen.getByRole('textbox', { name: 'Add a comment' })).toHaveValue('Hello')
  })

  it('Post is disabled while posting, for an empty comment, and over 2,000 characters', async () => {
    auth.user = { id: 'reader-1' }
    let resolve
    repo.addComment.mockReturnValue(new Promise((r) => { resolve = r }))
    await open('/news/art-1?comments=1')
    await screen.findByText('Be the first to comment.')
    const box = screen.getByRole('textbox', { name: 'Add a comment' })
    expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled()
    fireEvent.change(box, { target: { value: 'x'.repeat(2001) } })
    expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled()
    expect(screen.getByText('1 characters over the limit')).toBeInTheDocument()
    fireEvent.change(box, { target: { value: 'Once only' } })
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    fireEvent.click(screen.getByRole('button', { name: 'Posting…' }))
    expect(repo.addComment).toHaveBeenCalledTimes(1)
    resolve(comment({ id: 'c5', content: 'Once only' }))
    expect(await screen.findByText('Once only')).toBeInTheDocument()
  })

  it('replies to a comment (a reply to a reply goes to the top comment)', async () => {
    auth.user = { id: 'reader-1' }
    repo.getComments.mockResolvedValue(commentPage([
      comment({ id: 'c1', content: 'First thought' }),
      comment({ id: 'r1', parent_id: 'c1', content: 'A reply', profiles: { full_name: 'Musa Ali' }, created_at: '2026-08-02T10:30:00Z' }),
    ]))
    repo.addComment.mockResolvedValue(comment({ id: 'r2', parent_id: 'c1', content: 'Agreed', user_id: 'reader-1', created_at: '2026-08-02T11:00:00Z' }))
    await open('/news/art-1?comments=1')
    fireEvent.click(await screen.findByRole('button', { name: 'Reply to Musa Ali' }))
    const box = screen.getByRole('textbox', { name: 'Reply to Musa Ali' })
    expect(box).toHaveFocus()
    fireEvent.change(box, { target: { value: 'Agreed' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Post' })[1])
    await waitFor(() => expect(repo.addComment).toHaveBeenCalledWith('art-1', 'Agreed', 'c1'))
    expect(within(screen.getByRole('list', { name: 'Replies to Grace Bello' })).getByText('Agreed')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Reply to Musa Ali' })).toBeNull()
  })

  it('deletes the reader’s own comment after confirming; one with replies stays as a placeholder', async () => {
    auth.user = { id: 'reader-1' }
    repo.getComments.mockResolvedValue(commentPage([
      comment({ id: 'c1', content: 'Mine', user_id: 'reader-1' }),
      comment({ id: 'r1', parent_id: 'c1', content: 'Their reply', created_at: '2026-08-02T10:30:00Z' }),
      comment({ id: 'c2', content: 'Also mine', user_id: 'reader-1', created_at: '2026-08-02T11:00:00Z' }),
    ]))
    await open('/news/art-1?comments=1', { ...article, comment_count: 3 })
    const mine = await screen.findAllByRole('button', { name: 'Delete your comment' })
    expect(mine).toHaveLength(2)

    repo.deleteComment.mockResolvedValueOnce({ id: 'c1', removed: 'blanked', comment_count: 2 })
    fireEvent.click(mine[0])
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Delete your comment?' })).getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('This comment was removed.')).toBeInTheDocument()
    expect(screen.getByText('Their reply')).toBeInTheDocument()
    expect(repo.deleteComment).toHaveBeenCalledWith('c1')
    expect(screen.getByRole('button', { name: 'Comments, 2 comments' })).toBeInTheDocument()

    repo.deleteComment.mockResolvedValueOnce({ id: 'c2', removed: 'deleted', comment_count: 1 })
    fireEvent.click(screen.getByRole('button', { name: 'Delete your comment' }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByText('Also mine')).toBeNull())
    expect(screen.getByRole('button', { name: 'Comments, 1 comment' })).toBeInTheDocument()
  })

  it('a failed delete keeps the comment and says so', async () => {
    auth.user = { id: 'reader-1' }
    repo.getComments.mockResolvedValue(commentPage([comment({ id: 'c1', content: 'To delete', user_id: 'reader-1' })]))
    repo.deleteComment.mockRejectedValue(new Error('network'))
    await open('/news/art-1?comments=1')
    fireEvent.click(await screen.findByRole('button', { name: 'Delete your comment' }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(toastShow).toHaveBeenCalledWith('Could not delete your comment. Please try again.', { type: 'error' }))
    expect(screen.getByText('To delete')).toBeInTheDocument()
  })

  it('offers no reply or delete to signed-out readers', async () => {
    repo.getComments.mockResolvedValue(commentPage([comment({ id: 'c1', content: 'Hello' })]))
    await open('/news/art-1?comments=1')
    await screen.findByText('Hello')
    expect(screen.queryByRole('button', { name: /reply to/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /delete your comment/i })).toBeNull()
  })
})

describe('NewsArticle: gifts to the writers', () => {
  const DANIEL = '20000000-0000-4000-8000-000000000002'
  const story = {
    ...article,
    news_contributors: [{ user_id: DANIEL, position: 1, display_name: 'Daniel Okafor', profiles: { id: DANIEL, full_name: 'Daniel Okafor' } }],
  }

  it('opens from the list link (?gift=1) with the story and its writers, lead first', async () => {
    auth.user = { id: 'reader-1' }
    await open('/news/art-1?gift=1', story)
    expect(screen.getByRole('dialog', { name: 'Send a gift' })).toBeInTheDocument()
    expect(gift.props.newsId).toBe('art-1')
    expect(gift.props.recipients.map((r) => [r.id, r.role])).toEqual([['u1', 'lead'], [DANIEL, 'coauthor']])
    expect(gift.props).not.toHaveProperty('postId')
  })

  it('after a gift the counts are read again from the database', async () => {
    auth.user = { id: 'reader-1' }
    await open(undefined, story)
    await waitFor(() => expect(repo.getEngagement).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Send a gift to the author' }))
    repo.getEngagement.mockResolvedValue(state({ gift_count: 1 }))
    gift.props.onSent({ recipientId: DANIEL, coins: 5 })
    expect(await screen.findByRole('button', { name: 'Send a gift to the author, 1 gift' })).toBeInTheDocument()
  })

  it('signed-out readers are sent to log in', async () => {
    await open(undefined, story)
    fireEvent.click(screen.getByRole('button', { name: 'Send a gift to the author' }))
    expect(await screen.findByText('Login page')).toBeInTheDocument()
  })
})

describe('NewsArticle: several authors (Phase 3)', () => {
  const DANIEL = '20000000-0000-4000-8000-000000000002'
  const MARY = '30000000-0000-4000-8000-000000000003'
  const withCoauthors = {
    ...article,
    news_contributors: [
      { user_id: MARY, position: 2, display_name: 'Mary Eze', profiles: { id: MARY, full_name: 'Mary Eze' } },
      { user_id: DANIEL, position: 1, display_name: 'Daniel Okafor', profiles: { id: DANIEL, full_name: 'Daniel Okafor', is_verified: true, specialty: 'Paediatrics' } },
    ],
  }

  it('names the lead writer and the co-authors in order, each linked, with roles in the author list', async () => {
    await open(undefined, withCoauthors)
    expect(accessibleText(screen.getByText(/^By/))).toBe('By Dr Ada, Daniel Okafor and Mary Eze')
    expect(screen.getByRole('link', { name: 'Daniel Okafor' })).toHaveAttribute('href', `/u/daniel-okafor-paediatrics-${DANIEL}`)
    fireEvent.click(screen.getByRole('button', { name: 'All authors (3)' }))
    const roles = screen.getByRole('list', { name: 'Authors of this story' }).textContent
    expect(roles).toMatch(/Dr Ada.*Lead writer.*Daniel Okafor.*Co-author.*Mary Eze.*Co-author/)
  })

  it('offers nothing to readers who are not credited', async () => {
    auth.user = { id: 'reader-9' }
    await open(undefined, withCoauthors)
    expect(screen.queryByRole('button', { name: 'Remove my name' })).toBeNull()
  })

  it('a credited co-author can remove their name, after confirming', async () => {
    auth.user = { id: DANIEL }
    await open(undefined, withCoauthors)
    fireEvent.click(screen.getByRole('button', { name: 'Remove my name' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Remove your name from this story?' })
    expect(dialog).toHaveTextContent(/the lead writer is told/)
    repo.leaveByline.mockResolvedValue({ id: 'art-1', contributors: [{ user_id: MARY, name: 'Mary Eze' }] })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove my name' }))
    await waitFor(() => expect(toastShow).toHaveBeenCalledWith('Your name was removed from this story.', { type: 'success' }))
    expect(accessibleText(screen.getByText(/^By/))).toBe('By Dr Ada and Mary Eze')
    expect(screen.queryByRole('button', { name: 'Remove my name' })).toBeNull()
  })

  it('keeps the credit and says why when removing it fails', async () => {
    auth.user = { id: DANIEL }
    await open(undefined, withCoauthors)
    fireEvent.click(screen.getByRole('button', { name: 'Remove my name' }))
    repo.leaveByline.mockRejectedValue(new Error('You are not credited on this story.'))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove my name' }))
    await waitFor(() => expect(toastShow).toHaveBeenCalledWith('You are not credited on this story.', { type: 'error' }))
    expect(accessibleText(screen.getByText(/^By/))).toBe('By Dr Ada, Daniel Okafor and Mary Eze')
  })
})

// Phase 5: one address per story, semantic structure, dates, related stories.
describe('NewsArticle: address, structure and related stories (Phase 5)', () => {
  const ID = '5a6f2c4e-1111-4222-8333-944455556666'
  const story = { ...article, id: ID, hero_image_url: 'https://x.supabase.co/storage/v1/object/public/news-images/h.jpg' }
  const CANONICAL = `/news/test-headline-on-malaria-${ID}`
  function Where() { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output> }
  const renderAt = (path) => render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/news/:id" element={<><NewsArticle /><Where /></>} /></Routes>
    </MemoryRouter>
  )

  it('replaces a bare id or an old headline with the canonical address, keeping the query, without reloading', async () => {
    for (const path of [`/news/${ID}?comments=1`, `/news/old-headline-${ID}?comments=1`]) {
      repo.getArticleById.mockClear()
      repo.getArticleById.mockResolvedValue(story)
      const { unmount } = renderAt(path)
      await screen.findByText('Test headline on malaria')
      await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(`${CANONICAL}?comments=1`))
      expect(repo.getArticleById).toHaveBeenCalledTimes(1)
      unmount()
    }
  })

  it('leaves the address alone for a writer previewing an unpublished story', async () => {
    auth.user = { id: 'u1' }
    repo.getArticleById.mockResolvedValue({ ...story, status: 'pending' })
    renderAt(`/news/${ID}`)
    await screen.findByText('Under review')
    expect(screen.getByTestId('where').textContent).toBe(`/news/${ID}`)
  })

  it('is an article labelled by its headline, the only h1; dates are machine-readable', async () => {
    repo.getArticleById.mockResolvedValue(story)
    renderAt(CANONICAL)
    await screen.findByText('Test headline on malaria')
    expect(screen.getByRole('article', { name: 'Test headline on malaria' })).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    const times = document.querySelectorAll('time')
    expect([...times].map((t) => t.getAttribute('datetime'))).toEqual(['2026-08-01T00:00:00.000Z'])
    expect(screen.queryByText(/Updated/)).toBeNull()
    // A story from before image descriptions: the main image is decorative (empty alt) rather than a second
    // reading of the headline just above it (A89).
    const hero = document.querySelector('figure img')
    expect(hero).toHaveAttribute('alt', '')
    expect(hero).toHaveAttribute('fetchpriority', 'high')
  })

  it('the main image is described by the writer\'s description when the story has one (A89)', async () => {
    repo.getArticleById.mockResolvedValue({ ...story, hero_image_alt: 'A nurse vaccinating a child at a Kano clinic' })
    renderAt(CANONICAL)
    expect(await screen.findByRole('img', { name: 'A nurse vaccinating a child at a Kano clinic' })).toHaveAttribute('fetchpriority', 'high')
  })

  it('shows "Updated" when the story changed on a later day, not for a same-day change', async () => {
    repo.getArticleById.mockResolvedValue({ ...story, updated_at: '2026-08-03T09:30:00Z' })
    const { unmount } = renderAt(CANONICAL)
    await screen.findByText('Test headline on malaria')
    expect(accessibleText(screen.getByText(/Updated/).parentElement)).toMatch(/August 1, 2026 · Updated August 3, 2026/)
    expect([...document.querySelectorAll('time')].map((t) => t.getAttribute('datetime'))).toEqual(['2026-08-01T00:00:00.000Z', '2026-08-03T09:30:00.000Z'])
    unmount()
    repo.getArticleById.mockResolvedValue({ ...story, updated_at: '2026-08-01T05:00:00Z' })
    renderAt(CANONICAL)
    await screen.findByText('Test headline on malaria')
    expect(screen.queryByText(/Updated/)).toBeNull()
  })

  it('links more stories at their canonical addresses, asking for the same writer\'s first', async () => {
    const other = { id: 'b16f2c4e-1111-4222-8333-944455556666', headline: 'Malaria nets for schools', published_at: '2026-07-30T00:00:00Z' }
    repo.getMoreApprovedNews.mockResolvedValue([other])
    repo.getArticleById.mockResolvedValue(story)
    renderAt(CANONICAL)
    await screen.findByText('Test headline on malaria')
    expect(await screen.findByRole('heading', { level: 2, name: 'More from CareFind News' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Malaria nets for schools/ })).toHaveAttribute('href', `/news/malaria-nets-for-schools-${other.id}`)
    expect(repo.getMoreApprovedNews).toHaveBeenCalledWith(ID, 'u1')
  })
})

describe('NewsArticle: health content labels and reports (Phase 11.3)', () => {
  it('ordinary news carries no label', async () => {
    await open('/news/art-1', { ...article, content_label: 'news' })
    expect(screen.queryByRole('complementary', { name: /reviewed|official|sponsored/i })).toBeNull()
  })

  it('a clinician review names the reviewer, their role and the date, and links their profile', async () => {
    repo.getReviewer.mockResolvedValue({ id: 'd1', display_name: 'Dr Bisi', full_name: 'Bisi Ade', verification_label: 'Medical doctor', is_verified: true })
    await open('/news/art-1', { ...article, content_label: 'clinician_reviewed', clinical_reviewer_id: 'd1', clinical_reviewed_at: '2026-12-01T10:00:00Z' })
    const box = screen.getByRole('complementary', { name: 'Reviewed by a clinician' })
    await waitFor(() => expect(box.textContent).toContain('Reviewed by Dr Bisi (Medical doctor) on 1 December 2026'))
    expect(box.textContent).toContain('not personal medical advice')
    expect(within(box).getByRole('link', { name: /reviewer’s profile/ })).toHaveAttribute('href', expect.stringContaining('d1'))
    expect(repo.getReviewer).toHaveBeenCalledWith('d1')
  })

  it('while the reviewer cannot be read, the label still says a verified professional reviewed it', async () => {
    repo.getReviewer.mockRejectedValue(new Error('offline'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await open('/news/art-1', { ...article, content_label: 'clinician_reviewed', clinical_reviewer_id: 'd1', clinical_reviewed_at: '2026-12-01T10:00:00Z' })
    const box = screen.getByRole('complementary', { name: 'Reviewed by a clinician' })
    await waitFor(() => expect(repo.getReviewer).toHaveBeenCalled())
    expect(box.textContent).toContain('Reviewed by a verified professional on')
    expect(box.textContent).not.toContain('no longer available')
  })

  it('official information names the source and links it', async () => {
    await open('/news/art-1', { ...article, content_label: 'official_public_health', label_source_name: 'NCDC', label_source_url: 'https://ncdc.gov.ng/diseases' })
    const official = screen.getByRole('complementary', { name: 'Official public health information' })
    expect(within(official).getByRole('link', { name: 'Open NCDC' })).toHaveAttribute('href', 'https://ncdc.gov.ng/diseases')
  })

  it('sponsored content says who paid and that it is not medical advice', async () => {
    await open('/news/art-1', { ...article, content_label: 'sponsored', sponsor_name: 'Acme Pharma' })
    expect(screen.getByRole('complementary', { name: 'Sponsored' }).textContent)
      .toContain('Paid for by Acme Pharma. This is advertising, not medical advice')
  })

  it('a signed-in reader reports an article with a health reason', async () => {
    auth.user = { id: 'reader-9' }
    repo.reportArticle.mockResolvedValue('sent')
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Report this article' }))
    const dialog = screen.getByRole('dialog', { name: 'Report this article' })
    fireEvent.click(within(dialog).getByRole('button', { name: /Dangerous health advice/ }))
    await waitFor(() => expect(repo.reportArticle).toHaveBeenCalledWith('art-1', 'reader-9', 'Dangerous health advice'))
    await waitFor(() => expect(toastShow).toHaveBeenCalledWith('Thanks. A moderator will review this article.', { type: 'success' }))
    expect(screen.queryByRole('dialog', { name: 'Report this article' })).toBeNull()
  })

  it('a repeated report is acknowledged, and a failure says so', async () => {
    auth.user = { id: 'reader-9' }
    repo.reportArticle.mockResolvedValueOnce('already').mockRejectedValueOnce(new Error('network'))
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Report this article' }))
    fireEvent.click(screen.getByRole('button', { name: /^Spam/ }))
    await waitFor(() => expect(toastShow).toHaveBeenCalledWith('You have already reported this article. A moderator will review it.', { type: 'success' }))
    fireEvent.click(screen.getByRole('button', { name: 'Report this article' }))
    fireEvent.click(screen.getByRole('button', { name: /^Spam/ }))
    await waitFor(() => expect(toastShow).toHaveBeenCalledWith('The report could not be sent. Please try again.', { type: 'error' }))
  })

  it('signed out, the reader is offered sign-in; the writer is not offered to report their own story', async () => {
    await open()
    expect(screen.getByRole('link', { name: 'Sign in to report this article' })).toHaveAttribute('href', '/login')
    cleanup()
    auth.user = { id: article.author_id }
    await open()
    expect(screen.queryByRole('button', { name: 'Report this article' })).toBeNull()
  })
})
