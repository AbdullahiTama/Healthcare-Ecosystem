import { useCallback, useEffect, useState } from 'react'
import { ExternalLink, FileText } from 'lucide-react'
import { Button, ConfirmDialog, Input, Loading, Textarea } from '../../../components/ui'
import {
  DEFAULT_DESTINATION, DESTINATIONS, NAFDAC_GUIDANCE_URL, NAFDAC_HANDOFF_COPY as COPY, NAFDAC_PORTAL_URL, canTransitionRegulatory, isInHand, latestSubmission, regulatoryStatusInfo,
} from '@care-ecosystem/shared-pharmacovigilance'
import { pvRepository } from '../repositories/pharmacovigilance'
import { Panel, Problem, failure, fmtTime, linkButton, muted, strong } from './ui'

const openTab = (url) => window.open(url, '_blank', 'noopener,noreferrer')
const WHO = { facility: 'Reporting facility', reporter: 'Reporter', platform: 'Platform reviewer', integration: 'Authorised integration' }

// What is known about this report reaching NAFDAC, and the way to NAFDAC's own channels. It opens a website and records
// that it was opened; nothing here can say that NAFDAC received a report.
// mode 'reporter': may hand off and confirm. 'readonly': a routed company sees the state only. 'reviewer': a platform
// reviewer may also say that the regulator needs more.
export default function NafdacReporting({ report, mode = 'reporter', industry = false, repository = pvRepository, open = openTab, onSummary, children }) {
  const [state, setState] = useState(null) // { flags, submissions } — null while loading
  const [error, setError] = useState('')
  const [leaving, setLeaving] = useState(null)
  const [opened, setOpened] = useState(false)
  const [reference, setReference] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [asking, setAsking] = useState(false)
  const [need, setNeed] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setError('')
    try {
      const [flags, submissions] = await Promise.all([repository.getFlags(), repository.getRegulatoryStatus([report.report_id])])
      setState({ flags, submissions })
    } catch (e) {
      console.warn('[adr] regulatory status unavailable', e?.message || e)
      setState({ flags: null, submissions: null })
      setError('We could not read whether this report was taken to NAFDAC. You can still use the channels below.')
    }
  }, [repository, report.report_id])
  useEffect(() => { load() }, [load])

  const title = mode === 'reporter' ? COPY.title : 'NAFDAC reporting'
  if (!state) return <Panel title={title}><Loading text="Checking the NAFDAC reporting status…" /></Panel>

  const { flags, submissions } = state
  // Not deployed (null): the channels are NAFDAC's and stay useful; only the record is missing, and the panel says so.
  const recorded = submissions !== null
  const enabled = !flags || flags.nafdac_external_handoff_enabled
  const latest = latestSubmission(submissions)
  const info = regulatoryStatusInfo(latest?.status)
  const draft = report.status === 'draft'
  // Once CareFindHub is sending it, or NAFDAC has it, a second report would make a second case.
  const inHand = isInHand(latest?.status)
  const canAct = mode === 'reporter' && enabled && !draft && !inHand
  if (!enabled && !latest) return null

  // The tab opens first, inside the click: after an await the browser would block it.
  async function go() {
    const destination = leaving
    setLeaving(null)
    open(destination === DEFAULT_DESTINATION ? NAFDAC_PORTAL_URL : NAFDAC_GUIDANCE_URL)
    setOpened(true)
    if (!recorded) return
    try {
      await repository.openHandoff(report.report_id, destination)
      await load()
    } catch (e) {
      console.warn('[adr] handoff not recorded', e?.message || e)
      setError('The page was opened, but we could not record that here. Your report is safe.')
    }
  }

  async function askForMore() {
    if (!need.trim()) { setError('Say what is needed.'); return }
    setBusy(true); setError('')
    try {
      await repository.requestRegulatoryFollowUp(latest.submission_id, need.trim())
      setAsking(false); setNeed('')
      await load()
    } catch (e) {
      setError(failure(e, 'We could not save this. Try again.'))
    }
    setBusy(false)
  }

  async function confirm() {
    setBusy(true); setError('')
    try {
      await repository.confirmSubmission(latest.submission_id, reference.trim())
      setConfirming(false); setReference('')
      await load()
    } catch (e) {
      setError(failure(e, 'We could not save your confirmation. Try again.'))
    }
    setBusy(false)
  }

  return (
    <Panel title={title} sub={mode === 'reporter' ? COPY.why : 'Kept apart from the report’s own status and from company routing.'} pill={{ label: info.label, type: info.tone }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <dl style={{ margin: 0, display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
          <div>
            <dt style={muted}>In CareFindHub</dt>
            <dd style={{ ...strong, marginInlineStart: 0 }}>{draft ? 'Draft, not submitted yet' : 'Submitted and saved'}</dd>
            {report.report_number && <dd style={{ ...muted, marginInlineStart: 0 }}>Reference: <strong style={{ color: 'var(--fg)' }}>{report.report_number}</strong></dd>}
          </div>
          <div>
            <dt style={muted}>With NAFDAC</dt>
            <dd style={{ ...muted, color: 'var(--fg)', marginInlineStart: 0 }}>{info.text}</dd>
            {latest?.external_reference && <dd style={{ ...muted, marginInlineStart: 0 }}>Reference returned: <strong style={{ color: 'var(--fg)' }}>{latest.external_reference}</strong></dd>}
            {latest?.reporter_reference && <dd style={{ ...muted, marginInlineStart: 0 }}>Reference typed by the reporter (not verified): <strong style={{ color: 'var(--fg)' }}>{latest.reporter_reference}</strong></dd>}
            {latest?.response_detail && <dd style={{ ...muted, marginInlineStart: 0 }}>Response: {latest.response_detail}</dd>}
            {latest?.follow_up_reason && <dd style={{ ...muted, marginInlineStart: 0 }}>What is needed: {latest.follow_up_reason}</dd>}
          </div>
        </dl>

        {mode === 'reporter' && draft && <p style={muted}>Submit the report in CareFindHub first. You can then continue to NAFDAC.</p>}

        {canAct && (
          <>
            <p style={{ ...muted, color: 'var(--fg)', fontWeight: 600 }}>{COPY.notSent}</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button variant="primary" size="md" onClick={() => setLeaving(DEFAULT_DESTINATION)}><ExternalLink size={14} aria-hidden="true" /> Continue to NAFDAC Reporting</Button>
              {onSummary && <Button variant="ghost" size="md" onClick={onSummary}><FileText size={14} aria-hidden="true" /> Report summary to keep</Button>}
            </div>
            <p style={muted}>{COPY.medSafety}{' '}
              <button type="button" style={linkButton} onClick={() => setLeaving('nafdac_med_safety')}>See NAFDAC’s guidance on the Med Safety App</button></p>
            {industry && <p style={muted}>Marketing authorisation holders report through NAFDAC’s Industry e-Reporting, with the account NAFDAC gave your company. CareFindHub has no access to it.{' '}
              <button type="button" style={linkButton} onClick={() => setLeaving('nafdac_industry_ereporting')}>See NAFDAC’s guidance for companies</button></p>}
            {opened && <p role="status" style={muted}>NAFDAC’s page should be open in another tab. If it is not, <a href={NAFDAC_PORTAL_URL} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--teal)', fontWeight: 700 }}>open the reporting form here</a>.</p>}
            {!recorded && <p style={muted}>CareFindHub cannot record this step yet, so keep your own note of what you submitted.</p>}
          </>
        )}

        {mode === 'reporter' && inHand && onSummary && <div><Button variant="ghost" size="md" onClick={onSummary}><FileText size={14} aria-hidden="true" /> Report summary to keep</Button></div>}

        {canAct && latest?.status === 'handoff_opened' && (confirming ? (
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Input label="Reference NAFDAC gave you (optional)" value={reference} onChange={setReference} maxLength={120} helperText={COPY.confirmHint} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button variant="primary" size="sm" onClick={confirm} loading={busy} loadingText="Saving…">Save my confirmation</Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirming(false)} disabled={busy}>Cancel</Button>
            </div>
          </div>
        ) : <p style={muted}>Finished the form there? <button type="button" style={linkButton} onClick={() => setConfirming(true)}>Tell us you submitted it</button></p>)}

        {mode === 'reviewer' && latest && canTransitionRegulatory(latest.status, 'follow_up_required') && (asking ? (
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Textarea label="What does the regulator still need?" rows={2} maxLength={500} value={need} onChange={setNeed} required />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button variant="secondary" size="sm" onClick={askForMore} loading={busy} loadingText="Saving…">Mark as follow-up required</Button>
              <Button variant="ghost" size="sm" onClick={() => { setAsking(false); setError('') }} disabled={busy}>Cancel</Button>
            </div>
          </div>
        ) : <p style={muted}><button type="button" style={linkButton} onClick={() => setAsking(true)}>The regulator needs more information</button></p>)}

        {(submissions || []).some((s) => s.events?.length) && (
          <details>
            <summary style={{ ...strong, cursor: 'pointer' }}>What was recorded</summary>
            <ul style={{ ...muted, paddingLeft: 18, marginTop: 6 }}>
              {submissions.flatMap((s) => (s.events || []).map((e, i) => (
                <li key={`${s.submission_id}-${i}`}>{fmtTime(e.created_at)}: {DESTINATIONS[s.destination]?.label || 'Other destination'}, {regulatoryStatusInfo(e.new_status).label} ({WHO[e.actor_type] || e.actor_type})</li>
              )))}
            </ul>
          </details>
        )}
        {children}
        <Problem>{error}</Problem>
      </div>

      <ConfirmDialog show={!!leaving} danger={false} title="Leave CareFindHub?" onClose={() => setLeaving(null)} onConfirm={go}
        consequence={leaving === DEFAULT_DESTINATION ? COPY.leaving : 'NAFDAC’s guidance page opens in a new tab, on a website we do not run. Nothing from this report is sent.'}
        confirmLabel={leaving === DEFAULT_DESTINATION ? 'Open NAFDAC reporting' : 'Open NAFDAC guidance'} cancelLabel="Stay here" />
    </Panel>
  )
}
