// What a custom email template may contain. The server (api/_handlers/email-templates.js) refuses anything these
// rules refuse, and the editor uses the same rules to say what is wrong before a request is sent, so the two cannot
// disagree. Only the fields listed here can be written; anything else in a request is ignored.

export const EMAIL_TEMPLATE_LIMITS = {
  name: 120,
  slug: 80,
  subject: 200,
  htmlBody: 200_000,
  variables: 50,
  variableText: 500,
}

export const EMAIL_TEMPLATE_CATEGORIES = [
  { value: 'general', label: 'General' },
  { value: 'order', label: 'Order' },
  { value: 'auth', label: 'Authentication' },
  { value: 'notification', label: 'Notification' },
  { value: 'marketing', label: 'Marketing' },
]
const CATEGORY_VALUES = new Set(EMAIL_TEMPLATE_CATEGORIES.map((c) => c.value))

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/
const VARIABLE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,59}$/
const VARIABLE_KEYS = new Set(['name', 'example', 'description'])
const EMAIL_RE = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]{2,}$/

// The editable fields: request key -> column.
export const EMAIL_TEMPLATE_EDITABLE = {
  name: 'name',
  slug: 'slug',
  subject: 'subject',
  html_body: 'html_body',
  variables: 'variables',
  category: 'category',
  is_active: 'is_active',
}

// "Order Shipped!" -> "order_shipped"
export function slugify(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, EMAIL_TEMPLATE_LIMITS.slug)
}

export function isEmailAddress(value) {
  return typeof value === 'string' && value.length <= 254 && EMAIL_RE.test(value.trim())
}

function requiredText(value, label, max) {
  if (typeof value !== 'string' || !value.trim()) return `${label} is required.`
  if (value.trim().length > max) return `${label} must be ${max.toLocaleString()} characters or fewer.`
  return null
}

export function variablesProblem(value) {
  if (!Array.isArray(value)) return 'Variables must be a list.'
  if (value.length > EMAIL_TEMPLATE_LIMITS.variables) return `A template can have at most ${EMAIL_TEMPLATE_LIMITS.variables} variables.`
  const seen = new Set()
  for (const [i, v] of value.entries()) {
    const where = `Variable ${i + 1}`
    if (!v || typeof v !== 'object' || Array.isArray(v)) return `${where} must be an object with a name.`
    const extra = Object.keys(v).find((k) => !VARIABLE_KEYS.has(k))
    if (extra) return `${where} has an unknown field "${extra}". Use name, example and description only.`
    if (typeof v.name !== 'string' || !VARIABLE_NAME_RE.test(v.name)) return `${where} needs a name of letters, digits and underscores, starting with a letter or underscore.`
    if (seen.has(v.name)) return `The variable "${v.name}" is listed twice.`
    seen.add(v.name)
    for (const k of ['example', 'description']) {
      if (v[k] === undefined) continue
      if (typeof v[k] !== 'string') return `${where}: ${k} must be text.`
      if (v[k].length > EMAIL_TEMPLATE_LIMITS.variableText) return `${where}: ${k} must be ${EMAIL_TEMPLATE_LIMITS.variableText} characters or fewer.`
    }
  }
  return null
}

// Validate a template. `partial` (an update) checks only the fields present and needs at least one.
// -> { ok: true, row } with trimmed values keyed by column, or { ok: false, field, error }.
export function validateEmailTemplate(input, { partial = false } = {}) {
  const src = input && typeof input === 'object' ? input : {}
  const row = {}
  const has = (k) => src[k] !== undefined
  const fail = (field, error) => ({ ok: false, field, error })

  if (!partial || has('name')) {
    const p = requiredText(src.name, 'Name', EMAIL_TEMPLATE_LIMITS.name)
    if (p) return fail('name', p)
    row.name = src.name.trim()
  }
  if (!partial || has('slug')) {
    if (typeof src.slug !== 'string' || !src.slug.trim()) return fail('slug', 'Slug is required.')
    const slug = src.slug.trim()
    if (slug.length > EMAIL_TEMPLATE_LIMITS.slug) return fail('slug', `Slug must be ${EMAIL_TEMPLATE_LIMITS.slug} characters or fewer.`)
    if (!SLUG_RE.test(slug)) return fail('slug', 'Slug may use lowercase letters, digits, underscores and hyphens, and must start with a letter or digit.')
    row.slug = slug
  }
  if (!partial || has('subject')) {
    const p = requiredText(src.subject, 'Subject', EMAIL_TEMPLATE_LIMITS.subject)
    if (p) return fail('subject', p)
    row.subject = src.subject.trim()
  }
  if (!partial || has('html_body')) {
    if (typeof src.html_body !== 'string' || !src.html_body.trim()) return fail('html_body', 'HTML body is required.')
    if (src.html_body.length > EMAIL_TEMPLATE_LIMITS.htmlBody) return fail('html_body', `HTML body must be ${EMAIL_TEMPLATE_LIMITS.htmlBody.toLocaleString()} characters or fewer.`)
    row.html_body = src.html_body
  }
  if (has('variables') || !partial) {
    const vars = src.variables === undefined ? [] : src.variables
    const p = variablesProblem(vars)
    if (p) return fail('variables', p)
    row.variables = vars.map((v) => Object.fromEntries(Object.entries(v).filter(([k]) => VARIABLE_KEYS.has(k))))
  }
  if (has('category') || !partial) {
    const category = src.category === undefined ? 'general' : src.category
    if (!CATEGORY_VALUES.has(category)) return fail('category', 'Choose one of the listed categories.')
    row.category = category
  }
  if (has('is_active')) {
    if (typeof src.is_active !== 'boolean') return fail('is_active', 'Active must be true or false.')
    row.is_active = src.is_active
  }
  if (partial && Object.keys(row).length === 0) return fail(null, 'Nothing to change.')
  return { ok: true, row }
}

// What an audit entry records for a template: the readable fields, and only the size of the HTML so a long body does
// not fill the log.
export function auditSnapshot(row) {
  if (!row) return null
  const out = {}
  for (const k of ['name', 'slug', 'subject', 'category', 'is_active']) if (row[k] !== undefined) out[k] = row[k]
  if (row.html_body !== undefined) out.html_body_length = String(row.html_body).length
  if (row.variables !== undefined) out.variables = Array.isArray(row.variables) ? row.variables.map((v) => v?.name) : row.variables
  return out
}
