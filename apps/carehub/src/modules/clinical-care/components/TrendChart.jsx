import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { theme } from '../../../styles/theme'
import { GLUCOSE_CONTEXT_LABEL, flagFor, formatReading, inUnit, referenceLines } from '../services/vitals'

// A line chart of one measure over time: one axis; blood pressure as two lines (systolic and diastolic); dashed
// reference lines at the flag thresholds and dotted lines at the patient's targets, each named with its value; points on every reading; a crosshair and tooltip
// that follow the pointer, and the arrow keys when the chart has focus (Home and End jump to the ends), with the
// reading announced. The readings table beside it is the table view.
//
// Colours: a validated categorical pair on the card surface (#FBFAF6): blue #257de0 first, orange #f47230 second.
// Orange is below 3:1 against the surface, so the two lines are named in a legend and in the tooltip, and the table
// view carries every value.
const SERIES_COLOURS = ['#257de0', '#f47230']
const TEXT = theme.gray600
const GRID = theme.gray200
const HEIGHT = 240
const M = { top: 16, right: 92, bottom: 30, left: 44 }

const dayLabel = (t, spanDays) => new Date(t).toLocaleDateString([], spanDays > 300 ? { month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' })
const fullTime = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

// Round ticks covering lo..hi (about four).
function niceTicks(lo, hi, count = 4) {
  if (lo === hi) { lo -= 1; hi += 1 }
  const raw = (hi - lo) / count
  const pow = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) || raw
  const start = Math.floor(lo / step) * step
  const ticks = []
  for (let v = start; v <= hi + step * 0.001; v += step) ticks.push(Math.round(v * 1000) / 1000)
  if (ticks[ticks.length - 1] < hi) ticks.push(Math.round((ticks[ticks.length - 1] + step) * 1000) / 1000)
  return ticks
}

function useWidth(ref, fallback = 640) {
  const [width, setWidth] = useState(fallback)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const measure = () => { if (el.clientWidth) setWidth(el.clientWidth) }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return width
}

// targets: the patient's own targets for this measure (a chronic condition's plan), [{ value, label }], drawn as dotted
// lines; one at the same value as a reference line takes its place.
export default function TrendChart({ measure, label, series, unit = '', ageYears = null, sex = '', targets = [] }) {
  const wrapRef = useRef(null)
  const width = Math.max(280, useWidth(wrapRef))
  const [active, setActive] = useState(null)
  const descId = useId()
  useEffect(() => { setActive(null) }, [measure, series.length])

  const bp = measure === 'blood_pressure'
  const value = (r) => (unit ? inUnit(r, unit) : Number(r.value))
  const lines = bp
    ? [{ name: 'Systolic', get: (r) => Number(r.value) }, { name: 'Diastolic', get: (r) => Number(r.value2) }]
    : [{ name: label, get: value }]
  const refs = referenceLines(measure, { unit, ageYears, sex, contexts: [...new Set(series.map((r) => r.context).filter(Boolean))] })
    .filter((r) => !targets.some((g) => g.value === r.value))
    .concat(targets.map((g) => ({ ...g, target: true })))

  const times = series.map((r) => new Date(r.measured_at).getTime())
  const t0 = Math.min(...times)
  const t1 = Math.max(...times)
  const values = series.flatMap((r) => lines.map((l) => l.get(r))).concat(refs.map((x) => x.value))
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.1 || 1
  const ticks = niceTicks(lo - pad, hi + pad)
  const yMin = ticks[0]
  const yMax = ticks[ticks.length - 1]

  const plotW = width - M.left - M.right
  const plotH = HEIGHT - M.top - M.bottom
  const x = (t) => (t1 === t0 ? M.left + plotW / 2 : M.left + ((t - t0) / (t1 - t0)) * plotW)
  const y = (v) => M.top + plotH - ((v - yMin) / (yMax - yMin)) * plotH
  const spanDays = (t1 - t0) / 86400000
  const xTicks = t1 === t0 ? [t0] : [t0, t0 + (t1 - t0) / 2, t1]

  const describe = (r) => {
    const f = flagFor(r, { ageYears, sex })
    const shown = unit && unit !== r.unit ? { ...r, value: inUnit(r, unit), unit } : r
    return `${fullTime(r.measured_at)}: ${formatReading(shown)}${f ? ', ' + f.label : ''}`
  }

  function nearest(clientX) {
    const box = wrapRef.current.getBoundingClientRect()
    const px = clientX - box.left
    let best = 0
    series.forEach((r, i) => { if (Math.abs(x(times[i]) - px) < Math.abs(x(times[best]) - px)) best = i })
    return best
  }
  function onKeyDown(e) {
    const last = series.length - 1
    const cur = active ?? last
    const next = e.key === 'ArrowRight' ? Math.min(last, cur + 1) : e.key === 'ArrowLeft' ? Math.max(0, cur - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : null
    if (next === null) return
    e.preventDefault()
    setActive(next)
  }

  const a = active !== null ? series[active] : null
  const ax = a ? x(times[active]) : 0
  const tipLeft = a ? Math.min(Math.max(ax - 90, 0), width - 180) : 0
  // Above the plot unless the reading is near the top, where the tooltip would cover it.
  const tipTop = a && Math.min(...lines.map((l) => y(l.get(a)))) < M.top + 84 ? HEIGHT - M.bottom - 84 : 0

  return (
    <div>
      {bp && (
        <div style={{ display: 'flex', gap: 14, fontSize: 12, color: TEXT, marginBottom: 6 }}>
          {lines.map((l, li) => (
            <span key={l.name} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span aria-hidden='true' style={{ width: 16, height: 2, background: SERIES_COLOURS[li], display: 'inline-block' }} />{l.name}
            </span>
          ))}
        </div>
      )}
      <div ref={wrapRef} tabIndex={0} role='group' onKeyDown={onKeyDown} onFocus={() => setActive((v) => v ?? series.length - 1)} onBlur={() => setActive(null)}
        onPointerMove={(e) => setActive(nearest(e.clientX))} onPointerLeave={() => setActive(null)}
        aria-label={`${label} over time, ${series.length} reading${series.length === 1 ? '' : 's'}${unit ? ' in ' + unit : ''}.`} aria-describedby={descId}
        style={{ position: 'relative', width: '100%', outlineOffset: 2, touchAction: 'pan-y' }}>
        <svg width={width} height={HEIGHT} role='presentation' style={{ display: 'block', overflow: 'visible' }}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={M.left} x2={M.left + plotW} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth={1} />
              <text x={M.left - 8} y={y(t)} dy='0.32em' textAnchor='end' fontSize={11} fill={TEXT}>{t}</text>
            </g>
          ))}
          {xTicks.map((t, i) => (
            <text key={i} x={x(t)} y={HEIGHT - 8} textAnchor={xTicks.length === 1 ? 'middle' : i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'} fontSize={11} fill={TEXT}>{dayLabel(t, spanDays)}</text>
          ))}
          {refs.map((r) => (
            <g key={r.label}>
              <line x1={M.left} x2={M.left + plotW} y1={y(r.value)} y2={y(r.value)} stroke={TEXT} strokeWidth={1.5} strokeDasharray={r.target ? '2 3' : '5 4'} style={r.target ? { stroke: theme.tealDeep } : undefined} />
              <text x={M.left + plotW + 6} y={y(r.value)} dy='0.32em' fontSize={10.5} fill={TEXT} style={r.target ? { fill: theme.tealDeep, fontWeight: 700 } : undefined}>{r.label}</text>
            </g>
          ))}
          {lines.map((l, li) => {
            const pts = series.map((r, i) => [x(times[i]), y(l.get(r))])
            const colour = SERIES_COLOURS[li]
            return (
              <g key={l.name}>
                {pts.length > 1 && <path d={pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px},${py}`).join(' ')} fill='none' stroke={colour} strokeWidth={2} strokeLinejoin='round' strokeLinecap='round' />}
                {pts.map(([px, py], i) => <circle key={i} cx={px} cy={py} r={active === i ? 5 : 3.5} fill={colour} stroke={theme.cardBg} strokeWidth={1.5} />)}
              </g>
            )
          })}
          {a && <line x1={ax} x2={ax} y1={M.top} y2={M.top + plotH} stroke={TEXT} strokeWidth={1} />}
        </svg>
        {a && (
          <div aria-hidden='true' style={{
            position: 'absolute', top: tipTop, left: tipLeft, width: 180, padding: '8px 10px', borderRadius: theme.radius.md, pointerEvents: 'none',
            background: 'white', border: `1px solid ${GRID}`, boxShadow: theme.elevation?.[2], fontSize: 12, color: theme.navy,
          }}>
            <div style={{ color: TEXT, marginBottom: 4 }}>{fullTime(a.measured_at)}</div>
            {lines.map((l, li) => (
              <div key={l.name} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ width: 10, height: 2, background: SERIES_COLOURS[li], display: 'inline-block' }} />
                <span>{bp ? l.name + ' ' : ''}<strong>{l.get(a)}</strong>{bp ? '' : ' ' + (unit || a.unit || '')}</span>
              </div>
            ))}
            {a.context && <div style={{ color: TEXT }}>{GLUCOSE_CONTEXT_LABEL[a.context] || a.context}</div>}
            {flagFor(a, { ageYears, sex }) && <div style={{ marginTop: 4, color: TEXT }}>{flagFor(a, { ageYears, sex }).label}</div>}
          </div>
        )}
      </div>
      <div id={descId} aria-live='polite' style={{ fontSize: 12, color: TEXT, minHeight: 18, marginTop: 4 }}>
        {a ? describe(a) : 'Point at the chart, or focus it and use the arrow keys, to read each value.'}
      </div>
    </div>
  )
}
