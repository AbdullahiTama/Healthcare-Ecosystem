import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ChevronRight, MapPin, Search as SearchIcon, TriangleAlert } from 'lucide-react'
import { theme } from '../../../../styles/theme'
import { useBreakpoint } from '../../../../hooks/useBreakpoint'
import { resolveIcon } from '../components/icons.js'
import { HOME_TASKS } from '../data/landingContent.js'
import { searchIntentUrl } from '../../../healthcare-discovery/searchIntent.js'
import { NG_STATES } from '../../../../lib/ngStates.js'
import { useT, useText } from '../../../../i18n/LanguageContext.jsx'

// A task's description is interface text, except where it is safety text (the emergency tile): see i18n/messages/en.js.
const bodyKey = (task) => (task.id === 'emergency' ? `safety.task.${task.id}.body` : `ui.task.${task.id}.body`)

// The patient-first home: "How can we help you today?"
//
// The first viewport is a task. One search box (searchIntent.js decides whether it opens medicines, facilities or
// professionals), an optional place, then twelve entry points: discovery already filtered, and the care pages (service search, referrals, emergency).
//
// Deliberately plain for slow networks and inexpensive phones: no photograph, no animation, no data fetched before
// the visitor asks for something. Everything is a real <form> and real links, so it works with the keyboard and with
// a screen reader, and before any script but React has loaded. Targets are at least 44px (WCAG 2.5.8 asks for 24).

const fieldStyle = {
  width: '100%',
  minHeight: 50,
  padding: '12px 14px 12px 42px',
  fontSize: 16, // 16px stops iOS zooming into the field
  border: `1px solid ${theme.border}`,
  borderRadius: 12,
  background: '#fff',
  color: theme.textDark,
  boxSizing: 'border-box',
  fontFamily: 'inherit',
}

const labelStyle = { display: 'block', fontSize: 13, fontWeight: 800, color: theme.textDark, marginBottom: 6 }

function TaskTile({ task }) {
  const t = useT()
  const Icon = resolveIcon(task.icon)
  return (
    <li style={{ listStyle: 'none', minWidth: 0 }}>
      <Link
        to={task.to}
        className="cf-home-task"
        style={{
          display: 'flex', alignItems: 'flex-start', gap: 12, height: '100%', minHeight: 44,
          padding: 16, borderRadius: 14, border: `1px solid ${theme.border}`, background: '#fff',
          color: theme.textDark, textDecoration: 'none', boxSizing: 'border-box',
        }}
      >
        <span aria-hidden="true" style={{ width: 40, height: 40, flexShrink: 0, borderRadius: 10, background: theme.tealMist, color: theme.tealDeep, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Icon size={20} strokeWidth={2} />
        </span>
        <span style={{ minWidth: 0, flex: 1 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 15, fontWeight: 800, lineHeight: 1.3 }}>
            {t(`ui.task.${task.id}.title`)}
            <ChevronRight size={16} aria-hidden="true" style={{ color: theme.textLight, flexShrink: 0 }} />
          </span>
          <span style={{ display: 'block', marginTop: 3, fontSize: 13, lineHeight: 1.45, color: theme.textMid }}>{t(bodyKey(task))}</span>
        </span>
      </Link>
    </li>
  )
}

export default function HomeTasks() {
  const navigate = useNavigate()
  const t = useT()
  const text = useText()
  const { isMobile, isMobileOrTablet } = useBreakpoint()
  const [q, setQ] = useState('')
  const [place, setPlace] = useState('')

  function onSubmit(event) {
    event.preventDefault()
    navigate(searchIntentUrl({ q, place }))
  }

  return (
    <section id="find-care" data-section="home-tasks" aria-labelledby="home-title" style={{ background: theme.bg, padding: isMobile ? '28px 16px 40px' : '56px 24px 64px' }}>
      <style>{`
        .cf-home-task { transition: border-color 140ms ease, box-shadow 140ms ease; }
        .cf-home-task:hover { border-color: var(--teal); box-shadow: var(--elevation-2); }
        @media (prefers-reduced-motion: reduce) { .cf-home-task { transition: none; } }
      `}</style>
      <div style={{ maxWidth: 1120, margin: '0 auto' }}>
        <h1
          id="home-title"
          style={{
            fontFamily: theme.fontDisplay, fontWeight: 900, letterSpacing: '-0.02em', lineHeight: 1.12,
            fontSize: 'clamp(1.9rem, 4.2vw, 3rem)', color: theme.textDark, margin: 0, textWrap: 'balance',
          }}
        >
          {t('ui.home.title')}
        </h1>
        <p style={{ margin: '12px 0 0', maxWidth: 620, fontSize: 16, lineHeight: 1.6, color: theme.textMid }}>{t('ui.home.body')}</p>

        <form
          role="search"
          aria-label="Find care"
          onSubmit={onSubmit}
          style={{
            marginTop: 24, padding: isMobile ? 14 : 18, background: '#fff', border: `1px solid ${theme.border}`,
            borderRadius: 18, boxShadow: 'var(--elevation-1)',
            display: 'grid', gap: 12, alignItems: 'end',
            gridTemplateColumns: isMobileOrTablet ? '1fr' : 'minmax(0, 1.6fr) minmax(0, 1fr) auto',
          }}
        >
          <div style={{ minWidth: 0 }}>
            <label htmlFor="home-q" style={labelStyle}>{t('ui.home.searchLabel')}</label>
            <div style={{ position: 'relative' }}>
              <SearchIcon size={18} aria-hidden="true" style={{ position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)', color: theme.textMid, pointerEvents: 'none' }} />
              <input id="home-q" type="search" enterKeyHint="search" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} placeholder={text('ui.home.searchPlaceholder')} style={fieldStyle} />
            </div>
          </div>
          <div style={{ minWidth: 0 }}>
            <label htmlFor="home-place" style={labelStyle}>{t('ui.home.placeLabel')}</label>
            <div style={{ position: 'relative' }}>
              <MapPin size={17} aria-hidden="true" style={{ position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)', color: theme.textMid, pointerEvents: 'none' }} />
              <input id="home-place" list="home-places" autoComplete="address-level1" value={place} onChange={(e) => setPlace(e.target.value)} placeholder={text('ui.home.placePlaceholder')} style={fieldStyle} />
              <datalist id="home-places">{NG_STATES.map((s) => <option key={s} value={s} />)}</datalist>
            </div>
          </div>
          <button
            type="submit"
            style={{
              minHeight: 50, padding: '0 28px', borderRadius: 12, border: 'none', cursor: 'pointer',
              background: theme.tealDeep, color: '#fff', fontFamily: 'inherit', fontSize: 16, fontWeight: 800,
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8,
            }}
          >
            <SearchIcon size={18} aria-hidden="true" />
            {t('ui.home.submit')}
          </button>
        </form>

        <h2 style={{ margin: '32px 0 12px', fontSize: 17, fontWeight: 800, color: theme.textDark }}>{t('ui.home.tasksTitle')}</h2>
        <ul
          aria-label="Healthcare tasks"
          style={{
            margin: 0, padding: 0, display: 'grid', gap: 12,
            gridTemplateColumns: isMobile ? '1fr' : isMobileOrTablet ? 'repeat(2, minmax(0, 1fr))' : 'repeat(4, minmax(0, 1fr))',
          }}
        >
          {HOME_TASKS.map((task) => <TaskTile key={task.id} task={task} />)}
        </ul>

        <p role="note" style={{ margin: '20px 0 0', display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 14, lineHeight: 1.5, color: theme.textDark, background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 12, padding: '12px 14px' }}>
          <TriangleAlert size={18} aria-hidden="true" style={{ color: '#92400e', flexShrink: 0, marginTop: 1 }} />
          <span>{t('safety.home.emergencyNote')} <Link to="/emergency" style={{ color: '#92400e', fontWeight: 800 }}>{t('ui.task.emergency.title')}</Link></span>
        </p>
      </div>
    </section>
  )
}
