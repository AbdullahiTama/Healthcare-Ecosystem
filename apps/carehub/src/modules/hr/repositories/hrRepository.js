import { sbFetch, sbUpload, sbSignUrl } from '../../../services/supabase'

// ── HR repository (carehub_20270328, _20270330, _20270331) ───────────────────────────────────────────────────────
// Reads go through row level security: each person sees only what their role allows (HR administration, employee
// managers, the line manager, the employee). Job changes, leave decisions, hiring, exits, reviews, formal actions and
// change requests are SECURITY DEFINER functions that check the caller on the server and write the audit trail, so a
// hidden button is never the only gate. `request`, `upload` and `sign` are injected so the tests run without a network.

const rpc = (request, name, body = {}) => request(`rpc/${name}`, { method: 'POST', body: JSON.stringify(body) })
const one = (r) => (Array.isArray(r) ? r[0] ?? null : r ?? null)
const enc = encodeURIComponent

export const HR_BUCKET = 'hr-documents'
export const HR_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
export const HR_FILE_MAX = 10 * 1024 * 1024

// Only the two structure tables can be renamed or switched off through these helpers.
const structureTable = (t) => {
  if (t !== 'hr_departments' && t !== 'hr_teams') throw new Error('Unknown structure table')
  return t
}
const safeName = (name) => String(name || 'file').toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '').slice(-80) || 'file'
const randomId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`)

export function fileProblem(file) {
  if (!file) return 'Choose a file'
  if (!HR_FILE_TYPES.includes(file.type)) return 'Upload a PDF, JPEG, PNG or WebP file'
  if (file.size > HR_FILE_MAX) return 'The file is larger than 10 MB'
  return ''
}

export function createHrRepository({ request = sbFetch, upload = sbUpload, sign = sbSignUrl } = {}) {
  // ── Employees and structure ─────────────────────────────────────────────────────────────────────────────────
  const employees = {
    list: (businessId) => request(`employees?business_id=eq.${businessId}&select=*&order=last_name.asc,first_name.asc`),
    get: async (id) => one(await request(`employees?id=eq.${id}&select=*`)),
    create: async (businessId, f) => one(await request('employees', {
      method: 'POST',
      body: JSON.stringify({
        business_id: businessId, first_name: f.first_name.trim(), last_name: f.last_name.trim(), preferred_name: f.preferred_name?.trim() || null,
        employee_number: f.employee_number?.trim() || null, work_email: f.work_email?.trim() || null, work_phone: f.work_phone?.trim() || null,
        job_title: f.job_title.trim(), department_id: f.department_id || null, team_id: f.team_id || null, manager_id: f.manager_id || null,
        employment_type: f.employment_type || 'full_time', start_date: f.start_date, status: f.status === 'active' ? 'active' : 'onboarding',
      }),
    })),
    // Contact details only: job, status and login changes go through change() below (the database refuses them here).
    updateContact: (id, f) => request(`employees?id=eq.${id}`, {
      method: 'PATCH', prefer: 'return=minimal',
      body: JSON.stringify({ preferred_name: f.preferred_name || null, employee_number: f.employee_number || null, work_email: f.work_email || null, work_phone: f.work_phone || null }),
    }),
    privateDetails: async (id) => one(await request(`employee_private_details?employee_id=eq.${id}&select=*`)),
    savePrivateDetails: (id, f) => request('employee_private_details?on_conflict=employee_id', {
      method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: JSON.stringify({ employee_id: id, ...f }),
    }),
    history: (id) => request(`employee_assignments?employee_id=eq.${id}&select=*&order=effective_date.desc,recorded_at.desc`),
    change: async (id, kind, effectiveDate, changes, reason) => one(await rpc(request, 'hr_change_assignment', {
      p_employee: id, p_kind: kind, p_effective_date: effectiveDate, p_changes: changes || {}, p_reason: reason,
    })),
    cancelChange: (assignmentId, reason) => rpc(request, 'hr_cancel_assignment', { p_assignment: assignmentId, p_reason: reason }),
    linkLogin: (id, staffId) => rpc(request, 'hr_link_staff', { p_employee: id, p_staff_id: staffId || null }),
    offboard: async (id, exitDate, reason, note) => one(await rpc(request, 'hr_offboard_employee', { p_employee: id, p_exit_date: exitDate, p_exit_reason: reason, p_note: note })),
    rehire: async (id, startDate, jobTitle, reason) => one(await rpc(request, 'hr_rehire_employee', { p_employee: id, p_start_date: startDate, p_job_title: jobTitle || null, p_reason: reason })),
  }
  const structure = {
    departments: (businessId) => request(`hr_departments?business_id=eq.${businessId}&select=*&order=name.asc`),
    teams: (businessId) => request(`hr_teams?business_id=eq.${businessId}&select=*&order=name.asc`),
    addDepartment: (businessId, name, parentId) => request('hr_departments', { method: 'POST', body: JSON.stringify({ business_id: businessId, name: name.trim(), parent_id: parentId || null }) }),
    addTeam: (businessId, name, departmentId) => request('hr_teams', { method: 'POST', body: JSON.stringify({ business_id: businessId, name: name.trim(), department_id: departmentId || null }) }),
    rename: (table, id, name) => request(`${structureTable(table)}?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify({ name: name.trim() }) }),
    setActive: (table, id, active) => request(`${structureTable(table)}?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify({ active: !!active }) }),
  }

  // ── Documents (private bucket; files open through short-lived signed links) ───────────────────────────────────
  const documents = {
    list: (employeeId) => request(`employee_documents?employee_id=eq.${employeeId}&archived_at=is.null&select=*&order=uploaded_at.desc`),
    async add({ businessId, employeeId, file, category, title, expiresOn = null, shared = true }) {
      const problem = fileProblem(file)
      if (problem) throw new Error(problem)
      const path = `${businessId}/${employeeId}/${randomId()}-${safeName(file.name)}`
      await upload(HR_BUCKET, path, file, file.type, 'Upload failed')
      return one(await request('employee_documents', {
        method: 'POST',
        body: JSON.stringify({ employee_id: employeeId, category, title: title.trim(), storage_path: path, mime_type: file.type, size_bytes: file.size, expires_on: expiresOn || null, shared_with_employee: shared }),
      }))
    },
    open: (doc) => sign(HR_BUCKET, doc.storage_path, 300),
    archive: (id) => request(`employee_documents?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify({ archived_at: new Date().toISOString() }) }),
  }

  // ── Leave ───────────────────────────────────────────────────────────────────────────────────────────────────
  const leave = {
    types: (businessId) => request(`hr_leave_types?business_id=eq.${businessId}&select=*&order=name.asc`),
    addType: (businessId, f) => request('hr_leave_types', { method: 'POST', body: JSON.stringify({ business_id: businessId, ...f }) }),
    updateType: (id, f) => request(`hr_leave_types?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify(f) }),
    holidays: (businessId, year) => request(`hr_holidays?business_id=eq.${businessId}&holiday_date=gte.${year}-01-01&holiday_date=lte.${year}-12-31&select=*&order=holiday_date.asc`),
    addHoliday: (businessId, date, name) => request('hr_holidays', { method: 'POST', body: JSON.stringify({ business_id: businessId, holiday_date: date, name: name.trim() }) }),
    entitlements: (businessId, year) => request(`hr_leave_entitlements?business_id=eq.${businessId}&year=eq.${year}&select=*`),
    setEntitlement: (employeeId, typeId, year, days, note) => request('hr_leave_entitlements?on_conflict=employee_id,leave_type_id,year', {
      method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: JSON.stringify({ employee_id: employeeId, leave_type_id: typeId, year, days: Number(days), note: note || null }),
    }),
    requests: (businessId, { status, from, to } = {}) => request(`hr_leave_requests?business_id=eq.${businessId}${status ? `&status=eq.${status}` : ''}${from ? `&end_date=gte.${from}` : ''}${to ? `&start_date=lte.${to}` : ''}&select=*&order=start_date.desc&limit=500`),
    myRequests: (employeeId) => request(`hr_leave_requests?employee_id=eq.${employeeId}&select=*&order=start_date.desc&limit=200`),
    balances: (employeeId, year) => rpc(request, 'hr_leave_balances', { p_employee: employeeId, p_year: year }),
    request: async (employeeId, f) => one(await rpc(request, 'hr_request_leave', {
      p_employee: employeeId, p_type: f.leave_type_id, p_start: f.start_date, p_end: f.end_date, p_reason: f.reason || null, p_document: f.document_id || null,
    })),
    decide: async (id, approve, reason) => one(await rpc(request, 'hr_decide_leave', { p_request: id, p_approve: approve, p_reason: reason || null })),
    cancel: async (id, reason) => one(await rpc(request, 'hr_cancel_leave', { p_request: id, p_reason: reason || null })),
    attachDocument: (id, documentId) => rpc(request, 'hr_attach_leave_document', { p_request: id, p_document: documentId }),
    absence: (businessId, from, to) => rpc(request, 'hr_team_absence', { p_business: businessId, p_from: from, p_to: to }),
  }

  // ── Recruitment and onboarding ──────────────────────────────────────────────────────────────────────────────
  const recruitment = {
    vacancies: (businessId) => request(`hr_vacancies?business_id=eq.${businessId}&select=*&order=created_at.desc`),
    saveVacancy: (businessId, f, id) => (id
      ? request(`hr_vacancies?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify(f) })
      : request('hr_vacancies', { method: 'POST', body: JSON.stringify({ business_id: businessId, ...f }) })),
    applicants: (vacancyId) => request(`hr_applicants?vacancy_id=eq.${vacancyId}&select=*&order=created_at.desc`),
    addApplicant: (vacancyId, f) => request('hr_applicants', { method: 'POST', body: JSON.stringify({ vacancy_id: vacancyId, ...f }) }),
    async uploadCv(businessId, applicantKey, file) {
      const problem = fileProblem(file)
      if (problem) throw new Error(problem)
      const path = `${businessId}/recruitment/${applicantKey}/${randomId()}-${safeName(file.name)}`
      await upload(HR_BUCKET, path, file, file.type, 'Upload failed')
      return path
    },
    openCv: (path) => sign(HR_BUCKET, path, 300),
    events: (applicantId) => request(`hr_applicant_events?applicant_id=eq.${applicantId}&select=*&order=created_at.desc`),
    move: (applicantId, stage, note) => rpc(request, 'hr_move_applicant', { p_applicant: applicantId, p_stage: stage, p_note: note || null }),
    note: (applicantId, kind, note, rating, interviewAt) => rpc(request, 'hr_add_applicant_note', {
      p_applicant: applicantId, p_kind: kind, p_note: note, p_rating: rating ? Number(rating) : null, p_interview_at: interviewAt || null,
    }),
    hire: (applicantId, f) => rpc(request, 'hr_hire_applicant', {
      p_applicant: applicantId, p_start_date: f.start_date, p_job_title: f.job_title || null, p_employment_type: f.employment_type || null,
      p_department: f.department_id || null, p_template: f.template_id || null,
    }),
  }
  const onboarding = {
    templates: (businessId) => request(`hr_onboarding_templates?business_id=eq.${businessId}&select=*&order=name.asc`),
    saveTemplate: (businessId, f, id) => (id
      ? request(`hr_onboarding_templates?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify(f) })
      : request('hr_onboarding_templates', { method: 'POST', body: JSON.stringify({ business_id: businessId, ...f }) })),
    tasks: (businessId) => request(`hr_onboarding_tasks?business_id=eq.${businessId}&select=*&order=due_date.asc.nullslast`),
    myTasks: (employeeId) => request(`hr_onboarding_tasks?employee_id=eq.${employeeId}&select=*&order=due_date.asc.nullslast`),
    start: (employeeId, templateId) => rpc(request, 'hr_start_onboarding', { p_employee: employeeId, p_template: templateId }),
    addTask: (employeeId, f) => request('hr_onboarding_tasks', { method: 'POST', body: JSON.stringify({ employee_id: employeeId, ...f }) }),
    setStatus: (taskId, status, note) => request(`hr_onboarding_tasks?id=eq.${taskId}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify({ status, note: note || null }) }),
    completeMine: (taskId, note) => rpc(request, 'hr_complete_my_onboarding_task', { p_task: taskId, p_note: note || null }),
  }

  // ── Performance, training, formal actions ───────────────────────────────────────────────────────────────────
  const performance = {
    cycles: (businessId) => request(`hr_review_cycles?business_id=eq.${businessId}&select=*&order=start_date.desc`),
    saveCycle: (businessId, f, id) => (id
      ? request(`hr_review_cycles?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify(f) })
      : request('hr_review_cycles', { method: 'POST', body: JSON.stringify({ business_id: businessId, ...f }) })),
    startAppraisals: (cycleId) => rpc(request, 'hr_start_appraisals', { p_cycle: cycleId, p_employees: null }),
    appraisals: (filter) => request(`hr_appraisals?${filter}&select=*&order=created_at.desc`),
    submitSelf: (id, text) => rpc(request, 'hr_submit_self_review', { p_appraisal: id, p_assessment: text }),
    complete: (id, f) => rpc(request, 'hr_complete_appraisal', { p_appraisal: id, p_assessment: f.assessment, p_rating: Number(f.rating), p_strengths: f.strengths || null, p_development: f.development || null }),
    acknowledge: (id, comment) => rpc(request, 'hr_acknowledge_appraisal', { p_appraisal: id, p_comment: comment || null }),
    objectives: (filter) => request(`hr_objectives?${filter}&select=*&order=created_at.desc`),
    addObjective: (f) => request('hr_objectives', { method: 'POST', body: JSON.stringify(f) }),
    updateObjective: (id, f) => request(`hr_objectives?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify(f) }),
    feedback: (employeeId) => request(`hr_feedback?employee_id=eq.${employeeId}&select=*&order=created_at.desc`),
    giveFeedback: (employeeId, kind, body, shared) => request('hr_feedback', { method: 'POST', prefer: 'return=minimal', body: JSON.stringify({ employee_id: employeeId, kind, body, shared_with_employee: shared }) }),
  }
  const training = {
    list: (filter) => request(`hr_training_records?${filter}&archived_at=is.null&select=*&order=expires_on.asc.nullslast`),
    add: (employeeId, f) => request('hr_training_records', { method: 'POST', body: JSON.stringify({ employee_id: employeeId, ...f }) }),
    update: (id, f) => request(`hr_training_records?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify(f) }),
  }
  const actions = {
    list: (filter) => request(`hr_actions?${filter}&select=*&order=effective_date.desc`),
    record: (employeeId, f) => rpc(request, 'hr_record_action', {
      p_employee: employeeId, p_kind: f.kind, p_title: f.title, p_details: f.details, p_effective_date: f.effective_date,
      p_expires_on: f.expires_on || null, p_shared: f.shared !== false, p_document: f.document_id || null,
    }),
    withdraw: (id, reason) => rpc(request, 'hr_withdraw_action', { p_action: id, p_reason: reason }),
    respond: (id, response) => rpc(request, 'hr_respond_to_action', { p_action: id, p_response: response || null }),
  }

  // ── Self-service changes ────────────────────────────────────────────────────────────────────────────────────
  const changes = {
    list: (filter) => request(`hr_change_requests?${filter}&select=*&order=requested_at.desc&limit=200`),
    request: async (employeeId, fields, reason) => one(await rpc(request, 'hr_request_change', { p_employee: employeeId, p_changes: fields, p_reason: reason || null })),
    decide: (id, approve, note) => rpc(request, 'hr_decide_change', { p_request: id, p_approve: approve, p_note: note || null }),
    cancel: (id) => rpc(request, 'hr_cancel_change', { p_request: id }),
  }

  // ── Reports and audit ───────────────────────────────────────────────────────────────────────────────────────
  const reports = {
    headcount: (businessId, asOf, includeBranches) => rpc(request, 'hr_report_headcount', { p_business: businessId, p_as_of: asOf || null, p_include_branches: !!includeBranches }),
    turnover: async (businessId, from, to, includeBranches) => one(await rpc(request, 'hr_report_turnover', { p_business: businessId, p_from: from, p_to: to, p_include_branches: !!includeBranches })),
    leave: (businessId, from, to) => rpc(request, 'hr_report_leave', { p_business: businessId, p_from: from, p_to: to }),
    attendance: (businessId, from, to) => rpc(request, 'hr_report_attendance', { p_business: businessId, p_from: from, p_to: to }),
    audit: (businessId, scope, limit = 100) => request(`hr_audit_events?business_id=eq.${businessId}${scope ? `&scope=eq.${enc(scope)}` : ''}&select=id,scope,entity,entity_id,action,before,after,actor_email,created_at&order=created_at.desc&limit=${limit}`),
  }

  // The signed-in person's own employee record(s), through RLS (self).
  const me = {
    employee: async (businessId, staffId) => (staffId ? one(await request(`employees?business_id=eq.${businessId}&staff_id=eq.${staffId}&select=*`)) : null),
  }

  return { employees, structure, documents, leave, recruitment, onboarding, performance, training, actions, changes, reports, me }
}

export const hrRepository = createHrRepository()
