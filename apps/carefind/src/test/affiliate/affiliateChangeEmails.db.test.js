// @vitest-environment node
// E-mails to affiliates on commission rate and terms changes (carehub_20270418) on PGlite, over the real programme migrations.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { createDb, user, rejects, migration } from './fixture.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const admin = user(1, 'admin@carehub.test')
const ada = user(10, 'ada@affiliates.test') // default rate, signed
const ben = user(11, 'ben@affiliates.test') // individual rate, never signed
const cy = user(12, 'cy@affiliates.test') // suspended
const dee = user(13, 'dee@affiliates.test') // pending
const FILE = 'carehub_20270418_affiliate_change_emails.sql'

let h, db, one, all, as
const id = {}
const rpc = (u, fn, args = []) => as(u, ({ one: o }) => o(`select public.${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) r`, args)).then((r) => r.r)
const setDefault = (rate) => rpc(admin, 'admin_affiliate_update_settings', [JSON.stringify({ default_rate_percent: rate }), 'INTERNAL REASON'])
const setRate = (a, rate) => rpc(admin, 'admin_affiliate_set_rate', [a, rate, 'INTERNAL REASON'])
const mails = () => all('select event_key, to_email, payload from email_outbox order by to_email')
const publish = async (must, summary) => {
  const { versions: [t] } = await rpc(admin, 'admin_affiliate_terms')
  return rpc(admin, 'admin_affiliate_publish_terms', [t.version, t.title, `${t.body}\n\nMore for version ${t.version + 1}.`, must, summary])
}

beforeAll(async () => {
  h = await createDb({ agreements: true })
  ;({ db, one, all, as } = h)
  for (const u of [admin, ada, ben, cy, dee]) {
    await h.addUser(u)
    if (u === admin) continue
    const name = u.email.split('@')[0]
    id[name] = (await rpc(u, 'affiliate_apply', [JSON.stringify({ full_name: `${name} Test`, promotional_channels: ['youtube'] })])).id
    if (u !== dee) await rpc(admin, 'admin_affiliate_review', [id[name], 'approve', null])
  }
  await rpc(admin, 'admin_affiliate_set_status', [id.cy, 'suspended', 'Paused for review'])
  await setRate(id.ben, 40)
  const { offer } = (await rpc(ada, 'affiliate_my_dashboard')).agreement
  await rpc(ada, 'affiliate_sign_agreement', [offer.fingerprint, 'Ada Test', 'typed', 'Ada Test'])
  await db.exec(migration(FILE))
  await db.exec(migration(FILE)) // safe to run twice
})
beforeEach(() => db.query('delete from email_outbox'))

describe('commission rate changes', () => {
  it('a new default is e-mailed only to active affiliates on the default, without the internal reason', async () => {
    await setDefault(25)
    const sent = await mails()
    expect(sent).toEqual([{ event_key: 'affiliate_rate_changed', to_email: ada.email,
      payload: { name: 'ada Test', previous_rate: '30%', new_rate: '25%', effective_date: expect.stringMatching(/^\d{1,2} [A-Z][a-z]+ \d{4}$/) } }])
    expect(JSON.stringify(sent)).not.toContain('INTERNAL REASON')
  })

  it('an individual rate is e-mailed to that affiliate, including going back to the default', async () => {
    await setRate(id.ben, 37.5)
    expect(await mails()).toMatchObject([{ to_email: ben.email, payload: { previous_rate: '40%', new_rate: '37.5%' } }])
    await db.query('delete from email_outbox')
    await setRate(id.ben, null)
    expect(await mails()).toMatchObject([{ to_email: ben.email, payload: { previous_rate: '37.5%', new_rate: '25%' } }])
  })

  it('nothing is sent when the affiliate earns the same rate, or another setting changes', async () => {
    await setRate(id.ben, 25) // an individual rate equal to the default
    await rpc(admin, 'admin_affiliate_update_settings', [JSON.stringify({ min_payout_amount: 6000 }), 'Other setting'])
    expect(await mails()).toEqual([])
  })

  it('a suspended or pending affiliate is not e-mailed', async () => {
    await setRate(id.cy, 10)
    expect(await mails()).toEqual([])
  })
})

describe('terms changes', () => {
  it('every active affiliate gets the summary on one line, and only those who must are asked to sign', async () => {
    await publish(false, 'Clearer wording.\nNew dates.')
    expect(await mails()).toEqual([
      { event_key: 'affiliate_terms_updated', to_email: ada.email, payload: { name: 'ada Test', version: '2', summary: 'Clearer wording. New dates.', action: 'read' } },
      { event_key: 'affiliate_terms_updated', to_email: ben.email, payload: { name: 'ben Test', version: '2', summary: 'Clearer wording. New dates.', action: 'sign' } },
    ])
    await db.query('delete from email_outbox')
    await publish(true, 'Added a section')
    expect((await mails()).map((m) => m.payload.action)).toEqual(['sign', 'sign'])
  })
})

describe('safety', () => {
  it('a failing outbox never blocks the change and is recorded for each affiliate', async () => {
    await db.query(`select set_config('app.fail_email', 'on', false)`)
    try {
      await setDefault(20)
      await publish(true, 'Another change')
    } finally {
      await db.query(`select set_config('app.fail_email', 'off', false)`)
    }
    expect((await rpc(ada, 'affiliate_my_dashboard')).rate_percent).toBe(20)
    expect(await mails()).toEqual([])
    const failed = await all(`select target_id, metadata from affiliate_events where action = 'notification_failed' order by target_id`)
    expect(failed.map((f) => f.target_id)).toEqual(['affiliate_rate_changed', 'affiliate_terms_updated', 'affiliate_terms_updated'])
    expect(failed[0].metadata.error).toMatch(/unavailable/)
  })

  it('no API role can queue these e-mails directly', async () => {
    const a = await one('select * from affiliates where id = $1', [id.ada])
    for (const role of [ada, admin, 'service']) {
      await rejects(as(role, ({ q }) => q(`select _affiliate_queue_email(x, 'affiliate_rate_changed', $1, '{}') from affiliates x`, [a.id])), /permission denied/)
    }
  })
})
