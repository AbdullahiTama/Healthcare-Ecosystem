import { useEffect, useState } from 'react'
import { theme } from '../../theme.js'

// Christmas 2026: a string of lights along the top of every page, and a short greeting when the app opens.
// It ends by itself at the end of Boxing Day, Nigerian time, also in tabs left open. No deploy is needed to remove it.
export const CHRISTMAS_ENDS_AT = Date.parse('2026-12-27T00:00:00+01:00')
export const GREETING_MS = 6000

const BULBS = ['#dc2626', '#f5b301', '#16a34a', '#f5b301']

function lights(offset) {
  const bulbs = BULBS.map((color, i) => (i % 2 === offset
    ? `<g transform="translate(${15 + i * 30} ${i % 2 ? 7 : 9})"><circle cy="6" r="7" fill="${color}" opacity=".22"/><rect x="-2" y="-2" width="4" height="4" rx="1" fill="#0B4A3E"/><ellipse cy="6" rx="3.6" ry="5" fill="${color}"/></g>`
    : '')).join('')
  const wire = offset === 0 ? '<path d="M0 3Q15 13 30 7T60 7T90 7T120 3" fill="none" stroke="#0B4A3E" stroke-width="1.5"/>' : ''
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="24">${wire}${bulbs}</svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

const CSS = `
.festive-trim { position: fixed; top: 0; left: 0; right: 0; height: 24px; z-index: 110; pointer-events: none; }
.festive-trim > div { position: absolute; inset: 0; background-repeat: repeat-x; }
.festive-trim > div + div { animation: festive-twinkle 3.2s ease-in-out infinite; }
@keyframes festive-twinkle { 50% { opacity: .45; } }
@media (prefers-reduced-motion: reduce) { .festive-trim > div + div { animation: none; } }
@media print { .festive-trim, .festive-greeting { display: none !important; } }
`

// Never takes clicks, sits above the page headers (100) and under dialogs (z-index 200 and up), and is left out of printed receipts and reports.
export default function FestiveTrim({ greeting = true, endsAt = CHRISTMAS_ENDS_AT }) {
  const [active, setActive] = useState(() => Date.now() < endsAt)
  const [greet, setGreet] = useState(greeting)

  useEffect(() => {
    if (!active) return undefined
    const check = () => { if (Date.now() >= endsAt) setActive(false) }
    // Checked each minute rather than with one long timer, which a sleeping phone or laptop would delay.
    const poll = setInterval(check, 60000)
    document.addEventListener('visibilitychange', check)
    return () => {
      clearInterval(poll)
      document.removeEventListener('visibilitychange', check)
    }
  }, [active, endsAt])

  useEffect(() => {
    const timer = setTimeout(() => setGreet(false), GREETING_MS)
    return () => clearTimeout(timer)
  }, [])

  if (!active) return null
  return (
    <>
      <style>{CSS}</style>
      <div className="festive-trim" data-testid="festive-trim" aria-hidden="true">
        <div style={{ backgroundImage: lights(0) }} />
        <div style={{ backgroundImage: lights(1) }} />
      </div>
      {greet && greeting && (
        <div className="festive-greeting" role="status" style={{
          position: 'fixed', bottom: 88, left: '50%', transform: 'translateX(-50%)', zIndex: 110, pointerEvents: 'none',
          padding: '9px 18px', borderRadius: 999, background: theme.tealDeep, color: '#fff', whiteSpace: 'nowrap',
          fontFamily: theme.fontFamily, fontSize: 14, fontWeight: 700, boxShadow: '0 6px 20px rgba(0,0,0,0.18)',
        }}>
          <span aria-hidden="true">🎄 </span>Merry Christmas
        </div>
      )}
    </>
  )
}
