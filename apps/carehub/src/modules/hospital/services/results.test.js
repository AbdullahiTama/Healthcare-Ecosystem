// Catalogues, orders, results and review (carehub_20270216): the pure rules the screens share. The flag rule mirrors
// the database's (hospital_numeric_flag, hospital_pick_range), which stays the authority.
import { describe, it, expect } from 'vitest'
import {
  catalogueFrom, searchCatalogue, pickRange, numericFlag, flagPreview, rangeLabel, resultValues, catalogueProblem, labLine, scanFrom,
  visitResults, inboxGroups, labWorklist, orderPayload, isCritical, lifecycleFrom, nextSteps, criticalAlerts, specimenFrom,
  suggestedSpecimen, commentsFrom,
} from './results'

const R = { low: 10, high: 20, critical_low: 5, critical_high: 40 }

describe('flags', () => {
  it('a value equal to a limit is inside it; below/above each limit; no range or no limits gives no flag', () => {
    expect([10, 20, 5, 40, 4.99, 40.01, 9, 21].map((v) => numericFlag(v, R))).toEqual(['normal', 'normal', 'low', 'high', 'critical_low', 'critical_high', 'low', 'high'])
    expect(numericFlag(15, null)).toBe(null)
    expect(numericFlag(15, {})).toBe(null)
    expect(numericFlag(15, { high: 20 })).toBe('normal')
    expect(isCritical('critical_low') && isCritical('critical') && !isCritical('high')).toBe(true)
  })

  it('picks the first range for the patient\'s sex and age; a specific range never applies when that is unknown', () => {
    const ranges = [{ sex: 'male', low: 1 }, { sex: 'any', age_min: 0, age_max: 12, low: 2 }, { sex: 'any', low: 3 }]
    expect(pickRange(ranges, 'male', 30).low).toBe(1)
    expect(pickRange(ranges, null, 5).low).toBe(2)
    expect(pickRange(ranges, null, null).low).toBe(3)
    expect(pickRange(ranges, 'female', 12).low).toBe(3) // up to but not including
    expect(pickRange(undefined, 'male', 1)).toBe(null)
  })

  it('previews the flag for numbers and choices; text and malformed numbers have none', () => {
    const num = { kind: 'numeric', ranges: [{ sex: 'female', low: 1, high: 2 }, { low: 10, high: 20 }] }
    expect(flagPreview(num, '1.5', { sex: 'female' })).toBe('normal')
    expect(flagPreview(num, '1.5', { sex: null })).toBe('low')
    expect(flagPreview(num, '12abc', {})).toBe(null)
    const choice = { kind: 'choice', choices: [{ value: 'Negative' }, { value: 'Positive', flag: 'abnormal' }, { value: 'Strong', flag: 'critical' }] }
    expect(['negative', 'POSITIVE', 'Strong', 'Maybe'].map((v) => flagPreview(choice, v))).toEqual(['normal', 'abnormal', 'critical', null])
    expect(flagPreview({ kind: 'text' }, 'x')).toBe(null)
  })

  it('describes a range for the screen', () => {
    expect(rangeLabel(R, 'u/L')).toBe('10–20 u/L; critical < 5 or > 40')
    expect(rangeLabel({ low: 3 })).toBe('≥ 3')
    expect(rangeLabel({ sex: 'female', age_min: 0, age_max: 12, high: 7 }, 'g')).toBe('≤ 7 g (female, age 0–12)')
    expect(rangeLabel(null)).toBe('')
  })
})

describe('entering results', () => {
  const DEF = { components: [{ code: 'a', label: 'A', kind: 'numeric' }, { code: 'b', label: 'B', kind: 'choice', choices: [{ value: 'Yes' }] }, { code: 'c', label: 'C', kind: 'text' }] }
  it('keeps the components given, numbers as numbers, and explains what is wrong', () => {
    expect(resultValues(DEF, { a: ' 12.5 ', b: 'yes', c: ' ok ' })).toEqual({ values: { a: 12.5, b: 'yes', c: 'ok' }, problem: '' })
    expect(resultValues(DEF, { a: '1' }).values).toEqual({ a: 1 })
    expect(resultValues(DEF, { a: 'high' }).problem).toBe('Enter A as a number.')
    expect(resultValues(DEF, { b: 'No' }).problem).toBe('Choose one of the answers for B.')
    expect(resultValues(DEF, {}).problem).toBe('Enter at least one result.')
  })
  it('a test not in the catalogue is one text result with an optional unit', () => {
    expect(resultValues(null, { result: ' Seen ', unit: ' ' })).toEqual({ values: { result: 'Seen' }, problem: '' })
    expect(resultValues(null, { result: 'x', unit: 'mg' }).values).toEqual({ result: 'x', unit: 'mg' })
    expect(resultValues(null, {}).problem).toBe('Enter the result.')
  })
})

describe('catalogue checks (mirror the database at approval)', () => {
  const t = (components, extra = {}) => catalogueProblem('terminology', 'lab_test.x', { name: 'Test', components, ...extra })
  it('refuses malformed tests, imaging procedures and the release setting', () => {
    expect(t([{ code: 'a', label: 'A', kind: 'text' }])).toBe('')
    expect(t([])).toMatch(/1 to 40 components/)
    expect(t([{ code: 'A!', label: 'A', kind: 'text' }])).toMatch(/Each component/)
    expect(t([{ code: 'a', label: 'A', kind: 'numeric', ranges: [{ low: 5, high: 1 }] }])).toMatch(/in order/)
    expect(t([{ code: 'a', label: 'A', kind: 'numeric', ranges: [{ low: 1, high: 5, critical_low: 2 }] }])).toMatch(/in order/)
    expect(t([{ code: 'a', label: 'A', kind: 'numeric', ranges: [{ sex: 'other' }] }])).toMatch(/sex/)
    expect(t([{ code: 'a', label: 'A', kind: 'numeric', ranges: [{ age_min: 12, age_max: 5 }] }])).toMatch(/age band/)
    expect(t([{ code: 'a', label: 'A', kind: 'choice', choices: [] }])).toMatch(/1 to 20 answers/)
    expect(t([{ code: 'a', label: 'A', kind: 'choice', choices: [{ value: 'X' }, { value: 'x' }] }])).toMatch(/different/)
    expect(t([{ code: 'a', label: 'A', kind: 'text' }, { code: 'a', label: 'B', kind: 'text' }])).toMatch(/own code/)
    expect(catalogueProblem('terminology', 'lab_test.x', { components: [{ code: 'a', label: 'A', kind: 'text' }] })).toMatch(/name/)
    expect(catalogueProblem('terminology', 'imaging.x', { name: 'CXR' })).toMatch(/modality/)
    expect(catalogueProblem('terminology', 'imaging.x', { name: 'CXR', modality: 'X-ray' })).toBe('')
    expect(catalogueProblem('workflow', 'imaging_lifecycle', { verifier_must_differ: 'yes' })).toMatch(/on or off/)
    expect(catalogueProblem('workflow', 'continuity', { reminder_hours_before: 24, missed_outreach: false })).toBe('')
    expect(catalogueProblem('workflow', 'continuity', { sms_provider: 'x' })).toMatch(/continuity settings are/)
    expect(catalogueProblem('workflow', 'continuity', { max_attempts: 50 })).toMatch(/from 1 to 10/)
    expect(catalogueProblem('workflow', 'continuity', { notify_on_booking: 'yes' })).toMatch(/on or off/)
    expect(catalogueProblem('workflow', 'imaging_lifecycle', { colour: 'blue' })).toMatch(/scheduling required/)
    expect(catalogueProblem('workflow', 'imaging_lifecycle', { verifier_roles: ['Radiologist'], require_scheduling: true })).toBe('')
    expect(catalogueProblem('workflow', 'imaging_integration', { enabled: 'on' })).toMatch(/on or off/)
    expect(catalogueProblem('workflow', 'imaging_integration', { enabled: true, system: 'RIS' })).toBe('')
    expect(catalogueProblem('workflow', 'lab_lifecycle', { require_specimen: 'yes' })).toMatch(/on or off/)
    expect(catalogueProblem('workflow', 'lab_lifecycle', { critical_ack_minutes: 2 })).toMatch(/5 to 1440/)
    expect(catalogueProblem('workflow', 'lab_lifecycle', { validator_roles: [''] })).toMatch(/Roles/)
    expect(catalogueProblem('workflow', 'lab_lifecycle', { require_acceptance: true, critical_ack_minutes: 15, validator_roles: ['Lab Scientist'] })).toBe('')
  })
})

describe('reading the database\'s answers', () => {
  it('splits and searches the catalogue', () => {
    const c = catalogueFrom([{ key: 'lab_test.g', kind: 'lab', name: 'Glucose test', definition: { name: 'Glucose test' } },
      { key: 'imaging.cxr', kind: 'imaging', name: 'Chest X-ray', definition: {} }, { key: 'x' }, null])
    expect(c.lab.map((x) => x.key)).toEqual(['lab_test.g'])
    expect(c.imaging.map((x) => x.name)).toEqual(['Chest X-ray'])
    expect(searchCatalogue(c.lab, 'GLU').length).toBe(1)
    expect(searchCatalogue(c.lab, ' ')).toEqual([])
  })

  it('reads a lab line: latest and earlier entries, amendment, acknowledgement of the current version', () => {
    const l = labLine({ id: 'i', test_name: 'G', status: 'released', critical: true, result_version: 2, catalogued: true,
      entries: [{ entry_no: 2, reason: 'Repeat', values: [{ code: 'g', label: 'G', kind: 'numeric', value_numeric: 45, flag: 'critical_high' }] },
        { entry_no: 1, values: [{ code: 'g', kind: 'numeric', value_numeric: 12 }] }],
      acknowledgements: [{ version: 1, by: 'Dr' }] })
    expect(l.latest.values[0]).toMatchObject({ value: '45', flag: 'critical_high' })
    expect(l.earlier).toHaveLength(1)
    expect(l.amended).toBe(true)
    expect(l.acknowledged).toBe(false)
    expect(labLine({ status: 'released', result_version: 1, acknowledgements: [{ version: 1 }] }).acknowledged).toBe(true)
  })

  it('reads a scan and a visit\'s results, counting what is still open', () => {
    const s = scanFrom({ id: 's', scan_type: 'CXR', body_part: 'Chest', status: 'completed', result_version: 1, reports: [{ entry_no: 1, findings: 'F', impression: 'I' }] })
    expect(s).toMatchObject({ name: 'CXR · Chest', latest: { findings: 'F', impression: 'I' } })
    const v = visitResults({ lab: [{ status: 'requested' }, { status: 'released' }, { status: 'cancelled' }], imaging: [{ status: 'reported' }] })
    expect(v.pending).toBe(2)
    expect(visitResults(null)).toEqual({ lab: [], imaging: [], pending: 0 })
  })

  it('groups the inbox by patient, critical first', () => {
    const g = inboxGroups([
      { subject_type: 'lab_item', subject_id: 'a', patient_id: 'p2', patient_name: 'B', name: 'X' },
      { subject_type: 'lab_item', subject_id: 'b', patient_id: 'p1', patient_name: 'A', name: 'Y', critical: true },
      { subject_type: 'imaging', subject_id: 'c', patient_id: 'p2', patient_name: 'B', name: 'Z' }, null,
    ])
    expect(g.map((x) => [x.patientName, x.items.length, x.critical])).toEqual([['A', 1, true], ['B', 2, false]])
  })

  it('sorts the lab worklist into the queues', () => {
    const rows = [
      { id: 1, items: [{ status: 'requested' }, { status: 'collected', specimen_status: 'collected' }] },
      { id: 2, items: [{ status: 'collected', specimen_status: 'received' }, { status: 'completed' }] },
      { id: 3, items: [{ status: 'validated' }, { status: 'processing' }] },
      { id: 4, items: [{ status: 'reviewed' }, { status: 'cancelled' }] },
    ]
    expect(['pending', 'specimens', 'processing', 'validation', 'release', 'done'].map((v) => labWorklist(rows, v).map((r) => r.id)))
      .toEqual([[1], [1], [2, 3], [2], [3], [4]])
  })

  it('reads the hospital\'s workflow with its defaults, and the next steps for a line', () => {
    expect(lifecycleFrom(null)).toMatchObject({ requireAcceptance: false, requireSpecimen: true, processingStep: false, releaseOnValidation: false, validatorRoles: [], criticalAckMinutes: null })
    const lc = lifecycleFrom({ require_acceptance: true, processing_step: true, critical_ack_minutes: 15, validator_roles: ['Lab Scientist', ' '] })
    expect(lc).toMatchObject({ requireAcceptance: true, processingStep: true, criticalAckMinutes: 15, validatorRoles: ['Lab Scientist'] })
    const received = { status: 'received' }
    expect(nextSteps({ status: 'requested' }, lc)).toMatchObject({ accept: true, collect: false, enter: false, cancel: true })
    expect(nextSteps({ status: 'requested' }, lifecycleFrom())).toMatchObject({ accept: false, collect: true, enter: false })
    expect(nextSteps({ status: 'requested' }, lifecycleFrom({ require_specimen: false }))).toMatchObject({ collect: true, enter: true })
    expect(nextSteps({ status: 'collected', specimen: received }, lc)).toMatchObject({ process: true, enter: false })
    expect(nextSteps({ status: 'collected', specimen: received }, lifecycleFrom())).toMatchObject({ process: false, enter: true })
    expect(nextSteps({ status: 'collected', specimen: { status: 'collected' } }, lifecycleFrom())).toMatchObject({ enter: false })
    expect(nextSteps({ status: 'completed' }, lc)).toMatchObject({ validate: true, change: true, release: false })
    expect(nextSteps({ status: 'validated' }, lc)).toMatchObject({ release: true, change: true })
    expect(nextSteps({ status: 'released', version: 1 }, lc)).toMatchObject({ amend: true, cancel: false })
    expect(nextSteps({ status: 'completed', version: 1 }, lc)).toMatchObject({ cancel: false })
  })

  it('reads critical alerts, specimens, and suggests the specimen type', () => {
    expect(criticalAlerts([{ id: 'a', patient_name: 'A', test_name: 'G', status: 'escalated', level: 2, overdue: true, mine: true, events: [{ event: 'notified' }] }, null])[0])
      .toMatchObject({ test: 'G', level: 2, overdue: true, mine: true, events: [{ event: 'notified' }] })
    expect(specimenFrom({ id: 's', accession_no: 'S1', specimen_type: 'Blood', status: 'rejected', rejection_reason: 'Clotted' })).toMatchObject({ accession: 'S1', type: 'Blood', rejectionReason: 'Clotted' })
    expect(suggestedSpecimen([{ definition: { specimen: 'Blood' } }, { definition: { specimen: 'Blood' } }])).toBe('Blood')
    expect(suggestedSpecimen([{ definition: { specimen: 'Blood' } }, { definition: { specimen: 'Urine' } }])).toBe('')
    expect(commentsFrom({ components: [{ code: 'a' }, { code: 'b' }] }, { a: ' x ', b: ' ', z: 'y' })).toEqual({ a: 'x' })
    expect(commentsFrom(null, { result: 'ok' })).toEqual({ result: 'ok' })
  })

  it('builds an order: catalogue entries by key, others by name or scan type', () => {
    expect(orderPayload({ tests: [{ key: 'lab_test.g', name: 'G' }, { name: ' Smear ' }, { name: '' }],
      scans: [{ key: 'imaging.cxr', clinical_info: ' Cough ' }, { scan_type: 'USS', body_part: 'Abdomen' }, { key: null }], priority: 'urgent' }))
      .toEqual({ lab: { tests: [{ key: 'lab_test.g' }, { name: 'Smear' }], priority: 'urgent', notes: '' },
        imaging: [{ key: 'imaging.cxr', clinical_info: 'Cough' }, { scan_type: 'USS', body_part: 'Abdomen', clinical_info: '' }] })
  })
})
