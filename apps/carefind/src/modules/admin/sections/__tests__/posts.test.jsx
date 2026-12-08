// The Posts section and its detail drawer against a faked admin API, inside the real AdminProvider (confirmation
// dialog, toasts, permission checks) and a router (the open post is kept in the URL).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { renderWithQueryClient as render } from '../../../../test/renderWithQueryClient.jsx'

const api = vi.hoisted(() => ({ callAdminAuth: vi.fn() }))
vi.mock('../../adminApi', async () => ({ ...(await vi.importActual('../../adminApi')), callAdminAuth: api.callAdminAuth }))

import { AdminProvider } from '../../AdminContext.jsx'
import PostsSection from '../PostsSection.jsx'

const POST_ID = 'f0000000-0000-4000-8000-000000000001'
const SUPER = { id: 'a1', full_name: 'Boss', role: 'super_admin' }
const IMG = (n) => `https://test.supabase.co/storage/v1/object/public/post-images/u/${n}.jpg`
const now = new Date().toISOString()
const listRow = { id: POST_ID, content: 'Free antibiotics, message me', post_type: 'text', created_at: now, view_count: 4, image_urls: [IMG(1), IMG(2)], author: { name: 'Dr Ada' } }
const detail = (over = {}) => ({
  data: {
    post: { id: POST_ID, user_id: 'u1', content: 'Free antibiotics, message me', post_type: 'text', created_at: now, updated_at: null, image_url: IMG(1), image_urls: [IMG(1), IMG(2)], ...over },
    author: { id: 'u1', full_name: 'Dr Ada', is_verified: false },
    engagement: { views: 4, reposts: 0, reactions: 2, comments: 1 },
    reports: [{ id: 'r1', status: 'pending', reason: 'Selling medicine', created_at: now }],
    history: [],
    unavailable: [],
  },
})

function routes(map) {
  api.callAdminAuth.mockImplementation(async (action, payload) => {
    const v = map[action]
    if (v === undefined) return { data: [] }
    const out = typeof v === 'function' ? v(payload) : v
    if (out instanceof Error) throw out
    return out
  })
}
const httpError = (status, message) => Object.assign(new Error(message), { status })

function renderPosts({ permissions = { posts: true }, admin = SUPER, url = '/admin-panel?section=posts' } = {}) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <AdminProvider admin={admin} permissions={permissions} onSignOut={() => {}}>
        <PostsSection />
      </AdminProvider>
    </MemoryRouter>,
  )
}
const drawer = async () => within(await screen.findByRole('dialog', { name: /Text by Dr Ada/ }))
const topDialog = async () => { const all = await screen.findAllByRole('dialog'); return within(all[all.length - 1]) }

beforeEach(() => vi.clearAllMocks())

describe('Posts list', () => {
  it('shows the author, the media and the type for each post', async () => {
    routes({ list_posts: { data: [listRow], count: 1 } })
    renderPosts()
    expect(await screen.findByText('Dr Ada')).toBeInTheDocument()
    expect(screen.getByText('With 2 images')).toBeInTheDocument()
    expect(screen.getByText('1 post on the feed. Open a post to see it in full, edit it or remove it.')).toBeInTheDocument()
  })

  it('says when the list could not be loaded, with Retry', async () => {
    routes({ list_posts: httpError(500, 'Could not load posts.') })
    renderPosts()
    expect(await screen.findByText(/Posts could not be loaded/)).toBeInTheDocument()
  })

  it('Clear filters appears only while filtering and resets them', async () => {
    routes({ list_posts: { data: [listRow], count: 1 } })
    renderPosts()
    await screen.findByText('Dr Ada')
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Article' }))
    await waitFor(() => expect(api.callAdminAuth).toHaveBeenCalledWith('list_posts', expect.objectContaining({ type: 'article', page: 1 })))
    fireEvent.click(await screen.findByRole('button', { name: 'Clear filters' }))
    // The unfiltered page comes back (from cache) and the filter control shows "All types" again.
    await waitFor(() => expect(screen.getByRole('button', { name: 'All types' })).toHaveAttribute('aria-pressed', 'true'))
    expect(screen.getByRole('button', { name: 'Article' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
  })
})

describe('Post drawer', () => {
  it('opens from the row and shows the full post, reports and engagement', async () => {
    routes({ list_posts: { data: [listRow], count: 1 }, get_post_detail: detail() })
    renderPosts()
    fireEvent.click(await screen.findByRole('button', { name: 'Open post' }))
    const d = await drawer()
    expect(d.getByText('Selling medicine')).toBeInTheDocument()
    expect(d.getByText('Pending')).toBeInTheDocument()
    expect(d.getByAltText('Image 1 of 2')).toBeInTheDocument()
    expect(api.callAdminAuth).toHaveBeenCalledWith('get_post_detail', { id: POST_ID })
  })

  it('reopens from the URL', async () => {
    routes({ list_posts: { data: [listRow], count: 1 }, get_post_detail: detail() })
    renderPosts({ url: `/admin-panel?section=posts&post=${POST_ID}` })
    expect(await drawer()).toBeTruthy()
  })

  it('names what could not be loaded instead of showing it as empty', async () => {
    const d0 = detail()
    d0.data.reports = null
    d0.data.engagement.reactions = null
    d0.data.unavailable = ['reports', 'reactions']
    routes({ list_posts: { data: [listRow], count: 1 }, get_post_detail: d0 })
    renderPosts({ url: `/admin-panel?section=posts&post=${POST_ID}` })
    const d = await drawer()
    expect(d.getByText('Reports could not be loaded.')).toBeInTheDocument()
    expect(d.getByText('Could not be counted')).toBeInTheDocument()
  })

  it('a role without Posts edit rights sees no Edit button', async () => {
    routes({ list_posts: { data: [listRow], count: 1 }, get_post_detail: detail() })
    renderPosts({ admin: { id: 'm1', role: 'moderator' }, permissions: { moderation: true }, url: `/admin-panel?section=posts&post=${POST_ID}` })
    const d = await drawer()
    expect(d.queryByRole('button', { name: 'Edit post' })).toBeNull()
  })
})

describe('Post editing', () => {
  async function openEditor(map = {}) {
    routes({ list_posts: { data: [listRow], count: 1 }, get_post_detail: detail(), ...map })
    renderPosts({ url: `/admin-panel?section=posts&post=${POST_ID}` })
    const d = await drawer()
    fireEvent.click(d.getByRole('button', { name: 'Edit post' }))
    return within(await screen.findByRole('dialog', { name: /Edit text by Dr Ada/ }))
  }

  it('loads the existing text, previews the change and saves it with the loaded version', async () => {
    const d = await openEditor({ update_post: (p) => ({ data: { ...detail().data.post, content: p.changes.content, updated_at: now }, audited: true }) })
    const box = d.getByLabelText(/Post text/)
    expect(box).toHaveValue('Free antibiotics, message me')
    fireEvent.change(box, { target: { value: 'Ask a pharmacist about antibiotics.' } })
    fireEvent.click(d.getByRole('button', { name: 'Preview' }))
    expect(d.getByText('This is how the post will look to members after you save.')).toBeInTheDocument()
    expect(d.getByText('Ask a pharmacist about antibiotics.')).toBeInTheDocument()
    fireEvent.click(d.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(api.callAdminAuth).toHaveBeenCalledWith('update_post', { id: POST_ID, expectedUpdatedAt: null, changes: { content: 'Ask a pharmacist about antibiotics.' } }))
    expect(await screen.findByText('Post saved. The author has been told a moderator edited it.')).toBeInTheDocument()
  })

  it('removes an image only after confirmation, keeping the others in order', async () => {
    const d = await openEditor({ update_post: { data: { ...detail().data.post, image_urls: [IMG(2)] }, audited: true } })
    fireEvent.click(d.getAllByRole('button', { name: 'Remove image' })[0])
    expect(d.getByText('Images (1 of 2 kept)')).toBeInTheDocument()
    fireEvent.click(d.getByRole('button', { name: 'Save changes' }))
    const confirm = await topDialog()
    expect(confirm.getByText(/Remove an image from this post/)).toBeInTheDocument()
    fireEvent.click(confirm.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(api.callAdminAuth).toHaveBeenCalledWith('update_post', expect.objectContaining({ changes: { image_urls: [IMG(2)] } })))
  })

  it('does not send empty text: the same rule as the server is shown first', async () => {
    const d = await openEditor()
    fireEvent.change(d.getByLabelText(/Post text/), { target: { value: '   ' } })
    expect(d.getByText(/A post needs some text/)).toBeInTheDocument()
    fireEvent.click(d.getByRole('button', { name: 'Save changes' }))
    expect(api.callAdminAuth).not.toHaveBeenCalledWith('update_post', expect.anything())
  })

  it('a stale edit is not overwritten: the conflict is explained and the latest version can be loaded', async () => {
    let loads = 0
    const d = await openEditor({
      update_post: httpError(409, 'This post was changed after you opened it.'),
      get_post_detail: () => { loads += 1; return loads > 1 ? detail({ content: 'Author rewrote it', updated_at: now }) : detail() },
    })
    fireEvent.change(d.getByLabelText(/Post text/), { target: { value: 'Admin edit' } })
    fireEvent.click(d.getByRole('button', { name: 'Save changes' }))
    expect(await d.findByText('Someone changed this post after you opened it.')).toBeInTheDocument()
    expect(d.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    fireEvent.click(d.getByRole('button', { name: 'Load the latest version' }))
    await waitFor(() => expect(d.getByLabelText(/Post text/)).toHaveValue('Author rewrote it'))
  })

  it('a server refusal is shown in the editor and the draft is kept', async () => {
    const d = await openEditor({ update_post: httpError(403, 'Your admin role does not allow this action.') })
    fireEvent.change(d.getByLabelText(/Post text/), { target: { value: 'Admin edit' } })
    fireEvent.click(d.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Your admin role does not allow this action.')).toBeInTheDocument()
    expect(d.getByLabelText(/Post text/)).toHaveValue('Admin edit')
  })

  it('a backend failure keeps the draft and says so', async () => {
    const d = await openEditor({ update_post: httpError(500, 'This could not be completed. Try again.') })
    fireEvent.change(d.getByLabelText(/Post text/), { target: { value: 'Admin edit' } })
    fireEvent.click(d.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText(/This could not be completed/)).toBeInTheDocument()
    expect(d.getByLabelText(/Post text/)).toHaveValue('Admin edit')
  })

  it('warns when the audit entry could not be written', async () => {
    const d = await openEditor({ update_post: { data: { ...detail().data.post, content: 'x2' }, audited: false } })
    fireEvent.change(d.getByLabelText(/Post text/), { target: { value: 'x2' } })
    fireEvent.click(d.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText(/the audit entry could not be written/)).toBeInTheDocument()
  })

  it('cancelling with unsaved changes asks before discarding them', async () => {
    const d = await openEditor()
    fireEvent.change(d.getByLabelText(/Post text/), { target: { value: 'Admin edit' } })
    fireEvent.click(d.getByRole('button', { name: 'Cancel' }))
    const confirm = await topDialog()
    fireEvent.click(confirm.getByRole('button', { name: 'Discard changes' }))
    expect(await screen.findByRole('button', { name: 'Edit post' })).toBeInTheDocument()
    expect(api.callAdminAuth).not.toHaveBeenCalledWith('update_post', expect.anything())
  })
})

describe('Post removal', () => {
  it('removes by the post id, after a confirmation that names the reports it closes', async () => {
    routes({ list_posts: { data: [listRow], count: 1 }, get_post_detail: detail(), delete_post: { success: true } })
    renderPosts({ url: `/admin-panel?section=posts&post=${POST_ID}` })
    const d = await drawer()
    fireEvent.click(d.getByRole('button', { name: 'Remove post' }))
    const confirm = await topDialog()
    expect(confirm.getByText(/Its report is closed as content removed/)).toBeInTheDocument()
    fireEvent.click(confirm.getByRole('button', { name: 'Remove post' }))
    await waitFor(() => expect(api.callAdminAuth).toHaveBeenCalledWith('delete_post', { id: POST_ID }))
  })
})
