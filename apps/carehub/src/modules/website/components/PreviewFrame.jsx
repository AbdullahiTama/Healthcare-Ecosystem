// The website preview, drawn inside an iframe so it is laid out at the device's width: viewport units, wrapping grids
// and font sizes behave as they will on a phone, a tablet or a desktop, and the builder's own styles cannot leak into
// the site. The site is rendered by React through a portal into the frame's document, so it is the same
// WebsiteRenderer and the same content the public site uses (CareFind renders the published copy with it).
//
// The frame's document gets the two global rules CareFind's public site applies (no body margin, border-box sizing),
// so spacing matches. Nothing is loaded into the frame from the network.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const BASE_CSS = 'html,body{margin:0;padding:0;background:#fff}*,*::before,*::after{box-sizing:border-box}body{-webkit-font-smoothing:antialiased}'
// A blank frame has no doctype, so browsers lay it out in quirks mode; the public site is a standards-mode page, so the
// frame starts from one too (line heights, table and percentage-height rules then match the published site).
const BLANK = '<!DOCTYPE html><html lang="en"><head></head><body></body></html>'

export default function PreviewFrame({ title, width = '100%', height = 640, onDocument, children }) {
  const ref = useRef(null)
  const [body, setBody] = useState(null)

  useEffect(() => {
    const frame = ref.current
    if (!frame) return undefined
    // Some browsers replace the frame's first blank document when it finishes loading, so set it up now and again on
    // load; the portal follows the body it is given.
    const setup = () => {
      const doc = frame.contentDocument
      if (!doc?.body) return
      doc.documentElement.lang = 'en'
      if (!doc.getElementById('preview-base')) {
        const style = doc.createElement('style')
        style.id = 'preview-base'
        style.textContent = BASE_CSS
        doc.head.appendChild(style)
      }
      setBody(doc.body)
      onDocument?.(doc)
    }
    setup()
    frame.addEventListener('load', setup)
    return () => frame.removeEventListener('load', setup)
  }, [onDocument])

  return (
    <>
      <iframe ref={ref} title={title} srcDoc={BLANK} style={{ display: 'block', width, height, maxWidth: '100%', border: 0, background: '#fff' }} />
      {body && createPortal(children, body)}
    </>
  )
}
