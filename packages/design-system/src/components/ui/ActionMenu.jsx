import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { theme } from '../../theme'

// ActionMenu — a button that opens a short list of actions (role="menu").
// The menu behaviour UserMenu always had, shared so a toolbar's "More" button
// does not hand-roll a second copy:
//   - the trigger is aria-haspopup="menu" / aria-expanded;
//   - opening moves focus to the first item; ArrowUp/ArrowDown cycle, Home/End
//     jump; Escape closes and returns focus to the trigger; a click outside closes.
// `children` is the trigger's content (or a function of { open }); `items` are { label, icon?, onClick?,
// danger?, disabled?, separator? }. An item's onClick runs after the menu closes, with focus back on the trigger.
// `floating`: the list is drawn on the page itself instead of inside the trigger's parent, for a trigger in a table or any
// box that scrolls or clips. It stays within the screen: it opens upwards when there is no room below, and follows the
// trigger while the page scrolls.
const EDGE = 8
export function ActionMenu({ items = [], align = 'right', triggerLabel, menuLabel, triggerStyle, openTriggerStyle, minWidth = 210, className, style = {}, floating = false, children }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)
  const triggerRef = useRef(null)
  const menuRef = useRef(null)
  const menuId = useId()
  const [place, setPlace] = useState(null)

  useLayoutEffect(() => {
    if (!open || !floating) return undefined
    const update = () => {
      const t = triggerRef.current?.getBoundingClientRect()
      const m = menuRef.current?.getBoundingClientRect()
      if (!t || !m) return
      const below = t.bottom + 6
      const fitsBelow = below + m.height <= window.innerHeight - EDGE
      const top = fitsBelow || t.top - 6 - m.height < EDGE ? Math.max(EDGE, Math.min(below, window.innerHeight - EDGE - m.height)) : t.top - 6 - m.height
      const left = align === 'right' ? t.right - m.width : t.left
      setPlace({ top, left: Math.max(EDGE, Math.min(left, window.innerWidth - EDGE - m.width)) })
    }
    update()
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [open, floating, align])

  useEffect(() => {
    if (!open) return undefined
    const onDocMouseDown = (e) => {
      if (!rootRef.current?.contains(e.target) && !menuRef.current?.contains(e.target)) setOpen(false)
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setOpen(false)
        if (triggerRef.current) triggerRef.current.focus()
      }
    }
    document.addEventListener('mousedown', onDocMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const first = menuRef.current?.querySelector('[role="menuitem"]:not([disabled])')
    if (first) first.focus({ preventScroll: true })
  }, [open])

  const onMenuKeyDown = (e) => {
    // Tab leaves the menu from its trigger, wherever the list is drawn.
    if (e.key === 'Tab') { setOpen(false); triggerRef.current?.focus(); return }
    const nodes = [...e.currentTarget.querySelectorAll('[role="menuitem"]:not([disabled])')]
    if (!nodes.length) return
    const i = nodes.indexOf(document.activeElement)
    let next = null
    if (e.key === 'ArrowDown') next = nodes[(i + 1) % nodes.length]
    else if (e.key === 'ArrowUp') next = nodes[(i - 1 + nodes.length) % nodes.length]
    else if (e.key === 'Home') next = nodes[0]
    else if (e.key === 'End') next = nodes[nodes.length - 1]
    if (!next) return
    e.preventDefault()
    next.focus()
  }

  // React events bubble from the page back to the trigger's parents: a click in the list is not a click on the table row.
  const inPlace = (menu) => (floating
    ? createPortal(<div onClick={(e) => e.stopPropagation()}>{menu}</div>, document.body)
    : menu)

  return (
    <div ref={rootRef} className={className} style={{ position: 'relative', ...style }}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={triggerLabel}
        onClick={() => setOpen((o) => !o)}
        style={{ cursor: 'pointer', fontFamily: theme.fontFamily, ...triggerStyle, ...(open ? openTriggerStyle : null) }}
      >
        {typeof children === 'function' ? children({ open }) : children}
      </button>
      {open && inPlace(
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={menuLabel}
          onKeyDown={onMenuKeyDown}
          style={{
            ...(floating
              ? { position: 'fixed', top: place?.top ?? 0, left: place?.left ?? 0, maxWidth: `calc(100vw - ${2 * EDGE}px)`, maxHeight: `calc(100vh - ${2 * EDGE}px)`, overflowY: 'auto' }
              : { position: 'absolute', top: 'calc(100% + 6px)', [align]: 0 }),
            minWidth: floating ? `min(${minWidth}px, calc(100vw - ${2 * EDGE}px))` : minWidth,
            padding: theme.space[4],
            background: 'white',
            border: `1px solid ${theme.border}`,
            borderRadius: theme.radius.md,
            boxShadow: theme.elevation[3],
            zIndex: floating ? 1000 : 40,
            boxSizing: 'border-box',
          }}
        >
          {items.map((item, i) => (
            item.separator
              ? <div key={`sep-${i}`} role="separator" style={{ height: 1, background: theme.hairline, margin: `${theme.space[4]}px 0` }} />
              : (
                <button
                  key={item.label || i}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  onClick={() => {
                    setOpen(false)
                    triggerRef.current?.focus({ preventScroll: true })
                    if (item.onClick) item.onClick()
                  }}
                  onMouseEnter={(e) => { if (!item.disabled) e.currentTarget.style.background = theme.tealMist }}
                  onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: theme.space[6],
                    width: '100%',
                    minHeight: 40,
                    padding: `0 ${theme.space[5]}px`,
                    borderRadius: theme.radius.sm,
                    background: 'transparent',
                    border: 'none',
                    cursor: item.disabled ? 'not-allowed' : 'pointer',
                    color: item.danger ? theme.danger : theme.textDark,
                    fontSize: theme.type.body.size,
                    fontWeight: 600,
                    textAlign: 'left',
                    fontFamily: theme.fontFamily,
                    opacity: item.disabled ? 0.5 : 1,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {item.icon && <span aria-hidden="true" style={{ display: 'flex', color: item.danger ? theme.danger : theme.gray500 }}>{item.icon}</span>}
                  {item.label}
                </button>
              )
          ))}
        </div>,
      )}
    </div>
  )
}

export default ActionMenu
