// The reviewer queue's delivery list (carehub_20270422): routed cases with no alert written are listed with the
// company and the failed attempts, a retry reports what actually happened, and a typed company's contact is shown
// to the reviewer. Before the migration the screen keeps the failed-alert banner it had.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const toasts = []
vi.mock('./repositories', () => ({ adrReportRepository: {} }))
vi.mock('../../components/ui', () => ({
  Card: ({ children }) => <div>{children}</div>,
  Loading: ({ text }) => <div>{text}</div>,
  Empty: ({ title, description }) => <div>{title} {description}</div>,
  ErrorState: ({ message }) => <div role="alert">{message}</div>,
  Button: ({ children, variant: _v, size: _s, ...props }) => <button type="button" {...props}>{children}</button>,
  Input: (props) => <input {...props} />,
  Textarea: ({ onChange, ...props }) => <textarea onChange={(e) => onChange && onChange(e.target.value)} {...props} />,
  useToast: () => ({ show: (msg, opts) => toasts.push([msg, opts?.type]) }),
}))

import RouteReviewQueue from './RouteReviewQueue.jsx'

const typedRow = {
  route_id: 'rt-typed', report_id: 'r2', report_number: 'ADR-2026-000002', submitted_at: '2026-12-20T10:00:00Z',
  product_brand_name: 'Ampiclox', selection_kind: 'unverified_candidate', candidate_name: 'Acme Pharm (Nig.)',
  match_evidence: {}, suggestions: [],
}
const issue = {
  route_id: 'rt-routed', report_id: 'r1', report_number: 'ADR-2026-000001', product_name: 'Ampiclox', company_id: 'b1',
  company_name: 'Acme Pharma Ltd', route_status: 'routed', failed_count: 2, last_error: 'mail relay down', last_attempt_at: '2026-12-20T10:05:00Z',
}
function repo(over = {}) {
  return {
    getRouteReviewQueue: vi.fn(async () => [typedRow]),
    getNotificationFailures: vi.fn(async () => [
      { log_id: 'l1', kind: 'adr_case_routed', route_id: 'rt-routed', created_at: '2026-12-20T10:05:00Z', error: 'mail relay down' },
      { log_id: 'l2', kind: 'adr_routing_review_needed', route_id: null, created_at: '2026-12-20T10:06:00Z', error: 'no reviewer' },
    ]),
    getDeliveryIssues: vi.fn(async () => ({ available: true, rows: [issue] })),
    getCandidateContacts: vi.fn(async () => ({ 'rt-typed': 'pv@acmenig.com' })),
    retryRouteNotification: vi.fn(async () => ({ notified: 2, failed: 0 })),
    ...over,
  }
}

let root, host
afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); root = null; toasts.length = 0 })
async function mount(repository) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(<RouteReviewQueue repository={repository} />) })
  await act(async () => { await Promise.resolve() })
}
const text = () => host.textContent
const button = (name) => [...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent) === name)

describe('RouteReviewQueue delivery', () => {
  it('lists routed cases not confirmed as delivered, with the company and what failed', async () => {
    await mount(repo())
    const list = host.querySelector('[aria-label="Delivery not confirmed"]')
    expect(list.getAttribute('role')).toBe('alert')
    expect(list.textContent).toContain('1 routed case not confirmed as delivered')
    expect(list.textContent).toMatch(/ADR-2026-000001 · Ampiclox → Acme Pharma Ltd · 2 failed attempts, last .*: mail relay down/)
    // The company alert is shown once, in the delivery list; the reviewer alert stays in the failures banner.
    expect(text()).toContain('1 notification failed to send')
    expect(text()).toContain('Reviewer alert')
    expect(text().match(/mail relay down/g)).toHaveLength(1)
  })

  it('a retry that alerts people says delivered; one that fails again says it is still not delivered', async () => {
    const r = repo()
    await mount(r)
    await act(async () => { button('Retry the alert for ADR-2026-000001').click() })
    expect(r.retryRouteNotification).toHaveBeenCalledWith('rt-routed')
    expect(toasts.at(-1)).toEqual(['Delivered: 2 recipients alerted.', 'success'])
    expect(r.getDeliveryIssues).toHaveBeenCalledTimes(2) // reloaded

    r.retryRouteNotification.mockResolvedValueOnce({ notified: 0, failed: 2 })
    await act(async () => { button('Retry the alert for ADR-2026-000001').click() })
    expect(toasts.at(-1)).toEqual(['The alert failed again for 2 recipients. It is still not delivered.', 'warning'])

    r.retryRouteNotification.mockResolvedValueOnce({ notified: 0, failed: 0 })
    await act(async () => { button('Retry the alert for ADR-2026-000001').click() })
    expect(toasts.at(-1)).toEqual(['Nothing new to send: everyone had already been alerted.', 'success'])
  })

  it('shows the contact given for a typed company, and says when none was given', async () => {
    await mount(repo())
    expect(text()).toContain('Reporter typed: Acme Pharm (Nig.)')
    expect(text()).toContain('Contact given by the reporter: pv@acmenig.com (to confirm the company only; the case is not sent there)')
    await act(async () => root.unmount()); host.remove(); root = null
    await mount(repo({ getCandidateContacts: vi.fn(async () => ({})) }))
    expect(text()).toContain('No contact given. Awaiting recipient verification.')
  })

  it('before the migration: no delivery list, and the failed-alert banner keeps the company alerts', async () => {
    await mount(repo({ getDeliveryIssues: vi.fn(async () => ({ available: false, rows: [] })), getCandidateContacts: vi.fn(async () => ({})) }))
    expect(host.querySelector('[aria-label="Delivery not confirmed"]')).toBeNull()
    expect(text()).toContain('2 notifications failed to send')
    expect(text()).toContain('Company alert')
    expect(button('Retry')).toBeTruthy()
  })

  it('a delivery list that cannot be read does not stop the queue', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await mount(repo({ getDeliveryIssues: vi.fn(async () => { throw new Error('network down') }) }))
    expect(text()).toContain('ADR-2026-000002')
    expect(warn).toHaveBeenCalledWith('[adr] delivery problems unavailable', 'network down')
    warn.mockRestore()
  })

  it('after a reviewer routes a case, "notified" is said only when someone was alerted', async () => {
    const verifiedRow = { ...typedRow, route_id: 'rt-v', report_number: 'ADR-2026-000003', selection_kind: 'verified', candidate_name: null,
      selected_business_id: 'b1', selected_business_name: 'Acme Pharma Ltd', selected_business_eligible: true }
    const reviewRoute = vi.fn(async () => ({ route_id: 'rt-v', status: 'routed', action: 'approve', noop: false, notification: { notified: 0, failed: 0 } }))
    await mount(repo({ getRouteReviewQueue: vi.fn(async () => [verifiedRow]), reviewRoute }))
    async function approve() {
      await act(async () => { button('Review').click() })
      const reason = host.querySelector('textarea[aria-label="Reason for this decision"]')
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(reason, 'Licence checked on the register')
        reason.dispatchEvent(new Event('input', { bubbles: true }))
      })
      const submit = [...host.querySelectorAll('button')].find((b) => /approve/i.test(b.textContent))
      await act(async () => { submit.click() })
      await act(async () => { await Promise.resolve() })
    }
    await approve()
    expect(reviewRoute).toHaveBeenCalledWith(expect.objectContaining({ routeId: 'rt-v', action: 'approve' }))
    expect(toasts.at(-1)).toEqual(['Routed. No alert was confirmed, so delivery is not confirmed yet: check the list above.', 'warning'])

    reviewRoute.mockResolvedValueOnce({ route_id: 'rt-v', status: 'routed', action: 'approve', noop: false, notification: { notified: 2, failed: 0 } })
    await approve()
    expect(toasts.at(-1)).toEqual(['Routed and the company has been notified.', 'success'])
  })

  it('nothing to report: no banners', async () => {
    await mount(repo({ getNotificationFailures: vi.fn(async () => []), getDeliveryIssues: vi.fn(async () => ({ available: true, rows: [] })) }))
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(text()).toContain('ADR-2026-000002')
  })

  it('a suggested company is looked up, so the reviewer sees what kind of business it is before confirming', async () => {
    const reviewRoute = vi.fn(async () => ({ action: 'redirect', notification: { notified: 1 } }))
    const r = repo({
      getRouteReviewQueue: vi.fn(async () => [{ ...typedRow, suggestions: [{ business_id: 'b9', name: 'Acme Nigeria', state: 'Lagos' }] }]),
      searchEligibleCompanies: vi.fn(async () => [{ business_id: 'b9', business_name: 'Acme Nigeria', business_type: 'manufacturer_importer', state: 'Lagos', city: 'Ikeja' }]),
      reviewRoute,
    })
    await mount(r)
    await act(async () => { button('Review').click() })
    const redirect = [...host.querySelectorAll('input[type="radio"]')].find((i) => /another|redirect|registered/i.test(i.parentElement.textContent)) || host.querySelectorAll('input[type="radio"]')[0]
    await act(async () => { redirect.click() })
    await act(async () => { button('Acme Nigeria · Lagos').click() })
    expect(r.searchEligibleCompanies).toHaveBeenCalledWith('Acme Nigeria', 10)
    expect(text()).toContain('Manufacturer / Importer · Ikeja · Lagos')
    expect(text()).toContain('Route to: Acme Nigeria (Manufacturer / Importer)')
    expect(reviewRoute).not.toHaveBeenCalled()
  })
})

describe('matching a company typed by hand', () => {
  const search = (over) => repo({ searchEligibleCompanies: vi.fn(async () => []), reviewRoute: vi.fn(async () => ({ action: 'redirect', noop: false, notification: { notified: 1, failed: 0 } })), ...over })
  const radio = (label) => [...host.querySelectorAll('label')].find((l) => l.textContent === label)?.querySelector('input')
  const fill = async (value) => act(async () => {
    const el = host.querySelector('textarea')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })

  it('needs an explicit company and a reason; a suggestion alone routes nothing', async () => {
    const acme = { business_id: 'b1', name: 'Acme Pharma Ltd', type: 'manufacturer_importer', city: 'Ikeja', state: 'Lagos' }
    const r = search({ getRouteReviewQueue: vi.fn(async () => [{ ...typedRow, suggestions: [acme] }]),
      searchEligibleCompanies: vi.fn(async () => [{ business_id: 'b1', business_name: 'Acme Pharma Ltd', business_type: 'manufacturer_importer', city: 'Ikeja', state: 'Lagos' }]) })
    await mount(r)
    await act(async () => { button('Review').click() })
    expect(radio('Approve and route')).toBeUndefined()
    const go = () => act(async () => { button('Match and route to a registered company').click() })
    await fill('confirmed by phone')
    await go()
    expect(text()).toContain('Choose the registered company to route this case to.')
    await act(async () => { button('Acme Pharma Ltd · Manufacturer / Importer · Ikeja · Lagos').click() })
    await fill('')
    await go()
    expect(text()).toContain('Give a reason')
    expect(r.reviewRoute).not.toHaveBeenCalled()
    await fill('confirmed by phone')
    await go()
    expect(r.reviewRoute).toHaveBeenCalledWith({ routeId: 'rt-typed', action: 'redirect', reason: 'confirmed by phone', businessId: 'b1' })
  })

  it('says when no registered company matches the search', async () => {
    await mount(search())
    await act(async () => { button('Review').click() })
    await act(async () => { button('Search').click() })
    expect(text()).toContain('No registered company matches')
  })
})
