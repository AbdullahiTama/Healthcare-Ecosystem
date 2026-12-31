// The five functions the worker may call (carehub_20270460). It has no other access to the data.
export class DatabaseError extends Error {
  constructor(fn, status, code) { super(`${fn} was refused (${code || status})`); this.name = 'DatabaseError'; this.fn = fn; this.status = status; this.code = code }
  // The function is not there: the migration is not applied. Asking often would slow the database for everyone.
  get missing() { return this.code === 'PGRST202' }
  // No answer, or a server problem: the call may be repeated. A refusal may not.
  get passing() { return !this.status || this.status >= 500 && this.code !== '55000' || this.status === 429 }
}

export function createDatabase({ supabaseUrl, serviceKey }, { fetch = globalThis.fetch, timeoutMs = 15000 } = {}) {
  async function rpc(fn, params = {}) {
    let res
    try {
      res = await fetch(`${supabaseUrl}/rest/v1/rpc/${fn}`, {
        method: 'POST', body: JSON.stringify(params), signal: AbortSignal.timeout(timeoutMs),
        headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
      })
    } catch { throw new DatabaseError(fn, 0, 'no_answer') }
    const text = await res.text()
    let body = null
    try { body = text ? JSON.parse(text) : null } catch { /* not JSON: the status says enough */ }
    if (!res.ok) throw new DatabaseError(fn, res.status, body?.code) // the message stays behind: it can quote a row
    return body
  }
  return {
    claim: (worker, leaseSeconds) => rpc('claim_adr_submission', { p_worker: worker, p_lease_seconds: leaseSeconds }),
    payload: (attemptId) => rpc('get_adr_submission_payload', { p_attempt_id: attemptId }),
    step: (attemptId, step, detail = null) => rpc('record_adr_submission_step', { p_attempt_id: attemptId, p_step: step, p_detail: detail }),
    finish: (attemptId, { outcome, category = null, diagnostic = null, reference = null, evidence = null, maxAttempts }) => rpc('finish_adr_submission_attempt', {
      p_attempt_id: attemptId, p_outcome: outcome, p_error_category: category, p_diagnostic: diagnostic || null, p_reference: reference, p_evidence: evidence, p_max_attempts: maxAttempts,
    }),
    health: () => rpc('get_adr_queue_health'),
  }
}
