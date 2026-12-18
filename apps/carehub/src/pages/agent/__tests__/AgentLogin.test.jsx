// The agent sign-in stays for existing referral agents; newcomers are sent to the affiliate programme.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../../providers/AuthProvider', () => ({ useAuth: () => ({ loginAgent: vi.fn(), sessionNotice: null }) }))
vi.mock('../../../services/supabase', () => ({ getAgentByEmail: vi.fn() }))
vi.mock('../../../lib/authClient', () => ({ authClient: { auth: { signInWithPassword: vi.fn() } } }))

import AgentLogin from '../AgentLogin.jsx'

let host, root
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('AgentLogin', () => {
  it('signs in existing agents and points newcomers to the affiliate programme, not the old agent application', async () => {
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
    await act(async () => { root.render(<MemoryRouter><AgentLogin /></MemoryRouter>) })
    expect(host.textContent).toContain('Sign in for existing referral agents')
    const hrefs = [...host.querySelectorAll('a')].map((a) => a.getAttribute('href'))
    expect(hrefs).toContain('/affiliate')
    expect(hrefs).not.toContain('/apply-agent')
    expect(host.textContent).toContain('Join the affiliate programme')
    expect(host.textContent).not.toMatch(/Apply to become a Referral Agent/)
  })
})
