import { useCallback, useEffect, useMemo, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Button, Input, Loading, Textarea } from '../../../components/ui'
import { NAFDAC_PORTAL_URL, entrySheet, mapToNafdac } from '@care-ecosystem/shared-pharmacovigilance'
import { pvRepository } from '../repositories/pharmacovigilance'
import { problemText, submissionActions, submissionTimeline, statusOf } from './nafdacSubmissions'
import { Panel, Problem, failure, fmtTime, linkButton, muted, strong } from './ui'

const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)
const RESULT = { submitted: 'Submitted: the form confirmed it', failed: 'Failed', retry: 'Stopped, to be tried again', requires_attention: 'Stopped, for a person to look at', unconfirmed: 'No confirmation seen' }
const block = { borderTop: '1px solid var(--border)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }

// One report's way to NAFDAC, for a platform administrator: its answers in the order of NAFDAC's form, what may be done
// now, each attempt, and what happened. Nothing is recorded as submitted without the confirmation somebody saw.
export default function SubmissionPanel({ bundle, repository = pvRepository, onChanged, openTab = (url) => window.open(url, '_blank', 'noopener,noreferrer') }) {
  const { report } = bundle
  const [state, setState] = useState(null)
  const [error, setError] = useState('')
  const [form, setForm] = useState(null) // 'queue' | 'record' | 'acknowledge' | 'check'
  const [values, setValues] = useState({})
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const [flags, submissions, history] = await Promise.all([repository.getFlags(), repository.getRegulatoryStatus([report.report_id]), repository.getSubmissionHistory(report.report_id)])
      setState({ flags, submissions, history })
    } catch (e) {
      console.error('[pv] submission history failed', e?.message || e)
      setError(failure(e, 'The submission history could not be loaded.')); setState({ failed: true })
    }
  }, [repository, report.report_id])
  useEffect(() => { load() }, [load])

  const mapping = useMemo(() => mapToNafdac(bundle), [bundle])
  const title = 'Submission to NAFDAC'
  if (!state) return <Panel title={title}><Loading text="Loading the submission history…" /></Panel>
  if (state.failed) return <Panel title={title}><Problem>{error}</Problem><p><button type="button" style={linkButton} onClick={() => { setError(''); setState(null); load() }}>Try again</button></p></Panel>
  // Before its database update, or for a draft, there is nothing to manage.
  if (!state.history || !report.gate_validated_at) return null

  const can = submissionActions(state.submissions, state.flags)
  const mayBeReported = state.history.may_be_reported
  const show = (name) => { setForm(name); setValues({ on: today() }); setError('') }
  const set = (key) => (v) => setValues((x) => ({ ...x, [key]: v }))

  async function run(action, fallback) {
    setBusy(true); setError('')
    try { await action(); setForm(null); await load(); onChanged?.() } catch (e) { setError(failure(e, fallback)) }
    setBusy(false)
  }
  const save = {
    queue: () => {
      if (mayBeReported && !values.reason?.trim()) { setError('Say why it should be sent although NAFDAC may already have it.'); return }
      run(() => repository.queueSubmission(report.report_id, values.reason), 'The report could not be queued. Try again.')
    },
    record: () => {
      if (!values.evidence?.trim()) { setError('Describe the confirmation you saw.'); return }
      // Today is now; an earlier day is recorded at its noon.
      const at = values.on === today() ? new Date() : new Date(`${values.on}T12:00:00`)
      if (Number.isNaN(at.getTime())) { setError('Give the date.'); return }
      run(() => repository.recordSubmissionResult({ reportId: report.report_id, result: form === 'acknowledge' ? 'acknowledged' : 'submitted', reference: values.reference, evidence: values.evidence, occurredAt: at.toISOString() }), 'This could not be recorded. Try again.')
    },
    check: () => {
      if (!values.note?.trim()) { setError('Say what you checked.'); return }
      run(() => repository.recordSubmissionCheck(can.submission.submission_id, values.note), 'This could not be recorded. Try again.')
    },
  }
  const buttons = (label, onClick) => (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <Button variant="primary" size="sm" onClick={onClick} loading={busy} loadingText="Saving…">{label}</Button>
      <Button variant="ghost" size="sm" onClick={() => { setForm(null); setError('') }} disabled={busy}>Cancel</Button>
    </div>
  )
  const now = statusOf(can.status)

  return (
    <Panel title={title} sub="For platform administrators. The reporter sees the status only." pill={{ label: now.label, type: now.tone }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p style={muted}>{{
          off: 'Automated submission is switched off. An authorised person enters the report on NAFDAC’s form and records the confirmation here.',
          unverified: `Automated submission cannot run yet: ${can.checks} items are still to be verified with NAFDAC. An authorised person enters the report on NAFDAC’s form.`,
          on: 'This report can be queued for automated submission.',
        }[can.automation]}</p>
        {mayBeReported && !['submitted', 'accepted'].includes(can.status) && <p role="note" style={{ ...muted, color: 'var(--fg)', fontWeight: 700 }}>This case may already be with NAFDAC. Check before it is reported again.</p>}
        {can.status === 'unconfirmed' && <p style={{ ...muted, color: 'var(--fg)' }}>The form was submitted, and no confirmation was seen. Ask NAFDAC whether it has the report. It is never sent again by itself.</p>}

        {!form && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {can.canQueue && <Button variant="primary" size="sm" onClick={() => show('queue')} disabled={!mapping.ready}>Queue for submission</Button>}
            {can.canRecord && <Button variant="ghost" size="sm" onClick={() => openTab(NAFDAC_PORTAL_URL)}><ExternalLink size={13} aria-hidden="true" /> Open NAFDAC’s form</Button>}
            {can.canRecord && <Button variant="secondary" size="sm" onClick={() => show('record')}>Record a submission</Button>}
            {can.canAcknowledge && <Button variant="secondary" size="sm" onClick={() => show('acknowledge')}>Record NAFDAC’s acknowledgement</Button>}
            {can.canCheck && <Button variant="ghost" size="sm" onClick={() => show('check')}>{can.status === 'unconfirmed' ? 'NAFDAC does not have it' : 'Take out of the queue'}</Button>}
          </div>
        )}
        {form === 'queue' && (
          <div style={block}>
            <p style={{ ...muted, color: 'var(--fg)' }}>The worker will enter this report on NAFDAC’s form and submit it, with the patient’s and the reporter’s details.</p>
            <Textarea label={mayBeReported ? 'Why it should be sent again' : 'Reason (optional)'} rows={2} maxLength={500} value={values.reason} onChange={set('reason')} required={mayBeReported} />
            {buttons('Queue this report', save.queue)}
          </div>
        )}
        {(form === 'record' || form === 'acknowledge') && (
          <div style={block}>
            <Input label={form === 'record' ? 'Date of the submission' : 'Date of the acknowledgement'} type="date" max={today()} value={values.on} onChange={set('on')} required />
            <Input label="NAFDAC’s reference, if it gave one" value={values.reference} onChange={set('reference')} maxLength={200} />
            <Textarea label={form === 'record' ? 'The confirmation you saw' : 'What NAFDAC sent'} rows={2} maxLength={1000} value={values.evidence} onChange={set('evidence')} required helperText="For example, the message NAFDAC’s form showed. Leave out patient details." />
            {buttons(form === 'record' ? 'Save as submitted' : 'Save as acknowledged', save.record)}
          </div>
        )}
        {form === 'check' && (
          <div style={block}>
            <Textarea label="What you checked, and with whom" rows={2} maxLength={500} value={values.note} onChange={set('note')} required helperText="The report then waits for a person. It can be sent again only from here." />
            {buttons('Save', save.check)}
          </div>
        )}
        <Problem>{error}</Problem>

        {mapping.issues.length > 0 && (
          <details>
            <summary style={{ ...strong, cursor: 'pointer' }}>{mapping.issues.length} {mapping.issues.length === 1 ? 'answer needs' : 'answers need'} a person’s decision</summary>
            <ul style={{ ...muted, paddingLeft: 18, marginTop: 6 }}>{mapping.issues.map((i, n) => <li key={n}><strong style={{ color: 'var(--fg)' }}>{i.label}{i.index === null ? '' : ` (${i.section === 'reactions' ? 'reaction' : 'medicine'} ${i.index + 1})`}:</strong> {i.message}</li>)}</ul>
          </details>
        )}
        <details>
          <summary style={{ ...strong, cursor: 'pointer' }}>The answers for NAFDAC’s form</summary>
          <p style={{ ...muted, marginTop: 6 }}>In the order of the form, to enter by hand. An answer that was not given stays empty there.</p>
          {entrySheet(mapping).map((s) => (
            <section key={s.title} aria-label={s.title} style={{ marginTop: 10 }}>
              <h4 style={{ ...strong, marginBottom: 4 }}>{s.title}</h4>
              <dl style={{ margin: 0 }}>
                {s.rows.map((r) => (
                  <div key={r.label} style={{ display: 'grid', gridTemplateColumns: 'minmax(110px, 1fr) 2fr', gap: 10, padding: '5px 0', borderBottom: '1px solid var(--hairline)' }}>
                    <dt style={muted}>{r.label}</dt>
                    <dd style={{ margin: 0, fontSize: 13, color: r.value === null ? 'var(--muted)' : 'var(--fg)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.value === null ? 'Not given' : String(r.value)}{r.note && <span style={{ ...muted, display: 'block' }}>{r.note}</span>}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </details>
        {state.history.evidence && <p style={muted}>Confirmation on record: <span style={{ color: 'var(--fg)' }}>{state.history.evidence}</span></p>}
        <details>
          <summary style={{ ...strong, cursor: 'pointer' }}>Attempts ({state.history.attempts.length})</summary>
          {state.history.attempts.length === 0 ? <p style={{ ...muted, marginTop: 6 }}>No attempt has been made.</p> : (
            <ol style={{ ...muted, listStyle: 'none', padding: 0, margin: '6px 0 0', display: 'grid', gap: 8 }}>
              {state.history.attempts.map((a) => (
                <li key={a.attempt_id}>
                  <strong style={{ color: 'var(--fg)' }}>Attempt {a.attempt_number}{a.submission_version > 1 ? ` of submission ${a.submission_version}` : ''}: {RESULT[a.outcome] || 'Under way'}</strong>
                  <br />{a.method === 'worker' ? 'Worker' : 'By hand'}, {fmtTime(a.started_at)}{a.completed_at ? ` to ${fmtTime(a.completed_at)}` : ''}
                  {a.error_category && <><br />{problemText(a.error_category)}{a.diagnostic ? ` (${a.diagnostic})` : ''}</>}
                </li>
              ))}
            </ol>
          )}
        </details>
        <details open>
          <summary style={{ ...strong, cursor: 'pointer' }}>What happened</summary>
          <ol style={{ ...muted, listStyle: 'none', padding: 0, margin: '6px 0 0', display: 'grid', gap: 6 }}>
            {submissionTimeline(report, state.history.events).map((e, i) => (
              <li key={i}><strong style={{ color: 'var(--fg)' }}>{e.label}</strong> · {fmtTime(e.at)}{e.by ? ` · ${e.by}` : ''}{e.detail ? <><br />{e.detail}</> : null}</li>
            ))}
          </ol>
        </details>
      </div>
    </Panel>
  )
}
