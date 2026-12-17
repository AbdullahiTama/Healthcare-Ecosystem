-- carehub_20270403_customer_support
--
-- Status: NOT APPLIED. Written against the live schema read on 2026-12-16: support_tickets (11 columns) and
-- support_messages (5 columns) exist with 0 rows, readable and writable by platform admins only (policy FOR ALL), used by
-- the admin console's Ops inbox. They are EXTENDED here into the customer-support domain instead of creating a second
-- support system. internal_messages (staff correspondence) is not touched.
--
-- What this adds
--   * support_categories (8 seeded), support_staff (support_admin / support_agent / support_supervisor),
--     support_settings (working-hours text, response target, team mailbox: honest availability copy, never "online"),
--     support_events (append-only status history and audit).
--   * support_tickets: reference SUP-YYYY-NNNNNN, category, requester identity, assignee (an auth user), lifecycle
--     open -> assigned -> in_progress -> awaiting_customer / awaiting_support -> resolved -> closed, timing columns.
--   * support_messages: author (auth user), author kind (customer / support / system), is_internal (internal notes).
--   * Functions for customers (create, reply, read), for support staff (inbox, conversation, reply, internal note,
--     assign, status), analytics, and administration (staff, categories, settings).
--   * Notifications: in-app (staff_notifications, for business users) and e-mail through the catalog
--     (enqueue_business_email_event). Both are best effort inside a sub-transaction: a failure is recorded as a
--     support_events row and NEVER rolls back the saved conversation.
--
-- Security implications
--   * Nobody writes these tables directly (the old FOR ALL admin policy is dropped; INSERT/UPDATE/DELETE revoked from
--     every API role). The functions decide.
--   * A customer sees the conversations they started, and a business Owner sees the conversations of their business.
--     A staff member never sees a colleague's conversation. Internal notes and the event history are never visible to a
--     customer (RLS on is_internal, and the functions filter them too).
--   * Support agents see unassigned conversations and those assigned to them; supervisors read everything and change
--     nothing; support admins (and platform admins) do everything. Support roles grant no access to any business,
--     clinical or financial table: support functions return only the requester's name, e-mail and business name.
--   * Analytics return counts and durations only, never message content.

-- ── 1. Reference data ──────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.support_categories (
  key text primary key check (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  label text not null check (length(btrim(label)) between 2 and 80),
  description text check (description is null or length(description) <= 300),
  sort_order integer not null default 100,
  is_active boolean not null default true
);
insert into public.support_categories (key, label, description, sort_order) values
  ('registration_login', 'Registration and login', 'Signing up, verifying your email, signing in, passwords', 10),
  ('payments', 'Payments and transactions', 'Card, wallet and bank-transfer payments, receipts, refunds', 20),
  ('subscription', 'Subscription enquiries', 'Plans, renewals, limits and billing', 30),
  ('technical', 'Technical problems', 'Errors, something not loading or not saving', 40),
  ('business_verification', 'Business registration and verification', 'Approval of your business, documents, verification', 50),
  ('navigation_usage', 'Platform navigation and usage', 'How to do something in CareHub', 60),
  ('general_feedback', 'General enquiries and feedback', 'Questions, ideas and feedback', 70),
  ('complaint', 'Other complaints', 'Anything else you are not happy with', 80)
on conflict (key) do nothing;

create table if not exists public.support_staff (
  user_id uuid primary key,
  email text not null,
  display_name text not null check (length(btrim(display_name)) between 2 and 80),
  role text not null check (role in ('support_admin', 'support_agent', 'support_supervisor')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now()
);

create table if not exists public.support_settings (
  id boolean primary key default true check (id),
  -- Shown to customers as written. Leave empty rather than promise hours that are not staffed.
  working_hours_text text check (working_hours_text is null or length(working_hours_text) <= 200),
  response_target_hours integer check (response_target_hours is null or response_target_hours between 1 and 720),
  team_notification_email text check (team_notification_email is null or team_notification_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.support_settings (id) values (true) on conflict (id) do nothing;

-- ── 2. Extend tickets and messages ─────────────────────────────────────────────────────────────────────────────────
create sequence if not exists public.support_reference_seq;

alter table public.support_tickets
  add column if not exists reference text,
  add column if not exists category text references public.support_categories(key),
  add column if not exists requester_email text,
  add column if not exists requester_name text,
  add column if not exists requester_kind text,
  add column if not exists assignee_user_id uuid,
  add column if not exists last_activity_at timestamptz not null default now(),
  add column if not exists first_response_at timestamptz,
  add column if not exists resolved_at timestamptz,
  add column if not exists closed_at timestamptz,
  add column if not exists reopened_count integer not null default 0;

-- The table is empty in production; these keep any test or legacy row valid under the new lifecycle.
update public.support_tickets set status = 'in_progress' where status = 'triaged';
update public.support_tickets set status = 'awaiting_customer' where status = 'waiting';
alter table public.support_tickets drop constraint if exists support_tickets_status_check;
alter table public.support_tickets add constraint support_tickets_status_check
  check (status in ('open', 'assigned', 'in_progress', 'awaiting_customer', 'awaiting_support', 'resolved', 'closed'));
alter table public.support_tickets drop constraint if exists support_tickets_requester_kind_check;
alter table public.support_tickets add constraint support_tickets_requester_kind_check
  check (requester_kind is null or requester_kind in ('owner', 'staff', 'affiliate', 'agent', 'user'));
create unique index if not exists support_tickets_reference_key on public.support_tickets (reference);
create index if not exists support_tickets_user_idx on public.support_tickets (user_id, last_activity_at desc);
create index if not exists support_tickets_business_idx on public.support_tickets (business_id, last_activity_at desc);
create index if not exists support_tickets_queue_idx on public.support_tickets (status, assignee_user_id, last_activity_at desc);

create or replace function public.support_tickets_assign_reference()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  new.reference := 'SUP-' || to_char(now() at time zone 'Africa/Lagos', 'YYYY') || '-' || lpad(nextval('public.support_reference_seq')::text, 6, '0');
  return new;
end $$;
drop trigger if exists support_tickets_assign_reference on public.support_tickets;
create trigger support_tickets_assign_reference before insert on public.support_tickets
  for each row execute function public.support_tickets_assign_reference();
update public.support_tickets set reference = 'SUP-' || to_char(created_at at time zone 'Africa/Lagos', 'YYYY') || '-' || lpad(nextval('public.support_reference_seq')::text, 6, '0')
 where reference is null;

alter table public.support_messages
  add column if not exists author_user_id uuid,
  add column if not exists author_kind text not null default 'support',
  add column if not exists author_name text,
  add column if not exists is_internal boolean not null default false;
alter table public.support_messages drop constraint if exists support_messages_author_kind_check;
alter table public.support_messages add constraint support_messages_author_kind_check
  check (author_kind in ('customer', 'support', 'system') and (author_kind = 'support' or not is_internal));
alter table public.support_messages drop constraint if exists support_messages_body_length;
alter table public.support_messages add constraint support_messages_body_length check (length(btrim(body)) between 1 and 5000) not valid;
create index if not exists support_messages_ticket_idx on public.support_messages (ticket_id, created_at);

create table if not exists public.support_events (
  id bigserial primary key,
  ticket_id uuid references public.support_tickets(id) on delete cascade,
  actor_user_id uuid,
  actor_kind text not null check (actor_kind in ('customer', 'support', 'system')),
  action text not null,
  from_status text,
  to_status text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists support_events_ticket_idx on public.support_events (ticket_id, created_at);

create or replace function public.support_append_only()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = '42501';
end $$;
drop trigger if exists support_events_append_only on public.support_events;
create trigger support_events_append_only before update on public.support_events
  for each row execute function public.support_append_only();
-- Messages are never edited (a correction is a new message).
drop trigger if exists support_messages_append_only on public.support_messages;
create trigger support_messages_append_only before update on public.support_messages
  for each row execute function public.support_append_only();

-- ── 3. Who may see what ────────────────────────────────────────────────────────────────────────────────────────────
-- The caller's support role: platform admins are support admins; otherwise an active support_staff row; else null.
create or replace function public.support_role()
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when auth.uid() is null then null
    when public.is_platform_admin() then 'support_admin'
    else (select s.role from public.support_staff s where s.user_id = auth.uid() and s.is_active)
  end
$$;

create or replace function public._support_customer_can_view(p_ticket_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and exists (
    select 1 from public.support_tickets t
     where t.id = p_ticket_id
       and (t.user_id = auth.uid() or (t.business_id is not null and public.is_business_owner(t.business_id))))
$$;

create or replace function public._support_staff_can_view(p_ticket_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select case public.support_role()
    when 'support_admin' then true
    when 'support_supervisor' then true
    when 'support_agent' then exists (select 1 from public.support_tickets t where t.id = p_ticket_id
                                        and (t.assignee_user_id is null or t.assignee_user_id = auth.uid()))
    else false end
$$;

-- Support staff who may change a conversation: admins always; agents when it is theirs or unassigned.
create or replace function public._support_staff_can_act(p_ticket_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select case public.support_role()
    when 'support_admin' then true
    when 'support_agent' then exists (select 1 from public.support_tickets t where t.id = p_ticket_id
                                        and (t.assignee_user_id is null or t.assignee_user_id = auth.uid()))
    else false end
$$;

create or replace function public._support_log(p_ticket_id uuid, p_kind text, p_action text, p_from text, p_to text, p_meta jsonb)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.support_events (ticket_id, actor_user_id, actor_kind, action, from_status, to_status, metadata)
  values (p_ticket_id, auth.uid(), p_kind, p_action, p_from, p_to, coalesce(p_meta, '{}'::jsonb))
$$;

-- ── 4. Notifications (best effort: never roll back the conversation) ───────────────────────────────────────────────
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

  v_event := case p_kind when 'received' then 'support_request_received' when 'reply' then 'support_reply'
                         when 'awaiting_customer' then 'support_reply' when 'resolved' then 'support_resolved' end;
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

create or replace function public._support_notify_team(p_ticket_id uuid, p_kind text, p_source_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.support_tickets;
  v_to text;
begin
  select * into t from public.support_tickets where id = p_ticket_id;
  -- the assignee when there is one, otherwise the team mailbox
  select s.email into v_to from public.support_staff s where s.user_id = t.assignee_user_id and s.is_active;
  v_to := coalesce(v_to, (select team_notification_email from public.support_settings where id));
  if v_to is null then return; end if;
  begin
    perform public.enqueue_business_email_event('carehub', 'support_team_alert', v_to,
      jsonb_build_object('reference', t.reference, 'category', coalesce(t.category, 'other'),
                         'event', case p_kind when 'new' then 'New request' when 'customer_replied' then 'Customer replied'
                                              when 'assigned' then 'Assigned to you' else 'Needs attention' end),
      coalesce(p_source_id, gen_random_uuid()));
  exception when others then
    perform public._support_log(t.id, 'system', 'notification_failed', null, null, jsonb_build_object('channel', 'team_email', 'kind', p_kind, 'error', left(sqlerrm, 300)));
  end;
end $$;

-- ── 5. Customers ───────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.support_public_info()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'categories', coalesce((select jsonb_agg(jsonb_build_object('key', c.key, 'label', c.label, 'description', c.description) order by c.sort_order, c.label)
                              from public.support_categories c where c.is_active), '[]'::jsonb),
    'working_hours_text', s.working_hours_text,
    'response_target_hours', s.response_target_hours)
  from public.support_settings s where s.id
$$;

create or replace function public.support_create_conversation(p_business_id uuid, p_category text, p_subject text, p_message text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(btrim(coalesce(auth.email(), '')));
  v_kind text;
  v_name text;
  v_subject text := btrim(regexp_replace(coalesce(p_subject, ''), '[[:cntrl:]]', ' ', 'g'));
  v_message text := btrim(coalesce(p_message, ''));
  v_target integer;
  t public.support_tickets;
  v_msg uuid;
begin
  if v_uid is null then raise exception 'Sign in to contact support.' using errcode = '42501'; end if;
  if not exists (select 1 from public.support_categories where key = p_category and is_active) then
    raise exception 'Choose a category.';
  end if;
  if length(v_subject) not between 3 and 160 then raise exception 'Enter a short summary (3 to 160 characters).'; end if;
  if length(v_message) not between 1 and 5000 then raise exception 'Describe the issue (up to 5000 characters).'; end if;
  if (select count(*) from public.support_tickets where user_id = v_uid and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'You have opened 10 requests in the last hour. Add to an existing conversation, or try again later.';
  end if;

  if p_business_id is not null then
    if p_business_id not in (select public.current_business_ids()) then
      raise exception 'You do not belong to that business.' using errcode = '42501';
    end if;
    if public.is_business_owner(p_business_id) then
      v_kind := 'owner';
      select coalesce(nullif(b.owner, ''), b.name) into v_name from public.businesses b where b.id = public._billing_root(p_business_id);
    else
      v_kind := 'staff';
      select s.full_name into v_name from public.staff s where s.business_id = p_business_id and lower(s.email) = v_email and s.status = 'active' limit 1;
    end if;
  elsif exists (select 1 from public.affiliates a where a.user_id = v_uid) then
    v_kind := 'affiliate';
    select a.full_name into v_name from public.affiliates a where a.user_id = v_uid;
  elsif exists (select 1 from public.agents ag where lower(ag.contact_email) = v_email) then
    v_kind := 'agent';
    select ag.name into v_name from public.agents ag where lower(ag.contact_email) = v_email limit 1;
  else
    v_kind := 'user';
  end if;

  select response_target_hours into v_target from public.support_settings where id;
  insert into public.support_tickets (business_id, user_id, subject, body, status, priority, category, requester_email, requester_name,
                                      requester_kind, sla_due_at, last_activity_at)
  values (p_business_id, v_uid, v_subject, v_message, 'open', 'medium', p_category, v_email, nullif(left(btrim(coalesce(v_name, '')), 120), ''),
          v_kind, case when v_target is not null then now() + make_interval(hours => v_target) end, now())
  returning * into t;
  insert into public.support_messages (ticket_id, body, author_user_id, author_kind, author_name)
  values (t.id, v_message, v_uid, 'customer', t.requester_name) returning id into v_msg;
  perform public._support_log(t.id, 'customer', 'created', null, 'open', jsonb_build_object('category', p_category, 'requester_kind', v_kind));

  perform public._support_notify_customer(t.id, 'received', t.id);
  perform public._support_notify_team(t.id, 'new', t.id);
  return jsonb_build_object('id', t.id, 'reference', t.reference, 'status', t.status, 'created_at', t.created_at);
end $$;

-- A customer's follow-up. A resolved conversation reopens; a closed one is final (start a new one).
create or replace function public.support_customer_reply(p_ticket_id uuid, p_message text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.support_tickets;
  v_message text := btrim(coalesce(p_message, ''));
  v_next text;
  v_msg uuid;
begin
  if not public._support_customer_can_view(p_ticket_id) then
    raise exception 'Conversation not found.' using errcode = '42501';
  end if;
  if length(v_message) not between 1 and 5000 then raise exception 'Write a message (up to 5000 characters).'; end if;
  if (select count(*) from public.support_messages where author_user_id = auth.uid() and author_kind = 'customer' and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'You have sent 30 messages in the last hour. Please wait a little before sending more.';
  end if;
  select * into t from public.support_tickets where id = p_ticket_id for update;
  if t.status = 'closed' then raise exception 'This conversation is closed. Start a new conversation and mention %.', t.reference; end if;

  v_next := case when t.status = 'open' then 'open' else 'awaiting_support' end;
  insert into public.support_messages (ticket_id, body, author_user_id, author_kind, author_name)
  values (t.id, v_message, auth.uid(), 'customer', coalesce(t.requester_name, null)) returning id into v_msg;
  update public.support_tickets
     set status = v_next, last_activity_at = now(), updated_at = now(),
         reopened_count = reopened_count + case when t.status = 'resolved' then 1 else 0 end,
         resolved_at = case when t.status = 'resolved' then null else resolved_at end
   where id = t.id;
  if t.status = 'resolved' then
    perform public._support_log(t.id, 'customer', 'reopened', t.status, v_next, '{}'::jsonb);
  end if;
  perform public._support_log(t.id, 'customer', 'message', t.status, v_next, jsonb_build_object('message_id', v_msg));
  perform public._support_notify_team(t.id, 'customer_replied', v_msg);
  return jsonb_build_object('id', t.id, 'status', v_next, 'message_id', v_msg);
end $$;

-- Conversations visible to the caller as a customer (newest activity first).
create or replace function public.support_my_conversations(p_business_id uuid default null)
returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(x order by x.last_activity_at desc), '[]'::jsonb) from (
    select t.id, t.reference, t.subject, t.category, c.label as category_label, t.status, t.created_at, t.last_activity_at,
           t.requester_name, t.user_id = auth.uid() as is_mine,
           (select m.author_kind from public.support_messages m where m.ticket_id = t.id and not m.is_internal order by m.created_at desc limit 1) as last_author
      from public.support_tickets t left join public.support_categories c on c.key = t.category
     where auth.uid() is not null
       and (t.user_id = auth.uid() or (t.business_id is not null and public.is_business_owner(t.business_id)))
       and (p_business_id is null or t.business_id = p_business_id)
     order by t.last_activity_at desc limit 200) x
$$;

-- One conversation. Customers get the visible messages; support staff also get internal notes and the history.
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
  return jsonb_build_object(
    'ticket', jsonb_build_object('id', t.id, 'reference', t.reference, 'subject', t.subject, 'category', t.category,
       'category_label', (select label from public.support_categories where key = t.category), 'status', t.status, 'priority', t.priority,
       'created_at', t.created_at, 'last_activity_at', t.last_activity_at, 'first_response_at', t.first_response_at,
       'resolved_at', t.resolved_at, 'closed_at', t.closed_at, 'reopened_count', t.reopened_count,
       'requester_name', t.requester_name, 'requester_kind', t.requester_kind,
       'requester_email', case when v_staff then t.requester_email end,
       'business_name', (select b.name from public.businesses b where b.id = t.business_id),
       'assignee_user_id', case when v_staff then t.assignee_user_id end,
       'assignee_name', (select s.display_name from public.support_staff s where s.user_id = t.assignee_user_id),
       'sla_due_at', case when v_staff then t.sla_due_at end),
    'messages', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'body', m.body, 'author_kind', m.author_kind,
                                 'author_name', case when m.author_kind = 'support' and not v_staff then 'CareHub Support' else m.author_name end,
                                 'is_internal', m.is_internal, 'created_at', m.created_at, 'mine', m.author_user_id = auth.uid())
                                 order by m.created_at, m.id)
                            from public.support_messages m where m.ticket_id = t.id and (v_staff or not m.is_internal)), '[]'::jsonb),
    'events', case when v_staff then coalesce((select jsonb_agg(jsonb_build_object('action', e.action, 'from_status', e.from_status, 'to_status', e.to_status,
                                 'actor_kind', e.actor_kind, 'actor_name', (select s.display_name from public.support_staff s where s.user_id = e.actor_user_id),
                                 'metadata', e.metadata, 'created_at', e.created_at) order by e.created_at, e.id)
                            from public.support_events e where e.ticket_id = t.id), '[]'::jsonb) end,
    'viewer', case when v_staff then 'support' else 'customer' end,
    'can_act', v_staff and public._support_staff_can_act(t.id),
    'support_role', public.support_role());
end $$;

-- ── 6. Support staff ───────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.support_inbox(p_view text default 'all', p_status text default null, p_category text default null,
                                                p_search text default null, p_limit integer default 200)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role text := public.support_role();
begin
  if v_role is null then raise exception 'Support staff only.' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x order by x.last_activity_at desc) from (
    select t.id, t.reference, t.subject, t.category, c.label as category_label, t.status, t.priority, t.created_at, t.last_activity_at,
           t.first_response_at, t.sla_due_at, t.requester_name, t.requester_email, t.requester_kind, b.name as business_name,
           t.assignee_user_id, s.display_name as assignee_name, t.reopened_count,
           (select m.author_kind from public.support_messages m where m.ticket_id = t.id and not m.is_internal order by m.created_at desc limit 1) as last_author
      from public.support_tickets t
      left join public.support_categories c on c.key = t.category
      left join public.businesses b on b.id = t.business_id
      left join public.support_staff s on s.user_id = t.assignee_user_id
     where (v_role <> 'support_agent' or t.assignee_user_id is null or t.assignee_user_id = auth.uid())
       and case coalesce(p_view, 'all')
             when 'unassigned' then t.assignee_user_id is null and t.status not in ('resolved', 'closed')
             when 'mine' then t.assignee_user_id = auth.uid()
             when 'assigned' then t.assignee_user_id is not null and t.status not in ('resolved', 'closed')
             when 'pending' then t.status in ('open', 'awaiting_support')
             when 'active' then t.status in ('assigned', 'in_progress', 'awaiting_customer')
             when 'resolved' then t.status = 'resolved'
             when 'closed' then t.status = 'closed'
             else true end
       and (p_status is null or p_status = '' or t.status = p_status)
       and (p_category is null or p_category = '' or t.category = p_category)
       and (p_search is null or btrim(p_search) = '' or t.reference ilike '%' || btrim(p_search) || '%' or t.subject ilike '%' || btrim(p_search) || '%'
            or t.requester_email ilike '%' || btrim(p_search) || '%' or coalesce(b.name, '') ilike '%' || btrim(p_search) || '%')
     order by t.last_activity_at desc
     limit least(greatest(coalesce(p_limit, 200), 1), 500)) x), '[]'::jsonb);
end $$;

-- Reply to the customer, or (p_internal) add an internal note. p_next_status optionally moves the conversation.
create or replace function public.support_staff_reply(p_ticket_id uuid, p_message text, p_internal boolean default false, p_next_status text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.support_tickets;
  v_message text := btrim(coalesce(p_message, ''));
  v_name text;
  v_next text;
  v_msg uuid;
begin
  if not public._support_staff_can_act(p_ticket_id) then
    raise exception 'You cannot reply to this conversation.' using errcode = '42501';
  end if;
  if length(v_message) not between 1 and 5000 then raise exception 'Write a message (up to 5000 characters).'; end if;
  if p_next_status is not null and p_next_status not in ('in_progress', 'awaiting_customer', 'resolved', 'closed') then
    raise exception 'Unknown status.';
  end if;
  select * into t from public.support_tickets where id = p_ticket_id for update;
  if t.status = 'closed' and not coalesce(p_internal, false) then raise exception 'Reopen the conversation before replying.'; end if;
  select coalesce(s.display_name, 'CareHub Support') into v_name from (select 1) one left join public.support_staff s on s.user_id = auth.uid();

  insert into public.support_messages (ticket_id, body, author_user_id, author_kind, author_name, is_internal)
  values (t.id, v_message, auth.uid(), 'support', v_name, coalesce(p_internal, false)) returning id into v_msg;

  if coalesce(p_internal, false) then
    v_next := coalesce(p_next_status, t.status);
    update public.support_tickets set status = v_next, updated_at = now(),
           resolved_at = case when v_next = 'resolved' then now() else resolved_at end, closed_at = case when v_next = 'closed' then now() else closed_at end
     where id = t.id;
    perform public._support_log(t.id, 'support', 'internal_note', t.status, v_next, jsonb_build_object('message_id', v_msg));
    return jsonb_build_object('id', t.id, 'status', v_next, 'message_id', v_msg);
  end if;

  v_next := coalesce(p_next_status, 'awaiting_customer');
  update public.support_tickets
     set status = v_next, last_activity_at = now(), updated_at = now(), first_response_at = coalesce(first_response_at, now()),
         assignee_user_id = coalesce(assignee_user_id, case when public.support_role() = 'support_agent' then auth.uid() end),
         resolved_at = case when v_next = 'resolved' then now() else resolved_at end, closed_at = case when v_next = 'closed' then now() else closed_at end
   where id = t.id;
  perform public._support_log(t.id, 'support', 'message', t.status, v_next, jsonb_build_object('message_id', v_msg));
  perform public._support_notify_customer(t.id, case when v_next in ('resolved', 'closed') then v_next else 'reply' end, v_msg);
  return jsonb_build_object('id', t.id, 'status', v_next, 'message_id', v_msg);
end $$;

-- Assign to an active support admin or agent, or (admins) unassign with null. Agents may only take an unassigned
-- conversation for themselves.
create or replace function public.support_assign(p_ticket_id uuid, p_assignee uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.support_tickets; v_role text := public.support_role(); v_next text;
begin
  if v_role is null or v_role = 'support_supervisor' then raise exception 'You cannot assign conversations.' using errcode = '42501'; end if;
  select * into t from public.support_tickets where id = p_ticket_id for update;
  if not found then raise exception 'Conversation not found.' using errcode = 'P0002'; end if;
  if v_role = 'support_agent' and not (t.assignee_user_id is null and p_assignee = auth.uid()) then
    raise exception 'Agents can only take an unassigned conversation for themselves.' using errcode = '42501';
  end if;
  if p_assignee is not null and not exists (select 1 from public.support_staff s where s.user_id = p_assignee and s.is_active and s.role in ('support_admin', 'support_agent')) then
    raise exception 'Assign to an active support admin or agent.';
  end if;
  if t.assignee_user_id is not distinct from p_assignee then return; end if;
  v_next := case when p_assignee is not null and t.status = 'open' then 'assigned'
                 when p_assignee is null and t.status = 'assigned' then 'open' else t.status end;
  update public.support_tickets set assignee_user_id = p_assignee, status = v_next, updated_at = now() where id = t.id;
  perform public._support_log(t.id, 'support', 'assigned', t.status, v_next, jsonb_build_object('from', t.assignee_user_id, 'to', p_assignee));
  if p_assignee is not null and p_assignee <> auth.uid() then
    perform public._support_notify_team(t.id, 'assigned', gen_random_uuid());
  end if;
end $$;

create or replace function public.support_set_status(p_ticket_id uuid, p_status text, p_note text default null)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.support_tickets; v_reopen boolean;
begin
  if not public._support_staff_can_act(p_ticket_id) then raise exception 'You cannot change this conversation.' using errcode = '42501'; end if;
  if p_status not in ('in_progress', 'awaiting_customer', 'awaiting_support', 'resolved', 'closed') then raise exception 'Unknown status.'; end if;
  select * into t from public.support_tickets where id = p_ticket_id for update;
  if t.status = p_status then return; end if;
  v_reopen := t.status in ('resolved', 'closed') and p_status not in ('resolved', 'closed');
  update public.support_tickets
     set status = p_status, updated_at = now(), last_activity_at = now(),
         reopened_count = reopened_count + case when v_reopen then 1 else 0 end,
         resolved_at = case when p_status = 'resolved' then now() when v_reopen then null else resolved_at end,
         closed_at = case when p_status = 'closed' then now() when v_reopen then null else closed_at end
   where id = t.id;
  perform public._support_log(t.id, 'support', case when v_reopen then 'reopened' else 'status_changed' end, t.status, p_status,
                              jsonb_build_object('note', nullif(left(btrim(coalesce(p_note, '')), 500), '')));
  if p_status in ('resolved', 'closed', 'awaiting_customer') then
    perform public._support_notify_customer(t.id, p_status, gen_random_uuid());
  end if;
end $$;

-- Counts and durations only; no message content.
create or replace function public.support_analytics(p_from date default null, p_to date default null)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_from timestamptz := coalesce(p_from, current_date - 30); v_to timestamptz := coalesce(p_to, current_date) + 1;
begin
  if public.support_role() is null then raise exception 'Support staff only.' using errcode = '42501'; end if;
  return jsonb_build_object(
    'period', jsonb_build_object('from', v_from, 'to', v_to),
    'totals', (select jsonb_build_object(
        'created', count(*) filter (where created_at >= v_from and created_at < v_to),
        'open_now', count(*) filter (where status not in ('resolved', 'closed')),
        'unassigned_now', count(*) filter (where status not in ('resolved', 'closed') and assignee_user_id is null),
        'awaiting_support_now', count(*) filter (where status in ('open', 'awaiting_support')),
        'resolved', count(*) filter (where resolved_at >= v_from and resolved_at < v_to),
        'closed', count(*) filter (where closed_at >= v_from and closed_at < v_to),
        'reopened', count(*) filter (where reopened_count > 0 and created_at >= v_from and created_at < v_to),
        'avg_first_response_hours', round((avg(extract(epoch from first_response_at - created_at)) filter (where created_at >= v_from and created_at < v_to and first_response_at is not null) / 3600)::numeric, 1),
        'avg_resolution_hours', round((avg(extract(epoch from resolved_at - created_at)) filter (where resolved_at >= v_from and resolved_at < v_to)) / 3600, 1),
        'past_response_target', count(*) filter (where sla_due_at < now() and first_response_at is null and status not in ('resolved', 'closed')))
      from public.support_tickets),
    'by_category', coalesce((select jsonb_agg(x order by x.total desc) from (
        select coalesce(c.label, 'Uncategorised') as category, t.category as key, count(*) as total,
               count(*) filter (where t.status not in ('resolved', 'closed')) as open, sum(t.reopened_count) as reopened
          from public.support_tickets t left join public.support_categories c on c.key = t.category
         where t.created_at >= v_from and t.created_at < v_to group by c.label, t.category) x), '[]'::jsonb),
    'workload', coalesce((select jsonb_agg(x order by x.open desc) from (
        select s.display_name as agent, s.role, count(t.id) filter (where t.status not in ('resolved', 'closed')) as open,
               count(t.id) filter (where t.resolved_at >= v_from and t.resolved_at < v_to) as resolved_in_period
          from public.support_staff s left join public.support_tickets t on t.assignee_user_id = s.user_id
         where s.is_active group by s.user_id, s.display_name, s.role) x), '[]'::jsonb),
    'daily', coalesce((select jsonb_agg(x order by x.day) from (
        select (created_at at time zone 'Africa/Lagos')::date as day, count(*) as created from public.support_tickets
         where created_at >= v_from and created_at < v_to group by 1) x), '[]'::jsonb));
end $$;

-- ── 7. Administration ──────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.admin_support_staff_list()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.support_role() is null then raise exception 'Support staff only.' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(to_jsonb(s) order by s.is_active desc, s.display_name) from public.support_staff s), '[]'::jsonb);
end $$;

-- Platform admins only: grant, change or remove a support role for an existing account (by e-mail).
-- Grants, changes or revokes a support role for an existing auth user. Private: both callers below check the actor.
create or replace function public._support_upsert_staff(p_actor uuid, p_uid uuid, p_email text, p_role text, p_active boolean, p_display_name text)
returns public.support_staff language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.support_staff;
begin
  if p_role not in ('support_admin', 'support_agent', 'support_supervisor') then raise exception 'Unknown support role.'; end if;
  insert into public.support_staff (user_id, email, display_name, role, is_active, created_by)
  values (p_uid, p_email, coalesce(nullif(btrim(coalesce(p_display_name, '')), ''), split_part(p_email, '@', 1)), p_role, coalesce(p_active, true), p_actor)
  on conflict (user_id) do update set role = excluded.role, is_active = excluded.is_active,
     display_name = coalesce(nullif(btrim(coalesce(p_display_name, '')), ''), public.support_staff.display_name), updated_at = now()
  returning * into s;
  if not s.is_active then
    -- an inactive agent's open conversations go back to the queue
    update public.support_tickets set assignee_user_id = null, status = case when status = 'assigned' then 'open' else status end, updated_at = now()
     where assignee_user_id = p_uid and status not in ('resolved', 'closed');
  end if;
  insert into public.admin_audit_log (actor_admin_id, action, target_table, target_id, before, after)
  values (p_actor, 'support.staff', 'support_staff', p_uid::text, null, jsonb_build_object('role', p_role, 'active', s.is_active, 'email', p_email));
  return s;
end $$;

-- Change the role of someone who already has a confirmed CareHub account (Team & settings).
create or replace function public.admin_support_set_staff(p_email text, p_role text, p_active boolean, p_display_name text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if auth.uid() is null or not public.is_platform_admin() then raise exception 'Only a platform administrator can manage support staff.' using errcode = '42501'; end if;
  if p_role not in ('support_admin', 'support_agent', 'support_supervisor') then raise exception 'Unknown support role.'; end if;
  select u.id into v_uid from auth.users u where lower(u.email) = v_email and u.email_confirmed_at is not null;
  if v_uid is null then raise exception 'No confirmed CareHub account uses this email. Invite the person instead.'; end if;
  return to_jsonb(public._support_upsert_staff(auth.uid(), v_uid, v_email, p_role, p_active, p_display_name));
end $$;

-- Service role only (POST /api/support-staff-invite). The API has created the account if it did not exist (unconfirmed,
-- no password) and verified the caller's session; this re-checks that the actor is a platform admin. The role is
-- usable only after the person opens the setup link sent to the address, which confirms it and sets their password.
create or replace function public.support_invite_staff(p_actor_user_id uuid, p_actor_email text, p_email text, p_role text, p_display_name text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_confirmed boolean; v_email text := lower(btrim(coalesce(p_email, ''))); s public.support_staff;
begin
  if p_actor_user_id is null or not exists (select 1 from public.businesses b where lower(b.email) = lower(btrim(coalesce(p_actor_email, ''))) and b.is_platform_admin) then
    raise exception 'Only a platform administrator can invite support staff.' using errcode = '42501';
  end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'Enter a valid email address.'; end if;
  select u.id, u.email_confirmed_at is not null into v_uid, v_confirmed from auth.users u where lower(u.email) = v_email;
  if v_uid is null then raise exception 'The account for this email does not exist yet.'; end if;
  if v_uid = p_actor_user_id then raise exception 'You cannot change your own support role.'; end if;
  s := public._support_upsert_staff(p_actor_user_id, v_uid, v_email, p_role, true, p_display_name);
  return jsonb_build_object('user_id', v_uid, 'confirmed', v_confirmed, 'role', s.role, 'display_name', s.display_name);
end $$;

create or replace function public.admin_support_update_settings(p_working_hours_text text, p_response_target_hours integer, p_team_email text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.support_role() is distinct from 'support_admin' then raise exception 'Support admins only.' using errcode = '42501'; end if;
  update public.support_settings
     set working_hours_text = nullif(btrim(coalesce(p_working_hours_text, '')), ''), response_target_hours = p_response_target_hours,
         team_notification_email = nullif(lower(btrim(coalesce(p_team_email, ''))), ''), updated_at = now(), updated_by = auth.uid()
   where id;
  perform public._support_log(null, 'support', 'settings_updated', null, null,
    jsonb_build_object('working_hours_text', p_working_hours_text, 'response_target_hours', p_response_target_hours, 'team_email_set', p_team_email is not null));
end $$;

create or replace function public.admin_support_upsert_category(p_key text, p_label text, p_description text, p_sort_order integer, p_active boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.support_role() is distinct from 'support_admin' then raise exception 'Support admins only.' using errcode = '42501'; end if;
  insert into public.support_categories (key, label, description, sort_order, is_active)
  values (p_key, btrim(p_label), nullif(btrim(coalesce(p_description, '')), ''), coalesce(p_sort_order, 100), coalesce(p_active, true))
  on conflict (key) do update set label = excluded.label, description = excluded.description, sort_order = excluded.sort_order, is_active = excluded.is_active;
  perform public._support_log(null, 'support', 'category_saved', null, null, jsonb_build_object('key', p_key, 'active', p_active));
end $$;

-- ── 8. E-mail catalog (where the catalog exists; local test databases have none) ───────────────────────────────────
do $$
begin
  if to_regclass('public.email_event_catalog') is null then
    raise notice 'email_event_catalog not installed: support e-mails are not registered';
    return;
  end if;
  insert into public.email_event_catalog (app, event_key, template_key, subject_template, from_email, reply_to, payload_schema, enabled,
                                          required_for_business, category, rollout_mode)
  values
    ('carehub', 'support_request_received', 'support_request_received', 'CareHub: we received your support request {{reference}}',
     'CareHub <support@mail.carefindhub.com>', 'support@mail.carefindhub.com',
     '{"type":"object","required":["reference","subject"],"properties":{"reference":{"type":"string","maxLength":20,"pattern":"^SUP-[0-9]{4}-[0-9]{6}$"},"subject":{"type":"string","maxLength":160}},"additionalProperties":false}'::jsonb,
     true, false, 'transactional', 'live'),
    ('carehub', 'support_reply', 'support_reply', 'CareHub: new reply on your support request {{reference}}',
     'CareHub <support@mail.carefindhub.com>', 'support@mail.carefindhub.com',
     '{"type":"object","required":["reference","subject"],"properties":{"reference":{"type":"string","maxLength":20,"pattern":"^SUP-[0-9]{4}-[0-9]{6}$"},"subject":{"type":"string","maxLength":160}},"additionalProperties":false}'::jsonb,
     true, false, 'transactional', 'live'),
    ('carehub', 'support_resolved', 'support_resolved', 'CareHub: your support request {{reference}} was resolved',
     'CareHub <support@mail.carefindhub.com>', 'support@mail.carefindhub.com',
     '{"type":"object","required":["reference","subject"],"properties":{"reference":{"type":"string","maxLength":20,"pattern":"^SUP-[0-9]{4}-[0-9]{6}$"},"subject":{"type":"string","maxLength":160}},"additionalProperties":false}'::jsonb,
     true, false, 'transactional', 'live'),
    ('carehub', 'support_team_alert', 'support_team_alert', 'CareHub: support request {{reference}} needs attention',
     'CareHub <support@mail.carefindhub.com>', 'support@mail.carefindhub.com',
     '{"type":"object","required":["reference","category","event"],"properties":{"reference":{"type":"string","maxLength":20,"pattern":"^SUP-[0-9]{4}-[0-9]{6}$"},"category":{"type":"string","maxLength":40},"event":{"type":"string","maxLength":40}},"additionalProperties":false}'::jsonb,
     true, false, 'transactional', 'live')
  on conflict (app, event_key) do nothing;
end $$;

-- The support-staff setup e-mail: a recovery link that confirms the address and sets a password (the affiliate_setup
-- pattern). Auth-category rows are inserted by sendAuthEmail directly; sender, rollout and flags follow staff_welcome.
do $$
begin
  if to_regclass('public.email_event_catalog') is null then return; end if;
  insert into public.email_event_catalog
    (app, event_key, template_key, subject_template, from_email, reply_to, payload_schema,
     enabled, required_for_business, category, rollout_mode)
  select app, 'support_setup', 'support_setup', 'CareHub: set up your support desk account', from_email, reply_to,
         jsonb_build_object(
           'type', 'object',
           'required', jsonb_build_array('setup_link'),
           'properties', jsonb_build_object(
             'setup_link', jsonb_build_object('type', 'string', 'format', 'uri', 'pattern', '^https://carefindhub\.com/', 'maxLength', 2048)),
           'additionalProperties', false),
         enabled, required_for_business, 'auth', rollout_mode
    from public.email_event_catalog
   where app = 'carehub' and event_key = 'staff_welcome'
  on conflict (app, event_key) do nothing;
end $$;

-- ── 9. RLS and grants ──────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare t text; pol record;
begin
  foreach t in array array['support_tickets', 'support_messages', 'support_categories', 'support_staff', 'support_settings', 'support_events'] loop
    execute format('alter table public.%I enable row level security', t);
    for pol in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
      execute format('drop policy %I on public.%I', pol.policyname, t);
    end loop;
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to authenticated, service_role', t);
  end loop;
end $$;
revoke all on sequence public.support_reference_seq from public, anon, authenticated;
revoke all on sequence public.support_events_id_seq from public, anon, authenticated;

create policy "support tickets: requester, business owner or support" on public.support_tickets for select to authenticated
  using (user_id = auth.uid() or (business_id is not null and public.is_business_owner(business_id)) or public._support_staff_can_view(id));
create policy "support messages: visible conversation, internal notes to support only" on public.support_messages for select to authenticated
  using (public._support_staff_can_view(ticket_id) or (not is_internal and public._support_customer_can_view(ticket_id)));
create policy "support categories: signed-in readers" on public.support_categories for select to authenticated using (true);
create policy "support staff: support staff" on public.support_staff for select to authenticated using (public.support_role() is not null);
create policy "support settings: signed-in readers" on public.support_settings for select to authenticated using (true);
create policy "support events: support staff" on public.support_events for select to authenticated
  using (public.support_role() is not null and (ticket_id is null or public._support_staff_can_view(ticket_id)));

do $$
declare f text;
begin
  foreach f in array array['public.support_tickets_assign_reference()', 'public.support_append_only()', 'public._support_log(uuid,text,text,text,text,jsonb)',
                           'public._support_notify_customer(uuid,text,uuid)', 'public._support_notify_team(uuid,text,uuid)',
                           'public._support_upsert_staff(uuid,uuid,text,text,boolean,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
  -- The CareHub API only (POST /api/support-staff-invite).
  revoke all on function public.support_invite_staff(uuid,text,text,text,text) from public, anon, authenticated;
  grant execute on function public.support_invite_staff(uuid,text,text,text,text) to service_role;
  foreach f in array array['public.support_role()', 'public._support_customer_can_view(uuid)', 'public._support_staff_can_view(uuid)',
                           'public._support_staff_can_act(uuid)', 'public.support_public_info()',
                           'public.support_create_conversation(uuid,text,text,text)', 'public.support_customer_reply(uuid,text)',
                           'public.support_my_conversations(uuid)', 'public.support_conversation(uuid)',
                           'public.support_inbox(text,text,text,text,integer)', 'public.support_staff_reply(uuid,text,boolean,text)',
                           'public.support_assign(uuid,uuid)', 'public.support_set_status(uuid,text,text)', 'public.support_analytics(date,date)',
                           'public.admin_support_staff_list()', 'public.admin_support_set_staff(text,text,boolean,text)',
                           'public.admin_support_update_settings(text,integer,text)', 'public.admin_support_upsert_category(text,text,text,integer,boolean)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;

do $$
declare bad text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into bad from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname like '%support%' and has_function_privilege('anon', p.oid, 'execute')
     -- extension members keep their own grants (production's PostGIS has geometry_sortsupport, postgis_index_supportfn, ...)
     and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e');
  if bad is not null then raise exception 'anon can execute: %', bad; end if;
  if has_table_privilege('authenticated', 'public.support_messages', 'insert') or has_table_privilege('authenticated', 'public.support_tickets', 'update') then
    raise exception 'support tables must not be writable by API roles';
  end if;
  if has_function_privilege('authenticated', 'public.support_invite_staff(uuid,text,text,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public._support_upsert_staff(uuid,uuid,text,text,boolean,text)', 'execute') then
    raise exception 'support staff invitations are server-only';
  end if;
end $$;
