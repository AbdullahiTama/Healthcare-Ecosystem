// A small DOM test kit for component tests (CareHub has no Testing Library): mount with React's act, find elements
// by accessible name, label or text, and fire the events React listens for.
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

export async function mount(element) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(element) })
  return {
    host,
    rerender: (next) => act(async () => { root.render(next) }),
    unmount: async () => { await act(async () => { root.unmount() }); host.remove() },
  }
}

const matches = (text, want) => (want instanceof RegExp ? want.test(text) : text.trim() === want)
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim()
// A label's text as a screen reader reads it: without its aria-hidden parts (the shared fields' required " *").
const labelText = (l) => { const c = l.cloneNode(true); c.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove()); return norm(c.textContent) }

// The accessible name: aria-label, aria-labelledby, an associated <label>, or the text content.
export function nameOf(el) {
  if (el.getAttribute('aria-label')) return norm(el.getAttribute('aria-label'))
  const by = el.getAttribute('aria-labelledby')
  if (by) return norm(by.split(/\s+/).map((id) => el.ownerDocument.getElementById(id)?.textContent).join(' '))
  if (el.id) {
    const label = [...el.ownerDocument.querySelectorAll('label')].find((l) => l.htmlFor === el.id)
    if (label) return labelText(label)
  }
  const wrapping = el.closest('label')
  if (wrapping && wrapping !== el) return norm(wrapping.textContent)
  return norm(el.textContent)
}

const ROLE_SELECTORS = {
  button: 'button,[role="button"]', radio: 'input[type="radio"],[role="radio"]', checkbox: 'input[type="checkbox"]', link: 'a[href]',
  heading: 'h1,h2,h3,h4,h5,h6', table: 'table', alert: '[role="alert"]', status: '[role="status"]', region: '[role="region"],section[aria-label]',
  tab: '[role="tab"]', switch: '[role="switch"]', list: 'ul,ol,[role="list"]', textbox: 'input:not([type]),input[type="text"],input[type="email"],input[type="tel"],textarea',
}

export function allByRole(host, role, name, { level } = {}) {
  const els = [...host.querySelectorAll(ROLE_SELECTORS[role] || `[role="${role}"]`)]
  return els.filter((el) => (level ? el.tagName === `H${level}` : true) && (name == null || matches(nameOf(el), name)))
}
export function byRole(host, role, name, opts) {
  const found = allByRole(host, role, name, opts)
  if (!found.length) throw new Error(`No ${role}${name ? ` named ${name}` : ''}. Present: ${allByRole(host, role).map(nameOf).join(' | ')}`)
  return found[0]
}
export const queryByRole = (host, role, name, opts) => allByRole(host, role, name, opts)[0] || null

// The field a label names. Field ids are generated (CODE_AUDIT A140), so tests find a field by its label, as a person does.
export function byLabel(host, label) {
  const labels = [...host.querySelectorAll('label')].filter((l) => matches(labelText(l), label))
  for (const l of labels) {
    const el = l.htmlFor ? host.ownerDocument.getElementById(l.htmlFor) : l.querySelector('input,select,textarea')
    if (el) return el
  }
  const aria = [...host.querySelectorAll('[aria-label]')].find((el) => matches(norm(el.getAttribute('aria-label')), label))
  if (aria) return aria
  throw new Error(`No field labelled ${label}`)
}
export function queryByLabel(host, label) {
  try { return byLabel(host, label) } catch { return null }
}

export function allByText(host, text) {
  const out = []
  const walk = (el) => {
    const own = norm([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' '))
    if ((own && matches(own, text)) || (!el.children.length && matches(norm(el.textContent), text))) out.push(el)
    for (const c of el.children) walk(c)
  }
  walk(host)
  return out
}
export function byText(host, text) {
  const found = allByText(host, text)
  if (!found.length) throw new Error(`No text ${text}`)
  return found[0]
}
export const hasText = (host, text) => (text instanceof RegExp ? text.test(host.textContent) : host.textContent.includes(text))

export const click = (el) => act(async () => { el.click() })

// React tracks the input's value: set it through the native setter, then fire the event React listens for.
export async function type(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}

export const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

export async function waitFor(check, { timeout = 3000, interval = 20 } = {}) {
  const start = Date.now()
  let last
  for (;;) {
    try {
      return await check()
    } catch (e) {
      last = e
      if (Date.now() - start > timeout) throw last
      await act(async () => { await new Promise((r) => setTimeout(r, interval)) })
    }
  }
}
