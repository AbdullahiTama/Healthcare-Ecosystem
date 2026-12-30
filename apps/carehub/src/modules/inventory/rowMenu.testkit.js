// Test helper: a product row's three-dot menu, opened and used as a person would.
import { act } from 'react'

export const rowMenus = () => [...document.querySelectorAll('button[aria-label^="Actions for "]')]
export async function openRowMenu(row = 0) {
  const trigger = typeof row === 'number' ? rowMenus()[row] : rowMenus().find((b) => b.getAttribute('aria-label') === 'Actions for ' + row)
  await act(async () => trigger.click())
  return [...document.querySelectorAll('[role="menuitem"]')]
}
export async function chooseRowAction(label, row = 0) {
  const item = (await openRowMenu(row)).find((b) => b.textContent === label)
  if (!item) throw new Error('No "' + label + '" in the row menu')
  await act(async () => item.click())
  await act(async () => {})
}
