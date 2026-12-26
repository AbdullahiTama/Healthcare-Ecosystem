import { useState, useRef, useEffect, useCallback } from 'react'
import { theme } from '../../styles/theme'
import { useT, useText } from '../../i18n/LanguageContext.jsx'

// ─────────────────────────────────────────────
//  Drawing Canvas Block
// ─────────────────────────────────────────────
export default function DrawingBlock({ block, onChange, onDelete, readOnly }) {
  const t = useT()
  const text = useText()
  const canvasRef = useRef(null)
  const containerRef = useRef(null)
  const [tool, setTool] = useState('pen')
  const [penColor, setPenColor] = useState('#0f172a')
  const [penSize, setPenSize] = useState(3)
  const [isDrawing, setIsDrawing] = useState(false)
  const [history, setHistory] = useState([block.strokes || []])
  const [historyIdx, setHistoryIdx] = useState(0)
  const [labels, setLabels] = useState(block.labels || [])
  const [draggingLabel, setDraggingLabel] = useState(null)
  const [editingLabel, setEditingLabel] = useState(null)
  const [addingText, setAddingText] = useState(false)
  const [newLabelText, setNewLabelText] = useState('')
  const lastPoint = useRef(null)
  const currentStroke = useRef([])
  const dragOffset = useRef({ x: 0, y: 0 })

  const uid = () => Math.random().toString(36).slice(2)

  const redraw = useCallback((strokes) => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    strokes.forEach(stroke => {
      if (!stroke.points || stroke.points.length < 2) return
      ctx.beginPath()
      ctx.strokeStyle = stroke.color
      ctx.lineWidth = stroke.size
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.globalCompositeOperation = stroke.eraser ? 'destination-out' : 'source-over'
      ctx.moveTo(stroke.points[0].x, stroke.points[0].y)
      for (let i = 1; i < stroke.points.length; i++) {
        ctx.lineTo(stroke.points[i].x, stroke.points[i].y)
      }
      ctx.stroke()
    })
    ctx.globalCompositeOperation = 'source-over'
  }, [])

  useEffect(() => { redraw(block.strokes || []) }, [block.strokes, redraw])
  useEffect(() => { setLabels(block.labels || []) }, [block.labels])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const resize = () => {
      const rect = canvas.parentElement.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      canvas.width = rect.width * dpr
      canvas.height = 220 * dpr
      canvas.style.width = rect.width + 'px'
      canvas.style.height = '220px'
      const cctx = canvas.getContext('2d')
      if (cctx) cctx.scale(dpr, dpr)
      redraw(block.strokes || [])
    }
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])

  function getPoint(e) {
    const canvas = canvasRef.current
    const rect = canvas.getBoundingClientRect()
    const clientX = e.touches ? e.touches[0].clientX : e.clientX
    const clientY = e.touches ? e.touches[0].clientY : e.clientY
    return { x: clientX - rect.left, y: clientY - rect.top }
  }

  function startDraw(e) {
    if (readOnly || tool === 'text') return
    e.preventDefault(); e.stopPropagation()
    setIsDrawing(true)
    const pt = getPoint(e)
    lastPoint.current = pt
    currentStroke.current = [pt]
    const ctx = canvasRef.current && canvasRef.current.getContext('2d')
    if (!ctx) return
    ctx.beginPath()
    ctx.arc(pt.x, pt.y, (tool === 'eraser' ? penSize * 3 : penSize) / 2, 0, Math.PI * 2)
    ctx.fillStyle = penColor
    ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over'
    ctx.fill()
    ctx.globalCompositeOperation = 'source-over'
  }

  function draw(e) {
    if (!isDrawing || readOnly) return
    e.preventDefault(); e.stopPropagation()
    const pt = getPoint(e)
    const ctx = canvasRef.current && canvasRef.current.getContext('2d')
    if (!ctx) return
    ctx.beginPath()
    ctx.strokeStyle = penColor
    ctx.lineWidth = tool === 'eraser' ? penSize * 4 : penSize
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'
    ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over'
    ctx.moveTo(lastPoint.current.x, lastPoint.current.y)
    ctx.lineTo(pt.x, pt.y)
    ctx.stroke()
    ctx.globalCompositeOperation = 'source-over'
    lastPoint.current = pt
    currentStroke.current.push(pt)
  }

  function endDraw(e) {
    if (!isDrawing || readOnly) return
    e.preventDefault(); e.stopPropagation()
    setIsDrawing(false)
    if (currentStroke.current.length < 2) return
    const newStroke = { points: currentStroke.current, color: penColor, size: tool === 'eraser' ? penSize * 4 : penSize, eraser: tool === 'eraser' }
    const newStrokes = [...(block.strokes || []), newStroke]
    const newHistory = [...history.slice(0, historyIdx + 1), newStrokes]
    setHistory(newHistory); setHistoryIdx(newHistory.length - 1)
    onChange({ ...block, strokes: newStrokes, labels })
    currentStroke.current = []
  }

  function undo() {
    if (historyIdx <= 0) return
    const newIdx = historyIdx - 1; setHistoryIdx(newIdx)
    const strokes = history[newIdx]; redraw(strokes)
    onChange({ ...block, strokes, labels })
  }

  function redo() {
    if (historyIdx >= history.length - 1) return
    const newIdx = historyIdx + 1; setHistoryIdx(newIdx)
    const strokes = history[newIdx]; redraw(strokes)
    onChange({ ...block, strokes, labels })
  }

  function clearCanvas() {
    const newStrokes = []
    const newHistory = [...history.slice(0, historyIdx + 1), newStrokes]
    setHistory(newHistory); setHistoryIdx(newHistory.length - 1)
    onChange({ ...block, strokes: newStrokes, labels })
    const canvas = canvasRef.current
    if (canvas) {
      const ctx = canvas.getContext('2d')
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height)
    }
  }

  function addLabel() {
    if (!newLabelText.trim()) return
    const newLabel = { id: uid(), text: newLabelText.trim(), x: 40, y: 40, color: penColor, size: 13 }
    const newLabels = [...labels, newLabel]
    setLabels(newLabels)
    onChange({ ...block, strokes: block.strokes || [], labels: newLabels })
    setNewLabelText(''); setAddingText(false)
  }

  function updateLabel(id, updates) {
    const newLabels = labels.map(l => l.id === id ? { ...l, ...updates } : l)
    setLabels(newLabels)
    onChange({ ...block, strokes: block.strokes || [], labels: newLabels })
  }

  function deleteLabel(id) {
    const newLabels = labels.filter(l => l.id !== id)
    setLabels(newLabels)
    onChange({ ...block, strokes: block.strokes || [], labels: newLabels })
  }

  // Label drag handlers
  function startLabelDrag(e, label) {
    if (readOnly) return
    e.stopPropagation(); e.preventDefault()
    const clientX = e.touches ? e.touches[0].clientX : e.clientX
    const clientY = e.touches ? e.touches[0].clientY : e.clientY
    const rect = containerRef.current.getBoundingClientRect()
    dragOffset.current = { x: clientX - rect.left - label.x, y: clientY - rect.top - label.y }
    setDraggingLabel(label.id)
  }

  function dragLabel(e) {
    if (!draggingLabel) return
    e.stopPropagation(); e.preventDefault()
    const clientX = e.touches ? e.touches[0].clientX : e.clientX
    const clientY = e.touches ? e.touches[0].clientY : e.clientY
    const rect = containerRef.current.getBoundingClientRect()
    const x = Math.max(0, Math.min(rect.width - 80, clientX - rect.left - dragOffset.current.x))
    const y = Math.max(0, Math.min(220 - 30, clientY - rect.top - dragOffset.current.y))
    updateLabel(draggingLabel, { x, y })
  }

  function endLabelDrag(e) {
    e.stopPropagation()
    setDraggingLabel(null)
  }

  const COLORS = ['#0B4A3E', '#0E6F5A', '#dc2626', '#2563eb', '#7c3aed', '#d97706', '#ffffff']
  const SIZES = [2, 4, 7, 12]

  return (
    <div style={{ border: `2px solid ${theme.tealBright}`, borderRadius: 16, overflow: 'hidden', marginBottom: 8, background: '#fff' }}>
      {!readOnly && (
        <div style={{ background: '#f8fafc', borderBottom: `1px solid ${theme.border}`, padding: '8px 10px' }}>
          {/* Tool row */}
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6 }}>
            <button onClick={() => setTool('pen')} style={{ padding: '4px 9px', borderRadius: 8, border: 'none', fontSize: 11, fontWeight: 700, background: tool === 'pen' ? theme.tealDeep : theme.bg, color: tool === 'pen' ? '#fff' : theme.textMid }}>✏️ {t('ui.editor.pen')}</button>
            <button onClick={() => setTool('eraser')} style={{ padding: '4px 9px', borderRadius: 8, border: 'none', fontSize: 11, fontWeight: 700, background: tool === 'eraser' ? theme.dangerBg : theme.bg, color: tool === 'eraser' ? theme.alert : theme.textMid }}>⬜ {t('ui.editor.erase')}</button>
            <button onClick={() => { setTool('text'); setAddingText(true) }} style={{ padding: '4px 9px', borderRadius: 8, border: 'none', fontSize: 11, fontWeight: 700, background: tool === 'text' ? theme.amberBg : theme.bg, color: tool === 'text' ? theme.amberText : theme.textMid }}>🏷️ {t('ui.editor.label')}</button>
            <div style={{ display: 'flex', gap: 3, alignItems: 'center' }}>
              {SIZES.map(s => <button key={s} onClick={() => setPenSize(s)} style={{ width: s + 12, height: s + 12, borderRadius: '50%', background: penSize === s ? theme.tealDeep : '#e2e8f0', border: 'none' }} />)}
            </div>
            <div style={{ display: 'flex', gap: 3 }}>
              {COLORS.map(c => <button key={c} onClick={() => { setPenColor(c); if (tool === 'text') {} }} style={{ width: 16, height: 16, borderRadius: '50%', background: c, border: penColor === c ? '2px solid #0f172a' : '1px solid #ccc' }} />)}
            </div>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 3 }}>
              <button onClick={undo} aria-label={text('ui.editor.undo')} title={text('ui.editor.undo')} disabled={historyIdx <= 0} style={{ padding: '3px 7px', borderRadius: 7, border: `1px solid ${theme.border}`, background: theme.bg, fontSize: 12, opacity: historyIdx <= 0 ? 0.4 : 1 }}>↩</button>
              <button onClick={redo} aria-label={text('ui.editor.redo')} title={text('ui.editor.redo')} disabled={historyIdx >= history.length - 1} style={{ padding: '3px 7px', borderRadius: 7, border: `1px solid ${theme.border}`, background: theme.bg, fontSize: 12, opacity: historyIdx >= history.length - 1 ? 0.4 : 1 }}>↪</button>
              <button onClick={clearCanvas} style={{ padding: '3px 7px', borderRadius: 7, border: `1px solid ${theme.border}`, background: theme.bg, fontSize: 11, color: theme.textLight }}>{t('ui.editor.clear')}</button>
              <button onClick={onDelete} aria-label={text('ui.editor.deleteDrawing')} title={text('ui.editor.deleteDrawing')} style={{ padding: '3px 7px', borderRadius: 7, border: 'none', background: theme.dangerBg, fontSize: 12, color: theme.alert }}>🗑️</button>
            </div>
          </div>
          {/* Add label input */}
          {addingText && (
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                autoFocus
                value={newLabelText}
                onChange={e => setNewLabelText(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addLabel() } if (e.key === 'Escape') { setAddingText(false); setTool('pen') } }}
                placeholder={text('ui.editor.labelPlaceholder')}
                aria-label={text('ui.editor.labelPlaceholder')}
                style={{ flex: 1, padding: '5px 8px', fontSize: 12, border: `1px solid ${theme.tealDeep}`, borderRadius: 8 }}
              />
              <button onClick={addLabel} style={{ padding: '5px 10px', background: theme.tealGradient, color: '#fff', border: 'none', borderRadius: 8, fontSize: 12, fontWeight: 700 }}>{t('ui.editor.add')}</button>
              <button aria-label={text('ui.common.cancel')} onClick={() => { setAddingText(false); setTool('pen') }} style={{ padding: '5px 8px', background: theme.bg, border: `1px solid ${theme.border}`, borderRadius: 8, fontSize: 12 }}>✕</button>
            </div>
          )}
        </div>
      )}

      {/* Canvas + Labels container */}
      <div
        ref={containerRef}
        style={{ position: 'relative', background: '#fafafa', backgroundImage: 'linear-gradient(rgba(0,0,0,0.03) 1px, transparent 1px)', backgroundSize: '100% 22px', cursor: tool === 'eraser' ? 'cell' : tool === 'text' ? 'default' : 'crosshair', userSelect: 'none' }}
        onMouseMove={draggingLabel ? dragLabel : draw}
        onMouseUp={draggingLabel ? endLabelDrag : endDraw}
        onMouseLeave={draggingLabel ? endLabelDrag : endDraw}
        onTouchMove={draggingLabel ? dragLabel : draw}
        onTouchEnd={draggingLabel ? endLabelDrag : endDraw}
      >
        <canvas
          ref={canvasRef}
          style={{ display: 'block', touchAction: 'none' }}
          onMouseDown={startDraw}
          onTouchStart={startDraw}
        />

        {/* Draggable text labels */}
        {labels.map(label => (
          <div
            key={label.id}
            style={{
              position: 'absolute',
              left: label.x, top: label.y,
              cursor: readOnly ? 'default' : 'move',
              userSelect: 'none', zIndex: 10,
            }}
            onMouseDown={e => startLabelDrag(e, label)}
            onTouchStart={e => startLabelDrag(e, label)}
          >
            {editingLabel === label.id && !readOnly ? (
              <input
                autoFocus
                value={label.text}
                onChange={e => updateLabel(label.id, { text: e.target.value })}
                onBlur={() => setEditingLabel(null)}
                onKeyDown={e => { if (e.key === 'Enter') setEditingLabel(null) }}
                style={{ fontSize: label.size || 13, fontWeight: 700, color: label.color, background: 'rgba(255,255,255,0.95)', border: `1px solid ${theme.tealDeep}`, borderRadius: 6, padding: '2px 6px', width: 120 }}
              />
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                <div style={{ background: 'rgba(255,255,255,0.92)', border: `1.5px solid ${label.color || '#0f172a'}`, borderRadius: 6, padding: '3px 8px', display: 'flex', alignItems: 'center', gap: 4, boxShadow: '0 1px 4px rgba(0,0,0,0.15)' }}>
                  <span style={{ fontSize: label.size || 13, fontWeight: 800, color: label.color || '#0f172a', whiteSpace: 'nowrap' }}>{label.text}</span>
                  {!readOnly && (
                    <div style={{ display: 'flex', gap: 2 }}>
                      <button aria-label={text('ui.editor.editLabel')} onMouseDown={e => { e.stopPropagation(); setEditingLabel(label.id) }} style={{ background: 'none', border: 'none', fontSize: 9, cursor: 'pointer', color: '#94a3b8', padding: '0 1px' }}>✏️</button>
                      <button aria-label={text('ui.editor.deleteLabel')} onMouseDown={e => { e.stopPropagation(); deleteLabel(label.id) }} style={{ background: 'none', border: 'none', fontSize: 9, cursor: 'pointer', color: theme.alert, padding: '0 1px' }}>✕</button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}

        {(!block.strokes || block.strokes.length === 0) && labels.length === 0 && !readOnly && (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
            <p style={{ color: '#cbd5e1', fontSize: 13, fontWeight: 600 }}>{t('ui.editor.drawHint')}</p>
          </div>
        )}
      </div>

      {/* Caption */}
      <div style={{ padding: '6px 10px 8px', borderTop: `1px solid ${theme.border}`, background: '#f8fafc' }}>
        <input
          type="text"
          value={block.caption || ''}
          onChange={e => onChange({ ...block, caption: e.target.value })}
          readOnly={readOnly}
          placeholder={text('ui.editor.drawingCaption')}
          aria-label={text('ui.editor.drawingCaption')}
          style={{ width: '100%', padding: '5px 8px', fontSize: 12, border: `1px solid ${theme.border}`, borderRadius: 8, background: readOnly ? 'transparent' : '#fff', color: theme.textMid, fontFamily: 'inherit', boxSizing: 'border-box' }}
        />
      </div>
    </div>
  )
}
