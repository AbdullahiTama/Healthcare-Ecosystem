import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readerKey } from '../readerKey.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('readerKey', () => {
  beforeEach(() => { window.localStorage.clear(); vi.restoreAllMocks() })

  it('makes a random UUID once and keeps it in this browser', () => {
    const k = readerKey()
    expect(k).toMatch(UUID)
    expect(readerKey()).toBe(k)
    expect(window.localStorage.getItem('cf_reader_key')).toBe(k)
  })

  it('replaces a stored value that is not a UUID (the database would refuse it)', () => {
    window.localStorage.setItem('cf_reader_key', "x'); drop table news;--")
    expect(readerKey()).toMatch(UUID)
  })

  it('still works for this page when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    const k = readerKey()
    expect(k).toMatch(UUID)
    expect(readerKey()).toBe(k)
  })
})
