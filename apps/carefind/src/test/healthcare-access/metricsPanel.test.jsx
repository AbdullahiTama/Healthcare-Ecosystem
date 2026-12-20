// Phase 12: the admin metrics panel keeps connections and taps apart and says when the figures are not available.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const q = vi.hoisted(() => ({ value: {}, calls: [] }))
vi.mock('../../modules/admin/hooks/useAdminQuery.js', () => ({
  useAdminQuery: (action, params) => { q.calls.push([action, params]); return { refetch: vi.fn(), ...q.value } },
  useAdminMutation: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('../../modules/admin/AdminContext.jsx', () => ({ useAdmin: () => ({ canDo: () => true }) }))

import { MetricsPanel } from '../../modules/admin/sections/HealthcareDataSection.jsx'

const METRICS = {
  connections: { successful_connections: 4, bookings_requested: 9, bookings_cancelled: 1, call_taps: 30, whatsapp_taps: 12 },
  data_quality: { listings: 50, listings_with_confirmed_location: 20, services_listed: 80, services_in_catalogue: 60,
    services_confirmed_current: 25, services_confirmation_expired: 5, services_with_price: 40, verification_records_current: 7,
    registry_records_active: 0, registry_records_linked: 0 },
}

describe('MetricsPanel', () => {
  it('shows connections apart from taps, with the definition', () => {
    q.value = { data: { days: 30, metrics: METRICS } }
    render(<MetricsPanel />)
    expect(screen.getByText('Successful connections')).toBeInTheDocument()
    expect(screen.getByText(/A successful connection is a CareFind booking that the provider marked arrived/)).toBeInTheDocument()
    expect(screen.getByText('Confirmation expired')).toBeInTheDocument()
  })
  it('asks for another period', () => {
    q.value = { data: { days: 30, metrics: METRICS } }; q.calls = []
    render(<MetricsPanel />)
    fireEvent.click(screen.getByRole('button', { name: '90 days' }))
    expect(q.calls.at(-1)).toEqual(['get_healthcare_access_metrics', { days: 90 }])
  })
  it('says when the figures are not available yet', () => {
    q.value = { data: { days: 30, metrics: null, unavailable: true } }
    render(<MetricsPanel />)
    expect(screen.getByText(/need the healthcare access migration/)).toBeInTheDocument()
    expect(screen.queryByText('Successful connections')).toBeNull()
  })
})
