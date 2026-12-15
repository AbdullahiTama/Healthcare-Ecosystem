import { useState } from 'react'

// The original CareFind logo, the only logo the app shows: the full lockup
// (pin symbol + CAREFIND wordmark), or `variant="mark"` for the symbol alone.
//
// The artwork is the original logo, cropped and given a transparent
// background by scripts/build-logo-assets.py. Its colours, proportions and
// shapes are the original's: it is never recoloured, stretched or redrawn
// here. Size it by height only; the width follows the artwork's own aspect
// ratio and `object-fit: contain` guarantees nothing is cropped or distorted
// if a parent ever constrains the box.
//
// The original inks are the brand green and black, which do not read on the
// dark-green header. `surface="chip"` sets the logo on a tight cream chip
// (the brand's own --bg cream) so every part of it stays legible there
// without changing a colour; `surface="plain"` is for light backgrounds.
//
//   <BrandLogo height={36} />                    cream chip (dark headers)
//   <BrandLogo height={40} surface="plain" />    light headers
//   <BrandLogo variant="mark" height={20} surface="plain" decorative />
//                                                symbol only, next to text
//                                                that already says CareFind
//
// `height` takes a number (px) or any CSS length, e.g. 'clamp(30px, 9vw, 36px)'.

// Pixel size of the master artwork; the 1x/2x/3x files share its ratio.
export const BRAND_LOGO_ASPECT = 1424 / 479
export const BRAND_MARK_ASPECT = 422 / 479

// Height of the logo in the mobile app bars: 28 px on a 320 px phone, 31 px
// at 360, 33.5 px at 390 and 36 px from about 420 px up, so the search field
// beside it keeps room for its hint on the narrowest screens.
export const HEADER_LOGO_HEIGHT = 'clamp(28px, 8.6vw, 36px)'

const srcSet = (stem) => `/brand/${stem}.png 1x, /brand/${stem}@2x.png 2x, /brand/${stem}@3x.png 3x`

const ARTWORK = {
  full: { src: '/brand/carefind-logo.png', srcSet: srcSet('carefind-logo'), aspect: BRAND_LOGO_ASPECT, ratio: '1424 / 479', chipPadding: '3px 9px 3px 6px' },
  mark: { src: '/brand/carefind-mark.png', srcSet: srcSet('carefind-mark'), aspect: BRAND_MARK_ASPECT, ratio: '422 / 479', chipPadding: '3px 6px' },
}

// Cream chip: the logo is the content; padding is just enough to keep the
// pin's outline off the chip edge.
const CHIP = {
  background: '#F7F5EF',
  borderRadius: 999,
  boxShadow: '0 1px 3px rgba(0,0,0,0.18)',
}

// If the image cannot load (offline, blocked), the name stays readable in the
// wordmark's own colours rather than showing a broken-image icon. The symbol
// alone has no text form, so it keeps its space and its name, and shows
// nothing (never a substitute icon).
function Fallback({ cssHeight, variant, decorative }) {
  if (variant === 'mark') {
    return <span {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': 'CareFind' })} style={{ display: 'inline-block', height: cssHeight, aspectRatio: ARTWORK.mark.ratio }} />
  }
  return (
    <span
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': 'CareFind' })}
      style={{
        display: 'inline-flex', alignItems: 'center', height: cssHeight,
        fontWeight: 900, letterSpacing: '0.02em', fontSize: `calc(${cssHeight} * 0.42)`, lineHeight: 1,
      }}
    >
      <span aria-hidden="true" style={{ color: '#010005' }}>CARE</span>
      <span aria-hidden="true" style={{ color: '#00644D' }}>FIND</span>
    </span>
  )
}

function BrandLogo({ height = 36, surface = 'chip', variant = 'full', decorative = false, style = {} }) {
  const [failed, setFailed] = useState(false)
  const art = ARTWORK[variant] || ARTWORK.full
  const cssHeight = typeof height === 'number' ? `${height}px` : height
  // Intrinsic size for layout before the image loads (no shift); the CSS
  // below is what actually sizes it.
  const nominal = typeof height === 'number' ? height : 36

  return (
    <span
      data-brand-logo={surface}
      data-brand-variant={variant}
      style={{
        display: 'inline-flex', alignItems: 'center', flexShrink: 0, lineHeight: 0,
        // A flex-column parent would otherwise stretch the box (and a chip's
        // background) to its full width.
        width: 'fit-content', boxSizing: 'content-box',
        ...(surface === 'chip' ? { ...CHIP, padding: art.chipPadding } : null),
        ...style,
      }}
    >
      {failed ? <Fallback cssHeight={cssHeight} variant={variant} decorative={decorative} /> : (
      <img
        src={art.src}
        srcSet={art.srcSet}
        // Decorative: beside text that already names CareFind, so screen
        // readers would hear the name twice.
        alt={decorative ? '' : 'CareFind'}
        width={Math.round(nominal * art.aspect)}
        height={nominal}
        decoding="async"
        draggable={false}
        onError={() => setFailed(true)}
        style={{
          display: 'block', height: cssHeight, width: 'auto',
          aspectRatio: art.ratio, maxWidth: '100%', objectFit: 'contain',
        }}
      />
      )}
    </span>
  )
}

export default BrandLogo
