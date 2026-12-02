import { vi } from 'vitest'

// Simulated USB-scanner bursts at a scanner's pace, whatever the machine's load (CODE_AUDIT A54).
// The scan detector (lib/barcodeScanner.js) tells a scanner from a person by the time between keys (at most
// SCAN_MAX_GAP_MS). A test types the burst in a loop, and every key re-renders the screen; on a busy CI runner one
// render could take longer than that gap, so the scan was read as hand typing and the test failed now and then.
// While `fn` runs, Date.now() is held at one instant a second ahead of the real clock: every key of the burst is
// 0 ms from the last (a scanner's pace), and the first key is far from any earlier real-time key, so it starts a new
// burst. Held, not stepped: other code calls Date.now() too (draft saves), and stepping per call would add gaps.
export async function atScannerPace(fn) {
  const t = Date.now() + 1000
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => t)
  try {
    return await fn()
  } finally {
    spy.mockRestore()
  }
}
