// CODE_AUDIT A119: the booking form reads a service's open times through carefind_service_open_times, not the
// staff-only service_availability table (whose `start_time` column does not exist live either).
import { describe, it, expect, vi } from 'vitest'

vi.mock('../../../config/supabaseClient', () => ({ supabase: {} }))
import { createBusinessProfileRepository } from '../repositories/businessProfileRepository'

describe('businessProfileRepository.getServiceAvailability', () => {
  it('returns the open times as available slot rows', async () => {
    const client = { rpc: vi.fn(async () => ({ data: ['09:00', '14:30'], error: null })), from: vi.fn() }
    const rows = await createBusinessProfileRepository({ client }).getServiceAvailability('biz-1', 'svc-1', '2027-01-10')
    expect(client.rpc).toHaveBeenCalledWith('carefind_service_open_times', { p_business_id: 'biz-1', p_service_id: 'svc-1', p_date: '2027-01-10' })
    expect(client.from).not.toHaveBeenCalled()
    expect(rows).toEqual([{ time: '09:00', status: 'available', is_booked: false }, { time: '14:30', status: 'available', is_booked: false }])
  })

  it('no open times is an empty list', async () => {
    const client = { rpc: vi.fn(async () => ({ data: null, error: null })) }
    expect(await createBusinessProfileRepository({ client }).getServiceAvailability('b', 's', 'd')).toEqual([])
  })

  it('an error is thrown for the form to fall back to the daily slots', async () => {
    const client = { rpc: vi.fn(async () => ({ data: null, error: { message: 'function does not exist' } })) }
    await expect(createBusinessProfileRepository({ client }).getServiceAvailability('b', 's', 'd')).rejects.toMatchObject({ message: 'function does not exist' })
  })
})
