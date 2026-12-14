// ConfirmDialog's typed confirmation (confirmWord): a single tap must never run an action the app cannot undo
// (CODE_AUDIT A109: a staff member deactivated by an accidental tap).
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ConfirmDialog } from '../index'
import { typeInto, confirmWordInput } from '../../../test/confirmWord'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host, root
const confirmButton = (label) => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === label)
const cancelButton = () => confirmButton('Cancel')

function Harness({ onConfirm, word = 'DEACTIVATE', busy = false }) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <button type='button' onClick={() => setOpen(true)}>Open again</button>
      <ConfirmDialog show={open} onClose={() => setOpen(false)} onConfirm={onConfirm} title='Deactivate Ada?'
        consequence='Ada loses access straight away.' confirmLabel='Deactivate' confirmWord={word} busy={busy} busyLabel='Deactivating…' />
    </>
  )
}
const render = (el) => act(async () => { root.render(el) })

beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = '' })

describe('ConfirmDialog ▸ confirmWord', () => {
  it('keeps the confirm button off until the word is typed, then confirms once', async () => {
    const onConfirm = vi.fn()
    await render(<Harness onConfirm={onConfirm} />)
    const input = confirmWordInput('DEACTIVATE')
    expect(input).not.toBeNull()
    expect(confirmButton('Deactivate').disabled).toBe(true)

    await act(async () => confirmButton('Deactivate').click())
    expect(onConfirm).not.toHaveBeenCalled()

    await act(async () => typeInto(input, 'DEACTIVAT'))
    expect(confirmButton('Deactivate').disabled).toBe(true)
    expect(input.getAttribute('aria-invalid')).toBe('true')

    await act(async () => typeInto(input, 'DEACTIVATE'))
    expect(confirmButton('Deactivate').disabled).toBe(false)
    await act(async () => confirmButton('Deactivate').click())
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('ignores case and surrounding spaces (phone keyboards), but not a different word', async () => {
    const onConfirm = vi.fn()
    await render(<Harness onConfirm={onConfirm} />)
    const input = confirmWordInput('DEACTIVATE')
    await act(async () => typeInto(input, '  deactivate '))
    expect(confirmButton('Deactivate').disabled).toBe(false)
    await act(async () => typeInto(input, 'DELETE'))
    expect(confirmButton('Deactivate').disabled).toBe(true)
  })

  it('Enter confirms only once the word matches', async () => {
    const onConfirm = vi.fn()
    await render(<Harness onConfirm={onConfirm} />)
    const input = confirmWordInput('DEACTIVATE')
    const enter = () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await act(async () => enter())
    expect(onConfirm).not.toHaveBeenCalled()
    await act(async () => typeInto(input, 'DEACTIVATE'))
    await act(async () => enter())
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('focuses the word field on open, never the destructive button, and labels it for screen readers', async () => {
    await render(<Harness onConfirm={vi.fn()} />)
    const input = confirmWordInput('DEACTIVATE')
    expect(document.activeElement).toBe(input)
    expect(input.getAttribute('aria-describedby')).toBeTruthy()
    expect(document.getElementById(input.getAttribute('aria-describedby')).textContent).toContain('stays off until you type DEACTIVATE')
  })

  it('starts empty every time it opens, so a word typed for one record never carries over', async () => {
    await render(<Harness onConfirm={vi.fn()} />)
    await act(async () => typeInto(confirmWordInput('DEACTIVATE'), 'DEACTIVATE'))
    await act(async () => cancelButton().click())
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Open again').click())
    expect(confirmWordInput('DEACTIVATE').value).toBe('')
    expect(confirmButton('Deactivate').disabled).toBe(true)
  })

  it('while busy, both buttons and the field are off', async () => {
    await render(<Harness onConfirm={vi.fn()} busy />)
    expect(cancelButton().disabled).toBe(true)
    expect(confirmWordInput('DEACTIVATE').disabled).toBe(true)
    const confirm = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.getAttribute('data-loading') === 'true')
    expect(confirm.disabled).toBe(true)
  })

  it('without confirmWord it behaves as before: no field, confirm on and Cancel focused', async () => {
    const onConfirm = vi.fn()
    await render(<ConfirmDialog show onClose={() => {}} onConfirm={onConfirm} title='Delete expense?' consequence='You can undo this.' />)
    expect(document.querySelector('[role="dialog"] input')).toBeNull()
    expect(document.activeElement.textContent.trim()).toBe('Cancel')
    await act(async () => confirmButton('Delete').click())
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})
