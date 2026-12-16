// The admin "Product requests" section through the real admin panel: the menu offers it only with the
// product_requests permission, the list shows what shoppers sent, a request opens with its contact links, the photo is
// fetched through the signed-link action, and saving sends the status and note. Only Supabase and the admin API are faked.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { renderWithQueryClient as render } from '../../../test/renderWithQueryClient.jsx'

const supa = vi.hoisted(() => ({ auth: { getSession: vi.fn(), signOut: vi.fn(async () => ({ error: null })) } }))
const api = vi.hoisted(() => ({ callAdminAuth: vi.fn(), permissions: null, list: null }))
vi.mock('../../../config/supabaseClient', () => ({ supabase: supa }))
vi.mock('../adminApi', async () => ({ ...(await vi.importActual('../adminApi')), callAdminAuth: api.callAdminAuth }))
vi.mock('../../../lib/sentry', () => ({ captureError: vi.fn() }))

import AdminPanel from '../AdminPanel.jsx'

const ID = '3f2a9c1e-0000-4000-8000-000000000001'
const REQUEST = {
  id: ID, product_name: 'Amlodipine 10mg', details: 'Pack of 28', search_query: 'amlodipine', requester_name: 'Bisi Ade',
  phone: '08031234567', email: 'bisi@example.com', location: 'Ikeja', has_photo: true, user_id: null, status: 'new',
  admin_note: null, handled_at: null, handled_by_name: null, created_at: '2026-12-14T09:30:00Z',
}

const open = () => render(<MemoryRouter initialEntries={['/admin-panel?section=product_requests']}><AdminPanel /></MemoryRouter>)

beforeEach(() => {
  vi.clearAllMocks()
  api.permissions = { product_requests: true }
  api.list = async () => ({ data: [REQUEST], count: 1, newCount: 1 })
  supa.auth.getSession.mockResolvedValue({ data: { session: { access_token: 't', user: { id: 'u1' } } }, error: null })
  api.callAdminAuth.mockImplementation(async (action) => {
    if (action === 'verify') return { admin: { id: 'a1', full_name: 'Ada Admin', role: 'moderator' }, permissions: api.permissions }
    if (action === 'get_dashboard_summary') return { metrics: { new_product_requests: { value: 1 } } }
    if (action === 'list_product_requests') return api.list()
    if (action === 'product_request_photo_url') return { url: 'https://signed.test/photo', expiresIn: 300 }
    if (action === 'update_product_request') return { data: { id: ID, status: 'found' }, audited: true }
    return { data: [] }
  })
})

describe('ProductRequestsSection', () => {
  it('lists new requests with the reference and the requester', async () => {
    open()
    expect(await screen.findByRole('heading', { name: 'Product requests' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /Amlodipine 10mg/ })).toHaveTextContent('PR-3F2A9C1E')
    expect(screen.getByText('Bisi Ade')).toBeInTheDocument()
    expect(api.callAdminAuth).toHaveBeenCalledWith('list_product_requests', expect.objectContaining({ status: 'new', page: 1, pageSize: 25 }))
  })

  it('opens a request with its details and contact links, and saves a status and note', async () => {
    open()
    fireEvent.click(await screen.findByRole('button', { name: /Amlodipine 10mg/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Pack of 28')).toBeInTheDocument()
    expect(within(dialog).getByRole('link', { name: /Call/ })).toHaveAttribute('href', 'tel:+2348031234567')
    expect(within(dialog).getByRole('link', { name: /WhatsApp/ }).getAttribute('href')).toMatch(/^https:\/\/wa\.me\/2348031234567\?text=/)
    expect(within(dialog).getByRole('link', { name: /Email/ }).getAttribute('href')).toMatch(/^mailto:bisi@example\.com\?subject=/)

    const save = within(dialog).getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()
    fireEvent.change(within(dialog).getByLabelText('Status'), { target: { value: 'found' } })
    fireEvent.change(within(dialog).getByLabelText('Note for the team'), { target: { value: ' Stocked at Ikeja branch ' } })
    fireEvent.click(save)
    await waitFor(() => expect(api.callAdminAuth).toHaveBeenCalledWith('update_product_request', { id: ID, status: 'found', note: 'Stocked at Ikeja branch' }))
  })

  it('opens the photo through a signed link', async () => {
    const win = { opener: {}, location: { href: '' }, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(win)
    open()
    fireEvent.click(await screen.findByRole('button', { name: /Amlodipine 10mg/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open photo' }))
    await waitFor(() => expect(win.location.href).toBe('https://signed.test/photo'))
    expect(win.opener).toBeNull()
    expect(api.callAdminAuth).toHaveBeenCalledWith('product_request_photo_url', { id: ID })
  })

  it('shows the empty state and the load error', async () => {
    api.list = async () => ({ data: [], count: 0, newCount: 0 })
    const first = open()
    expect(await screen.findByText('No new product requests.')).toBeInTheDocument()
    first.unmount()
    api.list = async () => { const e = new Error('Server unavailable'); e.status = 500; throw e }
    open()
    expect(await screen.findByText(/Product requests could not be loaded/, {}, { timeout: 4000 })).toBeInTheDocument()
  })

  it('is not offered without the product_requests permission', async () => {
    api.permissions = { claims: true }
    render(<MemoryRouter initialEntries={['/admin-panel?section=claims']}><AdminPanel /></MemoryRouter>)
    const nav = await screen.findByRole('navigation', { name: 'Admin sections' })
    expect(within(nav).queryByRole('link', { name: /Product requests/ })).toBeNull()
  })
})
