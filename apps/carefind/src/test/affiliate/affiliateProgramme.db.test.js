// @vitest-environment node
// Affiliate programme (carehub_20270325) and manual payments / reversals (carehub_20270326) on PGlite, with the
// production renew_business_plan from carehub_20261218 as the base.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { createDb, user, rejects } from './fixture.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const admin = user(1, 'admin@carehub.test')
const admin2 = user(2, 'admin2@carehub.test')
const ada = user(10, 'ada@affiliates.test')        // the main affiliate
const ben = user(11, 'ben@affiliates.test')        // a second affiliate
const cy = user(12, 'cy@affiliates.test', { unconfirmed: true })
const dee = user(13, 'dee@affiliates.test')        // will be rejected, then reapply
const eve = user(14, 'eve@affiliates.test')        // suspended later
const owner1 = user(20, 'owner1@shop.test')
const owner2 = user(21, 'owner2@shop.test')

let h, db, one, all, as
const ip = (n) => 'ip-' + n
const application = (name, extra = {}) => ({
  full_name: name, phone: '+234 801 000 0000', country: 'Nigeria', promotional_channels: ['youtube', 'whatsapp'],
  profile_urls: ['https://youtube.com/@x'], audience_description: 'Pharmacists in Lagos', ...extra,
})
const rpc = (u, fn, args = []) => as(u, ({ one: o }) => o(`select ${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) r`, args)).then((r) => r.r)

async function apply(u, extra) { return rpc(u, 'public.affiliate_apply', [JSON.stringify(application(u.email.split('@')[0], extra))]) }
async function approve(affiliateId) { return rpc(admin, 'public.admin_affiliate_review', [affiliateId, 'approve', null]) }
async function track(code, token = null, ipHash = ip(1)) {
  return rpc('service', 'public.affiliate_track_click', [code, token, '/register', 'youtube.com', ipHash, 'ua-1'])
}
async function attribute(email, token = null, typed = null) {
  return rpc('service', 'public.affiliate_attribute_registration', [email, token, typed])
}
async function paystack(businessId, naira, ref, months = 1) {
  await db.query(`insert into payment_intents (reference, provider_transaction_id, purpose, business_id, expected_amount, status, metadata)
                  values ($1, $2, 'plan_renewal', $3, $4, 'verified', $5)`,
  [ref, 'tx-' + ref, businessId, naira * 100, JSON.stringify({ plan: 'basic', months })])
  return one(`select * from renew_business_plan($1, $2, $3, $4)`, [businessId, months, naira, ref])
}
const commissionFor = (paymentId) => one(`select * from affiliate_commissions where source_payment_id = $1 and entry_type = 'commission'`, [paymentId])

const st = {}

beforeAll(async () => {
  h = await createDb()
  ;({ db, one, all, as } = h)
  for (const u of [admin, admin2, ada, ben, cy, dee, eve, owner1, owner2]) await h.addUser(u)
})

describe('application and approval', () => {
  it('an unconfirmed email cannot apply; an anonymous caller cannot apply', async () => {
    await rejects(apply(cy), /Confirm your email/)
    await rejects(as('anon', ({ q }) => q(`select affiliate_apply('{}'::jsonb)`)), /permission denied/)
  })

  it('a platform administrator cannot join the programme', async () => {
    await rejects(apply(admin), /administrators cannot join/)
  })

  it('applying creates a pending affiliate with no code', async () => {
    const r = await apply(ada)
    expect(r.status).toBe('pending')
    st.ada = r.id
    const d = await rpc(ada, 'public.affiliate_my_dashboard')
    expect(d.affiliate.status).toBe('pending')
    expect(d.code).toBeNull()
    expect(d.rate_percent).toBe(30)
    await rejects(apply(ada), /already applied/)
  })

  it('validates the application (channels are an allow-list)', async () => {
    await rejects(apply(ben, { promotional_channels: ['spam-network'] }), /./)
  })

  it('only a platform administrator approves; approval issues a hard-to-guess AF code', async () => {
    await rejects(rpc(ben, 'public.admin_affiliate_review', [st.ada, 'approve', null]), /Only a platform administrator/)
    const r = await approve(st.ada)
    expect(r.status).toBe('active')
    expect(r.code).toMatch(/^AF[A-HJ-NP-Z2-9]{8}$/)
    st.adaCode = r.code
    expect((await rpc(ada, 'public.affiliate_my_dashboard')).code).toBe(r.code)
    const audit = await one(`select * from admin_audit_log where action = 'affiliate.approve'`)
    expect(audit.actor_admin_id).toBe(admin.id)
  })

  it('codes are unique across affiliates', async () => {
    st.ben = (await apply(ben)).id
    st.benCode = (await approve(st.ben)).code
    st.eve = (await apply(eve)).id
    st.eveCode = (await approve(st.eve)).code
    expect(new Set([st.adaCode, st.benCode, st.eveCode]).size).toBe(3)
  })

  it('a rejected applicant can reapply; the rejection is recorded', async () => {
    st.dee = (await apply(dee)).id
    await rejects(rpc(admin, 'public.admin_affiliate_review', [st.dee, 'reject', null]), /./)
    await rpc(admin, 'public.admin_affiliate_review', [st.dee, 'reject', 'Audience does not fit'])
    expect((await rpc(dee, 'public.affiliate_my_dashboard')).affiliate.status).toBe('rejected')
    expect((await apply(dee)).status).toBe('pending')
  })
})

describe('row-level security', () => {
  it('an affiliate sees only their own record, codes and ledger; never clicks or settings', async () => {
    await as(ada, async ({ q }) => {
      expect((await q('select id from affiliates')).map((r) => r.id)).toEqual([st.ada])
      expect((await q('select code from affiliate_referral_codes')).map((r) => r.code)).toEqual([st.adaCode])
      expect(await q('select * from affiliate_clicks')).toEqual([])
      expect(await q('select * from affiliate_referrals')).toEqual([])
    })
  })

  it('clients cannot write any affiliate table directly', async () => {
    await rejects(as(ada, ({ q }) => q(`update affiliates set commission_rate_override = 90`)), /permission denied/)
    await rejects(as(ada, ({ q }) => q(`insert into affiliate_commissions (affiliate_id) values ($1)`, [st.ada])), /permission denied/)
    await rejects(as(admin, ({ q }) => q(`update affiliate_programme_settings set default_rate_percent = 99`)), /permission denied/)
  })

  it('attribution functions are service-role only', async () => {
    await rejects(as(ada, ({ q }) => q(`select affiliate_track_click('X', null, null, null, null, null)`)), /permission denied/)
    await rejects(as(ada, ({ q }) => q(`select affiliate_attribute_registration('x', null, 'AFXXXX')`)), /permission denied/)
    await rejects(as(ada, ({ q }) => q(`select _record_affiliate_commission(gen_random_uuid())`)), /permission denied/)
  })

  it('the admin list is admin-only', async () => {
    await rejects(rpc(ada, 'public.admin_affiliate_list'), /Only a platform administrator/)
    const list = await rpc(admin, 'public.admin_affiliate_list')
    expect(list.length).toBeGreaterThanOrEqual(4)
  })
})

describe('click tracking and attribution', () => {
  it('an invalid or unknown code records nothing', async () => {
    expect((await track('NOT A CODE')).valid).toBe(false)
    expect((await track('AFZZZZZZZZ')).valid).toBe(false)
    expect((await one('select count(*)::int n from affiliate_clicks')).n).toBe(0)
  })

  it('a valid click issues a token; only its hash is stored', async () => {
    const r = await track(st.adaCode.toLowerCase())
    expect(r.valid).toBe(true)
    expect(r.token).toMatch(/^[0-9a-f]{64}$/)
    expect(r.max_age_seconds).toBe(30 * 86400)
    const c = await one('select * from affiliate_clicks')
    expect(c.token_hash).not.toBe(r.token)
    expect(c.token_hash).toHaveLength(64)
    st.adaToken = r.token
  })

  it('first click wins: a later click on another affiliate keeps the existing token', async () => {
    const r = await track(st.benCode, st.adaToken)
    expect(r).toMatchObject({ valid: true, kept_existing: true, token: null })
  })

  it('registration through the link attributes the business to the affiliate', async () => {
    st.biz1 = await h.addBusiness({ name: 'Shop One', email: owner1.email })
    const r = await attribute(owner1.email, st.adaToken, null)
    expect(r).toMatchObject({ attributed: true, source: 'link', flagged: false })
    const ref = await one('select * from affiliate_referrals where business_id = $1', [st.biz1])
    expect(ref.affiliate_id).toBe(st.ada)
    expect(new Date(ref.eligible_until) - Date.now()).toBeGreaterThan(360 * 86400000)
  })

  it('an attribution is never overwritten and a token is single-use', async () => {
    expect((await attribute(owner1.email, null, st.benCode)).reason).toBe('already_attributed')
    st.biz2 = await h.addBusiness({ name: 'Shop Two', email: owner2.email, phone: '0801 999 0000' })
    expect((await attribute(owner2.email, st.adaToken, null)).reason).toBe('token_used')
  })

  it('the attribution row is immutable', async () => {
    await rejects(db.query('update affiliate_referrals set affiliate_id = $1 where business_id = $2', [st.ben, st.biz1]), /immutable/)
    await rejects(db.query('delete from affiliate_referrals where business_id = $1', [st.biz1]), /never deleted/)
  })

  it('a typed code attributes when there is no link visit', async () => {
    const r = await attribute(owner2.email, null, st.benCode.toLowerCase())
    expect(r).toMatchObject({ attributed: true, source: 'code_entry' })
  })

  it('a registration days after the click, still inside the window, attributes to the link', async () => {
    const t = (await track(st.adaCode, null, ip('delay'))).token
    // The visitor clicked 20 days ago; the 30-day window has 10 days left.
    await db.query(`update affiliate_clicks set created_at = now() - interval '20 days', expires_at = now() + interval '10 days'
                     where token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')`, [t])
    const id = await h.addBusiness({ name: 'Patient Shop', email: 'patient@shop.test' })
    expect(await attribute('patient@shop.test', t, null)).toMatchObject({ attributed: true, source: 'link' })
    expect((await one('select affiliate_id from affiliate_referrals where business_id = $1', [id])).affiliate_id).toBe(st.ada)
  })

  it('an expired click does not attribute', async () => {
    const t = (await track(st.adaCode, null, ip(2))).token
    await db.query(`update affiliate_clicks set expires_at = now() - interval '1 minute' where token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')`, [t])
    const id = await h.addBusiness({ name: 'Late Shop', email: 'late@shop.test' })
    expect((await attribute('late@shop.test', t, null)).reason).toBe('expired')
    expect(await one('select * from affiliate_referrals where business_id = $1', [id])).toBeUndefined()
  })

  it('self-referral is refused (same email as the affiliate)', async () => {
    const t = (await track(st.adaCode, null, ip(3))).token
    await h.addBusiness({ name: 'Ada Own Shop', email: ada.email })
    expect((await attribute(ada.email, t, null)).reason).toBe('self_referral')
    const ev = await one(`select * from affiliate_events where action = 'attribution.self_referral_blocked'`)
    expect(ev.affiliate_id).toBe(st.ada)
  })

  it('a business referred by a legacy agent is never an affiliate referral', async () => {
    const ag = (await one(`insert into agents (name, contact_email, referral_code) values ('Agent', 'agent@x.test', 'AGT001') returning id`)).id
    st.agent = ag
    st.agentBiz = await h.addBusiness({ name: 'Agent Shop', email: 'agentshop@shop.test', agent: ag })
    expect((await attribute('agentshop@shop.test', null, st.adaCode)).reason).toBe('legacy_agent')
    await rejects(db.query(`insert into affiliate_referrals (affiliate_id, business_id, source) values ($1, $2, 'code_entry')`, [st.ada, st.agentBiz]),
      /referral agent/)
  })

  it('a suspended affiliate cannot gain new referrals', async () => {
    await rpc(admin, 'public.admin_affiliate_set_status', [st.eve, 'suspended', 'Investigating traffic'])
    expect((await track(st.eveCode)).valid).toBe(false)
    await h.addBusiness({ name: 'Eve Shop', email: 'eveshop@shop.test' })
    expect((await attribute('eveshop@shop.test', null, st.eveCode)).reason).toBe('invalid_code')
    await rpc(admin, 'public.admin_affiliate_set_status', [st.eve, 'active', 'Cleared'])
  })

  it('a phone that matches the affiliate flags the attribution for review', async () => {
    const t = (await track(st.adaCode, null, ip(4))).token
    st.flaggedBiz = await h.addBusiness({ name: 'Phone Match', email: 'phone@shop.test', phone: '+2348010000000' })
    const r = await attribute('phone@shop.test', t, null)
    expect(r).toMatchObject({ attributed: true, flagged: true })
    expect((await one('select fraud_flags from affiliate_referrals where business_id = $1', [st.flaggedBiz])).fraud_flags).toContain('phone_matches_affiliate')
  })

  it('a burst of clicks from one visitor marks them suspicious', async () => {
    await db.query(`update affiliate_programme_settings set suspicious_clicks_per_hour = 3`)
    for (let i = 0; i < 4; i++) await track(st.benCode, null, ip('burst'))
    const rows = await all(`select suspicious from affiliate_clicks where ip_hash = 'ip-burst' order by created_at`)
    expect(rows.at(-1).suspicious).toBe(true)
    await db.query(`update affiliate_programme_settings set suspicious_clicks_per_hour = 30`)
  })

  it('last-click model: a later click from a different affiliate replaces the token', async () => {
    await rpc(admin, 'public.admin_affiliate_update_settings', [JSON.stringify({ attribution_model: 'last_click' }), 'Testing last click'])
    const first = (await track(st.adaCode, null, ip(5))).token
    const second = await track(st.benCode, first, ip(5))
    expect(second.kept_existing).toBe(false)
    expect(second.token).toMatch(/^[0-9a-f]{64}$/)
    await rpc(admin, 'public.admin_affiliate_update_settings', [JSON.stringify({ attribution_model: 'first_click' }), 'Back to first click'])
  })
})

describe('commissions from settled payments', () => {
  it('an online payment creates one pending commission at the default 30%', async () => {
    const r = await paystack(st.biz1, 5000, 'ch_plan_a1')
    const c = await commissionFor(r.payment_id)
    expect(c).toMatchObject({ affiliate_id: st.ada, status: 'pending', payment_method: 'paystack', entry_type: 'commission' })
    expect(Number(c.rate_percent)).toBe(30)
    expect(Number(c.base_amount)).toBe(5000)
    expect(Number(c.amount)).toBe(1500)
    st.pay1 = r.payment_id
  })

  it('a duplicate settlement (webhook + redirect) creates no second payment or commission', async () => {
    const again = await one(`select * from renew_business_plan($1, 1, 5000, 'ch_plan_a1')`, [st.biz1])
    expect(again.already_processed).toBe(true)
    expect((await one(`select count(*)::int n from affiliate_commissions where business_id = $1`, [st.biz1])).n).toBe(1)
    await db.query('select _record_affiliate_commission($1)', [st.pay1])
    expect((await one(`select count(*)::int n from affiliate_commissions where business_id = $1`, [st.biz1])).n).toBe(1)
  })

  it('a per-affiliate override applies to later payments only; the snapshot is preserved', async () => {
    await rejects(rpc(admin, 'public.admin_affiliate_set_rate', [st.ada, 150, 'too high']), /./)
    await rpc(admin, 'public.admin_affiliate_set_rate', [st.ada, 40, 'Top performer'])
    const r = await paystack(st.biz1, 10000, 'ch_plan_a2')
    expect(Number((await commissionFor(r.payment_id)).amount)).toBe(4000)
    expect(Number((await commissionFor(st.pay1)).rate_percent)).toBe(30)
    const hist = await all('select * from affiliate_rate_history where affiliate_id = $1', [st.ada])
    expect(hist.length).toBe(1)
    expect(Number(hist[0].new_rate_percent ?? hist[0].new_rate)).toBe(40)
    await rejects(db.query('update affiliate_rate_history set reason = $1', ['x']), /append-only/)
    await rpc(admin, 'public.admin_affiliate_set_rate', [st.ada, null, 'Back to the default'])
    st.pay2 = r.payment_id
  })

  it('a commission amount cannot be edited', async () => {
    await rejects(db.query('update affiliate_commissions set amount = 99999 where source_payment_id = $1', [st.pay1]), /immutable/)
    await rejects(db.query('delete from affiliate_commissions where source_payment_id = $1', [st.pay1]), /never deleted/)
  })

  it('a flagged attribution earns a pending commission that cannot be approved until cleared', async () => {
    const r = await paystack(st.flaggedBiz, 5000, 'ch_plan_flag')
    const c = await commissionFor(r.payment_id)
    expect(c.status_reason).toBe('attribution_flagged')
    await rejects(rpc(admin, 'public.admin_affiliate_set_commission_status', [[c.id], 'approved', null]), /flagged/)
    await rpc(admin, 'public.admin_affiliate_review_referral', [c.referral_id, 'rejected', 'Owner is the affiliate'])
    expect((await one('select status from affiliate_commissions where id = $1', [c.id])).status).toBe('rejected')
    const r2 = await paystack(st.flaggedBiz, 5000, 'ch_plan_flag2')
    expect(await commissionFor(r2.payment_id)).toBeUndefined()
  })

  it('a payment of a legacy-agent business creates only the agent commission', async () => {
    const r = await paystack(st.agentBiz, 5000, 'ch_plan_agent')
    expect(await commissionFor(r.payment_id)).toBeUndefined()
    expect(Number((await one('select amount from commissions where payment_id = $1', [r.payment_id])).amount)).toBe(2000)
  })

  it('an ineligible payment method earns nothing', async () => {
    await rpc(admin, 'public.admin_affiliate_update_settings', [JSON.stringify({ eligible_payment_methods: ['paystack'] }), 'Online only'])
    const r = await one(`select * from renew_business_plan($1, 1, 5000, 'direct-manual-1')`, [st.biz2])
    expect(await commissionFor(r.payment_id)).toBeUndefined()
    expect((await one(`select metadata from affiliate_events where action = 'commission.skipped' order by id desc limit 1`)).metadata.reason).toBe('method_not_eligible')
    await rpc(admin, 'public.admin_affiliate_update_settings', [JSON.stringify({ eligible_payment_methods: ['paystack', 'wallet', 'manual'] }), 'All methods'])
  })

  it('a payment after the commission window earns nothing', async () => {
    const id = await h.addBusiness({ name: 'Old Referral', email: 'old@shop.test' })
    await attribute('old@shop.test', null, st.benCode)
    await db.query(`alter table affiliate_referrals disable trigger affiliate_referrals_guard`)
    await db.query(`update affiliate_referrals set eligible_until = now() - interval '1 day' where business_id = $1`, [id])
    await db.query(`alter table affiliate_referrals enable trigger affiliate_referrals_guard`)
    const r = await paystack(id, 5000, 'ch_plan_old_ref')
    expect(await commissionFor(r.payment_id)).toBeUndefined()
  })

  it('a suspended affiliate keeps earning on existing referrals, held as pending with a reason', async () => {
    const id = await h.addBusiness({ name: 'Eve Ref', email: 'everef@shop.test' })
    await attribute('everef@shop.test', null, st.eveCode)
    await rpc(admin, 'public.admin_affiliate_set_status', [st.eve, 'suspended', 'Review'])
    const r = await paystack(id, 5000, 'ch_plan_eve')
    expect((await commissionFor(r.payment_id)).status_reason).toBe('affiliate_suspended')
    await rpc(admin, 'public.admin_affiliate_set_status', [st.eve, 'deactivated', 'Left the programme'])
    const r2 = await paystack(id, 5000, 'ch_plan_eve2')
    expect(await commissionFor(r2.payment_id)).toBeUndefined()
  })

  it('reconciliation finds no gaps', async () => {
    const issues = await as(admin, ({ q }) => q('select * from reconcile_affiliate_commissions()'))
    expect(issues).toEqual([])
    await rejects(as(ada, ({ q }) => q('select * from reconcile_affiliate_commissions()')), /Not authorized/)
  })
})

describe('code regeneration', () => {
  it('retires the old code, keeps history and the existing referrals', async () => {
    const r = await rpc(admin, 'public.admin_affiliate_regenerate_code', [st.ada, 'Code leaked'])
    const fresh = typeof r === 'string' ? r : r.code
    expect(fresh).not.toBe(st.adaCode)
    const codes = await all('select code, is_active from affiliate_referral_codes where affiliate_id = $1 order by created_at', [st.ada])
    expect(codes).toEqual([{ code: st.adaCode, is_active: false }, { code: fresh, is_active: true }])
    expect((await track(st.adaCode)).valid).toBe(false)
    expect((await one('select affiliate_id from affiliate_referrals where business_id = $1', [st.biz1])).affiliate_id).toBe(st.ada)
  })
})

describe('manual bank-transfer payments', () => {
  const confirm = (args) => as('service', ({ one: o }) => o(`select confirm_manual_plan_payment($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) r`, [
    args.actor ?? admin.id, args.email ?? admin.email, args.business, args.submission ?? null, args.months ?? 1, args.amount,
    args.expected === undefined ? 5000 : args.expected, args.ref, args.paidOn ?? new Date().toISOString().slice(0, 10),
    args.reason ?? null, args.note ?? null, args.key]).then((r) => r.r))
  const key = (n) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`

  it('only the business owner reports a transfer; a notice activates nothing', async () => {
    const before = (await one('select plan_expires_at e from businesses where id = $1', [st.biz2])).e
    await rejects(rpc(owner1, 'public.submit_manual_payment_notice', [st.biz2, 1, 5000, 'TRF-001', new Date().toISOString().slice(0, 10), 'Two', null]),
      /Only the business Owner/)
    st.notice = await rpc(owner2, 'public.submit_manual_payment_notice', [st.biz2, 1, 5000, 'TRF-001', new Date().toISOString().slice(0, 10), 'Two', null])
    expect((await one('select plan_expires_at e from businesses where id = $1', [st.biz2])).e).toEqual(before)
    await rejects(rpc(owner2, 'public.submit_manual_payment_notice', [st.biz2, 1, 5000, 'trf-001', new Date().toISOString().slice(0, 10), null, null]),
      /already been reported/)
  })

  it('confirmation is service-role only and re-checks the actor is a platform admin', async () => {
    await rejects(as(admin, ({ q }) => q(`select confirm_manual_plan_payment(null,null,null,null,1,1,1,'x',current_date,null,null,null)`)), /permission denied/)
    await rejects(confirm({ actor: owner2.id, email: owner2.email, business: st.biz2, amount: 5000, ref: 'TRF-001', key: key(1) }), /Only a platform administrator/)
  })

  it('an amount different from the list price needs a reason', async () => {
    await rejects(confirm({ business: st.biz2, amount: 4000, ref: 'TRF-001', key: key(2) }), /explain why/)
  })

  it('confirming renews the plan through renew_business_plan and earns the same commission as an online payment', async () => {
    const before = (await one('select plan_expires_at e from businesses where id = $1', [st.biz2])).e
    const r = await confirm({ business: st.biz2, amount: 5000, ref: 'trf-001', key: key(3) })
    expect(r.already_processed).toBe(false)
    expect(r.reference).toMatch(/^MANUAL-/)
    const m = await one('select * from manual_plan_payments where id = $1', [st.notice])
    expect(m.status).toBe('confirmed')
    expect(m.plan_payment_id).toBe(r.plan_payment_id)
    const pp = await one('select * from plan_payments where id = $1', [r.plan_payment_id])
    expect(pp.payment_method).toBe('manual')
    expect((await one('select plan_expires_at e from businesses where id = $1', [st.biz2])).e > before).toBe(true)
    expect(r.affiliate_commission).toMatchObject({ amount: 1500, rate_percent: 30, status: 'pending' })
    expect((await one(`select count(*)::int n from admin_audit_log where action = 'payment.manual_confirmed'`)).n).toBe(1)
    st.manualPay = r.plan_payment_id
  })

  it('a retried confirmation (same idempotency key) returns the first result', async () => {
    const r = await confirm({ business: st.biz2, amount: 5000, ref: 'TRF-001', key: key(3) })
    expect(r).toMatchObject({ already_processed: true, plan_payment_id: st.manualPay })
  })

  it('the same bank reference cannot be confirmed twice, even with a new key', async () => {
    await rejects(confirm({ business: st.biz2, amount: 5000, ref: ' TRF-001 ', key: key(4) }), /already been confirmed/)
    expect((await one(`select count(*)::int n from affiliate_commissions where source_payment_id = $1`, [st.manualPay])).n).toBe(1)
  })

  it('an admin can record a transfer with no customer notice; a rejected notice cannot be confirmed', async () => {
    const r = await confirm({ business: st.biz1, amount: 5000, ref: 'TRF-ADMIN-1', key: key(5) })
    expect(r.already_processed).toBe(false)
    const n = await rpc(owner1, 'public.submit_manual_payment_notice', [st.biz1, 1, 5000, 'TRF-FAKE', new Date().toISOString().slice(0, 10), null, null])
    await rpc(admin, 'public.reject_manual_payment_notice', [n, 'No such transfer'])
    await rejects(confirm({ business: st.biz1, submission: n, amount: 5000, ref: 'TRF-FAKE', key: key(6) }), /already rejected/)
  })

  it('owners see only their own notices', async () => {
    const rows = await as(owner1, ({ q }) => q('select business_id from manual_plan_payments'))
    expect(rows.every((r) => r.business_id === st.biz1)).toBe(true)
    expect(rows.length).toBe(2)
  })
})

describe('approval, payouts and reversals', () => {
  it('approves pending commissions (admin only)', async () => {
    const ids = (await all(`select id from affiliate_commissions where affiliate_id = $1 and status = 'pending'`, [st.ada])).map((r) => r.id)
    await rejects(rpc(ada, 'public.admin_affiliate_set_commission_status', [ids, 'approved', null]), /Only a platform administrator/)
    expect(await rpc(admin, 'public.admin_affiliate_set_commission_status', [ids, 'approved', null])).toBe(ids.length)
    await rejects(rpc(admin, 'public.admin_affiliate_set_commission_status', [ids, 'approved', null]), /Only pending/)
  })

  it('a payout below the minimum is refused', async () => {
    await db.query(`update affiliate_programme_settings set min_payout_amount = 1000000`)
    await rejects(rpc(admin, 'public.admin_affiliate_create_payout', [st.ada, null, null]), /below the minimum/)
    await db.query(`update affiliate_programme_settings set min_payout_amount = 5000`)
  })

  it('creates a payout of the approved entries; an entry cannot be in two payouts', async () => {
    const p = await rpc(admin, 'public.admin_affiliate_create_payout', [st.ada, null, 'June'])
    expect(Number(p.amount)).toBe(1500 + 4000 + 1500) // biz1 x2 (30%, 40%) + manual admin record on biz1
    st.payout = p.id
    await rejects(rpc(admin, 'public.admin_affiliate_create_payout', [st.ada, null, null]), /nothing approved/)
  })

  it('reversing an unpaid commission removes it from the payout and lowers the total', async () => {
    const r = await rpc(admin, 'public.admin_reverse_plan_payment', [st.pay2, 'Refunded to customer', 'RF-1'])
    expect(r.affiliate.affiliate).toBe('reversed')
    expect((await commissionFor(st.pay2)).status).toBe('reversed')
    expect(Number((await one('select amount from affiliate_payouts where id = $1', [st.payout])).amount)).toBe(3000)
    await rejects(rpc(admin, 'public.admin_reverse_plan_payment', [st.pay2, 'again', null]), /already reversed/)
  })

  it('marks the payout paid once; a second attempt or reused reference is refused', async () => {
    const today = new Date().toISOString().slice(0, 10)
    await rejects(rpc(admin, 'public.admin_affiliate_mark_payout_paid', [st.payout, 'bank_transfer', '', today, null]), /reference/)
    await rpc(admin, 'public.admin_affiliate_mark_payout_paid', [st.payout, 'bank_transfer', 'BANK-PAY-1', today, null])
    await rejects(rpc(admin, 'public.admin_affiliate_mark_payout_paid', [st.payout, 'bank_transfer', 'BANK-PAY-2', today, null]), /already paid/)
    expect((await commissionFor(st.pay1)).status).toBe('paid')
    await rejects(db.query(`update affiliate_payouts set amount = 1 where id = $1`, [st.payout]), /cannot change/)
    const d = await rpc(ada, 'public.affiliate_my_dashboard')
    expect(d.stats.paid).toBe(3000)
    expect(d.payouts[0]).toMatchObject({ status: 'paid', payment_reference: 'BANK-PAY-1' })
  })

  it('reversing a paid commission creates an auditable clawback, not an edit', async () => {
    const r = await rpc(admin, 'public.admin_reverse_plan_payment', [st.pay1, 'Chargeback', null])
    expect(r.affiliate.affiliate).toBe('clawback')
    const claw = await one(`select * from affiliate_commissions where entry_type = 'clawback' and source_payment_id = $1`, [st.pay1])
    expect(Number(claw.amount)).toBe(-1500)
    expect(claw.status).toBe('approved')
    expect((await commissionFor(st.pay1)).status).toBe('paid')
    expect((await rpc(ada, 'public.affiliate_my_dashboard')).stats.clawback_outstanding).toBe(1500)
    expect((await one('select status from plan_payments where id = $1', [st.pay1])).status).toBe('reversed')
  })

  it('reversing a legacy-agent payment voids the unpaid agent commission', async () => {
    const pid = (await one(`select id from plan_payments where reference = 'ch_plan_agent'`)).id
    const r = await rpc(admin, 'public.admin_reverse_plan_payment', [pid, 'Refunded', null])
    expect(r.agent).toBe('void')
    expect((await one('select status from commissions where payment_id = $1', [pid])).status).toBe('void')
  })

  it('a clawback is deducted from the next payout', async () => {
    const r = await paystack(st.biz1, 50000, 'ch_plan_big', 12)
    const c = await commissionFor(r.payment_id)
    await rpc(admin, 'public.admin_affiliate_set_commission_status', [[c.id], 'approved', null])
    const p = await rpc(admin, 'public.admin_affiliate_create_payout', [st.ada, null, null])
    expect(Number(p.amount)).toBe(15000 - 1500)
  })

  it('an administrator cannot act on their own affiliate record', async () => {
    // simulate an admin who is also an affiliate (applying is blocked, so insert directly)
    const id = (await one(`insert into affiliates (user_id, full_name, email) values ($1, 'Admin Two', $2) returning id`, [admin2.id, admin2.email])).id
    await rejects(rpc(admin2, 'public.admin_affiliate_review', [id, 'approve', null]), /own/)
    await rejects(rpc(admin2, 'public.admin_affiliate_set_rate', [id, 90, 'mine']), /own/)
  })
})
