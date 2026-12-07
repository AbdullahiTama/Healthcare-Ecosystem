// @vitest-environment node
// The scanner-pace helper makes a simulated burst a scan however slowly the machine runs it (CODE_AUDIT A54).
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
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

// A54 came back (2026-12-07, Debts in a coverage run) because scanner tests written after it typed their bursts on the
// real clock. Any test that simulates a scan key by key (`for (const ch of code)`) must run it through atScannerPace.
describe('every simulated scan runs at a scanner\'s pace', () => {
  const src = fileURLToPath(new URL('..', import.meta.url))
  const testFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : testFiles(p)
    return /\.test\.jsx?$/.test(e.name) ? [p] : []
  })

  it('test files that type a scan key by key use atScannerPace', () => {
    const scanning = testFiles(src).filter((f) => readFileSync(f, 'utf8').includes('for (const ch of code)'))
    expect(scanning.length).toBeGreaterThanOrEqual(9)
    const missing = scanning.filter((f) => !readFileSync(f, 'utf8').includes('atScannerPace(')).map((f) => f.slice(src.length))
    expect(missing).toEqual([])
  })
})
