// Personnel cost in Financial Reports (carehub_20270421; docs/architecture/HR-and-Attendance.md, "Personnel costs").
// Salaries, allowances and bonuses are recorded in Payroll, not in Expenses, so the report adds them once: the total of
// the paid salary payments dated in the period. The database gives that figure only to the owner, payroll holders and
// roles given "See personnel cost totals". For everyone else it is left out of every total, net profit and export,
// and the page says so, so nothing shown to them lets them work it out.
import { isPersonnelCategory, sumExpenses } from '../expenses/expenseRules'

const round2 = (n) => Math.round(n * 100) / 100

// What the report can say about personnel cost, from the query that asked for it:
//   loading · error · off (the database update is not applied: the report reads as it did before) · hidden · shown
export function personnelState(query) {
  if (query?.isError) return { state: 'error' }
  const d = query?.data
  if (!d) return { state: 'loading' }
  if (!d.available) return { state: 'off' }
  if (!d.allowed) return { state: 'hidden' }
  return { state: 'shown', paid: Number(d.paid) || 0, count: Number(d.count) || 0, pending: Number(d.pending) || 0 }
}

// The period's expenses for the report: what Expenses holds (operating), plus personnel when it may be shown.
// `excluded` means personnel cost exists as a separate record but is not in these figures, so labels must say so.
export function reportExpenses(operating, personnel) {
  const included = personnel.state === 'shown'
  const personnelPaid = included ? personnel.paid : 0
  return {
    operating,
    personnel: personnelPaid,
    total: round2(operating + personnelPaid),
    included,
    excluded: personnel.state === 'hidden' || personnel.state === 'error' || personnel.state === 'loading',
  }
}

// Expenses still recorded under a pay category ("Salary" before carehub_20270421). They stay in operating expenses;
// when Payroll also holds payments for the period, the same pay may be counted twice, and the report says so.
export function legacyPersonnelExpenses(list) {
  const rows = (list || []).filter((e) => isPersonnelCategory(e.category))
  return { count: rows.length, total: sumExpenses(rows) }
}
