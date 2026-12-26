// The custom domain panel: the default address with Copy / Open, the states the server reports, DNS records only from the
// hosting provider's answer, Check now and Remove; and the not-configured state when the platform has no hosting token.
// The server rules are in apps/carehub/api/__tests__/websiteDomain.test.js; the database in websiteDomainHosting.db.test.js.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { mount, byRole, queryByRole, byLabel, hasText, click, type, waitFor } from '../../../test/dom'
import DomainPanel from '../components/DomainPanel'
import { domainState, domainRecords, DOMAIN_STATES } from '../services/domainState'
import { createDomainClient } from '../repositories/websiteRepository'

const SITE = (o = {}) => ({ id: 'w1', slug: 'kemi', status: 'published', custom_domain: null, custom_domain_status: 'none', custom_domain_check: null, ...o })
const TXT = { type: 'TXT', domain: '_vercel.kemi.ng', value: 'vc-domain-verify=www.kemi.ng,xyz', reason: 'pending_domain_verification' }
const CNAME = { type: 'CNAME', name: 'www', value: 'abc.vercel-dns-017.com' }

let view
afterEach(async () => { await view?.unmount(); view = null })

function client(o = {}) {
  return { status: vi.fn().mockResolvedValue({ configured: true }), connect: vi.fn(), check: vi.fn(), disconnect: vi.fn(), ...o }
}
const render = async (props) => {
  view = await mount(<DomainPanel businessId='b1' siteUrl='https://carefind.app/site/kemi' subUrl='' showToast={vi.fn()} onChanged={vi.fn()} {...props} />)
  return view.host
}

describe('domainState', () => {
  it('maps what the database recorded to the states the owner sees', () => {
    expect(domainState(SITE())).toBe('not_configured')
    expect(domainState(SITE({ custom_domain: 'www.kemi.ng', custom_domain_status: 'pending' }))).toBe('pending_verification')
    expect(domainState(SITE({ custom_domain: 'www.kemi.ng', custom_domain_status: 'pending', custom_domain_check: { attached: true, verified: true, misconfigured: true } }))).toBe('dns_required')
    expect(domainState(SITE({ custom_domain: 'www.kemi.ng', custom_domain_status: 'verified', custom_domain_check: { misconfigured: false } }))).toBe('active')
    expect(domainState(SITE({ status: 'draft', custom_domain: 'www.kemi.ng', custom_domain_status: 'verified' }))).toBe('verified')
    expect(domainState(SITE({ custom_domain: 'www.kemi.ng', custom_domain_status: 'verified', custom_domain_check: { misconfigured: true } }))).toBe('misconfigured')
    expect(domainState(SITE({ custom_domain: 'www.kemi.ng', custom_domain_status: 'failed' }))).toBe('failed')
    for (const k of ['not_configured', 'pending_verification', 'dns_required', 'verifying', 'verified', 'active', 'misconfigured', 'removed']) expect(DOMAIN_STATES[k].label).toBeTruthy()
  })
  it('records come only from the provider\'s answer; none once it is active', () => {
    expect(domainRecords(SITE({ custom_domain: 'www.kemi.ng', custom_domain_status: 'pending' }))).toEqual([])
    const pending = SITE({ custom_domain: 'www.kemi.ng', custom_domain_status: 'pending', custom_domain_check: { verification: [TXT], records: [CNAME], misconfigured: true } })
    expect(domainRecords(pending).map((r) => r.type)).toEqual(['TXT', 'CNAME'])
    expect(domainRecords({ ...pending, custom_domain_status: 'verified', custom_domain_check: { verification: [], records: [CNAME], misconfigured: false } })).toEqual([])
  })
})

describe('DomainPanel', () => {
  it('shows the default address with Copy URL and Open website', async () => {
    const writeText = vi.fn().mockResolvedValue()
    Object.assign(navigator, { clipboard: { writeText } })
    const host = await render({ website: SITE(), client: client() })
    await click(byRole(host, 'button', 'Copy https://carefind.app/site/kemi'))
    expect(writeText).toHaveBeenCalledWith('https://carefind.app/site/kemi')
    expect(byRole(host, 'link', /Open website/).getAttribute('href')).toBe('https://carefind.app/site/kemi')
  })

  it('a draft website cannot be opened yet', async () => {
    const host = await render({ website: SITE({ status: 'draft' }), client: client() })
    expect(queryByRole(host, 'link', /Open website/)).toBeNull()
    expect(hasText(host, 'Opens once the website is published')).toBe(true)
  })

  it('connects a domain through the server, normalising what was typed', async () => {
    const c = client({ connect: vi.fn().mockResolvedValue({ configured: true, state: 'pending_verification' }) })
    const onChanged = vi.fn()
    const host = await render({ website: SITE(), client: c, onChanged })
    await waitFor(() => expect(c.status).toHaveBeenCalled())
    await type(byLabel(host, 'Domain'), 'https://WWW.Kemi.ng/')
    await click(byRole(host, 'button', 'Connect domain'))
    await waitFor(() => expect(c.connect).toHaveBeenCalledWith('b1', 'www.kemi.ng'))
    expect(onChanged).toHaveBeenCalled()
  })

  it('refuses a platform domain before calling the server', async () => {
    const c = client()
    const host = await render({ website: SITE(), client: c })
    await type(byLabel(host, 'Domain'), 'kemi.carefind.app')
    expect(byRole(host, 'button', 'Connect domain').disabled).toBe(true)
    expect(hasText(host, 'Use a domain you own')).toBe(true)
  })

  it('pending: shows the provider\'s records and Check now; never claims it is connected', async () => {
    const c = client({ check: vi.fn().mockResolvedValue({ configured: true, state: 'pending_verification' }) })
    const host = await render({ website: SITE({ custom_domain: 'www.kemi.ng', custom_domain_status: 'pending', custom_domain_check: { attached: true, verified: false, misconfigured: true, verification: [TXT], records: [CNAME] } }), client: c })
    await waitFor(() => expect(hasText(host, 'Pending verification')).toBe(true))
    expect(hasText(host, TXT.value)).toBe(true)
    expect(hasText(host, CNAME.value)).toBe(true)
    expect(hasText(host, 'Active')).toBe(false)
    expect(queryByRole(host, 'link', /Open www.kemi.ng/)).toBeNull()
    await click(byRole(host, 'button', /Check now/))
    await waitFor(() => expect(c.check).toHaveBeenCalledWith('b1'))
  })

  it('active: links to the domain', async () => {
    const host = await render({ website: SITE({ custom_domain: 'www.kemi.ng', custom_domain_status: 'verified', custom_domain_check: { attached: true, verified: true, misconfigured: false, verification: [], records: [] } }), client: client() })
    await waitFor(() => expect(hasText(host, 'Active')).toBe(true))
    expect(byRole(host, 'link', /Open www.kemi.ng/).getAttribute('href')).toBe('https://www.kemi.ng')
  })

  it('not configured on the platform: says so, and offers no Check now', async () => {
    const c = client({ status: vi.fn().mockResolvedValue({ configured: false }) })
    const host = await render({ website: SITE({ custom_domain: 'www.kemi.ng', custom_domain_status: 'pending' }), client: c })
    await waitFor(() => expect(hasText(host, 'Automatic domain connection is not set up')).toBe(true))
    expect(queryByRole(host, 'button', /Check now/)).toBeNull()
  })

  it('remove asks first, then disconnects', async () => {
    const c = client({ disconnect: vi.fn().mockResolvedValue({ configured: true, state: 'removed', removed: 'www.kemi.ng' }) })
    const host = await render({ website: SITE({ custom_domain: 'www.kemi.ng', custom_domain_status: 'pending' }), client: c })
    await click(byRole(host, 'button', /Remove domain/))
    expect(c.disconnect).not.toHaveBeenCalled()
    const dialog = document.body.querySelector('[role="dialog"]')
    await click(byRole(dialog, 'button', 'Remove domain'))
    await waitFor(() => expect(c.disconnect).toHaveBeenCalledWith('b1'))
  })

  it('shows the server\'s error and the loading state', async () => {
    let resolve
    const c = client({ status: vi.fn(() => new Promise((r) => { resolve = r })), check: vi.fn().mockRejectedValue(Object.assign(new Error('The hosting provider could not be reached.'), { status: 502 })) })
    const host = await render({ website: SITE({ custom_domain: 'www.kemi.ng', custom_domain_status: 'pending' }), client: c })
    expect(hasText(host, 'Loading domain settings')).toBe(true)
    resolve({ configured: true })
    await click(await waitFor(() => byRole(host, 'button', /Check now/)))
    await waitFor(() => expect(hasText(host, 'The hosting provider could not be reached.')).toBe(true))
  })
})

describe('createDomainClient', () => {
  it('posts the action to /api/website-domain with the session and surfaces the server\'s message', async () => {
    const sessionFetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ configured: true }) })
      .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: 'Disconnect www.kemi.ng first' }) })
    const c = createDomainClient({ sessionFetch })
    expect(await c.status('b1')).toEqual({ configured: true })
    expect(sessionFetch.mock.calls[0][0]).toBe('/api/website-domain')
    expect(JSON.parse(sessionFetch.mock.calls[0][1].body)).toEqual({ action: 'status', business_id: 'b1' })
    await expect(c.connect('b1', 'www.x.ng')).rejects.toMatchObject({ message: 'Disconnect www.kemi.ng first', status: 409 })
  })
})
