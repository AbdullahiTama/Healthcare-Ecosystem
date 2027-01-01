import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import NewYearGreeting from '@care-ecosystem/design-system/components/festive/NewYearGreeting'

// The component is shared with CareHub; it is tested here because the
// design-system package has no test runner of its own.
const on = (...date) => vi.setSystemTime(new Date(...date))
const show = () => render(<NewYearGreeting message="Good health this year." />)
const greeting = () => screen.queryByRole('region', { name: 'New Year greeting' })

describe('NewYearGreeting', () => {
  beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); sessionStorage.clear() })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })

  it.each([
    ['31 December, last minute', [2026, 11, 31, 23, 59], false],
    ['1 January, midnight', [2027, 0, 1, 0, 0], true],
    ['7 January, last minute', [2027, 0, 7, 23, 59], true],
    ['8 January', [2027, 0, 8, 0, 0], false],
    ['1 February', [2027, 1, 1], false],
  ])('%s', (_, date, visible) => {
    on(...date)
    show()
    expect(!!greeting()).toBe(visible)
  })

  it('names the current year and shows the app message', () => {
    on(2027, 0, 1)
    show()
    expect(screen.getByText('Happy New Year 2027!')).toBeTruthy()
    expect(screen.getByText('Good health this year.')).toBeTruthy()
  })

  it('stays closed for the year, then returns the next', () => {
    on(2027, 0, 1)
    const first = show()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss New Year greeting' }))
    expect(greeting()).toBeNull()
    first.unmount()

    on(2027, 0, 3)
    const second = show()
    expect(greeting()).toBeNull()
    second.unmount()

    on(2028, 0, 1)
    show()
    expect(screen.getByText('Happy New Year 2028!')).toBeTruthy()
  })

  it('plays its opening once per visit', () => {
    on(2027, 0, 1)
    const first = show()
    const opening = () => document.querySelector('.ds-ny-pulse').parentElement
    expect(opening().classList.contains('ds-ny-play')).toBe(true)
    first.unmount()
    show()
    expect(opening().classList.contains('ds-ny-play')).toBe(false)
  })

  it('lights a firework per press, keeping at most four', () => {
    on(2027, 0, 1)
    show()
    const count = () => document.querySelectorAll('.ds-ny-glow').length
    const before = count()
    const button = screen.getByRole('button', { name: 'Light a firework' })
    fireEvent.click(button)
    expect(count()).toBe(before + 1)
    for (let i = 0; i < 9; i++) fireEvent.click(button)
    expect(count()).toBe(before + 4)
  })

  it('still shows and closes when storage is blocked', () => {
    on(2027, 0, 1)
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss New Year greeting' }))
    expect(greeting()).toBeNull()
  })
})
