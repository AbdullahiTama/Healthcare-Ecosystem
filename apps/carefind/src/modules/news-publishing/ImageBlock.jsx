// An image inside the article editor: the picture, its description (alt text, required), an optional caption, and
// controls to move it up or down among the paragraphs, replace it or remove it. Reading views use ArticleImage
// (ArticleBody.jsx); this is the editing form only.
import { useEffect, useId, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ImagePlus, Trash2 } from 'lucide-react'
import { theme } from '../../styles/theme'
import { LIMITS, newsImageUrl } from './articleBlocks.js'
import { useT, useText } from '../../i18n/LanguageContext.jsx'

const controlStyle = {
  display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 32, padding: '0 10px', borderRadius: 8,
  border: `1px solid ${theme.border}`, background: '#fff', color: theme.textMid, fontSize: 12, fontWeight: 700,
  fontFamily: 'inherit', cursor: 'pointer',
}
const inputStyle = {
  width: '100%', padding: '8px 10px', fontSize: 13, border: `1px solid ${theme.border}`, borderRadius: 8,
  boxSizing: 'border-box', fontFamily: 'inherit', color: theme.textDark, background: '#fff',
}

export default function ImageBlock({ block, onChange, onDelete, onMoveUp, onMoveDown, onReplace, canMoveUp, canMoveDown, position, total }) {
  const t = useT()
  const text = useText()
  const altId = useId()
  const captionId = useId()
  const hintId = useId()
  const fileRef = useRef(null)
  const [armed, setArmed] = useState(false)
  const src = block.previewUrl || newsImageUrl(block.path)
  const missingAlt = !block.uploading && !String(block.alt || '').trim()

  useEffect(() => {
    if (!armed) return undefined
    const t = setTimeout(() => setArmed(false), 4000)
    return () => clearTimeout(t)
  }, [armed])

  return (
    <div
      role="group"
      aria-label={text('ui.editor.imageOf', { position, total })}
      style={{ border: `1px solid ${missingAlt ? theme.warning : theme.border}`, borderRadius: 12, padding: 10, margin: '6px 0 10px', background: theme.bg }}
    >
      <div style={{ position: 'relative' }}>
        {src ? (
          <img src={src} alt="" style={{ display: 'block', width: '100%', maxHeight: 320, objectFit: 'contain', borderRadius: 8, background: '#fff' }} />
        ) : (
          <div style={{ height: 120, borderRadius: 8, background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: theme.textLight }}>
            {t('ui.editor.imageUnavailable')}
          </div>
        )}
        {block.uploading && (
          <div role="status" aria-live="polite" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(255,255,255,0.75)', borderRadius: 8, fontSize: 13, fontWeight: 700, color: theme.tealDeep }}>
            {t('ui.editor.uploadingImage')}
          </div>
        )}
      </div>

      <label htmlFor={altId} style={{ display: 'block', margin: '10px 0 4px', fontSize: 12, fontWeight: 700, color: theme.navy }}>
        {t('ui.editor.altLabel')} <span aria-hidden="true">*</span>
      </label>
      <input
        id={altId}
        type="text"
        value={block.alt || ''}
        maxLength={LIMITS.alt}
        required
        aria-required="true"
        aria-invalid={missingAlt}
        aria-describedby={hintId}
        onChange={(e) => onChange({ ...block, alt: e.target.value })}
        placeholder={text('ui.editor.altPlaceholder')}
        style={inputStyle}
      />
      <p id={hintId} style={{ margin: '4px 0 0', fontSize: 11, color: missingAlt ? theme.amberText : theme.textLight }}>
        {missingAlt ? t('ui.editor.altRequired') : t('ui.editor.altHint')}
      </p>

      <label htmlFor={captionId} style={{ display: 'block', margin: '10px 0 4px', fontSize: 12, fontWeight: 700, color: theme.navy }}>
        {t('ui.editor.caption')}
      </label>
      <input
        id={captionId}
        type="text"
        value={block.caption || ''}
        maxLength={LIMITS.caption}
        onChange={(e) => onChange({ ...block, caption: e.target.value })}
        placeholder={text('ui.editor.captionPlaceholder')}
        style={inputStyle}
      />

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
        <button type="button" onClick={onMoveUp} disabled={!canMoveUp} aria-label={text('ui.editor.moveImageUp')} style={{ ...controlStyle, opacity: canMoveUp ? 1 : 0.45 }}>
          <ArrowUp size={14} aria-hidden="true" /> {t('ui.editor.up')}
        </button>
        <button type="button" onClick={onMoveDown} disabled={!canMoveDown} aria-label={text('ui.editor.moveImageDown')} style={{ ...controlStyle, opacity: canMoveDown ? 1 : 0.45 }}>
          <ArrowDown size={14} aria-hidden="true" /> {t('ui.editor.down')}
        </button>
        {onReplace && (
          <>
            <button type="button" onClick={() => fileRef.current?.click()} disabled={block.uploading} style={controlStyle}>
              <ImagePlus size={14} aria-hidden="true" /> {t('ui.editor.replace')}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/*"
              aria-label={text('ui.editor.chooseReplacement')}
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) onReplace(file)
              }}
            />
          </>
        )}
        <button
          type="button"
          onClick={() => { if (!armed) { setArmed(true); return } onDelete() }}
          aria-label={armed ? text('ui.editor.confirmRemoveImage') : text('ui.editor.removeImage')}
          style={{ ...controlStyle, marginLeft: 'auto', color: theme.alert, borderColor: armed ? theme.alert : theme.border, background: armed ? theme.dangerBg : '#fff' }}
        >
          <Trash2 size={14} aria-hidden="true" /> {armed ? t('ui.editor.tapToRemove') : t('ui.editor.remove')}
        </button>
      </div>
    </div>
  )
}
