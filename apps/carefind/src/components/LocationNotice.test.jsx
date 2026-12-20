// LocationNotice: the message for each location status, the Try again button, and the live region (Part C, C-d).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import LocationNotice, { locationMessage } from './LocationNotice.jsx'

describe('LocationNotice', () => {
  it('is a polite live region even when there is nothing to say', () => {
    const { container } = render(<LocationNotice location={{ status: 'ready', accuracy: 15 }} />)
    const region = screen.getByRole('status')
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(container.textContent).toBe('')
  })

  it.each([
    ['locating', /Finding your location/, false],
    ['denied', /Location is off for CareFind, so distances are hidden/, true],
    ['unavailable', /could not be found. Check that location \(GPS\) is on/, true],
    ['unsupported', /cannot share your location, so distances are hidden/, false],
  ])('%s', (status, text, hasRetry) => {
    const retry = vi.fn()
    render(<LocationNotice location={{ status, retry }} />)
    expect(screen.getByRole('status')).toHaveTextContent(text)
    const button = screen.queryByRole('button', { name: 'Try again' })
    expect(!!button).toBe(hasRetry)
    if (button) {
      fireEvent.click(button)
      expect(retry).toHaveBeenCalledTimes(1)
    }
  })

  it('before anything is asked, offers "Use my location" and asks nothing by itself', () => {
    const request = vi.fn()
    render(<LocationNotice location={{ status: 'idle', request }} />)
    expect(screen.getByRole('status')).toHaveTextContent(/used for this search only and is not saved/)
    expect(request).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }))
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('says when the position is approximate (worse than 1 km)', () => {
    render(<LocationNotice location={{ status: 'ready', accuracy: 3400 }} />)
    expect(screen.getByRole('status')).toHaveTextContent('Your location is approximate (within about 3 km), so distances are estimates.')
  })

  it('says nothing for a good fix or no location object', () => {
    expect(locationMessage({ status: 'ready', accuracy: 1000 })).toBeNull()
    expect(locationMessage({ status: 'ready', accuracy: null })).toBeNull()
    expect(locationMessage()).toBeNull()
  })
})
