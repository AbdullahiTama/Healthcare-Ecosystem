import { describe, it, expect } from 'vitest'
import { scrubSecrets } from './scrubSecrets'

describe('scrubSecrets', () => {
  it('removes link and session tokens from every URL in an event, and nothing else', () => {
    const event = {
      request: { url: 'https://carefindhub.com/reset-password?welcome=1&portal=affiliate#token_hash=SECRET1&type=recovery' },
      breadcrumbs: [{ data: { from: '/reset-password?token_hash=SECRET2&type=recovery', to: '/affiliate?mode=signin' } }],
      urls: ['https://x.test/#access_token=SECRET3&refresh_token=SECRET4'],
      message: 'error_code=otp_expired',
    }
    event.self = event
    const out = scrubSecrets(event)
    expect(out.request.url).toBe('https://carefindhub.com/reset-password?welcome=1&portal=affiliate#token_hash=[removed]&type=recovery')
    expect(out.breadcrumbs[0].data).toEqual({ from: '/reset-password?token_hash=[removed]&type=recovery', to: '/affiliate?mode=signin' })
    expect(out.urls[0]).not.toMatch(/SECRET/)
    expect(out.message).toBe('error_code=otp_expired')
  })
})
