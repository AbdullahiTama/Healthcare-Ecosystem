import { useState, useEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { theme } from '../styles/theme'
import { useCart } from '../modules/shop/CartProvider'
import { PRIMARY_DESTINATIONS, destinationFor } from './navigation/primaryDestinations.js'
import { useT } from '../i18n/LanguageContext.jsx'

// One icon size / stroke for all five items, so no destination looks heavier
// than its neighbours. Active items go a step bolder, same as each other.
const ICON_SIZE = 20
const strokeFor = (active) => (active ? 2.4 : 2)

// Create is not a destination: it lives in Community (the feed's own Create button, and the desktop sidebar).
function BottomNav({ autoHide = false }) {
  const location = useLocation()
  const { count } = useCart()
  const [visible, setVisible] = useState(true)
  const hideTimerRef = useRef(null)

  // B — show then auto-hide after 2.5s of idle, re-show on any interaction
  useEffect(() => {
    if (!autoHide) {
      setVisible(true)
      return
    }
    function scheduleHide() {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current)
      hideTimerRef.current = setTimeout(() => setVisible(false), 2500)
    }
    function showAndReschedule() {
      setVisible(true)
      scheduleHide()
    }
    setVisible(true)
    scheduleHide()
    window.addEventListener('touchstart', showAndReschedule, { passive: true })
    window.addEventListener('mousemove', showAndReschedule)
    window.addEventListener('click', showAndReschedule)
    window.addEventListener('scroll', showAndReschedule, true)
    return () => {
      window.removeEventListener('touchstart', showAndReschedule)
      window.removeEventListener('mousemove', showAndReschedule)
      window.removeEventListener('click', showAndReschedule)
      window.removeEventListener('scroll', showAndReschedule, true)
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current)
    }
  }, [autoHide])

  const activeKey = destinationFor(location.pathname)?.key
  const t = useT()

  const itemStyle = (active) => ({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    color: active ? theme.tealDeep : theme.textLight,
    textDecoration: 'none',
    // <button> does not inherit the font the way links do; 'inherit' pulls it
    // from the <nav>, which pins the app UI font (below), so all five labels
    // match.
    fontFamily: 'inherit',
    fontSize: 10,
    fontWeight: 800,
    lineHeight: 1.2,
    flex: 1,
    padding: '6px 0 2px',
    WebkitTapHighlightColor: 'transparent',
  })

  const iconCapsule = (active) => ({
    width: 40,
    height: 28,
    borderRadius: 10,
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: active ? theme.tealMist : 'transparent',
    transition: `background ${theme.motion.fast} ${theme.motion.easeOut}`,
    position: 'relative',
  })

  return (
    <nav
      role="navigation"
      aria-label="Primary"
      style={{
        // Pinned, not inherited: pages such as News set a serif on their root,
        // and the nav used to pick that up and change typeface per screen.
        fontFamily: 'var(--font-family)',
        position: 'fixed',
        bottom: 0,
        left: '50%',
        transform: `translateX(-50%) translateY(${autoHide && !visible ? '100%' : '0'})`,
        width: '100%',
        maxWidth: 480,
        background: theme.cardBg,
        borderTop: `1px solid ${theme.border}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-around',
        gap: 2,
        padding: '6px 4px calc(6px + env(safe-area-inset-bottom)) 4px',
        boxShadow: '0 -2px 10px rgba(0,0,0,0.04)',
        zIndex: 100,
        boxSizing: 'border-box',
        overflow: 'hidden',
        transition: `transform 0.28s ${theme.motion?.easeOut || 'ease'}`,
        pointerEvents: autoHide && !visible ? 'none' : 'auto',
      }}
    >
      {PRIMARY_DESTINATIONS.map(({ key, to, Icon }) => {
        const active = key === activeKey
        return (
          <Link key={key} to={to} style={itemStyle(active)} aria-current={active ? 'page' : undefined}>
            <span style={iconCapsule(active)}>
              <Icon size={ICON_SIZE} strokeWidth={strokeFor(active)} aria-hidden="true" />
              {key === 'discover' && count > 0 && (
                <span
                  style={{
                    position: 'absolute',
                    top: -2,
                    right: -4,
                    minWidth: 16,
                    height: 16,
                    borderRadius: 8,
                    background: theme.danger,
                    color: '#fff',
                    fontSize: 9,
                    fontWeight: 800,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '0 4px',
                    lineHeight: 1,
                  }}
                  aria-label={`${count} items in cart`}
                >
                  {count > 99 ? '99+' : count}
                </span>
              )}
            </span>
            {t(`ui.nav.${key}`)}
          </Link>
        )
      })}
    </nav>
  )
}

export default BottomNav
