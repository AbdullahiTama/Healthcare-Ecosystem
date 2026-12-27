import { useState, useEffect, useCallback, useRef } from 'react'
import { theme } from '../../../styles/theme'
import { hospitalErrorMessage } from '../services'

// Small pieces shared by the nursing and doctor workspaces (carehub_20270213).

/** Loads with fn() whenever key changes: { status: loading | error | ready, data, error, reload }. */
export function useLoad(fn, key, { enabled = true, label = 'hospital' } = {}) {
  const [state, setState] = useState({ status: enabled ? 'loading' : 'ready', data: null, error: '' })
  const fnRef = useRef(fn)
  fnRef.current = fn
  const turn = useRef(0) // an answer that comes after a newer question is dropped
  const reload = useCallback(async () => {
    if (!enabled) return
    const mine = ++turn.current
    setState((s) => ({ ...s, status: s.data ? s.status : 'loading' }))
    try {
      const data = await fnRef.current()
      if (mine === turn.current) setState({ status: 'ready', data, error: '' })
    } catch (e) {
      console.error(`[${label}] load failed`, e)
      if (mine !== turn.current) return
      setState((s) => ({ status: 'error', data: s.data, error: hospitalErrorMessage(e, 'Could not load this. Check your connection and try again.') }))
    }
  }, [enabled, label])
  useEffect(() => { reload() }, [key, reload])
  return { ...state, reload }
}

/** A row of ARIA tabs (arrow keys move between them), 44px targets. */
export function Tabs({ tabs, value, onChange, label, idPrefix }) {
  const refs = useRef({})
  function onKey(e, i) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length].key
    onChange(next)
    refs.current[next]?.focus()
  }
  return (
    <div role='tablist' aria-label={label} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '12px 0' }}>
      {tabs.map((t, i) => {
        const active = value === t.key
        return (
          <button key={t.key} type='button' role='tab' id={`${idPrefix}-tab-${t.key}`} aria-selected={active} aria-controls={`${idPrefix}-panel`}
            tabIndex={active ? 0 : -1} ref={(el) => { refs.current[t.key] = el }} onClick={() => onChange(t.key)} onKeyDown={(e) => onKey(e, i)}
            style={{ minHeight: '44px', padding: '8px 14px', borderRadius: theme.radius.md, border: `1px solid ${active ? theme.tealDeep : theme.border}`,
              background: active ? theme.tealMist : 'white', color: active ? theme.tealDeep : theme.navy, fontWeight: 700, fontSize: '13px', cursor: 'pointer', fontFamily: theme.fontFamily }}>
            {t.label}{t.count != null ? ` (${t.count})` : ''}
          </button>
        )
      })}
    </div>
  )
}

/** A labelled checkbox with a 44px target. */
export function Check({ id, label, checked, onChange }) {
  return (
    <label htmlFor={id} style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', minHeight: '44px', fontSize: '13px', color: theme.navy, cursor: 'pointer' }}>
      <input id={id} type='checkbox' checked={!!checked} onChange={(e) => onChange(e.target.checked)} style={{ width: 18, height: 18, accentColor: theme.tealDeep }} />
      {label}
    </label>
  )
}

export const sectionTitle = { fontSize: '15px', fontWeight: 800, color: theme.navy }
export const muted = { fontSize: '12px', color: theme.gray500 }
export const grid = (min = 160) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`, gap: '12px' })

/** The local date-time for a datetime-local input. */
export function localNow(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
