-- carehub_20270406_support_routing_files
--
-- Needs carehub_20270405_support_guest_chat. NOT APPLIED when written: apply only with the owner's go-ahead.
--
-- Live chat that connects people to a person, and lets either side send pictures and PDFs.
--   1. Automatic routing to people (no AI). While "auto-assign" is on (default), a waiting chat goes to the online
--      support admin or agent with the fewest open chats, up to `chats_per_agent` each (default 5). Oldest chat first.
--      Online = a support_heartbeat under 90 s old from someone who still holds an admin/agent role (or a platform
--      admin), exactly as carehub_20270404 decides "agent online". Routing runs on every new chat, every status or
--      assignee change and every heartbeat, so a chat waiting while everyone was busy is picked up the moment someone
--      frees up or comes online. A chat that routing gave to someone who then went offline before replying goes back to
--      the queue. Manual assignments are never undone by routing.
--   2. What the customer sees: the conversation now carries `agent` (name, online, since), `queue_position` while
--      waiting, `agent_online`, and `agent_events` (who joined or left, and when), so the chat can say "Connecting you
--      to an agent… you are number 2 in the queue" and then "Ada joined the chat". Replies show the agent's display
--      name instead of the generic "CareHub Support" (platform admins without a support profile still show as
--      CareHub Support). Internal notes stay hidden exactly as before.
--   3. Attachments: images (JPEG, PNG, WebP, GIF) and PDFs, at most 10 MB each and 5 per message, in the PRIVATE
--      bucket `support-files` at `<conversation id>/<random uuid>.<ext>`. A message may be only attachments.
--        * Signed-in customers and staff upload with their own session; the storage policy allows it only into a
--          conversation they may write to that is not closed, and at most 40 files an hour per person.
--        * Visitors upload through POST /api/support-guest, which asks support_guest_file_slot() for a path and
--          returns a one-time signed upload URL. At most 20 visitor files an hour per conversation.
--        * Sending a message with files: the database checks each object really exists in this conversation's
--          folder, was uploaded by the sender, and takes its size and type from storage (never from the browser).
--        * Reading: a file can be opened (signed link) by whoever uploaded it, and otherwise only by someone who can
--          see its message, so internal-note files stay with support. Visitors get signed links from the API after their token is checked.
--
-- Security implications
--   * Nothing here widens who can read a conversation. The storage policies reuse the conversation checks.
--   * Files are never public. Bucket limits (size, type) are enforced by storage itself as well as here.
--   * SVG, HTML and office documents are refused (they can carry scripts or macros).
--   * Routing only ever assigns to people who already have a support role; it grants nothing.
--
-- Not done here (follow-ups): files uploaded but never sent are not yet cleaned up (storage objects must be removed
-- through the Storage API, not SQL); no virus scanning (the type allow-list and private bucket limit the exposure).
--
-- Rollback: drop the triggers support_tickets_route, support_presence_route and support_tickets_assignment_stamp and
-- their functions, the new support_*_reply overloads, support_guest_file_slot, support_guest_file, support_routing_info,
-- admin_support_set_routing, the storage policies "support files: …" and the table support_attachments; restore the
-- 2-argument reply functions from carehub_20270403/20270405, _support_conversation_json from 20270405 and
-- _support_agent_online from 20270404. Columns may stay.

do $$
begin
  if to_regprocedure('public.support_guest_reply(text,text)') is null then
    raise exception 'apply carehub_20270405_support_guest_chat first';
  end if;
end $$;

-- ── 1. Columns ─────────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.support_settings add column if not exists auto_assign boolean not null default true;
alter table public.support_settings add column if not exists chats_per_agent integer not null default 5;
alter table public.support_settings drop constraint if exists support_settings_chats_per_agent_check;
alter table public.support_settings add constraint support_settings_chats_per_agent_check check (chats_per_agent between 1 and 50);

alter table public.support_tickets add column if not exists assigned_at timestamptz;
alter table public.support_tickets add column if not exists auto_assigned boolean not null default false;
create index if not exists support_tickets_waiting_idx on public.support_tickets (created_at, id)
  where assignee_user_id is null and status in ('open', 'awaiting_support');

alter table public.support_messages add column if not exists has_files boolean not null default false;
-- A message is text, attachments, or both. NOT VALID as before: rows already stored are not re-checked.
alter table public.support_messages drop constraint if exists support_messages_body_length;
alter table public.support_messages add constraint support_messages_body_length
  check (length(body) <= 5000 and (length(btrim(body)) >= 1 or has_files)) not valid;

create table if not exists public.support_attachments (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.support_tickets(id) on delete cascade,
  message_id uuid not null references public.support_messages(id) on delete cascade,
  storage_path text not null unique
    check (storage_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|pdf)$'),
  file_name text not null check (length(file_name) between 1 and 200),
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf')),
  size_bytes bigint not null check (size_bytes between 1 and 10485760),
  created_at timestamptz not null default now()
);
create index if not exists support_attachments_message_idx on public.support_attachments (message_id, created_at);
create index if not exists support_attachments_ticket_idx on public.support_attachments (ticket_id);

-- ── 2. Who is online, and routing ──────────────────────────────────────────────────────────────────────────────────
create or replace function public._support_online_agents()
returns table (user_id uuid, display_name text)
language sql stable security definer set search_path = public, pg_temp as $$
  select p.user_id, coalesce(s.display_name, 'CareHub Support')
    from public.support_presence p
    left join public.support_staff s on s.user_id = p.user_id and s.is_active and s.role in ('support_admin', 'support_agent')
   where p.last_seen_at > now() - interval '90 seconds'
     and (s.user_id is not null
          or exists (select 1 from auth.users u join public.businesses b on lower(b.email) = lower(u.email) and b.is_platform_admin
                      where u.id = p.user_id))
$$;

-- As in carehub_20270404, now through the one definition of "online".
create or replace function public._support_agent_online()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public._support_online_agents())
$$;

-- Stamps when (and whether by routing) a conversation got its current assignee.
create or replace function public.support_tickets_assignment_stamp()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if new.assignee_user_id is distinct from old.assignee_user_id then
    new.assigned_at := case when new.assignee_user_id is null then null else now() end;
    new.auto_assigned := new.assignee_user_id is not null and coalesce(current_setting('carehub.support_routing', true), '') = 'on';
  end if;
  return new;
end $$;
drop trigger if exists support_tickets_assignment_stamp on public.support_tickets;
create trigger support_tickets_assignment_stamp before update of assignee_user_id on public.support_tickets
  for each row execute function public.support_tickets_assignment_stamp();

create or replace function public._support_route()
returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_cfg public.support_settings;
  v_count integer := 0;
  v_agent uuid;
  r record;
begin
  select * into v_cfg from public.support_settings where id;
  if not coalesce(v_cfg.auto_assign, false) then return 0; end if;
  perform pg_advisory_xact_lock(hashtext('carehub.support.route'));
  perform set_config('carehub.support_routing', 'on', true);

  -- 1. Chats routing gave to someone who went offline (or switched to Away) before replying go back to the queue.
  for r in select t.id, t.assignee_user_id, t.status from public.support_tickets t
            where t.auto_assigned and t.assignee_user_id is not null and t.first_response_at is null
              and t.status in ('open', 'assigned', 'awaiting_support')
              and not exists (select 1 from public._support_online_agents() a where a.user_id = t.assignee_user_id)
            for update skip locked loop
    update public.support_tickets
       set assignee_user_id = null, status = case when status = 'assigned' then 'open' else status end, updated_at = now()
     where id = r.id;
    insert into public.support_events (ticket_id, actor_user_id, actor_kind, action, from_status, to_status, metadata)
    values (r.id, null, 'system', 'assigned', r.status, case when r.status = 'assigned' then 'open' else r.status end,
            jsonb_build_object('from', r.assignee_user_id, 'to', null, 'auto', true, 'reason', 'agent_offline'));
  end loop;

  -- 2. Oldest waiting chat first, to the online person with the fewest open chats (then the longest since their last).
  for r in select t.id, t.status from public.support_tickets t
            where t.assignee_user_id is null and t.status in ('open', 'awaiting_support')
            order by t.created_at, t.id
            limit 50
            for update skip locked loop
    v_agent := null;
    select a.user_id into v_agent
      from public._support_online_agents() a
      cross join lateral (
        select count(*) as n, max(x.assigned_at) as last_at from public.support_tickets x
         where x.assignee_user_id = a.user_id and x.status not in ('resolved', 'closed')
           and x.last_activity_at > now() - interval '12 hours') l
     where l.n < v_cfg.chats_per_agent
     order by l.n, l.last_at nulls first, a.user_id
     limit 1;
    exit when v_agent is null;
    update public.support_tickets
       set assignee_user_id = v_agent, status = case when status = 'open' then 'assigned' else status end, updated_at = now()
     where id = r.id;
    insert into public.support_events (ticket_id, actor_user_id, actor_kind, action, from_status, to_status, metadata)
    values (r.id, null, 'system', 'assigned', r.status, case when r.status = 'open' then 'assigned' else r.status end,
            jsonb_build_object('from', null, 'to', v_agent, 'auto', true));
    v_count := v_count + 1;
  end loop;

  perform set_config('carehub.support_routing', '', true);
  return v_count;
end $$;

-- Best effort: a routing failure never blocks a message, a status change or a heartbeat.
create or replace function public.support_route_trigger()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(current_setting('carehub.support_routing', true), '') = 'on' then return null; end if;
  begin
    perform public._support_route();
  exception when others then
    raise warning 'support routing failed: %', sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists support_tickets_route on public.support_tickets;
create trigger support_tickets_route after insert or update of status, assignee_user_id on public.support_tickets
  for each statement execute function public.support_route_trigger();
drop trigger if exists support_presence_route on public.support_presence;
create trigger support_presence_route after insert or update or delete on public.support_presence
  for each statement execute function public.support_route_trigger();

-- ── 3. Attachments: checks used by storage policies and by the reply functions ─────────────────────────────────────
create or replace function public._support_file_type(p_ext text)
returns text language sql immutable set search_path = public, pg_temp as $$
  select case p_ext when 'jpg' then 'image/jpeg' when 'png' then 'image/png' when 'webp' then 'image/webp'
                    when 'gif' then 'image/gif' when 'pdf' then 'application/pdf' end
$$;

-- Signed-in upload: into a conversation the caller may write to, not closed, and not too many files this hour.
create or replace function public._support_can_upload(p_name text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  -- (the CASE keeps the uuid cast from ever seeing a name that failed the shape check)
  select auth.uid() is not null
     and exists (select 1 from public.support_tickets t
                  where t.id = case when coalesce(p_name, '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|pdf)$'
                                    then split_part(p_name, '/', 1)::uuid end
                    and t.status <> 'closed'
                    and (public._support_customer_can_view(t.id) or public._support_staff_can_act(t.id)))
     and (select count(*) from storage.objects o
           where o.bucket_id = 'support-files' and coalesce(o.owner::text, o.owner_id) = auth.uid()::text
             and o.created_at > now() - interval '1 hour') < 40
$$;

-- Reading a file needs seeing its message (internal-note files stay with support).
create or replace function public._support_can_read_file(p_name text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.support_attachments a join public.support_messages m on m.id = a.message_id
     where a.storage_path = p_name
       and (public._support_staff_can_view(a.ticket_id) or (not m.is_internal and public._support_customer_can_view(a.ticket_id))))
$$;

-- Links uploaded objects to a new message. p_owner: the sender's user id, or null for a visitor (uploaded by the API).
create or replace function public._support_attach(p_ticket_id uuid, p_message_id uuid, p_files jsonb, p_owner uuid)
returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f jsonb;
  v_path text;
  v_ext text;
  v_name text;
  v_size bigint;
  v_type text;
  v_owner text;
  v_found boolean;
  v_n integer := 0;
begin
  if to_regclass('storage.objects') is null then raise exception 'File uploads are not available right now.'; end if;
  if jsonb_typeof(p_files) is distinct from 'array' or jsonb_array_length(p_files) > 5 then
    raise exception 'Attach up to 5 files at a time.';
  end if;
  for f in select value from jsonb_array_elements(p_files) loop
    v_path := case when jsonb_typeof(f) = 'object' then f->>'path' end;
    if coalesce(v_path, '') !~ ('^' || p_ticket_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|pdf)$') then
      raise exception 'That file was not uploaded to this conversation.';
    end if;
    v_ext := substring(v_path from '\.([a-z]+)$');
    select true, (o.metadata->>'size')::bigint, lower(o.metadata->>'mimetype'), coalesce(o.owner::text, o.owner_id)
      into v_found, v_size, v_type, v_owner
      from storage.objects o where o.bucket_id = 'support-files' and o.name = v_path;
    if not coalesce(v_found, false) or v_owner is distinct from p_owner::text then
      raise exception 'That file was not uploaded to this conversation.';
    end if;
    if v_type is distinct from public._support_file_type(v_ext) then
      raise exception 'Only pictures (JPEG, PNG, WebP, GIF) and PDF files can be sent.';
    end if;
    if v_size is null or v_size not between 1 and 10485760 then raise exception 'Each file must be 10 MB or smaller.'; end if;
    if exists (select 1 from public.support_attachments a where a.storage_path = v_path) then
      raise exception 'That file has already been sent.';
    end if;
    v_name := left(btrim(regexp_replace(coalesce(f->>'name', ''), '[[:cntrl:]/\\]+', ' ', 'g')), 200);
    if v_name = '' then v_name := 'file.' || v_ext; end if;
    insert into public.support_attachments (ticket_id, message_id, storage_path, file_name, content_type, size_bytes)
    values (p_ticket_id, p_message_id, v_path, v_name, v_type, v_size);
    v_n := v_n + 1;
    v_found := false;
  end loop;
  return v_n;
end $$;

-- ── 4. Conversation view: as in carehub_20270405, plus connection state and attachments ────────────────────────────
create or replace function public._support_conversation_json(t public.support_tickets, p_staff boolean, p_viewer uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'ticket', jsonb_build_object('id', t.id, 'reference', t.reference, 'subject', t.subject, 'category', t.category,
       'category_label', (select label from public.support_categories where key = t.category), 'status', t.status, 'priority', t.priority,
       'created_at', t.created_at, 'last_activity_at', t.last_activity_at, 'first_response_at', t.first_response_at,
       'resolved_at', t.resolved_at, 'closed_at', t.closed_at, 'reopened_count', t.reopened_count,
       'requester_name', t.requester_name, 'requester_kind', t.requester_kind,
       'requester_email', case when p_staff then t.requester_email end,
       'business_name', (select b.name from public.businesses b where b.id = t.business_id),
       'assignee_user_id', case when p_staff then t.assignee_user_id end,
       'assignee_name', (select s.display_name from public.support_staff s where s.user_id = t.assignee_user_id),
       'sla_due_at', case when p_staff then t.sla_due_at end,
       'live_key', t.live_key,
       'assigned_at', t.assigned_at,
       'agent', case when t.assignee_user_id is not null then jsonb_build_object(
                  'name', coalesce((select s.display_name from public.support_staff s where s.user_id = t.assignee_user_id), 'CareHub Support'),
                  'online', exists (select 1 from public._support_online_agents() a where a.user_id = t.assignee_user_id),
                  'since', t.assigned_at) end,
       'queue_position', case when t.assignee_user_id is null and t.status in ('open', 'awaiting_support') then
                  1 + (select count(*) from public.support_tickets q
                        where q.assignee_user_id is null and q.status in ('open', 'awaiting_support')
                          and (q.created_at, q.id) < (t.created_at, t.id)) end,
       'agent_online', public._support_agent_online()),
    'messages', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'body', m.body, 'author_kind', m.author_kind,
                                 'author_name', case when m.author_kind = 'support' then coalesce(m.author_name, 'CareHub Support') else m.author_name end,
                                 'is_internal', m.is_internal, 'created_at', m.created_at,
                                 'mine', case when p_viewer is null then m.author_kind = 'customer' else m.author_user_id = p_viewer end,
                                 'attachments', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.file_name, 'type', a.content_type,
                                                                  'size', a.size_bytes, 'path', a.storage_path) order by a.created_at, a.id)
                                                            from public.support_attachments a where a.message_id = m.id), '[]'::jsonb))
                                 order by m.created_at, m.id)
                            from public.support_messages m where m.ticket_id = t.id and (p_staff or not m.is_internal)), '[]'::jsonb),
    'agent_events', coalesce((select jsonb_agg(jsonb_build_object(
                                 'at', e.created_at,
                                 'left', case when e.metadata->>'from' is not null then
                                           coalesce((select s.display_name from public.support_staff s where s.user_id::text = e.metadata->>'from'), 'CareHub Support') end,
                                 'joined', case when e.metadata->>'to' is not null then
                                           coalesce((select s.display_name from public.support_staff s where s.user_id::text = e.metadata->>'to'), 'CareHub Support') end)
                                 order by e.created_at, e.id)
                            from public.support_events e where e.ticket_id = t.id and e.action = 'assigned'), '[]'::jsonb),
    'events', case when p_staff then coalesce((select jsonb_agg(jsonb_build_object('action', e.action, 'from_status', e.from_status, 'to_status', e.to_status,
                                 'actor_kind', e.actor_kind, 'actor_name', (select s.display_name from public.support_staff s where s.user_id = e.actor_user_id),
                                 'metadata', e.metadata, 'created_at', e.created_at) order by e.created_at, e.id)
                            from public.support_events e where e.ticket_id = t.id), '[]'::jsonb) end,
    'viewer', case when p_staff then 'support' else 'customer' end,
    'can_act', p_staff and public._support_staff_can_act(t.id),
    'support_role', case when p_viewer is null then null else public.support_role() end)
$$;

-- ── 5. Replies with attachments (the earlier signatures now call these) ────────────────────────────────────────────
create or replace function public.support_customer_reply(p_ticket_id uuid, p_message text, p_files jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.support_tickets;
  v_message text := btrim(coalesce(p_message, ''));
  v_files jsonb := coalesce(p_files, '[]'::jsonb);
  v_has_files boolean;
  v_next text;
  v_msg uuid;
begin
  if not public._support_customer_can_view(p_ticket_id) then
    raise exception 'Conversation not found.' using errcode = '42501';
  end if;
  if jsonb_typeof(v_files) <> 'array' then raise exception 'Attach up to 5 files at a time.'; end if;
  v_has_files := jsonb_array_length(v_files) > 0;
  if length(v_message) > 5000 or (length(v_message) = 0 and not v_has_files) then
    raise exception 'Write a message (up to 5000 characters).';
  end if;
  if (select count(*) from public.support_messages where author_user_id = auth.uid() and author_kind = 'customer' and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'You have sent 30 messages in the last hour. Please wait a little before sending more.';
  end if;
  select * into t from public.support_tickets where id = p_ticket_id for update;
  if t.status = 'closed' then raise exception 'This conversation is closed. Start a new conversation and mention %.', t.reference; end if;

  v_next := case when t.status = 'open' then 'open' else 'awaiting_support' end;
  insert into public.support_messages (ticket_id, body, author_user_id, author_kind, author_name, has_files)
  values (t.id, v_message, auth.uid(), 'customer', coalesce(t.requester_name, null), v_has_files) returning id into v_msg;
  if v_has_files then perform public._support_attach(t.id, v_msg, v_files, auth.uid()); end if;
  update public.support_tickets
     set status = v_next, last_activity_at = now(), updated_at = now(),
         reopened_count = reopened_count + case when t.status = 'resolved' then 1 else 0 end,
         resolved_at = case when t.status = 'resolved' then null else resolved_at end
   where id = t.id;
  if t.status = 'resolved' then
    perform public._support_log(t.id, 'customer', 'reopened', t.status, v_next, '{}'::jsonb);
  end if;
  perform public._support_log(t.id, 'customer', 'message', t.status, v_next, jsonb_build_object('message_id', v_msg, 'files', jsonb_array_length(v_files)));
  perform public._support_notify_team(t.id, 'customer_replied', v_msg);
  return jsonb_build_object('id', t.id, 'status', v_next, 'message_id', v_msg);
end $$;

create or replace function public.support_customer_reply(p_ticket_id uuid, p_message text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return public.support_customer_reply(p_ticket_id, p_message, '[]'::jsonb);
end $$;

create or replace function public.support_staff_reply(p_ticket_id uuid, p_message text, p_internal boolean, p_next_status text, p_files jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.support_tickets;
  v_message text := btrim(coalesce(p_message, ''));
  v_files jsonb := coalesce(p_files, '[]'::jsonb);
  v_has_files boolean;
  v_name text;
  v_next text;
  v_msg uuid;
begin
  if not public._support_staff_can_act(p_ticket_id) then
    raise exception 'You cannot reply to this conversation.' using errcode = '42501';
  end if;
  if jsonb_typeof(v_files) <> 'array' then raise exception 'Attach up to 5 files at a time.'; end if;
  v_has_files := jsonb_array_length(v_files) > 0;
  if length(v_message) > 5000 or (length(v_message) = 0 and not v_has_files) then
    raise exception 'Write a message (up to 5000 characters).';
  end if;
  if p_next_status is not null and p_next_status not in ('in_progress', 'awaiting_customer', 'resolved', 'closed') then
    raise exception 'Unknown status.';
  end if;
  select * into t from public.support_tickets where id = p_ticket_id for update;
  if t.status = 'closed' and not coalesce(p_internal, false) then raise exception 'Reopen the conversation before replying.'; end if;
  select coalesce(s.display_name, 'CareHub Support') into v_name from (select 1) one left join public.support_staff s on s.user_id = auth.uid();

  insert into public.support_messages (ticket_id, body, author_user_id, author_kind, author_name, is_internal, has_files)
  values (t.id, v_message, auth.uid(), 'support', v_name, coalesce(p_internal, false), v_has_files) returning id into v_msg;
  if v_has_files then perform public._support_attach(t.id, v_msg, v_files, auth.uid()); end if;

  if coalesce(p_internal, false) then
    v_next := coalesce(p_next_status, t.status);
    update public.support_tickets set status = v_next, updated_at = now(),
           resolved_at = case when v_next = 'resolved' then now() else resolved_at end, closed_at = case when v_next = 'closed' then now() else closed_at end
     where id = t.id;
    perform public._support_log(t.id, 'support', 'internal_note', t.status, v_next, jsonb_build_object('message_id', v_msg, 'files', jsonb_array_length(v_files)));
    return jsonb_build_object('id', t.id, 'status', v_next, 'message_id', v_msg);
  end if;

  v_next := coalesce(p_next_status, 'awaiting_customer');
  update public.support_tickets
     set status = v_next, last_activity_at = now(), updated_at = now(), first_response_at = coalesce(first_response_at, now()),
         assignee_user_id = coalesce(assignee_user_id, case when public.support_role() = 'support_agent' then auth.uid() end),
         resolved_at = case when v_next = 'resolved' then now() else resolved_at end, closed_at = case when v_next = 'closed' then now() else closed_at end
   where id = t.id;
  perform public._support_log(t.id, 'support', 'message', t.status, v_next, jsonb_build_object('message_id', v_msg, 'files', jsonb_array_length(v_files)));
  perform public._support_notify_customer(t.id, case when v_next in ('resolved', 'closed') then v_next else 'reply' end, v_msg);
  return jsonb_build_object('id', t.id, 'status', v_next, 'message_id', v_msg);
end $$;

create or replace function public.support_staff_reply(p_ticket_id uuid, p_message text, p_internal boolean default false, p_next_status text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return public.support_staff_reply(p_ticket_id, p_message, p_internal, p_next_status, '[]'::jsonb);
end $$;

create or replace function public.support_guest_reply(p_token_hash text, p_message text, p_files jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.support_tickets := public._support_guest_ticket(p_token_hash);
  v_message text := btrim(coalesce(p_message, ''));
  v_files jsonb := coalesce(p_files, '[]'::jsonb);
  v_has_files boolean;
  v_next text;
  v_msg uuid;
begin
  if t.id is null then raise exception 'Conversation not found.' using errcode = '42501'; end if;
  if jsonb_typeof(v_files) <> 'array' then raise exception 'Attach up to 5 files at a time.'; end if;
  v_has_files := jsonb_array_length(v_files) > 0;
  if length(v_message) > 5000 or (length(v_message) = 0 and not v_has_files) then
    raise exception 'Write a message (up to 5000 characters).';
  end if;
  if (select count(*) from public.support_messages where ticket_id = t.id and author_kind = 'customer' and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'You have sent 30 messages in the last hour. Please wait a little before sending more.';
  end if;
  select * into t from public.support_tickets where id = t.id for update;
  if t.status = 'closed' then raise exception 'This conversation is closed. Start a new chat and mention %.', t.reference; end if;

  v_next := case when t.status = 'open' then 'open' else 'awaiting_support' end;
  insert into public.support_messages (ticket_id, body, author_user_id, author_kind, author_name, has_files)
  values (t.id, v_message, null, 'customer', t.requester_name, v_has_files) returning id into v_msg;
  if v_has_files then perform public._support_attach(t.id, v_msg, v_files, null); end if;
  update public.support_tickets
     set status = v_next, last_activity_at = now(), updated_at = now(),
         reopened_count = reopened_count + case when t.status = 'resolved' then 1 else 0 end,
         resolved_at = case when t.status = 'resolved' then null else resolved_at end
   where id = t.id;
  update public.support_guest_access set last_seen_at = now() where ticket_id = t.id;
  if t.status = 'resolved' then
    perform public._support_log(t.id, 'customer', 'reopened', t.status, v_next, '{}'::jsonb);
  end if;
  perform public._support_log(t.id, 'customer', 'message', t.status, v_next, jsonb_build_object('message_id', v_msg, 'files', jsonb_array_length(v_files)));
  perform public._support_notify_team(t.id, 'customer_replied', v_msg);
  return jsonb_build_object('id', t.id, 'status', v_next, 'message_id', v_msg);
end $$;

create or replace function public.support_guest_reply(p_token_hash text, p_message text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return public.support_guest_reply(p_token_hash, p_message, '[]'::jsonb);
end $$;

-- Visitors (service role, through POST /api/support-guest): where to upload the next file, and one file to open.
create or replace function public.support_guest_file_slot(p_token_hash text, p_ext text)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.support_tickets := public._support_guest_ticket(p_token_hash);
begin
  if t.id is null then raise exception 'Conversation not found.' using errcode = '42501'; end if;
  if t.status = 'closed' then raise exception 'This conversation is closed. Start a new chat and mention %.', t.reference; end if;
  if public._support_file_type(p_ext) is null then raise exception 'Only pictures (JPEG, PNG, WebP, GIF) and PDF files can be sent.'; end if;
  if to_regclass('storage.objects') is null then raise exception 'File uploads are not available right now.'; end if;
  if (select count(*) from storage.objects o where o.bucket_id = 'support-files' and o.name like t.id::text || '/%'
         and o.created_at > now() - interval '1 hour') >= 20 then
    raise exception 'You have sent a lot of files in the last hour. Please wait a little before sending more.';
  end if;
  return t.id::text || '/' || gen_random_uuid()::text || '.' || p_ext;
end $$;

create or replace function public.support_guest_file(p_token_hash text, p_attachment_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  t public.support_tickets := public._support_guest_ticket(p_token_hash);
  a public.support_attachments;
begin
  if t.id is null then raise exception 'Conversation not found.' using errcode = '42501'; end if;
  select x.* into a from public.support_attachments x join public.support_messages m on m.id = x.message_id
   where x.id = p_attachment_id and x.ticket_id = t.id and not m.is_internal;
  if a.id is null then raise exception 'File not found.' using errcode = '42501'; end if;
  return jsonb_build_object('path', a.storage_path, 'name', a.file_name, 'type', a.content_type);
end $$;

-- ── 6. Routing settings ────────────────────────────────────────────────────────────────────────────────────────────
-- Support staff: the routing settings and who is online now with how many open chats.
create or replace function public.support_routing_info()
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.support_role() is null then raise exception 'Support staff only.' using errcode = '42501'; end if;
  return (select jsonb_build_object(
    'auto_assign', s.auto_assign, 'chats_per_agent', s.chats_per_agent,
    'waiting', (select count(*) from public.support_tickets t where t.assignee_user_id is null and t.status in ('open', 'awaiting_support')),
    'online', coalesce((select jsonb_agg(jsonb_build_object('user_id', a.user_id, 'name', a.display_name,
                          'open_chats', (select count(*) from public.support_tickets x where x.assignee_user_id = a.user_id
                                          and x.status not in ('resolved', 'closed') and x.last_activity_at > now() - interval '12 hours'))
                          order by a.display_name)
                         from public._support_online_agents() a), '[]'::jsonb))
    from public.support_settings s where s.id);
end $$;

create or replace function public.admin_support_set_routing(p_auto_assign boolean, p_chats_per_agent integer)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.support_role() is distinct from 'support_admin' then raise exception 'Support admins only.' using errcode = '42501'; end if;
  if p_chats_per_agent is null or p_chats_per_agent not between 1 and 50 then raise exception 'Chats per agent must be between 1 and 50.'; end if;
  update public.support_settings
     set auto_assign = coalesce(p_auto_assign, true), chats_per_agent = p_chats_per_agent, updated_at = now(), updated_by = auth.uid()
   where id;
  perform public._support_log(null, 'support', 'routing_updated', null, null,
    jsonb_build_object('auto_assign', coalesce(p_auto_assign, true), 'chats_per_agent', p_chats_per_agent));
  perform public._support_route();
end $$;

-- ── 7. Storage: private bucket support-files (skipped where there is no storage schema) ────────────────────────────
do $storage$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    raise notice 'No storage schema: support-files bucket not created';
    return;
  end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('support-files', 'support-files', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'])
  on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
  execute 'drop policy if exists "support files: upload to an open conversation" on storage.objects';
  execute 'drop policy if exists "support files: read attached files" on storage.objects';
  execute $p$create policy "support files: upload to an open conversation" on storage.objects for insert to authenticated
    with check (bucket_id = 'support-files' and public._support_can_upload(name))$p$;
  -- the uploader can always read their own upload (also what lets an upload return its row); everyone else needs
  -- to be able to see the message it was sent with
  execute $p$create policy "support files: read attached files" on storage.objects for select to authenticated
    using (bucket_id = 'support-files' and (owner_id = auth.uid()::text or public._support_can_read_file(name)))$p$;
  -- no UPDATE or DELETE policy: sent files are never replaced or removed through the API
end $storage$;

-- ── 8. RLS and grants ──────────────────────────────────────────────────────────────────────────────────────────────
alter table public.support_attachments enable row level security;
revoke all on public.support_attachments from public, anon, authenticated, service_role;
grant select on public.support_attachments to authenticated, service_role;
drop policy if exists "support attachments: who can see the message" on public.support_attachments;
create policy "support attachments: who can see the message" on public.support_attachments for select to authenticated
  using (public._support_can_read_file(storage_path));

do $$
declare f text;
begin
  -- private helpers
  foreach f in array array['public._support_online_agents()', 'public._support_route()', 'public.support_route_trigger()',
                           'public.support_tickets_assignment_stamp()', 'public._support_attach(uuid,uuid,jsonb,uuid)',
                           'public._support_agent_online()'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
  -- storage policy checks run as the caller, so the caller needs EXECUTE (each answers only for the caller)
  foreach f in array array['public._support_can_upload(text)', 'public._support_can_read_file(text)', 'public._support_file_type(text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
  -- signed-in API
  foreach f in array array['public.support_customer_reply(uuid,text,jsonb)', 'public.support_customer_reply(uuid,text)',
                           'public.support_staff_reply(uuid,text,boolean,text,jsonb)', 'public.support_staff_reply(uuid,text,boolean,text)',
                           'public.support_routing_info()', 'public.admin_support_set_routing(boolean,integer)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
  -- visitors: the CareHub API only
  foreach f in array array['public.support_guest_reply(text,text,jsonb)', 'public.support_guest_reply(text,text)',
                           'public.support_guest_file_slot(text,text)', 'public.support_guest_file(text,uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

do $$
declare f text;
begin
  foreach f in array array['public._support_route()', 'public._support_attach(uuid,uuid,jsonb,uuid)', 'public._support_online_agents()',
                           'public.support_guest_reply(text,text,jsonb)', 'public.support_guest_file_slot(text,text)', 'public.support_guest_file(text,uuid)'] loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then
      raise exception '% must not be callable from a browser', f;
    end if;
  end loop;
  if has_table_privilege('authenticated', 'public.support_attachments', 'insert') or has_table_privilege('anon', 'public.support_attachments', 'select') then
    raise exception 'support_attachments must be read-only for signed-in users and closed to anon';
  end if;
  if to_regclass('storage.buckets') is not null and exists (select 1 from storage.buckets where id = 'support-files' and public) then
    raise exception 'support-files must be private';
  end if;
end $$;
