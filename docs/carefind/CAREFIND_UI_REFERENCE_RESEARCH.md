# CareFind UI reference research

Appendix to [CAREFIND_PRODUCT_TRANSFORMATION.md](CAREFIND_PRODUCT_TRANSFORMATION.md) (§5). It records which outside
references shaped the CareFind design direction, what each is good for, and what not to copy. The programme document
owns the decisions. This file owns the evidence.

## How this research was done, and its limits

Prepared 2026-12-19 from a cloud development session whose network allows package registries and code hosts only.

- **Direct page access failed for every design and product site.** Dribbble, Behance, Mobbin, Pinterest, Figma
  Community, Awwwards, Land-book, Screenlane, Page Flows, the NHS Service Manual, Nielsen Norman Group, W3C,
  Material Design, Zocdoc, GoodRx, Practo, Doctolib, WellaHealth, Vezeeta and NAFDAC all failed DNS resolution from the
  session. No screenshot in this file was captured, and none is claimed.
- **What was possible:** web search returned result lists with short summaries, including official help pages
  (Zocdoc), the W3C/WebAIM/Deque material on WCAG 2.2, NAFDAC's own directive and pages, and PCN's site. Each entry below
  says whether its evidence is an **official source (via search summary)**, a **secondary source** (review, student
  case study, teardown), or **domain knowledge** (well-established practice, stated as such, to be confirmed).
- **Not inspected at all:** Dribbble, Pinterest, Behance and Mobbin shots and flows; OneHealth, Pharmarun and Doctolib
  flows; One Medical; Healthgrades; WebMD; Land-book; Awwwards. They stay in the "to do" list at the end. The visual
  direction below does **not** rest on them.

Rule kept throughout: no brand, layout, asset or proprietary design system is copied. Only principles are adopted.

## References

| # | Source and URL | Evidence | Studied | What works | Do not copy | Principle adopted | CareFind screen |
|---|---|---|---|---|---|---|---|
| 1 | Zocdoc, "How search works" — https://www.zocdoc.com/about/how-search-works | Official (search summary) | Search ranking and filters | Filters are the patient's real constraints (time of day, specialty, visit type, availability); insurance is chosen up front and results say in-network or not | The insurance-first funnel (Nigeria's HMO cover is far lower); brand yellow slot buttons | Filters must be the decision the patient is making, named in their words; label each result with the fact that decides it | Discover: facility filters (type, "Accepts online booking") |
| 2 | Zocdoc help: "How do I find a doctor who takes my insurance" — https://www.zocdoc.com/patient-help/en/articles/8733187 | Official (search summary) | Insurance matching | Ranking says *why* a result is first; without the input, the label disappears rather than guessing | — | Never show a match label (HMO, in-stock) without data behind it | Facility profile: HMO only "where verified" (§12) |
| 3 | Zocdoc on wrong-fit bookings — https://www.zocdoc.com/blog/facts/wrong-fit-bookings-lead-quality/ | Official (search summary) | Directory difficulty | Cites a 2025 survey: 21% of directory users found their last search difficult, attributed to thin filters and missing details | The statistic itself (US directories) | Measure search success and zero-result searches, not page views | Success metrics (§17) |
| 4 | GoodRx flow, as described by reviews (NerdWallet, The Senior List, Desirability Lab critiques) | Secondary | Medicine search → seller comparison | One decision variable at a time: the same medicine, its price at each nearby pharmacy | Coupons, discount-card model; US price claims | A medicine result is a list of sellers for *that* product, sorted by what the patient asked (near, priced, in stock) | Medicine search and drug profile |
| 5 | Practo usability review (Medium, IndiaNIC) and a student case study | Secondary | Search box, filters, IA | Rotating placeholder naming hospitals, clinics, symptoms, doctors teaches what one box accepts; critics flag booking status as unclear | Practo's density; its symptom search (clinical risk) | One search box that accepts any kind of need, with an explicit hint, routed predictably (searchIntent.js) | Home search |
| 6 | Practo lab search (The Quint) | Secondary | Lab discovery | Labs filtered by proximity, home sample collection, price; accreditation shown | — | Lab listings need home collection, turnaround and accreditation fields before a lab page is worth building | Laboratory discovery (Phase 3) |
| 7 | NN/g search topic: filter categories and values | Official (search summary) | Faceted filters | Filters "appropriate, predictable, free of jargon, prioritized"; a tray overlay for filters on small screens | — | Chips with plain labels ("Hospitals & clinics", not `business_type`); the existing filter sheet stays for secondary filters | Discover filters |
| 8 | NN/g, no-results pages — https://www.nngroup.com/articles/search-no-results-serp/ ; Baymard no-results research | Official (summary) + secondary | Zero-result pages | A no-results page needs a way forward: relax a filter, suggest a broader search, offer help | — | Empty states say what was searched and how to widen it; "Request this product" already exists | Facility and product empty states |
| 9 | NHS Service Manual: health literacy, "How we write", standard for creating health content | Official (search summary) | Content style | Plain English tested with users; content for people who struggle with words and numbers; co-produce content | NHS branding, NHS-specific clinical content | Short sentences, everyday words, no jargon in patient copy; numbers only when they help | All home and discovery copy |
| 10 | W3C, "What's new in WCAG 2.2" (with WebAIM, Deque) | Official (search summary) | New criteria | 2.4.11 Focus Not Obscured (AA), 2.5.8 Target Size Minimum 24×24 (AA), 3.3.8 Accessible Authentication (AA), 3.2.6 Consistent Help (A); 4.1.1 Parsing removed | — | Targets ≥ 44px (exceeds 24); the help entry stays in one place on every page; sticky bars must not cover focus | Design system (§13) |
| 11 | Android "Layouts and navigation patterns"; Compose navigation rail; SAP Fiori M3 guidance | Official (summary) | Navigation bar vs rail | Bar: 3–5 top-level destinations on phones; rail (or drawer) on tablet and desktop | Material visual styling | Five primary destinations at most; a rail or sidebar from tablet up (CareFind already has LeftSidebar) | Information architecture (§7) |
| 12 | NAFDAC Regulatory Directive on the Med Safety App (effective 9 Oct 2025) and NAFDAC PV pages | Official (search summary) | ADR reporting | Med Safety app, e-reporting portal and the paper yellow form are the official channels; the public is encouraged to report | — | CareFind's side-effect flow must never present itself as a NAFDAC report; point people to Med Safety | Home "Had a side effect", safety report (§12) |
| 13 | Pharmacy Council of Nigeria — https://pcn.gov.ng/ | Official (search summary) | Register lookup | "Verify Premises" and "Verify Pharmacist" status checks on the official site; the PCN Act 2022 s.20 requires published lists | — | Pharmacy and pharmacist verification can cite a public PCN check; record *who checked, when, against what* | Verification framework (§12) |
| 14 | MDCN / DataFlow primary-source verification | Official-adjacent (search summary) | Doctor credentials | Search found credential verification for applicants, not a public register lookup | — | Do not promise "MDCN-verified" until a public lookup or agreement exists | Professional badge wording |
| 15 | Baymard, no-results examples (recover with alternatives and support) | Secondary | Recovery patterns | Show support contact on a no-results page, since those users are likely to leave | — | Zero-result and error states keep the search and offer one clear next step | Error state, Try again |
| 16 | Domain knowledge: low-bandwidth design for Android-first markets | Domain knowledge | Performance | Text-first first viewport; no hero photo; lazy below-fold; native controls | — | The home's first viewport loads no image and runs no animation | Home |

## Visual direction this supports

The references agree on calm, task-led screens, not on a style, so the existing CareFind identity stays:

- **Keep the brand.** Teal `#0E6F5A` on the warm off-white `#F7F5EF`, serif display headings, sans-serif body (the tokens in
  `apps/carefind/src/styles/theme.js` and `packages/design-system`). Colour carries state only (amber caution, green
  success, red error), as the theme file already says.
- **Task first, then trust, then story.** A question as the page heading, one search, eight task tiles; the trust limits
  follow; marketing sections come last.
- **One card language.** White card, 1px `--border`, 14px radius, 16px padding, a 40px teal-mist icon tile, title 15/800,
  description 13/1.45. Used for task tiles, trust items and facility chips.
- **No decorative photography in task paths.** Photography moved off the home; profiles use the provider's own image or
  the brand gradient, never a stock photo from another site.

## Still to do (needs network access to the sites)

1. Mobbin and Page Flows: real booking, cancellation and reschedule flows, to design the Phase 4 appointments screen.
2. OneHealth, WellaHealth, Pharmarun, Vezeeta: Nigerian and regional medicine ordering, pharmacy partner presentation, HMO.
3. Dribbble, Behance, Pinterest: visual exploration for the design-system refresh (cards, badges, empty states).
4. NHS Service Manual components (cards, warning callout, care cards) read directly, to confirm the callout pattern.
5. MDCN, MLSCN, NMCN and RRBN public registers: which offer a public lookup a reviewer can cite.
