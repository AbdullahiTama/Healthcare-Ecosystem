import { useState } from 'react'

// The original CareFind logo (pin symbol + CAREFIND wordmark) for headers.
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
//
// `height` takes a number (px) or any CSS length, e.g. 'clamp(30px, 9vw, 36px)'.

// Pixel size of the master artwork; the 1x/2x/3x files share its ratio.
export const BRAND_LOGO_ASPECT = 1424 / 479

// Height of the logo in the mobile app bars: 28 px on a 320 px phone, 31 px
// at 360, 33.5 px at 390 and 36 px from about 420 px up, so the search field
// beside it keeps room for its hint on the narrowest screens.
export const HEADER_LOGO_HEIGHT = 'clamp(28px, 8.6vw, 36px)'

const SRC = '/brand/carefind-logo.png'
const SRC_SET = '/brand/carefind-logo.png 1x, /brand/carefind-logo@2x.png 2x, /brand/carefind-logo@3x.png 3x'

// Cream chip: the logo is the content; padding is just enough to keep the
// pin's outline off the chip edge.
const CHIP = {
  background: '#F7F5EF',
  padding: '3px 9px 3px 6px',
  borderRadius: 999,
  boxShadow: '0 1px 3px rgba(0,0,0,0.18)',
}

// If the image cannot load (offline, blocked), the name stays readable in the
// wordmark's own colours rather than showing a broken-image icon.
function Fallback({ cssHeight }) {
  return (
    <span
      role="img"
      aria-label="CareFind"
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

function BrandLogo({ height = 36, surface = 'chip', style = {} }) {
  const [failed, setFailed] = useState(false)
  const cssHeight = typeof height === 'number' ? `${height}px` : height
  // Intrinsic size for layout before the image loads (no shift); the CSS
  // below is what actually sizes it.
  const nominal = typeof height === 'number' ? height : 36

  return (
    <span
      data-brand-logo={surface}
      style={{
        display: 'inline-flex', alignItems: 'center', flexShrink: 0, lineHeight: 0,
        boxSizing: 'content-box',
        ...(surface === 'chip' ? CHIP : null),
        ...style,
      }}
    >
      {failed ? <Fallback cssHeight={cssHeight} /> : (
      <img
        src={SRC}
        srcSet={SRC_SET}
        alt="CareFind"
        width={Math.round(nominal * BRAND_LOGO_ASPECT)}
        height={nominal}
        decoding="async"
        draggable={false}
        onError={() => setFailed(true)}
        style={{
          display: 'block', height: cssHeight, width: 'auto',
          aspectRatio: '1424 / 479', maxWidth: '100%', objectFit: 'contain',
        }}
      />
      )}
    </span>
  )
}

export default BrandLogo
