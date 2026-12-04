// @vitest-environment node
// carefind_20270302_news_baseline and carefind_20270303_news_editorial_workflow on PGlite (CODE_AUDIT A75, A76, A79;
// plan §5.2 Phase 2). The neighbouring tables (profiles, businesses, admin_users, admin_role_permissions,
// notifications, admin_audit_log) and get_admin_permissions carry the live shapes and definition read 2026-12-04;
// the live grants on `news` (every privilege for anon and authenticated) are set up before the baseline, which
// records them without re-granting. Both migration files run unchanged. Each check runs as anon, a signed-in user or
// the service role inside a rolled-back transaction, unless it sets up data for the next check.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { validateArticle } from '../../modules/news-publishing/articleBlocks.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const read = (name) => readFileSync(fileURLToPath(new URL(`../../../../../supabase/migrations/${name}`, import.meta.url)), 'utf8')
const BASELINE = read('carefind_20270302_news_baseline.sql')
const WORKFLOW = read('carefind_20270303_news_editorial_workflow.sql')

const ALICE = '10000000-0000-4000-8000-000000000001'
const BOB = '20000000-0000-4000-8000-000000000002'
const EDITOR_AUTH = '30000000-0000-4000-8000-000000000003'
const EDITOR = '40000000-0000-4000-8000-000000000004'      // admin_users.id, super_admin
const SHOP_ADMIN = '50000000-0000-4000-8000-000000000005'  // admin_users.id, role without News
const RETIRED = '60000000-0000-4000-8000-000000000006'     // admin_users.id, inactive
const BIZ = '70000000-0000-4000-8000-000000000007'
const APPROVED = 'a0000000-0000-4000-8000-00000000000a'
const PENDING_BOB = 'b0000000-0000-4000-8000-00000000000b'

const HOST = 'https://szdybxmgmhndoytqanfb.supabase.co/storage/v1/object/public/news-images/'
const img = (folder, extra = {}) => ({ id: 'i1', type: 'image', path: `${folder}/1733330000000-ab12cd.jpg`, alt: 'A nurse at a clinic', ...extra })
const body = (...blocks) => JSON.stringify(blocks.length ? blocks : [{ id: 't1', type: 'text', content: 'Hello world' }])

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

// The insert the composer sends (and the deployed app 7fc4ffb sends: the same columns).
const submit = (who, fields = {}, opts) => {
  const row = { headline: 'Measles cases rise in Kano', subtitle: 'Clinics ask parents to vaccinate', body: body(),
    hero_image_url: null, author_id: who, contact_phone: '08012345678', contact_email: 'a@example.com', status: 'pending', ...fields }
  const cols = Object.keys(row)
  return as(who, `insert into news (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id, status`, Object.values(row), opts)
}
const review = (adminId, id, action, fields = {}, reason = null, version = null, opts) =>
  as('service', 'select news_admin_review($1, $2, $3, $4::jsonb, $5, $6) as r', [adminId, id, action, JSON.stringify(fields), reason, version], opts)
const editMine = (who, id, version, fields = {}, opts) => {
  const f = { headline: 'Measles cases rise in Kano', subtitle: 'Updated summary', body: body(), hero: null, phone: '08012345678', email: 'a@example.com', ...fields }
  return as(who, 'select update_my_news($1, $2, $3, $4, $5, $6, $7, $8) as r', [id, version, f.headline, f.subtitle, f.body, f.hero, f.phone, f.email], opts)
}
const row = async (id) => (await db.query('select * from news where id = $1', [id])).rows[0]

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub','')::uuid $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on all functions in schema auth to anon, authenticated, service_role;

    create table profiles (id uuid primary key, full_name text, display_name text);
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

    insert into profiles (id, full_name) values ('${ALICE}', 'Alice'), ('${BOB}', 'Bob'), ('${EDITOR_AUTH}', 'Editor');
    insert into businesses values ('${BIZ}', 'Some Pharmacy');
    insert into admin_role_permissions values ('90000000-0000-4000-8000-000000000009', '{"shop": true}');
    insert into admin_users (id, auth_user_id, role, is_active, role_id) values
      ('${EDITOR}', '${EDITOR_AUTH}', 'super_admin', true, null),
      ('${SHOP_ADMIN}', '80000000-0000-4000-8000-000000000008', 'staff', true, '90000000-0000-4000-8000-000000000009'),
      ('${RETIRED}', '80000000-0000-4000-8000-00000000000f', 'super_admin', false, null);
  `)
  await db.exec(BASELINE)
  await db.exec(`
    grant all on news, news_reactions, news_comments, saved_news to anon, authenticated, service_role;
    insert into news (id, headline, subtitle, body, author_id, status, created_at, published_at, contact_phone, contact_email) values
      ('${APPROVED}', 'Approved story', 'Sub', '[{"id":"x","type":"text","content":"Old body"}]', '${ALICE}', 'approved', '2026-07-18', '2026-07-19', '0800000001', 'alice@example.com'),
      ('${PENDING_BOB}', 'Bob pending', null, 'plain text body', '${BOB}', 'pending', '2026-09-05', null, '0800000002', 'bob@example.com');
  `)
})

describe('before the workflow migration (the live state)', () => {
  it('anyone can read the contact details of an approved story (A79)', async () => {
    const { rows } = await as('anon', `select contact_phone, contact_email from news where id = '${APPROVED}'`)
    expect(rows).toEqual([{ contact_phone: '0800000001', contact_email: 'alice@example.com' }])
  })

  it('an author can set counters, a publish date and a business on their own submission (A75)', async () => {
    const { rows } = await submit(ALICE, { view_count: 999, published_at: '2026-01-01', posting_as_business_id: BIZ })
    expect(rows).toHaveLength(1)
  })

  it('the baseline can run again and changes nothing', async () => {
    const before = (await db.query("select count(*)::int n from pg_policies where tablename in ('news','news_reactions','news_comments','saved_news')")).rows[0].n
    await db.exec(BASELINE)
    const after = (await db.query("select count(*)::int n from pg_policies where tablename in ('news','news_reactions','news_comments','saved_news')")).rows[0].n
    expect(before).toBe(9)
    expect(after).toBe(9)
  })
})

describe('after carefind_20270303_news_editorial_workflow', () => {
  beforeAll(async () => {
    await db.exec(WORKFLOW)
  })

  describe('existing rows', () => {
    it('are kept, with submitted_at from created_at and version 1', async () => {
      const a = await row(APPROVED)
      expect(a.status).toBe('approved')
      expect(a.submitted_at.toISOString()).toBe(a.created_at.toISOString())
      expect(a.content_version).toBe(1)
      expect((await db.query('select count(*)::int n from news_revisions')).rows[0].n).toBe(0)
    })
  })

  describe('reading', () => {
    it('nobody but the service role can read contact details any more', async () => {
      expect((await as('anon', `select contact_phone from news where id = '${APPROVED}'`)).error).toMatch(/permission denied/)
      expect((await as(ALICE, `select contact_email from news where id = '${APPROVED}'`)).error).toMatch(/permission denied/)
      expect((await as('service', `select contact_phone from news where id = '${APPROVED}'`)).rows).toEqual([{ contact_phone: '0800000001' }])
    })

    it('the public columns the app and crawler read still work, for approved stories only', async () => {
      const cols = 'id, headline, subtitle, body, hero_image_url, published_at, created_at, status, author_id, view_count, repost_count, updated_at, posting_as_business_id'
      expect((await as('anon', `select ${cols} from news`)).rows.map((r) => r.id)).toEqual([APPROVED])
      expect((await as(ALICE, `select ${cols} from news order by created_at`)).rows.map((r) => r.id)).toEqual([APPROVED])
      expect((await as(BOB, 'select id, status, rejection_reason, content_version from news')).rows.map((r) => r.id).sort()).toEqual([APPROVED, PENDING_BOB])
    })

    it('clients cannot read revisions', async () => {
      expect((await as(ALICE, 'select * from news_revisions')).error).toMatch(/permission denied/)
      expect((await as('anon', 'select * from news_revisions')).error).toMatch(/permission denied/)
    })
  })

  describe('submitting', () => {
    it('stores a submission as pending and records the first revision', async () => {
      const { rows } = await submit(ALICE, {}, { keep: true })
      const r = await row(rows[0].id)
      expect(r).toMatchObject({ status: 'pending', headline: 'Measles cases rise in Kano', view_count: 0, content_version: 1, published_at: null })
      const revs = (await db.query('select kind, version, actor_user_id, status from news_revisions where news_id = $1', [r.id])).rows
      expect(revs).toEqual([{ kind: 'submitted', version: 1, actor_user_id: ALICE, status: 'pending' }])
      await db.query('delete from news where id = $1', [r.id])
    })

    it('refuses columns an author may not set (counters, publish date, business, review fields)', async () => {
      for (const extra of [{ view_count: 9 }, { repost_count: 9 }, { published_at: '2026-01-01' }, { posting_as_business_id: BIZ }, { content_version: 7 }, { rejection_reason: 'x' }]) {
        expect((await submit(ALICE, extra)).error).toMatch(/permission denied/)
      }
    })

    it('forces pending whatever status is sent, and refuses another author or a signed-out caller', async () => {
      expect((await submit(ALICE, { status: 'approved' })).rows).toEqual([expect.objectContaining({ status: 'pending' })])
      expect((await submit(ALICE, { author_id: BOB })).error).toMatch(/row-level security/)
      expect((await as('anon', `insert into news (headline, body, status) values ('x', 'y', 'pending')`)).error).toMatch(/permission denied/)
    })

    it('requires contact details', async () => {
      expect((await submit(ALICE, { contact_phone: '  ' })).error).toMatch(/contact phone/)
      expect((await submit(ALICE, { contact_email: 'not-an-email' })).error).toMatch(/contact email/)
    })

    it('refuses a second pending story with the same headline, and a sixth story in a day', async () => {
      await submit(ALICE, { headline: 'Same headline' }, { keep: true })
      expect((await submit(ALICE, { headline: '  same HEADLINE ' })).error).toMatch(/already sent a story with this headline/)
      for (let i = 0; i < 4; i += 1) expect((await submit(ALICE, { headline: `Story ${i}` }, { keep: true })).error).toBeUndefined()
      expect((await submit(ALICE, { headline: 'One too many' })).error).toMatch(/5 stories in the last 24 hours/)
      expect((await submit(BOB, { headline: 'Same headline' })).error).toBeUndefined()
      await db.exec(`delete from news where author_id = '${ALICE}' and status = 'pending'`)
    })

    it('accepts the body shapes the editor writes: text, drawings, images in the author’s folder, legacy plain text', async () => {
      const ok = body({ id: 't', type: 'text', content: '## Heading\n\n- a\n- b\n\n[link](https://who.int)' }, img(ALICE, { caption: 'Caption', width: 1600, height: 900 }),
        { id: 'd', type: 'drawing', strokes: [], caption: 'Sketch' }, { id: 't2', type: 'text', content: '<script>alert(1)</script>' })
      expect((await submit(ALICE, { body: ok })).error).toBeUndefined()
      expect((await submit(ALICE, { body: 'Just some plain text.' })).error).toBeUndefined()
    })

    it.each([
      ['an image in another user’s folder', body(img(BOB)), /not uploaded for this story/],
      ['an image path outside the upload pattern', body(img(ALICE, { path: '../evil.svg' })), /not uploaded through CareFind/],
      ['an image from an external URL', body({ type: 'image', url: 'https://evil.example/x.jpg', alt: 'x' }), /not uploaded through CareFind/],
      ['an image without alt text', body(img(ALICE, { alt: '  ' })), /alt text/],
      ['an image with an absurd size', body(img(ALICE, { width: 'huge' })), /unusable size/],
      ['an unknown block type', body({ type: 'html', content: '<b>x</b>' }), /does not support/],
      ['a text block whose content is not text', body({ type: 'text', content: { evil: true } }), /could not be read/],
      ['invalid JSON', '[{"type": "text", ', /could not be read/],
      ['an empty article', '[]', /Write the article/],
      ['21 images', body(...Array.from({ length: 21 }, (_, i) => img(ALICE, { id: `i${i}` }))), /20 images at most/],
    ])('refuses %s', async (_, b, message) => {
      expect((await submit(ALICE, { body: b })).error).toMatch(message)
    })

    it.each([
      ['a hero image in the author’s folder', `${HOST}${ALICE}/1733330000000-ab12cd.jpg`, null],
      ['the deployed app’s flat hero name with the author’s id', `${HOST}news-${ALICE}-1751500000000.jpg`, null],
      ['a hero image from another site', 'https://evil.example/storage/v1/object/public/news-images/x.jpg', /uploaded through CareFind/],
      ['a hero image in another user’s folder', `${HOST}${BOB}/1733330000000-ab12cd.jpg`, /uploaded for this story/],
      ['a flat hero name with another user’s id', `${HOST}news-${BOB}-1751500000000.jpg`, /uploaded for this story/],
    ])('%s', async (_, hero, message) => {
      const res = await submit(ALICE, { hero_image_url: hero })
      if (message) expect(res.error).toMatch(message)
      else expect(res.error).toBeUndefined()
    })

    it('still accepts the exact insert the deployed app (7fc4ffb) sends, without RETURNING', async () => {
      const res = await as(ALICE, `insert into news (headline, subtitle, body, hero_image_url, author_id, contact_phone, contact_email, status)
        values ('Deployed app story', null, '${body()}', '${HOST}news-${ALICE}-1751500000000.jpg', '${ALICE}', '080', 'a@example.com', 'pending')`)
      expect(res.error).toBeUndefined()
    })
  })

  describe('clients cannot change stories directly', () => {
    it('no update, delete or truncate for anon or authenticated', async () => {
      expect((await as(ALICE, `update news set headline = 'x' where id = '${APPROVED}'`)).error).toMatch(/permission denied/)
      expect((await as(ALICE, `update news set view_count = 1 where id = '${APPROVED}'`)).error).toMatch(/permission denied/)
      expect((await as(ALICE, `delete from news where id = '${APPROVED}'`)).error).toMatch(/permission denied/)
      expect((await as('anon', 'truncate news')).error).toMatch(/permission denied/)
    })

    it('a signed-in user cannot call the admin review function', async () => {
      expect((await as(ALICE, `select news_admin_review('${EDITOR}', '${PENDING_BOB}', 'approve')`)).error).toMatch(/permission denied/)
      expect((await as('anon', `select news_admin_review('${EDITOR}', '${PENDING_BOB}', 'approve')`)).error).toMatch(/permission denied/)
    })
  })

  describe('author edits (update_my_news)', () => {
    let id
    beforeAll(async () => {
      id = (await submit(ALICE, { headline: 'Editable story' }, { keep: true })).rows[0].id
    })

    it('saves an edit to a pending story, bumps the version and records an author edit', async () => {
      const res = await editMine(ALICE, id, 1, { headline: 'Editable story, corrected', body: body(img(ALICE)) }, { keep: true })
      expect(res.rows[0].r).toMatchObject({ status: 'pending', content_version: 2 })
      const kinds = (await db.query('select kind, version from news_revisions where news_id = $1 order by id', [id])).rows
      expect(kinds).toEqual([{ kind: 'submitted', version: 1 }, { kind: 'author_edit', version: 2 }])
    })

    it('refuses a stale version, another person’s story, a signed-out caller and unusable content', async () => {
      expect((await editMine(ALICE, id, 1)).error).toMatch(/changed since you opened it/)
      expect((await editMine(BOB, id, 2)).error).toMatch(/could not be found/)
      expect((await as('anon', `select update_my_news('${id}', 2, 'x', null, 'y', null, '0', 'a@b.c')`)).error).toMatch(/permission denied/)
      expect((await editMine(ALICE, id, 2, { body: body(img(BOB)) })).error).toMatch(/not uploaded for this story/)
      expect((await editMine(ALICE, id, 2, { email: 'nope' })).error).toMatch(/contact email/)
    })

    it('gives the author their own draft with contact details, and nobody else', async () => {
      const mine = await as(ALICE, `select get_my_news_draft('${id}') as d`)
      expect(mine.rows[0].d).toMatchObject({ id, content_version: 2, contact_phone: '08012345678', status: 'pending' })
      expect((await as(BOB, `select get_my_news_draft('${id}')`)).error).toMatch(/could not be found/)
      expect((await as('anon', `select get_my_news_draft('${id}')`)).error).toMatch(/permission denied/)
    })

    it('a rejected story goes back to the queue when the author edits it, with the reason cleared', async () => {
      await review(EDITOR, id, 'reject', {}, 'Please add a source for the figures.', null, { keep: true })
      const before = await row(id)
      expect(before).toMatchObject({ status: 'rejected', rejection_reason: 'Please add a source for the figures.', reviewed_by: EDITOR })
      const res = await editMine(ALICE, id, before.content_version, { body: body({ type: 'text', content: 'Source: NCDC weekly report.' }) }, { keep: true })
      expect(res.rows[0].r.status).toBe('pending')
      const after = await row(id)
      expect(after).toMatchObject({ status: 'pending', rejection_reason: null, reviewed_by: null })
      expect(after.submitted_at.getTime()).toBeGreaterThanOrEqual(before.submitted_at.getTime())
      const kinds = (await db.query('select kind from news_revisions where news_id = $1 order by id', [id])).rows.map((r) => r.kind)
      expect(kinds).toEqual(['submitted', 'author_edit', 'rejected', 'resubmitted'])
    })

    it('refuses edits once the story is published', async () => {
      const v = (await row(id)).content_version
      await review(EDITOR, id, 'approve', {}, null, v, { keep: true })
      expect((await editMine(ALICE, id, v)).error).toMatch(/is published/)
    })

    it('limits an author to 30 saved changes an hour', async () => {
      const sid = (await submit(BOB, { headline: 'Busy writer' }, { keep: true })).rows[0].id
      await db.query(`insert into news_revisions (news_id, version, kind, actor_user_id, status, headline)
        select $1, 1, 'author_edit', $2, 'pending', 'x' from generate_series(1, 30)`, [sid, BOB])
      expect((await editMine(BOB, sid, 1, { headline: 'Busy writer' })).error).toMatch(/many changes in the last hour/)
      await db.query('delete from news where id = $1', [sid])
    })
  })

  describe('admin review (news_admin_review, service role only)', () => {
    let id
    beforeAll(async () => {
      id = (await submit(BOB, { headline: 'For review', body: body({ type: 'text', content: 'Original' }) }, { keep: true })).rows[0].id
    })

    it('saves allow-listed edits, including an image the editor uploaded, as an admin edit', async () => {
      const res = await review(EDITOR, id, 'save', { headline: 'For review (edited)', body: body({ type: 'text', content: 'Edited' }, img(EDITOR_AUTH)) }, null, 1, { keep: true })
      expect(res.rows[0].r).toMatchObject({ status: 'pending', content_version: 2, headline: 'For review (edited)' })
      const rev = (await db.query("select kind, actor_admin_id, actor_user_id from news_revisions where news_id = $1 and kind = 'admin_edit'", [id])).rows
      expect(rev).toEqual([{ kind: 'admin_edit', actor_admin_id: EDITOR, actor_user_id: null }])
      const audit = (await db.query("select action, actor_admin_id, after->'fields' f from admin_audit_log where target_id = $1", [id])).rows
      expect(audit).toEqual([{ action: 'news.save', actor_admin_id: EDITOR, f: ['body', 'headline'] }])
    })

    it('refuses fields outside the allow-list, a stale version, unusable content and a changed author', async () => {
      expect((await review(EDITOR, id, 'save', { view_count: 100 })).error).toMatch(/cannot be changed here: view_count/)
      expect((await review(EDITOR, id, 'save', { author_id: ALICE })).error).toMatch(/cannot be changed here: author_id/)
      expect((await review(EDITOR, id, 'save', { status: 'approved' })).error).toMatch(/cannot be changed here: status/)
      expect((await review(EDITOR, id, 'save', { headline: 'x' }, null, 1)).error).toMatch(/changed since you opened it/)
      expect((await review(EDITOR, id, 'save', { body: body(img(ALICE)) })).error).toMatch(/not uploaded for this story/)
      expect((await as('service', `update news set author_id = '${ALICE}' where id = '${id}'`)).error).toMatch(/author of a story cannot be changed/)
    })

    it('refuses an admin without News, an inactive admin and an unknown action', async () => {
      expect((await review(SHOP_ADMIN, id, 'approve')).error).toMatch(/does not include News/)
      expect((await review(RETIRED, id, 'approve')).error).toMatch(/Active admin access required/)
      expect((await review(EDITOR, id, 'publish')).error).toMatch(/Unknown review action/)
    })

    it('needs a reason to reject, and tells the author why', async () => {
      expect((await review(EDITOR, id, 'reject', {}, '  ')).error).toMatch(/reason/)
      await review(EDITOR, id, 'reject', {}, 'Needs a named source.', null, { keep: true })
      const n = (await db.query("select recipient_id, actor_id, type, message, link from notifications where type = 'news_rejected'")).rows
      expect(n.at(-1)).toEqual({ recipient_id: BOB, actor_id: null, type: 'news_rejected', link: '/news',
        message: 'Your story "For review (edited)" was not approved: Needs a named source.' })
    })

    it('approves (with edits in the same step): publishes, records who and when, notifies the author', async () => {
      const v = (await row(id)).content_version
      const res = await review(EDITOR, id, 'approve', { subtitle: 'Added by the editor' }, null, v, { keep: true })
      const r = await row(id)
      expect(res.rows[0].r.status).toBe('approved')
      expect(r).toMatchObject({ status: 'approved', reviewed_by: EDITOR, rejection_reason: null, subtitle: 'Added by the editor' })
      expect(r.published_at).not.toBeNull()
      const n = (await db.query("select link from notifications where type = 'news_approved' and recipient_id = $1", [BOB])).rows
      expect(n.at(-1).link).toBe(`/news/${id}`)
      expect((await review(EDITOR, id, 'approve')).error).toMatch(/already published/)
      const kinds = (await db.query('select kind from news_revisions where news_id = $1 order by id', [id])).rows.map((x) => x.kind)
      expect(kinds).toEqual(['submitted', 'admin_edit', 'rejected', 'approved'])
    })

    it('can take a published story down with a reason; it disappears for readers', async () => {
      await review(EDITOR, id, 'reject', {}, 'Withdrawn at the author’s request.', null, { keep: true })
      expect((await as('anon', `select id from news where id = '${id}'`)).rows).toEqual([])
      expect((await as(BOB, `select status, rejection_reason from news where id = '${id}'`)).rows).toEqual([{ status: 'rejected', rejection_reason: 'Withdrawn at the author’s request.' }])
    })

    it('the deployed admin-auth (service role update) still approves, and the revision is recorded', async () => {
      const pid = (await submit(ALICE, { headline: 'Old admin path' }, { keep: true })).rows[0].id
      const res = await as('service', `update news set status = 'approved', published_at = now() where id = '${pid}'`, [], { keep: true })
      expect(res.error).toBeUndefined()
      const kinds = (await db.query('select kind, actor_admin_id from news_revisions where news_id = $1 order by id', [pid])).rows
      expect(kinds).toEqual([{ kind: 'submitted', actor_admin_id: null }, { kind: 'approved', actor_admin_id: null }])
    })
  })

  describe('queue position (news_queue_info)', () => {
    it('counts every pending story but lists only the caller’s, in submission order', async () => {
      await db.exec(`delete from news where status = 'pending' and id <> '${PENDING_BOB}'`)
      const a1 = (await submit(ALICE, { headline: 'Queue one' }, { keep: true })).rows[0].id
      await submit(BOB, { headline: 'Queue two' }, { keep: true })
      const a2 = (await submit(ALICE, { headline: 'Queue three' }, { keep: true })).rows[0].id
      const info = (await as(ALICE, 'select news_queue_info() as q')).rows[0].q
      expect(info.total_pending).toBe(4)
      expect(info.mine).toEqual([{ id: a1, position: 2 }, { id: a2, position: 4 }])
      expect((await as('anon', 'select news_queue_info()')).error).toMatch(/permission denied/)
    })
  })

  describe('counters and engagement keep working', () => {
    it('a repost still updates repost_count through its definer trigger without a revision', async () => {
      const before = (await db.query('select count(*)::int n from news_revisions where news_id = $1', [APPROVED])).rows[0].n
      await db.query(`update news set repost_count = repost_count + 1 where id = $1`, [APPROVED])
      const after = (await db.query('select count(*)::int n from news_revisions where news_id = $1', [APPROVED])).rows[0].n
      expect(after).toBe(before)
      expect((await row(APPROVED)).content_version).toBe(1)
    })

    it('deleting an author’s profile still works (the foreign keys update or remove their stories)', async () => {
      await db.query(`insert into profiles (id, full_name) values ('c0000000-0000-4000-8000-00000000000c', 'Gone')`)
      await db.query(`insert into news (headline, body, author_id, status, contact_phone, contact_email) values ('Gone story', 'x', 'c0000000-0000-4000-8000-00000000000c', 'pending', '1', 'g@x.y')`)
      await expect(db.query(`delete from profiles where id = 'c0000000-0000-4000-8000-00000000000c'`)).resolves.toBeDefined()
    })
  })

  describe('the browser check says exactly what the database says', () => {
    const cases = [
      ['ok', {}],
      ['blank headline', { headline: '  ' }],
      ['long headline', { headline: 'x'.repeat(201) }],
      ['long summary', { subtitle: 'x'.repeat(301) }],
      ['empty body', { body: '' }],
      ['empty array', { body: '[]' }],
      ['broken JSON', { body: '[{"type":' }],
      ['legacy text', { body: 'plain words' }],
      ['image ok', { body: body(img(ALICE, { caption: 'c', width: 10, height: 10 })) }],
      ['foreign image', { body: body(img(BOB)) }],
      ['bad path', { body: body(img(ALICE, { path: 'x.jpg' })) }],
      ['no alt', { body: body(img(ALICE, { alt: '' })) }],
      ['long alt', { body: body(img(ALICE, { alt: 'x'.repeat(251) })) }],
      ['long caption', { body: body(img(ALICE, { caption: 'x'.repeat(301) })) }],
      ['bad size', { body: body(img(ALICE, { height: -1 })) }],
      ['unknown block', { body: body({ type: 'embed' }) }],
      ['object content', { body: body({ type: 'text', content: [1] }) }],
      ['long drawing caption', { body: body({ type: 'drawing', caption: 'x'.repeat(301) }) }],
      ['21 images', { body: body(...Array.from({ length: 21 }, () => img(ALICE))) }],
      ['hero ok', { hero: `${HOST}${ALICE}/1733330000000-ab12cd.jpg` }],
      ['hero flat', { hero: `${HOST}news-${ALICE}-1751500000000.jpg` }],
      ['hero foreign host', { hero: 'https://evil.example/storage/v1/object/public/news-images/x.jpg' }],
      ['hero other folder', { hero: `${HOST}${BOB}/1733330000000-ab12cd.jpg` }],
    ]
    it.each(cases)('%s', async (_, c) => {
      const f = { headline: 'Headline', subtitle: null, body: body(), hero: null, ...c }
      const dbSays = (await db.query('select news_content_problem($1, $2, $3, $4, $5) as p', [ALICE, f.headline, f.subtitle, f.body, f.hero])).rows[0].p
      expect(validateArticle({ authorId: ALICE, headline: f.headline, subtitle: f.subtitle, body: f.body, heroUrl: f.hero })).toBe(dbSays)
    })
  })

  it('can be applied again without error (idempotent)', async () => {
    await db.exec(WORKFLOW)
    const { rows } = await db.query("select count(*)::int n from pg_trigger where tgrelid = 'news'::regclass and tgname in ('news_guard_write','news_record_revision')")
    expect(rows[0].n).toBe(2)
  })
})
