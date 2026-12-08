// A labelled file input that checks the file as soon as it is chosen (validateMedia), shows the problem next to the
// field, and only hands a valid file to the form.
import { useId, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { MEDIA_RULES, validateMedia } from '../lib/adminUpload.js'

export default function MediaPicker({ label, kind, file, onChange, optional = true }) {
  const id = useId()
  const inputRef = useRef(null)
  const [error, setError] = useState('')
  const rule = MEDIA_RULES[kind]

  function choose(e) {
    const next = e.target.files?.[0] || null
    if (!next) return
    const problem = validateMedia(next, kind)
    if (problem) {
      setError(problem)
      onChange(null)
      e.target.value = ''
      return
    }
    setError('')
    onChange(next)
  }

  function clear() {
    setError('')
    onChange(null)
    if (inputRef.current) inputRef.current.value = ''
  }

  return (
    <div>
      <label htmlFor={id} style={{ display: 'block', fontSize: 13, fontWeight: 600, color: theme.textDark, marginBottom: 6 }}>
        {label}{optional ? <span style={{ fontWeight: 400, color: theme.textLight }}> (optional)</span> : null}
      </label>
      <input
        ref={inputRef}
        id={id}
        type="file"
        accept={rule.types.join(',')}
        onChange={choose}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={`${id}-help`}
        style={{ display: 'block', width: '100%', minHeight: 44, fontSize: 13 }}
      />
      <div id={`${id}-help`} style={{ fontSize: 12, marginTop: 4, color: error ? theme.danger : theme.textLight }} role={error ? 'alert' : undefined}>
        {error || (file ? null : `Choose ${rule.describe}.`)}
      </div>
      {file && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontSize: 12.5, color: theme.textMid }}>
          <span style={{ overflowWrap: 'anywhere' }}>{file.name} · {(file.size / (1024 * 1024)).toFixed(1)} MB</span>
          <button type="button" onClick={clear} aria-label={`Remove ${file.name}`} style={{ minWidth: 44, minHeight: 44, border: 'none', background: 'none', cursor: 'pointer', color: theme.textMid, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  )
}
