import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { theme } from '../../../../styles/theme'
import { useBreakpoint } from '../../../../hooks/useBreakpoint'
import { LandingSection } from '../components/LandingSection.jsx'
import { resolveIcon } from '../components/icons.js'
import { HOME_TRUST } from '../data/landingContent.js'

// "What CareFind checks, and what it doesn't." Trust as mechanisms and limits, never as a count or a badge: each line
// is true of the code today (see the comment on HOME_TRUST). When a check is added, for example confirming a
// professional's licence with the council's register, this is where the wording changes, together with the badge.
export default function HomeTrust() {
  const { isMobile } = useBreakpoint()
  const { title, items, sideEffect } = HOME_TRUST

  return (
    <LandingSection id="what-we-check" title={title} background="#fff">
      <ul data-reveal-group style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 14, gridTemplateColumns: isMobile ? '1fr' : 'repeat(2, minmax(0, 1fr))' }}>
        {items.map((item) => {
          const Icon = resolveIcon(item.icon)
          return (
            <li key={item.title} style={{ display: 'flex', gap: 12, padding: 16, border: `1px solid ${theme.border}`, borderRadius: 14, background: theme.bg }}>
              <Icon size={20} aria-hidden="true" style={{ color: theme.tealDeep, flexShrink: 0, marginTop: 2 }} />
              <div style={{ minWidth: 0 }}>
                <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: theme.textDark }}>{item.title}</h3>
                <p style={{ margin: '4px 0 0', fontSize: 14, lineHeight: 1.55, color: theme.textMid }}>{item.body}</p>
              </div>
            </li>
          )
        })}
      </ul>
      <div style={{ marginTop: 18, padding: 16, borderRadius: 14, border: `1px solid ${theme.border}`, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ minWidth: 0, flex: '1 1 280px' }}>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: theme.textDark }}>{sideEffect.title}</h3>
          <p style={{ margin: '4px 0 0', fontSize: 14, lineHeight: 1.55, color: theme.textMid }}>{sideEffect.body}</p>
        </div>
        <Link to={sideEffect.link.to} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 18px', borderRadius: 12, border: `1px solid ${theme.tealDeep}`, color: theme.tealDeep, fontWeight: 800, fontSize: 14, textDecoration: 'none' }}>
          {sideEffect.link.label}
          <ArrowRight size={16} aria-hidden="true" />
        </Link>
      </div>
    </LandingSection>
  )
}
