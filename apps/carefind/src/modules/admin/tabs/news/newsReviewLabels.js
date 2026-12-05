// Wording for the News review screens, in one place so the list and the detail never disagree.

export const NEWS_STATUS = Object.freeze({
  pending: { label: 'Waiting for review', short: 'Pending', type: 'amber' },
  approved: { label: 'Published', short: 'Published', type: 'green' },
  rejected: { label: 'Not approved', short: 'Not approved', type: 'red' },
})

export const REVISION_KIND = Object.freeze({
  submitted: 'Submitted',
  author_edit: 'Edited by the author',
  resubmitted: 'Resubmitted by the author',
  admin_edit: 'Edited by an editor',
  approved: 'Approved and published',
  rejected: 'Not approved',
  contributor_left: 'Co-author removed their name',
})

export function authorName(profile) {
  return profile?.full_name || profile?.display_name || 'A member'
}

export function formatDateTime(value) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

const names = (list) => list.map((c) => c?.name || 'A member').join(', ')

// What happened to the co-authors at this revision, from the snapshots kept with each revision (newest first, so
// `older` is the revision before it). Null when there is nothing to say, including revisions saved before co-authors
// were recorded (no snapshot).
export function contributorChange(revision, older) {
  const now = Array.isArray(revision?.contributors) ? revision.contributors : null
  if (!now) return null
  const before = Array.isArray(older?.contributors) ? older.contributors : null
  if (!before) return now.length ? `Co-authors: ${names(now)}` : null
  const had = new Set(before.map((c) => c.user_id))
  const has = new Set(now.map((c) => c.user_id))
  const added = now.filter((c) => !had.has(c.user_id))
  const removed = before.filter((c) => !has.has(c.user_id))
  const parts = []
  if (added.length) parts.push(`Co-authors added: ${names(added)}`)
  if (removed.length) parts.push(`Co-authors removed: ${names(removed)}`)
  if (!parts.length && now.map((c) => c.user_id).join() !== before.map((c) => c.user_id).join()) parts.push('Co-author order changed')
  return parts.length ? parts.join('. ') : null
}
