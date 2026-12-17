-- carehub_20270404_support_live_chat
--
-- Status: NOT APPLIED. Needs carehub_20270403_customer_support.
--
-- Turns support conversations into a live chat when someone is actually there to answer, without ever claiming that.
--   1. support_presence + support_heartbeat(): a support admin or agent with the support desk open and "available
--      for live chat" switched on sends a heartbeat every 45 seconds. Nobody else can write presence.
--   2. support_public_info() gains agent_online: true only while at least one available admin or agent has sent a
--      heartbeat in the last 90 seconds and still holds the role. Customers see a yes/no, never who or how many.
--   3. support_tickets and support_messages join the supabase_realtime publication so new messages reach the chat
--      and the desk at once. Realtime delivers a row to a subscriber only if that subscriber's SELECT policy admits
--      it (carehub_20270403), so internal notes never reach a customer; the apps also use an event only as a signal
--      to re-read the conversation through support_conversation().
--
-- Security implications
--   * Presence is written only by support_heartbeat (definer), which refuses callers without an admin/agent role.
--     Supervisors cannot answer customers, so they never count as online.
--   * The publication change exposes nothing new: authenticated users can already SELECT exactly these rows.
--
-- Rollback: alter publication supabase_realtime drop table public.support_messages, public.support_tickets;
-- restore support_public_info from carehub_20270403_customer_support; drop support_heartbeat and support_presence.

do $$
begin
  if to_regprocedure('public.support_role()') is null then
    raise exception 'apply carehub_20270403_customer_support first';
  end if;
end $$;

-- ── 1. Presence ────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.support_presence (
  user_id uuid primary key,
  last_seen_at timestamptz not null default now()
);

create or replace function public.support_heartbeat(p_available boolean default true)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.support_role() is distinct from 'support_admin' and public.support_role() is distinct from 'support_agent' then
    raise exception 'Only support admins and agents can take live chats.' using errcode = '42501';
  end if;
  if coalesce(p_available, true) then
    insert into public.support_presence (user_id, last_seen_at) values (auth.uid(), now())
    on conflict (user_id) do update set last_seen_at = now();
    return true;
  end if;
  delete from public.support_presence where user_id = auth.uid();
  return false;
end $$;

-- Someone who can answer right now: a recent heartbeat from a user who still holds an admin or agent role.
create or replace function public._support_agent_online()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.support_presence p
     where p.last_seen_at > now() - interval '90 seconds'
       and (exists (select 1 from public.support_staff s where s.user_id = p.user_id and s.is_active and s.role in ('support_admin', 'support_agent'))
            or exists (select 1 from auth.users u join public.businesses b on lower(b.email) = lower(u.email) and b.is_platform_admin
                        where u.id = p.user_id)))
$$;

-- As in carehub_20270403_customer_support, plus agent_online.
create or replace function public.support_public_info()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'categories', coalesce((select jsonb_agg(jsonb_build_object('key', c.key, 'label', c.label, 'description', c.description) order by c.sort_order, c.label)
                              from public.support_categories c where c.is_active), '[]'::jsonb),
    'working_hours_text', s.working_hours_text,
    'response_target_hours', s.response_target_hours,
    'agent_online', public._support_agent_online())
  from public.support_settings s where s.id
$$;

-- ── 2. Realtime ────────────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice 'supabase_realtime publication not installed: live updates fall back to polling';
    return;
  end if;
  foreach t in array array['support_tickets', 'support_messages'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ── 3. RLS and grants ──────────────────────────────────────────────────────────────────────────────────────────────
alter table public.support_presence enable row level security;
revoke all on public.support_presence from public, anon, authenticated, service_role;
revoke all on function public._support_agent_online() from public, anon, authenticated, service_role;
revoke all on function public.support_heartbeat(boolean) from public, anon;
grant execute on function public.support_heartbeat(boolean) to authenticated, service_role;
revoke all on function public.support_public_info() from public, anon;
grant execute on function public.support_public_info() to authenticated, service_role;

do $$
begin
  if has_function_privilege('anon', 'public.support_heartbeat(boolean)', 'execute')
     or has_function_privilege('anon', 'public.support_public_info()', 'execute')
     or has_function_privilege('authenticated', 'public._support_agent_online()', 'execute') then
    raise exception 'support presence functions have the wrong grants';
  end if;
  if has_table_privilege('authenticated', 'public.support_presence', 'select')
     or has_table_privilege('authenticated', 'public.support_presence', 'insert') then
    raise exception 'support_presence must be reachable only through support_heartbeat';
  end if;
end $$;
