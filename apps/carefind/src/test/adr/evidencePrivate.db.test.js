// @vitest-environment node
// carehub_20270454_adr_evidence_private on PGlite: who may list, open and add CareHub evidence files.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { pvHarness, as, ID, REGULATORY, FOLLOW_UPS, PV_REVIEW } from './pvHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 300000 })
const OLD = 'https://x.supabase.co/storage/v1/object/public/adr-evidence/'
let h, routed, other, draft
const file = (rep, name = 'a.png') => `reports/${rep}/${name}`
const seen = async (who, role) => (await h.act(who, (q) => q(`select name from storage.objects where bucket_id='adr-evidence' order by name`), role)).map((r) => r.name)
const add = (who, name, role) => h.act(who, (q) => q(`insert into storage.objects (bucket_id,name) values ('adr-evidence',$1)`, [name]), role)
const attach = (rep, value) => h.db.query(`insert into adr_report_evidence_photos (report_id,evidence_photo_file,evidence_photo_type) values ($1,$2,'other')`, [rep, value])

beforeAll(async () => {
  h = await pvHarness([REGULATORY, FOLLOW_UPS, PV_REVIEW, 'carehub_20270454_adr_evidence_private'])
  await h.db.exec('grant usage on schema storage to anon, authenticated; grant select, insert, update, delete on storage.objects to anon, authenticated')
  routed = await h.submitted({ routedTo: ID.IMP })
  other = await h.submitted({ business: ID.FAC2, by: ID.FAC2_MGR })
  draft = await h.facilityDraft()
  await attach(routed.rep, `${OLD}adr-evidence%2F1-old.png`) // as stored before
  await attach(other.rep, 'adr-evidence/2-bare.png')
  await h.db.query(`update adr_reports set lab_attachment_url=$2 where report_id=$1`, [other.rep, `${OLD}adr-hospital/3-lab.png`])
  for (const n of [file(routed.rep), file(other.rep), file(draft.rep), 'adr-evidence/1-old.png', 'adr-evidence/2-bare.png', 'adr-hospital/3-lab.png', 'adr-evidence/orphan.png'])
    await h.db.query(`insert into storage.objects (bucket_id,name) values ('adr-evidence',$1)`, [n])
}, 300000)
afterAll(async () => { await h?.db.close() })

describe('private evidence files', () => {
  it('the bucket is private, and a signed-out visitor sees and adds nothing', async () => {
    expect((await h.one(`select public from storage.buckets where id='adr-evidence'`)).public).toBe(false)
    expect(await seen({}, 'anon')).toEqual([])
    await expect(add({}, file(draft.rep, 'x.png'), 'anon')).rejects.toThrow(/row-level security/)
  })
  it('the reporting business opens its own files, old and new, and no other business does', async () => {
    expect(await seen(as.facility)).toEqual(['adr-evidence/1-old.png', file(routed.rep), file(draft.rep)].sort())
    expect(await seen(as.otherFacility)).toEqual(['adr-evidence/2-bare.png', 'adr-hospital/3-lab.png', file(other.rep)])
    expect(await seen(as.reporter)).toEqual([])
  })
  it('a company opens the files of a submitted case sent to it, and nothing else', async () => {
    expect(await seen(as.company)).toEqual(['adr-evidence/1-old.png', file(routed.rep)])
    expect(await seen(as.otherCompany)).toEqual([])
    const d = await h.facilityDraft()
    await h.call(as.facility, `select create_adr_product_route($1,$2,'verified',$3,NULL,NULL)`, [d.rep, d.prod, ID.IMP])
    await h.db.query(`update adr_product_company_routes set status='verified' where report_id=$1`, [d.rep])
    expect(await h.call(as.company, 'select can_read_adr_evidence($1)', [file(d.rep)])).toBe(false)
  })
  it('a platform admin opens every file a report names; an unnamed file is opened by nobody', async () => {
    const all = await seen(as.admin)
    expect(all).toHaveLength(6)
    expect(all).not.toContain('adr-evidence/orphan.png')
  })
  it('files are added to an editable report of the caller only', async () => {
    await add(as.facility, file(draft.rep, 'new.png'))
    for (const [who, name] of [
      [as.facility, file(routed.rep, 'late.png')],                 // submitted
      [as.otherFacility, file(draft.rep, 'x.png')],                // another business
      [as.company, file(routed.rep, 'x.png')],                     // reads only
      [as.facility, 'adr-evidence/x.png'], [as.facility, 'x.png'], // the old places
      [as.facility, `reports/${draft.rep}/../${other.rep}/x.png`], [as.facility, 'reports/not-a-report/x.png'],
    ]) await expect(add(who, name), name).rejects.toThrow(/row-level security/)
  })
  it('naming another report\'s new file on one\'s own report does not open it', async () => {
    await attach(draft.rep, file(other.rep))
    expect(await seen(as.facility)).not.toContain(file(other.rep))
  })
  it('no file can be changed or removed by an API role', async () => {
    await h.act(as.facility, (q) => q(`delete from storage.objects where bucket_id='adr-evidence'`))
    await h.act(as.facility, (q) => q(`update storage.objects set name='y' where bucket_id='adr-evidence'`))
    expect(await seen(as.facility)).toContain(file(routed.rep))
  })
})
