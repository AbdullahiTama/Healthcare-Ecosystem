// An anonymous, per-browser key that lets the database count a signed-out reader's view or share once a day
// (record_news_view / record_news_share, carefind_20270305_news_engagement.sql). Signed-in readers are counted by
// their account, so callers send this key only when nobody is signed in.
//
// PRIVACY. The key is a random UUID made in this browser. It is not derived from the device, the IP address or any
// account, it is never joined to a profile, and the database keeps it only for today and yesterday (rows older than
// that are pruned on the next view of the story). Clearing site data makes a new one.
//
// LIMIT. A key held in the browser can be reset or forged, so signed-out counts are an honest-reader count, not a
// fraud-proof one (CODE_AUDIT A85). Signed-in counts are exact: one per account, story and day.

const STORAGE_KEY = 'cf_reader_key'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

let memoryKey = null

function newUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const b = crypto.getRandomValues(new Uint8Array(16))
    b[6] = (b[6] & 0x0f) | 0x40
    b[8] = (b[8] & 0x3f) | 0x80
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
  }
  return null
}

// The browser's key, made on first use. Falls back to a key for this page load when storage is blocked (private
// windows in some browsers), and to null when the browser cannot make a random UUID at all (the view is then not
// counted, which is the safe outcome).
export function readerKey() {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (stored && UUID.test(stored)) return stored
    const made = newUuid()
    if (made) window.localStorage.setItem(STORAGE_KEY, made)
    return made
  } catch {
    if (!memoryKey) memoryKey = newUuid()
    return memoryKey
  }
}
