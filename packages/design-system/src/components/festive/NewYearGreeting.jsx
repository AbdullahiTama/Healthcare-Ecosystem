import { useEffect, useState } from 'react'
import { theme } from '../../theme.js'
import { newYearToGreet, isGreetingDismissed, dismissGreeting, hasOpeningPlayed, markOpeningPlayed } from './newYear.js'

// Festive palette: a night sky a shade below the brand's deep teal, and three
// spark colours. Seasonal only, so kept here and not in the theme.
const NIGHT = '#07332B'
const GOLD = '#FCD34D'
const CORAL = '#FF8F70'
const MINT = '#8FE3C8'

const GLOW_IDS = { [GOLD]: 'ds-ny-glow-gold', [CORAL]: 'ds-ny-glow-coral', [MINT]: 'ds-ny-glow-mint' }

// One heartbeat line; each of its three beats launches a firework.
const PULSE = 'M0 122H62l6-7 6 7h12l9-26 9 34 5-8H158l6-7 6 7h10l10-38 10 46 5-8H252l6-7 6 7h12l9-24 9 32 5-8H360'
// `at` is the beat's moment in the opening, in seconds; `from` its peak.
const FIREWORKS = [
  { x: 95, y: 52, r: 27, rays: 16, colour: CORAL, from: 94, at: 0.35 },
  { x: 190, y: 42, r: 40, rays: 26, colour: GOLD, from: 82, at: 0.7 },
  { x: 285, y: 58, r: 25, rays: 16, colour: MINT, from: 96, at: 1.05 },
]

// Gaps in the sky the reader fills by hand. The oldest goes out as a new one
// is lit past MAX_LIT, so the sky never becomes a smear.
const MAX_LIT = 4
const SPOTS = [
  { x: 240, y: 24, r: 17, rays: 14, colour: CORAL },
  { x: 44, y: 62, r: 20, rays: 14, colour: GOLD },
  { x: 335, y: 76, r: 18, rays: 14, colour: GOLD },
  { x: 137, y: 22, r: 16, rays: 14, colour: MINT },
  { x: 242, y: 78, r: 16, rays: 14, colour: MINT },
  { x: 46, y: 22, r: 15, rays: 14, colour: CORAL },
]

// Wide cards set the sky beside the words; narrow ones set it above them. This
// follows the card's own width (a container query), not the window's, because
// the card sits in columns of very different widths. Everything is fully
// visible without animation, so reduced motion simply gets the finished sky.
const CSS = `
.ds-ny { container-type: inline-size; position: relative; overflow: hidden; }
.ds-ny-row { display: flex; flex-direction: column-reverse; }
.ds-ny-words { padding: 4px 16px 16px; }
.ds-ny-title { font-size: 24px; }
.ds-ny-sky { display: block; width: 100%; max-height: 150px; overflow: visible; margin-top: 4px; }
.ds-ny-light { min-height: 44px; transition: background ${theme.motion.fast}; }
.ds-ny-light:hover { background: rgba(255,255,255,0.16) !important; }
.ds-ny button:focus-visible { outline: 2px solid #fff; outline-offset: -3px; }
@container (min-width: 560px) {
  .ds-ny-row { flex-direction: row; align-items: center; justify-content: space-between; }
  .ds-ny-words { flex: 1 1 0; min-width: 0; padding: 20px 0 20px 24px; }
  .ds-ny-sky { flex: 0 0 auto; width: 52%; max-width: 400px; max-height: none; margin-top: 0; }
}
@container (min-width: 760px) { .ds-ny-title { font-size: 28px; } }
@media (prefers-reduced-motion: no-preference) {
  .ds-ny-play .ds-ny-pulse { stroke-dasharray: 1 2; animation: ds-ny-draw 1.4s linear both; }
  .ds-ny-play .ds-ny-trail, .ds-ny-play .ds-ny-ray { stroke-dasharray: 1 2; animation: ds-ny-draw 0.7s ${theme.motion.easeOut} both; }
  .ds-ny-play .ds-ny-trail { animation-duration: 0.25s; }
  .ds-ny-play .ds-ny-spark, .ds-ny-play .ds-ny-glow { animation: ds-ny-appear 0.4s ease-out both; }
}
@keyframes ds-ny-draw { from { stroke-dashoffset: 1.05; } to { stroke-dashoffset: 0; } }
@keyframes ds-ny-appear { from { opacity: 0; } }
`

const LABELS = {
  title: (year) => `Happy New Year ${year}!`,
  region: 'New Year greeting',
  light: 'Light a firework',
  dismiss: 'Dismiss New Year greeting',
}

function Firework({ x, y, r, rays, colour, from, at = 0 }) {
  const bloom = { animationDelay: `${at + (from ? 0.2 : 0)}s` }
  const sparks = { animationDelay: `${at + (from ? 0.4 : 0.2)}s` }
  return (
    <g stroke={colour} strokeLinecap="round">
      <circle className="ds-ny-glow" style={bloom} cx={x} cy={y} r={r * 1.7} fill={`url(#${GLOW_IDS[colour]})`} stroke="none" />
      {from && <path className="ds-ny-trail" style={{ animationDelay: `${at}s` }} pathLength="1" d={`M${x} ${from}V${y + 5}`} strokeWidth="1" strokeOpacity="0.45" />}
      {Array.from({ length: rays }, (_, i) => {
        const angle = (i / rays) * 2 * Math.PI - Math.PI / 2
        // Alternate long and short rays; only the long ones end in a spark.
        // Each bends down towards its tip, as falling embers do.
        const long = i % 2 === 0
        const reach = long ? r * 0.9 : r * 0.62
        const point = (d, fall = 0) => [(x + Math.cos(angle) * d).toFixed(1), (y + Math.sin(angle) * d + fall).toFixed(1)]
        const tip = point(reach, r * (long ? 0.13 : 0.06))
        return (
          <g key={i}>
            <path className="ds-ny-ray" style={bloom} pathLength="1" d={`M${point(r * 0.2)}Q${point(reach * 0.65)} ${tip}`} strokeWidth={long ? 1.3 : 0.8} strokeOpacity={long ? 1 : 0.65} />
            {long && <circle className="ds-ny-spark" style={sparks} cx={tip[0]} cy={tip[1]} r="1.3" fill="#fff" stroke="none" />}
          </g>
        )
      })}
    </g>
  )
}

/**
 * New Year greeting for an app's home screen. Renders nothing outside
 * 1–7 January or once closed for the year, so it needs no clean-up release.
 * Home screens only — never POS, clinical or payment screens
 * (docs/architecture/CareHub-Interface-Design-System-and-Dashboards.md).
 * `labels` carries the words for an app that translates its interface.
 */
export default function NewYearGreeting({ message, labels = LABELS, style }) {
  const [year] = useState(() => newYearToGreet())
  const [closed, setClosed] = useState(() => isGreetingDismissed(year))
  // The opening plays once per visit, not on every return to the home screen.
  const [playOpening] = useState(() => !hasOpeningPlayed())
  const [lit, setLit] = useState(0)
  const visible = Boolean(year) && !closed

  useEffect(() => { if (visible) markOpeningPlayed() }, [visible])

  if (!visible) return null

  function close() {
    dismissGreeting(year)
    setClosed(true)
  }

  const litNow = Array.from({ length: Math.min(lit, MAX_LIT) }, (_, i) => lit - 1 - i)

  return (
    <section
      aria-label={labels.region} className="ds-ny"
      style={{ borderRadius: theme.radius.lg, background: NIGHT, color: '#fff', ...style }}
    >
      <style>{CSS}</style>
      <div className="ds-ny-row">
        <div className="ds-ny-words">
          <p className="ds-ny-title" style={{ margin: 0, fontWeight: 900, lineHeight: 1.15, letterSpacing: '-0.03em', textWrap: 'balance' }}>
            {labels.title(year)}
          </p>
          <p style={{ margin: `${theme.space[3]}px 0 ${theme.space[7]}px`, fontSize: theme.type.bodyLg.size, fontWeight: theme.type.bodyLg.weight, lineHeight: theme.type.bodyLg.lineHeight, color: theme.tealMist }}>
            {message}
          </p>
          <button
            type="button" className="ds-ny-light" onClick={() => setLit((n) => n + 1)}
            style={{
              padding: '0 16px', borderRadius: theme.radius.md, border: '1px solid rgba(255,255,255,0.45)',
              background: 'rgba(255,255,255,0.08)', color: '#fff', fontFamily: 'inherit', fontSize: theme.type.body.size, fontWeight: 700, cursor: 'pointer',
            }}
          >
            {labels.light}
          </button>
        </div>

        <svg aria-hidden="true" className="ds-ny-sky" viewBox="0 0 360 136" fill="none">
          <defs>
            <linearGradient id="ds-ny-fade" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="360" y2="0">
              <stop offset="0" stopColor="#fff" stopOpacity="0" />
              <stop offset="0.16" stopColor="#fff" />
              <stop offset="0.86" stopColor="#fff" />
              <stop offset="1" stopColor="#fff" stopOpacity="0" />
            </linearGradient>
            {Object.entries(GLOW_IDS).map(([colour, id]) => (
              <radialGradient key={id} id={id}>
                <stop offset="0" stopColor={colour} stopOpacity="0.34" />
                <stop offset="0.5" stopColor={colour} stopOpacity="0.1" />
                <stop offset="1" stopColor={colour} stopOpacity="0" />
              </radialGradient>
            ))}
          </defs>
          <g className={playOpening ? 'ds-ny-play' : undefined}>
            <path className="ds-ny-pulse" pathLength="1" d={PULSE} stroke="url(#ds-ny-fade)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
            {FIREWORKS.map((f) => <Firework key={f.x} {...f} />)}
          </g>
          <g className="ds-ny-play">
            {litNow.map((n) => <Firework key={n} {...SPOTS[n % SPOTS.length]} />)}
          </g>
        </svg>
      </div>

      <button
        type="button" onClick={close} aria-label={labels.dismiss}
        style={{
          position: 'absolute', top: 0, right: 0, width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: 'none', border: 'none', color: '#fff', cursor: 'pointer',
        }}
      >
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
    </section>
  )
}
