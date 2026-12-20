// @vitest-environment node
// The action-to-permission inventory: every action /api/admin-auth implements has an explicit rule in ADMIN_ACTIONS,
// and every rule names an action the handler implements. A new action without a rule, or a rule left behind after an
// action is removed, fails here instead of reaching production.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { ADMIN_ACTIONS } from '../../src/modules/admin/lib/adminAccess.js'
import { HEALTHCARE_ADMIN_ACTIONS } from './healthcare-admin.js'

const source = readFileSync(new URL('./admin-auth.js', import.meta.url), 'utf8')
// `action === 'x'` on the request's action; `something.action === 'x'` (a decision object) is not a request action.
const ownActions = [...source.matchAll(/(?<![.\w])action === '([a-z_]+)'/g)].map((m) => m[1])
// Healthcare data actions are delegated to healthcare-admin.js; they count as implemented only where that file has a
// `case` for them and lists them in HEALTHCARE_ADMIN_ACTIONS (the list admin-auth delegates on).
const healthcareSource = readFileSync(new URL('./healthcare-admin.js', import.meta.url), 'utf8')
const healthcareCases = [...healthcareSource.matchAll(/case '([a-z_]+)':/g)].map((m) => m[1])
const handled = [...new Set([...ownActions, ...healthcareCases.filter((a) => HEALTHCARE_ADMIN_ACTIONS.includes(a))])].sort()
const ruled = Object.keys(ADMIN_ACTIONS).sort()

describe('admin action inventory', () => {
  it('finds the handler actions', () => {
    expect(handled.length).toBeGreaterThan(80)
  })

  it('has a permission rule for every implemented action', () => {
    expect(handled.filter((a) => !ruled.includes(a))).toEqual([])
  })

  it('delegates only healthcare actions that are implemented', () => {
    expect(HEALTHCARE_ADMIN_ACTIONS.filter((a) => !healthcareCases.includes(a))).toEqual([])
  })

  it('has no rule for an action the handler does not implement', () => {
    expect(ruled.filter((a) => !handled.includes(a))).toEqual([])
  })
})
