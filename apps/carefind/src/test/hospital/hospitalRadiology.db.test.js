// @vitest-environment node
// The radiology examination workflow (carehub_20270217), on PGlite with the real migrations and roles:
// requested -> scheduled -> performed -> report draft -> verification -> released (and cancelled), the hospital's
// settings (scheduling required, a second person to verify, the roles that verify), returns and amendments, what the
// doctor sees, the earlier screens' calls, the withdrawn one-step report, cross-facility access, the DICOM / PACS / RIS
// interfaces (accession number, study link, outbox) and the trail and audit.
// docs/architecture/Hospital-Radiology-and-Reports.md
import { describe, it, expect, vi } from 'vitest'
import { BIZ, OWNER, DOCTOR, NURSE, PHARMACIST, RADIOGRAPHER, PT, USERS } from './hospitalFixture'
import { createReportsDb, actor, activateTemplate, radiologyTemplate, j, RADIO2, RADIOLOGIST, ADMIN2, RADIO_H2, SERVICE } from './reportsFixture'

vi.setConfig({ testTimeout: 60000, hookTimeout: 180000 })

const CONSULT = { presenting_complaint: 'Cough', primary_diagnosis: 'Cough under investigation', management_plan: 'Imaging', disposition: 'Discharge' }
const SCAN = (n = 'Chest X-ray') => `(select id from imaging_requests where scan_type = '${n}' order by created_at desc limit 1)`
const VISIT_SCAN = (n = 'Chest X-ray') => `(select x from jsonb_array_elements(hospital_visit_results('${PT(1)}') -> 'imaging') x where x ->> 'scan_type' = '${n}')`
const exam = (n) => `select exam_status, status, result_version from imaging_requests where id = ${SCAN(n)}`

async function setup({ lab = {}, scans = [{ scan_type: 'Chest X-ray', body_part: 'Chest', clinical_info: 'Cough' }] } = {}) {
  const db = await createReportsDb()
  const act = actor(db)
  const r = await act(DOCTOR, `select complete_hospital_consultation('${PT(1)}', ${j(CONSULT)}, '[]', ${j(lab)}, ${j(scans)}) ->> 'status' s`)
  if (r.error) throw new Error(r.error)
  return { db, act }
}
const ok = async (act, who, sql) => {
  const r = await act(who, sql)
  if (r.error) throw new Error(`${who}: ${sql}: ${r.error}`)
  return r.rows
}
async function lifecycle(act, def) {
  await activateTemplate(act, 'imaging_lifecycle', def, { author: OWNER, approver: OWNER, configType: 'workflow' })
}

describe('the order', () => {
  it('records the requesting clinician, department, priority and an accession number; the earlier status follows the lifecycle', async () => {
    const { act } = await setup({ lab: { priority: 'stat' } })
    const r = (await act(null, `select exam_status, status, priority, requested_by, requested_by_id, requested_by_staff_id is not null staff, accession_no,
                                       clinical_info, body_part from imaging_requests where id = ${SCAN()}`)).rows[0]
    expect(r).toMatchObject({ exam_status: 'requested', status: 'pending', priority: 'urgent', requested_by: 'Dr Dayo', requested_by_id: USERS[DOCTOR], staff: true,
      clinical_info: 'Cough', body_part: 'Chest' })
    expect(r.accession_no).toMatch(/^RAD-\d{6}-[0-9A-F]{6}$/)
    // The scan recorded before this migration was given a lifecycle and an accession number too.
    expect((await act(null, `select exam_status, status, accession_no is not null a from imaging_requests where id = 'c6000000-0000-4000-8000-000000000001'`)).rows)
      .toEqual([{ exam_status: 'requested', status: 'pending', a: true }])
    expect((await act(null, `update imaging_requests set accession_no = 'X' where id = ${SCAN()}`)).error).toMatch(/never changes/)
    expect((await act(null, `update imaging_requests set exam_status = 'released' where id = ${SCAN()}`)).error).toMatch(/cannot go from requested to released/)
  })
})

describe('the default workflow: requested -> scheduled -> performed -> draft -> verification -> released', () => {
  it('each step by the right people; a second imaging member verifies; the doctor sees the report only once released', async () => {
    const { act } = await setup()
    await activateTemplate(act, 'report.radiology', radiologyTemplate('V1'), { author: OWNER, approver: ADMIN2 })
    const when = "now() + interval '2 hours'"
    expect((await act(DOCTOR, `select schedule_imaging(${SCAN()}, ${when})`)).error).toMatch(/Only imaging/)
    expect((await act(RADIOGRAPHER, `select schedule_imaging(${SCAN()}, now() - interval '3 days')`)).error).toMatch(/more than a day in the past/)
    expect((await ok(act, RADIOGRAPHER, `select schedule_imaging(${SCAN()}, ${when}, 'X-ray room 1', 'Remove jewellery') ->> 'exam_status' s`))).toEqual([{ s: 'scheduled' }])
    await ok(act, RADIOGRAPHER, `select schedule_imaging(${SCAN()}, now() + interval '3 hours', 'X-ray room 2')`)
    expect((await act(RADIOGRAPHER, `select save_imaging_draft(${SCAN()}, '', 'Findings', 'Impression')`)).error).toMatch(/Record the examination as performed/)
    expect((await act(RADIOGRAPHER, `select perform_imaging(${SCAN()}, now() + interval '1 hour')`)).error).toMatch(/in the future/)
    await ok(act, RADIOGRAPHER, `select perform_imaging(${SCAN()}, null, 'Patient cooperative')`)
    await ok(act, RADIOGRAPHER, `select save_imaging_draft(${SCAN()}, 'PA view', 'Clear lungs.', null)`)
    expect((await act(null, exam())).rows).toEqual([{ exam_status: 'draft', status: 'pending', result_version: 0 }])
    // The doctor sees neither the draft nor any report text yet.
    expect((await act(DOCTOR, 'select count(*)::int n from imaging_report_drafts')).rows).toEqual([{ n: 0 }])
    expect((await act(RADIO2, 'select count(*)::int n from imaging_report_drafts')).rows).toEqual([{ n: 1 }])
    expect((await act(RADIOGRAPHER, `select submit_imaging_report(${SCAN()})`)).error).toMatch(/findings and the impression/)
    await ok(act, RADIOGRAPHER, `select save_imaging_draft(${SCAN()}, 'PA view', 'Clear lungs.', 'Normal chest.')`)
    expect(await ok(act, RADIOGRAPHER, `select submit_imaging_report(${SCAN()}) ->> 'exam_status' s`)).toEqual([{ s: 'verification' }])
    expect((await act(null, exam())).rows).toEqual([{ exam_status: 'verification', status: 'reported', result_version: 0 }])
    expect((await act(DOCTOR, `select jsonb_array_length(hospital_imaging_detail(${SCAN()}) -> 'scan' -> 'reports') n`)).rows).toEqual([{ n: 0 }])
    expect((await act(DOCTOR, `select count(*)::int n from imaging_reports where imaging_request_id = ${SCAN()}`)).rows).toEqual([{ n: 0 }])
    expect((await act(RADIOGRAPHER, `select verify_imaging_report(${SCAN()})`)).error).toMatch(/Another member of imaging must verify a report you wrote/)
    expect((await act(DOCTOR, `select verify_imaging_report(${SCAN()})`)).error).toMatch(/Only imaging/)
    expect((await act(NURSE, `select verify_imaging_report(${SCAN()})`)).error).toMatch(/Only imaging/)
    const v = (await ok(act, RADIO2, `select verify_imaging_report(${SCAN()}, 'Checked') r`))[0].r
    expect(v).toMatchObject({ exam_status: 'released', status: 'completed', version: 1 })
    expect(v.issued_report_id).toBeTruthy()
    expect((await act(null, `select exam_status, status, result_version, verified_by_name, verified_role, released_by_name, reported_by_name, performed_by_name,
                                    scheduled_location from imaging_requests where id = ${SCAN()}`)).rows)
      .toEqual([{ exam_status: 'released', status: 'completed', result_version: 1, verified_by_name: 'Rita Radio', verified_role: 'Radiographer',
        released_by_name: 'Rita Radio', reported_by_name: 'Remi Radio', performed_by_name: 'Remi Radio', scheduled_location: 'X-ray room 2' }])
    const doc = (await act(DOCTOR, `select ${VISIT_SCAN()} r`)).rows[0].r
    expect(doc.exam_status).toBe('released')
    expect(doc.reports[0].findings).toBe('Clear lungs.')
    expect(doc.reported_by_id).toBeNull()
    // The visit returns to the doctor when the last order is done: here the visit's older scan and lab test are still open.
    expect((await act(null, `select status from encounters where id = '${PT(1)}'`)).rows).toEqual([{ status: 'at_lab' }])
    await ok(act, DOCTOR, `select cancel_imaging('c6000000-0000-4000-8000-000000000001', 'Superseded by the new order')`)
    await ok(act, DOCTOR, `select cancel_lab_item((select id from lab_order_items where lab_request_id = 'c5000000-0000-4000-8000-000000000001'), 'Not needed')`)
    expect((await act(null, `select status from encounters where id = '${PT(1)}'`)).rows).toEqual([{ status: 'at_doctor' }])
    const trail = (await act(null, `select string_agg(coalesce(from_status, '-') || '>' || coalesce(to_status, event), ',' order by created_at) t
                                     from imaging_exam_events where imaging_request_id = ${SCAN()}`)).rows[0].t
    expect(trail).toBe('->requested,requested>scheduled,->rescheduled,scheduled>performed,->performed_note,performed>draft,draft>verification,verification>released,->verification_note')
    const audit = (await act(null, `select string_agg(event, ',' order by id) e from hospital_audit_events where subject_type = 'imaging_report' and subject_id = (${SCAN()})::text`)).rows[0].e
    expect(audit).toBe('edit,verify,release')
  })
})

describe("the hospital's settings", () => {
  it('scheduling can be required; the verifying roles can be named; the second-person rule can be turned off', async () => {
    const { act } = await setup()
    await lifecycle(act, { require_scheduling: true, verifier_roles: ['Radiologist'] })
    expect((await act(RADIOGRAPHER, `select perform_imaging(${SCAN()})`)).error).toMatch(/Schedule this examination before/)
    await ok(act, RADIOGRAPHER, `select schedule_imaging(${SCAN()}, now())`)
    await ok(act, RADIOGRAPHER, `select perform_imaging(${SCAN()})`)
    await ok(act, RADIOGRAPHER, `select save_imaging_draft(${SCAN()}, null, 'Clear.', 'Normal.')`)
    await ok(act, RADIOGRAPHER, `select submit_imaging_report(${SCAN()})`)
    expect((await act(RADIO2, `select verify_imaging_report(${SCAN()})`)).error).toMatch(/Your role cannot verify/)
    expect((await act(RADIO2, `select return_imaging_report(${SCAN()}, 'Add the side')`)).error).toMatch(/Your role cannot verify/)
    expect((await act(RADIOLOGIST, `select (hospital_imaging_detail(${SCAN()}) ->> 'can_verify')::boolean v`)).rows).toEqual([{ v: true }])
    expect((await ok(act, RADIOLOGIST, `select verify_imaging_report(${SCAN()}) ->> 'exam_status' s`))).toEqual([{ s: 'released' }])

    const s2 = await setup()
    await lifecycle(s2.act, { verifier_must_differ: false })
    for (const sql of [`select perform_imaging(${SCAN()})`, `select save_imaging_draft(${SCAN()}, null, 'Clear.', 'Normal.')`, `select submit_imaging_report(${SCAN()})`,
      `select verify_imaging_report(${SCAN()})`]) await ok(s2.act, RADIOGRAPHER, sql)
    expect((await s2.act(null, exam())).rows).toEqual([{ exam_status: 'released', status: 'completed', result_version: 1 }])
    expect((await s2.act(OWNER, `select hospital_config_create_draft('${BIZ}', 'workflow', 'imaging_lifecycle', '{"verifier_must_differ": "no"}', '') ->> 'id' id`)).error).toBeUndefined()
    const bad = (await s2.act(null, `select id from hospital_config_versions where config_key = 'imaging_lifecycle' and status = 'draft'`)).rows[0].id
    expect((await s2.act(OWNER, `select hospital_config_transition('${bad}', 'approve')`)).error).toMatch(/on or off/)
  })
})

describe('returns and amendments', () => {
  it('a verifier returns a report with what to change; after release an amendment needs a reason and keeps the released report visible until verified', async () => {
    const { act } = await setup()
    for (const sql of [`select perform_imaging(${SCAN()})`, `select save_imaging_draft(${SCAN()}, 'AP', 'Clear lungs.', 'Normal.')`, `select submit_imaging_report(${SCAN()})`]) {
      await ok(act, RADIOGRAPHER, sql)
    }
    expect((await act(RADIO2, `select return_imaging_report(${SCAN()}, '')`)).error).toMatch(/Say what needs to change/)
    await ok(act, RADIO2, `select return_imaging_report(${SCAN()}, 'State the projection')`)
    expect((await act(RADIOGRAPHER, `select technique, findings, impression, author_name from imaging_report_drafts where imaging_request_id = ${SCAN()}`)).rows)
      .toEqual([{ technique: 'AP', findings: 'Clear lungs.', impression: 'Normal.', author_name: 'Remi Radio' }])
    await ok(act, RADIOGRAPHER, `select save_imaging_draft(${SCAN()}, 'AP erect', 'Clear lungs.', 'Normal.')`)
    await ok(act, RADIOGRAPHER, `select submit_imaging_report(${SCAN()})`)
    await ok(act, RADIO2, `select verify_imaging_report(${SCAN()})`)

    await ok(act, RADIOGRAPHER, `select save_imaging_draft(${SCAN()}, 'AP erect', 'Small left effusion.', 'Effusion.')`)
    expect((await act(RADIOGRAPHER, `select submit_imaging_report(${SCAN()})`)).error).toMatch(/reason for amending a released report/)
    await ok(act, RADIOGRAPHER, `select save_imaging_draft(${SCAN()}, 'AP erect', 'Small left effusion.', 'Effusion.', 'Missed on first read')`)
    await ok(act, RADIOGRAPHER, `select submit_imaging_report(${SCAN()})`)
    const mid = (await act(DOCTOR, `select ${VISIT_SCAN()} r`)).rows[0].r
    expect(mid.pending_amendment).toBe(true)
    expect(mid.reports.map((r) => r.findings)).toEqual(['Clear lungs.', 'Clear lungs.'])
    expect((await act(DOCTOR, `select cancel_imaging(${SCAN()}, 'No longer needed')`)).error).toMatch(/released report cannot be cancelled/)
    await ok(act, RADIO2, `select verify_imaging_report(${SCAN()})`)
    const after = (await act(DOCTOR, `select ${VISIT_SCAN()} r`)).rows[0].r
    expect(after.result_version).toBe(2)
    expect(after.reports[0]).toMatchObject({ findings: 'Small left effusion.', reason: 'Missed on first read' })
  })

  it('a doctor or imaging cancels an examination before any release, with the reason', async () => {
    const { act } = await setup()
    expect((await act(DOCTOR, `select cancel_imaging(${SCAN()}, '')`)).error).toMatch(/reason for cancelling/)
    expect((await act(PHARMACIST, `select cancel_imaging(${SCAN()}, 'x')`)).error).toMatch(/Only a doctor or imaging/)
    await ok(act, RADIOGRAPHER, `select perform_imaging(${SCAN()})`)
    await ok(act, RADIOGRAPHER, `select save_imaging_draft(${SCAN()}, null, 'x', 'y')`)
    await ok(act, DOCTOR, `select cancel_imaging(${SCAN()}, 'Patient left')`)
    expect((await act(null, exam())).rows).toEqual([{ exam_status: 'cancelled', status: 'cancelled', result_version: 0 }])
    expect((await act(null, `select count(*)::int n from imaging_report_drafts`)).rows).toEqual([{ n: 0 }])
    expect((await act(RADIOGRAPHER, `select perform_imaging(${SCAN()})`)).error).toMatch(/cancelled and cannot/)
  })
})

describe('the earlier screens keep working; the one-step report is withdrawn', () => {
  it('report_imaging performs, saves and submits; release_imaging verifies; complete_imaging_request is refused', async () => {
    const { act } = await setup()
    expect((await act(RADIOGRAPHER, `select report_imaging(${SCAN()}, '', 'x')`)).error).toMatch(/findings and the impression/)
    const r = (await ok(act, RADIOGRAPHER, `select report_imaging(${SCAN()}, 'Clear.', 'Normal.', 'PA') r`))[0].r
    expect(r).toMatchObject({ status: 'reported', exam_status: 'verification', entry_no: 1, amended: false })
    expect((await act(RADIOGRAPHER, `select report_imaging(${SCAN()}, 'Clear!', 'Normal.')`)).error).toMatch(/reason for changing the report/)
    await ok(act, RADIOGRAPHER, `select report_imaging(${SCAN()}, 'Clear lungs.', 'Normal.', 'PA', null, 'Typo')`)
    expect((await act(RADIOGRAPHER, `select release_imaging(${SCAN()})`)).error).toMatch(/Another member of imaging/)
    expect((await ok(act, RADIO2, `select release_imaging(${SCAN()}) ->> 'status' s`))).toEqual([{ s: 'completed' }])
    expect((await act(null, `select performed_by_name, (select count(*)::int from imaging_reports x where x.imaging_request_id = r.id) n
                              from imaging_requests r where id = ${SCAN()}`)).rows).toEqual([{ performed_by_name: 'Remi Radio', n: 2 }])

    const s2 = await setup({ scans: [{ scan_type: 'Pelvis X-ray' }] })
    expect((await s2.act(RADIOGRAPHER, `select complete_imaging_request(${SCAN('Pelvis X-ray')}, 'Normal', '')`)).error).toMatch(/permission denied/)
  })
})

describe('access across facilities and roles', () => {
  it('another hospital and other roles see and change nothing', async () => {
    const { act } = await setup()
    expect((await act(RADIO_H2, `select hospital_imaging_worklist('e1000000-0000-4000-8000-000000000001') r`)).rows[0].r).toEqual([])
    expect((await act(RADIO_H2, `select jsonb_array_length(hospital_imaging_worklist('${BIZ}')) n`)).rows).toEqual([{ n: 0 }])
    for (const sql of [`select hospital_imaging_detail(${SCAN()})`, `select schedule_imaging(${SCAN()}, now())`, `select perform_imaging(${SCAN()})`,
      `select attach_imaging_study(${SCAN()}, '1.2.3', null)`]) {
      expect((await act(RADIO_H2, sql)).error).toMatch(/Only imaging|do not have access/)
    }
    expect((await act(NURSE, `select hospital_imaging_detail(${SCAN()})`)).error).toMatch(/do not have access/)
    expect((await act(NURSE, `select count(*)::int n from imaging_exam_events`)).rows).toEqual([{ n: 0 }])
    expect((await act(DOCTOR, `select count(*)::int n from imaging_integration_events`)).error).toMatch(/permission denied/)
    expect((await act(DOCTOR, `update imaging_requests set exam_status = 'cancelled' where id = ${SCAN()}`)).error).toMatch(/permission denied/)
  })
})

describe('DICOM / PACS / RIS interfaces', () => {
  it('the study link is validated; the outbox fills only when the hospital turns it on and is read by the service role only', async () => {
    const { act } = await setup()
    expect((await act(null, 'select count(*)::int n from imaging_integration_events')).rows).toEqual([{ n: 0 }])
    await activateTemplate(act, 'imaging_integration', { enabled: true, system: 'Future RIS' }, { author: OWNER, approver: OWNER, configType: 'workflow' })
    expect((await act(RADIOGRAPHER, `select attach_imaging_study(${SCAN()}, '1.2.3', null)`)).error).toMatch(/once the examination is performed/)
    await ok(act, RADIOGRAPHER, `select schedule_imaging(${SCAN()}, now() + interval '1 hour', 'CT 1')`)
    await ok(act, RADIOGRAPHER, `select perform_imaging(${SCAN()})`)
    expect((await act(RADIOGRAPHER, `select attach_imaging_study(${SCAN()}, '1.2.abc', null)`)).error).toMatch(/digits separated by dots/)
    expect((await act(RADIOGRAPHER, `select attach_imaging_study(${SCAN()}, null, 'http://pacs.local/view')`)).error).toMatch(/https/)
    await ok(act, RADIOGRAPHER, `select attach_imaging_study(${SCAN()}, '1.2.840.113619.2.55.3', 'https://viewer.example/study/1')`)
    await ok(act, SERVICE, `select attach_imaging_study(${SCAN()}, '1.2.840.113619.2.55.4', null)`)
    expect((await act(DOCTOR, `select ${VISIT_SCAN()} ->> 'viewer_url' u`)).rows).toEqual([{ u: 'https://viewer.example/study/1' }])
    const claimed = (await act(SERVICE, 'select imaging_integration_claim(10) r')).rows[0].r
    expect(claimed.map((e) => e.event)).toEqual(['scheduled', 'performed', 'study_attached', 'study_attached'])
    expect(claimed[0].payload).toMatchObject({ modality: 'Chest X-ray', priority: 'routine', scheduled_location: 'CT 1', exam_status: 'scheduled' })
    expect(claimed[0].payload.accession_no).toMatch(/^RAD-/)
    expect(JSON.stringify(claimed)).not.toContain('Ada Obi')
    expect((await act(DOCTOR, 'select imaging_integration_claim(10)')).error).toMatch(/permission denied/)
    expect((await act(SERVICE, `select imaging_integration_ack(array[${claimed.map((e) => e.id).join(',')}]::bigint[], 'sent') n`)).rows).toEqual([{ n: 4 }])
    expect((await act(SERVICE, 'select imaging_integration_claim(10) r')).rows[0].r).toEqual([])
  })
})
