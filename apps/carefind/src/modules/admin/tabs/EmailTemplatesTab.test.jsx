// Email Templates against a faked /api/email-templates: failed loads are errors (not "no templates"), editing loads
// the full template and saves against its version, a stale save offers the latest version, previews are sandboxed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

vi.mock('../adminApi', async () => ({ ...(await vi.importActual('../adminApi')), getAdminAuthorizationHeader: async () => ({ Authorization: 'Bearer test' }) }))

import EmailTemplatesTab from './EmailTemplatesTab.jsx'

const ID = 'e0000000-0000-4000-8000-000000000001'
const T0 = '2026-12-01T10:00:00.000Z'
const SUMMARY = { id: ID, name: 'Order shipped', slug: 'order_shipped', subject: 'On its way', category: 'order', is_active: true, created_at: T0, updated_at: T0 }
const FULL = { ...SUMMARY, html_body: '<p>Hi {{name}}</p>', variables: [{ name: 'name', example: 'Ada' }] }

let handlers
const sent = (action) => fetch.mock.calls.map(([, init]) => JSON.parse(init.body)).filter((b) => b.action === action)
function serve(map) {
  handlers = map
  globalThis.fetch = vi.fn(async (_url, init) => {
    const body = JSON.parse(init.body)
    const h = handlers[body.action]
    const out = typeof h === 'function' ? h(body) : h ?? { status: 200, json: { data: [] } }
    return { ok: out.status < 300, status: out.status, json: async () => out.json }
  })
}
const ok = (json) => ({ status: 200, json })
const toast = vi.fn()
const renderTab = () => render(<EmailTemplatesTab showToast={toast} />)

beforeEach(() => { toast.mockReset(); vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { delete globalThis.fetch })

describe('Email templates', () => {
  it('shows a failed load as an error with Retry, not as "no templates"', async () => {
    let fail = true
    serve({ list: () => (fail ? { status: 500, json: { error: 'The template could not be listed. Try again.' } } : ok({ data: [SUMMARY] })), list_system: ok({ data: [] }) })
    renderTab()
    expect(await screen.findByText(/Custom templates could not be loaded/)).toBeInTheDocument()
    expect(screen.queryByText('No email templates yet')).toBeNull()
    expect(screen.queryByText('Create your first template')).toBeNull()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: /retry/i }))
    expect(await screen.findByText('Order shipped')).toBeInTheDocument()
  })

  it('shows the empty state only when the list really is empty', async () => {
    serve({ list: ok({ data: [] }), list_system: ok({ data: [] }) })
    renderTab()
    expect(await screen.findByText('No email templates yet')).toBeInTheDocument()
  })

  it('loads the full template before editing and saves against its version', async () => {
    serve({ list: ok({ data: [SUMMARY] }), list_system: ok({ data: [] }), get: ok({ data: FULL }), update: (b) => ok({ data: { ...FULL, ...b }, audited: true }) })
    renderTab()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit template Order shipped' }))
    const body = await screen.findByLabelText('HTML body')
    expect(body).toHaveValue('<p>Hi {{name}}</p>')
    expect(screen.getByLabelText('Variables (JSON)').value).toContain('"Ada"')
    fireEvent.change(screen.getByLabelText('Subject Line'), { target: { value: 'Shipped today' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(sent('update')).toHaveLength(1))
    expect(sent('update')[0]).toMatchObject({ id: ID, expectedUpdatedAt: T0, subject: 'Shipped today', html_body: FULL.html_body, variables: FULL.variables })
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Template saved', { type: 'success' }))
  })

  it('offers the latest version when someone else saved first', async () => {
    const newer = { ...FULL, subject: 'Their subject', updated_at: '2026-12-02T09:00:00.000Z' }
    let latest = FULL
    serve({ list: ok({ data: [SUMMARY] }), list_system: ok({ data: [] }), get: () => ok({ data: latest }), update: { status: 409, json: { error: 'This template was changed since you opened it.', code: 'stale', current: newer } } })
    renderTab()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit template Order shipped' }))
    await screen.findByLabelText('HTML body')
    fireEvent.change(screen.getByLabelText('Subject Line'), { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    expect(await screen.findByText('Someone else saved this template')).toBeInTheDocument()
    latest = newer
    fireEvent.click(screen.getByRole('button', { name: 'Load the latest version' }))
    await waitFor(() => expect(screen.getByLabelText('Subject Line')).toHaveValue('Their subject'))
    expect(screen.queryByText('Someone else saved this template')).toBeNull()
  })

  it('says what is wrong before sending an invalid template', async () => {
    serve({ list: ok({ data: [] }), list_system: ok({ data: [] }) })
    renderTab()
    fireEvent.click(await screen.findByRole('button', { name: 'New Template' }))
    fireEvent.change(screen.getByLabelText('Template Name'), { target: { value: 'Welcome' } })
    fireEvent.change(screen.getByLabelText('Subject Line'), { target: { value: 'Hello' } })
    fireEvent.change(screen.getByLabelText('HTML body'), { target: { value: '<p>x</p>' } })
    fireEvent.change(screen.getByLabelText('Variables (JSON)'), { target: { value: '[{"name":"a","onclick":"x"}]' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Template' }))
    expect(await screen.findByText(/unknown field "onclick"/)).toBeInTheDocument()
    expect(sent('create')).toEqual([])
  })

  it('previews the draft in a frame that cannot run script', async () => {
    serve({ list: ok({ data: [] }), list_system: ok({ data: [] }), preview: (b) => ok({ html: `<div>${b.html_body}</div>`, sampleVariables: {} }) })
    renderTab()
    fireEvent.click(await screen.findByRole('button', { name: 'New Template' }))
    fireEvent.change(screen.getByLabelText('HTML body'), { target: { value: '<script>steal()</script><p>Hi</p>' } })
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    const frame = await screen.findByTitle('Email preview')
    expect(frame).toHaveAttribute('sandbox', '')
  })

  it('reports a failed toggle and refreshes the list', async () => {
    serve({ list: ok({ data: [SUMMARY] }), list_system: ok({ data: [] }), update: { status: 409, json: { error: 'changed', code: 'stale' } } })
    renderTab()
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off template Order shipped' }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/changed by someone else/), { type: 'error' }))
    expect(sent('update')[0]).toMatchObject({ id: ID, expectedUpdatedAt: T0, is_active: false })
    await waitFor(() => expect(sent('list').length).toBeGreaterThanOrEqual(2))
  })

  it('shows a failed system-template load on its own', async () => {
    serve({ list: ok({ data: [SUMMARY] }), list_system: { status: 403, json: { error: 'Your admin role does not allow this action.' } } })
    renderTab()
    expect(await screen.findByText(/System templates could not be loaded/)).toBeInTheDocument()
    expect(screen.getByText('Order shipped')).toBeInTheDocument()
  })
})
