// A website preview with a device switch (desktop, tablet, mobile) and a list of the page's sections to jump to. Used
// by the builder's Preview tab and by the template gallery, so both show the site the same way. Ordering and
// enquiries are always off here (ctx.mode 'preview'): a preview can never create an order or an enquiry.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Monitor, Tablet, Smartphone } from 'lucide-react'
import { WebsiteRenderer } from '@care-ecosystem/shared-website'
import { theme } from '../../../styles/theme'
import PreviewFrame from './PreviewFrame'

export const DEVICES = [
  { key: 'desktop', label: 'Desktop', icon: Monitor, width: '100%' },
  { key: 'tablet', label: 'Tablet', icon: Tablet, width: 768 },
  { key: 'mobile', label: 'Mobile', icon: Smartphone, width: 390 },
]

// Desktop is drawn in the space there is; where that is narrower than a laptop (a phone, a small window), the page is
// laid out at a desktop width and scaled down, so "Desktop" never quietly shows the phone layout.
const DESKTOP_MIN = 1024
const DESKTOP_WIDTH = 1280

const { border, gray600, tealDeep, tealMist, textDark } = theme

// The width the site is laid out at and the scale that fits it into the space there is. Without a measured width
// (first paint, or no ResizeObserver) the frame keeps the old behaviour: the device's width, capped at the space.
export function previewFit(deviceWidth, available) {
  if (!available) return { layoutWidth: null, scale: 1 }
  const layoutWidth = typeof deviceWidth === 'number' ? deviceWidth : (available < DESKTOP_MIN ? DESKTOP_WIDTH : null)
  if (!layoutWidth || available >= layoutWidth) return { layoutWidth, scale: 1 }
  return { layoutWidth, scale: available / layoutWidth }
}

// The sections the rendered page actually has, in order, named by their headings.
function sectionsIn(doc) {
  if (!doc) return []
  const found = [...doc.querySelectorAll('main section')].map((el, i) => {
    const heading = el.getAttribute('aria-labelledby') ? doc.getElementById(el.getAttribute('aria-labelledby')) : null
    const label = (i === 0 ? 'Top' : heading?.textContent || el.getAttribute('aria-label') || '').trim()
    return label ? { key: `${i}-${label}`, label, el } : null
  }).filter(Boolean)
  const contact = doc.querySelector('footer')
  return contact ? [...found, { key: 'footer', label: 'Footer', el: contact }] : found
}

export default function SitePreview({ title, template, content, business, catalogue, ctx = {}, height = 'min(72vh, 900px)', device, onDeviceChange, toolbarExtra }) {
  const [ownDevice, setOwnDevice] = useState('desktop')
  const current = device || ownDevice
  const setDevice = onDeviceChange || setOwnDevice
  const [doc, setDoc] = useState(null)
  const [sections, setSections] = useState([])
  const onDocument = useCallback((d) => setDoc(d), [])

  // Re-read the section list whenever what is drawn changes (another template, other content, another width).
  useEffect(() => { setSections(sectionsIn(doc)) }, [doc, template, content, current])

  const width = DEVICES.find((d) => d.key === current)?.width || '100%'
  const jump = (el) => el?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })

  // The space the frame has, measured, so a device wider than it is laid out at its own width and scaled to fit.
  const stageRef = useRef(null)
  const [available, setAvailable] = useState(null)
  useEffect(() => {
    const el = stageRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(([entry]) => setAvailable(Math.floor(entry.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const { layoutWidth, scale } = previewFit(width, available)
  const scaled = scale < 1
  const deviceBox = { boxShadow: current === 'desktop' ? 'none' : theme.elevation[2], borderRadius: current === 'desktop' ? theme.radius.md : theme.radius.lg, overflow: 'hidden', background: 'white' }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: theme.space[6], minHeight: 0, flex: 1 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: theme.space[6], alignItems: 'center', justifyContent: 'space-between' }}>
        <div role='group' aria-label='Preview width' style={{ display: 'inline-flex', border: `1px solid ${border}`, borderRadius: theme.radius.sm, overflow: 'hidden', background: 'white' }}>
          {DEVICES.map(({ key, label, icon: Icon, width: w }) => {
            const on = current === key
            return (
              <button key={key} type='button' aria-pressed={on} onClick={() => setDevice(key)} title={typeof w === 'number' ? `${label} (${w} px)` : label}
                style={{ display: 'inline-flex', alignItems: 'center', gap: theme.space[3], minHeight: theme.button.height.sm, padding: `0 ${theme.space[6]}px`, border: 'none', borderRight: key === 'mobile' ? 'none' : `1px solid ${border}`,
                  background: on ? tealMist : 'white', color: on ? tealDeep : gray600, fontWeight: on ? 700 : 600, fontSize: theme.type.bodySm.size, cursor: 'pointer', fontFamily: theme.fontFamily }}>
                <Icon size={15} aria-hidden='true' /> {label}
              </button>
            )
          })}
        </div>
        {sections.length > 1 && (
          <nav aria-label='Jump to a section' style={{ display: 'flex', gap: theme.space[2], overflowX: 'auto', maxWidth: '100%', alignItems: 'center' }}>
            <span style={{ fontSize: theme.type.caption.size, fontWeight: 700, color: gray600, textTransform: 'uppercase', letterSpacing: '0.04em', flex: 'none' }}>Sections</span>
            {sections.map((s) => (
              <button key={s.key} type='button' onClick={() => jump(s.el)}
                style={{ flex: 'none', minHeight: 32, padding: `0 ${theme.space[5]}px`, borderRadius: theme.radius.full, border: `1px solid ${border}`, background: 'white', color: textDark, fontSize: theme.type.bodySm.size, cursor: 'pointer', fontFamily: theme.fontFamily }}>
                {s.label}
              </button>
            ))}
          </nav>
        )}
        {toolbarExtra}
      </div>
      {scaled && (
        <p data-testid='preview-scale' style={{ margin: 0, fontSize: theme.type.caption.size, color: gray600 }}>
          Shown {layoutWidth} px wide at {Math.round(scale * 100)}% to fit this screen.
        </p>
      )}
      <div ref={stageRef} style={{ flex: 1, minHeight: 0, display: 'flex', justifyContent: 'center', background: theme.gray100, border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: current === 'desktop' ? 0 : theme.space[8], overflow: 'auto' }}>
        {/* One tree whether scaled or not, so crossing the width never reloads the frame. */}
        {/* Scaled: the box takes the height asked for, and the frame inside is that height ÷ scale, drawn at scale. */}
        <div style={{ ...deviceBox, ...(scaled
          ? { width: Math.floor(layoutWidth * scale), height, flex: 'none' }
          : { width: layoutWidth || width, maxWidth: '100%', flex: current === 'desktop' ? 1 : 'none' }) }}>
          <div style={scaled ? { width: layoutWidth, height: `${100 / scale}%`, transform: `scale(${scale})`, transformOrigin: '0 0' } : { height: '100%' }}>
            <PreviewFrame title={title} width='100%' height={scaled ? '100%' : height} onDocument={onDocument}>
              <WebsiteRenderer template={template} content={content} business={business} catalogue={catalogue} reviews={null} ctx={{ ...ctx, mode: 'preview' }} />
            </PreviewFrame>
          </div>
        </div>
      </div>
    </div>
  )
}
