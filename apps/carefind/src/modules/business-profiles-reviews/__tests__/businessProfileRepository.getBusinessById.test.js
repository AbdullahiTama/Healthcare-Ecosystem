// CODE_AUDIT A154: a facility profile is read from the public listing (carefind_businesses), and only if it is not
// listed from the table, where row policies return it to its own people alone. Neither read asks for a private field.
import { describe, it, expect, vi } from 'vitest'

vi.mock('../../../config/supabaseClient', () => ({ supabase: {} }))
import { createBusinessProfileRepository } from '../repositories/businessProfileRepository'

const PRIVATE = ['owner', 'email', 'plan', 'plan_expires_at', 'referring_agent_id', 'referral_code_used', 'consultation_medium_link']

// One answer per source: { data, error }.
function clientWith(answers) {
  const selects = []
  const client = {
    from: vi.fn((source) => {
      const q = {
        select: vi.fn((cols) => { selects.push({ source, cols }); return q }),
        eq: vi.fn(() => q),
        maybeSingle: vi.fn(async () => answers[source] ?? { data: null, error: null }),
      }
      return q
    }),
  }
  return { client, selects }
}

describe('businessProfileRepository.getBusinessById', () => {
  it('reads a listed facility from the public listing only', async () => {
    const { client, selects } = clientWith({ carefind_businesses: { data: { id: 'b1', name: 'Yaba Pharmacy' }, error: null } })
    const biz = await createBusinessProfileRepository({ client }).getBusinessById('b1')
    expect(biz).toEqual({ id: 'b1', name: 'Yaba Pharmacy' })
    expect(client.from.mock.calls.map((c) => c[0])).toEqual(['carefind_businesses'])
    const cols = selects[0].cols.split(',').map((c) => c.trim())
    for (const c of PRIVATE) expect(cols).not.toContain(c)
  })

  it('falls back to the table for a facility that is not listed (an owner previewing it)', async () => {
    const { client, selects } = clientWith({ businesses: { data: { id: 'b2', name: 'Hidden Clinic', visible_on_carefind: false }, error: null } })
    const biz = await createBusinessProfileRepository({ client }).getBusinessById('b2')
    expect(biz).toMatchObject({ id: 'b2', visible_on_carefind: false })
    expect(client.from.mock.calls.map((c) => c[0])).toEqual(['carefind_businesses', 'businesses'])
    expect(selects[1].cols).toBe(selects[0].cols)
  })

  it('returns null when neither read finds it', async () => {
    const { client } = clientWith({})
    expect(await createBusinessProfileRepository({ client }).getBusinessById('nope')).toBeNull()
  })

  it('throws a failed listing read instead of guessing', async () => {
    const { client } = clientWith({ carefind_businesses: { data: null, error: { message: 'network down' } } })
    await expect(createBusinessProfileRepository({ client }).getBusinessById('b1')).rejects.toMatchObject({ message: 'network down' })
    expect(client.from).toHaveBeenCalledTimes(1)
  })
})
