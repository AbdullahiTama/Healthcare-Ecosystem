// @vitest-environment node
// carehub_20270314_product_publication on PGlite: one publication control with exactly four states (CareFind,
// business website, both, neither) on the existing online-store listing; who may use it; completeness; the audit
// trail; and that a publication change never touches stock, images, the product or its listing.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import {
  startDatabase, migration, BIZ, OTHER, OWNER, MANAGER, PUBLISHER, CASHIER, STRANGER, ADMIN,
  P_PARA, P_VITC, L,
} from './platformHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

let h
beforeAll(async () => {
  h = await startDatabase([migration('carehub_20270314_product_publication.sql')])
})

const publish = (listing, channels, reason = null) =>
  `select set_product_publication('${listing}', '${channels}', ${reason ? `'${reason}'` : 'null'}) r`
const state = (listing) =>
  `select status, publish_website, product_publication_channels(status, publish_website) channels from ecommerce_products where id = '${listing}'`

describe('the four publication states', () => {
  it('existing listings read as CareFind (Active) or none (backward compatible)', async () => {
    expect((await h.one(state(L(1)))).channels).toBe('carefind')
    expect((await h.one(state(L(2)))).channels).toBe('none')
  })

  for (const [channels, status, website] of [
    ['carefind', 'Active', false],
    ['website', 'Not Activated', true],
    ['both', 'Active', true],
    ['none', 'Not Activated', false],
  ]) {
    it(`sets ${channels}`, async () => {
      const r = await h.scenario(OWNER, publish(L(2), channels), [state(L(2))])
      expect(r.error).toBeUndefined()
      expect(r.out[0][0].r.channels).toBe(channels)
      expect(r.seen[0][0]).toEqual({ status, publish_website: website, channels })
    })
  }

  it('taking an Active listing off CareFind pauses it (website only)', async () => {
    const r = await h.scenario(OWNER, publish(L(1), 'website'), [state(L(1))])
    expect(r.seen[0][0]).toEqual({ status: 'Paused', publish_website: true, channels: 'website' })
  })

  it('cycles through every combination and back without losing anything', async () => {
    const checks = [
      `select stock, price, name, description from products where id = '${P_PARA}'`,
      `select count(*)::int n from ecommerce_product_images where ecommerce_product_id = '${L(1)}'`,
      `select description, category, ecommerce_price_kobo from ecommerce_products where id = '${L(1)}'`,
    ]
    const before = await h.scenario(OWNER, 'select 1', checks)
    const after = await h.scenario(OWNER, [publish(L(1), 'none'), publish(L(1), 'website'), publish(L(1), 'both'), publish(L(1), 'carefind')], checks)
    expect(after.error).toBeUndefined()
    expect(after.seen).toEqual(before.seen)
    expect(after.seen[0][0].stock).toBe(40)
    expect(after.seen[1][0].n).toBe(2)
  })

  it('refuses anything other than the four states', async () => {
    const r = await h.scenario(OWNER, publish(L(2), 'everywhere'))
    expect(r.error).toMatch(/carefind, website, both or none/)
  })
})

describe('completeness and approval', () => {
  it('refuses to publish a listing with no image', async () => {
    expect((await h.scenario(OWNER, publish(L(5), 'website'))).error).toMatch(/at least one product image/)
  })
  it('allows unpublishing an incomplete listing (none is always possible)', async () => {
    expect((await h.scenario(OWNER, publish(L(5), 'none'))).error).toBeUndefined()
  })
  it('refuses a restricted listing', async () => {
    await h.db.exec(`update ecommerce_products set is_restricted = true where id = '${L(2)}'`)
    try {
      expect((await h.scenario(OWNER, publish(L(2), 'carefind'))).error).toMatch(/restricted/)
    } finally {
      await h.db.exec(`update ecommerce_products set is_restricted = false where id = '${L(2)}'`)
    }
  })
  it('refuses when the online store is not approved', async () => {
    await h.db.exec(`update ecommerce_applications set status = 'Suspended' where business_id = '${BIZ}'`)
    try {
      expect((await h.scenario(OWNER, publish(L(2), 'website'))).error).toMatch(/Apply for the online store/)
    } finally {
      await h.db.exec(`update ecommerce_applications set status = 'Approved' where business_id = '${BIZ}'`)
    }
  })
  it('warns about an out-of-stock or prescription product but still records the choice', async () => {
    const empty = await h.scenario(OWNER, publish(L(3), 'website'))
    expect(empty.out[0][0].r.warnings).toEqual(['out_of_stock'])
    const rx = await h.scenario(OWNER, publish(L(4), 'both'))
    expect(rx.out[0][0].r.warnings).toEqual(['prescription_hidden'])
  })
  it('publishing on CareFind lists the product on CareFind (the Shop reads the public product view)', async () => {
    await h.db.exec(`update products set list_on_carefind = false where id = '${P_VITC}'`)
    const r = await h.scenario(OWNER, publish(L(2), 'carefind'), [`select list_on_carefind from products where id = '${P_VITC}'`])
    expect(r.seen[0][0].list_on_carefind).toBe(true)
    await h.db.exec(`update products set list_on_carefind = true where id = '${P_VITC}'`)
  })
})

describe('who may publish', () => {
  it('the owner and a role granted canPublishProducts may', async () => {
    expect((await h.scenario(OWNER, publish(L(2), 'website'))).error).toBeUndefined()
    expect((await h.scenario(PUBLISHER, publish(L(2), 'website'))).error).toBeUndefined()
  })
  it('a preset Manager or Cashier may not', async () => {
    expect((await h.scenario(MANAGER, publish(L(2), 'website'))).error).toMatch(/not allowed/)
    expect((await h.scenario(CASHIER, publish(L(2), 'website'))).error).toMatch(/not allowed/)
  })
  it('another business may not touch this listing, and anon cannot call it', async () => {
    expect((await h.scenario(STRANGER, publish(L(2), 'website'))).error).toMatch(/not allowed/)
    expect((await h.scenario(null, publish(L(2), 'website'))).error).toMatch(/permission denied/)
  })
  it('a platform admin does not publish for a business', async () => {
    expect((await h.scenario(ADMIN, publish(L(2), 'website'))).error).toMatch(/not allowed/)
  })
  it('the website flag cannot be written directly, even by the owner', async () => {
    const r = await h.scenario(OWNER, `update ecommerce_products set publish_website = true where id = '${L(2)}'`)
    expect(r.error).toMatch(/set_product_publication/)
  })
  it('older app builds can still pause or activate through status (audited as direct)', async () => {
    const r = await h.scenario(OWNER, `update ecommerce_products set status = 'Paused' where id = '${L(1)}'`,
      [`select source, from_channels, to_channels from product_publication_events where ecommerce_product_id = '${L(1)}' order by created_at desc limit 1`])
    expect(r.error).toBeUndefined()
    expect(r.seen[0][0]).toEqual({ source: 'direct', from_channels: 'carefind', to_channels: 'none' })
  })
})

describe('audit trail', () => {
  it('records each change with the actor, source and reason; no-op changes are not recorded', async () => {
    const r = await h.scenario(PUBLISHER, [publish(L(2), 'both', 'Launch week'), publish(L(2), 'both')],
      [`select from_channels, to_channels, source, reason, actor_email from product_publication_events where ecommerce_product_id = '${L(2)}' order by created_at`])
    expect(r.seen[0]).toEqual([{ from_channels: 'none', to_channels: 'both', source: 'publication_control', reason: 'Launch week', actor_email: PUBLISHER }])
  })
  it('is readable by the business, not by another business, and nobody can edit or delete it', async () => {
    await h.as(OWNER, publish(L(2), 'website', 'audit probe'))
    expect((await h.as(OWNER, `select count(*)::int n from product_publication_events where business_id = '${BIZ}'`))[0].n).toBeGreaterThan(0)
    expect((await h.as(STRANGER, `select count(*)::int n from product_publication_events where business_id = '${BIZ}'`))[0].n).toBe(0)
    expect(await h.fails(OWNER, `update product_publication_events set reason = 'x'`)).toMatch(/permission denied/)
    expect(await h.fails(OWNER, `delete from product_publication_events`)).toMatch(/permission denied/)
    expect(await h.fails(OWNER, `insert into product_publication_events (business_id, from_channels, to_channels) values ('${BIZ}', 'none', 'both')`)).toMatch(/permission denied/)
    await h.as(OWNER, publish(L(2), 'none'))
  })
  it('hiding a product on CareFind Profile takes it off the CareFind Shop, audited', async () => {
    const r = await h.scenario(OWNER, `update products set list_on_carefind = false where id = '${P_PARA}'`,
      [state(L(1)), `select source, to_channels from product_publication_events where ecommerce_product_id = '${L(1)}' order by created_at desc limit 1`])
    expect(r.seen[0][0].status).toBe('Paused')
    expect(r.seen[1][0]).toEqual({ source: 'carefind_profile', to_channels: 'none' })
  })
  it('a platform restriction takes the listing off the website', async () => {
    await h.as(OWNER, publish(L(2), 'both'))
    const r = await h.scenario(ADMIN, `update ecommerce_products set is_restricted = true where id = '${L(2)}'`, [state(L(2))])
    expect(r.seen[0][0].publish_website).toBe(false)
    await h.db.exec(`update ecommerce_products set is_restricted = false where id = '${L(2)}'`)
    await h.as(OWNER, publish(L(2), 'none'))
  })
})

describe('other business isolation', () => {
  it('the other business still controls its own listing', async () => {
    expect((await h.scenario(STRANGER, publish(L(9), 'both'))).error).toBeUndefined()
    expect((await h.scenario(OWNER, publish(L(9), 'none'))).error).toMatch(/not allowed/)
    expect(OTHER).toBeTruthy()
  })
})
