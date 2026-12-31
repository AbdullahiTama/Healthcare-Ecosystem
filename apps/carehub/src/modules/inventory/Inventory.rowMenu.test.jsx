// ActionMenu in its floating form, as Inventory rows use it: drawn on the page, kept on screen, one menu per row.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { ActionMenu } from '../../components/ui'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root, rowClick, picked
const menus = () => [...document.querySelectorAll('[role="menu"]')]
const trigger = (n) => document.querySelector(`button[aria-label="Actions for ${n}"]`)
const key = (el, k) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })) })
beforeEach(async () => {
  rowClick = vi.fn(); picked = vi.fn()
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  await act(async () => root.render(<div style={{ overflow: 'hidden' }}>{['A', 'B'].map((n) => (
    <div key={n} onClick={rowClick}><ActionMenu floating triggerLabel={'Actions for ' + n} menuLabel={'Actions for ' + n}
      items={[{ label: 'Edit', onClick: () => picked(n) }, { label: 'Delete', danger: true }]}>x</ActionMenu></div>))}</div>))
})
afterEach(async () => { vi.restoreAllMocks(); await act(async () => root.unmount()); host.remove() })

describe('a row menu', () => {
  it('is drawn outside the clipping table, focuses its first entry, and acts on its own row only', async () => {
    await act(async () => trigger('B').click()); rowClick.mockClear()
    expect(menus()).toHaveLength(1)
    expect(host.contains(menus()[0])).toBe(false)
    expect(document.activeElement.textContent).toBe('Edit')
    await act(async () => document.activeElement.click())
    expect(picked.mock.calls).toEqual([['B']])
    expect(rowClick).not.toHaveBeenCalled()
    expect(menus()).toHaveLength(0)
    expect(document.activeElement).toBe(trigger('B'))
  })
  it('Escape, Tab, an outside click and another row\'s menu close it', async () => {
    for (const k of ['Escape', 'Tab']) {
      await act(async () => trigger('A').click()); await key(document.activeElement, k)
      expect(menus()).toHaveLength(0); expect(document.activeElement).toBe(trigger('A'))
    }
    await act(async () => trigger('A').click())
    await act(async () => { trigger('B').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); trigger('B').click() })
    expect(menus().map((m) => m.getAttribute('aria-label'))).toEqual(['Actions for B'])
    await act(async () => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    expect(menus()).toHaveLength(0)
  })
  it('opens upwards near the bottom and stays inside the left edge', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      return this.getAttribute('role') === 'menu' ? { width: 210, height: 160 } : { top: 700, bottom: 740, left: 10, right: 50 }
    })
    await act(async () => trigger('A').click())
    expect(menus()[0].style.top).toBe('534px') // 700 - 6 - 160
    expect(menus()[0].style.left).toBe('8px')
  })
})
