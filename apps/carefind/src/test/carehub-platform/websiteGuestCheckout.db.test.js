// @vitest-environment node
// carehub_20270415_website_guest_checkout on PGlite, on the live order core (carehub_20270336) and publication model:
// a business website takes an order from a guest (no CareFind account). Only the server can create one; it prices the
// cart from the site's own catalogue; the order core re-checks it under row locks and reserves stock once; the guest
// opens their order with its random reference and their email; nobody else's order is reachable.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import {
  startDatabase, migration, json, SHOP_SCHEMA, publicationModel, publishAs,
  BIZ, OWNER, STRANGER, CUSTOMER, UID, P_PARA, P_VITC, L,
} from './platformHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const SITE = { about: { headline: 'Kemi' }, contact: { phone: '0803' } }
const BUYER = { name: 'Ngozi Eze', email: 'Ngozi@Example.com', phone: '0803 123 4567' }
const PICKUP = { method: 'pickup' }
const HOME = { method: 'home', address: '12 Allen Avenue', city: 'Ikeja', state: 'Lagos', instructions: 'Call on arrival' }
let h
let siteId

// The live production pieces this migration touches that the shared harness does not build: customer_id NOT NULL, the
// live delivery fee (0 without a distance), and the status-email trigger with a recorder in place of the email outbox.
const LIVE_SHAPES = `
  alter table shop_orders alter column customer_id set not null;
  drop function calculate_shop_delivery_fee(numeric, text);
  create function calculate_shop_delivery_fee(p_distance_km numeric, p_delivery_preference text) returns integer
    language plpgsql immutable security definer set search_path to 'public' as $f$
    begin
      if p_delivery_preference = 'pickup' or p_distance_km is null then return 0; end if;
      if p_distance_km <= 3 then return 0; end if;
      return ceil((p_distance_km - 3) / 3) * 60000;
    end $f$;
  create table email_event_catalog (app text, event_key text, payload_schema jsonb, updated_at timestamptz);
  insert into email_event_catalog values ('carefind', 'order_status_update',
    '{"type":"object","properties":{"status":{"type":"string","maxLength":32}},"additionalProperties":false}', now());
  create table captured_emails (app text, event_key text, to_email text, payload jsonb, source_id uuid);
  create function enqueue_business_email_event(p_app text, p_event_key text, p_to_email text, p_payload jsonb, p_source_id uuid)
    returns uuid language sql as $f$ insert into captured_emails values (p_app, p_event_key, p_to_email, p_payload, p_source_id); select gen_random_uuid() $f$;
  create function enqueue_shop_order_status_email() returns trigger language plpgsql as $f$ begin return new; end $f$;
  create trigger trg_shop_order_status_history_email after insert on shop_order_status_history
    for each row execute function enqueue_shop_order_status_email();
`

const guest = ({ slug = 'kemi-pharmacy', items = [[L(1), 2]], customer = BUYER, fulfilment = PICKUP, key = `k-${Math.random().toString(36).slice(2, 12)}` } = {}) =>
  `select create_website_guest_order('${slug}', ${json(items.map(([listing_id, quantity, extra]) => ({ listing_id, quantity, ...extra })))}, ${json(customer)}, ${json(fulfilment)}, '${key}') r`

// As the server (the API's service-role client), in a transaction that is rolled back, then the checks as the owner.
async function server(sql, checks = []) {
  await h.db.exec('begin')
  try {
    await h.db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ role: 'service_role' })])
    await h.db.exec('set local role service_role')
    const out = []
    for (const s of [].concat(sql)) out.push((await h.db.query(s)).rows)
    await h.db.exec('reset role')
    const seen = []
    for (const c of checks) seen.push((await h.db.query(c)).rows)
    return { out, seen }
  } catch (e) {
    return { error: e.message }
  } finally {
    await h.db.exec('rollback')
  }
}

// The same, committed (for reads by other people); returns the function's jsonb.
async function serverCommit(sql) {
  await h.db.query('select set_config($1,$2,false)', ['request.jwt.claims', JSON.stringify({ role: 'service_role' })])
  await h.db.exec('set role service_role')
  try {
    return (await h.db.query(sql)).rows[0].r
  } finally {
    await h.db.exec('reset role')
    await h.db.query('select set_config($1,$2,false)', ['request.jwt.claims', ''])
  }
}
async function removeOrder(id) {
  const items = await h.all(`select product_id, quantity from shop_order_items where order_id = '${id}'`)
  for (const i of items) await h.db.exec(`update products set stock = stock + ${i.quantity} where id = '${i.product_id}'`)
  await h.db.exec(`delete from shop_order_guest_access where order_id = '${id}'; delete from shop_order_items where order_id = '${id}';
    delete from shop_order_status_history where order_id = '${id}'; delete from shop_payments where order_id = '${id}'; delete from shop_orders where id = '${id}'`)
}

beforeAll(async () => {
  h = await startDatabase([
    SHOP_SCHEMA,
    LIVE_SHAPES,
    ...publicationModel(),
    migration('carehub_20270335_business_websites.sql'),
    migration('carehub_20270336_website_commerce.sql'),
    migration('carehub_20270415_website_guest_checkout.sql'),
  ])
  await h.as(OWNER, `select save_website_draft('${BIZ}', 'pharmacy', 'kemi-pharmacy', ${json(SITE)}, null)`)
  await h.as(OWNER, `select publish_website('${BIZ}', 1)`)
  await publishAs(h, OWNER, L(1), 'both')
  await publishAs(h, OWNER, L(2), 'website')
  await publishAs(h, OWNER, L(4), 'both')
  siteId = (await h.one(`select id from business_websites where business_id = '${BIZ}'`)).id
})

describe('guest checkout on a business website', () => {
  it('creates a pickup order with no account, priced by the server, payable at once', async () => {
    const r = await server(guest({ items: [[L(1), 2], [L(2), 1]] }), [
      'select customer_id, source_channel, website_id, status, payment_status, subtotal_kobo, fulfilment_kobo, delivery_kobo, total_kobo, delivery_preference, customer_name, delivery_email, delivery_phone, delivery_address from shop_orders',
      `select stock from products where id in ('${P_PARA}', '${P_VITC}') order by name`,
      'select amount_kobo, status from shop_payments',
      'select reference, email, website_id from shop_order_guest_access',
      'select count(*)::int n from notifications',
      'select changed_by, note from shop_order_status_history',
    ])
    expect(r.error).toBeUndefined()
    const res = r.out[0][0].r
    expect(res).toMatchObject({ status: 'pending_payment', total_kobo: 280000, created: true })
    expect(res.reference).toMatch(/^WO-[A-F0-9]{20}$/)
    expect(r.seen[0][0]).toEqual({
      customer_id: null, source_channel: 'business_website', website_id: siteId, status: 'pending_payment', payment_status: 'pending',
      subtotal_kobo: 230000, fulfilment_kobo: 50000, delivery_kobo: 0, total_kobo: 280000, delivery_preference: 'pickup',
      customer_name: 'Ngozi Eze', delivery_email: 'ngozi@example.com', delivery_phone: '08031234567', delivery_address: null,
    })
    expect(r.seen[1]).toEqual([{ stock: 38 }, { stock: 2 }]) // Panadol 40 → 38, Vitamin C 3 → 2: reserved once
    expect(r.seen[2]).toEqual([{ amount_kobo: 280000, status: 'pending' }])
    expect(r.seen[3][0]).toEqual({ reference: res.reference, email: 'ngozi@example.com', website_id: siteId })
    expect(r.seen[4][0].n).toBe(0) // no in-app notification for a guest: nobody could read it
    expect(r.seen[5][0]).toEqual({ changed_by: null, note: 'Order created on the business website' })
  })

  it('home delivery waits for the seller\'s quote: no delivery charged, not payable yet', async () => {
    const r = await server(guest({ fulfilment: HOME }), ['select status, delivery_kobo, total_kobo, delivery_address, delivery_city, delivery_state, delivery_instructions from shop_orders'])
    expect(r.error).toBeUndefined()
    expect(r.seen[0][0]).toEqual({
      status: 'delivery_quote_pending', delivery_kobo: 0, total_kobo: 160000,
      delivery_address: '12 Allen Avenue', delivery_city: 'Ikeja', delivery_state: 'Lagos', delivery_instructions: 'Call on arrival',
    })
  })

  it('ignores any price the client sends: the catalogue price is charged', async () => {
    const r = await server(guest({ items: [[L(1), 1, { unit_price_kobo: 1, price_kobo: 1 }]] }), ['select unit_price_kobo from shop_order_items', 'select total_kobo from shop_orders'])
    expect(r.error).toBeUndefined()
    expect(r.seen[0][0].unit_price_kobo).toBe(55000)
    expect(r.seen[1][0].total_kobo).toBe(105000)
  })

  it('adds up repeated lines and refuses more than the shop can sell', async () => {
    const r = await server(guest({ items: [[L(2), 1], [L(2), 1]] }), ['select quantity from shop_order_items'])
    expect(r.seen[0]).toEqual([{ quantity: 2 }])
    expect((await server(guest({ items: [[L(2), 2], [L(2), 2]] }))).error).toMatch(/INSUFFICIENT_STOCK: Not enough Vitamin C/)
    expect((await server(guest({ items: [[L(1), 0]] }))).error).toMatch(/INVALID_CART/)
    expect((await server(guest({ items: [[L(1), 51]] }))).error).toMatch(/INVALID_CART/)
    expect((await server(guest({ items: [] }))).error).toMatch(/INVALID_CART/)
  })

  it('sells only this site\'s catalogue: never a prescription product, a CareFind-only or another business\'s listing', async () => {
    expect((await server(guest({ items: [[L(4), 1]] }))).error).toMatch(/ITEM_UNAVAILABLE/)
    expect((await server(guest({ items: [[L(9), 1]] }))).error).toMatch(/ITEM_UNAVAILABLE/)
    expect((await server(guest({ items: [[L(3), 1]] }))).error).toMatch(/ITEM_UNAVAILABLE/)
    await publishAs(h, OWNER, L(1), 'carefind')
    try {
      expect((await server(guest())).error).toMatch(/ITEM_UNAVAILABLE/)
    } finally {
      await publishAs(h, OWNER, L(1), 'both')
    }
  })

  it('needs a published website', async () => {
    expect((await server(guest({ slug: 'nope' }))).error).toMatch(/WEBSITE_UNAVAILABLE/)
    await h.as(OWNER, `select unpublish_website('${BIZ}')`)
    try {
      expect((await server(guest())).error).toMatch(/WEBSITE_UNAVAILABLE/)
    } finally {
      await h.as(OWNER, `select publish_website('${BIZ}', 1)`)
    }
  })

  it('validates the buyer\'s details', async () => {
    expect((await server(guest({ customer: { ...BUYER, name: 'N' } }))).error).toMatch(/INVALID_CUSTOMER: Enter your full name/)
    expect((await server(guest({ customer: { ...BUYER, email: 'not-an-email' } }))).error).toMatch(/INVALID_CUSTOMER: Enter a valid email/)
    expect((await server(guest({ customer: { ...BUYER, phone: '12' } }))).error).toMatch(/INVALID_CUSTOMER: Enter a valid phone/)
    expect((await server(guest({ fulfilment: { method: 'drone' } }))).error).toMatch(/INVALID_FULFILMENT/)
    expect((await server(guest({ fulfilment: { method: 'home', address: '12 Allen Avenue' } }))).error).toMatch(/INVALID_FULFILMENT: Enter the delivery address/)
    expect((await server(guest({ key: 'short' }))).error).toMatch(/INVALID_REQUEST/)
  })

  it('is idempotent on the checkout key: a double submit is one order and one stock take', async () => {
    const r = await server([guest({ key: 'same-key-123' }), guest({ key: 'same-key-123' })], [
      'select count(*)::int n from shop_orders', `select stock from products where id = '${P_PARA}'`, 'select count(*)::int n from shop_order_guest_access',
    ])
    expect(r.error).toBeUndefined()
    expect(r.out[1][0].r).toMatchObject({ order_id: r.out[0][0].r.order_id, reference: r.out[0][0].r.reference, created: false })
    expect(r.seen.map((s) => Object.values(s[0])[0])).toEqual([1, 38, 1])
    // someone else's details with the same key never reach that order
    const other = await server([guest({ key: 'same-key-456' }), guest({ key: 'same-key-456', customer: { ...BUYER, email: 'x@y.ng' } })])
    expect(other.error).toMatch(/already used/)
  })

  it('limits unpaid orders per email', async () => {
    const r = await server(Array.from({ length: 6 }, () => guest({ items: [[L(1), 1]] })))
    expect(r.error).toMatch(/RATE_LIMITED/)
    expect((await server(Array.from({ length: 5 }, () => guest({ items: [[L(1), 1]] })))).error).toBeUndefined()
  })
})

describe('who can create and read guest orders', () => {
  it('clients cannot create a guest order, read the access table or open an order page', async () => {
    for (const who of [null, CUSTOMER, OWNER]) {
      expect((await h.scenario(who, guest())).error).toMatch(/permission denied/)
      expect((await h.scenario(who, 'select * from shop_order_guest_access')).error).toMatch(/permission denied/)
      expect((await h.scenario(who, `select website_guest_order('WO-00000000000000000000', 'a@b.ng')`)).error).toMatch(/permission denied/)
      expect((await h.scenario(who, `select shop_order_segment('[]'::jsonb)`)).error).toMatch(/permission denied/)
    }
  })

  it('an account order still needs its customer: no NULL customer from a client, nor on CareFind even from the server', async () => {
    const items = json([{ ecommerce_product_id: L(1), quantity: 1, unit_price_kobo: 55000 }])
    const args = `null, '${BIZ}', ${items}, 55000, 2750, 50000, 0, 105000, null, null, null, '0803', 'a@b.ng', null, 'pickup', null, false, 'A', 'r-${Math.random()}', null`
    expect((await h.scenario(CUSTOMER, `select create_website_order('kemi-pharmacy', ${args})`)).error).toMatch(/Not authorized/)
    expect((await server(`select shop_create_order_core('carefind', null, ${args})`)).error).toMatch(/Not authorized/)
    expect((await server(`select shop_create_order_core('business_website', '${siteId}', ${args})`)).error).toBeUndefined()
    // and the table itself refuses a CareFind order without a customer
    expect((await server(`insert into shop_orders (order_ref, vendor_business_id, status, source_channel) values ('CF-1', '${BIZ}', 'pending_payment', 'carefind')`)).error)
      .toMatch(/shop_orders_guest_only_on_websites/)
  })

  it('the vendor sees the guest order; a signed-in customer and another business do not', async () => {
    const created = await serverCommit(guest({ key: 'visible-order-1' }))
    try {
      expect(await h.as(OWNER, `select id from shop_orders where id = '${created.order_id}'`)).toHaveLength(1)
      expect(await h.as(CUSTOMER, `select id from shop_orders where id = '${created.order_id}'`)).toHaveLength(0)
      expect(await h.as(STRANGER, `select id from shop_orders where id = '${created.order_id}'`)).toHaveLength(0)
    } finally {
      await removeOrder(created.order_id)
    }
  })
})

describe('the guest\'s order page', () => {
  const ref = '(select reference from shop_order_guest_access limit 1)'
  it('opens with the reference and the email it was placed with (any case or spacing)', async () => {
    const r = await server([guest({ items: [[L(1), 2]], fulfilment: HOME }), `select website_guest_order(lower(${ref}), ' NGOZI@example.com ') v`])
    expect(r.error).toBeUndefined()
    const v = r.out[1][0].v
    expect(v).toMatchObject({
      reference: r.out[0][0].r.reference, status: 'delivery_quote_pending', payment_status: 'pending', fulfilment: 'home',
      subtotal_kobo: 110000, fulfilment_kobo: 50000, delivery_kobo: 0, total_kobo: 160000, customer_name: 'Ngozi Eze',
      address: '12 Allen Avenue', business_name: expect.any(String), site_slug: 'kemi-pharmacy',
      items: [{ name: 'Panadol 500mg', quantity: 2, unit_price_kobo: 55000, line_total_kobo: 110000 }],
    })
  })

  it('a wrong email or an unknown reference gets nothing, and the two look the same', async () => {
    const r = await server([guest(),
      `select website_guest_order(${ref}, 'someone@else.ng') v`,
      `select website_guest_order('WO-00000000000000000000', 'ngozi@example.com') v`,
      `select website_guest_order((select order_ref from shop_orders limit 1), 'ngozi@example.com') v`])
    expect(r.error).toBeUndefined()
    expect([r.out[1][0].v, r.out[2][0].v, r.out[3][0].v]).toEqual([null, null, null])
  })
})

describe('what a guest order does to the rest of the platform', () => {
  it('a notification with no recipient is not stored; one with a recipient still is', async () => {
    const r = await server([
      `insert into notifications (recipient_id, type, message) values (null, 'shop_delivery_quoted', 'x')`,
      `insert into notifications (recipient_id, type, message) values ('${UID[CUSTOMER]}', 'shop_order_pending', 'y')`,
    ], ['select recipient_id, message from notifications'])
    expect(r.error).toBeUndefined()
    expect(r.seen[0]).toEqual([{ recipient_id: UID[CUSTOMER], message: 'y' }])
  })

  it('a status email for a guest order links to their order page on the website; an account order\'s does not', async () => {
    const r = await server([
      guest({ fulfilment: HOME }),
      `insert into shop_order_status_history (order_id, from_status, to_status) select id, 'delivery_quote_pending', 'pending_payment' from shop_orders`,
    ], ['select event_key, to_email, payload from captured_emails', 'select payload_schema from email_event_catalog'])
    expect(r.error).toBeUndefined()
    const [mail] = r.seen[0]
    expect(mail).toMatchObject({ event_key: 'order_status_update', to_email: 'ngozi@example.com' })
    expect(mail.payload).toMatchObject({ status: 'delivery_quoted', order_path: `/site/kemi-pharmacy/order-success/${r.out[0][0].r.reference}` })
    const pattern = new RegExp(r.seen[1][0].payload_schema.properties.order_path.pattern)
    expect(pattern.test(mail.payload.order_path)).toBe(true)

    const account = await server([
      `insert into shop_orders (order_ref, customer_id, vendor_business_id, status, delivery_email) values ('CF-777777', '${UID[CUSTOMER]}', '${BIZ}', 'delivery_quote_pending', 'ada@customer.ng')`,
      `insert into shop_order_status_history (order_id, from_status, to_status) select id, 'delivery_quote_pending', 'pending_payment' from shop_orders`,
    ], ['select payload from captured_emails'])
    expect(account.error).toBeUndefined()
    expect(account.seen[0][0].payload).not.toHaveProperty('order_path')
  })
})
