// ─────────────────────────────────────────────────────────────────────────────
// CAREFIND LANDING — CONTENT
// ─────────────────────────────────────────────────────────────────────────────
// Every string, route and fixture the public landing page renders.
//
// HONESTY RULES ENFORCED HERE (docs/design/DESIGN_PRINCIPLES.md Principle 12 —
// "trust is a design output, not a marketing claim"):
//
//   1. No partner names. No customer counts. No testimonials. Nothing that
//      cannot be traced to a real capability in this repository.
//   2. No claim that a business is "verified" unless a DB column backs it.
//      `profiles.is_verified` is real for professionals; the business
//      "Verified on CareHub" chip in BusinessProfile.jsx is hard-coded and is
//      NOT restated here. The claim businesses can actually make is a
//      successful `business_claims` approval — so "claimed" is what we say.
//   3. No "verified visit" review claim. `createReview` is a plain INSERT from
//      any signed-in user; there is no booking or purchase gate. What is true,
//      and what we say, is that the reviewer's name and verification status are
//      shown alongside every review.
//   4. No "open now" claim. `businesses.hours` is a free-text string with no
//      open/closed computation anywhere in the codebase.
//   5. No usage statistics of any kind. The trust strip carries mechanisms,
//      not numbers — no counts, no ratings of CareFind itself.
//   6. No sample listings. The page used to show illustrative provider, medicine
//      and booking cards; a patient-first home shows real entry points instead,
//      and any listing a visitor sees comes from the live search.
//   7. No clinical advice. The home routes people to providers and information;
//      it never suggests a medicine for a symptom.
// ─────────────────────────────────────────────────────────────────────────────

// ── ROUTES (main.jsx is the source of truth; nothing here may 404) ──────────
export const ROUTES = {
  home: '/',
  about: '/about',
  search: '/search',
  searchProducts: '/search?tab=products',
  searchFacilities: '/search?tab=businesses',
  searchProfessionals: '/search?tab=professionals',
  searchPharmacies: '/search?tab=businesses&type=pharmacy',
  searchHospitals: '/search?tab=businesses&type=hospital',
  searchLaboratories: '/search?tab=businesses&type=laboratory',
  searchBookable: '/search?tab=businesses&bookable=1',
  news: '/news',
  reportSideEffect: '/report-side-effect',
  claimBusiness: '/claim-business',
  forProviders: '/for-providers',
  login: '/login',
  signup: '/login?mode=signup',
  feed: '/feed',
  care: '/care',
  careReferrals: '/care/referrals',
  emergency: '/emergency',
}

// ── NAVIGATION ───────────────────────────────────────────────────────────────
// Secondary navigation lives in the menu panel (the header itself carries only
// Sign in / Get started / Menu). `anchor` links scroll within the landing page;
// `to` routes through the router. Every `to` exists in main.jsx.
// `id` names the link's message in the catalogue (ui.site.nav.<id>); `label` is its English.
export const NAV_LINKS = [
  { id: 'about', label: 'About CareFind', to: ROUTES.about },
  { id: 'howItWorks', label: 'How CareFind works', anchor: 'how-it-works' },
  { id: 'features', label: 'Features', anchor: 'what-you-can-do' },
  { id: 'professionals', label: 'For healthcare professionals', to: ROUTES.searchProfessionals },
  { id: 'businesses', label: 'For healthcare businesses', to: ROUTES.forProviders },
]

// ── HOME: "How can we help you today?" ─────────────────────────────────────────
// The first viewport is a task, not a pitch: one search box (searchIntent.js
// decides which discovery tab it opens), an optional place, and the eight
// things people most often come to do. Each task opens the real screen that
// does it, already filtered.
export const HOME = {
  title: 'How can we help you today?',
  body:
    'Search for a medicine, a pharmacy, a hospital or clinic, a laboratory or a '
    + 'healthcare professional. You don\u2019t need an account to search.',
  searchLabel: 'What do you need?',
  searchPlaceholder: 'A medicine, a pharmacy, a clinic or a doctor',
  placeLabel: 'Where?',
  placePlaceholder: 'State, city or area (optional)',
  submit: 'Search',
  tasksTitle: 'Or start here',
  emergency:
    'In an emergency, go to the nearest hospital or call 112. CareFind is not an emergency service.',
}

export const HOME_TASKS = [
  { id: 'service', icon: 'HeartPulse', title: 'Find a health service', body: 'Antenatal care, scans, tests and more, with prices and checks where shown.', to: ROUTES.care },
  { id: 'compare', icon: 'Columns3', title: 'Compare providers', body: 'Find a service, tick Compare on up to three, and see them side by side.', to: ROUTES.care },
  { id: 'referrals', icon: 'ClipboardList', title: 'Your referrals', body: 'Keep track of a referral: who sent you, where you chose, what happened.', to: ROUTES.careReferrals },
  { id: 'emergency', icon: 'Siren', title: 'Emergency help', body: 'Call 112, then find an emergency department or emergency obstetric care.', to: ROUTES.emergency },
  { id: 'medicine', icon: 'Pill', title: 'Find a medicine', body: 'See who sells it, the price where shown, and how to reach them.', to: ROUTES.searchProducts },
  { id: 'pharmacy', icon: 'Store', title: 'Find a pharmacy', body: 'Pharmacies listed on CareFind, by place.', to: ROUTES.searchPharmacies },
  { id: 'hospital', icon: 'Hospital', title: 'Hospitals and clinics', body: 'Services, opening hours and directions.', to: ROUTES.searchHospitals },
  { id: 'professional', icon: 'Stethoscope', title: 'Find a professional', body: 'Doctors, pharmacists, nurses and others with a CareFind badge.', to: ROUTES.searchProfessionals },
  { id: 'laboratory', icon: 'FlaskConical', title: 'Laboratory tests', body: 'Laboratories listed on CareFind.', to: ROUTES.searchLaboratories },
  { id: 'book', icon: 'Calendar', title: 'Book an appointment', body: 'Providers that take bookings online.', to: ROUTES.searchBookable },
  { id: 'learn', icon: 'Activity', title: 'Health information', body: 'News and articles, with the author named.', to: ROUTES.news },
  { id: 'community', icon: 'MessageCircle', title: 'Ask the community', body: 'Questions and answers from CareFind members.', to: ROUTES.feed },
]

// ── WHAT CAREFIND CHECKS ─────────────────────────────────────────────────────
// Trust stated as mechanisms and limits. Each line is true of the code today:
//   - professional badges: VerifyProfessional.jsx uploads a licence or
//     certificate to a private bucket and an administrator approves it by hand;
//     there is no direct check with MDCN, PCN or any other regulator.
//   - facilities: `businesses` stores no verification evidence at all.
//   - prices and stock: the seller's own CareHub records, which can lag.
//   - reviews: any signed-in member; no visit or purchase is required.
//   - side effects: SafetyReportPage records a report for CareFind's safety
//     team; it is not a submission to NAFDAC.
export const HOME_TRUST = {
  title: 'What CareFind checks, and what it doesn\u2019t',
  items: [
    {
      icon: 'BadgeCheck',
      title: 'Professional badges',
      body: 'Our team reviews the licence or certificate a professional uploads before a badge appears. We don\u2019t yet confirm it directly with the MDCN, PCN or other councils.',
    },
    {
      icon: 'Building2',
      title: 'Facility listings',
      body: 'Details come from the provider. A listing is not a licence check, so confirm what matters to you with the provider.',
    },
    {
      icon: 'ShoppingBag',
      title: 'Prices and stock',
      body: 'These come from each seller\u2019s own records and can change. Call or message before you travel.',
    },
    {
      icon: 'Star',
      title: 'Reviews',
      body: 'Written by signed-in members, with their name shown. They are opinions, not medical assessments.',
    },
  ],
  sideEffect: {
    title: 'Had a side effect from a medicine?',
    body: 'Tell CareFind\u2019s safety team. To report directly to Nigeria\u2019s regulator, use NAFDAC\u2019s Med Safety app.',
    link: { label: 'Report a side effect', to: ROUTES.reportSideEffect },
  },
}

// ── HOW IT WORKS ─────────────────────────────────────────────────────────────
export const STEPS = [
  {
    id: 'search',
    title: 'Search',
    body:
      'Search a medicine by name, or browse facilities by state and distance. '
      + 'Filters narrow by category, price, sale type and stock.',
  },
  {
    id: 'compare',
    title: 'Compare',
    body:
      'Read ratings with a full star breakdown, browse the services and products a '
      + 'provider actually offers, and check opening hours before you set out.',
  },
  {
    id: 'connect',
    title: 'Connect',
    body:
      'Message on WhatsApp, call, get directions, or book an appointment and pay for '
      + 'it, all from the same profile.',
  },
]

// ── WHAT YOU CAN DO ──────────────────────────────────────────────────────────
// Four capabilities, each pointing at the real surface that performs it.
export const CAPABILITIES = {
  eyebrow: 'What you can do',
  title: 'Ask, discover, connect, book.',
  body:
    'Four things CareFind does today. Each card opens the screen that does the '
    + 'work, no waitlist, no demo.',
  items: [
    {
      id: 'ask',
      icon: 'MessageCircle',
      title: 'Ask',
      body: 'Post a health question and get answers from the CareFind community.',
      to: ROUTES.feed,
    },
    {
      id: 'discover',
      icon: 'Pill',
      title: 'Discover',
      body: 'Search medicines, pharmacies, hospitals, clinics and laboratories near you.',
      to: ROUTES.search,
    },
    {
      id: 'connect',
      icon: 'Phone',
      title: 'Connect',
      body: 'Message on WhatsApp or call a provider directly from their listing.',
      to: ROUTES.searchFacilities,
    },
    {
      id: 'book',
      icon: 'Calendar',
      title: 'Book',
      body: 'Find providers who accept appointments and book a real slot.',
      to: ROUTES.searchBookable,
    },
  ],
}

// ── FINAL CTA ────────────────────────────────────────────────────────────────
export const FINAL_CTA = {
  title: 'Run a healthcare business?',
  body:
    'Pharmacies, hospitals, clinics and laboratories can claim their listing, keep '
    + 'their details and stock up to date through CareHub, and take bookings.',
  // Auth-gated: RequireAuth redirects to /login, which is the correct behaviour
  // — a claim has to be tied to a signed-in account.
  primary: { label: 'List your healthcare business', to: ROUTES.claimBusiness },
  secondary: { label: 'Search for care', to: ROUTES.searchProducts },
}

// ── FOOTER ───────────────────────────────────────────────────────────────────
// Only routes that exist in main.jsx. Support and Legal have no page yet, so
// they appear as plain text rather than links that 404.
export const FOOTER = {
  columns: [
    {
      title: 'Discover',
      links: [
        { label: 'Medicines', to: ROUTES.searchProducts },
        { label: 'Pharmacies', to: ROUTES.searchPharmacies },
        { label: 'Hospitals and clinics', to: ROUTES.searchHospitals },
        { label: 'Laboratories', to: ROUTES.searchLaboratories },
        { label: 'Professionals', to: ROUTES.searchProfessionals },
        { label: 'Online shop', to: ROUTES.search },
      ],
    },
    {
      title: 'For providers',
      links: [
        { label: 'How CareFind works for providers', to: ROUTES.forProviders },
        { label: 'List your business', to: ROUTES.claimBusiness },
        { label: 'Sign in', to: ROUTES.login },
      ],
    },
    {
      title: 'Company',
      links: [
        { label: 'About CareFind', to: ROUTES.about },
        { label: 'Community feed', to: ROUTES.feed },
        { label: 'Health news', to: ROUTES.news },
        { label: 'Report a side effect', to: ROUTES.reportSideEffect },
      ],
    },
    {
      title: 'Not available yet',
      // No page exists for these yet. Rendered as muted text, not links.
      links: [
        { label: 'Help & support', disabled: true },
        { label: 'Privacy policy', disabled: true },
        { label: 'Terms of service', disabled: true },
      ],
    },
  ],
  legal: 'CareFind is the public discovery platform of the CareHub ecosystem.',
}
