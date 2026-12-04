// useScrollAreaHeight sizes a full-screen view to the visible part of the
// dashboard's scrolling content area (docs/architecture/POS-Search-Always-Visible.md).
import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act, useRef } from 'react'
import { useScrollAreaHeight, scrollingAncestor } from '../useScrollAreaHeight'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let observers
class FakeResizeObserver {
  constructor(cb) { this.cb = cb; this.targets = []; observers.push(this) }
  observe(el) { this.targets.push(el) }
  disconnect() { this.disconnected = true }
}
const realRO = globalThis.ResizeObserver
beforeEach(() => { observers = []; globalThis.ResizeObserver = FakeResizeObserver })
afterEach(() => { globalThis.ResizeObserver = realRO; document.body.innerHTML = '' })

function Probe({ enabled, onHeight }) {
  const ref = useRef(null)
  const h = useScrollAreaHeight(ref, enabled)
  onHeight(h)
  return <div ref={ref} />
}

// A scroll area (overflow auto) of a given visible height, with the probe inside.
async function mount({ areaHeight, enabled = true }) {
  const area = document.createElement('div')
  area.style.overflowY = 'auto'
  let height = areaHeight
  Object.defineProperty(area, 'clientHeight', { get: () => height, configurable: true })
  document.body.appendChild(area)
  const seen = []
  const root = createRoot(area)
  await act(async () => { root.render(<Probe enabled={enabled} onHeight={(h) => seen.push(h)} />) })
  return {
    area, seen, root,
    resize: async (next) => { height = next; await act(async () => { observers.forEach((o) => o.cb([])) }) },
    rerender: async (on) => act(async () => { root.render(<Probe enabled={on} onHeight={(h) => seen.push(h)} />) }),
  }
}

describe('useScrollAreaHeight', () => {
  it('returns the visible height of the nearest scrolling ancestor', async () => {
    const { seen, area } = await mount({ areaHeight: 640 })
    expect(seen.at(-1)).toBe(640)
    expect(observers[0].targets).toEqual([area])
  })

  it('follows the area when it resizes (a banner appears, the window shrinks)', async () => {
    const { seen, resize } = await mount({ areaHeight: 768 })
    await resize(728)
    expect(seen.at(-1)).toBe(728)
  })

  it('is null while disabled and stops observing when switched off', async () => {
    const t = await mount({ areaHeight: 500, enabled: false })
    expect(t.seen.at(-1)).toBeNull()
    expect(observers).toHaveLength(0)
    await t.rerender(true)
    expect(t.seen.at(-1)).toBe(500)
    await t.rerender(false)
    expect(t.seen.at(-1)).toBeNull()
    expect(observers[0].disconnected).toBe(true)
  })

  it('keeps the caller\'s fallback where ResizeObserver is missing', async () => {
    globalThis.ResizeObserver = undefined
    const { seen } = await mount({ areaHeight: 640 })
    expect(seen.at(-1)).toBeNull()
  })
})

describe('scrollingAncestor', () => {
  it('finds the nearest ancestor that scrolls vertically, or none', () => {
    const outer = document.createElement('div'); outer.style.overflowY = 'scroll'
    const mid = document.createElement('div'); mid.style.overflowY = 'hidden'
    const el = document.createElement('div')
    outer.appendChild(mid); mid.appendChild(el); document.body.appendChild(outer)
    expect(scrollingAncestor(el)).toBe(outer)
    expect(scrollingAncestor(document.createElement('div'))).toBeNull()
  })
})
