import { useRef } from 'react'
import { theme } from '../../theme'

// Tabs — the one tab bar for module pages: an underline under the selected tab,
// teal for the selected tab and grey for the others, a hairline under the row.
// Before this existed, 35 module files hand-wrote a tablist and 19 of them drew
// this same underline; this is that majority, written once.
//
// Follows the WAI-ARIA tabs pattern with automatic activation: only the selected
// tab is in the tab order, the arrow keys move between tabs (wrapping), Home and
// End jump to the ends. Each tab has the id `${idPrefix}-${key}` and points at a
// panel with the id `${idPrefix}-panel-${key}`; render <TabPanel> with the same
// idPrefix so the two are tied together for screen readers.
//
// tabs: [{ key, label, count?, icon?, disabled? }] — `id` is accepted for `key`.
// A count above zero shows as a pill; `countLabel` is the hidden word read after
// it ("3 waiting"), so the number is never colour or position alone.

const SR_ONLY = theme.visuallyHidden

const TAB_STYLES = `
.ds-tab:focus { outline: none; }
.ds-tab:focus-visible { outline: 2px solid ${theme.tealDeep}; outline-offset: -2px; border-radius: ${theme.radius.sm}px; }
.ds-tab:not([aria-selected="true"]):not([disabled]):hover { color: ${theme.textDark}; }
`
if (typeof document !== 'undefined' && !document.getElementById('ds-tabs-styles')) {
  const style = document.createElement('style')
  style.id = 'ds-tabs-styles'
  style.textContent = TAB_STYLES
  document.head.appendChild(style)
}

const keyOf = (t) => t.key ?? t.id

export function Tabs({
  tabs,
  value,
  onChange,
  label,
  idPrefix = 'tab',
  countLabel = '',
  marginBottom = theme.layout.stackGap,
  style = {},
}) {
  const refs = useRef({})
  const enabled = tabs.filter((t) => !t.disabled)

  function onKeyDown(e) {
    const i = enabled.findIndex((t) => keyOf(t) === value)
    const last = enabled.length - 1
    const next = e.key === 'ArrowRight' ? (i >= last ? 0 : i + 1)
      : e.key === 'ArrowLeft' ? (i <= 0 ? last : i - 1)
        : e.key === 'Home' ? 0
          : e.key === 'End' ? last
            : -1
    if (next < 0 || !enabled[next]) return
    e.preventDefault()
    const k = keyOf(enabled[next])
    onChange(k)
    refs.current[k]?.focus()
  }

  return (
    <div
      role='tablist'
      aria-label={label}
      onKeyDown={onKeyDown}
      style={{
        display: 'flex',
        gap: theme.space[2],
        overflowX: 'auto',
        scrollbarWidth: 'thin',
        borderBottom: `1px solid ${theme.border}`,
        marginBottom,
        ...style,
      }}
    >
      {tabs.map((t) => {
        const k = keyOf(t)
        const on = value === k
        return (
          <button
            key={k}
            ref={(el) => { refs.current[k] = el }}
            role='tab'
            type='button'
            className='ds-tab'
            id={`${idPrefix}-${k}`}
            aria-selected={on}
            aria-controls={`${idPrefix}-panel-${k}`}
            tabIndex={on ? 0 : -1}
            disabled={t.disabled}
            onClick={() => onChange(k)}
            style={{
              flex: 'none',
              display: 'inline-flex',
              alignItems: 'center',
              gap: theme.space[3],
              minHeight: theme.button.height.md,
              padding: `${theme.space[5]}px ${theme.space[7]}px`,
              marginBottom: -1,
              border: 'none',
              borderBottom: `2px solid ${on ? theme.tealDeep : 'transparent'}`,
              background: 'none',
              cursor: t.disabled ? 'not-allowed' : 'pointer',
              whiteSpace: 'nowrap',
              fontFamily: theme.fontFamily,
              fontSize: theme.type.body.size,
              lineHeight: theme.type.body.lineHeight,
              fontWeight: on ? 700 : 600,
              color: t.disabled ? theme.gray400 : on ? theme.tealDeep : theme.gray600,
              transition: `color ${theme.motion.fast} ${theme.motion.easeOut}, border-color ${theme.motion.fast} ${theme.motion.easeOut}`,
            }}
          >
            {t.icon && <span aria-hidden='true' style={{ display: 'inline-flex' }}>{t.icon}</span>}
            {t.label}
            {t.count > 0 && (
              <span style={{
                padding: `${theme.space[1] / 2}px ${theme.space[3]}px`,
                borderRadius: theme.radius.full,
                background: on ? theme.tealDeep : theme.gray200,
                color: on ? 'white' : theme.textMid,
                fontSize: theme.type.caption.size,
                fontWeight: theme.type.caption.weight,
                lineHeight: theme.type.caption.lineHeight,
              }}>
                {t.count}{countLabel && <span style={SR_ONLY}> {countLabel}</span>}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

export function TabPanel({ id, idPrefix = 'tab', children, style }) {
  return (
    <div role='tabpanel' id={`${idPrefix}-panel-${id}`} aria-labelledby={`${idPrefix}-${id}`} style={style}>
      {children}
    </div>
  )
}

export default Tabs
