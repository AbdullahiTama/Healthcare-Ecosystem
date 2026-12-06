// @vitest-environment node
// carefind_20270308_news_hero_alt on PGlite (plan §6 Phase 6, step 6e; CODE_AUDIT A89). Runs the baseline, the editorial
// workflow, the contributors migration, the SEO migration and this one unchanged, over the neighbouring tables the SEO
// test uses (live shapes read 2026-12-04/05). Each check runs as anon, a signed-in member or the service role inside a
// rolled-back transaction, unless it sets up data for the checks after it.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const read = (name) => readFileSync(fileURLToPath(new URL(`../../../../../supabase/migrations/${name}`, import.meta.url)), 'utf8')
const BASELINE = read('carefind_20270302_news_baseline.sql')
const WORKFLOW = read('carefind_20270303_news_editorial_workflow.sql')
const CONTRIBUTORS = read('carefind_20270304_news_contributors.sql')
const SEO = read('carefind_20270306_news_seo.sql')
const HERO_ALT = read('carefind_20270308_news_hero_alt.sql')

const LEAD = '10000000-0000-4000-8000-000000000001'
const DANIEL = '20000000-0000-4000-8000-000000000002'
const MARY = '30000000-0000-4000-8000-000000000003'
const OUTSIDER = '40000000-0000-4000-8000-000000000004'
const NAMELESS = '50000000-0000-4000-8000-000000000005'
const PERCENT = '60000000-0000-4000-8000-000000000006'
const EDITOR_AUTH = '70000000-0000-4000-8000-000000000007'
const EDITOR = '80000000-0000-4000-8000-000000000008'    // admin_users.id, super_admin
const SHOP_ADMIN = '90000000-0000-4000-8000-000000000009' // admin_users.id, role without News

const body = () => JSON.stringify([{ id: 't1', type: 'text', content: 'Hello world' }])
const HOST = 'https://szdybxmgmhndoytqanfb.supabase.co/storage/v1/object/public/news-images/'
const HERO = `${HOST}${LEAD}/1733330000000-ab12cd.jpg`
const HERO_2 = `${HOST}${LEAD}/1733330000001-ef34gh.jpg`
const ALT = 'A nurse takes a blood sample from a child at a Kano clinic'

let db
async function as(who, sql, params = [], { keep = false } = {}) {
  await db.exec('begin')
  try {
    if (who === 'anon') {
      await db.exec('set local role anon')
    } else if (who === 'service') {
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ role: 'service_role' })])
      await db.exec('set local role service_role')
    } else {
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: who, role: 'authenticated' })])
      await db.exec('set local role authenticated')
    }
    const rows = (await db.query(sql, params)).rows
    await db.exec(keep ? 'commit' : 'rollback')
    return { rows }
  } catch (e) {
    await db.exec('rollback')
    return { error: e.message }
  }
}

let headlineNo = 0
const submit = (who, { hero = null, alt } = {}, opts) => {
  const args = [`Clinic opens in Kano ${++headlineNo}`, 'Summary', body(), hero, '08012345678', 'a@example.com', []]
  return alt === undefined
    ? as(who, 'select submit_news($1, $2, $3, $4, $5, $6, $7::uuid[]) as r', args, opts)
    : as(who, 'select submit_news($1, $2, $3, $4, $5, $6, $7::uuid[], $8) as r', [...args, alt], opts)
}
const editMine = (who, id, version, { headline, hero = null, alt } = {}, opts) => {
  const args = [id, version, headline, 'Summary', body(), hero, '08012345678', 'a@example.com', null]
  return alt === undefined
    ? as(who, 'select update_my_news($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid[]) as r', args, opts)
    : as(who, 'select update_my_news($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid[], $10) as r', [...args, alt], opts)
}
const review = (adminId, id, action, fields = {}, reason = null, version = null, opts) =>
  as('service', 'select news_admin_review($1, $2, $3, $4::jsonb, $5, $6) as r', [adminId, id, action, JSON.stringify(fields), reason, version], opts)
const story = async (id) => (await db.query('select * from news where id = $1', [id])).rows[0]
const revisions = async (id) => (await db.query('select kind, version, hero_image_url, hero_image_alt from news_revisions where news_id = $1 order by version, created_at', [id])).rows
const age = (id) => db.query("update news set created_at = created_at - interval '2 days' where id = $1", [id])

async function kept(fields) {
  const { rows, error } = await submit(LEAD, fields, { keep: true })
  if (error) throw new Error(error)
  await age(rows[0].r.id)
  return (await story(rows[0].r.id))
}
// A story from before this migration: a main image and no description (written directly, as the 20270304 functions did).
async function olderStory() {
  const s = await kept({})
  await db.query('update news set hero_image_url = $2, hero_image_alt = null where id = $1', [s.id, HERO])
  return story(s.id)
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub','')::uuid $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on all functions in schema auth to anon, authenticated, service_role;

    create table profiles (id uuid primary key, full_name text, display_name text, avatar_url text, is_verified boolean,
      verification_label text, specialty text, phone text);
    create table businesses (id uuid primary key, name text);
    create table admin_users (id uuid primary key, auth_user_id uuid, email text, full_name text, role text, is_active boolean default true, role_id uuid);
    create table admin_role_permissions (role_id uuid primary key, permissions jsonb);
    create table notifications (id uuid primary key default gen_random_uuid(), recipient_id uuid references profiles(id) on delete cascade,
      actor_id uuid references profiles(id) on delete set null, type text, message text, link text, post_id uuid, read boolean default false,
      created_at timestamptz default now());
    create table admin_audit_log (id bigserial primary key, actor_admin_id uuid, action text not null, target_table text not null,
      target_id text, before jsonb, after jsonb, ip text, ua text, created_at timestamptz not null default now());

    -- Live definition, verbatim (2026-12-04).
    CREATE OR REPLACE FUNCTION public.get_admin_permissions(p_admin_id uuid)
     RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
    AS $function$
    DECLARE v_role text; v_role_id uuid; v_perms jsonb;
    BEGIN
      SELECT role, role_id INTO v_role, v_role_id FROM admin_users WHERE id = p_admin_id;
      IF v_role = 'super_admin' THEN
        RETURN '{"overview":true,"news":true,"shop":true}'::jsonb;
      END IF;
      IF v_role_id IS NOT NULL THEN
        SELECT permissions INTO v_perms FROM admin_role_permissions WHERE role_id = v_role_id;
        IF v_perms IS NOT NULL THEN RETURN v_perms; END IF;
      END IF;
      RETURN '{}'::jsonb;
    END;
    $function$;

    insert into profiles (id, full_name, display_name, avatar_url, is_verified, verification_label, specialty, phone) values
      ('${LEAD}', 'Joseph Bello', 'joseph', null, true, 'Pharmacist', 'Pharmacy', '0800000001'),
      ('${DANIEL}', 'Daniel Okafor', 'dan', 'https://example.org/d.jpg', true, 'Doctor', 'Paediatrics', '0800000002'),
      ('${MARY}', 'Mary Eze', null, null, false, null, null, '0800000003'),
      ('${OUTSIDER}', 'Olu Outsider', null, null, false, null, null, null),
      ('${NAMELESS}', null, '  ', null, false, null, null, null),
      ('${PERCENT}', 'Percent 100% Pure_Name', null, null, false, null, null, null),
      ('${EDITOR_AUTH}', 'Editor', null, null, false, null, null, null);
    insert into admin_role_permissions values ('a0000000-0000-4000-8000-00000000000a', '{"shop": true}');
    insert into admin_users (id, auth_user_id, role, is_active, role_id) values
      ('${EDITOR}', '${EDITOR_AUTH}', 'super_admin', true, null),
      ('${SHOP_ADMIN}', 'b0000000-0000-4000-8000-00000000000b', 'staff', true, 'a0000000-0000-4000-8000-00000000000a');
    -- Live table privileges on profiles (every privilege for client roles; RLS "Anyone can read profiles").
    alter table profiles enable row level security;
    create policy "Anyone can read profiles" on profiles for select using (true);
    grant all on profiles to anon, authenticated, service_role;
  `)
  await db.exec(BASELINE)
  await db.exec('grant all on news, news_reactions, news_comments, saved_news to anon, authenticated, service_role;')
  await db.exec(WORKFLOW)
  await db.exec(CONTRIBUTORS)
  await db.exec(SEO)
  await db.exec(HERO_ALT)
})

const ALT_NEEDED = /Describe the main image for readers who cannot see it/
const ALT_TOO_LONG = /too long \(250 characters at most\)/

describe('writers submit a story (submit_news)', () => {
  it('a main image needs a description; without one nothing is saved', async () => {
    for (const alt of [undefined, null, '', '   \t ']) {
      expect((await submit(LEAD, { hero: HERO, alt })).error).toMatch(ALT_NEEDED)
    }
    expect((await submit(LEAD, { hero: HERO, alt: 'x'.repeat(251) })).error).toMatch(ALT_TOO_LONG)
  })

  it('the description is saved cleaned (runs of spaces, tabs and line breaks become one space)', async () => {
    const s = await kept({ hero: HERO, alt: `  A nurse takes\na blood   sample\tfrom a child  ` })
    expect(s.hero_image_alt).toBe('A nurse takes a blood sample from a child')
    const s250 = await kept({ hero: HERO, alt: 'y'.repeat(250) })
    expect(s250.hero_image_alt).toHaveLength(250)
  })

  it('a story without a main image needs none, and a description sent without an image is dropped', async () => {
    expect((await kept({})).hero_image_alt).toBeNull()
    expect((await kept({ alt: ALT })).hero_image_alt).toBeNull()
  })

  it('the first revision records the description', async () => {
    const s = await kept({ hero: HERO, alt: ALT })
    expect(await revisions(s.id)).toEqual([{ kind: 'submitted', version: 1, hero_image_url: HERO, hero_image_alt: ALT }])
  })

  it('the earlier seven-argument call still resolves (stories without a main image)', async () => {
    const { error } = await submit(LEAD, {})
    expect(error).toBeUndefined()
  })
})

describe('writers edit their story (update_my_news)', () => {
  it('changing only the description is a new version and a revision', async () => {
    const s = await kept({ hero: HERO, alt: ALT })
    const { rows, error } = await editMine(LEAD, s.id, 1, { headline: s.headline, hero: HERO, alt: 'A nurse and a child at a Kano clinic' }, { keep: true })
    expect(error).toBeUndefined()
    expect(rows[0].r.content_version).toBe(2)
    const after = await story(s.id)
    expect(after.hero_image_alt).toBe('A nurse and a child at a Kano clinic')
    expect((await revisions(s.id)).map((r) => [r.kind, r.version, r.hero_image_alt]))
      .toEqual([['submitted', 1, ALT], ['author_edit', 2, 'A nurse and a child at a Kano clinic']])
  })

  it('saving with the same description changes nothing about the image (no new version from it)', async () => {
    const s = await kept({ hero: HERO, alt: ALT })
    const { rows } = await editMine(LEAD, s.id, 1, { headline: s.headline, hero: HERO, alt: `  ${ALT} ` })
    expect(rows[0].r.content_version).toBe(1)
  })

  it('a new main image needs a description', async () => {
    const s = await kept({ hero: HERO, alt: ALT })
    expect((await editMine(LEAD, s.id, 1, { headline: s.headline, hero: HERO_2, alt: null })).error).toMatch(ALT_NEEDED)
    expect((await editMine(LEAD, s.id, 1, { headline: s.headline, hero: HERO_2 })).error).toMatch(ALT_NEEDED)
    const ok = await editMine(LEAD, s.id, 1, { headline: s.headline, hero: HERO_2, alt: 'A new photo of the clinic' })
    expect(ok.error).toBeUndefined()
  })

  it('a description cannot be removed while the image stays, or made too long', async () => {
    const s = await kept({ hero: HERO, alt: ALT })
    expect((await editMine(LEAD, s.id, 1, { headline: s.headline, hero: HERO, alt: '' })).error).toMatch(ALT_NEEDED)
    expect((await editMine(LEAD, s.id, 1, { headline: s.headline, hero: HERO, alt: 'z'.repeat(251) })).error).toMatch(ALT_TOO_LONG)
  })

  it('removing the main image removes its description', async () => {
    const s = await kept({ hero: HERO, alt: ALT })
    const { error } = await editMine(LEAD, s.id, 1, { headline: s.headline, hero: null, alt: ALT }, { keep: true })
    expect(error).toBeUndefined()
    const after = await story(s.id)
    expect([after.hero_image_url, after.hero_image_alt]).toEqual([null, null])
  })

  it('a story from before the description existed keeps working while its image is unchanged', async () => {
    const s = await olderStory()
    // The earlier nine-argument call (the deployed composer's): image unchanged, no description.
    const old = await editMine(LEAD, s.id, s.content_version, { headline: 'A new headline for it', hero: HERO })
    expect(old.error).toBeUndefined()
    // The new call with no description, same image: also fine.
    const neu = await editMine(LEAD, s.id, s.content_version, { headline: 'A new headline for it', hero: HERO, alt: null })
    expect(neu.error).toBeUndefined()
    // Adding a description to it is a change and is accepted.
    const add = await editMine(LEAD, s.id, s.content_version, { headline: s.headline, hero: HERO, alt: ALT })
    expect(add.error).toBeUndefined()
  })

  it('get_my_news_draft returns the description', async () => {
    const s = await kept({ hero: HERO, alt: ALT })
    const { rows } = await as(LEAD, 'select get_my_news_draft($1) as r', [s.id])
    expect(rows[0].r).toMatchObject({ hero_image_url: HERO, hero_image_alt: ALT })
  })
})

describe('editors (news_admin_review)', () => {
  it('can set or change the description; it is a new version, a revision and an audit row', async () => {
    const s = await olderStory()
    const { rows, error } = await review(EDITOR, s.id, 'save', { hero_image_alt: `  ${ALT}  ` }, null, s.content_version, { keep: true })
    expect(error).toBeUndefined()
    expect(rows[0].r).toMatchObject({ hero_image_alt: ALT, content_version: s.content_version + 1 })
    const revs = await revisions(s.id)
    expect(revs.at(-1)).toMatchObject({ kind: 'admin_edit', hero_image_alt: ALT })
    const audit = await db.query("select after from admin_audit_log where target_id = $1 order by id desc limit 1", [s.id])
    expect(audit.rows[0].after.fields).toContain('hero_image_alt')
  })

  it('a main image must end up with a description: added without one, or with its description cleared, is refused', async () => {
    const older = await olderStory()
    expect((await review(EDITOR, older.id, 'save', { hero_image_url: HERO_2 })).error).toMatch(ALT_NEEDED)
    const s = await kept({ hero: HERO, alt: ALT })
    expect((await review(EDITOR, s.id, 'save', { hero_image_url: HERO_2, hero_image_alt: '' })).error).toMatch(ALT_NEEDED)
    expect((await review(EDITOR, s.id, 'save', { hero_image_alt: null })).error).toMatch(ALT_NEEDED)
    expect((await review(EDITOR, s.id, 'save', { hero_image_alt: 'q'.repeat(251) })).error).toMatch(ALT_TOO_LONG)
    expect((await review(EDITOR, s.id, 'save', { hero_image_url: HERO_2, hero_image_alt: 'The clinic from outside' })).error).toBeUndefined()
  })

  it('a replaced image keeps the description it had unless one is sent (the database cannot tell whether it still fits; the forms clear it)', async () => {
    const s = await kept({ hero: HERO, alt: ALT })
    const { rows, error } = await review(EDITOR, s.id, 'save', { hero_image_url: HERO_2 })
    expect(error).toBeUndefined()
    expect(rows[0].r).toMatchObject({ hero_image_url: HERO_2, hero_image_alt: ALT })
  })

  it('a story from before the description existed can still be approved or edited elsewhere without one', async () => {
    const s = await olderStory()
    expect((await review(EDITOR, s.id, 'save', { headline: 'An editor’s better headline' })).error).toBeUndefined()
    // The same image sent back unchanged (a form that sends every field) is not a change.
    expect((await review(EDITOR, s.id, 'save', { headline: 'A second better headline', hero_image_url: HERO, hero_image_alt: null })).error).toBeUndefined()
    expect((await review(EDITOR, s.id, 'approve')).error).toBeUndefined()
  })

  it('refuses a description that is not text', async () => {
    const s = await kept({ hero: HERO, alt: ALT })
    expect((await review(EDITOR, s.id, 'save', { hero_image_alt: 5 })).error).toMatch(/hero_image_alt must be text/)
    expect((await review(EDITOR, s.id, 'save', { hero_image_alt: ['a'] })).error).toMatch(/hero_image_alt must be text/)
  })
})

describe('the column', () => {
  it('is readable on a published story by anyone', async () => {
    const s = await kept({ hero: HERO, alt: ALT })
    await review(EDITOR, s.id, 'approve', {}, null, null, { keep: true })
    const { rows } = await as('anon', 'select hero_image_alt from news where id = $1', [s.id])
    expect(rows).toEqual([{ hero_image_alt: ALT }])
  })

  it('cannot be written by clients directly', async () => {
    const s = await kept({ hero: HERO, alt: ALT })
    for (const who of ['anon', LEAD, OUTSIDER]) {
      expect((await as(who, 'update news set hero_image_alt = $2 where id = $1', [s.id, 'Something else'])).error).toMatch(/permission denied/)
    }
    const insert = await as(LEAD, `insert into news (headline, body, hero_image_url, hero_image_alt, author_id, contact_phone, contact_email, status)
      values ('A brand new story', $1, $2, 'Described', $3, '0801', 'a@example.com', 'pending')`, [body(), HERO, LEAD])
    expect(insert.error).toMatch(/permission denied/)
  })

  it('the deployed app’s direct insert, with a main image and no description, still works (A48)', async () => {
    const { error } = await as(LEAD, `insert into news (headline, subtitle, body, hero_image_url, author_id, contact_phone, contact_email, status)
      values ('Deployed app story', null, $1, $2, $3, '080', 'a@example.com', 'pending')`, [body(), `${HOST}news-${LEAD}-1751500000000.jpg`, LEAD])
    expect(error).toBeUndefined()
  })

  it('the table refuses an uncleaned, empty or too long description whatever writes it (CHECK)', async () => {
    const s = await kept({ hero: HERO, alt: ALT })
    // The guard cleans what it is given, so only a write that skips it (triggers off) reaches the CHECK.
    await db.exec('begin')
    try {
      await db.exec('alter table news disable trigger user')
      for (const bad of ['', ' padded ', 'two  spaces', 'w'.repeat(251)]) {
        await db.exec('savepoint s')
        const res = await db.query('update news set hero_image_alt = $2 where id = $1', [s.id, bad]).then(() => null, (e) => e.message)
        expect(res, bad).toMatch(/news_hero_image_alt_check/)
        await db.exec('rollback to savepoint s')
      }
    } finally {
      await db.exec('rollback')
    }
  })

  it('the service role writing directly gets the same cleaning (the guard runs for every writer)', async () => {
    const s = await kept({ hero: HERO, alt: ALT })
    await as('service', "update news set hero_image_alt = '  Cleaned   by the guard ' where id = $1", [s.id], { keep: true })
    expect((await story(s.id)).hero_image_alt).toBe('Cleaned by the guard')
  })
})

describe('functions and privileges', () => {
  it('the writer functions have the description as their last argument; the old signatures are gone', async () => {
    const { rows } = await db.query(`select p.proname, pg_get_function_identity_arguments(p.oid) a from pg_proc p
      where p.proname in ('submit_news', 'update_my_news') order by 1`)
    expect(rows).toEqual([
      { proname: 'submit_news', a: 'p_headline text, p_subtitle text, p_body text, p_hero_image_url text, p_contact_phone text, p_contact_email text, p_contributors uuid[], p_hero_image_alt text' },
      { proname: 'update_my_news', a: 'p_id uuid, p_expected_version integer, p_headline text, p_subtitle text, p_body text, p_hero_image_url text, p_contact_phone text, p_contact_email text, p_contributors uuid[], p_hero_image_alt text' },
    ])
  })

  it('anon cannot run the writer functions; nobody but the service role runs the checking and editor functions', async () => {
    expect((await submit('anon', { alt: null })).error).toMatch(/permission denied/)
    for (const who of ['anon', LEAD]) {
      expect((await as(who, "select news_hero_alt_problem('x', null)")).error).toMatch(/permission denied/)
      expect((await as(who, "select news_admin_review($1, gen_random_uuid(), 'save', '{}'::jsonb, null, null)", [EDITOR])).error).toMatch(/permission denied/)
    }
    expect((await as('service', "select news_hero_alt_problem('https://x', null) as m")).rows[0].m).toMatch(ALT_NEEDED)
  })
})
