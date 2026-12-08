-- CareFind: media bucket upload hardening (NOT YET APPLIED — owner to review and run)
--
-- Found during the admin overhaul (docs/ADMIN_PRODUCT_AUDIT.md): the public buckets story-images, promo-images and
-- live-media accept INSERTs from the `public` role, which includes signed-out visitors, with no size limit (story and
-- promo) and no file-type limit (all three). Anyone with the project's anon key can use them as free file hosting.
--
-- Who uploads to them today (checked in the code on 2026-12-08):
--   story-images   members (Profile stories) and admins (platform stories), always signed in
--   live-media     members (live hosts, playlists) and admins (show trailers, live items), always signed in
--   promo-images   admins only, signed in
-- So requiring a signed-in user breaks no feature. Paths are not user-scoped today (e.g. trailer-<time>.mp4), so this
-- does not add a per-user folder rule; that would need an app change first.
--
-- Limits: images up to 10 MB in the image buckets; live-media keeps its 100 MB limit and accepts image, audio and
-- video only. The admin panel validates the same limits before uploading.
--
-- Safe to run twice. Runs as one transaction.

begin;

drop policy if exists "Anyone can upload story images" on storage.objects;
drop policy if exists "Anyone upload promo images" on storage.objects;
drop policy if exists "upload live media" on storage.objects;
drop policy if exists "signed-in users upload story images" on storage.objects;
drop policy if exists "signed-in users upload promo images" on storage.objects;
drop policy if exists "signed-in users upload live media" on storage.objects;

create policy "signed-in users upload story images" on storage.objects
  for insert to authenticated with check (bucket_id = 'story-images');
create policy "signed-in users upload promo images" on storage.objects
  for insert to authenticated with check (bucket_id = 'promo-images');
create policy "signed-in users upload live media" on storage.objects
  for insert to authenticated with check (bucket_id = 'live-media');

update storage.buckets set file_size_limit = 10485760, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
  where id in ('story-images', 'promo-images');
update storage.buckets set allowed_mime_types = array['image/*', 'video/*', 'audio/*']
  where id = 'live-media';

commit;

-- Verification: expect three rows, each with roles {authenticated}.
select policyname, roles from pg_policies
 where schemaname = 'storage' and tablename = 'objects' and cmd = 'INSERT'
   and with_check ~ '(story-images|promo-images|live-media)';
