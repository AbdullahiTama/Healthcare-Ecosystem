import { useCallback, useEffect, useRef, useState } from 'react'
import { seriousnessChoice } from '@care-ecosystem/shared-pharmacovigilance'
import { SERIOUSNESS_KEYS } from './constants.js'

// ── Draft lifecycle + autosave (CareFind safety report) ────────────────────
// Server rows are the source of truth (confidential data never sits in
// localStorage). Local state holds in-progress edits; the report row
// autosaves on a debounce; child entities persist on step continue and at
// submit. Transient network failures surface as a retryable banner — the
// server keeps the last saved state, so nothing is silently lost.

export function blankReporter(prefill = {}) {
  return {
    name: '', givenName: '', familyName: '', emailReceipt: false, qualification: '', phone: '', email: '',
    consentFollowup: null, anonymousConfirmed: false, facilityName: '', ...prefill,
  }
}

export function blankDraft(prefill = {}) {
  return {
    reporter: blankReporter(prefill.reporter),
    patient: { identifier: '', gender: '', age: '', ageUnit: '', dob: '', ageGroup: '', weightKg: '', pregnant: null, lactating: null, country: '', medicalHistory: '' },
    products: [],
    reactions: [],
    meds: [],
    extra: { conditions: '', notes: '', narrative: '' },
    attachments: [],
  }
}

// One medicine, suspected (in `products`) or not (in `meds`): the same answers either way.
export function blankProduct() {
  return {
    brandName: '', genericName: '', manufacturer: '', batchLot: '', expiryDate: '',
    dose: '', route: '', frequency: '', indication: '', startDate: '', stopDate: '',
    durationValue: '', durationUnit: '', actionTaken: '',
    company: { kind: 'unknown', businessId: '', businessName: '', candidateName: '' },
  }
}

export function blankReaction() {
  return {
    description: '', severity: '', outcome: '', onsetDate: '', endDate: '', otherDetail: '', duration: '', durationValue: '', durationUnit: '',
    serious: '', // 'yes' | 'no' | 'not_sure': kept apart so that Yes stays chosen before a criterion is
    seriousness: Object.fromEntries(SERIOUSNESS_KEYS.map((k) => [k, ''])),
  }
}

// Map server rows back onto the wizard draft shape (resume path).
export function rowToDraft(report, { products = [], meds = [], reactions = [], photos = [], routes = [] } = {}) {
  const routeByProduct = new Map((routes || []).map((r) => [r.product_id, r]))
  return {
    reporter: {
      name: report.reporter_name || '',
      givenName: report.reporter_given_name || '',
      familyName: report.reporter_family_name || '',
      emailReceipt: report.reporter_email_receipt === true,
      qualification: report.reporter_qualification || '',
      phone: report.reporter_phone || '',
      email: report.reporter_email || '',
      consentFollowup: report.reporter_consent_followup ?? null,
      anonymousConfirmed: report.reporter_anonymous_confirmed_by_facility === true,
      facilityName: report.reporter_facility_name || '',
    },
    patient: {
      identifier: report.patient_identifier || '',
      gender: report.patient_gender || '',
      age: report.patient_age ?? '',
      ageUnit: report.patient_age_unit || '',
      pregnant: report.patient_pregnant ?? null,
      lactating: report.patient_lactating ?? null,
      country: report.reaction_country || '',
      dob: report.patient_dob || '',
      ageGroup: report.patient_age_group || '',
      weightKg: report.patient_weight_kg ?? '',
      medicalHistory: report.patient_medical_history || '',
    },
    products: products.map((p) => ({
      product_id: p.product_id,
      // Copied from the version before: its company was asked, and routed, on the first report.
      sourceRowId: p.source_row_id || null,
      brandName: p.product_brand_name || '',
      ...medicineAnswers(p),
      stopDate: p.stop_date || '',
      company: routeToCompany(routeByProduct.get(p.product_id)),
    })),
    reactions: reactions.map((r) => ({
      reaction_id: r.reaction_id,
      description: r.reaction_description || '',
      severity: r.severity || '',
      outcome: r.outcome || '',
      onsetDate: r.onset_date || '',
      endDate: r.end_date || '',
      otherDetail: r.seriousness_other_detail || '',
      duration: r.duration || '',
      durationValue: r.duration_value ?? '',
      durationUnit: r.duration_unit || '',
      ...storedSeriousness(r),
    })),
    meds: meds.map((m) => ({ ...blankProduct(), med_id: m.med_id, brandName: m.name || '', ...medicineAnswers(m), stopDate: m.end_date || '' })),
    // Without the column for them (carehub_20270459 not applied), the notes are where they were: in the narrative.
    extra: 'additional_comments' in report
      ? { conditions: report.comorbidities || '', notes: report.additional_comments || '', narrative: report.case_narrative_summary || '' }
      : { conditions: report.comorbidities || '', notes: report.case_narrative_summary || '', narrative: '' },
    attachments: photos.map((p) => ({ photo_id: p.photo_id, path: p.evidence_photo_file, caption: p.evidence_photo_caption || '' })),
  }
}

const medicineAnswers = (p) => ({
  genericName: p.product_generic_name || '',
  manufacturer: p.manufacturer || '',
  batchLot: p.batch_lot_number || '',
  expiryDate: p.expiry_date || '',
  dose: p.dose || '',
  route: p.route || '',
  frequency: p.frequency || '',
  indication: p.indication || '',
  startDate: p.start_date || '',
  durationValue: p.duration_value ?? '',
  durationUnit: p.duration_unit || '',
  actionTaken: p.action_taken || '',
})

function storedSeriousness(r) {
  const seriousness = Object.fromEntries(SERIOUSNESS_KEYS.map((k) => [k, r[`seriousness_${k}`] === true ? 'yes' : ((r.seriousness_unknown || []).includes(k) ? 'not_sure' : 'no')]))
  return { seriousness, serious: seriousnessChoice(seriousness) }
}

function routeToCompany(route) {
  if (!route) return { kind: 'unknown', businessId: '', businessName: '', candidateName: '' }
  if (route.selection_kind === 'verified') {
    return { kind: 'verified', businessId: route.responsible_business_id || '', businessName: '', candidateName: '' }
  }
  if (route.selection_kind === 'unverified_candidate') {
    return { kind: 'unverified_candidate', businessId: '', businessName: '', candidateName: route.candidate_name || '' }
  }
  return { kind: 'unknown', businessId: '', businessName: '', candidateName: '' }
}

const AUTOSAVE_MS = 1500

export function useSafetyDraft(repository, prefill) {
  const [draft, setDraftState] = useState(() => blankDraft(prefill))
  const [reportId, setReportId] = useState(null)
  const [reportNumber, setReportNumber] = useState(null)
  // Whether the database has the fields of NAFDAC's form (carehub_20270459). Without them the form is the earlier one.
  const [extended, setExtended] = useState(false)
  const [status, setStatus] = useState('new') // new|loading|ready|saving|saved|error|submitting|submitted
  const [error, setError] = useState(null)
  const [lastSavedAt, setLastSavedAt] = useState(null)
  const timer = useRef(null)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const reportRef = useRef(null)
  // Snapshot of the last successfully persisted draft. The autosave effect
  // only schedules a save when the live draft differs from this — without
  // the comparison, the saved->effect->save cycle would PATCH forever.
  const lastPersisted = useRef(null)

  const setDraft = useCallback((updater) => {
    setDraftState((prev) => (typeof updater === 'function' ? updater(prev) : { ...prev, ...updater }))
  }, [])

  const persistRow = useCallback(async (id, snapshot) => {
    const row = await repository.updateDraft(id, snapshot)
    setReportNumber(row.report_number || null)
    setLastSavedAt(new Date())
    return row
  }, [repository])

  // Debounced autosave of the report row (reporter/patient/extra sections).
  // Fires only when the draft differs from the last persisted snapshot.
  useEffect(() => {
    if (status !== 'ready' && status !== 'saved' && status !== 'error') return
    if (!reportRef.current) return
    const snapshot = JSON.stringify(draftRef.current)
    if (snapshot === lastPersisted.current) return
    clearTimeout(timer.current)
    timer.current = setTimeout(async () => {
      setStatus('saving')
      try {
        await persistRow(reportRef.current, draftRef.current)
        lastPersisted.current = JSON.stringify(draftRef.current)
        setStatus('saved')
        setError(null)
      } catch (e) {
        setStatus('error')
        setError('Could not save your draft. Check your connection and try again. Your last saved version is kept.')
      }
    }, AUTOSAVE_MS)
    return () => clearTimeout(timer.current)
  }, [draft, status, persistRow])

  // Returns the saved report when one was opened (null for a new one, or a failure).
  const start = useCallback(async (existingId = null) => {
    setStatus('loading')
    setError(null)
    try {
      setExtended(await repository.supportsNafdacFields())
      if (existingId) {
        const full = await repository.getDraftWithDetails(existingId)
        if (!full) throw new Error('Draft not found. It may have been submitted or deleted.')
        reportRef.current = full.report_id
        setReportId(full.report_id)
        setReportNumber(full.report_number || null)
        const resumed = rowToDraft(full, full)
        lastPersisted.current = JSON.stringify(resumed)
        setDraftState(resumed)
        setStatus('ready')
        return full
      } else {
        const row = await repository.createDraft(blankDraft(prefill))
        reportRef.current = row.report_id
        setReportId(row.report_id)
        setReportNumber(row.report_number || null)
        lastPersisted.current = JSON.stringify(blankDraft(prefill))
        setDraftState(blankDraft(prefill))
      }
      setStatus('ready')
    } catch (e) {
      setStatus('error')
      setError(e.message || 'Could not start your report. Please retry.')
    }
    return null
  }, [repository, prefill])

  const saveNow = useCallback(async () => {
    if (!reportRef.current) return
    setStatus('saving')
    try {
      await persistRow(reportRef.current, draftRef.current)
      lastPersisted.current = JSON.stringify(draftRef.current)
      setStatus('saved')
      setError(null)
    } catch (e) {
      setStatus('error')
      setError('Could not save your draft. Check your connection and try again. Your last saved version is kept.')
      throw e
    }
  }, [persistRow])

  return { draft, setDraft, extended, reportId, reportNumber, status, setStatus, error, setError, lastSavedAt, start, saveNow }
}
