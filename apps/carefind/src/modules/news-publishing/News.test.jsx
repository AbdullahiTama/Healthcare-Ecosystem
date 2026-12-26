import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { renderWithQueryClient as render } from '../../test/renderWithQueryClient.jsx'
import { MemoryRouter } from 'react-router-dom'
import News from './News.jsx'
import { LanguageProvider } from '../../i18n/LanguageContext.jsx'
import { newsRepository } from './repositories'
import { NewsImageError } from './newsImageUpload.js'
import { accessibleText } from '../../test/accessibleText.js'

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
      submitArticle: () => shift(),
      searchContributors: () => Promise.resolve([]),
      // Engagement (NewsEngagementBar): set per test.
      getMyEngagement: vi.fn(() => Promise.resolve({})),
      engage: vi.fn(),
      recordShare: vi.fn(() => Promise.resolve({ counted: true, share_count: 1 })),
      getQueueInfo: () => Promise.resolve({ total_pending: 0, mine: [] }),
      getMyDraft: () => shift(),
      updateMyArticle: () => shift(),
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
vi.mock('../../hooks/useHeaderIdentity', () => ({ useHeaderIdentity: () => ({ myUsername: 'Amina Yusuf', myAvatar: null, unreadNotifs: 0 }) }))
vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div>{children}</div> }))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
vi.mock('./ArticleEditor.jsx', () => ({
  default: ({ value, readOnly, onChange, onUploadingChange }) => (readOnly
    ? <div data-testid="article-preview">{`read:${value}`}</div>
    : (
      <div>
        <textarea data-testid="article-editor" aria-label="Article body" value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" onClick={() => onUploadingChange?.(1)}>simulate upload start</button>
      </div>
    )),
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
  localStorage.clear()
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
    // The same seven items, in the same order, as the published story's row
    const names = [...engRow.querySelectorAll('.cf-eng-item')].map((b) => b.getAttribute('aria-label'))
    expect(names).toEqual(['Like this article', 'Comments', 'Share this article', 'Repost to the community feed', 'Send a gift to the author', 'Save this article'])
    expect(engRow.querySelector('.cf-eng-meta')).toBeInTheDocument()
    // Style check: padding 4px 18px, margin 8px 0, borderTop/Bottom
    expect(engRow.getAttribute('style')).toMatch(/padding/)
    // Check disabled with tooltip
    expect(screen.getByRole('button', { name: /like this article/i })).toBeDisabled()
    expect(screen.getByRole('button', { name: /like this article/i }).getAttribute('title')).toBe('Publish to enable engagement')
    expect(screen.getByRole('button', { name: /repost to the community feed/i })).toBeDisabled()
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
    const buttons = ['Like this article', 'Comments', 'Share this article', 'Repost to the community feed', 'Send a gift to the author', 'Save this article']
    for (const name of buttons) {
      const btn = screen.getByRole('button', { name })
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
    expect(row.querySelectorAll('.cf-eng-item').length).toBe(6)
    // Check expected inline style values per spec
    const style = row.getAttribute('style') || ''
    expect(style).toContain('4px 18px')
    expect(style).toContain('8px 0')
  })
})

// The list's engagement rows (NewsEngagementBar, compact on the smaller cards). Counts come with the list
// (news.like_count ... kept by triggers); the reader's own flags come from one my_news_engagement call for the page.
describe('News list engagement (Phase 4)', () => {
  const story = (id, over = {}) => ({
    id, headline: `Story ${id}`, subtitle: null, hero_image_url: null, status: 'approved', author_id: 'w1',
    published_at: '2026-08-01T00:00:00Z', created_at: '2026-08-01T00:00:00Z', profiles: { full_name: 'Dr Ada' },
    like_count: 0, comment_count: 0, share_count: 0, repost_count: 0, view_count: 0, gift_count: 0, ...over,
  })
  const list = [story('n1', { like_count: 4, comment_count: 2, view_count: 1500 }), story('n2', { gift_count: 1 })]
  beforeEach(() => {
    newsRepository.getMyEngagement.mockReset().mockResolvedValue({})
    newsRepository.engage.mockReset()
  })
  async function openList(user) {
    auth.user = user
    h.ctrl.push({ data: list, error: null })
    if (user) h.ctrl.push({ data: [], error: null }) // my pending stories
    const view = renderNews()
    await screen.findByText('Story n1')
    return view
  }

  it('shows each story’s counts beside its link, never inside it, with comments and gifts opening the article', async () => {
    await openList(null)
    const rows = document.querySelectorAll('.cf-eng-row')
    expect(rows).toHaveLength(2)
    for (const a of document.querySelectorAll('a')) expect(a.querySelector('button')).toBeNull()
    expect(screen.getByRole('button', { name: 'Like this article, 4 likes' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Comments, 2 comments' })).toHaveAttribute('href', '/news/story-n1-n1?comments=1')
    expect(screen.getByText('1.5k views')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Send a gift to the author, 1 gift' })).toHaveAttribute('href', '/news/story-n2-n2?gift=1')
    expect(newsRepository.getMyEngagement).not.toHaveBeenCalled()
  })

  // Interface text follows the chosen language; headlines and bylines stay as their writers wrote them.
  it('in Yoruba, translates the page and the counts but not the stories', async () => {
    localStorage.clear()
    auth.user = null
    h.ctrl.push({ data: list, error: null })
    render(<LanguageProvider initial="yo"><MemoryRouter><News /></MemoryRouter></LanguageProvider>)
    expect(await screen.findByText('Story n1')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Ìròyìn ìlera' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Fẹ́ràn ìròyìn yìí, Ìfẹ́ràn 4' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Àwọn ọ̀rọ̀ ìwòye, Ọ̀rọ̀ ìwòye 2' })).toBeInTheDocument()
    expect(screen.getAllByText(/Dr Ada/).length).toBeGreaterThan(0)
    localStorage.clear()
  })

  it('keeps the agreed order: Likes, Comments, Shares, Reposts, Views, Gifts, Bookmarks', async () => {
    await openList(null)
    const row = document.querySelectorAll('.cf-eng-row')[0]
    const order = [...row.querySelectorAll('.cf-eng-item, .cf-eng-meta')].map((el) => {
      const name = el.getAttribute('aria-label') || el.textContent
      return [['Like', /like this article/i], ['Comments', /^comments/i], ['Share', /share this article/i],
        ['Repost', /repost/i], ['Views', /views?$/i], ['Gift', /gift/i], ['Bookmark', /save this article|saved articles/i]]
        .find(([, re]) => re.test(name))?.[0] || name
    })
    expect(order).toEqual(['Like', 'Comments', 'Share', 'Repost', 'Views', 'Gift', 'Bookmark'])
  })

  it('asks once for the reader’s own likes, bookmarks and reposts on the whole page', async () => {
    newsRepository.getMyEngagement.mockResolvedValue({ n2: { liked: true, bookmarked: true, reposted: false } })
    await openList({ id: 'u1' })
    await waitFor(() => expect(screen.getAllByRole('button', { name: /unlike this article/i })).toHaveLength(1))
    expect(newsRepository.getMyEngagement).toHaveBeenCalledTimes(1)
    expect(newsRepository.getMyEngagement).toHaveBeenCalledWith(['n1', 'n2'])
    expect(screen.getByRole('button', { name: 'Remove from saved articles' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('a like on a card is saved through the database and kept in the cached list', async () => {
    newsRepository.engage.mockResolvedValue({ like_count: 5, liked: true, comment_count: 2, share_count: 0, repost_count: 0, view_count: 1500, gift_count: 0 })
    const { queryClient } = await openList({ id: 'u1' })
    fireEvent.click(screen.getByRole('button', { name: 'Like this article, 4 likes' }))
    expect(await screen.findByRole('button', { name: 'Unlike this article, 5 likes' })).toBeInTheDocument()
    expect(newsRepository.engage).toHaveBeenCalledWith('n1', 'like', true)
    expect(queryClient.getQueryData(['news', 'articles']).find((a) => a.id === 'n1').like_count).toBe(5)
  })

  it('signed-out readers who tap like are sent to log in, and nothing is saved', async () => {
    await openList(null)
    fireEvent.click(screen.getByRole('button', { name: 'Like this article, 4 likes' }))
    expect(newsRepository.engage).not.toHaveBeenCalled()
  })
})

// The real repository contract: submitArticle resolves with the new story's state and throws on failure
// (newsRepository.js → submit_news). News.jsx once read `{ error }` from the old insert, which threw after a
// successful save (CODE_AUDIT A73); these tests keep that from coming back.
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
  // Picks a main image and, when the composer accepts it, describes it (A89) unless `alt` is null.
  const pickHero = (container, file, alt = 'A nurse vaccinating a child') => {
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } })
    const field = screen.queryByLabelText(/Describe the main image/)
    if (field && alt !== null) fireEvent.change(field, { target: { value: alt } })
  }

  beforeEach(() => {
    vi.restoreAllMocks()
    upload.fn = vi.fn(async () => 'https://cdn.test/news-images/u1/1-a.jpg')
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:preview')
  })

  it('confirms a saved submission and releases the button', async () => {
    const insert = vi.spyOn(newsRepository, 'submitArticle').mockResolvedValue({ id: 'n-new', status: 'pending', content_version: 1, contributors: [] })
    await openComposer()
    fillRequired()
    fireEvent.click(submitButton())
    expect(await screen.findByText(/Submitted! Your news is under review/)).toBeInTheDocument()
    expect(insert).toHaveBeenCalledTimes(1)
    expect(insert.mock.calls[0][0]).toMatchObject({ headline: 'Measles cases rise in Kano', heroImageUrl: null, contributors: [], contactPhone: '08012345678' })
    await waitFor(() => expect(submitButton()).toHaveTextContent(/^Submit$/))
    expect(submitButton()).not.toBeDisabled()
  })

  it('shows the reason and keeps the writing when the insert is refused', async () => {
    vi.spyOn(newsRepository, 'submitArticle').mockRejectedValue(new Error('new row violates row-level security policy'))
    await openComposer()
    fillRequired()
    fireEvent.click(submitButton())
    expect(await screen.findByText(/Could not submit: new row violates row-level security policy/)).toBeInTheDocument()
    await waitFor(() => expect(submitButton()).not.toBeDisabled())
    expect(screen.getByPlaceholderText('A clear, strong headline')).toHaveValue('Measles cases rise in Kano')
  })

  it('uploads the hero image through the guarded helper and stores its URL', async () => {
    const insert = vi.spyOn(newsRepository, 'submitArticle').mockResolvedValue({ id: 'n-new', status: 'pending', content_version: 1, contributors: [] })
    const { container } = await openComposer()
    fillRequired()
    const photo = new File(['x'], 'photo.png', { type: 'image/png' })
    pickHero(container, photo)
    fireEvent.click(submitButton())
    await screen.findByText(/Submitted!/)
    expect(upload.fn).toHaveBeenCalledWith(photo, 'u1')
    expect(insert.mock.calls[0][0]).toMatchObject({ heroImageUrl: 'https://cdn.test/news-images/u1/1-a.jpg', heroImageAlt: 'A nurse vaccinating a child' })
  })

  it('asks for a description of the main image: a labelled, required field, checked before anything is uploaded (A89)', async () => {
    const insert = vi.spyOn(newsRepository, 'submitArticle').mockResolvedValue({ id: 'n-new', status: 'pending', content_version: 1, contributors: [] })
    const { container } = await openComposer()
    expect(screen.queryByLabelText(/Describe the main image/)).not.toBeInTheDocument()
    fillRequired()
    pickHero(container, new File(['x'], 'photo.png', { type: 'image/png' }), null)
    const field = screen.getByLabelText(/Describe the main image/)
    expect(field).toBeRequired()
    expect(field).toHaveAttribute('maxLength', '250')
    expect(document.getElementById(field.getAttribute('aria-describedby'))).toHaveTextContent(/readers who cannot see it/)
    fireEvent.change(field, { target: { value: '   ' } })
    fireEvent.click(submitButton())
    expect(await screen.findByText('Describe the main image for readers who cannot see it.')).toBeInTheDocument()
    expect(upload.fn).not.toHaveBeenCalled()
    expect(insert).not.toHaveBeenCalled()
    // Spaces are tidied before sending, as the database stores it.
    fireEvent.change(field, { target: { value: '  A nurse   vaccinating\ta child ' } })
    fireEvent.click(submitButton())
    await screen.findByText(/Submitted!/)
    expect(insert.mock.calls[0][0].heroImageAlt).toBe('A nurse vaccinating a child')
  })

  it('removing the image removes its description; a new image starts with an empty one (A89)', async () => {
    const { container } = await openComposer()
    pickHero(container, new File(['x'], 'photo.png', { type: 'image/png' }), 'The first photo')
    expect(screen.getByLabelText(/Describe the main image/)).toHaveValue('The first photo')
    fireEvent.click(screen.getByRole('button', { name: 'Remove main image' }))
    expect(screen.queryByLabelText(/Describe the main image/)).not.toBeInTheDocument()
    pickHero(container, new File(['y'], 'other.png', { type: 'image/png' }), null)
    expect(screen.getByLabelText(/Describe the main image/)).toHaveValue('')
  })

  it('refuses a non-image at once, without a preview', async () => {
    const { container } = await openComposer()
    pickHero(container, new File(['<html>'], 'page.html', { type: 'text/html' }))
    expect(screen.getByText(/Choose an image file/)).toHaveAttribute('role', 'status')
    expect(container.querySelector('img[src="blob:preview"]')).toBeNull()
  })

  it('stops before saving when the hero image cannot be used, so the writer can replace it', async () => {
    const insert = vi.spyOn(newsRepository, 'submitArticle').mockResolvedValue({ id: 'n-new', status: 'pending', content_version: 1, contributors: [] })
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
    const insert = vi.spyOn(newsRepository, 'submitArticle').mockResolvedValue({ id: 'n-new', status: 'pending', content_version: 1, contributors: [] })
    upload.fn = vi.fn(async () => { throw new Error('network down') })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { container } = await openComposer()
    fillRequired()
    pickHero(container, new File(['x'], 'photo.jpg', { type: 'image/jpeg' }))
    fireEvent.click(submitButton())
    await screen.findByText(/Submitted!/)
    expect(toastShow).toHaveBeenCalledWith('Hero image upload failed, submitting without image.', { type: 'warning' })
    expect(insert.mock.calls[0][0]).toMatchObject({ heroImageUrl: null, heroImageAlt: null })
  })
})

const ALICE = '10000000-0000-4000-8000-000000000001'
const draftOf = (extra = {}) => ({ id: 'n1', headline: 'Kano measles story', subtitle: null, body: 'Original body text', hero_image_url: null,
  status: 'rejected', content_version: 3, contact_phone: '0801', contact_email: 'a@example.com', rejection_reason: 'Please name your source.', ...extra })

describe('News composer: editing, checks and drafts (Phase 2)', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:preview')
  })

  async function openWithSubmissions(submissions) {
    auth.user = { id: ALICE }
    h.ctrl.push({ data: [], error: null }, { data: submissions, error: null })
    renderNews()
    await waitFor(() => expect(screen.queryByText('CardSkeleton')).not.toBeInTheDocument())
  }

  it('shows the editor’s reason on a rejected submission and reopens it for editing with its contact details', async () => {
    vi.spyOn(newsRepository, 'getMyDraft').mockResolvedValue(draftOf())
    await openWithSubmissions([{ id: 'n1', headline: 'Kano measles story', status: 'rejected', rejection_reason: 'Please name your source.', content_version: 3 }])
    expect(screen.getByText(/Please name your source\./)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Edit and resubmit “Kano measles story”/ }))
    expect(await screen.findByDisplayValue('Kano measles story')).toBeInTheDocument()
    expect(screen.getByDisplayValue('0801')).toBeInTheDocument()
    expect(screen.getByRole('note')).toHaveTextContent(/The editor said: “Please name your source\.”/)
    expect(newsRepository.getMyDraft).toHaveBeenCalledWith('n1')
  })

  it('resubmits through update_my_news with the version it opened, and confirms', async () => {
    vi.spyOn(newsRepository, 'getMyDraft').mockResolvedValue(draftOf())
    const save = vi.spyOn(newsRepository, 'updateMyArticle').mockResolvedValue({ status: 'pending', content_version: 4 })
    await openWithSubmissions([{ id: 'n1', headline: 'Kano measles story', status: 'rejected', content_version: 3 }])
    fireEvent.click(screen.getByRole('button', { name: /Edit and resubmit/ }))
    await screen.findByDisplayValue('Kano measles story')
    fireEvent.change(screen.getByTestId('article-editor'), { target: { value: 'Source: NCDC weekly report.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Resubmit for review' }))
    expect(await screen.findByText(/Resubmitted\. Your story is back in the review queue\./)).toBeInTheDocument()
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1', expectedVersion: 3, body: 'Source: NCDC weekly report.', contactPhone: '0801' }))
  })

  it('opens a story with its image description and sends it back; an older story\'s image must be described before saving (A89)', async () => {
    const hero = `https://abc.supabase.co/storage/v1/object/public/news-images/${ALICE}/1733330000000-ab12cd.jpg`
    vi.spyOn(newsRepository, 'getMyDraft').mockResolvedValue(draftOf({ hero_image_url: hero, hero_image_alt: 'A nurse at a Kano clinic' }))
    const save = vi.spyOn(newsRepository, 'updateMyArticle').mockResolvedValue({ status: 'pending', content_version: 4 })
    await openWithSubmissions([{ id: 'n1', headline: 'Kano measles story', status: 'rejected', content_version: 3 }])
    fireEvent.click(screen.getByRole('button', { name: /Edit and resubmit/ }))
    expect(await screen.findByLabelText(/Describe the main image/)).toHaveValue('A nurse at a Kano clinic')
    fireEvent.click(screen.getByRole('button', { name: 'Resubmit for review' }))
    await screen.findByText(/Resubmitted/)
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ heroImageUrl: hero, heroImageAlt: 'A nurse at a Kano clinic' }))
  })

  it('a story sent before descriptions existed is asked for one when edited (A89)', async () => {
    const hero = `https://abc.supabase.co/storage/v1/object/public/news-images/${ALICE}/1733330000000-ab12cd.jpg`
    vi.spyOn(newsRepository, 'getMyDraft').mockResolvedValue(draftOf({ hero_image_url: hero }))
    const save = vi.spyOn(newsRepository, 'updateMyArticle').mockResolvedValue({ status: 'pending', content_version: 4 })
    await openWithSubmissions([{ id: 'n1', headline: 'Kano measles story', status: 'rejected', content_version: 3 }])
    fireEvent.click(screen.getByRole('button', { name: /Edit and resubmit/ }))
    expect(await screen.findByLabelText(/Describe the main image/)).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: 'Resubmit for review' }))
    expect(await screen.findByText('Describe the main image for readers who cannot see it.')).toBeInTheDocument()
    expect(save).not.toHaveBeenCalled()
  })

  it('explains a conflict when an editor changed the story meanwhile, keeping the writing', async () => {
    vi.spyOn(newsRepository, 'getMyDraft').mockResolvedValue(draftOf({ status: 'pending', rejection_reason: null }))
    vi.spyOn(newsRepository, 'updateMyArticle').mockRejectedValue(new Error('This story was changed since you opened it, possibly by an editor. Reopen it to see the latest version.'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await openWithSubmissions([{ id: 'n1', headline: 'Kano measles story', status: 'pending', content_version: 3 }])
    fireEvent.click(screen.getByRole('button', { name: /^Edit “Kano measles story”/ }))
    await screen.findByDisplayValue('Kano measles story')
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText(/Could not save: This story was changed since you opened it/)).toBeInTheDocument()
    expect(screen.getByDisplayValue('Kano measles story')).toBeInTheDocument()
  })

  it('shows an error with retry when the story cannot be opened', async () => {
    vi.spyOn(newsRepository, 'getMyDraft').mockRejectedValueOnce(new Error('This story could not be found.')).mockResolvedValueOnce(draftOf())
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await openWithSubmissions([{ id: 'n1', headline: 'Kano measles story', status: 'rejected', content_version: 3 }])
    fireEvent.click(screen.getByRole('button', { name: /Edit and resubmit/ }))
    expect(await screen.findByText('This story could not be found.')).toBeInTheDocument()
  })

  it('refuses an image without alt text before sending anything (same rule as the database)', async () => {
    const insert = vi.spyOn(newsRepository, 'submitArticle').mockResolvedValue({ id: 'n-new', status: 'pending', content_version: 1, contributors: [] })
    await openWithSubmissions([])
    fireEvent.click(screen.getByRole('button', { name: /submit a news story/i }))
    fireEvent.change(screen.getByPlaceholderText('A clear, strong headline'), { target: { value: 'Story with a photo' } })
    fireEvent.change(screen.getByTestId('article-editor'), { target: { value: JSON.stringify([{ id: 't', type: 'text', content: 'Words here' }, { id: 'i', type: 'image', path: `${ALICE}/1733330000000-ab12cd.jpg`, alt: '' }]) } })
    fireEvent.change(screen.getByPlaceholderText('e.g. 08012345678'), { target: { value: '0801' } })
    fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'a@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: /^submit$/i }))
    expect(await screen.findByText(/Describe every image for readers who cannot see it/)).toBeInTheDocument()
    expect(insert).not.toHaveBeenCalled()
  })

  it('does not submit while an image is still uploading', async () => {
    await openWithSubmissions([])
    fireEvent.click(screen.getByRole('button', { name: /submit a news story/i }))
    fireEvent.click(screen.getByRole('button', { name: 'simulate upload start' }))
    expect(screen.getByRole('button', { name: /^submit$/i })).toBeDisabled()
    expect(screen.getByText('Uploading 1 image…')).toBeInTheDocument()
  })

  it('keeps an unsent story in this browser and offers to start over', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await openWithSubmissions([])
      fireEvent.click(screen.getByRole('button', { name: /submit a news story/i }))
      fireEvent.change(screen.getByPlaceholderText('A clear, strong headline'), { target: { value: 'Half-written story' } })
      vi.advanceTimersByTime(700)
      expect(JSON.parse(localStorage.getItem(`carefind:news-draft:${ALICE}`))).toMatchObject({ headline: 'Half-written story' })
      expect(localStorage.getItem(`carefind:news-draft:${ALICE}`)).not.toMatch(/0801|@/)
      fireEvent.click(screen.getByRole('button', { name: 'Close' }))
      fireEvent.click(screen.getByRole('button', { name: /submit a news story/i }))
      expect(screen.getByDisplayValue('Half-written story')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Start over' }))
      expect(screen.getByPlaceholderText('A clear, strong headline')).toHaveValue('')
      expect(localStorage.getItem(`carefind:news-draft:${ALICE}`)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('previews with the writer’s own name', async () => {
    await openWithSubmissions([])
    fireEvent.click(screen.getByRole('button', { name: /submit a news story/i }))
    fireEvent.click(screen.getAllByRole('button', { name: /preview/i })[0])
    expect(accessibleText(screen.getByText(/^By/))).toBe('By Amina Yusuf')
  })
})

const DANIEL = { id: '20000000-0000-4000-8000-000000000002', name: 'Daniel Okafor', avatarUrl: null, isVerified: true, label: 'Doctor' }
const MARY = { id: '30000000-0000-4000-8000-000000000003', name: 'Mary Eze', avatarUrl: null, isVerified: false, label: '' }

describe('News composer: co-authors (Phase 3)', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:preview')
  })

  async function openNew() {
    auth.user = { id: ALICE }
    h.ctrl.push({ data: [], error: null }, { data: [], error: null })
    renderNews()
    await waitFor(() => expect(screen.queryByText('CardSkeleton')).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /submit a news story/i }))
  }
  async function addCoauthor(query, name) {
    fireEvent.change(screen.getByRole('combobox', { name: 'Add a co-author' }), { target: { value: query } })
    fireEvent.click(await screen.findByRole('option', { name: new RegExp(name) }))
  }
  function fillRequired() {
    fireEvent.change(screen.getByPlaceholderText('A clear, strong headline'), { target: { value: 'Measles cases rise in Kano' } })
    fireEvent.change(screen.getByTestId('article-editor'), { target: { value: 'Clinics report more cases.' } })
    fireEvent.change(screen.getByPlaceholderText('e.g. 08012345678'), { target: { value: '0801' } })
    fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'a@example.com' } })
  }

  it('a single-author story is submitted with no co-authors and the writer as lead', async () => {
    const submit = vi.spyOn(newsRepository, 'submitArticle').mockResolvedValue({ id: 'n', status: 'pending', content_version: 1 })
    await openNew()
    expect(screen.getByRole('list', { name: 'Credited on this story' })).toHaveTextContent('Amina Yusuf (you)Lead writer')
    fillRequired()
    fireEvent.click(screen.getByRole('button', { name: /^submit$/i }))
    await screen.findByText(/Submitted!/)
    expect(submit.mock.calls[0][0].contributors).toEqual([])
  })

  it('searches real members, credits two, removes one, previews the byline and submits the ids in order', async () => {
    const search = vi.spyOn(newsRepository, 'searchContributors').mockImplementation(async (q) => (q.startsWith('da') ? [DANIEL] : [MARY]))
    const submit = vi.spyOn(newsRepository, 'submitArticle').mockResolvedValue({ id: 'n', status: 'pending', content_version: 1 })
    await openNew()
    await addCoauthor('dan', 'Daniel Okafor')
    await addCoauthor('mar', 'Mary Eze')
    expect(search).toHaveBeenCalledWith('dan')
    fireEvent.click(screen.getAllByRole('button', { name: /preview/i })[0])
    expect(accessibleText(screen.getByText(/^By/))).toBe('By Amina Yusuf, Daniel Okafor and Mary Eze')
    fireEvent.click(screen.getByRole('button', { name: /back to editing/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove Daniel Okafor' }))
    fillRequired()
    fireEvent.click(screen.getByRole('button', { name: /^submit$/i }))
    await screen.findByText(/Submitted!/)
    expect(submit.mock.calls[0][0].contributors).toEqual([MARY.id])
  })

  it('keeps the chosen co-authors with an unsent story in this browser', async () => {
    vi.spyOn(newsRepository, 'searchContributors').mockResolvedValue([DANIEL])
    await openNew()
    fireEvent.change(screen.getByPlaceholderText('A clear, strong headline'), { target: { value: 'Half-written story' } })
    await addCoauthor('dan', 'Daniel Okafor')
    await waitFor(() => expect(JSON.parse(localStorage.getItem(`carefind:news-draft:${ALICE}`) || '{}').contributors).toEqual([DANIEL]))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: /submit a news story/i }))
    expect(screen.getByRole('list', { name: 'Credited on this story' })).toHaveTextContent('Daniel OkaforCo-author')
  })

  it('an edit opens with the saved co-authors and sends the changed list', async () => {
    vi.spyOn(newsRepository, 'getMyDraft').mockResolvedValue(draftOf({ status: 'pending', rejection_reason: null, contributors: [{ user_id: DANIEL.id, name: 'Daniel Okafor', avatar_url: null, is_verified: true }] }))
    const save = vi.spyOn(newsRepository, 'updateMyArticle').mockResolvedValue({ status: 'pending', content_version: 4 })
    vi.spyOn(newsRepository, 'searchContributors').mockResolvedValue([MARY])
    await openWithSubmissionsFor([{ id: 'n1', headline: 'Kano measles story', status: 'pending', content_version: 3 }])
    fireEvent.click(screen.getByRole('button', { name: /^Edit “Kano measles story”/ }))
    await screen.findByDisplayValue('Kano measles story')
    expect(screen.getByRole('list', { name: 'Credited on this story' })).toHaveTextContent('Daniel OkaforCo-author')
    await addCoauthor('mar', 'Mary Eze')
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText(/Saved\. Your story is waiting for review\./)
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1', expectedVersion: 3, contributors: [DANIEL.id, MARY.id] }))
  })

  it('shows the database’s reason when the list is refused, keeping everything', async () => {
    vi.spyOn(newsRepository, 'searchContributors').mockResolvedValue([DANIEL])
    vi.spyOn(newsRepository, 'submitArticle').mockRejectedValue(new Error('A co-author could not be found. They may have closed their account.'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await openNew()
    await addCoauthor('dan', 'Daniel Okafor')
    fillRequired()
    fireEvent.click(screen.getByRole('button', { name: /^submit$/i }))
    expect(await screen.findByText(/Could not submit: A co-author could not be found/)).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Credited on this story' })).toHaveTextContent('Daniel Okafor')
  })
})

async function openWithSubmissionsFor(submissions) {
  auth.user = { id: ALICE }
  h.ctrl.push({ data: [], error: null }, { data: submissions, error: null })
  renderNews()
  await waitFor(() => expect(screen.queryByText('CardSkeleton')).not.toBeInTheDocument())
}
