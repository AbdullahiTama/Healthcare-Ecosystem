// The longest message the provider takes: seven parts, 1,000 places in GSM-7, 469 in Unicode (sendozi.com/docs/sms-api).
import { describe, it, expect } from 'vitest'
import { buildMessages, isTooLong } from '../services/compose.js'
import { measure } from '../services/segments.js'

describe('the longest message', () => {
  it.each([['a', 1000, false], ['a', 1001, true], ['€', 500, false], ['€', 501, true], ['ẹ', 469, false], ['ẹ', 470, true]])('%s x %i too long: %s', (c, n, expected) => expect(isTooLong(measure(c.repeat(n)))).toBe(expected))
  it('is stopped at review and never priced', () => {
    const quote = (body) => ({ campaign: { body, purpose: 'service' }, settings: {}, business_name: 'Hope', rows: [{ client_id: 'c1', full_name: 'Ada', phone: '+2348030000001', price_kobo: 1000 }] })
    expect(buildMessages(quote('a'.repeat(1001)), { origin: 'https://x.ng' })).toMatchObject({ messages: [], cost_kobo: 0, needsCorrection: [{ id: 'c1', reason: 'Longer than 7 parts or 1,000 characters' }] })
    expect(buildMessages(quote('a'.repeat(1000)), { origin: 'https://x.ng' })).toMatchObject({ needsCorrection: [], segments: 7, cost_kobo: 7000 })
  })
})
