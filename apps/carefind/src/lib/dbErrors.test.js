import { describe, it, expect } from 'vitest'
import { isMissingColumn } from './dbErrors.js'

describe('isMissingColumn', () => {
  it('recognises the undefined-column error by code or by message, and nothing else', () => {
    expect(isMissingColumn({ code: '42703', message: 'x' })).toBe(true)
    expect(isMissingColumn({ code: 42703 })).toBe(true)
    expect(isMissingColumn({ code: 'PGRST100', message: 'column gifts.live_show_id does not exist' })).toBe(true)
    expect(isMissingColumn({ code: '42501', message: 'permission denied for table gifts' })).toBe(false)
    expect(isMissingColumn({ code: 'PGRST202', message: 'Could not find the function' })).toBe(false)
    expect(isMissingColumn(null)).toBe(false)
    expect(isMissingColumn(undefined)).toBe(false)
  })
})
