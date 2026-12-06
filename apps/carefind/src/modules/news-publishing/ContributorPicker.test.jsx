// Choosing co-authors: search real members, keyboard selection, removal, limits and the search states.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { useState } from 'react'
import ContributorPicker from './ContributorPicker.jsx'
import { MAX_CONTRIBUTORS } from '../../lib/newsAuthors.js'
import { accessibleText } from '../../test/accessibleText.js'

const LEAD = { id: 'lead', name: 'Joseph Bello', avatarUrl: null }
const DANIEL = { id: 'd', name: 'Daniel Okafor', avatarUrl: null, isVerified: true, label: 'Doctor' }
const MARY = { id: 'm', name: 'Mary Eze', avatarUrl: null, isVerified: false, label: '' }

function Harness({ initial = [], search, onChange = () => {} }) {
  const [value, setValue] = useState(initial)
  return <ContributorPicker value={value} onChange={(v) => { setValue(v); onChange(v) }} lead={LEAD} leadLabel="(you)" search={search} hint="They are told when it is published." />
}

const box = () => screen.getByRole('combobox', { name: 'Add a co-author' })
async function type(value) {
  fireEvent.change(box(), { target: { value } })
  await act(async () => { vi.advanceTimersByTime(300) })
  await act(async () => {})
}
const credited = () => within(screen.getByRole('list', { name: 'Credited on this story' })).getAllByRole('listitem').map(accessibleText)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('ContributorPicker', () => {
  it('shows the lead writer, who cannot be removed', () => {
    render(<Harness search={vi.fn()} />)
    expect(credited()).toEqual(['Joseph Bello (you)Lead writer'])
    expect(screen.queryByRole('button', { name: /Remove Joseph/ })).toBeNull()
  })

  it('searches after 2 letters, lists members (not the lead writer), adds one with the keyboard and announces it', async () => {
    const search = vi.fn(async () => [LEAD, DANIEL, MARY])
    const onChange = vi.fn()
    render(<Harness search={search} onChange={onChange} />)
    await type('d')
    expect(search).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('Type at least 2 letters.')
    await type('da')
    expect(search).toHaveBeenCalledWith('da')
    expect(box()).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getAllByRole('option').map(accessibleText)).toEqual(['Daniel OkaforDoctor', 'Mary Eze'])
    fireEvent.keyDown(box(), { key: 'ArrowDown' })
    expect(box()).toHaveAttribute('aria-activedescendant', screen.getAllByRole('option')[0].id)
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith([DANIEL])
    expect(credited()).toEqual(['Joseph Bello (you)Lead writer', 'Daniel OkaforCo-author'])
    expect(box()).toHaveValue('')
    expect(screen.getByRole('status')).toHaveTextContent('Daniel Okafor added as a co-author.')
    expect(document.activeElement).toBe(box())
  })

  it('does not offer people already credited; removing one puts focus back in the search box', async () => {
    const search = vi.fn(async () => [DANIEL, MARY])
    render(<Harness initial={[DANIEL]} search={search} />)
    await type('ok')
    expect(screen.getAllByRole('option').map(accessibleText)).toEqual(['Mary Eze'])
    fireEvent.click(screen.getByRole('button', { name: 'Remove Daniel Okafor' }))
    expect(credited()).toEqual(['Joseph Bello (you)Lead writer'])
    expect(document.activeElement).toBe(box())
    expect(screen.getByRole('status')).toHaveTextContent('Daniel Okafor removed.')
  })

  it('says when nobody matches, and offers a retry when the search fails', async () => {
    const search = vi.fn().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce([MARY])
    render(<Harness search={search} />)
    await type('zz')
    expect(screen.getByRole('status')).toHaveTextContent('No CareFind members match “zz”.')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await type('ma')
    expect(screen.getByRole('status')).toHaveTextContent('Could not search members right now.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await act(async () => { vi.advanceTimersByTime(300) })
    await act(async () => {})
    expect(screen.getAllByRole('option').map(accessibleText)).toEqual(['Mary Eze'])
  })

  it('ignores a slow answer to an older query', async () => {
    let resolveOld
    const search = vi.fn((q) => (q === 'da' ? new Promise((r) => { resolveOld = r }) : Promise.resolve([MARY])))
    render(<Harness search={search} />)
    await type('da')
    await type('mar')
    await act(async () => { resolveOld([DANIEL]) })
    expect(screen.getAllByRole('option').map(accessibleText)).toEqual(['Mary Eze'])
  })

  it(`stops at ${MAX_CONTRIBUTORS} co-authors and says why`, () => {
    const many = Array.from({ length: MAX_CONTRIBUTORS }, (_, i) => ({ id: `p${i}`, name: `Person ${i}` }))
    render(<Harness initial={many} search={vi.fn()} />)
    expect(box()).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent(`You can credit up to ${MAX_CONTRIBUTORS} co-authors.`)
  })

  it('Escape closes the list', async () => {
    render(<Harness search={vi.fn(async () => [MARY])} />)
    await type('ma')
    fireEvent.keyDown(box(), { key: 'Escape' })
    expect(box()).toHaveAttribute('aria-expanded', 'false')
  })
})
