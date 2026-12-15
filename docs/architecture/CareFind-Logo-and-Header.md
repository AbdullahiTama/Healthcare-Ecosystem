# CareFind logo and header (platform update item 17, Part G)

Status: built 2026-12-15. No database change. CODE_AUDIT A118.

## 1. Requirement

Use the original CareFind logo in the header: crop away the white space, give it a transparent background, show the whole
symbol and the CAREFIND wordmark clearly, and make it more visible. Keep its symbol, proportions and colours. Do not crop,
stretch, distort, redesign or replace any part of it. Size it with `object-fit: contain`, responsively on phone and web,
with balanced spacing and no overlap: **logo | provider search | notifications | profile**. Keep the green-and-cream
interface.

## 2. What was there (root causes)

| Finding | Evidence |
| --- | --- |
| The header did not show the original logo. `Logo.jsx` is a redrawn SVG pin plus the word "CareFind" set in the app font, white, spaced 0.16em. It is not the original artwork: the original has a stethoscope pin and a heavy black **CARE** with green **FIND**. | `src/modules/social-feed/Logo.jsx`; original in `public/logo-full.png` |
| The pin was almost invisible. It is drawn in the brand green (#0E6F5A) on the header gradient that starts at the same green, so only the white face showed. | Before screenshots, phones 320–430 px |
| No usable original asset. `logo-full.png` (1585×550) and the other PNGs are RGB on white with wide margins. `logo-full.svg`, `logo-wordmark.svg` and `favicon.svg` are the same 1.5 KB file: the redrawn mark only, without the wordmark. | `public/` |
| The original inks cannot sit directly on the dark header. The original is #00644D green and #010005 black. On the header (#0E6F5A → #0B4A3E), FIND and the pin outline measure 1.2–1.4:1 and CARE 2.1–3.4:1 (WCAG needs 3:1 for a logo-sized graphic). On the cream chip they measure 6.6:1 and 19.2:1. | Composite check |
| The feed search was clipped to "Se" on a 320 px phone and "Search \|" at 360 px. | Before screenshots |

## 3. Decisions

1. **The original artwork, processed rather than redrawn.** `scripts/build-logo-assets.py` builds every file from
   `public/logo-full.png`:
   - The symbol and the wordmark keep their original positions, so the proportions and the gap between them are the
     original's. The canvas is trimmed to the artwork, with no margin.
   - The **"connecting you to" banner is left out**, as the requirement asks for "the logo symbol and CAREFIND wordmark".
     Its small pin reaches up beside the C, so whole shapes that cross into the banner are dropped; no letter is cut.
   - The background becomes transparent: white outside the pin and inside letter counters (A, R, D).
   - White the artwork paints *inside* the pin stays opaque white: the face behind the person and the outline round the
     stethoscope.
   - Edge pixels are un-blended from white. Every fully opaque pixel keeps its original RGB bit for bit, so nothing is
     recoloured.
   - Output is `public/brand/carefind-logo{,@2x,@3x}.png` (48, 96 and 144 px tall; 1424:479) plus a full-resolution
     master. The app shows the logo at 28–44 px, so 1x/2x/3x keep it sharp on every screen density.
   - PNG rather than SVG, because there is no vector source of the original. Tracing one would be a redraw, which the
     requirement rules out.
2. **A cream chip on the dark-green header.** The colours may not change, and they do not read on dark green (see §2).
   The logo therefore sits on a tight pill in the brand's own cream (#F7F5EF, the app's `--bg`):
   - padding is 3 px above and below and 6–9 px at the sides;
   - every ink keeps its original contrast;
   - it keeps the green-and-cream identity.

   On light surfaces (the desktop and tablet header) it is shown plain, with no chip.
3. **One component, sized by height.** `BrandLogo` (src/components/BrandLogo.jsx):
   - The `<img>` has `srcSet` 1x/2x/3x, `height` set, `width: auto`, `aspect-ratio: 1424 / 479` and
     `object-fit: contain`. It can never be stretched or cropped.
   - Width and height attributes reserve its box before it loads, so there is no layout shift.
   - Alt text is "CareFind". The header links are named "CareFind home".
   - If the image fails to load, the component shows CARE / FIND as text in the two original inks, not a broken-image
     icon.
4. **Responsive sizes.**
   - Phone app bars: `clamp(28px, 8.6vw, 36px)`, which is 28 px at 320, 31 at 360, 33.5 at 390, and 36 from about
     420 px.
   - Desktop/tablet header: 44 px tall in its 64 px bar, leaving 10 px above and below.
   - The feed search hint is "Search" below 420 px and "Search providers" above. Its accessible name is always
     "Search providers, pharmacies".
   - Row gap is 8 px. The search column has `min-width: 0`, so it shrinks rather than push the icons.
5. **Scope.**
   - Changed: the feed app bar (logo | search | notifications | profile), the marketplace app bar (logo | cart | profile),
     and the desktop/tablet header (logo | search | notifications | account).
   - The marketplace page keeps its own search card directly under the header, and its cart button, as before.
   - Follow-up, same day: **every other page now shows the original too**, and the redrawn `Logo.jsx` is deleted, so
     the app has one logo. See §6.

## 4. Security and privacy

- Static images served from the app's own origin. No new request to any other host, no user data, no database change.
- No change to authentication or permissions. The links keep their existing targets: /feed, / and /notifications, plus
  /profile, or /login when signed out.

## 5. As built

| File | Change |
| --- | --- |
| `apps/carefind/scripts/build-logo-assets.py` | Builds the transparent, trimmed assets from the original (Pillow, numpy, scipy). |
| `apps/carefind/public/brand/*` | `carefind-logo.png` (143×48), `@2x` (285×96), `@3x` (428×144), `carefind-logo-master.png` (1424×479); `carefind-mark.png` (28×32), `@2x`, `@3x` (the symbol alone, 422:479). All RGBA. |
| `src/components/BrandLogo.jsx` | The component, `HEADER_LOGO_HEIGHT`, `BRAND_LOGO_ASPECT` and `BRAND_MARK_ASPECT`. |
| `src/modules/social-feed/Feed.jsx` | App bar: `BrandLogo` linked to /feed, 8 px gaps, search `minWidth: 0`, width-aware hint, accessible name. |
| `src/modules/healthcare-discovery/Search.jsx` | App bar: `BrandLogo`. |
| `src/components/layout/DesktopHeader.jsx` | `BrandLogo` plain, 44 px. |

### Tests

- `BrandLogo.test.jsx`, 13 tests:
  - sources and srcset;
  - height-only sizing with `object-fit: contain`;
  - intrinsic size at the artwork's ratio;
  - chip and plain;
  - a CSS-length height;
  - the fallback in the original inks;
  - each asset is RGBA and keeps the master's ratio;
  - 1x, 2x and 3x heights.
- `Feed.test.jsx`, 2 tests:
  - the bar's order is logo | search | notifications | profile, and the logo links home on its chip;
  - the hint is short at 320 px and the accessible name is kept.

  Mutation check: with the hint fixed to "Search providers", the second test fails.

### Browser check (Chromium, device scale 2)

| Width | Logo box (chip) | Logo image | Search | Notifications / cart | Profile | Overlap / overflow |
| --- | --- | --- | --- | --- | --- | --- |
| 320 | x 16–114, 34 tall | 83×28 | 122–220 ("Search") | 228–262 | 270–304 | none / none |
| 360 | 16–123 | 92×31 | 131–260 ("Search") | 268–302 | 310–344 | none / none |
| 390 | 16–131 | 100×34 | 139–290 ("Search") | 298–332 | 340–374 | none / none |
| 430 | 16–138 | 107×36 | 146–330 ("Search providers") | 338–372 | 380–414 | none / none |
| 768 | plain, 131×44 | — | 179–636 | 660–700 | 708–744 | none / none |
| 1280 | plain, 131×44 | — | 403–923 | 1172–1212 | 1220–1256 | none / none |

- The browser chose `carefind-logo@2x.png` at device scale 2, so srcset works.
- Before, the pin was barely visible on the header, and the search showed "Se" at 320 px and "Search |" at 360 px.
- Not tested here:
  - Real iOS Safari and Android devices (no WebKit in this environment).
  - The marketplace page and the feed while signed in. The header layout is the same, with the avatar in place of the
    sign-in avatar.

## 6. Follow-up: the original logo on every page (2026-12-15)

**Why.** The rest of the app still showed the redrawn SVG pin with a typed "CareFind". The requirement says not to
substitute another icon for the original. It also hid a bug: on desktop, the verify-email and reset-password pages drew
`<Logo size={30} />` with its default white wordmark on the cream page, so the name was invisible.

**What changed.**

- The build script also writes the symbol alone (`carefind-mark{,@2x,@3x}.png`, 32/64/96 px), cut from the same
  processed artwork. The full-logo files it writes are byte-for-byte the same as before.
- `BrandLogo` takes:
  - `variant="mark"` for the symbol;
  - `decorative`, which gives `alt=""` next to text that already says CareFind, so screen readers don't hear it twice.

  If the symbol image fails, the component keeps its space and name and shows nothing, never a substitute icon.
- The wrapper is `width: fit-content`, so a flex-column parent cannot stretch it. Before this, the box on desktop
  sign-in was 518 px wide.
- Every call site uses `BrandLogo`. Dark backgrounds get the cream chip; light ones get the plain logo. The full logo
  is about 1.25× the old size, because the original's pin spans its full height.

| Page | Before | Now |
| --- | --- | --- |
| Landing nav (over the hero photo) | redrawn, white text | chip, 32 px |
| Landing footer | redrawn; symbol in the copyright line | plain 30 px; symbol 18 px, decorative |
| About nav | redrawn, white or navy text by scroll | chip over the hero, plain once scrolled or on phones, 30 px |
| About footer | redrawn symbol | symbol 20 px, decorative |
| Sign-in (phone and desktop panels) | redrawn, navy text | plain 32 / 40 px |
| Reset password, verify email: phone header (dark green) | redrawn, white text | chip 32 px |
| Reset password, verify email: desktop card (cream) | **white text on cream (invisible)** | plain 38 px |
| Link expired, 404 | redrawn, navy text | plain 40 px |
| Admin sidebar | redrawn; symbol when collapsed | plain 32 px; symbol 28 px when collapsed |

**Checked.**

- `BrandLogo.test.jsx` has 19 tests. The new ones cover: the symbol and its ratio; decorative use hidden from screen
  readers; no substitute icon when the image fails; the symbol files are RGBA and keep their ratio.
- Account, marketing, admin and component tests pass. The stale `Logo` mock in `BackgroundRoutes.test.jsx` is removed.
- In Chromium at 390 and 1280 px, every logo on `/`, `/about`, `/login`, `/reset-password`, `/verify-email`,
  `/link-expired` and a 404 page loaded from `/brand/`, at the sizes in the table.
- The admin sidebar needs an admin session, so it was not screenshotted. Its markup is the same component.

