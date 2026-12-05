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
