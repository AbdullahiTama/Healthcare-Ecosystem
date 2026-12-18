// @vitest-environment node
// carehub_20270409_commerce_management on PGlite, on top of the website-commerce model (carehub_20270332 → _36). The
// Commerce centre's money and activity views: read-only functions over the payment, refund, vendor-credit, return and
// payout records, for the business's owner, a team member with "Manage online orders" and a platform admin only. The
// payment-engine tables are built with their production columns (carefind_20261003, _20261009, _20261012, _20261014,
// carefind_20270103 and the live shop_order_returns / business_withdrawal_requests shapes) and stay server-only.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import {
  startDatabase, migration, json, SHOP_SCHEMA, publicationModel, publishAs,
  BIZ, OTHER, OWNER, MANAGER, PUBLISHER, CASHIER, STRANGER, ADMIN, CUSTOMER, UID, L,
} from './platformHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 180000 })

const MIGRATION = migration('carehub_20270409_commerce_management.sql')

// The engine tables with their production columns and checks (the parts these functions read), server-only as live.
const PAYMENT_ENGINE = `
  alter table businesses add column if not exists status text default 'active', add column if not exists deleted_at timestamptz;
  alter table shop_payments add column if not exists updated_at timestamptz not null default now(), add column if not exists gateway_response jsonb;
  create table public.payment_intents (id uuid primary key default gen_random_uuid(), reference text not null unique, provider text not null default 'paystack',
    provider_transaction_id text, application text not null, purpose text not null, customer_id uuid, business_id uuid, entity_type text, entity_id uuid,
    expected_amount bigint not null check (expected_amount > 0), currency text not null default 'NGN', status text not null default 'created'
      check (status in ('created','pending','verified','settled','failed','expired','needs_refund','refunded')),
    metadata jsonb not null default '{}'::jsonb, expires_at timestamptz not null default (now() + interval '24 hours'), verified_at timestamptz, settled_at timestamptz,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now(), provider_fee_kobo integer, provider_net_kobo bigint,
    constraint payment_intents_verified_has_timestamp check (status not in ('verified','settled','needs_refund','refunded') or verified_at is not null),
    constraint payment_intents_settled_has_timestamp check (status <> 'settled' or settled_at is not null));
  create table public.refunds (id uuid primary key default gen_random_uuid(), reference text not null unique, kind text not null, cause text not null
      check (cause in ('booking_cancelled','admin_refund','needs_refund_intent','shop_return','order_cancelled')),
    status text not null default 'requested' check (status in ('requested','processing','completed','failed')),
    entity_type text not null check (entity_type in ('appointment','payment_intent','shop_order')), entity_id uuid not null, payment_intent_id uuid,
    provider text not null default 'paystack', provider_transaction_reference text, customer_id uuid, business_id uuid, amount_kobo bigint, coins integer,
    business_recovered_held_kobo integer not null default 0, business_recovered_available_kobo integer not null default 0,
    business_shortfall_kobo integer not null default 0, commission_kobo integer not null default 0, provider_refund_id text, provider_status text,
    failure_reason text, reason text, requested_by uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
    completed_at timestamptz, failed_at timestamptz);
  create table public.shop_vendor_credits (order_id uuid primary key references public.shop_orders(id), business_id uuid not null,
    amount_kobo integer not null, commission_kobo integer not null, status text not null default 'held' check (status in ('held','released','reversed')),
    reversed_kobo integer not null default 0, released_kobo integer not null default 0, release_shortfall_kobo integer not null default 0,
    credited_at timestamptz not null default now(), released_at timestamptz, reversed_at timestamptz);
  create table public.reconciliation_findings (id uuid primary key default gen_random_uuid(), source text not null, kind text not null,
    subject_type text not null, subject_id text not null, severity text not null check (severity in ('info','warning','critical')), detail text not null,
    status text not null default 'open' check (status in ('open','acknowledged','resolved','dismissed')), occurrences integer not null default 1,
    first_seen_at timestamptz not null default now(), last_seen_at timestamptz not null default now(), resolved_at timestamptz, resolved_by uuid, note text);
  create table public.shop_order_returns (id uuid primary key default gen_random_uuid(), order_id uuid not null references public.shop_orders(id),
    customer_id uuid not null, vendor_business_id uuid not null, status text not null default 'requested', reason text not null, description text,
    refund_amount_kobo integer not null, refund_method text, requested_at timestamptz not null default now(), resolved_at timestamptz, resolved_by uuid,
    resolution_notes text, created_at timestamptz not null default now());
  create table public.business_withdrawal_requests (id uuid primary key default gen_random_uuid(), business_id uuid not null, amount integer not null,
    bank_name text, account_number text, account_name text, status text not null default 'pending', paystack_reference text,
    paystack_transfer_code text, paystack_recipient_code text, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
  -- live: no client grants on the engine tables (written and read only by SECURITY DEFINER functions and the service role)
  revoke all on public.payment_intents, public.refunds, public.shop_vendor_credits, public.reconciliation_findings from anon, authenticated;
`

const id = (n) => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const O = { paid: id(1), pending: id(2), refunded: id(3), late: id(4), legacy: id(5), returned: id(6), foreign: id(9) }
const ago = (d) => `now() - interval '${d}'`

let h

beforeAll(async () => {
  h = await startDatabase([
    SHOP_SCHEMA,
    ...publicationModel(),
    migration('carehub_20270335_business_websites.sql'),
    migration('carehub_20270336_website_commerce.sql'),
    PAYMENT_ENGINE,
    MIGRATION,
  ])
  await h.as(OWNER, `select save_website_draft('${BIZ}', 'pharmacy', 'kemi-pharmacy', ${json({ about: { headline: 'Kemi' }, contact: { phone: '0803' } })}, null)`)
  await h.as(OWNER, `select publish_website('${BIZ}', 1)`)
  await publishAs(h, OWNER, L(1), 'both')
  const site = (await h.one(`select id from business_websites where business_id = '${BIZ}'`)).id

  const order = (key, vendor, status, pay, total, { channel = 'carefind', website = null, when = '2 days', ref } = {}) =>
    `insert into shop_orders (id, order_ref, customer_id, vendor_business_id, status, payment_status, subtotal_kobo, commission_kobo, fulfilment_kobo,
       delivery_kobo, total_kobo, customer_name, payment_reference, source_channel, website_id, created_at)
     values ('${O[key]}', '${ref}', '${UID[CUSTOMER]}', '${vendor}', '${status}', '${pay}', ${total - 50000}, ${Math.round((total - 50000) * 0.05)}, 50000, 0,
       ${total}, 'Ada Obi', 'pay_${key}_ref', '${channel}', ${website ? `'${website}'` : 'null'}, ${ago(when)});`
  const intent = (n, key, status, amount, { settled, verified, created = '2 days', fee = null, reason = null, expires = '22 hours' } = {}) =>
    `insert into payment_intents (id, reference, application, purpose, customer_id, entity_type, entity_id, expected_amount, status, metadata,
       created_at, verified_at, settled_at, expires_at, provider_fee_kobo)
     values ('${id(100 + n)}', 'PSK_${key}_${n}_ref', 'carefind', 'shop_order', '${UID[CUSTOMER]}', 'shop_order', '${O[key]}', ${amount}, '${status}',
       ${json(reason ? { refund_reason: reason } : {})}, ${ago(created)}, ${verified ? ago(verified) : 'null'}, ${settled ? ago(settled) : 'null'},
       now() + interval '${expires}', ${fee == null ? 'null' : fee});`

  await h.db.exec([
    order('paid', BIZ, 'delivered', 'paid', 160000, { ref: 'CF-100001' }),
    order('pending', BIZ, 'pending_payment', 'pending', 80000, { ref: 'CF-100002', channel: 'business_website', website: site, when: '1 hour' }),
    order('refunded', BIZ, 'refunded', 'refunded', 50000, { ref: 'CF-100003', when: '3 days' }),
    order('late', BIZ, 'cancelled', 'failed', 90000, { ref: 'CF-100004', when: '4 days' }),
    order('legacy', BIZ, 'accepted', 'paid', 60000, { ref: 'CF-100005', when: '5 days' }),
    order('returned', BIZ, 'delivered', 'paid', 70000, { ref: 'CF-100006', when: '6 days' }),
    order('foreign', OTHER, 'delivered', 'paid', 99000, { ref: 'CF-900009' }),
    intent(1, 'paid', 'settled', 160000, { verified: '2 days', settled: '2 days', fee: 2400 }),
    intent(2, 'pending', 'pending', 80000, { created: '1 hour' }),
    intent(3, 'refunded', 'settled', 50000, { verified: '3 days', settled: '3 days', created: '3 days', fee: 750 }),
    intent(4, 'late', 'needs_refund', 90000, { verified: '1 day', created: '4 days', reason: 'order_not_payable' }),
    intent(6, 'returned', 'settled', 70000, { verified: '6 days', settled: '6 days', created: '6 days', fee: 1050 }),
    intent(9, 'foreign', 'settled', 99000, { verified: '2 days', settled: '2 days', fee: 1500 }),
    // the paid order's own attempt (an intent exists for it, so the ledger shows the intent only); a legacy order paid twice
    `insert into shop_payments (order_id, payment_reference, amount_kobo, status, gateway, gateway_response) values
       ('${O.paid}', 'PSK_paid_1_ref', 160000, 'success', 'paystack', '{"authorization":{"last4":"4081"}}'),
       ('${O.legacy}', 'legacy_attempt_a', 60000, 'success', 'paystack', '{"authorization":{"last4":"4081"}}'),
       ('${O.legacy}', 'legacy_attempt_b', 60000, 'success', 'paystack', '{"authorization":{"last4":"4081"}}');`,
    `insert into refunds (id, reference, kind, cause, status, entity_type, entity_id, provider_transaction_reference, business_id, amount_kobo, commission_kobo,
       failure_reason, created_at, completed_at, failed_at) values
       ('${id(201)}', 'RF_cancelled_1', 'card', 'order_cancelled', 'completed', 'shop_order', '${O.refunded}', 'PSK_refunded_3_ref', '${BIZ}', 50000, 2250, null, ${ago('1 day')}, ${ago('1 day')}, null),
       ('${id(202)}', 'RF_return_2', 'card', 'shop_return', 'failed', 'shop_order', '${O.returned}', 'PSK_returned_6_ref', '${BIZ}', 20000, 0, 'Insufficient balance', ${ago('5 days')}, null, ${ago('4 days')}),
       ('${id(203)}', 'RF_booking_3', 'card', 'booking_cancelled', 'completed', 'appointment', '${id(999)}', 'PSK_booking', '${BIZ}', 9999, 0, null, ${ago('1 day')}, ${ago('1 day')}, null);`,
    `insert into shop_vendor_credits (order_id, business_id, amount_kobo, commission_kobo, status, reversed_kobo, released_kobo, credited_at) values
       ('${O.paid}', '${BIZ}', 104500, 5500, 'held', 0, 0, ${ago('2 days')}),
       ('${O.returned}', '${BIZ}', 19000, 1000, 'released', 0, 19000, ${ago('6 days')}),
       ('${O.refunded}', '${BIZ}', 47500, 2500, 'reversed', 47500, 0, ${ago('3 days')}),
       ('${O.foreign}', '${OTHER}', 46550, 2450, 'held', 0, 0, ${ago('2 days')});`,
    `insert into shop_order_returns (order_id, customer_id, vendor_business_id, status, reason, refund_amount_kobo, requested_at) values
       ('${O.returned}', '${UID[CUSTOMER]}', '${BIZ}', 'requested', 'Damaged on arrival', 20000, ${ago('2 days')});`,
    `insert into reconciliation_findings (source, kind, subject_type, subject_id, severity, detail, status, note) values
       ('shop_vendor', 'credit_amount_mismatch', 'shop_order', '${O.paid}', 'warning', 'Credit does not match subtotal minus commission', 'open', null),
       ('shop_vendor', 'paid_order_without_credit', 'shop_order', '${O.paid}', 'critical', 'An old finding, already resolved', 'resolved', null),
       ('shop_vendor', 'paid_order_without_credit', 'shop_order', '${O.foreign}', 'critical', 'The other business''s finding', 'open', null);`,
    `insert into shop_order_status_history (order_id, from_status, to_status, note, created_at) values ('${O.paid}', 'in_transit', 'delivered', 'Handed over', ${ago('1 day')});`,
    `insert into business_withdrawal_requests (business_id, amount, bank_name, account_number, account_name, status, created_at, updated_at) values
       ('${BIZ}', 30000, 'GTBank', '0123456789', 'Kemi Pharmacy', 'completed', ${ago('8 days')}, ${ago('7 days')}),
       ('${BIZ}', 10000, 'GTBank', '0123456789', 'Kemi Pharmacy', 'pending', ${ago('1 day')}, ${ago('1 day')}),
       ('${OTHER}', 55000, 'Access', '9876543210', 'Other', 'completed', ${ago('1 day')}, ${ago('1 day')});`,
  ].join('\n'))
})

const PERIOD = `now() - interval '30 days', now() + interval '1 day'`
const call = (email, sql) => h.as(email, sql)
const value = async (email, sql) => Object.values((await call(email, sql))[0])[0]

describe('who may read the commerce money records', () => {
  const fns = [
    `select commerce_payment_summary('${BIZ}', ${PERIOD}) r`,
    `select commerce_payment_ledger('${BIZ}') r`,
    `select commerce_reconciliation('${BIZ}') r`,
    `select commerce_activity('${BIZ}') r`,
    `select commerce_order_payment_detail('${O.paid}') r`,
  ]

  it('the owner, a role with "Manage online orders" and a platform admin may', async () => {
    for (const who of [OWNER, PUBLISHER, ADMIN]) {
      for (const sql of fns) expect((await call(who, sql))[0].r).not.toBeNull()
    }
  })

  it('a preset role without the switch, another business, a customer and a signed-out visitor may not', async () => {
    for (const who of [MANAGER, CASHIER, STRANGER, CUSTOMER]) {
      for (const sql of fns) expect(await h.fails(who, sql)).toMatch(/Not authorized/)
    }
    for (const sql of fns) expect(await h.fails(null, sql)).toMatch(/permission denied/)
  })

  it('another business\'s owner cannot read this business\'s order, and a missing order is null', async () => {
    expect(await h.fails(STRANGER, `select commerce_order_payment_detail('${O.paid}')`)).toMatch(/Not authorized/)
    expect(await value(OWNER, `select commerce_order_payment_detail('${id(777)}') r`)).toBeNull()
  })

  it('grants no table: the engine tables stay server-only and the internal row source is not callable', async () => {
    for (const t of ['payment_intents', 'refunds', 'shop_vendor_credits', 'reconciliation_findings']) {
      expect(await h.fails(OWNER, `select count(*) from ${t}`)).toMatch(/permission denied/)
    }
    expect(await h.fails(OWNER, `select * from _commerce_payment_rows('${BIZ}')`)).toMatch(/permission denied/)
  })

  it('every function is read-only (STABLE) and SECURITY DEFINER with a fixed search_path', async () => {
    const rows = await h.all(`select proname, provolatile, prosecdef, proconfig from pg_proc
      where proname in ('commerce_can_view_payments','commerce_payment_summary','_commerce_payment_rows','commerce_payment_ledger',
                        'commerce_order_payment_detail','commerce_reconciliation','commerce_activity','website_public_link') order by proname`)
    expect(rows).toHaveLength(8)
    for (const r of rows) {
      expect(r.provolatile).toBe('s')
      expect(r.prosecdef).toBe(true)
      expect(r.proconfig.join(',')).toContain('search_path=public, pg_temp')
    }
  })
})

describe('the payment summary', () => {
  it('adds up this business\'s records only, each by its own date', async () => {
    const s = await value(OWNER, `select commerce_payment_summary('${BIZ}', ${PERIOD}) r`)
    // sales: delivered 160000 + accepted 60000 + delivered 70000; the refunded and cancelled ones are not sales
    expect(s.orders).toMatchObject({ placed: 6, confirmed_count: 3, confirmed_kobo: 290000, pending_count: 1, pending_kobo: 80000,
      failed_count: 1, failed_kobo: 90000, refunding_count: 0, refunded_count: 1, refunded_kobo: 50000 })
    // settled through Paystack: three intents (the late one is not collected), with their fees
    expect(s.collected).toEqual({ count: 3, kobo: 280000, provider_fee_kobo: 4200 })
    expect(s.late_payments).toEqual({ count: 1, kobo: 90000, awaiting_refund_count: 1 })
    // shop refunds only (the booking refund is another business line)
    expect(s.refunds).toMatchObject({ open_count: 0, failed_count: 1, completed_count: 1, completed_kobo: 50000, commission_reversed_kobo: 2250 })
    expect(s.credits).toEqual({ count: 3, share_kobo: 171000, commission_kobo: 9000, reversed_kobo: 47500, net_kobo: 123500, held_kobo: 104500, released_kobo: 19000 })
    expect(s.payouts).toMatchObject({ completed_count: 1, completed_kobo: 30000, in_progress_count: 1, in_progress_kobo: 10000 })
  })

  it('a period narrows it, and the other business sees only its own', async () => {
    const recent = await value(OWNER, `select commerce_payment_summary('${BIZ}', now() - interval '36 hours', now()) r`)
    expect(recent.orders.placed).toBe(1) // only the order placed an hour ago
    const other = await value(STRANGER, `select commerce_payment_summary('${OTHER}', ${PERIOD}) r`)
    expect(other.orders).toMatchObject({ placed: 1, confirmed_kobo: 99000 })
    expect(other.payouts.completed_kobo).toBe(55000)
  })
})

describe('the payments ledger', () => {
  const ledger = (args = '') => value(OWNER, `select commerce_payment_ledger('${BIZ}'${args}) r`)

  it('one row per payment: intents, and legacy attempts that have no intent; never another business\'s', async () => {
    const l = await ledger()
    expect(l.total).toBe(7)
    const refs = l.rows.map((r) => r.reference)
    expect(refs).toEqual(expect.arrayContaining(['PSK_paid_1_ref', 'PSK_pending_2_ref', 'PSK_late_4_ref', 'legacy_attempt_a', 'legacy_attempt_b']))
    expect(refs.filter((r) => r === 'PSK_paid_1_ref')).toHaveLength(1) // the attempt with an intent is not counted twice
    expect(refs).not.toContain('PSK_foreign_9_ref')
    expect(JSON.stringify(l)).not.toContain('last4') // no provider payload
  })

  it('filters by channel, order payment status and a search that cannot use wildcards', async () => {
    expect((await ledger(`, p_channel => 'business_website'`)).rows.map((r) => r.reference)).toEqual(['PSK_pending_2_ref'])
    expect((await ledger(`, p_payment_status => 'failed'`)).rows.map((r) => r.reference)).toEqual(['PSK_late_4_ref'])
    expect((await ledger(`, p_search => 'CF-100005'`)).total).toBe(2)
    expect((await ledger(`, p_search => '%'`)).total).toBe(0)
    // escaped: '_' is a literal underscore, not "any one character"
    expect((await ledger(`, p_search => 'CF_100005'`)).total).toBe(0)
  })

  it('pages newest first, at most 200 rows', async () => {
    const first = await ledger(`, p_limit => 3, p_offset => 0`)
    const next = await ledger(`, p_limit => 3, p_offset => 3`)
    expect(first.rows).toHaveLength(3)
    expect(new Set([...first.rows, ...next.rows].map((r) => r.id)).size).toBe(6)
    expect(new Date(first.rows[0].created_at) >= new Date(first.rows[2].created_at)).toBe(true)
    expect((await ledger(`, p_limit => 100000`)).rows).toHaveLength(7)
    expect((await ledger(`, p_limit => 0`)).rows).toHaveLength(1)
  })
})

describe('one order\'s payment record', () => {
  it('shows attempts without the provider payload, intents, refunds, the credit and returns', async () => {
    const d = await value(PUBLISHER, `select commerce_order_payment_detail('${O.returned}') r`)
    expect(d.order).toMatchObject({ order_ref: 'CF-100006', payment_status: 'paid', source_channel: 'carefind' })
    expect(d.intents.map((i) => i.status)).toEqual(['settled'])
    expect(d.refunds).toEqual([expect.objectContaining({ cause: 'shop_return', status: 'failed', failure_reason: 'Insufficient balance' })])
    expect(d.credit).toMatchObject({ status: 'released', amount_kobo: 19000 })
    // a commerce manager sees the return (documented widening) but only the owner decides it
    expect(d.returns).toEqual([expect.objectContaining({ status: 'requested', reason: 'Damaged on arrival', refund_amount_kobo: 20000 })])
    expect(d.can_decide_returns).toBe(false)
    expect((await value(OWNER, `select commerce_order_payment_detail('${O.returned}') r`)).can_decide_returns).toBe(true)
    const legacy = await value(OWNER, `select commerce_order_payment_detail('${O.legacy}') r`)
    expect(legacy.attempts).toHaveLength(2)
    expect(JSON.stringify(legacy)).not.toContain('last4')
  })

  it('a late payment is shown with the reason it was not applied', async () => {
    const d = await value(OWNER, `select commerce_order_payment_detail('${O.late}') r`)
    expect(d.intents).toEqual([expect.objectContaining({ status: 'needs_refund', refund_reason: 'order_not_payable', settled_at: null })])
  })
})

describe('reconciliation', () => {
  it('lists this business\'s open platform findings and the live checks, most serious first', async () => {
    const { findings } = await value(OWNER, `select commerce_reconciliation('${BIZ}') r`)
    const kinds = findings.map((f) => `${f.source}:${f.kind}`)
    expect(kinds).toEqual(expect.arrayContaining([
      'platform:credit_amount_mismatch', 'live:multiple_successful_attempts', 'live:payment_awaiting_confirmation',
      'live:late_payment_refund_due', 'live:refund_failed', 'live:return_awaiting_decision',
    ]))
    expect(findings.find((f) => f.kind === 'credit_amount_mismatch').order_ref).toBe('CF-100001')
    expect(findings.find((f) => f.kind === 'multiple_successful_attempts').order_ref).toBe('CF-100005')
    // resolved findings and the other business's are not shown
    expect(findings.some((f) => /already resolved|other business/.test(f.detail))).toBe(false)
    const order = { critical: 0, warning: 1, info: 2 }
    expect(findings.map((f) => order[f.severity])).toEqual([...findings.map((f) => order[f.severity])].sort((a, b) => a - b))
  })

  it('changes nothing', async () => {
    const before = await h.one(`select (select count(*) from reconciliation_findings)::int f, (select count(*) from refunds)::int r, (select string_agg(status, ',' order by id) from payment_intents) s`)
    await call(OWNER, `select commerce_reconciliation('${BIZ}')`)
    await call(OWNER, `select commerce_payment_summary('${BIZ}', ${PERIOD})`)
    expect(await h.one(`select (select count(*) from reconciliation_findings)::int f, (select count(*) from refunds)::int r, (select string_agg(status, ',' order by id) from payment_intents) s`)).toEqual(before)
  })
})

describe('activity', () => {
  it('one timeline from the existing records, with no account numbers or e-mail addresses', async () => {
    const a = await value(OWNER, `select commerce_activity('${BIZ}', 200) r`)
    const kinds = new Set(a.events.map((e) => e.kind))
    for (const k of ['order_placed', 'order_status', 'payment_settled', 'payment_late', 'refund', 'return', 'publication', 'website', 'payout']) expect(kinds).toContain(k)
    expect(a.events.filter((e) => e.kind === 'refund').map((e) => e.detail.cause)).not.toContain('booking_cancelled')
    expect(a.events.find((e) => e.kind === 'publication').subject).toBe('Panadol 500mg')
    const text = JSON.stringify(a)
    expect(text).not.toContain('0123456789')
    expect(text).not.toContain(OWNER)
    expect(text).not.toContain('CF-900009')
    expect(a.next).toBeNull()
  })

  it('pages back without skipping or repeating events that share a timestamp', async () => {
    const all = (await value(OWNER, `select commerce_activity('${BIZ}', 200) r`)).events
    // the publication and website events were written in the same transactions: several share a timestamp
    expect(new Set(all.map((e) => e.at)).size).toBeLessThan(all.length)
    const seen = []
    let cursor = null
    for (let i = 0; i < 50; i++) {
      const args = cursor ? `, ${JSON.stringify(cursor.before).replace(/"/g, "'")}::timestamptz, '${cursor.before_key}'` : ', null, null'
      const page = await value(OWNER, `select commerce_activity('${BIZ}', 3${args}) r`)
      seen.push(...page.events)
      if (!page.next) break
      cursor = page.next
    }
    expect(seen.map((e) => e.key)).toEqual(all.map((e) => e.key))
  })
})

describe('the public website link (CareFind store page)', () => {
  it('gives anyone the published site of a listed business, and a custom domain only once verified', async () => {
    const link = await value(null, `select website_public_link('${BIZ}') r`)
    expect(link).toMatchObject({ slug: 'kemi-pharmacy', path: '/site/kemi-pharmacy', custom_domain: null })
    await h.db.exec(`update business_websites set custom_domain = 'www.kemi.ng', custom_domain_status = 'pending' where business_id = '${BIZ}'`)
    expect((await value(null, `select website_public_link('${BIZ}') r`)).custom_domain).toBeNull()
    await h.db.exec(`update business_websites set custom_domain_status = 'verified' where business_id = '${BIZ}'`)
    expect((await value(null, `select website_public_link('${BIZ}') r`)).custom_domain).toBe('www.kemi.ng')
  })

  it('gives nothing for a hidden, inactive or deleted business, or one without a published site', async () => {
    for (const change of [`visible_on_carefind = false`, `status = 'suspended'`, `deleted_at = now()`]) {
      await h.db.exec(`update businesses set ${change} where id = '${BIZ}'`)
      expect(await value(null, `select website_public_link('${BIZ}') r`)).toBeNull()
      await h.db.exec(`update businesses set visible_on_carefind = true, status = 'active', deleted_at = null where id = '${BIZ}'`)
    }
    expect(await value(null, `select website_public_link('${OTHER}') r`)).toBeNull()
    await h.db.exec(`update business_websites set status = 'unpublished' where business_id = '${BIZ}'`)
    expect(await value(null, `select website_public_link('${BIZ}') r`)).toBeNull()
    await h.db.exec(`update business_websites set status = 'published' where business_id = '${BIZ}'`)
  })
})

describe('applying the migration', () => {
  it('can be applied again without error (no data changes, functions replaced)', async () => {
    await h.db.exec(MIGRATION)
    expect((await value(OWNER, `select commerce_payment_summary('${BIZ}', ${PERIOD}) r`)).orders.placed).toBe(6)
  })

  it('refuses to run before its prerequisites', async () => {
    const bare = await startDatabase([])
    await expect(bare.db.exec(MIGRATION)).rejects.toThrow(/apply carehub_20270336_website_commerce first/)
  })
})
