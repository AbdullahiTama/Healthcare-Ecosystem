import { describe, it, expect } from 'vitest'
import { chatModeFor } from '../SupportChatMount.jsx'

describe('which chat bubble a page shows', () => {
  const business = { auth: { isAdmin: false, brand: { id: 'b1' } } }
  const admin = { auth: { isAdmin: true } }
  it('visitors get the visitor chat on public pages', () => {
    for (const p of ['/', '/login', '/register', '/forgot-password', '/apply-agent', '/agent/login']) expect(chatModeFor(p, {})).toBe('guest')
  })
  it('signed-in business users get their own chat; the dashboard and affiliate portal mount theirs', () => {
    expect(chatModeFor('/', business)).toBe('customer')
    expect(chatModeFor('/dashboard/home', business)).toBeNull()
    expect(chatModeFor('/affiliate', {})).toBeNull()
    expect(chatModeFor('/receipt/123', {})).toBeNull()
  })
  it('the admin console and support desk get the agent console', () => {
    expect(chatModeFor('/admin', admin)).toBe('agent')
    expect(chatModeFor('/admin', {})).toBeNull()
    expect(chatModeFor('/support-desk', {})).toBe('agent')
  })
  it('signed-in referral agents chat as customers', () => {
    expect(chatModeFor('/agent', { agent: { id: 'x' } })).toBe('customer')
  })
})
