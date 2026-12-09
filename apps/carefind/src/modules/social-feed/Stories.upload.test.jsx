import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createRef } from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'

// A member's story photo that cannot be uploaded stops the post (CODE_AUDIT A98). Before, the upload error was ignored
// and the story was published without its photo, telling the member nothing.
const storage = vi.hoisted(() => ({ upload: vi.fn(), getPublicUrl: vi.fn() }))
vi.mock('../../config/supabaseClient', () => {
  const platformStory = { id: 's1', title: 'Welcome', is_platform: true, created_at: '2026-12-09T06:00:00Z', expires_at: '2099-01-01T00:00:00Z', view_count: 0 }
  const q = {}
  for (const m of ['select', 'eq', 'gt', 'or', 'in', 'order', 'limit']) q[m] = () => q
  q.maybeSingle = () => Promise.resolve({ data: null, error: null })
  q.then = (resolve) => resolve({ data: [platformStory], error: null })
  return { supabase: { from: () => q, rpc: () => Promise.resolve({ data: null, error: null }), storage: { from: () => storage } } }
})
const auth = vi.hoisted(() => ({ user: { id: 'u1' }, loading: false }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('../../services/ensureProfile.js', () => ({ ensureProfile: async () => {} }))
vi.mock('./storyViews.js', () => ({ fetchViewedStoryIds: async () => new Set(), markStoriesViewed: async () => {} }))
const repo = vi.hoisted(() => ({ createStory: vi.fn() }))
vi.mock('./repositories/storyRepository', () => ({ storyRepository: repo }))
import Stories from './Stories.jsx'

async function openComposerWith(file) {
  const ref = createRef()
  const { container } = render(<Stories ref={ref} />)
  await waitFor(() => expect(ref.current).toBeTruthy())
  await waitFor(() => expect(container.querySelector('.cf-hscroll')).toBeTruthy())
  act(() => ref.current.openComposer())
  fireEvent.change(screen.getByPlaceholderText('Title (optional)'), { target: { value: 'My day' } })
  fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } })
  fireEvent.click(screen.getByRole('button', { name: 'Share to story' }))
}

describe('Stories: posting a story with a photo', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    repo.createStory.mockResolvedValue(undefined)
  })

  it('does not post the story when the photo upload fails, says so, and keeps what the member wrote', async () => {
    storage.upload.mockResolvedValue({ error: { message: 'The object exceeded the maximum allowed size' } })
    await openComposerWith(new File(['x'], 'photo.png', { type: 'image/png' }))
    expect(await screen.findByText(/Your story was not posted/)).toBeInTheDocument()
    expect(repo.createStory).not.toHaveBeenCalled()
    expect(screen.getByPlaceholderText('Title (optional)')).toHaveValue('My day')
    expect(screen.getByRole('button', { name: 'Share to story' })).not.toBeDisabled()
  })

  it('refuses a file the story bucket would refuse, before uploading anything', async () => {
    await openComposerWith(new File(['<svg/>'], 'drawing.svg', { type: 'image/svg+xml' }))
    expect(await screen.findByText(/not supported/)).toBeInTheDocument()
    expect(storage.upload).not.toHaveBeenCalled()
    expect(repo.createStory).not.toHaveBeenCalled()
  })

  it('posts the story with the uploaded photo when the upload succeeds', async () => {
    storage.upload.mockResolvedValue({ error: null })
    storage.getPublicUrl.mockReturnValue({ data: { publicUrl: 'https://cdn.example/story-images/user-u1-abc.png' } })
    await openComposerWith(new File(['x'], 'photo.png', { type: 'image/png' }))
    await waitFor(() => expect(repo.createStory).toHaveBeenCalledTimes(1))
    expect(repo.createStory.mock.calls[0][0]).toMatchObject({ title: 'My day', image_url: 'https://cdn.example/story-images/user-u1-abc.png', user_id: 'u1', is_platform: false })
    expect(storage.upload.mock.calls[0][0]).toMatch(/^user-u1-[\w-]+\.png$/)
  })
})
