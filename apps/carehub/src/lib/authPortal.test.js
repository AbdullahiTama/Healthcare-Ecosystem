import { describe, it, expect } from 'vitest'
import { portalKey, signInPathFor } from './authPortal'

const q = (s) => new URLSearchParams(s)
describe('authPortal', () => {
  it('maps known portals to their sign-in page', () => {
    expect(signInPathFor(q('portal=affiliate'))).toBe('/affiliate?mode=signin')
    expect(signInPathFor(q('welcome=1&portal=support-desk'))).toBe('/support-desk')
  })
  it('falls back to the business sign-in for anything else', () => {
    expect(signInPathFor(q(''))).toBe('/login')
    expect(signInPathFor(q('portal=//evil.example'))).toBe('/login')
    expect(signInPathFor(q('portal=constructor'))).toBe('/login')
    expect(portalKey(q('portal=admin'))).toBeNull()
  })
})
