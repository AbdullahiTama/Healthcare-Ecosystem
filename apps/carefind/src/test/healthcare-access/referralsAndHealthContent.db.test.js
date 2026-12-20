// @vitest-environment node
// carefind_20270414_referrals_and_health_content on PGlite, applied after carefind_20270413 (which production already
// has). Stand-ins for Supabase's auth schema and the live news, posts, reports, profiles and admin tables carry only
// the columns these rules use.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 60000, hookTimeout: 180000 })
const read = (name) => readFileSync(fileURLToPath(new URL(`../../../../../supabase/migrations/${name}`, import.meta.url)), 'utf8')
const FOUNDATION = read('carefind_20270413_healthcare_access_foundation.sql')
const MIGRATION = read('carefind_20270414_referrals_and_health_content.sql')
const LISTING = read('carefind_20270322_public_business_listing.sql')
const LISTING_GRANT = 'grant select on public.carefind_businesses to anon, authenticated, service_role;'
const LISTING_VIEW = LISTING.slice(LISTING.indexOf('create or replace view public.carefind_businesses'),
  LISTING.indexOf(LISTING_GRANT) + LISTING_GRANT.length)

const U1 = 'a0000000-0000-4000-8000-000000000001'
const U2 = 'a0000000-0000-4000-8000-000000000002'
const DOC = 'a0000000-0000-4000-8000-000000000003' // verified professional
const PLAIN = 'a0000000-0000-4000-8000-000000000004' // not verified
const ADMIN = 'd0000000-0000-4000-8000-000000000001'
const NO_NEWS_ADMIN = 'd0000000-0000-4000-8000-000000000002'
const B1 = 'b0000000-0000-4000-8000-000000000001'
const N1 = 'c0000000-0000-4000-8000-000000000001'
const P1 = 'e0000000-0000-4000-8000-000000000001'
let REG

let db
let inTx = false
async function as(role, uid, fn) {
  await db.exec('begin')
  inTx = true
  try {
    await db.query(`select set_config('test.uid', $1, true)`, [uid || ''])
    if (role) await db.exec(`set local role ${role}`)
    return await fn()
  } finally {
    inTx = false
    await db.exec('rollback')
  }
}
// Inside a test transaction each statement runs in a savepoint, so an expected failure does not abort the rest.
const q = async (sql, params = []) => {
  if (!inTx) return (await db.query(sql, params)).rows
  await db.exec('savepoint t')
  try {
    const rows = (await db.query(sql, params)).rows
    await db.exec('release savepoint t')
    return rows
  } catch (e) {
    await db.exec('rollback to savepoint t')
    throw e
  }
}
const fails = async (p, re) => { await expect(p).rejects.toThrow(re) }

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    set check_function_bodies = off;
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    create schema auth; grant usage on schema auth to anon, authenticated, service_role;
    create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
    create function public.current_business_ids() returns setof uuid language sql stable security definer as $f$
      select id from public.businesses where owner_uid = auth.uid() $f$;
    create function public.valid_coordinates(p_lat double precision, p_lng double precision) returns boolean
      language sql immutable as $f$ select p_lat is not null and p_lng is not null and p_lat between -90 and 90
        and p_lng between -180 and 180 and not (p_lat = 0 and p_lng = 0) $f$;

    create table businesses (id uuid primary key, name text not null, owner_uid uuid, business_type text, status text default 'active',
      visible_on_carefind boolean default true, address text, city text, state text, lga text, phone text, whatsapp text,
      cover_url text, booking_enabled boolean default false, show_prices boolean default true,
      lat numeric, lng numeric, latitude double precision, longitude double precision,
      location_label text, website text, hours jsonb, maps_link text, logo_url text, description text, booking_type text,
      booking_slots jsonb, consultation_medium text, online_consultation_fee numeric, physical_consultation_fee numeric,
      show_price_on_carefind boolean, shop_allow_pay_on_delivery boolean, created_at timestamptz default now(),
      updated_at timestamptz default now(), deleted_at timestamptz);
    create table business_services (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id),
      name text not null, description text, price_kobo integer, duration_minutes integer, is_active boolean not null default true,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    create table appointments (id uuid primary key default gen_random_uuid(), business_id uuid, status text not null,
      source text default 'carehub', created_at timestamptz not null default now());
    create table contact_leads (id uuid primary key default gen_random_uuid(), business_id uuid not null, channel text not null,
      created_at timestamptz not null default now());
    grant all on businesses, business_services, appointments, contact_leads to service_role;
    ${LISTING_VIEW}

    -- The live tables this migration changes, with the columns its rules use and their live grants.
    create table profiles (id uuid primary key, display_name text, is_verified boolean default false, verification_label text);
    create table admin_users (id uuid primary key, is_active boolean not null default true, news boolean not null default true);
    create function public.get_admin_permissions(p_admin_id uuid) returns jsonb language sql stable as $f$
      select jsonb_build_object('news', news) from public.admin_users where id = p_admin_id $f$;
    create table news (id uuid primary key, headline text not null, subtitle text, body text, hero_image_url text,
      hero_image_alt text, author_id uuid, status text not null default 'pending', content_version integer not null default 1);
    alter table news enable row level security;
    create policy "approved read" on news for select using (status = 'approved');
    grant select (id, headline, subtitle, body, hero_image_url, hero_image_alt, author_id, status, content_version) on news to anon, authenticated;
    grant insert (headline, subtitle, body, author_id) on news to authenticated;
    create table posts (id uuid primary key, user_id uuid, content text);
    alter table posts enable row level security;
    create policy "read" on posts for select using (true);
    create policy "own update" on posts for update using (user_id = auth.uid());
    create policy "own insert" on posts for insert with check (user_id = auth.uid());
    grant all on posts to anon, authenticated;
    create table reports (id uuid primary key default gen_random_uuid(), reporter_id uuid, post_id uuid references posts(id) on delete cascade,
      reason text not null, status text default 'pending', created_at timestamptz default now());
    alter table reports enable row level security;
    create policy "Users can see their own reports" on reports for select using (auth.uid() = reporter_id);
    create policy "Users can submit reports" on reports for insert with check (auth.uid() = reporter_id);
    grant all on reports to anon, authenticated;
    grant all on profiles, admin_users, news, posts, reports to service_role;
  `)
  await db.query(`insert into businesses (id, name, business_type) values ($1, 'Ikeja General Clinic', 'clinic')`, [B1])
  await db.query(`insert into profiles (id, display_name, is_verified, verification_label) values
    ($1, 'Dr Ada', true, 'Medical doctor'), ($2, 'Plain User', false, null), ($3, 'Reader', false, null), ($4, 'Other', false, null)`,
  [DOC, PLAIN, U1, U2])
  await db.query(`insert into admin_users (id, news) values ($1, true), ($2, false)`, [ADMIN, NO_NEWS_ADMIN])
  await db.query(`insert into news (id, headline, body, status) values ($1, 'Malaria season advice', 'Sleep under a treated net.', 'approved')`, [N1])
  await db.query(`insert into posts (id, user_id, content) values ($1, $2, 'Try my herbal mix')`, [P1, U1])

  await db.exec(FOUNDATION)
  await db.exec(MIGRATION)
  await db.exec(MIGRATION) // re-running changes nothing and does not fail
  REG = (await q(`insert into registry_facilities (external_id, name, payload_hash) values ('X1', 'PHC Yaba', 'h') returning id`))[0].id
})

describe('patient-held referrals', () => {
  const insert = (extra = {}) => q(`insert into care_referrals (user_id, service_text, referred_by_name, status, referred_on)
    values ($1, $2, $3, coalesce($4, 'finding_provider'), coalesce($5::date, current_date)) returning *`,
  [extra.user_id ?? U1, extra.service_text ?? 'Echocardiogram', extra.referred_by_name ?? 'Dr Ade, Ikeja', extra.status ?? null, extra.referred_on ?? null])

  it('a signed-in user records a referral; the owner is always the signed-in user', async () => {
    await as('authenticated', U1, async () => {
      const [r] = await insert({ user_id: U2 })
      expect(r.user_id).toBe(U1)
      expect(r.status).toBe('finding_provider')
    })
  })

  it('names the service from the catalogue or in words, and refuses neither', async () => {
    await as('authenticated', U1, async () => {
      const [{ id }] = await q(`select id from healthcare_service_catalogue where slug = 'ultrasound'`)
      const [r] = await q(`insert into care_referrals (service_id) values ($1) returning service_id`, [id])
      expect(r.service_id).toBe(id)
      await fails(q(`insert into care_referrals (referred_by_name) values ('Dr Ade')`), /care_referrals_service_named/)
    })
  })

  it('is private: another user and anon see nothing, and cannot change it', async () => {
    await as('authenticated', U1, async () => {
      const [r] = await insert()
      await db.query(`select set_config('test.uid', $1, true)`, [U2])
      expect(await q('select * from care_referrals')).toHaveLength(0)
      const upd = await db.query(`update care_referrals set status = 'attended' where id = $1`, [r.id])
      expect(upd.affectedRows).toBe(0)
    })
    await as('anon', null, async () => {
      await fails(q('select * from care_referrals'), /permission denied/)
    })
  })

  it('moves through its statuses and keeps the patient outcome note', async () => {
    await as('authenticated', U1, async () => {
      const [r] = await insert()
      await q(`update care_referrals set status = 'provider_chosen', receiving_business_id = $2 where id = $1`, [r.id, B1])
      const [done] = await q(`update care_referrals set status = 'attended', outcome_note = 'Scan done, back to Dr Ade' where id = $1 returning *`, [r.id])
      expect(done.status).toBe('attended')
      expect(done.receiving_business_id).toBe(B1)
      await fails(q(`update care_referrals set status = 'confirmed_by_hospital' where id = $1`, [r.id]), /check/)
    })
  })

  it('refuses a future date, two receiving providers, and moving a referral to someone else', async () => {
    await as('authenticated', U1, async () => {
      await fails(insert({ referred_on: '2999-01-01' }), /future/)
      const [r] = await insert()
      await fails(q(`update care_referrals set user_id = $2 where id = $1`, [r.id, U2]), /another person|row-level security|policy/)
      await fails(q(`update care_referrals set receiving_business_id = $2, receiving_registry_id = $3 where id = $1`, [r.id, B1, REG]), /one_receiver/)
      const [ok] = await q(`update care_referrals set receiving_registry_id = $2 where id = $1 returning receiving_registry_id`, [r.id, REG])
      expect(ok.receiving_registry_id).toBe(REG)
    })
  })

  it('limits each person to 200 referrals', async () => {
    await as('service_role', null, async () => {
      await q(`insert into care_referrals (user_id, service_text) select $1, 'Test ' || g from generate_series(1, 200) g`, [U1])
    })
    // The service role bypasses the count; a signed-in user is held to it.
    await as(null, null, async () => {
      await q(`insert into care_referrals (user_id, service_text) select $1, 'Test ' || g from generate_series(1, 200) g`, [U1])
      await db.query(`select set_config('test.uid', $1, true)`, [U1])
      await db.exec('set local role authenticated')
      await fails(insert(), /up to 200/)
    })
  })
})

describe('news content labels', () => {
  const setLabel = (args) => q(`select news_set_content_label($1, $2, $3, $4, $5, $6, $7) as r`,
    [args.admin ?? ADMIN, args.id ?? N1, args.label, args.source ?? null, args.url ?? null, args.sponsor ?? null, args.reviewer ?? null])

  it('is "news" by default and readable by anyone', async () => {
    await as('anon', null, async () => {
      const [n] = await q('select content_label, clinical_reviewer_id from news where id = $1', [N1])
      expect(n).toEqual({ content_label: 'news', clinical_reviewer_id: null })
    })
  })

  it('records a clinician review only by a verified professional, with the date', async () => {
    await as('service_role', null, async () => {
      const [{ r }] = await setLabel({ label: 'clinician_reviewed', reviewer: DOC })
      expect(r.content_label).toBe('clinician_reviewed')
      expect(r.clinical_reviewer_id).toBe(DOC)
      expect(r.clinical_reviewed_at).toBeTruthy()
      await fails(setLabel({ label: 'clinician_reviewed', reviewer: PLAIN }), /verified/)
      await fails(setLabel({ label: 'clinician_reviewed', reviewer: null }), /verified/)
    })
  })

  it('a clinician review lapses when the reviewed text changes; other edits keep it', async () => {
    await as('service_role', null, async () => {
      await setLabel({ label: 'clinician_reviewed', reviewer: DOC })
      await q(`update news set status = 'approved' where id = $1`, [N1])
      expect((await q('select content_label from news where id = $1', [N1]))[0].content_label).toBe('clinician_reviewed')
      await q(`update news set body = 'Sleep under a net. Also take this supplement.' where id = $1`, [N1])
      const [n] = await q('select content_label, clinical_reviewer_id, clinical_reviewed_at from news where id = $1', [N1])
      expect(n).toEqual({ content_label: 'news', clinical_reviewer_id: null, clinical_reviewed_at: null })
    })
  })

  it('official public health information needs the source and an https link', async () => {
    await as('service_role', null, async () => {
      await fails(setLabel({ label: 'official_public_health', source: 'NCDC' }), /official source/)
      await fails(setLabel({ label: 'official_public_health', source: 'NCDC', url: 'http://ncdc.gov.ng' }), /official source/)
      const [{ r }] = await setLabel({ label: 'official_public_health', source: 'NCDC', url: 'https://ncdc.gov.ng/diseases' })
      expect(r).toMatchObject({ content_label: 'official_public_health', label_source_name: 'NCDC', clinical_reviewer_id: null })
    })
  })

  it('sponsored content names the sponsor; changing the label clears the old one\'s fields', async () => {
    await as('service_role', null, async () => {
      await fails(setLabel({ label: 'sponsored' }), /sponsor/)
      await setLabel({ label: 'official_public_health', source: 'NCDC', url: 'https://ncdc.gov.ng' })
      const [{ r }] = await setLabel({ label: 'sponsored', sponsor: 'Acme Pharma' })
      expect(r).toMatchObject({ content_label: 'sponsored', sponsor_name: 'Acme Pharma', label_source_name: null, label_source_url: null })
    })
  })

  it('only an active admin with News may set it, and only through the service role', async () => {
    await as('service_role', null, async () => {
      await fails(setLabel({ admin: NO_NEWS_ADMIN, label: 'news' }), /News/)
      await fails(setLabel({ admin: U1, label: 'news' }), /admin access/)
    })
    await as('authenticated', U1, async () => {
      await fails(setLabel({ label: 'news' }), /permission denied/)
      await fails(q(`update news set content_label = 'clinician_reviewed' where id = $1`, [N1]), /permission denied/)
      await fails(q(`insert into news (headline, author_id, content_label) values ('Mine', $1, 'sponsored')`, [U1]), /permission denied/)
    })
  })

  it('the table refuses a label without its evidence, whatever the writer', async () => {
    await as('service_role', null, async () => {
      await fails(q(`update news set content_label = 'clinician_reviewed' where id = $1`, [N1]), /news_content_label_shape/)
    })
  })
})

describe('promotions in posts', () => {
  it('the author may declare a promotion but not withdraw it; an admin may', async () => {
    await as('authenticated', U1, async () => {
      await q(`update posts set is_promotion = true where id = $1`, [P1])
      await q(`update posts set is_promotion = false, content = 'edited' where id = $1`, [P1])
      const [p] = await q('select is_promotion, content from posts where id = $1', [P1])
      expect(p).toEqual({ is_promotion: true, content: 'edited' })
    })
    await as('service_role', null, async () => {
      await q(`update posts set is_promotion = true where id = $1`, [P1])
      await q(`update posts set is_promotion = false where id = $1`, [P1])
      expect((await q('select is_promotion from posts where id = $1', [P1]))[0].is_promotion).toBe(false)
    })
  })
})

describe('reports', () => {
  it('existing post reports keep working and always start pending', async () => {
    await as('authenticated', U2, async () => {
      await q(`insert into reports (reporter_id, post_id, reason) values ($1, $2, 'Spam')`, [U2, P1])
      await fails(q(`insert into reports (reporter_id, post_id, reason, status) values ($1, $2, 'Spam', 'dismissed')`, [U2, P1]), /permission denied/)
      const [r] = await q('select status, category from reports where reporter_id = $1', [U2])
      expect(r).toEqual({ status: 'pending', category: null })
    })
  })

  it('a news article can be reported with a health category, once while the report is open', async () => {
    await as('authenticated', U2, async () => {
      await q(`insert into reports (reporter_id, news_id, reason, category) values ($1, $2, 'Dangerous health advice', 'dangerous_health_advice')`, [U2, N1])
      await fails(q(`insert into reports (reporter_id, news_id, reason, category) values ($1, $2, 'Again', 'misleading_health_claim')`, [U2, N1]), /reports_news_once_open|duplicate/)
      await fails(q(`insert into reports (reporter_id, news_id, reason, category) values ($1, $2, 'X', 'made_up')`, [U2, N1]), /reports_category_check/)
    })
  })

  it('a report is about exactly one thing, and only as yourself', async () => {
    await as('authenticated', U2, async () => {
      await fails(q(`insert into reports (reporter_id, reason) values ($1, 'Nothing')`, [U2]), /one post or one article/)
      await fails(q(`insert into reports (reporter_id, post_id, news_id, reason) values ($1, $2, $3, 'Both')`, [U2, P1, N1]), /one post or one article|reports_one_target/)
      await fails(q(`insert into reports (reporter_id, post_id, reason) values ($1, $2, 'As someone else')`, [U1, P1]), /row-level security|policy/)
    })
  })

  it('clients cannot update or delete reports; anon cannot file one', async () => {
    await as('service_role', null, async () => {
      await q(`insert into reports (reporter_id, post_id, reason) values ($1, $2, 'Spam')`, [U2, P1])
      await db.query(`select set_config('test.uid', $1, true)`, [U2])
      await db.exec('set local role authenticated')
      await fails(q(`update reports set status = 'dismissed'`), /permission denied/)
      await fails(q(`delete from reports`), /permission denied/)
    })
    await as('anon', null, async () => {
      await fails(q(`insert into reports (reporter_id, post_id, reason) values (null, $1, 'Spam')`, [P1]), /permission denied/)
    })
  })

  it('the moderator (service role) closes a news report', async () => {
    await as('service_role', null, async () => {
      const [r] = await q(`insert into reports (reporter_id, news_id, reason, category) values ($1, $2, 'Claim', 'misleading_health_claim') returning id`, [U2, N1])
      const [u] = await q(`update reports set status = 'dismissed' where id = $1 returning status`, [r.id])
      expect(u.status).toBe('dismissed')
    })
  })
})
