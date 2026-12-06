// @vitest-environment node
// Gifts on News articles through the real coin ledger (plan §6 Phase 4, decision D17). The payment migrations run in
// production order exactly as in src/test/payments/coinWriters.db.test.js, then the News migrations, ending with
// carefind_20270305_news_engagement, which redefines send_gift. After every scenario the books must balance:
// wallet = sum(ledger) and the running-balance chain is intact. Target rules (who may receive a gift on which story)
// are covered in newsEngagement.db.test.js.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createLegacyStubs } from '../payments/fixtures/legacyFunctions.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 180000 })
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const migration = (name) => read(`../../../../../supabase/migrations/${name}`)

let db
let n = 0
const uid = () => `00000000-0000-4000-8000-${(++n + 70000).toString(16).padStart(12, '0')}`
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0]
const bal = async (u) => Number((await one('select balance from wallets where user_id = $1', [u]))?.balance ?? 0)
const as = (u) => db.query(`select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.role','authenticated', false)`, [u || ''])
const booksBalance = async () => {
  expect((await db.query('select * from reconcile_coin_wallets()')).rows).toEqual([])
  expect((await db.query('select * from verify_coin_ledger_chain()')).rows).toEqual([])
}
const user = async (coins = 0, name = 'Member') => {
  const u = uid()
  await db.query('insert into auth.users (id) values ($1)', [u])
  await db.query('insert into profiles (id, full_name) values ($1, $2)', [u, name])
  if (coins) await db.query(`select _post_coin_entry($1, $2, 'topup', $3)`, [u, coins, `seed_${++n}`])
  return u
}
const EDITOR = 'e0000000-0000-4000-8000-0000000000e1'
const body = JSON.stringify([{ id: 't1', type: 'text', content: 'Hello world' }])
async function publishedStory(lead, coauthors = []) {
  await as(lead)
  const { id } = (await one(`select submit_news('Story ' || $1, null, $2, null, '0801', 'a@example.com', $3::uuid[]) r`, [++n, body, coauthors])).r
  await db.query("update news set created_at = created_at - interval '2 days' where id = $1", [id])
  await db.query(`select news_admin_review('${EDITOR}', $1, 'approve')`, [id])
  return id
}
const giftOnStory = async (from, to, coins, newsId) => {
  await as(from)
  return (await one(`select send_gift($1, $2, 'Star', '⭐', null, null, $3) r`, [to, coins, newsId])).r
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  `)
  // The payment chain, as in coinWriters.db.test.js.
  await db.exec(read('../payments/fixtures/liveSchemaSubset.sql'))
  await db.exec(migration('carefind_20261003_payment_intents_foundation.sql'))
  await db.exec(migration('carefind_20261004_settle_payment_intent.sql'))
  await db.exec(migration('carefind_20261005_coin_ledger.sql'))
  await createLegacyStubs(db)
  await db.exec(migration('carefind_20261005_coin_writers_use_ledger.sql'))
  await db.exec(migration('carefind_20261005_lock_wallets_to_ledger.sql'))
  await db.exec(migration('carefind_20261006_coin_paths_platform_fee.sql'))
  // Neighbouring live columns and tables the News migrations need (live shapes, 2026-12-05).
  await db.exec(`
    grant usage on schema auth to anon, authenticated, service_role;
    alter table profiles add column if not exists full_name text, add column if not exists display_name text,
      add column if not exists avatar_url text, add column if not exists is_verified boolean,
      add column if not exists verification_label text, add column if not exists specialty text;
    alter table notifications add column if not exists actor_id uuid, add column if not exists post_id uuid,
      add column if not exists read boolean default false;
    create table if not exists posts (id uuid primary key default gen_random_uuid(), user_id uuid, content text not null,
      created_at timestamptz default now(), post_type text default 'text', repost_of uuid, repost_count integer not null default 0);
    create table admin_users (id uuid primary key, auth_user_id uuid, role text, is_active boolean default true, role_id uuid);
    create table admin_role_permissions (role_id uuid primary key, permissions jsonb);
    create table admin_audit_log (id bigserial primary key, actor_admin_id uuid, action text not null, target_table text not null,
      target_id text, before jsonb, after jsonb, created_at timestamptz not null default now());
    create function get_admin_permissions(p_admin_id uuid) returns jsonb language sql security definer as
      $$ select case when (select role from admin_users where id = p_admin_id) = 'super_admin' then '{"news": true}'::jsonb else '{}'::jsonb end $$;
    insert into admin_users (id, role) values ('${EDITOR}', 'super_admin');
  `)
  await db.exec(migration('carefind_20270302_news_baseline.sql'))
  await db.exec(migration('carefind_20270303_news_editorial_workflow.sql'))
  await db.exec(migration('carefind_20270304_news_contributors.sql'))
  await db.exec(migration('carefind_20260816_news_reposts.sql'))
  await db.exec(migration('carefind_20270305_news_engagement.sql'))
}, 180000)

describe('send_gift on an article, through the ledger', () => {
  it('moves the coins from the reader to the chosen author as one transfer, linked to the story', async () => {
    const lead = await user(0, 'Joseph'), coauthor = await user(0, 'Daniel'), reader = await user(50, 'Mary')
    const id = await publishedStory(lead, [coauthor])
    expect(await giftOnStory(reader, coauthor, 20, id)).toBe('ok')
    expect(await bal(reader)).toBe(30)
    expect(await bal(coauthor)).toBe(20)
    const entries = (await db.query('select user_id, kind, delta, counterparty_id, meta from coin_ledger where reference = (select reference from coin_ledger where user_id = $1 order by id desc limit 1) order by id', [coauthor])).rows
    expect(entries.map((e) => [e.user_id, e.kind, e.delta])).toEqual([[reader, 'gift_sent', -20], [coauthor, 'gift_received', 20]])
    expect(entries[0].meta).toMatchObject({ news_id: id, post_id: null })
    expect(await one('select gift_count, gift_coins::int from news where id = $1', [id])).toEqual({ gift_count: 1, gift_coins: 20 })
    expect(Number((await one('select coins from gifts where news_id = $1', [id])).coins)).toBe(20)
    expect((await db.query("select type, amount::int from transactions where reference = (select reference from coin_ledger where user_id = $1 order by id desc limit 1) order by amount", [coauthor])).rows)
      .toEqual([{ type: 'gift_sent', amount: -20 }, { type: 'gift_received', amount: 20 }])
    await booksBalance()
  })

  it('refusals move nothing and record nothing: not enough coins, not an author', async () => {
    const lead = await user(0), reader = await user(5), stranger = await user(0)
    const id = await publishedStory(lead)
    expect(await giftOnStory(reader, lead, 6, id)).toBe('insufficient')
    expect(await giftOnStory(reader, stranger, 1, id)).toBe('not_an_author')
    expect(await bal(reader)).toBe(5)
    expect(await one('select gift_count, gift_coins::int from news where id = $1', [id])).toEqual({ gift_count: 0, gift_coins: 0 })
    expect((await one('select count(*)::int c from gifts where news_id = $1', [id])).c).toBe(0)
    await booksBalance()
  })

  it('gifts elsewhere (feed posts, people) still go through unchanged', async () => {
    const a = await user(10), b = await user()
    await as(a)
    expect((await one(`select send_gift($1, 4, 'rose', 'R', null, null) r`, [b])).r).toBe('ok')
    expect(await bal(a)).toBe(6)
    expect(await bal(b)).toBe(4)
    await booksBalance()
  })

  it('one send_gift, with no sender argument', async () => {
    const { rows } = await db.query(`select pg_get_function_identity_arguments(p.oid) a from pg_proc p where p.proname = 'send_gift'`)
    expect(rows).toHaveLength(1)
    expect(rows[0].a).not.toMatch(/sender/i)
    expect(rows[0].a).toMatch(/p_news_id uuid$/)
  })
})
