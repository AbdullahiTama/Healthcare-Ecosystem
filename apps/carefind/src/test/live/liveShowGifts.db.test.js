// @vitest-environment node
// Gifts in live shows through the real coin ledger (CODE_AUDIT A86, plan §6 Phase 6, carefind_20270307_live_show_gifts).
// The payment migrations run in production order as in newsGifts.db.test.js, then the News migrations, then this one.
// After every scenario the books must balance: wallet = sum(ledger) and the running-balance chain is intact.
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
const uid = () => `00000000-0000-4000-8000-${(++n + 90000).toString(16).padStart(12, '0')}`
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
  // The two live tables, as on the live project (2026-12-06), and the foreign keys gifts has there.
  await db.exec(`
    create table live_shows (id uuid primary key default gen_random_uuid(), host_id uuid references profiles(id) on delete set null,
      guest_id uuid references profiles(id) on delete set null, title text, status text, started_at timestamptz, ended_at timestamptz,
      is_platform boolean, scheduled_at timestamptz, trailer_url text);
    create table live_sessions (id uuid primary key default gen_random_uuid(), host_id uuid, topic text, status text,
      created_at timestamptz default now());
    alter table gifts add constraint gifts_post_id_fkey foreign key (post_id) references posts(id) on delete set null,
      add constraint gifts_live_session_id_fkey foreign key (live_session_id) references live_sessions(id) on delete set null;
    grant select on live_shows, live_sessions to anon, authenticated;
  `)
  await db.exec(migration('carefind_20270307_live_show_gifts.sql'))
}, 180000)

const show = async (host, guest = null, status = 'ended') =>
  (await one('insert into live_shows (host_id, guest_id, title, status) values ($1, $2, $3, $4) returning id', [host, guest, 'Ask a pharmacist', status])).id
// The call LiveShow makes: named arguments, the show as its only target.
const giftInShow = async (from, to, coins, showId, extra = '') => {
  await as(from)
  return (await one(`select send_gift(p_recipient => $1, p_coins => $2, p_gift_type => 'Star', p_gift_emoji => '⭐', p_live_show_id => $3${extra}) r`, [to, coins, showId])).r
}

describe('send_gift in a live show, through the ledger', () => {
  it('moves the coins from the viewer to the host as one transfer, linked to the show', async () => {
    const host = await user(0, 'Host'), viewer = await user(50, 'Viewer')
    const id = await show(host)
    expect(await giftInShow(viewer, host, 20, id)).toBe('ok')
    expect(await bal(viewer)).toBe(30)
    expect(await bal(host)).toBe(20)
    const ref = (await one('select reference from coin_ledger where user_id = $1 order by id desc limit 1', [host])).reference
    const entries = (await db.query('select user_id, kind, delta, meta from coin_ledger where reference = $1 order by id', [ref])).rows
    expect(entries.map((e) => [e.user_id, e.kind, e.delta])).toEqual([[viewer, 'gift_sent', -20], [host, 'gift_received', 20]])
    expect(entries[0].meta).toMatchObject({ live_show_id: id, post_id: null, news_id: null, live_session_id: null })
    expect(await one('select sender_id, recipient_id, live_show_id, post_id, coins::int from gifts where live_show_id = $1', [id]))
      .toEqual({ sender_id: viewer, recipient_id: host, live_show_id: id, post_id: null, coins: 20 })
    expect((await db.query('select type, amount::int from transactions where reference = $1 order by amount', [ref])).rows)
      .toEqual([{ type: 'gift_sent', amount: -20 }, { type: 'gift_received', amount: 20 }])
    await booksBalance()
  })

  it('the guest can receive one too, whatever the show\'s status', async () => {
    const host = await user(0), guest = await user(0), viewer = await user(10)
    const id = await show(host, guest, 'scheduled')
    expect(await giftInShow(viewer, guest, 3, id)).toBe('ok')
    expect(await bal(guest)).toBe(3)
    await booksBalance()
  })

  it('refusals move nothing and record nothing', async () => {
    const host = await user(0), viewer = await user(5), stranger = await user(0)
    const id = await show(host)
    const story = (await one(`insert into posts (user_id, content) values ($1, 'p') returning id`, [host])).id
    const session = (await one(`insert into live_sessions (host_id, topic) values ($1, 't') returning id`, [host])).id
    expect(await giftInShow(viewer, stranger, 1, id)).toBe('not_a_host')
    expect(await giftInShow(viewer, host, 1, '00000000-0000-4000-8000-0000000000ff')).toBe('show_not_found')
    expect(await giftInShow(viewer, host, 1, id, `, p_post_id => '${story}'`)).toBe('invalid_target')
    expect(await giftInShow(viewer, host, 1, id, `, p_live_session_id => '${session}'`)).toBe('invalid_target')
    expect(await giftInShow(viewer, host, 1, id, `, p_news_id => '${story}'`)).toBe('invalid_target')
    expect(await giftInShow(viewer, host, 6, id)).toBe('insufficient')
    expect(await giftInShow(host, host, 1, id)).toBe('self')
    expect(await bal(viewer)).toBe(5)
    expect((await one('select count(*)::int c from gifts where live_show_id = $1', [id])).c).toBe(0)
    await booksBalance()
  })

  it('every earlier call still resolves: six positional arguments, live sessions, articles', async () => {
    const a = await user(30), b = await user()
    await as(a)
    expect((await one(`select send_gift($1, 4, 'rose', 'R', null, null) r`, [b])).r).toBe('ok')
    const session = (await one(`insert into live_sessions (host_id, topic) values ($1, 't') returning id`, [b])).id
    expect((await one(`select send_gift(p_recipient => $1, p_coins => 2, p_gift_type => 'Star', p_gift_emoji => 'S', p_live_session_id => $2) r`, [b, session])).r).toBe('ok')
    const lead = await user(0)
    await as(lead)
    const { id: storyId } = (await one(`select submit_news('Story ' || $1, null, $2, null, '0801', 'a@example.com') r`, [++n, JSON.stringify([{ id: 't', type: 'text', content: 'Hello world' }])])).r
    await db.query("update news set created_at = created_at - interval '2 days' where id = $1", [storyId])
    await db.query(`select news_admin_review('${EDITOR}', $1, 'approve')`, [storyId])
    await as(a)
    expect((await one(`select send_gift($1, 3, 'Star', 'S', null, null, $2) r`, [lead, storyId])).r).toBe('ok')
    expect(await bal(a)).toBe(21)
    expect((await one('select gift_count from news where id = $1', [storyId])).gift_count).toBe(1)
    await booksBalance()
  })

  it('gifts stay append-only; deleting a show keeps its gifts and clears their link', async () => {
    const host = await user(0), viewer = await user(10)
    const id = await show(host)
    expect(await giftInShow(viewer, host, 2, id)).toBe('ok')
    const giftId = (await one('select id from gifts where live_show_id = $1', [id])).id
    await expect(db.query('update gifts set coins = 999 where id = $1', [giftId])).rejects.toThrow(/append-only/)
    await db.query('delete from live_shows where id = $1', [id])
    expect(await one('select live_show_id, coins::int from gifts where id = $1', [giftId])).toEqual({ live_show_id: null, coins: 2 })
    await booksBalance()
  })

  it('one send_gift, ending with p_live_show_id; members may call it, anonymous visitors may not; the link is readable', async () => {
    const { rows } = await db.query(`select pg_get_function_identity_arguments(p.oid) a, p.oid from pg_proc p where p.proname = 'send_gift'`)
    expect(rows).toHaveLength(1)
    expect(rows[0].a).toMatch(/p_news_id uuid, p_live_show_id uuid$/)
    const can = async (role) => (await one(`select has_function_privilege($1, $2::oid, 'execute') ok`, [role, rows[0].oid])).ok
    expect(await can('authenticated')).toBe(true)
    expect(await can('anon')).toBe(false)
    expect((await one(`select has_column_privilege('anon', 'gifts', 'live_show_id', 'select') ok`)).ok).toBe(true)
  })
})
