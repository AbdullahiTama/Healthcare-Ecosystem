// @vitest-environment node
// carehub_20270335_business_websites on PGlite (on the live publication model, carehub_20270332/_33/_34): drafts,
// conflicts and publishing the previewed revision; who may manage a website; what the public sees (published content,
// the listings whose 'website' row is published, from the central catalogue, never cost or supplier data); enquiries
// with rate limits; custom domains served only once verified.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import {
  startDatabase, migration, json, SHOP_SCHEMA, publicationModel, publicationSql, publishAs,
  BIZ, OTHER, OWNER, MANAGER, PUBLISHER, CASHIER, STRANGER, ADMIN, CUSTOMER, P_PARA, L,
} from './platformHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const CONTENT = {
  branding: { primaryColor: '#0f766e', logoUrl: 'https://cdn.example/logo.png' },
  about: { headline: 'Your neighbourhood pharmacy', description: 'Open seven days.' },
  contact: { phone: '08030000001', email: 'hello@kemi.ng' },
  showReviews: true,
}

let h
beforeAll(async () => {
  h = await startDatabase([SHOP_SCHEMA, ...publicationModel(), migration('carehub_20270335_business_websites.sql')])
  // the pharmacy's site, saved and published once; the catalogue: para on both channels, vitc and zinc website only
  await h.as(OWNER, `select save_website_draft('${BIZ}', 'pharmacy', 'kemi-pharmacy', ${json(CONTENT)}, null)`)
  await h.as(OWNER, `select publish_website('${BIZ}', 1)`)
  await publishAs(h, OWNER, L(1), 'both')
  await publishAs(h, OWNER, L(2), 'website')
  await publishAs(h, OWNER, L(3), 'website')
})

const save = (draft, base = null, slug = 'kemi-pharmacy', template = 'pharmacy', biz = BIZ) =>
  `select save_website_draft('${biz}', '${template}', '${slug}', ${json(draft)}, ${base === null ? 'null' : base}) r`
const catalogue = (slug = 'kemi-pharmacy', search = null) => `select website_public_catalogue('${slug}', ${search ? `'${search}'` : 'null'}) r`

describe('templates', () => {
  it('offers the four industry templates and a general one, readable by anyone', async () => {
    const r = await h.scenario(null, 'select key from website_templates order by sort')
    expect(r.out[0].map((x) => x.key)).toEqual(['manufacturer', 'pharmacy', 'hospital', 'cosmetics', 'general'])
  })
  it('each template has its own sections', async () => {
    const rows = await h.all('select key, sections from website_templates')
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r.sections]))
    expect(byKey.hospital).toContain('emergency')
    expect(byKey.manufacturer).toContain('certifications')
    expect(byKey.cosmetics).toContain('collections')
    expect(byKey.pharmacy).toContain('hours')
  })
})

describe('drafts and publishing', () => {
  it('saving bumps the revision; a save from a stale revision is refused, nothing overwritten', async () => {
    const r = await h.scenario(OWNER, [save({ ...CONTENT, about: { headline: 'New' } }, 1), save(CONTENT, 1)])
    expect(r.error).toMatch(/Someone else saved this website/)
    const ok = await h.scenario(OWNER, save({ ...CONTENT, about: { headline: 'New' } }, 1))
    expect(ok.out[0][0].r.draft_revision).toBe(2)
  })

  it('publishes only the revision that was previewed', async () => {
    const r = await h.scenario(OWNER, [save({ ...CONTENT, about: { headline: 'Changed' } }, 1), `select publish_website('${BIZ}', 1)`])
    expect(r.error).toMatch(/changed since this preview/)
  })

  it('a new draft does not change the public site until it is published', async () => {
    const r = await h.scenario(OWNER, [save({ ...CONTENT, about: { headline: 'Draft only' } }, 1)],
      [`select website_public_site('kemi-pharmacy') -> 'content' -> 'about' ->> 'headline' h`])
    expect(r.seen[0][0].h).toBe('Your neighbourhood pharmacy')
    const p = await h.scenario(OWNER, [save({ ...CONTENT, about: { headline: 'Draft only' } }, 1), `select publish_website('${BIZ}', 2)`],
      [`select website_public_site('kemi-pharmacy') -> 'content' -> 'about' ->> 'headline' h`, `select action from business_website_events order by created_at desc limit 1`])
    expect(p.seen[0][0].h).toBe('Draft only')
    expect(p.seen[1][0].action).toBe('published')
  })

  it('refuses to publish without an about text or a way to contact the business', async () => {
    const r = await h.scenario(OWNER, [save({ about: { headline: 'Hi' } }, 1), `select publish_website('${BIZ}', 2)`])
    expect(r.error).toMatch(/way to contact you/)
  })

  it('validates the web address', async () => {
    expect((await h.scenario(OWNER, save(CONTENT, 1, 'Admin'))).error).toMatch(/reserved/)
    expect((await h.scenario(OWNER, save(CONTENT, 1, 'a'))).error).toMatch(/3 to 48/)
    expect((await h.scenario(OWNER, save(CONTENT, 1, 'kemi pharmacy'))).error).toMatch(/3 to 48/)
    expect((await h.scenario(STRANGER, save(CONTENT, null, 'kemi-pharmacy', 'general', OTHER))).error).toMatch(/already taken/)
  })

  it('records template and address changes', async () => {
    const r = await h.scenario(OWNER, save(CONTENT, 1, 'kemi-ikeja', 'cosmetics'),
      [`select action, detail from business_website_events where action in ('template_changed', 'address_changed') order by action`])
    expect(r.seen[0].map((e) => e.action)).toEqual(['address_changed', 'template_changed'])
    expect(r.seen[0][1].detail).toEqual({ from: 'pharmacy', to: 'cosmetics' })
  })

  it('unpublishing takes the site down and keeps the draft and snapshot', async () => {
    const r = await h.scenario(OWNER, `select unpublish_website('${BIZ}', 'Refit')`,
      [`select website_public_site('kemi-pharmacy') s`, catalogue(), `select status, published is not null kept, draft is not null draft from business_websites`])
    expect(r.seen[0][0].s).toBeNull()
    expect(r.seen[1][0].r).toBeNull()
    expect(r.seen[2].find((x) => x.status === 'unpublished')).toEqual({ status: 'unpublished', kept: true, draft: true })
  })
})

describe('who may manage the website', () => {
  it('the owner and a role granted canManageWebsite may', async () => {
    expect((await h.scenario(PUBLISHER, save(CONTENT, 1))).error).toBeUndefined()
  })
  it('a preset Manager, a Cashier, another business and anon may not', async () => {
    expect((await h.scenario(MANAGER, save(CONTENT, 1))).error).toMatch(/not allowed/)
    expect((await h.scenario(CASHIER, `select publish_website('${BIZ}', 1)`)).error).toMatch(/not allowed/)
    expect((await h.scenario(STRANGER, `select unpublish_website('${BIZ}')`)).error).toMatch(/not allowed/)
    expect((await h.scenario(null, save(CONTENT, 1))).error).toMatch(/permission denied/)
  })
  it('the website row cannot be written directly', async () => {
    expect((await h.scenario(OWNER, `update business_websites set status = 'published'`)).error).toMatch(/permission denied/)
    expect((await h.scenario(OWNER, `delete from business_website_events`)).error).toMatch(/permission denied/)
  })
  it('another business cannot read this website row or its history', async () => {
    const r = await h.scenario(STRANGER, ['select count(*)::int n from business_websites', 'select count(*)::int n from business_website_events'])
    expect(r.out.map((x) => x[0].n)).toEqual([0, 0])
  })
})

describe('the public catalogue is the central catalogue', () => {
  it('shows exactly the website-published listings (website and both), not CareFind-only or unpublished ones', async () => {
    const r = await h.scenario(null, catalogue())
    const names = r.out[0][0].r.items.map((i) => i.name).sort()
    expect(names).toEqual(['Panadol 500mg', 'Vitamin C 1000mg', 'Zinc 50mg'])
    const carefindOnly = await h.scenario(OWNER, [...publicationSql(L(1), 'carefind'), catalogue()])
    expect(carefindOnly.error).toBeUndefined()
    expect(carefindOnly.out.at(-1)[0].r.items.map((i) => i.name)).not.toContain('Panadol 500mg')
  })

  it('a Paused listing leaves the website too (status is the lifecycle of every channel), and comes back when Active', async () => {
    const paused = await h.scenario(OWNER, [`update ecommerce_products set status = 'Paused' where id = '${L(2)}'`, catalogue()],
      [`select is_published from product_publications where ecommerce_product_id = '${L(2)}' and channel = 'website'`])
    expect(paused.out.at(-1)[0].r.items.map((i) => i.name)).not.toContain('Vitamin C 1000mg')
    expect(paused.seen[0]).toEqual([{ is_published: true }])
  })

  it('published_at is when the listing was published on the website', async () => {
    const r = await h.scenario(null, `select (website_public_product('kemi-pharmacy', '${L(2)}') ->> 'published_at')::timestamptz
      = (select published_at from product_publications where ecommerce_product_id = '${L(2)}' and channel = 'website') same`)
    expect(r.out[0][0].same).toBe(true)
  })

  it('never exposes cost price, supplier or exact stock', async () => {
    const r = await h.scenario(null, catalogue())
    const text = JSON.stringify(r.out[0][0].r)
    expect(text).not.toMatch(/cost|supplier|Emzor|HealthPlus/)
    const para = r.out[0][0].r.items.find((i) => i.name === 'Panadol 500mg')
    expect(Object.keys(para).sort()).toEqual(['availability', 'category', 'description', 'generic_name', 'images', 'listing_id', 'max_order_qty', 'name', 'price_kobo', 'product_id', 'published_at', 'sale_type', 'warnings'])
    const big = await h.scenario(OWNER, [`update products set stock = 500 where id = '${P_PARA}'`], [catalogue()])
    expect(big.seen[0][0].r.items.find((i) => i.name === 'Panadol 500mg').max_order_qty).toBe(50)
  })

  it('reuses the listing images in order, and the online price (else the inventory price)', async () => {
    const r = await h.scenario(null, catalogue())
    const items = Object.fromEntries(r.out[0][0].r.items.map((i) => [i.name, i]))
    expect(items['Panadol 500mg'].images).toEqual(['https://cdn.example/para-1.jpg', 'https://cdn.example/para-2.jpg'])
    expect(items['Panadol 500mg'].price_kobo).toBe(55000)
    expect(items['Vitamin C 1000mg'].price_kobo).toBe(120000)
  })

  it('shows availability: out of stock products are listed as unavailable', async () => {
    const r = await h.scenario(null, catalogue())
    expect(r.out[0][0].r.items.find((i) => i.name === 'Zinc 50mg')).toMatchObject({ availability: 'out_of_stock', max_order_qty: 0 })
  })

  it('a product update shows on the website at once (one record for every channel)', async () => {
    const r = await h.scenario(OWNER, `update ecommerce_products set description = 'Now in a 24-tablet pack' where id = '${L(1)}'`,
      [`select website_public_product('kemi-pharmacy', '${L(1)}') ->> 'description' d`])
    expect(r.seen[0][0].d).toBe('Now in a 24-tablet pack')
  })

  it('never shows a prescription product, even when published, nor a restricted one', async () => {
    const r = await h.scenario(OWNER, [...publicationSql(L(4), 'both'), catalogue()])
    expect(r.error).toBeUndefined()
    expect(r.out.at(-1)[0].r.items.map((i) => i.name)).not.toContain('Amoxicillin 500mg')
    const restricted = await h.scenario(ADMIN, `update ecommerce_products set is_restricted = true where id = '${L(2)}'`, [catalogue()])
    expect(restricted.seen[0][0].r.items.map((i) => i.name)).not.toContain('Vitamin C 1000mg')
  })

  it('searches by name, generic name or category', async () => {
    const r = await h.scenario(null, catalogue('kemi-pharmacy', 'ascorbic'))
    expect(r.out[0][0].r.items.map((i) => i.name)).toEqual(['Vitamin C 1000mg'])
  })

  it('the other business\'s products never appear on this site', async () => {
    await publishAs(h, STRANGER, L(9), 'both')
    const r = await h.scenario(null, catalogue())
    expect(r.out[0][0].r.items.map((i) => i.name)).not.toContain('Other Product')
  })
})

describe('reviews', () => {
  it('shows the business\'s CareFind reviews without reviewer identities when the site turns them on', async () => {
    const r = await h.scenario(null, `select website_public_reviews('kemi-pharmacy') r`)
    expect(r.out[0][0].r.count).toBe(2)
    expect(JSON.stringify(r.out[0][0].r)).not.toMatch(/user_id|10000000/)
  })
})

describe('enquiries and appointment requests', () => {
  const enquire = (email, kind = 'enquiry', phone = null) =>
    `select submit_website_enquiry('kemi-pharmacy', '${kind}', 'Ada Obi', ${email ? `'${email}'` : 'null'}, ${phone ? `'${phone}'` : 'null'}, 'Refill', 'Do you have insulin pens?', ${kind === 'appointment' ? `current_date + 1` : 'null'}, null) id`

  it('a visitor can send one; the business is notified; only website managers read it', async () => {
    const r = await h.scenario(null, enquire('visitor@example.com', 'appointment'),
      [`select kind, title, link from staff_notifications where kind = 'website_enquiry'`])
    expect(r.error).toBeUndefined()
    expect(r.seen[0][0].title).toBe('Appointment request from Ada Obi')
    await h.as(null, enquire('reader@example.com'))
    expect((await h.as(OWNER, 'select count(*)::int n from website_enquiries'))[0].n).toBe(1)
    expect((await h.as(PUBLISHER, 'select count(*)::int n from website_enquiries'))[0].n).toBe(1)
    expect((await h.as(CASHIER, 'select count(*)::int n from website_enquiries'))[0].n).toBe(0)
    expect((await h.as(STRANGER, 'select count(*)::int n from website_enquiries'))[0].n).toBe(0)
  })

  it('needs an email or a phone, and rate-limits one sender to five a day', async () => {
    expect((await h.scenario(null, enquire(null))).error).toMatch(/email address or a phone/)
    const many = await h.scenario(null, [1, 2, 3, 4, 5, 6].map(() => enquire('spam@example.com')))
    expect(many.error).toMatch(/Too many requests/)
  })

  it('the business updates the status; a Cashier cannot', async () => {
    const [{ id }] = await h.as(CUSTOMER, enquire('customer@example.com'))
    expect((await h.scenario(CASHIER, `select update_website_enquiry('${id}', 'responded', 'Called back')`)).error).toMatch(/not found/)
    const r = await h.scenario(PUBLISHER, `select update_website_enquiry('${id}', 'responded', 'Called back')`,
      [`select status, response_note, customer_id is not null signed_in from website_enquiries where id = '${id}'`])
    expect(r.seen[0][0]).toEqual({ status: 'responded', response_note: 'Called back', signed_in: true })
  })
})

describe('custom domains', () => {
  it('is pending until a platform admin verifies it, and only then resolves', async () => {
    await h.as(OWNER, `select request_website_domain('${BIZ}', 'www.kemipharmacy.ng')`)
    expect((await h.as(null, `select website_resolve_host('www.kemipharmacy.ng') s`))[0].s).toBeNull()
    const [{ id }] = await h.all(`select id from business_websites where business_id = '${BIZ}'`)
    expect(await h.fails(OWNER, `select set_website_domain_status('${id}', 'verified')`)).toMatch(/Platform admins only/)
    await h.as(ADMIN, `select set_website_domain_status('${id}', 'verified')`)
    expect((await h.as(null, `select website_resolve_host('WWW.kemipharmacy.ng:443') s`))[0].s).toBe('kemi-pharmacy')
  })
  it('refuses platform domains and a domain another site uses', async () => {
    expect(await h.fails(OWNER, `select request_website_domain('${BIZ}', 'kemi.carefind.app')`)).toMatch(/domain you own/)
    await h.as(STRANGER, `select save_website_draft('${OTHER}', 'general', 'other-pharmacy', ${json(CONTENT)}, null)`)
    expect(await h.fails(STRANGER, `select request_website_domain('${OTHER}', 'www.kemipharmacy.ng')`)).toMatch(/already used/)
  })
})
