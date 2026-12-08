-- CareFind: media bucket upload hardening (applied 2026-12-08 with owner approval)
--
-- Found during the admin overhaul (docs/ADMIN_PRODUCT_AUDIT.md): the public buckets story-images, promo-images and
-- live-media accept INSERTs from the `public` role, which includes signed-out visitors, with no size limit (story and
-- promo) and no file-type limit (all three). Anyone with the project's anon key can use them as free file hosting.
--
-- Who uploads to them today (checked in the code on 2026-12-08):
--   story-images   members (Stories, Profile stories) and admins (platform stories), always signed in
--   live-media     members (feed videos, voice notes, recordings, slides, live hosts, trailers, playlists) and admins
--                  (show trailers, live items), always signed in
--   promo-images   admins only, signed in
-- So requiring a signed-in user breaks no feature. Paths are not user-scoped today (e.g. trailer-<time>.mp4), so this
-- does not add a per-user folder rule; that would need an app change first.
--
-- Limits. Stored files on 2026-12-08: story-images PNG/JPEG up to 3.3 MB; promo-images one JPEG; live-media mp4,
-- quicktime, mp4/webm audio and JPEG up to 44 MB.
--   story-images   images (JPEG, PNG, WebP, GIF, HEIC/HEIF, AVIF; no SVG, which can carry script) up to 25 MB. The member
--                  story upload (Stories.jsx, Profile.jsx) ignores an upload error and posts the story without its image,
--                  so this limit is set wide enough not to refuse a phone photo; the admin panel checks 10 MB itself.
--   promo-images   admins only: JPEG, PNG, WebP, GIF up to 10 MB, the same as the admin panel's check.
--   live-media     keeps its 100 MB limit; image, audio and video only.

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

update storage.buckets set file_size_limit = 26214400,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'image/avif']
  where id = 'story-images';
update storage.buckets set file_size_limit = 10485760, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
  where id = 'promo-images';
update storage.buckets set allowed_mime_types = array['image/*', 'video/*', 'audio/*']
  where id = 'live-media';

commit;

-- Verification: expect three rows, each with roles {authenticated}.
select policyname, roles from pg_policies
 where schemaname = 'storage' and tablename = 'objects' and cmd = 'INSERT'
   and with_check ~ '(story-images|promo-images|live-media)';
