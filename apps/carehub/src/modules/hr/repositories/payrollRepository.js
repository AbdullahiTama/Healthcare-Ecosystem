import { sbFetch } from '../../../services/supabase'

// ── Payroll repository (carehub_20270331_hr_advanced.sql) ────────────────────────────────────────────────────────────
// Every payroll table is readable only with canManagePayroll (row level security). Pay versions, adjustments,
// calculation, approval, payment records and cancellation are SECURITY DEFINER functions that check the caller,
// enforce separation of duties and write the payroll audit trail. Payroll here records and calculates; it does not
// move money and computes no tax or statutory deduction: those are business-defined components.
// Employees read their own payslips through hr_my_payslips / hr_payslip, and only once a period is approved.

const rpc = (request, name, body = {}) => request(`rpc/${name}`, { method: 'POST', body: JSON.stringify(body) })
const one = (r) => (Array.isArray(r) ? r[0] ?? null : r ?? null)

export function createPayrollRepository({ request = sbFetch } = {}) {
  return {
    settings: async (businessId) => one(await request(`hr_payroll_settings?business_id=eq.${businessId}&select=*`)),
    saveSettings: (businessId, f) => request('hr_payroll_settings?on_conflict=business_id', {
      method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
      body: JSON.stringify({ business_id: businessId, currency: f.currency || 'NGN', deduct_unpaid_leave: !!f.deduct_unpaid_leave, deduct_absence: !!f.deduct_absence }),
    }),
    components: (businessId) => request(`hr_pay_components?business_id=eq.${businessId}&select=*&order=kind.asc,name.asc`),
    saveComponent: (businessId, f, id) => (id
      ? request(`hr_pay_components?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify({ name: f.name.trim(), description: f.description || null, active: f.active !== false }) })
      : request('hr_pay_components', { method: 'POST', body: JSON.stringify({ business_id: businessId, name: f.name.trim(), kind: f.kind, description: f.description || null }) })),

    compensation: (businessId) => request(`hr_compensation?business_id=eq.${businessId}&select=*&order=effective_from.desc`),
    setCompensation: async (employeeId, f) => one(await rpc(request, 'hr_set_compensation', {
      p_employee: employeeId, p_effective_from: f.effective_from, p_pay_basis: f.pay_basis, p_base_kobo: f.base_kobo,
      p_overtime_hourly_kobo: f.overtime_hourly_kobo ?? null, p_lines: f.lines || [], p_reason: f.reason,
    })),

    periods: (businessId) => request(`hr_payroll_periods?business_id=eq.${businessId}&select=*&order=start_date.desc&limit=60`),
    addPeriod: async (businessId, f) => one(await request('hr_payroll_periods', {
      method: 'POST', body: JSON.stringify({ business_id: businessId, name: f.name.trim(), start_date: f.start_date, end_date: f.end_date, pay_date: f.pay_date || null }),
    })),
    entries: (periodId) => request(`hr_payroll_entries?period_id=eq.${periodId}&select=*&order=employee_name.asc`),
    adjustments: (periodId) => request(`hr_pay_adjustments?period_id=eq.${periodId}&select=*&order=requested_at.desc`),
    addAdjustment: (periodId, employeeId, componentId, amountKobo, note) => rpc(request, 'hr_add_pay_adjustment', {
      p_period: periodId, p_employee: employeeId, p_component: componentId, p_amount_kobo: amountKobo, p_note: note,
    }),
    decideAdjustment: (id, approve, note) => rpc(request, 'hr_decide_pay_adjustment', { p_adjustment: id, p_approve: approve, p_note: note || null }),
    cancelAdjustment: (id) => rpc(request, 'hr_cancel_pay_adjustment', { p_adjustment: id }),
    calculate: (periodId) => rpc(request, 'hr_calculate_payroll', { p_period: periodId }),
    approve: async (periodId) => one(await rpc(request, 'hr_approve_payroll', { p_period: periodId })),
    markPaid: async (periodId, reference) => one(await rpc(request, 'hr_mark_payroll_paid', { p_period: periodId, p_reference: reference })),
    cancel: (periodId, reason) => rpc(request, 'hr_cancel_payroll', { p_period: periodId, p_reason: reason }),

    // ── The signed-in employee ──
    myPayslips: () => rpc(request, 'hr_my_payslips'),
    payslip: (entryId) => rpc(request, 'hr_payslip', { p_entry: entryId }),
  }
}

export const payrollRepository = createPayrollRepository()
