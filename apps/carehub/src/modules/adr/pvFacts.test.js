import { describe, it, expect } from 'vitest'
import { QUEUES, pvFigures, queueCases, readCaseFact } from './pvFacts'

const NOW = new Date('2026-12-29T12:00:00Z')
const FLAGS = { seriousness_death: false, seriousness_life_threatening: false, seriousness_hospitalization: false, seriousness_disability: false, seriousness_congenital_anomaly: false, seriousness_other_medically_important: false }
const fact = (over = {}) => readCaseFact({
  report_id: 'r', report_number: 'ADR-2026-000001', created_at: '2026-12-01T00:00:00Z', submitted_at: '2026-12-01T00:00:00Z', status: 'submitted', report_source: 'public',
  products: ['Ampiclox'], reactions: [{ reaction_description: 'Rash', ...FLAGS, seriousness_unknown: [] }], missing: [], follow_ups: 0, routes: { total: 1, routed: 1, unmatched: 0, pending: 0 },
  regulatory: [], duplicates: 0, primary_report_id: null, first_review_at: null, review: null, questions: [], ...over,
})
const withFlag = (over) => [{ reaction_description: 'Rash', ...FLAGS, seriousness_unknown: [], ...over }]
const ids = (facts, q) => queueCases(facts, q, NOW).map((f) => f.report_id)

describe('review queues', () => {
  it('put each case where it needs attention', () => {
    const facts = [
      fact({ report_id: 'plain', first_review_at: '2026-12-02T00:00:00Z' }),
      fact({ report_id: 'new', submitted_at: '2026-12-27T00:00:00Z' }),
      fact({ report_id: 'serious', reactions: withFlag({ seriousness_death: true }) }),
      fact({ report_id: 'unsure', reactions: withFlag({ seriousness_unknown: ['death'] }) }),
      fact({ report_id: 'incomplete', missing: ['Severity'] }),
      fact({ report_id: 'unmatched', routes: { total: 1, routed: 0, unmatched: 1, pending: 0 } }),
      fact({ report_id: 'asked', questions: [{ asked_at: '2026-12-02T00:00:00Z', open: true }] }),
      fact({ report_id: 'due', first_review_at: '2026-12-02T00:00:00Z', review: { action: 'reviewed', remind_on: '2026-12-29', created_at: '2026-12-02T00:00:00Z' } }),
      fact({ report_id: 'later', first_review_at: '2026-12-02T00:00:00Z', review: { action: 'reviewed', remind_on: '2027-01-05', created_at: '2026-12-02T00:00:00Z' } }),
    ]
    expect(ids(facts, 'new')).toEqual(['new'])
    expect(ids(facts, 'serious')).toEqual(['serious'])
    expect(ids(facts, 'serious_review')).toEqual(['serious', 'unsure']) // an open answer still waits for a person
    expect(ids(facts, 'incomplete')).toEqual(['incomplete'])
    expect(ids(facts, 'unmatched')).toEqual(['unmatched'])
    expect(ids(facts, 'follow_up')).toEqual(['asked'])
    expect(ids(facts, 'reminders')).toEqual(['due'])
    expect(ids(facts, 'all')).toHaveLength(facts.length)
  })
  it('only verified states count as submitted or accepted', () => {
    const at = (status) => fact({ report_id: status, regulatory: [{ destination: 'a', status, version: 1, handoff_opened_at: '2026-12-02T00:00:00Z' }] })
    const facts = [at('handoff_opened'), at('reporter_confirmed'), at('submitted'), at('accepted'), at('rejected'), fact({ report_id: 'none' })]
    expect(ids(facts, 'verified')).toEqual(['submitted', 'accepted'])
    expect(ids(facts, 'rejected')).toEqual(['rejected'])
    expect(ids(facts, 'not_reported')).toEqual(['none'])
  })
  it('has one id per queue', () => expect(new Set(QUEUES.map((q) => q.id)).size).toBe(QUEUES.length))
})

describe('figures', () => {
  it('count reports, keep "not established" apart, and count a confirmed duplicate once', () => {
    const f = pvFigures([
      fact({ reactions: withFlag({ seriousness_hospitalization: true }) }), fact(), fact({ reactions: withFlag({ seriousness_unknown: ['death'] }) }),
      fact({ report_id: 'dup', primary_report_id: 'r' }),
    ])
    expect(f).toMatchObject({ total: 3, duplicatesLeftOut: 1, serious: 1, notSerious: 1, notEstablished: 1 })
  })
  it('average only what happened, and give no rate without a verified response', () => {
    const f = pvFigures([fact({ first_review_at: '2026-12-03T00:00:00Z' }), fact(), fact({ regulatory: [{ destination: 'a', status: 'reporter_confirmed', version: 1, handoff_opened_at: 'x' }] })])
    expect(f.daysToReview).toEqual({ value: 2, n: 1 })
    expect(f.daysToFollowUp).toBeNull()
    expect(f.rejectionRate).toBeNull()
    expect(f).toMatchObject({ handoffOpened: 1, acknowledged: 0 })
  })
  it('rejected and sent again', () => {
    const rejected = { destination: 'a', status: 'rejected', version: 1, transmitted_at: '2026-12-02T00:00:00Z', acknowledged_at: '2026-12-03T00:00:00Z' }
    const f = pvFigures([fact({ regulatory: [rejected, { ...rejected, status: 'accepted', version: 2 }] }), fact({ regulatory: [rejected] })])
    expect(f.rejectionRate.value).toBeCloseTo(2 / 3)
    expect(f.resubmissionRate).toEqual({ value: 0.5, n: 2 })
    expect(f.acknowledged).toBe(1)
  })
  it('hides small groups from companies', () => {
    const facts = [fact(), fact(), fact(), fact(), fact(), fact({ products: ['Rare'] })]
    expect(pvFigures(facts, { suppressSmall: true }).byMedicine).toEqual([{ label: 'Ampiclox', count: 5 }, { label: 'Rare', count: null }])
    expect(pvFigures(facts).byMedicine[1].count).toBe(1)
  })
})
