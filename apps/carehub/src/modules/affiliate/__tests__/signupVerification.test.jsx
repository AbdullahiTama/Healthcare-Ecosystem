// Joining the affiliate programme, signed out: what the page says about the verification e-mail, and resending.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const h = vi.hoisted(() => ({ signIn: vi.fn(), signup: vi.fn(), session: null }))
vi.mock('../../../lib/authClient', () => ({ authClient: { auth: {
  getSession: async () => ({ data: { session: h.session } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
  signInWithPassword: h.signIn, signOut: async () => {},
} } }))
vi.mock('../repositories', () => ({ affiliateRepository: { signup: h.signup, myDashboard: async () => null } }))
vi.mock('../../support/CustomerSupport', () => ({ default: () => null }))
vi.mock('../../support/SupportLauncher', () => ({ default: () => null }))
import AffiliatePortal from '../AffiliatePortal.jsx'

let host, root
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const mount = async (path = '/affiliate') => {
  await act(async () => root.render(<MemoryRouter initialEntries={[path]}><AffiliatePortal /></MemoryRouter>)); await flush()
}
const button = (re) => [...host.querySelectorAll('button')].find((b) => re.test(b.textContent))
const join = async () => {
  const el = host.querySelector('#aff-email')
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'Ada@x.test'); el.dispatchEvent(new Event('input', { bubbles: true })) })
  await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush()
}
beforeEach(() => { h.signup.mockReset(); h.signIn.mockReset(); h.session = null; host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('affiliate verification e-mail', () => {
  it('says sent, and holds the resend back for a minute', async () => {
    h.signup.mockResolvedValue({ ok: true, status: 'sent' })
    await mount(); await join()
    expect(host.textContent).toMatch(/We have sent the link/)
    expect(host.textContent).toContain('ada@x.test')
    expect(button(/Resend in/).disabled).toBe(true)
  })

  it.each([['failed', /could not send the email/i], ['limited', /asked for several links/], ['cooldown', /less than a minute ago/], ['queued', /delayed/]])(
    'status %s is not reported as sent', async (status, copy) => {
      h.signup.mockResolvedValue({ ok: true, status, retryAfter: 20 })
      await mount(); await join()
      expect(host.textContent).toMatch(copy)
      expect(host.textContent).not.toMatch(/We have sent the link/)
    })

  it('after a failure the resend works at once', async () => {
    h.signup.mockResolvedValueOnce({ status: 'failed' }).mockResolvedValueOnce({ status: 'sent' })
    await mount(); await join()
    await act(async () => button(/Resend verification link/).click()); await flush()
    expect(h.signup).toHaveBeenCalledTimes(2)
    expect(host.textContent).toMatch(/We have sent the link/)
  })

  it('coming from the link with a new password opens on Sign in, not on Join', async () => {
    await mount('/affiliate?mode=signin&verified=1')
    expect(host.textContent).toMatch(/Your email is verified/)
    expect(host.querySelector('#aff-password')).toBeTruthy()
  })

  it('a verified affiliate goes on to the application, not straight to active', async () => {
    h.session = { user: { email: 'ada@x.test', email_confirmed_at: '2026-12-25' } }
    await mount()
    expect(host.textContent).not.toMatch(/Verify your email address/)
    expect(host.querySelector('form')).toBeTruthy()
  })
})
