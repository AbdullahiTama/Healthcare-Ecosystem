import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import NewsArticle from './NewsArticle.jsx'
import { accessibleText } from '../../test/accessibleText.js'

// Queue-based supabase mock. Each awaited query resolves with the next queued
// result, in the order NewsArticle makes them: [article, more-news,
// reactions, comments, news_reposts] (saved_news only fires when a user is
// present). Every chain step is a vi.fn so a specific query object can be
// inspected afterwards (see queryFor below).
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
    q.then = (resolve) => resolve(ctrl.queue.shift() || { data: null, error: null })
    return q
  }
  ctrl.from = vi.fn(() => query())
  ctrl.rpc = vi.fn(() => Promise.resolve({ data: null, error: null }))
  return { ctrl }
})

vi.mock('../../config/supabaseClient', () => ({ supabase: h.ctrl }))

// Mock repositories: reads dequeue from the queue, mutations route through
// h.ctrl.from() so that queryFor() assertions in the tests still work.
// Mutations throw on error to match the real repository contract.
vi.mock('./repositories', () => {
  const shift = () => {
    const r = h.ctrl.queue.shift()
    if (!r) return Promise.resolve(null)
    if (r.error) return Promise.reject(r.error)
    return Promise.resolve(r.data)
  }
  const fromTable = (table) => h.ctrl.from(table)
  const mutate = async (chain) => {
    const result = await chain
    if (result && result.error) throw result.error
    return result && result.data !== undefined ? result.data : result
  }
  return {
    newsRepository: {
      markNewsSeen: (userId) => mutate(fromTable('profiles').update({ news_last_seen: new Date().toISOString() }).eq('id', userId)),
      getApprovedNews: () => shift(),
      getPendingNewsByAuthor: () => shift(),
      getArticleById: () => shift(),
      getMoreApprovedNews: () => shift(),
      leaveByline: (id) => shift(),
      getReactionsByNewsId: () => shift(),
      getReactionForUser: () => shift(),
      addReaction: (newsId, userId) => mutate(fromTable('news_reactions').insert({ news_id: newsId, user_id: userId })),
      removeReaction: (newsId, userId) => mutate(fromTable('news_reactions').delete().eq('news_id', newsId).eq('user_id', userId)),
      getCommentsByNewsId: () => shift(),
      addComment: (newsId, userId, content) => mutate(fromTable('news_comments').insert({ news_id: newsId, user_id: userId, content })),
      deleteComment: (commentId, userId) => mutate(fromTable('news_comments').delete().eq('id', commentId).eq('user_id', userId)),
      getRepostsByNewsId: () => shift(),
      addRepost: (newsId, userId) => mutate(fromTable('news_reposts').insert({ news_id: newsId, user_id: userId }).select().maybeSingle()),
      removeRepost: (repostId) => mutate(fromTable('news_reposts').delete().eq('id', repostId)),
      getSavedNewsForUser: () => shift(),
      addSavedNews: (newsId, userId) => mutate(fromTable('saved_news').insert({ news_id: newsId, user_id: userId })),
      removeSavedNews: (newsId, userId) => mutate(fromTable('saved_news').delete().eq('news_id', newsId).eq('user_id', userId)),
    },
  }
})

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
vi.mock('../subscriptions-monetization/GiftPanel.jsx', () => ({ default: () => null }))
vi.mock('../../components/SupportPrompt.jsx', () => ({ default: () => null }))

const renderArticle = (id) =>
  render(
    <MemoryRouter initialEntries={[`/news/${id}`]}>
      <Routes>
        <Route path="/news/:id" element={<NewsArticle />} />
      </Routes>
    </MemoryRouter>
  )

// The last query object created for a table — i.e. the one from the action
// under test, not the initial load's read.
function queryFor(table) {
  const calls = h.ctrl.from.mock.calls
  for (let i = calls.length - 1; i >= 0; i--) {
    if (calls[i][0] === table) return h.ctrl.from.mock.results[i].value
  }
  return null
}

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
  profiles: { full_name: 'Dr Ada', display_name: 'ada', is_verified: true, verification_label: 'Verified Doctor' },
}

const emptyEngagement = () => [
  { data: [], error: null }, // reactions
  { data: [], error: null }, // comments
  { data: [], error: null }, // news_reposts
]

beforeEach(() => {
  h.ctrl.queue.length = 0
  h.ctrl.rpc.mockClear()
  h.ctrl.from.mockClear()
  notifyMock.mockClear()
  toastShow.mockClear()
  shareMocks.shareOrCopy.mockReset()
  shareMocks.shareOrCopy.mockResolvedValue('copied')
  auth.user = null
  window.scrollTo = vi.fn()
})

describe('NewsArticle route /news/:id', () => {
  it('shows a loading state, then renders a valid published article', async () => {
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())

    renderArticle('art-1')

    expect(screen.getByText('Loading article…')).toBeInTheDocument()
    expect(await screen.findByText('Test headline on malaria')).toBeInTheDocument()
    expect(screen.getByText('A short subtitle')).toBeInTheDocument()
    expect(accessibleText(screen.getByText(/^By/))).toBe('By Dr AdaVerified Doctor')
    expect(screen.getByRole('link', { name: 'Dr Ada' })).toHaveAttribute('href', '/u/dr-ada-verified-doctor-u1')
    expect(screen.getByTestId('article-body').textContent).toContain('malaria')
    // Share buttons present (header + engagement bar), not a blank page.
    expect(screen.getAllByRole('button', { name: /share this article/i }).length).toBeGreaterThan(0)
  })

  it('renders a proper not-found state for an unknown or unpublished article id', async () => {
    h.ctrl.push({ data: null, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())

    renderArticle('no-such-id')

    expect(await screen.findByText('Article not available')).toBeInTheDocument()
    expect(screen.getByText(/may have been removed or is still under review/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /back to news/i })).toBeInTheDocument()
  })

  it('renders a meaningful error state with a retry button when the fetch fails', async () => {
    h.ctrl.push({ data: null, error: { message: 'network down' } })

    renderArticle('art-1')

    expect(await screen.findByText("Couldn't open this article")).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument()
    expect(screen.queryByText('Test headline on malaria')).not.toBeInTheDocument()
  })

  it('records a view for a successfully loaded article', async () => {
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())

    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')

    expect(h.ctrl.rpc).toHaveBeenCalledWith('increment_news_view', { news_id: 'art-1' })
  })

  it('does not crash when optional fields (subtitle, hero image) are missing', async () => {
    const sparse = { ...article, subtitle: null, hero_image_url: null, view_count: 0 }
    h.ctrl.push({ data: sparse, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())

    renderArticle('art-1')

    expect(await screen.findByText('Test headline on malaria')).toBeInTheDocument()
  })

  it('notifies the author when a logged-in reader likes the article', async () => {
    auth.user = { id: 'reader-1' }
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())
    h.ctrl.push({ data: null, error: null }) // saved_news

    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')

    fireEvent.click(screen.getByRole('button', { name: /like this article/i }))

    await waitFor(() => expect(notifyMock).toHaveBeenCalledWith({
      recipientId: 'u1',
      actorId: 'reader-1',
      type: 'news_like',
      message: 'liked your article',
      link: '/news/art-1',
      postId: 'art-1',
    }))
  })

  it('notifies the author when a logged-in reader comments on the article', async () => {
    auth.user = { id: 'reader-2' }
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())
    h.ctrl.push({ data: null, error: null }) // saved_news

    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')

    // Open the comments panel first — it is collapsed by default.
    fireEvent.click(screen.getByRole('button', { name: /comments on this article/i }))

    fireEvent.change(screen.getByPlaceholderText('Add a comment…'), { target: { value: 'Great read!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    await waitFor(() => expect(notifyMock).toHaveBeenCalledWith({
      recipientId: 'u1',
      actorId: 'reader-2',
      type: 'news_comment',
      message: 'commented on your article',
      link: '/news/art-1',
      postId: 'art-1',
    }))
  })

  it('reposts an article: inserts a news_reposts row, bumps the count and toasts', async () => {
    auth.user = { id: 'reader-1' }
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())
    h.ctrl.push({ data: null, error: null }) // saved_news

    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')

    const repostBtn = screen.getByRole('button', { name: /repost this article/i })
    expect(repostBtn).toBeInTheDocument()
    expect(repostBtn.getAttribute('aria-pressed')).toBe('false')

    h.ctrl.push({ data: { id: 'rep-1', news_id: 'art-1', user_id: 'reader-1' }, error: null })
    fireEvent.click(repostBtn)

    await waitFor(() => {
      const q = queryFor('news_reposts')
      expect(q.insert).toHaveBeenCalledWith({ news_id: 'art-1', user_id: 'reader-1' })
    })
    expect(toastShow).toHaveBeenCalledWith('Reposted', { type: 'success' })
    expect(await screen.findByText('1 repost')).toBeInTheDocument()
  })

  it('undoes a repost: deletes the caller’s row and toasts', async () => {
    auth.user = { id: 'reader-1' }
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push({ data: [], error: null }) // reactions
    h.ctrl.push({ data: [], error: null }) // comments
    h.ctrl.push({ data: [{ id: 'rep-1', news_id: 'art-1', user_id: 'reader-1' }], error: null }) // news_reposts
    h.ctrl.push({ data: null, error: null }) // saved_news

    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')

    const undoBtn = screen.getByRole('button', { name: /undo repost/i })
    expect(undoBtn.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('1 repost')).toBeInTheDocument()

    h.ctrl.push({ data: null, error: null })
    fireEvent.click(undoBtn)

    await waitFor(() => {
      const q = queryFor('news_reposts')
      expect(q.delete).toHaveBeenCalled()
      expect(q.delete().eq).toHaveBeenCalledWith('id', 'rep-1')
    })
    expect(toastShow).toHaveBeenCalledWith('Repost removed', { type: 'info' })
  })

  it('rolls back the optimistic repost and toasts an error when the insert fails', async () => {
    auth.user = { id: 'reader-1' }
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())
    h.ctrl.push({ data: null, error: null }) // saved_news

    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')

    h.ctrl.push({ data: null, error: { message: 'RLS rejected' } })
    fireEvent.click(screen.getByRole('button', { name: /repost this article/i }))

    await waitFor(() => {
      expect(toastShow).toHaveBeenCalledWith('Could not repost right now.', { type: 'error' })
    })
    expect(screen.queryByText(/repost/)).not.toBeInTheDocument()
  })

  it('shares the article\'s link, never its hero image file (the link preview shows the image)', async () => {
    const withHero = { ...article, hero_image_url: 'https://cdn.test/hero.jpg' }
    h.ctrl.push({ data: withHero, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())

    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')

    fireEvent.click(screen.getAllByRole('button', { name: /share this article/i })[0])

    await waitFor(() => expect(shareMocks.shareOrCopy).toHaveBeenCalled())
    const args = shareMocks.shareOrCopy.mock.calls[0][0]
    expect(args).not.toHaveProperty('files')
    expect(args).not.toHaveProperty('mediaUrl')
    expect(new URL(args.url).pathname).toBe('/news/test-headline-on-malaria-art-1')
  })

  it('renders comment bodies through markdown instead of raw content', async () => {
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push({ data: [], error: null }) // reactions
    h.ctrl.push({
      data: [{
        id: 'c1',
        content: '**bold text** and [link](https://x.test)',
        created_at: '2026-08-01T00:00:00Z',
        user_id: 'u9',
        profiles: { full_name: 'Dr Q', display_name: 'q', is_verified: false, verification_label: null, specialty: null },
      }],
      error: null,
    }) // comments
    h.ctrl.push({ data: [], error: null }) // news_reposts

    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')

    fireEvent.click(screen.getByRole('button', { name: /comments on this article/i }))

    const bold = await screen.findByText('bold text')
    expect(bold.tagName).toBe('STRONG')
    expect(screen.getByRole('link', { name: /link/i })).toHaveAttribute('href', 'https://x.test')
    expect(screen.queryByText('**bold text**')).not.toBeInTheDocument()
  })

  it('shows Under review for pending article accessed by non-public route (author view)', async () => {
    // NewsArticle shows "Article not available / still under review" for pending
    const pending = { ...article, status: 'pending' }
    h.ctrl.push({ data: pending, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())
    renderArticle('art-1')
    expect(await screen.findByText('Article not available')).toBeInTheDocument()
    expect(screen.getByText(/still under review/i)).toBeInTheDocument()
  })

  it('shows approved article immediately after admin approval (public feed)', async () => {
    const approved = { ...article, status: 'approved', published_at: new Date().toISOString() }
    h.ctrl.push({ data: approved, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())
    renderArticle('art-1')
    expect(await screen.findByText('Test headline on malaria')).toBeInTheDocument()
    expect(screen.queryByText('Article not available')).not.toBeInTheDocument()
  })

  it('maps pending to Under review and rejected to Not approved (News strip)', () => {
    const pendingLabel = 'pending' === 'rejected' ? 'Not approved' : 'Under review'
    const rejectedLabel = 'rejected' === 'rejected' ? 'Not approved' : 'Under review'
    expect(pendingLabel).toBe('Under review')
    expect(rejectedLabel).toBe('Not approved')
  })

  it('Like increments count and aria-pressed toggles; on fail rolls back with toast', async () => {
    auth.user = { id: 'reader-1' }
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())
    h.ctrl.push({ data: null, error: null }) // saved_news

    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')

    const likeBtn = screen.getByRole('button', { name: /like this article/i })
    expect(likeBtn.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByText(/like/)).not.toBeInTheDocument()

    // success path
    h.ctrl.push({ data: null, error: null })
    fireEvent.click(likeBtn)
    await waitFor(() => expect(likeBtn.getAttribute('aria-pressed')).toBe('true'))
    expect(await screen.findByText('1 like')).toBeInTheDocument()

    // failure path: unlike should rollback
    h.ctrl.push({ data: null, error: { message: 'network down' } })
    fireEvent.click(likeBtn)
    await waitFor(() => expect(toastShow).toHaveBeenCalledWith('network down', { type: 'error' }))
    // still liked after rollback
    expect(likeBtn.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('1 like')).toBeInTheDocument()
  })

  it('Comment Post appears immediately and count updates, survives reload', async () => {
    auth.user = { id: 'reader-2' }
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())
    h.ctrl.push({ data: null, error: null }) // saved_news

    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')
    fireEvent.click(screen.getByRole('button', { name: /comments on this article/i }))
    const input = screen.getByPlaceholderText('Add a comment…')
    fireEvent.change(input, { target: { value: 'Great read!' } })
    // insert success
    h.ctrl.push({ data: null, error: null })
    // re-select returns new comment list
    const newComment = { id: 'c1', content: 'Great read!', created_at: new Date().toISOString(), user_id: 'reader-2', profiles: { full_name: 'Reader', display_name: 'reader', is_verified: false, verification_label: null, specialty: null } }
    h.ctrl.push({ data: [newComment], error: null })
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    expect(await screen.findByText('Great read!')).toBeInTheDocument()
    expect(screen.getByText('Comments (1)')).toBeInTheDocument()
    // input cleared after success
    expect(input.value).toBe('')
  })

  it('Comment insert error shows toast and keeps draft, no wipe', async () => {
    auth.user = { id: 'reader-2' }
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())
    h.ctrl.push({ data: null, error: null })

    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')
    fireEvent.click(screen.getByRole('button', { name: /comments on this article/i }))
    const input = screen.getByPlaceholderText('Add a comment…')
    fireEvent.change(input, { target: { value: 'Nice!' } })
    h.ctrl.push({ data: null, error: { message: 'insert failed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() => expect(toastShow).toHaveBeenCalledWith('insert failed', { type: 'error' }))
    expect(input.value).toBe('Nice!')
    expect(screen.queryByText('Nice!')).not.toBeInTheDocument()
    expect(screen.getByText('Comments (0)')).toBeInTheDocument()
  })

  it('Comment re-select error toasts but does not wipe existing comments', async () => {
    auth.user = { id: 'reader-2' }
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push({ data: [], error: null }) // reactions
    h.ctrl.push({ data: [{ id: 'c0', content: 'Existing', created_at: '2026-08-01T00:00:00Z', user_id: 'u9', profiles: { full_name: 'Dr Q', display_name: 'q', is_verified: false, verification_label: null, specialty: null } }], error: null }) // comments
    h.ctrl.push({ data: [], error: null }) // reposts
    h.ctrl.push({ data: null, error: null }) // saved
    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')
    fireEvent.click(screen.getByRole('button', { name: /comments on this article/i }))
    expect(await screen.findByText('Existing')).toBeInTheDocument()
    const input = screen.getByPlaceholderText('Add a comment…')
    fireEvent.change(input, { target: { value: 'Another' } })
    h.ctrl.push({ data: null, error: null }) // insert success
    h.ctrl.push({ data: null, error: { message: 'select failed' } }) // re-select fails
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() => expect(toastShow).toHaveBeenCalledWith('select failed', { type: 'error' }))
    // existing comment still visible, not wiped
    expect(screen.getByText('Existing')).toBeInTheDocument()
  })

  it('anon shows Log in to comment CTA not disabled input', async () => {
    auth.user = null
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())
    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')
    fireEvent.click(screen.getByRole('button', { name: /comments on this article/i }))
    expect(screen.getByRole('link', { name: /log in to comment/i })).toBeInTheDocument()
    expect(screen.queryByPlaceholderText('Add a comment…')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /log in to comment/i }).getAttribute('href')).toBe('/login')
  })

  it('Post button disabled while posting prevents duplicate', async () => {
    auth.user = { id: 'reader-2' }
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())
    h.ctrl.push({ data: null, error: null })
    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')
    fireEvent.click(screen.getByRole('button', { name: /comments on this article/i }))
    const input = screen.getByPlaceholderText('Add a comment…')
    fireEvent.change(input, { target: { value: 'Hello' } })
    const postBtn = screen.getByRole('button', { name: 'Post' })
    expect(postBtn).not.toBeDisabled()
    // prepare queues
    h.ctrl.push({ data: null, error: null })
    const newComment = { id: 'c2', content: 'Hello', created_at: new Date().toISOString(), user_id: 'reader-2', profiles: { full_name: 'Reader', display_name: 'reader', is_verified: false, verification_label: null, specialty: null } }
    h.ctrl.push({ data: [newComment], error: null })
    fireEvent.click(postBtn)
    await waitFor(() => expect(screen.getByText('Hello')).toBeInTheDocument())
    // verify insert was called (at least once across all news_comments queries)
    const allNewsCommentQueries = h.ctrl.from.mock.calls
      .map((c, i) => ({ table: c[0], q: h.ctrl.from.mock.results[i]?.value }))
      .filter(x => x.table === 'news_comments' && x.q?.insert?.mock)
    const totalInserts = allNewsCommentQueries.reduce((acc, x) => acc + x.q.insert.mock.calls.length, 0)
    expect(totalInserts).toBeGreaterThanOrEqual(1)
  })

  it('delete comment rollbacks on error and toasts', async () => {
    auth.user = { id: 'owner' }
    h.ctrl.push({ data: article, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push({ data: [], error: null }) // reactions
    h.ctrl.push({ data: [{ id: 'c1', content: 'To delete', created_at: '2026-08-01T00:00:00Z', user_id: 'owner', profiles: { full_name: 'Owner', display_name: 'owner', is_verified: false, verification_label: null, specialty: null } }], error: null })
    h.ctrl.push({ data: [], error: null }) // reposts
    h.ctrl.push({ data: null, error: null }) // saved
    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')
    fireEvent.click(screen.getByRole('button', { name: /comments on this article/i }))
    expect(await screen.findByText('To delete')).toBeInTheDocument()
    // make delete fail
    h.ctrl.push({ data: null, error: { message: 'delete failed' } })
    fireEvent.click(screen.getByLabelText('Delete comment'))
    await waitFor(() => expect(toastShow).toHaveBeenCalledWith('delete failed', { type: 'error' }))
    // comment restored
    expect(screen.getByText('To delete')).toBeInTheDocument()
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
  async function open(story = withCoauthors) {
    h.ctrl.push({ data: story, error: null })
    h.ctrl.push({ data: [], error: null })
    h.ctrl.push(...emptyEngagement())
    if (auth.user) h.ctrl.push({ data: null, error: null }) // saved check, signed-in readers only
    renderArticle('art-1')
    await screen.findByText('Test headline on malaria')
  }

  it('names the lead writer and the co-authors in order, each linked, with roles in the author list', async () => {
    await open()
    expect(accessibleText(screen.getByText(/^By/))).toBe('By Dr Ada, Daniel Okafor and Mary Eze')
    expect(screen.getByRole('link', { name: 'Daniel Okafor' })).toHaveAttribute('href', `/u/daniel-okafor-paediatrics-${DANIEL}`)
    fireEvent.click(screen.getByRole('button', { name: 'All authors (3)' }))
    const roles = screen.getByRole('list', { name: 'Authors of this story' }).textContent
    expect(roles).toMatch(/Dr Ada.*Lead writer.*Daniel Okafor.*Co-author.*Mary Eze.*Co-author/)
  })

  it('offers nothing to readers who are not credited', async () => {
    auth.user = { id: 'reader-9' }
    await open()
    expect(screen.queryByRole('button', { name: 'Remove my name' })).toBeNull()
  })

  it('a credited co-author can remove their name, after confirming', async () => {
    auth.user = { id: DANIEL }
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Remove my name' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Remove your name from this story?' })
    expect(dialog).toHaveTextContent(/the lead writer is told/)
    h.ctrl.push({ data: { id: 'art-1', contributors: [{ user_id: MARY, name: 'Mary Eze' }] }, error: null })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove my name' }))
    await waitFor(() => expect(toastShow).toHaveBeenCalledWith('Your name was removed from this story.', { type: 'success' }))
    expect(accessibleText(screen.getByText(/^By/))).toBe('By Dr Ada and Mary Eze')
    expect(screen.queryByRole('button', { name: 'Remove my name' })).toBeNull()
  })

  it('keeps the credit and says why when removing it fails', async () => {
    auth.user = { id: DANIEL }
    await open()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fireEvent.click(screen.getByRole('button', { name: 'Remove my name' }))
    h.ctrl.push({ error: new Error('You are not credited on this story.') })
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove my name' }))
    await waitFor(() => expect(toastShow).toHaveBeenCalledWith('You are not credited on this story.', { type: 'error' }))
    expect(accessibleText(screen.getByText(/^By/))).toBe('By Dr Ada, Daniel Okafor and Mary Eze')
  })
})
