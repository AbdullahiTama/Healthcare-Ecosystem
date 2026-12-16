import { sbFetch } from '../../../services/supabase'

// ── Attendance repository (carehub_20270318_hr_attendance.sql) ───────────────────────────────────────────────────────
// Events are append-only for every API role: they are written by attendance_clock (the employee, at server time), by a
// terminal integration (service role, never from the browser) and by an approved correction. The browser therefore
// never inserts an event and never sends the time of a clocking; client_time is recorded for information only.
// Setup tables are written through row level security (canManageAttendance); the day summary checks the caller.

const rpc = (request, name, body = {}) => request(`rpc/${name}`, { method: 'POST', body: JSON.stringify(body) })
const one = (r) => (Array.isArray(r) ? r[0] ?? null : r ?? null)

export function createAttendanceRepository({ request = sbFetch } = {}) {
  return {
    // ── Setup ──
    settings: async (businessId) => one(await request(`attendance_settings?business_id=eq.${businessId}&select=*`)),
    saveSettings: (businessId, f) => request('attendance_settings?on_conflict=business_id', {
      method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
      body: JSON.stringify({
        business_id: businessId, allow_mobile: !!f.allow_mobile, require_location: !!f.require_location,
        default_grace_minutes: Number(f.default_grace_minutes), overtime_after_minutes: Number(f.overtime_after_minutes), max_session_hours: Number(f.max_session_hours),
      }),
    }),
    locations: (businessId) => request(`attendance_locations?business_id=eq.${businessId}&select=*&order=name.asc`),
    saveLocation: (businessId, f, id) => {
      const body = {
        name: f.name.trim(), address: f.address?.trim() || null, radius_m: Number(f.radius_m) || 150, active: f.active !== false,
        latitude: f.latitude === '' || f.latitude == null ? null : Number(f.latitude),
        longitude: f.longitude === '' || f.longitude == null ? null : Number(f.longitude),
      }
      return id
        ? request(`attendance_locations?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify(body) })
        : request('attendance_locations', { method: 'POST', body: JSON.stringify({ business_id: businessId, ...body }) })
    },
    shifts: (businessId) => request(`attendance_shifts?business_id=eq.${businessId}&select=*&order=start_time.asc`),
    saveShift: (businessId, f, id) => {
      const body = {
        name: f.name.trim(), start_time: f.start_time, end_time: f.end_time, unpaid_break_minutes: Number(f.unpaid_break_minutes) || 0,
        grace_minutes: f.grace_minutes === '' || f.grace_minutes == null ? null : Number(f.grace_minutes),
        working_days: f.working_days, active: f.active !== false,
      }
      return id
        ? request(`attendance_shifts?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify(body) })
        : request('attendance_shifts', { method: 'POST', body: JSON.stringify({ business_id: businessId, ...body }) })
    },
    schedules: (businessId) => request(`attendance_schedules?business_id=eq.${businessId}&select=*&order=effective_from.desc`),
    // A new schedule closes the open one; history is kept (attendance_setup_guard).
    assignSchedule: (employeeId, shiftId, locationId, from) => request('attendance_schedules', {
      method: 'POST', body: JSON.stringify({ employee_id: employeeId, shift_id: shiftId, location_id: locationId || null, effective_from: from }),
    }),
    endSchedule: (id, to) => request(`attendance_schedules?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify({ effective_to: to }) }),
    roster: (businessId, from, to) => request(`attendance_roster?business_id=eq.${businessId}&work_date=gte.${from}&work_date=lte.${to}&status=eq.scheduled&select=*&order=work_date.asc`),
    addRoster: (employeeId, date, shiftId, note) => request('attendance_roster', {
      method: 'POST', body: JSON.stringify({ employee_id: employeeId, work_date: date, shift_id: shiftId || null, note: note || null }),
    }),
    cancelRoster: (id) => request(`attendance_roster?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify({ status: 'cancelled' }) }),
    devices: (businessId) => request(`attendance_devices?business_id=eq.${businessId}&select=*&order=name.asc`),
    saveDevice: (businessId, f, id) => {
      const body = { name: f.name.trim(), kind: f.kind || 'terminal', external_ref: f.external_ref.trim(), location_id: f.location_id || null, active: f.active !== false }
      return id
        ? request(`attendance_devices?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify(body) })
        : request('attendance_devices', { method: 'POST', body: JSON.stringify({ business_id: businessId, ...body }) })
    },

    // ── Records ──
    days: (businessId, from, to, employeeId = null) => rpc(request, 'attendance_day_summary', { p_business: businessId, p_from: from, p_to: to, p_employee: employeeId }),
    events: (employeeId, fromIso, toIso) => request(`attendance_events?employee_id=eq.${employeeId}&occurred_at=gte.${encodeURIComponent(fromIso)}&occurred_at=lt.${encodeURIComponent(toIso)}&select=*&order=occurred_at.asc`),
    supersessions: (eventIds) => (eventIds.length
      ? request(`attendance_event_supersessions?event_id=in.(${eventIds.join(',')})&select=event_id,correction_id`)
      : Promise.resolve([])),
    corrections: (businessId, status) => request(`attendance_corrections?business_id=eq.${businessId}${status ? `&status=eq.${status}` : ''}&select=*&order=requested_at.desc&limit=300`),
    myCorrections: (employeeId) => request(`attendance_corrections?employee_id=eq.${employeeId}&select=*&order=requested_at.desc&limit=100`),
    requestCorrection: async (f) => one(await rpc(request, 'attendance_request_correction', {
      p_employee: f.employee_id, p_work_date: f.work_date, p_kind: f.kind, p_target_event: f.target_event_id || null,
      p_event_type: f.event_type || null, p_time: f.time || null, p_reason: f.reason,
    })),
    decideCorrection: async (id, approve, note) => one(await rpc(request, 'attendance_decide_correction', { p_correction: id, p_approve: approve, p_note: note || null })),
    cancelCorrection: (id) => rpc(request, 'attendance_cancel_correction', { p_correction: id }),

    // ── Clocking (the signed-in employee) ──
    myStatus: () => rpc(request, 'attendance_my_status'),
    clock: async (eventType, { position = null, locationId = null, method = 'mobile' } = {}) => one(await rpc(request, 'attendance_clock', {
      p_event_type: eventType, p_method: method,
      p_latitude: position?.latitude ?? null, p_longitude: position?.longitude ?? null,
      p_accuracy_m: position?.accuracy == null ? null : Math.round(position.accuracy),
      p_device_ref: typeof navigator === 'undefined' ? null : String(navigator.userAgent || '').slice(0, 120) || null,
      p_client_time: new Date().toISOString(), p_location_id: locationId,
    })),
  }
}

export const attendanceRepository = createAttendanceRepository()
