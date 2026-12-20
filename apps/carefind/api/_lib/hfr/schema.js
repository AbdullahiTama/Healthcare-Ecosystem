// The shape of the Federal Health Facility Registry (HFR) REST v1 API, as its official documentation describes it.
// docs/carefind/HFR_INTEGRATION.md explains how to fill this in.
//
// WHY THIS IS EMPTY
// The documentation was read on 2026-12-20 (https://backend.hfr.fmohconnect.gov.ng/docs/, linked from
// https://hfr.fmohconnect.gov.ng/developers). It settles the request: GET /facilities (also /pharmacies, /laboratories,
// /imaging), query parameters `page` (from 1) and `per_page` (at most 100, default 25), `sort_by` (facility_name,
// state, lga or updated_at) with `sort_order`, the X-API-Key header, and a 60-requests-a-minute limit
// (x-ratelimit-limit). It does NOT show a successful response for these endpoints: its only example for them is the
// 401 "API key is required". So where the list sits in the response, how the last page is signalled, and every
// facility field name are still unknown, and they must not be guessed. They are to be copied from one real response
// once a key exists (docs/carefind/HFR_INTEGRATION.md, "Enabling the sync"). While this is null the sync makes no
// request at all and records the run as "not configured", with the reason below.

// TO ENABLE: copy the values from the official REST v1 documentation into HFR_SCHEMA (one object, below), add a
// fixture-free contract test against one real page (see the doc), then set HFR_API_KEY in Vercel.
//
// Shape (every value is checked by validateSchema before use):
// {
//   verifiedAgainst: 'URL and date of the documentation page this was copied from',
//   facilitiesPath: '/…',                                  // path under HFR_API_BASE_URL
//   query: { },                                            // fixed query parameters the documentation requires, if any
//   pagination: {                                          // ONE of:
//     type: 'page', pageParam: '…', pageSizeParam: '…', pageSize: 100, firstPage: 1,
//       itemsPath: 'a.b', totalPagesPath: 'a.c' | null     // stop at totalPages, or when a page is short
//   } | {
//     type: 'next', pageSizeParam: '…' | null, pageSize: 100, itemsPath: 'a.b', nextPath: 'a.next'  // follow a URL
//   },
//   fields: {                                              // response field paths (dot notation) for each value
//     externalId: '…', name: '…', facilityCode, facilityType, ownership, levelOfCare, registryStatus, address,
//     state, lga, ward, city, latitude, longitude, phone, email, website, updatedAt   // all but the first two optional
//   },
//   ownershipValues: { public: ['…'], private: ['…'] },    // registry values meaning public / private ownership
//   maxRequestsPerMinute: 60,                              // the documented rate limit
// }
export const HFR_SCHEMA = null

export const HFR_SCHEMA_PENDING_REASON =
  'The HFR response format (where the list is, how paging ends, the facility field names) is not in the official documentation; it must be copied from a real response once an API key exists (api/_lib/hfr/schema.js).'

const PATH_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/
const PARAM_RE = /^[A-Za-z_][A-Za-z0-9_\-[\]]*$/
const OPTIONAL_FIELDS = ['facilityCode', 'facilityType', 'ownership', 'levelOfCare', 'registryStatus', 'address', 'state',
  'lga', 'ward', 'city', 'latitude', 'longitude', 'phone', 'email', 'website', 'updatedAt']

// -> { ok: true } | { ok: false, reason }
export function validateSchema(schema) {
  if (!schema) return { ok: false, reason: HFR_SCHEMA_PENDING_REASON }
  const fail = (reason) => ({ ok: false, reason: `HFR schema: ${reason}` })
  if (typeof schema.verifiedAgainst !== 'string' || schema.verifiedAgainst.trim().length < 10) {
    return fail('verifiedAgainst must name the documentation page and date it was copied from')
  }
  if (typeof schema.facilitiesPath !== 'string' || !/^\/[A-Za-z0-9/_\-.]*$/.test(schema.facilitiesPath)) {
    return fail('facilitiesPath must be a path starting with /')
  }
  if (schema.query != null && (typeof schema.query !== 'object' || Array.isArray(schema.query))) return fail('query must be an object')
  for (const k of Object.keys(schema.query || {})) if (!PARAM_RE.test(k)) return fail(`bad query parameter ${k}`)
  const p = schema.pagination
  if (!p || (p.type !== 'page' && p.type !== 'next')) return fail('pagination.type must be "page" or "next"')
  if (!Number.isInteger(p.pageSize) || p.pageSize < 1 || p.pageSize > 1000) return fail('pagination.pageSize must be 1-1000')
  if (!PATH_RE.test(p.itemsPath || '')) return fail('pagination.itemsPath is required')
  if (p.type === 'page') {
    if (!PARAM_RE.test(p.pageParam || '')) return fail('pagination.pageParam is required')
    if (p.pageSizeParam != null && !PARAM_RE.test(p.pageSizeParam)) return fail('bad pagination.pageSizeParam')
    if (p.totalPagesPath != null && !PATH_RE.test(p.totalPagesPath)) return fail('bad pagination.totalPagesPath')
    if (!Number.isInteger(p.firstPage ?? 1)) return fail('pagination.firstPage must be an integer')
  } else {
    if (!PATH_RE.test(p.nextPath || '')) return fail('pagination.nextPath is required')
    if (p.pageSizeParam != null && !PARAM_RE.test(p.pageSizeParam)) return fail('bad pagination.pageSizeParam')
  }
  const f = schema.fields
  if (!f || !PATH_RE.test(f.externalId || '') || !PATH_RE.test(f.name || '')) return fail('fields.externalId and fields.name are required')
  for (const k of OPTIONAL_FIELDS) if (f[k] != null && !PATH_RE.test(f[k])) return fail(`bad fields.${k}`)
  if (schema.maxRequestsPerMinute != null && !(Number.isInteger(schema.maxRequestsPerMinute) && schema.maxRequestsPerMinute > 0)) {
    return fail('maxRequestsPerMinute must be a positive integer')
  }
  return { ok: true }
}

// Reads a dot path ('data.items') from an object; undefined when any step is missing.
export function readPath(obj, path) {
  if (!path) return undefined
  let cur = obj
  for (const part of path.split('.')) {
    if (cur == null || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, part)) return undefined
    cur = cur[part]
  }
  return cur
}
