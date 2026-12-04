import { useLayoutEffect, useState } from 'react'

// The height a full-screen view has to fill: the visible height of the nearest
// scrolling ancestor of `ref` (the dashboard shell's content area), less
// whatever sits above the view inside it. Kept current with a ResizeObserver,
// so a banner appearing above the content (offline, plan expiry) or a window
// resize shrinks the view instead of making the page scroll.
//
// Why: the shell's content area scrolls (`flex: 1; overflow: auto`) and its
// <main> has no height, so `height: 100%` on a page resolves to `auto`. A view
// that is meant to fit the screen (the POS till: search on top, the product
// grid and the cart scrolling inside their own panels) then grows to its
// content and the whole page scrolls, taking the search bar off screen
// (docs/architecture/POS-Search-Always-Visible.md).
//
// Returns null while disabled, before the first measurement, or where
// ResizeObserver is missing (tests in jsdom); callers keep their fallback.
export function useScrollAreaHeight(ref, enabled = true) {
  const [height, setHeight] = useState(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!enabled || !el) { setHeight(null); return undefined }
    const area = scrollingAncestor(el)
    if (!area || typeof ResizeObserver === 'undefined') { setHeight(null); return undefined }
    const measure = () => {
      // Content above the view inside the area (e.g. a notice from a route guard).
      const above = el.getBoundingClientRect().top - area.getBoundingClientRect().top + area.scrollTop
      const next = Math.max(0, Math.floor(area.clientHeight - Math.max(0, above)))
      setHeight((prev) => (prev === next ? prev : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    return () => observer.disconnect()
  }, [ref, enabled])
  return height
}

export function scrollingAncestor(el) {
  for (let node = el?.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if (overflowY === 'auto' || overflowY === 'scroll') return node
  }
  return null
}
