// @vitest-environment node
// Affiliate terms, electronic signature and signed record (carehub_20270417) on PGlite, over the real programme migrations.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { createDb, user, rejects, migration } from './fixture.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const admin = user(1, 'admin@carehub.test')
const old = user(9, 'old@affiliates.test') // approved before there were terms
const ada = user(10, 'ada@affiliates.test')
const ben = user(11, 'ben@affiliates.test')
const PNG = 'data:image/png;base64,iVBORw0KGgo='
const FILE = 'carehub_20270417_affiliate_terms_and_agreements.sql'

let h, db, one, all, as
const st = {}
const rpc = (u, fn, args = []) => as(u, ({ one: o }) => o(`select public.${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) r`, args)).then((r) => r.r)
const apply = (u) => rpc(u, 'affiliate_apply', [JSON.stringify({ full_name: 'Ada Eze', promotional_channels: ['youtube'] })])
const dash = (u) => rpc(u, 'affiliate_my_dashboard')
const click = (code) => rpc('service', 'affiliate_track_click', [code, null, '/register', null, null, null])
const attribute = (email, code) => rpc('service', 'affiliate_attribute_registration', [email, null, code])
const sign = async (u, { print, name = 'Ada Eze', type = 'typed', signature = name } = {}) =>
  rpc(u, 'affiliate_sign_agreement', [print ?? (await dash(u)).agreement.offer.fingerprint, name, type, signature])
const setRate = (rate) => rpc(admin, 'admin_affiliate_update_settings', [JSON.stringify({ default_rate_percent: rate }), 'New rate'])
const pay = async (biz, ref) => {
  const r = await one('select * from renew_business_plan($1, 1, 10000, $2)', [biz, ref])
  return one('select * from affiliate_commissions where source_payment_id = $1', [r.payment_id])
}

beforeAll(async () => {
  h = await createDb()
  ;({ db, one, all, as } = h)
  for (const u of [admin, old, ada, ben]) await h.addUser(u)
  st.old = (await apply(old)).id
  st.oldCode = (await rpc(admin, 'admin_affiliate_review', [st.old, 'approve', null])).code
  await db.exec(migration(FILE))
  await db.exec(migration(FILE)) // safe to run twice
})

describe('onboarding', () => {
  it('an affiliate approved before the terms existed keeps a working link and is asked to sign', async () => {
    const d = await dash(old)
    expect(d.code).toBe(st.oldCode)
    expect(d.agreement).toMatchObject({ must_sign: true, may_refer: true, signed: [] })
    expect((await click(st.oldCode)).valid).toBe(true)
  })

  it('an applicant can read the terms with their rate written in, but signs only once approved', async () => {
    st.ada = (await apply(ada)).id
    const { offer } = (await dash(ada)).agreement
    expect(offer).toMatchObject({ version: 1, rate_percent: 30 })
    expect(offer.text).toContain('you will earn 30% commission on every eligible')
    expect(offer.text).not.toContain('{{')
    await rejects(sign(ada), /once your application is approved/)
  })

  it('approval alone does not activate the link: no code shown, no visit or registration counted', async () => {
    st.adaCode = (await rpc(admin, 'admin_affiliate_review', [st.ada, 'approve', null])).code
    const d = await dash(ada)
    expect(d.code).toBeNull()
    expect(d.agreement).toMatchObject({ must_sign: true, may_refer: false })
    expect((await click(st.adaCode)).valid).toBe(false)
    await h.addBusiness({ name: 'Early', email: 'early@shop.test' })
    expect((await attribute('early@shop.test', st.adaCode)).attributed).toBe(false)
  })

  it('refuses a missing name, a signature that is not the name, and anything but a PNG drawing', async () => {
    await rejects(sign(ada, { name: ' ' }), /full name/)
    await rejects(sign(ada, { signature: 'Someone Else' }), /exactly as your full name/)
    await rejects(sign(ada, { type: 'drawn', signature: 'data:image/svg+xml;base64,AAAA' }), /Draw your signature/)
    await rejects(sign(ada, { type: 'none' }), /Add your signature/)
    expect((await one('select count(*)::int n from affiliate_agreements')).n).toBe(0)
  })

  it('signing stores the exact agreement and activates the link', async () => {
    const { offer } = (await dash(ada)).agreement
    const g = await sign(ada, { signature: 'ada  eze' })
    expect(g).toMatchObject({ affiliate_id: st.ada, terms_version: 1, commission_rate_percent: 30, terms_text: offer.text, signer_name: 'Ada Eze',
      signer_email: ada.email, signature_type: 'typed', fingerprint: offer.fingerprint, programme: { payout_schedule: 'monthly', min_payout_amount: 5000 } })
    expect(Date.now() - new Date(g.accepted_at)).toBeLessThan(60000)
    st.agreement = g.id
    const d = await dash(ada)
    expect(d.code).toBe(st.adaCode)
    expect(d.agreement).toMatchObject({ must_sign: false, may_refer: true })
    expect((await click(st.adaCode)).valid).toBe(true)
    await rejects(sign(ada), /already signed/)
    st.biz = await h.addBusiness({ name: 'Shop', email: 'shop@shop.test' })
    expect((await attribute('shop@shop.test', st.adaCode)).attributed).toBe(true)
  })
})

describe('a commission rate change', () => {
  it('shows at once, applies to later payments only, and leaves the signed record as it was', async () => {
    expect(Number((await pay(st.biz, 'r1')).amount)).toBe(3000)
    st.stale = (await dash(old)).agreement.offer.fingerprint
    await setRate(25)
    const d = await dash(ada)
    expect(d.rate_percent).toBe(25)
    expect(d.agreement.offer.text).toContain('earn 25% commission')
    expect(d.agreement.must_sign).toBe(false)
    expect(d.agreement.signed[0].rate_percent).toBe(30)
    expect(Number((await pay(st.biz, 'r2')).amount)).toBe(2500)
    expect(await all('select amount::float a from affiliate_commissions order by created_at')).toEqual([{ a: 3000 }, { a: 2500 }])
  })

  it('cannot be signed at a rate that is no longer the one shown', async () => {
    await rejects(sign(old, { print: st.stale }), /changed while you were reading/)
    expect((await sign(old, { type: 'drawn', signature: PNG })).commission_rate_percent).toBe(25)
  })

  it('an individual rate is the one written into that affiliate\'s agreement', async () => {
    await rpc(admin, 'admin_affiliate_set_rate', [st.ada, 37.5, 'Top performer'])
    expect((await dash(ada)).agreement.offer.text).toContain('earn 37.5% commission')
    expect((await dash(old)).agreement.offer.text).toContain('earn 25% commission')
    expect((await sign(ada)).commission_rate_percent).toBe(37.5)
  })

  it('an affiliate cannot change their rate', async () => {
    await rejects(rpc(ada, 'admin_affiliate_set_rate', [st.ada, 90, 'mine']), /Only a platform administrator/)
    await rejects(rpc(ada, 'admin_affiliate_update_settings', ['{"default_rate_percent":90}', 'mine']), /Only a platform administrator/)
  })
})

describe('publishing revised terms', () => {
  const publish = (over = {}) => {
    const v = { based: 1, title: 'CareHub Affiliate Terms', body: st.body + '\n\n8. New\n\nSomething new.', must: true, summary: 'Added section 8', ...over }
    return rpc(over.by ?? admin, 'admin_affiliate_publish_terms', [v.based, v.title, v.body, v.must, v.summary])
  }

  it('is for administrators, keeps the rate placeholder and needs a summary', async () => {
    const t = await rpc(admin, 'admin_affiliate_terms')
    st.body = t.versions[0].body
    expect(t).toMatchObject({ active_affiliates: 2, awaiting_signature: 0 })
    expect(t.versions[0].signatures).toBe(2)
    await rejects(rpc(ada, 'admin_affiliate_terms'), /Only a platform administrator/)
    await rejects(publish({ by: ada }), /Only a platform administrator/)
    await rejects(publish({ body: st.body.replace('{{commission_rate}}', '30%') }), /Keep \{\{commission_rate\}\}/)
    await rejects(publish({ body: st.body + ' {{name}}' }), /Only \{\{commission_rate\}\}/)
    await rejects(publish({ summary: '' }), /Summarise/)
    await rejects(publish({ title: t.versions[0].title, body: st.body }), /unchanged/)
  })

  it('a revision that requires acceptance asks everyone to sign again without stopping their link', async () => {
    expect(await publish()).toBe(2)
    await rejects(publish(), /published while you were editing/)
    const d = await dash(ada)
    expect(d.agreement).toMatchObject({ must_sign: true, may_refer: true, offer: { version: 2, change_summary: 'Added section 8' } })
    expect(d.code).toBe(st.adaCode)
    expect((await click(st.adaCode)).valid).toBe(true)
    expect((await rpc(admin, 'admin_affiliate_terms')).awaiting_signature).toBe(2)
    await sign(ada)
    expect((await dash(ada)).agreement.must_sign).toBe(false)
    expect(await one(`select count(*)::int n from admin_audit_log where action = 'affiliate.terms_published'`)).toEqual({ n: 1 })
  })

  it('a revision that does not require acceptance is shown but asks for nothing', async () => {
    await publish({ based: 2, must: false, body: st.body + '\n\n8. New\n\nReworded.', summary: 'Wording' })
    expect((await dash(ada)).agreement).toMatchObject({ must_sign: false, offer: { version: 3 } })
    expect((await dash(old)).agreement.must_sign).toBe(true) // still owes version 2
  })
})

describe('the record', () => {
  it('is readable by its signer and administrators only', async () => {
    expect((await rpc(ada, 'affiliate_agreement_document', [st.agreement])).terms_text).toContain('30% commission')
    expect((await rpc(admin, 'affiliate_agreement_document', [st.agreement])).signer_name).toBe('Ada Eze')
    await rejects(rpc(ben, 'affiliate_agreement_document', [st.agreement]), /not found/)
    await rejects(rpc(ada, 'admin_affiliate_agreements', [st.ada]), /Only a platform administrator/)
    expect((await rpc(admin, 'admin_affiliate_agreements', [st.ada])).signed).toHaveLength(3)
    const mine = await as(ada, ({ q }) => q('select distinct affiliate_id from affiliate_agreements'))
    expect(mine).toEqual([{ affiliate_id: st.ada }])
    expect(await as(ada, ({ q }) => q('select * from affiliate_terms_versions'))).toEqual([])
    await rejects(as('anon', ({ q }) => q(`select affiliate_sign_agreement('x','x','x','x')`)), /permission denied/)
  })

  it('can never be changed or removed, even by the database owner', async () => {
    await rejects(as(ada, ({ q }) => q('update affiliate_agreements set commission_rate_percent = 90')), /permission denied/)
    await rejects(as('service', ({ q }) => q('delete from affiliate_agreements')), /permission denied/)
    await rejects(db.query('update affiliate_agreements set commission_rate_percent = 90'), /append-only/)
    await rejects(db.query('delete from affiliate_terms_versions'), /append-only/)
    await rejects(db.query('truncate affiliate_agreements'), /no truncate/)
  })
})
