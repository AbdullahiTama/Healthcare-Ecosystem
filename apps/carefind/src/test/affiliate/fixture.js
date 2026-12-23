// Shared PGlite fixture for the affiliate programme, manual plan payments and customer support migrations
// (carehub_20270401 .. carehub_20270406). It builds the live shapes these migrations depend on (checked against the
// production catalogue) and applies the real subscription-billing migration, so renew_business_plan is the one that
// runs in production plus the affiliate step.
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const migration = (name) =>
  readFileSync(fileURLToPath(new URL(`../../../../../supabase/migrations/${name}`, import.meta.url)), 'utf8')

// A user is { id, email }. Users live in auth.users; confirmed unless `unconfirmed` is set.
export function user(n, email, opts = {}) {
  return { id: `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, ...opts }
}

// `agreements` adds the signed terms (carehub_20270417), after which a newly approved affiliate must sign before referring.
export async function createDb({ support = false, agreements = false } = {}) {
  const db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create function auth.email() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'email' $$;
    create function auth.uid() returns uuid language sql stable as $$ select (nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'sub')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true),'')::jsonb ->> 'role' $$;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on all functions in schema auth to anon, authenticated, service_role;

    create table businesses (id uuid primary key default gen_random_uuid(), name text, email text, phone text, address text, city text,
      state text, logo_url text, status text default 'active', plan text default 'basic', plan_expires_at timestamptz,
      parent_business_id uuid, deleted_at timestamptz, is_platform_admin boolean default false, referring_agent_id uuid,
      branch_depth_limit integer default 3, business_type text default 'pharmacy', owner text, created_at timestamptz default now());
    create table staff (id uuid primary key default gen_random_uuid(), business_id uuid, full_name text, email text, role text, status text default 'active');
    create table products (id uuid primary key default gen_random_uuid(), business_id uuid, name text, stock integer default 0);
    create table plan_payments (id uuid primary key default gen_random_uuid(), business_id uuid references businesses(id), months integer, naira_amount integer,
      reference text unique, status text, created_at timestamptz default now(), is_first_payment boolean default false);
    create unique index plan_payments_one_first_per_business on plan_payments (business_id) where is_first_payment;
    create table payment_intents (id uuid primary key default gen_random_uuid(), reference text unique, provider text default 'paystack',
      provider_transaction_id text, application text, purpose text, business_id uuid, expected_amount bigint, currency text default 'NGN',
      status text default 'created', metadata jsonb default '{}', created_at timestamptz default now(), updated_at timestamptz default now());

    -- legacy territory referral-agent programme (live shapes)
    create table agents (id uuid primary key default gen_random_uuid(), name text not null default '', contact_email text not null default '',
      contact_phone text not null default '', status text not null default 'active', referral_code text, created_at timestamptz default now());
    create table commissions (id uuid primary key default gen_random_uuid(), agent_id uuid not null, business_id uuid not null, payment_id uuid not null unique,
      type text not null, amount numeric not null, rate numeric not null, status text not null default 'accrued', base_amount numeric not null,
      created_at timestamptz not null default now());
    create table commission_review_flags (id uuid primary key default gen_random_uuid(), payment_id uuid not null, reason text not null default '',
      created_at timestamptz not null default now(), unique (payment_id, reason));
    -- stand-in for the legacy engine: 40% of every payment of an agent-referred business
    create function _record_referral_commission(p uuid) returns void language plpgsql security definer set search_path = public as $$
    declare pp plan_payments; b businesses;
    begin
      select * into pp from plan_payments where id = p;
      select * into b from businesses where id = pp.business_id;
      if b.referring_agent_id is not null then
        insert into commissions (agent_id, business_id, payment_id, type, amount, rate, base_amount)
        values (b.referring_agent_id, b.id, p, 'first', round(pp.naira_amount * 0.40, 2), 0.40, pp.naira_amount) on conflict (payment_id) do nothing;
      end if;
    end $$;
    create function financial_no_truncate() returns trigger language plpgsql as $$ begin raise exception 'no truncate'; end $$;

    create table admin_audit_log (id bigserial primary key, actor_admin_id uuid, action text not null, target_table text not null, target_id text,
      before jsonb, after jsonb, ip text, ua text, created_at timestamptz not null default now());
    create table staff_notifications (id uuid primary key default gen_random_uuid(), business_id uuid, staff_id uuid, is_owner boolean default false,
      kind text not null, title text not null, body text, link text, read_at timestamptz, created_at timestamptz default now());
    create table admin_team_members (id uuid primary key default gen_random_uuid(), full_name text not null, email text not null);

    -- e-mail outbox stand-in; set app.fail_email = 'on' to make it raise
    create table email_outbox (id bigserial primary key, app text, event_key text, to_email text, payload jsonb, source_id uuid, unique (app, event_key, source_id));
    create function enqueue_business_email_event(p_app text, p_event_key text, p_to text, p_payload jsonb, p_source_id uuid)
    returns bigint language plpgsql as $$
    declare v bigint;
    begin
      if current_setting('app.fail_email', true) = 'on' then raise exception 'email outbox unavailable'; end if;
      insert into email_outbox (app, event_key, to_email, payload, source_id) values (p_app, p_event_key, p_to, p_payload, p_source_id)
      on conflict do nothing returning id into v;
      return v;
    end $$;
    grant execute on function enqueue_business_email_event(text,text,text,jsonb,uuid) to service_role;

    -- the admin-only support tables as they are live (empty)
    create table support_tickets (id uuid primary key default gen_random_uuid(), business_id uuid, user_id uuid, subject text not null, body text not null,
      status text not null default 'open' check (status in ('open','triaged','waiting','resolved','closed')), priority text not null default 'medium',
      assignee_admin_id uuid references admin_team_members(id), sla_due_at timestamptz, created_at timestamptz not null default now(),
      updated_at timestamptz not null default now());
    create table support_messages (id uuid primary key default gen_random_uuid(), ticket_id uuid not null references support_tickets(id),
      author_admin_id uuid, body text not null, created_at timestamptz not null default now());

    create function current_business_ids() returns setof uuid language sql stable security definer set search_path = public as $$
      with recursive v(id, d) as (select id, 0 from businesses where lower(email) = lower(auth.email())
        union all select c.id, v.d + 1 from businesses c join v on c.parent_business_id = v.id where v.d < 5)
      select distinct id from v
      union select business_id from staff where lower(email) = lower(auth.email()) and status = 'active' $$;
    create function is_platform_admin() returns boolean language sql stable security definer set search_path = public as $$
      select coalesce((select is_platform_admin from businesses where lower(email) = lower(auth.email()) limit 1), false) $$;
    create function is_business_owner(bid uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
      with recursive ancestry as (
        select b.id, b.parent_business_id, b.email, 0 as depth from public.businesses b where b.id = bid
        union all
        select p.id, p.parent_business_id, p.email, a.depth + 1 from public.businesses p join ancestry a on p.id = a.parent_business_id where a.depth < 10)
      select auth.uid() is not null and bid in (select public.current_business_ids())
         and (exists (select 1 from ancestry a where lower(a.email) = lower(auth.email()))
              or exists (select 1 from public.staff s where s.business_id = bid and s.status = 'active' and s.role = 'Owner'
                          and lower(s.email) = lower(auth.email()))) $$;
    create function renew_business_plan(p_business_id uuid, p_months integer, p_naira_amount integer, p_reference text)
    returns table(already_processed boolean, payment_id uuid, new_expiry timestamptz, is_first_payment boolean)
    language plpgsql security definer set search_path to 'public' as $f$
    declare v_count bigint; v_base timestamptz; v_new_expiry timestamptz; v_payment_id uuid;
    begin
      select plan_expires_at into v_base from public.businesses where id = p_business_id for update;
      select count(*) into v_count from public.plan_payments where business_id = p_business_id;
      insert into public.plan_payments (business_id, months, naira_amount, reference, status, is_first_payment)
      values (p_business_id, p_months, p_naira_amount, p_reference, 'success', v_count = 0)
      on conflict (reference) do nothing returning id into v_payment_id;
      if v_payment_id is null then return query select true, null::uuid, null::timestamptz, false; return; end if;
      if v_base is null or v_base < now() then v_base := now(); end if;
      v_new_expiry := v_base + make_interval(months => p_months);
      update public.businesses set plan_expires_at = v_new_expiry where id = p_business_id;
      perform public._record_referral_commission(v_payment_id);
      return query select false, v_payment_id, v_new_expiry, v_count = 0;
    end $f$;
    do $$ declare t text; begin foreach t in array array['businesses','staff','products','plan_payments','payment_intents','agents','commissions',
        'staff_notifications','admin_audit_log','support_tickets','support_messages'] loop
      execute format('alter table %I enable row level security', t);
      execute format('grant select on %I to authenticated', t);
      execute format('grant all on %I to service_role', t);
    end loop; end $$;
    create policy "own business" on businesses for select to authenticated using (id in (select current_business_ids()));
    create policy "own payments" on plan_payments for select to authenticated using (business_id in (select current_business_ids()));
    create policy "support: platform admin" on support_tickets for all to authenticated using (is_platform_admin()) with check (is_platform_admin());
    create policy "support messages: platform admin" on support_messages for all to authenticated using (is_platform_admin()) with check (is_platform_admin());
    insert into businesses (name, email, is_platform_admin) values ('Platform', 'admin@carehub.test', true), ('Platform 2', 'admin2@carehub.test', true);
  `)
  await db.exec(migration('carehub_20261214_plan_enforcement.sql'))
  await db.exec(migration('carehub_20261218_subscription_billing.sql'))
  await db.exec(migration('carehub_20270401_affiliate_programme.sql'))
  await db.exec(migration('carehub_20270402_manual_plan_payments_and_reversals.sql'))
  if (agreements) await db.exec(migration('carehub_20270417_affiliate_terms_and_agreements.sql'))
  if (support) {
    await db.exec(migration('carehub_20270403_customer_support.sql'))
    await db.exec(migration('carehub_20270404_support_live_chat.sql'))
    await db.exec(migration('carehub_20270405_support_guest_chat.sql'))
    // Supabase storage as it is live (the columns 20270406 reads: owner, owner_id, metadata size/mimetype, created_at).
    await db.exec(`
      create schema if not exists storage;
      grant usage on schema storage to anon, authenticated, service_role;
      create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, owner_id text,
        created_at timestamptz default now(), metadata jsonb, unique (bucket_id, name));
      alter table storage.objects enable row level security;
      grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
    `)
    await db.exec(migration('carehub_20270406_support_routing_files.sql'))
  }

  const one = async (s, p) => (await db.query(s, p)).rows[0]
  const all = async (s, p) => (await db.query(s, p)).rows

  async function claims(c) {
    await db.query('select set_config($1,$2,false)', ['request.jwt.claims', c ? JSON.stringify(c) : ''])
  }
  // Run fn as a signed-in user (role authenticated) or as the service role.
  async function as(u, fn) {
    if (u === 'service') {
      await claims({ role: 'service_role' })
      await db.query('set role service_role')
    } else if (u === 'anon') {
      await claims(null)
      await db.query('set role anon')
    } else {
      await claims({ sub: u.id, email: u.email, role: 'authenticated' })
      await db.query('set role authenticated')
    }
    try {
      return await fn({
        q: (s, p) => db.query(s, p).then((r) => r.rows),
        one: (s, p) => db.query(s, p).then((r) => r.rows[0]),
      })
    } finally {
      await db.query('reset role')
      await claims(null)
    }
  }
  async function addUser(u) {
    await db.query('insert into auth.users (id, email, email_confirmed_at) values ($1, $2, $3) on conflict (id) do nothing',
      [u.id, u.email, u.unconfirmed ? null : new Date()])
    return u
  }
  async function addBusiness({ id, name, email, phone = null, parent = null, agent = null, plan = 'basic' }) {
    return (await one(`insert into businesses (id, name, email, phone, parent_business_id, referring_agent_id, plan, plan_expires_at)
                       values (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, now() + interval '3 days') returning id`,
      [id ?? null, name, email, phone, parent, agent, plan])).id
  }
  return { db, one, all, as, addUser, addBusiness }
}

// Expect a promise to reject with a Postgres error whose message matches.
export async function rejects(p, re) {
  let err
  try { await p } catch (e) { err = e }
  if (!err) throw new Error(`expected an error matching ${re}`)
  if (re && !re.test(err.message)) throw new Error(`expected ${re}, got: ${err.message}`)
  return err
}
