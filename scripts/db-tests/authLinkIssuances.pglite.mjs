// Emailed auth links (carehub_20270428_auth_link_issuances): 60-minute expiry, latest link wins, cooldown, used links.
// `mint` stands in for GoTrue's generateLink (one recovery token per account, replaced each time) and `consume` for a
// successful /verify. Time is controlled by moving a link's stored times, never by waiting.
//   node scripts/db-tests/authLinkIssuances.pglite.mjs
import { ok, expectError, finish, as, sup, db, applyMigrations } from './_harness.mjs'

await db.exec(`
  CREATE TABLE auth.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE, created_at timestamptz DEFAULT now());
  CREATE TABLE auth.one_time_tokens (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, token_type text, token_hash text,
    created_at timestamp NOT NULL DEFAULT (now() at time zone 'UTC'), UNIQUE (user_id, token_type));
  INSERT INTO auth.users (email) VALUES ('Promoter@x.test'), ('other@x.test');
`)
await applyMigrations(['carehub_20270428_auth_link_issuances.sql'])

const one = async (sql, p) => Object.values((await sup(sql, p)).rows[0])[0]
const uid = (e) => one(`select id from auth.users where lower(email) = lower(btrim($1))`, [e])
let n = 0
const mint = async (email) => {
  const hash = `hash${++n}`
  await sup(`insert into auth.one_time_tokens (user_id, token_type, token_hash) values ($1, 'recovery_token', $2)
    on conflict (user_id, token_type) do update set token_hash = excluded.token_hash, created_at = excluded.created_at`, [await uid(email), hash])
  return hash
}
const consume = (hash) => sup(`delete from auth.one_time_tokens where token_hash = $1`, [hash])
const begin = (email, purpose = 'affiliate_setup', cooldown = 60) => one(`select auth_link_begin($1, $2, $3)`, [email, purpose, cooldown])
const issue = async (email, purpose, cooldown = 0, sent = true) => {
  const b = await begin(email, purpose, cooldown)
  if (b.status !== 'ok') return b
  const hash = await mint(email)
  await sup(`select auth_link_attach($1, $2)`, [b.id, hash])
  await sup(`select auth_link_delivered($1, $2)`, [b.id, sent])
  return { ...b, hash }
}
const status = async (hash) => (await one(`select auth_link_status($1)`, [hash]))
const age = (minutes) => sup(`with a as (update auth_link_issuances set issued_at = issued_at - $1::numeric * interval '1 minute',
    expires_at = expires_at - $1::numeric * interval '1 minute') update auth.one_time_tokens set created_at = created_at - $1::numeric * interval '1 minute'`, [minutes])

// A: a new link
const a = await issue('promoter@X.test ', 'affiliate_setup')
ok('A the address is matched without case or spaces', a.status === 'ok')
ok('A a new link is valid', (await status(a.hash)).status === 'valid')
ok('A it expires exactly 60 minutes after issue', await one(`select expires_at - issued_at = interval '60 minutes' from auth_link_issuances where id = $1`, [a.id]))
ok('A it belongs to the right account', (await one(`select user_id from auth_link_issuances where id = $1`, [a.id])) === (await uid('promoter@x.test')))
ok('A only a hash of the token is stored', !(await one(`select string_agg(i::text, '') from auth_link_issuances i`)).includes(a.hash))
ok('A checking a link does not use it', (await status(a.hash)).status === 'valid')

// Cooldown: the production incident (a second request 24 seconds after the first)
await age(24 / 60)
const c = await begin('promoter@x.test')
ok('C a second request within a minute is held back, not minted', c.status === 'cooldown' && c.retry_after > 30 && c.retry_after <= 36, JSON.stringify(c))
ok('C the first link still works', (await status(a.hash)).status === 'valid')
ok('C a password reset within the minute is held back too (same Supabase token)', (await begin('promoter@x.test', 'password_reset')).status === 'cooldown')
ok('C another account is not affected', (await begin('other@x.test')).status === 'ok')
await age(1)

// C: resend
const b = await issue('promoter@x.test', 'affiliate_setup', 60)
ok('C after the minute a resend issues a new link', b.status === 'ok' && b.hash !== a.hash)
ok('C the previous link reads as replaced, not expired', (await status(a.hash)).status === 'superseded' && !!(await status(a.hash)).newer_issued_at)
ok('C the new link has its own 60 minutes', (await status(b.hash)).status === 'valid' && await one(`select expires_at > now() + interval '59 minutes' from auth_link_issuances where id = $1`, [b.id]))
ok('C no account was created', (await one(`select count(*)::int from auth.users`)) === 2)

// D: expiry
await age(59.9)
ok('D valid just before 60 minutes', (await status(b.hash)).status === 'valid')
await age(0.2)
ok('D expired just after 60 minutes', (await status(b.hash)).status === 'expired')
const d = await issue('promoter@x.test', 'affiliate_setup', 60)
ok('D a new link works after the old one expired', (await status(d.hash)).status === 'valid')

// B: use
await consume(d.hash)
ok('B a used link reads as used', (await status(d.hash)).status === 'used')
const e = await issue('promoter@x.test', 'password_reset', 60)
ok('B a used link does not hold back the next request', e.status === 'ok')
ok('B a used link stays "used" after a later one is issued', (await status(d.hash)).status === 'used')

// Delivery
await age(2)
const f = await issue('promoter@x.test', 'affiliate_setup', 60, false)
ok('a link whose e-mail failed does not start a cooldown', f.status === 'ok' && (await begin('promoter@x.test')).status === 'ok')

// Unknown and isolation
ok('an unknown token is "unknown"', (await status('nope')).status === 'unknown' && (await status('')).status === 'unknown')
ok('an unknown address is no_account', (await begin('nobody@x.test')).status === 'no_account')
ok('the recipient is given for an affiliate link', (await one(`select auth_link_recipient($1)`, [b.hash])) === 'Promoter@x.test')
ok('... and not for a password reset link', (await one(`select auth_link_recipient($1)`, [e.hash])) === null)

for (const who of ['anon', 'a']) {
  await expectError(`${who} cannot read the table`, () => as(who, `select * from auth_link_issuances`), '42501')
  await expectError(`${who} cannot check a link directly`, () => as(who, `select auth_link_status('x')`), '42501')
  await expectError(`${who} cannot read a recipient`, () => as(who, `select auth_link_recipient('x')`), '42501')
}
finish()
