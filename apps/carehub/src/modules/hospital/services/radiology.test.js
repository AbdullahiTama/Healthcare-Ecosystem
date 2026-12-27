// Radiology services (carehub_20270217): the lifecycle with its defaults, the worklist views, the actions offered to
// the signed-in member and the small input checks. docs/architecture/Hospital-Radiology-and-Reports.md
import { describe, it, expect } from 'vitest'
import { examStatusOf, imagingLifecycleFrom, radiologyWorklist, examActions, instantFromLocal, studyUidProblem, EXAM_STATUS_LABEL, EXAM_STEPS, examStage } from './radiology'
import { scanFrom, visitResults } from './results'

describe('radiology services', () => {
  it('shows arrival and start only while the examination is still to be performed', () => {
    expect(examStage('scheduled', {}).label).toBe('Scheduled')
    expect(examStage('scheduled', { arrived_at: 'x' }).label).toBe('Patient arrived')
    expect(examStage('requested', { arrived_at: 'x', started_at: 'y' }).key).toBe('started')
    expect(examStage('performed', { arrived_at: 'x', started_at: 'y' }).label).toBe('Performed')
    expect(examStage('scheduled', null).key).toBe('scheduled')
  })
  it('reads the lifecycle from exam_status, or from the earlier status for rows written before it', () => {
    expect(examStatusOf({ exam_status: 'draft', status: 'pending' })).toBe('draft')
    expect([{ status: 'pending' }, { status: 'reported' }, { status: 'completed' }, { status: 'cancelled' }].map(examStatusOf))
      .toEqual(['requested', 'verification', 'released', 'cancelled'])
    expect(EXAM_STEPS.map((s) => EXAM_STATUS_LABEL[s])).toEqual(['Requested', 'Scheduled', 'Performed', 'Report draft', 'Awaiting verification', 'Released'])
  })

  it("applies the owner's defaults: scheduling optional, a second person verifies, any imaging member", () => {
    expect(imagingLifecycleFrom(null)).toEqual({ requireScheduling: false, verifierMustDiffer: true, verifierRoles: [] })
    expect(imagingLifecycleFrom({ require_scheduling: true, verifier_must_differ: false, verifier_roles: ['Radiologist', ' '] }))
      .toEqual({ requireScheduling: true, verifierMustDiffer: false, verifierRoles: ['Radiologist'] })
  })

  it('splits the worklist into its views', () => {
    const rows = ['requested', 'scheduled', 'performed', 'draft', 'verification', 'released', 'cancelled'].map((s, i) => ({ id: i, exam_status: s, scan_type: 'X', priority: i === 0 ? 'urgent' : 'routine' }))
    expect(['book', 'report', 'verify', 'done'].map((v) => radiologyWorklist(rows, v).map((r) => r.id))).toEqual([[0, 1], [2, 3], [4], [5, 6]])
    expect(radiologyWorklist(rows, 'book')[0]).toMatchObject({ priority: 'urgent', examStatus: 'requested', name: 'X' })
  })

  it('offers each step only when the lifecycle and the member allow it, and says why verification is not offered', () => {
    const lc = imagingLifecycleFrom({})
    const at = (examStatus, extra = {}) => examActions({ exam: { examStatus, version: 0, latestEntryById: 'u1', ...extra }, lifecycle: lc, canVerify: true, me: 'u2', hasDraft: true })
    expect(at('requested')).toMatchObject({ schedule: true, perform: true, write: false, cancel: true })
    expect(examActions({ exam: { examStatus: 'requested' }, lifecycle: imagingLifecycleFrom({ require_scheduling: true }) })).toMatchObject({ perform: false, performNeedsSchedule: true })
    expect(at('performed')).toMatchObject({ schedule: false, perform: false, write: true, submit: false, attachStudy: true })
    expect(at('draft')).toMatchObject({ write: true, submit: true })
    expect(at('verification')).toMatchObject({ verify: true, returnToDraft: true, verifyBlocked: '' })
    const own = examActions({ exam: { examStatus: 'verification', latestEntryById: 'u2' }, lifecycle: lc, canVerify: true, me: 'u2' })
    expect(own.verify).toBe(false)
    expect(own.verifyBlocked).toMatch(/Another member of imaging must verify/)
    expect(examActions({ exam: { examStatus: 'verification', latestEntryById: 'u2' }, lifecycle: imagingLifecycleFrom({ verifier_must_differ: false }), canVerify: true, me: 'u2' }).verify).toBe(true)
    expect(examActions({ exam: { examStatus: 'verification' }, lifecycle: lc, canVerify: false, me: 'u2' }).verifyBlocked).toMatch(/Your role does not verify/)
    expect(at('released', { version: 1 })).toMatchObject({ write: true, amend: true, cancel: false })
    expect(at('draft', { version: 1 })).toMatchObject({ amend: true, cancel: false })
  })

  it('checks study UIDs and turns a local time into an instant', () => {
    expect(studyUidProblem('')).toBe('')
    expect(studyUidProblem('1.2.840.113619.2.55')).toBe('')
    expect(studyUidProblem('1.2.abc')).toMatch(/digits separated by dots/)
    expect(studyUidProblem('1.' + '2'.repeat(70))).toMatch(/up to 64/)
    expect(instantFromLocal('')).toBe('')
    expect(instantFromLocal('not a date')).toBe('')
    expect(instantFromLocal('2026-12-01T09:30')).toBe(new Date('2026-12-01T09:30').toISOString())
  })

  it('reads an examination for the doctor; it is open until released or cancelled', () => {
    const s = scanFrom({ id: 's', scan_type: 'Chest X-ray', body_part: 'Chest', exam_status: 'verification', status: 'reported', priority: 'urgent', accession_no: 'RAD-1',
      viewer_url: 'https://v/1', result_version: 1, pending_amendment: true, reports: [{ entry_no: 1, findings: 'Clear.', by: 'Remi', role: 'Radiographer' }] })
    expect(s).toMatchObject({ examStatus: 'verification', priority: 'urgent', accessionNo: 'RAD-1', viewerUrl: 'https://v/1', pendingAmendment: true, version: 1 })
    expect(s.latest).toMatchObject({ findings: 'Clear.', role: 'Radiographer' })
    expect(visitResults({ imaging: [{ exam_status: 'draft' }, { exam_status: 'released' }, { exam_status: 'cancelled' }] }).pending).toBe(1)
  })
})
