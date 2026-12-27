import { describe, it, expect } from 'vitest'
import { isAuthUnavailable, signInOutageMessage, SIGN_IN_UNAVAILABLE_MESSAGE, SIGN_IN_RATE_LIMITED_MESSAGE } from '../signInError.js'

describe('signInOutageMessage', () => {
  it.each([
    ['a gateway timeout', { name: 'AuthRetryableFetchError', status: 504, message: '{}' }],
    ['the auth database failing', { name: 'AuthApiError', status: 500, code: 'unexpected_failure' }],
    ['no connection', { name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' }],
    ['the account lookup timing out', new Error('Supabase error (522): <html>')],
    ['a fetch that never connected', new TypeError('Failed to fetch')],
  ])('%s is an outage, not a wrong password', (_, error) => {
    expect(signInOutageMessage(error)).toBe(SIGN_IN_UNAVAILABLE_MESSAGE)
  })

  it('rate limiting has its own message', () => {
    expect(signInOutageMessage({ status: 429, code: 'over_request_rate_limit' })).toBe(SIGN_IN_RATE_LIMITED_MESSAGE)
  })

  it.each([
    [{ name: 'AuthApiError', status: 400, code: 'invalid_credentials', message: 'Invalid login credentials' }],
    [{ status: 400, code: 'email_not_confirmed' }],
    [new Error('Supabase error (403): permission denied')],
    [null], [undefined],
  ])('%o is left to the page', (error) => {
    expect(isAuthUnavailable(error)).toBe(false)
    expect(signInOutageMessage(error)).toBe('')
  })
})
