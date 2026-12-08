// The shared admin access map: what a permission map may contain and which actions each one allows. The server
// enforces these rules (api/_lib/adminAuthorization.js); the client uses the same functions only to hide what the
// server would refuse.
import { describe, it, expect } from 'vitest'
import {
  ADMIN_ACTIONS,
  PERMISSION_KEYS,
  SUPER_ADMIN_ROLE,
  InvalidPermissionsError,
  authorizeAction,
  canAccess,
  canAccessAny,
  clientCan,
  fullAccess,
  isKnownAction,
  isPermissionKey,
  normalizePermissions,
  sanitizePermissionInput,
} from './adminAccess.js'

describe('normalizePermissions', () => {
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an array', ['users']],
    ['a string', 'users'],
    ['a number', 1],
  ])('refuses %s as a permission map (fails closed)', (_label, raw) => {
    expect(() => normalizePermissions(raw)).toThrow(InvalidPermissionsError)
  })

  it('keeps only known keys whose value is exactly true', () => {
    expect(normalizePermissions({
      users: true,
      posts: 'true',
      orders: 1,
      revenue: false,
      teams: null,
      made_up_section: true,
      __proto__: { withdrawals: true },
    })).toEqual({ users: true })
  })

  it('accepts an empty map as "no permissions"', () => {
    expect(normalizePermissions({})).toEqual({})
  })
})

describe('sanitizePermissionInput (role editor input)', () => {
  it('returns null for input that is not an object', () => {
    expect(sanitizePermissionInput(null)).toBeNull()
    expect(sanitizePermissionInput(['users'])).toBeNull()
    expect(sanitizePermissionInput('users')).toBeNull()
  })

  it('drops unknown keys and anything not set to true', () => {
    expect(sanitizePermissionInput({ users: true, teams: 'yes', super_admin: true, revenue: false })).toEqual({ users: true })
  })
})

describe('fullAccess and key checks', () => {
  it('grants every known section and nothing else', () => {
    const all = fullAccess()
    expect(Object.keys(all).sort()).toEqual([...PERMISSION_KEYS].sort())
    expect(Object.values(all).every((v) => v === true)).toBe(true)
  })

  it('recognises only declared keys', () => {
    expect(isPermissionKey('users')).toBe(true)
    expect(isPermissionKey('toString')).toBe(false)
    expect(isPermissionKey('super_admin')).toBe(false)
  })

  it('canAccess and canAccessAny treat a missing or malformed map as no access', () => {
    expect(canAccess(null, 'users')).toBe(false)
    expect(canAccess({ users: 'true' }, 'users')).toBe(false)
    expect(canAccess({ users: true }, 'users')).toBe(true)
    expect(canAccessAny({ posts: true }, ['users', 'posts'])).toBe(true)
    expect(canAccessAny({ posts: true }, [])).toBe(false)
    expect(canAccessAny(undefined, ['users'])).toBe(false)
  })
})

describe('ADMIN_ACTIONS map', () => {
  it('every rule names at least one real section, or is session-only', () => {
    for (const [action, rule] of Object.entries(ADMIN_ACTIONS)) {
      if (rule.session) continue
      expect(Array.isArray(rule.anyOf) && rule.anyOf.length > 0, action).toBe(true)
      for (const key of rule.anyOf) expect(isPermissionKey(key), `${action} -> ${key}`).toBe(true)
    }
  })

  it('does not contain the removed actions', () => {
    for (const removed of ['bulk_action', 'approve_withdrawal', 'log_audit_action', 'get_admin_permissions', 'analyze_sentiment', 'create_task']) {
      expect(isKnownAction(removed), removed).toBe(false)
    }
  })

  it('treats inherited object properties as unknown actions', () => {
    expect(isKnownAction('toString')).toBe(false)
    expect(isKnownAction('__proto__')).toBe(false)
    expect(isKnownAction(undefined)).toBe(false)
  })

  it('reserves staff and role changes for super admins', () => {
    for (const action of ['create_staff', 'toggle_staff', 'update_staff', 'create_team', 'create_admin_role', 'update_admin_role', 'delete_admin_role', 'assign_admin_role']) {
      expect(ADMIN_ACTIONS[action].superAdmin, action).toBe(true)
    }
  })
})

describe('authorizeAction', () => {
  const superAdmin = { role: SUPER_ADMIN_ROLE, permissions: fullAccess() }
  const moderator = { role: 'moderator', permissions: { moderation: true, reports: true } }

  it('refuses an unknown action with 400', () => {
    expect(authorizeAction('drop_everything', superAdmin)).toMatchObject({ ok: false, status: 400 })
  })

  it('allows session-only actions for any signed-in admin', () => {
    expect(authorizeAction('verify', { role: 'x', permissions: {} }).ok).toBe(true)
    expect(authorizeAction('logout', { role: 'x', permissions: null }).ok).toBe(true)
  })

  it('allows a super admin every action', () => {
    for (const action of Object.keys(ADMIN_ACTIONS)) expect(authorizeAction(action, superAdmin).ok, action).toBe(true)
  })

  it('allows an action when any one of its sections is granted', () => {
    expect(authorizeAction('list_reports', moderator).ok).toBe(true)
    expect(authorizeAction('resolve_report', moderator).ok).toBe(true)
  })

  it('refuses an action whose sections the role does not hold (403)', () => {
    expect(authorizeAction('reject_withdrawal', moderator)).toMatchObject({ ok: false, status: 403 })
    expect(authorizeAction('delete_user', moderator)).toMatchObject({ ok: false, status: 403 })
  })

  it('refuses super-admin-only actions to a custom role that holds the section', () => {
    const teamsViewer = { role: 'team_lead', permissions: { teams: true } }
    expect(authorizeAction('list_staff', teamsViewer).ok).toBe(true)
    expect(authorizeAction('assign_admin_role', teamsViewer)).toMatchObject({ ok: false, status: 403, error: 'Only a super admin can do this.' })
  })

  it('does not trust a role name without the matching permission map', () => {
    // A super-admin role name with an empty map still cannot open sections: the server always supplies fullAccess()
    // for a real super admin, so this combination only arises from a forged or broken input.
    expect(authorizeAction('list_user_profiles', { role: SUPER_ADMIN_ROLE, permissions: {} }).ok).toBe(false)
  })

  it('clientCan mirrors authorizeAction', () => {
    expect(clientCan('list_reports', moderator)).toBe(true)
    expect(clientCan('reject_withdrawal', moderator)).toBe(false)
  })
})
