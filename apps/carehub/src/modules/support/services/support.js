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

// Live chat (carehub_20270404). agent_online is true only while a support admin or agent has the desk open with
// "available for live chat" on; anything else, including an older database without the flag, reads as offline.
export const isAgentOnline = (info) => info?.agent_online === true

export function liveStatusText(info) {
  if (isAgentOnline(info)) return { title: 'A support agent is online', detail: 'Send a message and they will see it straight away.' }
  const target = info?.response_target_hours
  const hours = info?.working_hours_text
  const reply = target ? `We usually reply within ${target} working hour${Number(target) === 1 ? '' : 's'}` : 'We will reply as soon as we can'
  return { title: 'No agents online right now', detail: `Leave a message. ${reply}${hours ? ` (${hours})` : ''}, and we will let you know by email.` }
}

// A chat has no separate summary field: the first line of the first message becomes the conversation's subject.
export const CHAT_SUBJECT_MAX = 80
export function chatSubject(message) {
  const first = String(message || '').trim().split(/\r?\n/)[0].replace(/\s+/g, ' ').trim()
  if (first.length < 3) return 'Live chat'
  return first.length > CHAT_SUBJECT_MAX ? `${first.slice(0, CHAT_SUBJECT_MAX - 1).trimEnd()}…` : first
}

// Conversations the customer still needs to answer: the launcher's badge.
export const awaitingReplyCount = (rows) => (Array.isArray(rows) ? rows.filter((r) => r.status === 'awaiting_customer').length : 0)

// Who started a conversation, as the support team sees it. 'guest': a visitor who was not signed in (carehub_20270405).
export const REQUESTER_KIND_LABELS = { owner: 'Business owner', staff: 'Business staff', affiliate: 'Affiliate', agent: 'Referral agent', user: 'Signed-in user', guest: 'Website visitor' }

// Quick replies for agents: inserted into the message box to edit before sending, never sent on their own.
export const QUICK_REPLIES = [
  'Hi, thanks for reaching out. I am looking into this now.',
  'Could you share a screenshot or the exact error message you see?',
  'Could you tell me the email address or business name on the account?',
  'Thanks for your patience. This is fixed now; could you check on your side?',
  'Is there anything else I can help you with today?',
]

// Conversations an agent should look at now: still open, and the customer spoke last.
export const isWaitingOnSupport = (r) => r && r.last_author === 'customer' && !['resolved', 'closed'].includes(r.status)
export const isActiveChat = (r) => r && !['resolved', 'closed'].includes(r.status)

// "3m", "1h 5m", "2d": how long a customer has been waiting.
export function waitedFor(since, now = Date.now()) {
  const mins = Math.max(0, Math.floor((now - new Date(since).getTime()) / 60000))
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ${mins % 60}m`
  return `${Math.floor(hours / 24)}d`
}

export const formatDateTime = (value) => (value ? new Date(value).toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—')

export function readableError(error) {
  const message = String(error?.message || error || '').replace(/^Supabase error \(\d+\):\s*/, '')
  if (/Could not find the function/i.test(message)) return 'Support is not available yet. The database update has not been applied.'
  if (/permission denied/i.test(message)) return 'You do not have permission to do this.'
  return message || 'Something went wrong. Please try again.'
}
