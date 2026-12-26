import { useState, useRef, useEffect, useId } from 'react'
import { ArrowDown, ArrowUp, Bold, Heading2, Heading3, ImagePlus, Italic, Link2, List, ListOrdered, PenLine, Trash2 } from 'lucide-react'
import { theme } from '../../styles/theme'
import { renderArticleHtml, stripMalformedHighlights, htmlToArticleMarkers } from './articleFormat'
import { blockId, LIMITS, parseArticleBlocks } from './articleBlocks.js'
import ArticleBody from './ArticleBody.jsx'
import DrawingBlock from './DrawingBlock.jsx'
import ImageBlock from './ImageBlock.jsx'
import { useT, useText } from '../../i18n/LanguageContext.jsx'

// The highlight palette, as literal hex. See the toolbar for why these are
// not theme tokens.
// `label` names the colour's message in the i18n catalogue (ui.editor.colour.<label>).
const HIGHLIGHT_COLORS = [
  { hex: '#fde68a', label: 'yellow' },
  { hex: '#a7f3d0', label: 'green' },
  { hex: '#bfdbfe', label: 'blue' },
  { hex: '#fbcfe8', label: 'pink' },
  { hex: '#fecaca', label: 'red' },
  { hex: '#ddd6fe', label: 'purple' },
]

// ─────────────────────────────────────────────
//  Text Block (WYSIWYG via contentEditable)
// ─────────────────────────────────────────────
function TextBlock({ block, onChange, onDelete, readOnly, registerRef }) {
  const tr = useT()
  const tx = useText()
  // Issue #4: delete button is visible, labelled, and two-tap on content.
  const hasText = !!(block.content || '').trim()
  const [armed, setArmed] = useState(false)
  const localRef = useRef(null)
  const isFocused = useRef(false)
  const lastEmitted = useRef(null)

  // Seed the contentEditable once on mount from the stored marker content.
  useEffect(() => {
    const el = localRef.current
    if (!el) return
    const html = renderArticleHtml(block.content || '')
    el.innerHTML = html
    lastEmitted.current = block.content || ''
  }, [])

  // Sync contentEditable DOM → markers on blur and on unmount.
  // While focused, the DOM is the source of truth — we never overwrite
  // innerHTML during active editing, preserving caret position.
  useEffect(() => {
    const el = localRef.current
    if (!el) return undefined
    return () => {
      if (el === null || el === undefined) return
      const html = el.innerHTML || ''
      const markers = htmlToArticleMarkers(html)
      if (markers !== lastEmitted.current) {
        lastEmitted.current = markers
        onChange({ ...block, content: markers })
      }
    }
  }) // Runs on every unmount/re-render cleanup

  function handleBlur() {
    isFocused.current = false
    const el = localRef.current
    if (!el) return
    const html = el.innerHTML || ''
    const markers = htmlToArticleMarkers(html)
    if (markers !== lastEmitted.current) {
      lastEmitted.current = markers
      onChange({ ...block, content: markers })
    }
  }

  // Paste interception: allow sanitized HTML (b/i/mark + highlight
  // style="background:#…", colour spans, underline/strike) through the
  // htmlToArticleMarkers sanitizer so formatting is preserved, not stripped.
  function handlePaste(e) {
    e.preventDefault()
    const clipboard = e.clipboardData || window.clipboardData
    const html = clipboard.getData('text/html')
    const text = clipboard.getData('text/plain')
    if (html) {
      const markers = htmlToArticleMarkers(html)
      if (markers && markers.trim()) {
        const sanitizedHtml = renderArticleHtml(markers)
        const tmp = document.createElement('div')
        tmp.innerHTML = sanitizedHtml
        const parts = Array.from(tmp.childNodes).map((node) => {
          if (node.nodeType === 3) return node.textContent
          if (node.nodeType === 1) {
            if (node.tagName === 'P') return node.innerHTML
            return node.outerHTML
          }
          return ''
        })
        const toInsert = parts.join('<br><br>')
        if (toInsert && toInsert.trim()) {
          document.execCommand('insertHTML', false, toInsert)
          return
        }
      }
    }
    document.execCommand('insertText', false, text)
  }

  useEffect(() => {
    if (!armed) return undefined
    const t = setTimeout(() => setArmed(false), 4000)
    return () => clearTimeout(t)
  }, [armed])

  if (readOnly) return null

  return (
    <div style={{ position: 'relative', marginBottom: 4 }}>
      <button
        type="button"
        aria-label={armed ? tx('ui.editor.confirmDeleteSection') : tx('ui.editor.deleteSection')}
        title={armed ? tx('ui.editor.tapToDelete') : tx('ui.editor.deleteSection')}
        onClick={() => {
          if (hasText && !armed) { setArmed(true); return }
          onDelete()
        }}
        style={{
          position: 'absolute', top: -10, right: 4, zIndex: 2,
          height: 26, minWidth: 26, padding: armed ? '0 9px' : 0,
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4,
          background: armed ? theme.dangerBg : '#fff',
          border: `1px solid ${armed ? theme.alert : theme.border}`,
          borderRadius: 13, fontSize: 10.5, fontWeight: 800, fontFamily: 'inherit',
          color: armed ? theme.alert : theme.gray400, cursor: 'pointer',
        }}
      >
        <Trash2 size={13} aria-hidden="true" />
        {armed && tr('ui.editor.tapAgain')}
      </button>
      <div
        ref={(el) => { localRef.current = el; if (registerRef) registerRef(el) }}
        contentEditable={!readOnly}
        suppressContentEditableWarning
        onFocus={() => { isFocused.current = true }}
        onBlur={handleBlur}
        onPaste={handlePaste}
        role="textbox"
        aria-label={tx('ui.editor.articleText')}
        aria-multiline="true"
        data-testid="article-editor"
        style={{
          width: '100%', padding: '10px 12px', fontSize: 15, lineHeight: 1.7,
          border: readOnly ? 'none' : `1px solid ${theme.border}`,
          borderRadius: 12, fontFamily: 'Georgia, serif',
          background: readOnly ? 'transparent' : '#fff', outline: 'none',
          boxSizing: 'border-box', color: theme.textDark,
          minHeight: 80, whiteSpace: 'pre-wrap', wordWrap: 'break-word',
        }}
      />
    </div>
  )
}

// ─────────────────────────────────────────────
//  Main Article Editor
// ─────────────────────────────────────────────

// Fields that exist only while editing (an upload in progress); never stored.
const TRANSIENT = ['uploading', 'previewUrl']
const storedBlock = (b) => {
  if (!TRANSIENT.some((k) => k in b)) return b
  const out = { ...b }
  TRANSIENT.forEach((k) => delete out[k])
  return out
}

// A link the writer typed: http, https or mailto; a bare domain gets https://. Anything else is refused.
export function normaliseLinkUrl(input) {
  const raw = String(input || '').trim()
  if (!raw) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`
  if (!/^(https?:\/\/[^\s()<>"']+\.[^\s()<>"']+|mailto:[^\s()<>"']+@[^\s()<>"']+)$/i.test(withScheme)) return null
  return withScheme
}

const toolButton = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4, minWidth: 36, height: 34,
  padding: '0 8px', borderRadius: 8, border: `1px solid ${theme.border}`, background: theme.bg, color: theme.textDark,
  fontSize: 12, fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer',
}

// Props:
//   value, onChange(jsonString)   the body (JSON array of blocks; legacy plain text is read too)
//   readOnly                      render only (ArticleBody)
//   onUploadImage(file)           enables images: uploads and resolves { path, width?, height? }, or throws with a
//                                 message for the writer. Feed article posts do not pass it, so they have no images.
//   onUploadingChange(n)          number of image uploads in progress (the composer waits for them before submitting)
export default function ArticleEditor({ value, onChange, readOnly = false, onUploadImage, onUploadingChange }) {
  const tr = useT()
  const tx = useText()
  const parse = (val) => {
    const parsed = parseArticleBlocks(val, { repairText: stripMalformedHighlights })
    return parsed.length ? parsed : [{ id: blockId(), type: 'text', content: '' }]
  }

  const [blocks, setBlocks] = useState(() => parse(value))
  const [highlightColor, setHighlightColor] = useState('#fde68a')
  const [activeBlockId, setActiveBlockId] = useState(blocks[0]?.id)
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkUrl, setLinkUrl] = useState('')
  const [linkError, setLinkError] = useState('')
  const [imageError, setImageError] = useState('')
  const textRefs = useRef({})
  const savedRange = useRef(null)
  const fileRef = useRef(null)
  const linkInputId = useId()
  const uploadingCount = blocks.filter((b) => b.uploading).length
  const imageCount = blocks.filter((b) => b.type === 'image').length

  // Blocks → parent as a JSON string, without blocks still uploading.
  useEffect(() => {
    if (!readOnly && onChange) onChange(JSON.stringify(blocks.filter((b) => !b.uploading).map(storedBlock)))
  }, [blocks])

  useEffect(() => {
    if (onUploadingChange) onUploadingChange(uploadingCount)
  }, [uploadingCount])

  if (readOnly) return <ArticleBody blocks={blocks} />

  function updateBlock(id, updated) {
    setBlocks((prev) => prev.map((b) => (b.id === id ? updated : b)))
  }

  // Delete a block (keep at least one text block)
  function deleteBlock(id) {
    setBlocks((prev) => {
      const next = prev.filter((b) => b.id !== id)
      return next.length ? next : [{ id: blockId(), type: 'text', content: '' }]
    })
  }

  function moveBlock(id, delta) {
    setBlocks((prev) => {
      const idx = prev.findIndex((b) => b.id === id)
      const to = idx + delta
      if (idx < 0 || to < 0 || to >= prev.length) return prev
      const next = [...prev]
      const [moved] = next.splice(idx, 1)
      next.splice(to, 0, moved)
      return next
    })
  }

  // Remember where the caret is before a toolbar control takes focus.
  function rememberSelection() {
    const sel = typeof window !== 'undefined' ? window.getSelection() : null
    savedRange.current = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null
  }

  function restoreSelection() {
    const range = savedRange.current
    if (!range) return false
    const el = Object.values(textRefs.current).find((node) => node && node.contains(range.startContainer))
    if (!el) return false
    el.focus()
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    return true
  }

  // Splits the text block holding the saved caret into the marker text before and after it. Null when the caret
  // is not inside that block.
  function splitAtCaret(id) {
    const el = textRefs.current[id]
    const range = savedRange.current
    if (!el || !range || !el.contains(range.startContainer)) return null
    const before = document.createRange()
    before.selectNodeContents(el)
    before.setEnd(range.startContainer, range.startOffset)
    const after = document.createRange()
    after.selectNodeContents(el)
    after.setStart(range.endContainer, range.endOffset)
    const toMarkers = (r) => {
      const div = document.createElement('div')
      div.appendChild(r.cloneContents())
      return htmlToArticleMarkers(div.innerHTML)
    }
    return [toMarkers(before), toMarkers(after)]
  }

  // Inserts `block` at the caret (splitting the paragraph) or after the active block, followed by an empty
  // paragraph to keep writing in.
  function insertBlock(block) {
    const split = splitAtCaret(activeBlockId)
    const textAfter = { id: blockId(), type: 'text', content: split ? split[1] : '' }
    setBlocks((prev) => {
      const idx = prev.findIndex((b) => b.id === activeBlockId)
      const next = [...prev]
      if (split && idx >= 0 && prev[idx].type === 'text') {
        const pieces = []
        if (split[0].trim()) pieces.push({ id: blockId(), type: 'text', content: split[0] })
        pieces.push(block, textAfter)
        next.splice(idx, 1, ...pieces)
      } else {
        next.splice(idx >= 0 ? idx + 1 : next.length, 0, block, textAfter)
      }
      return next
    })
    setActiveBlockId(textAfter.id)
    savedRange.current = null
  }

  function insertDrawing() {
    insertBlock({ id: blockId(), type: 'drawing', strokes: [] })
  }

  async function uploadInto(id, file) {
    try {
      const uploaded = await onUploadImage(file)
      setBlocks((prev) => prev.map((b) => {
        if (b.id !== id) return b
        if (b.previewUrl) URL.revokeObjectURL?.(b.previewUrl)
        const next = { ...b, path: uploaded.path }
        delete next.uploading
        delete next.previewUrl
        delete next.width
        delete next.height
        if (Number.isFinite(uploaded.width)) next.width = uploaded.width
        if (Number.isFinite(uploaded.height)) next.height = uploaded.height
        return next
      }))
      setImageError('')
    } catch (err) {
      console.error('[article] image upload failed:', err)
      setImageError(err?.message || tx('ui.editor.uploadFailed'))
      setBlocks((prev) => {
        const current = prev.find((b) => b.id === id)
        if (current?.previewUrl) URL.revokeObjectURL?.(current.previewUrl)
        // A new image that failed disappears; a replacement that failed keeps the image it was replacing.
        if (current && !current.path) return prev.filter((b) => b.id !== id)
        return prev.map((b) => {
          if (b.id !== id) return b
          const next = { ...b }
          delete next.uploading
          delete next.previewUrl
          return next
        })
      })
    }
  }

  function addImage(file) {
    if (!file) return
    if (imageCount >= LIMITS.images) {
      setImageError(tx('ui.editor.tooManyImages', { max: LIMITS.images }))
      return
    }
    const id = blockId()
    const previewUrl = typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(file) : ''
    insertBlock({ id, type: 'image', path: '', alt: '', uploading: true, previewUrl })
    uploadInto(id, file)
  }

  function replaceImage(id, file) {
    const previewUrl = typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(file) : ''
    setBlocks((prev) => prev.map((b) => (b.id === id ? { ...b, uploading: true, previewUrl } : b)))
    uploadInto(id, file)
  }

  // Apply formatting via document.execCommand on the active contentEditable.
  // execCommand is deprecated but universally supported and the safest way to
  // preserve browser caret state during inline formatting.
  function applyFormat(command, val) {
    document.execCommand(command, false, val || null)
  }

  function toggleHeading(tag) {
    const current = String(document.queryCommandValue?.('formatBlock') || '').toLowerCase()
    applyFormat('formatBlock', current === tag ? 'div' : tag)
  }

  function openLink() {
    rememberSelection()
    setLinkUrl('')
    setLinkError('')
    setLinkOpen(true)
  }

  function applyLink(e) {
    e.preventDefault()
    const url = normaliseLinkUrl(linkUrl)
    if (!url) { setLinkError(tx('ui.editor.linkInvalid')); return }
    if (!restoreSelection()) { setLinkError(tx('ui.editor.linkSelect')); return }
    const sel = window.getSelection()
    if (sel && sel.toString()) {
      applyFormat('createLink', url)
    } else {
      const a = document.createElement('a')
      a.href = url
      a.textContent = url
      applyFormat('insertHTML', a.outerHTML)
    }
    setLinkOpen(false)
  }

  // Toolbar buttons keep the caret in the text: mousedown would otherwise move focus to the button.
  const keepFocus = (e) => e.preventDefault()
  const textCount = blocks.filter((b) => b.type === 'text').length
  const nonTextIds = blocks.filter((b) => b.type !== 'text').map((b) => b.id)

  return (
    <div>
      {/* Toolbar */}
      <div role="toolbar" aria-label={tx('ui.editor.formatting')} style={{ display: 'flex', gap: 6, marginBottom: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" onMouseDown={keepFocus} onClick={() => applyFormat('bold')} aria-label={tx('ui.editor.bold')} title={tx('ui.editor.bold')} style={toolButton}><Bold size={15} aria-hidden="true" /></button>
        <button type="button" onMouseDown={keepFocus} onClick={() => applyFormat('italic')} aria-label={tx('ui.editor.italic')} title={tx('ui.editor.italic')} style={toolButton}><Italic size={15} aria-hidden="true" /></button>
        <button type="button" onMouseDown={keepFocus} onClick={() => toggleHeading('h2')} aria-label={tx('ui.editor.heading')} title={tx('ui.editor.heading')} style={toolButton}><Heading2 size={16} aria-hidden="true" /></button>
        <button type="button" onMouseDown={keepFocus} onClick={() => toggleHeading('h3')} aria-label={tx('ui.editor.subheading')} title={tx('ui.editor.subheading')} style={toolButton}><Heading3 size={16} aria-hidden="true" /></button>
        <button type="button" onMouseDown={keepFocus} onClick={() => applyFormat('insertUnorderedList')} aria-label={tx('ui.editor.bulletList')} title={tx('ui.editor.bulletList')} style={toolButton}><List size={16} aria-hidden="true" /></button>
        <button type="button" onMouseDown={keepFocus} onClick={() => applyFormat('insertOrderedList')} aria-label={tx('ui.editor.numberedList')} title={tx('ui.editor.numberedList')} style={toolButton}><ListOrdered size={16} aria-hidden="true" /></button>
        <button type="button" onMouseDown={(e) => { keepFocus(e); rememberSelection() }} onClick={openLink} aria-label={tx('ui.editor.link')} aria-expanded={linkOpen} title={tx('ui.editor.link')} style={toolButton}><Link2 size={16} aria-hidden="true" /></button>
        {/* Highlight colours are literal hex, not theme tokens: they are
            persisted into the article markup (==#RRGGBB|…==) and must stay
            stable for already-published articles even if the palette moves. */}
        <div role="group" aria-label={tx('ui.editor.highlight')} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          {HIGHLIGHT_COLORS.map(({ hex, label }) => (
            <button
              type="button"
              key={hex}
              aria-label={tx('ui.editor.highlightIn', { colour: tx(`ui.editor.colour.${label}`) })}
              aria-pressed={highlightColor === hex}
              onMouseDown={keepFocus}
              onClick={() => { setHighlightColor(hex); applyFormat('hiliteColor', hex) }}
              style={{ width: 22, height: 22, borderRadius: '50%', background: hex, border: highlightColor === hex ? '2px solid #333' : '1px solid #ccc', cursor: 'pointer', padding: 0 }}
            />
          ))}
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          {onUploadImage && (
            <>
              <button
                type="button"
                onMouseDown={(e) => { keepFocus(e); rememberSelection() }}
                onClick={() => fileRef.current?.click()}
                disabled={imageCount >= LIMITS.images}
                style={{ ...toolButton, border: `1px solid ${theme.tealDeep}`, background: theme.tealMist, color: theme.tealDeep }}
              >
                <ImagePlus size={15} aria-hidden="true" /> {tr('ui.editor.image')}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/*"
                aria-label={tx('ui.editor.chooseImage')}
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  addImage(file)
                }}
              />
            </>
          )}
          <button
            type="button"
            onMouseDown={(e) => { keepFocus(e); rememberSelection() }}
            onClick={insertDrawing}
            style={{ ...toolButton, border: `1px solid ${theme.tealDeep}`, background: theme.tealMist, color: theme.tealDeep }}
          >
            <PenLine size={15} aria-hidden="true" /> {tr('ui.editor.drawing')}
          </button>
        </div>
      </div>

      {linkOpen && (
        <form onSubmit={applyLink} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
          <label htmlFor={linkInputId} style={{ fontSize: 12, fontWeight: 700, color: theme.navy }}>{tr('ui.editor.linkAddress')}</label>
          <input
            id={linkInputId}
            type="text"
            inputMode="url"
            autoFocus
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setLinkOpen(false) }}
            placeholder="https://www.who.int/…"
            aria-invalid={!!linkError}
            style={{ flex: 1, minWidth: 180, padding: '7px 10px', fontSize: 13, border: `1px solid ${theme.border}`, borderRadius: 8 }}
          />
          <button type="submit" style={{ ...toolButton, background: theme.tealDeep, color: '#fff', border: 'none' }}>{tr('ui.editor.addLink')}</button>
          <button type="button" onClick={() => setLinkOpen(false)} style={toolButton}>{tr('ui.common.cancel')}</button>
          {linkError && <p role="alert" style={{ width: '100%', margin: 0, fontSize: 12, color: theme.danger }}>{linkError}</p>}
        </form>
      )}

      {imageError && (
        <p role="alert" style={{ margin: '0 0 8px', padding: '8px 10px', borderRadius: 8, background: theme.dangerBg, color: theme.danger, fontSize: 12.5, fontWeight: 600 }}>
          {imageError}
        </p>
      )}

      {/* Block list */}
      <div>
        {blocks.map((block, idx) => {
          const pos = nonTextIds.indexOf(block.id)
          return (
            <div key={block.id} onClick={() => setActiveBlockId(block.id)} onFocus={() => setActiveBlockId(block.id)}
              style={{ outline: activeBlockId === block.id && block.type === 'text' ? `2px solid ${theme.tealBright}` : 'none', borderRadius: 12, transition: 'outline 0.1s' }}>
              {block.type === 'text' && (
                <TextBlock
                  block={block}
                  onChange={(updated) => updateBlock(block.id, updated)}
                  onDelete={() => deleteBlock(block.id)}
                  readOnly={false}
                  registerRef={(el) => { if (el) textRefs.current[block.id] = el; else delete textRefs.current[block.id] }}
                />
              )}
              {block.type === 'image' && (
                <ImageBlock
                  block={block}
                  position={blocks.filter((b, i) => b.type === 'image' && i <= idx).length}
                  total={imageCount}
                  onChange={(updated) => updateBlock(block.id, updated)}
                  onDelete={() => deleteBlock(block.id)}
                  onMoveUp={() => moveBlock(block.id, -1)}
                  onMoveDown={() => moveBlock(block.id, 1)}
                  canMoveUp={idx > 0}
                  canMoveDown={idx < blocks.length - 1}
                  onReplace={onUploadImage ? (file) => replaceImage(block.id, file) : null}
                />
              )}
              {block.type === 'drawing' && (
                <>
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', margin: '4px 0' }}>
                    <button type="button" onClick={() => moveBlock(block.id, -1)} disabled={idx === 0} aria-label={tx('ui.editor.moveDrawingUp')} style={{ ...toolButton, height: 30, opacity: idx === 0 ? 0.45 : 1 }}><ArrowUp size={14} aria-hidden="true" /></button>
                    <button type="button" onClick={() => moveBlock(block.id, 1)} disabled={idx === blocks.length - 1} aria-label={tx('ui.editor.moveDrawingDown')} style={{ ...toolButton, height: 30, opacity: idx === blocks.length - 1 ? 0.45 : 1 }}><ArrowDown size={14} aria-hidden="true" /></button>
                  </div>
                  <DrawingBlock
                    block={block}
                    onChange={(updated) => updateBlock(block.id, updated)}
                    onDelete={() => deleteBlock(block.id)}
                    readOnly={false}
                  />
                </>
              )}
              {/* Insert divider between blocks */}
              {idx < blocks.length - 1 && pos === -1 && (
                <div style={{ display: 'flex', alignItems: 'center', margin: '2px 0', opacity: 0.3 }}>
                  <div style={{ flex: 1, height: 1, background: theme.border }} />
                </div>
              )}
            </div>
          )
        })}
      </div>

      <p style={{ fontSize: 11, color: theme.textLight, marginTop: 6 }}>
        {onUploadImage
          ? <>{tr('ui.editor.hintWithImages')} {textCount > 1 ? tr('ui.editor.hintMove') : ''}</>
          : tr('ui.editor.hintDrawing')}
      </p>
    </div>
  )
}
