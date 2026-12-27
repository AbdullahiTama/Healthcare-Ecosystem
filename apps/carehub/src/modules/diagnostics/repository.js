import { sbFetch, sbUpload, sbSignUrl } from '../../services/supabase'
import { isMissingObject } from '../../lib/dbErrors'

// Laboratory and imaging operations around the clinical workflow (carehub_20270436 to 20270438): the price list, requests without a
// doctor's visit, charges, consumables, quality control and equipment. Orders, results and reports stay in
// modules/hospital. Every write is a database function that checks the caller. docs/carehub/LABORATORY_OPERATIONS.md
export function createDiagnosticsRepository(request = sbFetch, storage = null) {
  const files = storage || { upload: (path, file, type) => sbUpload('imaging-files', path, file, type), sign: (path) => sbSignUrl('imaging-files', path, 120) }
  const rpc = (name, args) => request('rpc/' + name, { method: 'POST', body: JSON.stringify(args) })
  const of = (table, businessId, rest = '') => request(`${table}?business_id=eq.${businessId}${rest}`)
  return {
    /** The price list, or null when the database does not have this feature yet. */
    async services(businessId, kind) {
      try {
        return (await of('diagnostic_services', businessId, `&kind=eq.${kind}&order=name.asc&select=*`)) || []
      } catch (e) {
        if (isMissingObject(e)) return null
        throw e
      }
    },
    saveService: (businessId, service) => rpc('save_diagnostic_service', { p_business_id: businessId, p_service: service }),

    createRequest: ({ businessId, clientId = null, client = null, services, details = {} }) =>
      rpc('create_diagnostic_request', { p_business_id: businessId, p_client_id: clientId, p_client: client, p_services: services, p_details: details }),

    /** Per lab request id: reference, referral, accession numbers, due time and billing. {} before the migration. */
    async labExtras(businessId) {
      try { return (await rpc('diagnostic_lab_extras', { p_business_id: businessId })) || {} } catch (e) {
        if (isMissingObject(e)) return {}
        throw e
      }
    },

    /** Per imaging request id: reference, referral, machine, length, billing, files. null before carehub_20270437. */
    async imagingExtras(businessId) {
      try { return (await rpc('diagnostic_imaging_extras', { p_business_id: businessId })) || null } catch (e) {
        if (isMissingObject(e)) return null
        throw e
      }
    },
    /** When a machine is taken on a day (yyyy-mm-dd): [{ request_id, starts_at, minutes }]. */
    equipmentDay: (equipmentId, day) => rpc('imaging_equipment_day', { p_equipment_id: equipmentId, p_day: day }),

    /** Whether the database has the details of carehub_20270438, so a form never offers what would not be kept. */
    async hasDetails(businessId) {
      try { await of('diagnostic_services', businessId, '&limit=1&select=equipment_ids'); return true } catch (e) {
        if (isMissingObject(e) || /column .* does not exist/i.test(String(e?.message))) return false
        throw e
      }
    },
    /** One step of the laboratory queue, narrowed and paged by the database: { rows, total, counts, charges }. view null: every
     *  step; limit null: every row. null before the migration. */
    async labQueue({ businessId, view, text = '', priority = '', billing = '', limit = 25, offset = 0 }) {
      try {
        return (await rpc('diagnostic_lab_queue', { p_business_id: businessId, p_view: view, p_text: text, p_priority: priority, p_billing: billing, p_limit: limit, p_offset: offset })) || null
      } catch (e) {
        if (isMissingObject(e)) return null
        throw e
      }
    },
    /** Records what became of a referral; returns it as the queues show it. */
    setReferral: ({ requestId, status, facility = null, note = null }) => rpc('set_referral_status', { p_request_id: requestId, p_status: status, p_facility: facility, p_note: note }),
    /** Active members of imaging: [{ id, name, role }]. */
    imagingStaff: (businessId) => rpc('imaging_staff', { p_business_id: businessId }),
    /** step: 'arrived' or 'started'. */
    imagingProgress: (requestId, step) => rpc('imaging_progress', { p_request_id: requestId, p_step: step }),

    /** The files of an examination ('imaging'), a laboratory test ('lab') or equipment, or null when the database does not keep them yet. */
    async files(kind, id) {
      try { return (await (kind === 'imaging' ? rpc('imaging_files_of', { p_request_id: id }) : rpc('diagnostic_files_of', { p_kind: kind, p_id: id }))) || null } catch (e) {
        if (isMissingObject(e)) return null
        throw e
      }
    },
    /** The database issues the path, the file goes there with the person's own session, and the database checks it arrived. */
    async addFile(kind, id, file, type) {
      const what = { p_file_name: file.name, p_content_type: type, p_size: file.size }
      const slot = await (kind === 'imaging' ? rpc('imaging_file_slot', { p_request_id: id, ...what }) : rpc('diagnostic_file_slot', { p_kind: kind, p_id: id, ...what }))
      await files.upload(slot.path, file, type)
      return rpc('imaging_file_finish', { p_file_id: slot.id })
    },
    /** Records the opening, then returns a link that works for two minutes. */
    async openFile(fileId) {
      const f = await rpc('open_imaging_file', { p_file_id: fileId })
      return files.sign(f.path)
    },
    removeFile: (fileId, reason) => rpc('remove_imaging_file', { p_file_id: fileId, p_reason: reason }),

    /** Charges by status; [] before the migration or for a person who may not see them. */
    async billing(businessId, status = 'unbilled') {
      try { return (await rpc('diagnostic_billing', { p_business_id: businessId, p_status: status })) || [] } catch (e) {
        if (isMissingObject(e)) return []
        throw e
      }
    },
    waive: (chargeId, reason) => rpc('waive_diagnostic_charge', { p_charge_id: chargeId, p_reason: reason }),
    chargeUnpriced: (businessId) => rpc('charge_unpriced_diagnostics', { p_business_id: businessId }),

    equipment: (businessId, kind) => of('diagnostic_equipment', businessId, `&kind=eq.${kind}&order=name.asc&select=*`),
    equipmentEvents: (equipmentId) => request(`diagnostic_equipment_events?equipment_id=eq.${equipmentId}&order=created_at.desc&limit=50&select=*`),
    saveEquipment: (businessId, equipment) => rpc('save_diagnostic_equipment', { p_business_id: businessId, p_equipment: equipment }),
    recordEquipmentEvent: (equipmentId, entry) => rpc('record_equipment_event', { p_equipment_id: equipmentId, p_entry: entry }),

    controls: (businessId) => of('lab_qc_controls', businessId, '&order=active.desc,name.asc&select=*'),
    /** Runs of the last 90 days, newest first. */
    runs: (businessId) => of('lab_qc_runs', businessId, `&run_at=gte.${new Date(Date.now() - 90 * 864e5).toISOString()}&order=run_at.desc&limit=1000&select=*`),
    saveControl: (businessId, control) => rpc('save_lab_qc_control', { p_business_id: businessId, p_control: control }),
    recordRun: ({ controlId, value, passed, note }) => rpc('record_lab_qc_run', { p_control_id: controlId, p_value: value, p_passed: passed, p_note: note }),

    consumables: (businessId) => of('diagnostic_consumables', businessId, '&select=id,service_id,product_id,qty,entered,product:products(name,stock)'),
    saveConsumables: (serviceId, items) => rpc('save_diagnostic_consumables', { p_service_id: serviceId, p_items: items }),
    shortages: (businessId, kind) => of('diagnostic_consumable_use', businessId, `&kind=eq.${kind}&status=eq.short&order=created_at.desc&limit=100&select=id,description,qty,problem,created_at,product:products(name,stock)`),
    retryConsumable: (useId) => rpc('retry_diagnostic_consumable', { p_use_id: useId }),
  }
}

export const diagnosticsRepository = createDiagnosticsRepository()
