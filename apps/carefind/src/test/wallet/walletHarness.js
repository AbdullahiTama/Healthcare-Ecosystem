// Helpers for the business wallet suites, on the Bulk SMS database (every table and function the wallet reads is there).
import { helpers } from '../sms/smsHarness.js'

export const ADMIN = 'admin@carehub.test'

/** `db` is PGlite. */
export function walletHelpers(db) {
  const h = helpers((s, p) => db.query(s, p))
  const num = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v)]))
  /** The four balances of one business, whatever wallet they are in. */
  async function money(b) {
    const w = await h.one('select spendable_balance s, reserved_balance r, available_balance a, held_balance h from business_wallets where business_id = $1', [b.id])
    return w ? num(w) : { s: 0, r: 0, a: 0, h: 0 }
  }
  const oldSms = async (b) => num((await h.one('select available_kobo a, reserved_kobo r from sms_wallets where business_id = $1', [b.id])) || { a: 0, r: 0 })
  /** Calls a function as a signed-in person, with that role's rights. */
  async function as(email, sql, params = []) {
    await db.query(`select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.email', $2, false)`, [email ? h.uid() : '', email || ''])
    await db.exec(`set role ${email ? 'authenticated' : 'anon'}`)
    try { return (await db.query(`select ${sql} r`, params)).rows[0].r } finally { await db.exec('reset role'); await db.query(`select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.email', '', false)`) }
  }
  const call = async (sql, params) => (await h.one(`select ${sql} r`, params)).r
  const cutover = (dry = false) => call('business_wallet_cutover($1)', [dry])
  const charge = (b, service, amount, ref, text = 'Test service') => call('charge_business_wallet($1,$2,$3,$4,$5)', [b.id, service, amount, ref, text])
  let n = 0
  /** A top-up of `base`, with the fee on top, as the API creates it; settled unless told otherwise. */
  async function topup(b, base, { settle = true, paid, currency = 'NGN', purpose = 'business_wallet_topup', entity = null } = {}) {
    const ref = `ch_topup_test_${++n}`, fee = Math.round(base / 10)
    await h.q(`insert into payment_intents (reference, application, purpose, business_id, entity_id, entity_type, expected_amount, provider, metadata) values ($1,'carehub',$2,$3,$4::uuid,case when $4 is null then null else 'sms_recharge' end,$5,'paystack',$6)`,
      [ref, purpose, b.id, entity, base + fee, JSON.stringify({ base_amount_kobo: base, fee_kobo: fee })])
    const go = () => call('settle_payment_intent($1,$2,$3,$4,$5)', [ref, 'paystack', `T_${ref}`, paid ?? base + fee, currency])
    return { ref, go, result: settle ? await go() : null }
  }
  /** What must be true after every test, whatever happened in it. */
  async function balanced() {
    const wrong = await h.q('select * from sms_wallet_mismatches()')
    const drift = await h.q(`select * from reconcile_business_wallets() where kind = 'prepaid_not_derivable'`)
    return { wrong, drift }
  }
  return { ...h, money, oldSms, as, call, cutover, charge, topup, balanced }
}
