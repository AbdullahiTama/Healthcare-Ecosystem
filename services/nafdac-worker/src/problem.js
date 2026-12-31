// A problem with one report, by the categories the database keeps (adr_submission_attempts.error_category).
// `diagnostic` is stored and shown to administrators: field names and codes only, never an answer.
export class Problem extends Error {
  constructor(category, outcome, diagnostic = '') {
    super(category)
    this.name = 'Problem'
    this.category = category
    this.outcome = outcome // 'retry' | 'requires_attention'
    this.diagnostic = String(diagnostic).slice(0, 300)
  }
}
// Something passing: worth another try, as long as Submit was not pressed.
export const passing = (category, diagnostic) => new Problem(category, 'retry', diagnostic)
export const forAPerson = (category, diagnostic) => new Problem(category, 'requires_attention', diagnostic)

// What a thrown browser error was, without its message (it can quote the page and what was typed).
export function browserProblem(e, step) {
  if (e instanceof Problem) return e
  const text = String(e?.message || '')
  const net = /net::(ERR_[A-Z_]+)/.exec(text)
  if (net) return passing('network', `${step}: ${net[1]}`)
  if (e?.name === 'TimeoutError') return passing('timeout', step)
  return passing('browser', step)
}
