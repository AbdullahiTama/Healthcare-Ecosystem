-- CareHub: message attachments bucket hardening (CODE_AUDIT A104, part of the A63 review)
--
-- Status: APPLIED 2026-12-11 as version 20261211193928 with the owner's go-ahead ("yes apply all the migrations"),
--   without its begin/commit and the verification queries at the end (apply_migration runs it in one transaction).
--   Readiness (read-only, just before): bucket public, no size limit, 1 object; policies "message-files insert" and
--   "message-files read" for anon and authenticated; 6 TRUNCATE grants on the three mailbox tables. After (the
--   verification below): one INSERT policy for {authenticated}, no SELECT policy, limit 26214400, no TRUNCATE rows, the
--   object kept. CareHub uploads through fetchWithSession (sbUpload), so signed-in attachments keep working.
--
-- Problem (read from the live project 2026-12-09, read-only):
--   * Bucket `message-files` (attachments to the business mailbox, Messages in CareHub) is public, with no size or type
--     limit. Its storage policies are "message-files insert" (INSERT for anon and authenticated, check only the bucket)
--     and "message-files read" (SELECT for anon and authenticated, every object). So anyone holding the project's
--     public key, signed out included, can list every business's attachment names, download them, and upload any file
--     of any size (free file hosting). Live contents: 1 object, 2.3 MB, uploaded 2026-07-13.
--   * `internal_messages`, `internal_message_recipients` and `internal_message_files` grant TRUNCATE to anon and
--     authenticated. PostgREST has no TRUNCATE, so this is not reachable from the apps; it is removed as defence in
--     depth, as carehub_20270302 did for `products`.
--
-- Fix:
--   * Uploads need a signed-in user. CareHub's sbUpload() sends the user's session (fetchWithSession), and Messages is
--     only reachable signed in, so no feature changes.
--   * The listing policy is dropped. A public bucket serves /storage/v1/object/public/... without any SELECT policy, so
--     the stored file_url links keep working; what stops is listing and API reads of every object.
--   * A 25 MB size limit. File types are not restricted: the app sends application/octet-stream for a file the browser
--     cannot type, and attachments are documents of any kind.
--   * TRUNCATE revoked from anon and authenticated on the three mailbox tables.
--
-- Not fixed here (follow-ups, CODE_AUDIT A63 / A104):
--   * The files stay downloadable by anyone who has a link. Making the bucket private needs the app to show
--     attachments through sbSignUrl() (already used for private buckets) instead of the stored public URL.
--   * Who may read, edit and delete mailbox rows (A63): every member of the business today. Needs the owner's decision
--     on whether the Owner reads all correspondence, then a participant-scoped policy and a server-side sender check.
--
-- Security implications: narrows access only. Signed-out visitors lose upload and list; signed-in users lose list.
-- Nobody gains access.
--
-- Rollback (restores the previous state exactly):
--   begin;
--   drop policy if exists "signed-in users upload message files" on storage.objects;
--   create policy "message-files insert" on storage.objects for insert to anon, authenticated
--     with check (bucket_id = 'message-files');
--   create policy "message-files read" on storage.objects for select to anon, authenticated
--     using (bucket_id = 'message-files');
--   update storage.buckets set file_size_limit = null where id = 'message-files';
--   grant truncate on public.internal_messages, public.internal_message_recipients, public.internal_message_files
--     to anon, authenticated;
--   commit;
--
-- Safe to run twice. Runs as one transaction.

begin;

drop policy if exists "message-files insert" on storage.objects;
drop policy if exists "message-files read" on storage.objects;
drop policy if exists "signed-in users upload message files" on storage.objects;

create policy "signed-in users upload message files" on storage.objects
  for insert to authenticated with check (bucket_id = 'message-files');

update storage.buckets set file_size_limit = 26214400 where id = 'message-files';

revoke truncate on public.internal_messages, public.internal_message_recipients, public.internal_message_files
  from anon, authenticated;

commit;

-- Verification (expect one INSERT policy for {authenticated}, no SELECT policy, a 26214400 limit, and no TRUNCATE rows):
select policyname, cmd, roles from pg_policies
 where schemaname = 'storage' and tablename = 'objects'
   and (coalesce(qual, '') ~ 'message-files' or coalesce(with_check, '') ~ 'message-files');
select id, public, file_size_limit from storage.buckets where id = 'message-files';
select grantee, table_name from information_schema.role_table_grants
 where table_schema = 'public' and table_name like 'internal_message%' and privilege_type = 'TRUNCATE'
   and grantee in ('anon', 'authenticated');
-- Then, signed in to CareHub: send a message with an attachment and open the attachment from the thread.
