// @vitest-environment node
// carefind_20270301_news_images_upload_guard on PGlite (CODE_AUDIT A72). storage.objects carries the live policies and
// grants for news-images as read on 2026-12-04, storage.foldername is the live definition verbatim, and the migration
// file is run unchanged on top. Each check runs as anon or as a signed-in user in a rolled-back transaction.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const MIGRATION = readFileSync(fileURLToPath(new URL('../../../../../supabase/migrations/carefind_20270301_news_images_upload_guard.sql', import.meta.url)), 'utf8')

const ALICE = '10000000-0000-4000-8000-000000000001'
const BOB = '20000000-0000-4000-8000-000000000002'

let db
async function as(who, sql, params = []) {
  await db.exec('begin')
  try {
    if (who === 'anon') {
      await db.exec('set local role anon')
    } else {
      await db.query('select set_config($1,$2,true)', ['request.jwt.claims', JSON.stringify({ sub: who, role: 'authenticated' })])
      await db.exec('set local role authenticated')
    }
    return { rows: (await db.query(sql, params)).rows }
  } catch (e) {
    return { error: e.message }
  } finally {
    await db.exec('rollback')
  }
}
const upload = (who, name, bucket = 'news-images') =>
  as(who, 'insert into storage.objects (bucket_id, name, owner) values ($1, $2, auth.uid()) returning name', [bucket, name])
const listBucket = (who) => as(who, "select name from storage.objects where bucket_id = 'news-images' order by name")

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth; create schema storage;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub','')::uuid $$;
    grant usage on schema public, auth, storage to anon, authenticated, service_role;
    grant execute on all functions in schema auth to anon, authenticated, service_role;

    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid,
      created_at timestamptz default now(), metadata jsonb);
    alter table storage.objects enable row level security;
    grant select, insert, update, delete on storage.objects to anon, authenticated;

    -- Live definition, verbatim (2026-12-04).
    CREATE OR REPLACE FUNCTION storage.foldername(name text)
     RETURNS text[]
     LANGUAGE plpgsql
     IMMUTABLE
    AS $function$
    DECLARE
        _parts text[];
    BEGIN
        SELECT string_to_array(name, '/') INTO _parts;
        RETURN _parts[1 : array_length(_parts,1) - 1];
    END
    $function$;
    grant execute on function storage.foldername(text) to anon, authenticated;

    insert into storage.buckets values
      ('news-images', 'news-images', true, null, null),
      ('post-images', 'post-images', true, 5242880, array['image/jpeg','image/png','image/webp']);

    -- Live news-images policies before the fix, and post-images as a neighbour that must not change.
    create policy "Anyone can upload news images" on storage.objects for insert to public with check (bucket_id = 'news-images'::text);
    create policy "Public read news images" on storage.objects for select to public using (bucket_id = 'news-images'::text);
    create policy "post-images owner write" on storage.objects for insert to authenticated
      with check ((bucket_id = 'post-images'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text));
    create policy "post-images read" on storage.objects for select to anon, authenticated using (bucket_id = 'post-images'::text);

    -- The three live objects: flat names at the root.
    insert into storage.objects (bucket_id, name, owner) values
      ('news-images', 'news-${ALICE}-1751500000000.jpg', '${ALICE}'),
      ('news-images', 'news-${BOB}-1752000000000.png', '${BOB}'),
      ('news-images', 'news-${BOB}-1755300000000.jpg', '${BOB}');
  `)
})

describe('before the migration (the live state)', () => {
  it('anyone, signed in or not, can upload anything anywhere in news-images and list the bucket', async () => {
    expect((await upload('anon', 'evil/page.html')).rows).toEqual([{ name: 'evil/page.html' }])
    expect((await upload(ALICE, `${BOB}/x.jpg`)).error).toBeUndefined()
    expect((await listBucket('anon')).rows).toHaveLength(3)
  })
})

describe('after carefind_20270301_news_images_upload_guard', () => {
  beforeAll(async () => {
    await db.exec(MIGRATION)
  })

  it('sets a 5 MB limit and JPEG/PNG/WebP only, and keeps the bucket public for published images', async () => {
    const { rows } = await db.query("select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'news-images'")
    expect(rows[0]).toEqual({ public: true, file_size_limit: 5242880, allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'] })
  })

  it('refuses every anonymous upload', async () => {
    expect((await upload('anon', 'evil/page.html')).error).toMatch(/row-level security/)
    expect((await upload('anon', `${ALICE}/a.jpg`)).error).toMatch(/row-level security/)
    expect((await upload('anon', `news-${ALICE}-1.jpg`)).error).toMatch(/row-level security/)
  })

  it('lets a signed-in writer upload into their own folder (INSERT … RETURNING, as the Storage API does)', async () => {
    expect((await upload(ALICE, `${ALICE}/1733330000000-ab12cd.jpg`)).rows).toEqual([{ name: `${ALICE}/1733330000000-ab12cd.jpg` }])
    expect((await upload(ALICE, `${ALICE}/drafts/inline-1.webp`)).error).toBeUndefined()
  })

  it("refuses a signed-in writer outside their own folder, at the root, or under someone else's id", async () => {
    expect((await upload(ALICE, `${BOB}/x.jpg`)).error).toMatch(/row-level security/)
    expect((await upload(ALICE, 'page.html')).error).toMatch(/row-level security/)
    expect((await upload(ALICE, 'evil/page.html')).error).toMatch(/row-level security/)
    expect((await upload(ALICE, `news-${BOB}-1733330000000.jpg`)).error).toMatch(/row-level security/)
  })

  it("accepts the deployed app's flat name only with the writer's own id and a plain file name", async () => {
    expect((await upload(ALICE, `news-${ALICE}-1733330000000.jpg`)).rows).toHaveLength(1)
    expect((await upload(ALICE, `news-${ALICE}-1733330000000.JPG`)).rows).toHaveLength(1)
    expect((await upload(ALICE, `news-${ALICE}-abc.jpg`)).error).toMatch(/row-level security/)
    expect((await upload(ALICE, `news-${ALICE}-1.jpg/../x.html`)).error).toMatch(/row-level security/)
    expect((await upload(ALICE, `xnews-${ALICE}-1.jpg`)).error).toMatch(/row-level security/)
  })

  it('stops anonymous listing; a writer lists only their own images', async () => {
    expect((await listBucket('anon')).rows).toEqual([])
    expect((await listBucket(ALICE)).rows.map((r) => r.name)).toEqual([`news-${ALICE}-1751500000000.jpg`])
    expect((await listBucket(BOB)).rows).toHaveLength(2)
  })

  it('still gives nobody a way to overwrite or delete an object', async () => {
    const upd = await as(ALICE, `update storage.objects set name = 'x' where name = 'news-${ALICE}-1751500000000.jpg' returning id`)
    const del = await as(ALICE, `delete from storage.objects where name = 'news-${ALICE}-1751500000000.jpg' returning id`)
    expect(upd.rows).toEqual([])
    expect(del.rows).toEqual([])
  })

  it('leaves the post-images bucket exactly as it was', async () => {
    expect((await upload(ALICE, `${ALICE}/p.jpg`, 'post-images')).error).toBeUndefined()
    expect((await upload(ALICE, `${BOB}/p.jpg`, 'post-images')).error).toMatch(/row-level security/)
    const { rows } = await db.query("select policyname from pg_policies where schemaname = 'storage' order by 1")
    expect(rows.map((r) => r.policyname)).toEqual(['news-images owner read', 'news-images owner write', 'post-images owner write', 'post-images read'])
  })

  it('can be applied again without error (idempotent)', async () => {
    await db.exec(MIGRATION)
    const { rows } = await db.query("select count(*)::int n from pg_policies where schemaname = 'storage' and policyname like 'news-images%'")
    expect(rows[0].n).toBe(2)
  })
})
