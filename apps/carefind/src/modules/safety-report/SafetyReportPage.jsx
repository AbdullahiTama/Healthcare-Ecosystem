import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../providers/AuthContext'
import { safetyReportRepository as repository } from './repository'
import { validatePublicReport, buildRouteKey, contactEmailProblem } from './validation.js'
import { STEPS, STEP_ORDER, STEP_LABELS, WELCOME_HEADING, COMPANY_KINDS } from './constants.js'
import { useSafetyDraft, blankProduct, blankReaction } from './useSafetyDraft.js'
import { s, ProgressDots } from './ui.jsx'
import ReporterStep from './steps/ReporterStep.jsx'
import PatientStep from './steps/PatientStep.jsx'
import ProductsStep from './steps/ProductsStep.jsx'
import ReactionsStep from './steps/ReactionsStep.jsx'
import AdditionalStep from './steps/AdditionalStep.jsx'
import ReviewStep from './steps/ReviewStep.jsx'
import NafdacHandoff from './NafdacHandoff.jsx'

// Server missing-label -> wizard step (for post-submit server errors).
const SERVER_LABEL_TO_STEP = {
  'Reporter qualification': STEPS.REPORTER,
  'Reporter name': STEPS.REPORTER,
  'Reporter consent for follow-up': STEPS.REPORTER,
  'Reporter phone or email': STEPS.REPORTER,
  'Patient identifier': STEPS.PATIENT,
  'Patient gender': STEPS.PATIENT,
  'Patient age or DOB or age group': STEPS.PATIENT,
  'Patient age or date of birth': STEPS.PATIENT,
  'Age unit': STEPS.PATIENT,
  'At least one suspect product': STEPS.PRODUCTS,
  'Product brand name': STEPS.PRODUCTS,
  'At least one adverse reaction': STEPS.REACTIONS,
  'Reaction description': STEPS.REACTIONS,
  Severity: STEPS.REACTIONS,
  Outcome: STEPS.REACTIONS,
  'Seriousness answers': STEPS.REACTIONS,
  'All six seriousness fields': STEPS.REACTIONS,
}

function companyIssues(products) {
  return products.filter(
    (p) =>
      p.brandName.trim().length > 0 &&
      ((p.company.kind === COMPANY_KINDS.VERIFIED && !p.company.businessId) ||
        (p.company.kind === COMPANY_KINDS.UNVERIFIED_CANDIDATE &&
          (p.company.candidateName.trim().length === 0 || !!contactEmailProblem(p.company.candidateEmail))))
  ).length
}

// Follow-ups are numbered after the first report (ADR-2026-000123-F1), and tracked with it.
export const caseNumber = (reference) => String(reference || '').replace(/-F\d+$/, '')

export default function SafetyReportPage() {
  const { user } = useAuth()
  const [prefill, setPrefill] = useState({ reporter: { email: user?.email || '' } })
  const [view, setView] = useState(STEPS.WELCOME)
  const [myDrafts, setMyDrafts] = useState([])
  const [draftsLoading, setDraftsLoading] = useState(true)
  const [stepError, setStepError] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState(null)
  const [serverMissing, setServerMissing] = useState([])
  const [reference, setReference] = useState(null)
  const headingRef = useRef(null)

  const { draft, setDraft, extended, reportId, status, error, lastSavedAt, start, saveNow } =
    useSafetyDraft(repository, prefill)
  const serverIds = useRef({ products: [], reactions: [], meds: [] })

  // Prefill reliable profile info (name + auth email); everything stays editable.
  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const [profile, drafts] = await Promise.all([repository.getMyProfile(), repository.getMyDrafts()])
        if (!live) return
        setPrefill({ reporter: { name: profile.display_name || '', email: user?.email || '' } })
        setMyDrafts(drafts)
      } catch {
        if (live) setPrefill({ reporter: { email: user?.email || '' } })
      } finally {
        if (live) setDraftsLoading(false)
      }
    })()
    return () => { live = false }
  }, [user])

  useEffect(() => {
    headingRef.current?.focus?.()
    window.scrollTo(0, 0)
  }, [view])

  const validation = useMemo(() => validatePublicReport(draft, { extended }), [draft, extended])
  const missingFor = useCallback((step) => validation.missingFields.filter((f) => f.step === step), [validation])

  const persistProducts = useCallback(async (snapshot) => {
    const seen = []
    for (const p of snapshot.products.length > 0 ? snapshot.products : [{ ...blankProduct() }]) {
      if (!p.brandName.trim() && !p.product_id) continue
      const saved = await repository.saveProduct(reportId, { ...p, brandName: p.brandName.trim() || '(unspecified product)' })
      seen.push(saved.product_id)
      const company = p.company?.kind ? p.company : { kind: 'unknown' }
      // A product copied into a follow-up keeps the routing of the first report: no second case at the company.
      if (p.brandName.trim() && !p.sourceRowId) {
        const route = await repository.createRoute({
          reportId,
          productId: saved.product_id,
          kind: company.kind || 'unknown',
          businessId: company.kind === 'verified' ? company.businessId || null : null,
          candidateName: company.kind === 'unverified_candidate' ? company.candidateName || null : null,
          idempotencyKey: buildRouteKey({
            reportId, productId: saved.product_id, kind: company.kind || 'unknown',
            businessId: company.businessId || '', candidateName: company.candidateName || '',
          }),
        })
        // A company entered by hand: its optional contact, for CareHub reviewers only. Sent only when one is typed:
        // it is never read back, so an empty field on a resumed draft must not erase the one given before.
        const email = (company.candidateEmail || '').trim()
        if (company.kind === 'unverified_candidate' && route?.route_id && email && !contactEmailProblem(email)) {
          await repository.setCandidateContact(route.route_id, email)
        }
      }
      setDraft((prev) => ({
        ...prev,
        products: prev.products.map((lp) =>
          lp === p || (!lp.product_id && lp.brandName === p.brandName) ? { ...lp, product_id: saved.product_id } : lp
        ),
      }))
    }
    for (const id of serverIds.current.products.filter((id) => !seen.includes(id))) {
      const prod = snapshot.products.find((p) => p.product_id === id)
      // Not swallowed: a medicine moved to the other list would stay in both.
      if (!prod) await repository.deleteProduct(id, reportId)
    }
    serverIds.current.products = seen
  }, [reportId, repository, setDraft])

  const persistReactions = useCallback(async (snapshot) => {
    const seen = []
    const list = snapshot.reactions.length > 0 ? snapshot.reactions : [{ ...blankReaction() }]
    for (const r of list) {
      if (!r.description.trim() && !r.reaction_id) continue
      const saved = await repository.saveReaction(reportId, r)
      seen.push(saved.reaction_id)
      setDraft((prev) => ({
        ...prev,
        reactions: prev.reactions.map((lr) => (lr === r ? { ...lr, reaction_id: saved.reaction_id } : lr)),
      }))
    }
    for (const id of serverIds.current.reactions.filter((id) => !seen.includes(id))) {
      if (!snapshot.reactions.some((r) => r.reaction_id === id)) {
        await repository.deleteReaction(id, reportId)
      }
    }
    serverIds.current.reactions = seen
  }, [reportId, repository, setDraft])

  const persistMeds = useCallback(async (snapshot) => {
    const seen = []
    for (const m of snapshot.meds) {
      if (!m.brandName.trim() && !m.med_id) continue
      const saved = await repository.saveMed(reportId, m)
      seen.push(saved.med_id)
      setDraft((prev) => ({
        ...prev,
        meds: prev.meds.map((lm) => (lm === m ? { ...lm, med_id: saved.med_id } : lm)),
      }))
    }
    for (const id of serverIds.current.meds.filter((id) => !seen.includes(id))) {
      if (!snapshot.meds.some((m) => m.med_id === id)) {
        await repository.deleteMed(id, reportId)
      }
    }
    serverIds.current.meds = seen
  }, [reportId, repository, setDraft])

  const goNext = async (step) => {
    setStepError(null)
    const idx = STEP_ORDER.indexOf(step)
    if (step === STEPS.PRODUCTS) {
      const issues = companyIssues(draft.products)
      if (issues > 0) {
        setStepError('Choose a company option for each named product (select a company, “I don’t know”, or enter the name as printed), and check any contact e-mail you gave.')
        return
      }
    }
    const missing = missingFor(step)
    // The additional step is optional — never block on it.
    if (step !== STEPS.ADDITIONAL && missing.length > 0) {
      setStepError(`Please complete: ${missing.map((m) => m.label).join('; ')}.`)
      return
    }
    try {
      await saveNow()
      if (step === STEPS.PRODUCTS) { await persistProducts(draft); if (extended) await persistMeds(draft) }
      if (step === STEPS.REACTIONS) await persistReactions(draft)
      if (step === STEPS.ADDITIONAL) await persistMeds(draft)
      setView(STEP_ORDER[idx + 1])
    } catch {
      setStepError('Could not save. Check your connection and retry. Nothing was lost.')
    }
  }

  const handleUpload = async (file) => {
    const row = await repository.uploadAttachment(reportId, file)
    setDraft((prev) => ({ ...prev, attachments: [...prev.attachments, { photo_id: row.photo_id, path: row.evidence_photo_file, caption: '' }] }))
  }

  const handleRemoveAttachment = async (attachment) => {
    await repository.removeAttachment(attachment.photo_id, reportId, attachment.path)
    setDraft((prev) => ({ ...prev, attachments: prev.attachments.filter((a) => a !== attachment) }))
  }

  const handleSubmit = async () => {
    setSubmitting(true)
    setSubmitError(null)
    setServerMissing([])
    try {
      await saveNow()
      await persistProducts(draft)
      await persistReactions(draft)
      await persistMeds(draft)
      const result = await repository.submit(reportId)
      if (!result || result.valid !== true) {
        const labels = result?.missing || ['Submission was rejected.']
        setServerMissing(labels.map((label) => ({ label, step: SERVER_LABEL_TO_STEP[label] || STEPS.REVIEW })))
        setSubmitError('The server could not accept this report yet. See the missing items above. Your draft is saved.')
        setSubmitting(false)
        return
      }
      const full = await repository.getDraftWithDetails(reportId)
      setReference(full?.report_number || full?.report_id || reportId)
      setView(STEPS.SUCCESS)
    } catch (e) {
      setSubmitError(e.message || 'Submission failed. Your draft is saved. Please retry.')
    } finally {
      setSubmitting(false)
    }
  }

  const begin = async (existingId) => {
    setStepError(null)
    const saved = await start(existingId)
    // What the server holds, so that something removed from a resumed draft is removed there too.
    serverIds.current = {
      products: (saved?.products || []).map((p) => p.product_id),
      reactions: (saved?.reactions || []).map((r) => r.reaction_id),
      meds: (saved?.meds || []).map((m) => m.med_id),
    }
    setView(STEPS.REPORTER)
  }
  // ?draft=<id>: a follow-up just started from the tracking page. The server opens it for its reporter only.
  const [params] = useSearchParams()
  const draftParam = params.get('draft')
  const openedParam = useRef(false)
  useEffect(() => {
    if (draftParam && !openedParam.current) { openedParam.current = true; begin(draftParam) }
  }, [draftParam])

  if (view === STEPS.WELCOME) {
    return (
      <main style={s.page} aria-labelledby="sr-welcome-h">
        <h1 id="sr-welcome-h" tabIndex={-1} ref={headingRef} style={s.h1}>{WELCOME_HEADING}</h1>
        <div style={s.card}>
          <p style={s.body}>Have you or someone else had a suspected side effect from a medicine, vaccine or health product? Tell us. Every report helps us monitor medicine safety in Nigeria.</p>
          <p style={s.body}>A report does <strong>not</strong> prove the product caused the reaction. It is the starting point for safety reviewers to look for patterns.</p>
          <p style={s.banner} role="note">This is <strong>not</strong> an emergency service. If someone needs urgent care, contact emergency services or go to the nearest hospital first.</p>
          <button type="button" onClick={() => begin(null)} style={s.btnPrimary} disabled={status === 'loading'}>
            {status === 'loading' ? 'Starting…' : 'Start report'}
          </button>
          {draftsLoading ? (
            <p style={s.help} role="status">Checking for saved drafts…</p>
          ) : (
            myDrafts.length > 0 && (
              <button type="button" onClick={() => begin(myDrafts[0].report_id)} style={{ ...s.btnGhost, marginTop: 8, width: '100%' }}>
                Continue draft{myDrafts.length > 1 ? ` (most recent of ${myDrafts.length})` : ''}, started {new Date(myDrafts[0].created_at).toLocaleDateString()}
              </button>
            )
          )}
          {error && <p style={s.error} role="alert">{error}</p>}
        </div>
        <p style={s.muted}>Already reported? <Link to="/track-report">Track a report by its ADR number</Link>.</p>
        <p style={s.muted}>A basic report takes about a minute or two. Your details stay confidential and are never published.</p>
      </main>
    )
  }

  if (view === STEPS.SUCCESS) {
    return (
      <main style={s.page} aria-labelledby="sr-success-h">
        <h1 id="sr-success-h" tabIndex={-1} ref={headingRef} style={s.h1}>Report received</h1>
        <div style={s.card}>
          <p style={s.body}>Thank you. Your safety report has been recorded with reference:</p>
          <p style={{ fontSize: 20, fontWeight: 800, color: 'var(--teal)' }} aria-label={`Report reference ${reference}`}>{reference}</p>
          <p style={s.body}>Keep this number. You can use it at any time to check where your report is.</p>
          <p style={s.body}>What happens next: our safety team acknowledges your report inside this platform and may contact you if you agreed to a follow up. An acknowledgement here means <strong>we received it</strong>. It is not a confirmation of any regulatory submission.</p>
          <div style={{ ...s.row, marginTop: 12 }}>
            <Link to={`/track-report?ref=${encodeURIComponent(caseNumber(reference))}`} style={{ ...s.btnPrimary, textDecoration: 'none', textAlign: 'center' }}>Track this report</Link>
            <Link to="/feed" style={{ ...s.btnGhost, textDecoration: 'none', textAlign: 'center' }}>Back to feed</Link>
          </div>
        </div>
        <NafdacHandoff reportId={reportId} repository={repository} />
      </main>
    )
  }

  const stepIndex = STEP_ORDER.indexOf(view)
  const saveLabel = status === 'saving' ? 'Saving…' : status === 'error' ? 'Save failed' : lastSavedAt ? `Draft saved ${lastSavedAt.toLocaleTimeString()}` : 'Draft'

  return (
    <main style={s.page} aria-labelledby="sr-step-h">
      <span id="sr-step-h" ref={headingRef} tabIndex={-1} style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
        {STEP_LABELS[view]}, step {stepIndex + 1} of {STEP_ORDER.length}
      </span>
      <ProgressDots steps={STEP_ORDER} current={view} />
      <p style={s.help} role="status" aria-live="polite">{saveLabel}</p>
      {error && (
        <div style={s.error} role="alert">
          {error} <button type="button" onClick={saveNow} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--teal)', fontWeight: 800, cursor: 'pointer', textDecoration: 'underline' }}>Retry now</button>
        </div>
      )}

      <div style={s.card}>
        {view === STEPS.REPORTER && <ReporterStep extended={extended} value={draft.reporter} onChange={(reporter) => setDraft((p) => ({ ...p, reporter }))} />}
        {view === STEPS.PATIENT && <PatientStep extended={extended} value={draft.patient} onChange={(patient) => setDraft((p) => ({ ...p, patient }))} />}
        {view === STEPS.PRODUCTS && (
          <ProductsStep
            value={draft.products}
            onChange={(products) => setDraft((p) => ({ ...p, products }))}
            meds={draft.meds}
            onMeds={(meds) => setDraft((p) => ({ ...p, meds }))}
            onMove={(products, meds) => setDraft((p) => ({ ...p, products, meds }))}
            extended={extended}
            searchCompanies={(q, l) => repository.searchCompanies(q, l)}
          />
        )}
        {view === STEPS.REACTIONS && <ReactionsStep extended={extended} narrative={draft.extra.narrative} onNarrative={(narrative) => setDraft((p) => ({ ...p, extra: { ...p.extra, narrative } }))} value={draft.reactions} onChange={(reactions) => setDraft((p) => ({ ...p, reactions }))} />}
        {view === STEPS.ADDITIONAL && (
          <AdditionalStep
            extended={extended}
            value={draft.extra}
            meds={draft.meds}
            attachments={draft.attachments}
            onExtra={(extra) => setDraft((p) => ({ ...p, extra }))}
            onMeds={(meds) => setDraft((p) => ({ ...p, meds }))}
            onUpload={handleUpload}
            onRemoveAttachment={handleRemoveAttachment}
            resolveUrl={(path) => repository.signedAttachmentUrl(path)}
          />
        )}
        {view === STEPS.REVIEW && (
          <ReviewStep
            extended={extended}
            draft={draft}
            missing={[...validation.missingFields, ...serverMissing]}
            onEdit={setView}
            onSubmit={handleSubmit}
            submitting={submitting}
            submitError={submitError}
          />
        )}
      </div>

      {stepError && <p style={s.error} role="alert">{stepError}</p>}

      <div style={s.nav}>
        {stepIndex > 0 && (
          <button type="button" onClick={() => { setStepError(null); setView(STEP_ORDER[stepIndex - 1]) }} style={s.btnGhost}>Back</button>
        )}
        {view !== STEPS.REVIEW && (
          <button type="button" onClick={() => goNext(view)} style={s.btnPrimary}>
            {view === STEPS.ADDITIONAL ? 'Save & review' : 'Save & continue'}
          </button>
        )}
      </div>
    </main>
  )
}
