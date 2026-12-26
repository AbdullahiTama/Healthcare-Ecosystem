// Turning a template and a person into the exact text they receive. Pure: the composer previews with it, and the API renders
// every message with it before anything is priced or stored.
import { measure as standardMeasure } from './segments.js'

export const PLACEHOLDERS = {
  customer_name: { label: 'Customer name' },
  business_name: { label: 'Business name' },
  appointment_date: { label: 'Appointment date', appointment: true },
  appointment_time: { label: 'Appointment time', appointment: true },
}
const APPOINTMENT_SEGMENTS = ['upcoming_appointments', 'missed_appointments']
export const placeholdersFor = (segmentType) => Object.keys(PLACEHOLDERS).filter((k) => !PLACEHOLDERS[k].appointment || APPOINTMENT_SEGMENTS.includes(segmentType))

// The longest message the provider takes (Sendozi: seven parts, and 1,000 places in GSM-7). Longer ones are refused, never cut.
export const MAX_SEGMENTS = 7
export const MAX_CHARACTERS = 1000
export const isTooLong = (m) => m.segments > MAX_SEGMENTS || m.units > MAX_CHARACTERS
const TOKEN = /\{\{\s*([^{}]*?)\s*\}\}/g
const clean = (v, max) => String(v ?? '').replace(/[{}\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max)

export function formatAppointmentDate(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? ''))
  if (!m) return ''
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return Number.isNaN(d.getTime()) ? '' : `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} ${d.getUTCFullYear()}`
}
export function formatAppointmentTime(v) {
  const m = /^(\d{1,2}):(\d{2})(:\d{2})?$/.exec(String(v ?? '').trim())
  if (!m) return clean(v, 40) // some businesses type a range such as "10:00am to 2pm"
  const h = +m[1]
  return h > 23 || +m[2] > 59 ? '' : `${h % 12 || 12}:${m[2]}${h < 12 ? 'am' : 'pm'}`
}

/** Problems in the template itself, before any recipient: [] when it can be sent. */
export function templateProblems(body, { purpose, segmentType } = {}) {
  const out = []
  const text = String(body ?? '')
  if (!text.trim()) out.push('Write the message.')
  const allowed = placeholdersFor(segmentType)
  for (const [, name] of text.matchAll(TOKEN)) {
    if (!allowed.includes(name)) out.push(PLACEHOLDERS[name] ? `${PLACEHOLDERS[name].label} is only available when you message people about their appointments.` : `"${name}" is not a field that can be filled in.`)
  }
  if (/\{\{|\}\}/.test(text.replace(TOKEN, ''))) out.push('A field is missing its closing or opening brackets.')
  if (purpose && purpose !== 'marketing' && looksPromotional(text)) out.push('This reads like an offer. Send offers as a marketing message, to people who agreed to receive them.')
  if (/reply\s+(with\s+)?["']?stop/i.test(text)) out.push('Replies to these messages are not received, so do not ask people to reply STOP. The opt out line is added for you.')
  return [...new Set(out)]
}

// A guard against sending a promotion on the service route. It cannot catch everything, so the audience rules
// (_sms_purpose_allows) and the sender's own declaration still apply.
const PROMO = /\b(discounts?|promo(tion(al|s)?)?s?|sales?\s+(is\s+)?(on|now|ends?|starts?)|on\s+sale|special\s+offers?|offers?\s+(ends?|valid|for)|buy\s+(one|now|\d)|free\s+(gift|delivery)|cash\s?back|\d+\s?%\s?off|half\s+price|black\s+friday|new\s+arrivals?|limited\s+time|shop\s+now|order\s+now|coupons?|vouchers?)\b/i
export const looksPromotional = (text) => PROMO.test(String(text ?? ''))

/** What is added to a marketing message so the customer can stop it. '' for other purposes. */
export function optOutFooter({ purpose, settings, token, origin }) {
  if (purpose !== 'marketing') return ''
  if (settings?.opt_out_method === 'contact') return `\nTo stop, contact ${clean(settings.opt_out_contact, 60)}`
  return `\nStop: ${origin}/o/${token}`
}

/** -> { text, missing: [field] }. Never returns text with an unfilled field as sendable: `missing` says what is wrong. */
export function render(body, person, { businessName, fallbackName }) {
  const values = {
    customer_name: clean(person.full_name, 60) || clean(fallbackName, 40),
    business_name: clean(businessName, 60),
    appointment_date: formatAppointmentDate(person.appointment_date),
    appointment_time: formatAppointmentTime(person.appointment_time),
  }
  const missing = []
  const text = String(body ?? '').replace(/\r\n?/g, '\n').trim().replace(TOKEN, (_, name) => {
    if (!values[name]) missing.push(name)
    return values[name] || ''
  })
  return { text, missing: [...new Set(missing)] }
}

/** Every message of a quote (sms_quote_rows), measured the way its provider counts, and priced. */
export function buildMessages(quote, { origin, measure = standardMeasure }) {
  const { campaign, rows, settings } = quote
  const messages = [], needsCorrection = []
  let segments = 0, cost = 0, priceMissing = false
  for (const row of rows) {
    const { text, missing } = render(campaign.body, row, { businessName: quote.business_name, fallbackName: campaign.fallback_name })
    const body = text + optOutFooter({ purpose: campaign.purpose, settings, token: row.token, origin })
    const m = measure(body)
    const id = row.client_id || row.contact_id || row.appointment_id
    if (missing.length || isTooLong(m)) {
      needsCorrection.push({ id, name: row.full_name, phone: row.phone, reason: missing.length ? `Missing: ${missing.map((k) => PLACEHOLDERS[k]?.label.toLowerCase() || k).join(', ')}` : `Longer than ${MAX_SEGMENTS} parts or ${MAX_CHARACTERS.toLocaleString()} characters` })
      continue
    }
    if (!row.price_kobo) priceMissing = true
    segments += m.segments
    cost += m.segments * (row.price_kobo || 0)
    messages.push({ name: row.full_name, phone: row.phone, body, encoding: m.encoding, characters: m.characters, segments: m.segments, cost_kobo: m.segments * (row.price_kobo || 0) })
  }
  return { messages, needsCorrection, segments, cost_kobo: cost, priceMissing }
}

/** A few messages worth reading before sending: the shortest, the longest, and one in between. */
export function examples(messages) {
  const byLength = [...messages].sort((a, b) => a.characters - b.characters)
  return [...new Set([byLength[0], byLength[Math.floor(byLength.length / 2)], byLength.at(-1)])].filter(Boolean)
}
