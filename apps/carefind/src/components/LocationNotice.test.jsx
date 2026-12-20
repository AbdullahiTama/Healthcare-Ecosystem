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
    ['unsupported', /cannot share your location. Choose a place to see distances/, false],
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

  it('says when the position is approximate (worse than 1 km)', () => {
    render(<LocationNotice location={{ status: 'ready', accuracy: 3400 }} />)
    expect(screen.getByRole('status')).toHaveTextContent('Your location is approximate (within about 3 km), so distances are estimates.')
  })

  it('says nothing for a good fix or no location object', () => {
    expect(locationMessage({ status: 'ready', accuracy: 1000 })).toBeNull()
    expect(locationMessage({ status: 'ready', accuracy: null })).toBeNull()
    expect(locationMessage()).toBeNull()
  })

  it('idle: asks nothing by itself and offers "Use my location" and "Choose a place"', () => {
    const request = vi.fn()
    render(<LocationNotice location={{ status: 'idle', request, setManual: vi.fn() }} />)
    expect(screen.getByRole('status')).toHaveTextContent('Share your location or choose a place to see the nearest first and how far each is. It is used for this search only and is not saved.')
    expect(request).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }))
    expect(request).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Choose a place' })).toBeInTheDocument()
  })

  it('choosing a place opens the picker and sets the manual location', () => {
    const setManual = vi.fn(() => true)
    const Picker = ({ onChoose }) => <button type="button" onClick={() => onChoose({ lat: 6.5, lng: 3.37, label: 'Yaba' })}>pick Yaba</button>
    render(<LocationNotice location={{ status: 'denied', retry: vi.fn(), setManual }} picker={Picker} />)
    fireEvent.click(screen.getByRole('button', { name: 'Choose a place' }))
    fireEvent.click(screen.getByRole('button', { name: 'pick Yaba' }))
    expect(setManual).toHaveBeenCalledWith({ lat: 6.5, lng: 3.37, label: 'Yaba' })
    expect(screen.queryByRole('button', { name: 'pick Yaba' })).toBeNull()
  })

  it('manual: says where distances are measured from and offers a change', () => {
    render(<LocationNotice location={{ status: 'manual', label: 'Wuse, Abuja', request: vi.fn(), setManual: vi.fn() }} />)
    expect(screen.getByRole('status')).toHaveTextContent('Distances are measured from Wuse, Abuja.')
    expect(screen.getByRole('button', { name: 'Change place' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Use my location' })).toBeInTheDocument()
  })
})
