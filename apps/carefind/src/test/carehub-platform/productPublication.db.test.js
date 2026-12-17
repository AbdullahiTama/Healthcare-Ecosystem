// @vitest-environment node
// The live publication model on PGlite: carehub_20270332/_33 (production's carehub_20261214_product_publications and
// _publication_function_grants, captured unchanged) and carehub_20270334, which opens the website channel.
// product_publications is the single authority for where a listing is published; set_product_publication(uuid, text,
// boolean) is its only writer; status stays the listing's lifecycle for every channel. These tests pin production's
// behaviour first (so the capture is proven to be what the rest of the repository builds on), then the one change.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import {
  startDatabase, publicationModel, SHOP_SCHEMA, BIZ, OTHER, OWNER, MANAGER, PUBLISHER, CASHIER, NURSE, STRANGER, ADMIN,
  P_PARA, L,
} from './platformHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

let h
beforeAll(async () => {
  h = await startDatabase([SHOP_SCHEMA, ...publicationModel()])
})

const set = (listing, channel, on) => `select set_product_publication('${listing}', '${channel}', ${on}) r`
const activate = (listing) => `update ecommerce_products set status = 'Active', active_at = now() where id = '${listing}'`
const rows = (listing) =>
  `select channel, is_published from product_publications where ecommerce_product_id = '${listing}' order by channel`
const audit = (listing) =>
  `select action, actor_type, branch_id::text, metadata->>'channel' channel from audit_log
    where target_type = 'product_publication' and metadata->>'ecommerce_product_id' = '${listing}' order by created_at`
const anonShop = `select id::text from ecommerce_products order by id`
// what an anonymous CareFind visitor sees after the statements before it (same transaction): drop the signed-in role
// and claims first, or the tenant policy would still apply
const asAnon = ['reset role', `select set_config('request.jwt.claims', '', true)`, 'set local role anon', anonShop]

describe('the live model, as production has it (captured carehub_20261214)', () => {
  it('the backfill published every Active, complete listing of an approved store on CareFind, and nothing else', async () => {
    const all = await h.all(`select ecommerce_product_id::text id, channel, is_published from product_publications order by 1`)
    expect(all).toEqual([
      { id: L(1), channel: 'carefind', is_published: true },
      { id: L(9), channel: 'carefind', is_published: true },
    ])
  })

  it('CareFind shows a listing only while it is Active, sellable and published on CareFind', async () => {
    expect((await h.scenario(null, anonShop)).out[0]).toEqual([{ id: L(1) }, { id: L(9) }])
    const hidden = await h.scenario(OWNER, [set(L(1), 'carefind', false), ...asAnon])
    expect(hidden.error).toBeUndefined()
    expect(hidden.out.at(-1)).toEqual([{ id: L(9) }])
    // Paused keeps the publication row (intent) but the read hides it
    const paused = await h.scenario(OWNER, [`update ecommerce_products set status = 'Paused' where id = '${L(1)}'`, ...asAnon],
      [rows(L(1))])
    expect(paused.out.at(-1)).toEqual([{ id: L(9) }])
    expect(paused.seen[0]).toEqual([{ channel: 'carefind', is_published: true }])
  })

  it('publishing needs an Active, unrestricted, complete listing of an approved store', async () => {
    expect((await h.scenario(OWNER, set(L(2), 'carefind', true))).error).toMatch(/Activate this product before publishing/)
    expect((await h.scenario(OWNER, [activate(L(5)), set(L(5), 'carefind', true)])).error).toMatch(/at least one image/)
    expect((await h.scenario(OWNER, [activate(L(2)), `update ecommerce_products set is_restricted = true where id = '${L(2)}'`,
      set(L(2), 'carefind', true)])).error).toMatch(/Restricted products cannot be published/)
    await h.db.exec(`update ecommerce_applications set status = 'Suspended' where business_id = '${BIZ}'`)
    try {
      expect((await h.scenario(ADMIN, [set(L(1), 'carefind', false), set(L(1), 'carefind', true)])).error)
        .toMatch(/Online store approval is required/)
    } finally {
      await h.db.exec(`update ecommerce_applications set status = 'Approved' where business_id = '${BIZ}'`)
    }
    // unpublishing is always possible
    expect((await h.scenario(OWNER, set(L(5), 'website', false))).error).toBeUndefined()
  })

  it('who may publish is "Add products" (can_add_products): owner, Manager, a role with the switch, a platform admin', async () => {
    for (const who of [OWNER, MANAGER, PUBLISHER, ADMIN]) {
      expect((await h.scenario(who, [activate(L(2)), set(L(2), 'carefind', true)])).error, who).toBeUndefined()
    }
    for (const who of [CASHIER, NURSE, STRANGER]) {
      expect((await h.scenario(who, set(L(1), 'carefind', false))).error, who).toMatch(/Not authorized to manage product publication/)
    }
    expect((await h.scenario(null, set(L(1), 'carefind', false))).error).toMatch(/permission denied/)
  })

  it('product_publications is written only through the function: no API role may write it directly', async () => {
    expect((await h.scenario(OWNER, `insert into product_publications (business_id, ecommerce_product_id, channel, is_published)
      values ('${BIZ}', '${L(2)}', 'website', true)`)).error).toMatch(/permission denied/)
    expect((await h.scenario(OWNER, `update product_publications set is_published = false`)).error).toMatch(/permission denied/)
    expect((await h.scenario(OWNER, `delete from product_publications`)).error).toMatch(/permission denied/)
    // and the guard holds even for a direct write by the database owner
    await expect(h.db.exec(`insert into product_publications (business_id, ecommerce_product_id, channel, is_published)
      values ('${BIZ}', '${L(3)}', 'carefind', true)`)).rejects.toThrow(/Only Active products can be published/)
  })

  it('each change is audited once in audit_log, readable by the business only; a repeat is a no-op', async () => {
    const r = await h.scenario(PUBLISHER, [set(L(1), 'carefind', false), set(L(1), 'carefind', false), audit(L(1))])
    expect(r.error).toBeUndefined()
    expect(r.out[2]).toEqual([{ action: 'product.publication.unpublished', actor_type: 'staff', branch_id: BIZ, channel: 'carefind' }])
    const stranger = await h.scenario(STRANGER, `select count(*)::int n from audit_log where target_type = 'product_publication' and branch_id = '${BIZ}'`)
    expect(stranger.out[0][0].n).toBe(0)
  })

  it('a publication change never touches stock, price, images or the listing\'s details', async () => {
    const checks = [
      `select stock, price, name, description from products where id = '${P_PARA}'`,
      `select count(*)::int n from ecommerce_product_images where ecommerce_product_id = '${L(1)}'`,
      `select status, description, category, ecommerce_price_kobo, is_restricted from ecommerce_products where id = '${L(1)}'`,
    ]
    const before = await h.scenario(OWNER, 'select 1', checks)
    const after = await h.scenario(OWNER, [set(L(1), 'carefind', false), set(L(1), 'website', true), set(L(1), 'carefind', true),
      set(L(1), 'website', false)], checks)
    expect(after.error).toBeUndefined()
    expect(after.seen).toEqual(before.seen)
  })
})

describe('the website channel (carehub_20270334)', () => {
  it('is open: a website row is published exactly as a CareFind row, and audited', async () => {
    const r = await h.scenario(OWNER, [set(L(1), 'website', true), rows(L(1)), audit(L(1))])
    expect(r.error).toBeUndefined()
    expect(r.out[0][0].r).toMatchObject({ channel: 'website', is_published: true, business_id: BIZ })
    expect(r.out[1]).toEqual([{ channel: 'carefind', is_published: true }, { channel: 'website', is_published: true }])
    expect(r.out[2].at(-1)).toEqual({ action: 'product.publication.published', actor_type: 'owner', branch_id: BIZ, channel: 'website' })
  })

  it('keeps every live check for the website channel', async () => {
    expect((await h.scenario(OWNER, set(L(2), 'website', true))).error).toMatch(/Activate this product before publishing/)
    expect((await h.scenario(OWNER, [activate(L(5)), set(L(5), 'website', true)])).error).toMatch(/at least one image/)
    expect((await h.scenario(CASHIER, set(L(1), 'website', true))).error).toMatch(/Not authorized/)
    expect((await h.scenario(null, set(L(1), 'website', true))).error).toMatch(/permission denied/)
    expect((await h.scenario(OWNER, `select set_product_publication('${L(1)}', 'everywhere', true)`)).error).toMatch(/Invalid publication channel/)
  })

  it('a website-only listing stays off CareFind', async () => {
    const r = await h.scenario(OWNER, [set(L(1), 'carefind', false), set(L(1), 'website', true), ...asAnon])
    expect(r.error).toBeUndefined()
    expect(r.out.at(-1)).toEqual([{ id: L(9) }])
  })

  it('is the live function with only the Phase 1 gate removed: same signature, security and grants', async () => {
    const fns = await h.all(`select pg_get_function_identity_arguments(p.oid) args, p.prosecdef, p.proconfig::text cfg,
      p.prosrc like '%not available yet%' gated, has_function_privilege('anon', p.oid, 'EXECUTE') anon_exec,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') auth_exec
      from pg_proc p where p.proname = 'set_product_publication'`)
    expect(fns).toEqual([{ args: 'p_ecommerce_product_id uuid, p_channel text, p_is_published boolean', prosecdef: true,
      cfg: '{"search_path=public, pg_temp"}', gated: false, anon_exec: false, auth_exec: true }])
  })
})

describe('business isolation', () => {
  it('each business controls only its own listings', async () => {
    expect((await h.scenario(STRANGER, set(L(9), 'website', true))).error).toBeUndefined()
    expect((await h.scenario(OWNER, set(L(9), 'carefind', false))).error).toMatch(/Not authorized/)
    expect((await h.scenario(STRANGER, set(L(1), 'carefind', false))).error).toMatch(/Not authorized/)
    expect(OTHER).toBeTruthy()
  })
})
