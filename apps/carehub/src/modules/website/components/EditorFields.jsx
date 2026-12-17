// Field editors for website content: images (upload or https link), repeatable cards, tags and opening hours.
// Presentation only; the page owns the content and the upload.
import { useId, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ImagePlus, Plus, Trash2 } from 'lucide-react'
import { DAYS, safeUrl } from '@care-ecosystem/shared-website'
import { theme } from '../../../styles/theme'
import { Inp, Textarea, GhostBtn } from '../../../components/ui'

const { gray600, gray500, border, danger, tealDeep } = theme

export function FieldGroup({ title, description, children }) {
  return (
    <fieldset style={{ border: `1px solid ${border}`, borderRadius: 12, padding: '14px 16px 16px', margin: '0 0 16px', minWidth: 0 }}>
      <legend style={{ fontWeight: 700, fontSize: 14, padding: '0 6px' }}>{title}</legend>
      {description && <p style={{ margin: '0 0 10px', fontSize: 12, color: gray600 }}>{description}</p>}
      <div style={{ display: 'grid', gap: 12 }}>{children}</div>
    </fieldset>
  )
}

export function ImageField({ label, value, onChange, onUpload, disabled, hint }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [link, setLink] = useState('')
  const inputRef = useRef(null)
  const id = useId()
  const choose = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    setError('')
    try {
      onChange(await onUpload(file))
    } catch (err) {
      setError(err?.message || 'The image could not be uploaded.')
    } finally {
      setBusy(false)
    }
  }
  const useLink = () => {
    const url = safeUrl(link)
    if (!url) { setError('Use an https:// image link.'); return }
    setError('')
    onChange(url)
    setLink('')
  }
  return (
    <div>
      <p style={{ margin: '0 0 6px', fontSize: 11, fontWeight: 700, color: gray600 }}>{label}</p>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        {value
          ? <img src={value} alt={`${label} preview`} style={{ width: 96, height: 64, objectFit: 'cover', borderRadius: 8, border: `1px solid ${border}` }} />
          : <span aria-hidden style={{ width: 96, height: 64, borderRadius: 8, border: `1px dashed ${border}`, display: 'grid', placeItems: 'center', color: gray500 }}><ImagePlus size={20} /></span>}
        <input ref={inputRef} id={id} type='file' accept='image/jpeg,image/png,image/webp,image/gif' onChange={choose} disabled={disabled || busy} style={{ display: 'none' }} />
        <GhostBtn type='button' onClick={() => inputRef.current?.click()} disabled={disabled || busy} aria-label={`Upload ${label}`}>{busy ? 'Uploading…' : 'Upload image'}</GhostBtn>
        {value && <GhostBtn type='button' onClick={() => onChange('')} disabled={disabled} aria-label={`Remove ${label}`}>Remove</GhostBtn>}
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'flex-end' }}>
        <div style={{ flex: 1 }}><Inp label={`Or paste an image link (${label})`} value={link} onChange={setLink} placeholder='https://' disabled={disabled} /></div>
        <GhostBtn type='button' onClick={useLink} disabled={disabled || !link.trim()}>Use link</GhostBtn>
      </div>
      {hint && <p style={{ margin: '4px 0 0', fontSize: 11, color: gray500 }}>{hint}</p>}
      {error && <p role='alert' style={{ margin: '4px 0 0', fontSize: 12, color: danger }}>{error}</p>}
    </div>
  )
}

// A list of cards ({ title, description, imageUrl } or a template's own fields), in order, with add/remove/reorder.
export function ItemsEditor({ label, items, onChange, fields = ['title', 'description'], labels = {}, max = 24, addLabel = 'Add', onUpload, disabled }) {
  const list = items || []
  const set = (i, key, value) => onChange(list.map((x, j) => (j === i ? { ...x, [key]: value } : x)))
  const move = (i, d) => {
    const next = [...list]
    const [x] = next.splice(i, 1)
    next.splice(i + d, 0, x)
    onChange(next)
  }
  const blank = Object.fromEntries(fields.map((f) => [f, '']))
  const name = (f) => labels[f] || { title: 'Title', description: 'Description', imageUrl: 'Image', name: 'Name', role: 'Role', quote: 'Quote', author: 'Name', body: 'Text', category: 'Shop category', startsOn: 'Starts (YYYY-MM-DD)', endsOn: 'Ends (YYYY-MM-DD)' }[f] || f
  return (
    <div>
      <p style={{ margin: '0 0 8px', fontSize: 12, fontWeight: 700 }}>{label} <span style={{ fontWeight: 400, color: gray500 }}>({list.length}/{max})</span></p>
      {list.length === 0 && <p style={{ margin: '0 0 8px', fontSize: 12, color: gray500 }}>Nothing added yet.</p>}
      <ol style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }}>
        {list.map((x, i) => (
          <li key={i} style={{ border: `1px solid ${border}`, borderRadius: 10, padding: 12, display: 'grid', gap: 8 }}>
            {fields.map((f) => (f === 'imageUrl'
              ? <ImageField key={f} label={`${name(f)} ${i + 1}`} value={x[f]} onChange={(v) => set(i, f, v)} onUpload={onUpload} disabled={disabled} />
              : f === 'description' || f === 'quote' || f === 'body'
                ? <Textarea key={f} id={`${label}-${f}-${i}`} label={`${name(f)} ${i + 1}`} value={x[f]} onChange={(v) => set(i, f, v)} rows={2} disabled={disabled} />
                : <Inp key={f} id={`${label}-${f}-${i}`} label={`${name(f)} ${i + 1}`} value={x[f]} onChange={(v) => set(i, f, v)} disabled={disabled} />))}
            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
              <GhostBtn type='button' aria-label={`Move ${label} ${i + 1} up`} onClick={() => move(i, -1)} disabled={disabled || i === 0}><ArrowUp size={14} /></GhostBtn>
              <GhostBtn type='button' aria-label={`Move ${label} ${i + 1} down`} onClick={() => move(i, 1)} disabled={disabled || i === list.length - 1}><ArrowDown size={14} /></GhostBtn>
              <GhostBtn type='button' aria-label={`Remove ${label} ${i + 1}`} onClick={() => onChange(list.filter((_, j) => j !== i))} disabled={disabled}><Trash2 size={14} /></GhostBtn>
            </div>
          </li>
        ))}
      </ol>
      {list.length < max && (
        <GhostBtn type='button' onClick={() => onChange([...list, blank])} disabled={disabled} style={{ marginTop: 8 }}><Plus size={14} /> {addLabel}</GhostBtn>
      )}
    </div>
  )
}

// Short labels (HMOs, regions, concerns) typed one per line.
export function TagsEditor({ label, items, onChange, placeholder, disabled, max = 40 }) {
  const [text, setText] = useState((items || []).join('\n'))
  const commit = (v) => {
    setText(v)
    onChange(v.split(/\n|,/).map((s) => s.trim()).filter(Boolean).slice(0, max))
  }
  return <Textarea label={label} value={text} onChange={commit} rows={3} placeholder={placeholder} helperText='One per line.' disabled={disabled} />
}

export function HoursEditor({ hours, onChange, disabled }) {
  const set = (day, key, value) => onChange({ ...hours, [day]: { ...hours[day], [key]: value } })
  return (
    <div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <caption style={{ textAlign: 'left', fontWeight: 700, paddingBottom: 6 }}>Opening hours</caption>
        <thead><tr style={{ color: gray600, textAlign: 'left' }}><th scope='col'>Day</th><th scope='col'>Open</th><th scope='col'>Opens</th><th scope='col'>Closes</th></tr></thead>
        <tbody>
          {DAYS.map(([key, name]) => {
            const d = hours[key] || { closed: true, open: '', close: '' }
            return (
              <tr key={key} style={{ borderTop: `1px solid ${border}` }}>
                <th scope='row' style={{ textAlign: 'left', fontWeight: 500, padding: '6px 4px 6px 0' }}>{name}</th>
                <td><input type='checkbox' aria-label={`Open on ${name}`} checked={!d.closed} disabled={disabled}
                  onChange={(e) => onChange({ ...hours, [key]: { ...d, closed: !e.target.checked, open: d.open || '08:00', close: d.close || '20:00' } })} style={{ accentColor: tealDeep }} /></td>
                <td><input type='time' aria-label={`${name} opening time`} value={d.open || ''} disabled={disabled || d.closed} onChange={(e) => set(key, 'open', e.target.value)} /></td>
                <td><input type='time' aria-label={`${name} closing time`} value={d.close || ''} disabled={disabled || d.closed} onChange={(e) => set(key, 'close', e.target.value)} /></td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p style={{ margin: '6px 0 0', fontSize: 11, color: gray500 }}>A closing time earlier than the opening time means open overnight. Times are shown in Nigeria time.</p>
    </div>
  )
}
