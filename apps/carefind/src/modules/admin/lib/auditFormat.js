// How an audit-log entry reads to a person. The log stores machine names (story.update, admin_users); the Audit Log
// page and the dashboard's recent activity both word them through here so they read the same.

const words = (s) => String(s || '').replace(/[._]/g, ' ').trim()

// "story.update" -> "Story update"
export function actionLabel(action) {
  const w = words(action)
  return w ? w.charAt(0).toUpperCase() + w.slice(1) : 'Unknown action'
}

// "admin_users", "3f2a…" -> "admin users · 3f2a1b9c"
export function targetLabel(table, id) {
  const t = words(table)
  const shortId = String(id ?? '').slice(0, 8)
  if (!t && !shortId) return ''
  return shortId ? `${t || 'record'} · ${shortId}` : t
}
