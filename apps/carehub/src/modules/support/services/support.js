// Presentation rules for customer support. The database enforces every rule; these are labels and quick checks.

export const SUPPORT_STATUS = {
  open: { label: 'Open', tone: 'amber', customer: 'Waiting for support' },
  assigned: { label: 'Assigned', tone: 'blue', customer: 'With the support team' },
  in_progress: { label: 'In progress', tone: 'blue', customer: 'Being worked on' },
  awaiting_customer: { label: 'Awaiting customer', tone: 'purple', customer: 'Waiting for your reply' },
  awaiting_support: { label: 'Awaiting support', tone: 'amber', customer: 'Waiting for support' },
  resolved: { label: 'Resolved', tone: 'green', customer: 'Resolved' },
  closed: { label: 'Closed', tone: 'gray', customer: 'Closed' },
}
export const statusMeta = (status) => SUPPORT_STATUS[status] || { label: status || 'Unknown', tone: 'gray', customer: status || 'Unknown' }

export const INBOX_VIEWS = [
  ['all', 'All'], ['unassigned', 'Unassigned'], ['mine', 'Assigned to me'], ['assigned', 'Assigned'], ['pending', 'Waiting for support'],
  ['active', 'Active'], ['resolved', 'Resolved'], ['closed', 'Closed'],
].map(([value, label]) => ({ value, label }))

export const ROLE_LABELS = { support_admin: 'Support admin', support_agent: 'Support agent', support_supervisor: 'Supervisor (read-only)' }

export const MESSAGE_MAX = 5000

export function validateNewConversation({ category, subject, message }) {
  const errors = {}
  if (!category) errors.category = 'Choose what your request is about.'
  const s = (subject || '').trim()
  if (s.length < 3 || s.length > 160) errors.subject = 'Write a short summary (3 to 160 characters).'
  const m = (message || '').trim()
  if (!m) errors.message = 'Describe the issue.'
  else if (m.length > MESSAGE_MAX) errors.message = `Use ${MESSAGE_MAX} characters or fewer.`
  return errors
}

// Honest availability copy: requests can be sent at any time; replies come from people during the published hours.
export function availabilityText(info) {
  const hours = info?.working_hours_text
  const target = info?.response_target_hours
  const parts = ['You can send a request at any time. It is saved straight away and you will get a reference number.']
  if (hours) parts.push(`Our team replies during ${hours}.`)
  else parts.push('Our team replies during working hours.')
  if (target) parts.push(`We aim to reply within ${target} working hour${Number(target) === 1 ? '' : 's'}.`)
  parts.push('We will notify you by email and in CareHub when there is a reply.')
  return parts.join(' ')
}

export const formatDateTime = (value) => (value ? new Date(value).toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—')

export function readableError(error) {
  const message = String(error?.message || error || '').replace(/^Supabase error \(\d+\):\s*/, '')
  if (/Could not find the function/i.test(message)) return 'Support is not available yet. The database update has not been applied.'
  if (/permission denied/i.test(message)) return 'You do not have permission to do this.'
  return message || 'Something went wrong. Please try again.'
}
