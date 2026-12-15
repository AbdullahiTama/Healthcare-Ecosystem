// The "Request this product" form: validation that names the field and moves focus to it, a signed-in shopper's details
// filled in, success with a reference, a failure that keeps everything typed, a photo that never blocks sending, and the
// honeypot passed through. The service is faked; productRequestService.test.js covers the request itself.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const svc = vi.hoisted(() => ({ submitProductRequest: vi.fn(), preparePhoto: vi.fn() }))
vi.mock('./productRequestService.js', () => svc)

import ProductRequestForm from './ProductRequestForm.jsx'

const fill = (dialog, label, value) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } })
const send = (dialog) => fireEvent.click(within(dialog).getByRole('button', { name: 'Send request' }))

function setup(props = {}) {
  const onClose = vi.fn()
  render(<ProductRequestForm show onClose={onClose} searchQuery="Zinnat 500mg" {...props} />)
  return { dialog: screen.getByRole('dialog', { name: 'Request this product' }), onClose }
}

beforeEach(() => {
  vi.clearAllMocks()
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:preview')
  globalThis.URL.revokeObjectURL = vi.fn()
  svc.submitProductRequest.mockResolvedValue({ ok: true, reference: 'PR-3F2A9C1E', photoSaved: false })
})

describe('ProductRequestForm', () => {
  it('starts with the search as the product name and a signed-in shopper\'s name and email', () => {
    const { dialog } = setup({ user: { email: 'bisi@example.com', user_metadata: { full_name: 'Bisi Ade' } } })
    expect(within(dialog).getByLabelText(/Product name/)).toHaveValue('Zinnat 500mg')
    expect(within(dialog).getByLabelText(/Your name/)).toHaveValue('Bisi Ade')
    expect(within(dialog).getByLabelText(/^Email/)).toHaveValue('bisi@example.com')
  })

  it('names what is missing, links the message to the field and moves focus there', async () => {
    const { dialog } = setup()
    send(dialog)
    const name = within(dialog).getByLabelText(/Your name/)
    expect(await within(dialog).findByText('Enter your name.')).toBeInTheDocument()
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name.getAttribute('aria-describedby')).toContain(`${name.id}-error`)
    expect(document.activeElement).toBe(name)
    expect(within(dialog).getByText('Give a phone number or an email address so the team can reach you.')).toBeInTheDocument()
    expect(svc.submitProductRequest).not.toHaveBeenCalled()
  })

  it('sends tidy values and shows the reference', async () => {
    const { dialog } = setup()
    fill(dialog, /Your name/, ' Bisi Ade ')
    fill(dialog, /Phone number/, '0803 123 4567')
    fill(dialog, /Details/, 'Pack of 10')
    send(dialog)
    expect(await screen.findByText('PR-3F2A9C1E')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('The CareFind team has your request.')
    expect(svc.submitProductRequest).toHaveBeenCalledWith(
      expect.objectContaining({ productName: 'Zinnat 500mg', requesterName: 'Bisi Ade', phone: '08031234567', details: 'Pack of 10', searchQuery: 'Zinnat 500mg', email: null }),
      { photo: null, website: '' },
    )
  })

  it('keeps everything typed when sending fails, with the server message and field errors', async () => {
    svc.submitProductRequest.mockResolvedValueOnce({ ok: false, error: 'You have sent several requests in the last hour. Please try again later.' })
    const { dialog } = setup()
    fill(dialog, /Your name/, 'Bisi Ade')
    fill(dialog, /^Email/, 'bisi@example.com')
    send(dialog)
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('several requests in the last hour')
    expect(within(dialog).getByLabelText(/Your name/)).toHaveValue('Bisi Ade')
    expect(within(dialog).getByRole('button', { name: 'Send request' })).toBeEnabled()
  })

  it('attaches a prepared photo, and can remove it', async () => {
    const blob = new Blob(['x'], { type: 'image/jpeg' })
    svc.preparePhoto.mockResolvedValue({ blob })
    svc.submitProductRequest.mockResolvedValueOnce({ ok: true, reference: 'PR-1', photoSaved: true })
    const { dialog } = setup()
    const input = dialog.querySelector('input[type="file"]')
    fireEvent.change(input, { target: { files: [new File(['x'], 'pack.jpg', { type: 'image/jpeg' })] } })
    expect(await within(dialog).findByAltText('The photo you chose')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove photo' }))
    expect(within(dialog).queryByAltText('The photo you chose')).toBeNull()
    fireEvent.change(input, { target: { files: [new File(['x'], 'pack.jpg', { type: 'image/jpeg' })] } })
    await within(dialog).findByAltText('The photo you chose')
    fill(dialog, /Your name/, 'Bisi Ade')
    fill(dialog, /Phone number/, '08031234567')
    send(dialog)
    await screen.findByText('PR-1')
    expect(svc.submitProductRequest.mock.calls[0][1].photo).toBe(blob)
    expect(screen.queryByText(/photo could not be saved/)).toBeNull()
  })

  it('never lets the photo block sending', async () => {
    svc.preparePhoto.mockResolvedValue({ error: 'Choose a JPEG, PNG or WebP photo.' })
    const { dialog } = setup()
    fireEvent.change(dialog.querySelector('input[type="file"]'), { target: { files: [new File(['x'], 'scan.pdf', { type: 'application/pdf' })] } })
    expect(await within(dialog).findByText(/Choose a JPEG, PNG or WebP photo\. You can also send the request without a photo\./)).toBeInTheDocument()
    fill(dialog, /Your name/, 'Bisi Ade')
    fill(dialog, /Phone number/, '08031234567')
    send(dialog)
    await screen.findByText('PR-3F2A9C1E')
    expect(svc.submitProductRequest.mock.calls[0][1].photo).toBeNull()
  })

  it('sends again without the photo when the server refuses only the photo', async () => {
    svc.preparePhoto.mockResolvedValue({ blob: new Blob(['x'], { type: 'image/jpeg' }) })
    svc.submitProductRequest
      .mockResolvedValueOnce({ ok: false, error: 'Some details need attention.', fields: { photo: 'The photo must be a JPEG, PNG or WebP image.' } })
      .mockResolvedValueOnce({ ok: true, reference: 'PR-2', photoSaved: false })
    const { dialog } = setup()
    fireEvent.change(dialog.querySelector('input[type="file"]'), { target: { files: [new File(['x'], 'pack.jpg', { type: 'image/jpeg' })] } })
    await within(dialog).findByAltText('The photo you chose')
    fill(dialog, /Your name/, 'Bisi Ade')
    fill(dialog, /Phone number/, '08031234567')
    send(dialog)
    expect(await screen.findByText('PR-2')).toBeInTheDocument()
    expect(svc.submitProductRequest).toHaveBeenCalledTimes(2)
    expect(svc.submitProductRequest.mock.calls[1][1].photo).toBeNull()
    expect(screen.getByText(/photo could not be saved, but your request was sent without it/)).toBeInTheDocument()
  })

  it('passes the hidden honeypot field to the server', async () => {
    const { dialog } = setup()
    fireEvent.change(dialog.querySelector('input[name="website"]'), { target: { value: 'http://spam.test' } })
    fill(dialog, /Your name/, 'Bot')
    fill(dialog, /Phone number/, '08031234567')
    send(dialog)
    await waitFor(() => expect(svc.submitProductRequest).toHaveBeenCalled())
    expect(svc.submitProductRequest.mock.calls[0][1].website).toBe('http://spam.test')
  })
})
