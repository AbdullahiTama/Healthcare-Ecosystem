import { describe, it, expect, vi } from 'vitest'
import { captureReferralFromUrl } from './referralCapture'

function memoryStorage() {
  const m = new Map()
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }
}

describe('captureReferralFromUrl', () => {
  it('reports a valid code once per tab, upper-cased, with path and referrer', async () => {
    const repository = { trackReferral: vi.fn().mockResolvedValue({ ok: true }) }
    const storage = memoryStorage()
    const location = { search: '?ref=ab12cd34', pathname: '/register' }
    await captureReferralFromUrl({ location, storage, referrer: 'https://x.example/', repository })
    await captureReferralFromUrl({ location, storage, referrer: '', repository })
    expect(repository.trackReferral).toHaveBeenCalledTimes(1)
    expect(repository.trackReferral).toHaveBeenCalledWith('AB12CD34', '/register', 'https://x.example/')
  })

  it('ignores missing or malformed codes', () => {
    const repository = { trackReferral: vi.fn() }
    for (const search of ['', '?ref=', '?ref=a b', '?ref=<script>', '?ref=abc']) {
      expect(captureReferralFromUrl({ location: { search, pathname: '/' }, storage: memoryStorage(), repository })).toBeNull()
    }
    expect(repository.trackReferral).not.toHaveBeenCalled()
  })

  it('never throws when the request fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const repository = { trackReferral: vi.fn().mockRejectedValue(new Error('offline')) }
    await expect(captureReferralFromUrl({ location: { search: '?ref=ABCDEFGH', pathname: '/' }, storage: memoryStorage(), repository })).resolves.toBeUndefined()
    warn.mockRestore()
  })
})
