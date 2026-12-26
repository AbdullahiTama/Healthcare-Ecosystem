// Nigerian mobile numbers to E.164, or null. The database decides with sms_normalize_phone (carehub_20270423); this copy only
// gives immediate feedback in the import preview. phone.parity in smsServices.test.js keeps the two in step.
export function normalizeNgPhone(raw) {
  const d = String(raw ?? '').replace(/[\s().-]/g, '')
  if (/^(\+|00)?2340?(70|80|81|90|91)\d{8}$/.test(d) || /^0?(70|80|81|90|91)\d{8}$/.test(d)) return '+234' + d.slice(-10)
  return null
}
