import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { FOLLOW_UP_KINDS } from '@care-ecosystem/shared-pharmacovigilance'
import NafdacHandoff from './NafdacHandoff.jsx'
import { safetyReportRepository as defaultRepository } from './repository'
import { s, Field, SelectInput, TextArea, TextInput } from './ui.jsx'

// Where a safety report is, by its ADR number. The lookup returns stage names only:
// no patient details, narrative, company name or reviewer notes ever reach this page.
// Anyone signed in can ask; the server answers only for the reporter, or for someone
// who also gives the e-mail or phone the report was made with.

const NUMBER_RE = /^ADR-\d{4}-\d{6}$/

export const STAGE_TEXT = {
  received: ['Received', 'Your report has been received and is waiting for review by the safety team.'],
  in_review: ['Being reviewed', 'The safety team is checking your report before it is passed on.'],
  sent_to_company: ['Sent to the company', 'Your report has been passed to the company responsible for the product.'],
  acknowledged_by_company: ['Acknowledged by the company', 'The company has confirmed it received your report.'],
  under_assessment: ['Under assessment', 'The company is assessing your report.'],
  closed: ['Closed', 'The review of your report is complete.'],
}

export function problemMessage(e) {
  const msg = String(e?.message || '')
  if (/too_many_attempts/.test(msg)) return 'Too many attempts that did not match a report. Please wait about 15 minutes and try again.'
  if (/sign_in_required|jwt|not authenticated/i.test(msg)) return 'Please sign in to check a report.'
  return 'Could not check this report right now. Check your connection and try again.'
}

// New information on a submitted report: a new version of the same case, opened in the report form.
export function AddFollowUp({ reportId, repository }) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState('additional_information')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const correcting = kind === 'corrected_information'
  async function start() {
    if (correcting && !reason.trim()) { setError('Say what you are correcting and why.'); return }
    setBusy(true); setError('')
    try {
      const row = await repository.startFollowUp(reportId, kind, reason)
      if (row?.report_id) { navigate(`/report-side-effect?draft=${row.report_id}`); return }
      setError('Follow-ups cannot be added here yet.')
    } catch (e) {
      console.error('[TrackReport] follow-up failed:', e?.message)
      setError('Could not start the follow-up. Check your connection and try again.')
    }
    setBusy(false)
  }
  return (
    <div style={s.card}>
      <h2 style={s.h2}>Something new to tell us?</h2>
      <p style={s.muted}>Your first report stays as you sent it. What you add is kept as a new version of the same case.</p>
      {!open ? <button type="button" style={s.btnGhost} onClick={() => setOpen(true)}>Add follow-up information</button> : (
        <>
          <Field label="What are you adding?" htmlFor="tr-kind">
            <SelectInput id="tr-kind" value={kind} onChange={(e) => { setKind(e.target.value || 'additional_information'); setError('') }}
              options={['additional_information', 'corrected_information', 'final_outcome'].map((value) => ({ value, label: FOLLOW_UP_KINDS[value] }))} />
          </Field>
          {correcting && <Field label="What are you correcting, and why?" required htmlFor="tr-reason"><TextArea id="tr-reason" value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} /></Field>}
          <div style={{ ...s.row, marginTop: 10 }}>
            <button type="button" style={s.btnGhost} onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
            <button type="button" style={s.btnPrimary} onClick={start} disabled={busy}>{busy ? 'Starting…' : 'Start follow-up'}</button>
          </div>
        </>
      )}
      {error && <p style={s.error} role="alert">{error}</p>}
    </div>
  )
}

function initialRef() {
  try { return (new URLSearchParams(window.location.search).get('ref') || '').toUpperCase() } catch { return '' }
}

export default function TrackReportPage({ repository = defaultRepository }) {
  const [number, setNumber] = useState(initialRef)
  const [contact, setContact] = useState('')
  const [state, setState] = useState({ status: 'idle' }) // idle | loading | found | missing | error
  const headingRef = useRef(null)
  const autoRan = useRef(false)

  useEffect(() => { headingRef.current?.focus?.() }, [])

  const normalised = number.trim().toUpperCase()
  const formatOk = NUMBER_RE.test(normalised)

  async function lookup(num = normalised, who = contact) {
    if (!NUMBER_RE.test(num)) { setState({ status: 'missing', reason: 'format' }); return }
    setState({ status: 'loading' })
    try {
      const res = await repository.trackReport(num, who)
      setState(res?.found ? { status: 'found', report: res } : { status: 'missing' })
      if (!res?.found) return
      // The rest is for the reporter's own report. Not theirs, or not readable: the status alone.
      const reportId = await repository.getOwnReportId(res.report_number).catch((e) => { console.warn('[TrackReport] own report not read:', e?.message); return null })
      if (reportId) setState({ status: 'found', report: res, reportId })
    } catch (e) {
      console.error('[TrackReport] lookup failed:', e?.message)
      setState({ status: 'error', message: problemMessage(e) })
    }
  }

  // Arriving from the receipt screen (?ref=ADR-...): the reporter is signed in, so look it up straight away.
  useEffect(() => {
    if (!autoRan.current && NUMBER_RE.test(initialRef())) { autoRan.current = true; lookup(initialRef(), '') }
  }, [])

  const busy = state.status === 'loading'

  return (
    <main style={s.page} aria-labelledby="tr-h">
      <h1 id="tr-h" tabIndex={-1} ref={headingRef} style={s.h1}>Track a safety report</h1>
      <div style={s.card}>
        <form onSubmit={(e) => { e.preventDefault(); lookup() }} noValidate>
          <Field label="ADR number" required htmlFor="tr-number"
            help="It looks like ADR-2026-000123 and was shown when you submitted the report."
            error={number && !formatOk && state.status === 'missing' ? 'Check the number: ADR, the year, then six digits.' : null}>
            <TextInput id="tr-number" value={number} autoComplete="off" autoCapitalize="characters" spellCheck={false}
              onChange={(e) => setNumber(e.target.value)} placeholder="ADR-2026-000123" />
          </Field>
          <Field label="E-mail or phone used on the report (only if you are not signed in as the reporter)" htmlFor="tr-contact">
            <TextInput id="tr-contact" value={contact} autoComplete="off" onChange={(e) => setContact(e.target.value)} />
          </Field>
          <div style={{ ...s.row, marginTop: 12 }}>
            <button type="submit" style={s.btnPrimary} disabled={busy || !number.trim()}>{busy ? 'Checking…' : 'Check report'}</button>
          </div>
        </form>

        <div role="status" aria-live="polite">
          {state.status === 'missing' && state.reason !== 'format' && (
            <p style={s.error}>We could not find a report that matches. Check the number, and add the e-mail or phone you used on the report if you are not signed in as the reporter.</p>
          )}
        </div>
        {state.status === 'error' && <p style={s.error} role="alert">{state.message}</p>}
      </div>

      {state.status === 'found' && (
        <div style={s.card} aria-label={`Status of report ${state.report.report_number}`}>
          <h2 style={s.h2}>{state.report.report_number}</h2>
          {state.report.submitted_at && <p style={s.muted}>Submitted {new Date(state.report.submitted_at).toLocaleDateString()}</p>}
          {(state.report.products || []).length === 0 && <p style={s.body}>Received.</p>}
          {(state.report.products || []).map((p, i) => {
            const [title, text] = STAGE_TEXT[p.stage] || STAGE_TEXT.received
            return (
              <div key={i} style={{ borderTop: i ? '1px solid var(--border)' : 'none', paddingTop: i ? 10 : 0, marginTop: i ? 10 : 6 }}>
                <p style={{ ...s.body, fontWeight: 700, marginBottom: 2 }}>{p.product}</p>
                <p style={{ ...s.body, color: 'var(--teal)', fontWeight: 800, marginBottom: 2 }}>{title}</p>
                <p style={s.muted}>{text}</p>
              </div>
            )
          })}
          <p style={{ ...s.muted, marginTop: 12 }}>This page shows progress only. It does not show the details of your report.</p>
        </div>
      )}

      {state.status === 'found' && state.reportId && <>
        <NafdacHandoff reportId={state.reportId} repository={repository} />
        <AddFollowUp reportId={state.reportId} repository={repository} />
      </>}

      <p style={s.muted}><Link to="/report-side-effect">Report a side effect</Link> · <Link to="/feed">Back to feed</Link></p>
    </main>
  )
}
