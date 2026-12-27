// ── Database error translation ────────────────────────────────────────────────
// Some deletes are meant to fail. A row that other rows still point at is
// protected by a foreign key with no cascade, and the database refusing to
// remove it is the correct answer — the record is still in use. What was wrong
// was the answer reaching the user verbatim:
//
//   Delete failed: Supabase error (409): update or delete on table
//   "enterprise_locations" violates foreign key constraint
//   "stock_batches_location_id_fkey" on table "stock_batches"
//
// `translateConstraintError` maps that to something actionable.
//
// Matching on the CONSTRAINT NAME, not the violation's prose: constraint names
// are stable schema objects, while the wording of a Postgres error is a
// server-version detail nobody should depend on. `sbFetch` collapses the
// PostgREST error body down to its `message` string, which is where the
// constraint name survives.
//
// Anything unrecognised is returned untouched. A repository must never flatten
// a network failure into a confident, wrong explanation that a record is in
// use — that would be a worse bug than the raw message it replaces.

/**
 * @param subject  what the user tried to delete, for the message ("Ikeja Warehouse")
 * @param error    the error thrown by the transport
 * @param blockers [constraintName, reason] pairs, most specific first
 * @returns a friendlier Error, or the original if nothing matched
 */
export function translateConstraintError(subject, error, blockers) {
  const raw = error?.message || ''
  for (const [constraint, reason] of blockers) {
    if (raw.includes(constraint)) return new Error(`"${subject}" ${reason}`)
  }
  return error
}

// ── Duplicate-key recognition ─────────────────────────────────────────────────
// A partial UNIQUE index (clients_phone_unique_per_business, the dispense_ref
// guard on sales) surfaces through sbFetch as a PostgREST 409 whose message
// carries Postgres' "duplicate key value violates unique constraint". That
// shape means "this exact row already exists", which some callers treat as
// success-with-existing (a retried dispense is not an error — it must not
// double-dispense). Anything else (5xx, network) stays a genuine failure.
export function isDuplicateError(e) {
  return e && typeof e.message === 'string' &&
    (/Supabase error \(409\)/.test(e.message) || /duplicate key value violates unique constraint/i.test(e.message))
}

// ── Payment refusals ──────────────────────────────────────────────────────────
// record_sale_payment / record_purchase_payment refuse with a sentence written
// for the person at the counter ("The amount is more than the balance of
// 7,500.00."). sbFetch wraps it as "Supabase error (400): <sentence>"; this
// returns the sentence for those refusals (HTTP 400 / 404), the session-expired
// message as is, and a plain retry message for anything else (network,
// server), so an outage is never shown as a validation problem.
export function paymentErrorMessage(error) {
  const raw = String(error?.message || '')
  if (raw.startsWith('Session expired')) return raw
  // A plain sentence raised by the payment function (400 for a refused amount,
  // 403/404 for a sale or purchase outside the caller's business). Anything
  // that looks like raw database output falls through to the generic message.
  const m = raw.match(/^Supabase error \((400|403|404)\): (.+)$/s)
  const sentence = m ? m[2].trim() : ''
  if (sentence && sentence.length <= 200 && /^[A-Z][^{}<>()_"`\n]*$/.test(sentence)) {
    return /[.!?]$/.test(sentence) ? sentence : sentence + '.'
  }
  return "We couldn't record the payment. Check your connection and try again."
}

// ── Refusals that name a record ───────────────────────────────────────────────
// edit_purchase refuses with sentences that name the line and product
// ('Line 2 (ORS sachet): only 3 in stock now, …'), so the payment rule above
// (no brackets or quotes) would hide them. This accepts a 400/403/404 sentence
// (or 409, a refused duplicate) of up to 400 characters unless it looks like
// raw database output, and falls back to `fallback` for anything else
// (network, server), so an outage is never shown as a validation problem. Database functions such as send_stock_transfer
// and link_master_to_catalog refuse the same way.
const RAW_DATABASE_TEXT = /row-level security|violates|syntax error|relation "|column "|function |PGRST|duplicate key|invalid input|[{}]|^[A-Z_]{6,}:/i
export function refusalMessage(error, fallback = 'Could not complete this. Please try again.') {
  const raw = String(error?.message || '')
  if (raw.startsWith('Session expired')) return raw
  const m = raw.match(/^Supabase error \((400|403|404|409)\): (.+)$/s)
  const sentence = m ? m[2].trim() : ''
  if (sentence && sentence.length <= 400 && !sentence.includes('\n') && !RAW_DATABASE_TEXT.test(sentence)) {
    return /[.!?]$/.test(sentence) ? sentence : sentence + '.'
  }
  return fallback
}

// ── Not deployed yet ──────────────────────────────────────────────────────────
// A table or function the app expects but the database does not have yet: its
// migration is not applied. Callers degrade (an "available once the update is
// applied" notice, or the previous behaviour) instead of failing.
const MISSING_OBJECT = /PGRST20[25]|Could not find the (function|table)|relation "[^"]+" does not exist/i
export function isMissingObject(e) {
  return !!e && MISSING_OBJECT.test(String(e.message || e))
}

// A column the app writes that the table does not have yet (PostgREST
// PGRST204: "Could not find the 'items' column of 'purchases' in the schema
// cache").
export function isMissingColumn(e, column) {
  const m = String(e?.message || e || '')
  return new RegExp(`Could not find the '${column}' column`).test(m)
}

