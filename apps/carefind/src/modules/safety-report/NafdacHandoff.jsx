import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import {
  DEFAULT_DESTINATION, NAFDAC_GUIDANCE_URL, NAFDAC_HANDOFF_COPY as COPY, NAFDAC_PORTAL_URL, isInHand, latestSubmission, regulatoryStatusInfo,
} from '@care-ecosystem/shared-pharmacovigilance'
import { reportSummaryDocument } from './reportDocument.js'
import { s, Field, TextInput } from './ui.jsx'

const DocumentPreview = lazy(() => import('../../components/documents/DocumentPreview.jsx'))
const openTab = (url) => window.open(url, '_blank', 'noopener,noreferrer')
const link = { background: 'none', border: 'none', padding: 0, font: 'inherit', color: 'var(--teal)', fontWeight: 700, cursor: 'pointer', textDecoration: 'underline', textAlign: 'left' }

// The reporter's way from a saved report to NAFDAC's own channels. It opens a website and records that it was opened.
// It sends nothing, and never says that NAFDAC received a report unless verified evidence is on record.
export default function NafdacHandoff({ reportId, repository, open = openTab, documentActions }) {
  const [state, setState] = useState(null) // { enabled, submissions }; submissions null = cannot be recorded or read
  const [leaving, setLeaving] = useState(null)
  const [opened, setOpened] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [reference, setReference] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState(null)
  const stayRef = useRef(null)

  const load = useCallback(async () => {
    try { setState(await repository.getRegulatoryState(reportId)) } catch (e) {
      console.warn('[safety-report] regulatory status unavailable', e?.message)
      setState({ enabled: true, submissions: null })
    }
  }, [repository, reportId])
  useEffect(() => { load() }, [load])
  useEffect(() => { if (leaving) stayRef.current?.focus() }, [leaving])

  if (!state) return <div style={s.card} role="status"><p style={s.muted}>Checking the NAFDAC reporting status…</p></div>
  const latest = latestSubmission(state.submissions)
  if (!state.enabled && !latest) return null
  const info = regulatoryStatusInfo(latest?.status)
  // CareFindHub is sending it, or NAFDAC has it: a second report would be a duplicate case.
  const inHand = isInHand(latest?.status)

  // The tab opens first, inside the tap: after a wait the browser would block it.
  async function go() {
    const destination = leaving
    setLeaving(null); setError('')
    open(destination === DEFAULT_DESTINATION ? NAFDAC_PORTAL_URL : NAFDAC_GUIDANCE_URL)
    setOpened(true)
    if (!state.submissions) return
    try { await repository.openHandoff(reportId, destination); await load() } catch (e) {
      console.warn('[safety-report] handoff not recorded', e?.message)
      setError('The page was opened, but we could not record that here. Your report is safe.')
    }
  }
  async function confirm() {
    setBusy(true); setError('')
    try {
      await repository.confirmRegulatorySubmission(latest.submission_id, reference.trim())
      setConfirming(false); setReference('')
      await load()
    } catch (e) {
      console.warn('[safety-report] confirmation not saved', e?.message)
      setError('We could not save your confirmation. Check your connection and try again.')
    }
    setBusy(false)
  }
  async function summary() {
    setBusy(true); setError('')
    try { setPreview(reportSummaryDocument(await repository.getDraftWithDetails(reportId))) } catch (e) {
      console.warn('[safety-report] summary unavailable', e?.message)
      setError('We could not open the summary. Check your connection and try again.')
    }
    setBusy(false)
  }

  return (
    <section style={s.card} aria-labelledby="sr-nafdac-h">
      <h2 id="sr-nafdac-h" style={s.h2}>{COPY.title}</h2>
      {!inHand && <>
        <p style={s.body}>{COPY.why}</p>
        <p style={{ ...s.body, fontWeight: 700 }}>{COPY.notSent}</p>
      </>}
      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, marginBottom: 10 }}>
        <p style={{ ...s.muted, margin: 0 }}>With NAFDAC</p>
        <p style={{ ...s.body, fontWeight: 700, margin: 0 }}>{info.label}</p>
        <p style={{ ...s.muted, margin: 0 }}>{info.text}</p>
        {latest?.external_reference && <p style={{ ...s.muted, margin: 0 }}>Reference returned: {latest.external_reference}</p>}
        {latest?.reporter_reference && <p style={{ ...s.muted, margin: 0 }}>Reference you typed (not verified): {latest.reporter_reference}</p>}
        {latest?.follow_up_reason && <p style={{ ...s.muted, margin: 0 }}>What is needed: {latest.follow_up_reason}</p>}
      </div>

      {inHand && <button type="button" style={s.btnGhost} onClick={summary} disabled={busy}>Report summary to keep</button>}
      {state.enabled && !inHand && (leaving ? (
        <div style={s.banner} role="group" aria-label="Leave CareFind">
          <p style={{ margin: '0 0 8px' }}>{leaving === DEFAULT_DESTINATION ? COPY.leaving : 'NAFDAC’s guidance page opens in a new tab, on a website we do not run. Nothing from this report is sent.'}</p>
          <div style={s.row}>
            <button type="button" ref={stayRef} style={s.btnGhost} onClick={() => setLeaving(null)}>Stay here</button>
            <button type="button" style={s.btnPrimary} onClick={go}>{leaving === DEFAULT_DESTINATION ? 'Open NAFDAC reporting' : 'Open NAFDAC guidance'}</button>
          </div>
        </div>
      ) : (
        <>
          <div style={s.row}>
            <button type="button" style={s.btnPrimary} onClick={() => setLeaving(DEFAULT_DESTINATION)}>Continue to NAFDAC Reporting</button>
            <button type="button" style={s.btnGhost} onClick={summary} disabled={busy}>Report summary to keep</button>
          </div>
          <p style={{ ...s.muted, marginTop: 10 }}>{COPY.medSafety}{' '}
            <button type="button" style={link} onClick={() => setLeaving('nafdac_med_safety')}>See NAFDAC’s guidance</button></p>
        </>
      ))}
      {opened && <p style={s.muted} role="status">NAFDAC’s page should be open in another tab. If it is not, <a href={NAFDAC_PORTAL_URL} target="_blank" rel="noopener noreferrer">open the reporting form here</a>.</p>}
      {opened && !state.submissions && <p style={s.muted}>We cannot record this step yet, so keep your own note of what you submitted.</p>}

      {state.enabled && latest?.status === 'handoff_opened' && (confirming ? (
        <div>
          <Field label="Reference NAFDAC gave you (optional)" htmlFor="sr-nafdac-ref" help={COPY.confirmHint}>
            <TextInput id="sr-nafdac-ref" value={reference} maxLength={120} autoComplete="off" onChange={(e) => setReference(e.target.value)} />
          </Field>
          <div style={s.row}>
            <button type="button" style={s.btnGhost} onClick={() => setConfirming(false)} disabled={busy}>Cancel</button>
            <button type="button" style={s.btnPrimary} onClick={confirm} disabled={busy}>{busy ? 'Saving…' : 'Save my confirmation'}</button>
          </div>
        </div>
      ) : <p style={s.muted}>Finished the form there? <button type="button" style={link} onClick={() => setConfirming(true)}>Tell us you submitted it</button></p>)}
      {error && <p style={s.error} role="alert">{error}</p>}
      {preview && <Suspense fallback={<p style={s.muted} role="status">Opening the summary…</p>}><DocumentPreview show document={preview} actions={documentActions} onClose={() => setPreview(null)} /></Suspense>}
    </section>
  )
}
