-- carehub_20270405_support_guest_chat
--
-- Needs carehub_20270404_support_live_chat.
--
-- Makes the Help chat work like a website chat: for visitors who are not signed in, and with instant updates.
--   1. Visitors (requester_kind 'guest') can start and continue a chat through POST /api/support-guest only. The API
--      gives the browser a random 256-bit token; the database keeps only its SHA-256 and the visitor's keyed IP hash.
--      Every guest function is service-role only, rate limited here and in the API.
--   2. support_tickets.live_key: a random key per conversation, separate from the ticket id (which appears in
--      notification links). It names the realtime channel 'support-live:<live_key>' that carries:
--        * 'changed' signals sent by the database when a visible message arrives or the status/assignee changes
--          (payload: nothing but a timestamp; the apps re-read the conversation through the normal functions);
--        * typing indicators and "who is in the chat" presence, sent by the browsers themselves.
--      Only people who can read the conversation are given the key (support_conversation / support_guest_conversation).
--   3. support_public_info() becomes readable by anon, so the chat button on public pages can show the live status.
--      It returns categories, published hours, the reply target and a yes/no for "an agent is online".
--   4. Guest notifications: no "request received" e-mail (an anonymous form must not send mail to any address typed
--      into it); a staff reply sends support_guest_reply, which tells the visitor to reopen the chat in the same
--      browser and never carries the message or a sign-in link.
--
-- Security implications
--   * A guest token is a bearer secret for one conversation; it is never stored in clear, never e-mailed and never in
--     a URL. Losing it loses access to that conversation only.
--   * Realtime channels named by live_key are public broadcast channels: anyone holding the key could see typing
--     signals and change notices for that conversation, never message text. The key is 122 random bits and is handed
--     only to the conversation's own viewers.
--   * Abuse: per-IP (hashed) and per-address limits on new guest chats, a global flood brake, 30 guest messages per
--     conversation per hour, message length 1–5000, name 2–80, valid e-mail.
--
-- Rollback: drop the triggers support_messages_live_signal / support_tickets_live_signal and their function, drop the
-- support_guest_* functions and support_guest_access, revoke anon on support_public_info, restore
-- _support_notify_customer and support_conversation from carehub_20270403, and re-add the requester_kind check
-- without 'guest' once no guest rows remain. live_key can stay.

do $$
begin
  if to_regprocedure('public.support_heartbeat(boolean)') is null then
    raise exception 'apply carehub_20270404_support_live_chat first';
  end if;
end $$;

-- ── 1. Columns and tables ──────────────────────────────────────────────────────────────────────────────────────────
alter table public.support_tickets drop constraint if exists support_tickets_requester_kind_check;
alter table public.support_tickets add constraint support_tickets_requester_kind_check
  check (requester_kind is null or requester_kind in ('owner', 'staff', 'affiliate', 'agent', 'user', 'guest'));

alter table public.support_tickets add column if not exists live_key uuid not null default gen_random_uuid();
create unique index if not exists support_tickets_live_key_key on public.support_tickets (live_key);
create index if not exists support_tickets_guest_email_idx on public.support_tickets (lower(requester_email), created_at)
  where requester_kind = 'guest';

create table if not exists public.support_guest_access (
  ticket_id uuid primary key references public.support_tickets(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  ip_hash text check (ip_hash is null or length(ip_hash) <= 128),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index if not exists support_guest_access_ip_idx on public.support_guest_access (ip_hash, created_at);

-- ── 2. Instant change signals ──────────────────────────────────────────────────────────────────────────────────────
-- Best effort: a missing or failing realtime never blocks saving a message.
create or replace function public._support_live_signal(p_live_key uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_live_key is null or to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then return; end if;
  begin
    execute 'select realtime.send($1, $2, $3, false)'
      using jsonb_build_object('at', now()), 'changed', 'support-live:' || p_live_key::text;
  exception when others then
    raise warning 'support live signal failed: %', sqlerrm;
  end;
end $$;

create or replace function public.support_live_signal_trigger()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_table_name = 'support_messages' then
    if not new.is_internal then
      perform public._support_live_signal((select t.live_key from public.support_tickets t where t.id = new.ticket_id));
    end if;
  elsif new.status is distinct from old.status or new.assignee_user_id is distinct from old.assignee_user_id then
    perform public._support_live_signal(new.live_key);
  end if;
  return null;
end $$;

drop trigger if exists support_messages_live_signal on public.support_messages;
create trigger support_messages_live_signal after insert on public.support_messages
  for each row execute function public.support_live_signal_trigger();
drop trigger if exists support_tickets_live_signal on public.support_tickets;
create trigger support_tickets_live_signal after update of status, assignee_user_id on public.support_tickets
  for each row execute function public.support_live_signal_trigger();

-- ── 3. Notifications: as in carehub_20270403, plus the guest rules ──────────────────────────────────────────────────
create or replace function public._support_notify_customer(p_ticket_id uuid, p_kind text, p_source_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.support_tickets;
  v_staff_id uuid;
  v_title text;
  v_event text;
begin
  select * into t from public.support_tickets where id = p_ticket_id;
  v_title := case p_kind
    when 'received' then 'Support request received'
    when 'reply' then 'Support replied to your request'
    when 'awaiting_customer' then 'Support needs more information'
    when 'resolved' then 'Your support request was resolved'
    when 'closed' then 'Your support request was closed'
    else 'Support request updated' end;

  begin
    if t.business_id is not null then
      select s.id into v_staff_id from public.staff s
       where s.business_id = t.business_id and lower(s.email) = lower(t.requester_email) and s.status = 'active' limit 1;
      insert into public.staff_notifications (business_id, staff_id, is_owner, kind, title, body, link)
      values (t.business_id, v_staff_id, v_staff_id is null, 'support', v_title,
              t.reference || ' · ' || left(t.subject, 120), '/dashboard/support?ticket=' || t.id::text);
    end if;
  exception when others then
    perform public._support_log(t.id, 'system', 'notification_failed', null, null, jsonb_build_object('channel', 'in_app', 'kind', p_kind, 'error', left(sqlerrm, 300)));
  end;

  if t.requester_kind = 'guest' then
    -- An anonymous form must not send mail to whatever address is typed into it: only a person's reply e-mails a guest.
    v_event := case when p_kind in ('reply', 'awaiting_customer') then 'support_guest_reply' end;
  else
    v_event := case p_kind when 'received' then 'support_request_received' when 'reply' then 'support_reply'
                           when 'awaiting_customer' then 'support_reply' when 'resolved' then 'support_resolved' end;
  end if;
  if v_event is null or coalesce(t.requester_email, '') !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    return;
  end if;
  begin
    perform public.enqueue_business_email_event('carehub', v_event, t.requester_email,
      jsonb_build_object('reference', t.reference, 'subject', left(regexp_replace(t.subject, '[[:cntrl:]]', ' ', 'g'), 160)),
      coalesce(p_source_id, gen_random_uuid()));
  exception when others then
    perform public._support_log(t.id, 'system', 'notification_failed', null, null, jsonb_build_object('channel', 'email', 'kind', p_kind, 'error', left(sqlerrm, 300)));
  end;
end $$;

-- ── 4. Conversation view: as in carehub_20270403, plus live_key ────────────────────────────────────────────────────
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
       'live_key', t.live_key),
    'messages', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'body', m.body, 'author_kind', m.author_kind,
                                 'author_name', case when m.author_kind = 'support' and not p_staff then 'CareHub Support' else m.author_name end,
                                 'is_internal', m.is_internal, 'created_at', m.created_at,
                                 'mine', case when p_viewer is null then m.author_kind = 'customer' else m.author_user_id = p_viewer end)
                                 order by m.created_at, m.id)
                            from public.support_messages m where m.ticket_id = t.id and (p_staff or not m.is_internal)), '[]'::jsonb),
    'events', case when p_staff then coalesce((select jsonb_agg(jsonb_build_object('action', e.action, 'from_status', e.from_status, 'to_status', e.to_status,
                                 'actor_kind', e.actor_kind, 'actor_name', (select s.display_name from public.support_staff s where s.user_id = e.actor_user_id),
                                 'metadata', e.metadata, 'created_at', e.created_at) order by e.created_at, e.id)
                            from public.support_events e where e.ticket_id = t.id), '[]'::jsonb) end,
    'viewer', case when p_staff then 'support' else 'customer' end,
    'can_act', p_staff and public._support_staff_can_act(t.id),
    'support_role', case when p_viewer is null then null else public.support_role() end)
$$;

create or replace function public.support_conversation(p_ticket_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_staff boolean := public._support_staff_can_view(p_ticket_id);
  t public.support_tickets;
begin
  if not v_staff and not public._support_customer_can_view(p_ticket_id) then
    raise exception 'Conversation not found.' using errcode = '42501';
  end if;
  select * into t from public.support_tickets where id = p_ticket_id;
  return public._support_conversation_json(t, v_staff, auth.uid());
end $$;

-- ── 5. Guests (service role only, through POST /api/support-guest) ─────────────────────────────────────────────────
create or replace function public._support_guest_ticket(p_token_hash text)
returns public.support_tickets language sql stable security definer set search_path = public, pg_temp as $$
  select t.* from public.support_guest_access g join public.support_tickets t on t.id = g.ticket_id
   where g.token_hash = lower(coalesce(p_token_hash, '')) and t.requester_kind = 'guest'
$$;

create or replace function public.support_guest_start(p_token_hash text, p_ip_hash text, p_name text, p_email text, p_category text, p_message text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'));
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_message text := btrim(coalesce(p_message, ''));
  v_first text;
  v_subject text;
  v_target integer;
  t public.support_tickets;
  v_msg uuid;
begin
  if coalesce(p_token_hash, '') !~ '^[0-9a-f]{64}$' then raise exception 'Invalid chat token.'; end if;
  if length(v_name) not between 2 and 80 then raise exception 'Enter your name (2 to 80 characters).'; end if;
  if length(v_email) > 254 or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'Enter a valid email address.'; end if;
  if not exists (select 1 from public.support_categories where key = p_category and is_active) then raise exception 'Choose a category.'; end if;
  if length(v_message) not between 1 and 5000 then raise exception 'Write a message (up to 5000 characters).'; end if;
  if p_ip_hash is not null and (select count(*) from public.support_guest_access where ip_hash = p_ip_hash and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many new chats from this connection. Please continue an existing chat or try again later.';
  end if;
  if (select count(*) from public.support_tickets where requester_kind = 'guest' and lower(requester_email) = v_email and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many new chats for this email address. Please continue an existing chat or try again later.';
  end if;
  if (select count(*) from public.support_tickets where requester_kind = 'guest' and created_at > now() - interval '10 minutes') >= 200 then
    raise exception 'Support chat is very busy right now. Please try again in a few minutes.';
  end if;

  v_first := btrim(regexp_replace(split_part(v_message, E'\n', 1), '\s+', ' ', 'g'));
  v_subject := case when length(v_first) < 3 then 'Live chat'
                    when length(v_first) > 80 then rtrim(left(v_first, 79)) || '…' else v_first end;
  select response_target_hours into v_target from public.support_settings where id;
  insert into public.support_tickets (business_id, user_id, subject, body, status, priority, category, requester_email, requester_name,
                                      requester_kind, sla_due_at, last_activity_at)
  values (null, null, v_subject, v_message, 'open', 'medium', p_category, v_email, v_name, 'guest',
          case when v_target is not null then now() + make_interval(hours => v_target) end, now())
  returning * into t;
  insert into public.support_guest_access (ticket_id, token_hash, ip_hash) values (t.id, p_token_hash, left(p_ip_hash, 128));
  insert into public.support_messages (ticket_id, body, author_user_id, author_kind, author_name)
  values (t.id, v_message, null, 'customer', v_name) returning id into v_msg;
  perform public._support_log(t.id, 'customer', 'created', null, 'open', jsonb_build_object('category', p_category, 'requester_kind', 'guest'));
  perform public._support_notify_team(t.id, 'new', t.id);
  return jsonb_build_object('id', t.id, 'reference', t.reference, 'status', t.status, 'subject', t.subject,
                            'live_key', t.live_key, 'created_at', t.created_at);
end $$;

create or replace function public.support_guest_conversation(p_token_hash text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.support_tickets := public._support_guest_ticket(p_token_hash);
begin
  if t.id is null then raise exception 'Conversation not found.' using errcode = '42501'; end if;
  update public.support_guest_access set last_seen_at = now()
   where ticket_id = t.id and last_seen_at < now() - interval '1 minute';
  return public._support_conversation_json(t, false, null);
end $$;

create or replace function public.support_guest_reply(p_token_hash text, p_message text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.support_tickets := public._support_guest_ticket(p_token_hash);
  v_message text := btrim(coalesce(p_message, ''));
  v_next text;
  v_msg uuid;
begin
  if t.id is null then raise exception 'Conversation not found.' using errcode = '42501'; end if;
  if length(v_message) not between 1 and 5000 then raise exception 'Write a message (up to 5000 characters).'; end if;
  if (select count(*) from public.support_messages where ticket_id = t.id and author_kind = 'customer' and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'You have sent 30 messages in the last hour. Please wait a little before sending more.';
  end if;
  select * into t from public.support_tickets where id = t.id for update;
  if t.status = 'closed' then raise exception 'This conversation is closed. Start a new chat and mention %.', t.reference; end if;

  v_next := case when t.status = 'open' then 'open' else 'awaiting_support' end;
  insert into public.support_messages (ticket_id, body, author_user_id, author_kind, author_name)
  values (t.id, v_message, null, 'customer', t.requester_name) returning id into v_msg;
  update public.support_tickets
     set status = v_next, last_activity_at = now(), updated_at = now(),
         reopened_count = reopened_count + case when t.status = 'resolved' then 1 else 0 end,
         resolved_at = case when t.status = 'resolved' then null else resolved_at end
   where id = t.id;
  update public.support_guest_access set last_seen_at = now() where ticket_id = t.id;
  if t.status = 'resolved' then
    perform public._support_log(t.id, 'customer', 'reopened', t.status, v_next, '{}'::jsonb);
  end if;
  perform public._support_log(t.id, 'customer', 'message', t.status, v_next, jsonb_build_object('message_id', v_msg));
  perform public._support_notify_team(t.id, 'customer_replied', v_msg);
  return jsonb_build_object('id', t.id, 'status', v_next, 'message_id', v_msg);
end $$;

-- ── 6. E-mail catalog (where it exists) ────────────────────────────────────────────────────────────────────────────
do $$
begin
  if to_regclass('public.email_event_catalog') is null then
    raise notice 'email_event_catalog not installed: support_guest_reply is not registered';
    return;
  end if;
  insert into public.email_event_catalog (app, event_key, template_key, subject_template, from_email, reply_to, payload_schema, enabled,
                                          required_for_business, category, rollout_mode)
  values ('carehub', 'support_guest_reply', 'support_guest_reply', 'CareHub: new reply on your support chat {{reference}}',
     'CareHub <support@mail.carefindhub.com>', 'support@mail.carefindhub.com',
     '{"type":"object","required":["reference","subject"],"properties":{"reference":{"type":"string","maxLength":20,"pattern":"^SUP-[0-9]{4}-[0-9]{6}$"},"subject":{"type":"string","maxLength":160}},"additionalProperties":false}'::jsonb,
     true, false, 'transactional', 'live')
  on conflict (app, event_key) do nothing;
end $$;

-- ── 7. RLS and grants ──────────────────────────────────────────────────────────────────────────────────────────────
alter table public.support_guest_access enable row level security;
revoke all on public.support_guest_access from public, anon, authenticated, service_role;

revoke all on function public._support_live_signal(uuid) from public, anon, authenticated, service_role;
revoke all on function public.support_live_signal_trigger() from public, anon, authenticated, service_role;
revoke all on function public._support_conversation_json(public.support_tickets, boolean, uuid) from public, anon, authenticated, service_role;
revoke all on function public._support_guest_ticket(text) from public, anon, authenticated, service_role;
revoke all on function public._support_notify_customer(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.support_conversation(uuid) from public, anon;
grant execute on function public.support_conversation(uuid) to authenticated, service_role;
do $$
declare f text;
begin
  foreach f in array array['public.support_guest_start(text,text,text,text,text,text)', 'public.support_guest_conversation(text)',
                           'public.support_guest_reply(text,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
-- The live status on public pages: categories, published hours, reply target and a yes/no. Nothing personal.
grant execute on function public.support_public_info() to anon;

do $$
declare f text;
begin
  foreach f in array array['public.support_guest_start(text,text,text,text,text,text)', 'public.support_guest_conversation(text)',
                           'public.support_guest_reply(text,text)', 'public._support_guest_ticket(text)', 'public._support_live_signal(uuid)',
                           'public._support_conversation_json(public.support_tickets,boolean,uuid)'] loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then
      raise exception '% must not be callable from a browser', f;
    end if;
  end loop;
  if has_table_privilege('anon', 'public.support_guest_access', 'select') or has_table_privilege('authenticated', 'public.support_guest_access', 'select') then
    raise exception 'support_guest_access must not be readable';
  end if;
  if not has_function_privilege('anon', 'public.support_public_info()', 'execute') then
    raise exception 'support_public_info must be readable on public pages';
  end if;
  if has_function_privilege('anon', 'public.support_conversation(uuid)', 'execute') then
    raise exception 'support_conversation must not be callable by anon';
  end if;
end $$;
