// @vitest-environment node
// Customer support (carehub_20270403) on PGlite: conversations, references, replies, internal notes, assignment,
// status lifecycle, isolation between customers and businesses, support roles and best-effort notifications.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { createDb, user, rejects } from '../affiliate/fixture.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const admin = user(1, 'admin@carehub.test')          // platform admin = support admin
const agentA = user(30, 'agent.a@carehub.test')
const agentB = user(31, 'agent.b@carehub.test')
const supervisor = user(32, 'super@carehub.test')
const owner1 = user(40, 'owner1@shop.test')
const cashier1 = user(41, 'cashier1@shop.test')
const owner2 = user(42, 'owner2@shop.test')
const affiliate = user(43, 'aff@affiliates.test')
const stranger = user(44, 'stranger@nowhere.test')

let h, db, one, all, as
let biz1, biz2
const st = {}
const rpc = (u, fn, args = []) => as(u, ({ one: o }) => o(`select ${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) r`, args)).then((r) => r.r)
const create = (u, business, category, subject, message) => rpc(u, 'public.support_create_conversation', [business, category, subject, message])
const conversation = (u, id) => rpc(u, 'public.support_conversation', [id])

beforeAll(async () => {
  h = await createDb({ support: true })
  ;({ db, one, all, as } = h)
  for (const u of [admin, agentA, agentB, supervisor, owner1, cashier1, owner2, affiliate, stranger]) await h.addUser(u)
  biz1 = await h.addBusiness({ name: 'Shop One', email: owner1.email })
  biz2 = await h.addBusiness({ name: 'Shop Two', email: owner2.email })
  await db.query(`insert into staff (business_id, full_name, email, role) values ($1, 'Cash One', $2, 'Cashier')`, [biz1, cashier1.email])
  await db.query(`insert into affiliates (user_id, full_name, email) values ($1, 'Aff One', $2)`, [affiliate.id, affiliate.email])
})

describe('support staff administration', () => {
  it('only a platform admin grants support roles, and only to confirmed accounts', async () => {
    await rejects(rpc(owner1, 'public.admin_support_set_staff', [agentA.email, 'support_agent', true, 'Agent A']), /Only a platform administrator/)
    await rejects(rpc(admin, 'public.admin_support_set_staff', ['nobody@x.test', 'support_agent', true, null]), /No confirmed CareHub account/)
    await rpc(admin, 'public.admin_support_set_staff', [agentA.email, 'support_agent', true, 'Agent A'])
    await rpc(admin, 'public.admin_support_set_staff', [agentB.email, 'support_agent', true, 'Agent B'])
    await rpc(admin, 'public.admin_support_set_staff', [supervisor.email, 'support_supervisor', true, 'Sue'])
    expect(await rpc(agentA, 'public.support_role')).toBe('support_agent')
    expect(await rpc(admin, 'public.support_role')).toBe('support_admin')
    expect(await rpc(owner1, 'public.support_role')).toBeNull()
    expect((await one(`select count(*)::int n from admin_audit_log where action = 'support.staff'`)).n).toBe(3)
  })

  it('a new agent is invited through the server only; the actor is re-checked; the role waits on the e-mailed setup link', async () => {
    const invitee = await h.addUser(user(33, 'new.agent@carehub.test', { unconfirmed: true }))
    const invite = (actor, email, role = 'support_agent') => as('service', ({ one: o }) =>
      o('select support_invite_staff($1, $2, $3, $4, $5) r', [actor.id, actor.email, email, role, 'New Agent'])).then((r) => r.r)
    // no browser role can call it, not even a platform admin's session
    await rejects(rpc(admin, 'public.support_invite_staff', [admin.id, admin.email, invitee.email, 'support_agent', null]), /permission denied/)
    await rejects(invite(owner1, invitee.email), /Only a platform administrator/)
    await rejects(invite(admin, 'nobody@x.test'), /does not exist yet/)
    await rejects(invite(admin, invitee.email, 'superuser'), /Unknown support role/)
    await rejects(invite(admin, admin.email), /your own support role/)
    expect(await invite(admin, invitee.email)).toMatchObject({ user_id: invitee.id, confirmed: false, role: 'support_agent', display_name: 'New Agent' })
    // the grant on an unconfirmed account is the only route that allows it; the direct path still needs a confirmed one
    await rejects(rpc(admin, 'public.admin_support_set_staff', [invitee.email, 'support_supervisor', true, null]), /Invite the person instead/)
    expect((await one(`select count(*)::int n from admin_audit_log where action = 'support.staff' and target_id = $1`, [invitee.id])).n).toBe(1)
    // re-inviting changes the role and stays one row
    await invite(admin, invitee.email, 'support_supervisor')
    expect(await all('select role from support_staff where user_id = $1', [invitee.id])).toEqual([{ role: 'support_supervisor' }])
    await db.query('update support_staff set is_active = false where user_id = $1', [invitee.id])
  })

  it('settings are support-admin only and set the honest availability copy', async () => {
    await rejects(rpc(agentA, 'public.admin_support_update_settings', ['x', 4, null]), /Support admins only/)
    await as(admin, ({ q }) => q(`select admin_support_update_settings('Mon–Fri, 8am–6pm WAT', 8, 'team@carehub.test')`))
    const info = await rpc(stranger, 'public.support_public_info')
    expect(info).toMatchObject({ working_hours_text: 'Mon–Fri, 8am–6pm WAT', response_target_hours: 8 })
    expect(info.categories.map((c) => c.key)).toEqual(expect.arrayContaining([
      'registration_login', 'payments', 'subscription', 'technical', 'business_verification', 'navigation_usage', 'general_feedback', 'complaint']))
  })
})

describe('customers open conversations', () => {
  it('validates the request and requires sign-in', async () => {
    await rejects(as('anon', ({ q }) => q(`select support_create_conversation(null, 'payments', 'Help me', 'x')`)), /permission denied|Sign in/)
    await rejects(create(owner1, biz1, 'nope', 'Help me', 'x'), /Choose a category/)
    await rejects(create(owner1, biz1, 'payments', 'a', 'x'), /short summary/)
    await rejects(create(owner1, biz2, 'payments', 'Help me', 'x'), /do not belong/)
  })

  it('creates a conversation with a reference, persists the message with no agent online, and acknowledges', async () => {
    const r = await create(owner1, biz1, 'payments', 'Paystack charged twice', 'I was charged twice for my renewal.')
    expect(r.reference).toMatch(/^SUP-\d{4}-\d{6}$/)
    expect(r.status).toBe('open')
    st.t1 = r.id
    const t = await one('select * from support_tickets where id = $1', [r.id])
    expect(t).toMatchObject({ requester_kind: 'owner', requester_email: owner1.email, category: 'payments', business_id: biz1 })
    expect(t.sla_due_at - t.created_at).toBe(8 * 3600000)
    const n = await one(`select * from staff_notifications where kind = 'support' and business_id = $1`, [biz1])
    expect(n.link).toBe(`/dashboard/support?ticket=${r.id}`)
    const mails = await all(`select event_key, to_email from email_outbox order by id`)
    expect(mails).toEqual([
      { event_key: 'support_request_received', to_email: owner1.email },
      { event_key: 'support_team_alert', to_email: 'team@carehub.test' },
    ])
  })

  it('references are unique and sequential', async () => {
    const r = await create(cashier1, biz1, 'technical', 'Printer not working', 'Receipts do not print.')
    st.t2 = r.id
    const refs = (await all('select reference from support_tickets order by created_at')).map((x) => x.reference)
    expect(new Set(refs).size).toBe(refs.length)
    expect((await one('select requester_kind from support_tickets where id = $1', [r.id])).requester_kind).toBe('staff')
  })

  it('affiliates and other signed-in users can open conversations without a business', async () => {
    const a = await create(affiliate, null, 'payments', 'Payout question', 'When is the next payout?')
    expect((await one('select requester_kind from support_tickets where id = $1', [a.id])).requester_kind).toBe('affiliate')
    st.t3 = (await create(owner2, biz2, 'subscription', 'Upgrade plan', 'How do I upgrade?')).id
  })
})

describe('isolation', () => {
  it('a customer sees only their own conversations; an owner also sees their staff conversations', async () => {
    const mine = await rpc(cashier1, 'public.support_my_conversations', [null])
    expect(mine.map((x) => x.id)).toEqual([st.t2])
    const owners = await rpc(owner1, 'public.support_my_conversations', [null])
    expect(owners.map((x) => x.id).sort()).toEqual([st.t1, st.t2].sort())
    const other = await rpc(owner2, 'public.support_my_conversations', [null])
    expect(other.map((x) => x.id)).toEqual([st.t3])
  })

  it('opening another customer\'s conversation is refused', async () => {
    await rejects(conversation(owner2, st.t1), /not found/)
    await rejects(conversation(cashier1, st.t1), /not found/)
    await rejects(rpc(stranger, 'public.support_customer_reply', [st.t1, 'hi']), /not found/)
  })

  it('direct reads are limited to the caller\'s own conversations; nobody writes the tables', async () => {
    expect((await as(owner2, ({ q }) => q('select id from support_tickets'))).map((r) => r.id)).toEqual([st.t3])
    expect((await as(cashier1, ({ q }) => q('select id from support_tickets'))).map((r) => r.id)).toEqual([st.t2])
    expect(await as(owner1, ({ q }) => q('select * from support_events'))).toEqual([])
    expect(await as(owner1, ({ q }) => q('select * from support_staff'))).toEqual([])
    await rejects(as(owner1, ({ q }) => q(`insert into support_tickets (subject, body) values ('x', 'y')`)), /permission denied/)
    await rejects(as(owner1, ({ q }) => q(`update support_messages set body = 'x'`)), /permission denied/)
  })

  it('customers cannot use the support desk', async () => {
    await rejects(rpc(owner1, 'public.support_inbox', ['all', null, null, null, 200]), /Support staff only/)
    await rejects(rpc(owner1, 'public.support_analytics', [null, null]), /Support staff only/)
    await rejects(rpc(owner1, 'public.support_staff_reply', [st.t1, 'hi', false, null]), /cannot reply/)
  })
})

describe('the support desk', () => {
  it('agents see unassigned conversations; supervisors see all but cannot act', async () => {
    const inbox = await rpc(agentA, 'public.support_inbox', ['unassigned', null, null, null, 200])
    expect(inbox.length).toBe(4)
    const sup = await conversation(supervisor, st.t1)
    expect(sup).toMatchObject({ viewer: 'support', can_act: false })
    await rejects(rpc(supervisor, 'public.support_staff_reply', [st.t1, 'hi', false, null]), /cannot reply/)
    await rejects(rpc(supervisor, 'public.support_assign', [st.t1, supervisor.id]), /cannot assign/)
  })

  it('an agent takes an unassigned conversation; another agent then loses access', async () => {
    await rejects(rpc(agentA, 'public.support_assign', [st.t1, agentB.id]), /only take an unassigned conversation for themselves/)
    await as(agentA, ({ q }) => q('select support_assign($1, $2)', [st.t1, agentA.id]))
    expect((await one('select status, assignee_user_id from support_tickets where id = $1', [st.t1]))).toEqual({ status: 'assigned', assignee_user_id: agentA.id })
    await rejects(conversation(agentB, st.t1), /not found/)
    expect((await rpc(agentB, 'public.support_inbox', ['all', null, null, null, 200])).map((x) => x.id)).not.toContain(st.t1)
  })

  it('internal notes are hidden from the customer; replies show the agent\'s display name (carehub_20270406)', async () => {
    await as(agentA, ({ q }) => q(`select support_staff_reply($1, 'Check Paystack dashboard for duplicate', true, 'in_progress')`, [st.t1]))
    const notes = await all(`select count(*)::int n from staff_notifications where kind = 'support'`)
    await as(agentA, ({ q }) => q(`select support_staff_reply($1, 'We have refunded the duplicate charge.', false, null)`, [st.t1]))
    const cust = await conversation(owner1, st.t1)
    expect(cust.viewer).toBe('customer')
    expect(cust.events).toBeNull()
    expect(cust.messages.map((m) => m.body)).toEqual(['I was charged twice for my renewal.', 'We have refunded the duplicate charge.'])
    expect(cust.messages[1].author_name).toBe('Agent A')
    expect(cust.ticket.requester_email).toBeNull()
    expect(cust.ticket.assignee_user_id).toBeNull()
    // internal notes are also invisible through a direct table read
    expect((await as(owner1, ({ q }) => q('select body from support_messages where ticket_id = $1', [st.t1]))).map((m) => m.body))
      .toEqual(['I was charged twice for my renewal.', 'We have refunded the duplicate charge.'])
    const staffView = await conversation(agentA, st.t1)
    expect(staffView.messages.some((m) => m.is_internal && m.body.includes('Paystack dashboard'))).toBe(true)
    expect(staffView.events.length).toBeGreaterThan(2)
    expect((await one('select status, first_response_at from support_tickets where id = $1', [st.t1])).status).toBe('awaiting_customer')
    // the internal note produced no customer notification; the reply did
    expect((await one(`select count(*)::int n from staff_notifications where kind = 'support'`)).n).toBe(notes[0].n + 1)
    expect((await one(`select count(*)::int n from email_outbox where event_key = 'support_reply'`)).n).toBe(1)
  })

  it('the customer reply moves it to awaiting support; resolved then reopens on reply', async () => {
    expect((await rpc(owner1, 'public.support_customer_reply', [st.t1, 'Thanks, received.'])).status).toBe('awaiting_support')
    await as(agentA, ({ q }) => q(`select support_set_status($1, 'resolved', 'Refund confirmed')`, [st.t1]))
    expect((await one(`select count(*)::int n from email_outbox where event_key = 'support_resolved'`)).n).toBe(1)
    const r = await rpc(owner1, 'public.support_customer_reply', [st.t1, 'Actually it happened again'])
    expect(r.status).toBe('awaiting_support')
    const t = await one('select reopened_count, resolved_at from support_tickets where id = $1', [st.t1])
    expect(t).toEqual({ reopened_count: 1, resolved_at: null })
  })

  it('a closed conversation is final for the customer; staff can reopen it', async () => {
    await as(agentA, ({ q }) => q(`select support_set_status($1, 'closed', null)`, [st.t1]))
    await rejects(rpc(owner1, 'public.support_customer_reply', [st.t1, 'one more']), /closed/)
    await as(agentA, ({ q }) => q(`select support_set_status($1, 'in_progress', 'Customer called')`, [st.t1]))
    expect((await one('select status, reopened_count from support_tickets where id = $1', [st.t1]))).toEqual({ status: 'in_progress', reopened_count: 2 })
  })

  it('status history records every change with its actor; messages and events are append-only', async () => {
    const ev = await all(`select action, from_status, to_status, actor_user_id from support_events where ticket_id = $1 order by id`, [st.t1])
    expect(ev.map((e) => e.action)).toEqual(expect.arrayContaining(['created', 'assigned', 'internal_note', 'message', 'status_changed', 'reopened']))
    expect(ev.find((e) => e.action === 'assigned').actor_user_id).toBe(agentA.id)
    await rejects(db.query(`update support_messages set body = 'edited'`), /append-only/)
    await rejects(db.query(`update support_events set action = 'x'`), /append-only/)
  })

  it('deactivating an agent returns their open conversations to the queue', async () => {
    await as(agentB, ({ q }) => q('select support_assign($1, $2)', [st.t3, agentB.id]))
    await rpc(admin, 'public.admin_support_set_staff', [agentB.email, 'support_agent', false, null])
    expect((await one('select assignee_user_id, status from support_tickets where id = $1', [st.t3]))).toEqual({ assignee_user_id: null, status: 'open' })
    await rejects(rpc(agentB, 'public.support_inbox', ['all', null, null, null, 200]), /Support staff only/)
  })

  it('search and filters', async () => {
    const byRef = await rpc(admin, 'public.support_inbox', ['all', null, null, (await one('select reference from support_tickets where id = $1', [st.t2])).reference, 200])
    expect(byRef.map((x) => x.id)).toEqual([st.t2])
    const byCat = await rpc(admin, 'public.support_inbox', ['all', null, 'subscription', null, 200])
    expect(byCat.map((x) => x.id)).toEqual([st.t3])
  })

  it('analytics are counts and durations without message content', async () => {
    const a = await rpc(supervisor, 'public.support_analytics', [null, null])
    expect(a.totals.created).toBe(4)
    expect(a.totals.reopened).toBe(1)
    expect(a.totals.avg_first_response_hours).not.toBeNull()
    expect(JSON.stringify(a)).not.toContain('charged twice')
    expect(a.by_category.find((c) => c.key === 'payments').total).toBe(2)
  })
})

describe('notifications never block saving', () => {
  it('an outbox failure is logged and the conversation is still created', async () => {
    await db.query(`select set_config('app.fail_email', 'on', false)`)
    try {
      const r = await create(owner2, biz2, 'complaint', 'Rude delivery', 'The courier was rude.')
      expect(r.reference).toMatch(/^SUP-/)
      expect((await one('select count(*)::int n from support_messages where ticket_id = $1', [r.id])).n).toBe(1)
      const failed = await all(`select metadata from support_events where ticket_id = $1 and action = 'notification_failed'`, [r.id])
      expect(failed.map((f) => f.metadata.channel).sort()).toEqual(['email', 'team_email'])
    } finally {
      await db.query(`select set_config('app.fail_email', 'off', false)`)
    }
  })

  it('a customer is rate limited', async () => {
    for (let i = 0; i < 5; i++) await create(stranger, null, 'general_feedback', `Feedback ${i}`, 'x')
    await db.query(`update support_tickets set created_at = now() where user_id = $1`, [stranger.id])
    for (let i = 5; i < 10; i++) await create(stranger, null, 'general_feedback', `Feedback ${i}`, 'x')
    await rejects(create(stranger, null, 'general_feedback', 'One too many', 'x'), /10 requests in the last hour/)
  })
})

describe('live chat presence (carehub_20270404)', () => {
  const online = () => rpc(stranger, 'public.support_public_info').then((i) => i.agent_online)
  const heartbeat = (u, available = true) => rpc(u, 'public.support_heartbeat', [available])

  it('nobody is online until an agent says so', async () => {
    await db.query('delete from support_presence')
    expect(await online()).toBe(false)
  })

  it('only support admins and agents can take live chats', async () => {
    await rejects(heartbeat(owner1), /Only support admins and agents/)
    await rejects(heartbeat(supervisor), /Only support admins and agents/)
    await rejects(heartbeat(affiliate), /Only support admins and agents/)
    expect((await one('select count(*)::int n from support_presence')).n).toBe(0)
  })

  it('an available agent shows as online, without revealing who', async () => {
    expect(await heartbeat(agentA)).toBe(true)
    const info = await rpc(stranger, 'public.support_public_info')
    expect(info.agent_online).toBe(true)
    expect(JSON.stringify(info)).not.toContain(agentA.email)
    expect(JSON.stringify(info)).not.toContain(agentA.id)
  })

  it('switching off, or a missed heartbeat, takes the agent offline', async () => {
    expect(await heartbeat(agentA, false)).toBe(false)
    expect(await online()).toBe(false)
    await heartbeat(agentA)
    await db.query(`update support_presence set last_seen_at = now() - interval '2 minutes'`)
    expect(await online()).toBe(false)
    await heartbeat(agentA)
    expect(await online()).toBe(true)
    await heartbeat(agentA, false)
  })

  it('a stale row for someone who lost the role does not count; a platform admin does', async () => {
    await db.query('insert into support_presence (user_id) values ($1)', [agentB.id])   // agentB was deactivated above
    expect(await online()).toBe(false)
    await heartbeat(admin)
    expect(await online()).toBe(true)
    await heartbeat(admin, false)
    expect(await online()).toBe(false)
  })

  it('presence is reachable only through the functions', async () => {
    await rejects(as(agentA, ({ q }) => q('select * from support_presence')), /permission denied/)
    await rejects(as(agentA, ({ q }) => q('insert into support_presence (user_id) values ($1)', [agentA.id])), /permission denied/)
    await rejects(as(agentA, ({ q }) => q('select public._support_agent_online()')), /permission denied/)
    await rejects(as('anon', ({ q }) => q('select public.support_heartbeat(true)')), /permission denied/)
  })
})

describe('visitor chat and instant signals (carehub_20270405)', () => {
  const hash = (n) => String(n).repeat(64).slice(0, 64)
  const service = (fn, args) => as('service', ({ one: o }) => o(`select ${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) r`, args)).then((r) => r.r)
  const start = (token, ip, name, email, message, category = 'general_feedback') =>
    service('public.support_guest_start', [token, ip, name, email, category, message])
  let guest

  beforeAll(async () => {
    // stand-in for Supabase's realtime.send: records what the database broadcasts
    await db.exec(`create schema if not exists realtime;
      create table realtime.sent (payload jsonb, event text, topic text, private boolean);
      create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
        language sql as $$ insert into realtime.sent values (payload, event, topic, private) $$;`)
  })

  it('only the server can start a guest chat; browsers cannot call the guest functions', async () => {
    for (const u of ['anon', owner1]) {
      await rejects(as(u, ({ q }) => q(`select support_guest_start($1, null, 'Ada', 'ada@x.test', 'general_feedback', 'Hi')`, [hash(1)])), /permission denied/)
      await rejects(as(u, ({ q }) => q('select support_guest_conversation($1)', [hash(1)])), /permission denied/)
      await rejects(as(u, ({ q }) => q(`select support_guest_reply($1, 'x')`, [hash(1)])), /permission denied/)
      await rejects(as(u, ({ q }) => q('select * from support_guest_access')), /permission denied/)
    }
    await rejects(as('anon', ({ q }) => q('select support_conversation($1)', ['00000000-0000-4000-8000-000000000000'])), /permission denied/)
  })

  it('visitors see the public live status without signing in', async () => {
    const info = await as('anon', ({ one: o }) => o('select support_public_info() r')).then((r) => r.r)
    expect(info).toHaveProperty('agent_online')
    expect(info.categories.length).toBeGreaterThan(0)
  })

  it('validates the visitor and the message', async () => {
    await rejects(start('not-a-hash', 'ip1', 'Ada', 'ada@x.test', 'Hi'), /Invalid chat token/)
    await rejects(start(hash(1), 'ip1', 'A', 'ada@x.test', 'Hi'), /Enter your name/)
    await rejects(start(hash(1), 'ip1', 'Ada', 'not-an-email', 'Hi'), /valid email/)
    await rejects(start(hash(1), 'ip1', 'Ada', 'ada@x.test', '   '), /Write a message/)
    await rejects(start(hash(1), 'ip1', 'Ada', 'ada@x.test', 'Hi', 'nope'), /Choose a category/)
  })

  it('starts a guest chat: subject from the first line, team alerted, no e-mail to the typed address', async () => {
    const outboxBefore = (await one(`select count(*)::int n from email_outbox where to_email = 'ada@x.test'`)).n
    guest = await start(hash('a'), 'ip-guest', 'Ada Visitor', 'Ada@X.test', 'Cannot find the pricing page\nwhere is it?', 'navigation_usage')
    expect(guest).toMatchObject({ reference: expect.stringMatching(/^SUP-/), subject: 'Cannot find the pricing page', live_key: expect.any(String) })
    const t = await one('select requester_kind, requester_email, user_id, live_key::text from support_tickets where id = $1', [guest.id])
    expect(t).toEqual({ requester_kind: 'guest', requester_email: 'ada@x.test', user_id: null, live_key: guest.live_key })
    expect((await one(`select count(*)::int n from email_outbox where to_email = 'ada@x.test'`)).n).toBe(outboxBefore)
    expect((await one(`select token_hash from support_guest_access where ticket_id = $1`, [guest.id])).token_hash).toBe(hash('a'))
    const sent = await all(`select event, topic, private from realtime.sent where topic = $1`, ['support-live:' + guest.live_key])
    expect(sent).toEqual([{ event: 'changed', topic: 'support-live:' + guest.live_key, private: false }])
  })

  it('the token opens only its own conversation, as a customer view', async () => {
    const c = await service('public.support_guest_conversation', [hash('a')])
    expect(c.viewer).toBe('customer')
    expect(c.ticket).toMatchObject({ id: guest.id, live_key: guest.live_key, requester_email: null, assignee_user_id: null })
    expect(c.messages).toEqual([expect.objectContaining({ author_kind: 'customer', mine: true })])
    await rejects(service('public.support_guest_conversation', [hash('b')]), /Conversation not found/)
    // a signed-in customer's ticket is never reachable as a guest
    const own = await one(`select g.token_hash from support_guest_access g join support_tickets t on t.id = g.ticket_id where t.requester_kind <> 'guest'`)
    expect(own).toBeUndefined()
  })

  it('agents see visitors in the inbox; a reply signals the chat, e-mails the guest, and internal notes stay silent', async () => {
    const inbox = await rpc(admin, 'public.support_inbox', ['all', null, null, guest.reference, 200])
    expect(inbox).toEqual([expect.objectContaining({ id: guest.id, requester_kind: 'guest', requester_email: 'ada@x.test' })])
    const staffView = await conversation(agentA, guest.id)
    expect(staffView.ticket.live_key).toBe(guest.live_key)

    await db.query('delete from realtime.sent')
    await as(admin, ({ q }) => q(`select support_staff_reply($1, 'Internal: check the menu', true, null)`, [guest.id]))
    expect((await one('select count(*)::int n from realtime.sent')).n).toBe(0)
    await as(agentA, ({ q }) => q(`select support_staff_reply($1, 'It is under Plans in the menu.', false, null)`, [guest.id]))
    expect((await one('select count(*)::int n from realtime.sent where topic = $1', ['support-live:' + guest.live_key])).n).toBeGreaterThanOrEqual(1)
    const mail = await all(`select event_key, payload from email_outbox where to_email = 'ada@x.test'`)
    expect(mail.map((m) => m.event_key)).toEqual(['support_guest_reply'])
    expect(JSON.stringify(mail[0].payload)).not.toContain('under Plans')

    const c = await service('public.support_guest_conversation', [hash('a')])
    expect(c.messages.map((m) => [m.author_kind, m.author_name])).toEqual([['customer', 'Ada Visitor'], ['support', 'Agent A']])
    expect(JSON.stringify(c)).not.toContain('Internal: check the menu')
  })

  it('the guest replies; closed chats are final; message limits apply', async () => {
    expect(await service('public.support_guest_reply', [hash('a'), 'Found it, thanks!'])).toMatchObject({ status: 'awaiting_support' })
    await rejects(service('public.support_guest_reply', [hash('a'), '  ']), /Write a message/)
    await as(admin, ({ q }) => q(`select support_set_status($1, 'closed', null)`, [guest.id]))
    await rejects(service('public.support_guest_reply', [hash('a'), 'one more']), /closed/)
  })

  it('limits new guest chats per connection and per address', async () => {
    for (let i = 0; i < 4; i++) await start(hash(`c${i}`), 'ip-guest', 'Ada Visitor', `ada${i}@x.test`, 'Hello there')
    await rejects(start(hash('c9'), 'ip-guest', 'Ada Visitor', 'other@x.test', 'Hello there'), /from this connection/)
    for (let i = 0; i < 5; i++) await start(hash(`d${i}`), `ip-${i}`, 'Bo', 'bo@x.test', 'Hello there')
    await rejects(start(hash('d9'), 'ip-9', 'Bo', 'BO@x.test', 'Hello there'), /for this email address/)
  })

  it('signed-in conversations also carry a live key; their own view is unchanged', async () => {
    const c = await conversation(owner1, st.t1 || (await one('select id from support_tickets where user_id = $1 limit 1', [owner1.id])).id)
    expect(c.ticket.live_key).toMatch(/^[0-9a-f-]{36}$/)
    expect(c.viewer).toBe('customer')
    expect(c.ticket.requester_email).toBeNull()
  })
})

describe('routing, connection state and attachments (carehub_20270406)', () => {
  const heartbeat = (u, available = true) => rpc(u, 'public.support_heartbeat', [available])
  const hash = (c) => c.repeat(64)
  const service = (fn, args) => as('service', ({ one: o }) => o(`select ${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) r`, args)).then((r) => r.r)
  const ticket = (id) => one('select status, assignee_user_id, auto_assigned, assigned_at is not null as stamped from support_tickets where id = $1', [id])
  const uuid = () => crypto.randomUUID()
  // An upload as the person's own session (the storage policy decides), or as the server for a visitor.
  const upload = (u, path, type = 'image/png', size = 2048) => {
    const sql = `insert into storage.objects (bucket_id, name, owner, owner_id, metadata)
                 values ('support-files', $1, auth.uid(), auth.uid()::text, jsonb_build_object('size', $2::bigint, 'mimetype', $3::text)) returning name`
    return as(u, ({ q }) => q(sql, [path, size, type]))
  }
  const sendFiles = (u, id, text, files) => rpc(u, 'public.support_customer_reply', [id, text, JSON.stringify(files)])
  const chats = {}

  beforeAll(async () => {
    // earlier blocks leave conversations and heartbeats behind: start from an empty queue with nobody online
    await db.query(`update support_tickets set status = 'closed', closed_at = now() where status <> 'closed'`)
    await db.query('delete from support_presence')
    await rpc(admin, 'public.admin_support_set_staff', [agentB.email, 'support_agent', true, 'Agent B']) // deactivated earlier
  })

  it('a new chat waits in the queue while nobody is online, and the customer is told their place', async () => {
    chats.a = (await create(owner1, biz1, 'general_feedback', 'First in line', 'Hello?')).id
    chats.b = (await create(owner2, biz2, 'general_feedback', 'Second in line', 'Anyone there?')).id
    const a = await conversation(owner1, chats.a)
    const b = await conversation(owner2, chats.b)
    expect(a.ticket).toMatchObject({ status: 'open', agent: null, queue_position: 1, agent_online: false })
    expect(b.ticket).toMatchObject({ agent: null, queue_position: 2 })
    expect(a.agent_events).toEqual([])
  })

  it('an agent coming online picks up the oldest chat; the customer sees who joined', async () => {
    await rpc(admin, 'public.admin_support_set_routing', [true, 1])
    await heartbeat(agentA)
    expect(await ticket(chats.a)).toEqual({ status: 'assigned', assignee_user_id: agentA.id, auto_assigned: true, stamped: true })
    expect(await ticket(chats.b)).toMatchObject({ status: 'open', assignee_user_id: null })
    const a = await conversation(owner1, chats.a)
    expect(a.ticket).toMatchObject({ agent: { name: 'Agent A', online: true }, queue_position: null, agent_online: true })
    expect(a.ticket.assignee_user_id).toBeNull() // the customer gets a name, never the account id
    expect(a.agent_events).toEqual([expect.objectContaining({ joined: 'Agent A', left: null })])
    expect((await conversation(owner2, chats.b)).ticket.queue_position).toBe(1)
    // the second agent takes the next chat (fewest open chats first)
    await heartbeat(agentB)
    expect(await ticket(chats.b)).toMatchObject({ status: 'assigned', assignee_user_id: agentB.id, auto_assigned: true })
  })

  it('a full team leaves new chats queued; a freed slot takes the next one at once', async () => {
    chats.c = (await create(owner1, biz1, 'general_feedback', 'Third', 'Me too')).id
    expect(await ticket(chats.c)).toMatchObject({ assignee_user_id: null })
    expect((await conversation(owner1, chats.c)).ticket).toMatchObject({ queue_position: 1, agent_online: true })
    await as(agentA, ({ q }) => q(`select support_set_status($1, 'resolved', null)`, [chats.a]))
    expect(await ticket(chats.c)).toMatchObject({ status: 'assigned', assignee_user_id: agentA.id })
  })

  it('an agent who goes away before replying hands the chat back; replied and manual chats stay', async () => {
    await as(agentB, ({ q }) => q(`select support_staff_reply($1, 'Hi, I am here', false, null)`, [chats.b]))
    await heartbeat(agentB, false)
    expect(await ticket(chats.b)).toMatchObject({ assignee_user_id: agentB.id }) // already answered: stays with B
    await heartbeat(agentA, false)
    expect(await ticket(chats.c)).toMatchObject({ status: 'open', assignee_user_id: null, auto_assigned: false })
    const c = await conversation(owner1, chats.c)
    expect(c.agent_events.map((e) => [e.joined, e.left])).toEqual([['Agent A', null], [null, 'Agent A']])
    expect(c.ticket).toMatchObject({ agent: null, agent_online: false, queue_position: 1 })
    // an admin assigns by hand to someone offline: routing leaves it alone
    await as(admin, ({ q }) => q('select support_assign($1, $2)', [chats.c, agentA.id]))
    await heartbeat(agentB)
    expect(await ticket(chats.c)).toMatchObject({ assignee_user_id: agentA.id, auto_assigned: false })
    expect((await conversation(owner1, chats.c)).ticket.agent).toMatchObject({ name: 'Agent A', online: false })
    await heartbeat(agentB, false)
  })

  it('only support admins change routing; with auto-assign off chats wait for someone to take them', async () => {
    await rejects(rpc(agentA, 'public.admin_support_set_routing', [false, 3]), /Support admins only/)
    await rejects(rpc(admin, 'public.admin_support_set_routing', [true, 0]), /between 1 and 50/)
    await rejects(rpc(owner1, 'public.support_routing_info'), /Support staff only/)
    await rpc(admin, 'public.admin_support_set_routing', [false, 5])
    await heartbeat(agentA)
    const d = (await create(owner2, biz2, 'general_feedback', 'Manual please', 'Hi')).id
    expect(await ticket(d)).toMatchObject({ assignee_user_id: null })
    const info = await rpc(agentA, 'public.support_routing_info')
    expect(info).toMatchObject({ auto_assign: false, chats_per_agent: 5, online: [expect.objectContaining({ name: 'Agent A' })] })
    expect(info.waiting).toBeGreaterThanOrEqual(1)
    await rpc(admin, 'public.admin_support_set_routing', [true, 5]) // switching it back on routes the queue straight away
    expect(await ticket(d)).toMatchObject({ assignee_user_id: agentA.id, auto_assigned: true })
    await heartbeat(agentA, false)
    expect((await one(`select count(*)::int n from support_events where action = 'routing_updated'`)).n).toBe(3)
  })

  it('the files bucket is private and limited to pictures and PDFs up to 10 MB', async () => {
    expect(await one(`select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'support-files'`)).toEqual({
      public: false, file_size_limit: 10485760, allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'] })
  })

  it('people upload only into a conversation they can write to that is not closed', async () => {
    chats.f = (await create(owner1, biz1, 'general_feedback', 'Screenshot', 'See the picture')).id
    await upload(owner1, `${chats.f}/${uuid()}.png`)
    await rejects(upload(owner2, `${chats.f}/${uuid()}.png`), /row-level security/)        // someone else's conversation
    await rejects(upload(owner1, `${chats.f}/../${uuid()}.png`), /row-level security/)      // bad shape
    await rejects(upload(owner1, `${chats.f}/${uuid()}.svg`, 'image/svg+xml'), /row-level security/) // not allowed
    await rejects(upload('anon', `${chats.f}/${uuid()}.png`), /row-level security|permission denied/)
    await upload(owner1, `${chats.a}/${uuid()}.png`) // resolved: a reply (with files) reopens it, so uploads are allowed
    await db.query(`update support_tickets set status = 'closed' where id = $1`, [chats.a])
    await rejects(upload(owner1, `${chats.a}/${uuid()}.png`), /row-level security/)
  })

  it('sending files: size and type come from storage; only the sender\'s own uploads in this conversation', async () => {
    const pic = `${chats.f}/${uuid()}.png`
    await upload(owner1, pic, 'image/png', 4321)
    const r = await sendFiles(owner1, chats.f, '', [{ path: pic, name: 'my\nreceipt.png', size: 1, type: 'application/pdf' }])
    const c = await conversation(owner1, chats.f)
    const last = c.messages[c.messages.length - 1]
    expect(last.id).toBe(r.message_id)
    expect(last.body).toBe('')
    expect(last.attachments).toEqual([{ id: expect.any(String), name: 'my receipt.png', type: 'image/png', size: 4321, path: pic }])

    await rejects(sendFiles(owner1, chats.f, 'again', [{ path: pic }]), /already been sent/)
    await rejects(sendFiles(owner1, chats.f, '', []), /Write a message/)
    await rejects(sendFiles(owner1, chats.f, 'x', [{ path: `${chats.b}/${uuid()}.png` }]), /not uploaded to this conversation/)
    await rejects(sendFiles(owner1, chats.f, 'x', [{ path: `${chats.f}/${uuid()}.png` }]), /not uploaded to this conversation/) // no such object
    const theirs = `${chats.f}/${uuid()}.png`
    await db.query(`insert into storage.objects (bucket_id, name, owner, owner_id, metadata) values ('support-files', $1, $2::uuid, $2::text, '{"size":10,"mimetype":"image/png"}')`, [theirs, owner2.id])
    await rejects(sendFiles(owner1, chats.f, 'x', [{ path: theirs }]), /not uploaded to this conversation/)
    const fake = `${chats.f}/${uuid()}.pdf`
    await upload(owner1, fake, 'image/png')
    await rejects(sendFiles(owner1, chats.f, 'x', [{ path: fake }]), /Only pictures/)
    const big = `${chats.f}/${uuid()}.jpg`
    await upload(owner1, big, 'image/jpeg', 10485761)
    await rejects(sendFiles(owner1, chats.f, 'x', [{ path: big }]), /10 MB or smaller/)
    const six = []
    for (let i = 0; i < 6; i++) { const p = `${chats.f}/${uuid()}.png`; await upload(owner1, p); six.push({ path: p }) }
    await rejects(sendFiles(owner1, chats.f, 'x', six), /up to 5 files/)
    // a failed send stores nothing
    expect((await one('select count(*)::int n from support_attachments where ticket_id = $1', [chats.f])).n).toBe(1)
  })

  it('a file opens only for people who can see its message; internal-note files stay with support', async () => {
    const note = `${chats.f}/${uuid()}.pdf`
    await upload(admin, note, 'application/pdf', 900)
    await rpc(admin, 'public.support_staff_reply', [chats.f, 'Internal: invoice', true, null, JSON.stringify([{ path: note, name: 'invoice.pdf' }])])
    const reply = `${chats.f}/${uuid()}.jpg`
    await upload(admin, reply, 'image/jpeg', 500)
    await rpc(admin, 'public.support_staff_reply', [chats.f, '', false, null, JSON.stringify([{ path: reply, name: 'how-to.jpg' }])])

    const visibleTo = (u) => as(u, ({ q }) => q(`select name from storage.objects where bucket_id = 'support-files' and name = any($1) order by name`, [[note, reply]]))
      .then((rows) => rows.map((x) => x.name))
    expect(await visibleTo(owner1)).toEqual([reply])
    expect((await visibleTo(admin)).sort()).toEqual([note, reply].sort())
    expect(await visibleTo(owner2)).toEqual([])
    expect((await as(owner1, ({ q }) => q('select file_name from support_attachments where ticket_id = $1 order by created_at', [chats.f]))).map((x) => x.file_name))
      .toEqual(['my receipt.png', 'how-to.jpg'])
    const cust = await conversation(owner1, chats.f)
    expect(JSON.stringify(cust)).not.toContain('invoice.pdf')
    await rejects(as(owner1, ({ q }) => q(`update storage.objects set name = name where name = $1`, [reply])).then((rows) => { if (!rows.length) throw new Error('row-level security: no update') }), /row-level security/)
  })

  it('visitors: upload slots from the server only, their own files only', async () => {
    const g = await service('public.support_guest_start', [hash('c'), 'ip-files', 'Bola Visitor', 'bola@x.test', 'general_feedback', 'Photo of the error'])
    for (const u of ['anon', owner1]) {
      await rejects(as(u, ({ q }) => q(`select support_guest_file_slot($1, 'png')`, [hash('c')])), /permission denied/)
      await rejects(as(u, ({ q }) => q(`select support_guest_reply($1, 'x', '[]'::jsonb)`, [hash('c')])), /permission denied/)
    }
    await rejects(service('public.support_guest_file_slot', [hash('d'), 'png']), /not found/)
    await rejects(service('public.support_guest_file_slot', [hash('c'), 'svg']), /Only pictures/)
    const slot = await service('public.support_guest_file_slot', [hash('c'), 'png'])
    expect(slot).toMatch(new RegExp(`^${g.id}/[0-9a-f-]{36}\\.png$`))
    // the browser PUTs to a signed upload URL made by the server: no owner on the object
    await db.query(`insert into storage.objects (bucket_id, name, owner, owner_id, metadata) values ('support-files', $1, null, null, '{"size":77,"mimetype":"image/png"}')`, [slot])
    const r = await service('public.support_guest_reply', [hash('c'), '', JSON.stringify([{ path: slot, name: 'error.png' }])])
    const c = await service('public.support_guest_conversation', [hash('c')])
    const files = c.messages[c.messages.length - 1].attachments
    expect(files).toEqual([expect.objectContaining({ name: 'error.png', size: 77, type: 'image/png' })])
    expect(r.message_id).toBe(c.messages[c.messages.length - 1].id)
    expect(await service('public.support_guest_file', [hash('c'), files[0].id])).toEqual({ path: slot, name: 'error.png', type: 'image/png' })
    // another conversation's file, or a signed-in person's upload, is not the visitor's
    const other = (await one('select id from support_attachments where ticket_id = $1 limit 1', [chats.f])).id
    await rejects(service('public.support_guest_file', [hash('c'), other]), /File not found/)
    const signedIn = `${g.id}/${uuid()}.png`
    await db.query(`insert into storage.objects (bucket_id, name, owner, owner_id, metadata) values ('support-files', $1, $2::uuid, $2::text, '{"size":5,"mimetype":"image/png"}')`, [signedIn, owner1.id])
    await rejects(service('public.support_guest_reply', [hash('c'), 'x', JSON.stringify([{ path: signedIn }])]), /not uploaded to this conversation/)
  })

  it('older two-argument replies still work', async () => {
    const r = await rpc(owner1, 'public.support_customer_reply', [chats.f, 'Plain text still works'])
    expect(r).toMatchObject({ status: expect.any(String), message_id: expect.any(String) })
    const g = await service('public.support_guest_reply', [hash('c'), 'Thanks'])
    expect(g.message_id).toEqual(expect.any(String))
  })
})
