// Employees, departments and teams of one business, loaded once per panel for names and choices. Row level security
// decides who is listed: anyone holding an HR or attendance permission sees the business's employees; others see
// themselves and the people who report to them.
import { fullName } from '../services/hrService'
import { hrRepository } from '../repositories/hrRepository'
import { useResource } from './common'

export function buildDirectory(employees = [], departments = [], teams = []) {
  const byId = new Map(employees.map((e) => [e.id, e]))
  const dept = new Map(departments.map((d) => [d.id, d]))
  const team = new Map(teams.map((t) => [t.id, t]))
  return {
    employees, departments, teams, byId,
    name: (id) => (byId.has(id) ? fullName(byId.get(id)) : id ? 'Former colleague' : ''),
    department: (id) => dept.get(id)?.name || '',
    team: (id) => team.get(id)?.name || '',
    current: employees.filter((e) => e.status !== 'exited'),
    options: (list = employees.filter((e) => e.status !== 'exited')) => list.map((e) => ({ value: e.id, label: `${fullName(e)}${e.job_title ? ` · ${e.job_title}` : ''}` })),
  }
}

export function useDirectory(businessId, repo = hrRepository) {
  return useResource(async () => {
    if (!businessId) return buildDirectory()
    const [employees, departments, teams] = await Promise.all([
      repo.employees.list(businessId), repo.structure.departments(businessId), repo.structure.teams(businessId),
    ])
    return buildDirectory(employees || [], departments || [], teams || [])
  }, [businessId, repo])
}
