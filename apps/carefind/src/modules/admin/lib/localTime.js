// <input type="datetime-local"> works in the browser's local time without a zone; the server stores UTC. These convert
// between the two. Pure.
const pad = (n) => String(n).padStart(2, '0')

// ISO (or ms) -> 'YYYY-MM-DDTHH:mm' in local time, '' for nothing.
export function toLocalInput(value) {
  if (value === null || value === undefined || value === '') return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// 'YYYY-MM-DDTHH:mm' (local) -> ISO, null for empty, the input itself when it is not a date (so validation names it).
export function fromLocalInput(value) {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? value : d.toISOString()
}

export const formatDateTime = (value) => (value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Not set')
