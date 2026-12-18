// @vitest-environment node
// carehub_20270407: the referral-agent application table no longer accepts anonymous or signed-in inserts, while
// platform admins keep full access and existing rows are untouched.
import { describe, it, expect, beforeAll } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { migration } from './fixture.js'

let db
const ADMIN = { sub: 'a0000000-0000-4000-8000-000000000001', email: 'admin@carehub.test', role: 'authenticated' }

async function as(role, claims, fn) {
  await db.query('select set_config($1,$2,false)', ['request.jwt.claims', claims ? JSON.stringify(claims) : ''])
  await db.query(`set role ${role}`)
  try { return await fn() } finally { await db.query('reset role') }
}
const insertRow = (email) => db.query(
  `insert into public.agent_applications (applicant_name, contact_email, requested_city, requested_area) values ('X', $1, 'Abuja', 'Garki')`, [email])

beforeAll(async () => {
  db = new PGlite()
  // The live shape and policies as carehub_20260802 / carehub_20260805 left them.
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    grant usage on schema public to anon, authenticated;
    create table public.platform_admins (email text primary key);
    create function public.is_platform_admin() returns boolean language sql stable security definer as $$
      select exists (select 1 from public.platform_admins
        where email = nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email') $$;
    grant execute on function public.is_platform_admin() to anon, authenticated;
    create table public.agent_applications (id uuid primary key default gen_random_uuid(), applicant_name text, contact_email text,
      contact_phone text, requested_city text, requested_area text, applicant_details jsonb, status text default 'submitted',
      reviewed_by uuid, review_notes text, submitted_at timestamptz default now(), reviewed_at timestamptz);
    alter table public.agent_applications enable row level security;
    grant select, insert, update, delete on public.agent_applications to anon, authenticated;
    create policy "agent_applications admin manage" on public.agent_applications for all using (public.is_platform_admin()) with check (public.is_platform_admin());
    create policy "agent_applications anon submit" on public.agent_applications for insert to anon, authenticated with check (true);
    insert into public.platform_admins values ('admin@carehub.test');
    insert into public.agent_applications (applicant_name, contact_email, status) values ('Kemi', 'kemi@example.com', 'submitted'), ('Ada', 'ada@example.com', 'approved');
  `)
  // Before: the open policy lets a stranger in (this is what the migration closes).
  await as('anon', null, () => insertRow('before@example.com'))
  await db.exec(migration('carehub_20270407_close_agent_application_inserts.sql'))
})

describe('carehub_20270407 close agent application inserts', () => {
  it('refuses anonymous and ordinary signed-in inserts', async () => {
    await expect(as('anon', null, () => insertRow('spam@example.com'))).rejects.toThrow(/row-level security/)
    await expect(as('authenticated', { sub: ADMIN.sub, email: 'someone@example.com', role: 'authenticated' }, () => insertRow('spam@example.com'))).rejects.toThrow(/row-level security/)
  })

  it('keeps platform admins able to read, review and invite', async () => {
    const rows = await as('authenticated', ADMIN, () => db.query('select contact_email, status from public.agent_applications order by contact_email'))
    expect(rows.rows.map((r) => r.contact_email)).toEqual(['ada@example.com', 'before@example.com', 'kemi@example.com'])
    const upd = await as('authenticated', ADMIN, () => db.query(`update public.agent_applications set status = 'invited_to_affiliate' where contact_email = 'kemi@example.com' returning id`))
    expect(upd.rows).toHaveLength(1)
  })

  it('leaves the admin policy as the only policy, and is safe to run again', async () => {
    await db.exec(migration('carehub_20270407_close_agent_application_inserts.sql'))
    const p = await db.query(`select policyname from pg_policies where tablename = 'agent_applications'`)
    expect(p.rows.map((r) => r.policyname)).toEqual(['agent_applications admin manage'])
  })

  it('refuses to run when RLS is off, rather than leaving inserts open', async () => {
    const other = new PGlite()
    await other.exec(`create table public.agent_applications (id int); create policy "agent_applications admin manage" on public.agent_applications for all using (true);`)
    await expect(other.exec(migration('carehub_20270407_close_agent_application_inserts.sql'))).rejects.toThrow(/row level security is not enabled/)
  })
})
