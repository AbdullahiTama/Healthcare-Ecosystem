import { useCallback, useEffect, useState } from 'react'
import { Button, ErrorState, Input, Loading, Pill, Select, Textarea } from '../../../components/ui'
import { pvRepository } from '../repositories/pharmacovigilance'
import { sourceBadge } from '../pvWorkflow'
import { Panel, Problem, failure, fmtDay, fmtTime, linkButton, muted, strong } from './ui'

const useLoaded = (fetcher) => {
  const [data, setData] = useState(undefined)
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    setError('')
    try { setData(await fetcher()) } catch (e) { console.warn('[pv-review]', e?.message || e); setError('This could not be loaded.'); setData(undefined) }
  }, [fetcher])
  useEffect(() => { load() }, [load])
  return { data, error, load }
}

const ACTIONS = { reviewed: 'Reviewed', escalated: 'Escalated', information_requested: 'More information requested', no_further_action: 'No further action' }

// What a reviewer decided about a case, and when to come back to it. It changes nothing else: not the report, its routing
// or its regulatory status. businessId null = the platform's review.
export function CaseReviews({ reportId, businessId = null, repository = pvRepository, onChanged }) {
  const fetcher = useCallback(() => repository.getCaseReviews(reportId, businessId), [repository, reportId, businessId])
  const { data, error, load } = useLoaded(fetcher)
  const [form, setForm] = useState({ action: 'reviewed', note: '', remindOn: '' })
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  async function save() {
    if (!form.note.trim()) { setProblem('Write what you decided and why.'); return }
    setBusy(true); setProblem('')
    try {
      await repository.recordCaseReview({ reportId, businessId, ...form, note: form.note.trim() })
      setForm({ action: 'reviewed', note: '', remindOn: '' })
      await load(); onChanged?.()
    } catch (e) { setProblem(failure(e, 'The review could not be saved. Try again.')) }
    setBusy(false)
  }
  if (data === null) return null
  return (
    <Panel title="PV review" sub="Decisions are kept as they were written. They are internal, and are not a report to a regulator.">
      {error ? <ErrorState message={error} onRetry={load} /> : data === undefined ? <Loading text="Loading the reviews…" /> : (
        <>
          {data.length === 0 ? <p style={muted}>No one has reviewed this case yet.</p> : (
            <ul style={{ listStyle: 'none', margin: '0 0 12px', padding: 0 }}>
              {data.map((r) => (
                <li key={r.review_id} style={{ padding: '6px 0' }}>
                  <p style={strong}>{ACTIONS[r.action] || r.action}</p>
                  <p style={{ ...muted, color: 'var(--fg)' }}>{r.note}</p>
                  <p style={muted}>{r.reviewer_name || 'Reviewer'} · {fmtTime(r.created_at)}{r.remind_on ? ` · Reminder ${fmtDay(r.remind_on)}` : ''}</p>
                </li>
              ))}
            </ul>
          )}
          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
            <Select label="Decision" value={form.action} onChange={(v) => setForm({ ...form, action: v || 'reviewed' })} options={Object.entries(ACTIONS).map(([value, label]) => ({ value, label }))} />
            <Input label="Remind me on (optional)" type="date" value={form.remindOn} onChange={(v) => setForm({ ...form, remindOn: v })} />
            <div style={{ gridColumn: '1 / -1' }}><Textarea label="Note" rows={2} maxLength={2000} value={form.note} onChange={(v) => setForm({ ...form, note: v })} required /></div>
          </div>
          <Problem>{problem}</Problem>
          <div style={{ marginTop: 10 }}><Button variant="secondary" size="md" onClick={save} loading={busy} loadingText="Saving…">Record review</Button></div>
        </>
      )}
    </Panel>
  )
}

const DECISIONS = { confirmed: { label: 'Confirmed duplicate', type: 'red' }, dismissed: { label: 'Not a duplicate', type: 'gray' }, investigate: { label: 'Being investigated', type: 'amber' } }

function DuplicateRow({ row, report, businessId, repository, onOpen, onDone }) {
  const [decision, setDecision] = useState(null)
  const [reason, setReason] = useState('')
  const [primary, setPrimary] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const root = report.follow_up_of_report_id || report.report_id
  async function save() {
    if (!reason.trim()) { setProblem('Give the reason for your decision.'); return }
    if (decision === 'confirmed' && !primary) { setProblem('Choose which report is the primary case.'); return }
    setBusy(true); setProblem('')
    try {
      await repository.reviewDuplicate({ reportId: root, otherReportId: row.report_id, decision, reason: reason.trim(), primaryReportId: decision === 'confirmed' ? primary : null, businessId })
      await onDone()
    } catch (e) { setProblem(failure(e, 'The decision could not be saved. Try again.')); setBusy(false) }
  }
  const number = row.report_number || 'Unnumbered report'
  return (
    <li style={{ padding: '10px 0', borderTop: '1px solid var(--border)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {onOpen ? <button type="button" style={{ ...linkButton, fontSize: 13 }} onClick={() => onOpen(row.report_id)}>{number}</button> : <p style={strong}>{number}</p>}
        {row.decision ? <Pill {...DECISIONS[row.decision]} /> : <Pill label={row.likely ? 'Strong resemblance' : 'Some resemblance'} type={row.likely ? 'amber' : 'gray'} />}
      </div>
      <p style={muted}>{[row.products, row.reactions].filter(Boolean).join(' · ')} · {sourceBadge(row.report_source).label} · {fmtDay(row.created_at)}</p>
      {row.reasons.length > 0 && <p style={{ ...muted, color: 'var(--fg)' }}>Why it is shown: {row.reasons.join('; ').toLowerCase()}.</p>}
      {row.decision && <p style={muted}>Decision: {row.decision_reason}{row.primary_report_id ? ` Primary case: ${row.primary_report_id === row.report_id ? number : 'this one'}.` : ''} ({fmtDay(row.decided_at)})</p>}
      {decision ? (
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <p style={strong}>{DECISIONS[decision].label}</p>
          {decision === 'confirmed' && <Select label="Primary case" value={primary} onChange={setPrimary} required options={[{ value: root, label: `${report.report_number || 'This report'} (this one)` }, { value: row.report_id, label: number }]} helperText="Both reports are kept. The other one points to the primary." />}
          <Textarea label="Reason" rows={2} maxLength={1000} value={reason} onChange={setReason} required />
          <Problem>{problem}</Problem>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button variant="primary" size="sm" onClick={save} loading={busy} loadingText="Saving…">Save decision</Button>
            <Button variant="ghost" size="sm" onClick={() => { setDecision(null); setProblem('') }} disabled={busy}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
          <Button variant="ghost" size="sm" onClick={() => setDecision('confirmed')}>Same event</Button>
          <Button variant="ghost" size="sm" onClick={() => setDecision('dismissed')}>Different event</Button>
          <Button variant="ghost" size="sm" onClick={() => setDecision('investigate')}>Investigate</Button>
        </div>
      )}
    </li>
  )
}

export function DuplicateReview({ report, businessId = null, repository = pvRepository, onOpen, onChanged }) {
  const fetcher = useCallback(() => repository.findDuplicates(report.report_id, businessId), [repository, report.report_id, businessId])
  const { data, error, load } = useLoaded(fetcher)
  if (data === null) return null
  return (
    <Panel title="Possible duplicates" sub="Reports that may describe the same event. Nothing is merged or deleted: a reviewer decides, and the decision is kept.">
      {error ? <ErrorState message={error} onRetry={load} /> : data === undefined ? <Loading text="Comparing reports…" /> : data.length === 0 ? <p style={muted}>No other report resembles this one closely enough.</p> : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {data.map((row) => <DuplicateRow key={`${row.report_id}-${row.decided_at || ''}`} row={row} report={report} businessId={businessId} repository={repository} onOpen={onOpen} onDone={async () => { await load(); onChanged?.() }} />)}
        </ul>
      )}
    </Panel>
  )
}

function TermPicker({ target, rowId, dictionary, repository, onDone }) {
  const [query, setQuery] = useState('')
  const [terms, setTerms] = useState(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  async function search() {
    setProblem(''); setBusy(true)
    try { setTerms((await repository.searchTerms(dictionary, query))?.terms || []) } catch (e) { setProblem(failure(e, 'The search failed. Try again.')) }
    setBusy(false)
  }
  async function pick(code) {
    setProblem(''); setBusy(true)
    try { await repository.codeTerm({ target, rowId, dictionary, code }); setTerms(null); setQuery(''); await onDone() } catch (e) { setProblem(failure(e, 'The code could not be saved. Try again.')) }
    setBusy(false)
  }
  return (
    <div style={{ marginTop: 6 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <Input label="Find a term" value={query} onChange={setQuery} style={{ flex: '1 1 180px' }} />
        <Button variant="secondary" size="sm" onClick={search} disabled={busy || query.trim().length < 2}>Search</Button>
      </div>
      {terms && (terms.length === 0 ? <p style={muted}>No term matches.</p> : (
        <ul style={{ listStyle: 'none', padding: 0, margin: '6px 0 0' }}>
          {terms.map((t) => <li key={t.code}><button type="button" style={{ ...linkButton, fontSize: 12.5 }} disabled={busy} onClick={() => pick(t.code)}>{t.term}{t.level ? ` (${t.level})` : ''}, {t.code}</button></li>)}
        </ul>
      ))}
      <Problem>{problem}</Problem>
    </div>
  )
}

// Coding with a licensed dictionary, for platform reviewers. Without one it says so and offers nothing.
export function TermCoding({ report, products = [], reactions = [], repository = pvRepository }) {
  const fetcher = useCallback(async () => {
    const [status, codings] = await Promise.all([repository.getTerminologyStatus(), repository.getCodings(report.report_id)])
    return status && { status, codings: codings || [] }
  }, [repository, report.report_id])
  const { data, error, load } = useLoaded(fetcher)
  if (data === null) return null
  const section = (dictionary, name, target, rows) => {
    const s = data.status[dictionary]
    const ready = s?.enabled && s?.version
    return (
      <div key={dictionary}>
        <p style={strong}>{name}{ready ? ` ${s.version}` : ''}</p>
        {!ready && <p style={muted}>Not available: no licensed release is loaded. The reporter’s own words are kept and used.</p>}
        {rows.map(({ id, words }) => {
          const coded = data.codings.find((c) => c.row_id === id && c.dictionary === dictionary)
          if (!ready && !coded) return null
          return (
            <div key={id} style={{ padding: '6px 0' }}>
              <p style={muted}>Reported as “{words}”{coded ? <>. Coded as <strong style={{ color: 'var(--fg)' }}>{coded.term} ({coded.code})</strong>, {name} {coded.dictionary_version}, {fmtDay(coded.created_at)}</> : '. Not coded'}</p>
              {ready && <TermPicker target={target} rowId={id} dictionary={dictionary} repository={repository} onDone={load} />}
            </div>
          )
        })}
      </div>
    )
  }
  return (
    <Panel title="Medical coding">
      {error ? <ErrorState message={error} onRetry={load} /> : data === undefined ? <Loading text="Checking the dictionaries…" /> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {section('meddra', 'MedDRA', 'reaction', reactions.map((r) => ({ id: r.reaction_id, words: r.reaction_description })))}
          {section('whodrug', 'WHODrug', 'product', products.map((p) => ({ id: p.product_id, words: p.product_brand_name })))}
        </div>
      )}
    </Panel>
  )
}
