// Hides text visually while keeping it for screen readers (a status read out next to a colour, a link's "opens in a
// new tab").
export const SR_ONLY = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 }

export function timeAgo(d) {
  if (!d) return 'Never'
  const diff = Math.floor((Date.now() - new Date(d)) / 1000)
  if (isNaN(diff)) return 'Unknown'
  if (diff < 60) return 'Just now'
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`
  if (diff < 31536000) return `${Math.floor(diff / 86400)}d ago`
  return `${Math.floor(diff / 31536000)}y ago`
}

// A cell that starts with = + - @ (or a tab / carriage return) is read as a formula by spreadsheet apps, so a member
// who names themselves "=HYPERLINK(...)" could run one on the admin's machine. Such cells are prefixed with ' so they
// open as text.
export function csvCell(value) {
  const text = value == null ? '' : String(value)
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return `"${safe.replace(/"/g, '""')}"`
}

export function exportCSV(data, filename) {
  if (!data.length) return
  const keys = Object.keys(data[0])
  const csv = [keys.map(csvCell).join(','), ...data.map(row => keys.map(k => csvCell(row[k])).join(','))].join('\n')
  const blob = new Blob([csv], { type: 'text/csv' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 100)
}
