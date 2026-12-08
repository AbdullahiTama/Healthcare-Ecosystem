// An image field for editing: shows the current image, lets the admin keep it, remove it or choose a replacement, and
// previews the replacement. The file is only uploaded when the form is saved (and the save stops if the upload fails).
import { useEffect, useState } from 'react'
import { Button } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import MediaPicker from './MediaPicker.jsx'

// -> 'keep' | 'remove' | 'replace'
export const imageAction = ({ currentUrl, file, removed }) => (file ? 'replace' : removed && currentUrl ? 'remove' : 'keep')

// A temporary address for a chosen file, released when the file changes or the form closes.
export function useObjectUrl(file) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    if (!file || typeof URL === 'undefined' || !URL.createObjectURL) { setUrl(null); return undefined }
    const next = URL.createObjectURL(file)
    setUrl(next)
    return () => URL.revokeObjectURL?.(next)
  }, [file])
  return url
}

export default function ImageChoice({ label, currentUrl, file, removed, onFile, onRemoved }) {
  const preview = useObjectUrl(file)
  const action = imageAction({ currentUrl, file, removed })

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      {currentUrl && (
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <img src={currentUrl} alt="Current image" width={96} height={64} style={{ objectFit: 'cover', borderRadius: theme.radius.sm, opacity: action === 'keep' ? 1 : 0.4, border: `1px solid ${theme.border}` }} />
          <div style={{ fontSize: 12.5, color: theme.textMid }} aria-live="polite">
            {action === 'keep' ? 'The current image is kept.' : action === 'remove' ? 'The current image will be removed.' : 'The current image will be replaced.'}
          </div>
          {!file && (
            <Button variant="ghost" size="sm" onClick={() => onRemoved(!removed)} aria-pressed={Boolean(removed)}>
              {removed ? 'Keep image' : 'Remove image'}
            </Button>
          )}
        </div>
      )}
      <MediaPicker label={currentUrl ? `Replace ${label.toLowerCase()}` : label} kind="image" file={file} onChange={(f) => { onFile(f); if (f) onRemoved(false) }} />
      {preview && <img src={preview} alt="New image preview" style={{ maxWidth: 240, maxHeight: 160, objectFit: 'cover', borderRadius: theme.radius.sm, border: `1px solid ${theme.border}` }} />}
    </div>
  )
}
