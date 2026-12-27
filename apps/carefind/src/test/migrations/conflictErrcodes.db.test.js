// @vitest-environment node
// carehub_20270434_conflicts_are_not_retried (CODE_AUDIT A174).
//
// PostgREST re-runs a transaction that fails with 40001 (or 40P01) at once and without limit, so a function that raises
// one of them for a conflict that will not go away by itself loops until the database is starved. A conflict is raised
// with 'PT409' instead: PostgREST answers it once, as HTTP 409.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { startDatabase, migration, json, SHOP_SCHEMA, publicationModel, BIZ, OWNER, STRANGER } from '../carehub-platform/platformHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const FIX = 'carehub_20270434_conflicts_are_not_retried.sql'
const CONTENT = { about: { headline: 'Kemi', description: 'Open.' }, contact: { phone: '08030000001' } }
const save = (base) => `select save_website_draft('${BIZ}', 'pharmacy', 'kemi-pharmacy', ${json(CONTENT)}, ${base}) r`

// The bodies of the seven functions as their latest migration writes them, under stub names and without their tables:
// only the raising statement matters to the rewrite.
const sources = {
  save_purchase_order: 'carehub_20270419_purchase_orders_receiving.sql',
  change_treatment_programme: 'carehub_20270310_pharmacy_treatment_programmes.sql',
  change_medication: 'carehub_20270311_pharmacy_medications.sql',
  change_chronic_condition: 'carehub_20270312_pharmacy_chronic_care.sql',
  switch_operating_model: 'carehub_20270106_centralised_supply_takes_stock.sql',
}
const createStatement = (name) => {
  const sql = migration(sources[name])
  const start = sql.search(new RegExp(`create or replace function public\\.${name}\\(`, 'i'))
  const tag = sql.slice(start).match(/\bas\s+(\$\w*\$)/i)[1]
  const open = sql.indexOf(tag, start)
  return sql.slice(start, sql.indexOf(';', sql.indexOf(tag, open + tag.length)) + 1)
}

async function sqlstate(h, email, sql) {
  try { await h.as(email, sql) } catch (e) { return { code: e.code, message: e.message } }
  throw new Error('expected a refusal')
}
const describeFn = (h, name) => h.one(`select prosrc, proacl::text acl, prosecdef, proconfig::text cfg, proowner from pg_proc where proname = '${name}'`)

describe('conflict refusals are not retried by PostgREST', () => {
  let h
  let before
  beforeAll(async () => {
    h = await startDatabase([SHOP_SCHEMA, ...publicationModel(), migration('carehub_20270335_business_websites.sql')])
    await h.db.exec('set check_function_bodies = off')
    for (const name of Object.keys(sources)) await h.db.exec(createStatement(name))
    await h.db.exec(`create function handles_40001() returns int language plpgsql as $$
      begin return 1; exception when sqlstate '40001' then return 2; end $$`)
    await h.as(OWNER, save('null'))
    before = {}
    for (const n of [...Object.keys(sources), 'save_website_draft', 'publish_website', 'handles_40001']) before[n] = await describeFn(h, n)
    expect((await sqlstate(h, OWNER, save(99))).code).toBe('40001') // the bug this migration fixes
    await h.db.exec(migration(FIX))
  })

  it('a stale website save or publish is refused with PT409 and the same message', async () => {
    const stale = await sqlstate(h, OWNER, save(99))
    expect(stale).toEqual({ code: 'PT409', message: expect.stringMatching(/Someone else saved this website/) })
    const publish = await sqlstate(h, OWNER, `select publish_website('${BIZ}', 99)`)
    expect(publish).toEqual({ code: 'PT409', message: expect.stringMatching(/changed since this preview/) })
    expect((await h.one(`select draft_revision r from business_websites where business_id = '${BIZ}'`)).r).toBe(1)
  })

  it('a current save still works, and a stranger is still refused', async () => {
    expect((await h.scenario(OWNER, save(1))).out[0][0].r.draft_revision).toBe(2)
    expect((await h.scenario(STRANGER, save(1))).error).toMatch(/not allowed to manage/)
  })

  it('changes only the code: body, owner, grants, SECURITY DEFINER and search_path stay', async () => {
    for (const [name, was] of Object.entries(before)) {
      const now = await describeFn(h, name)
      const expected = name === 'handles_40001' ? was.prosrc : was.prosrc.replace(/(errcode\s*=\s*)'40001'/gi, "$1'PT409'")
      expect(now, name).toEqual({ ...was, prosrc: expected })
      if (name !== 'handles_40001') expect(now.prosrc, name).toMatch(/errcode\s*=\s*'PT409'/i)
    }
  })

  it('can be run again', async () => {
    await h.db.exec(migration(FIX))
    expect((await sqlstate(h, OWNER, save(99))).code).toBe('PT409')
  })

  it('refuses, changing nothing, when a function would still raise a retried code', async () => {
    await h.db.exec(`create function by_name() returns void language plpgsql as $$ begin raise exception 'x' using errcode = 'deadlock_detected'; end $$;
      create function by_code() returns void language plpgsql as $$ begin raise exception 'x' using errcode = '40001'; end $$;`)
    await expect(h.db.exec(migration(FIX))).rejects.toThrow(/by_name/)
    await h.db.exec('rollback')
    expect((await describeFn(h, 'by_code')).prosrc).toContain("'40001'")
    await h.db.exec('drop function by_name(); drop function by_code()')
  })
})

describe('no new migration raises a code PostgREST retries', () => {
  // Applied before the fix and repaired by it. Do not add to this list: raise 'PT409' instead.
  const REPAIRED = new Set([
    'carehub_20270102_importer_operating_models.sql', 'carehub_20270106_centralised_supply_takes_stock.sql',
    'carehub_20270310_pharmacy_treatment_programmes.sql', 'carehub_20270311_pharmacy_medications.sql',
    'carehub_20270312_pharmacy_chronic_care.sql', 'carehub_20270335_business_websites.sql',
    'carehub_20270419_purchase_orders_receiving.sql',
  ])
  const RAISES = /errcode\s*=\s*'(40001|40P01|serialization_failure|deadlock_detected)'|raise\s+(exception\s+)?(sqlstate\s+'(40001|40P01)'|serialization_failure|deadlock_detected)/i
  const dir = fileURLToPath(new URL('../../../../../supabase/migrations/', import.meta.url))
  const code = (sql) => sql.replace(/--.*$/gm, '')

  it('only the repaired migrations do', () => {
    const found = readdirSync(dir).filter((f) => f.endsWith('.sql') && f !== FIX && RAISES.test(code(readFileSync(dir + f, 'utf8'))))
    expect(new Set(found)).toEqual(REPAIRED)
  })
})
