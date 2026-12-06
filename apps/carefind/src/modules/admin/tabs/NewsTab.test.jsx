// The admin News review screen: queue, filters, search, paging, and the review actions on one story.
// The server side is covered by api/_handlers/admin-auth.news.test.js and the database by
// src/test/news/newsEditorialWorkflow.db.test.js; this file checks what the editor sees and what the screen sends.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import { renderWithQueryClient as render } from '../../../test/renderWithQueryClient.jsx'

const repo = vi.hoisted(() => ({
  listNews: vi.fn(),
  getNewsDetail: vi.fn(),
  saveNews: vi.fn(),
  approveNews: vi.fn(),
  rejectNews: vi.fn(),
  deleteNews: vi.fn(),
  listNewsComments: vi.fn(),
  moderateNewsComment: vi.fn(),
}))
vi.mock('../repositories/contentRepository', () => ({ contentRepository: repo }))
// A reload starts in hooks/queries.js with a dynamic import, which vitest sometimes resolves to the real repository
// rather than the mock above; the real one would then fail (no admin session) and replace the screen with an error,
// sooner or later depending on load. Its transport never answers here, so a leaked reload stays pending, like the
// reloads these tests hold open on purpose.
vi.mock('../repositories/transport.js', () => {
  const pending = () => new Promise(() => {})
  return { adminTransport: { api: vi.fn(pending), query: vi.fn(pending) } }
})
vi.mock('../../../config/supabaseClient', () => ({
  supabase: { auth: { getSession: vi.fn(async () => ({ data: { session: { user: { id: 'e0000000-0000-4000-8000-00000000000e' } } } })) } },
}))
vi.mock('../../news-publishing/newsImageUpload.js', () => ({
  NewsImageError: class NewsImageError extends Error {},
  uploadNewsImageFile: vi.fn(),
}))
const members = vi.hoisted(() => ({ searchContributors: vi.fn() }))
vi.mock('../../news-publishing/repositories', () => ({ newsRepository: members }))
vi.mock('../../news-publishing/ArticleEditor.jsx', () => ({
  default: ({ value, onChange }) => <textarea aria-label="Article" value={value} onChange={(e) => onChange(e.target.value)} />,
}))

import NewsTab from './NewsTab.jsx'
import { contributorChange } from './news/newsReviewLabels.js'
import { accessibleText } from '../../../test/accessibleText.js'

const AUTHOR = '10000000-0000-4000-8000-000000000001'
const ID = '30000000-0000-4000-8000-000000000003'
const BODY = JSON.stringify([{ id: 't', type: 'text', content: 'Clinic opens on Monday in Kano.' }])
const now = new Date().toISOString()
const listItem = (extra = {}) => ({ id: ID, headline: 'Clinic opens in Kano', subtitle: 'A new primary care centre', author_id: AUTHOR, status: 'pending', submitted_at: now, content_version: 1, profiles: { full_name: 'Amina Yusuf' }, ...extra })
const detail = (extra = {}) => ({
  story: { id: ID, headline: 'Clinic opens in Kano', subtitle: 'A new primary care centre', body: BODY, author_id: AUTHOR, status: 'pending', submitted_at: now, content_version: 2, contact_phone: '0803 000 0000', contact_email: 'amina@example.com', hero_image_url: null, ...extra },
  author: { id: AUTHOR, full_name: 'Amina Yusuf' },
  verifiedPhone: null,
  revisions: [
    { id: 2, version: 2, kind: 'author_edit', actor_user_id: AUTHOR, created_at: now },
    { id: 1, version: 1, kind: 'submitted', actor_user_id: AUTHOR, created_at: now },
  ],
})

let toast
let askConfirm
function renderTab() {
  toast = vi.fn()
  askConfirm = vi.fn(({ action }) => action())
  return render(<NewsTab showToast={toast} askConfirm={askConfirm} />)
}
async function openStory() {
  renderTab()
  fireEvent.click(await screen.findByRole('button', { name: /Open “Clinic opens in Kano”/ }))
  return screen.findByRole('heading', { name: 'Clinic opens in Kano' })
}

beforeEach(() => {
  Object.values(repo).forEach((fn) => fn.mockReset())
  repo.listNews.mockResolvedValue({ items: [listItem()], total: 1, counts: { pending: 1, approved: 4, rejected: 2 } })
  repo.getNewsDetail.mockResolvedValue(detail())
  repo.saveNews.mockResolvedValue({ id: ID })
  repo.approveNews.mockResolvedValue({ id: ID, status: 'approved' })
  repo.rejectNews.mockResolvedValue({ id: ID, status: 'rejected' })
  repo.deleteNews.mockResolvedValue({ success: true })
  repo.listNewsComments.mockResolvedValue({ items: [], total: 0, pageSize: 50 })
})

describe('News review list', () => {
  it('opens on the pending queue with the count in every status', async () => {
    renderTab()
    expect(await screen.findByText('Clinic opens in Kano')).toBeInTheDocument()
    expect(repo.listNews).toHaveBeenCalledWith({ status: 'pending', search: '', page: 1, pageSize: 25 })
    expect(screen.getByRole('button', { name: 'Pending (1)' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Published (4)' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Not approved (2)' })).toBeInTheDocument()
    expect(screen.getByText('1 story is waiting for review')).toBeInTheDocument()
  })

  it('shows another status when its filter is chosen', async () => {
    renderTab()
    await screen.findByText('Clinic opens in Kano')
    fireEvent.click(screen.getByRole('button', { name: 'Published (4)' }))
    await waitFor(() => expect(repo.listNews).toHaveBeenLastCalledWith({ status: 'approved', search: '', page: 1, pageSize: 25 }))
  })

  it('searches after typing stops', async () => {
    renderTab()
    await screen.findByText('Clinic opens in Kano')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search headlines and summaries' }), { target: { value: ' malaria ' } })
    await waitFor(() => expect(repo.listNews).toHaveBeenLastCalledWith({ status: 'pending', search: 'malaria', page: 1, pageSize: 25 }))
  })

  it('says the queue is clear, and says when a search finds nothing', async () => {
    repo.listNews.mockResolvedValue({ items: [], total: 0, counts: { pending: 0, approved: 0, rejected: 0 } })
    renderTab()
    expect(await screen.findByText('Nothing waiting for review')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } })
    expect(await screen.findByText('No stories match your search')).toBeInTheDocument()
  })

  it('pages through a long list', async () => {
    repo.listNews.mockResolvedValue({ items: [listItem()], total: 60, counts: { pending: 60, approved: 0, rejected: 0 } })
    renderTab()
    expect(await screen.findByText('Page 1 of 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(repo.listNews).toHaveBeenLastCalledWith({ status: 'pending', search: '', page: 2, pageSize: 25 }))
  })

  it('shows a load failure with a retry, never an empty queue', async () => {
    repo.listNews.mockRejectedValueOnce(new Error('Could not load news. Try again.'))
    renderTab()
    expect(await screen.findByText(/Could not load news/)).toBeInTheDocument()
    expect(screen.queryByText('Nothing waiting for review')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /try again|retry/i }))
    expect(await screen.findByText('Clinic opens in Kano')).toBeInTheDocument()
  })

  it('tells an admin without the News permission why, and asks for a new sign-in on an expired session', async () => {
    repo.listNews.mockRejectedValueOnce(new Error('Your admin role does not include News.'))
    renderTab()
    expect(await screen.findByText('Your admin role does not include News.')).toBeInTheDocument()

    repo.listNews.mockReset()
    repo.listNews.mockRejectedValue(new Error('Invalid or expired session'))
    renderTab()
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Session expired, re-login', expect.any(Object)))
  })
})

describe('Reviewing one story', () => {
  it('shows the story as readers will, with contact details for the editors and the edit history', async () => {
    await openStory()
    expect(repo.getNewsDetail).toHaveBeenCalledWith(ID)
    expect(screen.getByText('Clinic opens on Monday in Kano.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Call Amina Yusuf' })).toHaveAttribute('href', 'tel:08030000000')
    expect(screen.getByRole('link', { name: 'Email Amina Yusuf' })).toHaveAttribute('href', 'mailto:amina%40example.com')
    expect(screen.getByText('Edit history (2)')).toBeInTheDocument()
    expect(screen.getByText('Edited by the author · version 2')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to the list' }))
    expect(await screen.findByRole('button', { name: /Open “Clinic opens in Kano”/ })).toBeInTheDocument()
  })

  it('approves with the version the editor opened, once, however many times it is tapped', async () => {
    let finish
    repo.approveNews.mockImplementation(() => new Promise((r) => { finish = r }))
    await openStory()
    const approve = screen.getByRole('button', { name: 'Approve and publish' })
    fireEvent.click(approve)
    fireEvent.click(approve)
    finish({ id: ID, status: 'approved' })
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Published. The author has been told.', { type: 'success' }))
    expect(repo.approveNews).toHaveBeenCalledTimes(1)
    expect(repo.approveNews).toHaveBeenCalledWith(ID, { fields: {}, expectedVersion: 2 })
  })

  it('needs a reason to reject, and sends it to the author', async () => {
    await openStory()
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject and tell the author' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Tell the author what to change')
    expect(repo.rejectNews).not.toHaveBeenCalled()

    fireEvent.change(within(dialog).getByLabelText(/Reason for the author/), { target: { value: '  Please add a source for the figures.  ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject and tell the author' }))
    await waitFor(() => expect(repo.rejectNews).toHaveBeenCalledWith(ID, { reason: 'Please add a source for the figures.', expectedVersion: 2 }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('offers Take down rather than Approve on a published story', async () => {
    repo.getNewsDetail.mockResolvedValue(detail({ status: 'approved', published_at: now }))
    await openStory()
    expect(screen.queryByRole('button', { name: 'Approve and publish' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Take down' }))
    expect(await screen.findByRole('button', { name: 'Take down and tell the author' })).toBeInTheDocument()
    // The story's canonical address (Phase 5), not the bare id that redirects.
    expect(screen.getByRole('link', { name: /Open on CareFind/ })).toHaveAttribute('href', `/news/clinic-opens-in-kano-${ID}`)
  })

  it('shows the reason given when a story was not approved', async () => {
    repo.getNewsDetail.mockResolvedValue(detail({ status: 'rejected', rejection_reason: 'Needs a source.' }))
    await openStory()
    expect(screen.getByText(/Reason given to the author:/).parentElement).toHaveTextContent('Needs a source.')
    expect(screen.queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument()
  })

  it('saves only the fields the editor changed', async () => {
    await openStory()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByLabelText(/Headline/), { target: { value: 'New clinic opens in Kano' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(repo.saveNews).toHaveBeenCalledWith(ID, { fields: { headline: 'New clinic opens in Kano' }, expectedVersion: 2 }))
  })

  it('checks the edit before sending it', async () => {
    await openStory()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByLabelText(/Headline/), { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Add a headline.')
    expect(repo.saveNews).not.toHaveBeenCalled()
  })

  it('reloads instead of overwriting when the author changed the story meanwhile', async () => {
    repo.saveNews.mockRejectedValue(new Error('This story was changed since you opened it (the author may have edited it). Reload it before saving.'))
    await openStory()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByLabelText('Article'), { target: { value: BODY.replace('Monday', 'Tuesday') } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText(/The author changed this story while you had it open/)).toBeInTheDocument()
    await waitFor(() => expect(repo.getNewsDetail).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument()
  })

  it('asks before throwing away unsaved edits', async () => {
    await openStory()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByLabelText(/Headline/), { target: { value: 'Changed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(askConfirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard your changes?' }))
  })

  it('deletes only after a confirmation that names the gentler alternative, then returns to the list', async () => {
    await openStory()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(askConfirm).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Permanently delete this story?',
      consequence: expect.stringContaining('use Reject instead'),
    }))
    await waitFor(() => expect(repo.deleteNews).toHaveBeenCalledWith(ID))
    expect(await screen.findByRole('button', { name: /Open “Clinic opens in Kano”/ })).toBeInTheDocument()
  })

  it('shows the server’s reason when an action is refused', async () => {
    repo.approveNews.mockRejectedValue(new Error('Describe every image for readers who cannot see it (alt text).'))
    await openStory()
    fireEvent.click(screen.getByRole('button', { name: 'Approve and publish' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('alt text')
  })
})

const DANIEL = '20000000-0000-4000-8000-000000000002'
const MARY = '20000000-0000-4000-8000-000000000003'
const credit = (user_id, name, extra = {}) => ({ user_id, position: 1, name, recorded_name: name, avatar_url: null, is_verified: false, verification_label: null, specialty: null, added_by: 'the lead writer', created_at: now, ...extra })
const withCredits = (extra = {}) => ({
  ...detail(),
  contributors: [
    credit(DANIEL, 'Daniel Okafor', { is_verified: true, specialty: 'Paediatrics', recorded_name: 'Dan Okafor' }),
    credit(MARY, 'Mary Eze', { position: 2, added_by: 'Ngozi (editor)' }),
  ],
  revisions: [
    { id: 3, version: 3, kind: 'admin_edit', actor_admin_id: 'a1', actor_admin_name: 'Ngozi', created_at: now, contributors: [{ user_id: DANIEL, name: 'Daniel Okafor' }, { user_id: MARY, name: 'Mary Eze' }] },
    { id: 2, version: 2, kind: 'contributor_left', actor_user_id: 'x', actor_user_name: 'Chidi Nwosu', created_at: now, contributors: [{ user_id: DANIEL, name: 'Daniel Okafor' }] },
    { id: 1, version: 1, kind: 'submitted', actor_user_id: AUTHOR, created_at: now, contributors: [{ user_id: DANIEL, name: 'Daniel Okafor' }, { user_id: 'x', name: 'Chidi Nwosu' }] },
  ],
  ...extra,
})

describe('Co-authors (Phase 3)', () => {
  it('the list names everyone credited, lead writer first', async () => {
    repo.listNews.mockResolvedValue({ items: [listItem({ contributors: [{ user_id: DANIEL, name: 'Daniel Okafor' }, { user_id: MARY, name: 'Mary Eze' }] })], total: 1, counts: { pending: 1, approved: 0, rejected: 0 } })
    renderTab()
    expect(await screen.findByRole('button', { name: 'Open “Clinic opens in Kano” by Amina Yusuf, Daniel Okafor and Mary Eze, Pending' })).toBeInTheDocument()
    expect(screen.getByText('Amina Yusuf, Daniel Okafor and Mary Eze')).toBeInTheDocument()
  })

  it('shows the lead writer and every co-author, with who added them and the name they were credited under', async () => {
    repo.getNewsDetail.mockResolvedValue(withCredits())
    await openStory()
    const rows = within(screen.getByRole('list', { name: 'Authors' })).getAllByRole('listitem').map(accessibleText)
    expect(rows[0]).toMatch(/^Amina YusufLead writer/)
    expect(rows.slice(1)).toEqual([
      'Daniel OkaforCo-author · added by the lead writer · credited as “Dan Okafor”',
      'Mary EzeCo-author · added by Ngozi (editor)',
    ])
    expect(screen.getByRole('link', { name: 'Daniel Okafor' })).toHaveAttribute('href', `/u/daniel-okafor-paediatrics-${DANIEL}`)
    expect(screen.getByRole('link', { name: 'Daniel Okafor' })).toHaveAttribute('target', '_blank')
  })

  it('a single-author story says so', async () => {
    await openStory()
    expect(within(screen.getByRole('list', { name: 'Authors' })).getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByText('No co-authors.')).toBeInTheDocument()
  })

  it('the edit history shows who changed the co-authors and how', async () => {
    repo.getNewsDetail.mockResolvedValue(withCredits())
    await openStory()
    expect(screen.getByText('Co-author removed their name · version 2')).toBeInTheDocument()
    expect(screen.getByText(/^Chidi Nwosu ·/)).toBeInTheDocument()
    expect(screen.getByText('Co-authors removed: Chidi Nwosu')).toBeInTheDocument()
    expect(screen.getByText('Co-authors added: Mary Eze')).toBeInTheDocument()
    expect(screen.getByText('Co-authors: Daniel Okafor, Chidi Nwosu')).toBeInTheDocument()
  })

  it('keeps the co-authors when other fields are edited (they are not sent)', async () => {
    repo.getNewsDetail.mockResolvedValue(withCredits())
    await openStory()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByLabelText(/Headline/), { target: { value: 'New clinic opens in Kano' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(repo.saveNews).toHaveBeenCalledWith(ID, { fields: { headline: 'New clinic opens in Kano' }, expectedVersion: 2 }))
  })

  it('an editor can remove a co-author; the new list is sent in order', async () => {
    repo.getNewsDetail.mockResolvedValue(withCredits())
    await openStory()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const picker = await screen.findByRole('list', { name: 'Credited on this story' })
    expect(within(picker).getAllByRole('listitem').map(accessibleText)[0]).toMatch(/^Amina YusufLead writer/)
    fireEvent.click(screen.getByRole('button', { name: 'Remove Daniel Okafor' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(repo.saveNews).toHaveBeenCalledWith(ID, { fields: { contributors: [MARY] }, expectedVersion: 2 }))
  })

  it('an editor can add a co-author found by search, and publish in the same step', async () => {
    members.searchContributors.mockResolvedValue([{ id: MARY, name: 'Mary Eze', avatarUrl: null, isVerified: false, label: '' }])
    await openStory()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByRole('combobox', { name: 'Add a co-author' }), { target: { value: 'ma' } })
    fireEvent.click(await screen.findByRole('option', { name: /Mary Eze/ }, { timeout: 2000 }))
    expect(members.searchContributors).toHaveBeenCalledWith('ma')
    fireEvent.click(screen.getByRole('button', { name: 'Save and publish' }))
    await waitFor(() => expect(repo.approveNews).toHaveBeenCalledWith(ID, { fields: { contributors: [MARY] }, expectedVersion: 2 }))
  })
})

describe('contributorChange', () => {
  const d = { user_id: 'd', name: 'Daniel' }
  const m = { user_id: 'm', name: 'Mary' }
  it('describes additions, removals and reordering; nothing for old revisions without a snapshot', () => {
    expect(contributorChange({ contributors: [d, m] }, { contributors: [m, d] })).toBe('Co-author order changed')
    expect(contributorChange({ contributors: [d] }, { contributors: [d] })).toBeNull()
    expect(contributorChange({ contributors: [] }, undefined)).toBeNull()
    expect(contributorChange({ contributors: null }, { contributors: [d] })).toBeNull()
    expect(contributorChange({ contributors: [m] }, { contributors: [d] })).toBe('Co-authors added: Mary. Co-authors removed: Daniel')
    expect(contributorChange({ contributors: [d] }, { contributors: null })).toBe('Co-authors: Daniel')
  })
})


// Phase 4: comment moderation, across stories (the Comments view) and on one published story.
describe('News comment moderation', () => {
  const C = '40000000-0000-4000-8000-000000000004'
  const comment = (extra = {}) => ({ id: C, news_id: ID, user_id: AUTHOR, parent_id: null, content: 'Buy cheap pills at <b>spam.example</b>', created_at: now, deleted_at: null, hidden_at: null, hidden_by: null, hidden_reason: null, author_name: 'Musa Ali', hidden_by_name: null, story: { id: ID, headline: 'Clinic opens in Kano', status: 'approved' }, ...extra })
  async function openComments() {
    renderTab()
    fireEvent.click(await screen.findByRole('button', { name: 'Comments' }))
  }

  it('lists the newest visible comments across stories, as plain text, with the story they are on', async () => {
    repo.listNewsComments.mockResolvedValue({ items: [comment()], total: 1, pageSize: 50 })
    await openComments()
    const list = await screen.findByRole('list', { name: 'Comments' })
    expect(repo.listNewsComments).toHaveBeenCalledWith({ newsId: null, filter: 'visible', page: 1 })
    expect(list).toHaveTextContent('Musa Ali')
    expect(within(list).getByText('Buy cheap pills at <b>spam.example</b>')).toBeInTheDocument()
    expect(list.querySelector('b')).toBeNull()
    expect(within(list).getByRole('button', { name: '“Clinic opens in Kano”' })).toBeInTheDocument()
  })

  it('hiding needs a reason, which is sent; the list is read again', async () => {
    repo.listNewsComments.mockResolvedValue({ items: [comment()], total: 1, pageSize: 50 })
    repo.moderateNewsComment.mockResolvedValue({ id: C, hidden: true, replies: 2 })
    await openComments()
    fireEvent.click(await screen.findByRole('button', { name: 'Hide the comment by Musa Ali' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hide and tell the commenter' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('at least 3 characters')
    expect(repo.moderateNewsComment).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Reason/ }), { target: { value: '  Advertising  ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hide and tell the commenter' }))
    await waitFor(() => expect(repo.moderateNewsComment).toHaveBeenCalledWith(C, 'hide', 'Advertising'))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Comment hidden, with 2 replies. The commenter was told why.', { type: 'success' }))
    await waitFor(() => expect(repo.listNewsComments.mock.calls.length).toBeGreaterThan(1))
  })

  it('shows hidden comments with who hid them and why, and restores them; replies of a hidden thread point to their comment', async () => {
    repo.listNewsComments.mockResolvedValue({ items: [
      comment({ hidden_at: now, hidden_by: 'a1', hidden_by_name: 'Editor Joy', hidden_reason: 'Advertising' }),
      comment({ id: '50000000-0000-4000-8000-000000000005', parent_id: C, content: 'Me too', hidden_at: now, hidden_reason: 'Part of a hidden thread', hidden_by_name: 'Editor Joy' }),
    ], total: 2, pageSize: 50 })
    repo.moderateNewsComment.mockResolvedValue({ id: C, hidden: false, replies: 1 })
    await openComments()
    fireEvent.click(await screen.findByRole('button', { name: 'Hidden' }))
    await waitFor(() => expect(repo.listNewsComments).toHaveBeenLastCalledWith({ newsId: null, filter: 'hidden', page: 1 }))
    expect(await screen.findByText(/Hidden by Editor Joy .*“Advertising”/)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Restore' })).toHaveLength(1)
    expect(screen.getByText(/Restore the comment it replies to/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(repo.moderateNewsComment).toHaveBeenCalledWith(C, 'restore', undefined))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Comment restored, with 1 reply.', { type: 'success' }))
  })

  it('a refused action shows the server’s reason', async () => {
    repo.listNewsComments.mockResolvedValue({ items: [comment({ hidden_at: now, hidden_reason: 'Spam' })], total: 1, pageSize: 50 })
    repo.moderateNewsComment.mockRejectedValue(new Error('This comment is not hidden.'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await openComments()
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('This comment is not hidden.', { type: 'error' }))
  })

  it('an empty and a failed list each say so', async () => {
    await openComments()
    expect(await screen.findByText('No comments yet.')).toBeInTheDocument()
    repo.listNewsComments.mockRejectedValue(new Error('down'))
    fireEvent.click(screen.getByRole('button', { name: 'Hidden' }))
    expect(await screen.findByText('Could not load comments.')).toBeInTheDocument()
  })

  it('a published story’s review screen has its own comments, for that story only', async () => {
    repo.listNews.mockResolvedValue({ items: [listItem({ status: 'approved' })], total: 1, counts: { pending: 0, approved: 1, rejected: 0 } })
    repo.getNewsDetail.mockResolvedValue(detail({ status: 'approved' }))
    repo.listNewsComments.mockResolvedValue({ items: [comment()], total: 1, pageSize: 50 })
    await openStory()
    fireEvent.click(screen.getByText('Readers’ comments'))
    await waitFor(() => expect(repo.listNewsComments).toHaveBeenCalledWith({ newsId: ID, filter: 'visible', page: 1 }))
    expect(await screen.findByText('Buy cheap pills at <b>spam.example</b>')).toBeInTheDocument()
  })

  it('a story still under review has no comments section', async () => {
    await openStory()
    expect(screen.queryByText('Readers’ comments')).toBeNull()
  })
})

describe('Search and social (Phase 5)', () => {
  const seoStory = (extra = {}) => detail({ seo_title: null, seo_description: null, seo_keywords: null, ...extra })
  const panel = () => screen.getByRole('region', { name: 'Search and social' })

  it('before the database update, explains that the values are generated and offers no form', async () => {
    await openStory()
    expect(within(panel()).getByText(/once the database update for them is applied/)).toBeInTheDocument()
    expect(within(panel()).queryByRole('button', { name: /Edit search and social/ })).toBeNull()
    // The previews still show what readers and search engines get.
    expect(within(panel()).getByText('Clinic opens in Kano | CareFind')).toBeInTheDocument()
  })

  it('shows the generated values, the address and both previews', async () => {
    repo.getNewsDetail.mockResolvedValue(seoStory())
    await openStory()
    const p = within(panel())
    expect(p.getByText('(from the headline)')).toBeInTheDocument()
    expect(p.getByText('(generated from the story)')).toBeInTheDocument()
    expect(p.getByText('A new primary care centre', { selector: 'dd' })).toBeInTheDocument()
    expect(p.getAllByText(`https://carefind.app/news/clinic-opens-in-kano-${ID}`).length).toBeGreaterThan(0)
    expect(p.getByText(/No image: the card shows text only/)).toBeInTheDocument()
  })

  it('saves only what changed, normalised; an emptied field goes back to generated; then reloads', async () => {
    repo.getNewsDetail.mockResolvedValue(seoStory({ seo_description: 'Three Kano clinics now open on Mondays. Where they are and what they offer.' }))
    await openStory()
    fireEvent.click(within(panel()).getByRole('button', { name: 'Edit search and social' }))
    fireEvent.change(screen.getByLabelText('Search title (optional)'), { target: { value: '  New   clinic opens in Kano ' } })
    fireEvent.change(screen.getByLabelText('Search description (optional)'), { target: { value: '   ' } })
    fireEvent.change(screen.getByLabelText('Keywords (optional)'), { target: { value: 'Clinic, KANO, clinic' } })
    expect(within(panel()).getByText('New clinic opens in Kano | CareFind')).toBeInTheDocument()   // live preview
    fireEvent.click(within(panel()).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(repo.saveNews).toHaveBeenCalledWith(ID, {
      fields: { seo_title: 'New clinic opens in Kano', seo_description: null, seo_keywords: ['clinic', 'kano'] },
      expectedVersion: 2,
    }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Search and social settings saved.', { type: 'success' }))
    await waitFor(() => expect(repo.getNewsDetail.mock.calls.length).toBeGreaterThan(1))
  })

  it('after saving, the stored values show at once, without waiting for the reload (which may never come)', async () => {
    repo.getNewsDetail.mockResolvedValueOnce(seoStory())
    await openStory()
    repo.getNewsDetail.mockImplementation(() => new Promise(() => {}))   // the reload never finishes
    repo.saveNews.mockResolvedValueOnce({ id: ID, seo_title: 'New clinic opens in Kano', seo_description: null, seo_keywords: ['clinic', 'kano'] })
    fireEvent.click(within(panel()).getByRole('button', { name: 'Edit search and social' }))
    fireEvent.change(screen.getByLabelText('Search title (optional)'), { target: { value: 'New clinic opens in Kano' } })
    fireEvent.change(screen.getByLabelText('Keywords (optional)'), { target: { value: 'Clinic, kano' } })
    fireEvent.click(within(panel()).getByRole('button', { name: 'Save' }))
    await within(panel()).findByRole('button', { name: 'Edit search and social' })
    const p = within(panel())
    expect(p.getByText('New clinic opens in Kano', { selector: 'dd' })).toBeInTheDocument()
    expect(p.queryByText('(from the headline)')).toBeNull()
    expect(p.getByText('clinic, kano', { selector: 'dd' })).toBeInTheDocument()
    expect(p.getByText('New clinic opens in Kano | CareFind')).toBeInTheDocument()
    // Editing again starts from the stored values, not the stale ones.
    fireEvent.click(p.getByRole('button', { name: 'Edit search and social' }))
    expect(screen.getByLabelText('Search title (optional)')).toHaveValue('New clinic opens in Kano')
  })

  it('shows a broken rule before saving and keeps Save disabled', async () => {
    repo.getNewsDetail.mockResolvedValue(seoStory())
    await openStory()
    fireEvent.click(within(panel()).getByRole('button', { name: 'Edit search and social' }))
    fireEvent.change(screen.getByLabelText('Search title (optional)'), { target: { value: 'x'.repeat(75) } })
    expect(within(panel()).getByRole('alert')).toHaveTextContent('The search title is too long (70 characters at most).')
    expect(within(panel()).getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByText('75/70 characters. Empty: the headline is used.')).toBeInTheDocument()
    expect(repo.saveNews).not.toHaveBeenCalled()
  })

  it('nothing changed: closes without a request; the database\'s refusal is shown as it is', async () => {
    repo.getNewsDetail.mockResolvedValue(seoStory())
    await openStory()
    fireEvent.click(within(panel()).getByRole('button', { name: 'Edit search and social' }))
    fireEvent.click(within(panel()).getByRole('button', { name: 'Save' }))
    expect(repo.saveNews).not.toHaveBeenCalled()
    expect(within(panel()).getByRole('button', { name: 'Edit search and social' })).toBeInTheDocument()

    vi.spyOn(console, 'error').mockImplementation(() => {})
    repo.saveNews.mockRejectedValueOnce(new Error('The search title is too short (at least 10 characters).'))
    fireEvent.click(within(panel()).getByRole('button', { name: 'Edit search and social' }))
    fireEvent.change(screen.getByLabelText('Search title (optional)'), { target: { value: 'A fine search title' } })
    fireEvent.click(within(panel()).getByRole('button', { name: 'Save' }))
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('too short')
  })
})

describe('Main image description (Phase 6, A89)', () => {
  const HERO = `https://abc.supabase.co/storage/v1/object/public/news-images/${AUTHOR}/1733330000000-ab12cd.jpg`
  const NEW_HERO = 'https://abc.supabase.co/storage/v1/object/public/news-images/e0000000-0000-4000-8000-00000000000e/1733330000001-ef34gh.jpg'
  const openEdit = async () => {
    await openStory()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await screen.findByLabelText(/Headline/)
  }

  it('before the database update (no such column), shows no description and never sends one', async () => {
    repo.getNewsDetail.mockResolvedValue(detail({ hero_image_url: HERO }))
    await openStory()
    expect(screen.queryByText(/image description/i)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByLabelText(/Headline/), { target: { value: 'New clinic opens in Kano' } })
    expect(screen.queryByLabelText(/Describe the main image/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(repo.saveNews).toHaveBeenCalledWith(ID, { fields: { headline: 'New clinic opens in Kano' }, expectedVersion: 2 }))
  })

  it('shows the description under the image, as its alt text, and saves a change to it alone', async () => {
    repo.getNewsDetail.mockResolvedValue(detail({ hero_image_url: HERO, hero_image_alt: 'A nurse at a Kano clinic' }))
    await openStory()
    // The story's own image and the share-card preview (newsSeo shareImage) are both described by it.
    expect(screen.getAllByRole('img', { name: 'A nurse at a Kano clinic' }).length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('Image description: A nurse at a Kano clinic')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const field = await screen.findByLabelText(/Describe the main image/)
    expect(field).toHaveValue('A nurse at a Kano clinic')
    expect(field).toHaveAttribute('maxLength', '250')
    fireEvent.change(field, { target: { value: 'A nurse vaccinating a child' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(repo.saveNews).toHaveBeenCalledWith(ID, { fields: { hero_image_alt: 'A nurse vaccinating a child' }, expectedVersion: 2 }))
  })

  it('an older story without one says so, and can still be edited elsewhere or published as it is', async () => {
    repo.getNewsDetail.mockResolvedValue(detail({ hero_image_url: HERO, hero_image_alt: null }))
    await openStory()
    expect(screen.getByText(/No image description/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(await screen.findByLabelText(/Headline/), { target: { value: 'New clinic opens in Kano' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(repo.saveNews).toHaveBeenCalledWith(ID, { fields: { headline: 'New clinic opens in Kano' }, expectedVersion: 2 }))
  })

  it('a description cannot be emptied while the image stays (checked before sending)', async () => {
    repo.getNewsDetail.mockResolvedValue(detail({ hero_image_url: HERO, hero_image_alt: 'A nurse at a Kano clinic' }))
    await openEdit()
    fireEvent.change(screen.getByLabelText(/Describe the main image/), { target: { value: '  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Describe the main image for readers who cannot see it.')
    expect(repo.saveNews).not.toHaveBeenCalled()
  })

  it('a replaced image starts with an empty description, which must be written before saving', async () => {
    const { uploadNewsImageFile } = await import('../../news-publishing/newsImageUpload.js')
    uploadNewsImageFile.mockResolvedValue({ url: NEW_HERO, path: 'x', width: 1, height: 1 })
    repo.getNewsDetail.mockResolvedValue(detail({ hero_image_url: HERO, hero_image_alt: 'A nurse at a Kano clinic' }))
    await openEdit()
    fireEvent.change(screen.getByLabelText('Choose a main image'), { target: { files: [new File(['x'], 'new.jpg', { type: 'image/jpeg' })] } })
    await waitFor(() => expect(screen.getByLabelText(/Describe the main image/)).toHaveValue(''))
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Describe the main image')
    expect(repo.saveNews).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText(/Describe the main image/), { target: { value: 'The clinic from outside' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(repo.saveNews).toHaveBeenCalledWith(ID, { fields: { hero_image_url: NEW_HERO, hero_image_alt: 'The clinic from outside' }, expectedVersion: 2 }))
  })

  it('removing the image removes its description too', async () => {
    repo.getNewsDetail.mockResolvedValue(detail({ hero_image_url: HERO, hero_image_alt: 'A nurse at a Kano clinic' }))
    await openEdit()
    fireEvent.click(screen.getByRole('button', { name: 'Remove main image' }))
    expect(screen.queryByLabelText(/Describe the main image/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(repo.saveNews).toHaveBeenCalledWith(ID, { fields: { hero_image_url: '', hero_image_alt: '' }, expectedVersion: 2 }))
  })
})
