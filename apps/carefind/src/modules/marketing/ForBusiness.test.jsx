import { describe, it, expect, vi } from 'vitest'
import { render, screen, within, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import ForBusiness from './ForBusiness.jsx'
import * as content from './landing/data/landingContent.js'
import { LanguageProvider } from '../../i18n/LanguageContext.jsx'

// The phone layout renders the app's bottom bar, whose cart badge reads the cart.
vi.mock('../shop/CartProvider', () => ({ useCart: () => ({ count: 0 }) }))

// This file is the regression net for the landing page's honesty rules and
// structure. The page this one replaced named six real Nigerian healthcare
// brands as "trusted partners", showed three invented patients with stock
// photographs, and claimed "thousands of patients" — none of which existed
// anywhere in the repository. Those are the kind of regressions that pass every
// other gate, so they get their own assertions.
//
// The honesty assertions read the *exported content values*, not the file
// source. A source scan would also match the code comments that document these
// very rules, which is both noisy and the wrong thing to assert on — a comment
// is not a claim made to a visitor.

// useBreakpoint listens for `resize`, so a width change has to be paired with
// the event for the component to re-read it.
function setViewportWidth(width) {
  window.innerWidth = width
  window.dispatchEvent(new Event('resize'))
}

function SearchProbe() {
  const location = useLocation()
  return <div data-testid="search-url">{location.pathname + location.search}</div>
}

function renderLanding() {
  return render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<ForBusiness />} />
        <Route path="/search" element={<SearchProbe />} />
        <Route path="/login" element={<SearchProbe />} />
      </Routes>
    </MemoryRouter>,
  )
}

// Every string a visitor can actually read on the page. Walks the exported
// content objects and collects their human-facing text.
const USER_FACING = [
  content.HOME.title, content.HOME.body, content.HOME.searchLabel, content.HOME.searchPlaceholder,
  content.HOME.placeLabel, content.HOME.placePlaceholder, content.HOME.submit, content.HOME.tasksTitle,
  content.HOME.emergency,
  ...content.HOME_TASKS.flatMap((t) => [t.title, t.body]),
  content.HOME_TRUST.title,
  ...content.HOME_TRUST.items.flatMap((t) => [t.title, t.body]),
  content.HOME_TRUST.sideEffect.title, content.HOME_TRUST.sideEffect.body, content.HOME_TRUST.sideEffect.link.label,
  ...content.STEPS.flatMap((s) => [s.title, s.body]),
  content.CAPABILITIES.eyebrow, content.CAPABILITIES.title, content.CAPABILITIES.body,
  ...content.CAPABILITIES.items.flatMap((i) => [i.title, i.body]),
  content.FINAL_CTA.title, content.FINAL_CTA.body,
  content.FINAL_CTA.primary.label, content.FINAL_CTA.secondary.label,
  content.FOOTER.legal,
  ...content.FOOTER.columns.flatMap((c) => [c.title, ...c.links.map((l) => l.label)]),
  ...content.NAV_LINKS.map((l) => l.label),
].join(' \n ')

// Every route the landing page is allowed to link to. Anything else would
// dead-end on NotFound.
// /business-discovery is deliberately absent: it reads a table that does not exist (CODE_AUDIT A114).
const REAL_ROUTES = new Set([
  '/', '/about', '/feed', '/login', '/search', '/news', '/report-side-effect',
  '/search?tab=products', '/search?tab=businesses', '/search?tab=professionals',
  '/search?tab=businesses&type=pharmacy', '/search?tab=businesses&type=hospital',
  '/search?tab=businesses&type=laboratory', '/search?tab=businesses&bookable=1',
  '/claim-business', '/for-providers',
  '/care', '/care/referrals', '/emergency',
])

describe('ForBusiness — the public landing page at /', () => {
  describe('structure', () => {
    it('opens on the patient question, as the one page heading', () => {
      renderLanding()
      const headings = screen.getAllByRole('heading', { level: 1 })
      expect(headings).toHaveLength(1)
      expect(headings[0]).toHaveTextContent('How can we help you today?')
    })

    it('renders the home sections in order: tasks, checks, how it works, capabilities, providers', () => {
      const { container } = renderLanding()
      const main = container.querySelector('main')
      expect(
        Array.from(main.querySelectorAll(':scope > section')).map((s) => s.dataset.section),
      ).toEqual(['home-tasks', 'what-we-check', 'how-it-works', 'capabilities', 'final-cta'])
    })

    it('offers the twelve tasks as links into pre-filtered discovery and the care pages', () => {
      renderLanding()
      const list = screen.getByRole('list', { name: 'Healthcare tasks' })
      const links = within(list).getAllByRole('link')
      expect(links).toHaveLength(12)
      expect(within(list).getByRole('link', { name: /Find a health service/ })).toHaveAttribute('href', '/care')
      expect(within(list).getByRole('link', { name: /Your referrals/ })).toHaveAttribute('href', '/care/referrals')
      expect(within(list).getByRole('link', { name: /Emergency help/ })).toHaveAttribute('href', '/emergency')
      expect(within(list).getByRole('link', { name: /Find a pharmacy/ })).toHaveAttribute('href', '/search?tab=businesses&type=pharmacy')
      expect(within(list).getByRole('link', { name: /Book an appointment/ })).toHaveAttribute('href', '/search?tab=businesses&bookable=1')
    })

    it('sends a typed search, with its place, to the matching discovery tab', () => {
      renderLanding()
      const form = screen.getByRole('search', { name: 'Find care' })
      fireEvent.change(within(form).getByLabelText('What do you need?'), { target: { value: 'pharmacy' } })
      fireEvent.change(within(form).getByLabelText('Where?'), { target: { value: 'Kano' } })
      fireEvent.click(within(form).getByRole('button', { name: 'Search' }))
      expect(screen.getByTestId('search-url')).toHaveTextContent('/search?tab=businesses&type=pharmacy&state=Kano')
    })

    it('searches without an account and without asking for location first', () => {
      const getCurrentPosition = vi.fn()
      const watchPosition = vi.fn()
      Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition, watchPosition }, configurable: true })
      try {
        renderLanding()
        expect(screen.getByText(/don.t need an account to search/i)).toBeInTheDocument()
        expect(getCurrentPosition).not.toHaveBeenCalled()
        expect(watchPosition).not.toHaveBeenCalled()
      } finally {
        delete navigator.geolocation
      }
    })

    it('Sign up opens the sign-up form, not a search', () => {
      renderLanding()
      fireEvent.click(within(screen.getByRole('navigation', { name: 'Site' })).getByRole('button', { name: 'Sign up' }))
      expect(screen.getByTestId('search-url')).toHaveTextContent('/login?mode=signup')
    })

    // The header and its menu follow the chosen language.
    it('in Pidgin, the header buttons and menu links are translated', () => {
      localStorage.clear()
      render(
        <LanguageProvider initial="pcm">
          <MemoryRouter><Routes><Route path="/" element={<ForBusiness />} /></Routes></MemoryRouter>
        </LanguageProvider>,
      )
      const nav = screen.getByRole('navigation', { name: 'Site' })
      expect(within(nav).getByRole('button', { name: 'Sign up' })).toBeInTheDocument()
      fireEvent.click(within(nav).getByRole('button', { name: 'Open menu' }))
      expect(screen.getByRole('link', { name: 'For health workers' })).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'How CareFind dey work' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Close menu' })).toBeInTheDocument()
      localStorage.clear()
    })

    it('tells people CareFind is not an emergency service', () => {
      renderLanding()
      expect(screen.getByRole('note')).toHaveTextContent(/emergency.*112/i)
    })

    it('loads no photograph or external image in the first viewport', () => {
      const { container } = renderLanding()
      const first = container.querySelector('[data-section="home-tasks"]')
      expect(first.querySelector('img, picture')).toBeNull()
      // No resource fetched from anywhere: no src, srcset or CSS url(). (SVG icons carry an xmlns URL, which loads nothing.)
      expect(first.querySelector('[src], [srcset]')).toBeNull()
      expect(first.innerHTML).not.toMatch(/url\(/)
    })

    it('ends with a band for providers that leads to the claim flow', () => {
      const { container } = renderLanding()
      const cta = within(container.querySelector('[data-section="final-cta"]'))
      expect(cta.getByRole('link', { name: /list your healthcare business/i })).toHaveAttribute('href', '/claim-business')
      expect(cta.getByRole('link', { name: /search for care/i })).toHaveAttribute('href', '/search?tab=products')
    })
  })

  describe('link integrity — nothing may 404', () => {
    it('links only to routes that exist in main.jsx', () => {
      const routes = [
        ...content.NAV_LINKS,
        ...content.HOME_TASKS,
        content.HOME_TRUST.sideEffect.link,
        ...content.CAPABILITIES.items,
        content.FINAL_CTA.primary, content.FINAL_CTA.secondary,
        ...content.FOOTER.columns.flatMap((c) => c.links),
      ].map((l) => l.to).filter(Boolean)

      expect(routes.length).toBeGreaterThanOrEqual(10)
      for (const route of routes) {
        expect(REAL_ROUTES.has(route), `"${route}" is not a real CareFind route`).toBe(true)
      }
    })

    it('renders not-yet-built pages as plain text rather than dead links', () => {
      const { container } = renderLanding()
      const footer = within(container.querySelector('footer'))
      for (const label of ['Privacy policy', 'Terms of service', 'Help & support']) {
        expect(footer.getByText(label)).toBeInTheDocument()
        expect(footer.queryByRole('link', { name: label })).not.toBeInTheDocument()
      }
    })

    it('gives every anchor navigation link a target that exists on the page', () => {
      renderLanding()
      const anchors = [
        ...content.NAV_LINKS.filter((l) => l.anchor).map((l) => l.anchor),
      ]
      expect(anchors.length).toBeGreaterThanOrEqual(2)
      for (const anchor of anchors) {
        expect(document.getElementById(anchor), `#${anchor} has no target`).toBeTruthy()
      }
    })
  })

  describe('honesty rules', () => {
    it('names no partner organisations', () => {
      for (const partner of [
        'Lagos State Hospital', 'MedPlus Pharmacy', 'Reddington Hospital',
        'HealthPlus', 'ecare Africa', 'ClinicPlus',
      ]) {
        expect(USER_FACING).not.toContain(partner)
      }
    })

    it('invents no testimonials or patient quotes', () => {
      for (const quote of ['Sarah K.', 'James M.', 'Amara O.', 'What patients are saying']) {
        expect(USER_FACING).not.toContain(quote)
      }
    })

    it('claims no user, provider or transaction counts', () => {
      expect(USER_FACING).not.toMatch(/thousands of/i)
      expect(USER_FACING).not.toMatch(/\b\d[\d,]*\+?\s*(patients|users|providers|downloads)\b/i)
    })

    it('never claims a business is verified', () => {
      // profiles.is_verified is real for professionals (a manual review of an
      // uploaded document); `businesses` stores no verification evidence.
      expect(USER_FACING).not.toMatch(/verified on carehub/i)
      expect(USER_FACING).not.toMatch(/verified (providers|businesses|facilities|pharmacies)/i)
    })

    it('states the limits of the professional badge instead of implying regulator verification', () => {
      const badge = content.HOME_TRUST.items.find((i) => i.title === 'Professional badges')
      expect(badge.body).toMatch(/don.t yet confirm it directly with the MDCN, PCN/i)
      expect(content.HOME_TRUST.sideEffect.body).toMatch(/NAFDAC/)
      expect(USER_FACING).not.toMatch(/report(ed)? to NAFDAC through CareFind|sent to NAFDAC/i)
    })

    it('does not claim reviews require a verified visit', () => {
      // createReview is a plain INSERT from any signed-in user.
      expect(USER_FACING).not.toMatch(/verified visit/i)
    })

    it('does not claim live open/closed status', () => {
      // businesses.hours is a free-text string; no open-now computation exists.
      expect(USER_FACING).not.toMatch(/\bopen now\b|\bcurrently open\b|\bopen for (business|appointments)\b/i)
    })

    it('advertises only capabilities the codebase supports', () => {
      // Every capability card must resolve to a real, routed destination.
      for (const item of content.CAPABILITIES.items) {
        expect(REAL_ROUTES.has(item.to), `${item.id} → ${item.to}`).toBe(true)
      }
      expect(content.CAPABILITIES.items.map((i) => i.title))
        .toEqual(['Ask', 'Discover', 'Connect', 'Book'])
    })

    it('shows no sample listings, prices or ratings at all', () => {
      expect(content.PREVIEW).toBeUndefined()
      expect(content.FIXTURES).toBeUndefined()
      expect(USER_FACING).not.toMatch(/₦\s?\d|\b\d(\.\d)? ?(km|stars?)\b/i)
    })

    it('never suggests a medicine for a symptom', () => {
      expect(USER_FACING).not.toMatch(/\b(take (a|an|one|two|this|these)|recommended dose|dosage|you should (take|use)|best medicine for)\b/i)
    })
  })

  describe('motion', () => {
    it('builds no GSAP context when the user prefers reduced motion', () => {
      const matchMedia = vi.fn().mockImplementation(() => ({
        matches: true, media: '', onchange: null,
        addListener: vi.fn(), removeListener: vi.fn(),
        addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
      }))
      const original = window.matchMedia
      window.matchMedia = matchMedia

      try {
        // Must render a finished, readable page — a reduced-motion user should
        // never be left looking at content stuck at opacity 0.
        const { container } = renderLanding()
        expect(
          within(container.querySelector('[data-section="home-tasks"]'))
            .getByRole('heading', { level: 1, name: content.HOME.title }),
        ).toBeInTheDocument()
        expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)')
      } finally {
        window.matchMedia = original
      }
    })
  })
})

describe('Home on phones carries the five destinations', () => {
  it('shows the bottom bar with Home current on a phone, and not on desktop', () => {
    setViewportWidth(375)
    const { unmount } = renderLanding()
    const nav = screen.getByRole('navigation', { name: 'Primary' })
    expect(within(nav).getByRole('link', { name: 'Home' }).getAttribute('aria-current')).toBe('page')
    for (const name of ['Discover', 'Appointments', 'Community', 'Account']) expect(within(nav).getByRole('link', { name })).toBeTruthy()
    unmount()
    setViewportWidth(1366)
    renderLanding()
    expect(screen.queryByRole('navigation', { name: 'Primary' })).toBeNull()
  })
})
