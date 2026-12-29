// Evidence files (photos, lab and discharge attachments) live in the private adr-evidence bucket and are opened through
// links that expire. A report keeps the file's name; reports made before 2026-12-29 keep its old public address instead.
export const EVIDENCE_BUCKET = 'adr-evidence'
export const EVIDENCE_LINK_SECONDS = 3600

const OLD_ADDRESS = /^https?:\/\/[^/]+\/storage\/v1\/object\/public\/adr-evidence\/([^?#]+)/i
const OURS = /^(reports\/[0-9a-f-]{36}|adr-evidence|adr-hospital)\/[^/]+$/

// The file's name in the bucket, or null when the value is not one of our files (never a link to somewhere else).
export function evidencePath(value) {
  if (typeof value !== 'string') return null
  const old = value.match(OLD_ADDRESS)
  let path = value
  if (old) { try { path = decodeURIComponent(old[1]) } catch { return null } }
  return OURS.test(path) ? path : null
}

// The database reads the report from this name to decide who may open the file.
export function newEvidencePath(reportId, file, id = crypto.randomUUID()) {
  const ext = String(file?.name || '').split('.').pop().toLowerCase()
  return `reports/${reportId}/${id}.${/^(jpe?g|png|webp)$/.test(ext) ? ext : 'jpg'}`
}
