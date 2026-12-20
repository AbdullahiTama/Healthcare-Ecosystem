import { useState } from 'react'
import LocationPicker from './maps/LocationPicker.jsx'

// Where distances are measured from, and why they may be missing (Part C, item 12; CareFind-Location-and-Distance.md
// C-d; CareFind-Geospatial-Services.md §3). Shown on search, the medicine page and the business profile. Takes the
// useGeolocation() result.
//
// CareFind never asks for the device position by itself: this notice offers "Use my location" (the patient's action)
// and "Choose a place" (manual selection, no GPS needed). A polite live region, so screen readers hear changes without
// losing their place; every action is a real button.

export const APPROXIMATE_M = 1000

// { text, retry, use, choose }: which actions fit the status. The component shows an action only when the location
// object provides it, so older callers that pass { status, retry } keep their earlier behaviour.
export function locationMessage({ status, accuracy, label } = {}) {
  switch (status) {
    case 'idle':
      return { text: 'Share your location or choose a place to see the nearest first and how far each is. It is used for this search only and is not saved.', retry: false, use: true, choose: true }
    case 'locating':
      return { text: 'Finding your location…', retry: false }
    case 'manual':
      return { text: `Distances are measured from ${label || 'the place you chose'}.`, retry: false, use: true, choose: true, chooseLabel: 'Change place' }
    case 'denied':
      return {
        text: 'Location is off for CareFind, so distances are hidden. Allow location for this site in your browser or phone settings, then try again, or choose a place instead.',
        retry: true,
        choose: true,
      }
    case 'unavailable':
      return { text: 'Your location could not be found. Check that location (GPS) is on, then try again, or choose a place instead.', retry: true, choose: true }
    case 'unsupported':
      return { text: 'This browser cannot share your location. Choose a place to see distances.', retry: false, choose: true }
    case 'ready':
      if (Number.isFinite(accuracy) && accuracy > APPROXIMATE_M) {
        const km = Math.max(1, Math.round(accuracy / 1000))
        return { text: `Your location is approximate (within about ${km.toLocaleString('en-NG')} km), so distances are estimates.`, retry: false, choose: true }
      }
      return null
    default:
      return null
  }
}

export default function LocationNotice({ location, style, picker: Picker = LocationPicker }) {
  const [choosing, setChoosing] = useState(false)
  const message = location ? locationMessage(location) : null
  const canUse = typeof location?.request === 'function'
  const canChoose = typeof location?.setManual === 'function'
  const canRetry = typeof location?.retry === 'function'

  function choose(place) {
    if (location.setManual(place)) setChoosing(false)
  }

  return (
    <div role="status" aria-live="polite" style={message ? { ...box, ...style } : undefined}>
      {message && (
        <>
          <span style={{ flex: '1 1 220px', minWidth: 0 }}>{message.text}</span>
          {message.use && canUse && (
            <button type="button" onClick={() => { setChoosing(false); location.request() }} style={button}>Use my location</button>
          )}
          {message.retry && canRetry && (
            <button type="button" onClick={() => location.retry()} style={button}>Try again</button>
          )}
          {message.choose && canChoose && !choosing && (
            <button type="button" onClick={() => setChoosing(true)} style={button}>{message.chooseLabel || 'Choose a place'}</button>
          )}
          {message.choose && canChoose && choosing && (
            <Picker onChoose={choose} onCancel={() => setChoosing(false)} />
          )}
        </>
      )}
    </div>
  )
}

const box = {
  display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10,
  padding: '10px 12px', margin: '8px 0', borderRadius: 10,
  background: 'var(--amber-bg, #fffbeb)', border: '1px solid var(--hairline, #E7E4D9)',
  color: 'var(--fg, #182722)', fontSize: 13, lineHeight: 1.45,
}
const button = {
  minHeight: 44, padding: '6px 14px', borderRadius: 8, cursor: 'pointer',
  border: '1px solid var(--teal, #0E6F5A)', background: 'var(--panel, #fff)', color: 'var(--teal, #0E6F5A)',
  fontWeight: 700, fontSize: 13,
}
