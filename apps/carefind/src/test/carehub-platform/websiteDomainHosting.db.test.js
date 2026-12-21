// @vitest-environment node
// carehub_20270416_website_domain_hosting on PGlite: a custom domain is served (custom_domain_status 'verified') only once
// the hosting provider reported it attached, verified and correctly configured; only the server (service_role) records
// the provider's answer; an attached domain cannot be changed or dropped until the server has detached it; the public
// site names its verified domain as its canonical address, and the sitemap lists each site once.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import {
  startDatabase, migration, json, SHOP_SCHEMA, publicationModel,
  BIZ, OTHER, OWNER, PUBLISHER, CASHIER, STRANGER, UID,
} from './platformHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const CONTENT = { about: { headline: 'Your neighbourhood pharmacy', description: 'Open seven days.' }, contact: { phone: '08030000001' } }
const DOMAIN = 'www.kemipharmacy.ng'

let h
let siteId
beforeAll(async () => {
  h = await startDatabase([
    SHOP_SCHEMA, ...publicationModel(),
    migration('carehub_20270335_business_websites.sql'),
    migration('carehub_20270413_website_pages.sql'),
    migration('carehub_20270416_website_domain_hosting.sql'),
  ])
  await h.as(OWNER, `select save_website_draft('${BIZ}', 'pharmacy', 'kemi-pharmacy', ${json(CONTENT)}, null)`)
  await h.as(OWNER, `select publish_website('${BIZ}', 1)`)
  siteId = (await h.one(`select id from business_websites where business_id = '${BIZ}'`)).id
})

beforeEach(async () => {
  await h.db.exec(`update business_websites set custom_domain = null, custom_domain_status = 'none', custom_domain_check = null,
    custom_domain_checked_at = null, custom_domain_verified_at = null, custom_domain_attached_at = null where id = '${siteId}';
    delete from business_website_events where action like 'domain%';`)
})

// As the CareHub server's service-role client (committed).
async function asServer(sql) {
  await h.db.query('select set_config($1,$2,false)', ['request.jwt.claims', JSON.stringify({ role: 'service_role' })])
  await h.db.exec('set role service_role')
  try {
    return (await h.db.query(sql)).rows[0]?.r
  } finally {
    await h.db.exec('reset role')
    await h.db.query('select set_config($1,$2,false)', ['request.jwt.claims', ''])
  }
}
const record = (result, domain = DOMAIN) =>
  asServer(`select website_domain_record('${siteId}', '${domain}', ${json(result)}, '${UID[OWNER]}', '${OWNER}') r`)
const row = () => h.one(`select custom_domain, custom_domain_status, custom_domain_check, custom_domain_attached_at, custom_domain_verified_at from business_websites where id = '${siteId}'`)
const resolve = async () => (await h.scenario(null, `select website_resolve_host('${DOMAIN}') s`)).out[0][0].s

const TXT = { type: 'TXT', domain: '_vercel.kemipharmacy.ng', value: 'vc-domain-verify=www.kemipharmacy.ng,abc123', reason: 'pending_domain_verification' }

describe('requesting a domain', () => {
  it('the owner or a staff member with canManageWebsite requests it; it starts pending, with no check', async () => {
    await h.as(PUBLISHER, `select request_website_domain('${BIZ}', '${DOMAIN}')`)
    expect(await row()).toMatchObject({ custom_domain: DOMAIN, custom_domain_status: 'pending', custom_domain_check: null })
    expect(await h.fails(CASHIER, `select request_website_domain('${BIZ}', 'www.other.ng')`)).toMatch(/not allowed/)
    expect(await h.fails(STRANGER, `select request_website_domain('${BIZ}', 'www.other.ng')`)).toMatch(/not allowed/)
  })

  it('asking for the same domain again changes nothing', async () => {
    await h.as(OWNER, `select request_website_domain('${BIZ}', '${DOMAIN}')`)
    await h.as(OWNER, `select request_website_domain('${BIZ}', '${DOMAIN}')`)
    expect((await h.all(`select action from business_website_events where action = 'domain_requested'`)).length).toBe(1)
  })
})

describe('the hosting provider decides', () => {
  beforeEach(async () => { await h.as(OWNER, `select request_website_domain('${BIZ}', '${DOMAIN}')`) })

  it('nobody but the server can record a result', async () => {
    const sql = `select website_domain_record('${siteId}', '${DOMAIN}', ${json({ attached: true, verified: true, misconfigured: false })})`
    expect(await h.fails(OWNER, sql)).toMatch(/permission denied|Not authorized/)
    expect(await h.fails(null, sql)).toMatch(/permission denied|Not authorized/)
    expect((await row()).custom_domain_status).toBe('pending')
  })

  it('attached but not yet verified (ownership TXT asked): pending, records kept, not served', async () => {
    const r = await record({ attached: true, verified: false, misconfigured: true, verification: [TXT] })
    expect(r.custom_domain_status).toBe('pending')
    const w = await row()
    expect(w.custom_domain_check.verification).toEqual([{ type: 'TXT', domain: TXT.domain, value: TXT.value, reason: TXT.reason }])
    expect(w.custom_domain_attached_at).not.toBeNull()
    expect(await resolve()).toBeNull()
    expect((await h.all(`select action from business_website_events where action = 'domain_attached'`)).length).toBe(1)
  })

  it('verified but DNS not pointing at the hosting yet: still pending, not served', async () => {
    await record({ attached: true, verified: true, misconfigured: true, records: [{ type: 'A', name: '@', value: '76.76.21.21' }] })
    expect((await row()).custom_domain_status).toBe('pending')
    expect(await resolve()).toBeNull()
  })

  it('attached, verified and configured: verified and served, the change logged with its actor', async () => {
    const r = await record({ attached: true, verified: true, misconfigured: false, configured_by: 'CNAME' })
    expect(r.custom_domain_status).toBe('verified')
    expect((await row()).custom_domain_verified_at).not.toBeNull()
    expect(await resolve()).toBe('kemi-pharmacy')
    const ev = await h.one(`select detail, actor_email from business_website_events where action = 'domain_status_changed'`)
    expect(ev).toMatchObject({ actor_email: OWNER, detail: { from: 'pending', to: 'verified', source: 'hosting' } })
  })

  it('a served domain that becomes misconfigured keeps serving and shows the problem; losing verification stops it', async () => {
    await record({ attached: true, verified: true, misconfigured: false })
    await record({ attached: true, verified: true, misconfigured: true })
    expect((await row()).custom_domain_status).toBe('verified')
    expect((await row()).custom_domain_check.misconfigured).toBe(true)
    await record({ attached: true, verified: false, misconfigured: true })
    expect((await row()).custom_domain_status).toBe('pending')
    expect(await resolve()).toBeNull()
  })

  it('a definite refusal (the domain is used elsewhere) marks it failed', async () => {
    await record({ attached: false, error: { code: 'domain_in_use', message: 'In use by another project' } })
    expect(await row()).toMatchObject({ custom_domain_status: 'failed', custom_domain_attached_at: null })
  })

  it('stores only known keys, record types and bounded values', async () => {
    await record({ attached: true, verified: false, misconfigured: true, extra: 'x', configured_by: '<script>',
      verification: [TXT, { type: 'MX', domain: 'x', value: 'y' }, 'junk'], records: [{ type: 'cname', name: 'www', value: 'v'.repeat(900) }] })
    const c = (await row()).custom_domain_check
    expect(Object.keys(c).sort()).toEqual(['attached', 'configured_by', 'error', 'misconfigured', 'records', 'verification', 'verified'])
    expect(c.configured_by).toBeNull()
    expect(c.verification).toHaveLength(1)
    expect(c.records[0]).toMatchObject({ type: 'CNAME', name: 'www' })
    expect(c.records[0].value).toHaveLength(512)
  })

  it('an answer about a domain that was changed meanwhile is ignored', async () => {
    const r = await record({ attached: true, verified: true, misconfigured: false }, 'www.old.ng')
    expect(r.stale).toBe(true)
    expect((await row()).custom_domain_status).toBe('pending')
  })
})

describe('changing or removing an attached domain', () => {
  beforeEach(async () => {
    await h.as(OWNER, `select request_website_domain('${BIZ}', '${DOMAIN}')`)
    await record({ attached: true, verified: true, misconfigured: false })
  })

  it('is refused until the server has detached it from the hosting project', async () => {
    expect(await h.fails(OWNER, `select request_website_domain('${BIZ}', '')`)).toMatch(/Disconnect www.kemipharmacy.ng first/)
    expect(await h.fails(OWNER, `select request_website_domain('${BIZ}', 'www.new.ng')`)).toMatch(/Disconnect/)
    expect(await resolve()).toBe('kemi-pharmacy')
  })

  it('after detaching: no longer served, then removable by the owner', async () => {
    await record({ detached: true })
    expect(await row()).toMatchObject({ custom_domain_status: 'pending', custom_domain_attached_at: null, custom_domain_check: null })
    expect(await resolve()).toBeNull()
    await h.as(OWNER, `select request_website_domain('${BIZ}', '')`)
    expect(await row()).toMatchObject({ custom_domain: null, custom_domain_status: 'none' })
    const actions = (await h.all(`select action from business_website_events where action like 'domain%' order by created_at`)).map((r) => r.action)
    expect(actions).toEqual(expect.arrayContaining(['domain_attached', 'domain_detached', 'domain_removed']))
  })
})

describe('public reads', () => {
  it('the public site names its domain only once verified', async () => {
    await h.as(OWNER, `select request_website_domain('${BIZ}', '${DOMAIN}')`)
    const before = await h.scenario(null, `select website_public_site('kemi-pharmacy') ->> 'custom_domain' d`)
    expect(before.out[0][0].d).toBeNull()
    await record({ attached: true, verified: true, misconfigured: false })
    const after = await h.scenario(null, `select website_public_site('kemi-pharmacy') ->> 'custom_domain' d`)
    expect(after.out[0][0].d).toBe(DOMAIN)
  })

  it('the sitemap lists published websites only, with the verified domain', async () => {
    await h.as(STRANGER, `select save_website_draft('${OTHER}', 'general', 'other-draft', ${json(CONTENT)}, null)`)
    await h.as(OWNER, `select request_website_domain('${BIZ}', '${DOMAIN}')`)
    await record({ attached: true, verified: true, misconfigured: false })
    const r = await h.scenario(null, `select slug, custom_domain from website_public_sitemap()`)
    expect(r.out[0]).toEqual([{ slug: 'kemi-pharmacy', custom_domain: DOMAIN }])
  })
})
