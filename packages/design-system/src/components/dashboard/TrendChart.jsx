import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { theme } from '../../theme'

// TrendChart — a value per day for a period, with the period before it drawn
// as a dashed line for comparison. Hand-rolled SVG like Sparkline: one line
// chart does not justify a charting dependency (DASHBOARD_FOUNDATION.md).
//
// Reading it without the picture:
// - the plot is one focusable group; ← → Home End move between days, and the
//   day read out (date, this period, the period before) is announced;
// - a visually hidden table holds every value, so a screen reader can read the
//   whole series as data;
// - the two periods differ by line style (solid / dashed) as well as colour,
//   and the legend names both, so colour is never the only difference.
//
// `current` and `previous` are [{ date: 'YYYY-MM-DD', value }]; `previous` is
// aligned by position (day 1 with day 1). Dates are calendar dates and are
// formatted in UTC so a date never moves a day in another time zone.

const SR_ONLY = theme.visuallyHidden

const CSS = `
.ds-trend:focus { outline: none; }
.ds-trend:focus-visible { outline: 2px solid ${theme.tealDeep}; outline-offset: 2px; border-radius: ${theme.radius.sm}px; }
`
if (typeof document !== 'undefined' && !document.getElementById('ds-trend-styles')) {
  const style = document.createElement('style')
  style.id = 'ds-trend-styles'
  style.textContent = CSS
  document.head.appendChild(style)
}

const HEIGHT = 220
const PAD = { top: 12, right: 12, bottom: 28, left: 56 }

function shortDate(date, locale) {
  const d = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return String(date || '')
  return d.toLocaleDateString(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

function longDate(date, locale) {
  const d = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return String(date || '')
  return d.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

// Round axis steps (1, 2, 2.5, 5 × 10ⁿ) so gridlines land on readable values.
export function niceTicks(max, count = 4) {
  if (!(max > 0)) return [0, 1]
  const raw = max / count
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag
  const top = Math.ceil(max / step) * step
  const ticks = []
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(Math.round(v * 100) / 100)
  return ticks
}

function compact(v, locale) {
  try {
    return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(v)
  } catch {
    return String(v)
  }
}

export function TrendChart({
  current = [],
  previous = [],
  label = 'Trend',
  currentLabel = 'This period',
  previousLabel = 'Previous period',
  format = (v) => String(v),
  formatAxis,
  locale = 'en-NG',
  height = HEIGHT,
  className,
  style,
}) {
  const id = useId()
  const wrapRef = useRef(null)
  const [width, setWidth] = useState(640)
  const [active, setActive] = useState(null)

  // The SVG is drawn at the container's real width so text and lines keep
  // their size at every breakpoint (a stretched viewBox would squash them).
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return undefined
    const measure = () => { if (el.clientWidth > 0) setWidth(el.clientWidth) }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const n = current.length
  const hasPrevious = previous.length > 0
  const axisFmt = formatAxis || ((v) => compact(v, locale))

  const geo = useMemo(() => {
    const values = [...current, ...previous].map((p) => Number(p.value) || 0)
    const ticks = niceTicks(Math.max(0, ...values))
    const top = ticks[ticks.length - 1] || 1
    const plotW = Math.max(40, width - PAD.left - PAD.right)
    const plotH = Math.max(40, height - PAD.top - PAD.bottom)
    const x = (i) => PAD.left + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW)
    const y = (v) => PAD.top + plotH - (Math.max(0, Number(v) || 0) / top) * plotH
    const line = (pts) => pts.slice(0, n).map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ')
    const area = n > 0 ? `${line(current)} L${x(n - 1).toFixed(1)},${(PAD.top + plotH).toFixed(1)} L${x(0).toFixed(1)},${(PAD.top + plotH).toFixed(1)} Z` : ''
    // At most ~6 date labels, always the first and the last.
    const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 90))))
    const xLabels = current.map((p, i) => ({ i, date: p.date })).filter(({ i }) => i % every === 0 || i === n - 1)
      .filter(({ i }, k, arr) => !(i !== n - 1 && arr[arr.length - 1].i - i < every * 0.6))
    return { ticks, top, plotW, plotH, x, y, line, area, xLabels }
  }, [current, previous, width, height, n])

  if (!n) return null

  const totalNow = current.reduce((s, p) => s + (Number(p.value) || 0), 0)
  const totalBefore = previous.reduce((s, p) => s + (Number(p.value) || 0), 0)
  const peak = current.reduce((best, p) => ((Number(p.value) || 0) > (Number(best?.value) || 0) ? p : best), current[0])
  const summary = `${currentLabel}: ${format(totalNow)} in total` +
    (hasPrevious ? `; ${previousLabel}: ${format(totalBefore)}` : '') +
    (Number(peak?.value) > 0 ? `. Highest day ${longDate(peak.date, locale)}, ${format(peak.value)}.` : '.')

  const point = active != null ? current[active] : null
  const before = active != null ? previous[active] : null
  const activeText = point
    ? `${longDate(point.date, locale)}: ${format(point.value)}` + (before ? `. ${previousLabel}, ${longDate(before.date, locale)}: ${format(before.value)}` : '')
    : ''

  const move = (i) => setActive(Math.max(0, Math.min(n - 1, i)))
  function onKeyDown(e) {
    const keys = { ArrowRight: 1, ArrowLeft: -1 }
    if (e.key in keys) { e.preventDefault(); move((active ?? (keys[e.key] > 0 ? -1 : n)) + keys[e.key]) }
    else if (e.key === 'Home') { e.preventDefault(); move(0) }
    else if (e.key === 'End') { e.preventDefault(); move(n - 1) }
    else if (e.key === 'Escape') setActive(null)
  }
  function onPointerMove(e) {
    const rect = wrapRef.current?.getBoundingClientRect()
    if (!rect || !rect.width) return
    const px = e.clientX - rect.left
    const i = n <= 1 ? 0 : Math.round(((px - PAD.left) / geo.plotW) * (n - 1))
    move(i)
  }

  const ax = theme.chart
  const tipLeft = point ? geo.x(active) : 0
  const tipOnLeft = tipLeft > width * 0.6

  return (
    <figure className={className} style={{ margin: 0, position: 'relative', ...style }}>
      {/* Legend: line style and name, never colour alone. */}
      <div aria-hidden="true" style={{ display: 'flex', flexWrap: 'wrap', gap: `${theme.space[4]}px ${theme.space[8]}px`, marginBottom: theme.space[4], fontSize: theme.type.caption.size, fontWeight: 600, color: theme.textMid }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <svg width="20" height="8"><line x1="0" y1="4" x2="20" y2="4" stroke={ax.current} strokeWidth="2.5" /></svg>{currentLabel}
        </span>
        {hasPrevious && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <svg width="20" height="8"><line x1="0" y1="4" x2="20" y2="4" stroke={ax.previous} strokeWidth="2" strokeDasharray="4 3" /></svg>{previousLabel}
          </span>
        )}
      </div>

      <div
        ref={wrapRef}
        className="ds-trend"
        tabIndex={0}
        role="group"
        aria-roledescription="chart"
        aria-label={`${label}. ${summary} Use the left and right arrow keys to read each day.`}
        onKeyDown={onKeyDown}
        onPointerMove={onPointerMove}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        style={{ position: 'relative', width: '100%', touchAction: 'pan-y' }}
      >
        <svg width={width} height={height} aria-hidden="true" focusable="false" style={{ display: 'block', overflow: 'visible' }}>
          {geo.ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={PAD.left + geo.plotW} y1={geo.y(t)} y2={geo.y(t)} stroke={ax.grid} strokeWidth="1" />
              <text x={PAD.left - 8} y={geo.y(t)} dy="0.32em" textAnchor="end" fontSize={theme.type.caption.size} fill={ax.axis}>{axisFmt(t)}</text>
            </g>
          ))}
          {geo.xLabels.map(({ i, date }) => (
            <text key={date} x={geo.x(i)} y={height - 8} textAnchor={i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle'} fontSize={theme.type.caption.size} fill={ax.axis}>
              {shortDate(date, locale)}
            </text>
          ))}
          <path d={geo.area} fill={theme.tealMist} opacity="0.7" />
          {hasPrevious && (
            <path d={geo.line(previous)} fill="none" stroke={ax.previous} strokeWidth="2" strokeDasharray="5 4" strokeLinejoin="round" strokeLinecap="round" />
          )}
          <path d={geo.line(current)} fill="none" stroke={ax.current} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
          {n === 1 && <circle cx={geo.x(0)} cy={geo.y(current[0].value)} r="4" fill={ax.current} />}
          {point && (
            <g>
              <line x1={geo.x(active)} x2={geo.x(active)} y1={PAD.top} y2={PAD.top + geo.plotH} stroke={ax.axis} strokeWidth="1" strokeDasharray="2 3" />
              {before && <circle cx={geo.x(active)} cy={geo.y(before.value)} r="4" fill="#fff" stroke={ax.previous} strokeWidth="2" />}
              <circle cx={geo.x(active)} cy={geo.y(point.value)} r="4.5" fill={ax.current} stroke="#fff" strokeWidth="2" />
            </g>
          )}
        </svg>

        {point && (
          <div aria-hidden="true" style={{
            position: 'absolute', top: 0, pointerEvents: 'none',
            ...(tipOnLeft ? { right: width - tipLeft + 12 } : { left: tipLeft + 12 }),
            background: theme.navy, color: '#fff', borderRadius: theme.radius.md, padding: `${theme.space[4]}px ${theme.space[6]}px`,
            boxShadow: theme.elevation[2], fontSize: theme.type.caption.size, lineHeight: 1.45, whiteSpace: 'nowrap', zIndex: 1,
          }}>
            <div style={{ fontWeight: 700 }}>{longDate(point.date, locale)}</div>
            <div><span style={{ fontWeight: 800 }}>{format(point.value)}</span></div>
            {before && <div style={{ opacity: 0.8 }}>{shortDate(before.date, locale)}: {format(before.value)}</div>}
          </div>
        )}
      </div>

      <div aria-live="polite" style={SR_ONLY}>{activeText}</div>

      {/* The wrapper hides the table: a table ignores width: 1px and would widen the page on a phone. */}
      <div style={SR_ONLY}>
      <table id={`${id}-table`}>
        <caption>{`${label}, by day`}</caption>
        <thead>
          <tr><th scope="col">Day</th><th scope="col">{currentLabel}</th>{hasPrevious && <th scope="col">{previousLabel}</th>}</tr>
        </thead>
        <tbody>
          {current.map((p, i) => (
            <tr key={p.date}>
              <th scope="row">{longDate(p.date, locale)}</th>
              <td>{format(p.value)}</td>
              {hasPrevious && <td>{previous[i] ? `${format(previous[i].value)} (${shortDate(previous[i].date, locale)})` : ''}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </figure>
  )
}

export default TrendChart
