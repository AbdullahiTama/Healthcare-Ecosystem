import { useState, useEffect, useRef } from 'react'
import { ArrowLeft, Plus, Trash2, Download, Camera, X, RefreshCw, CheckCircle, AlertTriangle, Upload } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { Button, Card, Pill, Input, Select, Textarea, Toggle, useToast, Toast, Loading, Empty, ErrorState, ConfirmDialog } from '../../components/ui'
import { adrReportRepository } from './repositories'
import { saveCompanySelection } from './services'
import { companySelectionProblem } from './routing'
import EvidenceFile from './EvidenceFile'
import CompanySelector, { describeRoute, routeTone } from './CompanySelector'
import { sourceBadge } from './pvWorkflow'
import { adrValidation, childRowProblem, hasNafdacFields, normalizeChildRow } from './validation'
import { ADR_FORM } from './formEngine'
import { buildE2bXml, downloadTextFile, exportFilename, buildAdrCsv, csvRowsFromCases, E2B_FORMAT_NOTE } from './exports'
import { adrCaseDocument } from './documents'
import DocumentPreview from '../../components/documents/DocumentPreview'
import { draftBackup, buildDraftSnapshot, isStale, scopeFor, pruneExpired } from './draftBackup'
import NafdacReporting from './pv/NafdacReporting'
import Completeness from './pv/Completeness'
import CaseHistory, { FollowUpDialog } from './pv/CaseHistory'
import { pvRepository } from './repositories/pharmacovigilance'
import { isMissingObject } from '../../lib/dbErrors'
import {
  AGE_UNITS, COUNTRIES, DURATION_UNITS, MEDICINE_ACTIONS, PROFESSIONS, ROUTES, SERIOUSNESS_CRITERIA, SERIOUSNESS_LABELS,
  answersForChoice, assessSeriousness, criterionAnswer, durationText, optionLabel, seriousnessChoice, seriousnessLabel, withStored,
} from '@care-ecosystem/shared-pharmacovigilance'
import { ADR_MODULE_TYPES, REPORT_STATUS, REACTION_SEVERITY_LABELS, REACTION_OUTCOME_LABELS, ACTION_TAKEN_LABELS, DECHALLENGE_LABELS, RECHALLENGE_LABELS, CAUSALITY_LABELS, EVIDENCE_PHOTO_TYPE_LABELS, PATIENT_GENDER_LABELS, PATIENT_AGE_GROUP_LABELS } from './types'
import { theme } from '../../styles/theme'

// In the order of NAFDAC's form.
const CRITERIA = Object.keys(SERIOUSNESS_LABELS).map((key) => ({ ...SERIOUSNESS_CRITERIA.find((c) => c.key === key), label: SERIOUSNESS_LABELS[key] }))
const YES_NO = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]
const yesNoValue = (v) => (v === true ? 'yes' : v === false ? 'no' : '')
const yesNoAnswer = (v) => (v === 'yes' ? true : v === 'no' ? false : null)

const severityOptions = () => Object.entries(REACTION_SEVERITY_LABELS).map(([value, label]) => ({ value, label }))
const outcomeOptions = () => Object.entries(REACTION_OUTCOME_LABELS).map(([value, label]) => ({ value, label }))
const actionTakenOptions = () => Object.entries(ACTION_TAKEN_LABELS).map(([value, label]) => ({ value, label }))
const dechallengeOptions = () => Object.entries(DECHALLENGE_LABELS).map(([value, label]) => ({ value, label }))
const rechallengeOptions = () => Object.entries(RECHALLENGE_LABELS).map(([value, label]) => ({ value, label }))
const causalityOptions = () => Object.entries(CAUSALITY_LABELS).map(([value, label]) => ({ value, label }))
const genderOptions = () => Object.entries(PATIENT_GENDER_LABELS).map(([value, label]) => ({ value, label }))
const ageGroupOptions = () => Object.entries(PATIENT_AGE_GROUP_LABELS).map(([value, label]) => ({ value, label }))

function fmtDate(d) {
  if (!d) return 'Not recorded'
  return new Date(d).toLocaleDateString('en-NG', { year: 'numeric', month: 'short', day: 'numeric' })
}

function fmtDeadline(ms) {
  if (!ms) return 'Not set'
  return new Date(ms).toLocaleDateString('en-NG', { year: 'numeric', month: 'long', day: 'numeric' })
}

function fmtDateTime(d) {
  if (!d) return 'Not recorded'
  return new Date(d).toLocaleString('en-NG', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

// documentActions: the document preview's PDF and device actions (tests replace them).
export default function AdrReportPage({ reportId, documentActions }) {
  const navigate = useNavigate()
  const { msg, type, show: showToast } = useToast()

  const [loading, setLoading] = useState(true)
  // The NAFDAC document, shown in full before it is printed, saved or shared (Part D).
  const [preview, setPreview] = useState(null)
  const [error, setError] = useState(false)
  const [report, setReport] = useState(null)
  const [products, setProducts] = useState([])
  const [meds, setMeds] = useState([])
  const [reactions, setReactions] = useState([])
  const [photos, setPhotos] = useState([])
  const [events, setEvents] = useState([])
  const [eventsLoading, setEventsLoading] = useState(false)
  const [routes, setRoutes] = useState([])
  const [companyNames, setCompanyNames] = useState({})
  // False until the saved company answers are known: a failed read must not look like "no answer".
  const [routesLoaded, setRoutesLoaded] = useState(false)
  // Each route's delivery state from the alert log (carehub_20270422); empty until it is read or where it is not applied.
  const [routeDelivery, setRouteDelivery] = useState({})

  const [saving, setSaving] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [showArchiveConfirm, setShowArchiveConfirm] = useState(false)
  const [missing, setMissing] = useState([])
  const [showFollowUp, setShowFollowUp] = useState(false)

  const [reactionExpected, setReactionExpected] = useState(null)
  const [newSafetySignal, setNewSafetySignal] = useState(false)
  const [restorableDraft, setRestorableDraft] = useState(null)
  const fileInputRef = useRef(null)

  const moduleType = report ? (report.module_type || ADR_MODULE_TYPES.COMMUNITY_PHARMACY) : ADR_MODULE_TYPES.COMMUNITY_PHARMACY
  const isIndustry = moduleType === ADR_MODULE_TYPES.INDUSTRY
  const isSkincare = moduleType === ADR_MODULE_TYPES.SKINCARE
  const isHospital = moduleType === ADR_MODULE_TYPES.HOSPITAL
  // A report that passed submission stays as it was sent, whatever its status becomes later (the database refuses too).
  const wasSubmitted = report && (report.status === REPORT_STATUS.SUBMITTED || report.status === REPORT_STATUS.EXPORTED || !!report.gate_validated_at)
  const isLocked = wasSubmitted
  const terminology = ADR_FORM.getTerminology(moduleType)
  // The fields of NAFDAC's form. Without their columns the form stays as it was.
  const extended = hasNafdacFields(report)

  useEffect(() => { load() }, [reportId])

  async function load() {
    setLoading(true)
    setError(false)
    try {
      const full = await adrReportRepository.getReportWithDetails(reportId)
      if (!full) {
        showToast('ADR report not found', { type: 'error' })
        navigate('/dashboard/adr-reports')
        return
      }
      setReport(full)
      setProducts(full.adr_products || [])
      loadRoutes(reportId).catch(() => {})
      setMeds(full.adr_concomitant_meds || [])
      setReactions(full.adr_reactions || [])
      setPhotos(full.adr_evidence_photos || [])
      setReactionExpected(full.reaction_expected)
      setNewSafetySignal(!!full.new_safety_signal)
      // Offer a local draft backup only when it is newer than the last server
      // save — otherwise the server copy is authoritative.
      pruneExpired()
      const draft = draftBackup.load(reportId, scopeFor(full))
      if (draft && !isStale(draft, full.updated_at)) {
        setRestorableDraft(draft)
      }
      loadEvents(reportId)
    } catch (e) {
      setError(true)
    } finally {
      setLoading(false)
    }
  }

  // ── Product-company routing (Phase 1 backend, Hub UI) ────────────────────
  // Loads route rows plus the names of the companies they point to.
  // Best-effort: routing display must never block the report form.
  async function loadRoutes(id = reportId) {
    try {
      const [rows, names, delivery] = await Promise.all([
        adrReportRepository.getProductRoutes(id),
        adrReportRepository.getRouteCompanyNames(id).catch((e) => { console.warn('[adr] company names unavailable', e?.message || e); return {} }),
        adrReportRepository.getRouteDelivery(id).catch((e) => { console.warn('[adr] delivery status unavailable', e?.message || e); return { byRoute: {} } }),
      ])
      setRoutes(rows || [])
      setRouteDelivery(delivery?.byRoute || {})
      setCompanyNames(prev => ({ ...prev, ...names }))
      setRoutesLoaded(true)
    } catch (e) {
      console.warn('[adr] company selections unavailable', e?.message || e)
      setRoutes([])
      setRoutesLoaded(false)
    }
  }

  // Persists the company selection for a saved product (saveCompanySelection: on a
  // draft only the final choice receives the case; a typed company's contact goes
  // to the reviewer only). Returns whether it was saved. The product row is already
  // saved when this runs, so a failure says that only the company is missing.
  async function handleSaveRoute(productId, selection) {
    const out = await saveCompanySelection({ reportId, productId, selection })
    if (!out.ok) {
      showToast(`The product is saved, but its company is not. ${out.error}`, { type: 'error' })
      return false
    }
    if (selection.kind === 'verified' && selection.businessId && selection.businessName) {
      setCompanyNames(prev => ({ ...prev, [selection.businessId]: selection.businessName }))
    }
    await loadRoutes()
    showToast(out.message, { type: out.type })
    return true
  }

  // Audit trail (Phase 2, Item 5): append-only lifecycle events written by the
  // server trigger (created / status_changed) plus app-initiated exports.
  async function loadEvents(id = reportId) {
    setEventsLoading(true)
    try {
      const rows = await adrReportRepository.getReportEvents(id)
      setEvents(rows || [])
    } catch (e) {
      setEvents([])
    } finally {
      setEventsLoading(false)
    }
  }

  // ── Offline draft backup (Phase 2, Item 5) ─────────────────────────────────
  // Mirrors the live form to localStorage as the reporter types (debounced) so
  // an interrupted session can be restored. Skipped while locked: a submitted /
  // exported report is server-authoritative and must not shadow the server.
  useEffect(() => {
    if (!report || isLocked) return
    const timer = setTimeout(() => {
      draftBackup.save(report.report_id, scopeFor(report), buildDraftSnapshot({
        report,
        products,
        meds,
        reactions,
        reactionExpected,
        newSafetySignal,
      }))
    }, 800)
    return () => clearTimeout(timer)
  }, [report, products, meds, reactions, reactionExpected, newSafetySignal, isLocked])

  function handleRestoreDraft() {
    if (!restorableDraft || !report) return
    const d = restorableDraft
    setReport(prev => ({ ...prev, ...(d.report || {}) }))
    setProducts(d.products || [])
    setMeds(d.meds || [])
    setReactions(d.reactions || [])
    setReactionExpected(d.reactionExpected ?? null)
    setNewSafetySignal(!!d.newSafetySignal)
    draftBackup.clear(report.report_id, scopeFor(report))
    setRestorableDraft(null)
    showToast('Draft restored', { type: 'success' })
  }

  function handleDiscardDraft() {
    if (!report) return
    draftBackup.clear(report.report_id, scopeFor(report))
    setRestorableDraft(null)
    showToast('Local draft discarded', { type: 'info' })
  }

  // ── Deadline (live-computed from current form state) ───────────────────────
  const isSerious = adrValidation.computeIsSerious(reactions)
  const deadline = report ? calculateDeadlineFrom(report, isSerious, reactionExpected, newSafetySignal) : null
  const deadlineStatus = deadline && report ? adrValidation.getDeadlineStatus(deadline, report.created_at) : null

  function setField(field, value) {
    setReport(prev => (prev ? { ...prev, [field]: value } : prev))
  }

  // ── Persistence ────────────────────────────────────────────────────────────
  async function handleSaveDraft() {
    if (!report || isLocked) return
    setSaving(true)
    try {
      await adrReportRepository.updateReport(report.report_id, scalarFields({ ...report, reaction_expected: reactionExpected, new_safety_signal: newSafetySignal }))
      showToast('Draft saved', { type: 'success' })
    } catch (e) {
      showToast('Could not save draft', { type: 'error' })
    } finally {
      setSaving(false)
    }
  }

  async function handleSubmit() {
    if (!report || isLocked) return
    setSubmitting(true)
    setMissing([])
    try {
      const hydrated = { ...report, reaction_expected: reactionExpected, new_safety_signal: newSafetySignal, adr_products: products, adr_reactions: reactions }
      const client = await adrValidation.validateForSubmit(hydrated)
      if (!client.valid) {
        // Structured items carry a stable id that doubles as a DOM anchor —
        // the banner renders them as jump-to-field buttons.
        setMissing(client.missingFields || [])
        showToast('Cannot submit. Complete the highlighted fields', { type: 'warning' })
        setSubmitting(false)
        return
      }

      await adrReportRepository.updateReport(report.report_id, scalarFields(hydrated))
      const result = await adrReportRepository.submitReport(report.report_id)

      if (result && result.valid) {
        showToast(`${terminology.adrLabel} submitted`, { type: 'success' })
        // Submitted reports are server-authoritative: drop the local backup
        // so stale patient data never lingers on the device.
        draftBackup.clear(report.report_id, scopeFor(report))
        // A submitted follow-up version is new safety information on the
        // parent case: tell the routed companies (best-effort, never blocks).
        // Fixed template with the report number only — never patient data.
        if (report.follow_up_of_report_id) {
          adrReportRepository.notifyAdrParty({
            reportId: report.follow_up_of_report_id,
            kind: 'followup_version_created',
            title: `New follow-up submitted for ${report.report_number || 'a tracked case'}`,
            body: null,
            link: `/dashboard/reports/pv-tracker/${report.follow_up_of_report_id}`,
          }).catch(() => {})
        }
        await load()
      } else {
        // The server path returns plain strings with no anchor ids — they
        // render as text items in the same banner.
        const list = (result && result.missing) || ['Submission could not be completed']
        setMissing((Array.isArray(list) ? list : [list]).map(label => ({ label })))
        showToast('Cannot submit. The server rejected the report', { type: 'warning' })
      }
    } catch (e) {
      showToast('Error submitting report', { type: 'error' })
    } finally {
      setSubmitting(false)
    }
  }

  // Banner tap-through: scroll the named field into view and focus it. Items
  // whose id has no matching anchor (e.g. server-side strings) stay inert.
  function focusMissingField(id) {
    // A product or reaction field is on the page only while its row is open: go to its section instead.
    const el = document.querySelector(`[data-adr-field="${id}"]`)
      || document.querySelector(`[data-adr-field="${id.startsWith('product') ? 'products_section' : 'reactions_section'}"]`)
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    const focusable = el.matches('input, select, textarea') ? el : el.querySelector('input, select, textarea')
    if (focusable) focusable.focus({ preventScroll: true })
  }

  async function handleArchive() {
    if (!report) return
    setArchiving(true)
    try {
      await adrReportRepository.updateReport(report.report_id, { status: REPORT_STATUS.FOLLOW_UP_REQUIRED })
      showToast('Report archived', { type: 'success' })
      await load()
    } catch (e) {
      showToast('Could not archive report', { type: 'error' })
    } finally {
      setArchiving(false)
      setShowArchiveConfirm(false)
    }
  }

  // A new version of this case: a draft copy, numbered after the first report. The submitted report is not touched.
  // Where versions are not deployed yet, the blank linked draft of before.
  async function handleFollowUp(kind, reason) {
    let row
    try {
      row = await pvRepository.startFollowUp(report.report_id, kind, reason)
    } catch (e) {
      if (!isMissingObject(e)) throw e
      const created = await adrReportRepository.createFollowUp({
        businessId: report.business_id,
        moduleType: report.module_type,
        followUpOfReportId: report.report_id,
        createdByUserId: report.created_by_user_id,
        followUpVersionNumber: isIndustry ? (report.follow_up_version_number || 0) + 1 : null,
      })
      row = (created && created[0]) || created
    }
    if (!row?.report_id) throw new Error('no follow-up was returned')
    setShowFollowUp(false)
    if (row.noop) showToast('A follow-up is already open for this case. Continue it here.', { type: 'info' })
    navigate(`/dashboard/adr-reports/${row.report_id}/detail`)
  }

  // Industry reports export as an E2B ICSR XML file; the other module types
  // open the NAFDAC document in the preview (Print, Save PDF, Share).
  // The E2B file is regulatory preparation only (see E2B_FORMAT_NOTE) —
  // never a validated submission.
  // The 'exported' event is appended when the file leaves CareHub: at once for
  // the XML download, and for the document when it is printed, saved or
  // shared. Best-effort: the export itself is never blocked by the log write.
  const logExported = (meta) => adrReportRepository.logEvent(report.report_id, 'exported', meta)
    .then(() => loadEvents())
    .catch(() => {})

  function handleExport() {
    if (!report) return
    const aggregate = { report, products, meds, reactions, reactionExpected }

    if (isIndustry) {
      const xml = buildE2bXml(aggregate)
      if (!xml) {
        showToast('Could not build the E2B export', { type: 'error' })
        return
      }
      logExported({ format: 'e2b' })
      downloadTextFile(exportFilename(report, 'xml'), xml)
      showToast('E2B XML downloaded', { type: 'success' })
      return
    }

    setPreview(adrCaseDocument(aggregate, { orgName: report.reporter_facility_name }))
  }

  function handleExportCsv() {
    if (!report) return
    const rows = csvRowsFromCases([{ ...report, adr_products: products, adr_reactions: reactions }])
    const csv = buildAdrCsv(rows, { includeReporter: true }).join('\n')
    downloadTextFile(exportFilename(report, 'csv'), csv, 'text/csv')
    adrReportRepository.logEvent(report.report_id, 'exported', { format: 'csv' }).catch(() => {})
    showToast('CSV downloaded', { type: 'success' })
  }

  // ── Child-row persistence ───────────────────────────────────────────────────
  async function addProduct(p) {
    const created = await adrReportRepository.addProduct(report.report_id, p)
    const row = Array.isArray(created) ? created[0] : created
    setProducts(prev => [...prev, ...(created || [])])
    return row && row.product_id ? row.product_id : null
  }
  async function updateProduct(pid, patch) {
    await adrReportRepository.updateProduct(pid, report.report_id, patch)
    setProducts(prev => prev.map(x => (x.product_id === pid ? { ...x, ...patch } : x)))
  }
  async function removeProduct(pid) {
    await adrReportRepository.deleteProduct(pid, report.report_id)
    setProducts(prev => prev.filter(x => x.product_id !== pid))
  }

  async function addMed(m) {
    const created = await adrReportRepository.addConcomitantMed(report.report_id, m)
    setMeds(prev => [...prev, ...(created || [])])
  }
  async function updateMed(mid, patch) {
    await adrReportRepository.updateConcomitantMed(mid, report.report_id, patch)
    setMeds(prev => prev.map(x => (x.med_id === mid ? { ...x, ...patch } : x)))
  }
  async function removeMed(mid) {
    await adrReportRepository.deleteConcomitantMed(mid, report.report_id)
    setMeds(prev => prev.filter(x => x.med_id !== mid))
  }

  async function addReaction(r) {
    const created = await adrReportRepository.addReaction(report.report_id, r)
    setReactions(prev => [...prev, ...(created || [])])
  }
  async function updateReaction(rid, patch) {
    await adrReportRepository.updateReaction(rid, report.report_id, patch)
    setReactions(prev => prev.map(x => (x.reaction_id === rid ? { ...x, ...patch } : x)))
  }
  async function removeReaction(rid) {
    await adrReportRepository.deleteReaction(rid, report.report_id)
    setReactions(prev => prev.filter(x => x.reaction_id !== rid))
  }

  async function handlePhotoUpload(file) {
    if (!file || uploading) return
    setUploading(true)
    try {
      const path = await adrReportRepository.uploadEvidence(report.report_id, file)
      const created = await adrReportRepository.addEvidencePhoto(report.report_id, {
        evidence_photo_file: path,
        evidence_photo_type: 'product',
        evidence_photo_caption: file.name,
      })
      setPhotos(prev => [...prev, ...(created || [])])
      showToast('Evidence photo added', { type: 'success' })
    } catch (e) {
      showToast('Photo upload failed', { type: 'error' })
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  // Hospital lab / discharge attachment upload — stores the file's name in the
  // matching report column via setField, so it persists with Save Draft.
  async function handleAttachmentUpload(file, field) {
    if (!file || uploading) return
    setUploading(true)
    try {
      setField(field, await adrReportRepository.uploadEvidence(report.report_id, file))
      showToast('Attachment uploaded', { type: 'success' })
    } catch (e) {
      showToast('Attachment upload failed', { type: 'error' })
    } finally {
      setUploading(false)
    }
  }

  async function removePhoto(pid) {
    await adrReportRepository.deleteEvidencePhoto(pid, report.report_id)
    setPhotos(prev => prev.filter(x => x.photo_id !== pid))
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  if (loading) return <Loading text="Loading ADR report..." />
  if (error) return <ErrorState message="We couldn't load this report. Please try again." onRetry={load} />
  if (!report) return null

  const statusToken = ADR_FORM.getStatusToken(report.status)

  return (
    <div style={{ maxWidth: 1080, margin: '0 auto', padding: '0 4px' }}>
      <button onClick={() => navigate('/dashboard/adr-reports')} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', color: theme.textLight, fontSize: 12.5, fontWeight: 600, cursor: 'pointer', padding: '8px 0' }}>
        <ArrowLeft size={14} /> Back to ADR Reports
      </button>

      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', marginTop: 4, marginBottom: 20 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2 style={{ fontSize: 20, fontWeight: 900, color: theme.navy, margin: 0 }}>
              {ADR_FORM.formatReportNumber(report.report_number)} ({ADR_FORM.getModuleTitle(moduleType)})
            </h2>
            <Pill label={ADR_FORM.getStatusLabel(report.status)} type={statusToken === 'info' ? 'blue' : statusToken === 'success' ? 'green' : statusToken === 'warning' ? 'amber' : 'gray'} />
            <Pill label={sourceBadge(report.report_source).label} type={sourceBadge(report.report_source).tone === 'info' ? 'blue' : sourceBadge(report.report_source).tone === 'success' ? 'green' : sourceBadge(report.report_source).tone === 'warning' ? 'amber' : 'gray'} />
          </div>
          <div style={{ fontSize: 12.5, color: theme.textLight, marginTop: 4 }}>{terminology.adrLabel} · Created {fmtDate(report.created_at)}</div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="secondary" size="md" onClick={handleSaveDraft} disabled={isLocked} loading={saving} loadingText="Saving…">Save Draft</Button>
          <Button variant="primary" size="md" onClick={handleSubmit} disabled={isLocked} loading={submitting} loadingText="Submitting…"><CheckCircle size={14} /> {terminology.submitButton}</Button>
          <Button variant="ghost" size="md" onClick={handleExport} title={isIndustry ? E2B_FORMAT_NOTE : undefined}><Download size={14} /> {isIndustry ? 'Export E2B XML (prep. only)' : terminology.exportButton}</Button>
          <Button variant="ghost" size="md" onClick={handleExportCsv}><Download size={14} /> Export CSV</Button>
          {wasSubmitted && <Button variant="ghost" size="md" onClick={() => setShowFollowUp(true)}><RefreshCw size={14} /> Add follow-up information</Button>}
          <Button variant="danger" size="md" onClick={() => setShowArchiveConfirm(true)} disabled={archiving} loading={archiving} loadingText="Archiving…"><Trash2 size={14} /> Archive</Button>
        </div>
      </div>

      {deadline && (
        <DeadlineBanner status={deadlineStatus} deadline={deadline} createdAt={report.created_at} industry={isIndustry} ruleVersion={report.deadline_rule_version} />
      )}

      {restorableDraft && (
        <div role="alert" style={{ marginBottom: 20, padding: '14px 16px', borderRadius: theme.radius.md, background: theme.infoBg, border: `1px solid ${theme.info}` }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 13, color: theme.navy, fontWeight: 700 }}>
              You have a local draft saved from this session that is newer than the server copy.
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Button variant="primary" size="sm" onClick={handleRestoreDraft}>Restore draft</Button>
              <Button variant="ghost" size="sm" onClick={handleDiscardDraft}>Discard</Button>
            </div>
          </div>
        </div>
      )}

      {missing.length > 0 && (
        <div role="alert" style={{ marginBottom: 20, padding: '14px 16px', borderRadius: theme.radius.md, background: theme.warningBg, border: `1px solid ${theme.warning}` }}>
            <div style={{ fontSize: 13, fontWeight: 800, color: theme.navy, marginBottom: 6 }}>Complete these fields before you can submit. Select one to jump to it.</div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: theme.gray600, lineHeight: 1.7 }}>
            {missing.map((m, i) => {
              const label = typeof m === 'string' ? m : m.label
              // Structured items anchor to a real input; anything without an
              // id (server-side strings) renders as plain text.
              return (
                <li key={m.id || i}>
                  {m.id ? (
                    <button onClick={() => focusMissingField(m.id)} style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', color: theme.tealDeep, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}>
                      {label}
                    </button>
                  ) : label}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <NafdacReporting report={report} industry={isIndustry} onSummary={() => setPreview(adrCaseDocument({ report, products, meds, reactions, reactionExpected }, { orgName: report.reporter_facility_name }))} />
      <Completeness report={report} products={products} reactions={reactions} onField={isLocked ? undefined : focusMissingField} />
      <CaseHistory reportId={report.report_id} onOpen={(id) => navigate(`/dashboard/adr-reports/${id}/detail`)} />

      <ReporterSection report={report} setField={setField} disabled={isLocked} extended={extended} />
      <PatientSection report={report} setField={setField} disabled={isLocked} extended={extended} />
      {/* Industry reports have their narrative under Regulatory details. */}
      {extended && !isIndustry && (
        <Section title="What happened" sub="The full story in the reporter's words. It is kept exactly as written.">
          <Textarea label="Description" rows={6} value={report.case_narrative_summary || ''} onChange={v => setField('case_narrative_summary', v)} placeholder="What was taken, what happened and when, tests, treatment and how it went on" disabled={isLocked} maxLength={10000} data-adr-field="case_narrative_summary" />
        </Section>
      )}

      <ProductsSection
        products={products}
        onAdd={addProduct}
        onUpdate={updateProduct}
        onRemove={removeProduct}
        disabled={isLocked}
        industry={isIndustry}
        showToast={showToast}
        routes={routes}
        routesLoaded={routesLoaded}
        routeDelivery={routeDelivery}
        companyNames={companyNames}
        onSaveRoute={handleSaveRoute}
        extended={extended}
      />

      <ConcomitantSection meds={meds} onAdd={addMed} onUpdate={updateMed} onRemove={removeMed} disabled={isLocked} extended={extended} showToast={showToast} />

      <ReactionsSection
        reactions={reactions}
        onAdd={addReaction}
        onUpdate={updateReaction}
        onRemove={removeReaction}
        disabled={isLocked}
        terminology={terminology}
        reactionExpected={reactionExpected}
        onExpectedChange={setReactionExpected}
        showToast={showToast}
        extended={extended}
      />

      {extended && (
        <Section title="Additional comments" sub="Anything else NAFDAC should know. Illnesses and habits belong with the patient.">
          <Textarea label="Comments" rows={3} value={report.additional_comments || ''} onChange={v => setField('additional_comments', v)} disabled={isLocked} maxLength={10000} />
        </Section>
      )}

      {isIndustry && <IndustrySection report={report} setField={setField} newSafetySignal={newSafetySignal} setNewSafetySignal={setNewSafetySignal} disabled={isLocked} />}
      {isSkincare && <SkincareSection report={report} setField={setField} disabled={isLocked} />}
      {isHospital && (
        <HospitalSection
          report={report}
          setField={setField}
          onUpload={handleAttachmentUpload}
          uploading={uploading}
          disabled={isLocked}
        />
      )}

      <EvidenceSection
        photos={photos}
        onUpload={handlePhotoUpload}
        onRemove={removePhoto}
        uploading={uploading}
        fileInputRef={fileInputRef}
        disabled={isLocked}
      />

      <AuditTrailSection events={events} loading={eventsLoading} />

      <Card style={{ padding: '16px 18px', marginTop: 8 }}>
        <div style={{ fontSize: 12, color: theme.textLight, lineHeight: 1.9 }}>
          <strong style={{ color: theme.navy }}>Report ID:</strong> {report.report_id}<br />
                    <strong style={{ color: theme.navy }}>Submission deadline:</strong> {fmtDeadline(deadline)} · {deadlineStatus ? deadlineStatus.replace('_', ' ') : 'Unknown'}
        </div>
      </Card>

      <FollowUpDialog show={showFollowUp} onClose={() => setShowFollowUp(false)} onStart={handleFollowUp} />
      <ConfirmDialog
        show={showArchiveConfirm}
        title="Archive this report?"
        consequence="The report stays saved but is marked as needing follow-up. A submitted report cannot be edited after this either."
        confirmLabel="Archive"
        onClose={() => setShowArchiveConfirm(false)}
        onConfirm={handleArchive}
      />

      {preview && <DocumentPreview show document={preview} actions={documentActions} onClose={() => setPreview(null)}
        onAction={(step) => logExported({ format: 'pdf', step })} />}
      <Toast msg={msg} type={type} />
    </div>
  )
}

// ── Sections ─────────────────────────────────────────────────────────────────
function Section({ title, sub, children, badge }) {
  return (
    <Card style={{ padding: '20px 22px', marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <div>
          <h3 style={{ fontSize: 13.5, fontWeight: 800, letterSpacing: '0.03em', textTransform: 'uppercase', color: theme.navy, margin: 0 }}>{title}</h3>
          {sub && <div style={{ fontSize: 12, color: theme.textLight, marginTop: 3 }}>{sub}</div>}
        </div>
        {badge}
      </div>
      {children}
    </Card>
  )
}

const grid = { display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))' }

// ── Audit trail (Phase 2, Item 5) ───────────────────────────────────────────
// Append-only lifecycle timeline: created / status_changed come from the
// server trigger, exported/note from the adr_log_event RPC. Read-only — the
// events table has no client write path.
const EVENT_LABELS = {
  created: 'Report created',
  status_changed: 'Status changed',
  exported: 'Export produced',
  note: 'Note',
  routing_created: 'Company selected',
  routing_verified: 'Company verified',
  routing_routed: 'Sent to the responsible company',
  routing_held: 'Company routing on hold',
  routing_contact_provided: 'Company contact added',
  routing_notification_retried: 'Company alert sent again',
  verification_recorded: 'Verification recorded',
  history_linked: 'Follow-up version started',
  acknowledged: 'Received by the company (not by NAFDAC)',
  assessment_recorded: 'Company assessment recorded',
  followup_requested: 'More information requested by the company',
  followup_addressed: 'Follow-up request answered',
  workflow_updated: 'Company review updated',
  source_corrected: 'Report source corrected',
}

function AuditTrailSection({ events, loading }) {
  return (
    <Section title="Timeline" sub="Lifecycle history of this report (append-only)">
      {loading ? (
        <Loading text="Loading history…" />
      ) : events.length === 0 ? (
        <Empty icon={<AlertTriangle size={20} />} message="No events recorded yet." />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
          {events.map((ev) => {
            const label = EVENT_LABELS[ev.event_type] || ev.event_type
            const detail = ev.event_type === 'status_changed'
              ? `${ev.metadata && ev.metadata.from} → ${ev.metadata && ev.metadata.to}`
              : (ev.event_type === 'exported' && ev.metadata && ev.metadata.format)
                ? ev.metadata.format.toUpperCase()
                : null
            return (
              <div key={ev.event_id} style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '10px 0', borderBottom: '1px solid ' + theme.border }}>
                <div style={{ fontSize: 18, lineHeight: 1.3, color: theme.textLight }}>•</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: theme.navy }}>{label} {detail ? <span style={{ color: theme.gray500, fontWeight: 500 }}>. {detail}</span> : null}</div>
                  <div style={{ fontSize: 12, color: theme.textLight, marginTop: 2 }}>
                    {ev.actor_name || 'System'} ({ev.actor_type || 'system'}) · {fmtDateTime(ev.created_at)}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </Section>
  )
}

function ReporterSection({ report, setField, disabled, extended }) {
  const r = report
  // The whole name follows its two parts; one saved in one piece stays until a part is typed, and is never split.
  const setName = (part, v) => {
    setField(part, v)
    const parts = { reporter_given_name: r.reporter_given_name, reporter_family_name: r.reporter_family_name, [part]: v }
    setField('reporter_name', [parts.reporter_given_name, parts.reporter_family_name].map(x => (x || '').trim()).filter(Boolean).join(' '))
  }
  const inOnePiece = r.reporter_name && !r.reporter_given_name && !r.reporter_family_name
  return (
    <Section title="Reporter" sub="Who is reporting this event. Name may be blank when the facility confirms anonymity.">
      <div style={grid}>
        {extended ? <>
          <Input label="Given name" value={r.reporter_given_name || ''} onChange={v => setName('reporter_given_name', v)} disabled={disabled} maxLength={120} data-adr-field="reporter_name" helperText={inOnePiece ? `Saved as “${r.reporter_name}”. NAFDAC asks for the two names separately.` : undefined} />
          <Input label="Family name" value={r.reporter_family_name || ''} onChange={v => setName('reporter_family_name', v)} disabled={disabled} maxLength={120} />
        </> : <Input label="Name" value={r.reporter_name || ''} onChange={v => setField('reporter_name', v)} placeholder="Reporter name" disabled={disabled} data-adr-field="reporter_name" />}
        <Select label="Profession" value={r.reporter_qualification || ''} onChange={v => setField('reporter_qualification', v)} options={withStored(PROFESSIONS, r.reporter_qualification)} disabled={disabled} data-adr-field="reporter_qualification" />
        <Input label="Health facility" value={r.reporter_facility_name || ''} onChange={v => setField('reporter_facility_name', v)} placeholder="Facility name" disabled={disabled} />
        <Input label="Phone, with the country code" value={r.reporter_phone || ''} onChange={v => setField('reporter_phone', v)} placeholder="+234..." disabled={disabled} />
        <Input label="Email" type="email" value={r.reporter_email || ''} onChange={v => setField('reporter_email', v)} placeholder="reporter@example.com" disabled={disabled} />
        {extended && <Select label="Send me a receipt by e-mail" value={r.reporter_email_receipt ? 'yes' : 'no'} onChange={v => setField('reporter_email_receipt', v === 'yes')} options={YES_NO} disabled={disabled} helperText="NAFDAC's form can send the reporter a receipt." />}
        <Input label="License number" value={r.reporter_license_number || ''} onChange={v => setField('reporter_license_number', v)} placeholder="License number" disabled={disabled} />
        <Select
          label="Consent for follow-up"
          value={yesNoValue(r.reporter_consent_followup)}
          onChange={v => setField('reporter_consent_followup', yesNoAnswer(v))}
          options={YES_NO}
          disabled={disabled}
          data-adr-field="reporter_consent_followup"
        />
        <Select
          label="Anonymous confirmed by facility"
          value={r.reporter_anonymous_confirmed_by_facility ? 'yes' : 'no'}
          onChange={v => setField('reporter_anonymous_confirmed_by_facility', v === 'yes')}
          options={[{ value: 'yes', label: 'Yes, name may be blank' }, { value: 'no', label: 'No' }]}
          disabled={disabled}
        />
      </div>
    </Section>
  )
}

function PatientSection({ report, setField, disabled, extended }) {
  const r = report
  return (
    <Section title="Patient" sub={extended ? 'Initials or an internal ID, with a date of birth or an age. No full name is stored.' : 'An identifier (initials or internal ID) plus age, DOB or age group. No full name is stored.'}>
      <div style={grid}>
        <Input label="Identifier (initials or internal ID)" value={r.patient_identifier || ''} onChange={v => setField('patient_identifier', v)} placeholder="J.S. or patient-001" disabled={disabled} data-adr-field="patient_identifier" />
        <Input label={extended ? 'Age at the time of the reaction' : 'Age'} type="number" min="0" value={r.patient_age != null ? String(r.patient_age) : ''} onChange={v => setField('patient_age', v === '' ? null : Number(v))} placeholder="e.g. 45" disabled={disabled} data-adr-field="patient_age" />
        {extended && <Select label="Age unit" value={r.patient_age_unit || ''} onChange={v => setField('patient_age_unit', v || null)} options={AGE_UNITS} disabled={disabled} data-adr-field="patient_age_unit" />}
        <Input label="Date of birth" type="date" value={r.patient_dob || ''} onChange={v => setField('patient_dob', v || null)} disabled={disabled} />
        <Select label="Age group" value={r.patient_age_group || ''} onChange={v => setField('patient_age_group', v)} options={ageGroupOptions()} disabled={disabled} />
        <Select label="Gender" value={r.patient_gender || ''} onChange={v => setField('patient_gender', v)} options={genderOptions()} disabled={disabled} data-adr-field="patient_gender" />
        {extended && r.patient_gender !== 'male' && <>
          <Select label="Pregnant" value={yesNoValue(r.patient_pregnant)} onChange={v => setField('patient_pregnant', yesNoAnswer(v))} options={YES_NO} placeholder="Not known" disabled={disabled} />
          <Select label="Lactating" value={yesNoValue(r.patient_lactating)} onChange={v => setField('patient_lactating', yesNoAnswer(v))} options={YES_NO} placeholder="Not known" disabled={disabled} />
        </>}
        {extended && <Select label="Country where the reaction started" value={r.reaction_country || ''} onChange={v => setField('reaction_country', v || null)} options={COUNTRIES} disabled={disabled} data-adr-field="reaction_country" />}
        <Input label="Weight (kg)" type="number" value={r.patient_weight_kg != null ? String(r.patient_weight_kg) : ''} onChange={v => setField('patient_weight_kg', v === '' ? null : Number(v))} placeholder="e.g. 70" disabled={disabled} />
        <div style={{ gridColumn: '1 / -1' }}>
          <Textarea label={extended ? 'Current and previous illnesses' : 'Medical history (relevant)'} rows={3} value={r.patient_medical_history || ''} onChange={v => setField('patient_medical_history', v)} placeholder={extended ? 'Medical history, allergies, diets, smoking, alcohol, recreational drugs…' : 'Allergies, chronic conditions, pregnancy status, relevant comorbidities…'} disabled={disabled} />
        </div>
      </div>
    </Section>
  )
}

// ── Products ─────────────────────────────────────────────────────────────────
const NAFDAC_MEDICINE = { duration_value: '', duration_unit: '', action_taken: '' }
const emptyProduct = (details = false, extended = false) => ({
  ...(extended ? NAFDAC_MEDICINE : {}),
  ...(details ? { active_ingredients: '', strength: '', dosage_form: '', country_of_authorisation: '' } : {}),
  product_brand_name: '',
  product_generic_name: '',
  manufacturer: '',
  batch_lot_number: '',
  expiry_date: '',
  dose: '',
  route: '',
  frequency: '',
  start_date: '',
  stop_date: '',
  indication: '',
})

// Optional details of the product (carehub_20270453). Offered only where the table has them.
const PRODUCT_DETAILS = [
  { key: 'active_ingredients', label: 'Active ingredients', placeholder: 'As listed on the pack', max: 500 },
  { key: 'strength', label: 'Strength', placeholder: 'e.g. 250 mg', max: 120 },
  { key: 'dosage_form', label: 'Dosage form', placeholder: 'e.g. Capsule', max: 120 },
  { key: 'country_of_authorisation', label: 'Country of authorisation', placeholder: 'e.g. Nigeria', max: 80 },
]

const BLANK_COMPANY = { kind: 'unknown', businessId: '', businessName: '', candidateName: '', candidateEmail: '' }

function groupRoutesByProduct(routes) {
  const map = {}
  for (const r of routes || []) {
    if (!r || !r.product_id) continue
    if (!map[r.product_id]) map[r.product_id] = []
    map[r.product_id].push(r)
  }
  return map
}

function routeToSelection(route, companyNames = {}) {
  if (!route) return { ...BLANK_COMPANY }
  if (route.selection_kind === 'verified') {
    const businessId = route.responsible_business_id || ''
    return { kind: 'verified', businessId, businessName: companyNames[businessId] || '', candidateName: '', candidateEmail: '' }
  }
  if (route.selection_kind === 'unverified_candidate') {
    // The contact is never read back (reviewers only): leaving it empty keeps what was given; typing replaces it.
    return { kind: 'unverified_candidate', businessId: '', businessName: '', candidateName: route.candidate_name || '', candidateEmail: '' }
  }
  return { ...BLANK_COMPANY }
}

function ProductsSection({ products, onAdd, onUpdate, onRemove, disabled, industry, showToast, routes, routesLoaded, routeDelivery = {}, companyNames, onSaveRoute, extended }) {
  const [editing, setEditing] = useState(null)
  const [draft, setDraft] = useState(emptyProduct())
  const [company, setCompany] = useState({ ...BLANK_COMPANY })
  const [companyTouched, setCompanyTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [details, setDetails] = useState(false)
  useEffect(() => { if (!disabled) pvRepository.supportsProductDetails().then(setDetails) }, [disabled])
  const routesByProduct = groupRoutesByProduct(routes)

  function startEdit(p) {
    setEditing(p.product_id)
    setDraft({ ...p })
    // The product's current selection (the newest: on a draft a new choice replaces the old one).
    const list = routesByProduct[p.product_id] || []
    const existing = list[list.length - 1]
    setCompany(existing ? routeToSelection(existing, companyNames) : { ...BLANK_COMPANY })
    setCompanyTouched(false)
  }
  function startNew() {
    setEditing('__new__')
    setDraft(emptyProduct(details, extended))
    setCompany({ ...BLANK_COMPANY })
    setCompanyTouched(false)
  }
  // Two steps, saved one after the other: the product row, then its company.
  // Once the row exists the form is that row's form, so a retry after a failed
  // company save updates it and never inserts the product again.
  async function save() {
    if (savingRef.current) return
    if (!draft.product_brand_name || !draft.product_brand_name.trim()) return
    const companyProblem = companySelectionProblem(company)
    if (companyProblem) {
      showToast(companyProblem, { type: 'warning' })
      return
    }
    const problem = childRowProblem(draft)
    if (problem) { showToast(problem, { type: 'warning' }); return }
    // Blank date/enum inputs must persist as null — the raw '' draft trips the
    // database CHECK constraints and used to fail silently.
    const row = normalizeChildRow(draft)
    const isNew = editing === '__new__'
    savingRef.current = true
    setSaving(true)
    try {
      let productId = editing
      if (isNew) productId = await onAdd(row)
      else await onUpdate(editing, row)
      // The answer on screen is saved even when it was not touched: "I don't know"
      // is preselected, and without a saved answer no reviewer would ever be asked
      // to identify the company. An untouched answer is not saved over one that
      // exists, or that could not be read.
      const unanswered = isNew || (routesLoaded && !(routesByProduct[productId] || []).length)
      if (!draft.source_row_id && (companyTouched || unanswered) && productId && onSaveRoute) {
        const saved = await onSaveRoute(productId, company)
        if (!saved) {
          setEditing(productId)
          setCompanyTouched(true)
          return
        }
      }
      setEditing(null)
    } catch (e) {
      showToast('Could not save the suspect product. Check its values and try again', { type: 'error' })
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }
  function set(field, value) { setDraft(prev => ({ ...prev, [field]: value })) }
  function setCompanySel(next) {
    setCompany(next)
    setCompanyTouched(true)
  }
  function doSearchCompanies(query, limit) {
    return adrReportRepository.searchEligibleCompanies(query, limit)
  }

  return (
    <Section
      title="Suspect products"
      sub="The medicines that probably caused the reaction. At least one, with its name as on the package, is required before submission. Each product also asks for the company responsible for marketing it, so the report can reach that company."
      badge={!disabled && <Button variant="ghost" size="sm" onClick={startNew} disabled={saving}><Plus size={14} /> Add product</Button>}
    >
      <div data-adr-field="products_section">
        {products.length === 0 && !editing && (
          <Empty icon={<AlertTriangle size={20} />} message="No products yet. Add the product(s) suspected of causing the reaction." />
        )}

        {products.map(p => (
          <div key={p.product_id} style={{ borderBottom: `1px solid ${theme.gray100}`, padding: '12px 0' }}>
            {editing === p.product_id ? (
              <ProductForm draft={draft} set={set} industry={industry} onSave={save} onCancel={() => setEditing(null)} company={company} setCompany={setCompanySel} searchCompanies={doSearchCompanies} disabled={disabled} saving={saving} />
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 800, fontSize: 13.5, color: theme.navy }}>{p.product_brand_name || 'Unnamed product'}</div>
                  <div style={{ fontSize: 12, color: theme.textLight, marginTop: 2, lineHeight: 1.6 }}>
                    {[p.product_generic_name, p.manufacturer, p.batch_lot_number, p.dose, p.route, durationText(p), p.indication, optionLabel(MEDICINE_ACTIONS, p.action_taken)].filter(Boolean).join(' · ') || 'No details yet'}
                  </div>
                  {p.source_row_id ? null : <ProductRouteChips routes={routesByProduct[p.product_id] || []} delivery={routeDelivery} companyNames={companyNames} submitted={disabled} loaded={routesLoaded && !saving} />}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {!disabled && <Button variant="ghost" size="sm" onClick={() => startEdit(p)} disabled={saving}>Edit</Button>}
                  {!disabled && <Button variant="ghost" size="sm" onClick={() => onRemove(p.product_id)} disabled={saving}><Trash2 size={13} /></Button>}
                </div>
              </div>
            )}
          </div>
        ))}

        {editing === '__new__' && (
          <div style={{ borderTop: `1px solid ${theme.gray100}`, paddingTop: 14 }}>
            <ProductForm draft={draft} set={set} industry={industry} onSave={save} onCancel={() => setEditing(null)} company={company} setCompany={setCompanySel} searchCompanies={doSearchCompanies} disabled={disabled} saving={saving} />
          </div>
        )}
      </div>
    </Section>
  )
}

// Chip colours by delivery: a failed or unconfirmed delivery stands out (routeTone).
const CHIP_TONES = {
  gray: { color: theme.textDark, background: theme.gray100 },
  green: { color: theme.success, background: theme.successBg },
  amber: { color: theme.textDark, background: theme.warningBg, border: `1px solid ${theme.warning}` },
}

function ProductRouteChips({ routes, delivery = {}, companyNames, submitted, loaded }) {
  if (!routes || routes.length === 0) {
    // A draft product with no saved answer would reach neither a company nor a reviewer.
    return !submitted && loaded ? <div style={{ fontSize: 12, color: theme.textDark, marginTop: 4 }}>Company not saved yet. Select Edit, then Save product.</div> : null
  }
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
      {routes.map(r => {
        const d = delivery[r.route_id]
        return (
          <span
            key={r.route_id}
            title={`Selection: ${r.selection_kind}; status: ${r.status}${d?.attempts ? `; alert attempts: ${d.attempts}` : ''}`}
            style={{ fontSize: 11.5, fontWeight: 600, borderRadius: 999, padding: '2px 10px', whiteSpace: 'nowrap', ...CHIP_TONES[routeTone(r, d)] }}
          >
            {describeRoute(r, companyNames[r.responsible_business_id], { submitted, delivery: d })}
          </span>
        )
      })}
    </div>
  )
}

// What a suspected medicine and another one share. The last three are shown where the table has them (carehub_20270459).
function MedicineFields({ draft, set, endKey, batchRequired }) {
  return (
    <>
      <Input label="Generic name" value={draft.product_generic_name} onChange={v => set('product_generic_name', v)} />
      <Input label="Manufacturer" value={draft.manufacturer} onChange={v => set('manufacturer', v)} />
      <Input label={batchRequired ? 'Batch / lot number *' : 'Batch / lot number'} value={draft.batch_lot_number} onChange={v => set('batch_lot_number', v)} placeholder="Batch/lot" />
      <Input label="Expiry date" type="date" value={draft.expiry_date} onChange={v => set('expiry_date', v)} />
      <Input label="Dose" value={draft.dose} onChange={v => set('dose', v)} placeholder="e.g. 500mg 3x daily" />
      <Select label="Route" value={draft.route} onChange={v => set('route', v)} options={withStored(ROUTES, draft.route)} />
      <Input label="Frequency" value={draft.frequency} onChange={v => set('frequency', v)} />
      <Input label="Start date" type="date" value={draft.start_date} onChange={v => set('start_date', v)} />
      <Input label="Stop date" type="date" value={draft[endKey]} onChange={v => set(endKey, v)} helperText="Leave empty if it is still being taken." />
      <DurationFields draft={draft} set={set} label="Duration of use" />
      <Input label="Indication" value={draft.indication} onChange={v => set('indication', v)} placeholder="Why it was given" />
      {'action_taken' in draft && <Select label="Action taken with this medicine" value={draft.action_taken} onChange={v => set('action_taken', v)} options={MEDICINE_ACTIONS} />}
    </>
  )
}

function DurationFields({ draft, set, label }) {
  if (!('duration_value' in draft)) return null
  return (
    <>
      <Input label={label} type="number" min="0" step="any" value={draft.duration_value != null ? String(draft.duration_value) : ''} onChange={v => set('duration_value', v)}
        helperText={draft.duration ? `Recorded before in words: “${draft.duration}”` : undefined} />
      <Select label={`${label}: unit`} value={draft.duration_unit} onChange={v => set('duration_unit', v)} options={withStored(DURATION_UNITS, draft.duration_unit)} />
    </>
  )
}

function ProductForm({ draft, set, industry, onSave, onCancel, company, setCompany, searchCompanies, disabled, saving }) {
  return (
    <div>
      <div style={grid}>
        <Input label="Brand name *" value={draft.product_brand_name} onChange={v => set('product_brand_name', v)} placeholder="e.g. Ampiclox" required data-adr-field="product_brand_name" />
        <MedicineFields draft={draft} set={set} batchRequired={industry} endKey="stop_date" />
        {PRODUCT_DETAILS.filter(f => f.key in draft).map(f => (
          <Input key={f.key} label={f.label} value={draft[f.key]} onChange={v => set(f.key, v)} placeholder={f.placeholder} maxLength={f.max} />
        ))}
      </div>
      {/* A product copied into a follow-up keeps the routing of the first report: no second case at the company. */}
      {draft.source_row_id
        ? <p style={{ fontSize: 12.5, color: theme.textLight }}>The responsible company stays the one chosen on the first report.</p>
        : <CompanySelector value={company} onChange={setCompany} searchCompanies={searchCompanies} disabled={disabled} suggestedQuery={draft.manufacturer || ''} />}
      <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
        <Button variant="primary" size="sm" onClick={onSave} loading={saving} loadingText="Saving…">Save product</Button>
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={saving}>Cancel</Button>
      </div>
    </div>
  )
}

// ── Concomitant meds ─────────────────────────────────────────────────────────
const emptyMed = (extended) => (extended
  ? { name: '', product_generic_name: '', manufacturer: '', batch_lot_number: '', expiry_date: '', dose: '', route: '', frequency: '', start_date: '', end_date: '', indication: '', ...NAFDAC_MEDICINE }
  : { name: '', dose: '' })

function ConcomitantSection({ meds, onAdd, onUpdate, onRemove, disabled, extended, showToast }) {
  const [editing, setEditing] = useState(null) // a med_id, or '__new__'
  const [draft, setDraft] = useState(emptyMed(false))
  const [saving, setSaving] = useState(false)
  const set = (field, value) => setDraft(prev => ({ ...prev, [field]: value }))
  const start = (m) => { setDraft(m ? { ...m } : emptyMed(extended)); setEditing(m ? m.med_id : '__new__') }

  async function save() {
    if (saving) return
    const problem = draft.name.trim() ? childRowProblem(draft) : 'Give the medicine a name'
    if (problem) { showToast(problem, { type: 'warning' }); return }
    const row = normalizeChildRow(draft)
    setSaving(true)
    try {
      if (editing === '__new__') await onAdd(row)
      else await onUpdate(editing, row)
      setEditing(null)
    } catch (e) {
      showToast('Could not save the medicine. Check its values and try again', { type: 'error' })
    } finally {
      setSaving(false)
    }
  }

  const form = (
    <div style={{ padding: '12px 0' }}>
      <div style={grid}>
        <Input label="Medicine name" value={draft.name} onChange={v => set('name', v)} placeholder="e.g. Metformin" required />
        {extended ? <MedicineFields draft={draft} set={set} endKey="end_date" /> : <Input label="Dose" value={draft.dose} onChange={v => set('dose', v)} placeholder="e.g. 850mg daily" />}
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
        <Button variant="primary" size="sm" onClick={save} loading={saving} loadingText="Saving…">Save medication</Button>
        <Button variant="ghost" size="sm" onClick={() => setEditing(null)} disabled={saving}>Cancel</Button>
      </div>
    </div>
  )

  return (
    <Section title="Concomitant medications" sub="Other medicines taken at the same time that are not suspected, herbal and over-the-counter ones included (optional)."
      badge={!disabled && <Button variant="ghost" size="sm" onClick={() => start(null)} disabled={saving}><Plus size={14} /> Add medication</Button>}>
      {meds.length === 0 && !editing && <Empty icon={<AlertTriangle size={20} />} message="No other medicines recorded." />}
      {meds.map(m => (
        <div key={m.med_id} style={{ borderBottom: `1px solid ${theme.gray100}` }}>
          {editing === m.med_id ? form : (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', padding: '10px 0' }}>
              <div style={{ fontSize: 13, color: theme.textDark, minWidth: 0 }}><strong>{m.name}</strong>{[m.manufacturer, m.batch_lot_number, m.dose, m.route, durationText(m), m.indication, optionLabel(MEDICINE_ACTIONS, m.action_taken)].filter(Boolean).map(x => ` · ${x}`).join('')}</div>
              {!disabled && (
                <div style={{ display: 'flex', gap: 6 }}>
                  <Button variant="ghost" size="sm" onClick={() => start(m)} disabled={saving} aria-label={`Edit ${m.name}`}>Edit</Button>
                  <Button variant="ghost" size="sm" onClick={() => onRemove(m.med_id)} disabled={saving} aria-label={`Remove ${m.name}`}><Trash2 size={13} /></Button>
                </div>
              )}
            </div>
          )}
        </div>
      ))}
      {editing === '__new__' && form}
    </Section>
  )
}

// ── Reactions ────────────────────────────────────────────────────────────────
const emptyReaction = (extended = false) => ({
  ...(extended ? { end_date: '', seriousness_other_detail: '', duration_value: '', duration_unit: '' } : {}),
  reaction_description: '',
  onset_date: '',
  duration: '',
  severity: '',
  outcome: '',
  // Unanswered until the reporter chooses: "not asked" must not be stored as "no".
  seriousness_death: null,
  seriousness_life_threatening: null,
  seriousness_hospitalization: null,
  seriousness_disability: null,
  seriousness_congenital_anomaly: null,
  seriousness_other_medically_important: null,
  seriousness_unknown: [],
  action_taken: '',
  causality_assessment: '',
  dechallenge_result: '',
  rechallenge_result: '',
})

function ReactionsSection({ reactions, onAdd, onUpdate, onRemove, disabled, terminology, reactionExpected, onExpectedChange, showToast, extended }) {
  const [editing, setEditing] = useState(null)
  const [draft, setDraft] = useState(emptyReaction())
  // What was answered to "Was it serious?": Yes with nothing picked yet is not a No.
  const [serious, setSerious] = useState('')

  function startEdit(r) { setEditing(r.reaction_id); setDraft({ ...r }); setSerious(seriousnessChoice(answersOf(r))) }
  function startNew() { setEditing('__new__'); setDraft(emptyReaction(extended)); setSerious('') }
  async function save() {
    if (!draft.reaction_description || !draft.reaction_description.trim()) return
    if (!serious || CRITERIA.some(c => typeof draft[c.column] !== 'boolean')) {
      showToast('Say whether the reaction was serious. Choose Not sure if you do not know', { type: 'warning' })
      return
    }
    if (serious === 'yes' && !isSeriousRow(draft)) {
      showToast('Choose what made the reaction serious', { type: 'warning' })
      return
    }
    const problem = childRowProblem(draft)
    if (problem) { showToast(problem, { type: 'warning' }); return }
    // Blank date/enum inputs must persist as null — the raw '' draft trips the
    // database CHECK constraints and used to fail silently.
    const row = normalizeChildRow(draft)
    if ('seriousness_other_detail' in row && !row.seriousness_other_medically_important) row.seriousness_other_detail = null
    try {
      if (editing === '__new__') await onAdd(row)
      else await onUpdate(editing, row)
      setEditing(null)
    } catch (e) {
      showToast('Could not save the reaction. Check its values and try again', { type: 'error' })
    }
  }
  function set(field, value) { setDraft(prev => ({ ...prev, [field]: value })) }
  function chooseSerious(choice) {
    setSerious(choice)
    setDraft(prev => ({ ...prev, ...columnsOf(answersForChoice(choice, answersOf(prev))) }))
  }
  function setCriterion(key, answer) { setDraft(prev => ({ ...prev, ...columnsOf({ ...answersOf(prev), [key]: answer }) })) }

  return (
    <Section
      title={terminology.adrLabel}
      sub="Describe the reaction(s). At least one is required; its seriousness and outcome decide the reporting deadline."
      badge={!disabled && <Button variant="ghost" size="sm" onClick={startNew}><Plus size={14} /> Add reaction</Button>}
    >
      <div data-adr-field="reactions_section">
        <div style={{ marginBottom: 16 }}>
          <Select
            label="Was this expected for the product?"
            value={reactionExpected === null ? '' : reactionExpected ? 'expected' : 'unexpected'}
            onChange={v => onExpectedChange(v === '' ? null : v === 'expected')}
            options={[{ value: 'expected', label: 'Expected' }, { value: 'unexpected', label: 'Unexpected' }]}
            disabled={disabled}
          />
        </div>

        {reactions.length === 0 && !editing && (
          <Empty icon={<AlertTriangle size={20} />} message={`Add the ${terminology.adrLabel.toLowerCase()} description and seriousness.`} />
        )}

        {reactions.map(r => (
          <div key={r.reaction_id} style={{ borderBottom: `1px solid ${theme.gray100}`, padding: '12px 0' }}>
            {editing === r.reaction_id ? (
              <ReactionForm draft={draft} set={set} serious={serious} chooseSerious={chooseSerious} setCriterion={setCriterion} onSave={save} onCancel={() => setEditing(null)} />
            ) : (
              <div>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 800, fontSize: 13.5, color: theme.navy }}>{r.reaction_description}</div>
                    <div style={{ fontSize: 12, color: theme.textLight, marginTop: 2, lineHeight: 1.6 }}>
                      {[r.severity ? REACTION_SEVERITY_LABELS[r.severity] : null, r.outcome ? `Outcome: ${REACTION_OUTCOME_LABELS[r.outcome]}` : null, r.onset_date ? `Onset ${r.onset_date}` : null, r.end_date ? `Ended ${r.end_date}` : null, durationText(r) ? `Lasted ${durationText(r)}` : null].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                    {!disabled && <Button variant="ghost" size="sm" onClick={() => startEdit(r)}>Edit</Button>}
                    {!disabled && <Button variant="ghost" size="sm" onClick={() => onRemove(r.reaction_id)}><Trash2 size={13} /></Button>}
                  </div>
                </div>
                <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {CRITERIA.filter(c => r[c.column]).map(c => <Pill key={c.key} label={c.label} type="red" />)}
                  {!isSeriousRow(r) && <Pill label={seriousnessLabel(assessSeriousness([r]).serious)} type={assessSeriousness([r]).serious === null ? 'amber' : 'gray'} />}
                </div>
              </div>
            )}
          </div>
        ))}

        {editing === '__new__' && (
          <div style={{ borderTop: `1px solid ${theme.gray100}`, paddingTop: 14 }}>
            <ReactionForm draft={draft} set={set} serious={serious} chooseSerious={chooseSerious} setCriterion={setCriterion} onSave={save} onCancel={() => setEditing(null)} />
          </div>
        )}
      </div>
    </Section>
  )
}

const isSeriousRow = (r) => CRITERIA.some(c => r[c.column])

// A reaction row's six answers, and answers as its columns. "Not sure" is stored as false with the key kept apart, never as a No.
const answersOf = (row) => Object.fromEntries(CRITERIA.map(c => { const a = criterionAnswer(row, c); return [c.key, a === 'not_answered' ? '' : a] }))
const columnsOf = (answers) => ({
  ...Object.fromEntries(CRITERIA.map(c => [c.column, answers[c.key] ? answers[c.key] === 'yes' : null])),
  seriousness_unknown: CRITERIA.filter(c => answers[c.key] === 'not_sure').map(c => c.key),
})

function ReactionForm({ draft, set, serious, chooseSerious, setCriterion, onSave, onCancel }) {
  return (
    <div>
      <div style={grid}>
        <div style={{ gridColumn: '1 / -1' }}>
          <Textarea label="Reaction description *" rows={2} value={draft.reaction_description} onChange={v => set('reaction_description', v)} placeholder="e.g. Anaphylactic reaction, rash, nausea…" required data-adr-field="reaction_description" />
        </div>
        <Input label="Onset date" type="date" value={draft.onset_date} onChange={v => set('onset_date', v)} />
        {'duration_value' in draft ? <>
          <Input label="End date" type="date" value={draft.end_date} onChange={v => set('end_date', v)} helperText="Leave empty if it has not ended." />
          <DurationFields draft={draft} set={set} label="Duration" />
        </> : <Input label="Duration" value={draft.duration} onChange={v => set('duration', v)} placeholder="e.g. 2 hours, 3 days" />}
        <Select label="Severity *" value={draft.severity} onChange={v => set('severity', v)} options={severityOptions()} data-adr-field="severity" />
        <Select label="Outcome *" value={draft.outcome} onChange={v => set('outcome', v)} options={outcomeOptions()} data-adr-field="outcome" />
        {/* Asked for each medicine once its column is there; an answer given here before stays. */}
        {(!('duration_value' in draft) || draft.action_taken) && <Select label="Action taken" value={draft.action_taken} onChange={v => set('action_taken', v)} options={actionTakenOptions()} />}
        <Select label="Causality assessment" value={draft.causality_assessment} onChange={v => set('causality_assessment', v)} options={causalityOptions()} />
        <Select label="De-challenge result" value={draft.dechallenge_result} onChange={v => set('dechallenge_result', v)} options={dechallengeOptions()} />
        <Select label="Re-challenge result" value={draft.rechallenge_result} onChange={v => set('rechallenge_result', v)} options={rechallengeOptions()} />
      </div>

      <div style={{ marginTop: 14 }} data-adr-field="seriousness_fields">
        <Select label="Was it serious? *" placeholder="Choose" value={serious} onChange={chooseSerious} style={{ maxWidth: 320 }}
          options={[...YES_NO, { value: 'not_sure', label: 'Not sure' }]} helperText="Not the same as severity: a severe reaction may not be serious." />
        {serious === 'yes' && (
          <fieldset style={{ border: `1px solid ${theme.gray200}`, borderRadius: theme.radius.md, margin: '12px 0 0', padding: '10px 14px' }}>
            <legend style={{ fontSize: 12, fontWeight: 700, color: theme.gray600, padding: '0 6px' }}>What made it serious? Choose all that apply.</legend>
            <div style={{ display: 'grid', gap: 4, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
              {CRITERIA.map(c => (
                <label key={c.key} style={{ display: 'flex', gap: 10, alignItems: 'center', minHeight: 40, fontSize: 13, color: theme.textDark, cursor: 'pointer' }}>
                  <input type="checkbox" checked={draft[c.column] === true} onChange={e => setCriterion(c.key, e.target.checked ? 'yes' : 'no')} style={{ width: 18, height: 18, accentColor: theme.tealDeep }} />
                  {c.label}
                </label>
              ))}
            </div>
            {'seriousness_other_detail' in draft && draft.seriousness_other_medically_important === true && (
              <Input label="Describe the medically important condition" value={draft.seriousness_other_detail || ''} onChange={v => set('seriousness_other_detail', v)} maxLength={500} />
            )}
          </fieldset>
        )}
      </div>

      <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
        <Button variant="primary" size="sm" onClick={onSave}>Save reaction</Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

// ── Module-specific ──────────────────────────────────────────────────────────
function IndustrySection({ report, setField, newSafetySignal, setNewSafetySignal, disabled }) {
  return (
    <Section title="Regulatory details" sub="Industry / manufacturer-importer fields. Batch/lot, causality assessment and case narrative are mandatory.">
      <div style={grid}>
        <Input label="Batch / lot number *" value={report.batch_lot_number || ''} onChange={v => setField('batch_lot_number', v)} placeholder="Batch/lot" disabled={disabled} data-adr-field="regulatory_batch_lot_number" />
        <Select label="Causality assessment *" value={report.causality_assessment || ''} onChange={v => setField('causality_assessment', v)} options={causalityOptions()} disabled={disabled} data-adr-field="regulatory_causality_assessment" />
        <Input label="Naranjo score" type="number" value={report.naranjo_score != null ? String(report.naranjo_score) : ''} onChange={v => setField('naranjo_score', v === '' ? null : Number(v))} disabled={disabled} />
        <div style={{ gridColumn: '1 / -1' }}>
          <Textarea label="Case narrative summary *" rows={4} value={report.case_narrative_summary || ''} onChange={v => setField('case_narrative_summary', v)} placeholder="Chronological account of the event…" disabled={disabled} data-adr-field="case_narrative_summary" />
        </div>
        <div style={{ gridColumn: '1 / -1' }}>
          <Textarea label="Distribution / batch trace notes" rows={3} value={report.distribution_batch_trace_notes || ''} onChange={v => setField('distribution_batch_trace_notes', v)} placeholder="Batches distributed, locations, quantities…" disabled={disabled} />
        </div>
      </div>
      <div style={{ marginTop: 12 }}>
        <Toggle
          label="New safety signal"
          desc="Industry reports only. This applies the three day reporting deadline."
          value={newSafetySignal}
          onChange={setNewSafetySignal}
        />
      </div>
    </Section>
  )
}

const SKINCARE_REACTION_TYPES = [
  { value: 'irritation', label: 'Irritation' },
  { value: 'allergic_contact_dermatitis', label: 'Allergic contact dermatitis' },
  { value: 'photosensitivity', label: 'Photosensitivity' },
  { value: 'breakout', label: 'Breakout' },
  { value: 'other', label: 'Other' },
]

function SkincareSection({ report, setField, disabled }) {
  return (
    <Section title="Cosmetic details" sub="Skincare / aesthetic spa fields for an Adverse Cosmetic Event.">
      <div style={grid}>
        <Input label="Application site *" value={report.application_site || ''} onChange={v => setField('application_site', v)} placeholder="e.g. Face, hands" disabled={disabled} />
        <Select label="Cosmetic reaction type *" value={report.cosmetic_reaction_type || ''} onChange={v => setField('cosmetic_reaction_type', v)} options={SKINCARE_REACTION_TYPES} disabled={disabled} />
        <Select label="Onset timing" value={report.onset_timing || ''} onChange={v => setField('onset_timing', v)} options={[{ value: 'immediate', label: 'Immediate' }, { value: 'delayed', label: 'Delayed' }]} disabled={disabled} />
        <Select label="Resolution status" value={report.resolution_status || ''} onChange={v => setField('resolution_status', v)} options={[{ value: 'resolved', label: 'Resolved' }, { value: 'improving', label: 'Improving' }, { value: 'persistent', label: 'Persistent' }, { value: 'chronic', label: 'Chronic' }]} disabled={disabled} />
        <Select label="Discontinued use after event?" value={report.discontinued_use === true ? 'yes' : report.discontinued_use === false ? 'no' : ''} onChange={v => setField('discontinued_use', v === 'yes' ? true : v === 'no' ? false : null)} options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} disabled={disabled} />
      </div>
    </Section>
  )
}

// ── Hospital clinical details ────────────────────────────────────────────────
function HospitalSection({ report, setField, onUpload, uploading, disabled }) {
  const r = report
  return (
    <Section title="Clinical details" sub="Hospital / clinic fields. Ward/department and attending physician are mandatory before submission.">
      <div style={grid}>
        <Input label="Ward / department *" value={r.ward_department || ''} onChange={v => setField('ward_department', v)} placeholder="e.g. Ward 4, General Medicine" disabled={disabled} data-adr-field="ward_department" />
        <Input label="Attending physician *" value={r.attending_physician || ''} onChange={v => setField('attending_physician', v)} placeholder="Physician name" disabled={disabled} data-adr-field="attending_physician" />
        <div style={{ gridColumn: '1 / -1' }}>
          <Textarea label="Lab investigation notes" rows={3} value={r.lab_investigation_notes || ''} onChange={v => setField('lab_investigation_notes', v)} placeholder="Lab results, investigations relevant to the reaction…" disabled={disabled} />
        </div>
        <div style={{ gridColumn: '1 / -1' }}>
          <Textarea label="Comorbidities" rows={2} value={r.comorbidities || ''} onChange={v => setField('comorbidities', v)} placeholder="Pre-existing conditions relevant to the case…" disabled={disabled} />
        </div>
        <div style={{ gridColumn: '1 / -1' }}>
          <Textarea label="Treatment given for the reaction" rows={2} value={r.treatment_given_for_reaction || ''} onChange={v => setField('treatment_given_for_reaction', v)} placeholder="Treatment administered in response to the reaction…" disabled={disabled} />
        </div>
        <div style={{ gridColumn: '1 / -1' }}>
          <Toggle
            label="ICU admission required"
            desc="Whether the reaction required admission to intensive care."
            value={!!r.icu_admission}
            onChange={v => setField('icu_admission', v)}
            disabled={disabled}
          />
        </div>
      </div>

      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', marginTop: 16 }}>
        <AttachmentField
          label="Lab investigation attachment"
          url={r.lab_attachment_url || ''}
          onPick={file => onUpload(file, 'lab_attachment_url')}
          uploading={uploading}
          disabled={disabled}
        />
        <AttachmentField
          label="Discharge summary attachment"
          url={r.discharge_summary_attachment_url || ''}
          onPick={file => onUpload(file, 'discharge_summary_attachment_url')}
          uploading={uploading}
          disabled={disabled}
        />
      </div>
    </Section>
  )
}

// Small upload-or-link row for a single attachment column.
function AttachmentField({ label, url, onPick, uploading, disabled }) {
  const inputRef = useRef(null)
  return (
    <div style={{ border: `1px solid ${theme.gray200}`, borderRadius: theme.radius.md, padding: 12, background: 'white' }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: theme.gray600, marginBottom: 8 }}>{label}</div>
      <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={e => e.target.files && e.target.files[0] && onPick(e.target.files[0])} />
      {url ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <EvidenceFile value={url}>Open attachment ↗</EvidenceFile>
          {!disabled && (
            <Button variant="ghost" size="sm" onClick={() => inputRef.current && inputRef.current.click()} loading={uploading} loadingText="Uploading…">
              Replace
            </Button>
          )}
        </div>
      ) : (
        !disabled && (
          <Button variant="ghost" size="sm" onClick={() => inputRef.current && inputRef.current.click()} loading={uploading} loadingText="Uploading…">
            <Upload size={14} /> Upload
          </Button>
        )
      )}
    </div>
  )
}

// ── Evidence ─────────────────────────────────────────────────────────────────
function EvidenceSection({ photos, onUpload, onRemove, uploading, fileInputRef, disabled }) {
  return (
    <Section
      title="Evidence photos"
      sub="Photos of the product, packaging or the effect (optional, never blocks submission)."
      badge={!disabled && (
        <Button variant="ghost" size="sm" onClick={() => fileInputRef.current && fileInputRef.current.click()} disabled={uploading} loading={uploading} loadingText="Uploading…">
          <Camera size={14} /> Add photo
        </Button>
      )}
    >
      <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={e => e.target.files && e.target.files[0] && onUpload(e.target.files[0])} />

      {photos.length === 0 && (
        <Empty icon={<Camera size={20} />} message="No evidence photos yet. You can add photos of the product or of the effect. Photos are never required." />
      )}

      {photos.length > 0 && (
        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))' }}>
          {photos.map(p => (
            <div key={p.photo_id} style={{ border: `1px solid ${theme.gray200}`, borderRadius: theme.radius.md, overflow: 'hidden', background: 'white' }}>
              <EvidenceFile photo value={p.evidence_photo_file} label={p.evidence_photo_caption || 'Evidence photo'} />
              <div style={{ padding: '8px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ fontSize: 11.5, color: theme.textLight, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {EVIDENCE_PHOTO_TYPE_LABELS[p.evidence_photo_type] || 'Photo'}
                </div>
                {!disabled && <button onClick={() => onRemove(p.photo_id)} aria-label="Remove photo" style={{ background: 'none', border: 'none', color: theme.danger, cursor: 'pointer', padding: 2 }}><X size={14} /></button>}
              </div>
            </div>
          ))}
        </div>
      )}
    </Section>
  )
}

// ── Deadline banner ───────────────────────────────────────────────────────────
function DeadlineBanner({ status, deadline, createdAt, industry, ruleVersion }) {
  const palette = {
    overdue: { bg: theme.dangerBg, border: theme.danger, text: theme.danger, label: 'Overdue' },
    due_soon: { bg: theme.warningBg, border: theme.warning, text: theme.warning, label: 'Due soon' },
    on_track: { bg: theme.successBg, border: theme.success, text: theme.success, label: 'On track' },
  }[status] || { bg: theme.gray50, border: theme.gray200, text: theme.gray600, label: status || 'Unknown' }

  return (
    <div style={{ marginBottom: 20, padding: '14px 18px', borderRadius: theme.radius.md, background: palette.bg, border: `1px solid ${palette.border}` }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: theme.gray600, letterSpacing: '0.04em', textTransform: 'uppercase' }}>Submission deadline</div>
          <div style={{ fontSize: 17, fontWeight: 900, color: palette.text, marginTop: 2 }}>{fmtDeadline(deadline)}</div>
        </div>
        <Pill label={palette.label} type={status === 'overdue' ? 'red' : status === 'due_soon' ? 'amber' : 'green'} />
      </div>
      <div style={{ fontSize: 11.5, color: theme.gray600, marginTop: 6 }}>
        {industry
          ? status === 'overdue' ? 'Under 20% of the window remains (or the deadline has passed).'
            : status === 'due_soon' ? '20% to 50% of the reporting window remains.'
            : 'Over 50% of the reporting window remains.'
          : 'The deadline is fixed by the seriousness and expected/unexpected status of the reaction.'}
      </div>
      <div style={{ fontSize: 11.5, color: theme.gray600, marginTop: 4 }}>
        Rule: {ruleVersion || 'not recorded'} · Internal platform deadline. This is not a regulator confirmed submission deadline, and no action here confirms NAFDAC receipt.
      </div>
    </div>
  )
}

function calculateDeadlineFrom(report, isSerious, reactionExpected, newSafetySignal) {
  if (!report || !report.created_at) return null
  return adrValidation.computeDeadline(new Date(report.created_at), isSerious, reactionExpected, newSafetySignal)
}

function scalarFields(r) {
  const nafdac = hasNafdacFields(r) ? {
    reporter_given_name: r.reporter_given_name || null,
    reporter_family_name: r.reporter_family_name || null,
    reporter_email_receipt: r.reporter_email_receipt === true,
    patient_age_unit: r.patient_age === null || r.patient_age === undefined ? null : r.patient_age_unit || null,
    patient_pregnant: r.patient_gender === 'male' ? null : r.patient_pregnant ?? null,
    patient_lactating: r.patient_gender === 'male' ? null : r.patient_lactating ?? null,
    reaction_country: r.reaction_country || null,
    additional_comments: r.additional_comments || null,
  } : {}
  return {
    ...nafdac,
    reporter_name: r.reporter_name,
    reporter_qualification: r.reporter_qualification,
    reporter_facility_name: r.reporter_facility_name,
    reporter_phone: r.reporter_phone,
    reporter_email: r.reporter_email,
    reporter_license_number: r.reporter_license_number,
    reporter_consent_followup: r.reporter_consent_followup,
    reporter_anonymous_confirmed_by_facility: !!r.reporter_anonymous_confirmed_by_facility,
    patient_identifier: r.patient_identifier,
    patient_age: r.patient_age,
    patient_dob: r.patient_dob,
    patient_age_group: r.patient_age_group,
    patient_gender: r.patient_gender,
    patient_weight_kg: r.patient_weight_kg,
    patient_medical_history: r.patient_medical_history,
    reaction_expected: r.reaction_expected,
    new_safety_signal: !!r.new_safety_signal,
    batch_lot_number: r.batch_lot_number,
    causality_assessment: r.causality_assessment,
    case_narrative_summary: r.case_narrative_summary,
    naranjo_score: r.naranjo_score,
    distribution_batch_trace_notes: r.distribution_batch_trace_notes,
    application_site: r.application_site,
    cosmetic_reaction_type: r.cosmetic_reaction_type,
    onset_timing: r.onset_timing,
    discontinued_use: r.discontinued_use,
    resolution_status: r.resolution_status,
    ward_department: r.ward_department,
    attending_physician: r.attending_physician,
    lab_investigation_notes: r.lab_investigation_notes,
    lab_attachment_url: r.lab_attachment_url,
    comorbidities: r.comorbidities,
    icu_admission: r.icu_admission,
    treatment_given_for_reaction: r.treatment_given_for_reaction,
    discharge_summary_attachment_url: r.discharge_summary_attachment_url,
  }
}