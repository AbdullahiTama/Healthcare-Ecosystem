// @vitest-environment node
// Which words each customer agreed to (carehub_20270440): versions, links, what cannot be changed, and who may read it.
import { describe, it, expect, beforeAll } from 'vitest'
import { M, SMS_MIGRATIONS, createSmsDatabase, helpers } from './smsHarness.js'

let db, h
const as = async (email, sql, p) => {
  await db.query(`select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000aa', false), set_config('request.jwt.claim.email', $1, false)`, [email])
  await db.exec('set role authenticated')
  try { return Object.values((await db.query(`select ${sql}`, p)).rows[0])[0] } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.email', '', false)`) }
}
const save = (b, p, who = b.email) => as(who, 'sms_save_settings($1,$2)', [b.id, JSON.stringify(p)])
const versions = (b, who = b.email) => as(who, 'sms_consent_wording_versions($1)', [b.id])
const records = (b, search = null, who = b.email) => as(who, 'sms_consent_records($1,$2)', [b.id, search])
const record = (b, id, over = {}, who = b.email) => as(who, `sms_record_consent($1,$2,'{}',$3,$4,'in_person','Front desk register',$5)`, [b.id, [id], over.purpose || 'marketing', over.status || 'granted', over.on || null])
const consents = (b) => h.q('select id, status, wording_id, wording_version, wording_status from sms_consents where business_id = $1 order by id', [b.id])

beforeAll(async () => { db = await createSmsDatabase(); h = helpers((s, p) => db.query(s, p), 5) }, 240_000)

describe('versions of the permission wording', () => {
  it('each change makes a version with its words, author, time and the one it replaced; saving the same words does not', async () => {
    const b = await h.business()
    expect(await save(b, { consent_wording: '  May we text you offers?  ' })).toMatchObject({ consent_wording: 'May we text you offers?', consent_version: 1, wording_saved_by: b.email, wording_history: true })
    expect((await save(b, { consent_wording: 'May we text you offers?' })).consent_version).toBe(1)
    expect((await save(b, { opt_out_method: 'contact', opt_out_contact: '08030000001' }))).toMatchObject({ consent_wording: 'May we text you offers?', consent_version: 1 }) // not sent, not lost
    expect((await save(b, { consent_wording: 'May we text you offers and news?' })).consent_version).toBe(2)
    const v = await versions(b)
    expect(v).toMatchObject([{ version: 2, wording: 'May we text you offers and news?', replaced: 1, in_use: true, origin: 'saved' }, { version: 1, wording: 'May we text you offers?', replaced: null, in_use: false, created_by: b.email }])
    expect(new Date(v[0].created_at) >= new Date(v[1].created_at)).toBe(true)
    expect((await h.q(`select metadata m from audit_log where branch_id = $1 and action = 'sms.consent_wording_changed' order by created_at`, [b.id])).map((r) => r.m)).toMatchObject([{ from_version: null, to_version: 1 }, { from_version: 1, to_version: 2 }])
  })

  it('a new permission points at the words in use, and an earlier one keeps its own', async () => {
    const b = await h.business(), [ada, tunde, bisi, chi] = [await h.client(b, { name: 'Ada' }), await h.client(b), await h.client(b), await h.client(b)]
    await record(b, ada); await save(b, { consent_wording: 'First words' }); await record(b, tunde); await save(b, { consent_wording: 'Second words' }); await record(b, bisi)
    await save(b, { consent_wording: '' }); await record(b, chi); await record(b, bisi, { status: 'withdrawn' })
    const [one, two, three, four, five] = await consents(b), ids = Object.fromEntries((await versions(b)).map((v) => [v.version, v.id]))
    expect(one).toMatchObject({ wording_status: 'none_set', wording_id: null, wording_version: null })
    expect(two).toMatchObject({ wording_status: 'linked', wording_id: ids[1], wording_version: '1' }); expect(three).toMatchObject({ wording_status: 'linked', wording_id: ids[2], wording_version: '2' })
    expect(four).toMatchObject({ wording_status: 'none_set', wording_id: null }); expect(five).toMatchObject({ wording_status: 'not_applicable', wording_id: null })
    // the same words again after a gap are a new version, so what was in use when is never ambiguous
    expect((await save(b, { consent_wording: 'First words' })).consent_version).toBe(3); expect((await versions(b)).map((v) => v.permissions)).toEqual([0, 1, 1])
  })

  it('an import records the words in use, and the opt-out page needs none', async () => {
    const b = await h.business(); await save(b, { consent_wording: 'Import words' })
    await as(b.email, 'sms_import_contacts($1,$2,$3,$4,$5,$6)', [b.id, h.uid(), 'a.csv', 'Branch register 2026', 'written_form', JSON.stringify([{ name: 'Imported', phone: '08031230001', marketing_consent: true }])])
    await h.q(`insert into sms_opt_out_links (token, business_id, phone) values ('abcdefghij99', $1, '+2348031230001')`, [b.id])
    await h.one(`select sms_opt_out('abcdefghij99', 'marketing')`)
    expect((await consents(b)).map((c) => c.wording_status)).toEqual(['linked', 'not_applicable'])
    expect(await records(b, '08031230001')).toMatchObject({ total: 2, rows: [{ status: 'withdrawn', method: 'opt_out_link', wording: null, name: 'Imported' }, { status: 'granted', method: 'import_evidence', wording: 'Import words' }] })
  })
})

describe('what cannot be done, by anyone', () => {
  it('versions and permissions cannot be changed, deleted, emptied or made up, even by the API server', async () => {
    const b = await h.business(), c = await h.client(b); await save(b, { consent_wording: 'Fixed words' }); await record(b, c)
    for (const role of [null, 'service_role']) {
      const run = async (sql, p) => { if (role) await db.exec(`set role ${role}`); try { return await db.query(sql, p) } finally { await db.exec('reset role') } }
      for (const sql of [`update sms_consent_wordings set wording = 'Other'`, 'update sms_consent_wordings set created_at = now()', 'delete from sms_consent_wordings', 'truncate sms_consent_wordings cascade']) await expect(run(sql), `${role}: ${sql}`).rejects.toThrow(/append-only|permission denied/)
      await expect(run(`insert into sms_consent_wordings (business_id, version, wording, origin, created_by) values ($1, 9, 'Invented', 'saved', 'Nobody')`, [b.id])).rejects.toThrow(/saved through|permission denied/)
      for (const sql of ['update sms_consents set wording_id = null', `update sms_consents set wording_status = 'unavailable'`, 'delete from sms_consents', 'truncate sms_consents']) await expect(run(sql), `${role}: ${sql}`).rejects.toThrow(/append-only|permission denied/)
      await expect(run('truncate sms_wallet_transactions')).rejects.toThrow(/append-only|permission denied/)
    }
    await h.q(`update sms_business_settings set consent_version = 40 where business_id = $1`, [b.id])
    expect((await as(b.email, 'sms_get_settings($1)', [b.id])).consent_version).toBe(1)
  })
  it('a caller cannot choose the version, or point at another business', async () => {
    const a = await h.business(), b = await h.business(); await save(a, { consent_wording: 'Words of A' }); await save(b, { consent_wording: 'Words of B' })
    const mine = (await versions(a))[0].id, theirs = (await versions(b))[0].id
    await h.q(`insert into sms_consents (business_id, phone, purpose, status, method, source, recorded_by, wording_id, wording_version, wording_status) values ($1,'+2348030009999','marketing','granted','in_person','Desk','x',$2,'77','unavailable')`, [a.id, theirs])
    expect((await consents(a))[0]).toMatchObject({ wording_id: mine, wording_version: '1', wording_status: 'linked' })
    // and without the trigger the foreign key still refuses it
    await db.exec('alter table sms_consents disable trigger sms_consents_wording')
    await expect(h.q(`insert into sms_consents (business_id, phone, purpose, status, method, source, recorded_by, wording_id, wording_status) values ($1,'+2348030009998','marketing','granted','in_person','Desk','x',$2,'linked')`, [a.id, theirs])).rejects.toThrow(/sms_consents_wording_fk/)
    await db.exec('alter table sms_consents enable trigger sms_consents_wording')
  })
  it('deleting a customer clears only the link to them; deleting a business removes its history whole', async () => {
    const b = await h.business(), c = await h.client(b); await save(b, { consent_wording: 'One' }); await save(b, { consent_wording: 'Two' }); await record(b, c)
    await h.q('delete from clients where id = $1', [c])
    expect(await h.one('select client_id, wording_version from sms_consents where business_id = $1', [b.id])).toEqual({ client_id: null, wording_version: '2' })
    await h.q('delete from businesses where id = $1', [b.id])
    expect(Number((await h.one('select (select count(*) from sms_consents where business_id = $1) + (select count(*) from sms_consent_wordings where business_id = $1) n', [b.id])).n)).toBe(0)
  })
})

describe('who may read and write it', () => {
  it('stays inside the business and the role', async () => {
    const b = await h.business(), other = await h.business(), c = await h.client(b, { name: 'Ada Obi' }); await save(b, { consent_wording: 'Private words' }); await record(b, c); await record(b, c, { purpose: 'health' })
    const viewer = await h.staff(b, { canViewSms: true }), contacts = await h.staff(b, { canManageSmsContacts: true })
    for (const f of [() => versions(b, other.email), () => records(b, null, other.email), () => save(b, { consent_wording: 'Theirs' }, other.email), () => save(b, { consent_wording: 'x' }, viewer), () => records(b, null, viewer)]) await expect(f()).rejects.toThrow(/role does not allow/)
    expect((await versions(b, viewer)).length).toBe(1)
    expect((await records(b, null, contacts)).rows.map((r) => r.purpose)).toEqual(['marketing']) // health needs its own switch
    expect((await records(b, 'ada')).total).toBe(2); expect((await records(b, '%')).total).toBe(0); expect((await records(b, 'zzz')).rows).toEqual([])
    await expect(as(b.email, '(select count(*) from sms_consent_wordings)')).rejects.toThrow(/permission denied/)
    for (const f of ['sms_consent_wording_versions(uuid)', 'sms_consent_records(uuid,text,integer,integer)']) expect((await h.one(`select has_function_privilege('anon', 'public.${f}', 'execute') x`)).x).toBe(false)
  })
  it('says when a permission was given before the words it is filed under were saved', async () => {
    const b = await h.business(), c = await h.client(b); await save(b, { consent_wording: 'New words' }); await record(b, c, { on: '2020-01-05' })
    await record(b, c, { on: new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' }) }) // the app sends the business's own date
    expect((await records(b)).rows.map((r) => r.before_wording)).toEqual([false, true])
  })
})

describe('permissions recorded before this history existed', () => {
  it('keep their number, get no invented words, and new versions never reuse an old number', async () => {
    const { PGlite } = await import('@electric-sql/pglite'); const { ALL_SQL, ROLES, beforeFile } = await import('./smsHarness.js')
    const old = new PGlite(); await old.exec(ROLES)
    const added = M('carehub_20270440_sms_consent_wordings')
    for (let i = 0; i < ALL_SQL.length && ALL_SQL[i] !== added; i++) { await beforeFile(i, old); await old.exec(ALL_SQL[i]) }
    const o = helpers((s, p) => old.query(s, p), 6), never = await o.business(), had = await o.business()
    const add = (b, v) => o.q(`insert into sms_consents (business_id, phone, purpose, status, method, source, recorded_by, wording_version) values ($1,'+2348030007777','marketing','granted','in_person','Desk','x',$2)`, [b.id, v])
    await add(never, '1'); await add(had, '1'); await add(had, '3'); await o.q(`insert into sms_business_settings (business_id, consent_wording, consent_version) values ($1, 'In use now', 3)`, [had.id])
    await old.exec(added); await old.exec(added)
    expect(await o.q('select wording_version, wording_status, wording_id from sms_consents order by id')).toEqual(['1', '1', '3'].map((v) => ({ wording_version: v, wording_status: 'unavailable', wording_id: null })))
    expect(await o.q('select business_id, version, wording, origin, created_by from sms_consent_wordings')).toEqual([{ business_id: had.id, version: 3, wording: 'In use now', origin: 'captured', created_by: null }])
    const login = (e) => old.query(`select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000aa', false), set_config('request.jwt.claim.email', $1, false)`, [e])
    for (const [b, next] of [[never, 2], [had, 4]]) { await login(b.email); expect((await o.one(`select sms_save_settings($1, '{"consent_wording":"New words"}') r`, [b.id])).r.consent_version).toBe(next) }
    await old.close()
  }, 240_000)
  it('the file can be run again without changing anything recorded', async () => {
    const before = await h.q('select * from sms_consent_wordings order by id'); for (const sql of SMS_MIGRATIONS) await db.exec(sql)
    expect(await h.q('select * from sms_consent_wordings order by id')).toEqual(before)
  }, 60_000)
})
