// A listing's map point: never taken without the seller's action, and only on a personal listing (a business product
// is where its business is). CareFind-Geospatial-Services.md §3.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const repo = vi.hoisted(() => ({ insertProduct: vi.fn(async () => ({})), getProfileLocation: vi.fn(async () => ({ location: 'Yaba' })) }))
const geoState = vi.hoisted(() => ({ value: null }))
vi.mock('./repositories/profileRepository', () => ({ profileRepository: repo }))
vi.mock('../../config/supabaseClient', () => ({ supabase: {} }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))
vi.mock('../../hooks/useGeolocation', () => ({ useGeolocation: () => geoState.value }))
import ProductUpload from './ProductUpload.jsx'

const HERE = { status: 'manual', source: 'manual', label: 'Yaba, Lagos', coords: { lat: 6.5095, lng: 3.3711 }, request: vi.fn(), setManual: vi.fn(() => true) }

async function addProduct() {
  fireEvent.change(screen.getByPlaceholderText('Product name (brand)'), { target: { value: 'Paracetamol' } })
  fireEvent.click(screen.getByLabelText(/Show price on listing/i, { selector: 'input,button' }) || screen.getByText('Show price on listing'))
  fireEvent.click(screen.getByRole('button', { name: /Add product/i }))
  await waitFor(() => expect(repo.insertProduct).toHaveBeenCalled())
  return repo.insertProduct.mock.calls[0][0]
}

beforeEach(() => { repo.insertProduct.mockClear(); geoState.value = { ...HERE } })

describe('ProductUpload map point', () => {
  it('a personal listing saves the place the seller chose, and says which', async () => {
    render(<ProductUpload businesses={[]} onClose={vi.fn()} />)
    expect(await screen.findByText(/Map point: Yaba, Lagos/)).toBeInTheDocument()
    const row = await addProduct()
    expect(row).toMatchObject({ owner_id: 'u1', latitude: 6.5095, longitude: 3.3711 })
  })

  it('a business product never carries the uploader’s position', async () => {
    render(<ProductUpload businesses={[{ id: 'b1', name: 'Pharmacy' }]} onClose={vi.fn()} />)
    expect(screen.queryByText(/Map point/)).toBeNull()
    const row = await addProduct()
    expect(row).toMatchObject({ business_id: 'b1', latitude: null, longitude: null })
  })

  it('without a chosen point nothing is asked or saved; the seller can choose', async () => {
    geoState.value = { status: 'idle', coords: null, request: vi.fn(), setManual: vi.fn() }
    render(<ProductUpload businesses={[]} onClose={vi.fn()} />)
    expect(geoState.value.request).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }))
    expect(geoState.value.request).toHaveBeenCalledTimes(1)
    const row = await addProduct()
    expect(row).toMatchObject({ latitude: null, longitude: null })
  })
})
