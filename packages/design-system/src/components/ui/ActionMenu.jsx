import { useEffect, useId, useRef, useState } from 'react'
import { theme } from '../../theme'

// ActionMenu — a button that opens a short list of actions (role="menu").
// The menu behaviour UserMenu always had, shared so a toolbar's "More" button
// does not hand-roll a second copy:
//   - the trigger is aria-haspopup="menu" / aria-expanded;
//   - opening moves focus to the first item; ArrowUp/ArrowDown cycle, Home/End
//     jump; Escape closes and returns focus to the trigger; a click outside closes.
// `children` is the trigger's content (or a function of { open }); `items` are { label, icon?, onClick?,
// danger?, disabled?, separator? }. An item's onClick runs after the menu closes.
export function ActionMenu({ items = [], align = 'right', triggerLabel, menuLabel, triggerStyle, openTriggerStyle, minWidth = 210, className, style = {}, children }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)
  const triggerRef = useRef(null)
  const menuId = useId()

  useEffect(() => {
    if (!open) return undefined
    const onDocMouseDown = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false)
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
    if (!open || !rootRef.current) return
    const first = rootRef.current.querySelector('[role="menuitem"]:not([disabled])')
    if (first) first.focus()
  }, [open])

  const onMenuKeyDown = (e) => {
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
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={menuLabel}
          onKeyDown={onMenuKeyDown}
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            [align]: 0,
            minWidth,
            padding: theme.space[4],
            background: 'white',
            border: `1px solid ${theme.border}`,
            borderRadius: theme.radius.md,
            boxShadow: theme.elevation[3],
            zIndex: 40,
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
        </div>
      )}
    </div>
  )
}

export default ActionMenu
