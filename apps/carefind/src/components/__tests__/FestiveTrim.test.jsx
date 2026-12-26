import { render, screen, act, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FestiveTrim, { CHRISTMAS_ENDS_AT, GREETING_MS } from '@care-ecosystem/design-system/components/festive/FestiveTrim'

describe('FestiveTrim', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('shows the lights on Christmas Day and the greeting only briefly', () => {
    vi.setSystemTime(new Date('2026-12-25T09:00:00+01:00'))
    render(<FestiveTrim />)
    expect(screen.getByTestId('festive-trim')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('Merry Christmas')
    act(() => { vi.advanceTimersByTime(GREETING_MS) })
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByTestId('festive-trim')).toBeTruthy()
  })

  it('is still up late on Boxing Day and comes down in an open tab when the day ends', () => {
    vi.setSystemTime(new Date('2026-12-26T23:58:00+01:00'))
    render(<FestiveTrim />)
    expect(screen.getByTestId('festive-trim')).toBeTruthy()
    act(() => { vi.advanceTimersByTime(3 * 60000) })
    expect(screen.queryByTestId('festive-trim')).toBeNull()
  })

  it('renders nothing once Christmas is over', () => {
    vi.setSystemTime(CHRISTMAS_ENDS_AT)
    const { container } = render(<FestiveTrim />)
    expect(container.innerHTML).toBe('')
  })

  it('can leave the greeting out', () => {
    vi.setSystemTime(new Date('2026-12-25T09:00:00+01:00'))
    render(<FestiveTrim greeting={false} />)
    expect(screen.getByTestId('festive-trim')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })
})
