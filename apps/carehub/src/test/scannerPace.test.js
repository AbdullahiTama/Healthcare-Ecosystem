// The scanner-pace helper makes a simulated burst a scan however slowly the machine runs it (CODE_AUDIT A54).
import { describe, it, expect } from 'vitest'
import { createKeyboardScanDetector } from '../lib/barcodeScanner'
import { atScannerPace } from './scannerPace'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function burst(detector, code, gapMs) {
  let result = null
  for (const key of code) { detector.keydown({ key }, Date.now()); await sleep(gapMs) }
  result = detector.keydown({ key: 'Enter' }, Date.now())
  return result
}

describe('atScannerPace', () => {
  it('without it, keys 60 ms apart (a slow machine) are not a scan', async () => {
    expect(await burst(createKeyboardScanDetector(), '6201234567890', 60)).toBeNull()
  })

  it('with it, the same slow burst is a scan', async () => {
    const r = await atScannerPace(() => burst(createKeyboardScanDetector(), '6201234567890', 60))
    expect(r).toEqual({ type: 'scan', code: '6201234567890' })
  })

  it('a burst after earlier hand typing still starts afresh, and the real clock is back afterwards', async () => {
    const d = createKeyboardScanDetector()
    d.keydown({ key: 'a' }, Date.now())
    const before = Date.now()
    const r = await atScannerPace(() => burst(d, '6201234567890', 0))
    expect(r).toEqual({ type: 'scan', code: '6201234567890' })
    expect(Math.abs(Date.now() - before)).toBeLessThan(900)
  })
})
