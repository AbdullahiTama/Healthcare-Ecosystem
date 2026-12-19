// @vitest-environment node
// CODE_AUDIT A154, ADR-Business-Private-Fields option B: everything a patient sees about a business is read from the
// public listing (carefind_businesses). Once the public row policy on `businesses` is limited to anonymous visitors,
// a signed-in patient's direct read of `businesses` returns nothing, so a new direct read would quietly break a
// screen; and before then it would reach private fields. This guard lists every direct read and write that is meant
// to stay on the table (own business, admin console, writes); anything else fails here.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../../', import.meta.url))

// file → number of direct `.from('businesses')` uses expected, and why they stay.
const ALLOWED_TABLE_USES = {
  // Admin console: platform admins read every business, hidden ones included; suspend, revoke and delete are writes.
  'modules/businesses-hub/repositories/businessRepository.js': 6,
  // Own business: the owner's list ("my businesses") and the claimant's visibility switch (a write).
  'modules/account/repositories/profileRepository.js': 1,
  'modules/claims/repositories/claimRepository.js': 1,
  // Admin dashboard (owner_name, owner_email, plan) and the owner's own businesses.
  'hooks/queries.js': 2,
  // Profile fallback for a facility that is not listed: returns it to its own people only.
  'modules/business-profiles-reviews/repositories/businessProfileRepository.js': 0,
}
// Embeds of the table itself, `businesses(...)`, that are meant to stay (the claimant's own listings).
const ALLOWED_EMBEDS = {
  'modules/claims/repositories/claimRepository.js': 1,
}

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'test' || name === '__tests__' ? [] : sourceFiles(path)
    return /\.(jsx?|tsx?)$/.test(name) && !/\.test\./.test(name) ? [path] : []
  })
}

const files = sourceFiles(SRC).map((path) => ({ rel: relative(SRC, path).split('\\').join('/'), text: readFileSync(path, 'utf8') }))
// Comments are not code.
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

describe('public business reads go through carefind_businesses (A154)', () => {
  it('direct reads of the businesses table are only the listed own-business, admin and write paths', () => {
    const found = {}
    for (const { rel, text } of files) {
      const n = (code(text).match(/\.from\(\s*['"`]businesses['"`]\s*\)/g) || []).length
      if (n) found[rel] = n
    }
    const expected = Object.fromEntries(Object.entries(ALLOWED_TABLE_USES).filter(([, n]) => n > 0))
    expect(found).toEqual(expected)
  })

  it('the facility profile reads the listing first and the table only as its fallback', () => {
    const text = code(files.find((f) => f.rel === 'modules/business-profiles-reviews/repositories/businessProfileRepository.js').text)
    expect(text).toMatch(/read\('carefind_businesses'\)[\s\S]*read\('businesses'\)/)
  })

  it('embeds name the public listing (businesses:carefind_businesses(...)), except the listed own-business one', () => {
    const found = {}
    for (const { rel, text } of files) {
      const n = (code(text).match(/(?<![\w:])businesses(?:![\w]+)?\(/g) || []).length
      if (n) found[rel] = n
    }
    expect(found).toEqual(ALLOWED_EMBEDS)
  })

  it('no CareFind read selects a private business field from the listing', () => {
    const PRIVATE = /\b(owner|email|plan|plan_expires_at|referring_agent_id|referral_code_used|consultation_medium_link)\b/
    for (const { rel, text } of files) {
      for (const m of code(text).matchAll(/carefind_businesses\(([^)]*)\)/g)) {
        expect(`${rel}: ${m[1]}`).not.toMatch(PRIVATE)
      }
    }
  })
})
