// A149: the patient's Appointments screen.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('../../config/supabaseClient', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) } },
}))
vi.mock('../../providers/AuthContext', () => {
  const value = { user: { id: 'me' } }
  return { useAuth: () => value }
})
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile: true }) }))
vi.mock('../../hooks/useHeaderIdentity', () => ({ useHeaderIdentity: () => ({}) }))
vi.mock('../../components/BottomNav.jsx', () => ({ default: () => null }))
vi.mock('../../components/layout/AppShell.jsx', () => ({ default: ({ children }) => children }))

import MyAppointments from './MyAppointments.jsx'
import { LanguageProvider } from '../../i18n/LanguageContext.jsx'

const day = (n) => new Date(Date.now() + n * 86400e3).toLocaleDateString('en-CA')
const BIZ = { id: '11111111-2222-4333-8444-555555555555', name: 'Kano Clinic', city: 'Kano', state: 'Kano', phone: '0803 000 0000' }
const appt = (over) => ({ id: 'a1', business_id: BIZ.id, business: BIZ, service: 'Consultation', date: day(3), time: '10:00', status: 'pending', fee_amount: null, ...over })

let fetchMock
function reply(status, body) { return Promise.resolve({ ok: status < 400, status, json: async () => body }) }

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><MyAppointments /></MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe('MyAppointments', () => {
  it('reads with the session token and splits upcoming from past', async () => {
    fetchMock.mockImplementation(() => reply(200, { appointments: [
      appt(),
      appt({ id: 'a2', service: 'Physiotherapy', date: day(-5), status: 'completed' }),
    ] }))
    renderPage()
    expect(screen.getByRole('heading', { level: 1, name: 'Appointments' })).toBeTruthy()
    const upcoming = await screen.findByRole('region', { name: /Upcoming/ })
    expect(within(upcoming).getByText('Consultation')).toBeTruthy()
    expect(within(upcoming).getByText('Awaiting confirmation')).toBeTruthy()
    expect(within(upcoming).getByRole('link', { name: 'Kano Clinic' }).getAttribute('href')).toMatch(/^\/business\//)
    const past = screen.getByRole('region', { name: /Past/ })
    expect(within(past).getByText('Physiotherapy')).toBeTruthy()
    expect(within(past).getByRole('link', { name: 'Book again' })).toBeTruthy()
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/my-appointments')
    expect(init.headers.Authorization).toBe('Bearer tok')
  })

  it('shows an empty state with a way forward', async () => {
    fetchMock.mockImplementation(() => reply(200, { appointments: [] }))
    renderPage()
    expect(await screen.findByText('No appointments yet')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Find a facility that takes bookings' })).toBeTruthy()
  })

  it('a failed read is an error with Try again, never "no appointments"', async () => {
    fetchMock.mockImplementationOnce(() => reply(500, { error: 'Could not load your appointments' }))
    renderPage()
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByText('No appointments yet')).toBeNull()
    fetchMock.mockImplementation(() => reply(200, { appointments: [appt()] }))
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button'))
    expect(await screen.findByText('Consultation')).toBeTruthy()
  })

  it('cancels after a confirmation that states the consequence, then reloads', async () => {
    let list = [appt({ fee_amount: 250000, payment_status: 'paid', payment_channel: 'carecoins' })]
    fetchMock.mockImplementation((url) => {
      if (url === '/api/cancel-appointment') { list = [{ ...list[0], status: 'cancelled' }]; return reply(200, { success: true }) }
      return reply(200, { appointments: list })
    })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel appointment' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/returned in full to your CareCoins/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel appointment' }))
    await waitFor(() => expect(screen.getByText('Cancelled')).toBeTruthy())
    const cancelCall = fetchMock.mock.calls.find(([u]) => u === '/api/cancel-appointment')
    expect(JSON.parse(cancelCall[1].body)).toMatchObject({ appointment_id: 'a1', cancelled_by: 'patient' })
  })

  it('inside 24 hours there is no cancel button, and the screen says to contact the facility', async () => {
    const soon = new Date(Date.now() + 3 * 3600e3)
    const time = `${String(soon.getHours()).padStart(2, '0')}:${String(soon.getMinutes()).padStart(2, '0')}`
    fetchMock.mockImplementation(() => reply(200, { appointments: [appt({ date: soon.toLocaleDateString('en-CA'), time, status: 'confirmed' })] }))
    renderPage()
    expect(await screen.findByText(/Less than 24 hours to go/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancel appointment' })).toBeNull()
    expect(screen.getByRole('link', { name: /Call Kano Clinic/ }).getAttribute('href')).toBe('tel:08030000000')
  })

  it('offers Join only for a confirmed online booking with an https link', async () => {
    fetchMock.mockImplementation(() => reply(200, { appointments: [
      appt({ id: 'on', booking_type: 'online', status: 'confirmed', consultation_medium_link: 'https://meet.example.com/x' }),
      appt({ id: 'bad', date: day(4), booking_type: 'online', status: 'confirmed', consultation_medium_link: 'javascript:alert(1)' }),
    ] }))
    renderPage()
    const joins = await screen.findAllByRole('link', { name: /Join consultation/ })
    expect(joins).toHaveLength(1)
    expect(joins[0].getAttribute('href')).toBe('https://meet.example.com/x')
  })
})

// Interface text follows the chosen language; status, payment and refund statements stay English until reviewed.
describe('MyAppointments in Hausa', () => {
  it('translates headings and buttons but keeps status and refund statements in English', async () => {
    localStorage.clear()
    fetchMock.mockImplementation(() => reply(200, { appointments: [appt({ fee_amount: 250000, payment_status: 'paid', payment_channel: 'carecoins' })] }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <LanguageProvider initial="ha">
        <QueryClientProvider client={client}><MemoryRouter><MyAppointments /></MemoryRouter></QueryClientProvider>
      </LanguageProvider>,
    )
    expect(screen.getByRole('heading', { level: 1, name: 'Alƙawura' })).toBeTruthy()
    const upcoming = await screen.findByRole('region', { name: /Masu zuwa/ })
    expect(within(upcoming).getByText('Awaiting confirmation').closest('[lang]').getAttribute('lang')).toBe('en')
    fireEvent.click(within(upcoming).getByRole('button', { name: 'Soke alƙawari' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/returned in full to your CareCoins/).closest('[lang]').getAttribute('lang')).toBe('en')
    expect(within(dialog).getByRole('button', { name: 'Riƙe alƙawari' })).toBeTruthy()
    localStorage.clear()
  })
})
