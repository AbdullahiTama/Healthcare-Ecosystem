import { useRef, useEffect, useImperativeHandle, forwardRef } from 'react'
import { theme } from '../../styles/theme'

// Touch/mouse signature canvas. Parent controls it through the ref:
//   const pad = useRef(null)
//   pad.current?.getDataUrl()   → PNG data URL ('' if nothing was drawn)
//   pad.current?.clear()        → wipe the canvas
// or as a controlled field (Clinical Care drafts): `value` is a PNG data URL drawn onto the canvas when the pad
// mounts (a restored draft shows its signature), and `onChange(dataUrl)` is called at the end of every stroke and
// with '' on Clear, so the signature is saved with the draft as it is drawn.
// White background is painted in so the PNG stays small and printable.
// `clearLabel`: the Clear button's words where "Clear" alone would be unclear in its form (the POS recipient details).
const SignaturePad = forwardRef(function SignaturePad({ label = 'Signature', height = 150, onInput, value = '', onChange, clearLabel = 'Clear' }, ref) {
  const canvasRef = useRef(null)
  const drawing = useRef(false)
  const last = useRef(null)
  // Whether anything was drawn. The canvas is painted white, so its pixels cannot tell a blank pad from a signed one.
  const inked = useRef(false)
  const stroked = useRef(false)

  function clear() {
    const c = canvasRef.current
    if (!c) return
    const ctx = c.getContext('2d')
    if (ctx) {
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, c.width, c.height)
    }
    inked.current = false
    onInput?.()
    onChange?.('')
  }

  function getDataUrl() {
    const c = canvasRef.current
    if (!c || !inked.current) return ''
    return c.toDataURL('image/png')
  }

  useImperativeHandle(ref, () => ({ clear, getDataUrl }))

  useEffect(() => {
    const c = canvasRef.current
    // A browser can refuse a drawing context (too many canvases, a lost GPU context): the pad then stays blank
    // rather than breaking the form around it.
    const ctx = c?.getContext('2d')
    if (!ctx) return
    ctx.lineWidth = 2.2
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = theme.navy
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, c.width, c.height)
    // A signature already on the draft is drawn back so it shows, and new strokes add to it.
    if (value && typeof Image !== 'undefined') {
      const img = new Image()
      img.onload = () => { ctx.drawImage(img, 0, 0, c.width, c.height); inked.current = true }
      img.src = value
      inked.current = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function pos(e) {
    const c = canvasRef.current
    const rect = c.getBoundingClientRect()
    const t = e.touches ? e.touches[0] : e
    return {
      x: (t.clientX - rect.left) * (c.width / rect.width),
      y: (t.clientY - rect.top) * (c.height / rect.height),
    }
  }

  function start(e) {
    e.preventDefault()
    drawing.current = true
    last.current = pos(e)
  }

  function move(e) {
    if (!drawing.current) return
    e.preventDefault()
    const p = pos(e)
    const ctx = canvasRef.current?.getContext('2d')
    if (!ctx) return
    ctx.beginPath()
    ctx.moveTo(last.current.x, last.current.y)
    ctx.lineTo(p.x, p.y)
    ctx.stroke()
    last.current = p
    inked.current = true
    stroked.current = true
  }

  function end() {
    drawing.current = false
    if (stroked.current) {
      stroked.current = false
      onChange?.(getDataUrl())
    }
  }

  return (
    <div>
      <div style={{ fontSize: '12px', fontWeight: '700', color: theme.gray600, marginBottom: '6px' }}>{label}</div>
      <div style={{ border: `1px solid ${theme.border}`, borderRadius: theme.radius.md, overflow: 'hidden', position: 'relative', background: theme.cardBg }}>
        <canvas
          ref={canvasRef}
          width={560}
          height={Math.max(120, height * 2)}
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={end}
          onPointerLeave={end}
          aria-label={label}
          style={{ width: '100%', height, display: 'block', touchAction: 'none', cursor: 'crosshair' }}
        />
      </div>
      <button
        type="button"
        onClick={clear}
        style={{ marginTop: 6, padding: '6px 12px', borderRadius: theme.radius.sm, border: `1px solid ${theme.border}`, background: theme.cardBg, color: theme.gray600, fontSize: 11.5, fontWeight: 700, cursor: 'pointer' }}
      >
        {clearLabel}
      </button>
    </div>
  )
})

export default SignaturePad
