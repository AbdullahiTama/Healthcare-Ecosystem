-- ─────────────────────────────────────────────────────────────────────────────
-- CareFind News images: only signed-in writers may upload, into their own folder, images only, 5 MB at most.
-- CODE_AUDIT A72. Plan: docs/carefind/CAREFIND_IMPLEMENTATION_PLAN.md §4.1 S1 (owner approved the hotfix 2026-12-04).
-- Status: APPLIED 2026-12-04 with owner approval (version 20261204214432). Before: live policies and bucket settings
-- re-read immediately before applying, identical to PROBLEM below (2 policies, no limits, 3 objects). After: catalogue
-- shows only "news-images owner write" (INSERT, authenticated) and "news-images owner read" (SELECT, authenticated);
-- bucket public, 5242880 bytes, image/jpeg, image/png, image/webp. Probed live in one rolled-back block: anon upload
-- (any name, own-id folder) REFUSED; signed-in upload into own folder ALLOWED; flat news-<own id>-<ms>.jpg ALLOWED;
-- another user's folder, root html, flat name with another id REFUSED; anon listing 0 rows. Bucket still 3 objects
-- after. Not probed from this session: the Storage API's MIME/size enforcement and public URL serving over HTTP (the
-- session's network policy blocks the project host); public URLs do not read these policies.
-- Tested on PGlite: apps/carefind/src/test/security/newsImagesUploadGuard.db.test.js
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM (live catalogue, read 2026-12-04)
--   storage.objects policy "Anyone can upload news images": FOR INSERT TO public WITH CHECK (bucket_id = 'news-images')
--   storage.buckets 'news-images': public = true, file_size_limit = null, allowed_mime_types = null
-- Anyone holding the public anon key, signed in or not, can store any file (HTML, SVG, executables) of any size in a
-- public bucket on CareFind's storage domain: hosting for malware or phishing pages, script served from our domain,
-- and storage cost. "Public read news images" (FOR SELECT TO public) also lets anyone list the bucket, which includes
-- the hero images of submissions that are still pending or were rejected.
-- The bucket holds 3 objects (2026-07-03 to 2026-08-16), all JPEG or PNG, the largest 2.6 MB, all at the root as
-- news-<uid>-<ms>.<ext>. The only uploader is apps/carefind/src/modules/news-publishing/News.jsx (hero image).
--
-- FIX (the model post-images already uses)
-- 1. Bucket: 5 MB limit; JPEG, PNG and WebP only (enforced by the Storage API on upload). Stays public: published
--    hero images are served by public URL, which does not go through these policies.
-- 2. INSERT for authenticated only, into the writer's own folder <uid>/… . Transitional: also the flat name
--    news-<own uid>-<digits>.<ext> that the deployed app writes, because CareFind production does not deploy from
--    main (A48) and the app change that moves uploads into the folder cannot reach users yet. The name still has to
--    carry the writer's own id, so nobody can write under another person's name. Remove the second branch once A48 is
--    fixed and the folder upload is live (follow-up recorded in A72).
-- 3. SELECT for authenticated owners only (same two name shapes). Needed because an upload is INSERT … RETURNING, which
--    must pass a SELECT policy; it also stops anonymous listing of the bucket. Public URLs keep working for everyone.
-- 4. No UPDATE or DELETE policy, as before: nobody can overwrite or delete an object through the API.
--
-- SECURITY IMPLICATIONS
-- * Anonymous uploads stop. Signed-in users can write only under their own id; other buckets are untouched.
-- * The content type is the one the uploader declares; the Storage API checks it against the list but does not sniff
--   the bytes. A file declared image/png is served as image/png, so a browser does not run it as a page.
-- * Admin review, crawler pages and link previews read images by public URL and are unaffected.
-- * Existing 3 objects are unchanged and stay publicly served; they keep their sizes and types (all within limits).
--
-- EFFECT ON THE DEPLOYED APP (production 7fc4ffb, A48)
-- * Hero uploads by signed-in writers keep working (flat name with their own id). A photo over 5 MB, or of another
--   type (HEIC, GIF), is refused; that app then warns "Hero image upload failed, submitting without image" and submits
--   the story without it. The app on main resizes to JPEG in the browser first, so this does not happen there.
--
-- ROLLBACK (restores the previous state exactly, including the open upload; only if this breaks something)
--   begin;
--   drop policy if exists "news-images owner write" on storage.objects;
--   drop policy if exists "news-images owner read" on storage.objects;
--   create policy "Anyone can upload news images" on storage.objects for insert to public with check (bucket_id = 'news-images'::text);
--   create policy "Public read news images" on storage.objects for select to public using (bucket_id = 'news-images'::text);
--   update storage.buckets set file_size_limit = null, allowed_mime_types = null where id = 'news-images';
--   commit;
-- ─────────────────────────────────────────────────────────────────────────────

begin;

update storage.buckets
   set file_size_limit    = 5242880,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
 where id = 'news-images';

drop policy if exists "Anyone can upload news images" on storage.objects;
drop policy if exists "Public read news images" on storage.objects;
drop policy if exists "news-images owner write" on storage.objects;
drop policy if exists "news-images owner read" on storage.objects;

create policy "news-images owner write" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'news-images'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or name ~ ('^news-' || (select auth.uid())::text || '-[0-9]+\.[^/]+$')
    )
  );

create policy "news-images owner read" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'news-images'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or name ~ ('^news-' || (select auth.uid())::text || '-[0-9]+\.[^/]+$')
    )
  );

commit;
