// Words and formatting shared by the Bulk SMS pages. Status codes come from the database; these are how people read them.
import { formatKobo } from './money.js'

export { formatKobo }

export const PURPOSES = {
  marketing: { label: 'Marketing', help: 'Offers, news and re-engagement. Goes only to people who agreed to marketing, on the promotional route.', segments: ['all', 'group', 'inactive', 'selected', 'imported'] },
  appointment: { label: 'Appointment', help: 'About an appointment the person has or missed.', segments: ['upcoming_appointments', 'missed_appointments'] },
  service: { label: 'Service message', help: 'A message about something the person asked for, such as an order that is ready. Not for offers.', segments: ['selected'] },
  billing: { label: 'Payment reminder', help: 'To customers with an outstanding balance who agreed to payment messages.', segments: ['outstanding_balance'] },
  health: { label: 'Refill reminder', help: 'To customers with a recorded refill date who agreed to health messages. The wording is fixed so it never reveals a medicine.', segments: ['refill_due'] },
}
export const SEGMENTS = {
  all: { label: 'All customers' }, group: { label: 'A customer group' },
  inactive: { label: 'Customers who have not visited recently', days: 'Not seen for at least (days)', defaultDays: 90 },
  selected: { label: 'People I choose' }, imported: { label: 'Imported contacts' },
  upcoming_appointments: { label: 'Upcoming appointments', days: 'In the next (days)', defaultDays: 7 },
  missed_appointments: { label: 'Missed appointments', days: 'In the last (days)', defaultDays: 14 },
  outstanding_balance: { label: 'Customers with an outstanding balance' },
  refill_due: { label: 'Refill due', days: 'Due in the next (days)', defaultDays: 7 },
}
export const CONSENT_PURPOSES = { marketing: 'Marketing', service: 'Appointments and services', billing: 'Payment reminders', health: 'Health reminders' }
export const CONSENT_FOR = { marketing: 'marketing', appointment: 'service', service: 'service', billing: 'billing', health: 'health' }
export const CONSENT_METHODS = { written_form: 'Signed form', in_person: 'In person', phone_call: 'Phone call', online_form: 'Online form' }

export const CAMPAIGN_STATUS = {
  draft: ['Draft', 'gray'], scheduled: ['Scheduled', 'blue'], queued: ['Waiting to send', 'blue'], sending: ['Sending', 'blue'], paused: ['Paused', 'amber'],
  needs_reconciliation: ['Being checked', 'amber'], completed: ['Completed', 'green'], failed: ['Not sent', 'red'], cancelled: ['Cancelled', 'gray'],
}
export const RECIPIENT_STATUS = {
  queued: ['Waiting', 'gray'], submitted: ['Being sent', 'blue'], accepted: ['Accepted, no report yet', 'blue'], delivered: ['Delivered', 'green'], failed: ['Failed', 'red'],
  rejected: ['Refused by provider', 'red'], skipped: ['Skipped', 'amber'], unknown: ['Being checked', 'amber'], cancelled: ['Cancelled', 'gray'],
}
export const ELIGIBILITY = {
  eligible: ['Can receive', 'green'], duplicate: ['Same number as another person', 'gray'], missing_phone: ['No phone number', 'amber'], invalid_phone: ['Number not valid', 'amber'],
  suppressed: ['Opted out', 'red'], no_consent: ['No permission recorded', 'amber'],
}
export const SENDER_STATUS = {
  draft: ['Draft', 'gray'], submitted: ['Submitted', 'blue'], pending_approval: ['With the networks', 'blue'], approved: ['Approved', 'green'], rejected: ['Rejected', 'red'], suspended: ['Suspended', 'red'], expired: ['Expired', 'amber'],
}
export const ROUTES = { promotional: 'Marketing', transactional: 'Service messages' }
export const TRANSACTION_TYPES = { recharge: 'Recharge', reserve: 'Held for a campaign', charge: 'Campaign charge', release: 'Unused amount returned', refund: 'Refund', adjustment: 'Adjustment by CareHub' }

// Why something stopped, was refused or did not reach one person.
export const REASONS = {
  sending_disabled: 'SMS sending is not switched on yet. You can prepare and save campaigns.', not_in_pilot: 'Your business is not in the SMS pilot yet. You can prepare and save campaigns.',
  business_inactive: 'Your business account is not active, or its plan has ended.', provider_unavailable: 'The SMS service is not available right now.', route_unavailable: 'This type of message is not available right now.',
  sender_missing: 'Choose an approved sender ID.', sender_not_approved: 'This sender ID is not approved for this type of message.', price_missing: 'SMS prices have not been set yet.', no_recipients: 'Nobody in this selection can receive the message.',
  too_many_recipients: 'There are too many recipients for one campaign. Choose a smaller group.', audience_changed: 'The list of recipients changed while you were reviewing. Check the new summary.',
  quote_changed: 'The cost changed while you were reviewing. Check the new summary.', insufficient_balance: 'Your SMS balance is too low for this campaign. Recharge it, or choose fewer people.', invalid_schedule: 'Choose a time at least a minute from now and within 180 days.',
  needs_correction: 'Some messages cannot be completed. Add a fallback name, or remove those people.', paused_by_user: 'Paused by your team.', cancelled: 'Cancelled', too_late: 'It could not start within a day of its time, so it was not sent.',
  no_answer: 'The provider did not confirm this message. CareHub is checking it.', retry_limit: 'The provider could not take it after several tries.', dnd: 'The number is on Do Not Disturb.', suppressed: 'Opted out before sending.', no_consent: 'No permission at the time of sending.',
  invalid_phone: 'Number not valid', phone_changed: 'The phone number changed before sending.', appointment_changed: 'The appointment changed before sending.', balance_paid: 'The balance was paid before sending.', no_longer_due: 'The refill is no longer due.',
  dnd_skipped: 'The number is on Do Not Disturb.', recipient_suppressed: 'This person opted out with the provider.', message_policy_violation: 'The provider refused the wording. Change it and try again.',
  sender_id_not_approved: 'The provider has not approved this sender ID.', sender_id_route_mismatch: 'The provider approved this sender ID for marketing only.', sender_id_airtel_not_whitelisted: 'Airtel has not approved this sender ID for marketing yet.',
  delivery_unconfirmed: 'The network did not answer. The message may still arrive.', delivery_expired: 'No delivery report came within 72 hours.', invalid_recipient: 'The number could not be reached.',
  delivery_failed: 'The network did not deliver it.', permanent_delivery_failure: 'The network did not deliver it.', delivery_rejected: 'The network refused the message.', network_unavailable: 'The network was not available.', worker_timeout: 'The provider stopped before sending it.', delivery_temporarily_unavailable: 'The provider could not send it.',
  not_delivered: 'The network did not deliver it.', not_sent: 'Confirmed as not sent.', confirmed_by_carehub: 'Confirmed as sent by CareHub.',
}
export const reasonText = (code) => (code ? REASONS[code] || String(code).replace(/_/g, ' ') : '')

export function formatWhen(iso, timeZone = 'Africa/Lagos') {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone }).format(d)
}

/** A wall clock time in the business's time zone ("2027-01-05T09:30") as the UTC instant that is stored. */
export function zonedToUtc(local, timeZone = 'Africa/Lagos') {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local || '')
  if (!m) return null
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])
  const offset = (t) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(t)).map((x) => [x.type, +x.value]))
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t
  }
  let t = wall - offset(wall)
  t = wall - offset(t) // a second pass settles times near a clock change
  return new Date(t).toISOString()
}

/** What this person may do. The database checks every one of these again. */
export function smsCapabilities(role, perms) {
  const has = (k) => role === 'Owner' || !!perms?.[k]
  const c = { send: has('canSendSms'), contacts: has('canManageSmsContacts'), wallet: has('canManageSmsWallet'), export: has('canExportSms'), health: has('canSendHealthSms'), balances: has('canViewFinance') }
  return { ...c, view: has('canViewSms') || c.send || c.contacts || c.wallet || c.export }
}
/** May this person change this campaign's wording? Someone who cannot read it must never save over it. */
export const canEditCampaign = (c, caps) => caps.send && !c.content_hidden && (c.purpose !== 'health' || caps.health)
export const purposesFor = (caps) => Object.keys(PURPOSES).filter((p) => (p !== 'health' || caps.health) && (p !== 'billing' || caps.balances))
