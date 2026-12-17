// @vitest-environment node
// carehub_20270336_website_commerce on PGlite (on the live publication model, carehub_20270332/_33/_34, and
// carehub_20270335): one order core, two channels. Each channel sells only an Active listing whose row for that channel
// is published in product_publications; website orders are recorded as such and keep every shop rule (customer =
// caller, price, stock, idempotency); staff need the online-orders permission to move orders; a role from before the
// switch keeps its access to orders.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import {
  startDatabase, migration, json, SHOP_SCHEMA, publicationModel, publishAs,
  BIZ, OTHER, OWNER, MANAGER, PUBLISHER, CASHIER, NURSE, STRANGER, CUSTOMER, CUSTOMER2, UID, P_PARA, L,
} from './platformHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const SITE = { about: { headline: 'Kemi' }, contact: { phone: '0803' } }
let h
let siteId

beforeAll(async () => {
  h = await startDatabase([
    SHOP_SCHEMA,
    ...publicationModel(),
    migration('carehub_20270335_business_websites.sql'),
    migration('carehub_20270336_website_commerce.sql'),
  ])
  await h.as(OWNER, `select save_website_draft('${BIZ}', 'pharmacy', 'kemi-pharmacy', ${json(SITE)}, null)`)
  await h.as(OWNER, `select publish_website('${BIZ}', 1)`)
  await publishAs(h, OWNER, L(1), 'both')
  await publishAs(h, OWNER, L(2), 'website')
  await publishAs(h, OWNER, L(4), 'both')
  siteId = (await h.one(`select id from business_websites where business_id = '${BIZ}'`)).id
  // a custom role from before the publication/online-order switches, with the Online Store in its menu
  await h.one(`insert into roles (business_id, name, permissions) values ('${BIZ}', 'Legacy Shop', '{"nav":["dashboard","ecommerce"]}')`)
  await h.one(`update staff set role = 'Legacy Shop' where email = '${NURSE}'`)
})

// para 55000 (online price), vitc 120000 (inventory price 1200); pickup: no delivery; fulfilment 50000; commission 5%
const order = ({ fn = 'create_website_order', slug = 'kemi-pharmacy', customer = CUSTOMER, vendor = BIZ, items = [[L(1), 2, 55000]], ref = `ref-${Math.random()}` } = {}) => {
  const subtotal = items.reduce((s, [, q, p]) => s + q * p, 0)
  const args = [
    `'${UID[customer]}'`, `'${vendor}'`, json(items.map(([id, quantity, unit_price_kobo]) => ({ ecommerce_product_id: id, quantity, unit_price_kobo }))),
    subtotal, Math.round(subtotal * 0.05), 50000, 0, subtotal + 50000, `'12 Allen Ave'`, `'Ikeja'`, `'Lagos'`, `'08030000001'`, `'ada@customer.ng'`,
    'null', `'pickup'`, 'null', 'true', `'Ada'`, `'${ref}'`, 'null',
  ]
  return fn === 'create_website_order' ? `select create_website_order('${slug}', ${args.join(', ')}) id` : `select create_shop_order(${args.join(', ')}) id`
}

describe('website orders', () => {
  it('are created as business-website orders on the site, through the same shop rules', async () => {
    const r = await h.scenario(CUSTOMER, order({ items: [[L(1), 2, 55000], [L(2), 1, 120000]] }), [
      'select source_channel, website_id, subtotal_kobo, total_kobo, status from shop_orders',
      'select note from shop_order_status_history',
      `select stock from products where id = '${P_PARA}'`,
      'select amount_kobo, status from shop_payments',
    ])
    expect(r.error).toBeUndefined()
    expect(r.seen[0][0]).toEqual({ source_channel: 'business_website', website_id: siteId, subtotal_kobo: 230000, total_kobo: 280000, status: 'pending_payment' })
    expect(r.seen[1][0].note).toBe('Order created on the business website')
    expect(r.seen[2][0].stock).toBe(38)
    expect(r.seen[3][0]).toEqual({ amount_kobo: 280000, status: 'pending' })
  })

  it('CareFind orders are unchanged and recorded as CareFind', async () => {
    const r = await h.scenario(CUSTOMER, order({ fn: 'create_shop_order' }), ['select source_channel, website_id from shop_orders'])
    expect(r.seen[0][0]).toEqual({ source_channel: 'carefind', website_id: null })
  })

  it('keeps CareFind\'s hidden-price rule (A112): with prices off, CareFind refuses the order and the website still sells', async () => {
    await h.db.exec(`update businesses set show_prices = false where id = '${BIZ}'`)
    try {
      const refused = await h.scenario(CUSTOMER, order({ fn: 'create_shop_order' }), ['select count(*)::int n from shop_orders'])
      expect(refused.error).toMatch(/SELLER_PRICES_HIDDEN/)
      const site = await h.scenario(CUSTOMER, order(), ['select source_channel from shop_orders'])
      expect(site.error).toBeUndefined()
      expect(site.seen[0][0].source_channel).toBe('business_website')
    } finally {
      await h.db.exec(`update businesses set show_prices = true where id = '${BIZ}'`)
    }
    // a payment reference already used returns its order even after prices are hidden, as live (replay before the rule)
    const replay = await h.scenario(CUSTOMER, [order({ fn: 'create_shop_order', ref: 'hidden-replay' }),
      `update businesses set show_prices = false where id = '${BIZ}'`, order({ fn: 'create_shop_order', ref: 'hidden-replay' })])
    expect(replay.error).toBeUndefined()
    expect(replay.out[2][0].id).toBe(replay.out[0][0].id)
  })

  it('each channel sells only what is published to it', async () => {
    // vitc is Active and on the website only: CareFind refuses it
    expect((await h.scenario(CUSTOMER, order({ fn: 'create_shop_order', items: [[L(2), 1, 120000]] }))).error).toMatch(/not published on CareFind/)
    await publishAs(h, OWNER, L(1), 'carefind')
    expect((await h.scenario(CUSTOMER, order())).error).toMatch(/not available on this website/)
    await publishAs(h, OWNER, L(1), 'both')
  })

  it('CareFind refuses an Active listing unpublished from CareFind, which the live order RPC did not check', async () => {
    await h.as(OWNER, `select set_product_publication('${L(1)}', 'carefind', false)`)
    try {
      expect((await h.scenario(CUSTOMER, order({ fn: 'create_shop_order', items: [[L(1), 1, 55000]] }))).error).toMatch(/not published on CareFind/)
    } finally {
      await h.as(OWNER, `select set_product_publication('${L(1)}', 'carefind', true)`)
    }
    expect((await h.scenario(CUSTOMER, order({ fn: 'create_shop_order', items: [[L(1), 1, 55000]] }))).error).toBeUndefined()
  })

  it('a Paused listing is sold on neither channel, though its publication rows stay', async () => {
    await h.db.exec(`update ecommerce_products set status = 'Paused' where id = '${L(1)}'`)
    try {
      expect((await h.scenario(CUSTOMER, order())).error).toMatch(/not available on this website/)
      expect((await h.scenario(CUSTOMER, order({ fn: 'create_shop_order', items: [[L(1), 1, 55000]] }))).error).toMatch(/is not active/)
    } finally {
      await h.db.exec(`update ecommerce_products set status = 'Active' where id = '${L(1)}'`)
    }
  })

  it('never sells a prescription product on a website, even when published', async () => {
    expect((await h.scenario(CUSTOMER, order({ items: [[L(4), 1, 150000]] }))).error).toMatch(/not available on this website/)
  })

  it('needs a published site whose business is the vendor', async () => {
    expect((await h.scenario(CUSTOMER, order({ slug: 'nope' }))).error).toMatch(/not available/)
    await h.as(OWNER, `select unpublish_website('${BIZ}')`)
    expect((await h.scenario(CUSTOMER, order())).error).toMatch(/website is not available/)
    await h.as(OWNER, `select publish_website('${BIZ}', 1)`)
    expect((await h.scenario(CUSTOMER, order())).error).toBeUndefined()
    await h.as(STRANGER, `select save_website_draft('${OTHER}', 'general', 'other-pharmacy', ${json(SITE)}, null)`)
    await h.as(STRANGER, `select publish_website('${OTHER}', 1)`)
    expect((await h.scenario(CUSTOMER, order({ slug: 'other-pharmacy' }))).error).toMatch(/not sold on this website/)
  })

  it('the customer must be the caller; anon cannot order', async () => {
    expect((await h.scenario(CUSTOMER2, order({ customer: CUSTOMER }))).error).toMatch(/Not authorized/)
    expect((await h.scenario(null, order())).error).toMatch(/permission denied/)
  })

  it('is idempotent on the payment reference: a double submit is one order and one stock take', async () => {
    const r = await h.scenario(CUSTOMER, [order({ ref: 'same-ref' }), order({ ref: 'same-ref' })], [
      'select count(*)::int n from shop_orders',
      `select stock from products where id = '${P_PARA}'`,
    ])
    expect(r.out[0][0].id).toBe(r.out[1][0].id)
    expect(r.seen[0][0].n).toBe(1)
    expect(r.seen[1][0].stock).toBe(38)
  })

  it('refuses a stale price and more than the stock', async () => {
    expect((await h.scenario(CUSTOMER, order({ items: [[L(1), 1, 50000]] }))).error).toMatch(/Price mismatch/)
    expect((await h.scenario(CUSTOMER, order({ items: [[L(2), 9, 120000]] }))).error).toMatch(/Insufficient stock/)
  })

  it('the order core is not callable by clients, and the channel is server-set and immutable', async () => {
    expect((await h.scenario(CUSTOMER, `select shop_create_order_core('business_website', '${siteId}', '${UID[CUSTOMER]}', '${BIZ}', '[]'::jsonb, 0,0,0,0,0,'a','b','c','d','e',null,'pickup',null,true,'x','r',null)`)).error).toMatch(/permission denied/)
    await h.as(CUSTOMER, order({ ref: 'immutable-ref' }))
    const sql = `update shop_orders set source_channel = 'carefind', website_id = null where payment_reference = 'immutable-ref'`
    const asSuper = await h.db.query(sql).then(() => null, (e) => e.message)
    expect(asSuper).toMatch(/channel cannot be changed/)
  })
})

describe('website cart check', () => {
  it('returns the current price and orderable quantity of the site\'s own listings only', async () => {
    const r = await h.scenario(null, `select * from website_cart_check('kemi-pharmacy', array['${L(1)}', '${L(2)}', '${L(9)}', '${L(4)}']::uuid[]) order by name`)
    expect(r.out[0].map((x) => [x.name, x.price_kobo])).toEqual([['Panadol 500mg', 55000], ['Vitamin C 1000mg', 120000]])
  })
})

describe('managing online orders', () => {
  const move = (status = 'accepted') => `select update_shop_order_status((select id from shop_orders where payment_reference = 'manage-ref'), '${status}', null, null)`
  beforeAll(async () => { await h.as(CUSTOMER, order({ ref: 'manage-ref' })) })

  it('the owner and a role granted online orders may move an order', async () => {
    expect((await h.scenario(OWNER, move())).error).toBeUndefined()
    expect((await h.scenario(PUBLISHER, move())).error).toBeUndefined()
  })
  it('a Cashier or a preset Manager may not, though they belong to the business', async () => {
    expect((await h.scenario(CASHIER, move())).error).toMatch(/not allowed to manage online orders/)
    expect((await h.scenario(MANAGER, move())).error).toMatch(/not allowed to manage online orders/)
  })
  it('a custom role from before the switch, with the Online Store in its menu, keeps its access to orders', async () => {
    expect((await h.scenario(NURSE, move())).error).toBeUndefined()
    // publishing is "Add products" (can_add_products, live), which this role was never given
    expect((await h.scenario(NURSE, `select set_product_publication('${L(2)}', 'website', false)`)).error).toMatch(/Not authorized/)
  })
  it('the customer\'s own actions are unaffected', async () => {
    const r = await h.scenario(CUSTOMER, `select cancel_shop_order((select id from shop_orders where payment_reference = 'manage-ref'))`,
      [`select status from shop_orders where payment_reference = 'manage-ref'`])
    expect(r.seen[0][0].status).toBe('cancelled')
  })
  it('the vendor sees which channel sold each order', async () => {
    const rows = await h.as(OWNER, 'select source_channel, count(*)::int n from shop_orders group by 1 order by 1')
    expect(rows.map((x) => x.source_channel)).toContain('business_website')
    expect((await h.as(STRANGER, 'select count(*)::int n from shop_orders'))[0].n).toBe(0)
  })
})
