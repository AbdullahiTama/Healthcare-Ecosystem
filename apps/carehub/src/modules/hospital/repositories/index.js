import { sbFetch } from '../../../services/supabase'

// ── Hospital repository ───────────────────────────────────────────────────────
// Data access for the Hospital Model screens (pages/dashboard/hospital). The clinical writes that must happen
// together go through the database functions of carehub_20270125_hospital_identity_and_workflow, which check the
// caller's clinical role and write all-or-nothing; reads stay plain PostgREST, scoped by business and by the
// role policies of carehub_20270124_hospital_access. docs/architecture/Hospital-Phase-0.md
//
// The only outside dependency is `request`, with sbFetch's shape: (path, options) => Promise<rows>. Tests bind a
// recording transport.
export function createHospitalRepository(request = sbFetch) {
  const rpc = (name, args) => request('rpc/' + name, { method: 'POST', body: JSON.stringify(args) })
  // The encounter a request belongs to (its patient_id column refers to the encounter since Phase 2).
  const PATIENT = 'patient:encounters(full_name,reg_no,status)'

  return {
    /** Clients of the business matching a name or phone (Reception's "existing patient" search). */
    async searchClients(businessId, term, limit = 8) {
      const q = String(term || '').trim()
      if (q.length < 2) return []
      // PostgREST or=() takes comma-separated conditions: commas, parentheses and the ilike wildcards (* and %) are
      // stripped from the user's text so it cannot change the filter.
      const safe = encodeURIComponent(q.replace(/[,()*%]+/g, ' ').replace(/\s+/g, ' ').trim())
      return request(
        `clients?business_id=eq.${businessId}&or=(full_name.ilike.*${safe}*,phone.ilike.*${safe}*)` +
        `&select=id,full_name,phone,email,date_of_birth,gender,address,next_of_kin_name,next_of_kin_phone,insurance` +
        `&order=full_name.asc&limit=${limit}`,
      )
    },

    /** Opens a visit at triage for an existing client (clientId) or a new one (client details). */
    registerVisit({ businessId, clientId = null, client = {}, visit = {} }) {
      return rpc('register_hospital_visit', { p_business_id: businessId, p_client_id: clientId, p_client: client, p_visit: visit })
    },

    /** Saves a consultation with its prescription, lab and imaging requests, all or nothing. */
    completeConsultation({ patientId, consultation, medicines, lab, imaging }) {
      return rpc('complete_hospital_consultation', {
        p_patient_id: patientId, p_consultation: consultation, p_medicines: medicines, p_lab: lab, p_imaging: imaging,
      })
    },

    // ── Phase 1 (carehub_20270208_hospital_foundation; docs/architecture/Hospital-Phase-1-Foundation.md) ──

    /** The caller's clinical modules and whether they may configure the facility: the database's own answer. */
    myAccess(businessId) {
      return rpc('hospital_my_access', { p_business_id: businessId })
    },

    /** Triage's vitals and the move to the doctor, together. The nurse's name comes from the session. */
    recordTriage({ patientId, vitals }) {
      return rpc('record_hospital_triage', { p_patient_id: patientId, p_vitals: vitals })
    },

    /** The lab's results, the request completed and a thread note, together; once per request. */
    completeLabRequest({ requestId, results, summary = '' }) {
      return rpc('complete_lab_request', { p_request_id: requestId, p_results: results, p_summary: summary })
    },

    /** A visit with the patient's details (from their client record), the latest triage and the thread. Audited as a view. */
    encounterSummary(patientId) {
      return rpc('hospital_encounter_summary', { p_patient_id: patientId })
    },

    /** A signed addendum on a consultation (Phase 3); the author comes from the session. */
    addAddendum({ consultationId, note }) {
      return rpc('add_consultation_addendum', { p_consultation_id: consultationId, p_note: note })
    },

    /** Records that a lab request, scan or prescription was opened (Phase 3 view audit). */
    recordView({ patientId, record }) {
      return rpc('record_hospital_audit_event', { p_patient_id: patientId, p_event: 'view', p_detail: { record } })
    },

    /** The hospital's staff who can take a consultation (role grants the Doctor module), for Reception. */
    clinicians(businessId) {
      return rpc('hospital_clinicians', { p_business_id: businessId })
    },

    /** The facility's active rooms (theatres, procedure rooms) and other units, for scheduling a procedure. */
    procedureUnits(businessId) {
      return request(`hospital_units?business_id=eq.${businessId}&active=is.true&kind=in.(department,unit,room,service_point,ward)` +
        `&select=id,name,kind,parent_id&order=name.asc`)
    },

    /** The facility's active departments, units, wards and service points, for choosing a visit's unit. */
    visitUnits(businessId) {
      return request(`hospital_units?business_id=eq.${businessId}&active=is.true&kind=in.(department,unit,ward,service_point)` +
        `&select=id,name,kind,parent_id&order=name.asc`)
    },

    // ── Patient and encounter foundation (carehub_20270212; docs/architecture/Hospital-Patient-and-Encounter-Foundation.md) ──

    /** Patients of the hospital by name, phone or registration number, with their last visit. */
    searchPatients(businessId, query) {
      const q = String(query || '').trim()
      if (q.length < 2) return Promise.resolve([])
      return rpc('hospital_patient_search', { p_business_id: businessId, p_query: q, p_limit: 20 })
    },

    /** Possible duplicates of the given details (never merged automatically), each with its reasons. */
    possibleDuplicates({ businessId, fullName = '', dateOfBirth = '', phone = '', excludeClientId = null }) {
      return rpc('hospital_find_possible_duplicates', {
        p_business_id: businessId, p_full_name: fullName, p_date_of_birth: dateOfBirth || null, p_phone: phone || null,
        p_exclude_client_id: excludeClientId,
      })
    },

    /** Records a review of two records: 'distinct' (reception or owner) or 'merged' into keepClientId (owner). */
    resolveDuplicate({ businessId, keepClientId, otherClientId, decision, reason }) {
      return rpc('hospital_resolve_duplicate', {
        p_business_id: businessId, p_keep_client_id: keepClientId, p_other_client_id: otherClientId, p_decision: decision, p_reason: reason,
      })
    },

    /** The patient's visits at this hospital with type, source, department, attending and routes. */
    patientEncounters(clientId) {
      return rpc('hospital_patient_encounters', { p_client_id: clientId })
    },

    /** The patient's typed timeline, filtered by the caller's modules. Audited as a view. */
    patientTimeline(clientId) {
      return rpc('hospital_patient_timeline', { p_client_id: clientId })
    },

    /** Signed documents (and the caller's drafts) with their amendments; doctors and triage only. */
    patientDocuments(clientId) {
      return rpc('hospital_patient_documents', { p_client_id: clientId })
    },

    /** The patient's allergies (clinical modules only; RLS returns none to others). */
    patientAllergies(clientId) {
      return request(`patient_allergies?client_id=eq.${clientId}&order=recorded_at.desc&select=*`)
    },

    /** A new draft (documentId null) or a change to the caller's draft; sign=true signs it. */
    saveDocument({ patientId, documentId = null, noteType, title, body, sign = false }) {
      return rpc('save_clinical_document', {
        p_patient_id: patientId, p_document_id: documentId, p_note_type: noteType, p_title: title, p_body: body, p_sign: sign,
      })
    },

    /** An addendum, or a correction with its reason, on a signed document. */
    amendDocument({ documentId, kind, body, reason = null }) {
      return rpc('amend_clinical_document', { p_document_id: documentId, p_kind: kind, p_body: body, p_reason: reason })
    },

    recordAllergy({ patientId, substance, reaction = null, severity = null, criticality = null }) {
      return rpc('record_patient_allergy', {
        p_patient_id: patientId, p_substance: substance, p_reaction: reaction, p_severity: severity, p_criticality: criticality,
      })
    },

    setAllergyStatus({ allergyId, status, reason }) {
      return rpc('set_patient_allergy_status', { p_allergy_id: allergyId, p_status: status, p_reason: reason })
    },

    /** Moves an open visit to another department or clinician, with the reason. */
    routeEncounter({ patientId, unitId = null, attendingStaffId = null, reason }) {
      return rpc('route_hospital_encounter', { p_patient_id: patientId, p_unit_id: unitId, p_attending_staff_id: attendingStaffId, p_reason: reason })
    },

    // ── Nursing and consultation workflows (carehub_20270213; docs/architecture/Hospital-Nursing-and-Consultation.md) ──

    /** The triage scale in use, the facility's observations, and (doctors) the active consultation templates. */
    clinicalForms(businessId) {
      return rpc('hospital_clinical_forms', { p_business_id: businessId })
    },
    /** Open visits waiting for triage or under nursing care, most urgent first. */
    nursingQueue(businessId) {
      return rpc('hospital_nursing_queue', { p_business_id: businessId })
    },
    /** Visits waiting for the doctor: escalated first, then priority and arrival. */
    doctorQueue(businessId) {
      return rpc('hospital_doctor_queue', { p_business_id: businessId })
    },
    /** The hospital's nurses (role grants Triage). */
    nurses(businessId) {
      return rpc('hospital_nurses', { p_business_id: businessId })
    },
    /** Takes the patient (staffId null: the caller) or assigns another nurse. */
    assignNurse({ patientId, staffId = null }) {
      return rpc('assign_triage_nurse', { p_patient_id: patientId, p_staff_id: staffId })
    },
    /** An initial assessment (sends the patient to the doctor) or a reassessment; final once recorded. */
    recordAssessment({ patientId, assessment }) {
      return rpc('record_triage_assessment', { p_patient_id: patientId, p_assessment: assessment })
    },
    amendAssessment({ triageId, kind, body, reason = null }) {
      return rpc('amend_triage_assessment', { p_triage_id: triageId, p_kind: kind, p_body: body, p_reason: reason })
    },
    raiseEscalation({ patientId, urgency, reason }) {
      return rpc('raise_clinical_escalation', { p_patient_id: patientId, p_urgency: urgency, p_reason: reason })
    },
    /** A doctor acknowledges ('acknowledge') or resolves ('resolve', with what was done) an escalation. */
    respondEscalation({ escalationId, action, resolution = null }) {
      return rpc('respond_clinical_escalation', { p_escalation_id: escalationId, p_action: action, p_resolution: resolution })
    },
    carePlan(patientId) {
      return rpc('hospital_care_plan', { p_patient_id: patientId })
    },
    addCarePlanItem({ patientId, item }) {
      return rpc('add_care_plan_item', { p_patient_id: patientId, p_item: item })
    },
    recordCarePlanEvent({ itemId, kind, note = null, reason = null }) {
      return rpc('record_care_plan_event', { p_item_id: itemId, p_kind: kind, p_note: note, p_reason: reason })
    },

    // ── Prescription and hospital pharmacy (carehub_20270214; docs/architecture/Hospital-Pharmacy.md) ──

    /** Open prescriptions (to review, to dispense, waiting for the prescriber), then those closed in the last days. */
    pharmacyQueue(businessId, closedDays = 2) {
      return rpc('hospital_pharmacy_queue', { p_business_id: businessId, p_closed_days: closedDays })
    },
    /** One prescription traced end to end (patient, visit, prescriber, items, reviews, dispensing with stock). Audited. */
    prescriptionDetail(prescriptionId) {
      return rpc('hospital_prescription_detail', { p_prescription_id: prescriptionId })
    },
    /** Pharmacy: 'verify', 'clarify' (with the question) or 'reject' (with the reason). */
    reviewPrescription({ prescriptionId, action, note = null }) {
      return rpc('review_prescription', { p_prescription_id: prescriptionId, p_action: action, p_note: note })
    },
    /** Pharmacy: [{ item_id, quantity, product_id?, batch_id?, note? }] or [{ item_id, unavailable: true, reason }]. */
    dispenseItems({ prescriptionId, lines }) {
      return rpc('dispense_prescription_items', { p_prescription_id: prescriptionId, p_lines: lines })
    },
    /** Doctors: prescriptions the pharmacy is waiting on them for. */
    prescriptionQueries(businessId) {
      return rpc('hospital_prescription_queries', { p_business_id: businessId })
    },
    /** Doctor: 'answer' the pharmacy's question or 'cancel' the prescription, with the text. */
    respondPrescriptionReview({ prescriptionId, action, note }) {
      return rpc('respond_prescription_review', { p_prescription_id: prescriptionId, p_action: action, p_note: note })
    },
    /** Doctor: a prescription outside a consultation, optionally replacing one not yet dispensed from. */
    issuePrescription({ patientId, items, notes = '', replaces = null }) {
      return rpc('issue_prescription', { p_patient_id: patientId, p_items: items, p_notes: notes, p_replaces: replaces })
    },
    /** The patient's medication record at this hospital (doctors and the pharmacy). */
    patientMedications(clientId) {
      return rpc('hospital_patient_medications', { p_client_id: clientId })
    },

    // ── Catalogues, orders, results and review (carehub_20270216; docs/architecture/Hospital-Orders-and-Results.md) ──

    /** The hospital's active lab test and imaging catalogue (doctors, lab, imaging). */
    catalogue(businessId) {
      return rpc('hospital_catalogue', { p_business_id: businessId })
    },
    /** Orders tests or scans on an open visit (doctor); lab and imaging as from orderPayload. */
    placeOrders({ patientId, lab, imaging }) {
      return rpc('place_orders', { p_patient_id: patientId, p_lab: lab, p_imaging: imaging })
    },
    /** The lab's worklist: open requests, and those finished in the last days. */
    labWorklist(businessId, days = 2) {
      return rpc('hospital_lab_worklist', { p_business_id: businessId, p_days: days })
    },
    /** One lab request with the patient's sex and age, the release rule and each line's entries. Audited. */
    labRequestDetail(requestId) {
      return rpc('hospital_lab_request_detail', { p_request_id: requestId })
    },
    /** Enters (or changes, or amends, with a reason) the results of one line, with comments. The database works out the flags. */
    recordLabResults({ itemId, values, reason = null, comment = null, comments = null }) {
      return rpc('record_lab_results', { p_item_id: itemId, p_values: values, p_reason: reason, p_comment: comment, p_comments: comments })
    },
    /** Validates completed results (an authorised laboratory member); released at once if the hospital chooses. */
    validateLabResults(itemIds, note = null) {
      return rpc('validate_lab_results', { p_item_ids: itemIds, p_note: note })
    },
    /** Releases validated results to the clinician. */
    releaseLabResults(itemIds) {
      return rpc('release_lab_results', { p_item_ids: itemIds })
    },
    /** Accepts requested tests (when the hospital uses acceptance). */
    acceptLabItems(itemIds) {
      return rpc('accept_lab_items', { p_item_ids: itemIds })
    },
    /** Records a specimen collected for tests of one order (type defaults to the catalogue's; time defaults to now). */
    collectSpecimen({ itemIds, specimenType = null, collectedAt = null, site = null }) {
      return rpc('collect_specimen', { p_item_ids: itemIds, p_specimen_type: specimenType, p_collected_at: collectedAt, ...(site ? { p_site: site } : {}) })
    },
    /** Records receipt of a specimen in the laboratory. */
    receiveSpecimen(specimenId, condition = null) {
      return rpc('receive_specimen', { p_specimen_id: specimenId, ...(condition ? { p_condition: condition } : {}) })
    },
    /** Rejects a specimen with a reason; its tests wait for a new collection. */
    rejectSpecimen({ specimenId, reason }) {
      return rpc('reject_specimen', { p_specimen_id: specimenId, p_reason: reason })
    },
    /** Starts processing tests whose specimen was received (when the hospital uses that step). */
    startLabProcessing(itemIds) {
      return rpc('start_lab_processing', { p_item_ids: itemIds })
    },
    /** Tests waiting for a specimen (laboratory or nurse; no results). */
    specimensToCollect(businessId) {
      return rpc('hospital_specimens_to_collect', { p_business_id: businessId })
    },
    /** Open and escalated critical results (doctors and the laboratory). */
    criticalAlerts(businessId) {
      return rpc('hospital_critical_alerts', { p_business_id: businessId })
    },
    /** Escalates critical results past the hospital's time to acknowledge; returns how many. */
    escalateCriticalAlerts(businessId) {
      return rpc('hospital_escalate_critical_alerts', { p_business_id: businessId })
    },
    /** Records contact about a critical result (for example, a call to the clinician). */
    recordCriticalContact({ alertId, note }) {
      return rpc('record_critical_contact', { p_alert_id: alertId, p_note: note })
    },
    /** The patient's released results across their visits (doctors). Audited. */
    patientResults(clientId) {
      return rpc('hospital_patient_results', { p_client_id: clientId })
    },
    /** Cancels a test not yet released, with a reason (doctor or lab). */
    cancelLabItem({ itemId, reason }) {
      return rpc('cancel_lab_item', { p_item_id: itemId, p_reason: reason })
    },
    /** Imaging's worklist. */
    imagingWorklist(businessId, days = 2) {
      return rpc('hospital_imaging_worklist', { p_business_id: businessId, p_days: days })
    },
    /** One scan with its reports and the release rule. Audited. */
    imagingDetail(requestId) {
      return rpc('hospital_imaging_detail', { p_request_id: requestId })
    },
    /** Enters (or amends, with a reason) a scan's report; it waits for release. */
    reportImaging({ requestId, findings, impression, technique = '', reportUrl = '', reason = null }) {
      return rpc('report_imaging', { p_request_id: requestId, p_findings: findings, p_impression: impression, p_technique: technique, p_report_url: reportUrl, p_reason: reason })
    },
    /** Releases a scan's report. */
    releaseImaging(requestId) {
      return rpc('release_imaging', { p_request_id: requestId })
    },
    /** Cancels a scan not yet released, with a reason (doctor or imaging). */
    cancelImaging({ requestId, reason }) {
      return rpc('cancel_imaging', { p_request_id: requestId, p_reason: reason })
    },

    // ── Radiology (carehub_20270217; docs/architecture/Hospital-Radiology-and-Reports.md) ──
    /** Books (or rebooks) an examination: when (an ISO instant), the room, a note for the patient. */
    // The machine and the length are sent only where the database has them (carehub_20270437).
    scheduleImaging({ requestId, scheduledFor, location = null, note = null, equipmentId = null, minutes = null, staffId = null }) {
      return rpc('schedule_imaging', { p_request_id: requestId, p_scheduled_for: scheduledFor, p_location: location, p_note: note,
        ...(equipmentId || minutes ? { p_equipment_id: equipmentId, p_duration_minutes: minutes } : {}), ...(staffId ? { p_staff_id: staffId } : {}) })
    },
    /** Records the examination as performed by the signed-in member (now, unless a time is given). */
    performImaging({ requestId, performedAt = null, note = null }) {
      return rpc('perform_imaging', { p_request_id: requestId, p_performed_at: performedAt, p_note: note })
    },
    /** Saves the report being written; after release it is an amendment (its reason is needed to submit it). */
    saveImagingDraft({ requestId, technique = null, findings = null, impression = null, reason = null, reportUrl = null }) {
      return rpc('save_imaging_draft', { p_request_id: requestId, p_technique: technique, p_findings: findings, p_impression: impression, p_reason: reason, p_report_url: reportUrl })
    },
    /** Submits the draft for verification; the signed-in member is the reporting professional. */
    submitImagingReport(requestId) {
      return rpc('submit_imaging_report', { p_request_id: requestId })
    },
    /** A verifier sends the report back for changes, saying what to change. */
    returnImagingReport({ requestId, reason }) {
      return rpc('return_imaging_report', { p_request_id: requestId, p_reason: reason })
    },
    /** Verifies the report, which releases it to the doctor and issues the report document. */
    verifyImagingReport({ requestId, note = null }) {
      return rpc('verify_imaging_report', { p_request_id: requestId, p_note: note })
    },
    /** Links the examination's images: a DICOM Study Instance UID and/or an https viewer link. */
    attachImagingStudy({ requestId, studyUid = null, viewerUrl = null }) {
      return rpc('attach_imaging_study', { p_request_id: requestId, p_study_instance_uid: studyUid, p_viewer_url: viewerUrl })
    },

    // ── Issued reports (carehub_20270217): read and printed as issued, never regenerated ──
    /** The documents of a visit (patientId) or of a patient across visits (clientId) the member may read, without content. */
    issuedReports({ patientId = null, clientId = null }) {
      return rpc('hospital_issued_reports', { p_patient_id: patientId, p_client_id: clientId })
    },
    /** One document with its stored HTML (audited as a view). */
    issuedReport(reportId) {
      return rpc('hospital_issued_report', { p_report_id: reportId })
    },
    /** Records a print (or reprint) and returns the stored HTML to print. */
    printReport(reportId) {
      return rpc('record_report_print', { p_report_id: reportId })
    },
    /** Issues the document for released results that have none (subjectType: 'lab_request' | 'imaging_request'). */
    issueReport({ subjectType, subjectId }) {
      return rpc('issue_clinical_report', { p_subject_type: subjectType, p_subject_id: subjectId })
    },
    /** A visit's lab lines and scans, with entries, reports and acknowledgements (doctor). Audited. */
    visitResults(patientId) {
      return rpc('hospital_visit_results', { p_patient_id: patientId })
    },
    /** Released results no doctor has acknowledged in their current version, critical first. */
    resultsInbox(businessId) {
      return rpc('hospital_results_inbox', { p_business_id: businessId })
    },
    /** Acknowledges results: items [{ type: 'lab_item' | 'imaging', id }]; a critical result needs a note. */
    acknowledgeResults({ items, note = null }) {
      return rpc('acknowledge_results', { p_items: items, p_note: note })
    },

    // ── Continuity of care and communication (carehub_20270219; docs/architecture/Hospital-Continuity-and-Communication.md) ──
    /** The hospital's clinical members by account (for task owners, message recipients, handover receivers). */
    careMembers(businessId) {
      return rpc('hospital_care_members', { p_business_id: businessId })
    },
    /** The appointment book from one day to another (up to 31 days), optionally one department or clinician, and open requests. */
    appointments({ businessId, from, to = null, unitId = null, clinicianStaffId = null }) {
      return rpc('hospital_appointments', { p_business_id: businessId, p_from: from, p_to: to, p_unit_id: unitId, p_clinician_staff_id: clinicianStaffId })
    },
    /** One appointment with its trail and its patient messages. */
    appointmentDetail(appointmentId) {
      return rpc('hospital_appointment_detail', { p_id: appointmentId })
    },
    /** Books an appointment. details: starts_at (ISO), duration_minutes, unit_id, clinician_staff_id, visit_type, service, follow_up_id, rebooked_from_id. */
    bookAppointment({ businessId, clientId, details }) {
      return rpc('hospital_book_appointment', { p_business_id: businessId, p_client_id: clientId, p_details: details })
    },
    /** Turns an online request into a booking on a patient record. */
    confirmAppointment({ appointmentId, clientId, details }) {
      return rpc('hospital_confirm_appointment', { p_id: appointmentId, p_client_id: clientId, p_details: details })
    },
    /** Moves a booked appointment (new time, department or clinician), with the reason. */
    rescheduleAppointment({ appointmentId, details, reason }) {
      return rpc('hospital_reschedule_appointment', { p_id: appointmentId, p_details: details, p_reason: reason })
    },
    cancelAppointment({ appointmentId, reason }) {
      return rpc('hospital_cancel_appointment', { p_id: appointmentId, p_reason: reason })
    },
    markArrived(appointmentId) {
      return rpc('hospital_mark_arrived', { p_id: appointmentId })
    },
    /** Opens the visit for the appointment (registration through the database) and links it. */
    checkInAppointment({ appointmentId, visit = {} }) {
      return rpc('hospital_check_in_appointment', { p_id: appointmentId, p_visit: visit })
    },
    markMissed(appointmentId) {
      return rpc('hospital_mark_missed', { p_id: appointmentId })
    },
    /** The patient's consent per channel, preferences and which channels can be used (contacts masked). */
    contactProfile(clientId) {
      return rpc('hospital_contact_profile', { p_client_id: clientId })
    },
    /** Records the patient's answer for one channel: granted or withdrawn, and how it was given. */
    recordConsent({ clientId, channel, granted, source, note = null }) {
      return rpc('record_contact_consent', { p_client_id: clientId, p_channel: channel, p_granted: granted, p_source: source, p_note: note })
    },
    setContactPreferences({ clientId, channels, doNotContact = false }) {
      return rpc('set_contact_preferences', { p_client_id: clientId, p_channels: channels, p_do_not_contact: doNotContact })
    },
    /** The patient's messages with each attempt. */
    patientCommunications(clientId) {
      return rpc('hospital_patient_communications', { p_client_id: clientId })
    },
    /** Messages that failed, were not sent or will retry (last 30 days), and counts by status (reception). */
    communicationIssues(businessId) {
      return rpc('hospital_communication_issues', { p_business_id: businessId })
    },
    retryCommunication(communicationId) {
      return rpc('retry_hospital_communication', { p_id: communicationId })
    },
    stopCommunication({ communicationId, reason }) {
      return rpc('cancel_hospital_communication', { p_id: communicationId, p_reason: reason })
    },
    /** The reminders job: scheduled, last run, failures, this hospital's messages and overdue tasks. */
    continuityHealth(businessId) {
      return rpc('hospital_continuity_health', { p_business_id: businessId })
    },
    /** Runs the reminders job now for this hospital (owner or hospital administrator). */
    runContinuity(businessId) {
      return rpc('run_hospital_continuity', { p_business_id: businessId })
    },
    careInbox(businessId) {
      return rpc('hospital_care_inbox', { p_business_id: businessId })
    },
    /** One conversation (participants only); marks it read. */
    careThread(threadId) {
      return rpc('hospital_care_thread', { p_thread_id: threadId })
    },
    /** A new message (recipients: account ids; patientId: a visit) or a reply (replyTo: a message id). */
    sendCareMessage({ businessId, recipients = null, body, patientId = null, replyTo = null }) {
      return rpc('send_care_message', { p_business_id: businessId, p_recipient_user_ids: recipients, p_body: body, p_patient_id: patientId, p_reply_to: replyTo })
    },
    /** Tasks: scope 'mine' | 'created' | 'patient' | 'all'. */
    taskList({ businessId, scope = 'mine', patientId = null, includeClosed = false }) {
      return rpc('hospital_task_list', { p_business_id: businessId, p_scope: scope, p_patient_id: patientId, p_include_closed: includeClosed })
    },
    taskDetail(taskId) {
      return rpc('hospital_task_detail', { p_task_id: taskId })
    },
    /** details: title, detail, owner_user_id, priority, due_at (ISO), patient_id. */
    createTask({ businessId, details }) {
      return rpc('create_hospital_task', { p_business_id: businessId, p_details: details })
    },
    /** action: 'start' | 'complete' (note) | 'cancel' (note = reason) | 'reassign' (ownerUserId, note). */
    updateTask({ taskId, action, note = null, ownerUserId = null }) {
      return rpc('update_hospital_task', { p_task_id: taskId, p_action: action, p_note: note, p_owner_user_id: ownerUserId })
    },
    /** The caller's work queues (only those their modules allow), with counts and first items. */
    workQueues(businessId) {
      return rpc('hospital_work_queues', { p_business_id: businessId })
    },
    handoverList({ businessId, scope = 'mine' }) {
      return rpc('hospital_handover_list', { p_business_id: businessId, p_scope: scope })
    },
    handoverDetail(handoverId) {
      return rpc('hospital_handover_detail', { p_id: handoverId })
    },
    /** details: shift ('morning' | 'afternoon' | 'night'), shift_date, to_user_id, unit_id, summary. */
    createHandover({ businessId, details }) {
      return rpc('create_handover', { p_business_id: businessId, p_details: details })
    },
    /** item: patient_id, situation, background, assessment, recommendation, risk, task_title, task_due_at, task_priority. */
    saveHandoverItem({ handoverId, item }) {
      return rpc('save_handover_item', { p_handover_id: handoverId, p_item: item })
    },
    removeHandoverItem(itemId) {
      return rpc('remove_handover_item', { p_item_id: itemId })
    },
    giveHandover(handoverId) {
      return rpc('give_handover', { p_id: handoverId })
    },
    acknowledgeHandover({ handoverId, note = null }) {
      return rpc('acknowledge_handover', { p_id: handoverId, p_note: note })
    },

    // ── Extended hospital services (carehub_20270220; docs/architecture/Hospital-Extended-Services.md) ──
    setExtendedService({ businessId, service, enabled }) {
      return rpc('hospital_set_extended_service', { p_business_id: businessId, p_service: service, p_enabled: !!enabled })
    },
    bedBoard(businessId) {
      return rpc('hospital_bed_board', { p_business_id: businessId })
    },
    inpatients({ businessId, wardId = null }) {
      return rpc('hospital_inpatients', { p_business_id: businessId, p_ward_unit_id: wardId })
    },
    admission(admissionId) {
      return rpc('hospital_admission', { p_admission_id: admissionId })
    },
    /** details: reason, urgency, requested_ward_id, requested_ward_note. */
    requestAdmission({ patientId, details }) {
      return rpc('hospital_request_admission', { p_encounter_id: patientId, p_details: details })
    },
    /** decision 'approve' (details: ward_unit_id, bed_unit_id, attending_staff_id, note) or 'decline' (details: note). */
    decideAdmission({ admissionId, decision, details = {} }) {
      return rpc('hospital_decide_admission', { p_admission_id: admissionId, p_decision: decision, p_details: details })
    },
    cancelAdmission({ admissionId, reason }) {
      return rpc('hospital_cancel_admission', { p_admission_id: admissionId, p_reason: reason })
    },
    allocateBed({ admissionId, bedId }) {
      return rpc('hospital_allocate_bed', { p_admission_id: admissionId, p_bed_unit_id: bedId })
    },
    releaseBed({ admissionId, reason }) {
      return rpc('hospital_release_bed', { p_admission_id: admissionId, p_reason: reason })
    },
    /** details: to_ward_unit_id, to_bed_unit_id, reason, condition_summary, outstanding_actions. */
    transferPatient({ admissionId, details }) {
      return rpc('hospital_transfer_patient', { p_admission_id: admissionId, p_details: details })
    },
    setBedState({ bedId, state, note = null }) {
      return rpc('hospital_set_bed_state', { p_bed_unit_id: bedId, p_state: state, p_note: note })
    },
    medicationChart(admissionId) {
      return rpc('hospital_medication_chart', { p_admission_id: admissionId })
    },
    /** details: outcome, administered_at, scheduled_for, dose_given, route, reason. */
    recordAdministration({ itemId, details }) {
      return rpc('hospital_record_administration', { p_item_id: itemId, p_details: details })
    },
    voidAdministration({ administrationId, reason }) {
      return rpc('hospital_void_administration', { p_administration_id: administrationId, p_reason: reason })
    },
    dischargeSummary(admissionId) {
      return rpc('hospital_discharge_summary', { p_admission_id: admissionId })
    },
    startDischargeSummary(admissionId) {
      return rpc('hospital_start_discharge_summary', { p_admission_id: admissionId })
    },
    /** payload: hospital_course, instructions, follow_up_plan, items[], medications[] (each list replaced whole). */
    saveDischargeSummary({ summaryId, payload }) {
      return rpc('hospital_save_discharge_summary', { p_summary_id: summaryId, p_payload: payload })
    },
    signDischargeSummary(summaryId) {
      return rpc('hospital_sign_discharge_summary', { p_summary_id: summaryId })
    },
    addDischargeAddendum({ summaryId, kind, body, reason = null }) {
      return rpc('hospital_add_discharge_addendum', { p_summary_id: summaryId, p_kind: kind, p_body: body, p_reason: reason })
    },
    /** details: destination (home | other_facility | against_advice | deceased), note. */
    dischargePatient({ admissionId, details }) {
      return rpc('hospital_discharge_patient', { p_admission_id: admissionId, p_details: details })
    },
    /** filter: status ('open' | a status), encounter_id, admission_id. */
    procedures({ businessId, filter = {} }) {
      return rpc('hospital_procedures_list', { p_business_id: businessId, p_filter: filter })
    },
    procedure(procedureId) {
      return rpc('hospital_procedure', { p_procedure_id: procedureId })
    },
    /** details: name, code, indication, urgency, unit_id. */
    requestProcedure({ patientId, details }) {
      return rpc('hospital_request_procedure', { p_encounter_id: patientId, p_details: details })
    },
    /** details: starts_at, duration_minutes, unit_id, performer_staff_id, reason (when moving it). */
    scheduleProcedure({ procedureId, details }) {
      return rpc('hospital_schedule_procedure', { p_procedure_id: procedureId, p_details: details })
    },
    /** details: fit_to_proceed, summary, answers (the hospital's checklist). */
    assessProcedure({ procedureId, details }) {
      return rpc('hospital_assess_procedure', { p_procedure_id: procedureId, p_details: details })
    },
    /** details: given_by, given_by_name, relationship, method, risks_discussed, document_ref. */
    recordProcedureConsent({ procedureId, details }) {
      return rpc('hospital_record_procedure_consent', { p_procedure_id: procedureId, p_details: details })
    },
    withdrawProcedureConsent({ consentId, reason }) {
      return rpc('hospital_withdraw_procedure_consent', { p_consent_id: consentId, p_reason: reason })
    },
    startProcedure({ procedureId, consentExceptionReason = null }) {
      return rpc('hospital_start_procedure', { p_procedure_id: procedureId, p_details: consentExceptionReason ? { consent_exception_reason: consentExceptionReason } : {} })
    },
    /** details: note_title, note_body, outcome. */
    completeProcedure({ procedureId, details }) {
      return rpc('hospital_complete_procedure', { p_procedure_id: procedureId, p_details: details })
    },
    cancelProcedure({ procedureId, reason }) {
      return rpc('hospital_cancel_procedure', { p_procedure_id: procedureId, p_reason: reason })
    },
    /** details: observed_at, items [{ code, label, value, unit }], note. */
    recordProcedureObservations({ procedureId, details }) {
      return rpc('hospital_record_procedure_observations', { p_procedure_id: procedureId, p_details: details })
    },
    /** filter: box ('all' | 'outgoing' | 'incoming'), status ('open' | a status), encounter_id. */
    referrals({ businessId, filter = {} }) {
      return rpc('hospital_referrals_list', { p_business_id: businessId, p_filter: filter })
    },
    /** details: destination_kind, destination_unit_id | destination_name, reason, clinical_summary, urgency. */
    createReferral({ patientId, details }) {
      return rpc('hospital_create_referral', { p_encounter_id: patientId, p_details: details })
    },
    /** action: acknowledge | accept | decline | complete | cancel. */
    referralAction({ referralId, action, note = null }) {
      return rpc('hospital_referral_action', { p_referral_id: referralId, p_action: action, p_note: note })
    },
    registers(businessId) {
      return rpc('hospital_registers', { p_business_id: businessId })
    },
    registerPatient({ businessId, clientId }) {
      return rpc('hospital_register_patient', { p_business_id: businessId, p_client_id: clientId })
    },
    enrolInRegister({ businessId, clientId, registerKey, details = {} }) {
      return rpc('hospital_register_enrol', { p_business_id: businessId, p_client_id: clientId, p_register_key: registerKey, p_details: details })
    },
    endEnrolment({ enrolmentId, reason }) {
      return rpc('hospital_register_end', { p_enrolment_id: enrolmentId, p_reason: reason })
    },
    /** details: kind, item_code, value, unit, note, performed_at, encounter_id. */
    recordRegisterEntry({ enrolmentId, details }) {
      return rpc('hospital_register_record', { p_enrolment_id: enrolmentId, p_details: details })
    },
    voidRegisterEntry({ entryId, reason }) {
      return rpc('hospital_register_void_entry', { p_entry_id: entryId, p_reason: reason })
    },
    careGaps({ businessId, registerKey = null }) {
      return rpc('hospital_register_gaps', { p_business_id: businessId, p_register_key: registerKey })
    },
    createRecalls({ businessId, registerKey = null }) {
      return rpc('hospital_create_recalls', { p_business_id: businessId, p_register_key: registerKey })
    },
    recalls({ businessId, status = 'open' }) {
      return rpc('hospital_recalls_list', { p_business_id: businessId, p_status: status })
    },
    /** action: book (details.appointment_id) | done | cancel (details.note). */
    recallAction({ recallId, action, details = {} }) {
      return rpc('hospital_recall_action', { p_recall_id: recallId, p_action: action, p_details: details })
    },

    /** Lab requests of the business, newest first, with the patient's name and number. */
    labRequests(businessId) {
      return request(`lab_requests?business_id=eq.${businessId}&order=created_at.desc&select=*,${PATIENT}`)
    },

    /** Imaging requests of the business, newest first, with the patient's name and number. */
    imagingRequests(businessId) {
      return request(`imaging_requests?business_id=eq.${businessId}&order=created_at.desc&select=*,${PATIENT}`)
    },
  }
}

export const hospitalRepository = createHospitalRepository()
