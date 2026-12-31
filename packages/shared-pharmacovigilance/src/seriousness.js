// Regulatory seriousness: six criteria, any one of which makes a case serious. It is separate from severity (how strong
// the reaction was), expectedness, causality and outcome, and is never worked out from any of them.

export const SERIOUSNESS_CRITERIA = [
  { key: 'death', column: 'seriousness_death', label: 'Death' },
  { key: 'life_threatening', column: 'seriousness_life_threatening', label: 'Life-threatening' },
  { key: 'hospitalization', column: 'seriousness_hospitalization', label: 'Hospitalisation or prolonged hospitalisation' },
  { key: 'disability', column: 'seriousness_disability', label: 'Disability or incapacity' },
  { key: 'congenital_anomaly', column: 'seriousness_congenital_anomaly', label: 'Congenital anomaly or birth defect' },
  { key: 'other_medically_important', column: 'seriousness_other_medically_important', label: 'Other medically important condition' },
]

// 'yes' | 'no' | 'not_sure' | 'not_answered'. The stored false of a "not sure" answer carries the key in
// seriousness_unknown; it is never read as "no".
export function criterionAnswer(reaction, criterion) {
  const v = reaction?.[criterion.column]
  if (v === true) return 'yes'
  if ((reaction?.seriousness_unknown || []).includes(criterion.key)) return 'not_sure'
  if (v === false) return 'no'
  return 'not_answered'
}

// Forms ask "Was it serious?" first and the criteria only after Yes. The answers stay the six above: `answers` is
// { criterion key: 'yes' | 'no' | 'not_sure' | '' }, and the first question is read back from them.
export function seriousnessChoice(answers) {
  const all = SERIOUSNESS_CRITERIA.map((c) => answers?.[c.key] || '')
  if (all.includes('yes')) return 'yes'
  if (all.includes('')) return ''
  return all.includes('not_sure') ? 'not_sure' : 'no'
}
// No: every criterion is no. Not sure: every one is unknown, never no. Yes: none is assumed; the person picks at least one.
export function answersForChoice(choice, answers) {
  const every = (v) => Object.fromEntries(SERIOUSNESS_CRITERIA.map((c) => [c.key, v]))
  if (choice === 'no' || choice === 'not_sure') return every(choice)
  return choice === 'yes' ? { ...every('no'), ...(seriousnessChoice(answers) === 'yes' ? answers : {}) } : every('')
}

const RANK = { yes: 3, not_sure: 2, not_answered: 1, no: 0 }

// serious: true (a criterion is met), false (every criterion answered "no" for every reaction) or null (not known).
export function assessSeriousness(reactions) {
  const list = reactions || []
  const criteria = SERIOUSNESS_CRITERIA.map((c) => {
    const answer = list.map((r) => criterionAnswer(r, c)).reduce((a, b) => (a === null || RANK[b] > RANK[a] ? b : a), null)
    return { key: c.key, label: c.label, answer: answer || 'not_answered' }
  })
  const met = criteria.filter((c) => c.answer === 'yes')
  const undecided = criteria.filter((c) => c.answer === 'not_sure' || c.answer === 'not_answered')
  return { serious: met.length > 0 ? true : undecided.length > 0 ? null : false, criteria, met, undecided }
}

export function seriousnessLabel(serious) {
  return serious === true ? 'Serious' : serious === false ? 'Not serious' : 'Seriousness not established'
}
