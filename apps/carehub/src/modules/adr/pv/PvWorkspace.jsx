import { useCallback, useEffect, useMemo, useState } from 'react'
import { Card, Empty, ErrorState, GhostBtn, Loading, Pill } from '../../../components/ui'
import { regulatoryStatusInfo, seriousnessLabel } from '@care-ecosystem/shared-pharmacovigilance'
import { pvRepository } from '../repositories/pharmacovigilance'
import { ADR_FORM } from '../formEngine'
import { QUEUES, pvFigures, queueCases, readCaseFact } from '../pvFacts'
import { QUALIFICATION_LABELS, REACTION_OUTCOME_LABELS } from '../types'
import { SMALL_GROUP_THRESHOLD } from '../analytics'
import { sourceBadge } from '../pvWorkflow'
import { Panel, fmtDay, linkButton, muted, strong } from './ui'

const PAGE = 50
const REVIEW = { reviewed: 'Reviewed', escalated: 'Escalated', information_requested: 'Information requested', no_further_action: 'No further action' }
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

function useCaseFacts(businessId, repository) {
  const [facts, setFacts] = useState(undefined)
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    setError('')
    try { const rows = await repository.getCaseFacts(businessId); setFacts(rows && rows.map(readCaseFact)) } catch (e) {
      console.error('[pv] case facts failed', e); setError('The cases could not be loaded.'); setFacts(undefined)
    }
  }, [repository, businessId])
  useEffect(() => { load() }, [load])
  return { facts, error, load }
}

function Frame({ state, children }) {
  if (state.error) return <ErrorState message={state.error} onRetry={state.load} />
  if (state.facts === undefined) return <Loading text="Loading the cases…" />
  if (state.facts === null) return <Card style={{ padding: 28 }}><Empty message="This view opens once its database update is applied." /></Card>
  return children
}

function CaseRow({ f, platform, onOpen }) {
  const reg = regulatoryStatusInfo(f.regulatoryStatus)
  const facts = [
    platform && (f.facility || 'Public reporter'), sourceBadge(f.report_source).label, `Submitted ${fmtDay(f.submitted_at || f.created_at)}`,
    f.follow_ups > 0 && plural(f.follow_ups, 'follow-up', 'follow-ups'),
    platform && (f.routes?.total ? (f.routes.unmatched ? 'Company not identified' : f.routes.routed ? 'Routed to company' : 'Routing in review') : 'No company selected'),
    f.review && `${REVIEW[f.review.action]} ${fmtDay(f.review.created_at)}`, f.review?.remind_on && `Reminder ${fmtDay(f.review.remind_on)}`,
    platform && f.coded > 0 && `${plural(f.coded, 'reaction', 'reactions')} coded`,
  ].filter(Boolean)
  return (
    <li>
      <Card style={{ padding: '12px 14px' }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" onClick={() => onOpen(f.report_id)} style={{ ...linkButton, fontSize: 14 }}>{f.report_number || 'Unnumbered report'}</button>
          <Pill label={seriousnessLabel(f.serious)} type={f.serious === true ? 'red' : f.serious === null ? 'amber' : 'gray'} />
          <Pill label={ADR_FORM.getStatusLabel(f.status)} type="gray" />
          {f.duplicates > 0 && <Pill label={plural(f.duplicates, 'possible duplicate', 'possible duplicates')} type="amber" />}
          {f.primary_report_id && <Pill label="Duplicate of another case" type="gray" />}
        </div>
        <p style={{ ...strong, marginTop: 6 }}>{(f.products || []).join(', ') || 'No medicine recorded'}</p>
        <p style={{ ...muted, color: 'var(--fg)' }}>{(f.reactions || []).map((r) => r.reaction_description).join('; ') || 'No reaction recorded'}</p>
        <p style={muted}>{facts.join(' · ')}</p>
        <p style={muted}>NAFDAC: <strong style={{ color: 'var(--fg)' }}>{reg.label}</strong></p>
        {(f.missing || []).length > 0 && <p style={muted}>Outstanding: {f.missing.join(', ')}</p>}
      </Card>
    </li>
  )
}

// The review queues. businessId null = the platform's view of every case; otherwise the cases routed to that company.
export function PvReviewQueue({ businessId = null, repository = pvRepository, onOpen, version = 0 }) {
  const state = useCaseFacts(businessId, repository)
  const { facts, load } = state
  const platform = businessId === null
  const [queue, setQueue] = useState('serious_review')
  const [limit, setLimit] = useState(PAGE)
  useEffect(() => { if (version) load() }, [version, load])
  const queues = QUEUES.filter((q) => platform || !q.platformOnly)
  const list = useMemo(() => queueCases(facts, queue), [facts, queue])
  const current = queues.find((q) => q.id === queue)
  return (
    <Frame state={state}>
      <div role="group" aria-label="Review queues" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {queues.map((q) => {
          const on = q.id === queue
          return (
            <button key={q.id} type="button" aria-pressed={on} onClick={() => { setQueue(q.id); setLimit(PAGE) }}
              style={{ padding: '8px 12px', minHeight: 36, borderRadius: 999, border: `1px solid ${on ? 'var(--teal)' : 'var(--border)'}`, background: on ? 'var(--teal-mist)' : 'var(--panel)', color: 'var(--fg)', fontFamily: 'inherit', fontSize: 12.5, fontWeight: on ? 800 : 600, cursor: 'pointer' }}>
              {q.label} ({queueCases(facts, q.id).length})
            </button>
          )
        })}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
        <p style={muted} aria-live="polite">{plural(list.length, 'case', 'cases')}{current?.hint ? `. ${current.hint}` : ''}</p>
        <GhostBtn onClick={load}>Refresh</GhostBtn>
      </div>
      {list.length === 0 ? <Card style={{ padding: 28 }}><Empty message={(facts || []).length === 0 ? 'No submitted cases yet.' : 'No case in this queue.'} /></Card> : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {list.slice(0, limit).map((f) => <CaseRow key={f.report_id} f={f} platform={platform} onOpen={onOpen} />)}
        </ul>
      )}
      {list.length > limit && <div style={{ marginTop: 10 }}><GhostBtn onClick={() => setLimit(limit + PAGE)}>Show more ({list.length - limit} left)</GhostBtn></div>}
    </Frame>
  )
}

function Bars({ title, rows, total, name = (x) => x }) {
  if (!rows.length) return null
  return (
    <Panel title={title}>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {rows.map((r) => (
          <li key={r.label} style={{ fontSize: 12.5 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span style={{ overflowWrap: 'anywhere' }}>{name(r.label)}</span><strong>{r.count === null ? `Fewer than ${SMALL_GROUP_THRESHOLD}` : r.count}</strong></div>
            {r.count !== null && <div aria-hidden="true" style={{ height: 5, borderRadius: 3, background: 'var(--hairline)', marginTop: 3 }}><div style={{ height: 5, borderRadius: 3, background: 'var(--teal)', width: `${Math.max(2, Math.round((r.count / Math.max(total, 1)) * 100))}%` }} /></div>}
          </li>
        ))}
      </ul>
    </Panel>
  )
}

export function PvFigures({ businessId = null, repository = pvRepository }) {
  const state = useCaseFacts(businessId, repository)
  const platform = businessId === null
  const f = useMemo(() => pvFigures(state.facts, { suppressSmall: !platform }), [state.facts, platform])
  const pct = (r) => (r ? `${Math.round(r.value * 100)}%` : 'No verified response yet')
  const time = (r) => (r ? `${r.value < 10 ? r.value.toFixed(1) : Math.round(r.value)} days` : 'No data yet')
  const figures = [
    ['Cases', f.total], ['Serious', f.serious], ['Not serious', f.notSerious], ['Seriousness not established', f.notEstablished],
    ['Follow-up required', f.followUpRequired], ['Incomplete', f.incomplete], ['Possible duplicates', f.possibleDuplicates],
    platform && ['Routed to a company', f.routed], ['NAFDAC channel opened', f.handoffOpened], ['Acknowledged by the regulator (verified)', f.acknowledged],
    ['Confirmed as submitted to NAFDAC', f.confirmed], platform && ['Waiting to be submitted', f.waiting], platform && ['Submission failed or not confirmed', f.notConfirmed],
    platform && ['Confirmed, of finished submissions', f.confirmedRate ? pct(f.confirmedRate) : 'No submission yet'],
    ['Average time to first review', time(f.daysToReview)], ['Average time to answer a follow-up request', time(f.daysToFollowUp)],
    ['Rejected, of verified responses', pct(f.rejectionRate)], ['Taken to NAFDAC again after a rejection', f.resubmissionRate ? pct(f.resubmissionRate) : 'No rejection recorded'],
  ].filter(Boolean)
  return (
    <Frame state={state}>
      <Card style={{ padding: '12px 14px', marginBottom: 12 }}>
        <p style={{ ...muted, color: 'var(--fg)' }}>
          {platform ? 'All cases on the platform.' : 'Cases routed to your company only.'} These are counts of reports of suspected reactions. They do not show how often a reaction happens, or that a medicine caused it.
          {f.duplicatesLeftOut > 0 ? ` ${plural(f.duplicatesLeftOut, 'confirmed duplicate is', 'confirmed duplicates are')} counted with the primary case.` : ''}
        </p>
      </Card>
      <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 8, margin: '0 0 12px' }}>
        {figures.map(([label, value]) => (
          <Card key={label} style={{ padding: '10px 12px' }}>
            <dt style={{ fontSize: 12, color: 'var(--muted)' }}>{label}</dt>
            <dd style={{ margin: 0, fontSize: typeof value === 'number' ? 22 : 14, fontWeight: 800, color: 'var(--fg)' }}>{value}</dd>
          </Card>
        ))}
      </dl>
      {f.total > 0 && (
        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
          <Bars title="Most reported medicines" rows={f.byMedicine} total={f.total} />
          <Bars title="Most reported reactions" rows={f.byReaction} total={f.total} />
          <Bars title="Reaction outcomes" rows={f.byOutcome} total={f.byOutcome.reduce((n, r) => n + (r.count || 0), 0)} name={(o) => REACTION_OUTCOME_LABELS[o] || o} />
          <Bars title="Reports by month" rows={f.byMonth} total={f.total} name={(m) => new Date(`${m}-01T12:00:00`).toLocaleDateString('en-NG', { month: 'long', year: 'numeric' })} />
          <Bars title="Report source" rows={f.bySource} total={f.total} name={(s) => sourceBadge(s).label} />
          <Bars title="Reporter qualification" rows={f.byQualification} total={f.total} name={(q) => QUALIFICATION_LABELS[q] || q} />
          <Bars title="Reporting facility" rows={f.byFacility} total={f.total} />
        </div>
      )}
    </Frame>
  )
}
