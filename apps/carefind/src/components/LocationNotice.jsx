// Says why distances are missing or approximate (Part C, item 12; docs/architecture/CareFind-Location-and-Distance.md, C-d).
// Shown where distances are: search, the medicine page and the business profile. Takes the useGeolocation() result.
// A polite live region, so screen readers hear the change without losing their place; the button is a real button.
// Location is opt-in: before anything is asked ('idle') it offers "Use my location" and says what it is used for.

export const APPROXIMATE_M = 1000

export function locationMessage({ status, accuracy } = {}) {
  switch (status) {
    case 'idle':
      return {
        text: 'Share your location to see the nearest first and how far each is. It is used for this search only and is not saved.',
        action: 'request',
      }
    case 'locating':
      return { text: 'Finding your location…', retry: false }
    case 'denied':
      return {
        text: 'Location is off for CareFind, so distances are hidden. Allow location for this site in your browser or phone settings, then try again.',
        retry: true,
      }
    case 'unavailable':
      return { text: 'Your location could not be found. Check that location (GPS) is on, then try again.', retry: true }
    case 'unsupported':
      return { text: 'This browser cannot share your location, so distances are hidden.', retry: false }
    case 'ready':
      if (Number.isFinite(accuracy) && accuracy > APPROXIMATE_M) {
        const km = Math.max(1, Math.round(accuracy / 1000))
        return { text: `Your location is approximate (within about ${km.toLocaleString('en-NG')} km), so distances are estimates.`, retry: false }
      }
      return null
    default:
      return null
  }
}

export default function LocationNotice({ location, style }) {
  const message = location ? locationMessage(location) : null
  return (
    <div role="status" aria-live="polite" style={message ? { ...box, ...style } : undefined}>
      {message && (
        <>
          <span style={{ flex: '1 1 220px', minWidth: 0 }}>{message.text}</span>
          {message.action === 'request' && typeof location.request === 'function' && (
            <button type="button" onClick={() => location.request()} style={button}>Use my location</button>
          )}
          {message.retry && typeof location.retry === 'function' && (
            <button type="button" onClick={() => location.retry()} style={button}>Try again</button>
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
