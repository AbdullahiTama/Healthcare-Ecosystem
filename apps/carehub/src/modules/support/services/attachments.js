// Files in support chats (carehub_20270406): pictures and PDFs, as most help chats allow.
//
// These checks only give quick feedback. The storage bucket enforces type and size, its upload policy enforces the
// path and the rate, and the reply function checks each file again: owner, type, size and conversation.
//
// Pictures are re-drawn in the browser before upload (JPEG, PNG and WebP; GIFs are left alone so they keep their
// animation). That drops the photo's metadata (EXIF: often the phone's GPS location and serial numbers) and shrinks
// very large photos, so uploads are faster on mobile data.

export const SUPPORT_FILES_BUCKET = 'support-files'
export const FILE_MAX_BYTES = 10 * 1024 * 1024
export const FILES_PER_MESSAGE = 5
export const IMAGE_MAX_SIDE = 2560
export const FILE_TYPES = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf',
}
export const FILE_ACCEPT = Object.keys(FILE_TYPES).join(',')
export const isImageType = (type) => typeof type === 'string' && type.startsWith('image/')

export function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

// The file name people see; the stored name is chosen by the system.
export const displayName = (name) => Array.from(String(name || 'file'), (ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? '_' : ch))
  .join('').trim().slice(0, 200) || 'file'

// Which of `files` can be added to `current`, and a message for those that cannot.
export function checkFiles(files, current = []) {
  const accepted = []
  const problems = []
  for (const file of Array.from(files || [])) {
    if (!FILE_TYPES[file.type]) { problems.push(`${displayName(file.name)}: only pictures (JPEG, PNG, WebP, GIF) and PDF files can be sent.`); continue }
    if (!file.size) { problems.push(`${displayName(file.name)} is empty.`); continue }
    if (file.size > FILE_MAX_BYTES && !canShrink(file)) { problems.push(`${displayName(file.name)} is larger than ${formatBytes(FILE_MAX_BYTES)}.`); continue }
    if (current.length + accepted.length >= FILES_PER_MESSAGE) { problems.push(`You can send up to ${FILES_PER_MESSAGE} files at a time.`); break }
    accepted.push(file)
  }
  return { accepted, error: problems[0] || '' }
}

const canShrink = (file) => ['image/jpeg', 'image/png', 'image/webp'].includes(file.type)

async function decode(file) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }) } catch { /* fall back to <img> */ }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.decoding = 'async'
    img.src = url
    await img.decode()
    return img
  } finally { URL.revokeObjectURL(url) }
}

// A re-drawn copy of a photo without its metadata, at most IMAGE_MAX_SIDE on its longer side. Anything that cannot
// be re-drawn (old browser, unusual file) is sent as chosen, if it is within the size limit.
export async function prepareFile(file) {
  if (!canShrink(file) || typeof document === 'undefined') return file
  try {
    const img = await decode(file)
    const w = img.width || img.naturalWidth
    const h = img.height || img.naturalHeight
    if (!w || !h) return file
    const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(w, h))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(w * scale)
    canvas.height = Math.round(h * scale)
    const ctx = canvas.getContext('2d')
    if (!ctx) return file
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    img.close?.()
    const type = file.type === 'image/png' ? 'image/png' : file.type
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.85))
    if (!blob || !blob.size) return file
    const out = new File([blob], file.name, { type: blob.type || type, lastModified: Date.now() })
    // A re-drawn PNG can come out larger; keep the original then, unless only the copy fits.
    if (out.size > file.size && file.size <= FILE_MAX_BYTES) return file
    return out
  } catch (err) {
    console.warn('[support-files] could not prepare picture', err?.message)
    return file
  }
}

// The upload path the storage policy accepts: <conversation id>/<random id>.<ext>
export const newFilePath = (ticketId, type) => `${ticketId}/${crypto.randomUUID()}.${FILE_TYPES[type]}`

// Each file is uploaded once, even if sending the message is retried.
const uploaded = new WeakMap()
export async function uploadFiles(files, uploadOne) {
  const out = []
  for (const file of files) {
    if (!uploaded.has(file)) uploaded.set(file, uploadOne(file))
    try { out.push({ path: await uploaded.get(file), name: displayName(file.name) }) }
    catch (err) { uploaded.delete(file); throw err }
  }
  return out
}

// Signed links last five minutes; they are cached a little less than that.
const LINK_TTL_MS = 4 * 60 * 1000
const links = new Map()
export function cachedLink(key, make) {
  const hit = links.get(key)
  if (hit && hit.until > Date.now()) return hit.promise
  const promise = make().catch((err) => { links.delete(key); throw err })
  links.set(key, { promise, until: Date.now() + LINK_TTL_MS })
  return promise
}
export const clearLinkCache = () => links.clear()
