// Stories and Promotions sections with their editors, against a faked admin API and a faked upload, inside the real
// AdminProvider (confirmation dialog, toasts).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQueryClient as render } from '../../../../test/renderWithQueryClient.jsx'

const api = vi.hoisted(() => ({ callAdminAuth: vi.fn(), uploadMedia: vi.fn() }))
vi.mock('../../adminApi', async () => ({ ...(await vi.importActual('../../adminApi')), callAdminAuth: api.callAdminAuth }))
vi.mock('../../lib/adminUpload.js', async () => ({ ...(await vi.importActual('../../lib/adminUpload.js')), uploadMedia: api.uploadMedia }))

import { AdminProvider } from '../../AdminContext.jsx'
import StoriesSection from '../StoriesSection.jsx'
import PromotionsSection from '../PromotionsSection.jsx'

const ADMIN = { id: 'a1', full_name: 'Content Editor', role: 'staff' }
const inHours = (h) => new Date(Date.now() + h * 3600000).toISOString()
const IMG = (b, n = 'a.jpg') => `https://test.supabase.co/storage/v1/object/public/${b}/${n}`
const STORY_END = inHours(22)
const PROMO_END = inHours(72)
const story = (over = {}) => ({ id: 's1', title: 'Vaccination week', body: 'Free shots', image_url: IMG('story-images'), bg_color: '#0f766e', created_at: inHours(-2), expires_at: STORY_END, view_count: 40, is_platform: true, ...over })
const promo = (over = {}) => ({ id: 'p1', title: 'Flu jabs 20% off', link_url: 'https://carefind.app/offers', image_url: IMG('promo-images'), created_at: inHours(-30), expires_at: PROMO_END, ...over })

function routes(map) {
  api.callAdminAuth.mockImplementation(async (action, payload) => {
    const v = map[action]
    if (v === undefined) return { data: [] }
    const out = typeof v === 'function' ? v(payload) : v
    if (out instanceof Error) throw out
    return out
  })
}
const httpError = (status, message, code) => Object.assign(new Error(message), { status, code })
const calls = (action) => api.callAdminAuth.mock.calls.filter(([a]) => a === action).map(([, p]) => p)
const renderWith = (Section, permissions) => render(
  <AdminProvider admin={ADMIN} permissions={permissions} onSignOut={() => {}}>
    <Section />
  </AdminProvider>,
)
const drawer = async (name) => within(await screen.findByRole('dialog', { name }))
const topDialog = async (name) => { const all = await screen.findAllByRole('dialog'); const d = all.find((x) => within(x).queryByText(name)) || all[all.length - 1]; return within(d) }
const png = () => new File(['x'], 'banner.png', { type: 'image/png' })

beforeEach(() => vi.clearAllMocks())

describe('Stories', () => {
  it('shows each story with its status, views and end, and filters', async () => {
    routes({ list_stories: { data: [story(), story({ id: 's2', title: 'Old', expires_at: inHours(-3) })] } })
    renderWith(StoriesSection, { stories: true })
    expect(await screen.findByText('Vaccination week')).toBeInTheDocument()
    expect(screen.getAllByText('Showing now').length).toBe(2) // the filter and the live story's status
    expect(screen.getAllByText('Expired').length).toBe(2)
    fireEvent.click(screen.getByRole('button', { name: 'Showing now' }))
    expect(screen.queryByText('Old')).not.toBeInTheDocument()
  })

  it('edits the title and sends only the change with the values it showed', async () => {
    routes({ list_stories: { data: [story()] }, update_story: { success: true, data: story({ title: 'Last days' }), audited: true } })
    renderWith(StoriesSection, { stories: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Edit story Vaccination week' }))
    const d = await drawer('Edit story')
    expect(d.getByRole('group', { name: 'Story preview' })).toHaveTextContent('Vaccination week')
    fireEvent.change(d.getByLabelText('Title'), { target: { value: 'Last days' } })
    expect(d.getByRole('group', { name: 'Story preview' })).toHaveTextContent('Last days')
    fireEvent.click(d.getByRole('button', { name: 'Save story' }))
    await waitFor(() => expect(calls('update_story')).toHaveLength(1))
    const [p] = calls('update_story')
    expect(p).toEqual({ id: 's1', changes: { title: 'Last days' }, expected: { title: 'Vaccination week', body: 'Free shots', image_url: IMG('story-images'), bg_color: '#0f766e', expires_at: story().expires_at } })
    expect(await screen.findByText('Story saved.')).toBeInTheDocument()
  })

  it('replaces the image: uploads first, then saves the new address', async () => {
    api.uploadMedia.mockResolvedValue(IMG('story-images', 'new.png'))
    routes({ list_stories: { data: [story()] }, update_story: { success: true, data: story(), audited: true } })
    renderWith(StoriesSection, { stories: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Edit story Vaccination week' }))
    const d = await drawer('Edit story')
    fireEvent.change(d.getByLabelText(/Replace image/), { target: { files: [png()] } })
    expect(d.getByText('The current image will be replaced.')).toBeInTheDocument()
    fireEvent.click(d.getByRole('button', { name: 'Save story' }))
    await waitFor(() => expect(calls('update_story')).toHaveLength(1))
    expect(api.uploadMedia).toHaveBeenCalledWith('story-images', expect.any(File), 'image', 'story')
    expect(calls('update_story')[0].changes).toEqual({ imageUrl: IMG('story-images', 'new.png') })
  })

  it('saves nothing when the upload fails, and says why', async () => {
    api.uploadMedia.mockRejectedValue(new Error('The file could not be uploaded, so nothing was saved. Check your connection and try again.'))
    routes({ list_stories: { data: [story()] } })
    renderWith(StoriesSection, { stories: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Edit story Vaccination week' }))
    const d = await drawer('Edit story')
    fireEvent.change(d.getByLabelText(/Replace image/), { target: { files: [png()] } })
    fireEvent.click(d.getByRole('button', { name: 'Save story' }))
    expect(await d.findByText(/could not be uploaded, so nothing was saved/)).toBeInTheDocument()
    expect(calls('update_story')).toEqual([])
  })

  it('removes the image, and keeps it again on request', async () => {
    routes({ list_stories: { data: [story()] }, update_story: { success: true, data: story(), audited: true } })
    renderWith(StoriesSection, { stories: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Edit story Vaccination week' }))
    const d = await drawer('Edit story')
    fireEvent.click(d.getByRole('button', { name: 'Remove image' }))
    expect(d.getByText('The current image will be removed.')).toBeInTheDocument()
    fireEvent.click(d.getByRole('button', { name: 'Keep image' }))
    expect(d.getByText('The current image is kept.')).toBeInTheDocument()
    fireEvent.click(d.getByRole('button', { name: 'Remove image' }))
    fireEvent.click(d.getByRole('button', { name: 'Save story' }))
    await waitFor(() => expect(calls('update_story')[0].changes).toEqual({ imageUrl: null }))
  })

  it('asks before ending a story now', async () => {
    routes({ list_stories: { data: [story()] }, update_story: { success: true, data: story(), audited: true } })
    renderWith(StoriesSection, { stories: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Edit story Vaccination week' }))
    const d = await drawer('Edit story')
    fireEvent.change(d.getByLabelText('Ends'), { target: { value: 'now' } })
    fireEvent.click(d.getByRole('button', { name: 'Save story' }))
    const c = await topDialog('End this story now?')
    fireEvent.click(c.getByRole('button', { name: 'End story' }))
    await waitFor(() => expect(calls('update_story')).toHaveLength(1))
    expect(Math.abs(Date.parse(calls('update_story')[0].changes.expiresAt) - Date.now())).toBeLessThan(60000)
  })

  it('reports a conflict and loads the latest version on request', async () => {
    let n = 0
    routes({
      list_stories: () => ({ data: [story(n++ ? { title: 'Changed by a colleague' } : {})] }),
      update_story: httpError(409, 'Someone changed this story after you opened it.', 'stale'),
    })
    renderWith(StoriesSection, { stories: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Edit story Vaccination week' }))
    const d = await drawer('Edit story')
    fireEvent.change(d.getByLabelText('Text'), { target: { value: 'Mine' } })
    fireEvent.click(d.getByRole('button', { name: 'Save story' }))
    expect(await d.findByText('Someone changed this story after you opened it.')).toBeInTheDocument()
    expect(screen.queryByText('Story saved.')).not.toBeInTheDocument()
    fireEvent.click(d.getByRole('button', { name: 'Load the latest version' }))
    await waitFor(() => expect(d.getByLabelText('Title')).toHaveValue('Changed by a colleague'))
  })

  it('a new story needs a title, text or image; publishing creates it', async () => {
    routes({ list_stories: { data: [] }, create_story: { success: true, id: 's9', audited: true } })
    renderWith(StoriesSection, { stories: true })
    fireEvent.click(await screen.findByRole('button', { name: 'New story' }))
    const d = await drawer('New story')
    expect(d.getByRole('button', { name: 'Publish story' })).toBeDisabled()
    fireEvent.change(d.getByLabelText('Title'), { target: { value: 'Clinic hours' } })
    fireEvent.click(d.getByRole('button', { name: 'Publish story' }))
    await waitFor(() => expect(calls('create_story')).toHaveLength(1))
    expect(calls('create_story')[0]).toMatchObject({ title: 'Clinic hours', body: null, bgColor: '#0f766e' })
    expect(api.uploadMedia).not.toHaveBeenCalled()
  })

  it('asks before discarding typed changes', async () => {
    routes({ list_stories: { data: [story()] } })
    renderWith(StoriesSection, { stories: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Edit story Vaccination week' }))
    const d = await drawer('Edit story')
    fireEvent.change(d.getByLabelText('Title'), { target: { value: 'Changed' } })
    fireEvent.click(d.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('Discard your changes?')).toBeInTheDocument()
  })

  it('hides editing from a role without Stories actions', async () => {
    routes({ list_stories: { data: [story()] } })
    renderWith(StoriesSection, { posts: true })
    await screen.findByText(/could not be loaded|Vaccination week/).catch(() => null)
    expect(screen.queryByRole('button', { name: /Edit story/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New story' })).not.toBeInTheDocument()
  })
})

describe('Promotions', () => {
  it('shows running and ended promotions; without scheduling there is no Scheduled filter', async () => {
    routes({ list_promotions: { data: [promo(), promo({ id: 'p2', title: 'Old sale', expires_at: inHours(-5) })], scheduling: false } })
    renderWith(PromotionsSection, { promotions: true })
    expect((await screen.findAllByText('Flu jabs 20% off')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Running').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Scheduled' })).not.toBeInTheDocument()
  })

  it('refuses an unsafe link before sending anything', async () => {
    routes({ list_promotions: { data: [promo()], scheduling: false } })
    renderWith(PromotionsSection, { promotions: true })
    fireEvent.click((await screen.findAllByRole('button', { name: 'Edit Flu jabs 20% off' }))[0])
    const d = await drawer('Edit promotion')
    fireEvent.change(d.getByLabelText(/Link/), { target: { value: 'javascript:alert(1)' } })
    expect(d.getAllByText('Enter a full web address starting with https://').length).toBeGreaterThan(0)
    fireEvent.click(d.getByRole('button', { name: 'Save promotion' }))
    expect(calls('update_promotion')).toEqual([])
    expect(d.getByText('Scheduling a start is not available yet')).toBeInTheDocument()
  })

  it('saves a new link with the values it showed', async () => {
    routes({ list_promotions: { data: [promo()], scheduling: false }, update_promotion: { success: true, data: promo(), audited: true } })
    renderWith(PromotionsSection, { promotions: true })
    fireEvent.click((await screen.findAllByRole('button', { name: 'Edit Flu jabs 20% off' }))[0])
    const d = await drawer('Edit promotion')
    fireEvent.change(d.getByLabelText(/Link/), { target: { value: 'https://carefind.app/flu' } })
    fireEvent.click(d.getByRole('button', { name: 'Save promotion' }))
    await waitFor(() => expect(calls('update_promotion')).toHaveLength(1))
    expect(calls('update_promotion')[0]).toEqual({ id: 'p1', changes: { linkUrl: 'https://carefind.app/flu' }, expected: { title: 'Flu jabs 20% off', link_url: 'https://carefind.app/offers', image_url: IMG('promo-images'), expires_at: promo().expires_at } })
  })

  it('with scheduling, a start can be set and the preview says Scheduled', async () => {
    routes({ list_promotions: { data: [promo({ starts_at: null })], scheduling: true }, update_promotion: { success: true, data: promo(), audited: true } })
    renderWith(PromotionsSection, { promotions: true })
    expect(await screen.findByRole('button', { name: 'Scheduled' })).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit Flu jabs 20% off' })[0])
    const d = await drawer('Edit promotion')
    const pad = (n) => String(n).padStart(2, '0')
    const t = new Date(Date.now() + 24 * 3600000)
    fireEvent.change(d.getByLabelText(/Starts/), { target: { value: `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}` } })
    expect(d.getByText('Scheduled')).toBeInTheDocument()
    fireEvent.click(d.getByRole('button', { name: 'Save promotion' }))
    await waitFor(() => expect(calls('update_promotion')).toHaveLength(1))
    expect(calls('update_promotion')[0].changes).toHaveProperty('startsAt')
    expect(calls('update_promotion')[0].expected).toHaveProperty('starts_at', null)
  })

  it('creates a promotion with a banner uploaded first', async () => {
    api.uploadMedia.mockResolvedValue(IMG('promo-images', 'b.png'))
    routes({ list_promotions: { data: [], scheduling: false }, create_promotion: { success: true, id: 'p9', audited: true } })
    renderWith(PromotionsSection, { promotions: true })
    fireEvent.click(await screen.findByRole('button', { name: 'New promotion' }))
    const d = await drawer('New promotion')
    fireEvent.change(d.getByLabelText(/^Title/), { target: { value: 'Spring sale' } })
    fireEvent.change(d.getByLabelText(/Banner image/), { target: { files: [png()] } })
    fireEvent.click(d.getByRole('button', { name: 'Create promotion' }))
    await waitFor(() => expect(calls('create_promotion')).toHaveLength(1))
    expect(calls('create_promotion')[0]).toMatchObject({ title: 'Spring sale', imageUrl: IMG('promo-images', 'b.png'), linkUrl: null })
    expect(calls('create_promotion')[0].expiresAt).toEqual(expect.any(String))
  })

  it('shows the server message when a save is refused', async () => {
    routes({ list_promotions: { data: [promo()], scheduling: false }, update_promotion: httpError(400, 'A promotion runs for at most 90 days.') })
    renderWith(PromotionsSection, { promotions: true })
    fireEvent.click((await screen.findAllByRole('button', { name: 'Edit Flu jabs 20% off' }))[0])
    const d = await drawer('Edit promotion')
    fireEvent.change(d.getByLabelText(/^Title/), { target: { value: 'Flu jabs 25% off' } })
    fireEvent.click(d.getByRole('button', { name: 'Save promotion' }))
    expect(await d.findByText('A promotion runs for at most 90 days.')).toBeInTheDocument()
    expect(screen.queryByText('Promotion saved.')).not.toBeInTheDocument()
  })
})
