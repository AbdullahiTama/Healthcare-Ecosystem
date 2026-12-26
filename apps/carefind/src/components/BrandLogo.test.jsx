import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { render, screen, fireEvent } from '@testing-library/react'
import BrandLogo, { BRAND_LOGO_ASPECT, BRAND_MARK_ASPECT, HEADER_LOGO_HEIGHT } from './BrandLogo.jsx'

// Vitest runs from apps/carefind (jsdom gives import.meta.url no file: scheme).
const BRAND_DIR = resolve(process.cwd(), 'public/brand') + '/'

// Width, height and colour type straight from a PNG's IHDR chunk.
function pngHeader(file) {
  const bytes = readFileSync(BRAND_DIR + file)
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), colourType: bytes[25] }
}

describe('BrandLogo', () => {
  it('shows the original artwork with 1x/2x/3x sources, sized by height and never distorted', () => {
    render(<BrandLogo height={36} />)
    const img = screen.getByRole('img', { name: 'CareFind' })
    expect(img.tagName).toBe('IMG')
    expect(img.getAttribute('src')).toBe('/brand/carefind-logo.png')
    expect(img.getAttribute('srcset')).toBe(
      '/brand/carefind-logo.png 1x, /brand/carefind-logo@2x.png 2x, /brand/carefind-logo@3x.png 3x',
    )
    expect(img.style.height).toBe('36px')
    expect(img.style.width).toBe('auto')
    expect(img.style.objectFit).toBe('contain')
    // Intrinsic size reserves the box before load, at the artwork's ratio.
    expect(img.getAttribute('width')).toBe(String(Math.round(36 * BRAND_LOGO_ASPECT)))
    expect(img.getAttribute('height')).toBe('36')
  })

  it('sits on the cream chip by default and on nothing when plain', () => {
    const { container, rerender } = render(<BrandLogo />)
    const chip = container.querySelector('[data-brand-logo]')
    expect(chip.dataset.brandLogo).toBe('chip')
    expect(chip.style.background).toMatch(/247, 245, 239|#f7f5ef/i)

    rerender(<BrandLogo surface="plain" height={44} />)
    const plain = container.querySelector('[data-brand-logo]')
    expect(plain.dataset.brandLogo).toBe('plain')
    expect(plain.style.background).toBe('')
    expect(screen.getByRole('img', { name: 'CareFind' }).style.height).toBe('44px')
  })

  it('takes a CSS length for responsive headers', () => {
    // Read from the markup: jsdom's style object drops clamp(), which browsers support.
    const img = renderToStaticMarkup(<BrandLogo height={HEADER_LOGO_HEIGHT} />).match(/<img[^>]*>/)[0]
    expect(img).toContain(`height:${HEADER_LOGO_HEIGHT}`)
  })

  it('keeps the name readable, in the wordmark colours, if the image fails to load', () => {
    render(<BrandLogo />)
    fireEvent.error(screen.getByRole('img', { name: 'CareFind' }))
    const fallback = screen.getByRole('img', { name: 'CareFind' })
    expect(fallback.tagName).toBe('SPAN')
    expect(fallback.textContent).toBe('CAREFIND')
    expect(screen.getByText('CARE').style.color).toMatch(/1, 0, 5|#010005/i)
    expect(screen.getByText('FIND').style.color).toMatch(/0, 100, 77|#00644d/i)
  })
})

describe('BrandLogo symbol alone', () => {
  it('shows the original symbol at its own ratio', () => {
    const { container } = render(<BrandLogo variant="mark" height={28} surface="plain" />)
    const img = screen.getByRole('img', { name: 'CareFind' })
    expect(img.getAttribute('src')).toBe('/brand/carefind-mark.png')
    expect(img.getAttribute('srcset')).toBe(
      '/brand/carefind-mark.png 1x, /brand/carefind-mark@2x.png 2x, /brand/carefind-mark@3x.png 3x',
    )
    expect(img.getAttribute('width')).toBe(String(Math.round(28 * BRAND_MARK_ASPECT)))
    expect(img.style.objectFit).toBe('contain')
    expect(container.querySelector('[data-brand-variant="mark"]')).not.toBeNull()
  })

  it('is hidden from screen readers when decorative (the text beside it names CareFind)', () => {
    const { container } = render(<p><BrandLogo variant="mark" height={18} surface="plain" decorative /> © 2026 CareFind</p>)
    expect(screen.queryByRole('img')).toBeNull()
    expect(container.querySelector('img').getAttribute('alt')).toBe('')
  })

  it('shows no substitute icon if the symbol fails to load', () => {
    const { container } = render(<BrandLogo variant="mark" height={20} surface="plain" />)
    fireEvent.error(container.querySelector('img'))
    expect(container.querySelector('img')).toBeNull()
    const placeholder = screen.getByRole('img', { name: 'CareFind' })
    expect(placeholder.textContent).toBe('')
    expect(placeholder.querySelector('svg')).toBeNull()
  })
})

describe('brand logo assets', () => {
  const files = ['carefind-logo-master.png', 'carefind-logo.png', 'carefind-logo@2x.png', 'carefind-logo@3x.png']

  it.each(files)('%s is RGBA (transparent background)', (file) => {
    expect(pngHeader(file).colourType).toBe(6)
  })

  it.each(files)('%s keeps the master aspect ratio (no stretch)', (file) => {
    const { width, height } = pngHeader(file)
    // Rounding to whole pixels at 48 px tall moves the ratio by at most 1/48.
    expect(Math.abs(width / height - BRAND_LOGO_ASPECT)).toBeLessThan(1 / 40)
  })

  const marks = ['carefind-mark.png', 'carefind-mark@2x.png', 'carefind-mark@3x.png']
  it.each(marks)('%s is RGBA and keeps the symbol ratio', (file) => {
    const { width, height, colourType } = pngHeader(file)
    expect(colourType).toBe(6)
    expect(Math.abs(width / height - BRAND_MARK_ASPECT)).toBeLessThan(1 / 30)
  })

  it('ships 1x, 2x and 3x at 48, 96 and 144 px tall', () => {
    expect(pngHeader('carefind-logo.png').height).toBe(48)
    expect(pngHeader('carefind-logo@2x.png').height).toBe(96)
    expect(pngHeader('carefind-logo@3x.png').height).toBe(144)
  })
})
