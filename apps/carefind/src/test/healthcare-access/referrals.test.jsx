// Referral navigation (prompt 8.3; carefind_20270414): a patient's private referral list, finding a provider for the
// service, and the profile link to other providers where a service is not available. The database rules (owner only,
// one receiver, no future date) are covered in referralsAndHealthContent.db.test.js.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: true }) }))
vi.mock('../../hooks/useHeaderIdentity', () => ({ useHeaderIdentity: () => ({ myUsername: '', myAvatar: null, unreadNotifs: 0 }) }))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div>{children}</div> }))

import Referrals from '../../modules/healthcare-discovery/Referrals.jsx'
import {
  createReferralsRepository, referralFields, findProviderPath, referralServiceName,
} from '../../modules/healthcare-discovery/repositories/referralsRepository.js'
import { alternativesPath } from '../../lib/careLabels.js'

function client(results) {
  const calls = []
  return {
    calls,
    from: (table) => {
      const call = { table, ops: [] }
      calls.push(call)
      const b = new Proxy({}, {
        get: (_t, op) => {
          if (op === 'then') return (res) => Promise.resolve(results[`${table}:${call.ops[0]?.[0]}`] ?? { data: [], error: null }).then(res)
          return (...args) => { call.ops.push([op, ...args]); return b }
        },
      })
      return b
    },
  }
}

describe('referral rules', () => {
  it('finds providers for the catalogue service, else for what the patient wrote', () => {
    expect(findProviderPath({ service: { slug: 'ultrasound-scan' } })).toBe('/care?service=ultrasound-scan')
    expect(findProviderPath({ service_text: 'Eye test & glasses' })).toBe('/care?q=Eye%20test%20%26%20glasses')
    expect(findProviderPath({})).toBe('/care')
    expect(referralServiceName({ service_text: 'Physio' })).toBe('Physio')
    expect(referralServiceName({})).toBe('Service not named')
  })

  it('writes only the form\'s fields, and never a user id (the database sets the owner)', () => {
    const row = referralFields({ serviceText: ' Physio ', referredByName: 'Dr Bello', referredOn: '2026-12-01', privateNote: 'x', userId: 'someone-else', user_id: 'x' })
    expect(row).toEqual({ service_id: null, service_text: 'Physio', referred_by_business_id: null, referred_by_name: 'Dr Bello', referred_on: '2026-12-01', private_note: 'x' })
  })

  it('keeps a linked listing and a typed name apart, so a receiver is one or the other', () => {
    expect(referralFields({ receivingBusinessId: 'b1', receivingName: 'Typed' })).toEqual({ receiving_business_id: 'b1', receiving_registry_id: null, receiving_name: null })
    expect(referralFields({ receivingBusinessId: null, receivingName: 'Typed' })).toEqual({ receiving_business_id: null, receiving_registry_id: null, receiving_name: 'Typed' })
    expect(referralFields({ serviceId: 's1', serviceText: 'ignored' })).toEqual({ service_id: 's1', service_text: null })
  })

  it('ignores a status that does not exist', () => {
    expect(referralFields({ status: 'cured' })).toEqual({})
  })

  it('suggests other providers only where this one cannot deliver the service', () => {
    expect(alternativesPath({ availability_status: 'not_offered', service_slug: 'x-ray' })).toBe('/care?service=x-ray')
    expect(alternativesPath({ availability_status: 'temporarily_unavailable', name: 'Dental check' })).toBe('/care?q=Dental%20check')
    for (const status of ['provider_confirmed', 'awaiting_confirmation', 'confirmation_expired', 'patient_reported', undefined]) {
      expect(alternativesPath({ availability_status: status, service_slug: 'x-ray' })).toBeNull()
    }
  })
})

describe('referralsRepository', () => {
  it('lists the patient\'s referrals with service and listing names, and keeps rows whose listing is gone', async () => {
    const c = client({
      'care_referrals:select': { data: [{ id: 'r1', service_id: 's1', receiving_business_id: 'gone', referred_by_business_id: 'b1', status: 'finding_provider' }], error: null },
      'healthcare_service_catalogue:select': { data: [{ id: 's1', slug: 'x-ray', name: 'X-ray' }], error: null },
      'carefind_businesses:select': { data: [{ id: 'b1', name: 'Yaba Clinic' }], error: null },
    })
    const out = await createReferralsRepository({ client: c }).list('u1')
    expect(c.calls[0].ops).toContainEqual(['eq', 'user_id', 'u1'])
    expect(out.referrals[0]).toMatchObject({ id: 'r1', service: { slug: 'x-ray' }, referredBy: { name: 'Yaba Clinic' }, receiving: null })
  })

  it('reports "unavailable" before the table exists', async () => {
    const r = createReferralsRepository({ client: client({ 'care_referrals:select': { data: null, error: { code: '42P01' } }, 'care_referrals:insert': { data: null, error: { code: 'PGRST205' } } }) })
    expect(await r.list('u1')).toEqual({ unavailable: true })
    expect(await r.create({ serviceText: 'Physio' })).toEqual({ unavailable: true })
  })

  it('refuses a referral that names no service, and explains the 200 limit', async () => {
    const r = createReferralsRepository({ client: client({ 'care_referrals:insert': { data: null, error: { code: '54000' } } }) })
    await expect(r.create({ serviceText: ' ' })).rejects.toThrow('Say what you were referred for.')
    await expect(r.create({ serviceText: 'Physio' })).rejects.toThrow(/limit of 200/)
  })

  it('searches listings by name only once two characters are typed, and strips filter syntax', async () => {
    const c = client({ 'carefind_businesses:select': { data: [{ id: 'b1' }], error: null } })
    const r = createReferralsRepository({ client: c })
    expect(await r.searchListings('a')).toEqual([])
    expect(c.calls).toHaveLength(0)
    await r.searchListings('Yaba,(x)%')
    expect(c.calls[0].ops).toContainEqual(['ilike', 'name', '%Yaba  x  %'])
  })
})

describe('My referrals page', () => {
  const repo = (over = {}) => ({
    list: vi.fn(async () => ({ unavailable: false, referrals: [] })),
    catalogue: vi.fn(async () => [{ id: 's1', slug: 'ultrasound-scan', name: 'Ultrasound scan' }]),
    create: vi.fn(async () => ({ unavailable: false, id: 'new' })),
    update: vi.fn(async () => ({ unavailable: false })),
    remove: vi.fn(async () => ({ unavailable: false })),
    searchListings: vi.fn(async () => []),
    ...over,
  })
  const show = (r) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(<QueryClientProvider client={qc}><MemoryRouter><Referrals repository={r} /></MemoryRouter></QueryClientProvider>)
  }
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}))
  afterEach(cleanup)

  it('says the list is private and never sent to a provider', async () => {
    show(repo())
    expect(await screen.findByText(/No referrals yet/)).toBeInTheDocument()
    expect(screen.getByText(/CareFind does not send it to any provider/)).toBeInTheDocument()
  })

  it('shows an error with a retry, and a "not switched on" note before the migration', async () => {
    show(repo({ list: vi.fn(async () => { throw new Error('x') }) }))
    expect(await screen.findByText('Your referrals could not be loaded.')).toBeInTheDocument()
    cleanup()
    show(repo({ list: vi.fn(async () => ({ unavailable: true })) }))
    expect(await screen.findByText('Keeping referrals is not switched on yet.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add a referral' })).toBeNull()
  })

  it('adds a referral for a catalogue service', async () => {
    const r = repo()
    show(r)
    fireEvent.click(await screen.findByRole('button', { name: 'Add a referral' }))
    fireEvent.change(await screen.findByLabelText('Referred for'), { target: { value: 's1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save referral' }))
    await waitFor(() => expect(r.create).toHaveBeenCalledWith(expect.objectContaining({ serviceId: 's1' })))
    expect(await screen.findByText('Referral saved.')).toBeInTheDocument()
  })

  it('asks what the referral is for before saving', async () => {
    const r = repo()
    show(r)
    fireEvent.click(await screen.findByRole('button', { name: 'Add a referral' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save referral' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Say what you were referred for.')
    expect(r.create).not.toHaveBeenCalled()
  })

  it('links an open referral to a provider search, and records where the patient is going', async () => {
    const r = repo({
      list: vi.fn(async () => ({ unavailable: false, referrals: [
        { id: 'r1', status: 'finding_provider', referred_on: '2026-12-01', service: { slug: 'ultrasound-scan', name: 'Ultrasound scan' }, referred_by_name: 'Dr Bello' },
        { id: 'r2', status: 'attended', referred_on: '2026-11-01', service_text: 'Physio' },
      ] })),
      searchListings: vi.fn(async () => [{ id: 'b9', name: 'Lekki Imaging', city: 'Lagos' }]),
    })
    show(r)
    const card = await screen.findByRole('article', { name: 'Referral for Ultrasound scan' })
    expect(within(card).getByRole('link', { name: /Find a provider for Ultrasound scan/ })).toHaveAttribute('href', '/care?service=ultrasound-scan')
    // A finished referral is listed apart and offers no search.
    const finished = screen.getByRole('region', { name: 'Finished' })
    expect(within(finished).queryByRole('link', { name: /Find a provider/ })).toBeNull()

    fireEvent.click(within(card).getByRole('button', { name: 'Update' }))
    fireEvent.change(within(card).getByLabelText('Status'), { target: { value: 'provider_chosen' } })
    fireEvent.change(within(card).getByLabelText(/Where you are going/), { target: { value: 'Lekki' } })
    fireEvent.click(await within(card).findByRole('button', { name: /Lekki Imaging/ }, { timeout: 2000 }))
    fireEvent.click(within(card).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(r.update).toHaveBeenCalledWith('r1', expect.objectContaining({
      status: 'provider_chosen', receivingBusinessId: 'b9', receivingName: 'Lekki Imaging',
    })))
  })
})
