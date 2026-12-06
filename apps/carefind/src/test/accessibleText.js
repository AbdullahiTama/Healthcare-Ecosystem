// The text a screen reader gets from an element: its text without the parts marked aria-hidden (decorative initials,
// icons). Whitespace is collapsed.
export function accessibleText(el) {
  const copy = el.cloneNode(true)
  copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove())
  return copy.textContent.replace(/\s+/g, ' ').trim()
}
