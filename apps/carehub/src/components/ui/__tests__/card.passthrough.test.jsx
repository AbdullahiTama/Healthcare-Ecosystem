// The shared Card passes accessibility and test attributes (aria-*, data-*, id) to its element, so a Card can be a
// labelled region, announce aria-busy or be hidden from assistive technology; any other prop is still ignored.
import { describe, it, expect, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { Card } from '../index.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host, root
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('Card', () => {
  it('passes aria-*, data-* and id, and nothing else', async () => {
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
    await act(async () => { root.render(<Card id='c1' aria-label='Clinical context' aria-busy data-kind='x' padding={4} onFoo='no'>Hi</Card>) })
    const el = host.firstChild
    expect(el.getAttribute('aria-label')).toBe('Clinical context')
    expect(el.getAttribute('aria-busy')).toBe('true')
    expect(el.getAttribute('data-kind')).toBe('x')
    expect(el.id).toBe('c1')
    expect(el.hasAttribute('padding')).toBe(false)
    expect(el.hasAttribute('onfoo')).toBe(false)
    expect(el.getAttribute('role')).toBeNull()
  })
})
